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
  assert.equal(H.isHeadless({ CLAUDE_CODE_ENTRYPOINT: "cli" }, {}), false);
  assert.equal(H.isHeadless({}, {}), false);
  assert.equal(H.isHeadless({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, { agent_kind: "codex" }), false, "a Codex hook inherits the coordinator Claude's entry point: not its own");
});

test("codex: an exec rollout (session_meta source exec / originator codex_exec) is headless; the TUI, a missing or relative transcript are not", () => {
  const d = tmp();
  assert.equal(H.codexExec(rollout(d, { source: "exec", originator: "codex_exec" })), true);
  assert.equal(H.codexExec(rollout(d, { originator: "codex_exec" })), true);
  assert.equal(H.codexExec(rollout(d, { source: "exec" })), true);
  assert.equal(H.codexExec(rollout(d, {})), false);
  assert.equal(H.codexExec(rollout(d, { source: { subagent: "review" } })), false);
  assert.equal(H.codexExec(path.join(d, "missing.jsonl")), false);
  assert.equal(H.codexExec("rollout.jsonl"), false);
  assert.equal(H.codexExec(""), false);
  fs.writeFileSync(path.join(d, "other.jsonl"), JSON.stringify({ type: "event_msg", payload: { source: "exec" } }) + "\n");
  assert.equal(H.codexExec(path.join(d, "other.jsonl")), false, "only the session_meta line counts");
});

test("codex: a session_meta line longer than the head read still tells exec apart by its early fields", () => {
  const d = tmp(), big = "x".repeat(200 * 1024);
  assert.equal(H.codexExec(rollout(d, { source: "exec", originator: "codex_exec" }, big)), true);
  assert.equal(H.codexExec(rollout(d, {}, big)), false);
});

test("antigravity: the nearest agy above the hook decides (-p / --print / --prompt), not -i or --prompt-interactive", () => {
  const ps = fakePs({
    10: { ppid: 9, args: ["agy", "-p", "Reply", "ok"] },
    20: { ppid: 21, args: ["/bin/sh", "-c", "node", "hook"] }, 21: { ppid: 22, args: ["/Users/u/.local/bin/agy", "--print=hi"] },
    30: { ppid: 31, args: ["agy", "--mode", "auto", "--settings", "/x.json"] }, 31: { ppid: 1, args: ["agy", "-p", "outer"] },
    40: { ppid: 41, args: ["agy", "-i", "start"] }, 50: { ppid: 51, args: ["agy", "--prompt-interactive", "go"] },
    60: { ppid: 61, args: ["zsh"] }, 61: { ppid: 1, args: ["claude", "-p", "x"] },
    70: { ppid: 71, args: ["agy", "--prompt", "x"] },
  });
  assert.equal(H.agyPrint(10, ps), true);
  assert.equal(H.agyPrint(20, ps), true);
  assert.equal(H.agyPrint(30, ps), false, "an interactive agy stops the walk even when another agy above it runs -p");
  assert.equal(H.agyPrint(40, ps), false);
  assert.equal(H.agyPrint(50, ps), false);
  assert.equal(H.agyPrint(60, ps), false, "no agy above: not headless");
  assert.equal(H.agyPrint(70, ps), true);
  assert.equal(H.agyPrint(99, ps), false, "ps failing keeps the record");
  assert.equal(H.isHeadless({}, { agent_kind: "antigravity" }, { ps, pid: 10 }), true);
  assert.equal(H.isHeadless({}, { agent_kind: "antigravity" }, { ps, pid: 30 }), false);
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
