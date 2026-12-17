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

const phoneRecs = (lines) => lines.trim().split("\n").map((l) => bridge.toRecord({ hub: "main" }, l).rec).map((rec) => ({ ...rec, at: Date.parse(rec.ts) }));

test("the bridge's hide puts the thread's reply and its answer in the worker's thread, not the channel message and its answer", () => asCoordinator(() => {
  const { args } = scenario();
  const { hide } = bridge.phoneThreads("main", args);
  assert.deepEqual(hide, { ms: { [T0 + 105 * SEC]: "dev-1" }, pid: { p2: "dev-1" } });
}));

test("parity: the hub lines the phone draws in the channel are the desk's channel rows, and the worker's thread screen gets the rest", async () => {
  const { lineHome, cleanHide } = await chat_();
  const { lines, args } = scenario();
  const { desked, channel, thread } = asCoordinator(() => {
    const room = bridge.phoneRoom("main", args);
    const desked = desk.rootRows(room.raw, room.roots).filter((e) => e.who === "po" || e.who === "me").map((e) => e.text);
    const hide = cleanHide(JSON.parse(JSON.stringify(bridge.phoneThreads("main", args))));
    const recs = phoneRecs(lines);
    return { desked, channel: recs.filter((r) => !lineHome(hide, r)).map((r) => r.body), thread: recs.filter((r) => lineHome(hide, r) === "dev-1").map((r) => r.body) };
  });
  assert.deepEqual(desked, ["작업 시작해줘", "알겠습니다"]);
  assert.deepEqual(channel, desked);
  assert.deepEqual(thread, ["진행 상황 알려줘", "거의 끝났습니다"]);
});

test("a worker's report line (<hc>) is never hidden from the channel body", async () => {
  const { lineHome, cleanHide } = await chat_();
  const { dir, args } = scenario();
  const report = `<hc from="dev-1">[dev-1] 결정 필요: A or B</hc>`;
  fs.appendFileSync(path.join(dir, "po", "main.jsonl"), hubLine(T0 + 30 * SEC, "me", report, "p3"));
  const hide = asCoordinator(() => cleanHide(JSON.parse(JSON.stringify(bridge.phoneThreads("main", { ...args, data: desk.collect(dir) })))));
  const rec = phoneRecs(hubLine(T0 + 30 * SEC, "me", report, "p3"))[0];
  assert.ok(rec.hc);
  assert.equal(lineHome(hide, rec), "");
});

test("an old bridge sends no hide: the phone hides nothing; odd values are dropped", async () => {
  const { cleanHide, lineHome } = await chat_();
  assert.equal(lineHome(cleanHide({ ok: true }), { kind: "say", at: 5 }), "");
  const odd = cleanHide({ hide: { ms: { 5: "dev-1", x: "dev-2", 6: 3 }, pid: { p: "dev-1", q: "" } } });
  assert.deepEqual([[...odd.ms.keys()], [...odd.pid.keys()]], [["5"], ["p"]]);
  assert.equal(lineHome(odd, { kind: "say", at: 5 }), "dev-1");
  assert.equal(lineHome(odd, { kind: "me", at: 1, pid: "p" }), "dev-1");
  assert.equal(lineHome(odd, { kind: "me", at: 5, pid: "q", hc: "dev-1" }), "");
  assert.equal(lineHome(odd, { kind: "fwd", at: 5, pid: "p" }), "");
});

test("a channel with thousands of hub lines: hide stays small and the answer fits one relay frame", () => asCoordinator(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-hide-big-")); fs.mkdirSync(path.join(dir, "po"));
  fs.writeFileSync(path.join(dir, "dev-1.jsonl"), report("dev-1", T0 - SEC, "start"));
  const chat = [];
  let lines = "";
  for (let i = 0; i < 3000; i++) {
    const at = T0 + i * 4 * SEC, pid = `p-${i}-${"x".repeat(30)}`;
    lines += hubLine(at, "me", `말 ${i}`, pid) + hubLine(at + 500, "say", `답 ${i}`, pid);
    chat.push({ id: `r${i}`, ms: at - 100, at: at - 100, text: `말 ${i}`, to: "", po: "main", kind: "chat", re: "lead:dev-1", status: "sent" });
  }
  fs.writeFileSync(path.join(dir, "po", "main.jsonl"), lines);
  const r = bridge.phoneThreads("main", { data: desk.collect(dir), terms: [hub, worker], channels, shared: { "inbox.chat": chat }, now: T0 + 4 * 60 * MIN });
  assert.ok(Object.keys(r.hide.ms).length > 10 && Object.keys(r.hide.ms).length <= 100);
  assert.ok(Buffer.byteLength(JSON.stringify(r)) <= 150 * 1024);
}));
