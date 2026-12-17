// #259: the 코디네이터's reply lands in the thread of the message it answers, also when the person sent several messages (different threads) close together.
// The hook gives a prompt typed while a turn runs the pid of that running turn; the reply to it comes later under a new pid with no `me` line of its own.
const test = require("node:test");
const assert = require("node:assert/strict");
const I = require("../mods/inbox/inbox.cjs");

const T0 = Date.parse("2026-12-08T08:37:55Z");
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const hook = (kind, s, text, pid) => ({ ts: iso(s), kind, text, src: "hook", pid });
const lines = (...ls) => I.parsePoLines(ls.map((l) => JSON.stringify(l)).join("\n"));
const desk = (n, s, text, over = {}) => ({ id: `${T0}-${n}`, at: T0 + s * 1000, ms: T0 + s * 1000, ts: iso(s), text, line: text, to: "", po: "demo", kind: "chat", status: "sent", ...over });
const tl = (says, mine) => I.timeline("demo", [], lines(...says), mine);
const threadsOf = (says, mine) => I.msgThreads(tl(says, mine)).filter((t) => t.kind === "m");
const texts = (th) => th.items.map((e) => e.text);

test("a message typed mid-turn: each answer lands in the thread of the message it answers", () => {
  const mine = [desk(1, 0, "첫번째 질문"), desk(2, 17, "두번째 질문")];
  const ths = threadsOf([
    hook("me", 0.5, "첫번째 질문", "A"), hook("me", 17.5, "두번째 질문", "A"),
    hook("say", 17.7, "첫번째 답", "A"), hook("say", 27, "두번째 답", "B"),
  ], mine);
  assert.equal(ths.length, 2);
  assert.deepEqual(texts(ths[0]), ["첫번째 질문", "첫번째 답"]);
  assert.deepEqual(texts(ths[1]), ["두번째 질문", "두번째 답"]);
});

test("the typed (not desk) hook lines work the same", () => {
  const ths = threadsOf([
    hook("me", 0, "첫번째 질문", "A"), hook("me", 17, "두번째 질문", "A"),
    hook("say", 17.2, "첫번째 답", "A"), hook("say", 27, "두번째 답", "B"),
  ], []);
  assert.deepEqual(ths.map(texts), [["첫번째 질문", "첫번째 답"], ["두번째 질문", "두번째 답"]]);
});

test("three queued messages: answers follow the order of the messages", () => {
  const ths = threadsOf([
    hook("me", 0, "하나", "A"), hook("me", 5, "둘", "A"), hook("me", 8, "셋", "A"),
    hook("say", 10, "답 하나", "A"), hook("say", 20, "답 둘", "B"), hook("say", 30, "답 셋", "C"),
  ], []);
  assert.deepEqual(ths.map(texts), [["하나", "답 하나"], ["둘", "답 둘"], ["셋", "답 셋"]]);
});

test("one normal turn is unchanged: the answer is in the message's thread and carries ans", () => {
  const says = [hook("me", 0, "질문", "A"), hook("say", 5, "답", "A")];
  const e = tl(says, []);
  assert.equal(e.find((x) => x.who === "po").ans, e.find((x) => x.who === "me").key);
  assert.deepEqual(threadsOf(says, []).map(texts), [["질문", "답"]]);
});

test("a reply to an earlier message stays there after the person sent a newer one", () => {
  // the newer message is sent before the answer to the older one, with its own pid (the older turn was not running any more)
  const ths = threadsOf([
    hook("me", 0, "옛 질문", "A"), hook("me", 6, "새 질문", "B"),
    hook("say", 7, "옛 답", "A"), hook("say", 12, "새 답", "B"),
  ], []);
  assert.deepEqual(ths.map(texts), [["옛 질문", "옛 답"], ["새 질문", "새 답"]]);
});

test("an interrupted turn (no Stop) does not drift the next answer", () => {
  const ths = threadsOf([
    hook("me", 0, "끊긴 질문", "A"), // interrupted: no say of A
    hook("me", 30, "다음 질문", "B"), hook("say", 35, "다음 답", "B"),
    hook("me", 60, "또 질문", "C"), hook("say", 65, "또 답", "C"),
  ], []);
  assert.deepEqual(ths.map(texts), [["끊긴 질문"], ["다음 질문", "다음 답"], ["또 질문", "또 답"]]);
});

test("a leftover folded into an earlier reply does not take a later answer", () => {
  const ths = threadsOf([
    hook("me", 0, "하나", "A"), hook("me", 5, "둘", "A"), hook("say", 10, "하나와 둘 답", "A"), // answers both; no say follows
    hook("me", 60, "셋", "B"), hook("say", 65, "셋 답", "B"),
  ], []);
  assert.deepEqual(ths.map(texts), [["하나", "하나와 둘 답"], ["둘"], ["셋", "셋 답"]]);
});

test("a leader's <hc> copy in the queue is never an answer target", () => {
  const hc = '<hc from="t1 lead-a">[lead-a] 시작\nx</hc>';
  const e = tl([hook("me", 0, "질문", "A"), hook("me", 3, hc, "A"), hook("say", 5, "질문 답", "A"), hook("say", 9, "보고에 대한 말", "B")], []);
  const po = e.filter((x) => x.who === "po");
  const me = e.find((x) => x.who === "me");
  assert.equal(po[0].ans, me.key);
  assert.equal(po[1].ans, undefined); // the leftover is the report copy: no pairing, today's placement stays
});

test("no pairing: a say without a pid or with a pid nobody sent keeps today's placement (newest @-less message)", () => {
  const says = [hook("me", 0, "질문", "A"), { ts: iso(5), kind: "say", text: "pid 없는 말" }, hook("say", 8, "모르는 pid", "Z")];
  const e = tl(says, []);
  assert.equal(e.filter((x) => x.who === "po").some((x) => x.ans), false);
  assert.deepEqual(threadsOf(says, []).map(texts), [["질문", "pid 없는 말", "모르는 pid"]]);
});

test("an answer to a message typed inside a thread (re) stays in that thread", () => {
  const root = desk(1, 0, "시작 글");
  const reply = desk(2, 20, "스레드 안 답글", { re: root.id });
  const newer = desk(3, 25, "새 글");
  const ths = I.msgThreads(tl([
    hook("me", 0.5, "시작 글", "A"), hook("say", 5, "시작 답", "A"),
    hook("me", 20.5, "스레드 안 답글", "B"), hook("me", 25.5, "새 글", "B"),
    hook("say", 26, "답글 답", "B"), hook("say", 40, "새 글 답", "C"),
  ], [root, reply, newer])).filter((t) => t.kind === "m");
  assert.deepEqual(ths.map(texts), [["시작 글", "시작 답", "스레드 안 답글", "답글 답"], ["새 글", "새 글 답"]]);
});

test("the real 08:37 hub lines (pid 3395 twice, then ea5e)", () => {
  const ths = threadsOf([
    hook("me", 0, "아 또시작이네 에러 확인해", "3395"), hook("me", 17.3, "저거 그냥 머지 해라", "3395"),
    hook("say", 17.5, "진단 로그를 전달했습니다", "3395"), hook("say", 27, "머지해라를 전달했습니다", "ea5e"),
  ], []);
  assert.deepEqual(ths.map(texts), [["아 또시작이네 에러 확인해", "진단 로그를 전달했습니다"], ["저거 그냥 머지 해라", "머지해라를 전달했습니다"]]);
});
