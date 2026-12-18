// 사용량 패널의 Codex·Antigravity 카드(usage-status/agent-usage.cjs). 실행: node --test herdr/test/agent-usage.test.cjs
// 진짜 ~/.codex·agy는 쓰지 않는다. 임시 HOME과 가짜 실행기만 쓴다.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const A = require("../mods/usage-status/agent-usage.cjs");
const AA = require("../agent-account/agent-account.cjs");

const NOW = Date.parse("2026-12-18T03:00:00Z");
const sec = (iso) => Date.parse(iso) / 1000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "herdr-au-"));
const tc = (ts, rl) => JSON.stringify({ timestamp: ts, type: "event_msg", payload: { type: "token_count", info: null, rate_limits: rl } });
function session(dir, day, name, lines) {
  const d = path.join(dir, "sessions", ...day.split("-"));
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `rollout-${name}.jsonl`), lines.join("\n") + "\n");
}

test("codex: 세션 기록의 마지막 rate_limits를 5시간·주간 행으로 바꾸고, 지난 초기화는 0%로 본다", () => {
  const rl = { primary: { used_percent: 41.6, window_minutes: 300, resets_at: sec("2026-12-18T05:00:00Z") }, secondary: { used_percent: 12, window_minutes: 10080, resets_at: sec("2026-12-20T00:00:00Z") }, plan_type: "plus" };
  const text = [tc("2026-12-18T02:00:00Z", { primary: { used_percent: 1, window_minutes: 300 } }), '{"type":"response_item"}', tc("2026-12-18T02:50:00Z", rl), '{"type":"event_msg","payload":{"type":"agent_message"}}'].join("\n");
  const f = A.lastRateLimits(text);
  assert.equal(f.at, Date.parse("2026-12-18T02:50:00Z"));
  const c = A.codexCard({ id: null, label: "기본 계정", selected: false }, true, f, NOW);
  assert.equal(c.plan, "Plus");
  assert.deepEqual(c.rows, [{ name: "세션 (5시간)", short: "5h", percent: 42, resetsAt: Date.parse("2026-12-18T05:00:00Z") }, { name: "주간", short: "7d", percent: 12, resetsAt: Date.parse("2026-12-20T00:00:00Z") }]);
  assert.deepEqual(A.codexRow({ used_percent: 90, window_minutes: 300, resets_at: sec("2026-12-18T01:00:00Z") }, "x", 0, NOW), { name: "세션 (5시간)", short: "5h", percent: 0, resetsAt: 0, reset: true });
  assert.equal(A.codexRow({ used_percent: 5, window_minutes: 300, resets_in_seconds: 600 }, "x", NOW, NOW).resetsAt, NOW + 600000, "older Codex: seconds from the event");
  assert.equal(A.lastRateLimits('{"x":1}\nnot json "rate_limits"'), null);
  assert.deepEqual([300, 10080, 1440, 120, 45, 0, NaN].map(A.windowShort), ["5h", "7d", "1d", "2h", "45m", "", ""]);
});

test("codex: 기본 계정과 저장소의 계정마다 카드를 만들고, 기록이 없거나 로그아웃이면 안내만 둔다", () => {
  const home = tmp(), inbox = path.join(home, ".herdr-inbox");
  fs.mkdirSync(inbox, { recursive: true });
  const work = path.join(home, ".codex-accounts", "work-1a2b3c");
  fs.writeFileSync(path.join(inbox, "codex-accounts.json"), JSON.stringify({ accounts: [{ id: "work-1a2b3c", label: "회사", dir: work }, { id: "bad", label: "밖", dir: "/etc" }, { id: "nolog-1", label: "새 계정", dir: path.join(home, ".codex-accounts", "nolog-1") }], selected: "work-1a2b3c" }));
  fs.writeFileSync(path.join(inbox, "codex-accounts-cache.json"), JSON.stringify({ default: { loggedIn: true, at: 1 }, "nolog-1": { loggedIn: false, at: 1 } }));
  session(path.join(home, ".codex"), "2026-12-17", "a", [tc("2026-12-17T10:00:00Z", { primary: { used_percent: 70, window_minutes: 300, resets_at: sec("2026-12-18T06:00:00Z") } })]);
  session(path.join(home, ".codex"), "2026-12-18", "b", ['{"type":"session_meta"}']);
  session(work, "2026-12-18", "c", [tc("2026-12-18T02:00:00Z", { primary: { used_percent: 3, window_minutes: 300, resets_at: sec("2026-12-18T06:00:00Z") }, secondary: { used_percent: 20, window_minutes: 10080, resets_at: sec("2026-12-24T00:00:00Z") } })]);
  const cards = A.codexCards({}, home, NOW);
  assert.deepEqual(cards.map((c) => [c.key, c.label, c.selected, c.loggedIn]), [["codex-default", "기본 계정", false, true], ["codex-work-1a2b3c", "회사", true, null], ["codex-nolog-1", "새 계정", false, false]]);
  assert.deepEqual(cards[0].rows.map((r) => r.percent), [70], "an older file is read when the newest has no rate_limits");
  assert.deepEqual(cards[1].rows.map((r) => r.name), ["세션 (5시간)", "주간"]);
  assert.match(cards[2].note, /로그인되지 않은/);
  assert.deepEqual(cards.map((c) => c.dirs), [[path.join(home, ".codex")], [work], [path.join(home, ".codex-accounts", "nolog-1")]], "each card names its account folders (the channel line picks its coordinator's)");
  assert.deepEqual(A.codexCards({}, tmp(), NOW), [], "no ~/.codex and no store: no Codex card");
});

test("antigravity: agy usage --json의 행을 이름·사용률(남은 비율은 뒤집음)·초기화 시각으로 읽고, 켜졌을 때만 5분에 한 번 실행한다", () => {
  const body = { quotas: [{ modelGroup: "Gemini Pro", limit: "5h", remainingFraction: 0.75, resetTime: "2026-12-18T05:00:00Z" }, { modelGroup: "Claude", limit: "weekly", usedPercent: 30 }] };
  assert.deepEqual(A.agyRows(body), [{ name: "Gemini Pro · 5h", percent: 25, resetsAt: Date.parse("2026-12-18T05:00:00Z") }, { name: "Claude · weekly", percent: 30, resetsAt: 0 }]);
  assert.deepEqual(A.agyRows({ gemini_flash: { remainingPercent: 90 } }).map((r) => [r.name, r.percent]), [["gemini_flash", 10]], "a keyed object takes its key as the name");
  const home = tmp(), inbox = path.join(home, ".herdr-inbox");
  fs.mkdirSync(inbox, { recursive: true });
  assert.equal(A.agyCard({}, home, {}, NOW), null, "never signed in through the panel and never fetched: no card");
  fs.writeFileSync(path.join(inbox, "antigravity-accounts-cache.json"), JSON.stringify({ default: { loggedIn: true, at: 1 } }));
  let runs = 0;
  const run = (bin, args) => { runs++; assert.deepEqual([bin, ...args], ["agy", "usage", "--json"]); return { status: 0, stdout: JSON.stringify(body), stderr: "" }; };
  const off = A.agyCard({}, home, { run }, NOW);
  assert.equal(runs, 0);
  assert.equal(off.loggedIn, true);
  assert.match(off.note, /상세 조회를 켜면/);
  assert.equal(A.agyCard({}, home, { fetch: true, run }, NOW).rows.length, 2);
  A.agyCard({}, home, { fetch: true, run }, NOW + 60000);
  assert.equal(runs, 1, "cached for 5 minutes");
  A.agyCard({}, home, { fetch: true, force: true, run }, NOW + 60000);
  assert.equal(runs, 2, "다시 읽기 forces it");
  const bad = A.agyCard({}, home, { fetch: true, force: true, run: () => ({ status: 1, stdout: "", stderr: "not available with API key" }) }, NOW);
  assert.match(bad.note, /API 키/);
  assert.equal(JSON.stringify(JSON.parse(fs.readFileSync(path.join(inbox, "antigravity-usage.json"), "utf8"))).includes("token"), false);
});

test("인박스 패널 배선: 패널이 agent-usage.cjs를 읽고 Codex·Antigravity 카드를 Claude 카드 뒤에 그린다", () => {
  const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(MAIN, /mods\/usage-status\/agent-usage\.cjs`, \.\.\.\(on \? \["--agy"\] : \[\]\)/);
  assert.match(MAIN, /p\.cards\.map\(\(cd\) => this\.usageCard\(t, cd, now\)\), \.\.\.\(p\.agents \?\? \[\]\)\.map\(\(cd\) => this\.agentUsageCard\(t, cd, now\)\)/);
  assert.match(MAIN, /id\("usage-cards"\)\.absolute\(\)\.inset_0\(\)\.overflow_y_scroll\(\)\.gap\(10\)\.when\(Boolean\(this\.usageScroll\), \(el\) => el\.track_scroll\(this\.usageScroll\)\)/, "a plain scroll area filling its holder, its scroll kept across redraws");
  assert.match(MAIN, /div\(\)\.flex_1\(\)\.min_h\(0\)\.relative\(\)\n\s*\.child\(v_flex\(\)\.id\("usage-cards"\)/, "the holder takes the panel's height left over");
  assert.match(MAIN, /Scrollbar\.vertical\("usage-cards"\)\.absolute\(\)\.inset_0\(\)/);
  assert.match(MAIN, /id\("usage-panel"\)[^\n]*\.h\(fz\(USAGE_PANEL_H\)\)\.max_h_full\(\)/, "the panel has a definite height, so the holder has one");
  assert.doesNotMatch(MAIN, /id\("usage-cards"\)[^\n]*overflow_y_scrollbar/, "overflow_y_scrollbar wraps the element and its sizing never reaches the layout");
  assert.match(MAIN, /this\.usageScroll = ScrollHandle\.new\(\)/);
  assert.doesNotMatch(MAIN, /id\("usage-panel-layer"\)\.on_scroll_wheel/, "the panel does not swallow the wheel (it stopped the chat behind from scrolling too)");
  assert.match(MAIN, /const p = this\.usageP, open = !p\?\.folded\?\.\[key\];/, "every card starts open");
  assert.match(MAIN, /const h = this\.usageHead\(t, card\.key, head, /);
  assert.match(MAIN, /const h = this\.usageHead\(t, cd\.key, head, /);
});

test("인박스 패널: 접힌 카드 한 줄 요약", () => {
  const I = require("../mods/inbox/inbox.cjs");
  assert.equal(I.usageFoldText([{ name: "세션", percent: 3 }, { name: "주간", percent: 54 }]), "세션 3% · 주간 54%");
  assert.equal(I.usageFoldText([], "로그인됨"), "로그인됨");
  assert.equal(I.usageFoldText(undefined), "");
});

const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
function codexAuth(dir, acct, user) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { account_id: acct, id_token: jwt({ sub: "s", "https://api.openai.com/auth": { chatgpt_user_id: user } }), access_token: "secret-a" } }));
}

test("codex: 같은 ChatGPT 계정에 로그인된 폴더들은 카드 하나로 합치고 이름을 함께 보인다", () => {
  const home = tmp(), inbox = path.join(home, ".herdr-inbox");
  fs.mkdirSync(inbox, { recursive: true });
  const dirs = ["a1", "a2"].map((id) => path.join(home, ".codex-accounts", id));
  fs.writeFileSync(path.join(inbox, "codex-accounts.json"), JSON.stringify({ accounts: [{ id: "a1", label: "개인", dir: dirs[0] }, { id: "a2", label: "회사", dir: dirs[1] }], selected: "a1" }));
  codexAuth(path.join(home, ".codex"), "acct-1", "user-1");
  codexAuth(dirs[0], "acct-1", "user-1");
  codexAuth(dirs[1], "acct-2", "user-2");
  session(dirs[0], "2026-12-18", "x", [tc("2026-12-18T02:00:00Z", { primary: { used_percent: 10, window_minutes: 300 } })]);
  session(path.join(home, ".codex"), "2026-12-18", "y", [tc("2026-12-18T01:00:00Z", { primary: { used_percent: 3, window_minutes: 300 } })]);
  assert.equal(A.codexIdentity(dirs[0]), A.codexIdentity(path.join(home, ".codex")));
  assert.equal(A.codexIdentity(dirs[0]).includes("secret"), false, "no token in the identity");
  assert.equal(A.codexIdentity(path.join(home, "none")), "");
  const cards = A.codexCards({ HERDR_INBOX_DIR: inbox }, home, NOW);
  assert.deepEqual(cards.map((c) => c.label), ["기본 계정 · 개인", "회사"]);
  assert.equal(cards[0].selected, true);
  assert.equal(cards[0].rows[0].percent, 10, "the newest numbers of the merged folders");
  assert.equal(cards[1].selected, false);
  const l = AA.list(AA.makeCtx({ home, env: { HERDR_INBOX_DIR: inbox } }), AA.SPECS.codex);
  assert.deepEqual(l.accounts.map((a) => a.sameAs ?? null), [null, "기본 계정", null], "the settings warn about the same login twice");
  assert.equal(AA.codexIdentity(dirs[1]), A.codexIdentity(dirs[1]));
});

test("antigravity: agy 1.6 usage --json의 groups·buckets를 그룹 · 기간 행으로 읽는다", () => {
  const body = { status: "SUCCESS", usage: { input_tokens: 0 }, command: { name: "usage", data: { description: "d", groups: [{ name: "Gemini Models", description: "x", buckets: [{ id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.7745, reset_time: "2026-12-25T00:17:21Z" }] }] } } };
  assert.deepEqual(A.agyGroupRows(body), [{ name: "Gemini Models · 주간", short: "주간", percent: 23, resetsAt: Date.parse("2026-12-25T00:17:21Z") }]);
  assert.deepEqual(A.agyFetch({}, () => ({ status: 0, stdout: JSON.stringify(body), stderr: "" })).rows, A.agyGroupRows(body));
  assert.equal(A.agyRows(body).length, 1, "the generic walk reaches the bucket depth too");
});
