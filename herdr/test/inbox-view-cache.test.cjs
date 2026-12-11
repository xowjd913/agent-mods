"use strict";
// #313: the draw starts no git process (spGit only notes what is due; spGitRun starts it after the draw), the shell span has finer checkpoints, and
// the handlers that only read the picked room reuse the last view() while nothing it reads changed (viewFresh).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SRC = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const method = (name) => {
  const a = SRC.indexOf(`\n  ${name}(`);
  assert.ok(a > 0, name);
  return SRC.slice(a + 1, SRC.indexOf("\n  }\n", a) + 4);
};
const inner = (name, params) => method(name).replace(new RegExp(`^  ${name}\\(${params}\\) \\{`), "").replace(/\n  \}$/, "");
const lineOf = (start) => SRC.slice(SRC.indexOf(start), SRC.indexOf("\n", SRC.indexOf(start)));

// ---- A: no process start during the draw
function gitView(list) {
  const keyLine = lineOf("const spGitKey = ");
  let execs = 0, ab = "1\t2\n";
  const exec = async () => { execs++; return { code: 0, stdout: ab }; };
  const gitTail = (o) => [o.branch, o.ahead ? `↑${o.ahead}` : "", o.behind ? `↓${o.behind}` : ""].filter(Boolean).join(" ");
  const parseAheadBehind = (s) => { const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(s); return m ? { ahead: +m[1], behind: +m[2] } : null; };
  const [spGit, spGitRun, spGitSoon] = new Function("spaceRows", "exec", "gitTail", "parseAheadBehind", "AHEAD_BEHIND", "SP_GIT_MS",
    `${keyLine}\nreturn [function () {${inner("spGit", "")}\n}, function (cx) {${inner("spGitRun", "cx")}\n}, function (cx) {${inner("spGitSoon", "cx")}\n}];`)((l) => l, exec, gitTail, parseAheadBehind, [], 30000);
  const pend = [];
  const view = { spList: () => view.list, list, spGit, spGitRun, spGitSoon, rOpen: 0, notes: 0, softNotify() { view.notes++; } };
  const timers = [];
  const cx = { spawn: (f) => { pend.push(f({})); }, timer: { after: (ms, f) => timers.push(f) } };
  return { view, cx, timers, pend, execs: () => execs };
}
const rowsN = (n) => Array.from({ length: n }, (_, i) => ({ folder: `/r${i}`, branch: "main" }));

test("spGit: the draw starts no process; the reads start after it (spGitRun), once per key", async () => {
  const H = gitView(rowsN(2));
  H.view.spGit();
  assert.equal(H.execs(), 0, "no exec in the draw");
  assert.equal(H.pend.length, 0, "nothing spawned in the draw");
  assert.deepEqual(H.view.spGitDue, ["/r0\nmain", "/r1\nmain"]);
  assert.equal(H.view.spGitM.size, 0, "no entry marked busy by the draw");
  H.view.spGitRun(H.cx);
  assert.equal(H.view.spGitDue, null);
  await Promise.all(H.pend.splice(0));
  assert.equal(H.execs(), 2);
  assert.equal(H.view.notes, 2);
  H.view.spGit(); // a later draw within SP_GIT_MS: nothing due
  assert.deepEqual(H.view.spGitDue, []);
  H.view.spGitRun(H.cx);
  assert.equal(H.execs(), 2);
});

test("spGitSoon: render's end asks for one timer; a draw open when it fires leaves the keys for the next draw", () => {
  const H = gitView(rowsN(1));
  H.view.spGitSoon(H.cx);
  assert.equal(H.timers.length, 0, "nothing due: no timer");
  H.view.spGit();
  H.view.spGitSoon(H.cx); H.view.spGitSoon(H.cx);
  assert.equal(H.timers.length, 1, "one timer however often it is asked");
  H.view.rOpen = 5; // a draw is open when the timer fires
  H.timers.shift()(H.cx);
  assert.equal(H.pend.length, 0);
  assert.equal(H.view.spGitDue.length, 1, "kept for the next draw's end");
  H.view.rOpen = 0;
  H.view.spGitSoon(H.cx);
  H.timers.shift()(H.cx);
  assert.equal(H.pend.length, 1, "the read starts from the timer, outside a draw");
  assert.equal(H.view.spGitDue, null);
});

test("spGit limits: at most 4 busy, stuck after 20 s, pruned when a space is gone, SP_GIT_MS per key", async () => {
  const H = gitView(rowsN(6));
  H.view.spGit();
  assert.equal(H.view.spGitDue.length, 4, "at most 4 reads at a time");
  H.view.spGitRun(H.cx);
  assert.equal(H.view.spGitM.size, 4);
  H.view.spGit(); // 4 busy: nothing due
  assert.deepEqual(H.view.spGitDue, []);
  for (const e of H.view.spGitM.values()) e.at -= 21000; // never came back: stuck, no longer counted
  H.view.spGit();
  assert.ok(H.view.spGitDue.length > 0 && H.view.spGitDue.length <= 4);
  H.pend.length = 0;
  const done = gitView(rowsN(2));
  done.view.spGit(); done.view.spGitRun(done.cx); await Promise.all(done.pend.splice(0));
  done.view.list = [done.view.list[0]]; // a space went away: its key is pruned
  done.view.spGit();
  assert.deepEqual([...done.view.spGitM.keys()], ["/r0\nmain"]);
  for (const e of done.view.spGitM.values()) e.at -= 31000;
  done.view.spGit();
  assert.deepEqual(done.view.spGitDue, ["/r0\nmain"], "due again after SP_GIT_MS");
});

test("the draw never calls spGitRun / exec itself: render's end and pinTick do", () => {
  assert.doesNotMatch(method("spGit"), /exec\(|spawn\(|spGitRun/);
  assert.match(method("mainShell"), /this\.spGit\(\);/);
  assert.match(method("render"), /this\.mdWarm\(cx\);\n    this\.spGitSoon\(cx\);/);
  assert.match(method("pinTick"), /this\.spGitDue\?\.length && !this\.rOpen\) this\.spGitRun\(cx\)/);
});

// ---- B: checkpoints
test("channelBody: checkpoints inside the shell span, fixed names, well under the 40 entries", () => {
  const body = method("channelBody");
  for (const n of ["b-sel", "b-rpanel", "b-thread", "b-panel"]) assert.match(body, new RegExp(`this\\.step\\("${n}"\\)`));
  const names = new Set([...SRC.matchAll(/this\.step\("([^"]+)"\)/g)].map((m) => m[1]));
  assert.ok(names.size < 40);
});

// ---- C: viewFresh
function cacheView() {
  const src = `let SHARED_EPOCH = 0; const VIEW_REUSE_MS = ${/const VIEW_REUSE_MS = (\d+);/.exec(SRC)[1]};
    return { bump() { SHARED_EPOCH++; }, viewFresh: function () {${inner("viewFresh", "")}\n}, viewNote: function (v) {${inner("viewNote", "v")}\n} };`;
  let now = 1000;
  const D = { now: () => now };
  const F = new Function("Date", src)(D);
  const hT = [{ name: "a" }], data = { leaders: [] };
  const view = { views: 0, hTerms: hT, data, nav: { section: "channel", channel: "c1", thread: null }, viewFresh: F.viewFresh, viewNote: F.viewNote,
    view() { this.views++; return { pick: `room${this.views}` }; } };
  return { view, F, tick: (ms) => { now += ms; }, hT, data };
}
test("viewFresh: reuses the draw's view while nothing it reads changed, else calls view() again", () => {
  const C = cacheView();
  const v0 = C.view.view(); C.view.viewNote(v0); // what render does
  assert.equal(C.view.viewFresh(), v0);
  assert.equal(C.view.viewFresh(), v0);
  assert.equal(C.view.views, 1, "no view() call for the two reads");
  C.view.data = { leaders: [] }; // a load: new data object
  const v1 = C.view.viewFresh();
  assert.notEqual(v1, v0); assert.equal(C.view.views, 2);
  assert.equal(C.view.viewFresh(), v1, "the fresh one is kept");
  C.view.nav = { ...C.view.nav, thread: "lead-a" }; // nav changed
  assert.equal(C.view.viewFresh().pick, "room3");
  C.view.nav = { ...C.view.nav, threadRoom: "r" };
  assert.equal(C.view.viewFresh().pick, "room4");
  C.view.nav = { ...C.view.nav, section: "inbox" };
  assert.equal(C.view.viewFresh().pick, "room5");
  C.view.hTerms = [{ name: "b" }]; // the host terminal copy changed
  assert.equal(C.view.viewFresh().pick, "room6");
  C.F.bump(); // a shared write of this mod (a click picked a room, a queued write)
  assert.equal(C.view.viewFresh().pick, "room7");
  assert.equal(C.view.viewFresh().pick, "room7");
  C.tick(2000); // too old
  assert.equal(C.view.viewFresh().pick, "room8");
  C.view.hTerms = null; // no host copy yet: never reused (view() reads the live list then)
  C.view.viewFresh();
  assert.equal(C.view.viewFresh().pick, "room10");
});

test("the three handlers read the picked room through viewFresh; the draw still calls view()", () => {
  assert.match(method("syncMenu"), /this\.viewFresh\(\)\.pick/);
  assert.match(method("tplItems"), /this\.viewFresh\(\)\.pick === PO_OTHER/);
  assert.match(method("tpTick"), /const v = this\.viewFresh\(\)/);
  assert.match(method("full"), /const v = this\.view\(\);\n    this\.viewNote\(v\);/);
  assert.match(SRC, /  lateWant\(key, v, mode = "set"\) \{ SHARED_EPOCH\+\+;/);
  assert.match(SRC, /function putShared\(key, value\) \{\n  SHARED_EPOCH\+\+;/);
});
