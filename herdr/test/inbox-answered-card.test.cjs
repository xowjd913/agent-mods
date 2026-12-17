// #260: a decision / verify card the person already answered is not "waiting" any more, though the leader's wait label is still set (the leader never ran
// `answered`). The chip goes away and the thread opens at its end. A newer report waits again; a line to another leader does not count.
const test = require("node:test");
const assert = require("node:assert/strict");
const I = require("../mods/inbox/inbox.cjs");

const NOW = Date.parse("2026-01-01T10:00:00Z");
const T = (min) => `2026-01-01T09:${String(min).padStart(2, "0")}:00Z`;
const ms = (min) => Date.parse(T(min));
const rec = (leader, kind, min) => ({ ts: T(min), leader, kind, title: `[${leader}] ${kind} ${min}`, body: "본문" });
const jsonl = (...ls) => ls.map((l) => JSON.stringify(l)).join("\n") + "\n";
const desk = (to, min, extra = {}) => ({ id: `d${min}`, ts: T(min), ms: ms(min), at: ms(min), text: "1안 선택", line: "1안 선택", to, po: "demo", kind: "answer", status: "sent", ...extra });
// the room timeline with the leader's label still set: `waits` = what asks() makes from the label (the report it names by ts)
function tlOf(lines, mine, waitMin, kind = "decision", leader = "lead-a") {
  const leaders = [{ s: I.summarize(leader, jsonl(...lines)), owner: "demo" }];
  const waits = waitMin == null ? [] : [{ leader, ts: T(waitMin), kind }];
  return I.timeline("demo", leaders, [], mine, waits, NOW);
}
const card = (tl, min) => tl.find((e) => e.it && e.ts === T(min));
const thread = (tl, mine) => I.msgThreads(tl, mine).find((t) => t.items.some((e) => e.it));

test("label still decision, the person answered later: the card is not waiting, no chip, the thread opens at its end", () => {
  const mine = [desk("lead-a", 5)];
  const tl = tlOf([rec("lead-a", "decision", 1)], mine, 1);
  assert.equal(card(tl, 1).waiting, undefined);
  const th = thread(tl, mine);
  assert.deepEqual(th.open, []);
  assert.equal(th.waiting, "");
  assert.notEqual(I.msgStatus(th), "decision");
  assert.equal(I.msgStatus(th), "eyes"); // only "delivered" (the answer is the newest message), no ❓
});

test("without an answer the same card still waits (chip, open card)", () => {
  const tl = tlOf([rec("lead-a", "decision", 1)], [], 1);
  assert.equal(card(tl, 1).waiting, "decision");
  const th = thread(tl, []);
  assert.equal(th.open.length, 1);
  assert.equal(I.msgStatus(th), "decision");
});

test("a newer decision report after the answer waits again", () => {
  const mine = [desk("lead-a", 5)];
  const tl = tlOf([rec("lead-a", "decision", 1), rec("lead-a", "decision", 8)], mine, 8);
  assert.equal(card(tl, 8).waiting, "decision");
  assert.equal(card(tl, 1).waiting, undefined);
  assert.equal(I.msgStatus(thread(tl, mine)), "decision");
});

test("a line to a different leader does not answer it", () => {
  const mine = [desk("lead-b", 5)];
  const tl = tlOf([rec("lead-a", "decision", 1)], mine, 1);
  assert.equal(card(tl, 1).waiting, "decision");
});

test("a line sent before the report, or one that failed to reach the PO, does not answer it", () => {
  assert.equal(card(tlOf([rec("lead-a", "decision", 5)], [desk("lead-a", 1)], 5), 5).waiting, "decision");
  assert.equal(card(tlOf([rec("lead-a", "decision", 1)], [desk("lead-a", 5, { status: "failed" })], 1), 1).waiting, "decision");
});

test("a verify card is closed the same way; a chat line naming the leader (tos) or a PO-forwarded line does not", () => {
  assert.equal(card(tlOf([rec("lead-a", "verify", 1)], [desk("lead-a", 5, { kind: "verify" })], 1, "verify"), 1).waiting, undefined);
  assert.equal(card(tlOf([rec("lead-a", "decision", 1)], [desk("lead-b", 5, { kind: "choice", tos: ["lead-b", "lead-a"] })], 1), 1).waiting, undefined);
  assert.equal(card(tlOf([rec("lead-a", "decision", 1)], [desk("lead-b", 5, { kind: "chat", tos: ["lead-b", "lead-a"] })], 1), 1).waiting, "decision");
  const leaders = [{ s: I.summarize("lead-a", jsonl(rec("lead-a", "decision", 1))), owner: "demo" }];
  const says = I.parsePoLines([JSON.stringify({ ts: T(3), kind: "me", text: "1안으로", src: "hook", pid: "p3" }), JSON.stringify({ ts: T(4), kind: "fwd", to: "lead-a", pid: "p3" })].join("\n"));
  const tl = I.timeline("demo", leaders, says, [], [{ leader: "lead-a", ts: T(1), kind: "decision" }], NOW);
  assert.equal(card(tl, 1).waiting, "decision");
});

test("the made-up waiting entry (a label with no report) keeps waiting", () => {
  const tl = tlOf([], [desk("lead-a", 5)], 1);
  const w = tl.find((e) => e.wait && e.who === "l:lead-a");
  assert.equal(w.waiting, "decision");
});

test("waitAnswered: pure rule", () => {
  const lines = [{ ms: 10, to: "lead-a", kind: "answer" }];
  assert.equal(I.waitAnswered("lead-a", 5, lines), true);
  assert.equal(I.waitAnswered("lead-a", 10, lines), false);
  assert.equal(I.waitAnswered("lead-b", 5, lines), false);
  assert.equal(I.waitAnswered("lead-a", 0, lines), false);
  assert.equal(I.waitAnswered("lead-a", 5, [{ who: "po", ms: 10, to: "lead-a" }]), false);
});

test("Agents panel: channelLeaders shows a leader whose report the person answered as not waiting (given the person's lines)", () => {
  const sums = [I.summarize("lead-a", jsonl(rec("lead-a", "decision", 1)))];
  sums[0].po = "p1";
  const T = (name, extra = {}) => ({ name, address: `1:${name}`, title: "", labels: {}, status: "idle", ...extra });
  const terms = [T("po-p1", { labels: { role: "po", po: "p1" }, address: "1:po-p1" }), T("lead-a", { parent: "1:po-p1", labels: { role: "leader", wait: "decision" } })];
  const mk = (lines) => I.channelLeaders({ id: "p1", po: "p1" }, terms, sums, {}, null, lines);
  assert.equal(mk(null)[0].waiting, "decision");
  assert.equal(mk([desk("lead-a", 5)])[0].waiting, "");
  assert.equal(mk([desk("lead-b", 5)])[0].waiting, "decision");
  assert.equal(mk([desk("lead-a", 0)])[0].waiting, "decision"); // an older line
});

test("#377: a chat line to the leader does not answer the card; a button answer does", () => {
  const chat = [desk("lead-a", 5, { kind: "chat" })];
  const tl = tlOf([rec("lead-a", "decision", 1)], chat, 1);
  assert.equal(card(tl, 1).waiting, "decision");
  assert.equal(I.msgStatus(thread(tl, chat)), "decision");
  assert.equal(I.waitAnswered("lead-a", ms(1), chat), false);
  assert.equal(I.waitAnswered("lead-a", ms(1), [desk("lead-a", 5, { kind: "choice" })]), true);
});

test("#377: the coordinator card is live until a button answer; its button sends kind choice (a legacy 'N안 선택' chat record still counts)", () => {
  const main = require("node:fs").readFileSync(require("node:path").join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(main, /po: v\.pick, kind: "choice" \}/);
  assert.match(main, /const live = !choicePressed\(v\.raw, ms\)/);
});

test("#377 phone: leader card and coordinator card only count button answers (btn)", () => {
  const app = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../remote/pwa/app.js"), "utf8");
  assert.match(app, /for \(const m of d\.mine\) if \(m\.btn && /);
  assert.doesNotMatch(app, /mark\(x\.to, x\.ms\)|r\.kind === "fwd"\) mark/);
  assert.match(app, /m\.key === `ch:\$\{id\}` && !m\.failed\)\.map\(\(m\) => \(\{ at: m\.at, btn: m\.btn \}\)\)/);
  assert.match(app, /key: `ag:\$\{target\.agent\}`, btn: true/);
});

test("#377 phone: the decision box closes only on a button answer, a plain message to the leader does not", () => {
  const app = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../remote/pwa/app.js"), "utf8");
  assert.match(app, /const sent = !again && A\.mine\.find\(\(m\) => m\.key === `ag:\$\{L\.name\}` && m\.btn && !m\.failed/);
});
