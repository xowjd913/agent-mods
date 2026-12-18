"use strict";
// The desk's multi-agent features on the phone: a worker's subagent bubbles (#442), the AI kind badge (#448), Codex / Antigravity usage cards (#446),
// and the agent CLI choice and accounts (#441).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const bridge = require("../bridge/bridge.cjs");
const chat = () => import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
const APP = fs.readFileSync(path.join(__dirname, "../pwa/app.js"), "utf8");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "herdr-multi-"));
const line = (o) => JSON.stringify({ v: 1, leader: "dev-7", ...o });

test("bridge: a worker's sub / subfill / subrx lines become records of that worker, bad ones are dropped, none notifies", () => {
  const f = { agent: "dev-7" };
  const ask = bridge.toRecord(f, line({ ts: "2026-01-01T09:07:00.123Z", kind: "sub", ref: "a1", from: "dev-7", to: "리뷰어", type: "general-purpose", text: "**PR 리뷰**" }));
  assert.deepEqual(ask, { agent: "dev-7", file: "agent", rec: { ts: "2026-01-01T09:07:00.123Z", kind: "sub", ref: "a1", from: "dev-7", to: "리뷰어", type: "general-purpose", body: "**PR 리뷰**", ask: true } });
  const ans = bridge.toRecord(f, line({ ts: "2026-01-01T09:08:00Z", kind: "sub", ref: "a1", from: "리뷰어", to: "dev-7", type: "general-purpose", text: "지적 2건" }));
  assert.equal(ans.rec.ask, undefined);
  assert.equal(bridge.toRecord(f, line({ ts: "2026-01-01T09:07:00.4Z", kind: "subfill", ref: "a1", text: "긴 지시" })).rec.body, "긴 지시");
  assert.deepEqual(bridge.toRecord(f, line({ ts: "2026-01-01T09:07:00Z", kind: "subrx", ref: "a1", on: "ask", by: "리뷰어", emoji: "👀", op: "add" })).rec, { ts: "2026-01-01T09:07:00Z", kind: "subrx", ref: "a1", by: "리뷰어", emoji: "👀", op: "add", on: "ask" });
  for (const bad of [{ kind: "sub", ref: "../x", from: "a", text: "t" }, { kind: "sub", ref: "a1", from: "", text: "t" }, { kind: "subrx", ref: "a1", emoji: "🔥", op: "add" }, { kind: "subrx", ref: "a1", emoji: "👀", op: "toggle" }, { kind: "sub", ref: "a1", from: "a", text: "t", ts: "nope" }])
    assert.equal(bridge.toRecord(f, line({ ts: "2026-01-01T09:07:00Z", ...bad })), null, JSON.stringify(bad));
  const fresh = { ...ask, rec: { ...ask.rec, ts: new Date().toISOString() } };
  assert.equal(bridge.shouldNotify(fresh, Date.now(), true), false); // not even with every report loud
});

test("bridge: many subagent lines never push a worker's reports out of the starting backlog", () => {
  const dir = tmp(), rows = [];
  for (let i = 0; i < 5; i++) rows.push(JSON.stringify({ v: 1, ts: `2026-01-01T08:0${i}:00Z`, kind: "start", title: `보고 ${i}` }));
  for (let i = 0; i < 200; i++) rows.push(line({ ts: new Date(Date.parse("2026-01-01T09:00:00Z") + i * 1000).toISOString(), kind: "sub", ref: `r${i}`, from: "dev-7", to: "구현", text: `일 ${i}` }));
  fs.writeFileSync(path.join(dir, "dev-7.jsonl"), rows.join("\n") + "\n");
  const recs = new bridge.Tail(dir).init();
  assert.equal(recs.filter((r) => r.rec.kind === "start").length, 5);
  assert.ok(recs.filter((r) => r.rec.kind === "sub").length > 0);
});

test("bridge: live state names the AI of each terminal and its model badge", () => {
  const terms = [
    { address: "t1", name: "hub", status: "working", agent: "codex" },
    { address: "t2", name: "dev-a", status: "idle", foreground: { name: "agy", argv: ["agy"] } },
    { address: "t3", name: "dev-b", status: "idle" },
  ];
  const out = bridge.liveState(terms, { leaders: ["dev-a", "dev-b"], hubs: { main: "t1" }, models: { t1: "gpt-5.5 · high", t2: 7 } });
  assert.equal(out["po:main"].k, "codex");
  assert.equal(out["po:main"].md, "gpt-5.5 · high");
  assert.equal(out["dev-a"].k, "antigravity");
  assert.equal(out["dev-a"].md, undefined);
  assert.equal(out["dev-b"].k, undefined);
});

test("bridge: {t:\"agents\"} reads and saves agent-cli.json and drives the accounts through the CLIs, refusing bad input", async () => {
  const calls = [], hcCalls = [];
  const run = async (args) => {
    calls.push(args.slice(1));
    const [cmd, a, b] = args.slice(1);
    if (cmd === "get") return { ok: true, store: { v: 1 }, effective: { coordinator: { program: "claude" } } };
    if (cmd === "kinds") return { ok: true, kinds: [{ id: "codex", label: "Codex", models: ["gpt-5.5"], efforts: ["low"], permModes: ["auto"], secret: 1 }] };
    if (cmd === "set") return JSON.parse(a).worker?.program === "nope" ? { ok: false, error: "프로그램 오류" } : { ok: true, store: { v: 1, worker: JSON.parse(a).worker }, effective: {} };
    if (a === "list") return { ok: true, multi: cmd === "codex", accounts: [{ id: null, label: "기본 계정", selected: true, status: { loggedIn: true, authMethod: "chatgpt", at: 1 } }, { id: "work", label: "회사", status: null }] };
    if (a === "login" && b === "status") return { state: "waiting", terminal: "t9", url: "https://auth.example/device", screen: "CODE-1234", token: "x" };
    if (a === "login" && b === "start") return { ok: true, login: { state: "starting", terminal: "t9" } };
    return { ok: true };
  };
  const hc = async (args) => { hcCalls.push(args); return { code: 0 }; };
  const g = await bridge.agentsAnswer({ op: "get" }, { run, hc });
  assert.equal(g.ok, true);
  assert.deepEqual(g.kinds[0].models, ["gpt-5.5"]);
  assert.equal(g.kinds[0].secret, undefined);
  assert.deepEqual(g.accts.codex.accounts[0].status, { loggedIn: true, method: "chatgpt" });
  assert.equal(g.login.antigravity.url, "https://auth.example/device");
  assert.equal(g.login.antigravity.terminal, undefined); // the phone never needs the terminal
  assert.equal(g.login.antigravity.token, undefined);
  const s = await bridge.agentsAnswer({ op: "set", patch: { worker: { program: "codex", effort: "low" } } }, { run, hc });
  assert.equal(s.ok, true);
  assert.deepEqual(JSON.parse(calls.at(-1)[1]), { worker: { program: "codex", effort: "low" } });
  assert.equal((await bridge.agentsAnswer({ op: "set", patch: { worker: { program: "nope" } } }, { run, hc })).msg, "프로그램 오류");
  const cs = await bridge.agentsAnswer({ op: "set", patch: { channel: "ch-a1", coordinator: null, worker: { program: "codex" } } }, { run, hc }); // one channel's own roles; null = back to the default
  assert.equal(cs.ok, true);
  assert.deepEqual(JSON.parse(calls.at(-1)[1]), { channel: "ch-a1", coordinator: null, worker: { program: "codex" } });
  await bridge.agentsAnswer({ op: "set", patch: { reviewer: { program: "antigravity", effort: "high" } } }, { run, hc }); // the reviewer passes like the worker
  assert.deepEqual(JSON.parse(calls.at(-1)[1]), { reviewer: { program: "antigravity", effort: "high" } });
  await bridge.agentsAnswer({ op: "set", patch: { channel: "ch-a1", reviewer: null } }, { run, hc });
  assert.deepEqual(JSON.parse(calls.at(-1)[1]), { channel: "ch-a1", reviewer: null });
  for (const p of [{ coordinator: null }, { reviewer: null }, { reviewer: { model: 3 } }, { channel: "../x", worker: { program: "codex" } }, { channel: "ch-a1" }, { channel: 3, worker: {} }])
    assert.equal((await bridge.agentsAnswer({ op: "set", patch: p }, { run, hc })).ok, false, JSON.stringify(p));
  for (const bad of [{ op: "set", patch: [] }, { op: "set", patch: { worker: { model: "a\u0001" } } }, { op: "set", patch: { worker: { model: 3 } } }, { op: "set", patch: {} },
    { op: "acct", kind: "claude", cmd: "list" }, { op: "acct", kind: "codex", cmd: "select", id: "../x" }, { op: "acct", kind: "codex", cmd: "add", label: "" },
    { op: "acct", kind: "antigravity", cmd: "code", code: "a b; rm" }, { op: "acct", kind: "codex", cmd: "logout" }, { op: "nope" }])
    assert.equal((await bridge.agentsAnswer(bad, { run, hc })).ok, false, JSON.stringify(bad));
  calls.length = 0;
  await bridge.agentsAnswer({ op: "acct", kind: "codex", cmd: "login", id: "work" }, { run, hc });
  assert.deepEqual(calls[0], ["codex", "login", "start", "--id", "work", "--device"]); // the code login only: a browser on the Mac is no use to a phone
  const c = await bridge.agentsAnswer({ op: "acct", kind: "antigravity", cmd: "code", code: " 4/0AbC-dEf_123 " }, { run, hc });
  assert.equal(c.ok, true);
  assert.deepEqual(hcCalls.at(-1), ["send", "--json", "--force", "--", "t9", "4/0AbC-dEf_123"]);
});

test("bridge: the usage frame carries the Codex / Antigravity cards (file reads only)", () => {
  const home = tmp(), codex = path.join(home, ".codex", "sessions", "2026", "01", "01");
  fs.mkdirSync(codex, { recursive: true });
  fs.writeFileSync(path.join(codex, "rollout-1.jsonl"), JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { primary: { used_percent: 42, window_minutes: 300 }, plan_type: "plus" } } }) + "\n");
  const prev = process.env.HERDR_INBOX_DIR; process.env.HERDR_INBOX_DIR = path.join(home, ".herdr-inbox");
  try {
    const cards = bridge.agentUsage(home);
    const cx = cards.find((x) => x.kind === "codex");
    assert.ok(cx, JSON.stringify(cards));
    assert.equal(cx.rows[0]?.percent, 42);
  } finally { if (prev === undefined) delete process.env.HERDR_INBOX_DIR; else process.env.HERDR_INBOX_DIR = prev; }
  assert.match(fs.readFileSync(path.join(__dirname, "../bridge/bridge.cjs"), "utf8"), /send\(\{ t: "usage", list, agents, at/);
});

test("phone: subagent bubbles take the longer subfill and the reactions left on, and stay out of reports", async () => {
  const { subBubbles, SUB_REC_KINDS } = await chat();
  const recs = [
    { kind: "sub", ref: "a1", at: 1, from: "dev-7", to: "리뷰어", body: "PR 리뷰", ask: true },
    { kind: "subfill", ref: "a1", at: 2, body: "PR 리뷰\n전체 지시문" },
    { kind: "subrx", ref: "a1", at: 3, by: "리뷰어", emoji: "👀", op: "add" },
    { kind: "subrx", ref: "a1", at: 9, by: "리뷰어", emoji: "👀", op: "clear" },
    { kind: "subrx", ref: "a1", at: 9, by: "리뷰어", emoji: "✅", op: "add" },
    { kind: "sub", ref: "a1", at: 9, from: "리뷰어", to: "dev-7", type: "general-purpose", body: "지적 2건" },
    { kind: "sub", ref: "a1", at: 9, from: "리뷰어", to: "dev-7", body: "지적 2건" }, // the same bubble again (a resync)
  ];
  const b = subBubbles(recs, "dev-7");
  assert.equal(b.length, 2);
  assert.equal(b[0].body, "PR 리뷰\n전체 지시문");
  assert.deepEqual(b[0].rx, [{ emoji: "✅", by: "리뷰어" }]);
  assert.equal(b[1].ask, false);
  assert.ok(["sub", "subfill", "subrx"].every((k) => SUB_REC_KINDS.has(k)));
  assert.match(APP, /if \(SUB_REC_KINDS\.has\(r\.kind\)\) \{[^\n]*continue; \}/); // derive keeps them out of L.recs (reports, unread, last line)
  assert.match(APP, /subBubbles\(L\.subs, name\)/);
});

test("phone #482: notes and coordinator bubbles, reactions on the reply, the agents' report reactions", async () => {
  const { subBubbles, reportRx, SUB_RX_TIP } = await chat();
  const recs = [
    { kind: "sub", ref: "a1", at: 1, from: "dev-7", to: "리뷰어", body: "PR 리뷰", ask: true },
    { kind: "subrx", ref: "a1", on: "ask", at: 2, by: "리뷰어", emoji: "🔧", op: "add" },
    { kind: "sub", ref: "a1", at: 2, from: "리뷰어", to: "dev-7", body: "지적 1건" },
    { kind: "subrx", ref: "a1", on: "reply", at: 2, by: "dev-7", emoji: "👀", op: "add" },
    { kind: "sub", ref: "n3", at: 3, from: "dev-7", to: "", type: "note", body: "지적 1 반영", ask: true },
    { kind: "sub", ref: "c4", at: 4, from: "코디네이터", to: "dev-7", type: "hc", body: "리뷰 결과" },
    { kind: "subrx", ref: "c4", on: "ask", at: 4, by: "dev-7", emoji: "👀", op: "add" },
    { kind: "subrx", ref: "a1", on: "reply", at: 5, by: "dev-7", emoji: "👀", op: "clear" },
    { kind: "subrx", ref: "a1", on: "reply", at: 5, by: "dev-7", emoji: "✅", op: "add" },
    { kind: "subrx", ref: "1000", on: "report", at: 6, by: "리뷰어", emoji: "👍", op: "add" },
    { kind: "subrx", ref: "1000", on: "report", at: 7, by: "코디네이터", emoji: "🎉", op: "add" },
  ];
  const b = subBubbles(recs, "dev-7");
  assert.deepEqual(b.map((x) => [x.from, x.type, x.rx.map((r) => r.emoji).join("")]), [["dev-7", "", "🔧"], ["리뷰어", "", "✅"], ["dev-7", "note", ""], ["코디네이터", "hc", "👀"]]);
  assert.deepEqual([...reportRx(recs)], [["1000", [{ emoji: "👍", by: "리뷰어" }, { emoji: "🎉", by: "코디네이터" }]]]);
  assert.equal(SUB_RX_TIP["🔧"], "고칠 점 있음");
  assert.match(APP, /agRx = \(r\) => agentChips\(rrx\.get\(String\(r\.at\)\), name\)/);
  assert.match(APP, /to = b\.type === "note" \? "" :/);
});

test("phone #482: an ask shows its Korean task name (late subfill too) and folds the English prompt; the bridge keeps desc", async () => {
  const { subBubbles, askView } = await chat();
  const recs = [
    { kind: "sub", ref: "a1", at: 1, from: "dev-7", to: "general-purpose", type: "general-purpose", body: "You are a read-only code reviewer.\nRead the diff.", ask: true },
    { kind: "subfill", ref: "a1", at: 2, desc: "리뷰: #482 PR #483", to: "리뷰어" },
    { kind: "sub", ref: "a1", at: 3, from: "리뷰어", to: "dev-7", body: "지적 없음" },
    { kind: "sub", ref: "a2", at: 4, from: "dev-7", to: "Explore", body: "Find the log files.", ask: true },
  ];
  const b = subBubbles(recs.slice(1), "dev-7");
  assert.equal(b[0].from, "리뷰어", "a cut backlog (no ask line) keeps the answer an answer");
  const all = subBubbles(recs, "dev-7");
  assert.deepEqual(all.map((x) => [x.title ?? "", x.to]), [["#482 PR #483", "리뷰어"], ["", "dev-7"], ["Find the log files.", "Explore"]]);
  assert.equal(all[0].body, "You are a read-only code reviewer.\nRead the diff.");
  assert.deepEqual(askView("**조사: 로그**\nFind.", ""), { title: "로그", text: "Find.", role: "조사" });
  const f = { agent: "dev-7", file: "agent" };
  const line = (o) => JSON.stringify({ v: 1, leader: "dev-7", ...o });
  assert.deepEqual(bridge.toRecord(f, line({ ts: "2026-01-01T09:07:00Z", kind: "subfill", ref: "a1", desc: "리뷰: #482", to: "리뷰어" })).rec, { ts: "2026-01-01T09:07:00Z", kind: "subfill", ref: "a1", desc: "리뷰: #482", to: "리뷰어" });
  assert.match(APP, /if \(b\.title\) content\.append\(subAsk\(b,/);
  assert.match(APP, /"지시문 보기"/);
  assert.match(APP, /const av = avatar\(b\.ask \? worker : coord \? "코디네이터" :/, "review #487: the coordinator bubble has the coordinator's avatar and colour");
});

test("phone: kind badge, worker counts, usage cards and the agent CLI requests", async () => {
  const { kindBadge, kindCounts, cleanAgentUsage, roleSummary, acctState } = await chat();
  assert.equal(kindBadge("claude", "Opus 5.5 · medium"), "Claude Opus 5.5");
  assert.equal(kindBadge("antigravity", ""), "Agy");
  assert.equal(kindBadge("gemini", "x"), "");
  assert.equal(kindCounts(["claude", "codex", "claude", undefined, "x"]), "Claude 2 · Codex 1");
  const u = cleanAgentUsage([{ kind: "codex", key: "codex-default", title: "Codex", rows: [{ name: "5시간", percent: 42.4, resetsAt: 5 }, { name: 3 }], token: "x" }, { kind: "evil" }]);
  assert.deepEqual(u.map((c) => [c.kind, c.rows.length, c.rows[0].percent, c.token]), [["codex", 1, 42, undefined]]);
  assert.equal(roleSummary({ program: "codex", model: "", effort: "high", perm: "auto" }), "Codex · high · 권한 auto");
  assert.equal(acctState({ loggedIn: false }), "로그인 안 됨");
  assert.match(APP, /"threads", "agents"\]\.includes\(m\?\.t\)/);
  assert.match(APP, /d\.agentUsage = cleanAgentUsage\(m\.agents\)/);
  assert.match(APP, /if \(KIND_FULL\[v\.k\]\) e\.k = v\.k;/);
  assert.match(APP, /item\("🤖 에이전트 CLI·계정", agentSheet\)/);
});
