// node --test herdr/test/inbox-spotify.test.mjs
// #299: the pure parts of the Spotify card. The card itself (osascript, the artwork fetch, how it draws) is checked in the real app.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseNowPlaying, fmtElapsed, fmtRemaining, progressPct, artOk, artFile, controlScript, playTrackScript, trackIdOk, pushRecent, parseRecent, keepArtFiles, NOW_PLAYING_SCRIPT } from "../mods/inbox/spotify.js";

const ART = "https://i.scdn.co/image/ab67616d0000b273abcDEF123";
const ID = "spotify:track:2ijd8TxIejDlpzdJLGWSxt";

test("parseNowPlaying: 재생 중 한 줄", () => {
  const r = parseNowPlaying(`playing|nothing left 2 say|camoufly|117.13|195891|${ART}|${ID}\n`);
  assert.deepEqual(r, { state: "playing", name: "nothing left 2 say", artist: "camoufly", position: 117.13, duration: 195.891, art: ART, id: ID });
});

test("parseNowPlaying: 일시정지는 보이고, 꺼짐/정지/오류는 null", () => {
  assert.equal(parseNowPlaying(`paused|a|b|1|2000|${ART}|${ID}`).state, "paused");
  for (const out of ["off", "off\n", "", null, undefined, `stopped|a|b|0|2000|${ART}|${ID}`, "execution error: Spotify got an error: (-1728)", "playing|only|three", `playing|a|b|1|2000|${ART}`]) assert.equal(parseNowPlaying(out), null);
});

test("parseNowPlaying: 쉼표 소수와 곡명 속 '|'는 죽지 않는다", () => {
  assert.equal(parseNowPlaying(`playing|a|b|117,13|195891|${ART}|${ID}`).position, 117.13);
  const r = parseNowPlaying(`playing|a | b|artist|3|4000|${ART}|${ID}`);
  assert.equal(r.name, "a | b");
  assert.equal(r.artist, "artist");
});

test("parseNowPlaying: 위치는 길이를 넘지 않고, 아티스트·그림이 비어도 된다", () => {
  const r = parseNowPlaying("playing|song||999|5000||");
  assert.equal(r.position, 5);
  assert.equal(r.artist, "");
  assert.equal(r.art, "");
  assert.equal(parseNowPlaying("playing|song|x|abc|oops||").position, 0);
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

test("Inbox: 카드는 init에서 한 번 만들고 render에서는 만들지 않는다", () => {
  const main = fs.readFileSync(new URL("../mods/inbox/main.js", import.meta.url), "utf8");
  assert.equal((main.match(/cx\.new\(SpotifyCard\)/g) || []).length, 1);
  const head = main.slice(0, main.indexOf("cx.new(SpotifyCard)"));
  assert.equal([...head.matchAll(/\n  ([A-Za-z]+)\([^)\n]*\) \{\n/g)].pop()[1], "init");
  // the card is a footer of the non-scrolling nav-rail, below the scrolling list (not inside it)
  assert.match(main, /id\("nav-rail"\)[^\n]*\n\s*\.child\(list\)\n\s*\.when\(Boolean\(this\.spotify\)[^\n]*el\.child\(this\.spotify\)/);
  assert.doesNotMatch(main, /\.children\(this\.agSection\(t\)\)[^\n]*\n\s*\.when\(Boolean\(this\.spotify\)/);
});

test("parseNowPlaying: 곡 id는 track 형식만, 아니면 null (재생 목록·로컬 파일·광고)", () => {
  assert.equal(parseNowPlaying(`playing|a|b|1|2000|${ART}|${ID}`).id, ID);
  for (const bad of ["", "spotify:local:a:b:c:1", "spotify:episode:2ijd8TxIejDlpzdJLGWSxt", "spotify:ad:000", `${ID}" & quit`, "spotify:track:short"]) assert.equal(parseNowPlaying(`playing|a|b|1|2000|${ART}|${bad}`).id, null, bad);
  assert.match(NOW_PLAYING_SCRIPT, /id of current track\)$/m);
});

const entry = (n) => ({ id: `spotify:track:${String(n).padStart(12, "0")}`, name: `t${n}`, artist: "a", art: "" });

test("pushRecent: 맨 앞에 넣고, 같은 곡은 한 번만 맨 위로, 개수 제한", () => {
  assert.deepEqual(pushRecent([], entry(1)), [entry(1)]);
  assert.deepEqual(pushRecent([entry(1), entry(2)], entry(3)).map((e) => e.name), ["t3", "t1", "t2"]);
  assert.deepEqual(pushRecent([entry(1), entry(2), entry(3)], { ...entry(3), name: "new" }).map((e) => e.name), ["new", "t1", "t2"]);
  const full = Array.from({ length: 20 }, (_, i) => entry(i));
  const next = pushRecent(full, entry(99));
  assert.equal(next.length, 20);
  assert.equal(next[0].name, "t99");
  assert.equal(next.at(-1).name, "t18");
  assert.equal(pushRecent(full, entry(5), 3).length, 3);
  assert.equal(full.length, 20); // the argument is left alone
});

test("parseRecent: 없거나 깨진 파일은 빈 목록, 잘못된 항목·중복은 버림", () => {
  for (const bad of [null, "", "{", "{}", "42", "null"]) assert.deepEqual(parseRecent(bad), []);
  const good = { id: ID, name: "n", artist: "a", art: ART };
  const text = JSON.stringify([good, good, { ...good, id: "spotify:local:x" }, { ...good, id: `${ID}2`, name: "" }, null, 5, { ...good, id: "spotify:track:abcdefghij", artist: 1, art: "http://evil/x" }]);
  assert.deepEqual(parseRecent(text), [good, { id: "spotify:track:abcdefghij", name: "n", artist: "", art: "" }]);
  assert.equal(parseRecent(JSON.stringify(Array.from({ length: 30 }, (_, i) => entry(i)))).length, 20);
});

test("playTrackScript: 검증된 track id만, 주입 시도는 null", () => {
  assert.equal(trackIdOk(ID), true);
  const sc = playTrackScript(ID);
  assert.ok(sc.startsWith('if application "Spotify" is running then'));
  assert.ok(sc.includes(`play track "${ID}"`));
  assert.ok(sc.includes("tell application f to activate"), "앞에 있던 앱을 되돌린다");
  assert.ok(sc.includes("set shuffling to s"), "셔플 설정을 되돌린다");
  for (const bad of ['spotify:track:abc" & quit', `${ID}" & quit`, `${ID}\n`, "spotify:track:", "spotify:local:a:b:c:1", "", null, undefined, 5]) assert.equal(playTrackScript(bad), null, String(bad));
});

test("keepArtFiles: 지금 곡과 목록의 그림 파일만 남기고, 쓸 수 없는 주소는 뺀다", () => {
  const art = (s) => `https://i.scdn.co/image/${s}`;
  const list = [{ ...entry(1), art: art("aaa") }, { ...entry(2), art: "" }, { ...entry(3), art: art("bbb") }];
  assert.deepEqual(keepArtFiles(art("ccc"), list), ["sp-ccc.jpg", "sp-aaa.jpg", "sp-bbb.jpg"]);
  assert.deepEqual(keepArtFiles("", []), []);
  assert.deepEqual(keepArtFiles("https://evil.com/x", list), ["sp-aaa.jpg", "sp-bbb.jpg"]);
});
