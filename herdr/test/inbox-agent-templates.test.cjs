// node --test herdr/test/inbox-agent-templates.test.cjs
// #224: 에이전트 템플릿 화면(main.js)의 순수 조각: @ 메뉴 행, 보낸 줄 해석, 띄우기 입력, 저장 입력, 결과 안내. agents.cjs 와 같은 규칙인지 비교한다.
// 앱(GUI)과 hc 는 돌리지 않는다. agents.cjs 명령줄 왕복은 임시 폴더만 쓴다.
require("./helpers/po-home.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const A = require("../mods/inbox/agents.cjs");

const MAIN = path.join(__dirname, "../mods/inbox/main.js");
const mainSrc = fs.readFileSync(MAIN, "utf8").replace(/\r\n/g, "\n");
const slice = (head, next) => { const a = mainSrc.indexOf(head), b = mainSrc.indexOf(next, a + 1); assert.ok(a > 0 && b > a, head); return mainSrc.slice(a, b); };
const T = new Function(`${slice("// ---- #224: agent templates (pure) ----", "// ---- #224 end (pure) ----")};
  return { TPL_EFFORTS, TPL_PERMS, TPL_NO_TASK, TPL_NO_CWD, tplMenu, tplMention, tplLaunchInput, tplCwd, tplPayload, tplFacts, tplNote };`)();

const tpl = (name, over = {}) => ({ id: `tpl-${name}`, name, role: `${name} 역할`, model: "sonnet", effort: "high", account: null, created: "2026-12-01T00:00:00.000Z", ...over });
const LIST = [tpl("reviewer", { title: "리뷰어" }), tpl("writer"), tpl("runner")];

test("#224 상수는 agents.cjs 와 같다", () => {
  assert.deepEqual(T.TPL_EFFORTS, A.EFFORTS);
  assert.deepEqual(T.TPL_PERMS, A.PERMS);
  assert.equal(T.TPL_NO_TASK, A.NO_TASK);
  assert.equal(T.TPL_NO_CWD, "채널의 폴더를 알 수 없어 리더를 띄울 수 없습니다");
});

test("#224 tplMenu: 살아 있는 리더 뒤에 템플릿을 붙이고, 앞글자로 거르고, 이미 있는 이름은 빼고, 개수를 넘지 않는다", () => {
  const live = [{ id: "lead-a", label: "lead-a", sub: "" }];
  const all = T.tplMenu(live, LIST, "");
  assert.deepEqual(all.map((x) => x.id), ["lead-a", "reviewer", "writer", "runner"]);
  assert.deepEqual(all[1], { id: "reviewer", label: "reviewer", sub: "템플릿 · 리뷰어", kind: "template" });
  assert.equal(all[2].sub, "템플릿 · writer 역할"); // no title: the role
  assert.deepEqual(T.tplMenu(live, LIST, "R").map((x) => x.id), ["lead-a", "reviewer", "runner"]); // the live rows stay as leaderMenu left them
  assert.deepEqual(T.tplMenu([], LIST, "@wr").map((x) => x.id), ["writer"]);
  assert.deepEqual(T.tplMenu([{ id: "writer", label: "writer" }], LIST, "w").map((x) => x.kind ?? "live"), ["live"]);
  assert.equal(T.tplMenu([], LIST, "", 2).length, 2);
  const many = Array.from({ length: 13 }, (_, i) => ({ id: `lead-${i}`, label: `lead-${i}` }));
  assert.equal(T.tplMenu(many, LIST, "").length, 13); // the live rows are never cut
  assert.deepEqual(T.tplMenu(live, null, ""), live);
  assert.deepEqual(T.tplMenu(undefined, [null, { name: 3 }, tpl("ok")], "").map((x) => x.id), ["ok"]);
});

test("#224 tplMention: agents.cjs resolveMention 과 같은 결과를 낸다", () => {
  const store = { v: 1, templates: LIST };
  const leaders = ["lead-reviewer", "Writer"];
  const lines = ["@reviewer 이 PR 을 봐 줘", "@REVIEWER  여러 줄\n둘째 줄", "@reviewer", "@reviewer   ", "@writer 글 써", "@lead-reviewer 확인", "@nobody 해 줘",
    "안녕 @reviewer 해 줘", "@reviewer,해 줘", "@", "", "@runner\n할 일"];
  for (const l of lines) assert.deepEqual(T.tplMention(l, LIST, leaders), A.resolveMention(l, store, leaders), l);
});

test("#224 tplMention: 앞 공백은 건너뛰고, 빈 할 일은 NO_TASK, @here 는 템플릿이 아니다", () => {
  const m = T.tplMention("  @reviewer 봐 줘", LIST, []);
  assert.equal(m.kind, "template");
  assert.equal(m.template.id, "tpl-reviewer");
  assert.equal(m.task, "봐 줘");
  assert.equal(T.tplMention("@writer", LIST).error, A.NO_TASK);
  assert.deepEqual(T.tplMention("@here 모두 봐", [tpl("here")]), { kind: "none" });
  assert.equal(T.tplMention("@reviewer 봐", LIST, ["reviewer"]).kind, "leader"); // a live leader of that name wins
  assert.deepEqual(T.tplMention("@reviewer 봐", null, null), { kind: "none" });
});

test("#224 tplLaunchInput: 할 일·템플릿·채널·폴더를 차례로 보고, agent-launch 입력 모양을 만든다", () => {
  const ch = { id: "ch-1", name: "작업", space: "sp-9", po: "po-1" };
  const x = LIST[0];
  assert.deepEqual(T.tplLaunchInput({ template: x, task: "  ", channel: ch, cwd: "/w" }), { error: A.NO_TASK });
  assert.deepEqual(T.tplLaunchInput({ template: {}, task: "t", channel: ch, cwd: "/w" }), { error: "템플릿을 알 수 없습니다" });
  assert.deepEqual(T.tplLaunchInput({ template: x, task: "t", channel: {}, cwd: "/w" }), { error: "채널을 알 수 없습니다" });
  assert.deepEqual(T.tplLaunchInput({ template: x, task: "t", channel: ch, cwd: " " }), { error: T.TPL_NO_CWD });
  assert.deepEqual(T.tplLaunchInput({ template: x, task: " 봐 줘 ", channel: ch, cwd: "/w" }),
    { input: { template: "tpl-reviewer", task: "봐 줘", channel: { id: "ch-1", name: "작업", space: "sp-9" }, cwd: "/w", space: "sp-9" } });
  assert.deepEqual(T.tplLaunchInput({ template: x, task: "t", channel: { ...ch, space: null }, cwd: "/w", space: "sp-po" }).input,
    { template: "tpl-reviewer", task: "t", channel: { id: "ch-1", name: "작업", space: "sp-po" }, cwd: "/w", space: "sp-po" });
  assert.deepEqual(T.tplLaunchInput({ template: x, task: "t", channel: { id: "po-1" }, cwd: "/w", space: "" }).input,
    { template: "tpl-reviewer", task: "t", channel: { id: "po-1", name: "", space: null }, cwd: "/w" });
  assert.deepEqual(T.tplLaunchInput(), { error: A.NO_TASK });
});

test("#226 tplCwd: 채널 스페이스 폴더가 먼저, 예전 채널만 PO 터미널·칸·방 폴더로 대신한다", () => {
  assert.equal(T.tplCwd({ spaceFolder: "/sp", poCwd: "/po", paneCwd: "/pane", roomFolder: "/room" }), "/sp");
  assert.equal(T.tplCwd({ spaceFolder: " ", poCwd: "/po", paneCwd: "/pane", roomFolder: "/room" }), "/po");
  assert.equal(T.tplCwd({ poCwd: "", paneCwd: "/pane", roomFolder: "/room" }), "/pane");
  assert.equal(T.tplCwd({ roomFolder: "/room" }), "/room");
  assert.equal(T.tplCwd(), "");
  assert.equal(T.tplCwd({ spaceFolder: null, poCwd: undefined }), "");
});

test("#224 tplPayload: 편집 칸 글을 agents.cjs 저장 입력으로 바꾸고, 그대로 저장된다", () => {
  assert.deepEqual(T.tplPayload({ name: " Reviewer ", title: " 리뷰어 ", role: " 검토 ", model: " opus ", effort: "high", perm: "", account: " " }),
    { name: "reviewer", title: "리뷰어", role: "검토", model: "opus", effort: "high", perm: "", account: null });
  assert.equal(T.tplPayload({ id: " tpl-1 ", name: "a" }).id, "tpl-1");
  assert.equal("id" in T.tplPayload({ id: "", name: "a" }), false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tpl224-ui-"));
  try {
    const save = (p) => A.saveTemplate(dir, p);
    const r = save(T.tplPayload({ name: "Reviewer", title: "리뷰어", role: "코드를 검토한다", model: "sonnet", effort: "high", perm: "plan", account: "work" }));
    assert.equal(r.ok, true, r.error);
    const e = save(T.tplPayload({ id: r.item.id, name: "reviewer", title: "", role: "코드를 검토한다", model: "opus", effort: "max", perm: "", account: "" }));
    assert.equal(e.ok, true, e.error);
    assert.deepEqual({ ...e.item, created: 0 }, { id: r.item.id, created: 0, name: "reviewer", role: "코드를 검토한다", model: "opus", effort: "max", account: null }); // emptied title/perm cleared, empty account = default
    assert.equal(save(T.tplPayload({ name: "PO", role: "x", model: "sonnet", effort: "low" })).ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("#224 agents.cjs 명령줄 왕복: tplPayload 로 저장하고 list·delete 가 한 줄 JSON 으로 답한다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tpl224-cli-"));
  const run = (...args) => { const r = spawnSync(process.execPath, [path.join(__dirname, "../mods/inbox/agents.cjs"), ...args], { env: { ...process.env, HERDR_INBOX_DIR: dir }, encoding: "utf8" }); return JSON.parse(r.stdout.trim()); };
  try {
    assert.deepEqual(run("list").store.templates, []);
    const s = run("template-save", JSON.stringify(T.tplPayload({ name: "writer", role: "글을 쓴다", model: "sonnet", effort: "medium" })));
    assert.equal(s.ok, true, s.error);
    assert.deepEqual(run("list").store.templates.map((x) => x.name), ["writer"]);
    assert.equal(run("template-save", JSON.stringify(T.tplPayload({ name: "1bad", role: "x", model: "m", effort: "low" }))).ok, false);
    const d = run("template-delete", s.item.id);
    assert.equal(d.ok, true);
    assert.deepEqual(d.store.templates, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("#224 tplFacts·tplNote: 행 둘째 줄과 띄우기 결과 안내", () => {
  assert.equal(T.tplFacts(tpl("a")), "sonnet · high · 기본 계정");
  assert.equal(T.tplFacts(tpl("a", { perm: "plan", account: "work" })), "sonnet · high · plan · work");
  assert.deepEqual(T.tplNote({ ok: true, name: "lead-reviewer", address: "t1", firstMessageSent: true }, "reviewer"), { text: "@reviewer 리더를 띄웠습니다 (lead-reviewer)", bad: false });
  assert.deepEqual(T.tplNote({ ok: false, error: "템플릿이 없습니다" }, "x"), { text: "@x 리더를 띄우지 못했습니다: 템플릿이 없습니다", bad: true });
  assert.equal(T.tplNote(null, "x").bad, true);
  const late = T.tplNote({ ok: true, name: "lead-x", firstMessageSent: false, reason: "입력칸이 준비되지 않음", hint: "직접 보내 주세요" }, "x");
  assert.equal(late.bad, false);
  assert.equal(late.text, "@x 리더를 띄웠습니다 (lead-x)\n첫 메시지는 아직 전해지지 않았습니다: 입력칸이 준비되지 않음 — 직접 보내 주세요");
});

test("#224 main.js 연결: 경로, 보내기의 한 갈래, @ 메뉴, Agents 패널의 템플릿 칸", () => {
  assert.match(mainSrc, /const AGENTS = \(\) => `\$\{appHome\(\)\}\/mods\/inbox\/agents\.cjs`, LAUNCH = \(\) => `\$\{appHome\(\)\}\/mods\/inbox\/agent-launch\.cjs`;/);
  const send = slice("  sendChat(c) {", "    let p, cmdLine = false;");
  assert.equal((send.match(/tplSend/g) ?? []).length, 1);
  assert.ok(send.includes("if (!th && !mt && this.tplSend?.(v, known, c)) return;"));
  assert.ok(slice("  syncMenu(", "\n  }\n").includes("const items = live ? this.tplItems?.(live, q, content.text, c) ?? live : [];"));
  assert.ok(mainSrc.includes(".child(this.tplSection(t, v, sel))"));
  const view = slice("// ---- #224: agent templates (view)", "// ---- #224 end (view) ----");
  for (const m of ["tplList(c)", "tplSend(v, known, c)", "tplLaunch(x, task, ch, terms, c, done = null)", "tplSection(t, v, sel)"]) assert.ok(view.includes(`  ${m} {`), m);
  assert.ok(view.includes('[LAUNCH(), "launch", JSON.stringify(p.input)]'));
  assert.ok(view.includes("tplCwd({ spaceFolder: sp?.folder")); // #226: the channel's space folder first
  assert.ok(view.includes('kind: "shell"')); // the note is the '!' command's in-app bubble, never sent to a PO
});
