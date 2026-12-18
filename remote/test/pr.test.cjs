"use strict";
// PR review on the phone (#324): the phone's {t:"pr"} -> phonePr (fake gh, git and hc) -> prFrames -> the phone's prPart, plus the pure parsers.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const bridge = require("../bridge/bridge.cjs");
const chat_ = () => import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);

const DIFF = [
  "diff --git a/src/a.js b/src/a.js",
  "index 111..222 100644",
  "--- a/src/a.js",
  "+++ b/src/a.js",
  "@@ -1,3 +1,4 @@ function a() {",
  " keep",
  "-old",
  "+new",
  "+more",
  "diff --git a/img/logo.png b/img/logo.png",
  "new file mode 100644",
  "index 000..333",
  "Binary files /dev/null and b/img/logo.png differ",
  "diff --git a/gone.txt b/gone.txt",
  "deleted file mode 100644",
  "--- a/gone.txt",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-bye",
  'diff --git "a/docs/\\355\\225\\234.md" "b/docs/\\355\\225\\234.md"',
  '--- "a/docs/\\355\\225\\234.md"',
  '+++ "b/docs/\\355\\225\\234.md"',
  "@@ -1 +1 @@",
  "-x",
  "+y",
  "",
].join("\n");

const VIEW = {
  number: 12, title: "Add\u0007 things", state: "OPEN", isDraft: false, url: "https://github.com/o/r/pull/12", headRefName: "feature/x", baseRefName: "main",
  additions: 4, deletions: 3, changedFiles: 4, mergeable: "MERGEABLE",
  statusCheckRollup: [
    { __typename: "CheckRun", name: "test (macos)", status: "COMPLETED", conclusion: "FAILURE" },
    { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "CheckRun", name: "build", status: "IN_PROGRESS", conclusion: "" },
    { __typename: "CheckRun", name: "docs", status: "COMPLETED", conclusion: "SKIPPED" },
    { __typename: "StatusContext", context: "ci/legacy", state: "ERROR" },
  ],
  files: [{ path: "src/a.js", additions: 2, deletions: 1 }, { path: "img/logo.png", additions: 0, deletions: 0 }, { path: "gone.txt", additions: 0, deletions: 1 }, { path: "docs/한.md", additions: 1, deletions: 1 }],
};

test("prRepoOf: GitHub remotes and links -> owner/repo, anything else -> ''", () => {
  for (const u of ["https://github.com/o/r.git", "https://github.com/o/r", "git@github.com:o/r.git", "ssh://git@github.com/o/r.git", "https://x@github.com/o/r.git\n", "https://github.com/o/r/pull/3"])
    assert.equal(bridge.prRepoOf(u), "o/r", u);
  assert.equal(bridge.prRepoOf("https://github.com/o/my.repo.git"), "o/my.repo");
  for (const u of ["https://gitlab.com/o/r.git", "/local/path", "https://github.com/o/..", "", null, "https://github.com/o r/x"]) assert.equal(bridge.prRepoOf(u), "", String(u));
});

test("splitDiff: per file, header out, quoted paths decoded, counts kept, caps cut on whole lines", () => {
  const { files, full } = bridge.splitDiff(DIFF);
  assert.equal(full, false);
  assert.deepEqual(files.map((f) => f.path), ["src/a.js", "img/logo.png", "gone.txt", "docs/한.md"]);
  assert.equal(files[0].patch, "@@ -1,3 +1,4 @@ function a() {\n keep\n-old\n+new\n+more");
  assert.deepEqual([files[0].add, files[0].del, files[0].cut], [2, 1, false]);
  assert.match(files[1].patch, /^new file mode 100644\nBinary files/);
  assert.equal(files[2].patch, "deleted file mode 100644\n@@ -1 +0,0 @@\n-bye");
  // per-file cap: the first file stops inside its hunk, the others still come
  const small = bridge.splitDiff(DIFF, { fileMax: 40 });
  assert.equal(small.files[0].cut, true);
  assert.ok(Buffer.byteLength(small.files[0].patch) <= 40);
  assert.equal(small.full, false);
  assert.equal(small.files[0].add, 2, "counts cover the whole file even when its text is cut");
  // total cap: later files come with an empty patch, cut
  const tot = bridge.splitDiff(DIFF, { totalMax: 60 });
  assert.equal(tot.full, true);
  assert.equal(tot.files.at(-1).patch, "");
  assert.equal(tot.files.at(-1).cut, true);
  assert.deepEqual(bridge.splitDiff("").files, []);
});

test("checkSummary: CheckRun and StatusContext, failing names unique", () => {
  const c = bridge.checkSummary(VIEW.statusCheckRollup);
  assert.deepEqual(c, { pass: 1, fail: 2, run: 1, skip: 1, total: 5, failed: ["test (macos)", "ci/legacy"] });
  assert.deepEqual(bridge.checkSummary(null), { pass: 0, fail: 0, run: 0, skip: 0, total: 0, failed: [] });
  assert.equal(bridge.checkSummary([{ status: "COMPLETED", conclusion: "CANCELLED", name: "x" }]).fail, 1);
  assert.equal(bridge.checkSummary([{ __typename: "StatusContext", context: "p", state: "PENDING" }]).run, 1);
});

test("prSummary / prFiles: fields checked; gh's list joined with the diff", () => {
  const p = bridge.prSummary({ ...VIEW, url: "javascript:alert(1)", state: "WEIRD", mergeable: "?" });
  assert.equal(p.title, "Add things");
  assert.equal(p.url, "");
  assert.equal(p.state, "");
  assert.equal(p.mergeable, "UNKNOWN");
  const { files, full } = bridge.splitDiff(DIFF);
  const out = bridge.prFiles([...VIEW.files, { path: "lost.txt", additions: 5, deletions: 0 }], files.filter((f) => f.path !== "gone.txt").concat({ path: "extra.js", patch: "+z", add: 1, del: 0, cut: false }), full);
  assert.deepEqual(out.map((f) => f.path), ["src/a.js", "img/logo.png", "gone.txt", "docs/한.md", "lost.txt", "extra.js"]);
  assert.equal(out[2].patch, "");
  assert.equal(out[2].cut, false, "no patch without a capped diff: nothing was cut");
  assert.equal(bridge.prFiles([{ path: "a", additions: 1, deletions: 0 }], [], true)[0].cut, true);
});

test("prFrames: under the frame size, pr only in frame 0; an error is one frame", () => {
  const big = "+" + "x".repeat(30 * 1024);
  const files = Array.from({ length: 10 }, (_, i) => ({ path: `f${i}`, add: 1, del: 0, patch: big, cut: false }));
  const fr = bridge.prFrames("id1", { ok: true, pr: { number: 1 }, files }, 100 * 1024);
  assert.ok(fr.length >= 4);
  for (const f of fr) assert.ok(Buffer.byteLength(JSON.stringify(f)) <= 100 * 1024);
  assert.deepEqual(fr.map((f) => f.i), fr.map((_, i) => i));
  assert.ok(fr.every((f) => f.parts === fr.length && f.t === "pr" && f.id === "id1" && f.ok));
  assert.ok(fr[0].pr && !fr[1].pr);
  assert.equal(fr.flatMap((f) => f.files).length, 10);
  assert.deepEqual(bridge.prFrames("e", { ok: false, msg: "없음" }), [{ t: "pr", id: "e", ok: false, msg: "없음" }]);
  assert.equal(bridge.prFrames("z", { ok: true, pr: {}, files: [] }).length, 1);
});

test("ghFail: Korean lines, stderr never passed through", () => {
  assert.match(bridge.ghFail({ code: "ENOENT" }, ""), /gh를 찾지/);
  assert.match(bridge.ghFail({ killed: true, signal: "SIGTERM" }, ""), /늦습니다/);
  assert.match(bridge.ghFail({ code: 1 }, "To get started with GitHub CLI, please run:  gh auth login"), /로그인/);
  assert.match(bridge.ghFail({ code: 1 }, "GraphQL: Could not resolve to a PullRequest with the number of 99."), /찾지 못했습니다/);
  assert.equal(bridge.ghFail({ code: 1 }, "secret-account something odd"), "PR을 읽지 못했습니다");
});

const fakes = (o = {}) => {
  const calls = [];
  const gh = async (args) => {
    calls.push(["gh", ...args]);
    if (args[1] === "view") return o.view ?? { err: null, stdout: JSON.stringify(VIEW), stderr: "" };
    return o.diff ?? { err: null, stdout: DIFF, stderr: "" };
  };
  const git = async (args) => { calls.push(["git", ...args]); return o.git ?? { err: null, stdout: "git@github.com:o/r.git\n", stderr: "" }; };
  const run = async (args) => { calls.push(["hc", ...args]); return { code: 0, stdout: JSON.stringify({ terminals: o.terms ?? [{ address: "t12", name: "lead-a", cwd: "/w/r" }] }), stderr: "" }; };
  return { calls, gh, git, run };
};
const state = () => { const s = new bridge.State(); s.last.set("lead-a", { terminal: "t12" }); return s; };

test("phonePr: repo given -> gh view + diff with no shell words, files joined", async () => {
  const f = fakes();
  const r = await bridge.phonePr({ n: 12, repo: "o/r" }, state(), f);
  assert.equal(r.ok, true);
  assert.equal(r.pr.repo, "o/r");
  assert.equal(r.pr.number, 12);
  assert.deepEqual(r.pr.checks.failed, ["test (macos)", "ci/legacy"]);
  assert.equal(r.files.length, 4);
  assert.deepEqual(f.calls.map((c) => c.slice(0, 3)), [["gh", "pr", "view"], ["gh", "pr", "diff"]]);
  assert.deepEqual(f.calls[1], ["gh", "pr", "diff", "12", "-R", "o/r", "--color", "never"]);
});

test("phonePr: no repo -> the leader's terminal cwd -> git remote; refusals", async () => {
  const f = fakes();
  const r = await bridge.phonePr({ n: 12, agent: "lead-a" }, state(), f);
  assert.equal(r.ok, true);
  assert.equal(r.pr.repo, "o/r");
  assert.deepEqual(f.calls.find((c) => c[0] === "git"), ["git", "-C", "/w/r", "remote", "get-url", "origin"]);
  assert.equal((await bridge.phonePr({ n: 12, agent: "lead-a" }, state(), fakes({ terms: [] }))).msg, "이 워커의 저장소를 알 수 없습니다");
  assert.equal((await bridge.phonePr({ n: 12, agent: "lead-a" }, state(), fakes({ git: { err: new Error("x"), stdout: "", stderr: "" } }))).ok, false);
  assert.equal((await bridge.phonePr({ n: 12, agent: "lead-a" }, state(), fakes({ terms: [{ address: "t12", cwd: "relative" }] }))).ok, false);
  for (const n of [0, -1, 1.5, "x", null, 1e8]) assert.equal((await bridge.phonePr({ n, repo: "o/r" }, state(), fakes())).msg, "PR 번호가 올바르지 않습니다", String(n));
  for (const repo of ["o", "o/r;rm", "../x", "o/..", "-o/r x"]) assert.equal((await bridge.phonePr({ n: 1, repo }, state(), fakes())).ok, false, repo);
  const none = fakes(); await bridge.phonePr({ n: 1, repo: "o/r x" }, state(), none);
  assert.equal(none.calls.length, 0, "a bad repo never reaches gh");
});

test("phonePr: gh failures -> Korean; a failed diff keeps the header", async () => {
  const v = await bridge.phonePr({ n: 9, repo: "o/r" }, state(), fakes({ view: { err: { code: 1 }, stdout: "", stderr: "HTTP 404: Not Found" } }));
  assert.deepEqual(v, { ok: false, msg: "PR을 찾지 못했습니다" });
  const d = await bridge.phonePr({ n: 9, repo: "o/r" }, state(), fakes({ diff: { err: { code: 1 }, stdout: "", stderr: "HTTP 406: diff too large" } }));
  assert.equal(d.ok, true);
  assert.match(d.pr.nodiff, /너무 커서/);
  assert.ok(d.files.every((f) => f.patch === "" && f.cut === false));
  const over = await bridge.phonePr({ n: 9, repo: "o/r" }, state(), fakes({ diff: { err: { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }, stdout: DIFF.slice(0, 120), stderr: "" } }));
  assert.equal(over.ok, true);
  assert.equal(over.pr.nodiff, undefined);
  assert.equal(over.files.find((f) => f.path === "gone.txt").cut, true, "a file the overflow dropped counts as cut");
});

test("launchEnv passes HERDR_GH", () => {
  assert.equal(bridge.launchEnv({ PATH: "/p", HERDR_GH: "/x/gh" }, "/h").HERDR_GH, "/x/gh");
  assert.equal(bridge.launchEnv({ PATH: "/p" }, "/h").HERDR_GH, undefined);
});

test("chat prChipRefs: a coordinator card opens its PR in its room's repo, or shows no chip", async () => {
  const { prChipRefs } = await chat_();
  const card = "**#404 데스크 수정(PR #407)을 병합했고** 이슈 #411, #410";
  assert.deepEqual(prChipRefs(card, "xowjd913/agent-mods", ""), [{ repo: "xowjd913/agent-mods", n: 407 }]);
  assert.deepEqual(prChipRefs(card, "", ""), [], "no repo and no leader to ask: no chip");
  assert.deepEqual(prChipRefs(card, "", "lead-a"), [{ repo: "", n: 407 }], "a leader card asks its checkout");
  assert.deepEqual(prChipRefs("https://github.com/o/r/pull/9 와 PR #407", "", ""), [{ repo: "o/r", n: 9 }]);
});

test("chat prRefs: links and bare PR #N, deduped, capped", async () => {
  const { prRefs, prChipLabel } = await chat_();
  assert.deepEqual(prRefs("https://github.com/o/r/pull/12 and PR #12, PR#7, pr #8", "o/r"), [{ repo: "o/r", n: 12 }, { repo: "o/r", n: 7 }, { repo: "o/r", n: 8 }]);
  assert.deepEqual(prRefs("see PR #5", ""), [{ repo: "", n: 5 }]);
  assert.deepEqual(prRefs("PR #5", "bad repo"), [{ repo: "", n: 5 }]);
  assert.deepEqual(prRefs("issue #5, #6, xPR #7, https://github.com/o/r/issues/3"), []);
  assert.equal(prRefs("PR #1 PR #2 PR #3 PR #4", "o/r").length, 4);
  assert.equal(prRefs(Array.from({ length: 12 }, (_, i) => `PR #${i + 1}`).join(" "), "o/r").length, 10);
  // a list after "PR": every #N is a PR, the (#N) after each is its issue
  const card = "- PR: #1463(#1452), #1464(#1453), #1465 (#1454), #1466(#1455), 모두 담당자 지정\n- 링크: https://github.com/o/r/pull/1463\n이슈 #1452";
  assert.deepEqual(prRefs(card, "o/r").map((x) => x.n), [1463, 1464, 1465, 1466]);
  assert.deepEqual(prRefs("PRs #3, #4 및 #5와 #6 그리고 이슈 #7", "o/r").map((x) => x.n), [3, 4, 5, 6]);
  assert.deepEqual(prRefs("PR #3 고침, 이슈 #7", "o/r").map((x) => x.n), [3]);
  assert.deepEqual(prRefs("https://github.com/a/b/pull/3 then PR #3 (other repo)", "o/r"), [{ repo: "a/b", n: 3 }, { repo: "o/r", n: 3 }]);
  assert.equal(prChipLabel([{ n: 1 }], { n: 1 }), "PR 보기");
  assert.equal(prChipLabel([{ n: 1 }, { n: 2 }], { n: 2 }), "PR #2 보기");
});

test("bridge frames -> chat prPart: any order, re-checked fields", async () => {
  const { prPart } = await chat_();
  const f = fakes();
  const r = await bridge.phonePr({ n: 12, repo: "o/r" }, state(), f);
  const frames = bridge.prFrames("q", { ...r, files: Array.from({ length: 12 }, (_, i) => ({ ...r.files[0], path: `p${i}`, patch: "+".repeat(30000) })) });
  assert.ok(frames.length > 1);
  const acc = {};
  let out = null;
  for (const fr of [...frames].reverse()) { assert.equal(out, null); out = prPart(acc, JSON.parse(JSON.stringify(fr))); }
  assert.equal(out.ok, true);
  assert.equal(out.files.length, 12);
  assert.equal(out.pr.number, 12);
  assert.equal(out.pr.checks.fail, 2);
  assert.deepEqual(prPart({}, { t: "pr", id: "q", ok: false, msg: "PR을 찾지 못했습니다" }), { ok: false, msg: "PR을 찾지 못했습니다" });
  assert.equal(prPart({}, { ok: true, i: 3, parts: 2, files: [] }).ok, false);
  const bad = prPart({}, { ok: true, i: 0, parts: 1, pr: { title: 5, url: "javascript:x", state: "X", checks: { failed: [1, "a"] } }, files: [{ path: 3 }, { path: "ok", patch: 1 }] });
  assert.deepEqual([bad.pr.title, bad.pr.url, bad.pr.state, bad.pr.checks.failed, bad.files], ["", "", "", ["a"], [{ path: "ok", add: 0, del: 0, patch: "", cut: false }]]);
});

test("chat labels and diff rows", async () => {
  const { prStateLabel, mergeLabel, prChecksText, diffRows } = await chat_();
  assert.equal(prStateLabel({ state: "OPEN" }).text, "열림");
  assert.equal(prStateLabel({ state: "OPEN", draft: true }).text, "초안");
  assert.equal(prStateLabel({ state: "MERGED" }).text, "병합됨");
  assert.equal(prStateLabel({ state: "CLOSED" }).text, "닫힘");
  assert.equal(mergeLabel({ state: "OPEN", mergeable: "CONFLICTING" }), "충돌 있음");
  assert.equal(mergeLabel({ state: "OPEN", mergeable: "UNKNOWN" }), "병합 여부 확인 중");
  assert.equal(mergeLabel({ state: "MERGED", mergeable: "MERGEABLE" }), "");
  assert.deepEqual(prChecksText({ total: 0 }), { cls: "none", text: "CI 없음" });
  assert.deepEqual(prChecksText({ pass: 1, fail: 2, run: 1, skip: 1, total: 5 }), { cls: "bad", text: "CI 실패 2/5 · 진행 1" });
  assert.deepEqual(prChecksText({ pass: 2, fail: 0, run: 1, skip: 0, total: 3 }), { cls: "run", text: "CI 진행 중 · 통과 2/3" });
  assert.deepEqual(prChecksText({ pass: 3, fail: 0, run: 0, skip: 1, total: 4 }), { cls: "ok", text: "CI 통과 3/4 · 건너뜀 1" });
  assert.deepEqual(diffRows("@@ -1 +1 @@\n ctx\n-a\n+b\n\\ No newline at end of file\nnew file mode 100644\n").map((x) => x.cls), ["hunk", "ctx", "del", "add", "meta", "meta", "ctx"]);
  assert.deepEqual(diffRows(""), []);
});

// ---- 머지 from the phone -------------------------------------------------------------------------------------------------------
const SHA = "a".repeat(40);
const mergeFakes = (o = {}) => {
  const calls = [];
  const gh = async (args, opt) => {
    calls.push({ args, cwd: opt?.cwd });
    if (args[1] === "view") return o.view ?? { err: null, stdout: JSON.stringify({ state: "OPEN", isDraft: false, mergeable: "MERGEABLE", headRefOid: SHA, baseRefName: "main", ...(o.pr ?? {}) }), stderr: "" };
    return o.merge ?? { err: null, stdout: "", stderr: "" };
  };
  return { calls, gh };
};

test("phonePrMerge: re-reads the PR, merges with --merge on the shown head commit, outside any checkout", async () => {
  const f = mergeFakes();
  const cheers = [];
  const r = await bridge.phonePrMerge({ n: 12, repo: "o/r", sha: SHA }, { gh: f.gh, locks: new Set(), cheer: (...a) => cheers.push(a) });
  assert.deepEqual(r, { ok: true, merged: true, msg: "PR #12을 main에 머지했습니다" });
  assert.deepEqual(cheers, [["o/r", 12]], "#482: a merge from the phone puts 🎉 on the worker's report");
  assert.deepEqual(f.calls[1].args, ["pr", "merge", "12", "-R", "o/r", "--merge", "--match-head-commit", SHA]);
  assert.ok(f.calls.every((c) => c.cwd && !c.cwd.includes("herdr-mods")));
  assert.ok(!f.calls[1].args.includes("--delete-branch") && !f.calls[1].args.includes("--admin"));
});

test("phonePrMerge: refusals never reach gh pr merge", async () => {
  const cases = [
    [{ pr: { headRefOid: "b".repeat(40) } }, "PR에 새 커밋이 올라왔습니다. 다시 읽고 확인해 주세요"],
    [{ pr: { state: "MERGED" } }, "이미 머지된 PR입니다"],
    [{ pr: { state: "CLOSED" } }, "열려 있는 PR이 아닙니다"],
    [{ pr: { isDraft: true } }, "초안 PR은 머지하지 않습니다"],
    [{ pr: { mergeable: "CONFLICTING" } }, "충돌이 있어 머지할 수 없습니다"],
    [{ pr: { mergeable: "UNKNOWN" } }, "GitHub가 아직 머지 가능 여부를 계산 중입니다. 잠시 뒤에 다시 해 주세요"],
    [{ view: { err: { code: 1 }, stdout: "", stderr: "HTTP 404: Not Found" } }, "PR을 찾지 못했습니다"],
  ];
  for (const [o, msg] of cases) {
    const f = mergeFakes(o);
    const r = await bridge.phonePrMerge({ n: 12, repo: "o/r", sha: SHA }, { gh: f.gh, locks: new Set(), cheer: () => {} });
    assert.equal(r.msg, msg); assert.equal(r.ok, false);
    assert.ok(!f.calls.some((c) => c.args[1] === "merge"), msg);
  }
  for (const m of [{ n: 0, repo: "o/r", sha: SHA }, { n: 1, repo: "o/..", sha: SHA }, { n: 1, repo: "o/r;x", sha: SHA }, { n: 1, repo: "o/r", sha: "abc" }, { n: 1, repo: "o/r" }]) {
    const f = mergeFakes();
    assert.equal((await bridge.phonePrMerge(m, { gh: f.gh, locks: new Set(), cheer: () => {} })).ok, false, JSON.stringify(m));
    assert.equal(f.calls.length, 0);
  }
  // one merge per PR at a time
  const locks = new Set(["o/r#12"]), f = mergeFakes();
  assert.equal((await bridge.phonePrMerge({ n: 12, repo: "o/r", sha: SHA }, { gh: f.gh, locks, cheer: () => {} })).msg, "이 PR을 머지하는 중입니다");
  // gh merge failures -> Korean, and the lock is given back
  const fl = new Set();
  const g = mergeFakes({ merge: { err: { code: 1 }, stdout: "", stderr: "GraphQL: Required status check \"ci\" is expected. (mergePullRequest)" } });
  assert.equal((await bridge.phonePrMerge({ n: 12, repo: "o/r", sha: SHA }, { gh: g.gh, locks: fl, cheer: () => {} })).msg, "브랜치 보호 규칙(필수 CI나 리뷰) 때문에 머지되지 않았습니다");
  assert.equal(fl.size, 0);
  assert.equal(bridge.mergeFail({ code: 1 }, "Head branch was modified. Review and try the merge again."), "PR에 새 커밋이 올라왔습니다. 다시 읽고 확인해 주세요");
  assert.equal(bridge.mergeFail({ code: 1 }, "something else"), "머지하지 못했습니다");
});

test("phone 머지: shown only for an open mergeable PR with its head commit; the question warns about CI", async () => {
  const { canMerge, mergeAsk, prPart } = await chat_();
  const p = { state: "OPEN", draft: false, mergeable: "MERGEABLE", sha: SHA, repo: "o/r", number: 12, base: "main", checks: { fail: 0, run: 0, failed: [] } };
  assert.equal(canMerge(p), true);
  for (const x of [{ state: "MERGED" }, { draft: true }, { mergeable: "CONFLICTING" }, { mergeable: "UNKNOWN" }, { sha: "" }, { repo: "" }]) assert.equal(canMerge({ ...p, ...x }), false, JSON.stringify(x));
  assert.equal(mergeAsk(p), "o/r PR #12을 main에 머지할까요?\n머지 커밋으로 합치고 브랜치는 남겨 둡니다.");
  assert.match(mergeAsk({ ...p, checks: { fail: 1, run: 2, failed: ["test"] } }), /CI 실패 1건 \(test\)이 있습니다\.\nCI 2건이 아직 진행 중입니다\./);
  // the head commit survives the bridge -> phone frames
  const frames = bridge.prFrames("q", { ok: true, pr: bridge.prSummary({ ...VIEW, headRefOid: SHA }), files: [] });
  const got = prPart({}, JSON.parse(JSON.stringify(frames[0])));
  assert.equal(got.pr.sha, SHA);
  assert.equal(bridge.prSummary({ ...VIEW, headRefOid: "zz" }).sha, "");
});
