// #204: a decision card with options folds (자세히/접기), and a pinned list re-anchors at once when a row changes height (the up-and-down jump).
// The real view only shows in the installed app, so this tests the pure rules, a fake scroll model and the shape of the code.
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

// ---- sizeFollow: when a changed row height sends the view back to the end
test("sizeFollow: pinned, not reading, not quiet, and a change over 1px goes to the end", () => {
  assert.equal(I.sizeFollow({ pinned: true, reading: false, quiet: false, prev: 400, h: 2083 }).go, true);
  assert.equal(I.sizeFollow({ pinned: true, reading: false, quiet: false, prev: 2083, h: 400 }).go, true);
  assert.equal(I.sizeFollow({ pinned: true, reading: false, quiet: false, prev: 400, h: 402 }).go, true);
});

test("sizeFollow: unpinned, reading, quiet, a 1px change or the first report never go", () => {
  const base = { pinned: true, reading: false, quiet: false, prev: 400, h: 900 };
  assert.equal(I.sizeFollow({ ...base, pinned: false }).go, false); // the person scrolled up
  assert.equal(I.sizeFollow({ ...base, reading: true }).go, false); // a 자세히 click / hold
  assert.equal(I.sizeFollow({ ...base, quiet: true }).go, false); // a drag or selection
  assert.equal(I.sizeFollow({ ...base, h: 401 }).go, false); // within ROW_MOVE
  assert.equal(I.sizeFollow({ ...base, h: 400 }).go, false);
  assert.equal(I.sizeFollow({ ...base, prev: undefined }).go, false); // first report: nothing to compare
  assert.equal(I.sizeFollow({ ...base, prev: 0 }).go, false);
  assert.equal(I.sizeFollow({ ...base, h: NaN }).go, false);
  assert.equal(I.sizeFollow({}).go, false);
  assert.equal(I.sizeFollow(null).go, false);
});

test("sizeFollow: drop is set for a fall over ROW_DROP_LOG only, whatever the pin", () => {
  assert.equal(I.ROW_DROP_LOG, 200);
  assert.equal(I.sizeFollow({ pinned: true, prev: 2083, h: 400 }).drop, true);
  assert.equal(I.sizeFollow({ pinned: false, prev: 2083, h: 400 }).drop, true);
  assert.equal(I.sizeFollow({ pinned: true, prev: 600, h: 400 }).drop, false); // exactly 200 is not over
  assert.equal(I.sizeFollow({ pinned: true, prev: 400, h: 2083 }).drop, false); // growing is not a drop
  assert.equal(I.sizeFollow({ pinned: true, prev: 0, h: 10 }).drop, false);
  assert.ok(I.ROW_LOG_MS >= 1000 && I.ROW_MOVE === 1);
});

// ---- a fake scroll model: the row collapses for one frame, then lays out tall again
function fake({ ch, vh }) {
  const m = {
    ch, vh, y: Math.max(0, ch - vh), pinned: true, reading: false, quiet: false, last: new Map(), calls: 0,
    end() { return Math.max(0, m.ch - m.vh); },
    clamp() { m.y = Math.min(m.y, m.end()); }, // gpui clamps the offset when the content gets shorter
    scrollToEnd() { m.calls++; m.y = m.end(); }, // scroll_to_item(lastIdx): the end sentinel
    layout(key, h, follow) { // one frame: the row takes height h, the content follows, the size event fires
      const prev = m.last.get(key);
      m.ch += h - (prev ?? h);
      m.last.set(key, h);
      m.clamp();
      if (follow) { const f = I.sizeFollow({ pinned: m.pinned, reading: m.reading, quiet: m.quiet, prev, h }); if (f.go) m.scrollToEnd(); }
    },
  };
  return m;
}

test("a tall row that collapses 1683px for one frame and re-expands: pinned returns to the end through the re-anchor", () => {
  const run = (follow) => {
    const m = fake({ ch: 5000, vh: 800 });
    m.last.set("e:a", 2083);
    m.y = m.end();
    m.layout("e:a", 400, follow); // frame 1: fresh text views lay out short, offset clamped
    m.layout("e:a", 2083, follow); // frame 2: the row is tall again
    return m;
  };
  const without = run(false);
  assert.ok(without.y < without.end() - 1000, "without the re-anchor the view hangs above the end");
  const withIt = run(true);
  assert.equal(withIt.y, withIt.end(), "with it the view is at the end after the re-expansion frame");
  assert.equal(withIt.calls, 2);
});

test("the same collapse and re-expansion never moves a view the person scrolled up from", () => {
  const m = fake({ ch: 5000, vh: 800 });
  m.last.set("e:a", 2083);
  m.pinned = false;
  m.y = 1000; // reading higher up
  m.layout("e:a", 400, true);
  m.layout("e:a", 2083, true);
  assert.equal(m.y, 1000);
  assert.equal(m.calls, 0);
});

test("a click-held (reading) or dragged (quiet) view is not pulled either", () => {
  for (const hold of ["reading", "quiet"]) {
    const m = fake({ ch: 5000, vh: 800 });
    m.last.set("e:a", 2083);
    m[hold] = true;
    m.layout("e:a", 400, true);
    m.layout("e:a", 2083, true);
    assert.equal(m.calls, 0, hold);
  }
});

// ---- the card fold plan with a real long decision body
const LONG = [
  "배경: 지금 병합 대기 PR이 세 개 있고 서로 파일이 겹칩니다.", "- #201 입력창 높이", "- #202 경로 링크", "- #203 말풍선 접기", "이 순서에 따라 충돌이 달라집니다.",
  "어느 순서로 병합할까요?", "1안: #201 먼저", "  - 충돌이 가장 적다", "2안(추천): #202 먼저", "3안: 한 번에 묶기", "추천: 2안 — 겹치는 파일이 가장 적다", "참고: 병합 뒤 설치가 필요합니다.",
].join("\n");

test("decisionFoldPlan: a single question keeps its last line, the background and the tail text fold", () => {
  const p = I.decisionFoldPlan(I.decisionView(LONG), "병합 순서");
  assert.equal(p.multi, false);
  assert.equal(p.foldable, true);
  assert.equal(p.groups.length, 1);
  assert.equal(p.groups[0].tail, "어느 순서로 병합할까요?");
  assert.match(p.groups[0].lead, /^배경: 지금 병합 대기 PR/);
  assert.match(p.groups[0].lead, /#203 말풍선 접기\n이 순서에 따라/);
  assert.equal(p.groups[0].rest, "참고: 병합 뒤 설치가 필요합니다.");
  assert.equal(p.groups[0].q, `${p.groups[0].lead}\n${p.groups[0].tail}`); // expanded draws the whole question as before
});

test("decisionFoldPlan: a card with nothing to hide is not foldable; a multi-question card with an intro is", () => {
  assert.equal(I.decisionFoldPlan(I.decisionView("어느 쪽으로 갈까요?\n1안(추천): 지금\n2안: 나중\n추천: 1안 — 좋다"), "").foldable, false);
  const m = I.decisionFoldPlan(I.decisionView("결정이 필요합니다.\n① 병합 시점\n1안: 지금\n2안(추천): 다음 주\n② 순서\n1안: A 먼저\n2안: B 먼저\n추천: 2안 — 낫다"), "");
  assert.equal(m.multi, true);
  assert.equal(m.intro, "결정이 필요합니다.");
  assert.equal(m.foldable, true);
  assert.equal(I.decisionFoldPlan(null, "").foldable, false);
});

test("dropHeadLine: a first line that only repeats the heading goes; anything else stays", () => {
  assert.equal(I.dropHeadLine("병합 순서\n배경이 있다", "병합 순서"), "배경이 있다");
  assert.equal(I.dropHeadLine("## 병합 순서\n배경이 있다", "병합 순서"), "배경이 있다");
  assert.equal(I.dropHeadLine("다른 줄\n배경이 있다", "병합 순서"), "다른 줄\n배경이 있다");
  assert.equal(I.dropHeadLine("  글  ", ""), "글");
});

// ---- shape of the code
test("main.js: the helpers are the same text as inbox.cjs", () => {
  assert.equal(cut(MAIN, "sizeFollow"), cut(CJS, "sizeFollow"));
  assert.equal(cut(MAIN, "decisionFoldPlan"), cut(CJS, "decisionFoldPlan"));
  assert.equal(line(MAIN, "const dropHeadLine ="), line(CJS, "const dropHeadLine ="));
  assert.equal(line(MAIN, "const ROW_DROP_LOG ="), line(CJS, "const ROW_DROP_LOG ="));
  assert.ok(cut(MAIN, "sizeFollow").length > 100 && cut(MAIN, "decisionFoldPlan").length > 100);
});

test("main.js: every timeline row reports its height through sizeFollow and re-anchors with scroll_to_item(this.lastIdx)", () => {
  assert.match(MAIN, /track\(el, key\) \{ return this\.inPane \? el : el\.on_size_change\(\(size, c\) => this\.rowSize\(key, size\?\.height, c\)\); \}/); // #226: a thread's rows never move the channel list
  assert.match(MAIN, /blocks\.push\(this\.track\(this\.entryRow\(/); // entry rows
  assert.match(MAIN, /this\.track\(this\.typingRow|return this\.track\(h_flex\(\)\.id\(/); // typing rows
  assert.match(MAIN, /this\.track\([^\n]*`n:rs-\$\{hn\.ms\}`\)/); // handoff note
  assert.match(MAIN, /this\.track\(rn, `n:rc-\$\{v\.pick\}`\)/); // remote note
  const r = method(MAIN, "  rowSize(key, h, cx) {", "\n  }\n");
  assert.match(r, /sizeFollow\(\{ pinned: Boolean\(this\.pin\?\.pinned\), reading: Boolean\(this\.reading\), quiet: quietNow\(/);
  assert.match(r, /if \(f\.go && this\.scroll\) \{ this\.scroll\.scroll_to_item\(this\.lastIdx\); this\.noteReq\?\.\("row-size"\); try \{ cx\.notify\(\); \} catch \{\} \}/);
  assert.match(r, /ROW_LOG_MS/); // the diag line is rate limited per row
  assert.match(r, /this\.diag\(`row height fell:/);
  assert.match(r, /rows\.size > 800/); // the per-row memory is bounded
  assert.match(MAIN, /this\.rowH = new Map\(\)|this\.rowH\??\.clear\(\)|this\.rowH = null/); // and cleared on a room change
});

test("main.js: the pin guards stay in place", () => {
  for (const s of ["function pinStep(", "const pinCall =", "const quietNow ="]) assert.ok(MAIN.includes(s), s);
  assert.match(MAIN, /this\.reading/);
  assert.match(MAIN, /this\.pinTick|pinTick\(/);
});

test("main.js: a decision card folds with the same toggle, state and ids as the other cards", () => {
  const b = method(MAIN, "  bubble(t, s, it, accent, a, poRec = 0) {", "  decisionBody(");
  assert.match(b, /const dplan = view \? decisionFoldPlan\(view, mdPlain\(it\.head \|\| ""\)\.trim\(\)\) : null/);
  assert.match(b, /const dopen = Boolean\(dplan\?\.foldable\) && this\.isOpen\(s, it\)/);
  assert.match(b, /\.id\(`tg-\$\{s\.leader\}-\$\{it\.ts\}`\)/);
  assert.match(b, /dplan\?\.foldable \? mkToggle\(dopen\)/); // a decision card no longer needs `!view` for the toggle
  assert.match(b, /this\.holdReading\(\); this\.toggleOpen\(s, it\); this\.reveal\(this\.spot\(s, it\)\)/);
  assert.match(b, /\.child\(on \? "접기" : "자세히"\)/);
  assert.match(MAIN, /holdReading\(\) \{ try \{ this\.reading = \{ ch: this\.scroll\.content_size\(\)\.height, at: Date\.now\(\) \}; \} catch \{\} \}/);
});

test("main.js: decisionBody hides the intro, the question background and rest when collapsed, and keeps the option cards, tags and reason", () => {
  const d = method(MAIN, "  decisionBody(", "  // A message header");
  assert.match(d, /const plan = decisionFoldPlan\(view, head\)/);
  assert.match(d, /const open = plan\.foldable && this\.isOpen\(s, it\)/);
  assert.match(d, /const folded = plan\.foldable && !open/);
  assert.match(d, /intro && !folded/); // the intro only when expanded
  assert.match(d, /folded \? plan\.groups\[gi\]\.tail : plan\.groups\[gi\]\.q/); // the question's last line only when collapsed
  assert.match(d, /full && Boolean\(g\.rest\)/); // rest only when expanded (and the ask is open)
  assert.match(d, /const full = Boolean\(a\) && !folded/);
  assert.match(d, /추천 이유: /); // the reason stays
  assert.match(d, /this\.send\(a, `\$\{o\.n\}안 선택`, c, "choice"\)/); // the option cards still answer
  assert.match(d, /this\.md\(/); // an open ask still uses the Markdown view (#171)
});

// #273: a thread just opened draws its newest rows first (tLast small) and the rest ~120ms later (tLast grows). The #250 retry timers
// must read tLast when they scroll; a target index fixed at call time pulled the view to a middle row of the full list.
test("#273 main.js: threadFollow's end closure reads this.tLast at scroll time (the card row stays fixed)", () => {
  const f = method(MAIN, "  threadFollow(", "  moreRow(");
  assert.match(f, /const end = \(\) => \{ try \{ h\.scroll_to_item\(card && !mine \? cardAt : this\.tLast \?\? 0\); \} catch \{\} \};/);
  assert.equal(/const to = /.test(f), false); // no target index frozen at call time
  assert.equal((f.match(/scroll_to_item\(/g) ?? []).length, 1);
});
