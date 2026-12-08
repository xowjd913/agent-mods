"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");

test("main.js: a background redraw waits for the last draw to age (SOFT_GAP_MS), in softNotify and pinTick", () => {
  assert.match(src, /const SOFT_GAP_MS = 700;/);
  assert.match(src, /softNotify\(cx, why = "\?"\) \{\s+if \(quietNow\(this\.ui, Date\.now\(\)\) \|\| !gapOk\(this\)\) \{ this\.dirty = true; this\.dirtyWhy \|\|= why; return; \}/);
  assert.match(src, /this\.dirty && !quietNow\(this\.ui, Date\.now\(\)\) && gapOk\(this\)/);
});


test("사람의 방 전환·전송 직후에는 배경 다시 그리기를 더 오래 미룬다(가장 무거운 그리기가 겹쳐 끊기지 않게)", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(src, /const SETTLE_MS = 3000, SETTLE_GAP_MS = 2000;/);
  assert.match(src, /const gapOk = [^\n]*SETTLE_GAP_MS : SOFT_GAP_MS/);
  assert.equal((src.match(/this\.settleAt = Date\.now\(\);/g) || []).length, 2);
  assert.match(src, /sendChat\(c\) \{[\s\S]{0,120}this\.settleAt = this\.sentAt;/);
});
