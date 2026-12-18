// node --test herdr/test/agent-launch.test.cjs
// #224: 템플릿으로 워커를 띄우는 실행 도구(agent-launch.cjs). 순수 함수는 어디서나, hc를 부르는 시험은 가짜 hc(임시 폴더의 node 스크립트)로 한다. 진짜 hc와 진짜 홈은 쓰지 않는다.
require("./helpers/po-home.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const AK = require("../agent-kinds/agent-kinds.cjs");
const CODEX_AUTO = () => process.platform === "win32" ? [] : ["--add-dir", AK.hcStateDir(), "--add-dir", AK.inboxDirOf(), "-c", "sandbox_workspace_write.network_access=true"];
const CODEX_CMD = () => CODEX_AUTO().map((a) => (/^--?[A-Za-z][A-Za-z0-9-]*$/.test(a) ? ` ${a}` : ` ${sh(a)}`)).join("");
const AGY_SET = () => ["--settings", AK.agySessionSettings()];
const sh = (a) => `'${String(a).replace(/'/g, `'\\''`)}'`;
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const A = require("../mods/inbox/agents.cjs");
const L = require("../mods/inbox/agent-launch.cjs");

const WIN = process.platform === "win32";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "launch224-"));
const mode = (p) => fs.statSync(p).mode & 0o777;

// ---- pure helpers ----
test("shq: wraps in single quotes and escapes a single quote", () => {
  assert.equal(L.shq("a b"), "'a b'");
  assert.equal(L.shq("it's"), `'it'\\''s'`);
  assert.equal(L.shq(""), "''");
  const r = spawnSync("sh", ["-c", `printf %s ${L.shq(`a 'b' "c" $x \`y\``)}`], { encoding: "utf8" });
  if (!WIN) assert.equal(r.stdout, `a 'b' "c" $x \`y\``);
});

test("buildCommand: exact command line, optional parts left out", () => {
  const base = { model: "opus", effort: "high", perm: null, accountDir: null, settingsFile: null, session: "리더 · dev" };
  assert.equal(L.buildCommand(base), "claude --model 'opus' --effort 'high' --name '리더 · dev'");
  assert.equal(
    L.buildCommand({ ...base, perm: "plan", accountDir: "/h/.claude-a", settingsFile: "/i/s.json", session: "리더 · it's" }),
    `env 'CLAUDE_CONFIG_DIR=/h/.claude-a' claude --model 'opus' --effort 'high' --permission-mode 'plan' --settings '/i/s.json' --name '리더 · it'\\''s'`,
  );
  assert.match(L.buildCommand({ ...base, accountDir: "/a b/c'd" }), /^env 'CLAUDE_CONFIG_DIR=\/a b\/c'\\''d' claude /);
});

test("pluginOffSettings: every plugin but effortless off, null when nothing to turn off", () => {
  const j = JSON.stringify({ enabledPlugins: { "a@x": true, "effortless@effortless": true, "b@y": false }, other: 1 });
  assert.deepEqual(L.pluginOffSettings(j), { enabledPlugins: { "a@x": false, "b@y": false } });
  assert.equal(L.pluginOffSettings(JSON.stringify({ enabledPlugins: { "effortless@effortless": true } })), null);
  assert.equal(L.pluginOffSettings(JSON.stringify({ enabledPlugins: {} })), null);
  assert.equal(L.pluginOffSettings(JSON.stringify({ model: "x" })), null);
  assert.equal(L.pluginOffSettings("{ not json"), null);
  assert.equal(L.pluginOffSettings(null), null);
  assert.equal(L.pluginOffSettings("[]"), null);
});

test("usageStatusLine (#341): writer as the status line, the user's own one chained, nothing when absent or already ours", () => {
  const w = "/h/mods/usage-status/usage-writer.cjs";
  assert.equal(L.usageStatusLine(null, null, "/c.json"), null);
  assert.deepEqual(L.usageStatusLine(null, w, "/c.json"), { statusLine: { type: "command", command: `node "${w}"` }, original: null });
  assert.deepEqual(L.usageStatusLine("{ broken", w, "/c.json").statusLine.command, `node "${w}"`);
  assert.deepEqual(L.usageStatusLine(JSON.stringify({ statusLine: { type: "command", command: "  " } }), w, "/c.json").original, null);
  const mine = { type: "command", command: "sh ~/line.sh", padding: 1 };
  assert.deepEqual(L.usageStatusLine(JSON.stringify({ statusLine: mine }), w, "/c.json"), { statusLine: { type: "command", command: `node "${w}" --chain "/c.json"` }, original: mine });
  assert.equal(L.usageStatusLine(JSON.stringify({ statusLine: { type: "command", command: `node "/x/usage-writer.cjs" --chain "/y"` } }), w, "/c.json"), null);
  assert.ok(fs.existsSync(L.USAGE_WRITER), "the writer sits next to the inbox in the repo too");
});

test("settingsFileName: same content gives the same name", () => {
  const a = L.settingsFileName({ enabledPlugins: { "a@x": false } });
  assert.match(a, /^settings-[0-9a-f]{12}\.json$/);
  assert.equal(a, L.settingsFileName({ enabledPlugins: { "a@x": false } }));
  assert.notEqual(a, L.settingsFileName({ enabledPlugins: { "b@x": false } }));
});

test("parseRunOutput: address, sent, reason, errors", () => {
  assert.deepEqual(L.parseRunOutput('{"address":"w1.t2","first_message":{"sent":true}}'), { address: "w1.t2", sent: true });
  assert.deepEqual(L.parseRunOutput('{"address":"w1.t2","first_message":{"sent":false,"reason":"not ready"}}'), { address: "w1.t2", sent: false, reason: "not ready" });
  assert.deepEqual(L.parseRunOutput('{"address":"w1.t2"}'), { address: "w1.t2", sent: false });
  assert.match(L.parseRunOutput("nope").error, /읽지 못했습니다/);
  assert.match(L.parseRunOutput("{}").error, /주소/);
});

test("staleTemplateFiles: only our own agent-*.md files without a template", () => {
  const mk = (n) => `---\nname: agent-${n}\ndescription: ${A.TEMPLATE_MARK}${n} (#224)\ncommand: x\n---\nbody\n`;
  const files = [
    { file: "agent-keep.md", text: mk("keep") },
    { file: "agent-gone.md", text: mk("gone") },
    { file: "agent-foreign.md", text: "---\nname: agent-foreign\ndescription: mine\ncommand: x\n---\n" },
    { file: "agent-nodesc.md", text: "no frontmatter" },
    { file: "agent-Bad_Name.md", text: mk("gone") },
    { file: "other.md", text: mk("other") },
  ];
  assert.deepEqual(L.staleTemplateFiles(files, ["keep"]), ["agent-gone.md"]);
  assert.deepEqual(L.staleTemplateFiles(files, []), ["agent-keep.md", "agent-gone.md"]);
});

test("runArgs: label order, optional space", () => {
  const a = { name: "lead-dev", cwd: "/c", space: "S", channelId: "ch_1", templateId: "tpl_1", hcTemplate: "agent-dev", taskText: "T" };
  assert.deepEqual(L.runArgs(a), ["run", "--bg", "--json", "--no-parent", "--name", "lead-dev", "--cwd", "/c", "--label", "role=leader", "--label", "herdr.space=S", "--label", "channel=ch_1", "--label", "template=tpl_1", "agent-dev", "T"]);
  assert.ok(!L.runArgs({ ...a, space: "" }).some((x) => x.startsWith("herdr.space=")));
});

test("templatesDir: HC_TEMPLATES_DIR, XDG_CONFIG_HOME, home", () => {
  assert.equal(L.templatesDir({ HC_TEMPLATES_DIR: "/t" }, "/h"), "/t");
  assert.equal(L.templatesDir({ XDG_CONFIG_HOME: "/x" }, "/h"), path.join("/x", "herdr-core", "templates"));
  assert.equal(L.templatesDir({}, "/h"), path.join("/h", ".config", "herdr-core", "templates"));
});

// ---- launch() with a fake hc ----
// A world: inbox dir, home, templates dir, a fake hc that records every call to calls.jsonl and answers from env.
function world(over = {}) {
  const root = tmp();
  const w = { root, dir: path.join(root, "inbox"), home: path.join(root, "home"), tdir: path.join(root, "tpl"), calls: path.join(root, "calls.jsonl"), bin: path.join(root, "hc") };
  fs.mkdirSync(w.dir, { recursive: true });
  fs.mkdirSync(path.join(w.home, ".claude"), { recursive: true });
  fs.writeFileSync(w.bin, `#!/usr/bin/env node
const fs = require("fs");
const a = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_CALLS, JSON.stringify(a) + "\\n");
fs.appendFileSync(process.env.FAKE_CALLS + ".env", JSON.stringify({ cmd: a[0], term: process.env.HC_TERMINAL_ID === undefined ? null : process.env.HC_TERMINAL_ID }) + "\\n");
const e = process.env;
if (a[0] === "run") {
  if (e.FAKE_RUN_FAIL) { process.stderr.write(e.FAKE_RUN_FAIL); process.exit(1); }
  process.stdout.write(e.FAKE_RUN || '{"address":"w1.t9","first_message":{"sent":true}}');
} else if (a[0] === "ls") {
  process.stdout.write(e.FAKE_LS || '{"terminals":[]}');
} else if (a[0] === "get") {
  if (e.FAKE_GET_FAIL) process.exit(1);
  process.stdout.write(e.FAKE_GET || '{"cwd":"/po/cwd","labels":{"herdr.space":"PO Space"}}');
} else process.exit(3);
`, { mode: 0o755 });
  const env = { ...process.env, HC_TERMINAL_ID: "w9.t9", HC_BIN: w.bin, HC_TEMPLATES_DIR: w.tdir, FAKE_CALLS: w.calls, ...over };
  delete env.XDG_CONFIG_HOME;
  w.env = env;
  w.opts = { dir: w.dir, env, home: w.home, leaderRule: { kind: "private" }, usageWriter: null };
  w.tpl = (o = {}) => { const r = A.saveTemplate(w.dir, { name: "dev", role: "코드를 짠다", model: "opus", effort: "high", ...o }); assert.equal(r.ok, true, r.error); return r.item; };
  w.callsOf = (cmd) => (fs.existsSync(w.calls) ? fs.readFileSync(w.calls, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []).filter((c) => c[0] === cmd);
  return w;
}
const input = (o = {}) => ({ template: "dev", task: "버튼을 고쳐라", channel: { id: "ch_1", name: "main" }, cwd: "/po/cwd", ...o });
const opt = { skip: WIN ? "fake hc is a node script, not runnable on win32" : false };

test("launch: exact hc run argv, template file, taken from hc ls, no parent", opt, () => {
  const w = world({ FAKE_LS: JSON.stringify({ terminals: [{ address: "w1.t3", name: "lead-dev", state: "live" }, { address: "w1.t4", name: "worker", state: "live" }, { address: "w1.t5", name: "lead-dev-2", state: "dead" }] }) });
  const t = w.tpl({ title: "개발자" });
  const r = L.launch(input({ space: "Sp" }), w.opts);
  assert.deepEqual(r, { ok: true, address: "w1.t9", name: "lead-dev-2", firstMessageSent: true });
  const run = w.callsOf("run");
  assert.equal(run.length, 1);
  const file = path.join(w.tdir, "agent-dev.md");
  const text = fs.readFileSync(file, "utf8");
  assert.deepEqual(run[0], ["run", "--bg", "--json", "--no-parent", "--name", "lead-dev-2", "--cwd", "/po/cwd", "--label", "role=leader", "--label", "herdr.space=Sp", "--label", "channel=ch_1", "--label", `template=${t.id}`, "agent-dev", A.taskText("버튼을 고쳐라", { id: "ch_1", name: "main" })]);
  assert.match(text, /^---\nname: agent-dev\ndescription: agent-mods template @dev \(#224\)\ncommand: claude --model 'opus' --effort 'high' --name '리더 · 개발자'\n---\n/);
  assert.match(text, /Role: 코드를 짠다\n$/);
  assert.equal(mode(file), 0o600);
  assert.equal(L.launch(input({ template: `${t.id}` }), w.opts).ok, true);
  assert.ok(!run[0].includes("--parent") && !run[0].includes("--no-notify"));
  assert.match(A.taskText("x", { id: "c" }), /\nMode: direct \(no PO\)\. Start with leader-start\.sh; report with herdr-team\.sh report; reply to the user with herdr-team\.sh say\.$/);
  // the child hc never sees HC_TERMINAL_ID (no <hc from=...> wrapper), though the caller has it
  const envs = fs.readFileSync(w.calls + ".env", "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(envs.length >= 2 && envs.every((e) => e.term === null));
  assert.equal(w.callsOf("get").length, 0);
});

test("launch: space and taken from the input skip hc ls; channel.space is the fallback", opt, () => {
  const w = world();
  w.tpl();
  const r = L.launch(input({ cwd: "/mine", space: "Mine", taken: ["lead-dev"] }), w.opts);
  assert.equal(r.name, "lead-dev-2");
  assert.equal(w.callsOf("ls").length, 0);
  const run = w.callsOf("run")[0];
  assert.equal(run[run.indexOf("--cwd") + 1], "/mine");
  assert.ok(run.includes("herdr.space=Mine"));
  const w2 = world();
  w2.tpl();
  L.launch(input({ channel: { id: "ch_1", space: "Chan" }, taken: [] }), w2.opts);
  assert.ok(w2.callsOf("run")[0].includes("herdr.space=Chan"));
});

test("launch: no space -> no herdr.space label; cwd is required", opt, () => {
  const w = world();
  w.tpl();
  assert.equal(L.launch(input(), w.opts).ok, true);
  assert.ok(!w.callsOf("run")[0].some((x) => x.startsWith("herdr.space=")));
  const w2 = world();
  w2.tpl();
  for (const cwd of [undefined, "", "  "]) {
    const r = L.launch(input({ cwd }), w2.opts);
    assert.equal(r.ok, false);
    assert.match(r.error, /cwd/);
  }
  assert.equal(w2.callsOf("run").length, 0);
});

test("launch: quoting of a quote and spaces in title", opt, () => {
  const w = world();
  w.tpl({ title: `Tom's "dev" team` });
  assert.equal(L.launch(input({ cwd: "/c", space: "s", taken: [] }), w.opts).ok, true);
  const text = fs.readFileSync(path.join(w.tdir, "agent-dev.md"), "utf8");
  assert.match(text, /--name '리더 · Tom'\\''s "dev" team'\n/);
  const cmd = text.split("\n").find((l) => l.startsWith("command: ")).slice(9);
  if (!WIN) {
    const out = spawnSync("sh", ["-c", `claude() { for x in "$@"; do printf '[%s]' "$x"; done; }; ${cmd}`], { encoding: "utf8" });
    assert.equal(out.stdout, `[--model][opus][--effort][high][--name][리더 · Tom's "dev" team]`);
  }
});

test("launch: account found sets CLAUDE_CONFIG_DIR; not found is an error", opt, () => {
  const w = world();
  const acct = path.join(w.root, "acct b");
  fs.mkdirSync(acct);
  fs.writeFileSync(path.join(w.dir, "claude-accounts.json"), JSON.stringify({ accounts: [{ id: "b", dir: acct }] }));
  w.tpl({ account: "b", perm: "plan" });
  assert.equal(L.launch(input({ cwd: "/c", space: "s", taken: [] }), w.opts).ok, true);
  const cmd = fs.readFileSync(path.join(w.tdir, "agent-dev.md"), "utf8").split("\n").find((l) => l.startsWith("command: "));
  assert.equal(cmd, `command: env 'CLAUDE_CONFIG_DIR=${acct}' claude --model 'opus' --effort 'high' --permission-mode 'plan' --name '리더 · dev'`);
  const w2 = world();
  w2.tpl({ account: "zz" });
  const r = L.launch(input({ cwd: "/c", space: "s", taken: [] }), w2.opts);
  assert.deepEqual(r, { ok: false, error: "계정 'zz'을(를) 찾을 수 없습니다" });
  assert.equal(w2.callsOf("run").length, 0);
});

test("launch: plugins off settings file written (0600, folder 0700), reused, effortless kept out", opt, () => {
  const w = world();
  fs.writeFileSync(path.join(w.home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "a@x": true, "effortless@effortless": true } }));
  w.tpl();
  assert.equal(L.launch(input({ cwd: "/c", space: "s", taken: [] }), w.opts).ok, true);
  const sdir = path.join(w.dir, "agent-launch");
  const files = fs.readdirSync(sdir);
  assert.equal(files.length, 1);
  const f = path.join(sdir, files[0]);
  assert.deepEqual(JSON.parse(fs.readFileSync(f, "utf8")), { enabledPlugins: { "a@x": false } });
  assert.equal(mode(f), 0o600);
  assert.equal(mode(sdir), 0o700);
  const cmd = fs.readFileSync(path.join(w.tdir, "agent-dev.md"), "utf8").split("\n").find((l) => l.startsWith("command: "));
  assert.ok(cmd.includes(`--settings '${f}'`));
  assert.equal(L.launch(input({ cwd: "/c", space: "s", taken: [] }), w.opts).ok, true);
  assert.equal(fs.readdirSync(sdir).length, 1);
});

test("launch: account settings are read from the account folder", opt, () => {
  const w = world();
  const acct = path.join(w.root, "acct");
  fs.mkdirSync(acct);
  fs.writeFileSync(path.join(acct, "settings.json"), JSON.stringify({ enabledPlugins: { "q@z": true } }));
  fs.writeFileSync(path.join(w.dir, "claude-accounts.json"), JSON.stringify({ accounts: [{ id: "b", dir: acct }] }));
  w.tpl({ account: "b" });
  assert.equal(L.launch(input({ cwd: "/c", space: "s", taken: [] }), w.opts).ok, true);
  const sdir = path.join(w.dir, "agent-launch");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(sdir, fs.readdirSync(sdir)[0]), "utf8")), { enabledPlugins: { "q@z": false } });
});

test("launch: nothing to turn off, no settings file or a broken one -> no --settings", opt, () => {
  for (const content of [null, "{ broken", JSON.stringify({ enabledPlugins: { "effortless@effortless": true } }), JSON.stringify({})]) {
    const w = world();
    if (content !== null) fs.writeFileSync(path.join(w.home, ".claude", "settings.json"), content);
    w.tpl();
    assert.equal(L.launch(input({ cwd: "/c", space: "s", taken: [] }), w.opts).ok, true);
    const cmd = fs.readFileSync(path.join(w.tdir, "agent-dev.md"), "utf8").split("\n").find((l) => l.startsWith("command: "));
    assert.ok(!cmd.includes("--settings"), String(content));
    assert.equal(fs.existsSync(path.join(w.dir, "agent-launch")), false);
  }
  // an unreadable settings file (a directory) behaves the same
  const w = world();
  fs.mkdirSync(path.join(w.home, ".claude", "settings.json"));
  w.tpl();
  assert.equal(L.launch(input({ cwd: "/c", space: "s", taken: [] }), w.opts).ok, true);
});

test("launch (#341): the usage writer goes into the session settings, the user's status line kept through a chain file", opt, () => {
  const writer = "/h/mods/usage-status/usage-writer.cjs";
  const cmdOf = (w) => fs.readFileSync(path.join(w.tdir, "agent-dev.md"), "utf8").split("\n").find((l) => l.startsWith("command: "));
  const settingsOf = (w) => { const sdir = path.join(w.dir, "agent-launch"); const f = fs.readdirSync(sdir).find((n) => n.startsWith("settings-")); return { f: path.join(sdir, f), j: JSON.parse(fs.readFileSync(path.join(sdir, f), "utf8")) }; };
  // plugins to turn off and no status line of the user's: both in one file, no chain file
  let w = world();
  fs.writeFileSync(path.join(w.home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "a@x": true } }));
  w.tpl();
  assert.equal(L.launch(input({ cwd: "/c", space: "s", taken: [] }), { ...w.opts, usageWriter: writer }).ok, true);
  let s = settingsOf(w);
  assert.deepEqual(s.j, { enabledPlugins: { "a@x": false }, statusLine: { type: "command", command: `node "${writer}"` } });
  assert.ok(cmdOf(w).includes(`--settings '${s.f}'`));
  assert.equal(fs.readdirSync(path.join(w.dir, "agent-launch")).some((n) => n.startsWith("chain-")), false);
  // nothing to turn off: the writer alone still gives --settings; the user's status line goes to the chain file
  w = world();
  const mine = { type: "command", command: "sh ~/line.sh" };
  fs.writeFileSync(path.join(w.home, ".claude", "settings.json"), JSON.stringify({ statusLine: mine }));
  w.tpl();
  assert.equal(L.launch(input({ cwd: "/c", space: "s", taken: [] }), { ...w.opts, usageWriter: writer }).ok, true);
  s = settingsOf(w);
  const chain = path.join(w.dir, "agent-launch", "chain-default.json");
  assert.deepEqual(s.j, { statusLine: { type: "command", command: `node "${writer}" --chain "${chain}"` } });
  assert.deepEqual(JSON.parse(fs.readFileSync(chain, "utf8")), { original: mine });
  assert.equal(mode(chain), 0o600);
  // the user's status line already runs the writer: nothing added
  w = world();
  fs.writeFileSync(path.join(w.home, ".claude", "settings.json"), JSON.stringify({ statusLine: { type: "command", command: `node "/z/usage-writer.cjs"` } }));
  w.tpl();
  assert.equal(L.launch(input({ cwd: "/c", space: "s", taken: [] }), { ...w.opts, usageWriter: writer }).ok, true);
  assert.ok(!cmdOf(w).includes("--settings"));
});

test("launch: stale sweep removes our own gone templates, keeps foreign files", opt, () => {
  const w = world();
  fs.mkdirSync(w.tdir, { recursive: true });
  const mk = (n) => `---\nname: agent-${n}\ndescription: ${A.TEMPLATE_MARK}${n} (#224)\ncommand: x\n---\nbody\n`;
  fs.writeFileSync(path.join(w.tdir, "agent-gone.md"), mk("gone"));
  fs.writeFileSync(path.join(w.tdir, "agent-foreign.md"), "---\nname: agent-foreign\ndescription: not ours\ncommand: x\n---\n");
  fs.writeFileSync(path.join(w.tdir, "po.md"), mk("po"));
  w.tpl();
  w.tpl({ name: "other" });
  fs.writeFileSync(path.join(w.tdir, "agent-other.md"), mk("other"));
  assert.equal(L.launch(input({ cwd: "/c", space: "s", taken: [] }), w.opts).ok, true);
  const left = fs.readdirSync(w.tdir).sort();
  assert.deepEqual(left, ["agent-dev.md", "agent-foreign.md", "agent-other.md", "po.md"]);
  assert.ok(!left.some((f) => f.endsWith(".tmp")));
});

test("launch: hc run failure and bad output become Korean errors", opt, () => {
  const w = world({ FAKE_RUN_FAIL: "boom: name taken\nsecond line" });
  w.tpl();
  const r = L.launch(input({ cwd: "/c", space: "s", taken: [] }), w.opts);
  assert.equal(r.ok, false);
  assert.match(r.error, /^hc가 실패했습니다 \(종료 코드 1\): boom: name taken second line$/);
  const w2 = world({ FAKE_RUN: "garbage" });
  w2.tpl();
  assert.match(L.launch(input({ cwd: "/c", space: "s", taken: [] }), w2.opts).error, /읽지 못했습니다/);
  const w3 = world({ HC_BIN: path.join(os.tmpdir(), "no-such-hc-224") });
  w3.tpl();
  assert.match(L.launch(input({ cwd: "/c", space: "s", taken: [] }), w3.opts).error, /hc를 실행하지 못했습니다/);
  const w4 = world({ FAKE_RUN_FAIL: "x".repeat(2000) });
  w4.tpl();
  assert.ok(L.launch(input({ cwd: "/c", space: "s", taken: [] }), w4.opts).error.length < 400);
});

test("launch: first_message.sent false returns reason and hint", opt, () => {
  const w = world({ FAKE_RUN: '{"address":"w1.t9","first_message":{"sent":false,"reason":"input not ready"}}' });
  w.tpl();
  const r = L.launch(input({ cwd: "/c", space: "s", taken: [] }), w.opts);
  assert.deepEqual(r, { ok: true, address: "w1.t9", name: "lead-dev", firstMessageSent: false, reason: "input not ready", hint: L.FIRST_MESSAGE_HINT });
  assert.match(r.hint, /폴더 신뢰/);
});

test("launch: input errors never reach hc", opt, () => {
  const w = world();
  w.tpl();
  const bad = (o, re) => { const r = L.launch(input(o), w.opts); assert.equal(r.ok, false); assert.match(r.error, re); };
  bad({ template: "nope" }, /찾을 수 없습니다/);
  bad({ template: "" }, /템플릿/);
  bad({ task: "  " }, /./);
  bad({ cwd: "" }, /cwd/);
  bad({ channel: {} }, /채널/);
  assert.equal(L.launch(null, w.opts).ok, false);
  assert.equal(fs.existsSync(w.calls), false);
  assert.equal(fs.existsSync(path.join(w.tdir, "agent-dev.md")), false);
  // a broken agents.json
  fs.writeFileSync(path.join(w.dir, "agents.json"), "{ broken");
  assert.equal(L.launch(input(), w.opts).ok, false);
});

test("launch: @name and id are both accepted", opt, () => {
  const w = world();
  const t = w.tpl();
  for (const key of ["dev", "@dev", "DEV", t.id]) assert.equal(L.launch(input({ template: key, cwd: "/c", space: "s", taken: [] }), w.opts).ok, true, key);
});

test("CLI: one JSON line, exit 0; usage error exit 2", opt, () => {
  const w = world();
  w.tpl();
  const cli = path.join(__dirname, "..", "mods", "inbox", "agent-launch.cjs");
  const env = { ...w.env, HERDR_INBOX_DIR: w.dir, HOME: w.home, USERPROFILE: w.home };
  const ok = spawnSync(process.execPath, [cli, "launch", JSON.stringify(input({ cwd: "/c", space: "s", taken: [] }))], { env, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout), { ok: true, address: "w1.t9", name: "lead-dev", firstMessageSent: true });
  const bad = spawnSync(process.execPath, [cli, "launch", "{ nope"], { env, encoding: "utf8" });
  assert.equal(bad.status, 0);
  assert.equal(JSON.parse(bad.stdout).ok, false);
  const usage = spawnSync(process.execPath, [cli], { env, encoding: "utf8" });
  assert.equal(usage.status, 2);
  assert.equal(spawnSync(process.execPath, [cli, "other", "x"], { env, encoding: "utf8" }).status, 2);
});

// ---- agent CLI per kind (agent-kinds.cjs, agent-cli.json) ----
const CLI = require("../mods/inbox/agent-cli.cjs");
test("buildCommand: Codex·Antigravity는 자기 바이너리와 플래그, 계정·--settings·--name은 Claude만", () => {
  const base = { model: "gpt-5", effort: "high", perm: "auto", accountDir: "/h/.claude-a", settingsFile: "/i/s.json", session: "리더 · dev" };
  assert.equal(L.buildCommand({ ...base, program: "codex" }), `codex -m 'gpt-5' -c 'model_reasoning_effort=high' --approve-for-me${CODEX_CMD()}`);
  assert.equal(L.buildCommand({ ...base, program: "antigravity", model: "Gemini 3.7 Flash (Low)", effort: "low", perm: "plan" }), "agy --model 'Gemini 3.7 Flash (Low)' --effort 'low' --mode 'plan'");
  assert.equal(L.buildCommand({ ...base, program: "antigravity", model: "", effort: "", perm: "default" }), `agy --settings ${sh(AK.agySessionSettings())}`);
  assert.equal(L.buildCommand({ ...base, program: "claude", model: "opus", perm: "plan" }), "env 'CLAUDE_CONFIG_DIR=/h/.claude-a' claude --model 'opus' --effort 'high' --permission-mode 'plan' --settings '/i/s.json' --name '리더 · dev'");
});

test("launchChoice: 템플릿 program이 이기고, 없으면 agent-cli.json worker(Claude가 아니면 그 모델·노력·권한)", () => {
  const plan = { model: "opus", effort: "high", perm: "plan" };
  assert.deepEqual(L.launchChoice({ program: "antigravity" }, plan, null), { program: "antigravity", model: "opus", effort: "high", perm: "plan" });
  assert.deepEqual(L.launchChoice({}, plan, { program: "claude", model: "", effort: "", perm: "" }), { program: "claude", ...plan });
  assert.deepEqual(L.launchChoice({}, plan, { program: "codex", model: "gpt-5", effort: "xhigh", perm: "" }), { program: "codex", model: "gpt-5", effort: "xhigh", perm: null });
  assert.deepEqual(L.launchChoice({}, plan, undefined), { program: "claude", ...plan }, "no file: Claude as today");
});

test("launch: agent-cli.json worker가 Codex면 Codex 명령, 계정·플러그인 설정 파일을 만들지 않는다", opt, () => {
  const w = world();
  fs.writeFileSync(path.join(w.home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "a@x": true } }));
  w.tpl({ account: "work" }); // a Claude account that does not exist: never looked up for Codex
  assert.equal(CLI.write(w.dir, { worker: { program: "codex", effort: "high", perm: "auto" } }).saved, true);
  const r = L.launch(input(), { ...w.opts, usageWriter: "/x/usage-writer.cjs" });
  assert.equal(r.ok, true, r.error);
  const text = fs.readFileSync(path.join(w.tdir, "agent-dev.md"), "utf8");
  assert.match(text, /^command: codex -c 'model_reasoning_effort=high' --approve-for-me(?: --add-dir '[^']+' --add-dir '[^']+' -c 'sandbox_workspace_write.network_access=true')?$/m);
  assert.ok(!fs.existsSync(path.join(w.dir, "agent-launch")), "no Claude session settings for Codex");
});

test("launch: 채널에 따로 정한 워커 CLI가 있으면 그 채널 워커는 그 CLI로 뜬다(다른 채널은 기본값)", opt, () => {
  const w = world();
  w.tpl({});
  const ch = input().channel.id;
  assert.equal(CLI.write(w.dir, { channel: ch, worker: { program: "codex", effort: "low" } }).saved, true);
  assert.equal(L.launch(input(), w.opts).ok, true);
  assert.match(fs.readFileSync(path.join(w.tdir, "agent-dev.md"), "utf8"), /^command: codex -c 'model_reasoning_effort=low'/m);
  CLI.write(w.dir, { channel: ch, worker: null });
  assert.equal(L.launch(input(), w.opts).ok, true);
  assert.match(fs.readFileSync(path.join(w.tdir, "agent-dev.md"), "utf8"), /^command: (env '[^']+' )?claude /m);
});

test("launch: 템플릿 program(antigravity)은 agent-cli.json보다 우선한다", opt, () => {
  const w = world();
  CLI.write(w.dir, { worker: { program: "codex" } });
  const t = A.saveTemplate(w.dir, { name: "gem", role: "본다", program: "antigravity", model: "flash", effort: "low", perm: "accept-edits" });
  assert.equal(t.ok, true, t.error);
  const r = L.launch(input({ template: "gem" }), w.opts);
  assert.equal(r.ok, true, r.error);
  assert.match(fs.readFileSync(path.join(w.tdir, "agent-gem.md"), "utf8"), /^command: agy --model 'flash' --effort 'low' --mode 'accept-edits' --settings '\{"permissions".*'$/m);
});

test("템플릿 program 검사: 모르는 program, 그 CLI에 없는 권한·노력은 거절, Claude·Codex·Antigravity는 노력이 필수", () => {
  const dir = tmp();
  const base = { name: "x", role: "r", model: "m1" };
  assert.match(A.saveTemplate(dir, { ...base, effort: "high", program: "llama" }).error, /프로그램\(program\)/);
  assert.match(A.saveTemplate(dir, { ...base, effort: "high", program: "codex", perm: "plan" }).error, /권한\(perm\)은 Codex/);
  assert.match(A.saveTemplate(dir, { ...base, effort: "max", program: "codex" }).error, /노력\(effort\)은 Codex/);
  assert.match(A.saveTemplate(dir, { ...base, program: "codex" }).error, /노력\(effort\)을\(를\) 적어/);
  assert.match(A.saveTemplate(dir, { ...base, effort: "high", perm: "accept-edits" }).error, /권한\(perm\)은 Claude/);
  assert.match(A.saveTemplate(dir, { ...base, effort: "low", program: "antigravity", perm: "acceptEdits" }).error, /권한\(perm\)은 Antigravity/);
  assert.match(A.saveTemplate(dir, { ...base, program: "antigravity" }).error, /노력\(effort\)을\(를\) 적어/);
  const g = A.saveTemplate(dir, { ...base, effort: "low", program: "antigravity", perm: "plan" });
  assert.equal(g.ok, true, g.error);
  assert.equal(g.item.program, "antigravity");
  assert.equal(A.readStore(dir).store.templates[0].program, "antigravity", "a stored antigravity template survives a read");
  const c = A.saveTemplate(dir, { name: "y", role: "r", model: "opus", effort: "high" });
  assert.equal(c.item.program, undefined, "no program stays absent");
});
