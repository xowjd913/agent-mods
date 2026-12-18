// #468: a non-interactive run (`codex exec`, `claude -p`, `agy -p`) started from a terminal's shell inherits its HC_TERMINAL_ID; its hook events are not that terminal's.
// Claude sets CLAUDE_CODE_ENTRYPOINT per run (sdk-cli for -p); a Codex exec rollout starts with session_meta source "exec" (no rollout yet: its argv); agy shows it only in its argv.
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

// true / false from the rollout's session_meta line, null when there is no such line to read (no path, no file yet, another first line).
function codexExec(transcript, fsm = fs) {
  if (typeof transcript !== "string" || !path.isAbsolute(transcript)) return null;
  const line = firstLine(transcript, fsm);
  if (!line) return null;
  try {
    const o = JSON.parse(line);
    if (o?.type !== "session_meta") return null;
    return o.payload?.source === "exec" || o.payload?.originator === "codex_exec";
  } catch {
    if (!/^\{[^\n]*"type":"session_meta"/.test(line)) return null;
    return /"(?:originator":"codex_exec|source":"exec)"/.test(line);
  }
}

function processArgs(pid) {
  const out = execFileSync("ps", ["-o", "ppid=,args=", "-p", String(pid)], { encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
  const m = /^(\d+)\s+(.*)$/.exec(out);
  return m ? { ppid: Number(m[1]), args: m[2].split(/\s+/) } : null;
}
// The arguments after the binary of the nearest process above the hook that runs `bin` (a node wrapper `node .../codex` counts), or null.
function nearestArgs(bin, pid = process.ppid, ps = processArgs, depth = 4) {
  for (let i = 0; i < depth && pid > 1; i++) {
    let p;
    try { p = ps(pid); } catch { return null; }
    if (!p) return null;
    const a = p.args;
    if (bin.test(a[0] ?? "")) return a.slice(1);
    if (/(^|[\\/])node(\.exe)?$/i.test(a[0] ?? "") && bin.test(a[1] ?? "")) return a.slice(2);
    pid = p.ppid;
  }
  return null;
}
// ps joins the arguments with spaces, so only flags before the first plain argument (a subcommand or the prompt) are read; an unknown flag that takes a value ends the scan early.
function scanFlags(args, valueFlags, hit) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("-") || a === "-") return { hit: false, first: a };
    const name = a.split("=")[0];
    if (hit(name)) return { hit: true };
    if (!a.includes("=") && valueFlags.has(name)) i++;
  }
  return { hit: false, first: "" };
}

const CODEX_BIN = /(^|[\\/])codex(\.exe|\.js)?$/i;
const CODEX_VALUE = new Set(["-c", "--config", "-m", "--model", "-p", "--profile", "-s", "--sandbox", "-a", "--ask-for-approval", "-C", "--cd", "-i", "--image", "--add-dir", "--enable", "--disable", "--local-provider"]);
function codexExecProcess(pid = process.ppid, ps = processArgs) {
  const args = nearestArgs(CODEX_BIN, pid, ps);
  if (!args) return false;
  const first = scanFlags(args, CODEX_VALUE, () => false).first;
  return first === "exec" || first === "e";
}

const AGY_BIN = /(^|[\\/])(agy|antigravity)(\.exe)?$/i;
const AGY_PRINT = new Set(["-p", "--print", "--prompt"]);
const AGY_VALUE = new Set(["--add-dir", "--agent", "--conversation", "--effort", "--hub-port", "--input-format", "--json-schema", "--log-file", "--mode", "--model", "--output-format", "--print-timeout", "--project", "--sandbox", "--settings"]);
function agyPrint(pid = process.ppid, ps = processArgs) {
  const args = nearestArgs(AGY_BIN, pid, ps);
  return args ? scanFlags(args, AGY_VALUE, (f) => AGY_PRINT.has(f)).hit : false;
}

function isHeadless(env = process.env, payload = null, { fsm = fs, ps = processArgs, pid = process.ppid } = {}) {
  const kind = payload?.agent_kind || "claude";
  if (kind === "claude") return /^sdk-/.test(String(env?.CLAUDE_CODE_ENTRYPOINT ?? ""));
  if (kind === "codex") return codexExec(payload?.transcript_path, fsm) ?? codexExecProcess(pid, ps);
  if (kind === "antigravity") return agyPrint(pid, ps);
  return false;
}

module.exports = { isHeadless, codexExec, codexExecProcess, agyPrint, nearestArgs, scanFlags, firstLine };
