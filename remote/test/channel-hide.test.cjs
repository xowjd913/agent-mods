"use strict";
// #404 phone part: the phone's channel body leaves out the same hub lines as the desk's (a thread's replies), from the bridge's `hide`.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const bridge = require("../bridge/bridge.cjs");
const desk = require("../../herdr/mods/inbox/inbox.cjs");

const T0 = Date.parse("2026-12-17T09:00:00Z"), SEC = 1000, MIN = 60 * SEC;
const iso = (ms) => new Date(ms).toISOString();
const chat_ = () => import(require("url").pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
const hubLine = (ms, kind, text, pid) => JSON.stringify({ ts: iso(ms), kind, text, pid }) + "\n";
const report = (leader, ms, kind) => JSON.stringify({ v: 1, ts: iso(ms), leader, terminal: `t-${leader}`, kind, title: kind, body: "" }) + "\n";
const hub = { address: "t1", name: "", status: "idle", labels: { role: "coordinator", coordinator: "main" } };
const worker = { address: "t-dev-1", name: "dev-1", status: "working", parent: "t1", labels: { role: "worker" } };
const channels = [{ id: "main", po: "main", name: "main" }];
const asCoordinator = (fn) => {
  desk.setNames({ ...desk.DEFAULT_NAMES, preset: "coordinator", hubRole: "coordinator", hubIdLabel: "coordinator", agentRole: "worker", agentName: "^dev-[a-z0-9_-]+$", strip: "^dev-" });
  try { return fn(); } finally { desk.setNames(null); }
};

// A channel message and its answer, then a line typed inside the worker's thread (a desk record with `re`, also seen by the hook) and its answer.
function scenario() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-hide-")); fs.mkdirSync(path.join(dir, "po"));
  fs.writeFileSync(path.join(dir, "dev-1.jsonl"), report("dev-1", T0 + 20 * SEC, "start"));
  const lines = hubLine(T0, "me", "작업 시작해줘", "p1") + hubLine(T0 + 5 * SEC, "say", "알겠습니다", "p1")
    + hubLine(T0 + 100 * SEC, "me", "진행 상황 알려줘", "p2") + hubLine(T0 + 105 * SEC, "say", "거의 끝났습니다", "p2");
  fs.writeFileSync(path.join(dir, "po", "main.jsonl"), lines);
  const chat = [{ id: "r1", ms: T0 + 99 * SEC, at: T0 + 99 * SEC, text: "진행 상황 알려줘", to: "", po: "main", kind: "chat", re: "lead:dev-1", status: "sent" }];
  return { dir, lines, args: { data: desk.collect(dir), terms: [hub, worker], channels, shared: { "inbox.chat": chat }, now: T0 + 10 * MIN } };
}

test("the bridge's hide names the thread's reply and its answer, not the channel message and its answer", () => asCoordinator(() => {
  const { args } = scenario();
  const { hide } = bridge.phoneThreads("main", args);
  assert.deepEqual(hide.ms, [T0 + 105 * SEC]);
  assert.deepEqual(hide.pid, ["p2"]);
}));

test("parity: the hub lines the phone draws in the channel are the desk's channel rows", async () => {
  const { lineHidden, cleanHide } = await chat_();
  const { lines, args } = scenario();
  const { desked, phoned } = asCoordinator(() => {
    const room = bridge.phoneRoom("main", args);
    const desked = desk.rootRows(room.raw, room.roots).filter((e) => e.who === "po" || e.who === "me").map((e) => e.text);
    const hide = cleanHide(JSON.parse(JSON.stringify(bridge.phoneThreads("main", args))));
    const phoned = lines.trim().split("\n").map((l) => bridge.toRecord({ hub: "main" }, l).rec)
      .map((rec) => ({ ...rec, at: Date.parse(rec.ts) })).filter((r) => !lineHidden(hide, r)).map((r) => r.body);
    return { desked, phoned };
  });
  assert.deepEqual(desked, ["작업 시작해줘", "알겠습니다"]);
  assert.deepEqual(phoned, desked);
});

test("an old bridge sends no hide: the phone hides nothing; odd values are dropped", async () => {
  const { cleanHide, lineHidden } = await chat_();
  const none = cleanHide({ ok: true });
  assert.equal(lineHidden(none, { kind: "say", at: 5 }), false);
  const odd = cleanHide({ hide: { ms: [5, "x", null], pid: ["p", 3, ""] } });
  assert.deepEqual([[...odd.ms], [...odd.pid]], [[5], ["p"]]);
  assert.equal(lineHidden(odd, { kind: "say", at: 5 }), true);
  assert.equal(lineHidden(odd, { kind: "me", at: 1, pid: "p" }), true);
  assert.equal(lineHidden(odd, { kind: "me", at: 5, pid: "q", hc: "dev-1" }), true);
  assert.equal(lineHidden(odd, { kind: "fwd", at: 5, pid: "p" }), false);
});

test("a big channel's answer with hide still fits one relay frame", () => asCoordinator(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-hide-big-")); fs.mkdirSync(path.join(dir, "po"));
  let lines = "";
  for (let i = 0; i < 4000; i++) lines += hubLine(T0 + i * SEC, "me", `말 ${i}`, `p-${i}-${"x".repeat(30)}`) + hubLine(T0 + i * SEC + 500, "say", `답 ${i}`, `p-${i}-${"x".repeat(30)}`);
  fs.writeFileSync(path.join(dir, "po", "main.jsonl"), lines);
  const r = bridge.phoneThreads("main", { data: desk.collect(dir), terms: [hub], channels, now: T0 + 3 * 60 * MIN });
  assert.ok(Buffer.byteLength(JSON.stringify(r)) <= 150 * 1024);
}));
