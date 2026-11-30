// memo 노션 올리기(#165) 단위 테스트: node --test herdr/test/memo-notion.test.cjs
// 노션 API는 한 번도 실제로 부르지 않는다. 모든 호출은 request({method, path, body}) 모의 함수로 갈음한다.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const N = require("../mods/memo/notion.cjs");
const M = require("../mods/memo/memo.cjs");
const PARENT = "0123456789abcdef0123456789abcdef";
const PARENT_ID = "01234567-89ab-cdef-0123-456789abcdef";
const TOKEN = "secret_" + "a".repeat(30);
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), "memo-notion-test-"));

test("parsePageId: URL, 맨 ID, 잘못된 값", () => {
  assert.equal(N.parsePageId(PARENT), PARENT_ID);
  assert.equal(N.parsePageId(`https://www.notion.so/My-Page-${PARENT}?pvs=4#x`), PARENT_ID);
  // Notion's "링크 복사" forms: app.notion.com/p/<id>?v=.., workspace slug paths, notion.site, the peek ?p= query, a trailing slash
  for (const u of [`https://app.notion.com/p/${PARENT}?v=46e0123456789abcdef0123456789abc`, `https://www.notion.so/ws/Resources-${PARENT}?v=1&pvs=4`, `https://www.notion.so/ws/${PARENT}?v=1&p=${"f".repeat(32)}&pm=s`, `https://my.notion.site/Page-${PARENT}/`, `https://notion.com/${PARENT}`]) assert.equal(N.parsePageId(u), PARENT_ID, u);
  for (const x of ["", "abc", "https://evil.example/" + PARENT, "https://notion.com.evil.example/" + PARENT, "https://evilnotion.com/" + PARENT, PARENT + "0"]) assert.throws(() => N.parsePageId(x), undefined, x);
});

test("checkToken: 모양 검사", () => {
  assert.equal(N.checkToken(` ${TOKEN} `), TOKEN);
  for (const x of ["", "short", "secret token with spaces 12345678901234"]) assert.throws(() => N.checkToken(x));
});

test("markdownToBlocks: 제목·목록·코드·인용·구분선·문단", () => {
  const b = N.markdownToBlocks("## 소제목\n본문 1\n본문 2\n\n- 가\n- [x] 나\n1. 다\n> 인용\n---\n```js\nlet a;\n```\n");
  assert.deepEqual(b.map((x) => x.type), ["heading_2", "paragraph", "bulleted_list_item", "to_do", "numbered_list_item", "quote", "divider", "code"]);
  assert.equal(b[1].paragraph.rich_text[0].text.content, "본문 1\n본문 2");
  assert.equal(b[3].to_do.checked, true);
  assert.equal(b[7].code.language, "javascript");
});

test("richText: 2000자 단위로 쪼갠다", () => {
  const r = N.richText("가".repeat(4500));
  assert.deepEqual(r.map((x) => Array.from(x.text.content).length), [2000, 2000, 500]);
});

test("memoToPage: 첫 # 제목은 페이지 제목이 되고 본문에서 빠진다", () => {
  const p = N.memoToPage("제목", "# 제목\n\n본문");
  assert.equal(p.title, "제목");
  assert.deepEqual(p.blocks.map((x) => x.type), ["paragraph"]);
  assert.equal(N.memoToPage("첫줄", "첫줄\n둘째").blocks.length, 1);
  assert.throws(() => N.memoToPage("x", Array.from({ length: 1001 }, (_, i) => `- ${i}`).join("\n")));
});

function mockApi(over = {}) {
  const calls = [];
  const request = async (r) => {
    calls.push(r);
    if (over.handler) { const x = over.handler(r); if (x) return x; }
    if (r.method === "GET" && r.path.startsWith("/pages/")) return { status: 200, json: { url: "https://www.notion.so/p" } };
    if (r.method === "POST" && r.path === "/pages") return { status: 200, json: { id: "new-page", url: "https://www.notion.so/new" } };
    if (r.method === "GET" && r.path.includes("/children")) return { status: 200, json: { results: [{ id: "b1" }, { id: "b2" }], has_more: false } };
    return { status: 200, json: {} };
  };
  return { request, calls };
}

test("upload: 새 페이지는 부모 아래에 만들고 100개 넘는 블록은 나눠 붙인다", async () => {
  const { request, calls } = mockApi();
  const blocks = Array.from({ length: 250 }, (_, i) => ({ object: "block", type: "paragraph", paragraph: { rich_text: N.richText(String(i)) } }));
  const r = await N.upload({ parentId: PARENT_ID, pageId: "" }, { title: "T", blocks }, request);
  assert.deepEqual(r, { pageId: "new-page", url: "https://www.notion.so/new", created: true });
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post.body.parent.page_id, PARENT_ID);
  assert.equal(post.body.children.length, 100);
  assert.deepEqual(calls.filter((c) => c.method === "PATCH").map((c) => c.body.children.length), [100, 50]);
});

test("upload: 기억한 페이지는 제목을 바꾸고 옛 블록을 지운 뒤 새 내용을 붙인다", async () => {
  const { request, calls } = mockApi();
  const r = await N.upload({ parentId: PARENT_ID, pageId: "old-page" }, { title: "T", blocks: [{ object: "block", type: "divider", divider: {} }] }, request);
  assert.equal(r.created, false);
  assert.deepEqual(calls.filter((c) => c.method === "DELETE").map((c) => c.path), ["/blocks/b1", "/blocks/b2"]);
  assert.ok(!calls.some((c) => c.method === "POST"));
});

test("upload: 사라진(404) 또는 휴지통의 페이지는 새로 만든다", async () => {
  for (const status of [404, 200]) {
    const { request, calls } = mockApi({ handler: (r) => (r.method === "GET" && r.path === "/pages/old" ? { status, json: { archived: true } } : null) });
    const r = await N.upload({ parentId: PARENT_ID, pageId: "old" }, { title: "T", blocks: [] }, request);
    assert.equal(r.created, true);
    assert.ok(calls.some((c) => c.method === "POST"));
  }
});

test("오류 안내: 401·403·404·429·5xx, 토큰은 메시지에 없다", async () => {
  for (const [s, re] of [[401, /토큰/], [403, /권한/], [404, /연결/], [429, /너무 많/], [502, /서버 오류/]]) {
    const { request } = mockApi({ handler: () => ({ status: s, json: { message: TOKEN } }) });
    await assert.rejects(() => N.check(PARENT_ID, request), (e) => re.test(e.message) && !e.message.includes(TOKEN));
  }
});

test("설정: 토큰은 화면에 돌려주지 않고, 파일은 소유자만 읽고, 빈 토큰은 기존 것을 유지", () => {
  const h = home();
  const c = M.setNotionConfig(h, { token: TOKEN, parent: PARENT });
  assert.deepEqual(c, { parent: PARENT_ID, hasToken: true, uploaded: [] });
  assert.ok(!JSON.stringify(M.notionConfig(h)).includes(TOKEN));
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(h, "memo", "config.json")).mode & 0o077, 0);
  assert.equal(M.setNotionConfig(h, { token: "", parent: `https://notion.so/x-${PARENT}` }).hasToken, true);
  assert.throws(() => M.setNotionConfig(home(), { token: "", parent: PARENT }));
  assert.deepEqual(M.setNotionConfig(h, { clear: true }), { parent: "", hasToken: false, uploaded: [] });
});

test("notionUpload: 올린 페이지 번호를 기억해 다음엔 수정으로 올린다", async () => {
  const h = home(), dir = path.join(h, "memos");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "a.md"), "# 제목\n본문\n");
  M.setNotionConfig(h, { token: TOKEN, parent: PARENT });
  const { request } = mockApi();
  const p = path.join(dir, "a.md");
  assert.equal((await M.notionPrepare(h, dir, "a.md", p, request)).update, false);
  assert.equal((await M.notionUpload(h, dir, "a.md", p, request)).created, true);
  assert.equal((await M.notionPrepare(h, dir, "a.md", p, request)).update, true);
  assert.equal((await M.notionUpload(h, dir, "a.md", p, request)).created, false);
  await assert.rejects(() => M.notionUpload(h, dir, "a.md", path.join(h, "other", "a.md"), request));
  M.setNotionConfig(h, { token: "", parent: "ffffffffffffffffffffffffffffffff" }); // 부모를 바꾸면 기억한 페이지는 버린다
  assert.equal((await M.notionPrepare(h, dir, "a.md", p, request)).update, false);
});

// ---- 데이터베이스 대상 (#165) ----
const DB = { titleProp: "이름", props: { 이름: "title", URL: "url", category: "select", 나중에: "checkbox", memo: "rich_text" } };
const dbRequest = (log) => async (r) => {
  log.push(r);
  if (r.method === "GET" && r.path.startsWith("/databases/")) return { status: 200, json: { properties: { 이름: { type: "title" }, URL: { type: "url" }, category: { type: "select" }, memo: { type: "rich_text" } } } };
  if (r.method === "POST" && r.path === "/pages") return { status: 200, json: { id: "row-1", url: "https://www.notion.so/row-1" } };
  return { status: 200, json: { results: [], url: "https://www.notion.so/row-1" } };
};

test("check: 데이터베이스면 스키마, 아니면 페이지", async () => {
  const log = [];
  const r = await N.check(PARENT_ID, dbRequest(log));
  assert.equal(r.kind, "database");
  assert.equal(r.schema.titleProp, "이름");
  assert.equal(r.schema.props.category, "select");
  const pg = await N.check(PARENT_ID, async (q) => (q.path.startsWith("/databases/") ? { status: 404, json: {} } : { status: 200, json: { id: "p" } }));
  assert.equal(pg.kind, "page");
});

test("memoToPage(schema): 속성 줄은 채우고 본문에서 빼며, memo·URL은 본문에서 뽑는다", () => {
  const t = "# 제목\ncategory: AI\n이름: 무시\nfoo: bar\n본문 https://x.example/a 끝";
  const p = N.memoToPage("제목", t, DB);
  assert.deepEqual(p.explicit.category, { select: { name: "AI" } });
  assert.equal(p.explicit.이름, undefined);
  assert.equal(p.derived.URL.url, "https://x.example/a");
  assert.ok(p.derived.memo.rich_text.length);
  assert.ok(p.filled.some((x) => x.startsWith("category")));
  assert.equal(p.blocks[0].paragraph.rich_text[0].text.content.startsWith("이름: 무시"), true); // 제목 속성 줄은 본문에 남는다
});

test("memoToPage(schema): 줄에서 URL을 직접 주면 그 값이 우선", () => {
  const p = N.memoToPage("t", "# t\nURL: https://a.example\n본문 https://b.example", DB);
  assert.equal(p.explicit.URL.url, "https://a.example");
  assert.equal(p.derived.URL, undefined);
});

test("upload(database): database_id 부모와 속성으로 행을 만든다", async () => {
  const log = [];
  const page = N.memoToPage("제목", "# 제목\ncategory: AI\n본문", DB);
  const r = await N.upload({ parentId: PARENT_ID, pageId: "", kind: "database", schema: DB }, page, dbRequest(log));
  assert.equal(r.created, true);
  const post = log.find((x) => x.method === "POST");
  assert.deepEqual(post.body.parent, { database_id: PARENT_ID });
  assert.ok(post.body.properties.이름.title);
  assert.deepEqual(post.body.properties.category, { select: { name: "AI" } });
  assert.ok(post.body.properties.memo);
});

test("upload(database) 다시 올리기: 제목·명시 속성만 PATCH하고 파생 속성은 다시 보내지 않는다", async () => {
  const log = [];
  const page = N.memoToPage("제목", "# 제목\ncategory: Dev\n본문 https://x.example", DB);
  const r = await N.upload({ parentId: PARENT_ID, pageId: "row-1", kind: "database", schema: DB }, page, dbRequest(log));
  assert.equal(r.created, false);
  const patch = log.find((x) => x.method === "PATCH");
  assert.deepEqual(Object.keys(patch.body.properties).sort(), ["category", "이름"].sort());
});

test("memoToPage(schema): 선택 속성 줄은 제목 아래가 아니어도(URL 줄 뒤, 본문 중간) 읽고, 코드 블록 안은 건드리지 않는다", () => {
  const S = { titleProp: "이름", props: { 이름: "title", URL: "url", category: "multi_select", "나중에 보기": "checkbox", memo: "rich_text" } };
  const t = "# 제목\nhttps://x.example\n\ncategory: AI, Dev-Flutter\n본문\n나중에 보기: 예\n```\ncategory: 무시\n```\n";
  const p = N.memoToPage("제목", t, S);
  assert.deepEqual(p.explicit.category, { multi_select: [{ name: "AI" }, { name: "Dev-Flutter" }] });
  assert.deepEqual(p.explicit["나중에 보기"], { checkbox: true });
  assert.ok(!JSON.stringify(p.blocks).includes("AI, Dev"));
  assert.ok(JSON.stringify(p.blocks).includes("category: 무시"));
});

test("check: 선택 속성의 옵션 목록을 스키마에 담는다", async () => {
  const r = await N.check(PARENT_ID, async () => ({ status: 200, json: { properties: { 이름: { type: "title" }, category: { type: "multi_select", multi_select: { options: [{ name: "AI" }, { name: "Dev-Unity" }] } } } } }));
  assert.deepEqual(r.schema.options.category, ["AI", "Dev-Unity"]);
});

test("memoToPage(picks): 앱에서 고른 값이 줄 값을 대신하고, 빈 목록은 속성을 비운다", () => {
  const S = { titleProp: "이름", props: { 이름: "title", category: "multi_select", kind: "select" }, options: {} };
  const t = "# 제목\ncategory: AI\nkind: a\n본문";
  const p = N.memoToPage("제목", t, S, { category: ["Dev-Unity", "회고"], kind: [] });
  assert.deepEqual(p.explicit.category, { multi_select: [{ name: "Dev-Unity" }, { name: "회고" }] });
  assert.equal(p.explicit.kind, undefined);
});

test("notionPrepare: 선택 속성마다 옵션 버튼 정보(choices)를 준다", async () => {
  const h = home();
  M.setNotionConfig(h, { token: TOKEN, parent: PARENT });
  const dir = path.join(h, "memos"); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "a.md"), "# 제목\ncategory: AI\n");
  const req = async (r) => r.path.startsWith("/databases/") ? { status: 200, json: { properties: { 이름: { type: "title" }, category: { type: "multi_select", multi_select: { options: [{ name: "AI" }, { name: "회고" }] } } } } } : { status: 200, json: {} };
  const r = await M.notionPrepare(h, dir, "a.md", path.join(dir, "a.md"), req);
  assert.deepEqual(r.choices, [{ prop: "category", multi: true, options: ["AI", "회고"], picked: ["AI"] }]);
});

// ---- 삭제 (#169)
test("trash: 페이지를 휴지통으로 보내고, 이미 없거나 휴지통이면 건너뛴다", async () => {
  const log = [];
  const ok = await N.trash("p1", async (r) => { log.push(r); return { status: 200, json: { archived: false } }; });
  assert.equal(ok.trashed, true);
  assert.deepEqual(log[1].body, { archived: true });
  assert.equal((await N.trash("p1", async () => ({ status: 404, json: {} }))).trashed, false);
  assert.equal((await N.trash("p1", async () => ({ status: 200, json: { archived: true } }))).trashed, false);
  await assert.rejects(() => N.trash("p1", async () => ({ status: 403, json: {} })), /권한/);
});

test("notionTrash: 기억한 페이지만 지우고 기억을 버린다. 실패하면 기억을 남긴다", async () => {
  const h = home();
  M.setNotionConfig(h, { token: TOKEN, parent: PARENT });
  const cfg = JSON.parse(fs.readFileSync(path.join(h, "memo", "config.json"), "utf8"));
  cfg.notion.pages = { "a.md": "page-a", "b.md": "page-b" };
  fs.writeFileSync(path.join(h, "memo", "config.json"), JSON.stringify(cfg));
  assert.deepEqual(M.notionConfig(h).uploaded.sort(), ["a.md", "b.md"]);
  assert.equal((await M.notionTrash(h, "none.md", async () => { throw new Error("no call"); })).trashed, false);
  await assert.rejects(() => M.notionTrash(h, "a.md", async () => ({ status: 500, json: {} })));
  assert.ok(M.notionConfig(h).uploaded.includes("a.md"));
  const r = await M.notionTrash(h, "a.md", async () => ({ status: 200, json: {} }));
  assert.equal(r.trashed, true);
  assert.deepEqual(M.notionConfig(h).uploaded, ["b.md"]);
  assert.ok(!JSON.stringify(M.notionConfig(h)).includes(TOKEN));
});
