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
  assert.equal(back[2].agent, "po:main");
  assert.equal(back[2].rec.body, "hi");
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

test("hub records: me / say / fwd / img kept, junk dropped", () => {
  const f = { hub: "main" };
  const me = bridge.toRecord(f, JSON.stringify({ ts: "t", kind: "me", text: "이거 해줘", pid: "p1" }));
  assert.deepEqual(me, { agent: "po:main", file: "po", rec: { ts: "t", kind: "me", hub: "main", pid: "p1", body: "이거 해줘" } });
  assert.equal(bridge.toRecord(f, JSON.stringify({ kind: "fwd", to: "lead-a", pid: "p1" })).rec.to, "lead-a");
  assert.equal(bridge.toRecord(f, JSON.stringify({ kind: "fwd", to: "../x", pid: "p1" })), null);
  assert.equal(bridge.toRecord(f, JSON.stringify({ kind: "fwd", to: "lead-a" })), null); // no pid: nothing to attach it to
  assert.equal(bridge.toRecord(f, JSON.stringify({ kind: "img", imgs: ["a", "b"], pid: "p1" })).rec.n, 2);
  assert.equal(bridge.toRecord(f, JSON.stringify({ kind: "say", text: "  " })), null);
  assert.equal(bridge.toRecord(f, JSON.stringify({ kind: "react", text: "x" })), null);
  assert.equal(bridge.toRecord(f, "nope"), null);
  const agent = bridge.toRecord({ agent: "lead-a" }, line({ kind: "decision", title: "t", body: "b", channel: "ch1", po: "main" }));
  assert.equal(agent.rec.channel, "ch1");
});

test("channels, batches", () => {
  const d = tmpInbox();
  assert.deepEqual(bridge.readChannels(d), []);
  fs.writeFileSync(path.join(d, "channels.json"), JSON.stringify({ channels: [
    { id: "main", name: "메인" }, { id: "dev", name: "개발", po: "dev-po" }, { id: "old", archived: true }, { id: "../x" }, { id: "gone", deleted: true },
  ] }));
  assert.deepEqual(bridge.readChannels(d), [{ id: "main", name: "메인", po: "main" }, { id: "dev", name: "개발", po: "dev-po" }]);
  const list = Array.from({ length: 10 }, (_, i) => ({ agent: "a", rec: { body: "x".repeat(400), i } }));
  const b = bridge.batches(list, 1000);
  assert.ok(b.length > 1);
  assert.deepEqual(b.flatMap((x) => x.list).map((r) => r.rec.i), list.map((r) => r.rec.i));
  assert.ok(b.at(-1).end && b.slice(0, -1).every((x) => !x.end));
  assert.deepEqual(bridge.batches([]), [{ t: "recs", list: [], end: true }]);
});

test("uploads: chunks join into a saved image / file, bad chunks refused, lines() for known fids only", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "app-"));
  const up = new bridge.Uploads(root);
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(300, 7)]);
  const half = Math.ceil(png.length / 2);
  const part = (fid, i, n, buf, extra = {}) => ({ t: "file", fid, name: "shot.png", mime: "image/png", i, n, data: buf.toString("base64"), ...extra });
  assert.equal(up.add(part("img00001", 1, 2, png.subarray(half))), null); // out of order is fine
  assert.equal(up.add(part("img00001", 1, 2, png.subarray(half))), null); // duplicate chunk ignored
  const r = up.add(part("img00001", 0, 2, png.subarray(0, half)));
  assert.deepEqual(r, { fid: "img00001", ok: true, msg: "사진 받음" });
  const doc = Buffer.from("hello 문서");
  assert.equal(up.add(part("doc00001", 0, 1, doc, { name: "../../notes.txt", mime: "text/plain" })).msg, "파일 받음");
  const lines = up.lines(["img00001", "doc00001"]);
  assert.match(lines[0], /^\[image: .+ — open it with the Read tool\]$/);
  assert.match(lines[1], /^\[file: .+ — open it with the Read tool\]$/);
  const saved = lines.map((l) => l.match(/: (.+) — /)[1]);
  for (const p of saved) assert.ok(fs.realpathSync(p).startsWith(fs.realpathSync(root)), p);
  assert.deepEqual(fs.readFileSync(saved[0]), png);
  assert.equal(fs.readFileSync(saved[1], "utf8"), "hello 문서");
  assert.ok(!path.basename(saved[1]).includes(".."));
  assert.equal(up.lines(["img00001", "nope0001"]), null);
  assert.equal(up.add(part("bad/fid1", 0, 1, doc)).ok, false);
  assert.equal(up.add(part("toolong1", 0, 9999, doc)).ok, false);
  assert.equal(up.add(part("big00001", 0, 2, Buffer.alloc(bridge.CHUNK_MAX + 1))).ok, false);
  assert.equal(up.add(part("img00002", 0, 2, doc)), null);
  assert.equal(up.add(part("img00002", 1, 3, doc)).ok, false); // n changed midway
  up.add(part("old00001", 0, 2, doc), 0);
  up.sweep(11 * 60 * 1000);
  assert.ok(!up.parts.has("old00001"));
});

test("deliver: channel message goes as typed to that channel's hub terminal, with attachment lines", async () => {
  const names = bridge.loadNames("/nonexistent"), st = new bridge.State(), calls = [];
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "ls" && args.includes("po=dev")) return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t5" }] }), stderr: "" };
    if (args[0] === "ls" && args.includes("--label")) return { code: 0, stdout: JSON.stringify({ terminals: [] }), stderr: "" };
    return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t5", status: "idle" }] }), stderr: "" };
  };
  const img = "[image: /x/a.png — open it with the Read tool]";
  let r = await bridge.deliver({ hub: "dev", text: "이거 봐줘", lines: [img] }, st, names, run);
  assert.equal(r.ok, true);
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t5", `이거 봐줘\n${img}`]);
  r = await bridge.deliver({ hub: "dev", text: "", lines: [img] }, st, names, run);
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t5", img]);
  assert.equal((await bridge.deliver({ hub: "dev", text: " " }, st, names, run)).msg, "빈 답");
  assert.equal((await bridge.deliver({ hub: "Bad Hub", text: "a" }, st, names, run)).msg, "알 수 없는 채널");
  assert.match((await bridge.deliver({ hub: "none", text: "a" }, st, names, run)).msg, /중재자 터미널/);
});

test("leader names: the desk's remembered session names, cut to the task; junk and a missing store give {}", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "hr-names-"));
  assert.deepEqual(bridge.readLeaderNames(home), {});
  fs.writeFileSync(path.join(home, "shared.json"), JSON.stringify({ "leader.names": {
    "lead-a": "모바일 앱 연결 방식 조사", "lead-b": "대기 · 대화 모드 탭 줄 숨기기", "lead-c": "✳ 리더 · 완료 · 새 PC 세팅 개선",
    "bad name": "x", "lead-d": 5, "lead-e": "   " } }));
  assert.deepEqual(bridge.readLeaderNames(home), { "lead-a": "모바일 앱 연결 방식 조사", "lead-b": "대화 모드 탭 줄 숨기기", "lead-c": "새 PC 세팅 개선" });
  fs.writeFileSync(path.join(home, "shared.json"), "{oops");
  assert.deepEqual(bridge.readLeaderNames(home), {});
});
