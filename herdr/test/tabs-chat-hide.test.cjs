// node --test herdr/test/tabs-chat-hide.test.cjs
// #290: 대화 화면(chat, `-ui` 레이아웃)에서는 탭 줄의 터미널 탭과 `+`가 숨는다. 모드 소스 검사만 한다(실제 그리기는 앱에서 확인).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const tabs = fs.readFileSync(path.join(__dirname, "..", "mods", "tabs-mine", "main.js"), "utf8");

test("대화 화면(#290): 탭 목록과 + 단추는 chat일 때 빠지고, 빈 칸(spacer)이 그 자리를 채운다", () => {
  assert.match(tabs, /const chat = Boolean\(modeTarget\(\)\?\.ui\);/);
  // the tab list is only built outside chat; chat gets a flex_1 spacer so the right-hand buttons stay right-aligned
  assert.match(tabs, /\.child\(chat \? div\(\)\.id\("tab-spacer"\)\.flex_1\(\)[^\n]*\n\s*: h_flex\(\)\.id\("tab-scroll"\)/);
  assert.match(tabs, /\.when\(!chat, el => el\.child\(button\("tab-new", "\+"/);
  // scrolling over the bar must not switch tabs while none are visible
  assert.match(tabs, /\.when\(!chat, el => el\.on_scroll_wheel\(e => this\.wheel\(e\)\)\)/);
  assert.doesNotMatch(tabs, /\n\s*\.on_scroll_wheel\(e => this\.wheel\(e\)\)/);
  // other buttons are not gated on chat
  assert.match(tabs, /"mode-switch"/);
  assert.match(tabs, /"settings-open"/);
  assert.match(tabs, /"sidebar-search"/);
});

test("대화 화면(#290): 탭 스크롤 기록은 chat에서 건너뛰어 터미널 모드로 돌아오면 활성 탭이 다시 보인다", () => {
  assert.match(tabs, /if \(!chat && \(selected !== this\.selected \|\| active !== this\.selectedIndex\)\) \{/);
  assert.ok(tabs.indexOf("const chat =") < tabs.indexOf("if (!chat && (selected"));
});
