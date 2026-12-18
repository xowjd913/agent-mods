# Claude 사용률 (usage-status)

아래 상태 줄 오른쪽에 Claude 5시간·7일 사용률을 막대로 보여 줍니다.

![아래 상태 줄 오른쪽에 Claude 5h 42%, 7d 16% 사용률이 가는 선 막대로 보이는 화면](../images/herdr-extras.png)

## 사용법

- **위치**: 아래 상태 줄
- **맞는 사람**: Claude 요금제 한도를 자주 확인하는 사람

### 보이는 것

- 5시간·7일 사용률 막대
- 80% 이상이면 경고 색으로 바뀝니다.
- 파일이 없거나 10분 넘게 갱신되지 않으면 `Claude Unknown`을 보여 줍니다.
  - 파일이 없으면 `Unknown · no usage file · install --statusline`처럼 켜는 방법을 함께 알려 줍니다.
  - 10분 넘게 갱신되지 않았으면 `Unknown · stale 20m`처럼 지난 시간을 알려 줍니다.
- **Claude 계정이 여럿일 때**([계정 패널](gh-accounts.md#claude-계정)에 계정을 더한 경우): 막대 없이 숫자만 `Claude 기본 5h 2% 7d 25% | 개인 5h 4% 7d 10%`처럼 계정마다 한 칸씩 좁게 보여 줍니다.
  - 계정 패널에서 **새 세션에 쓰는 계정**의 이름만 또렷하게 강조합니다. 아래 상태 줄은 특정 세션에 묶여 있지 않아서, 다음에 여는 세션이 쓸 계정을 기준으로 삼았습니다.
  - 숫자가 없는 계정은 줄을 깨지 않고 상태만 보여 줍니다. 계정 패널이 마지막에 로그아웃으로 본 계정은 `로그인 필요`, 그 밖에는 `사용률 없음`입니다(그 계정 세션이 아직 기록하지 않았거나 10분 넘게 갱신되지 않음).
  - 마우스를 올리면 계정마다 한 줄씩 숫자, 초기화까지 남은 시간, 읽는 파일 경로가 나옵니다.
  - 계정을 더하지 않았으면(기본 계정뿐이면) 위 막대 모양 그대로입니다.
- **Codex 사용률**: Codex를 한 번이라도 쓴 계정이 있으면 Claude 뒤에 `| Codex 5h ▬ 5% 7d ▬ 3%`처럼 붙습니다. Codex 계정이 여럿이고 둘 이상에 숫자가 있으면 막대 없이 계정마다 숫자만 보입니다. 숫자가 없는 Codex 계정은 보이지 않습니다.
  - 같은 모드의 `agent-usage.cjs`를 1분마다 한 번 실행해, Codex가 세션 기록(`<CODEX_HOME>/sessions/…/rollout-*.jsonl`)에 남긴 마지막 `rate_limits`를 읽습니다(파일만 읽고 네트워크는 쓰지 않음). 그래서 숫자는 그 계정의 **마지막 Codex 응답 기준**이며, 마우스를 올리면 초기화까지 남은 시간과 함께 나옵니다.
  - 인박스 채널 헤더도 코디네이터가 Codex·Antigravity인 채널에서는 그 에이전트의 사용률을 같은 모양으로 보여 줍니다([inbox](inbox.md)).

### 읽는 파일

- `~/.claude/usage-limits.json`(기본 계정)을 1분마다 읽기만 합니다. 네트워크 호출은 하지 않습니다. 기록기는 다른 Claude 계정 세션에서는 그 계정 폴더(`$CLAUDE_CONFIG_DIR/usage-limits.json`)에 쓰므로, 다른 계정이 이 파일을 덮어쓰지 않습니다. 계정 패널에 계정을 더했으면 `~/.herdr-inbox/claude-accounts.json`(계정 이름·폴더)과 각 계정 폴더의 `usage-limits.json`도 읽고, `로그인 필요`는 계정 패널이 남긴 `~/.herdr-inbox/claude-accounts-cache.json`의 로그인 여부만 봅니다(토큰·자격 증명 파일은 읽지 않습니다).
- 다른 계정의 숫자가 보이려면 그 계정 세션의 상태 줄에도 기록기가 등록돼 있어야 합니다. 계정 폴더의 `settings.json`이 기본 계정 것을 가리키는 링크면 같이 따라가고, 따로 바꾼 `settings.json`이면 그 계정에서도 기록기를 켜야 합니다.
- 이 파일은 이 모드와 함께 설치되는 **기록기**(`usage-writer.cjs`)가 써 줍니다. 아래 [사용률 기록기 켜기](#사용률-기록기-켜기)를 보세요.
  - 같은 모양으로 쓰는 다른 도구가 이미 있으면 기록기를 켜지 않아도 됩니다.
  - 인박스에서 띄우는 리더 세션은 기록기를 세션 전용 상태 줄로 붙여 시작하므로, 설정에 켜지 않아도 리더가 일하는 동안 숫자가 갱신됩니다(#341).
- 파일 형식:

  ```json
  { "updatedAt": "2026-01-01T09:00:00Z", "limits": [ { "kind": "five_hour", "percentUsed": 42, "resetsAt": "2026-01-01T12:00:00Z" }, { "kind": "seven_day", "percentUsed": 16 } ], "costUsd": 1.23 }
  ```

### 사용률 기록기 켜기

Claude Code는 상태 줄 명령에 사용률을 JSON으로 넘겨 줍니다(`rate_limits.five_hour`·`seven_day`의 `used_percentage`·`resets_at`, `cost.total_cost_usd`).
기록기는 그 JSON을 받아 위 파일에 씁니다. 의존성이 없는 Node 스크립트 하나이고 macOS·Windows에서 같게 동작합니다.

- 설치 때 **켜겠다고 한 경우에만** Claude Code 설정(`~/.claude/settings.json`, `CLAUDE_CONFIG_DIR`이 있으면 그 폴더)의 `statusLine`에 등록합니다. 말하지 않으면 설정은 그대로입니다.
- 이미 쓰는 상태 줄이 있으면 **덮어쓰지 않습니다**. 안내만 하고 끝납니다.
  - `--statusline-wrap`(Windows는 `-StatusLineWrap`)을 주면 있던 상태 줄 명령을 그대로 이어서 실행하도록 감쌉니다. 원래 상태 줄 설정은 설정 파일 옆 `usage-writer-chain.json`에 보관하고, 뺄 때 되돌립니다.
  - 직접 하려면 상태 줄 스크립트가 받은 JSON을 `node "<설정 폴더>/mods/usage-status/usage-writer.cjs"`에도 넘기게 하세요.
- 설정 파일을 바꾸기 전에 `settings.json.bak-herdr-<시각>`으로 백업합니다. 다른 설정과 들여쓰기는 그대로 둡니다. JSON이 깨져 있으면 건드리지 않습니다.
- 이미 켜진 Claude Code 세션은 다시 시작해야 적용됩니다.
- 구독(Pro·Max·Ultra)이 아니거나 첫 응답 전에는 Claude Code가 `rate_limits`를 주지 않아 아무것도 쓰지 않습니다. 그동안은 `Unknown`입니다.

### 여러 세션이 한 파일을 쓸 때

- 같은 계정의 세션들은 같은 파일에 씁니다. 오래 쉬던 세션은 마지막 응답 때 값을 계속 보내고, Claude Code는 초기화 시각이 지난 창을 빼고 보냅니다. 그래서 예전에는 5h가 사라지거나 7d가 옛 값으로 덮이곤 했습니다.
- 지금 기록기는 창마다 합칩니다. 더 늦은 초기화 시각(새 창)이 이기고, 같은 창이면 큰 값을 남기며, 새 입력에 없는 창은 초기화 전까지 남깁니다.
- 7d만 있고 5h가 없으면 이번 5시간 창에 아직 요청이 없다는 뜻이라 인박스 줄은 `5h 0%`로 보여 줍니다.

### 상세 조회(선택, 기본 꺼짐)

- 인박스의 사용률 줄을 누르면 사용량 패널이 열립니다. 세션(5h)·주간(7d) 막대와 초기화 시각을 보여 줍니다.
- 플랜, 모델별 주간 한도, 추가 사용량($)은 상태 줄 입력에 없어서, 패널의 **켜기**를 눌러야 보입니다.
  - 켜면 `~/.herdr-inbox/usage-detail.json`에 `{"enabled": true}`를 쓰고, 기록기가 5분에 한 번 `usage-detail.cjs`를 따로 띄웁니다.
  - `usage-detail.cjs`는 Claude Code 로그인(macOS Keychain `Claude Code-credentials`, 그 밖에는 `<설정 폴더>/.credentials.json`)의 토큰으로 `https://api.anthropic.com/api/oauth/usage`를 읽습니다. Claude Code `/usage`가 쓰는 비공개 API라 바뀔 수 있습니다.
  - 토큰은 그 요청에만 쓰고 파일에 남기지 않습니다. 만료된 토큰은 새로 받지 않습니다(Claude Code를 한 번 쓰면 다시 받습니다). 계정 메일은 `.claude.json`의 `oauthAccount.emailAddress`만 읽습니다.
  - 결과는 같은 `usage-limits.json`의 `detail` 키에 합쳐지고, API의 5h·7d가 `limits`를 대신합니다.
  - 모델별 행은 `seven_day_<모델>` 창에서 만듭니다. 아직 안 쓴 한도(사용률 없이 초기화 시각만 있음)는 0%로 보여 줍니다. 응답에 어떤 키가 왔는지는 `detail.shape`에 키 이름과 값 종류만 남깁니다(값은 남기지 않음).
  - 추가 사용량 금액은 API 값을 센트로 보고 100으로 나눕니다(실제 응답과 맞는지는 아직 확인하지 못했습니다).

- 폰 앱: 홈의 사용량 상자를 누르면 같은 내용(세션·주간 막대와 초기화 시각, 모델별 주간, 추가 사용량, 플랜, 계정)이 시트로 나옵니다. bridge가 `usage-limits.json`의 요약만 보내고 토큰은 보내지 않습니다.
- 상세 조회가 켜져 있으면 bridge도 30초마다 확인해 계정마다 5분에 한 번 조회를 띄웁니다. 그래서 상태 줄 기록기가 도는 세션이 없어도 숫자가 갱신됩니다.

### 기본 상태 줄과의 차이

- Herdr 기본 상태 줄 모드를 복제해 사용률을 더한 것입니다.
- 사용률 정보가 없으면 기본 모드와 거의 같게 보입니다.

## 필요한 것

- Node.js (기록기가 씁니다)
- 함께 설치되는 모드: 없음

## 설치

추가 모드라 기본 설치에는 들어가지 않습니다.

```sh
curl -fsSL https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.sh | sh -s -- --add usage-status
```

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.ps1))) -Add usage-status
```

사용률 기록기까지 한 번에 켜려면 `--statusline`을 붙입니다(Windows는 `-StatusLine`). 이미 쓰는 상태 줄을 이어서 쓰려면 `--statusline-wrap`(`-StatusLineWrap`)입니다.

```sh
curl -fsSL https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.sh | sh -s -- --only usage-status --statusline
```

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.ps1))) -Only usage-status -StatusLine
```

이미 설치했다면 `--statusline`만 따로 줄 수 있고, `--statusline-remove`(`-StatusLineRemove`)나 `--remove usage-status`가 등록을 뺍니다.

빼는 방법과 다른 옵션은 [모드 골라 설치](../../herdr/README.md#모드-골라-설치)에 있습니다.

---

[← 모드 목록으로](../../herdr/README.md#모드)
