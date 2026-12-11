"use strict";
// #324 desk schedules (예약) on the phone: the phone's pure helpers (pwa/sched.js) and the bridge's sched answers,
// the latter against the real schedules CLI with its store in a temp folder (never the person's own store).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-remote-test-"));
process.env.HERDR_APP_HOME = path.join(TMP, "app"); // no installed copy here: the bridge falls back to this repo's schedules.cjs
process.env.SCHEDULES_HOME = path.join(TMP, "schedules");
process.env.SCHEDULES_NO_OS_NOTIFY = "1";
const bridge = require("../bridge/bridge.cjs");
const sched_ = () => import(pathToFileURL(path.join(__dirname, "../pwa/sched.js")).href);
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test("sched.js: a schedule in words, like the desk", async () => {
  const { schedWords } = await sched_();
  assert.equal(schedWords({ kind: "preset", preset: "weekdays", time: "09:00" }), "평일 09:00");
  assert.equal(schedWords({ kind: "preset", preset: "daily", time: "21:30" }), "매일 21:30");
  assert.equal(schedWords({ kind: "preset", preset: "hourly", time: "00:15" }), "매시간 15분");
  assert.equal(schedWords({ kind: "preset", preset: "weekly", time: "08:00", weekday: 1 }), "매주 월 08:00");
  assert.equal(schedWords({ kind: "preset", preset: "weekly", time: "08:00", weekday: 0 }), "매주 일 08:00");
  assert.equal(schedWords({ kind: "cron", text: "0 9 * * 1-5" }), "cron 0 9 * * 1-5");
  assert.equal(schedWords({ kind: "rrule", text: "FREQ=DAILY" }), "RRULE FREQ=DAILY");
  assert.equal(schedWords(null), "알 수 없음");
  assert.equal(schedWords({ kind: "preset", preset: "yearly", time: "09:00" }), "알 수 없음");
});

test("sched.js: run status labels and the time a run is dated by", async () => {
  const { statusLabel, runAt } = await sched_();
  assert.deepEqual(statusLabel("완료"), ["green", "성공"]);
  assert.deepEqual(statusLabel("실패"), ["red", "실패"]);
  assert.deepEqual(statusLabel("입력 대기"), ["orange", "입력 대기"]);
  assert.deepEqual(statusLabel("놓침"), ["gray", "놓침"]);
  assert.deepEqual(statusLabel("실행 중"), ["blue", "진행 중"]);
  assert.deepEqual(statusLabel("검사로 건너뜀"), ["gray", "건너뜀"]);
  assert.deepEqual(statusLabel("새 상태"), ["gray", "새 상태"]);
  assert.deepEqual(statusLabel(undefined), ["gray", "알 수 없음"]);
  assert.equal(runAt({ status: "완료", scheduledAt: 1, startedAt: 2, finishedAt: 3 }), 3);
  assert.equal(runAt({ status: "실행 중", scheduledAt: 1, startedAt: 2 }), 2);
  assert.equal(runAt({ status: "놓침", scheduledAt: 1, finishedAt: 3 }), 1);
  assert.equal(runAt({ status: "검사로 건너뜀", scheduledAt: 5, startedAt: 6, finishedAt: 7 }), 5);
  assert.equal(runAt(null), 0);
});

test("sched.js: next-run times in words (오늘 / 내일 / 어제 / date)", async () => {
  const { whenText, nextLine } = await sched_();
  const now = new Date(2026, 11, 14, 10, 0).getTime(); // Monday 14 Dec 2026, phone's local time
  assert.equal(whenText(new Date(2026, 11, 14, 9, 5).getTime(), now), "오늘 09:05");
  assert.equal(whenText(new Date(2026, 11, 15, 0, 0).getTime(), now), "내일 00:00");
  assert.equal(whenText(new Date(2026, 11, 13, 21, 30).getTime(), now), "어제 21:30");
  assert.equal(whenText(new Date(2026, 11, 18, 9, 0).getTime(), now), "12/18(금) 09:00");
  assert.equal(whenText(0, now), "");
  assert.equal(whenText(null, now), "");
  const it = { enabled: true, schedule: { kind: "preset", preset: "weekdays", time: "09:00" }, nextRun: new Date(2026, 11, 15, 9, 0).getTime() };
  assert.equal(nextLine(it, now), "평일 09:00 · 다음 내일 09:00");
  assert.equal(nextLine({ ...it, enabled: false }, now), "평일 09:00 · 꺼짐");
  assert.equal(nextLine({ ...it, nextRun: null }, now), "평일 09:00 · 다음 실행 없음");
});

test("sched.js: requests are checked before they are sent", async () => {
  const { schedReq } = await sched_();
  const sid = "0123abcd", sch = { preset: "weekly", time: "09:00", weekday: 3 };
  assert.deepEqual(schedReq("list"), { ok: true, m: { op: "list" } });
  assert.equal(schedReq("rm").ok, false);
  assert.deepEqual(schedReq("toggle", { sid, on: false }), { ok: true, m: { op: "toggle", sid, on: false } });
  assert.equal(schedReq("toggle", { sid, on: "off" }).ok, false);
  assert.equal(schedReq("run", { sid: "../x" }).ok, false);
  assert.equal(schedReq("delete", {}).ok, false);
  // a new schedule needs every field; the program defaults to claude
  const neu = schedReq("validate", { name: "  아침 정리 ", prompt: "PR 정리", schedule: sch, folder: "/tmp/x" });
  assert.deepEqual(neu, { ok: true, m: { op: "validate", name: "아침 정리", prompt: "PR 정리", schedule: { kind: "preset", preset: "weekly", time: "09:00", weekday: 3 }, folder: "/tmp/x", program: "claude" } });
  assert.equal(schedReq("save", { name: "a", prompt: "b", schedule: sch }).msg, "작업 폴더를 고르세요");
  assert.equal(schedReq("save", { name: "", prompt: "b", schedule: sch, folder: "/x" }).msg, "이름을 입력하세요");
  assert.equal(schedReq("save", { name: "x".repeat(61), prompt: "b", schedule: sch, folder: "/x" }).ok, false);
  assert.equal(schedReq("save", { name: "a", prompt: "  ", schedule: sch, folder: "/x" }).msg, "프롬프트를 입력하세요");
  assert.equal(schedReq("save", { name: "a", prompt: "x".repeat(8001), schedule: sch, folder: "/x" }).ok, false);
  assert.equal(schedReq("save", { name: "a", prompt: "b", schedule: { preset: "weekly", time: "09:00" }, folder: "/x" }).ok, false); // no weekday
  assert.equal(schedReq("save", { name: "a", prompt: "b", schedule: { preset: "daily", time: "25:00" }, folder: "/x" }).ok, false);
  assert.equal(schedReq("save", { name: "a", prompt: "b", schedule: sch, folder: "/x", program: "bash" }).ok, false);
  // an edit sends only what it changes: no folder, no program
  assert.deepEqual(schedReq("save", { sid, name: "새 이름" }), { ok: true, m: { op: "save", sid, name: "새 이름" } });
  assert.deepEqual(schedReq("save", { sid, schedule: { preset: "daily", time: "07:30" } }).m.schedule, { kind: "preset", preset: "daily", time: "07:30" });
  assert.equal(schedReq("save", { sid: "zz", name: "a" }).ok, false);
});

test("sched.js: answers are kept to the drawn fields", async () => {
  const { cleanList, cleanRuns } = await sched_();
  const list = cleanList([{ id: "0123abcd", name: "a", enabled: true, schedule: { kind: "preset", preset: "daily", time: "09:00", extra: 1 }, nextRun: 5, last: { status: "완료", finishedAt: 9, junk: "x" }, warnings: ["w", 3] },
    { id: "bad id" }, null]);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].schedule, { kind: "preset", preset: "daily", time: "09:00" });
  assert.deepEqual(list[0].last, { status: "완료", trigger: "", finishedAt: 9 });
  assert.deepEqual(list[0].warnings, ["w"]);
  assert.deepEqual(cleanRuns([{ status: "실패", trigger: "수동", startedAt: 1, error: "e".repeat(400) }, 7]).map((r) => r.error.length), [300]);
  assert.deepEqual(cleanList("x"), []);
});

test("bridge sched: requests are checked strictly", () => {
  const r = bridge.schedRequest;
  assert.equal(r({ op: "tick" }).ok, false);
  assert.equal(r({ op: "record" }).ok, false);
  assert.equal(r({ op: "run", sid: "0123abcd; rm -rf /" }).ok, false);
  assert.equal(r({ op: "toggle", sid: "0123abcd", on: 1 }).ok, false);
  assert.deepEqual(r({ op: "toggle", sid: "0123abcd", on: true }), { ok: true, req: { op: "toggle", sid: "0123abcd", on: true } });
  const sch = { kind: "preset", preset: "daily", time: "09:00" };
  assert.equal(r({ op: "save", name: "a", prompt: "b", schedule: sch, folder: "relative/dir" }).ok, false);
  assert.equal(r({ op: "save", name: "a\u0007", prompt: "b", schedule: sch, folder: "/x" }).ok, false);
  assert.equal(r({ op: "save", name: "a", prompt: "b", schedule: { kind: "cron", cron: "* * * * *" }, folder: "/x" }).ok, false);
  assert.equal(r({ op: "save", name: "a", prompt: "x".repeat(bridge.SCHED_PROMPT_MAX + 1), schedule: sch, folder: "/x" }).ok, false);
  // fields the phone may not set never reach the request
  const ok = r({ op: "save", name: "a", prompt: "b", schedule: sch, folder: "/x", precheck: { command: "rm" }, account: "x", model: "m" });
  assert.deepEqual(Object.keys(ok.req).sort(), ["folder", "name", "op", "program", "prompt", "schedule"]);
});

test("bridge sched: an edit keeps every stored field but name, prompt and time", () => {
  const stored = { id: "0123abcd", name: "old", enabled: false, program: "codex", prompt: "p", model: "m", effort: "high", account: "acct", schedule: { kind: "cron", cron: "0 9 * * *" },
    timezone: "Asia/Seoul", graceMinutes: 30, notify: "all", precheck: { command: "test -f x", timeoutSec: 10 }, folder: { mode: "worktree", path: "/r" }, reuseSession: true, createdAt: 1, cursor: 9 };
  const spec = bridge.schedSpec({ op: "save", sid: "0123abcd", name: "new", schedule: { kind: "preset", preset: "daily", time: "08:00" } }, stored);
  assert.equal(spec.name, "new");
  assert.equal(spec.prompt, "p");
  assert.deepEqual(spec.schedule, { kind: "preset", preset: "daily", time: "08:00" });
  assert.deepEqual(spec.precheck, stored.precheck);
  assert.deepEqual(spec.folder, stored.folder);
  assert.equal(spec.account, "acct");
  assert.equal(spec.cursor, undefined);
  const neu = bridge.schedSpec({ name: "n", prompt: "p", schedule: { kind: "preset", preset: "daily", time: "08:00" }, folder: "/f", program: "claude" }, null);
  assert.deepEqual([neu.precheck, neu.account, neu.folder], [null, "", { mode: "existing", path: "/f" }]);
});

test("bridge sched: an answer always fits one frame", () => {
  const item = (i) => bridge.schedItem({ id: `0000000${i % 10}`, name: `n${i}`, enabled: true, program: "claude", prompt: "가".repeat(8000), schedule: { kind: "preset", preset: "daily", time: "09:00" }, folder: { mode: "existing", path: "/x" } });
  const res = bridge.schedFit({ ok: true, list: Array.from({ length: 200 }, (_, i) => item(i)) });
  assert.ok(Buffer.byteLength(JSON.stringify(res)) <= bridge.BATCH_BYTES);
  assert.ok(res.list.every((x) => x.cut === true));
  const runs = bridge.schedFit({ ok: true, item: item(1), runs: Array.from({ length: 20 }, () => ({ status: "실패", error: "e".repeat(300) })) });
  assert.ok(Buffer.byteLength(JSON.stringify(runs)) <= bridge.BATCH_BYTES);
  assert.equal(runs.item.prompt.length, 8000); // small enough: nothing cut
});

test("bridge sched: list, validate, save, edit, toggle, runs and delete through the real CLI (temp store)", async (t) => {
  const cli = bridge.schedCli();
  assert.ok(cli && cli.endsWith(path.join("herdr", "mods", "schedules", "schedules.cjs")), "uses this repo's CLI when none is installed");
  const work = fs.mkdtempSync(path.join(TMP, "work-"));
  const ask = (m) => bridge.schedAnswer(m);

  let r = await ask({ op: "list" });
  assert.equal(r.ok, true, r.msg);
  assert.deepEqual(r.list, []);
  // a new schedule only goes to a folder an existing one already uses
  r = await ask({ op: "options" });
  assert.deepEqual(r, { ok: true, folders: [] });
  r = await ask({ op: "save", name: "x", prompt: "y", schedule: { kind: "preset", preset: "daily", time: "09:00" }, folder: work });
  assert.equal(r.ok, false);
  assert.match(r.msg, /작업 폴더/);
  // seed one from the desk's side, as the desk's own form would
  const seed = { name: "desk", enabled: false, program: "claude", prompt: "seed", schedule: { kind: "preset", preset: "daily", time: "09:00" }, folder: { mode: "existing", path: work } };
  const s = await bridge.schedExec(["save", "--b64", Buffer.from(JSON.stringify(seed)).toString("base64")]);
  assert.equal(s.ok, true, s.error);
  r = await ask({ op: "options" });
  assert.equal(r.folders.length, 1);
  assert.equal(fs.realpathSync(r.folders[0]), fs.realpathSync(work));
  const folder = r.folders[0];

  // validate: the next three runs, then save
  const spec = { name: "아침 정리", prompt: "PR을 정리해 줘", schedule: { kind: "preset", preset: "weekdays", time: "09:00" }, folder };
  r = await ask({ op: "validate", ...spec });
  assert.equal(r.ok, true, r.msg);
  assert.equal(r.valid, true, JSON.stringify(r.errors));
  assert.equal(r.next.length, 3);
  assert.ok(r.next.every((x) => x > Date.now()));
  assert.match(r.summary, /^평일 09:00/);
  r = await ask({ op: "save", ...spec });
  assert.equal(r.ok, true, r.msg);
  const id = r.item.id;
  assert.match(id, /^[0-9a-f]{8}$/);
  assert.equal(r.item.enabled, true);
  assert.equal(r.item.folder, folder);

  // edit: name and time change; the prompt and folder stay
  r = await ask({ op: "validate", sid: id, schedule: { kind: "preset", preset: "hourly", time: "00:30" } });
  assert.equal(r.valid, true);
  assert.match(r.summary, /^매시간 30분/);
  r = await ask({ op: "save", sid: id, name: "점심 정리", schedule: { kind: "preset", preset: "daily", time: "12:00" } });
  assert.equal(r.ok, true, r.msg);
  assert.equal(r.item.id, id);
  assert.equal(r.item.name, "점심 정리");
  assert.equal(r.item.prompt, "PR을 정리해 줘");
  assert.deepEqual(r.item.schedule, { kind: "preset", preset: "daily", time: "12:00" });
  r = await ask({ op: "save", sid: "ffffffff", name: "z" });
  assert.equal(r.ok, false);

  // toggle off and on
  r = await ask({ op: "toggle", sid: id, on: false });
  assert.deepEqual(r, { ok: true, enabled: false });
  r = await ask({ op: "list" });
  const row = r.list.find((x) => x.id === id);
  assert.equal(row.enabled, false);
  assert.equal(row.name, "점심 정리");
  assert.ok(r.list.some((x) => x.name === "desk"));
  r = await ask({ op: "toggle", sid: id, on: true });
  assert.deepEqual(r, { ok: true, enabled: true });

  // runs: none yet, with the full item
  r = await ask({ op: "runs", sid: id });
  assert.equal(r.ok, true);
  assert.deepEqual(r.runs, []);
  assert.equal(r.item.id, id);

  // delete
  r = await ask({ op: "delete", sid: id });
  assert.deepEqual(r, { ok: true });
  r = await ask({ op: "list" });
  assert.equal(r.list.some((x) => x.id === id), false);
  r = await ask({ op: "delete", sid: id });
  assert.equal(r.ok, false);
  assert.ok(r.msg);
  // the store is the temp one
  assert.ok(fs.existsSync(path.join(process.env.SCHEDULES_HOME, "automations.json")) || fs.readdirSync(process.env.SCHEDULES_HOME).length > 0);
  t.diagnostic(`store ${process.env.SCHEDULES_HOME}`);
});

test("bridge sched: a CLI that is missing or answers nonsense gives a Korean message", async () => {
  const none = await bridge.schedExec(["list"], { cli: null });
  assert.equal(none.ok, false);
  assert.match(none.error, /설치/);
  const junk = path.join(TMP, "junk.cjs");
  fs.writeFileSync(junk, "process.stdout.write('not json')\n");
  const bad = await bridge.schedExec(["list"], { cli: junk });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /읽지 못했습니다/);
  const slow = path.join(TMP, "slow.cjs");
  fs.writeFileSync(slow, "setTimeout(() => {}, 5000)\n");
  const late = await bridge.schedExec(["list"], { cli: slow, timeout: 300 });
  assert.equal(late.ok, false);
  assert.match(late.error, /제때/);
  const r = await bridge.schedAnswer({ op: "list" }, async () => ({ ok: false, error: "x" }));
  assert.equal(r.ok, false);
  assert.ok(r.msg);
});

// A run's answer (#324): the last assistant text after the run's prompt, read from the transcript the session record names.
const T0 = Date.parse("2026-12-11T00:09:34.229Z");
const iso = (ms) => new Date(ms).toISOString();
const tline = (type, at, content, more = {}) => JSON.stringify({ type, timestamp: iso(at), isSidechain: false, message: { role: type, content, ...(more.id ? { id: more.id } : {}) }, ...more.top });
const transcript = () => [
  tline("assistant", T0 - 60000, [{ type: "text", text: "an earlier session's answer" }], { id: "m0" }),
  tline("user", T0 - 12, "예약 프롬프트"),
  tline("assistant", T0 + 2000, [{ type: "thinking", thinking: "..." }], { id: "m1" }),
  tline("assistant", T0 + 2100, [{ type: "text", text: "확인합니다." }], { id: "m1" }),
  tline("assistant", T0 + 2200, [{ type: "tool_use", id: "x", name: "Bash", input: {} }], { id: "m1" }),
  tline("user", T0 + 3000, [{ type: "tool_result", tool_use_id: "x", content: "ok" }]),
  tline("user", T0 + 4000, "This session is being continued from a previous conversation", { top: { isCompactSummary: true, isVisibleInTranscriptOnly: true } }),
  tline("assistant", T0 + 5000, [{ type: "text", text: "sub" }], { id: "s1", top: { isSidechain: true } }),
  JSON.stringify({ type: "api-request-blob", content: [{ type: "text", text: '"type":"assistant"' }] }),
  "{broken",
  tline("assistant", T0 + 6000, [{ type: "text", text: "# 결과\n완료했습니다." }], { id: "m2" }),
  tline("assistant", T0 + 6100, [{ type: "text", text: "- 항목 하나" }], { id: "m2" }),
  tline("user", T0 + 90000, "사람이 나중에 친 말"),
  tline("assistant", T0 + 91000, [{ type: "text", text: "later answer" }], { id: "m3" }),
].join("\n");

test("transcriptAnswer: the last assistant text of the run's turn, past compaction and subagents", () => {
  assert.equal(bridge.transcriptAnswer(transcript(), T0), "# 결과\n완료했습니다.\n\n- 항목 하나");
  // a prompt long after the run's: another session owns the terminal now
  assert.equal(bridge.transcriptAnswer(transcript(), T0 - 3600000), null);
  assert.equal(bridge.transcriptAnswer("", T0), null);
  // no answer yet: only the prompt
  assert.equal(bridge.transcriptAnswer(tline("user", T0, "p"), T0), null);
});

test("runResult: reads the session record's transcript, only under ~/.claude/projects", async () => {
  const home = fs.mkdtempSync(path.join(TMP, "home-")), inbox = fs.mkdtempSync(path.join(TMP, "inbox-"));
  const proj = path.join(home, ".claude", "projects", "p");
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(path.join(inbox, "session"));
  const tr = path.join(proj, "s.jsonl");
  fs.writeFileSync(tr, transcript());
  fs.writeFileSync(path.join(inbox, "session", "t1ab.json"), JSON.stringify({ path: tr, sid: "s", at: iso(T0) }));
  const run = { id: "0123abcd", terminal: "t1ab", sentAt: T0 };
  assert.equal(await bridge.runResult(run, inbox, home), "# 결과\n완료했습니다.\n\n- 항목 하나");
  assert.equal(await bridge.runResult(run, inbox, home), "# 결과\n완료했습니다.\n\n- 항목 하나"); // cached
  assert.equal(await bridge.runResult({ ...run, sentAt: undefined }, inbox, home), null);
  assert.equal(await bridge.runResult({ ...run, terminal: "../x" }, inbox, home), null);
  assert.equal(await bridge.runResult({ ...run, terminal: "t1zz" }, inbox, home), null); // no record
  const out = path.join(home, "elsewhere.jsonl");
  fs.writeFileSync(out, transcript());
  fs.writeFileSync(path.join(inbox, "session", "t1cd.json"), JSON.stringify({ path: out, sid: "s", at: iso(T0) }));
  assert.equal(await bridge.runResult({ ...run, terminal: "t1cd" }, inbox, home), null);
  fs.symlinkSync(out, path.join(proj, "link.jsonl"));
  fs.writeFileSync(path.join(inbox, "session", "t1ef.json"), JSON.stringify({ path: path.join(proj, "link.jsonl"), sid: "s", at: iso(T0) }));
  assert.equal(await bridge.runResult({ ...run, terminal: "t1ef" }, inbox, home), null); // a link out of the projects folder
});

test("bridge sched: runs carry a preview of each answer; op result gives the whole text", async () => {
  const long = "가".repeat(5000);
  const runs = [{ id: "0000aaaa", status: "완료", trigger: "예약", startedAt: 1 }, { id: "0000bbbb", status: "완료", trigger: "수동", startedAt: 2 }, { id: "0000cccc", status: "실패", error: "e" }];
  const exec = async (args) => (args[0] === "runs" ? { ok: true, runs } : { ok: true, automations: [] });
  const result = async (r) => ({ "0000aaaa": "짧은 결과", "0000bbbb": long })[r.id] ?? null;
  const sid = "1234abcd";
  let r = await bridge.schedAnswer({ op: "runs", sid }, exec, result);
  assert.equal(r.ok, true);
  assert.deepEqual(r.runs.map((x) => [x.id, x.result?.length ?? 0, x.resultCut === true]), [["0000aaaa", 5, false], ["0000bbbb", 1200, true], ["0000cccc", 0, false]]);
  r = await bridge.schedAnswer({ op: "result", sid, rid: "0000bbbb" }, exec, result);
  assert.deepEqual(r, { ok: true, text: long });
  r = await bridge.schedAnswer({ op: "result", sid, rid: "0000cccc" }, exec, result);
  assert.equal(r.ok, false);
  assert.match(r.msg, /데스크 터미널/);
  assert.equal((await bridge.schedAnswer({ op: "result", sid, rid: "0000dddd" }, exec, result)).ok, false);
  assert.equal((await bridge.schedAnswer({ op: "result", sid, rid: "../x" }, exec, result)).msg, "실행 id가 올바르지 않습니다");
  // many long answers still fit one frame
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `0000${String(i).padStart(4, "0")}`, status: "완료" }));
  r = await bridge.schedAnswer({ op: "runs", sid }, async (a) => (a[0] === "runs" ? { ok: true, runs: many } : { ok: true, automations: [] }), async () => "😀".repeat(3000));
  assert.ok(Buffer.byteLength(JSON.stringify(r)) <= bridge.BATCH_BYTES);
  assert.equal(r.runs.length, 20);
});

test("pwa sched: result requests and run previews", async () => {
  const { schedReq, cleanRun } = await sched_();
  const sid = "1234abcd";
  assert.deepEqual(schedReq("result", { sid, rid: "0000aaaa" }), { ok: true, m: { op: "result", sid, rid: "0000aaaa" } });
  assert.equal(schedReq("result", { sid }).ok, false);
  assert.deepEqual(cleanRun({ id: "0000aaaa", status: "완료", trigger: "예약", result: "답", resultCut: true }), { id: "0000aaaa", status: "완료", trigger: "예약", result: "답", resultCut: true });
  assert.deepEqual(cleanRun({ id: "x", status: "완료", result: "  " }), { status: "완료", trigger: "" });
  assert.equal(cleanRun({ status: "완료", result: "a".repeat(3000) }).result.length, 2000);
  assert.equal(cleanRun({ status: "완료", result: "a".repeat(3000) }).resultCut, true);
});
