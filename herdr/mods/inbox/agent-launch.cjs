// Starts a leader from an agent template (#224): `node agent-launch.cjs launch '<json>'` prints one JSON line, the desk reads it. The format is in docs/agent-templates.md (chapter 6).
//   input  = {template: "<id or @name>", task, channel: {id, name?, space?}, cwd, space?, taken?: [live leader names]}
//   output = {ok: true, address, name, firstMessageSent, reason?, hint?} | {ok: false, error}      (error text is Korean; exit code 0, or 2 for a wrong command line)
// What it does, in order: reads agents.json, picks the agent CLI (the template's program, else agent-cli.json worker of the channel, else the default worker), resolves the account folder (Claude: the template's account; Codex: agent-account.cjs folder/repo rules), for Claude only turns off the plugins a leader does not
// need and adds the usage writer as its status line (a session-only --settings file, the user's settings are only read), writes the hc template file agent-<name>.md (and sweeps our own stale ones), then runs
// `hc run --bg --json --no-parent ...`: direct mode, the leader has no parent and nobody is notified by hc.
// Pure helpers are exported for the tests; every file and process access takes its place (folders, env) from `opts`, so tests never touch the real home.
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const A = require("./agents.cjs");
const { resolveLeaderRule } = require("./prompts.cjs");
const { loadProfile } = require("./profile.cjs");
const CLI = require("./agent-cli.cjs");
const K = (() => {
  for (const p of ["./agent-kinds.cjs", "../../agent-kinds/agent-kinds.cjs"]) {
    try { return require(p); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
  }
  throw new Error("agent-kinds.cjs not found");
})();

const HC_TIMEOUT_MS = 120000;
const KEEP_PLUGIN = "effortless@effortless"; // the one plugin a leader keeps (its effort handling), as herdr-team.sh does
const SETTINGS_DIR = "agent-launch";
const ACCOUNTS_FILE = "claude-accounts.json";
// The usage-status writer, installed next to the inbox (<herdr home>/mods/usage-status/). A leader starts with the model-badge plugin off, and that plugin is what
// keeps usage-limits.json fresh, so without the writer the inbox's usage line stops while only leaders work (#341).
const USAGE_WRITER = path.join(__dirname, "..", "usage-status", "usage-writer.cjs");
const FIRST_MESSAGE_HINT = "워커 화면을 확인하세요 (폴더 신뢰 확인일 수 있음)";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v.trim() : "");
const cut = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// ---- pure helpers ----
// One shell word: wrapped in single quotes, a single quote inside becomes '\''.
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// The command line the hc template runs (hc hands it to `sh`). Every argument that can hold a person's words is quoted; `accountDir` null = the default account.
// The session settings file is Claude's only; the account folder goes to Claude and Codex (K.accountDirOk), never to another program.
function buildCommand({ program = "claude", model, effort, perm, accountDir, settingsFile, session }) {
  const k = K.kindOf(program);
  const argv = K.launchArgv(k.id, { model, effort, perm, name: session, settingsFile: k.id === "claude" ? settingsFile : null });
  const env = K.accountDirOk(k.id, accountDir) ? ["env", shq(`${k.accountEnv}=${accountDir}`)] : [];
  return [...env, argv[0], ...argv.slice(1).map((a) => (/^--?[A-Za-z][A-Za-z0-9-]*$/.test(a) ? a : shq(a)))].join(" ");
}
// Which program a template starts and with what: the template's own program and values, else agent-cli.json `worker` (its model / effort / perm
// replace the template's Claude values when that program is not Claude). -> {program, model, effort, perm}
function launchChoice(template, plan, worker) {
  if (template.program) return { program: template.program, model: plan.model, effort: plan.effort, perm: plan.perm };
  const w = worker || CLI.effectiveRole("worker", {});
  if (w.program === "claude") return { program: "claude", model: plan.model, effort: plan.effort, perm: plan.perm };
  return { program: w.program, model: w.model, effort: w.effort, perm: w.perm || null };
}

// The --settings content that turns off every plugin of the user's settings except effortless: {enabledPlugins: {key: false, ...}}, or null when there is nothing to turn off
// (no settings, not JSON, no enabledPlugins, or only effortless). `text` = the settings file's text (or null).
function pluginOffSettings(text) {
  if (typeof text !== "string") return null;
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  const plugins = isObj(j) && isObj(j.enabledPlugins) ? j.enabledPlugins : null;
  if (!plugins) return null;
  const off = {};
  for (const k of Object.keys(plugins)) if (k !== KEEP_PLUGIN) off[k] = false;
  return Object.keys(off).length ? { enabledPlugins: off } : null;
}
// The status line that runs the usage writer for this session: {statusLine, original} | null. `text` = the user's settings text (or null), `writer` = the
// writer's path (null = not installed), `chainFile` = where the user's own status line is kept so the writer runs it too ({original} goes there; the writer's
// --chain reads it). null when there is no writer, or the user's status line already runs it (it writes the file already). original = null: nothing to chain.
function usageStatusLine(text, writer, chainFile) {
  if (!writer) return null;
  let j = null;
  if (typeof text === "string") { try { j = JSON.parse(text); } catch {} }
  const sl = isObj(j) && isObj(j.statusLine) ? j.statusLine : null;
  const cmd = sl && typeof sl.command === "string" && sl.command.trim() ? sl.command : null;
  if (cmd && /usage-writer\.cjs/.test(cmd)) return null;
  const original = cmd ? sl : null;
  const command = `node "${writer}"${original ? ` --chain "${chainFile}"` : ""}`;
  return { statusLine: { type: "command", command }, original };
}
// A short name for a settings object: the same content always gives the same file.
const settingsFileName = (obj) => `settings-${crypto.createHash("sha1").update(JSON.stringify(obj)).digest("hex").slice(0, 12)}.json`;

// The hc output of `hc run --json` -> {address, sent, reason?} | {error}.
function parseRunOutput(stdout) {
  let j;
  try { j = JSON.parse(String(stdout).trim()); } catch { return { error: "hc의 결과를 읽지 못했습니다" }; }
  if (!isObj(j) || typeof j.address !== "string" || !j.address) return { error: "hc의 결과에 터미널 주소가 없습니다" };
  const fm = isObj(j.first_message) ? j.first_message : null;
  return { address: j.address, sent: !!(fm && fm.sent === true), ...(fm && fm.sent !== true && fm.reason ? { reason: cut(fm.reason, 200) } : {}) };
}

// The `hc run` argument list.
function runArgs({ name, cwd, space, channelId, templateId, hcTemplate, taskText }) {
  return ["run", "--bg", "--json", "--no-parent", "--name", name, "--cwd", cwd, "--label", "role=leader",
    ...(space ? ["--label", `herdr.space=${space}`] : []),
    "--label", `channel=${channelId}`, "--label", `template=${templateId}`, hcTemplate, taskText];
}

// Names of our own hc template files (their description carries TEMPLATE_MARK) in `files` = [{file, text}] that no template of `names` (the store's names) owns any more.
// -> [file name, ...]. Only agent-<name>.md files are considered; anything else is never named.
function staleTemplateFiles(files, names) {
  const own = new Set([...names].map((n) => `${A.HC_FILE_PREFIX}${n}.md`));
  return files
    .filter((f) => /^agent-[a-z][a-z0-9-]*\.md$/.test(f.file) && !own.has(f.file) && frontmatterOf(f.text).some((l) => l.startsWith(`description: ${A.TEMPLATE_MARK}`)))
    .map((f) => f.file);
}
function frontmatterOf(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  if (lines[0] !== "---") return [];
  const end = lines.indexOf("---", 1);
  return end < 0 ? [] : lines.slice(1, end);
}

// ---- places ----
const templatesDir = (env, home) => env.HC_TEMPLATES_DIR || path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "herdr-core", "templates");

function readText(file) { try { return fs.readFileSync(file, "utf8"); } catch { return null; } }

// The config folder of Claude account `id` from <inbox dir>/claude-accounts.json ({accounts: [{id, dir, ...}]}), or null.
function accountDirOf(dir, id) {
  const text = readText(path.join(dir, ACCOUNTS_FILE));
  if (text === null) return null;
  try {
    const hit = (JSON.parse(text)?.accounts ?? []).find((a) => isObj(a) && a.id === id);
    return hit && typeof hit.dir === "string" && hit.dir ? hit.dir : null;
  } catch { return null; }
}

// The Codex account folder a new session in `cwd` starts on (agent-account.cjs resolve: folder/repo rules, else the selected account), or null = the default
// (CODEX_HOME unset), also when the tool is not installed or fails. Windows never gets one (the account features are macOS/Linux only).
function agentAccountDir(kind, cwd, { env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  if (platform === "win32") return null;
  for (const p of ["./agent-account.cjs", "../../agent-account/agent-account.cjs"]) {
    let m;
    try { m = require(p); } catch { continue; }
    try {
      const s = m.specOf(kind);
      const dir = s && s.multi ? m.resolve(m.makeCtx({ env, home }), s, cwd).dir : null;
      return K.accountDirOk(kind, dir) ? dir : null;
    } catch { return null; }
  }
  return null;
}

// Writes the hc template file (tmp + rename, 0600), then removes our own files whose template is gone. Returns the path written, or null.
function writeHcTemplate(tdir, name, text, storeNames) {
  const file = path.join(tdir, `${A.HC_FILE_PREFIX}${name}.md`);
  const tmpFile = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(tdir, { recursive: true });
    fs.writeFileSync(tmpFile, text, { mode: 0o600 });
    fs.renameSync(tmpFile, file);
  } catch {
    try { fs.unlinkSync(tmpFile); } catch {}
    return null;
  }
  try {
    const files = fs.readdirSync(tdir).filter((f) => /^agent-[a-z][a-z0-9-]*\.md$/.test(f)).map((f) => ({ file: f, text: readText(path.join(tdir, f)) }));
    for (const f of staleTemplateFiles(files, storeNames)) { try { fs.unlinkSync(path.join(tdir, f)); } catch {} }
  } catch {}
  return file;
}

// Writes the session-only settings file under <inbox dir>/agent-launch/ (0600, folder 0700). Returns its path, or null.
function writeSettingsFile(dir, obj) {
  const file = path.join(dir, SETTINGS_DIR, settingsFileName(obj));
  return A.writeJsonAtomic(file, obj) ? file : null;
}

// ---- hc ----
function hc(bin, args, env) {
  const r = spawnSync(bin, args, { env, encoding: "utf8", timeout: HC_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  if (r.error) return { error: r.error.code === "ETIMEDOUT" ? "hc가 제때 끝나지 않았습니다" : `hc를 실행하지 못했습니다 (${cut(r.error.code || r.error.message, 60)})` };
  if (r.status !== 0) return { error: `hc가 실패했습니다 (종료 코드 ${r.status})${r.stderr ? `: ${cut(r.stderr, 300)}` : ""}` };
  return { out: r.stdout };
}
function hcJson(bin, args, env) {
  const r = hc(bin, args, env);
  if (r.error) return r;
  try { return { json: JSON.parse(r.out) }; } catch { return { error: "hc의 결과를 읽지 못했습니다" }; }
}

// ---- launch ----
// opts: {dir: inbox dir, env, home}. -> {ok: true, ...} | {ok: false, error}. Never throws.
function launch(input, opts = {}) {
  try { return launchUnsafe(input, opts); } catch { return { ok: false, error: "워커를 시작하지 못했습니다" }; }
}
function launchUnsafe(input, opts) {
  const env = opts.env || process.env;
  const home = opts.home || os.homedir();
  const dir = opts.dir || A.inboxDir(env);
  let leaderRule = opts.leaderRule;
  if (!leaderRule) { try { leaderRule = resolveLeaderRule(loadProfile(env), { home }); } catch { leaderRule = { kind: "private" }; } } // an unreadable profile: today's texts
  const fail = (error) => ({ ok: false, error });
  if (!isObj(input)) return fail("입력이 올바르지 않습니다");
  const key = str(input.template);
  if (!key) return fail("템플릿을 알 수 없습니다");
  const task = str(input.task);
  if (!task) return fail(A.NO_TASK);
  const cwd = str(input.cwd);
  if (!cwd) return fail("작업 폴더(cwd)를 알 수 없습니다");
  const channel = isObj(input.channel) ? input.channel : {};
  if (!str(channel.id)) return fail("채널을 알 수 없습니다");

  const s = A.readStore(dir);
  if (!s.ok) return fail(s.error);
  const handle = key.replace(/^@/, "").toLowerCase();
  const template = s.store.templates.find((t) => t.id === key || t.name === handle);
  if (!template) return fail(`템플릿 '${cut(key, 40)}'을(를) 찾을 수 없습니다`);

  const bin = env.HC_BIN || "hc";
  const hcEnv = { ...env }; // no sender: with HC_TERMINAL_ID set hc wraps the first message as <hc from=...>
  delete hcEnv.HC_TERMINAL_ID;
  const space = str(input.space) || str(channel.space);
  let taken = Array.isArray(input.taken) ? input.taken.filter((n) => typeof n === "string") : null;
  if (!taken) {
    const l = hcJson(bin, ["ls", "--json"], hcEnv);
    taken = (Array.isArray(l.json?.terminals) ? l.json.terminals : [])
      .filter((t) => isObj(t) && typeof t.name === "string" && t.name.startsWith("lead-") && (t.state === undefined || t.state === "live"))
      .map((t) => t.name);
  }

  const worker = template.program ? null : (opts.worker || CLI.choice("worker", dir, str(channel.id))); // the channel's own worker CLI, else the default
  const claude = (template.program || worker.program) === "claude";
  // The account (Claude only).
  let accountDir = null;
  if (claude && template.account) {
    accountDir = accountDirOf(dir, template.account);
    if (!accountDir) return fail(`계정 '${template.account}'을(를) 찾을 수 없습니다`);
  }
  const program = template.program || worker.program;
  if (program === "codex") accountDir = (opts.agentAccountDir || agentAccountDir)("codex", cwd, { env, home });

  const plan = A.launchPlan({ template, task, channel: { ...channel, id: str(channel.id), space }, taken, accountDir: claude ? accountDir : null, leaderRule });
  if (plan.error) return fail(plan.error);

  const pick = launchChoice(template, plan, worker);
  // Plugins off and the usage writer as the status line (Claude only: session-only settings; the user's settings file is only read).
  const userText = claude ? readText(path.join(accountDir || path.join(home, ".claude"), "settings.json")) : null;
  const off = pluginOffSettings(userText);
  const writer = !claude ? null : opts.usageWriter !== undefined ? opts.usageWriter : (fs.existsSync(USAGE_WRITER) ? USAGE_WRITER : null);
  const chainFile = path.join(dir, SETTINGS_DIR, `chain-${accountDir ? crypto.createHash("sha1").update(accountDir).digest("hex").slice(0, 12) : "default"}.json`);
  const usage = usageStatusLine(userText, writer, chainFile);
  if (usage?.original && !A.writeJsonAtomic(chainFile, { original: usage.original })) return fail("플러그인 설정 파일을 쓰지 못했습니다. 폴더 권한을 확인하세요.");
  const sessionSettings = off || usage ? { ...(off || {}), ...(usage ? { statusLine: usage.statusLine } : {}) } : null;
  let settingsFile = null;
  if (sessionSettings) {
    settingsFile = writeSettingsFile(dir, sessionSettings);
    if (!settingsFile) return fail("플러그인 설정 파일을 쓰지 못했습니다. 폴더 권한을 확인하세요.");
  }

  const command = buildCommand({ ...pick, accountDir, settingsFile, session: `리더 · ${template.title || template.name}` });
  const written = writeHcTemplate(templatesDir(env, home), template.name, A.hcTemplateText(template, command, leaderRule), s.store.templates.map((t) => t.name));
  if (!written) return fail("hc 템플릿 파일을 쓰지 못했습니다. 폴더 권한을 확인하세요.");

  const run = hc(bin, runArgs({ name: plan.name, cwd, space, channelId: plan.labels.channel, templateId: template.id, hcTemplate: `${A.HC_FILE_PREFIX}${template.name}`, taskText: plan.taskText }), hcEnv);
  if (run.error) return fail(run.error);
  const parsed = parseRunOutput(run.out);
  if (parsed.error) return fail(parsed.error);
  return { ok: true, address: parsed.address, name: plan.name, firstMessageSent: parsed.sent, ...(parsed.sent ? {} : { reason: parsed.reason ?? "", hint: FIRST_MESSAGE_HINT }) };
}

// ---- command line ----
const USAGE = "usage: agent-launch.cjs launch <json>";
function runCommand(argv, opts) {
  const [cmd, a] = argv;
  if (cmd !== "launch" || typeof a !== "string") return null;
  let input;
  try { input = JSON.parse(a); } catch { return { ok: false, error: "입력 JSON을 읽지 못했습니다" }; }
  return launch(input, opts);
}
if (require.main === module) {
  const out = runCommand(process.argv.slice(2), {});
  if (!out) { process.stderr.write(`${USAGE}\n`); process.exit(2); }
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

module.exports = { shq, buildCommand, launchChoice, pluginOffSettings, usageStatusLine, USAGE_WRITER, settingsFileName, parseRunOutput, runArgs, staleTemplateFiles, templatesDir, accountDirOf, agentAccountDir, launch, runCommand, FIRST_MESSAGE_HINT, KEEP_PLUGIN };
