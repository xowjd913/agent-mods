"use strict";
// 터미널 쓰기 (#289): the phone's {t:"twrite"} -> phoneTwrite -> {t:"twriteack"}. A fake `hc` like remote.test.cjs: the hub "main" is t3, the
// leader lead-a reported t12; every call is kept.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const bridge = require("../bridge/bridge.cjs");

const fakeHc = (o = {}) => {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "ls" && args.includes("--label")) return { code: 0, stdout: JSON.stringify({ terminals: args.some((a) => a.endsWith("=main")) ? [{ address: "t3" }] : [] }), stderr: "" };
    if (args[0] === "ls") { const s = o.status ?? {}; return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t3", status: s.t3 ?? "idle" }, { address: "t12", name: "lead-a", status: s.t12 ?? "idle" }, { address: "t40", name: "lead-b", status: "idle" }] }), stderr: "" }; }
    if (args[0] === "read") return { code: o.readCode ?? 0, stdout: o.screen ?? "after\x1b[0m\n", stderr: "" };
    if (args[0] === "send" || args[0] === "keys") return o.writeFail ? { code: 6, stdout: JSON.stringify({ error: { kind: "not_found", message: "secret text here" } }), stderr: "" } : { code: 0, stdout: "{}", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  return { run, calls, writes: () => calls.filter((a) => a[0] === "send" || a[0] === "keys") };
};
const leadState = () => {
  const st = new bridge.State();
  st.add({ agent: "lead-a", file: "agent", rec: { kind: "start", terminal: "t12" } });
  st.add({ agent: "lead-b", file: "agent", rec: { kind: "start", terminal: "t99" } }); // its reported terminal is gone; found by its hc name
  return st;
};
const names = bridge.loadNames("/nonexistent");
let clock = 1_000_000;
const tw = (target, hc, opts = {}) => bridge.phoneTwrite(target, leadState(), names, hc.run, { now: (clock += 1000), rates: new Map(), wait: 0, ...opts });

test("twrite: exactly one of text or key", async () => {
  for (const t of [{ hub: "main" }, { hub: "main", text: "a", key: "enter", submit: true }, { hub: "main", text: null, key: null }]) {
    const hc = fakeHc(), r = await tw(t, hc);
    assert.equal(r.ok, false);
    assert.equal(hc.calls.length, 0, "nothing runs for a bad message");
  }
  assert.equal((await tw({ hub: "main", text: null, key: "esc" }, fakeHc())).ok, true); // null counts as not set
});

test("twrite: the key allowlist maps the phone's names to hc's", async () => {
  assert.deepEqual([...bridge.TWRITE_KEYS.keys()], ["enter", "esc", "tab", "backspace", "up", "down", "left", "right", "ctrl-c", "ctrl-d", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  for (const [k, hk] of [["enter", "enter"], ["ctrl-c", "ctrl+c"], ["ctrl-d", "ctrl+d"], ["9", "9"], ["backspace", "backspace"]]) {
    const hc = fakeHc(), r = await tw({ hub: "main", key: k }, hc);
    assert.equal(r.ok, true, k);
    assert.deepEqual(hc.writes(), [["keys", "--", "t3", hk]]);
    assert.equal(r.what, `key ${k}`);
  }
  for (const k of ["0", "ctrl+c", "ctrl-z", "a", "f5", "alt+x", "Enter", "-h", "--force", "enter esc", "__proto__", "constructor", "", 1, ["enter"], { k: "enter" }]) {
    const hc = fakeHc(), r = await tw({ hub: "main", key: k }, hc);
    assert.equal(r.ok, false, String(k));
    assert.equal(r.msg, "알 수 없는 키");
    assert.equal(hc.calls.length, 0);
  }
});

test("twrite: text must be a string of 1-2000 characters without control characters other than \\n, and with submit", async () => {
  const ok = async (text) => { const hc = fakeHc(), r = await tw({ hub: "main", text, submit: true }, hc); return { r, hc }; };
  let { r, hc } = await ok("y");
  assert.equal(r.ok, true);
  assert.deepEqual(hc.writes(), [["send", "--json", "--force", "--", "t3", "y"]]);
  assert.equal((await ok("가".repeat(2000))).r.ok, true);
  assert.equal((await ok("😀".repeat(2000))).r.ok, true, "counted in characters, not UTF-16 units");
  ({ r, hc } = await ok("가".repeat(2001)));
  assert.equal(r.ok, false); assert.match(r.msg, /2000자/); assert.equal(hc.calls.length, 0);
  assert.equal((await ok("line 1\nline 2\n")).r.ok, true);
  for (const bad of ["a\rb", "a\tb", "\x1b[2J", "a\x00", "a\x7f", "a\u009b31m", "\x03"]) {
    ({ r, hc } = await ok(bad));
    assert.equal(r.ok, false, JSON.stringify(bad)); assert.match(r.msg, /제어 문자/); assert.equal(hc.calls.length, 0);
  }
  for (const bad of ["", 5, ["a"], { a: 1 }]) assert.equal((await ok(bad)).r.ok, false);
  // hc cannot type without Enter: text without submit: true is refused, and says so
  for (const submit of [undefined, false]) {
    const h = fakeHc(), x = await tw({ hub: "main", text: "y", submit }, h);
    assert.equal(x.ok, false); assert.equal(x.nosubmit, true); assert.equal(h.calls.length, 0);
  }
  assert.equal((await tw({ hub: "main", text: "y", submit: "true" }, fakeHc())).ok, false);
});

test("twrite: phone text that looks like an hc flag is typed after --", async () => {
  for (const text of ["--force", "-h", "--json --if idle", "--", "-- t9 x"]) {
    const hc = fakeHc(), r = await tw({ agent: "lead-a", text, submit: true }, hc);
    assert.equal(r.ok, true);
    const w = hc.writes()[0];
    assert.deepEqual(w, ["send", "--json", "--force", "--", "t12", text]);
    assert.equal(w.indexOf("--"), 3, "every option comes before --");
    assert.equal(w.lastIndexOf(text), 5, "the text is the last argument, after the address");
  }
  const src = fs.readFileSync(path.join(__dirname, "..", "bridge", "bridge.cjs"), "utf8");
  const fn = src.slice(src.indexOf("async function phoneTwrite"), src.indexOf("const twriteAck"));
  assert.ok(!/exec\(|spawn\(|shell/.test(fn.replace(/\/\/.*$/gm, "")), "no shell");
});

test("twrite: the terminal is the one 터미널 보기 reads, never an address from the phone; blocked terminals are written to", async () => {
  let hc = fakeHc();
  assert.equal((await tw({ hub: "main", key: "1" }, hc)).ok, true);
  assert.equal(hc.writes()[0][2], "t3");
  hc = fakeHc({ status: { t12: "blocked" } });
  const r = await tw({ agent: "lead-a", key: "1" }, hc);
  assert.equal(r.ok, true, "a blocked terminal is answered, not refused");
  assert.equal(hc.writes()[0][2], "t12");
  hc = fakeHc();
  assert.equal((await tw({ agent: "lead-b", key: "esc" }, hc)).ok, true);
  assert.equal(hc.writes()[0][2], "t40", "a leader whose reported terminal is gone is found by its hc name, like findTerm");
  for (const [t, msg] of [[{ hub: "../x", key: "esc" }, "알 수 없는 채널"], [{ hub: "other", key: "esc" }, /열려 있지 않습니다/], [{ agent: "t3", key: "esc" }, /열려 있지 않습니다/], [{ agent: "lead-none", key: "esc" }, /열려 있지 않습니다/], [{ agent: "a b", key: "esc" }, "알 수 없는 에이전트"], [{ key: "esc" }, "알 수 없는 에이전트"]]) {
    hc = fakeHc();
    const x = await tw(t, hc);
    assert.equal(x.ok, false, JSON.stringify(t));
    if (msg instanceof RegExp) assert.match(x.msg, msg); else assert.equal(x.msg, msg);
    assert.equal(hc.writes().length, 0);
  }
  // an address field from the phone is ignored
  hc = fakeHc();
  assert.equal((await tw({ hub: "main", key: "esc", addr: "t12", terminal: "t12", address: "t12" }, hc)).ok, true);
  assert.equal(hc.writes()[0][2], "t3");
});

test("twrite: about 10 writes a second per terminal", async () => {
  const rates = new Map(), hc = fakeHc(), at = 5_000_000;
  const go = (now, target = { hub: "main", key: "up" }) => bridge.phoneTwrite(target, leadState(), names, hc.run, { now, rates, wait: 0 });
  for (let i = 0; i < 10; i++) assert.equal((await go(at + i * 10)).ok, true, `write ${i}`);
  const r = await go(at + 100);
  assert.equal(r.ok, false); assert.match(r.msg, /너무 빨리/);
  assert.equal((await go(at + 100, { agent: "lead-a", key: "up" })).ok, true, "another terminal has its own limit");
  assert.equal((await go(at + 1001)).ok, true, "the oldest write left the 1 s window");
  assert.equal(hc.writes().filter((a) => a[2] === "t3").length, 11);
  const many = new Map();
  for (let i = 0; i < 60; i++) many.set(`t${1000 + i}`, [at]);
  await bridge.phoneTwrite({ hub: "main", key: "up" }, leadState(), names, hc.run, { now: at, rates: many, wait: 0 });
  assert.ok(many.size <= 60 && many.has("t3") && !many.has("t1000"), "the map stays bounded, the newest terminal kept");
});

test("twrite: the answer carries a fresh screen read; failures say why without echoing hc's text", async () => {
  let hc = fakeHc({ screen: "one\x1b[31m\ntwo\n" });
  let r = await tw({ hub: "main", text: "hello", submit: true }, hc);
  assert.deepEqual(r, { ok: true, msg: "코디네이터에 글을 보냈습니다.", lines: ["one", "two"], what: "text 5 chars + enter" });
  assert.deepEqual(hc.calls.at(-1), ["read", "t3", "--lines", "40"]);
  assert.ok(hc.calls.indexOf(hc.writes()[0]) < hc.calls.length - 1, "the read comes after the write");
  assert.deepEqual(bridge.twriteAck("r1", r), { t: "twriteack", id: "r1", ok: true, msg: "코디네이터에 글을 보냈습니다.", lines: ["one", "two"] });
  assert.ok(!JSON.stringify(bridge.twriteAck("r1", r)).includes("hello") && !r.what.includes("hello"), "the text is not in the answer or the log line");
  r = await tw({ agent: "lead-a", key: "esc" }, fakeHc({ readCode: 1 }));
  assert.equal(r.ok, true); assert.equal(r.lines, undefined); assert.match(r.msg, /화면은 읽지 못했습니다/);
  hc = fakeHc({ writeFail: true });
  r = await tw({ hub: "main", text: "hello", submit: true }, hc);
  assert.equal(r.ok, false); assert.equal(r.msg, "코디네이터에 글을 보내지 못했습니다 (not_found)");
  assert.ok(!hc.calls.some((a) => a[0] === "read"), "no read after a failed write");
  assert.deepEqual(bridge.twriteAck("r2", r), { t: "twriteack", id: "r2", ok: false, msg: "코디네이터에 글을 보내지 못했습니다 (not_found)" });
  r = await tw({ hub: "main", key: "ctrl-c" }, fakeHc({ writeFail: true }));
  assert.equal(r.msg, "코디네이터에 ctrl-c를 누르지 못했습니다 (not_found)");
  assert.deepEqual(bridge.twriteAck("r3", await tw({ hub: "main", text: "x" }, fakeHc())), { t: "twriteack", id: "r3", ok: false, msg: "Enter 없이 글만 넣기는 아직 안 됩니다. Enter와 함께 보내세요", nosubmit: true });
  // the default wait before the read really waits
  const t0 = Date.now();
  await bridge.phoneTwrite({ hub: "main", key: "esc" }, leadState(), names, fakeHc().run, { rates: new Map(), wait: 50 });
  assert.ok(Date.now() - t0 >= 45);
});

test("twrite: wired into the phone dispatcher next to screen, logged without the text", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "bridge", "bridge.cjs"), "utf8");
  assert.match(src, /\["stop", "screen", "twrite", "prompt", "pkey", "enter", "older", "img"\]\.includes\(m\?\.t\)/);
  const at = src.indexOf('else if (m.t === "twrite")'), branch = src.slice(at, src.indexOf('else if (m.t === "prompt")', at));
  assert.ok(at > 0);
  assert.match(branch, /phoneTwrite\(\{ \.\.\.who, text: m\.text, key: m\.key, submit: m\.submit \}, state, names\)/);
  assert.match(branch, /send\(twriteAck\(id, r\), false\)/);
  const logLine = branch.slice(branch.indexOf("log("), branch.indexOf("send("));
  assert.ok(logLine.includes("r.what") && !logLine.includes("m.text") && !logLine.includes("text"), "the log names the length or key, never the text");
});
