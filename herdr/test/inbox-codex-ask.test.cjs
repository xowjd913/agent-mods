// Codex async questions (request_user_input_async) on the desk. The screens are what Codex 0.179 drew on the Mac (hc read), names shortened.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const src = (f) => fs.readFileSync(path.join(__dirname, "../mods/inbox", f), "utf8").replace(/\r\n/g, "\n");
const block = (s) => { const a = s.indexOf("// Codex 0.179 async questions"), b = s.indexOf("const codexAnswerLine", a); assert.ok(a > 0 && b > a); return s.slice(a, s.indexOf("\n", b)); };

const FOOT = `
› Ask Codex to do anything

  GPT-6-Luna low · /tmp/cq · 입력을 요청하세요
  ← for agents · ? for shortcuts                                         ⚠ 2 warnings · f2 to view
`;
const HISTORY = `
› 질문 두 개를 하고 sleep 90을 돌려

? 색을 고르세요

  • 빨강
  • 파랑

? 이름을 적어 주세요

    ▸ Running sleep 90
`;
const LIVE = `${HISTORY}
• Working (33s • esc to interrupt) · 1 background terminal running · /ps to view · /stop to close

• Queued follow-up inputs
  ? 2 questions
    ⇧← to answer
${FOOT}`;
const PANEL = `${HISTORY}
• Working (35s • esc to interrupt) · 1 background terminal running · /ps to view · /stop to close

• Queued follow-up inputs
  1 of 2
  색을 고르세요
  › 1. 빨강
    2. 파랑
    3. Other

  enter submit   ⌃] skip   ⇧→ main prompt   ⇧← next question
`;
const PANEL_FREE = `${HISTORY}
↪ Re: 색을 고르세요
  파랑

• Queued follow-up inputs
  이름을 적어 주세요
  Type your answer

  enter submit   ⌃] skip   ⇧→ main prompt
`;
const ENDED = `
› 위 이슈를 어떻게 해결할지 설계해 줘

▸ Worked for 1m 36s • 4:25 PM

? 메인 체크아웃 아래에 다른 작업의 워크트리 3개가 있어 Git이 미추적 경로로 표시합니다. 이번
  수정은 어디서 진행할까요?

  • 메인 체크아웃을 보존하고 별도 워크트리에서 진행
  • 메인 체크아웃을 정리한 뒤 그곳에서 진행

? 연결할 에픽 번호나 링크를 알려주세요.

• 구현 착수 전 작업 위치와 상위 에픽 확인이 필요합니다.
${FOOT}`;

test("codexAsk: 작업 중 질문 두 개(선택지 있음·없음)를 읽고, 답 창을 열 수 있는 상태(live)다", () => {
  const a = I.codexAsk(LIVE);
  assert.deepEqual(a.qs, [{ title: "색을 고르세요", options: ["빨강", "파랑"] }, { title: "이름을 적어 주세요", options: [] }]);
  assert.equal(a.live, true);
});

test("codexAsk: 턴이 끝나 답 창이 닫힌 질문도 읽고(live 아님), 줄바꿈된 제목은 한 줄로 잇는다", () => {
  const a = I.codexAsk(ENDED);
  assert.equal(a.live, false);
  assert.equal(a.qs[0].title, "메인 체크아웃 아래에 다른 작업의 워크트리 3개가 있어 Git이 미추적 경로로 표시합니다. 이번 수정은 어디서 진행할까요?");
  assert.deepEqual(a.qs[0].options, ["메인 체크아웃을 보존하고 별도 워크트리에서 진행", "메인 체크아웃을 정리한 뒤 그곳에서 진행"]);
  assert.deepEqual(a.qs[1], { title: "연결할 에픽 번호나 링크를 알려주세요.", options: [] });
});

test("codexAsk: ↪ Re:로 답한 질문은 빠지고, 다 답했으면 null", () => {
  const a = I.codexAsk(PANEL_FREE);
  assert.deepEqual(a.qs.map((q) => q.title), ["이름을 적어 주세요"]);
  assert.equal(a.live, true);
  assert.equal(I.codexAsk(`${HISTORY}\n↪ Re: 색을 고르세요\n  파랑\n↪ Re: 이름을 적어 주세요\n  hong\n${FOOT}`), null);
});

test("codexAsk: 사람이 그 뒤에 새 글을 보냈으면 지난 질문은 닫고, 워커의 <hc> 글이나 입력창의 초안은 닫지 않는다", () => {
  assert.equal(I.codexAsk(`${ENDED.replace(FOOT, "")}\n› 지라 주소 주면 참조할 수 있어?\n\n• 네.\n${FOOT}`), null);
  assert.equal(I.codexAsk(`${ENDED.replace(FOOT, "")}\n› <hc from="t1 lead-x">완료</hc>\n\n• 받았습니다.\n${FOOT}`).qs.length, 2);
  assert.equal(I.codexAsk(ENDED.replace("› Ask Codex to do anything", "› 쓰는 중인 초안")).qs.length, 2);
  assert.equal(I.codexAsk(`${FOOT}`), null);
});

test("codexPanel: 열린 답 창의 질문·선택지(Other 포함)와 자유 입력 창을 읽고, 답 창이 없으면 null", () => {
  assert.deepEqual(I.codexPanel(PANEL), { title: "색을 고르세요", options: ["빨강", "파랑", "Other"], free: false });
  assert.deepEqual(I.codexPanel(PANEL_FREE), { title: "이름을 적어 주세요", options: [], free: true });
  assert.equal(I.codexPanel(LIVE), null);
  assert.equal(I.codexPanel(ENDED), null);
});

test("codexAnswerLine: 답 창이 닫힌 뒤 보내는 줄에 질문과 답이 들어간다", () => {
  assert.equal(I.codexAnswerLine("  연결할\n 에픽은? ", "#140"), '질문 "연결할 에픽은?"에 대한 답: #140');
});

test("main.js와 inbox.cjs의 Codex 질문 읽기 블록이 같다", () => {
  assert.equal(block(src("main.js")), block(src("inbox.cjs")));
  assert.match(src("main.js"), /this\.promptPanel\(t, v, cx\) \?\? this\.codexAskPanel\(t, v, cx\)/);
});

// answerCodex, run with a fake hc: `screens` is what each read returns in turn; keys are logged.
const runMethod = (s, head, next, globals) => {
  const a = s.indexOf(head), b = s.indexOf(next, a + 1);
  assert.ok(a > 0 && b > a, head);
  const names = Object.keys(globals);
  return new Function(...names, `return ({ ${s.slice(a, b)} });`)(...names.map((k) => globals[k]));
};
const tick = () => new Promise((r) => setImmediate(r));
async function answer(screens, qi, oi, seen = screens[0]) {
  const keys = [], said = [], sent = [];
  let n = 0;
  const hc = async (args) => {
    if (args[0] === "read") return { code: 0, stdout: screens[Math.min(n++, screens.length - 1)] };
    keys.push(args[2]);
    return { code: 0 };
  };
  const m = runMethod(src("main.js"), "  answerCodex(po, room, q, oi, c) {", "\n  sleepOn(cx, ms) {", {
    hc, codexAsk: I.codexAsk, codexPanel: I.codexPanel, codexAnswerLine: I.codexAnswerLine, cxSame: I.cxSame,
    cutHead: I.cutHead, CODEX_ASK_LINES: 160, CODEX_KEY_SETTLE_MS: 400,
  });
  const self = { ...m, cxq: null, cxqRun: false, say: (t, bad) => said.push([t, bad]), sleepOn: async () => {}, deliver: (po, line, cx, rec) => sent.push([po, line, rec.kind, rec.po]) };
  const c = { notify() {}, spawn(fn) { Promise.resolve().then(() => fn({ notify() {} })); } };
  const q = I.codexAsk(seen).qs[qi];
  self.answerCodex("t9", "room1", q, oi, c);
  for (let i = 0; i < 20; i++) await tick();
  return { keys, said, sent, running: self.cxqRun };
}

test("answerCodex: 작업 중이면 ⇧←로 답 창을 열고 그 질문의 숫자를 누른 뒤, 남은 질문이 있으면 ⇧→로 입력창에 돌려준다", async () => {
  const r = await answer([LIVE, PANEL, PANEL_FREE], 0, 1);
  assert.deepEqual(r.keys, ["shift+left", "2", "shift+right"]);
  assert.deepEqual(r.sent, []);
  assert.equal(r.said.at(-1)[1], false);
  assert.equal(r.running, false);
});

test("answerCodex: 답 창이 다른 질문을 보이면 ⇧←로 넘겨서 맞는 질문에서만 누른다", async () => {
  const two = `${HISTORY.replace("? 이름을 적어 주세요\n", "? 크기는?\n\n  • 작게\n  • 크게\n")}\n• Queued follow-up inputs\n  ? 2 questions\n    ⇧← to answer\n${FOOT}`;
  const p1 = PANEL;
  const p2 = PANEL.replace("1 of 2\n  색을 고르세요\n  › 1. 빨강\n    2. 파랑", "2 of 2\n  크기는?\n  › 1. 작게\n    2. 크게");
  const r = await answer([two, p1, p2, two], 1, 0);
  assert.deepEqual(r.keys, ["shift+left", "shift+left", "1"]);
});

test("answerCodex: 턴이 끝나 답 창이 없으면 키 없이 질문과 답을 채팅 줄로 보낸다", async () => {
  const r = await answer([ENDED, ENDED], 0, 0);
  assert.deepEqual(r.keys, []);
  assert.equal(r.sent.length, 1);
  assert.match(r.sent[0][1], /^질문 "메인 체크아웃 아래에.*"에 대한 답: 메인 체크아웃을 보존하고 별도 워크트리에서 진행$/);
  assert.deepEqual([r.sent[0][0], r.sent[0][2], r.sent[0][3]], ["t9", "choice", "room1"]);
});

test("answerCodex: 다시 읽은 화면에서 질문이 이미 답했거나 사라졌으면 아무 키도 누르지 않는다", async () => {
  const r = await answer([`${HISTORY}\n↪ Re: 색을 고르세요\n  빨강\n${FOOT}`], 0, 0, LIVE);
  assert.deepEqual(r.keys, []);
  assert.deepEqual(r.sent, []);
  assert.equal(r.said[0][1], true);
  const shut = await answer([LIVE, LIVE], 0, 0); // ⇧← did not open the panel: one press, no more
  assert.deepEqual(shut.keys, ["shift+left"]);
});
