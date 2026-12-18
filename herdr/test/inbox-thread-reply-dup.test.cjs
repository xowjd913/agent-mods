// #404: in the coordinator model the 코디네이터's answer to a line typed inside a thread stays in that thread; only its answer to a channel message is a channel row.
const test = require("node:test");
const assert = require("node:assert/strict");
const I = require("../mods/inbox/inbox.cjs");

const asCoordinator = (fn) => {
  I.setNames({ ...I.DEFAULT_NAMES, preset: "coordinator", hubRole: "coordinator", hubIdLabel: "coordinator" });
  try { return fn(); } finally { I.setNames(null); }
};
const me = (ms, text, over = {}) => ({ key: `me|${ms}|${text}`, who: "me", id: `${ms}-`, ms, at: ms, text, to: "", kind: "chat", status: "sent", ...over });
const poSay = (ms, text, ans) => ({ key: `po|${ms}`, who: "po", ms, ts: String(ms), text, ans: ans.key });
const start = (lead, ms) => ({ key: `l|${lead}|${ms}|start`, who: `l:${lead}`, ms, ts: String(ms), leader: lead, it: { kind: "start", ms, ts: String(ms), title: "#1 작업" } });
const channelRows = (entries) => I.rootRows(entries, I.msgThreads(entries)).filter((e) => e.who === "po" || e.who === "me").map((e) => e.text);

test("워커 스레드 안에서 건 말에 코디네이터가 답하면 그 답은 스레드에 들어가고 채널 본문에는 없다", () => asCoordinator(() => {
  const channel = me(10, "작업 시작해줘");
  const reply = me(100, "진행 상황 알려줘", { re: "lead:dev-1" });
  const answer = poSay(105, "거의 끝났습니다", reply);
  const entries = [channel, start("dev-1", 20), reply, answer];
  const th = I.msgThreads(entries).find((t) => t.key === "lead:dev-1");
  assert.ok(th.items.includes(answer));
  assert.deepEqual(channelRows(entries), ["작업 시작해줘"]);
}));

test("채널에서 코디네이터에게 건 말과 그 답은 채널에 그대로 보인다", () => asCoordinator(() => {
  const question = me(10, "지금 몇 시야");
  const answer = poSay(15, "세 시입니다", question);
  assert.deepEqual(channelRows([question, answer]), ["지금 몇 시야", "세 시입니다"]);
}));

test("채널 메시지 스레드 안에서 건 말에 대한 답도 그 스레드에 들어간다", () => asCoordinator(() => {
  const question = me(10, "지금 몇 시야");
  const first = poSay(15, "세 시입니다", question);
  const reply = me(100, "정확히는?", { re: question.id });
  const answer = poSay(105, "세 시 오 분입니다", reply);
  const entries = [question, first, reply, answer];
  const th = I.msgThreads(entries).find((t) => t.root === question);
  assert.ok(th.items.includes(reply) && th.items.includes(answer));
  assert.deepEqual(channelRows(entries), ["지금 몇 시야", "세 시입니다"]);
}));

const report = (lead, ms, title) => ({ key: `hc|${ms}|${lead}`, who: `l:${lead}`, ms, ts: String(ms), leader: lead, hc: true, it: { kind: "done", ms, ts: String(ms), title } });
const poAfterHc = (ms, text, lead) => ({ key: `po|${ms}`, who: "po", ms, ts: String(ms), text, hcFrom: lead });

test("워커 보고에 대한 코디네이터의 답은 그 워커 스레드에 들어가고 채널 본문에는 없다", () => asCoordinator(() => {
  const channel = me(10, "작업 시작해줘");
  const answer = poAfterHc(40, "**PR 1차 리뷰에서 수정 요청 2건을 남겼습니다.**", "dev-1");
  const entries = [channel, start("dev-1", 20), report("dev-1", 30, "[dev-1] 완료"), answer];
  const th = I.msgThreads(entries).find((t) => t.key === "lead:dev-1");
  assert.ok(th.items.includes(answer));
  assert.deepEqual(channelRows(entries), ["작업 시작해줘"]);
}));

test("워커 보고에 대한 코디네이터의 답이 사람에게 선택지를 물으면 채널에 남는다", () => asCoordinator(() => {
  const ask = poAfterHc(40, "어떻게 할까요?\n1안: 지금 머지\n2안: 윈도우 확인 후 머지", "dev-1");
  const entries = [me(10, "작업 시작해줘"), start("dev-1", 20), report("dev-1", 30, "[dev-1] 완료"), ask];
  assert.deepEqual(channelRows(entries), ["작업 시작해줘", ask.text]);
}));

test("다른 방 코디네이터의 메시지에 대한 답은 채널에 남는다", () => asCoordinator(() => {
  const reply = { ...poAfterHc(40, "받았습니다", "t1jm"), hcAnon: true };
  assert.deepEqual(channelRows([me(10, "작업 시작해줘"), reply]), ["작업 시작해줘", "받았습니다"]);
}));
