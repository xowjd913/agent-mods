// Phone sends (remote/sent.jsonl): the collector reads them (readRemoteSent), the desk shows them as read-only "me" records (remoteMine) in the
// room / thread they went to, once even when the hub hook also recorded the line.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const T0 = Date.parse("2026-12-09T03:00:00.000Z");
const rec = (o = {}) => ({ v: 1, id: `r-${T0}-1`, ts: new Date(T0).toISOString(), ms: T0, text: "안녕", line: "안녕", to: "", po: "p1", kind: "chat", src: "phone", ...o });
const tmpInbox = (lines) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-remote-"));
  if (lines) {
    fs.mkdirSync(path.join(dir, I.REMOTE_SENT_DIR));
    fs.writeFileSync(path.join(dir, I.REMOTE_SENT_DIR, I.REMOTE_SENT_FILE), lines.join("\n"));
  }
  return dir;
};

test("remoteMine: status sent, phone mark, at = ms, po from the leader's owner else the record's hub", () => {
  const leaders = [{ s: { leader: "lead-a", items: [] }, owner: "p2" }];
  const out = I.remoteMine([rec(), rec({ id: "r-2", to: "lead-a", po: "p1" }), rec({ id: "r-3", to: "lead-x", po: "p1" }), rec({ id: "r-4", to: "lead-a", po: "" })], leaders);
  assert.deepEqual(out.map((m) => [m.id, m.po, m.status, m.phone, m.at]), [
    [`r-${T0}-1`, "p1", "sent", true, T0],
    ["r-2", "p2", "sent", true, T0], // the room that owns lead-a now wins over the hub the phone named
    ["r-3", "p1", "sent", true, T0], // no such leader live: the record's hub
    ["r-4", "p2", "sent", true, T0],
  ]);
  assert.equal(out[0].text, "안녕");
});

test("remoteMine drops a record with no room, and takes no list", () => {
  assert.deepEqual(I.remoteMine([rec({ po: "" }), rec({ id: "r-2", to: "lead-x", po: "" }), null, "x"], []), []);
  assert.deepEqual(I.remoteMine(undefined, []), []);
  assert.deepEqual(I.remoteMine([rec()], undefined).length, 1);
});

test("remoteMine records get no resend / delete and never look like a desk record", () => {
  const [m] = I.remoteMine([rec()], []);
  assert.deepEqual(I.mineActs(m.status, false, 0), []);
  assert.equal(I.mineNote(m.status, false, 0), "");
  assert.ok(m.id.startsWith("r-"));
});

test("readRemoteSent: no folder / no file is an empty list", () => {
  assert.deepEqual(I.readRemoteSent(tmpInbox()), []);
  const dir = tmpInbox();
  fs.mkdirSync(path.join(dir, I.REMOTE_SENT_DIR));
  assert.deepEqual(I.readRemoteSent(dir), []);
});

test("readRemoteSent: skips bad lines, keeps the good ones in order", () => {
  const good = rec();
  const lines = [
    JSON.stringify(good),
    "{not json",
    "",
    JSON.stringify([1, 2]),
    JSON.stringify(rec({ id: "x-1" })), // not an r- id
    JSON.stringify(rec({ id: "r-v2", v: 2 })), // a newer format
    JSON.stringify(rec({ id: "r-nots", ms: "123" })), // ms not a number
    JSON.stringify(rec({ id: "r-zero", ms: 0 })),
    JSON.stringify(rec({ id: "r-empty", text: "  ", line: "" })),
    JSON.stringify(rec({ id: "r-noroom", to: "", po: "" })),
    JSON.stringify(rec({ id: "r-badto", to: "../x" })),
    JSON.stringify(rec({ id: "r-badpo", po: "P O" })),
    JSON.stringify(rec({ id: "r-badkind", kind: "shell" })),
    JSON.stringify({ ...good, text: "다른 글" }), // a repeated id: the first record stays
    JSON.stringify(rec({ id: "r-to", to: "lead-a", po: "", kind: "answer", text: "네", line: "[답변 lead-a] 네", direct: true })),
    JSON.stringify(rec({ id: "r-lineonly", text: "", line: "줄만", ts: "nope", kind: undefined, direct: "yes" })),
    '{"v":1,"id":"r-half","ms":1', // a half-written last line
  ];
  const out = I.readRemoteSent(tmpInbox(lines));
  assert.deepEqual(out.map((r) => r.id), [good.id, "r-to", "r-lineonly"]);
  assert.deepEqual(out[0], { id: good.id, ts: good.ts, ms: T0, text: "안녕", line: "안녕", to: "", po: "p1", kind: "chat", src: "phone" });
  assert.deepEqual(out[1], { id: "r-to", ts: good.ts, ms: T0, text: "네", line: "[답변 lead-a] 네", to: "lead-a", po: "", kind: "answer", direct: true, src: "phone" });
  assert.equal(out[2].text, "줄만"); // no text: the line stands in
  assert.equal(out[2].kind, "chat");
  assert.equal(out[2].ts, new Date(T0).toISOString()); // a bad ts is made from ms
  assert.equal("direct" in out[2], false);
});

test("readRemoteSent: control characters are cleaned and long text is capped", () => {
  const out = I.readRemoteSent(tmpInbox([JSON.stringify(rec({ text: "a\u001b[31mb‮c\r\nd", line: "x".repeat(5000) }))]));
  assert.equal(out[0].text, "a[31mbc\nd");
  assert.equal(out[0].line.length, 4000);
});

test("readRemoteSent keeps only the last REMOTE_SENT_MAX records", () => {
  const n = I.REMOTE_SENT_MAX + 20;
  const lines = Array.from({ length: n }, (_, i) => JSON.stringify(rec({ id: `r-${i}`, ms: T0 + i, text: `m${i}`, line: `m${i}` })));
  const out = I.readRemoteSent(tmpInbox(lines));
  assert.equal(out.length, I.REMOTE_SENT_MAX);
  assert.equal(out[0].id, "r-20");
  assert.equal(out.at(-1).id, `r-${n - 1}`);
});

test("collect returns remoteSent (empty without the file), and the remote folder is no agent file", () => {
  const dir = tmpInbox([JSON.stringify(rec())]);
  const d = I.collect(dir);
  assert.deepEqual(d.remoteSent.map((r) => r.id), [`r-${T0}-1`]);
  assert.equal(d.leaders.some((s) => s.leader === "remote" || s.leader === "sent"), false);
  assert.deepEqual(I.collect(tmpInbox()).remoteSent, []);
  assert.deepEqual(I.collect(path.join(tmpInbox(), "missing")).remoteSent, []);
});

test("timeline: a phone send the hub hook also recorded is one bubble, the phone's (sent, marked)", () => {
  const r = rec({ text: "이거 해줘", line: "이거 해줘" });
  const mine = I.remoteMine([r], []);
  const says = [{ me: true, ms: T0 + 1500, ts: new Date(T0 + 1500).toISOString(), pid: "q1", text: "이거 해줘" }];
  const out = I.timeline("p1", [], says, mine, [], T0 + 5000).filter((e) => e.who === "me");
  assert.equal(out.length, 1);
  assert.equal(out[0].id, r.id);
  assert.equal(out[0].status, "sent");
  assert.equal(out[0].phone, true);
  assert.equal(out[0].pid, "q1"); // the hook's prompt id moved onto the phone bubble (the 코디네이터's reply threads under it)
});

test("timeline: the hook copy matches the phone record's line (attachment lines included) even when the typed text differs", () => {
  const r = rec({ text: "사진 봐줘", line: "사진 봐줘\n[file: /tmp/a.png]" });
  const says = [{ me: true, ms: T0 + 800, ts: "", text: "사진 봐줘\n[file: /tmp/a.png]" }];
  const out = I.timeline("p1", [], says, I.remoteMine([r], []), [], T0 + 5000).filter((e) => e.who === "me");
  assert.equal(out.length, 1);
  assert.equal(out[0].phone, true);
});

test("timeline: a hook line with other words stays its own typed bubble", () => {
  const says = [{ me: true, ms: T0 + 800, ts: "", text: "다른 말" }];
  const out = I.timeline("p1", [], says, I.remoteMine([rec()], []), [], T0 + 5000).filter((e) => e.who === "me");
  assert.equal(out.length, 2);
  assert.equal(out.filter((e) => e.phone).length, 1);
});

test("an answer sent from the phone lands in the leader's thread of the room that owns it", () => {
  const leaders = [{ s: { leader: "lead-a", items: [{ kind: "decision", ts: new Date(T0 - 60000).toISOString(), ms: T0 - 60000, title: "고를 것", body: "A or B" }] }, owner: "p2" }];
  const r = rec({ to: "lead-a", po: "p1", kind: "answer", text: "A", line: "[lead-a 결정 답변] A" });
  const mineIn = I.remoteMine([r], leaders);
  const entries = I.timeline("p2", leaders, [], mineIn, [], T0 + 5000);
  const me = entries.find((e) => e.who === "me");
  assert.equal(me.to, "lead-a");
  assert.equal(me.phone, true);
  assert.equal(I.timeline("p1", leaders, [], mineIn, [], T0 + 5000).some((e) => e.who === "me"), false);
  const ths = I.threadsOf(entries, mineIn.filter((m) => m.po === "p2"), {});
  const th = ths.find((x) => x.lead === "lead-a");
  assert.ok(th);
  assert.equal(th.items.filter((e) => e.who === "me" && e.id === r.id).length, 1);
});

test("tlMemoKey changes when a phone record arrives for the room, not for another room", () => {
  const base = I.tlMemoKey(1, "p1", "", [], [], T0);
  assert.notEqual(I.tlMemoKey(1, "p1", "", I.remoteMine([rec()], []), [], T0), base);
  assert.equal(I.tlMemoKey(1, "p1", "", I.remoteMine([rec({ po: "p9" })], []), [], T0), base);
});

test("main.js: view() merges the phone records into the person's lines and the bubble shows the mark", () => {
  const view = MAIN.slice(MAIN.indexOf("try { mine = sharedNow(CHAT_KEY) ?? []; } catch {}"));
  const merge = view.indexOf("remoteMine(this.data?.remoteSent, leaders)");
  const into = view.indexOf("mine = [...(Array.isArray(mine) ? mine : []), ...phone]");
  assert.ok(merge > 0 && into > merge);
  assert.match(MAIN, /e\.phone \? "📱 휴대폰" : ""/);
});

test("main.js and inbox.cjs define remoteMine the same", () => {
  const take = (s) => s.slice(s.indexOf("function remoteMine("), s.indexOf("\n}\n", s.indexOf("function remoteMine(")));
  const cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
  assert.ok(take(MAIN).length > 100);
  assert.equal(take(MAIN), take(cjs));
});

test("#289 a phone line to a leader joins that leader's open thread; a leader with no thread yet starts one", () => {
  const me = (ms, text, to, over = {}) => ({ key: `me|${ms}|${text}`, who: "me", id: `d-${ms}`, at: ms, ms, ts: new Date(ms).toISOString(), text, to, kind: "chat", status: "sent", ...over });
  const ths = I.msgThreads([
    me(1000, "@lead-x 조사해 줘", "lead-x"),
    me(2000, "어디를 확인하면 돼?", "lead-x", { phone: true, direct: true, id: "r-2000-1" }),
    me(3000, "처음 보내는 글", "lead-y", { phone: true, direct: true, id: "r-3000-2" }),
  ]).filter((t) => t.kind === "m");
  assert.deepEqual(ths.map((t) => t.items.map((e) => e.text)), [["@lead-x 조사해 줘", "어디를 확인하면 돼?"], ["처음 보내는 글"]]);
});
