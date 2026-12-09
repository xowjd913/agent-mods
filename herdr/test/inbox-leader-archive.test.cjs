// node --test herdr/test/inbox-leader-archive.test.cjs
// #308: leader logs (<inbox dir>/<leader>.jsonl) stayed after their sessions closed: 200+ files read on every load and as many @ pill names.
// archiveLeaders moves the ones quiet for 14 days into <inbox dir>/archive/ (never a live leader or one waiting for an answer); restoreLeader moves one back.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const I = require("../mods/inbox/inbox.cjs");

const DAY = 86400e3;
const NOW = Date.parse("2026-12-09T08:00:00Z");
const line = (o) => JSON.stringify(o) + "\n";
const report = (leader, ms, kind = "done", extra = {}) => line({ v: 1, ts: new Date(ms).toISOString().replace(/\.\d+Z$/, "Z"), leader, terminal: "t1", kind, title: `[${leader}] ${kind}`, body: "b", link: "", ...extra });

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), "inbox-arch-")); }
function put(dir, name, text, ageDays) {
  const f = path.join(dir, `${name}.jsonl`);
  fs.writeFileSync(f, text);
  const t = new Date(NOW - ageDays * DAY);
  fs.utimesSync(f, t, t);
  return f;
}
const archived = (dir, name) => fs.existsSync(path.join(dir, I.LEADER_ARCHIVE_DIR, `${name}.jsonl`));
const kept = (dir, name) => fs.existsSync(path.join(dir, `${name}.jsonl`));

test("a leader quiet for 14 days moves to the archive; a recent one stays", () => {
  const dir = tmpDir();
  put(dir, "lead-old", report("lead-old", NOW - 20 * DAY), 20);
  put(dir, "lead-new", report("lead-new", NOW - 2 * DAY), 2);
  const r = I.archiveLeaders(dir, { now: NOW });
  assert.deepEqual(r.moved, ["lead-old"]);
  assert.ok(archived(dir, "lead-old") && !kept(dir, "lead-old"));
  assert.ok(kept(dir, "lead-new") && !archived(dir, "lead-new"));
  assert.equal(I.LEADER_ARCHIVE_DAYS, 14);
});

test("a live leader, a leader waiting for an answer and a non-leader file are never moved", () => {
  const dir = tmpDir();
  put(dir, "lead-live", report("lead-live", NOW - 30 * DAY), 30);
  put(dir, "lead-wait", report("lead-wait", NOW - 30 * DAY, "decision"), 30);
  put(dir, "sched-44f95412", report("x", NOW - 30 * DAY), 30);
  put(dir, "po", report("x", NOW - 30 * DAY), 30);
  const r = I.archiveLeaders(dir, { now: NOW, live: ["lead-live"] });
  assert.deepEqual(r.moved, []);
  for (const n of ["lead-live", "lead-wait", "sched-44f95412", "po"]) assert.ok(kept(dir, n), n);
});

test("an answered decision does not hold a log back", () => {
  const dir = tmpDir();
  const ms = NOW - 30 * DAY;
  put(dir, "lead-done", report("lead-done", ms, "decision") + report("lead-done", ms + 1000, "answered", { body: "decision" }) + report("lead-done", ms + 2000), 30);
  const s = I.summarize("lead-done", fs.readFileSync(path.join(dir, "lead-done.jsonl"), "utf8"));
  const r = I.archiveLeaders(dir, { now: NOW });
  assert.equal(s.open, null, "the answered line closes the decision");
  assert.deepEqual(r.moved, ["lead-done"]);
});

test("an old file time with a recent line (or the reverse) stays", () => {
  const dir = tmpDir();
  put(dir, "lead-a", report("lead-a", NOW - 1 * DAY), 30); // touched long ago, newest line yesterday
  put(dir, "lead-b", report("lead-b", NOW - 30 * DAY), 1); // newest line old, file written yesterday
  assert.deepEqual(I.archiveLeaders(dir, { now: NOW }).moved, []);
});

test("archived again: new lines are appended; restore puts every line back in order", () => {
  const dir = tmpDir();
  const a = report("lead-x", NOW - 40 * DAY), b = report("lead-x", NOW - 20 * DAY);
  put(dir, "lead-x", a, 40);
  I.archiveLeaders(dir, { now: NOW });
  put(dir, "lead-x", b, 20);
  assert.deepEqual(I.archiveLeaders(dir, { now: NOW }).moved, ["lead-x"]);
  assert.equal(fs.readFileSync(path.join(dir, I.LEADER_ARCHIVE_DIR, "lead-x.jsonl"), "utf8"), a + b);
  const c = report("lead-x", NOW);
  put(dir, "lead-x", c, 0); // the leader is back before the restore
  assert.deepEqual(I.restoreLeader(dir, "lead-x"), { ok: true });
  assert.equal(fs.readFileSync(path.join(dir, "lead-x.jsonl"), "utf8"), a + b + c);
  assert.ok(!archived(dir, "lead-x"));
  assert.equal(I.restoreLeader(dir, "lead-x").ok, false);
  assert.equal(I.restoreLeader(dir, "../etc").ok, false);
});

test("collect no longer reads an archived log: its replies and @ pill name go away", () => {
  const dir = tmpDir();
  put(dir, "lead-old", report("lead-old", NOW - 20 * DAY), 20);
  put(dir, "lead-new", report("lead-new", NOW - 1 * DAY), 1);
  I.archiveLeaders(dir, { now: NOW });
  assert.deepEqual(I.collect(dir).leaders.map((s) => s.leader), ["lead-new"]);
});

test("main.js runs it once a day off the render path with the open leader names", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(src, /ARCHIVE_EVERY_MS = 86400e3, ARCHIVE_FIRST_MS = 120000/);
  assert.match(src, /this\.loadSeeds\?\.\(cx, terms\); this\.loadArchive\?\.\(cx, terms\);/);
  const a = src.indexOf("\n  loadArchive(");
  const body = src.slice(a, src.indexOf("\n  }\n", a));
  assert.match(body, /"leader-archive", JSON\.stringify\(live\)/);
  assert.match(body, /isAgentName\(n\)/);
  assert.match(body, /j\.moved\.length\) this\.load\(cx\)/);
  assert.match(body, /cx\.spawn\(/);
});

test("three desks archiving at once: every log lands once, no line doubled or lost", async () => {
  const { spawn } = require("child_process");
  const dir = tmpDir();
  const want = {};
  for (let i = 0; i < 60; i++) { const n = `lead-r${i}`; want[n] = report(n, NOW - 20 * DAY) + report(n, NOW - 19 * DAY); put(dir, n, want[n], 20); }
  const code = `const I=require(${JSON.stringify(path.join(__dirname, "../mods/inbox/inbox.cjs"))});I.archiveLeaders(${JSON.stringify(dir)},{now:${NOW}});`;
  await Promise.all([0, 1, 2].map(() => new Promise((ok) => spawn(process.execPath, ["-e", code]).on("exit", ok))));
  const adir = path.join(dir, I.LEADER_ARCHIVE_DIR);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl")), []);
  assert.deepEqual(fs.readdirSync(adir).sort(), Object.keys(want).map((n) => `${n}.jsonl`).sort());
  for (const [n, text] of Object.entries(want)) assert.equal(fs.readFileSync(path.join(adir, `${n}.jsonl`), "utf8"), text, n);
});

test("a restored log is not moved straight back by the next run", () => {
  const dir = tmpDir();
  put(dir, "lead-back", report("lead-back", NOW - 30 * DAY), 30);
  I.archiveLeaders(dir, { now: NOW });
  assert.deepEqual(I.restoreLeader(dir, "lead-back"), { ok: true });
  assert.deepEqual(I.archiveLeaders(dir, { now: Date.now() }).moved, []);
  assert.ok(kept(dir, "lead-back"));
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes(".claim-") || n.includes(".tmp-")), []);
});
