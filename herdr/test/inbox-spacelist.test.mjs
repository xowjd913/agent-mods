// node --test herdr/test/inbox-spacelist.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spaceRows, spaceBadge, gitTail, parseAheadBehind, spaceColor, spaceStatus, localSpace, SP_GIT_MS, AHEAD_BEHIND } from "../mods/inbox/spacelist.js";

const S = (o) => ({ index: 1, name: "s", named: true, folder: "/r", machine: null, branch: "main", active: false, status: null, tabs: [], ...o });

test("spaceRows: 로컬 스페이스만, index 순서, 문자열 id", () => {
  const rows = spaceRows([S({ id: 3, index: 2, name: "b" }), S({ id: "x", index: 1, name: "a", active: true }), S({ id: "r", index: 3, machine: "mac-2" })], []);
  assert.deepEqual(rows.map((r) => r.id), ["x", "3"]);
  assert.deepEqual(rows[0], { id: "x", name: "a", branch: "main", active: true, status: null, folder: "/r", channel: null });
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
  assert.match(mj, /run\("space\.new", \{ machine: "" \}\)/);
  assert.match(mj, /run\("space\.select", \{ id: r\.id \}\)/);
  assert.match(mj, /child\("스페이스"\)/);
  assert.match(mj, /\.children\(this\.spSection\(t, f\)\)/); // wide sidebar
  assert.match(mj, /\.children\(this\.spSlim\(t, f\)\)/); // narrow sidebar
  assert.match(mj, /this\.spGit\(cx\)/); // the counts are read from mainShell, in the background
  assert.doesNotMatch(mj, /await[^;\n]*spGit/);
});
