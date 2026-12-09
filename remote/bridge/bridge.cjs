#!/usr/bin/env node
// Desktop bridge: mirrors the Herdr inbox files to a phone through the relay (end-to-end encrypted) and delivers the phone's replies.
//   node bridge.cjs pair --host <relay host>   make a room + key, save ~/.herdr-remote.json (0600), print the pairing link
//   node bridge.cjs run                        connect outbound, send recent records, follow the files, deliver replies
// No dependencies (Node 22+: global WebSocket and WebCrypto). Contract: docs/inbox-contract.md. Delivery mirrors the desk: herdr/mods/inbox/main.js send().
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { pathToFileURL } = require("url");

const CONFIG = process.env.HERDR_REMOTE_CONFIG || path.join(os.homedir(), ".herdr-remote.json");
const inboxDir = () => process.env.HERDR_INBOX_DIR || path.join(os.homedir(), ".herdr-inbox");
const SAFE_AGENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/; // contract §2: agent name = file name
const SAFE_TERM = /^[A-Za-z0-9][A-Za-z0-9/_-]{0,63}$/; // hc address: t7, <machine>/t7
const SAFE_HUB = /^[a-z0-9-]{1,40}$/;
const SAFE_LABEL = /^[A-Za-z0-9_.-]{1,40}$/;
const TEXT_MAX = 4000, BODY_MAX = 20000, BACKLOG_FILE = 20, BACKLOG_TOTAL = 60, TAIL_BYTES = 1 << 20;
const REPORT_KINDS = new Set(["start", "done", "decision", "verify", "stop", "resume", "answered", "other", "say"]);
// eslint-disable-next-line no-control-regex
const cleanText = (s) => String(s ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");

// ---- tailing the inbox files ------------------------------------------------------------------------------------------------
// A record = { agent, file: "agent"|"po", rec }. Report lines come from <agent>.jsonl, chat lines (say/me) from po/<hub>.jsonl.
function toRecord(file, line) {
  let o; try { o = JSON.parse(line); } catch { return null; }
  if (!o || typeof o !== "object") return null;
  if (file.hub) { // po/<hub>.jsonl: no `v`; only the words (say / me)
    if ((o.kind !== "say" && o.kind !== "me") || typeof o.text !== "string" || !o.text) return null;
    const to = typeof o.to === "string" && SAFE_AGENT.test(o.to) ? o.to : "";
    return { agent: to || `po:${file.hub}`, file: "po", rec: { ts: o.ts, kind: o.kind, body: o.text.slice(0, BODY_MAX), hub: file.hub } };
  }
  if (!REPORT_KINDS.has(o.kind)) return null;
  const s = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  return { agent: file.agent, file: "agent", rec: { ts: s(o.ts, 40), kind: o.kind, title: s(o.title, 300), body: s(o.body, BODY_MAX), link: s(o.link, 500), terminal: s(o.terminal, 64), po: s(o.po, 40) } };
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
    const all = [];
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
      all.push(...recs.slice(-BACKLOG_FILE));
    }
    return all.sort((a, b) => String(a.rec.ts).localeCompare(String(b.rec.ts))).slice(-BACKLOG_TOTAL);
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

// ---- delivering a reply ---------------------------------------------------------------------------------------------------------
// Same as the desk's send() (herdr/mods/inbox/main.js ~6806-6825): an open decision/verify of an agent that has a hub (`po`) gets the answer line in the HUB terminal
// (answerLine, inbox.cjs:131); otherwise the line "@<agent> text" goes straight into the agent's own terminal (chatTarget, inbox.cjs:2092; #275/#226).
// The desk delivers with `hc send --json -- <terminal> <text>` (main.js:5868). The desk does not write a record itself; the hub's po-hook writes the `me` line
// and the agent writes `answered`.
const DEFAULT_NAMES = { hubRole: "po", hubIdLabel: "po", labelRole: "role", answerLine: 'Panel answer ({kind}) for {agent}: "{text}".{ Target: {link}}' };
function loadNames(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "profile.json"), "utf8"));
    const n = { ...DEFAULT_NAMES };
    for (const k of ["hubRole", "hubIdLabel", "labelRole"]) if (typeof raw[k] === "string" && SAFE_LABEL.test(raw[k])) n[k] = raw[k];
    if (typeof raw.answerLine === "string" && ["{kind}", "{agent}", "{text}"].every((x) => raw.answerLine.includes(x))) n.answerLine = raw.answerLine;
    return n;
  } catch { return DEFAULT_NAMES; }
}
function answerLine(tpl, kind, agent, text, link) {
  const v = { kind, agent, text: text.replace(/\s*\n\s*/g, " ").trim(), link: link || "" };
  return tpl.replace(/\{([^{}]*)\{link\}([^{}]*)\}/g, (_, a, b) => (v.link ? `${a}{link}${b}` : "")).replace(/\{(kind|agent|text|link)\}/g, (_, k) => v[k]);
}
const hcRun = (args) => new Promise((resolve) => {
  execFile(process.env.HERDR_HC || "hc", args, { timeout: 90000, maxBuffer: 1 << 20, windowsHide: true }, (err, stdout, stderr) =>
    resolve({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? err?.message ?? "") }));
});
const parseJson = (s) => { try { return JSON.parse(s); } catch { return null; } };

class State { // the newest record per agent, and whether its latest decision/verify is still open
  constructor() { this.last = new Map(); }
  add({ agent, file, rec }) {
    if (file !== "agent") return;
    const st = this.last.get(agent) ?? { open: null, terminal: "", po: "" };
    if (rec.kind === "decision" || rec.kind === "verify") st.open = { kind: rec.kind, link: rec.link };
    else if (rec.kind === "answered") st.open = null;
    if (rec.terminal) st.terminal = rec.terminal;
    if (rec.po) st.po = rec.po;
    this.last.set(agent, st);
  }
}

// run(args) -> {code, stdout, stderr} (injectable for tests). -> {ok, msg}
async function deliver({ agent, text }, state, names, run = hcRun) {
  text = cleanText(text).trim().slice(0, TEXT_MAX);
  if (!SAFE_AGENT.test(String(agent ?? ""))) return { ok: false, msg: "알 수 없는 에이전트" };
  if (!text) return { ok: false, msg: "빈 답" };
  const st = state.last.get(agent);
  if (!st) return { ok: false, msg: "이 에이전트의 보고가 없어 보낼 곳을 모릅니다" };
  const ls = parseJson((await run(["ls", "--json"])).stdout);
  const terms = Array.isArray(ls?.terminals) ? ls.terminals : [];
  let target = "", line = "", via = "";
  if (st.open && st.po && SAFE_HUB.test(st.po)) {
    const hubs = parseJson((await run(["ls", "--json", "--label", `${names.labelRole}=${names.hubRole}`, "--label", `${names.hubIdLabel}=${st.po}`])).stdout)?.terminals;
    target = hubs?.[0]?.address ?? ""; line = answerLine(names.answerLine, st.open.kind, agent, text, st.open.link); via = "hub";
  } else { target = st.terminal; line = `@${agent} ${text}`; via = "agent"; }
  if (!SAFE_TERM.test(String(target))) return { ok: false, msg: via === "hub" ? "중재자 터미널을 찾지 못했습니다" : "에이전트 터미널을 알 수 없습니다" };
  const t = terms.find((x) => x.address === target);
  if (!t) return { ok: false, msg: "터미널이 지금 없습니다" };
  if (String(t.status ?? "").toLowerCase() === "blocked") return { ok: false, msg: "그 터미널이 질문에 답을 기다리는 중이라 보내지 않았습니다" }; // desk: isBlocked()
  const r = await run(["send", "--json", "--", target, line]);
  if (r.code !== 0) return { ok: false, msg: `보내지 못했습니다: ${r.stderr.trim().slice(0, 120)}` };
  return { ok: true, msg: via === "hub" ? "중재자에게 보냈습니다" : "에이전트에게 보냈습니다" };
}

// ---- pairing / running ----------------------------------------------------------------------------------------------------------
async function loadCrypto() { return import(pathToFileURL(path.join(__dirname, "..", "pwa", "crypto.js")).href); }
const readConfig = () => { try { return JSON.parse(fs.readFileSync(CONFIG, "utf8")); } catch { return null; } };
const cleanHost = (h) => String(h ?? "").replace(/^[a-z]+:\/\//i, "").replace(/\/.*$/, "");
const isLocal = (h) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h);

async function pair(host) {
  host = cleanHost(host);
  if (!host) { console.error("usage: node bridge.cjs pair --host <relay host, e.g. herdr-remote-relay.me.workers.dev>"); process.exit(2); }
  const c = await loadCrypto();
  const cfg = { v: 1, host, room: c.randomId(16), key: c.newKey() };
  fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  try { fs.chmodSync(CONFIG, 0o600); } catch {}
  console.log(`Saved ${CONFIG} (0600). Open this link on the phone (anyone with it can read your reports):\n`);
  console.log(`${isLocal(host) ? "http" : "https"}://${host}/#r=${cfg.room}&k=${cfg.key}\n`);
}

async function run() {
  const cfg = readConfig();
  if (!cfg?.host || !cfg.room || !cfg.key) { console.error("Not paired. Run: node bridge.cjs pair --host <host>"); process.exit(2); }
  const c = await loadCrypto();
  const ch = new c.Channel(await c.importKey(cfg.key), "desk", { maxAgeMs: 5 * 60 * 1000, monotonic: true });
  const dir = inboxDir(), names = loadNames(dir), state = new State(), tail = new Tail(dir);
  const url = `${isLocal(cfg.host) ? "ws" : "wss"}://${cfg.host}/ws/${cfg.room}?role=desk`;
  let ws = null, tries = 0, timer = null, busy = Promise.resolve();
  const send = (m, buffer) => { if (ws?.readyState === 1) busy = busy.then(() => ch.seal(m, { buffer })).then((f) => { if (ws?.readyState === 1) ws.send(f); }).catch(() => {}); };
  const pending = []; // records seen while the relay is unreachable
  const push = (r) => { state.add(r); if (ws?.readyState === 1) send({ t: "rec", ...r }, true); else if (pending.push(r) > 500) pending.shift(); };
  const backlog = tail.init();
  for (const r of backlog) state.add(r);
  pending.push(...backlog); // sent on the first connect
  const poll = () => { try { for (const r of tail.poll()) push(r); } catch (e) { console.error("poll:", e.message); } };
  let deb = null; const kick = () => { clearTimeout(deb); deb = setTimeout(poll, 100); };
  try { fs.watch(dir, kick); } catch {}
  try { fs.watch(path.join(dir, "po"), kick); } catch {}
  setInterval(poll, 2000).unref?.(); // fs.watch is best effort (missed events, new files)

  const connect = () => {
    ws = new WebSocket(url);
    ws.onopen = () => {
      tries = 0; console.log("connected");
      send({ t: "hello", at: Date.now() });
      for (const r of pending.splice(0)) send({ t: "rec", ...r }, true); // a phone that connects later gets these from the relay's buffer
    };
    ws.onmessage = async (ev) => {
      if (typeof ev.data !== "string" || ev.data.includes('"type":"presence"')) return;
      let m; try { m = await ch.open(ev.data); } catch (e) { console.error("dropped frame:", e.message); return; }
      if (m?.t !== "reply") return;
      const res = await deliver({ agent: m.agent, text: m.text }, state, names).catch((e) => ({ ok: false, msg: String(e.message) }));
      console.log(`reply to ${m.agent}: ${res.ok ? "ok" : "failed"} (${res.msg})`);
      send({ t: "ack", id: String(m.id ?? ""), ok: res.ok, msg: res.msg }, false);
    };
    ws.onclose = () => { const wait = Math.min(30000, 1000 * 2 ** Math.min(tries++, 5)) + Math.random() * 500; console.log(`disconnected, retry in ${Math.round(wait / 1000)}s`); clearTimeout(timer); timer = setTimeout(connect, wait); };
    ws.onerror = () => {};
  };
  console.log(`inbox: ${dir}\nrelay: ${url.replace(/\?.*/, "")}`);
  connect();
}

module.exports = { Tail, State, toRecord, deliver, answerLine, loadNames, cleanText, SAFE_TERM, SAFE_AGENT };

if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  const i = rest.indexOf("--host");
  if (cmd === "pair") pair(i >= 0 ? rest[i + 1] : "").catch((e) => { console.error(e.message); process.exit(1); });
  else if (cmd === "run") run().catch((e) => { console.error(e.message); process.exit(1); });
  else { console.error("usage: node bridge.cjs pair --host <host> | run"); process.exit(2); }
}
