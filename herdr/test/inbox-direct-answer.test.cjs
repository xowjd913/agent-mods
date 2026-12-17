// #275: a leader launched with no parent (direct mode) has no 코디네이터, so its card buttons / answer box send straight to the leader's own terminal as the
// "@<leader> text" line the chat box would send. Hub-parent leaders keep the 코디네이터 answer line. Fakes only; no terminal is touched.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const grab = (a, b) => { const i = MAIN.indexOf(a), j = MAIN.indexOf(b, i + a.length); assert.ok(i >= 0 && j > i, a); return MAIN.slice(i, j); };
const classOf = (src, globals) => { const names = Object.keys(globals); return new Function(...names, `return (class { ${src} });`)(...names.map((k) => globals[k])).prototype; };

const TERMS = [
  { address: "p1", name: "", labels: { role: "po", po: "devnotes" } },
  { address: "t1", name: "lead-hub", parent: "p1", labels: { wait: "verify" } },
  { address: "d1", name: "lead-direct", labels: { wait: "verify" } }, // parentless: launched by the mediator
  { address: "x1", name: "lead-plain", parent: "w9", labels: { wait: "verify" } }, // a parent that is not a hub
];
const shared = grab("function findPo(", "const SEED_EVERY_MS");
const helpers = new Function("isHubTerm", "shortName", `${shared}\nreturn { findPo, toLead, whoGets };`)((t) => t?.labels?.role === "po", I.shortName ?? ((n) => String(n).replace(/^lead-/, "")));

const asksOf = (terms) => classOf(grab("  asks() {", "  // Everything else, newest first"), {
  termsNow: () => terms, leaderWait: (t) => t.labels?.wait ?? "", leaderOwner: () => "room", labelOf: () => "", findPo: helpers.findPo,
}).asks.call({ data: { leaders: [] } });

test("asks: 부모 없는 워커는 자기 터미널을 받는 곳으로 삼고 direct 표시가 붙는다", () => {
  const a = asksOf(TERMS).find((x) => x.term.name === "lead-direct");
  assert.equal(a.po, "d1");
  assert.equal(a.direct, true);
});

test("asks: 코디네이터 부모가 있으면 그 코디네이터, 코디네이터가 아닌 부모는 그대로 null (direct 아님)", () => {
  const list = asksOf(TERMS);
  const hub = list.find((x) => x.term.name === "lead-hub"), plain = list.find((x) => x.term.name === "lead-plain");
  assert.equal(hub.po, "p1");
  assert.equal(hub.direct, undefined);
  assert.equal(plain.po, null);
  assert.equal(plain.direct, undefined);
});

const send = (a, text, kind, extra = {}) => {
  const log = { deliver: [], say: [] };
  const self = {
    settleAt: 0, picsOf: () => [], busyOf: () => false, askKey: () => "ak1", say: (m) => log.say.push(m), clearBox() {},
    deliver: (po, line, cx, rec) => { log.deliver.push({ po, line, rec }); return "sent"; }, ...extra,
  };
  classOf(grab("  send(a, text, cx, kind", "  // `sent` = what went out"), {
    attachParts: I.attachParts, answerLine: I.answerLine, cutHead: I.cutHead, NO_PO: () => "NO_PO",
  }).send.call(self, a, text, { notify() {} }, kind);
  return log;
};
const ask = (name) => asksOf(TERMS).find((x) => x.term.name === name);

test("send: 직접 워커의 확인 완료는 채팅 상자가 보내는 줄(@워커 본문)로 워커 터미널에 가고 기록에 direct 가 붙는다", () => {
  const a = ask("lead-direct");
  const { deliver } = send({ ...a, kind: "verify", link: "L", s: { leader: "lead-direct" }, owner: "room" }, "확인 완료", "verify");
  assert.equal(deliver.length, 1);
  assert.equal(deliver[0].po, "d1");
  assert.equal(deliver[0].line, "@lead-direct 확인 완료");
  assert.equal(deliver[0].line, I.threadSendText("lead-direct", "확인 완료")); // the same shape the thread composer builds
  assert.equal(deliver[0].rec.direct, true);
  assert.equal(deliver[0].rec.kind, "verify");
  assert.equal(deliver[0].rec.to, "lead-direct");
  assert.equal(deliver[0].rec.ak, "ak1");
});

test("send: 코디네이터 부모가 있는 워커는 예전처럼 코디네이터에게 답 줄을 보낸다", () => {
  const a = ask("lead-hub");
  const { deliver } = send({ ...a, kind: "verify", link: "L", s: { leader: "lead-hub" }, owner: "room" }, "확인 완료", "verify");
  assert.equal(deliver[0].po, "p1");
  assert.equal(deliver[0].line, I.answerLine("verify", "lead-hub", "확인 완료", "L"));
  assert.equal(deliver[0].rec.direct, undefined);
});

test("send: 부모가 있지만 코디네이터가 아닌 워커는 여전히 NO_PO 로 보내지 않는다", () => {
  const a = ask("lead-plain");
  const log = send({ ...a, kind: "verify", link: "", s: { leader: "lead-plain" }, owner: "room" }, "확인 완료", "verify");
  assert.deepEqual(log.deliver, []);
  assert.deepEqual(log.say, ["NO_PO"]);
});

test("toLead / whoGets: @워커 채팅 기록과 direct 답 기록은 워커 직행, 코디네이터 답 기록은 아니다", () => {
  assert.equal(helpers.toLead({ kind: "chat", to: "lead-a" }), true);
  assert.equal(helpers.toLead({ kind: "verify", to: "lead-direct", direct: true }), true);
  assert.equal(helpers.toLead({ kind: "verify", to: "lead-hub" }), false);
  assert.equal(helpers.toLead({ kind: "chat", to: "" }), false);
  assert.equal(helpers.toLead(null), false);
  assert.match(helpers.whoGets({ kind: "verify", to: "lead-direct", direct: true }, "d1"), /워커/);
  assert.equal(helpers.whoGets({ kind: "verify", to: "lead-hub" }, "p1"), "코디네이터(p1)");
});

test("recordPo: direct 답 기록은 워커 자신의 터미널로 다시 가고, 워커가 닫혔으면 코디네이터로 새지 않는다", () => {
  const recordPo = classOf(grab("  recordPo(r) {", "  recordActs("), { toLead: helpers.toLead, chatTarget: I.chatTarget, findPo: helpers.findPo }).recordPo;
  const at = (terms, r) => recordPo.call({ liveTerms: () => terms }, r);
  const r = { kind: "verify", to: "lead-direct", direct: true, po: "room" };
  assert.equal(at(TERMS, r), "d1");
  assert.equal(at(TERMS.filter((t) => t.name !== "lead-direct"), r), null);
  assert.equal(at(TERMS, { kind: "verify", to: "lead-hub", po: "devnotes" }), "p1"); // a hub leader's answer still goes to its 코디네이터
});

test("chatRecord: direct 표시를 기록과 타임라인 줄에 그대로 둔다 (inbox.cjs 사본도 같다)", () => {
  const x = I.chatRecord({ text: "확인 완료", to: "lead-direct", po: "room", kind: "verify", ak: "k", direct: true }, "sent", 1000, "s");
  assert.equal(x.direct, true);
  assert.equal(I.chatRecord({ text: "확인 완료", to: "lead-hub", po: "devnotes", kind: "verify" }, "sent", 1000, "s").direct, undefined);
  const tl = I.timeline("room", [], [], [x], [], 2000);
  assert.equal(tl.find((e) => e.who === "me").direct, true);
});
