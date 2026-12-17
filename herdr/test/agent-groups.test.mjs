// node --test herdr/test/agent-groups.test.mjs
// main.js는 Herdr 전용 모듈을 불러오므로, 같은 이름의 빈 모듈로 바꿔서 taskPlan만 시험한다.
import { register } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

const stub = "export const View = class {}; export const div = () => ({}); export const svg = div; export const image = div; export const h_flex = div; export const v_flex = div;" +
  "export const agents = () => []; export const terminals = () => []; export const panes = () => []; export const focused = () => null; export const spaces = () => [];" +
  "export const run = () => {}; export const theme = () => ({}); export const shared = () => null; export const setShared = () => {}; export const setAgentOrder = () => {};" +
  "export const exec = async () => ({ code: 1, stdout: '' }); export const appHome = () => '/nowhere'; export const checking = () => true; export const openOverlay = () => {}; export const closeOverlay = () => {}; export const props = () => ({}); export const window = () => ({}); export const layout = () => ({}); export const hc = async () => ({ code: 1, stdout: '' });";
const hooks = `data:text/javascript,${encodeURIComponent(`
export async function resolve(s, c, n) { return ["gpui-kit","gpui-base","herdr"].includes(s) ? { url: "stub:" + s, shortCircuit: true } : n(s, c); }
export async function load(u, c, n) { return u.startsWith("stub:") ? { format: "module", source: ${JSON.stringify(stub)}, shortCircuit: true } : n(u, c); }
`)}`;
register(hooks);
const { taskPlan, paneless, subagentList, subagentSubs, subagentTime, SUB_DONE_MS, SUB_RUN_TTL_MS, SUB_MAX, acctInfo, acctLabel, acctWanted, acctDue, ACCT_TTL_MS, ACCT_RETRY_MS, ACCT_BUSY_MS } = await import("../mods/agent-groups/main.js");

const term = (address, name, parent, labels = {}) => ({ address, name, parent, state: "live", labels });
const agent = (address, seq, tab, tab_name) => ({ address, seq, space: "s1", space_name: "repo", tab, tab_name, pane: address });

// 이슈 번호(28)와 PR 번호(29)가 달라도 부모 사슬로 묶인다. 워커 패널은 PO 탭의 다른 서브 탭에 있다.
const all = [
  term("t28", "po", null, { role: "po" }),
  term("t137", "lead-po-inbox", "t28", { role: "leader" }),
  term("t14d", "dev-25-inbox", "t137"),
  term("t14p", "review-25-inbox", "t137"),
  term("t14r", "lead-sched-acct", "t28"),
  term("t14t", "dev-28-gh-account", "t14r"),
  term("t14w", "review-29-gh-account", "t14r"),
];
const list = [
  agent("t28", 0, "tab-po", "PO · repo"),
  agent("t137", 1, "tab-po", "PO · repo"),
  agent("t14r", 2, "tab-po", "PO · repo"),
  // 리뷰를 먼저 넣어도 개발이 앞에 온다.
  agent("t14w", 5, null, "리뷰 · #29 계정"),
  agent("t14t", 4, null, "개발 · #28 계정"),
  agent("t14p", 6, null, "리뷰 · #25 받은함"),
  agent("t14d", 3, null, "개발 · #25 받은함"),
];

test("taskPlan: 워커마다 섹션 하나, 팀원은 부모 사슬의 워커 아래 개발·리뷰 순", () => {
  const [sp] = taskPlan(list, all);
  assert.equal(sp.poTiers.length, 1);
  const secs = sp.poTiers[0].sections;
  assert.deepEqual(secs.map((s) => s.leader.address), ["t137", "t14r"]);
  assert.deepEqual(secs[0].members.map((a) => a.address), ["t14d", "t14p"]);
  assert.deepEqual(secs[1].members.map((a) => a.address), ["t14t", "t14w"]);
  assert.equal(sp.loose.length, 0);
  assert.equal(sp.sections.length, 0);
  assert.deepEqual(sp.order.map((a) => a.address), ["t28", "t137", "t14d", "t14p", "t14r", "t14t", "t14w"]);
});

test("taskPlan: 머리줄 제목은 숫자만이거나 PO 탭과 같은 탭 이름 대신 hc 이름에서 만든다", () => {
  const [sp] = taskPlan(list, all);
  assert.deepEqual(sp.poTiers[0].sections.map((s) => s.title), ["po inbox", "sched acct"]);
});

test("taskPlan: 부모를 알 수 없는 팀원만 이슈 번호 묶음으로 남고, 팀원이 없는 워커도 섹션이 있다", () => {
  const more = [...all, term("t200", "dev-7-x", null), term("t201", "lead-new", "t28", { role: "leader" })];
  const agents = [...list, agent("t200", 8, null, "개발 · #7 일"), agent("t201", 9, "tab-new", "새 작업")];
  const [sp] = taskPlan(agents, more);
  assert.deepEqual(sp.poTiers[0].sections.map((s) => s.leader.address), ["t137", "t14r", "t201"]);
  assert.equal(sp.poTiers[0].sections[2].title, "새 작업");
  assert.equal(sp.poTiers[0].sections[2].members.length, 0);
  assert.deepEqual(sp.loose.map((g) => g.issue), ["7"]);
});

// 실제 화면 모양: 창이 있는 건 PO와 워커 t137뿐이고, 워커 t14r·t14x와 팀원은 창 없이 떠 있다.
test("paneless + taskPlan: 창 없는 워커도 섹션이 되고 loose·중복 행이 없다", () => {
  const all2 = [
    term("t28", "po", null, { role: "po" }),
    term("t137", "lead-po-inbox", "t28", { role: "leader" }),
    term("t14r", "lead-sched-acct", "t28", { role: "leader", session: "리더 · 예약 계정" }),
    term("t14x", "lead-agent-groups", "t28", { role: "leader" }),
    term("t14d", "dev-25-inbox", "t137"),
    term("t14p", "review-25-inbox", "t137"),
    term("t14t", "dev-28-gh-account", "t14r"),
    term("t14w", "review-29-gh-account", "t14r"),
    term("t14y", "dev-30-agent-groups-tree", "t14x"),
    term("t150", "review-31-agent-groups-tree", "t14x"),
  ];
  const real = [agent("t28", 0, "tab-po", "PO · repo"), agent("t137", 1, "tab-po", "PO · repo")];
  const ghosts = paneless(real, all2, new Map());
  assert.deepEqual(ghosts.map((g) => g.address), ["t14r", "t14x", "t14d", "t14p", "t14t", "t14w", "t14y", "t150"]);
  assert.ok(ghosts.every((g) => g.ghost && g.space === "s1"));
  // 행 제목은 진짜 워커처럼 "리더 · ..." 꼴이다. 머리줄 제목은 그대로다.
  assert.deepEqual(ghosts.slice(0, 2).map((g) => g.title), ["리더 · 예약 계정", "리더 · agent groups"]);
  const [sp] = taskPlan([...real, ...ghosts], all2);
  const secs = sp.poTiers[0].sections;
  assert.deepEqual(secs.map((s) => s.leader.address), ["t137", "t14r", "t14x"]);
  assert.deepEqual(secs.map((s) => s.members.map((a) => a.address)), [["t14d", "t14p"], ["t14t", "t14w"], ["t14y", "t150"]]);
  assert.deepEqual(secs.map((s) => s.title), ["po inbox", "예약 계정", "agent groups"]);
  assert.equal(sp.loose.length, 0);
  assert.equal(sp.others.length, 0);
  assert.equal(new Set(sp.order.map((a) => a.address)).size, sp.order.length);
});

// 워커 머리줄은 워커의 세션 이름(터미널 제목)으로 나온다. 제목이 없으면 기억한 이름, 그것도 없으면 hc 이름.
test("taskPlan: 워커 머리줄은 터미널 제목 → 기억한 이름 → hc 이름 순이다", () => {
  const withTitle = (title) => [
    term("t28", "po", null, { role: "po" }),
    { ...term("t137", "lead-po-inbox", "t28", { role: "leader" }), title },
  ];
  const list = [agent("t28", 1, "tab1", "PO · repo"), agent("t137", 2, "tab1", "PO · repo")];
  const head = (all, memo) => taskPlan(list, all, new Map(), memo)[0].poTiers[0].sections[0].title;
  assert.equal(head(withTitle("리더 · 받은편지함 패널"), {}), "받은편지함 패널");
  assert.equal(head(withTitle(""), { "lead-po-inbox": "기억한 이름" }), "기억한 이름");
  assert.equal(head(withTitle(""), {}), "po inbox");
});

test("paneless: 터미널 제목 없는 워커 행은 기억한 이름으로 '리더 · ' 를 붙여 보인다", () => {
  const all3 = [term("t28", "po", null, { role: "po" }), term("t137", "lead-po-inbox", "t28", { role: "leader" })];
  const real = [agent("t28", 1, "tab1", "PO · repo")];
  assert.equal(paneless(real, all3, new Map(), { "lead-po-inbox": "기억한 이름" })[0].title, "리더 · 기억한 이름");
  assert.equal(paneless(real, all3, new Map(), {})[0].title, "리더 · po inbox");
  assert.equal(paneless(real, [all3[0], { ...all3[1], title: "리더 · 받은편지함 패널" }], new Map(), {})[0].title, "리더 · 받은편지함 패널");
});

// ---- 서브에이전트 행(#160): 훅이 남긴 기록을 소유 터미널 행 아래 자식 행으로 그린다.
const NOW = 1_000_000_000_000;
const rec = (id, state, started, ended = 0, type = "Explore") => ({ id, type, state, started, ended });

test("subagentList: 실행 중이 먼저(시작이 늦은 순), 방금 끝난 것은 그 뒤에 끝난 순으로 나온다", () => {
  const map = { t1: [rec("a", "done", NOW - 90000, NOW - 60000), rec("b", "running", NOW - 30000), rec("c", "running", NOW - 5000, 0, "Plan"), rec("d", "done", NOW - 20000, NOW - 10000)] };
  const l = subagentList(map, "t1", NOW);
  assert.deepEqual(l.map((r) => r.id), ["c", "b", "d", "a"]);
  assert.equal(l[0].type, "Plan");
  assert.deepEqual(l.map((r) => r.state), ["running", "running", "done", "done"]);
});

test("subagentList: 다른 터미널 기록과 없는 터미널은 섞이지 않고, 모양이 이상한 입력은 빈 목록이다", () => {
  const map = { t1: [rec("a", "running", NOW - 1000)], t2: [rec("z", "running", NOW - 1000)] };
  assert.deepEqual(subagentList(map, "t1", NOW).map((r) => r.id), ["a"]);
  assert.deepEqual(subagentList(map, "nope", NOW), []);
  for (const bad of [null, undefined, 5, "x", [], { t1: "x" }, { t1: { a: 1 } }, { t1: [null, 3, {}, { id: 5 }, { id: "" }] }]) assert.deepEqual(subagentList(bad, "t1", NOW), []);
  assert.deepEqual(subagentList({}, "__proto__", NOW), []);
  assert.deepEqual(subagentList({}, "constructor", NOW), []);
});

test("subagentList: 끝난 지 3분이 지난 것과 한 시간 넘게 멈추지 않은 실행 중 기록은 버린다", () => {
  const map = { t1: [
    rec("old-done", "done", NOW - 600000, NOW - SUB_DONE_MS - 1),
    rec("edge-done", "done", NOW - 600000, NOW - SUB_DONE_MS),
    rec("stuck", "running", NOW - SUB_RUN_TTL_MS - 1),
    rec("edge-run", "running", NOW - SUB_RUN_TTL_MS),
  ] };
  assert.deepEqual(subagentList(map, "t1", NOW).map((r) => r.id).sort(), ["edge-done", "edge-run"]);
});

test("subagentList: 종류 이름이 없으면 subagent로 보이고, 한 소유자에 SUB_MAX개까지만 나온다", () => {
  assert.equal(subagentList({ t1: [rec("a", "running", NOW - 1000, 0, "")] }, "t1", NOW)[0].type, "subagent");
  assert.equal(subagentList({ t1: [{ id: "a", state: "running", started: NOW - 1000 }] }, "t1", NOW)[0].type, "subagent");
  const many = Array.from({ length: SUB_MAX + 5 }, (_, i) => rec(`s${i}`, "running", NOW - 1000 - i));
  assert.equal(subagentList({ t1: many }, "t1", NOW).length, SUB_MAX);
});

test("subagentTime: 실행 중이면 지금까지, 끝났으면 끝난 시각까지의 시간을 에이전트 행과 같은 단위로 적는다", () => {
  assert.equal(subagentTime({ state: "running", started: NOW - 20000, ended: 0 }, NOW), "<1m");
  assert.equal(subagentTime({ state: "running", started: NOW - 4 * 60000, ended: 0 }, NOW), "4m");
  assert.equal(subagentTime({ state: "running", started: NOW - 130 * 60000, ended: 0 }, NOW), "2h");
  assert.equal(subagentTime({ state: "done", started: NOW - 10 * 60000, ended: NOW - 7 * 60000 }, NOW), "3m"); // 끝난 뒤에도 늘지 않는다
  assert.equal(subagentTime({ state: "running", started: NOW + 5000, ended: 0 }, NOW), "<1m"); // 시계가 어긋나도 음수가 되지 않는다
});

test("subagentSubs: tree 항목과 같은 모양이고 실행 중은 working, 끝난 것은 done이며, 실제 하위 터미널이 없을 때만 마지막이 └로 닫는다", () => {
  const l = subagentList({ t1: [rec("a", "running", NOW - 3000), rec("b", "done", NOW - 9000, NOW - 4000)] }, "t1", NOW);
  const alone = subagentSubs(l, "t1");
  assert.deepEqual(alone.map((s) => s.lines), [["├"], ["└"]]);
  assert.deepEqual(alone.map((s) => s.t), [{ address: "t1#a", status: "working" }, { address: "t1#b", status: "done" }]);
  assert.equal(alone[0].sa.id, "a");
  assert.deepEqual(subagentSubs(l, "t1", 2).map((s) => s.lines), [["├"], ["├"]]); // 뒤에 실제 하위 터미널이 이어진다
  assert.deepEqual(subagentSubs([], "t1"), []);
  assert.equal(new Set(alone.map((s) => s.t.address)).size, 2); // 행 id가 겹치지 않는다
});

test("subagentList: 작업 이름(desc)이 있으면 그것을 이름으로, 없으면 종류를 쓴다", () => {
  const map = { t1: [{ id: "a", type: "general-purpose", desc: "Implement rows (#160)", state: "running", started: NOW - 1000, ended: 0 }, { id: "b", type: "Explore", state: "running", started: NOW - 2000, ended: 0 }] };
  assert.deepEqual(subagentList(map, "t1", NOW).map((r) => r.type), ["Implement rows (#160)", "Explore"]);
});

// ---- Claude 계정 태그 (#206) ----
test("acctInfo: hc get 결과에서 argv 앞쪽 환경 부분의 CLAUDE_CONFIG_DIR 하나와 foreground pid만 꺼낸다", () => {
  const get = (o) => ({ code: 0, stdout: JSON.stringify({ state: "live", ...o }) });
  assert.deepEqual(acctInfo(get({ argv: ["env", "CLAUDE_CONFIG_DIR=/u/.claude-accounts/a", "claude", "--x"], foreground: { pid: 42 } })), { argv: ["CLAUDE_CONFIG_DIR=/u/.claude-accounts/a"], pid: 42 });
  assert.deepEqual(acctInfo(get({ argv: ["claude", "CLAUDE_CONFIG_DIR=/late"], foreground: { pid: 1 } })), { argv: [], pid: null }, "after the program it is not env");
  assert.deepEqual(acctInfo(get({ argv: ["SECRET=x", "claude"] })), { argv: [], pid: null }, "no other token is kept");
  assert.equal(acctInfo(get({ state: "exited" })), null);
  assert.equal(acctInfo({ code: 1, stdout: "" }), null);
  assert.equal(acctInfo({ code: 0, stdout: "nope" }), null);
  assert.equal(acctInfo(null), null);
});

test("acctLabel: label --info 답의 이름만 쓰고, 모르면 null이다", () => {
  assert.equal(acctLabel(JSON.stringify({ label: "기본 계정", dir: null })), "기본 계정");
  assert.equal(acctLabel(JSON.stringify({ label: "개인", dir: "/u/.claude-accounts/p" })), "개인");
  assert.equal(acctLabel(JSON.stringify({ label: null, dir: null })), null);
  assert.equal(acctLabel(JSON.stringify({ label: "  " })), null);
  assert.equal(acctLabel("broken"), null);
});

test("acctWanted: PO·워커·팀원 터미널만 태그를 받고, 일반 셸·꺼진 터미널·다른 기계의 터미널은 받지 않는다", () => {
  assert.equal(acctWanted(all[0]), true, "PO");
  assert.equal(acctWanted(all[1]), true, "leader");
  assert.equal(acctWanted(all[2]), true, "team member by name");
  assert.equal(acctWanted(term("t9", "shell", null)), false);
  assert.equal(acctWanted(term("t9", "zsh", "t28"), "개발 · #7 계정"), true, "team member by tab name");
  assert.equal(acctWanted({ ...all[1], state: "exited" }), false);
  assert.equal(acctWanted({ ...all[1], address: "vps/t7" }), false);
  assert.equal(acctWanted(null), false);
});

test("acctDue: 답은 ACCT_TTL_MS, 모름은 ACCT_RETRY_MS 뒤에 다시 묻고, 묻는 중에는 ACCT_BUSY_MS 동안 다시 묻지 않는다", () => {
  assert.equal(acctDue(undefined, NOW), true);
  assert.equal(acctDue({ label: "개인", at: NOW - ACCT_TTL_MS + 1, busy: false }, NOW), false);
  assert.equal(acctDue({ label: "개인", at: NOW - ACCT_TTL_MS, busy: false }, NOW), true);
  assert.equal(acctDue({ label: null, at: NOW - ACCT_RETRY_MS + 1, busy: false }, NOW), false);
  assert.equal(acctDue({ label: null, at: NOW - ACCT_RETRY_MS, busy: false }, NOW), true);
  assert.equal(acctDue({ label: null, at: NOW - 1000, busy: true }, NOW), false, "one request at a time");
  assert.equal(acctDue({ label: null, at: NOW - ACCT_BUSY_MS, busy: true }, NOW), true, "a stuck request is retried");
});

test("계정 태그 배선 (#206): 그리는 중에는 묻지 않고 타이머가 묻고, 좁은 줄에서는 숨기며, 함께 복사된 claude-account.cjs를 쓴다", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../mods/agent-groups/main.js", import.meta.url), "utf8");
  const render = src.slice(src.indexOf("  render(cx) {"));
  assert.ok(src.indexOf("  loadAccts(cx) {") < src.indexOf("  render(cx) {"));
  assert.doesNotMatch(render, /hc\(\["get"|this\.loadAccts\(/, "no account request while drawing");
  assert.match(render, /this\.acctWant = new Map\(collapsed \? \[\] :/);
  assert.match(src, /cx\.timer\.every\(ACCT_POLL_MS, \(cx\) => this\.loadAccts\(cx\)\)/);
  assert.match(src, /`\$\{appHome\(\)\}\/mods\/agent-groups\/claude-account\.cjs`/);
  assert.match(src, /exec\("node", \[ACCT\(\), "label", "--info", JSON\.stringify\(info\)\]/);
  assert.match(src, /\.tooltip\("이 세션이 쓰는 Claude 계정"\)/);
  const inst = fs.readFileSync(new URL("../install.cjs", import.meta.url), "utf8");
  assert.match(inst, /"agent-groups": \[CLAUDE_ACCOUNT[,\]]/);
});
