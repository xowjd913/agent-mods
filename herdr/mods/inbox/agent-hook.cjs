#!/usr/bin/env node
// The hook entry point for every agent CLI: `node agent-hook.cjs --agent <claude|codex|gemini>` (installed by `install.cjs hook --agent <id>`).
// It turns the CLI's hook payload into Claude's shape (agent-kinds.cjs normalize + asClaudePayload) and runs the po-hook on it, so the session,
// subagent, coordinator and desk lines are the same whatever CLI the terminal runs. Claude installs keep calling po-hook.cjs directly.
// Rules: exit 0 always and print nothing. Codex treats plain text from a Stop hook as invalid, and Gemini retries a turn on exit 2.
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

// The payload the po-hook gets for `raw` of CLI `id`, or null when it is not an event we use. Claude's own payload goes through as it is.
function toPayload(id, raw, K = loadKinds()) {
  if (!K.isKind(id) || !raw || typeof raw !== "object") return null;
  if (id === "claude") return raw;
  const ev = K.normalize(id, raw);
  if (ev && (ev.event === "prompt" || ev.event === "turnEnd") && ev.agentId) return null; // a subagent thread's turn, fired with the parent's terminal id (ASSUMED subTurn.codex)
  return K.asClaudePayload(ev);
}

function main(argv = process.argv.slice(2), env = process.env, raw = readRaw(), run = (e, p) => require("./po-hook.cjs").run(e, p)) {
  const payload = toPayload(agentArg(argv), raw);
  if (!payload) return null;
  return run(env, payload);
}

module.exports = { agentArg, toPayload, main };

if (require.main === module) {
  try { main(); } catch { /* never fail the session */ }
  process.exit(0);
}
