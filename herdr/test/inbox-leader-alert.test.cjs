// #324: leaderAlert flags a leader gone without a 완료 report (red 꺼짐) and a long turn (N분째 작업 중); the phone's chat.js copy behaves the same.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const I = require("../mods/inbox/inbox.cjs");

const now = 10 * 24 * 3600 * 1000, min = 60000;
const cases = (A) => {
  // no terminal: only unfinished work in the last day is worth a red dot
  assert.deepEqual(A({ status: "", last: "start", lastAt: now - 5 * min, now }), { key: "gone", text: "꺼짐 · 완료 보고 없음" });
  assert.equal(A({ status: "", last: "verify", lastAt: now - 3 * min, now })?.key, "gone");
  assert.equal(A({ status: "", last: "done", lastAt: now - min, now }), null);
  assert.equal(A({ status: "", last: "stop", lastAt: now - min, now }), null);
  assert.equal(A({ status: "", last: "", now }), null); // never reported
  assert.equal(A({ status: "", last: "start", lastAt: now - 25 * 3600 * 1000, now }), null); // too old
  // a live terminal: only a long working turn
  assert.equal(A({ status: "working", prompt: now - 29 * min, now }), null);
  assert.deepEqual(A({ status: "Working", prompt: now - 45 * min, now }), { key: "long", text: "45분째 작업 중" });
  assert.equal(A({ status: "working", prompt: now - 150 * min, now })?.text, "2시간째 작업 중");
  assert.equal(A({ status: "idle", prompt: now - 90 * min, last: "start", lastAt: now, now }), null);
  assert.equal(A({ status: "working", prompt: 0, now }), null); // turn start unknown
  assert.equal(A(), null);
};

test("#324 leaderAlert (desk)", () => { cases(I.leaderAlert); assert.equal(I.LONG_TURN_MS, 30 * min); });
test("#324 leaderAlert (phone chat.js)", async () => {
  const c = await import(pathToFileURL(path.join(__dirname, "../../remote/pwa/chat.js")).href);
  cases(c.leaderAlert);
  assert.equal(c.LONG_TURN_MS, I.LONG_TURN_MS);
});
