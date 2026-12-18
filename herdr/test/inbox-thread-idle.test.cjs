// #401: the thread list's 진행 중 / 유휴 / 해결됨 split.
const test = require("node:test");
const assert = require("node:assert/strict");
const I = require("../mods/inbox/inbox.cjs");

const MIN = 60 * 1000;
const rep = (lead, ms, kind, body = "") => ({ key: `l|${lead}|${ms}|${kind}`, who: `l:${lead}`, ms, ts: String(ms), leader: lead, it: { kind, ms, ts: String(ms), title: `[${lead}] ${kind}`, body } });
const me = (ms, text) => ({ key: `me|${ms}|${text}`, who: "me", id: `${ms}-`, ms, at: ms, text, to: "", kind: "chat", status: "sent" });
const asCoordinator = (fn) => {
  I.setNames({ ...I.DEFAULT_NAMES, preset: "coordinator", hubRole: "coordinator", hubIdLabel: "coordinator" });
  try { return fn(); } finally { I.setNames(null); }
};
const split = (list, live, now) => {
  const l = I.threadList(I.msgThreads(list), live, "", now);
  return Object.fromEntries(Object.entries(l).map(([k, rows]) => [k, rows.map((r) => r.lead).sort()]));
};

test("일하는 워커가 없어도 유예(2분) 안이면 진행 중, 일하는 워커가 있으면 오래돼도 진행 중, 완료는 해결됨", () => asCoordinator(() => {
  const list = [me(10, "시작"), rep("dev-a", 20, "start"), rep("dev-a", 21, "auto"), rep("dev-b", 22, "start"), rep("dev-b", 23, "auto"), rep("dev-c", 24, "start"), rep("dev-c", 30, "done")];
  assert.deepEqual(split(list, { working: new Set(["dev-a"]) }, 40), { open: ["dev-a", "dev-b"], idle: [], done: ["dev-c"] });
  assert.deepEqual(split(list, { working: new Set(["dev-a"]) }, 21 + 31 * MIN), { open: ["dev-a"], idle: ["dev-b"], done: ["dev-c"] });
}));

test("일하는 워커를 알 수 없으면(live 없음) 시간 기준만 쓰고, now 도 없으면 모두 진행 중", () => asCoordinator(() => {
  const list = [me(10, "시작"), rep("dev-a", 20, "start"), rep("dev-a", 21, "auto")];
  assert.deepEqual(split(list, {}, 0).open, ["dev-a"]);
  assert.deepEqual(split(list, {}, 21 + 29 * MIN).open, ["dev-a"]);
  assert.deepEqual(split(list, {}, 21 + 30 * MIN).idle, ["dev-a"]);
}));

test("유휴 스레드에 새 글이 오거나 워커가 다시 일하면 진행 중으로 돌아온다", () => asCoordinator(() => {
  const now = 100 * MIN;
  const list = [me(10, "시작"), rep("dev-a", 20, "start"), rep("dev-a", 21, "auto")];
  assert.deepEqual(split(list, {}, now).idle, ["dev-a"]);
  const row = { status: "eyes", workers: ["dev-a"], ms: 21 };
  assert.equal(I.threadGroup(row, {}, now), "idle");
  assert.equal(I.threadGroup({ ...row, ms: now - MIN }, {}, now), "open");
  assert.deepEqual(split(list, { working: new Set(["dev-a"]) }, now).open, ["dev-a"]);
}));

test("결정·확인 대기와 오류 스레드는 유휴로 보내지 않는다", () => {
  const row = (status) => ({ status, workers: ["dev-a"], ms: 1 });
  const live = { working: new Set() };
  for (const st of ["decision", "verify", "ask", "err"]) assert.equal(I.threadGroup(row(st), live, 99 * 60 * MIN), "open", st);
  assert.equal(I.threadGroup(row("work"), live, 20), "open");
  assert.equal(I.threadGroup(row("work"), live, 1 + I.THREAD_REST_GRACE_MS - 1), "open");
  assert.equal(I.threadGroup(row("work"), live, 1 + I.THREAD_REST_GRACE_MS), "idle");
  assert.equal(I.threadGroup(row("work"), { working: new Set(["dev-a"]) }, 1 + I.THREAD_REST_GRACE_MS), "open");
  assert.equal(I.threadGroup(row("work"), {}, 1 + I.THREAD_REST_GRACE_MS), "open");
  assert.equal(I.threadGroup(row("work"), live, 99 * 60 * MIN), "idle");
  assert.equal(I.threadGroup(row("eyes"), live, 20), "open");
  assert.equal(I.threadGroup(row("eyes"), live, 1 + I.THREAD_IDLE_MS), "idle");
  assert.equal(I.threadGroup(row("done"), live, 99 * 60 * MIN), "done");
  assert.equal(I.threadGroup(row(""), live, 99 * 60 * MIN), "done");
});

test("#478 완료한 워커의 터미널이 살아 있으면 유휴(완료 표시 유지), 닫히면 해결됨", () => asCoordinator(() => {
  const list = [me(10, "시작"), rep("dev-a", 20, "start"), rep("dev-a", 30, "done"), rep("dev-b", 22, "start"), rep("dev-b", 31, "done")];
  assert.deepEqual(split(list, { working: new Set(), alive: new Set(["dev-a"]) }, 40), { open: [], idle: ["dev-a"], done: ["dev-b"] });
  assert.deepEqual(split(list, { working: new Set() }, 40), { open: [], idle: [], done: ["dev-a", "dev-b"] }, "alive unknown: as before");
  const rows = I.threadList(I.msgThreads(list), { alive: new Set(["dev-a"]) }, "", 40);
  assert.deepEqual(rows.idle.map((r) => [r.lead, r.status, r.by]), [["dev-a", "done", "dev-a"]]);
}));

test("#478 threadGroup: 완료는 보고한 워커(by, 없으면 lead)가 살아 있을 때만 유휴; 다른 워커가 살아 있는 것은 상관없음", () => {
  const row = { status: "done", lead: "dev-a", workers: ["dev-a", "dev-b"], ms: 1 };
  assert.equal(I.threadGroup(row, { alive: new Set(["dev-a"]) }, 99 * 60 * MIN), "idle");
  assert.equal(I.threadGroup(row, { alive: new Set(["dev-b"]) }, 99 * 60 * MIN), "done");
  assert.equal(I.threadGroup({ ...row, by: "dev-b" }, { alive: new Set(["dev-b"]) }, 99 * 60 * MIN), "idle");
  assert.equal(I.threadGroup(row, { alive: new Set() }, 99 * 60 * MIN), "done");
  assert.equal(I.threadGroup({ ...row, status: "" }, { alive: new Set(["dev-a"]) }, 99 * 60 * MIN), "done");
});

test("#478 termAlive: 에이전트 상태가 있는 열린 터미널만 산 것으로 본다", () => {
  for (const status of ["idle", "done", "working", "blocked"]) assert.equal(I.termAlive({ name: "dev-a", status }), true, status);
  assert.equal(I.termAlive({ name: "dev-a", status: "done", state: "live" }), true);
  assert.equal(I.termAlive({ name: "dev-a", status: "" }), false);
  assert.equal(I.termAlive({ name: "dev-a" }), false);
  assert.equal(I.termAlive({ name: "dev-a", status: "done", state: "exited" }), false);
  assert.equal(I.termAlive(null), false);
  // real `hc ls --json` rows (2026-12-18): a kept shell whose Claude exited has no status; a worker whose Claude still runs reports done
  assert.equal(I.termAlive({ address: "t1p1", name: "lead-token-saving-rules", agent: "zsh", state: "live" }), false);
  assert.equal(I.termAlive({ address: "t1p1", name: "lead-token-saving-rules", state: "live", status: null }), false);
  assert.equal(I.termAlive({ address: "t1w4", name: "dev-146-install-staging", agent: "claude-code", state: "live", status: "done" }), true);
});
