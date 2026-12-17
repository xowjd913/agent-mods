// #226: neutral inline pills in a chat message (chatPills): leader names, commit shas, branches, file paths, terminal ids and versions are set as
// inline code spans (the view's gray box); with the thread's repo known, #N / repo#N / owner/repo#N become links to the GitHub issue or PR
// (GitHub sends /issues/N on to the PR) and shas link to the commit; with no repo they stay plain; URLs stay as written. Nothing is tinted (no highlight_range, R18).
// The look in the app is NOT verified here (no app run).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const pills = (s, o) => { const r = I.chatPills(s, o); return r.spans.map((x) => [x.kind, r.s.slice(x.start, x.end)]); };

test("#226 chatPills: each kind is found, set in code, and spans point at the visible token in the new text", () => {
  const src = "lead-x 가 t1kt 에서 feature/226-po-removal 의 392a500ae 를 올림 (#431), herdr/mods/inbox/main.js:7381 수정, v1.2.3-rc.1";
  const r = I.chatPills(src, { names: ["lead-x"] });
  assert.equal(r.s, "`🤖 lead-x` 가 `t1kt` 에서 `feature/226-po-removal` 의 `392a500ae` 를 올림 (#431), `herdr/mods/inbox/main.js:7381` 수정, `v1.2.3-rc.1`");
  assert.deepEqual(pills(src, { names: ["lead-x"] }), [
    ["mention", "lead-x"], ["term", "t1kt"], ["branch", "feature/226-po-removal"], ["sha", "392a500ae"], ["issue", "#431"],
    ["path", "herdr/mods/inbox/main.js:7381"], ["version", "v1.2.3-rc.1"]]);
});

test("#226 chatPills: with the repo known, #N links to its issue/PR and a sha links to its commit", () => {
  const r = I.chatPills("#12 and 392a500ae", { repo: "o/r" });
  assert.equal(r.s, "[#12](https://github.com/o/r/issues/12) and [`392a500ae`](https://github.com/o/r/commit/392a500ae)");
  assert.deepEqual(r.spans.map((x) => [x.kind, r.s.slice(x.start, x.end)]), [["issue", "#12"], ["sha", "392a500ae"]]);
  const c = I.chatPills("`392a500ae`", { repo: "o/r" });
  assert.equal(c.s, "[`392a500ae`](https://github.com/o/r/commit/392a500ae)");
});

test("#226 chatPills: URLs and links stay exactly as written (GitHub issue / PR / commit URLs are not shortened)", () => {
  for (const s of ["PR https://github.com/o/r/pull/228 and https://github.com/o/r/commit/0123456789abcdef0123456789abcdef01234567.", "https://example.com/a/b#5", "[문서](https://example.com/v1.2)", "<https://github.com/o/r/issues/7>", "[이슈](https://github.com/o/r/issues/7)"])
    assert.deepEqual(I.chatPills(s, { repo: "o/r" }), { s, spans: [] }, s);
});

test("#226 chatPills: the code-span pill of mentionPills stays; a file link gets a code label; code tokens stay in place", () => {
  const m = I.chatPills(I.mentionPills("@lead-x 봐", ["lead-x"]));
  assert.equal(m.s, "`🤖 lead-x` 봐");
  assert.deepEqual(m.spans.map((x) => [x.kind, m.s.slice(x.start, x.end)]), [["mention", "🤖 lead-x"]]);
  const p = I.chatPills("[main.js](file:///a/main.js) 와 `feature/x-y` 와 `v2.0` 와 [`b.js`](file:///a/b.js)");
  assert.equal(p.s, "[`main.js`](file:///a/main.js) 와 `feature/x-y` 와 `v2.0` 와 [`b.js`](file:///a/b.js)");
  assert.deepEqual(p.spans.map((x) => [x.kind, p.s.slice(x.start, x.end)]), [["path", "main.js"], ["branch", "feature/x-y"], ["version", "v2.0"], ["path", "b.js"]]);
});

test("#226 chatPills: no pills on ordinary words, numbers, fences or other code", () => {
  for (const s of ["deadbeef 1234567 a#5 &#123; and/or e.g. x.v1.2 vX t12 lead-nobody", "```\n#12 392a500ae feature/x\n```", "`npm run build` 와 `#12 쓰기`"])
    assert.deepEqual(I.chatPills(s, { names: ["lead-x"] }).spans, [], s);
  assert.equal(I.chatPills("```\n#12\n```\n#12").spans.length, 1, "after the fence closes, text is read again");
  assert.deepEqual(I.chatPills(undefined), { s: "", spans: [] });
});

test("#226 chatPills: spans are UTF-16 offsets (text before a token may hold emoji and Korean)", () => {
  const r = I.chatPills("😀 한글 #9");
  assert.equal(r.s.slice(r.spans[0].start, r.spans[0].end), "#9");
});

test("#226 pillRepo: the most linked repo", () => {
  assert.equal(I.pillRepo(["https://github.com/o/r/pull/1", "https://github.com/a/b/issues/2", "https://github.com/o/r/issues/3", null, "x"]), "o/r");
  assert.equal(I.pillRepo([]), "");
  assert.equal(I.PILL_TINT, undefined);
  assert.equal(I.pillTint, undefined);
});

test("#226 source: md() runs chatPills on every block and paints nothing (no highlight_range, no tNow)", () => {
  const md = MAIN.slice(MAIN.indexOf("  md(id, src) {"), MAIN.indexOf("  mdFolded(id, src, t) {"));
  assert.match(md, /const p = this\.pillsOf\(wellFormed\(s0\), pillOpt\);/);
  assert.doesNotMatch(MAIN, /highlight_range|pillTint|PILL_TINT|PILL_ALPHA|this\.tNow/);
});

test("#226 a line with a stray backtick gets no new code span (it could pair with the stray one)", () => {
  const r = I.chatPills("see feature/a-b and t1ab `oops", { names: ["lead-x"] });
  assert.equal(r.s, "see feature/a-b and t1ab `oops");
  assert.deepEqual(r.spans, []);
});

test("#235 chatPills: repo#N and owner/repo#N link; an unknown repo name and no repo leave text plain", () => {
  const o = { repo: "o/agent-mods", repos: ["o/agent-mods", "x/other"] };
  const r = I.chatPills("PR #236 병합, agent-mods#12, other#3, a/b#4, unknown#5, C#7", o);
  assert.equal(r.s, "PR [#236](https://github.com/o/agent-mods/issues/236) 병합, [agent-mods#12](https://github.com/o/agent-mods/issues/12), [other#3](https://github.com/x/other/issues/3), [a/b#4](https://github.com/a/b/issues/4), unknown#5, C#7");
  assert.deepEqual(r.spans.map((x) => [x.kind, r.s.slice(x.start, x.end)]), [["issue", "#236"], ["issue", "agent-mods#12"], ["issue", "other#3"], ["issue", "a/b#4"]]);
  const n = I.chatPills("PR #236 와 agent-mods#12 와 392a500ae");
  assert.equal(n.s, "PR #236 와 agent-mods#12 와 `392a500ae`");
  assert.deepEqual(n.spans.map((x) => [x.kind, n.s.slice(x.start, x.end)]), [["issue", "#236"], ["sha", "392a500ae"]]);
  assert.deepEqual(I.chatPills("https://github.com/o/agent-mods/issues/9#issuecomment-1 and [#4](https://x.y/4)", o).spans, []);
});

test("#235 pillRepos: every linked repo once, first seen first", () => {
  assert.deepEqual(I.pillRepos(["https://github.com/o/r/pull/1", "https://github.com/a/b/issues/2", "https://github.com/o/r/issues/3", null, "x"]), ["o/r", "a/b"]);
  assert.deepEqual(I.pillRepos(undefined), []);
});

test("#304 chatPills: label shows the display name for a bare name; the mention span covers the label (UTF-16)", () => {
  const label = (n) => (n === "lead-x" ? "엑스 🤖" : "");
  const src = "lead-x 가 t1kt 에서";
  const r = I.chatPills(src, { names: ["lead-x"], label });
  assert.equal(r.s, "`🤖 엑스 🤖` 가 `t1kt` 에서");
  const m = r.spans.find((x) => x.kind === "mention");
  assert.equal(r.s.slice(m.start, m.end), "엑스 🤖");
  const t = r.spans.find((x) => x.kind === "term");
  assert.equal(r.s.slice(t.start, t.end), "t1kt");
});

test("#304 chatPills: empty label falls back to the hc name, backticks are stripped, no label is unchanged; mentionPills output stays a pill", () => {
  assert.equal(I.chatPills("lead-x", { names: ["lead-x"], label: () => "" }).s, "`🤖 lead-x`");
  assert.equal(I.chatPills("lead-x", { names: ["lead-x"], label: () => "a`b" }).s, "`🤖 a b`");
  assert.deepEqual(I.chatPills("lead-x", { names: ["lead-x"] }), I.chatPills("lead-x", { names: ["lead-x"], label: undefined }));
  const md = I.mentionPills("@lead-x t1kt", ["lead-x"], () => "엑스");
  const r = I.chatPills(md, { names: ["lead-x"], label: () => "엑스" });
  assert.equal(r.s, "`🤖 엑스` `t1kt`");
  assert.deepEqual(r.spans.map((x) => x.kind), ["mention", "term"]);
});

test("#397 chatPills: a huge single-line paste (JSON, hex, dotted words) returns fast and stays plain, desk and phone", async () => {
  const phone = await import("../../remote/pwa/chat.js");
  const huge = [JSON.stringify({ a: "x".repeat(300000) }), "deadbeef".repeat(40000), "abc.def-".repeat(40000), "ab-".repeat(100000) + "#", "a/b.".repeat(100000), "[1,".repeat(100000), "[a](".repeat(50000), "<http://a".repeat(50000)];
  for (const fn of [I.chatPills, phone.chatPills])
    for (const s of huge) {
      const t = Date.now();
      assert.deepEqual(fn(s, { names: ["lead-x"], repo: "o/r" }), { s, spans: [] });
      assert.ok(Date.now() - t < 5000, `${s.slice(0, 20)}… took ${Date.now() - t} ms`);
    }
  const mixed = `lead-x 가 ${"x".repeat(200000)} ${"{\"k\":1}".repeat(1000)} 392a500ae #12`;
  for (const fn of [I.chatPills, phone.chatPills]) assert.deepEqual(fn(mixed, { names: ["lead-x"], repo: "o/r" }).spans.map((x) => x.kind), ["mention", "sha", "issue"]);
});

test("#397 chatPills: at most 500 pills per message, the rest of a #N flood stays plain, desk and phone", async () => {
  const phone = await import("../../remote/pwa/chat.js");
  const src = "#1 ".repeat(100000);
  for (const fn of [I.chatPills, phone.chatPills]) {
    const r = fn(src, { repo: "o/r" });
    assert.equal(r.spans.length, 500);
    assert.ok(r.s.endsWith("#1 #1 #1 "));
  }
});
