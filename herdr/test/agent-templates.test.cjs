// node --test herdr/test/agent-templates.test.cjs
// #224: 에이전트 템플릿과 팀(agents.cjs): 필드 규칙, agents.json 읽기·쓰기·잠금, @멘션 해석, 실행 계획, 명령줄. 모두 임시 폴더만 쓴다.
require("./helpers/po-home.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const A = require("../mods/inbox/agents.cjs");

const WIN = process.platform === "win32";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "agents224-"));
const file = (dir) => path.join(dir, "agents.json");
const raw = (dir) => JSON.parse(fs.readFileSync(file(dir), "utf8"));
const good = (over = {}) => ({ name: "reviewer", role: "코드를 검토한다", model: "sonnet", effort: "high", ...over });
const mkTpl = (dir, over) => { const r = A.saveTemplate(dir, good(over)); assert.equal(r.ok, true, r.error); return r.item; };
const mkTeam = (dir, over) => { const r = A.saveTeam(dir, { name: "squad", members: [], ...over }); assert.equal(r.ok, true, r.error); return r.item; };
const store = (templates = [], teams = []) => ({ v: 1, templates, teams });
const mode = (p) => fs.statSync(p).mode & 0o777;

// ---- validateTemplate ----
test("template: 좋은 입력은 id·created를 붙여 정리된 모양으로 돌아온다", () => {
  const r = A.validateTemplate(good({ title: "  리뷰어  ", perm: "plan", rules: "a\r\nb\u0007\tc", account: "work-1" }), store());
  assert.equal(r.error, undefined);
  assert.equal(r.created, true);
  assert.match(r.value.id, /^tpl-[0-9a-f]{8}$/);
  assert.ok(Number.isFinite(Date.parse(r.value.created)));
  assert.deepEqual({ ...r.value, id: 0, created: 0 }, { id: 0, created: 0, name: "reviewer", title: "리뷰어", role: "코드를 검토한다", model: "sonnet", effort: "high", account: "work-1", perm: "plan", rules: "a\nb\tc" });
});
test("template: account는 없거나 null이면 기본 계정(null), perm·rules·title은 비면 키가 빠진다", () => {
  const v = A.validateTemplate(good({ title: "", perm: "", rules: "  " }), store()).value;
  assert.equal(v.account, null);
  for (const k of ["title", "perm", "rules"]) assert.equal(k in v, false, k);
});
test("template: name 규칙(형식, 예약어, lead- 접두, 소문자로 바꿈)", () => {
  const bad = ["", "1abc", "-abc", "a_b", "a".repeat(31), "한글", "전체", "all", "po", "lead-x", "lead-"];
  for (const name of bad) assert.match(A.validateTemplate(good({ name }), store()).error ?? "", /name/, JSON.stringify(name));
  assert.equal(A.validateTemplate(good({ name: "a".repeat(30) }), store()).error, undefined);
  assert.equal(A.validateTemplate(good({ name: " Reviewer " }), store()).value.name, "reviewer");
  assert.equal(A.validateTemplate(good({ name: "leader" }), store()).error, undefined); // lead- 와 다르다
  assert.match(A.validateTemplate({ ...good(), name: undefined }, store()).error, /name/);
});
test("template: title은 제어·bidi 문자를 빼고 40자까지", () => {
  assert.equal(A.validateTemplate(good({ title: "a‮b\nc" }), store()).value.title, "a b c");
  assert.equal(A.validateTemplate(good({ title: "가".repeat(40) }), store()).error, undefined);
  assert.match(A.validateTemplate(good({ title: "가".repeat(41) }), store()).error, /title/);
});
test("template: role은 한 줄로 합치고 1~200자", () => {
  assert.equal(A.validateTemplate(good({ role: " a\n b\t c " }), store()).value.role, "a b c");
  assert.match(A.validateTemplate(good({ role: "  \n " }), store()).error, /role/);
  assert.match(A.validateTemplate({ name: "x", model: "sonnet", effort: "low" }, store()).error, /role/);
  assert.equal(A.validateTemplate(good({ role: "r".repeat(200) }), store()).error, undefined);
  assert.match(A.validateTemplate(good({ role: "r".repeat(201) }), store()).error, /role/);
});
test("template: model 형식", () => {
  for (const model of ["sonnet", "opus[1m]", "claude-opus-5-5", "claude-sonnet-4.5"]) assert.equal(A.validateTemplate(good({ model }), store()).error, undefined, model);
  for (const model of ["", "x", "Opus", "-opus", "a b", "a;b", "m".repeat(62), undefined]) assert.match(A.validateTemplate(good({ model }), store()).error ?? "", /model/, String(model));
});
test("template: effort는 허용 목록만", () => {
  for (const effort of ["low", "medium", "high", "xhigh", "max"]) assert.equal(A.validateTemplate(good({ effort }), store()).error, undefined, effort);
  for (const effort of ["", "HIGH", "ultra", 3, null]) assert.match(A.validateTemplate(good({ effort }), store()).error ?? "", /effort/, String(effort));
});
test("template: account는 id 형식 문자열 또는 null", () => {
  for (const account of ["a", "work-1", "A.b_c-9", "a".repeat(64)]) assert.equal(A.validateTemplate(good({ account }), store()).value.account, account);
  assert.equal(A.validateTemplate(good({ account: null }), store()).value.account, null);
  for (const account of ["-a", "a b", "../x", "a".repeat(65), 5, {}]) assert.match(A.validateTemplate(good({ account }), store()).error ?? "", /account/, String(account));
});
test("template: perm은 herdr-team.sh 허용 목록만", () => {
  for (const perm of ["default", "acceptEdits", "plan", "auto"]) assert.equal(A.validateTemplate(good({ perm }), store()).value.perm, perm);
  for (const perm of ["bypassPermissions", "Plan", "dontAsk", 1]) assert.match(A.validateTemplate(good({ perm }), store()).error ?? "", /perm/, String(perm));
});
test("template: rules는 \\n·\\t만 남기고 제어문자를 빼며 4000자까지", () => {
  assert.equal(A.validateTemplate(good({ rules: "  첫 줄\r\n\u0000둘째‮\t셋째\r끝  " }), store()).value.rules, "첫 줄\n둘째\t셋째\n끝");
  assert.equal(A.validateTemplate(good({ rules: "r".repeat(4000) }), store()).error, undefined);
  assert.match(A.validateTemplate(good({ rules: "r".repeat(4001) }), store()).error, /rules/);
});
test("template: 입력이 객체가 아니면 오류", () => {
  for (const v of [null, "x", 3, [], undefined]) assert.ok(A.validateTemplate(v, store()).error);
});

// ---- 이름 공간 ----
test("이름은 템플릿과 팀이 한 공간을 쓰고 대소문자를 가리지 않는다", () => {
  const dir = tmp();
  const t = mkTpl(dir, { name: "dev" });
  assert.match(A.saveTemplate(dir, good({ name: "DEV" })).error, /이미 쓰는 이름/);
  const clash = A.saveTeam(dir, { name: "Dev", members: [t.id] });
  assert.equal(clash.ok, false);
  assert.match(clash.error, /이미 쓰는 이름/);
  const team = mkTeam(dir, { name: "squad", members: [t.id] });
  assert.match(A.saveTemplate(dir, good({ name: "squad" })).error, /이미 쓰는 이름/);
  assert.equal(A.saveTeam(dir, { id: team.id, name: "squad", members: [t.id] }).ok, true); // 자기 자신과는 겹치지 않는다
  assert.match(A.saveTeam(dir, { id: team.id, name: "dev" }).error, /이미 쓰는 이름/);
});
test("lead- 접두와 예약어는 팀 이름에도 막힌다", () => {
  const dir = tmp();
  const t = mkTpl(dir, {});
  for (const name of ["lead-a", "po", "all"]) assert.match(A.saveTeam(dir, { name, members: [t.id] }).error, /name/, name);
});

// ---- 저장, 고치기, 지우기 ----
test("create → update → delete 템플릿", () => {
  const dir = tmp();
  const a = A.saveTemplate(dir, good());
  assert.equal(a.ok, true);
  assert.equal(a.store.templates.length, 1);
  assert.deepEqual(raw(dir).templates[0], a.item);
  const b = A.saveTemplate(dir, { id: a.item.id, role: "새 역할", effort: "max", perm: "auto" });
  assert.equal(b.ok, true);
  assert.equal(b.item.id, a.item.id);
  assert.equal(b.item.created, a.item.created);
  assert.equal(b.item.name, "reviewer"); // 안 준 필드는 그대로
  assert.equal(b.item.role, "새 역할");
  assert.equal(raw(dir).templates.length, 1);
  const c = A.saveTemplate(dir, { id: a.item.id, perm: null, title: "" });
  assert.equal("perm" in c.item, false);
  assert.match(A.saveTemplate(dir, { id: "tpl-00000000", role: "x" }).error, /찾을 수 없습니다/);
  const d = A.deleteTemplate(dir, a.item.id);
  assert.equal(d.ok, true);
  assert.deepEqual(raw(dir).templates, []);
  assert.match(A.deleteTemplate(dir, a.item.id).error, /찾을 수 없습니다/);
});
test("검증에 실패하면 파일은 건드리지 않는다", () => {
  const dir = tmp();
  mkTpl(dir, {});
  const before = fs.readFileSync(file(dir), "utf8");
  assert.equal(A.saveTemplate(dir, good({ name: "second", model: "" })).ok, false);
  assert.equal(fs.readFileSync(file(dir), "utf8"), before);
});
test("team: 멤버 규칙(1~8개, 중복 없음, 있는 템플릿만)", () => {
  const dir = tmp();
  const ids = Array.from({ length: 9 }, (_, i) => mkTpl(dir, { name: `t${i}` }).id);
  assert.match(A.saveTeam(dir, { name: "none", members: [] }).error, /members/);
  assert.match(A.saveTeam(dir, { name: "none" }).error, /members/);
  assert.match(A.saveTeam(dir, { name: "dup", members: [ids[0], ids[0]] }).error, /members/);
  assert.match(A.saveTeam(dir, { name: "ghost", members: ["tpl-00000000"] }).error, /members/);
  assert.match(A.saveTeam(dir, { name: "str", members: "x" }).error, /members/);
  assert.match(A.saveTeam(dir, { name: "nine", members: ids }).error, /members/);
  const ok = A.saveTeam(dir, { name: "eight", title: "여덟", members: ids.slice(0, 8) });
  assert.equal(ok.ok, true);
  assert.match(ok.item.id, /^team-[0-9a-f]{8}$/);
  const up = A.saveTeam(dir, { id: ok.item.id, members: [ids[1], ids[0]] });
  assert.deepEqual(up.item.members, [ids[1], ids[0]]);
  assert.equal(up.item.title, "여덟");
  assert.equal(A.saveTeam(dir, { id: ok.item.id, name: "x" }).item.members.length, 2);
  assert.match(A.saveTeam(dir, { id: "team-00000000", name: "q" }).error, /찾을 수 없습니다/);
  assert.equal(A.deleteTeam(dir, ok.item.id).ok, true);
  assert.deepEqual(raw(dir).teams, []);
  assert.match(A.deleteTeam(dir, ok.item.id).error, /찾을 수 없습니다/);
});
test("템플릿을 지우면 모든 팀에서 빠지고, 비게 된 팀은 남는다", () => {
  const dir = tmp();
  const a = mkTpl(dir, { name: "aa" });
  const b = mkTpl(dir, { name: "bb" });
  mkTeam(dir, { name: "both", members: [a.id, b.id] });
  mkTeam(dir, { name: "onlya", members: [a.id] });
  const r = A.deleteTemplate(dir, a.id);
  const by = Object.fromEntries(r.store.teams.map((t) => [t.name, t.members]));
  assert.deepEqual(by, { both: [b.id], onlya: [] });
  assert.deepEqual(raw(dir).teams.map((t) => t.members), [[b.id], []]);
});

// ---- 파일 ----
test("파일 모양과 권한: {v:1, templates, teams}, 파일 0600, 폴더 0700, 임시·잠금 파일은 남지 않는다", () => {
  const base = tmp();
  const dir = path.join(base, "nested", "inbox");
  mkTpl(dir, {});
  assert.deepEqual(Object.keys(raw(dir)), ["v", "templates", "teams"]);
  assert.equal(raw(dir).v, 1);
  assert.deepEqual(fs.readdirSync(dir), ["agents.json"]);
  if (!WIN) { assert.equal(mode(file(dir)), 0o600); assert.equal(mode(dir), 0o700); }
});
test("모르는 필드와 최상위 키는 다시 써도 남는다", () => {
  const dir = tmp();
  const t = mkTpl(dir, {});
  const j = raw(dir);
  j.future = { a: 1 };
  j.templates[0].color = "red";
  fs.writeFileSync(file(dir), JSON.stringify(j));
  const r = A.saveTemplate(dir, { id: t.id, role: "바뀐 역할" });
  assert.equal(r.ok, true);
  assert.equal(raw(dir).future.a, 1);
  assert.equal(raw(dir).templates[0].color, "red");
  assert.equal(raw(dir).templates[0].role, "바뀐 역할");
  assert.equal(A.saveTemplate(dir, good({ name: "other" })).ok, true);
  assert.equal(raw(dir).templates[0].color, "red");
  assert.equal(raw(dir).future.a, 1);
});
test("읽기는 잘 만들어진 항목만 남기고 파일을 다시 쓰지 않는다", () => {
  const dir = tmp();
  const t = { id: "tpl-0123abcd", name: "ok", role: "r", model: "sonnet", effort: "low", account: null, created: "2026-01-01T00:00:00.000Z" };
  const text = JSON.stringify({ v: 1, templates: [t, { ...t, id: "tpl-aaaaaaaa", name: "OK2", effort: "ultra" }, { ...t, id: "bad" }, { ...t, id: "tpl-bbbbbbbb", created: "nope" }, { ...t, id: "tpl-0123abcd", name: "dupid" }, { ...t, id: "tpl-cccccccc" }, 7, null],
    teams: [{ id: "team-11111111", name: "tm", members: ["tpl-0123abcd", "tpl-gone0000", "tpl-0123abcd"], created: t.created }, { id: "team-22222222", name: "ok", members: ["tpl-0123abcd"], created: t.created }, { id: "team-33333333", name: "nomem", created: t.created }] });
  fs.writeFileSync(file(dir), text);
  const r = A.readStore(dir);
  assert.equal(r.ok, true);
  assert.deepEqual(r.store.templates.map((x) => x.id), ["tpl-0123abcd"]); // 나머지는 틀린 항목, 같은 id, 같은 이름
  assert.deepEqual(r.store.teams.map((x) => [x.name, x.members]), [["tm", ["tpl-0123abcd"]]]);
  assert.equal(fs.readFileSync(file(dir), "utf8"), text);
});
test("파일이 없으면(ENOENT) 빈 저장소이고 읽어도 파일이 생기지 않는다", () => {
  const dir = path.join(tmp(), "none");
  const r = A.readStore(dir);
  assert.deepEqual(r, { ok: true, store: { v: 1, templates: [], teams: [] }, missing: true });
  assert.equal(fs.existsSync(dir), false);
});
test("깨진 JSON·틀린 모양·읽을 수 없는 파일은 오류이고 쓰는 쪽은 덮어쓰지 않는다", () => {
  for (const text of ["{nope", "[]", "null", '"x"', '{"v":2,"templates":[]}', '{"templates":{}}', '{"teams":"x"}']) {
    const dir = tmp();
    fs.writeFileSync(file(dir), text);
    const r = A.readStore(dir);
    assert.equal(r.ok, false, text);
    assert.match(r.error, /agents\.json/);
    for (const w of [A.saveTemplate(dir, good()), A.saveTeam(dir, { name: "t", members: ["tpl-00000000"] }), A.deleteTemplate(dir, "tpl-00000000"), A.deleteTeam(dir, "team-00000000")]) {
      assert.equal(w.ok, false);
      assert.match(w.error, /agents\.json/);
    }
    assert.equal(fs.readFileSync(file(dir), "utf8"), text, text);
    assert.deepEqual(fs.readdirSync(dir), ["agents.json"]);
  }
  const dir = tmp();
  fs.mkdirSync(file(dir)); // 폴더라서 읽을 수 없다(ENOENT가 아니다)
  assert.equal(A.readStore(dir).ok, false);
  assert.equal(A.saveTemplate(dir, good()).ok, false);
});
test("빈 객체 {}는 빈 저장소로 읽고 첫 저장이 v를 채운다", () => {
  const dir = tmp();
  fs.writeFileSync(file(dir), "{}");
  assert.equal(A.readStore(dir).ok, true);
  assert.equal(A.saveTemplate(dir, good()).ok, true);
  assert.equal(raw(dir).v, 1);
});

// ---- 잠금 ----
test("잠금이 잡혀 있으면 오류를 돌려주고 파일은 그대로다", () => {
  const dir = tmp();
  mkTpl(dir, {});
  const before = fs.readFileSync(file(dir), "utf8");
  fs.writeFileSync(`${file(dir)}.lock`, "");
  const t0 = Date.now();
  const r = A.saveTemplate(dir, good({ name: "second" }));
  assert.equal(r.ok, false);
  assert.equal(r.error, "다른 곳에서 에이전트 파일을 쓰는 중입니다. 잠시 뒤 다시 해 주세요.");
  assert.ok(Date.now() - t0 >= 800, "약 1초 기다린다");
  assert.equal(A.deleteTemplate(dir, "tpl-00000000").ok, false);
  assert.equal(fs.readFileSync(file(dir), "utf8"), before);
  assert.equal(fs.existsSync(`${file(dir)}.lock`), true); // 남의 잠금은 지우지 않는다
});
test("10초 넘은 잠금은 넘겨받고, 끝나면 잠금이 사라진다", () => {
  const dir = tmp();
  fs.mkdirSync(dir, { recursive: true });
  const lock = `${file(dir)}.lock`;
  fs.writeFileSync(lock, "");
  const old = new Date(Date.now() - 20000);
  fs.utimesSync(lock, old, old);
  assert.equal(A.saveTemplate(dir, good()).ok, true);
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["agents.json"]);
});
test("잠금을 못 만드는 다른 오류는 기다리지 않고 '쓸 수 없습니다'", () => {
  const base = tmp();
  const blocker = path.join(base, "plain-file");
  fs.writeFileSync(blocker, "x");
  const t0 = Date.now();
  const r = A.saveTemplate(path.join(blocker, "inbox"), good()); // 폴더 자리에 파일이 있다
  assert.equal(r.ok, false);
  assert.equal(r.error, "에이전트 파일을 쓸 수 없습니다. 폴더 권한을 확인하세요.");
  assert.ok(Date.now() - t0 < 700);
});
test("withFileLock: 값은 value로, 안에서 던져도 잠금은 풀린다", () => {
  const dir = tmp();
  const f = file(dir);
  assert.deepEqual(A.withFileLock(f, () => 5), { value: 5 });
  assert.throws(() => A.withFileLock(f, () => { throw new Error("x"); }));
  assert.equal(fs.existsSync(`${f}.lock`), false);
});
test("동시에 여러 프로세스가 저장해도 서로의 항목을 덮어쓰지 않는다", async () => {
  const dir = tmp();
  const bin = path.join(__dirname, "..", "mods", "inbox", "agents.cjs");
  const run = (name) => new Promise((resolve) => {
    const c = spawn(process.execPath, [bin, "template-save", JSON.stringify(good({ name }))], { env: { ...process.env, HERDR_INBOX_DIR: dir } });
    let out = "";
    c.stdout.on("data", (d) => { out += d; });
    c.on("close", () => resolve(JSON.parse(out)));
  });
  const names = ["w1", "w2", "w3", "w4", "w5", "w6"];
  const results = await Promise.all(names.map(run));
  assert.deepEqual(results.map((r) => r.ok), names.map(() => true));
  assert.deepEqual(raw(dir).templates.map((t) => t.name).sort(), names);
  assert.deepEqual(fs.readdirSync(dir), ["agents.json"]);
});

// ---- resolveMention ----
const TPL = { id: "tpl-aaaaaaaa", name: "dev", title: "개발자", role: "구현한다", model: "sonnet", effort: "high", account: null, created: "2026-01-01T00:00:00.000Z" };
const TPL2 = { ...TPL, id: "tpl-bbbbbbbb", name: "qa", title: "", role: "검증한다" };
const TEAM = { id: "team-11111111", name: "squad", title: "스쿼드", members: ["tpl-bbbbbbbb", "tpl-aaaaaaaa", "tpl-gone0000"], created: TPL.created };
const ST = store([TPL, TPL2], [TEAM, { id: "team-22222222", name: "empty", members: [], created: TPL.created }]);

test("resolveMention: 살아 있는 리더가 이름이면 leader (대소문자 무시, 목록의 철자로 돌려준다)", () => {
  assert.deepEqual(A.resolveMention("@Lead-Foo  고쳐 줘 \n", ST, ["lead-bar", "lead-foo"]), { kind: "leader", name: "lead-foo", text: "고쳐 줘" });
  assert.deepEqual(A.resolveMention("@lead-foo", ST, ["lead-foo"]), { kind: "leader", name: "lead-foo", text: "" });
  assert.equal(A.resolveMention("@lead-zzz hi", ST, ["lead-foo"]).kind, "none"); // 아무것도 아닌 리더 이름
});
test("resolveMention: 템플릿", () => {
  const r = A.resolveMention("@DEV  버튼을 만들어 줘  ", ST, []);
  assert.deepEqual(r, { kind: "template", template: TPL, task: "버튼을 만들어 줘" });
  const multi = A.resolveMention("@dev 첫 줄\n둘째 줄", ST, null);
  assert.equal(multi.task, "첫 줄\n둘째 줄");
});
test("resolveMention: 할 일이 비면 error", () => {
  assert.deepEqual(A.resolveMention("@dev", ST, []), { kind: "template", template: TPL, task: "", error: "할 일을 함께 적어 주세요" });
  assert.equal(A.resolveMention("@dev   \n ", ST, []).error, "할 일을 함께 적어 주세요");
  const t = A.resolveMention("@squad", ST, []);
  assert.equal(t.kind, "team");
  assert.equal(t.error, "할 일을 함께 적어 주세요");
});
test("resolveMention: 팀은 멤버 순서대로, 없어진 멤버는 빼고", () => {
  const r = A.resolveMention("@squad 같이 검토", ST, []);
  assert.equal(r.kind, "team");
  assert.equal(r.team, TEAM);
  assert.deepEqual(r.templates.map((t) => t.name), ["qa", "dev"]);
  assert.equal(r.task, "같이 검토");
  assert.equal("error" in r, false);
});
test("resolveMention: 멤버가 없는 팀은 none + error", () => {
  const r = A.resolveMention("@empty 뭐든", ST, []);
  assert.equal(r.kind, "none");
  assert.match(r.error, /멤버/);
  const gone = store([], [{ ...TEAM }]);
  assert.equal(A.resolveMention("@squad x", gone, []).kind, "none");
});
test("resolveMention: 맨 앞 @가 아니거나 핸들 뒤가 공백·끝이 아니면 none", () => {
  for (const s of ["dev 안녕", " @dev x", "hi @dev x", "@dev, x", "@devx y", "@", "@ dev x", "", null, undefined, 5]) assert.deepEqual(A.resolveMention(s, ST, []), { kind: "none" }, String(s));
  assert.deepEqual(A.resolveMention("@dev x", null, []), { kind: "none" });
});

// ---- mentionChoices ----
test("mentionChoices: 리더, 템플릿, 팀 순서와 접두 필터", () => {
  const st = store([{ ...TPL, name: "dev" }, TPL2, { ...TPL, id: "tpl-cccccccc", name: "docs", title: "", role: "r".repeat(60) }], [TEAM]);
  const all = A.mentionChoices("", st, ["lead-dev"]);
  assert.deepEqual(all.map((c) => [c.kind, c.name]), [["leader", "lead-dev"], ["template", "dev"], ["template", "qa"], ["template", "docs"], ["team", "squad"]]);
  assert.deepEqual(A.mentionChoices("@D", st, ["lead-dev"]).map((c) => c.name), ["dev", "docs"]);
  assert.deepEqual(A.mentionChoices("LEAD", st, ["lead-dev"]).map((c) => c.kind), ["leader"]);
  assert.deepEqual(A.mentionChoices("zz", st, []), []);
  const by = Object.fromEntries(all.map((c) => [c.name, c.label]));
  assert.equal(by.dev, "개발자 · 구현한다");
  assert.equal(by.qa, "검증한다");
  assert.ok(by.docs.endsWith("…") && Array.from(by.docs).length <= 40);
  assert.equal(by.squad, "스쿼드 · 팀 3명");
  assert.ok(by["lead-dev"]);
  for (const c of all) assert.deepEqual(Object.keys(c), ["kind", "name", "label"]);
});
test("mentionChoices: 최대 20개, 리더가 먼저 잘리지 않고 같은 리더는 한 번만", () => {
  const tpls = Array.from({ length: 25 }, (_, i) => ({ ...TPL, id: `tpl-${String(i).padStart(8, "0")}`, name: `t${String(i).padStart(2, "0")}` }));
  const r = A.mentionChoices("", store(tpls), ["lead-a", "lead-a", "lead-b"]);
  assert.equal(r.length, 20);
  assert.deepEqual(r.slice(0, 3).map((c) => c.name), ["lead-a", "lead-b", "t00"]);
  assert.deepEqual(A.mentionChoices("", null, "x"), []);
});

// ---- leaderName ----
test("leaderName: lead-<이름>, 겹치면 -2, -3 …", () => {
  assert.equal(A.leaderName(TPL, []), "lead-dev");
  assert.equal(A.leaderName(TPL, ["lead-qa"]), "lead-dev");
  assert.equal(A.leaderName(TPL, ["lead-dev"]), "lead-dev-2");
  assert.equal(A.leaderName(TPL, ["lead-dev", "lead-dev-2"]), "lead-dev-3");
  assert.equal(A.leaderName(TPL, ["LEAD-DEV", "lead-dev-3"]), "lead-dev-2");
  assert.equal(A.leaderName(TPL, undefined), "lead-dev");
});

// ---- launchPlan ----
const CH = { id: "ch-1", name: "개발방", space: "sp-9" };
test("launchPlan: 계정 없는 템플릿은 env가 비어 있고 라벨·세션 이름이 맞다", () => {
  const p = A.launchPlan({ template: TPL, task: "  버튼을 만들어 줘  ", channel: CH, taken: ["lead-dev"], accountDir: "/x/acct" });
  assert.equal(p.error, undefined);
  assert.equal(p.name, "lead-dev-2");
  assert.equal(p.session, "리더 · 개발자 · 버튼을 만들어 줘");
  assert.equal(p.model, "sonnet");
  assert.equal(p.effort, "high");
  assert.equal(p.perm, null);
  assert.deepEqual(p.env, {});
  assert.deepEqual(p.labels, { role: "leader", "herdr.space": "sp-9", channel: "ch-1", template: "tpl-aaaaaaaa" });
});
test("launchPlan: account가 있으면 accountDir를 CLAUDE_CONFIG_DIR로, 폴더를 안 주면 비운다", () => {
  const t = { ...TPL, account: "work", perm: "plan" };
  assert.deepEqual(A.launchPlan({ template: t, task: "x", channel: CH, accountDir: "/x/work" }).env, { CLAUDE_CONFIG_DIR: "/x/work" });
  assert.deepEqual(A.launchPlan({ template: t, task: "x", channel: CH }).env, {});
  assert.deepEqual(A.launchPlan({ template: t, task: "x", channel: CH, accountDir: "" }).env, {});
  assert.equal(A.launchPlan({ template: t, task: "x", channel: CH }).perm, "plan");
});
test("launchPlan: 세션 이름은 할 일을 30자로 자르고 한 줄로 합치며 title이 없으면 name", () => {
  const p = A.launchPlan({ template: TPL2, task: `${"가".repeat(29)}\n\n나다라마`, channel: { id: "c" } });
  assert.equal(p.session, `리더 · qa · ${"가".repeat(29)}`); // 30자째가 공백이면 끝 공백은 뗀다
  assert.equal(A.launchPlan({ template: TPL2, task: "나".repeat(31), channel: { id: "c" } }).session, `리더 · qa · ${"나".repeat(30)}`);
  assert.equal(p.labels["herdr.space"], "");
  const emoji = A.launchPlan({ template: TPL, task: "😀".repeat(40), channel: CH });
  assert.equal(emoji.session.split(" · ")[2], "😀".repeat(30));
});
test("launchPlan: firstMessage는 할 일 원문, 역할, 규칙 제목 아래 규칙, 채널 줄 순서", () => {
  const task = "버튼을 만들어 줘\n  (들여쓰기 그대로)";
  const rules = "- 한국어로 답한다\n- 커밋 전에 테스트";
  const m = A.launchPlan({ template: { ...TPL, rules }, task, channel: CH }).firstMessage;
  assert.equal(m, `Task:\n${task}\n\nRole: 구현한다\n\nRules (template @dev):\n${rules}\n\nChannel: 개발방 (ch-1)`);
  const none = A.launchPlan({ template: TPL, task: "t", channel: { id: "c9" } }).firstMessage;
  assert.equal(none, "Task:\nt\n\nRole: 구현한다\n\nChannel: c9");
});
test("launchPlan: 잘못된 입력은 던지지 않고 error", () => {
  const bad = [undefined, {}, { template: null, task: "x", channel: CH }, { template: TPL, task: "  ", channel: CH }, { template: TPL, task: 5, channel: CH }, { template: TPL, task: "x" }, { template: TPL, task: "x", channel: {} }, { template: { name: "x" }, task: "x", channel: CH }];
  for (const b of bad) { const p = A.launchPlan(b); assert.equal(typeof p.error, "string", JSON.stringify(b)); assert.equal("name" in p, false); }
  assert.equal(A.launchPlan({ template: TPL, task: "  ", channel: CH }).error, "할 일을 함께 적어 주세요");
  assert.doesNotThrow(() => A.launchPlan(null));
});

// ---- 명령줄 ----
const cli = (dir, ...args) => {
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "mods", "inbox", "agents.cjs"), ...args], { encoding: "utf8", env: { ...process.env, HERDR_INBOX_DIR: dir } });
  return { status: r.status, out: r.stdout, json: r.stdout.trim() ? JSON.parse(r.stdout) : null, err: r.stderr };
};
test("CLI: 저장·목록·해석·고르기·지우기가 한 줄 JSON으로 오간다", () => {
  const dir = tmp();
  let r = cli(dir, "list");
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, { ok: true, store: { v: 1, templates: [], teams: [] }, missing: true });
  r = cli(dir, "template-save", JSON.stringify(good({ name: "dev", title: "개발자" })));
  assert.equal(r.status, 0);
  assert.equal(r.out.trim().split("\n").length, 1);
  assert.equal(r.json.ok, true);
  const t = r.json.item;
  r = cli(dir, "team-save", JSON.stringify({ name: "squad", members: [t.id] }));
  assert.equal(r.json.ok, true);
  const team = r.json.item;
  assert.deepEqual(raw(dir).templates, [t]);
  r = cli(dir, "list");
  assert.equal(r.json.store.templates.length, 1);
  assert.equal(r.json.store.teams.length, 1);
  r = cli(dir, "resolve", "@dev 버튼", JSON.stringify(["lead-x"]));
  assert.equal(r.json.kind, "template");
  assert.equal(r.json.task, "버튼");
  assert.equal(r.json.template.id, t.id);
  r = cli(dir, "resolve", "@lead-x 안녕", JSON.stringify(["lead-x"]));
  assert.deepEqual(r.json, { kind: "leader", name: "lead-x", text: "안녕" });
  r = cli(dir, "resolve", "@squad");
  assert.equal(r.json.error, "할 일을 함께 적어 주세요");
  r = cli(dir, "choices", "@", JSON.stringify(["lead-x"]));
  assert.deepEqual(r.json.choices.map((c) => c.name), ["lead-x", "dev", "squad"]);
  r = cli(dir, "choices", "s");
  assert.deepEqual(r.json.choices.map((c) => c.name), ["squad"]);
  r = cli(dir, "team-delete", team.id);
  assert.equal(r.json.ok, true);
  assert.deepEqual(r.json.store.teams, []);
  r = cli(dir, "template-delete", t.id);
  assert.equal(r.json.ok, true);
  assert.deepEqual(raw(dir).templates, []);
});
test("CLI: 검증 오류·잘못된 JSON·깨진 파일은 exit 0과 {error}, 사용법 오류는 exit 2", () => {
  const dir = tmp();
  let r = cli(dir, "template-save", JSON.stringify(good({ effort: "ultra" })));
  assert.equal(r.status, 0);
  assert.equal(r.json.ok, false);
  assert.match(r.json.error, /effort/);
  r = cli(dir, "template-save", "{not json");
  assert.equal(r.status, 0);
  assert.equal(r.json.ok, false);
  assert.ok(r.json.error);
  r = cli(dir, "resolve", "@x y", "{bad");
  assert.equal(r.status, 0);
  assert.ok(r.json.error);
  r = cli(dir, "template-delete", "tpl-00000000");
  assert.equal(r.status, 0);
  assert.match(r.json.error, /찾을 수 없습니다/);
  assert.equal(fs.existsSync(file(dir)), false);
  fs.writeFileSync(file(dir), "{broken");
  r = cli(dir, "list");
  assert.equal(r.status, 0);
  assert.match(r.json.error, /agents\.json/);
  r = cli(dir, "resolve", "@dev x");
  assert.equal(r.status, 0);
  assert.equal(r.json.kind, "none");
  assert.match(r.json.storeError, /agents\.json/);
  assert.equal(fs.readFileSync(file(dir), "utf8"), "{broken");
  for (const args of [[], ["nope"], ["template-save"], ["team-delete"], ["resolve"], ["choices"]]) {
    r = cli(dir, ...args);
    assert.equal(r.status, 2, args.join(" "));
    assert.equal(r.out, "");
    assert.match(r.err, /usage/);
  }
});
