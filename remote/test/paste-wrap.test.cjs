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
  assert.match(APP, /if \(r\.file === "po" && r\.kind === "me" && typeof r\.body === "string"\) \{\n\s+r\.body = unwrapTags\(r\.body\);/); // addRecs, for a bridge from before the fix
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

test("#488 phone channel: 스레드 and 터미널 are header icons, no rows of their own above the timeline", () => {
  assert.match(APP, /return c \? \[threadsBtn\(v\.id, threadsBtnText\(tsum\.open\), tsum\), termBtn\(\{ hub: c\.hub \}, "코디네이터 터미널"\)\] : \[\];/);
  assert.match(APP, /if \(v\.type === "lead"\) return \[termBtn\(\{ agent: v\.name \}/);
  assert.match(APP, /\$\("acts"\)\.replaceChildren\(\.\.\.headActs\(D, v\)\)/);
  assert.doesNotMatch(APP, /h\("div", "stick"|ctlBar\(|🖥 터미널 보기/);
  assert.match(APP, /header\(derive\(\), false\); \}, 30000\)/, "the 30 s 꺼짐 refresh does not ask the desk for threads");
  const html = fs.readFileSync(path.join(__dirname, "../pwa/index.html"), "utf8");
  assert.match(html, /<div id="acts" class="acts"><\/div>\s*<button id="conn"/);
  const css = fs.readFileSync(path.join(__dirname, "../pwa/style.css"), "utf8");
  assert.match(css, /\.conn\.dotonly #connText \{ display: none; \}/);
  assert.match(APP, /"conn " \+ connCls\(A\) \+ \(tab \? "" : " dotonly"\)/);
  assert.match(APP, /setAttribute\("aria-label", `연결 상태 보기 · \$\{\$\("connText"\)\.textContent\}`\)/); // the dot still says the state to a screen reader
});

// #483: the desk's answer line ("Panel answer (…) for …") that the hook records as a me line is not what the person wrote.
const ANS = (text, agent = "dev-482") => bridge.answerLine(bridge.loadNames("/nonexistent", { HOME: "/nonexistent" }).answerLine, "decision", agent, text, "https://x/y/pull/2");
const CTX = '[Reply in the thread of your earlier message: "결정이 필요합니다…"]\n';

test("#483 relayLine: the answer line, plain or wrapped, becomes the person's words; any other line is not one", async () => {
  const { relayLine, stripAttach } = await chat_();
  const text = "결정이 필요한 부분은 니 추천대로가", line = ANS(text);
  const want = { agent: "dev-482", kind: "decision", body: text };
  assert.deepEqual(relayLine(undefined, line), want);
  assert.deepEqual(relayLine(undefined, `<pasted_content id="47e4">\n${line}\n</pasted_content id="47e4">`), want);
  assert.deepEqual(relayLine(undefined, `<\\pasted_content id="47e4">\n${line}\n<\\/pasted_content id="47e4">`), want);
  assert.deepEqual(relayLine(undefined, `<pasted_content id="1">\n${line}\n${IMG}\n</pasted_content id="1">`)?.body, `${text}\n${IMG}`);
  assert.equal(relayLine(undefined, `${CTX}${line}`)?.body, `${CTX}${text}`); // a thread reply keeps its context line, so poThreads still places it
  assert.equal(stripAttach(relayLine(undefined, `${CTX}${line}`).body), text);
  assert.equal(relayLine(undefined, "그냥 한 줄"), null);
  assert.equal(relayLine(undefined, `내가 쓴 글: ${line}`), null);
  const other = '답({kind}) {agent} -> "{text}"{ / {link}}';
  assert.equal(relayLine(other, bridge.answerLine(other, "answer", "lead-b", "네", ""))?.body, "네");
  assert.equal(relayLine(other, line), null);
});

test("#483 relayDupIn: hidden only while the person's own bubble for that agent carries the same answer, inside the time window", async () => {
  const { relayLine, relayDupIn, ownAnswerIn } = await chat_();
  const T = Date.parse("2026-12-19T07:56:00.000Z"), text = "결정이 필요한 부분은 니 추천대로가";
  const hubLine = (raw, at = T) => { const v = relayLine(undefined, raw); return { kind: "me", at, body: v.body, relay: v.agent }; };
  const r = hubLine(ANS(text));
  const mine = (over = {}) => ({ key: "ag:dev-482", at: T - 2000, text, ...over });
  assert.equal(relayDupIn(r, [mine()], []), true); // this phone's bubble
  assert.equal(relayDupIn(r, [], [{ to: "dev-482", ms: T - 2000, text }]), true); // the desk's
  assert.equal(relayDupIn(hubLine(`<pasted_content id="1">\n${ANS(text)}\n</pasted_content id="1">`), [mine()], []), true);
  assert.equal(relayDupIn(r, [], []), false); // answered at the desk or another phone: the relay line stays, as the words only
  assert.equal(r.body, text);
  assert.equal(relayDupIn(r, [mine({ key: "ag:dev-9" })], []), false); // another agent
  assert.equal(relayDupIn(r, [mine({ text: "다른 답" })], []), false);
  assert.equal(relayDupIn({ kind: "me", at: T, body: text }, [mine()], []), false); // not a relay line
  assert.equal(relayDupIn({ ...r, hc: "dev-1" }, [mine()], []), false);
  // window: the bubble may be up to 60 s after the hub line, and up to 11 min before it
  assert.equal(ownAnswerIn([mine({ at: T + 60e3 })], [], "dev-482", text, T), true);
  assert.equal(ownAnswerIn([mine({ at: T + 60e3 + 1 })], [], "dev-482", text, T), false);
  assert.equal(ownAnswerIn([mine({ at: T - 11 * 60e3 })], [], "dev-482", text, T), true);
  assert.equal(ownAnswerIn([mine({ at: T - 11 * 60e3 - 1 })], [], "dev-482", text, T), false);
});

test("#483 quotes and several lines in the answer: one line on the wire, read back as the words, matching the sent bubble", async () => {
  const { relayLine, relayDupIn } = await chat_();
  const T = Date.parse("2026-12-19T07:56:00.000Z");
  const quoted = '"1안"으로 가고 "나머지"는 보류';
  assert.equal(relayLine(undefined, ANS(quoted)).body, quoted);
  assert.equal(relayDupIn({ kind: "me", at: T, ...(({ body, agent }) => ({ body, relay: agent }))(relayLine(undefined, ANS(quoted))) }, [{ key: "ag:dev-482", at: T, text: quoted }], []), true);
  const multi = "첫 줄\n둘째 줄\n\n셋째 줄"; // the desk folds line breaks into spaces before pasting
  const v = relayLine(undefined, ANS(multi));
  assert.equal(v.body, "첫 줄 둘째 줄 셋째 줄");
  assert.equal(relayDupIn({ kind: "me", at: T, body: v.body, relay: v.agent }, [{ key: "ag:dev-482", at: T, text: "첫 줄 둘째 줄 셋째 줄" }], []), true);
  assert.equal(relayDupIn({ kind: "me", at: T, body: v.body, relay: v.agent }, [{ key: "ag:dev-482", at: T, text: multi }], []), true); // the sent bubble keeps its breaks: whitespace is folded
});

test("#483 phone wiring: each desk's own template, and every place the hub's me lines are counted skips the hidden relay line", () => {
  assert.match(APP, /relayLine\(d\.meta\?\.answerLine, r\.body\)/);
  assert.doesNotMatch(APP, /relayLine\(A\.meta/);
  for (const re of [/c\.last = r;/, /for \(const r of hub\) if \(r\.kind === "me" && !r\.hc && !relayDup\(r, d\)\) \{\n\s+msgs\.push/, /if \(relayDup\(r\)\) \{ usedPid/, /\|\| relayDup\(r\)\) continue;/, /r\.relay === name && relayDup\(r\)/, /!relayDup\(r\)\) \{\n\s+out\.push/]) assert.match(APP, re);
});

test("#483 the desk is right: a wrapped relay line is one message with the sent answer (the hook line matches the record's line)", () => {
  const line = ANS("결정이 필요한 부분은 니 추천대로가");
  const m = { text: "결정이 필요한 부분은 니 추천대로가", line };
  for (const raw of [line, `<pasted_content id="47e4">\n${line}\n</pasted_content id="47e4">`]) assert.equal(desk.hookProved([{ ms: 1, text: desk.unwrapTags(raw) }], { ...m, ms: 1 }), true);
});
