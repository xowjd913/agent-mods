// node --test herdr/test/inbox-agenttree.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { agentRows, hubChannelName, agentGroups, agentSplit, agStatus, agAge, agStamps, AG_STATUS_LABEL, agKind, agBadge, agRunning, roomSubtitle, roomWorkers } from "../mods/inbox/agenttree.js";

const SP = [
  { id: "s2", index: 2, name: "beta", machine: null, tabs: [{ id: "tb2" }] },
  { id: "s1", index: 1, name: "alpha", machine: null, tabs: [{ id: "tb1" }] },
  { id: "r1", index: 0, name: "remote", machine: "mac-2", tabs: [] },
];
const T = (o) => ({ state: "live", status: "idle", labels: {}, program: { agent: true }, ...o });
const NOW = 1_000_000_000;

test("agentRows: 배열이 아니면 빈 목록", () => {
  assert.deepEqual(agentRows(null, SP), []);
  assert.deepEqual(agentRows(undefined, undefined), []);
  assert.deepEqual(agentRows({}, SP), []);
  assert.deepEqual(agentRows([], SP), []);
});

test("agentRows: 스페이스 index 순서로 묶고, 원격 스페이스는 뺀다", () => {
  const rows = agentRows([
    T({ address: "b", name: "lead-b", labels: { "herdr.space": "s2" } }),
    T({ address: "a", name: "lead-a", where: "alpha / main" }),
    T({ address: "r", name: "lead-r", labels: { "herdr.space": "r1" } }),
    T({ address: "mac-2/x", name: "lead-x", labels: { "herdr.space": "s1" } }),
  ], SP, { now: NOW });
  assert.deepEqual(rows.map((r) => r.address), ["a", "b"]);
  assert.deepEqual(rows.map((r) => r.space), ["s1", "s2"]);
  assert.deepEqual(agentGroups(rows).map((g) => [g.space, g.name, g.rows.length]), [["s1", "alpha", 1], ["s2", "beta", 1]]);
});

test("agentRows: PO가 먼저, 자식은 부모 사슬을 따라 깊이 우선 (├ └ │)", () => {
  const rows = agentRows([
    T({ address: "l1", name: "lead-one", parent: "po" }),
    T({ address: "w1", name: "worker", parent: "l1", program: { agent: false } }),
    T({ address: "solo", name: "lead-solo", labels: { "herdr.space": "s1" } }),
    T({ address: "po", name: "po", labels: { role: "po", "herdr.space": "s1" } }),
    T({ address: "l2", name: "lead-two", parent: "po" }),
    T({ address: "sh", name: "zsh", program: { agent: false }, labels: { "herdr.space": "s1" } }), // not an agent, no agent parent
  ], SP, { now: NOW });
  assert.deepEqual(rows.map((r) => [r.address, r.depth, r.lead]), [
    ["po", 0, ""], ["l1", 1, "├"], ["w1", 2, "│└"], ["l2", 1, "└"], ["solo", 0, ""],
  ]);
  assert.ok(rows.every((r) => r.space === "s1"), "children take their root's space");
});

test("agentRows: 부모가 없거나 꺼진 자식은 루트가 된다", () => {
  const rows = agentRows([
    T({ address: "k", name: "lead-k", parent: "gone", labels: { "herdr.space": "s1" } }),
    T({ address: "dead", state: "exited", labels: { "herdr.space": "s1" } }),
    T({ address: "k2", name: "lead-k2", parent: "dead", labels: { "herdr.space": "s1" } }),
  ], SP, { now: NOW });
  assert.deepEqual(rows.map((r) => [r.address, r.depth]), [["k", 0], ["k2", 0]]);
});

test("agentRows: 빠진 필드에도 견디고, 스페이스를 못 찾으면 뺀다", () => {
  const rows = agentRows([null, {}, { address: "" }, { address: "x" }, T({ address: "y", labels: null, program: null, report: { app: "pi" }, where: "beta / t" })], SP, { now: NOW });
  assert.deepEqual(rows.map((r) => [r.address, r.label, r.status, r.space]), [["y", "y", "idle", "s2"]]);
});

test("agentRows: 스페이스는 라벨, agents(), 창의 탭, where 순서로 찾는다", () => {
  const rows = agentRows([
    T({ address: "p1", name: "a1" }),
    T({ address: "p2", name: "a2" }),
  ], SP, { now: NOW, agents: [{ address: "p1", space: "s2", since: NOW - 5 * 60000 }], panes: [{ pane: "x", terminal: "p2", tab: "tb1" }] });
  assert.deepEqual(rows.map((r) => [r.address, r.space, r.paneless]), [["p2", "s1", false], ["p1", "s2", false]]);
  assert.equal(rows[1].age, 5 * 60000);
});

test("agentRows: 창 없는 터미널은 paneless, panes를 모르면 null", () => {
  const terms = [T({ address: "q", status: "done", labels: { "herdr.space": "s1" } })];
  const known = agentRows(terms, SP, { now: NOW, panes: [] });
  assert.equal(known[0].paneless, true);
  assert.equal(known[0].status, "idle", "a paneless done is idle");
  const unknown = agentRows(terms, SP, { now: NOW });
  assert.equal(unknown[0].paneless, null);
  assert.equal(unknown[0].status, "done");
});

test("agentRows: 호출자의 이름, 계정, 에이전트 판정을 쓴다", () => {
  const rows = agentRows([T({ address: "z", name: "lead-z", program: { agent: false }, labels: { "herdr.space": "s1" } })], SP, {
    now: NOW, isAgent: (t) => t.name.startsWith("lead-"), label: (t) => `워커 ${t.name}`, acct: () => "work",
  });
  assert.deepEqual(rows.map((r) => [r.label, r.acct]), [["워커 lead-z", "work"]]);
});

test("agStatus: 상태 단어를 색 키로", () => {
  assert.equal(agStatus("working"), "working");
  assert.equal(agStatus("blocked"), "blocked");
  assert.equal(agStatus("error"), "blocked");
  assert.equal(agStatus("done"), "done");
  assert.equal(agStatus("done", true), "idle");
  assert.equal(agStatus("idle"), "idle");
  assert.equal(agStatus("unknown"), "idle");
  assert.equal(agStatus(undefined), "idle");
  assert.equal(AG_STATUS_LABEL.blocked, "기다림");
});

test("agAge: 짧은 나이", () => {
  assert.equal(agAge(null), "");
  assert.equal(agAge(-1), "");
  assert.equal(agAge(30000), "<1m");
  assert.equal(agAge(5 * 60000), "5m");
  assert.equal(agAge(3 * 3600000), "3h");
  assert.equal(agAge(50 * 3600000), "2d");
});

test("agStamps: 상태가 같으면 시각을 지키고, 바뀌면 새로 찍는다 (done은 idle과 같다)", () => {
  const a = agStamps(null, [{ address: "x", status: "working" }, { address: "y", status: "idle" }], 100);
  const b = agStamps(a, [{ address: "x", status: "working" }, { address: "y", status: "done" }, { address: "z", status: "idle" }], 200);
  assert.equal(b.get("x").at, 100);
  assert.equal(b.get("y").at, 100);
  assert.equal(b.get("z").at, 200);
  const c = agStamps(b, [{ address: "x", status: "blocked" }], 300);
  assert.equal(c.get("x").at, 300);
  assert.equal(c.has("y"), false);
  const rows = agentRows([T({ address: "x", status: "blocked", labels: { "herdr.space": "s1" } })], SP, { now: 900, stamps: c });
  assert.equal(rows[0].age, 600);
});

test("agenttree.js는 herdr 모듈을 불러오지 않는다", () => {
  const src = fs.readFileSync(new URL("../mods/inbox/agenttree.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /^\s*import\b/m);
});

test("agentRows: a worker's running subagents are rows right under it; agentSplit folds a quiet tree older than a day (never a hub)", () => {
  const terms = [
    T({ address: "t1", name: "hub", labels: { role: "po", "herdr.space": "s1" }, status: "idle" }),
    T({ address: "t2", name: "dev-1", parent: "t1", status: "working" }),
    T({ address: "t3", name: "old", labels: { "herdr.space": "s1" }, status: "idle" }),
  ];
  const stamps = new Map([["t1", { key: "idle", at: NOW - 3 * 86400000 }], ["t3", { key: "idle", at: NOW - 3 * 86400000 }]]);
  const rows = agentRows(terms, SP, { now: NOW, stamps, subs: (a) => (a === "t2" ? [{ id: "s9", label: "reviewer · 리뷰", started: NOW - 60000 }] : []) });
  assert.deepEqual(rows.map((r) => [r.address, r.depth, r.lead, r.sub ?? false]), [["t1", 0, "", false], ["t2", 1, "└", false], ["t2#sub:s9", 2, " └", true], ["t3", 0, "", false]]);
  assert.equal(rows[2].parent, "t2");
  const { rows: keep, old } = agentSplit(rows);
  assert.deepEqual(keep.map((r) => r.address), ["t1", "t2", "t2#sub:s9"]);
  assert.deepEqual(old.map((r) => r.address), ["t3"]);
});

test("agentRows: 코디네이터 행은 키 값 대신 채널 이름, 없으면 스페이스 이름, 같은 이름은 순번을 붙인다", () => {
  const hub = (address, space, key) => T({ address, name: `po-${key}`, labels: { role: "po", "herdr.space": space, po: key } });
  const names = { "ch-aaa": "디자인", "ch-bbb": "디자인" };
  const rows = agentRows([hub("h1", "s1", "ch-aaa"), hub("h2", "s1", "ch-bbb"), hub("h3", "s2", "ch-ccc")], SP, {
    now: NOW, isHub: (t) => t.labels.role === "po", label: () => "코디네이터", hubName: (t) => names[t.labels.po] ?? "",
  });
  assert.deepEqual(rows.map((r) => r.label), ["코디네이터 · 디자인", "코디네이터 · 디자인 2", "코디네이터 · beta"]);
  assert.ok(rows.every((r) => !r.label.includes("ch-")));
});

test("agentRows: 채널과 스페이스 이름이 모두 없으면 코디네이터만 보인다", () => {
  const sp = [{ id: "s1", index: 1, name: "", machine: null, tabs: [] }];
  const rows = agentRows([T({ address: "h", labels: { role: "po", "herdr.space": "s1" } })], sp, { now: NOW, isHub: () => true, label: () => "코디네이터", hubName: () => { throw new Error("x"); } });
  assert.equal(rows[0].label, "코디네이터");
});

test("hubChannelName: 이름 없이 옮겨진 채널(이름이 id나 po와 같음)은 빈 이름이라 스페이스 이름으로 넘어간다", () => {
  const channels = [
    { id: "ch-aaa", name: "디자인", po: "ch-aaa" },
    { id: "ch-bbb", name: "ch-bbb", po: "ch-bbb" },
    { id: "ch-ccc", name: "ch-ccc", po: "po-x" },
    { id: "ch-ddd", name: "지운 방", po: "ch-ddd", deleted: true },
  ];
  assert.equal(hubChannelName(channels, "ch-aaa", ""), "디자인");
  assert.equal(hubChannelName(channels, "", "ch-aaa"), "디자인");
  assert.equal(hubChannelName(channels, "ch-bbb", ""), "");
  assert.equal(hubChannelName(channels, "po-x", ""), "");
  assert.equal(hubChannelName(channels, "ch-ddd", ""), "");
  assert.equal(hubChannelName(null, "ch-aaa", "ch-aaa"), "");
  const rows = agentRows([T({ address: "h", labels: { role: "po", "herdr.space": "s1" } })], SP, { now: NOW, isHub: () => true, label: () => "코디네이터", hubName: () => hubChannelName(channels, "ch-bbb", "") });
  assert.equal(rows[0].label, "코디네이터 · alpha");
});

test("AI kind badge: agKind reads hc's agent value, the program name and the foreground argv; agBadge joins the label and the model without its effort; rows and subagent rows carry the kind", () => {
  assert.equal(agKind({ agent: "claude-code" }), "claude");
  assert.equal(agKind({ program: { name: "codex" } }), "codex");
  assert.equal(agKind({ foreground: { argv: ["node", "--x", "/opt/bin/agy"] } }), "antigravity");
  assert.equal(agKind({ foreground: { argv: ["vim", "claude"] } }), "");
  assert.equal(agBadge("claude", "Opus 5.5 · medium"), "Claude Opus 5.5");
  assert.equal(agBadge("antigravity", ""), "Agy");
  assert.equal(agBadge("", "x"), "");
  const terms = [{ address: "t1", name: "w-a", status: "working", state: "live", labels: { "herdr.space": "s1" }, agent: "codex", program: { agent: true } }];
  const rows = agentRows(terms, [{ id: "s1", name: "S", index: 0 }], { kind: agKind, model: () => "gpt-5.5", subs: () => [{ id: "a", label: "sub", started: 1 }] });
  assert.deepEqual(rows.map((r) => [r.kind, r.model]), [["codex", "gpt-5.5"], ["codex", ""]]);
});

test("agRunning: a coordinator or leader seat counts only while an AI is in the foreground; a bare shell is not running", () => {
  const shell = { agent: "zsh", foreground: { name: "zsh", argv: ["/bin/zsh", "-l"] }, labels: { role: "coordinator" } };
  const claude = { agent: "claude-code", foreground: { name: "claude.exe", argv: ["claude", "--model", "x"] }, labels: { role: "coordinator" } };
  assert.equal(agRunning(shell, true), false);
  assert.equal(agRunning(claude, true), true);
  assert.equal(agRunning({ ...shell, foreground: { name: "node", argv: ["node", "codex"] } }, true), true);
  assert.equal(agRunning(claude, false), false);
  assert.equal(agRunning({ program: { agent: true } }, false), true);
  assert.equal(agRunning({ report: { kind: "done" } }, false), true);
  const rows = agentRows([
    { address: "h1", state: "live", name: "po-ch-1", ...shell, labels: { role: "coordinator", "herdr.space": "s1" } },
    { address: "h2", state: "live", ...claude, labels: { role: "coordinator", "herdr.space": "s1" } },
  ], SP, { now: NOW, isAgent: (t) => agRunning(t, t.labels.role === "coordinator") });
  assert.deepEqual(rows.map((r) => r.address), ["h2"]);
});

test("#493 roomSubtitle: only the state now, live workers, same words as the phone", () => {
  assert.equal(roomSubtitle(11, 2), "작업 중 2 · 워커 11");
  assert.equal(roomSubtitle(11, 0), "워커 11");
  assert.equal(roomSubtitle(0, 0), "워커 없음");
  assert.equal(roomSubtitle(3, 9), "작업 중 3 · 워커 3", "working never exceeds the workers");
  assert.ok(roomSubtitle(99, 99).length <= 20);
});

test("#493 roomWorkers: a worker counts while a terminal of its name has a status; it works while that status is working", () => {
  const choices = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
  const terms = [{ name: "a", status: "working" }, { name: "b", status: "idle", state: "live" }, { name: "c", status: "" }, { name: "d", status: "working", state: "gone" }];
  assert.deepEqual(roomWorkers(choices, terms), { workers: 2, working: 1 });
  assert.deepEqual(roomWorkers(undefined, undefined), { workers: 0, working: 0 });
});
