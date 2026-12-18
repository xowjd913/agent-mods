// node --test herdr/test/inbox-spacelist.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spaceRows, spaceBadge, gitTail, parseAheadBehind, spaceColor, spaceStatus, localSpace, anySpace, spaceGroups, spaceMove, spaceDropSide, LOCAL_LABEL, SP_GIT_MS, AHEAD_BEHIND, spaceCwd } from "../mods/inbox/spacelist.js";

const S = (o) => ({ index: 1, name: "s", named: true, folder: "/r", machine: null, branch: "main", active: false, status: null, tabs: [], ...o });

test("spaceRows: 로컬 스페이스만, index 순서, 문자열 id", () => {
  const rows = spaceRows([S({ id: 3, index: 2, name: "b" }), S({ id: "x", index: 1, name: "a", active: true }), S({ id: "r", index: 3, machine: "mac-2" })], []);
  assert.deepEqual(rows.map((r) => r.id), ["x", "3"]);
  assert.deepEqual(rows[0], { id: "x", name: "a", branch: "main", active: true, status: null, folder: "/r", machine: null, channel: null });
});
test("spaceRows: 그 스페이스의 채널(PO 있는 것 먼저, 보관한 것은 빼고)을 붙인다", () => {
  const chans = [{ id: "c0", space: "1", po: "p0", archived: true }, { id: "c1", space: "1", po: null }, { id: "c2", space: "1", po: "p2" }, { id: "c3", space: "2" }];
  const rows = spaceRows([S({ id: "1", index: 1 }), S({ id: "2", index: 2 }), S({ id: "9", index: 3 })], chans);
  assert.equal(rows[0].channel.id, "c2");
  assert.equal(rows[1].channel.id, "c3");
  assert.equal(rows[2].channel, null);
});
test("spaceRows: 목록을 못 읽으면(null·배열 아님) 빈 목록, 이상한 항목은 건너뜀", () => {
  assert.deepEqual(spaceRows(null, null), []);
  assert.deepEqual(spaceRows({}, []), []);
  assert.deepEqual(spaceRows([null, { name: "no id" }, S({ id: "a", branch: "", folder: "" })], null).map((r) => [r.id, r.branch, r.folder]), [["a", null, null]]);
});
test("spaceRows: 거르는 함수를 넓히면 원격 스페이스도 나온다 (다음 단계의 이음매)", () => {
  const list = [S({ id: "a" }), S({ id: "b", index: 2, machine: "m" })];
  assert.equal(spaceRows(list, []).length, 1);
  assert.equal(spaceRows(list, [], () => true).length, 2);
  assert.equal(localSpace({ machine: null }), true);
  assert.equal(localSpace({ machine: "m" }), false);
});
test("spaceBadge: 앞의 이모지, 아니면 첫 글자 대문자", () => {
  assert.equal(spaceBadge("🚀 rocket"), "🚀");
  assert.equal(spaceBadge("👍🏽 ok"), "👍🏽");
  assert.equal(spaceBadge("herdr-mods"), "H");
  assert.equal(spaceBadge("한글"), "한");
  assert.equal(spaceBadge(""), "?");
  assert.equal(spaceBadge(null), "?");
});
test("gitTail: 0은 빼고, 브랜치가 없으면 빈 글", () => {
  assert.equal(gitTail({ branch: "main", ahead: 2, behind: 5 }), "main ↑2 ↓5");
  assert.equal(gitTail({ branch: "main", ahead: 0, behind: 5 }), "main ↓5");
  assert.equal(gitTail({ branch: "main", ahead: 3, behind: 0 }), "main ↑3");
  assert.equal(gitTail({ branch: "main" }), "main");
  assert.equal(gitTail({ branch: null, ahead: 2 }), "");
  assert.equal(gitTail(null), "");
});
test("parseAheadBehind: 숫자 두 개만 받는다", () => {
  assert.deepEqual(parseAheadBehind("2\t5\n"), { ahead: 2, behind: 5 });
  assert.deepEqual(parseAheadBehind("0 0"), { ahead: 0, behind: 0 });
  assert.equal(parseAheadBehind("fatal: no upstream configured for branch 'x'"), null);
  assert.equal(parseAheadBehind("2"), null);
  assert.equal(parseAheadBehind("-1\t3"), null);
  assert.equal(parseAheadBehind(""), null);
  assert.equal(parseAheadBehind(undefined), null);
});
test("spaceColor: ANSI 이름·#hex를 7자 hex로, 아니면 null", () => {
  assert.equal(spaceColor("ansi6", {}), "#22a99a");
  assert.equal(spaceColor("#AbCdEf", {}), "#AbCdEf");
  assert.equal(spaceColor("ansi7", { ansi7: "#111111" }), "#111111");
  assert.equal(spaceColor("ansi7", {}), null);
  assert.equal(spaceColor("#fff", {}), null);
  assert.equal(spaceColor(null, {}), null);
});
test("spaceStatus: 작업 중·기다림·완료만 점이 있다", () => {
  assert.deepEqual(spaceStatus("working"), { key: "working", label: "작업 중" });
  assert.deepEqual(spaceStatus("blocked"), { key: "blocked", label: "기다림" });
  assert.equal(spaceStatus("done").key, "done");
  assert.equal(spaceStatus("idle"), null);
  assert.equal(spaceStatus(null), null);
});
test("상수: 30초 주기와 rev-list 명령", () => {
  assert.equal(SP_GIT_MS, 30000);
  assert.deepEqual(AHEAD_BEHIND, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]);
});
test("spacelist.js는 herdr 모듈을 불러오지 않는다", () => {
  const src = fs.readFileSync(new URL("../mods/inbox/spacelist.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /from\s+["']herdr["']/);
});
test("main.js: 스페이스 구역이 사이드바에 이어져 있다 (#241)", () => {
  const mj = fs.readFileSync(new URL("../mods/inbox/main.js", import.meta.url), "utf8");
  assert.match(mj, /from "\.\/spacelist\.js"/);
  assert.match(mj, /"sp-add"/);
  assert.match(mj, /make\(\{ machine: machine \?\? "" \}\)/); // #243: another machine's sub-header gives its name (no folder picker there)
  assert.match(mj, /make\(\{ folder \}\)/); // #362: this computer's new space starts in the picked folder
  assert.match(mj, /run\("space\.select", \{ id: r\.id \}\)/);
  assert.match(mj, /child\("스페이스"\)/);
  assert.match(mj, /\.children\(this\.spSection\(t, f\)\)/); // wide sidebar
  assert.match(mj, /\.children\(this\.spSlim\(t, f\)\)/); // narrow sidebar
  assert.match(mj, /this\.spGit\(\);/); // the counts are noted from mainShell and read in the background after the draw (#313: spGitRun)
  assert.doesNotMatch(mj, /await[^;\n]*spGit/);
});

// #243: every machine's spaces, grouped per machine
test("spaceRows + anySpace: 원격 스페이스도 넣고 machine을 붙인다", () => {
  const rows = spaceRows([S({ id: "a", index: 1 }), S({ id: "r", index: 2, machine: "mac-2" })], null, anySpace);
  assert.deepEqual(rows.map((r) => [r.id, r.machine]), [["a", null], ["r", "mac-2"]]);
});
test("spaceGroups: 로컬만 있으면 머리줄 없는 한 묶음(지금 모습)", () => {
  const g = spaceGroups([S({ id: "a" }), S({ id: "b", index: 2 })], [{ name: null, layout: "ready" }], null);
  assert.equal(g.length, 1);
  assert.equal(g[0].head, false);
  assert.equal(g[0].label, LOCAL_LABEL);
  assert.deepEqual(g[0].rows.map((r) => r.id), ["a", "b"]);
  assert.deepEqual(spaceGroups(null, null, null).map((x) => [x.head, x.rows.length]), [[false, 0]]);
});
test("spaceGroups: 원격 머신이 있으면 이 컴퓨터 먼저, 그 뒤 이름 순; 연결 상태", () => {
  const spaces = [S({ id: "a" }), S({ id: "z", index: 2, machine: "zeta" }), S({ id: "m", index: 3, machine: "mac-2" })];
  const ms = [{ name: null, layout: "ready" }, { name: "mac-2", layout: "unavailable" }, { name: "beta", layout: "ready" }, { name: "gone", layout: "loading" }];
  const g = spaceGroups(spaces, ms, null);
  assert.deepEqual(g.map((x) => [x.machine, x.label, x.connected, x.head, x.rows.map((r) => r.id)]), [
    [null, LOCAL_LABEL, true, true, ["a"]],
    ["beta", "beta", true, true, []], // a connected machine with no space yet
    ["mac-2", "mac-2", false, true, ["m"]],
    ["zeta", "zeta", true, true, ["z"]], // not in machines(): its spaces say it is there
  ]);
});
test("spaceGroups: 연결된 원격 머신만 있어도 묶는다", () => {
  const g = spaceGroups([S({ id: "a" })], [{ name: "mac-2", layout: "ready" }], null);
  assert.deepEqual(g.map((x) => x.machine), [null, "mac-2"]);
});
test("spaceMove / spaceDropSide: 같은 머신 안에서만, 대상의 목록 위치 + 1", () => {
  const spaces = [S({ id: 1 }), S({ id: "b" }), S({ id: "c" }), S({ id: "r", machine: "mac-2" })];
  assert.deepEqual(spaceMove(spaces, "1", "c"), { id: 1, index: 3 }, "the host's own id");
  assert.deepEqual(spaceMove(spaces, "c", "1"), { id: "c", index: 1 });
  assert.equal(spaceMove(spaces, "b", "b"), null);
  assert.equal(spaceMove(spaces, "b", "r"), null, "another machine");
  assert.equal(spaceMove(spaces, "b", "nope"), null);
  assert.equal(spaceMove(null, "b", "c"), null);
  assert.equal(spaceDropSide(spaces, "1", "c"), "bottom");
  assert.equal(spaceDropSide(spaces, "c", "b"), "top");
  assert.equal(spaceDropSide(spaces, "b", "r"), null);
});

test("#362 spaceFolder / spaceFolderPlan / spaceMade", async () => {
  const { spaceFolder, spaceBusy, spaceFolderPlan, spaceMade } = await import("../mods/inbox/spacelist.js");
  assert.equal(spaceFolder(" ~/a/ ", "/Users/me"), "/Users/me/a");
  assert.equal(spaceFolder("~", "/Users/me"), "/Users/me");
  assert.equal(spaceFolder("/"), "/");
  assert.equal(spaceFolder("/a//"), "/a");
  assert.equal(spaceFolder("rel"), "");
  assert.equal(spaceFolder("/a\nb"), "");
  assert.equal(spaceBusy({ status: "working" }) && spaceBusy({ status: "blocked" }) && !spaceBusy({ status: "done" }) && !spaceBusy(null), true);
  const list = [S({ id: "s1", index: 0, name: "a", folder: "/a", status: "working" }), S({ id: "s2", index: 1, name: "b", named: false, folder: "" }), S({ id: "r", machine: "m2" })];
  assert.deepEqual(spaceFolderPlan(list, "s1", "/b"), { from: list[0], folder: "/b", args: { folder: "/b", name: "a" }, busy: true });
  assert.deepEqual(spaceFolderPlan(list, "s2", "/b", "/h").args, { folder: "/b" }, "an unnamed space keeps Herdr's own name");
  assert.ok(spaceFolderPlan(list, "s1", "/a/").error);
  assert.ok(spaceFolderPlan(list, "s2", "~", "/h").error, "home is its folder when empty");
  assert.ok(spaceFolderPlan(list, "r", "/b").error);
  assert.ok(spaceFolderPlan(list, "zz", "/b").error);
  assert.ok(spaceFolderPlan(list, "s1", "b").error);
  const after = [...list, S({ id: "n2", folder: "/c" }), S({ id: "n1", folder: "/b" })];
  assert.equal(spaceMade(after, ["s1", "s2", "r"], "/b").id, "n1");
  assert.equal(spaceMade(list, ["s1", "s2", "r"], "/b"), null);
});

test("spaceCwd: 이름 없는 스페이스의 folder가 보이는 이름과 다르면 첫 터미널 폴더(이름이 가리키는 상위 폴더)를 쓴다", () => {
  const G = "/Volumes/SSD/Git";
  const sp = S({ id: "a", name: "MascozLauncher", named: false, folder: `${G}/Mascoz`, tabs: [{ id: "t2", index: 2 }, { id: "t1", index: 1 }] });
  const panes = [{ tab: "t2", terminal: "x2", cwd: `${G}/Mascoz` }, { tab: "t1", terminal: "x1", cwd: `${G}/MascozLauncher/src` }];
  assert.equal(spaceCwd(sp, panes), `${G}/MascozLauncher`);
  assert.equal(spaceCwd(S({ name: "MascozPublisher", named: false, folder: "/Users/me", tabs: [{ id: "t", index: 1 }] }), [{ tab: "t", terminal: "y", cwd: `${G}/MascozPublisher` }], "/Users/me"), `${G}/MascozPublisher`);
});
test("spaceCwd: 이름과 folder가 맞거나, 사람이 붙인 이름이거나, 맞는 터미널이 없으면 folder 그대로", () => {
  const panes = [{ tab: "t", terminal: "x", cwd: "/g/Other" }];
  assert.equal(spaceCwd(S({ name: "Mascoz", named: false, folder: "/g/Mascoz/", tabs: [{ id: "t", index: 1 }] }), panes), "/g/Mascoz");
  assert.equal(spaceCwd(S({ name: "Mascoz", named: true, folder: "/g/Launcher", tabs: [{ id: "t", index: 1 }] }), [{ tab: "t", terminal: "x", cwd: "/g/Mascoz" }]), "/g/Launcher");
  assert.equal(spaceCwd(S({ name: "Launcher", named: false, folder: "/g/Mascoz", tabs: [{ id: "t", index: 1 }] }), panes), "/g/Mascoz");
  assert.equal(spaceCwd(S({ name: "Launcher", named: false, folder: "/g/Mascoz", tabs: [{ id: "t", index: 1 }] }), [{ tab: "t", terminal: null, cwd: "/g/Launcher" }]), "/g/Mascoz");
  assert.equal(spaceCwd(S({ name: "x", named: false, folder: "", tabs: [] }), null, "/Users/me"), "/Users/me");
});
