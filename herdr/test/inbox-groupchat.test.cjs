// node --test herdr/test/inbox-groupchat.test.cjs
// #171: group-chat look of the UI-mode inbox: role avatars, the grey step line, the 완료 card, the fold line (pure functions + source shape of main.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const I = require("../mods/inbox/inbox.cjs");

const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8").replace(/\r\n/g, "\n");
const tm = (o) => ({ address: "t1", name: "", labels: {}, status: "idle", parent: "", where: "", title: "", ...o });
const poT = (o = {}) => tm({ address: "tp", name: "po-a", labels: { role: "po", po: "pa" }, where: "공간 / PO · 데스크", ...o });
const leadT = (n, o = {}) => tm({ address: `t-${n}`, name: n, parent: "tp", ...o });
const NOW = 1_000_000_000_000;

test("roleOf: dev-* / worker -> 개발자, review-* -> 검토자, other -> 팀원", () => {
  assert.equal(I.roleOf("dev-1").label, "개발자");
  assert.equal(I.roleOf("Worker").key, "dev");
  assert.equal(I.roleOf("review-a").label, "검토자");
  assert.equal(I.roleOf("zzz").key, "member");
  assert.equal(I.roleOf(null).key, "member");
  assert.notEqual(I.roleOf("dev-1").glyph, I.roleOf("review-1").glyph);
});

test("stepLine: one line, control characters out, cut at 100 characters", () => {
  assert.equal(I.stepLine("a\n\tb\u0007c  d"), "a b c d");
  assert.equal(I.stepLine(undefined), "");
  assert.equal(I.stepLine(42), "");
  const long = I.stepLine("가".repeat(300));
  assert.equal(Array.from(long).length, 100);
  assert.ok(long.endsWith("…"));
});

test("stepFromGet: status.msg only for a working / blocked terminal, any failure is no line", () => {
  const ok = (st) => ({ code: 0, stdout: JSON.stringify({ status: st }) });
  assert.equal(I.stepFromGet(ok({ state: "working", msg: "Editing main.js" })), "Editing main.js");
  assert.equal(I.stepFromGet(ok({ state: "blocked", msg: "waiting" })), "waiting");
  assert.equal(I.stepFromGet(ok({ state: "idle", msg: "old step" })), "");
  assert.equal(I.stepFromGet(ok("working")), "");
  assert.equal(I.stepFromGet({ code: 1, stdout: "{}" }), "");
  assert.equal(I.stepFromGet({ code: 0, stdout: "not json" }), "");
  assert.equal(I.stepFromGet(null), "");
});

test("stepTargets: busy leaders / hubs / members under a leader, capped; idle and unrelated ones are not read", () => {
  const terms = [poT({ status: "working" }), leadT("lead-a", { status: "working" }), tm({ address: "m1", name: "dev-1", parent: "t-lead-a", status: "working" }),
    tm({ address: "m2", name: "dev-2", parent: "t-lead-a", status: "idle" }), tm({ address: "x", name: "other", status: "working" })];
  assert.deepEqual(I.stepTargets(terms), ["tp", "t-lead-a", "m1"]);
  assert.deepEqual(I.stepTargets(terms, 1), ["tp"]);
  assert.deepEqual(I.stepTargets(null), []);
});

test("crewRows / typingNow: a busy team member and a running subagent get their own role rows; no subs map keeps the old rows", () => {
  const terms = [poT(), leadT("lead-a", { status: "working" }), tm({ address: "m1", name: "dev-1", parent: "t-lead-a", status: "working" }),
    tm({ address: "m2", name: "review-1", parent: "t-lead-a", status: "blocked" }), tm({ address: "m3", name: "dev-3", parent: "t-lead-a", status: "idle" })];
  assert.deepEqual(I.typingNow(terms, "pa", {}).map((x) => x.who), ["l:lead-a"]); // old callers: unchanged
  const subs = { "t-lead-a": [{ id: "s1", type: "Explore", desc: "코드 찾기", state: "running", started: NOW - 1000 }, { id: "s2", type: "Plan", desc: "", state: "done", started: NOW - 2000 }] };
  const rows = I.typingNow(terms, "pa", {}, null, NOW, subs);
  assert.deepEqual(rows.map((x) => x.who), ["l:lead-a", "m:m1", "m:m2", "s:t-lead-a#s1"]);
  assert.equal(rows[1].name, "개발자");
  assert.equal(rows[2].label, I.LABEL_BLOCKED);
  assert.equal(rows[3].name, "서브에이전트"); // #181: the title is the role label, the task is in the bubble
  assert.equal(rows[3].task, "코드 찾기");
  assert.equal(rows[0].addr, "t-lead-a"); // the leader row carries its address for the step line
  assert.deepEqual(I.crewRows(terms, "other", subs, NOW), []);
});

test("subRunning: a stale or finished subagent is dropped; a hostile key does not reach the prototype", () => {
  assert.deepEqual(I.subRunning({ a: [{ id: "x", state: "running", started: NOW - 2 * 3600000 }] }, "a", NOW), []);
  assert.deepEqual(I.subRunning({}, "constructor", NOW), []);
  assert.deepEqual(I.subRunning(null, "a", NOW), []);
});

test("subRunning / subBubble (#181): the bubble head is always the task (desc, else type) and its running time follows", () => {
  const long = "가".repeat(70); // stored descriptions are cut at 80 by the hook; the title cuts at 40
  const subs = { a: [
    { id: "s1", type: "Explore", desc: "코드 찾기", state: "running", started: NOW - 80000 },
    { id: "s2", type: "Plan", desc: "", state: "running", started: NOW - 5000 },
    { id: "s3", type: "", desc: "", state: "running", started: NOW - 3000 },
    { id: "s4", type: "x", desc: long, state: "running", started: NOW - 2000 },
  ] };
  const by = Object.fromEntries(I.subRunning(subs, "a", NOW).map((r) => [r.id, r]));
  assert.equal(by.s1.name, "코드 찾기");
  assert.equal(by.s1.task, "코드 찾기");
  assert.equal(by.s2.task, "Plan"); // only a type
  assert.equal(by.s3.task, ""); // neither: no task, the name is the generic label
  assert.equal(by.s3.name, I.ROLES.sub.label);
  assert.equal(Array.from(by.s4.name).length, 40);
  assert.ok(by.s4.name.endsWith("…"));
  assert.equal(by.s4.task, long); // the longer text lives in the bubble
  // a short description or only a type: still the bubble head (the title above is the role label)
  assert.deepEqual(I.subBubble(by.s1, NOW), { head: "코드 찾기", time: "1분 20초째" });
  assert.deepEqual(I.subBubble(by.s2, NOW), { head: "Plan", time: "5초째" });
  assert.deepEqual(I.subBubble(by.s3, NOW), { head: "서브에이전트 작업 중 ··", time: "3초째" });
  // long description: the leader-line name is cut at 40, the bubble carries the whole stored text (up to 80)
  assert.deepEqual(I.subBubble(by.s4, NOW), { head: long, time: "2초째" });
  assert.equal(I.subBubble({ name: "n", task: "n", started: 0 }, NOW).time, ""); // unknown start: no time
  assert.equal(I.subBubble(null, NOW).head, "서브에이전트 작업 중 ··");
  // neither desc nor type: the row keeps the role label as title and the generic head
  const bare = I.typingNow([poT(), leadT("lead-a", { status: "working" })], "pa", {}, null, NOW, { "t-lead-a": [{ id: "s3", type: "", desc: "", state: "running", started: NOW - 3000 }] }).find((x) => x.who === "s:t-lead-a#s3");
  assert.equal(bare.name, "서브에이전트");
  assert.equal(I.subBubble(bare, NOW).head, "서브에이전트 작업 중 ··");
  // a hook description longer than 80 is cut with the ellipsis helper
  const over = I.subRunning({ a: [{ id: "z", desc: "나".repeat(120), state: "running", started: NOW }] }, "a", NOW)[0];
  assert.equal(Array.from(over.task).length, I.SUB_TASK_MAX);
  assert.ok(over.task.endsWith("…"));
});

test("crewRows (#181): a subagent row carries its task and start for the bubble", () => {
  const terms = [poT(), leadT("lead-a", { status: "working" })];
  const subs = { "t-lead-a": [{ id: "s1", type: "Explore", desc: "아주 긴 설명 ".repeat(10), state: "running", started: NOW - 61000 }] };
  const row = I.typingNow(terms, "pa", {}, null, NOW, subs).find((x) => x.who === "s:t-lead-a#s1");
  assert.equal(row.started, NOW - 61000);
  assert.equal(row.name, "서브에이전트"); // the title never repeats the description
  assert.ok(row.task.length > 0);
  assert.equal(I.subBubble(row, NOW).head, row.task);
  assert.equal(I.subBubble(row, NOW).time, "1분 1초째");
});

test("elapsedText: seconds, minutes and hours; nothing for a negative or unknown time", () => {
  assert.equal(I.elapsedText(0), "0초째");
  assert.equal(I.elapsedText(59999), "59초째");
  assert.equal(I.elapsedText(60000), "1분째");
  assert.equal(I.elapsedText(80000), "1분 20초째");
  assert.equal(I.elapsedText(3600000), "1시간째");
  assert.equal(I.elapsedText(3600000 + 5 * 60000 + 9000), "1시간 5분째");
  assert.equal(I.elapsedText(-1), "");
  assert.equal(I.elapsedText(NaN), "");
});

test("subSummary (#181): the leader line names up to two running subagents and counts the rest", () => {
  const r = (n) => ({ id: n, name: n });
  assert.equal(I.subSummary([]), "");
  assert.equal(I.subSummary(null), "");
  assert.equal(I.subSummary([r("가")]), "서브에이전트 1개 실행 중 · 가");
  assert.equal(I.subSummary([r("가"), r("나")]), "서브에이전트 2개 실행 중 · 가 · 나");
  assert.equal(I.subSummary([r("가"), r("나"), r("다")]), "서브에이전트 3개 실행 중 · 가 · 나 외 1개");
  assert.equal(I.subSummary([r("가"), r("나"), r("다"), r("라"), r("마")]), "서브에이전트 5개 실행 중 · 가 · 나 외 3개");
});

test("main.js (#181): the bubble and the leader line use subBubble / subSummary", () => {
  const i = src.indexOf("  typingRow(t, x) {");
  const blk = src.slice(i, i + 4000);
  assert.match(blk, /subBubble\(x, Date\.now\(\)\)/);
  assert.match(blk, /subSummary\(run\)/);
  assert.match(blk, /sb\.head/);
  assert.match(blk, /sb\?\.time/);
});

test("renderCut (#181): only a render that stayed open longer than CUT_MS counts as cut off", () => {
  assert.equal(I.CUT_MS, 600);
  assert.equal(I.renderCut(0, NOW), false); // no open render
  assert.equal(I.renderCut(undefined, NOW), false);
  assert.equal(I.renderCut(NOW - 100, NOW), false); // a short open render is just a draw in progress
  assert.equal(I.renderCut(NOW - 600, NOW), false); // exactly the limit
  assert.equal(I.renderCut(NOW - 601, NOW), true); // cut off
  assert.equal(I.renderCut(NOW - 5000, NOW), true);
  assert.equal(I.renderCut(NOW - 150, NOW, 100), true); // own limit
});

test("liteCap (#181): fewer old entries after cut-offs, never below 4, no change at 0", () => {
  assert.equal(I.liteCap(12, 0), 12);
  assert.equal(I.liteCap(12, undefined), 12);
  assert.equal(I.liteCap(12, 1), 6);
  assert.equal(I.liteCap(12, 2), 4);
  assert.equal(I.liteCap(12, 3), 4); // 12 / 4 = 3 -> floor of 4
  assert.equal(I.liteCap(24, 3), 6);
  assert.equal(I.liteCap(24, 5), 6); // n counts at most 3
  assert.equal(I.liteCap(3, 1), 4); // a small cap is raised to 4 once there was a cut-off
  assert.equal(I.liteCap(3, 0), 3);
  assert.equal(I.liteCap(6, 3), 4);
});

test("main.js (#181): render() leaves a breadcrumb, pinTick detects a cut-off and logs it, view() uses liteCap, the same helpers as inbox.cjs", () => {
  assert.match(src, /this\.rOpen = t0;[\s\S]*?this\.full\(cx\);\s*this\.rOpen = 0;/);
  const i = src.indexOf("  pinTick(cx) {");
  const blk = src.slice(i, i + 1800);
  assert.match(blk, /renderCut\(this\.rOpen, nowCut\)/);
  assert.match(blk, /render cut off: started \$\{nowCut - this\.rOpen\}ms ago, cap=\$\{this\.lastCap \?\? MAX_ENTRIES\}, text views so far=\$\{this\.tvN \?\? 0\}/);
  assert.match(blk, /this\.rOpen = 0;\s*this\.cutN = \(this\.cutN \|\| 0\) \+ 1;\s*this\.cutAt = nowCut;\s*try \{ cx\.notify\(\); \}/);
  assert.match(src, /liteCap\(MAX_ENTRIES \+ \(this\.moreN\.get\(pick\) \?\? 0\), this\.cutN\)/);
  assert.match(src, /this\.cutN && Date\.now\(\) - this\.cutAt > 60000\) this\.cutN = 0/);
  const pick = (s) => [/const CUT_MS = 600;\n/, /const renderCut = [^\n]*\n/, /const liteCap = [^\n]*\n/].map((r) => s.match(r)?.[0]);
  assert.deepEqual(pick(src), pick(cjs));
  assert.ok(pick(src).every(Boolean));
});

const doneE = (leader, key, ms, o = {}) => ({ who: `l:${leader}`, leader, key, ms, it: { kind: "done", title: "[t] 끝", body: "결과 한 줄\n더", linkRef: "", ...o } });
const noteE = (leader, key, ms, kind = "resume") => ({ who: `l:${leader}`, leader, key, ms, it: { kind, title: kind, body: "" } });

test("taskId / isDoneCard / doneResult", () => {
  assert.equal(I.taskId(doneE("lead-x", "k", 1, { linkRef: "PR #171" })), "#171");
  assert.equal(I.taskId(doneE("lead-x", "k", 1)), "x");
  assert.ok(I.isDoneCard(doneE("lead-x", "k", 1)));
  assert.ok(!I.isDoneCard(noteE("lead-x", "k", 1)));
  assert.ok(!I.isDoneCard({ who: "po", it: { kind: "done" } }));
  assert.ok(!I.doneResult(doneE("lead-x", "k", 1).it).startsWith("완료"));
});

test("foldRuns: 2+ old announcements of one leader fold; the newest 완료 card, the newest row, waiting and opened rows stay", () => {
  const list = [doneE("lead-a", "1", 1), noteE("lead-a", "2", 2), doneE("lead-a", "3", 3), noteE("lead-a", "4", 4, "stop"), doneE("lead-a", "5", 5), noteE("lead-a", "6", 6)];
  const out = I.foldRuns(list);
  assert.equal(out[0].who, "fold");
  assert.deepEqual([out[0].n, out[0].m, out[0].count], [2, 2, 4]);
  assert.deepEqual(out.slice(1).map((e) => e.key), ["5", "6"]); // newest 완료 + newest row stay
  assert.equal(I.foldLabel(out[0].n, out[0].m), "작업 2개 · 중간 메시지 2개");
  const open = I.foldRuns(list, (k) => k === out[0].key);
  assert.deepEqual(open.map((e) => e.key), [out[0].key, "1", "2", "3", "4", "5", "6"]);
  assert.equal(open[0].open, true);
  const kept = I.foldRuns(list, () => false, (e) => e.key === "3"); // a kept card splits the run (1,2 fold; 3 stays)
  assert.equal(kept[0].who, "fold");
  assert.equal(kept[1].key, "3");
  const waiting = [doneE("lead-a", "1", 1), { ...noteE("lead-a", "2", 2), waiting: true }, doneE("lead-a", "3", 3), noteE("lead-a", "4", 4)];
  assert.ok(I.foldRuns(waiting).every((e) => e.who !== "fold"));
});

test("foldRuns: neighbouring old notices of different leaders fold too; a single old notice does not; empty input is fine", () => {
  const list = [noteE("lead-a", "1", 1), noteE("lead-b", "2", 2), noteE("lead-a", "3", 3), noteE("lead-b", "4", 4)];
  const f = I.foldRuns(list);
  assert.equal(f[0].who, "fold"); // 1,2 fold (3 and 4 are each leader's newest row)
  assert.deepEqual(f.slice(1).map((e) => e.key), ["3", "4"]);
  assert.ok(I.foldRuns([noteE("lead-a", "1", 1), doneE("lead-a", "2", 2)]).every((e) => e.who !== "fold"));
  assert.deepEqual(I.foldRuns(null), []);
  assert.deepEqual(I.foldRuns([]), []);
  assert.equal(I.foldLabel(0, 0), "");
  assert.equal(I.foldLabel(0, 3), "중간 메시지 3개");
});

test("main.js uses the same #171 block as inbox.cjs, and wires fold, 완료 card, step line and subagents", () => {
  const cut = (s) => s.slice(s.indexOf("// #171-begin"), s.indexOf("// #171-end"));
  assert.ok(cut(cjs).length > 500);
  assert.equal(cut(src), cut(cjs));
  assert.match(src, /foldRuns\(rows, /);
  assert.match(src, /who === "fold"\) return this\.foldRow/);
  assert.match(src, /isDoneCard\(e\)\) return this\.doneCard/);
  assert.match(src, /typingNow\(v\.terms, v\.pick, namesMemo\(\), this\.typingAt, now, this\.subs\)/);
  assert.match(src, /\["get", a, "--json"\]/); // the step comes from hc get, never from the screen
  assert.match(src, /"subagents"\]/);
  assert.match(src, /this\.foldOpen = new Set\(\)/);
});

test("subagents.readAll: a running subagent whose description file appears after the start shows that description (#171)", () => {
  const fs = require("fs"), os = require("os"), path = require("path");
  const S = require("../mods/inbox/subagents.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sub171-"));
  const tdir = fs.mkdtempSync(path.join(os.tmpdir(), "tr171-"));
  const transcript = path.join(tdir, "s.jsonl");
  const payload = { hook_event_name: "SubagentStart", agent_id: "aabc", agent_type: "general-purpose", transcript_path: transcript };
  const now = Date.now();
  S.record({ HERDR_INBOX_DIR: dir, HC_TERMINAL_ID: "t9" }, payload, now);
  const before = S.readAll(dir, now).t9[0];
  assert.equal(before.desc, "");
  fs.mkdirSync(path.join(tdir, "s", "subagents"), { recursive: true });
  fs.writeFileSync(path.join(tdir, "s", "subagents", "agent-aabc.meta.json"), JSON.stringify({ description: "PO 보고 누락 수정" }));
  assert.equal(S.readAll(dir, now).t9[0].desc, "PO 보고 누락 수정");
  assert.equal("meta" in S.readAll(dir, now).t9[0], false);
});

test("main.js: 작업 중 말풍선이 리더·팀원·서브에이전트 중 누가 일하는지 말하고, 리더는 서브에이전트 줄도 덧붙인다", () => {
  const i = src.indexOf("  typingRow(t, x) {");
  assert.ok(i > 0);
  const blk = src.slice(i, i + 3000);
  assert.match(blk, /"서브에이전트" : crew \? "팀원" : "리더"/);
  assert.match(blk, /\$\{who\} 작업 중 ··/);
  assert.match(blk, /subLine/);
});

test("parseBody: '- 다음 단계:' 처럼 콜론으로 끝나는 목록 항목은 소제목이 아니라 아래 들여쓴 목록의 윗 항목이다 (인수인계 양식 보고)", () => {
  const I = require("../mods/inbox/inbox.cjs");
  const b = I.parseBody("## 3. 할 일\n- 다음 단계:\n  - 확인\n  - 머지\n단계:\n");
  assert.equal(b[0].t, "h");
  assert.equal(b[1].t, "li");
  assert.equal(b[1].depth, 0);
  assert.equal(b[2].t, "li");
  assert.equal(b[2].depth, 1);
  assert.equal(b[4].t, "h"); // a plain "단계:" line is still a heading
});

test("결정 카드: 아직 묻는 중인 카드만 선택 가능한 마크다운으로 그리고, 답한 카드는 평문으로 줄여 그린다(방 전체를 다시 그리는 비용)", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../mods/inbox/main.js"), "utf8");
  const d = src.slice(src.indexOf("  decisionBody("), src.indexOf("  // A message header"));
  assert.match(d, /const full = Boolean\(a\)/);
  assert.match(d, /full \? this\.md\(k, src\) : div\(\)\.max_h/);
  assert.match(d, /\.when\(full && Boolean\(g\.rest\)/);
});
