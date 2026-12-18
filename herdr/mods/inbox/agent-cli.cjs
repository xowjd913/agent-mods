// Which agent CLI (Claude Code, Codex CLI, Antigravity CLI) the coordinator, the workers and the reviewers use: <inbox dir>/agent-cli.json (docs/inbox-contract.md §16).
//   {v: 1, coordinator: {program, model, effort, perm}, worker: {...}, reviewer: {...}, channels?: {<channel id>: {coordinator?, worker?, reviewer?}}}   (0600, tmp + rename)
// coordinator / worker / reviewer are the defaults; a channel's role, when present, replaces the default role whole for that channel (absent = the default).
// The reviewer is only read (by the coordinator's rules); its empty program means "기본": the rules pick a tool other than the implementer's.
// A missing file or key is today's behaviour: Claude, the coordinator on MEDIATOR_MODEL / MEDIATOR_EFFORT. The settings window and the desk cannot require a .cjs:
//   node agent-cli.cjs get [--channel <id>] | set '<json patch>' | kinds | launch <coordinator|worker> ['<json opts>']   -> one JSON line, exit 0 (exit 2 for a wrong command line)
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const K = (() => {
  for (const p of ["./agent-kinds.cjs", "../../agent-kinds/agent-kinds.cjs"]) {
    try { return require(p); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
  }
  throw new Error("agent-kinds.cjs not found");
})();

const FILE = "agent-cli.json";
const VERSION = 1;
const ROLES = ["coordinator", "worker", "reviewer"];
const LAUNCH_ROLES = ["coordinator", "worker"];
const ROLE_NAME = { coordinator: "코디네이터", worker: "스레드(워커)", reviewer: "리뷰어" };
const BLANK = Object.freeze({ program: "", model: "", effort: "", perm: "" });
const FIELDS = ["program", "model", "effort", "perm"];
const MEDIATOR_MODEL = "claude-sonnet-5-5", MEDIATOR_EFFORT = "medium"; // inbox.cjs MEDIATOR_MODEL / MEDIATOR_EFFORT (a test keeps them equal)
const CHANNEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$/; // a channel id (ch-xxxx) or a room's id (po-..., a room channel's id)
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/\-[\]]{0,80}$/;
// Antigravity takes display names with spaces and brackets ("Gemini 3.7 Flash (Low)"); the other CLIs keep the narrow rule.
const modelOk = (k, m) => (k.id === "antigravity" ? K.AGY_MODEL_RE : MODEL_RE).test(m);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v.trim() : "");
const inboxDir = (env = process.env) => env.HERDR_INBOX_DIR || path.join(os.homedir(), ".herdr-inbox");
const fileOf = (dir) => path.join(dir, FILE);

// The choice of one role as saved: only known fields with valid values; an empty value means "the default".
function cleanRole(raw) {
  const r = isObj(raw) ? raw : {};
  const program = K.isKind(str(r.program)) ? str(r.program) : "";
  if (str(r.program) && !program) return { program: "", model: "", effort: "", perm: "" }; // a CLI no longer supported (gemini): its values mean nothing to Claude
  const k = K.kindOf(program || K.DEFAULT_ID);
  const model = modelOk(k, str(r.model)) ? str(r.model) : "";
  const effort = k.efforts.includes(str(r.effort)) ? str(r.effort) : "";
  const perm = k.permModes.includes(str(r.perm)) ? str(r.perm) : "";
  return { program, model, effort, perm };
}
// A role as saved; a reviewer without a program keeps no model / effort / perm (they belong to no tool).
const cleanFor = (role, raw) => { const r = cleanRole(raw); return role === "reviewer" && !r.program ? { ...BLANK } : r; };
// {error} for the first bad field of a role patch merged over `base`, else {value}. Fields left out keep their value; a program change drops effort / perm the new kind lacks.
function validateRole(patch, base = {}) {
  if (!isObj(patch)) return { error: "설정 값이 올바르지 않습니다" };
  const next = { ...cleanRole(base) };
  if ("program" in patch) {
    const p = str(patch.program);
    if (p && !K.isKind(p)) return { error: `프로그램(program)은 ${K.IDS.join(", ")} 중 하나여야 합니다` };
    if (p !== next.program) { next.model = ""; next.effort = ""; next.perm = ""; }
    next.program = p;
  }
  const k = K.kindOf(next.program || K.DEFAULT_ID);
  if ("model" in patch) {
    const m = str(patch.model);
    if (m && !modelOk(k, m)) return { error: "모델(model) 형식이 맞지 않습니다" };
    next.model = m;
  }
  if ("effort" in patch) {
    const e = str(patch.effort);
    if (e && !k.efforts.includes(e)) return { error: k.efforts.length ? `노력(effort)은 ${k.efforts.join(", ")} 중 하나여야 합니다` : `${k.label}에는 노력(effort) 설정이 없습니다` };
    next.effort = e;
  }
  if ("perm" in patch) {
    const p = str(patch.perm);
    if (p && !k.permModes.includes(p)) return { error: `권한(perm)은 ${k.permModes.join(", ")} 중 하나여야 합니다` };
    next.perm = p;
  }
  return { value: next };
}

// What a role really starts with: {program, model, effort, perm}, the defaults filled in (an empty model / effort / perm = no flag).
function effectiveRole(role, saved) {
  const s = cleanFor(role, saved);
  if (role === "reviewer") return s;
  const program = s.program || K.DEFAULT_ID;
  const k = K.kindOf(program);
  const claudeCoord = role === "coordinator" && program === "claude";
  return {
    program,
    model: s.model || (claudeCoord ? MEDIATOR_MODEL : role === "coordinator" ? k.defaultModel : ""),
    effort: s.effort || (claudeCoord ? MEDIATOR_EFFORT : role === "coordinator" ? k.defaultEffort : ""),
    perm: s.perm,
  };
}

// The channels' own roles as saved: only valid ids, only roles that name a program; a channel left with none is dropped.
function cleanChannels(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    if (!CHANNEL_RE.test(id) || !isObj(v)) continue;
    const c = {};
    for (const role of ROLES) { const r = isObj(v[role]) ? cleanRole(v[role]) : null; if (r?.program) c[role] = r; }
    if (Object.keys(c).length) out[id] = c;
  }
  return out;
}
// The channel id the store knows `id` by: the id itself, else the channel of channels.json whose room (po) is `id` (a coordinator knows its room id). "" = none.
function channelKey(store, id, dir = inboxDir()) {
  const want = str(id);
  if (!want || !CHANNEL_RE.test(want)) return "";
  if (store.channels?.[want]) return want;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, "channels.json"), "utf8"));
    const list = Array.isArray(j) ? j : Array.isArray(j?.channels) ? j.channels : [];
    const c = list.find((x) => isObj(x) && x.po === want && !x.deleted && typeof x.id === "string" && store.channels?.[x.id]);
    if (c) return c.id;
  } catch {}
  return "";
}
// The saved role a channel starts `role` with: its own when set, else the default.
const roleFor = (store, role, key) => store.channels?.[key]?.[role] ?? store[role];
const effectiveOf = (store, key = "") => Object.fromEntries(ROLES.map((role) => [role, effectiveRole(role, roleFor(store, role, key))]));

// -> {ok: true, file, exists, store: {v, coordinator, worker, reviewer, channels}, effective, channels: {<id>: effective}} | {ok: false, error, file}. Never throws, never writes.
// `channel` (optional) adds {channel: {id, key, own: {coordinator, worker, reviewer} (null = the default), effective}}.
function read(dir = inboxDir(), channel = "") {
  const file = fileOf(dir);
  let raw = {}, exists = false;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); exists = true; } catch (e) {
    if (e?.code !== "ENOENT") return { ok: false, file, error: "에이전트 CLI 설정 파일(agent-cli.json)을 읽지 못했습니다. 파일을 확인하세요." };
  }
  if (!isObj(raw) || (raw.v !== undefined && raw.v !== VERSION)) return { ok: false, file, error: "에이전트 CLI 설정 파일(agent-cli.json)의 모양이 맞지 않습니다." };
  const store = { v: VERSION, ...Object.fromEntries(ROLES.map((role) => [role, cleanFor(role, raw[role])])), channels: cleanChannels(raw.channels) };
  const out = { ok: true, file, exists, store, effective: effectiveOf(store), channels: Object.fromEntries(Object.keys(store.channels).map((id) => [id, effectiveOf(store, id)])) };
  if (str(channel)) {
    const key = channelKey(store, channel, dir);
    const own = store.channels[key] ?? {};
    out.channel = { id: str(channel), key, own: Object.fromEntries(ROLES.map((role) => [role, own[role] ?? null])), effective: effectiveOf(store, key) };
  }
  return out;
}
// The effective choice of one role, for `channel` when given (its own role, else the default); a broken file gives the defaults.
function choice(role, dir = inboxDir(), channel = "") {
  const r = read(dir, channel);
  if (!r.ok) return effectiveRole(role, {});
  return (r.channel?.effective ?? r.effective)[role];
}

function writeAtomic(file, data) {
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
// patch = {channel?: id, coordinator?: {...} | null, worker?: {...} | null, reviewer?: {...} | null}. Without channel the defaults change (null is refused); with it that channel's roles:
// null = back to the default, a patch over a channel with no role of its own starts from the default's values (so the saved role always names a program).
// A reviewer left with an empty program is "기본": the default drops its other values, a channel's goes back to the default.
// -> read()'s answer (with the channel) plus saved: true | {ok: false, error}. A broken file is never overwritten.
function write(dir, patch) {
  if (!isObj(patch)) return { ok: false, error: "설정 값이 올바르지 않습니다" };
  const ch = "channel" in patch ? str(patch.channel) : null;
  if (ch !== null && !CHANNEL_RE.test(ch)) return { ok: false, error: "채널 id가 올바르지 않습니다" };
  const cur = read(dir);
  if (!cur.ok) return cur;
  const next = { ...cur.store, channels: { ...cur.store.channels } };
  const own = ch ? { ...(next.channels[ch] ?? {}) } : null;
  for (const role of ROLES) {
    if (!(role in patch)) continue;
    const name = ROLE_NAME[role];
    if (patch[role] === null) {
      if (!own) return { ok: false, error: `${name}: 기본값은 지울 수 없습니다` };
      delete own[role];
      continue;
    }
    const base = own ? own[role] ?? { ...cur.store[role], program: cur.effective[role].program } : cur.store[role];
    const v = validateRole(patch[role], base);
    if (v.error) return { ok: false, error: `${name}: ${v.error}` };
    if (role === "reviewer" && !v.value.program) {
      if (v.value.model || v.value.effort || v.value.perm) return { ok: false, error: `${name}: 모델·노력·권한은 프로그램을 고른 뒤에 정합니다` };
      if (own) delete own[role]; else next[role] = { ...BLANK };
      continue;
    }
    if (own) own[role] = { ...v.value, program: v.value.program || K.DEFAULT_ID };
    else next[role] = v.value;
  }
  if (own) { if (Object.keys(own).length) next.channels[ch] = own; else delete next.channels[ch]; }
  if (!Object.keys(next.channels).length) delete next.channels;
  if (!writeAtomic(fileOf(dir), next)) return { ok: false, error: "에이전트 CLI 설정 파일을 쓰지 못했습니다. 폴더 권한을 확인하세요." };
  return { ...read(dir, ch ?? ""), saved: true };
}

// Codex models from ~/.codex/models_cache.json through the schedules mod's reader (the one parser), or [] when that mod is not installed.
function codexModels() {
  for (const p of [path.join(__dirname, "..", "schedules", "schedules.cjs")]) {
    try { const c = require(p).codexModels(); return Array.isArray(c?.models) ? c.models : []; } catch {}
  }
  return [];
}
// publicKinds() with Codex's models filled in from its cache and Antigravity's from `agy models`, and the list of unmeasured values.
function kinds(agy = K.agyModels) {
  const codex = codexModels();
  let ag = null;
  return {
    ok: true,
    kinds: K.publicKinds().map((k) => {
      if (k.id === "codex" && codex.length) return { ...k, models: codex.map((m) => m.slug), modelNames: Object.fromEntries(codex.map((m) => [m.slug, m.name])) };
      if (k.id === "antigravity" && (ag ??= agy()).length) return { ...k, models: ag };
      return k;
    }),
    assumed: K.ASSUMED,
  };
}

// What a desk needs to start `role`: the argv without the Remote Control flag (the desk adds it with the room's name), and the kind's lines.
// opts = {remote?: name, accountDir?, channel?: id} -> {ok, role, kind, label, argv, line, remoteFlag, coordinatorLine, resumeLine, exitLine, caps}
function launch(role, opts = {}, dir = inboxDir()) {
  if (!LAUNCH_ROLES.includes(role)) return { ok: false, error: "역할은 coordinator 또는 worker입니다" };
  const o = isObj(opts) ? opts : {};
  const c = choice(role, dir, str(o.channel));
  const k = K.kindOf(c.program);
  const accountDir = k.id === "claude" && str(o.accountDir) ? str(o.accountDir) : null;
  const remote = str(o.remote);
  const argv = K.launchArgv(k.id, { model: c.model, effort: c.effort, perm: c.perm });
  return {
    ok: true, role, kind: k.id, label: k.label, choice: c, argv,
    line: K.launchLine(k.id, { model: c.model, effort: c.effort, perm: c.perm, remote, accountDir }),
    remoteFlag: k.remoteControl ? k.remoteArgs("x")[0] : null,
    coordinatorLine: k.coordinatorLine, resumeLine: `${k.coordinatorLine} resume`, exitLine: k.exitLine, caps: k.caps,
  };
}

const USAGE = "usage: agent-cli.cjs get [--channel <id>] | set <json> | kinds | launch <coordinator|worker> [json]";
function runCommand(argv, dir = inboxDir()) {
  const [cmd, a, b] = argv;
  const parse = (t) => { try { return { value: JSON.parse(t) }; } catch { return { error: "입력 JSON을 읽지 못했습니다" }; } };
  if (cmd === "get" && a === undefined) return read(dir);
  if (cmd === "get" && a === "--channel" && typeof b === "string") return read(dir, b);
  if (cmd === "kinds") return kinds();
  if (cmd === "set" && typeof a === "string") { const p = parse(a); return p.error ? { ok: false, error: p.error } : write(dir, p.value); }
  if (cmd === "launch" && typeof a === "string") {
    const p = b === undefined ? { value: {} } : parse(b);
    return p.error ? { ok: false, error: p.error } : launch(a, p.value, dir);
  }
  return null;
}
if (require.main === module) {
  let out = null;
  try { out = runCommand(process.argv.slice(2)); } catch (e) { out = { ok: false, error: `처리하지 못했습니다: ${String(e?.message ?? e).slice(0, 120)}` }; }
  if (!out) { process.stderr.write(`${USAGE}\n`); process.exit(2); }
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

module.exports = { FILE, ROLES, FIELDS, CHANNEL_RE, cleanChannels, MEDIATOR_MODEL, MEDIATOR_EFFORT, inboxDir, cleanRole, validateRole, effectiveRole, read, choice, write, codexModels, kinds, launch, runCommand };
