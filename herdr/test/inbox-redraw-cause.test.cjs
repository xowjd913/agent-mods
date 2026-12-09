"use strict";
// #255: the inbox names what made it redraw (a reason per request, one diag line per 10 s, the reason and shared writes on a cut), writes the
// shared values a draw wants from pinTick instead of inside view(), redraws for a step line only when a draw shows it, and the work chip opens
// the whole step line on click.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SRC = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const method = (name) => {
  const a = SRC.indexOf(`\n  ${name}(`);
  assert.ok(a > 0, name);
  const b = SRC.indexOf("\n  }\n", a);
  return SRC.slice(a + 1, b + 4);
};
const oneLine = (name) => { // a method written on one line
  const a = SRC.indexOf(`\n  ${name}(`);
  assert.ok(a > 0, name);
  return SRC.slice(a + 1, SRC.indexOf("\n", a + 1));
};
const helpers = (setShared) => {
  const a = SRC.indexOf("const WHY_MS = ");
  const b = SRC.indexOf("  q.clear();\n  return done;\n}\n", a);
  assert.ok(a > 0 && b > a);
  const body = SRC.slice(a, b + "  q.clear();\n  return done;\n}\n".length);
  return new Function("setShared", `${body}\nreturn { WHY_MS, whyCount, whySummary, SHARED_LOG, putShared, sharedSince, lateSet, lateRead, lateFlush, openToggled, lateSame };`)(setShared);
};

test("whySummary: one line, most first, total in front; empty when nothing was counted", () => {
  const H = helpers(() => {});
  assert.equal(H.WHY_MS, 10000);
  const m = {};
  for (const w of ["steps", "steps", "subs", "lag", "external", "steps", "external", "steps", "subs", "steps", "steps", "steps"]) H.whyCount(m, w);
  assert.equal(H.whySummary(m), "redraws 10s: 12 (steps=7 external=2 subs=2 lag=1)");
  assert.equal(H.whySummary({}), "");
  assert.equal(H.whySummary(undefined), "");
  assert.equal(H.whySummary(H.whyCount({}, "")), "redraws 10s: 1 (?=1)");
});

test("lateTick: the summary goes out once per WHY_MS and the counts start over", () => {
  const H = helpers(() => {});
  const body = method("lateTick");
  const lines = [];
  const T = new Function("WHY_MS", "whySummary", "lateFlush", "gapOk", "shared", "putShared", `return { ${body} };`)(H.WHY_MS, H.whySummary, H.lateFlush, () => true, () => undefined, () => {});
  const v = Object.assign(T, { whys: { steps: 3, subs: 1 }, whyAt: 1000, diag: (l) => lines.push(l), noteReq() {} });
  v.lateTick(1000 + 9999);
  assert.deepEqual(lines, []);
  v.lateTick(1000 + 10000);
  assert.deepEqual(lines, ["redraws 10s: 4 (steps=3 subs=1)"]);
  assert.deepEqual(v.whys, {});
  assert.equal(v.whyAt, 11000);
  v.lateTick(30000); // nothing counted: no line
  assert.equal(lines.length, 1);
});

test("putShared logs the key; sharedSince names the keys written within 800 ms of a draw's start, once each", () => {
  const writes = [];
  const H = helpers((k, v) => writes.push([k, v]));
  H.putShared("inbox.pick", "p1");
  assert.deepEqual(writes, [["inbox.pick", "p1"]]);
  assert.equal(H.SHARED_LOG.at(-1).key, "inbox.pick");
  const log = [{ key: "a", at: 100 }, { key: "b", at: 500 }, { key: "a", at: 700 }, { key: "c", at: 950 }];
  assert.deepEqual(H.sharedSince(log, 100), ["a", "b"]);
  assert.deepEqual(H.sharedSince(log, 0), ["a", "b"]);
  assert.deepEqual(H.sharedSince(log, 1000), []);
  for (let i = 0; i < 60; i++) H.putShared(`k${i}`, i);
  assert.equal(H.SHARED_LOG.length, 40); // bounded
});

test("the deferred queue: a set keeps the last value, seeds merge per subkey, reads see the queued values", () => {
  const H = helpers(() => {});
  const q = new Map();
  H.lateSet(q, "pick", "a", "set", "old");
  H.lateSet(q, "pick", "b", "set", "old");
  assert.equal(q.size, 1);
  assert.equal(H.lateRead(q, "pick", "old"), "b");
  assert.equal(H.lateRead(q, "pick", "clicked"), "clicked", "a write made since wins");
  H.lateSet(q, "seen", { x: 1 }, "seed");
  H.lateSet(q, "seen", { x: 2, y: 3 }, "seed");
  assert.deepEqual(H.lateRead(q, "seen", { z: 9 }), { x: 1, y: 3, z: 9 }, "the first seed of a subkey stays; the shared value wins");
  assert.deepEqual(H.lateRead(q, "seen", { x: 7 }), { x: 7, y: 3 });
  assert.equal(H.lateRead(q, "none", 5), 5);
  assert.equal(H.lateRead(null, "none", 5), 5);
});

test("lateFlush writes only values that differ, then empties the queue", () => {
  const H = helpers(() => {});
  const store = { pick: "old", same: "v", moved: "now", seen: { x: 1 }, full: { a: 1 } };
  const writes = [];
  const q = new Map();
  H.lateSet(q, "pick", "new", "set", "old");
  H.lateSet(q, "same", "v", "set", "v"); // already holds it
  H.lateSet(q, "moved", "mine", "set", "before"); // changed since it was queued
  H.lateSet(q, "seen", { x: 5, y: 2 }, "seed");
  H.lateSet(q, "full", { a: 9 }, "seed"); // adds no subkey
  const done = H.lateFlush(q, (k) => store[k], (k, v) => { writes.push([k, v]); store[k] = v; });
  assert.deepEqual(done, ["pick", "seen"]);
  assert.deepEqual(writes, [["pick", "new"], ["seen", { x: 1, y: 2 }]]);
  assert.equal(q.size, 0);
});

test("lateTick flushes the queue only when no draw is open and the gap allows; the next draw is counted as late", () => {
  const H = helpers(() => {});
  const body = method("lateTick");
  let gap = false;
  const store = { pick: "" }, writes = [];
  const T = new Function("WHY_MS", "whySummary", "lateFlush", "gapOk", "shared", "putShared", `return { ${body} };`)(
    H.WHY_MS, H.whySummary, H.lateFlush, () => gap, (k) => store[k], (k, v) => { writes.push([k, v]); store[k] = v; });
  const notes = [];
  const v = Object.assign(T, { whys: {}, whyAt: Date.now(), diag() {}, noteReq: (w) => notes.push(w), lateQ: H.lateSet(new Map(), "pick", "p1", "set", ""), rOpen: 0 });
  v.lateTick(v.whyAt + 1);
  assert.equal(writes.length, 0, "the gap holds it");
  gap = true; v.rOpen = 123;
  v.lateTick(v.whyAt + 1);
  assert.equal(writes.length, 0, "an open draw holds it");
  v.rOpen = 0;
  v.lateTick(v.whyAt + 1);
  assert.deepEqual(writes, [["pick", "p1"]]);
  assert.deepEqual(notes, ["late:pick"]);
  assert.equal(v.lateQ.size, 0);
  assert.match(method("pinTick"), /this\.lateTick\(nowCut\);/);
});

test("view() writes no shared value; it queues them (lateWant) and reads them back (lateGet)", () => {
  const a = SRC.indexOf("\n  view() {"), b = SRC.indexOf("\n  markSeen() {");
  assert.ok(a > 0 && b > a);
  const vw = SRC.slice(a, b);
  assert.doesNotMatch(vw, /setShared\(|putShared\(/);
  assert.match(vw, /this\.lateWant\(solo \? SOLO_PICK_KEY : PICK_KEY, pick\)/);
  assert.match(vw, /this\.lateWant\(THREAD_SEEN_KEY, seeds, "seed"\)/);
  assert.match(vw, /this\.lateWant\(THREAD_SEEN_KEY, rseeds, "seed"\)/);
  assert.match(vw, /last = aliasOf\(this\.lateGet\(PICK_KEY\) \?\? ""\)/);
  assert.match(vw, /tseen = this\.lateGet\(THREAD_SEEN_KEY\)/);
  assert.match(oneLine("lateGet"), /lateRead\(this\.lateQ, key, cur\)/);
  assert.match(oneLine("lateWant"), /lateSet\(this\.lateQ \?\?= new Map\(\), key, v, mode, base\)/);
});

test("every shared write outside the names / chat blocks goes through putShared", () => {
  const out = SRC.replace(/\/\/ names:begin[\s\S]*?\/\/ names:end/, "").replace(/\/\/ chat:begin[\s\S]*?\/\/ chat:end/, "");
  const calls = (out.match(/(?<![\w.])setShared\(/g) ?? []).length;
  assert.equal(calls, 1, "only putShared itself calls setShared");
  assert.match(out, /function putShared\(key, value\) \{[\s\S]*?return setShared\(key, value\);/);
});

test("render counts the reason of each draw; a request carries its reason; a cut names its reason and the shared writes", () => {
  assert.match(SRC, /this\.rOpen = t0; this\.rWhy = this\.drawWhy\(t0\); this\.whyQ = ""; whyCount\(this\.whys \?\?= \{\}, this\.rWhy\);/);
  assert.match(method("onCut"), /why=\$\{this\.rWhy \|\| "\?"\}, shared=\[\$\{sharedSince\(SHARED_LOG, open\)\.join\(","\)\}\]/);
  const H = helpers(() => {});
  const D = new Function("SHARED_LOG", "INPUT_WHY_MS", `return { ${method("drawWhy")}, ${oneLine("noteReq")} };`)(H.SHARED_LOG, 600);
  const v = Object.assign(D, { whyQ: "", rAt: 0, inputAt: 0, keyAt: 0, ui: {} });
  const now = Date.now() + 100000;
  assert.equal(v.drawWhy(now), "external");
  v.noteReq("steps"); v.noteReq("subs");
  assert.equal(v.drawWhy(now + 10), "steps", "the first request since the last draw");
  v.whyQ = ""; v.inputAt = now + 15;
  assert.equal(v.drawWhy(now + 20), "user");
  H.SHARED_LOG.push({ key: "inbox.pick", at: now + 30 });
  v.inputAt = 0;
  assert.equal(v.drawWhy(now + 40), "shared:inbox.pick");
  assert.equal(v.drawWhy(now + 50), "external", "a write before the last draw is not this draw's reason");
  assert.match(SRC, /this\.softNotify\(cx, "steps"\)/);
  assert.match(SRC, /this\.softNotify\(cx, "subs"\)/);
  assert.match(SRC, /this\.dirtyWhy \|\|= "lag"/);
});

test("loadSteps asks for a redraw only for a step line the last draw read, or one whose error line changes", () => {
  assert.match(method("loadSteps"), /if \(msg !== prev\.msg && \(this\.stepSeen\?\.has\(a\) \|\| agentError\(msg\) !== agentError\(prev\.msg\)\)\) this\.softNotify\(cx, "steps"\);/);
  assert.match(oneLine("stepOf"), /\(this\.stepSeen \?\?= new Set\(\)\)\.add\(addr\)/);
  for (const m of ["typingRow", "activityOf", "rxWorkText"]) assert.match(method(m), /this\.stepOf\(/, m);
  assert.match(method("full"), /this\.stepSeen = new Set\(\);/);
});

test("work chip: a click opens / closes the whole step line under the chips, one message at a time", () => {
  const piece = method("rxWorkPiece");
  assert.match(piece, /\.tooltip\(full \|\| label\.slice\(3\)\)/, "the hover tooltip stays");
  assert.match(piece, /on_mouse_down\("left", stop\)\.on_click\(\(_e, c\) => this\.workToggle\(e, c\)\)/);
  assert.match(method("rxBlock"), /\.when\(Boolean\(wf\), \(el\) => el\.child\(wf\)\)/);
  const els = [];
  const div = () => { const el = { calls: [] }; for (const f of ["id", "min_w", "text_size", "text_color", "child"]) el[f] = (...a) => { el.calls.push([f, ...a]); return el; }; els.push(el); return el; };
  const W = new Function("div", "tlId", "fz", `return { ${oneLine("workToggle")}, ${method("rxWorkFull")} };`)(div, (k) => `tl-${k}`, (n) => n);
  let notes = 0, stops = 0;
  const v = Object.assign(W, { workOpen: null, ask: (c, why) => { assert.equal(why, "work"); c.notify(); }, rxWorkText: () => ["테스트 중", "Bash(npm test -- --watch=false)"] });
  const c = { notify: () => notes++, stop_propagation: () => stops++ };
  const t = { dim: "#888" }, view = { rxWork: new Map([["k1", [{ addr: "a" }]], ["k2", [{ addr: "b" }]]]) };
  assert.equal(v.rxWorkFull(t, { key: "k1" }, view), null, "closed");
  v.workToggle({ key: "k1" }, c);
  assert.equal(v.workOpen, "k1");
  assert.equal(notes, 1); assert.equal(stops, 1);
  const el = v.rxWorkFull(t, { key: "k1" }, view);
  assert.ok(el);
  assert.deepEqual(el.calls.find((x) => x[0] === "id"), ["id", "rxwf-tl-k1"]);
  assert.deepEqual(el.calls.find((x) => x[0] === "child"), ["child", "Bash(npm test -- --watch=false)"]);
  assert.equal(v.rxWorkFull(t, { key: "k2" }, view), null, "another message stays closed");
  v.workToggle({ key: "k2" }, c);
  assert.equal(v.workOpen, "k2", "one open key");
  v.workToggle({ key: "k2" }, c);
  assert.equal(v.workOpen, null);
  v.workOpen = "k1";
  assert.equal(v.rxWorkFull(t, { key: "k1" }, { rxWork: new Map() }), null, "no session works on it any more");
  v.rxWorkText = () => ["", ""];
  assert.equal(v.rxWorkFull(t, { key: "k1" }, view), null, "no step line");
});

test("the deferred queue: a patch overwrites its subkeys over a seed and the stored value; lateFlush skips it once the store holds it", () => {
  const H = helpers(() => {});
  const q = new Map();
  H.lateSet(q, "ts", { a: 1 }, "seed");
  H.lateSet(q, "ts", { a: 5, b: 6 }, "patch");
  H.lateSet(q, "ts", { b: 7 }, "patch");
  assert.deepEqual(H.lateRead(q, "ts", { a: 0, c: 3 }), { a: 5, c: 3, b: 7 }, "a patch wins over the stored value and the seed");
  const store = { ts: { a: 0, c: 3 } }, writes = [];
  H.lateFlush(q, (k) => store[k], (k, v) => { writes.push([k, v]); store[k] = v; });
  assert.deepEqual(writes, [["ts", { a: 5, c: 3, b: 7 }]]);
  H.lateSet(q, "ts", { a: 5 }, "patch"); // already held
  H.lateFlush(q, (k) => store[k], (k, v) => { writes.push([k, v]); store[k] = v; });
  assert.equal(writes.length, 1, "nothing to write");
});

test("thread open: firstRows keeps the newest THREAD_FIRST_N, the root and waiting cards; markThread queues its write; the first draw shows no picture", () => {
  const a = SRC.indexOf("const THREAD_FIRST_N = ");
  const b = SRC.indexOf("\n", SRC.indexOf("const firstRows = ", a));
  const { THREAD_FIRST_N, firstRows } = new Function(`${SRC.slice(a, b)}\nreturn { THREAD_FIRST_N, firstRows };`)();
  assert.equal(THREAD_FIRST_N, 4);
  const rows = Array.from({ length: 10 }, (_, i) => ({ key: `k${i}`, waiting: i === 2 }));
  assert.deepEqual(firstRows(rows, 4, "k0").map((e) => e.key), ["k0", "k2", "k6", "k7", "k8", "k9"]);
  assert.deepEqual(firstRows(rows.slice(0, 3)).map((e) => e.key), ["k0", "k1", "k2"], "a short thread is drawn whole");
  assert.deepEqual(firstRows(rows, 4, "k0", "k3").map((e) => e.key), ["k0", "k2", "k3", "k6", "k7", "k8", "k9"], "a given card key is in the first draw (no caller passes one since #273)");
  assert.doesNotMatch(method("markThread"), /putShared\(|setShared\(/, "no shared write while a thread opens");
  assert.match(method("markThread"), /this\.lateWant\(THREAD_SEEN_KEY, \{[\s\S]*\}, "patch"\)/);
  assert.match(method("threadFirst"), /this\.dirtyWhy \|\|= "thread-rest"/);
  assert.match(SRC, /this\.noPics \? div\(\)/, "the picture is a placeholder on the first draw");
});

test("spGit: two spaces on one folder with different branches keep their own counts and redraw only when a row's text changes (#255 why=git)", async () => {
  const body = method("spGit").replace(/^  spGit\(\) \{/, "").replace(/\n  \}$/, ""); // #313: the draw part (which keys are due)
  const runBody = method("spGitRun").replace(/^  spGitRun\(cx\) \{/, "").replace(/\n  \}$/, ""); // #313: the start, after the draw
  const keyLine = SRC.slice(SRC.indexOf("const spGitKey = "), SRC.indexOf("\n", SRC.indexOf("const spGitKey = ")));
  const sl = require("node:fs").readFileSync(path.join(__dirname, "../mods/inbox/spacelist.js"), "utf8");
  assert.match(sl, /export const SP_GIT_MS = 30000;/);
  let reads = 0, ab = "2\t5\n";
  const exec = async () => { reads++; return { code: 0, stdout: ab }; };
  const gitTail = (o) => [o.branch, o.ahead ? `↑${o.ahead}` : "", o.behind ? `↓${o.behind}` : ""].filter(Boolean).join(" ");
  const parseAheadBehind = (s) => { const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(s); return m ? { ahead: +m[1], behind: +m[2] } : null; };
  const spaceRows = (list) => list;
  const [fn, run] = new Function("spaceRows", "exec", "gitTail", "parseAheadBehind", "AHEAD_BEHIND", "SP_GIT_MS", `${keyLine}\nreturn [function () {${body}\n}, function (cx) {${runBody}\n}];`)(spaceRows, exec, gitTail, parseAheadBehind, [], 30000);
  let notes = 0;
  const pend = [];
  const view = {
    spList: () => [{ folder: "/repo", branch: "main" }, { folder: "/repo", branch: "feature/x" }],
    softNotify: () => { notes++; },
    spGit: fn,
    spGitRun: run,
  };
  const cx = { spawn: (f) => { pend.push(f({})); } };
  view.spGit(); view.spGitRun(cx); await Promise.all(pend.splice(0));
  assert.equal(reads, 2); // one read per folder and branch
  assert.equal(notes, 2); // each row gained its counts
  for (let i = 0; i < 20; i++) { view.spGit(); view.spGitRun(cx); await Promise.all(pend.splice(0)); } // draw after draw within SP_GIT_MS
  assert.equal(reads, 2, "no re-read: the two rows no longer evict each other's entry");
  assert.equal(notes, 2, "no redraw loop");
  for (const e of view.spGitM.values()) e.at -= 31000; // the next poll: same counts
  view.spGit(); view.spGitRun(cx); await Promise.all(pend.splice(0));
  assert.equal(reads, 4);
  assert.equal(notes, 2, "same row text, no redraw");
  for (const e of view.spGitM.values()) e.at -= 31000;
  ab = "0\t6\n";
  view.spGit(); view.spGitRun(cx); await Promise.all(pend.splice(0));
  assert.equal(notes, 4, "a changed count redraws");
});

// #255: the gray step text beside the 작업 중 chip has its own tooltip (it is cut to the width), and hovering it writes how long the pointer rested.
test("작업 중 옆 회색 글씨에 전체 문구 툴팁과 호버 진단이 있다", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(src, /div\(\)\.id\(`rm-act-\$\{id\}`\)[^\n]*\.tooltip\(act\)\.on_hover\(this\.hoverDiag\("act"\)\)/);
  assert.match(src, /\.id\(`rxw-\$\{tlId\(e\.key\)\}`\)[^\n]*\.on_hover\(this\.hoverDiag\("work"\)\)/);
  const m = src.match(/  hoverDiag\(tag\) \{[\s\S]*?\n  \}\n/);
  assert.ok(m);
  let now = 0; const lines = [];
  const v = new Function("Date", `return { drawN: 0, diag(x) { this.out.push(x); }, out: null, ${m[0]} };`)({ now: () => now });
  v.out = lines;
  const h = v.hoverDiag("act");
  h(true); now = 100; h(false); assert.deepEqual(lines, [], "a pass-over is not logged");
  now = 1000; h(true); v.drawN = 3; now = 1800; h(false);
  assert.deepEqual(lines, ["hover act: 800ms, draws meanwhile=3"]);
});

test("#312: openToggled flips one card, keeps the newest max, and leaves the input alone", () => {
  const H = helpers(() => {});
  const cur = { a: 1, b: 1 };
  assert.deepEqual(H.openToggled(cur, "c", 5), { a: 1, b: 1, c: 1 });
  assert.deepEqual(H.openToggled(cur, "a", 5), { b: 1 });
  assert.deepEqual(cur, { a: 1, b: 1 });
  assert.deepEqual(H.openToggled(cur, "c", 2), { b: 1, c: 1 });
  assert.deepEqual(H.openToggled(undefined, "x", 2), { x: 1 });
});

test("#312: the 펼치기 click queues the open map for pinTick instead of writing the shared value at once", () => {
  assert.match(oneLine("isOpen"), /this\.lateGet\(OPEN_KEY\)/);
  const a = SRC.indexOf("\n  toggleOpen(");
  const body = SRC.slice(a, SRC.indexOf("\n  }\n", a));
  assert.match(body, /this\.lateWant\(OPEN_KEY, openToggled\(this\.lateGet\(OPEN_KEY\)/);
  assert.ok(!/putShared|setShared/.test(body));
});

test("#320: a set over an object key holds when every shared read is a new copy (the app copies values out of the host)", () => {
  const H = helpers(() => {});
  let stored = { "lead-a|1": 1 };
  const read = () => JSON.parse(JSON.stringify(stored)); // a new object on each read, as in the app
  const q = new Map();
  // the 펼치기 click: read, toggle, queue with the base read again
  H.lateSet(q, "inbox.expanded", H.openToggled(H.lateRead(q, "inbox.expanded", read()), "lead-b|2", 60), "set", read());
  assert.deepEqual(H.lateRead(q, "inbox.expanded", read()), { "lead-a|1": 1, "lead-b|2": 1 }); // the draw right after shows it open
  // a second click before pinTick writes it closes it again
  H.lateSet(q, "inbox.expanded", H.openToggled(H.lateRead(q, "inbox.expanded", read()), "lead-a|1", 60), "set", read());
  assert.deepEqual(H.lateRead(q, "inbox.expanded", read()), { "lead-b|2": 1 });
  const done = H.lateFlush(q, read, (k, v) => { stored = v; });
  assert.deepEqual(done, ["inbox.expanded"]);
  assert.deepEqual(stored, { "lead-b|2": 1 });
});

test("#320: lateSame compares objects by content, scalars by value, and a write made since still wins", () => {
  const H = helpers(() => {});
  assert.ok(H.lateSame({ a: 1 }, { a: 1 }));
  assert.ok(!H.lateSame({ a: 1 }, { a: 1, b: 1 }));
  assert.ok(H.lateSame(undefined, undefined) && H.lateSame("x", "x"));
  assert.ok(!H.lateSame(undefined, {}) && !H.lateSame("x", "y"));
  const q = new Map();
  H.lateSet(q, "k", { a: 1, b: 1 }, "set", { a: 1 });
  assert.deepEqual(H.lateRead(q, "k", { c: 1 }), { c: 1 }); // another window wrote since: its value is kept
  assert.deepEqual(H.lateFlush(q, () => ({ c: 1 }), () => assert.fail("no write")), []);
});
