// #226: "@lead-x" of a known leader in a chat message is drawn as a pill. The TextView takes no inline element and no CSS (no highlight_range at all, R18), so the pill is a Markdown inline code span with a bot glyph: the view's own gray, rounded code background. The look in the app is
// NOT verified here (no app run); the strict render test (inbox-render-strict) draws the rows on the single-use runtime.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const K = ["lead-x", "lead-agent-templates"];

test("#226 mentionPills: a known leader becomes an inline-code pill with the bot glyph; the rest of the text stays", () => {
  assert.equal(I.mentionPills("@lead-x 봐 주세요", K), "`🤖 lead-x` 봐 주세요");
  assert.equal(I.mentionPills("앞 @lead-x, 그리고 @lead-agent-templates.", K), "앞 `🤖 lead-x`, 그리고 `🤖 lead-agent-templates`.");
  assert.equal(I.mentionPills("줄1\n@lead-x", K), "줄1\n`🤖 lead-x`");
});

test("#226 mentionPills: unknown names, @here, e-mail-like text, code spans and fences stay as written", () => {
  assert.equal(I.mentionPills("@lead-nobody 와 @here", K), "@lead-nobody 와 @here");
  assert.equal(I.mentionPills("me@lead-x.dev", K), "me@lead-x.dev");
  assert.equal(I.mentionPills("`@lead-x` 그대로, @lead-x 바꿈", K), "`@lead-x` 그대로, `🤖 lead-x` 바꿈");
  assert.equal(I.mentionPills("```\n@lead-x\n```\n@lead-x", K), "```\n@lead-x\n```\n`🤖 lead-x`");
  assert.equal(I.mentionPills("홀로 ` 백틱 @lead-x", K), "홀로 ` 백틱 @lead-x", "a stray backtick: the line is left alone");
  assert.equal(I.mentionPills("@lead-x", []), "@lead-x", "no known leaders: nothing changes");
  assert.equal(I.mentionPills(undefined, K), "");
});

test("#226 mentionPills: a pill survives the Markdown preparation of md() as an inline code span", () => {
  const md = I.mdText(I.mentionPills("@lead-x 확인 부탁", K));
  assert.match(md, /`🤖 lead-x`/);
});

test("#226 source: 나 / 코디네이터 / a leader's say line pass through pills(); known = report logs + live agent terminals", () => {
  const row = MAIN.slice(MAIN.indexOf("  entryRow(t, e, v, cx) {"), MAIN.indexOf('    if (e.who === "fold") return this.foldRow'));
  assert.match(row, /const words = this\.pills\(bp\.text, v\);/);
  assert.match(row, /if \(e\.who === "po"\) \{\n      this\.pillV = v;[^\n]*\n[\s\S]*?this\.mdFolded\(id, e\.text, t\)/);
  assert.match(row, /startsWith\("l:"\)\) \{[^\n]*\n      this\.pillV = v;[^\n]*\n[\s\S]*?this\.mdFolded\(id, e\.it\.body, t\)/);
  const md = MAIN.slice(MAIN.indexOf("  md(id, src) {"), MAIN.indexOf("    const view = (vid0, s0, bold)"));
  assert.match(md, /if \(this\.pillV\) \{ src = this\.pills\(src, this\.pillV\); this\.pillV = null; \}/, "one md() call takes the pills, then the flag is cleared");
  const names = MAIN.slice(MAIN.indexOf("  pillNames(v) {"), MAIN.indexOf("  pills(src, v) {"));
  assert.match(names, /this\.data\?\.leaders/);
  assert.match(names, /isAgentName/);
  assert.equal((MAIN.match(/highlight_range/g) || []).length, 0, "R18: no highlight_range anywhere in main.js (no bold band, no pill tint)");
  assert.match(md, /const pv = this\.pillV;/);
});

test("#304 mentionPills: label shows the display name; empty/missing label falls back; backticks and newlines are stripped", () => {
  const ko = (n) => (n === "lead-x" ? "엑스" : "");
  assert.equal(I.mentionPills("@lead-x 봐 @lead-agent-templates", K, ko), "`🤖 엑스` 봐 `🤖 lead-agent-templates`");
  assert.equal(I.mentionPills("@lead-x", K, () => ""), "`🤖 lead-x`");
  assert.equal(I.mentionPills("@lead-x", K, undefined), "`🤖 lead-x`");
  assert.equal(I.mentionPills("@lead-x", K, () => "a`b\nc "), "`🤖 a b c`");
  assert.equal(I.mentionPills("@lead-x", K, () => { throw new Error("x"); }), "`🤖 lead-x`");
  assert.equal(I.mentionPills("@lead-nobody", K, ko), "@lead-nobody");
});
