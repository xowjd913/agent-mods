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

test("phone thread list: working → 진행 중, 쉰 지 오래 → 유휴, 완료(터미널 닫힘) → 해결됨, with the desk's counts and the lines of each thread", () => asCoordinator(() => {
  const now = T0 + 60 * MIN;
  const d = fixture({
    "dev-a": rep("dev-a", T0, "start", { title: "[dev-a] 시작", body: "- 작업: 로그인" }) + rep("dev-a", T0 + MIN, "auto"),
    "dev-b": rep("dev-b", T0, "start") + rep("dev-b", T0 + MIN, "auto"),
    "dev-c": rep("dev-c", T0, "start", { po: "main" }) + rep("dev-c", T0 + 2 * MIN, "done", { title: "[dev-c] 완료", po: "main" }),
  });
  const terms = [hub, term("dev-a", "working"), term("dev-b", "idle")];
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

// #475 `hc ls --json` prints no labels: the bridge's terminals carry none, so a worker that only started (no report yet) had no channel and no thread.
const bare = ({ labels, ...t }) => t;
const names = { labelRole: "role", hubRole: "coordinator", hubIdLabel: "coordinator" };
test("#475 a worker that only started is 진행 중 from its start: on the desk (labeled terminals) and on the phone (hc ls terminals + the hub's address)", () => asCoordinator(() => {
  const now = T0 + 2 * MIN;
  const data = desk.collect(fixture({ "dev-a": rep("dev-a", T0, "start", { title: "개발 · #474 말풍선" }) }));
  const labeled = [hub, term("dev-a", "working")], plain = labeled.map(bare);
  const open = (r) => r.open.map((x) => [x.lead, x.status]);
  assert.deepEqual(open(bridge.phoneThreads("main", { data, terms: labeled, channels, now })), [["dev-a", "work"]]);
  assert.deepEqual(open(bridge.phoneThreads("main", { data, terms: plain, channels, now, hubs: { main: "t1" }, names })), [["dev-a", "work"]]);
  assert.deepEqual(bridge.phoneThreads("main", { data, terms: plain, channels, now }).counts, { open: 0, idle: 0, done: 0 }, "without the hub's address the channel is unknown");
}));

test("#475 hubLabeled: only a hub terminal with no labels gets them; bad ids and addresses are skipped; no names → unchanged", () => {
  const terms = [{ address: "t1" }, { address: "t2", labels: { role: "worker" } }, { address: "t3" }];
  const out = bridge.hubLabeled(terms, { main: "t1", other: "t2", "Bad Id": "t3", x: "t 4" }, names);
  assert.deepEqual(out.map((t) => t.labels ?? null), [{ role: "coordinator", coordinator: "main" }, { role: "worker" }, null]);
  assert.equal(bridge.hubLabeled(terms, { main: "t1" }, null), terms);
});

test("#475 a message another channel's coordinator sent with hc send is no worker thread (desk threadList and the phone)", () => asCoordinator(() => {
  const now = T0 + 10 * MIN;
  const d = fixture({ "dev-a": rep("dev-a", T0, "start") });
  const line = (ms, kind, text, pid) => JSON.stringify({ ts: iso(ms), kind, text, pid }) + "\n";
  fs.writeFileSync(path.join(d, "po", "main.jsonl"), line(T0 + MIN, "me", '<hc from="t9 po-ch-other"># Request from another coordinator\n리뷰어 설정 칸을 추가해 주세요</hc>', "p1")
    + line(T0 + MIN + 5000, "say", "다른 코디네이터의 요청을 이슈로 등록했습니다", "p1"));
  const data = desk.collect(d), terms = [hub, term("dev-a", "idle"), { address: "t9", name: "po-ch-other", status: "working" }];
  const r = bridge.phoneThreads("main", { data, terms, channels, now });
  const all = [...r.open, ...r.idle, ...r.done];
  assert.deepEqual(all.map((x) => x.lead), ["dev-a"]);
  assert.ok(all.every((x) => !x.workers.includes("po-ch-other")));
  const room = bridge.phoneRoom("main", { data, terms, channels, now });
  assert.ok(room.raw.some((e) => e.who === "l:po-ch-other"), "the line itself stays in the channel's timeline");
  const list = desk.threadList(room.roots, { working: new Set(["po-ch-other"]) }, "", now);
  assert.ok([...list.open, ...list.idle, ...list.done].every((x) => x.lead !== "po-ch-other"));
}));

test("#475 the desk (main.js) keeps the same msgStatus and threadList as inbox.cjs", () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, "../../herdr/mods/inbox", f), "utf8");
  const fn = (s, name) => { const i = s.indexOf(`function ${name}(`); return s.slice(i, s.indexOf("\n}\n", i)); };
  for (const name of ["msgStatus", "threadList"]) assert.equal(fn(src("main.js"), name), fn(src("inbox.cjs"), name), name);
});

test("#475 review: a 완료 report wins over a working terminal; a finished worker is not 진행 중 (#478: 유휴 while its terminal is open); the worker's own error line does not stick to its thread", () => asCoordinator(() => {
  const now = T0 + 5 * MIN;
  const data = desk.collect(fixture({
    "dev-a": rep("dev-a", T0, "start"),
    "dev-b": rep("dev-b", T0, "start") + rep("dev-b", T0 + 4 * MIN, "done", { title: "[dev-b] 완료" }), // #478 within the grace: a tail right after the report
    "dev-c": rep("dev-c", T0, "start") + rep("dev-c", T0 + MIN, "done", { title: "[dev-c] 완료" }),
  }));
  const terms = [hub, term("dev-a", "working"), term("dev-b", "working"), term("dev-c", "idle")];
  const r = bridge.phoneThreads("main", { data, terms, channels, now });
  assert.deepEqual(r.open.map((x) => [x.lead, x.status]), [["dev-a", "work"]]);
  assert.deepEqual(r.idle.map((x) => [x.lead, x.status]).sort(), [["dev-b", "done"], ["dev-c", "done"]]);
  assert.deepEqual(r.done, []);
  const roots = bridge.phoneRoom("main", { data, terms, channels, now }).roots;
  const b = roots.find((t) => t.key === "lead:dev-b");
  assert.equal(desk.msgStatus(b, { working: new Set(["dev-b"]), err: new Map([["dev-b", "API Error"]]) }), "done");
}));

test("#475 review: only a channel's coordinator is left out; a worker that reports only with hc send stays, whatever its name", () => asCoordinator(() => {
  const now = T0 + 10 * MIN;
  const d = fixture({});
  const line = (ms, text, pid) => JSON.stringify({ ts: iso(ms), kind: "me", text, pid }) + "\n";
  fs.writeFileSync(path.join(d, "po", "main.jsonl"), line(T0 + MIN, '<hc from="t9 po-ch-other">요청 하나</hc>', "p1")
    + line(T0 + 2 * MIN, '<hc from="t8 coord-other-repo">요청 둘</hc>', "p2") + line(T0 + 3 * MIN, '<hc from="t7 helper-1">[helper-1] 완료\n브랜치: x</hc>', "p3"));
  const chs = [...channels, { id: "ch-other", po: "ch-other", name: "Other Repo" }];
  const r = bridge.phoneThreads("main", { data: desk.collect(d), terms: [hub], channels: chs, now });
  assert.deepEqual([...r.open, ...r.idle, ...r.done].map((x) => x.lead), ["helper-1"]);
  assert.deepEqual(["po-ch-other", "coord-other-repo", "coord-other-repo-2", "coord-ch-80fwk3qnf", "helper-1", "dev-1"].map(desk.isHubName), [true, true, true, true, false, false]);
}));

test("#478 a finished worker whose terminal is open is 유휴 with its ✅ 완료 status; closed or its agent gone, 해결됨; the desk's threadList gives the same groups", () => asCoordinator(() => {
  const now = T0 + 5 * MIN;
  const done = (n) => rep(n, T0, "start", { po: "main" }) + rep(n, T0 + MIN, "done", { title: `[${n}] 완료`, po: "main" }); // a closed worker keeps its channel by its reports' po
  const data = desk.collect(fixture({ "dev-a": done("dev-a"), "dev-b": done("dev-b"), "dev-c": done("dev-c"), "dev-d": done("dev-d"), "dev-e": rep("dev-e", T0, "start") }));
  const terms = [hub, { ...term("dev-a", "done"), state: "live" }, term("dev-b", "idle"), { ...term("dev-d", ""), state: "live" }, term("dev-e", "working")];
  const r = bridge.phoneThreads("main", { data, terms, channels, now });
  assert.deepEqual(r.open.map((x) => [x.lead, x.status]), [["dev-e", "work"]]);
  assert.deepEqual(r.idle.map((x) => [x.lead, x.status]).sort(), [["dev-a", "done"], ["dev-b", "done"]]);
  assert.deepEqual(r.done.map((x) => [x.lead, x.status]).sort(), [["dev-c", "done"], ["dev-d", "done"]], "no terminal, or a shell with no agent left");
  assert.deepEqual(r.counts, { open: 1, idle: 2, done: 2 });
  const roots = bridge.phoneRoom("main", { data, terms, channels, now }).roots;
  const alive = new Set(terms.filter(desk.termAlive).map((t) => t.name)), working = new Set(["dev-e"]);
  const list = desk.threadList(roots, { working, err: new Map(), alive }, "", now);
  const leads = (k) => list[k].map((x) => x.lead).sort();
  assert.deepEqual([leads("open"), leads("idle"), leads("done")], [r.open.map((x) => x.lead), r.idle.map((x) => x.lead).sort(), r.done.map((x) => x.lead).sort()]);
  const after = bridge.phoneThreads("main", { data, terms: terms.filter((t) => t.name !== "dev-a"), channels, now });
  assert.deepEqual(after.done.map((x) => x.lead).sort(), ["dev-a", "dev-c", "dev-d"], "once its terminal closes, the thread goes to 해결됨");
}));

test("#478 the desk (main.js) keeps the same termAlive and threadGroup as inbox.cjs, and its liveOf passes alive", () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, "../../herdr/mods/inbox", f), "utf8");
  const arrow = (s, name) => { const i = s.indexOf(`const ${name} = `); return i < 0 ? "" : s.slice(i, s.indexOf(name === "termAlive" ? "\n" : "\n};\n", i)); };
  for (const name of ["termAlive", "threadGroup"]) { const a = arrow(src("main.js"), name); assert.ok(a.length > 20, name); assert.equal(a, arrow(src("inbox.cjs"), name), name); }
  assert.match(src("main.js"), /if \(termAlive\(t\)\) alive\.add\(name\);/);
  assert.match(src("main.js"), /return \{ working, err, alive \};/);
});

test("#478 review: a reused worker (no new start report) that works past 2 minutes after its 완료 is 진행 중; a short tail right after the report stays 유휴", () => asCoordinator(() => {
  const data = desk.collect(fixture({ "dev-a": rep("dev-a", T0, "start") + rep("dev-a", T0 + MIN, "done", { title: "[dev-a] 완료" }) }));
  const terms = [hub, term("dev-a", "working")];
  const at = (now) => bridge.phoneThreads("main", { data, terms, channels, now });
  assert.deepEqual(at(T0 + 2 * MIN).idle.map((x) => [x.lead, x.status]), [["dev-a", "done"]], "1 minute after the report");
  assert.deepEqual(at(T0 + 3 * MIN).open.map((x) => [x.lead, x.status]), [["dev-a", "work"]], "2 minutes after the report");
  const roots = bridge.phoneRoom("main", { data, terms, channels, now: T0 + 3 * MIN }).roots;
  const live = { working: new Set(["dev-a"]), err: new Map(), alive: new Set(["dev-a"]) };
  assert.deepEqual(desk.threadList(roots, live, "", T0 + 3 * MIN).open.map((x) => x.status), ["work"]);
  assert.deepEqual(desk.threadList(roots, live, "", T0 + 2 * MIN).idle.map((x) => x.status), ["done"]);
}));

test("#485 the 스레드 button summary: open count, at most 3 working workers (+ the rest), unread of open and idle; phone and desk are the same", async () => {
  const { threadsSummary } = await chat_();
  const row = (lead, status, unread = 0) => ({ lead, status, unread });
  assert.deepEqual(threadsSummary(null), { open: 0, working: [], more: 0, unread: 0 });
  assert.deepEqual(threadsSummary({ open: [], idle: [], done: [row("w", "done", 9)] }), { open: 0, working: [], more: 0, unread: 9 }); // resolved threads count too
  const data = { open: [row("a", "work", 1), row("b", "ask", 2), row("a", "work"), row("c", "work"), row("d", "work"), row("e", "work", 3)], idle: [row("f", "done", 4)], done: [row("g", "done", 5)] };
  const s = threadsSummary(data);
  assert.deepEqual(s, { open: 6, working: ["a", "c", "d"], more: 1, unread: 15 }); // b only asks (not working); a counts once
  assert.deepEqual(threadsSummary(data, 2).working, ["a", "c"]);
  assert.deepEqual(s, desk.threadsSummary(data));
  assert.deepEqual(threadsSummary({ open: [row("a", "err")] }), { open: 1, working: [], more: 0, unread: 0 });
  // every working worker of a thread in progress, once each, at most 3; a thread with none working shows its lead
  const wk = (lead, workers, status = "work") => ({ lead, workers, status, unread: 0 });
  const live = new Set(["w1", "w2", "w3", "w4"]), isLive = (n) => live.has(n);
  const t = { open: [wk("w1", ["w1", "x1", "w2"]), wk("w3", ["w3", "w2", "w4"]), wk("q", ["q", "q2"]), wk("e", ["e1", "e2"], "err")] };
  assert.deepEqual(threadsSummary(t, 3, isLive), { open: 4, working: ["w1", "w2", "w3"], more: 2, unread: 0 }); // w4 and q (nobody of its thread is live) are the rest
  assert.deepEqual(threadsSummary(t, 3, isLive), desk.threadsSummary(t, 3, isLive));
  assert.deepEqual(threadsSummary({ open: [wk("q", ["q", "q2"])] }, 3, isLive).working, ["q"]);
  assert.deepEqual(threadsSummary({ open: [wk("q", ["q", "q2"])] }).working, ["q", "q2"]); // no live info: the thread's workers
  const arrow = (src) => { const i = src.indexOf("const threadsSummary = "); return src.slice(i, src.indexOf("\n};\n", i)); };
  const f = (n) => fs.readFileSync(path.join(__dirname, "../../herdr/mods/inbox", n), "utf8");
  assert.ok(arrow(f("main.js")).length > 100);
  assert.equal(arrow(f("main.js")), arrow(f("inbox.cjs")));
});

test("#485 the phone channel header has no leader chip strip; the 스레드 button carries the summary", () => {
  const app = fs.readFileSync(path.join(__dirname, "../pwa/app.js"), "utf8");
  assert.doesNotMatch(app, /h\("div", "strip", \.\.\.ls\.map/);
  assert.doesNotMatch(app, /const chip = \(L\) =>/);
  const css = fs.readFileSync(path.join(__dirname, "../pwa/style.css"), "utf8");
  assert.doesNotMatch(css, /\.lchip|\.strip\b/); // the chip strip's styles are gone
  assert.match(app, /threadsSummary\(tdata, 3, \(n\) => statusOf\(n\) === "working"\)/);
  assert.doesNotMatch(app, /if \(!tdata\) tsum\.unread = /); // #498 no phone-side unread before the list comes (it flashed a number the list removed)
  // #488 the summary is condensed into the header icon: unread (or open) badge, a green dot and the names in its label while someone works
  assert.match(app, /sum\?\.unread \? h\("span", "hbadge", String\(sum\.unread\)\) : sum\?\.open \? h\("span", "hbadge n", String\(sum\.open\)\)/);
  assert.match(app, /const hav = who \? h\("span", "hav", \.\.\.sum\.working\.map\(\(n\) => avatar\(n, "xs"\)\)/);
  assert.match(app, /작업 중 \$\{sum\.working\.map\(short\)\.join\(", "\)\}/);
  assert.match(css, /\.hbadge \{ position: absolute;/);
  const main = fs.readFileSync(path.join(__dirname, "../../herdr/mods/inbox/main.js"), "utf8");
  assert.match(main, /this\.button\(t, "ch-threads", this\.threadsLabel\(t, thSum\)/);
});

// #488 review: run the header icons for real on a tiny DOM: the 스레드 button carries the working avatars, the badge and the label; 터미널 is an icon.
test("#488 header icons: threadsBtn and termBtn build the icon, badge and working avatars", () => {
  const app = fs.readFileSync(path.join(__dirname, "../pwa/app.js"), "utf8");
  const cut = (from, to) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
  const src = cut("const SVG_NS =", "function chanThreadSum") + cut("function termBtn(", "// #289 이전 기록 더 보기");
  const el = (tag) => ({ tag, cls: "", kids: [], attrs: {}, onclick: null, setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k]; }, append(...k) { this.kids.push(...k); } });
  const document = { createElementNS: (_, tag) => el(tag) };
  const h = (tag, cls, ...kids) => { const e = el(tag); e.cls = cls; e.kids = kids.filter((k) => k != null && k !== false); return e; };
  const avatar = (n, size) => h("span", `av ${size}`, n);
  const went = [], opened = [];
  const make = new Function("document", "h", "avatar", "short", "go", "openScreen", `${src}\nreturn { threadsBtn, termBtn };`);
  const { threadsBtn, termBtn } = make(document, h, avatar, (n) => n.replace(/^dev-/, ""), (v) => went.push(v), (t, title) => opened.push([t, title]));
  const find = (e, cls) => (e?.cls ?? "").split(" ").includes(cls) ? e : (e?.kids ?? []).map((k) => find(k, cls)).find(Boolean);

  const b = threadsBtn("c1", "🧵 스레드 3", { open: 3, working: ["dev-a", "dev-b"], more: 1, unread: 2 });
  assert.equal(b.tag, "button"); assert.equal(b.type, "button");
  assert.equal(b.kids[1].tag, "svg"); assert.equal(b.kids[1].kids[0].tag, "path");
  assert.deepEqual(find(b, "hav").kids.filter((k) => k.cls === "av xs").map((k) => k.kids[0]), ["dev-a", "dev-b"]);
  assert.ok(find(b, "dot"), "a green dot while someone works");
  assert.equal(find(b, "hbadge").kids[0], "2"); assert.ok(!find(b, "n"), "unread wins over the open count");
  assert.equal(b.attrs["aria-label"], "🧵 스레드 3 · 안 읽음 2 · 작업 중 a, b 외 1명");
  b.onclick(); assert.deepEqual(went, [{ type: "threads", id: "c1" }]);

  const idle = threadsBtn("c1", "🧵 스레드 1", { open: 1, working: [], more: 0, unread: 0 });
  assert.ok(!find(idle, "hav"), "no avatars when nobody works");
  assert.equal(find(idle, "hbadge").cls, "hbadge n"); assert.equal(find(idle, "hbadge").kids[0], "1");

  const t = termBtn({ hub: "h1" }, "코디네이터 터미널");
  assert.equal(t.attrs["aria-label"], "터미널 보기"); assert.equal(t.kids[0].tag, "svg");
  t.onclick(); assert.deepEqual(opened, [[{ hub: "h1" }, "코디네이터 터미널"]]);
});

test("#488 review: the connection dot keeps a 40px tap area; narrow phones show fewer header avatars", () => {
  const css = fs.readFileSync(path.join(__dirname, "../pwa/style.css"), "utf8");
  assert.match(css, /\.conn\.dotonly \{ width: 40px; height: 40px;/);
  assert.match(css, /@media \(max-width: 360px\) \{ \.hav \.av:nth-child\(n\+3\) \{ display: none; \} \}/);
  assert.match(css, /@media \(max-width: 340px\) \{ \.hav \.av:nth-child\(n\+2\) \{ display: none; \} \}/);
});

// #492 a coordinator's own subagent (sub-<id>.jsonl, subchat.cjs threadRecord): one thread each, the same rows on the phone as on the desk.
const S = require("../../herdr/mods/inbox/subchat.cjs");
function subThread(d, id, desc, { now = T0, stop = null } = {}) {
  const rec = { type: "general-purpose", desc };
  S.threadRecord(d, { hook_event_name: "SubagentStart", agent_id: id }, "main", rec, { now, terminal: "t1", spawnFill: null });
  if (stop !== null) S.threadRecord(d, { hook_event_name: "SubagentStop", agent_id: id, last_assistant_message: stop }, "main", rec, { now: now + MIN, terminal: "t1" });
}

test("#492 phone thread list: three running reviewers are 진행 중, a finished one 해결됨, with their role; the same rows as the desk; never a leader", async () => asCoordinator(async () => {
  const d = fixture({}), base = Date.now() - 45 * MIN; // collect() reads the state at the real time (a start an hour old with no stop is stale)
  subThread(d, "r1", "리뷰: 문서 현행성", { now: base }); subThread(d, "r2", "리뷰: 규칙 일관성", { now: base }); subThread(d, "r3", "리뷰: 링크", { now: base });
  subThread(d, "r4", "조사: 훅 순서", { now: base, stop: "po-hook.cjs 첫 줄" });
  const now = Date.now(), data = desk.collect(d), terms = [hub];
  const r = bridge.phoneThreads("main", { data, terms, channels, now });
  assert.deepEqual(r.open.map((x) => x.lead).sort(), ["sub-r1", "sub-r2", "sub-r3"]);
  assert.deepEqual(r.done.map((x) => [x.lead, x.task, x.summary, x.sub]), [["sub-r4", "훅 순서", "po-hook.cjs 첫 줄", { role: "조사", state: "done" }]]);
  assert.deepEqual([r.counts.open, r.counts.idle], [3, 0]);
  assert.equal(r.open.find((x) => x.lead === "sub-r1").sub.role, "리뷰어");
  assert.equal(data.leaders.length, 0);
  const D = desk.threadList(desk.msgThreads(desk.timeline("main", data.subThreads.map((s) => ({ s, owner: "main" })), [], [], [], now)), {}, "", now);
  assert.deepEqual(D.open.map((x) => x.key).sort(), r.open.map((x) => x.key).sort(), "desk and phone agree");
  const { cleanThreads, threadsSummary, isSubThread, subThreadInfo } = await chat_();
  const c = cleanThreads(r);
  assert.deepEqual(c.open.find((x) => x.lead === "sub-r2").sub, { role: "리뷰어", state: "running" }, "cleanThreads keeps the role");
  assert.deepEqual(threadsSummary(c), { open: 3, working: [], more: 0, unread: 0 });
  assert.ok(isSubThread("sub-r1") && !isSubThread("dev-492-x"));
  const recs = fs.readFileSync(path.join(d, "sub-r4.jsonl"), "utf8").trim().split("\n").map((l) => bridge.toRecord({ agent: "sub-r4" }, l)).filter(Boolean).map((x) => ({ ...x.rec, at: Date.parse(x.rec.ts) }));
  assert.ok(recs.every((x) => ["sub", "subfill", "subrx"].includes(x.kind)), "the phone gets only bubble records (the subt header stays on the desk)");
  assert.deepEqual(subThreadInfo(recs, "sub-r4"), { title: "훅 순서", role: "조사", running: false });
  const run = fs.readFileSync(path.join(d, "sub-r1.jsonl"), "utf8").trim().split("\n").map((l) => bridge.toRecord({ agent: "sub-r1" }, l)).filter(Boolean).map((x) => ({ ...x.rec, at: Date.parse(x.rec.ts) }));
  assert.equal(subThreadInfo(run, "sub-r1").running, true);
  assert.equal(subThreadInfo(run, "sub-r1", null, Date.now() + 2 * 60 * MIN).running, false, "review: a lost stop is no longer running after an hour, like the desk");
  assert.deepEqual(subThreadInfo(run, "sub-r1", c.open.find((x) => x.lead === "sub-r1")), { title: "문서 현행성", role: "리뷰어", running: true }, "the desk's row wins");
  assert.equal(subThreadInfo(run, "sub-r1", { task: "x", sub: { role: "리뷰어", state: "stale" } }).running, false);
}));

test("#492 phone app: a sub thread opens in the lead view with its bubbles, its title and role in the header, no composer and no terminal button", () => {
  assert.match(APP, /else if \(isSubThread\(name\)\) subt\.set\(name, \{ name, recs: \[\], subs: list, open: null \}\)/);
  assert.match(APP, /const L = D\.leaders\.get\(name\) \?\? D\.subt\?\.get\(name\) \?\?/);
  assert.match(APP, /\|\| \(v\.type === "lead" && isSubThread\(v\.name\)\); \/\/ #492/);
  assert.match(APP, /if \(v\.type === "lead" && isSubThread\(v\.name\)\) return \[\]; \/\/ #492/);
});

test("#492 PR review: the bridge's backlog keeps only the newest sub thread files with a few records each, so workers' reports are not pushed out; an older one is fetched when opened", () => {
  const d = fixture({ "dev-a": rep("dev-a", T0, "start") });
  for (let i = 0; i < 30; i++) {
    subThread(d, `b${i}`, "리뷰: x", { now: T0 + i * 1000, stop: "지적 1건\n1. y" });
    for (let k = 0; k < 10; k++) S.append(path.join(d, `sub-b${i}.jsonl`), [{ v: 1, ts: new Date(T0 + i * 1000 + k).toISOString(), leader: `sub-b${i}`, ref: `b${i}`, kind: "subrx", on: "ask", by: "리뷰어", emoji: "👀", op: "add" }]);
    fs.utimesSync(path.join(d, `sub-b${i}.jsonl`), (T0 + i * 1000) / 1000, (T0 + i * 1000) / 1000);
  }
  const recs = new bridge.Tail(d).init();
  const files = new Set(recs.filter((r) => r.agent.startsWith("sub-")).map((r) => r.agent));
  assert.equal(files.size, 20);
  assert.ok(!files.has("sub-b0") && files.has("sub-b29"));
  for (const f of files) assert.ok(recs.filter((r) => r.agent === f).length <= 12);
  assert.ok(recs.some((r) => r.agent === "dev-a" && r.rec.kind === "start"));
  const older = bridge.olderOf(d, { agent: "sub-b0" });
  assert.ok(older.ok && older.list.some((r) => r.rec.kind === "sub"), "an older sub thread's file is still served on request");
  assert.match(APP, /if \(!L\.subs\?\.length && !OLDER\.has\(`\$\{A\.r\}\|ag:\$\{name\}`\) && A\.linked && A\.desk\) queueMicrotask\(\(\) => loadOlder\(A, `ag:\$\{name\}`, \{ agent: name \}\)\)/);
});

test("#498 the header badge and the channel list button count the last list of the channel; reading, reconnect, desk restart and a failed request clear it", async () => {
  const { threadsSummary, threadsKnown } = await chat_();
  assert.equal(threadsSummary(threadsKnown(null, null)).unread, 0, "no list known: no number");
  assert.equal(threadsSummary(threadsKnown(null, { open: [{ lead: "x", status: "work", unread: 2 }] })).unread, 2, "the last list holds the real number");
  const src = fs.readFileSync(path.join(__dirname, "../pwa/app.js"), "utf8"), body = (name) => { const i = src.indexOf(name); return src.slice(i, src.indexOf("\n}\n", i)); };
  const fn = body("function chanThreadSum");
  assert.ok(fn.includes("threadsKnown(") && fn.includes("thLast.get(") && !fn.includes("unreadLeader"), "the badge reads the cache, with no phone-side unread fallback");
  assert.match(src, /const chanSum = .*threadsSummary\(.*thLast\.get\(/, "the channel list button uses the same cache");
  assert.match(src, /chans\.map\(\(c\) => threadsBtn\(c\.id, `# \$\{c\.name\}`, chanSum\(D, c\)\)\)/);
  assert.match(body("function markSeen"), /thLastRead\(/, "reading a worker clears its unread in the cache");
  assert.match(body("function thLastRead"), /r\.unread = 0/);
  assert.match(src, /me\.onopen = \(\) => \{[^}]*thLastDrop\(d\.r\)/, "reconnect clears the cache");
  assert.match(body("function onPresence"), /thLastDrop\(d\.r\)/, "desk restart clears it");
  assert.match(src, /thLast\.delete\(thLastKey\(d\.r, id\)\)/, "a failed request clears it");
});
