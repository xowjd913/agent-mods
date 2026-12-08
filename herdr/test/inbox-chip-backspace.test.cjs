// #226: Backspace right after an @mention chip must take the whole chip (its text and its token) in one step. Before, the draft mirror (#74) took a box
// that a Backspace emptied of its one chip for a wipe (no key press reaches the mod: the widget's Backspace binding stops it) and put the chip back, and
// a Backspace that left part of the chip's text ("@lead-") or a token entry behind was kept as is.
// Fakes only: how the real widget removes a chip on Backspace is NOT verified in the running app; the mod now finishes the job whatever it did.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const cut = (a, b) => { const i = MAIN.indexOf(a), j = MAIN.indexOf(b, i + 1); assert.ok(i >= 0 && j > i, a); return MAIN.slice(i, j); };
const Desk = new Function("draftWiped", "DRAFT_KEY_MS", "chipErase", `return class Desk { ownSet(st, v) { return st.set_value(v); }
  constructor(chat) { this.chat = chat; this.mirror = new Map(); this.keyAt = 0; this.notes = []; this.diag = (s) => this.notes.push(s); }
  ${cut("  keep(key, st, value) {", "  // #66: the chat box holds the draft")}
  ${cut("  chipCut(value, c) {", "  // Every box is looked at once per draw")}
}`)(I.draftWiped, I.DRAFT_KEY_MS, I.chipErase);

// A chat box with chips: content() = {text, tokens}; set_value takes a string (no tokens) or {text, tokens}; every write fires the change handler.
function box() {
  return {
    text: "", tokens: [], range: { start: 0, end: 0 }, onChange: null,
    value() { return this.text; },
    content() { return { text: this.text, tokens: this.tokens.map((x) => ({ range: { ...x.range }, token: { ...x.token } })) }; },
    selected_range() { return { ...this.range }; },
    set_selected_range(r) { this.range = { ...r }; },
    set_value(v) {
      if (typeof v === "string") { this.text = v; this.tokens = []; } else { this.text = v.text; this.tokens = (v.tokens ?? []).map((x) => ({ range: { ...x.range }, token: { ...x.token } })); }
      this.range = { start: this.text.length, end: this.text.length };
      this.onChange?.();
    },
  };
}
const chip = (name, start) => ({ range: { start, end: start + name.length + 1 }, token: { id: name, text: `@${name}`, label: `@${name}` } });
// The handler's first steps, as main.js runs them: guard, then chipCut, then keep.
function wire(d, st) {
  st.onChange = () => {
    const value = st.value();
    if (d.guard("chat", st, value)) return;
    d.keep("chat", st, d.chipCut(value));
  };
}
const handler = MAIN.slice(MAIN.indexOf('this.chat.on("change", (_e, c) => {'));

test("#226 chat change: chipCut runs after guard and before keep", () => {
  const g = handler.indexOf('this.guard("chat", this.chat, value)'), k = handler.indexOf('this.keep("chat", this.chat, value)'), x = handler.indexOf("value = this.chipCut(value, c);");
  assert.ok(g >= 0 && x > g && k > x, "guard, chipCut, keep in that order");
});

test("#226 chipErase: a Backspace that took one character of a chip takes the whole chip and its token", () => {
  const prev = { text: "hi @lead-x ok", tokens: [chip("lead-x", 3)] };
  const r = I.chipErase(prev, { text: "hi @lead- ok", tokens: [chip("lead-x", 3)] }, { start: 10, end: 10 });
  assert.deepEqual({ text: r.text, tokens: r.tokens, at: r.at, gone: r.gone }, { text: "hi  ok", tokens: [], at: 3, gone: 7 });
});

test("#226 chipErase: the later chips move back by the removed length; an untouched chip stays", () => {
  const a = chip("lead-a", 0), b = chip("lead-b", 8), prev = { text: "@lead-a @lead-b", tokens: [a, b] };
  const r = I.chipErase(prev, { text: "@lead- @lead-b", tokens: [a, b] }, { start: 7, end: 7 });
  assert.equal(r.text, " @lead-b");
  assert.deepEqual(r.tokens, [{ range: { start: 1, end: 8 }, token: b.token }]);
  assert.equal(I.chipErase(prev, { text: "@lead-a @lead-", tokens: [a, b] }, { start: 15, end: 15 }).text, "@lead-a ");
});

test("#226 chipErase: a chip the box already took whole but whose token entry stayed is cleaned; a clean removal or plain text is left alone", () => {
  const t = chip("lead-x", 0);
  const stale = I.chipErase({ text: "@lead-x go", tokens: [t] }, { text: " go", tokens: [t] }, { start: 7, end: 7 });
  assert.deepEqual({ text: stale.text, tokens: stale.tokens }, { text: " go", tokens: [] });
  assert.equal(I.chipErase({ text: "@lead-x go", tokens: [t] }, { text: " go", tokens: [] }, { start: 7, end: 7 }), null, "already right");
  assert.equal(I.chipErase({ text: "@lead-x go", tokens: [t] }, { text: "@lead-x g", tokens: [t] }, { start: 10, end: 10 }), null, "text after the chip");
  assert.equal(I.chipErase({ text: "@lead-x go", tokens: [] }, { text: "@lead- go", tokens: [] }, { start: 7, end: 7 }), null, "typed text, no chip");
  assert.equal(I.chipErase({ text: "@lead-x", tokens: [t] }, { text: "@lead-xy", tokens: [t] }, { start: 7, end: 7 }), null, "typing never removes");
});

test("#226 draftWiped: a box that held only one chip and went empty is not a wipe; a longer draft still is (#74)", () => {
  const only = { text: "@lead-x", content: { text: "@lead-x", tokens: [chip("lead-x", 0)] }, range: { start: 7, end: 7 } };
  assert.equal(I.chipOnly(only, ""), true);
  assert.equal(I.draftWiped(only, "", 0, 10_000), false);
  const more = { text: "@lead-x 봐 주세요", content: { text: "@lead-x 봐 주세요", tokens: [chip("lead-x", 0)] }, range: { start: 13, end: 13 } };
  assert.equal(I.draftWiped(more, "", 0, 10_000), true);
  assert.equal(I.chipOnly({ text: "@lead-x", content: "@lead-x" }, ""), false, "a plain-string content has no chips");
});

test("#226 재현: 칩 하나만 있는 입력칸에서 Backspace로 칩이 통째로 지워지면 다시 살아나지 않는다", () => {
  const st = box(), d = new Desk(st); wire(d, st);
  d.keyAt = Date.now() - 60_000; // the Backspace never reached the key handler
  st.text = "@lead-x"; st.tokens = [chip("lead-x", 0)]; st.range = { start: 7, end: 7 }; st.onChange();
  st.text = ""; st.tokens = []; st.range = { start: 0, end: 0 }; st.onChange(); // the widget took the chip whole
  assert.equal(st.text, "");
  assert.deepEqual(st.tokens, []);
  assert.equal(d.mirror.has("chat"), false);
});

test("#226 재현: Backspace가 칩 글자 하나만 지우면 칩 전체와 토큰을 한 번에 지운다", () => {
  const st = box(), d = new Desk(st); wire(d, st);
  st.text = "봐 @lead-x"; st.tokens = [chip("lead-x", 2)]; st.range = { start: 9, end: 9 }; st.onChange();
  st.text = "봐 @lead-"; st.range = { start: 8, end: 8 }; st.onChange(); // one character gone, the token entry left behind
  assert.equal(st.text, "봐 ");
  assert.deepEqual(st.tokens, []);
  assert.deepEqual(st.range, { start: 2, end: 2 });
  assert.equal(d.mirror.get("chat")?.text, "봐 ");
  assert.ok(d.notes.some((s) => s.startsWith("chip:")));
});

test("#226 회귀: 칩 뒤 글자를 지우는 Backspace와 다른 칩은 그대로 둔다", () => {
  const st = box(), d = new Desk(st); wire(d, st);
  const a = chip("lead-a", 0), b = chip("lead-b", 8);
  st.text = "@lead-a @lead-b hi"; st.tokens = [a, b]; st.range = { start: 18, end: 18 }; st.onChange();
  st.text = "@lead-a @lead-b h"; st.range = { start: 17, end: 17 }; st.onChange();
  assert.equal(st.text, "@lead-a @lead-b h");
  assert.equal(st.tokens.length, 2);
  st.text = "@lead-a @lead- h"; st.range = { start: 14, end: 14 }; st.onChange();
  assert.equal(st.text, "@lead-a  h");
  assert.deepEqual(st.tokens.map((x) => x.token.id), ["lead-a"]);
});
