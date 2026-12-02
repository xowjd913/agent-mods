// node --test herdr/test/inbox-seed.test.cjs
// #200: 이미 열려 있던 세션의 모델 배지. claude 프로세스(~/.claude/sessions/<pid>.json) -> 대화 기록 -> session/<터미널>.json 시드. 임시 폴더와 가짜 홈만 쓴다.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const S = require("../mods/inbox/session.cjs");
const I = require("../mods/inbox/inbox.cjs");

const NOW = Date.UTC(2026, 11, 1);
const DAY = 86400000;
const SID = "11111111-2222-3333-4444-555555555555";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "seed200-"));
// a fake home with ~/.claude/sessions/<pid>.json and ~/.claude/projects/<folder>/<sid>.jsonl
function fakeHome({ pid = 4242, sid = SID, transcript = true, folder = "-some-project", session = {} } = {}) {
  const home = tmp();
  fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });
  fs.mkdirSync(path.join(home, ".claude", "projects", "-other"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: sid, cwd: "/x", ...session }));
  const tp = path.join(home, ".claude", "projects", folder, `${sid}.jsonl`);
  if (transcript) { fs.mkdirSync(path.dirname(tp), { recursive: true }); fs.writeFileSync(tp, JSON.stringify({ type: "assistant", message: { model: "claude-opus-5-5", role: "assistant", content: [] } }) + "\n"); }
  return { home, tp };
}
const rec = (dir, id) => JSON.parse(fs.readFileSync(path.join(dir, "session", `${id}.json`), "utf8"));
const has = (dir, id) => fs.existsSync(path.join(dir, "session", `${id}.json`));

test("seedSession: pid -> sessionId -> 대화 기록을 찾아 훅이 쓰는 것과 같은 기록을 쓴다", () => {
  const { home, tp } = fakeHome();
  const dir = tmp();
  assert.equal(S.seedSession("t1", 4242, { home, dir, now: NOW }), true);
  const r = rec(dir, "t1");
  assert.deepEqual([r.path, r.sid, r.at], [tp, SID, new Date(NOW).toISOString()]);
  assert.deepEqual(S.readAll(dir, NOW), { t1: { path: tp, sid: SID } });
});

test("seedSession: 훅이 쓴 최근 기록은 덮어쓰지 않는다(오래된 기록은 시드가 갱신한다)", () => {
  const { home, tp } = fakeHome();
  const dir = tmp();
  const hookPath = path.resolve(os.tmpdir(), "hook.jsonl");
  assert.equal(S.record({ HC_TERMINAL_ID: "t1" }, { hook_event_name: "Stop", transcript_path: hookPath, session_id: "h1" }, NOW - DAY, dir), true);
  assert.equal(S.seedSession("t1", 4242, { home, dir, now: NOW }), false);
  assert.equal(rec(dir, "t1").path, hookPath);
  assert.equal(S.seedSession("t1", 4242, { home, dir, now: NOW + 7 * DAY }), true);
  assert.equal(rec(dir, "t1").path, tp);
});

test("seedSession: 잘못된 pid·sessionId·주소, 없는 대화 기록·세션 파일은 아무것도 쓰지 않고 던지지도 않는다", () => {
  const dir = tmp();
  const ok = fakeHome();
  for (const pid of [0, 1, -5, 4242.5, NaN, "4242", null, undefined, {}]) assert.equal(S.seedSession("t1", pid, { home: ok.home, dir, now: NOW }), false, String(pid));
  for (const sid of ["../../etc/passwd", "a/b", "a\\b", ".hidden", "", "x".repeat(81), 5, null]) {
    const { home } = fakeHome({ sid: typeof sid === "string" ? sid : "x", session: { sessionId: sid } });
    assert.equal(S.seedSession("t1", 4242, { home, dir, now: NOW }), false, String(sid));
  }
  assert.equal(S.seedSession("t1", 4242, { home: fakeHome({ transcript: false }).home, dir, now: NOW }), false);
  assert.equal(S.seedSession("t1", 9999, { home: ok.home, dir, now: NOW }), false); // no sessions/9999.json
  assert.equal(S.seedSession("t1", 4242, { home: ok.home, dir, now: NOW, }), true);
  for (const addr of ["", "../x", "a/b", null, undefined]) assert.equal(S.seedSession(addr, 4242, { home: ok.home, dir, now: NOW }), false, String(addr));
  assert.equal(S.seedSession("t1", 4242, { home: "relative/home", dir, now: NOW }), false);
  assert.equal(S.seedSession("t1", 4242, { home: path.join(os.tmpdir(), "no-such-home-200"), dir, now: NOW }), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, "session")), ["t1.json"]); // only the one valid seed
});

test("seedSession: 세션 파일의 pid가 다르면(남의 파일) 쓰지 않는다", () => {
  const { home } = fakeHome({ session: { pid: 777 } });
  const dir = tmp();
  assert.equal(S.seedSession("t1", 4242, { home, dir, now: NOW }), false);
  assert.equal(has(dir, "t1"), false);
});

test("seedSession: 대화 기록이 없는 프로젝트 폴더가 섞여 있어도 찾는다", () => {
  const { home, tp } = fakeHome({ folder: "-zzz-last" });
  fs.mkdirSync(path.join(home, ".claude", "projects", "-aaa-empty"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "projects", "stray-file"), "x");
  assert.equal(S.transcriptOf(4242, home)?.path, tp);
});

// ---- seedSessions: hc ls / hc get 로 살아 있는 claude 터미널을 찾아 시드한다
const live = (address, extra = {}) => ({ address, agent: "claude-code", cwd: "/x", state: "live", ...extra });
const getOf = (pid, name = "claude") => ({ code: 0, stdout: JSON.stringify({ foreground: { pid, name } }) });
const fakeHc = (terms, gets, log = []) => (args) => {
  log.push(args.join(" "));
  if (args[0] === "ls") return { code: 0, stdout: JSON.stringify({ terminals: terms }) };
  if (args[0] === "get") return gets[args[1]] ?? { code: 1, stdout: "" };
  return { code: 1, stdout: "" };
};

test("seedSessions: 기록이 없는 살아 있는 claude 터미널만 hc get으로 묻고 시드한다", () => {
  const a = fakeHome({ pid: 4242 }), dir = tmp();
  fs.writeFileSync(path.join(a.home, ".claude", "sessions", "5000.json"), JSON.stringify({ pid: 5000, sessionId: SID }));
  S.record({ HC_TERMINAL_ID: "known" }, { hook_event_name: "Stop", transcript_path: path.resolve(os.tmpdir(), "k.jsonl"), session_id: "k" }, NOW, dir);
  const log = [];
  const terms = [live("t1"), live("known"), live("sh", { agent: "shell" }), live("dead", { state: "exited" }), live("t2"), live("../bad")];
  const gets = { t1: getOf(4242), t2: getOf(88, "zsh") /* a shell in front: no claude pid */ };
  const r = I.seedSessions(dir, fakeHc(terms, gets, log), { home: a.home, now: NOW });
  assert.deepEqual(r, { seeded: 1, checked: 2 });
  assert.deepEqual(log, ["ls --json", "get t1 --json", "get t2 --json"]);
  assert.equal(rec(dir, "t1").path, a.tp);
  assert.equal(has(dir, "t2"), false);
  assert.equal(rec(dir, "known").sid, "k"); // untouched
  // a second run finds nothing new to write (t1 now has a record)
  assert.deepEqual(I.seedSessions(dir, fakeHc(terms, gets), { home: a.home, now: NOW }), { seeded: 0, checked: 1 });
});

test("seedSessions: hc가 실패하거나 엉뚱한 출력이면 아무 일도 하지 않고 던지지 않는다", () => {
  const dir = tmp();
  const zero = { seeded: 0, checked: 0 };
  assert.deepEqual(I.seedSessions(dir, () => ({ code: 1, stdout: "" })), zero);
  assert.deepEqual(I.seedSessions(dir, () => { throw new Error("no hc"); }), zero);
  assert.deepEqual(I.seedSessions(dir, () => ({ code: 0, stdout: "not json" })), zero);
  assert.deepEqual(I.seedSessions(dir, () => ({ code: 0, stdout: "{}" })), zero);
  assert.deepEqual(I.seedSessions(dir, () => ({ code: 0, stdout: JSON.stringify({ terminals: "x" }) })), zero);
  assert.equal(fs.existsSync(path.join(dir, "session")), false);
});

test("seedSessions: 한 번에 SEED_MAX(20)개까지만 묻는다", () => {
  const dir = tmp(), log = [];
  const terms = Array.from({ length: 30 }, (_, i) => live(`t${i}`));
  const r = I.seedSessions(dir, fakeHc(terms, {}, log), { home: tmp(), now: NOW });
  assert.equal(I.SEED_MAX, 20);
  assert.deepEqual(r, { seeded: 0, checked: 20 });
  assert.equal(log.filter((x) => x.startsWith("get ")).length, 20);
});

test("seed-sessions CLI: hc가 없어도 {seeded:0, checked:0} JSON을 내고 홈의 실제 폴더를 쓰지 않는다", () => {
  const dir = tmp();
  const { spawnSync } = require("child_process");
  const r = spawnSync(process.execPath, [path.join(__dirname, "../mods/inbox/inbox.cjs"), "seed-sessions"], { encoding: "utf8", env: { ...process.env, HERDR_INBOX_DIR: dir, PATH: path.dirname(process.execPath) }, timeout: 20000 });
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), { seeded: 0, checked: 0 });
  assert.equal(fs.existsSync(path.join(dir, "session")), false);
});

// ---- 화면 연결(main.js는 샌드박스 ESM이라 글자로 고정한다)
const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
test("main.js: 모델이 없는 리더·PO 터미널이 있을 때만 60초에 한 번 seed-sessions를 부르고, render에서는 부르지 않는다", () => {
  assert.match(MAIN, /const SEED_EVERY_MS = 60000;/);
  assert.match(MAIN, /this\.loadRoomFolders\?\.\(cx, terms\); this\.loadSeeds\?\.\(cx, terms\);/);
  const body = MAIN.slice(MAIN.indexOf("  loadSeeds(cx, terms) {"), MAIN.indexOf("  // #192: {off id: target id}"));
  assert.match(body, /now - this\.seedAt < SEED_EVERY_MS/);
  assert.match(body, /\(isAgentTerm\(t\) \|\| isHubTerm\(t\)\) && !models\[t\.address\]/);
  assert.match(body, /exec\("node", \[HELPER\(\), "seed-sessions"\]/);
  assert.match(body, /Number\(j\.seeded\) > 0\) this\.load\(cx\)/);
  assert.equal((MAIN.match(/"seed-sessions"/g) ?? []).length, 1);
  const render = MAIN.slice(MAIN.indexOf("  render("), MAIN.indexOf("  render(") + 60000);
  assert.doesNotMatch(render.slice(0, render.indexOf("\n  }\n")), /loadSeeds|seed-sessions/);
});
