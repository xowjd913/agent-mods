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
  const pick = (s) => grab(s, "const draftHeld", "const roomDraftKept") + s.slice(s.indexOf("const roomDraftKept"), s.indexOf("\n", s.indexOf("const roomDraftKept")));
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
