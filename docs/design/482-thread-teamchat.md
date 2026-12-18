# #482 워커 스레드를 팀 대화처럼 (설계)

## 지금 상태

- 워커 기록 `~/.herdr-inbox/<워커>.jsonl`에 남는 것: `start`(작업 받음), 워커 자신의 서브에이전트 `sub`/`subfill`/`subrx`, 코디네이터 훅이 대신 쓴 보고(`done`/`other`/…), 코디네이터 리뷰어 서브에이전트(#474, 이름에 `#<이슈>`가 있을 때).
- 빠진 것: 워커의 단계별 진행, 코디네이터가 `hc send`로 워커에게 보낸 말, 지적 하나하나에 대한 답, 참여자끼리의 이모지 평가.
- 이미 있는 길: 서브에이전트 대화 줄(`sub`·`subrx`, contract §4)은 **스레드 안 말풍선으로만** 그려지고 안 읽음·보고·대기·폰 알림이 되지 않습니다(데스크 `e.sub`, 브리지 `QUIET_KINDS`, 폰 `subBubbles`). 이번 일은 새 종류를 만들지 않고 이 길을 넓힙니다.

## 1. 진행 줄: `inbox-write.cjs note`

- 명령: `node <앱 폴더>/mods/inbox/inbox-write.cjs note --text "<한 줄>"` (Mac 기본 `~/.config/herdr-app/mods/inbox/inbox-write.cjs`, 모드 설치 때 이미 복사됨).
- 쓰는 줄: 워커 파일에 `{"kind":"sub","ref":"n<ms>","from":"<워커>","to":"","type":"note","text":"…"}`. 이름은 지금의 `identity()`(`hc get $HC_TERMINAL_ID`)로 찾고, 허브(`po`)·채널도 같은 방식으로 붙입니다. 글은 500자까지.
- 파일만 쓰고 `hc send`를 하지 않으므로 **코디네이터를 깨우지 않습니다**. 보고 줄이 아니라서 카드·안 읽음·폰 알림도 없습니다.
- CLI별 권한:
  - Claude: 그대로 됩니다.
  - Codex: workspace-write 샌드박스가 인박스 폴더 밖이라 막습니다. `codexAutoArgs`에 `--add-dir <인박스 폴더>`를 더하고, 데몬에 붙은 Codex(`--add-dir` 거부)는 d778c40과 같은 방법으로 `writable_roots`에 인박스 폴더를 넣습니다.
  - agy: 셸 명령은 허용 규칙(정규식)이 있어야 묻지 않고 실행합니다. 보고 규칙(`AGY_REPORT_RULE`) 옆에 `node <경로>/inbox-write.cjs note --text "<따옴표·$·백틱 없는 글>"`만 맞는 규칙을 더합니다.

## 2. 코디네이터 말풍선

- 받는 쪽에서 기록합니다. 워커의 UserPromptSubmit 훅(모든 CLI가 `agent-hook.cjs` → `po-hook.cjs`로 옴)에서, 프롬프트가 `<hc from="<주소> <이름>">`으로 시작하고 보낸 쪽이 그 워커의 부모(코디네이터) 터미널이면(주소가 다르면 `/coordinator resume`로 바뀐 것: `hc get`으로 허브 라벨과 같은 허브 id인지 한 번 확인) 워커 파일에 덧붙입니다.
  `{"kind":"sub","ref":"c<ms>","from":"코디네이터","to":"<워커>","type":"hc","text":"<껍질 벗긴 글, 1500자까지>"}`
- 첫 프롬프트(작업 지시)는 지금처럼 `start` 줄만 씁니다(같은 글을 두 번 그리지 않음).
- 코디네이터 쪽 기록(허브 파일)에는 `hc send`가 남지 않으므로(도구 호출이라 프롬프트도 마지막 답도 아님) 채널과 겹치지 않습니다.
- 그리기: 코디네이터 아바타·색(채널의 코디네이터 말풍선과 같은 `t.working`), 머리에 `코디네이터 → <워커>`.

## 3. 반응 규칙 (모두 기존 훅 이벤트에서 자동)

`subrx`의 대상을 넓힙니다: `on:"ask"`(그 `ref`의 첫 말풍선, 지금 그대로), `on:"reply"`(같은 `ref`의 두 번째 말풍선: 서브에이전트 답·코디네이터 말풍선), `on:"report"`(`ref` = 보고 줄 `ts`의 ms, 보고 카드). 반응 이모지 허용 목록에 🔧·🎉을 더합니다(subchat `EMOJIS`, 브리지 `SUB_EMOJI`).

| 반응 | 누가 | 어디에 | 언제(훅) |
|---|---|---|---|
| 👀 → 👍 / 🔧 | 리뷰어 | 리뷰 지시 말풍선(워커 자신의 리뷰어) | SubagentStop, 역할이 리뷰어일 때 지금의 ✅ 대신 지적 없으면 👍, 있으면 🔧 |
| 👍 / 🔧 | 리뷰어 | 워커의 가장 최근 보고 카드 | 코디네이터 리뷰어(#474) SubagentStop |
| 👀 | 워커 | 코디네이터 말풍선 | 워커가 그 말을 받은 UserPromptSubmit |
| 👀 | 워커 | 🔧이 붙은 리뷰어 답 말풍선 중 워커 반응이 아직 없는 것 | 워커 자신의 리뷰어: 그 SubagentStop / 코디네이터 리뷰어: 다음 코디네이터 말을 받을 때 |
| 👀 → ✅ | 워커 | 워커가 👀을 단 모든 말풍선 | 코디네이터 훅이 `완료` 또는 `리뷰 반영` 보고를 기록할 때(`recordReport`) |
| 🎉 | 코디네이터 | 그 PR 링크를 가진 워커의 가장 최근 보고 카드 | 아래 질문 참고 |

- 지적 판단: 답이 지금의 "완료/문제 없음"(`isAck`)이거나 첫 300자 안에 `지적 없음`·`문제 없음`·`no findings`·`LGTM` 같은 말이 있으면 👍, 아니면 🔧. 확실하게 하려고 리뷰어 지시문에 첫 줄 규칙을 넣습니다(4절).
- 곁들여 고칠 것: 코디네이터 리뷰어의 지시 말풍선이 지금은 `워커 → 리뷰어`로 그려집니다(#474). `from:"코디네이터"`로 써서 `코디네이터 → 리뷰어`로 그립니다. 반응은 `ref`와 `on`으로 찾으므로 누가 썼는지와 상관없습니다.

## 4. 워커 프롬프트에 넣을 문장 (코디네이터용, 영어)

```text
## Progress in your thread
Post a one-line Korean progress note to your own thread at each step; it does not wake the coordinator, so never use hc send for it:
node ~/.config/herdr-app/mods/inbox/inbox-write.cjs note --text "<line>"
Post one when: the cause is found, the fix starts, tests ran (with the pass/fail count), and for each review finding you answer ("지적 1 반영: <what changed>" or "지적 1 반영 안 함: <reason>"). At most 200 characters, no $, backticks or double quotes.
```

코디네이터와 워커가 리뷰어 서브에이전트에게 주는 지시문 끝에:

```text
Start your answer with "지적 없음" when you have no finding, otherwise "지적 <N>건" followed by a numbered list.
```

## 그리기 (데스크·폰)

- 데스크 `subRow`: `type:"hc"`면 코디네이터 아바타·이름, `type:"note"`면 받는 사람 표시 없음. 반응 칩을 답 말풍선에도 그림(지금은 지시 말풍선만). 보고 카드의 `rxBlock` 아래에 에이전트 반응 칩(`🔧 리뷰어`)을 같은 모양으로 더합니다.
- 폰 `subBubbles`·`subRow`·보고 줄: 같은 규칙. 브리지 `subRecord`가 `on`을 넘기도록 고칩니다.
- `parseSubs`가 남기는 줄 수(`SUB_KEEP` 60)를 120으로 늘립니다(진행 줄·코디네이터 말이 더해지므로).
- 모든 말풍선은 지금처럼 시간 순서로 워커 스레드에 들어가고 안 읽음·알림이 되지 않습니다.

## 한 이슈의 스레드 예시

1. 시작 카드
2. 워커: 원인 확인: …
3. 워커 → 리뷰어: PR 리뷰 지시 `🔧 리뷰어`
4. 리뷰어 → 워커: 지적 2건 … `✅ 워커`
5. 워커: 지적 1 반영: … / 지적 2 반영 안 함: …
6. 완료 카드 `🔧 리뷰어`(코디네이터 리뷰어)
7. 코디네이터 → 리뷰어 / 리뷰어 → 코디네이터 말풍선
8. 코디네이터 → 워커: 리뷰 결과 전달 `✅ 워커`
9. 워커: 지적 1 반영: …, 테스트: 41 통과
10. 리뷰 반영 카드 `👍 리뷰어` `🎉 코디네이터`

## 질문: 병합 🎉을 무엇으로 알까

- 1안(추천, 자동): 코디네이터 Stop 훅이 그 턴의 기록(Claude 트랜스크립트)에서 성공한 `gh pr merge <번호|URL>`을 찾아 그 PR을 링크로 가진 워커 보고에 🎉을 답니다. 폰에서 병합(브리지 `prmerge` 성공)한 때도 브리지가 같은 줄을 씁니다. Codex·agy 코디네이터는 트랜스크립트 모양이 확인되지 않아 이번에는 빠집니다.
- 2안(명령): `inbox-write.cjs react --to <워커> --emoji 🎉`를 만들고 `/coordinator` 스킬(agent-playbook)에 "병합 뒤 이 명령을 실행" 한 줄을 넣습니다. CLI와 상관없지만 코디네이터가 한 단계를 더 해야 합니다.

## 추가 범위: 지시 말풍선의 영어 노출 (사용자 요청)

- 지시 말풍선은 한국어 작업 이름(서브에이전트 description, 역할 접두어는 받는 사람으로)을 보이고, 영어 지시문 전체는 `지시문 보기`로 접습니다. 작업 이름이 없으면 지시문 첫 줄을 보입니다. 답 말풍선은 그대로입니다.
- 원인: Claude가 작업 이름 파일을 SubagentStart보다 늦게 써서 시작 줄에 이름이 없었고(받는 사람이 `general-purpose`), 늦게 채운 줄에는 지시문만 들어갔습니다. 이제 늦게 채우는 줄과 끝 줄이 작업 이름·역할도 씁니다.

## 범위 밖

- 사람이 워커 터미널에 직접 친 말(껍질 없는 프롬프트)은 이번에도 스레드에 쓰지 않습니다.
