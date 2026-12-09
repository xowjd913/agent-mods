"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const bridge = require("../bridge/bridge.cjs");
const crypto_ = () => import(pathToFileURL(path.join(__dirname, "../pwa/crypto.js")).href);
const relay_ = () => import(pathToFileURL(path.join(__dirname, "../relay/src/room.js")).href);

test("crypto: bridge -> phone round trip, wrong direction / key / replay rejected", async () => {
  const c = await crypto_();
  const key = c.newKey(), k = await c.importKey(key);
  const desk = new c.Channel(k, "desk"), phone = new c.Channel(k, "phone", { maxAgeMs: 1000, monotonic: true });
  const f = await desk.seal({ t: "rec", body: "안녕 ✓" }, { buffer: true });
  assert.equal(JSON.parse(f).b, 1);
  assert.ok(!f.includes("안녕"));
  assert.deepEqual(await new c.Channel(k, "phone").open(f), { t: "rec", body: "안녕 ✓" });
  await assert.rejects(new c.Channel(k, "desk").open(f), /decrypt failed/); // desk frame read as if from the phone: wrong direction
  await assert.rejects(new c.Channel(await c.importKey(c.newKey()), "phone").open(f), /decrypt failed/);
  const reply = await phone.seal({ t: "reply", text: "ok" });
  const d2 = new c.Channel(k, "desk", { maxAgeMs: 1000, monotonic: true });
  assert.equal((await d2.open(reply)).text, "ok");
  await assert.rejects(d2.open(reply), /duplicate/);
  const old = new c.Channel(k, "phone"); old.n = 0;
  const realNow = Date.now; Date.now = () => realNow() - 60000; const stale = await old.seal({ t: "reply" }); Date.now = realNow;
  await assert.rejects(d2.open(stale), /stale/);
  const bad = JSON.parse(f); bad.ct = bad.ct.slice(0, -4) + "AAAA";
  await assert.rejects(new c.Channel(k, "phone").open(JSON.stringify(bad)), /decrypt failed/);
});

function tmpInbox() { const d = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-")); fs.mkdirSync(path.join(d, "po")); return d; }
const line = (o) => JSON.stringify({ v: 1, ts: "2026-01-01T09:00:00Z", leader: "lead-demo", terminal: "t12", ...o }) + "\n";

test("tail: backlog, partial lines, truncation, po say lines, unknown kinds skipped", () => {
  const d = tmpInbox(), f = path.join(d, "lead-demo.jsonl");
  fs.writeFileSync(f, line({ kind: "start", title: "s" }) + "not json\n" + line({ kind: "weird" }) + line({ kind: "decision", title: "d", body: "b", po: "main" }));
  fs.writeFileSync(path.join(d, "po", "main.jsonl"), JSON.stringify({ ts: "2026-01-01T09:05:00Z", kind: "say", text: "hi", to: "lead-demo" }) + "\n" + JSON.stringify({ kind: "react" }) + "\n");
  const t = new bridge.Tail(d);
  const back = t.init();
  assert.deepEqual(back.map((r) => r.rec.kind), ["start", "decision", "say"]);
  assert.equal(back[2].agent, "lead-demo");
  assert.deepEqual(t.poll(), []);
  const full = line({ kind: "done", title: "x" });
  fs.appendFileSync(f, full.slice(0, 20)); // writer is mid-line
  assert.deepEqual(t.poll(), []);
  fs.appendFileSync(f, full.slice(20) + line({ kind: "stop" }) + line({ kind: "other" }).slice(0, 10));
  assert.deepEqual(t.poll().map((r) => r.rec.kind), ["done", "stop"]);
  fs.appendFileSync(f, line({ kind: "other" }).slice(10));
  assert.deepEqual(t.poll().map((r) => r.rec.kind), ["other"]);
  fs.writeFileSync(f, line({ kind: "resume" })); // truncated, then rewritten
  assert.deepEqual(t.poll().map((r) => r.rec.kind), ["resume"]);
  fs.writeFileSync(path.join(d, "lead-new.jsonl"), line({ kind: "start", leader: "lead-new" })); // a new file
  assert.deepEqual(t.poll().map((r) => r.agent), ["lead-new"]);
  const t2 = new bridge.Tail(d); fs.appendFileSync(f, "{\"v\":1,\"ts\":\"x\"");
  t2.init(); fs.appendFileSync(f, ",\"kind\":\"done\"}\n");
  assert.deepEqual(t2.poll().map((r) => r.rec.kind), ["done"]); // partial line at start is finished later
});

test("deliver: open decision with hub -> hub terminal answer line; otherwise @agent to its own terminal; validation", async () => {
  const names = bridge.loadNames("/nonexistent");
  const st = new bridge.State();
  st.add({ agent: "lead-demo", file: "agent", rec: { kind: "decision", link: "https://x/y/pull/2", terminal: "t12", po: "main" } });
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "ls" && args.includes("--label")) return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t3" }] }), stderr: "" };
    if (args[0] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t3", status: "idle" }, { address: "t12", status: "done" }, { address: "t9", status: "blocked" }] }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  let r = await bridge.deliver({ agent: "lead-demo", text: "1안\n진행" }, st, names, run);
  assert.equal(r.ok, true);
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t3", 'Panel answer (decision) for lead-demo: "1안 진행". Target: https://x/y/pull/2']);
  assert.ok(calls.some((a) => a.includes("role=po") && a.includes("po=main")));
  st.add({ agent: "lead-demo", file: "agent", rec: { kind: "answered" } });
  r = await bridge.deliver({ agent: "lead-demo", text: "hello" }, st, names, run);
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t12", "@lead-demo hello"]);
  assert.equal((await bridge.deliver({ agent: "../x", text: "a" }, st, names, run)).ok, false);
  assert.equal((await bridge.deliver({ agent: "lead-none", text: "a" }, st, names, run)).ok, false);
  st.add({ agent: "lead-bad", file: "agent", rec: { kind: "start", terminal: "t1; rm -rf" } });
  const n = calls.length;
  assert.equal((await bridge.deliver({ agent: "lead-bad", text: "a" }, st, names, run)).ok, false);
  assert.ok(!calls.slice(n).some((a) => a[0] === "send"));
  st.add({ agent: "lead-blk", file: "agent", rec: { kind: "start", terminal: "t9" } });
  assert.match((await bridge.deliver({ agent: "lead-blk", text: "a" }, st, names, run)).msg, /질문/);
});

test("relay core: forwards by role, buffers only desk b:1 frames (last N), ignores junk", async () => {
  const { Room, presence } = await relay_();
  const m = new Map();
  const storage = { get: async (k) => m.get(k), put: async (k, v) => void m.set(k, v), delete: async (k) => void m.delete(k), list: async ({ prefix, reverse, limit }) => { let e = [...m].filter(([k]) => k.startsWith(prefix)).sort(); if (reverse) e.reverse(); return new Map(limit ? e.slice(0, limit) : e); } };
  const room = new Room(storage, 3);
  const fr = (i, b) => JSON.stringify({ iv: "a", ct: String(i), ...(b ? { b: 1 } : {}) });
  assert.deepEqual(await room.route("desk", fr(1, true)), { to: "phone" });
  assert.deepEqual(await room.route("phone", fr(2, true)), { to: "desk" }); // phone frames are never stored
  assert.deepEqual(await room.route("desk", fr(3, false)), { to: "phone" });
  for (let i = 4; i < 9; i++) await room.route("desk", fr(i, true));
  assert.deepEqual((await room.history()).map((x) => JSON.parse(x).ct), ["6", "7", "8"]);
  assert.equal(new Room(storage, 3).seq, undefined);
  await new Room(storage, 3).remember(fr(9, true)); // a fresh instance (DO restart) continues after the newest key
  assert.deepEqual((await room.history()).map((x) => JSON.parse(x).ct), ["7", "8", "9"]);
  assert.deepEqual(await room.route("desk", "not json"), { to: null });
  assert.deepEqual(await room.route("desk", JSON.stringify({ iv: 1 })), { to: null });
  assert.deepEqual(await room.route("x", fr(1)), { to: null });
  assert.deepEqual(JSON.parse(presence(true)), { type: "presence", desk: true });
});
