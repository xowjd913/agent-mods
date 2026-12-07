# 에이전트 템플릿과 팀 (`agents.json`, #224)

채널에서 `@이름 할 일`을 쓰면 그 템플릿으로 리더를 하나 띄우는 기능의 **데이터 규칙**입니다. 이 문서의 범위는 파일 형식, 검증, `@` 해석, 실행 계획까지이고 화면(에이전트 화면)과 실제 실행은 후속 PR입니다.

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
      "rules": "- 코드를 고치지 않는다\n- 근거를 파일과 줄로 적는다", "created": "2026-12-07T00:00:00.000Z" }
  ],
  "teams": [
    { "id": "team-5e6f7a8b", "name": "review-squad", "title": "리뷰 팀", "members": ["tpl-1a2b3c4d"], "created": "2026-12-07T00:00:00.000Z" }
  ]
}
```

### 1.1 템플릿

| 필드 | 규칙 |
|---|---|
| `id` | `tpl-` + 소문자 16진수 8자. 만들 때 자동으로 정합니다. |
| `name` | `@` 뒤에 쓰는 이름. `/^[a-z][a-z0-9-]{0,29}$/`. 입력의 대문자는 소문자로 바꿉니다. |
| `title` | 선택. 화면에 보일 이름. 앞뒤 공백을 자르고, 제어문자·bidi 문자를 공백으로 바꾼 한 줄, 0~40자. 비면 키를 뺍니다. |
| `role` | 필수. 이 에이전트가 하는 일. 한 줄로 합친 1~200자. |
| `model` | 필수. `/^[a-z0-9][a-z0-9.\-\[\]]{1,60}$/` (예: `sonnet`, `opus[1m]`, `claude-opus-5-5`). 실제로 있는 모델인지는 확인하지 않습니다. |
| `effort` | 필수. `low`, `medium`, `high`, `xhigh`, `max` 중 하나. |
| `account` | Claude 계정 id(`/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/`) 또는 `null`(기본 계정). 만들 때 빼면 `null`입니다. 그 id의 폴더는 이 모듈이 찾지 않고, 실행하는 쪽이 `accountDir`로 넘깁니다. |
| `perm` | 선택. `default`, `acceptEdits`, `plan`, `auto` 중 하나(herdr-team.sh와 같은 목록). 그 밖의 값은 거절합니다. |
| `rules` | 선택. 여러 줄 글. `\n`과 `\t`만 남기고 제어문자를 뺀 4000자 이하. 비면 키를 뺍니다. |
| `created` | ISO 시각 문자열. 만들 때 정하고 고쳐도 바뀌지 않습니다. |

### 1.2 팀

| 필드 | 규칙 |
|---|---|
| `id` | `team-` + 소문자 16진수 8자. |
| `name`, `title` | 템플릿과 같은 규칙. |
| `members` | 템플릿 id 목록. 1~8개, 중복 없음, 모두 있는 템플릿이어야 합니다. 순서가 곧 멤버 순서입니다. |
| `created` | 템플릿과 같습니다. |

### 1.3 이름 공간

- 템플릿과 팀은 **하나의 `@` 이름 공간**을 씁니다. 대소문자를 가리지 않고 겹치면 저장을 거절합니다(자기 자신은 제외).
- `lead-`로 시작하는 이름은 쓸 수 없습니다. 실행 중인 리더의 이름이 `lead-…`이기 때문에, 템플릿 이름이 리더와 겹칠 수 없게 합니다.
- `전체`, `all`, `po`는 예약어입니다.

## 2. 읽기와 쓰기

- 읽는 쪽은 **형식이 맞는 항목만** 남깁니다. 틀린 항목, 같은 id나 같은 이름이 또 나오는 항목(앞의 것을 남김), `created`가 없는 항목은 버립니다. 팀의 `members`에서는 없어진 템플릿 id를 빼며, 비게 된 팀도 남깁니다. **읽기는 파일을 다시 쓰지 않습니다.**
- 파일이 없을 때(ENOENT)만 "아직 없음"(빈 저장소, `missing: true`)입니다. 읽을 수 없거나, JSON이 깨졌거나, 모양이 틀리거나(객체가 아님, `templates`·`teams`가 목록이 아님, `v`가 1이 아님) 하면 `{ok:false, error}`이고, 쓰는 쪽은 **파일을 덮어쓰지 않고** 같은 오류를 돌려줍니다("파일을 확인하세요").
- 쓰기는 `agents.json.lock`을 `O_EXCL`로 만들어 잡고, 잠금 안에서 파일을 다시 읽어 고친 뒤 임시 파일 + 이름 바꾸기로 씁니다. 25ms마다 다시 시도해 약 1초 기다리고(`EEXIST`, Windows는 `EPERM`·`EBUSY`도), 그래도 잡혀 있으면 "다른 곳에서 에이전트 파일을 쓰는 중입니다". 그 밖의 오류는 기다리지 않고 "에이전트 파일을 쓸 수 없습니다". 10초 넘은 잠금은 죽은 쓰기의 것으로 보고, 다른 이름으로 바꾼 뒤 그 바꾸기에 이긴 쪽만 지우고 넘겨받습니다.
- 항목의 모르는 필드와 파일 최상위의 모르는 키는 다시 써도 남깁니다.
- 템플릿을 지우면 모든 팀의 `members`에서도 빠집니다. 멤버가 0명이 된 팀은 남지만 `@팀`으로는 쓸 수 없습니다(3장).

## 3. 채널에서 `@` 해석

메시지 **맨 앞**이 `@이름` 뒤에 공백이나 끝이 오는 모양일 때만 봅니다(대소문자 무시). 나머지(앞뒤 공백을 자른 글)가 할 일입니다. 우선순위는 이 순서입니다.

| 이름이 | 결과 |
|---|---|
| 이 채널에서 실행 중인 리더의 이름 | `{kind:"leader", name, text}` |
| 템플릿 이름 | `{kind:"template", template, task}` |
| 팀 이름 | `{kind:"team", team, templates, task}` (`templates`는 멤버 순서, 있는 것만) |
| 그 밖 | `{kind:"none"}` |

- 템플릿·팀인데 할 일이 비면 `error: "할 일을 함께 적어 주세요"`가 붙습니다.
- 멤버가 0명인 팀은 `{kind:"none", error:"팀에 멤버가 없습니다"}`입니다.
- `@` 자동 완성(`mentionChoices`)은 실행 중인 리더, 템플릿, 팀 순으로 이름 앞부분이 맞는 것을 최대 20개 돌려줍니다.

## 4. 실행 계획

`launchPlan({template, task, channel, taken, accountDir})`는 리더를 띄우는 데 필요한 값만 만드는 순수 함수입니다. 아무것도 실행하지 않습니다.

- `name`: `lead-<템플릿 이름>`. 실행 중인 이름(`taken`)과 겹치면 `-2`, `-3`, …을 붙입니다.
- `session`: `리더 · <title 또는 name> · <할 일 앞 30자>` (할 일은 한 줄로 합친 뒤 자릅니다).
- `model`, `effort`, `perm`(없으면 `null`).
- `env`: 템플릿의 `account`가 `null`이 아니고 `accountDir`가 주어졌을 때만 `{CLAUDE_CONFIG_DIR: accountDir}`, 아니면 `{}`.
- `labels`: `{role:"leader", "herdr.space": 채널의 space 또는 "", channel: 채널 id, template: 템플릿 id}`.
- `firstMessage`: 영어 틀 안에 할 일 원문, 역할, `Rules (template @이름):` 아래 규칙(있을 때), 채널 줄을 차례로 넣습니다. 할 일과 규칙은 글자 그대로 들어갑니다.
- 입력이 틀리면(템플릿·채널 없음, 할 일이 빔) 던지지 않고 `{error}`를 돌려줍니다.

## 5. 명령줄

`node herdr/mods/inbox/agents.cjs <명령> ...`는 JSON을 **한 줄**로 찍고 종료 코드 0입니다(검증 오류도 0, 출력은 `{ok:false, error}`). 명령줄을 잘못 쓰면 종료 코드 2와 stderr 사용법입니다.

| 명령 | 출력 |
|---|---|
| `list` | `{ok, store}` 또는 `{ok:false, error}` |
| `template-save '<json>'` | 저장(`id`가 있으면 그 템플릿을 고침, 안 준 필드는 그대로) -> `{ok, store, item}` |
| `template-delete <id>` | `{ok, store}` |
| `team-save '<json>'`, `team-delete <id>` | 같음 |
| `resolve '<메시지>' '<리더 이름 JSON 목록>'` | 3장의 결과. 파일이 깨졌으면 `kind:"none"`에 `storeError`가 붙습니다. |
| `choices '<앞부분>' '<리더 이름 JSON 목록>'` | `{choices: [{kind, name, label}]}` |

## 6. 미확인·후속

- 에이전트 화면, `@템플릿`으로 실제 리더를 띄우는 실행(`herdr-team.sh`·`hc` 호출), 채널 입력창의 `@` 메뉴 연결은 이 PR에 없습니다. 실행 계획의 `firstMessage`와 `labels`가 실제 리더 시작 스크립트와 맞는지는 **미확인**입니다.
- `model`·`account`가 실제로 있는 값인지는 저장할 때 확인하지 않습니다(**미확인**). 계정 id를 폴더로 바꾸는 일은 실행하는 쪽의 몫입니다.
- 모든 쓰기(잠금, 임시 파일, 이름 바꾸기)는 임시 폴더로 시험했습니다. Windows에서의 잠금 경쟁은 CI(windows-latest)에서만 돌고 사람이 확인하지 않았습니다(**미확인**).
- 잠금·원자 쓰기 도우미(`withFileLock`, `writeJsonAtomic`)는 채널 파일과 나눠 쓸 수 있게 일부러 작게 따로 두었습니다. 지금은 `channels.json` 쪽과 코드를 공유하지 않습니다.
