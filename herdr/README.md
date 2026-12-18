# Herdr 모드

터미널 작업 공간 앱 [Herdr](https://github.com/herdrdev/herdr)용 모드의 설치와 동작 방식을 설명합니다.
소개와 빠른 설치는 [저장소 첫 화면](../README.md)에 있습니다.

![탭 줄 오른쪽의 Files·Changes·Work·PRs·예약 버튼과, 예약 패널을 연 화면](../docs/images/herdr-overview.png)

*설치 직후 데모 저장소에서 `예약` 패널을 연 화면*

## 목차

- [모드](#모드)
- [설치](#설치)
  - [필요한 것](#필요한-것)
  - [설치 명령](#설치-명령)
  - [모드 골라 설치](#모드-골라-설치)
- [저장소별 GitHub 계정](#저장소별-github-계정)
- [업데이트와 제거](#업데이트와-제거)
- [동작 방식](#동작-방식)
- [데이터가 저장되는 곳](#데이터가-저장되는-곳)

---

## 모드

모드마다 문서 한 장에 사용법, 필요한 것, 설치 방법을 같은 순서로 적었습니다.

| 모드 | 한 줄 | 기본/추가 | 문서 |
| --- | --- | --- | --- |
| 패널 버튼 (`tabs-mine`) | 탭 줄에 Work·PRs·예약 버튼과 `설정` 버튼을 붙이고, 손봐야 할 PR 수를 띄웁니다 | 기본 | [tabs-mine](../docs/mods/tabs-mine.md) |
| 설정 (`settings`) | 탭 줄의 `설정` 버튼으로 여는 창입니다. GitHub·Claude 계정(아래 계정 패널 그대로), 규칙·모드 한 번에 갱신, 이름 규칙(프로필), 대화 글자 크기, 설치된 모드를 한곳에서 봅니다 | 기본 | [settings](../docs/mods/settings.md) |
| Work (`work`) | 세션마다 맡은 이슈, 워크트리, PR, CI를 한 트리로 봅니다 | 기본 | [work](../docs/mods/work.md) |
| PRs (`prs`) | 저장소별 열린 PR과 리뷰 상태, 정리할 워크트리를 봅니다 | 기본 | [prs](../docs/mods/prs.md) |
| 예약 (`schedules`) | 정해진 시각에 Claude·Codex·Antigravity 세션을 띄워 프롬프트를 보냅니다 | 기본 | [schedules](../docs/mods/schedules.md) |
| 워크트리 메뉴 (`wt-menu`) | 워크트리를 IDE, Herdr 공간, Finder·탐색기, GitHub로 바로 엽니다 | 기본 | [wt-menu](../docs/mods/wt-menu.md) |
| Claude 사용률 (`usage-status`) | 아래 상태 줄에 Claude 5시간·7일 사용률을 막대로 보여 줍니다 | 추가 | [usage-status](../docs/mods/usage-status.md) |
| 리소스 모니터 (`resource-monitor`) | 아래 상태 줄 오른쪽에 Herdr와 모든 터미널의 CPU·메모리 합계(PC 전체 대비)를 보여 주고, 누르면 프로젝트별 AI 세션으로 펼칩니다 | 추가 | [resource-monitor](../docs/mods/resource-monitor.md) |
| 작업별 묶음 (`agent-groups`) | 사이드바에서 터미널을 리더별로 묶고 리더 아래에 팀원을 둡니다 | 추가 | [agent-groups](../docs/mods/agent-groups.md) |
| 리더 탭 (`leader-tabs`) | 리더 세션이 둘 이상이면 칸 머리줄에 리더 탭을 띄웁니다 | 추가 | [leader-tabs](../docs/mods/leader-tabs.md) |
| 경로 메뉴 (`path-menu`) | 터미널의 파일 경로를 Cmd·Ctrl+클릭하면 폴더 열기·파일 열기·경로 복사 메뉴를 띄웁니다 | 추가 | [path-menu](../docs/mods/path-menu.md) |
| 계정 (`gh-accounts`) | 스페이스·저장소마다 쓸 GitHub 계정을 보고 고릅니다([gh-account](../docs/gh-account.md) 도구 필요). 설정 창의 계정 칸으로 열립니다 | 기본 | [gh-accounts](../docs/mods/gh-accounts.md) |
| 대화 (`inbox`) | 리더 결과 보고를 채팅처럼 보여 주고, 결정이 필요한 보고에 답하거나 채팅칸에서 `@리더`로 말하면 PO 터미널에 입력으로 전해 줍니다 | 추가 | [inbox](../docs/mods/inbox.md), [인박스 계약](../docs/inbox-contract.md) |
| 메모 (`memo`) | 오른쪽 패널에서 폴더 안의 `.md` 파일로 메모를 쓰고, 버튼 하나로 PO 터미널에 보냅니다. Google Drive 동기화 폴더도 메모 폴더로 고를 수 있습니다 | 추가 | [memo](../docs/mods/memo.md) |

<!-- 새 모드: docs/mods/<모드>.md를 같은 틀(제목, 한 줄 소개, 스크린샷, 사용법, 필요한 것, 설치, 돌아가기 링크)로 만들고 위 표와 ../README.md 모드 표에 한 줄씩 더합니다. -->

- **기본**: 옵션 없이 설치하면 들어갑니다.
- **추가**: `--extras`(Windows는 `-Extras`)로 모두 넣거나, `--add <모드>`로 하나씩 넣습니다.
  - `usage-status`·`agent-groups`·`leader-tabs`는 Herdr 기본 모드를 복제해 기능을 더한 것입니다.
  - 해당 정보가 없으면 기본 모드와 거의 같게 보입니다.
- 스크린샷은 설명용 데모 저장소(`demo-app`)를 열어 실제로 찍은 화면입니다.
  - 저장소 이름, 이슈, 브랜치는 모두 설명용으로 지어낸 것입니다.

---

## 설치

### 필요한 것

| 항목 | 용도 |
| --- | --- |
| Herdr 앱 | 한 번 실행해 설정 폴더가 있어야 합니다.<br>처음 설치할 때는 앱이 켜져 있어야 레이아웃을 만듭니다.<br>`hc` 명령은 Herdr에 들어 있습니다. |
| Node.js | 설치기와 Work·PRs·예약 패널이 씁니다. 꼭 있어야 합니다. |
| GitHub CLI(`gh`) | Work·PRs 패널이 GitHub 데이터를 읽습니다. `gh auth login`으로 로그인해 두세요. |

- macOS에서 확인했습니다.
- Windows 설치기와 Windows 경로 처리는 작성돼 있지만, 실제 Windows PC에서는 아직 확인하지 않았습니다.
- Windows에서 Herdr 설정 폴더가 다르면 `HERDR_APP_HOME`을 지정하세요.

### 설치 명령

Herdr 앱을 켠 상태에서 한 줄로 설치합니다.

macOS·Linux:

```sh
# 기본 모드
curl -fsSL https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.sh | sh
# 추가 모드까지
curl -fsSL https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.sh | sh -s -- --extras
```

Windows(PowerShell):

```powershell
# 기본 모드
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.ps1)))
# 추가 모드까지
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.ps1))) -Extras
```

저장소를 받아서 실행해도 됩니다.

```sh
git clone https://github.com/xowjd913/agent-mods
sh agent-mods/herdr/install.sh            # Windows: .\agent-mods\herdr\install.ps1
sh agent-mods/herdr/install.sh --extras   # Windows: .\agent-mods\herdr\install.ps1 -Extras
```

설치가 끝나면:

- Herdr가 `dashboard` 레이아웃으로 바뀌고, 탭 줄에 `Work`·`PRs`·`예약` 버튼이 보입니다.
- 원래 쓰던 `main` 레이아웃은 그대로이며, `ctrl-shift-l`로 언제든 오갈 수 있습니다.

잘 안 될 때:

- 앱이 꺼져 있었다면 모드만 복사됩니다. 앱을 켜고 같은 명령을 한 번 더 실행하세요.
- 문제가 생겨도 설치기는 안내만 출력하고 끝나며, Herdr 설정을 망가뜨리지 않습니다.

### 모드 골라 설치

기본 모드나 추가 모드를 통째로 넣지 않고, 필요한 모드만 골라 넣거나 뺄 수 있습니다.

| macOS·Linux | Windows | 하는 일 |
| --- | --- | --- |
| (옵션 없음) | (옵션 없음) | 설치된 모드만 갱신합니다. 처음이면 기본 모드 7개를 설치합니다. |
| `--extras` | `-Extras` | 모드 11개를 모두 설치합니다. |
| `--only <모드>` | `-Only <모드>` | 고른 모드만 설치·갱신합니다. 이미 설치된 다른 모드는 그대로 둡니다. |
| `--add <모드>` | `-Add <모드>` | 설치된 모드에 고른 모드를 더합니다. |
| `--remove <모드>` | `-Remove <모드>` | 고른 모드를 지우고, 그 모드가 바꾼 레이아웃 블록을 되돌립니다. |
| `--list` | `-List` | 모드마다 설명과 설치 상태를 보여 줍니다. |
| `--statusline` | `-StatusLine` | usage-status의 사용률 기록기를 Claude Code 상태 줄에 등록합니다(켜겠다고 한 때만). 위 옵션과 함께 쓰거나 혼자 쓸 수 있습니다. 다른 상태 줄이 있으면 바꾸지 않고 안내만 합니다. |
| `--statusline-wrap` | `-StatusLineWrap` | 있던 상태 줄 명령도 이어서 실행하도록 감싸서 등록합니다. |
| `--statusline-remove` | `-StatusLineRemove` | 기록기 등록을 빼고, 감싼 상태 줄은 되돌립니다. |

- `<모드>`는 [모드 표](#모드)의 괄호 안 이름입니다(`work`, `usage-status` 등).
- 여러 개는 쉼표로 잇습니다(`--only work,prs`).

macOS·Linux 예:

```sh
# Claude 사용률(usage-status)만 설치
curl -fsSL https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.sh | sh -s -- --only usage-status

# PRs 패널 더하기 (work, tabs-mine, wt-menu도 함께 들어감)
curl -fsSL https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.sh | sh -s -- --add prs

# 리더 탭 빼기
curl -fsSL https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.sh | sh -s -- --remove leader-tabs

# 설치 상태 보기
curl -fsSL https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.sh | sh -s -- --list
```

Windows(PowerShell) 예:

```powershell
# Claude 사용률(usage-status)만 설치
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.ps1))) -Only usage-status

# 설치 상태 보기
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/xowjd913/agent-mods/HEAD/herdr/install.ps1))) -List
```

저장소를 받았다면 `sh agent-mods/herdr/install.sh --only usage-status`처럼 씁니다.
Windows는 `.\agent-mods\herdr\install.ps1 -Only usage-status`입니다.

설치기는 저장소의 기본 가지(`HEAD`)를 받고, 받지 못하면 `main`으로 한 번 더 받습니다. 다른 가지에서 받으려면 환경 변수 `AGENT_MODS_REF`를 줍니다(기본 `HEAD`). 영문자·숫자·`.`·`_`·`/`·`-`만 허용하고 맨 앞은 영문자나 숫자여야 합니다.

```sh
curl -fsSL https://raw.githubusercontent.com/xowjd913/agent-mods/feature/x/herdr/install.sh | AGENT_MODS_REF=feature/x sh -s -- --add prs
```

```powershell
$env:AGENT_MODS_REF = 'feature/x'
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/xowjd913/agent-mods/feature/x/herdr/install.ps1))) -Add prs
```

알아 둘 점:

- 옵션은 한 번에 하나만 씁니다. 둘을 함께 주면 아무것도 하지 않고 안내만 출력합니다. `--statusline`·`--statusline-wrap`은 모드 옵션에 덧붙이는 것이라 예외입니다.
- 모르는 모드 이름을 주면 쓸 수 있는 이름을 보여 주고 끝납니다.
- 필요한 모드는 자동으로 함께 설치합니다.
  - `tabs-mine`: `settings`
  - `settings`: `gh-accounts`
  - `work`: `tabs-mine`, `wt-menu`
  - `prs`: `work`, `tabs-mine`, `wt-menu`
  - `schedules`: `tabs-mine`
  - `inbox`: `tabs-mine`
  - `memo`: `tabs-mine`
- 남은 모드가 쓰는 모드는 지우지 않습니다.
  - 예: `work`가 설치돼 있으면 `--remove wt-menu`는 아무것도 지우지 않고, 함께 지울 이름을 알려 줍니다.
  - 쓰는 모드를 같이 넘기면(`--remove wt-menu,work,prs`) 한 번에 모두 지웁니다. 설정 창의 `함께 제거`가 이렇게 돌립니다.
- `--remove`(Windows는 `-Remove`)는 고른 모드 폴더를 지우고, 그 모드가 바꾼 레이아웃 블록을 되돌립니다.
  - 모드 폴더 밖의 예약 기록, PRs `옆에 열기` 기록, 캐시는 남습니다([데이터가 저장되는 곳](#데이터가-저장되는-곳)).

---

## 저장소별 GitHub 계정

gh에 계정을 여러 개 로그인해 두고 저장소 주인(owner)마다 쓸 계정을 정하는 도구(`gh-account`)입니다.
Herdr 모드가 아니라서 따로 설치하며, 모든 터미널의 `gh` 명령, `git push`의 HTTPS 인증, 커밋 작성자에 함께 쓰입니다.

```sh
sh herdr/install.sh --gh-account            # 설치 (~/.local/bin)
gh-account set example-org/* acct-b         # example-org 저장소는 acct-b 계정
gh-account resolve                          # 지금 폴더에서 쓸 계정 확인
sh herdr/install.sh --gh-account-uninstall  # 제거
```

- gh 활성 계정은 바꾸지 않고(패널의 계정 추가만 로그인 직후 원래대로 되돌림), 토큰은 저장하지 않습니다.
- 매핑이 없거나 깨졌으면 `gh`와 `git`은 원래대로 동작합니다.
- macOS·Linux만 지원하고, HTTPS 원격만 인증합니다.
- 보고 고르려면 탭 줄의 `설정` 버튼을 눌러 `계정` 칸을 엽니다([settings](../docs/mods/settings.md), [gh-accounts](../docs/mods/gh-accounts.md)). 기본 모드에 들어 있습니다. 도구 설치·되돌리기와 계정 추가도 그 칸에서 할 수 있습니다.
- 자세한 사용법과 한계: [gh-account](../docs/gh-account.md)

---

## 업데이트와 제거

### 업데이트

설치 명령을 옵션 없이 다시 실행합니다. 몇 번을 실행해도 결과가 같습니다.

- 설치돼 있는 모드만 갱신합니다.
  - 추가 모드를 한 번 설치했다면 `--extras` 없이 실행해도 추가 모드가 함께 갱신됩니다.
- 화면이 바로 바뀌지 않으면 `ctrl-shift-l`로 다른 레이아웃에 갔다가 돌아오세요.
- 레이아웃에서 직접 되돌린 블록은 다시 바꾸지 않습니다.
  - 원하는 대로 고쳐 쓴 화면이 업데이트로 덮이지 않습니다.

### 제거

모드 하나만 빼려면 [모드 골라 설치](#모드-골라-설치)의 `--remove`를 씁니다.
모두 지울 때는 다음 순서를 따릅니다.

1. `ctrl-shift-l`로 `main` 등 다른 레이아웃으로 바꿉니다.
2. `<설정 폴더>/layouts/dashboard.json`을 지웁니다.
3. `<설정 폴더>/mods/` 아래에서 `.installed-by-herdr-installer` 표시 파일이 있는 폴더를 지웁니다.
   - 각 단계의 기록 파일(`.tabs-swapped` 등)도 이 폴더 안에 있어 함께 지워집니다.
4. 필요하면 남은 기록도 지웁니다.
   - 예약과 실행 기록: `<설정 폴더>/schedules/`
   - 캐시: `<설정 폴더>/cache/collect.json`
   - PRs의 `옆에 열기` 기록: `<설정 폴더>/data/prs/`
   - inbox를 `--remove`가 아니라 폴더로 지웠다면, Claude 설정(`~/.claude/settings.json`)의 `Stop`·`UserPromptSubmit`·`SubagentStart`·`SubagentStop`에서 `po-hook.cjs` 줄도 직접 지웁니다(없는 파일을 부르는 줄이 남으면 훅 오류 표시가 날 수 있습니다).

`<설정 폴더>`는 `HERDR_APP_HOME`이고, 지정하지 않았다면 `~/.config/herdr-app`입니다.

macOS·Linux:

```sh
H="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
rm -f "$H/layouts/dashboard.json"
for d in "$H"/mods/*/; do [ -f "$d.installed-by-herdr-installer" ] && rm -rf "$d"; done
```

Windows(PowerShell):

```powershell
$H = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME '.config\herdr-app' }
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $H 'layouts\dashboard.json')
Get-ChildItem (Join-Path $H 'mods') -Directory |
  Where-Object { Test-Path (Join-Path $_.FullName '.installed-by-herdr-installer') } |
  Remove-Item -Recurse -Force
```

**예전 설치 스크립트로 설치했던 경우**에는 다음도 남아 있을 수 있습니다. 위 명령은 이것들을 지우지 않습니다.

- `<설정 폴더>/layouts/agent-groups.json`: 예전 설치가 만든 레이아웃입니다.
  - 새 설치기는 이 레이아웃이 있으면 `dashboard`를 새로 만들지 않고 이것을 계속 씁니다.
- `.installed-by-agent-playbook` 표시 파일만 있는 모드 폴더.
  - 새 설치기로 한 번 다시 설치하면 새 표시 파일도 생깁니다.

---

## 동작 방식

### 설치기가 하는 일

설치 스크립트(`install.sh`, `install.ps1`)는 환경을 확인한 뒤 공통 도우미 `install.cjs`를 부릅니다.

1. **모드 복사**: `herdr/mods/<모드>/`를 `<설정 폴더>/mods/<모드>/`에 복사합니다.
   - `.installed-by-herdr-installer` 표시 파일을 남깁니다.
   - 표시가 없는 같은 이름 폴더는 직접 만든 모드로 보고 덮어쓰지 않습니다.
   - `settings`를 복사할 때 설치 출처를 `<설정 폴더>/mods/settings/.source.json`에 적습니다. 저장소에서 돌렸으면 `{"kind":"local","dir":"<저장소의 herdr 폴더>"}`, 원격 한 줄로 돌렸으면 `{"kind":"remote","ref":"<AGENT_MODS_REF>"}`입니다. 설정 창의 모드 칸이 이 출처의 설치기를 돌립니다(`main`으로 못 박지 않음). 원격 실행에서만 스크립트가 `--ref`를 `install.cjs`에 넘깁니다. `--remove`도 원격 실행이면 `--ref`를 넘겨, 설정 창이 지워진 브랜치 대신 `main`으로 돌렸을 때 기록이 실제로 돌린 브랜치를 따릅니다(`settings`를 지우거나 막힌 제거면 적지 않음).
   - `inbox`는 Claude Code 설정(`~/.claude/settings.json`)에 리더 보고 훅 한 줄도 더합니다(다른 훅은 그대로 두고, 쓰기 전에 백업하며, `--remove inbox`가 우리 줄만 뺍니다). 이미 켜진 중재자 세션은 다시 시작해야 합니다. 규칙은 [inbox](../docs/mods/inbox.md#리더-보고-훅)에 있습니다.
   - Codex CLI·Antigravity CLI에서 쓰는 법(훅 설치, Codex `/hooks` 신뢰, 되는 것·안 되는 것): [여러 에이전트 CLI](../docs/multi-agent.md)
2. **레이아웃 만들기**: `dashboard` 레이아웃이 없으면 실행 중인 앱에 `herdr-app do layout.clone`을 보냅니다.
   - `main`을 복제하고, 그 레이아웃으로 바꿉니다.
3. **블록 넣기**: `dashboard`에 설치된 모드의 블록을 넣습니다.
   - `tabs-mine`: 탭 줄 `tabs`를 `tabs-mine`으로 바꿉니다.
   - `work`·`prs`·`schedules`·`inbox`·`memo`: 오른쪽 패널에 `work-board`, `pr-board`, `schedules-board`, `inbox-board`, `memo-board`를 더합니다. `gh-accounts`는 더하지 않습니다(입구가 설정 창뿐이라서). 예전에 들어간 `accounts-board`는 갱신할 때 한 번 빼고(`.board-dropped` 기록), `--remove`도 남은 것을 되돌립니다.
   - `agent-groups`: `agents`를 `agent-groups`로 바꿉니다.
   - `usage-status`: `workspace-status`를 `usage-status`로 바꿉니다. `--statusline`을 줬을 때만 Claude Code 설정의 `statusLine`에 사용률 기록기도 등록합니다(이미 쓰는 상태 줄은 덮어쓰지 않고, 쓰기 전에 백업합니다).
   - `leader-tabs`: 칸 머리줄 `pane`을 `leader-tabs`로 바꿉니다.
   - `path-menu`: 레이아웃 맨 위 `link_handlers`에 `path-menu`를 더합니다.
4. **기록 남기기**: 단계마다 모드 폴더 안에 기록 파일을 남깁니다.
   - 예: `.tabs-swapped`, `.work-board-added`, `.pr-board-added`, `.board-added`, `.board-dropped`, `.agents-swapped`, `.status-swapped`, `.header-swapped`, `.link-handler-added`
   - 다음 설치는 기록이 있는 단계를 건너뛰므로, 사용자가 되돌린 블록은 그대로 둡니다.

같은 이름이지만 이 설치기의 모드를 쓰지 않는 `dashboard` 레이아웃이 이미 있으면, 그 레이아웃은 건드리지 않습니다.

### 패널이 데이터를 얻는 방법

- Work·PRs·`PRs` 버튼 숫자는 모두 `mods/work/collect.cjs` 하나가 모은 JSON을 씁니다.
  - collect.cjs는 Herdr 터미널 목록, 각 저장소의 git 워크트리, Claude Code 세션 기록(`~/.claude`)을 로컬에서 읽습니다.
  - GitHub 이슈·PR·리뷰·CI는 `gh`로 GraphQL 한 번에 읽습니다. 쓰기는 하지 않습니다.
  - 캐시는 로컬 30초, GitHub 3분입니다. 처음 읽을 때는 5~15초쯤 걸립니다.
- **대화/터미널 모드(#59)**: `inbox`를 설치하면 `layout` 단계가 쓰던 레이아웃 옆에 `<이름>-ui.json`을 하나 더 만듭니다. 가운데 터미널 칸만 대화 채팅(`mode: "main"`)으로 바뀐 레이아웃이고, 탭 줄 `전체 화면`/`터미널 모드` 버튼이나 `keys.json`의 `"cmd-shift-u": "tabs-mine.mode"`(직접 추가)로 `layout.switch`합니다. 직접 고친 `-ui` 파일은 덮어쓰지 않고, `--remove inbox`는 우리가 만든 파일만 지웁니다. 대화 전체 화면에서 보내는 글은 칸 없이 `hc send`로 PO 터미널 주소에 갑니다. 마지막 모드가 재시작 뒤에도 유지되는지와 숨겨진 터미널에 실제로 들어가는지는 실제 앱에서 확인하지 못했습니다. 자세한 규칙과 확인하지 못한 것은 [inbox](../docs/mods/inbox.md#대화-화면과-터미널-모드)에 있습니다.
- 대화(`inbox`)는 리더가 `~/.herdr-inbox/<리더>.jsonl`에 남긴 보고를 `mods/inbox/inbox.cjs`가 **읽기만 해서** 메신저 화면으로 보여 줍니다(Dock 30초, 창·페인 5초, 앱 아이콘 숫자는 Dock이 맡음). 답과 채팅은 PO 터미널로 보내지고 PO의 말은 리더 보고 훅이 `~/.herdr-inbox/po/<po id>.jsonl`에 남깁니다. 쓰는 법·채팅 필터·1:1 보기·답이 가는 곳·질문 패널·확인하지 못한 것은 모두 [inbox](../docs/mods/inbox.md)에, 파일 규칙은 [인박스 계약](../docs/inbox-contract.md)에 있습니다. 탭 줄 `대화` 숫자·Dock `대기 n`·앱 아이콘 숫자는 **이름이 `lead-`로 시작하고 `wait=decision|verify` 라벨이 있는 터미널**을 같은 규칙으로 셉니다([이름 규칙과 프로필](../docs/mods/inbox.md#이름-규칙과-프로필)).
- 예약 패널은 `mods/schedules/schedules.cjs`를 30초마다 불러 때가 된 예약을 실행합니다.
  - 실행은 `hc run --bg`로 세션을 띄운 뒤 `hc send`로 프롬프트를 보내는 방식입니다.

---

## 데이터가 저장되는 곳

| 위치 | 내용 | 지워도 되나 |
| --- | --- | --- |
| `<설정 폴더>/mods/<모드>/` | 설치된 모드와 단계 기록 파일 | 제거할 때 지웁니다 |
| `<설정 폴더>/layouts/dashboard.json` | 설치기가 만든 레이아웃 | 제거할 때 지웁니다 |
| `<설정 폴더>/cache/collect.json` | Work·PRs 캐시 | 언제든. 다시 만들어집니다 |
| `<설정 폴더>/schedules/` | 예약(`automations.json`)과 실행 기록(`runs.json`) | 지우면 예약이 사라집니다 |
| `<설정 폴더>/data/prs/` | PRs `옆에 열기` 상태 | 언제든 |
| `<설정 폴더>/memo/config.json` | memo가 고른 메모 폴더 | 지우면 기본 폴더(`~/Documents/Herdr Memos`)로 돌아갑니다. 메모 파일은 그 폴더에 있고 제거해도 남습니다 |
| `~/.claude/settings.json` (또는 `$CLAUDE_CONFIG_DIR/settings.json`) | `inbox` 설치 때 `hook` 명령이 `Stop`·`UserPromptSubmit`·`SubagentStart`·`SubagentStop` 네 이벤트에 더하는 훅 명령 하나(`po-hook.cjs`: PO 답, 서브에이전트 시작·끝 기록) | 설치기가 쓰기 전에 `settings.json.bak-herdr-<시각>`으로 백업합니다. `--remove inbox`나 `node install.cjs hook --remove`가 우리 줄만 뺍니다 |
| `<설정 폴더>/gh-accounts.json` | gh-account 저장소별 계정 매핑 | 지우면 매핑이 사라집니다. 제거해도 남습니다 |
| `<설정 폴더>/gh-account/` | gh-account 프로그램, 설치 상태, 계정별 커밋 신원 파일 | gh-account 제거할 때 지웁니다 |
| `~/.claude/usage-limits.json` (계정 폴더는 `$CLAUDE_CONFIG_DIR/usage-limits.json`) | usage-status가 읽는 파일(기본 계정). 기록기(`usage-writer.cjs`)를 켰으면 Claude Code 상태 줄이 그 세션의 `CLAUDE_CONFIG_DIR`(없으면 `~/.claude`) 아래에 쓰고, 아니면 다른 도구가 씁니다 | 언제든. 기록기가 다시 만듭니다 |
| `~/.herdr-inbox/claude-accounts.json` | Claude 계정 이름·폴더·선택과 폴더·저장소별 계정 규칙(`rules`). `mods` 설치 때마다 등록된 계정 폴더의 공통 설정 링크도 다시 맞춥니다 | 지우면 계정 목록과 규칙이 사라집니다(계정 폴더 `~/.claude-accounts/`는 남습니다) |
| `~/.herdr-inbox/codex-accounts.json` | Codex 계정 이름·폴더·선택과 폴더·저장소별 계정 규칙(`agent-account.cjs`). `mods` 설치 때마다 계정 폴더의 공통 설정 링크와 `config.toml`의 파일 저장 줄을 다시 맞춥니다 | 지우면 Codex 계정 목록과 규칙이 사라집니다(계정 폴더 `~/.codex-accounts/`는 남습니다) |
| `~/.claude/settings.json`의 `statusLine` (또는 `$CLAUDE_CONFIG_DIR/settings.json`) | `--statusline`을 줬을 때만 `statusline` 명령이 usage-writer 한 줄을 넣습니다. `--statusline-wrap`이면 있던 상태 줄은 같은 폴더의 `usage-writer-chain.json`에 보관합니다 | 설치기가 쓰기 전에 `settings.json.bak-herdr-<시각>`으로 백업합니다. `--statusline-remove`나 `--remove usage-status`가 우리 줄만 빼고 보관해 둔 상태 줄을 되돌립니다 |
| `~/.herdr-inbox/<리더>.jsonl` | inbox가 읽는 리더 보고 기록(`report`가 씀, 규칙은 [인박스 계약](../docs/inbox-contract.md)) | 이 저장소의 `tools/inbox-write.cjs`로 쓸 수 있습니다(설치기는 만들지 않음). 지우면 그 리더의 보고가 사라집니다 |
| `~/.herdr-inbox/po/<po id>.jsonl` | 대화 화면이 읽는 그 PO의 말 기록(리더 보고 훅이나 쓰기 도구의 `say`가 씀. 프롬프트 글이 들어가므로 `0600`). 대화 화면이 붙인 그림은 앱 폴더 `data/inbox/img/`에 저장됩니다 | 이 저장소가 만들지 않습니다. 없으면 PO의 말이 없는 것으로 봅니다. 규칙은 [인박스 계약](../docs/inbox-contract.md), 훅은 [inbox](../docs/mods/inbox.md#리더-보고-훅) |

패널 선택이나 토글 같은 화면 설정은 Herdr가 모드마다 따로 보관합니다.
