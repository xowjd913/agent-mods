// #287: 코디네이터 켜기 (a channel with no PO): the id choice, the hc run arguments, the run answer, the button's block, the channels.json po write, and the wiring in main.js.
require("./helpers/po-home.cjs"); // a PO machine: the default names (role=po, po=<id>)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");
const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const term = (address, name, labels) => ({ address, name, labels });
const ch = (o = {}) => ({ id: "ch-abc123", name: "작업", space: "s1", po: null, created: "t", ...o });

test("mediatorPlan: the channel's own id when it is a valid PO id nobody uses", () => {
  assert.deepEqual(I.mediatorPlan({ ch: ch(), channels: [ch()], terms: [] }), { id: "ch-abc123", reuse: "" });
});

test("mediatorPlan: an id that is not a PO id gets a safe slug, a number while another channel or a live PO has it", () => {
  const c = ch({ id: "Herdr Rust 앱" });
  assert.equal(I.mediatorPlan({ ch: c, channels: [c], terms: [] }).id, "herdr-rust");
  const other = { id: "x", po: "herdr-rust", name: "x" };
  assert.equal(I.mediatorPlan({ ch: c, channels: [c, other], terms: [] }).id, "herdr-rust-2");
  const live = term("t1", "po-a", { role: "po", po: "herdr-rust-2" });
  assert.equal(I.mediatorPlan({ ch: c, channels: [c, other], terms: [live] }).id, "herdr-rust-3");
  assert.equal(I.mediatorPlan({ ch: ch({ id: "앱" }), channels: [], terms: [] }).id, "mediator");
  const long = ch({ id: "A".repeat(80) });
  const p = I.mediatorPlan({ ch: long, channels: [{ id: "a".repeat(40), po: null, name: "n" }], terms: [] });
  assert.ok(p.id.length <= 40 && /^[a-z0-9-]{1,40}$/.test(p.id) && p.id !== "a".repeat(40));
});

test("mediatorPlan: never an id another channel (also a tombstone) or a live terminal of another channel has", () => {
  const own = ch({ id: "room" });
  assert.equal(I.mediatorPlan({ ch: own, channels: [own, { id: "q", po: "room", name: "q", deleted: true }], terms: [] }).id, "room-2");
  assert.equal(I.mediatorPlan({ ch: own, channels: [own], terms: [term("t1", "po-room", { role: "po", po: "room", channel: "other" })] }).id, "room-2");
});

test("mediatorPlan: a live PO terminal of this channel is continued (a retry), not started twice", () => {
  const c = ch({ id: "Mixed Id" });
  const t = term("t9", "po-mixed-id", { role: "po", po: "mixed-id", channel: "Mixed Id" });
  assert.deepEqual(I.mediatorPlan({ ch: c, channels: [c], terms: [t] }), { id: "mixed-id", reuse: "t9" });
  // an unlabelled live room with the channel's own id is that channel's room
  const old = term("t5", "po-x", { role: "po", po: "ch-abc123" });
  assert.deepEqual(I.mediatorPlan({ ch: ch(), channels: [ch()], terms: [old] }), { id: "ch-abc123", reuse: "t5" });
  // but not when another channel already owns that po
  const owned = { id: "z", po: "mixed-id", name: "z" };
  assert.equal(I.mediatorPlan({ ch: c, channels: [c, owned], terms: [t] }).reuse, "");
  // a non-PO terminal with the same labels is not a mediator
  assert.equal(I.mediatorPlan({ ch: c, channels: [c], terms: [term("t8", "x", { role: "leader", po: "mixed-id", channel: "Mixed Id" })] }).reuse, "");
});

test("mediatorName: coord-<channel name, else id> within 32 chars of a-z0-9-_, numbered while a live terminal has it", () => {
  assert.equal(I.mediatorName("ch-abc123", []), "coord-ch-abc123");
  const long = I.mediatorName("a".repeat(40), []);
  assert.equal(long.length, 32);
  assert.ok(/^[a-z0-9_-]{1,32}$/.test(long));
  assert.equal(I.mediatorName("room", [{ name: "coord-room" }]), "coord-room-2");
  const n2 = I.mediatorName("a".repeat(40), [{ name: long }]);
  assert.ok(n2.length <= 32 && n2 !== long && /-2$/.test(n2));
});

test("mediatorName: a channel name with a-z0-9 words names the session; a Korean-only name falls back to the id; no po- prefix", () => {
  assert.equal(I.mediatorName("ch-abc", [], "Herdr Mods"), "coord-herdr-mods");
  assert.equal(I.mediatorName("ch-abc", [], "작업"), "coord-ch-abc");
  assert.ok(!/^po-/.test(I.mediatorName("ch-abc", [], "")));
});

test("mediatorName: a name an ended terminal still holds (passed as taken) moves to the next number, also past 32 chars", () => {
  const first = I.mediatorName("ch-1", [], "Same Name");
  assert.equal(first, "coord-same-name");
  assert.equal(I.mediatorName("ch-1", [{ name: first }], "Same Name"), "coord-same-name-2");
  assert.equal(I.mediatorName("ch-1", [{ name: first }, { name: "coord-same-name-2" }], "Same Name"), "coord-same-name-3");
  const longName = "a".repeat(50), l1 = I.mediatorName("ch-1", [], longName), l2 = I.mediatorName("ch-1", [{ name: l1 }], longName);
  assert.ok(l1.length === 32 && l2.length <= 32 && l2 !== l1 && /-2$/.test(l2));
});

test("#402: the Remote Control name and the new session's tab/argv carry no PO wording", async () => {
  assert.ok(!/\bPO\b/.test(I.rcName("/a/my repo")) && !/\bPO\b/.test(I.rcName("")));
  assert.ok(!/\bPO\b/.test(I.remoteCmd("/a/b")));
  const { newSpaceArgs } = await import("../mods/inbox/newspace.js");
  const a = newSpaceArgs({ code: 0, stdout: "/x/repo\n" });
  assert.ok(!/\bPO\b/.test(a.tab + a.argv.join(" ")));
});

test("mediatorRunArgs: a shell with no argv, kept, no parent, labelled as the channel's mediator", () => {
  const a = I.mediatorRunArgs({ name: "po-x", cwd: "/work/p", id: "x", space: "s1", channelId: "ch-1" });
  assert.deepEqual(a, ["run", "--bg", "--json", "--no-parent", "--keep", "--name", "po-x", "--cwd", "/work/p", "--label", "role=po", "--label", "po=x", "--label", "herdr.space=s1", "--label", "channel=ch-1"]);
  assert.ok(!I.mediatorRunArgs({ name: "n", cwd: "/w", id: "x", space: "", channelId: "c" }).some((x) => x.startsWith("herdr.space")));
});

test("mediatorRunResult: the terminal address, else a Korean reason", () => {
  assert.deepEqual(I.mediatorRunResult('{"address":"1-2","name":"po-x"}\n'), { address: "1-2" });
  assert.ok(I.mediatorRunResult("nope").error);
  assert.ok(I.mediatorRunResult("{}").error);
  assert.ok(I.mediatorRunResult("").error);
});

test("mediatorBlock: offered only for a live channel with no PO, not running, with a space folder", () => {
  assert.equal(I.mediatorBlock({ ch: ch(), cwd: "/w" }), "");
  assert.ok(I.mediatorBlock({ ch: null, cwd: "/w" }));
  assert.ok(I.mediatorBlock({ ch: ch({ deleted: true }), cwd: "/w" }));
  assert.ok(I.mediatorBlock({ ch: ch({ archived: true }), cwd: "/w" }));
  assert.ok(I.mediatorBlock({ ch: ch({ po: "p" }), cwd: "/w" }));
  assert.ok(I.mediatorBlock({ ch: ch(), running: true, cwd: "/w" }));
  assert.ok(I.mediatorBlock({ ch: ch(), cwd: "" }));
  // a channel with a po whose mediator is not running gets the button too
  assert.equal(I.mediatorBlock({ ch: ch({ po: "p" }), cwd: "/w", live: false }), "");
  assert.ok(I.mediatorBlock({ ch: ch({ po: "p" }), cwd: "/w", live: true }));
  assert.ok(I.mediatorBlock({ ch: ch({ po: "p", archived: true }), cwd: "/w", live: false }));
  assert.ok(I.mediatorBlock({ ch: ch({ po: "p" }), running: true, cwd: "/w", live: false }));
});

test("mediatorPlan: a channel with a po keeps it; its terminal (Claude gone) or one labelled with the channel is continued", () => {
  const c = ch({ po: "mine" });
  const other = { id: "o", name: "o", po: "herdr-mods" };
  assert.deepEqual(I.mediatorPlan({ ch: c, channels: [c, other], terms: [] }), { id: "mine", reuse: "" });
  // the renamed-away terminal of this channel carries another channel's po: not continued (that is the other channel's mediator now)
  const stray = term("t1", "po-x", { role: "po", po: "herdr-mods", channel: "ch-abc123" });
  assert.deepEqual(I.mediatorPlan({ ch: c, channels: [c, other], terms: [stray] }), { id: "mine", reuse: "" });
  // a terminal of this channel under a po nobody uses: continued (its labels are put back to po=mine)
  const free = term("t2", "po-y", { role: "po", po: "renamed", channel: "ch-abc123" });
  assert.deepEqual(I.mediatorPlan({ ch: c, channels: [c, other], terms: [free] }), { id: "mine", reuse: "t2" });
  // a terminal under the channel's own po wins
  const own = term("t3", "po-mine", { role: "po", po: "mine" });
  assert.deepEqual(I.mediatorPlan({ ch: c, channels: [c, other], terms: [free, own] }), { id: "mine", reuse: "t3" });
});

test("updateChannel po: binds a started mediator once, idempotent, never over another PO, never to an id another channel uses", () => {
  const list = [ch(), ch({ id: "b", name: "b", po: "bb" })];
  const r = I.updateChannel(list, "ch-abc123", { po: "ch-abc123" });
  assert.equal(r.channel.po, "ch-abc123");
  assert.equal(r.channels.find((c) => c.id === "ch-abc123").po, "ch-abc123");
  assert.equal(I.updateChannel(r.channels, "ch-abc123", { po: "ch-abc123" }).channel.po, "ch-abc123"); // the same again: no-op
  assert.ok(I.updateChannel(r.channels, "ch-abc123", { po: "other" }).error); // another PO
  assert.ok(I.updateChannel(list, "ch-abc123", { po: "bb" }).error); // b's po
  assert.ok(I.updateChannel(list, "ch-abc123", { po: "b" }).error); // b's id
  assert.ok(I.updateChannel(list, "ch-abc123", { po: "Bad Id" }).error);
  assert.ok(I.updateChannel(list, "ch-abc123", { po: "" }).error);
  assert.ok(I.updateChannel([ch({ archived: true })], "ch-abc123", { po: "x" }).error);
  assert.ok(I.updateChannel([ch({ deleted: true, po: "x" })], "ch-abc123", { po: "x" }).error);
  assert.equal(I.updateChannel(list, "nope", { po: "x" }).error, "채널을 찾지 못했습니다.");
  // the same po again is a no-op success even where a new bind would be refused (another channel lists that id too)
  const dup = [ch({ po: "shared" }), ch({ id: "shared", name: "s" })];
  assert.ok(I.updateChannel([ch(), dup[1]], "ch-abc123", { po: "shared" }).error); // a new bind to that id is refused
  const same = I.updateChannel(dup, "ch-abc123", { po: "shared" });
  assert.ok(!same.error, same.error);
  assert.equal(same.channel.po, "shared");
  // other fields untouched
  assert.deepEqual({ ...r.channel, po: null }, list[0]);
});

test("updateChannelFile po: written to channels.json atomically; a second writer for the same po is refused", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "med-"));
  fs.writeFileSync(path.join(dir, "channels.json"), JSON.stringify({ v: 1, channels: [ch(), ch({ id: "b", name: "b" })] }));
  const r = I.updateChannelFile(dir, "ch-abc123", { po: "mine" });
  assert.ok(!r.error, r.error);
  const file = JSON.parse(fs.readFileSync(path.join(dir, "channels.json"), "utf8"));
  assert.equal(file.channels.find((c) => c.id === "ch-abc123").po, "mine");
  assert.equal(file.channels.find((c) => c.id === "b").po, null);
  assert.ok(I.updateChannelFile(dir, "b", { po: "mine" }).error);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "channels.json"), "utf8")).channels.find((c) => c.id === "b").po, null);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f !== "channels.json" && !/^channels\.json\.lock/.test(f)), []); // no temp file left
});

test("main.js: the button is wired (mediatorBlock, medRun), the po is bound through channel-edit only after /PO, and chMigrate leaves a starting mediator alone", () => {
  assert.match(MAIN, /this\.button\(t, "ch-med-on", "코디네이터 켜기"/);
  assert.match(MAIN, /"코디네이터를 켜는 중…"/);
  const flow = MAIN.slice(MAIN.indexOf("async medFlow("), MAIN.indexOf("// On load (the UI mode only)"));
  assert.ok(flow.indexOf("mediatorRunArgs(") > 0 && flow.indexOf("restartClaudeLine(") > flow.indexOf("mediatorRunArgs("));
  assert.ok(flow.indexOf("this.medLine(kind)") > flow.indexOf("restartClaudeLine("));
  assert.ok(flow.indexOf('"channel-edit", ch.id, JSON.stringify({ po: id })') > flow.indexOf("this.medLine(kind)"));
  assert.ok(!/hc\(\["(run|label)"/.test(MAIN.replace(/hc\(mediatorRunArgs/g, "")));
  const mig = MAIN.slice(MAIN.indexOf("  chMigrate(cx) {"), MAIN.indexOf("// ---- parts"));
  assert.match(mig, /starting\.has\(x\.id\)/);
});

test("mediatorLabels / mediatorLabelFix / mediatorLabelArgs: the labels of hc get, and the ones to set back", () => {
  assert.deepEqual(I.mediatorLabels({ code: 0, stdout: JSON.stringify({ state: "live", labels: { role: "po", po: "x" } }) }), { role: "po", po: "x" });
  assert.equal(I.mediatorLabels({ code: 1, stdout: "" }), null);
  assert.equal(I.mediatorLabels({ code: 0, stdout: "nope" }), null);
  assert.equal(I.mediatorLabels({ code: 0, stdout: "{}" }), null);
  const good = { role: "po", po: "mine", channel: "c1" };
  assert.deepEqual(I.mediatorLabelFix({ id: "mine", channelId: "c1", labels: good }), []);
  assert.deepEqual(I.mediatorLabelFix({ id: "mine", channelId: "c1", labels: { ...good, po: "herdr-mods" } }), ["po=mine"]);
  assert.deepEqual(I.mediatorLabelFix({ id: "mine", channelId: "c1", labels: { po: "mine" } }), ["role=po", "channel=c1"]);
  assert.deepEqual(I.mediatorLabelFix({ id: "mine", channelId: "c1", labels: null }), []); // unreadable: nothing is set blind
  assert.deepEqual(I.mediatorLabelFix({ id: "Bad Id", channelId: "c1", labels: {} }), []);
  assert.deepEqual(I.mediatorLabelArgs("w1:t2", ["po=mine"]), ["label", "w1:t2", "po=mine"]);
  const line = I.mediatorKeepLine({ id: "mine", name: "herdr\nrust 앱" });
  assert.ok(!/\n/.test(line) && line.includes("po=mine") && line.includes('"herdr rust 앱"') && /No reply needed/.test(line));
});

test("mediatorWatchStep: a renamed po is put back at once, the line waits for an idle Claude, and the watch ends quiet, gone or on time", () => {
  const T = 1000000;
  const idle = { live: true, pid: 9, status: "idle" }, busy = { live: true, pid: 9, status: "working" };
  const good = { role: "po", po: "mine", channel: "c1" }, bad = { ...good, po: "herdr-mods" };
  const at = (st, term, labels, dt) => I.mediatorWatchStep(st, { term, labels, id: "mine", channelId: "c1", now: T + dt });
  let s = at(null, busy, good, 0);
  assert.deepEqual([s.fix, s.note, s.done], [[], false, ""]);
  s = at(s.st, busy, bad, 500); // renamed while working: fixed now, the line waits
  assert.deepEqual([s.fix, s.note], [["po=mine"], false]);
  s = at(s.st, busy, good, 1000);
  assert.equal(s.note, false);
  s = at(s.st, idle, good, 1500); // idle and right again: the line goes out
  assert.equal(s.note, true);
  let st = I.mediatorNoteAfter(s.st, true, T + 1600);
  assert.equal(st.sent, true);
  s = at(st, busy, bad, 2000); // renamed again after the line: fixed, no second line
  assert.deepEqual([s.fix, s.note], [["po=mine"], false]);
  st = s.st;
  for (let i = 0; i < I.MED_WATCH_QUIET - 1; i++) { s = at(st, idle, good, 2500 + i * 500); st = s.st; assert.equal(s.done, ""); }
  s = at(st, idle, good, 2500 + I.MED_WATCH_QUIET * 500); // quiet long enough, Claude was seen working
  assert.equal(s.done, "quiet");
  // never seen working: not before MED_WATCH_MIN_MS
  st = null;
  for (let i = 0; i < I.MED_WATCH_QUIET + 2; i++) { s = at(st, idle, good, i * 500); st = s.st; }
  assert.equal(s.done, "");
  assert.equal(at(st, idle, good, I.MED_WATCH_MIN_MS).done, "quiet");
  // the terminal went away, or the time is up
  assert.equal(at(null, { live: false }, null, 0).done, "gone");
  assert.equal(at(at(null, busy, good, 0).st, busy, bad, I.MED_WATCH_MS).done, "time");
  // unreadable reads change nothing and never end it early
  s = at(null, null, null, 0);
  assert.deepEqual([s.fix, s.note, s.done, s.st.quiet], [[], false, "", 0]);
  // a line that cannot be sent is tried again, then dropped
  st = at(null, idle, bad, 0).st;
  for (let i = 1; i <= I.MED_NOTE_TRIES; i++) { assert.equal(at(st, idle, good, i * 500).note, true); st = I.mediatorNoteAfter(st, false, T + i * 500); }
  assert.equal(at(st, idle, good, 5000).note, false);
});

test("main.js: after the binding the label watch runs in the flow (hc get, hc label through mediatorLabelArgs, the line through sendLine); a po channel with no room gets the button", () => {
  const flow = MAIN.slice(MAIN.indexOf("async medFlow("), MAIN.indexOf("// On load (the UI mode only)"));
  assert.ok(flow.indexOf("this.medWatch(ch, id, po, cx)") > flow.indexOf('"channel-edit", ch.id, JSON.stringify({ po: id })'));
  const watch = flow.slice(flow.indexOf("async medWatch("));
  assert.match(watch, /mediatorWatchStep\(/);
  assert.match(watch, /hc\(mediatorLabelArgs\(po, step\.fix\)\)/);
  assert.match(watch, /this\.sendLine\(po, mediatorKeepLine\(/);
  assert.match(watch, /this\.sleepOn\(cx, CLAUDE_POLL_MS\)/);
  assert.match(MAIN, /this\.med\.set\(ch\.id, \{ po: plan\.id, addr: plan\.reuse \}\)/);
  const mig = MAIN.slice(MAIN.indexOf("  chMigrate(cx) {"), MAIN.indexOf("// ---- parts"));
  assert.match(mig, /watched\.has\(/);
  assert.match(MAIN, /roomless\(v, ch\) \{/);
  assert.match(MAIN, /if \(sel && \(!sel\.po \|\| this\.roomless\(v, sel\)\)\) return this\.shellPanel\(t, "channel-panel", this\.channelEmpty\(t, sel, v\)\)/);
  assert.match(MAIN, /mediatorBlock\(\{ ch, running, cwd: this\.medCwd\(ch\), live: !off \}\)/);
  assert.match(MAIN, /"po-reopen-med"/);
});
