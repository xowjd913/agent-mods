// A worker's subagents as a conversation in the worker's thread: the hook (po-hook.cjs, SubagentStart / SubagentStop of a worker terminal, or of its hub
// for a subagent named after the worker's issue: findWorker) appends to the worker's record <inbox dir>/<worker>.jsonl:
//   {kind:"sub", ref, from, to, type, text}       a bubble: the worker's ask to a subagent (start), the subagent's answer (stop)
//   {kind:"subfill", ref, text}                   the ask's text, read later from the subagent transcript (it is not there yet at SubagentStart)
//   {kind:"subrx", ref, on:"ask", by, emoji, op}  a reaction on the ask: 👀 while the subagent works, then ✅ / 👍 (a bare "done" answer) / ⚠️ (no answer)
// parseLines (inbox.cjs) knows none of these kinds: they never become reports, cards, waits or unread lines. parseSubs reads them back for the thread.
"use strict";
const fs = require("fs");
const path = require("path");

const TEXT_MAX = 1500;
const ASK_HEAD_MAX = 80;
const SUB_KEEP = 60;
const FILL_WAIT_MS = 10000, FILL_POLL_MS = 250;
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const CTRL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const EMOJIS = ["👀", "✅", "👍", "⚠️"];

const clean = (v, max = TEXT_MAX) => {
  const s = String(v ?? "").replace(/\r\n?/g, "\n").replace(CTRL, "").trim();
  return [...s].length > max ? `${[...s].slice(0, max - 1).join("")}…` : s;
};

// The subagent's name in the conversation: its role guessed from the task name or the agent type, else the agent type itself.
const ROLE_WORDS = [
  [/리뷰|검토|review/i, "리뷰어"],
  [/테스트|시험|검증|test|verify/i, "테스터"],
  [/조사|탐색|찾|explore|search|research|investigat/i, "조사"],
  [/설계|계획|plan|design/i, "설계"],
  [/문서|doc/i, "문서"],
  [/구현|수정|고치|추가|작성|implement|fix|build|write|add/i, "구현"],
];
const TYPE_ROLE = { explore: "조사", plan: "설계" };
function roleName(type, desc) {
  const t = String(type ?? "").trim();
  for (const [re, name] of ROLE_WORDS) if (re.test(String(desc ?? "")) || re.test(t)) return name;
  return TYPE_ROLE[t.toLowerCase()] ?? (t || "서브에이전트");
}

// A finished subagent's answer that says no more than "done" / "no problem": a person would react 👍 instead of writing it.
const ACK = /^(?:완료(?:했습니다|됨|입니다)?|확인(?:했습니다|함)?|문제\s*없(?:음|습니다)|이상\s*없(?:음|습니다)|지적\s*없(?:음|습니다)|ok|okay|lgtm|done|no issues?(?: found)?|looks good(?: to me)?)[.!。\s]*$/i;
const isAck = (text) => ACK.test(clean(text, 60));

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

// The lines one hook event adds for worker `w` ({name, terminal}). Pure. -> [line objects] (empty when there is nothing to add).
// `rec` is subagents.cjs's record of this subagent (its type and task name); `prompt` is the ask's text when already known.
function linesFor(payload, w, rec, { now = Date.now(), prompt = "" } = {}) {
  const ev = payload?.hook_event_name, ref = String(payload?.agent_id ?? "");
  if (!w?.name || !SAFE.test(ref) || !rec) return [];
  const base = { v: 1, ts: tsOf(now), leader: w.name, terminal: w.terminal ?? "", ref };
  const role = roleName(rec.type, rec.desc);
  if (ev === "SubagentStart") {
    return [
      { ...base, kind: "sub", from: w.name, to: role, type: rec.type ?? "", text: askText(rec.desc, prompt) },
      { ...base, kind: "subrx", on: "ask", by: role, emoji: "👀", op: "add" },
    ];
  }
  if (ev !== "SubagentStop") return [];
  const answer = clean(payload.last_assistant_message);
  const clear = { ...base, kind: "subrx", on: "ask", by: role, emoji: "👀", op: "clear" };
  if (!answer) return [clear, { ...base, kind: "subrx", on: "ask", by: role, emoji: "⚠️", op: "add" }];
  if (isAck(answer)) return [clear, { ...base, kind: "subrx", on: "ask", by: role, emoji: "👍", op: "add" }];
  return [clear, { ...base, kind: "subrx", on: "ask", by: role, emoji: "✅", op: "add" }, { ...base, kind: "sub", from: role, to: w.name, type: rec.type ?? "", text: answer }];
}

function append(file, lines) {
  if (!lines.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(file, "a", 0o600);
  try { fs.writeSync(fd, lines.map((l) => JSON.stringify(l)).join("\n") + "\n"); } finally { fs.closeSync(fd); }
}

// The hook side. `w` = the worker this terminal is ({name, terminal}); `rec` = the subagent record subagents.cjs just wrote. Never throws.
// At SubagentStart the ask's prompt is usually not in the subagent transcript yet: a detached filler (`spawnFill`) appends it as a subfill line.
function record(dir, payload, w, rec, { now = Date.now(), spawnFill = startFill } = {}) {
  try {
    if (!w?.name || !SAFE.test(w.name)) return [];
    const file = path.join(dir, `${w.name}.jsonl`);
    const tr = payload?.hook_event_name === "SubagentStart" ? subTranscript(payload) : "";
    const prompt = tr ? promptIn(tr) : "";
    const lines = linesFor(payload, w, rec, { now, prompt });
    append(file, lines);
    if (tr && !prompt && lines.length && spawnFill) spawnFill(file, tr, { leader: w.name, ref: String(payload.agent_id), desc: rec.desc ?? "" });
    return lines;
  } catch { return []; }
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

function fillOnce(file, tr, o, now = Date.now()) {
  const p = promptIn(tr);
  if (!p) return false;
  append(file, [{ v: 1, ts: tsOf(now), kind: "subfill", leader: o.leader, ref: o.ref, text: askText(o.desc, p) }]);
  return true;
}
function fillWorker(file, tr, o) {
  const t0 = Date.now();
  const tick = () => {
    let done = false;
    try { done = fillOnce(file, tr, o); } catch { done = true; }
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
      subs.push({ key: `sub|${o.leader || leader}|${o.ref}|${from}`, ts: o.ts, ms, ref: o.ref, from, to, type: clean(o.type, 60), text: clean(o.text), ask: from === (o.leader || leader), rx: [] });
    } else if (o.kind === "subfill" && typeof o.text === "string") fills.set(o.ref, clean(o.text));
    else if (o.kind === "subrx" && EMOJIS.includes(o.emoji) && (o.op === "add" || o.op === "clear")) rxs.push({ ref: o.ref, by: clean(o.by, 40), emoji: o.emoji, op: o.op });
  }
  for (const s of subs) {
    if (!s.ask) continue;
    if (fills.has(s.ref) && [...fills.get(s.ref)].length > [...s.text].length) s.text = fills.get(s.ref);
    const on = [];
    for (const r of rxs) {
      if (r.ref !== s.ref) continue;
      const at = on.findIndex((x) => x.emoji === r.emoji && x.by === r.by);
      if (r.op === "add" && at < 0) on.push({ emoji: r.emoji, by: r.by });
      if (r.op === "clear" && at >= 0) on.splice(at, 1);
    }
    s.rx = on;
  }
  return subs.slice(-SUB_KEEP);
}

module.exports = { TEXT_MAX, SUB_KEEP, EMOJIS, roleName, isAck, subTranscript, promptIn, linesFor, record, fillOnce, parseSubs, issueRef, findWorker };

if (require.main === module && process.argv[2] === "--fill") {
  try { fillWorker(process.argv[3], process.argv[4], JSON.parse(process.argv[5])); } catch { process.exit(0); }
}
