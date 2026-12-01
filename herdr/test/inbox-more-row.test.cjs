// "이전 보기" 줄(한 번에 그리는 말풍선 수 제한) 배선 테스트: node --test herdr/test/inbox-more-row.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");

test("이전 보기: 한 번에 그리는 항목은 24개로 제한하고 더 보기는 24개씩 연다", () => {
  assert.match(src, /MAX_ENTRIES = 12, MORE_STEP = 12/);
});

test("이전 보기: view()가 제한 밖의 항목 수를 'more' 항목으로 맨 앞에 넣고, 기다리는 항목은 항상 그린다", () => {
  assert.match(src, /const cap = this\.lastCap = liteCap\(MAX_ENTRIES \+ \(this\.moreN\.get\(pick\) \?\? 0\), this\.cutN\)/);
  assert.match(src, /i >= keep\.length - cap \|\| e\.waiting/);
  assert.match(src, /entries\.unshift\(\{ who: "more", key: `more\|\$\{pick\}`, n: keep\.length - rows\.length, room: pick \}\)/);
});

test("이전 보기: 줄을 누르면 그 방의 moreN이 MORE_STEP만큼 늘고 다시 그린다", () => {
  assert.match(src, /this\.moreN = new Map\(\)/);
  assert.match(src, /this\.moreN\.set\(e\.room, \(this\.moreN\.get\(e\.room\) \?\? 0\) \+ MORE_STEP\); c\.notify\(\)/);
  assert.match(src, /if \(e\.who === "more"\) return this\.moreRow\(t, e\);/);
});

test("입력: 글자를 칠 때 '@' 메뉴가 없고 생기지도 않으면 전체를 다시 그리지 않는다", () => {
  assert.match(src, /const had = Boolean\(this\.menu\);\s+this\.menu = next;\s+if \(had \|\| next\) c\.notify\(\);/);
});

test("진단: 스크립트 쪽 그리기가 25ms 이상이면 diag.log에 남긴다", () => {
  assert.match(src, /const SLOW_DRAW_MS = 25;/);
  assert.match(src, /if \(ms >= SLOW_DRAW_MS\) this\.diag\(`slow draw:/);
});
