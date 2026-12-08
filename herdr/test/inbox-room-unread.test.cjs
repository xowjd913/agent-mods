// #195: the tabs of the other rooms use roomUnread() instead of a full timeline(); the picked room's timeline is memoized (tlMemoKey + tlRetime).
// Pure rules + source wiring asserts: the real desk draw time is measured by hand (see the issue), not here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const CJS = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
const DATA = "/private/tmp/claude-501/-Volumes-MascozSSD-GitProjects-herdr-mods/49e7b130-7597-4439-a304-650f94f41430/scratchpad/data.json";
const iso = (ms) => new Date(ms).toISOString();
const item = (ms, kind, extra = {}) => ({ ts: iso(ms), ms, kind, text: `t${ms}`, ...extra });
const say = (ms, extra = {}) => ({ ts: iso(ms), ms, kind: "say", text: `say${ms}`, ...extra });
const rec = (ms, status, extra = {}) => ({ id: `${ms}-0`, at: ms, ts: iso(ms), ms, text: `mine${ms}`, line: `mine${ms}`, to: "", po: "A", kind: "chat", status, ...extra });
const leader = (name, items) => ({ leader: name, terminal: name, po: "A", items });
const eq = (room, leaders, says, mine, waits, now, seen) => {
  const want = I.unreadCount(I.timeline(room, leaders, says, mine, waits, now), seen);
  assert.equal(I.roomUnread(room, leaders, says, seen), want, `room=${room} seen=${seen}`);
  return want;
};

test("roomUnread == unreadCount(timeline()): leader reports of the owner and of other rooms, duplicates, hidden kinds", () => {
  const s1 = leader("L1", [item(100, "done"), item(200, "decision"), item(200, "verify"), item(300, "answered"), item(400, "start"), item(100, "done"), item(500, "stop")]);
  const s2 = leader("L2", [item(150, "done"), item(250, "resume")]);
  const dup = leader("L1", [item(100, "done"), item(600, "done")]); // the same leader listed twice: keys repeat across entries
  const leaders = [{ s: s1, owner: "A" }, { s: s2, owner: "B" }, { s: dup, owner: "A" }];
  for (const seen of [0, undefined, 99, 100, 150, 199, 200, 250, 500, 599, 600, 9999]) {
    for (const room of ["A", "B", "C", "", I.PO_OTHER]) eq(room, leaders, [], [], [], 700, seen);
  }
  assert.equal(I.roomUnread("A", leaders, [], 0), 6); // done100, decision200, verify200, start400 (#226 F: a 시작 report is shown), stop500, done600
});

test("roomUnread == unreadCount(timeline()): PO says count, the person's lines do not, PO_OTHER has no says", () => {
  const leaders = [{ s: leader("L1", [item(100, "done")]), owner: "A" }, { s: leader("X", [item(120, "done")]), owner: I.PO_OTHER }];
  const says = [say(50), say(110, { me: true }), say(130), say(131, { me: true, text: "typed" }), say(500, { to: "L1" }), say(700, { pid: "p1" })];
  for (const seen of [0, 49, 50, 129, 130, 499, 500, 700]) {
    eq("A", leaders, says, [], [], 800, seen);
    eq(I.PO_OTHER, leaders, says, [], [], 800, seen);
    eq("", leaders, says, [], [], 800, seen);
  }
  assert.equal(I.roomUnread("A", leaders, says, 0), 5); // done100 + say50, say130, say500, say700
  assert.equal(I.roomUnread(I.PO_OTHER, leaders, says, 0), 1); // its leader report only
});

test("roomUnread == unreadCount(timeline()): desk records in every status (incl. stale sending), waits and a session divider never count", () => {
  const now = 100000;
  const leaders = [{ s: leader("L1", [item(1000, "decision", { ts: iso(1000) })]), owner: "A" }];
  const mine = ["sending", "opening", "sent", "noenter", "held", "gone", "nopane", "failed"].flatMap((st, i) => [rec(now - 5000 + i, st), rec(now - 60000 + i, st, { text: `old${i}` })]);
  const waits = [{ leader: "L1", ts: iso(1000), kind: "decision" }, { leader: "L9", ts: "", kind: "verify" }];
  const says = [say(2000, { sid: "s1" }), say(3000, { sid: "s2" }), say(4000, { me: true, text: mine[0].text, sid: "s2" })];
  for (const seen of [0, 999, 1000, 2000, 2999, 3000, 99999]) {
    for (const room of ["A", "B"]) eq(room, leaders, says, mine, waits, now, seen);
  }
  assert.equal(I.timeline("A", leaders, says, mine, waits, now).some((e) => e.who === "sep"), true);
  assert.equal(I.roomUnread("A", leaders, says, 0), 3);
});

test("roomUnread == unreadCount(timeline()): randomized fixtures", () => {
  let seed = 195;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const kinds = ["done", "decision", "verify", "stop", "resume", "answered", "start", "other"];
  for (let round = 0; round < 300; round++) {
    const leaders = [];
    for (let l = 0; l < 1 + rnd(4); l++) {
      const items = [];
      for (let k = 0; k < rnd(8); k++) { const ms = 100 * (1 + rnd(12)); items.push(item(ms, kinds[rnd(kinds.length)], rnd(4) ? {} : { ms: String(ms) })); }
      leaders.push({ s: leader(`L${rnd(3)}`, items), owner: ["A", "B", I.PO_OTHER][rnd(3)] });
    }
    const says = [];
    for (let k = 0; k < rnd(8); k++) says.push(say(100 * (1 + rnd(12)), { ...(rnd(3) ? {} : { me: true }), ...(rnd(5) ? {} : { sid: `s${rnd(3)}` }) }));
    const mine = [];
    for (let k = 0; k < rnd(5); k++) mine.push(rec(100 * (1 + rnd(12)), ["sending", "sent", "failed", "opening"][rnd(4)], { po: ["A", "B"][rnd(2)] }));
    const waits = rnd(2) ? [] : [{ leader: `L${rnd(3)}`, ts: rnd(2) ? "" : iso(100 * (1 + rnd(12))), kind: "decision" }];
    const now = 100 * (1 + rnd(14)) + rnd(2) * 50000;
    for (const room of ["A", "B", I.PO_OTHER, ""]) eq(room, leaders, says, mine, waits, now, rnd(3) ? 100 * rnd(14) : undefined);
  }
});

// A memo hit is only right when tlRetime(memo, now2) is what timeline() would return at now2.
test("tlRetime: a memoized timeline moved to another now equals a fresh timeline (waiting entries, ms ties, order)", () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let round = 0; round < 400; round++) {
    const leaders = [];
    for (let l = 0; l < 1 + rnd(3); l++) {
      const items = [];
      for (let k = 0; k < rnd(6); k++) items.push(item(100 * (1 + rnd(10)), ["done", "decision", "verify", "stop"][rnd(4)]));
      leaders.push({ s: leader(`L${l}`, items), owner: "A" });
    }
    const says = [];
    for (let k = 0; k < rnd(6); k++) says.push(say(100 * (1 + rnd(10)), rnd(3) ? {} : { me: true }));
    const mine = [];
    for (let k = 0; k < rnd(4); k++) mine.push(rec(100 * (1 + rnd(10)), "sent"));
    const waits = [];
    for (let l = 0; l < leaders.length; l++) if (rnd(2)) { const its = leaders[l].s.items; waits.push({ leader: `L${l}`, ts: its.length && rnd(2) ? its[rnd(its.length)].ts : "", kind: "decision" }); }
    const now1 = 100 * rnd(12);
    const now2 = 100 * rnd(12) + (rnd(3) ? 0 : 50);
    const memo = I.timeline("A", leaders, says, mine, waits, now1);
    const frozen = JSON.stringify(memo);
    const got = I.tlRetime(memo, now2);
    const want = I.timeline("A", leaders, says, mine, waits, now2);
    assert.deepEqual(got.map((e) => e.key), want.map((e) => e.key), `round ${round} now ${now1}->${now2}`);
    assert.deepEqual(got.map((e) => e.ms), want.map((e) => e.ms));
    assert.equal(JSON.stringify(memo), frozen, "the memoized entries are not changed in place");
  }
});

test("tlRetime: nothing to move returns the same array", () => {
  const out = I.timeline("A", [{ s: leader("L1", [item(100, "done")]), owner: "A" }], [], [], [], 500);
  assert.equal(I.tlRetime(out, 900), out);
});

test("tlMemoKey: changes with what timeline() reads, stays when only now moves", () => {
  const mine = [rec(1000, "sending"), rec(500, "sent", { po: "B" })];
  const waits = [{ leader: "L1", ts: "", kind: "verify" }];
  const k = (over = {}) => I.tlMemoKey(over.gen ?? 1, over.room ?? "A", over.extra ?? "x", over.mine ?? mine, over.waits ?? waits, over.now ?? 5000);
  const base = k();
  assert.equal(k({ now: 9000 }), base); // still fresh (< 20 s)
  assert.notEqual(k({ now: 1000 + 20000 + 1 }), base); // liveStatus turned the record stale
  assert.equal(k({ now: 1000 + 20000 }), base);
  assert.notEqual(k({ gen: 2 }), base);
  assert.notEqual(k({ room: "B" }), base);
  assert.notEqual(k({ extra: "y" }), base);
  assert.notEqual(k({ waits: [] }), base);
  assert.notEqual(k({ mine: [{ ...mine[0], status: "sent" }, mine[1]] }), base);
  assert.equal(k({ mine: [mine[0], { ...mine[1], status: "failed" }] }), base); // another room's record is not read
  assert.equal(k({ mine: [...mine, rec(2000, "sent", { po: "C" })] }), base);
});

test("the helpers in main.js are the same text as in inbox.cjs", () => {
  const norm = (s) => s.replace(/\s+/g, "");
  for (const name of ["roomUnread", "tlMemoKey", "tlRetime"]) {
    const m = MAIN.match(new RegExp(`^function ${name}\\([\\s\\S]*?^\\}`, "m"));
    assert.ok(m, `${name} in main.js`);
    assert.equal(norm(m[0]), norm(I[name].toString()), name);
  }
});

test("source wiring: picked room memo, cheap tab unread, draw phases log, utf8 streams", () => {
  assert.match(MAIN, /this\.dataGen\+\+/);
  assert.match(MAIN, /tlRetime\(memo\.out, now\)/);
  assert.match(MAIN, /unread: r\.id === pick \? 0 : this\.roomUnreadOf\(/); // #226: kept per room (unCache) while its inputs stay the same
  assert.match(MAIN, /const n = roomUnread\(id, leaders, says, seen\);/);
  assert.ok(!/unreadCount\(room\(/.test(MAIN));
  assert.match(MAIN, /draw phases: view=\$\{ph\.view\}ms/);
  assert.ok(!/draw phases:[^`]*(text|\.line)/.test(MAIN), "numbers only");
  assert.ok(/module\.exports = \{[^}]*\broomUnread, tlMemoKey, tlRetime\b/.test(CJS));
  const send = CJS.slice(CJS.indexOf("const ran = new Promise"));
  assert.ok(send.indexOf("child.stdout.setEncoding(\"utf8\")") > 0 && send.indexOf("child.stdout.setEncoding(\"utf8\")") < send.indexOf("child.stdout.on(\"data\", add)"));
  assert.ok(send.indexOf("child.stderr.setEncoding(\"utf8\")") > 0 && send.indexOf("child.stderr.setEncoding(\"utf8\")") < send.indexOf("child.stderr.on(\"data\", add)"));
  assert.match(CJS, /c\.stdout\.setEncoding\("utf8"\);\s*\n\s*c\.stdout\.on\("data"/);
});

test("runShell: multi-byte UTF-8 split across chunks survives", async () => {
  // The script lives in a temp file and the command has no quotes and no absolute path, so it means the same in cmd.exe and sh (#198).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "split198-"));
  try {
    fs.writeFileSync(path.join(dir, "split.cjs"), 'const b = Buffer.from("가나다한글", "utf8");\nprocess.stdout.write(b.subarray(0, 4));\nsetTimeout(() => process.stdout.write(b.subarray(4)), 80);\n');
    const r = await I.runShell("node split.cjs", dir, { timeout: 10000, bins: [] }); // runShell(cmd, cwd, opts)
    assert.ok(String(r.out).includes("가나다한글"), JSON.stringify(r.out));
    assert.ok(!String(r.out).includes("�"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("real data.json: roomUnread == unreadCount(timeline()) for every room (skipped without the file)", { skip: !fs.existsSync(DATA) }, () => {
  const d = JSON.parse(fs.readFileSync(DATA, "utf8"));
  const rooms = [...new Set([...Object.keys(d.po ?? {}), I.PO_OTHER, "none"])];
  const leaders = (d.leaders ?? []).map((s, i) => ({ s, owner: rooms[i % (rooms.length - 1)] })); // spread the leaders over the rooms
  const now = Date.now();
  let total = 0;
  for (const room of rooms) {
    const says = room === I.PO_OTHER ? [] : d.po?.[room] ?? [];
    const sorted = I.timeline(room, leaders, says, [], [], now).map((e) => e.ms);
    for (const seen of [0, sorted[Math.floor(sorted.length / 2)] ?? 0, sorted[sorted.length - 1] ?? 0]) total += eq(room, leaders, says, [], [], now, seen);
  }
  assert.ok(total > 0, "the data has unread entries to compare");
});
