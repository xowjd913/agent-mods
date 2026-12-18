// node --test herdr/test/agent-multi-review.test.cjs
// Codex·Antigravity 지원 리뷰에서 나온 고침: 설치 순서(Codex 계정 hooks.json 링크), 경로 없는 세션 기록, 터미널 종류 판별, 서브에이전트 턴, config.toml 만들기,
// 훅 단계 종료 코드, 노드 런타임 스크립트, 설치된 평평한 폴더의 require. 임시 HOME 만 쓴다.
"use strict";
require("./helpers/po-home.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const K = require("../agent-kinds/agent-kinds.cjs");
const I = require("../mods/inbox/inbox.cjs");
const S = require("../mods/inbox/session.cjs");
const AH = require("../mods/inbox/agent-hook.cjs");
const AA = require("../agent-account/agent-account.cjs");
const A = require("../mods/inbox/agents.cjs");
const U = require("../mods/settings/update.cjs");
const inst = require("../install.cjs");

const WIN = process.platform === "win32";
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "amr-")));
const quiet = (fn) => { const w = process.stdout.write; process.stdout.write = () => true; try { return fn(); } finally { process.stdout.write = w; } };
const INSTALL = path.join(__dirname, "..", "install.cjs");

// ---- 1) install order: Codex account folders get hooks.json after the hook step
test("hookFileOf codex: CODEX_HOME inside ~/.codex-accounts/ still targets the base ~/.codex/hooks.json; another CODEX_HOME is kept", () => {
  assert.equal(inst.hookFileOf("codex", { HOME: "/h", CODEX_HOME: "/h/.codex-accounts/work-1a2b3c" }), path.join("/h", ".codex", "hooks.json"));
  assert.equal(inst.hookFileOf("codex", { HOME: "/h", CODEX_HOME: "/elsewhere" }), path.join("/elsewhere", "hooks.json"));
  assert.equal(inst.hookFileOf("codex", { HOME: "/h" }), path.join("/h", ".codex", "hooks.json"));
});

function hookEnv(home) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"), HERDR_INBOX_DIR: path.join(home, ".herdr-inbox") };
  delete env.CODEX_HOME; delete env.GEMINI_CLI_HOME; delete env.GEMINI_API_KEY;
  return env;
}
function modHome() {
  const h = tmp();
  quiet(() => inst.installMods(h, { only: ["inbox"] }));
  return h;
}
const runInstall = (args, env) => spawnSync(process.execPath, [INSTALL, ...args], { encoding: "utf8", env });

test("install hook without --agent: Claude plus ~/.codex (found), no ~/.gemini/antigravity-cli (silently skipped), exit 0, and the Codex account made before gets its hooks.json link", { skip: WIN && "계정 추가는 윈도우를 지원하지 않는다" }, () => {
  const home = tmp(), mods = modHome();
  fs.mkdirSync(path.join(home, ".codex"));
  const ctx = AA.makeCtx({ home, env: { HOME: home, HERDR_INBOX_DIR: path.join(home, ".herdr-inbox") }, platform: "darwin" });
  const a = AA.add(ctx, AA.SPECS.codex, "A"); // first install: mods (sync) ran before hooks.json existed
  const dir = AA.dirFor(ctx, AA.SPECS.codex, a.id);
  assert.equal(fs.existsSync(path.join(dir, "hooks.json")), false);
  const r = runInstall(["hook", "--home", mods], hookEnv(home));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(home, ".claude", "settings.json")));
  assert.ok(JSON.parse(fs.readFileSync(path.join(home, ".codex", "hooks.json"), "utf8")).hooks.Stop);
  assert.doesNotMatch(r.stdout, /Antigravity/);
  assert.equal(fs.existsSync(path.join(home, ".gemini")), false);
  assert.ok(fs.lstatSync(path.join(dir, "hooks.json")).isSymbolicLink());
  assert.equal(fs.realpathSync(path.join(dir, "hooks.json")), fs.realpathSync(path.join(home, ".codex", "hooks.json")));
  assert.match(r.stdout, /Codex 계정 폴더 1개/);
});

test("install hook without --agent: with ~/.gemini/antigravity-cli present the hook goes into ~/.gemini/config/hooks.json (the folder is made), other names kept; --remove takes only ours", () => {
  const home = tmp(), mods = modHome();
  fs.mkdirSync(path.join(home, ".gemini", "antigravity-cli"), { recursive: true });
  const env = hookEnv(home);
  const r = runInstall(["hook", "--home", mods], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const file = path.join(home, ".gemini", "config", "hooks.json");
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(j), ["herdr-inbox"]);
  assert.deepEqual(Object.keys(j["herdr-inbox"]).sort(), ["PreInvocation", "Stop"]);
  assert.match(j["herdr-inbox"].Stop[0].command, /agent-hook\.cjs" --agent antigravity$/);
  assert.equal(j["herdr-inbox"].Stop[0].timeout, 5);
  j.mine = { Stop: [{ type: "command", command: "keep-me", timeout: 1 }] };
  fs.writeFileSync(file, JSON.stringify(j));
  assert.equal(runInstall(["hook", "--home", mods], env).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).mine.Stop[0].command, "keep-me");
  const rm = runInstall(["hook", "--home", mods, "--remove"], env);
  assert.equal(rm.status, 0, rm.stdout + rm.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { mine: j.mine });
});

test("install hook: a broken Antigravity file is a warning without --agent (exit 0, --solo still applied) and an error with --agent antigravity (exit 1)", () => {
  const home = tmp(), mods = modHome();
  fs.mkdirSync(path.join(home, ".gemini", "antigravity-cli"), { recursive: true });
  fs.mkdirSync(path.join(home, ".gemini", "config"));
  fs.writeFileSync(path.join(home, ".gemini", "config", "hooks.json"), "{ not json");
  const env = hookEnv(home);
  const r = runInstall(["hook", "--home", mods, "--solo"], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Antigravity 워커 보고 훅을 넣지 못했습니다/);
  assert.ok(fs.existsSync(path.join(home, ".claude", "settings.json")), "Claude hook still installed");
  assert.equal(I.soloEnabled(env.HERDR_INBOX_DIR), true, "solo handling not skipped");
  assert.equal(runInstall(["hook", "--home", mods, "--agent", "antigravity"], env).status, 1);
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), "{ broken");
  assert.equal(runInstall(["hook", "--home", mods], env).status, 1, "the Claude hook keeps its exit code");
});

// ---- 2) a non-Claude session without transcript_path
test("session record: a Codex payload with transcript_path null keeps {sid, kind, model}; the readers tolerate the missing path", () => {
  assert.deepEqual(S.recordOf({ transcript_path: null, session_id: "s", agent_kind: "codex", model: "gpt-5.5" }), { sid: "s", kind: "codex", model: "gpt-5.5" });
  assert.equal(S.recordOf({ transcript_path: null, session_id: "s" }), null, "Claude still needs a path");
  assert.equal(S.recordOf({ transcript_path: "", agent_kind: "codex" }), null, "nothing to show");
  const d = tmp();
  assert.equal(S.record({ HC_TERMINAL_ID: "t1" }, { hook_event_name: "Stop", transcript_path: "", session_id: "s", agent_kind: "codex", model: "gpt-5.5" }, Date.now(), d), true);
  assert.deepEqual(S.readAll(d), { t1: { sid: "s", kind: "codex", model: "gpt-5.5" } });
  assert.equal(I.writePoSession(d, "room", { transcript_path: "", session_id: "s", agent_kind: "codex", model: "gpt-5.5" }), true);
  assert.deepEqual(I.readPoSession(d, "room"), { sid: "s", kind: "codex", model: "gpt-5.5" });
  assert.deepEqual(I.collectModels(d), { models: { t1: "gpt-5.5" }, poModels: { room: "gpt-5.5" } });
  assert.deepEqual(I.poCosts(d), {});
  assert.deepEqual(I.roomFolders(d), {});
  assert.deepEqual(I.roomConfigDirs(d), {});
  assert.equal(I.checkRemote(d, "room", 999999, { psRun: () => null }).on, false);
});

// ---- 5) kindOfTerminal: only the program's own name
test("kindOfTerminal: `vim claude` and `less ~/x/codex` are not agent sessions; node/bun/deno running the CLI script are", () => {
  assert.equal(K.kindOfTerminal({ foreground: { name: "vim", argv: ["vim", "claude"] } }), null);
  assert.equal(K.kindOfTerminal({ foreground: { name: "less", argv: ["less", "/home/x/codex"] } }), null);
  assert.equal(K.kindOfTerminal({ foreground: { name: "node", argv: ["node", "--no-warnings", "/opt/bin/agy", "codex"] } }), "antigravity");
  assert.equal(K.kindOfTerminal({ foreground: { name: "bun", argv: ["/usr/bin/bun", "/x/claude.js"] } }), "claude");
  assert.equal(K.kindOfTerminal({ foreground: { name: "node", argv: ["node", "/x/server.js", "/x/codex"] } }), null);
  assert.equal(K.kindOfTerminal({ foreground: { name: "codex", argv: [] } }), "codex");
});

// ---- 6) Codex subagent turns
test("agent-hook: a Codex Stop / UserPromptSubmit carrying agent_id (a subagent thread) is dropped; subagent start/stop and the parent's turns pass", () => {
  assert.equal(AH.toPayload("codex", { hook_event_name: "Stop", agent_id: "a1", last_assistant_message: "x" }), null);
  assert.equal(AH.toPayload("codex", { hook_event_name: "UserPromptSubmit", agent_id: "a1", prompt: "x" }), null);
  assert.equal(AH.toPayload("codex", { hook_event_name: "Stop", last_assistant_message: "x" }).hook_event_name, "Stop");
  assert.equal(AH.toPayload("codex", { hook_event_name: "SubagentStart", agent_id: "a1" }).hook_event_name, "SubagentStart");
  assert.equal(AH.toPayload("claude", { hook_event_name: "Stop", agent_id: "a1" }).agent_id, "a1", "Claude payloads go through as they are");
  assert.ok(K.ASSUMED.some((a) => a.key === "subTurn.codex"));
});

// ---- 7, 8) Codex account config.toml
test("withFileStore: a `[` row of a multi-line top-level array is no table header; the existing top-level key is replaced, not duplicated", () => {
  const out = AA.withFileStore('notify = [\n["a"],\n]\ncli_auth_credentials_store = "keyring"\n[x]');
  assert.equal(out, `notify = [\n["a"],\n]\n${AA.FILE_STORE}\n[x]`);
  assert.equal((out.match(/cli_auth_credentials_store/g) || []).length, 1);
  assert.equal(AA.withFileStore('[[arr]] # c\ncli_auth_credentials_store = "keyring"\n'), `${AA.FILE_STORE}\n[[arr]] # c\ncli_auth_credentials_store = "keyring"\n`);
});

test("ensureConfig: every sync copies ~/.codex/config.toml again (later changes reach the account) and keeps the file store line", { skip: WIN && "계정 추가는 윈도우를 지원하지 않는다" }, () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, ".codex"));
  const base = path.join(home, ".codex", "config.toml");
  fs.writeFileSync(base, 'model = "a"\n');
  const ctx = AA.makeCtx({ home, env: { HOME: home }, platform: "darwin" });
  const a = AA.add(ctx, AA.SPECS.codex, "A");
  const cfg = path.join(AA.dirFor(ctx, AA.SPECS.codex, a.id), "config.toml");
  assert.equal(fs.readFileSync(cfg, "utf8"), `${AA.FILE_STORE}\nmodel = "a"\n`);
  fs.writeFileSync(base, 'model = "b"\n[mcp_servers.x]\ncommand = "y"\n');
  assert.equal(AA.sync(ctx, AA.SPECS.codex).accounts[0].config, "copied");
  assert.equal(fs.readFileSync(cfg, "utf8"), `${AA.FILE_STORE}\nmodel = "b"\n[mcp_servers.x]\ncommand = "y"\n`);
  assert.equal(AA.sync(ctx, AA.SPECS.codex).accounts[0].config, "kept");
  assert.doesNotMatch(fs.readFileSync(base, "utf8"), /cli_auth_credentials_store/, "the base file is never touched");
});

// ---- 9) roomShowsUsage
test("roomShowsUsage (inbox main.js): hc's agent value comes before the program name, so a shell program name does not hide a Codex coordinator", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  const line = src.split("\n").find((l) => l.startsWith("const roomShowsUsage = "));
  const f = new Function(`${line}\nreturn roomShowsUsage;`)();
  assert.equal(f({ agent: "codex", program: { name: "zsh" } }), false);
  assert.equal(f({ agent: "", program: { name: "agy" } }), false);
  assert.equal(f({ agent: "claude-code", program: { name: "zsh" } }), true);
  assert.equal(f(undefined), true);
});

// ---- 10) node runtime: the first non-flag argument
test("procKind (inbox.cjs, main.js copy) and update.cjs kindOfProc: node runs the CLI script given after its flags", () => {
  for (const f of [{ argv: ["node", "/x/agy"] }, { argv: ["node", "--flag", "/x/agy"] }, { name: "node", argv: ["/usr/bin/node", "--a", "--b", "/x/agy"] }]) {
    assert.equal(I.procKind(f), "antigravity", JSON.stringify(f)); // the kind id, also for the agy binary
    assert.equal(U.kindOfProc(f), "antigravity", JSON.stringify(f));
  }
  assert.equal(I.procKind({ argv: ["node", "/x/app.js", "/x/agy"] }), null);
  assert.equal(U.kindOfProc({ argv: ["vim", "claude"] }), null);
  const block = (src) => src.slice(src.indexOf("const AGENT_BIN = "), src.indexOf("// The agent process of a terminal from `hc get"));
  const read = (p) => fs.readFileSync(path.join(__dirname, "..", "mods", "inbox", p), "utf8").replace(/\r\n/g, "\n");
  assert.ok(block(read("inbox.cjs")).includes("function procKind"));
  assert.equal(block(read("main.js")), block(read("inbox.cjs")), "main.js keeps the same procKind block");
});

// ---- 13) rulePerm message
test("agents.cjs rulePerm: the error lists the template program's perms (Codex), Claude's when no program", () => {
  const base = { name: "rev", role: "리뷰", model: "sonnet", effort: "medium" };
  assert.match(A.validateTemplate({ ...base, program: "codex", perm: "nope" }, { templates: [] }).error, /Codex에서 default, auto 중/);
  assert.match(A.validateTemplate({ ...base, perm: "nope" }, { templates: [] }).error, /^권한\(perm\)은 default, acceptEdits/);
  assert.equal(A.validateTemplate({ ...base, program: "codex", perm: "auto" }, { templates: [] }).error, undefined);
});

// ---- the flat installed copy
test("installed inbox folder: agent-hook.cjs loads ./agent-kinds.cjs and ./po-hook.cjs from the same flat folder", () => {
  const mods = modHome();
  const dir = path.join(mods, "mods", "inbox");
  const d = tmp();
  const code = `
    const AH = require(${JSON.stringify(path.join(dir, "agent-hook.cjs"))});
    const p = AH.toPayload("codex", { hook_event_name: "Stop", last_assistant_message: "x", session_id: "s" });
    AH.main(["--agent", "codex"], { HERDR_INBOX_DIR: ${JSON.stringify(d)} }, { hook_event_name: "Stop", last_assistant_message: "x" });
    process.stdout.write(JSON.stringify({ ev: p.hook_event_name, files: Object.keys(require.cache) }));`;
  const r = spawnSync(process.execPath, ["-e", code], { encoding: "utf8", env: { ...process.env, HERDR_INBOX_DIR: d }, cwd: os.tmpdir() });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.equal(o.ev, "Stop");
  assert.ok(o.files.includes(path.join(dir, "agent-kinds.cjs")), "flat agent-kinds.cjs");
  assert.ok(o.files.includes(path.join(dir, "po-hook.cjs")), "flat po-hook.cjs");
  assert.ok(!o.files.some((f) => f.startsWith(path.join(__dirname, ".."))), "nothing from the repository");
});
