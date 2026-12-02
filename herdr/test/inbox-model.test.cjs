// node --test herdr/test/inbox-model.test.cjs
// #194: 실제로 돌고 있는 모델·노력 배지. 세션 기록(session.cjs), po-hook 연결, 모델 이름·배지·읽기, collect의 models·poModels, 화면 연결. 모두 임시 폴더만 쓴다.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const S = require("../mods/inbox/session.cjs");
const I = require("../mods/inbox/inbox.cjs");
const hook = require("../mods/inbox/po-hook.cjs");

const NOW = Date.UTC(2026, 11, 1);
const DAY = 86400000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "model194-"));
const env = (dir, tid = "t1") => ({ HERDR_INBOX_DIR: dir, HC_TERMINAL_ID: tid });
const abs = (...p) => path.resolve(os.tmpdir(), ...p); // an absolute path on every platform (C:\... on Windows)
const stopEv = (tp, sid = "s1") => ({ hook_event_name: "Stop", transcript_path: tp, session_id: sid });
const asst = (model, effort, extra = {}) => JSON.stringify({ type: "assistant", ...(effort ? { effort } : {}), message: { model, role: "assistant", content: [{ type: "text", text: "hi" }] }, ...extra });
const user = (t) => JSON.stringify({ type: "user", message: { role: "user", content: t } });
const writeT = (dir, name, lines) => { const f = path.join(dir, name); fs.writeFileSync(f, lines.join("\n") + "\n"); return f; };

// ---- modelName / modelBadge
test("modelName: 새 순서와 옛 순서의 모델 id를 사람이 읽는 이름으로 바꾼다", () => {
  const cases = {
    "claude-sonnet-5-5": "Sonnet 5.5", "claude-opus-4-7": "Opus 4.7", "claude-opus-5": "Opus 5", "claude-haiku-4-5-20251001": "Haiku 4.5",
    "claude-opus-4-1-20250805": "Opus 4.1", "claude-opus-4-20250514": "Opus 4", "claude-3-5-sonnet-20241022": "Sonnet 3.5", "claude-3-opus-latest": "Opus 3",
    "claude-opus-4-7[1m]": "Opus 4.7", "CLAUDE-SONNET-5-5": "Sonnet 5.5",
  };
  for (const [id, want] of Object.entries(cases)) assert.equal(I.modelName(id), want, id);
});

test("modelName: 모르는 모양은 claude- 뗀 id 그대로, 쓸 수 없는 값은 빈 문자열", () => {
  assert.equal(I.modelName("claude-fable-x"), "fable-x");
  assert.equal(I.modelName("some-model"), "some-model");
  for (const bad of ["", "<synthetic>", null, undefined, 5, {}, "x".repeat(81)]) assert.equal(I.modelName(bad), "", String(bad));
});

test("modelBadge: '모델 · 노력' 한 줄, 노력을 모르면 모델만, 모델이 없으면 빈 문자열", () => {
  assert.equal(I.modelBadge("claude-opus-5-5", "medium"), "Opus 5.5 · medium");
  assert.equal(I.modelBadge("claude-sonnet-5-5", "LOW"), "Sonnet 5.5 · low");
  assert.equal(I.modelBadge("claude-sonnet-5-5", ""), "Sonnet 5.5");
  assert.equal(I.modelBadge("claude-sonnet-5-5", "a b; rm -rf"), "Sonnet 5.5"); // an odd effort is dropped, never shown
  assert.equal(I.modelBadge("", "high"), "");
  assert.equal(I.modelBadge("<synthetic>", "high"), "");
});

// ---- modelOf / readModel
test("modelOf: 메인 대화의 마지막 어시스턴트 줄을 읽고, 사이드체인·합성·모델 없는 줄은 건너뛴다", () => {
  const text = [user("a"), asst("claude-opus-5-5", "high"), user("b"), asst("claude-sonnet-5-5", "low"), asst("claude-haiku-4-5", "max", { isSidechain: true }), asst("<synthetic>", ""), JSON.stringify({ type: "assistant", message: { content: [] } })].join("\n");
  assert.deepEqual(I.modelOf(text), { model: "claude-sonnet-5-5", effort: "low" });
});

test("modelOf: effort가 없으면 perTurnEffort, 둘 다 없으면 빈 노력, 어시스턴트가 없으면 빈 값", () => {
  assert.deepEqual(I.modelOf(JSON.stringify({ type: "assistant", perTurnEffort: "xhigh", message: { model: "claude-opus-5-5" } })), { model: "claude-opus-5-5", effort: "xhigh" });
  assert.deepEqual(I.modelOf(asst("claude-opus-5-5", "")), { model: "claude-opus-5-5", effort: "" });
  assert.deepEqual(I.modelOf(user("hi")), { model: "", effort: "" });
  assert.deepEqual(I.modelOf("not json\n{broken"), { model: "", effort: "" });
  assert.deepEqual(I.modelOf(null), { model: "", effort: "" });
});

test("readModel: 파일 끝에서 읽고, 마지막 응답이 이긴다(중간에 모델을 바꿨으면 다음 응답부터 바뀐다)", () => {
  const dir = tmp();
  const f = writeT(dir, "a.jsonl", [asst("claude-opus-5-5", "high"), user("x"), asst("claude-sonnet-5-5", "low")]);
  assert.deepEqual(I.readModel(f), { model: "claude-sonnet-5-5", effort: "low" });
  fs.appendFileSync(f, user("y") + "\n"); // a prompt with no reply yet: the last reply still decides
  assert.deepEqual(I.readModel(f), { model: "claude-sonnet-5-5", effort: "low" });
  fs.appendFileSync(f, asst("claude-opus-5-5", "medium") + "\n");
  assert.deepEqual(I.readModel(f), { model: "claude-opus-5-5", effort: "medium" });
});

test("readModel: 파일이 없거나 비었거나 첫 응답 전이면 빈 값이고 던지지 않는다", () => {
  const dir = tmp();
  assert.deepEqual(I.readModel(path.join(dir, "nope.jsonl")), { model: "", effort: "" });
  assert.deepEqual(I.readModel(writeT(dir, "e.jsonl", [])), { model: "", effort: "" });
  assert.deepEqual(I.readModel(writeT(dir, "u.jsonl", [user("only a prompt")])), { model: "", effort: "" });
});

test("readModel: 끝 64KB 안에 어시스턴트 줄이 없으면(거대한 줄) 1MiB까지 넓혀서 찾는다", () => {
  const dir = tmp();
  const huge = JSON.stringify({ type: "user", message: { role: "user", content: "z".repeat(300 * 1024) } });
  const f = writeT(dir, "big.jsonl", [asst("claude-opus-5-5", "high"), huge]);
  assert.deepEqual(I.readModel(f), { model: "claude-opus-5-5", effort: "high" });
  const f2 = writeT(dir, "big2.jsonl", [asst("claude-opus-5-5", "high"), JSON.stringify({ type: "user", message: { content: "z".repeat(2 * 1024 * 1024) } })]);
  assert.deepEqual(I.readModel(f2), { model: "", effort: "" }); // beyond the 1 MiB bound: nothing, not a guess
});

test("readModel: 서브에이전트의 별도 기록 파일은 메인 세션의 모델에 영향을 주지 않는다", () => {
  const dir = tmp();
  const main = writeT(dir, "main.jsonl", [asst("claude-opus-5-5", "high")]);
  const sub = writeT(dir, "agent-x.jsonl", [asst("claude-haiku-4-5", "low")]);
  assert.equal(I.modelBadge(I.readModel(main).model, I.readModel(main).effort), "Opus 5.5 · high");
  assert.equal(I.readModel(sub).model, "claude-haiku-4-5"); // read only when someone points at it: no record points a terminal at it
});

// ---- session.cjs
test("session.record: Stop·UserPromptSubmit이면 터미널 id별 파일에 {path, sid, at}을 쓰고 같은 내용은 다시 쓰지 않는다", () => {
  const dir = tmp();
  const tp = abs("t", "s1.jsonl");
  assert.equal(S.record(env(dir, "term-1"), stopEv(tp), NOW), true);
  const file = path.join(dir, "session", "term-1.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { path: tp, sid: "s1", at: new Date(NOW).toISOString() });
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(S.record(env(dir, "term-1"), stopEv(tp), NOW + 1000), false); // unchanged
  assert.equal(S.record(env(dir, "term-1"), { ...stopEv(tp), hook_event_name: "UserPromptSubmit" }, NOW + 2000), false);
  assert.equal(S.record(env(dir, "term-1"), stopEv(tp, "s2"), NOW + 3000), true); // a new session (/clear) is recorded
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).sid, "s2");
  assert.deepEqual(fs.readdirSync(path.join(dir, "session")), ["term-1.json"]); // no tmp file left
});

test("session.record: 오래 사는 세션은 6시간마다 at만 새로 고쳐 7일 만료에 걸리지 않는다", () => {
  const dir = tmp();
  const tp = abs("t", "s1.jsonl");
  S.record(env(dir), stopEv(tp), NOW);
  assert.equal(S.record(env(dir), stopEv(tp), NOW + S.REFRESH_MS - 1), false);
  assert.equal(S.record(env(dir), stopEv(tp), NOW + S.REFRESH_MS + 1), true);
  assert.equal(Date.parse(JSON.parse(fs.readFileSync(path.join(dir, "session", "t1.json"), "utf8")).at), NOW + S.REFRESH_MS + 1);
});

test("session.record: 다른 이벤트, 위험한 터미널 id, 절대 경로가 아니거나 .jsonl이 아닌 기록은 아무것도 쓰지 않는다", () => {
  const dir = tmp();
  const tp = abs("t", "s1.jsonl");
  assert.equal(S.record(env(dir), { ...stopEv(tp), hook_event_name: "PreToolUse" }, NOW), false);
  assert.equal(S.record(env(dir), null, NOW), false);
  assert.equal(S.record({ HERDR_INBOX_DIR: dir }, stopEv(tp), NOW), false); // no terminal id
  for (const bad of ["", "../x", "a/b", "..", ".h", "a b", "x".repeat(81)]) assert.equal(S.record(env(dir, bad), stopEv(tp), NOW), false, bad);
  for (const bad of ["", "rel/s.jsonl", "./s.jsonl", abs("t", "s1.txt"), abs("t", "s1.jsonl") + "\0", undefined, 5, "x".repeat(1100)]) assert.equal(S.record(env(dir), stopEv(bad), NOW), false, String(bad));
  assert.equal(fs.existsSync(path.join(dir, "session")), false);
});

test("session.record: 쓸 수 없는 폴더여도 던지지 않는다", () => {
  const dir = tmp();
  const blocker = path.join(dir, "file");
  fs.writeFileSync(blocker, "x");
  assert.equal(S.record(env(path.join(blocker, "sub")), stopEv(abs("t", "s.jsonl")), NOW), false);
});

test("session.readAll: 7일 안의 기록만 읽고, 깨진 파일·위험한 이름·없는 폴더는 건너뛴다", () => {
  const dir = tmp();
  const tp = abs("t", "s1.jsonl");
  S.record(env(dir, "fresh"), stopEv(tp), NOW - 6 * DAY);
  S.record(env(dir, "old"), stopEv(tp), NOW - 8 * DAY);
  fs.writeFileSync(path.join(dir, "session", "broken.json"), "{nope");
  fs.writeFileSync(path.join(dir, "session", "nopath.json"), JSON.stringify({ at: new Date(NOW).toISOString() }));
  fs.writeFileSync(path.join(dir, "session", ".hidden.json"), JSON.stringify({ path: tp, sid: "", at: new Date(NOW).toISOString() }));
  assert.deepEqual(S.readAll(dir, NOW), { fresh: { path: tp, sid: "s1" } });
  assert.deepEqual(S.readAll(path.join(dir, "missing"), NOW), {});
});

// ---- po-hook
test("po-hook run: PO가 아닌 터미널(리더·워커)의 Stop도 inbox.cjs·hc 없이 세션 기록을 남긴다", () => {
  const dir = tmp();
  const tp = abs("t", "lead.jsonl");
  const boom = () => { throw new Error("hc must not be called"); };
  const seen = hook.run(env(dir, "lead-t"), stopEv(tp), { hookLine: () => null, ...{} }, boom, NOW);
  assert.equal(seen, null);
  assert.deepEqual(S.readAll(dir, NOW), { "lead-t": { path: tp, sid: "s1" } });
});

test("po-hook run: SubagentStart는 세션 기록을 만들지 않고, 터미널 id가 없으면 아무것도 하지 않는다", () => {
  const dir = tmp();
  const tp = abs("t", "x.jsonl");
  hook.run(env(dir, "t9"), { hook_event_name: "SubagentStart", agent_id: "a1", transcript_path: tp }, null, () => null, NOW);
  hook.run({ HERDR_INBOX_DIR: dir }, stopEv(tp), { hookLine: () => null }, () => null, NOW);
  assert.deepEqual(S.readAll(dir, NOW), {});
});

test("po-hook run: 세션 기록이 실패해도 훅은 던지지 않고 PO 기록은 그대로 쓴다", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "session"), "a file where the folder should be"); // the record fails
  const line = { ts: new Date(NOW).toISOString(), kind: "say", text: "hello" };
  const I2 = { ...I, hookLine: () => line, loadNames: () => false, setNames: () => {}, isAgentName: () => false, poId: () => "po1", poFile: (d, id) => path.join(d, "po", `${id}.jsonl`), inboxDir: () => dir, writePoSession: () => true };
  const r = hook.run(env(dir, "po-t"), stopEv(abs("t", "po.jsonl")), I2, () => ({ name: "po", labels: { role: "po", po: "po1" } }), NOW, null);
  assert.equal(r.line.text, "hello");
  assert.equal(fs.existsSync(path.join(dir, "po", "po1.jsonl")), true);
});

test("po-hook: 소스는 PO 문턱(I.hookLine) 앞에서 세션 기록을 부른다", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/po-hook.cjs"), "utf8");
  const at = src.indexOf('require("./session.cjs").record(env, payload, now)');
  assert.ok(at > 0, "session.record is wired");
  assert.ok(at < src.indexOf("I.hookLine(payload, now)"), "before the PO gate");
  assert.ok(at > src.indexOf('require("./subagents.cjs").record'), "after the subagent branch (which returns first)");
  assert.match(src, /I\.writePoSession\(I\.inboxDir\(\), po \|\| id, payload, now\)/); // the PO session record is untouched
});

// ---- collect
test("collect: 터미널별 models와 PO별 poModels를 완성된 문자열로 준다(응답 전·기록 없음·오래됨은 항목 없음)", () => {
  const dir = tmp();
  const now = Date.now();
  const lead = writeT(dir, "lead.jsonl", [asst("claude-sonnet-5-5", "low")]);
  const fresh = writeT(dir, "fresh.jsonl", [user("no reply yet")]);
  const po = writeT(dir, "po.jsonl", [asst("claude-opus-5-5", "medium")]);
  const stale = writeT(dir, "stale.jsonl", [asst("claude-opus-5-5", "high")]);
  fs.utimesSync(stale, new Date(now - 9 * DAY), new Date(now - 9 * DAY));
  S.record(env(dir, "t-lead"), stopEv(lead), now);
  S.record(env(dir, "t-fresh"), stopEv(fresh), now);
  S.record(env(dir, "t-stale"), stopEv(stale), now);
  S.record(env(dir, "t-gone"), stopEv(abs("t", "gone-" + now + ".jsonl")), now);
  I.writePoSession(dir, "po1", stopEv(po), now);
  const d = I.collect(dir);
  assert.deepEqual(d.models, { "t-lead": "Sonnet 5.5 · low" });
  assert.deepEqual(d.poModels, { po1: "Opus 5.5 · medium" });
});

test("collect: 폴더가 없어도 models·poModels는 빈 객체로 항상 있다", () => {
  const d = I.collect(path.join(tmp(), "missing"));
  assert.deepEqual([d.models, d.poModels], [{}, {}]);
});

test("collect: 기록이 너무 많아도 40개까지만 읽는다", () => {
  const dir = tmp();
  const now = Date.now();
  const f = writeT(dir, "m.jsonl", [asst("claude-opus-5-5", "high")]);
  for (let i = 0; i < 60; i++) S.record(env(dir, `t${i}`), stopEv(f), now);
  assert.equal(Object.keys(I.collect(dir).models).length, 40);
});

// ---- screen wiring (main.js is a sandboxed ESM mod: pinned by its text)
const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
test("main.js: 리더 이름 옆과 PO 방 머리글에 흐린 배지 하나, 툴팁 문구, 끊긴 방은 PO 배지 없음", () => {
  assert.match(MAIN, /leaderModel\(s\) \{/);
  assert.match(MAIN, /this\.data\?\.models\?\.\[term\.address\]/);
  assert.match(MAIN, /const poModel = curRoom\?\.off \|\| !v\.pick \|\| v\.pick === PO_OTHER \? "" : String\(this\.data\?\.poModels\?\.\[v\.pick\] \|\| \(rpo && this\.data\?\.models\?\.\[rpo\]\) \|\| ""\)/);
  assert.equal((MAIN.match(/실행 중인 모델\(세션 기록의 마지막 응답 기준\)/g) ?? []).length, 2);
  assert.match(MAIN, /\.when\(Boolean\(model\), /);
  assert.match(MAIN, /\.when\(Boolean\(poModel\), /);
  const i = MAIN.indexOf(".when(Boolean(model), "), j = MAIN.indexOf(".when(Boolean(poModel), ");
  for (const at of [i, j]) assert.match(MAIN.slice(at, at + 260), /\.flex_none\(\)\.max_w\(\d+\)\.truncate\(\)\.text_size\(fz\(10\)\)\.text_color\(t\.dim\)/);
});

test("main.js: 모델 배지는 데이터의 문자열을 그릴 뿐이고 inbox.cjs를 읽지 않는다", () => {
  assert.doesNotMatch(MAIN, /readModel\(|collectModels\(|modelBadge\(/);
});
