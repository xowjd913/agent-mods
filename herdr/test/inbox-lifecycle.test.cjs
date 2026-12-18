// #192: a room outlives its PO (gray "꺼짐", history kept), a new Claude session shows a divider, archiving is explicit or by age.
// Pure rules only (+ source wiring asserts): that the desk really draws the gray room, the 보관함 and the divider is NOT verified here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const DAY = 86400000;
const line = (ms, sid, extra = {}) => ({ ts: new Date(ms).toISOString(), ms, kind: "say", text: "t", ...(sid === undefined ? {} : { sid }), ...extra });

test("hookLine: payload.session_id becomes sid (80 chars max); a payload without one has no sid key", () => {
  const base = { hook_event_name: "Stop", last_assistant_message: "done" };
  assert.equal(I.hookLine({ ...base, session_id: "abc-123" }, 1).sid, "abc-123");
  assert.equal(I.hookLine({ ...base, session_id: "x".repeat(200) }, 1).sid.length, 80);
  for (const bad of [undefined, "", 7, null]) assert.equal("sid" in I.hookLine({ ...base, session_id: bad }, 1), false, String(bad));
});

test("parsePoLines: sid is kept on say and me lines, and absent when the file line has none", () => {
  const ts = "2026-01-01T00:00:00Z";
  const text = [
    JSON.stringify({ ts, kind: "say", text: "a", sid: "s1" }),
    JSON.stringify({ ts: "2026-01-01T00:00:01Z", kind: "me", text: "b", sid: "s2", pid: "p" }),
    JSON.stringify({ ts: "2026-01-01T00:00:02Z", kind: "say", text: "c" }),
  ].join("\n");
  const out = I.parsePoLines(text);
  assert.deepEqual(out.map((x) => x.sid), ["s1", "s2", undefined]);
  assert.equal("sid" in out[2], false);
});

test("sessionBreaks: the first line of each new sid marks a break; no sid, the first sid, the same sid and a seen sid never do", () => {
  assert.deepEqual(I.sessionBreaks([]), []);
  assert.deepEqual(I.sessionBreaks(undefined), []);
  assert.deepEqual(I.sessionBreaks([line(1, "a"), line(2, "a")]), []);
  assert.deepEqual(I.sessionBreaks([line(1), line(2), line(3)]), []); // old lines without sid
  const b = I.sessionBreaks([line(1, "a"), line(2, "a"), line(3, "b"), line(4, "b"), line(5, "c")]);
  assert.deepEqual(b.map((x) => [x.index, x.ms]), [[2, 3], [4, 5]]);
  assert.equal(I.sessionBreaks([line(1, "a"), line(2), line(3, "b")]).length, 1); // a line without sid does not reset the last one
  assert.equal(I.sessionBreaks([line(1), line(2, "a")]).length, 0); // the first sid ever is not a break
  assert.equal(I.sessionBreaks([line(1, "a"), line(2, ""), line(3, 5), line(4, "a")]).length, 0);
});

test("sessionBreaks: two sessions writing alternately break once per session, not on every switch (#418)", () => {
  const b = I.sessionBreaks([line(1, "a"), line(2, "b"), line(3, "a"), line(4, "b"), line(5, "a"), line(6, "c"), line(7, "b")]);
  assert.deepEqual(b.map((x) => [x.index, x.ms]), [[1, 2], [5, 6]]);
});

test("timeline: a session break adds one thin 'sep' divider that never counts as unread; PO_OTHER gets none", () => {
  const says = [line(1000, "a"), line(2000, "b")];
  const t = I.timeline("p1", [], says, []);
  const seps = t.filter((e) => e.who === "sep");
  assert.equal(seps.length, 1);
  assert.equal(seps[0].text, "새 세션 시작 · 중재자");
  assert.equal(seps[0].wait, true);
  assert.equal(t.length, 3);
  assert.equal(t[1].who, "sep"); // the divider sits between the two sessions
  assert.equal(I.unreadCount(t, 0), 2); // the two messages count, the divider does not
  assert.equal(I.timeline(I.PO_OTHER, [], says, []).some((e) => e.who === "sep"), false);
  assert.equal(I.timeline("p1", [], [line(1, "a"), line(2, "a")], []).some((e) => e.who === "sep"), false);
});

test("offRooms: live rooms are never off; a PO with history and no live terminal is off", () => {
  const now = 100 * DAY;
  const r = I.offRooms({ histIds: ["a", "b", "c"], liveIds: ["a"], now, lastMsById: { a: now, b: now - DAY, c: now - 2 * DAY } });
  assert.deepEqual(r, { off: ["b", "c"], archived: [], auto: [] });
  assert.deepEqual(I.offRooms({}), { off: [], archived: [], auto: [] });
  assert.deepEqual(I.offRooms({ histIds: ["a", "a"], now: 5 }).off, ["a"]); // duplicate ids once
});

test("offRooms: archived by hand stays archived until the room has newer activity", () => {
  const now = 100 * DAY, at = now - DAY;
  assert.deepEqual(I.offRooms({ histIds: ["a"], now, archive: { a: at }, lastMsById: { a: at - 1000 } }).archived, ["a"]);
  assert.deepEqual(I.offRooms({ histIds: ["a"], now, archive: { a: at }, lastMsById: { a: at + 1000 } }), { off: ["a"], archived: [], auto: [] });
  assert.deepEqual(I.offRooms({ histIds: ["a"], now, archive: { a: at }, liveIds: ["a"] }), { off: [], archived: [], auto: [] }); // a live PO is not archived
});

test("offRooms: 7 days of silence archives by age; the boundary, an unknown time and a 꺼내기 (negative stamp) are kept off", () => {
  const now = 100 * DAY;
  const auto = (lastMs, archive = {}) => I.offRooms({ histIds: ["a"], now, archive, lastMsById: lastMs === undefined ? {} : { a: lastMs } }).auto;
  assert.deepEqual(auto(now - 7 * DAY - 1), ["a"]);
  assert.deepEqual(auto(now - 7 * DAY), []); // exactly 7 days is not "more than"
  assert.deepEqual(auto(undefined), []); // no activity time: never by age
  assert.deepEqual(I.offRooms({ histIds: ["a"], now, lastMsById: { a: now - 30 * DAY } }).archived, ["a"]);
  assert.deepEqual(auto(now - 30 * DAY, { a: -(now - DAY) }), []); // restored a day ago: not re-archived at once
  assert.deepEqual(auto(now - 30 * DAY, { a: -(now - 8 * DAY) }), ["a"]); // restored long ago and silent since
  assert.equal(I.offRooms({ histIds: ["a"], now, archive: { a: -(now - DAY) }, lastMsById: { a: now - 30 * DAY } }).off[0], "a");
  assert.equal(I.ROOM_ARCHIVE_DAYS, 7);
  assert.deepEqual(I.offRooms({ histIds: ["a"], now, lastMsById: { a: now - 3 * DAY }, days: 2 }).auto, ["a"]); // days is overridable
});

test("claudeGone: only a live shell with no claude in front that is not working or blocked", () => {
  const G = I.claudeGone, shell = { live: true, shell: true, pid: 0, status: "idle" };
  assert.equal(G(shell), true);
  assert.equal(G({ ...shell, pid: 42 }), false); // claude is in front
  assert.equal(G({ ...shell, status: "working" }), false);
  assert.equal(G({ ...shell, status: "blocked" }), false);
  assert.equal(G({ ...shell, shell: false }), false); // not a shell: unsure
  assert.equal(G({ ...shell, live: false }), false);
  assert.equal(G(null), false);
  assert.equal(G(undefined), false);
});

test("the new pure helpers are byte-identical in main.js and inbox.cjs (the chat block is duplicated)", () => {
  const CJS = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
  const block = (s) => s.slice(s.indexOf("// chat:begin"), s.indexOf("// chat:end"));
  assert.equal(block(MAIN), block(CJS));
  for (const name of ["sessionBreaks", "offRooms", "claudeGone", "ROOM_ARCHIVE_DAYS"]) assert.ok(block(MAIN).includes(name), name);
});

test("restartClaudeBlock / restartClaudeConfirm: a gone Claude (shell in front) may start fresh, and the confirm text says the room continues", () => {
  const term = { live: true, shell: true, keep: true, pid: 0, cwd: "/p", turn: 0 };
  const B = I.restartClaudeBlock;
  assert.ok(B({ po: "p", term }), "without `gone`, a shell with no claude is still refused");
  assert.equal(B({ po: "p", term, gone: true }), "");
  const C = I.restartClaudeConfirm;
  assert.match(C({ gone: true }), /새 세션 시작/);
  assert.doesNotMatch(C({}), /새 세션 시작/);
});

test("main.js wiring: archive key, off hints, divider row, gone detection, gone path of the Claude restart", () => {
  assert.match(MAIN, /const ARCHIVE_KEY = "inbox\.archive"/);
  assert.match(MAIN, /ROOM_OFF_HINT = "코디네이터가 꺼져 있습니다\. 'Claude 새로 시작'을 누르면 이어서 대화할 수 있어요"/);
  assert.match(MAIN, /if \(e\.who === "sep"\) return this\.sepRow\(t, e\)/);
  assert.match(MAIN, /this\.loadGone\?\.\(cx, terms\)/);
  assert.match(MAIN, /this\.roomLife\(pos, leaders, reps, asks, hasOther, now\)/);
  assert.match(MAIN, /\.child\(off \? this\.offInput\(t\) : Textarea\.new\(this\.chat\)/); // the draft stays in this.chat
  assert.match(MAIN, /if \(v\.tabs\.find\(\(x\) => x\.id === v\.pick\)\?\.off\) \{ this\.say\(ROOM_OFF_HINT, true\)/); // sendChat refuses an off room
  assert.match(MAIN, /\.when\(Boolean\(x\.off\), \(s\) => s\.opacity\(0\.6\)\)/);
  assert.match(MAIN, /this\.archiveRoom\(v\.pick, c\)/);
  assert.match(MAIN, /this\.restoreRoom\(v\.pick, c\)/);
  const flow = MAIN.slice(MAIN.indexOf("  async claudeFlow("), MAIN.indexOf("  // The strip above the chat box during a Claude fresh start"));
  assert.match(flow, /const gone = claudeGone\(term\)/);
  assert.match(flow, /restartClaudeBlock\(\{ po, term, gone \}\)/);
  assert.match(flow, /if \(!gone\) \{\n\s+const ex = await this\.sendLine\(po, exitLine/); // nothing is /exit-ed when Claude is already gone
  assert.match(flow, /this\.goneAt\.delete\(po\)/);
});

test("transcriptCwd: the first line with an absolute cwd wins; cut, relative and cwd-less lines are skipped", () => {
  const text = [
    '{"type":"file-history-snapshot"}',
    '{"type":"user","cwd":"relative/dir"}',
    'not json "cwd": ',
    '{"type":"user","cwd":"/Users/me/repo","sessionId":"s"}',
    '{"type":"user","cwd":"/elsewhere"}',
  ].join("\n");
  assert.equal(I.transcriptCwd(text), "/Users/me/repo");
  assert.equal(I.transcriptCwd(""), "");
  assert.equal(I.transcriptCwd(null), "");
  assert.equal(I.transcriptCwd('{"cwd":7}\n{"cwd":""}'), "");
});

test("roomFolder: the transcript's cwd only when it is an existing directory; {} for no record, no file or a missing folder", () => {
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-folder-"));
  try {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    const transcript = path.join(dir, "t.jsonl");
    fs.writeFileSync(transcript, JSON.stringify({ type: "user", cwd: repo }) + "\n");
    assert.deepEqual(I.roomFolder(dir, "devnotes"), {}, "no session record");
    I.writePoSession(dir, "devnotes", { transcript_path: transcript, session_id: "s1" });
    assert.deepEqual(I.roomFolder(dir, "devnotes"), { folder: repo });
    fs.writeFileSync(transcript, JSON.stringify({ type: "user", cwd: path.join(dir, "gone") }) + "\n");
    assert.deepEqual(I.roomFolder(dir, "devnotes"), {}, "the folder no longer exists");
    fs.rmSync(transcript);
    assert.deepEqual(I.roomFolder(dir, "devnotes"), {}, "the transcript is gone");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("main.js wiring: closed off room gets the 새 세션 시작 row; a gone room gets only Claude 새로 시작", () => {
  assert.match(MAIN, /import \{ newSpaceArgs, reopenSpaceArgs, withAccount, PICK_FOLDER \} from "\.\/newspace\.js"/);
  assert.match(MAIN, /if \(!po && k\.offRoom\) return this\.reopenRow\(t, room, v\)/);
  const row = MAIN.slice(MAIN.indexOf("  reopenRow(t, room, v) {"), MAIN.indexOf("  restartRow(t, v, cx) {"));
  assert.match(row, /"po-reopen", "새 세션 시작", \(\) => \{ this\.reopenSpace\(room\); \}, \{ primary: true/);
  assert.match(row, /폴더: \$\{name\}에서 새로 엽니다/);
  const reopen = MAIN.slice(MAIN.indexOf("  async reopenSpace(room) {"), MAIN.indexOf("  // The button at the top of the room list"));
  assert.match(reopen, /if \(this\.pickingSpace\) return;/);
  assert.match(reopen, /reopenSpaceArgs\(this\.roomFolders\.get\(room\), await this\.medLine\(launch\?\.kind\), hubWord\(\), launch\) \?\? newSpaceArgs\(await exec\("osascript", PICK_FOLDER/);
  assert.match(reopen, /run\("space\.new", launch && launch\.kind !== "claude" \? withAccount\(args, await this\.kindDirFor\(launch\.kind, args\.folder\), ACCOUNT_ENV\[launch\.kind\]\) : withAccount\(args, await this\.acctDirFor\(args\.folder\)\)\)/); // #206: the folder's account rule
  const fresh = MAIN.slice(MAIN.indexOf("  async newSpace() {"), MAIN.indexOf("  // #192: \"새 세션 시작\" of a closed off room"));
  assert.match(fresh, /run\("space\.new", launch && launch\.kind !== "claude" \? withAccount\(args, await this\.kindDirFor\(launch\.kind, args\.folder\), ACCOUNT_ENV\[launch\.kind\]\) : withAccount\(args, await this\.acctDirFor\(args\.folder\)\)\)/);
  assert.match(reopen, /finally \{ this\.pickingSpace = false; \}/);
  const load = MAIN.slice(MAIN.indexOf("  loadRoomFolders(cx, terms) {"), MAIN.indexOf("  // #226: a room tab's unread count"));
  assert.match(load, /"room-folders"\]/); // ONE helper call for every room, off the render path (polled, cached)
  assert.match(MAIN, /this\.loadRoomFolders\?\.\(cx, terms\)/);
  const restart = MAIN.slice(MAIN.indexOf("  restartIcons(t, v) {"), MAIN.indexOf("  restartRow(t, v, cx) {")); // #226: the toolbar icons
  assert.match(restart, /if \(!k\.gone\) out\.push\(icon\("rs-open", "eraser", "코디네이터 새로 시작"/);
  assert.match(restart, /k\.cwhy, \(c\) => this\.claudeOpen\(k\.room, c\), k\.gone\)/);
});

test("roomFolders: {id: folder} for every PO session record with an existing folder, others left out", () => {
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-folders-"));
  try {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    const t1 = path.join(dir, "t1.jsonl"), t2 = path.join(dir, "t2.jsonl");
    fs.writeFileSync(t1, JSON.stringify({ cwd: repo }) + "\n");
    fs.writeFileSync(t2, JSON.stringify({ cwd: path.join(dir, "gone") }) + "\n");
    assert.deepEqual(I.roomFolders(dir), {}, "no po-session dir");
    I.writePoSession(dir, "a", { transcript_path: t1, session_id: "s1" });
    I.writePoSession(dir, "b", { transcript_path: t1, session_id: "s2" });
    I.writePoSession(dir, "c", { transcript_path: t2, session_id: "s3" });
    assert.deepEqual(I.roomFolders(dir), { a: repo, b: repo });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("#433: rooms of one folder are never merged: no alias in main.js, each room keeps its own history, reports and pick", () => {
  for (const name of ["mergeRooms", "mergePoData", "NO_ALIAS", "roomAlias", "mergedPo"]) assert.equal(MAIN.includes(name), false, name);
  assert.equal("mergeRooms" in I || "mergePoData" in I, false);
  const view = MAIN.slice(MAIN.indexOf("    const leaders = solo ? [] : (this.data?.leaders ?? [])"), MAIN.indexOf("    const room = (id) => timeline("));
  assert.match(view, /owner: leaderOwner\(terms, s\.leader, s\.terminal, s\.po, s\.channel\) \}/);
  assert.match(view, /const poData = solo \? soloData : this\.data\?\.po \?\? \{\}/);
  assert.match(MAIN, /'새 세션 시작'은 이 방의 마지막 폴더에서 새 코디네이터를 시작하며 다른 방으로 이어질 수 있어요\. 채널이면 '코디네이터 켜기'로 이 방에서 이어 갈 수 있어요/);
  assert.doesNotMatch(MAIN, /이 방으로 합쳐/);
  assert.ok(/"room-folders"\) process\.stdout\.write/.test(fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8")));
});

test("Windows paths: transcriptCwd accepts C:\\x, C:/x and \\\\server\\x", () => {
  assert.equal(I.transcriptCwd(JSON.stringify({ cwd: "C:\\Users\\me\\repo" })), "C:\\Users\\me\\repo");
  assert.equal(I.transcriptCwd(JSON.stringify({ cwd: "\\\\srv\\share\\repo" })), "\\\\srv\\share\\repo");
  assert.equal(I.transcriptCwd(JSON.stringify({ cwd: "relative\\repo" })), "");
  assert.match(MAIN, /folder\.split\(\/\[\\\\\/\]\/\)\.filter\(Boolean\)\.pop\(\)/); // reopenRow's folder name on any OS
});

test("timeline: the session break names the role of the hub (코디네이터 in the coordinator preset, else 중재자)", () => {
  const says = [line(1000, "a"), line(2000, "b")];
  I.setNames({ preset: "coordinator" });
  try { assert.equal(I.timeline("p1", [], says, []).find((e) => e.who === "sep").text, "새 세션 시작 · 코디네이터"); } finally { I.setNames(null); }
  assert.equal(I.timeline("p1", [], says, []).find((e) => e.who === "sep").text, "새 세션 시작 · 중재자");
});
