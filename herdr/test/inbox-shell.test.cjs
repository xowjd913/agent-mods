// #163: UI mode "!cmd" in the chat box runs as a shell command in the PO's folder and the result is a chat bubble. Real child processes only for
// harmless shell lines in a temp folder; nothing here touches the app, a terminal or the network. The real app (GUI) is NOT exercised.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const mainSrc = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const slice = (head, next) => { const a = mainSrc.indexOf(head), b = mainSrc.indexOf(next, a + 1); assert.ok(a > 0 && b > a, head); return mainSrc.slice(a, b); };

// The runShell tests below run POSIX shell lines (pwd, a #!/bin/sh stub); the app runs on macOS, and Windows cmd.exe has neither.
const WIN = process.platform === "win32" ? "POSIX 셸 명령이라 Windows 에서는 건너뜀" : false;

test("#163 shellIntent: !cmd 는 실행, 홀로 ! 는 안내, \\! 는 이스케이프, !! 와 보통 글은 아니다", () => {
  assert.deepEqual(I.shellIntent("!git status"), { mode: "run", cmd: "git status" });
  assert.deepEqual(I.shellIntent("  ! ls -la "), { mode: "run", cmd: "ls -la" });
  assert.deepEqual(I.shellIntent("!"), { mode: "hint" });
  assert.deepEqual(I.shellIntent("!   "), { mode: "hint" });
  assert.deepEqual(I.shellIntent("\\!important 이 말"), { mode: "escape", text: "!important 이 말" });
  assert.equal(I.shellIntent("!!"), null);
  assert.equal(I.shellIntent("안녕 !ls"), null);
  assert.equal(I.shellIntent(""), null);
});

test("#163 main.js 의 shellIntent 는 inbox.cjs 와 같은 결과를 낸다", () => {
  const src = slice("function shellIntent(text)", "// What stands in the PO's input box");
  const bangCommand = I.bangCommand;
  const f = new Function("bangCommand", `${src}; return shellIntent;`)(bangCommand);
  for (const t of ["!git status", "!", "! ", "\\!x", "!!", "hi", "", undefined]) assert.deepEqual(f(t), I.shellIntent(t));
});

test("#163 shellClip: 끝 8KB 만 남기고, ANSI 와 제어 문자를 지운다", () => {
  assert.deepEqual(I.shellClip("ok\n\n"), { text: "ok", cut: false });
  assert.equal(I.shellClip("\u001b[31mred\u001b[0m").text, "red");
  const long = "a".repeat(10000) + "END";
  const c = I.shellClip(long);
  assert.equal(c.cut, true);
  assert.equal(c.text.length, I.SHELL_OUT_MAX);
  assert.ok(c.text.endsWith("END"));
});

test("#163 ghAccountLabel: 규칙에 맞으면 계정, 저장소 아님/규칙 없음은 기본, 응답 없으면 생략", () => {
  assert.equal(I.ghAccountLabel('{"repo":"o/r","account":"acct-b","by":"rule","match":"o/*"}'), "계정: acct-b (o/r, 규칙 o/*)");
  assert.equal(I.ghAccountLabel('{"repo":"o/r","account":"acct-a","by":"default","match":null}'), "계정: acct-a (o/r, 기본 규칙)");
  assert.equal(I.ghAccountLabel('{"repo":null,"account":null,"by":null,"match":null}'), "계정: 기본(gh 활성 계정)");
  assert.equal(I.ghAccountLabel('{"repo":"o/r","account":null}'), "계정: 기본(gh 활성 계정)");
  assert.equal(I.ghAccountLabel(""), "");
  assert.equal(I.ghAccountLabel("not json"), "");
  assert.equal(I.ghAccountLabel("{}"), "");
});

test("#163 shellBubble: 명령이 맨 위, 폴더·계정, 출력, 종료 코드 순서", () => {
  const t = I.shellBubble({ cmd: "git status", dir: "/w/repo", code: 0, out: "clean\n", account: "계정: a (o/r, 규칙 o/*)" });
  assert.equal(t, "$ git status\n폴더: /w/repo\n계정: a (o/r, 규칙 o/*)\n```\nclean\n```\n종료 코드 0");
  const e = I.shellBubble({ cmd: "true", dir: "/h", fellBack: true, code: 1, out: "", account: "" });
  assert.match(e, /홈에서 실행/);
  assert.match(e, /```\n\(출력 없음\)\n```/); // boxed like any other output
  assert.match(e, /종료 코드 1$/);
  assert.ok(!e.includes("계정:"));
  const to = I.shellBubble({ cmd: "vim", dir: "/w", timedOut: true, signal: "SIGKILL", out: "x" });
  assert.match(to, /시간 초과 — 대화형 명령은 지원하지 않습니다/);
  const cut = I.shellBubble({ cmd: "x", dir: "/w", code: 0, out: "z".repeat(9000) });
  assert.match(cut, /출력이 길어 끝 8,192자만/);
  assert.ok(!I.shellBubble({ cmd: "x", dir: "/w", code: 0, out: "a```b" }).slice(4).includes("a```b")); // a fence in the output cannot close the bubble's fence
});

test("#163 runShell: 작업 폴더에서 stdout+stderr 와 종료 코드를 받는다", { skip: WIN }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "shell163-"));
  const r = await I.runShell("pwd; echo err 1>&2; exit 3", fs.realpathSync(d), { bins: [] });
  assert.equal(r.code, 3);
  assert.equal(r.fellBack, false);
  assert.match(r.out, new RegExp(path.basename(d)));
  assert.match(r.out, /err/);
  assert.equal(r.account, "");
});

test("#163 runShell: 폴더를 모르면(없거나 상대 경로) 홈에서 실행하고 알린다", { skip: WIN }, async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "home163-")));
  for (const cwd of ["", "rel/path", "/no/such/folder/163"]) {
    const r = await I.runShell("pwd", cwd, { home, bins: [] });
    assert.equal(r.fellBack, true);
    assert.equal(r.dir, home);
    assert.equal(r.out.trim(), home);
  }
});

test("#163 runShell: stdin 은 닫혀 있어 읽는 명령이 바로 끝난다", async () => {
  const t0 = Date.now();
  const r = await I.runShell("cat", os.tmpdir(), { bins: [] });
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(r.code, 0);
  assert.equal(r.out, "");
});

test("#163 runShell: 시간이 지나면 죽이고 timedOut", async () => {
  const r = await I.runShell("sleep 30", os.tmpdir(), { timeout: 300, bins: [] });
  assert.equal(r.timedOut, true);
  assert.match(I.shellBubble(r), /시간 초과/);
});

test("#163 runShell: 계정 줄은 gh-account resolve --json 의 답으로 만든다(가짜 도구)", { skip: WIN }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ghacct163-"));
  const bin = path.join(d, "gh-account");
  fs.writeFileSync(bin, `#!/bin/sh\n[ "$1" = resolve ] && echo '{"repo":"o/r","account":"acct-b","by":"rule","match":"o/*"}'\n`, { mode: 0o755 });
  const r = await I.runShell("echo hi", d, { bins: [path.join(d, "missing"), bin] }); // the first is not installed: the next one answers
  assert.equal(r.account, "계정: acct-b (o/r, 규칙 o/*)");
  assert.equal(r.out.trim(), "hi");
});

test("#163 sendShell: 방이 없거나 안내/멘션/그림이면 실행하지 않는다, 정상이면 비동기로 말풍선을 기록한다", async () => {
  const src = slice("  sendShell(c, po, p, pics, sh, room) {", "  // The checks that need no screen read");
  const execCalls = [];
  const K = new Function("PO_OTHER", "composeChat", "cutHead", "panes", "exec", "HELPER", "shellRunningText", "dropChat", "shared", "CHAT_KEY", "putShared", `return (class { ${src} });`)("other", (x) => x, I.cutHead, () => [], async (...a) => { execCalls.push(a); return { stdout: JSON.stringify({ text: "$ ls\nOUT" }) }; }, () => "/h/inbox.cjs", I.shellRunningText, I.dropChat, () => [], "k", () => {});
  const mk = () => {
    const rec = [], says = [];
    const self = Object.create(K.prototype);
    Object.assign(self, { shellBusy: false, menu: 1, msg: null, chat: { content: () => "x" }, liveTerms: () => [{ address: "t1", cwd: "/w/repo" }],
      say: (m, bad) => says.push([m, bad]), wipe: () => { self.wiped = true; }, record: (r, s) => { rec.push([r, s]); return `id${rec.length}`; } });
    const c = { notify() { c.n++; }, n: 0, spawn: (fn) => { self.pending = fn({ notify() {} }); } };
    return { self, rec, says, c };
  };
  let m = mk();
  m.self.sendShell(m.c, "t1", { to: [] }, [], { mode: "run", cmd: "ls" }, "other");
  m.self.sendShell(m.c, "t1", { to: [] }, [], { mode: "run", cmd: "ls" }, "");
  m.self.sendShell(m.c, "t1", { to: [] }, [], { mode: "hint" }, "room1");
  m.self.sendShell(m.c, "t1", { to: ["a"] }, [], { mode: "run", cmd: "ls" }, "room1");
  m.self.sendShell(m.c, "t1", { to: [] }, [{}], { mode: "run", cmd: "ls" }, "room1");
  assert.equal(m.says.length, 5);
  assert.equal(execCalls.length, 0);
  assert.ok(!m.self.wiped);
  const notified = m.c.n;
  m.self.sendShell(m.c, "t1", { to: [] }, [], { mode: "run", cmd: "ls" }, "room1");
  // #221: before the result arrives, the running bubble is recorded, a redraw was asked, and the send-follow marker is set
  assert.ok(m.c.n > notified);
  assert.equal(typeof m.self.sentAt2, "number");
  assert.equal(m.rec.length, 1);
  assert.match(m.rec[0][0].text, /실행 중/);
  assert.equal(m.self.shellBusy, true); // not blocked: the run is pending
  assert.ok(m.self.wiped);
  m.self.sendShell(m.c, "t1", { to: [] }, [], { mode: "run", cmd: "ls" }, "room1"); // a second one while running is refused
  assert.match(m.says.at(-1)[0], /실행 중/);
  await m.self.pending;
  assert.deepEqual(execCalls[0][1], ["/h/inbox.cjs", "shell", "/w/repo", "ls"]);
  assert.equal(m.self.shellBusy, false);
  assert.equal(m.rec.length, 2);
  assert.match(m.rec[0][0].text, /실행 중/); // the running bubble is recorded first and dropped when the result comes
  assert.deepEqual(m.rec[1], [{ text: "$ ls\nOUT", po: "room1", kind: "shell", to: "", tos: [] }, "sent"]);
});

test("#163 sendChat: 대화 화면(mained)만 셸로, \\! 는 백슬래시를 떼고 PO 에게 보낸다", () => {
  const body = slice("    const sh = shellIntent(p.text);", "    try {\n      // The PO reads a picture");
  assert.match(body, /sh\?\.mode === "escape"\) p = \{ \.\.\.p, text: sh\.text \}/);
  assert.match(body, /else if \(this\.mained && sh\)/);
  assert.match(body, /else if \(bangCommand\(p\.text\) !== null\) \{ this\.sendBang/); // outside UI mode the #93 paste path stays
});
