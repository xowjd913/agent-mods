# Herdr 원격 (휴대폰으로 보고 읽고 답하기)

데스크톱 Herdr 인박스의 리더 보고를 휴대폰 브라우저에서 읽고 답장합니다. Tailscale이 필요 없습니다.

구성: `relay/`(Cloudflare Worker, 암호문만 전달) · `pwa/`(폰 웹앱) · `bridge/`(데스크톱에서 도는 Node 스크립트, 의존성 없음).
내용은 AES-256-GCM으로 종단간 암호화되며, 키는 페어링 링크에만 있고 릴레이는 모릅니다.

## 배포 (한 번만)

```
cd remote/relay
npm i            # 또는 npx wrangler 사용
npx wrangler login
npx wrangler deploy
```

배포하면 `https://<name>.<계정>.workers.dev` 주소가 나옵니다. 무료 플랜으로 동작합니다(SQLite 기반 Durable Object).

## 연결

```
node remote/bridge/bridge.cjs pair --host <name>.<계정>.workers.dev   # 링크 출력, ~/.herdr-remote.json 저장(0600)
node remote/bridge/bridge.cjs install                                   # macOS: 로그인하면 자동으로 켜지고, 꺼지면 다시 켜짐
```

1. 출력된 링크를 휴대폰 브라우저로 엽니다(QR은 없습니다. 링크를 메신저 등으로 직접 옮기세요).
2. 공유 메뉴에서 홈 화면에 추가하면 앱처럼 열립니다.
3. 위쪽에 `데스크톱 연결됨`이 보이면 정상입니다. 에이전트를 눌러 보고를 읽고 아래 입력칸으로 답합니다.

bridge 관리:

- `install` / `uninstall` / `status`: launchd 자동 실행 설치, 제거, 상태 확인(macOS만). 설정은 `~/Library/LaunchAgents/com.herdr.remote-bridge.plist`, 로그는 `~/Library/Logs/herdr-remote-bridge.log`(줄마다 시각이 붙습니다). `status`는 키와 토큰을 보여 주지 않습니다.
- 자동 실행 없이 쓰려면 `node remote/bridge/bridge.cjs run`을 켜 두세요. 설정 파일 하나에 bridge는 하나만 돕니다(`~/.herdr-remote.json.lock`). 두 번째로 켠 것은 앞의 것이 꺼질 때까지 기다립니다.
- 연결 유지: bridge는 25초마다 신호를 보내고, 60초 동안 아무것도 못 받으면(맥이 잠들었다 깬 경우 등) 곧바로 다시 연결합니다. 릴레이는 75초 넘게 신호가 없는 데스크톱을 끊긴 것으로 봅니다. 휴대폰에는 `데스크톱 꺼짐`과 마지막 연결 시각이 보이고, bridge를 정상 종료(Ctrl+C, `uninstall`)했는지 신호가 끊겼는지(잠자기, 인터넷)에 따라 안내가 달라집니다.
- 다른 데스크톱이 같은 방에 붙으면 먼저 붙어 있던 bridge는 밀려나고 5분 뒤에 다시 시도합니다.

## 답장이 가는 곳

데스크톱 대화 화면과 같습니다. 답을 기다리는 결정/확인이 있고 중재자(`po`)가 있으면 중재자 터미널에 답 줄이 들어가고, 아니면 `@<에이전트> 내용`이 그 에이전트 터미널로 갑니다(`hc send`).

## 알림 (선택)

새 결정/확인 요청이나 멈춤 보고가 오면 휴대폰에 알림을 띄웁니다. 알림 내용은 "확인이 필요한 보고가 있습니다"라는 일반 문구뿐이고, 보고 내용은 릴레이와 푸시 서버를 거치지 않습니다(내용 없는 푸시). 같은 방의 알림은 20초에 한 번까지입니다.

릴레이에 VAPID 키를 한 번 넣어야 합니다:

```
node remote/tools/vapid-keys.cjs ~/.herdr-vapid.json     # 키 생성(0600, 덮어쓰지 않음), 공개 키만 출력
cd remote/relay
npx wrangler secret put VAPID_PUBLIC                     # 출력된 공개 키 붙여넣기
node -e 'process.stdout.write(JSON.stringify(require(process.argv[1]).privateJwk))' ~/.herdr-vapid.json | npx wrangler secret put VAPID_PRIVATE_JWK
npx wrangler secret put VAPID_SUBJECT                    # 선택: mailto:주소 또는 https:// 주소(없으면 릴레이 주소를 씀)
```

- 키를 넣고 나면 휴대폰 앱에서 알림을 켜세요. 키를 바꾸면 휴대폰마다 알림을 다시 켜야 합니다.
- iPhone은 iOS 16.4 이상에서, 홈 화면에 추가한 앱으로 열었을 때만 알림을 받을 수 있습니다(사파리 탭에서는 안 됩니다).
- 방 하나에 알림 받을 기기는 5대까지입니다(넘으면 가장 오래된 것이 빠집니다).

## 보안

- 링크의 `k=`가 키입니다. **링크를 가진 사람은 누구나 읽고 답할 수 있습니다.** 채팅방에 남기지 마세요.
- 키를 바꾸려면 `pair`를 다시 실행하고 새 링크를 쓰세요. `pair`는 새 방을 만들기 전에 이전 방의 보관 기록을 릴레이에서 지웁니다(이전 방에 접속할 수 없으면 못 지우고, 그 기록은 7일 뒤 사라집니다). 다시 페어링한 뒤에는 돌고 있는 bridge를 다시 시작하세요(`pair`가 명령을 알려 줍니다).
- 릴레이는 최근 보고 200개의 암호문을 최대 7일 보관합니다(평문 없음). 방 id만 알면 누구나 릴레이에 접속은 할 수 있지만 키가 없으면 읽거나 위조할 수 없습니다.
- 데스크톱 자리는 설정 파일의 데스크 토큰으로 지킵니다. 릴레이는 처음 받은 토큰의 해시만 기억하고, 그 뒤로는 같은 토큰을 가진 bridge만 데스크톱으로 받습니다. 그래서 방 id를 알아도 데스크톱 연결을 밀어낼 수 없습니다(토큰이 없는 예전 설정은 `run`이 처음 켤 때 토큰을 추가합니다).
- 휴대폰은 다시 열 때 바로 보이도록 최근 보고(최대 400개)와 보낸 메시지, 사진 미리보기를 브라우저 저장소(localStorage)에 평문으로 남깁니다. 휴대폰을 남과 같이 쓴다면 브라우저 데이터를 지우세요.
