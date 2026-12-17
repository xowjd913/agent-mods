// #428: the phone's activity feed shows one row per session (like a messenger's chat list), and a session name keeps its leading "#".
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const chat_ = () => import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
const item = (name, at, o = {}) => ({ at, kind: "done", r: { at }, name, chan: "c1", ...o });

test("activityRows: a session's reports are one row, newest first, with the last report, the count and the unread count", async () => {
  const c = await chat_();
  const rows = c.activityRows([
    item("a", 10, { kind: "start", unread: true }), item("a", 30, { kind: "done", unread: true }), item("a", 20, { kind: "other" }),
    item("b", 25, { kind: "done" }),
  ]);
  assert.deepEqual(rows.map((r) => r.name), ["a", "b"]);
  assert.equal(rows[0].last.at, 30);
  assert.equal(rows[0].last.kind, "done");
  assert.equal(rows[0].count, 3);
  assert.equal(rows[0].unread, 2);
  assert.equal(rows[1].unread, 0);
});

test("activityRows: the 코디네이터's lines group per channel and never into a leader's row", async () => {
  const c = await chat_();
  const say = (id, at) => ({ at, kind: "say", r: { at }, c: { id, name: id }, po: true });
  const rows = c.activityRows([say("x", 5), item("x", 9), say("x", 7), say("y", 6)]);
  assert.deepEqual(rows.map((r) => r.key), ["ag:x", "ch:x", "ch:y"]);
  assert.equal(rows.find((r) => r.key === "ch:x").count, 2);
});

test("activityRows: filters follow the grouped rows (a row waits if any item waits; its last state still shows)", async () => {
  const c = await chat_();
  const items = [
    item("a", 10, { kind: "decision", open: true }), item("a", 20, { kind: "start" }),
    item("b", 15, { kind: "other", unread: true }),
    item("c", 5, { kind: "done" }),
    { at: 12, kind: "say", r: { at: 12 }, c: { id: "z", name: "z" }, po: true },
  ];
  const pick = (f) => c.activityRows(items, f).map((r) => r.key);
  assert.deepEqual(pick("all"), ["ag:a", "ag:b", "ch:z", "ag:c"]);
  assert.deepEqual(pick("wait"), ["ag:a"]);
  assert.equal(c.activityRows(items, "wait")[0].last.kind, "start");
  assert.deepEqual(pick("report"), ["ag:a", "ag:c"]);
  assert.deepEqual(pick("po"), ["ch:z"]);
  assert.deepEqual(pick("unread"), ["ag:b"]);
  assert.deepEqual(c.activityRows([], "all"), []);
});

test("session names: drop a spinner glyph but keeps the leading # of a session name", () => {
  const files = [["../../herdr/mods/inbox/main.js", "sessionName"], ["../../herdr/mods/inbox/inbox.cjs", "sessionName"], ["../bridge/bridge.cjs", "cleanSession"]];
  for (const [rel, fn] of files) {
    const file = path.basename(rel);
    const src = fs.readFileSync(path.join(__dirname, rel), "utf8");
    const a = src.indexOf(`const ${fn} = `);
    const sessionName = new Function("NAMES", `${src.slice(a, src.indexOf("\n", a))}\nreturn ${fn};`)({});
    assert.equal(sessionName("✳ #420 #421 안 읽음 정리"), "#420 #421 안 읽음 정리", file);
    assert.equal(sessionName("⠋ 작업"), "작업", file);
    assert.equal(sessionName("#420 폰 채널"), "#420 폰 채널", file);
  }
});
