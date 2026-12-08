"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");

test("main.js: a background redraw waits for the last draw to age (SOFT_GAP_MS), in softNotify and pinTick", () => {
  assert.match(src, /const SOFT_GAP_MS = 700;/);
  assert.match(src, /softNotify\(cx, why = "\?"\) \{[\s\S]{0,200}if \(quietNow\(this\.ui, now\) \|\| !gapOk\(this\) \|\| !burstOk\(this, now\)\) \{ this\.dirty = true; this\.dirtyWhy \|\|= why; return; \}/);
  assert.match(src, /this\.dirty && !quietNow\(this\.ui, Date\.now\(\)\) && gapOk\(this\) && burstOk\(this\)/);
});


test("사람의 방 전환·전송 직후에는 배경 다시 그리기를 더 오래 미룬다(가장 무거운 그리기가 겹쳐 끊기지 않게)", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(src, /const SETTLE_MS = 3000, SETTLE_GAP_MS = 2000;/);
  assert.match(src, /const gapOk = [^\n]*SETTLE_GAP_MS : SOFT_GAP_MS/);
  assert.equal((src.match(/this\.settleAt = Date\.now\(\);/g) || []).length, 2);
  assert.match(src, /sendChat\(c\) \{[\s\S]{0,120}this\.settleAt = this\.sentAt;/);
});


// #255: a burst of host changes (statuses landing a second apart) gives one draw after it settles, not one per change.
test("호스트 변화 묶음은 조용해진 뒤 한 번만 다시 그린다(BURST_QUIET_MS, 최대 BURST_MAX_MS)", () => {
  const pick = (re) => { const m = src.match(re); assert.ok(m, String(re)); return m[0]; };
  const consts = pick(/const BURST_QUIET_MS = \d+, BURST_MAX_MS = \d+;\nconst burstWhy = [^\n]*\nconst burstOk = [^\n]*/);
  const body = pick(/  softNotify\(cx, why = "\?"\) \{[\s\S]*?\n  \}/);
  let now = 0, sent = [];
  const mk = new Function("Date", "quietNow", "gapOk", `${consts}\nreturn { burstOk, burstWhy, v: { noteReq(w) { this.last = w; }, ${body} } };`);
  const { burstOk, burstWhy, v } = mk({ now: () => now }, () => false, () => true);
  const cx = { notify: () => sent.push(v.last) };
  assert.ok(burstWhy("host:t1.status") && burstWhy("agents") && burstWhy("status") && !burstWhy("user") && !burstWhy("shared:x"));
  // a non-burst reason goes at once
  v.softNotify(cx, "user"); assert.deepEqual(sent, ["user"]);
  // three host changes 700 ms apart: held while they keep coming
  now = 1000; v.softNotify(cx, "host:t1.status");
  now = 1700; v.softNotify(cx, "agents");
  now = 2400; v.softNotify(cx, "host:t2.status");
  assert.deepEqual(sent, ["user"]); assert.equal(v.dirty, true); assert.equal(v.dirtyWhy, "host:t1.status");
  assert.equal(burstOk(v, 3000), false, "quiet for 600 ms only");
  assert.equal(burstOk(v, 3600), true, "quiet for BURST_QUIET_MS");
  // a burst that never pauses still draws by BURST_MAX_MS from its first change
  const w = { burst0: 1000, burstAt: 3400 };
  assert.equal(burstOk(w, 3400), false); assert.equal(burstOk(w, 3500), true);
  // once drawn, the next change starts a new burst (not measured from the old one)
  v.dirty = false; v.burst0 = 0;
  now = 10000; v.softNotify(cx, "status"); assert.equal(v.burst0, 10000); assert.deepEqual(sent, ["user"]);
});

test("pinTick이 보류한 다시 그리기를 보내면 묶음 시작을 지운다", () => {
  assert.match(src, /&& burstOk\(this\)\) \{ this\.dirty = false; this\.burst0 = 0;/);
});
