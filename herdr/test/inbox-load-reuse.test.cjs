// node --test herdr/test/inbox-load-reuse.test.cjs
// #309: every load parsed ~200 new leader objects, so the caches kept on them (restates, hcForms, reaction keys, the pill names kept per list) all missed in the draw
// right after the load, and the host cut that draw off. dataSig now keeps last load's object for a part whose string did not change.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const a = src.indexOf("\n  dataSig(d, shown) {");
const body = src.slice(a, src.indexOf("\n  }\n", a) + 4);
const desk = () => Object.assign(new Function(`return {${body}};`)(), { partVer: new Map(), verSeq: 0, vers: new WeakMap(), data: null });
const load = (o, d) => { const sig = o.dataSig(d, 0); o.data = d; return sig; };
const raw = (x) => JSON.parse(JSON.stringify(x));
const D = { leaders: [{ leader: "lead-a", items: [{ text: "1" }] }, { leader: "lead-b", items: [] }], po: { p1: { lines: ["x"] } }, names: null };

test("dataSig (#309): an unchanged leader and PO part keep last load's object, and an unchanged list keeps its array", () => {
  const o = desk();
  const d1 = raw(D); const s1 = load(o, d1);
  const a0 = d1.leaders[0], b0 = d1.leaders[1], p0 = d1.po.p1, list = d1.leaders;
  a0.html = "filled by fillWire"; // the kept object carries what the desk added to it
  const d2 = raw(D); const s2 = load(o, d2);
  assert.equal(s2, s1, "same data, same signature");
  assert.equal(d2.leaders, list, "the same array: memos keyed on data.leaders hold");
  assert.equal(d2.leaders[0], a0); assert.equal(d2.leaders[1], b0); assert.equal(d2.po.p1, p0);
  assert.equal(d2.leaders[0].html, "filled by fillWire");
});

test("dataSig (#309): a changed leader gets the new object and a new version; the others stay", () => {
  const o = desk();
  const d1 = raw(D); const s1 = load(o, d1);
  const a0 = d1.leaders[0], b0 = d1.leaders[1], v0 = o.vers.get(b0), list = d1.leaders;
  const c = raw(D); c.leaders[0].items.push({ text: "2" });
  const s2 = load(o, c);
  assert.notEqual(s2, s1);
  assert.notEqual(c.leaders[0], a0); assert.equal(c.leaders[0].items.length, 2);
  assert.equal(c.leaders[1], b0); assert.equal(o.vers.get(b0), v0);
  assert.notEqual(c.leaders, list, "a changed list is a new array");
  const e = raw(D); e.leaders.pop(); load(o, e);
  assert.equal(e.leaders.length, 1, "a shorter list is not replaced by the old one");
});

test("dataSig (#309): two summaries of the same leader name are told apart by their order", () => {
  const o = desk();
  const two = { leaders: [{ leader: "x", n: 1 }, { leader: "x", n: 2 }], po: {} };
  const d1 = raw(two); load(o, d1);
  const d2 = raw(two); load(o, d2);
  assert.equal(d2.leaders[0].n, 1); assert.equal(d2.leaders[1].n, 2);
  assert.equal(d2.leaders[0], d1.leaders[0]);
});
