#!/usr/bin/env node
// agent-account: login and accounts of the agent CLIs other than Claude (Claude has claude-account.cjs), one spec entry per CLI in SPECS.
//   codex  = several accounts: one CODEX_HOME per account (~/.codex-accounts/<id>), store ~/.herdr-inbox/codex-accounts.json (ids, labels, dirs,
//            folder/repo rules; the same shape as claude-accounts.json), login in a background hc terminal, `codex login status`, `codex logout`.
//   antigravity = one sign-in per machine (agy keeps it in the OS keyring and has no config-folder variable): `agy login --status` (exit code),
//            login in a background hc terminal (`agy login`, `--no-browser` for a pasted code), `agy logout`; another account = logout, then login.
// The default account is the variable UNSET. No token is ever read, copied or printed: auth.json is only checked for existence, the keyring never touched.
// Mods cannot require this file; they call it as a CLI: `node agent-account.cjs <kind> <command> ...` prints one JSON line.
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const CA = (() => {
  for (const p of ["./claude-account.cjs", "../claude-account/claude-account.cjs"]) {
    try { return require(p); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
  }
  throw new Error("claude-account.cjs not found");
})();

const { normDir, validLabel, cleanRules, makeLink, parseLoginUrl, hcJson, writeAtomic, ruleKey, targetOf, linkTarget, samePath, inside, findAccount, ID_RE, WIN_NOTE, DEFAULT_LABEL, RUNNING, STATUS_TTL, LOGIN_TIMEOUT } = CA;

// The line every Codex account folder's config.toml carries, so each account keeps its login in its own <CODEX_HOME>/auth.json (never one shared keyring entry).
const FILE_STORE = 'cli_auth_credentials_store = "file"';

const SPECS = {
  codex: {
    id: "codex", label: "Codex", bin: "codex", env: "CODEX_HOME", multi: true,
    root: ".codex-accounts", store: "codex-accounts.json", cache: "codex-accounts-cache.json", login: "codex-login.json",
    defaultDir: (ctx) => path.join(homeDir(ctx), ".codex"),
    // Linked from ~/.codex. Never shared: auth.json (the login), sessions, history.jsonl, log, caches.
    shared: ["AGENTS.md", "hooks.json", "skills", "agents", "prompts"],
    loginArgs: (o) => (o.device ? ["login", "--device-auth"] : ["login"]),
    statusArgs: ["login", "status"],
    logoutArgs: ["logout"],
    reduceStatus: reduceCodexStatus,
  },
  antigravity: {
    id: "antigravity", label: "Antigravity", bin: "agy", env: null, multi: false, switchable: true,
    cache: "antigravity-accounts-cache.json", login: "antigravity-login.json",
    loginArgs: (o) => (o.device ? ["login", "--no-browser"] : ["login"]),
    statusArgs: ["login", "--status"],
    logoutArgs: ["logout"],
    reduceStatus: reduceAgyStatus,
    note: "Antigravity CLI는 Google 로그인을 이 컴퓨터에 하나만 둡니다(OS 키체인). 다른 계정으로 바꾸면 이미 열린 Antigravity 세션도 다음 요청부터 그 계정을 씁니다.",
  },
};
const KIND_IDS = Object.keys(SPECS);
const specOf = (id) => (Object.prototype.hasOwnProperty.call(SPECS, String(id ?? "")) ? SPECS[id] : null);

function makeCtx(over = {}) { return CA.makeCtx(over); }
function homeDir(ctx) { return ctx.home || ctx.env.HOME || ctx.env.USERPROFILE || require("os").homedir(); }
function inboxDir(ctx) { return ctx.env.HERDR_INBOX_DIR || path.join(homeDir(ctx), ".herdr-inbox"); }
function rootDir(ctx, s) { return path.join(homeDir(ctx), s.root); }
function dirFor(ctx, s, id) { return normDir(path.join(rootDir(ctx, s), id)); }
function storeFile(ctx, s) { return path.join(inboxDir(ctx), s.store); }
const noMulti = (s) => ({ ok: false, message: `${s.label}는 계정을 여러 개 두지 않습니다.` });

// ---- store (accounts, selected, rules) ----
function cleanAccounts(ctx, s, list) {
  const seen = new Set(), out = [];
  for (const a of Array.isArray(list) ? list : []) {
    if (!a || typeof a.id !== "string" || !ID_RE.test(a.id) || seen.has(a.id)) continue;
    const l = validLabel(a.label);
    if (!l.ok || typeof a.dir !== "string" || a.dir !== dirFor(ctx, s, a.id)) continue;
    seen.add(a.id);
    out.push({ id: a.id, label: l.label, dir: a.dir });
  }
  return out;
}
function readStore(ctx, s) {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(storeFile(ctx, s), "utf8")); } catch { /* none or broken: empty store */ }
  const accounts = cleanAccounts(ctx, s, raw?.accounts);
  const selected = typeof raw?.selected === "string" && accounts.some((a) => a.id === raw.selected) ? raw.selected : null;
  return { accounts, selected, rules: cleanRules(ctx, raw?.rules) };
}
function writeStore(ctx, s, store) {
  const out = { accounts: cleanAccounts(ctx, s, store.accounts), selected: store.selected ?? null };
  const rules = cleanRules(ctx, store.rules);
  if (rules.length) out.rules = rules;
  writeAtomic(storeFile(ctx, s), out);
}
function newId(ctx, s, label, store) {
  const base = String(label).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 12) || "acct";
  for (let n = 0; n < 50; n++) {
    const id = `${base}-${crypto.randomBytes(3).toString("hex")}`;
    if (!findAccount(store, id) && !fs.existsSync(dirFor(ctx, s, id))) return id;
  }
  throw new Error("계정 폴더 이름을 정하지 못했습니다.");
}

// ---- account folder: shared links, its own config.toml ----
const TABLE_HEADER = /^\s*\[\[?[^\[\]]+\]\]?\s*(#.*)?$/;
// config.toml text with the top-level cli_auth_credentials_store set to "file" (an existing top-level value is replaced; keys inside tables are left).
function withFileStore(text) {
  const lines = String(text ?? "").split("\n");
  let end = lines.findIndex((l) => TABLE_HEADER.test(l)); // a `[` row inside a multi-line top-level array is not a table
  if (end < 0) end = lines.length;
  for (let i = 0; i < end; i++) {
    if (/^\s*cli_auth_credentials_store\s*=/.test(lines[i])) { lines[i] = FILE_STORE; return lines.join("\n"); }
  }
  return `${FILE_STORE}\n${String(text ?? "")}`;
}
// The account folder's config.toml is generated: ~/.codex/config.toml with the file store line, rewritten on every call so MCP, trust and model
// changes reach the accounts (never a link: the file store line must not reach the default folder). Returns "copied" | "created" | "kept" | "failed".
function ensureConfig(ctx, s, dir) {
  const file = path.join(dir, "config.toml");
  try {
    let src = "", had = false;
    try { src = fs.readFileSync(path.join(s.defaultDir(ctx), "config.toml"), "utf8"); had = true; } catch { /* no default config */ }
    const next = withFileStore(src);
    let l = null;
    try { l = fs.lstatSync(file); } catch { /* none */ }
    if (l && l.isSymbolicLink()) { fs.unlinkSync(file); l = null; }
    if (l && fs.readFileSync(file, "utf8") === next) return "kept";
    fs.writeFileSync(file, next, { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch { /* Windows has no mode bits */ }
    return had ? "copied" : "created";
  } catch { return "failed"; }
}
function seed(ctx, s, dir) {
  const src = s.defaultDir(ctx);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* Windows has no mode bits */ }
  const report = { linked: [], junctions: [], copied: [], skipped: [], failed: [], config: ensureConfig(ctx, s, dir) };
  for (const name of s.shared) {
    const from = path.join(src, name), to = path.join(dir, name);
    let st;
    try { st = fs.statSync(from); } catch { report.skipped.push(name); continue; }
    try { fs.lstatSync(to); report.skipped.push(name); continue; } catch { /* free */ }
    report[makeLink(ctx, from, to, st.isDirectory())].push(name);
  }
  return report;
}
// The same link upkeep as claude-account syncAccount: missing links made, real files and foreign links left (diverged), broken links into the default folder fixed.
function syncAccount(ctx, s, a) {
  const src = s.defaultDir(ctx);
  const rep = { id: a.id, linked: [], diverged: [], missing: [], failed: [], config: "failed" };
  try { fs.mkdirSync(a.dir, { recursive: true, mode: 0o700 }); } catch { rep.failed.push(...s.shared); return rep; }
  rep.config = ensureConfig(ctx, s, a.dir);
  for (const name of s.shared) {
    const from = path.join(src, name), to = path.join(a.dir, name);
    let srcStat = null;
    try { srcStat = fs.statSync(from); } catch { /* the default folder has no such item */ }
    let l = null;
    try { l = fs.lstatSync(to); } catch { /* free */ }
    if (!l) {
      if (!srcStat) { rep.missing.push(name); continue; }
      (makeLink(ctx, from, to, srcStat.isDirectory()) === "failed" ? rep.failed : rep.linked).push(name);
      continue;
    }
    if (!l.isSymbolicLink()) { rep.diverged.push(name); continue; }
    let target;
    try { target = linkTarget(to); } catch { rep.diverged.push(name); continue; }
    let alive = true;
    try { fs.statSync(to); } catch { alive = false; }
    if (alive) { (samePath(ctx, target, from) ? rep.linked : rep.diverged).push(name); continue; }
    if (!inside(ctx, target, src)) { rep.diverged.push(name); continue; }
    if (!srcStat) { rep.missing.push(name); continue; }
    try { fs.unlinkSync(to); } catch { rep.failed.push(name); continue; }
    (makeLink(ctx, from, to, srcStat.isDirectory()) === "failed" ? rep.failed : rep.linked).push(name);
  }
  return rep;
}
function sync(ctx, s) {
  if (!s.multi) return { ok: true, accounts: [] };
  return { ok: true, accounts: readStore(ctx, s).accounts.map((a) => syncAccount(ctx, s, a)) };
}

// ---- env / argv ----
function cliEnv(ctx, s, dir) {
  const env = { ...ctx.env };
  if (!s.env) return env;
  delete env[s.env];
  if (dir) env[s.env] = normDir(dir);
  return env;
}
function envArgs(s, dir) { return dir && s.env ? [`${s.env}=${normDir(dir)}`] : []; }
// The login command the background terminal runs (hc run has no --env, so `env` carries PATH and the account folder).
// --switch signs the current account out in the same terminal, so a terminal that never opens leaves the sign-in as it was.
function loginArgv(ctx, s, dir, o = {}) {
  const head = ["env", `PATH=${ctx.env.PATH || ""}`, ...envArgs(s, dir)];
  if (o.switch) return [...head, "sh", "-c", `${[s.bin, ...s.logoutArgs].map(shq).join(" ")} && exec ${[s.bin, ...s.loginArgs(o)].map(shq).join(" ")}`];
  return [...head, s.bin, ...s.loginArgs(o)];
}
const shq = (a) => `'${String(a).replace(/'/g, `'\\''`)}'`;

// ---- login status ----
// `codex login status`: exit 0 = logged in (the output format is not documented); the text only picks the method name, the rest (a masked key) is dropped.
// Who a CODEX_HOME is signed in as (ChatGPT account id + user id from the id token's claims, never verified, no token returned); "" when unknown.
// The same reading as codexIdentity in usage-status/agent-usage.cjs (a test keeps them alike).
function codexIdentity(dir) {
  let a = null;
  try { a = JSON.parse(fs.readFileSync(path.join(dir, "auth.json"), "utf8")); } catch { return ""; }
  const tk = a && typeof a.tokens === "object" && a.tokens ? a.tokens : null;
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
function reduceCodexStatus(r) {
  if (!r || r.status === -1 || r.status === null || r.status === undefined) return null;
  if (r.status !== 0) return { loggedIn: false, authMethod: null };
  const t = `${r.stdout || ""}\n${r.stderr || ""}`;
  const m = /chatgpt/i.test(t) ? "chatgpt" : /api[\s_-]*key/i.test(t) ? "api-key" : null;
  return { loggedIn: true, authMethod: m };
}
// `agy login --status`: exit 0 = signed in, 1 = not (documented). The method comes from the variables agy reads, never from its output.
function reduceAgyStatus(r, env = {}) {
  if (!r || r.status === -1 || r.status === null || r.status === undefined) return null;
  if (r.status !== 0) return { loggedIn: false, authMethod: null };
  const m = typeof env.GEMINI_API_KEY === "string" && env.GEMINI_API_KEY.trim() ? "api-key" : env.AGY_ADC_AUTH === "true" ? "adc" : "google";
  return { loggedIn: true, authMethod: m };
}
function readCache(ctx, s) { try { return JSON.parse(fs.readFileSync(path.join(inboxDir(ctx), s.cache), "utf8")) || {}; } catch { return {}; } }
function writeCache(ctx, s, c) { try { writeAtomic(path.join(inboxDir(ctx), s.cache), c); } catch { /* a cache */ } }
function cachedStatus(ctx, s, key) {
  if (!s.cache) return null;
  const e = readCache(ctx, s)[key];
  return e && typeof e.at === "number" ? { loggedIn: e.loggedIn === true, authMethod: e.authMethod ?? null, at: e.at, fresh: ctx.now - e.at < STATUS_TTL } : null;
}
function dropCache(ctx, s, key) { if (!s.cache) return; const c = readCache(ctx, s); if (key in c) { delete c[key]; writeCache(ctx, s, c); } }
function refreshStatus(ctx, s, key, dir) {
  const env = cliEnv(ctx, s, dir);
  const st = s.reduceStatus(ctx.run(s.bin, s.statusArgs, { env, timeout: 20000 }), env);
  if (!st) return { loggedIn: null, authMethod: null, error: `${s.bin} ${s.statusArgs.join(" ")} 를 실행하지 못했습니다.` };
  const c = readCache(ctx, s);
  c[key] = { ...st, at: ctx.now };
  writeCache(ctx, s, c);
  return { ...st, at: ctx.now, fresh: true };
}

// ---- commands ----
function list(ctx, s) {
  if (!s.multi) {
    return { ok: true, kind: s.id, multi: false, switchable: Boolean(s.switchable), note: s.note ?? null, logoutHint: s.logoutHint ?? null, selected: null, rules: [],
      accounts: [{ id: null, label: DEFAULT_LABEL, folder: null, status: cachedStatus(ctx, s, "default"), selected: true }] };
  }
  const store = readStore(ctx, s);
  const row = (id, label, dir) => ({ id, label, folder: dir ? path.basename(dir) : null, status: cachedStatus(ctx, s, id || "default"), selected: (store.selected ?? null) === id });
  const rows = [row(null, DEFAULT_LABEL, null), ...store.accounts.map((a) => row(a.id, a.label, a.dir))];
  if (s.id === "codex") {
    const first = new Map();
    [s.defaultDir(ctx), ...store.accounts.map((a) => a.dir)].forEach((dir, i) => {
      const who = codexIdentity(dir);
      if (!who) return;
      if (first.has(who)) rows[i].sameAs = first.get(who); else first.set(who, rows[i].label);
    });
  }
  return { ok: true, kind: s.id, multi: true, selected: store.selected, accounts: rows, rules: store.rules };
}
function status(ctx, s, id, force) {
  if (!s.multi) {
    const c = cachedStatus(ctx, s, "default");
    return c && c.fresh && !force ? { ok: true, ...c } : { ok: true, ...refreshStatus(ctx, s, "default", null) };
  }
  const store = readStore(ctx, s);
  const a = id ? findAccount(store, id) : null;
  if (id && !a) return { ok: false, message: "목록에 없는 계정입니다." };
  const key = id || "default";
  const c = cachedStatus(ctx, s, key);
  if (c && c.fresh && !force) return { ok: true, ...c };
  return { ok: true, ...refreshStatus(ctx, s, key, a ? a.dir : null) };
}
function add(ctx, s, label) {
  if (!s.multi) return noMulti(s);
  if (ctx.platform === "win32") return { ok: false, message: WIN_NOTE };
  const l = validLabel(label);
  if (!l.ok) return { ok: false, message: l.message };
  const store = readStore(ctx, s);
  if (l.label === "기본" || l.label === DEFAULT_LABEL || store.accounts.some((a) => a.label.toLowerCase() === l.label.toLowerCase())) return { ok: false, message: "같은 이름의 계정이 이미 있습니다." };
  const id = newId(ctx, s, l.label, store);
  const dir = dirFor(ctx, s, id);
  const report = seed(ctx, s, dir);
  store.accounts.push({ id, label: l.label, dir });
  writeStore(ctx, s, store);
  return { ok: true, id, label: l.label, seed: report };
}
function select(ctx, s, id) {
  if (!s.multi) return noMulti(s);
  if (id && ctx.platform === "win32") return { ok: false, message: WIN_NOTE };
  const store = readStore(ctx, s);
  if (id && !findAccount(store, id)) return { ok: false, message: "목록에 없는 계정입니다." };
  store.selected = id || null;
  writeStore(ctx, s, store);
  const c = id ? cachedStatus(ctx, s, id) : null;
  return c && c.loggedIn === false ? { ok: true, selected: store.selected, warning: "아직 로그인되지 않은 계정입니다. 새 세션이 로그인 화면에서 멈출 수 있습니다." } : { ok: true, selected: store.selected };
}
function remove(ctx, s, id) {
  if (!s.multi) return noMulti(s);
  const store = readStore(ctx, s);
  const a = findAccount(store, id);
  if (!a) return { ok: false, message: "목록에 없는 계정입니다." };
  const lg = loginStatus(ctx, s);
  if (lg.id === id && RUNNING.has(lg.state)) return { ok: false, message: "이 계정의 로그인이 진행 중입니다. 먼저 그만두세요." };
  store.accounts = store.accounts.filter((x) => x.id !== id);
  if (store.selected === id) store.selected = null;
  store.rules = store.rules.filter((r) => r.account !== id);
  writeStore(ctx, s, store);
  dropCache(ctx, s, id);
  return { ok: true, keptFolder: a.dir };
}
function logout(ctx, s, id) {
  if (!s.logoutArgs) return { ok: false, message: s.logoutHint };
  const a = s.multi ? findAccount(readStore(ctx, s), id) : null;
  if (s.multi && !a) return { ok: false, message: "목록에 없는 계정입니다." };
  const r = ctx.run(s.bin, s.logoutArgs, { env: cliEnv(ctx, s, a ? a.dir : null), timeout: 30000 });
  dropCache(ctx, s, s.multi ? id : "default");
  return r.status === 0 ? { ok: true } : { ok: false, message: "로그아웃하지 못했습니다." };
}
function resolve(ctx, s, cwd) {
  if (!s.multi) return { ok: true, matched: false, source: "selected", rule: null, id: null, dir: null, label: DEFAULT_LABEL };
  return CA.resolveWith(ctx, (c) => readStore(c, s), cwd);
}
function ruleAdd(ctx, s, t, account) {
  if (!s.multi) return noMulti(s);
  const g = targetOf(t);
  if (!g.rule) return { ok: false, message: g.message };
  if (account !== "default" && !(typeof account === "string" && ID_RE.test(account))) return { ok: false, message: "계정을 고르세요." };
  const store = readStore(ctx, s);
  if (account !== "default" && !findAccount(store, account)) return { ok: false, message: "목록에 없는 계정입니다." };
  const rule = { ...g.rule, account };
  const k = ruleKey(ctx, rule);
  const i = store.rules.findIndex((r) => ruleKey(ctx, r) === k);
  if (i >= 0) store.rules[i] = rule; else store.rules.push(rule);
  writeStore(ctx, s, store);
  return { ok: true, rules: readStore(ctx, s).rules };
}
function ruleRemove(ctx, s, t) {
  if (!s.multi) return noMulti(s);
  const g = targetOf(t);
  if (!g.rule) return { ok: false, message: g.message };
  const store = readStore(ctx, s);
  const k = ruleKey(ctx, g.rule);
  const n = store.rules.length;
  store.rules = store.rules.filter((r) => ruleKey(ctx, r) !== k);
  if (store.rules.length === n) return { ok: false, message: "그 규칙이 없습니다." };
  writeStore(ctx, s, store);
  return { ok: true, rules: store.rules };
}

// ---- login (a background hc terminal) ----
function loginFile(ctx, s) { return path.join(inboxDir(ctx), s.login); }
function readLogin(ctx, s) { try { return JSON.parse(fs.readFileSync(loginFile(ctx, s), "utf8")); } catch { return null; } }
function writeLogin(ctx, s, st) { writeAtomic(loginFile(ctx, s), st); }
// The last rows of the login screen (escape codes and blank rows dropped), for a device code the URL alone does not carry.
function screenTail(text, n = 8) {
  return String(text || "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split("\n").map((l) => l.replace(/\s+$/, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")).filter(Boolean).slice(-n).join("\n").slice(0, 1200);
}
function loginStart(ctx, s, id, o = {}) {
  if (ctx.platform === "win32") return { ok: false, message: WIN_NOTE };
  let a = null;
  if (s.multi) {
    a = findAccount(readStore(ctx, s), id);
    if (!a) return { ok: false, message: "목록에 없는 계정입니다." };
  }
  const cur = loginStatus(ctx, s);
  if (RUNNING.has(cur.state)) return { ok: false, message: "이미 로그인이 진행 중입니다.", login: cur };
  if (o.switch) {
    // Another account on a one-sign-in CLI: the login terminal signs the current one out first (loginArgv), or `agy login` may keep it.
    if (s.multi || !s.switchable) return { ok: false, message: `${s.label}는 이 방법으로 계정을 바꾸지 않습니다.` };
    dropCache(ctx, s, "default");
  }
  const cwd = a ? a.dir : homeDir(ctx);
  if (a) seed(ctx, s, a.dir);
  const r = ctx.hc(["run", "--bg", "--json", "--no-parent", "--cwd", cwd, "--label", `${s.id}-login=${a ? a.id : "default"}`, "--", ...loginArgv(ctx, s, a ? a.dir : null, o)]);
  let addr = null;
  try { addr = JSON.parse(r.stdout)?.address ?? null; } catch { /* below */ }
  if (r.status !== 0 || !addr) return { ok: false, message: "로그인 터미널을 열지 못했습니다. Herdr 가 켜져 있는지 보세요." };
  writeLogin(ctx, s, { kind: s.id, id: a ? a.id : null, label: a ? a.label : s.label, terminal: addr, state: "starting", url: null, screen: null, device: Boolean(o.device), startedAt: ctx.now, message: null });
  return { ok: true, login: readLogin(ctx, s) };
}
function endLogin(ctx, s, st, state, message, terminal, kill = false) {
  const next = { ...st, state, message, url: null, screen: null };
  writeLogin(ctx, s, next);
  if (terminal && ctx.hc) { if (kill) ctx.hc(["kill", terminal]); ctx.hc(["rm", terminal]); }
  return next;
}
function loginStatus(ctx, s) {
  const st = readLogin(ctx, s);
  if (!st) return { state: "none" };
  if (!RUNNING.has(st.state)) return st;
  const info = hcJson(ctx, ["get", st.terminal, "--json"]);
  if (!info) return endLogin(ctx, s, st, "failed", "로그인 터미널을 찾지 못했습니다. 다시 시도하세요.", null);
  if (info.state === "live") {
    if (ctx.now - st.startedAt > LOGIN_TIMEOUT) return endLogin(ctx, s, st, "failed", "15분 안에 로그인이 끝나지 않아 멈췄습니다.", st.terminal, true);
    const scr = hcJson(ctx, ["read", st.terminal, "--json", "--lines", "20"]);
    const url = parseLoginUrl(scr?.text);
    const screen = scr ? screenTail(scr.text) : st.screen;
    if (url && (url !== st.url || st.state !== "waiting" || screen !== st.screen)) { const next = { ...st, state: "waiting", url, screen }; writeLogin(ctx, s, next); return next; }
    return st;
  }
  if (info.exit_code === 0) {
    const a = s.multi ? findAccount(readStore(ctx, s), st.id) : null;
    const r = refreshStatus(ctx, s, s.multi ? st.id : "default", a ? a.dir : null);
    // No duplicate check: auth.json has no documented per-person id (its account id can be a shared ChatGPT workspace).
    return r.loggedIn === true ? endLogin(ctx, s, st, "done", null, st.terminal) : endLogin(ctx, s, st, "failed", "로그인 명령은 끝났지만 로그인된 계정을 확인하지 못했습니다.", st.terminal);
  }
  return endLogin(ctx, s, st, "failed", "로그인에 실패했습니다.", st.terminal);
}
function loginCancel(ctx, s) {
  const st = loginStatus(ctx, s);
  if (!RUNNING.has(st.state)) return { ok: false, message: "진행 중인 로그인이 없습니다." };
  endLogin(ctx, s, st, "cancelled", "로그인을 그만뒀습니다.", st.terminal, true);
  return { ok: true };
}

// What a desk may know of the specs (plain data).
function publicSpecs() { return KIND_IDS.map((id) => { const s = SPECS[id]; return { id, label: s.label, env: s.env, multi: s.multi, switchable: Boolean(s.switchable), note: s.note ?? null, logoutHint: s.logoutHint ?? null }; }); }

// ---- CLI ----
function flag(args, name) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; }
const USAGE = `usage: agent-account kinds | <${KIND_IDS.join("|")}> list|status [--id <id>] [--refresh]|add --label <l>|select [--id <id>]|remove --id <id>|logout --id <id>|login start [--id <id>] [--device] [--switch]|login status|login cancel|resolve --cwd <path>|sync|rule add|remove (--path <p> | --repo <o[/r]>) [--account <id|default>]\n`;
function main(argv, over = {}) {
  const ctx = makeCtx({ hc: (a, o) => makeCtx().run("hc", a, o), ...over });
  const out = (o) => { process.stdout.write(JSON.stringify(o) + "\n"); return o.ok === false ? 1 : 0; };
  if (argv[0] === "kinds") return out({ ok: true, kinds: publicSpecs() });
  const s = specOf(argv[0]);
  const [cmd, ...rest] = argv.slice(1);
  const id = flag(rest, "--id");
  if (s) {
    switch (cmd) {
      case "list": return out(list(ctx, s));
      case "status": return out(status(ctx, s, id, rest.includes("--refresh")));
      case "add": return out(add(ctx, s, flag(rest, "--label")));
      case "select": return out(select(ctx, s, id));
      case "remove": return out(remove(ctx, s, id));
      case "logout": return out(logout(ctx, s, id));
      case "login": {
        const [sub, ...a] = rest;
        if (sub === "start") return out(loginStart(ctx, s, flag(a, "--id"), { device: a.includes("--device"), switch: a.includes("--switch") }));
        if (sub === "status") return out(loginStatus(ctx, s));
        if (sub === "cancel") return out(loginCancel(ctx, s));
        break;
      }
      case "resolve": process.stdout.write(JSON.stringify(resolve(ctx, s, flag(rest, "--cwd"))) + "\n"); return 0;
      case "sync": return out(sync(ctx, s));
      case "rule": {
        const [sub, ...a] = rest;
        const target = { path: flag(a, "--path"), repo: flag(a, "--repo") };
        if (sub === "add") return out(ruleAdd(ctx, s, target, flag(a, "--account")));
        if (sub === "remove") return out(ruleRemove(ctx, s, target));
        break;
      }
      default: break;
    }
  }
  process.stderr.write(USAGE);
  return 2;
}

module.exports = {
  codexIdentity,
  SPECS, KIND_IDS, FILE_STORE, specOf, makeCtx, dirFor, readStore, writeStore, withFileStore, ensureConfig, seed, syncAccount, sync, cliEnv, envArgs, loginArgv,
  reduceCodexStatus, reduceAgyStatus, cachedStatus, list, status, add, select, remove, logout, resolve, ruleAdd, ruleRemove, screenTail, loginStart, loginStatus, loginCancel,
  publicSpecs, main,
};
if (require.main === module) process.exitCode = main(process.argv.slice(2));
