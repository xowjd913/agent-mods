// node --test herdr/test/inbox-teamchat.test.cjs
// #482 워커 스레드를 팀 대화처럼: 진행 줄(note), 코디네이터 말풍선(hc), 반응 규칙(👀·✅·👍·🔧·🎉), 병합 감지, 한 이슈 전체 흐름. 모두 임시 폴더만 쓴다.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const S = require("../mods/inbox/subchat.cjs");
const I = require("../mods/inbox/inbox.cjs");
const HOOK = require("../mods/inbox/po-hook.cjs");
const W = require("../tools/inbox-write.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "teamchat-"));
const T0 = Date.UTC(2026, 0, 1, 9, 0);
const NAME = "dev-7-login";
const HUB = { address: "t9", name: "coord-app", labels: { role: "coordinator", coordinator: "app" } };
const WORKER = { address: "t3", name: NAME, parent: "t9", labels: { role: "worker", session: "개발 · #7 로그인" } };
const terms = { t9: HUB, t3: WORKER };
const get = (id) => terms[id] ?? null;
const lines = (d, n = NAME) => fs.readFileSync(path.join(d, `${n}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));

// A coordinator-preset inbox dir; `fn(d, env(terminal))` runs with HERDR_INBOX_DIR pointing at it.
function withInbox(fn) {
  const d = tmp();
  const prof = path.join(tmp(), "profile.json");
  fs.writeFileSync(prof, JSON.stringify({ preset: "coordinator" }));
  const env = (id) => ({ HC_TERMINAL_ID: id, HERDR_INBOX_DIR: d, HERDR_INBOX_PROFILE: prof });
  const prev = process.env.HERDR_INBOX_DIR;
  process.env.HERDR_INBOX_DIR = d;
  try { return fn(d, env); } finally { if (prev === undefined) delete process.env.HERDR_INBOX_DIR; else process.env.HERDR_INBOX_DIR = prev; I.setNames(null); }
}
const prompt = (text) => ({ hook_event_name: "UserPromptSubmit", prompt: text, session_id: "s1" });
const fromHub = (text) => `<hc from="t9 coord-app">\n${text}\n</hc>`;
const fromWorker = (text) => `<hc from="t3 ${NAME}">\n${text}\n</hc>`;
// A subagent's description is read from its meta file next to the subagent transcript (subagents.cjs).
function subMeta(d, id, desc) {
  fs.mkdirSync(path.join(d, "sess", "subagents"), { recursive: true });
  fs.writeFileSync(path.join(d, "sess", "subagents", `agent-${id}.meta.json`), JSON.stringify({ description: desc }));
  fs.writeFileSync(path.join(d, "sess", "subagents", `agent-${id}.jsonl`), JSON.stringify({ type: "user", message: { role: "user", content: "PR diff를 리뷰" } }) + "\n");
  return path.join(d, "sess.jsonl");
}

test("hasFindings: the first-line rule wins, then the fallback phrases", () => {
  for (const s of ["지적 없음", "**지적 없음**\n좋습니다", "지적 0건", "문제 없음", "No findings. LGTM", "LGTM", "완료"]) assert.equal(S.hasFindings(s), false, s);
  for (const s of ["지적 2건\n1. a\n2. b", "1. **a.cjs:3** null 검사 빠짐", "blocking: 테스트 누락"]) assert.equal(S.hasFindings(s), true, s);
  assert.equal(S.hasFindings(""), false);
});

test("inbox-write note: a quiet sub line of type note in the worker's own file; react: newest report by default", () => withInbox((d, env) => {
  const lookup = (id) => get(id);
  const r = W.run(["note", "--text", "원인 확인: 토큰 만료를 안 봄"], env("t3"), lookup);
  assert.equal(r.code, 0, r.err);
  const [n] = lines(d);
  assert.deepEqual([n.kind, n.type, n.from, n.to, n.po, n.text], ["sub", "note", NAME, "", "app", "원인 확인: 토큰 만료를 안 봄"]);
  assert.match(n.ref, /^n\d+/);
  assert.deepEqual(I.parseLines(fs.readFileSync(path.join(d, `${NAME}.jsonl`), "utf8")), [], "never a report, card or wait");
  assert.equal(W.run(["note", "--text", " "], env("t3"), lookup).code, 2);
  assert.equal(W.run(["note", "--text", "가".repeat(S.NOTE_MAX + 1)], env("t3"), lookup).code, 2);
  assert.equal(W.run(["react", "--to", NAME, "--emoji", "🎉"], env("t9"), lookup).code, 2, "no report yet");
  fs.appendFileSync(path.join(d, `${NAME}.jsonl`), JSON.stringify({ v: 1, ts: "2026-01-01T09:05:00Z", leader: NAME, kind: "done", title: "[x] 완료", body: "", link: "" }) + "\n");
  assert.equal(W.run(["react", "--to", NAME, "--emoji", "🎉"], env("t9"), lookup).code, 0);
  assert.deepEqual(S.reportRx(fs.readFileSync(path.join(d, `${NAME}.jsonl`), "utf8")), { [String(Date.parse("2026-01-01T09:05:00Z"))]: [{ emoji: "🎉", by: "코디네이터" }] });
  assert.equal(W.run(["react", "--to", NAME, "--emoji", "🙂"], env("t9"), lookup).code, 2);
  assert.equal(W.run(["react", "--to", NAME, "--emoji", "👀", "--on", "ask"], env("t9"), lookup).code, 2, "ask / reply need a --ref");
  assert.equal(W.run(["react", "--to", "not-a-worker", "--emoji", "👀"], env("t9"), lookup).code, 1);
}));

test("po-hook: the coordinator's later message is a coordinator bubble with the worker's 👀; the task itself stays the start line", () => withInbox((d, env) => {
  HOOK.run(env("t3"), prompt(fromHub("# Worker task\n요약: 로그인 고침")), I, get, T0);
  assert.deepEqual(lines(d).map((l) => l.kind), ["start"]);
  HOOK.run(env("t3"), prompt(fromHub("리뷰 결과: 지적 1건")), I, get, T0 + 1000);
  const subs = S.parseSubs(fs.readFileSync(path.join(d, `${NAME}.jsonl`), "utf8"), NAME);
  assert.deepEqual(subs.map((s) => [s.from, s.to, s.type, s.text, s.ask]), [["코디네이터", NAME, "hc", "리뷰 결과: 지적 1건", false]]);
  assert.deepEqual(subs[0].rx, [{ emoji: "👀", by: NAME }]);
  HOOK.run(env("t3"), prompt("내가 직접 친 말"), I, get, T0 + 2000);
  HOOK.run(env("t3"), prompt('<hc from="t5 dev-8-other">\n안녕\n</hc>'), I, get, T0 + 3000);
  assert.equal(lines(d).length, 3, "a typed line or another worker's send adds nothing");
  terms.t8 = { ...HUB, address: "t8" };
  try {
    HOOK.run(env("t3"), prompt('<hc from="t8 coord-app">\n새 코디네이터 주소입니다\n</hc>'), I, get, T0 + 4000);
  } finally { delete terms.t8; }
  assert.equal(S.parseSubs(fs.readFileSync(path.join(d, `${NAME}.jsonl`), "utf8"), NAME).length, 2, "a resumed coordinator of the same hub id is the coordinator too");
}));

test("mergeTargets / mergedPrs: only this turn's gh pr merge calls that did not fail", () => {
  assert.deepEqual(S.mergeTargets("gh pr merge 12 --merge && git pull"), [{ pr: "12", repo: "" }]);
  assert.deepEqual(S.mergeTargets("gh pr merge -R o/app --squash 13"), [{ pr: "13", repo: "o/app" }]);
  assert.deepEqual(S.mergeTargets("gh pr merge https://github.com/o/app/pull/14 --merge"), [{ pr: "14", repo: "o/app" }]);
  assert.deepEqual(S.mergeTargets("gh pr merge feature/x"), [], "a branch name is not a PR number");
  const tr = [
    { type: "user", message: { content: "이전 턴" } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "u0", name: "Bash", input: { command: "gh pr merge 10" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u0", content: "ok" }] } },
    { type: "user", message: { content: "병합해 줘" } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "u1", name: "Bash", input: { command: "gh pr merge 12 --merge" } }, { type: "tool_use", id: "u2", name: "Bash", input: { command: "gh pr merge 13" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u1", content: "merged" }, { type: "tool_result", tool_use_id: "u2", content: "not mergeable", is_error: true }] } },
  ].map((o) => JSON.stringify(o)).join("\n");
  assert.deepEqual(S.mergedPrs(tr), [{ pr: "12", repo: "" }]);
});

test("celebrate: 🎉 once on the newest report that links the PR, only the hub's workers", () => withInbox((d) => {
  const rep = (name, po, ts, link) => fs.appendFileSync(path.join(d, `${name}.jsonl`), JSON.stringify({ v: 1, ts, leader: name, po, kind: "done", title: "", body: "", link }) + "\n");
  rep(NAME, "app", "2026-01-01T09:00:00Z", "https://github.com/o/app/pull/12");
  rep(NAME, "app", "2026-01-01T09:10:00Z", "https://github.com/o/app/pull/12");
  rep("dev-9-x", "other", "2026-01-01T09:10:00Z", "https://github.com/o/app/pull/12");
  rep("dev-10-y", "app", "2026-01-01T09:10:00Z", "https://github.com/o/app/pull/123");
  assert.deepEqual(S.celebrate(d, { pr: "12", hub: "app", now: T0 }).map((x) => x.name), [NAME]);
  assert.deepEqual(S.celebrate(d, { pr: "12", hub: "app", now: T0 }), [], "once");
  assert.deepEqual(Object.keys(S.reportRx(fs.readFileSync(path.join(d, `${NAME}.jsonl`), "utf8"))), [String(Date.parse("2026-01-01T09:10:00Z"))]);
  assert.deepEqual(S.celebrate(d, { pr: "12", repo: "z/q", by: "나" }), [], "another repository's PR 12");
  assert.deepEqual(S.celebrate(d, { pr: "12", repo: "o/app", by: "나" }).map((x) => x.name), ["dev-9-x"], "no hub: any worker (the phone's merge)");
}));

// The whole issue as the hooks see it, then the thread in time order the way the desk lays it out (reports and bubbles by time).
test("one issue end to end: progress, review, 👀 → ✅, 👍 / 🔧 on reports, 🎉 on merge, in time order", () => withInbox((d, env) => {
  const note = (text) => { const r = W.run(["note", "--text", text], env("t3"), get); assert.equal(r.code, 0, r.err); };
  const at = (ms, f) => { const real = Date.now; Date.now = () => ms; try { f(); } finally { Date.now = real; } };
  HOOK.run(env("t3"), prompt(fromHub("# Worker task\n요약: 로그인 고침")), I, get, T0);
  at(T0 + 1000, () => note("원인 확인: 토큰 만료를 안 봄"));
  const own = subMeta(d, "a1", "PR 리뷰");
  HOOK.run(env("t3"), { hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "general-purpose", transcript_path: own }, I, get, T0 + 2000);
  HOOK.run(env("t3"), { hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "general-purpose", transcript_path: own, last_assistant_message: "지적 1건\n1. null 검사 빠짐" }, I, get, T0 + 3000);
  at(T0 + 4000, () => note("지적 1 반영: null 검사 추가"));
  HOOK.run(env("t9"), prompt(fromWorker("[dev-7-login] 완료\n브랜치: feature/7\nPR: https://github.com/o/app/pull/12")), I, get, T0 + 5000);
  const tr = subMeta(d, "h1", "리뷰: #7 PR #12");
  HOOK.run(env("t9"), { hook_event_name: "SubagentStart", agent_id: "h1", agent_type: "general-purpose", transcript_path: tr }, I, get, T0 + 6000);
  HOOK.run(env("t9"), { hook_event_name: "SubagentStop", agent_id: "h1", agent_type: "general-purpose", transcript_path: tr, last_assistant_message: "지적 1건\n1. 테스트 누락" }, I, get, T0 + 7000);
  HOOK.run(env("t3"), prompt(fromHub("리뷰 결과 전달: 지적 1건(테스트 누락)")), I, get, T0 + 8000);
  at(T0 + 9000, () => note("지적 1 반영: 테스트 추가"));
  at(T0 + 10000, () => note("테스트: 41 통과"));
  HOOK.run(env("t9"), prompt(fromWorker("[dev-7-login] 리뷰 반영\nSHA: abc\nPR: https://github.com/o/app/pull/12")), I, get, T0 + 11000);
  const tr2 = subMeta(d, "h2", "리뷰: #7 2라운드");
  HOOK.run(env("t9"), { hook_event_name: "SubagentStart", agent_id: "h2", agent_type: "general-purpose", transcript_path: tr2 }, I, get, T0 + 12000);
  HOOK.run(env("t9"), { hook_event_name: "SubagentStop", agent_id: "h2", agent_type: "general-purpose", transcript_path: tr2, last_assistant_message: "지적 없음" }, I, get, T0 + 13000);
  const coordTr = path.join(d, "coord.jsonl");
  fs.writeFileSync(coordTr, [
    { type: "user", message: { content: "병합해 줘" } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "m1", name: "Bash", input: { command: "gh pr merge 12 --merge" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "m1", content: "Merged" }] } },
  ].map((o) => JSON.stringify(o)).join("\n") + "\n");
  HOOK.run(env("t9"), { hook_event_name: "Stop", last_assistant_message: "PR #12 병합했습니다", transcript_path: coordTr, session_id: "c1" }, I, get, T0 + 14000);

  const text = fs.readFileSync(path.join(d, `${NAME}.jsonl`), "utf8");
  const rrx = S.reportRx(text);
  const chips = (rx) => (rx.length ? ` [${rx.map((r) => `${r.emoji} ${r.by === NAME ? "워커" : r.by}`).join(", ")}]` : "");
  const who = (n) => (n === NAME ? "워커" : n);
  const thread = [
    ...I.summarize(NAME, text).items.filter((it) => it.kind !== "answered").map((it) => ({ ms: it.ms, line: `${it.kind} 카드${chips(rrx[String(it.ms)] ?? [])}` })),
    ...S.parseSubs(text, NAME).map((s) => ({ ms: s.ms, line: `${who(s.from)}${s.to ? ` → ${who(s.to)}` : ""}: ${s.text.split("\n").pop()}${chips(s.rx)}` })),
  ].sort((a, b) => a.ms - b.ms).map((x) => x.line);
  assert.deepEqual(thread, [
    "start 카드",
    "워커: 원인 확인: 토큰 만료를 안 봄",
    "워커 → 리뷰어: PR diff를 리뷰 [🔧 리뷰어]",
    "리뷰어 → 워커: 1. null 검사 빠짐 [✅ 워커]",
    "워커: 지적 1 반영: null 검사 추가",
    "done 카드 [🔧 리뷰어]",
    "코디네이터 → 리뷰어: PR diff를 리뷰 [🔧 리뷰어]",
    "리뷰어 → 코디네이터: 1. 테스트 누락 [✅ 워커]",
    "코디네이터 → 워커: 리뷰 결과 전달: 지적 1건(테스트 누락) [✅ 워커]",
    "워커: 지적 1 반영: 테스트 추가",
    "워커: 테스트: 41 통과",
    "other 카드 [👍 리뷰어, 🎉 코디네이터]",
    "코디네이터 → 리뷰어: PR diff를 리뷰 [👍 리뷰어]",
  ]);
  if (process.env.TEAMCHAT_PRINT) console.log(thread.join("\n"));
  assert.deepEqual(S.openEyes(text, NAME), [], "every 👀 of the worker became ✅");
  assert.equal(I.parseLines(text).filter((it) => it.kind !== "answered").length, 3, "the conversation lines add no report");
}));

test("main.js draws coordinator / note bubbles and the agents' report chips", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(src, /const coord = it\.type === "hc" \|\| it\.from === "코디네이터";/);
  assert.match(src, /const to = it\.type === "note" \? "" :/);
  assert.match(src, /agentRx\(t, e\) \{/);
  assert.match(src, /e\.s\?\.rrx\?\.\[String\(e\.it\.ms\)\]/);
  assert.match(src, /const ag = this\.agentRx\(t, e\); \/\/ #482/);
});
