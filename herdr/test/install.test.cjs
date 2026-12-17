// 설치 도우미(install.cjs) 테스트. 실행: node --test herdr/test/install.test.cjs
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const inst = require("../install.cjs");
const CLI = path.join(__dirname, "..", "install.cjs");

// 설치 명령은 Claude 계정 폴더(HOME 아래)도 맞춘다(#206). 이 파일의 모든 호출(자식 프로세스 포함)이 진짜 홈을 건드리지 않도록 HOME 을 임시 폴더로 돌린다.
const SANDBOX_HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "herdr-install-home-")));
process.env.HOME = SANDBOX_HOME;
process.env.USERPROFILE = SANDBOX_HOME;
delete process.env.HERDR_INBOX_DIR;

// Herdr 기본 레이아웃(main)을 layout.clone으로 복제했을 때와 같은 모양.
function clonedMain() {
  return {
    id: "root", type: "row", cloned_from: "main",
    children: [
      { id: "sidebar", type: "column", children: [
        { id: "brand", type: "block", content: { mod: "workspace-chrome" } },
        { id: "sidebar-lists", type: "column", children: [
          { id: "spaces", type: "block", content: { mod: "spaces" } },
          { id: "agents", type: "block", content: { mod: "agents" } },
        ] },
        { id: "sidebar-footer", type: "block", content: { mod: "sidebar-footer" } },
      ] },
      { id: "work", type: "column", children: [
        { id: "tabs", type: "block", content: { mod: "tabs" } },
        { id: "work-body", type: "row", children: [
          { id: "main", type: "block", content: { pane: { header: { content: { mod: "pane" } } } } },
          { id: "panel", type: "column", children: [
            { id: "panel-body", type: "stack", active: "files", children: [
              { id: "files", type: "block", content: { mod: "files" } },
              { id: "changes", type: "block", content: { mod: "changes" } },
            ] },
          ] },
        ] },
        { id: "status", type: "block", content: { mod: "workspace-status" } },
      ] },
    ],
  };
}

function tempHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-home-"));
  fs.mkdirSync(path.join(home, "mods"));
  fs.mkdirSync(path.join(home, "layouts"));
  return home;
}
function quiet(fn) {
  const write = process.stdout.write;
  const lines = [];
  process.stdout.write = (s) => { lines.push(String(s)); return true; };
  try { return { result: fn(), out: lines.join("") }; } finally { process.stdout.write = write; }
}
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const mods = (layout) => {
  const out = [];
  (function walk(n) {
    if (n.content?.mod) out.push(n.content.mod);
    if (n.content?.pane?.header?.content?.mod) out.push(n.content.pane.header.content.mod);
    for (const c of n.children || []) walk(c);
  })(layout);
  return out;
};
function cloneInto(home, name) {
  const file = path.join(home, "layouts", name + ".json");
  fs.writeFileSync(file, JSON.stringify(clonedMain(), null, 2) + "\n");
  return file;
}

test("기본 설치는 기본 모드만 복사한다", () => {
  const home = tempHome();
  const { result } = quiet(() => inst.installMods(home, false));
  assert.deepEqual(result.installed, inst.CORE);
  for (const m of inst.CORE) assert.ok(fs.existsSync(path.join(home, "mods", m, inst.MARK)), m);
  for (const m of inst.EXTRAS) assert.ok(!fs.existsSync(path.join(home, "mods", m)), m);
  assert.ok(fs.existsSync(path.join(home, "mods", "work", "collect.cjs")));
  assert.ok(fs.existsSync(path.join(home, "mods", "schedules", "schedules.cjs")));
});

test("--extras는 추가 모드도 복사하고, 이후 기본 설치도 추가 모드를 갱신한다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, true));
  for (const m of inst.EXTRAS) assert.ok(fs.existsSync(path.join(home, "mods", m, "main.js")), m);
  // 계정 패널은 gh-account 도구를 함께 가져간다
  assert.equal(fs.readFileSync(path.join(home, "mods", "gh-accounts", "gh-account.cjs"), "utf8"),
    fs.readFileSync(path.join(__dirname, "..", "gh-account", "gh-account.cjs"), "utf8"));
  // Claude 계정 도구(#121)는 계정 패널·스케줄·받은 글 모드가, #206부터 에이전트 목록(계정 태그)도 각자 폴더에서 쓴다
  const cca = fs.readFileSync(path.join(__dirname, "..", "claude-account", "claude-account.cjs"), "utf8");
  for (const m of ["gh-accounts", "schedules", "inbox", "agent-groups"]) assert.equal(fs.readFileSync(path.join(home, "mods", m, "claude-account.cjs"), "utf8"), cca, m);
  fs.writeFileSync(path.join(home, "mods", "usage-status", "main.js"), "old");
  const { result } = quiet(() => inst.installMods(home, false));
  assert.ok(result.installed.includes("usage-status"));
  assert.notEqual(fs.readFileSync(path.join(home, "mods", "usage-status", "main.js"), "utf8"), "old");
});

test("표시가 없는 같은 이름 폴더는 건너뛰고, 예전 표시가 있는 폴더는 덮어쓴다", () => {
  const home = tempHome();
  fs.mkdirSync(path.join(home, "mods", "prs"));
  fs.writeFileSync(path.join(home, "mods", "prs", "main.js"), "foreign");
  fs.mkdirSync(path.join(home, "mods", "work"));
  fs.writeFileSync(path.join(home, "mods", "work", "main.js"), "legacy");
  fs.writeFileSync(path.join(home, "mods", "work", inst.LEGACY_MARK), "");
  const { result } = quiet(() => inst.installMods(home, { add: ["prs"] }));
  assert.deepEqual(result.skipped, ["prs"]);
  assert.equal(fs.readFileSync(path.join(home, "mods", "prs", "main.js"), "utf8"), "foreign");
  assert.notEqual(fs.readFileSync(path.join(home, "mods", "work", "main.js"), "utf8"), "legacy");
  assert.ok(fs.existsSync(path.join(home, "mods", "work", inst.LEGACY_MARK)));
});

test("레이아웃이 없으면 복제할 이름을 알려 준다", () => {
  const home = tempHome();
  assert.equal(inst.pendingLayout(home), inst.LAYOUT_NAME);
  cloneInto(home, inst.LAYOUT_NAME);
  assert.equal(inst.pendingLayout(home), "");
});

test("기본 설치: 복제한 레이아웃에 탭 줄·Work·PRs·예약만 넣는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, false));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  const l = readJson(file);
  const m = mods(l);
  for (const x of ["tabs-mine", "files", "changes", "work", "prs", "schedules", "agents", "workspace-status", "pane"]) assert.ok(m.includes(x), x);
  for (const x of ["tabs", "agent-groups", "usage-status", "leader-tabs"]) assert.ok(!m.includes(x), x);
  assert.equal(l.cloned_from, "main");
});

test("--extras 설치: 에이전트 목록·상태 줄·칸 머리줄도 바꾼다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, true));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  const m = mods(readJson(file));
  for (const x of ["agent-groups", "usage-status", "leader-tabs", "tabs-mine", "work", "prs", "schedules"]) assert.ok(m.includes(x), x);
  for (const x of ["agents", "workspace-status", "pane", "tabs"]) assert.ok(!m.includes(x), x);
});

// 설정 창(#126): 설치된 탭 줄에 설정 버튼이 없으면 사용자가 설정 창(글자 크기 포함)을 열 길이 없다. 설치한 파일 자체를 확인한다.
const SW = /\/\/ settings-window:begin[\s\S]*?\/\/ settings-window:end/;
for (const [label, opts] of [["기본 설치", false], ["--extras 설치", true]]) {
  test(`${label}: 설치된 tabs-mine에 설정 버튼이 있고 settings 모드가 함께 있으며 레이아웃이 tabs-mine을 쓴다`, () => {
    const home = tempHome();
    quiet(() => inst.installMods(home, opts));
    const file = cloneInto(home, inst.LAYOUT_NAME);
    quiet(() => inst.applyLayout(home, true));
    const tabs = fs.readFileSync(path.join(home, "mods", "tabs-mine", "main.js"), "utf8");
    const set = fs.readFileSync(path.join(home, "mods", "settings", "main.js"), "utf8");
    assert.match(tabs, /\.id\("settings-open"\)/);
    assert.match(tabs, /openOverlay\(settingsWindow\(shared\(SETTINGS_SHARED\)\)\)/);
    assert.match(tabs, /child\("설정"\)/);
    assert.match(tabs, /fontsize: \{ mod: "settings", props: \{ part: "fontsize" \} \}/, "글자 크기 칸이 설정 창 목록에 있다");
    assert.equal(tabs.match(SW)?.[0], set.match(SW)?.[0], "두 모드의 설정 창 블록이 같다");
    assert.ok(fs.existsSync(path.join(home, "mods", "settings", inst.MARK)));
    assert.ok(fs.existsSync(path.join(home, "mods", "settings", "rules.cjs")));
    assert.match(set, /part === "fontsize"/);
    assert.ok(mods(readJson(file)).includes("tabs-mine"), "탭 줄 자리에 tabs-mine이 들어갔다");
    assert.ok(!mods(readJson(file)).includes("tabs"));
  });
}

test("두 번 실행해도 레이아웃이 같고, 되돌린 블록은 다시 바꾸지 않는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, true));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  const once = fs.readFileSync(file, "utf8");
  quiet(() => inst.installMods(home, true));
  quiet(() => inst.applyLayout(home, false));
  assert.equal(fs.readFileSync(file, "utf8"), once);
  fs.writeFileSync(file, once.replace('"usage-status"', '"workspace-status"'));
  const reverted = fs.readFileSync(file, "utf8");
  quiet(() => inst.applyLayout(home, false));
  assert.equal(fs.readFileSync(file, "utf8"), reverted);
});

test("기본 설치 뒤 --extras로 다시 설치하면 추가 모드 블록만 더 바꾼다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, false));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  assert.equal(inst.pendingLayout(home), "");
  quiet(() => inst.installMods(home, true));
  quiet(() => inst.applyLayout(home, false));
  const m = mods(readJson(file));
  for (const x of ["agent-groups", "usage-status", "leader-tabs"]) assert.ok(m.includes(x), x);
  assert.equal(m.filter((x) => x === "work").length, 1);
});

// 예전 설치: 모든 모드에 예전 표시·기록, layouts/agent-groups.json, 레이아웃 이름 기록 없음.
// full이면 예전 --extras 설치처럼 모든 블록이 바뀐 레이아웃을 만든다.
// 예전 설치기에는 path-menu·gh-accounts·inbox·settings·memo·resource-monitor가 없었다.
const LEGACY_MODS = inst.ALL.filter((m) => !["path-menu", "gh-accounts", "inbox", "settings", "memo", "resource-monitor"].includes(m));
function legacyHome(full) {
  const home = tempHome();
  for (const m of LEGACY_MODS) {
    fs.mkdirSync(path.join(home, "mods", m));
    fs.writeFileSync(path.join(home, "mods", m, "main.js"), "legacy");
    fs.writeFileSync(path.join(home, "mods", m, inst.LEGACY_MARK), "");
  }
  for (const [m, f] of [["usage-status", ".status-swapped"], ["work", ".panels-added"], ["schedules", ".board-added"], ["leader-tabs", ".header-swapped"]]) {
    fs.writeFileSync(path.join(home, "mods", m, f), "");
  }
  const swaps = full ? { agents: "agent-groups", "workspace-status": "usage-status", tabs: "tabs-mine" } : { agents: "agent-groups" };
  const l = clonedMain();
  (function walk(n) {
    if (swaps[n.content?.mod]) n.content.mod = swaps[n.content.mod];
    if (full && n.content?.pane) n.content.pane.header.content.mod = "leader-tabs";
    if (full && n.id === "panel-body") for (const mod of ["work", "prs", "schedules"]) n.children.push({ id: mod + "-board", type: "block", content: { mod } });
    for (const c of n.children || []) walk(c);
  })(l);
  const file = path.join(home, "layouts", "agent-groups.json");
  const text = JSON.stringify(l, null, 2) + "\n";
  fs.writeFileSync(file, text);
  return { home, file, text };
}

test("예전 설치(agent-groups 레이아웃·예전 표시·기록)는 레이아웃을 그대로 둔다", () => {
  const { home, file, text } = legacyHome(false);
  assert.equal(inst.pendingLayout(home), "");
  const { result } = quiet(() => inst.installMods(home, false));
  // tabs-mine이 settings 를, settings 가 gh-accounts 를 끌어와 예전 설치를 갱신하면 둘이 더해진다. 레이아웃은 바뀌지 않는다.
  assert.deepEqual(result.installed, inst.ALL.filter((m) => LEGACY_MODS.includes(m) || m === "settings" || m === "gh-accounts"));
  quiet(() => inst.applyLayout(home, false));
  assert.equal(fs.readFileSync(file, "utf8"), text);
  assert.ok(!fs.existsSync(path.join(home, "layouts", inst.LAYOUT_NAME + ".json")));
});

test("예전 레이아웃에서 agent-groups를 지운 뒤에도 다른 모드 제거는 블록을 되돌리고, 다음 실행은 새 레이아웃을 만들지 않는다", () => {
  const { home, file } = legacyHome(true);
  quiet(() => inst.removeMods(home, ["agent-groups"]));
  let m = mods(readJson(file));
  assert.ok(m.includes("agents") && !m.includes("agent-groups"));
  assert.equal(inst.pendingLayout(home), "");
  quiet(() => inst.removeMods(home, ["leader-tabs", "usage-status"]));
  m = mods(readJson(file));
  for (const x of ["pane", "workspace-status"]) assert.ok(m.includes(x), x);
  for (const x of ["leader-tabs", "usage-status"]) assert.ok(!m.includes(x), x);
  assert.equal(inst.pendingLayout(home), "");
  // 인자 없는 실행: 남은 모드만 갱신하고 같은 예전 레이아웃을 그대로 쓴다.
  const text = fs.readFileSync(file, "utf8");
  quiet(() => inst.installMods(home, {}));
  assert.equal(cli("pending-layout", "--home", home).stdout, "");
  const { result } = quiet(() => inst.applyLayout(home, false));
  assert.equal(result.file, file);
  assert.equal(fs.readFileSync(file, "utf8"), text);
  assert.ok(!fs.existsSync(path.join(home, "layouts", inst.LAYOUT_NAME + ".json")));
});

test("같은 이름의 다른 레이아웃은 건드리지 않는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, true));
  const file = path.join(home, "layouts", inst.LAYOUT_NAME + ".json");
  const text = JSON.stringify({ id: "root", type: "row", children: [{ id: "x", type: "block", content: { mod: "files" } }] });
  fs.writeFileSync(file, text);
  assert.equal(inst.pendingLayout(home), "");
  const { result } = quiet(() => inst.applyLayout(home, false));
  assert.equal(result.foreign, file);
  assert.equal(fs.readFileSync(file, "utf8"), text);
});

const installed = (home) => inst.ALL.filter((m) => fs.existsSync(path.join(home, "mods", m, inst.MARK)));
const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

test("--only는 고른 모드와 필요한 모드만 설치하고, 함께 설치한다고 알린다", () => {
  const home = tempHome();
  const { result, out } = quiet(() => inst.installMods(home, { only: ["prs"] }));
  assert.deepEqual(result.installed, ["tabs-mine", "settings", "gh-accounts", "work", "prs", "wt-menu"]);
  assert.deepEqual([...result.added].sort(), ["gh-accounts", "settings", "tabs-mine", "work", "wt-menu"]);
  assert.match(out, /prs 에 work 이\(가\) 필요해 함께 설치합니다/);
  assert.deepEqual(installed(home), ["tabs-mine", "settings", "gh-accounts", "work", "prs", "wt-menu"]);
});

test("--only는 고르지 않은 설치된 모드를 지우지도 갱신하지도 않는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, false));
  fs.writeFileSync(path.join(home, "mods", "schedules", "main.js"), "old");
  const { result, out } = quiet(() => inst.installMods(home, { only: ["wt-menu"] }));
  assert.deepEqual(result.installed, ["wt-menu"]);
  assert.deepEqual(result.kept, ["tabs-mine", "settings", "gh-accounts", "work", "prs", "schedules"]);
  assert.match(out, /그대로 둡니다/);
  assert.equal(fs.readFileSync(path.join(home, "mods", "schedules", "main.js"), "utf8"), "old");
});

test("--add는 설치된 모드에 더하고, 인자 없는 실행은 설치된 모드만 갱신한다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { only: ["schedules"] }));
  assert.deepEqual(installed(home), ["tabs-mine", "settings", "gh-accounts", "schedules"]);
  quiet(() => inst.installMods(home, { add: ["usage-status"] }));
  assert.deepEqual(installed(home), ["tabs-mine", "settings", "gh-accounts", "schedules", "usage-status"]);
  fs.writeFileSync(path.join(home, "mods", "usage-status", "main.js"), "old");
  const { result } = quiet(() => inst.installMods(home, {}));
  assert.deepEqual(result.installed, ["tabs-mine", "settings", "gh-accounts", "schedules", "usage-status"]);
  assert.notEqual(fs.readFileSync(path.join(home, "mods", "usage-status", "main.js"), "utf8"), "old");
});

test("--only work는 레이아웃에 탭 줄과 Work 패널만 넣는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { only: ["work"] }));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  const m = mods(readJson(file));
  for (const x of ["tabs-mine", "work", "files", "agents", "workspace-status", "pane"]) assert.ok(m.includes(x), x);
  for (const x of ["tabs", "prs", "schedules"]) assert.ok(!m.includes(x), x);
});

test("모두 제거하면 레이아웃이 복제 직후로 돌아가고, 모드 폴더 밖의 기록은 남는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, true));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  const records = [path.join(home, "schedules", "jobs.json"), path.join(home, "data", "prs", "panes.json"), path.join(home, "cache", "collect.json")];
  for (const f of records) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, "{}"); }
  const { result } = quiet(() => inst.removeMods(home, inst.ALL));
  assert.deepEqual(result.removed, inst.ALL);
  assert.deepEqual(fs.readdirSync(path.join(home, "mods")), []);
  assert.deepEqual(readJson(file), clonedMain());
  for (const f of records) assert.ok(fs.existsSync(f), f);
  // 다시 설치하면 같은 레이아웃에 블록을 다시 넣는다.
  quiet(() => inst.installMods(home, false));
  quiet(() => inst.applyLayout(home, false));
  for (const x of ["tabs-mine", "work", "prs", "schedules"]) assert.ok(mods(readJson(file)).includes(x), x);
});

test("레이아웃 블록이 없는 wt-menu만 설치한 뒤에도 --add로 패널을 넣는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { only: ["wt-menu"] }));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  assert.deepEqual(readJson(file), clonedMain());
  quiet(() => inst.installMods(home, { add: ["prs"] }));
  const { result } = quiet(() => inst.applyLayout(home, false));
  assert.equal(result.foreign, undefined);
  for (const x of ["tabs-mine", "work", "prs"]) assert.ok(mods(readJson(file)).includes(x), x);
});

test("제거는 사용자가 바꾼 블록을 건드리지 않고, 다시 더하면 레이아웃에 다시 넣는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, true));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"leader-tabs"', '"my-header"'));
  quiet(() => inst.removeMods(home, ["leader-tabs", "schedules"]));
  let m = mods(readJson(file));
  assert.ok(m.includes("my-header"));
  assert.ok(!m.includes("pane"));
  assert.ok(!m.includes("schedules"));
  for (const x of ["usage-status", "agent-groups", "tabs-mine", "work", "prs"]) assert.ok(m.includes(x), x);
  quiet(() => inst.installMods(home, { add: ["schedules"] }));
  quiet(() => inst.applyLayout(home, false));
  m = mods(readJson(file));
  assert.equal(m.filter((x) => x === "schedules").length, 1);
});

test("제거는 표시 없는 폴더를 지우지 않고, 남는 모드가 쓰는 모드는 지우지 않는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, false));
  fs.mkdirSync(path.join(home, "mods", "leader-tabs"));
  fs.writeFileSync(path.join(home, "mods", "leader-tabs", "main.js"), "mine");
  let { result } = quiet(() => inst.removeMods(home, ["leader-tabs", "agent-groups"]));
  assert.deepEqual(result.kept, ["leader-tabs"]);
  assert.deepEqual(result.missing, ["agent-groups"]);
  assert.ok(fs.existsSync(path.join(home, "mods", "leader-tabs", "main.js")));
  let out;
  ({ result, out } = quiet(() => inst.removeMods(home, ["work"])));
  assert.deepEqual(result.blocked, ["prs"]);
  assert.match(out, /work,prs/);
  assert.ok(fs.existsSync(path.join(home, "mods", "work", "main.js")));
  const r = cli("remove", "--home", home, "--mods", "tabs-mine");
  assert.equal(r.status, 2);
  assert.match(r.stdout, /tabs-mine,work,prs,schedules/);
  assert.ok(fs.existsSync(path.join(home, "mods", "tabs-mine", "main.js")));
});

test("--list는 모드마다 설명과 설치 상태를 보여 준다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { only: ["wt-menu"] }));
  fs.mkdirSync(path.join(home, "mods", "prs"));
  const r = cli("list", "--home", home);
  assert.equal(r.status, 0);
  const lines = r.stdout.trim().split("\n").slice(1);
  assert.equal(lines.length, inst.ALL.length);
  const line = (m) => lines.find((l) => l.startsWith(`  ${m} [`));
  assert.match(line("wt-menu"), /설치됨/);
  assert.match(line("prs"), /표시 없는/);
  assert.match(line("work"), /설치 안 됨.*Work 패널.*함께 설치: tabs-mine, wt-menu/);
});

test("모르는 모드 이름이나 함께 못 쓰는 옵션은 쓸 수 있는 이름과 함께 2로 끝난다", () => {
  const home = tempHome();
  let r = cli("mods", "--home", home, "--only", "work,nope");
  assert.equal(r.status, 2);
  assert.match(r.stdout, /알 수 없는 모드: nope/);
  for (const m of inst.ALL) assert.ok(r.stdout.includes(m), m);
  assert.deepEqual(fs.readdirSync(path.join(home, "mods")), []);
  r = cli("remove", "--home", home, "--mods", "x");
  assert.equal(r.status, 2);
  assert.throws(() => inst.parseArgs(["mods", "--home", home, "--only", "work", "--extras"]), /하나만/);
  assert.throws(() => inst.parseArgs(["remove", "--home", home]), /--mods/);
});

test("예전 work/.panels-added 기록은 단계별 기록으로 옮기고 되돌린 패널을 다시 넣지 않는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, false));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  for (const [m, f] of [["tabs-mine", ".tabs-swapped"], ["work", ".work-board-added"], ["prs", ".pr-board-added"]]) {
    fs.rmSync(path.join(home, "mods", m, f));
  }
  fs.writeFileSync(path.join(home, "mods", "work", ".panels-added"), "");
  const l = readJson(file);
  (function walk(n) {
    if (n.id === "panel-body") n.children = n.children.filter((k) => k.content.mod !== "prs");
    for (const c of n.children || []) walk(c);
  })(l);
  const text = JSON.stringify(l, null, 2) + "\n";
  fs.writeFileSync(file, text);
  quiet(() => inst.applyLayout(home, false));
  assert.equal(fs.readFileSync(file, "utf8"), text);
  assert.ok(!fs.existsSync(path.join(home, "mods", "work", ".panels-added")));
  assert.ok(fs.existsSync(path.join(home, "mods", "prs", ".pr-board-added")));
});

test("inbox는 tabs-mine과 함께 설치돼 오른쪽 패널에 inbox-board를 한 번만 더하고, 제거하면 뺀다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { only: ["inbox"] }));
  assert.ok(fs.existsSync(path.join(home, "mods", "tabs-mine", "main.js")));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  const count = () => (JSON.stringify(readJson(file)).match(/"mod":\s*"inbox"/g) ?? []).length;
  assert.equal(count(), 1);
  assert.ok(fs.existsSync(path.join(home, "mods", "inbox", ".board-added")));
  quiet(() => inst.applyLayout(home, false));
  assert.equal(count(), 1);
  quiet(() => inst.removeMods(home, ["inbox"]));
  assert.equal(count(), 0);
});

test("memo는 tabs-mine과 함께 설치돼 오른쪽 패널에 memo-board를 한 번만 더하고, 제거하면 뺀다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { only: ["memo"] }));
  assert.ok(fs.existsSync(path.join(home, "mods", "tabs-mine", "main.js")));
  assert.ok(fs.existsSync(path.join(home, "mods", "memo", "memo.cjs")));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  const count = () => (JSON.stringify(readJson(file)).match(/"mod":\s*"memo"/g) ?? []).length;
  assert.equal(count(), 1);
  assert.ok(fs.existsSync(path.join(home, "mods", "memo", ".board-added")));
  quiet(() => inst.applyLayout(home, false));
  assert.equal(count(), 1);
  quiet(() => inst.removeMods(home, ["memo"]));
  assert.equal(count(), 0);
});

test("path-menu는 레이아웃 link_handlers 끝에 한 번만 넣고, 제거하면 원래 목록으로 돌린다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { only: ["path-menu"] }));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  fs.writeFileSync(file, JSON.stringify({ ...clonedMain(), link_handlers: ["my-viewer"] }, null, 2) + "\n");
  quiet(() => inst.applyLayout(home, true));
  assert.deepEqual(readJson(file).link_handlers, ["my-viewer", "path-menu"]);
  assert.ok(fs.existsSync(path.join(home, "mods", "path-menu", ".link-handler-added")));
  quiet(() => inst.applyLayout(home, false));
  assert.deepEqual(readJson(file).link_handlers, ["my-viewer", "path-menu"]);
  quiet(() => inst.removeMods(home, ["path-menu"]));
  assert.deepEqual(readJson(file).link_handlers, ["my-viewer"]);
});

test("path-menu만 넣은 레이아웃도 우리 것으로 보고, 사용자가 뺀 link_handlers는 다시 넣지 않는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { only: ["path-menu"] }));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  assert.deepEqual(readJson(file).link_handlers, ["path-menu"]);
  fs.rmSync(path.join(home, ".herdr-installer-layout"));
  let { result } = quiet(() => inst.applyLayout(home, false));
  assert.equal(result.foreign, undefined);
  fs.writeFileSync(file, JSON.stringify(clonedMain(), null, 2) + "\n");
  quiet(() => inst.applyLayout(home, false));
  assert.deepEqual(readJson(file), clonedMain());
  // Herdr가 먼저 넣어 둔 경우: 겹쳐 넣지 않고, 제거하면 키까지 지운다.
  fs.rmSync(path.join(home, "mods", "path-menu", ".link-handler-added"));
  fs.writeFileSync(file, JSON.stringify({ ...clonedMain(), link_handlers: ["path-menu"] }, null, 2) + "\n");
  quiet(() => inst.applyLayout(home, false));
  assert.deepEqual(readJson(file).link_handlers, ["path-menu"]);
  quiet(() => inst.removeMods(home, ["path-menu"]));
  assert.deepEqual(readJson(file), clonedMain());
});

// ---- PO 훅: Claude Code 설정(settings.json)에 한 줄 넣기·빼기. 진짜 ~/.claude는 건드리지 않고 임시 폴더의 파일로만 시험한다.
function hookEnv() {
  const home = tempHome();
  quiet(() => inst.installMods(home, { only: ["inbox"] }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-claude-"));
  return { home, dir, file: path.join(dir, "settings.json"), script: path.join(home, "mods", "inbox", "po-hook.cjs") };
}
const ourCommands = (settings) => Object.values(settings.hooks ?? {}).flat().flatMap((g) => g.hooks ?? []).filter(inst.isOurHook);
const OTHER = { hooks: { Stop: [{ hooks: [{ type: "command", command: "herdr-hook stop" }] }], UserPromptSubmit: [{ matcher: "", hooks: [{ type: "command", command: "orca hook prompt", timeout: 3 }] }], PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi" }] }] }, theme: "dark", permissions: { allow: ["Bash(ls)"] } };

test("inbox 설치는 po-hook.cjs를 모드 폴더에 함께 복사한다(설정은 건드리지 않는다)", () => {
  const { script, dir } = hookEnv();
  assert.ok(fs.existsSync(script));
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("훅: 설정 파일이 없으면 만들고 Stop·UserPromptSubmit·SubagentStart·SubagentStop에 우리 줄만 넣는다", () => {
  const { home, file, script } = hookEnv();
  const r = inst.hookSettings(home, file);
  assert.equal(r.status, "installed");
  assert.equal(r.backup, undefined);
  const s = readJson(file);
  assert.deepEqual(Object.keys(s.hooks).sort(), ["Stop", "SubagentStart", "SubagentStop", "UserPromptSubmit"]);
  for (const ev of ["Stop", "UserPromptSubmit", "SubagentStart", "SubagentStop"]) assert.deepEqual(s.hooks[ev], [{ hooks: [{ type: "command", command: `node "${script}"`, timeout: 5 }] }]);
});

test("훅: 다른 훅·다른 키를 그대로 두고 우리 줄만 더하며, 쓰기 전에 백업한다", () => {
  const { home, file } = hookEnv();
  const text = JSON.stringify(OTHER, null, 4) + "\n";
  fs.writeFileSync(file, text);
  const r = inst.hookSettings(home, file, false, Date.UTC(2026, 0, 2, 3, 4, 5));
  assert.equal(r.status, "installed");
  assert.equal(fs.readFileSync(r.backup, "utf8"), text);
  assert.match(path.basename(r.backup), /^settings\.json\.bak-herdr-20260102030405$/);
  const s = readJson(file);
  assert.deepEqual(s.hooks.PreToolUse, OTHER.hooks.PreToolUse);
  assert.equal(s.theme, "dark");
  assert.deepEqual(s.permissions, OTHER.permissions);
  assert.deepEqual(s.hooks.Stop[0], OTHER.hooks.Stop[0]);
  assert.deepEqual(s.hooks.UserPromptSubmit[0], OTHER.hooks.UserPromptSubmit[0]);
  assert.equal(ourCommands(s).length, 4);
  assert.match(fs.readFileSync(file, "utf8"), /^\{\n {4}"hooks"/); // 들여쓰기 4칸과 끝 줄바꿈을 지킨다
  assert.ok(fs.readFileSync(file, "utf8").endsWith("\n"));
});

test("훅: 두 번 넣어도 한 번만 들어가고, 두 번째는 파일도 백업도 만들지 않는다", () => {
  const { home, dir, file } = hookEnv();
  fs.writeFileSync(file, JSON.stringify(OTHER, null, 2));
  inst.hookSettings(home, file);
  const first = fs.readFileSync(file, "utf8");
  const names = fs.readdirSync(dir).sort();
  const r = inst.hookSettings(home, file);
  assert.equal(r.status, "present");
  assert.equal(fs.readFileSync(file, "utf8"), first);
  assert.deepEqual(fs.readdirSync(dir).sort(), names);
  assert.equal(ourCommands(readJson(file)).length, 4);
});

test("훅: 이전 버전이 Stop·UserPromptSubmit만 넣어 둔 설정은 다시 설치하면 서브에이전트 두 이벤트만 더하고, 빼면 넷 다 빠진다(#160)", () => {
  const { home, file, script } = hookEnv();
  const cmd = `node "${script}"`;
  const old = { hooks: { Stop: [{ hooks: [{ type: "command", command: cmd, timeout: 5 }] }], UserPromptSubmit: [{ hooks: [{ type: "command", command: cmd, timeout: 5 }] }], SubagentStop: [{ hooks: [{ type: "command", command: "other-tool" }] }] } };
  fs.writeFileSync(file, JSON.stringify(old));
  assert.equal(inst.hookSettings(home, file).status, "installed");
  const s = readJson(file);
  assert.equal(ourCommands(s).length, 4);
  assert.equal(s.hooks.Stop.length, 1);
  assert.equal(s.hooks.UserPromptSubmit.length, 1);
  assert.equal(s.hooks.SubagentStart.length, 1);
  assert.deepEqual(s.hooks.SubagentStop[0], old.hooks.SubagentStop[0]); // 다른 도구의 SubagentStop 훅은 그대로 둔다
  assert.equal(s.hooks.SubagentStop.length, 2);
  assert.equal(inst.hookSettings(home, file, true).status, "removed");
  const after = readJson(file);
  assert.equal(ourCommands(after).length, 0);
  assert.deepEqual(after, { hooks: { SubagentStop: old.hooks.SubagentStop } });
});

test("훅: 설치 위치가 바뀌면 우리 줄의 명령만 새 경로로 고친다(줄이 늘지 않는다)", () => {
  const { home, file } = hookEnv();
  inst.hookSettings(home, file);
  const s = readJson(file);
  for (const ev of Object.keys(s.hooks)) s.hooks[ev][0].hooks[0].command = 'node "/old/place/mods/inbox/po-hook.cjs"';
  fs.writeFileSync(file, JSON.stringify(s));
  assert.equal(inst.hookSettings(home, file).status, "installed");
  const cmds = ourCommands(readJson(file));
  assert.equal(cmds.length, 4);
  assert.ok(cmds.every((h) => h.command === inst.hookCommand(inst.hookScript(home))));
});

test("훅: JSON을 읽지 못하거나 모양이 이상하면 아무것도 쓰지 않는다(백업도 임시 파일도 없다)", () => {
  const { home, dir, file } = hookEnv();
  const bad = ["{ not json", "[]", '"x"', JSON.stringify({ hooks: [] }), JSON.stringify({ hooks: { Stop: {} } }), JSON.stringify({ hooks: { Stop: [null] } }), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: "x" }] } })];
  for (const text of bad) {
    fs.writeFileSync(file, text);
    const r = inst.hookSettings(home, file);
    assert.equal(r.status, "invalid", text);
    assert.match(r.error, /건드리지 않았습니다/);
    assert.equal(fs.readFileSync(file, "utf8"), text);
    assert.deepEqual(fs.readdirSync(dir), ["settings.json"]);
    assert.equal(inst.hookSettings(home, file, true).status, "invalid", `remove: ${text}`);
    assert.equal(fs.readFileSync(file, "utf8"), text);
  }
});

test("훅: 스크립트가 설치돼 있지 않으면 넣지 않는다", () => {
  const home = tempHome();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-claude-"));
  const r = inst.hookSettings(home, path.join(dir, "settings.json"));
  assert.equal(r.status, "skipped");
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("훅 제거: 우리 줄만 빼고 다른 훅은 그대로, 비게 된 묶음·이벤트만 치운다", () => {
  const { home, file } = hookEnv();
  fs.writeFileSync(file, JSON.stringify(OTHER, null, 2));
  inst.hookSettings(home, file);
  const r = inst.hookSettings(home, file, true);
  assert.equal(r.status, "removed");
  assert.ok(r.backup);
  assert.deepEqual(readJson(file), OTHER);
  assert.equal(inst.hookSettings(home, file, true).status, "absent");
});

test("훅 제거: 우리가 만든 파일은 hooks 키까지 비우고, 파일이 없으면 만들지 않는다", () => {
  const { home, dir, file } = hookEnv();
  assert.equal(inst.hookSettings(home, file, true).status, "absent");
  assert.deepEqual(fs.readdirSync(dir), []);
  inst.hookSettings(home, file);
  inst.hookSettings(home, file, true);
  assert.deepEqual(readJson(file), {});
});

test("훅 제거: 한 묶음에 다른 훅과 함께 있던 우리 줄도 그것만 빠진다", () => {
  const { home, file } = hookEnv();
  const mixed = { hooks: { Stop: [{ hooks: [{ type: "command", command: "keep-me" }, { type: "command", command: `node "/x/mods/inbox/po-hook.cjs"`, timeout: 5 }] }] } };
  fs.writeFileSync(file, JSON.stringify(mixed));
  inst.hookSettings(home, file, true);
  assert.deepEqual(readJson(file), { hooks: { Stop: [{ hooks: [{ type: "command", command: "keep-me" }] }] } });
});

test("훅: 이름이 비슷한 다른 스크립트는 우리 것으로 보지 않는다", () => {
  assert.equal(inst.isOurHook({ command: 'node "/a/b/my-po-hook.cjs"' }), false);
  assert.equal(inst.isOurHook({ command: "po-hook.cjs.bak" }), false);
  assert.equal(inst.isOurHook({ command: 'node "C:\\Users\\a\\mods\\inbox\\po-hook.cjs"' }), true);
  assert.equal(inst.isOurHook({ command: 'node "/a/mods/inbox/po-hook.cjs"' }), true);
  assert.equal(inst.isOurHook({}), false);
  // 우리 표식(node "<home>/mods/inbox/po-hook.cjs")이 아닌 po-hook.cjs는 다른 사람의 훅이다: 설치·제거가 건드리지 않는다.
  assert.equal(inst.isOurHook({ command: 'node "/other/tools/po-hook.cjs"' }), false);
  assert.equal(inst.isOurHook({ command: 'node /a/mods/inbox/po-hook.cjs' }), false);
  assert.equal(inst.isOurHook({ command: 'node "/a/mods/inbox/po-hook.cjs" --extra' }), false);
  assert.equal(inst.isOurHook({ command: 'bash -c "node /a/mods/inbox/po-hook.cjs"' }), false);
});

test("훅: 심볼릭 링크로 연결된 설정 파일은 링크를 그대로 두고 대상 파일에 쓴다", () => {
  const { home, dir, file } = hookEnv();
  const real = path.join(dir, "real.json");
  fs.writeFileSync(real, JSON.stringify(OTHER));
  try { fs.symlinkSync(real, file); } catch { return; } // 심볼릭 링크를 못 만드는 환경은 건너뛴다
  inst.hookSettings(home, file);
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  assert.equal(ourCommands(readJson(real)).length, 4);
});

test("훅: 설정 파일의 권한과 BOM 없는 JSON을 지키고, 임시 파일을 남기지 않는다", () => {
  const { home, dir, file } = hookEnv();
  fs.writeFileSync(file, "\uFEFF" + JSON.stringify({ a: 1 }), { mode: 0o640 });
  inst.hookSettings(home, file);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  assert.equal(readJson(file).a, 1);
  assert.ok(fs.readdirSync(dir).every((n) => n === "settings.json" || n.startsWith("settings.json.bak-herdr-")));
});

test("훅 명령줄: --settings 경로로 넣고 빼며, 읽지 못하는 파일이면 1로 끝나고 그대로 둔다", () => {
  const { home, dir, file } = hookEnv();
  let r = cli("hook", "--home", home, "--settings", file);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /워커 보고 훅을 넣었습니다/);
  assert.equal(ourCommands(readJson(file)).length, 4);
  r = cli("hook", "--home", home, "--settings", file);
  assert.match(r.stdout, /이미 들어 있습니다/);
  r = cli("hook", "--home", home, "--settings", file, "--remove");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /워커 보고 훅을 뺐습니다/);
  assert.equal(ourCommands(readJson(file)).length, 0);
  fs.writeFileSync(file, "{ nope");
  r = cli("hook", "--home", home, "--settings", file);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /올바른 JSON이 아니라 건드리지 않았습니다/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ nope");
  assert.equal(cli("hook", "--home", home, "--settings").status, 2);
});

test("mods·remove 명령은 Claude 설정 파일을 건드리지 않는다(CLAUDE_CONFIG_DIR을 임시 폴더로 돌려 확인)", () => {
  const home = tempHome();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-claude-"));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir };
  assert.equal(spawnSync(process.execPath, [CLI, "mods", "--home", home, "--only", "inbox"], { encoding: "utf8", env }).status, 0);
  assert.equal(spawnSync(process.execPath, [CLI, "remove", "--home", home, "--mods", "inbox"], { encoding: "utf8", env }).status, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(inst.settingsPath({ CLAUDE_CONFIG_DIR: dir }), path.join(dir, "settings.json"));
});

// 예전 설치가 오른쪽 패널에 더해 둔 accounts-board 블록을 레이아웃에 되심는다.
function plantAccountsBoard(file) {
  const l = readJson(file);
  (function walk(n) {
    if (n.id === "panel-body") n.children.push({ id: "accounts-board", type: "block", content: { mod: "gh-accounts" } });
    for (const c of n.children || []) walk(c);
  })(l);
  fs.writeFileSync(file, JSON.stringify(l, null, 2) + "\n");
}
const countBoards = (file) => JSON.stringify(readJson(file)).match(/"id":"accounts-board"/g)?.length ?? 0;

test("--add gh-accounts는 오른쪽 패널을 더하지 않는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { add: ["gh-accounts"] }));
  assert.deepEqual(installed(home), ["gh-accounts"]);
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  assert.equal(countBoards(file), 0);
  assert.ok(!mods(readJson(file)).includes("gh-accounts"));
});

test("예전 설치가 더해 둔 accounts-board는 갱신(applyLayout)할 때 한 번 빠지고, 나머지 레이아웃은 그대로 둔다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { add: ["gh-accounts", "inbox"] }));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  plantAccountsBoard(file);
  assert.equal(countBoards(file), 1);
  quiet(() => inst.applyLayout(home, true));
  assert.equal(countBoards(file), 0);
  assert.ok(!mods(readJson(file)).includes("gh-accounts"));
  assert.ok(mods(readJson(file)).includes("inbox"), "다른 모드의 블록은 그대로여야 한다");
  const after = fs.readFileSync(file, "utf8");
  // 두 번째 갱신은 아무것도 바꾸지 않는다(멱등)
  quiet(() => inst.applyLayout(home, true));
  assert.equal(fs.readFileSync(file, "utf8"), after);
  assert.equal(countBoards(file), 0);
  assert.ok(fs.existsSync(path.join(home, "mods", "gh-accounts", ".board-dropped")));
});

test("accounts-board가 없는 레이아웃에서는 갱신해도 바뀌지 않는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { add: ["gh-accounts"] }));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  const before = fs.readFileSync(file, "utf8");
  quiet(() => inst.applyLayout(home, true));
  assert.equal(countBoards(file), 0);
  assert.deepEqual(mods(JSON.parse(before)).filter((m) => m === "gh-accounts"), []);
});

test("--remove gh-accounts는 남아 있는 accounts-board도 함께 되돌린다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { add: ["gh-accounts"] }));
  const file = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  plantAccountsBoard(file);
  assert.equal(countBoards(file), 1);
  quiet(() => inst.removeMods(home, ["gh-accounts"]));
  assert.equal(countBoards(file), 0);
  assert.ok(!fs.existsSync(path.join(home, "mods", "gh-accounts")));
});

test("settings는 기본 모드이고 tabs-mine이 기대며, gh-accounts를 함께 설치한다", () => {
  assert.ok(inst.CORE.includes("settings") && inst.CORE.includes("gh-accounts"));
  assert.ok(!inst.EXTRAS.includes("gh-accounts"));
  assert.deepEqual(inst.MODS["tabs-mine"].deps, ["settings"]);
  assert.deepEqual(inst.MODS.settings.deps, ["gh-accounts"]);
  const home = tempHome();
  quiet(() => inst.installMods(home, { only: ["settings"] }));
  assert.deepEqual(installed(home), ["settings", "gh-accounts"].sort((x, y) => inst.ALL.indexOf(x) - inst.ALL.indexOf(y)));
  for (const f of ["main.js", "mod.json"]) assert.ok(fs.existsSync(path.join(home, "mods", "settings", f)), f);
});

test("tabs-mine을 설치하면 settings와 gh-accounts가 함께 들어가고, settings만 제거하는 것은 막는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { only: ["tabs-mine"] }));
  assert.deepEqual(installed(home), ["tabs-mine", "settings", "gh-accounts"]);
  const { result } = quiet(() => inst.removeMods(home, ["settings"]));
  assert.deepEqual(result.blocked, ["tabs-mine"]);
  assert.ok(fs.existsSync(path.join(home, "mods", "settings")));
  quiet(() => inst.removeMods(home, ["tabs-mine", "settings", "gh-accounts"]));
  assert.deepEqual(installed(home), []);
});

// 대화(#59): 기본 레이아웃(터미널 모드)에서 main 칸만 대화로 바꾼 `<이름>-ui` 레이아웃.
const uiFile = (home) => path.join(home, "layouts", inst.LAYOUT_NAME + "-ui.json");
const findNode = (n, id) => (n.id === id ? n : (n.children || []).map((c) => findNode(c, id)).find(Boolean));

test("대화: inbox를 설치하면 main 칸만 대화(mode main)로 바뀐 -ui 레이아웃을 만든다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { add: ["inbox"] }));
  const base = cloneInto(home, inst.LAYOUT_NAME);
  const { result } = quiet(() => inst.applyLayout(home, true));
  assert.equal(result.ui, "created");
  const ui = readJson(uiFile(home));
  assert.deepEqual(findNode(ui, "main").content, { mod: "inbox", props: { mode: "main" } });
  // 사이드바·탭 줄·상태 줄은 그대로, 기본 레이아웃(터미널 모드)은 건드리지 않는다.
  assert.ok(mods(ui).includes("tabs-mine") && mods(ui).includes("workspace-status") && mods(ui).includes("agents"));
  assert.ok(findNode(readJson(base), "main").content.pane);
  assert.equal(ui.cloned_from, undefined);
  // #240: 대화 레이아웃에서는 왼쪽 Herdr 사이드바를 숨기고, 터미널 모드 레이아웃의 사이드바는 그대로 둔다.
  assert.equal(findNode(ui, "sidebar").hidden, true);
  assert.ok(!findNode(readJson(base), "sidebar").hidden);
});

test("대화(#240): 사이드바가 숨으면 탭 줄이 검색·Herdr 설정(업데이트 점)·기계 추가 입구를 맡는다", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "mods", "tabs-mine", "main.js"), "utf8");
  assert.match(src, /\.when\(!sidebar \|\| Boolean\(sidebar\.hidden\)/);
  for (const x of ['run("mod.open", { name: "picker" })', 'run("app.settings")', 'run("mod.open", { name: "machine-add" })', "updates()?.app?.ready"]) assert.ok(src.includes(x), x);
  // 창 버튼 자리: 숨은 사이드바의 폭은 빼지 않는다.
  assert.match(src, /sidebar\?\.hidden \? 0 :/);
});

test("대화: -ui 레이아웃에서는 오른쪽 패널의 예전 대화 블록(inbox-board)을 빼고, 그 블록이 열려 있었으면 첫 블록을 연다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, false));
  quiet(() => inst.installMods(home, { add: ["inbox"] }));
  const base = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  const layout = readJson(base);
  findNode(layout, "panel-body").active = "inbox-board";
  fs.writeFileSync(base, JSON.stringify(layout));
  quiet(() => inst.applyLayout(home, false));
  const body = findNode(readJson(uiFile(home)), "panel-body");
  assert.ok(!body.children.some((k) => k.id === "inbox-board" || (k.content?.mod === "inbox" && !k.content.props?.mode)), JSON.stringify(body));
  assert.equal(body.active, body.children[0].id);
  assert.ok(body.children.some((k) => k.content?.mod === "work"), "다른 패널 블록은 그대로");
  // 기본 레이아웃(터미널 모드)은 그대로 둔다.
  const kept = findNode(readJson(base), "panel-body");
  assert.equal(kept.active, "inbox-board");
  assert.ok(kept.children.some((k) => k.id === "inbox-board"));
  // 순수 함수: 넘긴 기본 레이아웃 객체도 바꾸지 않는다.
  const before = JSON.stringify(layout);
  inst.deriveUiLayout(layout);
  assert.equal(JSON.stringify(layout), before);
});

test("대화: main 칸이 content.tab active인 실제 모양도 바꾼다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { add: ["inbox"] }));
  const layout = clonedMain();
  findNode(layout, "main").content = { tab: "active", pane: { gap: 8, lone: true } };
  fs.writeFileSync(path.join(home, "layouts", inst.LAYOUT_NAME + ".json"), JSON.stringify(layout));
  quiet(() => inst.applyLayout(home, true));
  assert.deepEqual(findNode(readJson(uiFile(home)), "main").content, { mod: "inbox", props: { mode: "main" } });
});

test("대화: inbox가 없으면 만들지 않고, 두 번 실행해도 같다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, false));
  cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  assert.ok(!fs.existsSync(uiFile(home)));
  quiet(() => inst.installMods(home, { add: ["inbox"] }));
  quiet(() => inst.applyLayout(home, false));
  const once = fs.readFileSync(uiFile(home), "utf8");
  const { result } = quiet(() => inst.applyLayout(home, false));
  assert.equal(result.ui, "same");
  assert.equal(fs.readFileSync(uiFile(home), "utf8"), once);
});

test("대화: 기본 레이아웃이 바뀌면 따라가고, 사용자가 고친 파일은 다시 쓰지 않는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { add: ["inbox"] }));
  const base = cloneInto(home, inst.LAYOUT_NAME);
  quiet(() => inst.applyLayout(home, true));
  const layout = readJson(base);
  findNode(layout, "spaces").content.mod = "my-spaces";
  fs.writeFileSync(base, JSON.stringify(layout));
  const { result } = quiet(() => inst.applyLayout(home, false));
  assert.equal(result.ui, "updated");
  assert.ok(mods(readJson(uiFile(home))).includes("my-spaces"));
  const mine = fs.readFileSync(uiFile(home), "utf8").replace("my-spaces", "mine");
  fs.writeFileSync(uiFile(home), mine);
  findNode(layout, "spaces").content.mod = "other";
  fs.writeFileSync(base, JSON.stringify(layout));
  assert.equal(quiet(() => inst.applyLayout(home, false)).result.ui, "foreign");
  assert.equal(fs.readFileSync(uiFile(home), "utf8"), mine);
});

test("대화: 표시 없는 같은 이름 레이아웃은 건드리지 않고, inbox를 지우면 만든 파일만 지운다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, { add: ["inbox"] }));
  cloneInto(home, inst.LAYOUT_NAME);
  fs.writeFileSync(uiFile(home), '{"id":"root","type":"row"}');
  assert.equal(quiet(() => inst.applyLayout(home, true)).result.ui, "foreign");
  assert.equal(fs.readFileSync(uiFile(home), "utf8"), '{"id":"root","type":"row"}');
  fs.rmSync(uiFile(home));
  quiet(() => inst.applyLayout(home, false));
  assert.ok(fs.existsSync(uiFile(home)));
  const gone = quiet(() => inst.removeMods(home, ["inbox"]));
  assert.ok(!fs.existsSync(uiFile(home)));
  assert.match(gone.out, /터미널 모드'로 먼저 돌아오세요/); // 보던 -ui 레이아웃이 사라지니 먼저 돌아오라는 안내(review-59 R1 P3)
});

// #238: inbox를 남기고 다른 모드를 지우면 -ui 레이아웃도 되돌린 기본 레이아웃으로 다시 만든다(지운 모드의 블록이 남으면 대화 모드를 잃는다).
test("대화: work·prs를 지우면 -ui 레이아웃에서도 그 블록이 빠지고, 사용자가 고친 -ui는 그대로 둔다", () => {
  const setup = () => {
    const home = tempHome();
    quiet(() => inst.installMods(home, false));
    quiet(() => inst.installMods(home, { add: ["inbox"] }));
    cloneInto(home, inst.LAYOUT_NAME);
    quiet(() => inst.applyLayout(home, true));
    const ui = mods(readJson(uiFile(home)));
    assert.ok(ui.includes("work") && ui.includes("prs"), "설치 직후 -ui에 work·prs 블록이 있다");
    return home;
  };
  const home = setup();
  quiet(() => inst.removeMods(home, ["work", "prs"]));
  const ui = readJson(uiFile(home));
  assert.ok(!mods(ui).includes("work") && !mods(ui).includes("prs"), JSON.stringify(mods(ui)));
  assert.deepEqual(findNode(ui, "main").content, { mod: "inbox", props: { mode: "main" } });
  assert.equal(quiet(() => inst.applyLayout(home, false)).result.ui, "same");

  const edited = setup();
  const mine = fs.readFileSync(uiFile(edited), "utf8").replace('"id": "brand"', '"id": "my-brand"');
  assert.notEqual(mine, fs.readFileSync(uiFile(edited), "utf8"));
  fs.writeFileSync(uiFile(edited), mine);
  quiet(() => inst.removeMods(edited, ["work", "prs"]));
  assert.equal(fs.readFileSync(uiFile(edited), "utf8"), mine);
});

// 설정 창이 같은 출처의 설치기를 다시 돌리도록, 설치기는 출처를 settings 모드 폴더(.source.json)에 남긴다.
const sourceOf = (home) => readJson(path.join(home, "mods", "settings", inst.SOURCE_FILE));
test("출처 기록: 저장소 복제본에서 돌리면 그 herdr 폴더가, --ref를 주면 원격 브랜치가 남는다", () => {
  const home = tempHome();
  assert.equal(cli("mods", "--home", home, "--only", "inbox").status, 0);
  assert.deepEqual(sourceOf(home), { kind: "local", dir: path.join(__dirname, "..") });
  assert.equal(cli("mods", "--home", home, "--only", "inbox", "--ref", "feature/126-settings").status, 0);
  assert.deepEqual(sourceOf(home), { kind: "remote", ref: "feature/126-settings" });
  // 가지를 주지 않은 원격 설치는 HEAD(저장소 기본 브랜치)로 남는다(#372)
  assert.equal(cli("mods", "--home", home, "--only", "inbox", "--ref", "HEAD").status, 0);
  assert.deepEqual(sourceOf(home), { kind: "remote", ref: "HEAD" });
  // 다시 복제본에서 갱신하면 복제본으로 돌아온다
  assert.equal(cli("mods", "--home", home).status, 0);
  assert.equal(sourceOf(home).kind, "local");
});

// 설정 창의 함께 제거: 쓰는 모드까지 한 번에 넘기면 막히지 않고 모두 지운다(#238).
test("함께 제거: 쓰는 모드를 같이 넘기면 막히지 않고 모두 지운다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, false));
  const { result } = quiet(() => inst.removeMods(home, ["work", "prs"]));
  assert.deepEqual(result.blocked, []);
  assert.ok(!installed(home).includes("work") && !installed(home).includes("prs"));
  const r = cli("remove", "--home", home, "--mods", "wt-menu,schedules");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const m of ["wt-menu", "schedules"]) assert.ok(!installed(home).includes(m), m);
});

test("remove --ref는 실제로 돌린 원격 브랜치를 출처로 남기고, 막히면 남기지 않는다", () => {
  const home = tempHome();
  quiet(() => inst.installMods(home, false));
  assert.equal(sourceOf(home).kind, "local");
  assert.equal(cli("remove", "--home", home, "--mods", "work", "--ref", "feature/x").status, 2);
  assert.equal(sourceOf(home).kind, "local", "막힌 제거는 출처를 바꾸지 않는다");
  assert.equal(cli("remove", "--home", home, "--mods", "work,prs", "--ref", "main").status, 0);
  assert.deepEqual(sourceOf(home), { kind: "remote", ref: "main" });
  assert.equal(cli("remove", "--home", home, "--mods", "inbox", "--ref", "a b").status, 2);
  const sh = fs.readFileSync(path.join(__dirname, "..", "install.sh"), "utf8");
  assert.match(sh, /install\.cjs" remove [^\n]*\$\{REF_ARG:\+--ref "\$REF_ARG"\}/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "install.ps1"), "utf8"), /\$RemoveArgs \+= @\('--ref', \$Branch\)/);
});

test("--ref는 셸·주소에 안전한 브랜치 이름만 받는다", () => {
  const home = tempHome();
  for (const bad of ["", "main; rm -rf ~", "-x", "a b", "$(id)", "a`b`"]) {
    const r = cli("mods", "--home", home, "--ref", bad);
    assert.equal(r.status, 2, JSON.stringify(bad));
  }
  assert.equal(cli("mods", "--home", home, "--ref").status, 2);
  assert.ok(!fs.existsSync(path.join(home, "mods", "settings", inst.SOURCE_FILE)));
  assert.equal(cli("mods", "--home", home, "--ref", "release/1.2-x_y").status, 0);
});

test("install.sh는 AGENT_MODS_REF를 받고 이상한 값은 거절하며, 복제본에서 돌리면 복제본 경로를 남긴다", { skip: process.platform === "win32" }, () => {
  const home = tempHome();
  const sh = path.join(__dirname, "..", "install.sh");
  // inbox 같은 훅 모드는 Claude 설정을 건드리므로 쓰지 않고, 만약을 위해 설정 폴더도 임시 폴더로 돌린다.
  const run = (env, ...a) => spawnSync("sh", [sh, ...a], { encoding: "utf8", env: { ...process.env, HERDR_APP_HOME: home, CLAUDE_CONFIG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "herdr-claude-")), ...env } });
  const bad = run({ AGENT_MODS_REF: "main; echo hi" }, "--list");
  assert.equal(bad.status, 2);
  assert.match(bad.stdout, /AGENT_MODS_REF/);
  const ok = run({ AGENT_MODS_REF: "feature/x" }, "--only", "work");
  assert.equal(ok.status, 0);
  assert.deepEqual(sourceOf(home), { kind: "local", dir: path.join(__dirname, "..") }, "복제본에서 돌렸으니 브랜치 환경 변수와 상관없이 복제본이 출처다");
  // 기본은 HEAD(저장소 기본 브랜치)이고, HEAD 압축 파일은 archive/HEAD 로 받으며, 못 받으면 main 으로 한 번 더 받는다(#372).
  const shText = fs.readFileSync(sh, "utf8");
  assert.ok(/BRANCH="\$\{AGENT_MODS_REF:-HEAD\}"/.test(shText));
  assert.ok(shText.includes('HEAD) url="$REPO_URL/archive/HEAD.tar.gz"') && shText.includes('url="$REPO_URL/archive/refs/heads/$1.tar.gz"'));
  assert.ok(shText.includes("if ! fetch main; then") && !shText.includes("BRANCH=main"), "main 으로 받아도 기록할 ref 는 HEAD 로 둔다");
  const ps = fs.readFileSync(path.join(__dirname, "..", "install.ps1"), "utf8");
  assert.match(ps, /\$env:AGENT_MODS_REF/);
  assert.match(ps, /else \{ 'HEAD' \}/);
  assert.ok(ps.includes('"$RepoUrl/archive/HEAD.zip"') && ps.includes("(& $ZipUrl 'main')") && !ps.includes("$Branch = 'main'"));
});

test("원격 install.sh는 기본 브랜치(HEAD)를 archive/HEAD 로 받고, 못 받으면 main 으로 한 번 더 받고 출처는 HEAD 로 남긴다(#372)", { skip: process.platform === "win32" }, () => {
  const home = tempHome();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-remote-"));
  // 저장소 밖에서 돌리도록 install.sh만 복사하고, 받은 압축 파일의 install.cjs는 넘겨받은 인자만 찍는다.
  const sh = path.join(tmp, "install.sh");
  fs.copyFileSync(path.join(__dirname, "..", "install.sh"), sh);
  const src = path.join(tmp, "src", "agent-mods-x", "herdr");
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, "install.cjs"), "console.log('args=' + process.argv.slice(2).join(' '));\n");
  const tgz = path.join(tmp, "src.tgz");
  assert.equal(spawnSync("tar", ["-czf", tgz, "-C", path.join(tmp, "src"), "agent-mods-x"]).status, 0);
  // 가짜 curl(curl -fsSL <주소> -o <파일>): 받은 주소를 적고, OK_URL에 맞는 주소만 압축 파일을 내준다.
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh\nurl=$2; out=$4\necho "$url" >> "${tmp}/urls"\ncase "$url" in $OK_URL) cp "${tgz}" "$out"; exit 0 ;; esac\nexit 22\n`, { mode: 0o755 });
  const run = (env) => {
    fs.rmSync(path.join(tmp, "urls"), { force: true });
    const r = spawnSync("sh", [sh, "--remove", "memo"], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HERDR_APP_HOME: home, AGENT_MODS_REF: "", ...env } });
    return { ...r, urls: fs.readFileSync(path.join(tmp, "urls"), "utf8").trim().split("\n") };
  };
  const head = run({ OK_URL: "*/archive/HEAD.tar.gz" });
  assert.equal(head.status, 0, head.stdout + head.stderr);
  assert.deepEqual(head.urls, ["https://github.com/xowjd913/agent-mods/archive/HEAD.tar.gz"]);
  assert.match(head.stdout, /args=remove --home \S+ --mods memo --ref HEAD/);
  const fell = run({ OK_URL: "*/archive/refs/heads/main.tar.gz" });
  assert.equal(fell.status, 0, fell.stdout + fell.stderr);
  assert.deepEqual(fell.urls, ["https://github.com/xowjd913/agent-mods/archive/HEAD.tar.gz", "https://github.com/xowjd913/agent-mods/archive/refs/heads/main.tar.gz"]);
  assert.match(fell.stdout, /기본 브랜치를 받지 못해 main 으로 다시 받습니다/);
  // 받기만 main 으로 하고 기록은 HEAD 로 남겨 다음 업데이트도 기본 브랜치를 따른다.
  assert.match(fell.stdout, /--ref HEAD/);
  // 이름을 준 브랜치는 main 으로 넘어가지 않는다.
  const named = run({ OK_URL: "none", AGENT_MODS_REF: "feature/x" });
  assert.deepEqual(named.urls, ["https://github.com/xowjd913/agent-mods/archive/refs/heads/feature/x.tar.gz"]);
  assert.match(named.stdout, /저장소를 내려받지 못했습니다/);
  assert.doesNotMatch(named.stdout, /args=/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("syncClaudeAccounts: claude-account 를 복사한 모드를 깔면 등록된 계정 폴더에 공통 설정을 연결하고 한 줄로 알린다", { skip: process.platform === "win32" && "계정 추가는 윈도우를 지원하지 않는다" }, () => {
  const ca = require("../claude-account/claude-account.cjs");
  const uh = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "herdr-sync-home-")));
  const ctx = ca.makeCtx({ home: uh, env: { HOME: uh } });
  fs.mkdirSync(path.join(uh, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(uh, ".claude", "CLAUDE.md"), "x");
  fs.writeFileSync(path.join(uh, ".claude", "settings.json"), "{}");
  const a = ca.add(ctx, "A");
  const dir = ca.dirFor(ctx, a.id);
  for (const n of fs.readdirSync(dir)) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, "settings.json"), "mine");
  const over = { home: uh, env: { HOME: uh } };
  const { result: none, out: o0 } = quiet(() => inst.syncClaudeAccounts(["prs"], over));
  assert.equal(none, null);
  assert.equal(o0, "");
  const { result, out } = quiet(() => inst.syncClaudeAccounts(["inbox"], over));
  assert.equal(result.accounts.length, 1);
  assert.match(out, /Claude 계정 폴더 1개에 공통 설정을 연결했습니다/);
  assert.match(out, new RegExp(`${a.id}/settings.json`));
  assert.ok(fs.lstatSync(path.join(dir, "CLAUDE.md")).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(dir, "settings.json"), "utf8"), "mine");
});

test("CLI: mods 설치는 HOME 의 계정 폴더에 공통 설정을 연결하고, 계정이 없으면 조용하다", { skip: process.platform === "win32" && "계정 추가는 윈도우를 지원하지 않는다" }, () => {
  const ca = require("../claude-account/claude-account.cjs");
  const uh = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "herdr-sync-cli-")));
  const home = tempHome();
  const env = { ...process.env, HOME: uh, USERPROFILE: uh };
  delete env.HERDR_INBOX_DIR;
  const run = () => spawnSync(process.execPath, [CLI, "mods", "--home", home, "--only", "inbox"], { encoding: "utf8", env });
  let r = run();
  assert.equal(r.status, 0);
  assert.ok(!/Claude 계정 폴더/.test(r.stdout));
  fs.mkdirSync(path.join(uh, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(uh, ".claude", "CLAUDE.md"), "x");
  const ctx = ca.makeCtx({ home: uh, env: { HOME: uh } });
  const a = ca.add(ctx, "A");
  fs.rmSync(path.join(ca.dirFor(ctx, a.id), "CLAUDE.md"), { force: true });
  r = run();
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Claude 계정 폴더 1개에 공통 설정을 연결했습니다/);
  assert.ok(fs.lstatSync(path.join(ca.dirFor(ctx, a.id), "CLAUDE.md")).isSymbolicLink());
});

// #214 resource-monitor: 상태 줄을 가로로 나눠 오른쪽에 붙이고, 제거하면 원래 블록 하나로 돌아온다. 상태 줄 높이(size)는 줄 쪽에 남는다.
const statusNode = (l) => l.children[1].children[2];
test("resource-monitor는 상태 줄 오른쪽에 붙고 제거하면 원래 모양으로 돌아온다", () => {
  for (const mod of ["workspace-status", "usage-status"]) {
    const l = clonedMain();
    Object.assign(statusNode(l), { size: { px: 28 }, window_drag: true });
    statusNode(l).content.mod = mod;
    const before = JSON.stringify(l);
    assert.equal(inst.addStatusSide(l, "status-resources", "resource-monitor"), null);
    const row = statusNode(l);
    assert.equal(row.id, "status");
    assert.equal(row.type, "row");
    assert.deepEqual(row.size, { px: 28 });
    assert.deepEqual(row.children.map((k) => k.content.mod), [mod, "resource-monitor"]);
    assert.equal(row.children[0].id, "status-main");
    assert.equal(row.children[0].window_drag, true);
    assert.equal(inst.dropStatusSide(l, "resource-monitor"), 1);
    assert.deepEqual(JSON.parse(JSON.stringify(l)), JSON.parse(before));
  }
});

test("resource-monitor를 붙인 뒤에도 usage-status 교체와 되돌리기가 안쪽 블록에서 맞는다", () => {
  const l = clonedMain();
  inst.addStatusSide(l, "status-resources", "resource-monitor");
  assert.equal(statusNode(l).children[0].content.mod, "workspace-status");
  assert.equal(inst.dropStatusSide(l, "resource-monitor"), 1);
  assert.equal(inst.dropStatusSide(l, "resource-monitor"), 0);
  assert.equal(inst.addStatusSide({ id: "root", type: "row", children: [] }, "status-resources", "resource-monitor"), "상태 줄(workspace-status) 블록을 찾지 못했습니다.");
});
