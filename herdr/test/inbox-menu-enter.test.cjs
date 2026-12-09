// #219: with the "@" / "/" menu open, Enter (and Tab) picks the selected item and never sends; Up/Down move the selection; Esc closes.
// The widget puts its own "\n" at the cursor and fires "change" BEFORE the key press / submit event reach us (#83), and that change no longer matches
// "@query", so syncMenu used to close the menu first and the Enter sent the text. The real handlers of main.js run here against a fake text box that
// does both orders. Whether the real widget lets Up/Down reach the key handler is NOT verified (no live app): see the diag lines "menu key: ...".
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const grab = (a, b) => { const i = MAIN.indexOf(a), j = MAIN.indexOf(b, i + a.length); assert.ok(i > 0 && j > i, a); return MAIN.slice(i, j); };

const changeSrc = grab('    this.chat.on("change", (_e, c) => {', "\n    });\n") + "\n    });\n";
const submitLine = grab('    this.chat.on("submit", (e, c) => {', "\n").trim();
const syncSrc = grab("  syncMenu(c) {", "  slashList(c) {");
const pickSrc = grab("  // Puts the picked mention into the box", "  // Enter in the box:");
const keysSrc = grab("  // Enter in the box:", "  // Keys the open menu handles");
const menuSrc = grab("  // Keys the open menu handles", "  // Presses Enter in the PO terminal once");
const names = ["I", "Date", "enterIntent", "needsNewline", "strayBreak", "imeHold", "strayHeld", "editCore", "strayAt", "withoutAt", "replacedAt", "enterPending", "atTextEnd",
  "slashQuery", "slashMenu", "mentionQuery", "leaderMenu", "soloMode", "namesMemo", "composeChat", "HELD_BREAK_MS", "IME_TAIL"];
const make = new Function(...names, `return class Desk { ownSet(st, v) { return st.set_value(v); }
  constructor(box) {
    this.chat = box; this.sent = []; this.menu = null; this.pickedAt = 0; this.sentAt = -1e6; this.heldAt = 0; this.nlAt = 0; this.changedAt = 0; this.keyAt = 0;
    this.core = ""; this.lastValue = ""; this.enterAt = 0; this.brk = null; this.editAt = 0; this.logs = [];
    ${changeSrc}
    ${submitLine}
  }
  guard() { return false; }
  chipCut(v) { return v; }
  keep() {}
  wipe(_k, box) { box.set_value(""); }
  heldTick() {}
  view() { return { pick: "po-a", tabs: [{ id: "po-a" }] }; }
  viewFresh() { return this.view(); }
  liveTerms() { return []; }
  slashList() { return [{ name: "compact", desc: "x" }, { name: "clear", desc: "y" }]; }
  diag(m) { this.logs.push(m); }
  notify() {}
  sendChat() { this.sentAt = Date.now(); this.heldAt = 0; this.sent.push(this.chat.value()); this.chat.set_value(""); }
  ${syncSrc}
  ${pickSrc}
  ${keysSrc}
  ${menuSrc}
}`);

// A text box with a cursor and chips: the widget's own Enter puts "\n" at the cursor and fires "change".
class Box {
  constructor() { this.v = ""; this.s = { start: 0, end: 0 }; this.h = []; this.tokens = []; this.submits = []; }
  on(ev, f) { if (ev === "change") this.h.push(f); else if (ev === "submit") this.submits.push(f); }
  value() { return this.v; }
  content() { return { text: this.v, tokens: this.tokens.map((t) => ({ range: t.range, token: t.token })) }; }
  selected_range() { return { ...this.s }; }
  set_selected_range(r) { this.s = { ...r }; }
  focus() {}
  fire() { for (const h of this.h) h({}, { notify() {} }); }
  set_value(x) { this.v = String(x); this.tokens = []; this.s = { start: this.v.length, end: this.v.length }; this.fire(); }
  replace(t) { this.v = this.v.slice(0, this.s.start) + t + this.v.slice(this.s.end); const at = this.s.start + t.length; this.s = { start: at, end: at }; this.fire(); }
  replace_range_with_token(range, token) {
    this.v = this.v.slice(0, range.start) + token.text + this.v.slice(range.end);
    this.tokens.push({ range: { start: range.start, end: range.start + token.text.length }, token });
    const at = range.start + token.text.length; this.s = { start: at, end: at }; this.fire();
  }
}

function room(leaders = [{ id: "lead-a", label: "lead-a", sub: "" }, { id: "lead-b", label: "lead-b", sub: "" }]) {
  let clock = 100000;
  const Date_ = { now: () => clock };
  const box = new Box();
  const D = make(I, Date_, I.enterIntent, I.needsNewline, I.strayBreak, I.imeHold, I.strayHeld, I.editCore, I.strayAt, I.withoutAt, I.replacedAt, I.enterPending, I.atTextEnd,
    I.slashQuery, I.slashMenu, I.mentionQuery, (_t, _n, q) => [{ id: "here", label: "here", sub: "" }, ...leaders].filter((x) => x.id.startsWith(q)),
    () => false, () => ({}), (x) => x.text, I.HELD_BREAK_MS, /[ᄀ-ᇿ㄰-㆏ꥠ-꥿가-힯぀-ヿ㐀-鿿]$/);
  const d = new D(box);
  box.on("submit", () => {}); // (the submit handler is installed by the constructor; the fake keeps it in box.submits)
  const c = { stop_propagation() { r.stopped++; }, notify() {}, timer: { after() {} } };
  const r = {
    box, d, c, stopped: 0,
    wait(ms) { clock += ms; },
    type(text) { box.replace(text); r.wait(5); },
    // one Enter press: "key" = the key handler first and the widget's line break after, "widget" = the line break first (then key, then submit).
    enter(order = "key", shift = false) {
      const press = () => { d.inputKey({ key: "enter", modifiers: { shift } }, c); for (const f of box.submits) f({ shift }, c); };
      if (order === "widget") { box.replace("\n"); r.wait(3); press(); } else { press(); r.wait(3); box.replace("\n"); }
      r.wait(60);
    },
    key(k) { d.inputKey({ key: k, modifiers: {} }, c); r.wait(20); },
    action(a) { const name = `inbox_menu_${a}`; d.menuMove(name === "inbox_menu_down", c, "action"); r.wait(20); },
    draw() { d.menuMoved = null; }, // (chatBox does this at the start of every draw)
  };
  return r;
}
const open = (text) => { const r = room(); r.type(text); r.wait(2000); assert.ok(r.d.menu, `menu open for ${text}`); return r; };

test("#219: @ 메뉴가 열려 있을 때 Enter는 고른 항목을 칩으로 넣고 보내지 않는다(줄바꿈이 키 앞에 와도 뒤에 와도)", () => {
  for (const order of ["widget", "key"]) {
    const r = open("@lead");
    assert.deepEqual(r.d.menu.items.map((x) => x.id), ["lead-a", "lead-b"]);
    r.enter(order);
    assert.deepEqual(r.d.sent, [], order);
    assert.equal(r.box.v, "@lead-a ", order); // 칩 글자 하나, 줄바꿈 없음
    assert.equal(r.box.tokens.length, 1);
    assert.equal(r.box.tokens[0].token.id, "lead-a");
    assert.equal(r.d.menu, null);
  }
});

test("#219: 위·아래 키로 고른 항목이 Enter로 들어가고(끝에서 처음으로 돌아 감), 보내지지 않는다", () => {
  for (const order of ["widget", "key"]) {
    const r = open("hi @lead");
    r.key("down");
    assert.equal(r.d.menu.sel, 1);
    r.key("down");
    assert.equal(r.d.menu.sel, 0); // 끝 다음은 처음
    r.key("up");
    assert.equal(r.d.menu.sel, 1); // 처음 앞은 끝
    assert.ok(r.stopped >= 3); // 키가 입력칸 커서를 또 움직이지 않게 멈춘다
    r.enter(order);
    assert.deepEqual(r.d.sent, []);
    assert.equal(r.box.v, "hi @lead-b ");
    assert.equal(r.box.tokens[0].token.id, "lead-b");
  }
});

test("#219: 고른 항목이 없으면(위·아래를 안 눌렀으면) 첫 항목이 들어가고, 맨 앞 @here는 이 경우에만 생긴다", () => {
  const r = open("@");
  assert.equal(r.d.menu.items[0].id, "here"); // @here가 맨 위, 선택은 0
  r.key("down");
  r.enter("widget");
  assert.equal(r.box.tokens[0].token.id, "lead-a"); // 아래로 한 칸 간 뒤라 @here가 아니다
  const s = open("@");
  s.enter("widget"); // 위·아래가 안 먹은 경우: 선택 0 = @here 칩이 맨 앞에 생긴다
  assert.equal(s.box.tokens[0].token.id, "here");
});

test("#219: Tab도 고르고 Esc는 닫기만 하며, 닫힌 뒤 Enter는 평소처럼 보낸다", () => {
  const t = open("@lead");
  t.key("tab");
  assert.equal(t.box.v, "@lead-a ");
  assert.deepEqual(t.d.sent, []);

  const e = open("@lead");
  e.key("escape");
  assert.equal(e.d.menu, null);
  assert.equal(e.box.v, "@lead");
  e.wait(500);
  e.enter("widget"); // 메뉴가 없으면 보낸다
  assert.deepEqual(e.d.sent, ["@lead"]);
});

test("#219: 메뉴가 없으면 Enter는 보내고 Shift+Enter는 줄바꿈이다(메뉴 없는 글은 그대로)", () => {
  const r = room();
  r.type("hello world");
  r.wait(2000);
  r.enter("widget");
  assert.deepEqual(r.d.sent, ["hello world"]);
  const s = room();
  s.type("hello");
  s.wait(2000);
  s.enter("key", true);
  assert.deepEqual(s.d.sent, []);
  assert.equal(s.box.v, "hello\n");
});

test("#219: / 메뉴도 같다: Enter는 /이름 을 일반 글로 넣고 보내지 않는다", () => {
  for (const order of ["widget", "key"]) {
    const r = open("/co");
    assert.equal(r.d.menu.kind, "slash");
    r.enter(order);
    assert.deepEqual(r.d.sent, []);
    assert.equal(r.box.v, "/compact ");
    assert.equal(r.box.tokens.length, 0);
  }
});

test("#219: 한글 질의를 아직 조합 중이면 첫 Enter는 한 번 붙들고(고르지도 보내지도 않음), 두 번째 Enter가 고른다", () => {
  const r = room([{ id: "홍길동", label: "홍길동", sub: "" }]);
  r.type("@홍");
  assert.ok(r.d.menu);
  r.wait(50); // 방금 친 글: 조합을 확정하는 Enter일 수 있다
  r.enter("widget");
  assert.equal(r.box.tokens.length, 0);
  assert.deepEqual(r.d.sent, []);
  assert.equal(r.box.v, "@홍"); // 위젯의 줄바꿈도 남지 않는다
  assert.ok(r.d.menu); // 메뉴는 그대로
  r.wait(400);
  r.enter("widget");
  assert.equal(r.box.v, "@홍길동 ");
  assert.deepEqual(r.d.sent, []);
});

test("#219: 한글로 끝난 질의는 한참 뒤여도 첫 Enter를 한 번 붙들고(보내지 않음), 영문 질의는 언제나 바로 고른다", () => {
  const r = room([{ id: "홍길동", label: "홍길동", sub: "" }]);
  r.type("@홍");
  r.wait(2000);
  r.enter("key");
  assert.equal(r.box.v, "@홍");
  assert.deepEqual(r.d.sent, []);
  r.wait(300);
  r.enter("key");
  assert.equal(r.box.v, "@홍길동 ");
  assert.deepEqual(r.d.sent, []);
  const e = open("@lead");
  e.wait(20);
  e.enter("widget");
  assert.equal(e.box.v, "@lead-a ");
});

test("#219: 소스 — 메뉴가 열려 있을 때의 줄바꿈 변화·submit·Enter 키는 모두 menuEnter 한 길로 가고, 키는 진단 줄을 남긴다", () => {
  assert.match(MAIN, /if \(brk >= 0 && this\.menu\?\.items\?\.length && !\(Date\.now\(\) - this\.heldAt < HELD_BREAK_MS\)\) \{/);
  assert.match(MAIN, /this\.chat\.on\("submit", \(e, c\) => \{ if \(this\.menu\) \{[^\n]*this\.menuEnter\(c\); \} else this\.enterBox\(/);
  assert.match(MAIN, /else if \(key === "enter"\) this\.menuEnter\(c\);\n    else if \(key === "tab"\) this\.pickMenu\(m\.sel, c\);/);
  assert.match(MAIN, /  menuEnter\(c\) \{/);
  assert.match(MAIN, /this\.diag\(`menu key: /);
  assert.match(MAIN, /  menuKey\(e, c\) \{/); // 기존 메서드 머리줄은 그대로
});

test("#219: 위·아래 호스트 키 바인딩(동작)도 선택을 옮기고 끝에서 돌아 가며, 키 이벤트와 한 번 누름에 두 번 움직이지 않는다", () => {
  const r = open("@");
  assert.equal(r.d.menu.items.length, 3); // here, lead-a, lead-b
  r.action("down");
  assert.equal(r.d.menu.sel, 1);
  r.action("down"); r.action("down");
  assert.equal(r.d.menu.sel, 0);
  r.action("up");
  assert.equal(r.d.menu.sel, 2);
  // 같은 누름의 동작과 키 이벤트: 한 칸만(시간 창이 아니라 그리기 전까지의 표시로 막으므로 느린 프레임에서도 같다)
  r.draw();
  r.d.menuMove(true, r.c, "action");
  r.wait(500); // (a busy frame: far longer than any time window)
  r.d.inputKey({ key: "down", modifiers: {} }, r.c);
  assert.equal(r.d.menu.sel, 0);
  r.draw();
  r.d.inputKey({ key: "down", modifiers: {} }, r.c); // 키 이벤트가 먼저, 동작이 뒤에 와도 한 칸
  r.wait(500);
  r.d.menuMove(true, r.c, "action");
  assert.equal(r.d.menu.sel, 1);
  r.draw();
  r.d.menuMove(true, r.c, "action"); r.d.menuMove(true, r.c, "action"); // 같은 길로 온 두 번째 누름은 다음 그리기 전이라도 움직인다
  assert.equal(r.d.menu.sel, 0);
  r.d.inputKey({ key: "up", modifiers: {} }, r.c); // 다른 방향 키는 막히지 않는다
  assert.equal(r.d.menu.sel, 2);
  r.draw();
  r.d.menu.sel = 0;
  r.enter("widget");
  assert.equal(r.box.tokens[0].token.id, "here"); // 고른 항목이 들어간다
  assert.deepEqual(r.d.sent, []);
  // 목록이 닫혀 있으면 아무것도 움직이지 않는다
  const n = room();
  n.type("hello");
  n.d.menuMove(true, n.c);
  assert.equal(n.d.menu, null);
});

test("#219: 소스 — 위·아래 바인딩은 init에서 한 번 깔고, 목록이 열렸을 때만 입력 상자 감싸개가 key_context와 on_action을 갖는다", () => {
  assert.match(MAIN, /const MENU_CTX = "InboxMenu";/);
  const ctx = (c) => c.replace(/\$\{MENU_CTX\}/g, "InboxMenu");
  const fns = new Function(MAIN.slice(MAIN.indexOf("const MENU_CTX"), MAIN.indexOf("export default class Inbox")) + "; return MENU_BINDINGS;")();
  assert.deepEqual(fns.map((b) => `${b.keystroke}|${b.action}|${b.context}`).sort(), [
    "down|inbox_menu_down|InboxMenu",
    "down|inbox_menu_down|InboxMenu > Input",
    "up|inbox_menu_up|InboxMenu",
    "up|inbox_menu_up|InboxMenu > Input",
  ]);
  assert.match(ctx(MAIN), /globalThis\.__inboxMenuKeys && typeof cx\.bind_keys === "function"/);
  assert.match(MAIN, /cx\.bind_keys\(MENU_BINDINGS\)/);
  const init = MAIN.slice(MAIN.indexOf("  init(_props, cx) {"), MAIN.indexOf("  init(_props, cx) {") + 60000);
  assert.ok(init.includes("cx.bind_keys(MENU_BINDINGS)")); // (init has a cx; bind_keys is illegal from render)
  const box = MAIN.slice(MAIN.indexOf("  chatBox(t, v, to = null) {"), MAIN.indexOf("  poHint(t) {"));
  assert.doesNotMatch(box, /bind_keys/);
  assert.match(box, /\.when\(Boolean\(this\.menu\?\.items\?\.length\), \(el\) => el\.key_context\(MENU_CTX\)\.on_action\("inbox_menu_up", [^\n]*\.on_action\("inbox_menu_down", /);
  assert.match(MAIN, /  menuMove\(down, c, via = "key"\) \{/);
  assert.doesNotMatch(MAIN, /MENU_MOVE_DEDUPE_MS|menuMoveAt/); // no time window
  assert.match(box, /this\.menuMoved = null;/); // a new draw ends the press
});
