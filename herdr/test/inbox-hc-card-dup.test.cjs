// #210: 리더의 `시작` hc 줄이 본문에 "결정 필요"를 담고 있으면 결정 카드의 자리를 먼저 차지해, 진짜 `결정 필요` hc 줄이 내 말풍선으로 한 번 더 보였다.
// 종류 줄·전체 글이 맞는 짝을 먼저 맺고, 카드가 없는 `시작` 보고도 제 hc 줄을 가린다.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const L = "lead-brief-slim-hooks";
const T0 = Date.parse("2026-12-04T05:59:34Z");
const iso = (ms) => new Date(ms).toISOString();
const startBody = "시작 규칙 줄이기(1번)와 훅으로 옮기기(2번)의 가능성을 opus·절약으로 직접 측정해 판단하고(하위 에이전트 없음), 문서 수정 전에 결정 필요로 선택지를 보낸다.";
const decBody = "# 시작 규칙 줄이기·훅 옮기기 진행 범위 (2026-12-04)\n\n## 1. 질문\n- 1번(시작 규칙 줄이기)과 2번(규칙을 훅·스크립트로)을 어떤 범위로 진행할까?\n\n## 3. 선택지\n- 1안: 단계로 나눠 진행한다.";
const start = () => I.enrich({ leader: L, kind: "start", title: `[${L}] 시작`, body: startBody, ts: iso(T0), ms: T0 });
const decision = () => I.enrich({ leader: L, kind: "decision", title: `[${L}] 결정 필요`, body: decBody, ts: iso(T0 + 8000), ms: T0 + 8000 });
const room = (...items) => [{ owner: "devnotes", s: { leader: L, items } }];
const hc = (ms, title, body) => ({ ts: iso(ms), ms, text: `<hc from="t1jj ${L}">[${L}] ${title}\n${body}</hc>`, me: true });
// #226: an hc copy left visible is drawn as its leader's line (e.hc), never as "나"; count either
const meOf = (tl) => tl.filter((e) => e.who === "me" || e.hc);

test("hcMatch: 종류 줄·전체 글이 맞으면 2, 낱말만 겹치면 1, 아니면 0", () => {
  assert.equal(I.hcMatch(hc(T0, "결정 필요", decBody).text, decision()), 2);
  assert.equal(I.hcMatch(hc(T0, "시작", startBody).text, start()), 2);
  assert.equal(I.hcMatch(hc(T0, "시작", startBody).text, decision()), 1); // 본문의 "결정 필요"가 카드 머리줄과 겹친다
  assert.equal(I.hcMatch(`<hc from="t1 ${L}">[${L}] 전혀 다른 질문입니다</hc>`, decision()), 0);
  assert.equal(I.hcSame(hc(T0, "시작", startBody).text, decision()), true); // hcSame은 그대로 겹침이면 참
});

test("timeline: 시작 줄이 결정 카드 자리를 빼앗지 않아 결정 필요 원문이 내 말풍선으로 나오지 않는다 (#226 F: 시작 보고도 리더 답으로 나온다)", () => {
  const says = [hc(T0 + 2000, "시작", startBody), hc(T0 + 13000, "결정 필요", decBody)];
  const tl = I.timeline("devnotes", room(start(), decision()), says, [], [], T0 + 60000);
  assert.equal(meOf(tl).length, 0);
  assert.deepEqual(tl.map((e) => e.who), [`l:${L}`, `l:${L}`]);
  assert.deepEqual(tl.map((e) => e.it.kind), ["start", "decision"]);
});

test("timeline: 시작 보고가 없어도 결정 필요 원문은 종류 줄로 결정 카드를 먼저 차지하고, 시작 줄만 남는다", () => {
  const says = [hc(T0 + 2000, "시작", startBody), hc(T0 + 13000, "결정 필요", decBody)];
  const m = meOf(I.timeline("devnotes", room(decision()), says, [], [], T0 + 60000));
  assert.equal(m.length, 1);
  assert.equal(m[0].who, `l:${L}`); // #226: the leftover copy is the leader's line, never "나"
  assert.equal(m[0].it.title, `[${L}] 시작`);
});

test("timeline: 카드가 없는 시작 보고도 제 hc 줄을 가리고, 한 보고는 한 줄만 가린다", () => {
  const one = hc(T0 + 2000, "시작", startBody);
  assert.equal(meOf(I.timeline("devnotes", room(start()), [one], [], [], T0 + 60000)).length, 0);
  assert.equal(meOf(I.timeline("devnotes", room(start()), [one, hc(T0 + 3000, "시작", startBody)], [], [], T0 + 60000)).length, 1);
  assert.equal(meOf(I.timeline("devnotes", room(start()), [hc(T0 + 6 * 60000, "시작", startBody)], [], [], T0 + 9e5)).length, 1); // 5분 밖
  assert.equal(meOf(I.timeline("other", room(start()), [one], [], [], T0 + 60000)).length, 1); // 다른 방의 시작 보고
});

test("main.js와 inbox.cjs의 hcMatch·timeline 본문이 같다", () => {
  const pick = (f, a, b) => { const s = fs.readFileSync(path.join(__dirname, "..", "mods", "inbox", f), "utf8"); const i = s.indexOf(a); assert.ok(i > 0, `${f}: ${a}`); return s.slice(i, s.indexOf(b, i)); };
  for (const [a, b] of [["const hcMatch", "const hcSame ="], ["function timeline(", "\n}\n"]]) assert.equal(pick("main.js", a, b), pick("inbox.cjs", a, b));
});
