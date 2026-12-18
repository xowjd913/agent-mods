#!/usr/bin/env node
// Usage cards for the agent CLIs other than Claude, for the inbox usage panel. Prints one JSON line {cards: [...]}; reads no token and keeps none.
//   codex       = every account (the default ~/.codex and each ~/.codex-accounts/<id> of ~/.herdr-inbox/codex-accounts.json): the last `rate_limits` Codex
//                 itself wrote into a session file (<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl, event_msg token_count). Local files only, so the numbers
//                 are as of that account's last Codex reply. Login state from agent-account's cache (codex-accounts-cache.json).
//   antigravity = one sign-in per machine: `agy usage --json` (agy >= 1.5.22), only with --agy (the panel passes it when the detail is on) and at most
//                 every AGY_EVERY_MS (cache antigravity-usage.json). The JSON shape is not documented: rows are picked by field names (shape kept for checking).
// Usage: node agent-usage.cjs [--agy] [--force]
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ID_RE = /^[a-z0-9][a-z0-9-]{0,18}$/;
const DEFAULT_LABEL = "기본 계정";
const ACCTS_MAX = 8, FILES_MAX = 6, DAYS_MAX = 14, TAIL_BYTES = 512 * 1024;
const AGY_EVERY_MS = 5 * 60 * 1000, AGY_TIMEOUT_MS = 20000;

const inboxDir = (env, home) => env.HERDR_INBOX_DIR || path.join(home, ".herdr-inbox");
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const num = (...vs) => vs.find((v) => typeof v === "number" && Number.isFinite(v));
const str = (v) => (typeof v === "string" && v.trim() ? v.trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 60) : "");

// The Codex accounts: the default first, then each store entry whose dir is exactly <home>/.codex-accounts/<id> (as agent-account.cjs checks).
function codexAccounts(env, home) {
  const s = readJson(path.join(inboxDir(env, home), "codex-accounts.json"));
  const out = [{ id: null, label: DEFAULT_LABEL, dir: path.join(home, ".codex") }];
  const seen = new Set();
  for (const a of Array.isArray(s?.accounts) ? s.accounts : []) {
    if (out.length > ACCTS_MAX) break;
    if (!a || typeof a.id !== "string" || !ID_RE.test(a.id) || seen.has(a.id) || a.dir !== path.join(home, ".codex-accounts", a.id)) continue;
    const label = str(a.label);
    if (!label) continue;
    seen.add(a.id);
    out.push({ id: a.id, label, dir: a.dir });
  }
  const selected = typeof s?.selected === "string" && seen.has(s.selected) ? s.selected : null;
  return out.map((a) => ({ ...a, selected: a.id === selected }));
}
// Who a CODEX_HOME is signed in as, from its auth.json: the ChatGPT account id and the user id in the id token's claims (read, never verified; no token
// leaves this function). "" for an API key login or anything unreadable, so such folders are never merged.
function codexIdentity(dir) {
  const a = readJson(path.join(dir, "auth.json")), tk = isObj(a?.tokens) ? a.tokens : null;
  if (!tk) return "";
  let user = "";
  try {
    const part = String(tk.id_token ?? "").split(".")[1];
    const c = part ? JSON.parse(Buffer.from(part, "base64url").toString("utf8")) : null;
    user = String(c?.["https://api.openai.com/auth"]?.chatgpt_user_id ?? c?.sub ?? "");
  } catch {}
  const acct = typeof tk.account_id === "string" ? tk.account_id : "";
  return acct && user ? `${acct}|${user}` : "";
}
// {"default"|id: true|false} from an agent-account status cache.
function logins(file) {
  const c = readJson(file), out = {};
  if (isObj(c)) for (const [k, v] of Object.entries(c)) if (v && typeof v.loggedIn === "boolean") out[k] = v.loggedIn;
  return out;
}

// The newest session files of a CODEX_HOME, newest first (day folders by name, files by mtime).
function sessionFiles(dir, max = FILES_MAX) {
  const root = path.join(dir, "sessions"), out = [];
  const ls = (d, re) => { try { return fs.readdirSync(d).filter((n) => re.test(n)).sort().reverse(); } catch { return []; } };
  let days = 0;
  for (const y of ls(root, /^\d{4}$/)) for (const m of ls(path.join(root, y), /^\d{2}$/)) for (const d of ls(path.join(root, y, m), /^\d{2}$/)) {
    if (out.length >= max || days >= DAYS_MAX) return out;
    days++;
    const dd = path.join(root, y, m, d);
    const files = ls(dd, /^rollout-.*\.jsonl$/).map((n) => { const f = path.join(dd, n); let t = 0; try { t = fs.statSync(f).mtimeMs; } catch {} return { f, t }; }).sort((a, b) => b.t - a.t);
    for (const x of files) { if (out.length >= max) break; out.push(x.f); }
  }
  return out;
}
function tail(file, bytes = TAIL_BYTES) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size, start = Math.max(0, size - bytes), buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString("utf8");
    return start ? text.slice(text.indexOf("\n") + 1) : text;
  } catch { return ""; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}
// The last token_count event with rate_limits in a session file's text -> {at (ms), rl} or null.
function lastRateLimits(text) {
  const lines = String(text ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"rate_limits"')) continue;
    let o;
    try { o = JSON.parse(lines[i]); } catch { continue; }
    const p = o?.payload ?? o?.msg ?? o;
    const rl = p?.rate_limits;
    if (isObj(rl) && (isObj(rl.primary) || isObj(rl.secondary))) return { at: Date.parse(o?.timestamp ?? "") || 0, rl };
  }
  return null;
}
// A window length in minutes -> its name ("세션 (5시간)" for 300, "주간" for 10080).
function windowName(mins, fallback) {
  if (!Number.isFinite(mins) || mins <= 0) return fallback;
  if (mins === 300) return "세션 (5시간)";
  if (mins === 10080) return "주간";
  if (mins % 1440 === 0) return `${mins / 1440}일`;
  if (mins % 60 === 0) return `${mins / 60}시간`;
  return `${mins}분`;
}
// The same window as the status bars write it: "5h", "7d", "" when unknown.
function windowShort(mins) {
  if (!Number.isFinite(mins) || mins <= 0) return "";
  if (mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}m`;
}
// One window -> a row {name, percent, resetsAt (ms, 0 unknown), reset (the window has rolled over since)}. resets_at is unix seconds; older Codex wrote
// resets_in_seconds (from the event's time).
function codexRow(w, fallback, at, now) {
  if (!isObj(w)) return null;
  const p = num(w.used_percent);
  if (p === undefined) return null;
  const sec = num(w.resets_at), rel = num(w.resets_in_seconds);
  const resetsAt = sec !== undefined ? sec * 1000 : rel !== undefined && at ? at + rel * 1000 : 0;
  const reset = Boolean(resetsAt && resetsAt <= now);
  return { name: windowName(num(w.window_minutes), fallback), short: windowShort(num(w.window_minutes)), percent: reset ? 0 : Math.max(0, Math.round(p)), resetsAt: reset ? 0 : resetsAt, ...(reset ? { reset: true } : {}) };
}
const planText = (t) => { const s = str(t); return s ? s[0].toUpperCase() + s.slice(1) : ""; };
function codexCard(a, loggedIn, found, now) {
  const card = { kind: "codex", key: `codex-${a.id ?? "default"}`, title: "Codex", label: a.label, selected: a.selected, dirs: a.dirs ?? [a.dir], loggedIn: loggedIn ?? null, plan: "", rows: [], at: 0, note: "" };
  if (!found) { card.note = loggedIn === false ? "로그인되지 않은 계정입니다." : "이 계정의 Codex 세션 기록에 사용률이 아직 없습니다. Codex가 한 번 응답하면 생깁니다."; return card; }
  const rl = found.rl;
  card.at = found.at;
  card.plan = planText(rl.plan_type);
  card.rows = [codexRow(rl.primary, "주 한도", found.at, now), codexRow(rl.secondary, "보조 한도", found.at, now)].filter(Boolean);
  const c = isObj(rl.credits) ? rl.credits : null;
  if (c && (c.has_credits || c.unlimited)) card.credits = c.unlimited ? "무제한" : num(c.balance) !== undefined ? String(num(c.balance)) : "있음";
  if (!card.rows.length) card.note = "사용률 기록에 창 정보가 없습니다(API 키 로그인일 수 있음).";
  return card;
}
// Folders signed in to the same ChatGPT account share one card: its labels joined, the newest numbers of any of them, selected / logged in if any is.
function codexCards(env, home, now, ident = codexIdentity) {
  const accts = codexAccounts(env, home);
  if (accts.length === 1 && !fs.existsSync(accts[0].dir)) return [];
  const lg = logins(path.join(inboxDir(env, home), "codex-accounts-cache.json"));
  const groups = [], byId = new Map();
  for (const a of accts) {
    const who = ident(a.dir);
    const g = who && byId.get(who);
    if (g) g.push(a); else { const n = [a]; groups.push(n); if (who) byId.set(who, n); }
  }
  return groups.map((g) => {
    let found = null;
    for (const a of g) {
      let f1 = null;
      for (const f of sessionFiles(a.dir)) { f1 = lastRateLimits(tail(f)); if (f1) break; }
      if (f1 && (!found || f1.at > found.at)) found = f1;
    }
    const ls = g.map((a) => lg[a.id ?? "default"]);
    const loggedIn = ls.includes(true) ? true : ls.includes(false) ? false : undefined;
    const one = { ...g[0], label: g.map((a) => a.label).join(" · "), selected: g.some((a) => a.selected), dirs: g.map((a) => a.dir) };
    return codexCard(one, loggedIn, found, now);
  });
}

// ---- Antigravity ----
const pick = (o, keys) => { for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k]; return undefined; };
const pctOf = (v) => (typeof v === "number" && Number.isFinite(v) ? (v <= 1 && v >= 0 ? v * 100 : v) : typeof v === "string" && /^\s*[\d.]+\s*%?\s*$/.test(v) ? parseFloat(v) : undefined);
const AGY_WINDOW = { weekly: "주간", daily: "일간", hourly: "시간당", monthly: "월간" };
// agy 1.6's answer: command.data.groups[{name, buckets[{name, window, remaining_fraction, reset_time}]}] -> one row per bucket ("Gemini Models · 주간").
function agyGroupRows(body) {
  const groups = body?.command?.data?.groups;
  if (!Array.isArray(groups)) return [];
  const out = [];
  for (const g of groups) for (const b of Array.isArray(g?.buckets) ? g.buckets : []) {
    if (out.length >= 12 || !isObj(b)) continue;
    const left = typeof b.remaining_fraction === "number" && Number.isFinite(b.remaining_fraction) ? b.remaining_fraction * 100 : undefined;
    if (left === undefined) continue;
    const win = str(b.window);
    out.push({ name: [str(g.name), AGY_WINDOW[win] ?? (win || str(b.name))].filter(Boolean).join(" · "), short: AGY_WINDOW[win] ?? win, percent: Math.max(0, Math.min(100, Math.round(100 - left))), resetsAt: Date.parse(String(b.reset_time ?? "")) || 0 });
  }
  return out;
}
// Every object in the answer that looks like a quota row (a name and a used/remaining amount), depth-first, at most 12.
function agyRows(body) {
  const out = [];
  const walk = (v, depth, parent) => {
    if (out.length >= 12 || depth > 8) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1, parent); return; }
    if (!isObj(v)) return;
    const name = [pick(v, ["modelGroup", "model_group", "group", "displayName", "display_name", "name", "model", "label"])].map(str)[0];
    const fracLeft = pick(v, ["remainingFraction", "remaining_fraction"]);
    const left = typeof fracLeft === "number" ? fracLeft * 100 : pctOf(pick(v, ["remainingPercent", "remaining_percent", "percentRemaining", "percent_remaining", "percentLeft", "percent_left"]));
    const used = pctOf(pick(v, ["usedPercent", "used_percent", "percentUsed", "percent_used", "utilization"]));
    const limit = str(pick(v, ["limit", "window", "limitType", "limit_type", "period", "type"]));
    if (name || parent) {
      const p = used !== undefined ? used : left !== undefined ? 100 - left : undefined;
      if (p !== undefined) {
        const t = Date.parse(String(pick(v, ["resetTime", "reset_time", "resetsAt", "resets_at", "resetAt", "reset_at"]) ?? "")) || 0;
        out.push({ name: [name || parent, limit].filter(Boolean).join(" · "), percent: Math.max(0, Math.min(100, Math.round(p))), resetsAt: t });
        return;
      }
    }
    for (const [k, x] of Object.entries(v)) if (isObj(x) || Array.isArray(x)) walk(x, depth + 1, name || (isObj(x) ? str(k) : parent));
  };
  walk(body, 0, "");
  return out;
}
function shapeOf(b) {
  if (Array.isArray(b)) return `array(${b.length})${isObj(b[0]) ? `[${Object.keys(b[0]).slice(0, 10).join(",")}]` : ""}`;
  if (!isObj(b)) return typeof b;
  return Object.fromEntries(Object.entries(b).slice(0, 20).map(([k, v]) => [k, v === null ? "null" : Array.isArray(v) || isObj(v) ? shapeOf(v) : typeof v]));
}
// `agy usage --json` -> {rows, error, shape}; never throws.
function agyFetch(env, run = spawnSync) {
  const r = run("agy", ["usage", "--json"], { encoding: "utf8", env, timeout: AGY_TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"] });
  if (!r || r.error || r.status === null) return { rows: [], error: "run" };
  if (r.status !== 0) return { rows: [], error: /api key/i.test(`${r.stderr}${r.stdout}`) ? "api-key" : `exit ${r.status}` };
  let body = null;
  const text = String(r.stdout ?? "").trim();
  try { body = JSON.parse(text); } catch { try { body = JSON.parse(text.slice(text.indexOf("{"))); } catch {} }
  if (body === null) return { rows: [], error: "json" };
  const exact = agyGroupRows(body);
  return { rows: exact.length ? exact : agyRows(body), error: null, shape: shapeOf(body) };
}
const AGY_ERR = { run: "agy를 실행하지 못했습니다.", "api-key": "Gemini API 키로 로그인하면 agy usage를 쓸 수 없습니다(AI Studio에서 확인).", json: "agy usage 출력을 읽지 못했습니다." };
function agyCard(env, home, o = {}, now = Date.now()) {
  const dir = inboxDir(env, home);
  const lg = logins(path.join(dir, "antigravity-accounts-cache.json")).default;
  const cacheFile = path.join(dir, "antigravity-usage.json");
  let c = readJson(cacheFile);
  if (o.fetch && lg !== false && (o.force || !(c && (c.error || c.rows?.length) && now - (c.at || 0) < AGY_EVERY_MS))) {
    c = { ...agyFetch(env, o.run), at: now };
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(cacheFile, `${JSON.stringify(c)}\n`); } catch {}
  }
  if (lg === undefined && !c) return null;
  const card = { kind: "antigravity", key: "antigravity", title: "Antigravity", label: "", selected: false, loggedIn: lg ?? null, plan: "", rows: [], at: c?.at || 0, note: "" };
  if (lg === false) card.note = "로그인되지 않았습니다.";
  else if (!c) card.note = "모델별 한도는 상세 조회를 켜면 agy usage로 읽습니다.";
  else if (c.error) card.note = AGY_ERR[c.error] ?? `agy usage가 실패했습니다(${c.error}).`;
  else if (!Array.isArray(c.rows) || !c.rows.length) card.note = "agy usage 출력에서 한도 행을 찾지 못했습니다.";
  else card.rows = c.rows.slice(0, 12);
  return card;
}

function collect(env = process.env, home = os.homedir(), o = {}, now = Date.now()) {
  return { cards: [...codexCards(env, home, now), agyCard(env, home, o, now)].filter(Boolean) };
}

module.exports = { codexIdentity, agyGroupRows, codexAccounts, sessionFiles, lastRateLimits, windowName, windowShort, codexRow, codexCard, codexCards, agyRows, agyFetch, agyCard, collect, AGY_EVERY_MS };

if (require.main === module) {
  const a = process.argv.slice(2);
  let out;
  try { out = collect(process.env, os.homedir(), { fetch: a.includes("--agy"), force: a.includes("--force") }); } catch (e) { out = { cards: [], error: String(e?.message ?? e).slice(0, 200) }; }
  process.stdout.write(`${JSON.stringify(out)}\n`);
}
