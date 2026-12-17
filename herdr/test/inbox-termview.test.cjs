// #212: the terminal preview of the PO desk ("터미널 보기") and its one-Esc button. Fakes only (no herdr): the methods are cut out of main.js and run on a fake `this`.
// Whether the real herdr draws the panel, scrolls it to the last line and shows a PO terminal's window in it is NOT verified here (no live app).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const methodOf = (src, head, next) => { const a = src.indexOf(head), b = src.indexOf(next, a + 1); assert.ok(a > 0 && b > a, head); return src.slice(a, b); };
const classOf = (head, next, globals) => {
  const m = methodOf(MAIN, head, next).replace(/\n\s*\/\/[^\n]*\s*$/g, "");
  const names = Object.keys(globals);
  const K = new Function(...names, `return (class { ${m} });`)(...names.map((k) => globals[k]));
  return Object.fromEntries(Object.getOwnPropertyNames(K.prototype).filter((n) => n !== "constructor").map((n) => [n, K.prototype[n]]));
};
const tick = () => new Promise((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };

// A chainable stand-in for the gpui builders: every call returns itself, `.when(cond, fn)` runs fn on a true cond, children and ids are recorded.
const chain = (rec) => {
  const p = new Proxy(function () {}, {
    get: (_t, k) => k === "when" ? (cond, fn) => { if (cond) fn(p); return p; }
      : k === "child" ? (x) => { rec.push(x); return p; } : k === "children" ? (xs) => { rec.push(...xs); return p; } : k === "id" ? (id) => { rec.push({ id }); return p; } : () => p,
  });
  return p;
};

const PREVIEW = { stopLocked: I.stopLocked, STOP_LOCK_MS: I.STOP_LOCK_MS, termTail: I.termTail, termEscBlock: I.termEscBlock, TERM_PREVIEW_LINES: I.TERM_PREVIEW_LINES, TERM_PREVIEW_MS: I.TERM_PREVIEW_MS,
  TERM_STUCK_HINT: I.TERM_STUCK_HINT, PO_OTHER: "~", PROMPT_MAX_H: 340, PROMPT_LINES_H: 240, stop: () => {}, fz: (n) => n };

const world = ({ term = { live: true, status: "idle" }, screen = "a\nb\nc\n", keys = { code: 0 }, pick = "po-a", drawing = true } = {}) => {
  const log = { hc: [], say: [], reads: 0, timers: [], notify: 0, scroll: [] };
  const g = { ...PREVIEW, hc: async (a) => { log.hc.push(a); return keys; }, v_flex: () => chain([]), h_flex: () => chain([]), div: () => chain([]), window: () => ({ platform: "macos" }) };
  const self = {
    ...classOf("  // ---- #212: the terminal preview of the desk", "  // #133: one Esc to the room's PO terminal", g),
    tp: null, tpGen: 0, tpEscAt: 0, tpScroll: { scroll_to_item: (i) => log.scroll.push(i) },
    drawing: () => drawing, view: () => ({ pick }), viewFresh: () => ({ pick }), say: (t, bad) => log.say.push({ t, bad: Boolean(bad) }), softNotify: () => { log.notify++; },
    poTerm: async () => term, remoteRead: async () => { log.reads++; return typeof screen === "function" ? screen(log.reads) : screen; }, sleepOn: () => tick(),
  };
  const cx = { notify() { log.notify++; }, timer: { after: (ms, fn) => { log.timers.push({ ms, fn: () => fn(cx) }); } }, spawn: (fn) => { Promise.resolve().then(() => fn(cx)); } };
  return { self, log, cx };
};

test("tpOpen: 바로 한 번 읽고 끝 줄을 보이며, 2초 뒤 다시 읽고, 닫으면 멈춘다", async () => {
  const w = world({ screen: (n) => (n === 1 ? "one\ntwo\n\n" : "one\ntwo\nthree\n") });
  w.self.tpOpen("po-a", "t1", w.cx);
  await settle();
  assert.equal(w.log.reads, 1);
  assert.deepEqual(w.self.tp, { room: "po-a", po: "t1", where: "po-a", who: "코디네이터", text: "one\ntwo", failed: false }); // #233: where = the room (no thread), who = the label
  const next = w.log.timers.find((t) => t.ms === I.TERM_PREVIEW_MS);
  assert.ok(next, "the next read is 2 s later");
  next.fn(); await settle();
  assert.equal(w.log.reads, 2);
  assert.equal(w.self.tp.text, "one\ntwo\nthree");
  assert.ok(w.log.timers.some((t) => t.ms === 120), "scroll to the last line is scheduled");
  w.log.timers.filter((t) => t.ms === 120).at(-1).fn();
  assert.deepEqual(w.log.scroll.slice(-1), [2]);
  w.self.tpClose(w.cx);
  assert.equal(w.self.tp, null);
  const before = w.log.reads;
  w.log.timers.filter((t) => t.ms === I.TERM_PREVIEW_MS).forEach((t) => t.fn()); await settle();
  assert.equal(w.log.reads, before, "a closed preview reads nothing and starts no new timer");
});

test("tpTick: 데스크가 안 그려지거나 다른 방이 떠 있으면 읽지 않고 타이머만 이어 간다; 읽기 실패는 첫 화면에서만 '못 읽음'", async () => {
  const hidden = world({ drawing: false });
  hidden.self.tpOpen("po-a", "t1", hidden.cx); await settle();
  assert.equal(hidden.log.reads, 0);
  assert.ok(hidden.log.timers.some((t) => t.ms === I.TERM_PREVIEW_MS));
  const other = world({ pick: "po-b" });
  other.self.tpOpen("po-a", "t1", other.cx); await settle();
  assert.equal(other.log.reads, 0);
  const bad = world({ screen: () => null });
  bad.self.tpOpen("po-a", "t1", bad.cx); await settle();
  assert.equal(bad.self.tp.text, null);
  assert.equal(bad.self.tp.failed, true);
  const keep = world({ screen: (n) => (n === 1 ? "shown" : null) });
  keep.self.tpOpen("po-a", "t1", keep.cx); await settle();
  keep.log.timers.find((t) => t.ms === I.TERM_PREVIEW_MS).fn(); await settle();
  assert.equal(keep.self.tp.text, "shown", "a failed re-read keeps the screen");
});

test("tpOpen: PO 없는 방·'PO 모름' 방에서는 열지 않는다", () => {
  const w = world();
  w.self.tpOpen("po-a", "", w.cx); w.self.tpOpen("~", "t1", w.cx); w.self.tpOpen("", "t1", w.cx);
  assert.equal(w.self.tp, null);
  assert.equal(w.self.tpShow("po-a", "", w.cx), false);
  assert.equal(w.log.say.length, 0);
});

test("tpEsc: PO가 일하는 중이면 Esc를 보내지 않고 이유를 말하며 잠금을 돌려준다", async () => {
  const w = world({ term: { live: true, status: "working" } });
  w.self.tpOpen("po-a", "t1", w.cx); await settle();
  w.self.tpEsc(w.cx); await settle();
  assert.ok(!w.log.hc.some((a) => a[0] === "keys"));
  assert.match(w.log.say.at(-1).t, /일하는 중/);
  assert.equal(w.log.say.at(-1).bad, true);
  assert.equal(w.self.tpEscAt, 0);
  for (const term of [null, { live: false, status: "idle" }]) {
    const x = world({ term });
    x.self.tpOpen("po-a", "t1", x.cx); await settle();
    x.self.tpEsc(x.cx); await settle();
    assert.ok(!x.log.hc.some((a) => a[0] === "keys"));
    assert.equal(x.log.say.at(-1).bad, true);
  }
});

test("tpEsc: 쉬는 중이면 Esc를 정확히 한 번 보내고 2.5초 잠금, 보낸 뒤 화면을 다시 읽는다", async () => {
  const w = world({ screen: (n) => (n <= 1 ? "window open" : "window closed") });
  w.self.tpOpen("po-a", "t1", w.cx); await settle();
  w.self.tpEsc(w.cx); w.self.tpEsc(w.cx); // a double click
  await settle();
  assert.deepEqual(w.log.hc.filter((a) => a[0] === "keys"), [["keys", "t1", "esc"]]);
  assert.ok(w.self.tpEscAt > 0);
  assert.ok(I.stopLocked(w.self.tpEscAt, Date.now()));
  assert.ok(w.log.timers.some((t) => t.ms === I.STOP_LOCK_MS + 50), "the button is redrawn when the lock ends");
  assert.equal(w.self.tp.text, "window closed", "the preview is read again right after");
  w.self.tpEsc(w.cx); await settle();
  assert.equal(w.log.hc.filter((a) => a[0] === "keys").length, 1, "still locked");
  w.self.tpEscAt = Date.now() - I.STOP_LOCK_MS - 1;
  w.self.tpEsc(w.cx); await settle();
  assert.equal(w.log.hc.filter((a) => a[0] === "keys").length, 2, "after the lock a new press goes out");
});

test("tpEsc: Esc 전송이 실패하면 잠금을 돌려준다", async () => {
  const w = world({ keys: { code: 1 } });
  w.self.tpOpen("po-a", "t1", w.cx); await settle();
  w.self.tpEsc(w.cx); await settle();
  assert.equal(w.self.tpEscAt, 0);
  assert.equal(w.log.say.at(-1).bad, true);
});

test("termPreview: 닫혀 있거나 다른 방이면 null, 열려 있으면 Esc 보내기·닫기 버튼과 줄들이 있고, 잠금 중에는 Esc 버튼이 꺼진다", async () => {
  const rec = [];
  const g = { ...PREVIEW, v_flex: () => chain(rec), h_flex: () => chain(rec), div: () => chain(rec) };
  const buttons = [];
  const self = { ...classOf("  // ---- #212: the terminal preview of the desk", "  // #133: one Esc to the room's PO terminal", g),
    tp: null, tpEscAt: 0, tpScroll: null, mono: () => "Menlo", button: (t, id, label, fn, o) => { buttons.push({ id, label, disabled: o?.disabled ?? "" }); return { id }; } };
  const t = {};
  assert.equal(self.termPreview(t, { pick: "po-a" }), null);
  self.tp = { room: "po-b", po: "t1", text: "x", failed: false };
  assert.equal(self.termPreview(t, { pick: "po-a" }), null);
  self.tp = { room: "po-a", po: "t1", text: "l1\nl2", failed: false };
  assert.ok(self.termPreview(t, { pick: "po-a" }));
  assert.deepEqual(buttons.map((b) => [b.id, b.label, b.disabled]), [["tp-esc", "Esc 보내기", ""], ["tp-close", "닫기", ""]]);
  assert.ok(rec.includes("l1") && rec.includes("l2"));
  buttons.length = 0;
  self.tpEscAt = Date.now();
  self.termPreview(t, { pick: "po-a" });
  assert.ok(buttons.find((b) => b.id === "tp-esc").disabled);
});

// --- recovery: a UI-mode send that does not get in opens the preview with the hint ---
const NOT_STARTED = { code: 0, stdout: JSON.stringify({ started: false, status: "done", turn: 1 }), stderr: "" };
const TEXT = "안녕 PO";
const send = async ({ screen, withShow = true }) => {
  const log = { marks: [], say: [], shown: [] };
  const g = { toLead: (r) => Boolean(r?.to && (r.kind === "chat" || r.direct)), restartSendResult: I.restartSendResult, inputHas: I.inputHas, PROMPT_LINES: 40, RESTART_REC_MS: 20, SEND_PROOF_BACK_MS: I.SEND_PROOF_BACK_MS, hookProved: I.hookProved, cutHead: I.cutHead,
    hc: async (a) => (a[0] === "send" ? NOT_STARTED : { code: 0, stdout: screen, stderr: "" }) };
  const self = {
    ...(() => { const m = methodOf(MAIN, "  deliverByAddress(po, text, c, rec, ok, id) {", "  // Gives the keyboard back after a send").replace(/\n\s*\/\/[^\n]*\s*$/g, ""); const names = Object.keys(g); return new Function(...names, `return ({ ${m} });`)(...names.map((k) => g[k])); })(),
    opening: new Set(), isBlocked: () => false, poSeen: async () => false, mark: (id, st) => log.marks.push(st), say: (t, bad) => log.say.push({ t, bad: Boolean(bad) }), diag() {},
    ...(withShow ? { tpShow: (room, po) => { log.shown.push({ room, po }); self.say(I.TERM_STUCK_HINT, true); return true; } } : {}),
  };
  const cx = { notify() {} };
  self.deliverByAddress("t1", TEXT, { spawn: (fn) => { Promise.resolve().then(() => fn(cx)); } }, { text: TEXT, po: "po-a", kind: "chat" }, null, "r1");
  for (let i = 0; i < 30; i++) await tick();
  await new Promise((r) => setTimeout(r, 40));
  for (let i = 0; i < 10; i++) await tick();
  return log;
};

test("복구: 대화 화면 전송이 failed로 끝나면 터미널 보기를 열고 안내를 말한다", async () => {
  const log = await send({ screen: "● Done.\n╭──╮\n│ ❯ │\n╰──╯\n" });
  assert.deepEqual(log.marks, ["sending", "failed"]);
  assert.deepEqual(log.shown, [{ room: "po-a", po: "t1" }]);
  assert.equal(log.say.at(-1).t, "코디네이터 터미널에 창이 떠 있으면 글이 들어가지 않습니다 — 터미널 보기에서 확인하고 Esc 보내기로 닫은 뒤 다시 보내세요.");
  assert.equal(log.say.at(-1).bad, true);
});

test("복구: 글은 들어갔지만 Enter가 안 눌린 noenter에서도 터미널 보기를 연다", async () => {
  const log = await send({ screen: `● Done.\n╭──╮\n│ ❯ ${TEXT} │\n╰──╯\n` });
  assert.deepEqual(log.marks, ["sending", "noenter"]);
  assert.equal(log.shown.length, 1);
});

test("복구: 터미널 보기를 못 여는 환경이면 예전 실패 안내를 그대로 말한다", async () => {
  const log = await send({ screen: "● Done.\n╭──╮\n│ ❯ │\n╰──╯\n", withShow: false });
  assert.match(log.say.at(-1).t, /보내지 못했습니다/);
});

// --- #212: the real PO terminal (area under the desk, else a floating window, else the preview above) ---
const INSTALL = require("../install.cjs");
const TERMS = [{ address: "t7", name: "po", labels: { role: "po", po: "demo" }, where: "main / PO · Demo" }, { address: "t9", name: "x" }];

test("termWindowSpec: 막대 + {terminal: 주소} 블록의 window 오버레이, 주소가 없으면 null", () => {
  const spec = I.termWindowSpec(TERMS[0], "Demo");
  assert.equal(spec.kind, "window");
  assert.equal(spec.key, "inbox-po-term");
  assert.equal(spec.width, 0.6); assert.equal(spec.height, 0.7);
  assert.equal(spec.layout.type, "column");
  const [bar, term] = spec.layout.children;
  assert.deepEqual(bar.content, { mod: "inbox", props: { mode: "termbar", po: "t7", title: "Demo" } });
  assert.deepEqual(bar.size, { px: I.TERM_BAR_PX });
  assert.deepEqual(term.content, { terminal: "t7" });
  assert.equal(I.termWindowSpec(null), null);
  assert.equal(I.termWindowSpec({ address: " " }), null);
  assert.equal(I.termWindowSpec({ address: "t1" }).layout.children[0].content.props.title, "t1", "no title: the address");
});

test("termViewPlan: 영역 > 창 > 미리보기, 터미널이 목록에 없으면 항상 미리보기", () => {
  assert.deepEqual(I.termViewPlan(TERMS, "t7", "demo", { area: true, overlay: true }), { mode: "area", terminal: "t7", id: "inbox-term" });
  const w = I.termViewPlan(TERMS, "t7", "demo", { overlay: true });
  assert.equal(w.mode, "window");
  assert.equal(w.spec.layout.children[0].content.props.title, "Demo", "the picker label names the PO");
  assert.equal(I.termViewPlan(TERMS, "t7", "demo", {}).mode, "preview");
  assert.equal(I.termViewPlan(TERMS, "t7", "demo").mode, "preview");
  for (const po of ["", null, "t404"]) assert.equal(I.termViewPlan(TERMS, po, "demo", { area: true, overlay: true }).mode, "preview");
  assert.equal(I.termViewPlan(null, "t7", "demo", { area: true, overlay: true }).mode, "preview");
});

test("termAreaPresent: 레이아웃 트리에서 inbox-term 칸을 찾는다", () => {
  const tree = { id: "root", type: "row", children: [{ id: "a", type: "column", children: [{ id: "inbox-term", type: "column" }] }] };
  assert.equal(I.termAreaPresent(tree), true);
  assert.equal(I.termAreaPresent({ id: "root", children: [{ id: "main" }] }), false);
  assert.equal(I.termAreaPresent(null), false);
  assert.equal(I.termAreaPresent(undefined), false);
});

test("main.js와 inbox.cjs는 터미널 창 도우미를 똑같이 정의한다", () => {
  const cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8").replace(/\r\n/g, "\n");
  const take = (s) => s.slice(s.indexOf("// #212: the interactive PO terminal as a floating window"), s.indexOf("// ---- The PO picker."));
  assert.ok(take(MAIN).length > 1500);
  assert.equal(take(MAIN), take(cjs));
});

const opener = ({ terms = TERMS, tree = { id: "root", children: [{ id: "inbox-term" }] }, overlay = true, failRun = false, failOverlay = false } = {}) => {
  const log = { run: [], overlay: [], diag: [], say: [], notify: 0, keys: [] };
  const g = { ...PREVIEW, termViewPlan: I.termViewPlan, termAreaPresent: I.termAreaPresent, TERM_WINDOW_HINT: I.TERM_WINDOW_HINT, cutHead: I.cutHead, layout: () => tree, termKeys: (t) => log.keys.push(t),
    run: (c, a) => { log.run.push([c, a]); if (failRun) throw new Error("no"); },
    ...(overlay ? { openOverlay: (s) => { log.overlay.push(s); if (failOverlay) throw new Error("old"); } } : {}) };
  const names = Object.keys(g);
  const m = methodOf(MAIN, "  tpOpen(room, po, c, where = room, who = \"코디네이터\") {", "  tpClose(c) {").replace(/\n\s*\/\/[^\n]*(?=\n)/g, "");
  const K = new Function(...names, `return (class { ${m} });`)(...names.map((k) => g[k]));
  const self = Object.assign(Object.create(K.prototype), { tp: { room: "po-a", po: "t7", text: "x", failed: false }, tpGen: 3, liveTerms: () => terms, diag: (t) => log.diag.push(t), say: (t, bad) => log.say.push({ t, bad }),
    tpTick: () => { log.ticked = true; } });
  return { self, log, cx: { notify() { log.notify++; } } };
};

test("tpOpen: 영역이 있으면 agent.focus 뒤 layout.show, 미리보기는 닫는다", () => {
  const o = opener();
  assert.equal(o.self.tpOpen("po-a", "t7", o.cx), "area");
  assert.deepEqual(o.log.run, [["agent.focus", { terminal: "t7" }], ["layout.show", { id: "inbox-term" }]]);
  assert.deepEqual(o.log.keys, ["t7"]); // the keyboard goes to the shown terminal
  assert.equal(o.self.tp, null);
  assert.equal(o.log.overlay.length, 0);
  assert.equal(o.log.ticked, undefined);
});

test("tpOpen: 영역이 없는 예전 -ui 레이아웃은 창, 창을 못 띄우는 호스트만 미리보기(창을 띄울 수 있으면 색 없는 미리보기 대신 안내)", () => {
  const w = opener({ tree: { id: "root", children: [{ id: "main" }] } });
  assert.equal(w.self.tpOpen("po-a", "t7", w.cx), "window");
  assert.equal(w.log.overlay.length, 1);
  assert.deepEqual(w.log.overlay[0].layout.children[1].content, { terminal: "t7" });
  assert.equal(w.log.run.length, 0);
  const noOverlay = opener({ tree: {}, overlay: false });
  assert.equal(noOverlay.self.tpOpen("po-a", "t7", noOverlay.cx), "preview");
  assert.ok(noOverlay.log.ticked && noOverlay.self.tp);
  const noTerm = opener({ terms: [] });
  assert.equal(noTerm.self.tpOpen("po-a", "t7", noTerm.cx), "");
  assert.match(noTerm.log.say.at(-1).t, /터미널을 열지 못했습니다/);
});

test("tpOpen: 영역 열기가 실패하면 창으로, 창 열기도 실패하면 미리보기 없이 안내한다", () => {
  const a = opener({ failRun: true });
  assert.equal(a.self.tpOpen("po-a", "t7", a.cx), "window");
  assert.ok(a.log.diag.some((d) => /terminal area failed/.test(d)));
  const b = opener({ failRun: true, failOverlay: true });
  assert.equal(b.self.tpOpen("po-a", "t7", b.cx), "");
  assert.ok(b.log.diag.some((d) => /terminal window failed/.test(d)));
});

test("tpShow: 영역·창이면 창 안내, 미리보기면 예전 안내를 말한다", () => {
  const a = opener();
  assert.equal(a.self.tpShow("po-a", "t7", a.cx), true);
  assert.equal(a.log.say.at(-1).t, I.TERM_WINDOW_HINT);
  const p = opener({ overlay: false, tree: {} });
  assert.equal(p.self.tpShow("po-a", "t7", p.cx), true);
  assert.equal(p.log.say.at(-1).t, I.TERM_STUCK_HINT);
  assert.equal(p.self.tpShow("~", "t7", p.cx), false);
});

test("termbar: 막대 모드는 init에서 아무것도 준비하지 않고, 닫기는 오버레이가 있으면 닫고 없으면 영역을 숨긴다", () => {
  assert.match(MAIN, /this\.termbar = mode === "termbar"/);
  assert.match(MAIN, /if \(p\.overlay\) closeOverlay\(p\.overlay\); else run\("layout\.hide", \{ id: TERM_AREA_ID \}\)/);
});

test("deriveUiLayout: 데스크 밑에 숨은 inbox-term 영역(막대 + 에이전트 칸)을 넣고, 데스크의 크기는 감싼 칸이 가진다", () => {
  const base = { id: "root", type: "row", children: [{ id: "main", type: "block", size: { weight: 3 }, content: { tab: "active" } }, { id: "side", type: "block", content: { mod: "work" } }] };
  const ui = INSTALL.deriveUiLayout(base);
  const col = ui.children[0];
  assert.equal(col.id, "main-col");
  assert.deepEqual(col.size, { weight: 3 });
  assert.equal(col.children[0].id, "main");
  assert.equal(col.children[0].size, undefined);
  assert.deepEqual(col.children[0].content, { mod: "inbox", props: { mode: "main" } });
  const area = col.children[1];
  assert.equal(area.id, "inbox-term"); assert.equal(area.hidden, true);
  assert.deepEqual(area.children.map((c) => c.content), [{ mod: "inbox", props: { mode: "termbar" } }, { agent: "focused" }]);
  assert.equal(I.termAreaPresent(ui), true);
  assert.equal(I.termAreaPresent(base), false);
  assert.equal(base.children[0].id, "main", "the base layout is not changed");
  // #240: the sidebar is hidden in the chat layout only; a layout without one is fine.
  const withSide = { id: "root", type: "row", children: [{ id: "sidebar", type: "column", children: [] }, { id: "main", type: "block", content: { tab: "active" } }] };
  const ui2 = INSTALL.deriveUiLayout(withSide);
  assert.equal(ui2.children[0].hidden, true);
  assert.equal(withSide.children[0].hidden, undefined);
});

test("termKeys: 터미널 칸·창을 열면 pane.focus로 키보드를 그 PO 터미널에 준다(그려진 뒤 한 번 더)", () => {
  const src = MAIN.slice(MAIN.indexOf("function termKeys(terminal) {"), MAIN.indexOf("const TERM_FOCUS_LATE_MS"));
  const calls = [], later = [];
  let away = 0; // #233: keysAway marks each hand-off, so the inbox shell does not take the keyboard back right after
  const f = new Function("run", "setTimeout", "TERM_FOCUS_LATE_MS", "keysAway", `${src}; return termKeys;`)((c, a) => calls.push([c, a]), (fn, ms) => later.push([fn, ms]), 150, () => { away++; });
  f("");
  assert.equal(calls.length, 0);
  assert.equal(away, 0);
  f("t7");
  assert.deepEqual(calls, [["pane.focus", { terminal: "t7" }]]);
  assert.ok(away >= 1, "the hand-off is marked");
  assert.equal(later.length, 1); const before = away; later[0][0]();
  assert.equal(calls.length, 2);
  assert.ok(away > before, "the late focus marks it again");
  assert.ok(/termbar-type/.test(MAIN) && /termKeys\(plan\.spec/.test(MAIN));
});
