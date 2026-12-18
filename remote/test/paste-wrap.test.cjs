"use strict";
// #471: a pasted message the coordinator's hook recorded with Claude Code's <pasted_content> wrapper shows once, without the tags.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const bridge = require("../bridge/bridge.cjs");
const desk = require("../../herdr/mods/inbox/inbox.cjs");

const chat_ = () => import(require("url").pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
const APP = fs.readFileSync(path.join(__dirname, "../pwa/app.js"), "utf8");
const SENT = "첫 줄입니다\n둘째 줄입니다";
const IMG = "[image: /Users/x/Library/Application Support/herdr/images/ab12cd34-photo.png — open it with the Read tool]";
const WRAPPED = [
  `<pasted_content id="47e4">\n${SENT}\n${IMG}\n</pasted_content id="47e4">`,
  `<\\pasted_content id="47e4">\n${SENT}\n${IMG}\n<\\/pasted_content id="47e4">`,
];
const meLine = (text) => JSON.stringify({ ts: "2026-12-18T09:00:00.000Z", kind: "me", pid: "p1", text });

test("bridge: a me line's body loses the paste wrapper, keeps its attachment line, and the hc sender is still read from the raw text", async () => {
  const { stripAttach } = await chat_();
  for (const raw of WRAPPED) {
    const { rec } = bridge.toRecord({ hub: "main" }, meLine(raw));
    assert.equal(rec.body, `${SENT}\n${IMG}`);
    assert.equal(rec.hc, undefined);
    assert.equal(stripAttach(rec.body), SENT); // the phone's mineMatched compares this with the sent text
  }
  const hc = bridge.toRecord({ hub: "main" }, meLine(`<pasted_content id="1">\n<hc from="t9 dev-7">\n[dev-7] 완료\nPR: 없음\n</hc>\n</pasted_content id="1">`)).rec;
  assert.equal(hc.hc, "dev-7");
  assert.equal(hc.body, "[dev-7] 완료\nPR: 없음");
  const say = bridge.toRecord({ hub: "main" }, JSON.stringify({ ts: "2026-12-18T09:00:00.000Z", kind: "say", pid: "p2", text: "<pasted_content id=\"2\">\n답\n</pasted_content id=\"2\">" })).rec;
  assert.match(say.body, /pasted_content/); // only the person's lines are hook-recorded with the wrapper
});

test("phone: unwrapTags is the desk's, and a wrapped hub copy matches the sent message after stripAttach", async () => {
  const { unwrapTags, stripAttach } = await chat_();
  const samples = [...WRAPPED, "plain", "a <pasted_content id=\"1\"> in a sentence stays", "<hc from=\"t1 x\">\nhi\n</hc>", "  <pasted_content id=\"9\">  \n\n\n\nx\n  </pasted_content id=\"9\">  ", "a\r\nb"];
  for (const s of samples) assert.equal(unwrapTags(s), desk.unwrapTags(s), JSON.stringify(s));
  for (const raw of WRAPPED) assert.equal(stripAttach(unwrapTags(raw)), SENT);
  assert.equal(stripAttach(WRAPPED[0]) === SENT, false); // why the old copy was shown twice
});

test("phone: a sent message with several empty lines in a row still matches its wrapped hub copy (mineSame)", async () => {
  const { unwrapTags, mineSame } = await chat_();
  const sent = "위\n\n\n\n아래  끝 ";
  const body = bridge.toRecord({ hub: "main" }, meLine(`<pasted_content id="5">\n${sent}\n${IMG}\n</pasted_content id="5">`)).rec.body;
  assert.equal(mineSame(body, sent), true);
  assert.equal(mineSame(unwrapTags(`<pasted_content id="5">\n${sent}\n</pasted_content id="5">`), sent), true);
  assert.equal(mineSame(body, "다른 글"), false);
  assert.match(APP, /mineSame\(r\.body, m\.text\)/);
  assert.match(APP, /if \(r\.file === "po" && r\.kind === "me" && typeof r\.body === "string"\) r\.body = unwrapTags\(r\.body\);/); // addRecs, for a bridge from before the fix
});

test("phone thread list: 유휴 and 해결됨 open by default when nothing is in progress; the person's choice wins", async () => {
  const { threadFolds } = await chat_();
  assert.deepEqual(threadFolds(0), { idle: true, done: true });
  assert.deepEqual(threadFolds(2), { idle: false, done: false });
  assert.deepEqual(threadFolds(0, false, null), { idle: false, done: true });
  assert.deepEqual(threadFolds(3, true, true), { idle: true, done: true });
  assert.match(APP, /let thr = null, thDone = null, thIdle = null, thMore = false;/);
  assert.match(APP, /const fold = threadFolds\(open\.length, thIdle, thDone\);/);
});

test("phone channel: the 스레드 button sits in the sticky block with 터미널 보기 and the leader chips", () => {
  assert.match(APP, /box\.append\(h\("div", "stick", tb, ctl, ls\.length \? h\("div", "strip"/);
  assert.doesNotMatch(APP, /if \(c\) box\.append\(threadsBtn\(/);
});
