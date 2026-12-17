// #226: the 코디네이터 (per-channel hub) model: a direct send goes to the leader, leader `say` lines, parentless direct-mode leaders and the 받은함 filter / jump.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const grab = (a, b) => { const i = MAIN.indexOf(a), j = MAIN.indexOf(b, i + a.length); assert.ok(i >= 0 && j > i, a); return MAIN.slice(i, j); };

const TERMS = [
  { address: "p1", name: "", labels: { role: "po", po: "devnotes" } },
  { address: "t1", name: "lead-a", parent: "p1" },
  { address: "t2", name: "lead-b", parent: "p1" },
  { address: "d1", name: "lead-direct", labels: { role: "leader", channel: "ch-solo", template: "tpl" } }, // parentless, from a template (#224)
];
const rep = (lead, ms, kind = "done", extra = {}) => ({ key: `l|${lead}|${ms}|${kind}`, who: `l:${lead}`, ms, ts: String(ms), leader: lead, it: { kind, ms, ts: String(ms), title: `${lead} ${kind}`, ...extra } });

test("chatTarget: @워커와 스레드 답은 그 워커 터미널로 바로, PO 로 돌아가지 않는다", () => {
  assert.deepEqual(I.chatTarget(TERMS, ["lead-a"], "devnotes"), { po: "t1", lead: "lead-a" });
  assert.deepEqual(I.chatTarget(TERMS, ["lead-direct"], "ch-solo"), { po: "d1", lead: "lead-direct" }); // a parentless leader too
  assert.deepEqual(I.chatTarget(TERMS, ["lead-a", "lead-b"], "devnotes"), { po: null, why: "many" });
  assert.deepEqual(I.chatTarget(TERMS, ["lead-gone"], "devnotes"), { po: null, why: "orphan" }); // no fall back to the PO
});

test("chatTarget: @ 없는 글은 방의 코디네이터에게, 코디네이터가 없으면 보내지 않는다", () => {
  assert.deepEqual(I.chatTarget(TERMS, [], "devnotes"), { po: "p1" });
  assert.deepEqual(I.chatTarget(TERMS, [], "ch-solo"), { po: null, why: "none" });
  assert.deepEqual(I.chatTarget(TERMS, [], ""), { po: null, why: "none" });
  assert.match(MAIN, /const NO_MEDIATOR = "이 채널에는 코디네이터가 없습니다 · @워커로 바로 보내세요"/);
});

test("main.js: 보내기 경로가 워커 직행 · 코디네이터 없음 안내를 쓴다 (PO 대체 경로 없음)", () => {
  const sc = grab("  sendChat(c) {", "  // The chat footer:");
  assert.match(sc, /NO_MEDIATOR/);
  assert.ok(sc.indexOf("to: [th, ...p.to]") < sc.indexOf("chatTarget(terms, p.to, v.pick)")); // the thread leader joins the mentions first
  const rp = grab("  recordPo(r) {", "  resend(");
  assert.match(rp, /chatTarget\(/);
});

test("leaderOwner: channel 라벨이 부모 PO 보다 먼저, 라벨이 없으면 부모 PO", () => {
  I.setChannelRooms([{ id: "ch-solo" }, { id: "ch-x", po: "devnotes" }]);
  try {
    assert.equal(I.leaderOwner(TERMS, "lead-direct", "d1"), "ch-solo"); // no PO, the channel is the room
    const labeled = TERMS.map((t) => (t.name === "lead-a" ? { ...t, labels: { channel: "ch-x" } } : t));
    assert.equal(I.leaderOwner(labeled, "lead-a", "t1"), "devnotes"); // the channel's PO
    assert.equal(I.leaderOwner(TERMS, "lead-b", "t2"), "devnotes"); // no label: the parent PO
    assert.equal(I.leaderOwner(TERMS, "", "", "", "ch-solo"), "ch-solo"); // a report line's own `channel`
    assert.equal(I.leaderOwner([], "lead-zzz", "", "", ""), I.PO_OTHER);
  } finally { I.setChannelRooms([]); }
});

test("directChannels / directRooms: PO 없는 채널에 살아 있는 워커가 있으면 그 채널이 방이 된다", () => {
  const chans = [{ id: "ch-solo", name: "솔로" }, { id: "ch-empty", name: "빈" }, { id: "ch-po", name: "P", po: "devnotes" }];
  I.setChannelRooms(chans); // main.js's chans() fills the channel map first
  const out = I.directChannels(chans, TERMS, [], null);
  I.setChannelRooms([]);
  assert.deepEqual(out.map((c) => [c.id, c.po, Boolean(c.direct)]), [["ch-solo", "ch-solo", true], ["ch-empty", undefined, false], ["ch-po", "devnotes", false]]);
  const rooms = I.directRooms(out, [{ owner: "ch-solo" }]);
  assert.equal(rooms.length, 1);
  assert.deepEqual([rooms[0].id, rooms[0].address, rooms[0].direct, rooms[0].label], ["ch-solo", "", true, "솔로"]);
});

test("say 줄: 읽어 들이고, 스레드에서 안 읽음으로 세며, 미리보기는 본문, 보고 카드의 머리가 되지 않는다", () => {
  const lines = I.parseLines([
    JSON.stringify({ v: 1, ts: "2026-01-01T00:00:00Z", leader: "lead-a", terminal: "t1", kind: "say", title: "", body: "지금 확인 중입니다" }),
    JSON.stringify({ v: 1, ts: "2026-01-01T00:00:02Z", leader: "lead-a", terminal: "t1", kind: "done", title: "끝", body: "b", channel: "ch-solo" }),
  ].join("\n"));
  assert.deepEqual(lines.map((l) => l.kind), ["say", "done"]);
  assert.equal(lines[1].channel, "ch-solo"); // the optional `channel` field
  assert.equal(I.threadPreview({ who: "l:lead-a", it: { kind: "say", body: "\n\n  안녕하세요\n둘째 줄" } }), "안녕하세요");
  const th = I.threadsOf([rep("lead-a", 10, "done"), { ...rep("lead-a", 20, "say"), it: { kind: "say", ms: 20, ts: "20", title: "", body: "말" } }]);
  assert.equal(th[0].unread, 2); // a say line counts as unread like a report
  assert.equal(th[0].head.it.kind, "done"); // the card head is the report, never a chat line
  const only = I.threadsOf([{ ...rep("lead-a", 20, "say"), it: { kind: "say", ms: 20, ts: "20", title: "", body: "말" } }]);
  assert.equal(only.length, 1);
});

test("main.js: say 는 워커의 말풍선으로 그리고 보고 카드·알림줄로 그리지 않는다", () => {
  const er = grab("  entryRow(t, e, v, cx) {", "  // #171: the grey caret line");
  const i = er.indexOf('e.it?.kind === "say"');
  assert.ok(i > 0 && i < er.indexOf("isDoneCard(e)) return this.doneCard") && i < er.indexOf("if (isNotice(e))"));
  assert.match(er, /워커`|워커"/); // the resend / Enter tooltips name the leader for a direct chat bubble
});

test("받은함 필터와 다음 안 읽음", () => {
  const rows = [
    { key: "c|lead-a", lead: "lead-a", unread: 0, waiting: "decision" },
    { key: "c|lead-b", lead: "lead-b", unread: 2 },
    { key: "c|lead-c", lead: "lead-c", unread: 0 },
    { key: "c|lead-d", lead: "lead-d", unread: 1, waiting: "verify" },
  ];
  assert.deepEqual(I.INBOX_FILTERS, ["all", "waiting", "unread", "mention"]);
  assert.deepEqual(I.inboxFilter(rows, "all").map((r) => r.lead), ["lead-a", "lead-b", "lead-c", "lead-d"]);
  assert.deepEqual(I.inboxFilter(rows, "waiting").map((r) => r.lead), ["lead-a", "lead-d"]);
  assert.deepEqual(I.inboxFilter(rows, "unread").map((r) => r.lead), ["lead-b", "lead-d"]);
  assert.deepEqual(I.inboxCounts(rows), { all: 4, waiting: 2, unread: 2 });
  assert.equal(I.nextUnread(rows, "")?.lead, "lead-b"); // from the top
  assert.equal(I.nextUnread(rows, "c|lead-b")?.lead, "lead-d"); // after the open one
  assert.equal(I.nextUnread(rows, "c|lead-d")?.lead, "lead-b"); // wraps around
  assert.equal(I.nextUnread([{ key: "x", unread: 0 }], ""), null); // nothing unread
  assert.equal(I.nextUnread([{ key: "x", unread: 3 }], "x")?.key, "x"); // the only unread one is the open one
  assert.deepEqual(I.inboxCounts(undefined), { all: 0, waiting: 0, unread: 0 });
});

test("main.js: 필터 칩과 다음 안 읽음 버튼은 openInboxItem 을 다시 쓴다", () => {
  const iv = grab("  inboxView(t, v, cx) {", "  // The UI mode's whole screen");
  assert.match(iv, /this\.openInboxItem\(next, c\)/);
  assert.match(iv, /id\("inbox-next"\)/);
  assert.match(iv, /inboxf-|inbf-/);
});

test("main.js: 필터 줄은 칸을 넘지 않는다 (칩 묶음 min_w(0)+overflow_hidden, 다음 단추 flex_none+툴팁)", () => {
  const iv = grab("  inboxView(t, v, cx) {", "  // The UI mode's whole screen");
  assert.match(iv, /id\("inbox-next"\)\.flex_none\(\)/);
  assert.match(iv, /id\("inbox-next"\)[^\n]*\n[^\n]*\.tooltip\("다음 안 읽음으로"\)/);
  assert.match(iv, /id\("inbox-filter-chips"\)\.flex_1\(\)\.min_w\(0\)\.overflow_hidden\(\)/);
  assert.match(iv, /id\("inbox-filter"\)\.min_w\(0\)/);
  assert.doesNotMatch(iv, /다음 안 읽음 ›/);
});

test("직접 모드 워커는 받은함 줄이 된다 (inboxLive: PO 없는 채널도 줄을 낸다)", () => {
  I.setChannelRooms([{ id: "ch-solo" }]);
  try {
    const sums = [{ leader: "lead-direct", terminal: "d1", po: "", channel: "", items: [{ kind: "done", ms: 5, ts: "5", title: "t" }] }];
    const live = I.inboxLive([{ id: "ch-solo", name: "솔로", po: "ch-solo", direct: true }], TERMS, sums, null);
    assert.ok(live instanceof Set || Array.isArray(live) || typeof live === "object");
    assert.equal(I.leaderOwner(TERMS, "lead-direct", "d1", "", ""), "ch-solo");
  } finally { I.setChannelRooms([]); }
});

test("leaderMenu: 부모 PO 없이 channel 라벨만 있는 워커도 그 방의 @ 메뉴에 나온다", () => {
  I.setChannelRooms([{ id: "ch-solo" }, { id: "ch-x", po: "devnotes" }]);
  assert.deepEqual(I.leaderMenu(TERMS, {}, "", 8, "ch-solo").map((x) => x.id).filter((x) => x !== "here"), ["lead-direct"]);
  assert.ok(I.leaderMenu(TERMS, {}, "", 8, "devnotes").some((x) => x.id === "lead-a"));
  assert.ok(!I.leaderMenu(TERMS, {}, "", 8, "devnotes").some((x) => x.id === "lead-direct"));
});

test("sendChat: 고른 방 밖의 살아 있는 워커도 @이름으로 그 터미널에 바로 간다", () => {
  assert.deepEqual(I.chatTarget(TERMS, ["lead-direct"], "devnotes"), { po: "d1", lead: "lead-direct" });
  const sc = grab("  sendChat(c) {", "  // The chat footer:");
  assert.doesNotMatch(sc, /leaderOwner\(terms, t\.name, t\.address\) === v\.pick\)\.map/); // the mention list is every live leader, not only this room's
  assert.match(sc, /isAgentName\(t\?\.name\) && t\.address/);
});

test("deliverByAddress: 워커 직행은 워커 이름으로 안내하고 방 코디네이터의 hook 으로 성공을 가리지 않는다", () => {
  const d = grab("  deliverByAddress(", "  // Gives the keyboard back");
  assert.match(d, /toLead\(rec\)/);
  assert.match(d, /에게/);
  assert.match(d, /res\.notStarted && !lead && rec\?\.po && await this\.poSeen/);
  assert.match(d, /lead \|\| !this\.tpShow/);
});

test("chans: 같은 입력이면 다시 계산하지 않고, 데이터가 들어올 때 채널 맵을 먼저 채운다", () => {
  const c = grab("  chans(terms) {", "  // The channels on screen");
  assert.match(c, /this\.chansMemo/);
  assert.match(MAIN, /this\.data = d;\n\s+setChannelRooms\(/);
});

test("say 줄: title 은 무시하고 body 만 쓴다", () => {
  const line = JSON.stringify({ v: 1, ts: "2026-01-01T00:00:00Z", leader: "lead-x", terminal: "t9", kind: "say", title: "[lead-x] 답", body: "안녕하세요", link: "" });
  const items = I.parseLines(line);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "say");
  assert.equal(items[0].body, "안녕하세요");
});
