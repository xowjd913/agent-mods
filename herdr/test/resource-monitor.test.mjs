// node --test herdr/test/resource-monitor.test.mjs
// main.js는 Herdr 전용 모듈(gpui-kit·herdr 등)을 불러오므로, 같은 이름의 빈 모듈로 바꿔서 순수 함수만 시험한다.
import { register } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

const stub = "export const View = class {}; export const div = () => ({}); export const svg = div; export const h_flex = div; export const v_flex = div;" +
  "export const theme = () => ({}); export const props = () => ({}); export const exec = async () => ({ code: 1 }); export const hc = exec;" +
  "export const terminals = () => []; export const shared = () => null; export const openOverlay = () => ''; export const closeOverlay = () => {};" +
  "export const window = () => ({}); export const checking = () => false;";
const hooks = `data:text/javascript,${encodeURIComponent(`
export async function resolve(s, c, n) { return ["gpui-kit","gpui-base","herdr"].includes(s) ? { url: "stub:" + s, shortCircuit: true } : n(s, c); }
export async function load(u, c, n) { return u.startsWith("stub:") ? { format: "module", source: ${JSON.stringify(stub)}, shortCircuit: true } : n(u, c); }
`)}`;
register(hooks);
const m = await import("../mods/resource-monitor/main.js");
const { parsePs, subtreeTotals, summarize, fmtMem, fmtCpu, refreshMs, isAiTerminal, termLabel, buildTerms, barText,
  total, splitWhere, shortLabel, groupSessions, parseMachine, cpuShare, memShare, fmtPct, cpuText, fmtTotalMem, fracPx } = m;

const P = (pid, ppid, cpu, rss, comm) => ({ pid, ppid, cpu, rss, comm });

test("parsePs: 열을 읽고 comm의 공백·빈 줄·깨진 줄을 처리한다", () => {
  const text = [
    "    1     0   0.1  13904 /sbin/launchd",
    "",
    " 4242   1 112.5 204800 /Applications/Herdr.app/Contents/MacOS/Herdr",
    "  77  4242   0.0   512 /Applications/Visual Studio Code.app/Contents/MacOS/Electron",
    "garbage line",
    "  88  1  x  10 foo",
    "  99  1  0.3  100",
  ].join("\n");
  assert.deepEqual(parsePs(text), [
    P(1, 0, 0.1, 13904, "/sbin/launchd"),
    P(4242, 1, 112.5, 204800, "/Applications/Herdr.app/Contents/MacOS/Herdr"),
    P(77, 4242, 0, 512, "/Applications/Visual Studio Code.app/Contents/MacOS/Electron"),
  ]);
  assert.deepEqual(parsePs(""), []);
  assert.deepEqual(parsePs(null), []);
});

test("subtreeTotals: 루트와 자손 전체를 더하고 없는 pid는 0", () => {
  const procs = [P(1, 0, 1, 10, "a"), P(2, 1, 2, 20, "b"), P(3, 2, 4, 40, "c"), P(4, 1, 8, 80, "d"), P(9, 0, 100, 1000, "x")];
  assert.deepEqual(subtreeTotals(procs, 2), { cpu: 6, rss: 60, count: 2 });
  assert.deepEqual(subtreeTotals(procs, 1), { cpu: 15, rss: 150, count: 4 });
  assert.deepEqual(subtreeTotals(procs, 555), { cpu: 0, rss: 0, count: 0 });
});

test("subtreeTotals: ppid 순환이 있어도 끝난다", () => {
  const procs = [P(1, 2, 1, 1, "a"), P(2, 1, 1, 1, "b")];
  assert.equal(subtreeTotals(procs, 1).count, 2);
});

const procs = [
  P(100, 1, 3, 150000, "/Applications/Herdr.app/Contents/MacOS/Herdr"),
  P(101, 1, 1, 50000, "/Applications/Herdr Core.app/Contents/MacOS/herdr-core"),
  P(102, 1, 1, 9, "/Users/x/.local/bin/herdr-core"),
  P(103, 1, 50, 9999, "/Applications/Herdr Helper.app/Contents/MacOS/other"), // 이름이 정확히 Herdr가 아니다
  P(200, 101, 0.5, 1000, "-zsh"),            // t1 셸
  P(201, 200, 30, 2000000, "claude"),         // t1 안의 AI
  P(202, 201, 8, 100000, "node"),
  P(300, 101, 0.1, 800, "-zsh"),              // t2 일반 셸
  P(301, 300, 2, 4000, "vim"),
  P(400, 101, 20, 500000, "codex"),           // t3 codex
];

test("summarize: Herdr 묶음은 기본 이름이 Herdr·herdr-core인 프로세스만(자손 제외)", () => {
  const s = summarize(procs, []);
  assert.deepEqual(s.herdr, { cpu: 5, rss: 200009 });
  assert.deepEqual(s.ai, { cpu: 0, rss: 0, count: 0 });
  assert.deepEqual(s.sessions, []);
});

test("summarize: AI와 기타 터미널을 가르고 cpu 큰 순으로 정렬한다", () => {
  const terms = [
    { address: "t2", label: "plain", ai: false, pid: 300 },
    { address: "t1", label: "claude 세션", ai: true, pid: 200 },
    { address: "t3", label: "codex", ai: true, pid: 400 },
    { address: "gone", label: "끝난 것", ai: true, pid: 99999 },
  ];
  const s = summarize(procs, terms);
  assert.deepEqual(s.ai, { cpu: 38.5 + 20, rss: 2101000 + 500000, count: 2 });
  assert.deepEqual(s.other, { cpu: 2.1, rss: 4800, count: 1 });
  assert.deepEqual(s.sessions.map((x) => x.address), ["t1", "t3", "t2"]);
  assert.deepEqual(s.sessions[0], { address: "t1", label: "claude 세션", cpu: 38.5, rss: 2101000, ai: true, short: "claude 세션", space: "", spaceName: "", parent: null });
});

test("summarize: 한 프로세스는 두 번 세지 않는다(중첩된 터미널)", () => {
  const terms = [
    { address: "outer", label: "o", ai: true, pid: 200 },
    { address: "inner", label: "i", ai: true, pid: 201 },
  ];
  const s = summarize(procs, terms);
  assert.equal(s.ai.cpu, 38.5);
  assert.equal(s.ai.rss, 2101000);
  assert.equal(s.ai.count, 1);
  assert.deepEqual(s.sessions.map((x) => x.address), ["outer"]); // 안쪽은 셀 게 남지 않아 목록에서 빠진다
});

test("summarize: 터미널 안에서 돈 Herdr 프로세스는 Herdr 쪽에만 센다", () => {
  const ps = [P(1, 0, 5, 100, "/x/herdr-core"), P(2, 1, 1, 10, "zsh"), P(3, 2, 7, 70, "/Applications/Herdr.app/Contents/MacOS/Herdr")];
  const s = summarize(ps, [{ address: "t", label: "t", ai: false, pid: 2 }]);
  assert.deepEqual(s.herdr, { cpu: 12, rss: 170 });
  assert.deepEqual(s.other, { cpu: 1, rss: 10, count: 1 });
});

test("fmtMem: MB는 정수, 1024MB부터는 소수 한 자리 GB", () => {
  assert.equal(fmtMem(0), "0MB");
  assert.equal(fmtMem(512 * 1024), "512MB");
  assert.equal(fmtMem(1023 * 1024), "1023MB");
  assert.equal(fmtMem(1024 * 1024), "1.0GB");
  assert.equal(fmtMem(2.1 * 1024 * 1024), "2.1GB");
  assert.equal(fmtMem(1023.8 * 1024), "1.0GB");
  assert.equal(fmtMem(NaN), "0MB");
});

test("fmtCpu: 정수 퍼센트(100을 넘을 수 있다)", () => {
  assert.equal(fmtCpu(38.4), "38%");
  assert.equal(fmtCpu(38.5), "39%");
  assert.equal(fmtCpu(0), "0%");
  assert.equal(fmtCpu(412.2), "412%");
  assert.equal(fmtCpu(undefined), "0%");
});

test("refreshMs: 5·10·30·60초만 받고 나머지는 10초", () => {
  assert.equal(refreshMs(5), 5000);
  assert.equal(refreshMs(10), 10000);
  assert.equal(refreshMs(30), 30000);
  assert.equal(refreshMs(60), 60000);
  assert.equal(refreshMs("30"), 30000);
  for (const v of [undefined, null, 0, 7, -5, "abc", "", NaN, 600, {}]) assert.equal(refreshMs(v), 10000);
});

test("isAiTerminal: program.agent를 먼저 따르고, 없으면 셸이 아닌 agent·report.app·app 이름이면 AI", () => {
  // terminals() 기록 모양: program 표가 agent 여부를 알려 준다
  assert.equal(isAiTerminal({ agent: undefined, program: { key: "claude", agent: true, shell: false } }), true);
  assert.equal(isAiTerminal({ program: { key: "shell", agent: false, shell: true } }), false);
  assert.equal(isAiTerminal({ agent: "nvim", program: { agent: false } }), false);
  // program이 없을 때(hc ls 모양)
  assert.equal(isAiTerminal({ agent: "claude-code" }), true);
  assert.equal(isAiTerminal({ agent: "codex" }), true);
  for (const a of ["zsh", "bash", "sh", "fish", "pwsh", "nu"]) assert.equal(isAiTerminal({ agent: a }), false);
  assert.equal(isAiTerminal({}), false);
  assert.equal(isAiTerminal({ app: "pi" }), true);
  assert.equal(isAiTerminal({ report: { app: "claude-code" } }), true);
});

test("termLabel: name, where, labels.where, 제목, 주소 순", () => {
  assert.equal(termLabel({ name: "lead-x", where: "w", address: "t1" }), "lead-x");
  assert.equal(termLabel({ name: null, where: "repo / PO", address: "t1" }), "repo / PO");
  assert.equal(termLabel({ name: null, labels: { where: "herdr-mods / PO · herdr-mods" }, title: "x", address: "t1" }), "herdr-mods / PO · herdr-mods");
  assert.equal(termLabel({ name: null, title: "PO leader", address: "t1" }), "PO leader");
  assert.equal(termLabel({ address: "t1" }), "t1");
});

test("buildTerms: terminals() 기록의 pid를 쓰고, 원격·live 아님·pid 없음은 뺀다", () => {
  const list = [
    { address: "t1", pid: 10, program: { agent: true }, name: "a", state: "live", parent: "t0", labels: { "herdr.space": "sp1", where: "Proj / 리더" } },
    { address: "m/t2", pid: 11, program: { agent: true }, state: "live" },
    { address: "t3", pid: 12, program: { agent: false }, state: "finished" },
    { address: "t4", pid: 13, program: { agent: false }, labels: { where: "w" }, state: "live" },
    { address: "t5", program: { agent: false }, state: "live" },
  ];
  assert.deepEqual(buildTerms(list), [
    { address: "t1", label: "a", ai: true, pid: 10, short: "a", space: "sp1", spaceName: "Proj", parent: "t0" },
    { address: "t4", label: "w", ai: false, pid: 13, short: "w", space: "", spaceName: "", parent: null },
  ]);
});

const D = { herdr: { cpu: 3.2, rss: 210 * 1024 }, ai: { cpu: 38.4, rss: 2.1 * 1024 * 1024, count: 4 }, other: { cpu: 0.4, rss: 90 * 1024, count: 1 }, sessions: [] };
const MACH = { cores: 14, memKb: 24 * 1024 * 1024 };

test("total: Herdr·AI·기타 터미널을 더한다", () => {
  assert.deepEqual(total(D), { cpu: 3.2 + 38.4 + 0.4, rss: 210 * 1024 + 2.1 * 1024 * 1024 + 90 * 1024 });
});

test("barText: 합계를 PC 전체 대비로, PC를 모르면 코어 하나 기준", () => {
  assert.equal(barText(D, MACH), "합계 CPU 3.0% · 메모리 2.4GB (10%) · AI 4");
  assert.equal(barText(D, null), "합계 CPU 42% · 메모리 2.4GB · AI 4");
  assert.equal(barText(null, MACH), "—");
});

test("parseMachine: sysctl 두 줄(코어 수, 바이트)", () => {
  assert.deepEqual(parseMachine("14\n25769803776\n"), { cores: 14, memKb: 25165824 });
  for (const v of ["", null, "abc", "14", "0\n100", "14\n-1", "1.5\n100"]) assert.equal(parseMachine(v), null);
});

test("cpuShare·memShare·cpuText: PC 전체 대비 비율", () => {
  assert.equal(cpuShare(140, MACH), 10);
  assert.equal(cpuShare(140, null), null);
  assert.equal(memShare(12 * 1024 * 1024, MACH), 50);
  assert.equal(memShare(1, {}), null);
  assert.equal(cpuText(116, MACH), "8.3%");
  assert.equal(cpuText(116, null), "116%");
});

test("fmtPct: 10 미만은 소수 한 자리, 0에 가까우면 0%, 모르면 —", () => {
  assert.equal(fmtPct(8.28), "8.3%");
  assert.equal(fmtPct(9.96), "10%");
  assert.equal(fmtPct(18.4), "18%");
  assert.equal(fmtPct(0.04), "0%");
  assert.equal(fmtPct(0), "0%");
  assert.equal(fmtPct(null), "—");
  assert.equal(fmtPct(NaN), "—");
});

test("fmtTotalMem·fracPx", () => {
  assert.equal(fmtTotalMem(25165824), "24GB");
  assert.equal(fracPx(0, 100), 0);
  assert.equal(fracPx(0.001, 100), 1);
  assert.equal(fracPx(0.5, 100), 50);
  assert.equal(fracPx(3, 100), 100);
  assert.equal(fracPx(NaN, 100), 0);
});

test("splitWhere·shortLabel: 스페이스 이름과 나머지", () => {
  assert.deepEqual(splitWhere("Mascoz / PO · Mascoz"), { space: "Mascoz", rest: "PO · Mascoz" });
  assert.deepEqual(splitWhere("plain"), { space: "", rest: "plain" });
  assert.deepEqual(splitWhere(null), { space: "", rest: "" });
  assert.equal(shortLabel({ name: "lead-x", labels: { where: "A / B" } }), "lead-x");
  assert.equal(shortLabel({ labels: { where: "A / PO · A" } }), "PO · A");
  assert.equal(shortLabel({ title: "t", address: "t9" }), "t");
  assert.equal(shortLabel({ address: "t9" }), "t9");
});

const S = (address, rss, o = {}) => ({ address, label: address, short: address, cpu: rss / 10, rss, ai: true, space: "", spaceName: "", parent: null, ...o });

test("groupSessions: 리더는 PO 묶음에서 PO 바로 아래, 묶음은 메모리 큰 순", () => {
  const sessions = [
    S("po1", 100, { space: "spA", spaceName: "Alpha" }),
    S("lead1", 300, { parent: "po1" }),               // 스페이스를 몰라도 부모 묶음에 든다
    S("lead2", 50, { parent: "po1", space: "spA" }),
    S("po2", 900, { space: "spB", spaceName: "Beta" }),
    S("solo", 10),                                     // 스페이스·부모 없음: 자기 주소로 묶는다
    S("shell", 5000, { ai: false, space: "spA" }),     // AI 아님: 묶지 않는다
  ];
  const g = groupSessions(sessions);
  assert.deepEqual(g.map((x) => [x.key, x.name, x.rss]), [["spB", "Beta", 900], ["spA", "Alpha", 450], ["solo", "solo", 10]]);
  assert.deepEqual(g[1].items.map((s) => [s.address, s.child]), [["po1", false], ["lead1", true], ["lead2", true]]);
  assert.equal(g[1].cpu, 45);
});

test("groupSessions: 부모가 목록에 없거나 순환이어도 한 번씩만 놓인다", () => {
  const g1 = groupSessions([S("lead", 10, { parent: "gone", space: "sp", spaceName: "P" })]);
  assert.deepEqual(g1[0].items.map((s) => [s.address, s.child]), [["lead", false]]);
  const g2 = groupSessions([S("a", 10, { parent: "b" }), S("b", 20, { parent: "a" })]);
  assert.equal(g2.reduce((n, x) => n + x.items.length, 0), 2);
  assert.deepEqual(groupSessions([]), []);
  assert.deepEqual(groupSessions(null), []);
});
