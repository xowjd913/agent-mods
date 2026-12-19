// node --test herdr/test/inbox-coord-sub-threads.test.cjs
// #492 코디네이터가 직접 띄운 서브에이전트(워커 이슈에 안 붙는 것)는 채널의 스레드 하나가 된다: 훅이 남기는 기록(sub-<id>.jsonl), 행 파일이 지워져도
// 남는지, collect · msgThreads · threadList의 진행 중 / 해결됨, 데스크·폰 같은 목록. 모두 임시 폴더만 쓴다.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const S = require("../mods/inbox/subchat.cjs");
const I = require("../mods/inbox/inbox.cjs");
const HOOK = require("../mods/inbox/po-hook.cjs");
const SA = require("../mods/inbox/subagents.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "coord-sub-"));
const T0 = Date.UTC(2026, 11, 19, 9, 0), MIN = 60000;
const read = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const asCoordinator = (fn) => {
  I.setNames({ ...I.DEFAULT_NAMES, preset: "coordinator", hubRole: "coordinator", hubIdLabel: "coordinator", agentRole: "worker", agentName: "^dev-[a-z0-9_-]+$", strip: "^dev-" });
  try { return fn(); } finally { I.setNames(null); }
};

// A coordinator terminal t9 (channel "app") running Claude subagents through the real po-hook, with the meta file and transcript Claude writes.
function rig() {
  const d = tmp();
  const prof = path.join(tmp(), "profile.json");
  fs.writeFileSync(prof, JSON.stringify({ preset: "coordinator" }));
  const env = { HC_TERMINAL_ID: "t9", HERDR_INBOX_DIR: d, HERDR_INBOX_PROFILE: prof };
  const hub = () => ({ address: "t9", name: "coord-app", labels: { role: "coordinator", coordinator: "app" } });
  const tr = path.join(d, "sess.jsonl");
  fs.mkdirSync(path.join(d, "sess", "subagents"), { recursive: true });
  const agent = (id, desc, prompt) => {
    fs.writeFileSync(path.join(d, "sess", "subagents", `agent-${id}.meta.json`), JSON.stringify({ description: desc }));
    fs.writeFileSync(path.join(d, "sess", "subagents", `agent-${id}.jsonl`), JSON.stringify({ type: "user", message: { role: "user", content: prompt } }) + "\n");
  };
  const run = (ev, id, now, extra = {}) => {
    const prev = process.env.HERDR_INBOX_DIR;
    process.env.HERDR_INBOX_DIR = d;
    try { return HOOK.run(env, { hook_event_name: ev, agent_id: id, agent_type: "general-purpose", transcript_path: tr, ...extra }, I, hub, now); }
    finally { if (prev === undefined) delete process.env.HERDR_INBOX_DIR; else process.env.HERDR_INBOX_DIR = prev; I.setNames(null); }
  };
  return { d, env, agent, run };
}

test("#492 hook: a coordinator's subagent with no worker issue becomes sub-<id>.jsonl: running header, the coordinator's ask, 👀; its stop: done header, 🔧 and the answer", () => {
  const { d, agent, run } = rig();
  agent("a1", "리뷰: 최상위·프로젝트 문서 현행성", "Review the top-level docs for staleness.\nStart with 지적 없음 or 지적 <N>건.");
  run("SubagentStart", "a1", T0);
  const file = path.join(d, "sub-a1.jsonl");
  const start = read(file);
  assert.deepEqual([start[0].kind, start[0].state, start[0].po, start[0].terminal, start[0].ref], ["subt", "running", "app", "t9", "a1"]);
  assert.deepEqual(start.filter((l) => l.kind === "sub").map((l) => [l.from, l.to]), [["코디네이터", "리뷰어"]]);
  assert.deepEqual(I.parseLines(fs.readFileSync(file, "utf8")), [], "no report, card, wait or unread line");
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, "subagents", "t9", "a1.json"), "utf8")).worker.name, "sub-a1", "the stop is sent to the same thread");
  run("SubagentStop", "a1", T0 + 4 * MIN, { last_assistant_message: "지적 2건\n1. README 링크 깨짐\n2. 설치 절 낡음" });
  const subs = S.parseSubs(fs.readFileSync(file, "utf8"), "sub-a1");
  assert.deepEqual(subs.map((s) => [s.from, s.to]), [["코디네이터", "리뷰어"], ["리뷰어", "코디네이터"]]);
  assert.deepEqual([subs[0].title, subs[0].text.split("\n")[0]], ["최상위·프로젝트 문서 현행성", "Review the top-level docs for staleness."], "the Korean task name; the English prompt behind 지시문 보기");
  assert.deepEqual(subs[0].rx, [{ emoji: "🔧", by: "리뷰어" }], "👀 -> 🔧 (findings)");
  assert.equal(read(file).filter((l) => l.kind === "subt").pop().state, "done");
});

test("#492 hook: 지적 없음 -> 👍, a non-review role -> ✅; one mapped to a worker by #<issue> stays in that worker's thread only", () => {
  const { d, agent, run } = rig();
  agent("a2", "리뷰: 규칙 문서 일관성", "Check the rules.");
  run("SubagentStart", "a2", T0);
  run("SubagentStop", "a2", T0 + MIN, { last_assistant_message: "지적 없음\n- 확인: 목차, 링크" });
  assert.deepEqual(S.parseSubs(fs.readFileSync(path.join(d, "sub-a2.jsonl"), "utf8"), "sub-a2")[0].rx, [{ emoji: "👍", by: "리뷰어" }]);
  agent("a3", "조사: 훅 순서", "Find where the hooks run.");
  run("SubagentStart", "a3", T0);
  run("SubagentStop", "a3", T0 + MIN, { last_assistant_message: "po-hook.cjs run() 첫 줄" });
  assert.deepEqual(S.parseSubs(fs.readFileSync(path.join(d, "sub-a3.jsonl"), "utf8"), "sub-a3")[0].rx, [{ emoji: "✅", by: "조사" }]);
  fs.writeFileSync(path.join(d, "dev-474-x.jsonl"), JSON.stringify({ v: 1, ts: new Date(T0).toISOString(), leader: "dev-474-x", terminal: "t3", po: "app", kind: "start", title: "[dev-474-x] 시작", body: "", link: "" }) + "\n");
  agent("a4", "리뷰: #474 PR #480", "Review PR #480.");
  run("SubagentStart", "a4", T0);
  run("SubagentStop", "a4", T0 + MIN, { last_assistant_message: "지적 없음" });
  assert.ok(!fs.existsSync(path.join(d, "sub-a4.jsonl")), "no duplicate thread");
  assert.equal(S.parseSubs(fs.readFileSync(path.join(d, "dev-474-x.jsonl"), "utf8"), "dev-474-x").length, 1);
});

test("#492 review: a task name that came after the start (no worker then) moves the ask and answer to the worker it names at the stop; the own thread is gone", () => asCoordinator(() => {
  const { d, agent, run } = rig();
  fs.writeFileSync(path.join(d, "dev-474-x.jsonl"), JSON.stringify({ v: 1, ts: new Date(T0).toISOString(), leader: "dev-474-x", terminal: "t3", po: "app", kind: "start", title: "[dev-474-x] 시작", body: "", link: "" }) + "\n");
  fs.writeFileSync(path.join(d, "sess", "subagents", "agent-a7.jsonl"), JSON.stringify({ type: "user", message: { role: "user", content: "Review PR #480." } }) + "\n");
  run("SubagentStart", "a7", T0); // no meta file yet: no task name, no worker
  assert.ok(fs.existsSync(path.join(d, "sub-a7.jsonl")), "while it runs it is a thread of its own");
  agent("a7", "리뷰: #474 PR #480", "Review PR #480.");
  run("SubagentStop", "a7", T0 + MIN, { last_assistant_message: "지적 1건: 테스트 누락" });
  const subs = S.parseSubs(fs.readFileSync(path.join(d, "dev-474-x.jsonl"), "utf8"), "dev-474-x");
  assert.deepEqual(subs.map((x) => [x.from, x.to]), [["코디네이터", "리뷰어"], ["리뷰어", "코디네이터"]]);
  assert.deepEqual([subs[0].title, subs[0].rx], ["#474 PR #480", [{ emoji: "🔧", by: "리뷰어" }]]);
  assert.equal(S.threadOf(fs.readFileSync(path.join(d, "sub-a7.jsonl"), "utf8"), "sub-a7", T0 + 2 * MIN), null, "no duplicate thread");
  assert.deepEqual(I.collect(d).subThreads, []);
}));

test("#492 the thread outlives the subagent row (pruned 3 minutes after the stop): collect still reads it, titled, with its role and state", () => asCoordinator(() => {
  const { d, agent, run } = rig();
  agent("a5", "리뷰: 문서", "Review docs.");
  run("SubagentStart", "a5", T0);
  run("SubagentStop", "a5", T0 + MIN, { last_assistant_message: "지적 1건: 오타" });
  agent("a6", "", "Look at the failing build.\nThen report.");
  run("SubagentStart", "a6", T0 + 2 * MIN);
  fs.rmSync(path.join(d, "subagents"), { recursive: true, force: true });
  assert.deepEqual(SA.readAll(d, Date.now()), {});
  const data = I.collect(d);
  assert.equal(data.leaders.length, 0, "a subagent thread is never a leader (no worker list, @ pill or roster)");
  const by = Object.fromEntries(data.subThreads.map((s) => [s.leader, s.subt]));
  assert.deepEqual([by["sub-a5"].state, by["sub-a5"].title, by["sub-a5"].role, by["sub-a5"].hub], ["done", "문서", "리뷰어", "app"]);
  assert.equal(by["sub-a6"].title, "Look at the failing build.", "no task name: the prompt's first line");
  assert.equal(by["sub-a6"].state, Date.now() - (T0 + 2 * MIN) > S.SUBT_STALE_MS ? "stale" : "running");
  const t = S.threadOf(fs.readFileSync(path.join(d, "sub-a6.jsonl"), "utf8"), "sub-a6", T0 + 3 * MIN);
  assert.equal(t.subt.state, "running");
  assert.equal(S.threadOf(fs.readFileSync(path.join(d, "sub-a6.jsonl"), "utf8"), "sub-a6", T0 + 2 * MIN + S.SUBT_STALE_MS + 1).subt.state, "stale", "a lost stop does not run forever");
  const w = JSON.parse(I.wire(data));
  assert.equal(w.subThreads.length, 2);
  assert.ok(JSON.parse(I.wire(data, Date.now(), 2000)).subThreads.length < 2, "a cut wire keeps fewer of them");
}));

// Desk pipeline on collect(): timeline -> msgThreads -> threadList (the bridge's phoneThreads runs the same).
function deskList(d, now, live = {}) {
  const data = I.collect(d);
  const leaders = [...data.leaders, ...data.subThreads].map((s) => ({ s, owner: I.leaderOwner([], s.leader, s.terminal, s.po, s.channel) }));
  const raw = I.timeline("app", leaders, [], [], [], now);
  const roots = I.msgThreads(raw);
  return { raw, roots, list: I.threadList(roots, live, "", now) };
}

test("#492 thread list: three running reviewers are 진행 중 (even quiet, no idle), finished ones 해결됨; titled by task, named by role, no unread, no channel row", () => asCoordinator(() => {
  const { d, agent, run } = rig();
  const B = Date.now() - 40 * MIN; // collect() reads the state at the real time
  for (const [id, desc] of [["r1", "리뷰: 문서 현행성"], ["r2", "리뷰: 규칙 일관성"], ["r3", "리뷰: 링크"]]) { agent(id, desc, "Review."); run("SubagentStart", id, B); }
  const now = B + 40 * MIN;
  const { raw, roots, list } = deskList(d, now, { working: new Set(), alive: new Set() });
  assert.deepEqual(list.open.map((r) => r.lead).sort(), ["sub-r1", "sub-r2", "sub-r3"]);
  assert.deepEqual([list.idle.length, list.done.length], [0, 0]);
  const r1 = list.open.find((r) => r.lead === "sub-r1");
  assert.deepEqual([r1.status, r1.task, r1.sub, r1.unread, r1.summary], ["work", "문서 현행성", { role: "리뷰어", state: "running" }, 0, ""]);
  assert.equal(I.unreadCount(raw, 0), 0, "never unread");
  assert.deepEqual(I.rootRows(raw, roots).filter((e) => e.who === "thread"), [], "no thread row in the channel body: the thread list only");
  assert.deepEqual(I.threadsSummary(list), { open: 3, working: [], more: 0, unread: 0 }, "counted in progress; no worker avatar for them");
  assert.equal(roots.find((th) => th.lead === "sub-r1").task, "문서 현행성", "the thread view's title");
  run("SubagentStop", "r1", now, { last_assistant_message: "지적 없음" });
  run("SubagentStop", "r2", now, { last_assistant_message: "지적 1건\n1. 규칙 3이 규칙 7과 충돌" });
  const after = deskList(d, now + MIN, { working: new Set(), alive: new Set() }).list;
  assert.deepEqual(after.open.map((r) => r.lead), ["sub-r3"]);
  assert.deepEqual(after.done.map((r) => r.lead).sort(), ["sub-r1", "sub-r2"]);
  const r2 = after.done.find((r) => r.lead === "sub-r2");
  assert.deepEqual([r2.status, r2.summary], ["done", "지적 1건"]);
}));

test("#492 desk copies: main.js carries the same thread-model rules and a sub thread view (no composer, no terminal buttons)", () => {
  const main = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8"), cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
  const fn = (src, name) => { const at = src.search(new RegExp(`^(?:function ${name}\\(|const ${name} = )`, "m")); assert.ok(at >= 0, name); const end = src.indexOf("\n}", at); return src.slice(at, end); };
  for (const name of ["subtOf", "isSubThreadName", "msgStatus", "threadGroup", "threadList", "threadsSummary", "rootRows", "inboxRowsOf", "msgThreads"]) assert.equal(fn(main, name), fn(cjs, name), name);
  assert.match(main, /subThreadView\(t, sbt, \{ inb, side, trows, items \}\) \{/);
  assert.match(main, /\(this\.data\?\.leaders \?\? \[\]\)\.concat\(this\.data\?\.subThreads \?\? \[\]\)\.map\(\(s\) => \(\{ s, owner: leaderOwner/);
});

test("#492 archive: a quiet sub thread older than a week moves to the archive like a worker log", () => {
  const d = tmp();
  const f = path.join(d, "sub-old1.jsonl");
  fs.writeFileSync(f, JSON.stringify({ v: 1, ts: new Date(T0).toISOString(), leader: "sub-old1", po: "app", kind: "subt", ref: "old1", state: "done" }) + "\n");
  fs.utimesSync(f, T0 / 1000, T0 / 1000);
  const r = I.archiveLeaders(d, { now: T0 + 8 * 86400e3 });
  assert.deepEqual(r.moved, ["sub-old1"]);
});

test("#492 PR review: collect reads only the newest SUB_THREADS_MAX sub thread files (file time); they are archived after SUB_ARCHIVE_DAYS, worker logs after a week", () => {
  const d = tmp();
  const n = I.SUB_THREADS_MAX + 5, base = Date.now() - 10 * MIN;
  for (let i = 0; i < n; i++) {
    const f = path.join(d, `sub-s${i}.jsonl`);
    fs.writeFileSync(f, JSON.stringify({ v: 1, ts: new Date(base).toISOString(), leader: `sub-s${i}`, po: "app", kind: "subt", ref: `s${i}`, state: "done" }) + "\n");
    fs.utimesSync(f, (base + i * 1000) / 1000, (base + i * 1000) / 1000);
  }
  const names = I.newestSubs(d, fs.readdirSync(d).filter((x) => x.endsWith(".jsonl")).concat(["dev-1-a.jsonl"]));
  assert.equal(names.length, I.SUB_THREADS_MAX + 1, "worker logs are all kept");
  assert.ok(!names.includes("sub-s0.jsonl") && names.includes(`sub-s${n - 1}.jsonl`), "the oldest files are not read");
  const e = tmp(), old = Date.UTC(2026, 11, 1);
  const put = (name, kind) => { const f = path.join(e, `${name}.jsonl`); fs.writeFileSync(f, JSON.stringify({ v: 1, ts: new Date(old).toISOString(), leader: name, po: "app", kind, ref: "x", state: "done", title: "", body: "" }) + "\n"); fs.utimesSync(f, old / 1000, old / 1000); };
  put("sub-q1", "subt"); put("dev-9-a", "done");
  assert.deepEqual(I.archiveLeaders(e, { now: old + 3 * 86400e3 }).moved, ["sub-q1"], "3 days: the sub thread goes, the worker log stays");
});
