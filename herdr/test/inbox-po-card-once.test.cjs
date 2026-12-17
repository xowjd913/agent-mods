// #379: a 코디네이터 reply drawn as a card (its text without the option lines) must not be drawn a second time as the choice box's question.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const TEXT = "**정리**\n- **상태**\n  - 워커 없음\n\n1안: 하나로 묶습니다.\n2안: 셋으로 나눕니다.\n추천: 2안 (겹치지 않음)";

test("the card holds the text without the option lines, while decisionView's question is that same text", () => {
  I.setNames({ preset: "coordinator" });
  const card = I.parsePoLines(JSON.stringify({ ts: new Date().toISOString(), kind: "say", text: TEXT }))[0].card;
  assert.ok(card.parts.length > 0);
  assert.ok(!/1안/.test(JSON.stringify(card.parts)));
  const g = I.decisionView(TEXT).groups[0];
  assert.match(g.question, /워커 없음/);
});

test("main.js poDecision: with a card the question is not drawn again", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "mods", "inbox", "main.js"), "utf8");
  assert.match(src, /q = card \? "" : String\(g\.question \?\? ""\)\.trim\(\)/);
});
