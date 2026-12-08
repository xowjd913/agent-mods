// #226: tinted inline pills in a chat message (chatPills): leader names, #issue / PR numbers, commit shas, branches, file paths, terminal ids and
// versions get a soft background of their kind, painted by the TextView's highlight_range over the token's source range (bold still gets none, R18).
// The look in the app is NOT verified here (no app run).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const pills = (s, o) => { const r = I.chatPills(s, o); return r.spans.map((x) => [x.kind, r.s.slice(x.start, x.end)]); };

test("#226 chatPills: each kind is found and spans point at the token in the new text", () => {
  const src = "lead-x 가 t1kt 에서 feature/226-po-removal 의 392a500ae 를 올림 (#431), herdr/mods/inbox/main.js:7381 수정, v1.2.3-rc.1";
  assert.deepEqual(pills(src, { names: ["lead-x"] }), [
    ["mention", "lead-x"], ["term", "t1kt"], ["branch", "feature/226-po-removal"], ["sha", "392a500ae"], ["issue", "#431"],
    ["path", "herdr/mods/inbox/main.js:7381"], ["version", "v1.2.3-rc.1"]]);
  const r = I.chatPills("see 392a500ae");
  assert.equal(r.s, "see `392a500ae`", "a bare sha is set in code (monospace)");
});

test("#226 chatPills: with the repo known, #N and a sha link to GitHub", () => {
  const r = I.chatPills("#12 and 392a500ae", { repo: "o/r" });
  assert.equal(r.s, "[#12](https://github.com/o/r/issues/12) and [`392a500ae`](https://github.com/o/r/commit/392a500ae)");
  assert.deepEqual(r.spans.map((x) => [x.kind, r.s.slice(x.start, x.end)]), [["issue", "#12"], ["sha", "392a500ae"]]);
});

test("#226 chatPills: a GitHub issue / PR / commit URL is shown short; other URLs and links stay", () => {
  const r = I.chatPills("PR https://github.com/o/r/pull/228 and https://github.com/o/r/commit/0123456789abcdef0123456789abcdef01234567.");
  assert.equal(r.s, "PR [#228](https://github.com/o/r/pull/228) and [`0123456`](https://github.com/o/r/commit/0123456789abcdef0123456789abcdef01234567).");
  assert.deepEqual(r.spans.map((x) => [x.kind, r.s.slice(x.start, x.end)]), [["issue", "#228"], ["sha", "0123456"]]);
  for (const s of ["https://example.com/a/b#5", "[문서](https://example.com/v1.2)", "<https://example.com/x>"]) assert.deepEqual(I.chatPills(s), { s, spans: [] }, s);
  const l = I.chatPills("[이슈](https://github.com/o/r/issues/7)");
  assert.equal(l.s, "[이슈](https://github.com/o/r/issues/7)");
  assert.deepEqual(l.spans.map((x) => [x.kind, l.s.slice(x.start, x.end)]), [["issue", "이슈"]]);
});

test("#226 chatPills: the code-span pill of mentionPills and a path link of linkPathsMd are tinted in place", () => {
  const m = I.chatPills(I.mentionPills("@lead-x 봐", ["lead-x"]));
  assert.deepEqual(m.spans.map((x) => [x.kind, m.s.slice(x.start, x.end)]), [["mention", "🤖 lead-x"]]);
  const p = I.chatPills("[main.js](file:///a/main.js) 와 `feature/x-y` 와 `v2.0`");
  assert.deepEqual(p.spans.map((x) => [x.kind, p.s.slice(x.start, x.end)]), [["path", "main.js"], ["branch", "feature/x-y"], ["version", "v2.0"]]);
});

test("#226 chatPills: no pills on ordinary words, numbers, fences or other code", () => {
  for (const s of ["deadbeef 1234567 a#5 &#123; and/or e.g. x.v1.2 vX t12 lead-nobody", "```\n#12 392a500ae feature/x\n```", "`npm run build` 와 `#12 쓰기`"])
    assert.deepEqual(I.chatPills(s, { names: ["lead-x"] }).spans, [], s);
  assert.equal(I.chatPills("```\n#12\n```\n#12").spans.length, 1, "after the fence closes, text is read again");
  assert.deepEqual(I.chatPills(undefined), { s: "", spans: [] });
});

test("#226 chatPills: spans are UTF-16 offsets (text before a token may hold emoji and Korean)", () => {
  const r = I.chatPills("😀 한글 #9");
  assert.equal(r.s.slice(r.spans[0].start, r.spans[0].end), "#9");
});

test("#226 pillRepo and pillTint: the most linked repo; a hex theme color with the pill alpha, else nothing", () => {
  assert.equal(I.pillRepo(["https://github.com/o/r/pull/1", "https://github.com/a/b/issues/2", "https://github.com/o/r/issues/3", null, "x"]), "o/r");
  assert.equal(I.pillRepo([]), "");
  assert.deepEqual(I.PILL_KINDS.filter((k) => !I.PILL_TINT[k]), [], "every kind has a tint");
  assert.equal(new Set(Object.values(I.PILL_TINT)).size, I.PILL_KINDS.length, "one tint per kind");
  assert.equal(I.pillTint({ ansi4: "#3b82f6" }, "mention"), "#3b82f62e");
  assert.equal(I.pillTint({ ansi4: "blue" }, "mention"), "");
  assert.equal(I.pillTint({}, "issue"), "");
});

test("#226 source: md() runs chatPills on every block and paints each span with highlight_range in its kind's tint", () => {
  const md = MAIN.slice(MAIN.indexOf("  md(id, src) {"), MAIN.indexOf("  mdFolded(id, src, t) {"));
  assert.match(md, /const p = this\.pillsOf\(wellFormed\(s0\), pillOpt\);/);
  assert.match(md, /for \(const sp of p\.spans\) \{ const c = pillTint\(th, sp\.kind\);/);
  assert.match(MAIN, /this\.tNow = t; \/\/ #226/);
});
