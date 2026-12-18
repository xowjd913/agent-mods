#!/usr/bin/env node
// The phone's ChatGPT app reaches Codex only through its app-server daemon; a TUI joins it with `--remote unix://` (Codex 0.179, experimental).
// Daemon-run hooks lack the terminal's HC_TERMINAL_ID, so the terminal is found back by session id from <inbox dir>/codex-remote/<terminal>.json.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCT = /[\\/]\.codex-accounts[\\/][a-z0-9][a-z0-9-]{0,18}$/;
const REMOTE_ADDR = "unix://";
const inboxDir = (env = process.env) => env.HERDR_INBOX_DIR || path.join(env.HOME || os.homedir(), ".herdr-inbox");
const bindDir = (env) => path.join(inboxDir(env), "codex-remote");
const okDir = (d) => typeof d === "string" && path.isAbsolute(d) && !/[\x00-\x1f\x7f]/.test(d);
const homeOk = (h) => okDir(h) && ACCT.test(h);

function lastJson(text) {
  const lines = String(text ?? "").trim().split("\n").reverse();
  for (const l of lines) { try { const o = JSON.parse(l); if (o && typeof o === "object") return o; } catch {} }
  return null;
}
const runCodex = (args, env) => {
  const r = spawnSync("codex", args, { env, encoding: "utf8", timeout: 60000 });
  return { code: r.status ?? -1, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? r.error?.message ?? "") };
};
const codexEnv = (home, env = process.env) => (homeOk(home) ? { ...env, CODEX_HOME: home } : env);
const cut = (s, n = 160) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// The daemon refuses --add-dir from a client, so hc's state dir (workers' reports, hc send) is made writable in the daemon's config.toml.
const hcStateDir = (env = process.env) => path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local", "state"), "herdr-core");
const inboxDirOf = (env = process.env) => env.HERDR_INBOX_DIR || path.join(env.HOME || os.homedir(), ".herdr-inbox");
const tomlStr = (s) => JSON.stringify(String(s));
// config.toml text with `dir` in [sandbox_workspace_write].writable_roots; the same text when it is there; null when the key is written in a shape this does not edit.
function withWritableRoot(text, dir) {
  const src = String(text ?? "");
  const lines = src.split("\n");
  if (lines.some((l) => /^\s*sandbox_workspace_write\s*[.=]/.test(l))) return null;
  const head = lines.findIndex((l) => /^\s*\[sandbox_workspace_write\]\s*(#.*)?$/.test(l));
  if (head < 0) return `${src}${src && !src.endsWith("\n") ? "\n" : ""}\n[sandbox_workspace_write]\nwritable_roots = [${tomlStr(dir)}]\n`;
  let end = lines.findIndex((l, i) => i > head && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  const k = lines.findIndex((l, i) => i > head && i < end && /^\s*writable_roots\s*=/.test(l));
  if (k < 0) { lines.splice(head + 1, 0, `writable_roots = [${tomlStr(dir)}]`); return lines.join("\n"); }
  const m = /^(\s*writable_roots\s*=\s*\[)(.*)\]\s*(#.*)?$/.exec(lines[k]);
  if (!m) return null;
  let items = null;
  try { items = JSON.parse(`[${m[2]}]`); } catch { return null; }
  if (!Array.isArray(items) || !items.every((x) => typeof x === "string")) return null;
  if (items.includes(dir)) return src;
  lines[k] = `writable_roots = ${JSON.stringify([...items, dir]).replace(/","/g, '", "')}`;
  return lines.join("\n");
}
function ensureRoot({ home = "", env = process.env, fsm = fs } = {}) {
  const file = path.join(homeOk(home) ? home : env.CODEX_HOME || path.join(env.HOME || os.homedir(), ".codex"), "config.toml");
  let text = "";
  try { text = fsm.readFileSync(file, "utf8"); } catch (e) { if (e?.code !== "ENOENT") return { ok: false, changed: false }; }
  let next = text;
  for (const dir of [hcStateDir(env), inboxDirOf(env)]) { next = withWritableRoot(next, dir); if (next === null) return { ok: false, changed: false }; } // #482: progress notes go to the inbox dir
  if (next === text) return { ok: true, changed: false };
  const tmp = `${file}.${process.pid}.tmp`;
  fsm.writeFileSync(tmp, next, { mode: 0o600 });
  fsm.renameSync(tmp, file);
  return { ok: true, changed: true };
}

function on({ home = "", env = process.env, run = runCodex, root = ensureRoot } = {}) {
  const e = codexEnv(home, env);
  let rr = { ok: false, changed: false };
  try { rr = root({ home, env }); } catch {}
  const s = run(["remote-control", "start", "--json"], e);
  const st = lastJson(s.stdout);
  if (!st || st.mode !== "daemon") return { ok: false, error: `원격 연결 서버를 켜지 못했습니다(${cut(s.stderr || s.stdout) || `종료 코드 ${s.code}`})` };
  const p = run(["remote-control", "pair", "--json"], e);
  const pr = lastJson(p.stdout);
  const code = typeof pr?.manualPairingCode === "string" && /^[A-Z0-9-]{4,40}$/.test(pr.manualPairingCode) ? pr.manualPairingCode : "";
  return {
    ok: true, server: cut(st.serverName, 80), status: cut(st.status, 20), code,
    expiresAt: code && Number.isFinite(Number(pr.expiresAt)) ? Number(pr.expiresAt) * 1000 : 0,
    pairError: code ? "" : cut(p.stderr || p.stdout),
    hcWritable: rr.ok,
  };
}

// The running TUI's argv turned into `codex resume <sid> ... --remote unix://`: its own options kept, except the ones Codex refuses with --remote
// (--add-dir, writable_roots overrides) and an earlier resume / remote target.
const VALUE_OPTS = new Set(["-m", "--model", "-c", "--config", "-s", "--sandbox", "-a", "--ask-for-approval", "-p", "--profile", "-C", "--cd", "-i", "--image", "--enable", "--disable", "--add-dir", "--remote", "--remote-auth-token-env"]);
function resumeArgv(argv, sid) {
  const a = (Array.isArray(argv) ? argv : []).map(String);
  const out = ["codex", "resume", sid];
  for (let i = 1; i < a.length; i++) {
    const x = a[i];
    if (i === 1 && x === "resume") { if (a[i + 1] && !a[i + 1].startsWith("-")) i++; continue; }
    if (x === "--add-dir" || x === "--remote" || x === "--remote-auth-token-env") { i++; continue; }
    if (/^--(add-dir|remote|remote-auth-token-env)=/.test(x)) continue;
    if ((x === "-c" || x === "--config") && /^sandbox_workspace_write\.writable_roots=/.test(a[i + 1] ?? "")) { i++; continue; }
    if (VALUE_OPTS.has(x)) { if (i + 1 < a.length) out.push(x, a[++i]); continue; }
    if (x.startsWith("-")) out.push(x);
  }
  return [...out, "--remote", REMOTE_ADDR];
}
const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
function shellLine({ cwd, home = "", argv }) {
  const env = homeOk(home) ? `CODEX_HOME=${q(home)} ` : "";
  return `cd ${q(cwd)} && ${env}${argv[0]}${argv.slice(1).map((a) => ` ${/^[\w./:=@%+-]+$/.test(a) ? a : q(a)}`).join("")}`;
}
const isRemote = (argv) => Array.isArray(argv) && argv.some((a) => a === "--remote" || String(a).startsWith("--remote="));

// The Codex session id the room's terminal last reported (session.cjs record), "" when none.
function sessionId(terminal, env = process.env) {
  if (!SAFE.test(String(terminal ?? ""))) return "";
  try {
    const j = JSON.parse(fs.readFileSync(path.join(inboxDir(env), "session", `${terminal}.json`), "utf8"));
    return j && j.kind === "codex" && SID.test(String(j.sid ?? "")) ? j.sid : "";
  } catch { return ""; }
}

function writeBinding(rec, env = process.env) {
  const dir = bindDir(env);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, `${rec.terminal}.json`), tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...rec, at: new Date().toISOString() }), { mode: 0o600 });
  fs.renameSync(tmp, f);
}
function bind({ terminal, cwd, sid = "" }, env = process.env) {
  if (!SAFE.test(String(terminal ?? "")) || !okDir(cwd) || (sid && !SID.test(sid))) return false;
  try { writeBinding({ terminal, cwd, sid }, env); return true; } catch { return false; }
}
function bindings(env = process.env) {
  const dir = bindDir(env);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const n of names) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8"));
      if (j && SAFE.test(String(j.terminal ?? "")) && `${j.terminal}.json` === n) out.push(j);
    } catch {}
  }
  return out;
}
// The terminal a daemon-run Codex hook belongs to: the binding with its session id; else one waiting in the same folder with no session yet,
// which then takes this session (a resume whose id was not known). "" when none.
function terminalFor(payload, env = process.env) {
  const sid = String(payload?.session_id ?? ""), cwd = String(payload?.cwd ?? "");
  if (!SID.test(sid)) return "";
  const all = bindings(env);
  const hit = all.find((b) => b.sid === sid);
  if (hit) return hit.terminal;
  const open = all.filter((b) => !b.sid && b.cwd === cwd);
  if (open.length !== 1) return "";
  try { writeBinding({ ...open[0], sid }, env); } catch {}
  return open[0].terminal;
}

function prep({ terminal, cwd, argv, home = "" }, env = process.env) {
  if (!SAFE.test(String(terminal ?? ""))) return { ok: false, error: "터미널을 알 수 없습니다" };
  if (!okDir(cwd)) return { ok: false, error: "Codex가 실행 중인 폴더를 알 수 없습니다" };
  const sid = sessionId(terminal, env);
  if (!sid) return { ok: false, error: "이 터미널의 Codex 세션을 찾지 못했습니다(한 번 이상 대화한 뒤 다시 누르세요)" };
  if (!bind({ terminal, cwd, sid }, env)) return { ok: false, error: "연결 기록을 쓰지 못했습니다" };
  return { ok: true, sid, line: shellLine({ cwd, home, argv: resumeArgv(argv, sid) }) };
}

function flag(argv, name) { const i = argv.indexOf(name); return i >= 0 ? String(argv[i + 1] ?? "") : ""; }
function runCommand(argv, env = process.env) {
  const [cmd] = argv;
  if (cmd === "on") return on({ home: flag(argv, "--home"), env });
  if (cmd === "prep") {
    let a = null;
    try { a = JSON.parse(flag(argv, "--argv")); } catch {}
    if (!Array.isArray(a) || !a.length) return { ok: false, error: "실행 중인 Codex 명령을 읽지 못했습니다" };
    return prep({ terminal: flag(argv, "--terminal"), cwd: flag(argv, "--cwd"), argv: a, home: flag(argv, "--home") }, env);
  }
  return null;
}

module.exports = { on, withWritableRoot, ensureRoot, resumeArgv, shellLine, isRemote, sessionId, bind, bindings, terminalFor, prep, runCommand, lastJson, REMOTE_ADDR };

if (require.main === module) {
  let out = null;
  try { out = runCommand(process.argv.slice(2)); } catch (e) { out = { ok: false, error: `처리하지 못했습니다: ${cut(e?.message ?? e, 120)}` }; }
  if (!out) { process.stderr.write("usage: codex-remote.cjs on [--home <dir>] | prep --terminal <t> --cwd <dir> --argv <json> [--home <dir>]\n"); process.exit(2); }
  process.stdout.write(`${JSON.stringify(out)}\n`);
}
