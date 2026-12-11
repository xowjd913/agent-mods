"use strict";
// #289 batch: desktop search, read state shared with the desk, the desk's direct messages, drafts' helpers.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const bridge = require("../bridge/bridge.cjs");
const chat_ = () => import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
const tmpInbox = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-")); fs.mkdirSync(path.join(d, "po")); return d; };
const iso = (m) => new Date(Date.UTC(2026, 0, 1, 0, m)).toISOString();
const rep = (m, title, body, kind = "decision") => JSON.stringify({ v: 1, ts: iso(m), leader: "lead-a", terminal: "t12", kind, title, body });

test("readOlder pick: only kept records count toward limit", () => {
  const dir = tmpInbox(), p = path.join(dir, "lead-a.jsonl");
  fs.writeFileSync(p, Array.from({ length: 60 }, (_, i) => rep(i, `t${i}`, i % 3 ? "x" : "hit")).join("\n") + "\n");
  const r = bridge.readOlder(p, { agent: "lead-a" }, { limit: 5, pick: (x) => x.rec.body === "hit" });
  assert.deepEqual(r.list.map((x) => x.rec.title), ["t45", "t48", "t51", "t54", "t57"]);
  assert.ok(r.next > 0);
});

test("searchInbox: validation, newest first, words as plain text, skipped kinds, caps", () => {
  const dir = tmpInbox();
  assert.equal(bridge.searchInbox(dir, "  ").ok, false);
  assert.equal(bridge.searchInbox(dir, "a".repeat(101)).ok, false);
  assert.equal(bridge.searchInbox(dir, 42).ok, false);
  assert.equal(bridge.searchInbox(dir, "a".repeat(100)).ok, true);
  fs.writeFileSync(path.join(dir, "lead-a.jsonl"), [
    rep(1, "빌드 결과", "Deploy OK (a+b)*"),
    rep(2, "다른 것", "nothing"),
    rep(3, "react", "deploy", "react"),
    rep(5, "두번째", "deploy again " + "y".repeat(400)),
  ].join("\n") + "\n");
  fs.writeFileSync(path.join(dir, "po", "main.jsonl"), [
    JSON.stringify({ ts: iso(4), kind: "say", text: "deploy 는 끝났어요" }),
    JSON.stringify({ ts: iso(6), kind: "me", text: '<hc from="t1 lead-a">deploy</hc>' }),
  ].join("\n") + "\n");
  let r = bridge.searchInbox(dir, "DEPLOY");
  assert.equal(r.ok, true);
  assert.deepEqual(r.list.map((x) => [x.agent, x.ts]), [["lead-a", iso(5)], ["po:main", iso(4)], ["lead-a", iso(1)]]);
  assert.ok(r.list[0].snip.length <= 162 && r.list[0].snip.endsWith("…"));
  assert.equal(r.list[1].file, "po");
  // every word must match; regex characters are plain text
  assert.deepEqual(bridge.searchInbox(dir, "deploy (a+b)*").list.map((x) => x.ts), [iso(1)]);
  assert.deepEqual(bridge.searchInbox(dir, ".*").list, []);
  assert.deepEqual(bridge.searchInbox(dir, "deploy 빌드").list.map((x) => x.title), ["빌드 결과"]);
  // max and byte caps
  r = bridge.searchInbox(dir, "deploy", { max: 2 });
  assert.equal(r.list.length, 2);
  assert.equal(r.cut, true);
  // the total byte budget: once spent by the first (newest) file, the rest are not read
  r = bridge.searchInbox(dir, "deploy", { total: 1 });
  assert.equal(r.cut, true);
  assert.equal(new Set(r.list.map((x) => x.agent)).size, 1);
  // a link is not followed
  fs.symlinkSync(path.join(dir, "lead-a.jsonl"), path.join(dir, "lead-b.jsonl"));
  assert.ok(bridge.searchInbox(dir, "deploy").list.every((x) => x.agent !== "lead-b"));
});

test("searchSnip: window around the first hit", () => {
  const s = bridge.searchSnip("a".repeat(300) + " needle " + "b".repeat(300), ["needle"], 100);
  assert.ok(s.startsWith("…") && s.endsWith("…") && s.includes("needle"));
  assert.equal(bridge.searchSnip("short needle", ["needle"]), "short needle");
});

test("writeSeen / readSeenFile: atomic own file, newer wins, bad input refused, capped", () => {
  const dir = tmpInbox(), now = Date.UTC(2026, 0, 2);
  assert.deepEqual(bridge.readSeenFile(dir), {});
  assert.deepEqual(bridge.writeSeen(dir, "ch:main", now - 10, now), { "ch:main": now - 10 });
  const f = path.join(dir, "remote", "seen.json");
  if (process.platform !== "win32") assert.equal(fs.statSync(f).mode & 0o777, 0o600); // Windows has no POSIX modes
  assert.equal(bridge.writeSeen(dir, "ch:main", now - 20, now)["ch:main"], now - 10); // older kept out
  assert.equal(bridge.writeSeen(dir, "ag:lead-a", now, now)["ag:lead-a"], now);
  for (const [k, at] of [["xx:main", now], ["ch:../a", now], ["ch:", now], [5, now], ["ch:main", 0], ["ch:main", NaN], ["ch:main", now + 120000]]) assert.equal(bridge.writeSeen(dir, k, at, now), null);
  assert.deepEqual(bridge.readSeenFile(dir), { "ch:main": now - 10, "ag:lead-a": now });
  assert.deepEqual(fs.readdirSync(path.join(dir, "remote")), ["seen.json"]); // no tmp left
  // bad entries in the file are dropped on read
  fs.writeFileSync(f, JSON.stringify({ "ch:ok": 5, "bad key": 9, "ch:neg": -1, "ch:str": "7" }));
  assert.deepEqual(bridge.readSeenFile(dir), { "ch:ok": 5 });
  fs.writeFileSync(f, "not json");
  assert.deepEqual(bridge.readSeenFile(dir), {});
  // the newest 500 keys are kept
  fs.writeFileSync(f, JSON.stringify(Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`ag:l${i}`, i + 1]))));
  const m = bridge.writeSeen(dir, "ch:new", now, now);
  assert.equal(Object.keys(m).length, 500);
  assert.equal(m["ag:l0"], undefined);
  assert.equal(m["ch:new"], now);
});

test("seenMap: desk rooms and thread marks mapped to the phone's keys, phones' marks laid on", () => {
  const sh = {
    "inbox.seen": { main: 100, other: 50 },
    "inbox.threadseen": { "main|lead-a": 70, "other|lead-a": 90, "main|m:abc": 999, "main|../x": 5, nobar: 1 },
  };
  const channels = [{ id: "ch-1", po: "main" }, { id: "main", po: "main" }];
  assert.deepEqual(bridge.seenMap(sh, channels, { "ch:other": 80, "ag:lead-a": 60, "bad": 9 }), { "ch:main": 100, "ch:ch-1": 100, "ch:other": 80, "ag:lead-a": 90 });
  assert.deepEqual(bridge.seenMap({}, [], {}), {});
  assert.deepEqual(bridge.seenMap({ "inbox.seen": [1], "inbox.threadseen": "x" }), {});
});

test("deskDirect: only well-formed direct records, last n, ms order", () => {
  const sh = { "inbox.chat": [
    { id: "200-1", ms: 200, direct: true, to: "lead-a", po: "main", text: "둘째", status: "sent" },
    { id: "100-1", ms: 100, direct: true, to: "lead-b", text: "첫째", status: "delivered" },
    { id: "300-1", ms: 300, to: "lead-a", text: "채널 글" },
    { id: "400-1", ms: 400, direct: true, to: "../x", text: "bad to" },
    { id: "bad id!", ms: 500, direct: true, to: "lead-a", text: "bad id" },
    { id: "600-1", direct: true, to: "lead-a", text: "no time" },
    { id: "700-1", ms: 700, direct: true, to: "lead-a", text: 7 },
    null,
  ] };
  assert.deepEqual(bridge.deskDirect(sh), [
    { id: "100-1", ms: 100, text: "첫째", to: "lead-b", po: "", status: "delivered" },
    { id: "200-1", ms: 200, text: "둘째", to: "lead-a", po: "main", status: "sent" },
  ]);
  assert.equal(bridge.deskDirect(sh, 1)[0].id, "200-1");
  assert.deepEqual(bridge.deskDirect({}), []);
});

test("readShared keeps the read-state keys and the chat list only", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "home-"));
  fs.writeFileSync(path.join(home, "shared.json"), JSON.stringify({ "inbox.seen": { main: 1 }, "inbox.threadseen": { "main|lead-a": 2 }, "inbox.chat": [], secret: "no" }));
  const v = bridge.readShared(home);
  assert.deepEqual(v["inbox.seen"], { main: 1 });
  assert.deepEqual(v["inbox.threadseen"], { "main|lead-a": 2 });
  assert.equal(v.secret, undefined);
});

test("pwa: cleanSearch keeps checked hits, mergeHits dedupes newest first", async () => {
  const { cleanSearch, mergeHits } = await chat_();
  const ok = { agent: "lead-a", file: "agent", ts: iso(1), kind: "decision", title: "t", snip: "s" };
  assert.deepEqual(cleanSearch([ok]), [{ agent: "lead-a", file: "agent", at: Date.parse(iso(1)), kind: "decision", title: "t", snip: "s" }]);
  assert.deepEqual(cleanSearch([
    { ...ok, agent: "../x" }, { ...ok, file: "po" }, { ...ok, agent: "po:main" }, { ...ok, ts: "nope" }, { ...ok, snip: 3 }, null, "x",
  ]), []);
  assert.equal(cleanSearch([{ ...ok, agent: "po:main", file: "po" }]).length, 1);
  assert.equal(cleanSearch(Array(80).fill(ok)).length, 50);
  assert.deepEqual(cleanSearch("x"), []);
  const m = mergeHits([{ at: 1, who: "a" }, { at: 3, who: "a" }], [{ at: 3, who: "a", mine: true }, { at: 2, who: "나" }], 3);
  assert.deepEqual(m, [{ at: 3, who: "a" }, { at: 2, who: "나" }, { at: 1, who: "a" }]);
  assert.equal(mergeHits([{ at: 1, who: "a" }, { at: 2, who: "b" }], [], 1).length, 1);
});
