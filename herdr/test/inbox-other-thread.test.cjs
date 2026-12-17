// #278: in "코디네이터 모름" (PO_OTHER, no 코디네이터) a reply typed in an open leader thread goes straight to that leader's own terminal as the "@<leader> text"
// line, exactly like a thread reply in a normal room; with no thread and no @leader nothing is sent. Fakes only; no terminal is touched.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const grab = (a, b) => { const i = MAIN.indexOf(a), j = MAIN.indexOf(b, i + a.length); assert.ok(i >= 0 && j > i, a); return MAIN.slice(i, j); };
const G = { ...I, shortName: (n) => String(n).replace(/^lead-/, ""), hubTag: () => "role=po", NAMES: { hubIdLabel: "po" }, NO_MEDIATOR: "NO_MEDIATOR", cutHead: I.cutHead, shellIntent: I.shellIntent };
const names = Object.keys(G);
const Desk = new Function(...names, `return (class { ${grab("  sendChat(c) {", "  // The chat footer:")} ${grab("  threadInRoom(terms, pick) {", "  // The channels of the file")} });`)(...names.map((k) => G[k]));

const TERMS = [
  { address: "p1", name: "", labels: { role: "po", po: "devnotes" } },
  { address: "t1", name: "lead-a", parent: "p1" },
  { address: "d1", name: "lead-direct" }, // parentless, no channel label: shown in "코디네이터 모름"
];
const OTHER = I.PO_OTHER;

// room: the room on screen; nav: the open thread (null = none); text: what the box holds
const send = (room, nav, text, terms = TERMS) => {
  const log = { deliver: [], say: [], wipe: 0 };
  const d = new Desk();
  Object.assign(d, {
    nav, pics: [], menu: null, mained: false, chat: { content: () => ({ text, tokens: [] }) },
    view: () => ({ pick: room, terms, tabs: [{ id: room }] }), roomAlias: () => ({}),
    say: (m) => log.say.push(m), wipe: () => { log.wipe++; }, deliver: (po, line, cx, rec) => { log.deliver.push({ po, line, rec }); return "sent"; },
  });
  d.sendChat({ notify() {} });
  return log;
};
const leaderThread = (room, lead) => ({ section: "channel", thread: lead, threadRoom: room, threadKind: null, threadLead: null });

test("코디네이터 모름: 열린 워커 스레드의 답은 @워커 줄로 그 워커 터미널에 가고 기록은 이 방의 것이다", () => {
  const log = send(OTHER, leaderThread(OTHER, "lead-direct"), "확인 완료");
  assert.deepEqual(log.say, []);
  assert.equal(log.deliver.length, 1);
  assert.equal(log.deliver[0].po, "d1");
  assert.equal(log.deliver[0].line, "@lead-direct 확인 완료");
  assert.equal(log.deliver[0].line, I.threadSendText("lead-direct", "확인 완료")); // the same shape as in a normal room
  const rec = log.deliver[0].rec;
  assert.equal(rec.po, OTHER); // the thread filters `mine` by the room: the bubble shows in this thread
  assert.equal(rec.to, "lead-direct");
  assert.deepEqual(rec.tos, ["lead-direct"]);
  assert.equal(rec.kind, "chat");
  assert.equal(rec.re, undefined); // a leader's thread, not a message's
  assert.equal(log.wipe, 1);
});

test("코디네이터 모름: 그 기록은 방 타임라인·스레드에 나오고 다시 보내기 길도 같은 워커 터미널이다", () => {
  const rec = send(OTHER, leaderThread(OTHER, "lead-direct"), "안녕").deliver[0].rec;
  const mine = [I.chatRecord(rec, "sent", 1000, "s")];
  const me = I.timeline(OTHER, [], [], mine, [], 2000).find((e) => e.who === "me");
  assert.equal(me?.to, "lead-direct");
  assert.equal(me.text, "@lead-direct 안녕");
  assert.equal(I.timeline("devnotes", [], [], mine, [], 2000).some((e) => e.who === "me"), false); // only this room's timeline shows it
  assert.deepEqual(I.chatTarget(TERMS, [rec.to], rec.po), { po: "d1", lead: "lead-direct" }); // recordPo: toLead -> chatTarget(list, [r.to], r.po)
});

test("코디네이터 모름: 스레드의 워커 터미널이 없으면 코디네이터에게 가지 않고 워커 없음 안내만 나온다", () => {
  const log = send(OTHER, leaderThread(OTHER, "lead-gone"), "안녕");
  assert.deepEqual(log.deliver, []);
  assert.deepEqual(log.say, ["gone 워커가 지금 열려 있지 않습니다. 코디네이터에게는 보내지 않았습니다."]);
});

test("코디네이터 모름: 스레드도 @워커도 없으면 예전처럼 보내지 않는다", () => {
  const log = send(OTHER, null, "안녕");
  assert.deepEqual(log.deliver, []);
  assert.match(log.say[0], /^받을 코디네이터를 먼저 고르세요/);
});

test("코디네이터 모름: 스레드 없이 글에 적은 살아 있는 @워커는 그 워커 터미널로 가고, 모르는 이름은 안 간다", () => {
  const ok = send(OTHER, null, "@lead-direct 안녕");
  assert.equal(ok.deliver[0].po, "d1");
  assert.equal(ok.deliver[0].line, "@lead-direct 안녕");
  assert.equal(ok.deliver[0].rec.po, OTHER);
  assert.deepEqual(send(OTHER, null, "@lead-gone 안녕").deliver, []);
});

test("코디네이터 모름: 스레드에서 한 번에 한 리더 · 명령 줄(!, /)은 워커에게 가지 않는다", () => {
  const two = send(OTHER, leaderThread(OTHER, "lead-direct"), "@lead-a 안녕");
  assert.deepEqual(two.deliver, []);
  assert.match(two.say[0], /한 번에 한 워커에게만/);
  for (const cmd of ["!ls", "/cost"]) {
    const log = send(OTHER, leaderThread(OTHER, "lead-direct"), cmd);
    assert.deepEqual(log.deliver, [], cmd); // no 코디네이터 here: a command line is refused like any send with no target
    assert.equal(log.say.length, 1, cmd);
  }
});

test("코디네이터 모름: 다른 방의 스레드는 닫힌 것으로 보고 보내지 않는다", () => {
  const log = send(OTHER, leaderThread("devnotes", "lead-direct"), "안녕");
  assert.deepEqual(log.deliver, []);
  assert.match(log.say[0], /방의 것이 아니어서 닫혔습니다/);
});

test("보통 방: 스레드 답은 그대로 @워커 줄로 그 워커 터미널에 가고 기록의 방은 그 방이다", () => {
  const log = send("devnotes", leaderThread("devnotes", "lead-a"), "확인 완료");
  assert.equal(log.deliver[0].po, "t1");
  assert.equal(log.deliver[0].line, "@lead-a 확인 완료");
  assert.equal(log.deliver[0].rec.po, "devnotes");
});

test("보통 방: 다른 방의 스레드는 여전히 막고, 스레드 없는 글은 방의 코디네이터로 간다", () => {
  const bad = send("devnotes", leaderThread(OTHER, "lead-a"), "안녕");
  assert.deepEqual(bad.deliver, []);
  assert.match(bad.say[0], /방의 것이 아니어서 닫혔습니다/);
  const plain = send("devnotes", null, "안녕");
  assert.equal(plain.deliver[0].po, "p1");
  assert.equal(plain.deliver[0].line, "안녕");
});

test("main.js: 스레드·@워커 계산이 방(PO_OTHER) 여부로 갈리지 않는다", () => {
  const sc = grab("  sendChat(c) {", "    if (!th && !mt && this.tplSend");
  assert.doesNotMatch(sc, /PO_OTHER/);
});
