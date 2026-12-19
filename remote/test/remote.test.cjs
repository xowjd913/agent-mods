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
// DO storage stand-in: delete takes one key or an array (at most 128, like the real one); writes are counted.
const memStorage = () => {
  const m = new Map(), st = { m, writes: 0 };
  st.get = async (k) => m.get(k);
  st.put = async (k, v) => { st.writes++; m.set(k, structuredClone(v)); };
  st.delete = async (k) => { if (Array.isArray(k)) { assert.ok(k.length <= 128, "delete takes at most 128 keys"); st.writes += k.length; return k.filter((x) => m.delete(x)).length; } st.writes++; return m.delete(k); };
  st.list = async ({ prefix = "", reverse, limit } = {}) => { let e = [...m].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)); if (reverse) e.reverse(); return new Map(limit ? e.slice(0, limit) : e); };
  return st;
};
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "herdr-remote-test-"));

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
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" });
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

test("deliver: a direct @leader line from a channel goes to the leader's own terminal, even with an open card, and is kept in that channel", async () => {
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" });
  const st = new bridge.State();
  st.add({ agent: "lead-demo", file: "agent", rec: { kind: "decision", link: "https://x/y/pull/2", terminal: "t12", po: "main" } });
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t12", name: "lead-demo", status: "idle" }, { address: "t20", name: "lead-new", status: "idle" }] }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  let r = await bridge.deliver({ agent: "lead-demo", text: "@lead-demo 이거 먼저 봐줘", direct: true, chan: "dev" }, st, names, run);
  assert.equal(r.ok, true);
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t12", "@lead-demo 이거 먼저 봐줘"]);
  assert.deepEqual({ to: r.sent.to, po: r.sent.po, kind: r.sent.kind, direct: r.sent.direct }, { to: "lead-demo", po: "dev", kind: "chat", direct: true });
  // a leader with no report yet is found by its terminal name; the @ is added when the text lost it
  r = await bridge.deliver({ agent: "lead-new", text: "안녕", direct: true, chan: "dev" }, st, names, run);
  assert.equal(r.ok, true);
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t20", "@lead-new 안녕"]);
  assert.match((await bridge.deliver({ agent: "lead-gone", text: "a", direct: true, chan: "dev" }, st, names, run)).msg, /열려 있지 않습니다/);
});

test("relay core: forwards by role, buffers only desk b:1 frames (last N), ignores junk", async () => {
  const { Room, presence } = await relay_();
  const storage = memStorage();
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
  assert.deepEqual(JSON.parse(presence(true)), { type: "presence", desk: true, seen: null, why: null });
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

test("hub records: a harness frame recorded as the person's line is dropped (#370)", () => {
  const f = { hub: "main" };
  const frame = '<agent-message from="ad418c1905c63ebbf">\n[Subagent hand-back] The text below is the final report of a subagent ...';
  assert.equal(bridge.toRecord(f, JSON.stringify({ ts: "t", kind: "me", text: frame, pid: "p1" })), null);
  assert.equal(bridge.toRecord(f, JSON.stringify({ ts: "t", kind: "me", text: "<task-notification>\n<task-id>x</task-id>", pid: "p2" })), null);
  // the person's own words and a leader's <hc> message still come through; a mediator reply that quotes the tag is not a frame
  assert.equal(bridge.toRecord(f, JSON.stringify({ ts: "t", kind: "me", text: "왜 <agent-message> 가 보여?", pid: "p3" })).rec.body, "왜 <agent-message> 가 보여?");
  assert.equal(bridge.toRecord(f, JSON.stringify({ ts: "t", kind: "me", text: '<hc from="t1ab">보고</hc>', pid: "p4" })).rec.hc, "t1ab");
  assert.ok(bridge.toRecord(f, JSON.stringify({ ts: "t", kind: "say", text: "<agent-message from=x> 는 내부 틀입니다" })));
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
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" }), st = new bridge.State(), calls = [];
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
  assert.match((await bridge.deliver({ hub: "none", text: "a" }, st, names, run)).msg, /코디네이터 터미널/);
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

test("crypto: n:1 only when notify is asked; the phone still opens it", async () => {
  const c = await crypto_();
  const key = await c.importKey(c.newKey());
  const desk = new c.Channel(key, "desk"), phone = new c.Channel(key, "phone");
  const a = JSON.parse(await desk.seal({ t: "x" }, { buffer: true, notify: true })), b = JSON.parse(await desk.seal({ t: "y" }));
  assert.equal(a.b, 1); assert.equal(a.n, 1); assert.equal(b.b, undefined); assert.equal(b.n, undefined);
  assert.equal((await phone.open(JSON.stringify(a))).t, "x");
});

test("relay: route notify flag, history TTL + legacy values, wipe, controls", async () => {
  const { Room, HISTORY_TTL_MS } = await relay_();
  const st = memStorage(), room = new Room(st, 10), now = 1e12;
  const fr = (i, x = {}) => JSON.stringify({ iv: "a", ct: String(i), ...x });
  assert.deepEqual(await room.route("desk", fr(1, { b: 1, n: 1 }), now), { to: "phone", notify: true });
  assert.deepEqual(await room.route("phone", fr(2, { n: 1 }), now), { to: "desk" }); // only a desk can ask for a push
  await room.route("desk", fr(3, { b: 1 }), now + HISTORY_TTL_MS - 10);
  st.m.set("h:000000000000", "legacy plain string");
  assert.deepEqual((await room.history(now + HISTORY_TTL_MS)).map((x) => JSON.parse(x).ct), ["3"]);
  assert.deepEqual([...st.m.keys()].filter((k) => k.startsWith("h:")), ["h:000000000002"]); // old + legacy deleted
  for (let i = 0; i < 300; i++) st.m.set(`h:${String(1000 + i).padStart(12, "0")}`, { at: now, f: fr(i) });
  assert.deepEqual(await room.route("desk", '{"type":"wipe"}', now), { to: null, ctl: "wipe" });
  assert.equal([...st.m.keys()].filter((k) => k.startsWith("h:")).length, 0);
  await room.route("desk", fr(4, { b: 1 }), now);
  assert.ok(st.m.has("h:000000000001")); // counter restarts after a wipe
  assert.deepEqual(await room.route("phone", '{"type":"wipe"}', now), { to: null }); // only the desk wipes
  assert.deepEqual(await room.route("desk", '{"type":"bye"}', now), { to: null, ctl: "bye" });
  assert.deepEqual(await room.route("phone", '{"type":"bye"}', now), { to: null });
  assert.deepEqual(await room.route("desk", "x".repeat(5000), now), { to: null });
});

test("relay: presence shape", async () => {
  const { presence } = await relay_();
  assert.deepEqual(JSON.parse(presence(true, 5)), { type: "presence", desk: true, seen: 5, why: null });
  assert.deepEqual(JSON.parse(presence(false, 7, "stop")), { type: "presence", desk: false, seen: 7, why: "stop" });
  assert.deepEqual(JSON.parse(presence(false, 7, "lost")), { type: "presence", desk: false, seen: 7, why: "lost" });
  assert.deepEqual(JSON.parse(presence(false, NaN, "junk")), { type: "presence", desk: false, seen: null, why: null });
  assert.deepEqual(JSON.parse(presence(true, 1, "stop")), { type: "presence", desk: true, seen: 1, why: null });
  assert.deepEqual(JSON.parse(presence(false, 9, "moved")), { type: "presence", desk: false, seen: 9, why: "moved" });
  assert.deepEqual(JSON.parse(presence(true, 9, "moved")), { type: "presence", desk: true, seen: 9, why: null });
});

test("relay: desk token is trusted on first use, then required", async () => {
  const { Room } = await relay_();
  const st = memStorage(), room = new Room(st);
  const t = "A".repeat(43), u = "B".repeat(43);
  assert.equal(await room.deskAuth(undefined), true); // no token stored yet: an older bridge still connects
  assert.equal(st.m.has("dt"), false);
  assert.equal(await room.deskAuth("short"), false);
  assert.equal(await room.deskAuth(t), true);
  assert.ok(st.m.get("dt") && st.m.get("dt") !== t); // only the hash is kept
  assert.equal(await room.deskAuth(t), true);
  assert.equal(await room.deskAuth(u), false);
  assert.equal(await room.deskAuth(undefined), false);
  assert.equal(await room.deskAuth(null), false);
});

test("relay: push subscriptions are checked, capped at SUB_MAX, malformed keys not stored", async () => {
  const { Room, SUB_MAX, subEndpoint } = await relay_();
  const st = memStorage(), room = new Room(st);
  const sub = (i) => ({ endpoint: `https://push.example.com/s/${i}`, keys: { p256dh: "x", auth: "y" } });
  assert.equal(subEndpoint({ endpoint: "http://push.example.com/a" }), null);
  assert.equal(subEndpoint({ endpoint: `https://e.com/${"a".repeat(600)}` }), null);
  assert.equal(subEndpoint({ endpoint: "not a url" }), null);
  assert.equal(subEndpoint(null), null);
  assert.deepEqual(await room.route("phone", JSON.stringify({ type: "push-sub", sub: { endpoint: "http://x.com" } })), { to: null, ctl: "push-sub", ok: false });
  assert.deepEqual(await room.route("desk", JSON.stringify({ type: "push-sub", sub: sub(0) })), { to: null }); // the desk cannot subscribe
  for (let i = 0; i < SUB_MAX + 2; i++) assert.equal((await room.route("phone", JSON.stringify({ type: "push-sub", sub: sub(i) }), 1000 + i)).ok, true);
  const w = st.writes;
  await room.addSub(sub(SUB_MAX + 1), 9999); // known: no write
  assert.equal(st.writes, w);
  const all = await room.subs();
  assert.equal(all.length, SUB_MAX);
  assert.deepEqual(all.map(([, v]) => v.endpoint).sort(), Array.from({ length: SUB_MAX }, (_, i) => sub(i + 2).endpoint).sort()); // oldest two pushed out
  assert.ok(all.every(([, v]) => Object.keys(v).sort().join() === "at,endpoint"));
  assert.deepEqual(await room.route("phone", JSON.stringify({ type: "push-unsub", endpoint: sub(3).endpoint })), { to: null, ctl: "push-unsub", ok: true });
  assert.equal((await room.subs()).length, SUB_MAX - 1);
});

test("relay: VAPID JWT verifies with the tool's public key; push request shape", async () => {
  const { importVapidKey, vapidJwt, pushInit } = await relay_();
  const { makeVapid } = require("../tools/vapid-keys.cjs");
  const v = await makeVapid(), { subtle } = globalThis.crypto;
  const raw = Buffer.from(v.public, "base64url");
  assert.equal(raw.length, 65); assert.equal(raw[0], 4);
  assert.deepEqual(raw.subarray(1, 33), Buffer.from(v.privateJwk.x, "base64url")); // the printed key is the JWK's point
  assert.deepEqual(raw.subarray(33), Buffer.from(v.privateJwk.y, "base64url"));
  const key = await importVapidKey(JSON.stringify(v.privateJwk)), now = 1.7e12;
  const jwt = await vapidJwt(key, "https://fcm.googleapis.com/fcm/send/abc", "mailto:me@example.com", now);
  const [h, p, sig] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { typ: "JWT", alg: "ES256" });
  assert.deepEqual(JSON.parse(Buffer.from(p, "base64url")), { aud: "https://fcm.googleapis.com", exp: now / 1000 + 12 * 3600, sub: "mailto:me@example.com" });
  const pub = await subtle.importKey("raw", raw, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  assert.equal(await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, Buffer.from(sig, "base64url"), new TextEncoder().encode(`${h}.${p}`)), true);
  const init = pushInit(jwt, v.public);
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, `vapid t=${jwt}, k=${v.public}`);
  assert.equal(init.headers.TTL, "86400");
  assert.equal(init.body, ""); // empty payload (no encryption needed); the runtime sends Content-Length: 0
});

test("relay: a sub's payload keys are kept (and added to a known endpoint); a desk n:1 frame passes on its sealed preview", async () => {
  const { Room, NOTE_MAX } = await relay_();
  const st = memStorage(), room = new Room(st);
  const keys = { p256dh: "B".repeat(87), auth: "A".repeat(22) }, e = "https://push.example.com/s/1";
  assert.equal(await room.addSub({ endpoint: e }, 1), true);
  assert.equal((await room.subs())[0][1].keys, undefined);
  assert.equal(await room.addSub({ endpoint: e, keys }, 2), true); // the same endpoint now with keys: rewritten, its age kept
  assert.deepEqual((await room.subs())[0][1], { endpoint: e, at: 1, keys });
  const w = st.writes;
  await room.addSub({ endpoint: e, keys }, 3); await room.addSub({ endpoint: e }, 4); // same keys / none given: no write
  assert.equal(st.writes, w);
  const fr = (x) => JSON.stringify({ iv: "a", ct: "b", ...x });
  assert.deepEqual(await room.route("desk", fr({ n: 1, p: "sealed" })), { to: "phone", notify: true, note: "sealed" });
  assert.deepEqual(await room.route("desk", fr({ n: 1, p: "x".repeat(NOTE_MAX + 1) })), { to: "phone", notify: true });
  assert.deepEqual(await room.route("desk", fr({ p: "sealed" })), { to: "phone" }); // no push asked
  assert.deepEqual(await room.route("phone", fr({ n: 1, p: "sealed" })), { to: "desk" });
});

test("relay: encryptPush matches the RFC 8291 example; pushInit marks an encrypted body", async () => {
  const { encryptPush, pushInit } = await relay_();
  const { subtle } = globalThis.crypto, b = (s) => Buffer.from(s, "base64url");
  const asPub = b("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
  const jwk = { kty: "EC", crv: "P-256", x: asPub.subarray(1, 33).toString("base64url"), y: asPub.subarray(33).toString("base64url"), d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" };
  const asKeys = { privateKey: await subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]), publicKey: await subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, true, []) };
  const out = await encryptPush("When I grow up, I want to be a watermelon",
    { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" }, { salt: b("DGv6ra1nlYgDCS1FRnbzlw"), asKeys });
  assert.equal(Buffer.from(out).toString("base64url"), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
  const fresh = await encryptPush("x", { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" });
  assert.equal(fresh.length, 21 + 65 + 2 + 16); // header + a new sender key + "x" 0x02 + tag
  await assert.rejects(encryptPush("x", { p256dh: "AAAA", auth: "BTBZMqHH6r4Tts7J_aSIgg" }));
  const init = pushInit("j", "k", out);
  assert.equal(init.body, out); assert.equal(init.headers["Content-Encoding"], "aes128gcm");
  assert.equal(pushInit("j", "k").headers["Content-Encoding"], undefined);
});

test("crypto + bridge: the push preview is sealed apart from frames; noteOf names the leader and the first real line", async () => {
  const c = await crypto_();
  const key = await c.importKey(c.newKey()), other = await c.importKey(c.newKey());
  const note = bridge.noteOf({ agent: "lead-a", file: "agent", rec: { kind: "verify", ts: "2026-01-01T00:00:00Z", title: "[lead-a] 최종 확인 요청", body: "**알림 내용** 준비됐습니다\n- 둘째 줄" } }, { "lead-a": "모바일 앱" });
  assert.deepEqual(note, { t: "모바일 앱 · 확인 요청", b: "알림 내용 준비됐습니다", go: { type: "lead", name: "lead-a" }, ts: Date.parse("2026-01-01T00:00:00Z") });
  assert.equal(bridge.noteOf({ agent: "lead-b", file: "agent", rec: { kind: "decision", ts: "", title: "결정 필요", body: "x".repeat(300) } }).b.length, 140);
  assert.equal(bridge.noteOf({ agent: "lead-b", file: "agent", rec: { kind: "stop", ts: "" } }).t, "b · 멈춤");
  const p = await c.sealNote(key, note);
  assert.deepEqual(await c.openNote(key, p), note);
  await assert.rejects(c.openNote(other, p));
  const desk = new c.Channel(key, "desk"), phone = new c.Channel(key, "phone");
  await assert.rejects(phone.open(p)); // a preview is not a frame
  const f = JSON.parse(await desk.seal({ t: "rec" }, { notify: true, note: p }));
  assert.equal(f.p, p);
  assert.equal(JSON.parse(await desk.seal({ t: "rec" }, { note: p })).p, undefined); // only with a push
  // rd: the newest leader read marks, for the service worker to close read notifications; the worst case still fits the relay's NOTE_MAX
  const seen = { "ch:c1": 99, "ag:lead-a": 50, "ag:lead-b": 70, ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`ag:l${i}`, i])) };
  assert.deepEqual(bridge.readMarks(seen), { "lead-b": 70, "lead-a": 50, l11: 11, l10: 10, l9: 9, l8: 8, l7: 7, l6: 6 });
  assert.equal(bridge.noteOf({ agent: "lead-a", rec: { kind: "stop", ts: "" } }).rd, undefined);
  const big = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`ag:${String(i).padEnd(64, "x")}`, 1.7e12 + i]));
  const worst = bridge.noteOf({ agent: "lead-" + "x".repeat(59), rec: { kind: "verify", ts: "", body: "가".repeat(300) } }, { ["lead-" + "x".repeat(59)]: "나".repeat(80) }, big);
  assert.ok((await c.sealNote(key, worst)).length <= 2048);
});

test("vapid-keys tool: writes 0600, prints only the public key, refuses to overwrite", () => {
  const { execFileSync, spawnSync } = require("child_process");
  const d = tmpDir(), f = path.join(d, "v.json"), tool = path.join(__dirname, "../tools/vapid-keys.cjs");
  const out = execFileSync(process.execPath, [tool, f], { encoding: "utf8" });
  const v = JSON.parse(fs.readFileSync(f, "utf8"));
  if (process.platform !== "win32") assert.equal(fs.statSync(f).mode & 0o777, 0o600); // Windows has no POSIX file modes
  assert.ok(out.includes(v.public)); assert.ok(!out.includes(v.privateJwk.d));
  const again = spawnSync(process.execPath, [tool, f], { encoding: "utf8" });
  assert.equal(again.status, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(f, "utf8")), v);
  fs.rmSync(d, { recursive: true, force: true });
});

test("bridge: shouldNotify -- agent decision / verify / stop of the last 10 minutes only", () => {
  const now = Date.parse("2026-12-09T10:00:00Z");
  const r = (kind, ago, file = "agent") => ({ file, rec: { kind, ts: new Date(now - ago).toISOString() } });
  for (const k of ["decision", "verify", "stop"]) assert.equal(bridge.shouldNotify(r(k, 60e3), now), true, k);
  assert.equal(bridge.shouldNotify(r("progress", 60e3), now), false);
  assert.equal(bridge.shouldNotify(r("decision", 11 * 60e3), now), false);
  assert.equal(bridge.shouldNotify(r("decision", 60e3, "hub"), now), false);
  assert.equal(bridge.shouldNotify({ file: "agent", rec: { kind: "decision", ts: "junk" } }, now), false);
  assert.equal(bridge.shouldNotify(null, now), false);
});

test("bridge: desk url carries the token; lock is single-holder, stale locks are taken over", () => {
  assert.equal(bridge.deskUrl({ host: "r.example.dev", room: "R", deskToken: "T" }), "wss://r.example.dev/ws/R?role=desk&t=T");
  assert.equal(bridge.deskUrl({ host: "localhost:8787", room: "R" }), "ws://localhost:8787/ws/R?role=desk");
  const d = tmpDir(), f = path.join(d, "cfg.json.lock");
  const alive = new Set([111, 222]), isAlive = (p) => alive.has(p);
  assert.equal(bridge.takeLock(f, 111, isAlive), true);
  assert.equal(bridge.lockHolder(f, isAlive), 111);
  assert.equal(bridge.takeLock(f, 111, isAlive), true); // already ours
  assert.equal(bridge.takeLock(f, 222, isAlive), false); // held by a live process
  bridge.releaseLock(f, 222); // not ours: kept
  assert.equal(bridge.lockHolder(f, isAlive), 111);
  alive.delete(111);
  assert.equal(bridge.lockHolder(f, isAlive), 0);
  assert.equal(bridge.takeLock(f, 222, isAlive), true); // the holder died: taken over
  assert.equal(bridge.lockHolder(f, isAlive), 222);
  bridge.releaseLock(f, 222);
  assert.equal(fs.existsSync(f), false);
  fs.writeFileSync(f, "222\n1\n"); // written in an earlier boot: stale even though pid 222 is alive now
  assert.equal(bridge.lockHolder(f, isAlive), 0);
  assert.equal(bridge.takeLock(f, 111, () => true), true);
  fs.writeFileSync(f, "garbage");
  assert.equal(bridge.lockHolder(f, () => true), 0);
  fs.rmSync(d, { recursive: true, force: true });
});

test("bridge: launchd plist -- escaped, paths with spaces, env kept to what run needs", () => {
  const env = bridge.launchEnv({ PATH: "/opt/homebrew/bin:/usr/bin", HERDR_INBOX_DIR: "rel dir", SECRET: "nope", HERDR_HC: "/x/hc" }, "/Users/a b");
  assert.equal(env.HOME, "/Users/a b"); assert.equal(env.HERDR_HC, "/x/hc"); assert.equal(env.SECRET, undefined);
  assert.equal(env.HERDR_INBOX_DIR, path.resolve("rel dir"));
  const xml = bridge.plistXml({ args: ["/usr/local/bin/node", "/Users/a b/My <Code> & \"x\"/bridge.cjs", "run"], env, log: "/Users/a b/Library/Logs/l.log" });
  assert.ok(xml.includes("<string>/Users/a b/My &lt;Code&gt; &amp; &quot;x&quot;/bridge.cjs</string>"));
  assert.ok(xml.includes(`<key>Label</key><string>${bridge.LABEL}</string>`));
  assert.ok(xml.includes("<key>RunAtLoad</key><true/>") && xml.includes("<key>KeepAlive</key><true/>"));
  assert.ok(xml.includes("<key>StandardErrorPath</key><string>/Users/a b/Library/Logs/l.log</string>"));
  assert.ok(!xml.includes("SECRET"));
  assert.equal(bridge.plistXml({ args: ["a\u0001b"], env: {}, log: "l" }).includes("\u0001"), false);
  const { execFileSync } = require("child_process");
  if (process.platform === "darwin") { // plutil checks it is a well-formed plist
    const d = tmpDir(), f = path.join(d, "t.plist"); fs.writeFileSync(f, xml);
    execFileSync("plutil", ["-lint", f]);
    assert.deepEqual(JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", f], { encoding: "utf8" })).ProgramArguments, ["/usr/local/bin/node", "/Users/a b/My <Code> & \"x\"/bridge.cjs", "run"]);
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test("bridge: install / status / uninstall with a fake launchctl and a temp HOME", async () => {
  const home = path.join(tmpDir(), "home dir"), calls = [], out = [];
  let loaded = false, failFirstBootstrap = true;
  const runner = async (args) => {
    calls.push(args.join(" "));
    if (args[0] === "bootout") { const was = loaded; loaded = false; return { code: was ? 0 : 3, stdout: "", stderr: "not loaded" }; }
    if (args[0] === "bootstrap") { if (failFirstBootstrap) { failFirstBootstrap = false; return { code: 5, stdout: "", stderr: "Input/output error" }; } loaded = true; return { code: 0, stdout: "", stderr: "" }; }
    if (args[0] === "print") return loaded ? { code: 0, stdout: "\tstate = running\n\tpid = 4242\n\tlast exit code = 0\n", stderr: "" } : { code: 113, stdout: "", stderr: "" };
    return { code: 1, stdout: "", stderr: "" };
  };
  const cfg = { v: 1, host: "r.example.dev", room: "R".repeat(22), key: "SECRETKEY", deskToken: "SECRETTOKEN" };
  const o = { home, uid: 501, platform: "darwin", env: { PATH: "/usr/bin" }, runner, cfg, node: "/n/node", script: "/s s/bridge.cjs", out: (l) => out.push(l), wait: async () => {}, lockFile: path.join(home, "none.lock") };
  const { plist, log } = bridge.launchPaths(home);
  assert.equal(await bridge.install({ ...o, platform: "linux" }), 1);
  assert.equal(await bridge.install({ ...o, cfg: null }), 2);
  assert.equal(fs.existsSync(plist), false);
  assert.equal(await bridge.install(o), 0);
  assert.ok(fs.existsSync(plist) && fs.existsSync(path.dirname(log)));
  assert.ok(fs.readFileSync(plist, "utf8").includes("<string>/s s/bridge.cjs</string>"));
  assert.deepEqual(calls, [`bootout gui/501/${bridge.LABEL}`, `bootstrap gui/501 ${plist}`, `bootstrap gui/501 ${plist}`]); // retried once
  out.length = 0;
  assert.equal(await bridge.status(o), 0);
  const text = out.join("\n");
  assert.ok(text.includes("r.example.dev") && text.includes("4242") && text.includes(log));
  assert.ok(!text.includes("SECRETKEY") && !text.includes("SECRETTOKEN"));
  out.length = 0;
  assert.equal(await bridge.uninstall(o), 0);
  assert.equal(fs.existsSync(plist), false); assert.equal(loaded, false);
  assert.equal(await bridge.uninstall(o), 0);
  out.length = 0;
  await bridge.status(o);
  assert.ok(out.some((l) => l.includes("설치 안 됨")));
  failFirstBootstrap = false;
  const bad = { ...o, runner: async (a) => (a[0] === "bootstrap" ? { code: 5, stdout: "", stderr: "boom" } : { code: 0, stdout: "", stderr: "" }) };
  assert.equal(await bridge.install(bad), 1);
  fs.rmSync(path.dirname(home), { recursive: true, force: true });
});

test("phone sends: deliver says what went where; appendRemoteSent writes records the desk accepts (0600, trimmed)", async () => {
  const desk = require("../../herdr/mods/inbox/inbox.cjs");
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" }), st = new bridge.State();
  st.add({ agent: "lead-demo", file: "agent", rec: { kind: "verify", link: "", terminal: "t12", po: "main", channel: "c1" } });
  assert.equal(st.last.get("lead-demo").channel, "c1");
  const run = async (args) => {
    if (args[0] === "ls" && args.includes("--label")) return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t3" }] }), stderr: "" };
    if (args[0] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t3", status: "idle" }, { address: "t12", status: "idle" }] }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const a = await bridge.deliver({ agent: "lead-demo", text: "확인 완료" }, st, names, run);
  assert.deepEqual({ ...a.sent, line: undefined }, { to: "lead-demo", po: "main", kind: "verify", text: "확인 완료", line: undefined });
  st.add({ agent: "lead-demo", file: "agent", rec: { kind: "answered" } });
  const d = await bridge.deliver({ agent: "lead-demo", text: "hi" }, st, names, run);
  assert.deepEqual(d.sent, { to: "lead-demo", po: "main", kind: "chat", direct: true, text: "hi", line: "@lead-demo hi" });
  const h = await bridge.deliver({ hub: "main", text: "채널에", lines: ["[file: /x/a.txt]"] }, st, names, run);
  assert.deepEqual(h.sent, { to: "", po: "main", kind: "chat", text: "채널에\n[file: /x/a.txt]", line: "채널에\n[file: /x/a.txt]" });
  const fail = await bridge.deliver({ hub: "main", text: "x" }, st, names, async (args) => (args[0] === "send" ? { code: 1, stdout: "", stderr: "no" } : run(args)));
  assert.equal(fail.ok, false); assert.equal(fail.sent, undefined);

  const dir = tmpDir();
  for (const r of [a, d, h]) assert.ok(bridge.appendRemoteSent(dir, r.sent, 1767225600000));
  assert.equal(bridge.appendRemoteSent(dir, { to: "", po: "", kind: "chat", text: "x", line: "x" }), null);
  const f = path.join(dir, "remote", "sent.jsonl");
  if (process.platform !== "win32") { assert.equal(fs.statSync(f).mode & 0o777, 0o600); assert.equal(fs.statSync(path.dirname(f)).mode & 0o777, 0o700); }
  const got = desk.readRemoteSent(dir);
  assert.equal(got.length, 3);
  assert.deepEqual(got.map((r) => [r.to, r.po, r.kind, !!r.direct]), [["lead-demo", "main", "verify", false], ["lead-demo", "main", "chat", true], ["", "main", "chat", false]]);
  assert.equal(new Set(got.map((r) => r.id)).size, 3);
  const big = { to: "", po: "main", kind: "chat", text: "가".repeat(3000), line: "x" };
  for (let i = 0; i < 40; i++) bridge.appendRemoteSent(dir, big);
  assert.ok(fs.statSync(f).size <= 256 * 1024 + 20000);
  assert.ok(desk.readRemoteSent(dir).length > 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("bridge: configMoved only on a new relay, room or key", () => {
  const a = { v: 1, host: "h", room: "r1", key: "k1", deskToken: "t" };
  assert.equal(bridge.configMoved(a, { ...a }), false);
  assert.equal(bridge.configMoved(a, { ...a, deskToken: "u" }), false);
  assert.equal(bridge.configMoved(a, null), false);
  assert.equal(bridge.configMoved(a, { v: 1 }), false);
  assert.equal(bridge.configMoved(a, { ...a, room: "r2" }), true);
  assert.equal(bridge.configMoved(a, { ...a, key: "k2" }), true);
  assert.equal(bridge.configMoved(a, { ...a, host: "h2" }), true);
});

test("pwa: a 코디네이터 reply pairs with the line it answers (queued lines, <hc> turns)", async () => {
  const { pairSays } = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  const r = (kind, pid, at, body, hc) => ({ kind, pid, at, body, ...(hc ? { hc } : {}) });
  const a = r("me", "p1", 1, "A"), b = r("me", "p1", 2, "B queued"), sa = r("say", "p1", 3, "ansA"), sb = r("say", "p2", 4, "ansB");
  const hc = r("me", "p3", 5, "<hc>", "lead-x"), sh = r("say", "p3", 6, "toLeader"), c = r("me", "p4", 7, "C"), np = r("say", "", 8, "no pid");
  const o = pairSays([a, b, sa, sb, hc, sh, c, np]);
  assert.deepEqual([...o.ans].map(([s, m]) => [s.body, m.body]), [["ansA", "A"], ["ansB", "B queued"]]);
  assert.deepEqual([...o.hcFrom].map(([s, f]) => [s.body, f]), [["toLeader", "lead-x"]]);
  // an interrupted turn (no say) leaves its line unanswered; a later direct answer drops older leftovers of other pids
  const o2 = pairSays([r("me", "q1", 1, "old"), r("me", "q2", 2, "new"), r("say", "q2", 3, "ansNew"), r("say", "q9", 4, "stray")]);
  assert.deepEqual([...o2.ans].map(([s, m]) => [s.body, m.body]), [["ansNew", "new"]]);
});

test("reactions: hub and leader react lines become react records; bad emoji / op dropped", () => {
  const f = { hub: "main" };
  assert.deepEqual(bridge.toRecord(f, JSON.stringify({ ts: "t", kind: "react", pid: "p1", emoji: "👍", op: "add" })),
    { agent: "po:main", file: "po", rec: { ts: "t", kind: "react", hub: "main", pid: "p1", op: "add", emoji: "👍" } });
  assert.equal(bridge.toRecord(f, JSON.stringify({ kind: "react", emoji: "👍", op: "add" })), null); // no pid
  assert.equal(bridge.toRecord(f, JSON.stringify({ kind: "react", pid: "p1", emoji: "ok", op: "add" })), null); // letters are not an emoji
  const a = bridge.toRecord({ agent: "lead-a" }, line({ kind: "react", emoji: "✅", op: "add" }));
  assert.deepEqual(a, { agent: "lead-a", file: "agent", rec: { ts: "2026-01-01T09:00:00Z", kind: "react", op: "add", emoji: "✅" } });
  assert.equal(bridge.toRecord({ agent: "lead-a" }, line({ kind: "react", emoji: "✅", op: "boom" })), null);
});

test("live: liveState gives hubs and watched leaders their status, crew, turn times and step; stepOf only while busy", () => {
  const terms = [
    { address: "t1", name: "po-main", status: "idle" },
    { address: "t2", name: "lead-a", status: "Idle" },
    { address: "t3", name: "w1", parent: "t2", status: "working" },
    { address: "t4", name: "r1", parent: "t3", status: "blocked" },
    { address: "t5", name: "lead-b", status: "working" },
    { address: "t6", name: "other", status: "working" },
    { address: "../x", name: "lead-c", status: "working" },
  ];
  const out = bridge.liveState(terms, { leaders: ["lead-a", "lead-b", "lead-c"], hubs: { main: "t1", "BAD!": "t5" }, turns: { t1: { prompt: 5, stop: 9 } }, steps: { t5: "테스트 실행 중", t2: "숨김" } });
  assert.deepEqual(out, { "po:main": { s: "idle", p: 5, e: 9 }, "lead-a": { s: "idle", crew: "blocked" }, "lead-b": { s: "working", m: "테스트 실행 중" } });
  assert.equal(bridge.stepOf({ status: { state: "working", msg: " 빌드 중 \n" } }), "빌드 중");
  assert.equal(bridge.stepOf({ status: { state: "idle", msg: "빌드 중" } }), "");
  assert.equal(bridge.stepOf(null), "");
});

test("pwa: reaction chips, automatic 👀 / ✅, work labels and step lines", async () => {
  const { reactModel, workLabel, stepLine } = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  assert.equal(workLabel({ s: "idle", crew: "blocked" }), "승인 대기");
  assert.equal(workLabel({ s: "working", crew: "blocked" }), "승인 대기");
  assert.equal(workLabel({ s: "working" }), "작업 중");
  assert.equal(workLabel({ s: "idle", crew: "working" }), "팀원 작업 중");
  assert.equal(workLabel({ s: "idle" }), "");
  assert.equal(workLabel(undefined), "");
  assert.equal(stepLine("Running tests"), "");
  assert.equal(stepLine("테스트 실행\n둘째 줄"), "테스트 실행");
  assert.equal(stepLine("가".repeat(45)), "가".repeat(40) + "…");

  const m1 = { n: 1 }, m2 = { n: 2 }, m3 = { n: 3 };
  const msgs = [{ id: m1, at: 1000, actor: "po:main", pid: "p1" }, { id: m2, at: 5000, actor: "po:main", pid: "p2" }, { id: m2, at: 5000, actor: "lead-a" }, { id: m3, at: 9000, actor: "lead-b" }];
  // the hub reacted 👍 to p1 by pid; lead-a is working on m2 (👀); lead-b's turn ended after m3 (✅); the hub's newest (m2) has a turn that ended
  let o = reactModel(msgs, [{ actor: "po:main", at: 2000, emoji: "👍", op: "add", pid: "p1" }], {}, {
    "po:main": { s: "idle", p: 5500, e: 6000 }, "lead-a": { s: "working", p: 5200, e: 0 }, "lead-b": { s: "idle", p: 9100, e: 9900 } });
  assert.deepEqual(o.chips.get(m1), [{ emoji: "👍", count: 1 }]);
  assert.deepEqual(o.chips.get(m2), [{ emoji: "✅", count: 1, auto: true }, { emoji: "👀", count: 1, auto: true }]);
  assert.deepEqual(o.chips.get(m3), [{ emoji: "✅", count: 1, auto: true }]);
  assert.deepEqual(o.work.get(m2), ["lead-a"]);
  // a turn that began before the message (more than 1 s) says nothing about it; a reply after it ends the automatic emoji
  o = reactModel(msgs, [], { "lead-b": 9500 }, { "lead-a": { s: "working", p: 3000 }, "lead-b": { s: "idle", p: 9100, e: 9900 } });
  assert.equal(o.chips.size, 0);
  // a leader's own react lands on its newest message sent up to 1 s after it, replaces the automatic one, and clear takes it off
  const ra = { actor: "lead-a", at: 4500, emoji: "🙏", op: "add" };
  o = reactModel(msgs, [ra], {}, { "lead-a": { s: "working", p: 5200 } });
  assert.deepEqual(o.chips.get(m2), [{ emoji: "🙏", count: 1 }]);
  assert.equal(o.work.size, 0);
  o = reactModel(msgs, [ra, { actor: "lead-a", at: 6000, op: "clear" }], {}, {});
  assert.equal(o.chips.has(m2), false);
  // two actors with the same emoji count together
  o = reactModel(msgs, [{ actor: "po:main", at: 5100, emoji: "👍", op: "add", pid: "p2" }, { actor: "lead-a", at: 5100, emoji: "👍", op: "add" }], {}, {});
  assert.deepEqual(o.chips.get(m2), [{ emoji: "👍", count: 2 }]);
});

test("live: a busy terminal carries its running subagents (newest first, 2 names, count); done or idle ones none", () => {
  const terms = [{ address: "t1", name: "lead-a", status: "working" }, { address: "t2", name: "lead-b", status: "idle" }];
  const subs = { t1: [
    { id: "a", desc: "오래된 조사", state: "running", started: 1 }, { id: "b", type: "Explore", state: "running", started: 3 },
    { id: "c", desc: "끝난 일", state: "done", started: 4 }, { id: "d", state: "running", started: 2 },
  ], t2: [{ id: "e", desc: "쉬는 중", state: "running", started: 1 }] };
  const out = bridge.liveState(terms, { leaders: ["lead-a", "lead-b"], subs });
  assert.deepEqual(out["lead-a"], { s: "working", u: ["Explore", "서브에이전트"], uc: 3 });
  assert.deepEqual(out["lead-b"], { s: "idle" });
});

test("pwa: subLine names running subagents like the desk's subSummary", async () => {
  const { subLine } = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  assert.equal(subLine({ u: ["가", "나"], uc: 3 }), "서브 3개: 가 · 나 외 1개");
  assert.equal(subLine({ u: ["가"], uc: 1 }), "서브 1개: 가");
  assert.equal(subLine({ s: "working" }), "");
});

test("pwa: untag drops a leader's leading [tag] but keeps Markdown links and other text", async () => {
  const { untag } = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  assert.equal(untag("[lead-x] 네, 됩니다\n- 하나"), "네, 됩니다\n- 하나");
  assert.equal(untag("[lead-x]\n본문"), "본문");
  assert.equal(untag("[링크](https://a.b) 보기"), "[링크](https://a.b) 보기");
  assert.equal(untag("평문 [lead-x]"), "평문 [lead-x]");
  assert.equal(untag(undefined), "");
});

test("pwa: mentionOf picks one known leader, refuses two, ignores unknown names and mail addresses; mentionAt finds the @ being typed", async () => {
  const { mentionOf, mentionAt } = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  const known = ["lead-a", "lead-b"];
  assert.deepEqual(mentionOf("@lead-a 이거 봐줘", known), { agent: "lead-a" });
  assert.deepEqual(mentionOf("이거 @lead-a, 봐줘 @lead-a", known), { agent: "lead-a" });
  assert.deepEqual(mentionOf("@lead-a @lead-b 둘 다", known), { many: ["lead-a", "lead-b"] });
  assert.equal(mentionOf("@lead-zz 누구", known), null);
  assert.equal(mentionOf("x@lead-a", known), null);
  assert.equal(mentionOf("@lead-ab", known), null);
  assert.deepEqual(mentionAt("hi @le", 6), { q: "le", at: 3 });
  assert.deepEqual(mentionAt("@", 1), { q: "", at: 0 });
  assert.equal(mentionAt("a@b", 3), null);
  assert.equal(mentionAt("@lead-a 다음", 10), null);
});

test("reactions of the person: phone ops go to react.jsonl the desk reads; myReacts lays unapplied ops on the desk's list; rx keys", () => {
  const desk = require("../../herdr/mods/inbox/inbox.cjs");
  const dir = tmpDir();
  const a = bridge.appendRemoteReact(dir, { k: "m:r-1", e: "👍", on: true }, 1000);
  const b = bridge.appendRemoteReact(dir, { k: "m:r-1", e: "🎉", on: true }, 900); // an older clock still lands after a
  assert.ok(a && b);
  for (const bad of [{ k: "m:r-1", e: "🤖", on: true }, { k: "", e: "👍", on: true }, { k: "한글", e: "👍", on: true }, { k: "m:r-1", e: "👍", on: "yes" }, null]) assert.equal(bridge.appendRemoteReact(dir, bad), null);
  const ops = desk.readRemoteReact(dir);
  assert.deepEqual(ops.map((o) => [o.k, o.e, o.on]), [["m:r-1", "👍", true], ["m:r-1", "🎉", true]]);
  assert.ok(ops[1].ms > ops[0].ms);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, "remote", "react.jsonl")).mode & 0o777, 0o600);

  // the desk applied up to the first op; the second is laid on top; an op at or below the mark is the desk's already
  const sh = { "inbox.react": [{ k: "m:r-1", e: ["👍"], at: 1 }, { k: "abc", e: ["❤️", "🤖"], at: 1 }], "inbox.reactPhone": ops[0].ms };
  assert.deepEqual(bridge.myReacts(sh, ops), { "m:r-1": ["👍", "🎉"], abc: ["❤️"] });
  assert.deepEqual(bridge.myReacts(sh, [...ops, { ms: ops[1].ms + 1, k: "abc", e: "❤️", on: false }]), { "m:r-1": ["👍", "🎉"] });
  assert.deepEqual(bridge.myReacts(null, []), {});
  const { list, mark } = desk.reactApplyPhone(sh["inbox.react"], ops, sh["inbox.reactPhone"]);
  assert.deepEqual(desk.reactMine(list)["m:r-1"].sort(), ["👍", "🎉"].sort());
  assert.equal(mark, ops[1].ms);

  // rx keys: what the desk's rxKey gives the same timeline entry; printable and short; unknown when the line cannot be placed
  const RX = /^[\x21-\x7e]{1,80}$/, ts = "2026-12-01T10:00:00.000Z";
  const rep = bridge.rxOf({ agent: "lead-a" }, "", { ts, kind: "verify" });
  assert.equal(rep, desk.rxKey({ key: `l|lead-a|${ts}|verify` })); assert.ok(RX.test(rep));
  assert.equal(bridge.rxOf({ agent: "lead-a" }, "", { ts: "x", kind: "verify" }), "");
  const say = JSON.stringify({ ts, kind: "say", text: "네 알겠습니다" }), me = JSON.stringify({ ts, kind: "me", text: "이거 해줘" });
  const ms = Date.parse(ts);
  assert.equal(bridge.rxOf({ hub: "main" }, say, {}), desk.rxKey({ key: `po|${ms}|네 알겠습니다` }));
  assert.equal(bridge.rxOf({ hub: "main" }, me, {}), desk.rxKey({ key: `me|${ms}|이거 해줘` }));
  assert.equal(bridge.rxOf({ hub: "main" }, JSON.stringify({ ts, kind: "me", text: '<hc from="t1 lead-a">hi</hc>' }), {}), "");
  // a typed hub line that is a phone send of the desk's list takes that record's id
  const recs = [{ id: "r-9", po: "main", text: "이거 해줘", line: "이거 해줘", ms: ms - 500 }, { id: "r-8", po: "other", text: "이거 해줘", line: "이거 해줘", ms: ms - 500 }];
  const got = bridge.hubMeRx({ ts, hub: "main", body: "이거 해줘" }, recs);
  assert.ok(got === "" || got === "m:r-9");
  assert.equal(bridge.hubMeRx({ ts, hub: "main", body: "다른 말" }, recs), "");
});

// #374 the Herdroom app's own lines reach the phone without the Herdr desk: every op in react.jsonl above the desk mark, its direct messages
test("app sync: react.jsonl ops (phone and app) laid on the desk list; sent.jsonl app direct messages merged into deskmine", () => {
  const dir = tmpDir(), rd = path.join(dir, "remote");
  const phone = bridge.appendRemoteReact(dir, { k: "m:r-1", e: "👍", on: true }, 1000);
  const w = (name, ls) => fs.writeFileSync(path.join(rd, name), ls.map((o) => (typeof o === "string" ? o : JSON.stringify(o))).join("\n") + "\n");
  const app = (o) => ({ v: 1, src: "app", ...o });
  w("react.jsonl", [JSON.stringify(phone), app({ id: "x-2000-app", ms: 2000, k: "m:r-1", e: "🎉", on: true }), app({ id: "x-2000-app", ms: 2001, k: "m:r-1", e: "❤️", on: true }),
    app({ id: "x-500-app", ms: 500, k: "abc", e: "👍", on: true }), app({ id: "x-2100-app", ms: 2100, k: "abc", e: "🤖", on: true }), app({ id: "x-2200-app", ms: 2200, k: "", e: "👍", on: true }),
    app({ id: "x-2300-app", ms: 2300, v: 2, k: "abc", e: "👍", on: true }), "not json", app({ id: "x-2400-app", ms: 2400, k: "zz", e: "👍", on: true })]);
  assert.ok(phone.ms > 500 && phone.ms < 2000);
  const ops = bridge.fileReacts(dir);
  assert.deepEqual(ops.map((o) => o.id), ["x-500-app", phone.id, "x-2000-app", "x-2400-app"]); // well-formed lines of both, the first of a repeated id, ms order
  assert.equal(bridge.fileReacts(dir), ops); // unchanged file: the cached list
  const sh = { "inbox.react": [{ k: "abc", e: ["❤️"], at: 1 }], "inbox.reactPhone": 900 };
  assert.deepEqual(bridge.myReacts(sh, ops), { abc: ["❤️"], "m:r-1": ["👍", "🎉"], zz: ["👍"] }); // the app op at 500 is the desk's already
  fs.appendFileSync(path.join(rd, "react.jsonl"), JSON.stringify(app({ id: "x-2500-app", ms: 2500, k: "zz", e: "👍", on: false })) + "\n");
  assert.deepEqual(bridge.myReacts(sh, bridge.fileReacts(dir)), { abc: ["❤️"], "m:r-1": ["👍", "🎉"] }); // a changed file is read again

  // app ON at t1, then the phone OFF with an older clock: the phone op lands after the app's (the file's newest ms), and a fresh bridge (nothing in
  // memory, the desk off) still shows OFF
  const d2 = tmpDir();
  fs.mkdirSync(path.join(d2, "remote"));
  fs.writeFileSync(path.join(d2, "remote", "react.jsonl"), JSON.stringify(app({ id: "x-900000-app", ms: 900000, k: "m:r-2", e: "👍", on: true })) + "\n");
  const off = bridge.appendRemoteReact(d2, { k: "m:r-2", e: "👍", on: false }, 5000);
  assert.equal(off.ms, 900001);
  assert.deepEqual(bridge.myReacts({}, bridge.fileReacts(d2)), {});

  bridge.appendRemoteSent(dir, { text: "폰에서", line: "@lead-a 폰에서", to: "lead-a", kind: "chat", direct: true }, 1500);
  fs.appendFileSync(path.join(rd, "sent.jsonl"), [
    app({ id: "r-app-3000-1", ts: "x", ms: 3000, text: " 앱에서\u0007\r\n", line: "@lead-a 앱에서", to: "lead-a", po: "main", kind: "chat", direct: true }),
    app({ id: "r-app-3000-1", ms: 3050, text: "같은 id 둘째", to: "lead-a", direct: true }), app({ id: "r-app-3060-9", ms: 3060, text: "\u0001 ", to: "lead-a", direct: true }),
    app({ id: "r-app-3100-2", ms: 3100, text: "채널 글", line: "채널 글", to: "", po: "main", kind: "chat" }),
    app({ id: "r-app-3200-3", ms: 3200, text: "bad to", to: "../x", direct: true }), app({ id: "bad id!", ms: 3300, text: "x", to: "lead-a", direct: true }),
    app({ id: "r-app-3400-4", ms: "3400", text: "x", to: "lead-a", direct: true }), app({ id: "r-app-3500-5", ms: 3500, text: "x".repeat(5000), to: "lead-b", po: "BAD", direct: true }),
    app({ id: "100-1", ms: 3600, text: "같은 id", to: "lead-a", direct: true }),
  ].map((o) => JSON.stringify(o)).join("\n") + "\n");
  const dm = bridge.appDirect(dir);
  assert.deepEqual(dm.map((x) => x.id), ["r-app-3000-1", "r-app-3500-5", "100-1"]);
  assert.deepEqual(dm[0], { id: "r-app-3000-1", ms: 3000, text: "앱에서", to: "lead-a", po: "main", status: "sent" });
  assert.equal(dm[1].text.length, 4000); assert.equal(dm[1].po, "");
  const desk = { "inbox.chat": [{ id: "100-1", ms: 100, direct: true, to: "lead-b", text: "데스크", status: "sent" }, { id: "4000-1", ms: 4000, direct: true, to: "lead-a", text: "나중", status: "failed" }] };
  assert.deepEqual(bridge.directAll(desk, dm).map((x) => [x.id, x.text.slice(0, 3)]), [["100-1", "데스크"], ["r-app-3000-1", "앱에서"], ["r-app-3500-5", "xxx"], ["4000-1", "나중"]]);
  assert.deepEqual(bridge.directAll(desk, dm, 2).map((x) => x.id), ["r-app-3500-5", "4000-1"]);
  assert.deepEqual(bridge.directAll({}, []), []);
  assert.deepEqual(bridge.appDirect(tmpDir()), []);
});

// #289: the desk conversation-mode helpers ported to the phone (chat.js) give the same answers as the desk's (inbox.cjs)
test("chat: desk parity for pills, 답 buttons, 코디네이터 추천, notices and run folds", async () => {
  const c = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  const d = require("../../herdr/mods/inbox/inbox.cjs");
  const label = (n) => ({ "lead-mobile": "모바일", "lead-ui": "화면" })[n] ?? n;
  const names = ["lead-mobile", "lead-ui"];
  const links = ["https://github.com/acme/app/issues/3", "https://github.com/acme/app/pull/9", "https://github.com/acme/lib/issues/1"];
  assert.equal(c.pillRepo(links), d.pillRepo(links));
  assert.equal(c.pillRepo(links), "acme/app");
  assert.deepEqual(c.pillRepos(links), d.pillRepos(links));
  assert.equal(c.PILL_BOT, d.PILL_BOT);
  const ctx = { names, repo: "acme/app", repos: ["acme/app", "acme/lib"], label };
  const lines = [
    "@lead-mobile 확인해 줘, @here 도", "#123 고쳤고 커밋 a1b2c3d4 에 넣었습니다", "브랜치 feature/289-mobile-remote-2 로 v1.2.3 배포",
    "lead-ui 가 t1ab 에서 작업", "`이미 코드` 와 [#5](https://github.com/acme/app/issues/5) 는 그대로", "acme/lib#7 그리고 https://x.y/#12 링크",
    "deadbeef 는 숫자가 없어 그대로, 1234567 도", "", "@lead-unknown 은 모름",
  ];
  for (const l of lines) {
    assert.equal(c.mentionPills(l, names, label), d.mentionPills(l, names, label), l);
    assert.deepEqual(c.chatPills(l, ctx), d.chatPills(l, ctx), l);
    assert.deepEqual(c.chatPills(c.mentionPills(l, names, label), ctx), d.chatPills(d.mentionPills(l, names, label), ctx), l);
  }
  assert.match(c.chatPills("#123 고침", ctx).s, /\[#123\]\(https:\/\/github\.com\/acme\/app\/issues\/123\)/);
  assert.match(c.mentionPills("@lead-mobile 봐 줘", names, label), /모바일/);

  const bodies = [
    "어떻게 할까요?\n답: \"1안 선택\" 또는 \"보류\"\n추천: 1안 선택", "결정 필요\n- \"예\" / \"아니오\"\n추천: 아니오 (안전)", "그냥 질문입니다", "",
    "1안: 빠르게\n2안: 안전하게\n추천: 2안",
  ];
  for (const b of bodies) assert.deepEqual(c.decisionHints(b), d.decisionHints(b), b);

  const ents = [
    { who: "po", ms: 20, text: "2안 추천합니다", to: "lead-mobile" },
    { who: "po", ms: 30, text: "1안은 추천하지 않습니다", about: "lead-mobile" },
    { who: "po", ms: 25, text: "3안 추천", about: "lead-ui" },
    { who: "po", ms: 5, text: "1안 추천 (예전)" },
    { who: "po", ms: 40, text: "1안이 좋겠어요 추천" },
  ];
  for (const only of [false, true]) for (const lead of ["lead-mobile", "lead-ui"]) for (const ms of [0, 10, 26])
    assert.equal(c.poRecommend(ents, lead, ms, [1, 2, 3], only), d.poRecommend(ents, lead, ms, [1, 2, 3], only), `${lead} ${ms} ${only}`);

  const its = [{ title: "[t1ab] 작업 시작: 모바일 앱", body: "x" }, { title: "시작", body: "## 계획\n- **첫째** `a`\n둘째" }, { title: "", body: "```\ncode\n```\n본문" }, {}];
  for (const it of its) for (const w of ["시작", "재개", "중단"]) assert.equal(c.noticeText("모바일", w, it), d.noticeText("모바일", w, it));
  assert.equal(c.noticeText("모바일", "시작", { title: "시작", body: "## 계획\n둘째" }), "모바일 · 시작 · 계획");

  const L = (k, kind, ms, extra = {}) => ({ key: k, who: "l:lead-mobile", leader: "lead-mobile", ms, it: { kind }, ...extra });
  const rows = [L("a", "start", 1), L("b", "resume", 2), L("c", "done", 3), L("d", "stop", 4), { key: "m", who: "me", ms: 5 },
    L("e", "start", 6), L("f", "decision", 7, { waiting: "decision" }), L("g", "done", 8), L("h", "resume", 9)];
  for (const open of [() => false, (k) => k === "fold|lead-mobile|a"]) {
    const a = c.foldRuns(rows, open), b = d.foldRuns(rows, open);
    assert.deepEqual(a.map((e) => e.key), b.map((e) => e.key));
    assert.deepEqual(a.filter((e) => e.who === "fold"), b.filter((e) => e.who === "fold"));
  }
  const f = c.foldRuns(rows).find((e) => e.who === "fold");
  assert.equal(c.foldLabel(f.n, f.m), "작업 1개 · 중간 메시지 3개");
  for (const [n, m] of [[0, 0], [2, 0], [0, 3], [1, 1]]) assert.equal(c.foldLabel(n, m), d.foldLabel(n, m));
});

// ---- #289: the desk's conversation-mode controls on the phone ----
// A fake `hc`: the hub "main" is t3, the leader lead-a reported t12; statuses / screen / get answers are set per test. Every call is kept.
const fakeHc = (o = {}) => {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "ls" && args.includes("--label")) return { code: 0, stdout: JSON.stringify({ terminals: args.some((a) => a.endsWith("=main")) ? [{ address: "t3" }] : [] }), stderr: "" };
    if (args[0] === "ls") { const s = typeof o.status === "function" ? o.status(calls) : o.status ?? {}; return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t3", status: s.t3 ?? "idle" }, { address: "t12", name: "lead-a", status: s.t12 ?? "idle" }] }), stderr: "" }; }
    if (args[0] === "read") return { code: o.readCode ?? 0, stdout: typeof o.screen === "function" ? o.screen(calls) : o.screen ?? "", stderr: "" };
    if (args[0] === "get") return { code: 0, stdout: JSON.stringify(o.get ?? { state: "live", exit_code: null, status: { state: "working" } }), stderr: "" };
    if (args[0] === "send") return { code: 0, stdout: JSON.stringify(o.sent ?? {}), stderr: "" };
    return { code: o.keysCode ?? 0, stdout: "{}", stderr: "" };
  };
  return { run, calls, keys: () => calls.filter((a) => a[0] === "keys") };
};
const leadState = () => { const st = new bridge.State(); st.add({ agent: "lead-a", file: "agent", rec: { kind: "start", terminal: "t12" } }); return st; };
const QUESTION = "\x1b[1mBash command\x1b[0m\n  rm x\n Do you want to proceed?\n ❯ 1. Yes\n   2. No, and tell Claude what to do differently (esc)\n\n Esc to cancel\n";

test("phone controls: screen reads are ANSI-free and capped; terminals only by hub label or a leader's report", async () => {
  assert.equal(bridge.stripAnsi("a\x1b[31mred\x1b[0m\x1b]0;title\x07!"), "ared!");
  assert.deepEqual(bridge.screenLines("x\x1b[1my\n\x07z\n\n\n"), ["xy", "z"]);
  const long = bridge.screenLines(Array.from({ length: 100 }, (_, i) => `${i} ${"가".repeat(400)}`).join("\n"));
  assert.ok(long.length <= 40 && long.every((l) => l.length <= 300) && Buffer.byteLength(long.join("\n")) <= 16 * 1024);
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" }), st = leadState(), hc = fakeHc({ screen: "hello\x1b[0m\nworld\n" });
  assert.deepEqual(await bridge.phoneScreen({ hub: "main" }, st, names, hc.run), { ok: true, lines: ["hello", "world"], who: "코디네이터", status: "idle" });
  assert.equal((await bridge.phoneScreen({ agent: "lead-a" }, st, names, hc.run)).who, "lead-a 워커");
  assert.deepEqual(hc.calls.filter((a) => a[0] === "read").map((a) => a[1]), ["t3", "t12"]);
  assert.equal((await bridge.phoneScreen({ hub: "other" }, st, names, hc.run)).ok, false); // no hub terminal with that label
  assert.equal((await bridge.phoneScreen({ hub: "../x" }, st, names, hc.run)).msg, "알 수 없는 채널");
  assert.equal((await bridge.phoneScreen({ agent: "lead-none" }, st, names, hc.run)).ok, false);
  assert.equal((await bridge.phoneScreen({ agent: "t3" }, st, names, hc.run)).ok, false); // an address is never taken from the phone
  assert.equal(hc.keys().length, 0);
});

test("phone controls: 멈추기 is one Esc to a working 코디네이터, locked against a double press, refused otherwise", async () => {
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" }), st = leadState(), locks = new Map();
  let hc = fakeHc();
  // #324: a leader too (from its own conversation), on its own terminal and lock, named in the answer
  let r = await bridge.phoneStop({ agent: "lead-a" }, st, names, hc.run, 1000, locks);
  assert.deepEqual([r.ok, r.msg], [true, "lead-a 워커에 Esc를 보냈습니다. 멈추는 데 잠시 걸릴 수 있습니다."]);
  assert.deepEqual(hc.keys(), [["keys", "t12", "esc"]]);
  assert.equal((await bridge.phoneStop({ agent: "lead-zz" }, st, names, hc.run, 1000, locks)).ok, false); // no such leader terminal
  assert.equal((await bridge.phoneStop({ agent: "../x" }, st, names, hc.run, 1000, locks)).ok, false);
  assert.match((await bridge.phoneStop({ agent: "lead-a" }, st, names, fakeHc({ get: { state: "live", exit_code: null, status: { state: "idle" } } }).run, 9000, new Map())).msg, /^lead-a 워커가 일하는 중이 아니라/);
  hc = fakeHc();
  r = await bridge.phoneStop({ hub: "main" }, st, names, hc.run, 1000, locks);
  assert.equal(r.ok, true);
  assert.deepEqual(hc.keys(), [["keys", "t3", "esc"]]);
  assert.match((await bridge.phoneStop({ hub: "main" }, st, names, hc.run, 2000, locks)).msg, /방금 Esc/);
  assert.equal(hc.keys().length, 1);
  hc = fakeHc({ get: { state: "live", exit_code: null, status: { state: "blocked" } } });
  r = await bridge.phoneStop({ hub: "main" }, st, names, hc.run, 10000, locks);
  assert.match(r.msg, /질문 중/);
  assert.equal(locks.has("t3"), false); // a refusal gives the lock back
  hc = fakeHc({ get: { state: "live", exit_code: null, status: { state: "idle" } } });
  assert.match((await bridge.phoneStop({ hub: "main" }, st, names, hc.run, 20000, locks)).msg, /일하는 중이 아니라/);
  assert.equal(hc.keys().length, 0);
});

test("phone controls: question panel and its keys -- blocked 코디네이터 only, same question (sig) before the key", async () => {
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" }), st = leadState();
  let hc = fakeHc({ status: { t3: "idle" }, screen: QUESTION });
  assert.equal((await bridge.phonePrompt({ hub: "main" }, st, names, hc.run)).off, true);
  hc = fakeHc({ status: { t3: "blocked" }, screen: QUESTION });
  const p = await bridge.phonePrompt({ hub: "main" }, st, names, hc.run);
  assert.equal(p.ok, true);
  assert.deepEqual(p.options.map((o) => [o.key, o.on]), [["1", true], ["2", false]]);
  assert.ok(p.sig.includes("1. Yes") && p.lines.every((l) => !l.includes("\x1b")));
  assert.equal((await bridge.phonePrompt({ agent: "lead-a" }, st, names, hc.run)).ok, false); // hubs only, like the desk
  // bad key / no sig / other hub: nothing pressed
  assert.equal((await bridge.phonePkey({ hub: "main", key: "9", sig: p.sig }, st, names, hc.run)).ok, false);
  assert.equal((await bridge.phonePkey({ hub: "main", key: "ctrl+c", sig: p.sig }, st, names, hc.run)).ok, false);
  assert.equal((await bridge.phonePkey({ hub: "main", key: "1" }, st, names, hc.run)).ok, false);
  assert.equal(hc.keys().length, 0);
  let r = await bridge.phonePkey({ hub: "main", key: "1", sig: p.sig }, st, names, hc.run);
  assert.equal(r.ok, true);
  assert.deepEqual(hc.keys(), [["keys", "t3", "1"]]);
  // the question changed since the panel was read
  hc = fakeHc({ status: { t3: "blocked" }, screen: QUESTION.replace("rm x", "rm y") });
  r = await bridge.phonePkey({ hub: "main", key: "enter", sig: p.sig }, st, names, hc.run);
  assert.equal(r.changed, true);
  // no longer blocked, before or right after the screen read
  hc = fakeHc({ status: { t3: "working" }, screen: QUESTION });
  assert.equal((await bridge.phonePkey({ hub: "main", key: "esc", sig: p.sig }, st, names, hc.run)).off, true);
  hc = fakeHc({ status: (calls) => ({ t3: calls.some((a) => a[0] === "read") ? "working" : "blocked" }), screen: QUESTION });
  assert.equal((await bridge.phonePkey({ hub: "main", key: "esc", sig: p.sig }, st, names, hc.run)).off, true);
  assert.equal(hc.keys().length, 0);
});

test("phone controls: Enter 누르기 -- deliver flags a pasted line that did not start; Enter only while it is still in the input box", async () => {
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" }), st = leadState();
  let hc = fakeHc({ sent: { started: false }, screen: "│ > @lead-a 다음 단계 진행해 │\n" });
  const res = await bridge.deliver({ agent: "lead-a", text: "다음 단계 진행해" }, st, names, hc.run);
  assert.equal(res.noenter, true);
  assert.equal(res.addr, "t12");
  hc = fakeHc({ sent: { started: false }, screen: "" });
  assert.equal((await bridge.deliver({ agent: "lead-a", text: "다음 단계 진행해" }, st, names, hc.run)).noenter, undefined); // queued: counts as sent
  const refs = new Map();
  bridge.rememberEnter(refs, "m1", res, 1000);
  bridge.rememberEnter(refs, "../x", res, 1000);
  bridge.rememberEnter(refs, "m2", { ok: false }, 1000);
  assert.deepEqual([...refs.keys()], ["m1"]);
  const ref = refs.get("m1");
  hc = fakeHc({ screen: "│ > @lead-a 다음 단계 진행해 │\n" });
  assert.match((await bridge.phoneEnter(ref, hc.run, 1000 + 11 * 60 * 1000)).msg, /오래되어/);
  assert.equal((await bridge.phoneEnter(null, hc.run, 1000)).ok, false);
  assert.equal(hc.keys().length, 0);
  let r = await bridge.phoneEnter(ref, hc.run, 2000);
  assert.equal(r.ok, true);
  assert.deepEqual(hc.keys(), [["keys", "t12", "enter"]]);
  hc = fakeHc({ screen: "> \n" });
  r = await bridge.phoneEnter(ref, hc.run, 2000);
  assert.equal(r.gone, true);
  hc = fakeHc({ status: { t12: "blocked" }, screen: "│ > @lead-a 다음 단계 진행해 │\n" });
  assert.match((await bridge.phoneEnter(ref, hc.run, 2000)).msg, /질문 중/);
  hc = fakeHc({ status: (calls) => ({ t12: calls.some((a) => a[0] === "read") ? "blocked" : "idle" }), screen: "│ > @lead-a 다음 단계 진행해 │\n" });
  assert.match((await bridge.phoneEnter(ref, hc.run, 2000)).msg, /질문 중/);
  assert.equal(hc.keys().length, 0);
});

test("phone controls: 이전 기록 더 보기 pages backward through one inbox file, bounded, by name only", () => {
  const dir = tmpDir();
  const lines = Array.from({ length: 100 }, (_, i) => JSON.stringify({ v: 1, ts: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), leader: "lead-a", terminal: "t12", kind: "decision", title: `t${i}`, body: `b${i}` }));
  fs.writeFileSync(path.join(dir, "lead-a.jsonl"), lines.join("\n") + "\nnot json\n");
  let r = bridge.olderOf(dir, { agent: "lead-a" });
  assert.equal(r.ok, true);
  assert.equal(r.list.length, 40);
  assert.deepEqual([r.list[0].rec.title, r.list.at(-1).rec.title], ["t60", "t99"]);
  assert.ok(r.next > 0);
  const r2 = bridge.olderOf(dir, { agent: "lead-a", off: r.next });
  assert.deepEqual([r2.list[0].rec.title, r2.list.at(-1).rec.title], ["t20", "t59"]);
  const r3 = bridge.olderOf(dir, { agent: "lead-a", off: r2.next });
  assert.equal(r3.list.length, 20);
  assert.equal(r3.next, 0);
  // before: only records at or before that time
  r = bridge.olderOf(dir, { agent: "lead-a", before: Date.UTC(2026, 0, 1, 0, 9) });
  assert.deepEqual(r.list.map((x) => x.rec.title), Array.from({ length: 10 }, (_, i) => `t${i}`));
  assert.equal(bridge.olderOf(dir, { agent: "../lead-a" }).ok, false);
  assert.equal(bridge.olderOf(dir, { hub: "../x" }).ok, false);
  assert.equal(bridge.olderOf(dir, { agent: "lead-none" }).ok, false);
  fs.mkdirSync(path.join(dir, "po"));
  fs.writeFileSync(path.join(dir, "po", "main.jsonl"), JSON.stringify({ ts: "2026-01-01T00:00:00Z", kind: "say", text: "안녕" }) + "\n");
  assert.equal(bridge.olderOf(dir, { hub: "main" }).list[0].rec.body, "안녕");
  // a byte cap per call
  r = bridge.readOlder(path.join(dir, "lead-a.jsonl"), { agent: "lead-a" }, { max: 300 });
  assert.ok(r.list.length >= 1 && r.list.length < 5 && r.next > 0);
});

test("phone controls: 사진 보기 sends one picture of the desk's picture folder only, sniffed and capped, in parts", () => {
  const root = tmpDir(), img = path.join(root, "data", "inbox", "img");
  fs.mkdirSync(img, { recursive: true });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200 * 1024, 7)]);
  fs.writeFileSync(path.join(img, "a.png"), png);
  fs.writeFileSync(path.join(img, "fake.png"), "not a picture at all");
  fs.writeFileSync(path.join(root, "secret.png"), png);
  fs.symlinkSync(path.join(root, "secret.png"), path.join(img, "link.png"));
  const r = bridge.readImage("a.png", root);
  assert.equal(r.ok, true);
  assert.equal(r.mime, "image/png");
  for (const bad of ["../secret.png", "x/a.png", ".hidden.png", "a.txt", "", "link.png", "fake.png", "none.png"]) assert.equal(bridge.readImage(bad, root).ok, false, bad);
  const frames = bridge.imageFrames("q1", "a.png", root);
  assert.equal(frames.length, Math.ceil(png.length / (72 * 1024)));
  assert.ok(frames.every((f, i) => f.t === "imgpart" && f.id === "q1" && f.ok && f.i === i && f.n === frames.length));
  assert.ok(frames.every((f) => f.data.length <= 100 * 1024));
  assert.deepEqual(Buffer.concat(frames.map((f) => Buffer.from(f.data, "base64"))), png);
  assert.deepEqual(bridge.imageFrames("q2", "../secret.png", root), [{ t: "imgpart", id: "q2", ok: false, msg: "보낼 수 없는 사진입니다" }]);
  fs.writeFileSync(path.join(img, "big.png"), Buffer.concat([png.subarray(0, 8), Buffer.alloc(5 * 1024 * 1024 + 1)]));
  assert.match(bridge.readImage("big.png", root).msg, /5MB/);
  // a hub img record names only pictures of that folder
  const prev = process.env.HERDR_APP_HOME; process.env.HERDR_APP_HOME = root;
  try {
    const rec = bridge.toRecord({ hub: "main" }, JSON.stringify({ kind: "img", pid: "p1", imgs: [path.join(img, "a.png"), "/etc/x.png", path.join(img, "b.jpg")] })).rec;
    assert.equal(rec.n, 3);
    assert.deepEqual(rec.imgs, ["a.png", "b.jpg"]);
  } finally { if (prev === undefined) delete process.env.HERDR_APP_HOME; else process.env.HERDR_APP_HOME = prev; }
});

test("pwa: the controls keep only checked fields (screen, question panel, picture parts, Enter 누르기)", async () => {
  const c = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  const s = c.cleanScreen({ ok: true, lines: [1, "a".repeat(500), ...Array(100).fill("x")], who: { x: 1 }, status: "idle" });
  assert.equal(s.lines.length, 60);
  assert.equal(s.who, "");
  assert.equal(c.cleanScreen(null).ok, false);
  const p = c.cleanPrompt({ ok: true, options: [{ key: "1", label: "Yes", on: true }, { key: "9", label: "x" }, { key: "<b>", label: "y" }, null, { key: 2, label: "L".repeat(200) }], sig: "s", tabs: 5 });
  assert.deepEqual(p.options.map((o) => o.key), ["1", "2"]);
  assert.equal(p.options[1].label.length, 80);
  assert.equal(p.tabs, "");
  assert.equal(c.optionText({ key: "2", label: "L".repeat(40) }), `2. ${"L".repeat(31)}…`);
  assert.ok(c.PROMPT_KEYS.test("esc") && !c.PROMPT_KEYS.test("9") && !c.PROMPT_KEYS.test("ctrl+c"));
  assert.equal(c.imgNameOf("/Users/x/.config/herdr-app/data/inbox/img/20260101-a.png"), "20260101-a.png");
  for (const bad of ["/tmp/a.png", "/x/data/inbox/img/sub/a.png", "/x/data/inbox/img/a.txt", "/x/data/inbox/img/..a.png", "/x/data/inbox/img/a b.png"]) assert.equal(c.imgNameOf(bad), "", bad);
  const acc = {};
  assert.equal(c.imgPart(acc, { ok: true, i: 0, n: 2, mime: "image/png", data: "AA" }), null);
  assert.equal(c.imgPart(acc, { ok: true, i: 0, n: 2, mime: "image/png", data: "BB" }), null); // a repeat part changes nothing
  assert.deepEqual(c.imgPart(acc, { ok: true, i: 1, n: 2, mime: "image/png", data: "CC" }), { ok: true, mime: "image/png", parts: ["AA", "CC"] });
  assert.equal(c.imgPart({}, { ok: true, i: 0, n: 1, mime: "text/html", data: "x" }).ok, false);
  assert.equal(c.imgPart({}, { ok: true, i: 0, n: 500, mime: "image/png", data: "x" }).ok, false);
  assert.equal(c.imgPart({}, { ok: false, msg: "없음" }).msg, "없음");
  const now = 1e6;
  assert.equal(c.enterable({ id: "m1", noenter: true, at: now - 1000 }, now), true);
  assert.equal(c.enterable({ id: "m1", noenter: true, at: now - c.ENTER_TTL_MS }, now), false);
  assert.equal(c.enterable({ id: "m1", noenter: true, failed: true, at: now }, now), false);
  assert.equal(c.enterable({ id: "m1", at: now }, now), false);
});

test("pwa: 터미널 쓰기 helpers (check, frame, key bar, ack)", async () => {
  const c = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  // text: always with Enter, line breaks made \n, at most 2000 code points, no control characters but \n
  assert.deepEqual(c.twriteMsg({ hub: "main" }, "i1", { text: "ls\r\n-la\rx" }), { m: { t: "twrite", id: "i1", hub: "main", text: "ls\n-la\nx", submit: true } });
  assert.deepEqual(c.twriteMsg({ agent: "lead-a" }, "i2", { text: "안녕" }).m, { t: "twrite", id: "i2", agent: "lead-a", text: "안녕", submit: true });
  assert.equal(c.twriteCheck(""), "보낼 글이 없습니다");
  assert.equal(c.twriteCheck(null), "보낼 글이 없습니다");
  assert.equal(c.twriteCheck("a\nb"), "");
  assert.equal(c.twriteCheck("😀".repeat(2000)), ""); // code points, not UTF-16 units
  assert.match(c.twriteCheck("a".repeat(2001)), /2000자까지/);
  for (const bad of ["a\tb", "a\x1bb", "a\x00", "a\x7f", "a\u0085"]) assert.match(c.twriteCheck(bad), /제어 문자/, JSON.stringify(bad));
  assert.match(c.twriteMsg({ hub: "main" }, "i3", { text: "a\tb" }).error, /제어 문자/);
  assert.equal(c.twriteMsg({ hub: "main" }, "i3", { text: "" }).error, "보낼 글이 없습니다");
  // keys: only the bar's names, no submit
  assert.deepEqual(c.twriteMsg({ hub: "main" }, "k1", { key: "ctrl-c" }), { m: { t: "twrite", id: "k1", hub: "main", key: "ctrl-c" } });
  assert.equal(c.twriteMsg({ agent: "lead-a" }, "k2", { key: "ctrl+c" }).error, "알 수 없는 키");
  assert.equal(c.twriteMsg({ agent: "lead-a" }, "k3", { key: "0" }).error, "알 수 없는 키");
  // exactly one of text / key, exactly one of hub / agent, an id
  assert.ok(c.twriteMsg({ hub: "main" }, "x", { text: "a", key: "esc" }).error);
  assert.ok(c.twriteMsg({ hub: "main" }, "x", {}).error);
  assert.ok(c.twriteMsg({ hub: "main", agent: "lead-a" }, "x", { key: "esc" }).error);
  assert.ok(c.twriteMsg({}, "x", { key: "esc" }).error);
  assert.ok(c.twriteMsg(null, "x", { key: "esc" }).error);
  assert.ok(c.twriteMsg({ hub: "main" }, "", { key: "esc" }).error);
  assert.deepEqual([...c.TWRITE_KEYS], ["enter", "esc", "tab", "backspace", "left", "up", "down", "right", "ctrl-c", "ctrl-d", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  assert.deepEqual(c.TWRITE_KEYBAR.filter((k) => k.confirm).map((k) => k.label), ["Ctrl+C", "Ctrl+D"]);
  assert.deepEqual(c.TWRITE_KEYBAR.slice(0, 8).map((k) => k.label), ["Enter", "Esc", "Tab", "⌫", "←", "↑", "↓", "→"]);
  // ack: lines only when an array, cut like a screen read; msg cut; nosubmit kept
  const a = c.cleanTwriteAck({ ok: true, msg: "보냈습니다", lines: [1, "a".repeat(500), ...Array(100).fill("x")] });
  assert.equal(a.ok, true); assert.equal(a.lines.length, 60); assert.equal(a.lines.at(-1), "x");
  assert.equal(c.cleanTwriteAck({ ok: true, msg: "화면은 읽지 못했습니다" }).lines, null);
  const n = c.cleanTwriteAck({ ok: false, nosubmit: true, msg: "m".repeat(300), lines: "x" });
  assert.deepEqual([n.ok, n.nosubmit, n.msg.length, n.lines], [false, true, 200, null]);
  assert.equal(c.cleanTwriteAck(null).ok, false);
  // the bridge accepts every key the bar sends (its own list)
  if (bridge.TWRITE_KEYS) for (const k of c.TWRITE_KEYS) assert.ok(bridge.TWRITE_KEYS.has(k), k);
});

test("pwa: main screen helpers (tabs, shortcuts, new-message line, activity, search)", async () => {
  const c = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  assert.ok(c.isTab("home") && c.isTab("search") && !c.isTab("chan") && !c.isTab("lead"));
  const sc = c.shortcuts({ wait: 2, unread: 120, drafts: 0 });
  assert.deepEqual(sc.map((x) => x.k), ["wait", "unread"]);
  assert.equal(sc[1].sub, "99+개");
  assert.equal(c.shortcuts({ wait: 0, unread: 0, drafts: 1 }).find((x) => x.k === "wait").sub, "없음");
  assert.ok(c.shortcuts({ wait: 0, unread: 0, drafts: 1 }).some((x) => x.k === "draft"));
  const items = [{ at: 1 }, { at: 2, mine: true }, { at: 3 }, { at: 4 }];
  assert.deepEqual(c.firstUnread(items, 1), { at: 2, n: 2 }); // at is the row index
  assert.deepEqual(c.firstUnread(items, 9), { at: -1, n: 0 });
  const act = [{ open: true, kind: "decision" }, { kind: "done" }, { po: true, kind: "done" }, { unread: true, kind: "note" }];
  assert.equal(c.activityPick(act, "all").length, 4);
  assert.equal(c.activityPick(act, "wait").length, 1);
  assert.equal(c.activityPick(act, "report").length, 2);
  assert.equal(c.activityPick(act, "po").length, 1);
  assert.equal(c.activityPick(act, "unread").length, 1);
  // #324 멘션: newest first; the leader's newest report after each line; states; unread against the thread's read mark
  assert.ok(c.ACT_FILTERS.some(([k]) => k === "mention"));
  const sent = [{ at: 10, to: "lead-a", text: "one" }, { at: 30, to: "lead-a", text: "two" }, { at: 20, to: "lead-b", text: "b" },
    { at: 40, to: "lead-c", text: "x", failed: true }, { at: 50, to: "lead-d", text: "y", pending: true }, { at: 5, to: "lead-e", text: "z" }, { at: 6, text: "no leader" }];
  const replies = new Map([["lead-a", [{ at: 25, body: "r1" }, { at: 15, body: "r0" }]], ["lead-c", [{ at: 45, body: "late" }]]]);
  const mr = c.mentionRows(sent, replies, { "lead-b": "working", "lead-e": "idle" }, new Map([["lead-a", 20]]));
  assert.deepEqual(mr.map((x) => x.at), [50, 40, 30, 20, 10, 5]);
  assert.deepEqual(mr.map((x) => x.state), ["sending", "failed", "none", "wait", "reply", "none"]);
  assert.equal(mr[4].reply.body, "r1"); // the newest after it, not the first
  assert.equal(mr[2].reply, null); // nothing after 30
  assert.equal(mr[1].reply, null); // a failed line has no reply
  assert.ok(mr[4].unread && !mr[3].unread);
  assert.equal(c.mentionRows(sent, replies, {}, new Map([["lead-a", 30]]))[4].unread, false);
  assert.equal(c.mentionRows(sent, undefined, undefined, undefined, 2).length, 2);
  assert.equal(c.searchWords("  A b c d e f g h i j ").length, 8);
  const docs = [{ text: "Build failed on CI", at: 1 }, { text: "ci build ok", at: 5 }, { text: "other", at: 9 }];
  assert.deepEqual(c.searchHits(docs, "build CI").map((x) => x.at), [5, 1]);
  assert.equal(c.searchHits(docs, "").length, 0);
  assert.equal(c.searchHits(docs, "build", 1).length, 1);
  const parts = c.hitParts("Hello world foo bar", "WORLD bar");
  assert.equal(parts.map((p) => p[0]).join(""), "Hello world foo bar");
  assert.deepEqual(parts.filter((p) => p[1]).map((p) => p[0]), ["world", "bar"]);
  assert.ok(c.hitParts("x".repeat(300) + " needle", "needle")[0][0].startsWith("…"));
});

test("#327 usageInfo: the desk's usage file as rows, stale or missing as none", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  try {
    assert.deepEqual(bridge.usageInfo(home), [{ name: "Claude", selected: true, state: "none", rows: null }]);
    fs.mkdirSync(path.join(home, ".claude"));
    const now = Date.parse("2026-12-09T03:00:00Z"), reset = "2026-12-09T05:00:00Z";
    fs.writeFileSync(path.join(home, ".claude", "usage-limits.json"), JSON.stringify({ updatedAt: "2026-12-09T02:58:00Z",
      limits: [{ kind: "five_hour", percentUsed: 54.4, resetsAt: reset }, { kind: "seven_day", percentUsed: 34 }] }));
    assert.deepEqual(bridge.usageInfo(home, now), [{ name: "Claude", selected: true, state: "ok",
      rows: [{ label: "5h", percent: 54, resetsAt: Date.parse(reset) }, { label: "7d", percent: 34, resetsAt: 0 }] }]);
    assert.equal(bridge.usageInfo(home, now + 11 * 60000)[0].state, "none");
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("usage panel: usageInfo adds the detail (plan, account, models, extra) but no token, and a 7d-only file shows 5h as 0%", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  try {
    fs.mkdirSync(path.join(home, ".claude"));
    const now = Date.parse("2026-12-17T03:00:00Z"), reset = "2026-12-21T13:00:00.000Z";
    fs.writeFileSync(path.join(home, ".claude", "usage-limits.json"), JSON.stringify({ updatedAt: "2026-12-17T02:58:00Z", limits: [{ kind: "seven_day", percentUsed: 30, resetsAt: reset }],
      detail: { plan: "Team 5x", account: "a@b.c", models: [{ name: "Fable", percentUsed: 0, resetsAt: reset }], extra: { enabled: true, usedUsd: 49.98, limitUsd: 50, percentUsed: 100 }, fetchedAt: "2026-12-17T02:59:00Z", shape: { five_hour: "window" } } }));
    const [g] = bridge.usageInfo(home, now);
    assert.deepEqual(g.rows.map((r) => [r.label, r.percent]), [["5h", 0], ["7d", 30]]);
    assert.deepEqual(g.detail, { plan: "Team 5x", account: "a@b.c", models: [{ name: "Fable", percent: 0, resetsAt: Date.parse(reset) }], extra: { enabled: true, used: 49.98, limit: 50, percent: 100 }, error: "", fetchedAt: Date.parse("2026-12-17T02:59:00Z") });
    assert.doesNotMatch(JSON.stringify(g), /shape|accessToken/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("usage panel: usageKick starts the detail fetch only when the detail is on, once per account", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  try {
    const calls = [], start = (...a) => { calls.push(a); return { unref() {} }; };
    assert.equal(bridge.usageKick(home, start), 0);
    fs.mkdirSync(path.join(home, ".herdr-inbox"), { recursive: true });
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(home, ".herdr-inbox", "usage-detail.json"), '{"enabled":true}');
    assert.equal(bridge.usageKick(home, start), 1);
    assert.equal(bridge.usageKick(home, start), 0, "lock held");
    assert.equal(calls[0][2].env.CLAUDE_CONFIG_DIR, process.env.CLAUDE_CONFIG_DIR);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("usage panel: the phone's usage box opens the detail sheet and keeps only known detail fields", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "pwa", "app.js"), "utf8");
  assert.match(app, /box\.onclick = \(\) => usageSheet\(list\);/);
  assert.match(app, /detail: cleanDetail\(g\.detail\),/);
  assert.match(app, /`Weekly · \$\{m\.name\}`/);
});

test("#329 hc runs without the starting terminal's identity", () => {
  const keep = { ...process.env };
  try {
    Object.assign(process.env, { HC_TERMINAL_ID: "t1n6", HC_TERMINAL_SOCKET: "/x", HC_SCOPE: "s", HERDR_KEEP: "1" });
    const env = bridge.hcEnv();
    assert.equal(env.HC_TERMINAL_ID, undefined); assert.equal(env.HC_TERMINAL_SOCKET, undefined); assert.equal(env.HC_SCOPE, undefined);
    assert.equal(env.HERDR_KEEP, "1");
  } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
});

test("#324 poThreadLine: the desk's context line with the bubble's first 160 characters, then the reply; commands and empty go as typed", () => {
  const line = bridge.poThreadLine("첫 줄\n  둘째   줄", "좋아 진행해");
  assert.equal(line, '[Reply in the thread of your earlier message: "첫 줄 둘째 줄"]\n좋아 진행해');
  const long = "가".repeat(200);
  assert.equal(bridge.poThreadLine(long, "ok"), `[Reply in the thread of your earlier message: "${"가".repeat(160)}…"]\nok`);
  assert.equal(bridge.poThreadLine("<hc from=\"t1 lead-a\">보고</hc>", "ok"), bridge.poThreadLine("보고", "ok")); // the desk's root text is unwrapped
  assert.equal(bridge.poThreadLine("q", "/clear"), "/clear");
  assert.equal(bridge.poThreadLine("q", "!ls"), "!ls");
  assert.equal(bridge.poThreadLine("q", "  "), "  ");
  assert.equal(bridge.poThreadLine("   ", "ok"), "ok");
});

test("#324 threadQuote: only a string on a channel reply; absent is no thread", () => {
  assert.equal(bridge.threadQuote({ hub: "dev" }), "");
  assert.equal(bridge.threadQuote({ hub: "dev", quote: null }), "");
  assert.equal(bridge.threadQuote({ hub: "dev", quote: "원문" }), "원문");
  assert.equal(bridge.threadQuote({ hub: "dev", quote: "x".repeat(5000) }).length, 2000);
  assert.equal(bridge.threadQuote({ hub: "dev", quote: 5 }), null);
  assert.equal(bridge.threadQuote({ hub: "dev", quote: ["a"] }), null);
  assert.equal(bridge.threadQuote({ agent: "lead-a", quote: "원문" }), null);
});

test("#324 deliver: a thread reply reaches the hub with the context line; the record keeps only the reply", async () => {
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" }), st = new bridge.State(), calls = [];
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "ls" && args.includes("po=dev")) return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t5" }] }), stderr: "" };
    if (args[0] === "ls" && args.includes("--label")) return { code: 0, stdout: JSON.stringify({ terminals: [] }), stderr: "" };
    return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t5", status: "idle" }] }), stderr: "" };
  };
  const img = "[image: /x/a.png — open it with the Read tool]";
  const r = await bridge.deliver({ hub: "dev", text: "그걸로 해", lines: [img], quote: "A안과 B안 중 무엇으로 할까요?" }, st, names, run);
  assert.equal(r.ok, true);
  const line = `[Reply in the thread of your earlier message: "A안과 B안 중 무엇으로 할까요?"]\n그걸로 해\n${img}`;
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t5", line]);
  assert.equal(r.sent.text, `그걸로 해\n${img}`);
  assert.equal(r.sent.line, line);
  assert.equal(r.sent.po, "dev");
  await bridge.deliver({ hub: "dev", text: "그냥 말", quote: "" }, st, names, run);
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t5", "그냥 말"]);
});

test("#324 pwa: a 코디네이터 bubble no line of the person's answers is a thread; a reply joins it by its context line", async () => {
  const c = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  const ctx = (q, t) => bridge.poThreadLine(q, t);
  assert.deepEqual(c.poCtx(ctx("원문", "답")), { quote: "원문", text: "답" });
  assert.equal(c.poCtx("그냥 말"), null);
  assert.equal(c.stripPoCtx(ctx("원문", "답")), "답");
  assert.equal(c.stripPoCtx("그냥 말"), "그냥 말");
  assert.equal(c.quoteFits("a b", "a\n  b"), true);
  assert.equal(c.quoteFits("a b", "a b c"), false);
  assert.equal(c.quoteFits(`${"가".repeat(160)}…`, "가".repeat(200)), true);
  assert.equal(c.quoteFits("", "x"), false);
  const r = (kind, pid, at, body, hc) => ({ kind, pid, at, body, ...(hc ? { hc } : {}) });
  const s1 = r("say", "p0", 1, "질문 하나"), me1 = r("me", "p1", 2, "보통 말"), a1 = r("say", "p1", 3, "보통 답");
  const t1 = r("me", "p2", 4, ctx("질문 하나", "스레드 답")), ta = r("say", "p2", 5, "스레드 답의 답");
  const s2 = r("say", "p3", 6, "질문 하나"), t2 = r("me", "p4", 7, ctx("질문 하나", "두 번째"));
  const hcx = r("me", "p5", 8, ctx("질문 하나", "leader"), "lead-x"), stray = r("me", "p6", 9, ctx("없는 원문", "x"));
  const hub = [s1, me1, a1, t1, ta, s2, t2, hcx, stray];
  const { ans } = c.pairSays(hub), placed = new Set(ans.keys());
  const { of, byRoot } = c.poThreads(hub, placed);
  assert.equal(of.get(t1), s1); // the newest matching bubble at or before it
  assert.equal(of.get(t2), s2);
  assert.equal(of.has(me1), false);
  assert.equal(of.has(hcx), false); // a leader's <hc> is never the person's
  assert.equal(of.has(stray), false);
  assert.deepEqual(byRoot.get(s1), [t1]);
  assert.equal(byRoot.has(a1), false); // an answer to the person's line is no thread root
  assert.equal(ans.get(ta), t1); // the 코디네이터's answer pairs with the thread reply (#259)
  assert.equal(c.poRootId(s1), "1|p0");
});

test("#324 mute: store, refuse bad ids, and match a record by leader or channel", () => {
  const { readMute, writeMute, mutedRec } = require("../bridge/bridge.cjs");
  const os = require("node:os"), fs = require("node:fs"), path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mute-"));
  assert.deepEqual(readMute(dir), { channels: [], leads: [] });
  assert.equal(writeMute(dir, "channel", "herdr-mods", true), true);
  assert.equal(writeMute(dir, "lead", "lead-a", true), true);
  assert.equal(writeMute(dir, "lead", "../x", true), false);
  assert.equal(writeMute(dir, "other", "a", true), false);
  assert.deepEqual(readMute(dir), { channels: ["herdr-mods"], leads: ["lead-a"] });
  const chs = [{ id: "herdr-mods", po: "hm" }, { id: "pub", po: "pub" }], chanOf = new Map(), m = readMute(dir);
  const rec = (agent, x = {}) => ({ agent, file: "agent", rec: { kind: "verify", ...x } });
  assert.equal(mutedRec(m, rec("lead-a"), chs, chanOf), true);
  assert.equal(mutedRec(m, rec("lead-b", { po: "hm" }), chs, chanOf), true);
  assert.equal(mutedRec(m, rec("lead-b"), chs, chanOf), true); // remembered channel
  assert.equal(mutedRec(m, rec("lead-c", { channel: "pub" }), chs, chanOf), false);
  assert.equal(mutedRec(m, { agent: "x", file: "po", rec: {} }, chs, chanOf), false);
  writeMute(dir, "channel", "herdr-mods", false);
  assert.equal(mutedRec(readMute(dir), rec("lead-b"), chs, chanOf), false);
  fs.rmSync(dir, { recursive: true });
});

test("#324 notify level: all / key / off per channel or leader, and what each wakes the phone for", () => {
  const { readMute, readLoud, writeLevel, recIn, shouldNotify } = require("../bridge/bridge.cjs");
  const os = require("node:os"), fs = require("node:fs"), path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "level-"));
  assert.deepEqual(readLoud(dir), { channels: [], leads: [] });
  assert.equal(writeLevel(dir, "channel", "herdr-mods", "all"), true);
  assert.equal(writeLevel(dir, "lead", "lead-a", "off"), true);
  assert.equal(writeLevel(dir, "lead", "lead-a", "loud"), false);
  assert.equal(writeLevel(dir, "lead", "../x", "all"), false);
  assert.deepEqual(readLoud(dir), { channels: ["herdr-mods"], leads: [] });
  assert.deepEqual(readMute(dir), { channels: [], leads: ["lead-a"] });
  assert.equal(writeLevel(dir, "lead", "lead-a", "all"), true); // off -> all: unmuted and loud
  assert.deepEqual([readMute(dir).leads, readLoud(dir).leads], [[], ["lead-a"]]);
  assert.equal(writeLevel(dir, "channel", "herdr-mods", "off"), true); // all -> off
  assert.deepEqual([readMute(dir).channels, readLoud(dir).channels], [["herdr-mods"], []]);
  assert.equal(writeLevel(dir, "channel", "herdr-mods", "key"), true);
  assert.deepEqual([readMute(dir).channels, readLoud(dir).channels], [[], []]);
  const chs = [{ id: "herdr-mods", po: "hm" }];
  assert.equal(recIn(readLoud(dir), { agent: "lead-a", file: "agent", rec: {} }, chs), true);
  const now = Date.parse("2026-01-01T00:05:00Z"), r = (kind) => ({ agent: "lead-a", file: "agent", rec: { kind, ts: "2026-01-01T00:00:00Z" } });
  assert.deepEqual(["say", "done", "verify", "auto", "answered"].map((k) => shouldNotify(r(k), now)), [false, false, true, false, false]);
  assert.deepEqual(["say", "done", "verify", "auto", "answered"].map((k) => shouldNotify(r(k), now, true)), [true, true, true, false, false]);
  fs.rmSync(dir, { recursive: true });
});

// #324 desk actions from the phone: the bridge writes the op for the desk (act.jsonl, checked by the desk's own remoteActOp), reads its answers
// and the archived channels.
test("appendRemoteAct writes checked ops with rising times; actDone/deskSpaces/archRooms/readArchived read only well-formed data", () => {
  const dir = tmpInbox();
  const a = bridge.appendRemoteAct(dir, { kind: "med-on", ch: "c1" }, 1000), b = bridge.appendRemoteAct(dir, { kind: "ch-add", name: "새 채널" }, 1000);
  assert.ok(a && b);
  assert.equal(bridge.appendRemoteAct(dir, { kind: "rm", ch: "c1" }, 1000), null);
  assert.equal(bridge.appendRemoteAct(dir, { kind: "med-on", ch: "../x" }, 1000), null);
  const rows = fs.readFileSync(path.join(dir, "remote", "act.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(rows.length, 2);
  assert.ok(rows[1].ms > rows[0].ms, "times rise even within one ms");
  assert.equal(rows[1].name, "새 채널"); assert.equal(rows[0].src, "phone");
  assert.deepEqual(bridge.actDone({ "inbox.actDone": [{ id: "a1", text: "완료", bad: false, at: 1 }, { id: 3 }, null] }).map((x) => x.id), ["a1"]);
  assert.deepEqual(bridge.deskSpaces({ "inbox.spaces": [{ id: "s1", name: "일" }, { name: "x" }] }), [{ id: "s1", name: "일", folder: "", busy: false }]);
  assert.deepEqual(bridge.deskSpaces({ "inbox.spaces": [{ id: "s2", name: "b", folder: "/r", busy: true }] }), [{ id: "s2", name: "b", folder: "/r", busy: true }]); // #362
  assert.deepEqual(bridge.archRooms({ "inbox.archive": { p1: 5, p2: -5, "../x": 9 } }), ["p1"]);
  assert.deepEqual(bridge.archRooms({}), []);
  fs.writeFileSync(path.join(dir, "channels.json"), JSON.stringify({ channels: [{ id: "c1", name: "열림" }, { id: "c2", name: "보관", archived: 1 }, { id: "c3", name: "지움", archived: 1, deleted: 1 }] }));
  assert.deepEqual(bridge.readArchived(dir), [{ id: "c2", name: "보관" }]);
});

test("#427 appendRemoteAct passes a ch-stop op and refuses one without a channel", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "act-stop-"));
  const op = bridge.appendRemoteAct(dir, { kind: "ch-stop", ch: "c1" }, 7000);
  assert.equal(op.kind, "ch-stop"); assert.equal(op.ch, "c1");
  assert.equal(bridge.appendRemoteAct(dir, { kind: "ch-stop" }, 7000), null);
});

test("readTemplates gives the phone's @ menu only names and titles; appendRemoteAct passes a tpl op", () => {
  const dir = tmpInbox();
  assert.deepEqual(bridge.readTemplates(dir), []);
  fs.writeFileSync(path.join(dir, "agents.json"), JSON.stringify({ v: 1, templates: [{ id: "t1", name: "web", title: "웹 워커", model: "opus", account: "secret" }, { name: "a b" }, { name: "qa", role: "검수" }] }));
  assert.deepEqual(bridge.readTemplates(dir), [{ name: "web", sub: "웹 워커" }, { name: "qa", sub: "검수" }]);
  const op = bridge.appendRemoteAct(dir, { kind: "tpl", ch: "c1", tpl: "web", task: "고치기" }, 5000);
  assert.equal(op.task, "고치기"); assert.equal(op.tpl, "web");
});

test("readSlash gives the phone's / menu the desk's commands, cleaned and read at most once a minute", () => {
  let n = 0;
  const read = () => { n++; return [{ name: "clear", desc: "대화를\n비우고 새로 시작", src: "builtin" }, { name: "a b" }, { name: "x/y" }, { name: "leader", desc: "d".repeat(99) }, null]; };
  const l = bridge.readSlash(1e12, read);
  assert.deepEqual(l.map((x) => x.name), ["clear", "leader"]);
  assert.equal(l[0].desc, "대화를 비우고 새로 시작");
  assert.equal(l[1].desc.length, 60);
  assert.deepEqual(Object.keys(l[0]).sort(), ["desc", "name"]);
  bridge.readSlash(1e12 + 1000, read); assert.equal(n, 1);
  bridge.readSlash(1e12 + 61000, () => { throw new Error("x"); }); assert.deepEqual(bridge.readSlash(1e12 + 62000, read), []);
  assert.ok(bridge.readSlash(1e12 + 200000).some((x) => x.name === "clear")); // the real list always has the built-ins
});

test("deliver: a /command line goes to the terminal as typed (no @ head, card answer or thread context line); with files it is a normal line", async () => {
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" });
  const st = new bridge.State();
  st.add({ agent: "lead-demo", file: "agent", rec: { kind: "decision", link: "https://x/y/pull/2", terminal: "t12", po: "main" } });
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "ls" && args.includes("--label")) return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t3" }] }), stderr: "" };
    if (args[0] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t3", status: "idle" }, { address: "t12", status: "done" }, { address: "t7", status: "idle", name: "lead-new" }] }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  let r = await bridge.deliver({ agent: "lead-demo", text: "/compact 짧게" }, st, names, run);
  assert.equal(r.ok, true);
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t12", "/compact 짧게"]); // the open card does not turn it into an answer line
  r = await bridge.deliver({ agent: "lead-new", text: "/context" }, st, names, run); // no report yet: found by its hc name
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t7", "/context"]);
  r = await bridge.deliver({ hub: "main", quote: "원래 글", text: "/clear" }, st, names, run);
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t3", "/clear"]);
  r = await bridge.deliver({ hub: "main", text: "/clear", lines: ["[file] a.png"] }, st, names, run);
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t3", "/clear\n[file] a.png"]);
  r = await bridge.deliver({ agent: "lead-demo", text: "/a/b 경로" }, st, names, run); // a path, not a command
  assert.match(calls.at(-1)[4], /^Panel answer/);
});
// #324 터미널 보기 on a phone: the desk-wide layout (padding, box sides, long bars, block banners, right-aligned indent) does not wrap into noise
test("tidyScreen (#324): phone terminal view keeps the text, drops the desk layout", async () => {
  const { tidyScreen } = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  const pad = (s) => s + " ".repeat(80);
  const out = tidyScreen([
    pad("╭────────────────────────╮"), pad("│ 이번 턴 총 시간") + "│", "│ █▀█ ▄ ▀█  ▀▀█", "│ ▀▀▀  ▀▀▀ ▀▀▀", "│", "│",
    "│ ✓ 파일 읽기 · a.jpg            ━━━━━━━━━━━━━━━━━━━━━━━━━━━──────────    214ms      │",
    "╰────────────────────────╯", "", "", " ".repeat(120) + "15% until auto-compact", "❯ 한글  두 칸", "   ", "",
  ]);
  assert.deepEqual(out, ["이번 턴 총 시간", "", "✓ 파일 읽기 · a.jpg  ━━━━━━━━━━━━  214ms", "", "15% until auto-compact", "❯ 한글  두 칸"]);
  assert.deepEqual(tidyScreen(null), []);
  assert.deepEqual(tidyScreen(["  ⏵⏵ auto mode", "a - b"]), ["  ⏵⏵ auto mode", "a - b"]); // a short indent and a lone dash stay
});

test("screenKinds (#324): the person's prompts, answers and tool rows are told apart", async () => {
  const { screenKinds } = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  assert.deepEqual(screenKinds([
    "❯ @lead 긴 질문", "  이어지는 줄", "", "  Ran 2 shell commands", "  ⎿  $ ls", "⏺ 답입니다", "  - 항목", "Cooked 8s ✦ Medium · cache 59m", "❯",
  ]), ["me", "me", "", "dim", "dim", "ai", "", "dim", "me"]);
  assert.deepEqual(screenKinds(null), []);
});

test("android app (#324): relay assetlinks from ANDROID_APP, build fields, fingerprint and host parsing, local icon server", async () => {
  const { assetLinks } = await relay_();
  const fp = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0")).join(":");
  const a = assetLinks(`dev.herdr.remote:${fp}`);
  assert.deepEqual(a, [{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: "dev.herdr.remote", sha256_cert_fingerprints: [fp.toUpperCase()] } }]);
  assert.equal(assetLinks(` dev.herdr.remote:${fp}, ${fp} `)[0].target.sha256_cert_fingerprints.length, 2);
  for (const bad of [undefined, "", "dev.herdr.remote", `nodots:${fp}`, "dev.herdr.remote:AB:CD", `dev.herdr.remote:${fp},`, `<x>.y:${fp}`]) assert.equal(assetLinks(bad), null, String(bad));

  const app = require("../tools/android-app.cjs");
  const f1 = app.twaFields(null, "/k/herdr.keystore"), f2 = app.twaFields({ versionCode: 7 }, "/k/herdr.keystore");
  assert.deepEqual([f1.packageId, f1.enableNotifications, f1.appVersionCode, f1.appVersionName, f1.signingKey], ["dev.herdr.remote", true, 1, "1.0.1", { path: "/k/herdr.keystore", alias: "herdr" }]);
  assert.deepEqual([f2.appVersionCode, f2.appVersionName], [8, "1.0.8"]); // every build installs over the last
  assert.equal(app.sha256Of(`Certificate fingerprints:\n\t SHA1: 00:11\n\t SHA256: ${fp}\n`), fp.toUpperCase());
  assert.equal(app.sha256Of("no fingerprint"), null);
  const d = tmpDir(), cfg = path.join(d, "remote.json");
  fs.writeFileSync(cfg, JSON.stringify({ host: "relay.example.dev", room: "r", key: "k" }));
  assert.equal(app.hostOf(["node", "x"], cfg), "relay.example.dev");
  assert.equal(app.hostOf(["node", "x", "--host", "other.example"], cfg), "other.example");
  assert.equal(app.hostOf(["node", "x"], path.join(d, "missing.json")), null);

  const pwa = path.join(d, "pwa"); fs.mkdirSync(pwa);
  fs.writeFileSync(path.join(pwa, "i.png"), "PNG"); fs.writeFileSync(path.join(pwa, "m.json"), "{}"); fs.writeFileSync(path.join(pwa, "s.js"), "x");
  const srv = await app.serveIcons(pwa), base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const got = async (p) => { const r = await fetch(base + p); return [r.status, r.status === 200 ? await r.text() : ""]; };
    assert.deepEqual(await got("/i.png"), [200, "PNG"]);
    assert.deepEqual(await got("/m.json"), [200, "{}"]);
    assert.equal((await got("/s.js"))[0], 404); // only icons and the manifest
    assert.equal((await got("/..%2Fremote.json"))[0], 404); // never outside the folder
  } finally { srv.close(); }
});

// ---- #368 an answer sent from the phone closes its card; the 코디네이터's "Panel answer" wrapper is not shown again -------------------------------
const hcAnswerRun = (calls) => async (args) => {
  calls.push(args);
  if (args[0] === "ls" && args.includes("--label")) return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t3" }] }), stderr: "" };
  if (args[0] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: [{ address: "t3", status: "idle" }, { address: "t12", status: "idle" }] }), stderr: "" };
  return { code: 0, stdout: "{}", stderr: "" };
};
const openCard = (st, kind, ts) => st.add({ agent: "lead-demo", file: "agent", rec: { ts, kind, link: "https://x/y/pull/2", terminal: "t12", po: "main" } });

test("#368 deliver: a phone answer closes its card, so the next message is a plain line to the leader", async () => {
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" }), st = new bridge.State(), calls = [];
  const run = hcAnswerRun(calls);
  openCard(st, "verify", "2026-12-12T01:00:00.000Z");
  let r = await bridge.deliver({ agent: "lead-demo", text: "확인 완료" }, st, names, run);
  assert.equal(r.sent.kind, "verify");
  assert.match(calls.at(-1)[4], /^Panel answer \(verify\) for lead-demo: "확인 완료"/);
  assert.equal(st.last.get("lead-demo").open, null);
  r = await bridge.deliver({ agent: "lead-demo", text: "다음 건 해줘" }, st, names, run); // no `answered` line yet
  assert.deepEqual(calls.at(-1), ["send", "--json", "--", "t12", "@lead-demo 다음 건 해줘"]);
  assert.equal(r.sent.kind, "chat");
  // the leader's old card read again (a restart replays the files) stays closed; a newer one opens again
  openCard(st, "verify", "2026-12-12T01:00:00.000Z");
  assert.equal(st.last.get("lead-demo").open, null);
  openCard(st, "decision", new Date(Date.now() + 60000).toISOString());
  assert.equal(st.last.get("lead-demo").open.kind, "decision");
  r = await bridge.deliver({ agent: "lead-demo", text: "1안" }, st, names, run);
  assert.match(calls.at(-1)[4], /^Panel answer \(decision\) for lead-demo: "1안"/);
});

test("#368 deliver: a failed send keeps the card open; State.close leaves a newer card alone", async () => {
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" }), st = new bridge.State(), calls = [];
  const run = hcAnswerRun(calls);
  openCard(st, "decision", "2026-12-12T01:00:00.000Z");
  const bad = await bridge.deliver({ agent: "lead-demo", text: "1안" }, st, names, async (a) => (a[0] === "send" ? { code: 1, stdout: "", stderr: "no" } : run(a)));
  assert.equal(bad.ok, false);
  assert.equal(st.last.get("lead-demo").open.kind, "decision");
  st.close("lead-demo", Date.parse("2026-12-12T00:59:00.000Z")); // answered before the card was written
  assert.equal(st.last.get("lead-demo").open.kind, "decision");
  st.close("lead-demo", Date.parse("2026-12-12T01:05:00.000Z"));
  assert.equal(st.last.get("lead-demo").open, null);
  st.close("lead-none", Date.now()); // unknown agent: nothing happens
});

test("#368 answerParse reads the answer line back with the bridge's template; anything else is not one", async () => {
  const { answerParse, ANSWER_LINE } = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  const names = bridge.loadNames("/nonexistent", { HOME: "/nonexistent" });
  assert.equal(ANSWER_LINE, names.answerLine); // the phone's fallback is the bridge's default
  const line = bridge.answerLine(names.answerLine, "verify", "lead-demo", "확인 완료", "https://x/y/pull/2");
  assert.deepEqual(answerParse(names.answerLine, line), { kind: "verify", agent: "lead-demo", text: "확인 완료", link: "https://x/y/pull/2" });
  assert.deepEqual(answerParse(undefined, bridge.answerLine(names.answerLine, "decision", "lead-a", '"1안" 으로.  진행', "")), { kind: "decision", agent: "lead-a", text: '"1안" 으로.  진행', link: "" });
  assert.equal(answerParse(names.answerLine, `${line}\n[file: /x/a.txt]`).text, "확인 완료\n[file: /x/a.txt]"); // attachment lines stay with the words
  assert.equal(answerParse(names.answerLine, "Panel answer (verify) for lead-demo: 확인 완료"), null);
  assert.equal(answerParse(names.answerLine, "확인 완료"), null);
  const other = '답({kind}) {agent} -> "{text}"{ / {link}}'; // a profile's own template
  assert.deepEqual(answerParse(other, bridge.answerLine(other, "answer", "lead-b", "네", "")), { kind: "answer", agent: "lead-b", text: "네", link: "" });
});

test("#368 the bridge replays the phone's own answers (sent.jsonl) so a restart keeps their cards closed", () => {
  const dir = tmpDir(), st = new bridge.State();
  assert.ok(bridge.appendRemoteSent(dir, { to: "lead-demo", po: "main", kind: "verify", text: "확인 완료", line: "x" }, Date.parse("2026-12-12T01:30:00.000Z")));
  openCard(st, "verify", "2026-12-12T01:00:00.000Z");
  bridge.closeSent(st, dir);
  assert.equal(st.last.get("lead-demo").open, null);
  openCard(st, "decision", "2026-12-12T02:00:00.000Z"); // a card written after the answer is open
  assert.equal(st.last.get("lead-demo").open.kind, "decision");
});

test("coordinator preset: names come from the desk profile (skill installed, no profile file), workers by role=worker, each under its coordinator", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "rc-home-")), dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-inbox-"));
  fs.mkdirSync(path.join(home, ".claude/skills/coordinator"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude/skills/coordinator/SKILL.md"), "x");
  const names = bridge.loadNames(dir, { HOME: home });
  assert.deepEqual([names.preset, names.hubRole, names.hubIdLabel, names.agentRole, names.strip], ["coordinator", "coordinator", "coordinator", "worker", "^dev-"]);
  assert.equal(bridge.loadNames(dir, { HOME: dir }).preset, "po");
  const calls = [];
  const run = async (args) => {
    calls.push(args.join(" "));
    const role = args[args.indexOf("--label") + 1];
    const terminals = role === "role=worker" ? [{ address: "t5", name: "dev-12-app", status: "working", parent: "t1" }, { address: "t6", name: "dev-13-x", status: "idle", parent: "t9" }]
      : role === "role=coordinator" ? [{ address: "t1", name: "", labels: { role: "coordinator", coordinator: "agent-mods" } }] : [];
    return { code: 0, stdout: JSON.stringify({ terminals }), stderr: "" };
  };
  assert.deepEqual(await bridge.readRoster(names, run), { "dev-12-app": "working", "dev-13-x": "idle" });
  assert.ok(calls.includes("ls --json --label role=worker"));
  assert.deepEqual(await bridge.readRosterHubs(names, run), { "dev-12-app": "agent-mods" });
});

test("coordinator preset (phone): a worker's hc report is one line, a single N안 group is a choice card", async () => {
  const { workerCard, poChoices } = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  assert.deepEqual(workerCard('<hc from="t5 dev-12-app">\n[dev-12-app] 완료\n브랜치: feature/a\nPR: https://github.com/o/r/pull/3\n검증: node --test 통과\n</hc>'),
    { kind: "done", line: "node --test 통과", link: "https://github.com/o/r/pull/3" });
  assert.equal(workerCard("<pasted_content>\n[dev-1-a] 질문\n질문: A로 갈까요?\n</pasted_content>").line, "A로 갈까요?");
  assert.equal(workerCard("[dev-1-a] 완료된 것 같아요"), null);
  assert.equal(workerCard("그냥 말"), null);
  assert.deepEqual(poChoices("무엇부터 할까요?\n1안: 앱부터\n2안: 문서부터\n추천: 1안, 지금 앱을 보고 있음"),
    { intro: "무엇부터 할까요?", opts: [{ n: 1, text: "앱부터" }, { n: 2, text: "문서부터" }], rec: 1, why: "지금 앱을 보고 있음" });
  assert.equal(poChoices("1안: 하나뿐"), null);
});

test("deleted channels: the bridge tells the phone their rooms (gone), and leaves them out of the channel list", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-gone-"));
  fs.writeFileSync(path.join(dir, "channels.json"), JSON.stringify({ channels: [{ id: "a", name: "a", po: "a" }, { id: "pub", name: "publisher", po: "publisher", deleted: true }, { id: "x", deleted: true }] }));
  assert.deepEqual(bridge.readChannels(dir).map((c) => c.id), ["a"]);
  assert.deepEqual(bridge.readGone(dir, {}), ["publisher"]);
  // only the deleted channel's own room: another room of the same folder is not hidden (it may be running)
  assert.deepEqual(bridge.readGone(dir, { publisher: "/p/MascozPublisher", mascozpublisher: "/p/MascozPublisher" }), ["publisher"]);
  assert.deepEqual(bridge.readGone("/nonexistent"), []);
});

test("#433: channels of one folder are never merged on the phone: each room shows only its own history, a deleted channel's nowhere", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-433-"));
  fs.mkdirSync(path.join(dir, "po"));
  fs.writeFileSync(path.join(dir, "channels.json"), JSON.stringify({ channels: [
    { id: "herdr-mods", name: "herdr 모드 작업", space: "sp1", po: "herdr-mods", created: "2026-12-07T08:29:47.153Z", deleted: true },
    { id: "ch-aonfzv3lf", name: "Herdr 마개조", space: "sp2", po: "ch-aonfzv3lf", created: "2026-12-17T08:26:00.239Z", account: "default" },
    { id: "herdr-mods-2", name: "herdr-mods-2", space: null, po: "herdr-mods-2", created: "2026-12-17T10:28:22.882Z" },
  ] }));
  const line = (ts, text) => JSON.stringify({ ts, kind: "me", text, pid: `p-${text}` }) + "\n";
  fs.writeFileSync(path.join(dir, "po", "herdr-mods.jsonl"), line("2026-12-16T01:00:00Z", "지운 채널의 말"));
  fs.writeFileSync(path.join(dir, "po", "ch-aonfzv3lf.jsonl"), line("2026-12-17T08:30:00Z", "마개조 작업"));
  fs.writeFileSync(path.join(dir, "po", "herdr-mods-2.jsonl"), line("2026-12-17T10:30:00Z", "다른 업무"));
  const channels = bridge.readChannels(dir);
  assert.deepEqual(channels.map((c) => [c.id, c.po]), [["ch-aonfzv3lf", "ch-aonfzv3lf"], ["herdr-mods-2", "herdr-mods-2"]]);
  const desk = require("../../herdr/mods/inbox/inbox.cjs"), data = desk.collect(dir);
  const says = (id) => bridge.phoneRoom(id, { data, channels, now: Date.parse("2026-12-17T11:00:00Z") }).raw.filter((e) => e.who === "me").map((e) => e.text);
  assert.deepEqual(says("ch-aonfzv3lf"), ["마개조 작업"]);
  assert.deepEqual(says("herdr-mods-2"), ["다른 업무"]);
  assert.equal(bridge.phoneRoom("herdr-mods", { data, channels }).ok, false, "the deleted channel has no room on the phone");
  const src = fs.readFileSync(path.join(__dirname, "../bridge/bridge.cjs"), "utf8"), meta = src.slice(src.indexOf('send({ t: "meta"'), src.indexOf("}, false);", src.indexOf('send({ t: "meta"')));
  assert.doesNotMatch(meta, /\balias\b/, "no alias goes to the phone (an old phone reads a missing alias as none)");
});

test("hub records: the typed /coordinator resume handoff is dropped, other typed commands stay (#392)", () => {
  const f = { hub: "main" };
  assert.equal(bridge.toRecord(f, JSON.stringify({ ts: "t", kind: "me", text: "/coordinator resume", pid: "p1" })), null);
  assert.equal(bridge.toRecord(f, JSON.stringify({ ts: "t", kind: "me", text: "/clear", pid: "p2" })).rec.body, "/clear");
});

test("session labels: asked again after the ttl, a failed ask keeps the old label, gone agents keep theirs, cut to the task", async () => {
  const calls = [], cache = new Map();
  const labels = { "dev-1": "개발 · #411 채널 되살아남", "dev-2": "", "dev-3": "개발 · #412 · 버튼" };
  const run = async (args) => { calls.push(args[2]); return { stdout: JSON.stringify({ labels: labels[args[2]] ? { session: labels[args[2]] } : { role: "worker" } }) }; };
  const ask = (roster, now, extra = {}) => bridge.readSessionLabels(roster, cache, { run, now, ...extra });
  assert.deepEqual(await ask({ "dev-1": "working", "dev-2": "idle" }, 1000), { "dev-1": "#411 채널 되살아남" });
  assert.deepEqual(await ask({ "dev-1": "working", "dev-2": "idle" }, 2000), { "dev-1": "#411 채널 되살아남" });
  assert.deepEqual(calls, ["dev-1", "dev-2"]);
  labels["dev-1"] = "개발 · #411 새 이름"; labels["dev-2"] = "개발 · #5 늦은 이름";
  assert.deepEqual(await ask({ "dev-1": "done", "dev-2": "idle" }, 12000), { "dev-1": "#411 채널 되살아남", "dev-2": "#5 늦은 이름" });
  assert.deepEqual(await ask({ "dev-1": "done", "dev-2": "idle" }, 70000), { "dev-1": "#411 새 이름", "dev-2": "#5 늦은 이름" });
  assert.deepEqual(await ask({ "dev-3": "working" }, 71000), { "dev-1": "#411 새 이름", "dev-2": "#5 늦은 이름", "dev-3": "#412 · 버튼" });
  assert.deepEqual(await ask({}, 72000), { "dev-1": "#411 새 이름", "dev-2": "#5 늦은 이름", "dev-3": "#412 · 버튼" });
  const bad = async () => ({ stdout: "oops" });
  assert.deepEqual(await bridge.readSessionLabels({ "dev-1": "idle" }, cache, { run: bad, now: 200000 }), { "dev-1": "#411 새 이름", "dev-2": "#5 늦은 이름", "dev-3": "#412 · 버튼" });
  const slow = () => new Promise(() => {});
  assert.deepEqual(await bridge.readSessionLabels({ "dev-9": "idle" }, new Map(), { run: slow, askMs: 5 }), {});
  const many = new Map();
  await bridge.readSessionLabels(Object.fromEntries(["a1", "a2", "a3", "a4", "a5", "a6"].map((n) => [n, "idle"])), many, { run, perCall: 4, keep: 3 });
  assert.equal(many.size, 3);
});

test("#496 pwa: a question typed while the 코디네이터 still works draws before the answer, in the desk's order (also after a reload)", async () => {
  const { pairSays, answerInline } = await import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  const r = (kind, pid, ts, body) => ({ kind, pid, at: Date.parse(ts), body });
  const pick = r("me", "fe329d00", "2026-12-19T02:37:57.849Z", "1안 선택"), q = r("me", "fe329d00", "2026-12-19T02:38:07.503Z", "근데\n뭘삭제한다는거야?");
  const ans = r("say", "fe329d00", "2026-12-19T02:38:15.182Z", "지우려던 것은 …");
  const hub = [pick, q, ans];
  const paired = pairSays(hub).ans.get(ans);
  assert.equal(paired, pick, "#259 still pairs it with the turn's first line");
  assert.equal(answerInline(paired, ans, [pick, q]), false, "a later line came first: the answer is drawn at its own time");
  assert.equal(answerInline(paired, ans, [pick, { at: Date.parse("2026-12-19T02:38:06.742Z"), text: "근데\n뭘삭제한다는거야?" }]), false, "the phone's pending send counts too");
  assert.equal(answerInline(q, ans, [pick, q]), true);
  const app = fs.readFileSync(path.join(__dirname, "../pwa/app.js"), "utf8");
  assert.match(app, /const own = \[\.\.\.hub\.filter\(\(x\) => x\.kind === "me" && !x\.hc && !relayDup\(x\) && !lineHome\(hide, x\) && !D\.pthOf\.has\(x\)\), \.\.\.pending\];/, "only the lines the channel draws");
  assert.match(app, /rep = all\.filter\(\(s\) => answerInline\(r, s, own\)\);\n\s*for \(const s of all\) if \(!rep\.includes\(s\)\) items\.push\(sayItem\(s\)\);/);
});
