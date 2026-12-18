// node --test herdr/test/usage-status.test.mjs
// main.js는 Herdr 전용 모듈(gpui-kit·herdr 등)을 불러오므로, 같은 이름의 빈 모듈로 바꿔서 순수 함수만 시험한다.
import { register } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const stub = "export const View = class {}; export const div = () => ({}); export const svg = div; export const h_flex = div;" +
  "export const spaces = () => []; export const agents = () => []; export const theme = () => ({}); export const run = () => {};" +
  "export const window = () => ({}); export const keys = () => []; export const home = () => ''; export const readTextFile = async () => ''; export const exec = async () => ({ code: 0, stdout: '' }); export const appHome = () => '';";
const hooks = `data:text/javascript,${encodeURIComponent(`
export async function resolve(s, c, n) { return ["gpui-kit","gpui-base","herdr"].includes(s) ? { url: "stub:" + s, shortCircuit: true } : n(s, c); }
export async function load(u, c, n) { return u.startsWith("stub:") ? { format: "module", source: ${JSON.stringify(stub)}, shortCircuit: true } : n(u, c); }
`)}`;
register(hooks);
const { parseUsage, usageState, unknownHint, fillWidth, codexSegments, codexTip } = await import("../mods/usage-status/main.js");

const NOW = Date.parse("2026-11-17T05:10:00Z");
const file = (limits, updatedAt = "2026-11-17T05:05:00Z") => JSON.stringify({ updatedAt, limits });

test("fillWidth: 비율만큼 폭을 채운다", () => {
  assert.equal(fillWidth(50, 40), 20);
  assert.equal(fillWidth(100, 40), 40);
  assert.equal(fillWidth(0, 40), 0);
});

test("fillWidth: 0보다 크면 최소 폭, 100 초과·음수·NaN은 track을 넘지 않는다", () => {
  assert.equal(fillWidth(1, 40), 2);
  assert.equal(fillWidth(250, 40), 40);
  assert.equal(fillWidth(-5, 40), 0);
  assert.equal(fillWidth(NaN, 40), 0);
  assert.ok(fillWidth(30) > 0 && fillWidth(30) < fillWidth(100));
});

test("parseUsage: 5h·7d 행을 반올림해서 돌려준다", () => {
  const rows = parseUsage(file([{ kind: "five_hour", percentUsed: 7.4 }, { kind: "seven_day", percentUsed: 19.6 }, { kind: "spend_limit", percentUsed: 3 }]), NOW);
  assert.deepEqual(rows, [{ label: "5h", percent: 7 }, { label: "7d", percent: 20 }]);
});

test("parseUsage: 없음·깨진 JSON·오래됨·빈 한도는 null(Unknown)", () => {
  assert.equal(parseUsage(null, NOW), null);
  assert.equal(parseUsage("{oops", NOW), null);
  assert.equal(parseUsage(file([{ kind: "five_hour", percentUsed: 7 }], "2026-11-17T04:50:00Z"), NOW), null);
  assert.equal(parseUsage(file([]), NOW), null);
  assert.equal(parseUsage(file([{ kind: "five_hour", percentUsed: "x" }]), NOW), null);
});

// 받은편지함(대화) 머리줄이 같은 파일을 읽는 복사본은 이 모드의 parseUsage와 같은 행을 돌려줘야 한다(리셋 시각 resetsAt만 더 있다).
test("parseUsage: 받은편지함 복사본과 같은 행을 돌려준다", () => {
  const inbox = createRequire(import.meta.url)("../mods/inbox/inbox.cjs");
  const strip = (rows) => rows && rows.map(({ label, percent }) => ({ label, percent }));
  const cases = [
    file([{ kind: "five_hour", percentUsed: 7.4, resetsAt: "2026-11-17T09:00:00Z" }, { kind: "seven_day", percentUsed: 19.6 }, { kind: "spend_limit", percentUsed: 3 }]),
    file([{ kind: "five_hour", percentUsed: 7 }], "2026-11-17T04:50:00Z"),
    file([]), file([{ kind: "five_hour", percentUsed: "x" }]), "{oops", null, "",
  ];
  for (const raw of cases) assert.deepEqual(strip(inbox.parseUsage(raw, NOW)), parseUsage(raw, NOW));
});

test("usageState: Unknown의 이유를 missing·invalid·stale로 가른다", () => {
  assert.deepEqual(usageState(null, NOW), { state: "missing" });
  assert.deepEqual(usageState("", NOW), { state: "missing" });
  assert.deepEqual(usageState("{oops", NOW), { state: "invalid" });
  assert.deepEqual(usageState(file([]), NOW), { state: "invalid" });
  assert.deepEqual(usageState(JSON.stringify({ limits: [] }), NOW), { state: "invalid" });
  assert.deepEqual(usageState(file([{ kind: "five_hour", percentUsed: 7 }], "2026-11-17T04:50:00Z"), NOW), { state: "stale", staleMin: 20 });
  assert.deepEqual(usageState(file([{ kind: "five_hour", percentUsed: 7.4 }]), NOW), { rows: [{ label: "5h", percent: 7 }] });
});

test("unknownHint: 파일이 없으면 기록기를 켜는 법을, 오래됐으면 지난 분을 알려 주고, 나머지는 비워 둔다", () => {
  assert.match(unknownHint({ state: "missing" }), /--statusline/);
  assert.equal(unknownHint({ state: "stale", staleMin: 20 }), "stale 20m");
  assert.equal(unknownHint({ state: "invalid" }), "");
  assert.equal(unknownHint({ rows: [] }), "");
});

// #206: every Claude account on the bottom bar
const us = await import("../mods/usage-status/main.js");
const H = "/Users/u";
const STORE = JSON.stringify({ selected: "acct-b", accounts: [
  { id: "acct-b", label: "개인", dir: `${H}/.claude-accounts/acct-b` }, { id: "evil", label: "x", dir: "/tmp/x" }] });

test("#206 accountList·loginMap: 받은편지함 복사본과 같은 결과, 계정이 없으면 [](예전 한 계정 모양)", () => {
  const inbox = createRequire(import.meta.url)("../mods/inbox/inbox.cjs");
  for (const s of ["", "{bad", JSON.stringify({ accounts: [] }), STORE, JSON.stringify({ accounts: [{ id: "a1", label: "A", dir: `${H}/.claude-accounts/a1` }] })])
    assert.deepEqual(us.accountList(s, H), inbox.usageAccounts(s, H));
  assert.deepEqual(us.accountList("", H), []);
  const c = JSON.stringify({ default: { loggedIn: true }, "acct-b": { loggedIn: false } });
  assert.deepEqual(us.loginMap(c), inbox.usageLogins(c));
});

test("#206 accountSegment·segmentText: 상태와 글이 받은편지함 usageSegText와 같다", () => {
  const inbox = createRequire(import.meta.url)("../mods/inbox/inbox.cjs");
  const raw = JSON.stringify({ updatedAt: "2026-11-17T05:05:00Z", limits: [
    { kind: "five_hour", percentUsed: 2, resetsAt: "2026-11-17T07:25:00Z" }, { kind: "seven_day", percentUsed: 25 }] });
  const accts = us.accountList(STORE, H);
  const logins = { "acct-b": false };
  for (const [a, r, l] of [[accts[0], raw, logins], [accts[1], null, logins], [accts[1], null, {}], [accts[1], raw, logins]]) {
    const seg = us.accountSegment(a, r, l, NOW);
    assert.equal(us.segmentText(seg), inbox.usageSegText(inbox.usageSegment(a, r, l, NOW)));
  }
  assert.equal(us.segmentText(us.accountSegment(accts[0], raw, logins, NOW)), "기본 5h 2%·7d 25%");
  assert.equal(us.segmentText(us.accountSegment(accts[1], null, logins, NOW)), "개인 로그인 필요");
  assert.equal(us.segmentText(us.accountSegment(accts[1], null, {}, NOW)), "개인 사용률 없음");
  const tip = us.segmentsTip([us.accountSegment(accts[0], raw, logins, NOW), us.accountSegment(accts[1], null, {}, NOW)], NOW).split("\n");
  assert.equal(tip[0], "기본 계정: 5h 2% · 7d 25% · 5h 초기화까지 2시간 15분 — ~/.claude/usage-limits.json");
  assert.equal(tip[1], "개인(새 세션에 사용): 사용률을 알 수 없습니다: 이 계정 세션이 아직 기록하지 않았거나 10분 넘게 갱신되지 않았습니다 — ~/.claude-accounts/acct-b/usage-limits.json");
});

test("#206 usageView: 계정이 없으면 예전 그리기 그대로, 있으면 계정별 숫자 줄", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../mods/usage-status/main.js", import.meta.url), "utf8");
  assert.match(src, /usageView\(t\) \{\n\s*if \(this\.segs\?\.length\) return this\.accountsView\(t\);\n\s*const row = h_flex\(\)\.gap\(8\)/);
  assert.match(src, /this\.segs = \[\];/);
  assert.doesNotMatch(src.slice(src.indexOf("accountsView(t) {"), src.indexOf("usageView(t) {")), /fillWidth|bar\(/);
});

test("codexSegments: agent-usage.cjs 답에서 숫자가 있는 Codex 카드만 5h·7d 짧은 이름으로 고른다", () => {
  const out = JSON.stringify({ cards: [
    { kind: "codex", label: "기본 계정", selected: true, plan: "Plus", rows: [{ name: "세션 (5시간)", short: "5h", percent: 5, resetsAt: NOW + 3600000 }, { name: "주간", short: "7d", percent: 3, resetsAt: 0 }] },
    { kind: "codex", label: "회사", selected: false, rows: [], note: "로그인되지 않은 계정입니다." },
    { kind: "antigravity", label: "", rows: [{ name: "Gemini Models · 주간", short: "주간", percent: 23 }] },
  ] });
  const segs = codexSegments(out);
  assert.equal(segs.length, 1);
  assert.deepEqual(segs[0].rows, [{ label: "5h", percent: 5 }, { label: "7d", percent: 3 }]);
  assert.equal(segs[0].selected, true);
  assert.match(codexTip(segs, NOW), /^Codex 기본 계정 \(Plus\): 5h 5% · 7d 3% · 5h 초기화까지 1시간 — Codex 마지막 응답 기준$/);
  assert.deepEqual(codexSegments("not json"), []);
  assert.deepEqual(codexSegments(JSON.stringify({ cards: [] })), []);
});
