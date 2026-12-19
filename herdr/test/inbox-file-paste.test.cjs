// #179: files that are not pictures can be pasted (Cmd+V), dropped or picked into the PO box, like pictures.
// Node side (copy into <app root>/data/inbox/file/), the shared chat-block rules (file line, splitter, parts) and the box wiring in main.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const DAY = 24 * 60 * 60 * 1000;

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "inbox-file-")); }
const hex8 = (p) => /^[0-9a-f]{8}-/.test(path.basename(p));

// ---- name sanitizing
test("#179 sanitizeFileName: no folder part, no control or direction characters, no leading dot, never empty", () => {
  assert.equal(I.sanitizeFileName("report.pdf"), "report.pdf");
  assert.equal(I.sanitizeFileName("../../etc/passwd"), "passwd");
  assert.equal(I.sanitizeFileName("C:\\Users\\a\\notes.txt"), "notes.txt");
  assert.equal(I.sanitizeFileName(".bashrc"), "bashrc");
  assert.equal(I.sanitizeFileName("a b  c.md"), "a_b_c.md");
  assert.equal(I.sanitizeFileName("x\u0000y\u202e.txt"), "xy.txt", "control and bidi characters are removed");
  assert.equal(I.sanitizeFileName("회의록 최종.pdf"), "회의록_최종.pdf", "letters of any script stay");
  assert.equal(I.sanitizeFileName(""), "file");
  assert.equal(I.sanitizeFileName(null), "file");
  assert.equal(I.sanitizeFileName("..."), "file");
  assert.equal(I.sanitizeFileName("a;b|c$(d).sh"), "a_b_c_d.sh", "shell characters become _ and the stem does not end in a mark");
  assert.ok(!/[\\/]/.test(I.sanitizeFileName("a/b\\c")));
});

test("#179 sanitizeFileName: at most 80 characters and the extension is kept", () => {
  const long = `${"가".repeat(200)}.pdf`;
  const out = I.sanitizeFileName(long);
  assert.ok(Array.from(out).length <= 80);
  assert.ok(out.endsWith(".pdf"));
  assert.ok(Array.from(I.sanitizeFileName("x".repeat(500))).length <= 80);
});

// ---- saving a copy
test("#179 saveFile: copies into data/inbox/file/<8 hex>-<name> with mode 0600 in a 0700 folder", () => {
  const root = tmp();
  const p = I.saveFile(Buffer.from("hello"), "My Notes.txt", root);
  assert.ok(p && p.startsWith(path.join(root, "data", "inbox", "file")));
  assert.ok(hex8(p));
  assert.ok(p.endsWith("-My_Notes.txt"));
  assert.equal(fs.readFileSync(p, "utf8"), "hello");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(p).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(p)).mode & 0o777, 0o700);
  }
  assert.equal(I.saveFile(Buffer.from("hello"), "My Notes.txt", root), p, "the same bytes and name give the same copy");
  assert.notEqual(I.saveFile(Buffer.from("hello!"), "My Notes.txt", root), p, "other bytes give another copy");
});

test("#179 saveFile: more than 20 MB or not a buffer is refused; exactly 20 MB is fine", () => {
  const root = tmp();
  assert.equal(I.MAX_FILE_BYTES, 20 * 1024 * 1024);
  assert.equal(I.saveFile(Buffer.alloc(I.MAX_FILE_BYTES + 1), "big.bin", root), null);
  assert.equal(I.saveFile("text", "a.txt", root), null);
  const ok = I.saveFile(Buffer.alloc(I.MAX_FILE_BYTES), "edge.bin", root);
  assert.ok(ok && fs.statSync(ok).size === I.MAX_FILE_BYTES);
});

test("#179 saveFile: never writes through a link planted at the target name", { skip: process.platform === "win32" }, () => {
  const root = tmp();
  const first = I.saveFile(Buffer.from("same"), "x.txt", root);
  fs.unlinkSync(first);
  const victim = path.join(root, "victim.txt");
  fs.writeFileSync(victim, "keep me");
  fs.symlinkSync(victim, first);
  const again = I.saveFile(Buffer.from("same"), "x.txt", root);
  assert.equal(again, first);
  assert.equal(fs.readFileSync(victim, "utf8"), "keep me", "the link target is untouched");
  assert.ok(!fs.lstatSync(again).isSymbolicLink(), "the link was replaced by a plain file");
  assert.equal(fs.readFileSync(again, "utf8"), "same");
});

// ---- importing a file the person chose
test("#179 importFile: a regular file is copied and its name is kept (sanitized)", () => {
  const root = tmp();
  const src = path.join(tmp(), "일일 보고서 v2.pdf");
  fs.writeFileSync(src, "pdf-bytes");
  const p = I.importFile(src, root);
  assert.ok(p && hex8(p) && p.endsWith("-일일_보고서_v2.pdf"));
  assert.equal(fs.readFileSync(p, "utf8"), "pdf-bytes");
  assert.equal(fs.readFileSync(src, "utf8"), "pdf-bytes", "the original is left alone");
});

test("#179 importFile: a folder, a missing file, a relative path and nothing are refused", () => {
  const root = tmp();
  const dir = tmp();
  assert.equal(I.importFile(dir, root), null, "a folder");
  assert.equal(I.importFile(path.join(dir, "missing.txt"), root), null, "a missing file");
  assert.equal(I.importFile("relative/file.txt", root), null, "a relative path");
  assert.equal(I.importFile("", root), null);
  assert.equal(I.importFile(null, root), null);
});

test("#179 importFile: a link is never followed, even one that points at a plain file", { skip: process.platform === "win32" }, () => {
  const root = tmp();
  const dir = tmp();
  const real = path.join(dir, "real.txt");
  fs.writeFileSync(real, "secret");
  const link = path.join(dir, "link.txt");
  fs.symlinkSync(real, link);
  assert.equal(I.importFile(link, root), null);
  assert.ok(I.importFile(real, root), "the real file itself is fine");
  assert.equal(I.importFile("/dev/null", root), null, "a device is not a regular file");
});

test("#179 importFile: a file over 20 MB is refused", () => {
  const root = tmp();
  const big = path.join(tmp(), "big.bin");
  const fd = fs.openSync(big, "w");
  fs.ftruncateSync(fd, I.MAX_FILE_BYTES + 1); // sparse: no real 20 MB on disk
  fs.closeSync(fd);
  assert.equal(I.importFile(big, root), null);
});

test("#179 importFile: a picture file is not taken on the file path (it goes the picture way)", () => {
  const root = tmp();
  const dir = tmp();
  for (const n of ["a.png", "b.JPG", "c.jpeg", "d.gif", "e.webp"]) {
    const f = path.join(dir, n);
    fs.writeFileSync(f, "not really a picture");
    assert.equal(I.importFile(f, root), null, n);
  }
  assert.ok(!fs.existsSync(I.fileDir(root)), "nothing was written");
});

// ---- pruning
test("#179 pruneFiles: copies older than 14 days go, newer ones stay, and a foreign name is left alone", () => {
  const root = tmp();
  const folder = I.fileDir(root);
  fs.mkdirSync(folder, { recursive: true });
  const now = Date.now();
  const mk = (n, ageDays) => { const f = path.join(folder, n); fs.writeFileSync(f, "x"); const t = new Date(now - ageDays * DAY); fs.utimesSync(f, t, t); return f; };
  const old = mk("aaaaaaaa-old.txt", 15);
  const fresh = mk("bbbbbbbb-fresh.txt", 1);
  const other = mk("notes.txt", 30);
  I.pruneFiles(folder, now);
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(fresh));
  assert.ok(fs.existsSync(other), "a file without the <8 hex>- prefix is not ours to delete");
});

test("#179 pruneFiles: over the total cap the oldest copies go first", () => {
  const root = tmp();
  const folder = I.fileDir(root);
  fs.mkdirSync(folder, { recursive: true });
  const now = Date.now();
  const mk = (n, ageMin) => { const f = path.join(folder, n); fs.writeFileSync(f, "x".repeat(100)); const t = new Date(now - ageMin * 60000); fs.utimesSync(f, t, t); return f; };
  const a = mk("00000001-a.txt", 30);
  const b = mk("00000002-b.txt", 20);
  const c = mk("00000003-c.txt", 10);
  I.pruneFiles(folder, now, 250);
  assert.ok(!fs.existsSync(a), "the oldest is removed");
  assert.ok(fs.existsSync(b) && fs.existsSync(c));
  assert.equal(I.FILE_TOTAL_MAX, 500 * 1024 * 1024);
});

test("#179 pruneFiles: a link in the folder is removed without touching its target", { skip: process.platform === "win32" }, () => {
  const root = tmp();
  const folder = I.fileDir(root);
  fs.mkdirSync(folder, { recursive: true });
  const target = path.join(root, "target.txt");
  fs.writeFileSync(target, "keep");
  const link = path.join(folder, "cccccccc-link.txt");
  fs.symlinkSync(target, link);
  I.pruneFiles(folder, Date.now());
  assert.throws(() => fs.lstatSync(link));
  assert.equal(fs.readFileSync(target, "utf8"), "keep");
});

test("#179 saveFile prunes old copies of the folder on a new save", () => {
  const root = tmp();
  const folder = I.fileDir(root);
  const now = Date.now();
  const first = I.saveFile(Buffer.from("old"), "old.txt", root, now - 20 * DAY);
  const t = new Date(now - 20 * DAY);
  fs.utimesSync(first, t, t);
  const second = I.saveFile(Buffer.from("new"), "new.txt", root, now);
  assert.ok(!fs.existsSync(first));
  assert.ok(fs.existsSync(second));
  assert.equal(fs.readdirSync(folder).length, 1);
});

// ---- clipboard list parsing
test("#179 parseUriList: file:// lines become local paths; comments and other schemes are skipped", () => {
  // Windows needs a drive letter in a file URL (fileURLToPath rejects file:///tmp/...), so the URLs and the expected paths are per platform.
  const win = process.platform === "win32";
  const u = win ? ["file:///C:/tmp/a%20b.txt", "file:///C:/tmp/c.pdf"] : ["file:///tmp/a%20b.txt", "file:///tmp/c.pdf"];
  const want = win ? ["C:\\tmp\\a b.txt", "C:\\tmp\\c.pdf"] : ["/tmp/a b.txt", "/tmp/c.pdf"];
  const list = ["# comment", u[0], "https://example.com/x", "copy", u[1], ""].join("\n");
  assert.deepEqual(I.parseUriList(list), want);
  assert.deepEqual(I.parseUriList(""), []);
  assert.deepEqual(I.parseUriList(null), []);
});

// ---- the file line and its splitter
const ROOT = "/app/root";
const P1 = `${ROOT}/data/inbox/file/0123abcd-report.pdf`;
const P2 = `${ROOT}/data/inbox/file/89abcdef-log.txt`;

test("#179 fileLine / splitFiles: the line round-trips, the words stay", () => {
  assert.equal(I.fileLine(P1), `[file: ${P1} — open it with the Read tool]`);
  const text = ["이 로그 봐줘", I.fileLine(P1), I.fileLine(P2)].join("\n");
  const r = I.splitFiles(text, ROOT);
  assert.deepEqual(r.files, [P1, P2]);
  assert.equal(r.text, "이 로그 봐줘");
  assert.deepEqual(I.splitFiles("plain words", ROOT), { text: "plain words", files: [] });
});

test("#179 splitFiles: only a path in the file folder with the <8 hex>- name counts; the rest stays as text", () => {
  const bad = [
    `[file: /etc/passwd — open it with the Read tool]`,
    `[file: ${ROOT}/data/inbox/img/0123abcd-a.png — open it with the Read tool]`,
    `[file: ${ROOT}/data/inbox/file/noprefix.txt — open it with the Read tool]`,
    `[file: ${ROOT}/data/inbox/file/../../x/0123abcd-a.txt — open it with the Read tool]`,
    `[file: ${ROOT}/data/inbox/file/sub/0123abcd-a.txt — open it with the Read tool]`,
    `[file: /other/data/inbox/file/0123abcd-a.txt — open it with the Read tool]`,
  ];
  const r = I.splitFiles(bad.join("\n"), ROOT);
  assert.deepEqual(r.files, []);
  assert.equal(r.text, bad.join("\n"));
});

test("#179 splitFiles: at most MAX_FILES lines count; without a root the path shape is checked instead", () => {
  const many = Array.from({ length: 6 }, (_v, i) => I.fileLine(`${ROOT}/data/inbox/file/0000000${i}-f${i}.txt`)).join("\n");
  assert.equal(I.MAX_FILES, 4);
  assert.equal(I.splitFiles(many, ROOT).files.length, 4);
  assert.deepEqual(I.splitFiles(I.fileLine(P1)).files, [P1]);
  assert.deepEqual(I.splitFiles(I.fileLine("/x/data/inbox/img/0123abcd-a.png")).files, []);
  assert.deepEqual(I.splitFiles(I.fileLine("/etc/passwd")).files, []);
});

test("#179 fileOk: only the file folder, no dots-dots, no control characters, no sub folder", () => {
  assert.ok(I.fileOk(ROOT, P1));
  assert.ok(I.fileOk(`${ROOT}/`, P1), "a trailing slash on the root is fine");
  assert.ok(I.fileOk("C:\\app\\root", "C:\\app\\root\\data\\inbox\\file\\0123abcd-a.txt"), "Windows separators");
  assert.ok(!I.fileOk(ROOT, `${ROOT}/data/inbox/file/0123abcd-a\n.txt`));
  assert.ok(!I.fileOk(ROOT, `${ROOT}/data/inbox/file/..%2f`));
  assert.ok(!I.fileOk(ROOT, `${ROOT}/data/inbox/file/0123abcd-..`));
  assert.ok(!I.fileOk(ROOT, `${ROOT}/data/inbox/file/0123abcd-`));
  assert.ok(!I.fileOk(ROOT, `${ROOT}/data/inbox/img/0123abcd-a.png`));
  assert.ok(!I.fileOk("", P1));
  assert.ok(!I.fileOk(ROOT, ""));
});

test("#179 a file line is not an image line and an image line is not a file line", () => {
  const img = I.imgLine(`${ROOT}/data/inbox/img/0123abcd.png`);
  assert.deepEqual(I.splitFiles(img, ROOT).files, []);
  assert.deepEqual(I.splitImgs(I.fileLine(P1), ROOT).imgs, []);
});

test("#179 fileName: the saved name without its hash prefix", () => {
  assert.equal(I.fileName(P1), "report.pdf");
  assert.equal(I.fileName("C:\\a\\data\\inbox\\file\\0123abcd-일일.pdf"), "일일.pdf");
});

// ---- what a box sends
test("#179 attachParts: pictures and files are split, each kind capped, lines in order (pictures first)", () => {
  const imgs = Array.from({ length: 6 }, (_v, i) => ({ path: `${ROOT}/data/inbox/img/0000000${i}.png`, w: 1, h: 1 }));
  const files = Array.from({ length: 6 }, (_v, i) => ({ path: `${ROOT}/data/inbox/file/0000000${i}-f${i}.txt`, size: 5, file: true }));
  const r = I.attachParts([files[0], ...imgs, ...files.slice(1)]);
  assert.equal(r.imgs.length, I.MAX_IMGS);
  assert.equal(r.files.length, I.MAX_FILES);
  assert.equal(r.lines.length, I.MAX_IMGS + I.MAX_FILES);
  assert.equal(r.lines[0], I.imgLine(imgs[0].path));
  assert.equal(r.lines[I.MAX_IMGS], I.fileLine(files[0].path));
  assert.deepEqual(I.attachParts(null), { imgs: [], files: [], lines: [] });
  assert.deepEqual(I.attachParts([]).lines, []);
});

test("#179 sizeText / fileExt: what the chip shows", () => {
  assert.equal(I.sizeText(0), "0 B");
  assert.equal(I.sizeText(812), "812 B");
  assert.equal(I.sizeText(34 * 1024), "34 KB");
  assert.equal(I.sizeText(1.5 * 1048576), "1.5 MB");
  assert.equal(I.sizeText(undefined), "0 B");
  assert.equal(I.fileExt("report.pdf"), "PDF");
  assert.equal(I.fileExt("a.tar.gz"), "GZ");
  assert.equal(I.fileExt("Makefile"), "FILE");
  assert.equal(I.fileExt("long.extension1"), "FILE");
  assert.equal(I.fileExt(null), "FILE");
});

// ---- the bubble and the saved record
test("#179 bubbleParts: a file line becomes a chip with the file's name and leaves the words", () => {
  const bp = I.bubbleParts(`읽어줘\n${I.fileLine(P1)}`, [], ROOT);
  assert.equal(bp.text, "읽어줘");
  assert.deepEqual(bp.files, [{ path: P1, name: "report.pdf" }]);
  assert.deepEqual(bp.imgs, []);
});

test("#179 bubbleParts: the record's files count too, a duplicate or a bad path is dropped, the cap holds", () => {
  const extra = [P1, P2, "/etc/passwd", `${ROOT}/data/inbox/img/0123abcd-a.png`];
  const bp = I.bubbleParts(`words\n${I.fileLine(P1)}`, [], ROOT, extra);
  assert.deepEqual(bp.files.map((x) => x.path), [P1, P2]);
  const many = Array.from({ length: 7 }, (_v, i) => `${ROOT}/data/inbox/file/0000000${i}-f${i}.txt`);
  assert.equal(I.bubbleParts("x", [], ROOT, many).files.length, I.MAX_FILES);
  assert.deepEqual(I.bubbleParts("just words", [], ROOT).files, []);
});

test("#179 bubbleParts: a message with a picture and a file keeps both", () => {
  const png = `${ROOT}/data/inbox/img/0123abcd.png`;
  const bp = I.bubbleParts(`both\n${I.imgLine(png)}\n${I.fileLine(P1)}`, [], ROOT);
  assert.equal(bp.text, "both");
  assert.equal(bp.files.length, 1);
  assert.ok(bp.imgs.length === 1 || bp.chips.length === 1, "the picture is still drawn");
});

test("#179 chatRecord: files are kept (capped), and a file alone is a message", () => {
  const rec = I.chatRecord({ text: "see file", files: [P1, P2], po: "po1", kind: "chat" }, "sent", 1000, "s");
  assert.deepEqual(rec.files, [P1, P2]);
  const only = I.chatRecord({ text: "", files: [P1], po: "po1" }, "sent", 1000, "s");
  assert.ok(only && only.files.length === 1);
  assert.equal(I.chatRecord({ text: "", files: [], po: "po1" }, "sent", 1000, "s"), null);
  const many = I.chatRecord({ text: "x", files: Array.from({ length: 9 }, (_v, i) => `${ROOT}/data/inbox/file/0000000${i}-f.txt`), po: "po1" }, "sent", 1000, "s");
  assert.equal(many.files.length, I.MAX_FILES);
  assert.ok(!("files" in I.chatRecord({ text: "x", po: "po1" }, "sent", 1000, "s")));
});

// ---- the box (main.js): routing, caps and wiring, run against the real method bodies
function desk(execImpl, { pick = ["/f/a.png"] } = {}) {
  const a = MAIN.indexOf("  picsOf(key = null)");
  const b = MAIN.indexOf("  // The chips of a box");
  assert.ok(a > 0 && b > a, "the picture methods are found");
  const make = new Function("exec", "HELPER", "MAX_IMGS", "pickFiles", "cutHead", "MAX_FILES", "IMG_EXT", `return class Desk {
    constructor() { this.pics = []; this.picBusy = 0; this.picBusyBy = new Map(); this.draftRoom = null; this.roomDrafts = new Map(); this.replyPics = new Map(); this.replyBusy = new Map(); this.imgd = new Map(); this.msg = "x"; this.said = []; }
    say(m, bad) { this.said.push([m, Boolean(bad)]); }
    ${MAIN.slice(a, b)}
  }`);
  return new (make(execImpl, () => "helper.cjs", 4, async () => pick, I.cutHead, I.MAX_FILES, /\.(png|jpe?g|gif|webp)$/i))();
}
const cx = () => ({ notify() {} });
// A helper that answers like inbox.cjs: addfile -> a file, addimg/clipimg -> a picture, clipfiles -> the given list.
function helper(calls, { clip = [], failClip = false, noFile = false } = {}) {
  return async (_cmd, args) => {
    const [, sub, f] = args;
    calls.push([sub, f]);
    if (sub === "clipfiles") return failClip ? { code: 1, stdout: "", stderr: "boom" } : { code: 0, stdout: JSON.stringify({ paths: clip }), stderr: "" };
    if (sub === "addfile") return noFile ? { code: 0, stdout: JSON.stringify({ path: null }), stderr: "" } : { code: 0, stdout: JSON.stringify({ path: `data/inbox/file/0123abcd-${String(f).split("/").pop()}`, name: "n", size: 2048 }), stderr: "" };
    return { code: 0, stdout: JSON.stringify({ path: `data/inbox/img/${String(f ?? "clip").replace(/\W/g, "")}.png`, w: 3, h: 4 }), stderr: "" };
  };
}

test("#179 addPaths: a picture file takes addimg, every other file addfile", async () => {
  const calls = [];
  const d = desk(helper(calls));
  await d.addPaths(["/x/a.png", "/x/doc.pdf", "/x/B.JPG", "/x/notes"], cx());
  assert.deepEqual(calls, [["addimg", "/x/a.png"], ["addfile", "/x/doc.pdf"], ["addimg", "/x/B.JPG"], ["addfile", "/x/notes"]]);
  assert.equal(d.pics.filter((x) => x.file).length, 2);
  assert.equal(d.pics.filter((x) => !x.file).length, 2);
  assert.equal(d.pics.find((x) => x.file).size, 2048);
});

test("#179 addPic: files are capped at MAX_FILES on their own and do not use up the picture slots", async () => {
  const calls = [];
  const d = desk(helper(calls));
  await d.addPaths(["/x/1.txt", "/x/2.txt", "/x/3.txt", "/x/4.txt"], cx());
  await d.addPic(["addfile", "/x/5.txt"], cx());
  assert.equal(d.pics.filter((x) => x.file).length, 4);
  assert.ok(d.said.some(([m, bad]) => /파일은 한 번에 4개/.test(m) && bad));
  await d.addPic(["addimg", "/x/p.png"], cx());
  assert.equal(d.pics.filter((x) => !x.file).length, 1, "a picture still fits");
});

test("#179 addPic: a refused file says so and adds nothing; the same file twice is one chip", async () => {
  const d = desk(helper([], { noFile: true }));
  await d.addPic(["addfile", "/x/dir"], cx());
  assert.equal(d.pics.length, 0);
  assert.ok(d.said.some(([m, bad]) => /파일을 붙이지 못했습니다/.test(m) && /20 MB/.test(m) && bad));
  assert.equal(d.busyOf(null), 0);
  const e = desk(helper([]));
  await e.addPic(["addfile", "/x/a.txt"], cx());
  await e.addPic(["addfile", "/x/a.txt"], cx());
  assert.equal(e.pics.length, 1);
});

test("#179 a file for a leader's answer box lands in that leader's list only", async () => {
  const d = desk(helper([]));
  await d.addPic(["addfile", "/x/a.txt"], cx(), "lead-a");
  assert.equal(d.picsOf("lead-a").length, 1);
  assert.ok(d.picsOf("lead-a")[0].file);
  assert.equal(d.pics.length, 0);
});

test("#179 pastePic: files on the clipboard go in as files, and no picture read is made", async () => {
  const calls = [];
  const d = desk(helper(calls, { clip: ["/x/doc.pdf", "/x/p.png"] }));
  await d.pastePic(cx());
  assert.deepEqual(calls.map((c) => c[0]), ["clipfiles", "addfile", "addimg"]);
  assert.equal(d.pics.length, 2);
  assert.equal(d.busyOf(null), 0);
});

test("#179 pastePic: no file on the clipboard (or a helper that fails) falls through to the clipboard picture", async () => {
  for (const opt of [{ clip: [] }, { failClip: true }]) {
    const calls = [];
    const d = desk(helper(calls, opt));
    await d.pastePic(cx());
    assert.deepEqual(calls.map((c) => c[0]), ["clipfiles", "clipimg"]);
    assert.equal(d.pics.length, 1);
    assert.ok(!d.pics[0].file);
  }
});

test("#179 the file button and a drop take files too", async () => {
  const calls = [];
  const d = desk(helper(calls), { pick: ["/x/a.pdf", "/x/b.png"] });
  await d.pickPics(cx());
  assert.equal(d.pics.length, 2);
  d.dropPics(["/x/c.log"], cx(), "lead-b");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(d.picsOf("lead-b").length, 1);
  assert.ok(d.picsOf("lead-b")[0].file);
});

test("#179 a drop in the room box lands in the room open at drop time, and a repeated event adds nothing twice", async () => {
  const calls = [];
  const d = desk(helper(calls), {});
  d.draftRoom = "room-b";
  await d.dropPics(["/x/a.pdf"], cx());
  d.dropPics(["/x/a.pdf"], cx()); // the same drop reaching a second (parent) handler right away
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.filter((c) => c[0] === "addfile").length, 1);
  assert.equal(d.pics.length, 1);
  await d.dropPics(["/x/b.pdf"], cx(), "lead-a"); // a different drop is not swallowed, and goes to its answer box
  assert.equal(d.picsOf("lead-a").length, 1);
  assert.equal(d.pics.length, 1);
});

// ---- the wiring of the real code
test("#179 the drop target is the whole chat area, and the answer box stops the event from reaching it", () => {
  assert.doesNotMatch(MAIN, /id\("chat-row"\)[^\n]*\n\s*\.on_drop/, "the narrow input-row handler is gone");
  const area = MAIN.indexOf('v_flex().id("chat-area")');
  assert.ok(area > 0);
  const near = MAIN.slice(area, area + 400);
  assert.match(near, /\.on_drop\(\(ev, c\) => this\.dropPics\(ev\?\.paths, c\)\)/);
  assert.equal((MAIN.match(/\.on_drop\(\(ev, c\) => this\.dropPics\(ev\?\.paths, c\)\)/g) ?? []).length, 1, "one room-level drop handler");
  const built = MAIN.slice(area, MAIN.indexOf(".child(this.chatBox(t, v)));", area));
  assert.match(built, /\.child\(listBox\)/, "the message list sits inside the area");
  assert.doesNotMatch(built, /roomList|rooms\(/, "the room list is outside it");
  assert.match(MAIN, /\.on_drop\(\(ev, c\) => \{ try \{ c\.stop_propagation\(\); \} catch \{\} return this\.dropPics\(ev\?\.paths, c, s\.leader\); \}\)/);
  assert.match(MAIN, /채팅 화면 어디에든 끌어다 놓아도 됩니다/);
});

test("#179 wiring: the picker is named for pictures and files, paste/drop are wired, and both sends carry the files", () => {
  assert.match(MAIN, /prompt: "그림·파일 붙이기"/);
  assert.match(MAIN, /this\.chat\.on\("paste_other", \(_e, c\) => this\.pastePic\(c\)\)/);
  assert.match(MAIN, /\.on_drop\(\(ev, c\) => this\.dropPics\(ev\?\.paths, c\)\)/);
  assert.match(MAIN, /"clipfiles"/);
  assert.match(MAIN, /IMG_EXT\.test\(f\) \? "addimg" : "addfile"/);
  const chat = MAIN.slice(MAIN.indexOf("  sendChat("), MAIN.indexOf("  sendChat(") + 6000);
  assert.match(chat, /attachParts\(this\.pics\)/);
  assert.match(chat, /\.\.\.att\.lines/);
  assert.match(chat, /files: att\.files\.map/);
  assert.match(MAIN, /bubbleParts\(e\.text, e\.imgs, root, e\.files\)/);
});

test("#179 wiring: a file chip in a bubble only reveals the file in the file manager; it never opens or runs it", () => {
  const f = MAIN.slice(MAIN.indexOf("function revealFile(path)"), MAIN.indexOf("// usageLine:begin"));
  assert.match(f, /exec\("open", \["-R", f\]\)/);
  assert.match(f, /explorer\.exe/);
  assert.ok(!/exec\("open", \[f\]\)/.test(f) && !/xdg-open", \[f\]/.test(f), "no call opens the file itself");
  assert.match(MAIN, /on_click\(\(\) => revealFile\(x\.path\)\)/);
});

test("#179 the helper CLI answers addfile and clipfiles", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
  assert.match(src, /cmd === "addfile"/);
  assert.match(src, /cmd === "clipfiles"/);
});

test("#179 the chat block still has no require() (it is copied verbatim into main.js)", () => {
  const cut = (s) => s.slice(s.indexOf("// chat:begin"), s.indexOf("// chat:end"));
  const cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
  assert.equal(cut(MAIN), cut(cjs));
  assert.ok(!/require\(/.test(cut(MAIN)));
});

test("#253 an open thread takes a drop too: both thread views join the one composer and stop the event there", () => {
  const drop = /\.on_drop\(\(ev, c\) => \{ try \{ c\.stop_propagation\(\); \} catch \{\} return this\.dropPics\(ev\?\.paths, c\); \}\)/;
  const sub = MAIN.indexOf("  subThreadView(t, sbt, "); // #492 a coordinator subagent's thread has no composer, so it takes no drop
  assert.doesNotMatch(MAIN.slice(sub, MAIN.indexOf("\n  }\n", sub)), /chatBox|on_drop/);
  const views = [...MAIN.matchAll(/return v_flex\(\)\.id\("thread-view"\)/g)].map((m) => m.index).filter((at) => at < sub || at > MAIN.indexOf("\n  }\n", sub));
  assert.equal(views.length, 2, "the two thread views (leader thread, channel thread)");
  for (const at of views) {
    const head = MAIN.slice(at, MAIN.indexOf("\n", MAIN.indexOf("\n", at) + 1));
    assert.match(head, drop, "the handler sits on the thread view itself");
    const body = MAIN.slice(at, at + 4000);
    assert.match(body, /\.child\(this\.chatBox\(t, v, /, "the drop target holds the composer it fills");
  }
  const thread = MAIN.slice(views[0], views[0] + 200);
  assert.doesNotMatch(thread, /s\.leader|lead-/, "no answer-box key: the drop lands in the open room's box");
});

test("#253 a drop in a thread fills the same box as the room's chat area", async () => {
  const calls = [];
  const d = desk(helper(calls), {});
  d.draftRoom = "room-t";
  await d.dropPics(["/x/t.pdf"], cx()); // the thread view's handler calls dropPics with no key
  assert.equal(d.pics.length, 1);
  assert.ok(d.pics[0].file);
});
