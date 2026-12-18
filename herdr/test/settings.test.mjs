// node --test herdr/test/settings.test.mjs
// 설정 창(settings/main.js)은 Herdr 전용 모듈을 불러오므로 호출을 기록하는 가짜 모듈로 바꿔 불러오기·그리기·누르기를 시험한다. 화면 모양은 보지 않는다.
import { register } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const stub = "const h = () => globalThis.__herdr;" +
  "const el = () => { let id = null; const p = new Proxy({}, { get: (_t, k) => (...a) => {" +
  "  if (k === 'when') { if (a[0]) a[1](p); return p; }" +
  "  if (k === 'id') id = a[0];" +
  "  if (k === 'on_click' && id) h().clicks[id] = a[0];" +
  "  if ((k === 'pr' || k === 'mr') && id) h().pr[id] = a[0];" +
  "  if (k === 'child' || k === 'children') h().texts.push(...[].concat(a[0]).filter((x) => typeof x === 'string'));" +
  "  return p; } }); return p; };" +
  "export const View = class {}; export const div = el; export const svg = el; export const v_flex = el; export const h_flex = el;" +
  "export const InputState = { new: (o) => ({ v: String(o?.value ?? ''), placeholder: o?.placeholder, value() { return this.v; }, set_value(x) { this.v = String(x); }, on() {} }) };" +
  "export const Input = { new: () => el() };" +
  "export const Popover = { new: () => el() };" +
  "export const theme = () => ({});" +
  "export const props = () => h().props;" +
  "export const appHome = () => '/app';" +
  "export const shared = (k) => h().shared[k];" +
  "export const setShared = (k, v) => { h().shared[k] = v; };" +
  "export const openOverlay = (o) => { h().opened.push(o); };" +
  "export const closeOverlay = (id) => { h().closed.push(id); };" +
  "export const readTextFile = async (p) => (h().files[p] ?? null);" +
  "export const exec = async (c, a, o) => { h().execs.push({ c, a, o }); const r = h().execResult; return typeof r === 'function' ? r(c, a) : (r ?? { code: 0, stdout: '', stderr: '' }); };" +
  "export const settings = () => { const s = h().settings; if (s === 'boom') throw new Error('x'); return s ?? {}; };" +
  "export const window = () => ({ platform: h().platform ?? 'macos' });";
const hooks = `data:text/javascript,${encodeURIComponent(`
export async function resolve(s, c, n) { return ["gpui-kit","gpui-base","herdr"].includes(s) ? { url: "stub:" + s, shortCircuit: true } : n(s, c); }
export async function load(u, c, n) { return u.startsWith("stub:") ? { format: "module", source: ${JSON.stringify(stub)}, shortCircuit: true } : n(u, c); }
`)}`;
register(hooks);
const { default: Settings } = await import("../mods/settings/main.js");
const inst = createRequire(import.meta.url)("../install.cjs");

const SRC = { settings: fs.readFileSync(new URL("../mods/settings/main.js", import.meta.url), "utf8"), tabs: fs.readFileSync(new URL("../mods/tabs-mine/main.js", import.meta.url), "utf8") };
const block = (s) => s.match(/\/\/ settings-window:begin\n[\s\S]*?\/\/ settings-window:end/)?.[0];

function fake(over = {}) {
  globalThis.__herdr = { props: {}, shared: {}, opened: [], closed: [], clicks: {}, texts: [], pr: {}, files: {}, execs: [], ...over };
  return globalThis.__herdr;
}
const cx = () => { const c = { notified: 0, clip: [], timers: [], notify() { this.notified++; }, write_to_clipboard(t) { this.clip.push(t); }, stop_propagation() {} }; c.timer = { every: (ms, fn) => c.timers.push({ ms, fn }) }; return c; };
const make = (part, extra = {}, over = {}) => {
  const h = fake({ props: { part, ...extra }, ...over });
  const v = new Settings();
  const c = cx();
  v.init(h.props, c);
  v.render(c);
  return { h, v, c };
};

test("설정 창 모양 블록은 tabs-mine과 settings에 똑같이 들어 있다", () => {
  assert.ok(block(SRC.settings), "settings");
  assert.equal(block(SRC.tabs), block(SRC.settings));
});

test("설정 창은 키 하나, 제목 줄·칸 목록·내용 블록으로 이뤄지고 모르는 칸은 GitHub로 간다", () => {
  // 블록 안의 settingsWindow를 꺼내 쓴다.
  const code = block(SRC.settings).replace(/^\/\/.*$/gm, "");
  const settingsWindow = new Function(`${code}\nreturn settingsWindow;`)();
  for (const [section, body] of [["accounts", { mod: "gh-accounts" }], ["github", { mod: "gh-accounts" }], ["mods", { mod: "settings", props: { part: "mods" } }], ["rules", { mod: "settings", props: { part: "rules" } }], ["fontsize", { mod: "settings", props: { part: "fontsize" } }], ["resources", { mod: "settings", props: { part: "resources" } }], ["agentcli", { mod: "settings", props: { part: "agentcli" } }], ["update", { mod: "settings", props: { part: "update" } }], ["nope", { mod: "gh-accounts" }], [undefined, { mod: "gh-accounts" }]]) {
    const w = settingsWindow(section);
    assert.equal(w.kind, "window");
    assert.equal(w.key, "settings");
    const [bar, main] = w.layout.children;
    assert.deepEqual(bar.content, { mod: "settings", props: { part: "bar" } });
    assert.equal(bar.window_drag, true);
    const [nav, wrap] = main.children;
    assert.equal(nav.content.props.part, "nav");
    // 내용 칸 아래에 여백 칸이 있어 마지막 줄이 창 아래에 붙지 않는다
    const [content, pad] = wrap.children;
    assert.deepEqual(content.content, body);
    assert.deepEqual(pad.content, { mod: "settings", props: { part: "pad" } });
    assert.ok(pad.size.px >= 16);
    assert.ok(w.height >= 700);
  }
});

test("제목 줄의 닫기는 이 창의 overlay로 closeOverlay를 부른다", () => {
  const { h, c } = make("bar", { overlay: "ov-1" });
  h.clicks["settings-close"]({}, c);
  assert.deepEqual(h.closed, ["ov-1"]);
});

test("칸 목록: 계정·갱신·모드·규칙·에이전트 CLI·대화 글자 크기·리소스 모니터가 모두 눌러지고 준비 중인 칸은 없다. Claude 계정 줄은 없다(계정 칸에 들어 있다)", () => {
  const { h } = make("nav", { section: "accounts" });
  assert.deepEqual(Object.keys(h.clicks).sort(), ["settings-nav-accounts", "settings-nav-agentcli", "settings-nav-fontsize", "settings-nav-mods", "settings-nav-resources", "settings-nav-rules", "settings-nav-update"]);
  for (const s of ["규칙", "에이전트 CLI", "대화 글자 크기", "계정", "갱신", "모드", "리소스 모니터"]) assert.ok(h.texts.includes(s), s);
  assert.ok(!h.texts.includes("Claude 계정"));
  assert.equal(h.texts.filter((x) => x === "준비 중").length, 0);
  const sections = new Function(`${SRC.settings.match(/const SECTIONS = \[[\s\S]*?\n\];/)[0]}\nreturn SECTIONS;`)();
  assert.ok(!sections.some((x) => x.soon), "준비 중 칸이 남아 있지 않다");
  const acc = sections.find((x) => x.id === "accounts");
  assert.ok(/GitHub/.test(acc.hint) && /Claude/.test(acc.hint), "계정 칸 설명이 GitHub와 Claude를 말한다");
  assert.ok(!sections.some((x) => x.id === "claude"));
});

test("칸을 누르면 마지막 칸을 기억하고 같은 키의 창을 그 칸으로 다시 연다", () => {
  const { h, c } = make("nav", { section: "accounts" });
  h.clicks["settings-nav-mods"]({}, c);
  assert.equal(h.shared["settings.section"], "mods");
  assert.equal(h.opened.length, 1);
  assert.equal(h.opened[0].key, "settings");
  assert.deepEqual(h.opened[0].layout.children[1].children[1].children[0].content, { mod: "settings", props: { part: "mods" } });
});

test("없는 칸은 직접 불러도 창을 열지 않고, 글자 크기 칸은 그 내용으로 연다", () => {
  const { h, v } = make("nav", { section: "accounts" });
  for (const id of ["claude", "없는칸"]) v.open(id);
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.shared, {});
  v.open("fontsize");
  assert.equal(h.shared["settings.section"], "fontsize");
  assert.deepEqual(h.opened[0].layout.children[1].children[1].children[0].content, { mod: "settings", props: { part: "fontsize" } });
});

test("MODS 목록은 install.cjs의 모드·설명·기본 여부와 같다", () => {
  const h = fake();
  const v = new Settings();
  // MODS는 모듈 안에 있으므로 소스에서 꺼낸다.
  const code = SRC.settings.match(/const MODS = \[[\s\S]*?\n\];/)[0];
  const MODS = new Function(`${code}\nreturn MODS;`)();
  assert.deepEqual(MODS.map((m) => m.name), inst.ALL);
  for (const m of MODS) {
    assert.equal(m.desc, inst.MODS[m.name].desc, m.name);
    assert.equal(Boolean(m.core), inst.CORE.includes(m.name), m.name);
  }
  assert.ok(h && v);
});

// 설정 창이 설치기를 읽지 못해 적어 둔 deps와 지울 수 없는 모드가 install.cjs와 어긋나지 않는지 본다.
const pull = (name) => new Function(`${SRC.settings.match(new RegExp(`const ${name} = \\{[\\s\\S]*?\\n\\};`))[0]}\nreturn ${name};`)();
test("설정 창의 deps는 install.cjs의 deps와 같고, 지울 수 없는 모드는 설정 창이 기대는 모드뿐이다", () => {
  const DEPS = pull("DEPS");
  for (const name of inst.ALL) assert.deepEqual(DEPS[name] ?? [], inst.MODS[name].deps, name);
  assert.deepEqual(Object.keys(DEPS).filter((n) => !inst.ALL.includes(n)), []);
  for (const [name, d] of Object.entries(DEPS)) assert.ok(d.length, `${name}: 빈 deps는 적지 않는다`);
  assert.deepEqual(Object.keys(pull("KEEP")).sort(), ["gh-accounts", "settings", "tabs-mine"]);
  // 설치기 쪽에서 지울 수 없게 막힌 모드(tabs-mine·settings·gh-accounts)가 서로 이어져 있다
  assert.ok(inst.MODS["tabs-mine"].deps.includes("settings") && inst.MODS.settings.deps.includes("gh-accounts"));
});

const files = { "/app/mods/tabs-mine/mod.json": "{}", "/app/mods/work/mod.json": "{}", "/app/mods/inbox/mod.json": "{}" };
const REMOTE = (ref) => ({ "/app/mods/settings/.source.json": JSON.stringify({ kind: "remote", ref }) });
const LOCAL = (dir) => ({ "/app/mods/settings/.source.json": JSON.stringify({ kind: "local", dir }), [`${dir}/install.sh`]: "#!/bin/sh", [`${dir}\\install.ps1`]: "param()" });
const RAW = (ref = "main") => `https://raw.githubusercontent.com/xowjd913/agent-mods/${ref}/herdr`;
async function mods(over = {}, extra = REMOTE("main")) {
  const h = fake({ props: { part: "mods" }, files: { ...files, ...extra }, ...over });
  const v = new Settings();
  const c = cx();
  v.init(h.props, c);
  await new Promise((r) => setTimeout(r, 5));
  h.texts.length = 0;
  v.render(c);
  return { h, v, c };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
// 원격 실행의 exec 인자: 셸 조각(a[3])에 브랜치·설치기 인자를 넘긴다. 조각은 curl을 sh에 바로 잇지 않는다.
const remoteArgs = (a, ref, flag, list) => {
  assert.deepEqual([...a.slice(0, 3), ...a.slice(4)], ["HERDR_APP_HOME=/app", "sh", "-c", "sh", ref, flag, list]);
  assert.ok(!/\|\s*sh\b/.test(a[3]), "curl | sh 가 아니다");
  assert.ok(a[3].includes(`${RAW("$ref")}/install.sh`) && a[3].includes(`${RAW()}/install.sh`), "기록된 브랜치를 먼저, 못 받으면 main");
};
const ask = (h, v, c, id) => { h.clicks[id]({}, c); h.texts.length = 0; v.render(c); };

test("모드 칸: 모드 폴더의 mod.json 유무로 설치 여부를 보여 주고, 설정 창이 기대는 모드에만 제거 버튼이 없다", async () => {
  const { h, v } = await mods();
  assert.equal(v.installed["tabs-mine"], true);
  assert.equal(v.installed.usage, undefined);
  assert.equal(v.installed["usage-status"], false);
  assert.ok(h.texts.includes("설치됨") && h.texts.includes("설치 안 됨"));
  // 설치 안 된 모드는 설치, 설치된 추가 모드는 제거, 설정 창을 여는 모드(tabs-mine·settings)는 제거 불가, 나머지 기본 모드는 쓰는 모드가 없을 때만 제거
  assert.ok(h.clicks["mod-add-usage-status"]);
  assert.ok(h.clicks["mod-remove-inbox"]);
  assert.ok(!h.clicks["mod-remove-tabs-mine"]);
  assert.ok(!h.clicks["mod-remove-settings"]);
  assert.ok(h.clicks["mod-remove-work"], "기본 표시여도 쓰는 모드가 없으면 제거할 수 있다");
  assert.ok(h.texts.some((x) => x.includes("제거할 수 없습니다") && x.includes("설정 창을 다시 열 길이 없습니다")));
  assert.ok(!h.texts.includes("기본 모드라 제거하지 않습니다"));
  assert.ok(!h.clicks["mod-copy-inbox"], "돌릴 수 있으면 복사 버튼은 실패했을 때만");
  assert.deepEqual(h.execs, []);
});

test("다른 설치된 모드가 쓰는 모드도 제거 버튼이 있고, 확인에서 쓰는 모드까지 함께 지운다고 알린 뒤 한 번에 지운다", async () => {
  const extra = { ...REMOTE("main"), "/app/mods/prs/mod.json": "{}", "/app/mods/schedules/mod.json": "{}", "/app/mods/wt-menu/mod.json": "{}" };
  const { h, v, c } = await mods({}, extra);
  assert.ok(h.clicks["mod-remove-work"] && h.clicks["mod-remove-wt-menu"] && h.clicks["mod-remove-prs"]);
  assert.ok(!h.texts.some((x) => x.includes("먼저 지우세요")));
  ask(h, v, c, "mod-remove-work");
  assert.ok(h.texts.includes("work을(를) 지우면 이 모드를 쓰는 prs도 함께 지웁니다. 함께 제거할까요? (설치기 출처: 원격 main)"));
  assert.ok(h.texts.includes("함께 제거"));
  assert.deepEqual(h.execs, []);
  h.clicks["mod-remove-no-work"]({}, c);
  ask(h, v, c, "mod-remove-wt-menu");
  assert.ok(h.texts.some((x) => x.startsWith("wt-menu을(를) 지우면 이 모드를 쓰는 work, prs도 함께 지웁니다.")), "쓰는 모드를 모두 적는다");
  for (const m of ["wt-menu", "work", "prs"]) delete h.files[`/app/mods/${m}/mod.json`]; // 설치기가 지운 것처럼
  h.clicks["mod-remove-yes-wt-menu"]({}, c);
  await tick();
  assert.equal(h.execs.length, 1, "설치기는 한 번만 돈다");
  remoteArgs(h.execs[0].a, "main", "--remove", "wt-menu,work,prs");
  assert.equal(v.result["wt-menu"].ok, true);
  assert.match(v.result["wt-menu"].text, /^제거했습니다\(wt-menu, work, prs\)\. 적용하려면 Herdr를 다시 시작하세요/);
});

test("함께 지우기에서 끝난 뒤 하나라도 남으면 남은 모드를 적고 제거했다고 하지 않는다", async () => {
  const { h, v, c } = await mods({}, { ...REMOTE("main"), "/app/mods/prs/mod.json": "{}" });
  delete h.files["/app/mods/work/mod.json"];
  v.run(c, "remove", "work", ["work", "prs"]);
  await tick();
  assert.equal(v.result.work.ok, false);
  assert.match(v.result.work.text, /^제거되지 않았습니다: prs이\(가\) 그대로 있습니다/);
});

test("지울 수 없는 모드(KEEP)가 쓰는 모드는 막고 그 모드 이름을 까닭에 적는다", () => {
  // 지금 deps에서는 KEEP 모드가 KEEP 아닌 모드를 쓰지 않으므로, 같은 함수를 가짜 deps로 돌려 본다.
  const code = ["usersOf", "removePlan"].map((n) => SRC.settings.match(new RegExp(`const ${n} = [\\s\\S]*?\\n\\};`))[0]).join("\n");
  const plan = new Function("MODS", "DEPS", "KEEP", `${code}\nreturn removePlan;`)(
    ["tabs-mine", "lib", "extra", "app"].map((name) => ({ name })),
    { "tabs-mine": ["lib"], app: ["extra"] },
    { "tabs-mine": "설정 창을 여는 버튼이 여기 있습니다" },
  );
  const installed = { "tabs-mine": true, lib: true, extra: true, app: true };
  assert.deepEqual(plan("lib", installed), { users: ["tabs-mine"], keep: "tabs-mine이(가) 이 모드를 씁니다. 설정 창을 여는 버튼이 여기 있습니다" });
  assert.deepEqual(plan("extra", installed), { users: ["app"], keep: null });
  assert.deepEqual(plan("tabs-mine", installed), { users: [], keep: "설정 창을 여는 버튼이 여기 있습니다" });
});

test("settings와 gh-accounts도 설치돼 있으면 제거할 수 없고 까닭을 보여 준다", async () => {
  const extra = { ...REMOTE("main"), "/app/mods/settings/mod.json": "{}", "/app/mods/gh-accounts/mod.json": "{}" };
  const { h } = await mods({}, extra);
  assert.ok(!h.clicks["mod-remove-settings"] && !h.clicks["mod-remove-gh-accounts"] && !h.clicks["mod-remove-tabs-mine"]);
  assert.ok(h.texts.some((x) => x.includes("제거할 수 없습니다") && x.includes("계정 칸")));
});

test("설치기가 쓰는 모드가 있다고 막으면(종료 코드 2) 원시 실패 대신 먼저 지울 모드를 알려 준다", async () => {
  const out = "prs 이(가) work, wt-menu 을(를) 씁니다.\n아무것도 지우지 않았습니다. 함께 지우려면 이 이름으로 다시 실행하세요: work,prs";
  const { h, v, c } = await mods({ execResult: { code: 2, stdout: out, stderr: "" } });
  v.run(c, "remove", "work");
  await tick();
  assert.equal(v.result.work.ok, false);
  assert.equal(v.result.work.text, "이 모드를 쓰는 모드가 있어 아무것도 지우지 않았습니다. prs 모드를 먼저 지우세요.");
  assert.ok(!v.result.work.text.includes("실패했습니다(2)"));
  assert.equal(h.shared["settings.busy"], null);
});

test("종료 코드가 0이어도(Windows 설치기) 막힌 출력이면 제거했다고 하지 않는다", async () => {
  const out = "prs 이(가) work 을(를) 씁니다.\n아무것도 지우지 않았습니다.";
  const { v, c } = await mods({ execResult: { code: 0, stdout: out, stderr: "" } });
  v.run(c, "remove", "work");
  await tick();
  assert.equal(v.result.work.ok, false);
  assert.match(v.result.work.text, /prs 모드를 먼저 지우세요/);
});

test("종료 코드 0에 한국어 줄이 깨져도 mod.json이 남아 있으면 제거했다고 하지 않는다", async () => {
  const { h, v, c } = await mods({ execResult: { code: 0, stdout: "?? ??(?) work ??(?) ?????.", stderr: "" } });
  assert.ok(h.files["/app/mods/work/mod.json"]);
  v.run(c, "remove", "work");
  await tick();
  assert.equal(v.result.work.ok, false);
  assert.match(v.result.work.text, /^제거되지 않았습니다: work이\(가\) 그대로 있습니다/);
  assert.ok(!v.result.work.text.includes("쓰는 모드"), "까닭을 짐작하지 않는다");
});

test("제거할 수 없는 모드에는 제거 명령 복사 버튼을 주지 않고, 다른 모드가 쓰는 모드는 함께 지우는 명령을 복사한다", async () => {
  const { h, c } = await mods({}, { "/app/mods/settings/mod.json": "{}", "/app/mods/prs/mod.json": "{}" });
  assert.ok(!h.clicks["mod-copy-tabs-mine"]); // 제거 불가
  assert.ok(!h.clicks["mod-copy-settings"]); // 제거 불가
  assert.ok(h.clicks["mod-copy-prs"] && h.clicks["mod-copy-inbox"]);
  h.clicks["mod-copy-work"]({}, c); // prs가 써서 함께 지운다
  assert.deepEqual(c.clip, [`curl -fsSL ${RAW("HEAD")}/install.sh | sh -s -- --remove work,prs`]);
});

test("막힘이 아닌 다른 종료 코드 2(잘못된 인자 등)는 기존처럼 실패로 보여 준다", async () => {
  const { v, c } = await mods({ execResult: { code: 2, stdout: "알 수 없는 인자: x", stderr: "" } });
  v.run(c, "remove", "work");
  await tick();
  assert.match(v.result.work.text, /^실패했습니다\(2\)/);
});

test("제거는 확인을 한 번 거친 뒤에야 설치기를 돌리고, 취소하면 아무것도 돌리지 않는다", async () => {
  const { h, v, c } = await mods();
  ask(h, v, c, "mod-remove-inbox");
  assert.deepEqual(v.confirm, { name: "inbox", action: "remove" });
  assert.deepEqual(h.execs, []);
  assert.ok(h.clicks["mod-remove-yes-inbox"] && h.clicks["mod-remove-no-inbox"]);
  assert.ok(h.texts.some((x) => x.includes("설치기 출처: 원격 main")));
  h.clicks["mod-remove-no-inbox"]({}, c);
  assert.equal(v.confirm, null);
  assert.deepEqual(h.execs, []);
  ask(h, v, c, "mod-remove-inbox");
  delete h.files["/app/mods/inbox/mod.json"]; // 설치기가 지운 것처럼
  h.clicks["mod-remove-yes-inbox"]({}, c);
  assert.equal(h.shared["settings.busy"].name, "inbox");
  await tick();
  assert.equal(h.execs.length, 1);
  assert.equal(h.execs[0].c, "env");
  remoteArgs(h.execs[0].a, "main", "--remove", "inbox");
  assert.equal(h.shared["settings.busy"], null);
  assert.equal(v.result.inbox.ok, true);
  assert.match(v.result.inbox.text, /다시 시작/);
  assert.equal(v.installed.inbox, false, "끝나면 설치 여부를 다시 읽는다");
});

test("설치는 설치된 모드 전체를 출처에서 다시 복사한다고 확인을 받은 뒤 --add를 돌리고, 도는 동안 다른 버튼은 돌지 않는다", async () => {
  let release;
  const { h, v, c } = await mods({ execResult: () => new Promise((r) => { release = () => r({ code: 0, stdout: "ok", stderr: "" }); }) });
  ask(h, v, c, "mod-add-usage-status");
  assert.ok(h.texts.some((x) => x.includes("설치된 모드 전체를 원격 main에서 다시 복사합니다")));
  assert.deepEqual(h.execs, []);
  h.clicks["mod-add-yes-usage-status"]({}, c);
  assert.equal(h.shared["settings.busy"].action, "add");
  v.run(c, "add", "path-menu"); // 도는 중에는 무시
  assert.equal(h.execs.length, 1);
  remoteArgs(h.execs[0].a, "main", "--add", "usage-status");
  h.texts.length = 0; v.render(c);
  assert.ok(h.texts.includes("설치하는 중…"));
  release(); await tick();
  assert.equal(h.shared["settings.busy"], null);
  assert.equal(v.result["usage-status"].ok, true);
});

test("원격 출처는 기록된 브랜치를 먼저 받아 돌린다(main은 그 브랜치를 못 받았을 때만)", async () => {
  const { h, v, c } = await mods({}, REMOTE("feature/126-settings"));
  v.run(c, "add", "usage-status");
  await tick();
  remoteArgs(h.execs[0].a, "feature/126-settings", "--add", "usage-status");
  assert.equal(v.result["usage-status"].text.includes("main에서"), false, "받았으면 main 이야기를 하지 않는다");
});

test("기본 브랜치(HEAD) 출처는 HEAD로 다시 돌리고, 화면에는 HEAD 대신 기본 가지로 보인다(#372)", async () => {
  const { h, v, c } = await mods({}, REMOTE("HEAD"));
  assert.deepEqual(v.source, { kind: "remote", ref: "HEAD" });
  assert.ok(h.texts.some((x) => x.startsWith("설치 출처: 원격 기본 가지.")));
  ask(h, v, c, "mod-remove-inbox");
  assert.ok(h.texts.includes("inbox을(를) 제거할까요? (설치기 출처: 원격 기본 가지)"));
  assert.ok(!h.texts.some((x) => /HEAD/.test(x)), "HEAD를 그대로 보이지 않는다");
  delete h.files["/app/mods/inbox/mod.json"];
  h.clicks["mod-remove-yes-inbox"]({}, c);
  await tick();
  remoteArgs(h.execs[0].a, "HEAD", "--remove", "inbox");
  assert.equal(v.result.inbox.ok, true);
  // 기본 가지를 못 받아 main에서 돌렸거나, 둘 다 못 받았을 때도 기본 가지로 말한다.
  const fell = await mods({ execResult: { code: 0, stdout: "[installer] fallback-main HEAD", stderr: "" } }, REMOTE("HEAD"));
  fell.v.run(fell.c, "add", "usage-status");
  await tick();
  assert.match(fell.v.result["usage-status"].text, /기본 가지를 받지 못해 main에서 돌렸습니다/);
  const failed = await mods({ execResult: { code: 3, stdout: "[installer] download-failed HEAD", stderr: "" } }, REMOTE("HEAD"));
  failed.v.run(failed.c, "remove", "work");
  await tick();
  assert.match(failed.v.result.work.text, /^설치기를 내려받지 못했습니다\(기본 가지와 main 모두\)/);
  failed.h.texts.length = 0; failed.v.render(failed.c);
  failed.h.clicks["mod-copy-work"]({}, failed.c);
  assert.deepEqual(failed.c.clip, [`curl -fsSL ${RAW("HEAD")}/install.sh | AGENT_MODS_REF=HEAD sh -s -- --remove work`]);
  // Windows도 HEAD를 먼저 받는다
  const win = await mods({ platform: "windows" }, REMOTE("HEAD"));
  win.v.run(win.c, "remove", "inbox");
  await tick();
  assert.ok(win.h.execs[0].a[2].includes("$ref='HEAD'"));
});

test("기록된 브랜치를 못 받아 main에서 돌렸으면(제거·설치) 성공으로 보이고 그 까닭을 알린다", async () => {
  const fell = { code: 0, stdout: "[installer] fallback-main feature/gone\n모드 제거: /app/mods/inbox", stderr: "curl: (22) The requested URL returned error: 404" };
  for (const [action, name] of [["remove", "inbox"], ["add", "usage-status"]]) {
    const { h, v, c } = await mods({ execResult: fell }, REMOTE("feature/gone"));
    delete h.files["/app/mods/inbox/mod.json"];
    v.run(c, action, name);
    await tick();
    remoteArgs(h.execs[0].a, "feature/gone", `--${action}`, name);
    assert.equal(v.result[name].ok, true, action);
    assert.match(v.result[name].text, /feature\/gone 브랜치를 받지 못해 main에서 돌렸습니다/, action);
    assert.ok(!v.result[name].text.includes("[installer]"), "표시 줄은 보이지 않는다");
  }
});

test("브랜치와 main을 모두 못 받으면 내려받지 못했다고 마지막 줄과 함께 알린다(막힘이나 남음으로 오해하지 않는다)", async () => {
  const r = { code: 3, stdout: "[installer] download-failed feature/gone", stderr: "curl: (22) The requested URL returned error: 404\ncurl: (6) Could not resolve host" };
  const { v, c } = await mods({ execResult: r }, REMOTE("feature/gone"));
  v.run(c, "remove", "work");
  await tick();
  assert.equal(v.result.work.ok, false);
  assert.equal(v.result.work.text, "설치기를 내려받지 못했습니다(feature/gone 브랜치와 main 모두). 네트워크를 확인하세요: curl: (6) Could not resolve host");
  // main 출처면 main만 말한다. 설치기가 저장소 압축 파일을 못 받고 0으로 끝나도 같은 까닭이다.
  const main = await mods({ execResult: { code: 3, stdout: "[installer] download-failed main", stderr: "" } });
  main.v.run(main.c, "remove", "inbox");
  await tick();
  assert.match(main.v.result.inbox.text, /^설치기를 내려받지 못했습니다\(main 브랜치\)/);
  const archive = await mods({ execResult: { code: 0, stdout: "내려받는 중: x (dev)\n저장소를 내려받지 못했습니다. 네트워크를 확인한 뒤 다시 실행하세요.", stderr: "" } }, REMOTE("dev"));
  delete archive.h.files["/app/mods/inbox/mod.json"];
  archive.v.run(archive.c, "remove", "inbox");
  await tick();
  assert.equal(archive.v.result.inbox.ok, false);
  assert.match(archive.v.result.inbox.text, /^설치기를 내려받지 못했습니다\(dev 브랜치의 저장소\)/);
});

test("복제본 출처는 그 폴더의 install.sh를 직접 돌린다(내려받지 않는다)", async () => {
  const { h, v, c } = await mods({}, LOCAL("/Users/me/agent-mods/herdr"));
  assert.equal(v.source.kind, "local");
  v.run(c, "remove", "inbox");
  await tick();
  assert.deepEqual(h.execs[0], { c: "env", a: ["HERDR_APP_HOME=/app", "sh", "/Users/me/agent-mods/herdr/install.sh", "--remove", "inbox"], o: { timeout: 600000 } });
  h.texts.length = 0; v.render(c);
  assert.ok(h.texts.some((x) => x.includes("설치 출처: 로컬 /Users/me/agent-mods/herdr")));
});

test("복제본 폴더가 없어졌으면 원격 기본 가지(HEAD)에서 돌려 설치·제거하고, 그렇게 했다고 알린다", async () => {
  const { h, v, c } = await mods({}, { "/app/mods/settings/.source.json": JSON.stringify({ kind: "local", dir: "/gone/herdr" }) });
  assert.equal(v.source.kind, "gone");
  assert.ok(h.texts.some((x) => x.includes("설치 출처 폴더(/gone/herdr)가 없어져 원격 기본 가지에서 돌립니다")));
  assert.ok(h.clicks["mod-remove-inbox"] && h.clicks["mod-add-usage-status"]);
  assert.ok(!h.clicks["mod-copy-inbox"]);
  ask(h, v, c, "mod-remove-inbox");
  assert.ok(h.texts.some((x) => x.includes("설치기 출처: 원격 기본 가지")));
  delete h.files["/app/mods/inbox/mod.json"];
  h.clicks["mod-remove-yes-inbox"]({}, c);
  await tick();
  remoteArgs(h.execs[0].a, "HEAD", "--remove", "inbox");
  assert.equal(v.result.inbox.ok, true);
  assert.match(v.result.inbox.text, /출처 폴더가 없어 기본 가지에서 돌렸습니다/);
});

test("출처 기록이 없거나 깨졌으면 직접 돌리지 않고 명령 복사만 보여 준다", async () => {
  const cases = [
    ["기록 없음", {}, /기록\(\.source\.json\)이 없어/],
    ["깨진 JSON", { "/app/mods/settings/.source.json": "{oops" }, /기록\(\.source\.json\)이 없어/],
    ["위험한 브랜치", REMOTE("main; rm -rf ~"), /기록\(\.source\.json\)이 없어/],
  ];
  for (const [name, extra, text] of cases) {
    const { h, v, c } = await mods({}, extra);
    assert.ok(!canRunButtons(h), name);
    v.run(c, "remove", "inbox");
    await tick();
    assert.deepEqual(h.execs, [], name);
    assert.ok(h.texts.some((x) => text.test(x)), name);
    assert.ok(h.clicks["mod-copy-inbox"] && h.clicks["mod-copy-usage-status"], name);
    h.clicks["mod-copy-inbox"]({}, c);
    assert.equal(c.clip[0], `curl -fsSL ${RAW("HEAD")}/install.sh | sh -s -- --remove inbox`, name);
  }
});
const canRunButtons = (h) => Object.keys(h.clicks).some((k) => /^mod-(add|remove)(-yes)?-/.test(k));

test("설치기가 실패하면 오류를 보여 주고 출처에 맞는 명령 복사로 넘어갈 수 있다", async () => {
  const { h, v, c } = await mods({ execResult: { code: 1, stdout: "", stderr: "블록: tabs-mine 이(가) 기댑니다" } }, REMOTE("dev"));
  v.run(c, "remove", "inbox");
  await tick();
  assert.equal(v.result.inbox.ok, false);
  assert.match(v.result.inbox.text, /실패했습니다\(1\).*기댑니다/);
  h.texts.length = 0; v.render(c);
  h.clicks["mod-copy-inbox"]({}, c);
  assert.deepEqual(c.clip, [`curl -fsSL ${RAW("dev")}/install.sh | AGENT_MODS_REF=dev sh -s -- --remove inbox`]);
});

test("설치기를 시작하지 못해도(예외) 깨지지 않고 오류로 남는다", async () => {
  const { h, v, c } = await mods({ execResult: () => { throw new Error("no sh"); } });
  v.run(c, "add", "usage-status");
  await tick();
  assert.equal(h.shared["settings.busy"], null);
  assert.match(v.result["usage-status"].text, /시작하지 못했습니다: no sh/);
});

test("도는 중 표시는 공유 값이라 창을 닫았다 다시 열어도 두 번째 실행을 막고, 끝나면 목록을 다시 읽는다", async () => {
  let release;
  const first = await mods({ execResult: () => new Promise((r) => { release = () => r({ code: 0, stdout: "", stderr: "" }); }) });
  first.v.run(first.c, "add", "usage-status");
  assert.equal(first.h.shared["settings.busy"].name, "usage-status");
  // 새 창(새 인스턴스)이 같은 공유 값을 본다.
  const h2 = fake({ props: { part: "mods" }, files: { ...files, ...REMOTE("main") }, shared: first.h.shared, execs: first.h.execs });
  const v2 = new Settings(); const c2 = cx();
  v2.init(h2.props, c2);
  await tick();
  v2.render(c2);
  assert.ok(h2.texts.some((x) => x.includes("usage-status 설치 중이라 기다립니다") || x === "설치하는 중…"));
  assert.ok(!h2.clicks["mod-add-path-menu"] || (h2.clicks["mod-add-path-menu"]({}, c2), v2.confirm === null));
  v2.run(c2, "add", "path-menu");
  assert.equal(h2.execs.length, 1, "두 번째 실행은 시작하지 않는다");
  // 끝나면 표시가 지워지고 새 창도 다시 읽는다.
  h2.files["/app/mods/usage-status/mod.json"] = "{}";
  release(); await tick();
  assert.equal(h2.shared["settings.busy"], null);
  v2.render(c2); await tick();
  assert.equal(v2.installed["usage-status"], true);
});

test("10분이 지난 도는 중 표시는 죽은 것으로 보고 무시한다", async () => {
  const { h, v, c } = await mods({ shared: { "settings.busy": { name: "work", action: "add", at: Date.now() - 11 * 60000 } } });
  v.run(c, "add", "usage-status");
  assert.equal(h.execs.length, 1);
  await tick(); // 첫 실행이 끝나야 전역 가짜 값이 섞이지 않는다
  const fresh = await mods({ shared: { "settings.busy": { name: "work", action: "add", at: Date.now() - 60000 } } });
  fresh.v.run(fresh.c, "add", "usage-status");
  assert.equal(fresh.h.execs.length, 0);
});

test("Windows에서는 PowerShell로 같은 출처의 설치기를 돌린다", async () => {
  const remote = await mods({ platform: "windows" }, REMOTE("feature/x"));
  remote.v.run(remote.c, "remove", "inbox");
  await tick();
  assert.equal(remote.h.execs[0].c, "powershell.exe");
  assert.deepEqual(remote.h.execs[0].a.slice(0, 2), ["-NoProfile", "-Command"]);
  const ps = remote.h.execs[0].a[2];
  assert.ok(ps.startsWith("$env:HERDR_APP_HOME='/app'; $ref='feature/x'; $u='https://raw.githubusercontent.com/xowjd913/agent-mods'; "));
  // 기록된 브랜치를 먼저 irm으로 받고, 못 받으면 main, 둘 다 못 받으면 3으로 끝낸다. 실제로 쓴 브랜치를 AGENT_MODS_REF로 넘긴다.
  const first = ps.indexOf(`irm "$u/$ref/herdr/install.ps1" -ErrorAction Stop`), second = ps.indexOf(`irm "$u/main/herdr/install.ps1" -ErrorAction Stop`);
  assert.ok(first > 0 && second > first);
  assert.ok(ps.includes(`Write-Output "[installer] fallback-main $ref"; if ($ref -ne 'HEAD') { $ref = 'main' }`) && ps.includes(`Write-Output "[installer] download-failed $ref"; Write-Output $e; exit 3`));
  assert.ok(ps.endsWith(`$env:AGENT_MODS_REF=$ref; & ([scriptblock]::Create($s)) -Remove 'inbox'`));
  const many = await mods({ platform: "windows" }, REMOTE("feature/x"));
  many.v.run(many.c, "remove", "work", ["work", "prs"]);
  await tick();
  assert.ok(many.h.execs[0].a[2].endsWith(`-Remove 'work','prs'`), "여러 모드는 배열로 넘긴다");
  const local = await mods({ platform: "windows" }, LOCAL("C:\\src\\herdr"));
  local.v.run(local.c, "add", "usage-status");
  await tick();
  assert.deepEqual(local.h.execs[0].a, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `$env:HERDR_APP_HOME='/app'; & 'C:\\src\\herdr\\install.ps1' -Add 'usage-status'`]);
});

test("원격 셸 조각을 실제로 돌리면 브랜치를 못 받을 때 main을 받아 돌리고, 둘 다 못 받으면 3으로 끝난다(curl | sh 아님)", { skip: process.platform === "win32" }, async () => {
  const { h, v, c } = await mods({}, REMOTE("feature/gone"));
  v.run(c, "remove", "work", ["work", "prs"]);
  await tick();
  const a = h.execs[0].a;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-fetch-"));
  const log = path.join(dir, "curl.log");
  // 가짜 curl: main 주소만 받아 지고(받은 설치기는 넘겨받은 브랜치와 인자를 찍는다), 나머지는 404로 끝난다. NO_MAIN이면 main도 못 받는다.
  fs.writeFileSync(path.join(dir, "curl"), [
    "#!/bin/sh",
    `echo "$@" >> '${log}'`,
    'url=""; out=""; while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; http*) url=$1 ;; esac; shift; done',
    'case "$url" in */main/herdr/install.sh) [ -z "$NO_MAIN" ] && { printf \'echo "ref=$AGENT_MODS_REF home=$HERDR_APP_HOME args=$*"\\n\' > "$out"; exit 0; } ;; esac',
    'echo "curl: (22) The requested URL returned error: 404" >&2; exit 22',
  ].join("\n"), { mode: 0o755 });
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
  const ok = spawnSync("env", a, { env, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, "[installer] fallback-main feature/gone\nref=main home=/app args=--remove work,prs\n");
  assert.match(ok.stderr, /404/);
  const urls = fs.readFileSync(log, "utf8");
  assert.ok(urls.indexOf("/feature/gone/herdr/install.sh") < urls.indexOf("/main/herdr/install.sh"), "기록된 브랜치를 먼저 받는다");
  const bad = spawnSync("env", a, { env: { ...env, NO_MAIN: "1" }, encoding: "utf8" });
  assert.equal(bad.status, 3);
  assert.equal(bad.stdout, "[installer] download-failed feature/gone\n");
  // HEAD는 설치기만 main에서 받고 AGENT_MODS_REF=HEAD 로 돌려 출처가 HEAD로 남는다(#372).
  const headArgs = a.map((x) => (x === "feature/gone" ? "HEAD" : x));
  const head = spawnSync("env", headArgs, { env, encoding: "utf8" });
  assert.equal(head.status, 0, head.stderr);
  assert.equal(head.stdout, "[installer] fallback-main HEAD\nref=HEAD home=/app args=--remove work,prs\n");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("실행 경로에서 main은 대신 쓰는 브랜치로만 나온다(복사 안내·출처 폴더 없음은 기본 브랜치 HEAD)", () => {
  const code = SRC.settings.match(/const REPO_RAW[\s\S]*?const setBusy/)[0].replace(/^\s*\/\/.*$/gm, "");
  const fallback = code.match(/const FETCH_SH[\s\S]*?\n\]\.join\("; "\);/)[0]; // 셸·PowerShell 조각: 브랜치를 못 받았을 때만 main
  const rest = code.replace(fallback, "").split("\n").filter((l) => /\bmain\b/.test(l));
  assert.deepEqual(rest.map((l) => l.trim()), []);
  assert.ok(code.includes('const remoteRef = (src) => (src?.kind === "remote" ? src.ref : "HEAD");'));
  assert.ok(code.includes('const ref = src?.kind === "remote" ? src.ref : "HEAD";'));
});

test("여백 칸은 비어 있는 배경만 그린다", () => {
  const { h } = make("pad");
  assert.deepEqual(h.clicks, {});
});

test("mod.json을 읽지 못하면 설치 안 됨으로 보여 주고 깨지지 않는다", async () => {
  const h = fake({ props: { part: "mods" } });
  globalThis.__herdr.files = new Proxy({}, { get() { throw new Error("읽기 실패"); } });
  const v = new Settings();
  const c = cx();
  v.init(h.props, c);
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(Object.values(v.installed).every((x) => x === false));
});

test("tabs-mine의 설정 버튼은 settings 창을 열고 계정 패널 버튼은 없다", () => {
  assert.match(SRC.tabs, /h_flex\(\)\.id\("settings-open"\)/);
  assert.match(SRC.tabs, /openOverlay\(settingsWindow\(shared\(SETTINGS_SHARED\)\)\)/);
  assert.ok(!/accounts-board/.test(SRC.tabs));
});

// ---- 규칙 칸(#126) ----
// exec를 진짜 도우미(rules.cjs)로 이어 임시 HOME·받은편지함 폴더에서 돌린다. 진짜 ~/.claude 나 진짜 프로필은 건드리지 않는다.
const RULES_CJS = new URL("../mods/settings/rules.cjs", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
function rulesEnv(profile = null) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "rules-ui-"));
  const inbox = path.join(home, "inbox");
  fs.mkdirSync(inbox);
  const file = path.join(inbox, "profile.json");
  if (profile !== null) fs.writeFileSync(file, typeof profile === "string" ? profile : JSON.stringify(profile));
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, HERDR_INBOX_DIR: inbox };
  const calls = [];
  const execResult = (c, a) => {
    calls.push(a.slice(1));
    assert.equal(c, "node");
    assert.equal(a[0], "/app/mods/settings/rules.cjs");
    const r = spawnSync(process.execPath, [RULES_CJS, ...a.slice(1)], { env, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  return { file, calls, execResult };
}
async function rulesView(profile, over = {}) {
  const e = rulesEnv(profile);
  const h = fake({ props: { part: "rules" }, execResult: e.execResult, ...over });
  const v = new Settings();
  const c = cx();
  v.init(h.props, c);
  await tick();
  h.texts.length = 0;
  v.render(c);
  return { h, v, c, ...e };
}
const redraw = (h, v, c) => { h.texts.length = 0; v.render(c); };
const typed = (v, id, text) => v.ruleInputs[id].set_value(text);

test("규칙 칸: 열면 프로필을 읽어 지금 쓰는 규칙·이유·파일을 보여 주고 이름 규칙을 공유값에 올린다", async () => {
  const { h, calls, file } = await rulesView(null);
  assert.deepEqual(calls, [["show"]]);
  assert.ok(h.texts.includes("지금 쓰는 규칙: 리더·중재자 규칙"), h.texts.join("|"));
  assert.ok(h.texts.some((x) => x.startsWith("이유: 프로필 파일과 팀 스크립트")));
  assert.ok(h.texts.some((x) => x.includes(file) && x.includes("없음")));
  assert.equal(h.shared["inbox.names"].preset, "po");
  assert.ok(["rules-save", "rules-preset-po", "rules-preset-none"].every((id) => h.clicks[id]), "저장과 규칙 고르기 버튼");
  assert.equal(h.clicks["rules-reset"], undefined, "파일이 없으면 되돌릴 것이 없다");
});

test("규칙 칸: 리더·중재자 규칙을 골라 저장하면 도우미로 쓰고, 결과·재시작 안내를 보이고, 공유 이름 규칙과 바쁨 표시를 정리한다", async () => {
  const { h, v, c, file, calls } = await rulesView(null);
  h.clicks["rules-preset-po"]({}, c);
  assert.equal(v.ruleInputs["agent.name"].value(), "^lead-[a-z0-9_-]+$", "고른 규칙의 기본값으로 칸이 채워진다");
  typed(v, "agent.strip", "^boss-");
  h.clicks["rules-save"]({}, c);
  assert.equal(h.shared["settings.busy"].action, "save", "저장하는 동안 설치와 같은 잠금을 잡는다");
  await tick();
  assert.equal(h.shared["settings.busy"], null);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.preset, "po");
  assert.equal(saved.agent.strip, "^boss-");
  assert.equal(saved.agent.name, undefined, "기본값과 같은 칸은 적지 않는다");
  assert.equal(calls[1][0], "set");
  assert.equal(h.shared["inbox.names"].preset, "po");
  assert.equal(h.shared["inbox.names"].strip, "^boss-");
  redraw(h, v, c);
  assert.ok(h.texts.some((x) => x.startsWith("저장했습니다") && x.includes("다시 시작")), h.texts.join("|"));
  assert.ok(h.texts.includes("지금 쓰는 규칙: 리더·중재자 규칙"));
  assert.ok(h.clicks["rules-reset"], "파일이 생겼으니 되돌리기가 보인다");
});

test("규칙 칸: 다른 설치·제거가 도는 중이면 저장도 되돌리기도 하지 않고 기다린다고 말한다", async () => {
  const { h, v, c, calls, file } = await rulesView(null);
  h.shared["settings.busy"] = { name: "work", action: "add", at: Date.now() };
  redraw(h, v, c);
  assert.ok(h.texts.some((x) => x === "work 설치 중이라 기다립니다"), h.texts.join("|"));
  assert.equal(h.clicks["rules-save"] && typeof h.clicks["rules-save"], "function", "이전 그리기의 핸들러가 남아 있어도");
  h.clicks["rules-save"]({}, c);
  v.resetRules(c);
  await tick();
  assert.deepEqual(calls, [["show"]], "쓰기 명령은 가지 않았다");
  assert.equal(fs.existsSync(file), false);
});

test("규칙 칸: 파일이 깨졌으면 오류와 되돌리기만 보이고, 되돌리기는 확인 뒤 .bak으로 옮긴다", async () => {
  const { h, v, c, file } = await rulesView("{ not json");
  assert.ok(h.texts.includes("프로필 파일을 읽을 수 없습니다"));
  assert.equal(h.clicks["rules-save"], undefined, "깨진 파일 위에는 저장하지 않는다");
  assert.ok(h.texts.some((x) => x.startsWith("profile")) || h.texts.some((x) => /JSON|json/.test(x)), h.texts.join("|"));
  h.clicks["rules-reset"]({}, c);
  redraw(h, v, c);
  assert.equal(fs.existsSync(file), true, "확인 전에는 그대로");
  h.clicks["rules-reset-yes"]({}, c);
  await tick();
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(`${file}.bak`, "utf8"), "{ not json");
  redraw(h, v, c);
  assert.ok(h.texts.some((x) => x.startsWith("기본값으로 되돌렸습니다")));
  assert.ok(h.clicks["rules-save"], "되돌린 뒤에는 다시 저장할 수 있다");
});

test("규칙 칸: 로더가 거절하는 값은 저장하지 못했다고 알리고 파일은 그대로다", async () => {
  const { h, v, c, file } = await rulesView({ v: 1, preset: "po" });
  const before = fs.readFileSync(file, "utf8");
  typed(v, "agent.name", "(");
  h.clicks["rules-save"]({}, c);
  await tick();
  redraw(h, v, c);
  assert.ok(h.texts.some((x) => x.startsWith("저장하지 못했습니다(파일은 그대로입니다)")), h.texts.join("|"));
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(h.shared["settings.busy"], null);
});

test("규칙 칸: node나 도우미를 못 돌리면 오류를 보이고 깨지지 않는다", async () => {
  const h = fake({ props: { part: "rules" }, execResult: () => { throw new Error("spawn node ENOENT"); } });
  const v = new Settings();
  const c = cx();
  v.init(h.props, c);
  await tick();
  redraw(h, v, c);
  assert.ok(h.texts.some((x) => x.includes("rules.cjs") && x.includes("node")), h.texts.join("|"));
});

test("규칙 칸 도우미: 이 칸이 보내는 id는 모두 도우미가 알고, busyText는 저장·되돌리기를 말한다", () => {
  assert.match(SRC.settings, /const BUSY_VERB = \{ remove: "제거", save: "저장", reset: "되돌리기", update: "갱신" \}/);
  assert.match(SRC.settings, /name: "규칙", action: "save"/);
  assert.match(SRC.settings, /name: "규칙", action: "reset"/);
});

test("tabs-mine은 아직 아무도 이름 규칙을 올리지 않았을 때만 도우미로 읽어 올린다(바탕: 프로필이 아니라 pickPreset)", async () => {
  const src = SRC.tabs;
  assert.match(src, /publishNames\(cx\)/);
  assert.match(src, /mods\/settings\/rules\.cjs/);
  assert.match(src, /if \(cur && Object\.keys\(cur\)\.length\) return;/);
  assert.match(src, /import \{[^}]*\bsetShared\b[^}]*\} from "herdr"/);
});

// ---- 대화 글자 크기 칸(#126) ----
const KEY = "settings.uiFontSize";
const has = (h, re) => h.texts.some((x) => re.test(x));

test("글자 크기 칸: 기본은 Herdr 글자 크기를 따르고, 지금 Herdr 크기와 대화 크기를 보여 준다(직접 정하는 줄은 없다)", () => {
  const { h } = make("fontsize", {}, { settings: { font_size: 16 } });
  assert.ok(h.texts.includes("대화 글자 크기"));
  assert.ok(h.texts.includes("Herdr 글자 크기 따르기") && h.texts.includes("대화만 따로 정하기"));
  assert.ok(has(h, /^대화 글자 크기: 16px \(Herdr 글자 크기를 따르는 중\)$/), h.texts.join(" | "));
  assert.ok(h.texts.includes("지금 Herdr 글자 크기: 16px"));
  assert.ok(h.texts.includes("미리보기 (16px)"));
  assert.ok(has(h, /미리보기|워커 보고/));
  assert.equal(h.clicks["font-plus"], undefined);
  assert.equal(h.clicks["font-minus"], undefined);
  assert.ok(!has(h, /준비 중/));
});

test("글자 크기 칸: 직접 정한 크기는 Herdr 값을 이기고, 거기서 -/+로 10~24px 안에서만 움직인다", () => {
  const { h, v, c } = make("fontsize", {}, { settings: { font_size: 16 }, shared: { [KEY]: 18 } });
  assert.ok(has(h, /^대화 글자 크기: 18px \(직접 정한 크기\)$/), h.texts.join(" | "));
  assert.ok(h.texts.includes("지금 Herdr 글자 크기: 16px"));
  assert.ok(h.texts.includes("18px") && h.texts.includes("미리보기 (18px)"));
  h.clicks["font-plus"]({}, c);
  assert.equal(h.shared[KEY], 19);
  h.clicks["font-minus"]({}, c);
  h.clicks["font-minus"]({}, c);
  assert.equal(h.shared[KEY], 17);
  assert.ok(c.notified >= 3);
  h.shared[KEY] = 24;
  h.clicks = {};
  v.render(c);
  assert.equal(h.clicks["font-plus"], undefined, "24px에서는 더 키우지 못한다");
  assert.equal(typeof h.clicks["font-minus"], "function");
  h.shared[KEY] = 10;
  h.clicks = {};
  v.render(c);
  assert.equal(h.clicks["font-minus"], undefined, "10px에서는 더 줄이지 못한다");
  assert.equal(typeof h.clicks["font-plus"], "function");
});

test("글자 크기 칸: 정하기는 지금 크기로 시작하고(10~24로 맞춤), 따르기는 값을 지운다", () => {
  const { h, c } = make("fontsize", {}, { settings: { font_size: 16 } });
  h.clicks["font-fixed"]({}, c);
  assert.equal(h.shared[KEY], 16);
  h.clicks["font-follow"]({}, c);
  assert.equal(h.shared[KEY], null);
  const big = make("fontsize", {}, { settings: { font_size: 40 } });
  big.h.clicks["font-fixed"]({}, big.c);
  assert.equal(big.h.shared[KEY], 24);
  const small = make("fontsize", {}, { settings: { font_size: 6 } });
  small.h.clicks["font-fixed"]({}, small.c);
  assert.equal(small.h.shared[KEY], 10);
  const none = make("fontsize", {}, { settings: "boom" });
  none.h.clicks["font-fixed"]({}, none.c);
  assert.equal(none.h.shared[KEY], 13, "Herdr 값을 못 읽으면 13px에서 시작한다");
});

test("글자 크기 칸: 잘못된 값은 무시한다(저장된 값이 깨졌으면 따르기로 본다, 입력은 받지 않는다)", () => {
  for (const bad of ["18", "x", 99, 9, 0, -3, NaN, {}, true]) {
    const { h } = make("fontsize", {}, { settings: { font_size: 20 }, shared: { [KEY]: bad } });
    assert.ok(has(h, /^대화 글자 크기: 20px \(Herdr 글자 크기를 따르는 중\)$/), `bad: ${JSON.stringify(bad)}`);
    assert.equal(h.clicks["font-plus"], undefined);
  }
  const { h, v, c } = make("fontsize", {}, { shared: { [KEY]: 15 } });
  for (const bad of [99, 9, NaN, "20", {}, undefined, Infinity]) v.setFont(bad, c);
  assert.equal(h.shared[KEY], 15);
  v.setFont(30.4, c);
  assert.equal(h.shared[KEY], 15);
  v.setFont(12.4, c);
  assert.equal(h.shared[KEY], 12);
});

test("글자 크기 칸: Herdr 글자 크기를 못 읽어도 그린다(알 수 없음, 13px 기준)", () => {
  const { h } = make("fontsize", {}, { settings: "boom" });
  assert.ok(h.texts.includes("지금 Herdr 글자 크기: 알 수 없음"));
  assert.ok(has(h, /^대화 글자 크기: 13px/));
});

test("글자 크기 칸: Herdr 글자 크기는 몇 초마다 다시 읽고 달라졌을 때만 다시 그린다", () => {
  const { h, c } = make("fontsize", {}, { settings: { font_size: 13 } });
  assert.equal(c.timers.length, 1);
  assert.equal(c.timers[0].ms, 2000);
  const before = c.notified;
  c.timers[0].fn(c);
  assert.equal(c.notified, before, "그대로면 다시 그리지 않는다");
  h.settings = { font_size: 18 };
  c.timers[0].fn(c);
  assert.equal(c.notified, before + 1);
  const rules = make("rules");
  assert.equal(rules.c.timers.length, 0, "다른 칸은 타이머를 쓰지 않는다");
});

test("글자 크기 규칙은 inbox와 같다(FONT_BASE·키·범위·fontOverride·fontScale이 한 글자도 다르지 않다)", () => {
  const cut = (t) => t.slice(t.indexOf("const FONT_BASE"), t.indexOf("\n};\n", t.indexOf("const fontScale")) + 4).replace(/\r\n/g, "\n");
  const inbox = fs.readFileSync(new URL("../mods/inbox/inbox.cjs", import.meta.url), "utf8");
  const a = cut(SRC.settings).split("\n").filter((l) => !l.startsWith("//")).join("\n");
  const b = cut(inbox).split("\n").filter((l) => !l.startsWith("//")).join("\n");
  assert.ok(a.includes("fontOverride") && a.includes("FONT_KEY"));
  assert.equal(a, b);
});

test("오른쪽 여백: 모드·규칙·글자 크기 칸의 목록·폼·줄이 같은 오른쪽 여백(INSET_R)을 쓰고, 계정 칸(gh-accounts)도 컨트롤이 같은 거리에 놓인다(#126)", async () => {
  const inset = Number(SRC.settings.match(/^const INSET_R = (\d+);/m)?.[1]);
  assert.ok(inset >= 20, "스크롤바에 붙지 않을 만큼의 여백");
  const ghSrc = fs.readFileSync(new URL("../mods/gh-accounts/main.js", import.meta.url), "utf8");
  assert.equal(Number(ghSrc.match(/^const INSET_R = (\d+);/m)?.[1]), inset, "gh-accounts 의 값이 같다");
  assert.match(ghSrc, /id\("acct-list"\)[^\n]*\.pr\(INSET_R - 8\)/, "계정 목록: 줄 안쪽 8 + 목록 오른쪽 = INSET_R");
  const seen = (part, ids) => { const { h } = make(part, {}, { settings: {} }); for (const id of ids) assert.equal(h.pr[id], inset, `${part}/${id}`); };
  seen("mods", ["mods-list", "mods-source"]);
  const rv = await rulesView(null);
  for (const id of ["rules-status", "rules-presets", "rules-form"]) assert.equal(rv.h.pr[id], inset, `rules/${id}`);
  seen("fontsize", ["font-status", "font-modes", "font-sample"]);
  // 본문 칸(스크롤 목록 밖 한 줄짜리)에 14 로 굳은 좌우 여백이 남아 있지 않다.
  const body = SRC.settings.slice(SRC.settings.indexOf("modsBody(t) {"), SRC.settings.indexOf("  render(cx) {"));
  assert.equal([...body.matchAll(/\.px\(14\)/g)].length, [...body.matchAll(/h\(38\)\.px\(14\)/g)].length, "제목 줄(h(38)) 말고는 px(14)를 쓰지 않는다");
});

// ---- 리소스 모니터 칸(#214) ----
const RKEY = "settings.resourceRefreshSec";
const flush = () => new Promise((r) => setTimeout(r, 0));

test("리소스 모니터 칸: 기본 10초가 골라져 있고, 누르면 공유 값에 올리며 설치 여부를 보여 준다", async () => {
  const { h, v, c } = make("resources", {}, { files: { "/app/mods/resource-monitor/mod.json": "{}" } });
  assert.ok(h.texts.includes("리소스 모니터"));
  for (const s of ["5초", "10초 (기본)", "30초", "60초"]) assert.ok(h.texts.includes(s), s);
  await flush(); await flush();
  h.texts = [];
  v.render(c);
  assert.ok(h.texts.includes("설치됨 · 10초마다 갱신"), h.texts.join(" | "));
  h.clicks["res-refresh-30"]({}, c);
  assert.equal(h.shared[RKEY], 30);
  h.texts = [];
  v.render(c);
  assert.ok(h.texts.includes("설치됨 · 30초마다 갱신"));
});

test("리소스 모니터 칸: 설치돼 있지 않으면 모드 칸에서 설치하라고 알리고, 모르는 값은 기본 10초로 본다", async () => {
  const { h, v, c } = make("resources", {}, { shared: { [RKEY]: 7 } });
  await flush(); await flush();
  h.texts = [];
  v.render(c);
  assert.ok(has(h, /설치돼 있지 않습니다/), h.texts.join(" | "));
  assert.ok(!has(h, /초마다 갱신/));
});

test("리소스 모니터 칸의 갱신 간격 규칙은 resource-monitor와 같다", () => {
  const rm = fs.readFileSync(new URL("../mods/resource-monitor/main.js", import.meta.url), "utf8");
  assert.ok(rm.includes(`"${RKEY}"`), "같은 공유 값 이름");
  assert.match(SRC.settings, /const REFRESH_CHOICES = \[5, 10, 30, 60\];/);
  assert.match(SRC.settings, /const REFRESH_DEFAULT = 10;/);
});

// ---- 갱신 칸 ----
const upShow = (state = {}) => ({ ok: true, files: { log: "/app/data/settings/update.log" }, saved: {}, defaults: { playbookDir: "/g/agent-playbook", modsRepo: "/g/herdr-mods", branch: "develop", worktree: "/g/herdr-mods-worktrees/install" },
  config: { playbookDir: "/g/agent-playbook", modsRepo: "/g/herdr-mods", branch: "develop", worktree: "/g/herdr-mods-worktrees/install" },
  state: { v: 1, last: {}, run: null, steps: [{ id: "playbook", label: "규칙·스킬·훅 (agent-playbook)", state: "todo", note: "" }, { id: "coord", label: "코디네이터 다시 시작", state: "todo", note: "" }], ...state } });
const upExec = (show, calls = []) => (c, a) => { calls.push(a); if (a.includes("show")) return { code: 0, stdout: JSON.stringify(show) }; if (a.includes("start") || a.includes("skip")) return { code: 0, stdout: JSON.stringify({ ok: true, started: true, state: show.state }) }; return { code: 0, stdout: JSON.stringify({ ...show, saved: true }) }; };

test("갱신 칸: update.cjs show를 --home과 함께 부르고, 단계·기본 폴더·버튼을 그린다. 쉬는 동안 타이머는 아무것도 읽지 않는다", async () => {
  const calls = [];
  const { h, v, c } = make("update", {}, { execResult: upExec(upShow(), calls), files: { "/app/data/settings/update.log": "$ git fetch\nok\n" } });
  await tick();
  redraw(h, v, c);
  assert.deepEqual(calls[0], ["/app/mods/settings/update.cjs", "show", "--home", "/app"]);
  for (const s of ["모두 갱신", "바뀐 것 없어도 모두 다시", "규칙·스킬·훅 (agent-playbook)", "코디네이터 다시 시작", "규칙 저장소 폴더", "모드 브랜치"]) assert.ok(h.texts.includes(s), s);
  assert.ok(h.texts.some((x) => x.includes("비우면 /g/herdr-mods-worktrees/install")));
  assert.ok(h.texts.includes("$ git fetch"), "로그 마지막 줄들");
  assert.equal(c.timers.length, 1);
  const n = h.execs.length;
  c.timers[0].fn(c);
  await tick();
  assert.equal(h.execs.length, n, "타이머는 exec를 부르지 않는다");
});

test("갱신 칸: 모두 갱신은 start를, 다시는 --force를 넘기고 도는 동안 버튼을 잠근다", async () => {
  const calls = [];
  const { h, v, c } = make("update", {}, { execResult: upExec(upShow(), calls) });
  await tick();
  redraw(h, v, c);
  h.clicks["update-run"]({}, c);
  await tick();
  assert.deepEqual(calls.at(-1), ["/app/mods/settings/update.cjs", "start", "--home", "/app"]);
  assert.deepEqual(h.shared["settings.busy"].action, "update");
  h.clicks = {};
  redraw(h, v, c);
  assert.ok(!h.clicks["update-run"] && !h.clicks["update-force"], "도는 동안 눌리지 않는다");
  assert.ok(h.texts.includes("갱신하는 중…"));
  const v2 = make("update", {}, { execResult: upExec(upShow(), calls) });
  await tick();
  redraw(v2.h, v2.v, v2.c);
  v2.h.clicks["update-force"]({}, v2.c);
  await tick();
  assert.deepEqual(calls.at(-1), ["/app/mods/settings/update.cjs", "start", "--force", "--home", "/app"]);
});

test("갱신 칸: 워커가 일하는 중이라 물으면 지금 다시 시작(--only restart --confirmed)과 건너뛰기를 보여 주고, 모두 갱신은 잠근다", async () => {
  const calls = [];
  const show = upShow({ run: { phase: "ask", beat: Date.now() }, ask: { workers: ["dev-1-x"], coords: [], all: ["코디네이터 · herdr-mods"] } });
  const { h, v, c } = make("update", {}, { execResult: upExec(show, calls) });
  await tick();
  redraw(h, v, c);
  assert.ok(h.texts.some((x) => x.includes("dev-1-x") && x.includes("코디네이터 · herdr-mods")));
  assert.ok(!h.clicks["update-run"], "묻는 동안 모두 갱신은 잠근다");
  h.clicks["update-ask-yes"]({}, c);
  await tick();
  assert.deepEqual(calls.at(-1), ["/app/mods/settings/update.cjs", "start", "--only", "restart", "--confirmed", "--home", "/app"]);
  const v2 = make("update", {}, { execResult: upExec(show, calls) });
  await tick();
  redraw(v2.h, v2.v, v2.c);
  v2.h.clicks["update-ask-no"]({}, v2.c);
  await tick();
  assert.deepEqual(calls.at(-1), ["/app/mods/settings/update.cjs", "skip", "--home", "/app"]);
});

test("갱신 칸: 도는 중이면 타이머가 상태 파일을 읽어 단계를 바꾸고, 끝나면 Herdr 다시 시작을 알린다", async () => {
  const running = upShow({ run: { phase: "running", beat: Date.now(), pid: 1 } });
  const files = { "/app/data/settings/update.log": "" };
  const { h, v, c } = make("update", {}, { execResult: upExec(running), files });
  await tick();
  files["/app/data/settings/update-state.json"] = JSON.stringify({ ...running.state, run: { phase: "done", beat: Date.now() }, steps: [{ id: "mods", label: "모드 설치 (agent-mods)", state: "done", note: "develop abc1234 설치" }, { id: "herdr", label: "Herdr 다시 시작", state: "user", note: "" }] });
  c.timers[0].fn(c);
  await tick();
  redraw(h, v, c);
  assert.ok(h.texts.includes("develop abc1234 설치"));
  assert.ok(h.texts.some((x) => x.includes("Herdr를 다시 시작하세요")));
});

test("갱신 칸: 저장은 입력 칸 값을 config로 넘긴다", async () => {
  const calls = [];
  const { h, v, c } = make("update", {}, { execResult: upExec(upShow(), calls) });
  await tick();
  v.upInputs.branch.set_value("feature/usage-panel");
  redraw(h, v, c);
  h.clicks["update-save"]({}, c);
  await tick();
  const a = calls.at(-1);
  assert.equal(a[1], "config");
  assert.equal(JSON.parse(decodeURIComponent(a[2])).branch, "feature/usage-panel");
  assert.ok(h.texts.length >= 0);
});

// ---- 에이전트 CLI 칸 ----
const CLI = createRequire(import.meta.url)("../mods/inbox/agent-cli.cjs");
const cliExec = (dir, calls) => (c, a) => {
  calls.push(a);
  const out = CLI.runCommand(a.slice(1), dir);
  return { code: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" };
};
const settle = () => new Promise((r) => setTimeout(r, 20));

test("에이전트 CLI 칸: 두 줄(코디네이터·스레드)을 그리고, 고르면 agent-cli.cjs set으로 바로 저장한다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentcli-ui-"));
  const calls = [];
  const { h, v, c } = make("agentcli", {}, { execResult: cliExec(dir, calls) });
  await settle();
  h.texts.length = 0;
  v.render(c);
  for (const s of ["에이전트 CLI", "코디네이터 기본값", "스레드(워커) 기본값", "프로그램", "모델", "노력", "권한", "Claude"]) assert.ok(h.texts.includes(s), s);
  assert.ok(calls.some((a) => a[0] === "/app/mods/settings/agent-cli.cjs" && a[1] === "get"));
  assert.ok(calls.some((a) => a[1] === "kinds"));
  assert.ok(h.texts.some((x) => /추정\(실측 전\)/.test(x) && /docs\/multi-agent\.md/.test(x)));
  // 프로그램 목록의 두 번째(Codex)를 고른다
  h.clicks["cli-worker-program-i1"]({}, c);
  await settle();
  assert.deepEqual(JSON.parse(calls.find((a) => a[1] === "set")[2]), { worker: { program: "codex" } });
  assert.equal(CLI.read(dir).store.worker.program, "codex");
  assert.equal(v.cliNote.ok, true);
  h.texts.length = 0;
  v.render(c);
  assert.ok(h.texts.some((x) => /^Codex: .*원격 조작\(Remote Control\).*없음$/.test(x)), "Codex에 없는 기능 한 줄");
});

test("에이전트 CLI 칸: Antigravity는 모델·노력 드롭다운이 있고, 도우미를 못 돌리면 까닭을 보인다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentcli-ui-"));
  CLI.write(dir, { coordinator: { program: "antigravity" } });
  const { h, v, c } = make("agentcli", {}, { execResult: cliExec(dir, []) });
  await settle();
  h.clicks = {};
  v.render(c);
  assert.ok(Object.keys(h.clicks).some((k) => k.startsWith("cli-coordinator-model-i")));
  assert.ok(Object.keys(h.clicks).some((k) => k.startsWith("cli-coordinator-effort-i")), "Antigravity: 노력 low·medium·high");
  for (const f of ["model", "effort", "perm"]) assert.ok(!Object.keys(h.clicks).some((k) => k.startsWith(`cli-worker-${f}-i`)), `Claude 워커: ${f} 숨김`);
  assert.ok(Object.keys(h.clicks).some((k) => k.startsWith("cli-worker-program-i")), "Claude 워커: 프로그램은 고를 수 있음");
  h.texts.length = 0;
  v.render(c);
  assert.ok(h.texts.includes("Claude 워커는 에이전트 템플릿 값을 씀"));
  CLI.write(dir, { coordinator: { program: "antigravity" }, worker: { program: "codex" } });
  v.cli = null; v.loadCli(c);
  await settle();
  h.clicks = {}; h.texts.length = 0;
  v.render(c);
  assert.ok(Object.keys(h.clicks).some((k) => k.startsWith("cli-worker-perm-i")), "Codex 워커: 권한 있음");
  assert.ok(!h.texts.includes("Claude 워커는 에이전트 템플릿 값을 씀"));
  const bad = make("agentcli", {}, { execResult: () => ({ code: 1, stdout: "", stderr: "x" }) });
  await settle();
  bad.h.texts.length = 0;
  bad.v.render(bad.c);
  assert.ok(bad.h.texts.some((x) => /agent-cli\.cjs/.test(x)));
});

test("드롭다운: 트리거에서 누름을 멈추지 않는다(멈추면 Popover 가 열리지 않는다). 창 끌기를 막는 stop 은 Popover 바깥에 둔다", () => {
  const body = SRC.settings.slice(SRC.settings.indexOf("  dropdown(t, id,"), SRC.settings.indexOf("\n  }\n", SRC.settings.indexOf("  dropdown(t, id,")));
  const trigger = body.slice(body.indexOf("const trigger"), body.indexOf("const rows"));
  assert.doesNotMatch(trigger, /on_mouse_down/);
  assert.match(body, /div\(\)\.flex_none\(\)\.on_mouse_down\("left", stop\)\.child\(Popover\.new/);
});
