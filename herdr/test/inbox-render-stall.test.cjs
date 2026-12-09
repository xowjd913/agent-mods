// node --test herdr/test/inbox-render-stall.test.cjs
// #280: a cut-off draw is redrawn at once (a one-shot timer armed by the draw itself, pinTick only as the fallback), a slow draw leaves
// named checkpoints in diag.log, and a draw past its budget (or the retry after a cut) drops only the optional decorations.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const I = require("../mods/inbox/inbox.cjs");

const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8").replace(/\r\n/g, "\n");
const method = (name) => {
  const a = src.indexOf(`\n  ${name}(`);
  assert.ok(a > 0, name);
  return src.slice(a, src.indexOf("\n  }\n", a));
};
const NOW = 1_000_000_000_000;

test("drawCut: only the breadcrumb of that very draw counts (a later draw that reopened it does not)", () => {
  assert.equal(I.drawCut(NOW, NOW), true);
  assert.equal(I.drawCut(0, NOW), false); // the draw came back and cleared it
  assert.equal(I.drawCut(NOW + 30, NOW), false); // a newer draw is open: not the one the timer was armed for
  assert.equal(I.drawCut(undefined, NOW), false);
  assert.equal(I.drawCut(0, 0), false);
  assert.equal(I.drawCut(undefined, undefined), false);
});

test("overBudget: only an open draw, from DRAW_BUDGET_MS on", () => {
  assert.equal(I.DRAW_BUDGET_MS, 30);
  assert.equal(I.overBudget(0, NOW), false);
  assert.equal(I.overBudget(NOW - 29, NOW), false);
  assert.equal(I.overBudget(NOW - 30, NOW), true);
  assert.equal(I.overBudget(NOW - 100, NOW), true);
  assert.equal(I.overBudget(NOW - 10, NOW, 5), true);
});

test("cutPlan: the first cut redraws at once, repeats back off, the window forgets old cuts", () => {
  let h = [];
  const seq = [];
  for (let i = 0; i < 9; i++) { const p = I.cutPlan(h, NOW + i * 10); h = p.hist; seq.push([p.n, p.redrawMs, p.liteMs]); }
  assert.deepEqual(seq[0], [1, 0, 1500]);
  assert.deepEqual(seq[1], [2, 100, 3000]);
  assert.deepEqual(seq[2], [3, 200, 6000]);
  assert.deepEqual(seq[3], [4, 400, 12000]);
  assert.deepEqual(seq[4], [5, 800, 24000]);
  assert.deepEqual(seq[5], [6, 1600, 30000]);
  assert.deepEqual(seq[6], [7, 2000, 30000]); // capped: never a tight loop, never lite for ever
  assert.deepEqual(seq[8], [9, 2000, 30000]);
  const later = I.cutPlan(h, NOW + I.CUT_WINDOW_MS + 1000); // all older than the window
  assert.deepEqual([later.n, later.redrawMs, later.liteMs, later.hist.length], [1, 0, 1500, 1]);
  assert.equal(I.cutPlan(undefined, NOW).n, 1);
  assert.equal(I.cutPlan([NOW + 5000], NOW).n, 1); // a time from the future (clock jump) is dropped
});

test("cutPlan: a run of slow (not cut) draws stays lite for 3s at most, cuts keep the long backoff", () => {
  assert.equal(I.BUDGET_LITE_MAX_MS, 3000);
  let h = [];
  let last;
  for (let i = 0; i < 9; i++) { last = I.cutPlan(h, NOW + i * 10, I.BUDGET_LITE_MAX_MS); h = last.hist; assert.ok(last.liteMs <= 3000); }
  assert.equal(last.liteMs, 3000);
  assert.equal(I.cutPlan([], NOW, I.BUDGET_LITE_MAX_MS).liteMs, 1500);
  assert.match(method("degrade"), /kind === "cut" \? LITE_MAX_MS : BUDGET_LITE_MAX_MS\)/);
});

test("liteNow: lite until the deadline only", () => {
  assert.equal(I.liteNow(0, NOW), false);
  assert.equal(I.liteNow(undefined, NOW), false);
  assert.equal(I.liteNow(NOW + 1, NOW), true);
  assert.equal(I.liteNow(NOW, NOW), false);
});

test("stepText / stepSpans: numbers and fixed names only", () => {
  const steps = [["view", 4.4], ["entries", 9], ["shell", 20]];
  assert.equal(I.stepText(steps), "view@4ms entries@9ms shell@20ms");
  assert.equal(I.stepText([]), "");
  assert.equal(I.stepText(null), "");
  assert.equal(I.stepSpans(steps, 31), "view=5ms entries=11ms shell=11ms");
  assert.equal(I.stepSpans([], 31), "");
  assert.equal(I.stepSpans([["a", "x"]], 10), "a=0ms"); // junk numbers do not leak
});

test("main.js (#280): the pure helpers are the same lines as inbox.cjs's", () => {
  const pick = (s) => [/const RECOVER_MS = [^\n]*\n/, /const DRAW_BUDGET_MS = [^\n]*\n/, /const CUT_WINDOW_MS = [^\n]*\n/, /const drawCut = [^\n]*\n/, /const overBudget = [^\n]*\n/,
    /const cutPlan = [\s\S]*?\n\};\n/, /const liteNow = [^\n]*\n/, /const stepText = [^\n]*\n/, /const stepSpans = [\s\S]*?\n\};\n/].map((r) => s.match(r)?.[0]);
  assert.ok(pick(src).every(Boolean));
  assert.deepEqual(pick(src), pick(cjs));
});

test("main.js (#280): the draw arms its own recovery timer; onCut logs the true age, the last step and who noticed, then redraws (not while hidden)", () => {
  assert.match(method("armCut"), /cx\.timer\.after\(RECOVER_MS, \(\) => \{ if \(drawCut\(this\.rOpen, t0\)\) this\.onCut\(cx, Date\.now\(\), "timer"\); \}\)/);
  const full = method("full");
  assert.match(full.slice(0, 900), /this\.armCut\(cx\);/);
  const on = method("onCut");
  assert.match(on, /last step=\$\{last \? stepText\(\[last\]\) : "none"\}, by=\$\{by\}/);
  assert.match(on, /window\(\)\?\.visible === false\) return;/);
  assert.match(on, /plan\.redrawMs <= 0\) this\.ask\(cx, "cut"\)/);
  assert.match(method("pinTick"), /renderCut\(this\.rOpen, nowCut\)\) this\.onCut\(cx, nowCut, "tick"\)/);
  // the checkpoint log carries no message text: the names are literals
  assert.doesNotMatch(method("step"), /diag/);
  assert.match(method("step"), /if \(!\(this\.rOpen > 0\)\) return;/);
});

test("main.js (#280): a slow draw logs one numbers-only step line; lite only drops decorations, never the list or the input box", () => {
  assert.match(src, /draw steps: \$\{stepSpans\(this\.rSteps, ms\)\}/);
  assert.match(method("degrade"), /cutPlan\(kind === "cut" \? this\.cutHist : this\.budgetHist, now, kind === "cut" \? LITE_MAX_MS : BUDGET_LITE_MAX_MS\)/);
  assert.match(method("degrade"), /this\.ask\(cx, "lite-end"\)/);
  assert.match(method("budget"), /overBudget\(this\.rOpen, Date\.now\(\)\)/);
  // lite stays quiet: no section or mark disappears (only tooltips, header avatars and usage bars go)
  for (const m of ["spSection", "spSlim", "agSection", "navRemote", "navSlim", "navRail"]) assert.doesNotMatch(method(m), /this\.lite/, m);
  // the timeline and the composer are built the same in a lite draw
  for (const m of ["chatBox", "entryRow"]) assert.doesNotMatch(method(m), /this\.lite/, m);
  assert.doesNotMatch(src.slice(src.indexOf('const listBox'), src.indexOf('const room = v_flex().id("chat-area")')), /this\.lite/);
  // data memo only (a gpui element is single-use)
  assert.match(method("chCur"), /this\.chcMemo/);
});
