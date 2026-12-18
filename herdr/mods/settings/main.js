// 설정 창: 탭 줄의 `설정` 버튼이 연다. 창은 하나(key "settings")이고 다시 누르면 그 창으로 간다.
// 창은 블록 셋으로 이뤄진다(제목 줄 · 왼쪽 칸 목록 · 오른쪽 내용). 이 모드가 제목 줄·칸 목록·`모드` 칸을 그리고,
// `계정` 칸은 계정 패널(gh-accounts)을 고치지 않고 그대로 블록으로 넣는다. 그래서 계정 패널의 기능은 그대로다.
// `대화 글자 크기` 칸(#103·#126)은 대화(inbox)의 글자 크기를 Herdr 글자 크기에 맞출지(기본) 10~24px로 따로 정할지 고른다.
// 고른 값은 herdr 공유 값(settings.uiFontSize, Herdr가 저장한다)에 올려 inbox가 다시 시작하지 않아도 따른다. Claude 계정(#123)은 `계정` 칸(gh-accounts)에 들어 있다.
// `규칙` 칸(#126)은 리더·중재자 규칙 / 규칙 없음 중 하나를 고르고 이름 규칙 몇 가지를 고친다. 쓰기는 모두 같은 폴더의 rules.cjs(node)가 하고
// (프로필 파일을 inbox의 loadProfile로 검사한 뒤 백업하고 한 번에 바꾼다), 이 창은 herdr `exec`로 부르기만 한다.
// `에이전트 CLI` 칸은 코디네이터·스레드(워커)·리뷰어가 쓸 CLI(Claude·Codex·Antigravity)와 모델·노력·권한을 고른다. 읽기·쓰기는 agent-cli.cjs(node)가 하고 이 창은 exec로 부르기만 한다.
// `리소스 모니터` 칸(#214)은 상태 줄 resource-monitor의 갱신 간격(5·10·30·60초, 기본 10초)을 공유 값(settings.resourceRefreshSec)에 올린다.
// 설치·제거는 `모드` 칸에서 한다. `갱신` 칸은 같은 폴더의 update.cjs를 떼어 놓고(detached) 돌려 규칙·모드·폰 앱·코디네이터를 한 번에 최신으로 맞춘다.
// `모드` 칸은 설치기(install.sh, Windows는 install.ps1)를 herdr `exec`로 돌려 설치·제거한다(기본 모드는 제거하지 않는다).
// 원격 설치기는 임시 파일로 받아 돌리고, 기록된 브랜치를 못 받으면 main에서 돌린다(#238). HEAD는 저장소 기본 브랜치다(#372). 다른 모드가 쓰는 모드는 쓰는 모드까지 함께 지운다.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Popover } from "gpui-base";
import { theme, props, openOverlay, closeOverlay, setShared, appHome, readTextFile, exec, window, shared, settings } from "herdr";

// settings-window:begin
// 설정 창의 모양. tabs-mine/main.js와 settings/main.js에 이 블록을 그대로 복사해 둔다(모드끼리 파일을 불러올 수 없다. 테스트가 둘이 같은지 본다).
// 칸을 바꾸면 SETTINGS_BODY와 settings/main.js의 SECTIONS를 함께 고친다.
const SETTINGS_SHARED = "settings.section"; // 마지막으로 본 칸. 버튼으로 다시 열면 그 칸으로 연다
const SETTINGS_BODY = { accounts: { mod: "gh-accounts" }, update: { mod: "settings", props: { part: "update" } }, mods: { mod: "settings", props: { part: "mods" } }, rules: { mod: "settings", props: { part: "rules" } }, fontsize: { mod: "settings", props: { part: "fontsize" } }, agentcli: { mod: "settings", props: { part: "agentcli" } }, resources: { mod: "settings", props: { part: "resources" } } };
const settingsWindow = (section) => {
  const id = SETTINGS_BODY[section] ? section : "accounts"; // 옛 이름(github)이 기억돼 있어도 계정 칸으로 간다
  return { kind: "window", key: "settings", width: 900, height: 720, layout: { id: "settings", type: "column", children: [
    { id: "settings-bar", type: "block", content: { mod: "settings", props: { part: "bar" } }, size: { px: 40 }, window_drag: true },
    { id: "settings-main", type: "row", children: [
      { id: "settings-nav", type: "block", content: { mod: "settings", props: { part: "nav", section: id } }, size: { px: 200 } },
      // 내용 아래에 여백 칸을 둬서 마지막 줄이 창 아래에 붙지 않게 한다(내용 모드는 고치지 않는다).
      { id: "settings-body", type: "column", size: { weight: 1 }, children: [
        { id: "settings-content", type: "block", content: SETTINGS_BODY[id], size: { weight: 1 } },
        { id: "settings-pad", type: "block", content: { mod: "settings", props: { part: "pad" } }, size: { px: 24 } },
      ] },
    ] },
  ] } };
};
// settings-window:end
// gh-accounts 와 같은 알림: 이 창의 입력칸이 키보드를 가진 동안 받은함이 키보드를 가져가지 않게 한다(inbox navFocus).
const KB_KEY = "kb.overlay", KB_WHO = "settings";
const kbHold = (on) => { try { if (on) setShared(KB_KEY, { who: KB_WHO, at: Date.now() }); else if (shared(KB_KEY)?.who === KB_WHO) setShared(KB_KEY, null); } catch {} };

// 내용의 오른쪽 여백(px). 스크롤바(맨 오른쪽에 겹쳐 그려진다)에 드롭다운·× 버튼·추가 버튼이 붙지 않게 모든 칸이 같은 값을 쓴다. gh-accounts 는 같은 값을 따로 갖는다(테스트가 같은지 본다).
const INSET_R = 24;

// 칸 목록. soon은 아직 없는 칸(켜지 않는다), issue는 그 칸이 기다리는 이슈다.
const SECTIONS = [
  { id: "accounts", label: "계정", hint: "GitHub 계정(저장소별)과 Claude 계정" },
  { id: "update", label: "갱신", hint: "규칙·스킬·훅, 모드, 폰 앱, 코디네이터를 버튼 하나로 최신으로" },
  { id: "mods", label: "모드", hint: "설치된 모드를 설치·제거" },
  { id: "rules", label: "규칙", hint: "워커·코디네이터 이름 규칙 고르기" },
  { id: "agentcli", label: "에이전트 CLI", hint: "코디네이터·스레드(워커)·리뷰어가 쓸 Claude·Codex·Antigravity와 모델·노력·권한" },
  { id: "fontsize", label: "대화 글자 크기", hint: "대화 글자를 Herdr 크기에 맞추거나 따로 정하기" },
  { id: "resources", label: "리소스 모니터", hint: "아래 상태 줄 CPU·메모리 표시의 갱신 간격" },
];

// install.cjs의 MODS와 같은 이름·설명·기본 여부(테스트가 install.cjs와 같은지 본다). 모드 폴더에서는 install.cjs를 읽을 수 없어 적어 둔다.
const MODS = [
  { name: "tabs-mine", desc: "탭 줄. 오른쪽 패널 버튼과 설정 버튼을 더하고 예약 실행을 맡는다", core: true },
  { name: "settings", desc: "설정 창: 계정·갱신·규칙·글자 크기·설치된 모드", core: true },
  { name: "gh-accounts", desc: "계정 패널: 스페이스·저장소마다 쓸 GitHub 계정과 Claude 계정 고르기 (설정 창 계정 칸)", core: true },
  { name: "work", desc: "Work 패널: 누가 무엇을 하고 있나", core: true },
  { name: "prs", desc: "PRs 패널: 무엇을 손봐야 하나", core: true },
  { name: "wt-menu", desc: "워크트리 메뉴: Work·PRs에서 워크트리 줄을 누르면 뜨는 팝업", core: true },
  { name: "schedules", desc: "예약 패널: 정해진 시각에 에이전트 돌리기", core: true },
  { name: "usage-status", desc: "아래 상태 줄에 Claude 사용률을 보여 준다" },
  { name: "resource-monitor", desc: "아래 상태 줄 오른쪽에 Herdr와 모든 터미널의 CPU·메모리 합계를 보여 준다(누르면 프로젝트별 AI 세션)" },
  { name: "agent-groups", desc: "왼쪽 사이드바 에이전트 목록을 작업별로 묶는다" },
  { name: "leader-tabs", desc: "칸 머리줄에 워커 탭을 보여 준다" },
  { name: "path-menu", desc: "터미널 경로를 Cmd·Ctrl+클릭하면 폴더 열기·파일 열기·경로 복사 메뉴를 띄운다" },
  { name: "inbox", desc: "대화 패널: 워커 보고를 스레드로 보고 워커에게 바로 답한다" },
  { name: "memo", desc: "메모 패널: 폴더 안의 .md 파일로 메모를 쓰고, 눌러서 코디네이터에게 보낸다" },
];
// install.cjs의 MODS[이름].deps 중 비어 있지 않은 것(테스트가 install.cjs와 같은지 본다). 설치기는 남는 모드가 지우려는 모드를 쓰면 아무것도 지우지 않으므로, 누르기 전에 미리 알린다.
const DEPS = {
  "tabs-mine": ["settings"],
  settings: ["gh-accounts"],
  work: ["tabs-mine", "wt-menu"],
  prs: ["work", "tabs-mine", "wt-menu"],
  schedules: ["tabs-mine"],
  inbox: ["tabs-mine"],
  memo: ["tabs-mine"],
};
// 지울 수 없는 모드와 그 까닭. 설치기는 막지 않지만 지우면 설정 창이나 계정 칸이 깨진다.
const KEEP = {
  "tabs-mine": "설정 창을 여는 버튼이 여기 있어서, 지우면 설정 창을 다시 열 길이 없습니다",
  settings: "지우면 설정 창을 다시 열 길이 없습니다",
  "gh-accounts": "설정 창의 계정 칸이 쓰는 모드입니다",
};
// name이 설치돼 있을 때 그것을 쓰고 있는(함께 설치된 것까지 따라가서) 설치된 모드들. 설치기의 withDeps와 같은 규칙이다.
const usersOf = (name, installed) => {
  const need = (m, seen = new Set()) => {
    for (const d of DEPS[m] ?? []) if (!seen.has(d)) { seen.add(d); need(d, seen); }
    return seen;
  };
  return MODS.map((m) => m.name).filter((m) => m !== name && installed?.[m] === true && need(m).has(name));
};
// name을 지울 때 함께 지울 모드(name을 쓰는 설치된 모드)와, 지울 수 없으면 그 까닭. 지울 수 없는 모드가 name을 쓰면 함께 지울 수 없으니 name도 막는다.
const removePlan = (name, installed) => {
  const users = KEEP[name] ? [] : usersOf(name, installed);
  const keepUser = users.find((u) => KEEP[u]);
  return { users, keep: KEEP[name] ?? (keepUser ? `${keepUser}이(가) 이 모드를 씁니다. ${KEEP[keepUser]}` : null) };
};
// 설치기가 막았을 때 남기는 "A 이(가) B 을(를) 씁니다." 줄에서 막은 모드 이름들을 꺼낸다(Windows는 막아도 종료 코드가 0이라 출력으로 본다).
const blockedBy = (r) => [...new Set(`${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").map((l) => l.trim().match(/^(\S+) 이\(가\) .+ 을\(를\) 씁니다\.$/)?.[1]).filter(Boolean))];
// 설치기 출처. install.cjs가 설치할 때 settings 모드 폴더의 .source.json에 남긴다.
//   원격(curl|sh, irm): { kind: "remote", ref }(ref HEAD는 저장소 기본 브랜치)  /  저장소 복제본: { kind: "local", dir }
//   복제본 폴더가 없어짐: { kind: "gone", dir } → 원격 기본 브랜치(HEAD)에서 돌린다  /  기록 없음: 직접 돌리지 않는다(명령 복사만).
const REPO_RAW = "https://raw.githubusercontent.com/xowjd913/agent-mods";
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const isWin = () => { try { return window()?.platform === "windows"; } catch { return false; } };
const shq = (x) => `'${String(x).replace(/'/g, `'\\''`)}'`;
const psq = (x) => `'${String(x).replace(/'/g, "''")}'`;
const rawOf = (ref) => `${REPO_RAW}/${ref}/herdr`;
const joinDir = (dir, file) => `${String(dir).replace(/[\\/]+$/, "")}${isWin() ? "\\" : "/"}${file}`;
const readSource = async (home) => {
  try {
    const rec = JSON.parse(await readTextFile(`${home}/mods/settings/.source.json`));
    if (rec?.kind === "remote" && REF_RE.test(String(rec.ref))) return { kind: "remote", ref: String(rec.ref) };
    if (rec?.kind === "local" && typeof rec.dir === "string" && rec.dir) {
      const script = joinDir(rec.dir, isWin() ? "install.ps1" : "install.sh");
      return (await readTextFile(script)) != null ? { kind: "local", dir: rec.dir, script } : { kind: "gone", dir: rec.dir };
    }
  } catch {}
  return null;
};
const canRun = (src) => src?.kind === "local" || src?.kind === "remote" || src?.kind === "gone";
// 브랜치를 화면에 쓰는 이름. HEAD는 "기본 가지"로 보인다.
const refName = (ref) => (ref === "HEAD" ? "기본 가지" : ref);
const refLabel = (ref) => (ref === "HEAD" ? "기본 가지" : `${ref} 브랜치`);
const sourceText = (src) => (src?.kind === "local" ? `로컬 ${src.dir}` : src?.kind === "remote" ? `원격 ${refName(src.ref)}` : src?.kind === "gone" ? "원격 기본 가지" : "알 수 없음");
// 원격으로 돌릴 때 먼저 받아 볼 브랜치. 복제본 폴더가 없어졌으면 기본 브랜치(HEAD)다.
const remoteRef = (src) => (src?.kind === "remote" ? src.ref : "HEAD");
// 터미널에서 직접 돌릴 한 줄. 출처를 모르면 README의 기본 브랜치(HEAD) 한 줄이다(어느 버전이 깔릴지 모르는 줄이라 직접 돌리지 않는다).
const copyCmd = (src, action, mod) => {
  const flag = (action === "remove" ? "Remove" : "Add");
  if (src?.kind === "local") return isWin() ? `& ${psq(src.script)} -${flag} ${mod}` : `sh ${shq(src.script)} --${action} ${mod}`;
  const ref = src?.kind === "remote" ? src.ref : "HEAD";
  const raw = rawOf(ref);
  if (isWin()) return `${src?.kind === "remote" ? `$env:AGENT_MODS_REF=${psq(ref)}; ` : ""}& ([scriptblock]::Create((irm ${raw}/install.ps1))) -${flag} ${mod}`;
  return `curl -fsSL ${raw}/install.sh | ${src?.kind === "remote" ? `AGENT_MODS_REF=${ref} ` : ""}sh -s -- --${action} ${mod}`;
};
// 원격 설치기를 임시 파일로 받아 돌리는 셸 조각(인자: 브랜치, 설치기 인자들). curl을 sh에 바로 잇지 않는다:
// 이으면 내려받기가 실패해도 sh가 0으로 끝나 성공처럼 보였다(#238). 브랜치를 못 받으면 main을 받고, 둘 다 못 받으면 3으로 끝낸다.
// HEAD는 받기만 main으로 하고 AGENT_MODS_REF=HEAD 는 그대로 둔다: 출처가 HEAD로 남아 다음에도 기본 가지를 따른다(#372).
// [installer]로 시작하는 줄은 설정 창이 읽는 표시다(영문이라 Windows에서 글자가 깨지지 않는다).
const FETCH_SH = [
  `d=$(mktemp -d) || exit 1; trap 'rm -rf "$d"' EXIT; ref=$1; shift`,
  `if ! curl -fsSL "${REPO_RAW}/$ref/herdr/install.sh" -o "$d/run.sh"; then`,
  `  if [ "$ref" = main ] || ! curl -fsSL "${REPO_RAW}/main/herdr/install.sh" -o "$d/run.sh"; then echo "[installer] download-failed $ref"; exit 3; fi`,
  `  echo "[installer] fallback-main $ref"; [ "$ref" = HEAD ] || ref=main`,
  `fi`,
  `AGENT_MODS_REF=$ref sh "$d/run.sh" "$@"`,
].join("\n");
// Windows에서 같은 일을 하는 PowerShell 명령. names는 이미 따옴표를 친 모드 이름 목록('a','b')이다.
const fetchPs = (home, ref, flag, names) => [
  `$env:HERDR_APP_HOME=${psq(home)}`, `$ref=${psq(ref)}`, `$u=${psq(REPO_RAW)}`, `$s=$null`, `$e=''`,
  `try { $s = irm "$u/$ref/herdr/install.ps1" -ErrorAction Stop } catch { $e = $_.Exception.Message }`,
  `if ($null -eq $s -and $ref -ne 'main') { try { $s = irm "$u/main/herdr/install.ps1" -ErrorAction Stop; Write-Output "[installer] fallback-main $ref"; if ($ref -ne 'HEAD') { $ref = 'main' } } catch { $e = $_.Exception.Message } }`,
  `if ($null -eq $s) { Write-Output "[installer] download-failed $ref"; Write-Output $e; exit 3 }`,
  `$env:AGENT_MODS_REF=$ref`,
  `& ([scriptblock]::Create($s)) -${flag} ${names}`,
].join("; ");
// 설치기를 이 컴퓨터에서 돌린다. 복제본이면 그 스크립트, 원격(또는 복제본이 없어짐)이면 받은 설치기다. mods는 한 번에 넘길 모드 이름들이고,
// HERDR_APP_HOME을 이 Herdr 설정 폴더로 맞춰 같은 곳을 고친다. 원격 실행은 설치기가 실제로 쓴 브랜치를 출처 기록에 남긴다.
const runInstaller = (src, action, mods, home) => {
  const flag = action === "remove" ? "Remove" : "Add";
  if (isWin()) {
    const names = mods.map(psq).join(",");
    if (src.kind === "local") return exec("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `$env:HERDR_APP_HOME=${psq(home)}; & ${psq(src.script)} -${flag} ${names}`], { timeout: 600000 });
    return exec("powershell.exe", ["-NoProfile", "-Command", fetchPs(home, remoteRef(src), flag, names)], { timeout: 600000 });
  }
  if (src.kind === "local") return exec("env", [`HERDR_APP_HOME=${home}`, "sh", src.script, `--${action}`, mods.join(",")], { timeout: 600000 });
  return exec("env", [`HERDR_APP_HOME=${home}`, "sh", "-c", FETCH_SH, "sh", remoteRef(src), `--${action}`, mods.join(",")], { timeout: 600000 });
};
// 도는 중 표시는 창을 닫았다 열어도 남도록 공유 값에 둔다. 10분이 지난 표시는 죽은 것으로 보고 무시한다.
const BUSY_KEY = "settings.busy";
const BUSY_TTL = 600000;
const busyNow = () => {
  try {
    const b = shared(BUSY_KEY);
    if (b && typeof b === "object" && Date.now() - Number(b.at) < BUSY_TTL) return b;
  } catch {}
  return null;
};
const setBusy = (v) => { try { setShared(BUSY_KEY, v); } catch {} };
const BUSY_VERB = { remove: "제거", save: "저장", reset: "되돌리기", update: "갱신" }; // 그 밖의 action(add)은 설치다
const busyText = (b) => `${b.name} ${BUSY_VERB[b.action] ?? "설치"} 중이라 기다립니다`;
// 규칙 칸: 프로필 파일의 키 중 이 창이 고치는 것(rules.cjs FIELDS와 같은 id). 테스트가 둘이 같은지 본다.
const RULE_FIELDS = [
  { id: "agent.name", label: "워커 이름 패턴", hint: "정규식. 이 이름의 터미널을 결과를 보고하는 워커로 봅니다" },
  { id: "agent.role", label: "워커 role 값", hint: "터미널 role 라벨이 이 값이면 워커로 봅니다" },
  { id: "agent.titlePrefix", label: "제목 접두어", hint: "탭·카드 제목 앞에서 잘라내는 글자(예: 개발 · )" },
  { id: "agent.strip", label: "이름 접두어 패턴", hint: "정규식. 워커 이름에서 잘라내 보여 줍니다(예: ^dev-)" },
  { id: "hub.role", label: "코디네이터 role 값", hint: "채널의 코디네이터 터미널을 찾는 role 값(기본 po). 규칙 없음에서는 비웁니다" },
  { id: "hub.id", label: "코디네이터 id 패턴", hint: "정규식. 채널 하나의 코디네이터를 가리키는 id 모양입니다" },
  { id: "arrangeScript", label: "배치 스크립트", hint: "옛 중재자 방식에서 워커 칸을 다시 앉히는 스크립트 경로. 비우면 꺼집니다" },
  { id: "prompts.mediator", label: "코디네이터 규칙", hint: "새 코디네이터에게 줄 규칙: /명령(예: /coordinator) 또는 규칙 파일 경로. 비우면 자동(내 규칙 명령이 있으면 그것, 없으면 기본 규칙)" },
  { id: "prompts.leader", label: "워커 규칙", hint: "새 워커에게 줄 규칙 파일 경로. 비우면 자동(내 워커 스킬이 있으면 그것, 없으면 기본 규칙)" },
];
const RULE_PRESETS = [
  { id: "none", label: "규칙 없음", hint: "이름 규칙을 쓰지 않습니다. 부모 링크와 wait 라벨만으로 보여 줍니다" },
  { id: "po", label: "리더·중재자 규칙", hint: "lead-* 리더와 role=po 중재자라는 이름 규칙(옛 방식)" },
  { id: "coordinator", label: "코디네이터 규칙", hint: "저장소마다 role=coordinator 코디네이터 하나와 role=worker인 dev-* 워커라는 이름 규칙(/coordinator 스킬)" },
];
const RULE_WHY = {
  file: "프로필 파일의 preset 값입니다",
  "file-default": "프로필 파일에 preset이 없어 리더·중재자 규칙으로 봅니다",
  skill: "프로필 파일이 없고 /coordinator 스킬이 있어 코디네이터 규칙으로 봅니다",
  script: "프로필 파일이 없고 팀 스크립트(herdr-team.sh)가 있어 리더·중재자 규칙으로 봅니다",
  builtin: "프로필 파일과 팀 스크립트(herdr-team.sh)가 없어 기본 제공 리더·중재자 규칙으로 봅니다",
};
// 대화 글자 크기 칸. inbox의 FONT_BASE·FONT_KEY·fontOverride·fontScale과 같은 규칙이다(테스트가 둘이 같은지 본다).
const FONT_BASE = 13;
const FONT_KEY = "settings.uiFontSize", FONT_MIN = 10, FONT_MAX = 24;
const fontOverride = (v) => { const n = typeof v === "number" ? v : NaN; return Number.isFinite(n) && n >= FONT_MIN && n <= FONT_MAX ? Math.round(n) : null; };
const fontScale = (st, override) => {
  const o = fontOverride(override);
  if (o !== null) return o / FONT_BASE;
  const n = Number(st?.font_size);
  return Number.isFinite(n) && n > 0 ? Math.min(2.5, Math.max(0.6, n / FONT_BASE)) : 1;
};
// 에이전트 CLI 칸. 세 역할(agent-cli.cjs ROLES)과, 고른 CLI에 없는 기능을 알리는 말(agent-kinds.cjs caps의 키).
const CLI_ROLES = [
  { id: "coordinator", label: "코디네이터 기본값", hint: "따로 정하지 않은 채널의 코디네이터를 새로 켜거나 다시 시작할 때 씁니다" },
  { id: "worker", label: "스레드(워커) 기본값", hint: "따로 정하지 않은 채널에서 템플릿에 프로그램이 없는 워커가 씁니다" },
  { id: "reviewer", label: "리뷰어 기본값", hint: "따로 정하지 않은 채널에서 코디네이터가 리뷰를 맡길 때 씁니다" },
];
const REVIEWER_AUTO = "기본 (구현자와 다른 도구)"; // agent-cli.json reviewer.program "" : the coordinator's rules pick
const CLI_LACKS = [["remoteControl", "원격 조작(Remote Control)"], ["cost", "비용 표시"], ["usage", "사용률 표시"], ["subagents", "서브에이전트 표시"], ["images", "이미지 첨부"]];
const cliLacks = (caps) => CLI_LACKS.filter(([k]) => caps && caps[k] === false).map(([, w]) => w);
const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
// 리소스 모니터 칸. resource-monitor의 REFRESH_KEY·REFRESH_CHOICES·기본값과 같다(테스트가 둘이 같은지 본다).
const REFRESH_KEY = "settings.resourceRefreshSec";
const REFRESH_CHOICES = [5, 10, 30, 60];
const REFRESH_DEFAULT = 10;
const refreshSec = (v) => (REFRESH_CHOICES.includes(v) ? v : REFRESH_DEFAULT);
// 갱신 칸. update.cjs가 상태 파일과 로그를 쓰고, 이 창은 도는 동안 1초마다 읽기만 한다.
const UPDATE_DIR = "data/settings";
const UPDATE_POLL_MS = 1000;
const UPDATE_STALE_MS = 30000; // update.cjs STALE_MS: 이보다 오래 소식이 없으면 멈춘 것으로 본다
const UPDATE_LOG_LINES = 40;
const UPDATE_FIELDS = [
  { id: "playbookDir", label: "규칙 저장소 폴더", hint: "agent-playbook 로컬 checkout. main을 받아 setup.sh를 돌립니다(main이 아니거나 고친 파일이 있으면 건드리지 않습니다)" },
  { id: "modsRepo", label: "모드 저장소 폴더", hint: "agent-mods 로컬 checkout. 이 폴더는 바꾸지 않고 브랜치만 받아 옵니다" },
  { id: "branch", label: "모드 브랜치", hint: "설치할 브랜치(기본 develop 최신). 원격에 없으면 develop으로 되돌립니다" },
  { id: "worktree", label: "설치 워크트리", hint: "설치 전용 워크트리. 없으면 만들고, 이 폴더의 herdr/install.sh --add inbox 를 돌립니다" },
];
const UPDATE_MARK = { done: "✓", fail: "✕", run: "…", ask: "?", skip: "–", user: "!", todo: "·" };
const updateRunning = (st, now = Date.now()) => st?.run?.phase === "running" && now - Number(st.run.beat ?? 0) < UPDATE_STALE_MS;
const FONT_SAMPLE = "워커 보고를 채팅처럼 봅니다 · Aa 가나다 0123";
const NAMES_SHARED = "inbox.names"; // 모드들이 따르는 이름 규칙(NAMES 블록의 공유 값). 저장하면 여기에 바로 올려 열린 패널이 다음 갱신에 따른다
const lastLine = (r) => [...String(r.stderr || "").split("\n"), ...String(r.stdout || "").split("\n")].map((l) => l.trim()).filter((l) => l && !l.startsWith("[installer]")).pop() ?? "";
// 설치기 결과를 한 줄로. 까닭 순서: 내려받기 실패 → 다른 모드가 써서 막힘 → 끝났는데 모드가 남음 → 성공 → 그 밖의 실패.
//   left는 끝난 뒤에도 mod.json이 남은 모드들이다(Windows 설치기는 막혀도 0으로 끝나고 한국어 줄이 깨져 올 수 있다).
const resultOf = ({ action, src, mods, r, stuck = [], left = [] }) => {
  const all = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  const out = lastLine(r);
  const ref = remoteRef(src);
  const fellBack = /^\[installer\] fallback-main\b/m.test(all);
  const noScript = /^\[installer\] download-failed\b/m.test(all);
  if (noScript || all.includes("저장소를 내려받지 못했습니다")) {
    const what = noScript ? (ref === "main" ? "main 브랜치" : `${refLabel(ref)}와 main 모두`) : `${refLabel(fellBack ? "main" : ref)}의 저장소`;
    return { ok: false, text: `설치기를 내려받지 못했습니다(${what}). 네트워크를 확인하세요${out ? `: ${out.slice(0, 100)}` : ""}` };
  }
  if (stuck.length) return { ok: false, text: `이 모드를 쓰는 모드가 있어 아무것도 지우지 않았습니다. ${stuck.join(", ")} 모드를 먼저 지우세요.` };
  if (left.length) return { ok: false, text: `제거되지 않았습니다: ${left.join(", ")}이(가) 그대로 있습니다${out ? ` (${out.slice(0, 100)})` : ""}` };
  if (r.code === 0) {
    const done = action === "remove" ? `제거했습니다${mods.length > 1 ? `(${mods.join(", ")})` : ""}` : "설치했습니다";
    const why = fellBack ? `${refLabel(ref)}를 받지 못해 main에서 돌렸습니다. ` : src?.kind === "gone" ? "출처 폴더가 없어 기본 가지에서 돌렸습니다. " : "";
    return { ok: true, text: `${done}. ${why}적용하려면 Herdr를 다시 시작하세요.${out ? ` (${out.slice(0, 90)})` : ""}` };
  }
  return { ok: false, text: `실패했습니다(${r.code}): ${out.slice(0, 140) || "출력 없음"}` };
};

const safeProps = () => { try { return props() ?? {}; } catch { return {}; } };
// 창을 끌 때 쓰는 눌림은 모드가 처리하는 컨트롤에서 멈춘다.
const stop = (_e, cx) => cx.stop_propagation();

export default class Settings extends View {
  init(p, cx) {
    this.part = (p ?? safeProps()).part ?? "mods";
    this.section = (p ?? safeProps()).section ?? "accounts";
    this.wasBusy = false; // 도는 중이던 표시가 사라지면(다른 창이 끝냄) 목록을 다시 읽는다
    this.confirm = null; // 확인을 기다리는 { name, action }
    this.source = undefined; // 설치 출처(읽기 전 undefined, 기록 없음 null)
    this.result = {}; // 모드별 마지막 결과 { ok, text }
    this.installed = null; // { 모드: true|false }, 읽기 전
    this.note = null;
    this.rules = null; // rules.cjs가 알려 준 상태(읽기 전 null)
    this.rulesNote = null; // { ok, text }
    this.rulesAsk = false; // 기본값으로 되돌리기 확인 카드
    this.rulesRunning = false; // 이 창이 규칙 도우미를 돌리는 중
    this.preset = null; // 고른 preset(저장 전)
    this.focusKey = null;
    this.ruleInputs = {};
    if (this.part === "rules") {
      for (const f of RULE_FIELDS) this.ruleInputs[f.id] = this.input(f.id);
      this.loadRules(cx);
    }
    if (this.part === "mods" || this.part === "resources") this.load(cx);
    if (this.part === "agentcli") {
      this.cli = null; // agent-cli.cjs get의 답(읽기 전 null)
      this.cliKinds = null; // agent-cli.cjs kinds의 답
      this.cliNote = null; // { ok, text }
      this.cliRunning = false;
      this.dd = null; // 열린 드롭다운 id
      this.loadCli(cx);
    }
    if (this.part === "update") {
      this.up = null; // update.cjs show의 답(읽기 전 null)
      this.upNote = null; // { ok, text }
      this.upLog = "";
      this.upInputs = {};
      for (const f of UPDATE_FIELDS) this.upInputs[f.id] = this.input(f.id);
      this.loadUpdate(cx, true);
      cx.timer.every(UPDATE_POLL_MS, (cx) => this.pollUpdate(cx));
    }
    if (this.part === "fontsize") { // Herdr 글자 크기는 바뀜 알림이 없어 몇 초마다 다시 읽고, 달라졌을 때만 다시 그린다
      this.herdrPx = this.herdrFont();
      cx.timer.every(2000, (cx) => { const n = this.herdrFont(); if (n !== this.herdrPx) { this.herdrPx = n; cx.notify(); } });
    }
  }

  herdrFont() { try { const n = Number(settings()?.font_size); return Number.isFinite(n) && n > 0 ? n : null; } catch { return null; } }

  // 글자 크기를 정한다: 10~24px(그 밖은 무시), null이면 Herdr 글자 크기를 따른다. 공유 값이라 열려 있는 대화 화면이 다시 시작하지 않아도 따른다.
  setFont(v, cx) {
    const next = v === null ? null : fontOverride(v);
    if (v !== null && next === null) return;
    try { setShared(FONT_KEY, next); } catch {}
    cx.notify();
  }

  input(placeholder) {
    const s = InputState.new({ value: "", placeholder });
    s.on("focus", (_e, cx) => { this.focusKey = s; kbHold(true); cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focusKey === s) { this.focusKey = null; kbHold(false); } cx.notify(); });
    return s;
  }

  async close() { if (this.focusKey) kbHold(false); }

  // 설치 여부: 모드 폴더의 mod.json이 있으면 설치된 것이다(표시 파일은 빈 파일이라 읽기 결과로 구분하기 어렵다).
  load(cx) {
    const home = String(appHome() ?? "");
    const reads = MODS.map(async (m) => {
      try { return [m.name, (await readTextFile(`${home}/mods/${m.name}/mod.json`)) != null]; } catch { return [m.name, false]; }
    });
    Promise.all(reads).then((rows) => { this.installed = Object.fromEntries(rows); cx.notify(); });
    readSource(home).then((src) => { this.source = src; cx.notify(); });
  }

  open(id) {
    const to = SECTIONS.find((s) => s.id === id && !s.soon);
    if (!to) return;
    try { setShared(SETTINGS_SHARED, to.id); } catch {}
    try { openOverlay(settingsWindow(to.id)); } catch {}
  }

  copy(cx, text) {
    try { cx.write_to_clipboard(String(text)); this.note = `복사했습니다: ${text}`; } catch (e) { this.note = `복사하지 못했습니다: ${String(e?.message ?? e).slice(0, 100)}`; }
    cx.notify();
  }

  bar(t) {
    return h_flex().size_full().px(14).items_center().justify_between().bg(t.chrome).border_b(1).border_color(t.border)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("설정"))
      .child(div().id("settings-close").p(4).rounded(5).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop).on_click((_e, cx) => { try { closeOverlay(safeProps().overlay); } catch {} cx.notify(); }).tooltip("닫기")
        .child(svg("mods/pane/close.svg").size(13)));
  }

  nav(t) {
    return v_flex().size_full().p(8).gap(2).bg(t.chrome).border_r(1).border_color(t.border)
      .children(SECTIONS.map((s) => {
        const on = s.id === this.section;
        const row = h_flex().id(`settings-nav-${s.id}`).h(30).px(10).gap(6).items_center().rounded(6).text_size(13)
          .bg(on ? t.selected : t.chrome).on_mouse_down("left", stop);
        if (s.soon) {
          return row.text_color(t.dim).tooltip(`준비 중: #${s.issue}이 합쳐진 뒤 이 칸이 생깁니다`)
            .child(div().flex_1().min_w(0).truncate().child(s.label))
            .child(div().flex_none().text_size(10.5).child("준비 중"));
        }
        return row.cursor_pointer().text_color(on ? t.foreground : t.muted).hover((x) => x.bg(t.hover))
          .on_click((_e, cx) => { this.open(s.id); cx.notify(); }).tooltip(s.hint)
          .child(div().flex_1().min_w(0).truncate().child(s.label));
      }));
  }

  // 설치기를 돌린다. mods는 한 번에 넘길 모드들(함께 지우기면 name과 그것을 쓰는 모드들)이고, 결과는 name 줄에 보인다.
  // 끝나면 설치 여부와 출처를 다시 읽고, 모드를 바꿨으니 Herdr를 다시 시작하라고 알린다.
  run(cx, action, name, mods = [name]) {
    const src = this.source;
    if (busyNow() || !canRun(src)) return;
    setBusy({ name, action, at: Date.now() });
    this.confirm = null;
    delete this.result[name];
    cx.notify();
    const home = String(appHome() ?? "");
    let started;
    try { started = Promise.resolve(runInstaller(src, action, mods, home)); } catch (e) { started = Promise.reject(e); }
    started.then(async (r) => {
      const stuck = action === "remove" ? blockedBy(r) : [];
      // 제거가 0으로 끝났으면 mod.json이 정말 없어졌는지 본다(Windows 설치기는 막혀도 0이다).
      const left = [];
      if (action === "remove" && r.code === 0 && !stuck.length) {
        for (const m of mods) {
          try { if ((await readTextFile(`${home}/mods/${m}/mod.json`)) != null) left.push(m); } catch {}
        }
      }
      this.result[name] = resultOf({ action, src, mods, r, stuck, left });
    }, (e) => {
      this.result[name] = { ok: false, text: `설치기를 시작하지 못했습니다: ${String(e?.message ?? e).slice(0, 140)}` };
    }).finally(() => { setBusy(null); this.load(cx); cx.notify(); });
  }

  modRow(t, m) {
    const on = this.installed ? this.installed[m.name] : null;
    const busy = busyNow();
    const busyHere = busy?.name === m.name;
    const run = canRun(this.source);
    const locked = Boolean(busy) || on == null || this.source === undefined;
    const ask = this.confirm?.name === m.name ? this.confirm.action : null;
    const res = this.result[m.name];
    const btn = (id, label, fn, tone) => {
      const el = div().id(`${id}-${m.name}`).flex_none().h(22).px(8).rounded(5).flex().items_center().text_size(11)
        .bg(tone === "danger" ? t.blocked : t.raised).text_color(tone === "danger" ? t.foreground : t.muted).on_mouse_down("left", stop);
      if (locked) return el.opacity(0.5).child(label);
      return el.cursor_pointer().hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => fn(cx)).child(label);
    };
    const actions = h_flex().gap(6).items_center().flex_wrap();
    const src = sourceText(this.source);
    const { users, keep } = on ? removePlan(m.name, this.installed) : { users: [], keep: null };
    const gone = [m.name, ...users]; // 제거하면 함께 지울 모드들
    if (busyHere) actions.child(div().text_size(11).text_color(t.muted).child(busy.action === "remove" ? "제거하는 중…" : "설치하는 중…"));
    else if (busy) actions.child(div().text_size(11).text_color(t.dim).child(busyText(busy)));
    else if (on && !ask && keep) actions.child(div().text_size(11).text_color(t.dim).child(`제거할 수 없습니다: ${keep}`));
    if (!busy && run) {
      if (ask === "add") {
        actions.child(div().text_size(11).text_color(t.muted).child(`${m.name}을(를) 설치할까요? 설치된 모드 전체를 ${src}에서 다시 복사합니다.`))
          .child(btn("mod-add-yes", "설치", (cx) => this.run(cx, "add", m.name)))
          .child(btn("mod-add-no", "취소", (cx) => { this.confirm = null; cx.notify(); }));
      } else if (ask === "remove") {
        const q = users.length ? `${m.name}을(를) 지우면 이 모드를 쓰는 ${users.join(", ")}도 함께 지웁니다. 함께 제거할까요?` : `${m.name}을(를) 제거할까요?`;
        actions.child(div().text_size(11).text_color(t.muted).child(`${q} (설치기 출처: ${src})`))
          .child(btn("mod-remove-yes", users.length ? "함께 제거" : "제거", (cx) => this.run(cx, "remove", m.name, gone), "danger"))
          .child(btn("mod-remove-no", "취소", (cx) => { this.confirm = null; cx.notify(); }));
      } else if (on === false) actions.child(btn("mod-add", "설치", (cx) => { this.confirm = { name: m.name, action: "add" }; cx.notify(); }));
      else if (on && !keep) actions.child(btn("mod-remove", "제거", (cx) => { this.confirm = { name: m.name, action: "remove" }; cx.notify(); }));
    }
    // 직접 돌리지 못하거나(출처 기록 없음) 돌렸는데 실패했으면 터미널에서 돌릴 한 줄을 복사한다.
    // 제거할 수 없는 모드는 제거 명령을 복사해 주지 않는다. 다른 모드가 쓰면 그 모드까지 함께 지우는 명령이다.
    if (on != null && this.source !== undefined && !busy && !keep && (!run || (res && !res.ok))) {
      actions.child(btn("mod-copy", "명령 복사", (cx) => this.copy(cx, copyCmd(this.source, on ? "remove" : "add", on ? gone.join(",") : m.name))));
    }
    return v_flex().id(`mod-${m.name}`).px(10).py(7).gap(4).rounded(6).bg(t.chrome).border_1().border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_none().size(8).rounded(4).bg(on == null ? t.dim : on ? t.working : t.border))
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(m.name))
        .child(div().text_size(11).text_color(t.dim).child(on == null ? "확인 중" : on ? "설치됨" : "설치 안 됨"))
        .child(div().text_size(11).text_color(t.dim).child(m.core ? "기본" : "추가")))
      .child(div().text_size(12).text_color(t.muted).child(m.desc))
      .child(actions)
      .when(Boolean(res), (el) => el.child(div().text_size(11).text_color(res.ok ? t.working : t.blocked).child(res.text)));
  }

  // 설치기 출처를 한 줄로. 설치(--add)는 설치된 모드 전체를 이 출처에서 다시 복사한다.
  sourceLine() {
    const src = this.source;
    if (src === undefined) return "설치 출처 확인 중…";
    if (src?.kind === "local") return `설치 출처: 로컬 ${src.dir}. 설치는 설치된 모드 전체를 여기서 다시 복사합니다.`;
    if (src?.kind === "remote") return `설치 출처: 원격 ${refLabel(src.ref)}. 설치는 설치된 모드 전체를 그 가지에서 다시 복사합니다(그 가지를 받지 못하면 main에서 돌립니다).`;
    if (src?.kind === "gone") return `설치 출처 폴더(${src.dir})가 없어져 원격 기본 가지에서 돌립니다. 설치는 설치된 모드 전체를 기본 가지에서 다시 복사합니다.`;
    return "설치 출처 기록(.source.json)이 없어 직접 돌리지 않습니다. 아래 명령 복사로 터미널에서 돌리면 기록이 남습니다(기본 가지 기준 한 줄입니다).";
  }

  modsBody(t) {
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(38).px(14).flex_none().items_center().gap(8)
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("모드"))
        .child(div().id("mods-refresh").p(3).rounded(5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
          .on_click((_e, cx) => { this.installed = null; this.load(cx); cx.notify(); }).tooltip("새로고침").child(div().text_size(14).child("↻"))))
      .child(div().pl(14).pr(INSET_R).pb(8).text_size(12).text_color(t.dim)
        .child("모드를 여기서 바로 설치·제거합니다(README의 설치 한 줄과 같은 설치기를 돌립니다). 바꾼 뒤에는 Herdr를 다시 시작하세요."))
      .child(div().id("mods-source").pl(14).pr(INSET_R).pb(8).text_size(11).text_color(t.muted).child(this.sourceLine()))
      .when(Boolean(this.note), (el) => el.child(div().pl(14).pr(INSET_R).pb(6).text_size(11).text_color(t.muted).max_h(40).overflow_hidden().child(this.note)))
      .child(v_flex().id("mods-list").flex_1().min_h(0).pl(10).pr(INSET_R).pb(10).gap(6).overflow_y_scrollbar().mode("always").children(MODS.map((m) => this.modRow(t, m))));
  }

  // ---- 규칙 칸 ----
  // rules.cjs(show|set|reset)를 돌려 마지막 줄의 JSON을 돌려준다. 못 돌리면 { ok:false, error }.
  async runRules(args) {
    try {
      const r = await exec("node", [`${String(appHome() ?? "")}/mods/settings/rules.cjs`, ...args], { timeout: 30000 });
      const line = String(r?.stdout ?? "").trim().split("\n").pop();
      const out = JSON.parse(line);
      if (out && typeof out === "object") return out;
    } catch (e) { return { ok: false, error: `규칙 도우미(rules.cjs)를 돌리지 못했습니다(node와 settings 모드 설치를 확인하세요): ${String(e?.message ?? e).slice(0, 120)}` }; }
    return { ok: false, error: "규칙 도우미가 알아볼 수 없는 답을 냈습니다" };
  }

  // 도우미의 상태를 받아 입력 칸과 공유 이름 규칙에 반영한다. 고른 preset이 바뀌었으면 입력 칸을 그 preset의 값으로 채운다.
  applyRules(state, cx, fresh) {
    if (!state || typeof state !== "object") return;
    const prev = this.rules;
    this.rules = state;
    if (state.fields && (fresh || !prev?.fields)) {
      this.preset = state.preset;
      this.fillInputs(state.preset, state.fileValues ?? {}, cx);
    }
    if (state.names && typeof state.names === "object") { try { setShared(NAMES_SHARED, state.names); } catch {} }
  }

  // 입력 칸 = 파일이 정한 값 ?? 고른 preset의 기본값.
  fillInputs(preset, fileValues, cx) {
    const d = this.rules?.defaults?.[preset] ?? {};
    for (const f of RULE_FIELDS) {
      const st = this.ruleInputs[f.id];
      if (!st) continue;
      const v = fileValues[f.id] ?? d[f.id] ?? "";
      try { st.set_value(String(v)); } catch {}
    }
    cx?.notify();
  }

  loadRules(cx) {
    this.runRules(["show"]).then((s) => { if (s.ok === false && !s.file) { this.rulesNote = { ok: false, text: s.error }; } else this.applyRules(s, cx, true); cx.notify(); });
  }

  pickPreset(id, cx) {
    if (this.preset === id) return;
    this.preset = id;
    this.fillInputs(id, this.rules?.fileValues ?? {}, cx); // 바꾼 preset의 기본값으로(파일이 직접 정한 값은 그대로 둔다)
    this.rulesNote = null;
    cx.notify();
  }

  saveRules(cx) {
    if (busyNow() || this.rulesRunning || !this.rules || this.rules.broken) return;
    const fields = {};
    for (const f of RULE_FIELDS) fields[f.id] = String(this.ruleInputs[f.id]?.value?.() ?? "");
    this.rulesRunning = true;
    this.rulesNote = null;
    setBusy({ name: "규칙", action: "save", at: Date.now() });
    cx.notify();
    this.runRules(["set", encodeURIComponent(JSON.stringify({ preset: this.preset, fields }))]).then((s) => {
      this.applyRules(s, cx, s.saved === true);
      this.rulesNote = s.saved
        ? { ok: true, text: `저장했습니다(이전 파일은 ${s.file}.bak). 이미 도는 Work·PRs·워커 탭·에이전트 묶음 같은 패널은 다음 새로고침에 새 규칙을 따릅니다. 바뀌지 않는 패널이 있으면 Herdr를 다시 시작하세요. 워커 보고 훅은 다음 실행부터 새 규칙을 읽습니다.` }
        : { ok: false, text: `저장하지 못했습니다(파일은 그대로입니다): ${String(s.error ?? "").slice(0, 200)}` };
    }).finally(() => { this.rulesRunning = false; setBusy(null); cx.notify(); });
  }

  resetRules(cx) {
    if (busyNow() || this.rulesRunning) return;
    this.rulesAsk = false;
    this.rulesRunning = true;
    this.rulesNote = null;
    setBusy({ name: "규칙", action: "reset", at: Date.now() });
    cx.notify();
    this.runRules(["reset"]).then((s) => {
      this.applyRules(s, cx, s.reset === true);
      this.rulesNote = s.reset
        ? { ok: true, text: `기본값으로 되돌렸습니다(프로필 파일은 ${s.file}.bak 으로 옮겼습니다). 파일이 없을 때의 규칙을 따릅니다.` }
        : { ok: false, text: `되돌리지 못했습니다: ${String(s.error ?? "").slice(0, 200)}` };
    }).finally(() => { this.rulesRunning = false; setBusy(null); cx.notify(); });
  }

  textInput(t, state) {
    return Input.new(state).h(26).px(8).items_center().rounded(6).border(1)
      .border_color(this.focusKey === state ? t.accent : t.input).bg(t.background).text_size(12).text_color(t.foreground);
  }

  rulesBody(t) {
    const r = this.rules;
    const busy = busyNow();
    const locked = Boolean(busy) || this.rulesRunning;
    const btn = (id, label, fn, tone) => {
      const el = div().id(id).flex_none().h(24).px(10).rounded(5).flex().items_center().text_size(12)
        .bg(tone === "danger" ? t.blocked : tone === "primary" ? t.accent : t.raised).text_color(tone ? t.foreground : t.muted).on_mouse_down("left", stop);
      if (locked) return el.opacity(0.5).child(label);
      return el.cursor_pointer().hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => fn(cx)).child(label);
    };
    const head = h_flex().h(38).px(14).flex_none().items_center().gap(8)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("규칙"))
      .child(div().id("rules-refresh").p(3).rounded(5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
        .on_click((_e, cx) => { this.rules = null; this.loadRules(cx); cx.notify(); }).tooltip("새로고침").child(div().text_size(14).child("↻")));
    const intro = div().pl(14).pr(INSET_R).pb(8).text_size(12).text_color(t.dim)
      .child("워커 보고와 코디네이터를 알아보는 이름 규칙입니다. 이 규칙을 쓰지 않는 사람은 \"규칙 없음\"으로 두고, 자기 규칙이 있으면 아래에서 맞추세요. 프로필 파일(profile.json)에 저장합니다.");
    if (!r) {
      return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13).child(head).child(intro)
        .child(div().pl(14).pr(INSET_R).text_size(12).text_color(this.rulesNote ? t.blocked : t.muted).child(this.rulesNote?.text ?? "프로필을 읽는 중…"));
    }
    const status = v_flex().id("rules-status").ml(14).mr(INSET_R).mb(8).px(10).py(8).gap(3).rounded(6).bg(t.chrome).border_1().border_color(t.border)
      .child(div().text_size(12).text_color(t.foreground).child(r.broken ? "프로필 파일을 읽을 수 없습니다" : `지금 쓰는 규칙: ${RULE_PRESETS.find((p) => p.id === r.preset)?.label ?? "리더·중재자 규칙"}`))
      .child(div().text_size(11).text_color(t.muted).child(`프로필 파일: ${r.file}${r.source === "env" ? " (HERDR_INBOX_PROFILE)" : ""} · ${r.exists ? "있음" : "없음"}${r.backup ? " · 백업(.bak) 있음" : ""}`))
      .when(Boolean(r.why) && !r.broken, (el) => el.child(div().text_size(11).text_color(t.muted).child(`이유: ${RULE_WHY[r.why] ?? r.why}`)))
      .when(Boolean(r.error), (el) => el.child(div().text_size(11).text_color(t.blocked).child(r.error)));
    const note = this.rulesNote ? div().pl(14).pr(INSET_R).pb(8).text_size(11).text_color(this.rulesNote.ok ? t.working : t.blocked).child(this.rulesNote.text) : null;
    const busyLine = busy && !this.rulesRunning ? div().pl(14).pr(INSET_R).pb(8).text_size(11).text_color(t.dim).child(busyText(busy)) : null;
    if (r.broken) { // 읽을 수 없는 파일은 되돌리기만 된다(덮어써서 망가뜨리지 않는다)
      return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13).child(head).child(intro).child(status)
        .child(h_flex().pl(14).pr(INSET_R).pb(8).gap(8).items_center().flex_wrap()
          .child(div().text_size(11).text_color(t.muted).child("파일을 고친 뒤 새로고침하거나, 기본값으로 되돌리면 이 파일을 .bak 으로 옮깁니다."))
          .child(this.rulesAsk
            ? h_flex().gap(6).items_center().child(div().text_size(11).text_color(t.muted).child("되돌릴까요?"))
              .child(btn("rules-reset-yes", "되돌리기", (cx) => this.resetRules(cx), "danger"))
              .child(btn("rules-reset-no", "취소", (cx) => { this.rulesAsk = false; cx.notify(); }))
            : btn("rules-reset", "기본값으로 되돌리기", (cx) => { this.rulesAsk = true; cx.notify(); })))
        .when(Boolean(note), (el) => el.child(note)).when(Boolean(busyLine), (el) => el.child(busyLine));
    }
    const presetRow = h_flex().id("rules-presets").pl(14).pr(INSET_R).pb(8).gap(8).items_center().flex_wrap()
      .children(RULE_PRESETS.map((p) => {
        const on = this.preset === p.id;
        const el = div().id(`rules-preset-${p.id}`).h(26).px(10).rounded(6).flex().items_center().text_size(12).border_1()
          .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : t.muted).on_mouse_down("left", stop).tooltip(p.hint);
        if (locked) return el.opacity(0.6).child(p.label);
        return el.cursor_pointer().hover((x) => x.bg(t.hover)).on_click((_e, cx) => this.pickPreset(p.id, cx)).child(p.label);
      }));
    const presetHint = RULE_PRESETS.find((p) => p.id === this.preset)?.hint ?? "";
    const form = v_flex().id("rules-form").flex_1().min_h(0).pl(14).pr(INSET_R).pb(10).gap(8).overflow_y_scrollbar().mode("always")
      .children(RULE_FIELDS.map((f) => v_flex().id(`rules-field-${f.id}`).gap(3)
        .child(div().text_size(12).text_color(t.foreground).child(f.label))
        .child(this.textInput(t, this.ruleInputs[f.id]))
        .child(div().text_size(11).text_color(t.dim).child(f.id === "arrangeScript" && r.fields?.arrangeScript !== undefined && this.ruleInputs[f.id]?.value?.().trim()
          ? `${f.hint}. ${r.arrangeScriptExists ? "지금 이 경로의 파일이 있습니다" : "지금 이 경로의 파일은 없습니다"}` : f.hint))));
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13).child(head).child(intro).child(status)
      .child(div().pl(14).pr(INSET_R).pb(4).text_size(12).text_color(t.foreground).child("규칙 고르기"))
      .child(presetRow)
      .child(div().pl(14).pr(INSET_R).pb(8).text_size(11).text_color(t.dim).child(`${presetHint}. 바꾸면 아래 칸이 그 규칙의 기본값으로 채워집니다. 기본값과 같은 칸은 파일에 적지 않습니다.`))
      .child(form)
      .child(h_flex().pl(14).pr(INSET_R).py(8).gap(8).items_center().flex_wrap().flex_none()
        .child(btn("rules-save", this.rulesRunning ? "저장하는 중…" : "저장", (cx) => this.saveRules(cx), "primary"))
        .child(this.rulesAsk
          ? h_flex().gap(6).items_center().child(div().text_size(11).text_color(t.muted).child("프로필 파일을 .bak 으로 옮길까요?"))
            .child(btn("rules-reset-yes", "되돌리기", (cx) => this.resetRules(cx), "danger"))
            .child(btn("rules-reset-no", "취소", (cx) => { this.rulesAsk = false; cx.notify(); }))
          : r.exists ? btn("rules-reset", "기본값으로 되돌리기", (cx) => { this.rulesAsk = true; cx.notify(); }) : div())
        .when(Boolean(busyLine), (el) => el.child(busyLine)))
      .when(Boolean(note), (el) => el.child(note));
  }

  // ---- 에이전트 CLI 칸 ----
  // agent-cli.cjs를 돌려 마지막 줄의 JSON을 돌려준다. settings 폴더의 사본(설치기가 함께 복사)을 먼저, 없으면 inbox의 것을 쓴다.
  async runCli(args) {
    const home = String(appHome() ?? "");
    let why = "";
    for (const dir of ["settings", "inbox"]) {
      try {
        const r = await exec("node", [`${home}/mods/${dir}/agent-cli.cjs`, ...args], { timeout: 20000 });
        const out = JSON.parse(String(r?.stdout ?? "").trim().split("\n").pop());
        if (out && typeof out === "object") return out;
      } catch (e) { why = String(e?.message ?? e).slice(0, 120); }
    }
    return { ok: false, error: `에이전트 CLI 도우미(agent-cli.cjs)를 돌리지 못했습니다(node와 settings 모드 설치를 확인하세요)${why ? `: ${why}` : ""}` };
  }

  loadCli(cx) {
    Promise.all([this.runCli(["get"]), this.runCli(["kinds"])]).then(([g, k]) => {
      if (g.ok === false) this.cliNote = { ok: false, text: g.error };
      else this.cli = g;
      if (k.ok !== false) this.cliKinds = k;
      cx.notify();
    });
  }

  // 한 칸을 고르면 바로 저장한다. 프로그램을 바꾸면 도우미가 모델·노력·권한을 기본값으로 되돌린다.
  saveCli(role, field, value, cx) {
    if (this.cliRunning) return;
    this.cliRunning = true;
    this.cliNote = null;
    cx.notify();
    this.runCli(["set", JSON.stringify({ [role]: { [field]: value } })]).then((s) => {
      if (s.saved) { this.cli = s; this.cliNote = { ok: true, text: role === "reviewer" ? "저장했습니다. 코디네이터가 다음에 맡기는 리뷰부터 적용됩니다." : "저장했습니다. 다음에 켜거나 다시 시작하는 코디네이터·워커부터 적용됩니다(이미 도는 세션은 그대로입니다)." }; }
      else this.cliNote = { ok: false, text: `저장하지 못했습니다: ${String(s.error ?? "").slice(0, 200)}` };
    }).finally(() => { this.cliRunning = false; cx.notify(); });
  }

  // gh-accounts·schedules와 같은 드롭다운: 트리거(현재 값 + 쉐브론) → 눌러 목록 → 고르면 닫힘.
  dropdown(t, id, { items, value, onPick, menuW = 220, w = 150 }) {
    const busy = this.cliRunning;
    const open = this.dd === id && !busy;
    const cur = items.find((i) => i.value === value);
    const trigger = h_flex().id(`${id}-btn`).w(w).flex_none().h(26).px(8).gap(6).items_center().rounded(6).border(1)
      .border_color(open ? t.accent : t.input).bg(t.background).text_size(12).cursor_pointer()
      .when(busy, (e) => e.opacity(0.5))
      .child(div().flex_1().min_w(0).truncate().text_color(cur ? t.foreground : t.dim).child(cur ? cur.label : String(value || "")))
      .child(svg(ICON("chevron-down")).size(11).flex_none().text_color(t.dim));
    const rows = items.map((it, i) => {
      const on = it.value === value;
      return h_flex().id(`${id}-i${i}`).flex_none().min_h(28).px(8).gap(8).items_center().rounded(5).cursor_pointer()
        .text_size(12.5).text_color(t.foreground).hover((s) => s.bg(t.hover)).when(on, (e) => e.bg(t.selected)).on_mouse_down("left", stop)
        .on_click((_e, cx) => { this.dd = null; kbHold(Boolean(this.focusKey)); if (it.value !== value) onPick(it.value, cx); else cx.notify(); })
        .child(div().w(14).flex_none().flex().items_center().when(on, (e) => e.child(svg(ICON("check")).size(12))))
        .child(div().flex_1().min_w(0).truncate().child(it.label))
        .when(Boolean(it.hint), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(it.hint)));
    });
    const content = v_flex().id(`${id}-menu`).w(menuW).max_h(320).overflow_y_scrollbar().p(4).gap(1).rounded(8).border(1).border_color(t.border)
      .bg(t.popover ?? t.raised).shadow_lg().children(rows);
    // 창 끌기를 막는 stop 은 트리거가 아니라 바깥에 둔다: 트리거에서 멈추면 Popover 가 누름을 못 받아 열리지 않는다.
    return div().flex_none().on_mouse_down("left", stop).child(Popover.new(`${id}-pop`).anchor("top_right").open(open)
      .on_open_change((o, cx) => { if (busy) return; this.dd = o ? id : this.dd === id ? null : this.dd; kbHold(Boolean(this.dd || this.focusKey)); cx.notify(); })
      .trigger(trigger).content(content));
  }

  // 한 역할의 줄: 프로그램·모델·노력(그 CLI에 없으면 숨김)·권한 드롭다운과, 고른 CLI에 없는 기능 한 줄.
  cliRow(t, role) {
    const saved = this.cli?.store?.[role.id] ?? {};
    const eff = this.cli?.effective?.[role.id] ?? {};
    const kinds = this.cliKinds?.kinds ?? [];
    const kind = kinds.find((k) => k.id === eff.program) ?? null;
    const pick = (field) => (v, cx) => this.saveCli(role.id, field, v, cx);
    const dflt = (v) => (v ? `기본 (${v})` : "기본");
    const auto = role.id === "reviewer" && !eff.program;
    const programs = [...(role.id === "reviewer" ? [{ value: "", label: REVIEWER_AUTO }] : []), ...kinds.map((k) => ({ value: k.id, label: k.label, hint: k.assumed?.length ? "추정 포함" : "" }))];
    const models = [{ value: "", label: dflt(saved.model ? "" : eff.model) },
      ...(kind?.models ?? []).map((m) => ({ value: m, label: kind?.modelNames?.[m] ?? m, hint: kind?.modelNames?.[m] && kind.modelNames[m] !== m ? m : "" }))];
    if (saved.model && !models.some((m) => m.value === saved.model)) models.push({ value: saved.model, label: saved.model, hint: "지금 값" });
    const efforts = [{ value: "", label: dflt(saved.effort ? "" : eff.effort) }, ...(kind?.efforts ?? []).map((e) => ({ value: e, label: e }))];
    const perms = [{ value: "", label: "기본 (플래그 없음)" }, ...(kind?.permModes ?? []).map((p) => ({ value: p, label: p, hint: p === kind.autoPerm ? "자동 승인" : "" }))];
    const field = (label, el) => v_flex().gap(3).child(div().text_size(11).text_color(t.muted).child(label)).child(el);
    const lacks = cliLacks(kind?.caps);
    const tplOnly = role.id === "worker" && eff.program === "claude"; // agent-launch.cjs launchChoice: a Claude worker takes the template's model/effort/perm
    const fields = !tplOnly && !auto;
    return v_flex().id(`cli-${role.id}`).ml(14).mr(INSET_R).mb(8).px(10).py(8).gap(6).rounded(6).bg(t.chrome).border_1().border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(role.label))
        .child(div().text_size(11).text_color(t.dim).child(role.hint)))
      .child(h_flex().gap(10).items_end().flex_wrap()
        .child(field("프로그램", this.dropdown(t, `cli-${role.id}-program`, { items: programs, value: eff.program, onPick: pick("program"), w: auto ? 190 : 120 })))
        .when(fields, (el) => el.child(field("모델", this.dropdown(t, `cli-${role.id}-model`, { items: models, value: saved.model ?? "", onPick: pick("model"), w: 170, menuW: 260 }))))
        .when(fields && Boolean(kind?.efforts?.length), (el) => el.child(field("노력", this.dropdown(t, `cli-${role.id}-effort`, { items: efforts, value: saved.effort ?? "", onPick: pick("effort"), w: 120 }))))
        .when(fields, (el) => el.child(field("권한", this.dropdown(t, `cli-${role.id}-perm`, { items: perms, value: saved.perm ?? "", onPick: pick("perm"), w: 150 }))))
        .when(tplOnly, (el) => el.child(div().pb(5).text_size(11).text_color(t.dim).child("Claude 워커는 에이전트 템플릿 값을 씀"))))
      .when(lacks.length > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(`${kind?.label ?? ""}: ${lacks.join(", ")} 없음`)));
  }

  agentCliBody(t) {
    const head = h_flex().h(38).px(14).flex_none().items_center().gap(8)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("에이전트 CLI"))
      .child(div().id("cli-refresh").p(3).rounded(5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
        .on_click((_e, cx) => { this.cli = null; this.loadCli(cx); cx.notify(); }).tooltip("새로고침").child(div().text_size(14).child("↻")));
    const intro = div().pl(14).pr(INSET_R).pb(8).text_size(12).text_color(t.dim)
      .child("코디네이터와 스레드(워커)를 어느 CLI(Claude Code·Codex CLI·Antigravity CLI)로 띄울지, 리뷰를 어느 CLI에 맡길지 정하는 모든 채널의 기본값입니다. 채널마다 다르게 하려면 받은함에서 그 채널의 편집을 누릅니다. 고르면 바로 저장되고(agent-cli.json), 다음에 켜거나 다시 시작하는 세션부터 따릅니다.");
    const note = this.cliNote ? div().pl(14).pr(INSET_R).pb(8).text_size(11).text_color(this.cliNote.ok ? t.working : t.blocked).child(this.cliNote.text) : null;
    if (!this.cli || !this.cliKinds) {
      return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13).child(head).child(intro)
        .child(div().pl(14).pr(INSET_R).text_size(12).text_color(this.cliNote ? t.blocked : t.muted).child(this.cliNote?.text ?? "설정을 읽는 중…"));
    }
    const own = Object.keys(this.cli.store?.channels ?? {}).length; // channels with their own choice (set in the inbox's channel 편집)
    const file = div().pl(14).pr(INSET_R).pb(8).text_size(11).text_color(t.muted).child(`설정 파일: ${this.cli.file} · ${this.cli.exists ? "있음" : "없음(모두 Claude 기본값)"}${own ? ` · 따로 정한 채널 ${own}개` : ""}`);
    const assumed = div().pl(14).pr(INSET_R).pb(8).text_size(11).text_color(t.dim)
      .child("Codex·Antigravity의 일부 값(종료 명령, 스킬 줄, 자동 승인 플래그 등)은 추정(실측 전)입니다. 목록은 docs/multi-agent.md에 있습니다.");
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13).child(head)
      .child(v_flex().id("cli-scroll").flex_1().min_h(0).overflow_y_scrollbar().mode("always")
        .child(intro).child(file).children(CLI_ROLES.map((r) => this.cliRow(t, r))).when(Boolean(note), (el) => el.child(note)).child(assumed));
  }

  // 대화 글자 크기 칸: Herdr 글자 크기를 따르거나(기본) 10~24px로 정한다. 값은 공유 값(FONT_KEY)이 쥐고 있어 이 창은 상태를 따로 두지 않는다.
  fontBody(t) {
    const st = (() => { try { return settings(); } catch { return null; } })();
    const over = fontOverride(shared(FONT_KEY));
    const herdr = this.herdrFont();
    const px = Math.round(FONT_BASE * fontScale(st, over) * 10) / 10; // inbox가 지금 쓰는 크기(13px 기준 글자에 곱하는 값 × 13)
    const pill = (id, label, on, fn, tip) => div().id(id).h(26).px(10).rounded(6).flex().items_center().text_size(12).border_1()
      .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : t.muted).on_mouse_down("left", stop).tooltip(tip)
      .cursor_pointer().hover((x) => x.bg(t.hover)).on_click((_e, cx) => fn(cx)).child(label);
    const step = (id, label, d, ok) => {
      const el = div().id(id).flex_none().w(28).h(26).rounded(6).flex().items_center().justify_center().text_size(14).bg(t.raised).on_mouse_down("left", stop);
      if (!ok) return el.opacity(0.4).text_color(t.dim).child(label);
      return el.cursor_pointer().text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.setFont(over + d, cx)).child(label);
    };
    const head = h_flex().h(38).px(14).flex_none().items_center().child(div().text_size(15).font_semibold().text_color(t.foreground).child("대화 글자 크기"));
    const intro = div().pl(14).pr(INSET_R).pb(8).text_size(12).text_color(t.dim)
      .child("대화(워커 결과 보고 패널)의 글자 크기입니다. 기본은 Herdr 글자 크기를 따라가고, 따로 정하면 Herdr 글자 크기와 상관없이 그 크기로 보입니다.");
    const status = v_flex().id("font-status").ml(14).mr(INSET_R).mb(8).px(10).py(8).gap(3).rounded(6).bg(t.chrome).border_1().border_color(t.border)
      .child(div().text_size(12).text_color(t.foreground).child(`대화 글자 크기: ${px}px (${over === null ? "Herdr 글자 크기를 따르는 중" : "직접 정한 크기"})`))
      .child(div().text_size(11).text_color(t.muted).child(`지금 Herdr 글자 크기: ${herdr === null ? "알 수 없음" : `${herdr}px`}`));
    const modes = h_flex().id("font-modes").pl(14).pr(INSET_R).pb(8).gap(8).items_center().flex_wrap()
      .child(pill("font-follow", "Herdr 글자 크기 따르기", over === null, (cx) => this.setFont(null, cx), "대화 화면이 Herdr 글자 크기를 그대로 따릅니다(기본)"))
      .child(pill("font-fixed", "대화만 따로 정하기", over !== null, (cx) => this.setFont(over ?? Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(px))), cx), `Herdr 글자 크기와 상관없이 ${FONT_MIN}~${FONT_MAX}px로 정합니다`));
    const stepper = over === null ? null : h_flex().id("font-stepper").pl(14).pr(INSET_R).pb(8).gap(8).items_center()
      .child(step("font-minus", "−", -1, over > FONT_MIN))
      .child(div().id("font-value").min_w(56).flex().justify_center().text_size(13).text_color(t.foreground).child(`${over}px`))
      .child(step("font-plus", "+", 1, over < FONT_MAX))
      .child(div().text_size(11).text_color(t.dim).child(`${FONT_MIN}~${FONT_MAX}px`));
    const sample = v_flex().id("font-sample").ml(14).mr(INSET_R).mb(8).px(10).py(10).gap(4).rounded(6).bg(t.raised).border_1().border_color(t.border)
      .child(div().text_size(11).text_color(t.dim).child(`미리보기 (${px}px)`))
      .child(div().text_size(px).text_color(t.foreground).child(FONT_SAMPLE));
    const note = div().pl(14).pr(INSET_R).pb(8).text_size(11).text_color(t.dim)
      .child("고르면 바로 적용됩니다. 열려 있는 대화 화면은 몇 초 안에 바뀌고 다시 시작할 필요가 없습니다. 값은 Herdr가 저장해 다시 시작해도 남습니다. 이 크기는 대화 화면에만 적용되고 Herdr 자체 글자 크기는 바뀌지 않습니다.");
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13).child(head).child(intro).child(status).child(modes)
      .when(Boolean(stepper), (el) => el.child(stepper)).child(sample).child(note);
  }

  // 리소스 모니터 칸: 갱신 간격을 고른다. 값은 공유 값(REFRESH_KEY)이 쥐고, 상태 줄은 다음 갱신 때 새 간격을 따른다.
  resourcesBody(t) {
    const cur = refreshSec(shared(REFRESH_KEY));
    const on = this.installed?.["resource-monitor"];
    const pill = (sec) => {
      const sel = sec === cur;
      return div().id(`res-refresh-${sec}`).h(26).px(12).rounded(6).flex().items_center().text_size(12).border_1()
        .border_color(sel ? t.accent : t.border).bg(sel ? t.selected : t.raised).text_color(sel ? t.foreground : t.muted).on_mouse_down("left", stop)
        .cursor_pointer().hover((x) => x.bg(t.hover)).on_click((_e, cx) => { try { setShared(REFRESH_KEY, sec); } catch {} cx.notify(); })
        .child(`${sec}초${sec === REFRESH_DEFAULT ? " (기본)" : ""}`);
    };
    const head = h_flex().h(38).px(14).flex_none().items_center().child(div().text_size(15).font_semibold().text_color(t.foreground).child("리소스 모니터"));
    const intro = div().pl(14).pr(INSET_R).pb(8).text_size(12).text_color(t.dim)
      .child("아래 상태 줄 오른쪽에 Herdr와 모든 터미널이 쓰는 CPU·메모리 합계를 PC 전체 대비로 보여 줍니다. 누르면 프로젝트별 AI 세션으로 펼쳐 봅니다. 값은 ps로 읽기만 하고 세션에는 아무것도 보내지 않습니다.");
    const status = div().id("res-status").ml(14).mr(INSET_R).mb(8).px(10).py(8).rounded(6).bg(t.chrome).border_1().border_color(t.border).text_size(12)
      .text_color(on === false ? t.muted : t.foreground)
      .child(on === undefined ? "설치 여부를 읽는 중" : on ? `설치됨 · ${cur}초마다 갱신` : "설치돼 있지 않습니다. `모드` 칸에서 resource-monitor를 설치하면 상태 줄에 나타납니다.");
    const pills = h_flex().id("res-refresh").pl(14).pr(INSET_R).pb(8).gap(8).items_center().flex_wrap()
      .child(div().text_size(12).text_color(t.muted).child("갱신 간격"));
    for (const sec of REFRESH_CHOICES) pills.child(pill(sec));
    const note = div().pl(14).pr(INSET_R).pb(8).text_size(11).text_color(t.dim)
      .child("고르면 바로 적용됩니다(다음 갱신부터). 간격이 길수록 모니터 자체의 부담이 줄어듭니다. 값은 Herdr가 저장해 다시 시작해도 남습니다.");
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13).child(head).child(intro).child(status).child(pills).child(note);
  }

  // ---- 갱신 칸 ----
  async runUpdate(args) {
    const home = String(appHome() ?? "");
    try {
      const r = await exec("node", [`${home}/mods/settings/update.cjs`, ...args, "--home", home], { timeout: 60000 });
      const out = JSON.parse(String(r?.stdout ?? "").trim().split("\n").pop());
      if (out && typeof out === "object") return out;
    } catch (e) { return { ok: false, error: `갱신 도우미(update.cjs)를 돌리지 못했습니다(node와 settings 모드 설치를 확인하세요): ${String(e?.message ?? e).slice(0, 120)}` }; }
    return { ok: false, error: "갱신 도우미가 알아볼 수 없는 답을 냈습니다" };
  }

  applyUpdate(out, fresh) {
    if (!out || out.ok === false && !out.config) { this.upNote = { ok: false, text: out?.error ?? "읽지 못했습니다" }; return; }
    this.up = out;
    if (fresh) for (const f of UPDATE_FIELDS) { try { this.upInputs[f.id]?.set_value(String(out.saved?.[f.id] ?? out.config?.[f.id] ?? "")); } catch {} }
  }

  loadUpdate(cx, fresh = false) {
    this.runUpdate(["show"]).then((out) => { this.applyUpdate(out, fresh); return this.readUpdateLog(); }).finally(() => cx.notify());
  }

  async readUpdateLog() {
    try { this.upLog = String((await readTextFile(`${String(appHome() ?? "")}/${UPDATE_DIR}/update.log`)) ?? ""); } catch {}
  }

  // 도는 동안(또는 막 시작한 뒤) 상태 파일과 로그를 읽는다. 쉬는 동안에는 아무것도 읽지 않는다.
  pollUpdate(cx) {
    const st = this.up?.state;
    if (!this.upWatch && !updateRunning(st)) return;
    const home = String(appHome() ?? "");
    Promise.all([readTextFile(`${home}/${UPDATE_DIR}/update-state.json`).catch(() => null), this.readUpdateLog()]).then(([text]) => {
      let next = null;
      try { next = JSON.parse(String(text ?? "")); } catch {}
      if (next && this.up) this.up = { ...this.up, state: next };
      const run = updateRunning(next);
      if (run) this.upWatch = 0;
      else if (this.upWatch && Date.now() - this.upWatch < 10000) { cx.notify(); return; } // start가 상태를 쓰기 전
      else {
        this.upWatch = 0;
        setBusy(null);
        if (next?.run?.phase === "done") this.upNote = { ok: true, text: next.steps?.some((x) => x.state === "user") ? "끝났습니다. 모드를 새로 설치했으니 Herdr를 다시 시작하세요." : "끝났습니다." };
        else if (next?.run?.phase === "fail") this.upNote = { ok: false, text: "끝났지만 실패한 단계가 있습니다. 아래 단계와 로그를 보세요." };
        else if (next?.run?.phase === "ask") this.upNote = null;
      }
      cx.notify();
    });
  }

  startUpdate(cx, flags = []) {
    if (busyNow() || updateRunning(this.up?.state)) return;
    this.upNote = null;
    this.upWatch = Date.now();
    setBusy({ name: "규칙·모드", action: "update", at: Date.now() });
    cx.notify();
    this.runUpdate(["start", ...flags]).then((out) => {
      if (out.ok === false) { this.upWatch = 0; setBusy(null); this.upNote = { ok: false, text: out.error }; }
    }).finally(() => cx.notify());
  }

  skipRestart(cx) {
    this.runUpdate(["skip"]).then((out) => {
      if (out.ok === false) this.upNote = { ok: false, text: out.error };
      else if (this.up && out.state) this.up = { ...this.up, state: out.state };
    }).finally(() => cx.notify());
  }

  saveUpdateConfig(cx) {
    const patch = {};
    for (const f of UPDATE_FIELDS) patch[f.id] = String(this.upInputs[f.id]?.value?.() ?? "").trim();
    this.runUpdate(["config", encodeURIComponent(JSON.stringify(patch))]).then((out) => {
      this.applyUpdate(out, out.saved === true);
      this.upNote = out.saved ? { ok: true, text: "저장했습니다. 비운 칸은 기본값을 씁니다." } : { ok: false, text: `저장하지 못했습니다: ${String(out.error ?? "").slice(0, 160)}` };
    }).finally(() => cx.notify());
  }

  updateBody(t) {
    const up = this.up;
    const st = up?.state;
    const running = updateRunning(st) || Boolean(this.upWatch);
    const ask = st?.run?.phase === "ask" ? st.ask : null;
    const locked = running || Boolean(busyNow() && !running);
    const btn = (id, label, fn, tone, off = locked) => {
      const el = div().id(id).flex_none().h(24).px(10).rounded(5).flex().items_center().text_size(12)
        .bg(tone === "danger" ? t.blocked : tone === "primary" ? t.accent : t.raised).text_color(tone ? t.foreground : t.muted).on_mouse_down("left", stop);
      if (off) return el.opacity(0.5).child(label);
      return el.cursor_pointer().hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => fn(cx)).child(label);
    };
    const head = h_flex().h(38).px(14).flex_none().items_center().gap(8)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("갱신"))
      .child(div().id("update-refresh").p(3).rounded(5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
        .on_click((_e, cx) => { this.loadUpdate(cx, true); cx.notify(); }).tooltip("새로고침").child(div().text_size(14).child("↻")));
    const intro = div().pl(14).pr(INSET_R).pb(8).text_size(12).text_color(t.dim)
      .child("규칙 저장소를 main으로 받아 setup.sh(전역 규칙·스킬·훅)를 돌리고, 모드를 정한 브랜치로 설치하고, 폰 앱(relay)·bridge가 바뀌었으면 다시 배포하고, 규칙이 바뀌었으면 도는 코디네이터를 다시 시작(/exit → 같은 원격 이름으로 실행 → /coordinator resume)합니다. 바뀐 단계만 돌립니다.");
    if (!up) {
      return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13).child(head).child(intro)
        .child(div().pl(14).pr(INSET_R).text_size(12).text_color(this.upNote ? t.blocked : t.muted).child(this.upNote?.text ?? "읽는 중…"));
    }
    const actions = h_flex().id("update-actions").pl(14).pr(INSET_R).pb(8).gap(8).items_center().flex_wrap()
      .child(btn("update-run", running ? "갱신하는 중…" : "모두 갱신", (cx) => this.startUpdate(cx), "primary", locked || Boolean(ask)))
      .child(btn("update-force", "바뀐 것 없어도 모두 다시", (cx) => this.startUpdate(cx, ["--force"]), null, locked || Boolean(ask)))
      .when(Boolean(busyNow()) && !running, (el) => el.child(div().text_size(11).text_color(t.dim).child(busyText(busyNow()))));
    const color = (s) => (s === "done" ? t.working : s === "fail" ? t.blocked : s === "ask" || s === "user" ? t.accent : s === "run" ? t.foreground : t.dim);
    const steps = v_flex().id("update-steps").ml(14).mr(INSET_R).mb(8).px(10).py(8).gap(4).rounded(6).bg(t.chrome).border_1().border_color(t.border)
      .children((st?.steps ?? []).map((x) => h_flex().id(`update-step-${x.id}`).gap(8).items_start()
        .child(div().flex_none().w(14).text_size(12).text_color(color(x.state)).child(UPDATE_MARK[x.state] ?? "·"))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().text_size(12).text_color(x.state === "todo" || x.state === "skip" ? t.muted : t.foreground).child(x.label))
          .when(Boolean(x.note), (el) => el.child(div().text_size(11).text_color(x.state === "fail" ? t.blocked : t.dim).child(x.note))))));
    const askBox = !ask ? null : v_flex().id("update-ask").ml(14).mr(INSET_R).mb(8).px(10).py(8).gap(6).rounded(6).bg(t.raised).border_1().border_color(t.accent)
      .child(div().text_size(12).text_color(t.foreground).child(`일하는 중인 세션이 있습니다: ${[...(ask.coords ?? []), ...(ask.workers ?? [])].join(", ")}. 코디네이터(${(ask.all ?? []).join(", ")})를 지금 다시 시작할까요?`))
      .child(div().text_size(11).text_color(t.muted).child("코디네이터가 일하는 중이면 하던 턴을 Esc로 멈춘 뒤 종료합니다. 워커는 그대로 두지만, 다시 시작하는 동안 워커 보고는 새 코디네이터가 받습니다."))
      .child(h_flex().gap(6).items_center()
        .child(btn("update-ask-yes", "지금 다시 시작", (cx) => this.startUpdate(cx, ["--only", "restart", "--confirmed"]), "primary", running))
        .child(btn("update-ask-no", "이번엔 건너뛰기", (cx) => this.skipRestart(cx), null, running)));
    const note = this.upNote ? div().pl(14).pr(INSET_R).pb(8).text_size(11).text_color(this.upNote.ok ? t.working : t.blocked).child(this.upNote.text) : null;
    const lines = String(this.upLog ?? "").split("\n").filter((l) => l.trim()).slice(-UPDATE_LOG_LINES);
    const log = v_flex().id("update-log").ml(14).mr(INSET_R).mb(8).px(10).py(8).gap(1).rounded(6).bg(t.background).border_1().border_color(t.border).max_h(220).overflow_y_scrollbar()
      .child(div().text_size(11).text_color(t.dim).child(lines.length ? `로그 (마지막 ${lines.length}줄, 전체: ${up.files?.log ?? "update.log"})` : "로그 없음"))
      .children(lines.map((l) => div().text_size(10.5).text_color(t.muted).child(l.slice(0, 300))));
    const form = v_flex().id("update-form").pl(14).pr(INSET_R).pb(8).gap(8)
      .child(div().text_size(12).text_color(t.foreground).child("폴더와 브랜치"))
      .children(UPDATE_FIELDS.map((f) => v_flex().id(`update-field-${f.id}`).gap(3)
        .child(div().text_size(12).text_color(t.foreground).child(f.label))
        .child(this.textInput(t, this.upInputs[f.id]))
        .child(div().text_size(11).text_color(t.dim).child(`${f.hint}. 비우면 ${up.defaults?.[f.id] || "알 수 없음"}`))))
      .child(h_flex().gap(8).items_center().child(btn("update-save", "저장", (cx) => this.saveUpdateConfig(cx), null, running)));
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13).child(head)
      .child(v_flex().id("update-scroll").flex_1().min_h(0).overflow_y_scrollbar().mode("always")
        .child(intro).child(actions).when(Boolean(note), (el) => el.child(note)).when(Boolean(askBox), (el) => el.child(askBox)).child(steps).child(log).child(form));
  }

  render(cx) {
    const t = theme();
    if (this.part === "mods") { // 다른 창이 돌리던 설치기가 끝나면 목록을 다시 읽는다
      const b = busyNow();
      if (this.wasBusy && !b && cx) this.load(cx);
      this.wasBusy = Boolean(b);
    }
    if (this.part === "bar") return this.bar(t);
    if (this.part === "nav") return this.nav(t);
    if (this.part === "pad") return div().size_full().bg(t.chrome);
    if (this.part === "rules") return this.rulesBody(t);
    if (this.part === "fontsize") return this.fontBody(t);
    if (this.part === "agentcli") return this.agentCliBody(t);
    if (this.part === "resources") return this.resourcesBody(t);
    if (this.part === "update") return this.updateBody(t);
    return this.modsBody(t);
  }
}
