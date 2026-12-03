// #208: the person's own long bubble laid out (near) empty for a frame on a redraw (diag: "row height fell: ... 1440 -> 60"), so the pinned list jumped
// up and back. Its text box now keeps the tallest height seen for the same words, width and text size. The real view only shows in the installed app,
// so this tests the pure rule, a fake list and the shape of the code.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const CJS = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8").replace(/\r\n/g, "\n");
const cut = (src, name) => { const i = src.indexOf(`function ${name}(`); return src.slice(i, src.indexOf("\n}\n", i)); };
const line = (src, head) => { const i = src.indexOf(head); return src.slice(i, src.indexOf("\n", i)); };
const method = (src, head, end) => { const i = src.indexOf(head); return src.slice(i, src.indexOf(end, i)); };

test("textFloor: keeps the tallest height seen, never lower", () => {
  assert.equal(I.textFloor(undefined, 1440), 1440); // first report
  assert.equal(I.textFloor(1440, 60), 1440); // the one-frame collapse does not lower it
  assert.equal(I.textFloor(1440, 1500), 1500); // a taller layout raises it
  assert.equal(I.textFloor(0, 60), 60);
});

test("textFloor: an odd height keeps what was there", () => {
  assert.equal(I.textFloor(1440, NaN), 1440);
  assert.equal(I.textFloor(1440, undefined), 1440);
  assert.equal(I.textFloor(1440, -5), 1440);
  assert.equal(I.textFloor(undefined, undefined), 0);
  assert.equal(I.textFloor(-3, 0), 0);
  assert.ok(I.TEXT_FLOOR_MAX >= 100);
});

// ---- a fake list: the own bubble's text box with the floor as its min height, the row reports to sizeFollow like rowSize does
function list() {
  const m = {
    ch: 3845, vh: 1074, y: 3845 - 1074, floors: new Map(), rows: new Map(), moves: 0,
    end() { return Math.max(0, m.ch - m.vh); },
    frame(key, textH, floor) { // one layout: the text lays out textH; the box is max(textH, floor) when the floor is on
      const box = floor ? Math.max(textH, m.floors.get(key) ?? 0) : textH;
      if (floor) m.floors.set(key, I.textFloor(m.floors.get(key), box));
      const row = box + 60 - 34; // the row around the text (padding, the → line)
      const prev = m.rows.get(key);
      m.ch += row - (prev ?? row);
      m.rows.set(key, row);
      m.y = Math.min(m.y, m.end());
      const f = I.sizeFollow({ pinned: true, reading: false, quiet: false, prev, h: row });
      if (f.go) { m.moves++; m.y = m.end(); }
      return f;
    },
  };
  return m;
}

test("the 1440 -> 60 -> 1440 frames move the list twice without the floor and not at all with it", () => {
  const run = (floor) => {
    const m = list();
    const k = "tl-me|1|long|560|420|12.5";
    m.frame(k, 1414, floor); // first layout: the whole text
    const y0 = m.y;
    const drops = [m.frame(k, 0, floor), m.frame(k, 1414, floor)]; // the redraw: an empty frame, then the text again
    return { m, y0, drops };
  };
  const off = run(false);
  assert.equal(off.m.moves, 2, "without the floor the pinned list is pulled down and back");
  assert.equal(off.drops[0].drop, true);
  const on = run(true);
  assert.equal(on.m.moves, 0, "with the floor the row height never changes");
  assert.equal(on.m.y, on.y0);
  assert.equal(on.drops[0].drop, false);
});

test("a new width is a new key: the box takes the new (shorter) height without a gap", () => {
  const m = list();
  m.frame("w560", 1414, true);
  m.frame("w800", 900, true); // the window got wider: the text wraps into fewer lines
  assert.equal(m.floors.get("w800"), 900);
});

// ---- shape of the code
test("main.js: textFloor is the same text as inbox.cjs", () => {
  assert.equal(cut(MAIN, "textFloor"), cut(CJS, "textFloor"));
  assert.equal(line(MAIN, "const TEXT_FLOOR_MAX ="), line(CJS, "const TEXT_FLOOR_MAX ="));
});

test("main.js: the own bubble's text goes through steadyText keyed by its words, width, cap and text size", () => {
  const me = method(MAIN, 'if (e.who === "me") {', 'if (e.who === "po") {');
  assert.match(me, /this\.steadyText\(`\$\{id\}-t`, cap == null \? "" : `\$\{id\}\|\$\{width\}\|\$\{cap\}\|\$\{fz\(12\.5\)\}`, this\.md\(`\$\{id\}-t`, words\)\)/);
  assert.doesNotMatch(me, /el\.child\(this\.md\(/); // never the bare text view again
});

test("main.js: steadyText (with a key) sets the floor as min height and raises it from the box's size event", () => {
  const st = method(MAIN, "  steadyText(id, key, el) {", "\n  }\n");
  assert.match(st, /if \(!key\) return el;/); // no floor before the column width is known
  assert.match(st, /min_h\(min\)/);
  assert.match(st, /on_size_change\(\(size\) => \{[^}]*textFloor\(floors\.get\(key\), size\?\.height\)/);
  assert.match(st, /TEXT_FLOOR_MAX/); // bounded
  assert.doesNotMatch(st, /notify/); // recording a height never redraws
});
