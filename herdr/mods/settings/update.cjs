// 설정 창 갱신 칸의 도우미. 창은 긴 명령을 돌리거나 Herdr 폴더 밖을 읽지 못해 herdr `exec`로 show | config <json> | start | skip 만 부르고,
// start는 run을 떼어 놓고(detached) 돌린다. run은 <appHome>/data/settings/update-state.json과 update.log를 쓴다.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const need = (names) => {
  for (const p of names) { try { return require(p); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; } }
  throw new Error(`${names[0]} not found`);
};
const K = need(["./agent-kinds.cjs", "../../agent-kinds/agent-kinds.cjs"]);
const CLI = need(["./agent-cli.cjs", "../inbox/agent-cli.cjs"]);

const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const PATH_MAX = 500;
const DEFAULT_BRANCH = "develop";
const STEP_TIMEOUT_MS = 20 * 60 * 1000;
const BEAT_MS = 5000;
const STALE_MS = 30000;
const LOG_MAX = 512 << 10;
const MEDIATOR_MODEL = "claude-sonnet-5-5", MEDIATOR_EFFORT = "medium"; // inbox.cjs MEDIATOR_MODEL·MEDIATOR_EFFORT: used only when the old claude's flags cannot be read
const RESUME_LINE = "/coordinator resume"; // Claude's; another kind sends its own coordinatorLine + " resume" (resumeLine)
const resumeLine = (id) => `${K.kindOf(id).coordinatorLine} resume`;
const STEPS = [
  { id: "playbook", label: "규칙·스킬·훅 (agent-playbook)" },
  { id: "mods", label: "모드 설치 (agent-mods)" },
  { id: "relay", label: "폰 앱 배포 (relay)" },
  { id: "bridge", label: "bridge 다시 켜기" },
  { id: "coord", label: "코디네이터 다시 시작" },
  { id: "herdr", label: "Herdr 다시 시작" },
];

const homeDir = (env) => env.HOME || env.USERPROFILE || os.homedir();
const filesOf = (home) => { const d = path.join(home, "data", "settings"); return { dir: d, config: path.join(d, "update.json"), state: path.join(d, "update-state.json"), log: path.join(d, "update.log") }; };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const writeJson = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(v, null, 2)}\n`);
  fs.renameSync(tmp, f);
};
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const absOk = (p) => typeof p === "string" && p.length > 0 && p.length <= PATH_MAX && !/[\x00-\x1f\x7f]/.test(p) && path.isAbsolute(p);
const short = (c) => String(c ?? "").slice(0, 7);
const alive = (pid) => { if (!Number.isInteger(pid) || pid <= 1) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

// Herdr started from the Dock has a launchd PATH without node, npx, hc or Homebrew: the usual folders are added after it.
function toolEnv(env = process.env) {
  const h = homeDir(env);
  const dirs = [...String(env.PATH ?? "").split(path.delimiter), path.dirname(process.execPath), path.join(h, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  const out = { ...env, PATH: [...new Set(dirs.filter(Boolean))].join(path.delimiter) };
  for (const k of ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SCOPE"]) delete out[k]; // 이 값이 있으면 hc가 Herdr를 띄운 터미널로 행동한다
  return out;
}
const which = (name, env) => {
  for (const d of String(env.PATH ?? "").split(path.delimiter)) { const f = path.join(d, name); if (d && isFile(f)) return f; }
  return null;
};

// ---- config ----
function sourceRepo(home, git) {
  const rec = readJson(path.join(home, "mods", "settings", ".source.json"));
  if (rec?.kind !== "local" || !absOk(rec.dir)) return "";
  const r = git(["-C", rec.dir, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return r.code === 0 ? r.stdout.trim().replace(/[\\/]\.git$/, "") : "";
}
function defaultsOf(home, env, git) {
  const repo = sourceRepo(home, git);
  const parent = repo ? path.dirname(repo) : "";
  const sib = parent ? path.join(parent, "agent-playbook") : "";
  return {
    playbookDir: sib && isDir(sib) ? sib : path.join(homeDir(env), "agent-playbook"),
    modsRepo: repo,
    branch: DEFAULT_BRANCH,
    worktree: repo ? path.join(parent, `${path.basename(repo)}-worktrees`, "install") : "",
  };
}
const CONFIG_KEYS = ["playbookDir", "modsRepo", "branch", "worktree"];
function effective(saved, defaults) {
  const out = {};
  for (const k of CONFIG_KEYS) out[k] = typeof saved?.[k] === "string" && saved[k].trim() ? saved[k].trim() : defaults[k];
  return out;
}
function checkConfig(c) {
  for (const k of ["playbookDir", "modsRepo", "worktree"]) if (c[k] && !absOk(c[k])) return `${k}는 절대 경로여야 합니다`;
  if (c.branch && !REF_RE.test(c.branch)) return "브랜치 이름은 영문·숫자·. _ / - 만 씁니다";
  if (c.worktree && c.modsRepo && path.resolve(c.worktree) === path.resolve(c.modsRepo)) return "설치 워크트리는 모드 저장소 폴더와 달라야 합니다(작업 중인 checkout을 바꾸지 않습니다)";
  return "";
}

// ---- pure rules ----
function changedAreas(files) {
  if (!Array.isArray(files)) return { relay: true, bridge: true };
  return {
    relay: files.some((f) => /^remote\/(relay|pwa)\//.test(f)),
    bridge: files.some((f) => /^remote\/bridge\//.test(f) || /^herdr\/mods\/inbox\/[^/]+\.cjs$/.test(f)), // bridge.cjs requires these by path
  };
}
const SHELLS = /^(zsh|bash|sh|dash|fish)$/;
// The agent kind of a foreground process ({name, argv}): its name or argv[0], or the script a node runtime runs (node <path>/agy), is a known binary.
const JS_RUNTIME = /(^|[\\/])(node|bun|deno)(\.exe)?$/i;
const kindOfProc = (f) => {
  const argv = Array.isArray(f?.argv) ? f.argv.map(String) : [];
  const names = [String(f?.name ?? ""), ...argv.slice(0, 1), ...(JS_RUNTIME.test(argv[0] ?? "") || JS_RUNTIME.test(String(f?.name ?? "")) ? argv.slice(1).filter((a) => !a.startsWith("-")).slice(0, 1) : [])];
  return K.IDS.find((id) => names.some((n) => K.KINDS[id].binRe.test(n))) ?? null;
};
// inbox.cjs restartClaudeTerm과 같은 읽기에 에이전트 종류와 argv를 더했다.
function termOf(stdout) {
  let j = null;
  try { j = JSON.parse(String(stdout ?? "")); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const base = (Array.isArray(j.argv) ? String(j.argv[0] ?? "") : "").split(/[\\/]/).pop().replace(/^-/, "").replace(/\.exe$/i, "").toLowerCase();
  const f = j.foreground ?? {};
  const pid = Number(f.pid);
  const kind = Number.isInteger(pid) && pid > 1 ? kindOfProc(f) : null;
  const cwd = typeof f.cwd === "string" && absOk(f.cwd) ? f.cwd : "";
  return {
    live: String(j.state ?? "") === "live" && (j.exit_code === null || j.exit_code === undefined),
    status: String(j?.status?.state ?? "").trim().toLowerCase(),
    shell: SHELLS.test(base),
    keep: j.keep === true,
    pid: kind ? pid : null,
    kind,
    cwd,
    argv: kind && Array.isArray(f.argv) ? f.argv.map(String) : null,
  };
}
// Flags a relaunch must not carry (it starts a new conversation, and the Remote Control name is set again): per kind, with or without a value.
const DROP_FLAGS = {
  claude: { value: new Set(["--resume", "-r", "--remote-control", "--session-id"]), bare: new Set(["--continue", "-c"]) },
  codex: { value: new Set(), bare: new Set(["--last"]) },
  antigravity: { value: new Set(["--conversation", "-p", "--print", "--prompt", "-i", "--prompt-interactive"]), bare: new Set(["--continue", "-c", "--remote-control"]) },
};
// {kind, flags} of a running agent's argv, or null (no agent binary, or started with a prompt). Codex's `resume [id]` subcommand is dropped too.
function agentFlags(argv) {
  if (!Array.isArray(argv)) return null;
  const at = argv.findIndex((a) => K.IDS.some((id) => K.KINDS[id].binRe.test(a)) || /[\\/]cli\.js$/.test(a));
  if (at < 0) return null;
  const kind = K.IDS.find((id) => K.KINDS[id].binRe.test(argv[at])) ?? "claude";
  const drop = DROP_FLAGS[kind];
  let rest = argv.slice(at + 1).map(String);
  if (kind === "codex" && rest[0] === "resume") { rest = rest.slice(1); if (rest[0] !== undefined && !rest[0].startsWith("-")) rest = rest.slice(1); }
  const out = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const key = a.split("=")[0];
    if (drop.bare.has(a)) continue;
    if (drop.value.has(key)) { if (!a.includes("=") && rest[i + 1] !== undefined && !rest[i + 1].startsWith("-")) i++; continue; }
    if (!a.startsWith("-") && out.length === 0) return null;
    out.push(a);
  }
  return { kind, flags: out };
}
const claudeFlags = (argv) => agentFlags(argv)?.flags ?? null;
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// The line typed into the shell: the running agent's own kind and flags when they can be read, else `choice` (agent-cli.json coordinator), else Claude on the mediator model.
// Whether the agent being relaunched had Remote Control on: started with the flag, or the inbox's record (po-remote/<po>.json) names its process.
// Remote Control is otherwise left off, as at the coordinator's start; the channel's "원격 연결 켜기" turns it on.
function remoteWasOn(inboxDir, pid, argv) {
  if (Array.isArray(argv) && argv.some((a) => /^--remote-control(=|$)/.test(String(a)))) return true;
  if (!Number.isInteger(pid) || !inboxDir) return false;
  let names = [];
  try { names = fs.readdirSync(path.join(inboxDir, "po-remote")).filter((n) => n.endsWith(".json")); } catch { return false; }
  return names.some((n) => { try { const o = JSON.parse(fs.readFileSync(path.join(inboxDir, "po-remote", n), "utf8")); return o?.on === true && o.pid === pid; } catch { return false; } });
}
function relaunchLine({ cwd, argv, acctDir, choice, remote: on = false }) {
  if (!absOk(cwd)) return "";
  const folder = cwd.split(/[\\/]/).filter(Boolean).pop() || "";
  const parsed = agentFlags(argv);
  const id = parsed ? parsed.kind : K.isKind(choice?.program) ? choice.program : "claude";
  const k = K.kindOf(id);
  const flags = parsed ? parsed.flags : choice ? K.launchArgv(id, choice).slice(1) : ["--model", MEDIATOR_MODEL, "--effort", MEDIATOR_EFFORT];
  const env = absOk(acctDir) && K.accountDirOk(k.id, acctDir) ? `${k.accountEnv}=${shq(acctDir)} ` : "";
  const remote = on && k.remoteControl ? k.remoteArgs(folder ? `코디네이터 · ${folder}` : "코디네이터") : [];
  return `cd ${shq(cwd)} && ${env}${k.bin}${[...flags, ...remote].map((a) => ` ${shq(a)}`).join("")}`;
}
// inbox.cjs claudeAcctDir와 같은 검사. `root` = 계정 폴더들의 부모 이름(Codex는 .codex-accounts).
function acctDirOf(stdout, home, root = ".claude-accounts") {
  let j = null;
  try { j = JSON.parse(String(stdout ?? "")); } catch { return null; }
  const dir = j && j.ok === true && typeof j.dir === "string" ? j.dir : "";
  const base = path.join(home, root) + path.sep;
  return dir.startsWith(base) && /^[a-z0-9][a-z0-9-]{0,18}$/.test(dir.slice(base.length)) ? dir : null;
}
function sessionsOf(list, names) {
  const terms = Array.isArray(list?.terminals) ? list.terminals : Array.isArray(list) ? list : [];
  const live = terms.filter((t) => t && t.address && String(t.state ?? "live") === "live");
  const role = (t) => String(t.labels?.[names.labelRole] ?? "").trim().toLowerCase();
  const coords = names.hubRole ? live.filter((t) => role(t) === names.hubRole.toLowerCase()) : [];
  const agentRe = (() => { try { return names.agentName ? new RegExp(names.agentName) : null; } catch { return null; } })();
  const workers = live.filter((t) => !coords.includes(t) && ((names.agentRole && role(t) === names.agentRole.toLowerCase()) || (agentRe && agentRe.test(String(t.name ?? "")))));
  const row = (t) => ({ address: String(t.address), name: String(t.name ?? t.address) });
  return { coords: coords.map(row), workers: workers.map(row) };
}
const BUSY = new Set(["working", "blocked"]);

// ---- state ----
const freshSteps = () => STEPS.map((s) => ({ ...s, state: "todo", note: "" }));
function readState(f) {
  const s = readJson(f.state);
  return s && typeof s === "object" ? s : { v: 1, last: {}, steps: freshSteps(), run: null };
}
// pid 0 = `start` wrote it and the child has not written yet.
const isRunning = (s, now = Date.now()) => Boolean(s?.run && s.run.phase === "running" && (Number(s.run.pid) === 0 || alive(Number(s.run.pid))) && now - Number(s.run.beat ?? 0) < STALE_MS);

// ---- commands ----
const gitRunner = (env) => (args, opts = {}) => {
  const r = spawnSync("git", args, { encoding: "utf8", env, timeout: opts.timeout ?? 120000, cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] });
  return { code: r.status ?? -1, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? r.error?.message ?? "") };
};

function show(home, env = process.env) {
  const f = filesOf(home);
  const tenv = toolEnv(env);
  const defaults = defaultsOf(home, env, gitRunner(tenv));
  const saved = readJson(f.config) ?? {};
  const state = readState(f);
  return { ok: true, files: f, saved, defaults, config: effective(saved, defaults), state, running: isRunning(state) };
}

function saveConfig(home, arg, env = process.env) {
  let patch;
  try { patch = JSON.parse(decodeURIComponent(String(arg ?? ""))); } catch { return { ...show(home, env), ok: false, error: "config needs a URL-encoded JSON object" }; }
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ...show(home, env), ok: false, error: "config needs a JSON object" };
  const next = {};
  for (const k of CONFIG_KEYS) if (typeof patch[k] === "string" && patch[k].trim()) next[k] = patch[k].trim();
  const why = checkConfig(next);
  if (why) return { ...show(home, env), ok: false, error: why };
  writeJson(filesOf(home).config, next);
  return { ...show(home, env), saved: true };
}

function start(home, flags, env = process.env) {
  const f = filesOf(home);
  const s = readState(f);
  if (isRunning(s)) return { ok: false, error: "이미 갱신하는 중입니다" };
  if (flags.only === "restart" && s.run?.phase !== "ask") return { ok: false, error: "다시 시작을 기다리는 코디네이터가 없습니다" };
  const args = [__filename, "run", "--home", home, ...(flags.force ? ["--force"] : []), ...(flags.confirmed ? ["--confirmed"] : []), ...(flags.only ? ["--only", flags.only] : [])];
  fs.mkdirSync(f.dir, { recursive: true });
  writeJson(f.state, { ...s, steps: flags.only === "restart" ? s.steps : freshSteps(), run: { ...(s.run ?? {}), phase: "running", pid: 0, beat: Date.now(), startedAt: Date.now() } }); // the window sees "running" before the child writes
  const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", env: toolEnv(env), cwd: f.dir });
  child.unref();
  return { ok: true, started: true, pid: child.pid };
}

function skip(home) {
  const f = filesOf(home);
  const s = readState(f);
  if (s.run?.phase !== "ask") return { ok: false, error: "기다리는 질문이 없습니다" };
  const st = s.steps.find((x) => x.id === "coord");
  if (st) { st.state = "skip"; st.note = "워커가 일하는 중이라 다시 시작하지 않았습니다. 새 규칙은 코디네이터를 다음에 열 때 적용됩니다"; }
  s.run = { ...s.run, phase: s.steps.some((x) => x.state === "fail") ? "fail" : "done", endedAt: Date.now() };
  delete s.ask;
  writeJson(f.state, s);
  return { ok: true, state: s };
}

// ---- run ----
function makeRun(home, flags, env) {
  const f = filesOf(home);
  const tenv = toolEnv(env);
  const git = gitRunner(tenv);
  const state = readState(f);
  if (flags.only !== "restart") { state.steps = freshSteps(); delete state.ask; }
  state.last = state.last && typeof state.last === "object" ? state.last : {};
  state.run = { id: Date.now(), pid: process.pid, phase: "running", startedAt: Date.now(), beat: Date.now(), force: Boolean(flags.force), only: flags.only ?? null };
  fs.mkdirSync(f.dir, { recursive: true });
  if (flags.only !== "restart") fs.writeFileSync(f.log, "");
  const save = () => { state.run.beat = Date.now(); writeJson(f.state, state); };
  const log = (line) => {
    try {
      if (fs.statSync(f.log).size > LOG_MAX) fs.writeFileSync(f.log, "[log] 로그가 길어 앞부분을 지웠습니다\n");
    } catch {}
    fs.appendFileSync(f.log, `${String(line).replace(/\r/g, "")}\n`);
  };
  const step = (id) => state.steps.find((s) => s.id === id);
  const set = (id, st, note = "") => { const s = step(id); if (s) { s.state = st; s.note = note; } log(`[${id}] ${st}${note ? `: ${note}` : ""}`); save(); };
  const cmd = (file, args, opts = {}) => new Promise((resolve) => {
    log(`$ ${[file, ...args].join(" ")}${opts.cwd ? `   (${opts.cwd})` : ""}`);
    let tail = "";
    let p;
    try { p = spawn(file, args, { cwd: opts.cwd, env: { ...tenv, ...(opts.env ?? {}) }, stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { log(String(e?.message ?? e)); resolve({ code: -1, out: String(e?.message ?? e) }); return; }
    const timer = setTimeout(() => { log("[update] 시간이 너무 오래 걸려 멈췄습니다"); try { p.kill("SIGTERM"); } catch {} }, opts.timeout ?? STEP_TIMEOUT_MS);
    const take = (b) => { const s = b.toString("utf8"); tail = (tail + s).slice(-4000); try { fs.appendFileSync(f.log, s.replace(/\r/g, "")); } catch {} };
    p.stdout.on("data", take);
    p.stderr.on("data", take);
    p.on("error", (e) => { take(Buffer.from(`${e.message}\n`)); });
    p.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out: tail }); });
  });
  const lastLine = (s) => String(s ?? "").split("\n").map((l) => l.trim()).filter(Boolean).pop()?.slice(0, 160) ?? "";
  const hcBin = env.HERDR_HC || which("hc", tenv) || "hc";
  const hc = (args, timeout = 10000) => {
    const r = spawnSync(hcBin, args, { encoding: "utf8", env: tenv, timeout, stdio: ["ignore", "pipe", "pipe"] });
    return { code: r.status ?? -1, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? r.error?.message ?? "") };
  };
  return { f, tenv, git, state, save, log, set, step, cmd, lastLine, hc, home, flags, env };
}

async function runPlaybook(R, cfg) {
  const { git, set, cmd, lastLine, state, flags } = R;
  const dir = cfg.playbookDir;
  set("playbook", "run");
  if (!isFile(path.join(dir, "setup.sh"))) { set("playbook", "fail", `규칙 저장소를 찾지 못했습니다(${dir}/setup.sh 없음). 폴더를 맞춰 주세요`); return false; }
  const branch = git(["-C", dir, "branch", "--show-current"]).stdout.trim();
  if (branch !== "main") { set("playbook", "fail", `규칙 저장소가 main이 아닌 ${branch || "분리된 HEAD"}에 있어 건드리지 않았습니다`); return false; }
  if (git(["-C", dir, "status", "--porcelain", "--untracked-files=no"]).stdout.trim()) { set("playbook", "fail", "규칙 저장소에 커밋하지 않은 변경이 있어 건드리지 않았습니다"); return false; }
  const fe = await cmd("git", ["-C", dir, "fetch", "origin", "main"], { timeout: 180000 });
  if (fe.code !== 0) { set("playbook", "fail", `main을 받지 못했습니다: ${lastLine(fe.out)}`); return false; }
  const ff = await cmd("git", ["-C", dir, "merge", "--ff-only", "origin/main"]);
  if (ff.code !== 0) { set("playbook", "fail", `main을 앞으로 감지 못했습니다(로컬 커밋이 있나요?): ${lastLine(ff.out)}`); return false; }
  const head = git(["-C", dir, "rev-parse", "HEAD"]).stdout.trim();
  if (!flags.force && head && head === state.last.playbook) { set("playbook", "skip", `바뀐 것 없음 (${short(head)})`); return false; }
  const r = await cmd("sh", ["setup.sh"], { cwd: dir });
  if (r.code !== 0) { set("playbook", "fail", `setup.sh 실패(${r.code}): ${lastLine(r.out)}`); return false; }
  const prev = state.last.playbook;
  state.last.playbook = head;
  set("playbook", "done", `${short(head)} 설치${prev ? ` (이전 ${short(prev)})` : ""}`);
  return true;
}

function fixSavedBranch(home, gone) {
  const file = filesOf(home).config;
  const saved = readJson(file);
  if (saved?.branch !== gone) return;
  writeJson(file, { ...saved, branch: DEFAULT_BRANCH });
}

async function runMods(R, cfg) {
  const { git, set, cmd, lastLine, state, flags, home } = R;
  const repo = cfg.modsRepo, wt = cfg.worktree;
  set("mods", "run");
  if (!repo || !isDir(path.join(repo, ".git"))) { set("mods", "fail", `모드 저장소를 찾지 못했습니다(${repo || "폴더 미지정"})`); return { ran: false, failed: true }; }
  if (!wt) { set("mods", "fail", "설치 워크트리 폴더를 정해 주세요"); return { ran: false, failed: true }; }
  let br = cfg.branch;
  let fe = await cmd("git", ["-C", repo, "fetch", "origin", br], { timeout: 180000 });
  let fellBack = "";
  if (fe.code !== 0 && br !== DEFAULT_BRANCH) {
    const gone = await cmd("git", ["-C", repo, "ls-remote", "--exit-code", "--heads", "origin", br]);
    if (gone.code === 2) {
      fellBack = br;
      br = DEFAULT_BRANCH;
      cfg.branch = br;
      fe = await cmd("git", ["-C", repo, "fetch", "origin", br], { timeout: 180000 });
      if (fe.code === 0) fixSavedBranch(home, fellBack);
    }
  }
  if (fe.code !== 0) { set("mods", "fail", `${br} 브랜치를 받지 못했습니다: ${lastLine(fe.out)}`); return { ran: false, failed: true }; }
  const target = git(["-C", repo, "rev-parse", "--verify", `refs/remotes/origin/${br}^{commit}`]).stdout.trim();
  if (!target) { set("mods", "fail", `origin/${br}를 찾지 못했습니다`); return { ran: false, failed: true }; }
  if (!fs.existsSync(path.join(wt, ".git"))) {
    if (fs.existsSync(wt)) { set("mods", "fail", `${wt}가 git 워크트리가 아니라 건드리지 않았습니다`); return { ran: false, failed: true }; }
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    const add = await cmd("git", ["-C", repo, "worktree", "add", "--detach", wt, target]);
    if (add.code !== 0) { set("mods", "fail", `설치 워크트리를 만들지 못했습니다: ${lastLine(add.out)}`); return { ran: false, failed: true }; }
  }
  const old = state.last.mods || null;
  const at = git(["-C", wt, "rev-parse", "HEAD"]).stdout.trim();
  if (!flags.force && old === target && at === target) { set("mods", "skip", `바뀐 것 없음 (${br} ${short(target)})${fellBack ? ` · ${fellBack}는 원격에 없어 ${br}로 되돌림` : ""}`); return { ran: false, failed: true }; }
  if (git(["-C", wt, "status", "--porcelain", "--untracked-files=no"]).stdout.trim()) { set("mods", "fail", `설치 워크트리(${wt})에 고친 파일이 있어 건드리지 않았습니다`); return { ran: false, failed: true }; }
  const co = await cmd("git", ["-C", wt, "checkout", "--detach", target]);
  if (co.code !== 0) { set("mods", "fail", `워크트리를 ${short(target)}로 옮기지 못했습니다: ${lastLine(co.out)}`); return { ran: false, failed: true }; }
  const inst = await cmd("sh", [path.join(wt, "herdr", "install.sh"), "--add", "inbox"], { cwd: wt, env: { HERDR_APP_HOME: home } });
  if (inst.code !== 0) { set("mods", "fail", `install.sh 실패(${inst.code}): ${lastLine(inst.out)}`); return { ran: false, failed: true }; }
  let files = null;
  if (old) { const d = git(["-C", repo, "diff", "--name-only", old, target]); if (d.code === 0) files = d.stdout.split("\n").map((s) => s.trim()).filter(Boolean); }
  state.last.mods = target;
  state.last.modsBranch = br;
  set("mods", "done", `${br} ${short(target)} 설치${old ? ` (이전 ${short(old)})` : ""}${fellBack ? ` · ${fellBack}는 원격에 없어 ${br}로 되돌림` : ""}`);
  return { ran: true, files };
}

async function runRemote(R, cfg, mods) {
  const { set, cmd, lastLine, flags } = R;
  const wt = cfg.worktree;
  const need = flags.force ? { relay: true, bridge: true } : mods.ran ? changedAreas(mods.files) : { relay: false, bridge: false };
  const why = mods.ran ? "remote/ 변경 없음" : "모드가 그대로라 건너뜀";
  if (mods.failed) { set("relay", "skip", "모드 설치 실패로 건너뜀"); set("bridge", "skip", "모드 설치 실패로 건너뜀"); return; }
  if (!need.relay) set("relay", "skip", why);
  else {
    set("relay", "run");
    const relay = path.join(wt, "remote", "relay");
    if (!isFile(path.join(relay, "wrangler.toml"))) set("relay", "fail", `${relay}/wrangler.toml이 없습니다`);
    else {
      const r = await cmd("npx", ["--yes", "wrangler", "deploy"], { cwd: relay });
      set("relay", r.code === 0 ? "done" : "fail", r.code === 0 ? "배포함" : `wrangler deploy 실패(${r.code}): ${lastLine(r.out)}. wrangler login이 필요할 수 있습니다`);
    }
  }
  if (!need.bridge) { set("bridge", "skip", mods.ran ? "bridge 변경 없음" : why); return; }
  if (process.platform !== "darwin") { set("bridge", "skip", "macOS에서만 자동 실행을 씁니다"); return; }
  set("bridge", "run");
  const b = path.join(wt, "remote", "bridge", "bridge.cjs");
  if (!isFile(b)) { set("bridge", "fail", `${b}가 없습니다`); return; }
  const u = await cmd(process.execPath, [b, "uninstall"]);
  if (u.code !== 0) { set("bridge", "fail", `bridge uninstall 실패(${u.code}): ${lastLine(u.out)}`); return; }
  const i = await cmd(process.execPath, [b, "install"]);
  set("bridge", i.code === 0 ? "done" : "fail", i.code === 0 ? "다시 켬" : `bridge install 실패(${i.code}): ${lastLine(i.out)}`);
}

function loadNames(home, env) {
  for (const p of [path.join(__dirname, "profile.cjs"), path.join(home, "mods", "inbox", "profile.cjs"), path.join(__dirname, "..", "inbox", "profile.cjs")]) {
    if (!isFile(p)) continue;
    try { const P = require(p); return P.namesOf(P.loadProfile(env)); } catch {}
  }
  return null;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function restartOne(R, address) {
  const { hc, log, home } = R;
  const get = () => { const r = hc(["get", address, "--json"]); return r.code === 0 ? termOf(r.stdout) : null; };
  const wait = async (ms, ok) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { await sleep(500); const t = get(); if (t && ok(t)) return t; } return null; };
  const sent = (r) => { if (r.code !== 0) return false; try { const j = JSON.parse(r.stdout); return !j?.error; } catch { return true; } };
  let term = get();
  if (!term) return "터미널 상태를 읽지 못했습니다";
  if (!term.live) return "터미널이 실행 중이 아닙니다";
  if (!term.shell || !term.keep) return "에이전트가 끝나면 닫히는 터미널이라 직접 종료 후 다시 켜야 합니다";
  if (term.status === "blocked") return "코디네이터가 질문 중이라 건너뛰었습니다";
  if (!term.pid) return "에이전트(Claude·Codex·Antigravity)가 이 터미널에서 실행 중이 아닙니다";
  const old = K.kindOf(term.kind);
  if (!term.cwd) return `${old.label}가 실행 중인 폴더를 알 수 없습니다`;
  const oldPid = term.pid, cwd = term.cwd, argv = term.argv;
  if (term.status === "working") {
    hc(["keys", address, "esc"]);
    term = await wait(15000, (t) => t.status !== "working");
    if (!term) return "하던 작업이 멈추지 않아 종료하지 않았습니다";
  }
  if (!sent(hc(["send", "--json", "--", address, old.exitLine], 70000))) return `${old.exitLine}를 보내지 못했습니다`;
  const out = await wait(20000, (t) => !t.live || !t.pid);
  if (!out) return `${old.label}가 종료되지 않았습니다`;
  if (!out.live) return `${old.label}를 종료하자 터미널이 닫혔습니다`;
  let choice = null;
  try { choice = CLI.choice("coordinator", R.env.HERDR_INBOX_DIR || path.join(homeDir(R.env), ".herdr-inbox")); } catch {}
  const next = agentFlags(argv)?.kind ?? choice?.program ?? "claude";
  let acct = null;
  if (next === "claude") {
    for (const p of [path.join(home, "mods", "inbox", "claude-account.cjs"), path.join(home, "mods", "gh-accounts", "claude-account.cjs")]) {
      if (!isFile(p)) continue;
      const r = spawnSync(process.execPath, [p, "resolve", "--cwd", cwd], { encoding: "utf8", env: R.tenv, timeout: 8000 });
      if (r.status === 0) acct = acctDirOf(r.stdout, homeDir(R.env));
      break;
    }
  } else if (next === "codex") {
    for (const p of [path.join(home, "mods", "inbox", "agent-account.cjs"), path.join(home, "mods", "gh-accounts", "agent-account.cjs")]) {
      if (!isFile(p)) continue;
      const r = spawnSync(process.execPath, [p, "codex", "resolve", "--cwd", cwd], { encoding: "utf8", env: R.tenv, timeout: 8000 });
      if (r.status === 0) acct = acctDirOf(r.stdout, homeDir(R.env), K.KINDS.codex.accountRoot);
      break;
    }
  }
  const line = relaunchLine({ cwd, argv, acctDir: acct, choice, remote: remoteWasOn(R.env.HERDR_INBOX_DIR || path.join(homeDir(R.env), ".herdr-inbox"), oldPid, argv) });
  const k = K.kindOf(next), resume = resumeLine(next);
  log(`[coord] ${address}: ${line}`);
  await sleep(300);
  if (!sent(hc(["send", "--json", "--", address, line], 70000))) return `${k.label}를 다시 실행하지 못했습니다. 터미널에서 직접: ${line}`;
  const back = await wait(30000, (t) => t.live && t.pid && t.pid !== oldPid);
  if (!back) return `${k.label}가 다시 실행되지 않았습니다. 터미널에서 직접: ${line}`;
  const ready = await wait(45000, (t) => t.live && t.pid && t.status !== "working" && t.status !== "blocked");
  if (!ready) return get()?.status === "blocked" ? `새 ${k.label}가 질문 중입니다(폴더 신뢰 등). 답한 뒤 ${resume}을 직접 보내세요` : `새 ${k.label}가 준비되지 않았습니다. ${resume}을 직접 보내세요`;
  await sleep(1500);
  const r = hc(["send", "--json", "--", address, resume], 70000);
  let ok = false;
  try { ok = r.code === 0 && JSON.parse(r.stdout)?.started === true; } catch {}
  return ok ? "" : `${resume}을 보내지 못했습니다. 직접 보내세요`;
}

async function runCoord(R, want) {
  const { set, state, hc, flags, home, env, log } = R;
  if (!want) { set("coord", "skip", "규칙이 그대로라 다시 시작하지 않음"); return; }
  set("coord", "run");
  const names = loadNames(home, env);
  if (!names || !names.hubRole) { set("coord", "skip", "코디네이터 규칙(프로필)을 쓰지 않아 건너뜀"); return; }
  const ls = hc(["ls", "--json"]);
  let list = null;
  try { list = JSON.parse(ls.stdout); } catch {}
  if (ls.code !== 0 || !list) { set("coord", "fail", `hc ls를 읽지 못했습니다: ${(ls.stderr || ls.stdout).trim().slice(0, 120)}`); return; }
  const { coords, workers } = sessionsOf(list, names);
  if (!coords.length) { set("coord", "skip", "실행 중인 코디네이터가 없습니다. 다음에 켤 때 새 규칙을 읽습니다"); return; }
  const statusOf = (a) => { const r = hc(["get", a, "--json"]); return r.code === 0 ? termOf(r.stdout)?.status ?? "" : ""; };
  const busyW = workers.filter((w) => BUSY.has(statusOf(w.address)));
  const busyC = coords.filter((c) => statusOf(c.address) === "working");
  if ((busyW.length || busyC.length) && !flags.confirmed) {
    state.ask = { workers: busyW.map((w) => w.name), coords: busyC.map((c) => c.name), all: coords.map((c) => c.name) };
    set("coord", "ask", `일하는 중: ${[...busyC, ...busyW].map((x) => x.name).join(", ")}`);
    state.run.phase = "ask";
    return;
  }
  delete state.ask;
  const bad = [];
  for (const c of coords) {
    log(`[coord] ${c.name} (${c.address}) 다시 시작`);
    const why = await restartOne(R, c.address);
    if (why) bad.push(`${c.name}: ${why}`);
    R.save();
  }
  set("coord", bad.length ? "fail" : "done", bad.length ? bad.join(" / ") : `${coords.map((c) => c.name).join(", ")} 다시 시작, 코디네이터 resume 줄 보냄`);
}

async function run(home, flags, env = process.env) {
  const R = makeRun(home, flags, env);
  const beat = setInterval(() => { try { R.save(); } catch {} }, BEAT_MS);
  try {
    R.save();
    const cfg = effective(readJson(R.f.config) ?? {}, defaultsOf(home, env, R.git));
    R.log(`[update] ${new Date().toISOString()} 규칙 ${cfg.playbookDir} · 모드 ${cfg.modsRepo} ${cfg.branch} → ${cfg.worktree}${flags.force ? " · 변경 없어도 다시" : ""}`);
    let rules = false;
    if (flags.only !== "restart") {
      rules = await runPlaybook(R, cfg);
      const mods = await runMods(R, cfg);
      await runRemote(R, cfg, mods);
      R.set("herdr", mods.ran ? "user" : "skip", mods.ran ? "모드를 새로 설치했습니다. Herdr를 다시 시작하면 적용됩니다" : mods.failed ? "모드 설치 실패로 건너뜀" : "모드가 그대로라 필요 없음");
    }
    await runCoord(R, flags.only === "restart" || rules || flags.force);
    if (R.state.run.phase !== "ask") R.state.run.phase = R.state.steps.some((s) => s.state === "fail") ? "fail" : "done";
  } catch (e) {
    R.log(`[update] 멈춤: ${e?.stack ?? e}`);
    R.state.run.phase = "fail";
    R.state.run.error = String(e?.message ?? e).slice(0, 200);
  } finally {
    clearInterval(beat);
    R.state.run.endedAt = Date.now();
    R.log(`[update] 끝: ${R.state.run.phase}`);
    R.save();
  }
}

function parseArgs(argv) {
  const out = { cmd: argv[0], home: null, force: false, confirmed: false, only: null, rest: [] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--home") out.home = argv[++i];
    else if (a === "--force") out.force = true;
    else if (a === "--confirmed") out.confirmed = true;
    else if (a === "--only") out.only = argv[++i] === "restart" ? "restart" : null;
    else out.rest.push(a);
  }
  return out;
}

async function main(argv, env = process.env) {
  const a = parseArgs(argv);
  const home = absOk(a.home) ? a.home : env.HERDR_APP_HOME || path.join(homeDir(env), ".config", "herdr-app");
  if (a.cmd === "show") return show(home, env);
  if (a.cmd === "config") return saveConfig(home, a.rest[0], env);
  if (a.cmd === "start") return start(home, a, env);
  if (a.cmd === "skip") return skip(home);
  if (a.cmd === "run") { await run(home, a, env); return null; }
  return { ok: false, error: "usage: node update.cjs show | config <url-encoded json> | start [--force] [--confirmed] [--only restart] | skip  (--home <appHome>)" };
}

if (require.main === module) {
  main(process.argv.slice(2)).then((out) => { if (out) process.stdout.write(`${JSON.stringify(out)}\n`); }, (e) => { process.stdout.write(`${JSON.stringify({ ok: false, error: String(e?.message ?? e) })}\n`); process.exitCode = 1; });
}
module.exports = { STEPS, changedAreas, termOf, claudeFlags, agentFlags, kindOfProc, resumeLine, relaunchLine, remoteWasOn, acctDirOf, sessionsOf, checkConfig, effective, defaultsOf, isRunning, toolEnv, main, RESUME_LINE };
