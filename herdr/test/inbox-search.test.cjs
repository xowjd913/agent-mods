"use strict";
// #324 the desk's Inbox search (Slack's search box): inboxSearchOf / searchSnipOf, and the box wiring in main.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const rep = (lead, ms, title, body = "") => ({ key: `r|${lead}|${ms}`, who: `l:${lead}`, ms, it: { kind: "done", title, body } });
const me = (lead, ms, text, extra = {}) => ({ key: `me|${ms}|${text}`, who: "me", ms, text, to: lead, ...extra });

test("검색: 모든 낱말이 든 줄만, 대소문자 무시, 워커 보고·내 말·코디네이터 말 모두", () => {
  const th = [{ lead: "lead-a", items: [rep("lead-a", 10, "PR 올림", "Login 버그 고침"), me("lead-a", 20, "login 다시 봐줘", { phone: true }), { key: "p|30", who: "po", ms: 30, text: "로그인 login 전달" }, { key: "w", wait: true, who: "l:lead-a", ms: 40, it: { title: "login" } }] }];
  const hits = I.inboxSearchOf({ id: "ch1" }, th, "LOGIN");
  assert.deepEqual(hits.map((x) => [x.who, x.ekey, x.phone]), [["lead-a", "r|lead-a|10", false], ["me", "me|20|login 다시 봐줘", true], ["po", "p|30", false]]);
  assert.deepEqual(I.inboxSearchOf({ id: "ch1" }, th, "login 버그").map((x) => x.ekey), ["r|lead-a|10"]);
  assert.deepEqual(I.inboxSearchOf({ id: "ch1" }, th, "  "), []);
  assert.equal(hits[0].key, "ch1|lead-a|r|lead-a|10");
});

test("검색: 조각은 첫 낱말 조금 앞에서 시작하고 찾은 말을 따로 준다", () => {
  const long = `${"가".repeat(60)} 찾을말 뒤쪽`;
  const s = I.searchSnipOf(long, ["찾을말"]);
  assert.equal(s.hit, "찾을말");
  assert.ok(s.pre.startsWith("…") && s.pre.length <= 26);
  assert.equal(s.post, " 뒤쪽");
  assert.deepEqual(I.searchSnipOf("Hello World", ["world"]), { pre: "Hello ", hit: "World", post: "" });
});

test("main.js: 받은함 검색 상자, 결과를 누르면 그 말로 워커 스레드를 연다, 같은 함수 사본", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(src, /this\.srch = InputState\.new\(/);
  assert.match(src, /Input\.new\(this\.srch\)/);
  assert.match(src, /hits\.map\(srow\)/);
  const cjs = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
  const pick = (s) => s.slice(s.indexOf("const SEARCH_MAX ="), s.indexOf("function inboxSearchOf(")) + s.slice(s.indexOf("function inboxSearchOf("), s.indexOf("\n}\n", s.indexOf("function inboxSearchOf(")));
  assert.equal(pick(src), pick(cjs));
});
