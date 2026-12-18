const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const R = require("../mods/inbox/codex-remote.cjs");
const H = require("../mods/inbox/agent-hook.cjs");
const I = require("../mods/inbox/inbox.cjs");

const SID = "01a28814-1536-7690-9bb9-0c2b9bd3e987";
const tmpEnv = () => ({ HERDR_INBOX_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "codex-rc-")) });

test("resumeArgv: 실행 중인 옵션을 살리고 --remote가 거부하는 --add-dir·writable_roots를 뺀다", () => {
  const argv = ["/opt/x/codex", "-m", "gpt-6.2-sol", "-c", "model_reasoning_effort=medium", "--approve-for-me", "--add-dir", "/h/.local/state/herdr-core", "-c", "sandbox_workspace_write.network_access=true", "-c", "sandbox_workspace_write.writable_roots=[\"/a\"]"];
  assert.deepEqual(R.resumeArgv(argv, SID), ["codex", "resume", SID, "-m", "gpt-6.2-sol", "-c", "model_reasoning_effort=medium", "--approve-for-me", "-c", "sandbox_workspace_write.network_access=true", "--remote", "unix://"]);
  assert.deepEqual(R.resumeArgv(["codex", "resume", "old-id", "--remote", "ws://x", "-m", "m"], SID), ["codex", "resume", SID, "-m", "m", "--remote", "unix://"]);
  assert.deepEqual(R.resumeArgv(["codex", "a prompt"], SID), ["codex", "resume", SID, "--remote", "unix://"], "a positional prompt is not sent again");
});

test("shellLine: 폴더로 이동하고 계정 폴더만 CODEX_HOME으로 붙인다", () => {
  const argv = R.resumeArgv(["codex", "-c", "x=a b"], SID);
  assert.equal(R.shellLine({ cwd: "/w/it's", argv }), `cd '/w/it'\\''s' && codex resume ${SID} -c 'x=a b' --remote unix://`);
  assert.match(R.shellLine({ cwd: "/w", home: "/Users/u/.codex-accounts/acct-1", argv }), /^cd '\/w' && CODEX_HOME='\/Users\/u\/.codex-accounts\/acct-1' codex /);
  assert.doesNotMatch(R.shellLine({ cwd: "/w", home: "/tmp/evil", argv }), /CODEX_HOME/);
});

test("on: 데몬을 켜고 페어링 코드를 돌려준다, 실패는 이유와 함께", () => {
  const calls = [];
  const run = (args, env) => {
    calls.push([args.join(" "), env.CODEX_HOME ?? ""]);
    if (args[1] === "start") return { code: 0, stdout: `{"event":"x"}\n{"mode":"daemon","status":"connected","serverName":"Mac.local"}\n`, stderr: "" };
    return { code: 0, stdout: `{"pairingCode":"1","manualPairingCode":"FKUE-CH76","expiresAt":1797579664}\n`, stderr: "" };
  };
  const root = () => ({ ok: true, changed: false });
  const r = R.on({ home: "/Users/u/.codex-accounts/a1", env: {}, run, root });
  assert.deepEqual(r, { ok: true, server: "Mac.local", status: "connected", code: "FKUE-CH76", expiresAt: 1797579664000, pairError: "", hcWritable: true });
  assert.deepEqual(calls, [["remote-control start --json", "/Users/u/.codex-accounts/a1"], ["remote-control pair --json", "/Users/u/.codex-accounts/a1"]]);
  const noPair = R.on({ env: {}, root, run: (a) => (a[1] === "start" ? run(a, {}) : { code: 1, stdout: "", stderr: "Error: pairing requires remote control" }) });
  assert.equal(noPair.ok, true);
  assert.equal(noPair.code, "");
  assert.match(noPair.pairError, /pairing requires/);
  assert.equal(R.on({ env: {}, root, run: () => ({ code: 1, stdout: "", stderr: "boom" }) }).ok, false);
});

test("prep → terminalFor: 세션 id로 데몬이 돌린 훅을 원래 터미널로 돌려보낸다", () => {
  const env = tmpEnv();
  assert.equal(R.prep({ terminal: "t1v6", cwd: "/w", argv: ["codex"] }, env).ok, false, "no session record yet");
  fs.mkdirSync(path.join(env.HERDR_INBOX_DIR, "session"), { recursive: true });
  fs.writeFileSync(path.join(env.HERDR_INBOX_DIR, "session", "t1v6.json"), JSON.stringify({ sid: SID, kind: "codex" }));
  const p = R.prep({ terminal: "t1v6", cwd: "/w", argv: ["codex", "--add-dir", "/x"] }, env);
  assert.deepEqual(p, { ok: true, sid: SID, line: `cd '/w' && codex resume ${SID} --remote unix://` });
  assert.equal(R.terminalFor({ session_id: SID, cwd: "/elsewhere" }, env), "t1v6");
  assert.equal(R.terminalFor({ session_id: "11111111-1111-1111-1111-111111111111", cwd: "/w" }, env), "", "another thread (one the phone started) is not the room's");
});

test("terminalFor: 세션 id 없이 기다리는 기록은 같은 폴더의 첫 세션을 맡는다", () => {
  const env = tmpEnv();
  assert.equal(R.bind({ terminal: "t2", cwd: "/w" }, env), true);
  assert.equal(R.terminalFor({ session_id: SID, cwd: "/other" }, env), "");
  assert.equal(R.terminalFor({ session_id: SID, cwd: "/w" }, env), "t2");
  assert.equal(R.bindings(env)[0].sid, SID);
  assert.equal(R.bind({ terminal: "../x", cwd: "/w" }, env), false);
});

test("hookEnv: Codex 훅에 터미널 id가 없을 때만 기록에서 찾아 넣는다", () => {
  const find = () => "t1v6";
  assert.equal(H.hookEnv("codex", {}, {}, find).HC_TERMINAL_ID, "t1v6");
  assert.equal(H.hookEnv("codex", {}, { HC_TERMINAL_ID: "t9" }, find).HC_TERMINAL_ID, "t9");
  assert.equal(H.hookEnv("claude", {}, {}, find).HC_TERMINAL_ID, undefined);
  assert.equal(H.hookEnv("codex", {}, {}, () => "").HC_TERMINAL_ID, undefined);
  assert.equal(H.hookEnv("codex", {}, {}, () => { throw new Error("x"); }).HC_TERMINAL_ID, undefined);
});

test("codexRemoteNote: Mac 이름과 페어링 코드·만료 시각을 채널 안내로", () => {
  const t = I.remoteNote("codex", { server: "Mac.local", code: "FKUE-CH76", expiresAt: new Date(2026, 11, 18, 16, 40).getTime() });
  assert.match(t, /^원격 연결 켜짐 — 폰 ChatGPT 앱의 Codex에서 이 Mac\(Mac\.local\)을 고르면/);
  assert.match(t, /페어링 코드 FKUE-CH76 · 16:40까지$/);
  assert.doesNotMatch(I.remoteNote("codex", { server: "Mac.local" }), /페어링/);
  assert.equal(I.remoteNote("on"), "원격 연결 켜짐");
});

test("main.js와 inbox.cjs의 remoteNote·codexRemoteNote가 같다", () => {
  const cut = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i + 1); assert.ok(i >= 0 && j > i, a); return src.slice(i, j); };
  const main = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  const cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
  const a = "function remoteNote(kind", b = "// The line pasted into the PO";
  assert.equal(cut(main, a, b), cut(cjs, a, b));
});

test("withWritableRoot: 데몬 설정에 hc 상태 폴더를 한 번만 넣고, 고칠 수 없는 모양은 건드리지 않는다", () => {
  const d = "/U/.local/state/herdr-core";
  assert.equal(R.withWritableRoot('model = "x"\n', d), `model = "x"\n\n[sandbox_workspace_write]\nwritable_roots = ["${d}"]\n`);
  assert.equal(R.withWritableRoot("[sandbox_workspace_write]\nnetwork_access = true\n[b]\n", d), `[sandbox_workspace_write]\nwritable_roots = ["${d}"]\nnetwork_access = true\n[b]\n`);
  assert.equal(R.withWritableRoot('[sandbox_workspace_write]\nwritable_roots = ["/a"]\n', d), `[sandbox_workspace_write]\nwritable_roots = ["/a", "${d}"]\n`);
  const has = `[sandbox_workspace_write]\nwritable_roots = ["${d}"]\n`;
  assert.equal(R.withWritableRoot(has, d), has);
  assert.equal(R.withWritableRoot('[sandbox_workspace_write]\nwritable_roots = [\n"/a"]\n', d), null);
  assert.equal(R.withWritableRoot('sandbox_workspace_write.writable_roots = ["/a"]\n', d), null);
});

test("ensureRoot: 계정 폴더의 config.toml에 쓰고, 이미 있으면 그대로 둔다", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "h-"));
  const acct = path.join(home, ".codex-accounts", "a1");
  fs.mkdirSync(acct, { recursive: true });
  const env = { HOME: home };
  assert.deepEqual(R.ensureRoot({ home: acct, env }), { ok: true, changed: true });
  assert.match(fs.readFileSync(path.join(acct, "config.toml"), "utf8"), /writable_roots = \[".*herdr-core", ".*\.herdr-inbox"\]/, "#482: the inbox dir too (progress notes)");
  assert.deepEqual(R.ensureRoot({ home: acct, env }), { ok: true, changed: false });
});
