// #378: 시작 말풍선은 프롬프트 맨 앞 "요약:" 블록만 카드로 보이고 원문은 접는다. 요약이 없으면 짧게 줄여 접는다.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");

test("startCard: # Task 바로 뒤 요약 블록이 제목과 범위가 되고 원문은 접힌다", () => {
  const body = "# Task: issue #1\n\n요약: 시작 말풍선을 카드로\n범위: 말풍선만\n제외: 번역\n\nYou are a worker.\n## Goal";
  assert.deepEqual(I.startCard(body), { title: "시작 말풍선을 카드로", rest: "범위: 말풍선만\n제외: 번역", more: true });
});

test("startCard: 요약 줄이 맨 앞이 아니면 쓰지 않고 앞부분만 줄여 보인다", () => {
  const body = "You are a worker.\n요약: 늦게 나온 줄\nline3\nline4";
  const c = I.startCard(body);
  assert.equal(c.title, "");
  assert.equal(c.rest.split("\n").length, 3);
  assert.equal(c.more, true);
});

test("startCard: 짧은 프롬프트는 접을 것이 없고 긴 줄은 …로 줄인다", () => {
  assert.deepEqual(I.startCard("작업 시작"), { title: "", rest: "작업 시작", more: false });
  const c = I.startCard("x".repeat(300));
  assert.ok(c.rest.endsWith("…") && c.more);
  assert.equal(I.startCard("").more, false);
});

test("main.js: startCard가 inbox.cjs와 같고 시작 보고는 startBody로 그린다", () => {
  const grab = (src) => src.slice(src.indexOf("const startCard"), src.indexOf("\n};\n", src.indexOf("const startCard")));
  const cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(grab(MAIN), grab(cjs));
  assert.match(MAIN, /it\.kind === "start", \(el\) => el\.child\(this\.startBody\(/);
});

test("startCard: 빈 줄 없이 # 제목이나 여덟 줄에서 끊어 본문이 카드에 들어가지 않는다", () => {
  const c = I.startCard("# Task\n요약: 제목\n범위: a\n## Goal\nEnglish body");
  assert.deepEqual(c, { title: "제목", rest: "범위: a", more: true });
  const many = I.startCard(["요약: t", ...Array.from({ length: 20 }, (_, i) => `l${i}`)].join("\n"));
  assert.equal(many.rest.split("\n").length, 7);
});
