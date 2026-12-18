// 사용량 패널: 기록기 병합(여러 세션이 한 파일을 쓸 때), 선택형 상세 조회(usage-detail.cjs), 인박스 패널 파싱. 실행: node --test herdr/test/usage-panel.test.cjs
// 진짜 ~/.claude·Keychain·네트워크는 쓰지 않는다. 임시 폴더와 가짜 fetch/로그인만 쓴다.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const W = require("../mods/usage-status/usage-writer.cjs");
const D = require("../mods/usage-status/usage-detail.cjs");
const I = require("../mods/inbox/inbox.cjs");

const NOW = Date.parse("2026-12-17T03:00:00Z");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "herdr-up-"));
const lim = (kind, percentUsed, resetsAt) => ({ kind, percentUsed, ...(resetsAt ? { resetsAt } : {}) });

test("mergeUsage: 새 페이로드에 없는 5h는 초기화 전까지 남기고, 같은 창은 큰 값, 더 늦은 창은 새 값을 쓴다", () => {
  const prev = { updatedAt: "x", limits: [lim("five_hour", 3, "2026-12-17T08:00:00.000Z"), lim("seven_day", 29, "2026-12-21T13:00:00.000Z")], detail: { plan: "Team 5x" } };
  const idle = { limits: [lim("seven_day", 0, "2026-12-21T13:00:00.000Z")] };
  const m = W.mergeUsage(prev, idle, NOW);
  assert.deepEqual(m.limits, [lim("five_hour", 3, "2026-12-17T08:00:00.000Z"), lim("seven_day", 29, "2026-12-21T13:00:00.000Z")]);
  assert.deepEqual(m.detail, { plan: "Team 5x" }, "detail is kept");
  const newer = W.mergeUsage(prev, { limits: [lim("five_hour", 1, "2026-12-17T13:00:00.000Z")] }, NOW);
  assert.equal(newer.limits[0].percentUsed, 1);
  const expired = W.mergeUsage({ limits: [lim("five_hour", 50, "2026-12-17T02:00:00.000Z")] }, { limits: [lim("seven_day", 5, "2026-12-21T13:00:00.000Z")] }, NOW);
  assert.deepEqual(expired.limits.map((l) => l.kind), ["seven_day"], "a reset window is dropped");
  assert.deepEqual(W.mergeUsage(null, idle, NOW).limits, idle.limits);
});

test("usage-detail: 응답을 5h·7d, 모델별, 추가 사용량(센트→달러)으로 바꾸고 플랜 이름을 만든다", () => {
  const a = D.parseAnswer({
    five_hour: { utilization: 3.2, resets_at: "2026-12-17T08:00:00Z" },
    seven_day: { utilization: 29, resets_at: "2026-12-21T13:00:00Z" },
    seven_day_opus: null,
    seven_day_overage_included: { utilization: 0, resets_at: "2026-12-21T13:00:00Z" },
    seven_day_oauth_apps: { utilization: 9 },
    extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 4998, utilization: 99.96 },
  }, NOW);
  assert.deepEqual(a.limits, [lim("five_hour", 3, "2026-12-17T08:00:00.000Z"), lim("seven_day", 29, "2026-12-21T13:00:00.000Z")]);
  assert.deepEqual(a.detail.models, [{ name: "Fable", percentUsed: 0, resetsAt: "2026-12-21T13:00:00.000Z" }]);
  assert.deepEqual(a.detail.extra, { enabled: true, usedUsd: 49.98, limitUsd: 50, percentUsed: 100, currency: "USD" });
  assert.equal(D.planName({ subscriptionType: "team", rateLimitTier: "default_claude_max_5x" }), "Team 5x");
  assert.equal(D.planName({ subscriptionType: "pro" }), "Pro");
  assert.equal(D.planName(null), null);
});

test("usage-detail: 아직 안 쓴 모델 한도(utilization 없음, 초기화 시각만)는 0%로, 중첩 모양과 omelette 키도 Fable 행으로 보이고, 키 모양만 남긴다", () => {
  const r = "2026-12-21T13:00:00Z";
  const a = D.parseAnswer({ seven_day: { utilization: 30, resets_at: r }, seven_day_omelette: { utilization: null, resets_at: r }, seven_day_cowork: { utilization: 1, resets_at: r }, seven_day_opus: null }, NOW);
  assert.deepEqual(a.detail.models, [{ name: "Fable", percentUsed: 0, resetsAt: "2026-12-21T13:00:00.000Z" }]);
  assert.deepEqual(a.detail.shape, { seven_day: "window", seven_day_omelette: "window", seven_day_cowork: "window", seven_day_opus: "null" });
  const n = D.parseAnswer({ seven_day_models: { fable: { utilization: 0, resets_at: r }, sonnet: { utilization: 4 } } }, NOW);
  assert.deepEqual(n.detail.models.map((m) => [m.name, m.percentUsed]), [["Fable", 0], ["Sonnet", 4]]);
  assert.equal(n.detail.shape.seven_day_models, "object(fable,sonnet)");
  assert.deepEqual(D.parseAnswer({ seven_day_fable: { utilization: null, resets_at: null } }, NOW).detail.models, [], "nothing to show");
});

test("usage-detail: CLAUDE_CONFIG_DIR가 기본 폴더(~/.claude)면 접미사 없는 Keychain 항목을 먼저 읽고, 다른 계정 폴더는 그 폴더 항목만 읽는다", () => {
  const home = "/Users/me", crypto = require("node:crypto");
  const suf = (d) => `Claude Code-credentials-${crypto.createHash("sha256").update(d).digest("hex").slice(0, 8)}`;
  assert.deepEqual(D.keychainServices({}, home), ["Claude Code-credentials"]);
  assert.deepEqual(D.keychainServices({ CLAUDE_CONFIG_DIR: "/Users/me/.claude" }, home), ["Claude Code-credentials", suf("/Users/me/.claude")]);
  assert.deepEqual(D.keychainServices({ CLAUDE_CONFIG_DIR: "/Users/me/.claude-accounts/a" }, home), [suf("/Users/me/.claude-accounts/a")]);
  const asked = [];
  const items = { "Claude Code-credentials": JSON.stringify({ claudeAiOauth: { accessToken: "T", subscriptionType: "team" } }), [suf("/Users/me/.claude")]: JSON.stringify({ mcpOAuth: {} }) };
  const run = (_cmd, args) => { const s = args[args.indexOf("-s") + 1]; asked.push(s); if (!(s in items)) throw new Error("no item"); return items[s]; };
  assert.equal(D.readLogin({ CLAUDE_CONFIG_DIR: "/Users/me/.claude" }, home, run, "darwin")?.accessToken, "T");
  delete items["Claude Code-credentials"];
  assert.equal(D.readLogin({ CLAUDE_CONFIG_DIR: "/Users/me/.claude" }, "/nonexistent-home", run, "darwin"), null, "an item without claudeAiOauth is not a login");
  assert.equal(D.readLogin({ CLAUDE_CONFIG_DIR: "/Users/me/.claude-accounts/a" }, home, () => { throw new Error("x"); }, "darwin"), null);
});

test("usage-detail: fetchOnce는 가짜 로그인·fetch로 파일에 detail을 합치고, 토큰은 파일에 남기지 않는다", async () => {
  const home = tmp(), env = {};
  fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@b.c", accountUuid: "u" } }));
  let sent = null;
  const out = await D.fetchOnce(env, home, {
    readLogin: () => ({ accessToken: "SECRET", subscriptionType: "team", rateLimitTier: "default_claude_max_5x" }),
    fetch: async (url, o) => { sent = { url, auth: o.headers.Authorization }; return { ok: true, status: 200, json: async () => ({ five_hour: { utilization: 3, resets_at: new Date(Date.now() + 3600e3).toISOString() }, seven_day: { utilization: 29 } }) }; },
  });
  assert.equal(sent.url, "https://api.anthropic.com/api/oauth/usage");
  assert.equal(sent.auth, "Bearer SECRET");
  assert.equal(out.detail.plan, "Team 5x");
  assert.equal(out.detail.account, "a@b.c");
  const text = fs.readFileSync(path.join(home, ".claude", "usage-limits.json"), "utf8");
  assert.doesNotMatch(text, /SECRET/);
  assert.deepEqual(JSON.parse(text).limits.map((l) => [l.kind, l.percentUsed]), [["five_hour", 3], ["seven_day", 29]]);
  const exp = await D.fetchOnce(env, home, { readLogin: () => ({ accessToken: "x" }), fetch: async () => ({ ok: false, status: 401 }) });
  assert.equal(exp.detail.error, "token");
  assert.equal(exp.detail.account, "a@b.c");
  const none = await D.fetchOnce(env, home, { readLogin: () => null, fetch: async () => { throw new Error("must not fetch"); } });
  assert.equal(none.detail.error, "login");
});

test("usage-detail: kick은 켜져 있고 5분이 지났을 때만 한 번 띄우고, 잠금 파일로 겹쳐 띄우지 않는다", () => {
  const home = tmp(), env = { home };
  const calls = [];
  const start = (...a) => { calls.push(a); return { unref() {} }; };
  assert.equal(D.kick(null, env, NOW, start), false, "off by default");
  D.setEnabled(true, home);
  assert.equal(D.enabled(home), true);
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  assert.equal(D.kick({ detail: { fetchedAt: new Date(Date.now() - 60e3).toISOString() } }, env, Date.now(), start), false, "fetched a minute ago");
  assert.equal(D.kick(null, env, Date.now(), start), true);
  assert.deepEqual(calls[0][1].slice(-1), ["--fetch"]);
  assert.equal(D.kick(null, env, Date.now(), start), false, "lock held");
  D.setEnabled(false, home);
  assert.equal(D.enabled(home), false);
});

test("usage-writer: 상세 조회가 꺼져 있으면 기록기는 아무것도 띄우지 않고 병합만 한다", () => {
  const home = tmp(), cfg = path.join(home, "acct");
  const payload = (five) => JSON.stringify({ rate_limits: { ...(five ? { five_hour: { used_percentage: 4, resets_at: Math.floor(Date.now() / 1000) + 3600 } } : {}), seven_day: { used_percentage: 30, resets_at: Math.floor(Date.now() / 1000) + 86400 } } });
  W.main([], payload(true), { home, CLAUDE_CONFIG_DIR: cfg });
  W.main([], payload(false), { home, CLAUDE_CONFIG_DIR: cfg });
  const f = JSON.parse(fs.readFileSync(path.join(cfg, "usage-limits.json"), "utf8"));
  assert.deepEqual(f.limits.map((l) => l.kind), ["five_hour", "seven_day"]);
  assert.equal(fs.existsSync(path.join(cfg, "usage-limits.json.detail-lock")), false);
});

test("인박스 패널: usageDetail·usageWith5h·시각·금액 표시", () => {
  const now = new Date(2026, 11, 17, 12, 13).getTime();
  const raw = JSON.stringify({
    updatedAt: new Date(now - 60e3).toISOString(),
    limits: [lim("seven_day", 29, new Date(2026, 11, 21, 22, 0).toISOString())],
    detail: { plan: "Team 5x", account: "a@b.c", models: [{ name: "Fable", percentUsed: 0, resetsAt: new Date(2026, 11, 21, 22, 0).toISOString() }], extra: { enabled: true, usedUsd: 49.98, limitUsd: 50, percentUsed: 100 }, fetchedAt: new Date(now).toISOString() },
  });
  const d = I.usageDetail(raw, now);
  assert.deepEqual(d.rows.map((r) => [r.name, r.percent]), [["주간", 29]]);
  assert.deepEqual(d.models.map((r) => [r.name, r.percent]), [["Weekly · Fable", 0]]);
  assert.equal(d.plan, "Team 5x");
  assert.equal(d.account, "a@b.c");
  assert.equal(I.usageMoney(d.extra), "US$49.98 / US$50.00");
  assert.equal(I.usageMoney({ used: 3 }), "US$3.00");
  assert.equal(I.usageDetail("{bad", now), null);
  assert.equal(I.usageClock(new Date(2026, 11, 17, 17, 0).getTime(), now), "오후 5:00");
  assert.equal(I.usageClock(new Date(2026, 11, 21, 22, 0).getTime(), now), "월 오후 10:00");
  assert.equal(I.usageClock(new Date(2026, 11, 18, 0, 5).getTime(), now), "금 오전 12:05");
  assert.equal(I.usageResetText(new Date(2026, 11, 17, 17, 0).getTime(), now), "4시간 47분 후 재설정 · 오후 5:00");
  const rows = I.parseUsage(raw, now);
  assert.deepEqual(I.usageWith5h(rows).map((r) => r.label), ["5h", "7d"]);
  assert.equal(I.usageWith5h(rows)[0].percent, 0);
  assert.equal(I.usageWith5h(null), null);
  assert.equal(I.usageWith5h(undefined), undefined);
});

test("인박스 패널 배선: 사용률 줄을 누르면 패널이 열리고, Esc로 닫히며, 상세 켜기는 usage-detail.cjs를 실행한다", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.equal((src.match(/on_click\(\(_e, c\) => this\.openUsagePanel\(c\)\)/g) ?? []).length, 3, "the Claude line, the all-accounts line and the Codex/Antigravity line");
  assert.equal((src.match(/\.when\(Boolean\(this\.usageP\), \(el\) => el\.child\(this\.usagePanel\(t\)\)\)/g) ?? []).length, 2);
  assert.match(src, /else if \(this\.usageP\) this\.usageP = null;/);
  assert.match(src, /mods\/usage-status\/usage-detail\.cjs`, on \? "--enable" : "--disable"\]/);
});

test("usage-detail: --dir는 ~/.claude(접미사 없는 기본)나 ~/.claude-accounts/<id>만 받아 그 폴더로 조회한다", () => {
  const home = "/Users/me";
  assert.deepEqual(D.envForDir("/Users/me/.claude-accounts/acct-1", { A: "1", CLAUDE_CONFIG_DIR: "/x" }, home), { A: "1", CLAUDE_CONFIG_DIR: "/Users/me/.claude-accounts/acct-1" });
  assert.deepEqual(D.envForDir("/Users/me/.claude", { CLAUDE_CONFIG_DIR: "/x" }, home), {});
  assert.equal(D.envForDir("/etc", {}, home), null);
  assert.equal(D.envForDir("/Users/me/.claude-accounts/../x", {}, home), null);
});

test("채널 사용량 줄: Codex·Antigravity 코디네이터 방은 그 에이전트의 카드와 행을 고른다", () => {
  assert.equal(I.roomAgentKind({ agent: "codex" }), "codex");
  assert.equal(I.roomAgentKind({ agent: "", program: { name: "/usr/local/bin/agy" } }), "antigravity");
  assert.equal(I.roomAgentKind({ agent: "claude-code" }), "claude");
  const cards = [
    { kind: "codex", title: "Codex", label: "기본 계정", selected: false, plan: "Plus", dirs: ["/h/.codex"], at: 1, rows: [{ name: "세션 (5시간)", short: "5h", percent: 5, resetsAt: 0 }, { name: "주간", short: "7d", percent: 3, resetsAt: 0 }] },
    { kind: "codex", title: "Codex", label: "회사", selected: true, dirs: ["/h/.codex-accounts/w-1", "/h/.codex-accounts/w-2"], rows: [{ name: "세션 (5시간)", short: "5h", percent: 40 }] },
    { kind: "antigravity", title: "Antigravity", label: "", rows: [{ name: "a · 주간", short: "주간", percent: 1 }, { name: "b", percent: 2 }, { name: "c", percent: 3 }, { name: "d", percent: 4 }] },
  ];
  assert.equal(I.agentUsageCard(cards, "codex", null, "/h/").label, "기본 계정", "no account folder: the default ~/.codex");
  assert.equal(I.agentUsageCard(cards, "codex", "/h/.codex-accounts/w-2", "/h").label, "회사", "a folder merged into a shared card");
  assert.equal(I.agentUsageCard(cards, "codex", "/h/.codex-accounts/x", "/h").label, "회사", "an unknown folder: the one new sessions use");
  assert.equal(I.agentUsageCard([], "codex", null, "/h"), null);
  assert.deepEqual(I.agentUsageRows(cards[0]), [{ label: "5h", percent: 5, resetsAt: 0 }, { label: "7d", percent: 3, resetsAt: 0 }]);
  assert.deepEqual(I.agentUsageRows(I.agentUsageCard(cards, "antigravity")).map((r) => r.label), ["주간", "b", "c"]);
  assert.match(I.agentUsageTip(cards[0], I.agentUsageRows(cards[0]), 2), /^Codex 기본 계정 · Plus: 초기화 시각 정보가 없습니다 \(.+ 마지막 응답 기준\)$/);
  assert.equal(I.agentUsageTip({ title: "Codex", label: "새", rows: [], note: "로그인되지 않은 계정입니다." }, [], 0), "Codex 새: 로그인되지 않은 계정입니다.");
  assert.match(I.agentUsageTip(null, [], 0), /알 수 없습니다/);
});

test("채널 사용량 줄 배선: Codex·Antigravity 방은 null 대신 그 에이전트 줄을 그리고, agent-usage.cjs는 그런 방이 있을 때만 돈다", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(src, /if \(room && !roomShowsUsage\(room\)\) return this\.agentUsageLine\(t, room\);/);
  assert.match(src, /loadUsage\(cx\) \{\n\s*this\.loadAgentUsage\(cx\);/);
  const fn = src.slice(src.indexOf("  loadAgentUsage(cx) {"), src.indexOf("  agentUsageLine(t, term) {"));
  assert.match(fn, /if \(!rooms\.length \|\| this\.agentUsageBusy\) return;/);
  assert.match(fn, /mods\/usage-status\/agent-usage\.cjs`\]/);
  assert.doesNotMatch(fn, /--agy|--force/, "never runs agy usage from the header");
});
