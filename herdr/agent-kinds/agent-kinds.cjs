// Agent CLI adapters: the one place that knows how Claude Code, Codex CLI and Antigravity CLI (agy) differ (start command, hook files and events,
// hook payload fields, transcript format, slash lines, what the desk can show). Every mod helper (.cjs) asks this file instead of naming `claude`.
// The mods' main.js files cannot require a .cjs: they get `publicKinds()` through a helper's JSON output.
// Values that were not measured on a real machine yet are marked `assumed: true` and listed in ASSUMED (docs/multi-agent.md shows the same list).
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const str = (v) => (typeof v === "string" ? v : "");

// Workers report with `hc send -- <coordinator> "$(cat <file>)"`: Codex workspace-write cannot reach hc's state dir or the network (gh), agy auto asks first.
const hcStateDir = (env = process.env) => path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local", "state"), "herdr-core");
// #482: workers also write progress notes into the inbox dir (inbox-write.cjs note).
const inboxDirOf = (env = process.env) => env.HERDR_INBOX_DIR || path.join(env.HOME || os.homedir(), ".herdr-inbox");
const codexAutoArgs = (env = process.env) =>
  process.platform === "win32" ? [] : ["--add-dir", hcStateDir(env), "--add-dir", inboxDirOf(env), "-c", "sandbox_workspace_write.network_access=true"];
// agy matches a line with $(...) only against a regex rule over the whole line.
const AGY_REPORT_RULE = 'command(regex:(?:(?:F|R|FILE|REPORT|REPORT_FILE)="?[A-Za-z0-9_./-]+"?(?:;\\s*|\\s*\\n\\s*|\\s+&&\\s+))?hc send -- [A-Za-z0-9_/-]+ "\\$\\(cat ("\\$[A-Za-z_][A-Za-z0-9_]*"|\\$[A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9_./-]+)\\)")';
// The note line only through the installed writer (<app root>/mods/inbox/inbox-write.cjs, written out or with ~/): no other file of that name runs unasked.
const reEsc = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function agyNoteRule(env = process.env) {
  const home = env.HOME || os.homedir(), file = path.join(env.HERDR_APP_HOME || path.join(home, ".config", "herdr-app"), "mods", "inbox", "inbox-write.cjs");
  const paths = [reEsc(file), ...(file.startsWith(`${home}/`) ? [`~/${reEsc(file.slice(home.length + 1))}`] : [])];
  return `command(regex:node (?:${paths.join("|")}) note --text "[^"$\`\\\\\\n]*")`;
}
// --settings replaces settings.json keys for the session, so the person's own permissions are carried over with the report rule added.
function agySessionSettings(env = process.env) {
  let perms = {};
  try {
    const j = JSON.parse(fs.readFileSync(path.join(env.HOME || os.homedir(), ".gemini", "antigravity-cli", "settings.json"), "utf8"));
    if (j && typeof j.permissions === "object" && !Array.isArray(j.permissions)) perms = j.permissions;
  } catch {}
  const allow = Array.isArray(perms.allow) ? perms.allow.filter((r) => typeof r === "string") : [];
  return JSON.stringify({ permissions: { ...perms, allow: [...allow, ...[AGY_REPORT_RULE, agyNoteRule(env)].filter((r) => !allow.includes(r))] } });
}

// Things to check on the user's Mac (hc 0.1.x, codex, agy). Keep docs/multi-agent.md in step.
const ASSUMED = Object.freeze([
  { key: "hcSend.codex", what: "hc send 글이 Codex 입력칸에도 <hc from=...> 껍질로 들어감", where: "inbox/coordinator.cjs hcFrom" },
  { key: "stop.antigravity", what: "Stop은 턴마다 fullyIdle true로 한 번 오고, 배경 작업이 남으면 fullyIdle false로 먼저 온 뒤 다시 옴", where: "agent-kinds.cjs normalizeAntigravity" },
  { key: "login.antigravityUrl", what: "agy login --no-browser가 로그인 주소(https://...)를 터미널에 찍고, 코드를 붙여 넣은 뒤 종료 코드 0으로 끝남", where: "agent-account.cjs loginStatus" },
  { key: "login.codexKeyring", what: "키링(keyring·auto) 저장은 CODEX_HOME마다 따로가 아닐 수 있어, 계정 폴더 config.toml에 cli_auth_credentials_store = \"file\"을 넣으면 계정마다 auth.json으로 나뉨", where: "agent-account.cjs withFileStore" },
  { key: "login.codexUrl", what: "codex login이 로그인 주소(https://...)를 터미널에 찍고, 승인 뒤 종료 코드 0으로 끝남", where: "agent-account.cjs loginStatus" },
]);

// Common hook event names after normalize(): prompt (a line the person or hc sent), turnEnd (the final reply of a turn), subStart / subStop.
const KINDS = {
  claude: {
    id: "claude", label: "Claude", bin: "claude", binRe: /(^|[\\/])claude(\.exe|\.js)?$/i,
    hcAgents: ["claude-code", "claude"],
    models: ["fable", "opus", "sonnet", "haiku"], efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultModel: "opus", defaultEffort: "medium",
    permModes: ["default", "auto", "acceptEdits", "plan", "bypassPermissions"], autoPerm: "auto",
    configEnv: "CLAUDE_CONFIG_DIR", configDefault: () => path.join(os.homedir(), ".claude"),
    accountEnv: "CLAUDE_CONFIG_DIR", accountRoot: ".claude-accounts",
    hookFile: (env = process.env) => path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "settings.json"),
    hookFormat: "claude", hookTimeoutUnit: "s",
    hookEvents: { UserPromptSubmit: "prompt", Stop: "turnEnd", SubagentStart: "subStart", SubagentStop: "subStop" },
    transcriptExt: ".jsonl",
    coordinatorLine: "/coordinator", exitLine: "/exit", remoteControl: true,
    caps: { subagents: true, cost: true, images: true, usage: true, remoteControl: true, model: true },
    permArgs: (perm) => (perm ? ["--permission-mode", perm] : []),
    modelArgs: (model, effort) => [...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : [])],
    nameArgs: (name) => (name ? ["--name", name] : []),
    remoteArgs: (name) => ["--remote-control", name],
  },
  codex: {
    id: "codex", label: "Codex", bin: "codex", binRe: /(^|[\\/])codex(\.exe|\.js)?$/i,
    hcAgents: ["codex"],
    models: [], efforts: ["low", "medium", "high", "xhigh"], // models come from ~/.codex/models_cache.json (codexModels)
    defaultModel: "", defaultEffort: "medium",
    permModes: ["default", "auto"], autoPerm: "auto",
    configEnv: "CODEX_HOME", configDefault: () => path.join(os.homedir(), ".codex"),
    accountEnv: "CODEX_HOME", accountRoot: ".codex-accounts", // agent-account.cjs: one CODEX_HOME per account
    // A CODEX_HOME inside ~/.codex-accounts/ is an account folder: its hooks.json is a link to the base one (agent-account.cjs), never a file of its own.
    hookFile: (env = process.env) => path.join(env.CODEX_HOME && path.basename(path.dirname(path.resolve(env.CODEX_HOME))) !== ".codex-accounts" ? env.CODEX_HOME : path.join(env.HOME || os.homedir(), ".codex"), "hooks.json"),
    hookFormat: "claude", hookTimeoutUnit: "s", // same {hooks: {Event: [{hooks: [{type, command, timeout}]}]}} shape; first run asks the person to trust it in /hooks
    hookEvents: { UserPromptSubmit: "prompt", Stop: "turnEnd", SubagentStart: "subStart", SubagentStop: "subStop" },
    transcriptExt: ".jsonl",
    coordinatorLine: "$coordinator", exitLine: "/quit", remoteControl: false,
    caps: { subagents: true, cost: false, images: false, usage: false, remoteControl: false, model: true },
    permArgs: (perm, env) => (perm === "auto" ? ["--approve-for-me", ...codexAutoArgs(env)] : []),
    modelArgs: (model, effort) => [...(model ? ["-m", model] : []), ...(effort ? ["-c", `model_reasoning_effort=${effort}`] : [])],
    nameArgs: () => [],
    remoteArgs: () => [],
  },
  antigravity: {
    id: "antigravity", label: "Antigravity", bin: "agy", binRe: /(^|[\\/])(agy|antigravity)(\.exe|\.js)?$/i,
    hcAgents: ["antigravity", "agy"],
    models: [], efforts: ["low", "medium", "high", "xhigh", "max"], // models: display names that agyModels() reads from `agy models` at run time
    defaultModel: "", defaultEffort: "",
    permModes: ["default", "accept-edits", "auto", "plan"], autoPerm: "auto",
    // No config-folder variable: one sign-in per machine in the OS keyring (agent-account.cjs), so no per-session account folder either.
    configEnv: "", configDefault: () => path.join(os.homedir(), ".gemini"), accountEnv: "",
    detectDir: (env = process.env) => path.join(env.HOME || os.homedir(), ".gemini", "antigravity-cli"),
    hookFile: (env = process.env) => path.join(env.HOME || os.homedir(), ".gemini", "config", "hooks.json"),
    hookFormat: "antigravity", hookTimeoutUnit: "s", // {"<hook name>": {"<Event>": [{type, command, timeout}]}}, no "hooks" wrapper
    hookEvents: { PreInvocation: "prompt", Stop: "turnEnd" }, // no prompt-submit or subagent events: see normalizeAntigravity
    transcriptExt: ".jsonl",
    coordinatorLine: "/coordinator", exitLine: "/exit", remoteControl: false,
    caps: { subagents: false, cost: false, images: false, usage: false, remoteControl: false, model: true },
    permArgs: (perm, env) => [...(perm && perm !== "default" ? ["--mode", perm] : []), ...(perm === "plan" ? [] : ["--settings", agySessionSettings(env)])],
    modelArgs: (model, effort) => [...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : [])],
    nameArgs: () => [],
    remoteArgs: () => [],
  },
};
const IDS = Object.keys(KINDS);
const DEFAULT_ID = "claude";

const isKind = (id) => Object.prototype.hasOwnProperty.call(KINDS, String(id ?? ""));
const kindOf = (id) => KINDS[isKind(id) ? id : DEFAULT_ID];

// The kind of an hc terminal record ({agent, foreground: {argv, name}}), or null when it runs none of them.
function kindOfTerminal(t) {
  const a = str(t?.agent).toLowerCase();
  for (const id of IDS) if (KINDS[id].hcAgents.includes(a)) return id;
  const f = t?.foreground ?? {};
  const names = [str(f.name), ...procNames(Array.isArray(f.argv) ? f.argv.map(String) : [])];
  for (const id of IDS) if (names.some((n) => KINDS[id].binRe.test(n))) return id;
  return null;
}
// The argv entries that name the program: argv[0], and for a JS runtime the first non-flag argument after it (`node --x /y/agy`), never later ones (`vim claude`).
const RUNTIME_RE = /(^|[\\/])(node|bun|deno)(\.exe)?$/i;
function procNames(argv) {
  const out = argv.length ? [str(argv[0])] : [];
  if (out.length && RUNTIME_RE.test(out[0])) {
    const script = argv.slice(1).find((a) => !String(a).startsWith("-"));
    if (script !== undefined) out.push(String(script));
  }
  return out;
}
const isAgentTerminal = (t) => kindOfTerminal(t) !== null;

// The argv (no shell) that starts `id` with the given choices. `bin` = an absolute path when hc's narrow PATH needs it.
function launchArgv(id, { model, effort, perm, name, remote, settingsFile, bin, env } = {}) {
  const k = kindOf(id);
  const out = [bin || k.bin, ...k.modelArgs(model, effort), ...k.permArgs(perm, env)];
  if (settingsFile && k.id === "claude") out.push("--settings", settingsFile);
  out.push(...k.nameArgs(name));
  if (remote && k.remoteControl) out.push(...k.remoteArgs(remote));
  return out;
}
// Whether `dir` may go into the kind's accountEnv for a new session: Claude takes any folder claude-account.cjs resolved (as before),
// Codex only <home>/.codex-accounts/<id> (agent-account.cjs), the other kinds none.
function accountDirOk(id, dir) {
  const k = KINDS[id];
  if (!k || !k.accountRoot || typeof dir !== "string" || !dir.trim() || /[\x00-\x1f\x7f]/.test(dir)) return false;
  if (k.id === "claude") return true;
  return path.isAbsolute(dir) && path.basename(path.dirname(dir)) === k.accountRoot && /^[a-z0-9][a-z0-9-]{0,18}$/.test(path.basename(dir));
}
// The same as one sh line, with the account folder as an env prefix (`accountDir` null = the default folder).
function launchLine(id, opts = {}) {
  const k = kindOf(id);
  const env = opts.accountDir ? `env ${shq(`${k.accountEnv}=${opts.accountDir}`)} ` : "";
  return env + launchArgv(id, opts).map((a, i) => (i === 0 && !opts.bin ? a : shq(a))).join(" ");
}

// One hook payload of any kind -> the common event, or null when it is not one of ours.
//   {kind, event, text, pid, sessionId, transcript, cwd, model, agentId, agentType, again}
function normalize(id, p) {
  const k = kindOf(id);
  if (!p || typeof p !== "object") return null;
  if (k.hookFormat === "antigravity") return normalizeAntigravity(k, p);
  const event = k.hookEvents[str(p.hook_event_name)];
  if (!event) return null;
  const text = event === "prompt" ? str(p.prompt) : event === "turnEnd" || event === "subStop" ? str(p.last_assistant_message) : ""; // subStop: the subagent's answer
  const tp = str(p.transcript_path);
  return {
    kind: k.id, event, text,
    pid: str(p.prompt_id || p.turn_id).slice(0, 80),
    sessionId: str(p.session_id).slice(0, 80),
    transcript: tp && path.isAbsolute(tp) && tp.endsWith(k.transcriptExt) ? tp : "",
    cwd: str(p.cwd), model: str(p.model), agentId: str(p.agent_id), agentType: str(p.agent_type),
    again: p.stop_hook_active === true,
  };
}
// Antigravity: camelCase fields, no prompt-submit event (the first model call of a turn, invocationNum 0, carries lastUserInput) and no reply
// text in Stop (agent-hook.cjs reads it from the transcript). A subagent conversation has its own conversationId under the root one: agentId.
function normalizeAntigravity(k, p) {
  const name = str(p.hookEventName);
  const event = k.hookEvents[name];
  if (!event) return null;
  if (event === "prompt" && (p.invocationNum ?? 0) !== 0) return null; // a zero field may be left out of the JSON; agent-hook.cjs drops repeats
  const conv = str(p.conversationId), root = str(p.rootConversationId);
  const tp = str(p.transcriptPath);
  return {
    kind: k.id, event, text: event === "prompt" ? str(p.lastUserInput) : "",
    pid: "", steps: Number.isInteger(p.initialNumSteps) ? p.initialNumSteps : null,
    sessionId: (root || conv).slice(0, 80),
    transcript: tp && path.isAbsolute(tp) && tp.endsWith(k.transcriptExt) ? tp : "",
    cwd: str(p.cwd), model: str(p.modelName), agentId: root && conv && root !== conv ? conv.slice(0, 80) : "", agentType: "",
    again: p.continuationActive === true || p.fullyIdle === false, // not the turn's last Stop (fullyIdle false not seen yet: one Stop per turn so far)
  };
}

// The common event back in Claude's payload shape, so the existing hook code (po-hook, session, subagents, hookLine) runs unchanged.
const CLAUDE_EVENT = { prompt: "UserPromptSubmit", turnEnd: "Stop", subStart: "SubagentStart", subStop: "SubagentStop" };
function asClaudePayload(ev) {
  if (!ev) return null;
  return {
    hook_event_name: CLAUDE_EVENT[ev.event],
    ...(ev.event === "prompt" ? { prompt: ev.text } : {}),
    ...(ev.event === "turnEnd" ? { last_assistant_message: ev.text, stop_hook_active: ev.again } : {}),
    ...(ev.event === "subStop" && ev.text ? { last_assistant_message: ev.text } : {}),
    prompt_id: ev.pid, session_id: ev.sessionId, transcript_path: ev.transcript, cwd: ev.cwd,
    agent_id: ev.agentId, agent_type: ev.agentType, model: ev.model, agent_kind: ev.kind,
  };
}

// A prompt line that starts the coordinator skill in any kind (`/coordinator`, `$coordinator`).
const COORDINATOR_PROMPT = /^\s*[/$]coordinator(?:\s|$)/;

// The model names agy takes: display names with spaces and brackets ("Gemini 3.7 Flash (Low)").
const AGY_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/\-[\]() ]{0,80}$/;
// Antigravity models: `agy models` prints "Fetching available models..." then "<id>\t<display name>" per line (agy 1.6); the display name is kept
// (--model takes it), bullets and table rules dropped. [] when agy is missing or slow.
function parseAgyModels(text) {
  const out = [];
  for (const raw of String(text || "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split("\n")) {
    if (/^\s*fetching\b|\.\.\.\s*$/i.test(raw)) continue;
    const l = (raw.split("\t").filter((x) => x.trim()).pop() ?? "").replace(/^[\s*•\-─>]+/, "")
      .replace(/\s+(\(default\)|\(current\)|✓|\*)$/i, "").trim();
    if (l && AGY_MODEL_RE.test(l) && !/^(available|models?)\b/i.test(l) && !out.includes(l)) out.push(l);
  }
  return out.slice(0, 40);
}
// Kept 10 minutes in <inbox dir>/agy-models.json, so opening the settings or schedules window does not wait on agy every time.
const AGY_MODELS_TTL = 10 * 60000;
function agyModels(run = require("child_process").spawnSync, env = process.env, now = Date.now()) {
  const fs = require("fs");
  const file = path.join(env.HERDR_INBOX_DIR || path.join(os.homedir(), ".herdr-inbox"), "agy-models.json");
  try { const c = JSON.parse(fs.readFileSync(file, "utf8")); if (now - c.at < AGY_MODELS_TTL && Array.isArray(c.models)) return c.models.filter((m) => typeof m === "string" && AGY_MODEL_RE.test(m)); } catch { /* none yet */ }
  let models = [];
  try {
    const r = run("agy", ["models"], { encoding: "utf8", timeout: 6000 });
    models = r && r.status === 0 ? parseAgyModels(r.stdout) : [];
  } catch { return []; }
  if (models.length) { try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, JSON.stringify({ at: now, models })); } catch { /* a cache */ } }
  return models;
}
// What main.js files may know: plain data only.
function publicKinds() {
  return IDS.map((id) => {
    const k = KINDS[id];
    return { id, label: k.label, models: k.models, efforts: k.efforts, defaultModel: k.defaultModel, defaultEffort: k.defaultEffort, permModes: k.permModes, autoPerm: k.autoPerm, caps: k.caps, coordinatorLine: k.coordinatorLine, exitLine: k.exitLine, assumed: k.assumed ?? [] };
  });
}

module.exports = { KINDS, IDS, DEFAULT_ID, ASSUMED, isKind, kindOf, kindOfTerminal, procNames, isAgentTerminal, launchArgv, launchLine, accountDirOk, normalize, asClaudePayload, COORDINATOR_PROMPT, publicKinds, AGY_MODEL_RE, parseAgyModels, agyModels, shq, hcStateDir, inboxDirOf, AGY_REPORT_RULE, agyNoteRule, agySessionSettings };
