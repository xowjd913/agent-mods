// #422: the coordinator's "N안" card stays answerable after any other line of the person or the coordinator's next reply; only a press of its own button closes it (desk and phone).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const I = require("../mods/inbox/inbox.cjs");

const me = (ms, extra = {}) => ({ who: "me", ms, text: "다른 이야기", kind: "chat", ...extra });

test("desk: a plain line or the coordinator's reply leaves the card open", () => {
  assert.equal(I.choicePressed([me(10)], 5), false);
  assert.equal(I.choicePressed([me(10), { who: "po", ms: 12, text: "답을 기다립니다" }], 5), false);
  assert.equal(I.choicePressed([me(10, { kind: "answer" }), me(11, { kind: "verify" })], 5), false, "answers to a worker's card are not this card's button");
});

test("desk: a later button press closes it, an earlier one or none does not", () => {
  assert.equal(I.choicePressed([me(10, { kind: "choice", text: "1안 선택" })], 5), true);
  assert.equal(I.choicePressed([me(10, { text: " 2안 선택 " })], 5), true, "the word alone counts too (a record without kind)");
  assert.equal(I.choicePressed([me(3, { kind: "choice", text: "1안 선택" })], 5), false);
  assert.equal(I.choicePressed([], 5), false);
  assert.equal(I.choicePressed(null, 5), false);
});

test("desk: the next card is open although the older one was answered", () => {
  const lines = [me(10, { kind: "choice", text: "1안 선택" })];
  assert.equal(I.choicePressed(lines, 5), true);
  assert.equal(I.choicePressed(lines, 20), false);
});

test("phone: chat.js choicePressed gives the desk's answers", async () => {
  const c = await import(pathToFileURL(path.join(__dirname, "../../remote/pwa/chat.js")).href);
  assert.equal(c.choicePressed([{ at: 10, text: "다른 이야기" }], 5), false);
  assert.equal(c.choicePressed([{ at: 10, btn: false }], 5), false);
  assert.equal(c.choicePressed([{ at: 10, text: "1안 선택" }], 5), true);
  assert.equal(c.choicePressed([{ at: 10, btn: true }], 5), true);
  assert.equal(c.choicePressed([{ at: 3, btn: true }], 5), false);
});

test("main.js carries the same choicePressed as inbox.cjs", () => {
  const take = (s) => s.slice(s.indexOf("const choicePressed ="), s.indexOf("// #260: a line of the person is addressed"));
  const main = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  const cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
  assert.ok(take(main).length > 100);
  assert.equal(take(main), take(cjs));
});
