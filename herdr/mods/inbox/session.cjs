// Session records (#194): which transcript each terminal's Claude session writes, so the desk can read the model a leader or worker runs on.
//   <inbox dir>/session/<terminal id>.json = {path, sid, at}   (0600; `at` = ISO time of the last write)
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

const inboxDir = (env = process.env) => env?.HERDR_INBOX_DIR || process.env.HERDR_INBOX_DIR || path.join(os.homedir(), ".herdr-inbox");
const sessionFile = (dir, id) => (SAFE.test(String(id ?? "")) ? path.join(dir, DIR, `${id}.json`) : null);

// {path, sid} of a hook payload, or null when there is no usable absolute .jsonl transcript path.
function recordOf(payload) {
  const p = typeof payload?.transcript_path === "string" ? payload.transcript_path : "";
  if (!p || p.length > 1024 || p.includes("\0") || !path.isAbsolute(p) || !p.endsWith(".jsonl")) return null;
  return { path: p, sid: typeof payload.session_id === "string" ? payload.session_id.slice(0, 80) : "" };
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
      if (old?.path === rec.path && old?.sid === rec.sid && now - Date.parse(old.at) < REFRESH_MS) return false;
    } catch {}
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ ...rec, at: new Date(Number(now) || Date.now()).toISOString() }), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

// The reader side: {<terminal id>: {path, sid}} of every record refreshed within 7 days of `now`. A missing folder or a broken file is nothing.
function readAll(dir = inboxDir(), now = Date.now()) {
  const out = {};
  let names = [];
  try { names = fs.readdirSync(path.join(dir, DIR)); } catch { return out; }
  for (const n of names.slice(0, MAX_RECORDS)) {
    const id = n.endsWith(".json") ? n.slice(0, -5) : "";
    if (!SAFE.test(id)) continue;
    try {
      const o = JSON.parse(fs.readFileSync(path.join(dir, DIR, n), "utf8"));
      const rec = recordOf({ transcript_path: o?.path, session_id: o?.sid });
      const at = Date.parse(o?.at);
      if (rec && Number.isFinite(at) && now - at <= MAX_AGE_MS) out[id] = rec;
    } catch {}
  }
  return out;
}

module.exports = { DIR, EVENTS, MAX_AGE_MS, REFRESH_MS, inboxDir, sessionFile, recordOf, record, readAll };
