// node --test herdr/test/gh-accounts.test.mjs
// 계정 패널(main.js)은 Herdr 전용 모듈을 불러오므로, 호출을 기록하는 가짜 모듈로 바꿔 불러오기·그리기·바꾸기를 시험한다. 화면 모양은 보지 않는다.
import { register } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

const stub = "const h = () => globalThis.__herdr;" +
  // 어떤 메서드를 불러도 자기를 돌려주는 가짜 요소. when 은 조건이 참이면 함수를 부르고, on_click 은 id 별로 모은다.
  "const el = () => { let id = null; const p = new Proxy({}, { get: (_t, k) => (...a) => {" +
  "  if (k === 'when') { if (a[0]) a[1](p); return p; }" +
  "  if (k === 'id') id = a[0];" +
  "  if (k === 'on_click' && id) h().clicks[id] = a[0];" +
  "  if (k === 'pr' && id) h().pr[id] = a[0];" +
  "  if (k === 'on_open_change') h().openChange = a[0];" +
  "  if (k === 'child' || k === 'children') h().texts.push(...[].concat(a[0]).filter((x) => typeof x === 'string'));" +
  "  return p; } }); return p; };" +
  "export const View = class {}; export const div = el; export const svg = el; export const v_flex = el; export const h_flex = el;" +
  "export const Input = { new: el };" +
  "export const Popover = { new: el };" +
  "export const InputState = { new: (o) => { let v = o.value; const hs = {}; return { on(e, f) { hs[e] = f; }, fire(e, cx) { hs[e]?.({}, cx); }, value: () => v, set_value: (x) => { v = x; }, focus() { h().focused.push(o.placeholder ?? true); } }; } };" +
  "export const shared = (k) => (h().store ?? {})[k];" +
  "export const setShared = (k, v) => { (h().store ??= {})[k] = v; };" +
  "export const theme = () => ({});" +
  "export const appHome = () => '/app';" +
  "export const checking = () => false;" +
  "export const spaces = () => h().spaces;" +
  "export const panes = () => h().panes;" +
  "export const window = () => ({ platform: h().platform || 'macos' });" +
  "export const run = (name, args) => { h().runs.push([name, args]); };" +
  // gh-account 호출이면 cli 경로 뒤의 인자만 reply 에 넘긴다(PATH= 인자가 끼어도 같다). 다른 명령(open, sh)은 기록만 한다.
  "export const exec = (cmd, args) => { const x = h(); x.calls.push([cmd, ...args]);" +
  "  const i = args.indexOf('node'); if (cmd !== 'env' || i < 0) return Promise.resolve({ code: 0, stdout: '', stderr: '' });" +
  "  const f = String(args[i + 1]);" +
  "  return Promise.resolve(f.endsWith('claude-account.cjs') ? x.claude(args.slice(i + 2)) : f.endsWith('agent-account.cjs') ? x.agent(args.slice(i + 2)) : x.reply(args.slice(i + 2))); };";
const hooks = `data:text/javascript,${encodeURIComponent(`
export async function resolve(s, c, n) { return ["gpui-kit","gpui-base","herdr"].includes(s) ? { url: "stub:" + s, shortCircuit: true } : n(s, c); }
export async function load(u, c, n) { return u.startsWith("stub:") ? { format: "module", source: ${JSON.stringify(stub)}, shortCircuit: true } : n(u, c); }
`)}`;
register(hooks);
const { default: Accounts } = await import("../mods/gh-accounts/main.js");

const LIST = { accounts: [{ login: "acct-a", active: true, state: "success" }, { login: "acct-b", active: false, state: "success" }],
  map: { rules: [{ match: "example-org/*", account: "acct-b" }], default: null, accounts: {} }, error: null };
const SPACE = { owners: [
  { owner: "example-org", rule: "acct-b", repos: [{ repo: "example-org/app", account: "acct-b", by: "rule", match: "example-org/*" }] },
  { owner: "acct-a", personal: true, rule: null, repos: [{ repo: "acct-a/notes", account: null, by: null, match: null }] },
], error: null };

const STATUS = { installed: true, binDir: "/h/.local/bin", files: [], filesOk: true, block: true, globalConfig: "/h/.gitconfig", git: "2.45.0", identity: true,
  inPath: true, wrapperFirst: true, firstGh: "/h/.local/bin", app: "/app/gh-account/gh-account.cjs", appCurrent: true,
  map: { path: "/app/gh-accounts.json", ok: true, rules: 1, default: null, error: null } };
const ok = (j) => ({ code: 0, stdout: typeof j === "string" ? j : JSON.stringify(j), stderr: "" });
// 읽기 명령의 기본 답. 없으면 undefined 를 돌려 각 시험이 정한다.
function base(a) {
  if (a[0] === "shell-path") return ok("/h/.local/bin:/usr/bin:/bin");
  if (a[0] === "list") return ok(LIST);
  if (a[0] === "space") return ok(SPACE);
  if (a[0] === "status") return ok(STATUS);
  if (a[0] === "login" && a[1] === "status") return ok({ state: "none" });
  return undefined;
}

// claude-account CLI 의 기본 답: 기본 계정과 로그인된 계정 하나, 로그인 안 된 계정 하나.
const CLIST = { selected: null, accounts: [
  { id: null, label: "기본 계정", folder: null, status: { loggedIn: true, authMethod: "claude.ai", at: 1, fresh: true }, usage: [{ label: "5h", percent: 12 }], selected: true },
  { id: "work", label: "회사", folder: "work", status: { loggedIn: true, authMethod: "claude.ai", at: 1, fresh: true }, usage: null, selected: false },
  { id: "spare", label: "예비", folder: "spare", status: { loggedIn: false, authMethod: null, at: 1, fresh: true }, usage: null, selected: false },
] };
function claudeBase(a) {
  if (a[0] === "list") return ok(CLIST);
  if (a[0] === "login" && a[1] === "status") return ok({ state: "none" });
  return ok({ ok: true });
}

// agent-account CLI 의 기본 답: Codex 는 기본 계정과 로그인 안 된 계정 하나, Antigravity 는 로그인 안 됨.
const XLIST = { ok: true, kind: "codex", multi: true, selected: null, rules: [], accounts: [
  { id: null, label: "기본 계정", folder: null, status: { loggedIn: true, authMethod: "chatgpt", at: 1, fresh: true }, selected: true },
  { id: "biz-1a2b3c", label: "업무", folder: "biz-1a2b3c", status: { loggedIn: false, authMethod: null, at: 1, fresh: true }, selected: false },
] };
const alist = (loggedIn) => ({ ok: true, kind: "antigravity", multi: false, switchable: true, selected: null, rules: [], note: "Antigravity CLI는 Google 로그인을 이 컴퓨터에 하나만 둡니다(OS 키체인).", logoutHint: null,
  accounts: [{ id: null, label: "기본 계정", folder: null, status: { loggedIn, authMethod: loggedIn ? "google" : null, at: 1, fresh: true }, selected: true }] });
const GLIST = alist(false);
function agentBase(a) {
  if (a[1] === "list") return ok(a[0] === "codex" ? XLIST : GLIST);
  if (a[1] === "login" && a[2] === "status") return ok({ state: "none" });
  return ok({ ok: true });
}

function fake(over = {}) {
  globalThis.__herdr = {
    calls: [], clicks: {}, texts: [], pr: {}, focused: [], runs: [],
    agent: (a) => agentBase(a),
    spaces: [{ id: 1, folder: "/w/app", tabs: [{ id: 10 }] }, { id: 2, folder: "/m", machine: true, tabs: [] }],
    panes: [{ tab: 10, cwd: "/w/app" }, { tab: 10, cwd: "/w/notes" }, { tab: 99, cwd: "/elsewhere" }],
    reply: (a) => base(a) ?? { code: 0, stdout: "바꿨습니다", stderr: "" },
    claude: (a) => claudeBase(a),
    ...over,
  };
  return globalThis.__herdr;
}
// cx.spawn 의 비동기 일을 모아 두었다가 settle 로 끝까지 기다린다.
function cxFake() {
  const jobs = [];
  const timers = [];
  const afters = [];
  const cx = { notify() {}, timer: { every(ms, fn) { timers.push({ ms, fn }); }, after(ms, fn) { afters.push(fn); } }, spawn: (fn) => { jobs.push(fn(cx)); } };
  cx.fireAfter = () => { while (afters.length) afters.shift()(); };
  cx.tick = (ms) => { for (const t of timers) if (t.ms === ms) t.fn(cx); };
  cx.settle = async () => { while (jobs.length) await jobs.shift(); };
  return cx;
}
// gh-account 호출의 인자만 뽑는다. 첫 호출(shell-path) 뒤로는 로그인 셸 PATH 를 함께 넘겨야 한다.
const CLI = "/app/mods/gh-accounts/gh-account.cjs";
const CCLI = "/app/mods/gh-accounts/claude-account.cjs";
const claudeArgs = (h) => h.calls.filter((c) => c[0] === "env" && c.includes(CCLI)).map((c) => c.slice(c.indexOf("node") + 2));
const ACLI = "/app/mods/gh-accounts/agent-account.cjs";
const agentArgs = (h, kind) => h.calls.filter((c) => c[0] === "env" && c.includes(ACLI) && c[c.indexOf("node") + 2] === kind).map((c) => c.slice(c.indexOf("node") + 3));
const cliArgs = (h) => h.calls.filter((c) => c[0] === "env" && !c.includes(CCLI) && !c.includes(ACLI)).map((c) => {
  assert.equal(c[1], "HERDR_APP_HOME=/app");
  const i = c.indexOf("node");
  assert.equal(c[i + 1], CLI);
  if (c[i + 2] !== "shell-path") assert.equal(c[2], "PATH=/h/.local/bin:/usr/bin:/bin");
  return c.slice(i + 2);
});
const changes = (h) => cliArgs(h).filter((a) => !["list", "space", "status", "shell-path"].includes(a[0]) && !(a[0] === "login" && a[1] === "status"));
async function open(over) {
  const h = fake(over);
  const cx = cxFake();
  const v = new Accounts();
  v.init({}, cx);
  await cx.settle();
  return { h, cx, v };
}

test("불러오기: 계정·규칙을 읽고, 기계 스페이스는 빼고 스페이스 폴더와 그 탭의 터미널 폴더만 넘긴다", async () => {
  const h = fake();
  const cx = cxFake();
  const v = new Accounts();
  v.init({}, cx);
  await cx.settle();
  assert.deepEqual(cliArgs(h), [["shell-path"], ["list", "--json"], ["status", "--json"], ["login", "status", "--json"], ["space", "--json", "/w/app", "/w/notes"]]);
  assert.deepEqual(v.owners.map((o) => o.owner), ["example-org", "acct-a"]);
  v.render(cx);
  for (const s of ["example-org/*", "acct-a/*", "저장소 1", "acct-a", "acct-b"]) assert.ok(h.texts.includes(s), s);
  // 저장소 목록은 접혀 있다가 owner 줄을 누르면 펼친다. 다시 누르면 접는다.
  assert.ok(!h.texts.includes("매핑 없음 · gh 활성 계정"));
  h.clicks["own-fold-acct-a"]({}, cx);
  h.texts.length = 0;
  v.render(cx);
  for (const s of ["notes", "매핑 없음 · gh 활성 계정"]) assert.ok(h.texts.includes(s), s);
  assert.ok(!h.texts.includes("app"), "example-org 는 접혀 있다");
  h.clicks["own-fold-acct-a"]({}, cx);
  h.texts.length = 0;
  v.render(cx);
  assert.ok(!h.texts.includes("notes"));
});

test("스페이스: 폴더가 같은 스페이스가 여럿이어도 space 는 한 번, 같은 폴더도 한 번만 넘기고 owner 줄도 한 번만 나온다", async () => {
  const { h, cx, v } = await open({
    spaces: [{ id: 1, folder: "/w/app", tabs: [{ id: 10 }] }, { id: 3, folder: "/w/app", tabs: [{ id: 30 }] }, { id: 2, folder: "/m", machine: true, tabs: [] }],
    panes: [{ tab: 10, cwd: "/w/app" }, { tab: 30, cwd: "/w/notes" }, { tab: 30, cwd: "/w/app" }],
  });
  assert.deepEqual(cliArgs(h).filter((a) => a[0] === "space"), [["space", "--json", "/w/app", "/w/notes"]]);
  v.render(cx);
  assert.deepEqual(v.owners.map((o) => o.owner), ["example-org", "acct-a"]);
  assert.equal(h.texts.filter((s) => s === "저장소 1").length, 2);
  assert.deepEqual(v.targetItems().map((i) => i.label), ["app (스페이스 폴더)", "example-org/app", "acct-a/notes"]);
  // 스페이스마다 있던 "여러 계정" 드롭다운은 없다.
  assert.ok(!Object.keys(h.clicks).some((k) => k.startsWith("sp-")));
});

test("바꾸기: 규칙 지우기·owner 계정 고르기가 gh-account 명령으로 가고, 바꾼 뒤 다시 읽는다", async () => {
  const h = fake();
  const cx = cxFake();
  const v = new Accounts();
  v.init({}, cx);
  await cx.settle();
  v.render(cx);
  h.calls.length = 0;
  h.clicks["rule-del-0"]({}, cx);
  await cx.settle();
  assert.deepEqual(cliArgs(h)[0], ["unset", "example-org/*"]);
  assert.deepEqual(cliArgs(h)[1], ["list", "--json"]);
  assert.deepEqual(v.note, { text: "바꿨습니다", bad: false });
  // owner 드롭다운: 0 = 규칙 없음, 2 = acct-a, 3 = acct-b.
  v.render(cx);
  h.calls.length = 0;
  h.clicks["own-acct-a-i2"]({}, cx);
  await cx.settle();
  v.render(cx);
  h.clicks["own-example-org-i0"]({}, cx);
  await cx.settle();
  assert.deepEqual(changes(h), [["set", "acct-a/*", "acct-a"], ["unset", "example-org/*"]]);
  h.calls.length = 0;
  v.change(cx, ["set", "acct-a/*", "acct-a"]);
  v.change(cx, ["default", "none"]); // 바꾸는 중에는 두 번째를 받지 않는다.
  await cx.settle();
  assert.deepEqual(changes(h), [["set", "acct-a/*", "acct-a"]]);
});

test("기본 계정: 고르면 바로 바꾸지 않고 쓸 저장소·그대로 둘 저장소를 보여 준 뒤, 바꾸기를 눌러야 바꾼다", async () => {
  let def = null;
  const { h, cx, v } = await open({ reply: (a) => a[0] === "default" ? (def = a[1] === "none" ? null : a[1], ok("바꿨습니다"))
    : a[0] === "list" ? ok({ ...LIST, map: { ...LIST.map, default: def } }) : base(a) });
  v.render(cx);
  h.calls.length = 0;
  // 기본 드롭다운: 3 = acct-b. acct-a/notes 는 로그인된 acct-a 의 저장소라 acct-a 를 그대로 쓴다. example-org/app 은 규칙이 있어 빠진다.
  h.clicks["default-i3"]({}, cx);
  await cx.settle();
  assert.deepEqual(changes(h), []);
  assert.deepEqual(v.defaultAsk, { account: "acct-b", uses: [], keeps: ["acct-a/notes"] });
  h.texts.length = 0;
  v.render(cx);
  for (const s of ["기본 계정을 acct-b 로 바꿀까요?", "로그인된 계정의 저장소라 그 계정을 그대로 씀: acct-a/notes"]) assert.ok(h.texts.includes(s), s);
  h.clicks["default-cancel"]({}, cx);
  await cx.settle();
  assert.equal(v.defaultAsk, null);
  assert.deepEqual(changes(h), []);

  v.render(cx);
  h.clicks["default-i2"]({}, cx);
  assert.deepEqual(v.defaultAsk, { account: "acct-a", uses: ["acct-a/notes"], keeps: [] });
  v.render(cx);
  h.clicks["default-go"]({}, cx);
  await cx.settle();
  assert.equal(v.defaultAsk, null);
  assert.deepEqual(changes(h), [["default", "acct-a"]]);

  // 없음은 확인 없이 바로 바꾼다.
  h.calls.length = 0;
  v.render(cx);
  h.clicks["default-i0"]({}, cx);
  await cx.settle();
  assert.deepEqual(changes(h), [["default", "none"]]);
});

test("규칙 더하기: 모양이 틀리거나 계정이 없으면 명령을 부르지 않는다", async () => {
  const h = fake();
  const cx = cxFake();
  const v = new Accounts();
  v.init({}, cx);
  await cx.settle();
  h.calls.length = 0;
  v.ruleInput.set_value("not a rule");
  v.newAcct = "acct-b";
  v.addRule(cx);
  assert.equal(v.note.bad, true);
  v.ruleInput.set_value("example-org/tools");
  v.newAcct = null;
  v.addRule(cx);
  assert.equal(h.calls.length, 0);
  v.newAcct = "acct-a";
  v.addRule(cx);
  await cx.settle();
  assert.deepEqual(cliArgs(h)[0], ["set", "example-org/tools", "acct-a"]);
  assert.equal(v.ruleInput.value(), "");
});

test("주의 줄이나 실패는 눈에 띄게, 도구가 없으면 설치 안내를 보여 준다", async () => {
  let h = fake({ reply: (a) => a[0] === "set" ? { code: 0, stdout: "규칙: x/* -> acct-c", stderr: "주의: acct-c 는 로그인돼 있지 않습니다" } : base(a) });
  let cx = cxFake();
  const v = new Accounts();
  v.init({}, cx);
  await cx.settle();
  v.change(cx, ["set", "x/*", "acct-c"]);
  await cx.settle();
  assert.equal(v.note.bad, true);
  assert.match(v.note.text, /주의:/);

  h = fake({ reply: () => ({ code: 1, stdout: "", stderr: "Error: Cannot find module '/app/gh-account/gh-account.cjs'" }) });
  cx = cxFake();
  const w = new Accounts();
  w.init({}, cx);
  await cx.settle();
  assert.equal(w.missing, true);
  assert.equal(cliArgs(h).length, 1); // gh-account 는 shell-path 한 번만
  w.render(cx);
  assert.ok(h.texts.some((s) => s.includes("--add gh-accounts")));
});

test("설치: 바뀔 것을 먼저 읽어 보여 주고, 확인을 눌러야 설치한다. 다른 파일이 있으면 설치 단추가 듣지 않는다", async () => {
  const PLAN = { supported: true, binDir: "/h/.local/bin", files: [], blocked: [], lines: ["설치 폴더: /h/.local/bin", "  새로 만듦: /h/.local/bin/gh"] };
  let plan = PLAN;
  const { h, cx, v } = await open({ reply: (a) => base(a) ?? (a[1] === "--dry-run" ? ok(plan) : ok("설치: /h/.local/bin 에 gh")) });
  v.render(cx);
  h.calls.length = 0;
  h.clicks["inst-install"]({}, cx);
  await cx.settle();
  assert.deepEqual(changes(h), [["install", "--dry-run", "--json"]]);
  assert.equal(v.plan.kind, "install");
  h.texts.length = 0;
  v.render(cx);
  assert.ok(h.texts.includes("  새로 만듦: /h/.local/bin/gh"));
  h.clicks["plan-cancel"]({}, cx);
  assert.equal(v.plan, null);
  assert.deepEqual(changes(h), [["install", "--dry-run", "--json"]]);

  plan = { ...PLAN, blocked: ["/h/.local/bin/gh"] };
  v.render(cx);
  h.clicks["inst-install"]({}, cx);
  await cx.settle();
  v.render(cx);
  h.clicks["plan-go"]({}, cx);
  await cx.settle();
  assert.ok(!changes(h).some((a) => a[0] === "install" && a.length === 1), "막힌 계획은 설치하지 않는다");

  plan = PLAN;
  v.plan = null;
  v.render(cx);
  h.clicks["inst-install"]({}, cx);
  await cx.settle();
  v.render(cx);
  h.calls.length = 0;
  h.clicks["plan-go"]({}, cx);
  await cx.settle();
  assert.deepEqual(changes(h), [["install"]]);
  assert.ok(cliArgs(h).some((a) => a[0] === "status"), "설치 뒤 다시 읽는다");
  assert.equal(v.plan, null);
  assert.equal(v.note.bad, false);

  h.calls.length = 0;
  v.render(cx);
  h.clicks["inst-uninstall"]({}, cx);
  await cx.settle();
  assert.equal(v.plan.kind, "uninstall");
  v.render(cx);
  h.clicks["plan-go"]({}, cx);
  await cx.settle();
  assert.deepEqual(changes(h), [["uninstall", "--dry-run", "--json"], ["uninstall"]]);
});

test("설치 안 됨: 상태와 설치 단추만 보이고 되돌리기 단추는 없다", async () => {
  const { h, cx, v } = await open({ reply: (a) => a[0] === "status" ? ok({ ...STATUS, installed: false, block: false, binDir: null }) : base(a) });
  v.render(cx);
  assert.ok(h.texts.some((s) => s.startsWith("설치 안 됨")));
  assert.ok(h.clicks["inst-install"]);
  assert.equal(h.clicks["inst-uninstall"], undefined);
});

test("이 저장소는 어느 계정?: 고른 폴더나 적은 owner/repo 를 check 로 보고, 접속 시험은 --test 를 붙인다", async () => {
  const CHECK = { repo: "example-org/app", dir: "/w/app", remote: "https://github.com/example-org/app.git", mapOk: true, error: null,
    account: "acct-b", by: "rule", match: "example-org/*", active: "acct-a", accounts: ["acct-a", "acct-b"], loggedIn: true, installed: true, wrapperFirst: true,
    gh: { account: "acct-b", how: "mapped" }, push: { account: "acct-b", how: "mapped" },
    identity: { name: "Person B", email: "user@example.com", how: "mapped", account: "acct-b", origin: null }, warn: [], test: null };
  const { h, cx, v } = await open({ reply: (a) => base(a) ?? (a[0] === "check"
    ? ok(a.includes("--test") ? { ...CHECK, test: { ok: true, login: "acct-b", access: "push" } } : CHECK) : undefined) });
  const items = v.targetItems();
  assert.deepEqual(items.map((i) => i.label), ["app (스페이스 폴더)", "example-org/app", "acct-a/notes"]);
  h.calls.length = 0;
  v.pickTarget(cx, items[0]);
  await cx.settle();
  assert.deepEqual(changes(h), [["check", "/w/app", "--json"]]);
  h.texts.length = 0;
  v.render(cx);
  for (const s of ["example-org/app", "acct-b", "Person B <user@example.com>", "매핑 계정 토큰", "acct-b 계정의 신원"]) assert.ok(h.texts.includes(s), s);
  h.clicks["chk-test"]({}, cx);
  await cx.settle();
  assert.deepEqual(changes(h).pop(), ["check", "/w/app", "--json", "--test"]);
  h.texts.length = 0;
  v.render(cx);
  assert.ok(h.texts.some((s) => s.startsWith("접속 시험 성공 · acct-b 계정으로 접속 · push 가능")));

  h.calls.length = 0;
  v.targetInput.set_value("example-org/other");
  v.typedTarget(cx);
  await cx.settle();
  v.targetInput.set_value("~/work/app");
  v.typedTarget(cx);
  await cx.settle();
  assert.deepEqual(changes(h), [["check", "-R", "example-org/other", "--json"], ["check", "~/work/app", "--json"]]);
});

test("계정 추가: 확인 카드를 거쳐 시작하고, 코드를 보여 준 뒤 끝나면 더한 계정과 되돌린 결과를 알린다", async () => {
  let st = { state: "none" };
  const { h, cx, v } = await open({ reply: (a) => a[0] === "login" && a[1] === "status" ? ok(st)
    : a[0] === "login" && a[1] === "start" ? (st = { state: "starting", prev: "acct-a" }, ok({ ok: true, login: st }))
    : base(a) ?? ok("") });
  v.render(cx);
  h.calls.length = 0;
  h.clicks["login-add"]({}, cx);
  assert.equal(v.loginAsk, true);
  assert.equal(changes(h).length, 0, "확인 전에는 아무것도 부르지 않는다");
  h.texts.length = 0;
  v.render(cx);
  assert.ok(h.texts.some((s) => s.includes("원래 활성 계정(acct-a)으로 한 번 되돌립니다")));
  assert.ok(h.texts.some((s) => s.includes("다른 세션이 gh 명령이나 git push 를 하는 중이면 누르지 마세요")));
  h.clicks["login-go"]({}, cx);
  await cx.settle();
  assert.deepEqual(changes(h), [["login", "start", "--json"]]);
  assert.equal(v.login.state, "starting");

  st = { state: "waiting", prev: "acct-a", pid: 42, code: "ABCD-1234", url: "https://github.com/login/device" };
  cx.tick(2000);
  await cx.settle();
  assert.equal(v.login.code, "ABCD-1234");
  h.texts.length = 0;
  v.render(cx);
  assert.ok(h.texts.includes("ABCD-1234"));
  h.calls.length = 0;
  h.clicks["login-copy"]({}, cx);
  h.clicks["login-open"]({}, cx);
  assert.deepEqual(h.calls.map((c) => c[0]), ["sh", "open"]);
  assert.equal(h.calls[0][4], "ABCD-1234");
  assert.deepEqual(h.calls[1], ["open", "https://github.com/login/device"]);

  st = { state: "done", prev: "acct-a", added: "acct-c", restored: true, switched: true, message: null };
  h.calls.length = 0;
  cx.tick(2000);
  await cx.settle();
  assert.equal(v.login, null);
  assert.deepEqual(v.note, { text: "acct-c 계정을 더했습니다. gh 활성 계정은 acct-a 그대로입니다.", bad: false });
  assert.ok(cliArgs(h).some((a) => a[0] === "list"), "끝나면 계정 목록을 다시 읽는다");
  h.calls.length = 0;
  cx.tick(2000);
  await cx.settle();
  assert.equal(h.calls.length, 0, "진행 중이 아니면 상태를 묻지 않는다");
});

test("계정 추가: 되돌리기 실패·로그인 실패는 붉게 알리고, 패널을 다시 열면 진행 중인 추가를 이어 보여 준다", async () => {
  let st = { state: "waiting", prev: "acct-a", pid: 42, code: "WXYZ-9876", url: null };
  const { h, cx, v } = await open({ reply: (a) => a[0] === "login" && a[1] === "status" ? ok(st) : base(a) ?? ok("") });
  assert.equal(v.login.code, "WXYZ-9876");
  v.render(cx);
  h.calls.length = 0;
  h.clicks["login-cancel"]({}, cx);
  await cx.settle();
  assert.deepEqual(changes(h), [["login", "cancel"]]);
  st = { state: "done", prev: "acct-a", added: "acct-c", restored: false, switched: false, message: "gh 활성 계정을 acct-a(으)로 되돌리지 못했습니다." };
  cx.tick(2000);
  await cx.settle();
  assert.equal(v.note.bad, true);
  assert.match(v.note.text, /되돌리지 못했습니다/);

  st = { state: "waiting", prev: "acct-a", pid: 42, code: "WXYZ-9876" };
  v.login = st;
  st = { state: "failed", message: "gh auth login 이 실패했습니다: denied" };
  cx.tick(2000);
  await cx.settle();
  assert.deepEqual(v.note, { text: "gh auth login 이 실패했습니다: denied", bad: true });
});

// ---- Claude 계정 ----
const claudeChanges = (h) => claudeArgs(h).filter((a) => !["list", "status"].includes(a[0]) && !(a[0] === "login" && a[1] === "status"));

test("Claude 계정: 목록·로그인 여부·사용량을 보여 주고, 지금 세션은 그대로라는 안내를 적는다", async () => {
  const { h, cx, v } = await open();
  assert.deepEqual(claudeArgs(h).slice(0, 2), [["list"], ["login", "status"]]);
  v.render(cx);
  for (const s of ["Claude 계정", "기본 계정", "회사", "예비", "새 세션에 사용", "로그인 안 됨", "사용량 5h 12%", "폴더 work"]) assert.ok(h.texts.includes(s), s);
  assert.ok(h.texts.some((s) => s.includes("지금 돌고 있는 세션은 그대로")));
  assert.ok(h.texts.some((s) => s.includes("한도가 차도 저절로 바꾸지 않습니다")));
});

test("Claude 계정: 로그인 여부를 모르는 계정만 status 로 확인한 뒤 다시 읽는다", async () => {
  let n = 0;
  const { h } = await open({ claude: (a) => {
    if (a[0] === "list") { n += 1; const l = JSON.parse(JSON.stringify(CLIST)); if (n === 1) l.accounts[1].status = null; return ok(l); }
    return claudeBase(a);
  } });
  assert.deepEqual(claudeArgs(h).filter((a) => a[0] === "status"), [["status", "--id", "work"]]);
  assert.equal(claudeArgs(h).filter((a) => a[0] === "list").length, 2);
});

test("Claude 계정: 새 세션에 쓸 계정을 고르면 select 로 가고, 이미 고른 계정은 부르지 않는다", async () => {
  const { h, cx, v } = await open();
  v.render(cx);
  h.clicks["cl-pick-default"]({}, cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h), []);
  h.clicks["cl-pick-work"]({}, cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h), [["select", "--id", "work"]]);
  assert.match(v.note.text, /새로 여는 세션부터/);
  v.cl.accounts[0].selected = false;
  v.render(cx);
  h.clicks["cl-pick-default"]({}, cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h).at(-1), ["select"]);
});

test("Claude 계정: 계정 추가는 이름을 받아 add 한 뒤 바로 로그인을 시작하고, 이름이 비면 부르지 않는다", async () => {
  let started = false;
  const { h, cx, v } = await open({ claude: (a) => {
    if (a[0] === "add") return ok({ ok: true, id: "new", label: "새계정" });
    if (a[0] === "login" && a[1] === "start") { started = true; return ok({ ok: true, login: { id: "new", label: "새계정", state: "starting", url: null } }); }
    if (a[0] === "login" && a[1] === "status") return ok(started ? { state: "starting", id: "new", label: "새계정", url: null } : { state: "none" });
    return claudeBase(a);
  } });
  v.render(cx);
  h.clicks["cl-add"]({}, cx);
  assert.equal(v.clAsk, true);
  v.addClaude(cx);
  assert.deepEqual(claudeChanges(h), []);
  v.clInput.set_value("  새계정  ");
  v.addClaude(cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h), [["add", "--label", "새계정"], ["login", "start", "--id", "new"]]);
  assert.equal(v.clAsk, false);
  assert.equal(v.clLogin.state, "starting");
});

test("Claude 계정: 계정 추가… 를 누르면 이름 칸이 계정 줄보다 앞(제목 바로 아래)에 그려지고 이름 칸에 글자 입력이 간다 — 목록 맨 끝에 그려져 안 보이던 문제(#126)", async () => {
  const { h, cx, v } = await open({});
  v.render(cx);
  assert.equal(h.texts.includes("Claude 계정 추가"), false);
  assert.equal(h.texts.includes("계정 추가…"), true);
  h.clicks["cl-add"]({}, cx);
  cx.fireAfter();
  assert.equal(h.focused.length, 1, "이름 칸에 포커스를 요청한다");
  h.texts.length = 0;
  v.render(cx);
  const at = (s) => h.texts.indexOf(s);
  const rows = (v.cl.accounts ?? []).map((a) => h.texts.indexOf(a.label ?? "기본 계정", at("Claude 계정"))).filter((i) => i >= 0); // Claude 칸 안에서만 센다(위쪽 gh 칸에도 비슷한 글자가 있다)
  assert.ok(rows.length > 0, "계정 줄이 그려진다");
  assert.ok(at("Claude 계정") >= 0 && at("Claude 계정 추가") > at("Claude 계정"), "제목 다음에 이름 카드");
  for (const i of rows) assert.ok(at("Claude 계정 추가") < i, "이름 카드가 모든 계정 줄보다 앞이다");
});

test("Claude 계정: 진행 중에는 버튼이 왜 꺼졌는지 글자로 보이고(추가 중… / 로그인 중…), 취소하면 다시 켜진다", async () => {
  const { h, cx, v } = await open({});
  v.render(cx);
  const seen = [];
  const orig = v.button.bind(v);
  v.button = (t, id, label, ...r) => { if (id === "cl-add") seen.push(label); return orig(t, id, label, ...r); };
  v.render(cx);
  h.clicks["cl-add"]({}, cx);
  v.render(cx);
  h.clicks["cl-add-no"]({}, cx);
  assert.equal(v.clAsk, false);
  v.render(cx);
  assert.deepEqual(seen, ["계정 추가…", "추가 중…", "계정 추가…"]);
  v.clLogin = { id: "x", label: "x", state: "starting", url: null };
  v.render(cx);
  assert.equal(seen.at(-1), "로그인 중…");
});

test("Claude 계정 규칙: 규칙 줄(대상·계정)과 안내를 보여 주고, 지우기·계정 바꾸기는 rule 명령으로 간다", async () => {
  const withRules = { ...CLIST, rules: [{ path: "/w/app", account: "work" }, { repo: "acme/tools", account: "default" }, { repo: "ghost", account: "gone" }] };
  const { h, cx, v } = await open({ claude: (a) => a[0] === "list" ? ok(withRules) : claudeBase(a) });
  v.render(cx);
  for (const s of ["Claude 계정 규칙", "/w/app", "acme/tools", "회사", "기본 계정"]) assert.ok(h.texts.includes(s), s);
  assert.ok(h.texts.some((s) => s.includes("이 폴더나 저장소에서 여는 새 세션은 고른 계정으로 엽니다")));
  h.clicks["cl-rule-del-0"]({}, cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h), [["rule", "remove", "--path", "/w/app"]]);
  h.clicks["cl-rule-del-1"]({}, cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h).at(-1), ["rule", "remove", "--repo", "acme/tools"]);
  v.dd = "cl-rule-acct-1";
  v.render(cx);
  h.clicks["cl-rule-acct-1-i1"]({}, cx);   // 열린 계정 목록에서 회사를 고르면 같은 대상으로 rule add 가 다시 간다
  await cx.settle();
  assert.deepEqual(claudeChanges(h).at(-1), ["rule", "add", "--repo", "acme/tools", "--account", "work"]);
});

test("Claude 계정 규칙: 추가는 경로면 --path, 아니면 --repo 로 보내고, 대상·계정이 비면 부르지 않는다", async () => {
  const { h, cx, v } = await open({});
  v.render(cx);
  v.addClaudeRule(cx);
  assert.deepEqual(claudeChanges(h), []);
  v.clRuleInput.set_value("~/work/app");
  v.addClaudeRule(cx);
  assert.deepEqual(claudeChanges(h), [], "계정을 아직 안 골랐다");
  v.clRuleAcct = "work";
  v.addClaudeRule(cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h), [["rule", "add", "--path", "~/work/app", "--account", "work"]]);
  assert.equal(v.clRuleInput.value(), "");
  v.clRuleInput.set_value("Acme/tools");
  v.clRuleAcct = "default";
  v.addClaudeRule(cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h).at(-1), ["rule", "add", "--repo", "Acme/tools", "--account", "default"]);
  assert.deepEqual(["C:\\w", "/a", "~/a"].map((x) => v.clRuleTarget(x)[0]), ["--path", "--path", "--path"]);
  assert.equal(v.clRuleTarget("acme")[0], "--repo");
});

test("오른쪽 여백: 계정 목록은 스크롤바에 컨트롤이 붙지 않게 설정 창 칸들과 같은 오른쪽 여백을 쓴다(#126)", async () => {
  const { h, cx, v } = await open({});
  v.render(cx);
  assert.equal(h.pr["acct-list"] + 8, 24, "목록 오른쪽 16 + 줄 안쪽 8 = 컨트롤이 바깥에서 24");
});

test("Claude 로그인: 주소가 오면 복사 단추와 시크릿 창 안내를 보이고, 끝나면 성공·같은 계정 경고·실패를 알린다", async () => {
  let st = { state: "waiting", id: "work", label: "회사", url: "https://claude.ai/oauth/authorize?code=true&x=1" };
  const { h, cx, v } = await open({ claude: (a) => (a[0] === "login" && a[1] === "status" ? ok(st) : claudeBase(a)) });
  assert.equal(v.clLogin.url, st.url);
  v.render(cx);
  for (const s of ["회사 계정 로그인 중", "주소 복사", "그만두기", st.url]) assert.ok(h.texts.includes(s), s);
  assert.ok(h.texts.some((s) => s.includes("시크릿 창(Cmd+Shift+N)에서 열기")));
  h.clicks["cl-login-copy"]({}, cx);
  assert.ok(h.calls.some((c) => c[0] === "sh" && c[c.length - 1] === st.url));
  const finish = async (x) => { st = x; cx.tick(2000); await cx.settle(); };
  await finish({ state: "done", id: "work", label: "회사", duplicate: true, message: "이미 등록된 계정과 같음: 같은 Claude 계정을 또 로그인했습니다." });
  assert.equal(v.clLogin, null);
  assert.equal(v.note.bad, true);
  assert.match(v.note.text, /성공했습니다.*이미 등록된 계정과 같음/);
  st = { state: "waiting", id: "work", label: "회사", url: "https://x/y" }; v.clLogin = st;
  await finish({ state: "done", id: "work", label: "회사", duplicate: false, message: null });
  assert.deepEqual([v.note.bad, v.note.text], [false, "회사 로그인에 성공했습니다."]);
  v.clLogin = { state: "waiting", id: "work", label: "회사", url: "https://x/y" };
  await finish({ state: "failed", id: "work", label: "회사", message: "로그인에 실패했습니다." });
  assert.equal(v.note.bad, true);
  assert.match(v.note.text, /실패/);
});

test("Claude 계정: 로그아웃·목록에서 빼기는 확인 카드를 거치고, 폴더를 지운다는 말은 하지 않는다", async () => {
  const { h, cx, v } = await open();
  v.render(cx);
  h.clicks["cl-logout-work"]({}, cx);
  h.texts.length = 0;
  v.render(cx);
  assert.ok(h.texts.includes("회사 계정을 로그아웃할까요?"));
  assert.deepEqual(claudeChanges(h), []);
  h.clicks["cl-confirm-go"]({}, cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h), [["logout", "--id", "work"]]);
  h.clicks["cl-remove-spare"]({}, cx);
  h.texts.length = 0;
  v.render(cx);
  assert.ok(h.texts.some((s) => s.includes("계정 폴더는 디스크에 그대로 둡니다")));
  h.clicks["cl-confirm-go"]({}, cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h).at(-1), ["remove", "--id", "spare"]);
  // 기본 계정에는 로그아웃·빼기 단추가 없다.
  assert.ok(!("cl-logout-default" in h.clicks) && !("cl-remove-default" in h.clicks));
});

test("Claude 계정: 도구 파일이 없으면 설치 안내, 로그인 안 된 계정에는 로그인 단추", async () => {
  const { h, cx, v } = await open({ claude: () => ({ code: 1, stdout: "", stderr: "Error: Cannot find module '/app/claude-account.cjs'" }) });
  assert.equal(v.clMissing, true);
  v.render(cx);
  assert.ok(h.texts.some((s) => s.includes("claude-account.cjs") && s.includes("--add gh-accounts")));
  const o = await open();
  o.v.render(o.cx);
  o.h.clicks["cl-login-spare"]({}, o.cx);
  await o.cx.settle();
  assert.deepEqual(claudeChanges(o.h), [["login", "start", "--id", "spare"]]);
});

test("Claude 계정: 고른 계정이 아직 로그인되지 않았다면 select 뒤에 경고를 함께 보여 준다", async () => {
  const warn = "아직 로그인되지 않은 계정입니다. 새 세션이 로그인 화면에서 멈출 수 있습니다.";
  const { h, cx, v } = await open({ claude: (a) => (a[0] === "select" ? ok({ ok: true, selected: "spare", warning: warn }) : claudeBase(a)) });
  v.render(cx);
  h.clicks["cl-pick-spare"]({}, cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h), [["select", "--id", "spare"]]);
  assert.ok(v.note.text.includes(warn));
  assert.equal(v.note.bad, true);
});

test("Claude 계정: Windows 에서는 새 세션 선택·계정 추가·로그인을 막고 안내 문구를 보인다(기본 계정으로 되돌리기만 된다)", async () => {
  const note = "Windows에서는 아직 지원하지 않습니다(이슈 #121 후속)";
  const { h, cx, v } = await open({ platform: "windows" });
  v.render(cx);
  assert.ok(h.texts.some((s) => s.includes(note)));
  h.clicks["cl-pick-work"]({}, cx);
  h.clicks["cl-add"]?.({}, cx);
  h.clicks["cl-login-spare"]?.({}, cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h), []);
  v.addClaude(cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h), []);
  assert.equal(v.note.text, note);
  v.cl.accounts[0].selected = false;
  v.render(cx);
  h.clicks["cl-pick-default"]({}, cx);
  await cx.settle();
  assert.deepEqual(claudeChanges(h).at(-1), ["select"]);
});

// ---- Codex 계정·Antigravity 로그인(agent-account CLI) ----
const agentChanges = (h, kind) => agentArgs(h, kind).filter((a) => !["list", "status"].includes(a[0]) && !(a[0] === "login" && a[1] === "status"));

test("Codex 계정: 목록·로그인 여부·규칙 칸을 보여 주고, 고르기·로그아웃·빼기는 agent-account codex 명령으로 간다", async () => {
  const { h, cx, v } = await open();
  assert.deepEqual(agentArgs(h, "codex").slice(0, 2), [["list"], ["login", "status"]]);
  v.render(cx);
  for (const s of ["Codex 계정", "업무", "폴더 biz-1a2b3c", "로그인됨 · chatgpt", "Codex 계정 규칙"]) assert.ok(h.texts.includes(s), s);
  h.clicks["cx-pick-biz-1a2b3c"]({}, cx);
  await cx.settle();
  assert.deepEqual(agentChanges(h, "codex"), [["select", "--id", "biz-1a2b3c"]]);
  assert.match(v.note.text, /새로 여는 Codex 세션부터/);
  v.render(cx);
  h.clicks["cx-remove-biz-1a2b3c"]({}, cx);
  v.render(cx);
  h.clicks["cx-confirm-go"]({}, cx);
  await cx.settle();
  assert.deepEqual(agentChanges(h, "codex").at(-1), ["remove", "--id", "biz-1a2b3c"]);
  assert.deepEqual(agentChanges(h, "antigravity"), [], "Codex 일은 Antigravity 를 부르지 않는다");
});

test("Codex 계정: 추가는 이름을 받아 add 한 뒤 로그인을 시작하고, 로그인 카드는 주소 복사·터미널 보기·그만두기를 준다", async () => {
  let started = false;
  const login = { kind: "codex", id: "n-1", label: "새계정", terminal: "w1:t9", state: "waiting", url: "https://auth.openai.com/oauth/authorize?x=1", screen: null };
  const { h, cx, v } = await open({ agent: (a) => {
    if (a[0] === "codex" && a[1] === "add") return ok({ ok: true, id: "n-1", label: "새계정" });
    if (a[0] === "codex" && a[1] === "login" && a[2] === "start") { started = true; return ok({ ok: true, login }); }
    if (a[0] === "codex" && a[1] === "login" && a[2] === "status") return ok(started ? login : { state: "none" });
    return agentBase(a);
  } });
  v.render(cx);
  h.clicks["cx-add"]({}, cx);
  assert.equal(v.ag.codex.ask, true);
  v.ag.codex.input.set_value(" 새계정 ");
  v.addCodex(cx);
  await cx.settle();
  assert.deepEqual(agentChanges(h, "codex"), [["add", "--label", "새계정"], ["login", "start", "--id", "n-1"]]);
  assert.equal(v.ag.codex.login.state, "waiting");
  h.texts.length = 0;
  v.render(cx);
  assert.ok(h.texts.includes("새계정 계정 로그인 중"));
  assert.ok(h.texts.includes(login.url));
  h.clicks["codex-login-show"]({}, cx);
  assert.deepEqual(h.runs.at(-1), ["terminal.peek", { terminal: "w1:t9" }]);
  h.clicks["codex-login-cancel"]({}, cx);
  await cx.settle();
  assert.deepEqual(agentChanges(h, "codex").at(-1), ["login", "cancel"]);
});

test("Codex 계정: 로그인 폴링이 끝(done)을 보면 카드를 닫고 성공을 알린다", async () => {
  let state = "waiting";
  const { cx, v } = await open({ agent: (a) => a[0] === "codex" && a[1] === "login" && a[2] === "status" ? ok({ state, label: "업무", terminal: "t" }) : agentBase(a) });
  assert.equal(v.ag.codex.login.state, "waiting");
  state = "done";
  cx.tick(2000);
  await cx.settle();
  assert.equal(v.ag.codex.login, null);
  assert.match(v.note.text, /업무 로그인에 성공했습니다/);
});

test("Antigravity: 로그인 안 됨이면 로그인·코드로 로그인 단추, 로그인은 브라우저 안내 카드, 코드로 로그인은 --device 를 붙이고 터미널 보기를 준다", async () => {
  const login = { kind: "antigravity", terminal: "w1:g1", state: "starting", label: "Antigravity", device: false };
  const { h, cx, v } = await open({ agent: (a) => {
    if (a[0] === "antigravity" && a[1] === "login" && a[2] === "start") return ok({ ok: true, login: { ...login, device: a.includes("--device") } });
    return agentBase(a);
  } });
  v.render(cx);
  for (const s of ["Antigravity", "로그인 안 됨", GLIST.note]) assert.ok(h.texts.includes(s), s);
  assert.ok(h.clicks["ag-login"] && h.clicks["ag-login-code"]);
  assert.ok(!h.clicks["ag-switch"] && !h.clicks["ag-logout"], "로그아웃 단추는 로그인됨일 때만");
  h.clicks["ag-login"]({}, cx);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(agentChanges(h, "antigravity"), [["login", "start"]]);
  h.texts.length = 0;
  v.render(cx);
  assert.ok(h.texts.includes("Antigravity 로그인 중"));
  assert.ok(h.texts.some((x) => x.includes("열린 브라우저에서 쓸 Google 계정")));
  assert.match(v.note.text, /열린 브라우저에서 Google 로그인을 끝내세요/);
  const other = await open({ agent: (a) => (a[0] === "antigravity" && a[1] === "login" && a[2] === "start" ? ok({ ok: true, login: { ...login, device: true } }) : agentBase(a)) });
  other.v.render(other.cx);
  other.h.clicks["ag-login-code"]({}, other.cx);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(agentChanges(other.h, "antigravity"), [["login", "start", "--device"]]);
  other.h.texts.length = 0;
  other.v.render(other.cx);
  assert.ok(!other.h.texts.some((x) => x.includes("열린 브라우저에서 쓸 Google 계정")), "코드 로그인은 주소를 기다린다");
});

test("Antigravity: 로그인됨이면 다른 계정으로·로그아웃 단추가 확인 카드를 거쳐 login start --switch / logout 으로 가고, 취소하면 아무것도 부르지 않는다", async () => {
  const mk = () => open({ agent: (a) => {
    if (a[0] === "antigravity" && a[1] === "list") return ok(alist(true));
    if (a[0] === "antigravity" && a[1] === "login" && a[2] === "start") return ok({ ok: true, login: { kind: "antigravity", terminal: "w1:g1", state: "starting", label: "Antigravity" } });
    return agentBase(a);
  } });
  const { h, cx, v } = await mk();
  v.render(cx);
  assert.ok(h.texts.includes("로그인됨 · google"));
  assert.ok(h.clicks["ag-switch"] && h.clicks["ag-logout"]);
  assert.ok(!h.clicks["ag-login"] && !h.clicks["ag-login-code"]);
  h.clicks["ag-logout"]({}, cx);
  h.texts.length = 0; v.render(cx);
  assert.ok(h.texts.includes("Antigravity에서 로그아웃할까요?"));
  h.clicks["ag-confirm-no"]({}, cx);
  await cx.settle();
  assert.deepEqual(agentChanges(h, "antigravity"), [], "취소");
  v.render(cx);
  h.clicks["ag-switch"]({}, cx);
  h.texts.length = 0; v.render(cx);
  assert.ok(h.texts.includes("다른 Google 계정으로 바꿀까요?"));
  h.clicks["ag-confirm-go"]({}, cx);
  await cx.settle();
  assert.deepEqual(agentChanges(h, "antigravity"), [["login", "start", "--switch"]]);
  const lo = await mk();
  lo.v.render(lo.cx);
  lo.h.clicks["ag-logout"]({}, lo.cx);
  lo.v.render(lo.cx);
  lo.h.clicks["ag-confirm-go"]({}, lo.cx);
  await lo.cx.settle();
  assert.deepEqual(agentChanges(lo.h, "antigravity"), [["logout"]]);
});

test("Codex 계정: Windows 에서는 추가·고르기·로그인을 막고 안내만 한다", async () => {
  const { h, cx, v } = await open({ platform: "windows" });
  v.render(cx);
  h.clicks["cx-pick-biz-1a2b3c"]({}, cx);
  v.addCodex(cx);
  await cx.settle();
  assert.deepEqual(agentChanges(h, "codex"), []);
  assert.ok(h.texts.filter((s) => s === "Windows에서는 아직 지원하지 않습니다(이슈 #121 후속)").length >= 2);
});

test("입력 중 주기 갱신: 계정 이름 칸에 포커스가 있을 때 갱신이 끝나 다시 그려도 포커스를 되돌린다(Codex·Claude 공통)", async () => {
  const { h, cx, v } = await open({});
  v.render(cx);
  h.clicks["cx-add"]({}, cx);
  cx.fireAfter();
  v.focusKey = v.ag.codex.input;
  h.focused.length = 0;
  cx.tick(60000);
  await cx.settle();
  v.focusKey = null; // 다시 그리며 칸이 새로 만들어져 blur 가 온 상황
  cx.fireAfter();
  assert.ok(h.focused.length > 0, "갱신 뒤 이름 칸 포커스를 다시 요청한다");
  v.focusKey = null;
  h.focused.length = 0;
  cx.tick(60000);
  await cx.settle();
  cx.fireAfter();
  assert.equal(h.focused.length, 0, "입력 중이 아니면 포커스를 건드리지 않는다");
});

test("계정 이름 칸이 키보드를 가진 동안 받은함이 가져가지 않게 kb.overlay 로 알리고, 칸을 떠나거나 창을 닫으면 지운다", async () => {
  const { h, cx, v } = await open({});
  v.render(cx);
  h.clicks["cx-add"]({}, cx);
  const st = v.ag.codex.input;
  st.fire("focus", cx);
  assert.equal(h.store["kb.overlay"]?.who, "gh-accounts");
  st.fire("blur", cx);
  assert.equal(h.store["kb.overlay"], null);
  st.fire("focus", cx);
  await v.close();
  assert.equal(h.store["kb.overlay"], null);
  h.store["kb.overlay"] = { who: "settings", at: 1 };
  await v.close();
  assert.equal(h.store["kb.overlay"]?.who, "settings", "다른 창의 표시는 건드리지 않는다");
});

test("드롭다운이 열린 동안에도 kb.overlay 로 알려 받은함이 키보드를 가져가 목록을 닫지 않게 한다", async () => {
  const { h, cx, v } = await open({});
  v.render(cx);
  v.dropdown({}, "dd-x", { items: [{ value: "a", label: "A" }], value: "a" });
  h.openChange(true, cx);
  assert.equal(h.store?.["kb.overlay"]?.who, "gh-accounts");
  h.openChange(false, cx);
  assert.equal(h.store["kb.overlay"], null);
});
