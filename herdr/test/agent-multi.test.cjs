// Codex CLI and Antigravity CLI (agy) next to Claude Code: the adapter (agent-kinds.cjs), the shared hook entry (inbox/agent-hook.cjs) writing the same desk lines
// a Claude payload writes, the session record of a non-Claude session, the hook install per CLI, and the schedules launch argv.
require("./helpers/po-home.cjs"); // a PO machine: a profile without `preset` is "po" (see the helper)
const test = require("node:test");
const assert = require("node:assert/strict");
const CODEX_AUTO = () => process.platform === "win32" ? [] : ["--add-dir", K.hcStateDir(), "--add-dir", K.inboxDirOf(), "-c", "sandbox_workspace_write.network_access=true"];
const AGY_SET = () => ["--settings", K.agySessionSettings()];
const sh = (a) => `'${String(a).replace(/'/g, `'\\''`)}'`;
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
test("normalize: Codex Stop / UserPromptSubmit / SubagentStart and Antigravity PreInvocation / Stop become the common event", () => {
  const tp = abs("r", "rollout.jsonl");
  assert.deepEqual(K.normalize("codex", { hook_event_name: "Stop", turn_id: "t1", session_id: "s1", transcript_path: tp, cwd: "/w", model: "gpt-5.2-codex", last_assistant_message: "끝", stop_hook_active: false }),
    { kind: "codex", event: "turnEnd", text: "끝", pid: "t1", sessionId: "s1", transcript: tp, cwd: "/w", model: "gpt-5.2-codex", agentId: "", agentType: "", again: false });
  assert.equal(K.normalize("codex", { hook_event_name: "UserPromptSubmit", prompt: "해줘", turn_id: "t2" }).text, "해줘");
  assert.equal(K.normalize("codex", { hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "explorer" }).agentType, "explorer");
  const ag = { conversationId: "c1", rootConversationId: "c1", transcriptPath: abs("a", "transcript.jsonl"), cwd: "/w", modelName: "Gemini 3.7 Flash (Low)" };
  const g = K.normalize("antigravity", { ...ag, hookEventName: "Stop", continuationActive: true });
  assert.deepEqual(g, { kind: "antigravity", event: "turnEnd", text: "", pid: "", sessionId: "c1", transcript: abs("a", "transcript.jsonl"), cwd: "/w", model: "Gemini 3.7 Flash (Low)", agentId: "", agentType: "", again: true, steps: null });
  assert.equal(K.normalize("antigravity", { ...ag, hookEventName: "Stop", fullyIdle: false }).again, true, "background work left: not the turn's last Stop");
  assert.equal(K.normalize("antigravity", { ...ag, hookEventName: "Stop" }).again, false);
  assert.equal(K.normalize("antigravity", { hook_event_name: "Stop" }), null, "snake_case payloads are not Antigravity's");
  assert.equal(K.normalize("antigravity", { ...ag, hookEventName: "PostToolUse" }), null);
  assert.equal(K.normalize("antigravity", { ...ag, hookEventName: "Stop", transcriptPath: abs("a", "t.json") }).transcript, ""); // wrong format for this CLI
  assert.equal(K.normalize("antigravity", { ...ag, hookEventName: "Stop", transcriptPath: "rel/transcript.jsonl" }).transcript, "");
  assert.equal(K.normalize("codex", null), null);
});

test("normalizeAntigravity: PreInvocation is a prompt only for invocationNum 0 (lastUserInput); later model calls of the turn are dropped", () => {
  const ag = { hookEventName: "PreInvocation", conversationId: "c1", rootConversationId: "c1", lastUserInput: "고쳐 줘", cwd: "/w" };
  const p = K.normalize("antigravity", { ...ag, invocationNum: 0 });
  assert.deepEqual([p.event, p.text, p.sessionId, p.agentId], ["prompt", "고쳐 줘", "c1", ""]);
  for (const n of [1, 2, "0"]) assert.equal(K.normalize("antigravity", { ...ag, invocationNum: n }), null, `invocationNum ${n}`);
  for (const n of [undefined, null]) assert.equal(K.normalize("antigravity", { ...ag, invocationNum: n }).event, "prompt", "a zero field may be left out of the JSON");
  assert.equal(K.normalize("antigravity", { ...ag, invocationNum: 0, initialNumSteps: 7 }).steps, 7);
  assert.equal(K.normalizeAntigravity, undefined, "internal: reached through normalize()");
});

test("normalizeAntigravity: a subagent conversation (rootConversationId differs) carries agentId, the session id is the root conversation", () => {
  const sub = K.normalize("antigravity", { hookEventName: "Stop", conversationId: "child-1", rootConversationId: "root-1" });
  assert.deepEqual([sub.sessionId, sub.agentId], ["root-1", "child-1"]);
  const top = K.normalize("antigravity", { hookEventName: "Stop", conversationId: "root-1", rootConversationId: "root-1" });
  assert.equal(top.agentId, "");
  assert.equal(K.normalize("antigravity", { hookEventName: "Stop", conversationId: "c" }).sessionId, "c", "no root: the conversation itself");
  assert.equal(K.normalize("antigravity", { hookEventName: "Stop", conversationId: "c" }).agentId, "");
  assert.equal(K.kindOf("antigravity").caps.subagents, false);
});

test("parseAgyModels: one display name per line of `agy models`, bullets, colors, headings and duplicates dropped; agyModels runs agy once and returns [] on failure", () => {
  const out = "\x1b[1mAvailable models\x1b[0m\n  * Gemini 3.7 Flash (Low)\n- Claude Sonnet 4.6 (default)\n• Gemini 3.7 Flash (Low)\n\n  GPT-OSS 120B (Medium) ✓\n$$ bad ;\n";
  assert.deepEqual(K.parseAgyModels(out), ["Gemini 3.7 Flash (Low)", "Claude Sonnet 4.6", "GPT-OSS 120B (Medium)"]);
  assert.deepEqual(K.parseAgyModels("Fetching available models...\ngemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n"), ["Gemini 4 Hydrogen (High)", "Gemini 4 Hydrogen (Low)"], "agy 1.6 output");
  assert.deepEqual(K.parseAgyModels(""), []);
  assert.deepEqual(K.parseAgyModels(null), []);
  assert.equal(K.parseAgyModels(Array.from({ length: 60 }, (_, i) => `Name ${i}`).join("\n")).length, 40);
  const calls = [];
  const env = { HERDR_INBOX_DIR: tmp() };
  const ok = (cmd, args) => { calls.push([cmd, ...args]); return { status: 0, stdout: "A One\nB Two\n" }; };
  assert.deepEqual(K.agyModels(ok, env, 1000), ["A One", "B Two"]);
  assert.deepEqual(calls, [["agy", "models"]]);
  assert.deepEqual(K.agyModels(ok, env, 1000 + 60000), ["A One", "B Two"], "cached");
  assert.equal(calls.length, 1, "the cache answers within 10 minutes");
  K.agyModels(ok, env, 1000 + 11 * 60000);
  assert.equal(calls.length, 2, "an old cache runs agy again");
  assert.deepEqual(K.agyModels(() => ({ status: 1, stdout: "A One" }), { HERDR_INBOX_DIR: tmp() }), []);
  assert.deepEqual(K.agyModels(() => { throw new Error("ENOENT"); }, { HERDR_INBOX_DIR: tmp() }), []);
  assert.ok(K.AGY_MODEL_RE.test("Gemini 3.7 Flash (Low)"));
  assert.ok(!K.AGY_MODEL_RE.test("a;b") && !K.AGY_MODEL_RE.test(" lead") && !K.AGY_MODEL_RE.test(""));
});

test("launchArgv: each CLI's model, effort and auto-approval flags; launchLine quotes and prefixes the account folder", () => {
  assert.deepEqual(K.launchArgv("claude", { model: "opus", effort: "high", perm: "auto", name: "n" }), ["claude", "--model", "opus", "--effort", "high", "--permission-mode", "auto", "--name", "n"]);
  assert.deepEqual(K.launchArgv("codex", { model: "gpt-5", effort: "low", perm: "auto", name: "n", remote: "x" }), ["codex", "-m", "gpt-5", "-c", "model_reasoning_effort=low", "--approve-for-me", ...CODEX_AUTO()]);
  assert.deepEqual(K.launchArgv("antigravity", { model: "Gemini 3.7 Flash (Low)", effort: "high", perm: "accept-edits" }), ["agy", "--model", "Gemini 3.7 Flash (Low)", "--effort", "high", "--mode", "accept-edits", ...AGY_SET()]);
  assert.deepEqual(K.launchArgv("antigravity", { effort: "low", perm: "default" }), ["agy", "--effort", "low", ...AGY_SET()]);
  assert.deepEqual(K.launchArgv("antigravity", { perm: "default" }), ["agy", ...AGY_SET()]);
  assert.deepEqual(K.launchArgv("antigravity", { perm: "plan" }), ["agy", "--mode", "plan"]);
  assert.equal(K.launchLine("codex", { model: "m", accountDir: "/a b" }), "env 'CODEX_HOME=/a b' codex '-m' 'm'");
  assert.equal(K.kindOfTerminal({ agent: "codex" }), "codex");
  assert.equal(K.kindOfTerminal({ agent: "", foreground: { argv: ["/usr/local/bin/agy"] } }), "antigravity");
  assert.equal(K.kindOfTerminal({ agent: "antigravity" }), "antigravity");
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

test("agent-hook: Antigravity PreInvocation (invocationNum 0) / Stop write the same lines, the reply read from the transcript; later invocations and a continuation write nothing more", () => {
  const dc = fresh(), dg = fresh();
  const tdir = tmp(), tp = path.join(tdir, "transcript.jsonl");
  fs.writeFileSync(tp, [{ role: "model", content: "지난 답" }, { role: "user", content: "질문" }].map((o) => JSON.stringify(o)).join("\n") + "\n");
  runHook(dc, "claude", { hook_event_name: "UserPromptSubmit", prompt: "질문", session_id: "c1", transcript_path: tp });
  runHook(dc, "claude", { hook_event_name: "Stop", last_assistant_message: "답", session_id: "c1", transcript_path: tp });
  const ag = { conversationId: "c1", rootConversationId: "c1", transcriptPath: tp };
  runHook(dg, "antigravity", { ...ag, hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "질문" });
  runHook(dg, "antigravity", { ...ag, hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "질문" }); // the same event again
  runHook(dg, "antigravity", { ...ag, hookEventName: "PreInvocation", invocationNum: 1, lastUserInput: "질문" });
  fs.appendFileSync(tp, JSON.stringify({ type: "step", source: "MODEL", content: "답" }) + "\n");
  runHook(dg, "antigravity", { ...ag, hookEventName: "Stop", continuationActive: false });
  assert.deepEqual(soloLines(dg), soloLines(dc));
  assert.deepEqual(soloLines(dg).map((l) => l.kind), ["me", "say"]);
  assert.equal(sessionOf(dg).path, tp);
  assert.equal(sessionOf(dg).kind, "antigravity");
  assert.equal(runHook(dg, "antigravity", { ...ag, hookEventName: "PostToolUse" }), null);
  const n = soloLines(dg).length;
  runHook(dg, "antigravity", { ...ag, hookEventName: "Stop", continuationActive: true });
  assert.equal(soloLines(dg).length, n, "a retried Stop writes nothing more");
  runHook(dg, "antigravity", { hookEventName: "Stop", conversationId: "child", rootConversationId: "c1", transcriptPath: tp });
  assert.equal(soloLines(dg).length, n, "a subagent's Stop is dropped");
});

test("agent-hook lastReply: the newest model line of transcript.jsonl is the reply; a newer user line means none yet; a broken or missing file is empty", () => {
  const d = tmp();
  const put = (name, lines) => { const f = path.join(d, name); fs.writeFileSync(f, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n"); return f; };
  assert.equal(AH.lastReply(put("a.jsonl", [{ role: "user", content: "q" }, { role: "model", content: "첫 답" }, { role: "model", content: "마지막 답" }])), "마지막 답");
  assert.equal(AH.lastReply(put("b.jsonl", [{ type: "PLANNER_RESPONSE", response: "플래너 답" }, { type: "TOOL_CALL", text: "x" }])), "플래너 답");
  assert.equal(AH.lastReply(put("c.jsonl", [{ role: "assistant", content: [{ text: "한" }, { text: "둘" }] }])), "한\n둘");
  assert.equal(AH.lastReply(put("d.jsonl", [{ role: "model", content: "예전 답" }, { role: "user", content: "새 질문" }])), "");
  assert.equal(AH.lastReply(put("e.jsonl", [{ role: "model", content: "답" }, "{ not json", ""])), "답");
  assert.equal(AH.lastReply(put("f.jsonl", [{ role: "model", content: "  " }])), "");
  assert.equal(AH.lastReply(path.join(d, "missing.jsonl")), "");
  const big = path.join(d, "big.jsonl");
  fs.writeFileSync(big, `${JSON.stringify({ role: "model", content: "x".repeat(600 * 1024) })}\n${JSON.stringify({ role: "model", content: "끝" })}\n`);
  assert.equal(AH.lastReply(big), "끝", "only the tail is read");
  // toPayload fills Stop text from readReply for Antigravity only, and never when the payload has no transcript or is a subagent's.
  const seen = [];
  const rr = (f) => { seen.push(f); return "읽은 답"; };
  const tp = path.join(d, "transcript.jsonl");
  const stop = { hookEventName: "Stop", conversationId: "c", rootConversationId: "c", transcriptPath: tp };
  assert.equal(AH.toPayload("antigravity", stop, K, rr).last_assistant_message, "읽은 답");
  assert.deepEqual(seen, [tp]);
  assert.equal(AH.toPayload("antigravity", { ...stop, rootConversationId: "r" }, K, rr), null);
  AH.toPayload("antigravity", { hookEventName: "Stop", conversationId: "c" }, K, rr);
  assert.equal(seen.length, 1, "no transcript path: nothing to read");
  AH.toPayload("codex", { hook_event_name: "Stop", last_assistant_message: "x" }, K, rr);
  assert.equal(seen.length, 1);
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
  for (const [args, input] of [[["--agent", "codex"], JSON.stringify({ hook_event_name: "Stop", last_assistant_message: "x" })], [["--agent", "antigravity"], "not json"], [["--agent", "nope"], "{}"], [[], ""]]) {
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
test("session.recordOf: an Antigravity .jsonl transcript is accepted; kind and model are kept only for a non-Claude session", () => {
  assert.deepEqual(S.recordOf({ transcript_path: abs("g", "s.jsonl"), session_id: "s", agent_kind: "antigravity", model: "Gemini 3.7 Flash (Low)" }), { path: abs("g", "s.jsonl"), sid: "s", kind: "antigravity", model: "Gemini 3.7 Flash (Low)" }, "a model name keeps its spaces and brackets");
  assert.deepEqual(S.recordOf({ transcript_path: abs("c", "s.jsonl"), session_id: "s", agent_kind: "claude", model: "x" }), { path: abs("c", "s.jsonl"), sid: "s" });
  assert.equal(S.recordOf({ transcript_path: abs("c", "s.txt") }), null);
  const d = tmp();
  assert.equal(S.record({ HERDR_INBOX_DIR: d, HC_TERMINAL_ID: "t1" }, { hook_event_name: "Stop", transcript_path: abs("x", "r.jsonl"), session_id: "s", agent_kind: "codex", model: "gpt-5" }, NOW, d), true);
  assert.equal(S.record({ HERDR_INBOX_DIR: d, HC_TERMINAL_ID: "t1" }, { hook_event_name: "Stop", transcript_path: abs("x", "r.jsonl"), session_id: "s", agent_kind: "codex", model: "gpt-5-mini" }, NOW + 1, d), true); // a model switch is news
  assert.deepEqual(S.readAll(d, NOW), { t1: { path: abs("x", "r.jsonl"), sid: "s", kind: "codex", model: "gpt-5-mini" } });
});

test("collectModels / poCosts: a non-Claude session without a turn_context shows the model its hook named and is never priced", () => {
  const d = tmp();
  const tp = path.join(d, "rollout.jsonl");
  fs.writeFileSync(tp, JSON.stringify({ type: "response_item", payload: { type: "message" } }) + "\n");
  S.record({ HERDR_INBOX_DIR: d, HC_TERMINAL_ID: "t1" }, { hook_event_name: "Stop", transcript_path: tp, session_id: "s", agent_kind: "codex", model: "gpt-5.2-codex" }, Date.now(), d);
  S.record({ HERDR_INBOX_DIR: d, HC_TERMINAL_ID: "t2" }, { hook_event_name: "Stop", transcript_path: path.join(d, "g.jsonl"), session_id: "s", agent_kind: "antigravity" }, Date.now(), d);
  I.writePoSession(d, "room", { transcript_path: path.join(d, "g.jsonl"), session_id: "s", agent_kind: "antigravity", model: "Gemini 3.7 Flash (Low)" });
  const m = I.collectModels(d);
  assert.deepEqual(m, { models: { t1: "gpt-5.2-codex" }, poModels: { room: "gemini 3.7 flash (low)" } });
  assert.deepEqual(I.poCosts(d), {});
  assert.equal(I.readPoSession(d, "room").kind, "antigravity");
});

test("#479 modelOf / collectModels: a Codex rollout's last turn_context gives model and effort; the hook's model is the fallback", () => {
  const ctx = (model, effort) => JSON.stringify({ type: "turn_context", payload: { turn_id: "x", model, effort } });
  const msg = JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "model" }] } });
  assert.deepEqual(I.modelOf([ctx("gpt-6-luna", "low"), msg, ctx("gpt-6.2-sol", "high"), msg].join("\n")), { model: "gpt-6.2-sol", effort: "high" });
  assert.deepEqual(I.modelOf(ctx("gpt-6-luna", null)), { model: "gpt-6-luna", effort: "" });
  const d = tmp();
  const tp = path.join(d, "rollout.jsonl");
  fs.writeFileSync(tp, [ctx("gpt-6-luna", "low"), msg, ctx("gpt-6.2-sol", "medium"), msg].join("\n") + "\n");
  S.record({ HC_TERMINAL_ID: "t1" }, { hook_event_name: "Stop", transcript_path: tp, session_id: "s", agent_kind: "codex", model: "gpt-6-luna" }, Date.now(), d);
  S.record({ HC_TERMINAL_ID: "t2" }, { hook_event_name: "Stop", transcript_path: path.join(d, "missing.jsonl"), session_id: "s", agent_kind: "codex", model: "gpt-6-luna" }, Date.now(), d);
  I.writePoSession(d, "room", { transcript_path: tp, session_id: "s", agent_kind: "codex", model: "gpt-6-luna" });
  assert.deepEqual(I.collectModels(d), { models: { t1: "gpt-6.2-sol · medium", t2: "gpt-6-luna" }, poModels: { room: "gpt-6.2-sol · medium" } });
  assert.deepEqual(I.poCosts(d), {});
});

test("#479 modelOf / collectModels: a turn_context outside the 64 KiB tail is found by widening the read up to 1 MiB", () => {
  const d = tmp();
  const tp = path.join(d, "rollout.jsonl");
  const big = JSON.stringify({ type: "response_item", payload: { type: "function_call_output", output: "x".repeat(200 * 1024) } });
  fs.writeFileSync(tp, [JSON.stringify({ type: "turn_context", payload: { model: "gpt-6.2-sol", effort: "high" } }), big].join("\n") + "\n");
  S.record({ HC_TERMINAL_ID: "t1" }, { hook_event_name: "Stop", transcript_path: tp, session_id: "s", agent_kind: "codex", model: "gpt-6-luna" }, Date.now(), d);
  assert.deepEqual(I.collectModels(d).models, { t1: "gpt-6.2-sol · high" });
  const far = path.join(d, "far.jsonl");
  fs.writeFileSync(far, [JSON.stringify({ type: "turn_context", payload: { model: "gpt-6.2-sol", effort: "high" } }), "y".repeat(1100 * 1024)].join("\n") + "\n");
  S.record({ HC_TERMINAL_ID: "t2" }, { hook_event_name: "Stop", transcript_path: far, session_id: "s", agent_kind: "codex", model: "gpt-6-luna" }, Date.now(), d);
  assert.equal(I.collectModels(d).models.t2, "gpt-6-luna", "beyond 1 MiB: the hook's model, no effort");
});

test("#479 session.readAll / collectModels: records are read newest file first, so the badge caps keep the live sessions", () => {
  const d = tmp();
  const now = Date.now();
  const tp = path.join(d, "r.jsonl");
  fs.writeFileSync(tp, "\n");
  const rec = (id, model, ago) => {
    S.record({ HC_TERMINAL_ID: id }, { hook_event_name: "Stop", transcript_path: tp, session_id: "s", agent_kind: "codex", model }, now - ago, d);
    const t = (now - ago) / 1000;
    fs.utimesSync(path.join(d, S.DIR, `${id}.json`), t, t);
  };
  for (let i = 0; i < 40; i++) rec(`a${String(i).padStart(2, "0")}`, "gpt-old", 3600000 + i * 1000);
  rec("z9", "gpt-new", 0);
  assert.equal(Object.keys(S.readAll(d, now))[0], "z9");
  let m = I.collectModels(d, now).models;
  assert.equal(Object.keys(m).length, 40);
  assert.equal(m.z9, "gpt-new", "the newest of 41 is inside the cap of 40");
  assert.equal(m.a39, undefined, "the oldest one is the one left out");
  rec("old", "gpt-x", 8 * 86400000);
  assert.equal(S.readAll(d, now).old, undefined, "a file older than 7 days is not read");
  for (let i = 0; i < 41; i++) {
    const id = `p${String(i).padStart(2, "0")}`;
    I.writePoSession(d, id, { transcript_path: tp, session_id: "s", agent_kind: "codex", model: i === 40 ? "gpt-new" : "gpt-old" });
    const t = (now - (i === 40 ? 0 : 3600000 + i * 1000)) / 1000;
    fs.utimesSync(I.poSessionFile(d, id), t, t);
  }
  m = I.collectModels(d, now).poModels;
  assert.equal(Object.keys(m).length, 40);
  assert.equal(m.p40, "gpt-new", "the coordinator cap keeps the newest record too");
  assert.equal(m.p39, undefined);
});

test("seedSessions: only a Claude terminal is seeded from Claude's session files; Codex and Antigravity terminals are skipped", () => {
  const calls = [];
  const hc = (args) => { calls.push(args.join(" ")); return args[0] === "ls" ? { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t1", agent: "codex" }, { address: "t2", agent: "antigravity" }, { address: "t3", agent: "claude-code" }] }) } : { code: 1, stdout: "" }; };
  const r = I.seedSessions(tmp(), hc, { home: tmp(), now: NOW });
  assert.deepEqual(r, { seeded: 0, checked: 1 });
  assert.deepEqual(calls, ["ls --json", "get t3 --json"]);
});

test("liveName: a terminal titled after its CLI (codex, antigravity) has no live name, like claude", () => {
  for (const title of ["claude", "Codex", "antigravity", "agy"]) assert.equal(I.liveName({ name: "dev-1-x", title }), "", title);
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

function withHome(home, fn) {
  const prev = process.env.HOME;
  process.env.HOME = home;
  try { return fn(); } finally { if (prev === undefined) delete process.env.HOME; else process.env.HOME = prev; }
}

test("install hook --agent antigravity: ~/.gemini/config/hooks.json gets a herdr-inbox hook with PreInvocation / Stop and a seconds timeout; no ~/.gemini/antigravity-cli means skipped and nothing created", () => {
  const home = hookHome();
  const ah = tmp();
  fs.mkdirSync(path.join(ah, ".gemini", "antigravity-cli"), { recursive: true });
  const file = path.join(ah, ".gemini", "config", "hooks.json");
  withHome(ah, () => {
    const r = inst.hookSettings(home, file, false, NOW, "antigravity");
    assert.equal(r.status, "installed", r.error);
    const s = JSON.parse(fs.readFileSync(file, "utf8"));
    const cmd = `node "${path.join(home, "mods", "inbox", "agent-hook.cjs")}" --agent antigravity`;
    assert.deepEqual(Object.keys(s), ["herdr-inbox"]);
    assert.deepEqual(s["herdr-inbox"], { PreInvocation: [{ type: "command", command: cmd, timeout: 5 }], Stop: [{ type: "command", command: cmd, timeout: 5 }] });
    assert.equal(inst.hookSettings(home, file, false, NOW, "antigravity").status, "present");
    assert.equal(inst.hookSettings(home, file, true, NOW, "antigravity").status, "removed");
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {});
    assert.equal(inst.hookSettings(home, file, true, NOW, "antigravity").status, "absent");
  });
  const bare = tmp();
  const gone = path.join(bare, ".gemini", "config", "hooks.json");
  withHome(bare, () => assert.equal(inst.hookSettings(home, gone, false, NOW, "antigravity").status, "skipped"));
  assert.equal(fs.existsSync(path.join(bare, ".gemini")), false);
});

test("mergeHookAntigravity: installs the herdr-inbox name, reports present when equal, fixes a moved command, removes only our name and leaves every other hook alone", () => {
  const spec = { events: ["PreInvocation", "Stop"], timeout: 5 };
  const other = { "my-hook": { enabled: true, Stop: [{ type: "command", command: "other", timeout: 3 }] } };
  const a = inst.mergeHookAntigravity(other, "cmd1", false, spec);
  assert.equal(a.changed, true);
  assert.deepEqual(a.settings["my-hook"], other["my-hook"]);
  assert.deepEqual(a.settings[inst.AG_HOOK_NAME], { PreInvocation: [{ type: "command", command: "cmd1", timeout: 5 }], Stop: [{ type: "command", command: "cmd1", timeout: 5 }] });
  assert.deepEqual(Object.keys(other), ["my-hook"], "the input is not changed");
  assert.equal(inst.mergeHookAntigravity(a.settings, "cmd1", false, spec).changed, false, "present");
  const moved = inst.mergeHookAntigravity(a.settings, "cmd2", false, spec);
  assert.equal(moved.changed, true);
  assert.equal(moved.settings[inst.AG_HOOK_NAME].Stop[0].command, "cmd2");
  const r = inst.mergeHookAntigravity(a.settings, "cmd1", true, spec);
  assert.deepEqual(r, { settings: other, changed: true });
  assert.deepEqual(inst.mergeHookAntigravity(other, "cmd1", true, spec), { settings: other, changed: false }, "nothing of ours to remove");
  assert.deepEqual(inst.mergeHookAntigravity({}, "c", false, spec).settings[inst.AG_HOOK_NAME].Stop.length, 1);
  assert.throws(() => inst.mergeHookAntigravity([], "c", false, spec), /객체/);
  assert.throws(() => inst.mergeHookAntigravity({ [inst.AG_HOOK_NAME]: [] }, "c", false, spec), /모양/);
  assert.throws(() => inst.mergeHookAntigravity({ [inst.AG_HOOK_NAME]: null }, "c", true, spec), /모양/);
  // mergeHook routes to it by format; hookSpec says so.
  assert.equal(inst.hookSpec("antigravity").format, "antigravity");
  assert.equal(inst.mergeHook({}, "c", false, inst.hookSpec("antigravity")).settings[inst.AG_HOOK_NAME].PreInvocation[0].timeout, 5);
});

test("install hook: which CLIs one run touches (--agent, --settings, --remove, else Claude plus the CLIs whose folder exists)", () => {
  const env = { CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x", HOME: "/h" };
  assert.deepEqual(inst.hookAgents({ agent: "antigravity" }, env, () => false), ["antigravity"]);
  assert.deepEqual(inst.hookAgents({ settings: "/f" }, env, () => true), ["claude"]);
  assert.deepEqual(inst.hookAgents({ remove: true }, env, () => false), ["claude", "codex", "antigravity"]);
  assert.deepEqual(inst.hookAgents({}, env, (p) => p === path.join("/x")), ["claude", "codex"]);
  assert.deepEqual(inst.hookAgents({}, env, (p) => p === path.join("/h", ".gemini", "antigravity-cli")), ["claude", "antigravity"], "detected by ~/.gemini/antigravity-cli, not the hooks folder");
  assert.deepEqual(inst.hookAgents({}, env, (p) => p === path.join("/h", ".gemini", "config")), ["claude"]);
  assert.equal(inst.agentDirOf("antigravity", env), path.join("/h", ".gemini", "antigravity-cli"));
  assert.equal(inst.agentDirOf("codex", env), path.join("/x"));
  assert.equal(inst.hookFileOf("codex", env), path.join("/x", "hooks.json"));
  assert.equal(inst.hookFileOf("antigravity", env), path.join("/h", ".gemini", "config", "hooks.json"));
  assert.throws(() => inst.parseArgs(["hook", "--home", "/h", "--agent", "nope"]), /--agent/);
  assert.equal(inst.parseArgs(["hook", "--home", "/h", "--agent", "codex"]).agent, "codex");
  assert.equal(inst.parseArgs(["hook", "--home", "/h", "--agent", "antigravity"]).agent, "antigravity");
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
test("schedules: antigravity is a program; its argv has the model (with spaces), effort and --mode auto; claude and codex keep their auto-approval flags", () => {
  assert.deepEqual(SCH.PROGRAMS ?? K.IDS, ["claude", "codex", "antigravity"]);
  const tail = (a) => { const v = SCH.launchArgs({ id: "x", name: "n", ...a }, "s", "/w", {}, null, true); return v.slice(v.indexOf("--") + 1); };
  assert.deepEqual(tail({ program: "antigravity", model: "Gemini 3.7 Flash (Low)", effort: "high" }), ["agy", "--model", "Gemini 3.7 Flash (Low)", "--effort", "high", "--mode", "auto", ...AGY_SET()]);
  assert.deepEqual(tail({ program: "antigravity", model: "", effort: "" }), ["agy", "--mode", "auto", ...AGY_SET()]);
  assert.deepEqual(tail({ program: "claude", model: "opus", effort: "high" }), ["claude", "--model", "opus", "--effort", "high", "--permission-mode", "auto"]);
  assert.deepEqual(tail({ program: "codex", model: "", effort: "" }), ["codex", "--approve-for-me", ...CODEX_AUTO()]);
  const base = { name: "n", prompt: "p", schedule: { preset: "daily", time: "09:00" }, folder: { mode: "existing", path: os.tmpdir() } };
  assert.ok(!SCH.validateAutomation({ ...base, program: "antigravity", model: "Gemini 3.7 Flash (Low)" }).some((e) => e.includes("모델")));
  assert.ok(SCH.validateAutomation({ ...base, program: "claude", model: "Gemini 3.7 Flash (Low)" }).some((e) => e.includes("모델")), "spaces only for antigravity");
  assert.ok(SCH.validateAutomation({ ...base, program: "antigravity", model: "a;b" }).some((e) => e.includes("모델")));
  assert.ok(!SCH.validateAutomation({ ...base, program: "antigravity" }).some((e) => e.includes("프로그램")));
  assert.ok(SCH.validateAutomation({ ...base, program: "vim" }).some((e) => e.includes("프로그램")));
  const o = SCH.options({}, { agyModels: () => ["M One", "M Two"] });
  assert.deepEqual(o.antigravity, { models: ["M One", "M Two"] });
});

test("docs/multi-agent.md lists every ASSUMED value of agent-kinds.cjs", () => {
  const doc = fs.readFileSync(path.join(__dirname, "..", "..", "docs", "multi-agent.md"), "utf8");
  const part = doc.slice(doc.indexOf("## 실측 필요(추정값)"));
  for (const a of K.ASSUMED) assert.ok(part.includes(`\`${a.key}\``), a.key);
});

test("review fixes: an old program \"gemini\" in agent-cli.json drops its values, spaces in a model are Antigravity's only, a relaunch drops agy's prompt flags", () => {
  const CLI = require("../mods/inbox/agent-cli.cjs");
  assert.deepEqual(CLI.cleanRole({ program: "gemini", model: "flash", effort: "low", perm: "yolo" }), { program: "", model: "", effort: "", perm: "" });
  assert.equal(CLI.cleanRole({ program: "antigravity", model: "Gemini 3.7 Flash (Low)" }).model, "Gemini 3.7 Flash (Low)");
  assert.equal(CLI.cleanRole({ program: "codex", model: "Gemini 3.7 Flash (Low)" }).model, "");
  assert.ok(CLI.validateRole({ model: "A B" }, { program: "claude" }).error);
  assert.equal(CLI.validateRole({ model: "A B" }, { program: "antigravity" }).value.model, "A B");
  const U = require("../mods/settings/update.cjs");
  assert.deepEqual(U.agentFlags(["agy", "--model", "X Y", "-p", "do it", "--mode", "auto"]).flags, ["--model", "X Y", "--mode", "auto"]);
});

test("review fixes: --remove also takes the old Gemini hook out of ~/.gemini/settings.json, leaving the rest", () => {
  const home = tmp();
  const dir = path.join(home, ".gemini");
  fs.mkdirSync(dir);
  const file = path.join(dir, "settings.json");
  const ours = { type: "command", command: 'node "/m/mods/inbox/agent-hook.cjs" --agent gemini', timeout: 5000 };
  fs.writeFileSync(file, JSON.stringify({ theme: "x", hooks: { BeforeAgent: [{ hooks: [ours] }], AfterAgent: [{ hooks: [ours, { type: "command", command: "mine" }] }] } }, null, 2) + "\n");
  const r = inst.removeLegacyGeminiHook({ HOME: home }, NOW);
  assert.equal(r.status, "removed");
  assert.ok(fs.existsSync(r.backup));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { theme: "x", hooks: { AfterAgent: [{ hooks: [{ type: "command", command: "mine" }] }] } });
  assert.equal(inst.removeLegacyGeminiHook({ HOME: home }, NOW).status, "absent");
  assert.equal(inst.removeLegacyGeminiHook({ HOME: tmp() }, NOW).status, "absent");
});

test("agySessionSettings: keeps the person's permissions and adds the report rule once; the rule takes only the report line", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-set-"));
  const env = { HOME: home };
  assert.deepEqual(JSON.parse(K.agySessionSettings(env)), { permissions: { allow: [K.AGY_REPORT_RULE, K.agyNoteRule(env)] } });
  fs.mkdirSync(path.join(home, ".gemini", "antigravity-cli"), { recursive: true });
  const file = path.join(home, ".gemini", "antigravity-cli", "settings.json");
  fs.writeFileSync(file, JSON.stringify({ model: "x", permissions: { allow: ["command(git)", K.AGY_REPORT_RULE], deny: ["command(sudo)"] } }));
  assert.deepEqual(JSON.parse(K.agySessionSettings(env)), { permissions: { allow: ["command(git)", K.AGY_REPORT_RULE, K.agyNoteRule(env)], deny: ["command(sudo)"] } });
  const note = new RegExp(`^(?:${K.agyNoteRule(env).slice("command(regex:".length, -1)})$`);
  for (const ok of [`node ${home}/.config/herdr-app/mods/inbox/inbox-write.cjs note --text "원인 확인: a.cjs:3"`, 'node ~/.config/herdr-app/mods/inbox/inbox-write.cjs note --text "테스트 41 통과"']) assert.ok(note.test(ok), ok);
  for (const bad of ['node x/inbox-write.cjs note --text "a"', `node ${home}/x/../.config/herdr-app/mods/inbox/inbox-write.cjs note --text "a"`, 'node ~/.config/herdr-app/mods/inbox/inbox-write.cjs note --text "a" ; rm -rf /',
    'node ~/.config/herdr-app/mods/inbox/inbox-write.cjs note --text "$(id)"', 'node ~/.config/herdr-app/mods/inbox/inbox-write.cjs note --text "a`id`"', 'node ~/.config/herdr-app/mods/inbox/inbox-write.cjs note --text "a\nb"']) assert.ok(!note.test(bad), bad);
  const re = new RegExp(`^(?:${K.AGY_REPORT_RULE.slice("command(regex:".length, -1)})$`);
  for (const ok of ['hc send -- t1sr "$(cat report.txt)"', 'hc send -- t1sr "$(cat "$F")"', 'hc send -- t1 "$(cat /tmp/r.md)"', 'F=report3.txt\nhc send -- t1sr "$(cat "$F")"', 'F="/tmp/r.md"; hc send -- t1 "$(cat "$F")"']) assert.ok(re.test(ok), ok);
  for (const bad of ['hc send -- t1 "$(rm -rf x)"', 'hc send -- t1 "$(cat a; rm b)"', 'hc send -- t1 "$(cat a)" && rm b', 'rm -rf x; hc send -- t1 "$(cat a)"', 'F=$(rm x); hc send -- t1 "$(cat "$F")"', 'PATH=/tmp; hc send -- t1 "$(cat a)"']) assert.ok(!re.test(bad), bad);
  assert.equal(K.hcStateDir({ HOME: "/h" }), path.join("/h", ".local", "state", "herdr-core"));
  assert.equal(K.hcStateDir({ HOME: "/h", XDG_STATE_HOME: "/s" }), path.join("/s", "herdr-core"));
});
