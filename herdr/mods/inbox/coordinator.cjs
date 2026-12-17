// The coordinator model (agent-playbook /coordinator skill, docs/inbox-contract.md §15): one coordinator terminal per repository and Herdr workers
// (dev-<issue>-<summary>) that report to it with `hc send`. Workers write no inbox file and set no label beyond their launch labels, so the PO hook
// (po-hook.cjs) does the desk's part here:
//   - a terminal that runs `/coordinator` and has no role label yet gets the hub labels (role=<hub role>, <hub id label>=<repo id>), taking over the id
//     of an older live coordinator of the same repository (a `/coordinator resume` handoff), whose hub labels are cleared (a channel's mediator is left alone);
//   - a worker report the coordinator received (`<hc from="<id> <name>">[<name>] 완료|막힘|질문|리뷰 반영` ...) becomes a report line in
//     <inbox dir>/<name>.jsonl, so the desk, the work board and the phone show it as that worker's card.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const WAIT_MS = 1500;
const REPORT_KINDS = { "완료": "done", "막힘": "stop", "질문": "decision", "리뷰 반영": "other" };
const COORD_PROMPT = /^\s*\/coordinator(?:\s|$)/;
const ID_MAX = 40;
const TAIL_BYTES = 256 << 10;

const isCoordinatorPrompt = (text) => COORD_PROMPT.test(String(text ?? ""));

// A repository folder name -> a hub id (lowercase a-z 0-9 -, at most 40), "" when nothing is left.
const repoId = (name) => String(name ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+/, "").slice(0, ID_MAX).replace(/-+$/, "");

// The `from` of an <hc> wrapper at the start of a prompt (a long one comes inside <pasted_content>) -> {terminal, name} or null.
function hcFrom(text) {
  const m = /^\s*(?:<[\\/]{0,2}pasted_content\b[^<>\n]*>\s*)?<hc\s+from="([^"]*)"/.exec(String(text ?? ""));
  if (!m) return null;
  const w = m[1].trim().split(/\s+/).filter(Boolean);
  return w.length >= 2 ? { terminal: w[0], name: w[w.length - 1] } : null;
}

// A worker report the coordinator received -> {name, terminal, kind, title, body, link} or null. `unwrap` removes the wrapper tags (inbox.cjs unwrapTags),
// `isAgent` tests a worker name. The first line is "[<name>] <완료|막힘|질문|리뷰 반영>" (words after the status are kept in the title); the sender's name wins
// over the bracket. The link is the URL of the "PR:" line, else the first URL of the report.
// hc 0.1.23 delivers some sends without the <hc from=...> wrapper: then the bracket name must be a worker name and `lookup(name)` (its live terminal's
// address, "" when none) must find it, so a line the person typed that merely looks like a report is not taken.
function workerReport(text, { unwrap, isAgent, lookup = () => "" }) {
  let from = hcFrom(text);
  if (!from) {
    const b = /^\s*\[([A-Za-z0-9][A-Za-z0-9._-]{0,63})\]/.exec(String(unwrap(text) ?? "")); // a long send comes inside <pasted_content>
    const terminal = b && isAgent(b[1]) ? String(lookup(b[1]) ?? "") : "";
    if (terminal) from = { terminal, name: b[1], bare: true };
  }
  if (!from || !isAgent(from.name)) return null;
  const body = String(unwrap(text) ?? "").replace(/\r/g, "").trim();
  const lines = body.split("\n");
  const first = (lines[0] ?? "").trim();
  const m = /^\[[^\]\n]*\]\s*(완료|막힘|질문|리뷰\s*반영)(?=$|[\s:.,·—-])/.exec(first);
  if (!m) return null;
  const kind = REPORT_KINDS[m[1].replace(/\s+/g, " ")];
  const rest = compactBody(lines.slice(1));
  const url = (s) => (/https?:\/\/[^\s<>()"'`]+/.exec(s ?? "") ?? [""])[0].replace(/[.,;:]+$/, "");
  const prLine = lines.slice(1).find((l) => /^\s*[-*]?\s*PR\s*[:：]/i.test(l));
  return { name: from.name, terminal: from.terminal, ...(from.bare ? { bare: true } : {}), kind, title: `[${from.name}] ${first.replace(/^\[[^\]\n]*\]\s*/, "")}`, body: rest, link: url(prLine) || url(rest) };
}

// The report body as a card reads it at a glance: one line per field ("브랜치: x"), blank lines dropped, at most 8 lines; a long value is cut (질문 and 막힘
// keep more, since the person answers them). The whole report stays in the coordinator's own record.
const FIELD_MAX = 100, ASK_MAX = 240, BODY_LINES = 8;
function compactBody(lines) {
  const out = [];
  for (const raw of lines) {
    const l = String(raw ?? "").replace(/\s+/g, " ").trim();
    if (!l) continue;
    const ask = /^[-*]?\s*(질문|막힘)\s*[:：]/.test(l);
    const max = ask ? ASK_MAX : FIELD_MAX;
    out.push([...l].length > max ? `${[...l].slice(0, max - 1).join("")}…` : l);
  }
  return out.slice(0, BODY_LINES).join("\n");
}

function readTail(file) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return ""; }
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, TAIL_BYTES), buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const text = buf.toString("utf8");
    return size > len ? text.slice(text.indexOf("\n") + 1) : text;
  } finally { fs.closeSync(fd); }
}

// Appends the report as a contract line (docs/inbox-contract.md §3) to <dir>/<name>.jsonl. A newer report closes the worker's open question first (an
// `answered` line): the worker went on, so the question was answered through the coordinator. -> the file, or null when the name is not a safe file name.
function recordReport(dir, rep, hub, I, append, now = Date.now()) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(rep.name)) return null;
  const file = path.join(dir, `${rep.name}.jsonl`);
  const ts = new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
  const base = { v: 1, ts, leader: rep.name, terminal: rep.terminal, ...(hub ? { po: hub } : {}) };
  let open = null;
  try { open = I.summarize(rep.name, readTail(file)).open; } catch {}
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (open) append(file, JSON.stringify({ ...base, kind: "answered", title: "", body: open.kind, link: "", src: "hc" }) + "\n");
  append(file, JSON.stringify({ ...base, kind: rep.kind, title: rep.title, body: rep.body, link: rep.link, src: "hc" }) + "\n");
  return file;
}

// A worker's first line in its record, written when it gets its task (or, for a worker started before this, at its first stop): the desk shows the worker as
// a thread under the message it works on from the start, not only after its first report. -> the file, or null when it has a record already or a bad name.
function recordStart(dir, w, I, append, now = Date.now()) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(w.name)) return null;
  const file = path.join(dir, `${w.name}.jsonl`);
  try { if (fs.statSync(file).size > 0) return null; } catch {}
  const ts = new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
  const task = String(I.unwrapTags(w.task ?? "") ?? "").replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  append(file, JSON.stringify({ v: 1, ts, leader: w.name, terminal: w.terminal, ...(w.hub ? { po: w.hub } : {}), kind: "start", title: String(w.title || `[${w.name}] 시작`), body: compactBody(task.slice(0, 12)), link: "", src: "hook" }) + "\n");
  return file;
}

const hcJson = (args) => JSON.parse(execFileSync("hc", args, { encoding: "utf8", timeout: WAIT_MS, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, maxBuffer: 4 << 20 }));
const hcRun = (args) => { execFileSync("hc", args, { stdio: "ignore", timeout: WAIT_MS, windowsHide: true }); };
const gitTop = (cwd) => {
  try { return execFileSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", timeout: WAIT_MS, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim().replace(/[\\/]\.git$/, ""); } catch { return ""; }
};

// Which hub labels a new coordinator gets -> {id, channel, old: [addresses whose hub labels are cleared]}. Pure: `me` = this terminal's address,
// `repo` = its repository's main folder ("" = not a repository: the folder itself), `terms` = the live terminals [{address, cwd, labels}],
// `repoOf` = a terminal folder -> its repository's main folder, `names` = {labelRole, hubRole, hubIdLabel}, `valid` = a hub id test,
// `channels` = channels.json's records (tombstones too). A hub with a `channel` label is a channel's mediator: never taken over nor cleared.
// With no older coordinator, the folder's own room (base, base-2, ...) whose channel is not deleted and has no running hub is taken again; a new id skips
// every channel's id and po, so a deleted channel's room is never taken again (#411).
function coordinatorPlan({ me, cwd, repo, terms, repoOf, names, valid, channels = [] }) {
  const home = repo || cwd;
  const hubs = (terms ?? []).filter((t) => t && t.address !== me && String(t.labels?.[names.labelRole] ?? "").toLowerCase() === names.hubRole.toLowerCase());
  const same = hubs.filter((t) => { const c = String(t.cwd ?? ""); return c && (repoOf(c) || c) === home && !String(t.labels?.channel ?? "").trim(); });
  const old = same.map((t) => t.address);
  const dead = new Set((channels ?? []).filter((c) => c?.deleted && c.po).map((c) => c.po));
  const prev = same.map((t) => String(t.labels?.[names.hubIdLabel] ?? "").trim()).find((id) => valid(id) && !dead.has(id));
  if (prev) return { id: prev, channel: "", old };
  const running = new Set(hubs.map((t) => String(t.labels?.[names.hubIdLabel] ?? "").trim()));
  const taken = new Set([...running, ...(channels ?? []).flatMap((c) => [c?.id, c?.po])]);
  const base = repoId(path.basename(home)) || "coordinator";
  const nth = (n) => (n < 2 ? base : `${base.slice(0, ID_MAX - String(n).length - 1).replace(/-+$/, "")}-${n}`);
  const ids = Array.from({ length: 99 }, (_, i) => nth(i + 1)).filter(valid);
  const kept = ids.find((id) => !running.has(id) && (channels ?? []).some((c) => c && !c.deleted && c.po === id));
  if (kept) return { id: kept, channel: "", old };
  const id = ids.find((x) => !taken.has(x)) ?? "";
  return { id, channel: "", old };
}

// Labels terminal `me` as the coordinator of its repository (only when it has no role label yet: a terminal the desk launched already carries its labels).
// -> the plan, or null when nothing was done. Never throws.
// `hc ls --json` prints no labels: the hubs are listed with a label filter and those of this repository are read with `hc get`; one that cannot be read is left out.
function claimCoordinator({ me, terminal, cwd, I, names, json = hcJson, run = hcRun, repoOf = gitTop, channels = null }) {
  try {
    if (!me || String(terminal?.labels?.[names.labelRole] ?? "").trim() || !names.hubRole) return null;
    const list = json(["ls", "--json", "--label", `${names.labelRole}=${names.hubRole}`]);
    const found = (Array.isArray(list?.terminals) ? list.terminals : Array.isArray(list) ? list : []).filter((t) => t?.address && t.address !== me);
    const memo = new Map(), top = (c) => { if (!memo.has(c)) memo.set(c, repoOf(c)); return memo.get(c); };
    const dir = String(cwd || terminal?.cwd || "");
    const home = dir ? top(dir) || dir : "";
    const labelsOf = (t) => { try { const l = json(["get", t.address, "--json"])?.labels; return l && typeof l === "object" ? l : null; } catch { return null; } };
    const mine = (t) => { const c = String(t.cwd ?? ""); return Boolean(c) && (top(c) || c) === home; };
    const terms = found.filter(mine).map((t) => ({ ...t, labels: t.labels ?? labelsOf(t) })).filter((t) => t.labels);
    const plan = coordinatorPlan({ me, cwd: dir, repo: dir ? top(dir) : "", terms, repoOf: top, names, valid: (id) => Boolean(I.cleanPoId(id)),
      channels: channels ?? I.readChannels(I.inboxDir()) });
    if (!plan.id) return null;
    run(["label", me, `${names.labelRole}=${names.hubRole}`, `${names.hubIdLabel}=${plan.id}`, ...(plan.channel ? [`channel=${plan.channel}`] : [])]);
    for (const a of plan.old) { try { run(["label", a, `${names.labelRole}=`, `${names.hubIdLabel}=`]); } catch {} }
    return plan;
  } catch { return null; }
}

// The hub line of a bare report, wrapped the way hc wraps a send, so the desk draws it as the worker's words (and as the card's copy), never as the person's.
const wrapReport = (text, rep) => `<hc from="${rep.terminal} ${rep.name}">\n${String(text ?? "").trim()}\n</hc>`;

module.exports = { recordStart, wrapReport, REPORT_KINDS, isCoordinatorPrompt, repoId, hcFrom, workerReport, recordReport, coordinatorPlan, claimCoordinator };
