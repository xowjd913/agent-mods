// node --test herdr/test/agent-account.test.cjs
// agent-account CLI: Codex 계정(저장소, 폴더 준비, 로그인 상태 기계, 규칙)과 Antigravity 로그인, 그리고 새 세션이 CLI 종류에 맞는 계정 변수를 받는지.
// 임시 HOME 과 가짜 run/hc 만 쓴다. 진짜 codex·agy·hc·키체인은 건드리지 않는다.
const test = require("node:test");
const assert = require("node:assert/strict");
const CODEX_AUTO = () => process.platform === "win32" ? [] : ["--add-dir", K.hcStateDir(), "--add-dir", K.inboxDirOf(), "-c", "sandbox_workspace_write.network_access=true"];
const CODEX_CMD = () => CODEX_AUTO().map((a) => (/^--?[A-Za-z][A-Za-z0-9-]*$/.test(a) ? ` ${a}` : ` ${sh(a)}`)).join("");
const AGY_SET = () => ["--settings", K.agySessionSettings()];
const sh = (a) => `'${String(a).replace(/'/g, `'\\''`)}'`;
const fs = require("fs");
const os = require("os");
const path = require("path");
const AA = require("../agent-account/agent-account.cjs");
const K = require("../agent-kinds/agent-kinds.cjs");

const WIN = process.platform === "win32";
const opt = { skip: WIN && "계정 추가는 윈도우를 지원하지 않는다" };
const CX = AA.SPECS.codex, GM = AA.SPECS.antigravity;
function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aa-test-"))); }
function mk(over = {}) {
  const home = tmp();
  const ctx = AA.makeCtx({ home, env: { HOME: home, PATH: "/bin:/usr/bin" }, now: 1_000_000, platform: "darwin", run: () => ({ status: 1, stdout: "", stderr: "" }), ...over });
  return { home, ctx };
}
const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
function fakeCodexHome(home) {
  const d = path.join(home, ".codex");
  fs.mkdirSync(path.join(d, "skills"), { recursive: true });
  fs.mkdirSync(path.join(d, "sessions"), { recursive: true });
  for (const f of ["AGENTS.md", "hooks.json", "auth.json", "history.jsonl"]) fs.writeFileSync(path.join(d, f), "x");
  fs.writeFileSync(path.join(d, "config.toml"), 'model = "gpt-5.5"\ncli_auth_credentials_store = "keyring"\n\n[profiles.a]\nmodel = "o"\n');
  return d;
}
function hcStub(state) {
  const calls = [];
  const fn = (args) => {
    calls.push(args);
    const out = (o) => ({ status: 0, stdout: JSON.stringify(o), stderr: "" });
    if (args[0] === "run") return out({ address: "t9" });
    if (args[0] === "get") return state.gone ? { status: 1, stdout: "", stderr: "" } : out({ state: state.state, exit_code: state.exit });
    if (args[0] === "read") return out({ complete: true, how: "screen", text: state.text || "" });
    return { status: 0, stdout: "", stderr: "" };
  };
  fn.calls = calls;
  return fn;
}

// ---- spec ----
test("SPECS: Codex 는 CODEX_HOME(agent-kinds accountEnv)·여러 계정, Antigravity 는 환경 변수 없이 계정 하나(바꿀 수 있음)", () => {
  assert.equal(CX.env, K.KINDS.codex.accountEnv);
  assert.equal(CX.root, K.KINDS.codex.accountRoot);
  assert.equal(GM.env, null);
  assert.equal(GM.bin, K.KINDS.antigravity.bin);
  assert.deepEqual([CX.multi, GM.multi, GM.switchable], [true, false, true]);
  assert.ok(!CX.shared.includes("auth.json") && !CX.shared.includes("sessions") && !CX.shared.includes("config.toml"));
  for (const id of AA.KIND_IDS) assert.ok(K.isKind(id), id);
  assert.deepEqual(AA.publicSpecs().map((s) => s.id), ["codex", "antigravity"]);
  assert.match(GM.note, /키체인/);
});

// ---- store ----
test("add: ~/.codex-accounts/<id> 폴더(0700)와 codex-accounts.json(아이디·이름·폴더만)을 만든다", opt, () => {
  const { home, ctx } = mk();
  const r = AA.add(ctx, CX, " 회사  계정 ");
  assert.equal(r.ok, true);
  const dir = path.join(home, ".codex-accounts", r.id);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  const j = read(path.join(home, ".herdr-inbox", "codex-accounts.json"));
  assert.deepEqual(j, { accounts: [{ id: r.id, label: "회사 계정", dir }], selected: null });
  assert.ok(!fs.existsSync(path.join(home, ".herdr-inbox", "claude-accounts.json")), "Claude 저장 파일은 건드리지 않는다");
  assert.equal(AA.add(ctx, CX, "회사 계정").ok, false, "같은 이름");
  assert.equal(AA.add(ctx, CX, "기본 계정").ok, false);
  assert.equal(AA.add(ctx, CX, "  ").ok, false);
});

test("readStore: 다른 폴더를 가리키는 손으로 고친 항목은 버린다(Claude 계정 폴더도)", () => {
  const { home, ctx } = mk();
  const file = path.join(home, ".herdr-inbox", "codex-accounts.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ accounts: [
    { id: "ok", label: "좋음", dir: path.join(home, ".codex-accounts", "ok") },
    { id: "cl", label: "클로드", dir: path.join(home, ".claude-accounts", "cl") },
    { id: "evil", label: "나쁨", dir: "/etc" },
  ], selected: "cl" }));
  const s = AA.readStore(ctx, CX);
  assert.deepEqual(s.accounts.map((a) => a.id), ["ok"]);
  assert.equal(s.selected, null);
});

test("select/remove/resolve: 선택 계정, 규칙(폴더 > 저장소 > 선택), 빼면 규칙도 지우고 폴더는 남는다", opt, () => {
  const { home, ctx } = mk();
  const a = AA.add(ctx, CX, "A"), b = AA.add(ctx, CX, "B");
  assert.deepEqual(AA.resolve(ctx, CX, "/w/x"), { ok: true, matched: false, source: "selected", rule: null, id: null, dir: null, label: "기본 계정" });
  assert.equal(AA.select(ctx, CX, a.id).ok, true);
  assert.equal(AA.resolve(ctx, CX, "/w/x").dir, AA.dirFor(ctx, CX, a.id));
  const work = path.join(home, "work");
  fs.mkdirSync(path.join(work, "app"), { recursive: true });
  assert.equal(AA.ruleAdd(ctx, CX, { path: work }, b.id).ok, true);
  assert.equal(AA.ruleAdd(ctx, CX, { repo: "acme" }, "default").ok, true);
  assert.equal(AA.resolve(ctx, CX, path.join(work, "app")).dir, AA.dirFor(ctx, CX, b.id));
  ctx.run = (cmd, args) => (cmd === "git" ? { status: 0, stdout: "git@github.com:acme/tools.git\n", stderr: "" } : { status: 1, stdout: "", stderr: "" });
  const r = AA.resolve(ctx, CX, "/elsewhere/tools");
  assert.deepEqual([r.source, r.dir, r.rule.repo], ["rule", null, "acme"]);
  assert.equal(AA.ruleAdd(ctx, CX, { path: "rel" }, b.id).ok, false);
  assert.equal(AA.ruleAdd(ctx, CX, { path: work }, "nobody").ok, false);
  const rm = AA.remove(ctx, CX, b.id);
  assert.equal(rm.ok, true);
  assert.ok(fs.existsSync(rm.keptFolder));
  assert.deepEqual(AA.readStore(ctx, CX).rules, [{ repo: "acme", account: "default" }]);
  assert.equal(AA.ruleRemove(ctx, CX, { repo: "acme" }).ok, true);
  assert.equal(AA.ruleRemove(ctx, CX, { repo: "acme" }).ok, false);
  assert.equal(AA.remove(ctx, CX, "nobody").ok, false);
  assert.equal(AA.select(ctx, CX, null).selected, null);
});

test("select: 캐시에 '로그인 안 됨'인 계정은 경고, Windows 는 추가·선택·로그인을 막는다", opt, () => {
  const { ctx } = mk();
  const a = AA.add(ctx, CX, "A");
  ctx.run = () => ({ status: 1, stdout: "Not logged in", stderr: "" });
  AA.status(ctx, CX, a.id, true);
  assert.match(AA.select(ctx, CX, a.id).warning, /아직 로그인되지 않은/);
  const w = mk({ platform: "win32" }).ctx;
  assert.equal(AA.add(w, CX, "A").ok, false);
  assert.equal(AA.select(w, CX, "x").ok, false);
  assert.equal(AA.loginStart(w, CX, "x").ok, false);
  assert.equal(AA.loginStart(w, GM, null).ok, false);
});

// ---- folder setup ----
test("seed: AGENTS.md·hooks.json·skills 는 링크, auth.json·sessions·history 는 공유하지 않고, config.toml 은 복사해 파일 저장을 강제한다", opt, () => {
  const { home, ctx } = mk();
  const src = fakeCodexHome(home);
  const a = AA.add(ctx, CX, "A");
  const dir = AA.dirFor(ctx, CX, a.id);
  assert.deepEqual(a.seed.linked.sort(), ["AGENTS.md", "hooks.json", "skills"]);
  assert.equal(a.seed.config, "copied");
  for (const n of ["AGENTS.md", "hooks.json", "skills"]) assert.ok(fs.lstatSync(path.join(dir, n)).isSymbolicLink(), n);
  for (const n of ["auth.json", "sessions", "history.jsonl", "log"]) assert.ok(!fs.existsSync(path.join(dir, n)), n);
  const cfg = path.join(dir, "config.toml");
  assert.ok(!fs.lstatSync(cfg).isSymbolicLink());
  assert.equal(fs.statSync(cfg).mode & 0o777, 0o600);
  const text = fs.readFileSync(cfg, "utf8");
  assert.match(text, /^cli_auth_credentials_store = "file"$/m);
  assert.doesNotMatch(text, /keyring/);
  assert.match(text, /\[profiles\.a\]\nmodel = "o"/);
  assert.match(fs.readFileSync(path.join(src, "config.toml"), "utf8"), /keyring/, "기본 폴더의 config.toml 은 그대로");
});

test("withFileStore: 맨 위 값만 바꾸거나 맨 앞에 더하고, 테이블 안의 같은 이름은 두며, 두 번 해도 같다", () => {
  const L = AA.FILE_STORE;
  assert.equal(AA.withFileStore(""), `${L}\n`);
  assert.equal(AA.withFileStore('model = "x"\n'), `${L}\nmodel = "x"\n`);
  assert.equal(AA.withFileStore('cli_auth_credentials_store = "auto"\nm = 1'), `${L}\nm = 1`);
  const t = '[x]\ncli_auth_credentials_store = "keyring"\n';
  assert.equal(AA.withFileStore(t), `${L}\n${t}`);
  assert.equal(AA.withFileStore(AA.withFileStore(t)), AA.withFileStore(t));
});

test("sync: 빠진 링크와 파일 저장 줄을 다시 맞추고, 계정 폴더의 진짜 파일은 그대로 둔다", opt, () => {
  const { home, ctx } = mk();
  fakeCodexHome(home);
  const a = AA.add(ctx, CX, "A");
  const dir = AA.dirFor(ctx, CX, a.id);
  fs.rmSync(path.join(dir, "AGENTS.md"));
  fs.rmSync(path.join(dir, "hooks.json"));
  fs.writeFileSync(path.join(dir, "hooks.json"), "mine");
  fs.writeFileSync(path.join(dir, "config.toml"), 'model = "mine"\n');
  const r = AA.sync(ctx, CX);
  assert.equal(r.accounts.length, 1);
  assert.ok(r.accounts[0].linked.includes("AGENTS.md"));
  assert.deepEqual(r.accounts[0].diverged, ["hooks.json"]);
  assert.equal(r.accounts[0].config, "copied", "the account copy is generated from ~/.codex/config.toml again");
  assert.equal(fs.readFileSync(path.join(dir, "config.toml"), "utf8"), AA.withFileStore(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8")));
  assert.equal(fs.readFileSync(path.join(dir, "hooks.json"), "utf8"), "mine");
  assert.deepEqual(AA.sync(ctx, GM), { ok: true, accounts: [] });
});

// ---- argv / env ----
test("loginArgv·cliEnv: 기본 계정은 CODEX_HOME 을 넣지 않고, 계정은 그 폴더, 기기 코드는 --device-auth", () => {
  const { ctx } = mk();
  assert.deepEqual(AA.loginArgv(ctx, CX, null), ["env", "PATH=/bin:/usr/bin", "codex", "login"]);
  assert.deepEqual(AA.loginArgv(ctx, CX, "/h/.codex-accounts/a/", { device: true }), ["env", "PATH=/bin:/usr/bin", `CODEX_HOME=${path.resolve("/h/.codex-accounts/a")}`, "codex", "login", "--device-auth"]);
  assert.deepEqual(AA.loginArgv(ctx, GM, null), ["env", "PATH=/bin:/usr/bin", "agy", "login"]);
  assert.deepEqual(AA.loginArgv(ctx, GM, null, { device: true }), ["env", "PATH=/bin:/usr/bin", "agy", "login", "--no-browser"]);
  assert.deepEqual(Object.keys(AA.cliEnv(AA.makeCtx({ env: { A: "1" } }), GM, "/x")), ["A"], "환경 변수가 없는 CLI 는 환경을 그대로 둔다");
  const env = AA.cliEnv(AA.makeCtx({ env: { CODEX_HOME: "/other", X: "1" } }), CX, null);
  assert.equal(env.CODEX_HOME, undefined);
  assert.equal(env.X, "1");
  assert.equal(AA.cliEnv(ctx, CX, "/h/.codex-accounts/a").CODEX_HOME, path.resolve("/h/.codex-accounts/a"));
});

// ---- status ----
test("reduceCodexStatus: 종료 코드 0 = 로그인, 방법 이름만 남기고 가려진 키 같은 나머지 글은 버린다", () => {
  assert.deepEqual(AA.reduceCodexStatus({ status: 0, stdout: "Logged in using ChatGPT\n" }), { loggedIn: true, authMethod: "chatgpt" });
  assert.deepEqual(AA.reduceCodexStatus({ status: 0, stdout: "Logged in using an API key - sk-proj-***ABCD\n" }), { loggedIn: true, authMethod: "api-key" });
  assert.deepEqual(AA.reduceCodexStatus({ status: 0, stdout: "" }), { loggedIn: true, authMethod: null });
  assert.deepEqual(AA.reduceCodexStatus({ status: 1, stdout: "Not logged in" }), { loggedIn: false, authMethod: null });
  assert.equal(AA.reduceCodexStatus({ status: -1 }), null, "codex 가 없으면 모름");
  assert.ok(!JSON.stringify(AA.reduceCodexStatus({ status: 0, stdout: "API key sk-proj-***ABCD" })).includes("ABCD"));
});

test("status: 그 폴더의 CODEX_HOME 으로 codex login status 를 부르고 캐시에 두며, 오래되거나 --refresh 면 다시 부른다", opt, () => {
  const { home, ctx } = mk();
  const a = AA.add(ctx, CX, "A");
  const seen = [];
  ctx.run = (cmd, args, o) => { seen.push([cmd, ...args, o.env.CODEX_HOME ?? null]); return { status: 0, stdout: "Logged in using ChatGPT", stderr: "" }; };
  assert.deepEqual(AA.status(ctx, CX, a.id, false), { ok: true, loggedIn: true, authMethod: "chatgpt", at: ctx.now, fresh: true });
  AA.status(ctx, CX, a.id, false);
  assert.equal(seen.length, 1, "신선한 캐시");
  AA.status(ctx, CX, null, true);
  assert.deepEqual(seen.at(-1), ["codex", "login", "status", null]);
  assert.deepEqual(seen[0], ["codex", "login", "status", AA.dirFor(ctx, CX, a.id)]);
  ctx.now += 6 * 60 * 1000;
  AA.status(ctx, CX, a.id, false);
  assert.equal(seen.length, 3);
  const cache = fs.readFileSync(path.join(home, ".herdr-inbox", "codex-accounts-cache.json"), "utf8");
  assert.doesNotMatch(cache, /Logged in/);
  ctx.run = () => ({ status: -1, stdout: "", stderr: "" });
  const bad = AA.status(ctx, CX, a.id, true);
  assert.equal(bad.loggedIn, null);
  assert.match(bad.error, /codex login status/);
  assert.equal(AA.status(ctx, CX, "nobody").ok, false);
  const l = AA.list(ctx, CX);
  assert.deepEqual(l.accounts.map((x) => x.id), [null, a.id]);
  assert.equal(l.accounts[1].status.loggedIn, true);
});

test("reduceAgyStatus: agy login --status 종료 코드 0 = 로그인, 방법은 출력이 아니라 읽는 변수로만 고른다", () => {
  assert.deepEqual(AA.reduceAgyStatus({ status: 0, stdout: "Logged in as secret@x.com" }, {}), { loggedIn: true, authMethod: "google" });
  assert.deepEqual(AA.reduceAgyStatus({ status: 0 }, { GEMINI_API_KEY: "k" }), { loggedIn: true, authMethod: "api-key" });
  assert.deepEqual(AA.reduceAgyStatus({ status: 0 }, { AGY_ADC_AUTH: "true" }), { loggedIn: true, authMethod: "adc" });
  assert.deepEqual(AA.reduceAgyStatus({ status: 0 }, { GEMINI_API_KEY: "  " }), { loggedIn: true, authMethod: "google" });
  assert.deepEqual(AA.reduceAgyStatus({ status: 1, stdout: "not logged in" }, {}), { loggedIn: false, authMethod: null });
  assert.equal(AA.reduceAgyStatus({ status: -1 }, {}), null, "agy 가 없으면 모름");
  assert.equal(AA.reduceAgyStatus(null, {}), null);
  assert.ok(!JSON.stringify(AA.reduceAgyStatus({ status: 0, stdout: "secret@x.com" }, {})).includes("secret"));
});

test("Antigravity status·list: agy login --status 를 부르고 \"default\" 로 캐시하며, 계정 추가·선택·규칙은 거절한다", () => {
  const { home, ctx } = mk();
  const seen = [];
  ctx.run = (cmd, args, o) => { seen.push([cmd, ...args]); return { status: 0, stdout: "secret@x.com", stderr: "" }; };
  assert.deepEqual(AA.status(ctx, GM, null, false), { ok: true, loggedIn: true, authMethod: "google", at: ctx.now, fresh: true });
  AA.status(ctx, GM, null, false);
  assert.equal(seen.length, 1, "신선한 캐시");
  AA.status(ctx, GM, null, true);
  assert.equal(seen.length, 2, "--refresh");
  assert.deepEqual(seen[0], ["agy", "login", "--status"]);
  const cache = fs.readFileSync(path.join(home, ".herdr-inbox", "antigravity-accounts-cache.json"), "utf8");
  assert.ok(!cache.includes("secret"));
  assert.ok(JSON.parse(cache).default);
  const l = AA.list(ctx, GM);
  assert.equal(l.multi, false);
  assert.equal(l.switchable, true);
  assert.equal(l.accounts.length, 1);
  assert.equal(l.accounts[0].status.loggedIn, true);
  ctx.run = () => ({ status: 1, stdout: "", stderr: "" });
  assert.equal(AA.status(ctx, GM, null, true).loggedIn, false);
  ctx.run = () => ({ status: -1, stdout: "", stderr: "" });
  const bad = AA.status(ctx, GM, null, true);
  assert.equal(bad.loggedIn, null);
  assert.match(bad.error, /agy login --status/);
  for (const f of [AA.add(ctx, GM, "x"), AA.select(ctx, GM, "x"), AA.remove(ctx, GM, "x"), AA.ruleAdd(ctx, GM, { repo: "a" }, "default")]) assert.equal(f.ok, false);
  assert.equal(AA.resolve(ctx, GM, "/w").dir, null);
});

test("logout(Antigravity): agy logout 을 부르고 \"default\" 캐시를 지우며, 실패하면 ok:false", () => {
  const { home, ctx } = mk();
  ctx.run = () => ({ status: 0, stdout: "", stderr: "" });
  AA.status(ctx, GM, null, true);
  const seen = [];
  ctx.run = (cmd, args) => { seen.push([cmd, ...args]); return { status: 0, stdout: "", stderr: "" }; };
  assert.equal(AA.logout(ctx, GM, null).ok, true);
  assert.deepEqual(seen, [["agy", "logout"]]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, ".herdr-inbox", "antigravity-accounts-cache.json"), "utf8")).default, undefined);
  ctx.run = () => ({ status: 1, stdout: "", stderr: "" });
  assert.equal(AA.logout(ctx, GM, null).ok, false);
});

// ---- login ----
test("login start(Codex): 계정 폴더에서 백그라운드 hc 터미널로 env CODEX_HOME=<폴더> codex login, 진행 중에는 또 시작하지 않는다", opt, () => {
  const { ctx } = mk();
  const a = AA.add(ctx, CX, "A");
  ctx.hc = hcStub({ state: "live" });
  const r = AA.loginStart(ctx, CX, a.id);
  assert.equal(r.ok, true);
  const dir = AA.dirFor(ctx, CX, a.id);
  const run = ctx.hc.calls.find((c) => c[0] === "run");
  assert.deepEqual(run, ["run", "--bg", "--json", "--no-parent", "--cwd", dir, "--label", `codex-login=${a.id}`, "--", "env", "PATH=/bin:/usr/bin", `CODEX_HOME=${dir}`, "codex", "login"]);
  assert.equal(r.login.state, "starting");
  assert.equal(AA.loginStart(ctx, CX, a.id).ok, false);
  assert.equal(AA.loginStart(ctx, CX, "nobody").ok, false);
  assert.match(fs.readFileSync(path.join(dir, "config.toml"), "utf8"), /cli_auth_credentials_store = "file"/, "로그인 전에 파일 저장 줄을 맞춘다");
});

test("login status(Codex): 주소가 보이면 waiting+url, 기기 코드 화면은 끝줄을 싣고, 성공 종료면 상태를 확인해 done(같은 계정 검사는 하지 않음)", opt, () => {
  const { ctx } = mk();
  const a = AA.add(ctx, CX, "A");
  const st = { state: "live", text: "\x1b[1mFollow these steps\x1b[0m\nhttps://auth.openai.com/codex/device\nEnter this code: ABCD-1234\n\n" };
  ctx.hc = hcStub(st);
  AA.loginStart(ctx, CX, a.id, { device: true });
  const w = AA.loginStatus(ctx, CX);
  assert.deepEqual([w.state, w.url, w.device], ["waiting", "https://auth.openai.com/codex/device", true]);
  assert.match(w.screen, /Enter this code: ABCD-1234$/);
  assert.doesNotMatch(w.screen, /\x1b/);
  ctx.run = () => ({ status: 0, stdout: "Logged in using ChatGPT", stderr: "" });
  st.state = "finished"; st.exit = 0;
  const d = AA.loginStatus(ctx, CX);
  assert.deepEqual([d.state, d.url, d.screen, d.duplicate], ["done", null, null, undefined]);
  assert.ok(ctx.hc.calls.some((c) => c[0] === "rm" && c[1] === "t9"));
  assert.equal(AA.list(ctx, CX).accounts[1].status.loggedIn, true);
});

test("login status(Codex): 실패 종료·로그인 확인 실패·터미널 사라짐·15분 초과는 failed, cancel 은 kill 후 cancelled", opt, () => {
  for (const [st, run, re] of [[{ state: "finished", exit: 1 }, 0, /실패/], [{ state: "finished", exit: 0 }, 1, /확인하지 못했습니다/], [{ gone: true }, 0, /찾지 못했습니다/]]) {
    const { ctx } = mk();
    const a = AA.add(ctx, CX, "A");
    ctx.hc = hcStub({ state: "live" });
    AA.loginStart(ctx, CX, a.id);
    ctx.hc = hcStub(st);
    ctx.run = () => ({ status: run, stdout: "", stderr: "" });
    const r = AA.loginStatus(ctx, CX);
    assert.equal(r.state, "failed");
    assert.match(r.message, re);
  }
  const { ctx } = mk();
  const a = AA.add(ctx, CX, "A");
  ctx.hc = hcStub({ state: "live" });
  AA.loginStart(ctx, CX, a.id);
  assert.equal(AA.remove(ctx, CX, a.id).ok, false, "로그인 중인 계정은 빼지 않는다");
  ctx.now += 16 * 60 * 1000;
  assert.equal(AA.loginStatus(ctx, CX).state, "failed");
  assert.ok(ctx.hc.calls.some((c) => c[0] === "kill"));
  ctx.now = 1_000_000;
  AA.loginStart(ctx, CX, a.id);
  assert.equal(AA.loginCancel(ctx, CX).ok, true);
  assert.equal(AA.loginStatus(ctx, CX).state, "cancelled");
  assert.equal(AA.loginCancel(ctx, CX).ok, false);
});

test("logout(Codex): 그 폴더의 CODEX_HOME 으로 codex logout 만 부르고 캐시를 지운다", opt, () => {
  const { ctx } = mk();
  const a = AA.add(ctx, CX, "A");
  const seen = [];
  ctx.run = (cmd, args, o) => { seen.push([cmd, ...args, o.env.CODEX_HOME]); return { status: 0, stdout: "", stderr: "" }; };
  assert.equal(AA.logout(ctx, CX, a.id).ok, true);
  assert.deepEqual(seen, [["codex", "logout", AA.dirFor(ctx, CX, a.id)]]);
  assert.equal(AA.logout(ctx, CX, "nobody").ok, false);
});

test("login(Antigravity): 홈에서 agy login 을 띄우고 starting, 종료 코드 0 이면 상태를 확인해 done, 실패 종료·확인 실패는 failed", () => {
  const { home, ctx } = mk();
  ctx.hc = hcStub({ state: "live" });
  const r = AA.loginStart(ctx, GM, null);
  assert.equal(r.ok, true);
  assert.deepEqual(ctx.hc.calls[0], ["run", "--bg", "--json", "--no-parent", "--cwd", home, "--label", "antigravity-login=default", "--", "env", "PATH=/bin:/usr/bin", "agy", "login"]);
  assert.equal(r.login.state, "starting");
  assert.equal(AA.loginStart(ctx, GM, null).ok, false, "진행 중에는 또 시작하지 않는다");
  const st = { state: "finished", exit: 0 };
  ctx.hc = hcStub(st);
  ctx.run = () => ({ status: 0, stdout: "", stderr: "" });
  assert.equal(AA.loginStatus(ctx, GM).state, "done");
  assert.equal(AA.list(ctx, GM).accounts[0].status.loggedIn, true);
  const m = mk();
  m.ctx.hc = hcStub({ state: "live" });
  AA.loginStart(m.ctx, GM, null, { device: true });
  assert.deepEqual(m.ctx.hc.calls[0].slice(-3), ["agy", "login", "--no-browser"]);
  m.ctx.hc = hcStub({ state: "finished", exit: 0 });
  m.ctx.run = () => ({ status: 1, stdout: "", stderr: "" });
  assert.equal(AA.loginStatus(m.ctx, GM).state, "failed", "종료 코드 0 이어도 로그인이 보이지 않으면 failed");
  const n = mk();
  n.ctx.hc = hcStub({ state: "live" });
  AA.loginStart(n.ctx, GM, null);
  n.ctx.hc = hcStub({ state: "finished", exit: 1 });
  assert.equal(AA.loginStatus(n.ctx, GM).state, "failed");
});

test("login start --switch(Antigravity): 로그인 터미널 안에서 agy logout 뒤 agy login 을 돌리고, 바깥에서는 로그아웃하지 않는다", () => {
  const { ctx } = mk();
  const ran = [];
  ctx.run = (cmd, args) => { ran.push([cmd, ...args].join(" ")); return { status: 0, stdout: "", stderr: "" }; };
  const seen = [];
  const hc = hcStub({ state: "live" });
  ctx.hc = (a) => { seen.push(a); return hc(a); };
  const r = AA.loginStart(ctx, GM, null, { switch: true });
  assert.equal(r.ok, true);
  assert.deepEqual(ran, [], "터미널이 열리기 전에는 로그아웃하지 않는다");
  const argv = seen.find((a) => a[0] === "run");
  const cmd = argv.slice(argv.indexOf("--") + 1);
  assert.deepEqual(cmd.slice(-3), ["sh", "-c", "'agy' 'logout' && exec 'agy' 'login'"]);
  assert.deepEqual(AA.loginArgv(ctx, GM, null, { switch: true, device: true }).slice(-1), ["'agy' 'logout' && exec 'agy' 'login' '--no-browser'"]);
  assert.deepEqual(AA.loginArgv(ctx, GM, null, {}).slice(-2), ["agy", "login"]);
  const f = mk();
  f.ctx.hc = () => ({ status: 1, stdout: "", stderr: "" });
  const ran2 = [];
  f.ctx.run = (cmd, args) => { ran2.push(cmd); return { status: 0 }; };
  assert.equal(AA.loginStart(f.ctx, GM, null, { switch: true }).ok, false);
  assert.deepEqual(ran2, [], "터미널을 못 열면 로그인은 그대로");
  const c = mk();
  c.ctx.hc = hcStub({ state: "live" });
  assert.equal(AA.loginStart(c.ctx, CX, null, { switch: true }).ok, false, "Codex 는 이 방법으로 계정을 바꾸지 않는다");
});

// ---- CLI ----
test("CLI: <kind> <명령> 이 JSON 한 줄을 내고, 모르는 종류·명령은 사용법과 종료 코드 2", opt, () => {
  const home = tmp();
  const env = { HOME: home, PATH: "/bin" };
  const capture = (argv) => {
    const w = process.stdout.write;
    let s = "";
    process.stdout.write = (x) => { s += x; return true; };
    const ew = process.stderr.write;
    process.stderr.write = () => true;
    try { return { code: AA.main(argv, { home, env, platform: "darwin", run: () => ({ status: 1, stdout: "", stderr: "" }) }), out: s }; } finally { process.stdout.write = w; process.stderr.write = ew; }
  };
  const add = capture(["codex", "add", "--label", "A"]);
  assert.equal(add.code, 0);
  const id = JSON.parse(add.out).id;
  assert.equal(JSON.parse(capture(["codex", "rule", "add", "--repo", "acme", "--account", id]).out).ok, true);
  const res = JSON.parse(capture(["codex", "resolve", "--cwd", "/nowhere"]).out);
  assert.deepEqual([res.ok, res.dir], [true, null]);
  assert.equal(JSON.parse(capture(["codex", "list"]).out).rules[0].repo, "acme");
  assert.equal(JSON.parse(capture(["kinds"]).out).kinds.length, 2);
  assert.equal(capture(["antigravity", "add", "--label", "x"]).code, 1);
  assert.equal(JSON.parse(capture(["antigravity", "status"]).out).loggedIn, false);
  assert.equal(capture(["antigravity", "login", "start", "--switch"]).code, 1, "로그아웃이 실패하면 거절");
  assert.equal(capture(["llama", "list"]).code, 2);
  assert.equal(capture(["codex", "nope"]).code, 2);
});

// ---- launch env per kind ----
test("accountDirOk: Claude 는 예전처럼 어떤 폴더든, Codex 는 ~/.codex-accounts/<id> 만, Antigravity 는 없음", () => {
  assert.equal(K.accountDirOk("claude", "/h/.claude-a"), true);
  assert.equal(K.accountDirOk("codex", "/h/.codex-accounts/a-1"), true);
  for (const bad of ["/h/.claude-accounts/a", "/h/.codex-accounts/A", "rel/.codex-accounts/a", "/h/.codex-accounts/a\nb", "", null]) assert.equal(K.accountDirOk("codex", bad), false, String(bad));
  assert.equal(K.accountDirOk("antigravity", "/h/.gemini-accounts/a"), false);
});

test("agent-launch: Codex 워커는 CODEX_HOME 을 붙이고(규칙으로 정한 폴더), Claude 계정 폴더는 Codex 에 붙지 않는다", () => {
  const L = require("../mods/inbox/agent-launch.cjs");
  const base = { program: "codex", model: "gpt-5", effort: "high", perm: "auto", settingsFile: "/i/s.json", session: "리더 · dev" };
  assert.equal(L.buildCommand({ ...base, accountDir: "/h/.codex-accounts/w-1" }), `env 'CODEX_HOME=/h/.codex-accounts/w-1' codex -m 'gpt-5' -c 'model_reasoning_effort=high' --approve-for-me${CODEX_CMD()}`);
  assert.equal(L.buildCommand({ ...base, accountDir: "/h/.claude-accounts/w" }), `codex -m 'gpt-5' -c 'model_reasoning_effort=high' --approve-for-me${CODEX_CMD()}`);
  assert.equal(L.buildCommand({ ...base, program: "antigravity", model: "Gemini 3 Flash", effort: "low", perm: "auto", accountDir: "/h/.codex-accounts/w-1" }), `agy --model 'Gemini 3 Flash' --effort 'low' --mode 'auto' --settings ${sh(K.agySessionSettings())}`);
});

test("agent-launch agentAccountDir: Codex 저장소의 규칙·선택을 읽고, Windows·없는 계정·다른 종류는 null", opt, () => {
  const L = require("../mods/inbox/agent-launch.cjs");
  const { home, ctx } = mk();
  const a = AA.add(ctx, CX, "A");
  const env = { HOME: home };
  assert.equal(L.agentAccountDir("codex", "/w", { env, home, platform: "darwin" }), null);
  AA.select(ctx, CX, a.id);
  assert.equal(L.agentAccountDir("codex", "/w", { env, home, platform: "darwin" }), AA.dirFor(ctx, CX, a.id));
  assert.equal(L.agentAccountDir("codex", "/w", { env, home, platform: "win32" }), null);
  assert.equal(L.agentAccountDir("antigravity", "/w", { env, home, platform: "darwin" }), null);
});

test("schedules launchArgs: Codex 예약은 CODEX_HOME, Claude 는 CLAUDE_CONFIG_DIR, 서로의 폴더는 넣지 않는다", () => {
  const sch = require("../mods/schedules/schedules.cjs");
  const tokens = (program, dir) => sch.launchArgs({ id: "x", name: "n", program, prompt: "p" }, "n", "/w", {}, dir, false).filter((t) => /^(CODEX_HOME|CLAUDE_CONFIG_DIR|GEMINI_CLI_HOME)=/.test(String(t)));
  assert.deepEqual(tokens("codex", "/h/.codex-accounts/c-1"), ["CODEX_HOME=/h/.codex-accounts/c-1"]);
  assert.deepEqual(tokens("codex", "/h/.claude-accounts/w"), []);
  assert.deepEqual(tokens("claude", "/h/.claude-accounts/w"), ["CLAUDE_CONFIG_DIR=/h/.claude-accounts/w"]);
  assert.deepEqual(tokens("antigravity", "/h/.codex-accounts/c-1"), []);
  assert.deepEqual(sch.launchArgs({ id: "x", name: "n", program: "codex" }, "n", "C:\\w", {}, "C:\\h\\.codex-accounts\\c-1", true).filter((t) => String(t).includes("CODEX_HOME")), [], "Windows 는 넣지 않는다");
  assert.equal(typeof sch.agentAccountDir, "function");
  assert.deepEqual(sch.agentAccountDir("antigravity", false, "/w"), { dir: null, warning: null });
});

test("settings relaunchLine: 다시 켜는 Codex 코디네이터는 Codex 계정 폴더를 CODEX_HOME 으로 받는다", () => {
  const U = require("../mods/settings/update.cjs");
  assert.equal(U.relaunchLine({ cwd: "/w/a", argv: ["codex", "-m", "gpt-5"], acctDir: "/h/.codex-accounts/c-1" }), "cd '/w/a' && CODEX_HOME='/h/.codex-accounts/c-1' codex '-m' 'gpt-5'");
  assert.equal(U.relaunchLine({ cwd: "/w/a", argv: ["codex"], acctDir: "/h/.claude-accounts/w" }), "cd '/w/a' && codex");
  const H = "/h";
  const ans = (dir) => JSON.stringify({ ok: true, dir });
  assert.equal(U.acctDirOf(ans(path.join(H, ".codex-accounts", "c-1")), H, ".codex-accounts"), path.join(H, ".codex-accounts", "c-1"));
  assert.equal(U.acctDirOf(ans(path.join(H, ".claude-accounts", "c-1")), H, ".codex-accounts"), null);
  assert.equal(U.acctDirOf(ans(path.join(H, ".claude-accounts", "c-1")), H), path.join(H, ".claude-accounts", "c-1"), "Claude 는 예전 그대로");
});

test("inbox restartClaudeLine·claudeAcctDir·withAccount: Codex 코디네이터는 CODEX_HOME, Claude 폴더는 Codex 에 붙지 않는다", async () => {
  const I = require("../mods/inbox/inbox.cjs");
  const codex = { kind: "codex", argv: ["codex", "-m", "gpt-5"], remoteFlag: null };
  assert.equal(I.restartClaudeLine({ cwd: "/w/app", dir: "/Users/me/.codex-accounts/c-1", launch: codex }), "cd '/w/app' && CODEX_HOME='/Users/me/.codex-accounts/c-1' codex '-m' 'gpt-5'");
  assert.equal(I.restartClaudeLine({ cwd: "/w/app", dir: "/Users/me/.codex-accounts/c-1" }), "cd '/w/app' && CLAUDE_CONFIG_DIR='/Users/me/.codex-accounts/c-1' claude --model claude-sonnet-5-5 --effort medium", "Claude 는 받은 폴더를 예전처럼 쓴다");
  assert.equal(I.restartClaudeLine({ cwd: "/w/app", dir: "/Users/me/.codex-accounts/c-1", launch: { kind: "antigravity", argv: ["agy"], remoteFlag: null } }), "cd '/w/app' && agy");
  assert.deepEqual(I.ACCOUNT_ENV, { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" });
  const ok = (dir) => JSON.stringify({ ok: true, dir });
  assert.equal(I.claudeAcctDir(ok("/Users/me/.codex-accounts/c-1"), "/Users/me", ".codex-accounts"), "/Users/me/.codex-accounts/c-1");
  assert.equal(I.claudeAcctDir(ok("/Users/me/.codex-accounts/c-1"), "/Users/me"), null);
  const { withAccount } = await import("../mods/inbox/newspace.js");
  const args = { name: "a", folder: "/w/a", tab: "t", argv: ["codex", "-m", "x"], task: "$coordinator" };
  assert.deepEqual(withAccount(args, "/Users/me/.codex-accounts/c-1", "CODEX_HOME").argv, ["env", "CODEX_HOME=/Users/me/.codex-accounts/c-1", "codex", "-m", "x"]);
  assert.equal(withAccount(args, "/Users/me/.codex-accounts/c-1", undefined).argv[1], "CLAUDE_CONFIG_DIR=/Users/me/.codex-accounts/c-1", "이름이 없으면 예전 기본값");
  assert.equal(withAccount(args, "/x", ""), args, "빈 이름 = 계정 없음");
});

test("install: agent-account 를 함께 복사한 모드를 깔면 Codex 계정 폴더를 다시 맞추고 한 줄로 알린다(실패해도 설치는 계속)", opt, () => {
  const inst = require("../install.cjs");
  const { home, ctx } = mk();
  fakeCodexHome(home);
  const a = AA.add(ctx, CX, "A");
  fs.rmSync(path.join(AA.dirFor(ctx, CX, a.id), "AGENTS.md"));
  const logs = [];
  const orig = console.log;
  const ow = process.stdout.write;
  process.stdout.write = (s) => { logs.push(String(s)); return true; };
  console.log = (...x) => logs.push(x.join(" "));
  let none, r;
  try {
    none = inst.syncAgentAccounts(["prs"], { home, env: { HOME: home } });
    r = inst.syncAgentAccounts(["gh-accounts"], { home, env: { HOME: home } });
  } finally { console.log = orig; process.stdout.write = ow; }
  assert.equal(none, null);
  assert.equal(r.accounts.length, 1);
  assert.ok(fs.lstatSync(path.join(AA.dirFor(ctx, CX, a.id), "AGENTS.md")).isSymbolicLink());
  assert.ok(logs.join("").includes("Codex 계정 폴더 1개에 공통 설정을 연결했습니다"));
});

test("ASSUMED: Codex·Antigravity 로그인의 실측 필요 값이 agent-kinds 와 docs/multi-agent.md 에 같이 있다", () => {
  const doc = fs.readFileSync(path.join(__dirname, "../../docs/multi-agent.md"), "utf8");
  for (const key of ["login.codexKeyring", "login.antigravityUrl", "login.codexUrl"]) {
    assert.ok(K.ASSUMED.some((a) => a.key === key), key);
    assert.ok(doc.includes(`\`${key}\``), `doc ${key}`);
  }
});
