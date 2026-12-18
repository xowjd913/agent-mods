// node --test herdr/test/update.test.cjs
// 설정 창 갱신 칸의 도우미(settings/update.cjs). 순수 규칙과, 임시 git 저장소·가짜 hc·npx로 run 전체를 돌려 본다.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const AK = require("../agent-kinds/agent-kinds.cjs");
const CODEX_AUTO = () => process.platform === "win32" ? [] : ["--add-dir", AK.hcStateDir(), "--add-dir", AK.inboxDirOf(), "-c", "sandbox_workspace_write.network_access=true"];
const AGY_SET = () => ["--settings", AK.agySessionSettings()];
const sh = (a) => `'${String(a).replace(/'/g, `'\\''`)}'`;
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const U = require("../mods/settings/update.cjs");

test("agentFlags: 실행 중인 CLI를 알아보고 그 CLI의 이어 하기·원격 플래그만 뺀다", () => {
  assert.deepEqual(U.agentFlags(["/opt/homebrew/bin/codex", "resume", "0199-abc", "-m", "gpt-5", "-c", "model_reasoning_effort=high", "--approve-for-me"]), { kind: "codex", flags: ["-m", "gpt-5", "-c", "model_reasoning_effort=high", "--approve-for-me"] });
  assert.deepEqual(U.agentFlags(["codex", "resume", "--last", "-m", "x"]), { kind: "codex", flags: ["-m", "x"] });
  assert.deepEqual(U.agentFlags(["codex", "-c", "a=b"]), { kind: "codex", flags: ["-c", "a=b"] }, "Codex -c는 설정이라 남긴다");
  assert.deepEqual(U.agentFlags(["node", "/u/lib/node_modules/.bin/agy", "--conversation", "c-1", "--continue", "-c", "--remote-control", "--model", "Gemini 3.7 Flash (Low)", "--mode", "plan"]), { kind: "antigravity", flags: ["--model", "Gemini 3.7 Flash (Low)", "--mode", "plan"] });
  assert.deepEqual(U.agentFlags(["agy", "--effort", "high"]), { kind: "antigravity", flags: ["--effort", "high"] });
  assert.deepEqual(U.agentFlags(["claude", "-c", "--model", "x"]), { kind: "claude", flags: ["--model", "x"] }, "Claude -c는 이어 하기라 뺀다");
  assert.equal(U.agentFlags(["agy", "hello"]), null);
  assert.equal(U.agentFlags(["vim"]), null);
});

test("relaunchLine: CLI마다 그 바이너리로, 원격 이름은 Claude만, 계정 폴더도 Claude만", () => {
  assert.equal(U.relaunchLine({ cwd: "/w/a", argv: ["codex", "-m", "gpt-5"], acctDir: "/h/.claude-accounts/w" }), "cd '/w/a' && codex '-m' 'gpt-5'");
  assert.equal(U.relaunchLine({ cwd: "/w/a", argv: ["node", "/x/agy", "--mode", "plan"] }), "cd '/w/a' && agy '--mode' 'plan'");
  assert.equal(U.relaunchLine({ cwd: "/w/a", argv: ["codex"] }), "cd '/w/a' && codex");
  // 플래그를 못 읽으면 agent-cli.json의 코디네이터 값, 그것도 없으면 Claude 기본
  assert.equal(U.relaunchLine({ cwd: "/w/a", argv: null, choice: { program: "codex", model: "", effort: "high", perm: "auto" } }), `cd '/w/a' && codex '-c' 'model_reasoning_effort=high' '--approve-for-me'${CODEX_AUTO().map((a) => ` ${sh(a)}`).join("")}`);
  assert.equal(U.relaunchLine({ cwd: "/w/a", argv: null, choice: { program: "antigravity", model: "Gemini 3.7 Flash (Low)", effort: "low", perm: "" } }), `cd '/w/a' && agy '--model' 'Gemini 3.7 Flash (Low)' '--effort' 'low' ${AGY_SET().map(sh).join(" ")}`);
  assert.equal(U.relaunchLine({ cwd: "/w/a", argv: null, choice: { program: "claude", model: "opus", effort: "high", perm: "" }, acctDir: "/h/.claude-accounts/w" }), "cd '/w/a' && CLAUDE_CONFIG_DIR='/h/.claude-accounts/w' claude '--model' 'opus' '--effort' 'high'");
  assert.equal(U.relaunchLine({ cwd: "/w/a", argv: null }), "cd '/w/a' && claude '--model' 'claude-sonnet-5-5' '--effort' 'medium'");
  assert.equal(U.relaunchLine({ cwd: "/w/a", argv: null, remote: true }), "cd '/w/a' && claude '--model' 'claude-sonnet-5-5' '--effort' 'medium' '--remote-control' '코디네이터 · a'");
  assert.equal(U.relaunchLine({ cwd: "/w/a", argv: ["codex"], remote: true }), "cd '/w/a' && codex", "Codex has no Remote Control flag");
  assert.equal(U.resumeLine("codex"), "$coordinator resume");
  assert.equal(U.resumeLine("antigravity"), "/coordinator resume");
  assert.equal(U.resumeLine("claude"), U.RESUME_LINE);
});

test("termOf: 앞 프로그램이 codex·agy(node 스크립트)여도 에이전트로 보고 종류를 적는다", () => {
  const get = (fg) => JSON.stringify({ state: "live", exit_code: null, argv: ["-zsh"], keep: true, status: { state: "idle" }, foreground: { cwd: "/w", ...fg } });
  assert.equal(U.termOf(get({ pid: 7, name: "codex", argv: ["codex"] })).kind, "codex");
  assert.equal(U.termOf(get({ pid: 7, name: "node", argv: ["node", "/x/bin/agy"] })).kind, "antigravity");
  assert.equal(U.termOf(get({ pid: 7, name: "vim", argv: ["vim", "claude"] })).pid, null, "인자에 이름이 있어도 에이전트가 아니다");
  assert.equal(U.termOf(get({ pid: 7, name: "zsh", argv: ["-zsh"] })).kind, null);
});

test("claudeFlags: 이어 하기·옛 원격 이름은 빼고 나머지 플래그는 그대로, 프롬프트로 시작한 세션은 null", () => {
  assert.deepEqual(U.claudeFlags(["/Users/u/.local/bin/claude", "--model", "claude-opus-5-5", "--remote-control", "코디네이터 · a", "--resume", "abc", "-c", "--permission-mode", "auto"]), ["--model", "claude-opus-5-5", "--permission-mode", "auto"]);
  assert.deepEqual(U.claudeFlags(["node", "/x/cli.js", "--effort", "high"]), ["--effort", "high"]);
  assert.deepEqual(U.claudeFlags(["claude", "--remote-control"]), []);
  assert.equal(U.claudeFlags(["claude", "hello"]), null);
  assert.equal(U.claudeFlags(["zsh"]), null);
  assert.equal(U.claudeFlags(null), null);
});

test("relaunchLine: 같은 폴더·플래그로, 원격이 켜져 있던 경우만 원격 이름은 코디네이터 · <폴더>, 계정 폴더는 CLAUDE_CONFIG_DIR", () => {
  assert.equal(U.relaunchLine({ cwd: "/V/herdr-mods", argv: ["claude", "--model", "x"], remote: true }), "cd '/V/herdr-mods' && claude '--model' 'x' '--remote-control' '코디네이터 · herdr-mods'");
  assert.equal(U.relaunchLine({ cwd: "/V/herdr-mods", argv: ["claude", "--model", "x"] }), "cd '/V/herdr-mods' && claude '--model' 'x'");
  assert.equal(U.relaunchLine({ cwd: "/a/it's", argv: null, acctDir: "/h/.claude-accounts/w", remote: true }),
    "cd '/a/it'\\''s' && CLAUDE_CONFIG_DIR='/h/.claude-accounts/w' claude '--model' 'claude-sonnet-5-5' '--effort' 'medium' '--remote-control' '코디네이터 · it'\\''s'");
  assert.equal(U.relaunchLine({ cwd: "rel/dir", argv: null }), "");
  assert.equal(U.relaunchLine({ cwd: "/a\nb", argv: null }), "");
});

test("remoteWasOn: 원격 플래그로 시작했거나 인박스 원격 기록이 그 프로세스를 가리킬 때만 켜진 것으로 본다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rwo-"));
  assert.equal(U.remoteWasOn(dir, 42, ["claude", "--remote-control", "x"]), true);
  assert.equal(U.remoteWasOn(dir, 42, ["claude"]), false, "no record folder");
  fs.mkdirSync(path.join(dir, "po-remote"));
  fs.writeFileSync(path.join(dir, "po-remote", "a.json"), JSON.stringify({ on: true, pid: 41, start: "x" }));
  assert.equal(U.remoteWasOn(dir, 42, ["claude"]), false, "a record of another process");
  fs.writeFileSync(path.join(dir, "po-remote", "b.json"), JSON.stringify({ on: true, pid: 42, start: "x" }));
  assert.equal(U.remoteWasOn(dir, 42, ["claude"]), true);
  assert.equal(U.remoteWasOn(dir, null, ["claude"]), false);
});

test("acctDirOf: <home>/.claude-accounts/<id>만 받는다", () => {
  assert.equal(U.acctDirOf(JSON.stringify({ ok: true, dir: "/h/.claude-accounts/work" }), "/h"), "/h/.claude-accounts/work");
  assert.equal(U.acctDirOf(JSON.stringify({ ok: true, dir: "/h/.claude-accounts/../x" }), "/h"), null);
  assert.equal(U.acctDirOf(JSON.stringify({ ok: false, dir: "/h/.claude-accounts/work" }), "/h"), null);
  assert.equal(U.acctDirOf("nope", "/h"), null);
});

test("changedAreas: relay는 remote/relay·pwa, bridge는 remote/bridge와 bridge가 불러 쓰는 inbox .cjs, 모르면 모두", () => {
  assert.deepEqual(U.changedAreas(null), { relay: true, bridge: true });
  assert.deepEqual(U.changedAreas([]), { relay: false, bridge: false });
  assert.deepEqual(U.changedAreas(["remote/pwa/app.js"]), { relay: true, bridge: false });
  assert.deepEqual(U.changedAreas(["remote/relay/src/index.js"]), { relay: true, bridge: false });
  assert.deepEqual(U.changedAreas(["herdr/mods/inbox/inbox.cjs"]), { relay: false, bridge: true });
  assert.deepEqual(U.changedAreas(["herdr/mods/inbox/main.js", "docs/x.md"]), { relay: false, bridge: false });
});

test("sessionsOf: 허브 role은 코디네이터, worker role이나 이름 패턴은 워커, 꺼진 터미널은 뺀다", () => {
  const names = { labelRole: "role", hubRole: "coordinator", agentRole: "worker", agentName: "^dev-[a-z0-9-]+$" };
  const r = U.sessionsOf({ terminals: [
    { address: "a", name: "코디", labels: { role: "coordinator" } },
    { address: "b", name: "dev-1-x", labels: {} },
    { address: "c", name: "w", labels: { role: "worker" } },
    { address: "d", name: "dev-2", state: "dead", labels: { role: "worker" } },
    { address: "e", name: "zsh", labels: {} },
  ] }, names);
  assert.deepEqual(r.coords.map((x) => x.address), ["a"]);
  assert.deepEqual(r.workers.map((x) => x.address), ["b", "c"]);
  assert.deepEqual(U.sessionsOf({ terminals: [{ address: "a", labels: { role: "coordinator" } }] }, { ...names, hubRole: "" }).coords, []);
});

test("checkConfig: 절대 경로·브랜치 이름·작업 checkout과 다른 워크트리", () => {
  assert.equal(U.checkConfig({ playbookDir: "/a", modsRepo: "/b", branch: "feature/x", worktree: "/c" }), "");
  assert.match(U.checkConfig({ playbookDir: "rel" }), /절대 경로/);
  assert.match(U.checkConfig({ branch: "-x" }), /브랜치/);
  assert.match(U.checkConfig({ branch: "a b" }), /브랜치/);
  assert.match(U.checkConfig({ modsRepo: "/b", worktree: "/b/" }), /달라야/);
});

// ---- run 전체 ----
const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (f, text, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); if (mode) fs.chmodSync(f, mode); };

// 가짜 hc: 상태 파일의 터미널을 ls·get으로 보여 주고, /exit·셸 줄·Esc에 맞춰 바꾸며, 보낸 것을 남긴다.
const FAKE_HC = `#!/usr/bin/env node
const fs = require("fs"); const f = process.env.FAKE_HC_STATE; const s = JSON.parse(fs.readFileSync(f, "utf8"));
const a = process.argv.slice(2); const save = () => fs.writeFileSync(f, JSON.stringify(s));
const T = (x) => s.terms[x];
if (a[0] === "ls") { process.stdout.write(JSON.stringify({ terminals: Object.entries(s.terms).map(([address, t]) => ({ address, name: t.name, state: "live", labels: t.labels })) })); process.exit(0); }
if (a[0] === "get") { const t = T(a[1]); if (!t) process.exit(1); process.stdout.write(JSON.stringify({ state: "live", exit_code: null, status: { state: t.status }, argv: ["-zsh"], keep: true, foreground: t.fg })); process.exit(0); }
if (a[0] === "keys") { T(a[1]).status = "idle"; s.sent.push([a[1], "<esc>"]); save(); process.exit(0); }
if (a[0] === "send") { const addr = a[3], text = a[4], t = T(addr); s.sent.push([addr, text]);
  if (text === "/exit" || text === "/quit") { t.fg = { pid: 100, name: "zsh", argv: ["-zsh"], cwd: t.fg.cwd }; save(); process.stdout.write('{"started":true}'); process.exit(0); }
  if (text.startsWith("cd ")) { const bin = (text.match(/&& (?:\\S+=\\S+ )?([a-z]+)/) || [])[1] || "claude"; t.fg = { pid: 900 + s.sent.length, name: bin, argv: [bin, "--model", "m"], cwd: t.fg.cwd }; t.status = "idle"; save(); process.stdout.write('{"started":false}'); process.exit(0); }
  save(); process.stdout.write('{"started":true,"turn":1}'); process.exit(0); }
process.exit(2);
`;

function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "upd-"));
  const marks = path.join(root, "marks");
  fs.mkdirSync(marks);
  // 규칙 저장소: origin(bare) + main checkout
  git(root, "init", "-q", "--bare", "-b", "main", "pb-origin.git");
  git(root, "clone", "-q", path.join(root, "pb-origin.git"), "pb-seed");
  write(path.join(root, "pb-seed", "setup.sh"), `echo setup >> "${marks}/setup.log"\n`);
  git(path.join(root, "pb-seed"), "add", "-A"); git(path.join(root, "pb-seed"), "commit", "-qm", "p1"); git(path.join(root, "pb-seed"), "push", "-q", "origin", "HEAD:main");
  git(root, "clone", "-q", path.join(root, "pb-origin.git"), "agent-playbook");
  // 모드 저장소: origin(bare, develop) + checkout
  git(root, "init", "-q", "--bare", "-b", "develop", "mods-origin.git");
  git(root, "clone", "-q", path.join(root, "mods-origin.git"), "mods-seed");
  const seed = path.join(root, "mods-seed");
  write(path.join(seed, "herdr", "install.sh"), `echo "$* $HERDR_APP_HOME" >> "${marks}/install.log"\n`);
  write(path.join(seed, "remote", "relay", "wrangler.toml"), "name = 'x'\n");
  write(path.join(seed, "remote", "bridge", "bridge.cjs"), `require("fs").appendFileSync(${JSON.stringify(path.join(marks, "bridge.log"))}, process.argv[2] + "\\n");\n`);
  git(seed, "add", "-A"); git(seed, "commit", "-qm", "m1"); git(seed, "push", "-q", "origin", "HEAD:develop");
  git(root, "clone", "-q", path.join(root, "mods-origin.git"), "herdr-mods");
  const bin = path.join(root, "bin");
  write(path.join(bin, "npx"), `#!/bin/sh\necho "$* $(pwd)" >> "${marks}/npx.log"\n`, 0o755);
  write(path.join(bin, "hc"), FAKE_HC, 0o755);
  const hcState = path.join(root, "hc.json");
  const term = (name, role, status, claude) => ({ name, labels: { role }, status, fg: claude ? { pid: 500, name: "claude", argv: ["claude", "--model", "opus", "--remote-control", "old"], cwd: "/w/herdr-mods" } : { pid: 100, name: "zsh", cwd: "/w" } });
  fs.writeFileSync(hcState, JSON.stringify({ terms: { "w1.t1": term("코디네이터 · herdr-mods", "coordinator", "idle", true), "w1.t2": term("dev-1-x", "worker", "working", true) }, sent: [] }));
  const app = path.join(root, "app");
  write(path.join(app, "profile.json"), JSON.stringify({ v: 1, preset: "coordinator" }));
  const env = { ...process.env, ...GIT_ENV, HOME: root, PATH: `${bin}${path.delimiter}${process.env.PATH}`, HERDR_HC: path.join(bin, "hc"), FAKE_HC_STATE: hcState, HERDR_INBOX_PROFILE: path.join(app, "profile.json") };
  const cli = (...args) => { const r = spawnSync(process.execPath, [path.join(__dirname, "..", "mods", "settings", "update.cjs"), ...args, "--home", app], { env, encoding: "utf8" }); return JSON.parse(r.stdout.trim().split("\n").pop()); };
  const run = (...flags) => U.main(["run", "--home", app, ...flags], env);
  const state = () => JSON.parse(fs.readFileSync(path.join(app, "data", "settings", "update-state.json"), "utf8"));
  const steps = () => Object.fromEntries(state().steps.map((x) => [x.id, x.state]));
  const lines = (f) => { try { return fs.readFileSync(path.join(marks, f), "utf8").trim().split("\n").filter(Boolean); } catch { return []; } };
  const hc = () => JSON.parse(fs.readFileSync(hcState, "utf8"));
  const setHc = (fn) => { const s = hc(); fn(s); fs.writeFileSync(hcState, JSON.stringify(s)); };
  return { root, app, env, cli, run, state, steps, lines, hc, setHc, seed, pbSeed: path.join(root, "pb-seed") };
}

test("run: 처음엔 모두 돌리고, 워커가 일하면 묻고, 확인하면 코디네이터를 다시 시작한다. 다음엔 바뀐 것만", { timeout: 120000 }, async () => {
  const w = world();
  const cfg = w.cli("config", encodeURIComponent(JSON.stringify({ playbookDir: path.join(w.root, "agent-playbook"), modsRepo: path.join(w.root, "herdr-mods"), branch: "develop", worktree: path.join(w.root, "wt", "install"), branch: "develop" })));
  assert.equal(cfg.saved, true, JSON.stringify(cfg));

  await w.run();
  let st = w.steps();
  assert.equal(st.playbook, "done");
  assert.equal(st.mods, "done");
  assert.equal(st.relay, "done");
  assert.equal(st.bridge, process.platform === "darwin" ? "done" : "skip");
  assert.equal(st.coord, "ask", "워커 dev-1-x가 일하는 중");
  assert.equal(st.herdr, "user");
  assert.equal(w.state().run.phase, "ask");
  assert.deepEqual(w.state().ask.workers, ["dev-1-x"]);
  assert.deepEqual(w.lines("setup.log"), ["setup"]);
  assert.deepEqual(w.lines("install.log"), [`--add inbox ${w.app}`]);
  assert.match(w.lines("npx.log")[0], /^--yes wrangler deploy .*remote\/relay$/);
  assert.deepEqual(w.hc().sent, [], "묻기 전에는 아무것도 보내지 않는다");
  assert.equal(git(path.join(w.root, "wt", "install"), "rev-parse", "HEAD"), git(w.seed, "rev-parse", "HEAD"));

  await w.run("--only", "restart", "--confirmed");
  st = w.steps();
  assert.equal(st.coord, "done", JSON.stringify(w.state().steps));
  assert.equal(st.mods, "done", "다시 시작만 돌리면 다른 단계 결과는 그대로");
  assert.equal(w.state().run.phase, "done");
  const sent = w.hc().sent.filter(([a]) => a === "w1.t1").map(([, t]) => t);
  assert.deepEqual(sent, ["/exit", "cd '/w/herdr-mods' && claude '--model' 'opus' '--remote-control' '코디네이터 · herdr-mods'", "/coordinator resume"]);
  assert.ok(!w.hc().sent.some(([a]) => a === "w1.t2"), "워커에는 아무것도 보내지 않는다");

  await w.run();
  st = w.steps();
  assert.deepEqual([st.playbook, st.mods, st.relay, st.bridge, st.coord, st.herdr], ["skip", "skip", "skip", "skip", "skip", "skip"]);
  assert.equal(w.lines("setup.log").length, 1);
  assert.equal(w.lines("install.log").length, 1);

  write(path.join(w.seed, "remote", "pwa", "index.html"), "<p>new</p>\n");
  git(w.seed, "add", "-A"); git(w.seed, "commit", "-qm", "m2"); git(w.seed, "push", "-q", "origin", "HEAD:develop");
  w.setHc((s) => { s.terms["w1.t2"].status = "idle"; });
  await w.run();
  st = w.steps();
  assert.deepEqual([st.playbook, st.mods, st.relay, st.bridge, st.coord], ["skip", "done", "done", "skip", "skip"]);
  assert.equal(w.lines("npx.log").length, 2);

  write(path.join(w.pbSeed, "RULE.md"), "new rule\n");
  git(w.pbSeed, "add", "-A"); git(w.pbSeed, "commit", "-qm", "p2"); git(w.pbSeed, "push", "-q", "origin", "HEAD:main");
  const before = w.hc().sent.length;
  await w.run();
  st = w.steps();
  assert.deepEqual([st.playbook, st.mods, st.coord], ["done", "skip", "done"], "워커가 쉬면 묻지 않고 다시 시작한다");
  assert.equal(w.hc().sent.length - before, 3);
  assert.ok(fs.readFileSync(path.join(w.app, "data", "settings", "update.log"), "utf8").includes("[update] 끝: done"));
  fs.rmSync(w.root, { recursive: true, force: true });
});

test("run: 규칙 저장소가 main이 아니거나 고친 파일이 있으면 건드리지 않고, 코디네이터도 다시 시작하지 않는다", { timeout: 60000 }, async () => {
  const w = world();
  const pb = path.join(w.root, "agent-playbook");
  w.cli("config", encodeURIComponent(JSON.stringify({ playbookDir: pb, modsRepo: path.join(w.root, "herdr-mods"), worktree: path.join(w.root, "wt", "install"), branch: "develop" })));
  git(pb, "checkout", "-qb", "feature/x");
  await w.run();
  let s = w.state().steps.find((x) => x.id === "playbook");
  assert.equal(s.state, "fail");
  assert.match(s.note, /feature\/x/);
  assert.equal(w.steps().coord, "skip");
  assert.equal(w.state().run.phase, "fail");
  git(pb, "checkout", "-q", "main");
  fs.appendFileSync(path.join(pb, "setup.sh"), "# local\n");
  await w.run();
  s = w.state().steps.find((x) => x.id === "playbook");
  assert.equal(s.state, "fail");
  assert.match(s.note, /커밋하지 않은 변경/);
  assert.deepEqual(w.lines("setup.log"), []);
  fs.rmSync(w.root, { recursive: true, force: true });
});

test("start: 떼어 놓고 돌린 뒤 바로 돌아오고, 도는 중에는 두 번 시작하지 않는다. skip은 묻는 질문을 닫는다", { timeout: 60000 }, async () => {
  const w = world();
  w.cli("config", encodeURIComponent(JSON.stringify({ playbookDir: path.join(w.root, "agent-playbook"), modsRepo: path.join(w.root, "herdr-mods"), worktree: path.join(w.root, "wt", "install"), branch: "develop" })));
  const r = w.cli("start");
  assert.equal(r.ok, true);
  assert.equal(w.state().run.phase, "running", "창은 시작 직후부터 도는 중으로 본다");
  assert.equal(w.cli("start").ok, false, "도는 중에는 두 번 시작하지 않는다");
  const t0 = Date.now();
  while (w.state().run.phase === "running" && Date.now() - t0 < 30000) await new Promise((res) => setTimeout(res, 200));
  assert.equal(w.state().run.phase, "ask");
  assert.equal(w.cli("start", "--only", "restart").ok, true);
  while (w.state().run.phase === "running" && Date.now() - t0 < 30000) await new Promise((res) => setTimeout(res, 200));
  assert.equal(w.state().run.phase, "ask", "확인 없이 다시 묻는다");
  const k = w.cli("skip");
  assert.equal(k.ok, true);
  assert.equal(w.state().run.phase, "done");
  assert.equal(w.steps().coord, "skip");
  assert.equal(w.cli("skip").ok, false);
  assert.equal(w.cli("start", "--only", "restart").ok, false, "기다리는 질문이 없으면 다시 시작만 돌리지 않는다");
  fs.rmSync(w.root, { recursive: true, force: true });
});

test("run --only restart: Codex 코디네이터는 /quit → 같은 CLI·플래그로 다시 실행(원격 이름 없음) → $coordinator resume", { timeout: 60000, skip: process.platform === "win32" && "가짜 hc가 sh 스크립트" }, async () => {
  const w = world();
  w.setHc((s) => {
    s.terms["w1.t1"].fg = { pid: 500, name: "codex", argv: ["codex", "resume", "abc", "-c", "model_reasoning_effort=high"], cwd: "/w/herdr-mods" };
    s.terms["w1.t2"].status = "idle";
  });
  await w.run("--only", "restart", "--confirmed");
  assert.equal(w.steps().coord, "done", JSON.stringify(w.state().steps));
  const sent = w.hc().sent.filter(([a]) => a === "w1.t1").map(([, t]) => t);
  assert.deepEqual(sent, ["/quit", "cd '/w/herdr-mods' && codex '-c' 'model_reasoning_effort=high'", "$coordinator resume"]);
});

test("run: 저장된 브랜치가 원격에서 지워졌으면 develop 최신으로 되돌리고 저장값도 고친다. 설정이 없어도 develop 최신", { timeout: 60000 }, async () => {
  const w = world();
  const wt = path.join(w.root, "wt", "install");
  w.cli("config", encodeURIComponent(JSON.stringify({ playbookDir: path.join(w.root, "agent-playbook"), modsRepo: path.join(w.root, "herdr-mods"), worktree: wt, branch: "feature/gone" })));
  await w.run();
  const mods = w.state().steps.find((x) => x.id === "mods");
  assert.equal(mods.state, "done", JSON.stringify(mods));
  assert.match(mods.note, /feature\/gone는 원격에 없어 develop로 되돌림/);
  assert.equal(git(wt, "rev-parse", "HEAD"), git(w.seed, "rev-parse", "HEAD"));
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.app, "data", "settings", "update.json"), "utf8")).branch, "develop");
  assert.equal(w.steps().relay, "done");
  fs.rmSync(w.root, { recursive: true, force: true });
});

test("run: 모드 단계가 실패하면 relay·bridge는 '모드 설치 실패로 건너뜀'", { timeout: 60000 }, async () => {
  const w = world();
  w.cli("config", encodeURIComponent(JSON.stringify({ playbookDir: path.join(w.root, "agent-playbook"), modsRepo: path.join(w.root, "herdr-mods"), worktree: path.join(w.root, "wt", "install"), branch: "develop" })));
  git(path.join(w.root, "herdr-mods"), "remote", "set-url", "origin", path.join(w.root, "nowhere.git"));
  await w.run("--force");
  const by = Object.fromEntries(w.state().steps.map((x) => [x.id, x]));
  assert.equal(by.mods.state, "fail");
  assert.equal(by.relay.state, "skip");
  assert.equal(by.relay.note, "모드 설치 실패로 건너뜀");
  assert.equal(by.bridge.note, "모드 설치 실패로 건너뜀");
  assert.deepEqual(w.lines("npx.log"), []);
  fs.rmSync(w.root, { recursive: true, force: true });
});
