// node --test herdr/test/inbox-spotify.test.mjs
// #299: the pure parts of the Spotify card. The card itself (osascript, the artwork fetch, how it draws) is checked in the real app.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseNowPlaying, fmtElapsed, fmtRemaining, progressPct, artOk, artFile, controlScript, NOW_PLAYING_SCRIPT } from "../mods/inbox/spotify.js";

const ART = "https://i.scdn.co/image/ab67616d0000b273abcDEF123";

test("parseNowPlaying: 재생 중 한 줄", () => {
  const r = parseNowPlaying(`playing|nothing left 2 say|camoufly|117.13|195891|${ART}\n`);
  assert.deepEqual(r, { state: "playing", name: "nothing left 2 say", artist: "camoufly", position: 117.13, duration: 195.891, art: ART });
});

test("parseNowPlaying: 일시정지는 보이고, 꺼짐/정지/오류는 null", () => {
  assert.equal(parseNowPlaying(`paused|a|b|1|2000|${ART}`).state, "paused");
  for (const out of ["off", "off\n", "", null, undefined, `stopped|a|b|0|2000|${ART}`, "execution error: Spotify got an error: (-1728)", "playing|only|three"]) assert.equal(parseNowPlaying(out), null);
});

test("parseNowPlaying: 쉼표 소수와 곡명 속 '|'는 죽지 않는다", () => {
  assert.equal(parseNowPlaying(`playing|a|b|117,13|195891|${ART}`).position, 117.13);
  const r = parseNowPlaying(`playing|a | b|artist|3|4000|${ART}`);
  assert.equal(r.name, "a | b");
  assert.equal(r.artist, "artist");
});

test("parseNowPlaying: 위치는 길이를 넘지 않고, 아티스트·그림이 비어도 된다", () => {
  const r = parseNowPlaying("playing|song||999|5000|");
  assert.equal(r.position, 5);
  assert.equal(r.artist, "");
  assert.equal(r.art, "");
  assert.equal(parseNowPlaying("playing|song|x|abc|oops|").position, 0);
});

test("시간 표기: m:ss, −m:ss, 막대 비율", () => {
  assert.equal(fmtElapsed(0), "0:00");
  assert.equal(fmtElapsed(117.9), "1:57");
  assert.equal(fmtElapsed(3725), "62:05");
  assert.equal(fmtRemaining(117.13, 195.891), "\u22121:18");
  assert.equal(fmtRemaining(200, 195), "\u22120:00");
  assert.equal(progressPct(50, 200), 25);
  assert.equal(progressPct(5, 0), 0);
  assert.equal(progressPct(300, 200), 100);
});

test("artFile/artOk: i.scdn.co만, 마지막 경로 조각을 영숫자로", () => {
  assert.equal(artOk(ART), true);
  assert.equal(artFile(ART), "sp-ab67616d0000b273abcDEF123.jpg");
  assert.equal(artFile(`${ART}?x=1#y`), "sp-ab67616d0000b273abcDEF123.jpg");
  assert.equal(artFile("https://i.scdn.co/image/a-b_c.d"), "sp-abcd.jpg");
  for (const bad of ["", null, "http://i.scdn.co/image/abc", "https://evil.com/i.scdn.co/image/abc", "https://i.scdn.co.evil.com/image/abc", "https://i.scdn.co/", "https://i.scdn.co/image/--", "file:///etc/passwd", "https://i.scdn.co/image/a b"]) assert.equal(artFile(bad), null, String(bad));
});

test("스크립트: Spotify를 켜지 않도록 is running으로 감싸고, 제어는 세 가지뿐", () => {
  assert.match(NOW_PLAYING_SCRIPT, /is running/);
  assert.match(controlScript("playpause"), /is running.*playpause/);
  assert.match(controlScript("next"), /next track/);
  assert.match(controlScript("previous"), /previous track/);
  assert.equal(controlScript("quit"), null);
});

test("Inbox: 카드는 spMake 한 곳에서만 만들고, init과 타이머가 부르며 render에서는 만들지 않는다", () => {
  const main = fs.readFileSync(new URL("../mods/inbox/main.js", import.meta.url), "utf8");
  assert.equal((main.match(/cx\.new\(SpotifyCard\)/g) || []).length, 1);
  const head = main.slice(0, main.indexOf("cx.new(SpotifyCard)"));
  assert.equal([...head.matchAll(/\n  ([A-Za-z]+)\([^)\n]*\) \{\n/g)].pop()[1], "spMake");
  const init = main.slice(main.indexOf("\n  init(_props, cx) {") + 1);
  const initBody = init.slice(0, init.search(/\n  [A-Za-z]+\([^)\n]*\) \{\n/));
  assert.match(initBody, /this\.spMake\(cx\);/);
  // window() can be null in init right after Herdr starts: a timer must try again, or the sidebar never gets the card
  assert.match(initBody, /cx\.timer\.every\([^\n]*this\.spMake\(cx\)/);
  assert.match(main, /spMake\(cx\) \{\n[^]*?if \(!w\) \{[^\n]*return false; \}/);
  // the card is a footer of the non-scrolling nav-rail, below the scrolling list (not inside it)
  assert.match(main, /id\("nav-rail"\)[^\n]*\n\s*\.child\(list\)\n\s*\.when\(Boolean\(this\.spotify\)[^\n]*el\.child\(this\.spotify\)/);
  assert.doesNotMatch(main, /\.children\(this\.agSection\(t\)\)[^\n]*\n\s*\.when\(Boolean\(this\.spotify\)/);
  // the coordinator block (navPo) sits inside the scrolling list; the card and its inline fallback stay after the list in the rail
  const rail = main.slice(main.indexOf("\n  navRail(t, v) {"), main.indexOf("\n  spMake(cx) {"));
  assert.ok(rail.indexOf("this.navPo(t, v)") < rail.indexOf(".child(list)"));
  assert.ok(rail.indexOf(".child(list)") < rail.indexOf("el.child(this.spotify)"));
  assert.match(rail, /\.children\(\[this\.spInline\(t\)\]\.filter\(Boolean\)\)/);
});

test("readPoll: 결과 없음·실패·권한 거부를 나눈다", async () => {
  const { readPoll } = await import("../mods/inbox/spotify.js");
  assert.equal(readPoll({ code: 0, stdout: `playing|a|b|1|2000|${ART}` }).info.name, "a");
  assert.deepEqual(readPoll({ code: 0, stdout: "off" }), { info: null, err: null, denied: false });
  assert.equal(readPoll(null).err.startsWith("no result"), true);
  const d = readPoll({ code: 1, stderr: "execution error: Not authorized to send Apple events to Spotify. (-1743)\n" });
  assert.equal(d.denied, true);
  assert.equal(d.info, null);
  assert.equal(readPoll({ code: 1, stderr: "execution error: Spotify got an error: (-1728)" }).denied, false);
});
