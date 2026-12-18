// Session records (#194): which transcript each terminal's agent session (Claude, Codex, Antigravity) writes, so the desk can read the model a leader or worker runs on.
//   <inbox dir>/session/<terminal id>.json = {path, sid, at[, kind, model]}   (0600; `at` = ISO time of the last write)
// Written by the po-hook on Stop and UserPromptSubmit for ANY terminal with a valid HC_TERMINAL_ID (before the PO gate: leaders and workers have no PO record),
// one small file per terminal, whole-file tmp + rename. No `hc` call and nothing heavy is required: the hook must not slow a session. Never throws.
// The reader (inbox.cjs collect) ignores a record not refreshed for 7 days. The mods cannot require a .cjs, so main.js gets the result through the collected data.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const DIR = "session";
const EVENTS = new Set(["Stop", "UserPromptSubmit"]);
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/; // the same rule as subagents.cjs: a terminal id becomes a file name
const MAX_AGE_MS = 7 * 86400000; // a record older than this is ignored when reading
const REFRESH_MS = 6 * 3600000; // an unchanged record is rewritten only when its `at` is this old (so a long session never ages out)
const MAX_RECORDS = 300;
const SCAN_MAX = 5000; // at most this many names are stat-ed to find the newest

const inboxDir = (env = process.env) => env?.HERDR_INBOX_DIR || process.env.HERDR_INBOX_DIR || path.join(os.homedir(), ".herdr-inbox");
const sessionFile = (dir, id) => (SAFE.test(String(id ?? "")) ? path.join(dir, DIR, `${id}.json`) : null);

// {path, sid[, kind, model]} of a hook payload, or null when there is no usable absolute transcript path (.jsonl, or .json).
// kind / model only for a non-Claude session (agent-hook.cjs sets agent_kind): the desk shows that model as given instead of parsing a transcript it cannot read.
// A non-Claude session may have no transcript path (Codex documents transcript_path: null): then the record is {sid, kind[, model]} with no path,
// kept only when it carries a sid or a model. Readers must not assume `path`.
const KIND_RE = /^[a-z]{2,20}$/;
function recordOf(payload) {
  const p = typeof payload?.transcript_path === "string" ? payload.transcript_path : "";
  const pathOk = Boolean(p) && p.length <= 1024 && !p.includes("\0") && path.isAbsolute(p) && (p.endsWith(".jsonl") || p.endsWith(".json"));
  const kind = typeof payload?.agent_kind === "string" && KIND_RE.test(payload.agent_kind) && payload.agent_kind !== "claude" ? payload.agent_kind : "";
  if (!pathOk && !kind) return null;
  const sid = typeof payload.session_id === "string" ? payload.session_id.slice(0, 80) : "";
  const rec = pathOk ? { path: p, sid } : { sid };
  if (kind) {
    rec.kind = kind;
    const model = typeof payload.model === "string" ? payload.model.replace(/[^\w.:/() -]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (model) rec.model = model;
    if (!pathOk && !sid && !model) return null;
  }
  return rec;
}

// The hook side. Returns true when a file was written, false otherwise (not our event, no valid id or path, unchanged, or any failure).
function record(env, payload, now = Date.now(), dir = inboxDir(env)) {
  try {
    if (!EVENTS.has(payload?.hook_event_name)) return false;
    const file = sessionFile(dir, String(env?.HC_TERMINAL_ID ?? "").trim());
    const rec = recordOf(payload);
    if (!file || !rec) return false;
    try {
      const old = JSON.parse(fs.readFileSync(file, "utf8"));
      if (old?.path === rec.path && old?.sid === rec.sid && old?.kind === rec.kind && old?.model === rec.model && now - Date.parse(old.at) < REFRESH_MS) return false;
    } catch {}
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ ...rec, at: new Date(Number(now) || Date.now()).toISOString() }), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

// The .json names of `folder`, newest file first (only a stat each, no read), skipping files not touched within `maxAge` ms of `now`; [] when unreadable.
function newestFirst(folder, now = Date.now(), maxAge = MAX_AGE_MS) {
  let names = [];
  try { names = fs.readdirSync(folder); } catch { return []; }
  const out = [];
  for (const n of names.slice(0, SCAN_MAX)) {
    if (!n.endsWith(".json")) continue;
    try { const m = fs.statSync(path.join(folder, n)).mtimeMs; if (now - m <= maxAge) out.push([n, m]); } catch {}
  }
  return out.sort((a, b) => b[1] - a[1]).map(([n]) => n);
}

// The reader side: {<terminal id>: {path, sid}} of every record refreshed within 7 days of `now`, newest first, at most MAX_RECORDS.
// Files are ordered by mtime and only the needed ones are read; a missing folder or a broken file is nothing.
function readAll(dir = inboxDir(), now = Date.now()) {
  const out = {};
  let n = 0;
  for (const name of newestFirst(path.join(dir, DIR), now)) {
    if (n >= MAX_RECORDS) break;
    const id = name.slice(0, -5);
    if (!SAFE.test(id)) continue;
    try {
      const o = JSON.parse(fs.readFileSync(path.join(dir, DIR, name), "utf8"));
      const rec = recordOf({ transcript_path: o?.path, session_id: o?.sid, agent_kind: o?.kind, model: o?.model });
      const at = Date.parse(o?.at);
      if (rec && Number.isFinite(at) && now - at <= MAX_AGE_MS) { out[id] = rec; n++; }
    } catch {}
  }
  return out;
}

// #237: when each terminal's session last began a turn (UserPromptSubmit) and last ended one (Stop), in ms: <inbox dir>/turn/<terminal id>.json = {prompt, stop}.
// The desk reads it to draw the automatic 👀 (a turn that began after the message is running) and ✅ (it ended with no reply) under a message.
// Why this and not the terminal status alone: `hc get` only says "working" NOW, so a turn that ended while the desk was closed, or the time a turn began, is lost;
// the hooks fire for ANY terminal, cost one tiny file write each and need no `hc` call. A turn the person interrupts (Esc) fires no Stop, so the desk also asks
// the live terminal status (idle = ended) and trusts the hook times only when no live status is known. Separate from the session record above: that one is rewritten
// only when it changed or went stale, this one on every event. Same rules: never throws, prints nothing, 0600 file in a 0700 folder, whole-file tmp + rename.
const TURN_DIR = "turn";
const TURN_EVENTS = { UserPromptSubmit: "prompt", Stop: "stop" };
const turnFile = (dir, id) => (SAFE.test(String(id ?? "")) ? path.join(dir, TURN_DIR, `${id}.json`) : null);
function recordTurn(env, payload, now = Date.now(), dir = inboxDir(env)) {
  try {
    const field = TURN_EVENTS[payload?.hook_event_name];
    const file = field ? turnFile(dir, String(env?.HC_TERMINAL_ID ?? "").trim()) : null;
    if (!file) return false;
    let old = {};
    try { old = JSON.parse(fs.readFileSync(file, "utf8")) ?? {}; } catch {}
    const next = { prompt: Number(old.prompt) || 0, stop: Number(old.stop) || 0 };
    next[field] = Number(now) || Date.now();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}
// {<terminal id>: {prompt, stop}} of every record whose newest time is within 7 days of `now`. A missing folder or a broken file is nothing.
function readTurns(dir = inboxDir(), now = Date.now()) {
  const out = {};
  let names = [];
  try { names = fs.readdirSync(path.join(dir, TURN_DIR)); } catch { return out; }
  for (const n of names.slice(0, MAX_RECORDS)) {
    const id = n.endsWith(".json") ? n.slice(0, -5) : "";
    if (!SAFE.test(id)) continue;
    try {
      const o = JSON.parse(fs.readFileSync(path.join(dir, TURN_DIR, n), "utf8"));
      const prompt = Number(o?.prompt) || 0, stop = Number(o?.stop) || 0;
      if (Math.max(prompt, stop) > 0 && now - Math.max(prompt, stop) <= MAX_AGE_MS) out[id] = { prompt, stop };
    } catch {}
  }
  return out;
}

// #200: a session opened BEFORE the hook ran has no record until its first prompt or reply. Resolve it from the claude process instead:
// ~/.claude/sessions/<pid>.json = {pid, sessionId, ...} -> the transcript ~/.claude/projects/<some folder>/<sessionId>.jsonl (the folder name is not guessed: the folders are scanned, bounded).
// Writes the same record the hook writes, only when this terminal has no fresh one (a hook-written record is never replaced). Returns true when written; never throws.
const SID = /^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/; // a session id becomes a file name: no dots, no separators
const MAX_PROJECT_DIRS = 500;
function transcriptOf(pid, home = os.homedir()) {
  try {
    if (!Number.isInteger(pid) || pid < 2 || !home || !path.isAbsolute(home)) return null;
    const ses = JSON.parse(fs.readFileSync(path.join(home, ".claude", "sessions", `${pid}.json`), "utf8"));
    const sid = typeof ses?.sessionId === "string" ? ses.sessionId : "";
    if (!SID.test(sid) || (ses.pid !== undefined && Number(ses.pid) !== pid)) return null;
    const root = path.join(home, ".claude", "projects");
    for (const d of fs.readdirSync(root).slice(0, MAX_PROJECT_DIRS)) {
      const p = path.join(root, d, `${sid}.jsonl`);
      try { if (fs.statSync(p).isFile() && path.isAbsolute(p)) return { path: p, sid }; } catch {}
    }
  } catch {}
  return null;
}
function seedSession(address, pid, { home = os.homedir(), dir = inboxDir(), now = Date.now() } = {}) {
  try {
    const file = sessionFile(dir, String(address ?? ""));
    if (!file) return false;
    try { if (now - Date.parse(JSON.parse(fs.readFileSync(file, "utf8")).at) <= MAX_AGE_MS) return false; } catch {} // a fresh record (the hook's) stays
    const t = transcriptOf(pid, home);
    return t ? record({ HC_TERMINAL_ID: address }, { hook_event_name: "Stop", transcript_path: t.path, session_id: t.sid }, now, dir) : false;
  } catch { return false; }
}

module.exports = { recordTurn, readTurns, TURN_DIR, transcriptOf, seedSession, DIR, EVENTS, MAX_AGE_MS, REFRESH_MS, inboxDir, sessionFile, recordOf, record, readAll, newestFirst };
