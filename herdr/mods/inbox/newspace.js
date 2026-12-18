// "새 스페이스" 버튼(코디네이터 목록 맨 위)의 순수 부분. Herdr 모듈을 불러오지 않아 테스트가 바로 불러 쓴다.
// 폴더 선택창은 macOS의 osascript만 쓴다(다른 OS에는 버튼을 보이지 않는다). 취소하면 osascript가 0이 아닌 코드로 끝난다.
export const PICK_FOLDER = ["-e", 'POSIX path of (choose folder with prompt "새 스페이스로 열 저장소 폴더를 고르세요")'];
// 코디네이터(PO 허브 터미널, role=po)가 쓰는 모델과 노력 수준: agent-playbook MODEL_ASSIGNMENT의 PO/코디네이터 행을 따른다. 모델이 바뀌면 여기와
// inbox.cjs/main.js의 MEDIATOR_MODEL·MEDIATOR_EFFORT를 함께 고친다(테스트가 둘이 같은지 확인한다). 플래그 없이 시작하면 계정 기본 모델로 뜬다.
export const MEDIATOR_CLAUDE = { model: "claude-sonnet-5-5", effort: "medium" };
// osascript 결과(exec 결과)에서 space.new 인자를 만든다. 취소·빈 출력이면 null. PO는 기존 `po` 실행 파일처럼 원격 제어를 켜고 /PO로 시작한다.
export function newSpaceArgs(r, task = "/PO", hub = "코디네이터", launch = null) {
  if (!r || r.code !== 0) return null;
  return reopenSpaceArgs(String(r.stdout ?? ""), task, hub, launch);
}
// #192: the same space.new args for a known folder path (an off room's folder, no picker). Null for an empty or non-absolute path.
// #297: `task` is the 코디네이터 start line (main.js medLine: "/PO" with the private skill, else the bundled rules line).
// `hub` names the tab and the Remote Control session ("코디네이터 · <folder>").
// `launch` = agent-cli.cjs launch's answer ({argv, remoteFlag}): the coordinator's chosen agent CLI; the Remote Control name is added only where it has the flag.
export function reopenSpaceArgs(folder, task = "/PO", hub = "코디네이터", launch = null) {
  const path = String(folder ?? "").trim().replace(/[\\/]+$/, "");
  const name = path.split(/[\\/]/).filter(Boolean).pop();
  if (!/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(path) || !name) return null; // "/x", "C:\x", "C:/x" or "\\server\x"
  const tab = `${hub} · ${name}`;
  const own = Array.isArray(launch?.argv) && launch.argv.length && launch.argv.every((a) => typeof a === "string" && a) ? launch.argv : null;
  const argv = own ? [...own, ...(typeof launch.remoteFlag === "string" && launch.remoteFlag ? [launch.remoteFlag, tab] : [])] : ["claude", "--model", MEDIATOR_CLAUDE.model, "--effort", MEDIATOR_CLAUDE.effort, "--remote-control", tab];
  return { name, folder: path, tab, argv, task: String(task || "/PO") };
}
// #206: the same args started on a Claude account: with `dir` (a folder claudeAcctDir accepted: <home>/.claude-accounts/<id>) the argv becomes
// ["env", "CLAUDE_CONFIG_DIR=<dir>", "claude", ...]. Herdr runs argv as words under `zsh -lic '"$@"; exec "$0" -li'` (each token is one word,
// no shell parsing, so no `X=1 claude`); env sets the variable and execs claude, which becomes the foreground process (checked with tab.new).
// Without a dir (default account) the args are returned as they are. `name` = the variable (CODEX_HOME for a Codex account folder); none = no account.
export function withAccount(args, dir, name = "CLAUDE_CONFIG_DIR") {
  if (!args || !name || typeof dir !== "string" || !dir || /[\x00-\x1f\x7f]/.test(dir) || !/^(\/|[A-Za-z]:[\\/])/.test(dir)) return args;
  return { ...args, argv: ["env", `${name}=${dir}`, ...args.argv] };
}
