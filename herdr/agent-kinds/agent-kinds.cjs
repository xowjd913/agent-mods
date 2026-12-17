// Agent CLI adapters: the one place that knows how Claude Code, Codex CLI and Gemini CLI differ (start command, hook files and events,
// hook payload fields, transcript format, slash lines, what the desk can show). Every mod helper (.cjs) asks this file instead of naming `claude`.
// The mods' main.js files cannot require a .cjs: they get `publicKinds()` through a helper's JSON output.
// Values that were not measured on a real machine yet are marked `assumed: true` and listed in ASSUMED (docs/multi-agent.md shows the same list).
"use strict";
const os = require("os");
const path = require("path");

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const str = (v) => (typeof v === "string" ? v : "");

// Things to check on the user's Mac (hc 0.1.x, codex, gemini). Keep docs/multi-agent.md in step.
const ASSUMED = Object.freeze([
  { key: "hcAgent.codex", what: "hc ls의 agent 값이 Codex 터미널에서 \"codex\"", where: "agent-kinds.cjs KINDS.codex.hcAgents" },
  { key: "hcAgent.gemini", what: "hc ls의 agent 값이 Gemini 터미널에서 \"gemini\"(또는 \"gemini-cli\")", where: "agent-kinds.cjs KINDS.gemini.hcAgents" },
  { key: "hookEnv", what: "Codex·Gemini 훅 프로세스에 HC_TERMINAL_ID가 그대로 전달됨", where: "inbox/agent-hook.cjs" },
  { key: "hcSend.codex", what: "hc send 글이 Codex 입력칸에도 <hc from=...> 껍질로 들어감", where: "inbox/coordinator.cjs hcFrom" },
  { key: "hcSend.gemini", what: "hc send 글이 Gemini 입력칸에도 <hc from=...> 껍질로 들어감", where: "inbox/coordinator.cjs hcFrom" },
  { key: "slash.codex", what: "Codex에서 hc keys로 친 `$coordinator resume`이 스킬을 부름", where: "agent-kinds.cjs KINDS.codex.coordinatorLine" },
  { key: "exit.codex", what: "Codex는 /quit으로 끝남", where: "agent-kinds.cjs KINDS.codex.exitLine" },
  { key: "exit.gemini", what: "Gemini는 /quit으로 끝남", where: "agent-kinds.cjs KINDS.gemini.exitLine" },
  { key: "transcript.gemini", what: "Gemini transcript_path는 .json 파일", where: "agent-kinds.cjs KINDS.gemini.transcriptExt" },
  { key: "account.gemini", what: "Gemini 설정 폴더는 GEMINI_CLI_HOME으로 바꿀 수 있음", where: "agent-kinds.cjs KINDS.gemini.accountEnv" },
  { key: "perm.codex", what: "Codex 자동 승인 플래그 --approve-for-me (예약 모드가 쓰던 값)", where: "agent-kinds.cjs KINDS.codex.permArgs" },
  { key: "hookOn.codex", what: "Codex가 hooks.json 훅을 다른 설정 없이 돌림(/hooks 신뢰 한 번이면 됨)", where: "install.cjs hookSettings(--agent codex)" },
  { key: "hookOn.gemini", what: "Gemini가 settings.json hooks를 다른 설정 없이 돌림", where: "install.cjs hookSettings(--agent gemini)" },
  { key: "sched.gemini", what: "예약 실행의 Gemini --approval-mode auto_edit가 사람 없이 끝까지 돎(셸 명령 승인에서 멈추지 않음)", where: "schedules.cjs launchArgs" },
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
    accountEnv: "CLAUDE_CONFIG_DIR",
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
    hcAgents: ["codex"], assumed: ["hcAgent.codex"],
    models: [], efforts: ["low", "medium", "high", "xhigh"], // models come from ~/.codex/models_cache.json (codexModels)
    defaultModel: "", defaultEffort: "medium",
    permModes: ["default", "auto"], autoPerm: "auto",
    configEnv: "CODEX_HOME", configDefault: () => path.join(os.homedir(), ".codex"),
    accountEnv: "CODEX_HOME",
    hookFile: (env = process.env) => path.join(env.CODEX_HOME || path.join(os.homedir(), ".codex"), "hooks.json"),
    hookFormat: "claude", hookTimeoutUnit: "s", // same {hooks: {Event: [{hooks: [{type, command, timeout}]}]}} shape; first run asks the person to trust it in /hooks
    hookEvents: { UserPromptSubmit: "prompt", Stop: "turnEnd", SubagentStart: "subStart", SubagentStop: "subStop" },
    transcriptExt: ".jsonl",
    coordinatorLine: "$coordinator", exitLine: "/quit", remoteControl: false,
    caps: { subagents: true, cost: false, images: false, usage: false, remoteControl: false, model: true },
    permArgs: (perm) => (perm === "auto" ? ["--approve-for-me"] : []),
    modelArgs: (model, effort) => [...(model ? ["-m", model] : []), ...(effort ? ["-c", `model_reasoning_effort=${effort}`] : [])],
    nameArgs: () => [],
    remoteArgs: () => [],
  },
  gemini: {
    id: "gemini", label: "Gemini", bin: "gemini", binRe: /(^|[\\/])gemini(\.exe|\.js)?$/i,
    hcAgents: ["gemini", "gemini-cli"], assumed: ["hcAgent.gemini"],
    models: ["auto", "pro", "flash", "flash-lite"], efforts: [],
    defaultModel: "auto", defaultEffort: "",
    permModes: ["default", "auto_edit", "yolo", "plan"], autoPerm: "auto_edit",
    configEnv: "GEMINI_CLI_HOME", configDefault: () => path.join(os.homedir(), ".gemini"),
    accountEnv: "GEMINI_CLI_HOME",
    hookFile: (env = process.env) => path.join(env.GEMINI_CLI_HOME || path.join(os.homedir(), ".gemini"), "settings.json"),
    hookFormat: "claude", hookTimeoutUnit: "ms",
    hookEvents: { BeforeAgent: "prompt", AfterAgent: "turnEnd" }, // no subagent events in Gemini CLI
    transcriptExt: ".json",
    coordinatorLine: "/coordinator", exitLine: "/quit", remoteControl: false,
    caps: { subagents: false, cost: false, images: false, usage: false, remoteControl: false, model: true },
    permArgs: (perm) => (perm && perm !== "default" ? ["--approval-mode", perm] : []),
    modelArgs: (model) => (model ? ["-m", model] : []),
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
  const names = [str(f.name), ...(Array.isArray(f.argv) ? f.argv.map(String) : [])];
  for (const id of IDS) if (names.some((n) => KINDS[id].binRe.test(n))) return id;
  return null;
}
const isAgentTerminal = (t) => kindOfTerminal(t) !== null;

// The argv (no shell) that starts `id` with the given choices. `bin` = an absolute path when hc's narrow PATH needs it.
function launchArgv(id, { model, effort, perm, name, remote, settingsFile, bin } = {}) {
  const k = kindOf(id);
  const out = [bin || k.bin, ...k.modelArgs(model, effort), ...k.permArgs(perm)];
  if (settingsFile && k.id === "claude") out.push("--settings", settingsFile);
  out.push(...k.nameArgs(name));
  if (remote && k.remoteControl) out.push(...k.remoteArgs(remote));
  return out;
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
  const event = k.hookEvents[str(p.hook_event_name)];
  if (!event) return null;
  const text = event === "prompt" ? str(p.prompt) : event === "turnEnd" ? str(k.id === "gemini" ? p.prompt_response : p.last_assistant_message) : "";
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
// The common event back in Claude's payload shape, so the existing hook code (po-hook, session, subagents, hookLine) runs unchanged.
const CLAUDE_EVENT = { prompt: "UserPromptSubmit", turnEnd: "Stop", subStart: "SubagentStart", subStop: "SubagentStop" };
function asClaudePayload(ev) {
  if (!ev) return null;
  return {
    hook_event_name: CLAUDE_EVENT[ev.event],
    ...(ev.event === "prompt" ? { prompt: ev.text } : {}),
    ...(ev.event === "turnEnd" ? { last_assistant_message: ev.text, stop_hook_active: ev.again } : {}),
    prompt_id: ev.pid, session_id: ev.sessionId, transcript_path: ev.transcript, cwd: ev.cwd,
    agent_id: ev.agentId, agent_type: ev.agentType, model: ev.model, agent_kind: ev.kind,
  };
}

// A prompt line that starts the coordinator skill in any kind (`/coordinator`, `$coordinator`).
const COORDINATOR_PROMPT = /^\s*[/$]coordinator(?:\s|$)/;

// What main.js files may know: plain data only.
function publicKinds() {
  return IDS.map((id) => {
    const k = KINDS[id];
    return { id, label: k.label, models: k.models, efforts: k.efforts, defaultModel: k.defaultModel, defaultEffort: k.defaultEffort, permModes: k.permModes, autoPerm: k.autoPerm, caps: k.caps, coordinatorLine: k.coordinatorLine, exitLine: k.exitLine, assumed: k.assumed ?? [] };
  });
}

module.exports = { KINDS, IDS, DEFAULT_ID, ASSUMED, isKind, kindOf, kindOfTerminal, isAgentTerminal, launchArgv, launchLine, normalize, asClaudePayload, COORDINATOR_PROMPT, publicKinds, shq };
