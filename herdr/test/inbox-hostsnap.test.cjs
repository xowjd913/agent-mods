// #250: render reads timer copies of terminals() / spaces() (both Live in herdr.d.ts), so a terminal change (a title spinner) does not make the host
// redraw the whole desk and cut the draw that is running ("This view could not be re-rendered ... interrupted"). #251: the work chip names who works.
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
const line = (start) => {
  const a = SRC.indexOf(start);
  assert.ok(a >= 0, start);
  return SRC.slice(a, SRC.indexOf("\n", a));
};

test("hostSnap: render sets the copies before full() and clears them in finally (a cut or a throw leaves nothing on)", () => {
  const r = method("render");
  assert.match(r, /hostSnap\.on = true; hostSnap\.terms = this\.hTerms \?\? null; hostSnap\.spaces = this\.hSpaces \?\? null;[^\n]*\n\s+try \{ out = this\.full\(cx\); \}/);
  assert.match(r, /finally \{ hostSnap\.on = false; hostSnap\.terms = null; hostSnap\.spaces = null; \}/);
});

test("hostSnap: termsNow/spacesNow read the copy only during a draw, the host otherwise", () => {
  const api = new Function("terminals", "spaces", `${line("const hostSnap = ")}\n${line("const termsNow = ")}\n${line("const spacesNow = ")}\nreturn { hostSnap, termsNow, spacesNow };`)(() => ["host"], () => ["hostSp"]);
  assert.deepEqual(api.termsNow(), ["host"]);
  Object.assign(api.hostSnap, { on: true, terms: ["copy"], spaces: ["copySp"] });
  assert.deepEqual(api.termsNow(), ["copy"]);
  assert.deepEqual(api.spacesNow(), ["copySp"]);
  Object.assign(api.hostSnap, { terms: null }); // no copy yet (first frame): the host
  assert.deepEqual(api.termsNow(), ["host"]);
});

test("hostSnap: the helpers render reaches read termsNow()/spacesNow(), never the Live lists", () => {
  for (const name of ["liveTerms", "liveSpaces"]) {
    const m = method(name);
    assert.ok(!/\bterminals\(\)|\bspaces\(\)/.test(m), name);
  }
  assert.match(SRC.slice(SRC.indexOf("const soloWords = "), SRC.indexOf("const soloWords = ") + 400), /soloMode\(termsNow\(\)\)/);
});

test("hostPoll: keeps the copies, asks a redraw only when what a draw shows changed (not for a spinner glyph or a selection)", () => {
  const sessionName = new Function("NAMES", `${line("const sessionName = ")}\nreturn sessionName;`)({});
  let terms = [{ address: "t1", title: "⠋ 작업", selection: null }], sp = [{ id: "s1" }], visible = true;
  const termsSig = new Function("sessionName", `${line("const termsSig = ")}\nreturn termsSig;`)(sessionName);
  const proto = new Function("terminals", "spaces", "window", "termsSig", `return { ${method("hostPoll")} };`)(() => terms, () => sp, () => ({ visible }), termsSig);
  let asks = 0;
  const v = Object.assign(Object.create(proto), { softNotify: () => asks++ });
  v.hostPoll(null); // init: copies, no redraw
  assert.deepEqual(v.hTerms, terms);
  assert.equal(asks, 0);
  v.hostPoll({});
  assert.equal(asks, 0); // nothing changed
  terms = [{ address: "t1", title: "⠙ 작업", selection: { start: 1 } }];
  v.hostPoll({});
  assert.equal(asks, 0); // spinner glyph and selection only
  assert.deepEqual(v.hTerms, terms); // but the copy is the new list
  terms = [{ address: "t1", title: "⠙ 작업", selection: null, status: "idle" }];
  v.hostPoll({});
  assert.equal(asks, 1);
  sp = [{ id: "s1" }, { id: "s2" }];
  v.hostPoll({});
  assert.equal(asks, 2);
  visible = false;
  sp = [];
  v.hostPoll({});
  assert.equal(asks, 2); // a hidden window does not poll
});

test("workChipText: names who works (two at most), plain chip when none is known", () => {
  const f = new Function(`${SRC.slice(SRC.indexOf("function workChipText("), SRC.indexOf("\n}\n", SRC.indexOf("function workChipText(")) + 2)}\nreturn workChipText;`)();
  assert.equal(f(["채팅 사이드바"]), "⚙️ 채팅 사이드바 작업 중");
  assert.equal(f(["가", "나", "가"]), "⚙️ 가, 나 작업 중");
  assert.equal(f(["가", "나", "다", "라"]), "⚙️ 가, 나 외 2명 작업 중");
  assert.equal(f(["", null]), "⚙️ 작업 중");
  assert.equal(f(undefined), "⚙️ 작업 중");
});

test("workWho: a leader by its leaderName (the @ menu name), the PO through soloWords", () => {
  const f = new Function("soloWords", "leaderName", `${line("const workWho = ")}\nreturn workWho;`)((s) => `[${s}]`, (l, term, memo) => memo[l] ?? l);
  assert.equal(f("l:lead-chat-sidebar", null, { "lead-chat-sidebar": "채팅 사이드바" }), "채팅 사이드바");
  assert.equal(f("po", null, {}), "[중재자]");
  assert.equal(f("x", null, {}), "");
  const piece = method("rxWorkPiece");
  assert.match(piece, /workChipText\(v\.rxWork\.get\(e\.key\)\.map\(\(w\) => w\.who\)\)/);
  assert.match(method("reactView"), /who: workWho\(actor, term, memo\)/);
});
