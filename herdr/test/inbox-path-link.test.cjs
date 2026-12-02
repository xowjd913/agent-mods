// Tests of the path links of the PO desk bubbles (#202): which text becomes a link, the link URL round trip, the open decision. No app is launched.
// What Herdr really does on a click cannot be tested here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const read = (f) => fs.readFileSync(path.join(__dirname, "../mods/inbox", f), "utf8").replace(/\r\n/g, "\n");
const MAIN = read("main.js"), CJS = read("inbox.cjs");
const grab = (src, a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)) + b.length);
const found = (line) => I.pathSpans(line).map((s) => s.text);

test("경로로 인식하는 것: 절대 경로, ~/, 윈도우 드라이브, 한글 경로", () => {
  assert.deepEqual(found("보고서는 /Users/mac/work/a.md 에 있다"), ["/Users/mac/work/a.md"]);
  assert.deepEqual(found("~/Library/Logs/x.log 확인"), ["~/Library/Logs/x.log"]);
  assert.deepEqual(found("C:\\Users\\kim\\a.txt 와 C:/Work/b.md"), ["C:\\Users\\kim\\a.txt", "C:/Work/b.md"]);
  assert.deepEqual(found("/Users/x/문서/보고서.md를 열어줘"), ["/Users/x/문서/보고서.md"]);
  assert.deepEqual(found("/Volumes/SSD/proj 폴더"), ["/Volumes/SSD/proj"]);
});

test(":줄:칸은 글자에는 남고 열 경로에서는 빠진다", () => {
  const [a] = I.pathSpans("see /Users/x/a.js:12 now");
  assert.equal(a.text, "/Users/x/a.js:12");
  assert.equal(a.path, "/Users/x/a.js");
  const [b] = I.pathSpans("/Users/x/a.js:12:5");
  assert.equal(b.path, "/Users/x/a.js");
  assert.equal(b.text, "/Users/x/a.js:12:5");
});

test("끝의 문장부호와 괄호는 링크 밖에 남는다", () => {
  assert.deepEqual(found("파일은 /Users/x/a.md."), ["/Users/x/a.md"]);
  assert.deepEqual(found("(/Users/x/a.md)"), ["/Users/x/a.md"]);
  assert.deepEqual(found("/Users/x/a.md, /Users/x/b.md; 끝"), ["/Users/x/a.md", "/Users/x/b.md"]);
  assert.deepEqual(found("정말? /Users/x/a.md!"), ["/Users/x/a.md"]);
  assert.deepEqual(found("경로: /Users/x/a.md:"), ["/Users/x/a.md"]);
});

test("백틱 안의 경로는 링크가 되고 공백이 든 경로는 백틱 안에서만 된다", () => {
  const [a] = I.pathSpans("열기 `/Users/mac/My Docs/a b.md`");
  assert.equal(a.path, "/Users/mac/My Docs/a b.md");
  assert.equal(a.ticks, "`");
  assert.deepEqual(found("/Users/mac/My Docs/a.md"), ["/Users/mac/My"]); // bare: stops at the space
  assert.equal(I.pathSpans("`/Users/x/a.js:3`")[0].path, "/Users/x/a.js");
  assert.deepEqual(found("`npm run build` 와 `/리더`"), []);
});

test("경로가 아닌 것: 상대 경로, 날짜, 슬래시 하나, 슬래시 명령, URL, 링크, 첨부 줄", () => {
  for (const t of ["a/b", "src/app/main.js", "./a/b", "../a/b", "2026/12/02", "/", "/리더", "/code-review", "/리더 와 /code-review 를 써",
    "https://example.com/a/b/c", "http://localhost:3000/a/b", "www.example.com/a/b", "[문서](/Users/x/a.md)", "[x](https://a.com/b/c)",
    "[file: /Users/x/a.md — open it with the Read tool]", "- [image: /Users/x/a.png — open it with the Read tool]", "word/word", "1/2 와 3/4", "C:", "ratio 3:4"])
    assert.deepEqual(found(t), [], t);
});

test("URL 뒤나 안의 경로는 건드리지 않는다", () => {
  assert.deepEqual(found("https://a.com/x/y 와 /Users/x/a.md"), ["/Users/x/a.md"]);
  assert.deepEqual(found("<https://a.com/x/y>"), []);
});

test("링크 URL: file:/// 로 인코딩하고 되돌린다", () => {
  assert.equal(I.pathUrl("/Users/x/a.md"), "file:///Users/x/a.md");
  assert.equal(I.pathUrl("/Users/a b/(1)/한글.md"), "file:///Users/a%20b/%281%29/%ED%95%9C%EA%B8%80.md");
  assert.equal(I.pathUrl("C:\\Users\\kim\\a.txt"), "file:///C:/Users/kim/a.txt");
  assert.equal(I.pathUrl("~/x/y"), "file:///~/x/y");
  for (const p of ["/Users/a b/(1)/한글.md", "C:/Users/kim/a.txt", "~/x/y", "/tmp/a'b!c*d/e"]) assert.equal(I.pathFromUrl(I.pathUrl(p)), p);
  assert.equal(I.pathFromUrl("https://a.com/b"), "");
  assert.equal(I.pathFromUrl("javascript:alert(1)"), "");
  assert.equal(I.pathFromUrl("file:///a%0Ab"), "");
  assert.equal(I.pathFromUrl(undefined), "");
});

test("마크다운: 경로만 링크가 되고 경로 없는 글은 그대로", () => {
  assert.equal(I.mdText("열기 /Users/x/a.md 끝"), "열기 [/Users/x/a.md](file:///Users/x/a.md) 끝");
  assert.equal(I.mdText("줄 /Users/x/a.js:12."), "줄 [/Users/x/a.js:12](file:///Users/x/a.js).");
  assert.equal(I.mdText("`/Users/x/a b.md`"), "[`/Users/x/a b.md`](file:///Users/x/a%20b.md)");
  assert.equal(I.mdText("~/a/b_c.txt"), "[\\~/a/b\\_c.txt](file:///~/a/b_c.txt)"); // ~ and _ escaped in the link text, the URL untouched
  assert.equal(I.mdText("a/b 와 2026/12/02 와 /리더"), "a/b 와 2026/12/02 와 /리더");
  assert.equal(I.mdText("3~4 와 https://a.com/x/y"), "3\\~4 와 https://a.com/x/y");
});

test("마크다운: 코드 펜스 안의 경로는 그대로 둔다", () => {
  const src = "```\n/Users/x/a.md\n```\n뒤 /Users/x/b.md";
  assert.equal(I.mdText(src), "```\n/Users/x/a.md\n```\n뒤 [/Users/x/b.md](file:///Users/x/b.md)");
  assert.equal(I.mdText("~~~\n~/a/b\n~~~"), "~~~\n~/a/b\n~~~");
});

test("HTML 말풍선: 경로와 http 링크가 순서대로 링크가 되고 경로 없는 글은 그대로", () => {
  assert.equal(I.chatHtml("a /Users/x/a.md b https://e.com/q."), '<p>a <a href="file:///Users/x/a.md">/Users/x/a.md</a> b <a href="https://e.com/q">https://e.com/q</a>.</p>');
  assert.equal(I.chatHtml("`/Users/x/a.md`"), '<p>`<a href="file:///Users/x/a.md">/Users/x/a.md</a>`</p>');
  assert.equal(I.chatHtml("a<b> & 2026/12/02"), "<p>a&lt;b&gt; &amp; 2026/12/02</p>");
  assert.equal(I.chatHtml("https://e.com/a/b"), '<p><a href="https://e.com/a/b">https://e.com/a/b</a></p>');
});

test("main.js 와 inbox.cjs 의 경로 링크 코드는 같다", () => {
  const block = (src) => grab(src, "// pathLink:begin", "// pathLink:end");
  assert.ok(block(MAIN).length > 500);
  assert.equal(block(MAIN), block(CJS));
  const fn = (src, name) => grab(src, `function ${name}(`, "\n}\n");
  assert.equal(fn(MAIN, "chatHtmlRaw"), fn(CJS, "chatHtmlRaw"));
  assert.equal(fn(MAIN, "mdTextRaw"), fn(CJS, "mdTextRaw"));
  assert.equal(grab(MAIN, "const TILDE_KEEP", "\n"), grab(CJS, "const TILDE_KEEP", "\n"));
});

test("눌렀을 때: http(s)는 브라우저, 경로 링크는 open-path, 나머지는 무시", () => {
  const h = grab(MAIN, "function onLink(", "\n}\n");
  assert.match(h, /openUrl\(url, cx\)/);
  assert.match(h, /pathFromUrl\(url\)/);
  assert.match(h, /"open-path", target/);
  assert.equal(MAIN.split(".on_link_click((url, c) => onLink(url, c))").length - 1, 2);
  assert.ok(!/on_link_click\(\(url, c\) => openUrl/.test(MAIN));
});

test("열 경로 해석: ~ 풀기, 윈도우 구분자, 상대 경로와 제어 문자 거절", () => {
  assert.equal(I.openPathResolve("~/a/b", "darwin", "/Users/me"), "/Users/me/a/b");
  assert.equal(I.openPathResolve("/Users/x/../y", "darwin"), "/Users/y");
  assert.equal(I.openPathResolve("C:/Work/a.md", "win32", "C:\\Users\\me"), "C:\\Work\\a.md");
  assert.equal(I.openPathResolve("~/a", "win32", "C:\\Users\\me"), "C:\\Users\\me\\a");
  assert.equal(I.openPathResolve("C:\\x\\y", "darwin"), "");
  for (const bad of ["", "a/b", "/a/b\nc", "/a/b\0c", "/a/b\rc"]) assert.equal(I.openPathResolve(bad, "darwin"), "", JSON.stringify(bad));
});

test("여는 결정: open | folder | reveal | parent | none", () => {
  const file = { exists: true, isDir: false, mode: 0o644 };
  assert.equal(I.openPathPlan("/a/b.md", file, "darwin"), "open");
  assert.equal(I.openPathPlan("/a/b", { exists: true, isDir: true, mode: 0o755 }, "darwin"), "folder");
  assert.equal(I.openPathPlan("/a/x", { exists: false }, "darwin", "/a"), "parent");
  assert.equal(I.openPathPlan("/api/users", { exists: false }, "darwin", "/"), "none"); // a mistyped route must not open the root
  assert.equal(I.openPathPlan("C:\\x\\y", { exists: false }, "win32", "C:\\"), "none");
  assert.equal(I.openPathPlan("/a/x", { exists: false }, "darwin", ""), "none");
  for (const root of ["\\", "C:\\", "C:", "\\\\srv\\share\\", "\\\\srv\\share"]) assert.equal(I.openPathPlan("\\zz\\x", { exists: false }, "win32", root), "none", root);
  assert.equal(I.openPathPlan("C:\\a\\x", { exists: false }, "win32", "C:\\a"), "parent");
  for (const ext of ["sh", "command", "tool", "app", "pkg", "exe", "bat", "cmd", "ps1", "vbs", "js", "msi", "lnk", "jar", "py", "SH"])
    assert.equal(I.openPathPlan(`/a/b.${ext}`, file, "darwin"), "reveal", ext);
  assert.equal(I.openPathPlan("C:\\a\\b.exe", file, "win32"), "reveal");
  assert.equal(I.openPathPlan("/a/Some.app", { exists: true, isDir: true, mode: 0o755 }, "darwin"), "reveal");
});

test("여는 결정: 실행 비트가 있고 문서 확장자가 아니면 보여 주기만 한다", () => {
  const exe = { exists: true, isDir: false, mode: 0o755 };
  assert.equal(I.openPathPlan("/a/runme", exe, "darwin"), "reveal");
  assert.equal(I.openPathPlan("/a/notes.md", exe, "darwin"), "open");
  assert.equal(I.openPathPlan("/a/runme", exe, "win32"), "open"); // no executable bit on Windows
});

test("여는 결정: 운영체제가 열 때 실행하는 형식도 보여 주기만 한다", () => {
  const plain = { exists: true, isDir: false, mode: 0o644 };
  for (const [ext, platform] of [["scr", "win32"], ["reg", "win32"], ["hta", "win32"], ["url", "win32"], ["appref-ms", "win32"], ["psm1", "win32"], ["terminal", "darwin"], ["fileloc", "darwin"], ["workflow", "darwin"], ["desktop", "linux"], ["appimage", "linux"], ["run", "linux"]])
    assert.equal(I.openPathPlan(`/a/b.${ext}`, plain, platform), "reveal", ext);
  assert.equal(I.openPathPlan("/a/b.scpt", plain, "darwin"), "open");
});

test("명령은 인자 배열로만 만들고 셸 문자열은 쓰지 않는다", () => {
  assert.deepEqual(I.openPathCommand("open", "/a b/c.md", "darwin"), { cmd: "open", args: ["/a b/c.md"] });
  assert.deepEqual(I.openPathCommand("folder", "/a b", "darwin"), { cmd: "open", args: ["/a b"] });
  assert.deepEqual(I.openPathCommand("reveal", "/a/b.sh", "darwin"), { cmd: "open", args: ["-R", "/a/b.sh"] });
  assert.deepEqual(I.openPathCommand("reveal", "C:\\a\\b.exe", "win32"), { cmd: "explorer.exe", args: ["/select,C:\\a\\b.exe"] });
  assert.deepEqual(I.openPathCommand("folder", "C:\\a", "win32"), { cmd: "explorer.exe", args: ["C:\\a"] });
  assert.deepEqual(I.openPathCommand("open", "C:\\it's\\a.md", "win32"), { cmd: "powershell.exe", args: ["-NoProfile", "-Command", "Start-Process -LiteralPath 'C:\\it''s\\a.md'"] });
  assert.deepEqual(I.openPathCommand("open", "/a/b", "linux"), { cmd: "xdg-open", args: ["/a/b"] });
  assert.deepEqual(I.openPathCommand("reveal", "/a/b.sh", "linux"), { cmd: "xdg-open", args: ["/a"] });
});

test("open-path: 제어 문자 경로나 없는 경로는 아무것도 열지 않는다", () => {
  assert.deepEqual(I.openPath("/a/b\nc"), { action: "none", ok: false });
  assert.deepEqual(I.openPath("relative/path"), { action: "none", ok: false });
  assert.deepEqual(I.openPath("/zz-no-such-root-202/x"), { action: "none", ok: false }); // only the root exists above it
});
