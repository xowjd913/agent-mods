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

test("mdBuildOk (#309): a conversion runs only while the draw is within MD_COLD_MS, the first one too", () => {
  assert.equal(I.MD_COLD_MS < I.DRAW_BUDGET_MS, true, "cold conversions stop before the draw budget turns the view lite");
  assert.equal(I.mdBuildOk(NOW - 5, NOW), true);
  assert.equal(I.mdBuildOk(NOW - (I.MD_COLD_MS - 1), NOW), true);
  assert.equal(I.mdBuildOk(NOW - I.MD_COLD_MS, NOW), false);
  assert.equal(I.mdBuildOk(NOW - 500, NOW), false, "#309: a late draw converts nothing, not even its first bubble");
  assert.equal(I.mdBuildOk(0, NOW), true); // no draw open (a call outside render, the warm-up): no limit
  assert.equal(I.mdBuildOk(NOW - 40, NOW, 50), true); // a different limit
  assert.equal(I.MD_WARM_MAX > 0 && I.MD_WARM_SLICE_MS > 0 && I.MD_WARM_SLICE_MS < I.RECOVER_MS, true, "one warm-up slice stays well under the host's time");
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
  assert.match(md, /if \(!tlMemoHas\("m", src\)\) \{\n\s+if \(mdBuildOk\(this\.rOpen, Date\.now\(\)\)\) this\.mdN = \(this\.mdN \?\? 0\) \+ 1;/);
  assert.match(md, /const q = \(this\.mdWarmQ \?\?= new Set\(\)\);\n\s+if \(q\.size < MD_WARM_MAX\) q\.add\(src\);/, "#309: the bubble left out is queued for the warm-up (bounded)");
  assert.match(md, /this\.mdLag = \(this\.mdLag \?\? 0\) \+ 1;/);
  assert.match(md, /this\.dirty = true; this\.dirtyWhy \|\|= "md-lag";/);
  assert.match(md, /return this\.text\(`\$\{id\}~cold`, mdColdHtml\(plain\)\);/, "#312: the stand-in has its own id");
  assert.ok(md.indexOf("mdColdHtml") < md.indexOf("mdBlocks(mdText(src))"), "the fallback returns before any conversion");
  assert.match(method("text"), /html = wellFormed\(html\)/, "the fallback goes through text(), which keeps the lone-surrogate guard");
  assert.match(src, /const MD_COLD_MS = 20, MD_WARM_MAX = 40, MD_WARM_SLICE_MS = 8;\nconst mdBuildOk = \(open, now, ms = MD_COLD_MS\) => !overBudget\(open, now, ms\);/);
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

test("main.js (#309): after a draw the queued bubbles are converted in short slices outside any draw, then one redraw is asked for", () => {
  assert.match(method("render"), /if \(this\.mdWarmQ\?\.size\) this\.mdWarm\(cx\);\n\s+this\.spGitSoon\(cx\);[^\n]*\n\s+return out;/);
  const w = method("mdWarm");
  assert.match(w, /if \(this\.mdWarmOn\) return;/, "one warm-up at a time");
  assert.match(w, /if \(this\.rOpen\) \{ this\.mdWarmOn = false; return; \}/, "never inside a draw");
  assert.match(w, /q\.delete\(src\); try \{ mdText\(src\); \} catch \{\} if \(Date\.now\(\) - t0 >= MD_WARM_SLICE_MS\) break;/);
  assert.match(w, /\(c \?\? cx\)\.timer\.after\(0, tick\)/, "the rest goes on in the next tick");
  assert.match(w, /this\.ask\(c \?\? cx, "md-warm"\)/);
  assert.match(src, /render cut off: .*md=\$\{this\.mdN \?\? 0\} lag=\$\{this\.mdLag \?\? 0\}, last step=/, "the cut line says how many conversions the cut draw ran");
});
