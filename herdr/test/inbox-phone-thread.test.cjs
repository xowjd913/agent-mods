// #324: the phone's read marks (remote/seen.json) and its replies in a 코디네이터 bubble's thread, as the desk takes them.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const T0 = Date.parse("2026-12-09T09:11:00Z");
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const hook = (kind, s, text, pid) => ({ ts: iso(s), kind, text, src: "hook", pid });
const lines = (...ls) => I.parsePoLines(ls.map((l) => JSON.stringify(l)).join("\n"));
const inThread = (ths, text) => ths.find((t) => t.items.some((x) => x.text === text)) ?? null;
const HC = '<hc from="t1jm">Request from another mediator</hc>';
const ASK = "DevNotes 쪽 규칙도 고칠까요?";
// What the bridge writes for a phone reply in a 코디네이터 bubble's thread (deliver + appendRemoteSent), as the desk reads it back.
const phoneRec = (n, s, quoteOf, text) => I.remoteSentRecord({ v: 1, id: `r-${T0}-${n}`, ts: iso(s), ms: T0 + s * 1000, text, line: I.poReplyLine({ root: { who: "po", text: quoteOf } }, text), to: "", po: "demo", kind: "chat", src: "phone" });
const mineOf = (...rs) => I.remoteMine(rs, []);

test("a phone sent record with the context line keeps its quote (rq); one without has none", () => {
  const r = phoneRec(1, 60, ASK, "그래 진행해");
  assert.equal(r.text, "그래 진행해");
  assert.equal(r.rq, ASK);
  assert.ok(r.line.startsWith("[Reply in the thread of your earlier message:"));
  const plain = I.remoteSentRecord({ v: 1, id: `r-${T0}-2`, ms: T0, text: "안녕", line: "안녕", po: "demo" });
  assert.equal(plain.rq, undefined);
});

test("poQuoteFits: the whole text, or its first 160 characters and an ellipsis", () => {
  const long = "가".repeat(200);
  assert.ok(I.poQuoteFits(ASK, ASK));
  assert.ok(I.poQuoteFits(`${long.slice(0, 160)}…`, long));
  assert.ok(I.poQuoteFits("a  b", "a\nb"));
  assert.ok(!I.poQuoteFits("다른 말", ASK));
  assert.ok(!I.poQuoteFits("", ASK));
});

test("a phone reply to a 코디네이터 line with no home goes to that line's thread, with the 코디네이터's answer", () => {
  const rec = phoneRec(1, 60, ASK, "그래 진행해");
  const mine = mineOf(rec);
  const e = I.timeline("demo", [], lines(hook("me", 29, HC, "A"), hook("say", 39, ASK, "A"), hook("me", 60.5, rec.line, "B"), hook("say", 70, "네, 진행합니다.", "B")), mine);
  assert.equal(e.filter((x) => x.who === "me" && !x.hc).length, 1, "the hook's copy of the line is the phone record (no double)");
  const ths = I.msgThreads(e, mine);
  const th = inThread(ths, ASK);
  assert.equal(th.root.who, "po");
  assert.deepEqual(th.items.map((x) => x.text), [ASK, "그래 진행해", "네, 진행합니다."]);
  assert.equal(ths.filter((t) => t.kind === "m").length, 1, "no thread of its own for the reply");
});

test("a phone reply to a 코디네이터 answer that is already in a message's thread goes to that thread", () => {
  const Q = "배포 상태 알려줘", A = "지금 배포는 끝났습니다. 다음은 문서입니다.";
  const rec = phoneRec(1, 100, A, "문서도 진행해");
  const mine = mineOf(rec);
  const e = I.timeline("demo", [], lines(hook("me", 10, Q, "A"), hook("say", 20, A, "A"), hook("me", 30, "다른 질문", "C"), hook("say", 40, "다른 답", "C"), hook("me", 100.5, rec.line, "D")), mine);
  const ths = I.msgThreads(e, mine);
  const th = inThread(ths, A);
  assert.equal(th.root.text, Q);
  assert.ok(th.items.some((x) => x.text === "문서도 진행해"), "the reply sits under the answer it quotes, not in the newer thread");
  assert.ok(!inThread(ths, "다른 질문").items.some((x) => x.text === "문서도 진행해"));
});

test("a long quote (cut with …) still finds its line; a quote matching nothing makes a new message as before", () => {
  const long = `${"긴 설명입니다 ".repeat(30)}끝`;
  const rec = phoneRec(1, 60, long, "확인");
  const e = I.timeline("demo", [], lines(hook("me", 29, HC, "A"), hook("say", 39, long, "A")), mineOf(rec));
  assert.equal(inThread(I.msgThreads(e, mineOf(rec)), "확인").root.who, "po");
  const lost = I.remoteSentRecord({ v: 1, id: `r-${T0}-9`, ms: T0 + 60000, text: "어디로?", line: I.poReplyLine({ root: { who: "po", text: "없던 말" } }, "어디로?"), po: "demo" });
  const e2 = I.timeline("demo", [], lines(hook("me", 29, HC, "A"), hook("say", 39, ASK, "A")), mineOf(lost));
  const th = inThread(I.msgThreads(e2, mineOf(lost)), "어디로?");
  assert.equal(th.root.text, "어디로?", "not lost: its own message");
});

test("readRemoteSeen keeps only valid keys and numbers; a missing or broken file is {}", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-seen-"));
  try {
    assert.deepEqual(I.readRemoteSeen(dir), {});
    fs.mkdirSync(path.join(dir, "remote"));
    fs.writeFileSync(path.join(dir, "remote", "seen.json"), "{bad");
    assert.deepEqual(I.readRemoteSeen(dir), {});
    fs.writeFileSync(path.join(dir, "remote", "seen.json"), JSON.stringify({ "ch:c1": 5.7, "ag:lead-a": 9, "zz:x": 3, "ch:bad id": 4, "ag:lead-b": -1, "ag:lead-c": "7" }));
    assert.deepEqual(I.readRemoteSeen(dir), { "ch:c1": 5, "ag:lead-a": 9 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("phoneSeen maps channel keys to their own room (#433: never another room of the folder) and leader keys to leaders; seenMax keeps the newer", () => {
  const chans = [{ id: "c1", name: "일반", po: "p1" }, { id: "c2", name: "둘", po: "p2" }];
  const ph = I.phoneSeen({ "ch:c1": 50, "ch:c2": 70, "ch:p3": 20, "ag:lead-a": 40, bad: 1 }, chans);
  assert.deepEqual(ph.rooms, { p1: 50, p2: 70, p3: 20 });
  assert.deepEqual(ph.leads, { "lead-a": 40 });
  assert.deepEqual(I.seenMax({ p1: 60, p9: 5 }, ph.rooms), { p1: 60, p9: 5, p2: 70, p3: 20 });
  assert.deepEqual(I.seenMax({ p1: 90 }, { p1: 70 }), { p1: 90 }, "a newer desk mark stays");
  assert.deepEqual(I.phoneSeen(null, null), { rooms: {}, leads: {} });
});

test("the main.js copies of the #324 helpers match inbox.cjs", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "mods", "inbox", "main.js"), "utf8");
  for (const f of [I.phoneSeen, I.seenMax, I.poQuoteFits, I.timeline, I.msgThreads]) assert.ok(src.includes(f.toString()), `${f.name} differs`);
  assert.ok(src.includes(`const PO_CTX_RE = ${I.PO_CTX_RE.toString()};`));
});

test("main.js view() lays the phone's marks over the desk's (tabs, the new-message divider, leader and message threads, the Inbox rows)", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "mods", "inbox", "main.js"), "utf8");
  assert.match(src, /const ph = phoneSeen\(this\.data\?\.remoteSeen, this\.data\?\.channels\);/);
  assert.match(src, /seen = seenMax\(seen, ph\.rooms\);/);
  assert.match(src, /const base = Math\.max\(snapBase\(snaps, pick, seen, now\), ph\.rooms\[pick\] \?\? 0\);/);
  assert.match(src, /sn\[x\.id\] = Math\.max\(Number\(tseen\[k\] \?\? seeds\[k\]\) \|\| 0, ph\.rooms\[pick\] \?\? 0, ph\.leads\[x\.id\] \?\? 0\);/);
  assert.match(src, /snM\[k\.slice\(mk\.length\)\] = Math\.max\(Number\(tseen\[k\]\) \|\| 0, ph\.rooms\[pick\] \?\? 0\);/);
  assert.match(src, /ph\?\.rooms\[id\] \?\? 0, ph\?\.leads\[l\.id\] \?\? 0\)/);
  assert.ok(!/putShared\(SEEN_KEY, [^)]*ph\b/.test(src), "the phone's marks are never written to the desk's store");
});
