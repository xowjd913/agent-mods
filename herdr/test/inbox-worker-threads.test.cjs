// #382: the coordinator model gives each worker its own thread; the message that started it stays as that thread's origin.
const test = require("node:test");
const assert = require("node:assert/strict");
const I = require("../mods/inbox/inbox.cjs");

const start = (lead, ms, title, body = "") => ({ key: `l|${lead}|${ms}|start`, who: `l:${lead}`, ms, ts: String(ms), leader: lead, it: { kind: "start", ms, ts: String(ms), title, body } });
const done = (lead, ms) => ({ key: `l|${lead}|${ms}|done`, who: `l:${lead}`, ms, ts: String(ms), leader: lead, it: { kind: "done", ms, ts: String(ms), title: `[${lead}] 완료` } });
const msg = { key: "me|10|다섯 개 해줘", who: "me", id: "10-", ms: 10, at: 10, text: "다섯 개 해줘", to: "", kind: "chat", status: "sent" };

const asCoordinator = (fn) => {
  I.setNames({ ...I.DEFAULT_NAMES, preset: "coordinator", hubRole: "coordinator", hubIdLabel: "coordinator" });
  try { return fn(); } finally { I.setNames(null); }
};

test("한 메시지에서 워커 5명이 나오면 스레드 목록에 5줄, 제목은 각 워커의 작업 이름", () => asCoordinator(() => {
  const names = [376, 377, 378, 379, 380].map((n) => `dev-${n}`);
  const entries = [msg, ...names.map((n, i) => start(n, 20 + i, `#${n.slice(4)} 작업 ${i}`)), ...names.map((n, i) => done(n, 100 + i))];
  const ths = I.msgThreads(entries);
  const { open, done: resolved } = I.threadList(ths, {});
  const rows = [...open, ...resolved].filter((r) => r.kind === "lead");
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((r) => r.task).sort(), [0, 1, 2, 3, 4].map((i) => `#${376 + i} 작업 ${i}`));
  for (const r of rows) assert.equal(r.workers.length, 1);
}));

test("각 워커 스레드는 그 워커의 줄만 담고, 원래 메시지는 origin 으로 붙는다", () => asCoordinator(() => {
  const entries = [msg, start("dev-1", 20, "#1 하나"), start("dev-2", 21, "#2 둘"), done("dev-1", 30), done("dev-2", 31)];
  const ths = I.msgThreads(entries);
  const one = ths.find((t) => t.key === "lead:dev-1"), two = ths.find((t) => t.key === "lead:dev-2");
  assert.deepEqual(one.items.map((e) => e.leader), ["dev-1", "dev-1"]);
  assert.deepEqual(two.items.map((e) => e.leader), ["dev-2", "dev-2"]);
  assert.equal(one.origin, msg);
  assert.equal(two.origin, msg);
  const root = ths.find((t) => t.kind === "m");
  assert.deepEqual(root.items, [msg]);
  assert.ok(!one.items.includes(msg));
}));

test("기본 시작 제목이면 시작 본문의 첫 줄이 작업 이름이고, 시작 줄이 없으면 비어 있다", () => asCoordinator(() => {
  const a = I.msgThreads([msg, start("dev-1", 20, "[dev-1] 시작", "\n- **#7 로그인** 고치기\n둘째")]).find((t) => t.key === "lead:dev-1");
  assert.equal(a.task, "#7 로그인 고치기");
  const b = I.msgThreads([msg, done("dev-2", 20)]).find((t) => t.key === "lead:dev-2");
  assert.equal(b.task, "");
}));

test("PO 모델은 그대로: 워커 보고는 그 글의 스레드 답", () => {
  const ths = I.msgThreads([msg, start("dev-1", 20, "#1 하나"), start("dev-2", 21, "#2 둘")]);
  assert.equal(ths.length, 1);
  assert.equal(ths[0].kind, "m");
});

test("스레드 검색은 작업 이름으로도 찾는다", () => asCoordinator(() => {
  const ths = I.msgThreads([msg, start("dev-1", 20, "#1 로그인 고치기"), start("dev-2", 21, "#2 결제 화면")]);
  const hit = I.threadList(ths, {}, "결제");
  assert.deepEqual([...hit.open, ...hit.done].map((r) => r.lead), ["dev-2"]);
}));

test("같은 워커 이름이 새 작업으로 다시 시작하면 제목과 origin 은 가장 최근 것", () => asCoordinator(() => {
  const msg2 = { ...msg, key: "me|100|이번엔 이거", id: "100-", ms: 100, at: 100, text: "이번엔 이거" };
  const th = I.msgThreads([msg, start("dev-1", 20, "#1 옛 작업"), done("dev-1", 30), msg2, start("dev-1", 110, "#9 새 작업")]).find((t) => t.key === "lead:dev-1");
  assert.equal(th.task, "#9 새 작업");
  assert.equal(th.origin, msg2);
}));

const meMsg = (ms, text) => ({ key: `me|${ms}|${text}`, who: "me", id: `${ms}-`, ms, at: ms, text, to: "", kind: "chat", status: "sent" });

test("다른 워커를 시작시킨 메시지는 교체 워커의 origin 이 되지 않는다", () => asCoordinator(() => {
  const m2 = meMsg(100, "둘째 일");
  const ths = I.msgThreads([msg, start("dev-1", 20, "#1 하나"), m2, start("dev-2", 110, "#2 둘"), start("dev-1-r2", 120, "#1 하나 이어서")]);
  assert.equal(ths.find((t) => t.key === "lead:dev-1").origin, msg);
  assert.equal(ths.find((t) => t.key === "lead:dev-2").origin, m2);
}));

test("코디네이터가 직접 답한 질문은 워커가 다시 시작해도 origin 이 되지 않는다", () => asCoordinator(() => {
  const q = meMsg(100, "지금 몇 시야");
  const answer = { key: "po|105", who: "po", ms: 105, ts: "105", text: "세 시입니다", ans: q.key };
  const ths = I.msgThreads([msg, start("dev-1", 20, "#1 하나"), done("dev-1", 30), q, answer, start("dev-1", 200, "#1 하나 다시")]);
  assert.equal(ths.find((t) => t.key === "lead:dev-1").origin, msg);
}));
