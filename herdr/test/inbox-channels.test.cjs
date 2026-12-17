// #219: channels (channels.json, migration, create, the Agents list, the all-channel Inbox) and the #219-nav block copied into main.js.
require("./helpers/po-home.cjs"); // a PO machine: the default names (lead-*, role=po)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const I = require("../mods/inbox/inbox.cjs");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "inbox-channels-"));
const read = (f) => fs.readFileSync(path.join(__dirname, "../mods/inbox", f), "utf8").replace(/\r\n/g, "\n");
const block = (src) => src.slice(src.indexOf("// #219-nav:begin"), src.indexOf("// #219-nav:end"));

test("the #219-nav block is the same in inbox.cjs and main.js", () => {
  const a = block(read("inbox.cjs")), b = block(read("main.js"));
  assert.ok(a.length > 500);
  assert.equal(a, b);
  assert.equal((read("main.js").match(/\/\/ #219-nav:begin/g) ?? []).length, 1);
});

test("cleanChannels: keeps well-formed records only, trims and cuts names, drops duplicate ids", () => {
  const out = I.cleanChannels({ v: 1, channels: [{ id: "a", name: "  Dev  ", space: "s1", po: "p1", created: "t" }, { id: "a", name: "dup" }, { id: "", name: "x" }, { id: "b", name: "" }, { id: "c", name: "x".repeat(60) }, null, "str"] });
  assert.deepEqual(out.map((c) => c.id), ["a", "c"]);
  assert.equal(out[0].name, "Dev");
  assert.equal(out[1].name.length, I.CHANNEL_NAME_MAX);
  assert.equal(out[1].space, null); assert.equal(out[1].po, null);
  assert.deepEqual(I.cleanChannels(undefined), []);
  assert.deepEqual(I.cleanChannels({ channels: "no" }), []);
  assert.equal(I.cleanChannels([{ id: "z", name: "n" }]).length, 1); // the bare array is accepted
});

test("migrateChannels: one channel per PO room not yet present (id = po id), idempotent, same array when nothing is added", () => {
  const rooms = [{ id: "po1", name: "Alpha", space: "sp1" }, { id: "po2", name: "Beta" }];
  const a = I.migrateChannels([], rooms, Date.UTC(2026, 0, 1));
  assert.deepEqual(a.map((c) => [c.id, c.name, c.space, c.po]), [["po1", "Alpha", "sp1", "po1"], ["po2", "Beta", null, "po2"]]);
  assert.equal(a[0].created, "2026-01-01T00:00:00.000Z");
  assert.equal(I.migrateChannels(a, rooms), a); // nothing to add: the very same array
  const own = [{ id: "ch-1", name: "Mine", space: null, po: "po1", created: "" }]; // a channel that already has that PO counts
  assert.deepEqual(I.migrateChannels(own, rooms).map((c) => c.id), ["ch-1", "po2"]);
  assert.equal(I.migrateChannels([], [{ id: "p", name: "" }])[0].name, "p"); // no name: the id
  assert.deepEqual(I.migrateChannels(undefined, undefined), undefined);
});

test("createChannel: trimmed unique name (case-insensitive), at most 40 chars, id ch-..., no PO", () => {
  const ex = [{ id: "po1", name: "Alpha", space: null, po: "po1", created: "" }];
  assert.match(I.createChannel(ex, { name: " 새 채널 ", space: "sp9" }).channel.id, /^ch-[a-z0-9]+$/);
  const r = I.createChannel(ex, { name: " 새 채널 ", space: "sp9" });
  assert.equal(r.channel.name, "새 채널"); assert.equal(r.channel.space, "sp9"); assert.equal(r.channel.po, null);
  assert.deepEqual(r.channels.map((c) => c.id), ["po1", r.channel.id]);
  assert.equal(I.createChannel(ex, { name: "  " }).error, "채널 이름을 입력하세요.");
  assert.equal(I.createChannel(ex, {}).error, "채널 이름을 입력하세요.");
  assert.match(I.createChannel(ex, { name: "x".repeat(41) }).error, /40자/);
  assert.equal(I.createChannel(ex, { name: "x".repeat(40) }).channel.name.length, 40);
  assert.match(I.createChannel(ex, { name: "ALPHA" }).error, /같은 이름/);
  assert.equal(I.createChannel(ex, { name: "n", space: "" }).channel.space, null); // "스페이스 없음"
  assert.notEqual(I.createChannel(ex, { name: "a" }, 1).channel.id, I.createChannel(ex, { name: "b" }, 1).channel.id);
});

test("channels.json: read/write helpers tolerate a missing or broken file; write is atomic 0600 under inboxDir()", () => {
  const d = tmp();
  assert.deepEqual(I.readChannels(d), []);
  fs.writeFileSync(path.join(d, "channels.json"), "{not json");
  assert.deepEqual(I.readChannels(d), []);
  assert.match(I.addChannelFile(d, { name: "Dev" }).error, /읽지 못해/); // a broken file is never overwritten (see the #219 write-protection tests below)
  assert.equal(fs.readFileSync(path.join(d, "channels.json"), "utf8"), "{not json");
  fs.rmSync(path.join(d, "channels.json"));
  const add = I.addChannelFile(d, { name: "Dev", space: "s1" });
  assert.equal(add.channel.name, "Dev");
  assert.deepEqual(I.readChannels(d).map((c) => c.name), ["Dev"]);
  const file = JSON.parse(fs.readFileSync(path.join(d, "channels.json"), "utf8"));
  assert.equal(file.v, 1);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(d, "channels.json")).mode & 0o777, 0o600);
  assert.match(I.addChannelFile(d, { name: "dev" }).error, /같은 이름/);
  const m = I.migrateChannelsFile(d, [{ id: "po1", name: "A", space: "s2" }]);
  assert.equal(m.changed, true); assert.equal(m.ok, true);
  assert.equal(I.migrateChannelsFile(d, [{ id: "po1", name: "A" }]).changed, false);
  assert.deepEqual(I.readChannels(d).map((c) => c.id).slice(1), ["po1"]);
  assert.equal(I.writeChannels(path.join(d, "channels.json", "x"), []), false); // a folder that cannot be made: false, no throw
  process.env.HERDR_INBOX_DIR = d;
  try { assert.equal(I.channelsFile(), path.join(d, "channels.json")); assert.equal(I.collect(d).channels.length, 2); } finally { delete process.env.HERDR_INBOX_DIR; }
  fs.rmSync(d, { recursive: true, force: true });
});

test("the CLI: channel-add and channels-migrate write the file; a bad argument changes nothing", () => {
  const d = tmp();
  const run = (...a) => JSON.parse(spawnSync(process.execPath, [path.join(__dirname, "../mods/inbox/inbox.cjs"), ...a], { env: { ...process.env, HERDR_INBOX_DIR: d }, encoding: "utf8" }).stdout);
  assert.equal(run("channel-add", "Dev", "sp1").channel.space, "sp1");
  assert.match(run("channel-add", "Dev").error, /같은 이름/);
  assert.equal(run("channels-migrate", "not json").ok, false);
  assert.equal(run("channels-migrate", JSON.stringify([{ id: "po1", name: "A" }])).changed, true);
  assert.deepEqual(I.readChannels(d).map((c) => c.id).slice(1), ["po1"]);
  fs.rmSync(d, { recursive: true, force: true });
});

const T = (name, extra = {}) => ({ name, address: `1:${name}`, title: "", labels: {}, status: "idle", ...extra });
const PO = (id, extra = {}) => T(`po-${id}`, { labels: { role: "po", po: id, ...(extra.labels ?? {}) }, where: `Sp / PO · ${id}`, ...extra, address: `1:po-${id}` });
const LEAD = (name, parent, extra = {}) => T(name, { parent, labels: { role: "leader", ...(extra.labels ?? {}) }, ...extra });
const SUM = (leader, po, items) => ({ leader, terminal: `1:${leader}`, po, items, last: items[0] ?? null, open: null, ask: null });

test("channelOfLeader: the channel whose po is the leader's PO, never by space", () => {
  const ch = [{ id: "c1", name: "A", space: "sp1", po: null }, { id: "po1", name: "B", space: "sp1", po: "po1" }];
  assert.equal(I.channelOfLeader(ch, "po1").id, "po1");
  assert.equal(I.channelOfLeader(ch, "po9"), null);
  assert.equal(I.channelOfLeader(ch, ""), null);
  assert.equal(I.channelOfLeader(undefined, "po1"), null);
});

test("channelLeaders: live leaders of the channel's PO, waiting first, with the latest report title", () => {
  const terms = [PO("p1"), PO("p2"), LEAD("lead-b", "1:po-p1", { status: "working", title: "리더 · 나중" }), LEAD("lead-a", "1:po-p1", { labels: { role: "leader", wait: "decision" }, title: "리더 · 먼저" }), LEAD("lead-z", "1:po-p2")];
  const sums = [SUM("lead-b", "p1", [{ kind: "answered", title: "x", ms: 9 }, { kind: "done", title: "끝냈다", ms: 5 }]), SUM("lead-a", "p1", [{ kind: "decision", title: "고르세요", ms: 7 }])];
  const out = I.channelLeaders({ id: "p1", name: "A", po: "p1" }, terms, sums, {});
  assert.deepEqual(out.map((x) => [x.id, x.label, x.waiting, x.working, x.title]), [["lead-a", "먼저", "decision", false, "고르세요"], ["lead-b", "나중", "", true, "끝냈다"]]);
  assert.deepEqual(I.channelLeaders({ id: "c", po: null }, terms, sums), []); // no PO: no agents
  assert.deepEqual(I.channelLeaders({ id: "p2", po: "p2" }, terms, sums).map((x) => x.id), ["lead-z"]);
  assert.deepEqual(I.channelLeaders({ id: "p3", po: "p3" }, [], sums), []);
});

test("inboxAll: items of every channel with a channel id, newest first, without dividers; a channel with no PO adds none", () => {
  const leaders = [
    { s: { leader: "lead-a", items: [{ kind: "done", ts: "2026-01-01T00:00:05Z", ms: Date.parse("2026-01-01T00:00:05Z"), title: "A done" }] }, owner: "p1" },
    { s: { leader: "lead-b", items: [{ kind: "done", ts: "2026-01-01T00:00:09Z", ms: Date.parse("2026-01-01T00:00:09Z"), title: "B done" }] }, owner: "p2" },
  ];
  const poData = { p1: [{ ts: "2026-01-01T00:00:07Z", ms: Date.parse("2026-01-01T00:00:07Z"), kind: "say", text: "po says" }], p2: [] };
  const mine = [{ po: "p2", ms: Date.parse("2026-01-01T00:00:08Z"), at: 0, text: "my line", status: "sent", ts: "2026-01-01T00:00:08Z" }];
  const ch = [{ id: "p1", name: "A", po: "p1" }, { id: "p2", name: "B", po: "p2" }, { id: "ch-x", name: "C", po: null }];
  const out = I.inboxAll(ch, leaders, poData, mine, Date.parse("2026-01-01T01:00:00Z"));
  assert.deepEqual(out.map((e) => [e.channel, e.who]), [["p2", "l:lead-b"], ["p2", "me"], ["p1", "po"], ["p1", "l:lead-a"]]);
  assert.ok(out.every((e) => e.key.startsWith(`${e.channel}|`)));
  assert.equal(I.inboxAll(ch, leaders, poData, mine, 0, 2).length, 2);
  assert.deepEqual(I.inboxAll([], leaders, poData, mine), []);
  assert.deepEqual(I.inboxAll(undefined, undefined, undefined, undefined), []);
});

test("spaceMissing: only a known live list can call a space gone", () => {
  assert.equal(I.spaceMissing({ space: "s1" }, ["s1", "s2"]), false);
  assert.equal(I.spaceMissing({ space: "s9" }, ["s1"]), true);
  assert.equal(I.spaceMissing({ space: "s9" }, null), false); // could not read the list: not claimed
  assert.equal(I.spaceMissing({ space: null }, ["s1"]), false);
  assert.equal(I.spaceMissing(null, []), false);
});

test("poSpaceId: the herdr.space label of the PO terminal", () => {
  const terms = [PO("p1", { labels: { role: "po", po: "p1", "herdr.space": "sp7" } }), PO("p2")];
  assert.equal(I.poSpaceId(terms, "p1"), "sp7");
  assert.equal(I.poSpaceId(terms, "p2"), "");
  assert.equal(I.poSpaceId(terms, ""), "");
});

test("channelRows / selectedChannel / channelStat: every live room has a row, the selection follows the room on screen", () => {
  const ch = [{ id: "po1", name: "A", po: "po1" }, { id: "ch-n", name: "N", po: null }];
  const rooms = [{ id: "po1", label: "A", unread: 3, n: 1, blocked: true }, { id: "po2", label: "B", unread: 0, n: 0 }, { id: "po3", label: "C", archived: true }, { id: "~", label: "PO 모름" }];
  const rows = I.channelRows(ch, rooms);
  assert.deepEqual(rows.map((c) => c.id), ["po1", "ch-n", "po2", "~"]);
  assert.equal(rows[2].virtual, true); assert.equal(rows[2].po, "po2");
  assert.equal(I.channelRows(undefined, undefined).length, 0);
  assert.equal(I.selectedChannel(rows, "ch-n", "po1").id, "ch-n"); // a channel with no PO stays selected whatever room is picked
  assert.equal(I.selectedChannel(rows, "po1", "po1").id, "po1");
  assert.equal(I.selectedChannel(rows, "po1", "po2").id, "po2"); // the room picked elsewhere wins
  assert.equal(I.selectedChannel(rows, "gone", "zzz").id, "po1"); // nothing matches: the first row
  assert.equal(I.selectedChannel([], "a", "b"), null);
  assert.deepEqual(I.channelStat(rows[0], rooms), { unread: 3, n: 1, blocked: true, off: false, live: true, remote: false });
  assert.deepEqual(I.channelStat(rows[1], rooms), { unread: 0, n: 0, blocked: false, off: false, live: false, remote: false });
  assert.equal(I.channelStat(rows[0], [{ ...rooms[0], remote: true }]).remote, true); // #257: the row carries its PO's remote state
});

// ---- main.js wiring (text checks: the script view cannot run outside the host)
const MAINJS = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "mods", "inbox", "main.js"), "utf8");
const body = (name) => {
  const i = MAINJS.search(new RegExp(`^  ${name}\\(`, "m"));
  assert.ok(i >= 0, `${name} exists`);
  return MAINJS.slice(i, i + 4000);
};

test("#219 main.js: nav state, channelBody delegates to threadView, full() hands the UI mode to mainShell", () => {
  assert.match(MAINJS, /this\.nav = \{ section: "channel", channel: null, thread: null \}/);
  assert.match(body("channelBody"), /this\.nav\.thread && typeof this\.threadView === "function"\) \{/);
  assert.match(body("channelBody"), /const tv = this\.threadView\(t, v, cx\);[^\n]*\n[^\n]*\n\s*return this\.shellPanel\(t, "channel-panel", tv\);/);
  assert.equal((MAINJS.match(/^  full\(cx\) \{/gm) ?? []).length, 1);
  const between = (from, to) => { const i = MAINJS.search(from); const j = MAINJS.indexOf(to, i); assert.ok(i >= 0 && j > i, `${to} follows`); return MAINJS.slice(i, j); };
  const fullBody = between(/^  full\(cx\) \{/m, "\n  topBar(t, waiting) {");
  const shell = between(/^  mainShell\(t, v, cx\) \{/m, "\n  openChDlg(c) {");
  // the room hand-off is in full() (where `room` exists), after `room` is built, and solo keeps the old screen; mainShell never refers to `room`
  assert.match(fullBody, /if \(this\.mained && !v\.solo && !this\.mainNeedsRoom\(v\)\) return this\.mainShell\(t, v, cx\)/);
  const hand = fullBody.indexOf("if (this.mained && !v.solo) { this.roomCol = room; return this.mainShell(t, v, cx); }");
  assert.ok(hand > fullBody.indexOf('const room = v_flex().id("chat-area")'), "hand-off after room is built");
  assert.ok(hand < fullBody.lastIndexOf("return v_flex().size_full()"), "hand-off before the final return");
  assert.doesNotMatch(shell, /roomCol = room|\broom\b\s*;|this\.mainShell\(/);
  assert.match(shell, /this\.inboxView\(t, v, cx\)/);
  assert.match(shell, /this\.agentsPanel\(t, v\)/);
  assert.match(shell, /this\.navSlim\(t, v\) : this\.navRail\(t, v\)/);
});

test("#219 main.js: the sidebar rows, the missing-space badge and the create dialog", () => {
  const rail = body("navRail");
  assert.match(rail, /"받은함"/);
  assert.match(rail, /"에이전트"/);
  assert.match(rail, /스페이스 연결 안 됨/);
  assert.match(rail, /this\.navRemote\(t, st\)/); assert.match(rail, /st\.remote \? " · 원격 연결 켜짐"/); // #257
  assert.match(body("navSlim"), /this\.navRemote\(t, st\)/);
  for (const [name, src] of [["navRail", rail], ["navSlim", body("navSlim")]]) assert.ok(src.indexOf("this.navBadges(t, st)") >= 0 && src.indexOf("this.navBadges(t, st)") < src.indexOf("this.navRemote(t, st)"), name + ": the remote chip comes after the badges (rightmost, #268)");
  assert.match(rail, /openChDlg/);
  assert.match(body("openChannel"), /this\.pickPo\(ch\.po, c\)/);
  assert.match(body("openInboxItem"), /section: "inbox", channel: r\.channel, thread: r\.lead/); // #219: the Inbox row opens that leader's thread in the Inbox section
  const dlg = body("chDialog");
  assert.match(dlg, /스페이스 없음/);
  assert.match(dlg, /코디네이터는 켤 때 이 계정으로 시작합니다/);
  assert.match(body("chCreate"), /"channel-add"/);
  assert.match(body("chMigrate"), /"channels-migrate"/);
  assert.match(body("channelEmpty"), /입력칸도 없습니다/);
});

// ---- #219 review fixes: write protection, lock, archived rows, code-point names, room alias
const cj = (d) => path.join(d, "channels.json");

test("channels.json: only a missing file is empty; a broken or wrong-shape file is never overwritten", () => {
  for (const bad of ["{not json", "", JSON.stringify({ v: 1, channels: "no" }), JSON.stringify("str"), JSON.stringify(null)]) {
    const d = tmp();
    fs.writeFileSync(cj(d), bad);
    assert.equal(I.readChannelsState(d).state, "bad");
    assert.deepEqual(I.readChannels(d), []); // read only: the screen still works
    const m = I.migrateChannelsFile(d, [{ id: "po1", name: "A" }]);
    assert.equal(m.ok, false); assert.equal(m.changed, false); assert.match(m.error, /읽지 못해/);
    const a = I.addChannelFile(d, { name: "Dev" });
    assert.ok(a.error && !a.channel);
    assert.equal(fs.readFileSync(cj(d), "utf8"), bad); // untouched
    assert.equal(fs.existsSync(`${cj(d)}.lock`), false); // the lock is released
    fs.rmSync(d, { recursive: true, force: true });
  }
  const d = tmp();
  assert.equal(I.readChannelsState(d).state, "missing");
  assert.equal(I.addChannelFile(d, { name: "Dev" }).channel.name, "Dev");
  fs.rmSync(d, { recursive: true, force: true });
});

test("channels.json: a rewrite keeps unknown record fields and unknown top-level keys", () => {
  const d = tmp();
  fs.writeFileSync(cj(d), JSON.stringify({ v: 1, owner: "x", channels: [{ id: "a", name: "A", space: null, po: "p1", created: "t", color: "red", extra: { k: 1 } }] }));
  assert.equal(I.addChannelFile(d, { name: "B" }).channel.name, "B");
  assert.equal(I.migrateChannelsFile(d, [{ id: "p2", name: "C" }]).changed, true);
  const file = JSON.parse(fs.readFileSync(cj(d), "utf8"));
  assert.equal(file.owner, "x"); assert.equal(file.v, 1);
  assert.equal(file.channels[0].color, "red"); assert.deepEqual(file.channels[0].extra, { k: 1 });
  assert.deepEqual(file.channels.map((c) => c.id).slice(0, 1), ["a"]); assert.equal(file.channels.length, 3);
  fs.rmSync(d, { recursive: true, force: true });
});

test("channels.json lock: a held lock makes the write refuse; a stale lock is taken over; the lock is gone afterwards", () => {
  const d = tmp();
  const lock = `${cj(d)}.lock`;
  fs.writeFileSync(lock, "9999");
  assert.equal(I.withChannelsLock(d, () => "ran"), null); // a fresh lock of another writer: waits ~1 s, then gives up
  assert.match(I.addChannelFile(d, { name: "Dev" }).error, /쓰는 중/);
  assert.equal(fs.existsSync(cj(d)), false); // nothing written
  assert.equal(fs.existsSync(lock), true); // and the other writer's lock is not removed
  fs.rmSync(d, { recursive: true, force: true });
  const e = tmp();
  const l2 = `${cj(e)}.lock`;
  fs.writeFileSync(l2, "9999");
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(l2, old, old);
  assert.equal(I.addChannelFile(e, { name: "Dev" }).channel.name, "Dev"); // stale: taken over
  assert.equal(fs.existsSync(l2), false);
  let inner = "unset";
  const out = I.withChannelsLock(e, () => { inner = I.withChannelsLock(e, () => "nested"); return "outer"; }); // a second taker waits, then gives up
  assert.equal(out, "outer"); assert.equal(inner, null);
  assert.equal(fs.existsSync(l2), false);
  fs.rmSync(e, { recursive: true, force: true });
});

test("channelRows: a channel whose PO room is archived has no row (only 보관함 lists it); no row id repeats", () => {
  const ch = [{ id: "po1", name: "A", space: null, po: "po1" }, { id: "ch-x", name: "X", space: null, po: "po2" }, { id: "po3", name: "C", space: null, po: "po3" }];
  const rows = I.channelRows(ch, [{ id: "po1", label: "A", archived: true }, { id: "po2", label: "B" }, { id: "po3", label: "C" }, { id: "po4", label: "D" }]);
  assert.deepEqual(rows.map((c) => c.id), ["ch-x", "po3", "po4"]);
  assert.equal(new Set(rows.map((c) => c.id)).size, rows.length);
  assert.deepEqual(I.channelRows(ch, [{ id: "po1", label: "A", archived: true }]).map((c) => c.id), ["ch-x", "po3"]); // no live room needed for the others
  const mj = read("main.js");
  assert.match(mj, /id: `arch-\$\{x\.id\}`/); // the 보관함 rows never share an element id with the channel rows (`ch-...`)
  assert.doesNotMatch(mj, /navCell\(t, \{ id: `ch-\$\{x\.id\}`/);
});

test("channel names are counted and cut in code points (never a split surrogate pair)", () => {
  const pair = "\u{1F600}"; // one code point, two UTF-16 units
  const long = pair.repeat(45);
  assert.equal([...I.cleanChannels([{ id: "a", name: long }])[0].name].length, 40);
  assert.equal(I.cleanChannels([{ id: "a", name: long }])[0].name, pair.repeat(40));
  assert.equal(I.createChannel([], { name: pair.repeat(40) }).channel.name, pair.repeat(40)); // 80 units, 40 points: allowed
  assert.match(I.createChannel([], { name: pair.repeat(41) }).error, /40자/);
  const odd = "a".repeat(39) + pair + "b"; // the pair straddles the 40-unit mark
  assert.equal(I.cleanChannels([{ id: "a", name: odd }])[0].name, "a".repeat(39) + pair);
  assert.equal(I.migrateChannels([], [{ id: "p", name: odd }])[0].name, "a".repeat(39) + pair);
  assert.equal(I.channelRows([], [{ id: "p", label: odd }])[0].name, "a".repeat(39) + pair);
});

test("channelLeaders: a merged-away room's leaders belong to the channel of its target (alias)", () => {
  const terms = [PO("p1"), LEAD("lead-a", "1:po-p1")];
  const sums = [SUM("lead-a", "p1", [])];
  assert.deepEqual(I.channelLeaders({ id: "p2", po: "p2" }, terms, sums, {}).map((x) => x.id), []);
  assert.deepEqual(I.channelLeaders({ id: "p2", po: "p2" }, terms, sums, {}, { p1: "p2" }).map((x) => x.id), ["lead-a"]);
});

test("#219 main.js: channels resolve po through the room alias, migration skips off rooms and sets its key after a write, remote spaces are not checked", () => {
  const mj = read("main.js");
  const between = (from, to) => { const i = mj.search(from); const j = mj.indexOf(to, i); assert.ok(i >= 0 && j > i); return mj.slice(i, j); };
  assert.match(between(/^  chans\(terms\) \{/m, "\n  // The channels on screen"), /roomAlias\(terms\)[\s\S]*dedupeChannels\(liveChannels\(cleanChannels\(this\.data\?\.channels\)\), alias\)/);
  assert.match(between(/^  chCur\(v\) \{/m, "\n  // Does the body"), /this\.chans\(v\.terms\)/);
  const mig = between(/^  chMigrate\(cx\) \{/m, "\n  // ---- parts");
  assert.match(mig, /!x\.off/);
  assert.match(mig, /this\.chans\(v\.terms\)/);
  assert.ok(mig.indexOf("this.chMigKey = key") > mig.indexOf("await exec(")); // set after the write, not before
  assert.match(mig, /if \(out\.ok\) this\.chMigKey = key/);
  const sp = between(/^  spaceIds\(ch, terms\) \{/m, "\n  // The channels of the file");
  assert.match(sp, /includes\("\/"\)[\s\S]*return null/); // a PO on another machine: nothing to check
  assert.doesNotMatch(mj, /spaceMissing\([^)]*liveSpaces/);
  assert.match(mj, /channelLeaders\(sel, v\.terms, this\.data\?\.leaders, namesMemo\(\), this\.roomAlias\(v\.terms\), v\.inb\?\.mineIn\)/);
});

// ---- review fixes (#219)
test("every marked block (// name:begin .. // name:end, also names with # or -) is byte-identical in inbox.cjs and main.js", () => {
  const a = read("inbox.cjs"), b = read("main.js");
  const names = (s) => [...s.matchAll(/^\/\/ ([#\w.-]+):begin$/gm)].map((m) => m[1]);
  const cut = (s, n) => { const i = s.indexOf(`// ${n}:begin`), j = s.indexOf(`// ${n}:end`); assert.ok(i >= 0 && j > i, n); return s.slice(i, j); };
  const both = names(a).filter((n) => names(b).includes(n));
  assert.ok(both.includes("#219-nav") && both.includes("#219-threads"), both.join());
  for (const n of both) assert.equal(cut(a, n), cut(b, n), n);
});

test("dedupeChannels: one channel per resolved po; the one whose own po is not aliased wins, else the first", () => {
  const ch = (id, po) => ({ id, name: id, space: null, po });
  const alias = { old1: "new", old2: "new" };
  assert.deepEqual(I.dedupeChannels([ch("a", "old1"), ch("b", "new")], alias).map((c) => c.id), ["b"]); // own record beats the merged-away one
  assert.deepEqual(I.dedupeChannels([ch("b", "new"), ch("a", "old1")], alias).map((c) => c.id), ["b"]);
  assert.deepEqual(I.dedupeChannels([ch("a", "old1"), ch("c", "old2")], alias).map((c) => c.id), ["a"]); // both aliased: the first
  const out = I.dedupeChannels([ch("a", "old1"), ch("n", null), ch("m", null), ch("z", "other")], alias);
  assert.deepEqual(out.map((c) => [c.id, c.po]), [["a", "new"], ["n", null], ["m", null], ["z", "other"]]); // po resolved, no-po channels all kept, order kept
  assert.deepEqual(I.dedupeChannels(undefined, undefined), []);
  assert.match(read("main.js"), /const base = dedupeChannels\(liveChannels\(cleanChannels\(this\.data\?\.channels\)\), alias\)/);
});

test("#431: a channel whose coordinator was turned off stays in the list, next to the running channel of its folder; an auto room still merges", () => {
  const F = "/Volumes/MascozSSD/GitProjects/herdr-mods";
  const chs = I.liveChannels(I.cleanChannels([
    { id: "herdr-mods", name: "herdr 모드 작업", space: "sp1", po: "herdr-mods", created: "2026-12-07T08:29:47.153Z", deleted: true },
    { id: "ch-aonfzv3lf", name: "Herdr 마개조", space: "sp2", po: "ch-aonfzv3lf", created: "2026-12-17T08:26:00.239Z", account: "default" },
    { id: "herdr-mods-2", name: "herdr-mods-2", space: null, po: "herdr-mods-2", created: "2026-12-17T10:28:22.882Z" },
    { id: "ch-7ukj7u10i", name: "마스코즈 퍼블리셔", space: "sp3", po: null, created: "2026-12-17T07:06:37.555Z", account: "default" },
  ]));
  const room = { ids: ["herdr-mods", "ch-aonfzv3lf", "herdr-mods-2", "auto-1"], folderById: { "herdr-mods": F, "ch-aonfzv3lf": F, "herdr-mods-2": F, "auto-1": F }, liveIds: ["herdr-mods-2"], lastMsById: { "ch-aonfzv3lf": 9, "herdr-mods-2": 5 } };
  const before = I.mergeRooms(room);
  assert.deepEqual(I.dedupeChannels(chs, before).map((c) => c.id), ["herdr-mods-2", "ch-7ukj7u10i"], "without keepIds the off channel is merged away (the bug)");
  const alias = I.mergeRooms({ ...room, keepIds: chs.map((c) => c.po).filter(Boolean) });
  assert.deepEqual(alias, { "herdr-mods": "herdr-mods-2", "auto-1": "herdr-mods-2" });
  assert.deepEqual(I.dedupeChannels(chs, alias).map((c) => [c.id, c.po]), [["ch-aonfzv3lf", "ch-aonfzv3lf"], ["herdr-mods-2", "herdr-mods-2"], ["ch-7ukj7u10i", null]]);
  assert.deepEqual(I.mergeRooms({ ...room, liveIds: [], keepIds: ["ch-aonfzv3lf", "herdr-mods-2"] }), { "herdr-mods": "ch-aonfzv3lf", "auto-1": "ch-aonfzv3lf" }, "all off: both channel rooms stay");
});

test("channels.json lock: EPERM / EBUSY are retried like EEXIST; another open error is a distinct 'cannot write' answer", () => {
  const d = tmp();
  const real = fs.openSync;
  let n = 0;
  try {
    fs.openSync = (p, ...a) => { if (String(p).endsWith(".lock") && n++ < 3) throw Object.assign(new Error("x"), { code: n === 2 ? "EBUSY" : "EPERM" }); return real(p, ...a); };
    assert.equal(I.withChannelsLock(d, () => "ran"), "ran");
    assert.equal(n, 4); // three busy answers, then the real create
    fs.openSync = (p, ...a) => { if (String(p).endsWith(".lock")) throw Object.assign(new Error("x"), { code: "EACCES" }); return real(p, ...a); };
    const t0 = Date.now();
    const r = I.addChannelFile(d, { name: "Dev" });
    assert.ok(Date.now() - t0 < 500, "no waiting for a lock that can never be taken");
    assert.match(r.error, /쓸 수 없/); assert.doesNotMatch(r.error, /쓰는 중/);
    assert.match(I.migrateChannelsFile(d, [{ id: "p", name: "P" }]).error, /쓸 수 없/);
    assert.deepEqual(I.withChannelsLock(d, () => "ran"), { lockError: r.error });
  } finally { fs.openSync = real; fs.rmSync(d, { recursive: true, force: true }); }
});

test("channels.json lock: several writers meeting one stale lock all get in, one after another, and no lock or stale file is left", async () => {
  const d = tmp();
  const lock = `${cj(d)}.lock`;
  fs.writeFileSync(lock, "9999");
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(lock, old, old);
  const code = `const I=require(${JSON.stringify(path.join(__dirname, "../mods/inbox/inbox.cjs"))});const r=I.addChannelFile(${JSON.stringify(d)},{name:process.argv[1]});process.stdout.write(r.error||"ok");`;
  const { spawn } = require("node:child_process");
  const run = (name) => new Promise((res) => { let out = ""; const c = spawn(process.execPath, ["-e", code, name]); c.stdout.on("data", (b) => { out += b; }); c.on("close", () => res(out)); });
  const outs = await Promise.all(["a", "b", "c", "d", "e"].map(run));
  assert.deepEqual(outs, ["ok", "ok", "ok", "ok", "ok"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(cj(d), "utf8")).channels.map((c) => c.name).sort(), ["a", "b", "c", "d", "e"]); // no lost update
  assert.deepEqual(fs.readdirSync(d).filter((f) => /\.lock/.test(f)), []);
  fs.rmSync(d, { recursive: true, force: true });
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/inbox.cjs"), "utf8");
  assert.match(src, /fs\.renameSync\(lock, gone\)/); // the takeover renames (atomic) instead of unlinking the lock path
  assert.doesNotMatch(src.slice(src.indexOf("function withChannelsLock"), src.indexOf("function migrateChannelsFile")), /unlinkSync\(lock\); continue/);
});

// ---- #219 edit, delete and archive of a channel
const rec = (id, name, extra = {}) => ({ id, name, space: null, po: null, created: "t", ...extra });

test("cleanChannels keeps desc / archived / deleted only when set (desc cut and one line), unknown fields stay", () => {
  const out = I.cleanChannels([rec("a", "A", { desc: "  one\n two  ", archived: true, deleted: false, keep: 7 }), rec("b", "B", { desc: "  ", archived: false, deleted: true }), rec("c", "C", { desc: "x".repeat(300) })]);
  assert.equal(out[0].desc, "one two"); assert.equal(out[0].archived, true); assert.equal("deleted" in out[0], false); assert.equal(out[0].keep, 7);
  assert.equal("desc" in out[1], false); assert.equal("archived" in out[1], false); assert.equal(out[1].deleted, true);
  assert.equal([...out[2].desc].length, I.CHANNEL_DESC_MAX);
});

test("updateChannel: rename and description follow the create rules (unique ignoring case, not counting itself, deleted ones free their name)", () => {
  const list = [rec("a", "Dev"), rec("b", "Ops"), rec("c", "Old", { po: "p", deleted: true })];
  assert.equal(I.updateChannel(list, "a", { name: "dev" }).channel.name, "dev"); // only the case changes: itself does not count
  assert.match(I.updateChannel(list, "a", { name: "OPS" }).error, /같은 이름/);
  assert.equal(I.updateChannel(list, "a", { name: "  old " }).channel.name, "old"); // a deleted channel's name is free
  assert.match(I.updateChannel(list, "a", { name: "  " }).error, /입력/);
  assert.match(I.updateChannel(list, "a", { name: "x".repeat(I.CHANNEL_NAME_MAX + 1) }).error, /이하/);
  const d = I.updateChannel(list, "a", { desc: "  결제  개선 " });
  assert.equal(d.channel.desc, "결제 개선"); assert.equal(d.channel.name, "Dev");
  assert.match(I.updateChannel(list, "a", { desc: "y".repeat(I.CHANNEL_DESC_MAX + 1) }).error, /설명/);
  assert.equal("desc" in I.updateChannel(d.channels, "a", { desc: "" }).channel, false); // empty clears it
  assert.match(I.updateChannel(list, "zz", { name: "n" }).error, /찾지 못/);
  assert.equal(list[0].name, "Dev"); // the input list is not changed
});

test("updateChannel: delete removes a channel with no PO, keeps a tombstone for one with a PO; an edit brings a tombstone back", () => {
  const list = [rec("a", "A"), rec("b", "B", { po: "p1", extra: 1 })];
  const r = I.updateChannel(list, "a", { deleted: true });
  assert.equal(r.removed, true); assert.deepEqual(r.channels.map((c) => c.id), ["b"]);
  const t = I.updateChannel(list, "b", { deleted: true });
  assert.equal(t.channels[1].deleted, true); assert.equal(t.channels[1].extra, 1); assert.equal(t.removed, undefined);
  assert.deepEqual(I.liveChannels(t.channels).map((c) => c.id), ["a"]);
  const back = I.updateChannel(t.channels, "b", { name: "B2" });
  assert.equal("deleted" in back.channel, false);
  assert.deepEqual(I.updateChannel(list, "b", { archived: true }).channel.archived, true);
  assert.equal("archived" in I.updateChannel([rec("a", "A", { archived: true })], "a", { archived: false }).channel, false);
});

test("updateChannel: a room's plain row (not in the file) is made from the seed; a seed for another id is refused", () => {
  const seed = { name: "Room", po: "p9", space: "s1" };
  const r = I.updateChannel([], "p9", { name: "Mine", desc: "d" }, seed, 1700000000000);
  assert.deepEqual([r.channel.id, r.channel.po, r.channel.space, r.channel.name, r.channel.desc], ["p9", "p9", "s1", "Mine", "d"]);
  assert.match(I.updateChannel([], "p8", { name: "x" }, seed).error, /찾지 못/);
  assert.match(I.updateChannel([], "p9", { name: "x" }).error, /찾지 못/);
  const del = I.updateChannel([], "p9", { deleted: true }, seed);
  assert.equal(del.channels[0].deleted, true);
});

test("a renamed or deleted channel is not undone by the migration (it skips an id or po already in the file)", () => {
  const list = [rec("po1", "내가 바꾼 이름", { po: "po1" }), rec("po2", "Two", { po: "po2", deleted: true })];
  assert.equal(I.migrateChannels(list, [{ id: "po1", name: "Room One" }, { id: "po2", name: "Two" }]), list);
});

test("createChannel reuses the name of a deleted channel; channelRows hides deleted rooms (gone) and archived channels with no PO", () => {
  assert.equal(I.createChannel([rec("a", "Dev", { po: "p", deleted: true })], { name: "dev" }).channel.name, "dev");
  const rooms = [{ id: "p1", label: "One" }, { id: "p2", label: "Two" }];
  assert.deepEqual(I.channelRows([], rooms, ["p1"]).map((c) => c.id), ["p2"]);
  assert.deepEqual(I.channelRows([rec("n", "N", { archived: true }), rec("m", "M")], []).map((c) => c.id), ["m"]);
  assert.equal(I.channelRows([rec("n", "N", { po: "p1", archived: true })], []).length, 1); // the flag only counts for a channel with no PO
});

test("deletedRooms: a deleted channel hides its own PO id only (no alias target, no other room of its folder)", () => {
  const ch = [rec("a", "A", { po: "p1", deleted: true }), rec("b", "B", { po: "old", deleted: true }), rec("c", "C", { po: "p3" })];
  assert.deepEqual(I.deletedRooms(ch), ["p1", "old"]);
});

test("#391: a running room in the folder of a deleted, off room stays visible", () => {
  const F = "/p/Publisher";
  const alias = I.mergeRooms({ ids: ["publisher", "fresh"], folderById: { publisher: F, fresh: F }, liveIds: ["fresh"] });
  assert.equal(alias.publisher, "fresh");
  const ch = [rec("publisher", "publisher", { po: "publisher", deleted: true })];
  assert.deepEqual(I.deletedRooms(ch), ["publisher"]);
  const tabs = [{ id: "fresh", label: "fresh", off: false }];
  assert.deepEqual(I.channelRows([], tabs, I.deletedRooms(ch)).map((c) => c.id), ["fresh"]);
  assert.deepEqual(I.keptRooms([{ id: "fresh", archived: true, off: false }], ch, alias).map((x) => x.id), ["fresh"]);
});

test("#391: a deleted channel gets no row and no 보관함 entry while its coordinator runs (new activity does not bring it back)", () => {
  const ch = [rec("herdr-mods", "herdr-mods", { po: "herdr-mods", deleted: true }), rec("m", "Mascoz", { po: "m" })];
  const tabs = [{ id: "herdr-mods", label: "herdr-mods", off: false }, { id: "m", label: "m", off: false }, { id: "new", label: "new", off: false }];
  const gone = I.deletedRooms(ch);
  assert.deepEqual(I.channelRows(I.liveChannels(ch), tabs, gone).map((c) => c.id), ["m", "new"]);
  const arch = [{ id: "herdr-mods", archived: true, off: false }, { id: "k", archived: true, off: false }];
  assert.deepEqual(I.keptRooms(arch, ch, {}).map((x) => x.id), ["k"]);
});

test("channelMenuItems: 편집, 보관 or 꺼내기, 삭제 (not while the PO runs, 보관 only when the room may go)", () => {
  const ids = (ch, o) => I.channelMenuItems(ch, o).map((x) => x.id);
  assert.deepEqual(ids(rec("a", "A")), ["edit", "archive", "delete"]);
  assert.deepEqual(ids(rec("a", "A", { archived: true })), ["edit", "restore", "delete"]);
  assert.deepEqual(ids(rec("a", "A", { po: "p" }), { live: true }), ["edit", "delete"]);
  assert.match(I.channelMenuItems(rec("a", "A", { po: "p" }), { live: true }).at(-1).disabled, /코디네이터/);
  assert.deepEqual(ids(rec("a", "A", { po: "p" }), { canArchive: true }), ["edit", "archive", "delete"]);
  assert.equal(I.channelMenuItems(rec("a", "A", { po: "p" }), { canArchive: true }).at(-1).disabled, undefined);
  assert.deepEqual(I.channelMenuItems(null), []);
});

test("the CLI: channel-edit, channel-del and channel-arch write the file; a bad file or argument is refused and left as it was", () => {
  const d = tmp();
  const run = (...a) => JSON.parse(spawnSync(process.execPath, [path.join(__dirname, "../mods/inbox/inbox.cjs"), ...a], { env: { ...process.env, HERDR_INBOX_DIR: d }, encoding: "utf8" }).stdout);
  const a = run("channel-add", "Dev").channel, b = run("channel-add", "Ops").channel;
  assert.equal(run("channel-edit", a.id, JSON.stringify({ name: "Dev2", desc: "설명" })).channel.desc, "설명");
  assert.match(run("channel-edit", a.id, JSON.stringify({ name: "ops" })).error, /같은 이름/);
  assert.match(run("channel-edit", a.id, "not json").error, /고치지 못/);
  assert.equal(I.readChannels(d).find((c) => c.id === a.id).name, "Dev2");
  assert.equal(run("channel-arch", b.id, "1").channel.archived, true);
  assert.equal("archived" in run("channel-arch", b.id, "0").channel, false);
  const seed = JSON.stringify({ name: "Room", po: "p1", space: null });
  assert.equal(run("channel-edit", "p1", JSON.stringify({ name: "Mine" }), seed).channel.po, "p1");
  assert.equal(run("channel-del", "p1", seed).channel.deleted, true);
  assert.equal(run("channel-del", b.id).removed, true);
  assert.deepEqual(I.readChannels(d).map((c) => c.id), [a.id, "p1"]);
  assert.equal(run("channels-migrate", JSON.stringify([{ id: "p1", name: "Room" }])).changed, false); // the deleted one stays deleted
  const cj = path.join(d, "channels.json");
  fs.writeFileSync(cj, "{not json");
  assert.match(run("channel-del", a.id).error, /./);
  assert.equal(fs.readFileSync(cj, "utf8"), "{not json");
  fs.rmSync(d, { recursive: true, force: true });
});

test("#219 main.js: right-click menu, edit dialog, delete confirm and archive are wired", () => {
  assert.match(body("navRow"), /on_mouse_down\("right"/);
  assert.match(body("navCell"), /on_mouse_down\("right"/);
  const rail = body("navRail");
  assert.match(rail, /openChMenu/);
  assert.match(rail, /f\.keptCh/);
  assert.match(body("chMenuView"), /on_mouse_down_out/);
  assert.match(body("chMenuView"), /channelMenuItems/);
  assert.match(body("navKey"), /escape/);
  assert.match(body("mainShell"), /on_key_down\(\(e, c\) => this\.navKey\(e, c\)\)/);
  assert.match(body("mainShell"), /chEditDialog/);
  assert.match(body("chEditDialog"), /채널 편집/);
  assert.match(body("chSave"), /"channel-edit"/);
  assert.match(body("chDelDialog"), /채널을 지울까요\?/);
  assert.match(body("chDelDialog"), /지우기/);
  assert.match(body("chDelete"), /"channel-del"/);
  assert.match(body("chDelete"), /section: "inbox"/); // the deleted channel on screen: back to the Inbox
  assert.match(body("openChDel"), /live\) \{ this\.msg/); // not while the PO runs
  assert.match(body("chArchive"), /"channel-arch"/);
  assert.match(body("chArchive"), /archiveRoom\(ch\.po/);
  assert.match(body("channelEmpty"), /ch-edit/);
  assert.match(body("channelEmpty"), /ch-restore/);
  assert.match(body("chCreate"), /d\.mode\) return/); // the create path ignores the edit and delete dialogs
  assert.match(body("chCur"), /deletedRooms\(/);
});

const recP = (id, name, po, extra = {}) => ({ id, name, space: null, po, created: "", ...extra });
test("updateChannel: deleting an aliased room tombstones every record of that room, so the older twin does not take its place", () => {
  const list = [recP("A", "old", "A"), recP("B", "new", "B")];
  const alias = { A: "B" }; // #192: A was merged into B
  const seed = { name: "new", po: "B", space: null, alias };
  const r = I.updateChannel(list, "B", { deleted: true }, seed);
  assert.deepEqual(r.channels.map((c) => [c.id, Boolean(c.deleted)]), [["A", true], ["B", true]]);
  assert.deepEqual(I.dedupeChannels(I.liveChannels(r.channels), alias), []); // nothing shows
  assert.deepEqual(I.deletedRooms(r.channels), ["A", "B"]); // and each hides its own room
  const other = I.updateChannel([...list, recP("C", "c", "C")], "B", { deleted: true }, seed);
  assert.equal(other.channels.find((c) => c.id === "C").deleted, undefined); // another room is untouched
  const bare = I.updateChannel(list, "B", { deleted: true }); // no alias: only itself
  assert.equal(bare.channels.find((c) => c.id === "A").deleted, undefined);
});
test("updateChannel: a row whose id is not stored finds the record of its room by po (alias resolved, a tombstone revived) and never makes a second one", () => {
  const alias = { A: "B" };
  const seed = { name: "x", po: "B", space: null, alias };
  const e = I.updateChannel([recP("ch-1", "stored", "A")], "B", { name: "renamed" }, seed);
  assert.equal(e.channels.length, 1);
  assert.deepEqual([e.channel.id, e.channel.po, e.channel.name], ["ch-1", "A", "renamed"]);
  const t = I.updateChannel([recP("ch-1", "stored", "B", { deleted: true })], "B", { desc: "back" }, { name: "x", po: "B", space: null });
  assert.equal(t.channels.length, 1);
  assert.equal(t.channel.id, "ch-1");
  assert.equal("deleted" in t.channel, false);
  const live = I.updateChannel([recP("t", "t", "B", { deleted: true }), recP("l", "l", "B")], "zz", { name: "n" }, { name: "x", po: "B", space: null });
  assert.equal(live.channel.id, "l"); // a live record is preferred over a tombstone
  assert.match(I.updateChannel([], "q", { name: "x" }, { name: "x", po: "B", space: null }).error, /찾지 못/); // id and po differ and nothing is stored: still refused
});
test("channel-del / channel-edit CLI: the seed carries the alias, the file ends with every twin hidden", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chdel-"));
  I.writeChannels(dir, [recP("A", "old", "A"), recP("B", "new", "B")]);
  const r = I.updateChannelFile(dir, "B", { deleted: true }, { name: "new", po: "B", space: null, alias: { A: "B" } });
  assert.equal(r.channel.deleted, true);
  assert.deepEqual(I.readChannels(dir).map((c) => Boolean(c.deleted)), [true, true]);
});
test("#219 main.js: a delete sends the alias, clears the nav and the remembered pick of its room; a load older than a channel write keeps the newer list; the dialog text is true", () => {
  assert.match(body("chSeed"), /alias: \{ \.\.\.alias \}/);
  assert.match(body("chSave"), /this\.chSeed\(d\.ch\)/);
  assert.match(body("chDelete"), /this\.chSeed\(d\.ch\)/);
  assert.match(body("chDelete"), /this\.chGone\(d\.ch\)/);
  const g = body("chGone");
  assert.match(g, /this\.nav\.channel === ch\.id \|\| room/);
  assert.match(g, /pick === ch\.po/);
  assert.match(g, /putShared\(PICK_KEY, ""\)/);
  assert.match(body("chRun"), /this\.chTick\+\+/);
  const load = body("load");
  assert.match(load, /const tick = this\.chTick/);
  assert.match(load, /tick !== this\.chTick && Array\.isArray\(this\.data\?\.channels\)\) d\.channels = this\.data\.channels/);
  const dlg = body("chDelDialog");
  assert.ok(!dlg.includes("다시 켜지면"), "no false promise");
  assert.match(dlg, /이름과 설명 없이/);
});

test("#219 channelTitle: a room shows its channel's (renamed) name, else the PO label; deleted and aliased channels follow liveChannels/dedupeChannels", () => {
  const chs = [{ id: "c1", name: "devnotes-2", po: "p1" }, { id: "c2", name: "plain", po: null }];
  assert.equal(I.channelTitle(chs, "p1", "PO · devnotes"), "devnotes-2");
  assert.equal(I.channelTitle(chs, "p9", "PO · other"), "PO · other"); // no channel: the label as before
  assert.equal(I.channelTitle(chs, "", "fb"), "fb");
  assert.equal(I.channelTitle(chs, null), "");
  assert.equal(I.channelTitle(undefined, "p1", "fb"), "fb");
  const raw = [{ id: "d", name: "gone", po: "p2", deleted: true }, { id: "o", name: "old room", po: "pOld" }];
  assert.equal(I.channelTitle(I.liveChannels(raw), "p2", "PO · p2"), "PO · p2"); // a deleted channel names nothing
  assert.equal(I.channelTitle(I.dedupeChannels(I.liveChannels(raw), { pOld: "pNew" }), "pNew", "PO · new"), "old room"); // #192: the merged room keeps the channel name
});

test("#219 main.js: view() names every room by its channel (not in solo, not the ~ room) each frame, and the room header reads that label", () => {
  const i = MAINJS.search(/^  view\(\) \{/m), j = MAINJS.indexOf("if (life) rooms.sort(", i);
  assert.ok(i >= 0 && j > i);
  const v = MAINJS.slice(i, j);
  assert.match(v, /if \(!solo\) \{[^\n]*\n\s*const chs = dedupeChannels\(liveChannels\(cleanChannels\(this\.data\?\.channels\)\), alias\);\n\s*for \(const r of rooms\) if \(r\.id !== PO_OTHER\) r\.label = channelTitle\(chs, r\.id, r\.label\);/);
  assert.ok(v.indexOf("r.label = channelTitle(") > v.indexOf("ghost: true"), "after the ghost room is added");
  assert.match(MAINJS, /const head = v\.pick === PO_OTHER \? OTHER_LABEL : curRoom\?\.label \?\? "";/);
});

test("#226 main.js: Esc closes the open thread after any open menu or dialog, and keeps its draft", () => {
  const nav = body("navKey");
  const at = (re) => nav.search(re);
  assert.ok(at(/this\.chDlg = null/) >= 0 && at(/this\.chMenu = null/) > at(/this\.chDlg = null/));
  assert.ok(at(/this\.menu = null/) > at(/this\.chMenu = null/)); // the @ / "/" menu before the thread
  assert.ok(at(/this\.nav\?\.thread\) this\.closeThread\(\)/) > at(/this\.menu = null/)); // the thread last
  const inp = body("inputKey");
  assert.ok(inp.indexOf("this.menuKey(e, c)") < inp.indexOf("this.nav?.thread) return")); // an open menu takes Esc first
  assert.ok(inp.indexOf("this.nav?.thread) return") < inp.indexOf("stopKey(")); // a thread's Esc is not a PO stop
  const close = body("closeThread");
  assert.doesNotMatch(close, /set_value|roomDrafts|draftRoom/); // the draft is not touched: syncRoom keeps it in the thread's slot
});
