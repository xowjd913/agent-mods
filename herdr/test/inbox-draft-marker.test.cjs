// #277: "✏️ 작성 중": an unsent draft that is not on screen is marked where its place is listed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const CJS = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8").replace(/\r\n/g, "\n");
const grab = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i + a.length); assert.ok(i >= 0 && j > i, a); return src.slice(i, j); };
const T = (room, th) => `${room}\u0001t:${th}`;

test("draftKept: 지금 화면의 입력칸은 세지 않는다", () => {
  const m = new Map([["A", { text: "x" }]]);
  assert.equal(I.draftKept(m, "A", "A"), false);
  assert.equal(I.draftKept(m, "B", "A"), true);
});
test("draftKept: 빈 글·공백은 무시하고, 그림만 있어도 초안이다", () => {
  const m = new Map([["A", { text: "  \n" }], ["B", { text: "", pics: [{ path: "p.png" }] }], ["C", { text: "", pics: [] }]]);
  assert.equal(I.draftKept(m, "Z", "A"), false);
  assert.equal(I.draftKept(m, "Z", "B"), true);
  assert.equal(I.draftKept(m, "Z", "C"), false);
  assert.equal(I.draftKept(m, "Z", "none"), false);
  assert.equal(I.draftKept(m, "Z", null), false);
});
test("threadDraftKept: 스레드 키와 채널 키는 서로 다르다", () => {
  const m = new Map([["po1", { text: "채널 글" }], [T("po1", "m:1"), { text: "스레드 글" }]]);
  assert.equal(I.threadDraftKept(m, "z", "po1", "m:1"), true);
  assert.equal(I.threadDraftKept(m, "z", "po1", "m:2"), false);
  assert.equal(I.threadDraftKept(m, "z", "po2", "m:1"), false);
  assert.equal(I.threadDraftKept(m, T("po1", "m:1"), "po1", "m:1"), false); // that thread's box is on screen
  assert.equal(I.threadDraftKept(m, "z", "po1", "lead:a", "m:1"), true); // any of the keys
  assert.equal(I.threadDraftKept(m, "z", "po1", "", null), false);
});
test("roomDraftKept: 채널은 입력칸과 모든 스레드를 합쳐 본다", () => {
  const m = new Map([[T("po1", "lead:a"), { text: "x" }], ["po2", { text: "y" }], ["po10", { text: "z" }]]);
  assert.equal(I.roomDraftKept(m, "z", "po1"), true); // a thread alone
  assert.equal(I.roomDraftKept(m, "z", "po2"), true); // the main box alone
  assert.equal(I.roomDraftKept(m, "po2", "po2"), false); // shown now
  assert.equal(I.roomDraftKept(m, "z", "po3"), false);
  assert.equal(I.roomDraftKept(m, "z", "po"), false); // a prefix of another id is not the room
  assert.equal(I.roomDraftKept(m, "z", null), false);
  assert.equal(I.roomDraftKept(new Map(), "z", "po1"), false);
});
test("swapDraft와 함께: 떠난 자리는 표가 생기고 돌아오면 사라진다", () => {
  let r = I.swapDraft(new Map(), "po1", T("po1", "m:1"), { text: "쓰던 글", pics: [] });
  assert.equal(I.roomDraftKept(r.map, T("po1", "m:1"), "po1"), true);
  r = I.swapDraft(r.map, T("po1", "m:1"), "po1", { text: "", pics: [] });
  assert.equal(I.roomDraftKept(r.map, "po1", "po1"), false);
});
test("main.js와 inbox.cjs의 도우미가 같다", () => {
  const pick = (s) => grab(s, "const draftTyped", "const draftSpots") + s.slice(s.indexOf("const draftSpots"), s.indexOf("\n", s.indexOf("const draftSpots")));
  assert.equal(pick(MAIN), pick(CJS));
});
test("배선: 내 글 아래 줄·스레드 줄·받은함 줄·사이드바가 표를 그린다", () => {
  const meta = grab(MAIN, "  rootMeta(t, e, v) {", "  // #226 (G)");
  assert.match(meta, /threadDraftKept\(this\.roomDrafts, this\.draftRoom, v\?\.pick, th\?\.key\)/);
  assert.match(meta, /!chip && !n && !act && !drafted/); // the line exists for the marker alone
  assert.match(meta, /this\.draftTag\(t\)/);
  const row = grab(MAIN, "  threadRow(t, e, v, cx) {", "  // #225: the lead whose thread");
  assert.match(row, /threadDraftKept\(this\.roomDrafts, this\.draftRoom, v\?\.pick, th\.key, lead\)/); // jumpToCard's key and openThread's key
  const inbox = grab(MAIN, "  inboxView(t, v, cx) {", "if (on && this.inPastAuto");
  assert.match(inbox, /threadDraftKept\(this\.roomDrafts, this\.draftRoom, pos\.get\(r\.channel\), r\.lead, `lead:\$\{r\.lead\}`\)/);
  const nav = grab(MAIN, "  navDraft(t, c) {", "  // The kind tag of a report");
  assert.match(nav, /roomDraftKept\(this\.roomDrafts, this\.draftRoom, c\.po\)/);
  assert.equal((MAIN.match(/\.\.\.this\.navDraft\(t, c\)/g) ?? []).length, 2); // wide rail and slim rail
});
test("배선: 표는 roomDrafts와 draftRoom만 읽는다 (보내기·지우기로 초안이 빠지면 사라진다)", () => {
  const tag = grab(MAIN, "  draftTag(t)", "  // #277: the sidebar row's mark");
  assert.match(tag, /✏️ 작성 중/);
  assert.match(MAIN, /this\.syncRoom\(v\.pick\); \/\/ the room can move by itself/); // the swap runs at the start of every draw, before any row is drawn
});
test("#281 draftHeld: 자동 멘션 칩과 공백만 있는 초안은 작성 중이 아니다", () => {
  const chip = "@보고 한 번만 규칙";
  const tok = (s, e) => ({ range: { start: s, end: e }, token: { text: chip } });
  assert.equal(I.draftHeld({ text: `${chip} `, content: { text: `${chip} `, tokens: [tok(0, chip.length)] } }), false);
  assert.equal(I.draftHeld({ text: `${chip} 안녕`, content: { text: `${chip} 안녕`, tokens: [tok(0, chip.length)] } }), true);
  assert.equal(I.draftHeld({ text: `${chip} `, content: { text: `${chip} `, tokens: [tok(0, chip.length)] }, pics: [{ path: "p.png" }] }), true);
  assert.equal(I.draftHeld({ text: "글", content: { text: "글", tokens: [] } }), true);
  assert.equal(I.draftHeld({ text: "글" }), true); // a saved draft without content still counts by its text
  const m = new Map([[T("po1", "m:1"), { text: `${chip} `, content: { text: `${chip} `, tokens: [tok(0, chip.length)] } }]]);
  assert.equal(I.threadDraftKept(m, "z", "po1", "m:1"), false);
  assert.equal(I.roomDraftKept(m, "z", "po1"), false);
});
test("#281 draftThreadKey: 리더 스레드는 카드(lead:이름)로 열든 목록(이름)으로 열든 같은 초안 자리다", () => {
  assert.equal(I.draftThreadKey("po1", "lead:lead-a"), I.draftThreadKey("po1", "lead-a"));
  assert.equal(I.draftThreadKey("po1", "m:1"), T("po1", "m:1"));
  const m = new Map([[T("po1", "lead-a"), { text: "쓰던 글" }]]);
  assert.equal(I.threadDraftKept(m, "z", "po1", "lead:lead-a"), true);
  assert.equal(I.threadDraftKept(m, T("po1", "lead-a"), "po1", "lead:lead-a"), false); // on screen: not marked
});
test("#281 syncRoom: 스레드 초안 키를 draftThreadKey로 만들고 예전 lead: 자리를 옮긴다", () => {
  const s = grab(MAIN, "  syncRoom(pick) {", "    if (pick === this.draftRoom) return;");
  assert.match(s, /pick = draftThreadKey\(pick, th\)/);
  assert.match(s, /m\.set\(pick, m\.get\(old\)\); m\.delete\(old\)/);
});

test("#285 draftSpots: 채널의 어디에 초안이 있는지 (메인 입력창은 \"\")", () => {
  const m = new Map([["po1", { text: "메인" }], [T("po1", "1796-x"), { text: "답" }], [T("po1", "lead-a"), { text: "  " }], [T("po2", "y"), { text: "다른 방" }], [T("po1", "lead-b"), { text: "리더" }]]);
  assert.deepEqual(I.draftSpots(m, "z", "po1"), ["", "1796-x", "lead-b"]);
  assert.deepEqual(I.draftSpots(m, "po1", "po1"), ["1796-x", "lead-b"]); // the box on screen is not listed
  assert.deepEqual(I.draftSpots(m, T("po1", "1796-x"), "po1"), ["", "lead-b"]);
  assert.deepEqual(I.draftSpots(m, "z", null), []);
  assert.deepEqual(I.draftSpots(m, "z", "po3"), []);
});
test("#285 draftBar: 입력창 위에 초안 자리를 보여 주고 누르면 그 자리로 간다", () => {
  const bar = grab(MAIN, "  draftBar(t, v) {", "  dropDraft(key, cx) {");
  assert.match(bar, /draftSpots\(this\.roomDrafts, this\.draftRoom, v\?\.pick\)/);
  assert.match(bar, /this\.jumpToCard\(root, c\)/);
  assert.match(bar, /this\.openThread\(th, c\)/);
  assert.match(bar, /this\.closeThread\(c\)/);
  assert.match(bar, /this\.dropDraft\(/);
  const box = grab(MAIN, "  chatBox(t, v, to = null) {", "\n  }\n");
  assert.match(box, /const dbar = none \? null : this\.draftBar\(t, v\)/);
  assert.match(box, /el\.child\(dbar\)/);
});
