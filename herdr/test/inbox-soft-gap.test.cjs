"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");

test("main.js: a background redraw waits for the last draw to age (SOFT_GAP_MS), in softNotify and pinTick", () => {
  assert.match(src, /const SOFT_GAP_MS = 700;/);
  assert.match(src, /softNotify\(cx\) \{\s+if \(quietNow\(this\.ui, Date\.now\(\)\) \|\| Date\.now\(\) - this\.drawnAt < SOFT_GAP_MS\) \{ this\.dirty = true; return; \}/);
  assert.match(src, /this\.dirty && !quietNow\(this\.ui, Date\.now\(\)\) && Date\.now\(\) - this\.drawnAt >= SOFT_GAP_MS/);
});

test("main.js: a 더 보기 / 접기 click clears the pending redraw and logs itself", () => {
  assert.match(src, /this\.dirty = false;[^\n]*\n\s+this\.diag\(`more click: /);
});
