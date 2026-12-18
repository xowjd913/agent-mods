// Subagent state (#160): the subagents a Claude session runs itself (the Agent tool: same process, no Herdr terminal) are recorded by the
// po-hook on Claude Code's SubagentStart / SubagentStop, one small file per subagent in a folder per owning terminal:
//   <inbox dir>/subagents/<terminal id>/<agent id>.json = {type, desc, state: "running"|"done", started, ended}   (ms; ended 0 while running; 0600)
// The owner is the terminal whose claude process ran the hook (HC_TERMINAL_ID): a leader, a team member or any other session.
// One file per subagent (not one per terminal) because a leader starts several subagents at once and their hooks run in parallel:
// every write is a whole new file (tmp + rename), so nothing is read-modify-written and no update is lost.
// agent-groups reads it through `node inbox.cjs subagents` (the mods cannot require a .cjs file). Never throws: the hook must not change a session.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const DIR = "subagents";
const EVENTS = new Set(["SubagentStart", "SubagentStop"]);
const MAX_PER_TERMINAL = 20; // the newest 20 subagents of a terminal are kept; older files are deleted on the next write
const DONE_KEEP_MS = 3 * 60000; // a finished subagent stays this long (shown dimmed), then it is pruned
const RUNNING_TTL_MS = 60 * 60000; // a "running" one nobody has stopped for an hour (a crash or a lost SubagentStop) is dropped
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/; // a terminal id and an agent id become folder and file names
const TYPE_MAX = 60;
const DESC_MAX = 80;
const META_TRIES = 5; // the Agent tool's description is in a meta file Claude writes next to the subagent transcript, maybe a moment after SubagentStart
const META_WAIT_MS = 60;

const inboxDir = (env = process.env) => env.HERDR_INBOX_DIR || path.join(os.homedir(), ".herdr-inbox");
const termDir = (dir, id) => (SAFE.test(String(id ?? "")) ? path.join(dir, DIR, id) : null);
const agentFile = (dir, id, agent) => (SAFE.test(String(agent ?? "")) && termDir(dir, id) ? path.join(termDir(dir, id), `${agent}.json`) : null);
const CTRL = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u202a-\\u202e\\u2066-\\u2069]", "g"); // control and bidi-override characters
const cleanType = (v) => String(v ?? "").replace(CTRL, " ").trim().slice(0, TYPE_MAX);

const cleanDesc = (v) => String(v ?? "").replace(CTRL, " ").replace(/\s+/g, " ").trim().slice(0, DESC_MAX);

// The task name the Agent tool was given (its `description`), or "". Claude keeps it in <session transcript minus .jsonl>/subagents/agent-<id>.meta.json.
// Another CLI (agent-hook.cjs sets agent_kind) has no such file: its subagents show their type only.
function metaPath(payload) {
  const t = String(payload?.transcript_path ?? "");
  if ((payload?.agent_kind && payload.agent_kind !== "claude") || !t.endsWith(".jsonl") || !SAFE.test(String(payload?.agent_id ?? ""))) return "";
  const meta = path.join(t.slice(0, -6), "subagents", `agent-${payload.agent_id}.meta.json`);
  return meta.length <= 600 ? meta : "";
}
function descAt(meta) {
  try { return meta ? cleanDesc(JSON.parse(fs.readFileSync(meta, "utf8")).description) : ""; } catch { return ""; }
}
function readDesc(payload) { return descAt(metaPath(payload)); }
function sleepMs(ms) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} }
function waitDesc(payload) {
  const meta = metaPath(payload);
  if (!meta) return "";
  for (let i = 0; i < META_TRIES; i++) {
    const d = descAt(meta);
    if (d) return d;
    if (i < META_TRIES - 1) sleepMs(META_WAIT_MS);
  }
  return "";
}

// One record read back: {type, desc, state, started, ended} or null when it is not one of ours.
function parseRecord(text) {
  try {
    const o = JSON.parse(text);
    if (!o || typeof o !== "object") return null;
    const num = (n) => (Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0);
    const meta = typeof o.meta === "string" && o.meta.endsWith(".meta.json") && o.meta.length <= 600 ? o.meta : "";
    const w = o.worker && SAFE.test(String(o.worker.name ?? "")) ? { worker: { name: o.worker.name, terminal: cleanType(o.worker.terminal) } } : {};
    return { type: cleanType(o.type), desc: cleanDesc(o.desc), ...(meta ? { meta } : {}), ...w, state: o.state === "done" ? "done" : "running", started: num(o.started), ended: num(o.ended) };
  } catch { return null; }
}
// Is the record still worth showing at `now`?
function fresh(rec, now) {
  if (!rec) return false;
  if (rec.state === "done") return now - (rec.ended || rec.started) <= DONE_KEEP_MS;
  return now - rec.started <= RUNNING_TTL_MS;
}

// Every record of one terminal's folder: [{id, file, rec}].
function readTerminal(folder) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(folder); } catch { return out; }
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    const id = n.slice(0, -5);
    if (!SAFE.test(id)) continue;
    const file = path.join(folder, n);
    let rec = null;
    try { rec = parseRecord(fs.readFileSync(file, "utf8")); } catch {}
    out.push({ id, file, rec });
  }
  return out;
}

// Deletes the stale files of a folder and the oldest ones beyond the cap. Best effort.
function prune(folder, now) {
  const items = readTerminal(folder);
  const keep = [];
  for (const it of items) {
    if (fresh(it.rec, now)) keep.push(it);
    else { try { fs.unlinkSync(it.file); } catch {} }
  }
  keep.sort((a, b) => b.rec.started - a.rec.started);
  for (const it of keep.slice(MAX_PER_TERMINAL)) { try { fs.unlinkSync(it.file); } catch {} }
}

function writeAtomic(file, rec) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// The hook side. `payload` is the hook's stdin object. Returns the record written, or null (nothing to do or anything went wrong).
// SubagentStart -> running (started = now); SubagentStop -> done (ended = now) keeping the start and type, and ignored when there is no start
// (the hook was installed while the subagent ran: there is nothing to show about it).
function record(env, payload, now = Date.now()) {
  try {
    const ev = payload?.hook_event_name;
    if (!EVENTS.has(ev)) return null;
    const id = String(env?.HC_TERMINAL_ID ?? "").trim();
    const dir = inboxDir(env);
    const file = agentFile(dir, id, payload.agent_id);
    if (!file) return null;
    let rec;
    if (ev === "SubagentStart") {
      const meta = metaPath(payload); // kept so the reader can fill a description Claude wrote after the wait (#171)
      rec = { type: cleanType(payload.agent_type), desc: waitDesc(payload), ...(meta ? { meta } : {}), state: "running", started: now, ended: 0 };
    } else {
      let old = null;
      try { old = parseRecord(fs.readFileSync(file, "utf8")); } catch {}
      if (!old) return null;
      rec = { type: old.type || cleanType(payload.agent_type), desc: old.desc || readDesc(payload), ...(old.meta ? { meta: old.meta } : {}), ...(old.worker ? { worker: old.worker } : {}), state: "done", started: old.started, ended: now };
    }
    writeAtomic(file, rec);
    prune(termDir(dir, id), now);
    return rec;
  } catch { return null; }
}

// #474: the worker thread a hub's subagent was written to at its start, kept in its row so its stop goes to the same thread. -> true when written.
function remember(env, agentId, worker) {
  try {
    const file = agentFile(inboxDir(env), String(env?.HC_TERMINAL_ID ?? "").trim(), agentId);
    if (!file || !SAFE.test(String(worker?.name ?? ""))) return false;
    const old = parseRecord(fs.readFileSync(file, "utf8"));
    if (!old) return false;
    writeAtomic(file, { ...old, worker: { name: worker.name, terminal: cleanType(worker.terminal) } });
    return true;
  } catch { return false; }
}

// The reader side: {<terminal id>: [{id, type, state, started, ended}]} of every record still fresh at `now`, newest start first.
// A missing folder or an unreadable file is nothing. Stale files are left for the next write to delete (the reader never changes anything).
function readAll(dir = inboxDir(), now = Date.now()) {
  const out = {};
  let ids = [];
  try { ids = fs.readdirSync(path.join(dir, DIR)); } catch { return out; }
  for (const tid of ids) {
    if (!SAFE.test(tid)) continue;
    const list = readTerminal(path.join(dir, DIR, tid)).filter((it) => fresh(it.rec, now)).map((it) => { const { meta, worker, ...r } = it.rec; return { id: it.id, ...r, desc: r.desc || (r.state === "running" ? descAt(meta) : "") }; }); // #171: a running one whose description came late
    list.sort((a, b) => b.started - a.started || (a.id < b.id ? -1 : 1));
    if (list.length) out[tid] = list.slice(0, MAX_PER_TERMINAL);
  }
  return out;
}

module.exports = { DIR, EVENTS, MAX_PER_TERMINAL, DONE_KEEP_MS, RUNNING_TTL_MS, inboxDir, termDir, agentFile, parseRecord, fresh, prune, record, remember, readAll };
