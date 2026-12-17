// #264: a 코디네이터 turn that began with another agent's <hc> (not with a line of the person) has no thread of the person: its reply goes to the leader's
// thread when a leader of this room sent it, else to a thread of its own (#322), never to the person's newest thread.
const test = require("node:test");
const assert = require("node:assert/strict");
const I = require("../mods/inbox/inbox.cjs");

const T0 = Date.parse("2026-12-09T00:51:00Z");
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const hook = (kind, s, text, pid) => ({ ts: iso(s), kind, text, src: "hook", pid });
const lines = (...ls) => I.parsePoLines(ls.map((l) => JSON.stringify(l)).join("\n"));
const desk = (n, s, text, over = {}) => ({ id: `${T0}-${n}`, at: T0 + s * 1000, ms: T0 + s * 1000, ts: iso(s), text, line: text, to: "", po: "demo", kind: "chat", status: "sent", ...over });
const run = (says, mine = []) => { const e = I.timeline("demo", [], lines(...says), mine); return { e, ths: I.msgThreads(e) }; };
const inThread = (ths, text) => ths.find((t) => t.items.some((x) => x.text === text)) ?? null;
// #322: such a reply starts a thread of its own (its root), not the person's thread: the person can answer it there.
const ownRoot = (ths, text) => { const th = inThread(ths, text); assert.ok(th, "a thread of its own"); assert.equal(th.kind, "m"); assert.equal(th.root.text, text); assert.deepEqual(th.items.map((x) => x.text), [text]); };
const HC = '<pasted_content id="42af">\n<hc from="t1jm">Request from the herdr-mods mediator</hc>\n</pasted_content id="42af">';

test("a reply to another mediator's <hc> stays out of the person's newest thread (the DevNotes case)", () => {
  const { e, ths } = run([
    hook("me", 0, "많이 쓰는 ui 프레임워크야?", "A"), hook("say", 5, "무료는 맞습니다.", "A"),
    hook("me", 95, HC, "B"), hook("say", 120, "lead-report-once 워커를 띄웠습니다.", "B"),
  ]);
  assert.deepEqual(inThread(ths, "무료는 맞습니다.").items.map((x) => x.text), ["많이 쓰는 ui 프레임워크야?", "무료는 맞습니다."]);
  ownRoot(ths, "lead-report-once 워커를 띄웠습니다.");
  const po = e.find((x) => x.text === "lead-report-once 워커를 띄웠습니다.");
  assert.equal(po.hcFrom, "t1jm");
  assert.ok(I.rootRows(e, ths).some((x) => x.key === po.key), "drawn in the channel");
  const hc = e.find((x) => x.hc && x.leader === "t1jm");
  assert.equal(hc.anon, true);
  assert.equal(ths.find((t) => t.items.includes(hc))?.kind, "lead", "the <hc> line itself is not routed into the person's thread either");
});

test("a leader's <hc> (from=\"<id> <name>\") right after a message to the 코디네이터 is still routed to that message's thread (#226 unchanged)", () => {
  const { ths } = run([
    hook("me", 0, "이거 워커 띄워서 해줘", "A"), hook("say", 5, "lead-y를 띄웠습니다.", "A"),
    hook("me", 30, '<hc from="t1kz lead-y">[lead-y] 시작합니다</hc>', "B"), hook("say", 32, "lead-y가 시작했습니다.", "B"),
  ]);
  const th = inThread(ths, "lead-y를 띄웠습니다.");
  assert.ok(th.items.some((x) => x.hc && x.leader === "lead-y"), "the leader's line");
  assert.ok(th.items.some((x) => x.text === "lead-y가 시작했습니다."), "the reply to it");
});

test("an <hc> queued while the person's turn runs: the later reply to it is in the channel", () => {
  const { ths } = run([
    hook("me", 0, "질문", "A"), hook("me", 3, HC, "A"),
    hook("say", 6, "질문의 답", "A"), hook("say", 20, "hc의 답", "C"),
  ]);
  assert.deepEqual(inThread(ths, "질문의 답").items.map((x) => x.text), ["질문", "질문의 답"]);
  ownRoot(ths, "hc의 답");
});

test("a person's message queued behind an <hc> turn still gets its own answer in its thread", () => {
  const { ths } = run([
    hook("me", 0, HC, "A"), hook("me", 3, "질문", "A"),
    hook("say", 6, "hc의 답", "A"), hook("say", 20, "질문의 답", "C"),
  ]);
  ownRoot(ths, "hc의 답");
  assert.deepEqual(inThread(ths, "질문의 답").items.map((x) => x.text), ["질문", "질문의 답"]);
});

test("a reply to a room leader's <hc> goes to that leader's thread", () => {
  const mine = [desk(1, 0, "@lead-x 이거 해줘", { to: "lead-x" }), desk(2, 30, "다른 질문")];
  const { ths } = run([
    hook("me", 0.5, "@lead-x 이거 해줘", "A"), hook("say", 2, "lead-x에게 전했습니다.", "A"),
    hook("me", 30.5, "다른 질문", "B"), hook("say", 33, "다른 답", "B"),
    hook("me", 60, '<hc from="t1kz lead-x">[lead-x] 질문 하나</hc>', "C"), hook("say", 62, "lead-x가 묻습니다.", "C"),
  ], mine);
  const th = inThread(ths, "lead-x가 묻습니다.");
  assert.ok(th, "in a thread");
  assert.ok(th.items.some((x) => x.text === "@lead-x 이거 해줘"), "the thread of the message to lead-x");
  assert.ok(!th.items.some((x) => x.text === "다른 질문"));
});

test("main.js keeps the same marked copy (timeline)", () => {
  const fs = require("node:fs"), path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.ok(src.includes("t.ent.hcFrom = m.from"));
  assert.ok(src.includes("if (e.hcFrom && !e.ans)"));
});
