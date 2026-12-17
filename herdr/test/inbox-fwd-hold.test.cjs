// #270: a leader handed a message (a fwd, an @leader) keeps answering in that message's thread when the 코디네이터 only names it in the answer to a newer
// message; and a fwd belongs to the person's line of its prompt id, not to an agent's <hc> logged under the same id during that turn.
const test = require("node:test");
const assert = require("node:assert/strict");
const I = require("../mods/inbox/inbox.cjs");

const T0 = Date.parse("2026-12-09T01:06:00Z");
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const hook = (kind, s, text, pid) => ({ ts: iso(s), kind, text, src: "hook", pid });
const fwd = (s, to, pid, h = "") => ({ ts: iso(s), kind: "fwd", to, pid, h });
const lines = (...ls) => I.parsePoLines(ls.map((l) => JSON.stringify(l)).join("\n"));
const lead = (leader, items) => ({ s: { leader, items: items.map((x) => ({ ...x, ts: iso(x.s), ms: T0 + x.s * 1000 })) }, owner: "demo" });
const run = (says, leaders = []) => { const e = I.timeline("demo", leaders, lines(...says), []); return { e, ths: I.msgThreads(e) }; };
const homeOf = (ths, pred) => ths.find((t) => t.items.some(pred)) ?? null;
const HC = '<hc from="t1m7 lead-b">[lead-b] 시작\n#267 생성</hc>';

test("a fwd goes to the person's line, not to a leader's <hc> logged later under the same prompt id", () => {
  const says = lines(hook("me", 3, "원격 딱지를 오른쪽에 고정해 줘", "A"), hook("me", 8, HC, "A"), fwd(12, "lead-a", "A"));
  assert.deepEqual(says.find((x) => x.text.startsWith("원격"))?.fwd, [{ to: "lead-a", exact: false }]);
  assert.equal(says.find((x) => x.from === "lead-b")?.fwd, undefined);
});

test("a fwd whose hash matches a line goes to that line, even an <hc> one", () => {
  const h = I.fwdHash("[lead-b] 시작\n#267 생성");
  const says = lines(hook("me", 3, "원격 딱지를 오른쪽에 고정해 줘", "A"), hook("me", 8, HC, "A"), fwd(12, "lead-a", "A", h));
  assert.deepEqual(says.find((x) => x.from === "lead-b")?.fwd, [{ to: "lead-a", exact: true }]);
  assert.equal(says.find((x) => x.text.startsWith("원격"))?.fwd, undefined);
});

test("a fwd with one line for its prompt id is unchanged", () => {
  const says = lines(hook("me", 3, "고쳐 줘", "A"), fwd(12, "lead-a", "A", I.fwdHash("고쳐 줘")));
  assert.deepEqual(says[0].fwd, [{ to: "lead-a", exact: true }]);
});

test("the 원격 딱지 case: a handed leader's report stays in its thread when the 코디네이터 names it in the answer to a newer message", () => {
  const { ths } = run([
    hook("me", 3, "원격 딱지를 오른쪽에 고정해 줘", "A"), hook("me", 8, HC, "A"), fwd(12, "lead-a", "A"), hook("say", 15, "`lead-a`에 넘겼습니다.", "A"),
    hook("me", 114, "워커를 재활용한다는 규칙 확인해봐", "B"), hook("say", 128, "맞습니다. 재사용하면서 `lead-a` 이름을 바꿨습니다.", "B"),
  ], [lead("lead-a", [{ kind: "start", s: 32, title: "시작" }, { kind: "verify", s: 135, title: "확인 요청" }])]);
  const home = homeOf(ths, (x) => x.text === "원격 딱지를 오른쪽에 고정해 줘");
  assert.ok(home.items.some((x) => x.it?.kind === "start"));
  assert.ok(home.items.some((x) => x.it?.kind === "verify"), "the verify report follows the handoff, not the mention");
  const rule = homeOf(ths, (x) => x.text === "워커를 재활용한다는 규칙 확인해봐");
  assert.ok(rule.items.some((x) => x.text?.startsWith("맞습니다.")), "the 코디네이터's answer stays with the message it answers");
  assert.ok(!rule.items.some((x) => x.leader === "lead-a"));
});

test("an @leader message holds the leader the same way", () => {
  const { e, ths } = run([
    hook("me", 50, "규칙 확인해봐", "B"), hook("say", 60, "`lead-a`는 아직 작업 중입니다.", "B"),
  ], [lead("lead-a", [{ kind: "verify", s: 90, title: "확인 요청" }])]);
  e.push({ key: "me|x", who: "me", id: "x", ms: T0, ts: iso(0), text: "@lead-a 고쳐 줘", to: "lead-a", kind: "chat", status: "sent" });
  const ths2 = I.msgThreads(e);
  assert.ok(homeOf(ths2, (x) => x.text === "@lead-a 고쳐 줘").items.some((x) => x.it?.kind === "verify"));
  assert.ok(homeOf(ths, (x) => x.text === "규칙 확인해봐").items.some((x) => x.it?.kind === "verify"), "without the @ message the mention still binds");
});

test("a leader nobody handed a message still follows the thread whose answer names it (the 코디네이터 launching it)", () => {
  const { ths } = run([
    hook("me", 0, "이거 고쳐 줘", "A"), hook("say", 5, "`lead-new`를 띄웠습니다.", "A"),
  ], [lead("lead-new", [{ kind: "start", s: 3000, title: "시작" }])]);
  assert.ok(homeOf(ths, (x) => x.text === "이거 고쳐 줘").items.some((x) => x.it?.kind === "start"));
});

test("a newer handoff to the same leader moves it (the hold is per handoff, not forever)", () => {
  const { ths } = run([
    hook("me", 0, "첫 일", "A"), fwd(2, "lead-a", "A"), hook("say", 4, "`lead-a`에 넘겼습니다.", "A"),
    hook("me", 100, "둘째 일", "B"), fwd(102, "lead-a", "B"), hook("say", 104, "`lead-a`에 이어서 넘겼습니다.", "B"),
  ], [lead("lead-a", [{ kind: "start", s: 50, title: "첫 시작" }, { kind: "start", s: 150, title: "둘째 시작" }])]);
  assert.ok(homeOf(ths, (x) => x.text === "첫 일").items.some((x) => x.it?.title === "첫 시작"));
  assert.ok(homeOf(ths, (x) => x.text === "둘째 일").items.some((x) => x.it?.title === "둘째 시작"));
});
