"use strict";
// #493 the channel header's one short grey line and the channel info sheet (phone), with the desk's same words.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const chat = () => import(pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
const APP = fs.readFileSync(path.join(__dirname, "../pwa/app.js"), "utf8");
const DESK_TREE = fs.readFileSync(path.join(__dirname, "../../herdr/mods/inbox/agenttree.js"), "utf8");
const DESK = (() => new Function(`"use strict";\n${DESK_TREE.replace(/^export /gm, "")}\nreturn { roomSubtitle };`)())();

test("chanSubtitle: the state now only, live workers", async () => {
  const { chanSubtitle } = await chat();
  assert.equal(chanSubtitle(11, 2), "작업 중 2 · 워커 11");
  assert.equal(chanSubtitle(11, 0), "워커 11");
  assert.equal(chanSubtitle(0, 0), "워커 없음");
  assert.equal(chanSubtitle(2, 5), "작업 중 2 · 워커 2");
  assert.equal(chanSubtitle(undefined, undefined), "워커 없음");
});

test("chanSubtitle: fits one line at a 360px phone (12px grey, beside the icons) even with the biggest numbers", async () => {
  const { chanSubtitle } = await chat();
  const longest = chanSubtitle(99, 99); // 12px Korean is about 12px a letter: 20 letters = 240px, the room the title column has beside 5 icons
  assert.ok(longest.length <= 20, longest);
  assert.ok(!/코디네이터|\(|Claude|Codex/.test(longest), "no model chip, no long phrases");
});

test("desk and phone give the same subtitle", async () => {
  const { chanSubtitle } = await chat();
  for (const [w, n] of [[11, 2], [11, 0], [0, 0], [1, 1], [4, 9]]) assert.equal(DESK.roomSubtitle(w, n), chanSubtitle(w, n));
});

test("workingNow: the working actors with what each does, idle ones left out", async () => {
  const { workingNow } = await chat();
  const live = {
    "po:hub": { s: "idle", crew: "working" },
    "dev-1": { s: "working", m: "리뷰 반영 중" },
    "dev-2": { s: "idle" },
    "dev-3": { s: "blocked", m: "english only" , uc: 1, u: ["리뷰어"] },
  };
  const rows = workingNow(["po:hub", "dev-1", "dev-2", "dev-3", "dev-9"], live, (a) => (a.startsWith("po:") ? "코디네이터" : a));
  assert.deepEqual(rows, [
    { who: "코디네이터", what: "팀원 작업 중", step: "" },
    { who: "dev-1", what: "작업 중", step: "리뷰 반영 중" },
    { who: "dev-3", what: "승인 대기", step: "서브 1개: 리뷰어" },
  ]);
  assert.deepEqual(workingNow(["dev-2"], live), []);
  assert.deepEqual(workingNow(null, null), []);
});

test("phone header and sheet: live workers, short subtitle, a tap on the subtitle opens the sheet", () => {
  assert.match(APP, /const liveWorkers = \(c\) => \[\.\.\.\(c\?\.leaders \?\? \[\]\)\]\.filter\(\(x\) => statusOf\(x\)\)/, "a worker counts while its terminal is in the roster");
  assert.match(APP, /chanSubtitle\(lw\.length, lw\.filter\(\(x\) => statusOf\(x\) === "working"\)\.length\)/);
  assert.doesNotMatch(APP, /코디네이터 \$\{hubW\}/, "the long coordinator phrase is out of the header");
  assert.match(APP, /\$\("sub"\)\.onclick = titleTap/);
  assert.match(APP, /\.\.\.chanInfo\(c\), h\("p", "", "알림 받을 범위"\)/, "the channel sheet starts with the info");
  for (const w of ["코디네이터", "워커 ${lw.length}명", "지금 일하는 중", "지금 일하는 곳이 없습니다"]) assert.ok(APP.includes(w), w);
});
