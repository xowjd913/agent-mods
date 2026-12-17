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

test("poAskLine: the whole question without a card, nothing under an open or short card, only the last line under a folded card", () => {
  const q = "배경 줄\n\n어느 쪽으로 갈까요?";
  assert.equal(I.poAskLine(q, null, false), q);
  assert.equal(I.poAskLine(q, { parts: [1, 2, 3, 4, 5] }, true), "");
  assert.equal(I.poAskLine(q, { parts: [1, 2] }, false), "");
  assert.equal(I.poAskLine(q, { parts: [1, 2, 3, 4, 5] }, false), "어느 쪽으로 갈까요?");
});

test("main.js poDecision draws the question through poAskLine, and main.js and inbox.cjs share its body", () => {
  const pick = (f) => { const s = fs.readFileSync(path.join(__dirname, "..", "mods", "inbox", f), "utf8"); const i = s.indexOf("function poAskLine("); assert.ok(i > 0, f); return s.slice(i, s.indexOf("\n}\n", i)); };
  assert.equal(pick("main.js"), pick("inbox.cjs"));
  assert.match(fs.readFileSync(path.join(__dirname, "..", "mods", "inbox", "main.js"), "utf8"), /q = poAskLine\(g\.question, card,/);
});

const MULTI = "**정리**\n- **상태**\n  - 워커 없음\n\n① 병합\n1안: 지금\n2안: 나중에\n② 순서\n1안: 앞에서\n2안: 뒤에서";
const GAPPED = "**정리**\n- **상태**\n  - 워커 없음\n\n1안: 하나로 묶습니다.\n참고로 이 줄은 선택지가 아닙니다.\n2안: 셋으로 나눕니다.";

test("#388: several questions or a plain line between options keep the option lines in the card text", async () => {
  const P = await import(require("node:url").pathToFileURL(path.join(__dirname, "..", "..", "remote", "pwa", "chat.js")).href);
  for (const text of [MULTI, GAPPED]) {
    assert.equal(I.decisionView(text)?.groups?.length === 1 && I.decisionView(text).groups[0].options.length >= 2, false);
    assert.match(I.poCardText(text).body, /1안/);
    assert.match(I.poCardText(text).body, /2안/);
    assert.equal(P.poChoices(text), null);
    assert.match(P.poCardText(text).body, /2안/);
  }
});

test("#388: a single question still gets buttons and no option lines in the card text, on the desk and the phone", async () => {
  const P = await import(require("node:url").pathToFileURL(path.join(__dirname, "..", "..", "remote", "pwa", "chat.js")).href);
  assert.ok(!/1안/.test(I.poCardText(TEXT).body));
  assert.equal(P.poChoices(TEXT).opts.length, 2);
  assert.ok(!/1안/.test(P.poCardText(TEXT).body));
});
