// #225: the chat's own palette (light and dark): node --test herdr/test/inbox-palette.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const block = src.slice(src.indexOf("const CHAT_PALETTE = {"), src.indexOf("// A stable color per leader name"));
const P = new Function(`${block}\nreturn { CHAT_PALETTE, lightTheme, chatTheme };`)();

test("밝은 테마면 흰 바탕, 어두운 테마면 검은 바탕 색표를 덮는다", () => {
  const light = P.chatTheme({ background: "#fafafa", working: "#2a9d4b", ansi4: "#0000ff" });
  assert.equal(light.chrome, "#ffffff");
  assert.equal(light.foreground, "#24292e");
  assert.equal(light.solid, "#24292e");
  const dark = P.chatTheme({ background: "#101010", working: "#2a9d4b" });
  assert.equal(dark.chrome, "#1a1a1a");
  assert.equal(dark.foreground, "#e0e4e8");
});

test("상태 색과 ANSI 색은 호스트 테마 그대로 둔다", () => {
  const t = P.chatTheme({ background: "#ffffff", working: "#2a9d4b", blocked: "#d14", ansi4: "#0000ff" });
  assert.equal(t.working, "#2a9d4b");
  assert.equal(t.blocked, "#d14");
  assert.equal(t.ansi4, "#0000ff");
});

test("배경 색을 읽지 못하면 어두운 색표로 둔다", () => {
  assert.equal(P.lightTheme({}), false);
  assert.equal(P.lightTheme({ background: "rgb(1,2,3)" }), false);
  assert.equal(P.chatTheme({}).chrome, "#1a1a1a");
});

test("두 색표는 같은 이름을 모두 채우고, 값은 6자리 hex다 (뒤에 알파 두 자리를 붙여 쓴다)", () => {
  const { light, dark } = P.CHAT_PALETTE;
  assert.deepEqual(Object.keys(light).sort(), Object.keys(dark).sort());
  for (const v of [...Object.values(light), ...Object.values(dark)]) assert.match(v, /^#[0-9a-f]{6}$/);
});

test("창 바탕(shell)은 패널과 조금 다르다: 밝으면 따뜻한 회색, 어두우면 패널보다 조금 더 어둡다", () => {
  const { light, dark } = P.CHAT_PALETTE;
  const lum = (h) => parseInt(h.slice(1, 3), 16) + parseInt(h.slice(3, 5), 16) + parseInt(h.slice(5, 7), 16);
  assert.ok(lum(light.shell) < lum(light.chrome) && lum(light.shell) > 600, light.shell);
  assert.ok(lum(dark.shell) < lum(dark.chrome), dark.shell);
});

test("UI 모드 화면은 창 바탕 위 둥근 패널이고, 보내기 단추는 solid 동그라미다", () => {
  const shell = src.slice(src.indexOf("  mainShell(t, v, cx) {"), src.indexOf("\n  openChDlg(c) {"));
  assert.match(shell, /\.bg\(t\.shell\)\.p\(SHELL_PAD\)/);
  assert.match(shell, /this\.onSize\(size\.width - 2 \* SHELL_PAD, c\)/);
  assert.match(shell, /this\.shellPanel\(t, "inbox-panel", /);
  assert.match(shell, /this\.shellPanel\(t, "agents-panel", /);
  assert.match(src, /shellPanel\(t, id, inner, w = null\) \{\n    const p = v_flex\(\)\.id\(id\)[^\n]*\.rounded\(PANEL_R\)\.bg\(t\.chrome\)\.overflow_hidden\(\);\n    return \(w == null \? p\.flex_1\(\) : p\.flex_none\(\)\.w\(w\)\)\.child\(inner\);/);
  assert.match(src, /id\("nav-rail"\)[^\n]*\.rounded\(PANEL_R\)\.bg\(t\.chrome\)/);
  assert.match(src, /id\("nav-slim"\)[^\n]*\.rounded\(PANEL_R\)\.bg\(t\.chrome\)/);
  assert.match(src, /id\("chat-send"\)[^\n]*\.rounded\(fz\(ICON_TIER\.bar\.box\) \/ 2\)[^\n]*\.bg\(off \? t\.hover : t\.solid\)/);
  assert.match(src, /svg\(OWN\("send"\)\)[^\n]*\.text_color\(off \? t\.dim : t\.solid_foreground\)/);
});

test("대화 화면과 PO 터미널 머리줄은 chatTheme으로 그린다", () => {
  assert.equal((src.match(/= theme\(\)/g) || []).length, 0);
  assert.equal((src.match(/chatTheme\(theme\(\)\)/g) || []).length, 2);
});
