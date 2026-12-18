// herdr/mods/inbox/prompts.cjs + 공개 대화 모드(#297) 테스트: node --test herdr/test/prompts.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const P = require("../mods/inbox/prompts.cjs");
const { compileProfile, explainPreset } = require("../mods/inbox/profile.cjs");
const W = require("../tools/inbox-write.cjs");

const ctx = (have = []) => ({ home: "/h", modDir: "/m", exists: (p) => have.includes(p) });
const SKILL = "/h/.claude/skills/po/SKILL.md";
const LEADER_SH = "/h/.claude/skills/leader/leader-start.sh";
// Windows에서 path.resolve가 드라이브 문자와 \\ 를 붙이므로 기대값도 같은 식으로 만든다.
const readLine = (...p) => `Read ${path.resolve(...p)} and follow it as your role rules.`;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("코디네이터: 슬래시 값은 그대로 보낸다", () => {
  assert.deepEqual(P.resolveMediatorLine({ promptMediator: "/mine" }, ctx()), { line: "/mine", slash: true });
});
test("코디네이터: 파일 경로 값은 읽기 줄이 되고 워커 규칙이 덧붙는다", () => {
  const r = P.resolveMediatorLine({ promptMediator: "~/rules/med.md" }, ctx());
  assert.equal(r.slash, false);
  assert.ok(r.line.startsWith(readLine("/h/rules/med.md")));
  assert.match(r.line, new RegExp(`put this line in its first message: ${esc(readLine("/m/rules/leader.md"))}`));
});
test("코디네이터: 비어 있으면 사설 스킬이 있을 때 /PO", () => {
  assert.deepEqual(P.resolveMediatorLine({}, ctx([SKILL])), { line: "/PO", slash: true });
});
test("코디네이터: 비어 있고 스킬이 없으면 번들 규칙 줄", () => {
  const r = P.resolveMediatorLine({}, ctx());
  assert.equal(r.slash, false);
  assert.ok(r.line.startsWith(readLine("/m/rules/mediator.md")));
});
test("워커: 사설 스크립트가 있으면 private", () => {
  assert.deepEqual(P.resolveLeaderRule({}, ctx([LEADER_SH])), { kind: "private" });
});
test("워커: 없으면 번들 leader.md 줄, 값이 있으면 그 값", () => {
  assert.deepEqual(P.resolveLeaderRule({}, ctx()), { kind: "line", line: readLine("/m/rules/leader.md") });
  assert.deepEqual(P.resolveLeaderRule({ promptLeader: "/lead" }, ctx([LEADER_SH])), { kind: "line", line: "/lead" });
  assert.deepEqual(P.resolveLeaderRule({ promptLeader: "~/l.md" }, ctx()), { kind: "line", line: readLine("/h/l.md") });
});
test("프로필: prompts.* 컴파일", () => {
  const ok = compileProfile({ prompts: { mediator: "/PO", leader: "~/l.md" } });
  assert.equal(ok.promptMediator, "/PO");
  assert.equal(ok.promptLeader, "~/l.md");
});
test("explainPreset: 프로필 파일도 팀 스크립트도 없으면 po/builtin", () => {
  const r = explainPreset(null, false, { HOME: os.tmpdir() + "/no-home-xyz", USERPROFILE: os.tmpdir() + "/no-home-xyz" });
  assert.equal(r.preset, "po");
  assert.equal(r.why, "builtin");
});
test("inbox-write: 워커 say(--hub 없음)는 자기 받은함 파일에 channel과 함께 쓴다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iw-say-"));
  const hc = (id) => (id === "t5" ? { name: "lead-x", labels: { channel: "chan-a" } } : null);
  const r = W.run(["say", "--terminal", "t5", "--body", "안녕"], { HERDR_INBOX_DIR: dir }, hc);
  assert.equal(r.code, 0, r.err);
  const rec = JSON.parse(fs.readFileSync(path.join(dir, "lead-x.jsonl"), "utf8").trim());
  assert.equal(rec.kind, "say");
  assert.equal(rec.leader, "lead-x");
  assert.equal(rec.channel, "chan-a");
});
test("inbox-write: report 줄에도 channel이 실린다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iw-rep-"));
  const hc = (id) => (id === "t5" ? { name: "lead-x", labels: { channel: "chan-a" } } : null);
  const r = W.run(["report", "--kind", "start", "--terminal", "t5", "--title", "[lead-x] 시작", "--body", "b", "--no-label"], { HERDR_INBOX_DIR: dir }, hc);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "lead-x.jsonl"), "utf8").trim()).channel, "chan-a");
});
test("install BUNDLE: inbox 모드에 inbox-write.cjs가 들어 있다", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "install.cjs"), "utf8");
  assert.match(src, /inbox: \[CLAUDE_ACCOUNT, \["tools\/inbox-write\.cjs", "inbox-write\.cjs"\][,\]]/);
});

// 코디네이터의 에이전트 CLI(agent-cli.json coordinator)에 따른 시작 줄
const kctx = (kind, have = []) => ({ home: "/h", modDir: "/m", exists: (p) => have.includes(p), kind, env: {} });
test("코디네이터 CLI: Codex는 스킬이 있으면 $coordinator, Antigravity는 스킬 폴더 중 하나에 스킬이 있으면 /coordinator", () => {
  assert.deepEqual(P.resolveMediatorLine({ preset: "coordinator" }, kctx("codex", [path.join("/h", ".codex", "skills", "coordinator", "SKILL.md")])), { line: "$coordinator", slash: true });
  assert.deepEqual(P.resolveMediatorLine({ preset: "coordinator" }, kctx("codex", [path.join("/h", ".agents", "skills", "coordinator", "SKILL.md")])), { line: "$coordinator", slash: true });
  assert.deepEqual(P.resolveMediatorLine({ preset: "coordinator" }, { ...kctx("codex", ["/c/skills/coordinator/SKILL.md".replace(/\//g, path.sep)]), env: { CODEX_HOME: path.join("/c") } }), { line: "$coordinator", slash: true });
  for (const d of [".gemini/antigravity-cli/skills", ".gemini/skills", ".gemini/config/skills", ".agents/skills"]) {
    assert.deepEqual(P.resolveMediatorLine({ preset: "coordinator" }, kctx("antigravity", [path.join("/h", d, "coordinator", "SKILL.md")])), { line: "/coordinator", slash: true }, d);
  }
  assert.deepEqual(P.resolveMediatorLine({ preset: "coordinator" }, kctx("antigravity", [path.join("/h", ".gemini", "commands", "coordinator.toml")])).slash, false, "예전 Gemini 명령 파일은 더 보지 않는다");
});
test("코디네이터 CLI: 스킬이 없으면 CLI와 상관없이 같은 규칙 파일 줄, Claude 스킬 파일만으로는 Codex에 $coordinator를 보내지 않는다", () => {
  const claudeSkill = "/h/.claude/skills/coordinator/SKILL.md";
  for (const kind of ["codex", "antigravity"]) {
    const r = P.resolveMediatorLine({ preset: "coordinator" }, kctx(kind, [claudeSkill]));
    assert.deepEqual(r, { line: readLine("/m/rules/coordinator.md"), slash: false }, kind);
  }
  assert.deepEqual(P.resolveMediatorLine({ preset: "coordinator" }, kctx("claude", [claudeSkill])), { line: "/coordinator", slash: true });
});
test("코디네이터 CLI: /PO 사설 스킬은 Claude 것이라 Codex·Antigravity는 번들 규칙 줄, 직접 적은 /명령은 Codex에서 $명령", () => {
  assert.ok(P.resolveMediatorLine({}, kctx("codex", [SKILL])).line.startsWith(readLine("/m/rules/mediator.md")));
  assert.deepEqual(P.resolveMediatorLine({ promptMediator: "/coordinator" }, kctx("codex")), { line: "$coordinator", slash: true });
  assert.deepEqual(P.resolveMediatorLine({ promptMediator: "/coordinator" }, kctx("antigravity")), { line: "/coordinator", slash: true });
  assert.deepEqual(P.resolveMediatorLine({}, kctx("nobody", [SKILL])), { line: "/PO", slash: true }, "an unknown kind is Claude");
});
