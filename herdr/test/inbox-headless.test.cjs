"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const H = require("../mods/inbox/headless.cjs");
const PH = require("../mods/inbox/po-hook.cjs");
const AH = require("../mods/inbox/agent-hook.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "herdr-headless-"));
function rollout(dir, meta, extra = "") {
  const f = path.join(dir, "rollout-2026-12-18T19-40-34-x.jsonl");
  fs.writeFileSync(f, JSON.stringify({ timestamp: "2026-12-18T10:40:34.576Z", type: "session_meta", payload: { id: "x", originator: "codex_cli_rs", source: "cli", ...meta, base_instructions: extra } }) + "\n" + JSON.stringify({ type: "event_msg" }) + "\n");
  return f;
}
const fakePs = (table) => (pid) => { if (!(pid in table)) throw new Error("no such process"); return table[pid]; };

test("claude: -p and the SDKs (CLAUDE_CODE_ENTRYPOINT sdk-*) are headless, the interactive CLI and an unknown entry point are not", () => {
  assert.equal(H.isHeadless({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, { hook_event_name: "UserPromptSubmit" }), true);
  assert.equal(H.isHeadless({ CLAUDE_CODE_ENTRYPOINT: "sdk-ts" }, {}), true);
  assert.equal(H.isHeadless({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, { hook_event_name: "Stop" }), true, "claude --print sets the same sdk-cli (checked on the Mac)");
  assert.equal(H.isHeadless({ CLAUDE_CODE_ENTRYPOINT: "cli" }, {}), false);
  assert.equal(H.isHeadless({}, {}), false);
  assert.equal(H.isHeadless({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, { agent_kind: "codex" }), false, "a Codex hook inherits the coordinator Claude's entry point: not its own");
});

test("codex: an exec rollout (session_meta source exec / originator codex_exec) is headless, the TUI is not; no session_meta line to read is unknown (null)", () => {
  const d = tmp();
  assert.equal(H.codexExec(rollout(d, { source: "exec", originator: "codex_exec" })), true);
  assert.equal(H.codexExec(rollout(d, { originator: "codex_exec" })), true);
  assert.equal(H.codexExec(rollout(d, { source: "exec" })), true);
  assert.equal(H.codexExec(rollout(d, {})), false);
  assert.equal(H.codexExec(rollout(d, { source: { subagent: "review" } })), false);
  assert.equal(H.codexExec(path.join(d, "missing.jsonl")), null);
  assert.equal(H.codexExec("rollout.jsonl"), null);
  assert.equal(H.codexExec(""), null);
  assert.equal(H.codexExec(undefined), null);
  fs.writeFileSync(path.join(d, "empty.jsonl"), "");
  assert.equal(H.codexExec(path.join(d, "empty.jsonl")), null);
  fs.writeFileSync(path.join(d, "other.jsonl"), JSON.stringify({ type: "event_msg", payload: { source: "exec" } }) + "\n");
  assert.equal(H.codexExec(path.join(d, "other.jsonl")), null, "only the session_meta line counts");
});

test("codex: a subagent of an exec run (its own rollout: source {subagent}, originator codex_exec, as seen on codex 0.179) is headless too", () => {
  const d = tmp();
  assert.equal(H.codexExec(rollout(d, { source: { subagent: { thread_spawn: { parent_thread_id: "p", depth: 1 } } }, originator: "codex_exec" })), true);
});

test("codex: a session_meta line longer than the head read still tells exec apart by its early fields", () => {
  const d = tmp(), big = "x".repeat(200 * 1024);
  assert.equal(H.codexExec(rollout(d, { source: "exec", originator: "codex_exec" }, big)), true);
  assert.equal(H.codexExec(rollout(d, {}, big)), false);
});

test("codex without a rollout to read: the nearest codex process above the hook decides by its subcommand (exec, exec resume, e)", () => {
  const ps = fakePs({
    10: { ppid: 11, args: ["/bin/sh", "-c", "node", "hook"] }, 11: { ppid: 12, args: ["/opt/homebrew/lib/node_modules/@openai/codex/vendor/bin/codex", "exec", "--sandbox", "read-only", "-"] },
    20: { ppid: 1, args: ["codex", "exec", "resume", "--last"] },
    30: { ppid: 1, args: ["codex", "e", "hi"] },
    40: { ppid: 1, args: ["codex", "-m", "gpt-6", "-c", "model_reasoning_effort=high", "exec", "x"] },
    50: { ppid: 1, args: ["node", "/opt/homebrew/bin/codex", "exec", "-"] },
    60: { ppid: 1, args: ["codex", "--model=gpt", "exec"] },
    70: { ppid: 1, args: ["codex", "-m", "gpt-6", "fix", "exec", "please"] },
    71: { ppid: 1, args: ["codex", "resume"] },
    72: { ppid: 1, args: ["codex", "app-server", "--remote-control", "--listen", "unix://"] },
    73: { ppid: 74, args: ["codex", "--yolo"] }, 74: { ppid: 1, args: ["codex", "exec", "outer"] },
    75: { ppid: 1, args: ["zsh"] },
  });
  for (const pid of [10, 20, 30, 40, 50, 60]) assert.equal(H.codexExecProcess(pid, ps), true, `pid ${pid}`);
  for (const pid of [70, 71, 72, 73, 75, 99]) assert.equal(H.codexExecProcess(pid, ps), false, `pid ${pid}`);
  const d = tmp();
  assert.equal(H.isHeadless({}, { agent_kind: "codex", transcript_path: path.join(d, "not-yet.jsonl") }, { ps, pid: 20 }), true);
  assert.equal(H.isHeadless({}, { agent_kind: "codex" }, { ps, pid: 30 }), true);
  assert.equal(H.isHeadless({}, { agent_kind: "codex" }, { ps, pid: 71 }), false);
  assert.equal(H.isHeadless({}, { agent_kind: "codex", transcript_path: rollout(d, {}) }, { ps, pid: 20 }), false, "a readable rollout wins over the process");
});

test("antigravity: the nearest agy above the hook decides by a print flag before its first plain argument; a -p inside the prompt does not count", () => {
  const ps = fakePs({
    10: { ppid: 9, args: ["agy", "-p", "Reply", "ok"] },
    20: { ppid: 21, args: ["/bin/sh", "-c", "node", "hook"] }, 21: { ppid: 22, args: ["/Users/u/.local/bin/agy", "--print=hi"] },
    30: { ppid: 31, args: ["agy", "--mode", "auto", "--settings", "/x.json"] }, 31: { ppid: 1, args: ["agy", "-p", "outer"] },
    40: { ppid: 41, args: ["agy", "-i", "start"] }, 50: { ppid: 51, args: ["agy", "--prompt-interactive", "go"] },
    60: { ppid: 61, args: ["zsh"] }, 61: { ppid: 1, args: ["claude", "-p", "x"] },
    70: { ppid: 71, args: ["agy", "--prompt", "x"] },
    80: { ppid: 1, args: ["agy", "fix", "-p", "flag"] },
    81: { ppid: 1, args: ["agy", "--mode", "auto", "fix", "the", "--print", "option"] },
    82: { ppid: 1, args: ["agy", "--mode", "auto", "--settings", "/x.json", "-p", "go"] },
    83: { ppid: 1, args: ["agy", "--dangerously-skip-permissions", "--print", "go"] },
  });
  for (const pid of [10, 20, 70, 82, 83]) assert.equal(H.agyPrint(pid, ps), true, `pid ${pid}`);
  for (const pid of [30, 40, 50, 60, 80, 81, 99]) assert.equal(H.agyPrint(pid, ps), false, `pid ${pid}`);
  assert.equal(H.isHeadless({}, { agent_kind: "antigravity" }, { ps, pid: 10 }), true);
  assert.equal(H.isHeadless({}, { agent_kind: "antigravity" }, { ps, pid: 80 }), false);
});

// The whole hook: nothing at all is written for a headless run (no session / turn record either), the interactive run keeps its records.
function hookRun(env, argv, raw) {
  return AH.main(argv, env, raw, (e, p) => PH.run(e, p, null, () => null));
}
const filesUnder = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()) : []);

test("po-hook: a codex exec run in a terminal's shell writes nothing under that terminal; the interactive Codex still records", () => {
  const d = tmp(), inbox = path.join(d, "inbox");
  const env = { HC_TERMINAL_ID: "t1wt", HERDR_INBOX_DIR: inbox, CLAUDE_CODE_ENTRYPOINT: "cli" };
  const raw = (tp) => ({ hook_event_name: "UserPromptSubmit", prompt: "You are a read-only code reviewer.", session_id: "s1", turn_id: "u1", transcript_path: tp, cwd: d, model: "gpt" });
  hookRun(env, ["--agent", "codex"], raw(rollout(d, { source: "exec", originator: "codex_exec" })));
  hookRun(env, ["--agent", "codex"], { ...raw(rollout(d, { source: "exec" })), hook_event_name: "Stop", last_assistant_message: "ok" });
  assert.deepEqual(filesUnder(inbox), []);
  const d2 = tmp();
  hookRun(env, ["--agent", "codex"], raw(rollout(d2, {})));
  assert.ok(filesUnder(inbox).some((f) => f.startsWith("session")), "the interactive session is still recorded");
});

test("po-hook: claude -p in a terminal's shell writes nothing; the interactive Claude still records", () => {
  const d = tmp(), inbox = path.join(d, "inbox");
  const p = { hook_event_name: "UserPromptSubmit", prompt: "hi", session_id: "s1", prompt_id: "p1", transcript_path: path.join(d, "s1.jsonl"), cwd: d };
  assert.equal(PH.run({ HC_TERMINAL_ID: "t1wt", HERDR_INBOX_DIR: inbox, CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, p, null, () => { throw new Error("hc must not be asked"); }), null);
  assert.deepEqual(filesUnder(inbox), []);
  PH.run({ HC_TERMINAL_ID: "t1wt", HERDR_INBOX_DIR: inbox, CLAUDE_CODE_ENTRYPOINT: "cli" }, p, null, () => null);
  assert.ok(filesUnder(inbox).length > 0);
});
