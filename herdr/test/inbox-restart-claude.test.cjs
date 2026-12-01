// #188: "Claude 재시작" (end Claude in the PO terminal, start it again in the SAME terminal with the same conversation). Fakes only: that a real
// `claude --resume` in a real keep-mode shell terminal comes back with the same conversation and remote control is NOT verified here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const CJS = path.join(__dirname, "../mods/inbox/inbox.cjs");
const cut = (a, b) => { const i = MAIN.indexOf(a), j = MAIN.indexOf(b, i + 1); assert.ok(i >= 0 && j > i, a); return MAIN.slice(i, j); };
const SID = "0b8f6c1e-3a4d-4c55-9a7e-1d2c3b4a5f60";
const get = (o = {}) => ({
  code: 0,
  stdout: JSON.stringify({
    state: "live", exit_code: null, keep: true, argv: ["/bin/zsh", "-l"], turn: 7, status: { state: "idle" },
    foreground: { argv: ["claude"], cwd: "/work/app", name: "claude", pid: 4242 },
    ...o,
  }),
});

test("restartClaudeTerm: 셸 이름·keep·claude pid·상태를 읽고, 읽을 수 없으면 null", () => {
  const t = I.restartClaudeTerm(get());
  assert.deepEqual(t, { live: true, status: "idle", shell: true, keep: true, pid: 4242, turn: 7 });
  assert.equal(I.restartClaudeTerm(get({ argv: ["-zsh"] })).shell, true, "login shell dash");
  assert.equal(I.restartClaudeTerm(get({ argv: ["/usr/bin/fish"] })).shell, true);
  assert.equal(I.restartClaudeTerm(get({ argv: ["claude", "--x"] })).shell, false, "claude itself is the terminal program: not a shell");
  assert.equal(I.restartClaudeTerm(get({ argv: ["node", "x.js"] })).shell, false);
  assert.equal(I.restartClaudeTerm(get({ argv: [] })).shell, false);
  assert.equal(I.restartClaudeTerm(get({ keep: false })).keep, false);
  assert.equal(I.restartClaudeTerm(get({ keep: "true" })).keep, false, "only the boolean true");
  assert.equal(I.restartClaudeTerm(get({ foreground: { argv: ["vim"], name: "vim", pid: 9 } })).pid, null, "another program in front");
  assert.equal(I.restartClaudeTerm(get({ state: "exited" })).live, false);
  assert.equal(I.restartClaudeTerm(get({ exit_code: 0 })).live, false);
  assert.equal(I.restartClaudeTerm(get({ status: { state: " Working " } })).status, "working");
  assert.equal(I.restartClaudeTerm(null), null);
  assert.equal(I.restartClaudeTerm({ code: 1, stdout: "" }), null);
  assert.equal(I.restartClaudeTerm({ code: 0, stdout: "not json" }), null);
});

test("restartClaudeBlock: 없음·진행 중·질문 중·읽지 못함·꺼짐·셸 아님·keep 아님·claude 아님은 막고, 일하는 중은 허용", () => {
  const ok = I.restartClaudeTerm(get());
  assert.equal(I.restartClaudeBlock({ po: "t1" }), "", "no term read yet (the button): only po / running / blocked count");
  assert.match(I.restartClaudeBlock({ po: "" }), /찾지 못했습니다/);
  assert.match(I.restartClaudeBlock({ po: "t1", running: true }), /재시작하는 중/);
  assert.match(I.restartClaudeBlock({ po: "t1", status: "blocked" }), /질문 중/);
  assert.match(I.restartClaudeBlock({ po: "t1", term: { ...ok, status: "blocked" } }), /질문 중/, "blocked from the term too");
  assert.equal(I.restartClaudeBlock({ po: "t1", status: "working" }), "", "working is allowed (Esc stops it first)");
  assert.equal(I.restartClaudeBlock({ po: "t1", term: { ...ok, status: "working" } }), "");
  assert.match(I.restartClaudeBlock({ po: "t1", term: null }), /읽지 못했습니다/);
  assert.match(I.restartClaudeBlock({ po: "t1", term: { ...ok, live: false } }), /실행 중이 아닙니다/);
  assert.match(I.restartClaudeBlock({ po: "t1", term: { ...ok, shell: false } }), /터미널이 닫힙니다/);
  assert.match(I.restartClaudeBlock({ po: "t1", term: { ...ok, keep: false } }), /터미널이 닫힙니다/);
  assert.match(I.restartClaudeBlock({ po: "t1", term: { ...ok, pid: null } }), /Claude가 이 터미널에서 실행 중이 아닙니다/);
  assert.equal(I.restartClaudeBlock({ po: "t1", term: ok }), "");
});

test("restartClaudeConfirm: 하는 일·유지되는 것·바쁨·원격·대기 건수를 말한다", () => {
  const idle = I.restartClaudeConfirm({ status: "idle", decisions: 0, verifies: 0, remote: false });
  assert.match(idle, /\/exit/);
  assert.match(idle, /claude --resume/);
  assert.match(idle, /role=po/);
  assert.match(idle, /입력칸에 쓰던 글은 사라집니다/);
  assert.match(idle, /대기는 없습니다/);
  assert.doesNotMatch(idle, /일하는 중/);
  assert.doesNotMatch(idle, /원격 연결/);
  const busy = I.restartClaudeConfirm({ status: " Working ", decisions: 2, verifies: 3, remote: true });
  assert.match(busy, /일하는 중/);
  assert.match(busy, /Esc/);
  assert.match(busy, /원격 연결/);
  assert.match(busy, /결정 대기 2건 · 확인 대기 3건/);
  assert.match(I.restartClaudeConfirm({ decisions: -4, verifies: "x" }), /대기는 없습니다/, "bad counts count as none");
});

test("restartClaudeLine: cd + claude --resume, --remote-control은 마지막, 따옴표·공백 경로는 안전하게 감싼다", () => {
  assert.equal(I.restartClaudeLine({ sid: SID, cwd: "/work/app" }), `cd '/work/app' && claude --resume ${SID}`);
  assert.equal(I.restartClaudeLine({ sid: SID, cwd: "/work/app", remote: true }), `cd '/work/app' && claude --resume ${SID} --remote-control`);
  assert.equal(I.restartClaudeLine({ sid: SID, cwd: "/work/my app" }), `cd '/work/my app' && claude --resume ${SID}`, "space");
  assert.equal(I.restartClaudeLine({ sid: SID, cwd: "/work/it's" }), `cd '/work/it'\\''s' && claude --resume ${SID}`, "single quote");
  assert.equal(I.restartClaudeLine({ sid: SID, cwd: "/w/$(rm -rf x);`y`" }), `cd '/w/$(rm -rf x);\`y\`' && claude --resume ${SID}`, "metacharacters stay inside the quotes");
  assert.equal(I.restartClaudeLine({ sid: SID, cwd: "C:\\work\\app" }), `cd 'C:\\work\\app' && claude --resume ${SID}`, "drive path");
  assert.equal(I.restartClaudeLine({ sid: "not-a-uuid", cwd: "/work/app" }), "", "bad uuid");
  assert.equal(I.restartClaudeLine({ sid: `${SID};x`, cwd: "/work/app" }), "", "uuid with a tail");
  assert.equal(I.restartClaudeLine({ sid: SID.toUpperCase(), cwd: "/work/app" }), `cd '/work/app' && claude --resume ${SID.toUpperCase()}`);
  assert.equal(I.restartClaudeLine({ sid: SID, cwd: "work/app" }), "", "relative cwd");
  assert.equal(I.restartClaudeLine({ sid: SID, cwd: "" }), "");
  assert.equal(I.restartClaudeLine({ sid: SID, cwd: "/work/a\nb" }), "", "newline would end the line early");
  assert.equal(I.restartClaudeLine({ sid: SID, cwd: "/work/a\x1bb" }), "", "control character");
  assert.equal(I.restartClaudeLine({ sid: SID, cwd: `/${"a".repeat(1001)}` }), "", "too long");
  assert.equal(I.restartClaudeLine(), "");
});

test("restartClaudeSteps: 두 단계(원격이면 셋), 실패는 지금 단계에 표시", () => {
  assert.deepEqual(I.restartClaudeSteps(0, false, false), [{ label: "Claude 종료", state: "active" }, { label: "다시 실행", state: "todo" }]);
  assert.deepEqual(I.restartClaudeSteps(1, false, false).map((s) => s.state), ["done", "active"]);
  assert.deepEqual(I.restartClaudeSteps(2, false, false).map((s) => s.state), ["done", "done"]);
  assert.deepEqual(I.restartClaudeSteps(1, true, false).map((s) => s.state), ["done", "fail"]);
  assert.deepEqual(I.restartClaudeSteps(0, true, false).map((s) => s.state), ["fail", "todo"]);
  const r = I.restartClaudeSteps(2, false, true);
  assert.deepEqual(r.map((s) => s.label), ["Claude 종료", "다시 실행", "원격 연결 확인"]);
  assert.deepEqual(r.map((s) => s.state), ["done", "done", "active"]);
  assert.deepEqual(I.restartClaudeSteps(9, false, true).map((s) => s.state), ["done", "done", "done"], "clamped");
});

test("shellSendResult: 종료 코드 0 + error 없음이면 성공(started:false여도), 아니면 이유", () => {
  assert.equal(I.shellSendResult({ code: 0, stdout: JSON.stringify({ started: false }) }).ok, true);
  assert.equal(I.shellSendResult({ code: 0, stdout: JSON.stringify({ started: null, turn: null }) }).ok, true);
  const e = I.shellSendResult({ code: 0, stdout: JSON.stringify({ error: { message: "status_mismatch" } }) });
  assert.equal(e.ok, false);
  assert.match(e.why, /status_mismatch/);
  const f = I.shellSendResult({ code: 2, stdout: "", stderr: "boom" });
  assert.equal(f.ok, false);
  assert.match(f.why, /종료 코드 2/);
  assert.match(f.detail, /boom/);
  assert.equal(I.shellSendResult({ code: 0, stdout: "not json" }).ok, false, "no proof of an answer");
  assert.equal(I.shellSendResult(null).ok, false);
});

test("claude-session: 임시 CLAUDE_CONFIG_DIR의 sessions/<pid>.json을 읽는다(정상·파일 없음·pid 불일치·나쁜 ID·나쁜 폴더)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs188-"));
  try {
    fs.mkdirSync(path.join(dir, "sessions"));
    const put = (pid, o) => fs.writeFileSync(path.join(dir, "sessions", `${pid}.json`), typeof o === "string" ? o : JSON.stringify(o));
    put(4242, { pid: 4242, sessionId: SID, cwd: "/work/app", extra: 1 });
    put(4243, { pid: 1, sessionId: SID, cwd: "/work/app" });
    put(4244, { pid: 4244, sessionId: "nope", cwd: "/work/app" });
    put(4245, { pid: 4245, sessionId: SID, cwd: "rel/path" });
    put(4246, "{ broken");
    assert.deepEqual(I.claudeSession(4242, [dir]), { ok: true, sid: SID, cwd: "/work/app", why: "" });
    assert.deepEqual(I.claudeSession("4242", [dir]), { ok: true, sid: SID, cwd: "/work/app", why: "" });
    assert.equal(I.claudeSession(9999, [dir]).ok, false, "missing file");
    assert.match(I.claudeSession(9999, [dir]).why, /읽지 못했습니다/);
    assert.match(I.claudeSession(4243, [dir]).why, /이 Claude 프로세스의 것이 아닙니다/, "pid mismatch");
    assert.equal(I.claudeSession(4244, [dir]).ok, false);
    assert.match(I.claudeSession(4244, [dir]).why, /대화 ID/);
    assert.match(I.claudeSession(4245, [dir]).why, /폴더/);
    assert.equal(I.claudeSession(4246, [dir]).ok, false, "unreadable file");
    assert.equal(I.claudeSession(0, [dir]).ok, false);
    assert.equal(I.claudeSession("abc", [dir]).ok, false);
    // The CLI reads CLAUDE_CONFIG_DIR.
    const run = (pid) => JSON.parse(cp.execFileSync("node", [CJS, "claude-session", String(pid)], { env: { ...process.env, CLAUDE_CONFIG_DIR: dir }, encoding: "utf8" }));
    assert.deepEqual(run(4242), { ok: true, sid: SID, cwd: "/work/app", why: "" });
    assert.equal(run(9999).ok, false);
    assert.equal(run("x").ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("main.js: 두 번째 버튼은 PO 새로 시작 옆(혼자 방 제외), 확인 상자·단계·결과를 그리고 cr 상태로 돈다", () => {
  const row = cut("  restartRow(", "  // ---- #188");
  assert.match(row, /"cr-open", "Claude 재시작"/);
  assert.match(row, /"rs-open", "PO 새로 시작"/);
  assert.match(row, /claudeRow\(/);
  assert.match(MAIN, /this\.cr = new Map\(\)/);
  const crow = cut("  claudeRow(", "  soloClear");
  assert.match(crow, /restartClaudeConfirm\(/);
  assert.match(crow, /restartClaudeSteps\(/);
  assert.match(crow, /Claude를 다시 시작했습니다\(같은 대화 이어서\)/);
  assert.match(crow, /"cr-go"/);
  assert.match(crow, /"cr-cancel"/);
  assert.match(crow, /"✓"/);
  assert.match(crow, /"✕"/);
  assert.match(crow, /"…"/);
});

test("main.js: 흐름은 cx.spawn 하나, gen 검사·sleepOn·say·diag를 쓰고 클릭의 c를 await 뒤에 쓰지 않는다", () => {
  const run = cut("  claudeRun(", "  async claudeFlow(");
  assert.match(run, /c\.spawn\(async \(cx\) =>/);
  assert.match(run, /\+\+this\.rgen/);
  const flow = cut("  async claudeFlow(", "  // The strip above the chat box during a Claude restart");
  assert.ok(!/\bc\./.test(flow.replace(/\bcx\./g, "")), "flow only uses cx");
  assert.match(flow, /sleepOn\(cx/);
  assert.match(flow, /this\.claudeAlive\(room, g\)|alive\(\)/);
  assert.match(flow, /this\.diag\(/);
  assert.match(flow, /this\.say\(/);
  // Order: session read -> Esc (working only) -> /exit -> remote-clear -> resume send -> new pid -> remote check.
  const at = (re) => { const m = re.exec(flow); assert.ok(m, String(re)); return m.index; };
  const order = [/claudeSession\(oldPid\)/, /"keys", po, "esc"/, /sendLine\(po, "\/exit"/, /remoteHelper\("remote-clear"/, /shellSendResult\(r\)/, /x\.pid !== oldPid/, /remoteScreen\(txt\)/].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // One Esc only, never a kill, never Enter.
  assert.equal((flow.match(/"esc"/g) ?? []).length, 1);
  assert.ok(!/"kill"|"enter"|\bkill\b/.test(flow));
  // The session is read before /exit, and the line is checked before anything is sent.
  assert.ok(at(/restartClaudeLine\(/) < at(/"keys", po, "esc"/));
  assert.match(flow, /restartClaudeBlock\(\{ po, term \}\)/);
  // The manual line is in the failure message.
  assert.match(flow, /터미널에서 직접 실행하세요: \$\{line\}/);
});

test("main.js: 다른 재시작·원격·혼자 모드 호출은 cr 실행 중이면 진행 중으로 본다", () => {
  const nRun = (MAIN.match(/this\.cr\?\.get\(room\)\?\.phase === "run"/g) ?? []).length;
  assert.ok(nRun >= 5, `cr run guards: ${nRun}`);
  assert.match(cut("  restartRun(", "  // Steps 1-4."), /this\.cr\?\.get\(room\)\?\.phase === "run"/);
  assert.match(cut("  remoteOn(", "\n  // The button and"), /this\.cr\?\.get\(room\)\?\.phase === "run"/);
  assert.match(cut("  remoteButton(", "\n  }\n"), /this\.cr\?\.get\(room\)\?\.phase === "run"/);
  assert.match(cut("  soloClear(", "\n  }\n"), /this\.cr\?\.get\(room\)\?\.phase === "run"/);
  assert.match(cut("  restartBusy(", "\n  claudeAlive("), /this\.cr\.get\(room\)\?\.phase === "run"/);
  assert.match(MAIN, /bad: patch\.kind === "fail" \|\| patch\.kind === "unknown" \|\| patch\.kind === "restore"/);
});

test("chat 블록: main.js와 inbox.cjs가 같고 새 함수가 둘 다 있다", () => {
  const cjs = fs.readFileSync(CJS, "utf8");
  const blk = (t) => t.slice(t.indexOf("// chat:begin"), t.indexOf("// chat:end"));
  assert.equal(blk(MAIN), blk(cjs));
  for (const n of ["restartClaudeTerm", "restartClaudeBlock", "restartClaudeConfirm", "restartClaudeLine", "restartClaudeSteps", "shellSendResult"]) {
    assert.ok(blk(MAIN).includes(`function ${n}(`), n);
    assert.equal(typeof I[n], "function", n);
  }
});
