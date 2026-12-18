# 에이전트 템플릿 (`agents.json`, #224)

채널에서 `@이름 할 일`을 쓰면 그 템플릿으로 리더를 하나 띄우는 기능입니다. 파일 형식, 검증, `@` 해석, 실행 계획(1~5장), 리더 실행 도구(6장), UI 모드의 템플릿 화면과 채널의 `@템플릿`(8장)을 다룹니다.

- 구현: [`herdr/mods/inbox/agents.cjs`](../herdr/mods/inbox/agents.cjs) (의존성 없는 Node 스크립트. 모드는 `.cjs`를 `require`할 수 없으므로 데스크는 명령으로 부릅니다)
- 테스트: [`herdr/test/agent-templates.test.cjs`](../herdr/test/agent-templates.test.cjs)
- 읽기·쓰기 규칙(잠금, 임시 파일 + 이름 바꾸기, 깨진 파일 보호)은 채널 파일(`channels.json`, #219)과 같은 방식입니다.

## 1. 파일

`<인박스 폴더>/agents.json` (인박스 폴더 = `HERDR_INBOX_DIR`, 없으면 `~/.herdr-inbox`). 파일은 0600, 폴더는 0700으로 만듭니다.

```json
{
  "v": 1,
  "templates": [
    { "id": "tpl-1a2b3c4d", "name": "reviewer", "title": "리뷰어", "role": "변경을 읽고 문제를 찾는다",
      "model": "opus[1m]", "effort": "high", "account": null, "perm": "plan",
      "created": "2026-12-07T00:00:00.000Z" }
  ]
}
```

### 1.1 템플릿

| 필드 | 규칙 |
|---|---|
| `id` | `tpl-` + 소문자 16진수 8자. 만들 때 자동으로 정합니다. |
| `name` | `@` 뒤에 쓰는 이름. `/^[a-z][a-z0-9-]{0,23}$/` (1~24자). `lead-<이름>-<번호>`가 hc의 터미널 이름 한도 32자 안에 들게 하려는 제한입니다. 입력의 대문자는 소문자로 바꿉니다. |
| `title` | 선택. 화면에 보일 이름. 앞뒤 공백을 자르고, 제어문자·bidi 문자를 공백으로 바꾼 한 줄, 0~40자. 비면 키를 뺍니다. |
| `role` | 필수. 이 에이전트가 하는 일. 한 줄로 합친 1~200자. |
| `model` | 필수. `/^[a-z0-9][a-z0-9.\-\[\]]{1,60}$/` (예: `sonnet`, `opus[1m]`, `claude-opus-5-5`). 실제로 있는 모델인지는 확인하지 않습니다. |
| `program` | 선택. 리더를 띄울 CLI: `claude`, `codex`, `antigravity`(agent-kinds.cjs의 id). 없으면 `agent-cli.json`에서 그 채널에 따로 정한 `worker`, 없으면 기본 `worker.program`(없으면 `claude`)을 따릅니다([inbox 계약 §16](inbox-contract.md#16-에이전트-cli-선택-agent-clijson)). |
| `effort` | 필수(노력 설정이 없는 `program`이면 선택). `low`, `medium`, `high`, `xhigh`, `max` 중 하나이고, `program`이 Codex면 `max`, Antigravity면 `xhigh`·`max`는 거절합니다. |
| `account` | Claude 계정 id(`/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/`) 또는 `null`(기본 계정). 만들 때 빼면 `null`입니다. 그 id의 폴더는 이 모듈이 찾지 않고, 실행하는 쪽이 `accountDir`로 넘깁니다. |
| `perm` | 선택. Claude는 `default`, `acceptEdits`, `plan`, `auto` 중 하나(herdr-team.sh와 같은 목록), Codex는 `default`, `auto`, Antigravity는 `default`, `accept-edits`, `auto`, `plan` 중 하나. 그 밖의 값은 거절합니다. |
| `created` | ISO 시각 문자열. 만들 때 정하고 고쳐도 바뀌지 않습니다. |

### 1.2 이름 공간

- 템플릿 이름은 대소문자를 가리지 않고 겹치면 저장을 거절합니다(자기 자신은 제외).
- `lead-`로 시작하는 이름은 쓸 수 없습니다. 실행 중인 리더의 이름이 `lead-…`이기 때문에, 템플릿 이름이 리더와 겹칠 수 없게 합니다.
- `전체`, `all`, `po`는 예약어입니다.

## 2. 읽기와 쓰기

- 읽는 쪽은 **형식이 맞는 항목만** 남깁니다. 틀린 항목, 같은 id나 같은 이름이 또 나오는 항목(앞의 것을 남김), `created`가 없는 항목은 버립니다. **읽기는 파일을 다시 쓰지 않습니다.**
- 파일이 없을 때(ENOENT)만 "아직 없음"(빈 저장소, `missing: true`)입니다. 읽을 수 없거나, JSON이 깨졌거나, 모양이 틀리거나(객체가 아님, `templates`가 목록이 아님, `v`가 1이 아님) 하면 `{ok:false, error}`이고, 쓰는 쪽은 **파일을 덮어쓰지 않고** 같은 오류를 돌려줍니다("파일을 확인하세요").
- 쓰기는 `agents.json.lock`을 `O_EXCL`로 만들어 잡고, 잠금 안에서 파일을 다시 읽어 고친 뒤 임시 파일 + 이름 바꾸기로 씁니다. 25ms마다 다시 시도해 약 1초 기다리고(`EEXIST`, Windows는 `EPERM`·`EBUSY`도), 그래도 잡혀 있으면 "다른 곳에서 에이전트 파일을 쓰는 중입니다". 그 밖의 오류는 기다리지 않고 "에이전트 파일을 쓸 수 없습니다". 10초 넘은 잠금은 죽은 쓰기의 것으로 보고, 다른 이름으로 바꾼 뒤 그 바꾸기에 이긴 쪽만 지우고 넘겨받습니다.
- 항목의 모르는 필드와 파일 최상위의 모르는 키는 다시 써도 남깁니다. 단 옛 초안의 `teams` 키(팀 기능은 이 이슈에서 뺐습니다)는 오류 없이 버리고, 다음에 쓸 때 파일에서 사라집니다.

## 3. 채널에서 `@` 해석

메시지 **맨 앞**이 `@이름` 뒤에 공백이나 끝이 오는 모양일 때만 봅니다(대소문자 무시). 나머지(앞뒤 공백을 자른 글)가 할 일입니다. 우선순위는 이 순서입니다.

| 이름이 | 결과 |
|---|---|
| 이 채널에서 실행 중인 리더의 이름 | `{kind:"leader", name, text}` |
| 템플릿 이름 | `{kind:"template", template, task}` |
| 그 밖 | `{kind:"none"}` |

- 템플릿인데 할 일이 비면 `error: "할 일을 함께 적어 주세요"`가 붙습니다.
- `@` 자동 완성(`mentionChoices`)은 실행 중인 리더, 템플릿 순으로 이름 앞부분이 맞는 것을 최대 20개 돌려줍니다.

## 4. 실행 계획

`launchPlan({template, task, channel, taken, accountDir})`는 리더를 띄우는 데 필요한 값만 만드는 순수 함수입니다. 아무것도 실행하지 않습니다.

- `name`: `lead-<템플릿 이름>`. 실행 중인 이름(`taken`)과 겹치면 `-2`, `-3`, …을 붙입니다. 어떤 경우에도 32자를 넘지 않습니다(안 맞으면 앞부분을 자릅니다).
- `session`: `리더 · <title 또는 name> · <할 일 앞 30자>` (할 일은 한 줄로 합친 뒤 자릅니다).
- `model`, `effort`, `perm`(없으면 `null`).
- `env`: 템플릿의 `account`가 `null`이 아니고 `accountDir`가 주어졌을 때만 `{CLAUDE_CONFIG_DIR: accountDir}`, 아니면 `{}`.
- `labels`: `{role:"leader", "herdr.space": 채널의 space 또는 "", channel: 채널 id, template: 템플릿 id}`.
- `taskText`: `hc run`의 할 일 인자. `Request (original, not translated): <할 일 원문>` 다음 줄에 `Channel: <이름> (<id>)`.
- 첫 메시지의 앞부분(리더가 할 일을 알기 전의 안내)은 별도의 순수 함수 `hcTemplateText(template, command)`가 hc 템플릿 파일 내용으로 만듭니다. 머리말(`name: agent-<이름>`, 표식이 든 `description`, `command`) 다음에 영어 안내 한 문단, 빈 줄, `Role: <역할 원문>`이 옵니다. hc가 이 본문과 빈 줄, `taskText`를 한 메시지로 칩니다(6장).
- 입력이 틀리면(템플릿·채널 없음, 할 일이 빔) 던지지 않고 `{error}`를 돌려줍니다.

## 5. 명령줄

`node herdr/mods/inbox/agents.cjs <명령> ...`는 JSON을 **한 줄**로 찍고 종료 코드 0입니다(검증 오류도 0, 출력은 `{ok:false, error}`). 명령줄을 잘못 쓰면 종료 코드 2와 stderr 사용법입니다.

| 명령 | 출력 |
|---|---|
| `list` | `{ok, store}` 또는 `{ok:false, error}` |
| `template-save '<json>'` | 저장(`id`가 있으면 그 템플릿을 고침, 안 준 필드는 그대로) -> `{ok, store, item}` |
| `template-delete <id>` | `{ok, store}` |
| `resolve '<메시지>' '<리더 이름 JSON 목록>'` | 3장의 결과. 파일이 깨졌으면 `kind:"none"`에 `storeError`가 붙습니다. |
| `choices '<앞부분>' '<리더 이름 JSON 목록>'` | `{choices: [{kind, name, label}]}` |

## 6. 리더 실행 도구 (`agent-launch.cjs`)

`@템플릿`을 받은 채널에서 **직접 모드**(부모 없음, PO 없음)로 리더를 띄우는 명령줄입니다. 모드(mod)는 `.cjs`를 `require`할 수 없으므로 화면 쪽이 이 도구를 부르고, 도구는 JSON 한 줄을 출력합니다.

```
node agent-launch.cjs launch '<json>'
```

**입력**: `{template, task, channel: {id, name?, space?}, cwd, space?, taken?}`

- `template`: 템플릿 id 또는 `@` 뒤의 이름. `task`: 채널 메시지에서 `@이름`을 뺀 요청. `cwd`: 리더의 작업 폴더(필수, 화면 쪽이 정합니다. 없으면 오류).
- `space`는 선택입니다(`space`, 없으면 `channel.space`). 있으면 `herdr.space` 라벨을 붙이고, 없으면 라벨을 붙이지 않습니다. `taken`을 안 주면 `hc ls --json`에서 이름이 `lead-`로 시작하는 살아 있는 터미널로 채웁니다.

**출력**(한 줄, 종료 코드 0. 명령줄이 틀렸을 때만 2): `{ok: true, address, name, firstMessageSent, reason?, hint?}` 또는 `{ok: false, error}`(오류 문장은 한국어). 첫 메시지가 나가지 않았으면(`first_message.sent`가 거짓) `reason`과 `hint`("리더 화면을 확인하세요 (폴더 신뢰 확인일 수 있음)")를 함께 줍니다.

**순서**

1. `agents.json`을 읽어 템플릿을 찾습니다. 템플릿, 요청, 채널, `cwd`가 없으면 오류.
2. 계정: `account`가 null이면 기본 계정(`CLAUDE_CONFIG_DIR` 없음). 아니면 `<받은편지함 폴더>/claude-accounts.json`의 `dir`을 씁니다. 없으면 "계정 '<id>'을(를) 찾을 수 없습니다".
3. 플러그인 끄기: `<계정 폴더 또는 ~/.claude>/settings.json`의 `enabledPlugins`에서 `effortless@effortless`만 빼고 모두 `false`로 한 `{enabledPlugins}`를 `<받은편지함 폴더>/agent-launch/settings-<내용 해시 12자>.json`(파일 0600, 폴더 0700)에 쓰고 `--settings`로 넘깁니다. 설정 파일이 없거나 읽을 수 없거나 깨졌거나 끌 것이 없고 아래 기록기도 넣지 않으면 `--settings`를 붙이지 않습니다(사용자 설정은 읽기만 합니다).
   - 사용률 기록기(#341): `usage-status`의 `usage-writer.cjs`가 인박스 옆(`<herdr 폴더>/mods/usage-status/`)에 설치돼 있으면 같은 파일에 `statusLine: {type: "command", command: "node \"<기록기>\""}`도 넣습니다. 리더는 사용률을 쓰는 model-badge 플러그인이 꺼진 채 시작하므로, 이것이 없으면 리더만 일하는 동안 인박스 사용률이 멈춥니다. 사용자 설정에 자기 상태 줄이 있으면 `{original: <그 statusLine>}`을 `agent-launch/chain-<default 또는 계정 폴더 해시 12자>.json`에 쓰고 `--chain "<그 파일>"`을 붙여 그 상태 줄도 그대로 돌립니다. 사용자 상태 줄이 이미 기록기를 돌리면 넣지 않습니다.
4. 명령: `[env CLAUDE_CONFIG_DIR=<폴더>] claude --model <m> --effort <e> [--permission-mode <p>] [--settings <파일>] --name '리더 · <제목 또는 이름>'`. 플래그 이름을 뺀 모든 인자를 작은따옴표로 감쌉니다(`'`는 `'\''`). 명령은 agent-kinds.cjs `launchArgv`로 만듭니다.
   - **CLI 고르기**: 템플릿에 `program`이 있으면 그 CLI와 템플릿의 `model`·`effort`·`perm`을 씁니다. 없으면 `agent-cli.json`의 `worker`(입력 `channel.id`의 채널에 따로 정한 값이 있으면 그 값)를 따르고, 그 값이 Claude가 아니면 템플릿의 Claude 값 대신 `worker`의 `model`·`effort`·`perm`을 씁니다(빈 값은 플래그 없음).
   - Codex: `codex [-m <m>] [-c model_reasoning_effort=<e>] [--approve-for-me --add-dir <hc 상태 폴더> --add-dir <인박스 폴더> -c sandbox_workspace_write.network_access=true]`, Antigravity: `agy [--model '<m>'] [--effort <e>] [--mode <p>] [--settings '<보고 줄 허용>']`(이유는 [multi-agent.md](multi-agent.md)). 둘 다 `--name`이 없습니다. Antigravity 모델은 `Gemini 3.7 Flash (Low)`처럼 빈칸·괄호가 든 표시 이름도 받습니다(다른 CLI는 받지 않음).
   - 계정 폴더(`CLAUDE_CONFIG_DIR`), 위 3의 플러그인 끄기·사용률 기록기(`--settings`)는 Claude만 합니다. 다른 CLI에서는 템플릿의 `account`를 쓰지 않습니다. Codex 워커는 대신 `agent-account.cjs`의 Codex 계정 규칙(작업 폴더 기준, 없으면 고른 Codex 계정)으로 `env 'CODEX_HOME=<~/.codex-accounts/<id>>'`를 붙입니다. 기본 계정이면 붙이지 않습니다.
5. hc 템플릿 파일 `<hc 템플릿 폴더>/agent-<이름>.md`를 `hcTemplateText`로 씁니다(임시 파일 + 이름 바꾸기, 0600). hc 템플릿 폴더는 `HC_TEMPLATES_DIR`, 없으면 `$XDG_CONFIG_HOME/herdr-core/templates`, 없으면 `~/.config/herdr-core/templates`. 같은 때에 `agent-<이름>.md` 꼴이고 `description`에 표식(`agent-mods template @`)이 있으며 이름이 저장소에 더는 없는 파일만 지웁니다. 다른 파일은 건드리지 않습니다.
6. `hc run --bg --json --no-parent --name lead-<이름> --cwd <cwd> --label role=leader [--label herdr.space=<space>] --label channel=<채널 id> --label template=<템플릿 id> agent-<이름> "<taskText>"`. hc 실행 파일은 `HC_BIN`, 없으면 `hc`. 셸을 거치지 않고(인자 배열) 제한 시간은 약 120초. 실패하면 종료 코드와 잘라 낸 stderr를 담은 한국어 오류를 돌려줍니다.

리더가 어떤 규칙으로 보고하는지는 **리더 규칙**이 정합니다(#297): `~/.claude/skills/leader/leader-start.sh`가 있으면 기존 문구, 없으면 기본 `leader.md`(`<앱 폴더>/mods/inbox/rules/leader.md`)를 읽으라는 줄이 첫 메시지에 실립니다. 설정 창의 `리더 규칙`(프로필 `prompts.leader`)으로 내 규칙 파일이나 슬래시 명령을 줄 수도 있습니다([인박스 계약 §9](inbox-contract.md#규칙-줄-고르기-prompts-297)).

리더는 부모가 없으므로(`--no-parent`) hc가 보내는 알림도 없습니다. hc를 부를 때 환경 변수 `HC_TERMINAL_ID`를 지워서, 첫 메시지에 `<hc from=...>` 보낸 이 표시가 붙지 않게 합니다. 첫 메시지는 템플릿 본문과 `taskText`만 그대로 입력되며, `taskText`의 마지막 줄이 직접 모드(`Mode: direct (no PO). ...`)를 알려 줍니다.

**미확인**

- 실제 hc와 실제 Claude로 끝까지 돌려 보지 않았습니다. 시험은 가짜 hc(인자를 기록하고 정해 둔 JSON을 내는 스크립트)로 했고, Windows에서는 가짜 hc를 실행할 수 없어 프로세스 시험을 건너뜁니다.
- 배치(`arrange`)와 탭 배치는 하지 않습니다.
- 새 `cwd`에서 Claude가 폴더 신뢰를 묻는지, 그때 첫 메시지가 나가는지 확인하지 않았습니다(`firstMessageSent: false`와 `hint`로 알립니다).
- `herdr.space`를 알 수 없으면 라벨을 붙이지 않습니다. 이때 리더가 어느 공간에 놓이는지 확인하지 않았습니다.

## 7. 미확인·후속

- 실행 계획의 `labels`와 6장의 `hc run` 인자가 실제 리더 시작과 맞는지는 **미확인**입니다. 8장 화면의 모양과 실제 앱에서 끝까지 띄우는 흐름도 **미확인**입니다(8장 끝).
- `model`·`account`가 실제로 있는 값인지는 저장할 때 확인하지 않습니다(**미확인**). 계정 id를 폴더로 바꾸는 일은 6장의 실행 도구가 합니다.
- 모든 쓰기(잠금, 임시 파일, 이름 바꾸기)는 임시 폴더로 시험했습니다. Windows에서의 잠금 경쟁은 CI(windows-latest)에서만 돌고 사람이 확인하지 않았습니다(**미확인**).
- 잠금·원자 쓰기 도우미(`withFileLock`, `writeJsonAtomic`)는 채널 파일과 나눠 쓸 수 있게 일부러 작게 따로 두었습니다. 지금은 `channels.json` 쪽과 코드를 공유하지 않습니다.

## 8. 화면과 채널의 템플릿

UI 모드(`herdr/mods/inbox/main.js`)가 이 파일과 6장의 도구를 씁니다. 모드는 `.cjs`를 `require`할 수 없으므로 `node agents.cjs list|template-save|template-delete`와 `node agent-launch.cjs launch`를 명령으로 부릅니다(설치기가 모드 폴더째 복사하므로 따로 설치할 것은 없습니다).

**에이전트 화면의 템플릿 칸**

- 왼쪽 `에이전트`를 누르면 고른 채널의 살아 있는 리더 아래에 `템플릿 N개` 머리와 `+ 템플릿` 버튼이 있습니다.
- 템플릿마다 한 줄입니다: 이름 첫 글자 동그라미, `@이름`과 제목, 그 아래 `모델 · 노력 · 권한 · 계정`(계정이 없으면 `기본 계정`), 오른쪽에 `띄우기`·`편집`.
- `+ 템플릿`(맨 위)과 `편집`(그 줄 자리)은 편집 카드를 엽니다. 칸은 이름·제목·역할·모델·계정(글), 노력·권한(고르기, 권한은 `지정 안 함`이 기본)입니다. `저장`(또는 칸에서 Enter)은 `template-save`이고 1.1장의 규칙으로 거절되면 그 이유가 카드에 나옵니다. 빈 제목·권한은 지우고, 빈 계정은 기본 계정입니다. `삭제`는 한 번 더 눌러야 지웁니다(이미 띄운 리더는 그대로).
- `띄우기`는 그 줄 아래에 할 일 칸을 열고, 지금 고른 채널에 그 템플릿으로 리더를 띄웁니다(아래 채널의 `@템플릿`과 같은 길).
- 목록은 30초마다 다시 읽고, 저장·삭제 뒤에는 바로 바뀝니다. 파일을 읽지 못하면 머리 아래에 오류가 나옵니다.

**채널의 `@템플릿`**

- 채널 입력칸에서 줄 맨 앞에 `@`를 치면 떠 있는 리더 뒤에 템플릿이 `템플릿 · 제목`(제목이 없으면 역할)으로 나옵니다. 스레드 입력칸과 `중재자 모름` 방에서는 나오지 않습니다.
- 보낸 줄을 3장의 규칙으로 읽어(앞 공백은 건너뜀, `@here`는 템플릿이 아님) 템플릿이고 그 이름의 리더가 떠 있지 않을 때만 이 길로 갑니다. 그 밖의 줄은 예전처럼 중재자에게 갑니다. 목록을 아직 읽지 못했으면 이 길을 타지 않습니다.
- 할 일이 비면 "할 일을 함께 적어 주세요", 그림·파일이 붙어 있으면 거절하고, 입력칸 글은 그대로 둡니다.
- 입력: `{template: <템플릿 id>, task, channel: {id, name, space}, cwd, space}`. `cwd`는 그 채널에 지정된 스페이스의 폴더가 먼저이고, 없을 때만(예전 채널) 그 방 중재자 터미널의 폴더, 그 칸의 폴더, 그 방의 마지막 세션 폴더 순으로 찾으며, 모두 모르면 "채널의 폴더를 알 수 없어 리더를 띄울 수 없습니다"입니다. `space`는 채널의 스페이스, 없으면 중재자 터미널의 `herdr.space` 라벨입니다. 채널 id는 채널 기록이 없는 방이면 방(PO) id입니다.
- 도구는 화면을 막지 않고 따로 돌며(제한 시간 150초) 그동안 그 방에 "⏳ 리더를 띄우는 중…" 말풍선이 있습니다. 끝나면 그 자리를 "@이름 리더를 띄웠습니다 (lead-…)" 또는 "@이름 리더를 띄우지 못했습니다: <이유>" 말풍선이 대신하고, 첫 메시지가 나가지 않았으면 그 이유와 안내를 한 줄 덧붙입니다. 이 말풍선은 `!` 명령 말풍선과 같은 종류로 이 앱에만 남고 중재자에게 가지 않습니다.
- 구현은 `main.js`의 `#224` 표시 블록 둘(순수 조각은 클래스 앞, 화면은 `agentsPanel` 뒤)과 연결 몇 줄입니다. 순수 조각은 `herdr/test/inbox-agent-templates.test.cjs`가 `agents.cjs`와 같은 결과인지 비교합니다.

**미확인**

- 실제 앱에서 템플릿 칸과 편집 카드의 모양, 칸 안 글쓰기·Enter·포커스, `@` 목록의 템플릿 줄을 보지 못했습니다.
- 실제 hc로 `@템플릿`이 리더를 띄우고 결과 말풍선이 나오는지 끝까지 돌려 보지 않았습니다. `cwd`·`space`를 고르는 규칙이 실제 채널에서 맞는지도 확인하지 않았습니다.
