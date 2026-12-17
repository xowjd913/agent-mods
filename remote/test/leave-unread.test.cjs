"use strict";
// #420 the sessions of a deleted channel no longer pile up as unread on the phone; #421 the sessions left at the desk (its archive) leave the phone's lists.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const bridge = require("../bridge/bridge.cjs");
const desk = require("../../herdr/mods/inbox/inbox.cjs");

const chat_ = () => import(require("url").pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
const T0 = Date.parse("2026-12-17T09:00:00Z");
const lead = (agent, po, extra = {}) => ({ agent, file: agent, kind: "done", at: T0, po, ...extra });
const hub = (po, extra = {}) => ({ agent: `po:${po}`, file: "po", kind: "say", at: T0, ...extra });

test("hiddenLeads: a session whose records name only a deleted channel's room is left out; one with a live room is not", async () => {
  const { hiddenLeads } = await chat_();
  const recs = [
    lead("lead-old", "old"), lead("lead-old", "old", { at: T0 + 1 }),
    lead("lead-both", "old"), lead("lead-both", "main"),
    lead("lead-main", "main"), lead("lead-loose", ""), lead("lead-chan", "old", { channel: "c-main" }),
    hub("old", { kind: "fwd", to: "lead-fwd-old" }), lead("lead-fwd-old", "old"),
    hub("main", { kind: "fwd", to: "lead-fwd-main" }), lead("lead-fwd-main", "old"),
    { agent: "lead-old", kind: "react", at: T0, emoji: "👍" },
  ];
  const hide = hiddenLeads(recs, { gone: new Set(["old"]), live: new Set(["c-main"]) });
  assert.deepEqual([...hide].sort(), ["lead-fwd-old", "lead-old"]);
});

test("hiddenLeads: the live sessions' rooms (hubOf) and the sessions left (meta.left) count too", async () => {
  const { hiddenLeads } = await chat_();
  const hide = hiddenLeads([lead("lead-run", "main")], { left: ["lead-left"], gone: new Set(["old"]), hubOf: { "lead-run": "old", "lead-idle": "old", "lead-new": "main" } });
  assert.deepEqual([...hide].sort(), ["lead-idle", "lead-left"]);
  assert.deepEqual([...hiddenLeads([lead("lead-a", "old")])], [], "no deleted room, nothing left: nothing hidden");
});

test("hiddenLeads keeps a deleted channel's session that still works or waits on an answer (its card stays reachable)", async () => {
  const { hiddenLeads } = await chat_();
  const recs = [lead("lead-wait", "old", { kind: "decision" }), lead("lead-run", "old"), lead("lead-done", "old", { kind: "verify" }), lead("lead-done", "old", { kind: "answered", at: T0 + 1 }),
    lead("lead-left", "main", { kind: "decision" })];
  const hide = hiddenLeads(recs, { gone: new Set(["old"]), roster: { "lead-wait": "idle", "lead-run": "working", "lead-done": "idle", "lead-left": "idle" }, left: ["lead-left", "lead-gone"] });
  assert.deepEqual([...hide].sort(), ["lead-done", "lead-gone"]);
});

test("hiddenLeads hides a closed session of a deleted channel even with an old decision never marked answered (answered in words)", async () => {
  const { hiddenLeads } = await chat_();
  const DAY = 86400e3;
  const recs = [lead("lead-old1", "old", { kind: "decision", at: T0 - 20 * DAY }), lead("lead-old1", "old", { kind: "done", at: T0 - 19 * DAY }),
    lead("lead-old2", "old", { kind: "verify", at: T0 - 10 * DAY }), lead("lead-live", "old", { kind: "decision", at: T0 - DAY })];
  const hide = hiddenLeads(recs, { gone: new Set(["old"]), roster: { "lead-live": "idle" } });
  assert.deepEqual([...hide].sort(), ["lead-old1", "lead-old2"]);
});

test("the bridge reads the meta again once the desk's answers change (not on its first look)", () => {
  assert.equal(bridge.actNews("", "[[]]"), false);
  assert.equal(bridge.actNews("[[]]", "[[]]"), false);
  assert.equal(bridge.actNews("[[]]", '[[{"id":"a-1"}]]'), true);
});

test("the bridge tells the phone which sessions were left (the desk's archive with no live log)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-left-"));
  const line = (leader) => JSON.stringify({ v: 1, ts: new Date(T0).toISOString(), leader, terminal: "t1", kind: "done", title: "t", body: "b" }) + "\n";
  fs.writeFileSync(path.join(dir, "lead-a.jsonl"), line("lead-a"));
  fs.writeFileSync(path.join(dir, "lead-b.jsonl"), line("lead-b"));
  assert.deepEqual(bridge.readLeft(dir), []);
  assert.equal(desk.leaveLeader(dir, "lead-a").ok, true);
  assert.deepEqual(bridge.readLeft(dir), ["lead-a"]);
  assert.deepEqual(bridge.readLeft(path.join(dir, "none")), []);
});
