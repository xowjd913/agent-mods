// #255: the host stops a draw that runs past about 50 ms ("This view could not be re-rendered ... interrupted"). A draw keeps the answers of
// poList / soloMode / leaderOwner's lookups per terminal list (DRAW, on only between drawStart and drawEnd), aliveLeaders uses sets, and
// reports() keeps its list while the leaders and their rooms are the same. These tests check the answers do not change.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const SRC = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");

// The scan aliveLeaders used before #255.
const oldAlive = (choices, terms, sums) => (choices ?? []).filter((c) => (terms ?? []).some((t) => t.name === c.id || (t.address && (sums ?? []).some((s) => s.leader === c.id && s.terminal === t.address))));

test("aliveLeaders: the sets give the same leaders as the old scan", () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const pick = (xs) => xs[rnd(xs.length)];
  const names = ["lead-a", "lead-b", "lead-c", "lead-d", undefined];
  const addrs = ["w1:p1", "w1:p2", "w2:p1", "", undefined];
  for (let k = 0; k < 400; k++) {
    const choices = Array.from({ length: rnd(5) }, () => ({ id: pick(names) }));
    const terms = Array.from({ length: rnd(5) }, () => ({ name: pick(names), address: pick(addrs) }));
    const sums = Array.from({ length: rnd(5) }, () => ({ leader: pick(names), terminal: pick(addrs) }));
    assert.deepEqual(I.aliveLeaders(choices, terms, sums), oldAlive(choices, terms, sums), JSON.stringify({ choices, terms, sums }));
  }
  assert.deepEqual(I.aliveLeaders(undefined, undefined, undefined), []);
});

const po = (id, address) => ({ name: `po-${id}`, address, labels: { role: "po", po: id } });

test("DRAW: poList keeps its answer per list only inside a draw", () => {
  const terms = [po("p1", "w1:p1")];
  const a = I.poList(terms), b = I.poList(terms);
  assert.notEqual(a, b); // outside a draw every call computes afresh (timers, clicks)
  terms.push(po("p2", "w1:p2"));
  assert.equal(I.poList(terms).length, 2);
  I.drawStart();
  try {
    const c = I.poList(terms);
    assert.equal(I.poList(terms), c); // same list in one draw: the same answer
    assert.notEqual(I.poList([...terms]), c); // another list object: computed for it
  } finally { I.drawEnd(); }
  I.drawStart();
  try { terms.push(po("p3", "w1:p3")); assert.equal(I.poList(terms).length, 3); } finally { I.drawEnd(); } // a new draw starts empty
});

test("DRAW: leaderOwner gives the same owner inside and outside a draw", () => {
  const terms = [
    po("p1", "w1:p1"), po("p2", "w1:p2"),
    { name: "lead-a", address: "w1:p3", parent: "w1:p1" },
    { name: "lead-b", address: "w1:p4", parent: "w1:p2", labels: { channel: "c9" } },
    { name: "lead-a", address: "w1:p9", parent: "w1:p2" }, // a later terminal with the same name: the first one counts
  ];
  const cases = [["lead-a", "w1:p3", "", ""], ["lead-a", "", "", ""], ["lead-b", "w1:p4", "p1", ""], ["lead-c", "", "p2", ""], ["lead-c", "w1:p4", "", "c1"], ["lead-a", "w1:p9", "", ""]];
  const off = cases.map((c) => I.leaderOwner(terms, ...c));
  I.drawStart();
  let on;
  try { on = cases.map((c) => I.leaderOwner(terms, ...c)); } finally { I.drawEnd(); }
  assert.deepEqual(on, off);
});

test("main.js: render opens the draw memo before full() and closes it in finally; reports() keeps its list per leaders and owners", () => {
  assert.match(SRC, /hostSnap\.spaces = this\.hSpaces \?\? null; drawStart\(\);/);
  assert.match(SRC, /finally \{ hostSnap\.on = false; hostSnap\.terms = null; hostSnap\.spaces = null; drawEnd\(\); shEnd\(\); \}/);
  assert.match(SRC, /if \(m && m\.leaders === leaders && m\.key === key\) return m\.out;/);
  assert.match(SRC, /const key = `\$\{shownKeys\.join\("\\u0001"\)\}\\u0002\$\{owners\.join\("\\u0001"\)\}`/);
});
