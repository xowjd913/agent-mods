// Codex takes the Enter of `hc send "$coordinator"` to pick the skill from its list, so the line stays in the box; the start sends one more Enter.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const slice = (head, next) => { const a = src.indexOf(head), b = src.indexOf(next, a + 1); assert.ok(a > 0 && b > a, head); return src.slice(a, b); };
const skillLineHeld = new Function(`${slice("function skillLineHeld", "\n}\n") + "\n}"}; return skillLineHeld;`)();
const methods = (globals) => {
  const m = slice("  async sendLine(", "  // 새로 시작 / 다시:");
  const names = Object.keys(globals);
  return new Function(...names, `return ({ ${m} });`)(...names.map((k) => globals[k]));
};
const out = (o) => ({ code: 0, stdout: JSON.stringify(o), stderr: "" });

test("skillLineHeld: $스킬 줄이 종료 코드 0·started 아님·오류 없음일 때만", () => {
  assert.equal(skillLineHeld("$coordinator", out({ started: false, status: "idle", turn: 0 })), true);
  assert.equal(skillLineHeld("$coordinator", out({ started: null, status: null, turn: 0 })), true);
  assert.equal(skillLineHeld("$coordinator", out({ started: true, turn: 0 })), false);
  assert.equal(skillLineHeld("/coordinator", out({ started: false })), false);
  assert.equal(skillLineHeld("$coordinator", out({ started: false, error: { kind: "blocked" } })), false);
  assert.equal(skillLineHeld("$coordinator", { code: 1, stdout: "", stderr: "x" }), false);
});

const world = ({ again = { started: true, status: "idle", turn: 3 } } = {}) => {
  const log = { hc: [], diag: [] };
  let n = 0;
  const self = {
    ...methods({
      shared: () => [], CHAT_KEY: "k", restartDraft: () => "", restartSendBlock: () => "", restartSendResult: I.restartSendResult, skillLineHeld,
      hc: async (a) => { log.hc.push(JSON.stringify(a.slice(3))); return out(n++ ? again : { started: false, status: "idle", turn: 3 }); },
    }),
    poTerm: async () => ({ live: true, status: "idle", turn: 3 }),
    diag: (t) => log.diag.push(t),
  };
  return { self, log };
};

test("sendLine: $스킬 줄이 입력창에 남으면 빈 send로 Enter를 한 번 더 누르고, 시작하면 성공", async () => {
  const { self, log } = world();
  assert.equal((await self.sendLine("t1", "$coordinator")).ok, true);
  assert.deepEqual(log.hc, ['["t1","$coordinator"]', '["t1",""]']);
});
test("sendLine: 다시 눌러도 시작하지 않으면 실패, $스킬 줄이 아니면 다시 누르지 않는다", async () => {
  const w = world({ again: { started: false, status: "idle", turn: 3 } });
  assert.equal((await w.self.sendLine("t1", "$coordinator")).ok, false);
  const w2 = world();
  assert.equal((await w2.self.sendLine("t1", "/coordinator")).ok, false);
  assert.deepEqual(w2.log.hc, ['["t1","/coordinator"]']);
});

test("sendLine: Codex가 아직 시작 중(unavailable)이면 cx가 있을 때 Enter를 기다렸다 다시 눌러 시작시킨다", async () => {
  const log = { hc: [] };
  let n = 0;
  const busy = { code: 5, stdout: "", stderr: JSON.stringify({ error: { kind: "unavailable", message: "t1 is still starting" } }) };
  const self = {
    ...methods({
      shared: () => [], CHAT_KEY: "k", restartDraft: () => "", restartSendBlock: () => "", restartSendResult: I.restartSendResult, skillLineHeld,
      hc: async (a) => { log.hc.push(a.length); const k = n++; return k === 0 ? out({ started: false, status: "idle", turn: 0 }) : k < 3 ? busy : out({ started: true, status: "idle", turn: 1 }); },
    }),
    poTerm: async () => ({ live: true, status: "idle", turn: 0 }),
    diag: () => {},
    sleepOn: async () => {},
  };
  assert.equal((await self.sendLine("t1", "$coordinator", () => true, "", {})).ok, true);
  assert.equal(log.hc.length, 4);
  n = 0;
  assert.equal((await self.sendLine("t1", "$coordinator")).ok, false);
});
