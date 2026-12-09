// node --test herdr/test/inbox-cold-md.test.cjs
// #305: right after a restart the Markdown memo is empty and the first draws converted every visible bubble at once (on top of the cold room build): the host
// cut the render off. md() now converts the first uncached text of a draw and the rest only within the draw budget; the others are drawn as plain text and a redraw is asked for.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const I = require("../mods/inbox/inbox.cjs");

const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const method = (name) => {
  const a = src.indexOf(`\n  ${name}(`);
  assert.ok(a > 0, name);
  return src.slice(a, src.indexOf("\n  }\n", a));
};
const NOW = 1_000_000_000_000;

test("mdBuildOk: the first conversion of a draw always runs, the rest only within the draw budget", () => {
  assert.equal(I.mdBuildOk(0, NOW - 500, NOW), true); // nothing converted yet: always, even far past the budget
  assert.equal(I.mdBuildOk(1, NOW - 10, NOW), true);
  assert.equal(I.mdBuildOk(1, NOW - I.DRAW_BUDGET_MS, NOW), false);
  assert.equal(I.mdBuildOk(5, NOW - 500, NOW), false);
  assert.equal(I.mdBuildOk(1, 0, NOW), true); // no draw open (a call outside render): no limit
  assert.equal(I.mdBuildOk(undefined, NOW - 500, NOW), true);
  assert.equal(I.mdBuildOk(2, NOW - 40, NOW, 50), true); // a different budget
  for (const [b, o, n] of [[0, NOW - 99, NOW], [1, NOW - 5, NOW], [3, NOW - 31, NOW], [2, 0, NOW]]) assert.equal(I.mdBuildOk(b, o, n), I.roomBuildOk(b, o, n));
});

test("tlMemoHas: asks the memo without building anything", () => {
  const t = `cold-md test text ${Math.random()}`;
  assert.equal(I.tlMemoHas("m", t), false);
  assert.equal(I.tlMemoHas("m", t), false, "asking does not fill the memo");
  I.mdText(t);
  assert.equal(I.tlMemoHas("m", t), true);
  assert.equal(I.tlMemoHas("nokind", t), false);
  assert.equal(I.tlMemoHas("m", undefined), I.tlMemoHas("m", ""));
});

test("mdColdHtml: the same words as escaped plain HTML, line breaks kept, never raw HTML", () => {
  assert.equal(I.mdColdHtml("a\nb"), "<p>a<br>b</p>");
  assert.equal(I.mdColdHtml("a\r\nb\rc"), "<p>a<br>b<br>c</p>");
  const h = I.mdColdHtml("<img src=x onerror=1> & \"q\" **bold** `code`");
  assert.ok(!/<img/.test(h) && h.includes("&lt;img") && h.includes("&amp;") && h.includes("&quot;q&quot;"));
  assert.ok(h.includes("**bold**") && h.includes("`code`"), "Markdown marks stay as typed (no conversion)");
  assert.equal(I.mdColdHtml(null), "<p></p>");
  assert.ok(!I.mdColdHtml("<pasted_content id=\"1\">\nhi\n</pasted_content id=\"1\">").includes("pasted_content"), "wrapper tags are removed as in mdText");
  assert.equal(I.tlMemoHas("m", "cold-md never converted"), false);
  I.mdColdHtml("cold-md never converted");
  assert.equal(I.tlMemoHas("m", "cold-md never converted"), false, "the stand-in does not build the Markdown memo");
});

test("main.js (#305): md() falls back to plain text past the budget, asks for a redraw, and keeps the pill flag and the #113 guard", () => {
  const md = method("md");
  assert.match(md, /const pv = this\.pillV;/);
  assert.match(md, /if \(this\.pillV\) \{ src = this\.pills\(src, this\.pillV\); this\.pillV = null; \}/, "the flag is consumed before the fallback decision");
  assert.match(md, /if \(!tlMemoHas\("m", src\)\) \{\n\s+if \(mdBuildOk\(this\.mdN \?\? 0, this\.rOpen, Date\.now\(\)\)\) this\.mdN = \(this\.mdN \?\? 0\) \+ 1;/);
  assert.match(md, /this\.mdLag = \(this\.mdLag \?\? 0\) \+ 1;/);
  assert.match(md, /this\.dirty = true; this\.dirtyWhy \|\|= "md-lag";/);
  assert.match(md, /return this\.text\(id, mdColdHtml\(plain\)\);/);
  assert.ok(md.indexOf("mdColdHtml") < md.indexOf("mdBlocks(mdText(src))"), "the fallback returns before any conversion");
  assert.match(method("text"), /html = wellFormed\(html\)/, "the fallback goes through text(), which keeps the lone-surrogate guard");
  assert.match(src, /const mdBuildOk = \(built, open, now, ms = DRAW_BUDGET_MS\) => !\(Number\(built\) >= 1\) \|\| !overBudget\(open, now, ms\);/);
  assert.match(src, /const tlMemoHas = \(kind, v\) => tlMemo\.get\(kind\)\?\.has\(String\(v \?\? ""\)\) === true;/);
});

test("main.js (#305): the counters reset per draw, the diag line names md-lag only when > 0, and view() has finer checkpoints", () => {
  assert.match(method("full"), /this\.mdN = 0; this\.mdLag = 0;/);
  assert.match(method("render"), /draw steps: \$\{stepSpans\(this\.rSteps, ms\)\}\$\{this\.mdLag > 0 \? ` md-lag=\$\{this\.mdLag\}` : ""\}/);
  const v = method("view");
  const at = (n) => v.indexOf(`this.step("${n}")`);
  const order = ["v-asks", "v-rooms", "v-tabs", "v-threads", "v-roots", "v-rx"].map(at);
  assert.ok(order.every((x) => x > 0), "all checkpoints exist");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "in the order the work runs");
  assert.ok(order[5] < v.indexOf("return { terms, solo, tabs"));
  assert.ok(v.indexOf('this.step("v-tabs")') > v.indexOf("const tabs = rooms.map"));
  // the step list is capped (40): the draw stays well inside it
  assert.match(method("step"), /a\.length < 40/);
  assert.ok((src.match(/this\.step\("/g) || []).length < 40);
});

test("#305 pill options: made once per name list, not per message or draw (#304 regression)", () => {
  const md = method("md");
  assert.match(md, /const pillOpt = this\.pillOptNow\(pv\);/);
  assert.doesNotMatch(md, /pillNm\.map\(/); // no label work per message
  const opt = method("pillOptNow");
  assert.match(opt, /by\.get\(names\)/); // kept per name list identity
  assert.match(opt, /hit\.nm === nm/); // a changed saved Korean name rebuilds the labels
  assert.match(opt, /sigs\.get\(sig\)/); // same names and labels in a new list: the converted pills stay
  const pn = method("pillNames");
  assert.match(pn, /terms \? "pillMemo" : "pillMemo0"/); // with and without the view: one memo each
});
