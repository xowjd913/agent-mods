"use strict";
// #226: the thread side pane's width can be dragged on its left edge, is kept within limits (the timeline beside it keeps its room) and is saved.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");
const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");

test("threadWidth: default 380, at least 260, never leaving the timeline under 360 of the column, broken values fall back", () => {
  assert.equal(I.THREAD_W_MIN, 260);
  assert.equal(I.THREAD_MAIN_MIN, 360);
  assert.equal(I.THREAD_W_KEY, "inbox.threadw");
  assert.equal(I.threadWidth(undefined, null), 380);
  assert.equal(I.threadWidth(null, 1200), 380);
  assert.equal(I.threadWidth("", 1200), 380);
  assert.equal(I.threadWidth("abc", 1200), 380);
  assert.equal(I.threadWidth("500", 1200), 500, "a saved string is read");
  assert.equal(I.threadWidth(10, 1200), 260, "the minimum");
  assert.equal(I.threadWidth(2000, 1200), 840, "the timeline keeps 360 of a 1200 column");
  assert.equal(I.threadWidth(380, 700), 340, "a narrower column narrows the saved width");
  assert.equal(I.threadWidth(380, 500), 260, "the minimum wins in a narrow column");
  assert.equal(I.threadWidth(2000, null), 2000, "an unknown column has no cap");
  assert.equal(I.threadWidth(300.6, 1200), 301);
});

test("the helper block is identical in main.js and inbox.cjs", () => {
  const grab = (s) => s.slice(s.indexOf("const THREAD_W_MIN"), s.indexOf("const threadWidth") + 500).split("\n").slice(0, 7).join("\n");
  const cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
  assert.ok(grab(MAIN).includes("return Math.max(THREAD_W_MIN"));
  assert.equal(grab(MAIN), grab(cjs));
});

test("wiring: a grip before the pane, the pane and the bubble cap use the dragged width, drag in the window mouse move, saved on release, read in init", () => {
  assert.match(MAIN, /this\.threadW = \(\(\) => \{ try \{ return shared\(THREAD_W_KEY\) \?\? null; \}/);
  assert.match(MAIN, /const grip = this\.threadGrip\(t\);[^\n]*\n\s*const tv = this\.threadView\(t, v, cx\);[\s\S]*?\.child\(grip\)\n\s*\.child\(this\.shellPanel\(t, "thread-pane", tv, this\.threadWidthNow\(\)\)\)/); // #313: built in the same order, each once
  assert.match(MAIN, /id\("thread-grip"\)[^\n]*cursor_col_resize\(\)/);
  assert.match(MAIN, /pointer\(e, cx\) \{\n    if \(this\.rdrag\) \{ this\.roomDrag\(e, cx\); return; \}\n    if \(this\.tdrag\) \{ this\.threadDrag\(e, cx\); return; \}/);
  assert.match(MAIN, /pointerUp\(cx, e\) \{\n(?:    [^\n]*pressOut[^\n]*\n)*    if \(this\.rdrag\) \{ this\.roomDragEnd\(cx\); return; \}\n    if \(this\.tdrag\) \{ this\.threadDragEnd\(cx\); return; \}/);
  assert.match(MAIN, /putShared\(THREAD_W_KEY, this\.threadW\)/);
  assert.match(MAIN, /return bubbleCap\(this\.threadWidthNow\(\), minInner\)/);
  assert.equal(/\.w\(THREAD_W\)/.test(MAIN), false, "no fixed pane width is left");
});

// Run the drag methods against a stub view.
function drive(over = {}) {
  const grab = (head, next) => { const a = MAIN.indexOf(head); return MAIN.slice(a, MAIN.indexOf(next, a)); };
  const src = `({ ${grab("  threadColW() {", "  threadWidthNow() {")}, ${grab("  threadWidthNow() {", "  threadGrip(t) {")}, ${grab("  threadDrag(e, cx) {", "  threadDragEnd(cx) {")}, ${grab("  threadDragEnd(cx) {", "\n  // The most px a message bubble")} })`;
  const saved = [];
  const g = { threadWidth: I.threadWidth, chatColW: I.chatColW, putShared: (k, v) => saved.push([k, v]), THREAD_W_KEY: I.THREAD_W_KEY, THREAD_W: 380, SLIM_W: 52 };
  const m = new Function(...Object.keys(g), `return ${src};`)(...Object.values(g));
  // a 1368px window with a 168px room list: a 1200px chat column
  const v = { tdrag: { x: 800, w: 380 }, threadW: null, winW: 1368, narrow: false, windowed: false, roomWidthNow: () => 168, ui: { press: true }, dirty: false, softNotify() {}, ...m, ...over };
  let notes = 0; const cx = { notify() { notes++; } };
  return { v, cx, saved, notes: () => notes };
}

test("dragging left widens, right narrows, within the limits; the width stays across draws; the release saves once and ends the drag", () => {
  const d = drive();
  assert.equal(d.v.threadWidthNow(), 380, "the default before any drag");
  d.v.threadDrag({ pressed_button: "left", position: { x: 700 } }, d.cx);
  assert.equal(d.v.threadW, 480);
  assert.equal(d.v.threadWidthNow(), 480, "the next draw uses the dragged width");
  d.v.threadDrag({ pressed_button: "left", position: { x: 0 } }, d.cx);
  assert.equal(d.v.threadW, 840, "the timeline keeps 360px");
  d.v.threadDrag({ pressed_button: "left", position: { x: 2000 } }, d.cx);
  assert.equal(d.v.threadW, 260, "the minimum");
  assert.equal(d.saved.length, 0, "nothing is saved while dragging");
  d.v.threadDrag({ pressed_button: "left", position: { x: 760 } }, d.cx);
  d.v.threadDragEnd(d.cx);
  assert.equal(d.v.tdrag, null);
  assert.equal(d.v.ui.press, false);
  assert.deepEqual(d.saved, [[I.THREAD_W_KEY, 420]]);
  // a later, narrower window: the saved width is clamped when drawn, the saved value itself is kept
  d.v.winW = 868; // a 700px column
  assert.equal(d.v.threadWidthNow(), 340);
  assert.equal(d.v.threadW, 420);
});

test("a move without the left button ends the drag and saves; a move without a position is ignored; a release with no move saves nothing", () => {
  const d = drive();
  d.v.threadDrag({ pressed_button: "left" }, d.cx);
  assert.equal(d.v.threadW, null);
  d.v.threadDrag({ position: { x: 700 } }, d.cx);
  assert.equal(d.v.tdrag, null);
  assert.equal(d.saved.length, 0, "no width was dragged: nothing to save");
  const e = drive({ threadW: 500 });
  e.v.threadDragEnd(e.cx);
  assert.deepEqual(e.saved, [[I.THREAD_W_KEY, 500]]);
});
