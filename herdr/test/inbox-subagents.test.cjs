// node --test herdr/test/inbox-subagents.test.cjs
// #160: 서브에이전트 시작·끝 훅 기록(subagents.cjs), po-hook의 서브에이전트 가지, `inbox.cjs subagents` 명령. 모두 임시 폴더만 쓴다.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const S = require("../mods/inbox/subagents.cjs");
const hook = require("../mods/inbox/po-hook.cjs");

const NOW = 1_000_000_000_000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sub160-"));
const env = (dir, tid = "t1") => ({ HERDR_INBOX_DIR: dir, HC_TERMINAL_ID: tid });
const start = (id, type = "Explore") => ({ hook_event_name: "SubagentStart", agent_id: id, agent_type: type });
const stop = (id, type = "Explore") => ({ hook_event_name: "SubagentStop", agent_id: id, agent_type: type });

test("record: 시작은 실행 중, 끝은 같은 기록을 done으로 바꾸고 시작 시각과 종류를 지킨다", () => {
  const dir = tmp();
  const a = S.record(env(dir), start("a1"), NOW);
  assert.deepEqual(a, { type: "Explore", desc: "", state: "running", started: NOW, ended: 0 });
  assert.deepEqual(S.readAll(dir, NOW + 1000), { t1: [{ id: "a1", type: "Explore", desc: "", state: "running", started: NOW, ended: 0 }] });
  const b = S.record(env(dir), stop("a1", ""), NOW + 5000);
  assert.deepEqual(b, { type: "Explore", desc: "", state: "done", started: NOW, ended: NOW + 5000 });
  assert.deepEqual(S.readAll(dir, NOW + 6000), { t1: [{ id: "a1", type: "Explore", desc: "", state: "done", started: NOW, ended: NOW + 5000 }] });
});

test("record: 시작 기록이 없는 끝(훅을 깔기 전에 시작한 서브에이전트)은 아무것도 만들지 않는다", () => {
  const dir = tmp();
  assert.equal(S.record(env(dir), stop("ghost"), NOW), null);
  assert.deepEqual(S.readAll(dir, NOW), {});
});

test("record: 서브에이전트 이벤트가 아니거나 터미널·에이전트 id가 없거나 위험하면 아무것도 쓰지 않는다", () => {
  const dir = tmp();
  assert.equal(S.record(env(dir), { hook_event_name: "Stop", agent_id: "a" }, NOW), null);
  assert.equal(S.record(env(dir), null, NOW), null);
  assert.equal(S.record({ HERDR_INBOX_DIR: dir }, start("a"), NOW), null); // 터미널 id 없음
  for (const bad of ["", "../x", "a/b", "..", ".hidden", "a b", "x".repeat(81), undefined, null, {}])assert.equal(S.record(env(dir), start(bad), NOW), null, String(bad));
  for (const bad of ["../x", "a/b", ".."]) assert.equal(S.record(env(dir, bad), start("a"), NOW), null, bad);
  assert.equal(fs.existsSync(path.join(dir, "subagents")), false);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("record: 종류 이름의 제어 문자와 방향 덮어쓰기 문자는 지우고 60자로 자른다", () => {
  const dir = tmp();
  const r = S.record(env(dir), start("a", "Ex\u0007pl‮ore\n" + "x".repeat(100)), NOW);
  assert.ok(!/[\u0000-\u001f‮]/.test(r.type));
  assert.ok(r.type.length <= 60);
  assert.ok(r.type.startsWith("Ex pl ore"));
});

test("record: 파일은 0600, 폴더는 0700으로 만들고 임시 파일을 남기지 않는다", { skip: process.platform === "win32" }, () => {
  const dir = tmp();
  S.record(env(dir), start("a1"), NOW);
  const folder = path.join(dir, "subagents", "t1");
  assert.equal(fs.statSync(path.join(folder, "a1.json")).mode & 0o777, 0o600);
  assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  assert.deepEqual(fs.readdirSync(folder), ["a1.json"]);
});

test("record: 터미널마다 따로 모이고, 같은 터미널의 여러 서브에이전트는 파일이 따로라 서로 덮지 않는다", () => {
  const dir = tmp();
  S.record(env(dir, "t1"), start("a"), NOW);
  S.record(env(dir, "t1"), start("b", "Plan"), NOW + 10);
  S.record(env(dir, "t2"), start("a"), NOW + 20);
  S.record(env(dir, "t1"), stop("a"), NOW + 30);
  const all = S.readAll(dir, NOW + 40);
  assert.deepEqual(Object.keys(all).sort(), ["t1", "t2"]);
  assert.deepEqual(all.t1.map((r) => [r.id, r.state, r.type]), [["b", "running", "Plan"], ["a", "done", "Explore"]]); // 시작이 늦은 것이 먼저
  assert.deepEqual(all.t2.map((r) => [r.id, r.state]), [["a", "running"]]);
});

test("record: 쓸 때마다 끝난 지 오래된 것과 멈추지 않은 채 한 시간 넘은 것을 지운다", () => {
  const dir = tmp();
  S.record(env(dir), start("old"), NOW);
  S.record(env(dir), stop("old"), NOW + 1000);
  S.record(env(dir), start("stuck"), NOW);
  const later = NOW + S.RUNNING_TTL_MS + 5000;
  S.record(env(dir), start("new"), later);
  assert.deepEqual(fs.readdirSync(path.join(dir, "subagents", "t1")), ["new.json"]);
});

test("record: 한 터미널에 최근 MAX_PER_TERMINAL개까지만 남긴다", () => {
  const dir = tmp();
  const n = S.MAX_PER_TERMINAL + 5;
  for (let i = 0; i < n; i++) S.record(env(dir), start(`s${String(i).padStart(2, "0")}`), NOW + i);
  const files = fs.readdirSync(path.join(dir, "subagents", "t1"));
  assert.equal(files.length, S.MAX_PER_TERMINAL);
  assert.ok(files.includes(`s${n - 1}.json`));
  assert.ok(!files.includes("s00.json"));
});

test("readAll: 폴더가 없거나 깨진 파일·엉뚱한 이름이 섞여 있어도 던지지 않고 읽을 수 있는 것만 낸다", () => {
  const dir = tmp();
  assert.deepEqual(S.readAll(path.join(dir, "none"), NOW), {});
  S.record(env(dir), start("ok"), NOW);
  const folder = path.join(dir, "subagents", "t1");
  fs.writeFileSync(path.join(folder, "broken.json"), "{not json");
  fs.writeFileSync(path.join(folder, "arr.json"), "[1,2]");
  fs.writeFileSync(path.join(folder, "note.txt"), "x");
  fs.mkdirSync(path.join(dir, "subagents", "..bad"), { recursive: true });
  fs.mkdirSync(path.join(dir, "subagents", "empty"), { recursive: true });
  const all = S.readAll(dir, NOW + 1);
  assert.deepEqual(Object.keys(all), ["t1"]);
  assert.ok(all.t1.some((r) => r.id === "ok"));
  assert.ok(!all.t1.some((r) => r.id === "note"));
});

test("readAll: 읽기만 하고 오래된 파일을 지우지 않으며 신선하지 않은 기록은 내지 않는다", () => {
  const dir = tmp();
  S.record(env(dir), start("a"), NOW);
  S.record(env(dir), stop("a"), NOW + 1000);
  const later = NOW + 1000 + S.DONE_KEEP_MS + 1;
  assert.deepEqual(S.readAll(dir, later), {});
  assert.deepEqual(fs.readdirSync(path.join(dir, "subagents", "t1")), ["a.json"]);
});

test("po-hook run: 서브에이전트 이벤트는 inbox.cjs·hc 없이 PO가 아닌 터미널에서도 기록하고 아무것도 돌려주지 않는다", () => {
  const dir = tmp();
  const boom = () => { throw new Error("hc must not be called"); };
  const I = new Proxy({}, { get() { throw new Error("inbox.cjs must not be used"); } });
  assert.equal(hook.run(env(dir, "t9"), start("x1", "Plan"), I, boom, NOW), null);
  assert.equal(hook.run(env(dir, "t9"), stop("x1"), I, boom, NOW + 2000), null);
  assert.deepEqual(S.readAll(dir, NOW + 3000), { t9: [{ id: "x1", type: "Plan", desc: "", state: "done", started: NOW, ended: NOW + 2000 }] });
  assert.deepEqual(fs.readdirSync(dir), ["subagents"]); // po/·solo/ 같은 PO 쪽 파일은 만들지 않는다
});

test("po-hook run: 터미널 id가 없으면 서브에이전트 이벤트도 아무것도 하지 않는다", () => {
  const dir = tmp();
  assert.equal(hook.run({ HERDR_INBOX_DIR: dir }, start("a"), null, () => null, NOW), null);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("po-hook 실행 파일: stdin 페이로드로 기록하고 종료 코드 0에 출력은 없다", () => {
  const dir = tmp();
  const file = path.join(__dirname, "..", "mods", "inbox", "po-hook.cjs");
  const run = (payload) => spawnSync(process.execPath, [file], { input: JSON.stringify(payload), env: { ...process.env, ...env(dir, "t5") }, encoding: "utf8" });
  const a = run(start("p1"));
  assert.equal(a.status, 0);
  assert.equal(a.stdout, "");
  assert.equal(a.stderr, "");
  const b = run(stop("p1"));
  assert.equal(b.status, 0);
  assert.equal(b.stdout, "");
  assert.equal(S.readAll(dir).t5[0].state, "done");
  // 깨진 입력도 세션을 막지 않는다
  const c = spawnSync(process.execPath, [file], { input: "{oops", env: { ...process.env, ...env(dir, "t5") }, encoding: "utf8" });
  assert.equal(c.status, 0);
  assert.equal(c.stdout, "");
});

test("inbox.cjs subagents: HERDR_INBOX_DIR의 기록을 터미널별 JSON으로 찍고, 기록이 없으면 {}를 찍는다", () => {
  const dir = tmp();
  const file = path.join(__dirname, "..", "mods", "inbox", "inbox.cjs");
  const cli = () => spawnSync(process.execPath, [file, "subagents"], { env: { ...process.env, HERDR_INBOX_DIR: dir }, encoding: "utf8" });
  const empty = cli();
  assert.equal(empty.status, 0);
  assert.deepEqual(JSON.parse(empty.stdout), {});
  const now = Date.now();
  S.record(env(dir, "t7"), start("c1", "Explore"), now);
  const out = cli();
  assert.equal(out.status, 0);
  const j = JSON.parse(out.stdout);
  assert.deepEqual(Object.keys(j), ["t7"]);
  assert.deepEqual({ ...j.t7[0], started: 0 }, { id: "c1", type: "Explore", desc: "", state: "running", started: 0, ended: 0 });
  assert.equal(j.t7[0].started, now);
});

test("record: 서브에이전트 transcript 옆 meta 파일의 description을 작업 이름으로 남기고 끝에서도 지킨다", () => {
  const dir = tmp();
  const sess = path.join(dir, "proj", "sess1");
  fs.mkdirSync(path.join(sess, "subagents"), { recursive: true });
  fs.writeFileSync(path.join(sess, "subagents", "agent-a1.meta.json"), JSON.stringify({ agentType: "Explore", description: "Implement\n subagent  rows (#160)" }));
  const e = env(path.join(dir, "inbox"));
  const tp = `${sess}.jsonl`;
  const a = S.record(e, { ...start("a1"), transcript_path: tp }, NOW);
  assert.equal(a.desc, "Implement subagent rows (#160)");
  const b = S.record(e, { ...stop("a1"), transcript_path: tp }, NOW + 1000);
  assert.equal(b.desc, "Implement subagent rows (#160)");
});

test("record: meta 파일이 시작 때 없다가 끝 때 생기면 끝에서 채운다, 경로가 이상하면 빈 이름", () => {
  const dir = tmp();
  const sess = path.join(dir, "proj", "sess2");
  const e = env(path.join(dir, "inbox"));
  const tp = `${sess}.jsonl`;
  assert.equal(S.record(e, { ...start("a2"), transcript_path: tp }, NOW).desc, "");
  fs.mkdirSync(path.join(sess, "subagents"), { recursive: true });
  fs.writeFileSync(path.join(sess, "subagents", "agent-a2.meta.json"), JSON.stringify({ description: "Late name" }));
  assert.equal(S.record(e, { ...stop("a2"), transcript_path: tp }, NOW + 1000).desc, "Late name");
  assert.equal(S.record(e, { ...start("a3"), transcript_path: "/etc/passwd" }, NOW).desc, "");
});
