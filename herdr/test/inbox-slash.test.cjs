// #212: "/" autocomplete of the PO desk box. Pure helpers and the collector run for real (temp folders); the menu methods run on fakes.
// Whether the real herdr widget draws the menu / takes the picked text is NOT verified here (no live app).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const cut = (a, b) => { const i = MAIN.indexOf(a), j = MAIN.indexOf(b, i + 1); assert.ok(i > 0 && j > i, a); return MAIN.slice(i, j); };

const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "slash-"));

test("slashQuery: 글 맨 앞 명령 단어만 질의이고, 뒤쪽 경로의 /는 아니다", () => {
  assert.deepEqual(I.slashQuery("/", 1), { start: 0, end: 1, query: "" });
  assert.deepEqual(I.slashQuery("/cl", 3), { start: 0, end: 3, query: "cl" });
  assert.deepEqual(I.slashQuery("  /리", 4), { start: 2, end: 4, query: "리" });
  assert.equal(I.slashQuery("/clear ", 7), null);
  assert.equal(I.slashQuery("see /tmp/x", 10), null);
  assert.equal(I.slashQuery("hi", 2), null);
  assert.deepEqual(I.slashQuery("/ab cd", 2), { start: 0, end: 2, query: "a" });
});

test("main.js의 slashQuery·slashMenu는 inbox.cjs와 같은 코드다", () => {
  const body = (src) => src.slice(src.indexOf("function slashQuery"), src.indexOf("// ---- ", src.indexOf("function slashMenu")));
  const strip = (s) => s.slice(0, s.indexOf("// ---- #212") > 0 ? s.indexOf("// ---- #212") : s.length);
  assert.equal(strip(body(MAIN)).trim(), strip(body(fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8"))).trim());
});

test("slashMenu: 접두 일치가 먼저, 그다음 포함 일치, 대소문자 무시, 개수 제한", () => {
  const cmds = ["review", "preview", "clear", "Compact", "context"].map((name) => ({ name, desc: `d-${name}` }));
  assert.deepEqual(I.slashMenu(cmds, "RE").map((x) => x.id), ["review", "preview"]);
  assert.deepEqual(I.slashMenu(cmds, "c").map((x) => x.id), ["clear", "Compact", "context"]);
  assert.equal(I.slashMenu(cmds, "", 2).length, 2);
  assert.deepEqual(I.slashMenu(cmds, "clear")[0], { id: "clear", label: "clear", sub: "d-clear", kind: "slash" });
  assert.deepEqual(I.slashMenu(cmds, "zzz"), []);
});

test("slashCommands: 명령 폴더(중첩)·스킬(한글 이름, user-invocable false)·플러그인(켠 것만)·프로젝트·내장, 이름 겹치면 앞 출처가 이긴다", () => {
  const cfg = tmp(), cwd = tmp(), plug = tmp(), off = tmp();
  put(path.join(cfg, "commands", "ship.md"), "---\ndescription: \"배포한다\"\n---\n본문");
  put(path.join(cfg, "commands", "team", "sync.md"), "# 팀 동기화\n내용");
  put(path.join(cfg, "commands", "clear.md"), "내 clear");
  put(path.join(cfg, "skills", "leader-skill", "SKILL.md"), "---\nname: 리더\ndescription: 리더를 부른다\n---\n");
  put(path.join(cfg, "skills", "plain", "SKILL.md"), "---\ndescription: 이름 없음\n---\n");
  put(path.join(cfg, "skills", "hidden", "SKILL.md"), "---\nname: hidden\nuser-invocable: false\n---\n");
  put(path.join(plug, "skills", "deep", "SKILL.md"), "---\nname: deep\ndescription: p\n---\n");
  put(path.join(plug, "commands", "go.md"), "go");
  put(path.join(off, "skills", "nope", "SKILL.md"), "---\nname: nope\n---\n");
  put(path.join(cfg, "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "pl@mk": [{ installPath: plug }], "dis@mk": [{ installPath: off }] } }));
  put(path.join(cfg, "settings.json"), JSON.stringify({ enabledPlugins: { "pl@mk": true, "dis@mk": false } }));
  put(path.join(cwd, ".claude", "commands", "clear.md"), "---\ndescription: 프로젝트 clear\n---\n");
  put(path.join(cwd, ".claude", "skills", "projskill", "SKILL.md"), "---\ndescription: ps\n---\n");

  const list = I.slashCommands(cfg, cwd);
  const by = Object.fromEntries(list.map((c) => [c.name, c]));
  assert.equal(by.ship.desc, "배포한다");
  assert.equal(by["team:sync"].desc, "팀 동기화");
  assert.equal(by["리더"].desc, "리더를 부른다");
  assert.equal(by.plain.desc, "이름 없음");
  assert.ok(!by.hidden && !by["dis:nope"] && !by.nope);
  assert.equal(by["pl:deep"].src, "plugin");
  assert.equal(by["pl:go"].src, "plugin");
  assert.equal(by.projskill.src, "project");
  assert.deepEqual(by.clear, { name: "clear", desc: "프로젝트 clear", src: "project" });
  assert.equal(list.filter((c) => c.name === "clear").length, 1);
  assert.equal(by.compact.src, "builtin");
  assert.ok(list.findIndex((c) => c.name === "ship") < list.findIndex((c) => c.name === "compact"));
});

test("slashCommands: 폴더가 없거나 깨진 파일이어도 던지지 않고 내장 명령은 남는다", () => {
  const cfg = tmp();
  put(path.join(cfg, "settings.json"), "{broken");
  put(path.join(cfg, "plugins", "installed_plugins.json"), "[]");
  const list = I.slashCommands(path.join(cfg, "none"), path.join(cfg, "nocwd"));
  assert.deepEqual(list.map((c) => c.name).sort(), Object.keys(I.SLASH_BUILTIN).sort());
  assert.ok(list.every((c) => c.src === "builtin"));
  assert.ok(I.slashCommands(cfg, "").some((c) => c.name === "clear"));
});

test("syncMenu·pickMenu: /는 일반 글로 들어가고(칩 아님), @는 그대로 칩이며, 글을 못 보낼 방에서는 메뉴가 없다", () => {
  const methods = [cut("  syncMenu(c) {", "  // Enter in the box:")].join("\n");
  const Desk = new Function("slashQuery", "slashMenu", "mentionQuery", "leaderMenu", "soloMode", "namesMemo", "composeChat", "PO_OTHER", "SLASH_TTL_MS", `return class Desk {
    constructor(v) { this.v = v; this.menu = null; this.slashCache = new Map(); this.slashBusy = new Set(); this.loads = []; this.chat = null; }
    view() { return this.v; } liveTerms() { return []; }
    async loadSlash(room) { this.loads.push(room); }
    ${methods.replace(/async loadSlash[\s\S]*?\n  }\n\n  \/\/ Puts/, "// Puts")}
  }`)(I.slashQuery, I.slashMenu, I.mentionQuery, () => [{ id: "lead-a", label: "lead-a", sub: "" }], () => false, () => ({}), (x) => x.text, "~", 60000);
  const box = (text, cursor = text.length) => ({
    text, r: { start: cursor, end: cursor }, content() { return { text: this.text, tokens: [] }; }, selected_range() { return this.r; },
    set_value(x) { this.text = x; }, set_selected_range(r) { this.r = r; }, focus() {},
    replace_range_with_token(range, token) { this.token = token; },
  });
  const c = { notify() {} };
  const ok = new Desk({ pick: "po-a", tabs: [{ id: "po-a" }] });
  ok.chat = box("/co");
  ok.slashCache.set("po-a", { at: Date.now(), list: [{ name: "compact", desc: "x" }, { name: "clear", desc: "y" }] });
  ok.syncMenu(c);
  assert.equal(ok.menu.kind, "slash");
  assert.deepEqual(ok.menu.items.map((x) => x.id), ["compact"]);
  ok.pickMenu(0, c);
  assert.equal(ok.chat.text, "/compact ");
  assert.equal(ok.chat.token, undefined);
  assert.deepEqual(ok.chat.r, { start: 9, end: 9 });
  assert.equal(ok.menu, null);

  const mention = new Desk({ pick: "po-a", tabs: [{ id: "po-a" }] });
  mention.chat = box("hi @");
  mention.syncMenu(c);
  assert.equal(mention.menu.kind, "mention");
  mention.pickMenu(0, c);
  assert.equal(mention.chat.token.text, "@lead-a ");

  for (const v of [{ pick: "~", tabs: [{ id: "~" }] }, { pick: "po-a", tabs: [{ id: "po-a", off: true }] }, { pick: "po-a", tabs: [{ id: "po-a", ghost: true }] }]) {
    const d = new Desk(v);
    d.chat = box("/");
    d.slashCache.set(v.pick, { at: Date.now(), list: [{ name: "clear", desc: "" }] });
    d.syncMenu(c);
    assert.equal(d.menu, null);
  }
  const cold = new Desk({ pick: "po-a", tabs: [{ id: "po-a" }] });
  cold.chat = box("/");
  cold.syncMenu(c);
  assert.deepEqual(cold.loads, ["po-a"]);
  assert.equal(cold.menu, null);
});

test("내장 메뉴에는 창을 띄우는 명령이 없다(/cost 창이 데스크 글을 막은 일)", () => {
  for (const name of Object.keys(I.SLASH_BUILTIN)) assert.ok(!I.SLASH_PANEL.has(name), name);
  assert.ok(!I.SLASH_BUILTIN.cost && !I.SLASH_BUILTIN.model && !I.SLASH_BUILTIN.config);
});

test("slashPanel: 창을 띄우는 내장 명령만 막고, 같은 이름의 내 명령·경로·일반 글은 막지 않는다", () => {
  assert.equal(I.slashPanel("/cost"), "cost");
  assert.equal(I.slashPanel("  /Model opus"), "model");
  assert.equal(I.slashPanel("/exit\n"), "exit");
  assert.equal(I.slashPanel("/clear"), "");
  assert.equal(I.slashPanel("/리더 시작"), "");
  assert.equal(I.slashPanel("/costs"), "");
  assert.equal(I.slashPanel("/Users/me/cost"), "");
  assert.equal(I.slashPanel("see /cost"), "");
  assert.equal(I.slashPanel("/status", ["status"]), "");
  assert.equal(I.slashPanel(""), "");
});

test("sendChat: 창을 띄우는 명령은 붙여 넣기 전에 멈추고 글은 입력칸에 남긴다", () => {
  const body = cut("  sendChat(c) {", "\n  }\n");
  const i = body.indexOf("slashPanel("), j = body.indexOf("this.deliver(");
  assert.ok(i > 0 && (j < 0 || i < j));
  assert.match(body.slice(i, i + 600), /return;/);
  assert.match(body.slice(i, i + 600), /builtin/);
});
