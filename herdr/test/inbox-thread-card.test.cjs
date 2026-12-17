// #434: a thread's bubbles (a worker's report, its own lines) use the 코디네이터 card: the report's title without "[이름]", each "라벨: 값" line a section.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const PR = "https://github.com/xowjd913/agent-mods/pull/430";
const DONE = `브랜치: feature/428-activity-group\nSHA: 6ce83f2\nPR: ${PR}\n검증: 새 테스트 4건 통과\n참고: 데스크는 이미 한 줄`;
const phone = () => import(require("node:url").pathToFileURL(path.join(__dirname, "..", "..", "remote", "pwa", "chat.js")).href);

test("reportCardText: a worker report becomes a titled card, each field a section, its PR a link", () => {
  const c = I.reportCardText("[dev-428-activity-group] 완료 PR 올림", DONE);
  assert.equal(c.title, "완료 PR 올림");
  assert.equal(c.body, `## 브랜치\nfeature/428-activity-group\n## SHA\n6ce83f2\n## PR\n${PR}\n## 검증\n새 테스트 4건 통과\n## 참고\n데스크는 이미 한 줄`);
  assert.deepEqual(c.links, [PR]);
});

test("reportCardText: a bare label keeps the lines under it; code, indented lines, times and links are no fields", () => {
  const c = I.reportCardText("", "인수인계:\n/x/y.md\n```\nkey: value\n```\n  - 데스크: 고침\n12:30에 다시 봅니다\nhttps://example.com/a");
  assert.equal(c.title, "");
  assert.equal(c.body, "## 인수인계\n/x/y.md\n```\nkey: value\n```\n  - 데스크: 고침\n12:30에 다시 봅니다\nhttps://example.com/a");
  assert.equal(I.reportCardText("", "그냥 답입니다.\n12:30에 봅니다"), null, "a plain line stays a plain bubble");
  assert.equal(I.reportCardText("[x] 막힘", "").title, "막힘");
});

test("reportCardText: a body already in the 코디네이터's form is drawn by the same rule", () => {
  const c = I.reportCardText("", "- **핵심**\n  - 고쳤습니다\n- **다음**: 머지");
  assert.equal(c.body, "## 핵심\n- 고쳤습니다\n## 다음\n머지");
});

test("cardParts: headings, a code block and the lines between them", () => {
  assert.deepEqual(I.cardParts("## 브랜치\nfeature/1\n\n## 따라 하기\n```\nnpm test\n```\n끝"), [
    { t: "h", text: "브랜치" }, { t: "prose", md: "feature/1" }, { t: "h", text: "따라 하기" }, { t: "code", text: "npm test" }, { t: "prose", md: "끝" },
  ]);
});

test("reportCard: the report's own PR link is a button once; a non-PR link is none", () => {
  const c = I.reportCard("완료", DONE, PR);
  assert.equal(c.title, "완료");
  assert.deepEqual(c.parts.filter((p) => p.t === "h").map((p) => p.text), ["브랜치", "SHA", "PR", "검증", "참고"]);
  assert.deepEqual(c.links, [{ url: PR, label: "PR #430" }]);
  assert.deepEqual(I.reportCard("", "브랜치: a", "https://github.com/o/r/pull/9").links, [{ url: "https://github.com/o/r/pull/9", label: "PR #9" }]);
  assert.deepEqual(I.reportCard("", "브랜치: a", "https://github.com/o/r/issues/9").links, []);
  assert.equal(I.reportCard("", "그냥 답"), null);
});

test("sayCard: a worker's own '[이름] …' line with fields is a card; a plain line is not", () => {
  const c = I.sayCard("[dev-1] 리뷰 반영", "리뷰 반영\n브랜치: feature/1\n검증: 통과");
  assert.equal(c.title, "리뷰 반영");
  assert.deepEqual(c.parts.filter((p) => p.t === "h").map((p) => p.text), ["브랜치", "검증"]);
  assert.equal(I.sayCard("[dev-1] 확인했습니다", "확인했습니다"), null);
  assert.equal(I.sayCard("확인했습니다", "확인했습니다"), null);
  assert.equal(I.sayCard("메모", "검증: 통과").title, "", "no [이름]: the body alone");
});

test("the phone builds the same card text as the desk", async () => {
  const P = await phone();
  for (const [t, b] of [["[dev-428] 완료", DONE], ["", "인수인계:\n/x/y.md\n```\nk: v\n```"], ["[x] 막힘", "원인: 설정 없음"], ["", "그냥 답"]]) {
    assert.deepEqual(P.reportCardText(t, b), I.reportCardText(t, b), `${t} / ${b}`);
  }
});
