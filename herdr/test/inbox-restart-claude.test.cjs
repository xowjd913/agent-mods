// #188: "Claude 새로 시작" (end Claude in the PO terminal, start a FRESH conversation in the SAME terminal, then /PO). Fakes only: that a real
// `claude` in a real keep-mode shell terminal starts fresh, takes `--remote-control PO` and receives /PO is NOT verified here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const CJS = path.join(__dirname, "../mods/inbox/inbox.cjs");
const cut = (a, b) => { const i = MAIN.indexOf(a), j = MAIN.indexOf(b, i + 1); assert.ok(i >= 0 && j > i, a); return MAIN.slice(i, j); };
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
  assert.deepEqual(t, { live: true, status: "idle", shell: true, keep: true, pid: 4242, kind: "claude", cwd: "/work/app", turn: 7 });
  assert.equal(I.restartClaudeTerm(get({ argv: ["-zsh"] })).shell, true, "login shell dash");
  assert.equal(I.restartClaudeTerm(get({ argv: ["/usr/bin/fish"] })).shell, true);
  assert.equal(I.restartClaudeTerm(get({ argv: ["claude", "--x"] })).shell, false, "claude itself is the terminal program: not a shell");
  assert.equal(I.restartClaudeTerm(get({ argv: ["node", "x.js"] })).shell, false);
  assert.equal(I.restartClaudeTerm(get({ argv: [] })).shell, false);
  assert.equal(I.restartClaudeTerm(get({ keep: false })).keep, false);
  assert.equal(I.restartClaudeTerm(get({ keep: "true" })).keep, false, "only the boolean true");
  assert.equal(I.restartClaudeTerm(get({ foreground: { argv: ["vim"], name: "vim", pid: 9 } })).pid, null, "another program in front");
  assert.equal(I.restartClaudeTerm(get({ foreground: { argv: ["vim", "claude"], name: "vim", pid: 9 } })).pid, null, "an agent name as an argument is not the agent");
  for (const [f, kind] of [[{ argv: ["codex", "-m", "x"], name: "codex", pid: 9 }, "codex"], [{ argv: ["node", "/opt/bin/agy"], name: "node", pid: 9 }, "antigravity"], [{ argv: ["/u/.local/bin/claude"], name: "claude", pid: 9 }, "claude"]]) {
    const x = I.restartClaudeTerm(get({ foreground: { ...f, cwd: "/w" } }));
    assert.equal(x.pid, 9, kind);
    assert.equal(x.kind, kind);
  }
  assert.equal(I.restartClaudeTerm(get({ foreground: { argv: ["zsh"], name: "zsh", pid: 9 } })).kind, null);
  assert.equal(I.restartClaudeTerm(get({ foreground: { argv: ["claude"], cwd: "rel/dir", name: "claude", pid: 9 } })).cwd, "", "relative folder is not usable");
  assert.equal(I.restartClaudeTerm(get({ foreground: { argv: ["claude"], cwd: "/a\nb", name: "claude", pid: 9 } })).cwd, "", "newline in the folder");
  assert.equal(I.restartClaudeTerm(get({ foreground: { argv: ["claude"], name: "claude", pid: 9 } })).cwd, "", "no folder given");
  assert.equal(I.restartClaudeTerm(get({ state: "exited" })).live, false);
  assert.equal(I.restartClaudeTerm(get({ exit_code: 0 })).live, false);
  assert.equal(I.restartClaudeTerm(get({ status: { state: " Working " } })).status, "working");
  assert.equal(I.restartClaudeTerm(null), null);
  assert.equal(I.restartClaudeTerm({ code: 1, stdout: "" }), null);
  assert.equal(I.restartClaudeTerm({ code: 0, stdout: "not json" }), null);
});

test("restartClaudeBlock: 없음·진행 중·질문 중·읽지 못함·꺼짐·셸 아님·keep 아님·claude 아님·폴더 모름은 막고, 일하는 중은 허용", () => {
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
  assert.match(I.restartClaudeBlock({ po: "t1", term: { ...ok, cwd: "" } }), /폴더를 알 수 없어/);
  assert.equal(I.restartClaudeBlock({ po: "t1", term: ok }), "");
});

test("restartClaudeConfirm: 새 대화로 시작·유지되는 것·바쁨·원격·대기 건수를 말한다", () => {
  const idle = I.restartClaudeConfirm({ status: "idle", decisions: 0, verifies: 0, remote: false });
  assert.match(idle, /\/exit/);
  assert.match(idle, /시작 줄/);
  assert.match(idle, /대화는 이어지지 않고 새 대화로 시작/);
  assert.doesNotMatch(idle, /--resume|같은 대화를 이어/);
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

test("restartClaudeLine #206: 계정 폴더가 있으면 CLAUDE_CONFIG_DIR를 따옴표로 감싸 claude 앞에 붙이고, 없거나 쓸 수 없으면 그냥 claude", () => {
  const d = "/Users/me/.claude-accounts/work";
  assert.equal(I.restartClaudeLine({ cwd: "/work/app", dir: d }), "cd '/work/app' && CLAUDE_CONFIG_DIR='/Users/me/.claude-accounts/work' claude --model claude-sonnet-5-5 --effort medium");
  assert.equal(I.restartClaudeLine({ cwd: "/work/app", remote: true, dir: d }), "cd '/work/app' && CLAUDE_CONFIG_DIR='/Users/me/.claude-accounts/work' claude --model claude-sonnet-5-5 --effort medium --remote-control '코디네이터 · app'");
  assert.equal(I.restartClaudeLine({ cwd: "/work/app", dir: "/Users/it's me/.claude-accounts/a" }), "cd '/work/app' && CLAUDE_CONFIG_DIR='/Users/it'\\''s me/.claude-accounts/a' claude --model claude-sonnet-5-5 --effort medium", "quote escaped like cwd");
  for (const bad of [null, "", "rel/dir", "/a\nb", 5]) assert.equal(I.restartClaudeLine({ cwd: "/work/app", dir: bad }), "cd '/work/app' && claude --model claude-sonnet-5-5 --effort medium", String(bad));
  assert.equal(I.restartClaudeLine({ cwd: "", dir: d }), "", "no folder: no line, even with an account");
});

test("claudeAcctDir #206: <home>/.claude-accounts/<id>만 받고, 그 밖·깨진 답·실패는 null(기본 계정)", () => {
  const H = "/Users/me", ok = (o) => JSON.stringify({ ok: true, matched: false, source: "selected", rule: null, id: "x", label: "x", ...o });
  assert.equal(I.claudeAcctDir(ok({ dir: "/Users/me/.claude-accounts/work" }), H), "/Users/me/.claude-accounts/work");
  assert.equal(I.claudeAcctDir(ok({ dir: "/Users/me/.claude-accounts/a-1" }), "/Users/me/"), "/Users/me/.claude-accounts/a-1", "home with a trailing slash");
  assert.equal(I.claudeAcctDir(ok({ dir: "C:\\Users\\me\\.claude-accounts\\work" }), "C:\\Users\\me"), "C:\\Users\\me\\.claude-accounts\\work", "Windows separators");
  assert.equal(I.claudeAcctDir(ok({ dir: "/Users/me/.claude-accounts/" + "a".repeat(19) }), H), "/Users/me/.claude-accounts/" + "a".repeat(19));
  for (const dir of [null, "", "/Users/me/.claude-accounts/" + "a".repeat(20), "/Users/me/.claude-accounts/-x", "/Users/me/.claude-accounts/Work", "/Users/me/.claude-accounts/a/b",
    "/Users/me/.claude-accounts/../x", "/Users/other/.claude-accounts/work", "/Users/me/.claude", "/Users/me/.claude-accounts/a\nb", "/tmp/x", 7]) {
    assert.equal(I.claudeAcctDir(ok({ dir }), H), null, String(dir));
  }
  assert.equal(I.claudeAcctDir(ok({ ok: false, dir: "/Users/me/.claude-accounts/work" }), H), null, "ok false");
  assert.equal(I.claudeAcctDir("not json", H), null);
  assert.equal(I.claudeAcctDir("", H), null);
  assert.equal(I.claudeAcctDir(undefined, H), null);
  assert.equal(I.claudeAcctDir(ok({ dir: "/Users/me/.claude-accounts/work" }), ""), null, "no home");
  assert.equal(I.CLAUDE_ACCT_ID.source, "^[a-z0-9][a-z0-9-]{0,18}$", "the same id rule as claude-account.cjs / herdr-team.sh");
});

test("Claude 새로 시작 #206: 줄을 만들기 바로 전에 PO 폴더의 계정을 resolve로 정하고, 실패하면 기본 계정", () => {
  const fn = cut("  async acctDirFor(cwd) {", "\n  async claudeTerm(");
  assert.match(fn, /exec\("node", \[ACCT\(\), "resolve", "--cwd", cwd\], \{ timeout: 8000 \}\)/);
  assert.match(fn, /claudeAcctDir\(r\.stdout, home\(\)\)/);
  assert.match(fn, /catch \{ return null; \}/);
  assert.match(MAIN, /const dir = kind === "claude" \? await this\.acctDirFor\(term\.cwd\) : await this\.kindDirFor\(kind, term\.cwd\);[^\n]*\n\s*if \(!alive\(\)\) return;\n[^\n]*\n\s*const line = restartClaudeLine\(\{ cwd: term\.cwd, remote: useRemote, dir, launch \}\);/);
  const ACC = fs.readFileSync(path.join(__dirname, "../claude-account/claude-account.cjs"), "utf8");
  assert.match(ACC, new RegExp(`const ID_RE = /${I.CLAUDE_ACCT_ID.source.replace(/[\\[\]{}()^$.*+?|-]/g, "\\$&")}/;`), "ID rule matches claude-account.cjs");
});

test("restartClaudeLine #294: the mediator model and effort flags come before --remote-control, and match newspace.js", async () => {
  assert.equal(I.MEDIATOR_MODEL, "claude-sonnet-5-5");
  assert.equal(I.MEDIATOR_EFFORT, "medium");
  const { MEDIATOR_CLAUDE } = await import("../mods/inbox/newspace.js");
  assert.deepEqual(MEDIATOR_CLAUDE, { model: I.MEDIATOR_MODEL, effort: I.MEDIATOR_EFFORT });
  assert.match(MAIN, /const MEDIATOR_MODEL = "claude-sonnet-5-5", MEDIATOR_EFFORT = "medium";/);
  assert.equal(I.restartClaudeLine({ cwd: "/w", remote: true }), "cd '/w' && claude --model claude-sonnet-5-5 --effort medium --remote-control '코디네이터 · w'");
});

test("restartClaudeLine: cd + claude(새 대화), --remote-control은 마지막, 따옴표·공백 경로는 안전하게 감싼다", () => {
  assert.equal(I.restartClaudeLine({ cwd: "/work/app" }), "cd '/work/app' && claude --model claude-sonnet-5-5 --effort medium");
  assert.equal(I.restartClaudeLine({ cwd: "/work/app", remote: true }), "cd '/work/app' && claude --model claude-sonnet-5-5 --effort medium --remote-control '코디네이터 · app'");
  assert.equal(I.restartClaudeLine({ cwd: "/work/my app" }), "cd '/work/my app' && claude --model claude-sonnet-5-5 --effort medium", "space");
  assert.equal(I.restartClaudeLine({ cwd: "/work/it's" }), "cd '/work/it'\\''s' && claude --model claude-sonnet-5-5 --effort medium", "single quote");
  assert.equal(I.restartClaudeLine({ cwd: "/w/$(rm -rf x);`y`" }), "cd '/w/$(rm -rf x);`y`' && claude --model claude-sonnet-5-5 --effort medium", "metacharacters stay inside the quotes");
  assert.equal(I.restartClaudeLine({ cwd: "C:\\work\\app" }), "cd 'C:\\work\\app' && claude --model claude-sonnet-5-5 --effort medium", "drive path");
  assert.equal(I.restartClaudeLine({ cwd: "work/app" }), "", "relative cwd");
  assert.equal(I.restartClaudeLine({ cwd: "" }), "");
  assert.equal(I.restartClaudeLine({ cwd: "/work/a\nb" }), "", "newline would end the line early");
  assert.equal(I.restartClaudeLine({ cwd: "/work/a\x1bb" }), "", "control character");
  assert.equal(I.restartClaudeLine({ cwd: `/${"a".repeat(1001)}` }), "", "too long");
  assert.equal(I.restartClaudeLine(), "");
  assert.ok(!/--resume|--continue/.test(I.restartClaudeLine({ cwd: "/work/app", remote: true })));
});

test("restartClaudeSteps: 셋(원격이면 넷), 실패는 지금 단계에 표시, 원격 미확인은 원격 단계만 실패 표시", () => {
  assert.deepEqual(I.restartClaudeSteps(0, false, false), [{ label: "Claude 종료", state: "active" }, { label: "새로 실행", state: "todo" }, { label: "코디네이터 시작", state: "todo" }]);
  assert.deepEqual(I.restartClaudeSteps(1, false, false).map((s) => s.state), ["done", "active", "todo"]);
  assert.deepEqual(I.restartClaudeSteps(2, false, false).map((s) => s.state), ["done", "done", "active"]);
  assert.deepEqual(I.restartClaudeSteps(3, false, false).map((s) => s.state), ["done", "done", "done"]);
  assert.deepEqual(I.restartClaudeSteps(1, true, false).map((s) => s.state), ["done", "fail", "todo"]);
  assert.deepEqual(I.restartClaudeSteps(2, true, false).map((s) => s.state), ["done", "done", "fail"]);
  assert.deepEqual(I.restartClaudeSteps(0, true, false).map((s) => s.state), ["fail", "todo", "todo"]);
  const r = I.restartClaudeSteps(2, false, true);
  assert.deepEqual(r.map((s) => s.label), ["Claude 종료", "새로 실행", "원격 연결 확인", "코디네이터 시작"]);
  assert.deepEqual(r.map((s) => s.state), ["done", "done", "active", "todo"]);
  assert.deepEqual(I.restartClaudeSteps(3, false, true).map((s) => s.state), ["done", "done", "done", "active"]);
  assert.deepEqual(I.restartClaudeSteps(4, false, true).map((s) => s.state), ["done", "done", "done", "done"]);
  assert.deepEqual(I.restartClaudeSteps(4, false, true, true).map((s) => s.state), ["done", "done", "fail", "done"], "unsure: the remote step shows failed, the run went on");
  assert.deepEqual(I.restartClaudeSteps(3, false, false, true).map((s) => s.state), ["done", "done", "done"], "unsure only counts with remote");
  assert.deepEqual(I.restartClaudeSteps(9, false, true).map((s) => s.state), ["done", "done", "done", "done"], "clamped");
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

test("main.js: 두 번째 버튼은 PO 새로 시작 옆(혼자 방 제외), 확인 상자·단계·결과를 그리고 cr 상태로 돈다", () => {
  const row = cut("  restartIcons(", "  // ---- #188"); // #226: the idle buttons are icons in the input's toolbar
  assert.match(row, /"cr-open", "power", "Claude 새로 시작", "코디네이터 터미널의 Claude를 끄고 다시 실행한 뒤 코디네이터 시작 줄 보내기"/); // #226 batch 2: the tooltip names what is reset
  assert.match(row, /"rs-open", "eraser", "코디네이터 새로 시작", "코디네이터의 대화를 지움: \/clear 뒤 시작 줄"/);
  assert.match(row, /`\$\{label\} \(\$\{what\}\)/); // the tooltip opens with "(what)"
  assert.match(row, /claudeRow\(/);
  assert.match(MAIN, /this\.cr = new Map\(\)/);
  const crow = cut("  claudeRow(", "  soloClear");
  assert.match(crow, /restartClaudeConfirm\(/);
  assert.match(crow, /restartClaudeSteps\(/);
  assert.match(crow, /\$\{cr\.label \?\? "Claude"\}를 새 대화로 시작했습니다\(시작 줄 전달됨\)/);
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
  const flow = cut("  async claudeFlow(", "  // The strip above the chat box during a Claude fresh start");
  assert.ok(!/\bc\./.test(flow.replace(/\bcx\./g, "")), "flow only uses cx");
  assert.match(flow, /sleepOn\(cx/);
  assert.match(flow, /this\.claudeAlive\(room, g\)|alive\(\)/);
  assert.match(flow, /this\.diag\(/);
  assert.match(flow, /this\.say\(/);
  // Order: term check -> line -> Esc (working only) -> /exit -> shell wait -> remote-clear -> send line -> new pid -> ready -> remote screen -> /PO -> record check.
  const at = (re) => { const m = re.exec(flow); assert.ok(m, String(re)); return m.index; };
  const order = [/restartClaudeBlock\(\{ po, term, gone \}\)/, /restartClaudeLine\(/, /"keys", po, "esc"/, /sendLine\(po, exitLine/, /!x\.live \|\| !x\.pid/, /remoteHelper\("remote-clear"/, /shellSendResult\(r\)/, /x\.pid !== oldPid\)/, /x\.status !== "working" && x\.status !== "blocked"/, /remoteScreen\(txt\)/, /sendLine\(po, mline/, /restartSubmitCheck\(await this\.poMe\(room\), fin\.at, mline\)/].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // One Esc only, never a kill, never Enter, never a resume/continue.
  assert.equal((flow.match(/"esc"/g) ?? []).length, 1);
  assert.ok(!/"kill"|"enter"|\bkill\b/.test(flow));
  assert.ok(!/--resume|--continue/.test(flow));
  // Nothing is sent before the term and the line pass; /PO is sent once, as typed text.
  assert.ok(at(/restartClaudeLine\(/) < at(/"keys", po, "esc"/));
  assert.equal((flow.match(/sendLine\(po, mline/g) ?? []).length, 1);
  // A question on the new claude fails with a hint and never sends /PO into it.
  assert.match(flow, /last\.status === "blocked"/);
  assert.match(flow, /터미널에서 질문을 하고 있습니다/);
  assert.match(flow, /코디네이터 시작 줄을 직접 입력하세요/);
  // The manual line is in the failure message; the done text names /PO.
  assert.match(flow, /터미널에서 직접 실행하세요: \$\{line\}/);
  assert.match(flow, /\$\{label\}를 새 대화로 시작했습니다\(시작 줄 전달됨/);
  assert.match(flow, /CLAUDE_READY_MS/);
});

test("--resume·--continue·세션 파일 읽기·claude-session은 어디에도 없다", () => {
  const cjs = fs.readFileSync(CJS, "utf8");
  for (const [name, text] of [["main.js", MAIN], ["inbox.cjs", cjs]]) {
    assert.ok(!/--resume|--continue/.test(text), `${name}: no resume/continue`);
    assert.ok(!/claude-session|claudeSession|claudeSidOk|CLAUDE_SID/.test(text), `${name}: no session code`);
    assert.ok(!/sessions\/<pid>|sessions", `\$\{/.test(text), `${name}: no sessions file`);
  }
  assert.equal(I.claudeSession, undefined);
  assert.equal(I.claudeSidOk, undefined);
  assert.equal(typeof I.claudeCwdOk, "function");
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

test("restartClaudeLine: 코디네이터 CLI(launch)의 argv로, 계정 폴더와 원격 이름은 그 CLI가 가질 때만", () => {
  const d = "/Users/me/.claude-accounts/work";
  const codex = { kind: "codex", argv: ["codex", "-m", "gpt-5", "-c", "model_reasoning_effort=high"], remoteFlag: null };
  assert.equal(I.restartClaudeLine({ cwd: "/work/app", remote: true, dir: d, launch: codex }), "cd '/work/app' && codex '-m' 'gpt-5' '-c' 'model_reasoning_effort=high'");
  const agy = { kind: "antigravity", argv: ["agy", "--model", "Gemini 3.7 Flash (Low)", "--mode", "plan"], remoteFlag: null };
  assert.equal(I.restartClaudeLine({ cwd: "/work/app", remote: true, launch: agy }), "cd '/work/app' && agy '--model' 'Gemini 3.7 Flash (Low)' '--mode' 'plan'");
  const claude = { kind: "claude", argv: ["claude", "--model", "opus", "--effort", "high"], remoteFlag: "--remote-control" };
  assert.equal(I.restartClaudeLine({ cwd: "/work/app", remote: true, dir: d, launch: claude }), "cd '/work/app' && CLAUDE_CONFIG_DIR='/Users/me/.claude-accounts/work' claude '--model' 'opus' '--effort' 'high' --remote-control '코디네이터 · app'");
  assert.equal(I.restartClaudeLine({ cwd: "/work/app", launch: claude }), "cd '/work/app' && claude '--model' 'opus' '--effort' 'high'");
  for (const bad of [{ argv: [] }, { argv: ["codex", "a\nb"] }, { argv: ["rm -rf /", "x"] }, { argv: "codex" }]) {
    assert.equal(I.restartClaudeLine({ cwd: "/work/app", launch: bad }), "cd '/work/app' && claude --model claude-sonnet-5-5 --effort medium", JSON.stringify(bad));
  }
  assert.equal(I.restartClaudeLine({ cwd: "rel", launch: codex }), "");
});

test("restartClaudeSteps·Confirm·Block: CLI 이름과 종료 줄을 받아 쓴다(기본은 Claude, /exit)", () => {
  assert.equal(I.restartClaudeSteps(0, false, false, false, "Codex")[0].label, "Codex 종료");
  assert.equal(I.restartClaudeSteps(0)[0].label, "Claude 종료");
  assert.match(I.restartClaudeConfirm({ label: "Antigravity", exit: "/exit" }), /이 터미널의 Antigravity를 종료\(\/exit\)하고, 같은 터미널에서 Antigravity를 새로 실행한 뒤/);
  assert.match(I.restartClaudeConfirm({}), /Claude를 종료\(\/exit\)/);
  const term = { live: true, shell: true, keep: true, pid: null, cwd: "/w", status: "idle" };
  assert.equal(I.restartClaudeBlock({ po: "w1.t1", term, label: "Codex" }), "Codex가 이 터미널에서 실행 중이 아닙니다");
});
