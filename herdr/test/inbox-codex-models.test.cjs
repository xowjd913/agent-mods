// #501: the channel info sheet re-reads the agent CLI list (Codex models) on every open, shows every model, and the Codex hook review on
// 코디네이터 켜기 is shown as the channel's question panel (screens as Codex drew them: "N hooks need review before they can run").
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");
const C = require("../mods/inbox/agent-cli.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const method = (head, until) => { const a = MAIN.indexOf(head); assert.ok(a > 0, head); return MAIN.slice(a, MAIN.indexOf(until, a)); };

const HOOKS_MANY = `
  2 hooks need review before they can run

  › 1. PreToolUse  ~/.codex/hooks.json
    2. Stop        ~/.codex/hooks.json

  t trust all · enter review · esc close
`;
const HOOKS_ONE = `
  1 hook needs review before it can run

  PreToolUse  ~/.codex/hooks.json

  t trust · esc back
`;
const IDLE = `
› Ask Codex to do anything

  GPT-6-Luna low · /tmp/cq
  ? for shortcuts
`;

test("codexHookReview: both footers of the hook review screen are found, an ordinary Codex screen is not", () => {
  assert.deepEqual(I.codexHookReview(HOOKS_MANY), { all: true });
  assert.deepEqual(I.codexHookReview(HOOKS_ONE), { all: false });
  assert.equal(I.codexHookReview(IDLE), null);
  assert.equal(I.codexHookReview(""), null);
  assert.equal(I.codexHookReview(null), null);
  assert.equal(I.codexHookReview("2 hooks need review before they can run"), null, "the heading alone (no footer) is only text");
  assert.equal(I.codexHookReview(`${HOOKS_ONE}\n${"output\n".repeat(10)}${IDLE}`), null, "an old review far up in the scrollback is not the screen now");
});

test("codexHookReview: main.js carries the same function as inbox.cjs", () => {
  const cut = (s) => s.slice(s.indexOf("const CODEX_HOOK_HEAD"), s.indexOf("\n}\n", s.indexOf("function codexHookReview")) + 3);
  const mine = cut(MAIN), theirs = cut(fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8"));
  assert.ok(mine.length > 100);
  assert.equal(mine, theirs);
});

const kindsOf = (slugs) => ({ ok: true, kinds: [{ id: "codex", label: "Codex", models: slugs, modelNames: Object.fromEntries(slugs.map((s) => [s, s.toUpperCase()])), efforts: ["low"], permModes: [] }] });

test("chCliLoad: the CLI list is read again on every open, so a changed models_cache.json shows; the old list stays while it loads", async () => {
  const body = method("  chCliLoad(d, c) {", "\n  // One role of the channel's agent CLI");
  const calls = [];
  let models = ["a", "b"];
  const exec = async (_cmd, args) => {
    calls.push(args[1]);
    if (args[1] === "kinds") return { stdout: JSON.stringify(kindsOf(models)) };
    return { stdout: JSON.stringify({ ok: true, channel: { key: "ch1", own: {} }, effective: {} }) };
  };
  const desk = new Function("exec", "AGENT_CLI", `return {${body}};`)(exec, () => "agent-cli.cjs");
  const open = async () => {
    const d = { ch: { id: "ch1" }, cli: null, cli0: "", cliEff: null, cliErr: "" };
    let pending = null;
    desk.chCliLoad(d, { spawn: (fn) => { pending = fn({ notify() {} }); } });
    await pending;
    await new Promise((r) => setImmediate(r));
    return d;
  };
  await open();
  assert.deepEqual(desk.cliKinds.kinds[0].models, ["a", "b"]);
  models = ["a", "b", "c"];
  const d2 = await open();
  assert.deepEqual(desk.cliKinds.kinds[0].models, ["a", "b", "c"], "the cache changed: the second open shows the new list");
  assert.equal(calls.filter((x) => x === "kinds").length, 2);
  assert.ok(d2.cli, "the channel's own choice is read as before");
});

test("chCliRole: every model of the Codex list is a chip (no cut at 8)", () => {
  const body = method("  chCliRole(t, d, role, label) {", "\n  chCliBox(t, d) {");
  const ids = [];
  // chainable stand-ins that run `.when(cond, fn)` and record every id the role draws
  const node = () => {
    const n = new Proxy({}, {
      get: (_o, k) => (k === "when" ? (c, fn) => { if (c) fn(n); return n; } : k === "id" ? (v) => { ids.push(v); return n; } : () => n),
    });
    return n;
  };
  const slugs = Array.from({ length: 9 }, (_x, i) => `m${i + 1}`);
  const desk = new Function("div", "h_flex", "v_flex", "fz", "stop", "AG_KIND_FULL", `return {${body}};`)(node, node, node, (x) => x, () => {}, { claude: "Claude", codex: "Codex" });
  desk.cliKinds = kindsOf(slugs);
  const d = { cli: { coordinator: { program: "codex", model: "", effort: "", perm: "" }, worker: null, reviewer: null }, cliEff: {}, busy: false };
  desk.chCliRole({}, d, "coordinator", "코디네이터");
  const models = ids.filter((x) => /^ch-cli-coordinator-model-/.test(x));
  assert.deepEqual(models, ["ch-cli-coordinator-model-def", ...slugs.map((s) => `ch-cli-coordinator-model-${s}`)]);
});

test("kinds: a Codex cache with 9 visible models gives all 9 (and a later change of the file is read by the next call)", () => {
  const cache = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cx501-")), "models_cache.json");
  const write = (n) => fs.writeFileSync(cache, JSON.stringify({ models: Array.from({ length: n }, (_x, i) => ({ slug: `gpt-${i + 1}`, display_name: `GPT ${i + 1}`, priority: i })) }));
  const prev = process.env.SCHEDULES_CODEX_CACHE;
  process.env.SCHEDULES_CODEX_CACHE = cache;
  try {
    write(3);
    assert.equal(C.kinds(() => []).kinds.find((x) => x.id === "codex").models.length, 3);
    write(9);
    assert.equal(C.kinds(() => []).kinds.find((x) => x.id === "codex").models.length, 9);
  } finally { if (prev === undefined) delete process.env.SCHEDULES_CODEX_CACHE; else process.env.SCHEDULES_CODEX_CACHE = prev; }
});

// medFlow from "a live terminal with Codex in front" to the start line, with the desk's own helpers replaced by recorders.
function flowDesk(screens) {
  const body = method("  async medFlow(ch, plan, name, cwd, cx) {", "  // The new coordinator's tab gets");
  let clock = 1000, reads = 0;
  const log = { sent: 0, asks: [], keys: [] };
  const fakeDate = { now: () => clock };
  const names = ["Date", "codexHookReview", "cutHead", "mediatorLabels", "mediatorLabelFix", "mediatorLabelArgs", "hc", "exec", "HELPER", "CLAUDE_BACK_MS", "CLAUDE_POLL_MS", "CLAUDE_READY_MS", "MED_SHELL_MS", "MED_ASK_MS", "MED_DRAW_MS", "mediatorName"];
  const vals = [fakeDate, I.codexHookReview, I.cutHead, I.mediatorLabels, () => [], () => [], async () => ({ code: 0, stdout: "{}" }), async () => ({ stdout: "{}" }), () => "helper", 30000, 500, 30000, 15000, 300000, 800, I.mediatorName];
  const desk = new Function(...names, `return {${body}};`)(...vals);
  Object.assign(desk, {
    med: new Map(), medAsk: null, prompt: null, liveTerms: () => [], diag() {}, softNotify() {}, say() {}, noteReq() {}, data: null, chTick: 0, nav: {},
    claudeTerm: async () => ({ live: true, pid: 7, status: "idle", shell: true, keep: true, kind: "codex" }),
    coordLaunch: async () => ({ kind: "codex", label: "Codex" }),
    remoteRead: async () => { const s = screens(reads++, log); log.asks.push({ hook: desk.medAsk?.hook ?? null, blocked: desk.isBlocked("t1") }); return s; },
    sleepOn: async () => { clock += 500; },
    medTabName: async () => {}, medLine: async () => { log.lineAsked = true; return "$coordinator"; },
    sendLine: async () => { log.sent++; return { ok: false, why: "stop" }; },
  });
  desk.codexStartBlock = new Function("codexHookReview", `return {${method("  async codexStartBlock(po) {", "\n  async claudeTerm(po) {")}};`)(I.codexHookReview).codexStartBlock;
  desk.isBlocked = new Function(`return {${method("  isBlocked(po) {", "\n\n")}};`)().isBlocked;
  desk.liveTerms = () => [{ address: "t1", status: "idle" }];
  return { desk, log, run: () => desk.medFlow({ id: "ch1", name: "x" }, { id: "x", reuse: "t1" }, "coord-x", "/tmp", {}) };
}

test("medFlow: a Codex on the hook review is shown as the channel's question and the start line waits until it is answered", async () => {
  const { desk, log, run } = flowDesk((n) => (n < 6 ? HOOKS_MANY : IDLE));
  const out = await run();
  assert.match(out, /시작 줄을 보내지 못했습니다/, "the flow reached the start line after the screen changed");
  assert.equal(log.sent, 1);
  assert.ok(log.asks.some((a) => a.hook === true && a.blocked === true), "the question panel was on (medAsk.hook, isBlocked) while the review was on screen");
  assert.equal(desk.medAsk, null, "the question is closed when the flow goes on");
  const lastReview = log.asks.map((a) => a.hook).lastIndexOf(true);
  assert.ok(lastReview >= 5, "the start line did not go before the review ended");
});

test("medFlow: nothing on screen but the review for the whole wait: the start line is never sent and the review is never trusted", async () => {
  const { desk, log, run } = flowDesk(() => HOOKS_ONE);
  let finished = false;
  const out = await Promise.race([run().then((o) => { finished = true; return o; }), new Promise((r) => setTimeout(() => r("pending"), 300))]);
  assert.equal(log.sent, 0);
  assert.ok(desk.medAsk?.hook === true || finished, "still asking");
  assert.ok(out === "pending" || /질문에 답이 없어/.test(out));
});

test("medFlow: an ordinary Codex start (no review) is ready after two clean reads and sends the start line", async () => {
  const { log, run } = flowDesk(() => IDLE);
  await run();
  assert.equal(log.sent, 1);
  assert.ok(log.asks.every((a) => a.hook === null && !a.blocked), "no question panel for an ordinary screen");
});

test("question panel: the hook review gets its own t key and a note; the flow never presses a key by itself", () => {
  const panel = method("  promptPanelOf(t, v, cx, po) {", "\n  // The question panel for the coordinator that 코디네이터 켜기");
  assert.match(panel, /codexHookReview\(shown\.text\)/);
  assert.match(panel, /key\("t", hook\.all \? "t 모두 신뢰" : "t 신뢰"/);
  const flow = method("  async medFlow(ch, plan, name, cwd, cx) {", "  // The new coordinator's tab gets");
  assert.ok(!/hc\(\["keys"/.test(flow), "medFlow presses no key");
});

test("medFlow: an unreadable Codex screen is unknown, not ready: the start line waits for a readable screen without the review", async () => {
  const { log, run } = flowDesk((n) => (n < 8 ? null : IDLE));
  await run();
  assert.equal(log.sent, 1);
  assert.ok(log.asks.length > 8, "the start line went only after reads that worked");
  const never = flowDesk(() => null);
  const out = await never.run();
  assert.equal(never.log.sent, 0, "the screen could not be read the whole wait: no start line");
  assert.match(out, /준비되지 않았습니다/);
});

test("medFlow: the screen is read again right before the start line, and a review that appeared by then stops it", async () => {
  const late = flowDesk((_n, log) => (log.lineAsked ? HOOKS_ONE : IDLE));
  const out = await late.run();
  assert.equal(late.log.sent, 0);
  assert.match(out, /훅 승인 화면/);
  const blind = flowDesk((_n, log) => (log.lineAsked ? null : IDLE));
  assert.match(await blind.run(), /화면을 읽지 못했습니다/);
  assert.equal(blind.log.sent, 0);
});

test("Claude 새로 시작: the same check (unreadable or review = stop) sits right before the start line", () => {
  const flow = method("  async claudeFlow(", "  // The strip above the chat box during a Claude fresh start");
  const at = flow.indexOf("this.codexStartBlock(po)");
  assert.ok(at > 0 && at < flow.indexOf("this.medLine(kind)"));
  assert.match(flow, /if \(hold\) \{ fail\(/);
});

test("chCliLoad: an older kinds read that ends late does not replace the list a newer open already brought", async () => {
  const body = method("  chCliLoad(d, c) {", "\n  // One role of the channel's agent CLI");
  const waiting = [];
  const exec = (_cmd, args) => (args[1] === "kinds"
    ? new Promise((resolve) => waiting.push((models) => resolve({ stdout: JSON.stringify(kindsOf(models)) })))
    : Promise.resolve({ stdout: JSON.stringify({ ok: true, channel: { key: "ch1", own: {} }, effective: {} }) }));
  const desk = new Function("exec", "AGENT_CLI", `return {${body}};`)(exec, () => "agent-cli.cjs");
  const tasks = [];
  const open = () => desk.chCliLoad({ ch: { id: "ch1" }, cli: null, cli0: "", cliEff: null, cliErr: "" }, { spawn: (fn) => tasks.push(fn({ notify() {} })) });
  const tick = () => new Promise((r) => setImmediate(r));
  open(); await tick(); open(); await tick();
  assert.equal(waiting.length, 2);
  waiting[1](["new1", "new2"]); await tick();
  assert.deepEqual(desk.cliKinds.kinds[0].models, ["new1", "new2"]);
  waiting[0](["old"]); await Promise.all(tasks); await tick();
  assert.deepEqual(desk.cliKinds.kinds[0].models, ["new1", "new2"], "the first (older) read ended last and was dropped");
});

test("pressPrompt: a click is checked against the question its button was drawn from, not a later read of the panel", async () => {
  const body = method("  pressPrompt(po, key, c, seen) {", "  promptPanel(t, v, cx) {");
  const A = HOOKS_ONE, B = HOOKS_MANY;
  const run = async (seen, screenNow) => {
    const keys = [], said = [];
    const self = { prompt: { po: "t1", at: 1, text: screenNow }, isBlocked: () => true, say: (x) => said.push(x) };
    const hc = async (args) => (args[0] === "read" ? { code: 0, stdout: screenNow } : (keys.push(args[2]), { code: 0 }));
    const m = new Function("hc", "promptSig", "PROMPT_LINES", "Date", `return {${body}};`)(hc, I.promptSig, 40, Date);
    m.pressPrompt.call(self, "t1", "t", { notify() {} }, seen);
    await new Promise((r) => setTimeout(r, 20));
    return { keys, said };
  };
  // the panel was drawn from A, the screen is B now (the stored prompt was refreshed in between): no key
  const stale = await run(I.promptSig(A), B);
  assert.deepEqual(stale.keys, []);
  assert.ok(stale.said.some((x) => /질문이 바뀌었습니다/.test(x)));
  // the same screen as drawn: the key goes
  assert.deepEqual((await run(I.promptSig(B), B)).keys, ["t"]);
  // the panel passes the signature it was drawn from to both kinds of buttons
  const panel = method("  promptPanelOf(t, v, cx, po) {", "\n  // The question panel for the coordinator that 코디네이터 켜기");
  assert.equal((panel.match(/this\.pressPrompt\(po, [^)]*, sig\)/g) ?? []).length, 2);
});
