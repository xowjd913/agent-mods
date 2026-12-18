// #468: a non-interactive run (`codex exec`, `claude -p`, `agy -p`) started from a terminal's shell inherits its HC_TERMINAL_ID; its hook events are not that terminal's.
// Claude sets CLAUDE_CODE_ENTRYPOINT per run (sdk-cli for -p); a Codex exec rollout starts with session_meta source "exec"; agy shows it only in its argv.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const HEAD_BYTES = 64 * 1024;

function firstLine(file, fsm = fs) {
  let fd;
  try {
    fd = fsm.openSync(file, "r");
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = fsm.readSync(fd, buf, 0, HEAD_BYTES, 0);
    const text = buf.toString("utf8", 0, n);
    const nl = text.indexOf("\n");
    return nl >= 0 ? text.slice(0, nl) : text;
  } catch { return ""; } finally { if (fd !== undefined) try { fsm.closeSync(fd); } catch {} }
}

function codexExec(transcript, fsm = fs) {
  if (typeof transcript !== "string" || !path.isAbsolute(transcript)) return false;
  const line = firstLine(transcript, fsm);
  if (!line) return false;
  try {
    const o = JSON.parse(line);
    return o?.type === "session_meta" && (o.payload?.source === "exec" || o.payload?.originator === "codex_exec");
  } catch {
    return /^\{[^\n]*"type":"session_meta"/.test(line) && /"(?:originator":"codex_exec|source":"exec)"/.test(line);
  }
}

const AGY_BIN = /(^|[\\/])(agy|antigravity)(\.exe)?$/i;
const AGY_PRINT = /^(-p|--print|--prompt)(=|$)/;
function processArgs(pid) {
  const out = execFileSync("ps", ["-o", "ppid=,args=", "-p", String(pid)], { encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
  const m = /^(\d+)\s+(.*)$/.exec(out);
  return m ? { ppid: Number(m[1]), args: m[2].split(/\s+/) } : null;
}
// ps prints the arguments joined by spaces, so a prompt word "-p" in an interactive run's argv would also match; only the nearest agy above the hook counts.
function agyPrint(pid = process.ppid, ps = processArgs, depth = 4) {
  for (let i = 0; i < depth && pid > 1; i++) {
    let p;
    try { p = ps(pid); } catch { return false; }
    if (!p) return false;
    if (AGY_BIN.test(p.args[0] ?? "")) return p.args.slice(1).some((a) => AGY_PRINT.test(a));
    pid = p.ppid;
  }
  return false;
}

function isHeadless(env = process.env, payload = null, { fsm = fs, ps = processArgs, pid = process.ppid } = {}) {
  const kind = payload?.agent_kind || "claude";
  if (kind === "claude") return /^sdk-/.test(String(env?.CLAUDE_CODE_ENTRYPOINT ?? ""));
  if (kind === "codex") return codexExec(payload?.transcript_path, fsm);
  if (kind === "antigravity") return agyPrint(pid, ps);
  return false;
}

module.exports = { isHeadless, codexExec, agyPrint, firstLine };
