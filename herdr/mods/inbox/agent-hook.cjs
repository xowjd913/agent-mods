#!/usr/bin/env node
// The hook entry point for every agent CLI: `node agent-hook.cjs --agent <claude|codex|antigravity>` (installed by `install.cjs hook --agent <id>`).
// It turns the CLI's hook payload into Claude's shape (agent-kinds.cjs normalize + asClaudePayload) and runs the po-hook on it, so the session,
// subagent, coordinator and desk lines are the same whatever CLI the terminal runs. Claude installs keep calling po-hook.cjs directly.
// Rules: exit 0 always and print nothing. Codex treats plain text from a Stop hook as invalid; Antigravity reads stdout as a decision only with exit 0
// and valid JSON, so empty output is "no decision".
"use strict";
const fs = require("fs");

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
const USER_KIND = /^(user|user_input|USER_INPUT|CORTEX_STEP_TYPE_USER_INPUT)$/i;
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
function lastReply(file, fsm = fs) {
  let text = "";
  try {
    const fd = fsm.openSync(file, "r");
    try {
      const size = fsm.fstatSync(fd).size;
      const len = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fsm.readSync(fd, buf, 0, len, size - len);
      text = buf.toString("utf8");
    } finally { fsm.closeSync(fd); }
  } catch { return ""; }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let o;
    try { o = JSON.parse(lines[i]); } catch { continue; }
    if (!o || typeof o !== "object") continue;
    const who = [o.role, o.type, o.source, o.author, o.stepType].find((v) => typeof v === "string") ?? "";
    if (USER_KIND.test(who)) return ""; // the turn's newest line is the person's: no reply yet
    if (REPLY_KIND.test(who)) { const t = textOf(o).trim(); if (t) return t; }
  }
  return "";
}

// The payload the po-hook gets for `raw` of CLI `id`, or null when it is not an event we use. Claude's own payload goes through as it is.
function toPayload(id, raw, K = loadKinds(), readReply = lastReply) {
  if (!K.isKind(id) || !raw || typeof raw !== "object") return null;
  if (id === "claude") return raw;
  const ev = K.normalize(id, raw);
  if (ev && (ev.event === "prompt" || ev.event === "turnEnd") && ev.agentId) return null; // a subagent's turn, fired with the parent's terminal id (ASSUMED subTurn.codex / subTurn.antigravity)
  if (ev && ev.event === "turnEnd" && !ev.text && ev.transcript && K.kindOf(id).hookFormat === "antigravity") ev.text = readReply(ev.transcript);
  return K.asClaudePayload(ev);
}

function main(argv = process.argv.slice(2), env = process.env, raw = readRaw(), run = (e, p) => require("./po-hook.cjs").run(e, p)) {
  const payload = toPayload(agentArg(argv), raw);
  if (!payload) return null;
  return run(env, payload);
}

module.exports = { agentArg, toPayload, lastReply, main };

if (require.main === module) {
  try { main(); } catch { /* never fail the session */ }
  process.exit(0);
}
