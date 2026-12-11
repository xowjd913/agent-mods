"use strict";
// #324 the desk's 멘션 view (Slack's Mentions): inboxMentionsOf / inboxMentions, and the chip wiring in main.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const rep = (lead, ms, title) => ({ key: `r|${lead}|${ms}`, who: `l:${lead}`, ms, it: { kind: "done", title } });
const me = (lead, ms, text, extra = {}) => ({ key: `me|${ms}|${text}`, who: "me", ms, text, to: lead, ...extra });

test("멘션: 리더에게 보낸 말마다 한 줄, 그 뒤 리더의 가장 새 답, 안 읽음은 읽음 표시보다 새 답", () => {
  const th = [{ lead: "lead-a", items: [rep("lead-a", 10, "시작"), me("lead-a", 20, "이거 해줘"), me("lead-a", 30, "폰에서 질문", { phone: true }), rep("lead-a", 40, "완료했습니다")] }];
  const rows = I.inboxMentionsOf({ id: "ch1" }, th, { "lead-a": 35 });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => [r.text, r.phone, r.state, r.reply?.preview, r.unread]), [["폰에서 질문", true, "reply", "완료했습니다", true], ["이거 해줘", false, "reply", "완료했습니다", true]]);
  assert.equal(rows[0].ekey, "me|30|폰에서 질문");
  assert.equal(I.inboxMentionsOf({ id: "ch1" }, th, { "lead-a": 40 })[0].unread, false);
});

test("멘션: 답이 아직 없으면 wait, 닿지 못한 말은 failed (답이 있어도 짝짓지 않는다)", () => {
  const th = [{ lead: "lead-b", items: [rep("lead-b", 10, "보고"), me("lead-b", 20, "질문"), me("lead-b", 25, "실패", { status: "nopane" })] }];
  const rows = I.inboxMentionsOf({ id: "c" }, th, {});
  assert.deepEqual(rows.map((r) => [r.text, r.state, r.reply]), [["실패", "failed", null], ["질문", "wait", null]]);
});

test("멘션: 채널을 합쳐 새것부터, 최대 개수까지", () => {
  const a = [{ ms: 5 }, { ms: 1 }], b = [{ ms: 3 }];
  assert.deepEqual(I.inboxMentions([a, b]).map((x) => x.ms), [5, 3, 1]);
  assert.equal(I.inboxMentions([a, b], 2).length, 2);
});

test("main.js: 받은함에 멘션 칩, 누르면 그 말(tCard)로 리더 스레드를 연다, 같은 함수 사본", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(src, /fchip\("mention", "멘션"\)/);
  assert.match(src, /this\.tCard = x\.ekey; this\.openInboxItem\(x, c\)/);
  assert.match(src, /threadFollow\(tlKey\(`\$\{v\.pick\}~t:\$\{lead\}`, all\), cx, cardAt >= 0 \? cardAt : null\)/);
  const cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
  const pick = (s) => s.slice(s.indexOf("function inboxMentionsOf("), s.indexOf("const inboxMentions ="));
  assert.equal(pick(src), pick(cjs));
});
