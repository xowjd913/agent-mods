"use strict";
// #237: 메시지 아래 이모지 반응. 반응 줄 읽기, 대상 찾기(리더 ts·PO pid), clear, 자동 👀/✅, po-hook 이모지 한 개 답, 사람 반응 저장, 터미널 턴 기록.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");
const S = require("../mods/inbox/session.cjs");
const hook = require("../mods/inbox/po-hook.cjs");

const T0 = Date.parse("2026-12-08T10:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const sec = (n) => T0 + n * 1000;

// ---- reading
test("parseReacts: 리더 줄의 add·clear만 읽고, 이모지가 아니거나 알 수 없는 op는 건너뛴다", () => {
  const text = [
    JSON.stringify({ v: 1, ts: iso(sec(1)), leader: "a", terminal: "t", kind: "react", emoji: "👍", op: "add" }),
    JSON.stringify({ v: 1, ts: iso(sec(2)), leader: "a", terminal: "t", kind: "react", emoji: "", op: "clear" }),
    JSON.stringify({ v: 1, ts: iso(sec(3)), leader: "a", kind: "react", emoji: "abc", op: "add" }),
    JSON.stringify({ v: 1, ts: iso(sec(4)), leader: "a", kind: "react", emoji: "👍", op: "remove" }),
    JSON.stringify({ v: 1, ts: "not a date", leader: "a", kind: "react", emoji: "👍", op: "add" }),
    "{broken",
    JSON.stringify({ v: 1, ts: iso(sec(5)), leader: "a", kind: "react", emoji: "❤️", op: "add" }),
  ].join("\n");
  const r = I.parseReacts(text);
  assert.deepEqual(r.map((x) => [x.op, x.emoji, x.leader]), [["add", "👍", "a"], ["clear", "", "a"], ["add", "❤️", "a"]]);
  assert.equal(r[0].ms, sec(1));
});

test("parseReacts: 반응 줄은 카드도 안 읽음도 만들지 않는다 (parseLines는 모르는 종류)", () => {
  const line = JSON.stringify({ v: 1, ts: iso(sec(1)), leader: "a", terminal: "t", kind: "react", emoji: "👍", op: "add" });
  assert.deepEqual(I.parseLines(line + "\n"), []);
});

test("parsePoReacts: pid가 있고 이모지가 맞는 줄만, pid 없는 줄은 건너뛴다", () => {
  const text = [
    JSON.stringify({ ts: iso(sec(1)), kind: "react", emoji: "✅", op: "add", pid: "p1", src: "hook" }),
    JSON.stringify({ ts: iso(sec(2)), kind: "react", emoji: "✅", op: "add", src: "hook" }),
    JSON.stringify({ ts: iso(sec(3)), kind: "react", emoji: "hello", op: "add", pid: "p2" }),
    JSON.stringify({ ts: iso(sec(4)), kind: "say", text: "x", pid: "p3" }),
  ].join("\n");
  assert.deepEqual(I.parsePoReacts(text).map((x) => [x.pid, x.emoji, x.op]), [["p1", "✅", "add"]]);
});

test("loneEmoji: 이모지 하나만 있는 글(깃발·키캡·ZWJ 포함)만 통과한다", () => {
  assert.equal(I.loneEmoji("👍"), "👍");
  assert.equal(I.loneEmoji("  ❤️ \n"), "❤️");
  assert.equal(I.loneEmoji("👨‍👩‍👧"), "👨‍👩‍👧");
  assert.equal(I.loneEmoji("1️⃣"), "1️⃣");
  assert.equal(I.loneEmoji("👍👍"), "");
  assert.equal(I.loneEmoji("good 👍"), "");
  assert.equal(I.loneEmoji(""), "");
});

// ---- model
const me = (ms, over = {}) => ({ key: `me|${ms}|x`, who: "me", ms, text: "일 시작", to: "a", kind: "chat", status: "sent", ...over });
const react = (ms, leader, emoji, op = "add") => ({ ms, leader, emoji, op });
const chips = (m, e) => m.get(e.key) ?? [];

test("reactModel: 리더 반응은 그 리더에게 보낸 가장 새 메시지 중 ts 이전(같은 초 포함)의 것에 붙는다", () => {
  const m1 = me(sec(0), { key: "k1" });
  const m2 = me(sec(10), { key: "k2" });
  const m3 = me(sec(30), { key: "k3" });
  const other = me(sec(12), { key: "k4", to: "b" });
  const out = I.reactModel([m1, m2, m3, other], { lr: [react(sec(15), "a", "👍")] });
  assert.deepEqual(chips(out, m2), [{ emoji: "👍", count: 1 }]);
  assert.deepEqual(chips(out, m1), []);
  assert.deepEqual(chips(out, m3), []);
  assert.deepEqual(chips(out, other), []);
});

test("reactModel: 대상이 없으면(반응이 메시지보다 앞섬) 아무 데도 붙지 않는다", () => {
  const m = me(sec(20), { key: "k" });
  assert.equal(I.reactModel([m], { lr: [react(sec(5), "a", "👍")] }).size, 0);
});

test("reactModel: 같은 이모지는 한 칩에 개수로 합쳐진다 (두 리더, 한 메시지)", () => {
  const m = me(sec(0), { key: "k", to: "a", tos: ["a", "b"] });
  const out = I.reactModel([m], { lr: [react(sec(5), "a", "👍"), react(sec(6), "b", "👍")] });
  assert.deepEqual(chips(out, m), [{ emoji: "👍", count: 2 }]);
});

test("reactModel: PO 반응은 같은 pid의 사람 줄에 붙는다", () => {
  const a = me(sec(0), { key: "a", typed: true, to: "", pid: "p1" });
  const b = me(sec(5), { key: "b", typed: true, to: "", pid: "p2" });
  const out = I.reactModel([a, b], { pr: [{ ms: sec(9), emoji: "🎉", op: "add", pid: "p1" }] });
  assert.deepEqual(chips(out, a), [{ emoji: "🎉", count: 1 }]);
  assert.deepEqual(chips(out, b), []);
});

test("reactModel: clear는 그 리더의 반응을 지우고, 뒤이은 add는 남는다", () => {
  const m = me(sec(0), { key: "k" });
  const cleared = I.reactModel([m], { lr: [react(sec(5), "a", "👍"), react(sec(6), "a", "", "clear")] });
  assert.equal(cleared.size, 0);
  const again = I.reactModel([m], { lr: [react(sec(5), "a", "👍"), react(sec(6), "a", "", "clear"), react(sec(7), "a", "🙏")] });
  assert.deepEqual(chips(again, m), [{ emoji: "🙏", count: 1 }]);
});

// automatic states
const turnOf = (t) => (actor) => (actor === "l:a" ? t : null);
test("자동 반응: 메시지 뒤 시작한 턴이 도는 중이면 👀 (훅 시각만 있을 때)", () => {
  const m = me(sec(0), { key: "k" });
  const out = I.reactModel([m], { turnOf: turnOf({ prompt: sec(2), stop: sec(1) }) });
  assert.deepEqual(chips(out, m), [{ emoji: "👀", count: 1, auto: true }]);
});

test("자동 반응: 턴이 답 없이 끝났으면 ✅", () => {
  const m = me(sec(0), { key: "k" });
  const out = I.reactModel([m], { turnOf: turnOf({ prompt: sec(2), stop: sec(9) }) });
  assert.deepEqual(chips(out, m), [{ emoji: "✅", count: 1, auto: true }]);
});

test("자동 반응: 실제 터미널 상태가 있으면 그것이 우선한다 (끊긴 턴이 👀로 남지 않음)", () => {
  const m = me(sec(0), { key: "k" });
  const hookSaysOpen = { prompt: sec(2), stop: sec(1) };
  assert.deepEqual(chips(I.reactModel([m], { turnOf: turnOf({ ...hookSaysOpen, live: "idle" }) }), m), [{ emoji: "✅", count: 1, auto: true }]);
  assert.deepEqual(chips(I.reactModel([m], { turnOf: turnOf({ ...hookSaysOpen, live: "working" }) }), m), [{ emoji: "👀", count: 1, auto: true }]);
  assert.deepEqual(chips(I.reactModel([m], { turnOf: turnOf({ prompt: sec(2), stop: sec(9), live: "blocked" }) }), m), [{ emoji: "👀", count: 1, auto: true }]);
});

test("자동 반응: 메시지보다 먼저 시작한 턴이면 아직 반응 없음", () => {
  const m = me(sec(100), { key: "k" });
  assert.equal(I.reactModel([m], { turnOf: turnOf({ prompt: sec(2), stop: sec(9) }) }).size, 0);
});

test("자동 반응: 답(리더 카드)이 있으면 반응 없음, 자동 전달은 답이 아니다", () => {
  const m = me(sec(0), { key: "k" });
  const card = { key: "c", who: "l:a", ms: sec(5), it: { kind: "report" }, leader: "a" };
  const auto = { key: "c2", who: "l:a", ms: sec(5), it: { kind: "auto" }, leader: "a" };
  const t = turnOf({ prompt: sec(2), stop: sec(9) });
  assert.equal(I.reactModel([m, card], { turnOf: t }).size, 0);
  assert.deepEqual(chips(I.reactModel([m, auto], { turnOf: t }), m), [{ emoji: "✅", count: 1, auto: true }]);
});

test("자동 반응: 그 세션에 보낸 가장 새 메시지에만 붙는다, 보내지 못한 메시지에는 안 붙는다", () => {
  const m1 = me(sec(0), { key: "k1" });
  const m2 = me(sec(10), { key: "k2" });
  const failed = me(sec(20), { key: "k3", status: "failed" });
  const out = I.reactModel([m1, m2, failed], { turnOf: turnOf({ prompt: sec(12), stop: sec(30) }) });
  assert.deepEqual(chips(out, m1), []);
  assert.deepEqual(chips(out, m2), [{ emoji: "✅", count: 1, auto: true }]);
  assert.deepEqual(chips(out, failed), []);
});

test("자동 반응: 리더의 clear 반응은 자동 반응도 지운다", () => {
  const m = me(sec(0), { key: "k" });
  const out = I.reactModel([m], { lr: [react(sec(8), "a", "", "clear")], turnOf: turnOf({ prompt: sec(2), stop: sec(9) }) });
  assert.equal(out.size, 0);
});

test("자동 반응: 리더가 직접 단 반응과 함께 있으면 자동 칩이 앞에 선다", () => {
  const m = me(sec(0), { key: "k" });
  const out = I.reactModel([m], { lr: [react(sec(5), "a", "🙏")], turnOf: turnOf({ prompt: sec(2), stop: sec(9) }) });
  assert.deepEqual(chips(out, m).map((x) => x.emoji), ["✅", "🙏"]);
});

test("자동 반응: 'wait' 줄과 구분선은 반응 대상이 아니다", () => {
  const wait = { key: "w", who: "me", ms: sec(0), wait: true, status: "sent", to: "a" };
  assert.equal(I.reactModel([wait, { key: "s", who: "sep", ms: sec(0) }], { turnOf: turnOf({ prompt: sec(2), stop: sec(9) }) }).size, 0);
});

// ---- #251: the sessions working on a message (⚙️ 작업 중 next to the chips)
const work = (out, e) => out.get(e.key) ?? [];
test("reactWork: 턴이 도는 중이면 그 메시지에 그 세션, 끝났으면 없다", () => {
  const m = me(sec(0), { key: "k" });
  assert.deepEqual(work(I.reactWork([m], { turnOf: turnOf({ prompt: sec(2), stop: sec(1) }) }), m), ["l:a"]);
  assert.deepEqual(work(I.reactWork([m], { turnOf: turnOf({ prompt: sec(2), stop: sec(1), live: "blocked" }) }), m), ["l:a"]);
  assert.equal(I.reactWork([m], { turnOf: turnOf({ prompt: sec(2), stop: sec(9) }) }).size, 0, "끝난 턴(✅)");
  assert.equal(I.reactWork([m], { turnOf: turnOf({ prompt: sec(2), stop: sec(1), live: "idle" }) }).size, 0, "터미널이 쉬는 중");
  assert.equal(I.reactWork([m], { turnOf: turnOf({ prompt: sec(-5), stop: sec(-9) }) }).size, 0, "메시지 전에 시작한 턴");
  assert.equal(I.reactWork([m], {}).size, 0, "턴 기록 없음");
});

test("reactWork: 답이 있거나 clear했으면 없다, 리더가 직접 단 👀가 있어도 도는 중이면 있다", () => {
  const m = me(sec(0), { key: "k" });
  const open = turnOf({ prompt: sec(2), stop: sec(1) });
  const card = { key: "c", who: "l:a", ms: sec(5), it: { kind: "report" }, leader: "a" };
  assert.equal(I.reactWork([m, card], { turnOf: open }).size, 0, "답한 메시지");
  assert.equal(I.reactWork([m], { lr: [react(sec(3), "a", "", "clear")], turnOf: open }).size, 0, "clear");
  const own = { lr: [react(sec(3), "a", "👀")], turnOf: open };
  assert.deepEqual(chips(I.reactModel([m], own), m), [{ emoji: "👀", count: 1 }], "자동 👀는 리더의 👀에 합쳐진다");
  assert.deepEqual(work(I.reactWork([m], own), m), ["l:a"]);
});

test("reactWork: 그 세션에 보낸 가장 새 메시지에만, 두 세션이면 둘 다", () => {
  const m1 = me(sec(0), { key: "k1" });
  const m2 = me(sec(10), { key: "k2", tos: ["a", "b"] });
  const t = { prompt: sec(12), stop: sec(11) };
  const out = I.reactWork([m1, m2], { turnOf: (actor) => (actor === "l:a" || actor === "l:b" ? t : null) });
  assert.deepEqual(work(out, m1), []);
  assert.deepEqual(work(out, m2), ["l:a", "l:b"]);
  assert.deepEqual([...I.reactModel([m1, m2], { turnOf: (actor) => (actor === "l:a" || actor === "l:b" ? t : null) }).keys()], ["k2"]);
});

test("workStep: 첫 줄만, 40자에서 자르고(…), 한국어가 없는 글은 보이지 않는다", () => {
  assert.equal(I.WORK_STEP_MAX, 40);
  assert.equal(I.workStep("테스트 돌리는 중\n둘째 줄"), "테스트 돌리는 중");
  assert.equal(I.workStep("  PR #12 검토\t중 "), "PR #12 검토 중");
  const long = I.workStep("가".repeat(60));
  assert.equal(Array.from(long).length, 40);
  assert.ok(long.endsWith("…"));
  assert.equal(I.workStep("Running npm test"), "");
  assert.equal(I.workStep(""), "");
  assert.equal(I.workStep(null), "");
});

// ---- the person's own
test("reactToggle: 같은 이모지를 다시 누르면 빠지고, 세트 밖 이모지는 바꾸지 못한다", () => {
  let l = I.reactToggle([], "m:1", "👍", 10);
  assert.deepEqual(l, [{ k: "m:1", e: ["👍"], at: 10 }]);
  l = I.reactToggle(l, "m:1", "❤️", 20);
  assert.deepEqual(l[0].e, ["👍", "❤️"]);
  l = I.reactToggle(l, "m:1", "👍", 30);
  assert.deepEqual(l[0].e, ["❤️"]);
  assert.deepEqual(I.reactToggle(l, "m:1", "🔥", 40), l);
  assert.deepEqual(I.reactToggle(l, "m:1", "❤️", 50), []);
  assert.deepEqual(I.reactToggle(null, "", "👍"), []);
});

test("reactToggle: 최근에 만진 메시지가 앞, REACT_MAX개까지만 남긴다", () => {
  let l = [];
  for (let i = 0; i < I.REACT_MAX + 5; i++) l = I.reactToggle(l, `m:${i}`, "👍", i);
  assert.equal(l.length, I.REACT_MAX);
  assert.equal(l[0].k, `m:${I.REACT_MAX + 4}`);
  assert.equal(l.some((x) => x.k === "m:0"), false);
});

test("reactMine: 세트 안의 이모지만 {메시지 키: [이모지]}로 돌려준다 (망가진 저장값은 무시)", () => {
  assert.deepEqual(I.reactMine([{ k: "m:1", e: ["👍", "🔥"], at: 1 }, { k: "m:2", e: ["🔥"] }, null, { k: 3, e: [] }]), { "m:1": ["👍"] });
  assert.deepEqual(I.reactMine("junk"), {});
});

test("reactModel: 사람 반응은 mine 칩으로 보이고 rxKey(desk 기록 id)로 이어진다", () => {
  const m = me(sec(0), { key: "k", id: "123-0" });
  assert.equal(I.rxKey(m), "m:123-0");
  const out = I.reactModel([m], { mine: I.reactMine(I.reactToggle([], I.rxKey(m), "🎉", 1)) });
  assert.deepEqual(chips(out, m), [{ emoji: "🎉", count: 1, mine: true }]);
  const noId = me(sec(0), { key: "me|1|abc#2" });
  assert.equal(I.rxKey(noId), I.rxKey({ key: "me|1|abc#7" }), "끝의 #번호는 키에 영향이 없다");
});

// ---- po-hook
function hookEnv(dir) { return { HERDR_INBOX_DIR: dir, HC_TERMINAL_ID: "po-t" }; }
function runStop(text, pid) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-react-"));
  const I2 = { ...I, loadNames: () => false, setNames: () => {}, isAgentName: () => false, poId: () => "po1", poFile: (d, id) => path.join(d, "po", `${id}.jsonl`), inboxDir: () => dir, writePoSession: () => true };
  const payload = { hook_event_name: "Stop", last_assistant_message: text, prompt_id: pid, session_id: "s1", transcript_path: path.join(dir, "t.jsonl") };
  const r = hook.run(hookEnv(dir), payload, I2, () => ({ name: "po", labels: { role: "po", po: "po1" } }), T0, null);
  return { r, dir };
}
test("po-hook: 마지막 답이 이모지 하나뿐이면 말풍선이 아니라 같은 pid의 반응 줄을 쓴다", () => {
  const { r, dir } = runStop("👍", "p1");
  assert.deepEqual(r.line, { ts: iso(T0), kind: "react", emoji: "👍", op: "add", pid: "p1", src: "hook" });
  const written = fs.readFileSync(path.join(dir, "po", "po1.jsonl"), "utf8");
  assert.equal(JSON.parse(written.trim()).kind, "react");
  assert.deepEqual(I.parsePoLines(written), [], "말풍선(say)으로 읽히지 않는다");
  assert.equal(I.parsePoReacts(written)[0].pid, "p1");
});

test("po-hook: 일반 답은 그대로 say 줄이고, pid가 없는 이모지 답도 say로 남는다", () => {
  assert.equal(runStop("확인했습니다 👍", "p1").r.line.kind, "say");
  assert.equal(runStop("👍", "").r.line.kind, "say");
});

// ---- turn files
test("session 턴 기록: UserPromptSubmit·Stop 시각을 터미널별로 남기고 readTurns가 돌려준다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-turn-"));
  const env = { HERDR_INBOX_DIR: dir, HC_TERMINAL_ID: "t-1" };
  assert.equal(S.recordTurn(env, { hook_event_name: "UserPromptSubmit" }, 1000, dir), true);
  assert.equal(S.recordTurn(env, { hook_event_name: "Stop" }, 2000, dir), true);
  assert.equal(S.recordTurn(env, { hook_event_name: "PreToolUse" }, 3000, dir), false);
  assert.equal(S.recordTurn({ HERDR_INBOX_DIR: dir, HC_TERMINAL_ID: "../x" }, { hook_event_name: "Stop" }, 3000, dir), false);
  assert.deepEqual(S.readTurns(dir, 3000), { "t-1": { prompt: 1000, stop: 2000 } });
  assert.deepEqual(S.readTurns(path.join(dir, "none"), 3000), {});
  assert.deepEqual(S.readTurns(dir, 3000 + S.MAX_AGE_MS + 1), {}, "오래된 기록은 읽지 않는다");
});

// ---- the shared block
test("reactModel·reactWork·reactToggle·reactMine·rxKey: main.js의 chat 블록과 inbox.cjs가 글자까지 같다", () => {
  const grab = (f) => {
    const s = fs.readFileSync(path.join(__dirname, "../mods/inbox", f), "utf8");
    const a = s.indexOf("const REACT_SET");
    const b = s.indexOf("// What the person sent from the desk, one record per send");
    assert.ok(a > 0 && b > a, f);
    return s.slice(a, b);
  };
  assert.equal(grab("main.js"), grab("inbox.cjs"));
});

// ---- #289: reactions set on the phone (remote/react.jsonl, SET ops) applied to the desk's own list
const rop = (ms, k, e, on, o = {}) => ({ v: 1, id: `x-${ms}-1`, ms, k, e, on, src: "phone", ...o });
const reactDir = (lines) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-rx-phone-"));
  if (lines) {
    fs.mkdirSync(path.join(dir, I.REMOTE_SENT_DIR));
    fs.writeFileSync(path.join(dir, I.REMOTE_SENT_DIR, I.REMOTE_REACT_FILE), lines.join("\n") + "\n");
  }
  return dir;
};

test("readRemoteReact: 올바른 줄만, 같은 id는 처음 것, ms 순으로 읽고 파일이 없으면 빈 목록", () => {
  const dir = reactDir([
    JSON.stringify(rop(30, "m:1", "👍", true)),
    JSON.stringify(rop(10, "m:2", "❤️", false)),
    JSON.stringify(rop(30, "m:9", "🎉", true)), // same id x-30-1: the first one stays
    JSON.stringify(rop(40, "m:1", "🔥", true)), // emoji outside REACT_SET
    JSON.stringify(rop(41, "", "👍", true)),
    JSON.stringify(rop(42, "k".repeat(81), "👍", true)),
    JSON.stringify(rop(43, "m:1", "👍", "yes")),
    JSON.stringify(rop(0, "m:1", "👍", true)),
    JSON.stringify(rop(44, "m:1", "👍", true, { ms: "44" })),
    JSON.stringify(rop(45, "m:1", "👍", true, { v: 2 })),
    JSON.stringify(rop(46, "m:1", "👍", true, { id: "" })),
    "{broken",
    JSON.stringify(rop(50, "k".repeat(80), "🙏", true)),
  ]);
  assert.deepEqual(I.readRemoteReact(dir).map((o) => [o.ms, o.k.length, o.e, o.on]), [[10, 3, "❤️", false], [30, 3, "👍", true], [50, 80, "🙏", true]]);
  assert.deepEqual(I.readRemoteReact(reactDir()), []);
  assert.deepEqual(I.collect(dir).remoteReact.length, 3);
  assert.deepEqual(I.collect(reactDir()).remoteReact, []);
});

test("readRemoteReact: 마지막 REMOTE_REACT_MAX개만", () => {
  const n = I.REMOTE_REACT_MAX + 20;
  const out = I.readRemoteReact(reactDir(Array.from({ length: n }, (_, i) => JSON.stringify(rop(i + 1, `m:${i}`, "👍", true)))));
  assert.equal(out.length, I.REMOTE_REACT_MAX);
  assert.equal(out[0].ms, 21);
  assert.equal(out.at(-1).ms, n);
});

test("reactApplyPhone: on은 붙이고 off는 떼며, 이미 그 상태면 그대로, mark는 본 것 중 가장 새 ms", () => {
  const ops = [rop(20, "m:1", "👍", true), rop(10, "m:1", "❤️", true), rop(30, "m:2", "✅", true), rop(40, "m:1", "❤️", false)];
  const r = I.reactApplyPhone([], ops, 0);
  assert.deepEqual(I.reactMine(r.list), { "m:1": ["👍"], "m:2": ["✅"] });
  assert.equal(r.mark, 40);
  // the same ops again past the mark: nothing (same list, same mark)
  const again = I.reactApplyPhone(r.list, ops, r.mark);
  assert.equal(again.list, r.list);
  assert.equal(again.mark, 40);
  // re-applied with no mark: SET ops are idempotent
  assert.deepEqual(I.reactMine(I.reactApplyPhone(r.list, ops, 0).list), I.reactMine(r.list));
  // an op whose state already holds changes nothing but moves the mark
  const held = I.reactApplyPhone(r.list, [rop(50, "m:1", "👍", true), rop(60, "m:3", "🙏", false)], 40);
  assert.equal(held.list, r.list);
  assert.equal(held.mark, 60);
});

test("reactApplyPhone: mark 이하의 op는 건너뛰고, 잘못된 op는 무시하며, 데스크에서 붙인 반응과 섞인다", () => {
  const desk = I.reactToggle([], "m:1", "🎉", 5);
  const r = I.reactApplyPhone(desk, [rop(10, "m:1", "🎉", false), rop(20, "m:1", "👍", true), null, rop(30, "m:1", "🔥", true), rop(31, "", "👍", true), rop(32, "m:1", "✅", 1), { k: "m:1", e: "✅", on: true }], 10);
  assert.deepEqual(I.reactMine(r.list), { "m:1": ["🎉", "👍"] }, "the op at the mark is old: 🎉 stays");
  assert.equal(r.mark, 20);
  assert.deepEqual(I.reactApplyPhone(null, undefined, undefined), { list: [], mark: 0 });
});

test("main.js: 휴대폰 반응은 load에서 적용하고 view 안에서는 쓰지 않는다", () => {
  const s = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  const load = s.slice(s.indexOf("\n  load(cx) {"), s.indexOf("\n  dataSig(d, shown) {"));
  assert.ok(load.indexOf("this.data = d;") > 0 && load.indexOf("this.phoneReacts();") > load.indexOf("this.data = d;"));
  assert.match(s, /const REACT_PHONE_KEY = "inbox\.reactPhone";/);
});
