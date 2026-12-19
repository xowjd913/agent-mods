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
const DESK = (() => new Function(`"use strict";\n${DESK_TREE.replace(/^export /gm, "")}\nreturn { roomSubtitle, roomWorkers };`)())();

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
  // a worker counts while its terminal is in the roster (workerCounts)
  assert.match(APP, /const liveWorkers = \(c\) => workerCounts\(c\?\.leaders, A\.meta\.roster\)\.live/);
  assert.doesNotMatch(APP, /코디네이터 \$\{hubW\}/, "the long coordinator phrase is out of the header");
  assert.match(APP, /\$\("sub"\)\.onclick = titleTap/);
  assert.match(APP, /\.\.\.chanInfo\(c\), h\("p", "", "알림 받을 범위"\)/, "the channel sheet starts with the info");
  for (const w of ["코디네이터", "워커 ${lw.length}명", "지금 일하는 중", "지금 일하는 곳이 없습니다"]) assert.ok(APP.includes(w), w);
});

test("review #494: an unknown roster hides the subtitle (and the alert), a known empty one is real", () => {
  assert.match(APP, /const rosterKnown = \(d = A\) => d\?\.meta\?\.got === true/);
  assert.match(APP, /d\.meta = \{ got: true, channels:/, "the first meta of the desktop marks the roster known");
  assert.match(APP, /if \(rosterKnown\(\)\) \{ const w = workerCounts\(c\?\.leaders, A\.meta\.roster\); sub\.append\(chanSubtitle\(w\.workers, w\.working\)\); \}/);
  assert.match(APP, /if \(!rosterKnown\(\)\) return null; \/\/ no roster yet/);
});

test("review #494: the subtitle is a button like the title (role, focus, label, Enter and Space)", () => {
  assert.match(APP, /for \(const el of \[t, sub\]\) \{[^]*?el\.setAttribute\("role", "button"\); el\.tabIndex = 0; el\.setAttribute\("aria-label", "자세히 · 알림 설정"\)/);
  assert.match(APP, /for \(const id of \["title", "sub"\]\) \$\(id\)\.onkeydown = /);
});

test("review #494: phone (bridge roster) and desk (terminals) count the same workers from the same terminals", async () => {
  const { workerCounts } = await chat();
  const bridge = require("../bridge/bridge.cjs");
  const terms = [
    { name: "dev-1", address: "t1", status: "working", state: "live" },
    { name: "dev-2", address: "t2", status: "idle", state: "live" },
    { name: "dev-3", address: "t3", status: "blocked", state: "live" },
    { name: "dev-4", address: "t4", status: "", state: "live" },
    { name: "dev-5", address: "t5", status: "working", state: "gone" },
    { name: "dev-6", address: "t6", status: "working" },
  ];
  const roster = await bridge.readRoster({ agentRole: "agent", labelRole: "role" }, async () => ({
    stdout: JSON.stringify({ terminals: terms.filter((t) => t.state !== "gone").map(({ name, status }) => ({ name, status })) }),
  }));
  const choices = ["dev-1", "dev-2", "dev-3", "dev-4", "dev-5", "dev-6", "dev-9"].map((id) => ({ id, label: id }));
  const phone = workerCounts(choices.map((x) => x.id), roster);
  const d = DESK.roomWorkers(choices, terms);
  assert.deepEqual([d.workers, d.working], [phone.workers, phone.working]);
  assert.deepEqual([d.workers, d.working], [4, 2], "dev-1 2 3 6 exist now; dev-1 and dev-6 work; dev-4 has no status, dev-5 is gone, dev-9 has no terminal");
});

test("workerCounts: roster terminals only, working by status; no roster means none", async () => {
  const { workerCounts } = await chat();
  assert.deepEqual(workerCounts(new Set(["a", "b", "c"]), { a: "working", b: "idle" }), { live: ["a", "b"], workers: 2, working: 1 });
  assert.deepEqual(workerCounts(undefined, undefined), { live: [], workers: 0, working: 0 });
});
