// #219: a leader's thread inside a channel: grouping (threadsOf), the collapsed summary rows (threadRows) and the reply text (threadSendText).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const CJS = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8").replace(/\r\n/g, "\n");
const block = (s) => { const i = s.indexOf("// #219-threads:begin"), j = s.indexOf("// #219-threads:end"); assert.ok(i >= 0 && j > i); return s.slice(i, j); };

const rep = (lead, ms, kind = "done", extra = {}) => ({ key: `l|${lead}|${ms}|${kind}`, who: `l:${lead}`, ms, ts: String(ms), leader: lead, it: { kind, ms, ts: String(ms), title: `${lead} ${kind}` }, ...extra });
const me = (to, ms, text = "hi", extra = {}) => ({ key: `me|${ms}|${text}`, who: "me", id: `${ms}-`, ms, at: ms, text, to, kind: "chat", status: "sent", ...extra });

test("threadsOf: 워커별로 묶고 최근 활동 순으로 놓는다", () => {
  const th = I.threadsOf([rep("lead-a", 10), rep("lead-b", 20), rep("lead-a", 30), { key: "po|5", who: "po", ms: 5, text: "x", to: "" }]);
  assert.deepEqual(th.map((t) => t.lead), ["lead-a", "lead-b"]);
  assert.equal(th[0].reports, 2);
  assert.equal(th[0].replies, 1);
  assert.equal(th[0].last, 30);
  assert.equal(th[0].head.ms, 30);
  assert.equal(th[0].items.length, 2); // the PO's line without `to` / `about` is nobody's thread
});

test("threadsOf: 내 @ 말과 PO의 전달 답이 그 워커의 스레드에 들어간다", () => {
  const th = I.threadsOf([rep("lead-a", 10), me("lead-a", 20), me("lead-b", 25), { key: "po|30", who: "po", ms: 30, text: "r", to: "lead-a" }, { key: "po|31", who: "po", ms: 31, text: "r", to: "", about: "lead-a" }]);
  const a = th.find((t) => t.lead === "lead-a");
  assert.deepEqual(a.items.map((e) => e.ms), [10, 20, 30, 31]);
  assert.equal(a.replies, 3);
  assert.ok(!th.some((t) => t.lead === "lead-b")); // a leader with no report has no thread row
});

test("threadsOf: 안 읽은 것은 워커·PO의 글만, 읽은 시각 뒤의 것만 센다", () => {
  const entries = [rep("lead-a", 10), me("lead-a", 20), rep("lead-a", 30), { key: "w|lead-a", who: "l:lead-a", ms: 99, leader: "lead-a", waiting: "decision", wait: true }];
  assert.equal(I.threadsOf(entries)[0].unread, 2);
  assert.equal(I.threadsOf(entries, [], { "lead-a": 10 })[0].unread, 1);
  assert.equal(I.threadsOf(entries, [], { "lead-a": 30 })[0].unread, 0);
});

test("threadsOf: 열린 결정 카드는 open 과 waiting 으로 드러난다", () => {
  const th = I.threadsOf([rep("lead-a", 10, "decision", { waiting: "decision" }), rep("lead-b", 11)]);
  const a = th.find((t) => t.lead === "lead-a"), b = th.find((t) => t.lead === "lead-b");
  assert.equal(a.waiting, "decision");
  assert.equal(a.open.length, 1);
  assert.equal(b.waiting, "");
  assert.deepEqual(b.open, []);
});

test("threadsOf: 채팅 기록 줄은 항목에 없을 때만 더해진다", () => {
  const line = { id: "20-", ms: 20, at: 20, text: "yo", to: "lead-a", po: "p", kind: "chat", status: "sent" };
  assert.equal(I.threadsOf([rep("lead-a", 10)], [line])[0].items.length, 2);
  assert.equal(I.threadsOf([rep("lead-a", 10), me("lead-a", 20, "yo")], [line])[0].items.length, 2); // same id: not twice
  assert.equal(I.threadsOf([rep("lead-a", 10)], [{ ...line, to: "" }])[0].items.length, 1); // no leader named
});

test("threadsOf: 빈 입력은 빈 목록", () => {
  assert.deepEqual(I.threadsOf(), []);
  assert.deepEqual(I.threadsOf([]), []);
});

test("threadRows: 워커의 보고가 한 줄 요약으로 접히고 열린 카드는 남는다", () => {
  const entries = [rep("lead-a", 10), me("lead-a", 12), rep("lead-b", 15), rep("lead-a", 20, "decision", { waiting: "decision" }), rep("lead-a", 30)];
  const rows = I.threadRows(entries, I.threadsOf(entries));
  assert.deepEqual(rows.map((e) => e.key), ["me|12|hi", "th|lead-b", "l|lead-a|20|decision", "th|lead-a"]);
  assert.equal(rows[3].who, "thread");
  assert.equal(rows[3].lead, "lead-a");
  assert.equal(rows[3].thread.reports, 3);
  assert.equal(rows[3].ms, 30);
});

test("threadRows: 열린 카드가 가장 최근이면 요약 줄이 그 바로 아래에 온다", () => {
  const entries = [rep("lead-a", 10), rep("lead-a", 20, "decision", { waiting: "decision" })];
  assert.deepEqual(I.threadRows(entries, I.threadsOf(entries)).map((e) => e.key), ["l|lead-a|20|decision", "th|lead-a"]);
});

test("threadRows: 스레드가 없는 항목은 그대로 둔다", () => {
  const entries = [rep("lead-a", 10), { key: "po|1", who: "po", ms: 1, text: "x" }];
  assert.deepEqual(I.threadRows(entries, []).map((e) => e.key), entries.map((e) => e.key));
  assert.deepEqual(I.threadRows(undefined, undefined), []);
});

test("threadSendText: 스레드 답은 @워커 를 앞에 붙여 보낸다", () => {
  assert.equal(I.threadSendText("lead-x", "다음 단계 알려 줘"), "@lead-x 다음 단계 알려 줘");
  assert.equal(I.threadSendText("lead-x", "  줄1\n줄2 "), "@lead-x 줄1\n줄2");
  assert.equal(I.threadSendText("lead-x", "@lead-x 이미 부름"), "@lead-x 이미 부름");
  assert.equal(I.threadSendText("lead-x", "@lead-x"), "@lead-x");
  assert.equal(I.threadSendText("lead-x", "@lead-xy 다른 사람"), "@lead-x @lead-xy 다른 사람");
  assert.equal(I.threadSendText("lead-x", "   "), "");
  assert.equal(I.threadSendText("", "hi"), "");
});

test("threadSendText 결과는 parseMention 이 그 워커에게 가는 글로 읽는다", () => {
  const p = I.parseMention(I.threadSendText("lead-x", "진행 상황?"), ["lead-x"]);
  assert.deepEqual(p.to, ["lead-x"]);
  assert.equal(p.text, "@lead-x 진행 상황?"); // the mention stays in the text the PO reads
  assert.equal(p.empty, false);
});

test("#219-threads 블록은 main.js 와 inbox.cjs 가 같다", () => {
  assert.equal(block(MAIN), block(CJS));
});

// ---- UI wiring (main.js read as text, syncRoom run in a fake desk)
const grabM = (a, b) => { const i = MAIN.indexOf(a), j = MAIN.indexOf(b, i + a.length); assert.ok(i >= 0 && j > i, a); return MAIN.slice(i, j); };

test("스레드 UI: view 는 대화 화면의 전체 채널에서만 묶고 threads 를 돌려준다", () => {
  const vw = grabM("  view() {", "  markSeen() {");
  assert.match(vw, /this\.mained && !solo && pick/);
  assert.match(vw, /this\.roomThreads\(pick, this\.tlMemo\?\.key, raw, mineIn, sn\)/); // #219: through the per-room cache (shared with the Inbox)
  assert.match(grabM("  roomThreads(id, tlKey, entries, mineIn, sn) {", "  // The live terminal of a leader"), /out: threadsOf\(typeof entries === "function" \? entries\(\) : entries, mineIn\.filter\(\(m\) => m\?\.po === id\), sn\)/);
  assert.match(vw, /if \(filter === "all" && !who\) keep = rootRows\(keep, roots\)/); // #226 (the thread model): the channel shows the person's messages, the replies sit in their threads
  assert.match(vw, /this\.roomRoots\(pick, this\.tlMemo\?\.key, raw, mineIn, snM\)/);
  assert.match(vw, /entries, threads, roots, msgModel, asks:/);
});

test("스레드 UI: entryRow 머리줄은 그대로이고 thread 줄은 threadRow 로 간다", () => {
  assert.ok(MAIN.includes("  entryRow(t, e, v, cx) {\n"));
  assert.match(grabM("  entryRow(t, e, v, cx) {", "const id = tlId(e.key);"), /if \(e\.who === "thread"\) return this\.threadRow\(t, e, v, cx\);/);
  const row = grabM("  threadRow(t, e, v, cx) {", "  openThread(lead, cx, kind = \"lead\") {");
  assert.match(row, /답글 \$\{th\.replies\}개/);
  assert.match(row, /th\.replies > 0/);
  assert.match(row, /this\.openThread\(lead, c\)/);
  assert.match(row, /this\.jumpToCard\(th, c\)/); // #226: a lead-only thread (no message of the person before it) opens as a message thread, at its end (#273)
  assert.match(grabM("  jumpToCard(th, cx) {", "  closeThread("), /this\.openThread\(th\.key, cx, "m"\)/);
  assert.doesNotMatch(grabM("  jumpToCard(th, cx) {", "  closeThread("), /this\.tCard = (?!null)/); // #273: no card to jump to
  assert.doesNotMatch(row, /스레드의 카드로 가기/);
  assert.doesNotMatch(row, /#[0-9a-fA-F]{3,8}["'`]/); // no hard-coded colors
});

test("스레드 UI: threadView 는 ← 채널, 상태, 들여다보기, entryRow 로 그린 글, 자기 입력창을 가진다", () => {
  const tv = grabM("  threadView(t, v, cx) {", "  // #226 (the thread model): a message's thread");
  assert.match(tv, /← 채널/);
  assert.match(tv, /this\.closeThread\(c\)/);
  assert.match(tv, /this\.peek\(s\)/);
  assert.match(tv, /items\.map\(\(e\) => this\.entryRow\(t, e, v, cx\)\)/);
  assert.match(tv, /this\.chatBox\(t, v, /);
  assert.doesNotMatch(tv, /hc\(|hcSend|deliver/); // never straight to the leader
});

test("스레드 UI: 스레드 입력은 @워커 글로 PO 에게 가고 워커가 없어도 스레드에 기록된다", () => {
  const sc = grabM("  sendChat(c) {", "  // The chat footer:");
  assert.match(sc, /threadSendText\(th, raw\)/);
  assert.match(sc, /if \(th && !cmdLine && !named && !p\.to\.includes\(th\)\) p = \{ \.\.\.p, to: \[th, \.\.\.p\.to\] \}/); // #226: an @mention typed in a message's thread wins over the chip
  assert.match(sc, /\.\.\.\(mt \? \{ re: th0 \} : \{\}\)/); // #226: a send from a message's thread joins that thread
  assert.ok(sc.indexOf("chatTarget(terms, p.to, v.pick)") > sc.indexOf("to: [th, ...p.to]")); // #226: the thread leader joins the mentions first, so the target is that leader
  assert.doesNotMatch(sc, /hc\(["'`]send/);
});

test("스레드 UI: 열린 스레드는 방과 워커마다 자기 초안 칸을 쓴다 (nav 가 없으면 그대로)", () => {
  const src = grabM("  syncRoom(pick) {", "  wipe(key, st) {");
  const seen = [];
  const Desk = new Function("swapDraft", "editCore", "draftThreadKey", `return class D { ${src} diag() {} keep() {} }`)(
    (map, from, to, cur) => { seen.push([from, to]); return { map, load: null }; },
    () => ({}), I.draftThreadKey);
  const mk = (nav) => { const d = new Desk(); d.nav = nav; d.chat = { value: () => "", content: () => "", selected_range: () => null, set_value() {}, set_selected_range() {} }; d.pics = []; d.roomDrafts = new Map(); d.picBusyBy = new Map(); d.mirror = new Map(); return d; };
  const a = mk(undefined);
  a.syncRoom("r1"); a.syncRoom("r2");
  assert.deepEqual(seen.pop(), ["r1", "r2"]);
  const b = mk({ thread: null });
  b.syncRoom("r1"); b.nav = { thread: "lead-x" }; b.syncRoom("r1");
  assert.deepEqual(seen.pop(), ["r1", "r1\u0001t:lead-x"]);
  b.syncRoom("r1"); // another call with the thread still open does nothing
  b.nav = { thread: null }; b.syncRoom("r1");
  assert.deepEqual(seen.pop(), ["r1\u0001t:lead-x", "r1"]);
  // #281: the card's "lead:<name>" opens the same slot, and a slot kept under the old card key moves there
  const c = mk({ thread: null });
  c.roomDrafts = new Map([["r1\u0001t:lead:lead-y", { text: "쓰던 글" }]]);
  c.syncRoom("r1"); c.nav = { thread: "lead:lead-y" }; c.syncRoom("r1");
  assert.deepEqual(seen.pop(), ["r1", "r1\u0001t:lead-y"]);
  assert.deepEqual([...c.roomDrafts.keys()], ["r1\u0001t:lead-y"]);
});

// ---- review fixes (#219)
test("threadsOf: last 는 지어낸 기다림 항목을 빼고 센다", () => {
  const entries = [rep("lead-a", 10), rep("lead-a", 30), { key: "w|lead-a", who: "l:lead-a", ms: 99, leader: "lead-a", waiting: "decision", wait: true }];
  const a = I.threadsOf(entries)[0];
  assert.equal(a.last, 30);
  assert.equal(a.items.length, 3); // still shown
  assert.equal(I.threadsOf([{ key: "w|x", who: "l:lead-x", ms: 50, leader: "lead-x", wait: true }])[0].last, 0);
});

test("threadsOf: 안 읽은 개수는 워커 자신의 글만 센다 (PO 가 그 워커에게 한 말, 내 글은 아니다)", () => {
  const entries = [rep("lead-a", 10), me("lead-a", 20), { key: "po|30", who: "po", ms: 30, text: "r", to: "lead-a" }, { key: "po|31", who: "po", ms: 31, text: "r", to: "", about: "lead-a" }, rep("lead-a", 40)];
  const a = I.threadsOf(entries)[0];
  assert.equal(a.items.length, 5);
  assert.equal(a.unread, 2);
  assert.equal(I.threadsOf(entries, [], { "lead-a": 10 })[0].unread, 1);
});

test("threadSendText: ! 와 / 로 시작하는 줄은 @워커 를 붙이지 않는다", () => {
  assert.equal(I.threadSendText("lead-x", "!ls -la"), "!ls -la");
  assert.equal(I.threadSendText("lead-x", "  /compact "), "/compact");
  assert.equal(I.threadSendText("lead-x", "!"), "!");
  assert.equal(I.threadSendText("lead-x", "안녕 !ls"), "@lead-x 안녕 !ls"); // only a leading one
  assert.equal(I.threadCommand("!x"), true);
  assert.equal(I.threadCommand("/x"), true);
  assert.equal(I.threadCommand("@lead-x /x"), false);
  assert.equal(I.shellIntent(I.threadSendText("lead-x", "!pwd"))?.mode, "run"); // the #163 shell rule still sees the line
});

test("threadsRetime: 지어낸 기다림 항목만 새 시각으로 옮겨 스레드 끝에 둔다", () => {
  const th = I.threadsOf([rep("lead-a", 10), { key: "w|lead-a", who: "l:lead-a", ms: 20, leader: "lead-a", waiting: "decision", wait: true }, rep("lead-a", 20, "done")]);
  const out = I.threadsRetime(th, 500);
  assert.deepEqual(out[0].items.map((e) => e.ms), [10, 20, 500]);
  assert.equal(out[0].last, th[0].last); // the rest is the same object data
  const none = I.threadsOf([rep("lead-b", 1)]);
  assert.equal(I.threadsRetime(none, 9)[0], none[0]);
});

test("스레드 UI: 안 읽은 기준은 스레드 자신의 표시 시각이고 없을 때 한 번만 방 표시에서 심는다", () => {
  const vw = grabM("  view() {", "  markSeen() {");
  assert.doesNotMatch(vw, /Math\.max\(Number\(base\)/); // the room marker never wins over the thread's own
  assert.match(vw, /if \(tseen\[k\] === undefined\) seeds\[k\] = Number\(base\) \|\| 0/);
  assert.match(vw, /this\.lateWant\(THREAD_SEEN_KEY, seeds, "seed"\)/);
  assert.match(vw, /threadsRetime\(this\.thMemo\.out, now\)/); // threadsOf is memoized on the timeline key + the markers
  assert.match(vw, /this\.tlMemo\?\.key/);
});

test("스레드 UI: 스레드는 열린 방(threadRoom)을 기억하고 다른 방이면 닫으며 그런 글은 보내지 않는다", () => {
  const vw = grabM("  view() {", "  markSeen() {");
  assert.match(vw, /const ntGone = this\.nav\?\.threadKind === "m" \? !roots\.some\(\(x\) => x\.key === nt\) : !threads\.some\(\(x\) => x\.lead === nt\)/);
  assert.match(vw, /aliasOf\(this\.nav\.threadRoom \?\? ""\) !== pick \|\| ntGone/);
  assert.match(vw, /thread: null, threadRoom: null/);
  assert.match(grabM("  openThread(lead, cx, kind = \"lead\") {", "  closeThread(cx) {"), /thread: lead, threadRoom: room/);
  assert.match(grabM("  openInboxItem(r, c) {", "  // The pills of the sidebar rows"), /section: "inbox", channel: r\.channel, thread: r\.lead, threadRoom: ch\?\.po \?\? null/);
  const sc = grabM("  sendChat(c) {", "  // The chat footer:");
  assert.match(sc, /const th0 = this\.nav\?\.thread/);
  assert.match(sc, /th0 && \(\(!th && !mt\) \|\| !this\.threadInRoom\(terms, v\.pick\)\)/); // #219 review: through the #192 alias
  assert.ok(sc.indexOf("this.threadInRoom(terms, v.pick)") < sc.indexOf("chatTarget(terms, p.to, v.pick)")); // refused before any target is chosen
});

test("스레드 UI: 스레드 목록은 방 타임라인처럼 개수를 자르고 이전 보기를 둔다", () => {
  const tv = grabM("  threadView(t, v, cx) {", "  // #226 (the thread model): a message's thread");
  assert.match(tv, /MAX_ENTRIES \+ \(this\.moreN\.get\(room\) \?\? 0\)/);
  assert.match(tv, /who: "more", key: `more\|\$\{room\}`, n: all\.length - rows\.length, room/);
  assert.match(tv, /e\.waiting\)/);
});

test("스레드 UI: 명령 줄(! /)은 스레드에서도 @워커 를 앞에 붙이지 않고 워커에게 보냄 표시도 하지 않는다", () => {
  const sc = grabM("  sendChat(c) {", "  // The chat footer:");
  assert.match(sc, /cmdLine = Boolean\(th\) && threadCommand\(raw\)/);
});

// ---- review fixes (#219): the thread's room follows a #192 merge; a thread on screen counts as drawn
test("스레드: 방이 합쳐져도(별칭) 열린 스레드는 threadRoom 을 새 방으로 옮기고, sendChat 은 같은 별칭으로 비교한다", () => {
  const vw = grabM("  view() {", "  markSeen() {");
  assert.match(vw, /else if \(nt && this\.nav\.threadRoom !== pick\) this\.nav = \{ \.\.\.this\.nav, threadRoom: pick \}/);
  const sc = grabM("  sendChat(c) {", "  // The chat footer:");
  assert.match(sc, /!this\.threadInRoom\(terms, v\.pick\)/);
  assert.doesNotMatch(sc, /this\.nav\?\.threadRoom !== v\.pick/); // no raw compare any more
  assert.match(grabM("  threadInRoom(terms, pick) {", "  // The channels of the file"), /Object\.hasOwn\(alias, room\) \? alias\[room\] : room\) === pick/);
});

test("full(): drawnAt is set before the early return into mainShell, so a thread / Inbox / Agents view still counts as drawn", () => {
  const f = grabM("  full(cx) {", "const strip = this.windowed");
  const at = f.indexOf("this.drawnAt = Date.now()"), early = f.indexOf("return this.mainShell(");
  assert.ok(at > 0 && early > at, "drawnAt before the mainShell return");
  assert.equal((f.match(/this\.drawnAt = Date\.now\(\)/g) ?? []).length, 1);
  const ms = grabM("  markSeen() {", "  markThread(v = null, force = false) {");
  assert.match(ms, /this\.markThread\(v\)/); // markSeen reads the thread on screen
});

// ---- Inbox as a per-leader thread list + a thread chip + leader chips that open threads (#219 fix round 2)
const T = (s) => Date.parse(`2026-01-01T00:00:${String(s).padStart(2, "0")}Z`);
const lead = (name, owner, items) => ({ s: { leader: name, items: items.map((x) => ({ ts: new Date(x.ms).toISOString(), ...x })) }, owner });
const CH = [{ id: "p1", name: "결제", po: "p1" }, { id: "p2", name: "로그인", po: "p2" }, { id: "ch-x", name: "빈채널", po: null }];

test("inboxThreads: (채널, 워커)마다 한 줄, 최근 활동 순, PO 없는 채널은 줄이 없다", () => {
  const leaders = [lead("lead-a", "p1", [{ kind: "done", ms: T(5), title: "A 끝" }]), lead("lead-b", "p2", [{ kind: "done", ms: T(9), title: "B 끝" }]), lead("lead-a", "p2", [{ kind: "done", ms: T(7), title: "A 다른 채널" }])];
  const out = I.inboxThreads(CH, leaders, {}, [], {}, {}, T(30));
  assert.deepEqual(out.map((r) => r.key), ["p2|lead-b", "p2|lead-a", "p1|lead-a"]);
  assert.deepEqual(out.map((r) => r.channel), ["p2", "p2", "p1"]);
  assert.equal(out[0].preview, "B 끝");
  assert.equal(out[0].source, "thread");
  assert.deepEqual(I.inboxThreads(undefined, leaders, {}, []), []);
});

test("inboxThreads: 나의 말과 PO 말이 가장 새 것이면 미리보기에 나:/PO: 가 붙고, 그 워커를 부른 PO 줄은 언급이다", () => {
  const leaders = [lead("lead-a", "p1", [{ kind: "done", ms: T(5), title: "A 끝" }])];
  const mine = [{ po: "p1", ms: T(6), at: T(6), ts: new Date(T(6)).toISOString(), text: "진행은?", to: "lead-a", status: "sent", kind: "chat" }];
  let out = I.inboxThreads(CH, leaders, {}, mine, {}, {}, T(30));
  assert.equal(out[0].preview, "나: 진행은?");
  assert.equal(out[0].source, "thread");
  const po = { p1: [{ ts: new Date(T(8)).toISOString(), ms: T(8), kind: "say", text: "lead-a 에게 전했습니다", to: "lead-a" }] };
  out = I.inboxThreads(CH, leaders, po, mine, {}, {}, T(30));
  assert.equal(out[0].preview, "코디네이터: lead-a 에게 전했습니다");
  assert.equal(out[0].source, "mention");
  assert.equal(out.length, 1); // the PO's / the person's own lines that name no leader get no row of their own
});

test("inboxThreads: 안 읽은 수는 스레드 표시 시각이 먼저, 없으면 방 표시 시각에서 센다; 기다림이 드러난다", () => {
  const leaders = [lead("lead-a", "p1", [{ kind: "done", ms: T(5), title: "1" }, { kind: "decision", ms: T(9), title: "고르세요" }])];
  assert.equal(I.inboxThreads(CH, leaders, {}, [], {}, {}, T(30))[0].unread, 2);
  assert.equal(I.inboxThreads(CH, leaders, {}, [], {}, { p1: T(5) }, T(30))[0].unread, 1);
  assert.equal(I.inboxThreads(CH, leaders, {}, [], { "p1|lead-a": T(9) }, { p1: T(5) }, T(30))[0].unread, 0); // the thread's own marker wins
  assert.equal(I.inboxThreads(CH, leaders, {}, [], {}, {}, T(30))[0].waiting, "");
  const waits = { p1: [{ leader: "lead-a", ts: leaders[0].s.items[1].ts, kind: "decision" }, { leader: "lead-z", ts: "", kind: "verify" }] };
  const w = I.inboxThreads(CH, leaders, {}, [], {}, {}, T(30), waits);
  assert.equal(w[0].waiting, "decision");
  assert.equal(w.length, 1); // a leader with nothing but a wait (no report) has no row
});

test("threadSource / threadSourceLine / threadPreview", () => {
  assert.equal(I.threadSource({ who: "po", text: "x", to: "lead-a" }, "lead-a"), "mention");
  assert.equal(I.threadSource({ who: "po", text: "@lead-a 봐 주세요" }, "lead-a"), "mention");
  assert.equal(I.threadSource({ who: "po", text: "x", about: "lead-a" }, "lead-a"), "mention");
  assert.equal(I.threadSource({ who: "po", text: "x", to: "lead-b" }, "lead-a"), "thread");
  assert.equal(I.threadSource({ who: "l:lead-a", it: {} }, "lead-a"), "thread");
  assert.equal(I.threadSourceLine("thread", "결제"), "스레드 · #결제");
  assert.equal(I.threadSourceLine("mention", "결제"), "언급 · #결제");
  assert.equal(I.threadPreview({ who: "me", text: "\n  - 안녕" }), "나: 안녕");
  assert.equal(I.threadPreview({ who: "l:a", it: { title: "## 제목", text: "본문" } }), "제목");
  assert.equal(I.threadPreview({ who: "l:a", it: { text: "본문" } }), "본문");
});

test("스레드 UI: 받은함은 왼쪽 목록 + 오른쪽 스레드(받은함 구역 유지)이고 좁으면 목록을 스레드가 대신한다", () => {
  const iv = grabM("  inboxView(t, v, cx) {", "  // The UI mode's whole screen");
  assert.match(iv, /this\.inboxThreads\(v\)/);
  assert.match(iv, /threadSourceLine\(r\.source, /);
  assert.match(iv, /this\.openInboxItem\(r, c\)/);
  assert.match(iv, /r\.key === on/); // the selected row
  assert.match(iv, /this\.threadView\(t, v, cx\)/); // the same thread view as a channel's
  assert.match(iv, /wide \|\| !open/);
  assert.match(iv, /wide \|\| open/);
  assert.doesNotMatch(iv, /#[0-9a-fA-F]{3,8}["'`]/);
  assert.match(grabM("  inboxWide() {", "  // The Inbox view (master-detail)"), /INBOX_SPLIT_W/);
  const nr = grabM("  mainNeedsRoom(v) {", "  // The body of a channel");
  assert.match(nr, /this\.nav\.section !== "channel"\) return false/); // an Inbox thread has no room column either
});

test("스레드 UI: 받은함에서 연 스레드의 머리줄은 '스레드 · #채널' 이고 좁을 때만 ← 받은함 이 있다; 입력 위에 고정 @워커 칩", () => {
  const tv = grabM("  threadView(t, v, cx) {", "  // #226 (the thread model): a message's thread");
  assert.match(tv, /this\.nav\?\.section === "inbox"/);
  assert.match(tv, /스레드\$\{chName \? ` · #\$\{chName\}` : ""\}/);
  assert.match(tv, /inb && !this\.inboxWide\(\)/);
  assert.match(tv, /← 받은함/);
  assert.match(tv, /\.id\("thread-to-chip"\)/);
  assert.match(tv, /`@\$\{shortName\(lead\)\}`/);
  assert.match(tv, /여기서 보낸 글은 \$\{shortName\(lead\)\}의 터미널로 바로 들어갑니다\(워커에게 바로 보냅니다\)\./); // #226: straight to the leader
  assert.doesNotMatch(tv, /thread-hint/);
  assert.match(tv, /this\.chatBox\(t, v, div\(\)\.id\("thread-to-chip"\)/); // #226: the chip sits in the composer's toolbar (no row above it)
  assert.doesNotMatch(tv, /"thread-to"\)/);
  assert.doesNotMatch(tv, /on_click/); // the chip is not removable
});

test("#226: 방 위의 종류 칩 줄과 워커 줄은 없다(받은함 필터 줄은 남는다), view는 언제나 전체", () => {
  for (const gone of ["  filterBar(t, v) {", "  leaderBar(t, v) {", "  chipLeader(id, v, c) {", "  setWho(room, leader, c) {", "  setFilter(room, key, c) {"]) assert.ok(!MAIN.includes(gone), gone);
  for (const gone of ["this.filt", "this.who", "\"flt-reset\"", "`flt-${k}`", "`who-${id"]) assert.ok(!MAIN.includes(gone), gone);
  assert.match(MAIN, /const filter = "all", who = "";/);
  assert.ok(MAIN.includes("\"inbox-filter\""));
});

// #225: Inbox filter chips, sidebar PO row, channel fold, leader avatars.
test("#225 새 id와 상태 필드가 소스에 있다", () => {
  for (const id of ["inbox-filter", "inbox-next", "nav-po", "ch-fold", "ch-add"]) assert.ok(MAIN.includes(`"${id}"`), id);
  assert.match(MAIN, /this\.chFold = false/);
  assert.match(MAIN, /inbf-\$\{k\}/);
  // #226: the sidebar's bottom row is the channel's 코디네이터 (not "the picked PO"); a channel without one gets the NO_MEDIATOR notice
  const np = MAIN.slice(MAIN.indexOf("  navPo(t, v) {"), MAIN.indexOf("  // The narrow sidebar (SLIM_W)"));
  assert.match(np, /child\("코디네이터"\)/);
  assert.match(np, /this\.openMediator\(sel, c\)/);
  assert.match(np, /this\.chCur\(v\)\.sel/);
  assert.match(np, /this\.say\(NO_MEDIATOR, true\)/);
  assert.doesNotMatch(np, /pickPo/);
  assert.match(MAIN, /\.slice\(0, 3\)\.map\(\(x\) => div\(\)/); // leader avatars in the channel header
});

// #226 (the thread model): msgThreads attaches the agents' lines to the person's message they answer.
const po = (ms, text = "ok", extra = {}) => ({ key: `po|${ms}`, who: "po", ms, text, to: "", ...extra });
const auto = (lead, ms, body, extra = {}) => ({ key: `hc|${lead}|${ms}`, who: `l:${lead}`, ms, hc: true, leader: lead, it: { kind: "auto", ms, title: `[${lead}] 자동 전달`, body }, ...extra });
const mOf = (ths) => ths.filter((t) => t.kind === "m");

test("msgThreads: @ 없는 글의 코디네이터 답과, 코디네이터가 넘긴 워커의 답이 같은 스레드에 붙는다", () => {
  const root = me("", 10, "이거 해줘");
  const ths = I.msgThreads([root, po(20, "lead-a 에게 넘김", { to: "lead-a" }), rep("lead-a", 30, "say"), rep("lead-a", 40)]);
  assert.equal(ths.length, 1);
  assert.equal(ths[0].kind, "m");
  assert.equal(ths[0].root, root);
  assert.deepEqual(ths[0].items.map((e) => e.ms), [10, 20, 30, 40]);
  assert.equal(ths[0].replies, 3);
  assert.deepEqual(ths[0].repliers, ["lead-a", "po"]);
  assert.equal(I.msgReplyTo(ths[0]), "lead-a");
});

test("msgThreads: 코디네이터가 이름을 말하지 않고 넘긴 워커도 그 글 뒤에 처음 말하면 같은 스레드다", () => {
  const ths = I.msgThreads([me("", 10, "a"), po(15, "맡겼어요"), rep("lead-b", 30, "say")]);
  assert.equal(ths.length, 1);
  assert.deepEqual(ths[0].items.map((e) => e.ms), [10, 15, 30]);
});

test("msgThreads: 코디네이터의 전달(fwd)만 있는 글도 코디네이터 답을 받는다", () => {
  const ths = I.msgThreads([me("", 10, "a", { fwd: [{ to: "lead-a" }] }), po(20, "답"), rep("lead-a", 30, "say")]);
  assert.equal(mOf(ths).length, 1);
  assert.deepEqual(ths[0].items.map((e) => e.ms), [10, 20, 30]);
  assert.deepEqual(ths[0].targets, ["lead-a"]);
});

test("msgThreads: @워커 글은 그 워커의 다음 답을 받고, 아무 글도 없던 워커는 lead:<이름> 스레드가 된다", () => {
  const ths = I.msgThreads([rep("lead-c", 5, "say"), me("lead-a", 10, "@lead-a 해줘"), rep("lead-a", 20, "say"), rep("lead-c", 30)]);
  const a = ths.find((t) => t.kind === "m");
  assert.deepEqual(a.items.map((e) => e.ms), [10, 20]);
  const c = ths.find((t) => t.kind === "lead");
  assert.equal(c.key, "lead:lead-c");
  assert.equal(c.lead, "lead-c");
  assert.deepEqual(c.items.map((e) => e.ms), [5, 30]);
  assert.equal(I.msgReplyTo({ kind: "m", targets: ["lead-a"], repliers: [] }), "lead-a");
});

test("msgThreads: 스레드 안에서 보낸 글(re)은 그 스레드에 붙고, 그 워커의 다음 답도 거기로 간다", () => {
  const r1 = me("lead-a", 10, "첫 글");
  const k = I.rootKeyOf(r1);
  const ths = I.msgThreads([r1, rep("lead-a", 20, "say"), me("lead-b", 25, "다른 글"), me("lead-a", 30, "이어서", { re: k }), rep("lead-a", 40, "say")]);
  const t1 = ths.find((t) => t.key === k);
  assert.deepEqual(t1.items.map((e) => e.ms), [10, 20, 30, 40]);
  assert.equal(mOf(ths).length, 2);
});

test("msgThreads: 알려진 한계 - 답하기 전에 같은 워커에게 두 번 보내면 답은 두 번째 글에 붙는다", () => {
  const ths = I.msgThreads([me("lead-a", 10, "하나"), me("lead-a", 20, "둘"), rep("lead-a", 30, "say")]);
  assert.deepEqual(ths.map((t) => t.items.length), [1, 2]);
});

test("msgThreads: 자동 전달은 답으로 세지 않고 칩(⚙️ / ⚠️)만 정한다 (#226 F: 추정 결정·확인이어도 ❓는 없다)", () => {
  const base = [me("lead-a", 10, "해줘")];
  const w = I.msgThreads([...base, auto("lead-a", 20, "- 핵심: 구현 중")])[0];
  assert.equal(w.replies, 0);
  assert.equal(w.agentReplies, 0);
  assert.equal(I.msgStatus(w), "work");
  const q = I.msgThreads([...base, auto("lead-a", 20, "- 핵심: 골라 주세요 (추정: 결정 필요)")])[0];
  assert.equal(I.msgStatus(q), "work");
  const x = I.msgThreads([...base, auto("lead-a", 20, "- 핵심: API Error: 529 overloaded")])[0];
  assert.equal(I.msgStatus(x), "err");
  assert.match(x.err, /API Error/);
  assert.match(I.msgErr(x), /API Error/);
  const done = I.msgThreads([...base, auto("lead-a", 20, "- 핵심: 구현 중"), rep("lead-a", 30, "say")])[0];
  assert.equal(done.auto, null); // a reply after the auto-forward clears its chip
  assert.equal(I.msgStatus(done), "");
  assert.equal(I.msgStatus(I.msgThreads(base)[0]), "eyes");
});

test("msgStatus: 이 글을 열어 둔 에이전트가 지금 일하면 답이 있어도 ⚙️, 다른 글의 에이전트나 쉬는 에이전트는 칩을 안 바꾼다", () => {
  const th = I.msgThreads([me("lead-a", 10, "해줘"), rep("lead-a", 20, "say")])[0];
  assert.deepEqual(th.holds, ["lead-a"]);
  assert.equal(I.msgStatus(th, { working: new Set(["lead-a"]) }), "work");
  assert.equal(I.msgStatus(th, { working: new Set(["lead-b"]) }), "");
  assert.equal(I.msgStatus(th), "");
  assert.equal(I.msgStatus(th, { working: new Set(["lead-a"]), err: new Map([["lead-a", "API Error"]]) }), "err"); // ⚠️ still wins
});

test("msgThreads/msgStatus (#226 E): 스레드 안에서 내가 단 답글이 상태를 다시 켜고(👀 / ⚙️), 그 뒤 에이전트 답이 오면 꺼진다", () => {
  const root = me("lead-a", 10, "해줘");
  const answered = I.msgThreads([root, rep("lead-a", 20, "say")])[0];
  assert.equal(answered.mine, root);
  assert.equal(answered.answered, true);
  assert.equal(I.msgStatus(answered), "");
  const reply = me("", 30, "하나 더", { re: root.id });
  const again = I.msgThreads([root, rep("lead-a", 20, "say"), reply])[0];
  assert.equal(again.mine, reply, "my newest message in the thread carries the status");
  assert.equal(again.answered, false);
  assert.equal(I.msgStatus(again), "eyes");
  assert.equal(I.msgStatus(again, { working: new Set(["lead-a"]) }), "work", "the agent holding the thread works on the reply: ⚙️ again");
  const done = I.msgThreads([root, rep("lead-a", 20, "say"), reply, rep("lead-a", 40, "say")])[0];
  assert.equal(done.answered, true);
  assert.equal(I.msgStatus(done), "", "its answer clears the chips");
  // an auto-forward before my reply no longer counts; one after it does
  const stale = I.msgThreads([root, auto("lead-a", 20, "- 핵심: 골라 주세요 (추정: 결정 필요)"), reply])[0];
  assert.equal(stale.auto, null);
  assert.equal(I.msgStatus(stale), "eyes");
  const fresh = I.msgThreads([root, reply, auto("lead-a", 40, "- 핵심: 구현 중")])[0];
  assert.equal(I.msgStatus(fresh), "work");
});

test("rootRows (#226 D): 채널에는 내 글과 그 아래 root-meta 줄만 남고, 기다리는 카드는 그 글의 스레드에서 열려 있다", () => {
  const card = { key: "w|lead-a", who: "l:lead-a", ms: 40, leader: "lead-a", waiting: "decision", wait: true };
  const entries = [me("lead-a", 10, "해줘"), rep("lead-a", 20, "say"), auto("lead-a", 30, "- 핵심: x"), card];
  const ths = I.msgThreads(entries);
  const rows = I.rootRows(entries, ths);
  assert.deepEqual(rows.map((e) => e.who), ["me", "root-meta"]);
  assert.ok(ths[0].items.includes(card), "the card is a reply in its thread");
  assert.ok(ths[0].open.includes(card), "and still open there");
  assert.equal(I.msgStatus(ths[0]), "decision");
  assert.deepEqual(I.MSG_CHIP.decision.slice(0, 2), ["❓", "결정 필요"]);
  const v = I.msgThreads([...entries.slice(0, 3), { ...card, waiting: "verify" }])[0];
  assert.equal(I.msgStatus(v), "verify");
  assert.deepEqual(I.MSG_CHIP.verify.slice(0, 2), ["✅", "확인 필요"]);
  assert.equal(I.msgStatus({ open: [{ waiting: "verify" }, { waiting: "decision" }] }), "decision", "결정 필요 wins");
  assert.ok(!rows.some((e) => I.isAuto(e)));
});

test("rootRows (#226 D): 결정·확인 카드는 어느 경로로도 채널 줄이 되지 않는다(내 글 스레드, 스레드 답글 뒤, lead:<이름> 스레드)", () => {
  for (const kind of ["decision", "verify"]) {
    const card = (ms) => ({ ...rep("lead-a", ms, kind), waiting: kind });
    // (1) a card answering my message, (2) a card after a reply typed in that thread
    const root = me("lead-a", 10, "해줘");
    const a = [root, rep("lead-a", 20, "say"), card(30)];
    const b = [...a.slice(0, 2), me("lead-a", 25, "더 해줘", { re: root.key }), card(30)];
    // (3) no message of mine to that leader: the card falls back to its own "lead:lead-a" thread
    const c = [rep("lead-a", 20, "start"), card(30)];
    for (const [name, entries] of [["root", a], ["reply", b], ["lead", c]]) {
      const ths = I.msgThreads(entries);
      const rows = I.rootRows(entries, ths);
      assert.ok(!rows.some((e) => e.waiting), `${kind}/${name}: no card row in the channel: ${rows.map((e) => e.who)}`);
      const th = ths.find((x) => x.open.length);
      assert.ok(th && th.items.some((e) => e.waiting === kind), `${kind}/${name}: the card is a reply in a thread`);
      assert.equal(I.msgStatus(th), kind, `${kind}/${name}: the root's chip`);
      assert.ok(rows.some((e) => e.thread === th), `${kind}/${name}: the channel keeps the one row that opens it (root-meta or thread row)`);
    }
    assert.equal(I.msgThreads(c)[0].key, "lead:lead-a");
  }
  assert.deepEqual(I.MSG_CHIP.decision.slice(0, 2), ["❓", "결정 필요"]);
  assert.deepEqual(I.MSG_CHIP.verify.slice(0, 2), ["✅", "확인 필요"]);
});

// #226 (F) tests: leader reports are thread replies, raw AI-to-AI traffic folds, a 코디네이터 restatement is no second copy, an auto-forward never waits.
const jl = (...xs) => xs.map((x) => JSON.stringify(x)).join("\n");
const AT = (m) => new Date(Date.UTC(2026, 0, 1, 0, m)).toISOString();

test("F: 워커 보고는 그 글의 스레드 답이고, @ 없는 글 뒤 30분(HUB_ROUTE_MS)이 지난 첫 말은 그 글로 가지 않는다", () => {
  const M = I.HUB_ROUTE_MS;
  assert.equal(M, 30 * 60 * 1000);
  const ths = I.msgThreads([me("lead-a", 10, "해줘"), rep("lead-a", 20, "done")]);
  assert.equal(ths.length, 1); // no "lead:" thread: the report is the message's reply, not a channel row of its own
  assert.equal(ths[0].replies, 1);
  const near = mOf(I.msgThreads([me("", 10, "누가 해줘"), rep("lead-b", 10 + M, "start")]));
  assert.equal(near[0].replies, 1);
  const far = I.msgThreads([me("", 10, "누가 해줘"), rep("lead-b", 11 + M, "start")]);
  assert.equal(mOf(far)[0].replies, 0);
  assert.ok(far.some((t) => t.key === "lead:lead-b"));
});

test("F: 에이전트 간 원문(<hc> 워커 말, 자동 전달)은 한 줄로 접히고, 정식 보고는 보이며, 자동 전달은 칩만 ⚙️로 바꾼다", () => {
  const say = { key: "hc|20|lead-a", who: "l:lead-a", ms: 20, hc: true, leader: "lead-a", it: { kind: "say", ms: 20, title: "중간 메모" } };
  const items = [me("lead-a", 10, "해줘"), say, auto("lead-a", 25, "- 핵심: 구현 중"), rep("lead-a", 30, "done")];
  assert.ok(I.isRaw(say) && I.isRaw(items[2]) && !I.isRaw(items[3]));
  const shut = I.rawFold(items, "m:k", false);
  assert.deepEqual(shut.map((e) => e.who), ["me", "fold", "l:lead-a"]);
  assert.equal(shut[1].n, 2);
  assert.equal(shut[1].key, "raw|m:k");
  assert.equal(I.rawFold(items, "m:k", true).length, 5);
  assert.equal(I.rawFold([items[0], items[3]], "m:k", false).length, 2); // nothing raw: no fold line
  const th = I.msgThreads(items.slice(0, 3))[0];
  assert.equal(th.replies, 0); // raw lines are no shown replies
  assert.equal(I.msgStatus(th), "work");
});

test("F: 코디네이터가 같은 보고를 되풀이한 줄은 그리지도 세지도 않고, 덧붙인 말이 있으면 남긴다(키: pid, 없으면 10분 안 워커 이름+보고 종류)", () => {
  const r = { leader: "lead-a", ms: 1000, it: { kind: "done", title: "[lead-a] 완료", body: "로그인 버그 수정 PR 올림" } };
  const same = { ms: 2000, text: "lead-a 완료 보고: 로그인 버그 수정 PR 올림" };
  const more = { ms: 2000, text: "lead-a 완료 보고: 로그인 버그 수정 PR 올림. 제 추천은 오늘 병합하고 다음 단계로 배포 일정을 잡는 것입니다" };
  const late = { ms: 1000 + 11 * 60 * 1000, text: same.text };
  assert.deepEqual([...I.restatedSays([r], [same, more, late], new Map())], [0]);
  // by the prompt id: the hub's reply to the prompt that was the report's <hc> copy, even with no leader name in it
  const copyLine = { me: true, ms: 1100, pid: "p1", text: "[lead-a] 완료" };
  const reply = { ms: 1200, pid: "p1", text: "로그인 버그 수정 PR 올림" };
  assert.deepEqual([...I.restatedSays([r], [copyLine, reply], new Map([[0, r]]))], [1]);
  // an auto-forward is no key: the 코디네이터's words about it stay
  const ar = { leader: "lead-a", ms: 1000, it: { kind: "auto", title: "[lead-a] 자동 전달", body: "구현 중" } };
  assert.equal(I.restatedSays([ar], [{ ms: 2000, text: "lead-a 자동 전달: 구현 중" }], new Map()).size, 0);
  // counted once: roomUnread counts the report, not its restatement
  const s1 = { leader: "lead-a", items: [{ ...r.it, ts: AT(0), ms: 1000 }] };
  assert.equal(I.roomUnread("p1", [{ s: s1, owner: "p1" }], [same], 0), 1);
  assert.equal(I.roomUnread("p1", [{ s: s1, owner: "p1" }], [more], 0), 2);
});

test("F: 제목이 '자동 전달'로 끝나는 줄은 종류(verify·decision·done)와 상관없이 자동 전달: 카드·대기 칩·안 읽음이 없다", () => {
  const body = "- 핵심: 끝났습니다 (추정: 최종 확인 요청)";
  for (const kind of ["verify", "decision"]) {
    const s = I.summarize("lead-x", jl({ ts: AT(0), kind: "start", leader: "lead-x", title: "[lead-x] 시작", body: "b" }, { ts: AT(1), kind, leader: "lead-x", title: "[lead-x] 자동 전달", body }));
    const it = s.items[0];
    assert.equal(it.kind, "auto");
    assert.equal(it.guess, kind);
    assert.equal(s.open, null); // no 결정 필요 / 확인 card
    assert.equal(s.ask, null);
    assert.equal(s.autoWait, true); // the wait label it set is no wait
    // the wait= label the forward set is ignored (leaderWait), so no waiting entry; the thread gets ⚙️, never ❓ / ✅; never unread
    I.setAutoWaits([s]);
    assert.equal(I.leaderWait({ name: "lead-x", labels: { wait: kind } }), "");
    assert.equal(I.leaderWait({ name: "lead-y", labels: { wait: kind } }), kind);
    I.setAutoWaits([]);
    assert.equal(I.leaderWait({ name: "lead-x", labels: { wait: kind } }), kind);
    const tl = I.timeline("p1", [{ s, owner: "p1" }], [], [{ po: "p1", ms: Date.parse(AT(0)) - 1, ts: AT(0), text: "해줘", to: "lead-x", status: "sent" }]);
    assert.equal(tl.filter((e) => e.waiting).length, 0);
    const th = I.msgThreads(tl).find((t) => t.kind === "m");
    assert.ok(!["decision", "verify", "ask"].includes(I.msgStatus(th)));
    assert.equal(I.msgStatus(th), "work");
    assert.equal(I.roomUnread("p1", [{ s, owner: "p1" }], [], Date.parse(AT(0)) + 1), 0);
    assert.equal(I.unreadCount(tl, Date.parse(AT(0)) + 1), 0);
  }
  // the Stop hook's forward through report (PO mode): any kind, title ending in 자동 전달
  const d = I.parseLines(jl({ ts: AT(1), kind: "done", leader: "lead-x", title: "[lead-x] 자동 전달", body: "b" }))[0];
  assert.equal(d.kind, "auto");
  assert.equal(d.guess, undefined);
  // answered closes the guessed forward: the label it set is gone, no autoWait
  const a = I.summarize("lead-x", jl({ ts: AT(1), kind: "verify", leader: "lead-x", title: "[lead-x] 자동 전달", body: "b" }, { ts: AT(2), kind: "answered", leader: "lead-x", title: "[lead-x] 답 받음", body: "verify" }));
  assert.equal(a.autoWait, false);
  // a real ask then a plain forward (which sets no label): the label is the real ask's, so it still waits
  const r = I.summarize("lead-x", jl({ ts: AT(1), kind: "decision", leader: "lead-x", title: "[lead-x] 결정 필요", body: "- 1안: a\n- 2안: b\n추천: 1안" }, { ts: AT(2), kind: "auto", leader: "lead-x", title: "[lead-x] 자동 전달", body: "- 핵심: 기다림" }));
  assert.equal(r.autoWait, false);
  assert.equal(r.open?.kind, "decision");
});

// #226: a leader's short 시작 / 재개 / 멈춤 report that reached the hub only as <hc from=...> (no formal item in this room) is that report, a visible
// reply in the thread; a plain <hc> line of the same leader stays a raw line that folds.
test("F: <hc>로만 온 '[워커] 재개' 보고는 접히지 않는 스레드 답이고, 보통 <hc> 말은 그대로 접힌다", () => {
  const T = Date.parse("2026-12-01T00:00:00Z");
  const says = I.parsePoLines(jl(
    { ts: new Date(T + 60000).toISOString(), kind: "me", text: '<hc from="lead-a">[lead-a] 재개\n원인: 설정 파일이 빠져 다시 시작합니다</hc>', src: "hook", pid: "p-r1" },
    { ts: new Date(T + 120000).toISOString(), kind: "me", text: '<hc from="lead-a">중간 메모입니다</hc>', src: "hook", pid: "p-r2" },
  ));
  const tl = I.timeline("demo", [], says, [], [], T + 600000).filter((e) => e.hc);
  assert.equal(tl.length, 2);
  const [res, say] = tl;
  assert.equal(res.it.kind, "resume");
  assert.match(res.it.body, /^원인: 설정 파일이 빠져/);
  assert.equal(say.it.kind, "say");
  assert.ok(!I.isRaw(res), "the hc-only report is no raw line");
  assert.ok(I.isRaw(say), "a plain hc line stays raw");
  const root = me("lead-a", T, "해줘");
  const th = mOf(I.msgThreads([root, res, say]))[0];
  assert.equal(th.replies, 1, "the report counts as the thread's reply");
  const shut = I.rawFold(th.items, "m:k", false);
  assert.ok(shut.includes(res), "the report is drawn while the raw line folds");
  assert.equal(shut.find((e) => e.who === "fold")?.n, 1);
});

test("#250: 다음 일을 새 글로 받은 뒤 올린 이전 이슈·PR의 정식 보고는 그 이슈를 다룬 예전 스레드로 가고, 새 글은 계속 그 워커의 답 자리다", () => {
  const old = me("", 10, "사이드바 다듬어줘", { fwd: [{ to: "lead-a" }] });
  const r1 = rep("lead-a", 20, "say", { it: { kind: "say", ms: 20, title: "[lead-a] 답", body: "#250 에 넣겠습니다" } });
  const next = me("", 30, "다음 작업: 작업 중 칩", { fwd: [{ to: "lead-a" }] });
  const verify = rep("lead-a", 40, "verify", { it: { kind: "verify", ms: 40, title: "[lead-a] 최종 확인 요청", body: "정리", link: "https://github.com/o/r/pull/250" } });
  const relay = { key: "po|45", who: "po", ms: 45, text: "(따로 할 일 없음)", to: "", about: "lead-a" };
  const start = rep("lead-a", 50, "start", { it: { kind: "start", ms: 50, title: "[lead-a] 시작", body: "#250과 따로 #251 로 진행: https://github.com/o/r/issues/251" } });
  const say = rep("lead-a", 60, "say", { it: { kind: "say", ms: 60, title: "[lead-a] 답", body: "칩 위치는 반응 옆" } });
  const ths = I.msgThreads([old, r1, next, verify, relay, start, say]);
  const a = ths.find((t) => t.root === old), b = ths.find((t) => t.root === next);
  assert.deepEqual(a.items.map((e) => e.ms), [10, 20, 40, 45]); // the #250 report and the 코디네이터's line about it
  assert.deepEqual(b.items.map((e) => e.ms), [30, 50, 60]); // the #251 start (no thread named #251 before) and later says stay with the new message
  assert.equal(ths.length, 2);
  // the older message was only handed to the leader (no line of its own there yet) and named #250 itself: still the report's home
  const old2 = me("", 10, "#250 다듬어줘", { fwd: [{ to: "lead-a" }] });
  const t2 = I.msgThreads([old2, next, verify]);
  assert.deepEqual(t2.find((t) => t.root === old2).items.map((e) => e.ms), [10, 40]);
});

test("#250: 지금 스레드가 이미 그 번호를 다뤘거나, 링크에 번호가 없거나(본문만), say·자동 전달이면 보고는 옮겨 가지 않는다", () => {
  const old = me("lead-a", 10, "#250 해줘");
  const r1 = rep("lead-a", 20, "start", { it: { kind: "start", ms: 20, title: "[lead-a] 시작", body: "#250" } });
  const next = me("lead-a", 30, "#250 에 이것도");
  const v = rep("lead-a", 40, "verify", { it: { kind: "verify", ms: 40, title: "[lead-a] 최종 확인 요청", body: "정리", link: "https://github.com/o/r/pull/250" } });
  assert.deepEqual(I.msgThreads([old, r1, next, v]).find((t) => t.root === next).items.map((e) => e.ms), [30, 40]);
  const next2 = me("lead-a", 30, "다른 것");
  const plain = rep("lead-a", 40, "done", { it: { kind: "done", ms: 40, title: "[lead-a] 완료", body: "#250 끝" } }); // a number in the body only
  assert.deepEqual(I.msgThreads([old, r1, next2, plain]).find((t) => t.root === next2).items.map((e) => e.ms), [30, 40]);
  const s = rep("lead-a", 40, "say", { it: { kind: "say", ms: 40, title: "[lead-a] 답", body: "#250 얘기", link: "https://github.com/o/r/pull/250" } });
  assert.deepEqual(I.msgThreads([old, r1, next2, s]).find((t) => t.root === next2).items.map((e) => e.ms), [30, 40]);
  const au = rep("lead-a", 40, "auto", { it: { kind: "auto", ms: 40, title: "[lead-a] 자동 전달", body: "#250 구현 중", link: "https://github.com/o/r/pull/250" } });
  assert.deepEqual(I.msgThreads([old, r1, next2, au]).find((t) => t.root === next2).items.map((e) => e.ms), [30, 40]);
});

test("msgReplyTo: 스레드에 워커가 있으면 코디네이터가 마지막에 답해도 워커에게, 워커 터미널이 없으면 코디네이터에게", () => {
  assert.equal(I.msgReplyTo({ kind: "m", repliers: ["po", "lead-a"], targets: [] }), "lead-a");
  assert.equal(I.msgReplyTo({ kind: "m", repliers: ["po", "lead-a"], targets: [] }, new Set()), "");
  assert.equal(I.msgReplyTo({ kind: "m", repliers: ["po"], targets: ["lead-b"] }, new Set(["lead-b"])), "lead-b");
  assert.equal(I.msgReplyTo({ kind: "m", repliers: ["po"], targets: [] }), "");
});
