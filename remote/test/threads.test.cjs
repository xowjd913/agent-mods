"use strict";
// #400: the phone's thread list comes from the desk's own pipeline, so the sections and counts are the desk's.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const bridge = require("../bridge/bridge.cjs");
const desk = require("../../herdr/mods/inbox/inbox.cjs");

const T0 = Date.parse("2026-12-17T09:00:00Z"), MIN = 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const rep = (leader, ms, kind, extra = {}) => JSON.stringify({ v: 1, ts: iso(ms), leader, terminal: `t-${leader}`, kind, title: kind, body: "", ...extra }) + "\n";
const term = (name, status, parent = "t1") => ({ address: `t-${name}`, name, status, parent, labels: { role: "worker" } });
const hub = { address: "t1", name: "", status: "idle", labels: { role: "coordinator", coordinator: "main" } };

function fixture(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-thr-")); fs.mkdirSync(path.join(d, "po"));
  for (const [n, text] of Object.entries(files)) fs.writeFileSync(path.join(d, `${n}.jsonl`), text);
  return d;
}
const asCoordinator = (fn) => {
  desk.setNames({ ...desk.DEFAULT_NAMES, preset: "coordinator", hubRole: "coordinator", hubIdLabel: "coordinator", agentRole: "worker", agentName: "^dev-[a-z0-9_-]+$", strip: "^dev-" });
  try { return fn(); } finally { desk.setNames(null); }
};
const channels = [{ id: "main", po: "main", name: "main" }];

test("phone thread list: working → 진행 중, 쉰 지 오래 → 유휴, 완료 → 해결됨, with the desk's counts and the lines of each thread", () => asCoordinator(() => {
  const now = T0 + 60 * MIN;
  const d = fixture({
    "dev-a": rep("dev-a", T0, "start", { title: "[dev-a] 시작", body: "- 작업: 로그인" }) + rep("dev-a", T0 + MIN, "auto"),
    "dev-b": rep("dev-b", T0, "start") + rep("dev-b", T0 + MIN, "auto"),
    "dev-c": rep("dev-c", T0, "start") + rep("dev-c", T0 + 2 * MIN, "done", { title: "[dev-c] 완료" }),
  });
  const terms = [hub, term("dev-a", "working"), term("dev-b", "idle"), term("dev-c", "idle")];
  const r = bridge.phoneThreads("main", { data: desk.collect(d), terms, channels, now });
  assert.equal(r.ok, true);
  assert.deepEqual(r.open.map((x) => x.lead), ["dev-a"]);
  assert.deepEqual(r.idle.map((x) => x.lead), ["dev-b"]);
  assert.deepEqual(r.done.map((x) => x.lead), ["dev-c"]);
  assert.deepEqual(r.counts, { open: 1, idle: 1, done: 1 });
  assert.equal(r.open[0].lines, undefined);
}));

test("phone thread list: the same rows as the desk's threadList on the same timeline; unknown channel is refused", () => asCoordinator(() => {
  const now = T0 + 10 * MIN;
  const d = fixture({ "dev-a": rep("dev-a", T0, "start") + rep("dev-a", T0 + MIN, "decision", { title: "[dev-a] 결정", body: "A or B" }) });
  const data = desk.collect(d), terms = [hub, { ...term("dev-a", "idle"), labels: { role: "worker", wait: "decision" } }];
  const r = bridge.phoneThreads("main", { data, terms, channels, now });
  assert.deepEqual(r.open.map((x) => [x.lead, x.status]), [["dev-a", "decision"]]);
  assert.equal(bridge.phoneThreads("nope", { data, terms, channels, now }).ok, false);
}));

const chat_ = () => import(require("url").pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
const APP = fs.readFileSync(path.join(__dirname, "../pwa/app.js"), "utf8");

test("phone: the bridge's rows pass cleanThreads unchanged in count, odd fields are dropped, an old bridge's answer is empty lists", async () => {
  const { cleanThreads, threadSearch } = await chat_();
  const now = T0 + 60 * MIN;
  const d = fixture({ "dev-a": rep("dev-a", T0, "start") + rep("dev-a", T0 + MIN, "auto"), "dev-c": rep("dev-c", T0, "start") + rep("dev-c", T0 + 2 * MIN, "done") });
  const r = asCoordinator(() => bridge.phoneThreads("main", { data: desk.collect(d), terms: [hub, term("dev-a", "working"), term("dev-c", "idle")], channels, now }));
  const m = JSON.parse(JSON.stringify(r)), c = cleanThreads({ ...m, open: [...m.open, { key: 1 }, null] });
  assert.deepEqual([c.open.length, c.idle.length, c.done.length], [r.counts.open, r.counts.idle, r.counts.done]);
  assert.deepEqual(cleanThreads({}), { open: [], idle: [], done: [] });
  assert.deepEqual(threadSearch(c.open, "dev-a").map((x) => x.lead), ["dev-a"]);
  assert.deepEqual(threadSearch(c.open, "없는말"), []);
  assert.equal(threadSearch(c.open, "  ").length, c.open.length);
});

test("phone: the bridge answers {t:\"threads\"} and the app waits for it, lists it and opens a worker's thread from a row", () => {
  const BR = fs.readFileSync(path.join(__dirname, "../bridge/bridge.cjs"), "utf8");
  assert.match(BR, /m\?\.t === "threads"/);
  assert.match(APP, /"prmergeack", "threads"[,\]]/);
  assert.match(APP, /go\(\{ type: "threads", id \}\)/);
  assert.match(APP, /go\(\{ type: "lead", name: r\.kind === "lead"/);
});

test("phone: the thread list draws a 유휴 section (count in its header, folded by default while a thread is in progress, #471) from the bridge's idle rows", () => {
  assert.match(APP, /`유휴 · \$\{idle\.length\}`/);
  assert.match(APP, /fold\.idle \? idle\.map/);
  assert.match(APP, /let thr = null, thDone = null, thIdle = null/);
});

test("phone thread list: a team member working or an error line keeps the thread 진행 중 like the desk; a big channel's answer fits one relay frame", () => asCoordinator(() => {
  const now = T0 + 60 * MIN;
  const d = fixture({ "dev-a": rep("dev-a", T0, "start") + rep("dev-a", T0 + MIN, "auto"), "dev-b": rep("dev-b", T0, "start") + rep("dev-b", T0 + MIN, "auto") });
  fs.writeFileSync(path.join(d, "po", "main.jsonl"), JSON.stringify({ ts: iso(T0 - MIN), kind: "me", text: "시작하자", pid: "p1" }) + "\n");
  const terms = [hub, term("dev-a", "idle"), term("dev-b", "idle")];
  const r = bridge.phoneThreads("main", { data: desk.collect(d), terms, channels, now, live: { "dev-a": { s: "idle", crew: "working" } }, steps: new Map([["t-dev-b", { m: "API Error: 529 overloaded" }]]) });
  assert.deepEqual([r.open.map((x) => x.lead).sort(), r.idle.length], [["dev-a", "dev-b"], 0]);
  const files = {};
  for (let i = 0; i < 300; i++) files[`dev-w${i}`] = rep(`dev-w${i}`, T0, "start", { body: "작업 ".repeat(100) }) + rep(`dev-w${i}`, T0 + MIN, "auto");
  const big = bridge.phoneThreads("main", { data: desk.collect(fixture(files)), terms: [hub, ...Object.keys(files).map((n) => term(n, "idle"))], channels, now });
  assert.ok(Buffer.byteLength(JSON.stringify(big)) <= 150 * 1024);
  assert.equal(big.counts.open + big.counts.idle + big.counts.done, 300);
}));

test("phone 해결됨: the newest 20 until 더 보기, a search word shows every match — the same as the desk's threadDoneShown", async () => {
  const { threadDoneShown, THREAD_DONE_MAX } = await chat_();
  const rows = Array.from({ length: 35 }, (_, i) => ({ key: `k${i}` }));
  assert.equal(THREAD_DONE_MAX, desk.THREAD_DONE_MAX);
  for (const [more, q] of [[false, ""], [true, ""], [false, "  "], [false, "x"]]) assert.deepEqual(threadDoneShown(rows, more, q), desk.threadDoneShown(rows, more, q));
  assert.equal(threadDoneShown(rows).length, 20);
  assert.equal(threadDoneShown(rows, true).length, 35);
});

test("phone thread button shows the open count like the desk header; the 워커 tab lists the channels that hold past workers", async () => {
  const { threadsBtnText, pastChannels } = await chat_();
  assert.equal(threadsBtnText(0), "🧵 스레드");
  assert.equal(threadsBtnText(3), "🧵 스레드 3");
  const channels = new Map([["a", { id: "a", name: "개발" }], ["b", { id: "b", name: "문서" }], ["c", { id: "c", name: "빈 채널" }]]);
  const past = [{ name: "w1", chan: "a" }, { name: "w2", chan: "a" }, { name: "w3", chan: "b" }, { name: "w4", chan: "" }, { name: "w5", chan: "gone" }];
  const r = pastChannels(past, channels);
  assert.deepEqual(r.chans.map((c) => c.id), ["a", "b"]);
  assert.deepEqual(r.loose.map((L) => L.name), ["w4", "w5"]);
});

test("#466 workers without a channel: no 지난 스레드 fold, the finished ones follow the live ones newest first, at most PAST_MAX", async () => {
  const { leaderSplit, flatLeaders, PAST_MAX } = await chat_();
  const L = (name, at, live = false) => ({ name, last: at ? { at } : null, live });
  const s = leaderSplit([L("done-old", 10), L("live-old", 20, true), L("done-new", 30), L("live-new", 40, true), L("empty", 0)], (x) => x.live);
  assert.deepEqual(flatLeaders(s).map((x) => [x.L.name, x.past]), [["live-new", false], ["live-old", false], ["done-new", true], ["done-old", true]]);
  const many = Array.from({ length: 25 }, (_, i) => L(`d${i}`, i + 1));
  const m = leaderSplit(many, () => false);
  assert.equal(PAST_MAX, 20);
  assert.equal(m.past.length, 20);
  assert.equal(m.past[0].name, "d24");
  assert.equal(leaderSplit(many, () => false, 3).past.length, 3);
});

test("#466 the phone home and 워커 tab draw no 지난 스레드 toggle", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../pwa/app.js"), "utf8");
  assert.doesNotMatch(src, /지난 스레드/);
  assert.doesNotMatch(src, /pastToggle/);
  assert.equal((src.match(/if \(x\.past\) r(\.node)?\.classList\.add\("past"\)/g) ?? []).length, 2); // finished rows stay dimmed (.list .past)
  assert.match(require("node:fs").readFileSync(require("node:path").join(__dirname, "../pwa/style.css"), "utf8"), /\.list \.past[^{]*\{ opacity: \.65; \}/);
});
