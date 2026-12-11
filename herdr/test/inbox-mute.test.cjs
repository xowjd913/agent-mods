"use strict";
// #324 mute: the shared mute.json the desk writes through inbox.cjs and the bridge reads before a phone push.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

test("#324 mute: add, remove, refuse bad kinds and ids, survive a broken file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-mute-"));
  try {
    assert.deepEqual(I.readMute(dir), { channels: [], leads: [] });
    assert.deepEqual(I.writeMute(dir, "channel", "ch-1", true), { channels: ["ch-1"], leads: [] });
    assert.deepEqual(I.writeMute(dir, "lead", "lead-a", true).leads, ["lead-a"]);
    assert.deepEqual(I.writeMute(dir, "channel", "ch-1", true).channels, ["ch-1"]); // no duplicate
    assert.deepEqual(I.writeMute(dir, "channel", "ch-1", false), { channels: [], leads: ["lead-a"] });
    assert.equal(I.writeMute(dir, "room", "x", true), null);
    assert.equal(I.writeMute(dir, "channel", "../etc", true), null);
    assert.equal(I.writeMute(dir, "lead", "", true), null);
    fs.writeFileSync(path.join(dir, "mute.json"), "{oops");
    assert.deepEqual(I.readMute(dir), { channels: [], leads: [] });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
