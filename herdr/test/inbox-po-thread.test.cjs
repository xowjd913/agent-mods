// #322: a 코디네이터 line with no home (it speaks first, or answers another room's 코디네이터) starts a thread of its own; the person's reply typed there goes
// to the 코디네이터 with the line it answers (poReplyLine), and the 코디네이터's answer (the hook's say paired with that reply) lands in the same thread.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const T0 = Date.parse("2026-12-09T09:11:00Z");
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const hook = (kind, s, text, pid) => ({ ts: iso(s), kind, text, src: "hook", pid });
const lines = (...ls) => I.parsePoLines(ls.map((l) => JSON.stringify(l)).join("\n"));
const desk = (n, s, text, over = {}) => ({ id: `${T0}-${n}`, at: T0 + s * 1000, ms: T0 + s * 1000, ts: iso(s), text, line: text, to: "", po: "demo", kind: "chat", status: "sent", ...over });
const inThread = (ths, text) => ths.find((t) => t.items.some((x) => x.text === text)) ?? null;
const HC = '<hc from="t1jm">Request from the herdr-mods mediator</hc>';
const ASK = "DevNotes 쪽 규칙도 고칠까요?";

test("a 코디네이터 question answering another room's <hc> starts its own thread, drawn with a root-meta row", () => {
  const e = I.timeline("demo", [], lines(hook("me", 29, HC, "A"), hook("say", 39, ASK, "A")), []);
  const ths = I.msgThreads(e);
  const th = inThread(ths, ASK);
  assert.equal(th.kind, "m");
  assert.equal(th.root.who, "po");
  assert.equal(th.replies, 0);
  assert.equal(I.msgReplyTo(th), "", "a reply there goes to the 코디네이터");
  assert.equal(I.msgStatus(th), "", "no chip on the 코디네이터's own line");
  const rows = I.rootRows(e, ths);
  const i = rows.findIndex((x) => x.text === ASK);
  assert.ok(i >= 0, "the line stays in the channel");
  assert.equal(rows[i + 1]?.who, "root-meta");
  assert.equal(rows[i + 1].thread.key, th.key);
});

test("a 코디네이터 line before any message of the person starts its own thread too", () => {
  const e = I.timeline("demo", [], lines(hook("say", 5, "안녕하세요, 무엇을 할까요?", "A")), []);
  const th = inThread(I.msgThreads(e), "안녕하세요, 무엇을 할까요?");
  assert.equal(th?.root?.who, "po");
});

test("the person's reply in that thread and the 코디네이터's answer to it stay in the thread", () => {
  const e0 = I.timeline("demo", [], lines(hook("me", 29, HC, "A"), hook("say", 39, ASK, "A")), []);
  const key = inThread(I.msgThreads(e0), ASK).key;
  const sent = I.poReplyLine({ root: { who: "po", text: ASK } }, "그래 진행해");
  const mine = [desk(1, 60, "그래 진행해", { line: sent, re: key })];
  const e = I.timeline("demo", [], lines(hook("me", 29, HC, "A"), hook("say", 39, ASK, "A"), hook("me", 60.5, sent, "B"), hook("say", 70, "네, 진행합니다.", "B")), mine);
  const ths = I.msgThreads(e, mine);
  const th = inThread(ths, ASK);
  assert.equal(th.key, key, "the same thread key across draws");
  assert.deepEqual(th.items.map((x) => x.text), [ASK, "그래 진행해", "네, 진행합니다."]);
  assert.equal(th.replies, 2);
  assert.equal(I.msgStatus(th), "", "answered");
  assert.equal(ths.filter((t) => t.kind === "m").length, 1, "no thread of its own for the reply");
});

test("a later 코디네이터 line with no home starts another thread, not the first one's", () => {
  const e = I.timeline("demo", [], lines(hook("me", 0, HC, "A"), hook("say", 5, ASK, "A"), hook("me", 100, HC, "C"), hook("say", 110, "두 번째 질문", "C")), []);
  const ths = I.msgThreads(e);
  assert.notEqual(inThread(ths, ASK).key, inThread(ths, "두 번째 질문").key);
});

test("poReplyLine: the context line only for a reply to the 코디네이터 in a thread a 코디네이터 line started", () => {
  const po = { root: { who: "po", text: `${"가".repeat(200)}\n끝` } };
  const out = I.poReplyLine(po, "네");
  assert.match(out, /^\[Reply in the thread of your earlier message: "가{160}…"\]\n네$/);
  assert.equal(I.poReplyLine({ root: { who: "po", text: "질문\n둘째 줄" } }, "네"), '[Reply in the thread of your earlier message: "질문 둘째 줄"]\n네');
  assert.equal(I.poReplyLine({ root: { who: "me", text: "내 글" } }, "네"), "네", "the person's own thread");
  assert.equal(I.poReplyLine(null, "네"), "네", "the channel");
  assert.equal(I.poReplyLine(po, "네", "lead-x"), "네", "a reply to a leader");
  assert.equal(I.poReplyLine(po, "/cost"), "/cost", "a command line");
  assert.equal(I.poReplyLine(po, ""), "", "no text");
});

test("main.js sends the context line and draws the reply link (#322)", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(src, /const line = \[poReplyLine\(mt \? \(v\.roots \?\? \[\]\)\.find\(\(x\) => x\.key === th0\) : null, p\.text, p\.to\[0\] \?\? ""\), \.\.\.att\.lines\]/);
  assert.match(src, /const poRoot = th\?\.root\?\.who === "po" && NAMES\.preset !== "coordinator";/);
  assert.ok(src.includes('child("스레드로 답하기")'));
});
