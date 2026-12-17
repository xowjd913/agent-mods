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
  assert.equal(c.head, "You are a worker.");
  assert.equal(c.rest.split("\n").length, 2);
  assert.equal(c.more, true);
});

test("startCard: 짧은 프롬프트는 접을 것이 없고 긴 줄은 …로 줄인다", () => {
  assert.deepEqual(I.startCard("작업 시작"), { title: "", head: "작업 시작", english: false, rest: "", more: false });
  const c = I.startCard("x".repeat(300));
  assert.ok(c.head.endsWith("…") && c.more);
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

const ENGLISH = "# Worker r3 for #1487 — fix the login redirect\n\nYou are a worker under a coordinator.\n\n## Goal\nImplement the issue.\n## Rules\n- Read the docs first\n";

test("startCard: 요약 줄 없는 긴 영어 프롬프트는 # 없는 제목 한 줄, 본문 두 줄, 나머지는 접힌다", () => {
  const c = I.startCard(ENGLISH);
  assert.equal(c.title, "");
  assert.equal(c.head, "Worker r3 for #1487 — fix the login redirect");
  assert.equal(c.english, true);
  assert.equal(c.rest, "You are a worker under a coordinator.\nGoal");
  assert.equal(c.more, true);
  assert.ok(!/^#/.test(c.head) && ![c.head, ...c.rest.split("\n")].some((l) => l.startsWith("#")));
});

test("startCard: 한글 제목이면 영어 원문 표시가 없다", () => {
  assert.equal(I.startCard("# 로그인 리다이렉트 고치기\n본문").english, false);
});

test("startHead: 한줄 알림은 요약 제목, 없으면 첫 줄(영어면 표시)", () => {
  assert.equal(I.startHead("# Task\n요약: 로그인 고치기\n범위: a"), "로그인 고치기");
  assert.equal(I.startHead(ENGLISH), "Worker r3 for #1487 — fix the login redirect (영어 원문)");
  assert.equal(I.startHead("작업 시작합니다"), "작업 시작합니다");
  assert.equal(I.noticeText("lead", "시작", { body: ENGLISH }), "lead · 시작 · Worker r3 for #1487 — fix the login redirect (영어 원문)");
});

test("폰 chat.js: 데스크와 같은 규칙을 쓴다", async () => {
  const P = await import(require("node:url").pathToFileURL(path.join(__dirname, "../../remote/pwa/chat.js")).href);
  for (const body of [ENGLISH, "# Task\n요약: 제목\n범위: a\n\nEnglish", "작업 시작", "x".repeat(300), ""]) {
    assert.deepEqual(P.startCard(body), I.startCard(body));
    assert.equal(P.startHead(body), I.startHead(body));
  }
  assert.equal(P.noticeText("lead", "시작", { body: ENGLISH }), I.noticeText("lead", "시작", { body: ENGLISH }));
});
