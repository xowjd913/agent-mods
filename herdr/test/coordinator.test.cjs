// The coordinator model (coordinator.cjs): the "coordinator" preset, the hub labels a `/coordinator` terminal takes, and worker reports sent with `hc send`
// becoming the worker's report lines.
require("./helpers/po-home.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");
const P = require("../mods/inbox/profile.cjs");
const C = require("../mods/inbox/coordinator.cjs");
const PR = require("../mods/inbox/prompts.cjs");
const HOOK = require("../mods/inbox/po-hook.cjs");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "coord-"));
const NAMES = { labelRole: "role", hubRole: "coordinator", hubIdLabel: "coordinator" };

function coordProfile() {
  const f = path.join(tmp(), "profile.json");
  fs.writeFileSync(f, JSON.stringify({ preset: "coordinator" }));
  return f;
}

test("coordinator preset: dev-* workers with role=worker, role=coordinator hubs, no arrange script", () => {
  const p = P.loadProfile({ HERDR_INBOX_PROFILE: coordProfile(), HOME: os.tmpdir() });
  assert.equal(p.preset, "coordinator");
  assert.ok(p.agentName.test("dev-12-login-fix"));
  assert.ok(p.agentName.test("dev-12-login-fix-r2"));
  assert.ok(!p.agentName.test("lead-x"));
  assert.equal(p.agentRole, "worker");
  assert.equal(p.hubRole, "coordinator");
  assert.equal(p.hubIdLabel, "coordinator");
  assert.equal(p.agentTitlePrefix, "개발 · ");
  assert.equal(p.arrangeScript, "");
});

test("no profile file: the coordinator preset when the /coordinator skill is installed, else po", () => {
  const home = tmp();
  const env = { HOME: home, HERDR_INBOX_DIR: path.join(home, "inbox") };
  assert.equal(P.explainPreset({}, false, env).preset, "po");
  const skill = path.join(home, ".claude", "skills", "coordinator", "SKILL.md");
  fs.mkdirSync(path.dirname(skill), { recursive: true });
  fs.writeFileSync(skill, "x");
  assert.deepEqual(P.explainPreset({}, false, env), { preset: "coordinator", why: "skill" });
  assert.equal(P.explainPreset({ preset: "po" }, true, env).preset, "po"); // a file that names its preset wins
});

test("start line: /coordinator when the skill exists, else the bundled coordinator rules", () => {
  const ctx = (has) => ({ home: "/h", modDir: "/m", exists: (p) => has && p === "/h/.claude/skills/coordinator/SKILL.md" });
  assert.deepEqual(PR.resolveMediatorLine({ preset: "coordinator" }, ctx(true)), { line: "/coordinator", slash: true });
  const r = PR.resolveMediatorLine({ preset: "coordinator" }, ctx(false));
  assert.equal(r.slash, false);
  assert.match(r.line, /\/m\/rules\/coordinator\.md/);
  assert.ok(fs.existsSync(path.join(__dirname, "..", "mods", "inbox", "rules", "coordinator.md")));
});

test("workerReport: the report format's first line and fields", () => {
  const opt = { unwrap: I.unwrapTags, isAgent: (n) => /^dev-/.test(n) };
  const text = '<hc from="t1ab dev-12-login">\n[dev-12-login] 완료\n브랜치: feature/12-login\nSHA: abc1234\nPR: https://github.com/o/r/pull/7.\n검증: node --test 통과\n</hc>';
  assert.deepEqual(C.workerReport(text, opt), { name: "dev-12-login", terminal: "t1ab", kind: "done", title: "[dev-12-login] 완료", body: "브랜치: feature/12-login\nSHA: abc1234\nPR: https://github.com/o/r/pull/7.\n검증: node --test 통과", link: "https://github.com/o/r/pull/7" });
  const q = C.workerReport('<hc from="t2 dev-3-x">[dev-3-x] 질문\n질문: 어느 쪽?</hc>', opt);
  assert.equal(q.kind, "decision");
  assert.equal(q.link, "");
  assert.equal(C.workerReport('<hc from="t2 dev-3-x">[dev-3-x] 막힘\n막힘: 권한</hc>', opt).kind, "stop");
  assert.equal(C.workerReport('<hc from="t2 dev-3-x">[dev-3-x] 리뷰 반영\nSHA: 1</hc>', opt).kind, "other");
  assert.equal(C.workerReport('<hc from="t2 dev-3-x">그냥 한 말</hc>', opt), null); // not the format
  assert.equal(C.workerReport('<hc from="t2 lead-x">[lead-x] 완료</hc>', opt), null); // not a worker
  assert.equal(C.workerReport('<hc from="t2">[dev-3-x] 완료</hc>', opt), null); // an unnamed sender
  assert.equal(C.workerReport("[dev-3-x] 완료", opt), null); // typed by the person, not sent by hc
  assert.equal(C.workerReport('<hc from="t2 dev-3-x">[dev-3-x] 완료했다는 말</hc>', opt), null);
});

test("coordinatorPlan: a new repository gets its folder name; a resume takes the older coordinator's id", () => {
  const valid = (id) => /^[a-z0-9-]{1,40}$/.test(id);
  const repoOf = (c) => (c.startsWith("/r/app") ? "/r/app" : c.startsWith("/r/web") ? "/r/web" : "");
  const base = { me: "t9", cwd: "/r/app", repo: "/r/app", repoOf, names: NAMES, valid };
  assert.deepEqual(C.coordinatorPlan({ ...base, terms: [] }), { id: "app", channel: "", old: [] });
  const old = { address: "t1", cwd: "/r/app", labels: { role: "coordinator", coordinator: "app-main" } };
  assert.deepEqual(C.coordinatorPlan({ ...base, terms: [old, { address: "t9", cwd: "/r/app", labels: {} }] }), { id: "app-main", channel: "", old: ["t1"] });
  const other = { address: "t2", cwd: "/r/web", labels: { role: "coordinator", coordinator: "app" } }; // another repository took the name
  assert.deepEqual(C.coordinatorPlan({ ...base, terms: [other] }), { id: "app-2", channel: "", old: [] });
  assert.equal(C.coordinatorPlan({ ...base, cwd: "/x/My Repo!", repo: "", terms: [] }).id, "my-repo");
});

test("claimCoordinator: labels only an unlabelled terminal, and clears the older coordinator's hub labels", () => {
  I.setNames({ ...I.DEFAULT_NAMES, hubRole: "coordinator", hubIdLabel: "coordinator" });
  try {
    const runs = [];
    const terms = { terminals: [{ address: "t1", cwd: "/r/app/sub", labels: { role: "coordinator", coordinator: "app" } }, { address: "t9", cwd: "/r/app", labels: {} }] };
    const plan = C.claimCoordinator({ me: "t9", terminal: { labels: {} }, cwd: "/r/app", I, names: NAMES, json: () => terms, run: (a) => runs.push(a), repoOf: () => "/r/app", channels: [] });
    assert.deepEqual(plan, { id: "app", channel: "", old: ["t1"] });
    assert.deepEqual(runs, [["label", "t9", "role=coordinator", "coordinator=app"], ["label", "t1", "role=", "coordinator="]]);
    assert.equal(C.claimCoordinator({ me: "t9", terminal: { labels: { role: "coordinator" } }, cwd: "/r/app", I, names: NAMES, json: () => terms, run: () => assert.fail("no label") }), null);
    assert.equal(C.claimCoordinator({ me: "t9", terminal: { labels: {} }, I, names: NAMES, json: () => { throw new Error("no hc"); }, run: () => {} }), null);
  } finally { I.setNames(null); }
});

test("#411 coordinatorPlan: the mediator keeps its labels, only older coordinators are cleared, a deleted channel's id is never taken", () => {
  const valid = (id) => /^[a-z0-9-]{1,40}$/.test(id);
  const repoOf = (c) => (c.startsWith("/r/herdr-mods") ? "/r/herdr-mods" : "");
  const base = { me: "t9", cwd: "/r/herdr-mods", repo: "/r/herdr-mods", repoOf, names: NAMES, valid };
  const channels = [{ id: "herdr-mods", name: "herdr-mods", po: "herdr-mods", deleted: true }, { id: "ch-new", name: "Herdr 마개조", po: "ch-new" }];
  const mediator = { address: "t2", cwd: "/r/herdr-mods", labels: { role: "coordinator", coordinator: "ch-new", channel: "ch-new" } };
  const oldCoord = { address: "t1", cwd: "/r/herdr-mods", labels: { role: "coordinator", coordinator: "herdr-mods" } };
  // an older coordinator on the deleted id beside the channel's mediator: a fresh id, only the coordinator cleared
  assert.deepEqual(C.coordinatorPlan({ ...base, terms: [mediator, oldCoord], channels }), { id: "herdr-mods-2", channel: "", old: ["t1"] });
  // nobody runs: still not the deleted id, nor the channel's room
  assert.deepEqual(C.coordinatorPlan({ ...base, terms: [], channels }), { id: "herdr-mods-2", channel: "", old: [] });
  // the next handoff carries the coordinator's own room over, the mediator untouched
  const coord2 = { address: "t3", cwd: "/r/herdr-mods", labels: { role: "coordinator", coordinator: "herdr-mods-2" } };
  const later = [...channels, { id: "herdr-mods-2", name: "herdr-mods-2", po: "herdr-mods-2" }];
  assert.deepEqual(C.coordinatorPlan({ ...base, terms: [mediator, coord2], channels: later }), { id: "herdr-mods-2", channel: "", old: ["t3"] });
});

test("#410 claimCoordinator: reads hub labels with hc get (hc ls prints none), so the older coordinator is cleared and the id carried over", () => {
  I.setNames({ ...I.DEFAULT_NAMES, hubRole: "coordinator", hubIdLabel: "coordinator" });
  try {
    const runs = [], calls = [];
    const labels = { t1: { role: "coordinator", coordinator: "devnotes" }, t5: { role: "coordinator", coordinator: "other" } };
    const json = (a) => {
      calls.push(a.join(" "));
      if (a[0] === "ls") return { terminals: [{ address: "t1", cwd: "/r/devnotes" }, { address: "t5", cwd: "/r/other" }, { address: "t9", cwd: "/r/devnotes" }] };
      return { address: a[1], labels: labels[a[1]] };
    };
    const repoOf = (c) => c;
    const plan = C.claimCoordinator({ me: "t9", terminal: { labels: {} }, cwd: "/r/devnotes", I, names: NAMES, json, run: (a) => runs.push(a), repoOf, channels: [] });
    assert.equal(calls[0], "ls --json --label role=coordinator");
    assert.deepEqual(plan, { id: "devnotes", channel: "", old: ["t1"] });
    assert.deepEqual(runs, [["label", "t9", "role=coordinator", "coordinator=devnotes"], ["label", "t1", "role=", "coordinator="]]);
    assert.ok(!calls.includes("get t5 --json")); // another repository is not read
  } finally { I.setNames(null); }
});

test("#411 coordinatorPlan: with no older coordinator, the folder's own channel without a running hub is taken again (no -3, -4 ...)", () => {
  const valid = (id) => /^[a-z0-9-]{1,40}$/.test(id);
  const base = { me: "t9", cwd: "/r/herdr-mods", repo: "/r/herdr-mods", repoOf: (c) => c, names: NAMES, valid };
  const channels = [{ id: "herdr-mods", name: "herdr-mods", po: "herdr-mods", deleted: true }, { id: "herdr-mods-2", name: "herdr-mods-2", po: "herdr-mods-2" }];
  assert.equal(C.coordinatorPlan({ ...base, terms: [], channels }).id, "herdr-mods-2");
  const running = { address: "t4", cwd: "/r/elsewhere", labels: { role: "coordinator", coordinator: "herdr-mods-2" } };
  assert.equal(C.coordinatorPlan({ ...base, terms: [running], channels }).id, "herdr-mods-3"); // its hub runs: a fresh one
  assert.equal(C.coordinatorPlan({ ...base, terms: [], channels: [{ ...channels[1], deleted: true }, channels[0]] }).id, "herdr-mods-3"); // deleted: never again
});

test("#433 coordinatorPlan: the next session in a folder takes its own room again (no folder merge needed); a different-work room of the folder is never taken", () => {
  const valid = (id) => /^[a-z0-9-]{1,40}$/.test(id);
  const base = { me: "t9", cwd: "/r/herdr-mods", repo: "/r/herdr-mods", repoOf: (c) => c, names: NAMES, valid };
  assert.equal(C.coordinatorPlan({ ...base, terms: [], channels: [] }).id, "herdr-mods", "a room with no channel record (older data) continues");
  const prev = { address: "t1", cwd: "/r/herdr-mods", labels: { role: "coordinator", coordinator: "herdr-mods-2" } };
  assert.equal(C.coordinatorPlan({ ...base, terms: [prev], channels: [] }).id, "herdr-mods-2", "a handoff carries the running room over");
  const other = [{ id: "ch-aonfzv3lf", name: "Herdr 마개조", po: "ch-aonfzv3lf" }];
  assert.equal(C.coordinatorPlan({ ...base, terms: [], channels: other }).id, "herdr-mods", "a channel of the same folder is not taken");
});

test("#411 claimCoordinator: a hub whose labels cannot be read is left out, so a mediator is never cleared", () => {
  I.setNames({ ...I.DEFAULT_NAMES, hubRole: "coordinator", hubIdLabel: "coordinator" });
  try {
    const runs = [];
    const json = (a) => {
      if (a[0] === "ls") return { terminals: [{ address: "t2", cwd: "/r/herdr-mods" }, { address: "t1", cwd: "/r/herdr-mods" }] };
      if (a[1] === "t2") throw new Error("timeout");
      return { address: a[1], labels: { role: "coordinator", coordinator: "herdr-mods-2" } };
    };
    const plan = C.claimCoordinator({ me: "t9", terminal: { labels: {} }, cwd: "/r/herdr-mods", I, names: NAMES, json, run: (a) => runs.push(a), repoOf: (c) => c, channels: [] });
    assert.deepEqual(plan.old, ["t1"]);
    assert.ok(!runs.some((a) => a[1] === "t2"));
  } finally { I.setNames(null); }
});

test("po-hook: /coordinator labels the terminal, and a worker report becomes the worker's card that a newer report closes", () => {
  const d = tmp();
  const env = { HC_TERMINAL_ID: "t9", HERDR_INBOX_PROFILE: coordProfile() };
  const prev = process.env.HERDR_INBOX_DIR;
  process.env.HERDR_INBOX_DIR = d;
  try {
    let labels = {};
    const get = () => ({ address: "t9", name: "", labels });
    const claim = (o) => { assert.equal(o.me, "t9"); labels = { role: "coordinator", coordinator: "app" }; return { id: "app" }; };
    const at = (n) => Date.UTC(2026, 0, 1, 9, n);
    const r = HOOK.run(env, { hook_event_name: "UserPromptSubmit", prompt: "/coordinator resume", prompt_id: "p1", cwd: "/r/app" }, I, get, at(0), null, claim);
    assert.equal(r.file, path.join(d, "po", "app.jsonl"));
    const send = (text, n) => HOOK.run(env, { hook_event_name: "UserPromptSubmit", prompt: text, prompt_id: `p${n}` }, I, get, at(n), null, () => assert.fail("already labelled"));
    send('<hc from="t3 dev-12-login">\n[dev-12-login] 질문\n브랜치: feature/12-login\n질문: A안과 B안 중 어느 쪽?\n</hc>', 1);
    let s = I.summarize("dev-12-login", fs.readFileSync(path.join(d, "dev-12-login.jsonl"), "utf8"));
    assert.equal(s.open?.kind, "decision");
    assert.equal(s.po, "app");
    assert.equal(s.terminal, "t3");
    send('<hc from="t3 dev-12-login">\n[dev-12-login] 완료\nPR: https://github.com/o/r/pull/7\n검증: 통과\n</hc>', 2);
    s = I.summarize("dev-12-login", fs.readFileSync(path.join(d, "dev-12-login.jsonl"), "utf8"));
    assert.equal(s.open, null);
    assert.equal(s.last.kind, "done");
    assert.equal(s.last.link, "https://github.com/o/r/pull/7");
    send('<hc from="t3 dev-12-login">그냥 한 말</hc>', 3); // not a report: only the coordinator's file has it
    assert.equal(fs.readFileSync(path.join(d, "dev-12-login.jsonl"), "utf8").trim().split("\n").length, 3);
    assert.equal(fs.readFileSync(path.join(d, "po", "app.jsonl"), "utf8").trim().split("\n").length, 4);
  } finally { if (prev === undefined) delete process.env.HERDR_INBOX_DIR; else process.env.HERDR_INBOX_DIR = prev; I.setNames(null); }
});

test("workerReport: a send without the <hc> wrapper counts only for a live worker's bracket name", () => {
  const opt = { unwrap: I.unwrapTags, isAgent: (n) => /^dev-/.test(n), lookup: (n) => (n === "dev-0-x" ? "t1p5" : "") };
  const r = C.workerReport("[dev-0-x] 완료\nPR: https://github.com/o/r/pull/1", opt);
  assert.equal(r.terminal, "t1p5");
  assert.equal(r.bare, true);
  assert.equal(r.kind, "done");
  assert.equal(C.workerReport("[dev-9-gone] 완료", opt), null); // no live terminal of that name
  assert.equal(C.workerReport("[lead-x] 완료", opt), null);
  assert.equal(C.wrapReport("[dev-0-x] 완료", r), '<hc from="t1p5 dev-0-x">\n[dev-0-x] 완료\n</hc>');
});

test("po-hook: a bare worker report is wrapped in the coordinator's file and still becomes the worker's card", () => {
  const d = tmp();
  const env = { HC_TERMINAL_ID: "t9", HERDR_INBOX_PROFILE: coordProfile() };
  const prev = process.env.HERDR_INBOX_DIR;
  process.env.HERDR_INBOX_DIR = d;
  try {
    const get = (id) => (id === "dev-0-x" ? { address: "t1p5", name: "dev-0-x", parent: "t9", labels: { role: "worker" } } : { address: "t9", name: "", labels: { role: "coordinator", coordinator: "app" } });
    HOOK.run(env, { hook_event_name: "UserPromptSubmit", prompt: "[dev-0-x] 질문\n질문: 어느 쪽?", prompt_id: "p1" }, I, get, Date.UTC(2026, 0, 1), null, () => null);
    const hub = JSON.parse(fs.readFileSync(path.join(d, "po", "app.jsonl"), "utf8").trim());
    assert.equal(I.hcSender(hub.text), "dev-0-x");
    const s = I.summarize("dev-0-x", fs.readFileSync(path.join(d, "dev-0-x.jsonl"), "utf8"));
    assert.equal(s.open?.kind, "decision");
    assert.equal(s.terminal, "t1p5");
  } finally { if (prev === undefined) delete process.env.HERDR_INBOX_DIR; else process.env.HERDR_INBOX_DIR = prev; I.setNames(null); }
});

test("workerReport: a bare long report inside <pasted_content> still counts", () => {
  const opt = { unwrap: I.unwrapTags, isAgent: (n) => /^dev-/.test(n), lookup: (n) => (n === "dev-0-x" ? "t1p5" : "") };
  const r = C.workerReport('<pasted_content id="2fb7">\n[dev-0-x] 완료\nPR: https://github.com/o/r/pull/1\n</pasted_content>', opt);
  assert.equal(r?.kind, "done");
  assert.equal(r.link, "https://github.com/o/r/pull/1");
});

test("workerReport: the card body is one short line per field", () => {
  const opt = { unwrap: I.unwrapTags, isAgent: (n) => /^dev-/.test(n) };
  const long = "가".repeat(300);
  const r = C.workerReport(`<hc from="t1 dev-1-x">[dev-1-x] 막힘\n\n브랜치: b\n검증: ${long}\n막힘: ${long}\n</hc>`, opt);
  const lines = r.body.split("\n");
  assert.equal(lines[0], "브랜치: b");
  assert.equal([...lines[1]].length, 100);
  assert.ok(lines[1].endsWith("…"));
  assert.equal([...lines[2]].length, 240);
});

test("Remote Control name: a coordinator is titled 코디네이터 · <folder> (원격 연결 켜기 and 새로 시작), also without the coordinator preset (no PO name)", () => {
  I.setNames({ ...I.DEFAULT_NAMES, preset: "coordinator", hubRole: "coordinator", hubIdLabel: "coordinator" });
  try {
    assert.equal(I.remoteCmd("/Volumes/SSD/herdr-mods"), "/remote-control 코디네이터 · herdr-mods");
    assert.equal(I.remoteCmd(""), "/remote-control 코디네이터");
    assert.match(I.restartClaudeLine({ cwd: "/Users/me/herdr-mods", remote: true }), / --remote-control '코디네이터 · herdr-mods'$/);
  } finally { I.setNames(null); }
  assert.equal(I.remoteCmd("/x/y"), "/remote-control 코디네이터 · y");
  assert.equal(I.rcName("/x/y"), "코디네이터 · y");
});

test("coordinator reply card: title, ## or - **라벨** sections, option lines left to the choice card, PR links; plain chat stays plain", () => {
  const c = I.poCardText("**#132 정리**\n- **상태**\n  - 워커 없음 https://github.com/o/r/pull/12\n- **막힌 점**: 재현 로그 없음\n\n먼저 정할 것\n1안: A\n2안: B\n추천: 1안, 이유\n## 다음\n- 골라 주세요");
  assert.equal(c.title, "#132 정리");
  assert.equal(c.body, "## 상태\n- 워커 없음 https://github.com/o/r/pull/12\n## 막힌 점\n재현 로그 없음\n\n먼저 정할 것\n## 다음\n- 골라 주세요");
  assert.deepEqual(c.links, ["https://github.com/o/r/pull/12"]);
  assert.equal(I.poCardText("그냥 답입니다.\n- 하나"), null);
  I.setNames({ ...I.DEFAULT_NAMES, preset: "coordinator", hubRole: "coordinator", hubIdLabel: "coordinator" });
  try {
    const say = (text) => I.parsePoLines(JSON.stringify({ ts: new Date().toISOString(), kind: "say", text }))[0];
    const card = say("**정리**\n- **상태**\n  - 워커 없음 `x`").card;
    assert.deepEqual(card.parts.map((p) => p.t), ["h", "prose"]);
    assert.match(card.parts[1].html, /<li>워커 없음 <code>x<\/code><\/li>/);
    assert.equal(say("그냥 답").card, undefined);
  } finally { I.setNames(null); }
  assert.equal(I.parsePoLines(JSON.stringify({ ts: new Date().toISOString(), kind: "say", text: "**정리**\n## 상태" }))[0].card, undefined); // PO preset: unchanged
});

test("coordinator card links: #N and a bare sha go to the room's GitHub repo, not inside code or existing links", () => {
  assert.equal(I.githubRepoOf("git@github.com:xowjd913/agent-mods.git"), "xowjd913/agent-mods");
  assert.equal(I.githubRepoOf("https://gitlab.com/a/b"), "");
  assert.equal(I.linkRefsMd("#198·#200, 69dabd1, `#5` [#7](https://x)", "o/r"),
    "[#198](https://github.com/o/r/issues/198)·[#200](https://github.com/o/r/issues/200), [69dabd1](https://github.com/o/r/commit/69dabd1), `#5` [#7](https://x)");
  assert.equal(I.linkRefsHtml('<li>#198 <code>#5</code> <a href="u">#7</a></li>', "o/r"), '<li><a href="https://github.com/o/r/issues/198">#198</a> <code>#5</code> <a href="u">#7</a></li>');
  assert.equal(I.linkRefsMd("#1", ""), "#1");
});

test("보관함: deleting an archived room's channel hides the room from the 보관함 (its tombstone), even with no channel record before", () => {
  const tabs = [{ id: "publisher", label: "publisher", archived: true, off: true }, { id: "keep", archived: true, off: true }];
  const r = I.updateChannel([], "publisher", { deleted: true }, { name: "publisher", po: "publisher", space: null });
  assert.ok(r.channels.some((c) => c.po === "publisher" && c.deleted));
  assert.deepEqual(I.keptRooms(tabs, r.channels).map((x) => x.id), ["keep"]);
  assert.deepEqual(I.keptRooms([{ id: "publisher", archived: true, off: false }], r.channels).map((x) => x.id), []); // a running coordinator does not bring it back (#391)
});

test("account groups: channels under the Claude account their coordinator uses, flat with one account, and the file the phone reads", () => {
  const accts = [{ id: null, label: "기본 계정", dir: "/h/.claude", selected: false }, { id: "b", label: "개인", dir: "/h/.claude-accounts/b", selected: true }];
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  const of = { a: "개인", b: "기본 계정", c: null, d: "옛 계정" };
  assert.deepEqual(I.acctGroups(rows, (r) => of[r.id], accts).map((g) => [g.label, g.rows.map((r) => r.id)]), [["기본 계정", ["b"]], ["개인", ["a", "c"]], ["옛 계정", ["d"]]], "unknown goes to the selected account, an unlisted label last");
  assert.equal(I.acctGroups(rows, () => null, accts.slice(0, 1)), null);
  assert.equal(I.acctGroups(rows, () => null, []), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chacct-"));
  assert.deepEqual(I.writeChanAccts(dir, { order: ["기본 계정", "개인"], by: { a: "개인", "bad id!": "x", b: 3 } }), { order: ["기본 계정", "개인"], by: { a: "개인" } });
  assert.deepEqual(I.readChanAccts(dir), { order: ["기본 계정", "개인"], by: { a: "개인" } });
  I.writeChanAccts(dir, { order: ["기본 계정"], by: {} });
  assert.equal(fs.existsSync(path.join(dir, I.CHAN_ACCT_FILE)), false, "one account: no grouping, no file");
  const src = (f) => fs.readFileSync(path.join(__dirname, "..", "mods", "inbox", f), "utf8");
  const body = (s) => s.slice(s.indexOf("function acctGroups("), s.indexOf("\n}\n", s.indexOf("function acctGroups(")));
  assert.equal(body(src("main.js")), body(src("inbox.cjs")), "the desk and the helper group the same way");
});

test("account of an off room: the config folder of its last session's transcript, and the login mail the settings list shows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roomcfg-"));
  fs.mkdirSync(path.join(dir, I.PO_SESSION_DIR), { recursive: true });
  fs.writeFileSync(path.join(dir, I.PO_SESSION_DIR, "a.json"), JSON.stringify({ sid: "s", path: "/Users/me/.claude-accounts/acct-1/projects/-p-x/s.jsonl" }));
  fs.writeFileSync(path.join(dir, I.PO_SESSION_DIR, "b.json"), JSON.stringify({ sid: "s", path: "/Users/me/.claude/projects/-p-y/s.jsonl" }));
  assert.deepEqual(I.roomConfigDirs(dir), { a: "/Users/me/.claude-accounts/acct-1", b: "/Users/me/.claude" });
  const CA = require("../claude-account/claude-account.cjs");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cahome-"));
  fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "me@example.com" } }));
  assert.equal(CA.emailOf({ home, env: {} }, null), "me@example.com");
  assert.equal(CA.emailOf({ home, env: {} }, path.join(home, "nope")), null);
});

test("new channel: the Claude account picked in the dialog is kept on the channel (default or an account id), anything else is dropped", () => {
  assert.equal(I.createChannel([], { name: "a", account: "default" }).channel.account, "default");
  assert.equal(I.createChannel([], { name: "a", account: "acct-1" }).channel.account, "acct-1");
  assert.equal("account" in I.createChannel([], { name: "a", account: "../x" }).channel, false);
  assert.equal("account" in I.createChannel([], { name: "a" }).channel, false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chadd-"));
  assert.equal(I.addChannelFile(dir, { name: "b", account: "default" }).channel.account, "default");
  assert.equal(I.cleanChannels(JSON.parse(fs.readFileSync(path.join(dir, "channels.json"), "utf8"))).find((c) => c.name === "b").account, "default");
});

test("worker start: its first prompt opens its record once, so it shows as a thread under the message from the start; ✅ 완료 after its done report", () => {
  const d = tmp();
  const env = { HC_TERMINAL_ID: "t5", HERDR_INBOX_PROFILE: coordProfile() };
  const prev = process.env.HERDR_INBOX_DIR;
  process.env.HERDR_INBOX_DIR = d;
  try {
    const terms = { t5: { address: "t5", name: "dev-7-dot", parent: "t1", labels: { role: "worker", session: "개발 · #7 표시점" } }, t1: { address: "t1", name: "", labels: { role: "coordinator", coordinator: "app" } } };
    const get = (id) => terms[id] ?? null;
    const at = (n) => Date.UTC(2026, 0, 1, 9, n);
    const r = HOOK.run(env, { hook_event_name: "UserPromptSubmit", prompt: '<hc from="t1 ">\n#7 새 아이템 표시점을 고쳐 줘\n브랜치: feature/7-dot\n</hc>', prompt_id: "p1" }, I, get, at(1), null);
    assert.equal(r, null);
    const file = path.join(d, "dev-7-dot.jsonl");
    const first = JSON.parse(fs.readFileSync(file, "utf8").trim());
    assert.deepEqual([first.kind, first.po, first.terminal, first.title], ["start", "app", "t5", "개발 · #7 표시점"]);
    assert.match(first.body, /새 아이템 표시점/);
    HOOK.run(env, { hook_event_name: "Stop", last_assistant_message: "고쳤습니다" }, I, get, at(5), null);
    assert.equal(fs.readFileSync(file, "utf8").trim().split("\n").length, 1);
    assert.equal(fs.existsSync(path.join(d, "po", "app.jsonl")), false);
    threads();
  } finally { if (prev === undefined) delete process.env.HERDR_INBOX_DIR; else process.env.HERDR_INBOX_DIR = prev; I.setNames(null); }
});
function threads() { // the coordinator preset is loaded (the hook run above)
  const rep = (ms, kind) => ({ key: `l|dev-7-dot|${ms}|${kind}`, who: "l:dev-7-dot", ms, ts: String(ms), leader: "dev-7-dot", it: { kind, ms, ts: String(ms), title: kind } });
  const msg = { key: "me|10|개발 진행하자", who: "me", id: "10-", ms: 10, at: 10, text: "개발 진행하자", to: "", kind: "chat", status: "sent" };
  const late = 10 + 2 * 60 * 60 * 1000; // a worker the coordinator started long after the message still lands there
  const own = (list) => I.msgThreads(list).find((t) => t.key === "lead:dev-7-dot"); // #382: the worker's own thread, the message is its origin
  let th = own([msg, rep(late, "start")]);
  assert.deepEqual([th.items.length, th.holds.includes("dev-7-dot"), th.origin === msg], [1, true, true]);
  assert.equal(I.msgStatus(th, { working: new Set(["dev-7-dot"]) }), "work");
  th = own([msg, rep(late, "start"), rep(late + 5, "done")]);
  assert.equal(I.msgStatus(th, { working: new Set() }), "done");
}

test("hc's exit notice is a system line (no bubble of the person), a replacement worker keeps its predecessor's thread, a report's fields read as a list", () => {
  const exit = "<hc>t1pn dev-1487-new-item-dot-r2 exited (exit 127). Last lines:\nenv: claude: No such file or directory\nRead: hc read t1pn</hc>";
  assert.equal(I.hcExitNotice(exit), "⚠️ 터미널 종료: dev-1487-new-item-dot-r2 (exit 127, 실행 파일을 찾지 못해 시작하지 못함)");
  assert.equal(I.hcExitNotice("그냥 한 말"), "");
  const tl = I.timeline("app", [], [{ me: true, ms: 5, ts: "5", text: exit, pid: "p1" }], [], [], 10);
  assert.deepEqual(tl.map((e) => [e.who, e.sys ?? false]), [["sep", true]]);
  assert.equal(I.successorOf("dev-7-dot", new Set(["dev-7-dot-r2", "dev-7-dot-r3", "dev-70"])), "dev-7-dot-r3");
  assert.equal(I.successorOf("dev-7-dot", new Set(["dev-8"])), "");
  const rep = (lead, ms, kind) => ({ key: `l|${lead}|${ms}|${kind}`, who: `l:${lead}`, ms, ts: String(ms), leader: lead, it: { kind, ms, ts: String(ms), title: kind } });
  const msg = { key: "me|10|a", who: "me", id: "10-", ms: 10, at: 10, text: "a", to: "", kind: "chat", status: "sent" };
  const ths = I.msgThreads([msg, rep("dev-7-dot", 20, "say"), { ...msg, key: "me|30|b", id: "30-", ms: 30, at: 30, text: "b" }, rep("dev-7-dot-r2", 40, "start")]);
  assert.equal(ths[0].items.length, 3);
  assert.equal(I.msgReplyTo(ths[0], new Set(["dev-7-dot-r2"])), "dev-7-dot-r2");
  assert.equal(I.reportMd("브랜치: feature/7\n인수인계:\n/x/y.md\nPR: https://github.com/o/r/pull/1"), "- **브랜치** feature/7\n- **인수인계**\n  - /x/y.md\n- **PR** https://github.com/o/r/pull/1");
});

test("thread list: worker threads only, open ones (🔄 / 🙋) apart from resolved ones, newest first, the search filters", () => {
  const rep = (lead, ms, kind, body = "") => ({ key: `l|${lead}|${ms}|${kind}`, who: `l:${lead}`, ms, ts: String(ms), leader: lead, it: { kind, ms, ts: String(ms), title: `[${lead}] ${kind}`, body } });
  const me = (ms, text) => ({ key: `me|${ms}|${text}`, who: "me", id: `${ms}-`, ms, at: ms, text, to: "", kind: "chat", status: "sent" });
  const po = (ms, text) => ({ key: `po|${ms}|${text}`, who: "po", ms, text });
  const ths = I.msgThreads([me(10, "개발 진행하자"), rep("lead-a", 20, "start", "- 작업: 표시점"), po(25, "알겠습니다"), me(30, "다른 일"), rep("lead-b", 40, "start"), rep("lead-b", 50, "done", "PR: 열림")]);
  const l = I.threadList(ths, { working: new Set(["lead-a"]) });
  assert.deepEqual(l.open.map((r) => [r.lead, r.status, r.title, r.summary]), [["lead-a", "work", "개발 진행하자", "작업: 표시점"]]);
  assert.deepEqual(l.done.map((r) => [r.lead, r.status, r.summary]), [["lead-b", "done", "PR: 열림"]]);
  assert.equal(I.threadList(ths, {}, "표시점").done.length + I.threadList(ths, {}, "표시점").open.length, 1);
});

test("thread list: resolved rows are capped at 20 until 더 보기, a search word shows every match", () => {
  const done = Array.from({ length: 25 }, (_, i) => ({ key: `k${i}` }));
  assert.equal(I.threadDoneShown(done).length, I.THREAD_DONE_MAX);
  assert.equal(I.threadDoneShown(done, true).length, 25);
  assert.equal(I.threadDoneShown(done, false, "k24").length, 25);
  assert.equal(I.threadDoneShown(done.slice(0, 5)).length, 5);
  assert.equal(I.threadDoneShown(done.slice(0, 20)).length, 20);
  assert.equal(I.threadDoneShown(done.slice(0, 21)).length, 20);
  assert.equal(I.threadDoneShown(done, false, "  ").length, 20);
  assert.deepEqual(I.threadDoneShown(done)[19], done[19]);
});

test("markdown in a card: a bold line of its own is a section head, **bold** inside a line is never raw stars (desk and phone)", async () => {
  const text = "# 워크트리 정리\n## 핵심\n- 지금은 둘 다 됩니다\n\n**방법 두 가지**\n\n## 워크트리에서 바로\n- 이 방법은 **빠르지만** 브랜치가 남습니다";
  const c = I.poCardText(text);
  assert.match(c.body, /^## 방법 두 가지$/m);
  const parts = I.toParts(I.parseBody(c.body));
  assert.deepEqual(parts.filter((p) => p.t === "h").map((p) => p.text), ["핵심", "방법 두 가지", "워크트리에서 바로"]);
  assert.ok(parts.every((p) => !String(p.html).includes("**")), JSON.stringify(parts));
  assert.match(parts[parts.length - 1].html, /<strong>빠르지만<\/strong>/);
  const P = await import("../../remote/pwa/chat.js");
  assert.match(P.poCardText(text).body, /^## 방법 두 가지$/m);
});

test("the typed /coordinator resume handoff is a system line, other typed commands stay the person's bubble", () => {
  assert.equal(I.handoffNotice(" /coordinator resume\n"), "다른 코디네이터에게 인수인계합니다");
  assert.equal(I.handoffNotice("/coordinator"), "");
  const tl = I.timeline("app", [], [{ me: true, ms: 5, ts: "5", text: "/coordinator resume", pid: "p1" }], [], [], 10);
  assert.deepEqual(tl.map((e) => [e.who, e.sys ?? false, e.text]), [["sep", true, "다른 코디네이터에게 인수인계합니다"]]);
  const other = I.timeline("app", [], [{ me: true, ms: 5, ts: "5", text: "/clear", pid: "p2" }], [], [], 10);
  assert.deepEqual(other.map((e) => e.who), ["me"]);
});
