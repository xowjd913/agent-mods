"use strict";
// #421 세션 나가기 (leaveLeader into the #308 archive, leftLeaders, restoreLeader back) and the phone's lead-leave / lead-back ops; #420 모두 읽음 (allReadMarks).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const I = require("../mods/inbox/inbox.cjs");

const NOW = Date.parse("2026-12-17T08:00:00Z");
const report = (leader, ms, kind = "done", extra = {}) => JSON.stringify({ v: 1, ts: new Date(ms).toISOString(), leader, terminal: "t1", kind, title: `[${leader}] ${kind}`, body: "b", link: "", ...extra }) + "\n";
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "inbox-leave-"));
const put = (dir, name, text) => fs.writeFileSync(path.join(dir, `${name}.jsonl`), text);
const live = (dir, name) => fs.existsSync(path.join(dir, `${name}.jsonl`));

test("leaveLeader moves a finished session into the archive at once; the desk stops reading it and leftLeaders lists it", () => {
  const dir = tmpDir();
  put(dir, "lead-a", report("lead-a", NOW - 60e3));
  put(dir, "lead-b", report("lead-b", NOW - 30e3));
  assert.deepEqual(I.leaveLeader(dir, "lead-a"), { ok: true });
  assert.ok(!live(dir, "lead-a"));
  assert.deepEqual(I.collect(dir).leaders.map((s) => s.leader), ["lead-b"]);
  assert.deepEqual(I.collect(dir).left, ["lead-a"]);
  assert.deepEqual(I.leftLeaders(dir), ["lead-a"]);
});

test("leaveLeader refuses a session that waits on an answer, a bad name and a missing log", () => {
  const dir = tmpDir();
  put(dir, "lead-wait", report("lead-wait", NOW, "decision"));
  assert.deepEqual(I.leaveLeader(dir, "lead-wait"), { ok: false, error: "open" });
  assert.ok(live(dir, "lead-wait"));
  assert.equal(I.leaveLeader(dir, "../etc").ok, false);
  assert.equal(I.leaveLeader(dir, "po").ok, false);
  assert.deepEqual(I.leaveLeader(dir, "lead-none"), { ok: false, error: "not found" });
});

test("restoreLeader brings a left session back; one that reports again is no longer listed as left", () => {
  const dir = tmpDir();
  put(dir, "lead-a", report("lead-a", NOW - 60e3));
  put(dir, "lead-c", report("lead-c", NOW - 50e3));
  I.leaveLeader(dir, "lead-a");
  I.leaveLeader(dir, "lead-c");
  assert.deepEqual(I.restoreLeader(dir, "lead-a"), { ok: true });
  assert.ok(live(dir, "lead-a"));
  put(dir, "lead-c", report("lead-c", NOW)); // the session wrote again: a new live log
  assert.deepEqual(I.leftLeaders(dir), []);
  assert.deepEqual(I.leftLeaders(tmpDir()), []);
});

test("the phone's lead-leave / lead-back ops carry a session name and nothing else is accepted", () => {
  const op = (o) => I.remoteActOp({ v: 1, id: "a-1", ms: NOW, ...o });
  assert.deepEqual(op({ kind: "lead-leave", name: "lead-a" }), { id: "a-1", ms: NOW, kind: "lead-leave", name: "lead-a" });
  assert.equal(op({ kind: "lead-back", name: "lead-a" }).kind, "lead-back");
  assert.equal(op({ kind: "lead-leave", name: "../x" }), null);
  assert.equal(op({ kind: "lead-leave", name: "po" }), null);
  assert.equal(op({ kind: "lead-leave" }), null);
});

test("allReadMarks reads every room and every thread now, keeps a newer mark and leaves the inputs alone", () => {
  const seen = { A: 100, B: NOW + 5 }, tseen = { "A|lead-a": 50, "A|m:k1": 70, "B|lead-b": NOW + 9 };
  const m = I.allReadMarks(seen, tseen, ["A", "B", "C"], ["A|lead-a", "C|lead-c", ""], NOW);
  assert.deepEqual(m.seen, { A: NOW, B: NOW + 5, C: NOW });
  assert.deepEqual(m.tseen, { "A|lead-a": NOW, "A|m:k1": NOW, "B|lead-b": NOW + 9, "C|lead-c": NOW });
  assert.deepEqual(seen, { A: 100, B: NOW + 5 });
  assert.deepEqual(I.allReadMarks(undefined, undefined, [], [], NOW), { seen: {}, tseen: {} });
});

test("an unread thread counts nothing once allReadMarks has run (the 받은함 rows' own rule)", () => {
  const iso = (ms) => new Date(ms).toISOString();
  const s = { leader: "lead-a", terminal: "lead-a", po: "A", items: [{ ts: iso(NOW - 20e3), ms: NOW - 20e3, kind: "done", text: "x" }, { ts: iso(NOW - 10e3), ms: NOW - 10e3, kind: "done", text: "y" }] };
  const leaders = [{ s, owner: "A" }];
  const rows = (tseen, rseen) => I.inboxThreads([{ id: "ch-a", po: "A" }], leaders, {}, [], tseen, rseen, NOW);
  assert.equal(rows({ "A|lead-a": NOW - 30e3 }, {})[0].unread, 2);
  const m = I.allReadMarks({}, { "A|lead-a": NOW - 30e3 }, ["A"], rows({}, {}).map((r) => `A|${r.lead}`), NOW);
  assert.equal(rows(m.tseen, m.seen)[0].unread, 0);
  assert.equal(I.roomUnread("A", leaders, [], m.seen.A), 0);
});

test("archiveOne checks the log it moved: one that waits on an answer goes back (a decision written after leaveLeader's own check)", () => {
  const dir = tmpDir();
  put(dir, "lead-r", report("lead-r", NOW - 60e3) + report("lead-r", NOW, "decision"));
  assert.equal(I.archiveOne(dir, "lead-r"), "open");
  assert.ok(live(dir, "lead-r"));
  assert.equal(fs.readFileSync(path.join(dir, "lead-r.jsonl"), "utf8"), report("lead-r", NOW - 60e3) + report("lead-r", NOW, "decision"));
  assert.ok(!fs.existsSync(path.join(dir, I.LEADER_ARCHIVE_DIR, "lead-r.jsonl")));
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes("claim")), []);
  assert.equal(I.archiveOne(dir, "lead-none"), "gone");
});

test("a left session that reports again shows its earlier lines with the new ones (the archive is read with the live log)", () => {
  const dir = tmpDir();
  put(dir, "lead-c", report("lead-c", NOW - 60e3, "done", { title: "old" }));
  I.leaveLeader(dir, "lead-c");
  put(dir, "lead-c", report("lead-c", NOW, "done", { title: "new" }));
  const s = I.collect(dir).leaders.find((x) => x.leader === "lead-c");
  assert.deepEqual(s.items.map((it) => it.ms), [NOW, NOW - 60e3]);
  assert.deepEqual(I.collect(dir).left, []);
});
