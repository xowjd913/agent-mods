// #324: quickRows orders the Cmd+K quick switcher's rows: empty query = waiting, unread, then recent threads, then channels; a query ranks name starts first.
const test = require("node:test");
const assert = require("node:assert/strict");
const { quickRows } = require("../mods/inbox/inbox.cjs");

const chans = [{ id: "c1", name: "결제 개선" }, { id: "c2", name: "mobile" }];
const rows = [
  { key: "c1|lead-a", channel: "c1", lead: "lead-a", unread: 0, ms: 300 },
  { key: "c2|lead-mobile-app", channel: "c2", lead: "lead-mobile-app", unread: 2, ms: 100 },
  { key: "c1|lead-b", channel: "c1", lead: "lead-b", unread: 0, ms: 200, waiting: "decision" },
  { key: "c2|lead-a", channel: "c2", lead: "lead-a", unread: 0, ms: 50 },
];
const name = (l) => l.replace(/^lead-/, "");

test("#324 quickRows: empty query puts waiting, unread, recent first, one row per leader, channels after", () => {
  const out = quickRows(rows, chans, "", name);
  assert.deepEqual(out.map((x) => x.key), ["t|c1|lead-b", "t|c2|lead-mobile-app", "t|c1|lead-a", "c|c1", "c|c2"]);
  assert.equal(out[0].label, "b");
  assert.equal(out[0].sub, "결제 개선");
  assert.equal(out[3].sub, "채널");
});

test("#324 quickRows: a query ranks a name start over a word start over a substring, strips @ / #, and caps the list", () => {
  assert.deepEqual(quickRows(rows, chans, "mob", name).map((x) => x.key), ["t|c2|lead-mobile-app", "t|c2|lead-a", "c|c2"]); // lead-a matches through its channel's name
  assert.deepEqual(quickRows(rows, chans, "#결제", name).map((x) => x.key), ["t|c1|lead-a", "t|c1|lead-b", "c|c1"]);
  assert.deepEqual(quickRows(rows, chans, "@APP", name).map((x) => x.key), ["t|c2|lead-mobile-app"]);
  assert.deepEqual(quickRows(rows, chans, "zzz", name), []);
  assert.equal(quickRows(rows, chans, "", name, 2).length, 2);
  assert.deepEqual(quickRows(), []);
});
