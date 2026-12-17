# 여러 에이전트 CLI (Claude Code · Codex CLI · Gemini CLI)

Herdr 모드는 처음에 Claude Code만 생각하고 만들었습니다. 이제 코디네이터·워커 터미널에서 Codex CLI와 Gemini CLI도 씁니다.
CLI마다 다른 점(시작 명령, 훅 파일과 이벤트, 훅 입력 필드, 대화 기록 형식, 슬래시 줄)은 한 파일, `herdr/agent-kinds/agent-kinds.cjs`만 압니다.
다른 도우미는 `claude`를 직접 쓰지 않고 이 파일에 묻습니다.

[Herdr 모드 안내로 돌아가기](../herdr/README.md)

## CLI별로 되는 것

`KINDS.<id>.caps` 값 그대로입니다.

| 기능 | Claude | Codex | Gemini |
|---|---|---|---|
| 대화 패널에 프롬프트·답 올리기(훅) | 됨 | 됨 | 됨 |
| 서브에이전트 줄(`subagents`) | 됨(작업 이름까지) | 됨(종류만) | 안 됨(Gemini에 서브에이전트 이벤트가 없음) |
| 모델 배지(`model`) | 됨(대화 기록에서 읽음, 강도 포함) | 됨(훅이 알려 준 모델 이름. `transcript_path`가 null이어도 기록함) | 안 됨(Gemini 훅 입력에 모델 필드가 없음) |
| 비용 합계(`cost`) | 됨 | 안 됨 | 안 됨 |
| 터미널에 붙인 그림(`images`) | 됨 | 안 됨 | 안 됨 |
| 사용률(`usage`) | 됨 | 안 됨 | 안 됨 |
| 원격 제어(`remoteControl`) | 됨 | 안 됨 | 안 됨 |
| 예약 패널 | 됨 | 됨 | 됨(모델만 고름, 에포트 칸 없음) |

- Codex·Gemini의 대화 기록은 읽지 않습니다. 모델·비용·그림을 찾는 코드는 이런 세션을 조용히 건너뜁니다.
- 코디네이터 시작 줄은 Claude·Gemini가 `/coordinator`, Codex가 `$coordinator`입니다. 대화 패널은 둘 다 코디네이터 시작으로 봅니다.
- Work 패널은 세 CLI의 터미널을 모두 보여 줍니다. 맡은 이슈·폴더 신호는 Claude 대화 기록에서만 읽습니다.

## 훅 설치

훅 하나가 세 CLI의 이벤트를 받아 Claude 모양으로 바꾼 뒤 같은 처리(`inbox/po-hook.cjs`)를 돌립니다.

| CLI | 파일 | 이벤트 | 시간 제한 | 명령 |
|---|---|---|---|---|
| Claude | `~/.claude/settings.json` (`CLAUDE_CONFIG_DIR`) | Stop, UserPromptSubmit, SubagentStart, SubagentStop | 5초 | `node "<설정 폴더>/mods/inbox/po-hook.cjs"` |
| Codex | `~/.codex/hooks.json` (`CODEX_HOME`) | Stop, UserPromptSubmit, SubagentStart, SubagentStop | 5초 | `node "<설정 폴더>/mods/inbox/agent-hook.cjs" --agent codex` |
| Gemini | `~/.gemini/settings.json` (`GEMINI_CLI_HOME`) | BeforeAgent, AfterAgent | 5000밀리초 | `node "<설정 폴더>/mods/inbox/agent-hook.cjs" --agent gemini` |

- 설치 스크립트(`install.sh`, `install.ps1`)가 `inbox`를 설치할 때 Claude 훅을 넣고, `~/.codex`나 `~/.gemini` 폴더가 있으면 그 CLI의 훅도 넣습니다. 폴더가 없으면 파일을 만들지 않습니다. `--agent` 없이 돌 때 Codex·Gemini 설정 파일이 깨져 있으면 경고만 찍고 종료 코드는 Claude 훅 결과만 따릅니다.
- Codex 훅은 언제나 기본 폴더 `~/.codex/hooks.json`에 넣습니다(`CODEX_HOME`이 `~/.codex-accounts/<id>`를 가리켜도). 계정 폴더의 `hooks.json`은 그 파일로 가는 링크이고, 훅을 넣은 뒤 Codex 계정 폴더 링크를 한 번 더 맞춥니다.
- 한 CLI만 넣거나 빼려면: `node herdr/install.cjs hook --home <설정 폴더> --agent codex` (`--remove`를 붙이면 뺍니다).
- `--remove`만 주면 세 CLI의 훅을 모두 뺍니다. 다른 훅은 그대로 두고, 바꾸기 전에 파일을 백업합니다.
- 훅은 언제나 아무것도 출력하지 않고 0으로 끝납니다. Codex는 Stop 훅의 일반 글자를 잘못된 출력으로 보고, Gemini는 종료 코드 2를 받으면 그 턴을 다시 돌리기 때문입니다.

### Codex: `/hooks`에서 한 번 신뢰하기

Codex는 직접 넣은 훅을 사람이 한 번 신뢰해야 돌립니다. 훅을 넣은 뒤 Codex를 열고 `/hooks`에서 이 훅을 신뢰로 표시하세요. 설치 스크립트도 같은 안내를 한 줄 찍습니다.

## 로그인과 계정

로그인·계정 칸은 설정 창의 `계정` 칸([gh-accounts](mods/gh-accounts.md))에 있습니다. Claude는 `claude-account.cjs`, 나머지는 `herdr/agent-account/agent-account.cjs`가 맡습니다. agent-account는 CLI마다 `SPECS`에 한 항목을 두므로, 다른 CLI는 항목 하나로 더합니다.

| CLI | 로그인 | 상태 | 로그아웃 | 여러 계정 | 새 세션에 넘기는 값 |
|---|---|---|---|---|---|
| Claude | `claude auth login --claudeai` | `claude auth status --json` | `claude auth logout` | 됨(`~/.claude-accounts/<id>`, 규칙) | `CLAUDE_CONFIG_DIR` |
| Codex | `codex login`(브라우저), `codex login --device-auth`(기기 코드) | `codex login status`(종료 코드) | `codex logout` | 됨(`~/.codex-accounts/<id>`, 같은 규칙, 저장 파일 `codex-accounts.json`) | `CODEX_HOME` |
| Gemini | 명령 없음: `gemini`를 띄워 화면에서 로그인 | `GEMINI_API_KEY`·Vertex 변수·`oauth_creds.json` 있음 | 명령 없음(`/auth`로 바꿈) | 안 됨 | 없음 |

- Codex 계정 폴더의 `config.toml`은 복사본이고 맨 위에 `cli_auth_credentials_store = "file"`이 있습니다. 계정마다 로그인이 그 폴더의 `auth.json`에만 남게 하려는 것입니다.
- 도구는 `auth.json`·`oauth_creds.json`을 읽지 않습니다(있는지만 봅니다). Codex는 그래서 같은 계정 중복 검사를 하지 않습니다.
- Google은 2026-06-18에 개인 계정의 Gemini CLI 사용을 끝냈습니다(유료 API 키는 됨). Gemini 칸은 상태와 로그인만 두었습니다.

## 실측 필요(추정값)

아직 실제 맥에서 재 보지 않은 값입니다. `agent-kinds.cjs`의 `ASSUMED`와 같은 목록입니다. 확인하면 값을 고치고 이 줄을 지웁니다.

- `hcAgent.codex`: hc ls의 agent 값이 Codex 터미널에서 "codex" (agent-kinds.cjs KINDS.codex.hcAgents)
- `hcAgent.gemini`: hc ls의 agent 값이 Gemini 터미널에서 "gemini"(또는 "gemini-cli") (agent-kinds.cjs KINDS.gemini.hcAgents)
- `hookEnv`: Codex·Gemini 훅 프로세스에 HC_TERMINAL_ID가 그대로 전달됨 (inbox/agent-hook.cjs)
- `subTurn.codex`: Codex 서브에이전트 스레드의 UserPromptSubmit·Stop은 agent_id를 실어 오므로, 그런 것은 버려도 부모 세션의 턴은 빠지지 않음 (inbox/agent-hook.cjs toPayload)
- `hcSend.codex`: hc send 글이 Codex 입력칸에도 `<hc from=...>` 껍질로 들어감 (inbox/coordinator.cjs hcFrom)
- `hcSend.gemini`: hc send 글이 Gemini 입력칸에도 `<hc from=...>` 껍질로 들어감 (inbox/coordinator.cjs hcFrom)
- `slash.codex`: Codex에서 hc keys로 친 `$coordinator resume`이 스킬을 부름 (agent-kinds.cjs KINDS.codex.coordinatorLine)
- `exit.codex`: Codex는 /quit으로 끝남 (agent-kinds.cjs KINDS.codex.exitLine)
- `exit.gemini`: Gemini는 /quit으로 끝남 (agent-kinds.cjs KINDS.gemini.exitLine)
- `transcript.gemini`: Gemini transcript_path는 .json 파일 (agent-kinds.cjs KINDS.gemini.transcriptExt)
- `account.gemini`: Gemini 설정 폴더는 GEMINI_CLI_HOME으로 바꿀 수 있음 (agent-kinds.cjs KINDS.gemini.accountEnv)
- `perm.codex`: Codex 자동 승인 플래그 --approve-for-me (예약 모드가 쓰던 값) (agent-kinds.cjs KINDS.codex.permArgs)
- `hookOn.codex`: Codex가 hooks.json 훅을 다른 설정 없이 돌림(/hooks 신뢰 한 번이면 됨) (install.cjs hookSettings, --agent codex)
- `hookOn.gemini`: Gemini가 settings.json hooks를 다른 설정 없이 돌림 (install.cjs hookSettings, --agent gemini)
- `login.codexStatus`: codex login status가 로그인돼 있으면 종료 코드 0, 아니면 0이 아님(출력 모양은 문서에 없음) (agent-account.cjs reduceCodexStatus)
- `login.codexKeyring`: 키링(keyring·auto) 저장은 CODEX_HOME마다 따로가 아닐 수 있어, 계정 폴더 config.toml에 `cli_auth_credentials_store = "file"`을 넣으면 계정마다 auth.json으로 나뉨 (agent-account.cjs withFileStore)
- `login.codexUrl`: codex login이 로그인 주소(https://...)를 터미널에 찍고, 승인 뒤 종료 코드 0으로 끝남 (agent-account.cjs loginStatus)
- `login.geminiCreds`: Gemini의 Google 로그인은 ~/.gemini/oauth_creds.json(GEMINI_CLI_HOME이면 그 폴더)에 저장됨 (agent-account.cjs geminiStatus)
- `sched.gemini`: 예약 실행의 Gemini --approval-mode auto_edit가 사람 없이 끝까지 돎(셸 명령 승인에서 멈추지 않음) (schedules.cjs launchArgs)
