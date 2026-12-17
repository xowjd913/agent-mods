#!/usr/bin/env node
// Opt-in detail for the inbox usage panel: plan, per-model weekly limits, extra usage, account. The status line payload has only 5h/7d, so this reads
// the Claude Code login of one account folder and asks the usage endpoint Claude Code's /usage uses (GET https://api.anthropic.com/api/oauth/usage).
//   Off unless ~/.herdr-inbox/usage-detail.json is {"enabled": true} (the panel's 켜기 button runs --enable). The token is only sent to api.anthropic.com
//   and never written anywhere. An expired token is not refreshed (that is Claude Code's job); the panel then says to use Claude Code once.
// Output: a `detail` key merged into the same usage-limits.json the status line writer keeps, and the endpoint's 5h/7d replace the file's limits.
// Usage: node usage-detail.cjs [--enable | --disable | --fetch]   (CLAUDE_CONFIG_DIR selects the account folder, as for Claude Code)
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");

const FLAG = ".herdr-inbox/usage-detail.json";
const URL = "https://api.anthropic.com/api/oauth/usage";
const EVERY_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 8000;
const MODEL_NAME = { opus: "Opus", sonnet: "Sonnet", haiku: "Haiku", fable: "Fable", omelette: "Fable", overage_included: "Fable" };
const NOT_MODEL = new Set(["oauth_apps", "cowork"]);

const flagFile = (home = os.homedir()) => path.join(home, FLAG);
function enabled(home) {
  try { return JSON.parse(fs.readFileSync(flagFile(home), "utf8"))?.enabled === true; } catch { return false; }
}
function setEnabled(on, home) {
  const f = flagFile(home);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `${JSON.stringify({ enabled: Boolean(on) })}\n`);
}

const configDir = (env, home = os.homedir()) => env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
const limitsFile = (env, home) => path.join(configDir(env, home), "usage-limits.json");
// Claude Code keeps the default login in ~/.claude.json and a CLAUDE_CONFIG_DIR login in <dir>/.claude.json.
const accountFiles = (env, home = os.homedir()) => (isDefaultDir(env.CLAUDE_CONFIG_DIR, home) ? [path.join(home, ".claude.json"), ...(env.CLAUDE_CONFIG_DIR ? [path.join(env.CLAUDE_CONFIG_DIR, ".claude.json")] : [])] : [path.join(env.CLAUDE_CONFIG_DIR, ".claude.json")]);

// Whether a CLAUDE_CONFIG_DIR value is just the default folder (~/.claude); the launcher sets it for the default account too.
const isDefaultDir = (dir, home = os.homedir()) => !dir || path.resolve(dir) === path.resolve(home, ".claude");
// The Keychain services to try, best first. Claude Code adds "-<first 8 hex of sha256(dir)>" when CLAUDE_CONFIG_DIR is set, but the default folder's live
// login is usually under the plain name (a suffixed item for it can be an old, empty one), so for the default folder both are tried, plain first.
function keychainServices(env, home = os.homedir()) {
  const dir = env.CLAUDE_CONFIG_DIR;
  const suffixed = dir ? `Claude Code-credentials-${crypto.createHash("sha256").update(dir).digest("hex").slice(0, 8)}` : null;
  if (!dir) return ["Claude Code-credentials"];
  return isDefaultDir(dir, home) ? ["Claude Code-credentials", suffixed] : [suffixed];
}
const oauthOf = (raw) => { try { const o = JSON.parse(raw)?.claudeAiOauth; return o && typeof o.accessToken === "string" && o.accessToken ? o : null; } catch { return null; } };

// The stored login {accessToken, subscriptionType, rateLimitTier} or null: macOS Keychain (keychainServices), then <dir>/.credentials.json.
function readLogin(env, home = os.homedir(), run = execFileSync, platform = process.platform) {
  if (platform === "darwin") {
    for (const service of keychainServices(env, home)) {
      let raw = null;
      try { raw = String(run("security", ["find-generic-password", "-s", service, "-w"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] })); } catch {}
      const o = raw && oauthOf(raw);
      if (o) return o;
    }
  }
  let raw = null;
  try { raw = fs.readFileSync(path.join(configDir(env, home), ".credentials.json"), "utf8"); } catch {}
  return raw ? oauthOf(raw) : null;
}

// "team" + "default_claude_max_5x" -> "Team 5x"; null when unknown.
function planName(login) {
  const t = String(login?.subscriptionType ?? "").trim();
  if (!t) return null;
  const x = /(\d+)x\b/.exec(String(login?.rateLimitTier ?? ""))?.[1];
  return `${t[0].toUpperCase()}${t.slice(1)}${x ? ` ${x}x` : ""}`;
}

const pct = (u) => (Number.isFinite(u) ? Math.max(0, Math.round(u)) : null);
const iso = (v) => { const t = Date.parse(v ?? ""); return Number.isFinite(t) ? new Date(t).toISOString() : undefined; };
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const modelName = (k) => MODEL_NAME[k] ?? k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
// A window object -> {percentUsed, resetsAt?} or null. A window with a reset time but no utilization yet (an unused per-model limit) counts as 0%.
function win(w) {
  if (!isObj(w)) return null;
  const u = [w.utilization, w.used_percentage, w.percent_used].find((x) => Number.isFinite(x));
  const r = iso(w.resets_at);
  if (u === undefined && !r) return null;
  return { percentUsed: u === undefined ? 0 : pct(u), ...(r ? { resetsAt: r } : {}) };
}
// Key names and value kinds only (never values), so an unexpected answer can be read from usage-limits.json: {"seven_day_x": "window", "y": "null", ...}.
function shapeOf(b) {
  const out = {};
  for (const [k, v] of Object.entries(b).slice(0, 40)) out[k] = v === null ? "null" : Array.isArray(v) ? `array(${v.length})` : isObj(v) ? (win(v) ? "window" : `object(${Object.keys(v).slice(0, 8).join(",")})`) : typeof v;
  return out;
}

// The endpoint's answer -> { limits, detail }. utilization is 0..100; extra usage amounts are in cents (Claude Code's /usage divides them by 100).
// Per-model weekly rows: seven_day_<model> windows, and also a nested {<model>: window} object under a seven_day_* key.
function parseAnswer(body, nowMs = Date.now()) {
  const b = isObj(body) ? body : {};
  const limits = [];
  for (const kind of ["five_hour", "seven_day"]) { const w = win(b[kind]); if (w && !(Date.parse(w.resetsAt ?? "") <= nowMs)) limits.push({ kind, ...w }); }
  const models = [], seen = new Set();
  const add = (key, w) => { const name = modelName(key); if (w && !seen.has(name)) { seen.add(name); models.push({ name, ...w }); } };
  for (const [k, v] of Object.entries(b)) {
    const m = /^seven_day_(.+)$/.exec(k);
    if (!m || NOT_MODEL.has(m[1])) continue;
    const w = win(v);
    if (w) add(m[1], w);
    else if (isObj(v)) for (const [mk, mv] of Object.entries(v)) if (!NOT_MODEL.has(mk)) add(mk, win(mv));
  }
  const e = isObj(b.extra_usage) ? b.extra_usage : null;
  const cents = (n) => (Number.isFinite(n) ? Math.round(n) / 100 : null);
  const extra = e ? { enabled: e.is_enabled === true, usedUsd: cents(e.used_credits), limitUsd: cents(e.monthly_limit), percentUsed: pct(e.utilization), currency: typeof e.currency === "string" ? e.currency : "USD" } : null;
  return { limits, detail: { models, extra, shape: shapeOf(b) } };
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  const body = `${JSON.stringify(obj, null, 2)}\n`;
  try { fs.writeFileSync(tmp, body); fs.renameSync(tmp, file); } catch { try { fs.rmSync(tmp, { force: true }); } catch {} fs.writeFileSync(file, body); }
}

// Merges one fetch result (or an error code) into the account's usage-limits.json.
function store(env, home, result, nowMs = Date.now()) {
  const file = limitsFile(env, home);
  const prev = readJson(file) ?? {};
  const out = { ...prev };
  if (result.limits?.length) { out.limits = result.limits; out.updatedAt = new Date(nowMs).toISOString(); }
  out.detail = { ...(result.error ? prev.detail ?? {} : {}), ...result.detail, fetchedAt: new Date(nowMs).toISOString(), error: result.error ?? undefined };
  writeJson(file, out);
  return out;
}

async function fetchOnce(env = process.env, home = os.homedir(), deps = {}) {
  const login = (deps.readLogin ?? readLogin)(env, home);
  let email = null;
  for (const f of accountFiles(env, home)) { try { email = JSON.parse(fs.readFileSync(f, "utf8"))?.oauthAccount?.emailAddress ?? null; } catch {} if (email) break; }
  const base = { plan: planName(login), account: typeof email === "string" ? email : null };
  if (!login) return store(env, home, { error: "login", detail: base });
  let res;
  try {
    res = await (deps.fetch ?? fetch)(URL, { headers: { Authorization: `Bearer ${login.accessToken}`, "anthropic-beta": "oauth-2025-04-20", "Content-Type": "application/json", "User-Agent": "herdr-usage-status" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch { return store(env, home, { error: "network", detail: base }); }
  if (res.status === 401 || res.status === 403) return store(env, home, { error: "token", detail: base });
  if (!res.ok) return store(env, home, { error: `http ${res.status}`, detail: base });
  let body = null;
  try { body = await res.json(); } catch {}
  const a = parseAnswer(body);
  return store(env, home, { limits: a.limits, detail: { ...base, ...a.detail } });
}

// Called by usage-writer.cjs on each status line update: starts one detached fetch when the detail is on and the last one is older than EVERY_MS.
// A lock file (its mtime) keeps parallel sessions from starting several fetches.
function kick(prev, env = {}, nowMs = Date.now(), start = spawn) {
  const home = env.home || os.homedir();
  if (!enabled(home)) return false;
  const last = Date.parse(prev?.detail?.fetchedAt ?? "");
  if (Number.isFinite(last) && nowMs - last < EVERY_MS) return false;
  const lock = `${limitsFile(env, home)}.detail-lock`;
  try { if (nowMs - fs.statSync(lock).mtimeMs < EVERY_MS) return false; } catch {}
  try { fs.writeFileSync(lock, ""); } catch { return false; }
  const child = start(process.execPath, [__filename, "--fetch"], { detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, ...(env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR } : {}) } });
  try { child.unref(); } catch {}
  return true;
}

module.exports = { envForDir, URL, EVERY_MS, flagFile, enabled, setEnabled, keychainServices, readLogin, planName, parseAnswer, store, fetchOnce, kick };

// `--fetch --dir <account folder>`: the desk's panel refreshes an account no session runs on (nothing else would kick it). Only ~/.claude or
// ~/.claude-accounts/<id> is accepted, passed byte-identical because Claude Code names the Keychain item after the exact string.
function envForDir(dir, env = process.env, home = os.homedir()) {
  if (typeof dir !== "string" || !dir) return env;
  const { CLAUDE_CONFIG_DIR: _drop, ...rest } = env;
  if (isDefaultDir(dir, home)) return rest;
  const root = path.join(home, ".claude-accounts") + path.sep;
  return dir.startsWith(root) && /^[a-z0-9][a-z0-9-]{0,18}$/.test(dir.slice(root.length)) ? { ...rest, CLAUDE_CONFIG_DIR: dir } : null;
}

if (require.main === module) {
  const a = process.argv[2];
  const di = process.argv.indexOf("--dir");
  (async () => {
    if (a === "--disable") { setEnabled(false); process.stdout.write('{"enabled":false}\n'); return; }
    if (a === "--enable") setEnabled(true);
    const env = envForDir(di > 0 ? process.argv[di + 1] : null);
    if (!env) { process.stdout.write('{"error":"dir"}\n'); return; }
    if (a === "--fetch" && !enabled()) { process.stdout.write('{"enabled":false}\n'); return; }
    const out = await fetchOnce(env);
    process.stdout.write(`${JSON.stringify({ enabled: enabled(), error: out.detail?.error ?? null })}\n`);
  })().catch(() => {});
}
