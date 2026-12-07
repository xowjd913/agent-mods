// node --test herdr/test/inbox-menu-pick-scroll.test.cjs
// #219: picking an @ / "/" item (Enter, Tab or a click) must not move the timeline (or an open thread's list) to its top: a list at its end
// goes back to its end after the pick, one read higher up is held where it is.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const method = (s, head, end) => { const a = s.indexOf(head); assert.ok(a >= 0, head); const b = s.indexOf(end, a + head.length); return s.slice(a, b < 0 ? undefined : b); };
const PICK = method(MAIN, "  pickMenu(i, c) {", "\n  }\n");
const HOLD = method(MAIN, "  holdPick(c) {", "\n  // Enter in the box:");
const THREAD = method(MAIN, "  threadView(t, v, cx) {", "  moreRow(t, e) {");

test("pickMenu: every pick path (Enter / Tab / click all end here) reads the list before the menu closes", () => {
  const a = PICK.indexOf("this.holdPick(c);"), b = PICK.indexOf("this.menu = null;");
  assert.ok(a > 0 && b > a, "holdPick runs before the menu is dropped");
  assert.match(MAIN, /\.on_click\(\(_e, c\) => this\.pickMenu\(i, c\)\)/); // the mouse pick
});

test("threadView: its list has its own tracked handle and last index", () => {
  assert.match(MAIN, /this\.tscroll = ScrollHandle\.new\(\);/);
  assert.match(THREAD, /this\.tLast = Math\.max\(0, items\.length - 1\);/);
  assert.match(THREAD, /id\("thread-items"\)[^\n]*track_scroll\(this\.tscroll\)/);
});

// holdPick built as a real function over fake handles and timers.
const body = HOLD.slice(HOLD.indexOf("{") + 1, HOLD.lastIndexOf("}"));
const hold = new Function("PIN_SLACK", "quietNow", "c", body);
const handle = (y, vh, ch) => ({ calls: [], offset: () => ({ y }), viewport_size: () => ({ height: vh }), content_size: () => ({ height: ch }), scroll_to_item(i) { this.calls.push(i); } });
const timer = () => { const ms = []; return { ms, c: { timer: { after(d, f) { ms.push(d); f(); } } } }; };
const desk = (over) => ({ ui: {}, pin: { pinned: true, ct: 1, vh: 1 }, reading: { k: 1 }, lastIdx: 7, tLast: 3, held: 0, holdPlace() { this.held++; this.pin = { ...this.pin, pinned: false }; }, ...over });
const quiet = () => false;

test("holdPick: a timeline at its end goes back to the end sentinel after the layout lands", () => {
  const h = handle(900, 600, 1520), d = desk({ scroll: h }), t = timer();
  hold.call(d, 40, quiet, t.c);
  assert.deepEqual(t.ms, [60, 220, 500]);
  assert.deepEqual(h.calls, [7, 7, 7]);
  assert.equal(d.pin.pinned, true);
  assert.equal(d.reading, null);
  assert.equal(d.held, 0);
});

test("holdPick: a timeline read higher up is held (no scroll)", () => {
  const h = handle(100, 600, 1520), d = desk({ scroll: h }), t = timer();
  hold.call(d, 40, quiet, t.c);
  assert.deepEqual(t.ms, []);
  assert.deepEqual(h.calls, []);
  assert.equal(d.held, 1);
  assert.equal(d.pin.pinned, false);
});

test("holdPick: an open thread uses its own handle and last index, and leaves the timeline's pin alone", () => {
  const room = handle(0, 600, 1520), th = handle(400, 300, 700), d = desk({ scroll: room, tscroll: th, mained: true, nav: { thread: "lead-x" } }), t = timer();
  hold.call(d, 40, quiet, t.c);
  assert.deepEqual(th.calls, [3, 3, 3]);
  assert.deepEqual(room.calls, []);
  assert.equal(d.held, 0);
  assert.deepEqual(d.reading, { k: 1 });
});

test("holdPick: a selection or press in progress is not moved; no handle or no timer does not throw", () => {
  const h = handle(900, 600, 1520), d = desk({ scroll: h }), t = timer();
  hold.call(d, 40, () => true, t.c);
  assert.deepEqual(h.calls, []);
  assert.doesNotThrow(() => hold.call(desk({ scroll: null }), 40, quiet, {}));
  assert.doesNotThrow(() => hold.call(desk({ scroll: handle(900, 600, 1520) }), 40, quiet, { notify() {} }));
});
