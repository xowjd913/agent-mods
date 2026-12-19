#!/usr/bin/env node
// Desktop bridge: mirrors the Herdr inbox files to a phone through the relay (end-to-end encrypted) and delivers the phone's replies.
//   node bridge.cjs pair --host <relay host>   make a room + key, save ~/.herdr-remote.json (0600), print the pairing link
//   node bridge.cjs run                        connect outbound, send recent records, follow the files, deliver replies (one per config: <config>.lock)
//   node bridge.cjs install | uninstall | status   macOS: run it from launchd at login (~/Library/LaunchAgents/com.herdr.remote-bridge.plist)
// No dependencies (Node 22+: global WebSocket and WebCrypto). Contract: docs/inbox-contract.md. Delivery mirrors the desk: herdr/mods/inbox/main.js send().
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { pathToFileURL } = require("url");

const CONFIG = process.env.HERDR_REMOTE_CONFIG || path.join(os.homedir(), ".herdr-remote.json");
const inboxDir = () => process.env.HERDR_INBOX_DIR || path.join(os.homedir(), ".herdr-inbox");
// Where the desk keeps pictures and files (<app root>/data/inbox/img|file): the same folders and names as the desk's own attachments (inbox.cjs saveImage/saveFile).
const appHome = () => process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app");
const SAFE_AGENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/; // contract §2: agent name = file name
const SAFE_TERM = /^[A-Za-z0-9][A-Za-z0-9/_-]{0,63}$/; // hc address: t7, <machine>/t7
const SAFE_HUB = /^[a-z0-9-]{1,40}$/;
const SAFE_LABEL = /^[A-Za-z0-9_.-]{1,40}$/;
const SAFE_FID = /^[A-Za-z0-9_-]{8,24}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,40}$/; // a phone request id (randomId)
const IMG_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,119}$/; // a picture's file name in the desk's picture folder
const SUBT_FILE = /^sub-[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/, SUBT_BACKLOG_FILES = 20, SUBT_BACKLOG_RECS = 12; // #492 coordinator subagent threads: the newest few, a few records each
const TEXT_MAX = 4000, BODY_MAX = 20000, BACKLOG_FILE = 40, BACKLOG_TOTAL = 800, RELAY_BACKLOG = 100, TAIL_BYTES = 1 << 20;
const BATCH_BYTES = 120 * 1024; // plaintext per frame; sealed + base64 it stays under the relay's 256 KB frame limit
const CHUNK_MAX = 96 * 1024, FILE_MAX = 20 * 1024 * 1024, UPLOAD_TTL_MS = 10 * 60 * 1000, MAX_FILES_PER_REPLY = 4;
const REPORT_KINDS = new Set(["start", "done", "decision", "verify", "stop", "resume", "answered", "other", "say", "auto"]); // auto: a hook's raw 자동 전달
const HUB_KINDS = new Set(["say", "me", "fwd", "img", "react"]);
const REACT_OPS = new Set(["add", "clear"]);
// A reaction line (contract §2, #237): one emoji (a short string, no letters) added to, or "clear" of every reaction on, the message it answers.
const reactOf = (o) => (REACT_OPS.has(o.op) && (o.op === "clear" || (typeof o.emoji === "string" && o.emoji.length > 0 && o.emoji.length <= 16 && !/[\p{L}\p{N}\s]/u.test(o.emoji))) ? { op: o.op, emoji: o.op === "clear" ? "" : o.emoji } : null);
// eslint-disable-next-line no-control-regex
const cleanText = (s) => String(s ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
const tsMs = (ts) => { const t = Date.parse(ts); return Number.isNaN(t) ? 0 : t; };
let desk_ = null; // herdr/mods/inbox/inbox.cjs (attachment folders and line formats, the <hc> sender rule), loaded on first use
const desk = () => (desk_ ??= require(path.join(__dirname, "..", "..", "herdr", "mods", "inbox", "inbox.cjs")));

// ---- tailing the inbox files ------------------------------------------------------------------------------------------------
// A record = { agent, file: "agent"|"po", rec }. Report lines come from <agent>.jsonl; the channel's own conversation (the person's words, the
// mediator's answers, which leader a message was handed to, pictures) from po/<hub>.jsonl, all under agent "po:<hub>".
function toRecord(file, line) {
  let o; try { o = JSON.parse(line); } catch { return null; }
  if (!o || typeof o !== "object") return null;
  const s = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  if (file.hub) { // po/<hub>.jsonl: no `v`
    if (!HUB_KINDS.has(o.kind)) return null;
    const rec = { ts: s(o.ts, 40), kind: o.kind, hub: file.hub, pid: s(o.pid, 80) };
    if (o.kind === "say" || o.kind === "me") {
      if (typeof o.text !== "string" || !o.text.trim()) return null;
      if (o.kind === "me" && desk().HARNESS_PROMPT.test(o.text.trim())) return null; // #370: a harness frame (<agent-message>, ...) the hook recorded as the person's line, as parsePoLines drops it
      if (o.kind === "me" && desk().handoffNotice(o.text)) return null; // #392: the coordinator handoff command is a desk system line, not the person's line
      rec.body = (o.kind === "me" ? desk().unwrapTags(o.text) : o.text).slice(0, BODY_MAX); // #471 no <pasted_content>/<hc> wrapper, as the desk draws it
      if (o.kind === "me") { const hc = desk().hcSender(o.text); if (hc) rec.hc = hc.slice(0, 64); } // a leader's report pasted into the hub, not the person's words
    } else if (o.kind === "react") { // the mediator's one-emoji answer (po-hook), on the `me` line with the same pid
      const x = reactOf(o); if (!x || !rec.pid) return null;
      Object.assign(rec, x);
    } else if (o.kind === "fwd") {
      if (!SAFE_AGENT.test(String(o.to ?? "")) || !rec.pid) return null;
      rec.to = o.to;
    } else { // img: how many, and the names (up to 4) of the ones in the desk's picture folder; the phone asks for one with {t:"img", name}
      if (!Array.isArray(o.imgs) || !o.imgs.length || !rec.pid) return null;
      rec.n = Math.min(o.imgs.length, 20);
      const root = appHome();
      const imgs = o.imgs.filter((x) => typeof x === "string" && desk().imgOk(root, x)).slice(0, 4).map((x) => path.basename(x)).filter((x) => IMG_NAME.test(x));
      if (imgs.length) rec.imgs = imgs;
    }
    if (o.kind === "say" || o.kind === "me") { const rx = rxOf(file, line, o); if (rx) rec.rx = rx; }
    return { agent: `po:${file.hub}`, file: "po", rec };
  }
  if (o.kind === "react") { const x = reactOf(o); return x ? { agent: file.agent, file: "agent", rec: { ts: s(o.ts, 40), kind: "react", ...x } } : null; } // herdr-team.sh react
  if (SUB_KINDS.has(o.kind)) return subRecord(file.agent, o, s);
  if (!REPORT_KINDS.has(o.kind)) return null;
  const rx = rxOf(file, line, o);
  return { agent: file.agent, file: "agent", rec: { ts: s(o.ts, 40), kind: o.kind, title: s(o.title, 300), body: s(o.body, BODY_MAX), link: s(o.link, 500), terminal: s(o.terminal, 64), po: s(o.po, 40), channel: s(o.channel, 40), ...(rx ? { rx } : {}) } };
}

// A worker's subagent conversation (contract §4, subchat.cjs): bubbles and their reactions in the worker's thread only, never reports, unread or pushes.
const SUB_KINDS = new Set(["sub", "subfill", "subrx"]);
const SUB_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/, SUB_EMOJI = new Set(["👀", "✅", "👍", "⚠️", "🔧", "🎉"]), SUB_ON = new Set(["ask", "reply", "report"]);
function subRecord(agent, o, s) {
  if (!SUB_REF.test(String(o.ref ?? "")) || !(tsMs(o.ts) > 0)) return null;
  const rec = { ts: s(o.ts, 40), kind: o.kind, ref: o.ref };
  if (o.kind === "sub") {
    if (typeof o.text !== "string" || !s(o.from, 40).trim()) return null;
    Object.assign(rec, { from: s(o.from, 40), to: s(o.to, 40), type: s(o.type, 60), body: o.text.slice(0, BODY_MAX), ...(typeof o.desc === "string" && o.desc ? { desc: s(o.desc, 120) } : {}), ...(o.from === (o.leader || agent) ? { ask: true } : {}) });
  } else if (o.kind === "subfill") {
    const desc = typeof o.desc === "string" ? s(o.desc, 120) : ""; // #482: the task name (and its role) Claude wrote after the start
    if (typeof o.text !== "string" && !desc) return null;
    if (typeof o.text === "string") rec.body = o.text.slice(0, BODY_MAX);
    if (desc) Object.assign(rec, { desc, to: s(o.to, 40) });
  } else {
    if (!SUB_EMOJI.has(o.emoji) || !REACT_OPS.has(o.op)) return null;
    Object.assign(rec, { by: s(o.by, 80), emoji: o.emoji, op: o.op, on: SUB_ON.has(o.on) ? o.on : "ask" }); // #482 on: the ask, the reply or a report (ref = its ts ms)
  }
  return { agent, file: "agent", rec };
}

class Tail {
  constructor(dir) { this.dir = dir; this.files = new Map(); } // path -> { off, rest, meta }
  list() {
    const out = [];
    const add = (d, hub) => {
      let names = []; try { names = fs.readdirSync(d); } catch { return; }
      for (const n of names) {
        if (!n.endsWith(".jsonl")) continue;
        const base = n.slice(0, -6);
        if (hub ? !SAFE_HUB.test(base) : !SAFE_AGENT.test(base)) continue;
        out.push({ p: path.join(d, n), meta: hub ? { hub: base } : { agent: base } });
      }
    };
    add(this.dir, false); add(path.join(this.dir, "po"), true);
    return out;
  }
  read(p, from, to) {
    const fd = fs.openSync(p, "r");
    try { const b = Buffer.alloc(to - from); fs.readSync(fd, b, 0, b.length, from); return b; } finally { fs.closeSync(fd); }
  }
  // The newest records at start (last TAIL_BYTES of each file), then remember each file's end.
  init() {
    const all = [], mt = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
    const subt = new Set(this.list().filter((f) => SUBT_FILE.test(f.meta.agent ?? "")).map((f) => [f.p, mt(f.p)]).sort((a, b) => b[1] - a[1]).slice(0, SUBT_BACKLOG_FILES).map(([p]) => p));
    for (const { p, meta } of this.list()) {
      let size; try { size = fs.statSync(p).size; } catch { continue; }
      const from = Math.max(0, size - TAIL_BYTES);
      let text = this.read(p, from, size).toString("utf8");
      const cut = text.lastIndexOf("\n");
      const rest = cut === text.length - 1 ? "" : text.slice(cut + 1);
      text = cut < 0 ? "" : text.slice(0, cut + 1);
      let lines = text.split("\n"); if (from > 0) lines = lines.slice(1); // the first line may be cut in half
      const recs = lines.map((l) => toRecord(meta, l)).filter(Boolean);
      this.files.set(p, { off: size - Buffer.byteLength(rest), meta }); // a partial last line is re-read by poll() once it is finished
      if (meta.hub) { all.push(...recs.slice(-BACKLOG_FILE * 4)); continue; } // a channel's own conversation is denser
      if (SUBT_FILE.test(meta.agent)) { if (subt.has(p)) all.push(...recs.slice(-SUBT_BACKLOG_RECS)); continue; } // the phone fetches an older one when it is opened (olderOf)
      const subs = recs.filter((r) => SUB_KINDS.has(r.rec.kind) && r.rec.on !== "report"); // a worker's subagent lines never push its reports out of the backlog
      const rrx = recs.filter((r) => r.rec.kind === "subrx" && r.rec.on === "report"); // #482: the agents' reactions on reports, kept with the reports
      all.push(...recs.filter((r) => !SUB_KINDS.has(r.rec.kind)).slice(-BACKLOG_FILE), ...rrx.slice(-BACKLOG_FILE), ...subs.slice(-BACKLOG_FILE * 4));
    }
    return all.sort((a, b) => tsMs(a.rec.ts) - tsMs(b.rec.ts)).slice(-BACKLOG_TOTAL);
  }
  // New complete lines since the last call; a partial last line waits for its newline.
  poll() {
    const out = [];
    for (const { p, meta } of this.list()) {
      let st = this.files.get(p);
      let size; try { size = fs.statSync(p).size; } catch { this.files.delete(p); continue; }
      if (!st) { st = { off: 0, meta }; this.files.set(p, st); }
      if (size < st.off) st.off = 0; // truncated / rotated
      if (size === st.off) continue;
      const buf = this.read(p, st.off, size);
      const cut = buf.lastIndexOf(0x0a);
      if (cut < 0) continue; // no newline yet
      st.off += cut + 1;
      for (const l of buf.subarray(0, cut + 1).toString("utf8").split("\n")) { const r = l.trim() && toRecord(meta, l); if (r) out.push(r); }
    }
    return out;
  }
}

// ---- what the phone is told besides records: channels and who is working ---------------------------------------------------------
// channels.json (contract §7): [{id, name, po}] of the live channels; archived and deleted ones are left out.
function readChannels(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "channels.json"), "utf8"));
    return (Array.isArray(raw?.channels) ? raw.channels : [])
      .filter((c) => c && SAFE_HUB.test(String(c.id ?? "")) && !c.archived && !c.deleted)
      .map((c) => ({ id: c.id, name: String(c.name ?? c.id).slice(0, 60), po: SAFE_HUB.test(String(c.po ?? "")) ? c.po : c.id, ...(typeof c.desc === "string" && c.desc.trim() ? { desc: c.desc.slice(0, 300) } : {}) }));
  } catch { return []; }
}
// The rooms of channels deleted at the desk ({deleted, po} tombstones): the phone hides their records too, as the desk does (deletedRooms): that hub id only.
function readGone(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "channels.json"), "utf8"));
    const dead = [...new Set((Array.isArray(raw?.channels) ? raw.channels : []).filter((c) => c?.deleted && SAFE_HUB.test(String(c.po ?? ""))).map((c) => c.po))];
    return dead.slice(0, 200);
  } catch { return []; }
}
// #421 the sessions left at the desk or on a phone (or archived after a quiet week): the phone drops their cached records, as the desk no longer reads them.
function readLeft(dir) { try { return desk().leftLeaders(dir).filter((x) => SAFE_AGENT.test(x)); } catch { return []; } }
// The desk's channel grouping by Claude account (channel-accounts.json, written by the desk): {order, by}; order is [] with one account.
const readAcct = (dir) => { try { return desk().readChanAccts(dir); } catch { return { order: [], by: {} }; } };
// #324: the agent templates (agents.json, written by agents.cjs) the phone's "@" menu offers in a channel: name and its title or role only.
function readTemplates(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "agents.json"), "utf8"));
    return (Array.isArray(raw?.templates) ? raw.templates : [])
      .filter((x) => x && typeof x.name === "string" && /^[^\s@]{1,64}$/.test(x.name))
      .map((x) => ({ name: x.name, sub: String(x.title || x.role || "").trim().slice(0, 60) })).slice(0, 100);
  } catch { return []; }
}
// #324: the "/" commands the phone's channel box offers: the desk's slashCommands (#212) for the default Claude account folder, name and a short description.
// Read again at most once a minute (skill folders are many small files); `read` is for the tests.
const SLASH_TTL_MS = 60000;
let slashAt = 0, slashList = [];
function readSlash(now = Date.now(), read = () => desk().slashCommands("", "")) {
  if (slashAt && now - slashAt < SLASH_TTL_MS) return slashList;
  slashAt = now;
  try {
    const l = read();
    slashList = (Array.isArray(l) ? l : []).filter((c) => c && typeof c.name === "string" && /^[^\s/]{1,64}$/.test(c.name)).slice(0, 300)
      .map((c) => ({ name: c.name, desc: String(c.desc ?? "").replace(/\s+/g, " ").trim().slice(0, 60) }));
  } catch { slashList = []; }
  return slashList;
}
// #324: the archived ones (channels.json `archived`, the channels with no PO), for the phone's 보관됨 list and its 꺼내기.
function readArchived(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "channels.json"), "utf8"));
    return (Array.isArray(raw?.channels) ? raw.channels : [])
      .filter((c) => c && SAFE_HUB.test(String(c.id ?? "")) && c.archived && !c.deleted)
      .map((c) => ({ id: c.id, name: String(c.name ?? c.id).slice(0, 60) }));
  } catch { return []; }
}
// #324 mute (Slack's 알림 끄기): ~/.herdr-inbox/mute.json {v:1, channels: [channel id], leads: [leader name]}, written by the desk and by the
// phone (through {t:"mute"}). A muted channel or leader never wakes the phone; both apps dim it and show 🔕.
const MUTE_FILE = "mute.json", MUTE_MAX = 200;
function readMute(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, MUTE_FILE), "utf8"));
    const ids = (a, re) => [...new Set((Array.isArray(a) ? a : []).map(String).filter((x) => re.test(x)))].slice(0, MUTE_MAX);
    return { channels: ids(raw?.channels, SAFE_HUB), leads: ids(raw?.leads, SAFE_AGENT) };
  } catch { return { channels: [], leads: [] }; }
}
// Turns one mute on or off; false when the kind or the id is not valid. The file is replaced whole (tmp + rename).
function writeMute(dir, kind, id, on) {
  const key = kind === "channel" ? "channels" : kind === "lead" ? "leads" : "";
  if (!key || !(key === "channels" ? SAFE_HUB : SAFE_AGENT).test(String(id ?? ""))) return false;
  const m = readMute(dir), set = new Set(m[key]);
  if (on) set.add(String(id)); else set.delete(String(id));
  m[key] = [...set].slice(0, MUTE_MAX);
  const f = path.join(dir, MUTE_FILE), tmp = `${f}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify({ v: 1, ...m }), { mode: 0o600 }); fs.renameSync(tmp, f); return true; } catch { return false; }
}
// #324 notify level (Slack's 알림 범위): 모든 메시지 / 결정·확인만 (the default) / 끔. 끔 is mute.json above (shared with the desk); 모든 메시지 is
// ~/.herdr-inbox/notify.json {v:1, channels, leads}, which only the bridge writes, so a desk that rewrites mute.json never drops it.
const LOUD_FILE = "notify.json", LEVELS = new Set(["all", "key", "off"]);
function readLoud(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, LOUD_FILE), "utf8"));
    const ids = (a, re) => [...new Set((Array.isArray(a) ? a : []).map(String).filter((x) => re.test(x)))].slice(0, MUTE_MAX);
    return { channels: ids(raw?.channels, SAFE_HUB), leads: ids(raw?.leads, SAFE_AGENT) };
  } catch { return { channels: [], leads: [] }; }
}
// Sets one channel's or leader's level: off mutes it, all adds it to notify.json, key leaves both. false when not valid or not written.
function writeLevel(dir, kind, id, level) {
  const key = kind === "channel" ? "channels" : kind === "lead" ? "leads" : "";
  if (!key || !LEVELS.has(level) || !(key === "channels" ? SAFE_HUB : SAFE_AGENT).test(String(id ?? ""))) return false;
  if (!writeMute(dir, kind, id, level === "off")) return false;
  const m = readLoud(dir), set = new Set(m[key]);
  if (level === "all") set.add(String(id)); else set.delete(String(id));
  m[key] = [...set].slice(0, MUTE_MAX);
  const f = path.join(dir, LOUD_FILE), tmp = `${f}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify({ v: 1, ...m }), { mode: 0o600 }); fs.renameSync(tmp, f); return true; } catch { try { fs.unlinkSync(tmp); } catch {} return false; }
}
// Whether a record is muted: its leader, or the channel it belongs to (rec.channel, else the channel whose hub is rec.po, else the channel the
// leader was last seen in: chanOf, a Map the caller keeps), like the phone's derive. Hub lines (file "po") never notify anyway.
function mutedRec(mute, r, channels = [], chanOf = new Map()) { return recIn(mute, r, channels, chanOf); }
// Whether the record's leader or its channel is in the set {channels, leads} (mute.json or notify.json).
function recIn(set, r, channels = [], chanOf = new Map()) {
  if (r?.file !== "agent") return false;
  const rec = r.rec ?? {};
  const ch = (rec.channel && channels.find((c) => c.id === rec.channel)) || (rec.po && channels.find((c) => c.po === rec.po)) || null;
  if (ch) chanOf.set(r.agent, ch.id);
  const id = ch?.id ?? chanOf.get(r.agent);
  return (set?.leads ?? []).includes(r.agent) || Boolean(id && (set?.channels ?? []).includes(id));
}
// The live leaders: {<name>: status} from `hc ls --json --label role=<agent role>` (leader, or worker in the coordinator preset; idle | working | blocked | done ...).
async function readRoster(names, run = hcRun) {
  if (!names.agentRole) return {};
  const ls = parseJson((await run(["ls", "--json", "--label", `${names.labelRole}=${names.agentRole}`])).stdout);
  const out = {};
  for (const t of Array.isArray(ls?.terminals) ? ls.terminals : []) if (SAFE_AGENT.test(String(t.name ?? ""))) out[t.name] = String(t.status ?? "").slice(0, 20);
  return out;
}
// The agents' session labels ({<name>: "#411 채널 되살아남"}). hc ls prints no labels, so live agents are asked with hc get and remembered in `cache`
// (a Map kept by the caller: {label, at}). A label is asked again after ttlMs (an empty one after retryMs), at most perCall asks a call, oldest first, each cut
// at askMs; a failed ask keeps the old label. Agents that left stay (the newest `keep`), so a finished worker keeps its Korean name.
async function readSessionLabels(roster, cache, { run = hcRun, label = "session", now = Date.now(), ttlMs = 60000, retryMs = 10000, perCall = 4, askMs = 3000, keep = 200 } = {}) {
  const due = Object.keys(roster ?? {}).filter((n) => { const c = cache.get(n); return !c || now - c.at >= (c.label ? ttlMs : retryMs); })
    .sort((a, b) => (cache.get(a)?.at ?? 0) - (cache.get(b)?.at ?? 0)).slice(0, perCall);
  await Promise.all(due.map(async (n) => {
    let timer;
    const res = await Promise.race([run(["get", "--json", n]), new Promise((r) => { timer = setTimeout(() => r(null), askMs); })]);
    clearTimeout(timer);
    const t = parseJson(res?.stdout);
    if (t && typeof t === "object") cache.set(n, { label: cleanSession(t.labels?.[label]), at: now });
    else if (cache.has(n)) cache.get(n).at = now;
  }));
  for (const [k] of [...cache].sort((a, b) => b[1].at - a[1].at).slice(keep)) cache.delete(k);
  const out = {};
  for (const [k, v] of cache) if (v.label) out[k] = v.label;
  return out;
}
// Which hub each live agent runs under, from its parent terminal's hub id label ({<name>: <hub id>}), so the phone counts a worker in its channel before it reports.
async function readRosterHubs(names, run = hcRun) {
  if (!names.agentRole || !names.hubRole) return {};
  const [ag, hb] = await Promise.all([names.agentRole, names.hubRole].map(async (r) => parseJson((await run(["ls", "--json", "--label", `${names.labelRole}=${r}`])).stdout)?.terminals));
  const hubAt = new Map();
  for (const t of Array.isArray(hb) ? hb : []) { const id = String(t?.labels?.[names.hubIdLabel] ?? ""); if (t?.address && SAFE_HUB.test(id)) hubAt.set(t.address, id); }
  const out = {};
  for (const t of Array.isArray(ag) ? ag : []) { const id = hubAt.get(t?.parent); if (id && SAFE_AGENT.test(String(t.name ?? ""))) out[t.name] = id; }
  return out;
}
// Who is working right now, like the desk's chat mode (#226 status, #237 automatic 👀 / ✅): for each channel's hub ("po:<id>") and each leader,
// {s: terminal status, crew: "working" | "blocked" when a terminal under it (its team) is, p / e: when its session last began / ended a turn
// (session.cjs turn files), m: what it says it is doing (hc get status.msg) while busy, u / uc: the names of its running subagents (newest first, at most
// SUB_NAMES) and how many run, like the desk's subSummary (subagents.cjs files)}. terms = `hc ls --json` terminals; hubs = {id: address}.
const BUSY = new Set(["working", "blocked"]);
const SUB_NAMES = 2;
// The running subagents of one terminal from subagents.cjs readAll ({address: [{id, type, desc, state, started}]}), newest first: [name], like the desk's
// subRunning: its task (desc) or type cut at 40, else "서브에이전트".
const subNames = (subs, addr) => (Array.isArray(subs?.[addr]) ? subs[addr] : []).filter((r) => r && typeof r.id === "string" && r.state !== "done")
  .sort((a, b) => (Number(b.started) || 0) - (Number(a.started) || 0))
  .map((r) => { const n = String(r.desc || r.type || "").replace(/\s+/g, " ").trim(); return n ? (n.length > 40 ? `${n.slice(0, 40)}…` : n) : "서브에이전트"; });
// k / md: the AI that runs in the terminal (agent-kinds.cjs kindOfTerminal: claude | codex | antigravity) and its model badge (inbox.cjs collectModels), like the desk's agent rows.
let kinds_ = null;
const kindOfTerm = (t) => { try { return (kinds_ ??= require(path.join(__dirname, "..", "..", "herdr", "agent-kinds", "agent-kinds.cjs"))).kindOfTerminal(t) ?? ""; } catch { return ""; } };
function liveState(terms, { leaders = [], hubs = {}, turns = {}, steps = {}, subs = {}, models = {} } = {}) {
  const by = new Map(), kids = new Map(), st = (t) => String(t?.status ?? "").toLowerCase().slice(0, 20);
  for (const t of Array.isArray(terms) ? terms : []) {
    if (!SAFE_TERM.test(String(t?.address ?? ""))) continue;
    by.set(t.address, t);
    if (t.parent) (kids.get(t.parent) ?? kids.set(t.parent, []).get(t.parent)).push(t.address);
  }
  const crewOf = (addr) => {
    let out = ""; const seen = new Set([addr]), todo = [addr];
    while (todo.length) for (const k of kids.get(todo.pop()) ?? []) {
      if (seen.has(k)) continue; seen.add(k); todo.push(k);
      const s = st(by.get(k)); if (s === "blocked") out = "blocked"; else if (s === "working" && !out) out = "working";
    }
    return out;
  };
  const entry = (addr) => {
    const t = by.get(addr); if (!t) return null;
    const o = { s: st(t) }, crew = crewOf(addr), tu = turns[addr], k = kindOfTerm(t), md = typeof models[addr] === "string" ? models[addr].slice(0, 60) : "";
    if (crew) o.crew = crew;
    if (k) o.k = k;
    if (md) o.md = md;
    if (tu && (tu.prompt || tu.stop)) { o.p = Number(tu.prompt) || 0; o.e = Number(tu.stop) || 0; }
    if (BUSY.has(o.s) && typeof steps[addr] === "string" && steps[addr]) o.m = steps[addr].slice(0, 200);
    const u = BUSY.has(o.s) ? subNames(subs, addr) : [];
    if (u.length) { o.u = u.slice(0, SUB_NAMES); o.uc = u.length; }
    return o;
  };
  const out = {};
  for (const [id, addr] of Object.entries(hubs)) { const e = SAFE_HUB.test(id) && entry(addr); if (e) out[`po:${id}`] = e; }
  const want = new Set(leaders);
  for (const t of by.values()) if (want.has(t.name) && SAFE_AGENT.test(String(t.name))) { const e = entry(t.address); if (e) out[t.name] = e; }
  return out;
}
// A hub's terminal address: the terminal labeled role=<hubRole>, <hubIdLabel>=<id>.
const hubAddress = async (names, id, run = hcRun) => parseJson((await run(["ls", "--json", "--label", `${names.labelRole}=${names.hubRole}`, "--label", `${names.hubIdLabel}=${id}`])).stdout)?.terminals?.[0]?.address ?? "";
// `hc get <addr> --json` -> its status line while it works ("" otherwise), like the desk's stepFromGet.
const stepOf = (g) => (BUSY.has(String(g?.status?.state ?? "")) && typeof g.status.msg === "string" ? g.status.msg.trim().slice(0, 200) : "");
let turns_ = null;
let subs_ = null;
const readSubs = (dir) => { try { return (subs_ ??= require(path.join(__dirname, "..", "..", "herdr", "mods", "inbox", "subagents.cjs")).readAll)(dir); } catch { return {}; } };
const readTurns = (dir) => { try { return (turns_ ??= require(path.join(__dirname, "..", "..", "herdr", "mods", "inbox", "session.cjs")).readTurns)(dir); } catch { return {}; } };

// The leaders' readable names, as the desk shows them and tags them ({<name>: "모바일 앱 연결 방식 조사"}): the session names the desk
// remembers in its shared store (main.js NAMES_KEY "leader.names"), cut like main.js sessionName (leading marks, "리더 · ") plus a leading
// status word ("대기 · ", "완료 · ") so the phone shows the task, not its state. A missing or unreadable store gives {} (the phone falls back).
const NAMES_KEY = "leader.names";
const cleanSession = (s) => String(s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}#]+/u, "").replace(/^\s*(?:리더|워커|개발)\s*·\s*/, "").replace(/^[^\s·#]{1,4}\s*·\s*/, "").trim().slice(0, 40);
function readLeaderNames(home = appHome()) {
  try {
    const memo = JSON.parse(fs.readFileSync(path.join(home, "shared.json"), "utf8"))?.[NAMES_KEY];
    const out = {};
    for (const [k, v] of Object.entries(memo && typeof memo === "object" ? memo : {})) { const n = typeof v === "string" ? cleanSession(v) : ""; if (SAFE_AGENT.test(k) && n) out[k] = n; }
    return out;
  } catch { return {}; }
}
// Records -> frames of at most `max` bytes of JSON each ({t:"recs", list}); the last one carries `end: true`.
function batches(list, max = BATCH_BYTES) {
  const out = []; let cur = [], size = 0;
  for (const r of list) {
    const n = Buffer.byteLength(JSON.stringify(r));
    if (cur.length && size + n > max) { out.push(cur); cur = []; size = 0; }
    cur.push(r); size += n;
  }
  if (cur.length || !out.length) out.push(cur);
  return out.map((l, i, a) => ({ t: "recs", list: l, ...(i === a.length - 1 ? { end: true } : {}) }));
}

// ---- files from the phone ------------------------------------------------------------------------------------------------------
// The phone sends a file as {t:"file", fid, name, mime, i, n, data (base64 of at most 96 KB)} frames; once all n are in, the file is saved
// where the desk saves its own attachments and a later reply names it by fid. Unfinished or unused uploads are dropped after 10 minutes.
class Uploads {
  constructor(root = appHome()) { this.root = root; this.parts = new Map(); this.done = new Map(); }
  sweep(now = Date.now()) { for (const m of [this.parts, this.done]) for (const [k, v] of m) if (now - v.at > UPLOAD_TTL_MS) m.delete(k); }
  drop(fid) { this.parts.delete(String(fid ?? "")); } // the phone gave up on this upload: free its slot now
  // -> null (more parts to come) | {fid, ok, msg}
  add(m, now = Date.now()) {
    this.sweep(now);
    const fid = String(m?.fid ?? ""), n = Number(m?.n), i = Number(m?.i);
    if (!SAFE_FID.test(fid)) return { fid, ok: false, msg: "잘못된 파일 번호" };
    if (!Number.isInteger(n) || n < 1 || n > Math.ceil(FILE_MAX / CHUNK_MAX) || !Number.isInteger(i) || i < 0 || i >= n || typeof m.data !== "string") return { fid, ok: false, msg: "잘못된 파일 조각" };
    let u = this.parts.get(fid);
    if (!u) { if (this.parts.size >= 8) return { fid, ok: false, msg: "올리는 파일이 너무 많습니다" }; u = { n, got: new Array(n), count: 0, bytes: 0, name: String(m.name ?? "file").slice(0, 200), mime: String(m.mime ?? "").slice(0, 100), at: now }; this.parts.set(fid, u); }
    if (u.n !== n) return { fid, ok: false, msg: "잘못된 파일 조각" };
    const buf = Buffer.from(m.data, "base64");
    if (buf.length > CHUNK_MAX || (i < n - 1 && buf.length === 0)) { this.parts.delete(fid); return { fid, ok: false, msg: "잘못된 파일 조각" }; }
    if (!u.got[i]) { u.got[i] = buf; u.count++; u.bytes += buf.length; }
    u.at = now;
    if (u.bytes > FILE_MAX) { this.parts.delete(fid); return { fid, ok: false, msg: "20MB보다 큰 파일은 보낼 수 없습니다" }; }
    if (u.count < n) return null;
    this.parts.delete(fid);
    const all = Buffer.concat(u.got), d = desk();
    let file = null, image = false;
    try {
      if (d.sniffExt(all) && all.length <= d.MAX_IMG_BYTES) { file = d.saveImage(all, this.root, now); image = Boolean(file); }
      if (!file) file = d.saveFile(all, u.name, this.root, now);
    } catch (e) { return { fid, ok: false, msg: `저장 실패: ${String(e.message).slice(0, 80)}` }; }
    if (!file) return { fid, ok: false, msg: "저장하지 못했습니다" };
    this.done.set(fid, { file, image, at: now });
    return { fid, ok: true, msg: image ? "사진 받음" : "파일 받음" };
  }
  // fids -> the desk's attachment lines, or null when one is unknown (not uploaded, failed or expired)
  lines(fids) {
    const out = [];
    for (const fid of fids) { const x = this.done.get(String(fid)); if (!x) return null; out.push(x.image ? desk().imgLine(x.file) : desk().fileLine(x.file)); }
    return out;
  }
}

// ---- delivering a reply ---------------------------------------------------------------------------------------------------------
// Same as the desk's send() (herdr/mods/inbox/main.js ~6806-6825): an open decision/verify of an agent that has a hub (`po`) gets the answer line in the HUB terminal
// (answerLine, inbox.cjs:131); otherwise the line "@<agent> text" goes straight into the agent's own terminal (chatTarget, inbox.cjs:2092; #275/#226).
// A message to a channel's own conversation ({hub}) goes as typed into that channel's hub (mediator) terminal, like the desk's main input box.
// The desk delivers with `hc send --json -- <terminal> <text>` (main.js:5868). The desk does not write a record itself; the hub's po-hook writes the `me` line
// and the agent writes `answered`. Attachments are the desk's own "[image: …]" / "[file: …]" lines on lines of their own after the text.
const DEFAULT_NAMES = { hubRole: "po", hubIdLabel: "po", labelRole: "role", agentRole: "leader", preset: "po", strip: "^lead-", answerLine: 'Panel answer ({kind}) for {agent}: "{text}".{ Target: {link}}' };
// The desk's own profile reading (profile.cjs), so a coordinator preset chosen by the installed /coordinator skill (no profile file) is seen here too.
function loadNames(dir, env = process.env) {
  try {
    const P = require(path.join(__dirname, "..", "..", "herdr", "mods", "inbox", "profile.cjs"));
    const n = P.namesOf(P.loadProfile({ ...env, HERDR_INBOX_DIR: dir }));
    if (![n.hubRole, n.hubIdLabel, n.labelRole].every((v) => SAFE_LABEL.test(v)) || (n.agentRole && !SAFE_LABEL.test(n.agentRole))) return DEFAULT_NAMES;
    return { hubRole: n.hubRole, hubIdLabel: n.hubIdLabel, labelRole: n.labelRole, agentRole: n.agentRole, preset: n.preset, strip: n.strip, answerLine: n.answerLine, sessionLabel: SAFE_LABEL.test(String(n.labelSession ?? "")) ? n.labelSession : "session" };
  } catch { return DEFAULT_NAMES; }
}
function answerLine(tpl, kind, agent, text, link) {
  const v = { kind, agent, text: text.replace(/\s*\n\s*/g, " ").trim(), link: link || "" };
  return tpl.replace(/\{([^{}]*)\{link\}([^{}]*)\}/g, (_, a, b) => (v.link ? `${a}{link}${b}` : "")).replace(/\{(kind|agent|text|link)\}/g, (_, k) => v[k]);
}
// #329 the bridge speaks as the person, never as the terminal it was started from: an hc send carrying that terminal's id
// arrives as an <hc from=…> agent line (wrong sender, hidden from the desk's own-message rows)
function hcEnv() {
  const env = { ...process.env };
  for (const k of ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SCOPE"]) delete env[k];
  return env;
}
const hcRun = (args, timeout = 90000) => new Promise((resolve) => {
  execFile(process.env.HERDR_HC || "hc", args, { env: hcEnv(), timeout, maxBuffer: 4 << 20, windowsHide: true }, (err, stdout, stderr) =>
    resolve({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? err?.message ?? "") }));
});
const parseJson = (s) => { try { return JSON.parse(s); } catch { return null; } };

class State { // the newest record per agent, and whether its latest decision/verify is still open
  constructor() { this.last = new Map(); }
  add({ agent, file, rec }) {
    if (file !== "agent") return;
    const st = this.last.get(agent) ?? { open: null, terminal: "", po: "" };
    const ms = tsMs(rec.ts);
    // #368 a card the person already answered from the phone (close) stays closed when the record is read again (a restart replays the files), until a NEWER one
    if (rec.kind === "decision" || rec.kind === "verify") { if (!(ms > 0 && ms <= (st.closedAt ?? 0))) st.open = { kind: rec.kind, link: rec.link, ms }; }
    else if (rec.kind === "answered") st.open = null;
    if (rec.terminal) st.terminal = rec.terminal;
    if (rec.po) st.po = rec.po;
    if (rec.channel) st.channel = rec.channel;
    this.last.set(agent, st);
  }
  // #368 the person answered `agent`'s open card at `ms` (a phone answer that reached the 코디네이터): the card counts as answered now, like the desk's waitAnswered
  // (a later line of the person to that leader), so the next phone message goes to the leader as a plain line, not as a second "Panel answer". The
  // leader's own `answered` line may come much later (or never). A card newer than `ms` is left open.
  close(agent, ms) {
    const st = this.last.get(agent);
    if (!st || !(ms > 0)) return;
    if (st.open && !(st.open.ms > ms)) st.open = null;
    st.closedAt = Math.max(st.closedAt ?? 0, ms);
  }
}

// #368 the card answers this phone sent before this start (remote/sent.jsonl) close their cards, even when the leader's files are read again from the start
function closeSent(state, dir) {
  for (const x of desk().readRemoteSent(dir)) if (x.to && (x.kind === "verify" || x.kind === "answer")) state.close(x.to, x.ms);
}

// #324 a phone reply in a 코디네이터 bubble's thread carries that bubble's text as quote (hub only). -> "" (no thread), the cleaned quote, or null (bad: refuse).
const QUOTE_MAX = 2000;
function threadQuote(m) {
  if (m?.quote === undefined || m.quote === null) return "";
  if (typeof m.quote !== "string" || m.hub === undefined) return null;
  return cleanText(m.quote).slice(0, QUOTE_MAX);
}
// #324 the line the hub gets for a thread reply: the desk's poReplyLine (the English context line with the original's first 160 chars, then the reply).
const poThreadLine = (quote, text) => desk().poReplyLine({ root: { who: "po", text: desk().unwrapTags(String(quote ?? "")) } }, text);

// msg = {agent, text, lines?, direct?, chan?} or {hub, text, lines?, quote?}; direct: an "@<leader>" line of a channel (chan = its hub), sent to the
// leader's own terminal even when it has an open card, like the desk's chatTarget. run(args) -> {code, stdout, stderr} (injectable for tests). -> {ok, msg}
async function deliver({ agent, hub, text, lines = [], direct = false, chan = "", quote = "" }, state, names, run = hcRun) {
  text = cleanText(text).trim().slice(0, TEXT_MAX);
  if (!text && !lines.length) return { ok: false, msg: "빈 답" };
  const tail = lines.length ? `${text ? "\n" : ""}${lines.join("\n")}` : "";
  const hubTerm = (id) => hubAddress(names, id, run);
  // #324 a "/command" line (no files) goes to the terminal exactly as typed: an "@<leader> " head, a thread's context line or a card's answer form would
  // keep Claude Code from running it. To a leader it goes to that leader's own terminal, like a direct line.
  const slash = !lines.length && /^\/[^\s/]+(?:\s|$)/.test(text);
  let target = "", line = "", via = "", sent = null;
  const startedAt = Date.now(); // #368 before the send: a card the leader writes after this is a new one
  if (hub !== undefined) {
    if (!SAFE_HUB.test(String(hub))) return { ok: false, msg: "알 수 없는 채널" };
    target = await hubTerm(hub); line = slash ? text : (quote ? poThreadLine(quote, text) : text) + tail; via = "hub"; sent = { to: "", po: String(hub), kind: "chat" }; // #324 sent.text keeps only the reply
  } else {
    if (!SAFE_AGENT.test(String(agent ?? ""))) return { ok: false, msg: "알 수 없는 에이전트" };
    const st = state.last.get(agent);
    if (slash) { target = st?.terminal ?? ""; line = text; via = "agent"; sent = { to: agent, po: SAFE_HUB.test(String(chan)) ? String(chan) : SAFE_HUB.test(st?.po ?? "") ? st.po : "", kind: "chat", direct: true }; }
    else if (direct) {
      const named = new RegExp(`(^|\\s)@${agent.replace(/\./g, "\\.")}(?=$|[^A-Za-z0-9_-])`).test(text);
      target = st?.terminal ?? ""; line = (named ? text : `@${agent} ${text}`) + tail; via = "agent";
      sent = { to: agent, po: SAFE_HUB.test(String(chan)) ? String(chan) : SAFE_HUB.test(st?.po ?? "") ? st.po : "", kind: "chat", direct: true };
    } else if (!st) return { ok: false, msg: "이 에이전트의 보고가 없어 보낼 곳을 모릅니다" };
    else if (st.open && st.po && SAFE_HUB.test(st.po)) { target = await hubTerm(st.po); line = answerLine(names.answerLine, st.open.kind, agent, text, st.open.link) + tail; via = "hub"; sent = { to: agent, po: st.po, kind: st.open.kind === "verify" ? "verify" : "answer" }; }
    else { target = st.terminal; line = `@${agent} ${text}${tail}`; via = "agent"; sent = { to: agent, po: SAFE_HUB.test(st.po ?? "") ? st.po : "", kind: "chat", direct: true }; }
  }
  if (!direct && !slash && !SAFE_TERM.test(String(target))) return { ok: false, msg: via === "hub" ? "코디네이터 터미널을 찾지 못했습니다" : "에이전트 터미널을 알 수 없습니다" };
  const ls = parseJson((await run(["ls", "--json"])).stdout), all = Array.isArray(ls?.terminals) ? ls.terminals : [];
  // a direct line finds the leader by name when its reported terminal is gone (or it has not reported yet)
  const t = all.find((x) => target && x.address === target) ?? (direct || (slash && agent) ? all.find((x) => x?.name === agent && SAFE_TERM.test(String(x.address ?? ""))) : null);
  if (!t) return { ok: false, msg: direct ? "그 워커의 터미널이 지금 열려 있지 않습니다" : "터미널이 지금 없습니다" };
  target = t.address;
  if (String(t.status ?? "").toLowerCase() === "blocked") return { ok: false, msg: "그 터미널이 질문에 답을 기다리는 중이라 보내지 않았습니다" }; // desk: isBlocked()
  const r = await run(["send", "--json", "--", target, line]);
  if (r.code !== 0) return { ok: false, msg: `보내지 못했습니다: ${r.stderr.trim().slice(0, 120)}` };
  if (sent?.to && (sent.kind === "verify" || sent.kind === "answer")) state.close(agent, startedAt); // #368
  const who = via === "hub" ? "코디네이터" : `${agent} 워커`, out = { ok: true, msg: via === "hub" ? "코디네이터에게 보냈습니다" : "에이전트에게 보냈습니다", sent: { ...sent, text: text + tail, line }, addr: target, who };
  // Like the desk (restartSendResult + its screen read): exit 0 and started:false with no error means no turn started. When the line is still in the
  // input box it only needs Enter (the phone offers 'Enter 누르기'); else it may be queued behind a running turn, so it still counts as sent.
  const j = parseJson(r.stdout);
  if (j && j.started === false && !j.error) {
    const rd = await run(["read", target, "--lines", String(SCREEN_LINES)]);
    if (rd.code === 0 && desk().inputHas(stripAnsi(rd.stdout), line)) Object.assign(out, { noenter: true, msg: `${who}의 입력창에 글은 들어갔지만 시작되지 않았습니다. 'Enter 누르기'를 누르세요.` });
  }
  return out;
}

// ---- phone controls (#289): the desk's conversation-mode buttons, with the desk's checks ----------------------------------------
// Every one acts only on a terminal the desk knows (a channel's hub terminal by its label, a leader's reported terminal or its hc name), never on
// an address the phone sends, and re-checks the terminal right before a key. All `hc` calls go through run(args) (execFile, an argument array).
const SCREEN_LINES = 40, SCREEN_LINE_MAX = 300, SCREEN_BYTES = 16 * 1024;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const stripAnsi = (s) => String(s ?? "").replace(ANSI, "");
// A terminal read for the phone: escapes and control characters out, the last SCREEN_LINES lines, each cut to SCREEN_LINE_MAX, SCREEN_BYTES in all.
function screenLines(text, max = SCREEN_LINES) {
  const lines = desk().termTail(stripAnsi(text), max).map((l) => (l.length > SCREEN_LINE_MAX ? `${l.slice(0, SCREEN_LINE_MAX - 1)}…` : l));
  const out = []; let bytes = 0;
  for (let i = lines.length - 1; i >= 0; i--) { bytes += Buffer.byteLength(lines[i]) + 1; if (bytes > SCREEN_BYTES) break; out.unshift(lines[i]); }
  return out;
}
const isBlocked = (t) => String(t?.status ?? "").toLowerCase() === "blocked";
const termsOf = async (run) => { const ls = parseJson((await run(["ls", "--json"])).stdout); return Array.isArray(ls?.terminals) ? ls.terminals : []; };
// {hub} or {agent} -> {addr, who, status} of a terminal that is open now, or {msg} why not.
async function findTerm({ agent, hub }, state, names, run = hcRun) {
  let addr = "", who = "", byName = "";
  if (hub !== undefined) {
    if (!SAFE_HUB.test(String(hub))) return { msg: "알 수 없는 채널" };
    addr = await hubAddress(names, String(hub), run).catch(() => ""); who = "코디네이터";
  } else {
    if (!SAFE_AGENT.test(String(agent ?? ""))) return { msg: "알 수 없는 에이전트" };
    addr = state.last.get(agent)?.terminal ?? ""; who = `${agent} 워커`; byName = agent;
  }
  const all = await termsOf(run);
  const t = (SAFE_TERM.test(String(addr)) ? all.find((x) => x?.address === addr) : null) ?? (byName ? all.find((x) => x?.name === byName && SAFE_TERM.test(String(x.address ?? ""))) : null);
  if (!t) return { msg: `${who} 터미널이 지금 열려 있지 않습니다` };
  return { addr: String(t.address), who, status: String(t.status ?? "").toLowerCase() };
}
// 멈추기 (the desk's stopPo): ONE Esc to a channel's 코디네이터, only when its status, read again right before, is "working" (a second Esc in a row opens
// Claude Code's rewind menu, so a terminal is locked for STOP_LOCK_MS after a press; the lock is given back on a refusal). #324: a leader too, from its
// own conversation, like the desk's 멈추기 in a leader's thread.
const stopLocks = new Map(); // address -> ms of the last press
async function phoneStop(target, state, names, run = hcRun, now = Date.now(), locks = stopLocks) {
  const f = await findTerm(target.hub !== undefined ? { hub: target.hub } : { agent: target.agent }, state, names, run);
  if (!f.addr) return { ok: false, msg: f.msg };
  if (desk().stopLocked(locks.get(f.addr), now)) return { ok: false, msg: "방금 Esc를 보냈습니다. 잠시 뒤에 다시 누르세요" };
  locks.set(f.addr, now); // taken before the status read, so two quick presses send one Esc
  if (locks.size > 50) locks.delete(locks.keys().next().value);
  const no = desk().stopBlock(desk().restartTerm(await run(["get", f.addr, "--json"])), f.who);
  if (no) { locks.delete(f.addr); return { ok: false, msg: no }; }
  const k = await run(["keys", f.addr, "esc"]);
  if (k.code !== 0) locks.delete(f.addr);
  return k.code === 0 ? { ok: true, msg: `${f.who}에 Esc를 보냈습니다. 멈추는 데 잠시 걸릴 수 있습니다.` } : { ok: false, msg: `${f.who}에 Esc를 보내지 못했습니다.` };
}
// 터미널 보기: the last lines of the screen, read only.
async function phoneScreen(target, state, names, run = hcRun) {
  const f = await findTerm(target, state, names, run);
  if (!f.addr) return { ok: false, msg: f.msg };
  const r = await run(["read", f.addr, "--lines", String(SCREEN_LINES)]);
  if (r.code !== 0) return { ok: false, msg: `${f.who}의 화면을 읽지 못했습니다`, who: f.who, status: f.status };
  return { ok: true, lines: screenLines(r.stdout), who: f.who, status: f.status };
}
// The question panel of a blocked 코디네이터 (the desk's promptPanel): the screen's end, its numbered choices and the signature of the question the
// buttons are built from. Hubs only, like the desk.
const SIG_MAX = 4000;
async function phonePrompt(target, state, names, run = hcRun) {
  if (target.hub === undefined) return { ok: false, msg: "알 수 없는 채널" };
  const f = await findTerm({ hub: target.hub }, state, names, run);
  if (!f.addr) return { ok: false, msg: f.msg };
  if (f.status !== "blocked") return { ok: false, off: true, msg: "코디네이터가 지금 질문 중이 아닙니다" };
  const r = await run(["read", f.addr, "--lines", String(SCREEN_LINES)]);
  if (r.code !== 0) return { ok: false, msg: "화면을 읽지 못했습니다. '다시 읽기'를 누르세요" };
  const text = stripAnsi(r.stdout), p = desk().promptParse(text);
  return { ok: true, lines: screenLines(desk().promptTail(text, SCREEN_LINES).join("\n")), options: p.options.map((o) => ({ key: o.key, label: o.label, on: o.on })),
    head: p.head, tabs: p.tabs, sig: desk().promptSig(text).slice(0, SIG_MAX) };
}
// A key from the question panel (the desk's pressPrompt): never on a stale panel. The 코디네이터 must still be blocked, its screen is read again right
// before the key and must show the question the phone's buttons were built from (sig), and it must still be blocked after that read.
const PROMPT_KEY = /^([1-8]|enter|esc|left|right)$/;
async function phonePkey(target, state, names, run = hcRun) {
  const key = String(target.key ?? ""), want = typeof target.sig === "string" ? target.sig.slice(0, SIG_MAX) : "";
  if (target.hub === undefined || !PROMPT_KEY.test(key)) return { ok: false, msg: "알 수 없는 키" };
  if (!want) return { ok: false, msg: `코디네이터의 화면을 읽지 못해 처음 본 질문이 없어 ${key}를 누르지 않았습니다. 다시 읽기를 누르세요.` };
  const f = await findTerm({ hub: target.hub }, state, names, run);
  if (!f.addr) return { ok: false, msg: f.msg };
  const off = { ok: false, off: true, msg: `코디네이터가 이제 질문 중이 아니라 ${key}를 누르지 않았습니다.` };
  if (f.status !== "blocked") return off;
  const r = await run(["read", f.addr, "--lines", String(SCREEN_LINES)]);
  if (r.code !== 0) return { ok: false, msg: `코디네이터의 화면을 다시 읽지 못해 ${key}를 누르지 않았습니다.` };
  if (desk().promptSig(stripAnsi(r.stdout)).slice(0, SIG_MAX) !== want) return { ok: false, changed: true, msg: "질문이 바뀌었습니다, 다시 확인하세요" };
  const again = (await termsOf(run)).find((x) => x?.address === f.addr);
  if (!isBlocked(again)) return off;
  const k = await run(["keys", f.addr, key]);
  return k.code === 0 ? { ok: true, msg: `코디네이터에 ${key}를 눌렀습니다.` } : { ok: false, msg: `코디네이터에 ${key}를 누르지 못했습니다.` };
}
// Enter 누르기 (the desk's enterNow) for a line this bridge pasted: ref = {addr, line, who, at} kept per phone message for ENTER_TTL_MS. Only when
// the terminal is not on a question, before and after the screen read, and the pasted line is still in its input box.
async function phoneEnter(ref, run = hcRun, now = Date.now()) {
  if (!ref || !SAFE_TERM.test(String(ref.addr ?? ""))) return { ok: false, msg: "이 메시지는 데스크톱이 Enter를 누를 수 없습니다 — 다시 보내세요" };
  if (!(now - Number(ref.at) <= desk().ENTER_TTL_MS)) return { ok: false, msg: "오래되어 입력창에 없을 수 있습니다 — 다시 보내세요" };
  const who = ref.who, term = async () => (await termsOf(run)).find((x) => x?.address === ref.addr) ?? null;
  const t = await term();
  if (!t) return { ok: false, msg: `${who} 터미널이 지금 열려 있지 않습니다` };
  if (isBlocked(t)) return { ok: false, msg: `${who}가 지금 질문 중이라 Enter를 누르지 않았습니다. 질문에 먼저 답하세요.` };
  const rd = await run(["read", ref.addr, "--lines", String(SCREEN_LINES)]);
  if (rd.code !== 0) return { ok: false, msg: `${who}의 화면을 읽지 못해 Enter를 누르지 않았습니다.` };
  if (!desk().inputHas(stripAnsi(rd.stdout), ref.line)) return { ok: false, gone: true, msg: `${who}의 입력창에 보낸 글이 없어 Enter를 누르지 않았습니다. '다시 보내기'를 누르세요.` };
  const t2 = await term();
  if (!t2 || isBlocked(t2)) return { ok: false, msg: `${who}가 질문 중이 되어 Enter를 누르지 않았습니다. 질문에 먼저 답하세요.` };
  const k = await run(["keys", ref.addr, "enter"]);
  return k.code === 0 ? { ok: true, msg: `${who}에 Enter를 눌렀습니다.` } : { ok: false, msg: `${who}에 Enter를 누르지 못했습니다.` };
}
// 터미널 쓰기: text or one key into the same terminal 터미널 보기 reads (findTerm: a hub by its label, a leader by its report or hc name; never an
// address from the phone). A blocked terminal is written to on purpose (answering its question). hc 0.1.23 cannot type text without Enter: `send`
// always pastes then presses Enter, and `keys` takes only key names (a-z, 0-9 and a few marks, letters typed lower case, no Korean), so text is
// accepted only with submit: true and goes as `hc send --force -- <addr> <text>`; a key goes as `hc keys -- <addr> <name>` from TWRITE_KEYS.
// `--` ends hc's options, so phone text that looks like a flag ("--force", "-h") is typed as is; the address passed SAFE_TERM (starts with a letter
// or digit). The text itself never goes into a log or a reply. -> {ok, msg, lines? (the screen read again after TWRITE_READ_MS), what (for the log)}.
const TWRITE_MAX = 2000, TWRITE_RATE = 10, TWRITE_WINDOW_MS = 1000, TWRITE_READ_MS = 500;
const TWRITE_KEYS = new Map([["enter", "enter"], ["esc", "esc"], ["tab", "tab"], ["backspace", "backspace"], ["up", "up"], ["down", "down"], ["left", "left"],
  ["right", "right"], ["ctrl-c", "ctrl+c"], ["ctrl-d", "ctrl+d"], ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [String(n), String(n)])]); // phone name -> hc key name
// eslint-disable-next-line no-control-regex
const TWRITE_BAD = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/; // control characters (C0, DEL, C1) except \n
const twriteRates = new Map(); // address -> ms of the writes in the last TWRITE_WINDOW_MS
const hcErr = (r) => { const k = parseJson(r.stdout)?.error?.kind ?? parseJson(r.stderr)?.error?.kind; return /^[a-z_]{1,30}$/.test(String(k ?? "")) ? ` (${k})` : ""; };
async function phoneTwrite(target, state, names, run = hcRun, { now = Date.now(), rates = twriteRates, wait = TWRITE_READ_MS } = {}) {
  const has = (v) => v !== undefined && v !== null;
  const { text, key, submit } = target;
  if (has(text) === has(key)) return { ok: false, msg: "글이나 키 중 하나만 보내세요", what: "invalid" };
  let args, what;
  if (has(key)) {
    const hk = typeof key === "string" ? TWRITE_KEYS.get(key) : undefined;
    if (!hk) return { ok: false, msg: "알 수 없는 키", what: "invalid key" };
    what = `key ${key}`; args = (addr) => ["keys", "--", addr, hk];
  } else {
    if (typeof text !== "string" || !text) return { ok: false, msg: "빈 글", what: "invalid text" };
    const n = [...text].length;
    if (n > TWRITE_MAX) return { ok: false, msg: `글은 ${TWRITE_MAX}자까지입니다`, what: `text ${n} chars, too long` };
    if (TWRITE_BAD.test(text)) return { ok: false, msg: "글에 제어 문자가 있어 보내지 않았습니다", what: `text ${n} chars, control characters` };
    if (has(submit) && typeof submit !== "boolean") return { ok: false, msg: "알 수 없는 submit", what: "invalid submit" };
    if (submit !== true) return { ok: false, nosubmit: true, msg: "Enter 없이 글만 넣기는 아직 안 됩니다. Enter와 함께 보내세요", what: `text ${n} chars, no submit` };
    what = `text ${n} chars + enter`; args = (addr) => ["send", "--json", "--force", "--", addr, text];
  }
  const f = await findTerm(target, state, names, run);
  if (!f.addr) return { ok: false, msg: f.msg, what };
  const recent = (rates.get(f.addr) ?? []).filter((t) => now - t < TWRITE_WINDOW_MS && t <= now);
  if (recent.length >= TWRITE_RATE) return { ok: false, msg: "너무 빨리 보내고 있습니다. 잠시 뒤에 다시 보내세요", what: `${what}, rate limited` };
  rates.delete(f.addr); rates.set(f.addr, [...recent, now]); // re-inserted, so the map's first entry is the least recently written terminal
  if (rates.size > 50) rates.delete(rates.keys().next().value);
  const w = await run(args(f.addr));
  if (w.code !== 0) return { ok: false, msg: `${f.who}에 ${has(key) ? `${key}를 누르지` : "글을 보내지"} 못했습니다${hcErr(w)}`, what };
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const rd = await run(["read", f.addr, "--lines", String(SCREEN_LINES)]);
  const msg = has(key) ? `${f.who}에 ${key}를 눌렀습니다.` : `${f.who}에 글을 보냈습니다.`;
  return rd.code === 0 ? { ok: true, msg, lines: screenLines(rd.stdout), what } : { ok: true, msg: `${msg} 화면은 읽지 못했습니다`, what };
}
// The phone's answer to {t:"twrite"}: {t:"twriteack", id, ok, msg, lines?, nosubmit?}.
const twriteAck = (id, r) => ({ t: "twriteack", id, ok: Boolean(r.ok), msg: String(r.msg ?? ""), ...(Array.isArray(r.lines) ? { lines: r.lines } : {}), ...(r.nosubmit ? { nosubmit: true } : {}) });
// 이전 기록 더 보기: records of one inbox file further back than the phone has, read backward from byte `off` (the file's end when absent) in
// OLDER_WIN windows, never more than `scan` bytes or `max` bytes of lines per call. A line longer than OLDER_LINE_MAX is skipped.
// -> {list (oldest first), next: the byte offset to go on from (0: the file's start was reached)}, or null when the file is not a regular file.
const OLDER_WIN = 256 * 1024, OLDER_SCAN = 4 << 20, OLDER_OUT = 400 * 1024, OLDER_LINE_MAX = 1 << 20;
// pick: an optional filter (검색); only the records it keeps count toward `limit` and `max`.
function readOlder(p, meta, { before = 0, off = 0, limit = 40, scan = OLDER_SCAN, max = OLDER_OUT, pick = null } = {}) {
  let size;
  try { const st = fs.lstatSync(p); if (!st.isFile()) return null; size = st.size; } catch { return null; }
  const read = (from, to) => { const fd = fs.openSync(p, "r"); try { const b = Buffer.alloc(to - from); fs.readSync(fd, b, 0, b.length, from); return b; } finally { fs.closeSync(fd); } };
  let stop = Number.isInteger(off) && off > 0 && off <= size ? off : size; // everything from `stop` on has been read (a line start, or the end)
  const found = []; let scanned = 0, bytes = 0;
  while (stop > 0 && scanned < scan && found.length < limit && bytes < max) {
    let from = Math.max(0, stop - OLDER_WIN), buf = read(from, stop), cut = from > 0 ? buf.indexOf(0x0a) : -1;
    while (from > 0 && cut < 0 && stop - from < OLDER_LINE_MAX) { from = Math.max(0, stop - Math.min(OLDER_LINE_MAX, (stop - from) * 2)); buf = read(from, stop); cut = from > 0 ? buf.indexOf(0x0a) : -1; }
    scanned += buf.length;
    if (from > 0 && cut < 0) { stop = from; continue; } // one huge line: skipped
    const start = from > 0 ? from + cut + 1 : 0, body = buf.subarray(start - from);
    // lines of [start, stop), newest first, each with its start offset
    const lines = []; let pos = 0;
    while (pos < body.length) { const nl = body.indexOf(0x0a, pos); const e = nl < 0 ? body.length : nl; lines.push([start + pos, body.subarray(pos, e)]); pos = e + 1; }
    let next = start;
    for (let i = lines.length - 1; i >= 0; i--) {
      const [at, b] = lines[i];
      if (found.length >= limit || bytes >= max) { next = lines[i + 1][0]; break; }
      const r = b.length ? toRecord(meta, b.toString("utf8")) : null;
      if (r && (!(before > 0) || tsMs(r.rec.ts) <= before) && (!pick || pick(r))) { found.push(r); bytes += b.length; }
      if (i === 0) next = at;
    }
    stop = next;
  }
  return { list: found.reverse(), next: stop };
}
// {agent} or {hub} of the phone -> that inbox file's older records (OLDER_LIMIT, a channel's own conversation is denser).
const OLDER_LIMIT = 40;
function olderOf(dir, m) {
  const hub = m?.hub !== undefined;
  const name = String(hub ? m.hub : m?.agent ?? "");
  if (hub ? !SAFE_HUB.test(name) : !SAFE_AGENT.test(name)) return { ok: false, msg: hub ? "알 수 없는 채널" : "알 수 없는 에이전트", list: [], next: 0 };
  const p = hub ? path.join(dir, "po", `${name}.jsonl`) : path.join(dir, `${name}.jsonl`);
  const r = readOlder(p, hub ? { hub: name } : { agent: name }, { before: Number(m.before) || 0, off: Number(m.off) || 0, limit: hub ? OLDER_LIMIT * 4 : OLDER_LIMIT });
  return r ? { ok: true, ...r } : { ok: false, msg: "기록 파일이 없습니다", list: [], next: 0 };
}
// 검색 (#289): the phone's words over every inbox file, read backward like readOlder (newest files first, SEARCH_FILE bytes per file and
// SEARCH_SCAN in all), every word as a plain substring (case ignored; no pattern is ever built from the words). q: 1-100 characters after trim.
// -> {ok, list: [{agent, file, ts, kind, title, snip}] newest first (at most `max`), cut: true when a byte cap stopped the scan} or {ok:false, msg}.
const SEARCH_MAX = 50, SEARCH_FILE = 4 << 20, SEARCH_SCAN = 24 << 20, SEARCH_SNIP = 160;
const searchWords = (q) => q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
function searchSnip(text, ws, n = SEARCH_SNIP) {
  const t = String(text ?? "").replace(/\s+/g, " ").trim(), low = t.toLowerCase();
  const first = ws.reduce((m, w) => { const i = low.indexOf(w); return i >= 0 && (m < 0 || i < m) ? i : m; }, -1);
  const from = first > n / 3 ? first - Math.floor(n / 4) : 0;
  const s = t.slice(from, from + n);
  return `${from > 0 ? "…" : ""}${s}${from + n < t.length ? "…" : ""}`;
}
const searchText = (r) => (r.file === "po" ? ((r.rec.kind === "say" || (r.rec.kind === "me" && !r.rec.hc)) ? String(r.rec.body ?? "") : "")
  : r.rec.kind === "react" ? "" : `${r.rec.title ?? ""}\n${r.rec.body ?? ""}`);
function searchInbox(dir, q, { max = SEARCH_MAX, perFile = SEARCH_FILE, total = SEARCH_SCAN } = {}) {
  q = typeof q === "string" ? q.trim() : "";
  if (!q || q.length > 100) return { ok: false, msg: "검색어는 1~100자입니다", list: [] };
  const ws = searchWords(q);
  const files = new Tail(dir).list().map((f) => { try { const st = fs.lstatSync(f.p); return st.isFile() ? { ...f, at: st.mtimeMs, size: st.size } : null; } catch { return null; } })
    .filter(Boolean).sort((a, b) => b.at - a.at);
  const hits = []; let left = total, cut = false;
  for (const f of files) {
    if (left <= 0) { cut = true; break; }
    const scan = Math.min(perFile, left);
    const pick = (r) => { const t = searchText(r).toLowerCase(); return Boolean(t) && ws.every((w) => t.includes(w)); };
    const r = readOlder(f.p, f.meta, { limit: max, scan, max: OLDER_OUT * 4, pick });
    if (!r) continue;
    left -= f.size - r.next;
    if (r.next > 0) cut = true;
    for (const x of r.list) hits.push({ agent: x.agent, file: x.file, ts: x.rec.ts, kind: x.rec.kind, title: String(x.rec.title ?? "").slice(0, 120), snip: searchSnip(x.file === "po" ? x.rec.body : `${x.rec.title ?? ""} ${x.rec.body ?? ""}`, ws) });
  }
  hits.sort((a, b) => tsMs(b.ts) - tsMs(a.ts));
  return { ok: true, list: hits.slice(0, max), cut: cut || hits.length > max };
}

// 보고 속 사진 보기: one picture of the desk's picture folder by its file name (never a path): the name must be a plain file name, the file a regular
// file right in that folder (after links are resolved), at most MAX_IMG_BYTES, and its first bytes a PNG / JPEG / GIF / WebP.
const IMG_MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
function readImage(name, root = appHome()) {
  const bad = { ok: false, msg: "보낼 수 없는 사진입니다" };
  name = String(name ?? "");
  if (!IMG_NAME.test(name)) return bad;
  const folder = desk().imgDir(root), p = path.join(folder, name);
  if (path.dirname(p) !== folder || !desk().imgOk(root, p)) return bad;
  let real;
  try { real = fs.realpathSync(p); if (path.dirname(real) !== fs.realpathSync(folder)) return bad; } catch { return { ok: false, msg: "사진이 데스크톱에 없습니다" }; }
  let buf;
  try {
    const st = fs.statSync(real);
    if (!st.isFile()) return bad;
    if (st.size > desk().MAX_IMG_BYTES) return { ok: false, msg: "사진이 5MB보다 커서 보내지 않았습니다" };
    buf = fs.readFileSync(real);
  } catch { return { ok: false, msg: "사진을 읽지 못했습니다" }; }
  if (buf.length > desk().MAX_IMG_BYTES) return { ok: false, msg: "사진이 5MB보다 커서 보내지 않았습니다" };
  const mime = IMG_MIME[desk().sniffExt(buf)];
  return mime ? { ok: true, mime, buf } : { ok: false, msg: "사진 파일이 아닙니다" };
}
// The frames of one picture for the phone: IMG_CHUNK bytes each, base64 (96 KB, under BATCH_BYTES of plaintext per frame)
// ({t:"imgpart", id, ok, i, n, mime, data}); one frame {ok:false, msg} when it cannot go.
const IMG_CHUNK = 72 * 1024;
function imageFrames(id, name, root = appHome()) {
  const r = readImage(name, root);
  if (!r.ok) return [{ t: "imgpart", id, ok: false, msg: r.msg }];
  const n = Math.max(1, Math.ceil(r.buf.length / IMG_CHUNK));
  return Array.from({ length: n }, (_, i) => ({ t: "imgpart", id, ok: true, i, n, mime: r.mime, data: r.buf.subarray(i * IMG_CHUNK, (i + 1) * IMG_CHUNK).toString("base64") }));
}
// The lines this bridge pasted, per phone message id, for its 'Enter 누르기' (ENTER_TTL_MS, at most ENTER_REFS).
const ENTER_REFS = 50;
function rememberEnter(refs, id, res, now = Date.now()) {
  if (!SAFE_ID.test(String(id ?? "")) || !res?.ok || !SAFE_TERM.test(String(res.addr ?? "")) || !res.sent?.line) return;
  refs.delete(id); refs.set(id, { addr: res.addr, line: res.sent.line, who: res.who, at: now });
  for (const [k, v] of refs) if (refs.size > ENTER_REFS || !(now - v.at <= desk().ENTER_TTL_MS)) refs.delete(k); else break;
}

// ---- PR review on the phone (#324) ---------------------------------------------------------------------------------------------------
// {t:"pr", id, n, repo?, agent?} -> `gh pr view` + `gh pr diff` of that PR, the diff split per file and capped, in frames under BATCH_BYTES
// ({t:"pr", id, ok, i, parts, pr (frame 0), files:[{path, add, del, patch, cut}]}); one frame {ok:false, msg} when it cannot be read.
// No repo: the leader's own checkout says it (its terminal's cwd -> `git remote get-url origin`), so a bare "PR #12" in a report still opens.
const SAFE_REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const okRepo = (r) => SAFE_REPO.test(String(r ?? "")) && !/\/\.+$/.test(String(r)); // "owner/.." would be a path, not a repo
const PR_FIELDS = "number,title,state,url,headRefName,baseRefName,headRefOid,additions,deletions,changedFiles,mergeable,statusCheckRollup,files,isDraft";
const PR_SHA = /^[0-9a-f]{40}$/;
const PR_FILE_MAX = 40 * 1024, PR_TOTAL_MAX = 300 * 1024, PR_FILES_MAX = 300, PR_TIMEOUT = 20000;
// A GitHub remote or web URL -> "owner/repo" ("" for anything else): https, ssh and scp forms, with or without .git, or a /pull/N link.
function prRepoOf(url) {
  const m = /^(?:https?:\/\/(?:[^@/\s]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/.*)?$/.exec(String(url ?? "").trim());
  const r = m ? `${m[1]}/${m[2]}` : "";
  return okRepo(r) ? r : "";
}
// git quotes a path with spaces or non-ASCII bytes ("b/\355\225\234.md"): unquote it to the real UTF-8 name, so it matches gh's file list.
function gitPath(s) {
  s = String(s ?? "");
  if (!(s.length > 1 && s.startsWith('"') && s.endsWith('"'))) return s;
  const bytes = [], body = s.slice(1, -1), esc = { n: 10, t: 9, r: 13, '"': 34, "\\": 92, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== "\\") { bytes.push(...Buffer.from(c)); continue; }
    const o = /^[0-7]{3}/.exec(body.slice(i + 1));
    if (o) { bytes.push(parseInt(o[0], 8)); i += 3; } else { bytes.push(esc[body[i + 1]] ?? body.charCodeAt(i + 1)); i++; }
  }
  return Buffer.from(bytes).toString("utf8");
}
const stripAB = (p) => p.replace(/^[ab]\//, "");
// `gh pr diff` text -> {files:[{path, patch, add, del, cut}], full}. The patch keeps the meta lines (new file mode, rename from, Binary files …)
// and the hunks, not the index/---/+++ header the phone shows as the file row. Each patch stops at fileMax bytes and all of them at
// totalMax (whole lines only, cut: true); a file after the total is listed with an empty patch, and full says the cap was hit.
function splitDiff(text, { fileMax = PR_FILE_MAX, totalMax = PR_TOTAL_MAX } = {}) {
  const files = []; let cur = null, total = 0, full = false;
  for (const l of cleanText(text).split("\n")) {
    if (l.startsWith("diff --git ")) {
      const m = /^diff --git ("?a\/.*"?) ("?b\/.*"?)$/.exec(l);
      cur = { path: m ? stripAB(gitPath(m[2])) : "", lines: [], bytes: 0, add: 0, del: 0, cut: full, hunk: false };
      files.push(cur); continue;
    }
    if (!cur) continue;
    if (!cur.hunk) {
      let m;
      if ((m = /^\+\+\+ (.*)$/.exec(l))) { const p = gitPath(m[1]); if (p !== "/dev/null") cur.path = stripAB(p); continue; }
      if ((m = /^--- (.*)$/.exec(l))) { const p = gitPath(m[1]); if (p !== "/dev/null" && !cur.path) cur.path = stripAB(p); continue; }
      if (l.startsWith("index ")) continue;
      if ((m = /^rename to (.*)$/.exec(l))) cur.path = gitPath(m[1]);
      if (l.startsWith("@@")) cur.hunk = true;
    } else if (l[0] === "+") cur.add++; else if (l[0] === "-") cur.del++;
    if (cur.cut) continue;
    const b = Buffer.byteLength(l) + 1;
    if (total + b > totalMax) { full = true; cur.cut = true; continue; }
    if (cur.bytes + b > fileMax) { cur.cut = true; continue; }
    cur.lines.push(l); cur.bytes += b; total += b;
  }
  return { files: files.map((f) => ({ path: f.path, patch: f.lines.join("\n").replace(/\n+$/, ""), add: f.add, del: f.del, cut: f.cut })), full };
}
// statusCheckRollup (CheckRun {name, status, conclusion} or StatusContext {context, state}) -> counts and the names that failed.
const CHECK_FAIL = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
function checkSummary(rollup) {
  const r = { pass: 0, fail: 0, run: 0, skip: 0, total: 0, failed: [] };
  for (const c of Array.isArray(rollup) ? rollup : []) {
    if (!c || typeof c !== "object") continue;
    let v;
    if (c.__typename === "StatusContext" || (c.state !== undefined && c.status === undefined)) {
      const s = String(c.state ?? "").toUpperCase();
      v = s === "SUCCESS" ? "pass" : s === "PENDING" || s === "EXPECTED" ? "run" : "fail";
    } else if (String(c.status ?? "").toUpperCase() !== "COMPLETED") v = "run";
    else { const k = String(c.conclusion ?? "").toUpperCase(); v = k === "SUCCESS" ? "pass" : CHECK_FAIL.has(k) ? "fail" : "skip"; }
    r[v]++; r.total++;
    const name = cleanText(c.name ?? c.context ?? c.workflowName ?? "").trim().slice(0, 80);
    if (v === "fail" && name && !r.failed.includes(name) && r.failed.length < 10) r.failed.push(name);
  }
  return r;
}
const prPick = (v, list, dflt) => (list.includes(v) ? v : dflt);
const prNum = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0);
// gh pr view --json -> what the phone's header shows; every field checked, nothing passed through as it came.
function prSummary(j) {
  return {
    number: prNum(j?.number), title: cleanText(j?.title).slice(0, 300), state: prPick(j?.state, ["OPEN", "MERGED", "CLOSED"], ""), draft: j?.isDraft === true,
    url: /^https:\/\/github\.com\/[^\s"<>]+$/.test(String(j?.url ?? "")) ? String(j.url).slice(0, 300) : "",
    head: cleanText(j?.headRefName).slice(0, 120), base: cleanText(j?.baseRefName).slice(0, 120), sha: PR_SHA.test(String(j?.headRefOid ?? "")) ? j.headRefOid : "",
    add: prNum(j?.additions), del: prNum(j?.deletions), changed: prNum(j?.changedFiles),
    mergeable: prPick(j?.mergeable, ["MERGEABLE", "CONFLICTING"], "UNKNOWN"), checks: checkSummary(j?.statusCheckRollup),
  };
}
// gh's file list (its +/- are exact) joined with the diff's patches by path; files only in the diff (gh lists the first 100) come after.
// A listed file with no patch is cut when the diff was capped, else it simply has no text diff (binary, mode change).
function prFiles(list, patches, full = false) {
  const by = new Map((patches ?? []).map((p) => [p.path, p])), out = [], seen = new Set();
  for (const f of Array.isArray(list) ? list : []) {
    const p = cleanText(f?.path).slice(0, 400);
    if (!p || seen.has(p)) continue;
    seen.add(p); const d = by.get(p);
    out.push({ path: p, add: prNum(f.additions), del: prNum(f.deletions), patch: d?.patch ?? "", cut: d ? d.cut : full });
  }
  for (const d of patches ?? []) if (d.path && !seen.has(d.path)) { seen.add(d.path); out.push({ path: d.path.slice(0, 400), add: d.add, del: d.del, patch: d.patch, cut: d.cut }); }
  return out.slice(0, PR_FILES_MAX);
}
// The reply frames: files packed until a frame would pass `max` bytes of JSON (a file's patch is at most PR_FILE_MAX, so one always fits).
function prFrames(id, res, max = BATCH_BYTES) {
  if (!res?.ok) return [{ t: "pr", id, ok: false, msg: String(res?.msg ?? "PR을 읽지 못했습니다") }];
  const room = max - Buffer.byteLength(JSON.stringify({ t: "pr", id, ok: true, i: 0, parts: 0, pr: res.pr, files: [] })) - 32;
  const groups = []; let cur = [], size = 0;
  for (const f of res.files) {
    const b = Buffer.byteLength(JSON.stringify(f)) + 1;
    if (cur.length && size + b > room) { groups.push(cur); cur = []; size = 0; }
    cur.push(f); size += b;
  }
  groups.push(cur);
  return groups.map((files, i) => ({ t: "pr", id, ok: true, i, parts: groups.length, ...(i === 0 ? { pr: res.pr } : {}), files }));
}
// gh's failure -> a Korean line for the phone (stderr itself may hold account names, so it never goes out as it is).
function ghFail(err, stderr) {
  const s = `${stderr ?? ""} ${err?.message ?? ""}`;
  if (err?.code === "ENOENT") return "데스크톱에서 gh를 찾지 못했습니다";
  if (err?.killed || err?.signal === "SIGTERM") return "GitHub 응답이 늦습니다. 잠시 뒤 다시 열어 주세요";
  if (/auth login|not logged in|authentication|HTTP 401|Bad credentials/i.test(s)) return "데스크톱의 gh 로그인이 필요합니다";
  if (/Could not resolve|not found|HTTP 404/i.test(s)) return "PR을 찾지 못했습니다";
  if (/HTTP 403|rate limit/i.test(s)) return "GitHub가 요청을 거절했습니다 (권한이나 한도)";
  if (/HTTP 406|too large|exceeded/i.test(s)) return "diff가 너무 커서 GitHub가 보내지 않았습니다";
  if (/error connecting|dial tcp|network|timeout/i.test(s)) return "GitHub에 연결하지 못했습니다";
  return "PR을 읽지 못했습니다";
}
// execFile, no shell. gh: the launchd PATH's gh (or HERDR_GH), never prompting, plain text; a maxBuffer overflow keeps what was read.
const execRes = (bin, args, opt) => new Promise((resolve) => {
  execFile(bin, args, { windowsHide: true, ...opt }, (err, stdout, stderr) => resolve({ err, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }));
});
const ghRun = (args, { maxBuffer = 4 << 20, cwd } = {}) => execRes(process.env.HERDR_GH || "gh", args,
  { ...(cwd ? { cwd } : {}), env: { ...hcEnv(), GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_SPINNER_DISABLED: "1", NO_COLOR: "1" }, timeout: PR_TIMEOUT, maxBuffer });
const gitRun = (args) => execRes("git", args, { env: hcEnv(), timeout: 5000, maxBuffer: 1 << 16 });
// A leader -> the GitHub repo of the checkout its terminal sits in ("" when it is not open or not a GitHub clone).
async function agentRepo(agent, state, run = hcRun, git = gitRun) {
  if (!SAFE_AGENT.test(String(agent ?? ""))) return "";
  const addr = state?.last?.get(agent)?.terminal ?? "", all = await termsOf(run);
  const t = (SAFE_TERM.test(String(addr)) ? all.find((x) => x?.address === addr) : null) ?? all.find((x) => x?.name === agent);
  const cwd = String(t?.cwd ?? "");
  if (!path.isAbsolute(cwd) || cwd.includes("\0")) return "";
  const r = await git(["-C", cwd, "remote", "get-url", "origin"]);
  return r.err ? "" : prRepoOf(r.stdout);
}
async function phonePr(m, state, { run = hcRun, gh = ghRun, git = gitRun } = {}) {
  const n = Number(m?.n);
  if (!Number.isInteger(n) || n < 1 || n > 1e7) return { ok: false, msg: "PR 번호가 올바르지 않습니다" };
  const repo = m?.repo ? String(m.repo) : await agentRepo(m?.agent, state, run, git).catch(() => "");
  if (!repo) return { ok: false, msg: "이 워커의 저장소를 알 수 없습니다" };
  if (!okRepo(repo)) return { ok: false, msg: "저장소 이름이 올바르지 않습니다" };
  const [v, d] = await Promise.all([gh(["pr", "view", String(n), "-R", repo, "--json", PR_FIELDS]),
    gh(["pr", "diff", String(n), "-R", repo, "--color", "never"], { maxBuffer: 16 << 20 })]);
  if (v.err) return { ok: false, msg: ghFail(v.err, v.stderr) };
  const j = parseJson(v.stdout);
  if (!j || typeof j !== "object") return { ok: false, msg: "PR 정보를 읽지 못했습니다" };
  const over = d.err?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", sd = d.err && !over ? { files: [], full: false } : splitDiff(d.stdout);
  return { ok: true, pr: { ...prSummary(j), repo, ...(d.err && !over ? { nodiff: ghFail(d.err, d.stderr) } : {}) }, files: prFiles(j.files, sd.files, sd.full || over) };
}

// 머지 (#324): the person merges a PR from its sheet. The phone sends the head commit it showed; the bridge reads the PR again and merges only
// while it is still open, not a draft, mergeable and on that commit (gh --match-head-commit holds GitHub to it too), with a merge commit like
// `gh pr merge N --merge` on the desk. Failing CI is the person's call (the sheet warns); GitHub's branch protection still applies.
// The branch is kept, gh runs outside any checkout so it touches no local branch, and one merge per PR runs at a time.
function mergeBlock(j, sha) {
  if (j?.state === "MERGED") return "이미 머지된 PR입니다";
  if (j?.state !== "OPEN") return "열려 있는 PR이 아닙니다";
  if (j?.isDraft === true) return "초안 PR은 머지하지 않습니다";
  if (j?.headRefOid !== sha) return "PR에 새 커밋이 올라왔습니다. 다시 읽고 확인해 주세요";
  if (j?.mergeable === "CONFLICTING") return "충돌이 있어 머지할 수 없습니다";
  if (j?.mergeable !== "MERGEABLE") return "GitHub가 아직 머지 가능 여부를 계산 중입니다. 잠시 뒤에 다시 해 주세요";
  return "";
}
function mergeFail(err, stderr) {
  const s = `${stderr ?? ""} ${err?.message ?? ""}`;
  if (/head branch was modified|expected head|match-head-commit|Head sha/i.test(s)) return "PR에 새 커밋이 올라왔습니다. 다시 읽고 확인해 주세요";
  if (/required status check|review(?:s)? required|approving review|protected branch|base branch policy|branch protection/i.test(s)) return "브랜치 보호 규칙(필수 CI나 리뷰) 때문에 머지되지 않았습니다";
  if (/not mergeable|merge conflict/i.test(s)) return "충돌이 있어 머지할 수 없습니다";
  const g = ghFail(err, stderr);
  return g === "PR을 읽지 못했습니다" ? "머지하지 못했습니다" : g;
}
const mergeLocks = new Set();
// #482: a PR merged from the phone gets 🎉 by the person on the report of the worker that linked it (subchat.cjs celebrate).
const cheerMerge = (repo, n) => { try { require(path.join(__dirname, "..", "..", "herdr", "mods", "inbox", "subchat.cjs")).celebrate(desk().inboxDir(), { pr: n, repo, by: "나" }); } catch {} };
async function phonePrMerge(m, { gh = ghRun, locks = mergeLocks, cheer = cheerMerge } = {}) {
  const n = Number(m?.n), repo = String(m?.repo ?? ""), sha = String(m?.sha ?? "");
  if (!Number.isInteger(n) || n < 1 || n > 1e7) return { ok: false, msg: "PR 번호가 올바르지 않습니다" };
  if (!okRepo(repo)) return { ok: false, msg: "저장소 이름이 올바르지 않습니다" };
  if (!PR_SHA.test(sha)) return { ok: false, msg: "PR을 다시 읽고 머지해 주세요" };
  const key = `${repo}#${n}`;
  if (locks.has(key)) return { ok: false, msg: "이 PR을 머지하는 중입니다" };
  locks.add(key);
  try {
    const v = await gh(["pr", "view", String(n), "-R", repo, "--json", "state,isDraft,mergeable,headRefOid,baseRefName"], { cwd: os.tmpdir() });
    if (v.err) return { ok: false, msg: ghFail(v.err, v.stderr) };
    const j = parseJson(v.stdout);
    if (!j || typeof j !== "object") return { ok: false, msg: "PR 정보를 읽지 못했습니다" };
    const no = mergeBlock(j, sha);
    if (no) return { ok: false, msg: no, ...(j.state === "MERGED" ? { merged: true } : {}) };
    const r = await gh(["pr", "merge", String(n), "-R", repo, "--merge", "--match-head-commit", sha], { cwd: os.tmpdir() });
    if (r.err) return { ok: false, msg: mergeFail(r.err, r.stderr) };
    const base = cleanText(j.baseRefName).slice(0, 120);
    cheer(repo, n);
    return { ok: true, merged: true, msg: `PR #${n}을 ${base || "기본 브랜치"}에 머지했습니다` };
  } finally { locks.delete(key); }
}

// ---- what the phone sent, for the desk (docs/inbox-contract.md §2) ---------------------------------------------------------------
// One line per delivered reply in <inbox>/remote/sent.jsonl; the desk only reads it and shows it as the person's own bubble. Only written after
// `hc send` succeeded. The file is cut to its newer half past SENT_MAX_BYTES (the desk keeps the last 100 records anyway).
const SENT_MAX_BYTES = 256 * 1024;
let sentSeq = 0;
function appendCapped(dir, name, rec) {
  try {
    const d = path.join(dir, "remote"), f = path.join(d, name);
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    fs.appendFileSync(f, JSON.stringify(rec) + "\n", { mode: 0o600 });
    if (fs.statSync(f).size > SENT_MAX_BYTES) {
      const lines = fs.readFileSync(f, "utf8").split("\n").filter(Boolean);
      const tmp = `${f}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, lines.slice(Math.floor(lines.length / 2)).join("\n") + "\n", { mode: 0o600 });
      fs.renameSync(tmp, f);
    }
    return rec;
  } catch (e) { logErr(`${name}:`, e.message); return null; }
}
function appendRemoteSent(dir, s, now = Date.now()) {
  if (!s || (!s.to && !s.po)) return null;
  return appendCapped(dir, "sent.jsonl", { v: 1, id: `r-${now}-${++sentSeq}`, ts: new Date(now).toISOString(), ms: now, text: s.text, line: s.line, to: s.to || "", po: s.po || "", kind: s.kind, ...(s.direct ? { direct: true } : {}), src: "phone" });
}

// ---- the person's own emoji reactions (#289, docs/inbox-contract.md §2) ---------------------------------------------------------
// The desk keeps them in its shared store (REACT_KEY, a list of {k, e: [emoji], at}); nothing outside the desk can write there, so a reaction set on the
// phone becomes one SET line in <inbox>/remote/react.jsonl ({ms strictly increasing, k, e, on}) and the desk applies the lines newer than its mark
// (REACT_PHONE_KEY) on its next load. The phone is shown the desk's list (read-only from shared.json) with the lines the desk has not applied yet on top.
const REACT_KEY = "inbox.react", REACT_PHONE_KEY = "inbox.reactPhone", CHAT_KEY = "inbox.chat";
const RX_K = /^[\x21-\x7e]{1,80}$/;
let reactLast = 0, reactSeq = 0;
function appendRemoteReact(dir, x, now = Date.now()) {
  if (!x || typeof x.k !== "string" || !RX_K.test(x.k) || !desk().REACT_SET.includes(x.e) || typeof x.on !== "boolean") return null;
  // past the newest line in the file (#374: the Herdroom app appends too, and the desk skips a line at or below its mark); the read is cached (fileReacts)
  const ms = Math.max(Math.floor(now), reactLast + 1, (fileReacts(dir).at(-1)?.ms ?? 0) + 1);
  reactLast = ms;
  return appendCapped(dir, "react.jsonl", { v: 1, id: `x-${ms}-${++reactSeq}`, ms, k: x.k, e: x.e, on: x.on, src: "phone" });
}
// ---- desk actions started on the phone (#324) -------------------------------------------------------------------------------------
// 채널 추가 / 편집 / 보관 / 삭제, 코디네이터 켜기 / 새로 시작, Claude 새로 시작, 원격 연결 켜기: only the desk can run them, so each becomes one line in
// <inbox>/remote/act.jsonl ({v:1, id, ms strictly increasing, kind, ...}; inbox.cjs remoteActOp checks it) and the desk runs the lines newer than its
// mark (ACT_PHONE_KEY) on its next load. What came of each is in the desk's shared ACT_DONE_KEY [{id, text, bad, at}], sent to the phone as {t:"deskact"}.
const ACT_PHONE_KEY = "inbox.actPhone", ACT_DONE_KEY = "inbox.actDone", SPACES_KEY = "inbox.spaces", ARCHIVE_KEY = "inbox.archive";
let actLast = -1, actSeq = 0;
function appendRemoteAct(dir, x, now = Date.now()) {
  if (actLast < 0) {
    actLast = 0;
    try { const ls = fs.readFileSync(path.join(dir, "remote", "act.jsonl"), "utf8").trim().split("\n"); for (const l of ls.slice(-20)) { const m = Number(parseJson(l)?.ms); if (m > actLast) actLast = m; } } catch {}
  }
  const ms = Math.max(Math.floor(now), actLast + 1);
  const op = desk().remoteActOp({ ...(x && typeof x === "object" ? x : {}), v: 1, id: `a-${ms}-${actSeq + 1}`, ms });
  if (!op) return null;
  actLast = ms; actSeq++;
  return appendCapped(dir, "act.jsonl", { v: 1, ...op, src: "phone" });
}
// Did the desk's answers change since the last tick (not the first one)? Then what they did (a session left, a channel moved) is read again at once.
const actNews = (prevSig, sig) => Boolean(prevSig) && prevSig !== sig;
// The phone's view of the desk's answers: only well-formed rows, newest last.
function actDone(sh) {
  return (Array.isArray(sh?.[ACT_DONE_KEY]) ? sh[ACT_DONE_KEY] : [])
    .filter((x) => x && typeof x.id === "string" && x.id.length <= 64 && typeof x.text === "string")
    .map((x) => ({ id: x.id, text: x.text.slice(0, 300), bad: x.bad === true, at: Number(x.at) || 0 })).slice(-30);
}
function deskSpaces(sh) {
  return (Array.isArray(sh?.[SPACES_KEY]) ? sh[SPACES_KEY] : []).filter((x) => x && typeof x.id === "string" && x.id.length <= 64)
    .map((x) => ({ id: x.id, name: String(x.name ?? x.id).slice(0, 60), folder: typeof x.folder === "string" ? x.folder.slice(0, 1024) : "", busy: x.busy === true })).slice(0, 100); // #362: folder and busy for 폴더 바꾸기
}
// The rooms archived at the desk (ARCHIVE_KEY {po: ms}, a negative time = restored).
function archRooms(sh) {
  const o = sh?.[ARCHIVE_KEY];
  return o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o).filter((k) => Number(o[k]) > 0 && SAFE_HUB.test(k)).slice(0, 200) : [];
}
// The keys shared.json holds that the bridge reads (only these; the file is the desk's whole store). Re-read only when its mtime moved.
let shared_ = { at: -1, v: {} };
function readShared(home = appHome()) {
  const f = path.join(home, "shared.json");
  let at = 0; try { at = fs.statSync(f).mtimeMs; } catch { return (shared_ = { at: 0, v: {} }).v; }
  if (at !== shared_.at) {
    const o = parseJson((() => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } })()) ?? {};
    shared_ = { at, v: { [REACT_KEY]: o[REACT_KEY], [REACT_PHONE_KEY]: o[REACT_PHONE_KEY], [CHAT_KEY]: o[CHAT_KEY], [SEEN_KEY]: o[SEEN_KEY], [THREAD_SEEN_KEY]: o[THREAD_SEEN_KEY], [ACT_DONE_KEY]: o[ACT_DONE_KEY], [SPACES_KEY]: o[SPACES_KEY], [ARCHIVE_KEY]: o[ARCHIVE_KEY] } };
  }
  return shared_.v;
}
// ---- read state shared with the desk (#289) ------------------------------------------------------------------------------------
// The desk keeps what the person read in shared.json: SEEN_KEY {<room>: ms} (a channel's room is its po) and THREAD_SEEN_KEY
// {"<room>|<leader>": ms, "<room>|m:<key>": ms}. Only the desk writes that file, so the bridge reads it and never writes it. What the phone
// read goes to the bridge's own <inbox>/remote/seen.json ({"ch:<id>" | "ag:<leader>": ms}), which only the bridge writes (tmp + rename, 0600);
// another phone of the same desk gets both merged (max per key). #324: the desk reads seen.json too (inbox.cjs readRemoteSeen) and lays it over its
// own marks at render time (the newer wins); it never writes it.
const SEEN_KEY = "inbox.seen", THREAD_SEEN_KEY = "inbox.threadseen";
const SEEN_K = /^(ch|ag):[A-Za-z0-9._-]{1,64}$/, SEEN_FILE_MAX = 500;
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
function readSeenFile(dir) {
  const o = obj(parseJson((() => { try { return fs.readFileSync(path.join(dir, "remote", "seen.json"), "utf8"); } catch { return ""; } })()));
  const out = {};
  for (const [k, v] of Object.entries(o)) if (SEEN_K.test(k) && Number.isFinite(v) && v > 0) out[k] = Math.floor(v);
  return out;
}
// One phone's mark: k "ch:<channel id>" | "ag:<leader>", at its ms (not ahead of now by more than a minute). Kept when newer; the file holds
// the SEEN_FILE_MAX newest keys. -> the file's map after the write, or null when refused or not written.
function writeSeen(dir, k, at, now = Date.now()) {
  if (typeof k !== "string" || !SEEN_K.test(k) || !Number.isFinite(at) || at <= 0 || at > now + 60000) return null;
  const cur = readSeenFile(dir);
  if ((cur[k] ?? 0) >= at) return cur;
  cur[k] = Math.floor(at);
  const keep = Object.fromEntries(Object.entries(cur).sort((a, b) => b[1] - a[1]).slice(0, SEEN_FILE_MAX));
  try {
    const d = path.join(dir, "remote"), f = path.join(d, "seen.json"), tmp = `${f}.${process.pid}.tmp`;
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(keep), { mode: 0o600 });
    fs.renameSync(tmp, f);
    return keep;
  } catch (e) { try { fs.unlinkSync(path.join(dir, "remote", `seen.json.${process.pid}.tmp`)); } catch {} logErr("seen:", e.message); return null; }
}
// {"ch:<id>" | "ag:<leader>": ms} for the phone: the desk's marks (a room's to each channel of that room, a leader's thread mark in any room
// to that leader, the newest) with the phones' marks (own) laid on, max per key.
function seenMap(sh, channels = [], own = {}) {
  const out = {};
  const put = (k, v) => { v = Number(v); if (SEEN_K.test(k) && Number.isFinite(v) && v > 0 && v > (out[k] ?? 0)) out[k] = Math.floor(v); };
  for (const [room, ms] of Object.entries(obj(sh?.[SEEN_KEY]))) {
    put(`ch:${room}`, ms);
    for (const c of channels ?? []) if (c && c.po === room && c.id !== room) put(`ch:${c.id}`, ms);
  }
  for (const [k, ms] of Object.entries(obj(sh?.[THREAD_SEEN_KEY]))) {
    const i = k.indexOf("|"), who = i < 0 ? "" : k.slice(i + 1);
    if (who && !who.startsWith("m:") && SAFE_AGENT.test(who)) put(`ag:${who}`, ms);
  }
  for (const [k, ms] of Object.entries(obj(own))) put(k, ms);
  return out;
}
// Direct messages the person typed at the desk (its CHAT_KEY records with direct: true), for the phone to show as its own sent bubbles
// "데스크톱에서": the last DESK_DIRECT_MAX, only known fields. Channel messages are not here: they reach the phone as the hub's "me" lines.
const DESK_DIRECT_MAX = 100;
// #327 the desk's Claude usage line for the phone ({t:"usage", list}): the same files and parsing as the desk (inbox.cjs usageLine), file reads only.
// One entry per logged-in account ({name, selected, state, rows:[{label, percent, resetsAt}], detail?}); folders and file names never leave the desktop.
// `detail` (the usage panel): plan, account e-mail, per-model weekly rows, extra usage and the fetch error code, as usage-status/usage-detail.cjs
// left them in the same file (inbox.cjs usageDetail). Never a token: the file holds none.
function usageDetailOf(d, raw, now) {
  const x = raw ? d.usageDetail(raw, now) : null;
  if (!x || !(x.plan || x.account || x.models.length || x.extra || x.error)) return null;
  return { plan: x.plan, account: x.account, models: x.models.map((m) => ({ name: m.name.replace(/^Weekly · /, ""), percent: m.percent, resetsAt: m.resetsAt })), extra: x.extra, error: x.error, fetchedAt: x.fetchedAt };
}
function usageInfo(home = os.homedir(), now = Date.now()) {
  const d = desk(), rd = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
  const raw = rd(path.join(home, d.USAGE_FILE)), accts = d.usageAccounts(rd(path.join(home, d.USAGE_STORE)), home);
  const withDetail = (g, r) => { const det = usageDetailOf(d, r, now); return det ? { ...g, detail: det } : g; };
  if (!accts.length) { const rows = d.usageWith5h(d.parseUsage(raw, now)); return [withDetail({ name: "Claude", selected: true, state: rows ? "ok" : "none", rows }, raw)]; }
  const logins = d.usageLogins(rd(path.join(home, d.USAGE_LOGIN_CACHE)));
  return accts.map((a) => { const r = a.id ? rd(path.join(a.dir, "usage-limits.json")) : raw; return [d.usageSegment(a, r, logins, now), r]; })
    .map(([g, r]) => withDetail({ name: g.name, selected: g.selected, state: g.state, rows: d.usageWith5h(g.rows) }, r));
}
// With the usage panel's detail turned on (~/.herdr-inbox/usage-detail.json), the bridge also starts the detail fetch for every account (usage-detail.cjs kick:
// at most once per 5 minutes per account, detached), so the numbers stay fresh while no Claude Code status line is running. Off: kick does nothing.
function usageKick(home = os.homedir(), start) {
  let D = null;
  try { D = require(path.join(__dirname, "..", "..", "herdr", "mods", "usage-status", "usage-detail.cjs")); } catch { return 0; }
  if (!D.enabled(home)) return 0;
  const d = desk(), rd = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
  let accts = [];
  try { accts = d.usageAccounts(fs.readFileSync(path.join(home, d.USAGE_STORE), "utf8"), home); } catch {}
  const dirs = accts.length ? accts.map((a) => (a.id ? a.dir : null)) : [null];
  let n = 0;
  for (const dir of dirs) {
    const env = { home, ...(dir ? { CLAUDE_CONFIG_DIR: dir } : {}) };
    try { if (D.kick(rd(path.join(dir ?? path.join(home, ".claude"), "usage-limits.json")), env, Date.now(), start)) n++; } catch {}
  }
  return n;
}
// The usage panel's Codex and Antigravity cards (usage-status/agent-usage.cjs): file reads only here. With the detail on, `agy usage --json` is run in a
// child process at most every AGY_EVERY_MS (agent-usage.cjs keeps its own cache), so a slow agy never holds up the bridge.
const AGENT_USAGE = path.join(__dirname, "..", "..", "herdr", "mods", "usage-status", "agent-usage.cjs");
function agentUsage(home = os.homedir(), now = Date.now()) {
  try { return require(AGENT_USAGE).collect(process.env, home, { fetch: false }, now).cards.slice(0, 10); } catch { return []; }
}
let agyAt = 0, agyBusy = false;
function agentUsageKick(home = os.homedir(), now = Date.now()) {
  if (agyBusy || now - agyAt < 5 * 60 * 1000) return false;
  let on = false;
  try { on = require(path.join(__dirname, "..", "..", "herdr", "mods", "usage-status", "usage-detail.cjs")).enabled(home); } catch {}
  if (!on) return false;
  agyAt = now; agyBusy = true;
  execFile(process.execPath, [AGENT_USAGE, "--agy"], { timeout: 40000, windowsHide: true }, () => { agyBusy = false; });
  return true;
}
function deskDirect(sh, n = DESK_DIRECT_MAX) {
  const l = Array.isArray(sh?.[CHAT_KEY]) ? sh[CHAT_KEY] : [];
  const out = [];
  for (const r of l) {
    if (!r || r.direct !== true || typeof r.id !== "string" || !SAFE_ID.test(r.id) || !SAFE_AGENT.test(String(r.to ?? "")) || typeof r.text !== "string") continue;
    const ms = Number(r.ms) || tsMs(r.ts);
    if (!(ms > 0)) continue;
    out.push({ id: r.id, ms, text: r.text.slice(0, TEXT_MAX), to: r.to, po: SAFE_HUB.test(String(r.po ?? "")) ? r.po : "", status: typeof r.status === "string" ? r.status.slice(0, 16) : "" });
  }
  return out.sort((a, b) => a.ms - b.ms).slice(-n);
}
// #374 what the Herdroom desktop app wrote itself (src:"app"): its reaction ops in remote/react.jsonl and its direct messages in remote/sent.jsonl,
// for the phone even while the Herdr desk is off. Each file is read again (its last TAIL_BYTES) only when its mtime or size changed.
const appCache = new Map(); // file -> {sig, val}
function appFile(dir, name, parse) {
  const f = path.join(dir, "remote", name);
  let st;
  try { st = fs.statSync(f); } catch { appCache.delete(f); return []; }
  const sig = `${st.mtimeMs}|${st.size}`, c = appCache.get(f);
  if (c?.sig === sig && c.parse === parse) return c.val;
  let raw = "";
  try {
    const fd = fs.openSync(f, "r");
    try { const len = Math.min(st.size, TAIL_BYTES), buf = Buffer.alloc(len), got = fs.readSync(fd, buf, 0, len, st.size - len); raw = buf.subarray(0, got).toString("utf8"); if (st.size > len) raw = raw.slice(raw.indexOf("\n") + 1); }
    finally { fs.closeSync(fd); }
  } catch { return []; }
  const val = parse(raw.split("\n").filter((l) => l.trim()).map(parseJson));
  appCache.set(f, { sig, parse, val });
  return val;
}
// Every SET op [{id, ms, k, e, on}] in react.jsonl (this bridge's, and #374 the app's), checked like the desk's remoteReactOp (inbox.cjs readRemoteReact):
// a repeated id keeps its first line; ms order, the last REMOTE_REACT_MAX. The file is the truth, so a newer op wins after a bridge restart too.
function fileReactsOf(ls) {
  const out = [], seen = new Set();
  for (const o of ls) {
    if (!o || typeof o !== "object" || Array.isArray(o) || (o.v !== undefined && o.v !== 1)) continue;
    const id = typeof o.id === "string" && o.id.length <= 64 ? o.id : "";
    if (!id || typeof o.ms !== "number" || !Number.isFinite(o.ms) || o.ms <= 0 || typeof o.k !== "string" || !o.k || o.k.length > 80 || !desk().REACT_SET.includes(o.e) || typeof o.on !== "boolean") continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, ms: o.ms, k: o.k, e: o.e, on: o.on });
  }
  return out.sort((a, b) => a.ms - b.ms).slice(-desk().REMOTE_REACT_MAX);
}
const fileReacts = (dir) => appFile(dir, "react.jsonl", fileReactsOf);
// The app's direct messages to a leader, in deskDirect's shape; status "sent" (the app writes a line only once it was delivered).
// Text cleaned like the desk's remoteSentRecord; a repeated id keeps its first line (like readRemoteSent).
function appDirectOf(ls) {
  const out = [], seen = new Set();
  for (const r of ls) {
    if (!r || r.src !== "app" || r.direct !== true || typeof r.id !== "string" || !SAFE_ID.test(r.id) || !SAFE_AGENT.test(String(r.to ?? "")) || typeof r.text !== "string") continue;
    const text = desk().cleanText(r.text).trim().slice(0, TEXT_MAX);
    if (!text || typeof r.ms !== "number" || !Number.isFinite(r.ms) || r.ms <= 0 || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({ id: r.id, ms: r.ms, text, to: r.to, po: SAFE_HUB.test(String(r.po ?? "")) ? r.po : "", status: "sent" });
  }
  return out;
}
const appDirect = (dir) => appFile(dir, "sent.jsonl", appDirectOf);
// The desk's direct messages with the app's (#374): one entry per id (the desk's first), ms order, the newest n.
function directAll(sh, app = [], n = DESK_DIRECT_MAX) {
  const out = deskDirect(sh, Infinity), ids = new Set(out.map((x) => x.id));
  for (const x of Array.isArray(app) ? app : []) if (x && !ids.has(x.id)) { ids.add(x.id); out.push(x); }
  return out.sort((a, b) => a.ms - b.ms).slice(-n);
}

// {k: [emoji]}: the desk's list with the ops it has not applied yet (ms above its mark; #374 every op in react.jsonl, fileReacts) laid on top, in ms order.
function myReacts(sh, ops = []) {
  const out = desk().reactMine(sh?.[REACT_KEY]), mark = Number(sh?.[REACT_PHONE_KEY]) || 0;
  for (const o of [...ops].filter((x) => x.ms > mark).sort((a, b) => a.ms - b.ms)) {
    const cur = (out[o.k] ?? []).filter((e) => e !== o.e);
    if (o.on) cur.push(o.e);
    if (cur.length) out[o.k] = cur; else delete out[o.k];
  }
  return out;
}
// The id the desk stores the person's reactions on a record under (inbox.cjs rxKey of the timeline entry), or "" when the phone cannot know it:
// a report `l|<leader>|<ts>|<kind>`; a hub reply `po|<ms>|<text>`; a line typed into the hub terminal `me|<ms>|<text>` (text and ms as parsePoLines makes them).
function rxOf(file, line, o) {
  const rx = (key) => desk().rxKey({ key });
  if (!file.hub) return Number.isFinite(Date.parse(o.ts)) ? rx(`l|${file.agent}|${o.ts}|${o.kind}`) : "";
  const x = desk().parsePoLines(line)[0];
  if (!x) return "";
  if (!x.me) return rx(`po|${x.ms}|${x.text}`);
  return x.from ? "" : rx(`me|${x.ms}|${x.text}`);
}
// A typed hub line that the desk drew as one of its own records (a desk send, or a phone send in sent.jsonl) has that record's id instead (inbox.cjs timeline).
function hubMeRx(rec, recs) {
  const x = { ms: tsMs(rec.ts), text: desk().unwrapTags(String(rec.body ?? "")).trim() };
  const m = (recs ?? []).find((r) => r && typeof r.id === "string" && r.id && r.po === rec.hub && desk().hookProved([x], r));
  return m ? `m:${m.id}` : "";
}

// ---- desk schedules (예약) from the phone (#324) ----------------------------------------------------------------------------------
// The phone asks {t:"sched", id, op, ...} and gets {t:"sched", id, ok, ...} back. The bridge runs the desk's own schedules CLI
// (the installed copy, else this repo's) with node through execFile (no shell) and reads its one JSON line.
// The phone never sends a whole schedule: the bridge builds it here, from checked fields only. A new one runs in a folder an
// existing schedule already uses (the CLI's `options` list); an edit keeps every other field of the stored schedule
// (folder, model, account, the desk's pre-check command), so nothing the phone sends reaches a shell.
const SCHED_OPS = new Set(["list", "runs", "result", "toggle", "run", "validate", "save", "delete", "options"]);
const SCHED_ID = /^[0-9a-f]{8}$/; // schedules.cjs newId(): 4 random bytes in hex
const SCHED_PRESETS = new Set(["hourly", "daily", "weekdays", "weekly"]);
const SCHED_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const SCHED_NAME_MAX = 60, SCHED_PROMPT_MAX = 8000, SCHED_FOLDER_MAX = 1000, SCHED_TIMEOUT_MS = 20000, SCHED_RUNS_MAX = 20, SCHED_ITEMS_MAX = 200;
const CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
function schedCli() {
  const installed = path.join(appHome(), "mods", "schedules", "schedules.cjs");
  if (fs.existsSync(installed)) return installed;
  const repo = path.join(__dirname, "..", "..", "herdr", "mods", "schedules", "schedules.cjs");
  return fs.existsSync(repo) ? repo : null;
}
// One CLI call: its last stdout line as JSON. It exits 1 when it answers ok:false, so stdout is read whatever the exit code.
function schedExec(args, { cli = schedCli(), timeout = SCHED_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    if (!cli) { resolve({ ok: false, error: "데스크톱에 예약 기능이 설치되어 있지 않습니다" }); return; }
    execFile(process.execPath, [cli, ...args], { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      const line = String(stdout ?? "").trim().split("\n").pop();
      let out = null;
      try { out = JSON.parse(line); } catch {}
      if (out && typeof out === "object") resolve(out);
      else resolve({ ok: false, error: err?.killed ? "예약 도구가 제때 답하지 않았습니다" : "예약 도구의 답을 읽지 못했습니다" });
    });
  });
}
const schedStr = (v, max) => (typeof v === "string" ? v : "").slice(0, max);
const schedWarn = (w) => schedStr(typeof w === "string" ? w : w?.text ?? w?.message ?? "", 200);
// The schedule the phone picked: a preset only (cron and RRULE stay on the desk).
function schedPreset(s) {
  if (!s || typeof s !== "object" || !SCHED_PRESETS.has(s.preset) || typeof s.time !== "string" || !SCHED_TIME.test(s.time)) return null;
  if (s.preset !== "weekly") return { kind: "preset", preset: s.preset, time: s.time };
  return Number.isInteger(s.weekday) && s.weekday >= 0 && s.weekday <= 6 ? { kind: "preset", preset: "weekly", time: s.time, weekday: s.weekday } : null;
}
// Checks one phone request; returns {ok:true, req} with only the fields its op uses, or {ok:false, msg} in Korean.
function schedRequest(m) {
  const op = m?.op;
  if (!SCHED_OPS.has(op)) return { ok: false, msg: "알 수 없는 예약 요청입니다" };
  const req = { op };
  if (["runs", "result", "toggle", "run", "delete"].includes(op) || ((op === "save" || op === "validate") && m.sid !== undefined)) {
    if (typeof m.sid !== "string" || !SCHED_ID.test(m.sid)) return { ok: false, msg: "예약 id가 올바르지 않습니다" };
    req.sid = m.sid;
  }
  if (op === "result") {
    if (typeof m.rid !== "string" || !SCHED_ID.test(m.rid)) return { ok: false, msg: "실행 id가 올바르지 않습니다" };
    req.rid = m.rid;
  }
  if (op === "toggle") {
    if (typeof m.on !== "boolean") return { ok: false, msg: "켜기·끄기 값이 올바르지 않습니다" };
    req.on = m.on;
  }
  if (op === "validate" || op === "save") {
    const edit = Boolean(req.sid);
    if (!edit || m.name !== undefined) {
      if (typeof m.name !== "string" || CTRL_RE.test(m.name) || !m.name.trim()) return { ok: false, msg: "이름을 입력하세요" };
      if (m.name.trim().length > SCHED_NAME_MAX) return { ok: false, msg: `이름은 ${SCHED_NAME_MAX}자 이하여야 합니다` };
      req.name = m.name.trim();
    }
    if (!edit || m.prompt !== undefined) {
      if (typeof m.prompt !== "string" || !m.prompt.trim()) return { ok: false, msg: "프롬프트를 입력하세요" };
      if (m.prompt.length > SCHED_PROMPT_MAX) return { ok: false, msg: `프롬프트는 ${SCHED_PROMPT_MAX}자 이하여야 합니다` };
      if (m.prompt.includes("\u0000")) return { ok: false, msg: "프롬프트에 쓸 수 없는 글자가 있습니다" };
      req.prompt = m.prompt;
    }
    if (!edit || m.schedule !== undefined) {
      const s = schedPreset(m.schedule);
      if (!s) return { ok: false, msg: "반복(매시간·매일·평일·매주)과 시각을 고르세요" };
      req.schedule = s;
    }
    if (!edit) {
      if (typeof m.folder !== "string" || !m.folder || m.folder.length > SCHED_FOLDER_MAX || CTRL_RE.test(m.folder) || !path.isAbsolute(m.folder)) return { ok: false, msg: "작업 폴더를 고르세요" };
      req.folder = m.folder;
      const program = m.program ?? "claude";
      const ids = require(path.join(__dirname, "..", "..", "herdr", "agent-kinds", "agent-kinds.cjs")).IDS;
      if (!ids.includes(program)) return { ok: false, msg: `프로그램은 ${ids.join(", ")} 중 하나여야 합니다` };
      req.program = program;
    }
  }
  return { ok: true, req };
}
// ---- 에이전트 CLI (the settings window's agent CLI section) ----------------------------------------------------------------------------
// The phone reads and changes agent-cli.json (which CLI, model, effort and permission the coordinator and the workers start with) and the Codex /
// Antigravity accounts through the same CLIs the settings window calls (agent-cli.cjs, agent-account.cjs), each in a child process: they may run
// `agy models`, `codex login status` or hc. Login from the phone is the code (device) login only: a browser on this Mac is no use to a phone.
// m = {op: "get"} | {op: "set", patch: {channel?, coordinator?, worker?}} (with channel: that channel's own roles, null = back to the default) | {op: "acct", kind, cmd: "select" | "add" | "login" | "status" | "cancel" | "check" | "code", id?, label?, code?}
const AGENT_CLI = path.join(__dirname, "..", "..", "herdr", "mods", "inbox", "agent-cli.cjs");
const AGENT_ACCOUNT = path.join(__dirname, "..", "..", "herdr", "agent-account", "agent-account.cjs");
const CHANNEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$/; // agent-cli.cjs CHANNEL_RE
const ACCT_KINDS = ["codex", "antigravity"], ACCT_ID = /^[a-z0-9][a-z0-9-]{0,18}$/, LOGIN_CODE = /^[A-Za-z0-9._~:/#=+-]{4,300}$/;
const nodeJson = (args, timeout = 30000) => new Promise((resolve) => {
  execFile(process.execPath, args, { env: hcEnv(), timeout, maxBuffer: 1 << 20, windowsHide: true }, (err, stdout) => {
    const o = parseJson(String(stdout ?? "").trim().split("\n").pop());
    resolve(o && typeof o === "object" ? o : { ok: false, error: err ? String(err.message).slice(0, 120) : "응답을 읽지 못했습니다" });
  });
});
const agentErr = (o, fallback) => String(o?.error || o?.message || fallback).slice(0, 200);
const LOGIN_KEEP = ["state", "id", "label", "url", "screen", "device", "startedAt", "message"];
const loginView = (o) => Object.fromEntries(LOGIN_KEEP.filter((k) => o?.[k] !== undefined && o[k] !== null).map((k) => [k, typeof o[k] === "string" ? o[k].slice(0, k === "screen" ? 1200 : 500) : o[k]]));
function acctView(o) {
  if (!o || o.ok === false) return { ok: false, msg: agentErr(o, "계정 목록을 읽지 못했습니다") };
  const st = (x) => (x && typeof x === "object" ? { loggedIn: typeof x.loggedIn === "boolean" ? x.loggedIn : null, method: typeof x.authMethod === "string" ? x.authMethod.slice(0, 20) : "" } : null);
  return { ok: true, multi: o.multi === true, accounts: (Array.isArray(o.accounts) ? o.accounts : []).slice(0, 9).map((a) => ({ id: typeof a.id === "string" && ACCT_ID.test(a.id) ? a.id : null, label: String(a.label ?? "").slice(0, 40), selected: a.selected === true, status: st(a.status) })) };
}
async function agentsGet(run = nodeJson) {
  const [cli, kinds, ...rest] = await Promise.all([run([AGENT_CLI, "get"]), run([AGENT_CLI, "kinds"]), ...ACCT_KINDS.flatMap((k) => [run([AGENT_ACCOUNT, k, "list"]), run([AGENT_ACCOUNT, k, "login", "status"])])]);
  const accts = {}, login = {};
  ACCT_KINDS.forEach((k, i) => { accts[k] = acctView(rest[i * 2]); login[k] = loginView(rest[i * 2 + 1]); });
  const kindView = (k) => ({ id: k.id, label: k.label, models: (k.models ?? []).slice(0, 40), modelNames: k.modelNames ?? {}, efforts: k.efforts ?? [], permModes: k.permModes ?? [], defaultModel: k.defaultModel ?? "", defaultEffort: k.defaultEffort ?? "" });
  return {
    ok: cli?.ok === true, ...(cli?.ok === true ? { store: cli.store, effective: cli.effective, chans: cli.channels ?? {} } : { msg: agentErr(cli, "에이전트 CLI 설정을 읽지 못했습니다") }),
    kinds: Array.isArray(kinds?.kinds) ? kinds.kinds.map(kindView) : [], accts, login,
  };
}
const AGENT_ROLES = ["coordinator", "worker", "reviewer"]; // agent-cli.cjs ROLES
async function agentsAnswer(m, { run = nodeJson, hc = hcRun } = {}) {
  const op = m?.op;
  if (op === "get") return agentsGet(run);
  if (op === "set") {
    const p = m.patch;
    if (!p || typeof p !== "object" || Array.isArray(p)) return { ok: false, msg: "설정 값이 올바르지 않습니다" };
    const patch = {};
    if (p.channel !== undefined) {
      if (typeof p.channel !== "string" || !CHANNEL_ID.test(p.channel)) return { ok: false, msg: "채널을 알 수 없습니다" };
      patch.channel = p.channel;
    }
    for (const role of AGENT_ROLES) {
      const r = p[role];
      if (r === undefined) continue;
      if (r === null && patch.channel) { patch[role] = null; continue; }
      if (!r || typeof r !== "object" || Array.isArray(r)) return { ok: false, msg: "설정 값이 올바르지 않습니다" };
      patch[role] = {};
      for (const f of ["program", "model", "effort", "perm"]) if (r[f] !== undefined) { if (typeof r[f] !== "string" || r[f].length > 100 || CTRL_RE.test(r[f])) return { ok: false, msg: "설정 값이 올바르지 않습니다" }; patch[role][f] = r[f]; }
    }
    if (!AGENT_ROLES.some((role) => role in patch)) return { ok: false, msg: "바꿀 값이 없습니다" };
    const o = await run([AGENT_CLI, "set", JSON.stringify(patch)]);
    return o.ok === true ? { ok: true, store: o.store, effective: o.effective, chans: o.channels ?? {} } : { ok: false, msg: agentErr(o, "저장하지 못했습니다") };
  }
  if (op !== "acct" || !ACCT_KINDS.includes(m.kind)) return { ok: false, msg: "알 수 없는 요청" };
  const k = m.kind, id = m.id === null || m.id === undefined || m.id === "" ? null : String(m.id);
  if (id !== null && !ACCT_ID.test(id)) return { ok: false, msg: "목록에 없는 계정입니다" };
  const idArgs = id ? ["--id", id] : [];
  const done = async (o) => (o.ok === false ? { ok: false, msg: agentErr(o, "처리하지 못했습니다"), login: loginView(o.login) } : { ok: true, ...(o.warning ? { msg: String(o.warning).slice(0, 200) } : {}), accts: acctView(await run([AGENT_ACCOUNT, k, "list"])), login: loginView(o.login ?? await run([AGENT_ACCOUNT, k, "login", "status"])) });
  switch (m.cmd) {
    case "select": return done(await run([AGENT_ACCOUNT, k, "select", ...idArgs]));
    case "add": {
      if (typeof m.label !== "string" || !m.label.trim() || m.label.length > 40 || CTRL_RE.test(m.label)) return { ok: false, msg: "계정 이름을 확인하세요" };
      return done(await run([AGENT_ACCOUNT, k, "add", "--label", m.label.trim()]));
    }
    case "login": return done(await run([AGENT_ACCOUNT, k, "login", "start", ...idArgs, "--device"]));
    case "cancel": return done(await run([AGENT_ACCOUNT, k, "login", "cancel"]));
    case "check": { // 로그인 상태 다시 확인: every account's `<cli> login status`, one after another (the cache the settings window reads too)
      const l = acctView(await run([AGENT_ACCOUNT, k, "list"]));
      for (const a of (l.accounts ?? []).slice(0, 9)) await run([AGENT_ACCOUNT, k, "status", ...(a.id ? ["--id", a.id] : []), "--refresh"]);
      return done({ ok: true });
    }
    case "status": { const o = await run([AGENT_ACCOUNT, k, "login", "status"]); return { ok: true, login: loginView(o), ...(o.state === "done" ? { accts: acctView(await run([AGENT_ACCOUNT, k, "list"])) } : {}) }; }
    case "code": { // Antigravity's code login: the code the browser showed goes into the login terminal, like typing it there
      if (typeof m.code !== "string" || !LOGIN_CODE.test(m.code.trim())) return { ok: false, msg: "코드를 확인하세요" };
      const st = await run([AGENT_ACCOUNT, k, "login", "status"]);
      if (!["starting", "waiting"].includes(st.state) || !SAFE_TERM.test(String(st.terminal ?? ""))) return { ok: false, msg: "진행 중인 로그인이 없습니다", login: loginView(st) };
      const w = await hc(["send", "--json", "--force", "--", st.terminal, m.code.trim()]);
      return w.code === 0 ? { ok: true, msg: "코드를 넣었습니다", login: loginView(st) } : { ok: false, msg: "로그인 터미널에 코드를 넣지 못했습니다", login: loginView(st) };
    }
    default: return { ok: false, msg: "알 수 없는 요청" };
  }
}
// The spec handed to the CLI's validate / save: a new schedule from fixed defaults, an edit from the stored one with only name, prompt and time changed.
function schedSpec(req, stored) {
  if (stored) {
    const keep = ["id", "name", "enabled", "program", "prompt", "model", "effort", "account", "schedule", "timezone", "graceMinutes", "notify", "precheck", "folder", "reuseSession", "createdAt"];
    const spec = Object.fromEntries(keep.filter((k) => stored[k] !== undefined).map((k) => [k, stored[k]]));
    for (const k of ["name", "prompt", "schedule"]) if (req[k] !== undefined) spec[k] = req[k];
    return spec;
  }
  return { name: req.name, enabled: true, program: req.program, prompt: req.prompt, model: "", effort: "", account: "", schedule: req.schedule,
    notify: "problems", precheck: null, folder: { mode: "existing", path: req.folder }, reuseSession: false };
}
// What a run's agent answered (#324): the schedules mod records the terminal it ran in and when it sent the prompt; the po-hook's
// session record (<inbox>/session/<terminal>.json, herdr/mods/inbox/session.cjs) names that terminal's Claude transcript. The answer
// is the last assistant text after that prompt and before the next one typed in the same session (a reused session's next run).
// A Codex run, a record since replaced by another session on the same terminal, or a transcript outside ~/.claude/projects gives null.
const SCHED_RESULT_MAX = 60000, SCHED_RESULT_PEEK = 1200, TRANSCRIPT_TAIL = 16 * 1024 * 1024, SCHED_SLACK_MS = 10000, SCHED_LATE_MS = 120000;
const SAFE_TID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const isPrompt = (c) => (typeof c === "string" ? c.trim() !== "" : Array.isArray(c) && c.some((b) => b?.type === "text") && !c.some((b) => b?.type === "tool_result"));
function transcriptAnswer(text, from) {
  let started = false, last = null, lastId = null;
  for (const line of String(text).split("\n")) {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || e.isSidechain || (e.type !== "user" && e.type !== "assistant")) continue;
    const c = e.message?.content;
    if (e.type === "user") {
      if (e.isMeta || e.isCompactSummary || e.isVisibleInTranscriptOnly || !isPrompt(c)) continue; // a compaction summary is not a new prompt
      if (started) break;
      const t = Date.parse(e.timestamp);
      if (t > from + SCHED_LATE_MS) break; // the first prompt after this run's is far later: another session now owns the terminal
      if (t >= from - SCHED_SLACK_MS) started = true;
      continue;
    }
    if (!started) continue;
    const txt = (typeof c === "string" ? [c] : Array.isArray(c) ? c.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text) : []).join("\n").trim();
    if (!txt) continue;
    const id = typeof e.message?.id === "string" ? e.message.id : null;
    if (id && id === lastId) last += "\n\n" + txt; else { last = txt; lastId = id; }
  }
  return last;
}
const resultCache = new Map();
async function runResult(r, dir = inboxDir(), home = os.homedir()) {
  try {
    if (!r || typeof r.terminal !== "string" || !SAFE_TID.test(r.terminal) || !Number.isFinite(r.sentAt)) return null;
    const rec = JSON.parse(await fs.promises.readFile(path.join(dir, "session", `${r.terminal}.json`), "utf8"));
    const p = rec?.path;
    if (rec?.kind) return null; // a Codex or Antigravity session (session.cjs records its kind): its transcript is not Claude's format
    if (typeof p !== "string" || !path.isAbsolute(p) || !p.endsWith(".jsonl") || p.includes("\0")) return null;
    const real = await fs.promises.realpath(p), root = await fs.promises.realpath(path.join(home, ".claude", "projects"));
    if (!real.startsWith(root + path.sep)) return null;
    const st = await fs.promises.stat(real);
    const key = `${real}|${st.size}|${st.mtimeMs}|${r.sentAt}`;
    if (resultCache.has(key)) return resultCache.get(key);
    const len = Math.min(st.size, TRANSCRIPT_TAIL), buf = Buffer.alloc(len), fh = await fs.promises.open(real, "r");
    try { await fh.read(buf, 0, len, st.size - len); } finally { await fh.close(); }
    const out = transcriptAnswer(buf.toString("utf8"), r.sentAt);
    if (resultCache.size >= 50) resultCache.delete(resultCache.keys().next().value);
    resultCache.set(key, out);
    return out;
  } catch { return null; }
}
// One run as the phone shows it.
const schedRun = (r) => (r && typeof r === "object" ? {
  id: schedStr(r.id, 16), status: schedStr(r.status, 20), trigger: schedStr(r.trigger, 20),
  ...Object.fromEntries(["scheduledAt", "startedAt", "finishedAt"].filter((k) => Number.isFinite(r[k])).map((k) => [k, r[k]])),
  ...(r.error ? { error: schedStr(String(r.error), 300) } : {}),
} : null);
// One schedule as the phone shows it (the prompt cut to `cut` characters).
function schedItem(a, cut = SCHED_PROMPT_MAX) {
  const s = a.schedule && typeof a.schedule === "object" ? a.schedule : {};
  return {
    id: schedStr(a.id, 16), name: schedStr(a.name, SCHED_NAME_MAX), enabled: a.enabled === true, program: schedStr(a.program, 10),
    model: schedStr(a.model, 80), effort: schedStr(a.effort, 40), prompt: schedStr(a.prompt, cut), ...(typeof a.prompt === "string" && a.prompt.length > cut ? { cut: true } : {}),
    schedule: s.kind === "preset" ? schedPreset(s) ?? { kind: "preset", preset: schedStr(s.preset, 10), time: schedStr(s.time, 5) } : { kind: schedStr(s.kind, 10), text: schedStr(s.cron ?? s.rrule ?? "", 200) },
    summary: schedStr(a.summary, 300), timezone: schedStr(a.timezone, 60), folder: schedStr(a.folder?.path, SCHED_FOLDER_MAX), worktree: a.folder?.mode === "worktree",
    nextRun: Number.isFinite(a.nextRun) ? a.nextRun : null, last: schedRun(a.last),
    warnings: Array.isArray(a.warnings) ? a.warnings.slice(0, 3).map(schedWarn).filter(Boolean) : [],
  };
}
// An answer is one frame: prompts are cut shorter, then the list, until it fits BATCH_BYTES.
function schedFit(res) {
  const size = (o) => Buffer.byteLength(JSON.stringify(o));
  if (size(res) <= BATCH_BYTES) return res;
  const recut = (x, n) => (x && typeof x.prompt === "string" && x.prompt.length > n ? { ...x, prompt: x.prompt.slice(0, n), cut: true } : x);
  for (const n of [2000, 400, 80]) {
    res = { ...res, ...(res.list ? { list: res.list.map((x) => recut(x, n)) } : {}), ...(res.item ? { item: recut(res.item, n) } : {}) };
    if (size(res) <= BATCH_BYTES) return res;
  }
  while (res.list?.length && size(res) > BATCH_BYTES) res = { ...res, list: res.list.slice(0, Math.floor(res.list.length * 0.8)), more: true };
  for (const n of [400, 120]) {
    if (!res.runs?.length || size(res) <= BATCH_BYTES) break;
    res = { ...res, runs: res.runs.map((x) => (typeof x.result === "string" && x.result.length > n ? { ...x, result: x.result.slice(0, n), resultCut: true } : x)) };
  }
  while (res.runs?.length && size(res) > BATCH_BYTES) res = { ...res, runs: res.runs.slice(0, -1) };
  return res;
}
const schedErr = (out, dflt) => ({ ok: false, msg: schedStr(out?.error || (Array.isArray(out?.errors) && out.errors[0]) || dflt, 300) });
// Runs one checked request through the CLI. `exec` is schedExec (a test passes its own).
async function schedAnswer(m, exec = schedExec, result = runResult) {
  const chk = schedRequest(m);
  if (!chk.ok) return { ok: false, msg: chk.msg };
  const q = chk.req;
  const listed = async () => { const o = await exec(["list"]); return o?.ok && Array.isArray(o.automations) ? o : null; };
  if (q.op === "list") {
    const o = await listed();
    if (!o) return schedErr(null, "예약 목록을 읽지 못했습니다");
    return schedFit({ ok: true, now: Number.isFinite(o.now) ? o.now : Date.now(), timezone: schedStr(o.timezone, 60), list: o.automations.slice(0, SCHED_ITEMS_MAX).map((a) => schedItem(a, 1000)) });
  }
  if (q.op === "runs") {
    const [r, o] = await Promise.all([exec(["runs", q.sid]), listed()]);
    if (!r?.ok) return schedErr(r, "실행 기록을 읽지 못했습니다");
    const a = o?.automations.find((x) => x.id === q.sid);
    const raw = (Array.isArray(r.runs) ? r.runs : []).slice(0, SCHED_RUNS_MAX).filter((x) => x && typeof x === "object");
    const runs = await Promise.all(raw.map(async (x) => {
      const t = await result(x);
      return { ...schedRun(x), ...(typeof t === "string" && t ? { result: t.slice(0, SCHED_RESULT_PEEK), ...(t.length > SCHED_RESULT_PEEK ? { resultCut: true } : {}) } : {}) };
    }));
    return schedFit({ ok: true, ...(a ? { item: schedItem(a) } : {}), runs });
  }
  if (q.op === "result") {
    const r = await exec(["runs", q.sid]);
    if (!r?.ok) return schedErr(r, "실행 기록을 읽지 못했습니다");
    const run = (Array.isArray(r.runs) ? r.runs : []).find((x) => x?.id === q.rid);
    if (!run) return { ok: false, msg: "실행 기록을 찾지 못했습니다" };
    const t = await result(run);
    if (typeof t !== "string" || !t) return { ok: false, msg: "이 실행의 결과를 찾지 못했습니다. 데스크 터미널에서 확인하세요" };
    return schedFit({ ok: true, text: t.slice(0, SCHED_RESULT_MAX), ...(t.length > SCHED_RESULT_MAX ? { cut: true } : {}) });
  }
  if (q.op === "toggle") { const o = await exec(["toggle", q.sid, q.on ? "on" : "off"]); return o?.ok ? { ok: true, enabled: o.enabled === true } : schedErr(o, "바꾸지 못했습니다"); }
  if (q.op === "run") { const o = await exec(["run", q.sid, "--manual"]); return o?.ok ? { ok: true, runId: schedStr(o.runId, 40) } : schedErr(o, "실행하지 못했습니다"); }
  if (q.op === "delete") { const o = await exec(["delete", q.sid]); return o?.ok ? { ok: true } : schedErr(o, "지우지 못했습니다"); }
  if (q.op === "options") {
    const o = await exec(["options"]);
    if (!o?.ok) return schedErr(o, "선택지를 읽지 못했습니다");
    const folders = (Array.isArray(o.folders) ? o.folders : []).filter((f) => typeof f === "string" && f.length <= SCHED_FOLDER_MAX).slice(0, 50);
    return schedFit({ ok: true, folders });
  }
  // validate / save
  let stored = null;
  if (q.sid) {
    const o = await listed();
    stored = o?.automations.find((x) => x.id === q.sid) ?? null;
    if (!stored) return { ok: false, msg: "예약을 찾지 못했습니다" };
  } else {
    const o = await exec(["options"]);
    if (!o?.ok) return schedErr(o, "작업 폴더 목록을 읽지 못했습니다");
    if (!(Array.isArray(o.folders) ? o.folders : []).includes(q.folder)) return { ok: false, msg: "작업 폴더는 데스크톱 예약이 쓰는 폴더 중에서 고르세요" };
  }
  const b64 = Buffer.from(JSON.stringify(schedSpec(q, stored))).toString("base64");
  const o = await exec([q.op, "--b64", b64]);
  if (q.op === "validate") {
    if (!o || typeof o !== "object" || !Array.isArray(o.errors)) return schedErr(o, "검사하지 못했습니다");
    return { ok: true, valid: o.ok === true, errors: o.errors.slice(0, 5).map((e) => schedStr(e, 200)), warnings: (Array.isArray(o.warnings) ? o.warnings : []).slice(0, 3).map(schedWarn).filter(Boolean),
      next: (Array.isArray(o.next) ? o.next : []).filter(Number.isFinite).slice(0, 3), summary: schedStr(o.summary, 300) };
  }
  return o?.ok && o.automation ? schedFit({ ok: true, item: schedItem(o.automation) }) : schedErr(o, "저장하지 못했습니다");
}

// ---- pairing / running ----------------------------------------------------------------------------------------------------------
// #400 the thread list of one channel for the phone ({t:"threads"}): the desk's own pipeline (collect -> timeline -> msgThreads -> threadList) on the same files, so the
// 진행 중 / 유휴 / 해결됨 rows and counts are the desk's. // data = desk().collect(dir); terms = `hc ls --json`; shared = readShared(); seen = {"ch:<id>": ms}.
// #404 `hide` tells which hub lines sit in a worker's thread on the desk (the person's line typed there and the 코디네이터's answer to it), so the phone's channel body leaves them out
// and that worker's thread screen shows them: ms = {<line time>: worker} for the 코디네이터's lines, pid = {<prompt id>: worker} for the person's lines.
const THREAD_ROWS = 100, THREAD_BYTES = 150 * 1024; // the relay drops a frame over 256 KB: rows are cut (newest kept) until the answer fits
function hiddenLines(roots) {
  const ms = {}, pid = {};
  for (const th of roots ?? []) {
    if (th.kind !== "lead") continue;
    for (const e of th.items) {
      if (e.who === "me" && e.pid) pid[e.pid] = th.lead;
      else if (e.who === "po" || (e.who === "me" && e.typed)) ms[e.ms] = th.lead;
    }
  }
  return { ms, pid }; // the desk reads the newest 100 hub lines (MAX_PO), so this stays small
}
// #475 `hc ls --json` prints no labels, so a live worker's channel (its parent hub's id label) is unknown: the hub terminals get their labels back from
// `hubs` ({id: address}, hubAddress), names = loadNames(). A terminal that has labels keeps them.
function hubLabeled(terms, hubs = {}, names = null) {
  if (!names?.labelRole || !names.hubRole || !names.hubIdLabel) return terms;
  const at = new Map(Object.entries(hubs ?? {}).filter(([id, a]) => SAFE_HUB.test(id) && SAFE_TERM.test(String(a))).map(([id, a]) => [a, id]));
  return (terms ?? []).map((t) => (t && !t.labels && at.has(t.address) ? { ...t, labels: { [names.labelRole]: names.hubRole, [names.hubIdLabel]: at.get(t.address) } } : t));
}
function phoneRoom(chId, { data, terms: given = [], channels = [], shared = {}, seen = {}, hubs = {}, names = null, now = Date.now() }) {
  const D = desk(), ch = channels.find((c) => c.id === chId), terms = hubLabeled(given, hubs, names);
  if (!ch) return { ok: false, msg: "알 수 없는 채널" };
  const room = ch.po || ch.id, owner = (s) => D.leaderOwner(terms, s.leader, s.terminal, s.po, s.channel);
  D.setChannelRooms(channels);
  D.setAutoWaits?.(data?.leaders);
  const leaders = [...(data?.leaders ?? []), ...(data?.subThreads ?? [])].map((s) => ({ s, owner: owner(s) })); // #492 a coordinator subagent's thread too
  const mine = [...(Array.isArray(shared[CHAT_KEY]) ? shared[CHAT_KEY] : []), ...D.remoteMine(data?.remoteSent, leaders)];
  const waits = [];
  for (const t of terms) {
    const kind = D.leaderWait(t); if (!kind) continue;
    const s = leaders.find((l) => l.s.leader === t.name)?.s ?? leaders.find((l) => l.s.terminal === t.address)?.s ?? { leader: t.name, terminal: t.address, po: "", channel: "" };
    if (owner(s) === room) waits.push({ leader: s.leader, ts: (s.ask ?? s.open)?.ts ?? "", kind });
  }
  const says = data?.po?.[room] ?? [];
  const raw = D.timeline(room, leaders, says, mine, waits, now);
  const mark = Math.max(Number(seen[`ch:${chId}`]) || 0, Number(seen[`ch:${room}`]) || 0);
  return { ok: true, room, raw, roots: D.msgThreads(raw, mine.filter((m) => m?.po === room), { "*": mark }) };
}
function phoneThreads(chId, args) {
  const m = phoneRoom(chId, args);
  if (!m.ok) return m;
  const { live = {}, steps = new Map(), now = Date.now() } = args, { room, raw, roots } = m, D = desk(), terms = hubLabeled(args.terms ?? [], args.hubs, args.names);
  const working = new Set(), err = new Map(), alive = new Set(); // like the desk's liveOf: a working terminal or team, an agent's error line, an open worker
  for (const t of terms) {
    const name = D.poId(t) === room ? "po" : t.name;
    if (!name) continue;
    if (String(t?.status ?? "").toLowerCase() === "working" || live[name === "po" ? `po:${room}` : name]?.crew === "working") working.add(name);
    if (D.termAlive(t)) alive.add(name);
    const line = D.agentError(steps.get(t.address)?.m ?? "");
    if (line) err.set(name, line);
  }
  const list = D.threadList(roots, { working, err, alive }, "", now);
  const row = (r) => ({ key: r.key, kind: r.kind, lead: r.lead, workers: r.workers.slice(0, 8), status: r.status, title: String(r.title ?? "").slice(0, 200), task: String(r.task ?? "").slice(0, 120),
    summary: String(r.summary ?? "").slice(0, 200), ms: r.ms, unread: r.unread, ...(r.sub ? { sub: { role: String(r.sub.role ?? "").slice(0, 40), state: r.sub.state } } : {}) });
  const out = { ok: true, open: list.open.slice(0, THREAD_ROWS).map(row), idle: list.idle.slice(0, THREAD_ROWS).map(row), done: list.done.slice(0, THREAD_ROWS).map(row),
    counts: { open: list.open.length, idle: list.idle.length, done: list.done.length }, hide: hiddenLines(roots) };
  while (Buffer.byteLength(JSON.stringify(out)) > THREAD_BYTES) {
    const k = ["done", "idle", "open"].find((x) => out[x].length > 1) ?? "";
    if (!k) break;
    out[k].length = Math.ceil(out[k].length / 2);
  }
  return out;
}
async function loadCrypto() { return import(pathToFileURL(path.join(__dirname, "..", "pwa", "crypto.js")).href); }
// true when the config on disk now names another relay, room or key than the one this process runs with (a missing or broken file is not a move).
const configMoved = (a, b) => Boolean(b?.host && b.room && b.key) && (a.host !== b.host || a.room !== b.room || a.key !== b.key);
const readConfig = (file = CONFIG) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const writeConfig = (cfg, file = CONFIG) => { fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 }); try { fs.chmodSync(file, 0o600); } catch {} };
const cleanHost = (h) => String(h ?? "").replace(/^[a-z]+:\/\//i, "").replace(/\/.*$/, "");
const isLocal = (h) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h);
// The desk's socket URL; t = the desk token (the relay keeps only its hash and then refuses a desk without it).
const deskUrl = (cfg) => `${isLocal(cfg.host) ? "ws" : "wss"}://${cfg.host}/ws/${cfg.room}?role=desk${cfg.deskToken ? `&t=${cfg.deskToken}` : ""}`;
const stamp = () => new Date().toISOString();
const log = (...a) => console.log(stamp(), ...a), logErr = (...a) => console.error(stamp(), ...a);
const PING_MS = 25000, SILENT_MS = 60000, REPLACED_WAIT_MS = 5 * 60 * 1000, LOCK_WAIT_MS = 30000;
const NOTIFY_KINDS = new Set(["decision", "verify", "stop"]), NOTIFY_AGE_MS = 10 * 60 * 1000;
// A record worth waking the phone for: an agent's decision / verify / stop written in the last 10 minutes; with all (모든 메시지) any of its
// records but an answered mark or a raw 자동 전달.
const QUIET_KINDS = new Set(["answered", "auto", "sub", "subfill", "subrx"]);
const shouldNotify = (r, now = Date.now(), all = false) => { const t = tsMs(r?.rec?.ts), k = r?.rec?.kind; return r?.file === "agent" && (all ? typeof k === "string" && !QUIET_KINDS.has(k) : NOTIFY_KINDS.has(k)) && t > 0 && now - t < NOTIFY_AGE_MS; };
// What the push shows (sealed for the phone only): {t: "<leader's name> · <kind>", b: the first line that says something, go: the leader's conversation}.
// A title that only names the kind ("결정 필요", "[lead-x] 최종 확인 요청") is skipped for the body's first line. labels = readLeaderNames().
const NOTE_KIND = { decision: "결정 필요", verify: "확인 요청", stop: "멈춤", say: "답변", done: "완료", start: "시작" }, NOTE_BODY = 140;
const PLAIN_LINE = /^(\[[^\]]*\]\s*)?(결정 필요|확인 요청|최종 확인 요청|완료|시작|멈춤|재개|자동 전달|알림|답변)?\s*$/;
// rd: the newest NOTE_READ leader read marks ({<leader>: ms}, from seenMap), so the phone's service worker can close the notifications of
// conversations read since (on the desk or another phone) when this one arrives: a push can't be sent only to clear.
const NOTE_READ = 8;
function readMarks(map = {}) {
  const out = {};
  for (const [k, v] of Object.entries(obj(map)).filter(([k, v]) => k.startsWith("ag:") && Number.isFinite(v)).sort((a, b) => b[1] - a[1]).slice(0, NOTE_READ)) out[k.slice(3)] = v;
  return out;
}
function noteOf(r, labels = {}, seen = null) {
  const rec = r?.rec ?? {}, who = labels[r?.agent] || String(r?.agent ?? "").replace(/^lead-/, "") || "Herdr";
  const lines = [String(rec.title ?? ""), ...desk().unwrapTags(String(rec.body ?? "")).split("\n")].map((l) => l.replace(/^[\s>*#-]+|\*\*/g, "").trim());
  const line = lines.find((l) => l && !PLAIN_LINE.test(l)) ?? "";
  return { t: `${who} · ${NOTE_KIND[rec.kind] ?? "알림"}`.slice(0, 80), b: line.length > NOTE_BODY ? `${line.slice(0, NOTE_BODY - 1)}…` : line, go: { type: "lead", name: String(r?.agent ?? "") }, ts: tsMs(rec.ts) || Date.now(), ...(seen ? { rd: readMarks(seen) } : {}) };
}

// Best effort: as the desk of the old room, empty its history at the relay and say bye. Resolves true once both went out (5 s at most).
function wipeRoom(cfg, timeout = 5000) {
  return new Promise((resolve) => {
    let ws = null, sent = false;
    const done = () => { clearTimeout(t); if (ws) ws.onopen = ws.onclose = ws.onerror = null; try { ws?.close(1000); } catch {} resolve(sent); };
    const t = setTimeout(done, timeout);
    try { ws = new WebSocket(deskUrl(cfg)); } catch { return done(); }
    ws.onopen = () => { try { ws.send('{"type":"wipe"}'); ws.send('{"type":"bye"}'); sent = true; } catch {} setTimeout(done, 500); };
    ws.onclose = ws.onerror = () => done();
  });
}

async function pair(host) {
  host = cleanHost(host);
  if (!host) { console.error("사용법: node bridge.cjs pair --host <릴레이 주소, 예: herdr-remote-relay.me.workers.dev>"); process.exit(2); }
  const c = await loadCrypto(), old = readConfig();
  if (old?.host && old.room) console.log((await wipeRoom(old)) ? "이전 방의 보관 기록을 릴레이에서 지웠습니다." : "이전 방에 연결하지 못해 릴레이의 보관 기록을 지우지 못했습니다(7일 뒤 자동으로 사라집니다).");
  const cfg = { v: 1, host, room: c.randomId(16), key: c.newKey(), deskToken: c.randomId(32) };
  writeConfig(cfg);
  console.log(`${CONFIG}에 저장했습니다(0600). 이 링크를 휴대폰에서 여세요(링크를 가진 사람은 누구나 보고를 읽을 수 있습니다):\n`);
  console.log(`${isLocal(host) ? "http" : "https"}://${host}/#r=${cfg.room}&k=${cfg.key}\n`);
  const plist = launchPaths(os.homedir()).plist;
  console.log(fs.existsSync(plist) ? `자동 실행 중인 bridge가 새 방을 쓰도록 다시 시작하세요: launchctl kickstart -k gui/${process.getuid()}/${LABEL}`
    : "실행 중인 bridge(node bridge.cjs run)가 있으면 껐다가 다시 켜세요.");
}

// ---- one bridge per config: <config>.lock holds "pid\nboot time" ---------------------------------------------------------------------
// The boot time makes a lock left by a crash before a reboot stale even if its pid now belongs to some other process.
const bootTime = () => Math.round(Date.now() / 1000 - os.uptime());
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
function lockHolder(file, alive = pidAlive) {
  let pid, boot;
  try { [pid, boot] = fs.readFileSync(file, "utf8").split("\n").map(Number); } catch { return 0; }
  if (!Number.isInteger(pid) || pid <= 0 || (boot && Math.abs(boot - bootTime()) > 120)) return 0;
  return alive(pid) ? pid : 0;
}
// -> true when this process holds the lock (taken now, or already ours)
function takeLock(file, pid = process.pid, alive = pidAlive) {
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(file, `${pid}\n${bootTime()}\n`, { flag: "wx", mode: 0o600 }); return true; } catch (e) { if (e.code !== "EEXIST") throw e; }
    const h = lockHolder(file, alive);
    if (h === pid) return true;
    if (h) return false;
    try { fs.unlinkSync(file); } catch {} // stale
  }
  return false;
}
function releaseLock(file, pid = process.pid) {
  try { if (Number(fs.readFileSync(file, "utf8").split("\n")[0]) === pid) fs.unlinkSync(file); } catch {}
}

async function run() {
  const cfg = readConfig();
  if (!cfg?.host || !cfg.room || !cfg.key) { console.error("페어링이 안 되어 있습니다. 먼저: node bridge.cjs pair --host <host>"); process.exit(2); }
  const c = await loadCrypto();
  const lockFile = `${CONFIG}.lock`;
  let ws = null, tries = 0, timer = null, beat = null, stopping = false, unopened = 0, hinted = false;
  const stop = (sig) => {
    if (stopping) process.exit(0);
    stopping = true; clearTimeout(timer); clearInterval(beat); log(`${sig}: stopping`);
    const s = ws;
    if (s?.readyState !== 1) process.exit(0);
    try { s.send('{"type":"bye"}'); s.close(1000, "bye"); } catch {} // the relay tells the phone "stopped", not "lost"
    setTimeout(() => process.exit(0), 500);
  };
  process.on("SIGINT", () => stop("SIGINT")); process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("exit", () => releaseLock(lockFile));
  if (!takeLock(lockFile)) {
    log(`another bridge (pid ${lockHolder(lockFile)}) is running with ${CONFIG}; waiting until it stops`);
    while (!takeLock(lockFile)) await new Promise((r) => setTimeout(r, LOCK_WAIT_MS));
    log("the other bridge stopped; starting");
  }
  if (!cfg.deskToken) { cfg.deskToken = c.randomId(32); writeConfig(cfg); log("added a desk token to the config"); } // an older config
  const ch = new c.Channel(await c.importKey(cfg.key), "desk", { maxAgeMs: 5 * 60 * 1000, monotonic: true });
  const dir = inboxDir(), names = loadNames(dir), state = new State(), tail = new Tail(dir), uploads = new Uploads();
  const url = deskUrl(cfg);
  let busy = Promise.resolve();
  // note: what a push shows (noteOf); sealed apart so the relay can hand it to the phone's service worker without reading it
  const send = (m, buffer, notify, note) => { if (ws?.readyState === 1) busy = busy.then(async () => ch.seal(m, { buffer, notify, note: notify && note ? await c.sealNote(ch.key, note) : null })).then((f) => { if (ws?.readyState === 1) ws.send(f); }).catch(() => {}); };
  const recent = []; // the newest records, for a phone that asks with {t:"sync", since}
  const remember = (r) => { recent.push(r); if (recent.length > BACKLOG_TOTAL) recent.splice(0, recent.length - BACKLOG_TOTAL); };
  const pending = []; // {r, live} records seen while the relay is unreachable (live: written after start, so it may still notify)
  // A typed hub line drawn by the desk as one of its records takes that record's id (hubMeRx); the records are read once per batch.
  const ownRecs = () => { const sh = readShared(); return [...(Array.isArray(sh[CHAT_KEY]) ? sh[CHAT_KEY] : []), ...desk().readRemoteSent(dir)]; };
  const withRx = (list) => { let recs = null; for (const r of list) if (r.file === "po" && r.rec.kind === "me" && !r.rec.hc) { const id = hubMeRx(r.rec, (recs ??= ownRecs())); if (id) r.rec.rx = id; } return list; };
  const chanOf = new Map(), wake = (r) => { const mu = mutedRec(readMute(dir), r, channels, chanOf); return !mu && shouldNotify(r, Date.now(), recIn(readLoud(dir), r, channels, chanOf)); }; // mutedRec also learns the leader's channel
  const marks = () => { try { return seenMap(readShared(), channels, readSeenFile(dir)); } catch { return {}; } };
  const push = (r) => { state.add(r); remember(r); if (ws?.readyState === 1) { const n = wake(r); send({ t: "rec", ...r }, true, n, n ? noteOf(r, labels, marks()) : null); } else if (pending.push({ r, live: true }) > RELAY_BACKLOG) pending.shift(); };
  const backlog = withRx(tail.init());
  for (const r of backlog) { state.add(r); remember(r); }
  closeSent(state, dir); // #368
  pending.push(...backlog.slice(-RELAY_BACKLOG).map((r) => ({ r, live: false }))); // sent on the first connect, so the relay can show them while this desk is off
  const poll = () => { try { for (const r of withRx(tail.poll())) push(r); } catch (e) { logErr("poll:", e.message); } };
  let deb = null; const kick = () => { clearTimeout(deb); deb = setTimeout(poll, 100); };
  try { fs.watch(dir, kick); } catch {}
  try { fs.watch(path.join(dir, "po"), kick); } catch {}
  setInterval(poll, 2000).unref?.(); // fs.watch is best effort (missed events, new files)

  let threadsBusy = false;
  const sessionCache = new Map();
  let channels = readChannels(dir), roster = {}, labels = {}, hubOf = {}, repos = {}, left = [], rosterSig = "";
  const meta = () => send({ t: "meta", channels, acct: readAcct(dir), gone: readGone(dir), left, archived: readArchived(dir), templates: readTemplates(dir), slash: readSlash(), roster, names: labels, answerLine: names.answerLine, preset: names.preset, strip: names.strip, hubOf, repos, mute: readMute(dir), loud: readLoud(dir), host: os.hostname().replace(/\.local$/i, "").slice(0, 64) }, false);
  const refresh = async (force) => {
    if (ws?.readyState !== 1) return;
    const chs = readChannels(dir);
    const r = await readRoster(names).catch(() => roster);
    const nm = { ...readLeaderNames(), ...await readSessionLabels(r, sessionCache, { label: names.sessionLabel }).catch(() => ({})) }, ho = await readRosterHubs(names).catch(() => hubOf);
    const rp = {}; // each coordinator room's GitHub repo, for the phone's #N / sha links
    if (names.preset === "coordinator") for (const c of chs) { try { const x = desk().hubRepo(dir, c.po); if (x) rp[c.po] = x; } catch {} }
    const lf = readLeft(dir);
    const sig = JSON.stringify([chs, readAcct(dir), readGone(dir), lf, r, nm, ho, rp, readMute(dir), readLoud(dir), readArchived(dir), readTemplates(dir), readSlash()]); // a mute set on the desk reaches the phone here
    if (force || sig !== rosterSig) { channels = chs; roster = r; labels = nm; hubOf = ho; repos = rp; left = lf; rosterSig = sig; meta(); }
  };
  setInterval(() => refresh(false), 10000).unref?.();

  // Every 3 s while connected: who works, sent only when it changed ({t:"live"}; not kept by the relay, a phone that connects later asks with sync).
  let live = {}, liveSig = "", liveBusy = false, liveForce = false, hubAddr = {}, hubAt = 0, models = {}, modelAt = 0;
  const hubMiss = new Map(), HUB_ASK_MS = 3000, HUB_MISS_MS = 30000; // #475 a hub the thread list asked for and did not find: not asked again for a while
  const steps = new Map(); // address -> {m, at}
  const liveTick = async (force) => {
    if (liveBusy) { liveForce ||= force; return; } // a sync during a tick: send the next one even if unchanged
    if (ws?.readyState !== 1) return;
    liveBusy = true; force ||= liveForce; liveForce = false;
    try {
      const now = Date.now();
      if (now - hubAt > 30000) { // hub terminals rarely move
        const ids = new Set(channels.map((c) => c.po));
        for (const r of recent) if (r.file === "po") ids.add(r.rec.hub);
        const m = {};
        for (const id of [...ids].filter((x) => SAFE_HUB.test(String(x))).slice(0, 20)) { const a = await hubAddress(names, id).catch(() => ""); if (SAFE_TERM.test(a)) m[id] = a; }
        hubAddr = m; hubAt = now;
      }
      const terms = parseJson((await hcRun(["ls", "--json"])).stdout)?.terminals;
      if (!Array.isArray(terms)) return;
      const lead = new Set(Object.keys(roster)), watch = new Set(Object.values(hubAddr));
      for (const t of terms) if (lead.has(t.name)) watch.add(t.address);
      const busyNow = terms.filter((t) => watch.has(t.address) && BUSY.has(String(t.status ?? "").toLowerCase())).map((t) => t.address);
      for (const a of busyNow.filter((x) => now - (steps.get(x)?.at ?? 0) > 4000).slice(0, 8)) {
        const g = parseJson((await hcRun(["get", a, "--json"])).stdout);
        steps.set(a, { m: stepOf(g), at: now });
      }
      for (const a of steps.keys()) if (!busyNow.includes(a)) steps.delete(a);
      if (now - modelAt > 30000) { modelAt = now; try { models = desk().collectModels(dir, now).models ?? {}; } catch { models = {}; } } // reads session records and transcript tails: not every tick
      const next = liveState(terms, { leaders: lead, hubs: hubAddr, turns: readTurns(dir), subs: readSubs(dir), models, steps: Object.fromEntries([...steps].map(([a, v]) => [a, v.m])) });
      const sig = JSON.stringify(next);
      if (force || sig !== liveSig) { live = next; liveSig = sig; send({ t: "live", live }, false); }
    } catch (e) { logErr("live:", e.message); } finally { liveBusy = false; }
  };
  setInterval(() => liveTick(false), 3000).unref?.();

  // The person's own reactions: sent on connect / sync and whenever the desk's list (or an op of the phone) changes it ({t:"myreact", map}).
  const enterRefs = new Map(); // phone message id -> {addr, line, who, at} of a line this bridge pasted (rememberEnter)
  let rxSig = "";
  const reactTick = (force) => {
    if (ws?.readyState !== 1) return;
    try {
      const sh = readShared(), map = myReacts(sh, fileReacts(dir)), sig = JSON.stringify(map); // #374 the file's ops (this bridge's and the Herdroom app's)
      if (force || sig !== rxSig) { rxSig = sig; send({ t: "myreact", map }, false); }
    } catch (e) { logErr("react:", e.message); }
  };
  setInterval(() => reactTick(false), 2000).unref?.();
  // Read state and the desk's direct messages: sent on connect / sync and whenever they change ({t:"seen", map}, {t:"deskmine", list}).
  let seenSig = "", dmSig = "", actSig = "";
  const deskTick = (force) => {
    if (ws?.readyState !== 1) return;
    try {
      const sh = readShared(), map = seenMap(sh, channels, readSeenFile(dir)), list = directAll(sh, appDirect(dir)); // #374 with the Herdroom app's
      const a = JSON.stringify(map), b = JSON.stringify(list);
      if (force || a !== seenSig) { seenSig = a; send({ t: "seen", map }, false); }
      if (force || b !== dmSig) { dmSig = b; send({ t: "deskmine", list }, false); }
      const c = JSON.stringify([actDone(sh), deskSpaces(sh), archRooms(sh)]);
      if (force || c !== actSig) {
        if (actNews(actSig, c)) refresh(false).catch(() => {}); // #421 a desk answer (a session left, a channel moved): the phone's lists change now, not at the next 10 s refresh
        actSig = c; send({ t: "deskact", list: actDone(sh), spaces: deskSpaces(sh), arch: archRooms(sh) }, false);
      }
    } catch (e) { logErr("desk state:", e.message); }
  };
  setInterval(() => deskTick(false), 2000).unref?.();
  // #327 the usage numbers: checked every 30 s (the status line rewrites the file about once a minute), sent when they change
  let useSig = "";
  const usageTick = (force) => {
    if (ws?.readyState !== 1) return;
    try {
      try { usageKick(); } catch {}
      try { agentUsageKick(); } catch {}
      const list = usageInfo(), agents = agentUsage(), sig = JSON.stringify([list, agents]);
      if (force || sig !== useSig) { useSig = sig; send({ t: "usage", list, agents, at: Date.now() }, false); }
    } catch (e) { logErr("usage:", e.message); }
  };
  setInterval(() => usageTick(false), 30000).unref?.();

  let schedBusy = 0, agentsBusy = 0;
  const onPhone = async (m) => {
    if (m?.t === "sync") {
      const since = Number(m.since) || 0;
      await refresh(true);
      liveTick(true);
      reactTick(true);
      deskTick(true);
      usageTick(true);
      for (const f of batches(recent.filter((r) => tsMs(r.rec.ts) > since))) send(f, false);
    } else if (m?.t === "react") {
      const op = appendRemoteReact(dir, { k: m.k, e: m.e, on: m.on });
      send({ t: "reactack", id: String(m.id ?? ""), ok: Boolean(op), ...(op ? {} : { msg: "반응을 저장하지 못했습니다" }) }, false);
      reactTick(false);
    } else if (m?.t === "mute") {
      const ok = writeMute(dir, m.kind, m.target, m.on === true);
      log(`mute ${ok ? "set" : "refused"}`);
      if (ok) refresh(true);
    } else if (m?.t === "level") {
      const ok = writeLevel(dir, m.kind, m.target, String(m.level ?? ""));
      log(`level ${ok ? "set" : "refused"}`);
      if (ok) refresh(true);
    } else if (m?.t === "act") {
      const op = appendRemoteAct(dir, { kind: m.kind, ch: m.ch, name: m.name, desc: m.desc, space: m.space, on: m.on, tpl: m.tpl, task: m.task, folder: m.folder });
      log(`act ${op ? op.kind : "refused"}`);
      send({ t: "actack", rid: String(m.rid ?? "").slice(0, 40), ok: Boolean(op), ...(op ? { id: op.id } : { msg: "요청이 올바르지 않습니다" }) }, false);
    } else if (m?.t === "seen") {
      if (writeSeen(dir, m.k, Number(m.at))) deskTick(false);
    } else if (m?.t === "threads") { // #400 a channel's thread list (an old bridge ignores it; the phone times out and says so)
      const id = String(m.id ?? "").slice(0, 40), chId = String(m.ch ?? "").slice(0, 40);
      let r;
      if (threadsBusy) { send({ t: "threads", id, ch: chId, ok: false, msg: "계산 중입니다. 잠시 뒤 다시 열어 주세요" }, false); return; }
      threadsBusy = true;
      try {
        const terms = parseJson((await hcRun(["ls", "--json"])).stdout)?.terminals ?? [];
        const room = String(channels.find((c) => c.id === chId)?.po ?? "");
        if (SAFE_HUB.test(room) && !hubAddr[room] && Date.now() - (hubMiss.get(room) ?? 0) > HUB_MISS_MS) {
          const a = await hubAddress(names, room, (x) => hcRun(x, HUB_ASK_MS)).catch(() => "");
          if (SAFE_TERM.test(a)) hubAddr = { ...hubAddr, [room]: a }; else hubMiss.set(room, Date.now());
        }
        const hubs = hubAddr;
        desk().loadNames({ ...process.env, HERDR_INBOX_DIR: dir });
        r = phoneThreads(chId, { data: desk().collect(dir), terms: Array.isArray(terms) ? terms : [], channels, shared: readShared(), seen: seenMap(readShared(), channels, readSeenFile(dir)), live, steps, hubs, names });
      } catch (e) { r = { ok: false, msg: String(e?.message ?? e).slice(0, 160) }; } finally { threadsBusy = false; }
      send({ t: "threads", id, ch: chId, at: Date.now(), ...r }, false);
    } else if (m?.t === "search") {
      const id = String(m.id ?? "").slice(0, 40);
      let r;
      try { r = searchInbox(dir, m.q); } catch (e) { r = { ok: false, msg: String(e?.message ?? e).slice(0, 160), list: [] }; }
      send({ t: "search", id, ok: r.ok, list: r.list, ...(r.cut ? { cut: true } : {}), ...(r.msg ? { msg: r.msg } : {}) }, false);
    } else if (m?.t === "sched") { // #324 desk schedules (예약): a few CLI calls may overlap, more wait for the phone to ask again
      const id = String(m.id ?? "").slice(0, 40);
      if (schedBusy >= 3) { send({ t: "sched", id, ok: false, msg: "예약 요청이 밀려 있습니다. 잠시 뒤에 다시 해 주세요" }, false); return; }
      schedBusy++;
      let r;
      try { r = await schedAnswer(m); } catch (e) { r = { ok: false, msg: String(e?.message ?? e).slice(0, 160) }; } finally { schedBusy--; }
      if (!r.ok) log(`sched ${String(m.op).slice(0, 10)}: ${r.msg}`);
      send({ t: "sched", id, ...r }, false);
    } else if (m?.t === "agents") { // 에이전트 CLI: the log names the op, never an account name or a login code
      const id = String(m.id ?? "").slice(0, 40);
      if (agentsBusy >= 2) { send({ t: "agents", id, ok: false, msg: "요청이 밀려 있습니다. 잠시 뒤에 다시 해 주세요" }, false); return; }
      agentsBusy++;
      let r;
      try { r = await agentsAnswer(m); } catch (e) { r = { ok: false, msg: String(e?.message ?? e).slice(0, 160) }; } finally { agentsBusy--; }
      if (m.op !== "get" && !(m.op === "acct" && m.cmd === "status")) log(`agents ${String(m.op).slice(0, 8)}${m.op === "acct" ? ` ${ACCT_KINDS.includes(m.kind) ? m.kind : "?"} ${String(m.cmd).slice(0, 8)}` : ""}: ${r.ok ? "ok" : r.msg}`);
      send({ t: "agents", id, ...r }, false);
    } else if (m?.t === "file") {
      const res = uploads.add(m);
      if (res) { if (!res.ok) log(`file ${res.fid}: ${res.msg}`); send({ t: "fileack", ...res }, false); }
    } else if (m?.t === "filedrop") {
      uploads.drop(m.fid);
    } else if (m?.t === "reply") {
      const fids = Array.isArray(m.files) ? m.files.slice(0, MAX_FILES_PER_REPLY + 1) : [];
      let res;
      const quote = threadQuote(m);
      if (quote === null) res = { ok: false, msg: "스레드 답의 원문이 올바르지 않습니다" };
      else if (fids.length > MAX_FILES_PER_REPLY) res = { ok: false, msg: `첨부는 한 번에 ${MAX_FILES_PER_REPLY}개까지입니다` };
      else {
        const lines = uploads.lines(fids);
        if (!lines) res = { ok: false, msg: "첨부 파일이 아직 데스크톱에 없습니다. 다시 보내 주세요" };
        else res = await deliver({ ...(m.hub !== undefined ? { hub: m.hub, quote } : { agent: m.agent, direct: m.direct === true, chan: String(m.chan ?? "") }), text: m.text, lines }, state, names).catch((e) => ({ ok: false, msg: String(e.message) }));
      }
      log(`reply to ${m.hub !== undefined ? `channel ${m.hub}` : m.agent}: ${res.ok ? "ok" : "failed"} (${res.msg})`);
      const rec = res.ok ? appendRemoteSent(dir, res.sent) : null;
      rememberEnter(enterRefs, m.id, res); // its 'Enter 누르기' (the bubble of a pasted line that did not start, or the long-press menu)
      send({ t: "ack", id: String(m.id ?? ""), ok: res.ok, msg: res.msg, ...(rec ? { sid: rec.id } : {}), ...(res.noenter ? { noenter: true } : {}) }, false); // sid: the desk keys this message's reactions m:<sid>
    } else if (m?.t === "pr") { // #324 the log names the repo and number, never the PR's text
      const id = String(m.id ?? "").slice(0, 40);
      const r = await phonePr(m, state).catch((e) => ({ ok: false, msg: String(e?.message ?? e).slice(0, 160) }));
      log(`pr ${okRepo(m.repo) ? m.repo : SAFE_AGENT.test(String(m.agent ?? "")) ? `of ${m.agent}` : "?"}#${Number.isInteger(m.n) ? m.n : "?"}: ${r.ok ? `ok, ${r.files.length} files` : `no (${r.msg})`}`);
      for (const f of prFrames(id, r)) send(f, false);
    } else if (m?.t === "prmerge") { // #324 머지: the log names the repo, number and outcome
      const id = String(m.id ?? "").slice(0, 40);
      const r = await phonePrMerge(m).catch((e) => ({ ok: false, msg: String(e?.message ?? e).slice(0, 160) }));
      log(`merge ${okRepo(m.repo) ? m.repo : "?"}#${Number.isInteger(m.n) ? m.n : "?"}: ${r.ok ? "ok" : `no (${r.msg})`}`);
      send({ t: "prmergeack", id, ok: r.ok, msg: r.msg, ...(r.merged ? { merged: true } : {}) }, false);
    } else if (["stop", "screen", "twrite", "prompt", "pkey", "enter", "older", "img"].includes(m?.t)) {
      // The desk's conversation-mode controls (#289). id: the phone's request id, echoed so it can match the answer.
      const id = String(m.id ?? "").slice(0, 40);
      const who = m.hub !== undefined ? { hub: m.hub } : { agent: m.agent };
      const fail = (e) => ({ ok: false, msg: String(e?.message ?? e).slice(0, 160) });
      if (m.t === "stop") {
        const r = await phoneStop(who, state, names).catch(fail);
        log(`stop ${m.hub !== undefined ? `channel ${SAFE_HUB.test(String(m.hub)) ? m.hub : "?"}` : SAFE_AGENT.test(String(m.agent ?? "")) ? m.agent : "?"}: ${r.ok ? "ok" : "no"} (${r.msg})`);
        send({ t: "stopack", id, ok: r.ok, msg: r.msg }, false);
      } else if (m.t === "screen") send({ t: "screen", id, ...(await phoneScreen(who, state, names).catch(fail)) }, false);
      else if (m.t === "twrite") { // 터미널 쓰기: the log names the terminal and the text's length or the key, never the text
        const r = await phoneTwrite({ ...who, text: m.text, key: m.key, submit: m.submit }, state, names).catch(fail);
        log(`twrite ${m.hub !== undefined ? `channel ${SAFE_HUB.test(String(m.hub)) ? m.hub : "?"}` : SAFE_AGENT.test(String(m.agent ?? "")) ? m.agent : "?"}: ${r.what ?? "?"}: ${r.ok ? "ok" : "no"} (${r.msg})`);
        send(twriteAck(id, r), false);
      }
      else if (m.t === "prompt") send({ t: "prompt", id, ...(await phonePrompt(who, state, names).catch(fail)) }, false);
      else if (m.t === "pkey") {
        const r = await phonePkey({ hub: m.hub, key: m.key, sig: m.sig }, state, names).catch(fail);
        log(`key ${String(m.key ?? "").slice(0, 8)} to channel ${m.hub}: ${r.ok ? "ok" : "no"} (${r.msg})`);
        send({ t: "pkeyack", id, ...r }, false);
      } else if (m.t === "enter") {
        const ref = SAFE_ID.test(String(m.ref ?? "")) ? enterRefs.get(String(m.ref)) : null;
        const r = await phoneEnter(ref).catch(fail);
        if (r.ok || r.gone) enterRefs.delete(String(m.ref));
        log(`enter for ${String(m.ref ?? "").slice(0, 40)}: ${r.ok ? "ok" : "no"} (${r.msg})`);
        send({ t: "enterack", id, ok: r.ok, msg: r.msg, ...(r.gone ? { gone: true } : {}) }, false);
      } else if (m.t === "older") {
        let r;
        try { r = olderOf(dir, m); } catch (e) { r = { ...fail(e), list: [], next: 0 }; }
        for (const f of batches(withRx(r.list))) send({ ...f, t: "oldrecs", id }, false);
        send({ t: "older", id, ok: r.ok, n: r.list.length, next: r.next, ...(r.msg ? { msg: r.msg } : {}) }, false);
      } else if (m.t === "img") {
        let frames;
        try { frames = imageFrames(id, m.name); } catch (e) { frames = [{ t: "imgpart", id, ...fail(e) }]; }
        for (const f of frames) send(f, false);
      }
    }
  };

  // Keepalive: "ping" every 25 s (the relay answers "pong" itself). Nothing heard for 60 s (a sleeping Mac, a dead network that never closed
  // the socket) -> that socket is dropped, its handlers detached so its late close does nothing, and a new one connects at once.
  const drop = (sock) => { sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null; try { sock.close(); } catch {} if (ws === sock) ws = null; };
  let inbound = Promise.resolve();
  const connect = () => {
    if (stopping) return;
    const sock = new WebSocket(url);
    ws = sock;
    let heard = Date.now(), pinged = Date.now(), opened = false;
    clearInterval(beat);
    beat = setInterval(() => {
      const now = Date.now();
      if (now - heard > SILENT_MS) { log(`nothing from the relay for ${Math.round((now - heard) / 1000)}s, reconnecting`); clearInterval(beat); drop(sock); clearTimeout(timer); tries = 0; connect(); return; }
      if (sock.readyState === 1 && now - pinged >= PING_MS) { pinged = now; try { sock.send("ping"); } catch {} }
    }, 5000);
    sock.onopen = () => {
      heard = Date.now(); tries = 0; unopened = 0; opened = true; log("connected");
      send({ t: "hello", at: Date.now() });
      for (const { r, live } of pending.splice(0)) { const n = live && wake(r); send({ t: "rec", ...r }, true, n, n ? noteOf(r, labels, marks()) : null); } // a phone that connects later gets these from the relay's buffer
      refresh(true);
      reactTick(true); // the phone gets the person's emoji again after a reconnect
      deskTick(true);
      usageTick(true);
    };
    // Frames are opened one at a time in arrival order: decrypts run on a thread pool and may finish out of order, and the
    // channel's replay check (monotonic) would then drop the earlier frame. Handling is not awaited, so a slow reply does not hold up file chunks.
    sock.onmessage = (ev) => {
      heard = Date.now();
      if (typeof ev.data !== "string" || ev.data === "pong" || ev.data.includes('"type":"presence"')) return;
      inbound = inbound.then(() => ch.open(ev.data)).then(
        (m) => { onPhone(m).catch((e) => logErr("phone message:", e.message)); },
        (e) => logErr("dropped frame:", e.message));
    };
    sock.onclose = (ev) => {
      clearInterval(beat); if (ws === sock) ws = null;
      if (stopping) return;
      // `pair` ran on this Mac (new room or key): this process still holds the old ones. Exit so launchd (KeepAlive) starts it again with the new config.
      if (configMoved(cfg, readConfig())) { log("paired again with a new link: stopping so the bridge restarts with it (run `node bridge.cjs run` again if it is not installed)"); stopping = true; process.exit(0); }
      // A refused desk token (HTTP 403) only shows up as a close before open (1006), like a network failure: say it once after a few in a row.
      if (!opened && ++unopened >= 3 && !hinted) { hinted = true; log("the relay keeps refusing the connection before it opens. If the network is fine, the desk token may have been refused: run `node bridge.cjs pair --host <host>` again"); }
      const replaced = ev?.reason === "replaced"; // another desk took the room: do not fight over it
      const wait = replaced ? REPLACED_WAIT_MS : Math.min(30000, 1000 * 2 ** Math.min(tries++, 5)) + Math.random() * 500;
      log(`${replaced ? "replaced by another desk" : `disconnected${ev?.code ? ` (${ev.code}${ev.reason ? ` ${ev.reason}` : ""})` : ""}`}, retry in ${Math.round(wait / 1000)}s`);
      clearTimeout(timer); timer = setTimeout(connect, wait);
    };
    sock.onerror = () => {};
  };
  log(`inbox: ${dir}\nrelay: ${url.replace(/\?.*/, "")}`);
  connect();
}

// ---- autostart (macOS launchd) ------------------------------------------------------------------------------------------------
const LABEL = "com.herdr.remote-bridge";
const launchPaths = (home) => ({ plist: path.join(home, "Library", "LaunchAgents", `${LABEL}.plist`), log: path.join(home, "Library", "Logs", "herdr-remote-bridge.log") });
// eslint-disable-next-line no-control-regex
const xmlEsc = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
// The environment the agent runs with: PATH (to find `hc`) and HOME, plus the bridge's own settings when set (paths made absolute).
function launchEnv(env, home) {
  const out = { PATH: env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home };
  if (env.HERDR_HC) out.HERDR_HC = env.HERDR_HC;
  if (env.HERDR_GH) out.HERDR_GH = env.HERDR_GH; // #324 the gh the phone's PR view runs (default: gh on PATH)
  for (const k of ["HERDR_INBOX_DIR", "HERDR_APP_HOME", "HERDR_REMOTE_CONFIG"]) if (env[k]) out[k] = path.resolve(env[k]);
  return out;
}
function plistXml({ args, env, log: logPath, label = LABEL }) {
  const str = (s) => `<string>${xmlEsc(s)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>${str(label)}
\t<key>ProgramArguments</key>
\t<array>
${args.map((a) => `\t\t${str(a)}`).join("\n")}
\t</array>
\t<key>RunAtLoad</key><true/>
\t<key>KeepAlive</key><true/>
\t<key>ThrottleInterval</key><integer>10</integer>
\t<key>EnvironmentVariables</key>
\t<dict>
${Object.entries(env).map(([k, v]) => `\t\t<key>${xmlEsc(k)}</key>${str(v)}`).join("\n")}
\t</dict>
\t<key>StandardOutPath</key>${str(logPath)}
\t<key>StandardErrorPath</key>${str(logPath)}
</dict>
</plist>
`;
}
const launchctl = (args) => new Promise((resolve) => {
  execFile("launchctl", args, { timeout: 20000 }, (err, stdout, stderr) =>
    resolve({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? err?.message ?? "") }));
});
// opts (all injectable for tests): home, uid, platform, env, runner(args) -> {code, stdout, stderr}, cfg, node, script, out(line), wait(ms). -> exit code
const launchOpts = (o = {}) => ({ home: os.homedir(), uid: process.getuid?.(), platform: process.platform, env: process.env, runner: launchctl, node: process.execPath,
  script: path.resolve(__filename), out: console.log, wait: (ms) => new Promise((r) => setTimeout(r, ms)), ...o });
async function install(opts) {
  const o = launchOpts(opts), cfg = "cfg" in o ? o.cfg : readConfig();
  if (o.platform !== "darwin") { o.out("자동 실행 설치는 macOS에서만 됩니다. 다른 OS에서는 node bridge.cjs run을 직접 켜 두세요."); return 1; }
  if (!cfg?.host || !cfg.room || !cfg.key) { o.out("페어링이 안 되어 있습니다. 먼저: node bridge.cjs pair --host <host>"); return 2; }
  const p = launchPaths(o.home);
  fs.mkdirSync(path.dirname(p.plist), { recursive: true }); fs.mkdirSync(path.dirname(p.log), { recursive: true });
  fs.writeFileSync(p.plist, plistXml({ args: [o.node, o.script, "run"], env: launchEnv(o.env, o.home), log: p.log }), { mode: 0o644 });
  await o.runner(["bootout", `gui/${o.uid}/${LABEL}`]); // not loaded yet: fails, fine
  let r = await o.runner(["bootstrap", `gui/${o.uid}`, p.plist]);
  if (r.code !== 0) { await o.wait(1500); r = await o.runner(["bootstrap", `gui/${o.uid}`, p.plist]); } // bootout can take a moment
  if (r.code !== 0) { o.out(`launchctl bootstrap 실패: ${r.stderr.trim().slice(0, 200)}`); return 1; }
  o.out(`설치했습니다. 로그인하면 bridge가 자동으로 켜지고, 꺼지면 다시 켜집니다.\n설정: ${p.plist}\n로그: ${p.log}\n직접 켜 둔 node bridge.cjs run이 있으면 끄세요(둘이 함께 돌면 하나는 기다립니다).`);
  return 0;
}
async function uninstall(opts) {
  const o = launchOpts(opts), p = launchPaths(o.home);
  if (o.platform !== "darwin") { o.out("자동 실행은 macOS에서만 씁니다."); return 1; }
  await o.runner(["bootout", `gui/${o.uid}/${LABEL}`]);
  let had = false; try { fs.unlinkSync(p.plist); had = true; } catch {}
  o.out(had ? "자동 실행을 껐고 설정 파일을 지웠습니다." : "설치되어 있지 않습니다.");
  return 0;
}
// Never shows the key or the desk token.
async function status(opts) {
  const o = launchOpts(opts), p = launchPaths(o.home), cfg = "cfg" in o ? o.cfg : readConfig(), lock = o.lockFile ?? `${CONFIG}.lock`;
  const lines = [`페어링: ${cfg?.host && cfg.room ? `됨 (${cfg.host})` : "안 됨"}`];
  if (o.platform === "darwin") {
    if (!fs.existsSync(p.plist)) lines.push("자동 실행: 설치 안 됨 (node bridge.cjs install)");
    else {
      const r = await o.runner(["print", `gui/${o.uid}/${LABEL}`]);
      const st = /^\s*state = (.+)$/m.exec(r.stdout)?.[1]?.trim(), pid = /^\s*pid = (\d+)/m.exec(r.stdout)?.[1], ex = /^\s*last exit code = (.+)$/m.exec(r.stdout)?.[1]?.trim();
      lines.push(`자동 실행: 설치됨, ${r.code !== 0 ? "launchd에 올라가 있지 않음" : st === "running" ? `실행 중 (pid ${pid ?? "?"})` : `멈춤 (${st ?? "상태 모름"}${ex ? `, 마지막 종료 코드 ${ex}` : ""})`}`);
    }
  }
  const h = lockHolder(lock);
  lines.push(h ? `bridge 실행 중: pid ${h}` : "실행 중인 bridge 없음");
  lines.push(`로그: ${p.log}`);
  for (const l of lines) o.out(l);
  return 0;
}

module.exports = { phoneThreads, phoneRoom, hubLabeled, schedCli, schedExec, schedRequest, schedSpec, schedItem, schedFit, schedAnswer, transcriptAnswer, runResult, SCHED_PROMPT_MAX, BATCH_BYTES, readArchived, readLeft, actNews, readTemplates, readSlash, appendRemoteAct, actDone, deskSpaces, archRooms, readMute, writeMute, mutedRec, readLoud, writeLevel, recIn, hcEnv, appendRemoteReact, myReacts, rxOf, hubMeRx, readShared, Tail, State, closeSent, Uploads, toRecord, liveState, stepOf, deliver, threadQuote, poThreadLine, appendRemoteSent, configMoved, answerLine, loadNames, readChannels, readGone, readRoster, readRosterHubs, readSessionLabels, readLeaderNames, batches, cleanText, SAFE_TERM, SAFE_AGENT, CHUNK_MAX,
  stripAnsi, screenLines, findTerm, phoneStop, phoneScreen, phonePrompt, phonePkey, phoneEnter, phoneTwrite, twriteAck, TWRITE_KEYS, readOlder, olderOf, searchInbox, searchSnip, writeSeen, readSeenFile, seenMap, deskDirect, fileReacts, appDirect, directAll, usageInfo, usageKick, agentUsage, agentsAnswer, agentsGet, subRecord, readImage, imageFrames, rememberEnter,
  prRepoOf, gitPath, splitDiff, checkSummary, prSummary, prFiles, prFrames, ghFail, agentRepo, phonePr, mergeBlock, mergeFail, phonePrMerge, SAFE_REPO,
  shouldNotify, noteOf, readMarks, deskUrl, takeLock, releaseLock, lockHolder, plistXml, launchEnv, launchPaths, install, uninstall, status, LABEL };

if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  const i = rest.indexOf("--host");
  const fail = (e) => { console.error(e.message); process.exit(1); };
  const exit = (code) => process.exit(code);
  if (cmd === "pair") pair(i >= 0 ? rest[i + 1] : "").catch(fail);
  else if (cmd === "run") run().catch(fail);
  else if (cmd === "install") install().then(exit, fail);
  else if (cmd === "uninstall") uninstall().then(exit, fail);
  else if (cmd === "status") status().then(exit, fail);
  else { console.error("사용법: node bridge.cjs pair --host <host> | run | install | uninstall | status"); process.exit(2); }
}
