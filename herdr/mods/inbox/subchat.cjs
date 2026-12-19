// A worker's subagents as a conversation in the worker's thread: the hook (po-hook.cjs, SubagentStart / SubagentStop of a worker terminal, or of its hub
// for a subagent named after the worker's issue: findWorker) appends to the worker's record <inbox dir>/<worker>.jsonl:
//   {kind:"sub", ref, from, to, type, text}       a bubble: the worker's ask to a subagent (start), the subagent's answer (stop)
//   {kind:"subfill", ref, text?, desc?, to?}      what the ask lacked at SubagentStart, read later: its prompt (the subagent transcript), its task name and
//                                                 the role it gives (the meta file Claude writes a moment later)
//   {kind:"subrx", ref, on, by, emoji, op}        a reaction: on "ask" = the first bubble of `ref`, "reply" = its second, "report" = the report line whose
//                                                 ts is `ref` ms. A subagent's ask: 👀 while it works, then ✅ / 👍 (a bare "done" answer) / ⚠️ (no answer);
//                                                 a reviewer's: 👍 (no finding) / 🔧 (findings) (#482)
// #482 the thread as a team conversation: the same `sub` lane also holds the worker's progress notes (type "note", inbox-write.cjs note) and the coordinator's
// messages to the worker (type "hc", written when the worker receives them), with the agents' reactions (heard, ackLines, celebrate).
// parseLines (inbox.cjs) knows none of these kinds: they never become reports, cards, waits or unread lines. parseSubs reads them back for the thread.
"use strict";
const fs = require("fs");
const path = require("path");

const TEXT_MAX = 1500;
const ASK_HEAD_MAX = 80;
const SUB_KEEP = 120;
const FILL_WAIT_MS = 10000, FILL_POLL_MS = 250;
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const CTRL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const EMOJIS = ["👀", "✅", "👍", "⚠️", "🔧", "🎉"];
const COORD = "코디네이터", REVIEWER = "리뷰어";
const ONS = ["ask", "reply", "report"];
const REPORTS = new Set(["done", "other", "decision", "verify", "stop"]);

const clean = (v, max = TEXT_MAX) => {
  const s = String(v ?? "").replace(/\r\n?/g, "\n").replace(CTRL, "").trim();
  return [...s].length > max ? `${[...s].slice(0, max - 1).join("")}…` : s;
};

// The subagent's name in the conversation: its role guessed from the task name or the agent type, else the agent type itself.
const ROLE_WORDS = [
  [/리뷰|검토|review/i, "리뷰어"],
  [/테스트|시험|검증|test|verify/i, "테스트"],
  [/조사|탐색|찾|explore|search|research|investigat/i, "조사"],
  [/설계|계획|plan|design/i, "설계"],
  [/문서|doc/i, "문서"],
  [/구현|수정|고치|추가|작성|implement|fix|build|write|add/i, "구현"],
];
const TYPE_ROLE = { explore: "조사", plan: "설계" };
// #482 a task name "<역할>: <일>" names its role outright ("리뷰: #482 PR #483" -> 리뷰어 / "#482 PR #483").
const PREFIX = /^\s*(리뷰|검토|조사|테스트|구현|설계|문서)\s*[:：]\s*/;
const PREFIX_ROLE = { 리뷰: "리뷰어", 검토: "리뷰어", 조사: "조사", 테스트: "테스트", 구현: "구현", 설계: "설계", 문서: "문서" };
const prefixRole = (desc) => PREFIX_ROLE[PREFIX.exec(String(desc ?? ""))?.[1]] ?? "";
const taskLabel = (desc) => { const d = String(desc ?? "").trim(); return d.replace(PREFIX, "").trim() || d; };
function roleName(type, desc) {
  const pre = prefixRole(desc);
  if (pre) return pre;
  const t = String(type ?? "").trim();
  for (const [re, name] of ROLE_WORDS) if (re.test(String(desc ?? "")) || re.test(t)) return name;
  return TYPE_ROLE[t.toLowerCase()] ?? (t || "서브에이전트");
}

// A finished subagent's answer that says no more than "done" / "no problem": a person would react 👍 instead of writing it.
const ACK = /^(?:완료(?:했습니다|됨|입니다)?|확인(?:했습니다|함)?|문제\s*없(?:음|습니다)|이상\s*없(?:음|습니다)|지적\s*없(?:음|습니다)|ok|okay|lgtm|done|no issues?(?: found)?|looks good(?: to me)?)[.!。\s]*$/i;
const isAck = (text) => ACK.test(clean(text, 60));

// #482 a reviewer's answer: its first line "지적 없음" / "지적 <N>건" (the rule the prompts ask for), else a bare ack or a no-finding phrase near the start.
const NO_FINDING = /(?:지적|문제|이슈)\s*(?:사항\s*)?(?:없음|없습니다|없어요|0\s*건)|\bno\s+(?:blocking\s+)?(?:findings?|issues?)\b|\blgtm\b/i;
function hasFindings(text) {
  const s = clean(text, 300);
  if (!s) return false;
  const first = s.split("\n")[0].replace(/[*_`#>\s]+/g, " ").trim();
  const n = /^지적\s*(\d+)\s*건/.exec(first);
  if (n) return Number(n[1]) > 0;
  if (/^지적\s*(?:사항\s*)?없/.test(first)) return false;
  if (/^\s*\d+[.)]\s/.test(first) || /\b[1-9]\d*\s+(?:non-blocking\s+|blocking\s+)?(?:findings?|issues?)\b/i.test(first)) return true;
  if (isAck(first) || NO_FINDING.test(first)) return false; // "LGTM" with a list of what was checked is still no finding
  if (/^\s*(?:\d+[.)]|[-*])\s+\S/m.test(s.split("\n").slice(1).join("\n"))) return true; // a list of points is findings
  return !isAck(s);
}

const tsOf = (now) => new Date(Number(now) || Date.now()).toISOString();

// The subagent transcript Claude writes: <session transcript minus .jsonl>/subagents/agent-<id>.jsonl (the id may already carry "agent-").
function subTranscript(payload) {
  if (payload?.agent_kind && payload.agent_kind !== "claude") return "";
  const own = String(payload?.agent_transcript_path ?? "");
  if (own.endsWith(".jsonl") && path.isAbsolute(own)) return own;
  const t = String(payload?.transcript_path ?? ""), id = String(payload?.agent_id ?? "");
  if (!t.endsWith(".jsonl") || !SAFE.test(id)) return "";
  return path.join(t.slice(0, -6), "subagents", `${id.startsWith("agent-") ? id : `agent-${id}`}.jsonl`);
}

// The first user message of a subagent transcript = the prompt the worker gave it, or "".
function promptIn(file) {
  let text = "";
  try { text = fs.readFileSync(file, "utf8").slice(0, 256 << 10); } catch { return ""; }
  for (const raw of text.split("\n")) {
    let o;
    try { o = JSON.parse(raw); } catch { continue; }
    if (o?.type !== "user") continue;
    const c = o.message?.content;
    const s = typeof c === "string" ? c : Array.isArray(c) ? c.filter((x) => x?.type === "text").map((x) => x.text).join("\n") : "";
    if (s.trim()) return s;
  }
  return "";
}

const askText = (desc, prompt) => clean([desc ? `**${clean(desc, ASK_HEAD_MAX)}**` : "", clean(prompt)].filter(Boolean).join("\n"));
// The meta file next to a subagent transcript (<...>/subagents/agent-<id>.jsonl -> agent-<id>.meta.json) holds the Agent tool's description.
const metaOf = (tr) => (String(tr ?? "").endsWith(".jsonl") ? `${String(tr).slice(0, -6)}.meta.json` : "");
const descIn = (tr) => { try { const m = metaOf(tr); return m ? clean(JSON.parse(fs.readFileSync(m, "utf8")).description, ASK_HEAD_MAX).replace(/\s+/g, " ") : ""; } catch { return ""; } };

// The lines one hook event adds for worker `w` ({name, terminal}). Pure. -> [line objects] (empty when there is nothing to add).
// `rec` is subagents.cjs's record of this subagent (its type and task name); `prompt` is the ask's text when already known.
// `asker` = who started the subagent: the worker itself, or the coordinator for a hub subagent (#474).
function linesFor(payload, w, rec, { now = Date.now(), prompt = "", asker = "" } = {}) {
  const ev = payload?.hook_event_name, ref = String(payload?.agent_id ?? "");
  if (!w?.name || !SAFE.test(ref) || !rec) return [];
  const base = { v: 1, ts: tsOf(now), leader: w.name, terminal: w.terminal ?? "", ref };
  const role = roleName(rec.type, rec.desc), from = asker || w.name;
  if (ev === "SubagentStart") {
    return [
      { ...base, kind: "sub", from, to: role, type: rec.type ?? "", ...(rec.desc ? { desc: clean(rec.desc, ASK_HEAD_MAX) } : {}), text: clean(prompt) },
      { ...base, kind: "subrx", on: "ask", by: role, emoji: "👀", op: "add" },
    ];
  }
  if (ev !== "SubagentStop") return [];
  const answer = clean(payload.last_assistant_message);
  // The start may have named the subagent by its type only (its task name came later): that 👀 is cleared too, and the ask gets the name and role now.
  const early = roleName(rec.type, ""), late = rec.desc && early !== role ? [{ ...base, kind: "subrx", on: "ask", by: early, emoji: "👀", op: "clear" }] : [];
  const named = rec.desc ? [{ ...base, kind: "subfill", desc: clean(rec.desc, ASK_HEAD_MAX), to: role }] : [];
  const clear = { ...base, kind: "subrx", on: "ask", by: role, emoji: "👀", op: "clear" };
  if (!answer) return [...named, ...late, clear, { ...base, kind: "subrx", on: "ask", by: role, emoji: "⚠️", op: "add" }];
  if (isAck(answer)) return [...named, ...late, clear, { ...base, kind: "subrx", on: "ask", by: role, emoji: "👍", op: "add" }];
  const fix = role === REVIEWER && hasFindings(answer);
  const done = role === REVIEWER ? (fix ? "🔧" : "👍") : "✅";
  const out = [...named, ...late, clear, { ...base, kind: "subrx", on: "ask", by: role, emoji: done, op: "add" }, { ...base, kind: "sub", from: role, to: from, type: rec.type ?? "", text: answer }];
  if (fix && from === w.name) out.push({ ...base, kind: "subrx", on: "reply", by: w.name, emoji: "👀", op: "add" }); // the worker reads its own reviewer's findings now
  return out;
}

function append(file, lines) {
  if (!lines.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(file, "a", 0o600);
  try { fs.writeSync(fd, lines.map((l) => JSON.stringify(l)).join("\n") + "\n"); } finally { fs.closeSync(fd); }
}

// The hook side. `w` = the worker this terminal is ({name, terminal}); `rec` = the subagent record subagents.cjs just wrote. Never throws.
// At SubagentStart the ask's prompt is usually not in the subagent transcript yet: a detached filler (`spawnFill`) appends it as a subfill line.
// `hub` = a coordinator's subagent (#474): its ask is the coordinator's, and a reviewer's verdict also goes on the worker's latest report (#482).
function record(dir, payload, w, rec, { now = Date.now(), spawnFill = startFill, hub = false } = {}) {
  try {
    if (!w?.name || !SAFE.test(w.name)) return [];
    const file = path.join(dir, `${w.name}.jsonl`);
    const tr = payload?.hook_event_name === "SubagentStart" ? subTranscript(payload) : "";
    const prompt = tr ? promptIn(tr) : "";
    const lines = linesFor(payload, w, rec, { now, prompt, asker: hub ? COORD : "" });
    const verdict = hub ? lines.find((l) => l.kind === "subrx" && l.op === "add" && l.by === REVIEWER && (l.emoji === "👍" || l.emoji === "🔧")) : null;
    const rep = verdict && payload?.hook_event_name === "SubagentStop" ? latestReport(readPart(file, true, WIDE_TAIL)) : null;
    if (rep) lines.push(rxLine(w, String(rep.ms), "report", REVIEWER, verdict.emoji, now));
    append(file, lines);
    if (tr && (!prompt || !rec.desc) && lines.length && spawnFill) spawnFill(file, tr, { leader: w.name, ref: String(payload.agent_id), desc: rec.desc ?? "", type: rec.type ?? "", prompt: Boolean(prompt) });
    return lines;
  } catch { return []; }
}

// #492 a coordinator's own subagent that no worker's issue names: a thread of its own, <inbox dir>/sub-<agent id>.jsonl ({kind:"subt"} head lines, then the
// same `sub` lines as a worker's; docs/inbox-contract.md). No report line: never a card, unread or a push.
const SUBT_NAME = /^sub-[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;
const subThreadName = (id) => { const n = `sub-${String(id ?? "")}`; return SUBT_NAME.test(n) ? n : ""; };
const isSubThread = (name) => SUBT_NAME.test(String(name ?? ""));
const SUBT_STALE_MS = 60 * 60000; // like subagents.cjs RUNNING_TTL_MS: a start nobody stopped for an hour (a crash, a lost SubagentStop) is no longer running

function threadRecord(dir, payload, hub, rec, { now = Date.now(), terminal = "", spawnFill = startFill } = {}) {
  try {
    const ev = payload?.hook_event_name, name = subThreadName(payload?.agent_id);
    if (!name || !hub || !rec || (ev !== "SubagentStart" && ev !== "SubagentStop")) return [];
    const file = path.join(dir, `${name}.jsonl`);
    if (ev === "SubagentStop" && !fs.existsSync(file)) return [];
    const head = { v: 1, ts: tsOf(now), leader: name, terminal: String(terminal ?? ""), po: String(hub), kind: "subt", ref: String(payload.agent_id), state: ev === "SubagentStop" ? "done" : "running", type: clean(rec.type, 60), ...(rec.desc ? { desc: clean(rec.desc, ASK_HEAD_MAX) } : {}) };
    append(file, [head]);
    return [head, ...record(dir, payload, { name, terminal: String(terminal ?? "") }, rec, { now, spawnFill, hub: true })];
  } catch { return []; }
}

// A start whose task name came too late to name a worker (#474) went to its own thread: at the stop that thread is closed as moved (it is read as no thread)
// and the ask and answer go to the worker. -> the lines written to the worker.
function moveThread(dir, payload, hub, rec, w, { now = Date.now() } = {}) {
  try {
    const name = subThreadName(payload?.agent_id);
    if (!name || !w?.name || !SAFE.test(w.name)) return [];
    append(path.join(dir, `${name}.jsonl`), [{ v: 1, ts: tsOf(now), leader: name, po: String(hub), kind: "subt", ref: String(payload.agent_id), state: "done", moved: w.name }]);
    const start = record(dir, { ...payload, hook_event_name: "SubagentStart" }, w, rec, { now: rec.started || now, hub: true, spawnFill: null });
    return [...start, ...record(dir, payload, w, rec, { now, hub: true })];
  } catch { return []; }
}

// The reader side: one sub thread file as a leader summary (inbox.cjs collect) with `subt` = {ref, hub, state, started, ended, title, role, type}, or null.
// A running one older than SUBT_STALE_MS at `now` reads as "stale".
function threadOf(text, name, now = Date.now()) {
  if (!isSubThread(name)) return null;
  let head = null, started = 0, ended = 0;
  for (const raw of String(text ?? "").split("\n")) {
    if (!raw.includes('"subt"')) continue;
    let o;
    try { o = JSON.parse(raw); } catch { continue; }
    const ms = Date.parse(o?.ts);
    if (o?.kind !== "subt" || !Number.isFinite(ms)) continue;
    if (!head) { head = { ref: String(o.ref ?? ""), hub: String(o.po ?? ""), terminal: String(o.terminal ?? ""), type: clean(o.type, 60), desc: clean(o.desc, ASK_HEAD_MAX) }; started = ms; }
    if (o.state === "done") ended = ended || ms;
    if (o.moved) return null;
    if (!head.desc && o.desc) head.desc = clean(o.desc, ASK_HEAD_MAX);
  }
  if (!head || !head.hub) return null;
  const subs = parseSubs(text, name);
  const ask = subs.find((s) => s.ref === head.ref && s.from === COORD && s.type !== "hc" && s.type !== "note");
  const role = ask?.to || prefixRole(head.desc) || roleName(head.type, head.desc);
  const title = ask?.title || (head.desc ? taskLabel(head.desc) : "") || role;
  const state = ended ? "done" : now - started > SUBT_STALE_MS ? "stale" : "running";
  const last = Math.max(started, ended, ...subs.map((s) => s.ms));
  return { leader: name, terminal: "", po: head.hub, channel: "", items: [], subs, last: { ms: last }, subt: { ref: head.ref, hub: head.hub, coord: head.terminal, state, started, ended, title, role, type: head.type } };
}

// #474: a subagent the coordinator starts for a worker's issue ("리뷰: #<issue> PR #<n> …"). The issue is the first "#<digits>" outside a PR number list
// ("PR #480, #481"); with no issue, the first PR number is matched against the links of the hub's worker records (offline: no gh call).
const PR_LIST = /\bPRs?\s*#(\d{1,7})(?!\d)(?:\s*(?:,|\/|&|and|및|\s)\s*#\d{1,7}(?!\d))*/gi;
function issueRef(desc) {
  const s = String(desc ?? "");
  let pr = "";
  const rest = s.replace(PR_LIST, (all, first) => { pr ||= first; return " ".repeat(all.length); });
  return { issue: /#(\d{1,7})(?!\d)/.exec(rest)?.[1] ?? "", pr };
}

const HEAD_CHUNK = 4096, HEAD_MAX = 256 << 10, TAIL_BYTES = 64 << 10;
const WIDE_TAIL = 1 << 20; // #482: the reaction rules look this far back (a long review round is well past 64 KiB); they run on reports, merges and the worker's prompts only
function readPart(file, fromEnd, max) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return ""; }
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, max), buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, fromEnd ? size - len : 0);
    return buf.toString("utf8");
  } catch { return ""; } finally { fs.closeSync(fd); }
}
// The start of a file up to at least the end of its first line (a long start line is read whole, up to HEAD_MAX).
function readHead(file) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return ""; }
  try {
    const bufs = [];
    let got = 0;
    for (;;) {
      const b = Buffer.alloc(HEAD_CHUNK), n = fs.readSync(fd, b, 0, HEAD_CHUNK, got);
      if (n <= 0) break;
      bufs.push(b.subarray(0, n));
      got += n;
      if (b.subarray(0, n).includes(10) || got >= HEAD_MAX) break;
    }
    return Buffer.concat(bufs).toString("utf8");
  } catch { return ""; } finally { fs.closeSync(fd); }
}

// The hub (`po`) a worker's record was started under, from its first lines, or "".
function recordHub(dir, name) {
  if (!SAFE.test(String(name ?? ""))) return "";
  for (const raw of readHead(path.join(dir, `${name}.jsonl`)).split("\n")) {
    try { const o = JSON.parse(raw); if (typeof o?.po === "string" && o.po) return o.po; } catch {}
  }
  return "";
}

// The worker records of hub `hub` in `dir`: [{name, terminal, title, file, ms}] (a record's hub is the `po` of its first lines; its title is its start line's
// session label).
function hubWorkers(dir, hub, isAgent) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    const name = n.endsWith(".jsonl") ? n.slice(0, -6) : "";
    if (!name || !SAFE.test(name) || !isAgent(name)) continue;
    const file = path.join(dir, n);
    let po = "", terminal = "", title = "";
    for (const raw of readHead(file).split("\n")) {
      let o;
      try { o = JSON.parse(raw); } catch { continue; }
      if (!po && typeof o?.po === "string") { po = o.po; terminal = String(o.terminal ?? ""); }
      if (!title && o?.kind === "start" && typeof o.title === "string") title = o.title;
      if (po && title) break;
    }
    if (po !== hub) continue;
    let ms = 0;
    try { ms = fs.statSync(file).mtimeMs; } catch {}
    out.push({ name, terminal, title, file, ms });
  }
  return out;
}

// The worker whose thread gets a hub subagent's bubbles -> {name, terminal} or null. A worker matches by name (<prefix>-<issue>-…, a -r<N> replacement too)
// or by session label ("#<issue>"); an issue number wins over a PR number. At SubagentStop (`ref` = the agent id) the record that already holds the start wins; else a live one (`live()` -> Set of
// live terminal names, asked only when several match), else the most recently written.
function findWorker(dir, hub, desc, { ref = "", isAgent = () => true, live = () => null } = {}) {
  try {
    if (!hub) return null;
    const { issue, pr } = issueRef(desc);
    if (!issue && !pr) return null;
    const named = issue ? new RegExp(`^[A-Za-z0-9_]+-${issue}(?:-|$)`) : null, tagged = issue ? new RegExp(`#${issue}(?!\\d)`) : null;
    const linked = new RegExp(`/pull/${pr}(?!\\d)`);
    let found = hubWorkers(dir, hub, isAgent).filter((w) => (issue ? named.test(w.name) || tagged.test(w.title) : linked.test(readPart(w.file, true, TAIL_BYTES))));
    if (!found.length) return null;
    found.sort((a, b) => b.ms - a.ms);
    if (ref && SAFE.test(ref)) {
      const has = found.filter((w) => readPart(w.file, true, TAIL_BYTES).includes(`"ref":"${ref}"`));
      if (has.length) found = has;
    }
    if (found.length > 1) {
      let on = null;
      try { on = live(); } catch {}
      const alive = on instanceof Set ? found.filter((w) => on.has(w.name)) : [];
      if (alive.length) found = alive;
    }
    return { name: found[0].name, terminal: found[0].terminal };
  } catch { return null; }
}

// Writes what the ask still lacks (its prompt unless `o.prompt`, its task name and role unless `o.desc`) once both are found, or what was found when `last`.
// -> true when it is done (written, or nothing is left to wait for).
function fillOnce(file, tr, o, now = Date.now(), last = false) {
  const p = o.prompt ? "" : promptIn(tr), d = o.desc ? "" : descIn(tr);
  if (!last && ((!o.prompt && !p) || (!o.desc && !d))) return false;
  if (!p && !d) return true;
  const lines = [{ v: 1, ts: tsOf(now), kind: "subfill", leader: o.leader, ref: o.ref, ...(p ? { text: clean(p) } : {}), ...(d ? { desc: d, to: roleName(o.type, d) } : {}) }];
  // The 👀 the start put under the bare type moves to the named role, unless the subagent already finished (its stop cleared it).
  const early = roleName(o.type, ""), role = d ? roleName(o.type, d) : early;
  if (role !== early && !rxEvents(readPart(file, true, TAIL_BYTES)).some((r) => r.ref === o.ref && r.on === "ask" && r.emoji !== "👀")) {
    const rx = (by, op) => ({ v: 1, ts: tsOf(now), leader: o.leader, ref: o.ref, kind: "subrx", on: "ask", by, emoji: "👀", op });
    lines.push(rx(early, "clear"), rx(role, "add"));
  }
  append(file, lines);
  return true;
}
function fillWorker(file, tr, o) {
  const t0 = Date.now();
  const tick = () => {
    let done = false;
    try { done = fillOnce(file, tr, o, Date.now(), Date.now() - t0 >= FILL_WAIT_MS); } catch { done = true; }
    if (!done && Date.now() - t0 < FILL_WAIT_MS) setTimeout(tick, FILL_POLL_MS); else process.exit(0);
  };
  tick();
}
function startFill(file, tr, o) {
  try {
    const c = require("child_process").spawn(process.execPath, [__filename, "--fill", file, tr, JSON.stringify(o)], { detached: true, stdio: "ignore", windowsHide: true });
    c.on("error", () => {});
    c.unref();
  } catch {}
}

// The reader side: the conversation lines of one worker file, oldest first, the newest SUB_KEEP:
// [{key, ts, ms, ref, from, to, type, text, rx: [{emoji, by}]}]. Each ask carries its reactions (add / clear applied in order) and its late text.
// #482 a subagent ask shows its task name (`title`, the role prefix left out; else the prompt's first line) and keeps the whole prompt in `text`.
// An older ask line carries the name as a "**name**" first line of its text.
function askView(text, desc) {
  let d = String(desc ?? "").trim(), prompt = String(text ?? "");
  if (!d) { const m = /^\*\*([^*\n]+)\*\*(?:\n|$)/.exec(prompt); if (m) { d = m[1].trim(); prompt = prompt.slice(m[0].length); } }
  const first = prompt.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return { title: d ? taskLabel(d) : clean(first, ASK_HEAD_MAX), text: prompt.trim(), role: prefixRole(d) };
}
function parseSubs(text, leader = "") {
  const subs = [], fills = new Map(), rxs = [];
  for (const raw of String(text ?? "").split("\n")) {
    if (!raw.includes('"sub')) continue;
    let o;
    try { o = JSON.parse(raw); } catch { continue; }
    if (!o || typeof o !== "object" || !SAFE.test(String(o.ref ?? ""))) continue;
    const ms = Date.parse(o.ts);
    if (!Number.isFinite(ms)) continue;
    if (o.kind === "sub" && typeof o.text === "string") {
      const from = clean(o.from, 40), to = clean(o.to, 40);
      if (!from) continue;
      const first = from === (o.leader || leader) || from === COORD; // the opener is the worker's or the coordinator's line, the reply the subagent's
      subs.push({ key: `sub|${o.leader || leader}|${o.ref}|${from}`, ts: o.ts, ms, ref: o.ref, from, to, type: clean(o.type, 60), text: clean(o.text), desc: clean(o.desc, ASK_HEAD_MAX), ask: from === (o.leader || leader), first, rx: [] });
    } else if (o.kind === "subfill") {
      const f = fills.get(o.ref) ?? {};
      if (typeof o.text === "string" && o.text) f.text = clean(o.text);
      if (typeof o.desc === "string" && o.desc) { f.desc = clean(o.desc, ASK_HEAD_MAX); f.to = clean(o.to, 40); }
      fills.set(o.ref, f);
    }
    else if (o.kind === "subrx") { const r = rxOf(o); if (r) rxs.push(r); }
  }
  for (const s of subs) {
    const f = s.first ? fills.get(s.ref) ?? {} : {};
    if (f.text && [...f.text].length > [...s.text].length) s.text = f.text;
    if (s.first && s.type !== "note" && s.type !== "hc") {
      const v = askView(s.text, f.desc || s.desc);
      s.title = v.title; s.text = v.text;
      s.to = f.to || v.role || s.to;
    }
    delete s.desc;
    s.rx = applyRx(rxs.filter((r) => r.ref === s.ref && r.on === (s.first ? "ask" : "reply")));
    delete s.first;
  }
  return subs.slice(-SUB_KEEP);
}

const rxOf = (o) => (EMOJIS.includes(o?.emoji) && (o.op === "add" || o.op === "clear") && SAFE.test(String(o.ref ?? ""))
  ? { ref: o.ref, on: ONS.includes(o.on) ? o.on : "ask", by: clean(o.by, 80), emoji: o.emoji, op: o.op } : null);
// add / clear applied in order -> [{emoji, by}]
function applyRx(list) {
  const on = [];
  for (const r of list) {
    const at = on.findIndex((x) => x.emoji === r.emoji && x.by === r.by);
    if (r.op === "add" && at < 0) on.push({ emoji: r.emoji, by: r.by });
    if (r.op === "clear" && at >= 0) on.splice(at, 1);
  }
  return on;
}
const rxEvents = (text) => {
  const out = [];
  for (const raw of String(text ?? "").split("\n")) {
    if (!raw.includes('"subrx"')) continue;
    let o;
    try { o = JSON.parse(raw); } catch { continue; }
    if (o?.kind === "subrx") { const r = rxOf(o); if (r) out.push(r); }
  }
  return out;
};

// #482 the agents' reactions on report lines: {<report ms>: [{emoji, by}]} (a report with none is absent).
function reportRx(text) {
  const by = new Map();
  for (const r of rxEvents(text)) if (r.on === "report") { if (!by.has(r.ref)) by.set(r.ref, []); by.get(r.ref).push(r); }
  const out = {};
  for (const [ref, list] of by) { const on = applyRx(list); if (on.length) out[ref] = on; }
  return out;
}

// The newest report line of a worker file -> {ms, link, kind} or null.
function latestReport(text) {
  let found = null;
  for (const raw of String(text ?? "").split("\n")) {
    if (!raw.includes('"kind"')) continue;
    let o;
    try { o = JSON.parse(raw); } catch { continue; }
    const ms = Date.parse(o?.ts);
    if (o && REPORTS.has(o.kind) && Number.isFinite(ms)) found = { ms, link: String(o.link ?? ""), kind: o.kind };
  }
  return found;
}

const rxLine = (w, ref, on, by, emoji, now, op = "add") => ({ v: 1, ts: tsOf(now), leader: w.name, terminal: w.terminal ?? "", ref, kind: "subrx", on, by, emoji, op });

// The bubbles `who` has an open 👀 on -> [{ref, on}].
function openEyes(text, who) {
  const cells = new Map();
  for (const r of rxEvents(text)) {
    if (r.by !== who || r.emoji !== "👀") continue;
    cells.set(`${r.on}|${r.ref}`, r.op === "add");
  }
  return [...cells].filter(([, open]) => open).map(([k]) => { const [on, ref] = k.split("|"); return { ref, on }; });
}

const NOTE_MAX = 500;
// A worker's progress note (inbox-write.cjs note) -> its line, or null when the text is empty.
function noteLine(w, text, now = Date.now()) {
  const t = clean(text, NOTE_MAX);
  if (!t || !w?.name || !SAFE.test(w.name)) return null;
  return { v: 1, ts: tsOf(now), leader: w.name, terminal: w.terminal ?? "", ...(w.po ? { po: w.po } : {}), ref: `n${Number(now) || Date.now()}${Math.random().toString(36).slice(2, 6)}`, kind: "sub", from: w.name, to: "", type: "note", text: t };
}

// The worker `w` received the coordinator's message `text` (its UserPromptSubmit): a coordinator bubble with the worker's 👀 on it, and 👀 on the reviewer
// answers with findings the worker has not reacted to yet (a hub reviewer's findings reach the worker through this message). -> the lines appended.
function heard(dir, w, text, { now = Date.now() } = {}) {
  try {
    if (!w?.name || !SAFE.test(w.name)) return [];
    const body = clean(text);
    if (!body) return [];
    const file = path.join(dir, `${w.name}.jsonl`);
    const ref = `c${Number(now) || Date.now()}`;
    const lines = [{ v: 1, ts: tsOf(now), leader: w.name, terminal: w.terminal ?? "", ref, kind: "sub", from: COORD, to: w.name, type: "hc", text: body }, rxLine(w, ref, "ask", w.name, "👀", now)];
    const tail = readPart(file, true, WIDE_TAIL), rxs = rxEvents(tail);
    const seen = new Set(rxs.filter((r) => r.by === w.name && r.on === "reply").map((r) => r.ref));
    const fixes = new Set(applyRxByRef(rxs.filter((r) => r.on === "ask" && r.by === REVIEWER)).filter(([, on]) => on.some((x) => x.emoji === "🔧")).map(([ref]) => ref));
    for (const s of parseSubs(tail, w.name)) if (!s.ask && s.from === REVIEWER && fixes.has(s.ref) && !seen.has(s.ref)) lines.push(rxLine(w, s.ref, "reply", w.name, "👀", now));
    append(file, lines);
    return lines;
  } catch { return []; }
}
const applyRxByRef = (list) => { const m = new Map(); for (const r of list) { if (!m.has(r.ref)) m.set(r.ref, []); m.get(r.ref).push(r); } return [...m].map(([ref, l]) => [ref, applyRx(l)]); };

// A worker's 완료 / 리뷰 반영 report was recorded: every bubble it has an open 👀 on turns ✅ (it read and answered them). -> the lines appended.
function ackLines(dir, name, { now = Date.now(), terminal = "" } = {}) {
  try {
    if (!SAFE.test(String(name ?? ""))) return [];
    const file = path.join(dir, `${name}.jsonl`);
    const w = { name, terminal };
    const lines = openEyes(readPart(file, true, WIDE_TAIL), name).flatMap(({ ref, on }) => [rxLine(w, ref, on, name, "👀", now, "clear"), rxLine(w, ref, on, name, "✅", now)]);
    append(file, lines);
    return lines;
  } catch { return []; }
}

// #482 a merged PR: 🎉 by the coordinator on the newest report of each worker whose report links that PR (`repo` "owner/name" narrows it, `hub` limits the
// workers to one coordinator's). Once per report. -> [{name, ms}] the reports that got it.
function celebrate(dir, { pr, repo = "", hub = "", by = COORD, now = Date.now(), isAgent = () => true } = {}) {
  const n = String(pr ?? "").replace(/^#/, "");
  if (!/^\d{1,7}$/.test(n)) return [];
  const link = new RegExp(`${repo ? `github\\.com/${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` : ""}/pull/${n}(?!\\d)`, "i");
  let names = [];
  try { names = fs.readdirSync(dir).filter((x) => x.endsWith(".jsonl")); } catch { return []; }
  const out = [], mine = hub ? new Set(hubWorkers(dir, hub, () => true).map((w) => w.name)) : null;
  for (const x of names) {
    const name = x.slice(0, -6);
    if (!SAFE.test(name) || !isAgent(name) || (mine && !mine.has(name))) continue;
    const file = path.join(dir, x);
    const tail = readPart(file, true, WIDE_TAIL);
    if (!tail.includes(`/pull/${n}`)) continue;
    let rep = null;
    for (const raw of tail.split("\n")) {
      let o;
      try { o = JSON.parse(raw); } catch { continue; }
      const ms = Date.parse(o?.ts);
      if (o && REPORTS.has(o.kind) && Number.isFinite(ms) && link.test(String(o.link ?? ""))) rep = { ms, terminal: String(o.terminal ?? "") };
    }
    if (!rep) continue;
    if ((reportRx(tail)[String(rep.ms)] ?? []).some((r) => r.emoji === "🎉")) continue;
    try { append(file, [rxLine({ name, terminal: rep.terminal }, String(rep.ms), "report", by, "🎉", now)]); out.push({ name, ms: rep.ms }); } catch {}
  }
  return out;
}

// #482 the PRs this turn of a Claude transcript merged: `gh pr merge <n|url>` Bash calls after the turn's prompt whose result is not an error.
// -> [{pr, repo}] (repo "" when the command names none).
const MERGE_VALUE_FLAGS = new Set(["-R", "--repo", "-t", "--subject", "-b", "--body", "-F", "--body-file", "-A", "--author-email", "--match-head-commit"]);
function mergeTargets(cmd) {
  const out = [];
  for (const m of String(cmd ?? "").matchAll(/\bgh\s+pr\s+merge\b([^;&|\n]*)/g)) {
    const words = m[1].trim().split(/\s+/).filter(Boolean).map((x) => x.replace(/^["']|["']$/g, ""));
    let repo = "", target = "";
    if (words.includes("--auto")) continue; // only queued: GitHub merges it later
    for (let i = 0; i < words.length; i++) {
      const wd = words[i];
      if (wd.startsWith("-")) {
        const [flag, val] = wd.split("=");
        if (MERGE_VALUE_FLAGS.has(flag)) { const v = val ?? words[++i] ?? ""; if (flag === "-R" || flag === "--repo") repo = v; }
        continue;
      }
      if (!target) target = wd;
    }
    const url = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,7})(?!\d)/.exec(target);
    if (url) out.push({ pr: url[2], repo: url[1] });
    else if (/^#?\d{1,7}$/.test(target)) out.push({ pr: target.replace(/^#/, ""), repo: repo.replace(/^(?:https?:\/\/)?github\.com\//, "") });
  }
  return out;
}
// A command's exit status is its last part's (`gh pr merge 12 2>&1 | tail; gh pr view 12 ...`), so the output must say the PR is merged: gh's
// "Merged pull request" / "was already merged", or a `gh pr view` state MERGED, and no state that says it is still open or closed.
// A `--jq '.state+" "+.mergeCommit.oid[0:7]'` line reads "MERGED d1b3db8" (gh pr merge itself prints nothing off a TTY).
const MERGE_SAID = /\bmerged pull request\b|\bwas already merged\b|"state"\s*:\s*"MERGED"|^\s*(?:state:\s*)?MERGED(?:\s+[0-9a-f]{7,40})?\s*$/im;
const MERGE_NOT = /"state"\s*:\s*"(?:OPEN|CLOSED)"|^\s*(?:state:\s*)?(?:OPEN|CLOSED)(?:\s+[0-9a-f]{7,40})?\s*$/im;
const mergeSaid = (out) => MERGE_SAID.test(out) && !MERGE_NOT.test(out);
const resultText = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (typeof x?.text === "string" ? x.text : "")).join("\n") : "");
function mergedPrs(text) {
  const lines = String(text ?? "").split("\n");
  let start = 0;
  const objs = lines.map((raw) => { try { return JSON.parse(raw); } catch { return null; } });
  objs.forEach((o, i) => {
    if (o?.type !== "user" || o.isMeta) return;
    const c = o.message?.content;
    if (typeof c === "string" ? c.trim() : Array.isArray(c) && c.some((x) => x?.type === "text") && !c.some((x) => x?.type === "tool_result")) start = i;
  });
  const calls = new Map(), ok = new Set();
  for (const o of objs.slice(start)) {
    const c = o?.message?.content;
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (o.type === "assistant" && b?.type === "tool_use" && b.name === "Bash" && typeof b.input?.command === "string" && /\bgh\s+pr\s+merge\b/.test(b.input.command)) calls.set(b.id, b.input.command);
      if (o.type === "user" && b?.type === "tool_result" && b.is_error !== true && calls.has(b.tool_use_id) && mergeSaid(resultText(b.content))) ok.add(b.tool_use_id);
    }
  }
  const out = [];
  for (const id of ok) for (const t of mergeTargets(calls.get(id))) if (!out.some((x) => x.pr === t.pr && x.repo === t.repo)) out.push(t);
  return out;
}
const TRANSCRIPT_TAIL = 2 << 20;
const mergedIn = (file) => { const t = readPart(file, true, TRANSCRIPT_TAIL); return /\bpr\s+merge\b/.test(t) ? mergedPrs(t.slice(t.indexOf("\n") + 1)) : []; };

module.exports = { TEXT_MAX, SUB_KEEP, EMOJIS, COORD, REVIEWER, NOTE_MAX, roleName, prefixRole, taskLabel, askView, isAck, hasFindings, subTranscript, promptIn, linesFor, record, fillOnce, parseSubs, reportRx, latestReport,
  openEyes, noteLine, heard, recordHub, ackLines, celebrate, mergeTargets, mergeSaid, mergedPrs, mergedIn, issueRef, findWorker, append, SUBT_STALE_MS, subThreadName, isSubThread, threadRecord, moveThread, threadOf };

if (require.main === module && process.argv[2] === "--fill") {
  try { fillWorker(process.argv[3], process.argv[4], JSON.parse(process.argv[5])); } catch { process.exit(0); }
}
