# 여러 에이전트 CLI (Claude Code · Codex CLI · Antigravity CLI)

Herdr 모드는 처음에 Claude Code만 생각하고 만들었습니다. 이제 코디네이터·워커 터미널에서 Codex CLI와 Antigravity CLI(명령 `agy`)도 씁니다.
Gemini CLI는 2026-06-18에 개인 계정 사용이 끝나 Antigravity CLI로 바꿨습니다.
CLI마다 다른 점(시작 명령, 훅 파일과 이벤트, 훅 입력 필드, 대화 기록 형식, 슬래시 줄)은 한 파일, `herdr/agent-kinds/agent-kinds.cjs`만 압니다.
다른 도우미는 `claude`를 직접 쓰지 않고 이 파일에 묻습니다.

[Herdr 모드 안내로 돌아가기](../herdr/README.md)

## CLI별로 되는 것

`KINDS.<id>.caps` 값 그대로입니다.

| 기능 | Claude | Codex | Antigravity |
|---|---|---|---|
| 대화 패널에 프롬프트·답 올리기(훅) | 됨 | 됨 | 됨(답은 대화 기록 끝에서 읽음, 추정) |
| 서브에이전트 줄(`subagents`) | 됨(작업 이름까지) | 됨(종류만) | 안 됨(서브에이전트 이벤트가 없음. 서브에이전트 대화의 턴은 버림) |
| 모델 배지(`model`) | 됨(대화 기록에서 읽음, 강도 포함) | 됨(훅이 알려 준 모델 이름. `transcript_path`가 null이어도 기록함) | 됨(훅 입력의 `modelName`) |
| 비용 합계(`cost`) | 됨 | 안 됨 | 안 됨 |
| 터미널에 붙인 그림(`images`) | 됨 | 안 됨 | 안 됨 |
| 사용률(`usage`) | 됨 | 안 됨 | 안 됨 |
| 원격 제어(`remoteControl`) | 됨 | 안 됨 | 안 됨 |
| 예약 패널 | 됨 | 됨 | 됨(모델은 `agy models` 목록) |

- Codex·Antigravity의 대화 기록에서 모델·비용·그림은 찾지 않습니다. 그런 코드는 이런 세션을 조용히 건너뜁니다. Antigravity는 Stop 훅에 답 글이 없어서, 훅이 `transcript.jsonl` 끝부분에서 마지막 모델 답만 읽습니다.
- 코디네이터 시작 줄은 Claude·Antigravity가 `/coordinator`, Codex가 `$coordinator`입니다. Antigravity 스킬은 `~/.gemini/antigravity-cli/skills`, `~/.gemini/skills`, `~/.gemini/config/skills`, `~/.agents/skills` 순서로 `coordinator/SKILL.md`를 찾습니다. 대화 패널은 둘 다 코디네이터 시작으로 봅니다.
- 종료 줄은 Claude·Antigravity가 `/exit`, Codex가 `/quit`입니다. Antigravity 모델 이름은 `agy models`가 보여 주는 표시 이름(`Gemini 3.7 Flash (Low)`처럼 빈칸·괄호 포함)이고, 권한은 `--mode`(`accept-edits`, `auto`, `plan`)입니다.
- Work 패널은 세 CLI의 터미널을 모두 보여 줍니다. 맡은 이슈·폴더 신호는 Claude 대화 기록에서만 읽습니다.

## 훅 설치

훅 하나가 세 CLI의 이벤트를 받아 Claude 모양으로 바꾼 뒤 같은 처리(`inbox/po-hook.cjs`)를 돌립니다.

| CLI | 파일 | 이벤트 | 시간 제한 | 명령 |
|---|---|---|---|---|
| Claude | `~/.claude/settings.json` (`CLAUDE_CONFIG_DIR`) | Stop, UserPromptSubmit, SubagentStart, SubagentStop | 5초 | `node "<설정 폴더>/mods/inbox/po-hook.cjs"` |
| Codex | `~/.codex/hooks.json` (`CODEX_HOME`) | Stop, UserPromptSubmit, SubagentStart, SubagentStop | 5초 | `node "<설정 폴더>/mods/inbox/agent-hook.cjs" --agent codex` |
| Antigravity | `~/.gemini/config/hooks.json`(전역 훅 파일) | PreInvocation(첫 모델 호출만), Stop | 5초 | `node "<설정 폴더>/mods/inbox/agent-hook.cjs" --agent antigravity` |

- 설치 스크립트(`install.sh`, `install.ps1`)가 `inbox`를 설치할 때 Claude 훅을 넣고, `~/.codex`나 `~/.gemini/antigravity-cli` 폴더가 있으면 그 CLI의 훅도 넣습니다. 폴더가 없으면 파일을 만들지 않습니다. `--agent` 없이 돌 때 Codex·Antigravity 설정 파일이 깨져 있으면 경고만 찍고 종료 코드는 Claude 훅 결과만 따릅니다.
- Codex 훅은 언제나 기본 폴더 `~/.codex/hooks.json`에 넣습니다(`CODEX_HOME`이 `~/.codex-accounts/<id>`를 가리켜도). 계정 폴더의 `hooks.json`은 그 파일로 가는 링크이고, 훅을 넣은 뒤 Codex 계정 폴더 링크를 한 번 더 맞춥니다.
- 한 CLI만 넣거나 빼려면: `node herdr/install.cjs hook --home <설정 폴더> --agent codex` (`--remove`를 붙이면 뺍니다).
- `--remove`만 주면 세 CLI의 훅을 모두 뺍니다. 다른 훅은 그대로 두고, 바꾸기 전에 파일을 백업합니다.
- Antigravity 훅 파일은 `hooks` 감싸개 없이 훅 이름이 맨 위 키입니다. 우리 항목은 `herdr-inbox` 하나이고 다른 이름은 건드리지 않습니다.
- 훅은 언제나 아무것도 출력하지 않고 0으로 끝납니다. Codex는 Stop 훅의 일반 글자를 잘못된 출력으로 보고, Antigravity는 출력이 없으면 아무 결정도 하지 않은 것으로 봅니다.

### Codex: `/hooks`에서 한 번 신뢰하기

Codex는 직접 넣은 훅을 사람이 한 번 신뢰해야 돌립니다. 훅을 넣은 뒤 Codex를 열고 `/hooks`에서 이 훅을 신뢰로 표시하세요. 설치 스크립트도 같은 안내를 한 줄 찍습니다.

## 로그인과 계정

로그인·계정 칸은 설정 창의 `계정` 칸([gh-accounts](mods/gh-accounts.md))에 있습니다. Claude는 `claude-account.cjs`, 나머지는 `herdr/agent-account/agent-account.cjs`가 맡습니다. agent-account는 CLI마다 `SPECS`에 한 항목을 두므로, 다른 CLI는 항목 하나로 더합니다.

| CLI | 로그인 | 상태 | 로그아웃 | 여러 계정 | 새 세션에 넘기는 값 |
|---|---|---|---|---|---|
| Claude | `claude auth login --claudeai` | `claude auth status --json` | `claude auth logout` | 됨(`~/.claude-accounts/<id>`, 규칙) | `CLAUDE_CONFIG_DIR` |
| Codex | `codex login`(브라우저), `codex login --device-auth`(기기 코드) | `codex login status`(종료 코드) | `codex logout` | 됨(`~/.codex-accounts/<id>`, 같은 규칙, 저장 파일 `codex-accounts.json`) | `CODEX_HOME` |
| Antigravity | `agy login`(브라우저), `agy login --no-browser`(주소·코드 붙여 넣기) | `agy login --status`(종료 코드 0·1) | `agy logout` | 안 됨: 로그인이 컴퓨터에 하나(OS 키체인). `다른 계정으로` = 로그아웃 후 로그인 | 없음 |

- Codex 계정 폴더의 `config.toml`은 복사본이고 맨 위에 `cli_auth_credentials_store = "file"`이 있습니다. 계정마다 로그인이 그 폴더의 `auth.json`에만 남게 하려는 것입니다.
- 도구는 `auth.json`을 읽지 않고(있는지만 봅니다) 키체인도 건드리지 않습니다. Codex는 그래서 같은 계정 중복 검사를 하지 않습니다.
- Antigravity는 설정 폴더를 바꾸는 변수가 없어 세션마다 다른 계정을 줄 수 없습니다. 계정을 바꾸면 이미 열린 Antigravity 세션도 새 계정을 씁니다. API 키(`GEMINI_API_KEY`, 설정의 `modelProvider: gemini`)나 ADC(`AGY_ADC_AUTH=true`)를 쓰면 상태 줄에 그 방법이 나옵니다.

## 실측 결과(hc 0.1.x·agy 1.6.0·codex-cli 0.166.0, 2026-12-18)

- 훅 프로세스는 `HC_TERMINAL_ID`를 그대로 받습니다(Codex·Antigravity 둘 다).
- Antigravity: hc ls의 agent 값은 `antigravity`, hooks.json 훅은 신뢰 확인 없이 돕니다. 다른 hc 터미널(에이전트)이 보낸 글은 `<hc from="t…">…</hc>` 한 줄로 들어옵니다. `/coordinator`는 `~/.agents/skills/coordinator`를 부릅니다.
- Antigravity 훅: `invocationNum`은 턴마다 0부터 다시 셉니다. 서브에이전트는 `conversationId`가 다르고 `rootConversationId`가 부모입니다. Stop은 턴마다 한 번, `fullyIdle: true`로 왔습니다(배경 작업이 남은 경우는 아직 못 봄). 기록은 `brain/<id>/.system_generated/logs/transcript_full.jsonl`이고 답 줄은 `{"type":"PLANNER_RESPONSE","source":"MODEL","content":"…"}`입니다.
- `agy models`는 머리줄 `Fetching available models...` 뒤에 `<id>\t<표시 이름>`을 찍습니다. `--model`은 둘 다 받고, 훅의 `modelName`은 id입니다. `--effort`는 low·medium·high·xhigh·max입니다.
- `--mode auto`(이제 agy 기본값)도 다른 터미널을 건드리는 명령(`hc send` 등)은 사람에게 묻습니다. 그래서 도구가 Antigravity를 띄울 때(`plan` 모드 말고) `--settings`로 보고 줄 `hc send -- <주소> "$(cat <파일>)"` 하나만 묻지 않게 하는 규칙(`AGY_REPORT_RULE`)을 그 세션에만 넣습니다. `--settings`는 settings.json 키를 바꾸므로 사람의 `permissions`(allow·deny·ask)를 읽어 그대로 싣고 규칙만 더합니다. 2026-12-18 실측: 규칙이 있으면 묻지 않고 보고가 갔습니다(샌드박스 안 첫 시도는 실패하고 샌드박스 밖에서 다시 돌림).
- `codex login status`: 로그인돼 있으면 종료 코드 0(`Logged in using ChatGPT`), 아니면 1(`Not logged in`). 토큰이 만료돼 실제 실행이 실패해도 0입니다.
- Codex: hc ls의 agent 값은 `codex`. 서브에이전트는 SubagentStart·SubagentStop만 부르고(자기 UserPromptSubmit·Stop은 없음) SubagentStop에 `last_assistant_message`(서브에이전트 답)와 `agent_transcript_path`가 옵니다. SubagentStart에는 기록 경로가 없습니다.
- Codex: hooks.json 훅은 처음 켤 때 "Hooks need review" 화면에서 신뢰해야 돕니다(바뀔 때마다 다시). `$coordinator resume`처럼 뒤에 글이 있으면 한 번에 스킬이 돌고, `$coordinator`만 보내면 자동완성이 엔터를 먹어 엔터가 한 번 더 필요합니다. `/quit`으로 끝납니다.
- Codex `--approve-for-me`는 workspace-write 샌드박스라 `hc send`(core start lock, 소켓)와 gh(네트워크)가 막힙니다. 그래서 도구가 Codex를 `auto`로 띄울 때 `--add-dir <hc 상태 폴더>`(`$XDG_STATE_HOME` 또는 `~/.local/state`의 `herdr-core`)와 `-c sandbox_workspace_write.network_access=true`를 함께 넣습니다(Windows 제외). #482부터는 워커가 진행 줄(`inbox-write.cjs note`)을 쓰도록 `--add-dir <인박스 폴더>`(`$HERDR_INBOX_DIR` 또는 `~/.herdr-inbox`)도 넣습니다. Antigravity는 `--settings`의 허용 규칙에 보고 줄과 함께 설치된 쓰기 도구(`<앱 폴더>/mods/inbox/inbox-write.cjs`, `~/`로 쓴 경로 포함)의 진행 줄(`note --text "<따옴표·$·백틱·줄바꿈 없는 글>"`)만 맞는 규칙을 더합니다. 2026-12-18 실측: 둘을 넣으면 `hc send`와 `gh api`가 됐고, 하나만 넣으면 안 됐습니다. `-c`가 있으면 Codex가 "shared background server 없이 돈다"는 경고를 한 번 보여 주지만 훅과 서브에이전트는 그대로 돕니다.
- Claude 서브에이전트 기록(`<세션 기록>/subagents/agent-<id>.jsonl`)은 SubagentStart 뒤 0.25초 안에 생겼습니다. 말풍선 채우기 대기 10초는 넉넉합니다.

## 실측 필요(추정값)

아직 실제 맥에서 재 보지 않은 값입니다. `agent-kinds.cjs`의 `ASSUMED`와 같은 목록입니다. 확인하면 값을 고치고 이 줄을 지웁니다.

- `hcSend.codex`: hc send 글이 Codex 입력칸에도 `<hc from=...>` 껍질로 들어감 (inbox/coordinator.cjs hcFrom)
- `stop.antigravity`: Stop은 턴마다 fullyIdle true로 한 번 오고, 배경 작업이 남으면 fullyIdle false로 먼저 온 뒤 다시 옴 (agent-kinds.cjs normalizeAntigravity)
- `login.antigravityUrl`: agy login --no-browser가 로그인 주소(https://...)를 터미널에 찍고, 코드를 붙여 넣은 뒤 종료 코드 0으로 끝남 (agent-account.cjs loginStatus)
- `login.codexKeyring`: 키링(keyring·auto) 저장은 CODEX_HOME마다 따로가 아닐 수 있어, 계정 폴더 config.toml에 `cli_auth_credentials_store = "file"`을 넣으면 계정마다 auth.json으로 나뉨 (agent-account.cjs withFileStore)
- `login.codexUrl`: codex login이 로그인 주소(https://...)를 터미널에 찍고, 승인 뒤 종료 코드 0으로 끝남 (agent-account.cjs loginStatus)
