"use strict";
// #324 desk actions asked from the phone (remote/act.jsonl): the op check (remoteActOp), the reader (readRemoteAct) and which ops a desk
// load runs (remoteActPick: the first load only marks, old ones are answered as stale).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("../mods/inbox/inbox.cjs");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const T0 = Date.parse("2026-12-10T03:00:00.000Z");
const op = (o = {}) => ({ v: 1, id: `a-${T0}-1`, ms: T0, kind: "med-on", ch: "c1", src: "phone", ...o });

test("remoteActOp keeps only well-formed ops of a known kind", () => {
  assert.equal(I.remoteActOp(op()).kind, "med-on");
  assert.equal(I.remoteActOp(op({ kind: "rm-rf" })), null);
  assert.equal(I.remoteActOp(op({ id: "" })), null);
  assert.equal(I.remoteActOp(op({ ch: "../x" })), null);
  assert.equal(I.remoteActOp(op({ kind: "ch-add", ch: undefined, name: "  " })), null);
  const add = I.remoteActOp(op({ kind: "ch-add", ch: undefined, name: "디자인", space: "s1" }));
  assert.equal(add.name, "디자인"); assert.equal(add.space, "s1");
  assert.equal(I.remoteActOp(op({ kind: "ch-arch" })), null, "보관 needs on");
  assert.equal(I.remoteActOp(op({ kind: "ch-arch", on: false })).on, false);
  assert.equal(I.remoteActOp(op({ kind: "ch-edit", name: "a", desc: "x".repeat(301) })), null);
  for (const k of I.ACT_KINDS) assert.ok(typeof k === "string");
});

test("remoteActPick: the first load marks only; later ones run new ops and answer old ones as stale", () => {
  const ops = [op({ id: "a1", ms: T0 }), op({ id: "a2", ms: T0 + 1000 })];
  assert.deepEqual(I.remoteActPick(ops, null, T0 + 2000), { mark: T0 + 1000, run: [], stale: [] });
  const r = I.remoteActPick([...ops, op({ id: "a3", ms: T0 + 2000 })], T0 + 1000, T0 + 3000);
  assert.deepEqual(r.run.map((x) => x.id), ["a3"]); assert.equal(r.mark, T0 + 2000);
  const late = I.remoteActPick([op({ id: "a4", ms: T0 })], T0 - 1, T0 + 10 * 60 * 1000);
  assert.deepEqual(late.stale.map((x) => x.id), ["a4"]); assert.deepEqual(late.run, []);
});

test("readRemoteAct reads act.jsonl once per id, oldest first, skipping bad lines", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-act-"));
  fs.mkdirSync(path.join(dir, "remote"));
  const ls = [op({ id: "b", ms: T0 + 5 }), op({ id: "a", ms: T0 }), op({ id: "b", ms: T0 + 5 }), op({ kind: "nope", id: "c" })].map((x) => JSON.stringify(x));
  fs.writeFileSync(path.join(dir, "remote", "act.jsonl"), [...ls, "{broken"].join("\n") + "\n");
  assert.deepEqual(I.readRemoteAct(dir).map((x) => x.id), ["a", "b"]);
  assert.deepEqual(I.readRemoteAct(path.join(dir, "missing")), []);
});

test("main.js keeps its own copy of remoteActPick and runs phone ops on load", () => {
  assert.match(MAIN, /function remoteActPick\(/);
  assert.match(MAIN, /this\.phoneActs\(cx\)/);
});

test("remoteActOp tpl: a template name with no space or @ and a non-blank task", () => {
  assert.deepEqual(I.remoteActOp(op({ kind: "tpl", tpl: "web", task: "로그인 고치기" })), { id: `a-${T0}-1`, ms: T0, kind: "tpl", ch: "c1", tpl: "web", task: "로그인 고치기" });
  assert.equal(I.remoteActOp(op({ kind: "tpl", tpl: "web", task: "  " })), null);
  assert.equal(I.remoteActOp(op({ kind: "tpl", tpl: "a b", task: "x" })), null);
  assert.equal(I.remoteActOp(op({ kind: "tpl", tpl: "@web", task: "x" })), null);
  assert.equal(I.remoteActOp(op({ kind: "tpl", tpl: "web", task: "x".repeat(4001) })), null);
  assert.match(MAIN, /o\.kind === "tpl"/);
});

test("#362 sp-add / sp-folder: a checked folder, sp-folder needs a space and on; moveChannelSpace moves one space's channels", () => {
  const sp = (o) => op({ ch: undefined, ...o });
  assert.deepEqual(I.remoteActOp(sp({ kind: "sp-add", folder: " /Users/me/repo ", name: " 앱 " })), { id: `a-${T0}-1`, ms: T0, kind: "sp-add", folder: "/Users/me/repo", name: "앱" });
  assert.deepEqual(I.remoteActOp(sp({ kind: "sp-add", folder: "~/repo" })), { id: `a-${T0}-1`, ms: T0, kind: "sp-add", folder: "~/repo" });
  for (const folder of ["", "repo", "/a\nb", "~x", "/" + "a".repeat(1024), 5]) assert.equal(I.remoteActOp(sp({ kind: "sp-add", folder })), null, String(folder));
  assert.deepEqual(I.remoteActOp(sp({ kind: "sp-folder", space: "s1", folder: "/b", on: true })), { id: `a-${T0}-1`, ms: T0, kind: "sp-folder", space: "s1", folder: "/b", on: true });
  assert.equal(I.remoteActOp(sp({ kind: "sp-folder", space: "s1", folder: "/b" })), null, "needs on");
  assert.equal(I.remoteActOp(sp({ kind: "sp-folder", space: "s 1", folder: "/b", on: false })), null);
  assert.equal(I.remoteActOp(sp({ kind: "sp-folder", folder: "/b", on: false })), null);
  const chans = [{ id: "a", name: "a", space: "s1" }, { id: "b", name: "b", space: "s2" }, { id: "c", name: "c", space: "s1", deleted: true, po: "p" }];
  const m = I.moveChannelSpace(chans, "s1", "s9");
  assert.deepEqual(m.moved, ["a", "c"]);
  assert.deepEqual(m.channels.map((c) => c.space), ["s9", "s2", "s9"]);
  assert.equal(m.channels[2].po, "p");
  assert.deepEqual(I.moveChannelSpace(chans, "s1", "s1").moved, []);
  assert.deepEqual(I.moveChannelSpace(chans, "zz", "s9").moved, []);
  assert.match(MAIN, /o\.kind === "sp-folder"/);
  assert.match(MAIN, /o\.kind === "sp-add"/);
});

test("#427 remoteActOp ch-stop needs a channel id and carries nothing else; a desk without the kind drops the line", () => {
  assert.deepEqual(I.remoteActOp(op({ kind: "ch-stop", on: true, name: "x" })), { id: `a-${T0}-1`, ms: T0, kind: "ch-stop", ch: "c1" });
  assert.equal(I.remoteActOp(op({ kind: "ch-stop", ch: undefined })), null);
  assert.equal(I.remoteActOp(op({ kind: "ch-stop", ch: "../x" })), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-act-"));
  fs.mkdirSync(path.join(dir, "remote"));
  fs.writeFileSync(path.join(dir, "remote", "act.jsonl"), JSON.stringify(op({ id: "s", kind: "ch-stop" })) + "\n");
  assert.deepEqual(I.readRemoteAct(dir).map((x) => x.kind), ["ch-stop"]);
});

test("phoneActTouched: a pane nobody draws loads only when act.jsonl (or the whole folder) moved", () => {
  const r = "/u/.herdr-inbox/remote";
  assert.equal(I.phoneActTouched([`${r}/act.jsonl`], r), true);
  assert.equal(I.phoneActTouched([`${r}/seen.json`, `${r}/sent.jsonl`], r), false);
  assert.equal(I.phoneActTouched([`${r}/`], r), true, "a batch holding the root means anything moved");
  assert.equal(I.phoneActTouched([`${r}/react.jsonl`], `${r}/`), false);
  assert.equal(I.phoneActTouched([], r), false);
  assert.equal(I.phoneActTouched(null, r), false);
  assert.match(MAIN, /function phoneActTouched\(/);
  assert.match(MAIN, /this\.phoneWatchTick\(cx\)/);
  assert.match(MAIN, /if \(phoneActTouched\(paths, remote\)\) this\.load\(cx\)/);
});
