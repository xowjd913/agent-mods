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

test("linesFor: start = the worker's ask + 👀 by the subagent; stop = 👀 cleared, ✅ and the answer bubble", () => {
  const rec = { type: "general-purpose", desc: "PR 리뷰" };
  const start = S.linesFor({ hook_event_name: "SubagentStart", agent_id: "a1" }, W, rec, { now: T0, prompt: "변경을 리뷰해 줘" });
  assert.deepEqual(start.map((l) => [l.kind, l.from ?? l.by, l.to ?? l.emoji, l.op ?? ""]), [["sub", "dev-7-login", "리뷰어", ""], ["subrx", "리뷰어", "👀", "add"]]);
  assert.equal(start[0].text, "**PR 리뷰**\n변경을 리뷰해 줘");
  assert.equal(start[0].ts, new Date(T0).toISOString(), "millisecond time: two subagents of one second stay two bubbles");
  const stop = S.linesFor({ hook_event_name: "SubagentStop", agent_id: "a1", last_assistant_message: "지적 1건: null 검사 빠짐" }, W, rec, { now: T0 + 5000 });
  assert.deepEqual(stop.map((l) => [l.kind, l.emoji ?? l.from, l.op ?? l.to]), [["subrx", "👀", "clear"], ["subrx", "✅", "add"], ["sub", "리뷰어", "dev-7-login"]]);
  const ack = S.linesFor({ hook_event_name: "SubagentStop", agent_id: "a1", last_assistant_message: "문제 없음" }, W, rec, { now: T0 + 5000 });
  assert.deepEqual(ack.map((l) => l.emoji), ["👀", "👍"], "a 'no problem' answer is a 👍 on the ask, no bubble");
  const none = S.linesFor({ hook_event_name: "SubagentStop", agent_id: "a1", last_assistant_message: "" }, W, rec, { now: T0 + 5000 });
  assert.deepEqual(none.map((l) => l.emoji), ["👀", "⚠️"]);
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
  assert.equal(subs[0].text, "**PR 리뷰**\nfeature/7 브랜치 diff를 리뷰");
  assert.deepEqual(subs[0].rx, [{ emoji: "✅", by: "리뷰어" }], "👀 was cleared when it finished");
  assert.deepEqual([subs[1].from, subs[1].to, subs[1].ask, subs[1].text], ["리뷰어", "dev-7-login", false, "지적 1건: null 검사"]);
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
    assert.equal(fs.readdirSync(d).filter((n) => n.endsWith(".jsonl")).length, 1);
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
