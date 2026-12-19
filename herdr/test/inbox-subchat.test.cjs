// node --test herdr/test/inbox-subchat.test.cjs
// 워커 스레드의 서브에이전트 대화(subchat.cjs): 훅이 워커 기록에 쓰는 줄, 읽어 오는 모양, 스레드·안 읽음 규칙. 모두 임시 폴더만 쓴다.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const S = require("../mods/inbox/subchat.cjs");
const I = require("../mods/inbox/inbox.cjs");
const HOOK = require("../mods/inbox/po-hook.cjs");
const AH = require("../mods/inbox/agent-hook.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "subchat-"));
const W = { name: "dev-7-login", terminal: "t3" };
const T0 = Date.UTC(2026, 0, 1, 9, 0);
const read = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("roleName: the role comes from the task name, else the agent type", () => {
  assert.equal(S.roleName("general-purpose", "PR 리뷰"), "리뷰어");
  assert.equal(S.roleName("general-purpose", "로그인 버그 수정"), "구현");
  assert.equal(S.roleName("Explore", ""), "조사");
  assert.equal(S.roleName("code-reviewer", ""), "리뷰어");
  assert.equal(S.roleName("my-agent", "뭔가"), "my-agent");
  assert.equal(S.roleName("", ""), "서브에이전트");
});

test("isAck: a bare done / no-problem answer is a reaction, anything longer is a bubble", () => {
  for (const s of ["완료", "문제 없음", "이상 없습니다.", "LGTM", "No issues found."]) assert.ok(S.isAck(s), s);
  for (const s of ["완료. 2건 고쳤습니다", "문제 2건: a, b", ""]) assert.ok(!S.isAck(s), s);
});

test("linesFor: start = the worker's ask + 👀 by the subagent; stop = 👀 cleared, ✅ (a reviewer: 🔧 / 👍) and the answer bubble", () => {
  const rec = { type: "general-purpose", desc: "PR 리뷰" };
  const start = S.linesFor({ hook_event_name: "SubagentStart", agent_id: "a1" }, W, rec, { now: T0, prompt: "변경을 리뷰해 줘" });
  assert.deepEqual(start.map((l) => [l.kind, l.from ?? l.by, l.to ?? l.emoji, l.op ?? ""]), [["sub", "dev-7-login", "리뷰어", ""], ["subrx", "리뷰어", "👀", "add"]]);
  assert.deepEqual([start[0].desc, start[0].text], ["PR 리뷰", "변경을 리뷰해 줘"], "#482: the task name apart from the prompt");
  assert.equal(start[0].ts, new Date(T0).toISOString(), "millisecond time: two subagents of one second stay two bubbles");
  const stop = S.linesFor({ hook_event_name: "SubagentStop", agent_id: "a1", last_assistant_message: "지적 1건: null 검사 빠짐" }, W, rec, { now: T0 + 5000 });
  assert.deepEqual(stop.map((l) => [l.kind, l.emoji ?? l.from ?? l.desc, l.op ?? l.to, l.on ?? l.by ?? ""]), [["subfill", "PR 리뷰", "리뷰어", ""], ["subrx", "👀", "clear", "ask"], ["subrx", "👀", "clear", "ask"], ["subrx", "🔧", "add", "ask"], ["sub", "리뷰어", "dev-7-login", ""], ["subrx", "👀", "add", "reply"]],
    "#482: a reviewer with findings reacts 🔧 and the worker starts reading the answer (👀 by the worker)");
  assert.deepEqual([stop[1].by, stop[2].by, stop[5].by], ["general-purpose", "리뷰어", "dev-7-login"], "#482: a 👀 the start left under the bare type is cleared too");
  const other = S.linesFor({ hook_event_name: "SubagentStop", agent_id: "a1", last_assistant_message: "파일 3개" }, W, { type: "Explore", desc: "" }, { now: T0 });
  assert.deepEqual(other.map((l) => l.emoji ?? l.from), ["👀", "✅", "조사"], "other roles keep ✅ and no worker reaction");
  const ack = S.linesFor({ hook_event_name: "SubagentStop", agent_id: "a1", last_assistant_message: "문제 없음" }, W, rec, { now: T0 + 5000 });
  assert.deepEqual(ack.filter((l) => l.kind === "subrx").map((l) => l.emoji), ["👀", "👀", "👍"], "a 'no problem' answer is a 👍 on the ask, no bubble");
  const none = S.linesFor({ hook_event_name: "SubagentStop", agent_id: "a1", last_assistant_message: "" }, W, rec, { now: T0 + 5000 });
  assert.deepEqual(none.filter((l) => l.kind === "subrx").map((l) => l.emoji), ["👀", "👀", "⚠️"]);
  assert.deepEqual(S.linesFor({ hook_event_name: "SubagentStart", agent_id: "../x" }, W, rec), []);
  assert.deepEqual(S.linesFor({ hook_event_name: "Stop", agent_id: "a1" }, W, rec), []);
});

test("record + parseSubs: the ask gets its late prompt (subfill) and its reactions in order; the answer follows", () => {
  const d = tmp();
  const tr = path.join(d, "sess.jsonl");
  const rec = { type: "general-purpose", desc: "PR 리뷰" };
  let fill = null;
  S.record(d, { hook_event_name: "SubagentStart", agent_id: "a1", transcript_path: tr }, W, rec, { now: T0, spawnFill: (...a) => { fill = a; } });
  assert.ok(fill, "no prompt yet: the filler is started");
  assert.equal(fill[1], path.join(d, "sess", "subagents", "agent-a1.jsonl"));
  fs.mkdirSync(path.dirname(fill[1]), { recursive: true });
  fs.writeFileSync(fill[1], JSON.stringify({ type: "user", message: { role: "user", content: "feature/7 브랜치 diff를 리뷰" } }) + "\n");
  assert.equal(S.fillOnce(fill[0], fill[1], fill[2], T0 + 300), true);
  S.record(d, { hook_event_name: "SubagentStop", agent_id: "a1", last_assistant_message: "지적 1건: null 검사" }, W, rec, { now: T0 + 9000 });
  const file = path.join(d, "dev-7-login.jsonl");
  const subs = S.parseSubs(fs.readFileSync(file, "utf8"), "dev-7-login");
  assert.equal(subs.length, 2);
  assert.equal(subs[0].ask, true);
  assert.deepEqual([subs[0].title, subs[0].text], ["PR 리뷰", "feature/7 브랜치 diff를 리뷰"]);
  assert.deepEqual(subs[0].rx, [{ emoji: "🔧", by: "리뷰어" }], "👀 was cleared when it finished");
  assert.deepEqual([subs[1].from, subs[1].to, subs[1].ask, subs[1].text], ["리뷰어", "dev-7-login", false, "지적 1건: null 검사"]);
  assert.deepEqual(subs[1].rx, [{ emoji: "👀", by: "dev-7-login" }], "#482: the reply carries the worker's own reaction");
  assert.equal((fs.statSync(file).mode & 0o777).toString(8), "600");
  assert.deepEqual(I.parseLines(fs.readFileSync(file, "utf8")), [], "no report, card or wait comes from these lines");
});

test("po-hook: a worker's subagent writes to the worker's record; a hub or plain terminal does not", () => {
  const d = tmp();
  const prof = path.join(tmp(), "profile.json");
  fs.writeFileSync(prof, JSON.stringify({ preset: "coordinator" }));
  const env = { HC_TERMINAL_ID: "t3", HERDR_INBOX_DIR: d, HERDR_INBOX_PROFILE: prof };
  const prev = process.env.HERDR_INBOX_DIR;
  process.env.HERDR_INBOX_DIR = d;
  try {
    const worker = () => ({ address: "t3", name: "dev-7-login", parent: "t9", labels: { role: "worker" } });
    HOOK.run(env, { hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "Explore" }, I, worker, T0);
    HOOK.run(env, { hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "Explore", last_assistant_message: "파일 3개 찾음" }, I, worker, T0 + 1000);
    const lines = read(path.join(d, "dev-7-login.jsonl"));
    assert.deepEqual(lines.filter((l) => l.kind === "sub").map((l) => [l.from, l.to]), [["dev-7-login", "조사"], ["조사", "dev-7-login"]]);
    assert.ok(fs.existsSync(path.join(d, "subagents", "t3", "a1.json")), "the subagent row is still recorded");
    const hub = () => ({ address: "t3", name: "", labels: { role: "coordinator", coordinator: "app" } });
    HOOK.run(env, { hook_event_name: "SubagentStart", agent_id: "a2", agent_type: "Explore" }, I, hub, T0 + 2000);
    assert.deepEqual(fs.readdirSync(d).filter((n) => n.endsWith(".jsonl")).sort(), ["dev-7-login.jsonl", "sub-a2.jsonl"], "#492 a hub's own subagent gets a thread of its own");
    assert.equal(HOOK.subChat(env, "t3", { hook_event_name: "SubagentStart", agent_id: "a3" }, { type: "x" }, I, () => null, T0), null, "an unknown terminal writes nothing");
  } finally { if (prev === undefined) delete process.env.HERDR_INBOX_DIR; else process.env.HERDR_INBOX_DIR = prev; I.setNames(null); }
});

test("agent-hook: a Codex SubagentStop hands its last answer on", () => {
  const p = AH.toPayload("codex", { hook_event_name: "SubagentStop", agent_id: "c1", agent_type: "worker", last_assistant_message: "끝" });
  assert.equal(p.hook_event_name, "SubagentStop");
  assert.equal(p.last_assistant_message, "끝");
  assert.equal(p.agent_kind, "codex");
  assert.equal(S.subTranscript(p), "", "no Claude transcript is looked for");
});

test("timeline / msgThreads: subagent bubbles sit in the worker's thread, never unread, never a reply or the thread's head", () => {
  const d = tmp();
  const L = "dev-7-login";
  fs.writeFileSync(path.join(d, `${L}.jsonl`), JSON.stringify({ v: 1, ts: new Date(T0).toISOString(), leader: L, terminal: "t3", kind: "start", title: `[${L}] 시작`, body: "로그인", link: "" }) + "\n");
  const rec = { type: "general-purpose", desc: "PR 리뷰" };
  S.record(d, { hook_event_name: "SubagentStart", agent_id: "a1" }, { name: L, terminal: "t3" }, rec, { now: T0 + 1000, spawnFill: null });
  S.record(d, { hook_event_name: "SubagentStop", agent_id: "a1", last_assistant_message: "지적 없음이 아니라 1건" }, { name: L, terminal: "t3" }, rec, { now: T0 + 2000 });
  const text = fs.readFileSync(path.join(d, `${L}.jsonl`), "utf8");
  const s = I.summarize(L, text);
  s.subs = S.parseSubs(text, L);
  assert.equal(s.items.length, 1, "only the start line is a report item");
  const tl = I.timeline("app", [{ s, owner: "app" }], [], [], [], T0 + 3000);
  const subs = tl.filter((e) => e.sub);
  assert.equal(subs.length, 2);
  assert.deepEqual(subs.map((e) => [e.who, e.it.kind, e.it.from]), [[`l:${L}`, "sub", L], [`l:${L}`, "sub", "리뷰어"]]);
  assert.equal(I.unreadCount(tl, 0), 1, "only the start line counts");
  const ths = I.msgThreads(tl);
  const th = ths.find((x) => x.key === `lead:${L}`);
  assert.ok(th);
  assert.equal(th.items.length, 3);
  assert.equal(th.unread, 1);
  assert.equal(th.head?.it?.kind, "start");
  const w = JSON.parse(I.wire({ leaders: [s] }, T0 + 3000));
  assert.equal(w.leaders[0].subs.length, 2, "the wire keeps the newest bubbles with the items");
});

test("main.js draws a sub entry with its own row (named bubble + reaction chips), and the chat / threads blocks carry the sub rules", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(src, /if \(e\.it\?\.kind === "sub"\) return this\.subRow\(t, e, top, id\);/);
  assert.match(src, /subRow\(t, e, top, id\) \{/);
  assert.match(src, /!e\.hc && !e\.sub && e\.it\?\.kind !== "auto"/);
});

// #474: the coordinator's (hub's) subagents named after a worker's issue go to that worker's thread.
const startLine = (name, { po = "app", terminal = "t3", title = `[${name}] 시작`, link = "" } = {}) =>
  JSON.stringify({ v: 1, ts: new Date(T0).toISOString(), leader: name, terminal, po, kind: "start", title, body: "", link }) + "\n";
const writeRec = (d, name, o = {}, mtime = T0) => {
  const f = path.join(d, `${name}.jsonl`);
  fs.writeFileSync(f, startLine(name, o) + (o.more ?? ""));
  fs.utimesSync(f, mtime / 1000, mtime / 1000);
  return f;
};
const isDev = (n) => /^dev-[a-z0-9_-]+$/.test(n);

test("issueRef: the first #<digits> that is not a PR number is the issue; PR #<n> is kept apart", () => {
  assert.deepEqual(S.issueRef("리뷰: #466 PR #467 플랫 스레드"), { issue: "466", pr: "467" });
  assert.deepEqual(S.issueRef("리뷰: PR #467 for #466"), { issue: "466", pr: "467" });
  assert.deepEqual(S.issueRef("리뷰: PR #467"), { issue: "", pr: "467" });
  assert.deepEqual(S.issueRef("PR 리뷰"), { issue: "", pr: "" });
  assert.deepEqual(S.issueRef(""), { issue: "", pr: "" });
});

test("findWorker: by name (with -rN), by session label, live first, else newest; other hubs and no match give null", () => {
  const d = tmp();
  writeRec(d, "dev-474-coord-sub", { terminal: "t5" }, T0);
  writeRec(d, "dev-474-coord-sub-r2", { terminal: "t6" }, T0 + 1000);
  writeRec(d, "dev-4740-other", {}, T0 + 5000);
  writeRec(d, "dev-474-elsewhere", { po: "other-hub" }, T0 + 9000);
  writeRec(d, "dev-12-labelled", { terminal: "t7", title: "개발 · #475 라벨로만" }, T0);
  writeRec(d, "dev-13-pr", { more: JSON.stringify({ v: 1, ts: new Date(T0).toISOString(), leader: "dev-13-pr", kind: "done", title: "[dev-13-pr] 완료", body: "", link: "https://github.com/o/r/pull/88" }) + "\n" }, T0);
  fs.writeFileSync(path.join(d, "notes.jsonl"), startLine("notes"));
  const o = (live = () => null) => ({ isAgent: isDev, live });
  assert.deepEqual(S.findWorker(d, "app", "리뷰: #474 PR #480", o()), { name: "dev-474-coord-sub-r2", terminal: "t6" }, "none live: the newest record");
  assert.deepEqual(S.findWorker(d, "app", "리뷰: #474 PR #480", o(() => new Set(["dev-474-coord-sub"]))), { name: "dev-474-coord-sub", terminal: "t5" }, "a live one first");
  assert.deepEqual(S.findWorker(d, "app", "리뷰: #475", o()), { name: "dev-12-labelled", terminal: "t7" }, "the session label names the issue");
  assert.deepEqual(S.findWorker(d, "app", "리뷰: PR #88", o()), { name: "dev-13-pr", terminal: "t3" }, "no issue: the PR link of a record");
  assert.equal(S.findWorker(d, "app", "리뷰: #999", o()), null);
  assert.equal(S.findWorker(d, "app", "PR 리뷰", o()), null);
  assert.equal(S.findWorker(d, "", "리뷰: #474", o()), null);
  assert.deepEqual(S.findWorker(d, "other-hub", "리뷰: #474", o()), { name: "dev-474-elsewhere", terminal: "t3" }, "only the hub's own workers");
  let asked = 0;
  S.findWorker(d, "app", "리뷰: #475", o(() => { asked++; return null; }));
  assert.equal(asked, 0, "one match: no hc call");
  fs.appendFileSync(path.join(d, "dev-474-coord-sub.jsonl"), JSON.stringify({ v: 1, ts: new Date(T0).toISOString(), kind: "sub", leader: "dev-474-coord-sub", ref: "r1", from: "dev-474-coord-sub", to: "리뷰어", text: "x" }) + "\n");
  fs.utimesSync(path.join(d, "dev-474-coord-sub.jsonl"), T0 / 1000, T0 / 1000);
  assert.equal(S.findWorker(d, "app", "리뷰: #474", { ...o(), ref: "r1" }).name, "dev-474-coord-sub", "at stop the record holding the start wins");
  assert.equal(S.findWorker(path.join(d, "missing"), "app", "리뷰: #474", o()), null);
});

test("po-hook: a coordinator's '리뷰: #<issue>' subagent writes its ask, answer and reactions to that worker's thread", () => {
  const d = tmp();
  const prof = path.join(tmp(), "profile.json");
  fs.writeFileSync(prof, JSON.stringify({ preset: "coordinator" }));
  const env = { HC_TERMINAL_ID: "t9", HERDR_INBOX_DIR: d, HERDR_INBOX_PROFILE: prof };
  const prev = process.env.HERDR_INBOX_DIR;
  process.env.HERDR_INBOX_DIR = d;
  try {
    const L = "dev-474-coord-sub";
    writeRec(d, L, { terminal: "t3" });
    const hub = () => ({ address: "t9", name: "coord-app", labels: { role: "coordinator", coordinator: "app" } });
    const meta = (id, desc) => {
      const tr = path.join(d, "sess.jsonl");
      fs.mkdirSync(path.join(d, "sess", "subagents"), { recursive: true });
      fs.writeFileSync(path.join(d, "sess", "subagents", `agent-${id}.meta.json`), JSON.stringify({ description: desc }));
      fs.writeFileSync(path.join(d, "sess", "subagents", `agent-${id}.jsonl`), JSON.stringify({ type: "user", message: { role: "user", content: "PR #480 diff를 리뷰" } }) + "\n");
      return tr;
    };
    const tr = meta("a1", "리뷰: #474 PR #480 말풍선");
    HOOK.run(env, { hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "general-purpose", transcript_path: tr }, I, hub, T0);
    HOOK.run(env, { hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "general-purpose", transcript_path: tr, last_assistant_message: "문제 없음" }, I, hub, T0 + 1000);
    const text = fs.readFileSync(path.join(d, `${L}.jsonl`), "utf8");
    const subs = S.parseSubs(text, L);
    assert.equal(subs.length, 1, "a 'no problem' answer is a reaction, not a bubble");
    assert.equal(subs[0].from, "코디네이터", "#482: the coordinator's subagent is asked by the coordinator");
    assert.equal(subs[0].to, "리뷰어");
    assert.deepEqual([subs[0].title, subs[0].text], ["#474 PR #480 말풍선", "PR #480 diff를 리뷰"], "#482: the role prefix goes to the addressee");
    assert.deepEqual(subs[0].rx, [{ emoji: "👍", by: "리뷰어" }]);
    const tr2 = meta("a2", "리뷰: #474 2라운드");
    HOOK.run(env, { hook_event_name: "SubagentStart", agent_id: "a2", agent_type: "general-purpose", transcript_path: tr2 }, I, hub, T0 + 2000);
    HOOK.run(env, { hook_event_name: "SubagentStop", agent_id: "a2", agent_type: "general-purpose", transcript_path: tr2, last_assistant_message: "지적 1건: 테스트 누락" }, I, hub, T0 + 3000);
    const all = S.parseSubs(fs.readFileSync(path.join(d, `${L}.jsonl`), "utf8"), L);
    assert.deepEqual(all.map((s) => [s.from, s.to]), [["코디네이터", "리뷰어"], ["코디네이터", "리뷰어"], ["리뷰어", "코디네이터"]]);
    assert.deepEqual(all[1].rx, [{ emoji: "🔧", by: "리뷰어" }]);
    assert.deepEqual(all[2].rx, [], "the worker reacts once the coordinator passes the findings on, not now");
    assert.ok(fs.existsSync(path.join(d, "subagents", "t9", "a1.json")), "the coordinator's subagent row is still recorded");
    const tr3 = meta("a3", "리뷰: #999");
    HOOK.run(env, { hook_event_name: "SubagentStart", agent_id: "a3", agent_type: "general-purpose", transcript_path: tr3 }, I, hub, T0 + 4000);
    assert.deepEqual(fs.readdirSync(d).filter((n) => n.endsWith(".jsonl")).sort(), [`${L}.jsonl`, "sub-a3.jsonl"], "#492 no worker for the issue: its own thread, the worker's untouched");
  } finally { if (prev === undefined) delete process.env.HERDR_INBOX_DIR; else process.env.HERDR_INBOX_DIR = prev; I.setNames(null); }
});

test("review #476: name match only right after the prefix; a PR number list is not an issue; a long start line still matches", () => {
  const d = tmp();
  writeRec(d, "dev-12-fix-474", {}, T0 + 9000);
  writeRec(d, "dev-474-real", { terminal: "t4" }, T0);
  const o = { isAgent: isDev, live: () => null };
  assert.equal(S.findWorker(d, "app", "리뷰: #474", o).name, "dev-474-real", "a number inside the name is not the issue");
  assert.deepEqual(S.issueRef("리뷰: PR #480, #481"), { issue: "", pr: "480" });
  assert.deepEqual(S.issueRef("리뷰: PR #480/#481 및 #482"), { issue: "", pr: "480" });
  assert.deepEqual(S.issueRef("리뷰: PR #480, #481 for #474"), { issue: "474", pr: "480" });
  assert.deepEqual(S.issueRef("리뷰 PRs #5 #6 · #7"), { issue: "7", pr: "5" });
  writeRec(d, "dev-31-long", { title: `#475 ${"가".repeat(3000)}` }, T0);
  assert.ok(fs.statSync(path.join(d, "dev-31-long.jsonl")).size > 8192);
  assert.equal(S.findWorker(d, "app", "리뷰: #475", o).name, "dev-31-long", "a start line past 4 KB is read whole");
  writeRec(d, "dev-474-real-r2", { terminal: "t8" }, T0 + 1000);
  assert.equal(S.findWorker(d, "app", "리뷰: #474", { isAgent: isDev, live: () => { throw new Error("hc"); } }).name, "dev-474-real-r2", "hc ls failing: the newest");
  assert.equal(S.findWorker(d, "app", "리뷰: #474", { isAgent: isDev, live: () => null }).name, "dev-474-real-r2");
});

test("review #476: the stop goes to the worker the start went to (kept in the subagent row), even when another record is newer", () => {
  const d = tmp();
  const prof = path.join(tmp(), "profile.json");
  fs.writeFileSync(prof, JSON.stringify({ preset: "coordinator" }));
  const env = { HC_TERMINAL_ID: "t9", HERDR_INBOX_DIR: d, HERDR_INBOX_PROFILE: prof };
  const prev = process.env.HERDR_INBOX_DIR;
  process.env.HERDR_INBOX_DIR = d;
  try {
    writeRec(d, "dev-474-a", { terminal: "t3" }, T0);
    const hub = () => ({ address: "t9", name: "coord-app", labels: { role: "coordinator", coordinator: "app" } });
    fs.mkdirSync(path.join(d, "sess", "subagents"), { recursive: true });
    fs.writeFileSync(path.join(d, "sess", "subagents", "agent-a1.meta.json"), JSON.stringify({ description: "리뷰: #474" }));
    const tr = path.join(d, "sess.jsonl");
    HOOK.run(env, { hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "general-purpose", transcript_path: tr }, I, hub, T0);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, "subagents", "t9", "a1.json"), "utf8")).worker, { name: "dev-474-a", terminal: "t3" });
    writeRec(d, "dev-474-a-r2", { terminal: "t5" }, Date.now() + 60000);
    HOOK.run(env, { hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "general-purpose", transcript_path: tr, last_assistant_message: "지적 1건" }, I, hub, T0 + 1000);
    assert.equal(S.parseSubs(fs.readFileSync(path.join(d, "dev-474-a.jsonl"), "utf8"), "dev-474-a").length, 2, "ask and answer in the same thread");
    assert.equal(fs.readFileSync(path.join(d, "dev-474-a-r2.jsonl"), "utf8").split("\n").filter(Boolean).length, 1, "nothing in the newer record");
    assert.ok(!("worker" in require("../mods/inbox/subagents.cjs").readAll(d, T0 + 2000).t9[0]), "the row reader keeps its shape");
  } finally { if (prev === undefined) delete process.env.HERDR_INBOX_DIR; else process.env.HERDR_INBOX_DIR = prev; I.setNames(null); }
});
