// node --test herdr/test/inbox-done-click.test.cjs
// #219: a 완료 card (and an announcement line) opens / closes in place without scrolling the list, and its opened report drops a first line
// that only repeats the card's 핵심 line.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const method = (s, head, end) => { const a = s.indexOf(head); assert.ok(a >= 0, head); const b = s.indexOf(end, a + head.length); return s.slice(a, b < 0 ? undefined : b); };
const item = (body, title = "[lead-x] 완료") => I.enrich({ v: 1, ts: "2026-12-07T01:16:29Z", leader: "lead-x", kind: "done", title, body, link: "https://github.com/o/r/pull/1412" });
const resultOf = (it) => I.noticeText("", "완료", it).replace(/^완료(?: · )?/, "");

test("doneParts: the first bullet equal to the card's 핵심 line goes, the rest stays", () => {
  const it = item("- 핵심: PR #1412 머지와 정리 완료.\n- 링크: https://x.test/1\n- 미검증: 실제 앱 확인.");
  const r = resultOf(it);
  assert.equal(r, "핵심: PR #1412 머지와 정리 완료.");
  const out = I.doneParts(it.parts, r);
  assert.equal(out.length, it.parts.length);
  assert.ok(!out[0].md.includes("핵심"));
  assert.ok(out[0].md.startsWith("- 링크:"));
  assert.ok(out[0].html.startsWith("<ul><li>링크:"));
  assert.ok(!out[0].html.includes("핵심"));
  assert.ok(out[0].html.includes("미검증"));
  assert.equal(it.parts[0].md.split("\n").length, 3); // the stored parts are not changed
});

test("doneKey: 핵심 prefix, list marker, ** and case are ignored", () => {
  assert.equal(I.doneKey("- **핵심**: PR #1 Done"), I.doneKey("PR #1 done"));
  assert.equal(I.doneKey("핵심 ： a  b"), "a b");
  assert.equal(I.doneKey(""), "");
});

test("doneParts: the card line without 핵심: still matches a bullet with it, and the other way round", () => {
  const parts = item("- 핵심: 배포 완료\n- 링크: L").parts;
  assert.ok(!I.doneParts(parts, "배포 완료")[0].md.includes("배포"));
  const plainFirst = item("배포 완료\n- 링크: L").parts; // a paragraph first line
  const out = I.doneParts(plainFirst, "핵심: 배포 완료");
  assert.ok(!out[0].md.includes("배포"));
  assert.ok(!out[0].html.includes("배포"));
});

test("doneParts: a different first line, no md, a non-prose first part or an empty result leave the parts as they are", () => {
  const it = item("- 핵심: A 완료\n- 링크: L");
  assert.equal(I.doneParts(it.parts, "B 완료"), it.parts);
  assert.equal(I.doneParts(it.parts, ""), it.parts);
  const noMd = [{ t: "prose", html: "<p>A 완료</p>" }];
  assert.equal(I.doneParts(noMd, "A 완료"), noMd);
  const code = [{ t: "code", text: "A 완료", html: "A 완료" }];
  assert.equal(I.doneParts(code, "A 완료"), code);
  assert.deepEqual(I.doneParts(null, "A"), []);
});

test("doneParts: a report that was only the 핵심 line keeps no empty part", () => {
  const it = item("- 핵심: A 완료\n\n```\nnpm test\n```");
  const out = I.doneParts(it.parts, "핵심: A 완료");
  assert.equal(out.length, it.parts.length - 1);
  assert.equal(out[0].t, "code");
});

test("main.js: the 완료 card and the announcement line open in place (holdPlace, no reveal), and the card body uses doneParts", () => {
  const card = method(MAIN, "  doneCard(t, e, top, id, when) {", "\n  }\n");
  assert.match(card, /const flip = \(_e, c\) => \{ this\.holdPlace\(\); this\.toggleOpen\(e\.s, e\.it\); c\.notify\(\); \};/);
  assert.doesNotMatch(card, /this\.reveal\(/);
  assert.match(card, /this\.body\(t, \{ \.\.\.e\.it, parts: doneParts\(e\.it\.parts, result\) \}, id\)/);
  const row = method(MAIN, "    if (isNotice(e)) {", "    const a = e.waiting");
  assert.match(row, /this\.holdPlace\(\); this\.toggleOpen\(e\.s, e\.it\); c\.notify\(\);/);
  assert.doesNotMatch(row, /this\.reveal\(/);
  const hold = method(MAIN, "  holdPlace() {", "\n");
  assert.match(hold, /this\.holdReading\(\);/);
  assert.match(hold, /this\.pin = \{ \.\.\.this\.pin, pinned: false \}/);
});

test("pin logic: an unpinned, held view is not pulled to the end by a row height change", () => {
  assert.equal(I.sizeFollow({ pinned: false, reading: true, quiet: false, prev: 100, h: 400 }).go, false);
});
