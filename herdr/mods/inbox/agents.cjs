// Agent templates (#224): the data behind the Agents screen and `@template` in a channel. No screen and no launching here: pure rules, one file on disk,
// and a pure launch plan the desk later carries out. The format is documented in docs/agent-templates.md.
//   <inbox dir>/agents.json = {v: 1, templates: [...]}   (0600, folder 0700; the inbox dir is HERDR_INBOX_DIR or ~/.herdr-inbox)
//   template = {id: "tpl-<8 hex>", name, title?, role, program?, model, effort, account, perm?, created}   (program: an agent-kinds.cjs id, absent = agent-cli.json worker)
// `name` is the @handle (also the @ namespace of the live leaders), and `lead-` is never allowed (a live leader is called lead-<something>).
// Reads never throw and never rewrite the file; only a missing file (ENOENT) is "no agents yet", an unreadable or broken one is {ok: false, error} and every writer refuses to
// overwrite it. Writers take a lock file (O_EXCL), re-read inside the lock, then replace the file with tmp + rename; unknown entry fields and top-level keys are kept.
// The mods cannot require a .cjs file, so the desk runs this as a command: `node agents.cjs <cmd> ...` prints one JSON line (see the end of the file).
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const K = (() => {
  for (const p of ["./agent-kinds.cjs", "../../agent-kinds/agent-kinds.cjs"]) {
    try { return require(p); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
  }
  throw new Error("agent-kinds.cjs not found");
})();

const PRIVATE_RULE = Object.freeze({ kind: "private" });
const FILE = "agents.json";
const VERSION = 1;
const NAME_RE = /^[a-z][a-z0-9-]{0,23}$/; // 1-24 chars: lead-<name>-<n> must stay within hc's 32-char terminal name
const RESERVED = new Set(["전체", "all", "po"]);
const LEADER_PREFIX = "lead-";
const HC_FILE_PREFIX = "agent-"; // the hc template file of @<name> is agent-<name>.md
const TEMPLATE_MARK = "agent-mods template @"; // in its description
const TITLE_MAX = 40;
const ROLE_MAX = 200;
const MODEL_RE = /^[a-z0-9][a-z0-9.\-[\]]{1,60}$/;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const PERMS = ["default", "acceptEdits", "plan", "auto"]; // Claude's: the same allow-list as herdr-team.sh
const permsOf = (program) => (!program || program === "claude" ? PERMS : K.kindOf(program).permModes);
const ALL_PERMS = [...new Set(K.IDS.flatMap((id) => permsOf(id)))];
const ACCOUNT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CHOICES_MAX = 20;
const SESSION_TASK_MAX = 30;
const HC_NAME_MAX = 32; // hc terminal names: 1-32 chars of a-z0-9-_
const LOCK_STALE_MS = 10000;
const LOCK_TRIES = 40; // x 25 ms = about 1 s
const TPL_ID_RE = /^tpl-[0-9a-f]{8}$/;

const BAD = "에이전트 파일(agents.json)을 읽지 못해 쓰지 않았습니다. 파일을 확인하세요.";
const BUSY = "다른 곳에서 에이전트 파일을 쓰는 중입니다. 잠시 뒤 다시 해 주세요.";
const NOWRITE = "에이전트 파일을 쓸 수 없습니다. 폴더 권한을 확인하세요.";
const WRITE_FAILED = "에이전트 파일을 쓰지 못했습니다.";
const NO_TASK = "할 일을 함께 적어 주세요";

const inboxDir = (env = process.env) => env.HERDR_INBOX_DIR || path.join(os.homedir(), ".herdr-inbox");
const agentsFile = (dir = inboxDir()) => path.join(dir, FILE);

// ---- generic file helpers (small on purpose: a later change may share them with channels.json) ----
// Writes `data` as JSON next to `file` and renames it over: a reader sees the old file or the new one, never half. True when written.
function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
    return false;
  }
}
function sleepMs(ms) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} }
// Runs fn() while holding `<file>.lock` (created with O_EXCL; one older than LOCK_STALE_MS belongs to a dead writer and is taken over). Waits up to about 1 s.
// A stale lock is taken over by renaming it to a unique name: only the rename's winner removes it, a loser keeps waiting, so two takers never delete a fresh lock.
// EEXIST (and EPERM / EBUSY, which Windows gives for a lock that is held) = busy, retry; any other open error means the file cannot be written.
// -> {value: fn()'s result} | {busy: true} (the lock stayed taken) | {nowrite: true} (at once).
function withFileLock(file, fn) {
  const lock = `${file}.lock`;
  try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); } catch {}
  let fd = -1;
  for (let i = 0; i < LOCK_TRIES && fd < 0; i++) {
    try { fd = fs.openSync(lock, "wx", 0o600); } catch (e) {
      if (!["EEXIST", "EPERM", "EBUSY"].includes(e?.code)) return { nowrite: true };
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) {
          const gone = `${lock}.stale-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
          fs.renameSync(lock, gone); // atomic: one taker wins, the others get ENOENT
          try { fs.unlinkSync(gone); } catch {}
          continue;
        }
      } catch {}
      sleepMs(25);
    }
  }
  if (fd < 0) return { busy: true };
  try { return { value: fn() }; } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

// ---- field rules ----
const CTRL = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u202a-\\u202e\\u2066-\\u2069]", "g"); // control and bidi-override characters
const CTRL_KEEP_NL = new RegExp("[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u202a-\\u202e\\u2066-\\u2069]", "g"); // the same, but \n and \t stay
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const oneLine = (v) => String(v ?? "").replace(CTRL, " ").replace(/\s+/g, " ").trim();
const cutText = (s, n) => Array.from(s).slice(0, n).join("");
const lenOf = (s) => Array.from(s).length;
const handleOf = (v) => String(v ?? "").trim().toLowerCase();

// Each rule returns {value} or {error} (a short Korean message that names the field).
function ruleName(v) {
  const s = handleOf(v);
  if (!NAME_RE.test(s)) return { error: "이름(name)은 영문 소문자로 시작하는 소문자·숫자·하이픈 1~24자여야 합니다" };
  if (RESERVED.has(s)) return { error: `이름(name) '${s}'은 예약된 이름입니다` };
  if (s.startsWith(LEADER_PREFIX)) return { error: "이름(name)은 'lead-'로 시작할 수 없습니다 (실행 중인 워커의 이름입니다)" };
  return { value: s };
}
function ruleTitle(v) {
  const s = oneLine(v);
  return lenOf(s) > TITLE_MAX ? { error: `제목(title)은 ${TITLE_MAX}자까지입니다` } : { value: s };
}
function ruleRole(v) {
  const s = oneLine(v);
  if (!s) return { error: "역할(role)을 적어 주세요" };
  return lenOf(s) > ROLE_MAX ? { error: `역할(role)은 ${ROLE_MAX}자까지입니다` } : { value: s };
}
function ruleModel(v) {
  const s = String(v ?? "").trim();
  return MODEL_RE.test(s) || K.AGY_MODEL_RE.test(s) ? { value: s } : { error: "모델(model) 형식이 맞지 않습니다 (예: sonnet, opus[1m], claude-opus-5-5)" };
}
function ruleEffort(v) {
  const s = String(v ?? "").trim();
  if (!s) return { value: null };
  return EFFORTS.includes(s) ? { value: s } : { error: `노력(effort)은 ${EFFORTS.join(", ")} 중 하나여야 합니다` };
}
function ruleAccount(v) {
  if (v === null || v === undefined || v === "") return { value: null };
  const s = typeof v === "string" ? v.trim() : "";
  return ACCOUNT_RE.test(s) ? { value: s } : { error: "계정(account) 형식이 맞지 않습니다 (기본 계정은 null)" };
}
function rulePerm(v, input) {
  if (v === null || v === undefined || v === "") return { value: null };
  const program = K.isKind(input?.program) ? input.program : null;
  return ALL_PERMS.includes(v) ? { value: v } : { error: `권한(perm)은 ${program ? `${K.kindOf(program).label}에서 ` : ""}${permsOf(program).join(", ")} 중 하나여야 합니다` };
}
function ruleProgram(v) {
  if (v === null || v === undefined || v === "") return { value: null };
  return K.isKind(v) ? { value: v } : { error: `프로그램(program)은 ${K.IDS.join(", ")} 중 하나여야 합니다` };
}
// The checks that need two fields: perm and effort must fit the template's program. "" = fine.
function programFit(t) {
  const k = K.kindOf(t.program || "claude");
  if (t.perm && !permsOf(t.program).includes(t.perm)) return `권한(perm)은 ${k.label}에서 ${permsOf(t.program).join(", ")} 중 하나여야 합니다`;
  if (t.effort && k.efforts.length && !k.efforts.includes(t.effort)) return `노력(effort)은 ${k.label}에서 ${k.efforts.join(", ")} 중 하나여야 합니다`;
  if (t.model && k.id !== "antigravity" && !MODEL_RE.test(t.model)) return "모델(model) 형식이 맞지 않습니다 (예: sonnet, opus[1m], claude-opus-5-5)"; // display names with spaces are Antigravity's only
  return "";
}
// Fields a template must have: effort only when its program has an effort setting (every kind today; Claude's templates always had one).
const requiredOf = (t) => ["name", "role", "model", ...(K.kindOf(t.program || "claude").efforts.length ? ["effort"] : [])];
const isoOk = (v) => typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v));
const newId = (prefix, taken) => {
  for (;;) { const id = `${prefix}-${crypto.randomBytes(4).toString("hex")}`; if (!taken.some((x) => x.id === id)) return id; }
};

// Runs the rules over `input` in order: {value: {field: value}} or the first {error}. A field that is absent stays out of the result; an `optional` rule's empty value gives undefined (= clear the field).
function applyRules(input, rules) {
  const out = {};
  for (const [key, rule, optional] of rules) {
    if (!(key in input)) continue;
    const r = rule(input[key], input);
    if (r.error) return r;
    out[key] = optional && (r.value === null || r.value === "") ? undefined : r.value; // undefined = cleared: the merge drops the key
  }
  return { value: out };
}
const TEMPLATE_RULES = [["name", ruleName], ["title", ruleTitle, true], ["role", ruleRole], ["program", ruleProgram, true], ["model", ruleModel], ["effort", ruleEffort, true], ["account", ruleAccount], ["perm", rulePerm, true]];
const dropUndefined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// The handle is free when no other template has it.
function nameClash(store, name, selfId) {
  return store.templates.some((x) => x.id !== selfId && handleOf(x.name) === name);
}

// A template from the input, or {error}. With input.id it edits that template (fields left out keep their value); without, it creates one (account left out = the default account).
// -> {value: template, created: boolean}. `store` is {templates}.
function validateTemplate(input, store) {
  const st = { templates: store && Array.isArray(store.templates) ? store.templates : [] };
  if (!isObj(input)) return { error: "템플릿 내용이 올바르지 않습니다" };
  const hasId = input.id !== undefined && input.id !== null && input.id !== "";
  const base = hasId ? st.templates.find((t) => t.id === input.id) : null;
  if (hasId && !base) return { error: "템플릿을 찾을 수 없습니다" };
  const merged = base ? { ...input } : { account: null, ...input };
  const r = applyRules(merged, TEMPLATE_RULES);
  if (r.error) return r;
  const next = base ? { ...base, ...r.value } : { ...r.value };
  for (const f of requiredOf(next)) if (next[f] === undefined) return { error: `${{ name: "이름(name)", role: "역할(role)", model: "모델(model)", effort: "노력(effort)" }[f]}을(를) 적어 주세요` };
  const fit = programFit(next);
  if (fit) return { error: fit };
  if (nameClash(st, next.name, base?.id)) return { error: `이름(name) '${next.name}'은 이미 쓰는 이름입니다` };
  const item = dropUndefined({ ...next, id: base ? base.id : newId("tpl", st.templates), created: base ? base.created : new Date().toISOString() });
  return { value: item, created: !base };
}

// ---- reading ----
// One entry as it may stay in the file, or null: the same field rules as saving (without the cross-entry checks), unknown fields kept, id and created must be well formed.
function cleanTemplate(raw) {
  if (!isObj(raw) || !TPL_ID_RE.test(String(raw.id ?? "")) || !isoOk(raw.created)) return null;
  const r = applyRules({ account: null, ...raw }, TEMPLATE_RULES);
  if (r.error) return null;
  const item = dropUndefined({ ...raw, ...r.value });
  if (requiredOf(item).some((f) => item[f] === undefined) || programFit(item)) return null;
  return item;
}
// The store of a parsed agents.json: {...unknown top keys, v: 1, templates} with only well-formed entries (a repeated id or @name keeps the first), or null
// when the value has the wrong shape (not an object, templates not a list, a newer v). A `teams` key (an earlier draft) is dropped quietly.
function cleanStore(raw) {
  if (!isObj(raw)) return null;
  if (raw.v !== undefined && raw.v !== VERSION) return null;
  if (raw.templates !== undefined && !Array.isArray(raw.templates)) return null;
  const { v, templates, teams, ...top } = raw; // eslint-disable-line no-unused-vars
  const ids = new Set();
  const names = new Set();
  const take = (item) => {
    if (!item || ids.has(item.id) || names.has(item.name)) return false;
    ids.add(item.id);
    names.add(item.name);
    return true;
  };
  return { ...top, v: VERSION, templates: (templates ?? []).map(cleanTemplate).filter(take) };
}
const emptyStore = () => ({ v: VERSION, templates: [] });
// -> {ok: true, store, missing?} (missing: no file yet) | {ok: false, error}. Never throws, never writes.
function readStore(dir = inboxDir()) {
  let text;
  try { text = fs.readFileSync(agentsFile(dir), "utf8"); } catch (e) {
    return e?.code === "ENOENT" ? { ok: true, store: emptyStore(), missing: true } : { ok: false, error: BAD };
  }
  let store = null;
  try { store = cleanStore(JSON.parse(text)); } catch {}
  return store ? { ok: true, store } : { ok: false, error: BAD };
}

// ---- writing ----
// Lock, read, let `edit(store)` return {store, item?} or {error}, write. -> {ok: true, store, item?} | {ok: false, error}.
function mutate(dir, edit) {
  const l = withFileLock(agentsFile(dir), () => {
    const cur = readStore(dir);
    if (!cur.ok) return cur;
    const e = edit(cur.store);
    if (e.error) return { ok: false, error: e.error };
    const store = cleanStore(e.store);
    if (!store || !writeJsonAtomic(agentsFile(dir), store)) return { ok: false, error: WRITE_FAILED };
    return { ok: true, store, ...(e.item ? { item: store.templates.find((x) => x.id === e.item.id) ?? e.item } : {}) };
  });
  if (l.busy) return { ok: false, error: BUSY };
  if (l.nowrite) return { ok: false, error: NOWRITE };
  return l.value;
}
const replaceById = (list, item) => (list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item]);

// Creates a template (no id) or edits one (id). -> {ok, store, item} | {ok: false, error}
function saveTemplate(dir, input) {
  return mutate(dir, (store) => {
    const v = validateTemplate(input, store);
    return v.error ? v : { store: { ...store, templates: replaceById(store.templates, v.value) }, item: v.value };
  });
}
// Removes a template.
function deleteTemplate(dir, id) {
  return mutate(dir, (store) => {
    if (!store.templates.some((t) => t.id === id)) return { error: "템플릿을 찾을 수 없습니다" };
    return { store: { ...store, templates: store.templates.filter((t) => t.id !== id) } };
  });
}
// ---- @mentions in a channel ----
// The handle a channel message starts with and the rest of it (trimmed), or null: "@name" followed by white space or the end.
function splitMention(raw) {
  const m = typeof raw === "string" ? raw.match(/^@(\S+)(?:\s|$)/) : null;
  return m ? { handle: m[1].toLowerCase(), rest: raw.slice(m[0].length).trim() } : null;
}
const asList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : []);
const storeTemplates = (store) => (Array.isArray(store?.templates) ? store.templates : []);
// What a channel message addresses. `leaders` = names of the live leaders in this channel; a leader of that name wins.
// -> {kind: "leader", name, text} | {kind: "template", template, task} | {kind: "none"}; `error` is added when the message cannot start a launch.
function resolveMention(raw, store, leaders) {
  const m = splitMention(raw);
  if (!m) return { kind: "none" };
  const templates = storeTemplates(store);
  const leader = asList(leaders).find((n) => n.toLowerCase() === m.handle);
  if (leader) return { kind: "leader", name: leader, text: m.rest };
  const template = templates.find((t) => handleOf(t.name) === m.handle);
  if (template) return { kind: "template", template, task: m.rest, ...(m.rest ? {} : { error: NO_TASK }) };
  return { kind: "none" };
}
const shortText = (s, n) => (lenOf(s) > n ? `${cutText(s, n - 1)}…` : s);
// The @ menu: live leaders first, then templates, those whose name starts with the query (a leading @ is ignored, case does not matter). At most 20.
// -> [{kind: "leader"|"template", name, label}]
function mentionChoices(query, store, leaders) {
  const q = String(query ?? "").replace(/^@/, "").toLowerCase();
  const templates = storeTemplates(store);
  const seen = new Set();
  const rows = [];
  for (const n of asList(leaders)) if (!seen.has(n.toLowerCase())) { seen.add(n.toLowerCase()); rows.push({ kind: "leader", name: n, label: "실행 중인 워커" }); }
  for (const t of templates) rows.push({ kind: "template", name: t.name, label: t.title ? `${t.title} · ${shortText(t.role, 30)}` : shortText(t.role, 40) });
  return rows.filter((r) => r.name.toLowerCase().startsWith(q)).slice(0, CHOICES_MAX);
}

// ---- launching (a plan only: the desk carries it out) ----
// The name of the leader a template starts: lead-<template name>, with -2, -3, ... when a live leader (`taken`) already has it. Never longer than hc's 32 characters:
// a base that would not fit with its suffix is cut (a name is at most 24 chars, so only a long base plus a two-digit suffix is ever cut).
function leaderName(template, taken) {
  const used = new Set(asList(taken).map((n) => n.toLowerCase()));
  const base = `${LEADER_PREFIX}${template?.name ?? ""}`.slice(0, HC_NAME_MAX);
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const name = `${base.slice(0, HC_NAME_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}
// The text of the hc template file that starts the leader (frontmatter + body); hc types the body, a blank line and the task as the leader's first message. `command` is
// the shell command line (see agent-launch.cjs). The framing is English; the role is the person's words, inserted as they are. The description is the marker that
// lets the desk find its own files again (TEMPLATE_MARK).
// `leaderRule` is prompts.cjs resolveLeaderRule's answer: "private" (the default here) keeps the private team texts; a "line" gives the generic text with that rule line.
function hcTemplateText(template, command, leaderRule = PRIVATE_RULE) {
  const name = template.name;
  const intro = leaderRule.kind === "private"
    ? `You are a team leader started from the agent template @${name} by the user from a Herdr desk channel, mode 알아서해. This is Herdr. By default (style B) follow GLOBAL/AI/WORK_STYLE.md and create no sessions. Create every issue per GLOBAL/AI/ISSUE_SETUP_GUIDE.md (type, assignee, labels, milestone, project, dates, parent) and verify it with \`gh issue view <n> --json issueType,assignees,labels,milestone,projectItems\` before reporting.`
    : `You are a team leader started from the agent template @${name} by the user from a Herdr desk channel (direct mode, no PO). This is Herdr. ${leaderRule.line}`;
  return [
    "---",
    `name: ${HC_FILE_PREFIX}${name}`,
    `description: ${TEMPLATE_MARK}${name} (#224)`,
    `command: ${command}`,
    "---",
    intro,
    "",
    `Role: ${template.role}`,
    "",
  ].join("\n");
}
// The task argument of `hc run` (hc puts it after the template body): the person's words as they are, then the channel.
function taskText(task, channel, leaderRule = PRIVATE_RULE) {
  const head = `Request (original, not translated): ${task}\nChannel: ${channel.name ? `${channel.name} (${channel.id})` : channel.id}`;
  if (leaderRule.kind === "private") return `${head}\nMode: direct (no PO). Start with leader-start.sh; report with herdr-team.sh report; reply to the user with herdr-team.sh say.`;
  const writer = `node ${path.join(__dirname, "inbox-write.cjs")}`;
  return `${head}\nMode: direct (no PO). Report to the desk with \`${writer} report --kind <start|done|decision|verify|stop> --title <title> --body <text>\`; reply to the user with \`${writer} say --text <text>\`.`;
}
// What starting a leader from `template` for `task` in `channel` needs: {name, session, model, effort, perm, env, labels, taskText} or {error}. Pure; throws nothing.
// `taken` = names of the live leaders; `accountDir` = the config folder of template.account, resolved by the caller (CLAUDE_CONFIG_DIR is set only with both).
function launchPlan(input) {
  try {
    const { template, task, channel, taken, accountDir, leaderRule } = isObj(input) ? input : {};
    if (!isObj(template) || !template.id || !template.name || !template.role || !template.model || requiredOf(template).some((f) => !template[f])) return { error: "템플릿이 올바르지 않습니다" };
    const what = typeof task === "string" ? task.trim() : "";
    if (!what) return { error: NO_TASK };
    if (!isObj(channel) || !channel.id) return { error: "채널을 알 수 없습니다" };
    const env = template.account !== null && template.account !== undefined && typeof accountDir === "string" && accountDir ? { CLAUDE_CONFIG_DIR: accountDir } : {};
    return {
      name: leaderName(template, taken),
      session: `리더 · ${template.title || template.name} · ${cutText(oneLine(what), SESSION_TASK_MAX).trimEnd()}`,
      model: template.model,
      effort: template.effort || "",
      program: template.program || null,
      perm: template.perm || null,
      env,
      labels: { role: "leader", "herdr.space": channel.space || "", channel: channel.id, template: template.id },
      taskText: taskText(what, channel, isObj(leaderRule) ? leaderRule : PRIVATE_RULE),
    };
  } catch { return { error: "실행 계획을 만들지 못했습니다" }; }
}

// ---- command line ----
// `node agents.cjs <cmd> ...` -> one JSON line on stdout, exit 0 (a rejected input is {error}); exit 2 for a wrong command line.
//   list | template-save '<json>' | template-delete <id> | resolve '<message>' '<leaders json>' | choices '<query>' '<leaders json>'
const USAGE = "usage: agents.cjs list | template-save <json> | template-delete <id> | resolve <message> [leaders json] | choices <query> [leaders json]";
const BAD_JSON = "입력 JSON을 읽지 못했습니다";
function parseArg(text, fallback) {
  if (text === undefined) return { value: fallback };
  try { return { value: JSON.parse(text) }; } catch { return { error: BAD_JSON }; }
}
// -> the object to print, or null for a usage error.
function runCommand(argv, dir = inboxDir()) {
  const [cmd, a, b] = argv;
  const bad = (p) => ({ ok: false, error: p.error });
  const json = (fn) => { const p = parseArg(a); return p.error ? bad(p) : fn(p.value); };
  const needs = (...v) => v.every((x) => typeof x === "string");
  if (cmd === "list") return readStore(dir);
  if (cmd === "template-save" && needs(a)) return json((v) => saveTemplate(dir, v));
  if (cmd === "template-delete" && needs(a)) return deleteTemplate(dir, a);
  if ((cmd === "resolve" || cmd === "choices") && needs(a)) {
    const l = parseArg(b, []);
    if (l.error) return bad(l);
    const s = readStore(dir);
    const store = s.ok ? s.store : emptyStore();
    return cmd === "resolve" ? { ...resolveMention(a, store, l.value), ...(s.ok ? {} : { storeError: s.error }) } : { choices: mentionChoices(a, store, l.value) };
  }
  return null;
}
if (require.main === module) {
  let out = null;
  try { out = runCommand(process.argv.slice(2)); } catch { out = { ok: false, error: "처리하지 못했습니다" }; }
  if (!out) { process.stderr.write(`${USAGE}\n`); process.exit(2); }
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

module.exports = {
  FILE, NAME_RE, EFFORTS, PERMS, TITLE_MAX, ROLE_MAX, CHOICES_MAX, SESSION_TASK_MAX, LOCK_STALE_MS, BAD, BUSY, NOWRITE, NO_TASK,
  inboxDir, agentsFile, writeJsonAtomic, withFileLock,
  validateTemplate, cleanStore, readStore, saveTemplate, deleteTemplate,
  resolveMention, mentionChoices, leaderName, hcTemplateText, taskText, launchPlan, runCommand,
  HC_FILE_PREFIX, TEMPLATE_MARK, HC_NAME_MAX,
};
