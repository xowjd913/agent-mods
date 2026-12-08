# 패널 버튼 (tabs-mine)

탭 줄 오른쪽에 `Work`·`PRs`·`예약` 패널 버튼과 `설정` 버튼을 더하고, 손봐야 할 PR 수를 띄웁니다.

![탭 줄 오른쪽의 Files·Changes·Work·PRs·예약 버튼](../images/herdr-tabs-mine.png)

## 사용법

### 버튼

Herdr 탭 줄 오른쪽에는 원래 `Files`와 `Changes` 버튼이 있습니다.
설치하면 그 옆에 버튼 세 개가 더 붙습니다.

| 버튼 | 패널 | 출처 |
| --- | --- | --- |
| `Files` | 파일 트리 | Herdr 기본 |
| `Changes` | git 변경 사항 | Herdr 기본 |
| `Work` | 작업 현황 | [Work](work.md) |
| `PRs` | PR 목록. 숫자는 내가 손봐야 할 PR 수 | [PRs](prs.md) |
| `예약` | 예약 실행 | [예약](schedules.md) |

- 버튼을 누르면 오른쪽 패널이 그 화면으로 바뀝니다.
- 공간(space)마다 마지막으로 고른 패널을 기억합니다.
- 레이아웃에 있는 패널의 버튼만 보입니다.

### 설정 버튼

`설정`을 누르면 [설정 창](settings.md)이 뜹니다. 계정 고르기, 이름 규칙, 대화 글자 크기, 설치된 모드 설치·제거가 들어 있습니다. 오른쪽 패널의 `계정` 버튼은 이 창으로 옮겨 갔습니다. 창은 늘 하나이고, 다시 누르면 같은 창이 바뀝니다.

### 대화/터미널 모드 전환

[inbox(대화)](inbox.md#대화-화면과-터미널-모드)를 설치해 `<레이아웃>-ui` 레이아웃이 있으면 탭 줄의 `대화` 버튼(답을 기다리는 리더 수 표시)이 전체 화면으로 바꾸는 버튼이 되고, 전체 화면에서는 같은 자리에 `터미널 모드` 버튼이 나옵니다. 누르면 `layout.switch`로 두 레이아웃을 오갑니다. 대화로 들어가는 버튼은 이것 하나이고, 이때 오른쪽 패널(Dock)을 여는 `대화` 버튼은 따로 보이지 않습니다(#225). 짝이 되는 레이아웃이 없으면 `대화` 버튼은 예전처럼 Dock을 엽니다.

- 대화 화면에서는 왼쪽 Herdr 사이드바가 숨으므로(#240), 탭 줄이 macOS 창 버튼 자리를 비우고 사이드바에 있던 입구를 아이콘으로 맡습니다: 검색, Herdr 설정(업데이트가 준비되면 점), 기계 추가. 사이드바가 보이는 터미널 모드에서는 이 아이콘이 나오지 않습니다.
- 키로도 바꿀 수 있습니다. `keys.json`의 `global`에 `"cmd-shift-u": "tabs-mine.mode"`를 넣으세요(설치기는 `keys.json`을 건드리지 않습니다).
- 실제 앱에서는 아직 눌러 보지 못했습니다(시험은 소스 검사까지).

### `PRs` 숫자

다음 두 가지를 더한 값입니다.

- CI가 실패했거나 수정 요청을 받은 내 PR
- 내 리뷰를 기다리는 PR

### 예약 실행

- 예약 패널이 아니라 이 탭 줄이 30초마다 예약을 확인해 실행합니다.
  - 탭 줄은 늘 화면에 있기 때문입니다.
- 예약으로 뜬 세션은 탭으로 붙여 보여 줍니다.

### 원래 탭과의 차이

- Herdr 기본 `tabs` 모드를 복제해 버튼만 더한 것입니다.
- 탭 동작은 원래와 같습니다.

## 필요한 것

- 함께 설치되는 모드: [settings](settings.md)(`설정` 버튼이 엽니다), 그리고 그 안의 [gh-accounts](gh-accounts.md)
- `PRs` 숫자: Node.js, GitHub CLI(`gh`) 로그인, [Work](work.md) 모드
  - 없으면 숫자만 보이지 않습니다.
- 예약 실행: [예약](schedules.md) 모드
  - 없으면 그 동작만 건너뜁니다.

## 설치

```sh
curl -fsSL https://raw.githubusercontent.com/xowjd913/agent-mods/main/herdr/install.sh | sh -s -- --add tabs-mine
```

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/xowjd913/agent-mods/main/herdr/install.ps1))) -Add tabs-mine
```

빼는 방법과 다른 옵션은 [모드 골라 설치](../../herdr/README.md#모드-골라-설치)에 있습니다.

---

[← 모드 목록으로](../../herdr/README.md#모드)
