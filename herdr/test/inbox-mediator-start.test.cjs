// #287: 중재자 켜기 (a channel with no PO): the id choice, the hc run arguments, the run answer, the button's block, the channels.json po write, and the wiring in main.js.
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

test("mediatorName: po-<id> within 32 chars of a-z0-9-_, numbered while a live terminal has it", () => {
  assert.equal(I.mediatorName("ch-abc123", []), "po-ch-abc123");
  const long = I.mediatorName("a".repeat(40), []);
  assert.equal(long.length, 32);
  assert.ok(/^[a-z0-9_-]{1,32}$/.test(long));
  assert.equal(I.mediatorName("room", [{ name: "po-room" }]), "po-room-2");
  const n2 = I.mediatorName("a".repeat(40), [{ name: long }]);
  assert.ok(n2.length <= 32 && n2 !== long && /-2$/.test(n2));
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
  assert.match(MAIN, /this\.button\(t, "ch-med-on", "중재자 켜기"/);
  assert.match(MAIN, /"중재자를 켜는 중…"/);
  const flow = MAIN.slice(MAIN.indexOf("async medFlow("), MAIN.indexOf("// On load (the UI mode only)"));
  assert.ok(flow.indexOf("mediatorRunArgs(") > 0 && flow.indexOf("restartClaudeLine(") > flow.indexOf("mediatorRunArgs("));
  assert.ok(flow.indexOf('sendLine(po, "/PO"') > flow.indexOf("restartClaudeLine("));
  assert.ok(flow.indexOf('"channel-edit", ch.id, JSON.stringify({ po: id })') > flow.indexOf('sendLine(po, "/PO"'));
  assert.ok(!/hc\(\["(run|label)"/.test(MAIN.replace(/hc\(mediatorRunArgs/g, "")));
  const mig = MAIN.slice(MAIN.indexOf("  chMigrate(cx) {"), MAIN.indexOf("// ---- parts"));
  assert.match(mig, /starting\.has\(x\.id\)/);
});
