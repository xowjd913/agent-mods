#!/usr/bin/env node
// PO hook: runs as a Claude Code hook (Stop, UserPromptSubmit, SubagentStart and SubagentStop) and mirrors what happens in a PO terminal onto the PO desk,
// so the person never has to read the terminal:
//   Stop              -> {kind:"say", text: the PO's final reply}      (a left PO bubble); a final reply that is only one emoji -> {kind:"react", emoji, op:"add", pid} (#237: a reaction to that prompt)
//   UserPromptSubmit  -> {kind:"me",  text: what was typed/pasted}    (a right bubble; the desk drops the ones it sent itself)
//   a prompt with "[Image #N]" (a picture pasted in the terminal) also gets {kind:"img", pid, imgs:[<0600 files in <app root>/data/inbox/img/>]}: the prompt
//   carries only the placeholder, so the pictures are read from the transcript (transcript_path) by a short detached worker that waits for the
//   transcript to hold the prompt, and once more at Stop. A picture that cannot be found stays a small "picture" chip on the desk.
// SubagentStart / SubagentStop (#160) are not a PO matter: they are recorded for ANY terminal by ./subagents.cjs (one small file per subagent, no `hc`
// call, no PO gate) so agent-groups can show the subagents a leader runs under that leader's row.
// Stop and UserPromptSubmit of ANY terminal (#194) also record the session's transcript path in <inbox dir>/session/<terminal id>.json (./session.cjs; no PO gate, no `hc` call)
// so the desk can read the model a leader or worker runs on.
// It also records the session's transcript path in <inbox dir>/po-session/<po id>.json (the desk sums that session's cost from it).
// appended to <inbox dir>/po/<po id>.jsonl (HERDR_INBOX_DIR, else ~/.herdr-inbox). Installed by `install.cjs hook`.
// Rules: exit 0 always and print nothing (the hook must never change, block or slow a session); do nothing unless the terminal
// is a PO (labels role=po and a valid po id; the names come from the profile, docs/inbox-contract.md §9, default as here) - leaders and workers are never written for.
// The coordinator model (./coordinator.cjs): `/coordinator` in an unlabelled terminal labels it as its repository's hub, and a worker report it receives is
// also written as that worker's report line (<inbox dir>/<worker>.jsonl).
// A plain session (no labels) is written to <inbox dir>/solo/<terminal id>.jsonl only when solo mode is on (#90: the flag file <inbox dir>/solo.on, off by default).
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync, spawn } = require("child_process");

const WAIT_MS = 1200; // the one `hc get` may take this long; longer means no desk line, not a slow session
const FILE_MAX = 1 << 20; // a PO file past 1 MiB is cut down to its newest KEEP bytes (whole lines) before the next line is added
const KEEP = 256 << 10;

// stdin of a hook is one JSON object. Anything else is nothing to do.
function readPayload() {
  try { const o = JSON.parse(fs.readFileSync(0, "utf8")); return o && typeof o === "object" ? o : null; } catch { return null; }
}

// The labels of this terminal (`hc get` prints one JSON object), or null.
function terminalLabels(id) {
  try {
    const out = execFileSync("hc", ["get", id], { encoding: "utf8", timeout: WAIT_MS, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, maxBuffer: 1 << 20 });
    const t = JSON.parse(out);
    return t && typeof t === "object" ? t : null;
  } catch { return null; }
}

// Appends one line to `file`, which holds plaintext prompts: created 0600 (an older file is tightened to 0600), and cut down to its newest
// whole lines when it grew past FILE_MAX.
function appendLine(file, text) {
  let size = 0;
  try { size = fs.statSync(file).size; } catch {}
  if (size > FILE_MAX) {
    const fd = fs.openSync(file, "r");
    let tail = "";
    try {
      const buf = Buffer.alloc(KEEP);
      const n = fs.readSync(fd, buf, 0, KEEP, size - KEEP);
      tail = buf.toString("utf8", 0, n);
    } finally { fs.closeSync(fd); }
    tail = tail.slice(tail.indexOf("\n") + 1);
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, tail, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  const fd = fs.openSync(file, "a", 0o600);
  try { try { fs.fchmodSync(fd, 0o600); } catch {} fs.writeSync(fd, text); } finally { fs.closeSync(fd); }
}

const IMG_WAIT_MS = 25000, IMG_POLL_MS = 1000;

// Reads the pictures of every pending "[Image #N]" prompt of `file` from the transcript and appends one {kind:"img"} line per prompt that has some.
// Returns how many prompts are still without pictures.
function fillImages(file, transcript, I = require("./inbox.cjs"), now = Date.now()) {
  const root = I.appRoot();
  let left = 0;
  for (const { pid, text } of I.pendingImagePids(file)) {
    const imgs = transcript ? I.transcriptImages(transcript, pid, text.replace(/\[Image #\d+\]/g, "").trim() || text, root, now) : [];
    if (imgs.length) appendLine(file, JSON.stringify({ ts: new Date(now).toISOString(), kind: "img", pid, imgs, src: "hook" }) + "\n");
    else left++;
  }
  return left;
}

// Detached worker: polls the transcript until the pictures of the pending prompts are in it (or IMG_WAIT_MS passed).
function imageWorker(file, transcript) {
  const t0 = Date.now();
  const tick = () => {
    let left = 0;
    try { left = fillImages(file, transcript); } catch { left = 0; }
    if (left > 0 && Date.now() - t0 < IMG_WAIT_MS) setTimeout(tick, IMG_POLL_MS); else process.exit(0);
  };
  tick();
}

function startWorker(file, transcript) {
  try {
    const c = spawn(process.execPath, [__filename, "--images", file, transcript], { detached: true, stdio: "ignore", windowsHide: true, env: process.env });
    c.on("error", () => {});
    c.unref();
  } catch {}
}

const C = require("./coordinator.cjs");

function run(env = process.env, payload = readPayload(), I = null, get = terminalLabels, now = Date.now(), spawnWorker = startWorker, claim = C.claimCoordinator) {
  const id = String(env.HC_TERMINAL_ID ?? "").trim();
  if (!id) return null;
  try { if (require("./headless.cjs").isHeadless(env, payload)) return null; } catch {}
  // Subagent events (#160): before anything heavy (inbox.cjs is not even loaded), and outside the PO gate: a leader or a worker runs subagents too.
  if (payload?.hook_event_name === "SubagentStart" || payload?.hook_event_name === "SubagentStop") {
    const rec = require("./subagents.cjs").record(env, payload, now);
    if (rec) subChat(env, id, payload, rec, I, get, now);
    return null;
  }
  // #194: which transcript this terminal's session writes (Stop / UserPromptSubmit of ANY terminal), so the desk can show the model a leader runs on. Same place as above: before the PO gate.
  try { require("./session.cjs").record(env, payload, now); } catch {}
  // #237: when this terminal's turn began / ended (the desk's automatic 👀 and ✅ under a message), also for ANY terminal. Same file family, no `hc` call.
  try { require("./session.cjs").recordTurn(env, payload, now); } catch {}
  I ??= require("./inbox.cjs");
  // The cheap checks come before the `hc` call: most hook runs are other events or lines with nothing to write.
  let line = I.hookLine(payload, now);
  if (!line) return null;
  // #237: a final reply that is only one emoji is a reaction to the prompt it answers (same prompt id), not a message: {kind:"react"} instead of {kind:"say"}.
  if (line.kind === "say") {
    const emoji = I.loneEmoji(line.text);
    if (emoji && line.pid) line = { ts: line.ts, kind: "react", emoji, op: "add", pid: line.pid, src: "hook" };
  }
  if (I.loadNames(env)) { I.setNames(null); return null; } // the profile (docs/inbox-contract.md §9) names the agent, the hub role and its folder; a broken one writes nothing
  let t = get(id);
  if (t && I.isAgentName(t.name) && t.parent) { if (!workerStarted(t, id, line, I, get, now)) workerHeard(t, id, line, I, get, now); return null; }
  if (!t || I.isAgentName(t.name) || t.parent) return null; // a hub terminal has no name of an agent and no parent terminal
  // The coordinator model: a terminal that starts `/coordinator` without a role label becomes its repository's hub (coordinator.cjs).
  if (line.kind === "me" && C.isCoordinatorPrompt(line.text) && claim({ me: id, terminal: t, cwd: typeof payload?.cwd === "string" ? payload.cwd : "", I, names: I.plainNames() })) t = get(id) ?? t;
  const po = I.poId(t); // the hub role label and a valid hub id label (po=<id> by default)
  // #90: a plain terminal (no PO label) is a solo room, written only while the person has turned solo mode on (the flag file); never for a leader/worker (above).
  const solo = !po && !t.labels?.role && I.soloEnabled(I.inboxDir());
  const file = po ? I.poFile(I.inboxDir(), po) : solo ? I.soloFile(I.inboxDir(), id) : null;
  if (!file) return null;
  // A worker's report to its coordinator (`hc send`) becomes that worker's report line, so the desk shows it as the worker's card.
  let rep = null;
  if (po && line.kind === "me") {
    try { rep = C.workerReport(line.text, { unwrap: I.unwrapTags, isAgent: I.isAgentName, lookup: (n) => { const w = get(n); return w && w.name === n ? w.address ?? "" : ""; } }); } catch {}
    if (rep?.bare) line = { ...line, text: C.wrapReport(line.text, rep) };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  appendLine(file, JSON.stringify(line) + "\n");
  if (rep) { try { C.recordReport(I.inboxDir(), rep, po, I, appendLine, now); } catch {} }
  // #482: a 완료 / 리뷰 반영 report answers what the worker was reading (its 👀 become ✅); a turn that merged a PR gets 🎉 on that worker's report.
  if (rep && (rep.kind === "done" || rep.kind === "other")) { try { require("./subchat.cjs").ackLines(I.inboxDir(), rep.name, { now, terminal: rep.terminal }); } catch {} }
  const tpc = typeof payload?.transcript_path === "string" && (!payload.agent_kind || payload.agent_kind === "claude") ? payload.transcript_path : "";
  if (po && payload?.hook_event_name === "Stop" && tpc) celebrateMerges(I, po, tpc, now); // also a turn that ended with a lone emoji (a react line)
  // Which transcript this PO's session writes, so the desk can sum its cost (after a /clear the next prompt records the new session).
  // #90: a solo room records it too, under its terminal id (the usage line of the room reads it back).
  if (po || solo) { try { I.writePoSession(I.inboxDir(), po || id, payload, now); } catch {} }
  // A prompt with a picture placeholder gets its pictures from the transcript (a worker, since the transcript may not hold it yet);
  // Stop tries once more for any prompt still without (the hook of this very event has nothing to wait for).
  // Only a Claude transcript holds the pictures (agent-hook.cjs marks other CLIs with agent_kind).
  const tp = typeof payload?.transcript_path === "string" && (!payload.agent_kind || payload.agent_kind === "claude") ? payload.transcript_path : "";
  if (tp && line.kind === "me" && /\[Image #\d+\]/.test(line.text)) { if (spawnWorker) spawnWorker(file, tp); }
  else if (tp && line.kind === "say") { try { fillImages(file, tp, I, now); } catch {} }
  return { file, line };
}

// A worker under a hub (its parent terminal): its first prompt (the task the coordinator sent) or, when it was started before this, its first stop opens its record.
function workerStarted(t, id, line, I, get, now) {
  try {
    const hub = I.poId(get(t.parent));
    if (!hub) return null;
    const label = String(t.labels?.[I.plainNames().labelSession ?? "session"] ?? "").trim();
    return C.recordStart(I.inboxDir(), { name: t.name, terminal: t.address || id, hub, title: label || "", task: line.kind === "me" ? line.text : "" }, I, appendLine, now);
  } catch { return null; }
}

// #482: a later prompt of a worker that its coordinator sent (`<hc from="<address> <name>">`) is the coordinator's bubble in the worker's thread. The sender is the
// worker's parent terminal, or (after a /coordinator resume) a terminal that is the hub of the same id; a parent that is gone is known by the hub id its record started under.
function workerHeard(t, id, line, I, get, now) {
  try {
    if (line.kind !== "me") return null;
    const from = C.hcFrom(line.text);
    if (!from || !from.terminal || from.terminal === (t.address || id)) return null;
    const S = require("./subchat.cjs");
    // A parent left behind by a /coordinator resume is still live but lost its hub labels: the record's hub is used then too.
    const parent = get(t.parent), parentHub = parent ? I.poId(parent) : "", hub = parentHub || S.recordHub(I.inboxDir(), t.name);
    if (!hub) return null;
    if (from.terminal !== t.parent || !parentHub) {
      const s = get(from.terminal);
      if (!s || I.isAgentName(s.name) || s.parent || I.poId(s) !== hub) return null;
    }
    return S.heard(I.inboxDir(), { name: t.name, terminal: t.address || id }, I.unwrapTags(line.text), { now });
  } catch { return null; }
}

function celebrateMerges(I, po, transcript, now) {
  try {
    const S = require("./subchat.cjs");
    for (const m of S.mergedIn(transcript)) S.celebrate(I.inboxDir(), { pr: m.pr, repo: m.repo, hub: po, now, isAgent: I.isAgentName });
  } catch {}
}

// A worker's subagent start / stop becomes the ask / answer bubbles of the worker's thread (subchat.cjs). A hub's (coordinator's) subagent named after a
// worker's issue ("리뷰: #<issue> …", #474) goes to that worker's thread, any other one to a thread of its own (#492). Other terminals keep their subagent rows only.
function subChat(env, id, payload, rec, I, get, now, S = require("./subchat.cjs"), live = liveNames) {
  try {
    I ??= require("./inbox.cjs");
    if (I.loadNames(env)) { I.setNames(null); return null; }
    const t = get(id);
    if (!t) return null;
    if (I.isAgentName(t.name) && t.parent) return S.record(I.inboxDir(), payload, { name: t.name, terminal: t.address || id }, rec, { now });
    const hub = I.isAgentName(t.name) || t.parent ? "" : I.poId(t);
    if (!hub) return null;
    const stop = payload?.hook_event_name === "SubagentStop";
    const w = stop && rec.worker ? rec.worker : S.findWorker(I.inboxDir(), hub, rec.desc, { ref: stop ? String(payload.agent_id ?? "") : "", isAgent: I.isAgentName, live });
    if (stop && w && S.isSubThread(w.name) && rec.desc) { // #492 its task name came after the start: a worker it names now takes it over
      const late = S.findWorker(I.inboxDir(), hub, rec.desc, { isAgent: I.isAgentName, live });
      if (late) return S.moveThread(I.inboxDir(), payload, hub, rec, late, { now });
    }
    const own = !w || S.isSubThread(w.name); // #492 no worker's issue: the subagent's own thread in the channel
    if (own && stop && !rec.worker) return null; // its start went nowhere (before the hook was installed)
    const to = own ? { name: S.subThreadName(payload.agent_id), terminal: t.address || id } : w;
    if (!to.name) return null;
    if (!stop) require("./subagents.cjs").remember(env, payload.agent_id, to); // the stop goes to the thread the start went to
    return own ? S.threadRecord(I.inboxDir(), payload, hub, rec, { now, terminal: t.address || id }) : S.record(I.inboxDir(), payload, w, rec, { now, hub: true });
  } catch { return null; }
}

// The names of the live terminals (`hc ls --json`), or null.
function liveNames() {
  try {
    const o = JSON.parse(execFileSync("hc", ["ls", "--json"], { encoding: "utf8", timeout: WAIT_MS, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, maxBuffer: 4 << 20 }));
    const list = Array.isArray(o?.terminals) ? o.terminals : Array.isArray(o) ? o : [];
    return new Set(list.filter((t) => t?.name && (t.state ?? "live") === "live").map((t) => t.name));
  } catch { return null; }
}

module.exports = { run, workerStarted, subChat, fillImages, terminalLabels, appendLine, FILE_MAX, KEEP };

if (require.main === module) {
  if (process.argv[2] === "--images") {
    try { imageWorker(process.argv[3], process.argv[4]); } catch { process.exit(0); } // the worker exits itself when done
  } else {
    try { run(); } catch { /* never fail the session */ }
    process.exit(0);
  }
}
