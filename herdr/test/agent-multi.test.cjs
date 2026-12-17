// Codex CLI and Gemini CLI next to Claude Code: the adapter (agent-kinds.cjs), the shared hook entry (inbox/agent-hook.cjs) writing the same desk lines
// a Claude payload writes, the session record of a non-Claude session, the hook install per CLI, and the schedules launch argv.
require("./helpers/po-home.cjs"); // a PO machine: a profile without `preset` is "po" (see the helper)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const K = require("../agent-kinds/agent-kinds.cjs");
const I = require("../mods/inbox/inbox.cjs");
const S = require("../mods/inbox/session.cjs");
const SUB = require("../mods/inbox/subagents.cjs");
const C = require("../mods/inbox/coordinator.cjs");
const HOOK = require("../mods/inbox/po-hook.cjs");
const AH = require("../mods/inbox/agent-hook.cjs");
const inst = require("../install.cjs");
const SCH = require("../mods/schedules/schedules.cjs");

const NOW = Date.UTC(2026, 11, 17, 9);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "agent-multi-"));
const abs = (...p) => path.resolve(os.tmpdir(), ...p);
const quiet = (fn) => { const w = process.stdout.write; process.stdout.write = () => true; try { return fn(); } finally { process.stdout.write = w; } };

// ---- adapter
test("normalize: Codex Stop / UserPromptSubmit / SubagentStart and Gemini AfterAgent / BeforeAgent become the common event", () => {
  const tp = abs("r", "rollout.jsonl");
  assert.deepEqual(K.normalize("codex", { hook_event_name: "Stop", turn_id: "t1", session_id: "s1", transcript_path: tp, cwd: "/w", model: "gpt-5.2-codex", last_assistant_message: "끝", stop_hook_active: false }),
    { kind: "codex", event: "turnEnd", text: "끝", pid: "t1", sessionId: "s1", transcript: tp, cwd: "/w", model: "gpt-5.2-codex", agentId: "", agentType: "", again: false });
  assert.equal(K.normalize("codex", { hook_event_name: "UserPromptSubmit", prompt: "해줘", turn_id: "t2" }).text, "해줘");
  assert.equal(K.normalize("codex", { hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "explorer" }).agentType, "explorer");
  const g = K.normalize("gemini", { hook_event_name: "AfterAgent", prompt: "질문", prompt_response: "답", stop_hook_active: true, transcript_path: abs("g", "s.json") });
  assert.equal(g.event, "turnEnd"); assert.equal(g.text, "답"); assert.equal(g.again, true); assert.equal(g.transcript, abs("g", "s.json"));
  assert.equal(K.normalize("gemini", { hook_event_name: "BeforeAgent", prompt: "질문" }).event, "prompt");
  assert.equal(K.normalize("gemini", { hook_event_name: "BeforeTool" }), null);
  assert.equal(K.normalize("gemini", { hook_event_name: "AfterAgent", transcript_path: abs("g", "s.jsonl") }).transcript, ""); // wrong format for this CLI
  assert.equal(K.normalize("codex", null), null);
});

test("launchArgv: each CLI's model, effort and auto-approval flags; launchLine quotes and prefixes the account folder", () => {
  assert.deepEqual(K.launchArgv("claude", { model: "opus", effort: "high", perm: "auto", name: "n" }), ["claude", "--model", "opus", "--effort", "high", "--permission-mode", "auto", "--name", "n"]);
  assert.deepEqual(K.launchArgv("codex", { model: "gpt-5", effort: "low", perm: "auto", name: "n", remote: "x" }), ["codex", "-m", "gpt-5", "-c", "model_reasoning_effort=low", "--approve-for-me"]);
  assert.deepEqual(K.launchArgv("gemini", { model: "flash", effort: "high", perm: "auto_edit" }), ["gemini", "-m", "flash", "--approval-mode", "auto_edit"]);
  assert.deepEqual(K.launchArgv("gemini", { perm: "default" }), ["gemini"]);
  assert.equal(K.launchLine("codex", { model: "m", accountDir: "/a b" }), "env 'CODEX_HOME=/a b' codex '-m' 'm'");
  assert.equal(K.kindOfTerminal({ agent: "codex" }), "codex");
  assert.equal(K.kindOfTerminal({ agent: "", foreground: { argv: ["/usr/local/bin/gemini"] } }), "gemini");
  assert.equal(K.kindOfTerminal({ agent: "claude-code" }), "claude");
  assert.equal(K.isAgentTerminal({ agent: "shell", foreground: { name: "zsh" } }), false);
});

// ---- the shared hook entry
function runHook(d, agent, raw, term = { name: "my-term", labels: {} }) {
  const prev = process.env.HERDR_INBOX_DIR;
  process.env.HERDR_INBOX_DIR = d;
  try { return AH.main(["--agent", agent], { HC_TERMINAL_ID: "t7", HERDR_INBOX_DIR: d }, raw, (e, p) => HOOK.run(e, p, I, () => term, NOW, null)); }
  finally { if (prev === undefined) delete process.env.HERDR_INBOX_DIR; else process.env.HERDR_INBOX_DIR = prev; }
}
const soloLines = (d) => { try { return fs.readFileSync(I.soloFile(d, "t7"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
const sessionOf = (d) => { try { return JSON.parse(fs.readFileSync(path.join(d, "session", "t7.json"), "utf8")); } catch { return null; } };
const fresh = () => { const d = tmp(); I.setSolo(d, true); return d; };

test("agent-hook: Codex UserPromptSubmit and Stop write the same desk lines and session record as the Claude payload", () => {
  const tp = abs("x", "s1.jsonl");
  const pairs = [
    [{ hook_event_name: "UserPromptSubmit", prompt: "이거 해줘", prompt_id: "p1", session_id: "s1", transcript_path: tp, cwd: "/w" },
      { hook_event_name: "UserPromptSubmit", prompt: "이거 해줘", turn_id: "p1", session_id: "s1", transcript_path: tp, cwd: "/w", model: "gpt-5.2-codex", permission_mode: "default" }],
    [{ hook_event_name: "Stop", last_assistant_message: "다 했어요", prompt_id: "p1", session_id: "s1", transcript_path: tp, stop_hook_active: false },
      { hook_event_name: "Stop", last_assistant_message: "다 했어요", turn_id: "p1", session_id: "s1", transcript_path: tp, stop_hook_active: false, model: "gpt-5.2-codex" }],
  ];
  const dc = fresh(), dx = fresh();
  for (const [claude, codex] of pairs) { runHook(dc, "claude", claude); runHook(dx, "codex", codex); }
  assert.equal(soloLines(dc).length, 2);
  assert.deepEqual(soloLines(dx), soloLines(dc));
  const { kind, model, ...rest } = sessionOf(dx);
  assert.deepEqual(rest, sessionOf(dc));
  assert.equal(kind, "codex"); assert.equal(model, "gpt-5.2-codex");
  assert.equal(sessionOf(dc).kind, undefined); // a Claude record keeps its old shape
  assert.deepEqual(S.readTurns(dx), S.readTurns(dc));
});

test("agent-hook: Gemini BeforeAgent / AfterAgent write the same lines; a retried AfterAgent (stop_hook_active) writes nothing more", () => {
  const dc = fresh(), dg = fresh();
  runHook(dc, "claude", { hook_event_name: "UserPromptSubmit", prompt: "질문", session_id: "g1", transcript_path: abs("c", "g1.jsonl") });
  runHook(dc, "claude", { hook_event_name: "Stop", last_assistant_message: "답", session_id: "g1", transcript_path: abs("c", "g1.jsonl") });
  runHook(dg, "gemini", { hook_event_name: "BeforeAgent", prompt: "질문", session_id: "g1", transcript_path: abs("g", "g1.json"), timestamp: "x" });
  runHook(dg, "gemini", { hook_event_name: "AfterAgent", prompt: "질문", prompt_response: "답", stop_hook_active: false, session_id: "g1", transcript_path: abs("g", "g1.json") });
  runHook(dg, "gemini", { hook_event_name: "AfterAgent", prompt: "질문", prompt_response: "답 다시", stop_hook_active: true, session_id: "g1", transcript_path: abs("g", "g1.json") });
  assert.deepEqual(soloLines(dg), soloLines(dc));
  assert.deepEqual(soloLines(dg).map((l) => l.kind), ["me", "say"]);
  assert.equal(sessionOf(dg).path, abs("g", "g1.json"));
  assert.equal(sessionOf(dg).kind, "gemini");
  assert.equal(runHook(dg, "gemini", { hook_event_name: "BeforeTool", tool_name: "x" }), null);
});

test("agent-hook: Codex subagents are recorded like Claude's, type only (no Claude meta file is looked for)", () => {
  const tp = abs("x", "s2.jsonl");
  const dc = tmp(), dx = tmp();
  const start = { hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "explorer", session_id: "s2", transcript_path: tp };
  const stop = { hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "explorer", session_id: "s2", transcript_path: tp, agent_transcript_path: abs("x", "a1.jsonl") };
  runHook(dc, "claude", start); runHook(dc, "claude", stop);
  const t0 = Date.now();
  runHook(dx, "codex", start);
  assert.ok(Date.now() - t0 < 200, "no wait for a meta file");
  runHook(dx, "codex", stop);
  assert.deepEqual(SUB.readAll(dx, NOW), SUB.readAll(dc, NOW));
  assert.deepEqual(SUB.readAll(dx, NOW).t7.map((r) => [r.type, r.state, r.desc]), [["explorer", "done", ""]]);
});

test("agent-hook: the process prints nothing and exits 0 on any input, also with no terminal id or an unknown agent", () => {
  const script = path.join(__dirname, "..", "mods", "inbox", "agent-hook.cjs");
  const env = { ...process.env, HERDR_INBOX_DIR: tmp() };
  delete env.HC_TERMINAL_ID;
  for (const [args, input] of [[["--agent", "codex"], JSON.stringify({ hook_event_name: "Stop", last_assistant_message: "x" })], [["--agent", "gemini"], "not json"], [["--agent", "nope"], "{}"], [[], ""]]) {
    const r = spawnSync(process.execPath, [script, ...args], { input, env, encoding: "utf8" });
    assert.equal(r.status, 0, args.join(" "));
    assert.equal(r.stdout, "");
  }
  assert.equal(AH.toPayload("nope", { hook_event_name: "Stop" }), null);
  assert.equal(AH.agentArg([]), "claude");
});

test("coordinator: `$coordinator` (Codex skill line) starts the hub like `/coordinator`", () => {
  assert.equal(C.isCoordinatorPrompt("$coordinator"), true);
  assert.equal(C.isCoordinatorPrompt("$coordinator resume"), true);
  assert.equal(C.isCoordinatorPrompt("/coordinator"), true);
  assert.equal(C.isCoordinatorPrompt("$coordinators"), false);
});

// ---- session record and desk readers
test("session.recordOf: a Gemini .json transcript is accepted; kind and model are kept only for a non-Claude session", () => {
  assert.deepEqual(S.recordOf({ transcript_path: abs("g", "s.json"), session_id: "s", agent_kind: "gemini", model: "gemini-2.5-pro" }), { path: abs("g", "s.json"), sid: "s", kind: "gemini", model: "gemini-2.5-pro" });
  assert.deepEqual(S.recordOf({ transcript_path: abs("c", "s.jsonl"), session_id: "s", agent_kind: "claude", model: "x" }), { path: abs("c", "s.jsonl"), sid: "s" });
  assert.equal(S.recordOf({ transcript_path: abs("c", "s.txt") }), null);
  const d = tmp();
  assert.equal(S.record({ HERDR_INBOX_DIR: d, HC_TERMINAL_ID: "t1" }, { hook_event_name: "Stop", transcript_path: abs("x", "r.jsonl"), session_id: "s", agent_kind: "codex", model: "gpt-5" }, NOW, d), true);
  assert.equal(S.record({ HERDR_INBOX_DIR: d, HC_TERMINAL_ID: "t1" }, { hook_event_name: "Stop", transcript_path: abs("x", "r.jsonl"), session_id: "s", agent_kind: "codex", model: "gpt-5-mini" }, NOW + 1, d), true); // a model switch is news
  assert.deepEqual(S.readAll(d, NOW), { t1: { path: abs("x", "r.jsonl"), sid: "s", kind: "codex", model: "gpt-5-mini" } });
});

test("collectModels / poCosts: a non-Claude session shows the model its hook named and is never parsed or priced", () => {
  const d = tmp();
  const tp = path.join(d, "rollout.jsonl");
  fs.writeFileSync(tp, JSON.stringify({ type: "response_item", payload: { type: "message" } }) + "\n");
  S.record({ HERDR_INBOX_DIR: d, HC_TERMINAL_ID: "t1" }, { hook_event_name: "Stop", transcript_path: tp, session_id: "s", agent_kind: "codex", model: "gpt-5.2-codex" }, Date.now(), d);
  S.record({ HERDR_INBOX_DIR: d, HC_TERMINAL_ID: "t2" }, { hook_event_name: "Stop", transcript_path: path.join(d, "g.json"), session_id: "s", agent_kind: "gemini" }, Date.now(), d);
  I.writePoSession(d, "room", { transcript_path: path.join(d, "g.json"), session_id: "s", agent_kind: "gemini", model: "gemini-2.5-flash" });
  const m = I.collectModels(d);
  assert.deepEqual(m, { models: { t1: "gpt-5.2-codex" }, poModels: { room: "gemini-2.5-flash" } });
  assert.deepEqual(I.poCosts(d), {});
  assert.equal(I.readPoSession(d, "room").kind, "gemini");
});

test("seedSessions: only a Claude terminal is seeded from Claude's session files; Codex and Gemini terminals are skipped", () => {
  const calls = [];
  const hc = (args) => { calls.push(args.join(" ")); return args[0] === "ls" ? { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t1", agent: "codex" }, { address: "t2", agent: "gemini" }, { address: "t3", agent: "claude-code" }] }) } : { code: 1, stdout: "" }; };
  const r = I.seedSessions(tmp(), hc, { home: tmp(), now: NOW });
  assert.deepEqual(r, { seeded: 0, checked: 1 });
  assert.deepEqual(calls, ["ls --json", "get t3 --json"]);
});

test("liveName: a terminal titled after its CLI (codex, gemini) has no live name, like claude", () => {
  for (const title of ["claude", "Codex", "gemini"]) assert.equal(I.liveName({ name: "dev-1-x", title }), "", title);
  assert.equal(I.liveName({ name: "dev-1-x", title: "로그인 고치기" }), "로그인 고치기");
});

// ---- hook install per CLI
function hookHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-home-"));
  quiet(() => inst.installMods(home, { only: ["inbox"] }));
  return home;
}

test("install hook --agent codex: hooks.json gets the four events with agent-hook.cjs --agent codex, other hooks kept, removal takes only ours", () => {
  const home = hookHome();
  assert.ok(fs.existsSync(path.join(home, "mods", "inbox", "agent-hook.cjs")));
  assert.ok(fs.existsSync(path.join(home, "mods", "inbox", "agent-kinds.cjs")));
  const dir = tmp(), file = path.join(dir, "hooks.json");
  fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "other" }] }] } }, null, 2));
  const r = inst.hookSettings(home, file, false, NOW, "codex");
  assert.equal(r.status, "installed");
  const s = JSON.parse(fs.readFileSync(file, "utf8"));
  const cmd = `node "${path.join(home, "mods", "inbox", "agent-hook.cjs")}" --agent codex`;
  assert.deepEqual(Object.keys(s.hooks).sort(), ["Stop", "SubagentStart", "SubagentStop", "UserPromptSubmit"]);
  assert.deepEqual(s.hooks.UserPromptSubmit, [{ hooks: [{ type: "command", command: cmd, timeout: 5 }] }]);
  assert.equal(s.hooks.Stop.length, 2);
  assert.ok(inst.isOurHook({ command: cmd }));
  assert.equal(inst.hookSettings(home, file, false, NOW, "codex").status, "present");
  assert.equal(inst.hookSettings(home, file, true, NOW, "codex").status, "removed");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { hooks: { Stop: [{ hooks: [{ type: "command", command: "other" }] }] } });
});

test("install hook --agent gemini: BeforeAgent / AfterAgent with a millisecond timeout; a missing ~/.gemini folder is skipped, not created", () => {
  const home = hookHome();
  const dir = tmp(), file = path.join(dir, "settings.json");
  fs.writeFileSync(file, JSON.stringify({ theme: "x" }));
  assert.equal(inst.hookSettings(home, file, false, NOW, "gemini").status, "installed");
  const s = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(s.theme, "x");
  assert.deepEqual(Object.keys(s.hooks).sort(), ["AfterAgent", "BeforeAgent"]);
  assert.equal(s.hooks.AfterAgent[0].hooks[0].timeout, 5000);
  assert.match(s.hooks.AfterAgent[0].hooks[0].command, /agent-hook\.cjs" --agent gemini$/);
  const gone = path.join(tmp(), "nope", "settings.json");
  assert.equal(inst.hookSettings(home, gone, false, NOW, "gemini").status, "skipped");
  assert.equal(fs.existsSync(path.dirname(gone)), false);
});

test("install hook: which CLIs one run touches (--agent, --settings, --remove, else Claude plus the CLIs whose folder exists)", () => {
  const env = { CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x", GEMINI_CLI_HOME: "/g" };
  assert.deepEqual(inst.hookAgents({ agent: "gemini" }, env, () => false), ["gemini"]);
  assert.deepEqual(inst.hookAgents({ settings: "/f" }, env, () => true), ["claude"]);
  assert.deepEqual(inst.hookAgents({ remove: true }, env, () => false), ["claude", "codex", "gemini"]);
  assert.deepEqual(inst.hookAgents({}, env, (p) => p === "/x"), ["claude", "codex"]);
  assert.equal(inst.hookFileOf("codex", env), path.join("/x", "hooks.json"));
  assert.throws(() => inst.parseArgs(["hook", "--home", "/h", "--agent", "nope"]), /--agent/);
  assert.equal(inst.parseArgs(["hook", "--home", "/h", "--agent", "codex"]).agent, "codex");
});

test("install hook CLI: --agent codex writes the Codex file and tells the person to trust it in /hooks", () => {
  const home = hookHome();
  const dir = tmp(), file = path.join(dir, "hooks.json");
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "install.cjs"), "hook", "--home", home, "--agent", "codex", "--settings", file], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Codex 워커 보고 훅을 넣었습니다/);
  assert.match(r.stdout, /\/hooks/);
  assert.ok(JSON.parse(fs.readFileSync(file, "utf8")).hooks.SubagentStop);
});

// ---- schedules
test("schedules: gemini is a program; its argv has the model and auto_edit, no effort; claude and codex keep their auto-approval flags", () => {
  assert.deepEqual(SCH.PROGRAMS ?? K.IDS, ["claude", "codex", "gemini"]);
  const tail = (a) => { const v = SCH.launchArgs({ id: "x", name: "n", ...a }, "s", "/w", {}, null, true); return v.slice(v.indexOf("--") + 1); };
  assert.deepEqual(tail({ program: "gemini", model: "flash", effort: "high" }), ["gemini", "-m", "flash", "--approval-mode", "auto_edit"]);
  assert.deepEqual(tail({ program: "claude", model: "opus", effort: "high" }), ["claude", "--model", "opus", "--effort", "high", "--permission-mode", "auto"]);
  assert.deepEqual(tail({ program: "codex", model: "", effort: "" }), ["codex", "--approve-for-me"]);
  const base = { name: "n", prompt: "p", schedule: { preset: "daily", time: "09:00" }, folder: { mode: "existing", path: os.tmpdir() } };
  assert.ok(!SCH.validateAutomation({ ...base, program: "gemini" }).some((e) => e.includes("프로그램")));
  assert.ok(SCH.validateAutomation({ ...base, program: "vim" }).some((e) => e.includes("프로그램")));
});

test("docs/multi-agent.md lists every ASSUMED value of agent-kinds.cjs", () => {
  const doc = fs.readFileSync(path.join(__dirname, "..", "..", "docs", "multi-agent.md"), "utf8");
  const part = doc.slice(doc.indexOf("## 실측 필요(추정값)"));
  for (const a of K.ASSUMED) assert.ok(part.includes(`\`${a.key}\``), a.key);
});
