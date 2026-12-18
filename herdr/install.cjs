#!/usr/bin/env node
// Herdr 모드 설치 도우미. install.sh와 install.ps1이 부른다. macOS·Linux·Windows에서 같은 동작을 한다.
//   node install.cjs mods --home <Herdr 설정 폴더> [--extras | --only <모드,..> | --add <모드,..>]
//     모드 폴더를 <home>/mods/<모드>/에 복사한다. 인자가 없으면 설치된 모드만 갱신하고, 처음이면 기본 모드를 넣는다.
//     --extras는 모든 모드, --only는 고른 모드만, --add는 설치된 모드에 더한다. 필요한 모드는 함께 넣는다.
//     이 설치기가 만들지 않은 같은 이름 폴더는 건드리지 않는다.
//   node install.cjs remove --home <home> --mods <모드,..> [--ref <브랜치>]
//     표시가 있는 모드 폴더만 지우고, 그 모드가 바꾼 레이아웃 블록을 되돌린다. 모드 폴더 밖의 기록은 지우지 않는다.
//   node install.cjs list --home <home>
//     모드마다 설명과 설치 상태를 한 줄씩 보여 준다.
//   node install.cjs pending-layout --home <home>
//     새로 복제해야 할 레이아웃 이름을 출력한다. 이미 있으면 아무것도 출력하지 않는다.
//   node install.cjs layout --home <home> [--created]
//     우리 레이아웃에 모드 블록을 처음 한 번만 넣는다. --created는 방금 복제한 레이아웃이라는 뜻이다.
//   node install.cjs hook --home <home> [--agent <claude|codex|antigravity>] [--settings <settings.json>] [--remove]
//     --agent가 없으면 Claude에 더해 ~/.codex·~/.gemini/antigravity-cli 폴더가 있는 CLI에도 넣고(Codex는 /hooks에서 한 번 신뢰해야 돈다), --remove는 셋 다에서 뺀다.
//     워커 보고 훅(inbox의 po-hook.cjs) 한 줄을 Claude Code 설정(기본 ~/.claude/settings.json, CLAUDE_CONFIG_DIR이 있으면 그 폴더)의
//     Stop·UserPromptSubmit·SubagentStart·SubagentStop에 넣는다. 다른 훅은 그대로 두고, 이미 있으면 바꾸지 않으며, 쓰기 전에 백업하고, JSON을 읽지 못하면 쓰지 않는다.
//     --solo를 붙이면 혼자 모드 기록(대화 화면이 코디네이터 없는 Claude 터미널의 말을 ~/.herdr-inbox/solo/에 저장)도 켠다(--remove --solo는 워커 보고 훅은 그대로 두고 기록 표시만 끈다). 기본은 꺼짐이다.
//     --remove는 우리 줄만 뺀다. 이 명령만 설정 파일을 건드린다(mods·remove는 건드리지 않는다).
//   node install.cjs statusline --home <home> [--settings <settings.json>] [--wrap | --remove]
//     usage-status의 기록기(mods/usage-status/usage-writer.cjs)를 Claude Code 설정의 statusLine에 등록한다(켜겠다고 한 때만 실행한다).
//     statusLine이 없으면 넣고, 이미 우리 것이면 그대로 두며, 다른 상태 줄이 있으면 바꾸지 않고 안내만 한다.
//     --wrap을 주면 있던 상태 줄 명령을 설정 옆 usage-writer-chain.json에 보관하고 기록기가 그 명령도 이어서 실행하게 한다.
//     --remove는 우리 줄만 빼고, 감싸 둔 상태 줄은 원래대로 돌려놓는다. 쓰기 전에 백업하고 JSON을 읽지 못하면 쓰지 않는다.
// 레이아웃 단계마다 기록 파일을 두어, 사용자가 되돌린 블록은 다시 바꾸지 않는다.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const AK = require("./agent-kinds/agent-kinds.cjs"); // agent CLI adapters (Claude, Codex, Antigravity)

const CORE = ["tabs-mine", "settings", "gh-accounts", "work", "prs", "wt-menu", "schedules"];
const EXTRAS = ["usage-status", "resource-monitor", "agent-groups", "leader-tabs", "path-menu", "inbox", "memo"];
const ALL = [...CORE, ...EXTRAS];
// 모드 설명과 꼭 함께 있어야 하는 모드. deps는 코드에서 확인한 것만 적는다.
//   work·prs: wt-menu 팝업을 연다(work/main.js, prs/main.js의 openOverlay). 패널 버튼은 tabs-mine에만 있다.
//   prs: 데이터를 mods/work/collect.cjs로 읽는다. schedules: 30초 tick을 tabs-mine이 부른다.
//   tabs-mine: 설정 버튼이 settings 창을 연다(tabs-mine/main.js의 openOverlay). settings: 계정 칸이 gh-accounts 블록을 그대로 쓴다.
//   gh-accounts: 오른쪽 패널의 계정 버튼은 없어지고 입구는 설정 창뿐이다. gh-account 도구(--gh-account)는 모드가 아니라 따로 설치한다.
const MODS = {
  "tabs-mine": { desc: "탭 줄. 오른쪽 패널 버튼과 설정 버튼을 더하고 예약 실행을 맡는다", deps: ["settings"] },
  settings: { desc: "설정 창: 계정·갱신·규칙·글자 크기·설치된 모드", deps: ["gh-accounts"] },
  work: { desc: "Work 패널: 누가 무엇을 하고 있나", deps: ["tabs-mine", "wt-menu"] },
  prs: { desc: "PRs 패널: 무엇을 손봐야 하나", deps: ["work", "tabs-mine", "wt-menu"] },
  "wt-menu": { desc: "워크트리 메뉴: Work·PRs에서 워크트리 줄을 누르면 뜨는 팝업", deps: [] },
  schedules: { desc: "예약 패널: 정해진 시각에 에이전트 돌리기", deps: ["tabs-mine"] },
  "usage-status": { desc: "아래 상태 줄에 Claude 사용률을 보여 준다", deps: [] },
  "resource-monitor": { desc: "아래 상태 줄 오른쪽에 Herdr와 모든 터미널의 CPU·메모리 합계를 보여 준다(누르면 프로젝트별 AI 세션)", deps: [] },
  "agent-groups": { desc: "왼쪽 사이드바 에이전트 목록을 작업별로 묶는다", deps: [] },
  "leader-tabs": { desc: "칸 머리줄에 워커 탭을 보여 준다", deps: [] },
  "path-menu": { desc: "터미널 경로를 Cmd·Ctrl+클릭하면 폴더 열기·파일 열기·경로 복사 메뉴를 띄운다", deps: [] },
  "gh-accounts": { desc: "계정 패널: 스페이스·저장소마다 쓸 GitHub 계정과 Claude 계정 고르기 (설정 창 계정 칸)", deps: [] },
  inbox: { desc: "대화 패널: 워커 보고를 스레드로 보고 워커에게 바로 답한다", deps: ["tabs-mine"] },
  memo: { desc: "메모 패널: 폴더 안의 .md 파일로 메모를 쓰고, 눌러서 코디네이터에게 보낸다", deps: ["tabs-mine"] },
};
const MARK = ".installed-by-herdr-installer";
// 예전 설치 스크립트가 남긴 표시. 이 표시가 있는 폴더도 우리 것으로 보고 덮어쓴다.
const LEGACY_MARK = ".installed-by-agent-playbook";
const LAYOUT_NAME = "dashboard";
// 예전 설치 스크립트가 만든 레이아웃. agent-groups 블록이 있으면 우리 것으로 보고 계속 쓴다.
const LEGACY_LAYOUT = "agent-groups";
// 이 설치기가 쓰는 레이아웃 이름(dashboard 또는 예전 agent-groups) 기록. 블록이 모두 빠진 뒤에도 같은 레이아웃을 알아본다.
const LAYOUT_MARK = ".herdr-installer-layout";
const SRC = path.join(__dirname, "mods");
// 모드 폴더 밖에 있지만 모드와 함께 복사할 파일. gh-accounts 패널은 설치·확인·계정 추가에 gh-account 도구를 쓴다.
const CLAUDE_ACCOUNT = ["claude-account/claude-account.cjs", "claude-account.cjs"]; // 책상에서 고른 Claude 계정(#121)
const INBOX_PROFILE = ["mods/inbox/profile.cjs", "profile.cjs"]; // work: collect.cjs reads the inbox profile (names, labels); settings: rules.cjs (규칙 칸) validates and writes it
// inbox also gets inbox-write.cjs (#297): the writer the generic (no private rules) leader text calls
const AGENT_KINDS = ["agent-kinds/agent-kinds.cjs", "agent-kinds.cjs"]; // the agent CLI adapters every helper asks instead of naming `claude`
const AGENT_ACCOUNT = ["agent-account/agent-account.cjs", "agent-account.cjs"]; // Codex accounts and Antigravity login; needs claude-account.cjs next to it
const BUNDLE = { "gh-accounts": [["gh-account/gh-account.cjs", "gh-account.cjs"], CLAUDE_ACCOUNT, AGENT_ACCOUNT], schedules: [CLAUDE_ACCOUNT, AGENT_KINDS, AGENT_ACCOUNT], inbox: [CLAUDE_ACCOUNT, ["tools/inbox-write.cjs", "inbox-write.cjs"], AGENT_KINDS, AGENT_ACCOUNT], "agent-groups": [CLAUDE_ACCOUNT, AGENT_KINDS], work: [INBOX_PROFILE, AGENT_KINDS], settings: [INBOX_PROFILE, AGENT_KINDS, ["mods/inbox/agent-cli.cjs", "agent-cli.cjs"]] };

function log(msg) { process.stdout.write(msg + "\n"); }

// "work,prs"처럼 쉼표로 나눈 모드 이름. 모르는 이름이 있으면 쓸 수 있는 이름과 함께 오류를 낸다.
function parseNames(value, flag) {
  const names = [...new Set(String(value ?? "").split(/[,\s]+/).filter(Boolean))];
  if (!names.length) throw new Error(`${flag} 뒤에 모드 이름이 필요합니다. 쓸 수 있는 이름: ${ALL.join(", ")}`);
  const bad = names.filter((n) => !ALL.includes(n));
  if (bad.length) throw new Error(`알 수 없는 모드: ${bad.join(", ")}. 쓸 수 있는 이름: ${ALL.join(", ")}`);
  return names;
}

function parseArgs(argv) {
  const out = { cmd: argv[0], home: null, ref: null, extras: false, only: null, add: null, mods: null, created: false, settings: null, remove: false, solo: false, wrap: false, statusline: false, agent: null };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--home") out.home = argv[++i];
    else if (a === "--ref") { out.ref = argv[++i]; if (!REF_RE.test(out.ref ?? "")) throw new Error("--ref 뒤에는 브랜치 이름(영문·숫자·. _ / -)이 필요합니다."); }
    else if (a === "--extras") out.extras = true;
    else if (a === "--only") out.only = parseNames(argv[++i], a);
    else if (a === "--add") out.add = parseNames(argv[++i], a);
    else if (a === "--mods") out.mods = parseNames(argv[++i], a);
    else if (a === "--created") out.created = true;
    else if (a === "--settings") { out.settings = argv[++i]; if (!out.settings) throw new Error("--settings 뒤에 파일 경로가 필요합니다."); }
    else if (a === "--remove") out.remove = true;
    else if (a === "--solo") out.solo = true;
    else if (a === "--wrap") out.wrap = true;
    else if (a === "--statusline") out.statusline = true;
    else if (a === "--agent") { out.agent = argv[++i]; if (!AK.isKind(out.agent)) throw new Error(`--agent 뒤에는 ${AK.IDS.join(", ")} 중 하나가 필요합니다.`); }
    else throw new Error(`알 수 없는 인자: ${a}`);
  }
  if (!out.home) throw new Error("--home이 필요합니다.");
  if ([out.extras, out.only, out.add].filter(Boolean).length > 1) throw new Error("--extras, --only, --add 중 하나만 쓸 수 있습니다.");
  if (out.wrap && out.remove) throw new Error("--wrap과 --remove는 함께 쓸 수 없습니다.");
  if (out.cmd === "remove" && !out.mods) throw new Error(`remove에는 --mods가 필요합니다. 쓸 수 있는 이름: ${ALL.join(", ")}`);
  return out;
}

// 내려받은 브랜치로 쓸 수 있는 글자(셸·주소에 그대로 넣어도 안전한 것만). HEAD(저장소 기본 브랜치)도 받는다.
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,99}$/;
// 설정 창이 모드를 설치·제거할 때 어느 설치기를 돌릴지 알도록, 설치한 출처를 settings 모드 폴더에 남긴다.
//   원격(curl|sh, irm): { kind: "remote", ref: <브랜치 또는 HEAD> }  /  저장소 복제본에서 실행: { kind: "local", dir: <그 herdr 폴더> }
const SOURCE_FILE = ".source.json";
const modDir = (home, mod) => path.join(home, "mods", mod);
const ours = (dir) => fs.existsSync(path.join(dir, MARK)) || fs.existsSync(path.join(dir, LEGACY_MARK));
// 레이아웃에 넣어도 되는 모드: 우리 표시가 있고 main.js가 있는 폴더.
const available = (home, mod) => ours(modDir(home, mod)) && fs.existsSync(path.join(modDir(home, mod), "main.js"));

const installedMods = (home) => ALL.filter((m) => ours(modDir(home, m)));
// 출처를 적는다. ref가 있으면 원격 그 브랜치, 없으면 이 복제본이다. settings가 우리 폴더로 있을 때만 쓴다.
function writeSource(home, ref) {
  const dir = modDir(home, "settings");
  if (!ours(dir)) return false;
  fs.writeFileSync(path.join(dir, SOURCE_FILE), JSON.stringify(ref ? { kind: "remote", ref } : { kind: "local", dir: __dirname }) + "\n");
  return true;
}

// 고른 모드에 필요한 모드를 더한다. added는 [더한 모드, 그것이 필요한 모드] 목록이다.
function withDeps(list) {
  const want = new Set(list);
  const added = [];
  const visit = (m) => {
    for (const d of MODS[m].deps) {
      if (!want.has(d)) { want.add(d); added.push([d, m]); visit(d); }
    }
  };
  for (const m of list) visit(m);
  return { mods: ALL.filter((m) => want.has(m)), added };
}

// 1) 모드 복사. opts는 { extras, only, add }이고, 예전처럼 true/false를 주면 extras로 본다.
function installMods(home, opts = {}) {
  if (typeof opts === "boolean") opts = { extras: opts };
  const result = { installed: [], skipped: [], added: [], kept: [] };
  const have = installedMods(home);
  let base;
  if (opts.extras) base = ALL;
  else if (opts.only) base = opts.only;
  else if (opts.add) base = [...have, ...opts.add];
  else base = have.length ? have : CORE; // 처음 설치면 기본 모드, 아니면 설치된 모드만 갱신
  const { mods, added } = withDeps(base);
  for (const [dep, by] of added) log(`${by} 에 ${dep} 이(가) 필요해 함께 설치합니다.`);
  result.added = added.map(([dep]) => dep);
  result.kept = have.filter((m) => !mods.includes(m));
  if (result.kept.length) log(`고르지 않은 모드는 그대로 둡니다: ${result.kept.join(", ")}. 지우려면 제거 옵션(--remove, Windows는 -Remove)을 쓰세요.`);
  for (const mod of mods) {
    const target = modDir(home, mod);
    if (fs.existsSync(target) && !ours(target)) {
      log(`${target} 은(는) 이 설치기가 만든 폴더가 아니라 덮어쓰지 않고 건너뜁니다. 폴더 이름을 바꾸거나 지운 뒤 다시 실행하세요.`);
      result.skipped.push(mod);
      continue;
    }
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(path.join(SRC, mod), target, { recursive: true, force: true });
    for (const [from, to] of BUNDLE[mod] || []) fs.copyFileSync(path.join(__dirname, from), path.join(target, to));
    fs.writeFileSync(path.join(target, MARK), "");
    if (mod === "settings") writeSource(home, opts.ref);
    log(`모드 설치: ${target}`);
    result.installed.push(mod);
  }
  return result;
}

// 1-1) Claude 계정 폴더마다 공통 설정(CLAUDE.md, settings.json, skills ...) 링크를 맞춘다(#206). 설치할 때마다 다시 맞춘다.
// claude-account 도구를 함께 복사한 모드를 설치했을 때만 하고, 실패해도 설치를 실패시키지 않는다. 계정 폴더는 HOME(또는 over.home) 아래에 있다.
function syncClaudeAccounts(installed, over = {}) {
  const wanted = (installed || []).some((m) => (BUNDLE[m] || []).includes(CLAUDE_ACCOUNT));
  if (!wanted) return null;
  try {
    const ca = require("./claude-account/claude-account.cjs");
    const r = ca.sync(ca.makeCtx(over));
    if (!r.accounts.length) return r;
    const diverged = [];
    for (const a of r.accounts) for (const n of a.diverged) diverged.push(`${a.id}/${n}`);
    log(`Claude 계정 폴더 ${r.accounts.length}개에 공통 설정을 연결했습니다${diverged.length ? ` (계정 폴더에 따로 있어 그대로 둔 것: ${diverged.join(", ")})` : ""}`);
    return r;
  } catch (e) {
    log(`Claude 계정 폴더의 공통 설정 연결은 건너뜁니다: ${String(e && e.message || e).split("\n")[0]}`);
    return null;
  }
}

// 1-2) Codex 계정 폴더(~/.codex-accounts/<id>)마다 공통 설정(AGENTS.md, hooks.json, skills ...) 링크와 config.toml의 파일 저장 줄을 맞춘다.
// agent-account 도구를 함께 복사한 모드를 설치했을 때만 하고, 실패해도 설치를 실패시키지 않는다.
function syncAgentAccounts(installed, over = {}) {
  const wanted = (installed || []).some((m) => (BUNDLE[m] || []).includes(AGENT_ACCOUNT));
  if (!wanted) return null;
  try {
    const aa = require("./agent-account/agent-account.cjs");
    const r = aa.sync(aa.makeCtx(over), aa.SPECS.codex);
    if (!r.accounts.length) return r;
    const diverged = [];
    for (const a of r.accounts) for (const n of a.diverged) diverged.push(`${a.id}/${n}`);
    log(`Codex 계정 폴더 ${r.accounts.length}개에 공통 설정을 연결했습니다${diverged.length ? ` (계정 폴더에 따로 있어 그대로 둔 것: ${diverged.join(", ")})` : ""}`);
    return r;
  } catch (e) {
    log(`Codex 계정 폴더의 공통 설정 연결은 건너뜁니다: ${String(e && e.message || e).split("\n")[0]}`);
    return null;
  }
}

// 2) 레이아웃
function readLayout(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function writeLayout(file, layout) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(layout, null, 2) + "\n");
  fs.renameSync(tmp, file);
}
function walk(node, fn) {
  if (!node || typeof node !== "object") return;
  fn(node);
  for (const child of Array.isArray(node.children) ? node.children : []) walk(child, fn);
}
function usesMod(layout, mods) {
  let found = linkHandlers(layout).some((m) => mods.includes(m));
  walk(layout, (n) => {
    if (n.content && mods.includes(n.content.mod)) found = true;
    const h = n.content?.pane?.header?.content;
    if (h && mods.includes(h.mod)) found = true;
  });
  return found;
}

// 레이아웃 맨 위의 link_handlers(터미널 링크 Cmd·Ctrl+클릭을 맡는 모드 순서). 없으면 빈 배열.
function linkHandlers(l) {
  return Array.isArray(l?.link_handlers) ? l.link_handlers : [];
}
function addLinkHandler(l, mod) {
  if (!Array.isArray(l.link_handlers)) l.link_handlers = [];
  if (!l.link_handlers.includes(mod)) l.link_handlers.push(mod);
  return null;
}
// 목록에서 모드를 뺀다. 비면 키를 지워 넣기 전 모양으로 돌린다. 뺀 개수를 돌려준다.
function dropLinkHandler(l, mod) {
  const before = linkHandlers(l).length;
  if (!before) return 0;
  l.link_handlers = l.link_handlers.filter((m) => m !== mod);
  const n = before - l.link_handlers.length;
  if (!l.link_handlers.length) delete l.link_handlers;
  return n;
}

const layoutFile = (home, name) => path.join(home, "layouts", name + ".json");
// 기록 파일이 가리키는 레이아웃 이름. 기록이 없으면 null. 예전 기록은 내용과 상관없이 dashboard를 뜻한다.
function recordedLayout(home) {
  let text;
  try { text = fs.readFileSync(path.join(home, LAYOUT_MARK), "utf8").trim(); } catch { return null; }
  return text === LEGACY_LAYOUT ? LEGACY_LAYOUT : LAYOUT_NAME;
}
// 쓰고 있는 레이아웃 이름을 남겨, 블록이 모두 빠진 뒤에도 같은 레이아웃을 우리 것으로 본다.
function rememberLayout(home, file) {
  fs.writeFileSync(path.join(home, LAYOUT_MARK), path.basename(file, ".json") + "\n");
}

// 우리 레이아웃 파일 경로. 없으면 null, 같은 이름의 다른 레이아웃이면 { foreign }.
function findLayout(home, created) {
  const recorded = recordedLayout(home);
  if (recorded && fs.existsSync(layoutFile(home, recorded))) return { file: layoutFile(home, recorded) };
  // 기록이 없는 예전 설치는 agent-groups 블록으로 알아본다.
  const legacy = layoutFile(home, LEGACY_LAYOUT);
  if (fs.existsSync(legacy)) {
    try { if (usesMod(readLayout(legacy), [LEGACY_LAYOUT])) return { file: legacy }; } catch { /* 아래로 */ }
  }
  const file = layoutFile(home, LAYOUT_NAME);
  if (!fs.existsSync(file)) return null;
  if (created) return { file };
  try { if (usesMod(readLayout(file), [...CORE, ...EXTRAS])) return { file }; } catch { /* 아래로 */ }
  return { foreign: file };
}

// 블록의 mod 이름을 from에서 to로 바꾼다. 바꾼 개수를 돌려준다.
function swapMod(l, from, to) {
  let n = 0;
  walk(l, (node) => { if (node.content?.mod === from) { node.content.mod = to; n++; } });
  return n;
}
function swapHeader(l, from, to) {
  let n = 0;
  walk(l, (node) => {
    const h = node.content?.pane?.header?.content;
    if (h && h.mod === from) { h.mod = to; n++; }
  });
  return n;
}
// 상태 줄 블록(workspace-status 또는 usage-status)을 가로 줄로 바꿔 오른쪽에 mod 블록을 붙인다.
// 상태 줄 높이·자리는 그대로라 세션 칸 크기는 바뀌지 않는다. 원래 블록은 id 뒤에 "-main"을 붙여 왼쪽에 둔다.
const STATUS_MODS = ["workspace-status", "usage-status"];
const STATUS_SIDE_W = 260;
const ROW_KEEP = ["id", "size", "min", "max", "hidden"]; // 줄로 바뀐 자리에 남길 속성. 나머지는 원래 블록에 그대로 둔다
function addStatusSide(l, id, mod) {
  let host = null;
  walk(l, (n) => { if (!host && n.type === "block" && STATUS_MODS.includes(n.content?.mod)) host = n; });
  if (!host) return "상태 줄(workspace-status) 블록을 찾지 못했습니다.";
  const inner = { ...host, id: `${host.id}-main`, size: { weight: 1 } };
  for (const k of ROW_KEEP) if (k !== "id" && k !== "size") delete inner[k];
  const row = Object.fromEntries(ROW_KEEP.filter((k) => k in host).map((k) => [k, host[k]]));
  for (const k of Object.keys(host)) delete host[k];
  Object.assign(host, row, { type: "row", resizable: false, children: [inner, { id, type: "block", content: { mod }, size: { px: STATUS_SIDE_W } }] });
  return null;
}
// addStatusSide를 되돌린다: mod 블록을 빼고, 남은 블록이 하나면 줄 자리로 되돌린다. 바꾼 개수를 돌려준다.
function dropStatusSide(l, mod) {
  let n = 0;
  walk(l, (node) => {
    const kids = Array.isArray(node.children) ? node.children : null;
    if (!kids || !kids.some((k) => k?.content?.mod === mod)) return;
    const rest = kids.filter((k) => k?.content?.mod !== mod);
    n++;
    if (node.type === "row" && rest.length === 1 && rest[0].type === "block") {
      const keep = Object.fromEntries(ROW_KEEP.filter((k) => k in node).map((k) => [k, node[k]]));
      const inner = { ...rest[0] };
      delete inner.size;
      for (const k of Object.keys(node)) delete node[k];
      Object.assign(node, inner, keep);
    } else node.children = rest;
  });
  return n;
}
function panelBody(l) {
  let body = null;
  walk(l, (node) => { if (node.id === "panel-body" && node.type === "stack") body = node; });
  if (body && !Array.isArray(body.children)) body.children = [];
  return body;
}
function fixActive(body) {
  if (body.children.length && !body.children.some((k) => k?.id === body.active)) body.active = body.children[0].id;
}
// 오른쪽 패널에 모드 블록을 하나 더한다. Files가 없으면 맨 앞에 넣어 기본 버튼이 남게 한다.
function addPanel(l, id, mod) {
  const body = panelBody(l);
  if (!body) return "panel-body를 찾지 못했습니다.";
  const kids = body.children;
  if (!kids.some((k) => k?.content?.mod === "files")) kids.unshift({ id: "files", type: "block", content: { mod: "files" } });
  if (!kids.some((k) => k?.content?.mod === mod)) kids.push({ id, type: "block", content: { mod } });
  fixActive(body);
  return null;
}
function dropPanel(l, mod) {
  const body = panelBody(l);
  if (!body) return 0;
  const before = body.children.length;
  body.children = body.children.filter((k) => k?.content?.mod !== mod);
  fixActive(body);
  return before - body.children.length;
}

// 각 단계: 쓸 모드, 기록 파일, 이미 반영됐는지, 바꾸는 함수, 되돌리는 함수(제거할 때).
// 기록 파일은 그 모드 폴더에 두므로, 모드를 지우면 기록도 함께 사라진다.
const STEPS = [
  {
    name: "에이전트 목록(agent-groups)",
    needs: ["agent-groups"],
    mark: ["agent-groups", ".agents-swapped"],
    done: (l) => usesMod(l, ["agent-groups"]),
    apply: (l) => (swapMod(l, "agents", "agent-groups") ? null : "agents 블록을 찾지 못했습니다."),
    undo: (l) => swapMod(l, "agent-groups", "agents"),
  },
  {
    name: "상태 줄(usage-status)",
    needs: ["usage-status"],
    mark: ["usage-status", ".status-swapped"],
    done: (l) => usesMod(l, ["usage-status"]),
    apply: (l) => (swapMod(l, "workspace-status", "usage-status") ? null : "workspace-status 블록을 찾지 못했습니다."),
    undo: (l) => swapMod(l, "usage-status", "workspace-status"),
  },
  {
    // 상태 줄을 가로로 나눠 오른쪽에 붙인다. usage-status 단계보다 뒤에 두고, 두 단계 모두 블록을 mod 이름으로 찾으므로 순서가 바뀌어도 맞는다.
    name: "상태 줄 리소스(resource-monitor)",
    needs: ["resource-monitor"],
    mark: ["resource-monitor", ".status-side-added"],
    done: (l) => usesMod(l, ["resource-monitor"]),
    apply: (l) => addStatusSide(l, "status-resources", "resource-monitor"),
    undo: (l) => dropStatusSide(l, "resource-monitor"),
  },
  {
    name: "탭 줄(tabs-mine)",
    needs: ["tabs-mine"],
    mark: ["tabs-mine", ".tabs-swapped"],
    done: (l) => usesMod(l, ["tabs-mine"]),
    apply: (l) => (swapMod(l, "tabs", "tabs-mine") ? null : "tabs 블록을 찾지 못했습니다."),
    undo: (l) => swapMod(l, "tabs-mine", "tabs"),
  },
  {
    name: "오른쪽 패널 Work(work)",
    needs: ["work"],
    mark: ["work", ".work-board-added"],
    done: () => false,
    apply: (l) => addPanel(l, "work-board", "work"),
    undo: (l) => dropPanel(l, "work"),
    after: (home) => fs.rmSync(path.join(modDir(home, "work"), ".panels-swapped"), { force: true }),
  },
  {
    name: "오른쪽 패널 PRs(prs)",
    needs: ["prs"],
    mark: ["prs", ".pr-board-added"],
    done: () => false,
    apply: (l) => addPanel(l, "pr-board", "prs"),
    undo: (l) => dropPanel(l, "prs"),
  },
  {
    name: "오른쪽 패널 예약(schedules)",
    needs: ["schedules"],
    mark: ["schedules", ".board-added"],
    done: () => false,
    apply: (l) => addPanel(l, "schedules-board", "schedules"),
    undo: (l) => dropPanel(l, "schedules"),
  },
  {
    // 계정 화면의 입구는 설정 창뿐이라(#126) 패널을 더하지 않고, 예전 설치가 더해 둔 accounts-board 는 갱신할 때 한 번 뺀다.
    // 기록 이름을 새로 정해 예전 .board-added 기록과 무관하게 한 번 돈다. 제거할 때도 남은 블록을 되돌린다.
    name: "오른쪽 패널 계정(gh-accounts) 정리",
    needs: ["gh-accounts"],
    mark: ["gh-accounts", ".board-dropped"],
    done: (l) => !(panelBody(l)?.children ?? []).some((k) => k?.content?.mod === "gh-accounts"),
    apply: (l) => { dropPanel(l, "gh-accounts"); return null; },
    undo: (l) => dropPanel(l, "gh-accounts"),
  },
  {
    name: "오른쪽 패널 대화(inbox)",
    needs: ["inbox"],
    mark: ["inbox", ".board-added"],
    done: () => false,
    apply: (l) => addPanel(l, "inbox-board", "inbox"),
    undo: (l) => dropPanel(l, "inbox"),
  },
  {
    name: "오른쪽 패널 메모(memo)",
    needs: ["memo"],
    mark: ["memo", ".board-added"],
    done: () => false,
    apply: (l) => addPanel(l, "memo-board", "memo"),
    undo: (l) => dropPanel(l, "memo"),
  },
  {
    name: "칸 머리줄(leader-tabs)",
    needs: ["leader-tabs"],
    mark: ["leader-tabs", ".header-swapped"],
    done: (l) => usesMod(l, ["leader-tabs"]),
    apply: (l) => (swapHeader(l, "pane", "leader-tabs") ? null : "칸 머리줄(pane) 블록을 찾지 못했습니다."),
    undo: (l) => swapHeader(l, "leader-tabs", "pane"),
  },
  {
    name: "터미널 경로 메뉴(path-menu)",
    needs: ["path-menu"],
    mark: ["path-menu", ".link-handler-added"],
    done: (l) => linkHandlers(l).includes("path-menu"),
    apply: (l) => addLinkHandler(l, "path-menu"),
    undo: (l) => dropLinkHandler(l, "path-menu"),
  },
];

// 예전 설치기는 탭 줄·Work·PRs를 한 단계로 넣고 work/.panels-added 하나만 남겼다. 단계별 기록으로 옮긴다.
const LEGACY_PANELS = [["tabs-mine", ".tabs-swapped"], ["work", ".work-board-added"], ["prs", ".pr-board-added"]];
function migrateMarks(home) {
  const old = path.join(modDir(home, "work"), ".panels-added");
  if (!fs.existsSync(old)) return;
  for (const [mod, file] of LEGACY_PANELS) {
    if (ours(modDir(home, mod))) fs.writeFileSync(path.join(modDir(home, mod), file), "");
  }
  fs.rmSync(old, { force: true });
}

// 대화 레이아웃(<기본 레이아웃>-ui): 기본 레이아웃에서 터미널이 있는 main 칸(content.tab "active", 없으면 id "main")만 대화로 바꾼 복사본.
// 터미널 모드(기본 레이아웃)와 `layout.switch`로 오간다. 만든 파일의 해시를 inbox 모드 폴더에 남겨, 사용자가 고친 파일은 다시 쓰지 않는다.
const UI_SUFFIX = "-ui";
const TERM_AREA_ID = "inbox-term"; // the hidden terminal area of the UI-mode layout (main.js and inbox.cjs use the same id)
const UI_MARK = ["inbox", ".ui-layout-hash" ];
const hashOf = (text) => require("node:crypto").createHash("sha1").update(text).digest("hex");
const uiMarkFile = (home) => path.join(modDir(home, UI_MARK[0]), UI_MARK[1]);
const readMark = (home) => { try { return fs.readFileSync(uiMarkFile(home), "utf8").trim(); } catch { return ""; } };
const uiText = (layout) => JSON.stringify(layout, null, 2) + "\n";
const uiLayoutFile = (baseFile) => path.join(path.dirname(baseFile), path.basename(baseFile, ".json") + UI_SUFFIX + ".json");

// 기본 레이아웃 객체에서 대화 레이아웃 객체를 만든다. main 칸이 없으면 null.
function deriveUiLayout(base) {
  const ui = JSON.parse(JSON.stringify(base));
  let main = null;
  walk(ui, (n) => { if (!main && n.type === "block" && n.content?.tab === "active") main = n; });
  if (!main) walk(ui, (n) => { if (!main && n.type === "block" && n.id === "main") main = n; });
  if (!main) return null;
  main.content = { mod: "inbox", props: { mode: "main" } };
  // 대화 모드에서는 가운데 칸이 대화이므로, 오른쪽 패널의 예전 대화 블록(inbox-board: mode 없는 inbox)은 빼서 대화가 두 번 보이지 않게 한다.
  const body = panelBody(ui);
  if (body) {
    body.children = body.children.filter((k) => !(k?.content?.mod === "inbox" && !k.content.props?.mode));
    fixActive(body);
  }
  // #212: under the desk, a hidden terminal area ("터미널 보기" shows it with the room's PO terminal): a small bar (닫기) over an agent block. The wrapper takes over the desk's size.
  let parent = null;
  walk(ui, (n) => { if (!parent && Array.isArray(n.children) && n.children.includes(main)) parent = n; });
  if (parent) {
    const at = parent.children.indexOf(main);
    const wrap = { id: "main-col", type: "column", children: [
      main,
      { id: TERM_AREA_ID, type: "column", hidden: true, size: { weight: 1 }, children: [
        { id: "inbox-term-bar", type: "block", content: { mod: "inbox", props: { mode: "termbar" } }, size: { px: 30 } },
        { id: "inbox-term-agent", type: "block", content: { agent: "focused" } },
      ] },
    ] };
    if (main.size) { wrap.size = main.size; delete main.size; }
    parent.children[at] = wrap;
  }
  // #240: the chat view has its own spaces and agents, so Herdr's left sidebar stays hidden here. The terminal-mode layout keeps it.
  // The tab bar (tabs-mine) then pads for the macOS window buttons and carries the sidebar's search, Herdr settings and add-machine entries.
  walk(ui, (n) => { if (n.id === "sidebar") n.hidden = true; });
  delete ui.cloned_from;
  return ui;
}

function applyUiLayout(home, baseFile, baseLayout) {
  if (!available(home, "inbox")) return "skipped";
  const file = uiLayoutFile(baseFile);
  const ui = deriveUiLayout(baseLayout);
  if (!ui) { log("대화 레이아웃: main(터미널) 칸을 찾지 못해 만들지 않았습니다."); return "skipped"; }
  const text = uiText(ui);
  let current = null;
  try { current = fs.readFileSync(file, "utf8"); } catch {}
  if (current === text) { fs.writeFileSync(uiMarkFile(home), hashOf(text) + "\n"); return "same"; }
  if (current !== null && hashOf(current) !== readMark(home)) {
    log(`${file} 은(는) 이 설치기가 만들었거나 그대로 둔 파일이 아니라 건드리지 않습니다.`);
    return "foreign";
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeLayout(file, ui);
  fs.writeFileSync(uiMarkFile(home), hashOf(text) + "\n");
  log(`대화 레이아웃을 ${current === null ? "만들었습니다" : "다시 만들었습니다"}: ${file} (탭 줄의 "전체 화면" 버튼으로 전환)`);
  return current === null ? "created" : "updated";
}

// inbox를 지울 때: 우리가 만든 그대로인 대화 레이아웃만 지운다.
function removeUiLayout(home, baseFile) {
  const file = uiLayoutFile(baseFile);
  let current;
  try { current = fs.readFileSync(file, "utf8"); } catch { return false; }
  if (hashOf(current) !== readMark(home)) return false;
  fs.rmSync(file, { force: true });
  log(`대화 레이아웃을 지웠습니다: ${file}`);
  log("대화 화면을 보고 있었다면 Herdr에서 '터미널 모드'로 먼저 돌아오세요(보던 -ui 레이아웃이 없어집니다).");
  return true;
}

function applyLayout(home, created) {
  const found = findLayout(home, created);
  if (!found) { log("레이아웃이 아직 없어 레이아웃 단계는 건너뜁니다."); return { changed: [] }; }
  if (found.foreign) {
    log(`${found.foreign} 은(는) 이 설치기의 모드를 쓰지 않는 다른 레이아웃이라 건드리지 않습니다.`);
    return { changed: [], foreign: found.foreign };
  }
  const file = found.file;
  let layout;
  try { layout = readLayout(file); } catch (e) {
    log(`레이아웃을 읽지 못했습니다: ${file} (${e.message})`);
    return { changed: [] };
  }
  migrateMarks(home);
  rememberLayout(home, file);
  const before = JSON.stringify(layout);
  const changed = [];
  for (const step of STEPS) {
    if (!step.needs.every((m) => available(home, m))) continue;
    const mark = path.join(modDir(home, step.mark[0]), step.mark[1]);
    // 방금 복제한 레이아웃이면 예전 기록은 무시한다. 기록이 있으면 사용자가 되돌린 것으로 보고 건드리지 않는다.
    if (!created && fs.existsSync(mark)) continue;
    // 이미 들어 있으면 기록만 남긴다.
    let applied = false;
    if (!step.done(layout)) {
      const err = step.apply(layout);
      if (err) { log(`${step.name}: ${err} 이 단계는 건너뜁니다.`); continue; }
      applied = true;
    }
    changed.push({ step, applied });
  }
  // 내용이 실제로 바뀐 경우에만 파일을 다시 쓴다.
  if (JSON.stringify(layout) !== before) {
    writeLayout(file, layout);
    log(`레이아웃을 고쳤습니다: ${file}. 앱에 바로 보이지 않으면 ctrl-shift-l로 다른 레이아웃에 갔다가 돌아오세요.`);
  } else {
    log(`레이아웃은 바꿀 것이 없습니다: ${file}`);
  }
  for (const { step, applied } of changed) {
    fs.writeFileSync(path.join(modDir(home, step.mark[0]), step.mark[1]), "");
    step.after?.(home);
    if (applied) log(`레이아웃 반영: ${step.name}`);
  }
  const ui = applyUiLayout(home, file, layout);
  return { changed: changed.filter((c) => c.applied).map((c) => c.step.mark[1]), file, ui };
}

function pendingLayout(home) {
  const found = findLayout(home, false);
  return found ? "" : LAYOUT_NAME;
}

// 3) 제거. 남는 모드가 지우려는 모드를 쓰면 아무것도 지우지 않는다(blocked). 쓰는 모드까지 함께 주면(여러 개) 막지 않는다.
// opts.ref(원격 실행의 브랜치)가 있으면 막히지 않은 경우 출처 기록을 그 브랜치로 맞춘다(설정 창이 지워진 브랜치 대신 main으로 돌렸을 때 다음부터 main을 쓴다).
function removeMods(home, names, opts = {}) {
  const result = { removed: [], kept: [], missing: [], blocked: [] };
  const going = new Set(names);
  result.blocked = installedMods(home).filter((m) => !going.has(m) && withDeps([m]).mods.some((d) => going.has(d)));
  if (result.blocked.length) {
    for (const m of result.blocked) {
      const uses = withDeps([m]).mods.filter((d) => going.has(d));
      log(`${m} 이(가) ${uses.join(", ")} 을(를) 씁니다.`);
    }
    log(`아무것도 지우지 않았습니다. 함께 지우려면 이 이름으로 다시 실행하세요: ${ALL.filter((m) => going.has(m) || result.blocked.includes(m)).join(",")}`);
    return result;
  }
  if (opts.ref && !going.has("settings")) writeSource(home, opts.ref);
  const targets = [];
  for (const mod of ALL.filter((m) => going.has(m))) {
    const dir = modDir(home, mod);
    if (!fs.existsSync(dir)) { log(`${mod} 은(는) 설치돼 있지 않습니다.`); result.missing.push(mod); continue; }
    if (!ours(dir)) {
      log(`${dir} 은(는) 이 설치기가 만든 폴더가 아니라 지우지 않습니다.`);
      result.kept.push(mod);
      continue;
    }
    targets.push(mod);
  }
  if (!targets.length) return result;
  revertLayout(home, targets);
  for (const mod of targets) {
    fs.rmSync(modDir(home, mod), { recursive: true, force: true });
    log(`모드 제거: ${modDir(home, mod)}`);
    result.removed.push(mod);
  }
  log("모드 폴더 밖의 기록(예약 기록, PR 칸 기록, 캐시)은 지우지 않았습니다.");
  return result;
}

// 지울 모드가 바꾼 블록만 기본 블록으로 되돌린다. 사용자가 이미 바꾼 블록은 mod 이름이 달라 건드리지 않는다.
function revertLayout(home, mods) {
  const found = findLayout(home, false);
  if (!found || found.foreign) return;
  rememberLayout(home, found.file);
  let layout;
  try { layout = readLayout(found.file); } catch (e) {
    log(`레이아웃을 읽지 못해 되돌리지 않았습니다: ${found.file} (${e.message})`);
    return;
  }
  if (mods.includes("inbox")) removeUiLayout(home, found.file);
  const names = [];
  for (const step of STEPS) {
    if (mods.includes(step.mark[0]) && step.undo(layout)) names.push(step.name);
  }
  if (names.length) {
    writeLayout(found.file, layout);
    log(`레이아웃을 되돌렸습니다: ${names.join(", ")} (${found.file})`);
  }
  // inbox가 남으면 대화 레이아웃(-ui)도 되돌린 기본 레이아웃으로 다시 만든다. 지운 모드의 블록이 남으면 Herdr가 대화 모드를 잃는다.
  // 이미 같으면 그대로("same"), 사용자가 고친 파일은 해시가 달라 건드리지 않는다. 없는 파일을 새로 만들지는 않는다.
  if (!mods.includes("inbox") && fs.existsSync(uiLayoutFile(found.file))) applyUiLayout(home, found.file, layout);
}

// 4) 목록
function modStatus(home, mod) {
  const dir = modDir(home, mod);
  if (!fs.existsSync(dir)) return "설치 안 됨";
  return ours(dir) ? "설치됨" : "표시 없는 같은 이름 폴더";
}
function listMods(home) {
  log(`Herdr 설정 폴더: ${home}`);
  for (const mod of ALL) {
    const kind = CORE.includes(mod) ? "기본" : "추가";
    const deps = MODS[mod].deps.length ? ` (함께 설치: ${MODS[mod].deps.join(", ")})` : "";
    log(`  ${mod} [${kind}, ${modStatus(home, mod)}] ${MODS[mod].desc}${deps}`);
  }
  return ALL.map((mod) => ({ mod, status: modStatus(home, mod) }));
}

// ---- PO hook: one entry in Claude Code's settings.json (Stop, UserPromptSubmit, SubagentStart and SubagentStop) that runs inbox/po-hook.cjs.
// Our entry is told apart from every other hook by its exact command shape: node "<home>/mods/inbox/po-hook.cjs" (what hookCommand writes).
// SubagentStart / SubagentStop (#160) feed the subagent rows of agent-groups; po-hook branches on the event name, so it is the same one command.
// Codex CLI and Antigravity CLI (agent-kinds.cjs KINDS: hookFile, hookFormat, hookEvents) get the same entry in their own file, running inbox/agent-hook.cjs --agent <id>.
// Antigravity's hooks.json has no "hooks" wrapper: our entry is the top-level hook name AG_HOOK_NAME (mergeHookAntigravity).
const HOOK_EVENTS = ["Stop", "UserPromptSubmit", "SubagentStart", "SubagentStop"];
const HOOK_SCRIPT = "po-hook.cjs";
const AGENT_HOOK_SCRIPT = "agent-hook.cjs";
const HOOK_TIMEOUT_S = 5;
const isOurHook = (h) => h && typeof h.command === "string" && /^node "[^"\n\r]*[\\/]mods[\\/]inbox[\\/](?:po-hook\.cjs"|agent-hook\.cjs" --agent [a-z]+)$/.test(h.command);
const settingsPath = (env = process.env) => path.join(env.CLAUDE_CONFIG_DIR || path.join(require("node:os").homedir(), ".claude"), "settings.json");
const hookScript = (home, agent = "claude") => path.join(modDir(home, "inbox"), agent === "claude" ? HOOK_SCRIPT : AGENT_HOOK_SCRIPT);
// The command that runs the script with node (no sh needed: it runs the same on macOS, Linux and Windows).
function hookCommand(script, agent = "claude") {
  if (/["\n\r]/.test(script)) throw new Error(`훅 스크립트 경로에 쓸 수 없는 글자가 있습니다: ${script}`);
  return agent === "claude" ? `node "${script}"` : `node "${script}" --agent ${AK.kindOf(agent).id}`;
}
// Which events and timeout an agent's hook file gets: {events, timeout, format}.
function hookSpec(agent = "claude") {
  if (agent === "claude") return { events: HOOK_EVENTS, timeout: HOOK_TIMEOUT_S };
  const k = AK.kindOf(agent);
  return { events: Object.keys(k.hookEvents), timeout: k.hookTimeoutUnit === "ms" ? HOOK_TIMEOUT_S * 1000 : HOOK_TIMEOUT_S, format: k.hookFormat };
}
const hookFileOf = (agent, env = process.env) => (agent === "claude" ? settingsPath(env) : AK.kindOf(agent).hookFile(env));
// The folder whose presence says the CLI is installed: its own detectDir (Antigravity: ~/.gemini/antigravity-cli), else the hook file's folder.
const agentDirOf = (agent, env = process.env) => { const k = AK.kindOf(agent); return k.detectDir ? k.detectDir(env) : path.dirname(hookFileOf(agent, env)); };
// The agents one `hook` run touches: the one --agent names; with --settings only Claude; a removal all of them;
// otherwise Claude plus each other CLI whose config folder exists (~/.codex or CODEX_HOME, ~/.gemini/antigravity-cli).
function hookAgents(args, env = process.env, exists = fs.existsSync) {
  if (args.agent) return [args.agent];
  if (args.settings) return ["claude"];
  if (args.remove) return [...AK.IDS];
  return AK.IDS.filter((id) => id === "claude" || exists(agentDirOf(id, env)));
}
// The settings object with our entry added to (or taken out of, `remove`) every event: {settings, changed}. Pure: the input is not changed.
// Everything else (other hooks, other groups, other keys) is kept as it is. An entry of ours that already has `command` is left alone; one
// with another command (the install moved) gets the new command. Throws a Korean message when `hooks` or an event has an unexpected shape:
// nothing is guessed, so nothing is written over it.
function mergeHook(settings, command, remove = false, { events = HOOK_EVENTS, timeout = HOOK_TIMEOUT_S, format } = {}) {
  if (format === "antigravity") return mergeHookAntigravity(settings, command, remove, { events, timeout });
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("설정 파일의 최상위가 객체가 아닙니다.");
  const out = JSON.parse(JSON.stringify(settings));
  let changed = false;
  if (out.hooks === undefined) { if (remove) return { settings: out, changed: false }; out.hooks = {}; }
  if (!out.hooks || typeof out.hooks !== "object" || Array.isArray(out.hooks)) throw new Error("설정 파일의 hooks가 객체가 아닙니다.");
  for (const ev of events) {
    if (out.hooks[ev] === undefined) {
      if (remove) continue;
      out.hooks[ev] = [{ hooks: [{ type: "command", command, timeout }] }];
      changed = true;
      continue;
    }
    const groups = out.hooks[ev];
    if (!Array.isArray(groups)) throw new Error(`설정 파일의 hooks.${ev}가 배열이 아닙니다.`);
    for (const g of groups) if (!g || typeof g !== "object" || (g.hooks !== undefined && !Array.isArray(g.hooks))) throw new Error(`설정 파일의 hooks.${ev} 항목 모양을 알 수 없습니다.`);
    if (remove) {
      for (const g of groups) {
        const keep = (g.hooks ?? []).filter((h) => !isOurHook(h));
        if (keep.length !== (g.hooks ?? []).length) { g.hooks = keep; changed = true; }
      }
      const left = groups.filter((g) => !((g.hooks ?? []).length === 0 && Array.isArray(g.hooks)));
      if (left.length !== groups.length) { out.hooks[ev] = left; changed = true; }
      if (!out.hooks[ev].length) delete out.hooks[ev];
      continue;
    }
    const mine = groups.flatMap((g) => (g.hooks ?? []).filter(isOurHook));
    if (!mine.length) { groups.push({ hooks: [{ type: "command", command, timeout }] }); changed = true; continue; }
    for (const h of mine) if (h.command !== command) { h.command = command; changed = true; }
  }
  if (remove && !Object.keys(out.hooks).length) delete out.hooks;
  return { settings: out, changed };
}
// Antigravity's hooks.json: {"<hook name>": {enabled?, "<Event>": [{type, command, timeout}]}}. Ours is the one name AG_HOOK_NAME; other names are
// never touched. Our name with a value of another shape is an error (nothing guessed). Same {settings, changed} answer as mergeHook.
const AG_HOOK_NAME = "herdr-inbox";
function mergeHookAntigravity(settings, command, remove, { events, timeout }) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("훅 파일의 최상위가 객체가 아닙니다.");
  const out = JSON.parse(JSON.stringify(settings));
  const cur = out[AG_HOOK_NAME];
  if (cur !== undefined && (!cur || typeof cur !== "object" || Array.isArray(cur))) throw new Error(`훅 파일의 ${AG_HOOK_NAME} 항목 모양을 알 수 없습니다.`);
  if (remove) {
    if (cur === undefined) return { settings: out, changed: false };
    delete out[AG_HOOK_NAME];
    return { settings: out, changed: true };
  }
  const want = Object.fromEntries(events.map((ev) => [ev, [{ type: "command", command, timeout }]]));
  if (cur && JSON.stringify(cur) === JSON.stringify(want)) return { settings: out, changed: false };
  out[AG_HOOK_NAME] = want;
  return { settings: out, changed: true };
}
const indentOf = (text) => { const m = /\n([ \t]+)\S/.exec(text); return m ? m[1] : "  "; };
// Install or remove the hook entry in the settings file `file`. Returns {status, file, backup?}:
//   status "installed" | "updated"-free: "installed" (added or fixed), "present" (already there, nothing written), "removed", "absent" (nothing to remove),
//   "skipped" (the script is not installed), "invalid" (the file is not usable JSON: nothing written; `error` says why).
// The file is backed up (<file>.bak-herdr-<time>) before it is changed and replaced atomically (a temp file in the same folder, then rename);
// a symlinked settings file is written through the link. A missing file is created on install (Codex / Antigravity: only when the CLI's folder exists).
function hookSettings(home, file, remove = false, now = Date.now(), agent = "claude") {
  const script = hookScript(home, agent);
  if (!remove && !fs.existsSync(script)) return { status: "skipped", file, error: `${script} 이(가) 없습니다. inbox 모드를 먼저 설치하세요.` };
  let real = file;
  try { real = fs.realpathSync(file); } catch {}
  let text = null;
  try { text = fs.readFileSync(real, "utf8"); } catch (e) { if (e.code !== "ENOENT") return { status: "invalid", file, error: `설정 파일을 읽지 못했습니다: ${e.message}` }; }
  let cur = {};
  if (text !== null) {
    try { cur = JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) { return { status: "invalid", file, error: `설정 파일이 올바른 JSON이 아니라 건드리지 않았습니다: ${e.message}` }; }
  } else if (remove) return { status: "absent", file };
  else if (agent !== "claude" && !fs.existsSync(AK.kindOf(agent).detectDir ? agentDirOf(agent) : path.dirname(real))) return { status: "skipped", file, error: `${AK.kindOf(agent).detectDir ? agentDirOf(agent) : path.dirname(real)} 폴더가 없습니다(${AK.kindOf(agent).label} CLI가 설치되지 않은 것 같습니다).` };
  let merged;
  try { merged = mergeHook(cur, hookCommand(script, agent), remove, hookSpec(agent)); } catch (e) { return { status: "invalid", file, error: `${e.message} 건드리지 않았습니다.` }; }
  if (!merged.changed) return { status: remove ? "absent" : "present", file };
  const body = JSON.stringify(merged.settings, null, text === null ? 2 : indentOf(text)) + (text === null || text.endsWith("\n") ? "\n" : "");
  fs.mkdirSync(path.dirname(real), { recursive: true });
  let backup;
  if (text !== null) {
    backup = `${real}.bak-herdr-${new Date(now).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}`;
    fs.copyFileSync(real, backup);
  }
  const tmp = `${real}.tmp-herdr-${process.pid}`;
  let mode = 0o600;
  try { mode = fs.statSync(real).mode & 0o777; } catch {}
  fs.writeFileSync(tmp, body, { mode });
  fs.renameSync(tmp, real);
  return { status: remove ? "removed" : "installed", file, ...(backup ? { backup } : {}) };
}

// The Gemini CLI hook an earlier build of this branch could have put in ~/.gemini/settings.json (GEMINI_CLI_HOME): `--remove` takes it out too,
// so Gemini never calls a script that is gone. Only our exact command shape is removed (mergeHook); nothing else in the file changes.
const LEGACY_GEMINI = { events: ["BeforeAgent", "AfterAgent"], timeout: HOOK_TIMEOUT_S * 1000 };
function removeLegacyGeminiHook(env = process.env, now = Date.now()) {
  const file = path.join(env.GEMINI_CLI_HOME || path.join(env.HOME || require("node:os").homedir(), ".gemini"), "settings.json");
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return { status: "absent", file }; }
  let merged;
  try { merged = mergeHook(JSON.parse(text.replace(/^\uFEFF/, "")), "", true, LEGACY_GEMINI); } catch { return { status: "invalid", file }; }
  if (!merged.changed) return { status: "absent", file };
  const backup = `${file}.bak-herdr-${new Date(now).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}`;
  fs.copyFileSync(file, backup);
  const tmp = `${file}.tmp-herdr-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(merged.settings, null, indentOf(text)) + (text.endsWith("\n") ? "\n" : ""), { mode: fs.statSync(file).mode & 0o777 });
  fs.renameSync(tmp, file);
  return { status: "removed", file, backup };
}

// ---- statusLine: one `statusLine` entry in Claude Code's settings.json that runs usage-status/usage-writer.cjs (writes $CLAUDE_CONFIG_DIR/usage-limits.json, ~/.claude/usage-limits.json when unset).
// Opt-in only. Our entry is told apart by its command shape: node "<home>/mods/usage-status/usage-writer.cjs" [--chain "<settings dir>/usage-writer-chain.json"].
// An existing status line of the user is never replaced silently: without --wrap it is left alone and the user gets instructions; with --wrap
// the old object is kept in the chain file and the writer runs its command after recording, so the user's status line keeps working.
const WRITER_SCRIPT = "usage-writer.cjs";
const CHAIN_FILE = "usage-writer-chain.json";
const isOurStatusLine = (sl) => sl && typeof sl === "object" && typeof sl.command === "string" && /^node "[^"\n\r]*[\\/]mods[\\/]usage-status[\\/]usage-writer\.cjs"(?: --chain "[^"\n\r]*")?$/.test(sl.command);
const writerScript = (home) => path.join(modDir(home, "usage-status"), WRITER_SCRIPT);
function writerCommand(script, chain) {
  for (const p of [script, chain || ""]) if (/["\n\r]/.test(p)) throw new Error(`경로에 쓸 수 없는 글자가 있습니다: ${p}`);
  const fwd = (p) => p.replace(/\\/g, "/"); // forward slashes run the same in sh, cmd and PowerShell, and node accepts them on Windows
  return `node "${fwd(script)}"${chain ? ` --chain "${fwd(chain)}"` : ""}`;
}
// Read the settings file: {real, text, settings} (text null when the file does not exist) or {error}. Never throws.
function readSettings(file) {
  let real = file;
  try { real = fs.realpathSync(file); } catch {}
  let text = null;
  try { text = fs.readFileSync(real, "utf8"); } catch (e) { if (e.code !== "ENOENT") return { error: `설정 파일을 읽지 못했습니다: ${e.message}` }; }
  let settings = {};
  if (text !== null) {
    try { settings = JSON.parse(text.replace(/^﻿/, "")); } catch (e) { return { error: `설정 파일이 올바른 JSON이 아니라 건드리지 않았습니다: ${e.message}` }; }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) return { error: "설정 파일의 최상위가 객체가 아니라 건드리지 않았습니다." };
  }
  return { real, text, settings };
}
// Back the file up (<file>.bak-herdr-<time>) and replace it atomically. Returns the backup path or undefined.
function writeSettings({ real, text }, settings, now) {
  const body = JSON.stringify(settings, null, text === null ? 2 : indentOf(text)) + (text === null || text.endsWith("\n") ? "\n" : "");
  fs.mkdirSync(path.dirname(real), { recursive: true });
  let backup;
  if (text !== null) {
    backup = `${real}.bak-herdr-${new Date(now).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}`;
    fs.copyFileSync(real, backup);
  }
  const tmp = `${real}.tmp-herdr-${process.pid}`;
  let mode = 0o600;
  try { mode = fs.statSync(real).mode & 0o777; } catch {}
  fs.writeFileSync(tmp, body, { mode });
  fs.renameSync(tmp, real);
  return backup;
}
// Register or (remove) unregister the usage writer in the settings file `file`. Returns {status, file, backup?, chain?, error?, instructions?}:
//   "installed" (we added it, or fixed our command), "wrapped" (--wrap: the old status line is kept in `chain` and still runs), "present" (already ours),
//   "foreign" (another status line exists and was not changed; `instructions` says how), "skipped" (writer script not installed),
//   "invalid" (file unusable: nothing written), "removed" (ours taken out; the wrapped status line is restored when there was one), "absent" (nothing to remove).
function statusLineSettings(home, file, opts = {}, now = Date.now()) {
  const { wrap = false, remove = false } = opts;
  const script = writerScript(home);
  if (!remove && !fs.existsSync(script)) return { status: "skipped", file, error: `${script} 이(가) 없습니다. usage-status 모드를 먼저 설치하세요.` };
  const read = readSettings(file);
  if (read.error) return { status: "invalid", file, error: read.error };
  const cur = JSON.parse(JSON.stringify(read.settings));
  const sl = cur.statusLine;
  const chain = path.join(path.dirname(read.real), CHAIN_FILE);
  if (remove) {
    if (!isOurStatusLine(sl)) return { status: "absent", file };
    // Only a wrapped entry (--chain) restores the kept status line; a plain entry ignores a leftover chain file from an older wrap.
    const wasWrapped = / --chain "/.test(sl.command);
    let restored = null;
    if (wasWrapped) try { restored = JSON.parse(fs.readFileSync(chain, "utf8"))?.original; } catch {}
    if (restored && typeof restored === "object" && !Array.isArray(restored) && !isOurStatusLine(restored)) cur.statusLine = restored;
    else delete cur.statusLine;
    const backup = writeSettings(read, cur, now);
    try { fs.rmSync(chain, { force: true }); } catch {}
    return { status: "removed", file, restored: cur.statusLine !== undefined, wasWrapped, ...(backup ? { backup } : {}) };
  }
  if (isOurStatusLine(sl)) {
    const want = writerCommand(script, / --chain "/.test(sl.command) ? chain : null);
    if (sl.command === want) return { status: "present", file };
    cur.statusLine = { ...sl, command: want };
    const backup = writeSettings(read, cur, now);
    return { status: "installed", file, ...(backup ? { backup } : {}) };
  }
  if (sl === undefined || sl === null) {
    delete cur.statusLine;
    cur.statusLine = { type: "command", command: writerCommand(script, null) };
    const backup = writeSettings(read, cur, now);
    try { fs.rmSync(chain, { force: true }); } catch {} // a leftover from an older wrap must not come back on a later remove
    return { status: "installed", file, ...(backup ? { backup } : {}) };
  }
  const wrappable = typeof sl === "object" && !Array.isArray(sl) && sl.type === "command" && typeof sl.command === "string" && sl.command.trim();
  if (!wrap || !wrappable) {
    const why = wrappable ? "" : " (command 형식이 아니라 자동으로 감쌀 수 없습니다)";
    return { status: "foreign", file, instructions: [
      `이미 다른 상태 줄이 설정돼 있어 바꾸지 않았습니다${why}: ${typeof sl === "object" && sl.command ? sl.command : JSON.stringify(sl)}`,
      ...(wrappable ? [`- 있던 상태 줄을 그대로 쓰면서 사용률도 기록하려면 --wrap을 붙여 다시 실행하세요(설치기: --statusline-wrap, Windows: -StatusLineWrap).`] : []),
      `- 직접 하려면 상태 줄 스크립트가 받은 JSON(표준 입력)을 이 명령에도 넘기세요: ${writerCommand(script, null)}`,
    ] };
  }
  fs.mkdirSync(path.dirname(chain), { recursive: true });
  fs.writeFileSync(chain, JSON.stringify({ original: sl }, null, 2) + "\n");
  cur.statusLine = { ...sl, command: writerCommand(script, chain) };
  const backup = writeSettings(read, cur, now);
  return { status: "wrapped", file, chain, ...(backup ? { backup } : {}) };
}

// 혼자 모드 기록 표시(inbox 폴더의 solo.on)를 켜거나 끈다. 방 목록의 "혼자 모드 켜기" 버튼과 같은 표시다. 켜진 상태를 돌려준다.
function soloSetting(on, dir) {
  const I = require("./mods/inbox/inbox.cjs");
  return I.setSolo(dir || I.inboxDir(), on);
}

module.exports = {
  CORE, EXTRAS, ALL, MODS, MARK, LEGACY_MARK, LAYOUT_NAME, SOURCE_FILE,
  parseArgs, installMods, syncClaudeAccounts, syncAgentAccounts, applyLayout, addStatusSide, dropStatusSide, deriveUiLayout, pendingLayout, removeMods, listMods,
  HOOK_EVENTS, HOOK_SCRIPT, AGENT_HOOK_SCRIPT, isOurHook, settingsPath, hookScript, hookCommand, hookSpec, hookFileOf, agentDirOf, hookAgents, mergeHook, mergeHookAntigravity, AG_HOOK_NAME, hookSettings, removeLegacyGeminiHook, soloSetting,
  isOurStatusLine, writerScript, writerCommand, statusLineSettings, CHAIN_FILE,
};

function runStatusLine(args) {
  const r = statusLineSettings(args.home, args.settings || settingsPath(), { wrap: args.wrap, remove: args.remove });
  const say = {
    installed: `상태 줄 기록기를 넣었습니다: ${r.file}${r.backup ? ` (백업: ${r.backup})` : ""}. 이미 켜진 Claude Code 세션은 다시 시작해야 적용됩니다.`,
    wrapped: `있던 상태 줄을 감싸 기록기를 넣었습니다: ${r.file}${r.backup ? ` (백업: ${r.backup})` : ""}. 원래 명령은 ${r.chain}에 있고 그대로 실행됩니다. 이미 켜진 세션은 다시 시작해야 적용됩니다.`,
    present: `상태 줄 기록기가 이미 들어 있습니다: ${r.file}`,
    removed: `상태 줄 기록기를 뺐습니다: ${r.file}${r.backup ? ` (백업: ${r.backup})` : ""}${r.wasWrapped ? (r.restored ? " 감싸 둔 원래 상태 줄을 되돌렸습니다." : " 감싸 둔 원래 상태 줄을 찾지 못해 상태 줄 설정을 지웠습니다.") : ""}`,
    absent: `뺄 상태 줄 기록기가 없습니다: ${r.file}`,
    skipped: `상태 줄 기록기는 넣지 않았습니다. ${r.error}`,
    invalid: `상태 줄 기록기를 넣지 못했습니다. ${r.error}`,
  };
  if (r.status === "foreign") r.instructions.forEach(log); else log(say[r.status]);
  return r;
}

if (require.main === module) {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (e) {
    log(e.message);
    process.exit(2);
  }
  if (args.cmd === "mods") {
    const r = installMods(args.home, args);
    syncClaudeAccounts(r.installed);
    syncAgentAccounts(r.installed);
    if (args.statusline) runStatusLine(args);
    else if (r.installed.includes("usage-status")) {
      const cur = readSettings(args.settings || settingsPath());
      if (!cur.error && !isOurStatusLine(cur.settings.statusLine)) log("usage-status는 ~/.claude/usage-limits.json을 읽기만 합니다. 이 파일을 쓰는 다른 도구가 없다면 기록기를 켜세요: --statusline (Windows: -StatusLine). 설정 파일은 이 옵션을 줄 때만 바꿉니다.");
    }
  }
  else if (args.cmd === "remove") { if (removeMods(args.home, args.mods, { ref: args.ref }).blocked.length) process.exit(2); }
  else if (args.cmd === "list") listMods(args.home);
  else if (args.cmd === "pending-layout") { const name = pendingLayout(args.home); if (name) log(name); }
  else if (args.cmd === "layout") applyLayout(args.home, args.created);
  else if (args.cmd === "hook") {
    if (args.remove && args.solo) { // `--remove --solo` only turns the solo recording off; the PO hook stays
      try { soloSetting(false); log("혼자 모드 기록을 껐습니다(워커 보고 훅은 그대로 둡니다)."); } catch (e) { log(`혼자 모드 기록 표시를 바꾸지 못했습니다: ${e.message}`); process.exit(1); }
      return;
    }
    let bad = false, codexHook = false;
    for (const agent of hookAgents(args)) {
      const r = hookSettings(args.home, args.settings || hookFileOf(agent), args.remove, Date.now(), agent);
      const who = agent === "claude" ? "" : `${AK.kindOf(agent).label} `;
      const say = { installed: `${who}워커 보고 훅을 넣었습니다: ${r.file}${r.backup ? ` (백업: ${r.backup})` : ""}. 이미 켜진 코디네이터 세션은 다시 시작해야 적용됩니다.`, present: `${who}워커 보고 훅이 이미 들어 있습니다: ${r.file}`, removed: `${who}워커 보고 훅을 뺐습니다: ${r.file}${r.backup ? ` (백업: ${r.backup})` : ""}`, absent: `뺄 ${who}워커 보고 훅이 없습니다: ${r.file}`, skipped: `${who}워커 보고 훅은 넣지 않았습니다. ${r.error}`, invalid: `${who}워커 보고 훅을 넣지 못했습니다. ${r.error}` };
      if (!args.agent && agent !== "claude" && r.status === "absent") continue; // a CLI that never had our hook is not news
      log(say[r.status]);
      if (agent === "codex" && (r.status === "installed" || r.status === "present")) { codexHook = true; log("Codex는 새 훅을 한 번 믿어 줘야 돌립니다: Codex에서 /hooks를 열고 이 훅을 신뢰로 표시하세요."); }
      // Without --agent a broken Codex/Antigravity file is only a warning: install.sh reads exit 1 as "the Claude hook failed".
      if (r.status === "invalid" && (agent === "claude" || args.agent)) bad = true;
    }
    if (args.remove && !args.agent && !args.settings) {
      try { const g = removeLegacyGeminiHook(); if (g.status === "removed") log(`예전 Gemini 워커 보고 훅을 뺐습니다: ${g.file} (백업: ${g.backup})`); } catch (e) { log(`예전 Gemini 훅을 빼지 못했습니다: ${e.message}`); }
    }
    // On a first install `mods` ran before hooks.json existed, so the Codex account folders get their hooks.json link only now.
    if (codexHook && !args.settings) syncAgentAccounts(["inbox"]);
    if (args.solo) {
      try { log(soloSetting(true) ? "혼자 모드 기록을 켰습니다(모든 Claude 터미널의 프롬프트가 이 컴퓨터에 저장됩니다)." : "혼자 모드 기록을 켜지 못했습니다."); } catch (e) { log(`혼자 모드 기록 표시를 바꾸지 못했습니다: ${e.message}`); process.exit(1); }
    }
    if (bad) process.exit(1);
  }
  else if (args.cmd === "statusline") { if (runStatusLine(args).status === "invalid") process.exit(1); }
  else { log(`알 수 없는 명령: ${args.cmd}`); process.exit(2); }
}
