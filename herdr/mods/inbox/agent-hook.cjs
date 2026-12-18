#!/usr/bin/env node
// The hook entry point for every agent CLI: `node agent-hook.cjs --agent <claude|codex|antigravity>` (installed by `install.cjs hook --agent <id>`).
// It turns the CLI's hook payload into Claude's shape (agent-kinds.cjs normalize + asClaudePayload) and runs the po-hook on it, so the session,
// subagent, coordinator and desk lines are the same whatever CLI the terminal runs. Claude installs keep calling po-hook.cjs directly.
// Rules: exit 0 always and print nothing. Codex treats plain text from a Stop hook as invalid; Antigravity reads stdout as a decision only with exit 0
// and valid JSON, so empty output is "no decision".
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const loadKinds = () => { try { return require("./agent-kinds.cjs"); } catch { return require("../../agent-kinds/agent-kinds.cjs"); } }; // bundled next to this file when installed

function agentArg(argv) {
  const i = argv.indexOf("--agent");
  return i >= 0 ? String(argv[i + 1] ?? "") : "claude";
}

function readRaw() {
  try { const o = JSON.parse(fs.readFileSync(0, "utf8")); return o && typeof o === "object" ? o : null; } catch { return null; }
}

// The last model reply in an Antigravity transcript.jsonl (its Stop carries no reply text). The line shape is not documented (ASSUMED
// transcript.antigravity): the last line whose role / type / source names the model or the planner, its text from the usual fields. Only the file's tail is read.
const TAIL_BYTES = 512 * 1024;
const REPLY_KIND = /^(model|assistant|planner|planner_response|agent|CORTEX_STEP_TYPE_PLANNER_RESPONSE|PLANNER_RESPONSE)$/i;
const USER_KIND = /user/i; // any role / type naming the person ends the scan: an older reply is never this turn's
function textOf(o, depth = 0) {
  if (typeof o === "string") return o;
  if (!o || typeof o !== "object" || depth > 4) return "";
  if (Array.isArray(o)) return o.map((x) => textOf(x, depth + 1)).filter(Boolean).join("\n");
  for (const k of ["modifiedResponse", "response", "text", "content", "parts", "message", "plannerResponse"]) {
    const t = textOf(o[k], depth + 1);
    if (t.trim()) return t;
  }
  return "";
}
// `from` = the transcript size when the turn's prompt came (turn memory below): only what was written after it can be this turn's reply.
function lastReply(file, fsm = fs, from = 0) {
  let text = "";
  try {
    const fd = fsm.openSync(file, "r");
    try {
      const size = fsm.fstatSync(fd).size;
      const start = Math.max(from > 0 && from <= size ? from : 0, size - TAIL_BYTES);
      const len = size - start;
      const buf = Buffer.alloc(len);
      fsm.readSync(fd, buf, 0, len, start);
      text = buf.toString("utf8");
    } finally { fsm.closeSync(fd); }
  } catch { return ""; }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let o;
    try { o = JSON.parse(lines[i]); } catch { continue; }
    if (!o || typeof o !== "object") continue;
    const who = [o.role, o.type, o.source, o.author, o.stepType].filter((v) => typeof v === "string");
    if (who.some((w) => USER_KIND.test(w))) return ""; // the turn's newest line is the person's: no reply yet
    if (who.some((w) => REPLY_KIND.test(w))) { const t = textOf(o).trim(); if (t) return t; }
  }
  return "";
}

// Antigravity turn memory, one small file per conversation (<inbox dir>/agent-turn/<id>.json = {key, size}): the prompt's key drops a repeated
// first-call event, and the transcript size at the prompt is where the Stop starts looking for the reply. A failure only loses that help.
function turnMemory(env = process.env) {
  const dir = path.join(env.HERDR_INBOX_DIR || path.join(os.homedir(), ".herdr-inbox"), "agent-turn");
  const file = (sid) => (/^[A-Za-z0-9._-]{1,80}$/.test(sid) ? path.join(dir, `${sid}.json`) : null);
  return {
    get(sid) { try { return JSON.parse(fs.readFileSync(file(sid), "utf8")); } catch { return null; } },
    set(sid, v) { const f = file(sid); if (!f) return; try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(f, JSON.stringify(v), { mode: 0o600 }); } catch { /* best effort */ } },
  };
}
const sizeOf = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };

// The payload the po-hook gets for `raw` of CLI `id`, or null when it is not an event we use. Claude's own payload goes through as it is.
const NO_MEMORY = { get: () => null, set: () => {} };
function toPayload(id, raw, K = loadKinds(), readReply = lastReply, mem = NO_MEMORY) {
  if (!K.isKind(id) || !raw || typeof raw !== "object") return null;
  if (id === "claude") return raw;
  const ev = K.normalize(id, raw);
  if (ev && (ev.event === "prompt" || ev.event === "turnEnd") && ev.agentId) return null; // a subagent's turn, fired with the parent's terminal id (ASSUMED subTurn.codex / subTurn.antigravity)
  if (ev && K.kindOf(id).hookFormat === "antigravity" && ev.sessionId) {
    if (ev.event === "prompt") {
      const key = `${ev.steps ?? ""}:${crypto.createHash("sha1").update(ev.text).digest("hex")}`;
      if (mem.get(ev.sessionId)?.key === key) return null; // the same turn's first-call event again
      mem.set(ev.sessionId, { key, size: ev.transcript ? sizeOf(ev.transcript) : 0 });
    } else if (ev.event === "turnEnd" && !ev.text && ev.transcript && !ev.again) {
      ev.text = readReply(ev.transcript, fs, Number(mem.get(ev.sessionId)?.size) || 0);
    }
  }
  return K.asClaudePayload(ev);
}

// A Codex TUI joined to the app-server daemon (remote control) has its hooks run by the daemon, without the terminal's HC_TERMINAL_ID.
function hookEnv(id, raw, env, find = (p, e) => require("./codex-remote.cjs").terminalFor(p, e)) {
  if (id !== "codex" || String(env.HC_TERMINAL_ID ?? "").trim()) return env;
  let t = "";
  try { t = find(raw, env); } catch {}
  return t ? { ...env, HC_TERMINAL_ID: t } : env;
}

function main(argv = process.argv.slice(2), env = process.env, raw = readRaw(), run = (e, p) => require("./po-hook.cjs").run(e, p)) {
  const id = agentArg(argv);
  const payload = toPayload(id, raw, loadKinds(), lastReply, turnMemory(env));
  if (!payload) return null;
  return run(hookEnv(id, raw, env), payload);
}

module.exports = { agentArg, toPayload, lastReply, turnMemory, hookEnv, main };

if (require.main === module) {
  try { main(); } catch { /* never fail the session */ }
  process.exit(0);
}
