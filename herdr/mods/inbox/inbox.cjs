// PO desk helper: reads the leader reports in ~/.herdr-inbox/<leader>.jsonl (one JSON object per line, written by `report`) and each
// PO's own lines in ~/.herdr-inbox/po/<po id>.jsonl, and sorts them into the panel's two lanes. Pure functions plus one CLI:
// `node inbox.cjs` prints {at, leaders:[...], po:{<po id>:[...]}} as JSON.
// Reader rules (Leader Inbox contract v1): ignore unknown fields and kinds, skip a half-written or broken line, and the newest
// decision/verify line of a leader stays open until a later `answered` line of the same leader.
const fs = require("fs");
const os = require("os");
const path = require("path");
let kindsMod = null; // agent-kinds.cjs is bundled next to this file when installed; the repo copy serves runs from the repository (the bridge)
let subchatMod = null;
const subchat = () => (subchatMod ??= require("./subchat.cjs"));
const K = () => (kindsMod ??= (() => { try { return require("./agent-kinds.cjs"); } catch { return require("../../agent-kinds/agent-kinds.cjs"); } })());

const KINDS = new Set(["start", "done", "decision", "verify", "stop", "resume", "answered", "other", "say", "auto"]); // #226: "say" = a leader's own chat line (herdr-team.sh say), a chat bubble in its thread, never an ask
const ASK_KINDS = new Set(["decision", "verify"]);
const MAX_BYTES = 1024 * 1024; // read at most the last 1 MiB of a file: the panel only shows recent lines
const KEEP = 40; // per leader, newest lines kept for the chat view

function inboxDir() { return process.env.HERDR_INBOX_DIR || path.join(os.homedir(), ".herdr-inbox"); }

// Lines of a jsonl text that parse into a report object with a known kind. A last line without a newline may be half written: parse
// failure just skips it, like any other broken line.
function parseLines(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const s = line.trim();
    if (!s) continue;
    let o;
    try { o = JSON.parse(s); } catch { continue; }
    if (!o || typeof o !== "object" || Array.isArray(o)) continue;
    if (!KINDS.has(o.kind)) continue;
    const ts = Date.parse(o.ts);
    const title = typeof o.title === "string" ? unwrapTags(o.title).replace(/\n+/g, " ") : ""; // a report that carries the <hc from=...> wrapper shows only its words
    // #226 (F): a line whose title ends in "자동 전달" is an auto-forward, whatever its kind: herdr-team.sh (and the Stop hook's forward through `report`)
    // records one that guesses "(추정: 결정 필요|최종 확인 요청)" under that kind and sets the wait label. It is still raw traffic: kind "auto" (no message,
    // no card, no wait chip, not unread); a guessed decision/verify is kept as `guess` (markAnswered, autoWait).
    const isAuto = o.kind === "auto" || /자동 전달\s*$/.test(title.trim());
    const guess = isAuto && ASK_KINDS.has(o.kind) ? o.kind : "";
    out.push({
      ts: Number.isFinite(ts) ? o.ts : null,
      ms: Number.isFinite(ts) ? ts : 0,
      leader: typeof o.leader === "string" ? o.leader : "",
      terminal: typeof o.terminal === "string" ? o.terminal : "",
      kind: isAuto ? "auto" : o.kind,
      ...(guess ? { guess } : {}),
      title,
      body: typeof o.body === "string" ? unwrapTags(o.body) : "",
      link: typeof o.link === "string" ? o.link : "",
      po: cleanPoId(o.po), // the PO id the leader reports under (optional; "" when absent or not a valid id)
      channel: typeof o.channel === "string" && SAFE_ID.test(o.channel.trim()) ? o.channel.trim() : "", // #226: the channel id a parentless (direct-mode) leader reports under (optional)
    });
  }
  return out;
}

// #237: reaction lines. One emoji: a pictograph (with its variation selector, skin tone or joiner parts), a flag or a keycap. "" when `text` holds anything else.
// Used for a react line's `emoji` and for the PO hook (a final reply that is only one emoji becomes a reaction).
const EMOJI_ONE = /^\s*(\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?)*|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3)\s*$/u;
function loneEmoji(text) {
  const m = EMOJI_ONE.exec(String(text ?? ""));
  return m ? m[1] : "";
}
const REACT_KEEP = 200; // newest react lines kept per file
// A leader file's {kind:"react", emoji, op: "add" | "clear"} lines (herdr-team.sh react, docs/inbox-contract.md §4): [{ts, ms, leader, emoji, op}] oldest first. They are
// never reports (parseLines does not know the kind): no card, no notice, never unread. An "add" without a valid single emoji, or any other op, is skipped; a "clear" has no emoji.
function parseReacts(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const s = line.trim();
    if (!s || !s.includes('"react"')) continue;
    let o;
    try { o = JSON.parse(s); } catch { continue; }
    if (!o || o.kind !== "react" || (o.op !== "add" && o.op !== "clear")) continue;
    const ms = Date.parse(o.ts);
    const emoji = o.op === "add" ? loneEmoji(o.emoji) : "";
    if (!Number.isFinite(ms) || (o.op === "add" && !emoji)) continue;
    out.push({ ts: o.ts, ms, leader: typeof o.leader === "string" ? o.leader : "", emoji, op: o.op });
  }
  return out.slice(-REACT_KEEP);
}
// A PO file's {kind:"react", emoji, op:"add", pid} lines (written by po-hook.cjs): [{ts, ms, emoji, op, pid}]; the target is the prompt with that pid. A line without a pid or a valid emoji is skipped.
function parsePoReacts(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const s = line.trim();
    if (!s || !s.includes('"react"')) continue;
    let o;
    try { o = JSON.parse(s); } catch { continue; }
    if (!o || o.kind !== "react" || typeof o.pid !== "string" || !o.pid) continue;
    const ms = Date.parse(o.ts);
    const op = o.op === "clear" ? "clear" : "add";
    const emoji = op === "add" ? loneEmoji(o.emoji) : "";
    if (!Number.isFinite(ms) || (op === "add" && !emoji)) continue;
    out.push({ ts: o.ts, ms, emoji, op, pid: o.pid.slice(0, 80) });
  }
  return out.slice(-REACT_KEEP);
}

// Marks each decision/verify line `answered: true` when a later `answered` line of the same leader closed it. An answered line names
// the kind it answers in its body ("decision" | "verify"): it closes the latest still-open ask of that kind; with no such kind (an old
// writer, an empty body) it closes the latest open ask of any kind, so a single answer never leaves the ask open (contract v1).
function markAnswered(items) {
  const open = [];
  for (const it of items) {
    if (ASK_KINDS.has(it.kind) || it.guess) { it.answered = false; open.push(it); continue; } // a guessed auto-forward takes the answer to the label it set
    if (it.kind !== "answered" || !open.length) continue;
    const want = it.body.trim().toLowerCase();
    let at = ASK_KINDS.has(want) ? open.map((a) => a.guess || a.kind).lastIndexOf(want) : -1;
    if (at < 0) at = open.length - 1;
    open[at].answered = true;
    open.splice(at, 1);
  }
  return items;
}

// The newest decision/verify line when no answered line closed it; null otherwise (an older ask is replaced by the newer one).
function openAsk(items) {
  markAnswered(items);
  for (let i = items.length - 1; i >= 0; i--) {
    if (ASK_KINDS.has(items[i].kind)) return items[i].answered ? null : items[i];
  }
  return null;
}

// ---- Readable bodies. A report body is markdown-ish text written by an agent. parseBody turns it into a small list of blocks the
// panel draws (no HTML; anything it does not know stays plain text):
//   {t:"h", segs}                 a heading: "## x", or a short line that ends with ":" ("되돌리기:")
//   {t:"li", segs, mark, depth}   "- x" / "* x" (mark "•") or "1. x" (mark "1."), indented by leading spaces
//   {t:"p", segs}                 a paragraph line
//   {t:"code", text}              a command: a ``` fence, a "$ x" line, a line that is only `x`, or a label line ("되돌리기: x") whose whole rest is one shell command
// segs: [{k:"t", v}] text, [{k:"c", v}] inline `code`, [{k:"l", v:url, label}] a link with its short label.
const URL_RE = /https?:\/\/[^\s<>"'`]+/g;
const CMD_START = /^(cd|git|sh|bash|zsh|curl|wget|npm|npx|node|pnpm|yarn|gh|hc|brew|pip3?|python3?|herdr-app|make|\[|export|sudo|chmod|mkdir|rm|cp|mv|ls|open|echo)(\s|$)/;
const SECTION_LABELS = "되돌리기|따라 하기|아직 못 해 본 것|확인한 것|확인할 것|직접 확인하는 순서|참고|주의";
const HANGUL = /[ㄱ-ㆎ가-힣]/;

// Short label of a URL: "PR #26", "issue #25", "comment" (an #issuecomment anchor), else host/path shortened.
function linkLabel(url) {
  let u;
  try { u = new URL(url); } catch { return cutHead(url, 28); }
  if (/^#issuecomment-/.test(u.hash) || /^#discussion_r/.test(u.hash) || /^#pullrequestreview-/.test(u.hash)) return "comment";
  const m = u.pathname.match(/\/(pull|issues)\/(\d+)/);
  if (m) return `${m[1] === "pull" ? "PR" : "issue"} #${m[2]}`;
  const path = (u.host + u.pathname).replace(/\/+$/, "");
  return path.length > 28 ? `${cutHead(path, 27)}…` : path;
}

// "agent-mods#39" from a GitHub PR/issue URL (repo name + number, the owner left out); "" for anything else. Shown next to the
// leader's name on a report card so a card is told apart by what it is about, not only by its (possibly stale) title.
function linkRef(url) {
  let u;
  try { u = new URL(String(url ?? "")); } catch { return ""; }
  if (!/^(www\.)?github\.com$/i.test(u.host)) return "";
  const m = u.pathname.match(/^\/[^/]+\/([^/]+)\/(?:pull|issues)\/(\d+)(?:\/|$)/);
  return m ? `${m[1]}#${m[2]}` : "";
}

// Text -> segs: `code` spans and bare URLs (trailing punctuation is not part of the URL).
function inlineSegs(text) {
  const out = [];
  const pushText = (str) => {
    let last = 0, m;
    URL_RE.lastIndex = 0;
    while ((m = URL_RE.exec(str))) {
      let url = m[0];
      const trail = url.match(/[.,;:!?)\]}]+$/)?.[0] ?? "";
      if (trail) url = url.slice(0, -trail.length);
      if (m.index > last) out.push({ k: "t", v: str.slice(last, m.index) });
      out.push({ k: "l", v: url, label: linkLabel(url) });
      last = m.index + url.length;
      URL_RE.lastIndex = last;
    }
    if (last < str.length) out.push({ k: "t", v: str.slice(last) });
  };
  const parts = String(text ?? "").split("`");
  parts.forEach((part, i) => {
    if (!part) return;
    // odd parts sit between a pair of backticks; an unpaired last one is plain text
    if (i % 2 === 1 && i < parts.length - 1) out.push({ k: "c", v: part });
    else pushText(i % 2 === 1 ? "`" + part : part);
  });
  return out;
}

// Is the text after a label ("설치: ...") one whole shell command? Conservative on purpose: it starts with a command word, has no Hangul
// (a sentence in the middle) and no sentence punctuation at the end. The copy box then holds the source text exactly as written;
// anything else stays selectable prose.
function wholeCommand(rest) {
  const v = String(rest ?? "");
  return v.trim() === v && CMD_START.test(v) && !HANGUL.test(v) && !/[.,;:!?。，、]$/.test(v);
}

function parseBody(text) {
  const blocks = [];
  const src = String(text ?? "").replace(/\r/g, "").split("\n");
  let fence = null;
  const para = (str, kind, extra) => { const segs = inlineSegs(str); if (segs.length) blocks.push({ t: kind, segs, ...extra }); };
  // body text of one line -> blocks (a label + shell command, or a sentence with a command-looking `code` span, or plain)
  const parseRest = (body, kind, mark, depth) => {
    // "설치: <shell command ...>" -> the label as text, the command in a code block under it
    const lab = body.match(/^([^\s:：`][^:：`]{0,18})[:：]\s+(.+)$/);
    if (lab && !/^https?$/i.test(lab[1]) && wholeCommand(lab[2])) {
      para(`${lab[1]}:`, kind, mark ? { mark, depth } : {});
      blocks.push({ t: "code", text: lab[2], depth });
      return;
    }
    // a command-looking `code` span in a sentence moves to its own block so it can be copied whole
    const segs = inlineSegs(body);
    if (segs.some((g) => g.k === "c" && /\s/.test(g.v) && CMD_START.test(g.v))) {
      let acc = [];
      const flushAcc = (first) => { if (acc.length) { blocks.push({ t: first ? kind : "p", segs: acc, ...(first && mark ? { mark, depth } : {}) }); acc = []; } };
      let firstDone = false;
      for (const g of segs) {
        if (g.k === "c" && /\s/.test(g.v) && CMD_START.test(g.v)) { flushAcc(!firstDone); firstDone = true; blocks.push({ t: "code", text: g.v, depth }); }
        else acc.push(g);
      }
      flushAcc(!firstDone);
      return;
    }
    if (segs.length) blocks.push({ t: kind, segs, ...(mark ? { mark, depth } : {}) });
  };
  for (const raw of src) {
    const line = raw.trimEnd();
    if (fence) {
      if (/^\s*```/.test(line)) { if (fence.length) blocks.push({ t: "code", text: fence.join("\n") }); fence = null; } else fence.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) { fence = []; continue; }
    const t = line.trim();
    if (!t) { if (blocks.length && blocks[blocks.length - 1].t !== "gap") blocks.push({ t: "gap" }); continue; }
    let m;
    if ((m = t.match(/^\*\*([^*\n]+?)\*\*\s*[:：]?$/))) { blocks.push({ t: "h", segs: inlineSegs(m[1]) }); continue; } // a bold line of its own is a heading
    if ((m = t.match(/^#{1,6}\s+(.+)$/))) { blocks.push({ t: "h", segs: inlineSegs(m[1].replace(/\s*#+$/, "")) }); continue; }
    if ((m = t.match(/^\$\s+(.+)$/))) { blocks.push({ t: "code", text: m[1] }); continue; }
    if ((m = t.match(/^`([^`]+)`$/)) && /\s/.test(m[1])) { blocks.push({ t: "code", text: m[1] }); continue; }
    // a list item that ends in ":" ("- 다음 단계:") is the item above its nested list, not a heading
    // a short label line is a section heading: "되돌리기:", "따라 하기(새 터미널에 붙여 넣기):"
    if (t.length <= 40 && /[:：]$/.test(t) && !/https?:/.test(t) && !/^(?:[-*•]|\d{1,3}[.)])\s/.test(t)) { blocks.push({ t: "h", segs: inlineSegs(t.replace(/[:：]$/, "")) }); continue; }
    let mark = "", depth = 0, body = t;
    if ((m = line.match(/^(\s*)[-*•]\s+(.+)$/))) { mark = "•"; depth = Math.min(3, Math.floor(m[1].length / 2)); body = m[2]; }
    else if ((m = line.match(/^(\s*)(\d{1,3})[.)]\s+(.+)$/))) { mark = `${m[2]}.`; depth = Math.min(3, Math.floor(m[1].length / 2)); body = m[3]; }
    const kind = mark ? "li" : "p";
    // a known section label with its text on the same line ("되돌리기: cd ...", "아직 못 해 본 것: ...") -> heading, then the rest
    if (!mark && (m = t.match(new RegExp(`^(${SECTION_LABELS})\\s*[:：]\\s+(.+)$`)))) {
      blocks.push({ t: "h", segs: inlineSegs(m[1]) });
      if (wholeCommand(m[2])) blocks.push({ t: "code", text: m[2], depth: 0 });
      else parseRest(m[2], "p", "", 0);
      continue;
    }
    parseRest(body, kind, mark, depth);
  }
  if (fence?.length) blocks.push({ t: "code", text: fence.join("\n") });
  while (blocks.length && blocks[blocks.length - 1].t === "gap") blocks.pop();
  return blocks;
}

const plain = (segs) => (segs ?? []).map((g) => (g.k === "l" ? g.label : g.v)).join("").replace(/\s+/g, " ").trim();
const MAX_LEAD = 110;

// What the collapsed card shows: head = the title without a leading "[leader] ", lead = the first meaningful body line (not a heading
// or a command), and whether there is more to open ("long").
// Selectable text: the body goes to the screen as HTML for a selectable TextView (drag to select, Cmd+C), cut at every command block so a
// command keeps its own box and copy button. Everything is escaped here; only our own tags (p, strong, ul, li, code, a) are written.
const escapeHtml = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const segsHtml = (segs) => (segs ?? []).map((g) => (g.k === "c" ? `<code>${escapeHtml(g.v)}</code>` : g.k === "l" ? `<a href="${escapeHtml(g.v)}">${escapeHtml(g.label || g.v)}</a>` : boldHtml(escapeHtml(g.v)))).join("");
// "**굵게**" inside a line: never the raw stars on screen (TextView draws <strong>, or at worst the plain words)
const boldHtml = (h) => h.replace(/\*\*(\S|\S.*?\S)\*\*/g, "<strong>$1</strong>");
const INDENT = "\u00a0\u00a0\u00a0\u00a0";

// [{t:"prose", html} | {t:"h", html, text} | {t:"code", text, html, depth}]: headings are their own parts (the screen styles them; TextView ignores <strong>), "- " items a real list, numbered items paragraphs that keep their own number.
function toParts(blocks) {
  const parts = [];
  let html = "", list = false, md = [];
  const closeList = () => { if (list) { html += "</ul>"; list = false; } };
  const flush = () => { closeList(); if (html) parts.push({ t: "prose", html, md: md.join("\n").trim() }); html = ""; md = []; };
  // the Markdown source of a prose line (the segments keep the writer's ** and _): used by the bubble, which draws it as Markdown
  const src = (segs) => (segs ?? []).map((x) => x.k === "c" ? "`" + x.v + "`" : x.k === "l" ? x.v : x.v).join("");
  for (const b of blocks ?? []) {
    if (b.t === "code") { flush(); parts.push({ t: "code", text: b.text, html: escapeHtml(b.text), depth: b.depth ?? 0 }); continue; }
    if (b.t === "gap") { closeList(); if (md.length && md[md.length - 1] !== "") md.push(""); continue; } // a blank line keeps the paragraphs apart in the Markdown too
    if (b.t === "h") { flush(); parts.push({ t: "h", html: segsHtml(b.segs), text: plain(b.segs) }); continue; }
    if (b.t === "li" && b.mark === "•" && !b.depth) {
      if (!list) { html += "<ul>"; list = true; }
      html += `<li>${segsHtml(b.segs)}</li>`;
      md.push(`- ${src(b.segs)}`);
      continue;
    }
    closeList();
    const pad = INDENT.repeat(Math.min(b.depth ?? 0, 4));
    html += b.t === "li" ? `<p>${pad}${escapeHtml(b.mark)} ${segsHtml(b.segs)}</p>` : `<p>${pad}${segsHtml(b.segs)}</p>`;
    const mpad = "  ".repeat(Math.min(b.depth ?? 0, 4));
    md.push(b.t === "li" ? `${mpad}${b.mark === "•" ? "-" : b.mark} ${src(b.segs)}` : `${mpad}${src(b.segs)}`);
  }
  flush();
  return parts;
}

function enrich(it) {
  if (!it || it.blocks) return it;
  it.blocks = parseBody(it.body);
  it.parts = toParts(it.blocks);
  it.linkLabel = it.link ? linkLabel(it.link) : "";
  it.linkRef = it.link ? linkRef(it.link) : "";
  it.linkHtml = it.link ? `<a href="${escapeHtml(it.link)}">${escapeHtml(it.linkLabel)}</a>` : "";
  it.head = it.title.replace(/^\[[^\]]*\]\s*/, "").trim();
  const first = it.blocks.find((b) => b.t === "p" || b.t === "li");
  let lead = first ? plain(first.segs) : "";
  if (!it.head && !lead) lead = plain(it.blocks.find((b) => b.t === "h")?.segs) || it.title;
  it.leadFull = lead.length > MAX_LEAD;
  it.lead = it.leadFull ? `${cutHead(lead, MAX_LEAD - 1)}…` : lead;
  const content = it.blocks.filter((b) => b.t !== "gap");
  it.headHtml = escapeHtml(it.head || it.lead || it.title);
  it.leadHtml = escapeHtml(it.lead);
  // a body that is only one command still opens (the box and its copy button are inside)
  it.long = content.length > 1 || it.leadFull || content[0]?.t === "code";
  return it;
}

// One leader: {leader, terminal, items (newest first, KEEP at most), open (the unanswered decision/verify or null), last (newest item)}.
function summarize(leader, text) {
  const items = markAnswered(parseLines(text));
  const named = leader || items.find((i) => i.leader)?.leader || "";
  const newest = items.slice(-KEEP).reverse();
  newest.forEach(enrich);
  const ask = [...items].reverse().find((i) => ASK_KINDS.has(i.kind)) ?? null; // answered or not
  enrich(ask);
  const open = openAsk(items);
  enrich(open);
  const lastAsk = [...items].reverse().find((i) => ASK_KINDS.has(i.kind) || i.guess);
  const autoWait = Boolean(lastAsk?.guess && !lastAsk.answered); // #226 (F): the wait label now on was set by an auto-forward's guess: no wait
  return {
    leader: named,
    terminal: items.length ? items[items.length - 1].terminal : "",
    po: [...items].reverse().find((i) => i.po)?.po ?? "", // the newest PO id the leader named, "" when none
    channel: [...items].reverse().find((i) => i.channel)?.channel ?? "", // #226: the newest channel id the leader named, "" when none
    open,
    ask, // the newest decision/verify even if answered: shown while the wait label is still on
    autoWait,
    items: newest,
    last: newest[0] ?? null,
  };
}

function readTail(file) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, MAX_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    let text = buf.toString("utf8");
    if (size > len) text = text.slice(text.indexOf("\n") + 1); // drop the cut first line
    return text;
  } finally { fs.closeSync(fd); }
}

const OLD_PO_FILE = "po.jsonl"; // the old single PO file: dropped, never read (and never shown as a leader)
// The hub folder (profile hub.dir, default "po"): ~/.herdr-inbox/po/<po id>.jsonl: one file per PO, keyed by its id label (never by terminal address)
const MAX_PO = 100; // newest PO lines kept
const MAX_PO_TEXT = 2000;

// The PO's lines: {ts, kind:"say", text, to?} per line, oldest first. Lenient like parseLines: broken or unknown lines are skipped,
// unknown fields are ignored. `to` is who the line answers (an hc name or "here"), "" when absent. A {kind:"me"} line is what the person
// typed into the PO terminal itself (written by the PO hook): it comes back with `me: true` and is shown as the person's own bubble.
// A {ts, kind:"fwd", to, pid, h?} line (#82, written by the PO's send helper) says the person's prompt `pid` was forwarded to the agent `to`:
// the matching `me` line comes back with `fwd: [{to, exact}]` (`exact` = what was sent has the same words as the prompt; `h` = fwdHash of the sent
// text). The hash is plain: UTF-8 bytes of the text with each run of ASCII whitespace (space, tab, CR, LF) made one space and the ends cut of those
// (NBSP, U+3000 and other Unicode spaces stay as they are), sha256, first 16 hex chars lowercase, so a shell helper can match it byte for byte.
// The helper hashes the text it sent as it is; the desk hashes the `me` line after unwrapTags (the hook's <hc>/<pasted_content> wrapper is not part of
// what the person said). Linked by the prompt id only, never by guessing from the text; a `fwd` with no `pid`, a `to` that is not an agent name, or no `me` line
// with that `pid` is dropped, and the same pid + agent counts once (a resend).
const fwdHash = (text) => require("crypto").createHash("sha256").update(String(text ?? "").replace(/[ \t\r\n]+/g, " ").replace(/^ | $/g, ""), "utf8").digest("hex").slice(0, 16);
// "#198" and a bare commit sha in a coordinator card become links to the room's GitHub repo (its folder's origin remote): no tokens spent on links.
const REF_SHA = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g;
const REF_NUM = /(^|[^\w&/#\[])#(\d{1,6})\b/g;
function githubRepoOf(url) {
  const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(String(url ?? "").trim());
  return m ? `${m[1]}/${m[2]}` : "";
}
// Markdown text (the phone): outside code spans and existing links.
function linkRefsMd(text, repo) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(String(repo ?? ""))) return String(text ?? "");
  const base = `https://github.com/${repo}`;
  return String(text ?? "").split(/(`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+)/).map((seg, i) => (i % 2 ? seg
    : seg.replace(REF_NUM, (_, p, n) => `${p}[#${n}](${base}/issues/${n})`).replace(REF_SHA, (s) => `[${s.slice(0, 7)}](${base}/commit/${s})`))).join("");
}
// HTML from parseBody (the desk card): text outside tags, <a> and <code>.
function linkRefsHtml(html, repo) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(String(repo ?? ""))) return html;
  const base = `https://github.com/${repo}`;
  let skip = 0;
  return String(html ?? "").split(/(<[^>]+>)/).map((seg) => {
    if (seg.startsWith("<")) { if (/^<(a|code|pre)\b/i.test(seg)) skip++; else if (/^<\/(a|code|pre)>/i.test(seg)) skip = Math.max(0, skip - 1); return seg; }
    return skip ? seg : seg.replace(REF_NUM, (_, p, n) => `${p}<a href="${base}/issues/${n}">#${n}</a>`).replace(REF_SHA, (s) => `<a href="${base}/commit/${s}">${s.slice(0, 7)}</a>`);
  }).join("");
}
// The room's repo from its folder's origin remote, kept a few minutes per room (a git call per read would be too many).
const repoMemo = new Map();
function hubRepo(dir, id, now = Date.now()) {
  const m = repoMemo.get(id);
  if (m && now - m.at < 300000) return m.repo;
  let repo = "";
  try {
    const { folder } = roomFolder(dir, id);
    if (folder) repo = githubRepoOf(require("child_process").execFileSync("git", ["-C", folder, "remote", "get-url", "origin"], { timeout: 2000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).toString("utf8"));
  } catch {}
  repoMemo.set(id, { at: now, repo });
  return repo;
}

function parsePoLines(text, repo = "") {
  const out = [];
  const fwds = []; // {kind:"fwd"} lines, joined to their `me` line below
  const pics = []; // {kind:"img"} lines: the images of a prompt, written by the hook after it read them from the transcript
  for (const raw of String(text ?? "").split("\n")) {
    let o;
    try { o = JSON.parse(raw); } catch { continue; }
    if (o && o.kind === "img" && Array.isArray(o.imgs)) {
      const ms = Date.parse(o.ts);
      const imgs = o.imgs.filter((x) => typeof x === "string" && x).slice(0, 4);
      if (ms > 0 && imgs.length) pics.push({ ms, pid: typeof o.pid === "string" ? o.pid : "", imgs });
      continue;
    }
    if (o && o.kind === "fwd") {
      const to = typeof o.to === "string" ? o.to.trim() : "";
      if (typeof o.pid === "string" && o.pid && isAgentName(to)) fwds.push({ pid: o.pid, to, h: typeof o.h === "string" ? o.h : "" });
      continue;
    }
    if (!o || (o.kind !== "say" && o.kind !== "me") || typeof o.text !== "string") continue;
    if (o.kind === "me" && HARNESS_PROMPT.test(o.text.trim())) continue; // #366: a harness frame the hook recorded as the person's line
    const body = unwrapTags(o.text); // no <hc ...> / <pasted_content ...> wrapper tags in what the desk draws or compares
    if (!body.trim()) continue;
    const ms = Date.parse(o.ts);
    if (!(ms > 0)) continue;
    const card = o.kind === "say" && NAMES.preset === "coordinator" ? poCardText(cutHead(body.trim(), MAX_PO_TEXT)) : null;
    if (card) { const parts = toParts(parseBody(card.body)).map((p) => (p.html && p.t !== "code" ? { ...p, html: linkRefsHtml(p.html, repo) } : p)); out.push({ ts: new Date(ms).toISOString(), ms, text: cutHead(body.trim(), MAX_PO_TEXT), to: typeof o.to === "string" ? o.to.trim() : "", card: { title: card.title, parts, links: card.links.map((u) => ({ url: u, label: linkLabel(u) })) }, pid: typeof o.pid === "string" ? o.pid : "", ...(typeof o.sid === "string" && o.sid ? { sid: o.sid.slice(0, 80) } : {}) }); continue; }
    out.push({ ts: new Date(ms).toISOString(), ms, text: cutHead(body.trim(), MAX_PO_TEXT), to: typeof o.to === "string" ? o.to.trim() : "", ...(o.kind === "me" ? { me: true, raw: o.text, from: hcSender(o.text), ...(hcAnon(o.text) ? { anon: true } : {}) } : {}), pid: typeof o.pid === "string" ? o.pid : "", ...(typeof o.sid === "string" && o.sid ? { sid: o.sid.slice(0, 80) } : {}) });
  }
  // #270: one prompt id can carry several `me` lines: an agent's <hc> that came in during the turn is logged under the id of the person's line that
  // started it. A forward belongs to the line whose text it hashed (h), else to the person's own line (no <hc> sender), else to the latest line.
  const byPid = new Map(); // the prompt id -> its `me` lines, in file order
  for (const x of out) if (x.me && x.pid) { const a = byPid.get(x.pid); if (a) a.push(x); else byPid.set(x.pid, [x]); }
  const hashOf = (m) => (m.whole ??= fwdHash(unwrapTags(m.raw))); // hashed only for a prompt that was forwarded
  for (const f of fwds) {
    const all = byPid.get(f.pid);
    if (!all) continue;
    const m = (f.h && all.find((x) => hashOf(x) === f.h)) || [...all].reverse().find((x) => !x.from) || all[all.length - 1];
    if ((m.fwd ?? []).some((y) => y.to === f.to)) continue;
    (m.fwd ??= []).push({ to: f.to, exact: Boolean(f.h) && f.h === hashOf(m) });
  }
  // An image line belongs to the prompt with its prompt id, else to the latest prompt within 2 minutes before it.
  for (const g of pics) {
    const me = out.filter((x) => x.me);
    const hit = (g.pid && me.find((x) => x.pid === g.pid)) || [...me].reverse().find((x) => x.ms <= g.ms && g.ms - x.ms <= 120000);
    if (hit) hit.imgs = g.imgs;
  }
  out.sort((a, b) => a.ms - b.ms);
  return out.slice(-MAX_PO).map(({ pid, whole, raw, ...x }) => (pid ? { ...x, pid } : x)); // the prompt id stays, when there is one: the 1:1 view pairs a reply with its prompt (#58)
}

// ---- picture files (Node side; the pure rules - which path may be drawn - are imgOk/splitImgs in the chat block)
// Every picture lives in <app root>/data/inbox/img/ (the app root is ~/.config/herdr-app): the desk's `image()` only loads paths relative to the
// app root, and data/<mod>/ is Herdr's own per-mod state, which a mod save (hot reload) and the installer leave alone. Written 0600 in a 0700
// folder, named by its content hash (the same picture is the same file, so writing it twice is harmless), at most 5 MB each and 4 per message;
// files older than 14 days are removed on the next save.
const MAX_IMG_BYTES = 5 * 1024 * 1024;
const IMG_KEEP_MS = 14 * 24 * 3600 * 1000;
const MIME_EXT = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp" };
// The app root that `image()` resolves against: HERDR_APP_HOME, else the folder this mod is installed in (<root>/mods/inbox), else ~/.config/herdr-app.
function appRoot() {
  if (process.env.HERDR_APP_HOME) return process.env.HERDR_APP_HOME;
  const up = path.dirname(__dirname);
  if (path.basename(up) === "mods") return path.dirname(up);
  return path.join(os.homedir(), ".config", "herdr-app");
}
const IMG_REL = "data/inbox/img"; // under the app root; what `image()` is given (plus the file name)
const imgDir = (root = appRoot()) => path.join(root, ...IMG_REL.split("/"));
// The extension a picture's own first bytes say, or "" when they are not a PNG / JPEG / GIF / WebP.
function sniffExt(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return "";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return ".png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ".jpg";
  if (buf.toString("latin1", 0, 3) === "GIF") return ".gif";
  if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return ".webp";
  return "";
}
// [width, height] of a PNG / GIF / JPEG / WebP from its first bytes (`buf` = the start of the file; a JPEG's size can sit up to ~64 KB in), or null.
function imgSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  const ok = (w, h) => (w > 0 && h > 0 && w < 100000 && h < 100000 ? [w, h] : null);
  const ext = sniffExt(buf);
  if (ext === ".png") return ok(buf.readUInt32BE(16), buf.readUInt32BE(20));
  if (ext === ".gif") return ok(buf.readUInt16LE(6), buf.readUInt16LE(8));
  if (ext === ".webp") {
    const k = buf.toString("latin1", 12, 16);
    if (k === "VP8X" && buf.length >= 30) return ok(1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3));
    if (k === "VP8L" && buf.length >= 25) { const b = buf.readUInt32LE(21); return ok(1 + (b & 0x3fff), 1 + ((b >> 14) & 0x3fff)); }
    if (k === "VP8 " && buf.length >= 30) return ok(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
    return null;
  }
  if (ext === ".jpg") {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return ok(buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5));
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}
// {<file path>: [w, h]} for the newest 30 pictures of the folder (what the bubbles may draw), so a bubble can be given the picture's shape.
function imageDims(root = appRoot()) {
  const folder = imgDir(root);
  const out = {};
  try {
    const names = fs.readdirSync(folder).filter((n) => IMG_EXT.test(n)).map((n) => { try { return { n, m: fs.statSync(path.join(folder, n)).mtimeMs }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.m - a.m).slice(0, 30);
    for (const { n } of names) {
      try {
        const fd = fs.openSync(path.join(folder, n), "r");
        try { const buf = Buffer.alloc(65536); const k = fs.readSync(fd, buf, 0, buf.length, 0); const d = imgSize(buf.subarray(0, k)); if (d) out[path.join(folder, n)] = d; } finally { fs.closeSync(fd); }
      } catch {}
    }
  } catch {}
  return out;
}
const IMG_TOTAL_MAX = 200 * 1024 * 1024; // the picture folder as a whole: past this the oldest pictures go
function pruneImages(folder, now = Date.now(), total = IMG_TOTAL_MAX) {
  try {
    const files = [];
    for (const n of fs.readdirSync(folder)) {
      if (!/^[0-9a-f]{16}\.(png|jpg|gif|webp)$/.test(n)) continue;
      const f = path.join(folder, n);
      try {
        const st = fs.lstatSync(f);
        if (!st.isFile() || now - st.mtimeMs > IMG_KEEP_MS) { fs.unlinkSync(f); continue; } // an old file, or a link (never followed) goes
        files.push({ f, size: st.size, at: st.mtimeMs });
      } catch {}
    }
    let sum = files.reduce((a, x) => a + x.size, 0);
    for (const x of files.sort((a, b) => a.at - b.at)) {
      if (sum <= total) break;
      try { fs.unlinkSync(x.f); sum -= x.size; } catch {}
    }
  } catch {}
}
// Saves picture bytes as <app root>/data/inbox/img/<hash>.<ext> (0600) and returns the path, or null when it is not a picture or is over 5 MB.
function saveImage(buf, root = appRoot(), now = Date.now()) {
  const ext = sniffExt(buf);
  if (!ext || buf.length > MAX_IMG_BYTES) return null;
  const folder = imgDir(root);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = path.join(folder, `${require("crypto").createHash("sha256").update(buf).digest("hex").slice(0, 16)}${ext}`);
  let st = null;
  try { st = fs.lstatSync(file); } catch {}
  if (st) { // the same picture is already there: only a plain file is reused (a link in its place is removed, never written through)
    if (st.isFile()) { try { fs.chmodSync(file, 0o600); fs.utimesSync(file, new Date(now), new Date(now)); } catch {} return file; }
    try { fs.unlinkSync(file); } catch { return null; }
  }
  pruneImages(folder, now, Math.max(0, IMG_TOTAL_MAX - buf.length));
  let fd;
  try { fd = fs.openSync(file, "wx", 0o600); } catch { return null; } // "wx": never opens an existing file or link
  try { try { fs.fchmodSync(fd, 0o600); } catch {} fs.writeSync(fd, buf); } finally { fs.closeSync(fd); }
  return file;
}
// A picture file the person picked or dropped -> a copy in the picture folder (path), or null.
function importImage(src, root = appRoot()) {
  try {
    if (!IMG_EXT.test(String(src))) return null;
    const st = fs.statSync(src);
    if (!st.isFile() || st.size > MAX_IMG_BYTES) return null;
    return saveImage(fs.readFileSync(src), root);
  } catch { return null; }
}
// ---- other files (#179; Node side; the pure rules - which path is a file line - are fileOk/splitFiles in the chat block)
// A file that is not a picture (pasted from the file manager, dropped or picked) is COPIED to <app root>/data/inbox/file/<8 hex of its content>-<its name>
// (0600 in a 0700 folder, never written through a link). The message names the copy in a "[file: <path> — ...]" line, so the PO (Claude) opens it with
// the Read tool. At most 20 MB each and 4 per message; copies older than 14 days go on the next save, and the folder as a whole stays under 500 MB.
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const FILE_KEEP_MS = IMG_KEEP_MS;
const FILE_TOTAL_MAX = 500 * 1024 * 1024;
const FILE_NAME_MAX = 80;
const FILE_REL = "data/inbox/file";
const fileDir = (root = appRoot()) => path.join(root, ...FILE_REL.split("/"));
// A name that is safe to keep: no folder part, no control or direction-changing characters, only letters (any script), digits and "._-" (the rest, spaces
// too, becomes "_"), no leading dot (never a hidden file), at most 80 characters with the extension kept. Never empty.
function sanitizeFileName(name, max = FILE_NAME_MAX) {
  let s = String(name ?? "").split(/[\\/]/).pop().normalize("NFC");
  s = s.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, "").replace(/\s+/g, "_").replace(/[^\p{L}\p{N}._-]/gu, "_");
  s = s.replace(/_{2,}/g, "_").replace(/\.{2,}/g, ".").replace(/^[._-]+/, "");
  const dot = s.lastIndexOf(".");
  let stem = s, ext = "";
  if (dot > 0 && s.length - dot <= 16) { stem = s.slice(0, dot); ext = s.slice(dot); }
  stem = stem.replace(/[._-]+$/, "");
  if (!stem) stem = "file";
  const room = Math.max(1, max - Array.from(ext).length);
  return Array.from(stem).slice(0, room).join("") + ext;
}
const FILE_NAME_RE = /^[0-9a-f]{8}-.+$/;
function pruneFiles(folder, now = Date.now(), total = FILE_TOTAL_MAX) {
  try {
    const files = [];
    for (const n of fs.readdirSync(folder)) {
      if (!FILE_NAME_RE.test(n)) continue;
      const f = path.join(folder, n);
      try {
        const st = fs.lstatSync(f);
        if (!st.isFile() || now - st.mtimeMs > FILE_KEEP_MS) { fs.unlinkSync(f); continue; } // an old file, or a link (never followed) goes
        files.push({ f, size: st.size, at: st.mtimeMs });
      } catch {}
    }
    let sum = files.reduce((a, x) => a + x.size, 0);
    for (const x of files.sort((a, b) => a.at - b.at)) {
      if (sum <= total) break;
      try { fs.unlinkSync(x.f); sum -= x.size; } catch {}
    }
  } catch {}
}
// Saves bytes as <app root>/data/inbox/file/<hash>-<name> (0600) and returns the path, or null when they are over 20 MB or nothing could be written safely.
function saveFile(buf, name, root = appRoot(), now = Date.now()) {
  if (!Buffer.isBuffer(buf) || buf.length > MAX_FILE_BYTES) return null;
  const folder = fileDir(root);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = path.join(folder, `${require("crypto").createHash("sha256").update(buf).digest("hex").slice(0, 8)}-${sanitizeFileName(name)}`);
  let st = null;
  try { st = fs.lstatSync(file); } catch {}
  if (st) { // the same file is already there: only a plain file is reused (a link in its place is removed, never written through)
    if (st.isFile()) { try { fs.chmodSync(file, 0o600); fs.utimesSync(file, new Date(now), new Date(now)); } catch {} return file; }
    try { fs.unlinkSync(file); } catch { return null; }
  }
  pruneFiles(folder, now, Math.max(0, FILE_TOTAL_MAX - buf.length));
  let fd;
  try { fd = fs.openSync(file, "wx", 0o600); } catch { return null; } // "wx": never opens an existing file or link
  try { try { fs.fchmodSync(fd, 0o600); } catch {} fs.writeSync(fd, buf); } finally { fs.closeSync(fd); }
  return file;
}
// A file the person pasted, picked or dropped -> a copy in the file folder (path), or null: a picture (it goes the picture way), a folder, a link,
// any other non-regular file, a file over 20 MB, or one that cannot be read.
function importFile(src, root = appRoot()) {
  let fd = null;
  try {
    const s = String(src ?? "");
    if (!s || !path.isAbsolute(s) || IMG_EXT.test(s)) return null;
    const lst = fs.lstatSync(s);
    if (!lst.isFile() || lst.size > MAX_FILE_BYTES) return null; // lstat: a link is not a regular file, so it is never followed
    fd = fs.openSync(s, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < buf.length) { const k = fs.readSync(fd, buf, got, buf.length - got, got); if (k <= 0) break; got += k; }
    return saveFile(buf.subarray(0, got), path.basename(s), root);
  } catch { return null; } finally { if (fd != null) { try { fs.closeSync(fd); } catch {} } }
}
// The paths in a text/uri-list (or a GNOME "copy\nfile://..." list): the file:// lines, as local paths.
function parseUriList(text) {
  const out = [];
  for (const ln of String(text ?? "").split(/\r?\n/)) {
    const t = ln.trim();
    if (!/^file:\/\//i.test(t)) continue;
    try { out.push(require("url").fileURLToPath(t)); } catch {}
  }
  return out;
}
const CLIP_FILES_MAX = 8;
// The files on the system clipboard (copied in the file manager) -> their absolute paths ([] when it holds none or no tool can read it). macOS: JXA reads
// the pasteboard's file URLs; Windows: PowerShell Get-Clipboard -Format FileDropList; Linux: wl-paste or xclip (text/uri-list). Regular files only, at most 8.
function clipFiles() {
  const { execFileSync } = require("child_process");
  const run = (cmd, args) => execFileSync(cmd, args, { timeout: 8000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, maxBuffer: 1024 * 1024 }).toString("utf8");
  let list = [];
  try {
    if (process.platform === "darwin") {
      const js = 'ObjC.import("AppKit"); const u = $.NSPasteboard.generalPasteboard.readObjectsForClassesOptions($([$.NSURL]), $({ NSPasteboardURLReadingFileURLsOnlyKey: true })); const o = []; if (u) for (let i = 0; i < u.count; i++) o.push(ObjC.unwrap(u.objectAtIndex(i).path)); JSON.stringify(o)';
      list = JSON.parse(run("osascript", ["-l", "JavaScript", "-e", js]).trim() || "[]");
    } else if (process.platform === "win32") {
      list = run("powershell", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }"]).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    } else {
      for (const [cmd, args] of [["wl-paste", ["--type", "text/uri-list"]], ["xclip", ["-selection", "clipboard", "-t", "text/uri-list", "-o"]], ["xclip", ["-selection", "clipboard", "-t", "x-special/gnome-copied-files", "-o"]]]) {
        try { list = parseUriList(run(cmd, args)); } catch {}
        if (list.length) break;
      }
    }
  } catch { list = []; }
  const out = [];
  for (const p of Array.isArray(list) ? list : []) {
    try { if (typeof p === "string" && path.isAbsolute(p) && fs.lstatSync(p).isFile() && !out.includes(p)) out.push(p); } catch {}
    if (out.length >= CLIP_FILES_MAX) break;
  }
  return out;
}
// The picture on the system clipboard -> its saved path, or null when there is none (or no tool to read it). macOS: AppleScript writes the
// clipboard's PNG; Windows: PowerShell saves the clipboard bitmap; Linux: wl-paste or xclip.
function clipImage(root = appRoot()) {
  const { execFileSync } = require("child_process");
  const run = (cmd, args, env) => execFileSync(cmd, args, { timeout: 8000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, maxBuffer: MAX_IMG_BYTES + 1024, env: { ...process.env, ...(env ?? {}) } });
  try {
    if (process.platform === "darwin" || process.platform === "win32") {
      const tmpd = fs.mkdtempSync(path.join(os.tmpdir(), "po-clip-"));
      const tmp = path.join(tmpd, "clip.png");
      try {
        if (process.platform === "darwin") {
          run("osascript", ["-e", "on run argv", "-e", "set f to open for access (POSIX file (item 1 of argv)) with write permission", "-e", "try", "-e", "set eof f to 0", "-e", "write (the clipboard as «class PNGf») to f", "-e", "close access f", "-e", "on error", "-e", "try", "-e", "close access f", "-e", "end try", "-e", "error number -128", "-e", "end try", "-e", "end run", tmp]);
        } else {
          run("powershell", ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $i=[System.Windows.Forms.Clipboard]::GetImage(); if($i){$i.Save($env:PO_CLIP,[System.Drawing.Imaging.ImageFormat]::Png)}"], { PO_CLIP: tmp });
        }
        return saveImage(fs.readFileSync(tmp), root);
      } finally {
        try { fs.unlinkSync(tmp); } catch {}
        try { fs.rmdirSync(tmpd); } catch {}
      }
    }
    for (const [cmd, args] of [["wl-paste", ["--type", "image/png"]], ["xclip", ["-selection", "clipboard", "-t", "image/png", "-o"]]]) {
      try { const p = saveImage(run(cmd, args), root); if (p) return p; } catch {}
    }
  } catch {}
  return null;
}
// The TEXT on the system clipboard, or null when it holds none (a picture only) or no tool can read it. macOS: pbpaste; Windows: PowerShell Get-Clipboard;
// Linux: wl-paste or xclip. Capped, never throws. Used to give the clipboard back after the desk pastes a '!' line.
// The most characters of clipboard text the `cliptext` command hands back (longer text is not restored: a cut copy would be worse than none).
const CLIP_TEXT_MAX = 200000;
function clipText() {
  const { execFileSync } = require("child_process");
  const run = (cmd, args) => execFileSync(cmd, args, { timeout: 3000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, maxBuffer: 1 << 20 }).toString("utf8");
  try {
    if (process.platform === "darwin") return run("pbpaste", []);
    if (process.platform === "win32") return run("powershell", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw"]).replace(/\r?\n$/, "");
    for (const [cmd, args] of [["wl-paste", ["--no-newline"]], ["xclip", ["-selection", "clipboard", "-o"]]]) { try { return run(cmd, args); } catch {} }
  } catch {}
  return null;
}
// The pictures of one prompt in a Claude Code transcript (jsonl): the user entry whose promptId is `promptId` (else the newest user entry that
// carries a picture and whose text starts like `promptText`) holds {type:"image", source:{type:"base64", media_type, data}} blocks next to its
// "[Image #N]" text. Each is saved (capped) and the paths come back. Only the last 32 MiB of the transcript are read.
function transcriptImages(file, promptId, promptText, root = appRoot(), now = Date.now()) {
  let text = "";
  try {
    const st = fs.statSync(file);
    const n = Math.min(st.size, 32 << 20);
    const fd = fs.openSync(file, "r");
    try { const buf = Buffer.alloc(n); fs.readSync(fd, buf, 0, n, st.size - n); text = buf.toString("utf8"); } finally { fs.closeSync(fd); }
  } catch { return []; }
  const head = String(promptText ?? "").replace(/\s+/g, " ").trim().slice(0, 30);
  const lines = text.split("\n");
  let pick = null;
  for (let i = lines.length - 1; i >= 0 && !pick; i--) {
    const ln = lines[i];
    if (!ln.includes('"image"') || !ln.includes('"user"')) continue;
    let o;
    try { o = JSON.parse(ln); } catch { continue; }
    if (o?.type !== "user" || !Array.isArray(o.message?.content)) continue;
    const blocks = o.message.content.filter((b) => b?.type === "image" && b.source?.type === "base64" && typeof b.source.data === "string");
    if (!blocks.length) continue;
    const t = o.message.content.filter((b) => b?.type === "text").map((b) => b.text ?? "").join(" ").replace(/\s+/g, " ").trim();
    if ((promptId && o.promptId === promptId) || (!promptId && head && t.startsWith(head))) pick = blocks;
  }
  const out = [];
  for (const b of (pick ?? []).slice(0, MAX_IMGS)) {
    if (b.source.data.length > MAX_IMG_BYTES * 1.4) continue;
    const p = saveImage(Buffer.from(b.source.data, "base64"), root, now);
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}
// Prompt ids in a PO's file whose "me" line holds an "[Image #N]" placeholder that has no {kind:"img"} line yet (newest 3), with the prompt text.
function pendingImagePids(file) {
  let text = "";
  try { text = readTail(file); } catch { return []; }
  const asked = new Map();
  const got = new Set();
  for (const ln of text.split("\n")) {
    let o;
    try { o = JSON.parse(ln); } catch { continue; }
    if (!o || typeof o.pid !== "string" || !o.pid) continue;
    if (o.kind === "img") got.add(o.pid);
    else if (o.kind === "me" && typeof o.text === "string" && /\[Image #\d+\]/.test(o.text)) asked.set(o.pid, o.text);
  }
  return [...asked].filter(([pid]) => !got.has(pid)).slice(-3).map(([pid, text]) => ({ pid, text }));
}

// What the PO hook appends for one hook event (`payload` = the hook's stdin JSON), or null when there is nothing to write:
//   Stop (the PO's final reply, `last_assistant_message`; not when a Stop hook keeps the turn going) -> {ts, kind:"say", text, src:"hook", pid}
//   UserPromptSubmit (what was typed or pasted) -> {ts, kind:"me", text, src:"hook", pid}
// `pid` is the prompt id that pairs a prompt with its reply. Control and bidi characters are dropped; a text longer than MAX_PO_TEXT ends
// in "…" (the desk shows at most that much). A prompt that is a harness message (<task-notification>, <system-reminder>, <agent-message>, ...) is skipped.
// #366: parsePoLines applies the same test to `me` lines, so a frame recorded before this rule existed is hidden too.
const HARNESS_PROMPT = /^(?:<[\\/]{0,2}pasted_content\b[^<>\n]*>\s*)?<(system-reminder|task-notification|agent-message|command-name|command-message|command-args|local-command-stdout|local-command-stderr|user-prompt-submit-hook|bash-input|bash-stdout|bash-stderr)[\s>]/i;
function hookLine(payload, now = Date.now()) {
  const ev = payload?.hook_event_name;
  const stop = ev === "Stop";
  if (!stop && ev !== "UserPromptSubmit") return null;
  if (stop && payload.stop_hook_active) return null;
  let text = cleanText(stop ? payload.last_assistant_message : payload.prompt).trim();
  if (!text || (!stop && HARNESS_PROMPT.test(text))) return null;
  if (text.length > MAX_PO_TEXT) text = cutHead(text, MAX_PO_TEXT - 1) + "…";
  return { ts: new Date(Number(now) || Date.now()).toISOString(), kind: stop ? "say" : "me", text, src: "hook", pid: typeof payload.prompt_id === "string" ? payload.prompt_id.slice(0, 80) : "", ...(typeof payload.session_id === "string" && payload.session_id ? { sid: payload.session_id.slice(0, 80) } : {}) }; // sid: the Claude session id, only when the payload has one (#192: a new one marks a new session in the room)
}

// The file of one PO's lines, or null when `id` is not a valid PO id (so a label can never reach outside the folder).
const poFile = (dir, id) => (cleanPoId(id) ? path.join(dir, NAMES.hubDir, `${cleanPoId(id)}.jsonl`) : null);

// Every PO's lines: {<po id>: [lines]}. A missing folder, an unreadable or empty file, or a file not named <valid id>.jsonl is no replies.
function readPo(dir = inboxDir(), reacts = null) { // #237: `reacts`, when given, is filled with {<po id>: [react lines]} from the same read
  const out = {};
  let names = [];
  try { names = fs.readdirSync(path.join(dir, NAMES.hubDir)); } catch { return out; }
  for (const n of names) {
    const id = n.endsWith(".jsonl") ? n.slice(0, -6) : "";
    const file = poFile(dir, id);
    if (!file) continue;
    try {
      const text = readTail(file);
      const lines = parsePoLines(text, NAMES.preset === "coordinator" ? hubRepo(dir, id) : "");
      if (lines.length) out[id] = lines;
      if (reacts) { const r = parsePoReacts(text); if (r.length) reacts[id] = r; }
    } catch {}
  }
  return out;
}

// ---- #90 solo mode: a plain Claude terminal (no PO, no leader) is a room of its own. The hook writes its lines to <inbox dir>/solo/<terminal id>.jsonl
// (same line shape as a PO file) only while the flag file <inbox dir>/solo.on exists. It is off by default: every Claude terminal's prompts would be
// saved. The "none" preset of profile.cjs (no agent or hub name is recognized, #124) is the profile a solo desk starts from. The desk's "혼자 모드 켜기" button and `install.cjs hook --solo` both set the flag (setSolo); nothing here changes what the desk shows yet.
const SOLO_DIR = "solo", SOLO_FLAG = "solo.on";
// The file of one terminal's solo lines, or null when `id` is not a safe file name (an id can never reach outside the folder).
const soloFile = (dir, id) => (SAFE_ID.test(String(id ?? "")) ? path.join(dir, SOLO_DIR, `${id}.jsonl`) : null);
function soloEnabled(dir = inboxDir()) { try { return fs.statSync(path.join(dir, SOLO_FLAG)).isFile(); } catch { return false; } }
// Turns the recording on or off (the flag file, 0600). Returns whether it is on afterwards; throws when the folder cannot be written.
function setSolo(dir, on) {
  const file = path.join(dir, SOLO_FLAG);
  if (on) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!soloEnabled(dir)) fs.writeFileSync(file, `${new Date().toISOString()}\n`, { mode: 0o600 });
  } else {
    try { fs.unlinkSync(file); } catch (e) { if (e?.code !== "ENOENT") throw e; }
  }
  return soloEnabled(dir);
}
// Every solo terminal's lines: {<terminal id>: [lines]} (as readPo); empty while the recording is off or the folder is missing.
function readSolo(dir = inboxDir()) {
  const out = {};
  let names = [];
  try { names = fs.readdirSync(path.join(dir, SOLO_DIR)); } catch { return out; }
  for (const n of names) {
    const id = n.endsWith(".jsonl") ? n.slice(0, -6) : "";
    const file = soloFile(dir, id);
    if (!file) continue;
    try { const lines = parsePoLines(readTail(file)); if (lines.length) out[id] = lines; } catch {}
  }
  return out;
}

// ---- What the person sent from the phone (docs/inbox-contract.md §2): the phone bridge appends one record per line to remote/sent.jsonl, the
// desk only reads it (never writes it, never puts it in the shared chat store; remoteMine turns it into read-only "me" records at render time).
// Bad lines are skipped, a repeated id keeps its first record, and only the last REMOTE_SENT_MAX records are kept.
const REMOTE_SENT_DIR = "remote", REMOTE_SENT_FILE = "sent.jsonl", REMOTE_SENT_MAX = 100, REMOTE_SENT_TEXT = 4000;
const REMOTE_SENT_ID = /^r-[A-Za-z0-9._-]{1,62}$/;
const REMOTE_SENT_KINDS = ["chat", "answer", "verify", "choice"];
function remoteSentRecord(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  if (o.v !== undefined && o.v !== 1) return null;
  const id = typeof o.id === "string" && REMOTE_SENT_ID.test(o.id) ? o.id : "";
  const ms = Number(o.ms);
  if (!id || typeof o.ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
  const ts = typeof o.ts === "string" && Number.isFinite(Date.parse(o.ts)) ? o.ts : new Date(ms).toISOString();
  const line = typeof o.line === "string" ? cutHead(cleanText(o.line).trim(), REMOTE_SENT_TEXT) : "";
  const text = (typeof o.text === "string" ? cutHead(cleanText(o.text).trim(), REMOTE_SENT_TEXT) : "") || line;
  if (!text) return null;
  const to = o.to === undefined || o.to === "" ? "" : typeof o.to === "string" && isAgentName(o.to) ? o.to : null;
  const po = o.po === undefined || o.po === "" ? "" : typeof o.po === "string" ? cleanPoId(o.po) || null : null;
  if (to === null || po === null || (!to && !po)) return null;
  const kind = o.kind === undefined ? "chat" : o.kind;
  if (!REMOTE_SENT_KINDS.includes(kind)) return null;
  const rq = PO_CTX_RE.exec(line)?.[1] ?? ""; // #324: a reply in a 코디네이터 bubble's thread: the quote of its context line (msgThreads puts it in that bubble's thread)
  return { id, ts, ms, text, line: line || text, to, po, kind, ...(o.direct === true ? { direct: true } : {}), ...(rq ? { rq } : {}), src: "phone" };
}
function readRemoteSent(dir = inboxDir()) {
  let raw = "";
  try { raw = readTail(path.join(dir, REMOTE_SENT_DIR, REMOTE_SENT_FILE)); } catch { return []; }
  const out = [], seen = new Set();
  for (const l of String(raw ?? "").split("\n")) {
    if (!l.trim()) continue;
    let r = null;
    try { r = remoteSentRecord(JSON.parse(l)); } catch {}
    if (!r || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out.slice(-REMOTE_SENT_MAX);
}
// #324: what the person read on the phone: the bridge writes remote/seen.json ({"ch:<channel id>" | "ag:<leader>": ms}, tmp + rename); the desk only reads
// it (never writes it, never copies it into its own marks) and lays it over its own marks at render time (phoneSeen, seenMax: the newer wins).
const REMOTE_SEEN_FILE = "seen.json", REMOTE_SEEN_MAX = 500;
const REMOTE_SEEN_K = /^(ch|ag):([A-Za-z0-9._-]{1,64})$/;
// #324 mute (Slack's 알림 끄기): mute.json {v:1, channels: [channel id], leads: [leader name]} in the inbox folder, shared with the phone (the bridge
// reads it before each push and writes it for the phone's {t:"mute"}). A muted channel or leader sends no push; both apps dim it with a crossed bell.
const MUTE_FILE = "mute.json", MUTE_MAX = 200, MUTE_CH = /^[a-z0-9-]{1,40}$/, MUTE_LEAD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
function readMute(dir = inboxDir()) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, MUTE_FILE), "utf8"));
    const ids = (a, re) => [...new Set((Array.isArray(a) ? a : []).map(String).filter((x) => re.test(x)))].slice(0, MUTE_MAX);
    return { channels: ids(raw?.channels, MUTE_CH), leads: ids(raw?.leads, MUTE_LEAD) };
  } catch { return { channels: [], leads: [] }; }
}
// One mute on or off (kind "channel" | "lead"); the new list, or null when the kind or the id is not valid or the write failed.
function writeMute(dir, kind, id, on) {
  const key = kind === "channel" ? "channels" : kind === "lead" ? "leads" : "";
  if (!key || !(key === "channels" ? MUTE_CH : MUTE_LEAD).test(String(id ?? ""))) return null;
  const m = readMute(dir), set = new Set(m[key]);
  if (on) set.add(String(id)); else set.delete(String(id));
  m[key] = [...set].slice(0, MUTE_MAX);
  const f = path.join(dir, MUTE_FILE), tmp = `${f}.${process.pid}.tmp`;
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(tmp, JSON.stringify({ v: 1, ...m }), { mode: 0o600 }); fs.renameSync(tmp, f); return m; } catch { return null; }
}
function readRemoteSeen(dir = inboxDir()) {
  let o = null;
  try { o = JSON.parse(fs.readFileSync(path.join(dir, REMOTE_SENT_DIR, REMOTE_SEEN_FILE), "utf8")); } catch { return {}; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return {};
  const out = {};
  for (const [k, v] of Object.entries(o).slice(0, REMOTE_SEEN_MAX)) if (REMOTE_SEEN_K.test(k) && typeof v === "number" && Number.isFinite(v) && v > 0) out[k] = Math.floor(v);
  return out;
}
// #289: the person's reactions set on the phone (docs/inbox-contract.md §2): the bridge appends SET ops {v:1, id, ms, k: rxKey, e: emoji of REACT_SET,
// on, src:"phone"} to remote/react.jsonl (cut to its newer half past 256 KB, hence the tail); the desk only reads it and applies the ops to REACT_KEY
// (main.js phoneReacts, reactApplyPhone). Bad lines are skipped, a repeated id keeps its first op; sorted by ms, the last REMOTE_REACT_MAX are kept.
const REMOTE_REACT_FILE = "react.jsonl", REMOTE_REACT_MAX = 400;
function remoteReactOp(o) {
  if (!o || typeof o !== "object" || Array.isArray(o) || (o.v !== undefined && o.v !== 1)) return null;
  const id = typeof o.id === "string" && o.id.length <= 64 ? o.id : "";
  if (!id || typeof o.ms !== "number" || !Number.isFinite(o.ms) || o.ms <= 0) return null;
  if (typeof o.k !== "string" || !o.k || o.k.length > 80 || !REACT_SET.includes(o.e) || typeof o.on !== "boolean") return null;
  return { id, ms: o.ms, k: o.k, e: o.e, on: o.on };
}
function readRemoteReact(dir = inboxDir()) {
  let raw = "";
  try { raw = readTail(path.join(dir, REMOTE_SENT_DIR, REMOTE_REACT_FILE)); } catch { return []; }
  const out = [], seen = new Set();
  for (const l of String(raw ?? "").split("\n")) {
    if (!l.trim()) continue;
    let r = null;
    try { r = remoteReactOp(JSON.parse(l)); } catch {}
    if (!r || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out.sort((a, b) => a.ms - b.ms).slice(-REMOTE_REACT_MAX);
}

// #324: desk actions the person started on the phone (channel add / edit / archive / delete, 코디네이터 켜기, 코디네이터 새로 시작, Claude 새로 시작, 원격 연결):
// the bridge appends ops {v:1, id, ms strictly increasing, kind, ch?, name?, desc?, space?, on?} to remote/act.jsonl; the desk runs the ones newer than
// its mark (main.js phoneActs) through its own flows, and writes what came of each to its shared store (ACT_DONE_KEY) for the bridge to tell the phone.
const REMOTE_ACT_FILE = "act.jsonl", REMOTE_ACT_MAX = 100, ACT_ID = /^[A-Za-z0-9._-]{1,64}$/;
const ACT_KINDS = ["ch-add", "ch-edit", "ch-arch", "ch-del", "ch-stop", "med-on", "med-restart", "claude-restart", "remote-on", "tpl", "sp-add", "sp-folder", "lead-leave", "lead-back"];
// #362: a space folder from the phone: an absolute path ("~" or "~/..." is the desk's home), no control characters, at most 1024 characters. "" when not one.
const SP_FOLDER_MAX = 1024;
function spFolderText(x) {
  const f = typeof x === "string" ? x.trim() : "";
  if (!f || f.length > SP_FOLDER_MAX || /[\x00-\x1f\x7f]/.test(f) || !/^(\/|~(\/|$)|[A-Za-z]:[\\/])/.test(f)) return "";
  return f;
}
function remoteActOp(o) {
  if (!o || typeof o !== "object" || Array.isArray(o) || (o.v !== undefined && o.v !== 1)) return null;
  const id = typeof o.id === "string" && o.id.length <= 64 ? o.id : "";
  if (!id || typeof o.ms !== "number" || !Number.isFinite(o.ms) || o.ms <= 0 || !ACT_KINDS.includes(o.kind)) return null;
  const str = (x, max) => (typeof x === "string" && x.length <= max ? x : null);
  const out = { id, ms: o.ms, kind: o.kind };
  if (o.kind === "ch-add") {
    const name = str(o.name, 80), space = o.space == null || o.space === "" ? "" : str(o.space, 64);
    if (!name || !name.trim() || space === null) return null;
    return { ...out, name, ...(space ? { space } : {}) };
  }
  if (o.kind === "sp-add" || o.kind === "sp-folder") { // #362 새 스페이스 (a folder, a name or none) / 스페이스 폴더 바꾸기 (on: close the old space when no agent works there)
    const folder = spFolderText(o.folder);
    if (!folder) return null;
    if (o.kind === "sp-add") {
      const name = o.name == null || o.name === "" ? "" : str(o.name, 80);
      if (name === null) return null;
      return { ...out, folder, ...(name.trim() ? { name: name.trim() } : {}) };
    }
    if (typeof o.space !== "string" || !ACT_ID.test(o.space) || typeof o.on !== "boolean") return null;
    return { ...out, space: o.space, folder, on: o.on };
  }
  if (o.kind === "lead-leave" || o.kind === "lead-back") return typeof o.name === "string" && SAFE_ID.test(o.name) && isAgentName(o.name) ? { ...out, name: o.name } : null; // #421 세션 나가기 / 되돌리기
  if (typeof o.ch !== "string" || !ACT_ID.test(o.ch)) return null;
  out.ch = o.ch;
  if (o.kind === "ch-edit") {
    const name = str(o.name, 80), desc = str(o.desc ?? "", 300);
    if (!name || !name.trim() || desc === null) return null;
    return { ...out, name, desc };
  }
  if (o.kind === "ch-arch") { if (typeof o.on !== "boolean") return null; return { ...out, on: o.on }; }
  if (o.kind === "tpl") { // #324 "@<template> <task>" sent in a channel on the phone
    const tpl = str(o.tpl, 64), task = str(o.task, 4000);
    if (!tpl || !/^[^\s@]+$/.test(tpl) || !task || !task.trim()) return null;
    return { ...out, tpl, task };
  }
  return out;
}
// Which phone ops the desk runs now: those newer than its mark (an op older than staleMs is answered as too old instead). mark null = the desk never took any:
// it starts at the newest op and runs none (an op sent while no desk of this version ran is not run hours later). Pure.
function remoteActPick(ops, mark, now, staleMs = 5 * 60 * 1000) {
  const list = Array.isArray(ops) ? ops : [];
  const top = list.length ? list[list.length - 1].ms : 0;
  if (mark === null || mark === undefined || !Number.isFinite(Number(mark))) return { mark: top, run: [], stale: [] };
  const fresh = list.filter((o) => o.ms > Number(mark));
  return { mark: fresh.length ? fresh[fresh.length - 1].ms : Number(mark), run: fresh.filter((o) => now - o.ms <= staleMs), stale: fresh.filter((o) => now - o.ms > staleMs) };
}
// Whether a watch batch on the remote folder touched act.jsonl (a batch holding the folder itself means anything there may have moved). Pure.
function phoneActTouched(paths, dir) {
  const root = String(dir ?? "").replace(/[\\/]+$/, "");
  return Array.isArray(paths) && paths.some((p) => { const s = String(p ?? "").replace(/[\\/]+$/, ""); return (root && s === root) || /(^|[\\/])act\.jsonl$/.test(s); });
}
function readRemoteAct(dir = inboxDir()) {
  let raw = "";
  try { raw = readTail(path.join(dir, REMOTE_SENT_DIR, REMOTE_ACT_FILE)); } catch { return []; }
  const out = [], seen = new Set();
  for (const l of String(raw ?? "").split("\n")) {
    if (!l.trim()) continue;
    let r = null;
    try { r = remoteActOp(JSON.parse(l)); } catch {}
    if (!r || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out.sort((a, b) => a.ms - b.ms).slice(-REMOTE_ACT_MAX);
}

// ---- What a PO's current session cost. An API-equivalent estimate (tokens x list price), never the subscription bill: the person uses it
// to judge when a PO has grown expensive enough to restart. The hook records which transcript a PO is on (po-session/<po id>.json, written on
// every prompt and reply, so a /clear is followed by the next event); the numbers are summed here from the usage of that transcript and of
// its sub-agent transcripts (<transcript minus .jsonl>/subagents/*.jsonl). Only the `id`, `model` and `usage` fields of a line are used.
//
// PRICE TABLE: the one place the prices live. USD per million tokens: [input, 5m cache write, 1h cache write, cache read, output].
// Source: https://platform.claude.com/docs/en/about-claude/pricing  (checked 2026-11-25). A model id that is not listed is "$?", never a guess:
// add a row when a model ships. Dated ids (-20250929), "[1m]" and "-latest" suffixes are dropped before the lookup (modelKey).
//
// USD->KRW RATE: also only here, a fixed value (the desk never fetches a rate). Source: Bank of Korea ECOS, statistic 731Y001 "원/미국달러(매매기준율)",
// https://ecos.bok.or.kr/api/StatisticSearch/sample/json/kr/1/10/731Y001/D/20261115/20261125/0000001  -> TIME 20261125 = 1343.6 (the Seoul Money
// Brokerage page smbs.biz could not be read that day). poCosts puts both on every cost it returns (rate, rateNote) so the copied costLine block
// below has no number of its own. To update: change the rate, the date in the note and this comment together.
const COST_KRW_RATE = 1343.6;
const COST_KRW_NOTE = "한국은행 ECOS 매매기준율, 2026-11-25 기준 고정값";
const COST_PRICES = {
  "claude-fable-5-2": [8, 10, 16, 0.2, 40], "claude-mythos-5-2": [8, 10, 16, 0.2, 40],
  "claude-fable-5-1": [10, 12.5, 20, 0.25, 50], "claude-mythos-5-1": [10, 12.5, 20, 0.25, 50],
  "claude-fable-5": [10, 12.5, 20, 1, 50], "claude-mythos-5": [10, 12.5, 20, 1, 50],
  "claude-opus-5-5": [4, 5, 8, 0.2, 20],
  "claude-opus-5": [5, 6.25, 10, 0.5, 25], "claude-opus-4-8": [5, 6.25, 10, 0.5, 25], "claude-opus-4-7": [5, 6.25, 10, 0.5, 25],
  "claude-opus-4-6": [5, 6.25, 10, 0.5, 25], "claude-opus-4-5": [5, 6.25, 10, 0.5, 25],
  "claude-opus-4-1": [15, 18.75, 30, 1.5, 75], "claude-opus-4": [15, 18.75, 30, 1.5, 75],
  "claude-sonnet-5-5": [2, 2.5, 4, 0.1, 10], "claude-sonnet-5": [2, 2.5, 4, 0.2, 10],
  "claude-sonnet-4-6": [3, 3.75, 6, 0.3, 15], "claude-sonnet-4-5": [3, 3.75, 6, 0.3, 15], "claude-sonnet-4": [3, 3.75, 6, 0.3, 15],
  "claude-haiku-5-5": [0.1, 0.125, 0.2, 0.01, 0.5], // prompts up to 100,000 tokens; a longer prompt uses COST_BIG_PROMPT
  "claude-haiku-4-5": [1, 1.25, 2, 0.1, 5],
};
// A request whose prompt (input + cache read + cache write tokens) is over `over` tokens is priced with `p` instead.
const COST_BIG_PROMPT = { "claude-haiku-5-5": { over: 100000, p: [0.5, 0.625, 1, 0.05, 2.5] } };
const COST_READ_MAX = 8 << 20; // at most this many new bytes of one transcript are read per call (a bigger backlog is caught up on the next calls)
const COST_BUDGET = 16 << 20; // ... and at most this many over all the transcripts of one call
const COST_IDS = 400; // message ids remembered per transcript for the streaming de-duplication (duplicates sit next to each other)
const COST_FILES = 60; // transcripts (main + sub-agents) summed per PO
const COST_CACHE = "po-cost-cache.json"; // {files:{<transcript path>:{off, sum, ids, unk}}}: where each transcript was read up to, so a call reads only what is new
const PO_SESSION_DIR = "po-session"; // ~/.herdr-inbox/po-session/<po id>.json = {sid, path, at}: the transcript a PO's session writes

const modelKey = (m) => String(m ?? "").trim().toLowerCase().replace(/\[[^\]]*\]$/, "").replace(/-latest$/, "").replace(/-\d{8}$/, "");
const tokenN = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
// [input, output, cache read, 5m cache write, 1h cache write] tokens of a message.usage, or null when it is not an object. The cache write
// split comes from usage.cache_creation; what it does not account for (or all of it, when there is no split) is priced as a 5m write.
function costTokens(u) {
  if (!u || typeof u !== "object") return null;
  const cc = u.cache_creation && typeof u.cache_creation === "object" ? u.cache_creation : null;
  const total = tokenN(u.cache_creation_input_tokens);
  const w1 = cc ? tokenN(cc.ephemeral_1h_input_tokens) : 0;
  let w5 = cc ? tokenN(cc.ephemeral_5m_input_tokens) : 0;
  if (w5 + w1 < total) w5 = total - w1;
  return [tokenN(u.input_tokens), tokenN(u.output_tokens), tokenN(u.cache_read_input_tokens), w5, w1];
}
// USD of one message of `model` with tokens `v` (costTokens), or null when the model is not in the price table.
function costUsd(model, v) {
  const k = modelKey(model);
  const base = COST_PRICES[k];
  if (!base) return null;
  const big = COST_BIG_PROMPT[k];
  const p = big && v[0] + v[2] + v[3] + v[4] > big.over ? big.p : base;
  return (v[0] * p[0] + v[3] * p[1] + v[4] * p[2] + v[2] * p[3] + v[1] * p[4]) / 1e6;
}
// Folds the lines of a transcript text into `st` ({sum, ids, unk}). A streamed reply is written as several lines with the same message.id
// whose usage can grow, so each id counts once with the largest value seen per field. Lines without usage (or with all-zero usage, like
// the harness's own messages) cost nothing; a model that is not in the table adds nothing to the sum and is listed in `unk`.
function costFold(st, text) {
  for (const line of String(text ?? "").split("\n")) {
    if (!line.includes('"usage"')) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    const m = o?.message;
    if (!m || typeof m !== "object") continue;
    const v = costTokens(m.usage);
    if (!v || !v.some((x) => x > 0)) continue;
    const id = typeof m.id === "string" ? m.id.slice(0, 80) : "";
    const prev = id ? st.ids[id] : null;
    const model = (typeof m.model === "string" && m.model) || prev?.m || "";
    const merged = prev ? v.map((x, i) => Math.max(x, prev.v[i])) : v;
    const before = prev ? costUsd(prev.m, prev.v) ?? 0 : 0;
    const now = costUsd(model, merged);
    if (now === null) { const k = modelKey(model) || "?"; if (!st.unk.includes(k) && st.unk.length < 5) st.unk.push(k); }
    st.sum += (now ?? 0) - before;
    if (id) { delete st.ids[id]; st.ids[id] = { m: model, v: merged }; } // re-added last: the oldest ids are the ones dropped by the cap
  }
  const keys = Object.keys(st.ids);
  for (const k of keys.slice(0, Math.max(0, keys.length - COST_IDS))) delete st.ids[k];
  return st;
}
const costFresh = () => ({ off: 0, sum: 0, ids: {}, unk: [] });
// Reads what is new in `file` since `ent.off` (a file that shrank starts over) and folds it into `ent`, within `budget` bytes. Only whole
// lines are consumed: a half-written last line waits for the next call. Returns {ent, used, partial} (partial: more is left to read), or
// null when the file cannot be read.
function costRead(file, ent, budget = COST_READ_MAX) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return null; }
  try {
    const size = fs.fstatSync(fd).size;
    const st = ent && Number.isFinite(ent.off) && ent.off <= size && ent.ids && Array.isArray(ent.unk) ? ent : costFresh();
    const cap = Math.max(0, Math.min(COST_READ_MAX, budget));
    const left = size - st.off;
    const want = Math.min(left, cap);
    let used = 0;
    if (want > 0) {
      const buf = Buffer.alloc(want);
      const got = fs.readSync(fd, buf, 0, want, st.off);
      used = got;
      const end = buf.subarray(0, got).lastIndexOf(10);
      if (end >= 0) { costFold(st, buf.toString("utf8", 0, end + 1)); st.off += end + 1; }
      else if (got >= COST_READ_MAX) st.off += got; // one line longer than the whole window: skipped, never re-read
    }
    return { ent: st, used, partial: left > cap };
  } catch { return null; } finally { try { fs.closeSync(fd); } catch {} }
}
// The sub-agent transcripts of a main transcript path: <path minus .jsonl>/subagents/*.jsonl (sorted, at most COST_FILES - 1).
function subagentFiles(main) {
  const dir = String(main).replace(/\.jsonl$/, "") + path.sep + "subagents";
  try { return fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl")).sort().slice(0, COST_FILES - 1).map((n) => path.join(dir, n)); } catch { return []; }
}
const poSessionFile = (dir, id) => (cleanPoId(id) ? path.join(dir, PO_SESSION_DIR, `${cleanPoId(id)}.json`) : null);
// What the hook knows of a PO's session: {sid, path[, kind, model]} from a hook payload, or null (no usable transcript path -> nothing is recorded).
// Same rule as session.cjs recordOf: kind / model only for a non-Claude session, whose transcript the desk does not parse (no cost, no model read).
function sessionRecord(payload) {
  const r = require("./session.cjs").recordOf(payload);
  if (!r) return null;
  const { path: p, sid, ...rest } = r;
  return p ? { sid, path: p, ...rest } : { sid, ...rest };
}
const claudeRec = (rec) => !rec?.kind;
// Writes the session record of PO `id` unless it is already the same (the hook runs on every prompt and reply). Returns true when written.
function writePoSession(dir, id, payload, now = Date.now()) {
  const file = poSessionFile(dir, id);
  const rec = sessionRecord(payload);
  if (!file || !rec) return false;
  try { const old = JSON.parse(fs.readFileSync(file, "utf8")); if (old?.path === rec.path && old?.sid === rec.sid && old?.kind === rec.kind && old?.model === rec.model) return false; } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ ...rec, at: new Date(Number(now) || Date.now()).toISOString() }), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return true;
}
function readPoSession(dir, id) {
  const file = poSessionFile(dir, id);
  if (!file) return null;
  try { const o = JSON.parse(fs.readFileSync(file, "utf8")); return sessionRecord({ transcript_path: o?.path, session_id: o?.sid, agent_kind: o?.kind, model: o?.model }); } catch { return null; }
}
// ---- #194: the model a session really runs on, as one small badge ("Opus 5.5 · medium"). Read from the last assistant line of the session's transcript
// (message.model + the line's effort), so it updates after a reply; nothing is guessed: no record or no reply yet = no badge. The mods cannot require this file, so
// collect() hands main.js the finished strings (models: by terminal address, poModels: by PO id) and main.js only renders them.
const MODEL_TAIL = 64 * 1024; // the tail read first (an assistant line is almost always inside it)
const MODEL_TAIL_MAX = 1024 * 1024; // widened up to this only when no assistant line was found (one huge line can fill a small tail)
const MODEL_MAX_AGE_MS = 7 * 86400000; // a transcript untouched this long is not a running session
const MODEL_MAX = 40; // at most this many sessions are read per collect
const MODEL_CACHE = new Map(); // transcript path -> {size, mtime, val}: a long-lived process re-reads only a transcript that changed
// "claude-sonnet-5-5" -> "Sonnet 5.5", "claude-opus-4-1-20250805" -> "Opus 4.1", "claude-3-5-sonnet-20241022" -> "Sonnet 3.5". Both id orders; the dated suffix,
// "[1m]" and "-latest" are dropped; an id that matches neither falls back to itself without "claude-"; "" for nothing usable (also "<synthetic>").
function modelName(id) {
  const raw = (typeof id === "string" ? id : "").trim().toLowerCase().replace(/\[[^\]]*\]$/, "").replace(/-latest$/, "").replace(/-\d{8}$/, "");
  if (!raw || raw.startsWith("<") || raw.length > 80) return "";
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  let m = raw.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/); // claude-<family>-<major>[-<minor>]
  if (m) return `${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
  m = raw.match(/^claude-(\d+)(?:-(\d{1,2}))?-([a-z]+)$/); // claude-<major>[-<minor>]-<family>
  if (m) return `${cap(m[3])} ${m[1]}${m[2] ? `.${m[2]}` : ""}`;
  return raw.replace(/^claude-/, "");
}
// "Opus 5.5 · medium", "Opus 5.5" when the effort is unknown, "" when there is no model.
function modelBadge(model, effort) {
  const name = modelName(model);
  const eff = /^[a-z]{2,10}$/.test(String(effort ?? "").trim().toLowerCase()) ? String(effort).trim().toLowerCase() : "";
  return name ? (eff ? `${name} · ${eff}` : name) : "";
}
// {model, effort} of the LAST main-thread assistant line (or Codex turn_context) of the transcript text (subagent lines are separate files, a sidechain line is skipped), or empties.
function modelOf(text) {
  const lines = String(text ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"model"') || !(line.includes('"assistant"') || line.includes('"turn_context"'))) continue;
    try {
      const o = JSON.parse(line);
      if (o?.type === "turn_context") { // a Codex rollout: each turn starts with its model and reasoning effort
        const p = o.payload;
        if (typeof p?.model === "string" && modelName(p.model)) return { model: p.model, effort: typeof p.effort === "string" ? p.effort : "" };
        continue;
      }
      const model = o?.message?.model;
      if (o?.type !== "assistant" || o.isSidechain === true || typeof model !== "string" || !modelName(model)) continue;
      const effort = typeof o.effort === "string" ? o.effort : typeof o.perTurnEffort === "string" ? o.perTurnEffort : "";
      return { model, effort };
    } catch {}
  }
  return { model: "", effort: "" };
}
// The same for a transcript file: the last 64 KiB, widened up to 1 MiB only when no assistant line is in it. Any failure is {model:"", effort:""}.
function readModel(file) {
  const none = { model: "", effort: "" };
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd);
    const hit = MODEL_CACHE.get(file);
    if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.val;
    let val = none;
    for (let len = MODEL_TAIL; ; len *= 4) {
      const n = Math.min(st.size, Math.min(len, MODEL_TAIL_MAX));
      const buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, st.size - n);
      let text = buf.toString("utf8");
      if (st.size > n) text = text.slice(text.indexOf("\n") + 1); // drop the cut first line
      val = modelOf(text);
      if (val.model || n >= st.size || n >= MODEL_TAIL_MAX) break;
    }
    if (MODEL_CACHE.size > 200) MODEL_CACHE.clear();
    MODEL_CACHE.set(file, { size: st.size, mtime: st.mtimeMs, val });
    return val;
  } catch { return none; } finally { try { if (fd !== undefined) fs.closeSync(fd); } catch {} }
}
// The badge of one transcript file only when it was written within 7 days of `now`.
function fileBadge(file, now) {
  try {
    if (now - fs.statSync(file).mtimeMs > MODEL_MAX_AGE_MS) return "";
    const r = readModel(file);
    return modelBadge(r.model, r.effort);
  } catch { return ""; }
}
// {models, poModels}: models = {<terminal address>: badge} from the session records the hook writes (session.cjs), poModels = {<po id>: badge} from the
// PO session records. A session with no reply yet, a missing transcript or a record older than 7 days has no entry.
// A Codex session's badge is the last turn_context of its rollout (model · effort), else the model its hook payload named (rec.model);
// other non-Claude sessions only show rec.model. Records come newest first (session.readAll), so the MODEL_MAX cap keeps the live sessions.
function recBadge(rec, now) {
  if (claudeRec(rec)) return fileBadge(rec.path, now);
  const own = rec.kind === "codex" && rec.path ? fileBadge(rec.path, now) : "";
  return own || modelBadge(rec.model, "");
}
function collectModels(dir = inboxDir(), now = Date.now()) {
  const models = {}, poModels = {};
  let left = MODEL_MAX;
  try {
    for (const [id, rec] of Object.entries(require("./session.cjs").readAll(dir, now))) {
      if (left <= 0) break;
      const b = recBadge(rec, now);
      if (b) { models[id] = b; left--; }
    }
  } catch {}
  try {
    for (const n of require("./session.cjs").newestFirst(path.join(dir, PO_SESSION_DIR), now, Infinity).slice(0, MODEL_MAX)) {
      const id = n.slice(0, -5);
      const rec = id ? readPoSession(dir, id) : null;
      const b = rec ? recBadge(rec, now) : "";
      if (b) poModels[id] = b;
    }
  } catch {}
  return { models, poModels };
}
// #200: a Claude session opened before the hook ran has no session record (so no badge) until its first prompt or reply. Finds the live claude-code terminals that have
// no record, asks `hc get` for each one's claude process and seeds the record from that process's Claude session file (session.cjs seedSession). `hcRun(args)` -> {code, stdout}.
// At most SEED_MAX terminals per call. Returns {seeded, checked}; nothing to do (or no hc) is {0, 0}; never throws.
const SEED_MAX = 20;
function seedSessions(dir = inboxDir(), hcRun, { home, now } = {}) {
  const out = { seeded: 0, checked: 0 };
  try {
    const S = require("./session.cjs");
    const r = hcRun(["ls", "--json"]);
    if (!r || Number(r.code) !== 0) return out;
    const known = S.readAll(dir, now);
    const list = JSON.parse(String(r.stdout ?? ""))?.terminals;
    for (const t of Array.isArray(list) ? list : []) {
      if (out.checked >= SEED_MAX) break;
      const a = typeof t?.address === "string" ? t.address : "";
      if (!a || K().kindOfTerminal(t) !== "claude" || (t.state !== undefined && t.state !== "live") || known[a] || !S.sessionFile(dir, a)) continue; // seeding reads Claude's own session files
      out.checked++;
      const pid = termPid(hcRun(["get", a, "--json"]));
      if (pid && S.seedSession(a, pid, { home, dir, now })) out.seeded++;
    }
  } catch {}
  return out;
}
// #192: the folder a room's last session ran in: the first transcript line with an absolute `cwd` (lines that do not parse, such as a cut one, are skipped).
function transcriptCwd(text) {
  for (const line of String(text ?? "").split("\n")) {
    if (!line.includes('"cwd"')) continue;
    try { const c = JSON.parse(line)?.cwd; if (isAbsFolder(c) && !c.includes("\0")) return c; } catch {}
  }
  return "";
}
// {folder} for off room `id`: its last transcript's cwd, only if that is an existing directory (else {}). Reads the first 64 KiB only.
function roomFolder(dir, id) {
  try {
    const ses = readPoSession(dir, id);
    if (!ses?.path) return {};
    const fd = fs.openSync(ses.path, "r");
    let text = "";
    try { const buf = Buffer.alloc(65536); text = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, buf.length, 0)); } finally { fs.closeSync(fd); }
    const folder = transcriptCwd(text);
    return folder && fs.statSync(folder).isDirectory() ? { folder } : {};
  } catch { return {}; }
}
// {id: folder} for every PO with a session record whose last session's folder still exists (one helper call for all rooms).
function roomFolders(dir) {
  const out = {};
  let names = [];
  try { names = fs.readdirSync(path.join(dir, PO_SESSION_DIR)); } catch { return out; }
  for (const name of names) {
    const id = name.endsWith(".json") ? name.slice(0, -5) : "";
    const folder = id && cleanPoId(id) === id ? roomFolder(dir, id).folder : "";
    if (folder) out[id] = folder;
  }
  return out;
}
// {id: Claude config folder} of each PO's last session: the part of its transcript path before /projects/ (~/.claude or an account folder), so the desk can
// file an off channel under the account it last ran on.
function roomConfigDirs(dir) {
  const out = {};
  let names = [];
  try { names = fs.readdirSync(path.join(dir, PO_SESSION_DIR)); } catch { return out; }
  for (const name of names) {
    const id = name.endsWith(".json") ? name.slice(0, -5) : "";
    if (!id || cleanPoId(id) !== id) continue;
    const p = readPoSession(dir, id)?.path ?? "";
    const i = p.lastIndexOf(`${path.sep}projects${path.sep}`);
    if (i > 0) out[id] = p.slice(0, i);
  }
  return out;
}
// ---- #109: Remote Control stays on after the desk (or the whole Herdr app) restarts, because the PO's `claude` process keeps running in the terminal host. The desk
// writes a record <inbox dir>/po-remote/<po id>.json = {pid, start, sid, url, ms} when it SEES remote on, and a later start restores "on" from it only while the
// same process is still running (same pid AND same process start time: a restarted or resumed claude is a new process), the session is the same, and the transcript's
// newest `bridge-session` line is not the empty one a clean disconnect leaves (a non-empty line alone proves nothing: an exit or a resume leaves it behind).
const REMOTE_DIR = "po-remote";
const REMOTE_BRIDGE_MAX = 8 << 20; // the transcript's last 8 MiB are searched for the newest bridge-session line
const remoteRecFile = (dir, id) => (cleanPoId(id) ? path.join(dir, REMOTE_DIR, `${cleanPoId(id)}.json`) : null);
// When process `pid` started, as ps prints it in the C locale (the same string for the same process, whatever the user's language), or null: not running, ps
// failed, or Windows (no ps; there the restore is simply off and the screen stays the only source).
function procField(pid, field, platform, psRun) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 1 || platform === "win32") return null;
  try {
    const ps = psRun ?? ((x, f) => require("child_process").execFileSync("ps", ["-o", `${f}=`, "-p", String(x)], { timeout: 3000, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LC_ALL: "C", LANG: "C" } }).toString("utf8"));
    return String(ps(n, field)).trim() || null;
  } catch { return null; }
}
const procStart = (pid, platform = process.platform, psRun = null) => procField(pid, "lstart", platform, psRun);
// #257: claude was launched with --remote-control (the mediator launch flag): its bridge is on from the start, with no "on" screen line for the desk to have seen.
const procRemoteFlag = (pid, platform = process.platform, psRun = null) => /(^|\s)--remote-control(\s|=|$)/.test(procField(pid, "args", platform, psRun) ?? "");
// The newest bridge-session line of a transcript: "on" (it names a bridge session), "off" (empty id: a clean disconnect), "none" (no such line in the last 8 MiB).
function bridgeState(file, max = REMOTE_BRIDGE_MAX) {
  let fd = -1;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size, len = Math.min(size, max);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString("utf8").split("\n");
    if (size > len) lines.shift(); // the cut first line
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"bridge-session"')) continue;
      let o = null;
      try { o = JSON.parse(lines[i]); } catch { continue; }
      if (o?.type === "bridge-session") return typeof o.bridgeSessionId === "string" && o.bridgeSessionId ? "on" : "off";
    }
  } catch {} finally { if (fd >= 0) try { fs.closeSync(fd); } catch {} }
  return "none";
}
function readRemoteRec(dir, id) {
  const file = remoteRecFile(dir, id);
  if (!file) return null;
  try { const o = JSON.parse(fs.readFileSync(file, "utf8")); return o && o.on === true && Number.isInteger(o.pid) && typeof o.start === "string" && o.start ? o : null; } catch { return null; }
}
function clearRemote(dir, id) {
  const file = remoteRecFile(dir, id);
  if (!file) return false;
  try { fs.unlinkSync(file); return true; } catch { return false; }
}
// Records that PO `id`'s claude process `pid` has remote on (the desk saw it). Not written without a process start time (Windows, a dead pid) or when it is the same
// as the record already there. Returns true when written.
function markRemote(dir, id, pid, { url = "", now = Date.now(), psRun = null, platform = process.platform } = {}) {
  const file = remoteRecFile(dir, id);
  const start = procStart(pid, platform, psRun);
  if (!file || !start) return false;
  const ses = readPoSession(dir, id);
  const u = typeof url === "string" && /^https:\/\/claude\.ai\//.test(url) && url.length <= 500 ? url : "";
  const rec = { on: true, pid: Number(pid), start, sid: ses?.sid ?? "", url: u, ms: Number(now) || Date.now() };
  const old = readRemoteRec(dir, id);
  if (old && old.pid === rec.pid && old.start === rec.start && old.sid === rec.sid && (old.url ?? "") === rec.url) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return true;
}
// Is remote still on for PO `id` whose claude process is `pid`? {on, why, url}. A record backs it when: the same pid, the same process start time (a dead pid has none),
// the same session, and the transcript's newest bridge-session line is not the empty one. A record that fails is deleted (it can never be true again).
// #257: a /clear in the same process (same pid + start) keeps its bridge, so a new session whose transcript's newest bridge line is on refreshes the record instead of
// deleting it; and with no (or a failed) record, a process launched with --remote-control whose current transcript was written by it and shows the bridge on is on (and saved).
function checkRemote(dir, id, pid, { psRun = null, platform = process.platform, bridge = bridgeState } = {}) {
  const found = readPoSession(dir, id);
  const ses = found?.path ? found : null; // a path-less (non-Claude) record has no transcript to check
  const flagged = () => {
    const start = procStart(pid, platform, psRun);
    const began = Date.parse(start ?? "");
    if (!start || !ses || !Number.isFinite(began) || !procRemoteFlag(pid, platform, psRun)) return null;
    let mtime = 0;
    try { mtime = fs.statSync(ses.path).mtimeMs; } catch { return null; }
    if (mtime < began || bridge(ses.path) !== "on") return null; // an older process's transcript proves nothing about this one
    try { markRemote(dir, id, pid, { psRun, platform }); } catch {}
    return { on: true, why: "", url: "" };
  };
  const rec = readRemoteRec(dir, id);
  if (!rec) return flagged() ?? { on: false, why: "norecord", url: "" };
  const off = (why) => { clearRemote(dir, id); return flagged() ?? { on: false, why, url: "" }; };
  if (rec.pid !== Number(pid)) return off("pid");
  const start = procStart(pid, platform, psRun);
  if (!start) return off("dead");
  if (start !== rec.start) return off("start");
  if (rec.sid && !ses) return off("session"); // the session record the desk saw is gone: the transcript cannot be checked
  const url = typeof rec.url === "string" ? rec.url : "";
  if (rec.sid && ses?.sid && ses.sid !== rec.sid) {
    if (bridge(ses.path) !== "on") return off("session");
    try { markRemote(dir, id, pid, { url, psRun, platform }); } catch {} // the same process after a /clear: keep the record under the new sid
    return { on: true, why: "", url };
  }
  // Only a non-empty newest bridge line backs the record. "none" (no line at all, or none inside the 8 MiB tail read: a disconnect may be buried further back) is not enough.
  if (ses && bridge(ses.path) !== "on") return off("bridge");
  return { on: true, why: "", url };
}
// {<po id>: {usd, unknown:[model ids not in the table], sub:<sub-agent transcripts counted>, partial}} for every PO that has a session record
// whose transcript can be read. A PO without a record (it started before the hook recorded sessions) is simply absent: nothing is shown.
// `cacheDir` is where the read-position cache lives: the desk watches the inbox folder (and reloads on any change in it), so collect() keeps the
// cache outside it; it defaults to `dir` for callers that have no such folder.
function poCosts(dir = inboxDir(), cacheDir = dir) {
  const out = {};
  let names = [];
  try { names = fs.readdirSync(path.join(dir, PO_SESSION_DIR)); } catch { return out; }
  let cache = { files: {} };
  try { const c = JSON.parse(fs.readFileSync(path.join(cacheDir, COST_CACHE), "utf8")); if (c && typeof c.files === "object" && c.files) cache = { files: c.files }; } catch {}
  const next = { files: {} };
  let dirty = false;
  let budget = COST_BUDGET;
  for (const n of names) {
    const id = n.endsWith(".json") ? n.slice(0, -5) : "";
    const rec = readPoSession(dir, id);
    if (!rec || !claudeRec(rec)) continue;
    let usd = 0, sub = 0, any = false, partial = false;
    const unknown = [];
    for (const [i, f] of [rec.path, ...subagentFiles(rec.path)].entries()) {
      const r = costRead(f, cache.files[f], budget);
      if (!r) { if (i === 0) break; continue; }
      budget -= r.used;
      if (r.used > 0 || !cache.files[f]) dirty = true;
      next.files[f] = r.ent;
      if (i === 0) any = true; else sub++;
      usd += r.ent.sum;
      partial = partial || r.partial;
      for (const k of r.ent.unk) if (!unknown.includes(k)) unknown.push(k);
    }
    if (any) out[id] = { usd: Math.max(0, usd), unknown, sub, partial, rate: COST_KRW_RATE, rateNote: COST_KRW_NOTE };
  }
  if (Object.keys(next.files).length !== Object.keys(cache.files).length) dirty = true; // a transcript no PO is on any more is dropped
  if (dirty) {
    try {
      const file = path.join(cacheDir, COST_CACHE);
      fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {}
  }
  return out;
}

const SUB_THREADS_MAX = 60; // #492 only the newest coordinator subagent thread files (by file time) are read; SUB_ARCHIVE_DAYS moves the rest away
const SUB_ARCHIVE_DAYS = 2;
function newestSubs(dir, names, max = SUB_THREADS_MAX) {
  const subs = [], rest = [];
  for (const n of names) (subchat().isSubThread(n.slice(0, -6)) ? subs : rest).push(n);
  if (subs.length <= max) return names;
  const at = (n) => { try { return fs.statSync(path.join(dir, n)).mtimeMs; } catch { return 0; } };
  return [...rest, ...subs.map((n) => [n, at(n)]).sort((a, b) => b[1] - a[1]).slice(0, max).map(([n]) => n)];
}
function collect(dir = inboxDir()) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl") && n !== OLD_PO_FILE); } catch { return { at: new Date().toISOString(), dir, leaders: [], po: {}, solo: {}, remoteSent: [], remoteReact: [], remoteAct: [], soloOn: soloEnabled(dir), imgd: {}, cost: {}, models: {}, poModels: {}, root: appRoot(), names: plainNames(), profileError: PROFILE_ERROR }; }
  const leaders = [], reacts = [], subThreads = [];
  names = newestSubs(dir, names);
  let kept = new Set();
  try { kept = new Set(fs.readdirSync(path.join(dir, LEADER_ARCHIVE_DIR))); } catch {}
  for (const n of names) {
    try {
      const live = readTail(path.join(dir, n));
      const text = kept.has(n) ? joinText(readTail(path.join(dir, LEADER_ARCHIVE_DIR, n)), live) : live; // #421 a session left (or archived) that reported again: its earlier lines too
      const name = n.replace(/\.jsonl$/, "");
      if (subchat().isSubThread(name)) { const st = subchat().threadOf(text, name); if (st) subThreads.push(st); continue; } // #492 a coordinator's own subagent: a thread, never a leader
      const s = summarize(name, text);
      if (s.items.length) { const subs = subchat().parseSubs(text, s.leader || name); if (subs.length) s.subs = subs; const rrx = subchat().reportRx(text); if (Object.keys(rrx).length) s.rrx = rrx; leaders.push(s); } // #482 rrx: the agents' reactions on reports
      for (const r of parseReacts(text)) reacts.push({ ...r, leader: r.leader || s.leader || name }); // #237: a leader's reactions (never items)
    } catch {}
  }
  leaders.sort((a, b) => (b.last?.ms ?? 0) - (a.last?.ms ?? 0));
  let cost = {};
  try { cost = poCosts(dir, path.join(appRoot(), "data", "inbox")); } catch {} // a failed cost read never takes the desk's data down
  let md = { models: {}, poModels: {} };
  try { md = collectModels(dir); } catch {} // a failed model read never takes the desk's data down
  const poReacts = {};
  const po = readPo(dir, poReacts);
  let turns = {};
  try { turns = require("./session.cjs").readTurns(dir); } catch {} // #237: when each terminal's session last began / ended a turn (the automatic 👀 / ✅)
  subThreads.sort((a, b) => b.last.ms - a.last.ms);
  return { at: new Date().toISOString(), dir, root: appRoot(), leaders, subThreads, reacts, poReacts, turns, po, channels: readChannels(dir), solo: readSolo(dir), remoteSent: readRemoteSent(dir), remoteSeen: readRemoteSeen(dir), mute: readMute(dir), remoteReact: readRemoteReact(dir), remoteAct: readRemoteAct(dir), left: leftLeaders(dir), soloOn: soloEnabled(dir), imgd: imageDims(), cost, models: md.models, poModels: md.poModels, names: plainNames(), profileError: PROFILE_ERROR };
}

// #308: a leader's log (<inbox dir>/<leader>.jsonl) stays after its session closes, so collect() read every one (200+) and the @ pill list grew with them.
// archiveLeaders moves a log nothing touched for LEADER_ARCHIVE_DAYS days (file time and newest line both older) into <inbox dir>/archive/; it skips a
// live leader (`live`: names of open terminals), a leader with an unanswered decision/verify (summarize().open), and any name that is not an agent name.
// A log already in the archive (the leader came back, then went quiet again) gets the new lines appended. restoreLeader moves one back (archived lines first).
const LEADER_ARCHIVE_DAYS = 7;
const LEADER_ARCHIVE_DIR = "archive";
const LEADER_ARCHIVE_MAX = 500; // one call moves at most this many files
function newestLineMs(text) {
  let ms = 0;
  for (const l of String(text).split("\n")) {
    if (!l.trim()) continue;
    try { const m = Date.parse(JSON.parse(l)?.ts ?? ""); if (m > ms) ms = m; } catch {}
  }
  return ms;
}
const joinText = (a, b) => a + (a && b && !a.endsWith("\n") ? "\n" : "") + b;
let claimSeq = 0;
const claimName = (file) => `${file}.claim-${process.pid}-${++claimSeq}`;
// Takes `file` for this process alone (a rename: two desks running at once never both get it) -> the claimed path, or null when it is gone.
function claim(file) {
  const c = claimName(file);
  try { fs.renameSync(file, c); return c; } catch { return null; }
}
// Puts `text` at `dst` only when no file is there (a hard link never replaces one) -> false when one appeared.
function placeNew(dst, text) {
  const tmp = `${dst}.tmp-${process.pid}-${++claimSeq}`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  try { fs.linkSync(tmp, dst); return true; } catch (e) { if (e?.code === "EEXIST") return false; throw e; } finally { try { fs.unlinkSync(tmp); } catch {} }
}
function archiveLeaders(dir = inboxDir(), { live = [], now = Date.now(), days = LEADER_ARCHIVE_DAYS } = {}) {
  const out = { moved: [], kept: 0 };
  const cut = now - days * 86400e3, alive = new Set((live ?? []).map(String));
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl") && n !== OLD_PO_FILE); } catch { return out; }
  for (const n of names) {
    if (out.moved.length >= LEADER_ARCHIVE_MAX) break;
    const name = n.slice(0, -6);
    if (!SAFE_ID.test(name) || !(isAgentName(name) || subchat().isSubThread(name)) || alive.has(name)) { out.kept++; continue; } // #492 a coordinator subagent's thread too
    const file = path.join(dir, n), cut1 = subchat().isSubThread(name) ? Math.max(cut, now - SUB_ARCHIVE_DAYS * 86400e3) : cut;
    try {
      if (fs.statSync(file).mtimeMs > cut1) { out.kept++; continue; }
      const text = fs.readFileSync(file, "utf8");
      if (newestLineMs(text) > cut1 || summarize(name, text).open) { out.kept++; continue; }
      if (archiveOne(dir, name) === "moved") out.moved.push(name); else out.kept++; // another desk moved it first: skip
    } catch { out.kept++; }
  }
  return out;
}
// Moves <inbox dir>/<name>.jsonl into the archive folder -> "moved", "gone" (no file) or "open" (the claimed log waits on an answer: put back).
function archiveOne(dir, name) {
  const file = path.join(dir, `${name}.jsonl`), adir = path.join(dir, LEADER_ARCHIVE_DIR), dst = path.join(adir, `${name}.jsonl`);
  fs.mkdirSync(adir, { recursive: true, mode: 0o700 });
  const c = claim(file);
  if (!c) return "gone";
  const got = fs.readFileSync(c, "utf8");
  if (summarize(name, got).open) { putBack(file, c, got); return "open"; } // a decision written after the caller's check
  if (!placeNew(dst, got)) { // archived before (the leader came back, then went quiet again): the new lines go after the old
    const tmp = `${dst}.tmp-${process.pid}-${++claimSeq}`;
    fs.writeFileSync(tmp, joinText(fs.readFileSync(dst, "utf8"), got), { mode: 0o600 });
    fs.renameSync(tmp, dst);
  }
  fs.unlinkSync(c);
  return "moved";
}
// Puts `text` (read from the claimed file `c`) at `file`, before any lines written there meanwhile (that file is claimed in turn) -> false when it
// stayed busy (the claimed files then stay next to the log: nothing is lost).
function putBack(file, c, text) {
  const claims = [c];
  for (let i = 0; i < 5; i++) {
    const n = fs.existsSync(file) ? claim(file) : null;
    if (n) { claims.push(n); text = joinText(text, fs.readFileSync(n, "utf8")); }
    if (placeNew(file, text)) {
      for (const f of claims) { try { fs.unlinkSync(f); } catch {} }
      return true;
    }
  }
  return false;
}
// #421 세션 나가기: the person moves one leader's log into the archive now (archiveLeaders' store; restoreLeader brings it back). A leader that still
// waits on an answer (an open decision/verify) stays. A new report starts a new log, so the session comes back by itself. -> {ok, error?}
function leaveLeader(dir = inboxDir(), name = "") {
  name = String(name ?? "");
  if (!SAFE_ID.test(name) || !isAgentName(name)) return { ok: false, error: "bad name" };
  let text;
  try { text = fs.readFileSync(path.join(dir, `${name}.jsonl`), "utf8"); } catch { return { ok: false, error: "not found" }; }
  if (summarize(name, text).open) return { ok: false, error: "open" };
  const r = archiveOne(dir, name);
  return r === "moved" ? { ok: true } : { ok: false, error: r === "open" ? "open" : "not found" };
}
// #421 the sessions in the archive with no live log (left by the person or quiet for LEADER_ARCHIVE_DAYS), newest move first, at most LEADER_ARCHIVE_MAX names.
function leftLeaders(dir = inboxDir()) {
  const adir = path.join(dir, LEADER_ARCHIVE_DIR), out = [];
  let names = [];
  try { names = fs.readdirSync(adir).filter((n) => n.endsWith(".jsonl")).map((n) => n.slice(0, -6)); } catch { return []; }
  for (const name of names) {
    if (!SAFE_ID.test(name) || !isAgentName(name) || fs.existsSync(path.join(dir, `${name}.jsonl`))) continue;
    let ms = 0;
    try { ms = fs.statSync(path.join(adir, `${name}.jsonl`)).mtimeMs; } catch { continue; }
    out.push({ name, ms });
  }
  return out.sort((a, b) => b.ms - a.ms || (a.name < b.name ? -1 : 1)).slice(0, LEADER_ARCHIVE_MAX).map((x) => x.name);
}
// Moves <inbox dir>/archive/<name>.jsonl back. A log the leader started again since then keeps its lines after the archived ones: that live file is
// claimed (renamed) before it is read, and the joined log is put back only where no file is (a line written meanwhile starts a new file, which is
// claimed in turn). The restored file gets the current time, so the next daily run does not move it straight back. -> {ok, error?}
function restoreLeader(dir = inboxDir(), name = "") {
  name = String(name ?? "");
  if (!SAFE_ID.test(name)) return { ok: false, error: "bad name" };
  const src = path.join(dir, LEADER_ARCHIVE_DIR, `${name}.jsonl`), dst = path.join(dir, `${name}.jsonl`);
  if (!fs.existsSync(src)) return { ok: false, error: "not archived" };
  return putBack(dst, src, fs.readFileSync(src, "utf8")) ? { ok: true } : { ok: false, error: "busy" };
}

// #226: what `node inbox.cjs` prints. Herdr's exec keeps 8 MiB of stdout (herdr.d.ts) and a longer answer was cut, so the desk's JSON.parse failed
// ("Unexpected end of JSON input"). The printed form drops what the desk rebuilds itself (main.js fillWire): blocks, the escaped html copies, the
// leader's `last` (= items[0]), the open/ask copies of an item (openAt/askAt = its index in items) and a parts list that is just the body. A leader
// quiet for WIRE_IDLE_MS keeps its WIRE_IDLE_KEEP newest items (WIRE_OLD_KEEP after WIRE_OLD_MS), an active one all (KEEP). Over WIRE_LIMIT bytes every leader keeps fewer (halved each round) until it fits.
const WIRE_LIMIT = 4 * 1024 * 1024;
const WIRE_IDLE_MS = 3 * 86400e3;
const WIRE_IDLE_KEEP = 6;
const WIRE_OLD_MS = 7 * 86400e3; // quiet for a week: fewer still
const WIRE_OLD_KEEP = 3;
function wireItem(it) {
  if (!it) return null;
  const { blocks, linkHtml, headHtml, leadHtml, parts, ...rest } = it; // eslint-disable-line no-unused-vars
  const plain = rest.body ? [{ t: "prose", md: rest.body }] : [];
  if (Array.isArray(parts) && JSON.stringify(parts.map((p) => (p?.t === "prose" ? { t: p.t, md: p.md } : p))) !== JSON.stringify(plain)) { // the plain form (one prose part = body) is left out: fillWire rebuilds it
    rest.parts = parts.map((p) => {
      if (p?.t === "code") return { t: "code", text: p.text, depth: p.depth };
      if (p?.t === "prose" && typeof p.md === "string" && p.md) return { t: "prose", md: p.md };
      return p;
    });
  }
  return rest;
}
function wireLeader(s, keep) {
  const items = s.items.slice(0, keep);
  const out = { ...s, items: items.map(wireItem) };
  if (s.subs) out.subs = keep > 0 ? s.subs.slice(-keep) : [];
  delete out.last;
  for (const k of ["open", "ask"]) {
    const at = s[k] ? items.indexOf(s[k]) : -1;
    if (at >= 0) { out[`${k}At`] = at; out[k] = null; } else out[k] = wireItem(s[k]);
  }
  return out;
}
function wire(d, now = Date.now(), limit = WIRE_LIMIT) {
  const leaders = d.leaders ?? [];
  const keepOf = (s) => { const quiet = now - (s.items[0]?.ms ?? 0); return quiet > WIRE_OLD_MS ? WIRE_OLD_KEEP : quiet > WIRE_IDLE_MS ? WIRE_IDLE_KEEP : KEEP; };
  let cap = KEEP, text = "";
  for (;;) {
    let list = leaders.map((s) => wireLeader(s, Math.min(keepOf(s), cap)));
    if (cap === 0) list = []; // the last resort: no leader lines at all, never a cut document
    text = JSON.stringify({ ...d, leaders: list, ...(d.subThreads ? { subThreads: cap < KEEP ? d.subThreads.slice(0, cap) : d.subThreads } : {}), wireCut: cap < KEEP });
    if (Buffer.byteLength(text) <= limit || cap === 0) return text;
    cap = cap > 1 ? Math.floor(cap / 2) : 0;
  }
}

// names:begin
// The names this desk recognizes: which terminals are reporting agents and hubs, the labels it reads, the answer line (the profile, docs/inbox-contract.md
// §9-§10). The defaults are today's behavior; `node inbox.cjs` prints the loaded profile as `names` (profile.cjs namesOf) and the desk applies it
// with setNames(). The mods cannot require a .cjs file, so this block is copied verbatim between the markers into inbox/main.js and every other mod that reads names
// (leader-tabs, agent-groups, work, tabs-mine, prs; a test keeps them identical and checks DEFAULT_NAMES against profile.cjs).
const DEFAULT_NAMES = Object.freeze({
  agentName: "^lead-[a-z0-9_-]+$", agentRole: "leader", titlePrefix: "^\\s*리더\\s*·\\s*", titlePrefixText: "리더 · ", strip: "^lead-", // a reporting agent: its name, its `role` label value, what is cut off a title (pattern + the literal text to put back) / a name
  hubRole: "po", hubIdLabel: "po", hubId: "^[a-z0-9-]{1,40}$", hubDir: "po", // the hub (PO): its `role` value, id label, id pattern, folder
  labelRole: "role", labelWait: "wait", labelWaitLink: "wait-link", labelSession: "session",
  answerLine: 'Panel answer ({kind}) for {agent}: "{text}".{ Target: {link}}',
  preset: "po", arrangeScript: "~/.claude/skills/leader/herdr-team.sh", // the profile's preset ("none" = no agent / hub naming rules at all, #124) and the PO arrange script ("" = not there: the features that need it hide)
});
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/; // a hub id becomes a file name whatever its pattern says
function compileNames(n) {
  const re = (s) => { try { return new RegExp(s); } catch { return null; } };
  const c = { ...n, agentRe: re(n.agentName), stripRe: n.strip ? re(n.strip) : null, prefixRe: n.titlePrefix ? re(n.titlePrefix) : null, hubIdRe: re(n.hubId) };
  return c.agentRe && c.hubIdRe && (!n.strip || c.stripRe) && (!n.titlePrefix || c.prefixRe) ? c : null;
}
let NAMES = compileNames(DEFAULT_NAMES);
let NAMES_JSON = "";
// Applies the names the profile gave (null = defaults). Compiles only when they changed (the mods call this on every render); true when they did.
const setNames = (n) => {
  const key = JSON.stringify(n ?? null);
  if (key === NAMES_JSON && NAMES) return false;
  NAMES_JSON = key;
  NAMES = compileNames({ ...DEFAULT_NAMES, ...(n && typeof n === "object" ? n : {}) }) ?? compileNames(DEFAULT_NAMES);
  return true;
};
// Sharing: the desk and the work board load the profile (their helper prints `names`) and publish it; every other mod follows what is shared. In the helper
// (node) there is no `shared`, so both are inert there.
const NAMES_SHARED = "inbox.names";
const adoptNames = (n) => {
  const changed = setNames(n);
  try { if (typeof setShared === "function" && JSON.stringify(shared(NAMES_SHARED) ?? {}) !== JSON.stringify(n ?? {})) setShared(NAMES_SHARED, n ?? {}); } catch {}
  return changed;
};
const syncNames = () => { try { return typeof shared === "function" ? setNames(shared(NAMES_SHARED)) : false; } catch { return false; } };
const isAgentName = (v) => NAMES.agentRe.test(String(v ?? ""));
const labelOf = (t, key) => String(t?.labels?.[NAMES[key]] ?? "").trim(); // key: labelRole | labelWait | labelWaitLink | labelSession | hubIdLabel
const roleIs = (t, role) => Boolean(role) && labelOf(t, "labelRole").toLowerCase() === String(role).toLowerCase();
const isHubTerm = (t) => roleIs(t, NAMES.hubRole);
const isAgentTerm = (t) => roleIs(t, NAMES.agentRole);
const cleanPoId = (v) => { const s = String(v ?? "").trim(); return SAFE_ID.test(s) && NAMES.hubIdRe.test(s) ? s : ""; };
const poId = (t) => (isHubTerm(t) ? cleanPoId(labelOf(t, "hubIdLabel")) : "");
// The line pasted into the hub terminal. One line (newlines folded to spaces) so the submit keeps it as a single user message. A `{… {link} …}`
// group of the template is kept (without its braces) only when there is a link.
function answerLine(kind, leader, text, link) {
  const body = String(text ?? "").replace(/\s*\n\s*/g, " ").trim();
  const vals = { kind: String(kind ?? ""), agent: String(leader ?? ""), text: body, link: String(link ?? "") };
  return NAMES.answerLine.replace(/\{([^{}]*)\{link\}([^{}]*)\}/g, (_, a, b) => (vals.link ? `${a}{link}${b}` : "")).replace(/\{(kind|agent|text|link)\}/g, (_, k) => vals[k]);
}
// names:end

// What the desk is told about the names: the loaded profile as plain JSON (`names`), and why a profile could not be read (`profileError`).
let PROFILE_ERROR = "";
const plainNames = () => Object.fromEntries(Object.keys(DEFAULT_NAMES).map((k) => [k, NAMES[k]]));
// Loads the profile (profile.cjs) into NAMES. A broken profile file leaves the defaults and is reported, never silently ignored.
function loadNames(env = process.env) {
  const P = require("./profile.cjs");
  PROFILE_ERROR = "";
  try { setNames(P.namesOf(P.loadProfile(env))); } catch (e) { setNames(null); PROFILE_ERROR = String(e?.message ?? e); }
  return PROFILE_ERROR;
}

// Which terminal is a waiting leader: an agent terminal (profile agent.name, default lead-*) with the wait label decision|verify; returns that kind or "".
// ONE rule for the tab-row count (tabs-mine), the summary pane and the Dock badge. The two mods cannot require a .cjs file, so the
// line below is copied verbatim into inbox/main.js and tabs-mine/main.js and a test checks that all three stay identical.
const waitingKind = (t) => (isAgentName(t?.name) ? (["decision", "verify"].find((k) => k === labelOf(t, "labelWait").toLowerCase()) ?? "") : "");
// #226 (F): the leaders whose wait label was set only by an auto-forward's guess (summarize's autoWait): that label is no wait. Filled on each load.
let AUTO_WAITS = new Set();
const setAutoWaits = (leaders) => { AUTO_WAITS = new Set((leaders ?? []).filter((s) => s?.autoWait).map((s) => s.leader)); };
const leaderWait = (t) => (AUTO_WAITS.has(t?.name) ? "" : waitingKind(t));

// leaderName:begin
// The name a person knows a leader by: its Herdr session name. ONE rule for the inbox (cards, rows), agent-groups (leader headers), leader-tabs (tab text) and work (session rows).
// The mods cannot require a .cjs file, so this block is copied verbatim between the markers into inbox/main.js, agent-groups, leader-tabs and work
// (a test keeps them identical). Order: the `session` label -> the live terminal title -> the last name remembered for that leader
// (`memo`, {<hc name>: name}) -> the hc name ("lead-po-inbox" -> "po inbox"). The "리더 · " prefix is dropped: the place already says
// it is a leader, and the name then reads as its task.
const sessionName = (s) => String(s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}#]+/u, "").replace(NAMES.prefixRe ?? /$^/, "").trim();
const liveName = (term) => [labelOf(term, "labelSession"), term?.title].map(sessionName).find((n) => n && n !== term?.name && n !== term?.address && !["claude", "codex", "agy", "antigravity"].includes(n.toLowerCase())) ?? "";
const leaderName = (leader, term, memo) => liveName(term) || sessionName(memo?.[leader]) || String(leader ?? "").replace(NAMES.stripRe ?? /$^/, "").replace(/-/g, " ").trim() || String(term?.address ?? "");
// The memo with the live names of `terms` merged in; null when nothing changed. At most `max` leaders are kept (oldest dropped).
function rememberNames(memo, terms, max = 60) {
  const next = { ...(memo ?? {}) };
  let changed = false;
  for (const t of terms ?? []) {
    const n = isAgentName(t?.name) ? liveName(t) : "";
    if (!n || next[t.name] === n) continue;
    delete next[t.name]; // re-added last: the newest stay when the cap drops the oldest
    next[t.name] = n;
    changed = true;
  }
  if (!changed) return null;
  for (const k of Object.keys(next).slice(0, Math.max(0, Object.keys(next).length - max))) delete next[k];
  return next;
}
// leaderName:end

// usageLine:begin
// The Claude usage line under the room title: "Claude 5h ▬ 54% · 7d ▬ 34%". It reads ~/.claude/usage-limits.json, or the usage-limits.json of the
// account folder the picked PO runs on (#206) (written by the Claude Code status line; no network, no exec). The parsing is parseUsage of the usage-status mod plus the reset time; the mods cannot require each
// other, so it is a copy (a test keeps the rows of both equal). A file not updated for USAGE_STALE_MS is Unknown (null).
const USAGE_FILE = ".claude/usage-limits.json", USAGE_REFRESH_MS = 60 * 1000, USAGE_STALE_MS = 10 * 60 * 1000;
const USAGE_WARN = 80, USAGE_LABEL = { five_hour: "5h", seven_day: "7d" };
const USAGE_TRACK_W = 40, USAGE_TRACK_H = 3, USAGE_MIN_FILL = 2;
// The filled width (px) of a bar: 0 for <= 0 and NaN, at least USAGE_MIN_FILL above 0, never past the track.
function usageFill(percent, track = USAGE_TRACK_W) {
  const p = Number.isFinite(percent) ? Math.max(0, percent) : 0;
  return p === 0 ? 0 : Math.min(track, Math.max(USAGE_MIN_FILL, Math.round((p / 100) * track)));
}
// The file's text -> [{label, percent, resetsAt}] (resetsAt in ms, 0 when unknown) or null (Unknown: none, broken, stale, no 5h/7d row).
function parseUsage(raw, now) {
  if (!raw) return null;
  let data;
  try { data = JSON.parse(raw); } catch { return null; }
  const updated = Date.parse(data?.updatedAt ?? "");
  if (!Number.isFinite(updated) || now - updated > USAGE_STALE_MS) return null;
  const rows = (Array.isArray(data.limits) ? data.limits : [])
    .filter((l) => USAGE_LABEL[l?.kind] && Number.isFinite(l.percentUsed))
    .map((l) => ({ label: USAGE_LABEL[l.kind], percent: Math.round(l.percentUsed), resetsAt: Math.max(0, Date.parse(l.resetsAt ?? "") || 0) }));
  return rows.length ? rows : null;
}
// The time left until a reset as "2시간 15분" / "5일 4시간 41분" (zero units dropped); "1분 미만" under a minute, "" when unknown or past.
function usageLeft(ms, now) {
  const mins = Math.floor((ms - now) / 60000);
  if (!ms || !Number.isFinite(mins) || mins < 0) return "";
  if (mins === 0) return "1분 미만";
  const unit = [[Math.floor(mins / 1440), "일"], [Math.floor(mins / 60) % 24, "시간"], [mins % 60, "분"]];
  return unit.filter(([n]) => n > 0).map(([n, u]) => n + u).join(" ");
}
// The tooltip: the time left until the reset of every row that has one ("5h 초기화까지 2시간 15분 · 7d 초기화까지 5일 4시간 41분"), or why there are no numbers.
// It is computed when the line is drawn, so it is as fresh as the last redraw. `file`: the file named when there are no numbers (#206: another account's folder).
function usageTip(rows, now, file = "~/.claude/usage-limits.json") {
  if (!rows) return `사용률을 알 수 없습니다: ${file}이 없거나 10분 넘게 갱신되지 않았습니다`;
  const parts = rows.filter((r) => r.resetsAt).map((r) => { const left = usageLeft(r.resetsAt, now); return left ? `${r.label} 초기화까지 ${left}` : `${r.label} 초기화 시각이 지났습니다`; });
  return parts.length ? parts.join(" · ") : "초기화 시각 정보가 없습니다";
}
// #206: the usage file of an account folder as the tooltip names it (the home part as "~").
function usageFileName(dir) {
  return `${String(dir ?? "").replace(/\/+$/, "")}/usage-limits.json`.replace(/^\/(?:Users|home)\/[^/]+(?=\/)/, "~");
}
// #206: every logged-in Claude account on the line ("Claude 기본 5h ▬ 2% · 7d ▬ 25% | 개인 5h 4%·7d 10%"). The accounts come from the store of
// claude-account.cjs (~/.herdr-inbox/claude-accounts.json: ids, labels, dirs only) and the login state from its cache (claude-accounts-cache.json: loggedIn per
// account, what the 계정 panel shows; never a token). With no account in the store the list is [] and the line stays the one-account line above.
const USAGE_STORE = ".herdr-inbox/claude-accounts.json", USAGE_LOGIN_CACHE = ".herdr-inbox/claude-accounts-cache.json", USAGE_ACCTS_MAX = 8;
const USAGE_ACCT_ID = /^[a-z0-9][a-z0-9-]{0,18}$/;
const USAGE_STATE_TEXT = { login: "로그인 필요", none: "사용률 없음" };
// The store's text -> [{id, name, label, dir, selected}]: the default account first (id null, short name "기본", <home>/.claude), then each account whose dir is
// exactly <home>/.claude-accounts/<id> (the same check as claude-account.cjs, so a hand-edited store cannot point the line at another folder). `selected`:
// the account picked for new sessions. [] when no account is valid.
function usageAccounts(storeRaw, home) {
  let s = null;
  try { s = JSON.parse(String(storeRaw ?? "")); } catch {}
  const h = String(home ?? "").replace(/[\\/]+$/, "");
  if (!h || !s || !Array.isArray(s.accounts)) return [];
  const seen = new Set(), out = [];
  for (const a of s.accounts) {
    if (out.length >= USAGE_ACCTS_MAX) break;
    if (!a || typeof a.id !== "string" || !USAGE_ACCT_ID.test(a.id) || seen.has(a.id) || typeof a.dir !== "string") continue;
    if (a.dir !== `${h}/.claude-accounts/${a.id}` && a.dir !== `${h}\\.claude-accounts\\${a.id}`) continue;
    const label = String(a.label ?? "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!label) continue;
    seen.add(a.id);
    out.push({ id: a.id, name: label, label, dir: a.dir });
  }
  if (!out.length) return [];
  const sel = typeof s.selected === "string" && seen.has(s.selected) ? s.selected : null;
  return [{ id: null, name: "기본", label: "기본 계정", dir: `${h}/.claude` }, ...out].map((a) => ({ ...a, selected: a.id === sel }));
}
// The login cache's text -> {"default"|id: loggedIn (true|false)}; {} when there is none.
function usageLogins(cacheRaw) {
  let c = null;
  try { c = JSON.parse(String(cacheRaw ?? "")); } catch {}
  const out = {};
  if (c && typeof c === "object") for (const [k, v] of Object.entries(c)) if (v && typeof v.loggedIn === "boolean") out[k] = v.loggedIn;
  return out;
}
// One account's segment: its rows (parseUsage of its usage file) or, without fresh numbers, a state: "login" when the 계정 panel last saw it logged out, else "none".
function usageSegment(acct, raw, logins, now) {
  const rows = parseUsage(raw, now);
  const out = logins && logins[acct.id ?? "default"] === false;
  return { ...acct, rows, state: rows ? "ok" : out ? "login" : "none" };
}
// The compact text of a segment: "기본 5h 2%·7d 25%", "개인 로그인 필요", "개인 사용률 없음".
function usageSegText(seg) {
  return `${seg.name} ${seg.rows ? seg.rows.map((r) => `${r.label} ${r.percent}%`).join("·") : USAGE_STATE_TEXT[seg.state] ?? USAGE_STATE_TEXT.none}`;
}
// The tooltip of the multi-account line: one line per account with its numbers, the time left until each reset and its file.
function usageAccountsTip(segs, now) {
  return (segs ?? []).map((s) => {
    const body = s.rows ? `${s.rows.map((r) => `${r.label} ${r.percent}%`).join(" · ")} · ${usageTip(s.rows, now)}`
      : s.state === "login" ? "로그인되지 않은 계정입니다(계정 패널 기준)" : "사용률을 알 수 없습니다: 이 계정 세션이 아직 기록하지 않았거나 10분 넘게 갱신되지 않았습니다";
    return `${s.label}${s.selected ? "(새 세션에 사용)" : ""}: ${body} — ${usageFileName(s.dir)}`;
  }).join("\n");
}
// The usage panel (a click on the line): the file's 5h/7d rows plus the opt-in `detail` that usage-status/usage-detail.cjs merges in (plan, account,
// per-model weekly rows, extra usage). null when the file is missing or broken; rows are [] when there is no fresh 5h/7d number.
function usageDetail(raw, now) {
  let data;
  try { data = JSON.parse(String(raw ?? "")); } catch { return null; }
  if (!data || typeof data !== "object") return null;
  const t = (v) => Math.max(0, Date.parse(v ?? "") || 0);
  const row = (name, l) => ({ name, percent: Math.round(l.percentUsed), resetsAt: t(l.resetsAt) });
  const rows = (parseUsage(raw, now) ?? []).map((r) => ({ name: r.label === "5h" ? "세션" : "주간", percent: r.percent, resetsAt: r.resetsAt }));
  const d = data.detail && typeof data.detail === "object" ? data.detail : {};
  const models = (Array.isArray(d.models) ? d.models : []).filter((m) => typeof m?.name === "string" && Number.isFinite(m.percentUsed)).slice(0, 6).map((m) => row(`Weekly · ${m.name}`, m));
  const e = d.extra && typeof d.extra === "object" ? d.extra : null;
  const extra = e ? { enabled: e.enabled === true, used: Number.isFinite(e.usedUsd) ? e.usedUsd : null, limit: Number.isFinite(e.limitUsd) ? e.limitUsd : null, percent: Number.isFinite(e.percentUsed) ? e.percentUsed : null } : null;
  const str = (v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : "");
  return { rows, models, extra, plan: str(d.plan), account: str(d.account), fetchedAt: t(d.fetchedAt), error: str(d.error), updatedAt: t(data.updatedAt) };
}
// The wall-clock time of a reset in local time: "오후 5:00" today, "월 오후 10:00" on another day; "" when unknown.
function usageClock(ms, now) {
  if (!ms) return "";
  const d = new Date(ms), n = new Date(now);
  const h = d.getHours(), hm = `${h < 12 ? "오전" : "오후"} ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === n.toDateString() ? hm : `${"일월화수목금토"[d.getDay()]} ${hm}`;
}
// "4시간 47분 후 재설정 · 오후 5:00"; "" without a reset time.
function usageResetText(ms, now) {
  const left = usageLeft(ms, now);
  return left ? `${left} 후 재설정 · ${usageClock(ms, now)}` : "";
}
// A folded card's one line: "세션 3% · 주간 54%" (at most 3 rows), else `empty`.
function usageFoldText(rows, empty = "") {
  return Array.isArray(rows) && rows.length ? rows.slice(0, 3).map((r) => `${r.name} ${r.percent}%`).join(" · ") : empty;
}
// "US$49.98 / US$50.00" (the limit part only when known).
function usageMoney(x) {
  const f = (n) => `US$${n.toFixed(2)}`;
  return x && Number.isFinite(x.used) ? (Number.isFinite(x.limit) ? `${f(x.used)} / ${f(x.limit)}` : f(x.used)) : "";
}
// The header rows with the 5h row always first: a file with only 7d means no request in the current 5-hour window yet (Claude Code drops a window once
// it resets), so 5h is shown as 0% (idle: no reset time) instead of disappearing.
function usageWith5h(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.some((r) => r.label === "5h")) return rows;
  return [{ label: "5h", percent: 0, resetsAt: 0, idle: true }, ...rows];
}
// The detail fetch's error code -> what the panel says.
const USAGE_DETAIL_ERR = { login: "이 계정의 Claude Code 로그인을 찾지 못했습니다.", token: "로그인이 만료됐습니다. Claude Code를 한 번 쓰면 다시 받아 옵니다.", network: "사용량 API에 연결하지 못했습니다." };
// The agent a room's coordinator runs, for its usage line: "codex", "antigravity" or "claude" (anything unknown), from hc's agent value, else the program name.
function roomAgentKind(term) {
  const n = String(term?.agent || term?.program?.name || "");
  if (/(^|[\\/])codex(-cli)?(\.exe|\.js)?$/i.test(n)) return "codex";
  return /(^|[\\/])(agy|antigravity)(-cli)?(\.exe|\.js)?$/i.test(n) ? "antigravity" : "claude";
}
const AGENT_USAGE_TITLE = { codex: "Codex", antigravity: "Antigravity" };
// The usage-status/agent-usage.cjs card a Codex or Antigravity room shows: for Codex the card holding the coordinator's account folder (`dir`, null = the
// default <home>/.codex), else the one new sessions use, else the first; for Antigravity its one card. null when there is none.
function agentUsageCard(cards, kind, dir, homeDir) {
  const list = (Array.isArray(cards) ? cards : []).filter((c) => c && c.kind === kind);
  if (kind !== "codex") return list[0] ?? null;
  const norm = (d) => String(d ?? "").replace(/[\\/]+$/, "");
  const want = norm(dir || `${norm(homeDir)}/.codex`);
  return list.find((c) => (Array.isArray(c.dirs) ? c.dirs : []).some((d) => norm(d) === want)) ?? list.find((c) => c.selected) ?? list[0] ?? null;
}
// The card's rows as the header draws them ({label, percent, resetsAt}); Antigravity can list a bucket per model group, so at most 3.
function agentUsageRows(card) {
  return (Array.isArray(card?.rows) ? card.rows : []).filter((r) => r && Number.isFinite(r.percent)).slice(0, 3)
    .map((r) => ({ label: String(r.short || r.name || ""), percent: r.percent, resetsAt: Number(r.resetsAt) || 0 }));
}
// The tooltip: account and plan, the reset times, and when the numbers were read (Codex writes them into its session file at each reply).
function agentUsageTip(card, rows, now) {
  if (!card) return "사용률을 알 수 없습니다: 이 에이전트의 사용률 기록을 아직 읽지 못했습니다";
  const who = [card.label, card.plan].filter(Boolean).join(" · ");
  const head = who ? `${card.title} ${who}` : String(card.title ?? "");
  if (!rows?.length) return `${head}: ${card.note || "사용률 기록이 없습니다"}`;
  const at = card.at ? ` (${usageClock(card.at, now)} ${card.kind === "codex" ? "마지막 응답" : "조회"} 기준)` : "";
  return `${head}: ${usageTip(rows, now)}${at}`;
}
// usageLine:end

// costLine:begin
// One PO's current-session cost, shown after the usage line: "이 세션 약 4,300원". The numbers come from inbox.cjs (poCosts: the usage fields of the
// session transcript x the price table there x the fixed KRW rate there) as {usd, unknown, sub, partial, rate, rateNote}; this block only words them.
// It is an API-equivalent estimate, not the subscription bill. `unknown` lists the model ids that are not in the price table: the label is then
// "?원" (no guess). Copied between the markers into inbox/main.js and inbox.cjs (a test keeps them identical).
function costLabel(c) {
  if (!c || !Number.isFinite(c.usd)) return "";
  if ((Array.isArray(c.unknown) && c.unknown.length) || !(c.rate > 0)) return "?원";
  return `약 ${Math.round(c.usd * c.rate).toLocaleString("en-US")}원`;
}
function costTip(c) {
  if (!c || !Number.isFinite(c.usd)) return "";
  const unk = Array.isArray(c.unknown) && c.unknown.length;
  return [
    "이 코디네이터의 현재 세션에서 쓴 금액: API 기준 추정 금액, 구독 청구액 아님",
    unk ? "" : `달러로는 $${c.usd >= 1000 ? Math.round(c.usd).toLocaleString("en-US") : c.usd.toFixed(2)}`,
    c.rate > 0 ? `환율 ${Number(c.rate).toLocaleString("en-US")}원/$ (${c.rateNote || "고정값"})` : "",
    c.sub > 0 ? "서브에이전트 포함" : "메인 세션만",
    unk ? `가격표에 없는 모델이라 합계를 내지 않았습니다: ${c.unknown.slice(0, 3).join(", ")}` : "",
    c.partial ? "아직 다 읽지 못해 더 늘 수 있습니다" : "",
    "빠른 모드·미국 데이터 거주 가격·웹 검색 같은 서버 도구 요금은 계산하지 않아 실제보다 적을 수 있습니다",
    "/clear 하면 0부터 다시 셉니다",
  ].filter(Boolean).join(" · ");
}
// costLine:end

// The PO of a leader: that leader's terminal's parent, accepted only when the parent carries the label role=po. No guessing from
// sibling lead-* terminals: a wrong guess would put an answer into some other agent's prompt. null when there is none.
// `terms` are Herdr's terminals() entries ({address, name, parent, labels}); the leader is found by name, else by `address`.
function findPo(terms, leaderName, address) {
  const list = terms ?? [];
  const leader = (leaderName && list.find((t) => t.name === leaderName)) || (address && list.find((t) => t.address === address)) || null;
  const parent = leader?.parent ? list.find((t) => t.address === leader.parent) : null;
  return parent && isHubTerm(parent) ? parent.address : null;
}


// chat:begin
// Cutting and passing on text (#113): JS strings are UTF-16, so a plain slice(0, n) can split an emoji (a surrogate pair) and leave a lone
// half, which is not valid UTF-8: a TextView / element id that carries one makes the whole view fail ("invalid utf-8 sequence").
// cutPoint(s, n) is n, or n - 1 when n falls between the two halves of a pair; cutHead/cutTail never leave half a pair; wellFormed turns
// any lone half into U+FFFD (the engine's toWellFormed when it has one). Every cut of a person's / a PO's text goes through these.
function cutPoint(s, n) {
  const a = s.charCodeAt(n - 1), b = s.charCodeAt(n);
  return n > 0 && n < s.length && a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff ? n - 1 : n;
}
const cutHead = (v, n) => { const s = String(v ?? ""); return s.slice(0, cutPoint(s, Math.max(0, n))); };
const cutTail = (v, n) => { const s = String(v ?? ""); const at = s.length - Math.max(0, n); return at <= 0 ? s : s.slice(at === cutPoint(s, at) ? at : at + 1); };
const HALF_SURROGATE = /[\ud800-\udfff]/, SURROGATES = /([\ud800-\udbff][\udc00-\udfff])|[\ud800-\udfff]/g;
const wellFormed = (v) => { const s = String(v ?? ""); return HALF_SURROGATE.test(s) ? s.replace(SURROGATES, (m, pair) => (pair ? m : "\ufffd")) : s; };
// The first character as a capital (an avatar letter), a whole emoji when it starts with one, never half of it.
const initial = (v) => (Array.from(String(v ?? ""))[0] ?? "").toUpperCase();
// The chat box of the window: "@" mentions, the menu of live leaders and which PO a line goes to. Pure. The mods cannot require a
// .cjs file, so this block is copied verbatim between the markers into inbox/main.js (a test keeps them identical).
const MENTION_END = "(?=$|[\\s.,!?:;)])";
// The agent pattern without its anchors, for finding "@<name>" inside a text.
const mentionRe = () => new RegExp(`(^|\\s)@(here|(?:${NAMES.agentName.replace(/^\^/, "").replace(/(?<!\\)\$$/, "")}))${MENTION_END}`, "g");
const HERE = new RegExp(`(^|\\s)@here${MENTION_END}`, "g");
const HERE_PUNCT = /(^|\s)@here(?=[.,!?:;)])/g; // "@here" before punctuation takes its leading space with it: "hi @here, ok" -> "hi, ok"
// The box text with each mention chip written out as its text ("@lead-x"), whether or not the chip's range already holds that text.
function composeChat(content) {
  let text = String(content?.text ?? "");
  for (const s of [...(content?.tokens ?? [])].sort((a, b) => b.range.start - a.range.start)) text = text.slice(0, s.range.start) + String(s.token?.text ?? "") + text.slice(s.range.end);
  return text;
}
// What goes to the PO: the text with its line breaks kept (Shift+Enter in the box), "@here" dropped (it only means "to the PO"), and the
// live leaders (`known`, hc names) it names. `empty` is true when nothing is left once the mentions are taken out, so a lone "@lead-x"
// is not sent. Spaces are tidied per line; runs of blank lines become one blank line; the ends are trimmed.
function parseMention(raw, known = []) {
  const flat = String(raw ?? "").replace(/\r\n?/g, "\n").replace(/[ \t\f\v]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const to = [];
  let here = false;
  const empty = flat.replace(mentionRe(), (m, pre, name) => {
    if (name === "here") here = true;
    else if (known.includes(name)) { if (!to.includes(name)) to.push(name); } else return m;
    return pre;
  }).trim() === "";
  const text = flat.replace(/(^|\n)@here[.,!?:;)]+ ?/g, "$1").replace(HERE_PUNCT, "").replace(HERE, "$1").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/^[\s,.:;!?)]+/, (m) => (flat.startsWith("!") ? m : "")).trim(); // a "!" the person started with is theirs (a "!cmd" line, #93); only punctuation left by a removed mention goes
  return { text, to, here, empty };
}
// #226: the known leaders a message names, drawn as pills. A TextView takes no inline element and no CSS, so a pill is a Markdown inline code
// span (drawn on the view's own gray, rounded code background) holding a bot glyph and the name: "@lead-x" -> "`🤖 lead-x`". Only `names` (the
// leaders known to the mod) change; "@here", an unknown name and text inside a code span or a fenced block stay as written, and a line with a
// stray backtick is left alone (a pill there could pair with it). Pure.
const PILL_BOT = "🤖";
// #304: the optional `label` (hc name -> shown name, e.g. the leader's Korean name like the @ menu) is what the pill shows; a missing or empty label keeps the hc name.
const pillLabel = (label, name) => { let t = ""; try { t = typeof label === "function" ? String(label(name) ?? "") : ""; } catch {} t = t.replace(/[`\r\n]+/g, " ").replace(/\s+/g, " ").trim(); return t || name; };
function mentionPills(src, names = [], label) {
  const s = String(src ?? "");
  const known = new Set([...(names ?? [])].map((n) => String(n ?? "")).filter(Boolean));
  if (!known.size || !s.includes("@")) return s;
  let fence = false;
  return s.split("\n").map((line) => {
    if (/^\s*(?:```|~~~)/.test(line)) { fence = !fence; return line; }
    if (fence || !line.includes("@")) return line;
    const parts = line.split(/(`+[^`]*`+)/);
    if (parts.some((p, i) => i % 2 === 0 && p.includes("`"))) return line;
    return parts.map((p, i) => (i % 2 ? p : p.replace(mentionRe(), (m, pre, name) => (known.has(name) ? `${pre}\`${PILL_BOT} ${pillLabel(label, name)}\`` : m)))).join("");
  }).join("\n");
}
// #226: neutral inline pills in a chat message's Markdown (one block of mdBlocks). A TextView takes no inline element and no CSS, so a pill is a
// Markdown inline code span, which the view draws on its own theme-aware gray rounded box (no per-kind colors; bold stays plain, #66).
// Kinds: "mention" (the `🤖 name` code span of mentionPills; a known leader's bare name becomes the same span), "issue" (#123, left as plain text,
// not linked), "sha" (7-40 hex with a digit and a letter, set in code; linked to its commit when the repo is known), "branch" (feature/..., fix/..., ...),
// "path" (a relative file path like herdr/x.js:12 set in code; a file:/// link of linkPathsMd gets its label in code), "term" (a terminal id like t1kt) and "version" (v1.2, v1.2.3-rc.1).
// Nothing inside a fence; inside a code span only a whole sha / branch / version / terminal id (a sha gets its link); URLs and ordinary links stay as written.
// -> {s: the new Markdown, spans: [{start, end, kind}]} with UTF-16 offsets into s covering the visible token (code content or link label). Pure.
const PILL_KINDS = ["mention", "issue", "sha", "branch", "path", "term", "version"];
const PILL_KEEP = /(`+[^`\n]*?`+|\[[^\]\n]{0,300}\]\([^)\n]{0,2000}\)|<https?:\/\/[^>\s]{0,2000}>|https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/;
const PILL_SHA = /^(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}$/;
const PILL_BRANCH = /^(?:feature|feat|fix|hotfix|bugfix|release|chore|docs|refactor)\/[A-Za-z0-9._/-]*[A-Za-z0-9_]$/;
const PILL_VERSION = /^v\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const PILL_TERM = /^t\d[a-z]{2}$/;
// The repo ("owner/name") most of the given GitHub links point at, "" when none does. Pure.
function pillRepo(links) {
  const n = new Map();
  for (const l of links ?? []) { const m = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\//i.exec(String(l ?? "")); if (m) n.set(m[1], (n.get(m[1]) ?? 0) + 1); }
  let best = "", hi = 0;
  for (const [k, c] of n) if (c > hi) { best = k; hi = c; }
  return best;
}
// Every repo ("owner/name") the given GitHub links point at, in first-seen order. Pure.
function pillRepos(links) {
  const out = [];
  for (const l of links ?? []) { const m = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\//i.exec(String(l ?? "")); if (m && !out.includes(m[1])) out.push(m[1]); }
  return out;
}
// #312: the leader ids of a room's entries as one string (equal strings = same leaders, so pillRepoNow's memo holds across draws). Pure.
function roomLeadKey(entries) { return roomLeaders(entries).map((x) => x.id).sort().join("\n"); }
// #312: the report logs of the leaders named in roomLeadKey's string. Pure.
function roomRepoLeaders(leaders, key) {
  const ids = new Set(String(key ?? "").split("\n").filter(Boolean));
  return (leaders ?? []).filter((l) => ids.has(l?.leader));
}
function chatPills(md, { names = [], repo = "", repos = [], label } = {}) {
  const src = String(md ?? "");
  const known = [...new Set((names ?? []).map((x) => String(x ?? "")).filter((x) => /^[\w.-]{2,}$/.test(x)))].sort((a, b) => b.length - a.length);
  const rp = /^[\w.-]+\/[\w.-]+$/.test(String(repo ?? "")) ? String(repo) : "";
  const byName = new Map([...(repos ?? []), rp].map((x) => String(x ?? "")).filter((x) => /^[\w.-]+\/[\w.-]+$/.test(x)).map((x) => [x.split("/")[1].toLowerCase(), x])); // "name#N" -> its repo (the main one wins)
  const kindOf = (w) => (PILL_SHA.test(w) ? "sha" : PILL_BRANCH.test(w) ? "branch" : PILL_VERSION.test(w) ? "version" : PILL_TERM.test(w) ? "term" : "");
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = new RegExp(`(?<![\\w#&/@.~-])(?:(?<ref>(?:[\\w.-]{1,100}\\/)?[\\w.-]{0,100}[A-Za-z][\\w.-]{0,100})#(?<refn>\\d{1,6})(?!\\w)|#(?<issue>\\d{1,6})(?!\\w)|(?<path>(?:[\\w.-]{1,100}\\/){1,40}[\\w-][\\w.-]{0,100}\\.[A-Za-z]{1,6}(?::\\d{1,7}){0,2})(?![\\w/-])|(?<branch>(?:feature|feat|fix|hotfix|bugfix|release|chore|docs|refactor)\\/[A-Za-z0-9._/-]*[A-Za-z0-9_])(?![\\w/-])|(?<version>v\\d+\\.\\d+(?:\\.\\d+)?(?:-[0-9A-Za-z]+(?:\\.[0-9A-Za-z]+)*)?)(?![\\w.-]*\\w)|(?<sha>[0-9a-f]{7,40})(?![\\w-])|(?<term>t\\d[a-z]{2})(?![\\w-])${known.length ? `|(?<mention>${known.map(esc).join("|")})(?![\\w-])` : ""})`, "g");
  const spans = [];
  let out = "", fence = false, found = 0;
  const put = (text, kind, from = 0, len = text.length) => { if (kind) spans.push({ start: out.length + from, end: out.length + from + len, kind }); out += text; };
  const lines = src.split("\n");
  lines.forEach((line, li) => {
    if (li) out += "\n";
    if (/^\s*(?:```|~~~)/.test(line)) { fence = !fence; out += line; return; }
    if (fence) { out += line; return; }
    const segs = line.split(PILL_KEEP);
    if (segs.some((p, i) => i % 2 === 0 && p.includes("`"))) { out += line; return; } // a stray backtick could pair with a new code span
    segs.forEach((seg, i) => {
      if (!seg) return;
      if (i % 2) {
        const code = /^(`+)([^`]*)\1$/.exec(seg);
        if (code) {
          const c = code[2], tk = code[1].length;
          if (c.startsWith(`${PILL_BOT} `)) return put(seg, "mention", tk, c.length);
          const k = kindOf(c.trim());
          if (k === "sha" && rp) return put(`[${seg}](https://github.com/${rp}/commit/${c.trim()})`, "sha", 1 + tk, c.length);
          return put(seg, k, tk, c.length);
        }
        const link = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(seg);
        if (link && /^file:\/\/\//i.test(link[2]) && link[1]) {
          const lab = link[1], coded = /^(`+)[^`]*\1$/.test(lab);
          return put(coded ? seg : `[\`${lab}\`](${link[2]})`, "path", coded ? 1 + lab.match(/^`+/)[0].length : 2, coded ? lab.replace(/^`+|`+$/g, "").length : lab.length);
        }
        return put(seg, ""); // other links and URLs stay as written
      }
      let at = 0;
      for (const m of seg.matchAll(word)) {
        if (++found > 500) break; // a paste of thousands of #N makes thousands of links: the rest stays plain
        out += seg.slice(at, m.index);
        at = m.index + m[0].length;
        const g = m.groups;
        if (g.ref) { const full = g.ref.includes("/") ? g.ref : byName.get(g.ref.toLowerCase()); if (full) put(`[${m[0]}](https://github.com/${full}/issues/${g.refn})`, "issue", 1, m[0].length); else out += m[0]; }
        else if (g.issue) { if (rp) put(`[${m[0]}](https://github.com/${rp}/issues/${g.issue})`, "issue", 1, m[0].length); else put(m[0], "issue"); }
        else if (g.sha) { if (PILL_SHA.test(g.sha)) put(rp ? `[\`${g.sha}\`](https://github.com/${rp}/commit/${g.sha})` : `\`${g.sha}\``, "sha", rp ? 2 : 1, g.sha.length); else out += m[0]; }
        else if (g.mention) { const lb = pillLabel(label, m[0]); put(`\`${PILL_BOT} ${lb}\``, "mention", 1 + PILL_BOT.length + 1, lb.length); } // #304: the span covers the shown label
        else put(`\`${m[0]}\``, g.path ? "path" : g.branch ? "branch" : g.version ? "version" : "term", 1, m[0].length);
      }
      out += seg.slice(at);
    });
  });
  return { s: out, spans };
}
// What an Enter does in the box: Shift+Enter is a line break, a plain Enter (or Cmd/Ctrl+Enter) sends, any other key nothing.
const enterIntent = (key, shift) => (/^(enter|return)$/i.test(String(key ?? "")) ? (shift ? "newline" : "send") : "");
// The widget may or may not add the line break itself for Shift+Enter, so one is added only when no edit landed around the key press
// (`changedAt`, `at`: ms); and the stray line break a sent Enter leaves in the emptied box is cleared (`sentAt`, `now`).
const needsNewline = (changedAt, at) => !(Number(changedAt) >= Number(at) - 25);
const strayBreak = (value, sentAt, now) => String(value ?? "").length > 0 && String(value).trim() === "" && Number(now) - Number(sentAt) < 200;
// A Korean/Japanese/Chinese IME's confirming Enter reaches the box as a plain Enter (KeyEvent has no composing flag), so the first Enter is held, once, when
// the text was edited within IME_MS before it, or ends in a script an IME composes in; the second Enter (no edit since the held one, give or take the
// commit's own 100 ms edit) sends. `heldAt`: when an Enter was last held (0 = never); `changedAt`, `now`: ms.
const IME_MS = 500;
const IME_TAIL = /[\u1100-\u11FF\u3130-\u318F\uA960-\uA97F\uAC00-\uD7AF\u3040-\u30FF\u3400-\u9FFF]$/;
const imeHold = (value, changedAt, heldAt, now, atEnd = true) => {
  if (Number(heldAt) > 0 && Number(changedAt) <= Number(heldAt) + 100) return false;
  if (Number(now) - Number(changedAt) < IME_MS) return true;
  return atEnd !== false && IME_TAIL.test(String(value ?? "").trimEnd()); // a syllable still being composed sits at the cursor: with the cursor inside the text the tail is settled
};
// The line break the widget itself puts in the box for a held Enter (it may add it before or after the key handler runs): the held Enter
// must not leave it there, or the person sees a blank line appear before the second Enter. `heldAt`, `now`: ms; HELD_BREAK_MS covers both orders.
const HELD_BREAK_MS = 150;
const strayHeld = (value, heldAt, now) => Number(heldAt) > 0 && Number(now) - Number(heldAt) < HELD_BREAK_MS && /\n$/.test(String(value ?? ""));
// The text with its trailing line breaks cut: what "an edit" is measured on (the widget's own line break for an Enter is not an edit).
const editCore = (value) => String(value ?? "").replace(/\n+$/, "");
// #83: Enter sends from any cursor position. The widget may also put its own line break at the cursor (anywhere in the text, not only at the end):
// `strayAt(prev, value)` is where exactly one "\n" was inserted into `prev` (-1 if the change is anything else), `withoutAt` takes it out again,
// `enterPending(enterAt, now)` says an Enter was pressed just before (or up to 25 ms after) `now`, and `atTextEnd(value, cursor)` is whether the
// cursor is at the end of the text (an unknown cursor counts as the end, the careful side for the IME hold).
const strayAt = (prev, value) => {
  const a = String(prev ?? ""), b = String(value ?? "");
  if (b.length !== a.length + 1) return -1;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return b[i] === "\n" && b.slice(0, i) + b.slice(i + 1) === a ? i : -1;
};
const withoutAt = (value, i) => String(value ?? "").slice(0, i) + String(value ?? "").slice(i + 1);
// An Enter pressed with text selected makes the widget REPLACE the selection by "\n" (not insert one): `replacedAt(prev, value)` is {idx, end} when
// `value` is `prev` with the span [idx, end) (at least one character) swapped for one "\n", else null. The span is the selected text to put back.
const replacedAt = (prev, value) => {
  const a = String(prev ?? ""), b = String(value ?? "");
  for (let i = b.indexOf("\n"); i >= 0; i = b.indexOf("\n", i + 1)) {
    const end = a.length - (b.length - i - 1);
    if (end > i && b.slice(0, i) === a.slice(0, i) && b.slice(i + 1) === a.slice(end)) return { idx: i, end };
  }
  return null;
};
const enterPending = (enterAt, now) => Number(enterAt) > 0 && Number(now) - Number(enterAt) >= -25 && Number(now) - Number(enterAt) < HELD_BREAK_MS;
const atTextEnd = (value, cursor) => cursor == null || !Number.isFinite(Number(cursor)) || Number(cursor) >= editCore(value).length;
const holdShown = (changedAt, heldAt) => Number(heldAt) > 0 && Number(changedAt) <= Number(heldAt) + 100; // a held Enter is still waiting for its second one
// The "@query" being typed right before `cursor` (offsets into the box text), or null. Not inside a chip, not in the middle of a word.
function mentionQuery(text, cursor, tokens = []) {
  const before = String(text ?? "").slice(0, cursor);
  const m = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!m) return null;
  const start = before.length - m[2].length - 1;
  if (tokens.some((t) => start >= t.range.start && start < t.range.end)) return null;
  return { start, end: cursor, query: m[2] };
}
// #212: the "/command" being typed at the start of the box (offsets into the box text), or null. Only the first word counts: a "/" later in the text is a path.
function slashQuery(text, cursor) {
  const m = /^(\s*)\/(\S*)$/.exec(String(text ?? "").slice(0, cursor));
  return m ? { start: m[1].length, end: cursor, query: m[2] } : null;
}
// #212: the menu rows for a typed "/query": names that start with it first, then those that contain it (case-insensitive), at most `max`.
function slashMenu(cmds, query = "", max = 8) {
  const q = String(query ?? "").toLowerCase();
  const rows = (cmds ?? []).map((c) => ({ id: c.name, label: c.name, sub: c.desc ?? "", kind: "slash", at: c.name.toLowerCase().indexOf(q) })).filter((r) => r.at >= 0);
  return [...rows.filter((r) => r.at === 0), ...rows.filter((r) => r.at > 0)].slice(0, max).map(({ at, ...r }) => r);
}
// #212: the built-in command (lowercase, as typed) the text starts with, else "". The desk sends it like any line and does NOT block it; the PO terminal runs it and
// shows the result (often a panel that takes every key until it is closed) only there, so the desk opens the terminal preview after such a send. `own` names the
// account/project/plugin commands of the room: a command of the same name there is theirs, not the built-in. Every SLASH_BUILTIN name is in this set.
const SLASH_NATIVE = new Set(["clear", "compact", "init", "review", "model", "cost", "usage", "context", "help", "memory", "resume", "status", "config", "settings", "mcp", "agents", "hooks",
  "permissions", "plugin", "plugins", "login", "logout", "doctor", "export", "bug", "feedback", "terminal-setup", "release-notes", "rewind", "theme",
  "statusline", "ide", "upgrade", "privacy-settings", "output-style", "todos", "tasks", "skills", "keybindings", "add-dir", "vim", "effort", "fast",
  "sandbox", "remote-control", "exit", "quit"]);
function slashNative(text, own = []) {
  const m = /^\s*\/([^\s/]+)(?:\s|$)/.exec(String(text ?? ""));
  const name = m ? m[1].toLowerCase() : "";
  return name && SLASH_NATIVE.has(name) && !(own ?? []).some((n) => String(n).toLowerCase() === name) ? name : "";
}
// The terminal preview of the desk (#212): how many lines of the PO terminal it shows (`hc read --lines`), how often it is read again while open, and the line it
// says when a send did not get into the PO's input (a window of the terminal may be holding the keys).
const TERM_PREVIEW_LINES = 40, TERM_PREVIEW_MS = 2000;
const TERM_STUCK_HINT = "코디네이터 터미널에 창이 떠 있으면 글이 들어가지 않습니다 — 터미널 보기에서 확인하고 Esc 보내기로 닫은 뒤 다시 보내세요.";
// The last `max` lines of a terminal read: CR and control characters (tab kept) dropped, blank lines at the end cut.
function termTail(text, max = TERM_PREVIEW_LINES) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").split("\n");
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.slice(-Math.max(1, Number(max) || TERM_PREVIEW_LINES));
}
// Why the preview's "Esc 보내기" sends nothing ("" when it can): the terminal must be known and running, and not working (Esc would stop its turn). Same safety as remoteClose.
function termEscBlock(term) {
  if (!term) return "코디네이터 터미널의 상태를 읽지 못해 Esc를 보내지 않았습니다";
  if (!term.live) return "코디네이터 터미널이 실행 중이 아니라 Esc를 보내지 않았습니다";
  if (term.status === "working") return "코디네이터가 일하는 중이라 Esc를 보내지 않았습니다(Esc가 작업을 멈춥니다)";
  return "";
}
// #212: the interactive PO terminal as a floating window (Herdr openOverlay {kind: "window"} with a layout of a small bar + a `{terminal: <address>}` block). Esc goes to a terminal block
// (agents use it), so the bar (this mod, props {mode: "termbar"}) has the way to close. The block takes the terminal's `address` (terminals() record: "t7", "<machine>/t7").
const TERM_WIN_KEY = "inbox-po-term", TERM_WIN_W = 0.6, TERM_WIN_H = 0.7, TERM_BAR_PX = 30;
const TERM_WINDOW_HINT = "코디네이터 터미널 창을 띄웠습니다 — 떠 있는 선택창이 있으면 그 창에서 Esc로 닫은 뒤 글을 다시 보내세요.";
// The overlay spec for one terminal record (null without an address: nothing to show). `title` is the bar's PO name.
function termWindowSpec(term, title = "") {
  const address = String(term?.address ?? "").trim();
  if (!address) return null;
  const name = String(title ?? "").trim().slice(0, 60) || address;
  return {
    kind: "window", key: TERM_WIN_KEY, width: TERM_WIN_W, height: TERM_WIN_H,
    layout: { type: "column", children: [
      { type: "block", size: { px: TERM_BAR_PX }, content: { mod: "inbox", props: { mode: "termbar", po: address, title: name } } },
      { type: "block", content: { terminal: address } },
    ] },
  };
}
// The id of the hidden terminal area the installer adds under the desk of the UI-mode layout (install.cjs TERM_AREA_ID), and whether a layout tree (layout()) has it.
const TERM_AREA_ID = "inbox-term";
function termAreaPresent(tree, id = TERM_AREA_ID) {
  const seen = new Set();
  const has = (n) => { if (!n || typeof n !== "object" || seen.has(n)) return false; seen.add(n); return n.id === id || (Array.isArray(n.children) && n.children.some(has)); };
  return has(tree);
}
// How "터미널 보기" shows the PO terminal `po` (an address), best first. `caps` = {area: the layout has the area, overlay: the host has openOverlay}.
//  - {mode: "area", terminal, id}: the area under the desk (`agent.focus {terminal}` then `layout.show {id}`; its agent block shows that terminal),
//  - {mode: "window", spec}: the floating window,
//  - {mode: "preview"}: the read-only screen tail (needs neither).
// Area and window need `terms` (terminals()) to hold that terminal. The bar of the window names the PO by its picker label, else `room`.
function termViewPlan(terms, po, room = "", caps = {}) {
  const addr = String(po ?? "").trim();
  const term = addr ? (Array.isArray(terms) ? terms : []).find((t) => t?.address === addr) : null;
  if (!term) return { mode: "preview", why: addr ? "terminal" : "address" };
  if (caps?.area) return { mode: "area", terminal: addr, id: TERM_AREA_ID };
  const spec = caps?.overlay ? termWindowSpec(term, poList(terms).find((p) => p.address === addr)?.label || room) : null;
  return spec ? { mode: "window", spec } : { mode: "preview", why: "overlay" };
}
// ---- The PO picker. A PO terminal carries the labels role=po and po=<id>; the id is lowercase [a-z0-9-], 1-40 long (never the terminal
// address, which changes on a restart). Everything in the window is for the one picked PO.
const PO_OTHER = "~"; // the pick that holds leaders and reports no live PO owns ("코디네이터 모름"); not a valid id, so it never clashes
// The project a PO terminal is for: its tab's name "PO · <project>" (`where` is "<space> / <tab>"), else "" (the caller falls back to the id).
// The word a hub's tab and row start with (tabs of older sessions may still start with "PO").
const hubWord = () => "코디네이터";
const poProject = (t) => {
  const tab = String(t?.where ?? "").split(" / ").slice(1).join(" / ").trim();
  const m = /^(?:PO|코디네이터)\s*[·:\-]?\s*(\S.*)$/.exec(tab);
  return m ? m[1].trim() : "";
};
// The live PO terminals that have a po id, in terminal order: [{id, address, label, n}]. `label` is the terminal title ("PO · DevNotes"),
// else the id; `n` the live lead-* terminals under it. Two terminals with the same id: the first one is the PO.
// #255: one draw asks the same things of the same terminal list many times (on a busy setup poList ~60 and leaderOwner ~540 times a draw), and Herdr
// stops a draw that runs past about 50 ms ("This view could not be re-rendered"). So while render runs (DRAW.on) these answers are kept per list
// object; render starts each draw with empty maps, and nothing outside a draw keeps them (timers and clicks read the host fresh).
const DRAW = { on: false, po: new WeakMap(), solo: new WeakMap(), idx: new WeakMap(), remote: new WeakMap() };
const drawStart = () => { DRAW.on = true; DRAW.po = new WeakMap(); DRAW.solo = new WeakMap(); DRAW.idx = new WeakMap(); DRAW.remote = new WeakMap(); };
const drawEnd = () => { DRAW.on = false; };
const drawMemo = (map, key, make) => {
  if (!DRAW.on || !key || typeof key !== "object") return make();
  if (map.has(key)) return map.get(key);
  const v = make();
  map.set(key, v);
  return v;
};
// The terminals of a list by name and by address (the first one wins, as list.find does), kept for the draw.
const termIdx = (list) => drawMemo(DRAW.idx, list, () => {
  const byName = new Map(), byAddr = new Map();
  for (const t of list ?? []) {
    if (t?.name != null && !byName.has(t.name)) byName.set(t.name, t);
    if (t?.address != null && !byAddr.has(t.address)) byAddr.set(t.address, t);
  }
  return { byName, byAddr };
});
function poList(terms) { return drawMemo(DRAW.po, terms, () => poListOf(terms)); }
function poListOf(terms) {
  const list = terms ?? [];
  const out = [];
  const kids = new Map(); // live lead-* terminals per parent, counted once (not a filter per PO)
  for (const x of list) if (isAgentName(x?.name) && x.parent) kids.set(x.parent, (kids.get(x.parent) ?? 0) + 1);
  for (const t of list) {
    const id = poId(t);
    if (!id || out.some((p) => p.id === id)) continue;
    const title = String(t.title ?? "").trim();
    out.push({ id, address: t.address, label: poProject(t) || id, title: title && title !== t.name && title !== t.address ? title : "", n: kids.get(t.address) ?? 0 });
  }
  return out;
}
// Which PO a leader belongs to: that PO's id, else PO_OTHER. A live leader belongs to the PO that is its terminal's parent (the terminals are
// the truth: the id a report names may be old); a leader that is not live, to the PO its reports name (`reportPo`),
// even when that PO is off now (#192: its room stays; only a leader nothing names goes to PO_OTHER).
// #226: a leader whose `channel` label (a live leader) or report line (`reportCh`, a leader that is not live) names a channel belongs to that channel's room (its PO, else the
// channel id itself: a direct-mode room with no PO). The channels are set by the desk on every view (setChannelRooms).
let CHANNEL_ROOMS = new Map(); // channel id -> room id
const setChannelRooms = (channels) => { CHANNEL_ROOMS = new Map((channels ?? []).filter((c) => c?.id && !c.deleted).map((c) => [c.id, c.po || c.id])); setHubNames(channels); };
// #475 the terminal names a channel's coordinator gets: po-<id>, coord-<channel name or id> (mediatorName; "-N" when the name was taken).
let HUB_NAMES = new Set();
const setHubNames = (channels) => {
  const slug = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  HUB_NAMES = new Set((channels ?? []).filter((c) => c?.id).flatMap((c) => [`po-${c.id}`, `po-${c.po || c.id}`, `coord-${slug(c.id)}`, `coord-${slug(c.name) || slug(c.id)}`.slice(0, 32).replace(/-+$/, "")]));
};
const isHubName = (n) => { const s = String(n ?? ""); return /^(?:po|coord)-ch-[a-z0-9]+(?:-\d+)?$/.test(s) || HUB_NAMES.has(s) || HUB_NAMES.has(s.replace(/-\d+$/, "")); };
function leaderOwner(terms, leaderName, address, reportPo = "", reportCh = "") {
  const list = terms ?? [];
  const ix = DRAW.on ? termIdx(list) : null; // #255: called for every leader of every room on each draw
  const byName = (n) => (ix ? ix.byName.get(n) : list.find((t) => t.name === n)), byAddr = (a) => (ix ? ix.byAddr.get(a) : list.find((t) => t.address === a));
  const leader = (leaderName && byName(leaderName)) || (address && byAddr(address)) || null;
  const named = CHANNEL_ROOMS.get(leader ? String(leader.labels?.channel ?? "").trim() : String(reportCh ?? "")); // the channel label wins over the parent PO
  if (named) return named;
  return (leader ? poId(leader.parent ? byAddr(leader.parent) : null) : cleanPoId(reportPo)) || PO_OTHER;
}
// The PO shown when the window opens: the last one picked while it is still live (PO_OTHER while something still belongs there), else
// the PO with the most live leaders (the first one on a tie), else PO_OTHER when only that exists, else "".
function choosePick(pos, last, hasOther) {
  const l = String(last ?? "");
  if ((pos ?? []).some((p) => p.id === l) || (l === PO_OTHER && hasOther)) return l;
  const best = (pos ?? []).map((p, i) => ({ p, i })).sort((a, b) => b.p.n - a.p.n || a.i - b.i)[0];
  return best ? best.p.id : hasOther ? PO_OTHER : "";
}

// #57: the room the person picked stays until they pick another. The PO list comes from `terminals()`, which can miss a PO for a moment
// (a redraw, a restart of its pane): `choosePick` would then fall to another room, and the chat box would aim at that PO. A picked room
// that was live within PICK_GRACE_MS is held as a "ghost" room (no PO to send to, but the pick, the draft and the room list stay).
// `liveAt` = the last time `last` was seen live (ms, 0 = unknown). -> {pick, ghost}
const PICK_GRACE_MS = 30000;
function settlePick(pos, last, hasOther, liveAt, now) {
  const l = String(last ?? "");
  const pick = choosePick(pos, last, hasOther);
  if (pick === l || !l || !(liveAt > 0) || now - liveAt >= PICK_GRACE_MS) return { pick, ghost: false };
  return { pick: l, ghost: true };
}
// #192 room lifecycle: a room stays after its PO goes away, gray ("꺼짐") with its history. Pure rules (view() feeds them; nothing here reads a terminal).
// sessionBreaks: where a new Claude session began in a room's lines, [{index, ms, ts}]: the first line of each non-empty `sid` not seen earlier in the room (not the very first sid). A line without sid never breaks; returning to a seen sid does not.
function sessionBreaks(lines) {
  const out = [];
  const seen = new Set();
  (lines ?? []).forEach((x, index) => {
    const sid = typeof x?.sid === "string" ? x.sid : "";
    if (!sid || seen.has(sid)) return;
    if (seen.size) out.push({ index, ms: Number(x.ms) || 0, ts: x.ts });
    seen.add(sid);
  });
  return out;
}
// offRooms: of the ids with history (`histIds`), the ones with no live PO (`liveIds`; a PO whose Claude is gone is not in it). -> {off (shown gray), archived (the 보관함), auto (archived by age; also in archived)}.
// `archive` = {id: archivedAtMs, or -restoredAtMs after 꺼내기}. Archived by hand stays until the room has newer activity (`lastMsById`); archived by age when the room's newest activity
// (or its restore, whichever is later) is more than `days` days old. No activity time = never by age. A live room is never off or archived.
const ROOM_ARCHIVE_DAYS = 7;
function offRooms({ histIds = [], liveIds = [], archive = {}, now = 0, lastMsById = {}, days = ROOM_ARCHIVE_DAYS } = {}) {
  const live = new Set(liveIds ?? []);
  const out = { off: [], archived: [], auto: [] };
  for (const id of new Set(histIds ?? [])) {
    if (live.has(id)) continue;
    const at = Number(archive?.[id]) || 0, last = Number(lastMsById?.[id]) || 0;
    const active = Math.max(last, at < 0 ? -at : 0);
    const auto = active > 0 && Number(now) - active > days * 86400000;
    if (auto) out.auto.push(id);
    (auto || (at > 0 && last <= at) ? out.archived : out.off).push(id);
  }
  return out;
}
// An absolute folder path of any OS: "/x", "C:\x" or "C:/x", "\\server\x" (the sandbox has no node:path).
const isAbsFolder = (p) => typeof p === "string" && /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(p);
// #57: an answer-box draft of a leader that stopped waiting is cleared only after the leader has been gone for DRAFT_GRACE_MS (a leader
// missing from one poll must not wipe what the person was typing). `seen`: leader -> last ms it was waiting. -> the leaders to clear.
const DRAFT_GRACE_MS = 60000;
function staleDrafts(keys, live, seen, now) {
  return [...keys].filter((k) => !live.has(k) && !(now - (seen.get(k) ?? 0) < DRAFT_GRACE_MS));
}
// #226: a Backspace (or Delete) that touched a mention chip takes the whole chip. `prev` / `next` are the box content ({text, tokens}) before and
// after one change, `range` the cursor before it. When the change only removed text and the removed span overlaps a chip of `prev`, the result is
// `prev` without the chip's whole range and its token entry (the other chips shifted), the cursor at the chip's start: {text, tokens, at, gone}.
// null when nothing is to fix (no chip touched, or `next` already is that result). Pure; the host's own handling of a chip is not known here.
function chipErase(prev, next, range = null) {
  const a = String(prev?.text ?? ""), b = String(next?.text ?? "");
  const toks = Array.isArray(prev?.tokens) ? prev.tokens.filter((x) => x?.range && x.range.end > x.range.start) : [];
  const d = a.length - b.length;
  if (!toks.length || !(d > 0)) return null;
  let p = 0; while (p < b.length && a[p] === b[p]) p++;
  let s = 0; while (s < b.length && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const lo = Math.max(0, b.length - s), hi = p; // the removed span starts somewhere in [lo, hi] (repeated characters leave it open)
  if (lo > hi) return null; // not one removed span: a replace, not a delete
  const c = range && range.start === range.end ? Number(range.start) : NaN;
  const st = c - d >= lo && c - d <= hi ? c - d : c >= lo && c <= hi ? c : hi; // a Backspace at the cursor, else a Delete, else the last place
  const hit = toks.filter((x) => x.range.start < st + d && x.range.end > st);
  if (!hit.length) return null;
  const from = Math.min(st, ...hit.map((x) => x.range.start)), to = Math.max(st + d, ...hit.map((x) => x.range.end));
  const text = a.slice(0, from) + a.slice(to);
  const tokens = toks.filter((x) => !hit.includes(x)).map((x) => (x.range.start >= to ? { range: { start: x.range.start - (to - from), end: x.range.end - (to - from) }, token: x.token } : x));
  const left = Array.isArray(next?.tokens) ? next.tokens.length : 0;
  if (b === text && left === tokens.length) return null; // the box already took the whole chip
  return { text, tokens, at: from, gone: to - from };
}
// #74: a draft mirror. Every change of a text box is copied (`mirror`: {text, content, range}); when the box comes back empty without the
// person's own key press (`keyAt`, within DRAFT_KEY_MS) and without a clear of ours (which empties the mirror first), the text is put back.
const DRAFT_KEY_MS = 1000;
// #112: a mirror of ONE character is never taken for a wipe. A Korean/Japanese/Chinese IME that is composing takes the Backspace itself (the key press
// never reaches `keyAt`), so deleting the first, still-composed character empties the box with no key just before it: that is the person's edit, and
// putting the character back made it impossible to delete. (Losing a one-character draft to a rebuild is cheap.)
// #162: select-all + Backspace/Cut/Delete is the person's edit, not a wipe, even when no key reached `keyAt` (the key was older than DRAFT_KEY_MS since
// Cmd+A, or an IME took it). The mirror's range is refreshed on every look (guard), so a mirror whose range covers the whole text means the person had selected it all.
const allSelected = (mirror) => {
  const r = mirror?.range, n = String(mirror?.text ?? "").length;
  return Boolean(r) && n > 0 && Math.min(r.start, r.end) <= 0 && Math.max(r.start, r.end) >= n;
};
// #226: a box whose text was one mention chip (plus spaces) that goes empty is the person's Backspace on the chip, not a wipe (the host may take a chip whole).
const chipOnly = (mirror, value) => {
  if (String(value ?? "") !== "") return false;
  const a = String(mirror?.content?.text ?? ""), toks = Array.isArray(mirror?.content?.tokens) ? mirror.content.tokens : [];
  return toks.some((x) => x?.range && x.range.end > x.range.start && a.slice(0, x.range.start).trim() === "" && a.slice(x.range.end).trim() === "");
};
const draftWiped = (mirror, value, keyAt, now) => Boolean(mirror) && [...String(mirror.text ?? "")].length > 1 && String(value ?? "") === "" && !(Number(now) - Number(keyAt) < DRAFT_KEY_MS) && !allSelected(mirror) && !chipOnly(mirror, value);
// #66 (draft per room): the unsent chat text each room holds while another room is shown. `cur` = what the box holds now {text, content, range, pics};
// leaving `from` stores it there (nothing to keep = the room's entry goes), arriving at `to` takes that room's entry out (it is the box again) and
// returns it as `load` (null = an empty box). A room that was left empty keeps no entry; the map is capped (oldest dropped). Pure (no mutation of `map`).
const ROOM_DRAFTS_MAX = 24;
function swapDraft(map, from, to, cur) {
  const out = new Map(map);
  if (from != null) {
    out.delete(from);
    if (cur && (String(cur.text ?? "") !== "" || (cur.pics ?? []).length > 0)) out.set(from, cur);
  }
  const load = to != null && to !== from ? out.get(to) ?? null : null;
  if (to != null && to !== from) out.delete(to);
  while (out.size > ROOM_DRAFTS_MAX) out.delete(out.keys().next().value);
  return { map: out, load };
}
// #277: does a place hold an unsent draft that is not on screen? `drafts` = roomDrafts (the places NOT shown), `shown` = draftRoom (the box on screen never counts).
// A draft counts when its text is not blank or it has a picture. A place's key: its room id (the channel's main box) or `${room}\u0001t:${thread}` (an open thread).
// #281: the box's chips (an auto-filled "@leader" mention) are not typed text: a draft of chips and spaces alone is not "작성 중".
const draftTyped = (d) => {
  const c = d?.content, toks = Array.isArray(c?.tokens) ? c.tokens.filter((x) => x?.range && x.range.end > x.range.start) : null;
  if (!toks || typeof c.text !== "string") return String(d?.text ?? "").trim() !== "";
  let s = c.text;
  for (const x of [...toks].sort((a, b) => b.range.start - a.range.start)) s = s.slice(0, x.range.start) + s.slice(x.range.end);
  return s.trim() !== "";
};
const draftHeld = (d) => Boolean(d) && ((d.pics ?? []).length > 0 || draftTyped(d));
// #281: one leader thread opens as "lead:<name>" (its card in the main chat) and as "<name>" (the thread list, 받은함): both are the same draft slot.
const draftThreadId = (th) => { const s = String(th ?? ""); return s.startsWith("lead:") ? s.slice(5) : s; };
const draftThreadKey = (room, th) => `${room}\u0001t:${draftThreadId(th)}`;
const draftKept = (drafts, shown, key) => key != null && key !== shown && draftHeld(drafts?.get?.(key));
const threadDraftKept = (drafts, shown, room, ...ths) => room != null && ths.some((th) => th != null && th !== "" && draftKept(drafts, shown, draftThreadKey(room, th)));
const roomDraftKept = (drafts, shown, room) => room != null && [...(drafts?.keys?.() ?? [])].some((k) => (k === room || String(k).startsWith(`${room}\u0001t:`)) && draftKept(drafts, shown, k));
// #285: where in a room the drafts not on screen wait: "" = the channel's main box, else the thread id (a message's key or a leader's name).
const draftSpots = (drafts, shown, room) => room == null ? [] : [...(drafts?.keys?.() ?? [])].filter((k) => (k === room || String(k).startsWith(`${room}\u0001t:`)) && draftKept(drafts, shown, k)).map((k) => (k === room ? "" : String(k).slice(String(room).length + 3)));
// The "@" menu: "@here" first, then the live leaders of the picked PO (`pick`, a PO id; none for PO_OTHER), by shown name. `query`
// filters by hc name or shown name.
function leaderMenu(terms, memo, query = "", limit = 8, pick = "") {
  const list = terms ?? [];
  const q = String(query ?? "").trim().toLowerCase();
  const leaders = list.filter((t) => pick && pick !== PO_OTHER && isAgentName(t?.name) && leaderOwner(list, t.name, t.address) === pick)
    .map((t) => ({ id: t.name, label: leaderName(t.name, t, memo), sub: t.name }))
    .filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i)
    .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0)); // code-unit order: the same on every platform
  return [{ id: "here", label: "here", sub: "" }, ...leaders].filter((x) => !q || x.id.toLowerCase().includes(q) || x.label.toLowerCase().includes(q)).slice(0, limit);
}
// #90 solo mode: with NO live PO and NO live lead-* leader, every plain Claude terminal the hook has written lines for is a room of its own (the room id
// is the terminal's address). One PO or one leader anywhere and the desk is the PO structure again (solo rooms are hidden, nothing else changes).
// The coordinator preset never is a solo desk: no coordinator running yet keeps the channels.
const soloMode = (terms) => drawMemo(DRAW.solo, terms, () => { const l = terms ?? []; if (NAMES.preset === "coordinator") return false; return poList(l).length === 0 && !l.some((t) => isAgentName(t?.name)); });
// A terminal the solo hook records: no agent name, no parent, no role label (the same test the hook makes).
const soloTerm = (t) => Boolean(t?.address) && !isAgentName(t.name) && !t.parent && !t.labels?.role;
// The solo rooms, in terminal order, as poList's rows ({id, address, label, title, n}): a live plain terminal with at least one recorded line
// (`solo` = the collector's {<terminal id>: [lines]}). The name is the terminal's name, else its title, else its address. A closed terminal has no room (its file stays).
function soloRooms(terms, solo) {
  const have = solo ?? {};
  const out = [];
  for (const t of terms ?? []) {
    if (!soloTerm(t) || !Array.isArray(have[t.address]) || !have[t.address].length || out.some((r) => r.id === t.address)) continue;
    const name = String(t.name ?? "").trim(), title = String(t.title ?? "").trim();
    out.push({ id: t.address, address: t.address, label: name || (title && title !== t.address ? title : "") || t.address, title: "", n: 0 });
  }
  return out;
}
// The terminal a line is pasted into: the leader it names (#226: its own live terminal, `lead` = its name), else the picked room's 코디네이터 (`pick`, a PO id).
// {po} or {po:null, why:"orphan"|"many"|"none"}.
function chatTarget(terms, to = [], pick = "") {
  const list = terms ?? [];
  if (to.length) { // #226: a line that names a leader goes straight into that leader's own terminal (one leader per line; there is no PO relay)
    const names = [...new Set(to)];
    if (names.length > 1) return { po: null, why: "many" };
    const term = list.find((t) => t?.name === names[0] && t.address);
    return term ? { po: term.address, lead: term.name } : { po: null, why: "orphan" };
  }
  const p = pick && pick !== PO_OTHER ? poList(list).find((x) => x.id === pick) : null;
  if (p) return { po: p.address };
  const s = pick && pick !== PO_OTHER && soloMode(list) ? list.find((t) => t.address === pick && soloTerm(t)) : null; // #90: a solo room's terminal
  return s ? { po: s.address } : { po: null, why: "none" };
}
// ---- The messenger timeline of one room (= one PO). Everything below is pure.
// `leaders` [{s, owner}]: s = a leader's summary (s.leader, s.items), owner = its room (a PO id or PO_OTHER). `says`: the PO's own lines
// (po/<id>.jsonl). `mine`: what the person sent through the chat box [{ts, ms, text, to, po}]. `waits` [{leader, ts, kind}]: the leaders
// of this room that wait on a decision/verify (ts = the report time of the waited-on ask, "" when no report is known). Entries come
// oldest first: {key, who ("l:<leader>" | "po" | "me"), ms, ts, s?, leader?, it?, text?, to?, waiting?, wait?}. `waiting` marks the report a
// waiting leader is blocked on (it carries the answer buttons); `wait` is a made-up entry for a waiting leader with no report in the
// list (its label alone), placed at `now` (the newest). Reports of kind answered are not messages. #226 (F): a 시작 report is one: the leader's first
// reply in the thread of the message that started it.
const TL_GAP_MS = 5 * 60 * 1000; // the same sender within this gap shares one header
const tlShown = (it) => Boolean(it) && it.kind !== "answered";
// Memo for the text work a redraw repeats (#47): every render compares each of the person's messages with each sent record and strips the
// wrapper tags (regex) of every bubble again; one very long paste made that slow enough that the host cut the render off ("interrupted").
// Keyed by kind + the text itself, bounded (cleared when full). Only for pure functions of the text.
const TL_MEMO_MAX = 2000;
const tlMemo = new Map(); // kind -> Map(text -> result); the text itself is the key (no joined key string built per lookup)
function tlMemoGet(kind, v, make) {
  const s = String(v ?? "");
  let m = tlMemo.get(kind);
  if (!m) tlMemo.set(kind, (m = new Map()));
  let r = m.get(s);
  if (r !== undefined) return r;
  r = make(s);
  if (m.size >= TL_MEMO_MAX) m.clear();
  m.set(s, r);
  return r;
}
// #305: is the result for this text already in the memo? Asks only, never builds (md() decides on it whether a Markdown conversion is still to be paid for).
const tlMemoHas = (kind, v) => tlMemo.get(kind)?.has(String(v ?? "")) === true;
const TL_CUT_MIN = 500;
// #80: the UI mode's text follows Herdr's text size. Every size written in the code is for FONT_BASE (13, Herdr's setting when #80 was made) and is
// multiplied by settings().font_size / FONT_BASE, so 13 looks as before. A missing or odd value is 13; the factor is held within 0.6..2.5.
// #126: the settings window can fix the UI mode's size instead (shared "settings.uiFontSize", persisted by Herdr): a number of px within 10..24 wins over
// Herdr's value; anything else (unset, null, text, out of range) is ignored and the UI mode follows Herdr as before.
const FONT_BASE = 13;
const FONT_KEY = "settings.uiFontSize", FONT_MIN = 10, FONT_MAX = 24;
const fontOverride = (v) => { const n = typeof v === "number" ? v : NaN; return Number.isFinite(n) && n >= FONT_MIN && n <= FONT_MAX ? Math.round(n) : null; };
const fontScale = (st, override) => {
  const o = fontOverride(override);
  if (o !== null) return o / FONT_BASE;
  const n = Number(st?.font_size);
  return Number.isFinite(n) && n > 0 ? Math.min(2.5, Math.max(0.6, n / FONT_BASE)) : 1;
};
// #87: a report that is an announcement (finished / started / resumed / stopped) is drawn as one centered line, not a bubble; the ones that
// need an answer (decision, verify) stay cards. #226 (F): inside a thread they are drawn as the leader's plain replies with a kind tag (reportReply).
const NOTICE_KINDS = new Set(["start", "done", "resume", "stop"]);
const isNotice = (e) => String(e?.who ?? "").startsWith("l:") && Boolean(e.it) && NOTICE_KINDS.has(e.it.kind) && !e.waiting && !e.wait;
// "<name> · <kind> · <first line>" ("kind" = the shown kind word); the first line is the report's headline, whitespace squeezed.
// A headline that is only the kind word (a leader report titled "[leader] 재개") says nothing new: the first non-empty body line takes its place.
const noticeLine = (s) => String(s ?? "").replace(/^\s*\[[^\]]*\]\s*/, "").replace(/\s+/g, " ").trim();
// The body line that stands in for the headline is shown as plain text: leading markdown markers (#'s, quote >, list - * + 1.) are taken off the start of the
// line, and a **bold** or `code` pair is unwrapped, so the user never sees "## " or "**". Nothing mid-line is touched on its own (__init__, a ** b, >= 5 stay).
// A line that is only markers (a "---" rule) or starts a code fence (```) is empty and skipped.
const noticePlain = (l) => {
  let s = String(l ?? "").replace(/\s+/g, " ").trim();
  if (s.startsWith("```")) return ""; // a code fence line says nothing
  for (let p = null; p !== s;) { p = s; s = s.replace(/^(?:#{1,6}(?=\s|$)|>+(?=\s|$)|[-*+](?=\s|$)|\d{1,3}[.)](?=\s|$)|-{3,}$|\*{3,}$|_{3,}$)\s*/, ""); }
  return s.replace(/\*\*(\S|\S.*?\S)\*\*/g, "$1").replace(/`(\S|\S[^`]*?\S)`/g, "$1").replace(/\s+/g, " ").trim();
};
const noticeText = (name, kind, it) => {
  let head = noticeLine(it?.head || it?.lead || it?.title);
  if (!head || head === kind) head = kind === "시작" ? startHead(it?.body) : String(it?.body ?? "").replace(/\r/g, "").split("\n").map(noticePlain).find(Boolean) ?? "";
  return [name, kind, head].filter(Boolean).join(" · ");
};
// #378: a 시작 prompt opens with a "요약:" block (a Korean one-liner, then its non-blank lines) right after the "# Task" heading. -> {title, rest, more}:
// with the block, the card shows it and the prompt is `more` (folded); without, `head` (first plain line, `english` when it has no Hangul) and up to two plain lines in `rest` show, `more` says whether anything is cut.
const START_BLOCK_LINES = 8, START_PREVIEW_LINES = 3, START_PREVIEW_CHARS = 140;
const startCard = (body) => {
  const lines = String(body ?? "").replace(/\r/g, "").split("\n");
  const at = lines.findIndex((l) => /^\s*요약\s*[:：]/.test(l));
  if (at >= 0 && !lines.slice(0, at).some((l) => l.trim() && !/^\s*#/.test(l))) {
    const block = [];
    for (const l of lines.slice(at)) { if (!l.trim() || (block.length && /^\s*#/.test(l)) || block.length >= START_BLOCK_LINES) break; block.push(l.trim()); }
    const title = block[0].replace(/^요약\s*[:：]\s*/, "").trim();
    if (title) return { title, rest: block.slice(1).join("\n"), more: true };
  }
  const kept = lines.map(noticePlain).filter(Boolean);
  const cut = (l) => (l.length > START_PREVIEW_CHARS ? `${l.slice(0, START_PREVIEW_CHARS)}…` : l);
  const shown = kept.slice(0, START_PREVIEW_LINES);
  const head = shown[0] ?? "";
  return { title: "", head: cut(head), english: /[A-Za-z]/.test(head) && !/[가-힣ㄱ-ㅎ]/.test(head), rest: shown.slice(1).map(cut).join("\n"), more: kept.length > shown.length || shown.some((l) => l.length > START_PREVIEW_CHARS) };
};
// The start line in a one-line notice: the card's 요약 title, else the prompt's first plain line, marked when it is English.
const startHead = (body) => { const c = startCard(body); return c.title || (c.head && c.english ? `${c.head} (영어 원문)` : c.head); };
// A line pasted into the PO terminal that another terminal sent (`<hc from="t137 lead-x">`) is that terminal's words, not the person's. -> the sender's
// hc name ("lead-x", the last word of `from`), "" when the line is not such a message.
// #174: a long report is pasted as <pasted_content ...>\n<hc from=...>, so that wrapper may come first.
const hcSender = (text) => { const m = /^\s*(?:<[\\/]{0,2}pasted_content\b[^<>\n]*>\s*)?<hc\s+from="([^"]*)"/.exec(String(text ?? "")); return m ? (m[1].trim().split(/\s+/).pop() ?? "") : ""; };
// #264: an <hc> whose from is a bare terminal id ("t1jm": another room's 코디네이터, an unnamed agent) and not "<id> <name>" (a leader: "t1kt lead-x").
const hcAnon = (text) => { const m = /^\s*(?:<[\\/]{0,2}pasted_content\b[^<>\n]*>\s*)?<hc\s+from="([^"]*)"/.exec(String(text ?? "")); return Boolean(m && m[1].trim() && !/\s/.test(m[1].trim())); };
// A worker report's field lines ("브랜치: x", "검증: y", "인수인계:" + lines under it) as a card's list: each label bold, a line under a bare label nested.
function reportMd(body) {
  let under = false;
  return String(body ?? "").replace(/\r/g, "").split("\n").map((raw) => {
    const l = raw.trim();
    if (!l) return "";
    const m = /^[-*•]?\s*([^:：\s/][^:：/\n]{0,15}?)\s*[:：](?!\/)\s*(.*)$/.exec(l);
    if (m) { under = !m[2]; return `- **${m[1]}**${m[2] ? ` ${m[2]}` : ""}`; }
    return under ? `  - ${l.replace(/^[-*•]\s*/, "")}` : l;
  }).filter(Boolean).join("\n");
}
// A coordinator reply drawn as a report card (the leader cards' look): "# 제목" or a lone "**제목**" first line is the title; "## 라벨" and the project's
// "- **라벨**" outer bullets are section headings (their indented bullets move up one level); beside a choice card (one question with 2+ "N안:" lines; otherwise the lines stay in the text) the option and 추천 lines go.
// -> { title, body, links } or null for a plain chat line (no title and no heading).
function poCardText(text) {
  const OPT = /^\s*(?:[-*]\s*)?(?:\*\*)?[1-3]안(?:\*\*)?\s*(?:[(（\[［][^)）\]］\n]{0,24}[)）\]］])?\s*(?:\*\*)?\s*[:：)]\s*\S/;
  const REC = /^\s*(?:[-*]\s*)?(?:\*\*)?추천(?:\*\*)?\s*[:：]/;
  let lines = String(text ?? "").replace(/\r/g, "").split("\n");
  const view = decisionView(String(text ?? ""));
  if (view?.groups?.length === 1 && view.groups[0].options.length >= 2) lines = lines.filter((l) => !OPT.test(l) && !REC.test(l)); // only when poDecision draws buttons
  let title = "";
  const first = lines.findIndex((l) => l.trim());
  const tm = first >= 0 ? /^\s*(?:#\s+(.+?)|\*\*([^*\n]+)\*\*)\s*$/.exec(lines[first]) : null;
  if (tm) { title = (tm[1] ?? tm[2]).trim(); lines.splice(first, 1); }
  let heads = 0, inSec = false;
  const out = [];
  for (const l of lines) {
    const lab = /^[-*]\s+\*\*([^*\n]+)\*\*\s*[:：]?\s*(.*)$/.exec(l);
    if (lab) { heads++; inSec = true; out.push(`## ${lab[1].trim()}`); if (lab[2]) out.push(lab[2]); continue; }
    const lone = /^\s*\*\*([^*\n]+?)\*\*\s*[:：]?\s*$/.exec(l); // a bold line of its own ("**방법 두 가지**") is a section head too
    if (lone) { heads++; inSec = false; out.push(`## ${lone[1].trim()}`); continue; }
    if (/^#{2,3}\s+\S/.test(l)) { heads++; inSec = false; out.push(l.replace(/^###/, "##")); continue; }
    if (inSec && /^ {2,4}\S/.test(l)) { out.push(l.replace(/^ {2,4}/, "")); continue; }
    if (/^\S/.test(l)) inSec = false;
    out.push(l);
  }
  if (!title && !heads) return null;
  const body = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const links = [...new Set(String(text ?? "").match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g) ?? [])].slice(0, 4);
  return { title, body, links };
}

// #434: a worker report as a coordinator card (poCardText): its title without "[이름]" on top (none when it is only a kind word, which the bubble's tag
// already says), each top-level "라벨: 값" line (a short label, outside a code block) one section. A first body line that repeats the title is dropped.
// -> { title, body, links } or null when it has neither a title nor a section.
function reportCardText(title, body) {
  const head = String(title ?? "").replace(/^\s*\[[^\]]*\]\s*/, "").replace(/\*/g, "").trim();
  const src = String(body ?? "").replace(/\r/g, "").replace(/^\s+/, "").split("\n");
  if (head && src[0].replace(/\*/g, "").trim() === head) src.shift();
  const shown = /^(결정 필요|확인 요청|최종 확인 요청|완료|시작|멈춤|중단|재개|자동 전달|알림)$/.test(head) ? "" : head;
  let fence = false;
  const lines = src.map((l) => {
    if (/^\s*```/.test(l)) { fence = !fence; return l; }
    const m = fence ? null : /^(?:[-*•]\s+)?([^\s:：/*`#\[][^:：/*`\n]{0,15}?)\s*[:：](?:\s+(.*))?$/.exec(l);
    return m ? `- **${m[1]}**${m[2] ? `: ${m[2]}` : ""}` : l;
  });
  return poCardText(`${shown ? `**${shown}**\n` : ""}${lines.join("\n")}`);
}
// #434: a card text's parts for the desk card (poCard): "## 라벨" a heading, a ``` block code, the lines between them one Markdown part.
function cardParts(body) {
  const parts = [];
  let prose = [], code = null;
  const flush = () => { const md = prose.join("\n").trim(); if (md) parts.push({ t: "prose", md }); prose = []; };
  for (const l of String(body ?? "").split("\n")) {
    if (code) { if (/^\s*```/.test(l)) { parts.push({ t: "code", text: code.join("\n") }); code = null; } else code.push(l); continue; }
    if (/^\s*```/.test(l)) { flush(); code = []; continue; }
    const h = /^#{1,3}\s+(.+)$/.exec(l);
    if (h) { flush(); parts.push({ t: "h", text: h[1].trim() }); continue; }
    prose.push(l);
  }
  if (code) parts.push({ t: "code", text: code.join("\n") });
  flush();
  return parts;
}
// #434: a report's card in poCard's shape; the report's own PR link joins the card's PR buttons.
function reportCard(title, body, link = "") {
  const c = reportCardText(title, body);
  if (!c) return null;
  const pr = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(String(link ?? "")) ? [String(link)] : [];
  const urls = [...new Set([...pr, ...c.links])].slice(0, 4);
  return { title: c.title, parts: cardParts(c.body), links: urls.map((url) => ({ url, label: `PR #${url.split("/").pop()}` })) };
}
// #434: a worker's own line to the 코디네이터 ("[이름] 완료" first, then "브랜치: x" lines) as a card when it has a section; null for a plain line.
function sayCard(title, body) {
  const t = String(title ?? "");
  const c = reportCard(/^\s*\[[^\]]*\]/.test(t) ? t : "", body);
  return c && c.parts.some((p) => p.t === "h") ? c : null;
}

// hc's own notice pasted into the coordinator ("t1pn <title> exited (exit 127). Last lines:\n...\nRead: hc read t1pn"): no line of the person. -> one Korean
// line for a divider row, "" when the text is not such a notice.
function hcExitNotice(text) {
  const m = /^\s*(t[a-z0-9]+)\s+([^\n]*?)\s+exited\s+\(exit\s+(-?\d+)\)\.?\s*(?:Last lines:)?([\s\S]*)$/i.exec(String(unwrapTags(text) ?? ""));
  if (!m) return "";
  const name = m[2].replace(/^[^\p{L}\p{N}#]+/u, "").trim() || m[1];
  const tail = m[4].split("\n").map((l) => l.trim()).filter((l) => l && !/^Read:\s*hc read/i.test(l));
  const why = m[3] === "0" ? "" : m[3] === "127" || tail.some((l) => /No such file or directory|command not found/i.test(l)) ? "실행 파일을 찾지 못해 시작하지 못함" : cutHead(tail[tail.length - 1] ?? "", 80);
  return `${m[3] === "0" ? "" : "⚠️ "}터미널 종료: ${name} (exit ${m[3]}${why ? `, ${why}` : ""})`;
}
const HANDOFF_NOTICE = "다른 코디네이터에게 인수인계합니다";
// hc-handoff.sh types "/coordinator resume" into the successor with hc keys: a command, not a line of the person.
function handoffNotice(text) { return /^\s*[/$]coordinator\s+resume\s*$/.test(String(text ?? "")) ? HANDOFF_NOTICE : ""; }
const HC_REPORT_MS = 5 * 60 * 1000; // an hc line and the report it carries are written within this gap
// Is this <hc> line a copy of that report? Its words (wrapper and a leading "[leader]" tag removed, spaces squeezed, case ignored) must overlap the
// report's title / head / lead (one contains the other, at least 3 characters): the same leader within 5 minutes is not enough, since an unrelated
// message of that leader (a question, say) must stay on the desk.
// #210: how sure the match is: 2 = the card's whole words or its kind line ("결정 필요") open the line, 1 = only some words overlap, 0 = not that report.
// #226: the squeezed words of an <hc> line and of a report are made once, not per pair: hcCopyOf pairs each line with each report of its leader, and
// redoing this for every pair on every draw pushed a real history past the host's time for one render. A line is kept by its text (tlMemoGet), a
// report's forms on its item object (made again when its title / body / head / lead are not the same values).
const hcSq = (v) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase().replace(/^\[[^\]]*\]\s*/, "");
const hcBody = (text) => tlMemoGet("h", text, (s) => hcSq(unwrapTags(s)));
const HC_FORMS = new WeakMap();
function hcForms(it) {
  const t = it?.title, b = it?.body, h = it?.head, l = it?.lead, keep = it !== null && typeof it === "object";
  const f = keep ? HC_FORMS.get(it) : undefined;
  if (f && f.t === t && f.b === b && f.h === h && f.l === l) return f;
  const out = { t, b, h, l, whole: hcSq(`${t ?? ""} ${b ?? ""}`), kind: hcSq(t), words: [t, h, l].map(hcSq).map((r) => r.replace(/…$/, "").trim()).filter((r) => r.length >= 3) };
  if (keep) HC_FORMS.set(it, out);
  return out;
}
const hcMatch = (text, it) => {
  const body = hcBody(text);
  if (body.length < 3) return 0;
  const f = hcForms(it);
  // the card's own words, whole: the hc line is "[leader] title" + body, so a short title ("재개") alone is too short to match and the lead is cut with "…"
  const whole = f.whole;
  const cut = body.endsWith("…") ? body.slice(0, -1).trim() : ""; // the hook keeps 2000 characters and ends such a line with "…"
  if (whole.length >= 3 && (body === whole || whole.includes(body) || (cut.length >= 3 && whole.startsWith(cut)))) return 2;
  // a report line is "[leader] <kind>" + its text: when the card's own kind line ("결정 필요", "재개") opens the hc line, it is that report, whatever else
  // was cut, reflowed or reworded on the way (the same leader and the 5 minutes are checked by the caller, one card covers one line)
  const kind = f.kind;
  if (kind.length >= 2 && kind.length <= 24 && (body === kind || body.startsWith(`${kind} `))) return 2;
  return f.words.some((r) => body.includes(r) || r.includes(body)) ? 1 : 0;
};
const hcSame = (text, it) => hcMatch(text, it) > 0;
// The PO hook's copy of a submitted line (kind "me") against a desk record: compared without wrapper tags, whitespace squeezed, and (second chance) by words +
// pictures; a hook line ending in "…" (the hook keeps 2000 characters, #49) matches a record that starts with what is left. The hook line is the proof that a
// line really reached the PO's model, whatever the desk's own status says.
const tlNorm = (v) => cutHead(String(v ?? "").replace(/\s+/g, " ").trim(), 2000);
const tlFull = (v) => tlMemoGet("f", v, (s) => tlNorm(unwrapTags(s)));
const tlCore = (v) => tlMemoGet("c", v, (s) => { const sp = splitImgs(s); const sf = splitFiles(sp.text); return `${tlNorm(sf.text)}|${sp.imgs.join(",")}${sf.files.length ? `|${sf.files.join(",")}` : ""}`; });
// "" when the line is not such a cut (a short line that merely ends in "…" must not hide a longer send).
// The hook cuts the wrapped paste at 2000 characters, so the cut often lands inside the closing tag ("…\n</pasted_…"): a half tag at the end is not text the desk
// record has, so it is dropped before the prefix is compared (unwrapTags only strips whole tags).
const TL_HALF_TAG = /[ \t\n]*<\\?\/?[A-Za-z_]{0,14}$/;
const tlCut = (v) => { const s = String(v ?? ""); if (!s.endsWith("…")) return ""; const p = tlFull(s.slice(0, -1).replace(TL_HALF_TAG, "")); return p.length >= TL_CUT_MIN ? p : ""; };
const hookKey = (v) => ({ t: tlFull(v), c: tlCore(v), p: tlCut(v) });
const tlMatches = (k, m) => tlFull(m.line) === k.t || tlFull(m.text) === k.t || (k.c.length > 1 && (tlCore(m.line) === k.c || tlCore(m.text) === k.c)) || (k.p && (tlFull(m.line).startsWith(k.p) || tlFull(m.text).startsWith(k.p)));
// A hook line belongs to a desk record when it came from up to 11 minutes (the Enter button's life) after the record's time to 1 minute before it.
const tlWindow = (xms, mms, back = 60000) => (xms - mms) >= -back && (xms - mms) <= 11 * 60000;
// recs = [{ms, text}] (the PO's "me" lines); m = the desk record ({line, text, ms}); since = where its window starts (default: the record's own time).
// True when the PO's hook saw that record's text submitted (#111: a send that looked failed but reached the PO is proven by this). `back` = how far before `since` a line still counts (the send path passes a few seconds: an identical line from before this send, e.g. a repeated "네", proves nothing).
function hookProved(recs, m, since = Number(m?.ms ?? m?.at) || 0, back = 60000) {
  return (recs ?? []).some((x) => x && typeof x.text === "string" && tlWindow(Number(x.ms) || 0, since, back) && tlMatches(hookKey(x.text), m ?? {}));
}
// #87/#210: which hub lines (`says` indexes, kind me with a sender) are a report's <hc> copy -> Map(index -> that report of `reps` [{leader, ms, it}]).
// One report covers one such line. Lines whose kind line or whole words match a report are paired first, word overlap only after: a 시작 line that merely
// mentions "결정 필요" must not take the decision card's place and leave the real copy drawn.
function hcCopyOf(reps, says) {
  const copy = new Map();
  const lines = (says ?? []).map((x, i) => ({ x, i, from: x?.me ? x.from || hcSender(x.text) : "" })).filter((l) => l.from); // the live data carries the sender (parsePoLines): its text has no <hc> wrapper left
  const used = new Set();
  const byLead = new Map(); // leader -> the indexes of its reports in `reps`, ascending (the scan order below, so a tie in time goes to the same report as a scan of all)
  reps.forEach((p, k) => { const b = byLead.get(p.leader); if (b) b.push(k); else byLead.set(p.leader, [k]); });
  for (const need of [2, 1]) for (const { x, i, from } of lines) {
    if (copy.has(i)) continue;
    let r = -1; // the nearest in time among the reports of that leader this line can be a copy of (two reports of one kind in a row: each line takes its own)
    for (const k of byLead.get(from) ?? []) { const p = reps[k]; if (!used.has(k) && Math.abs(x.ms - p.ms) <= HC_REPORT_MS && hcMatch(x.text, p.it) >= need && (r < 0 || Math.abs(x.ms - p.ms) < Math.abs(x.ms - reps[r].ms))) r = k; }
    if (r >= 0) { used.add(r); copy.set(i, reps[r]); }
  }
  return copy;
}
// #226: a leader's line the hub received as <hc from=...> that is no report's copy: the leader's own words (kind say) or an auto-forward (kind auto).
// #226: a report a leader sent the hub only as <hc from=...> (no formal item in this room) whose first line is "[name] 시작 / 재개 / 멈춤": still that report
// (its kind), so the thread shows it as the leader's reply (isReply) and it never folds away with the raw lines (isRaw). Its words follow that line.
const HC_REPORT = { "시작": "start", "재개": "resume", "멈춤": "stop" };
const hcReport = (e) => Boolean(e?.hc) && Object.values(HC_REPORT).includes(e?.it?.kind);
function hcLineItem(x) {
  const body = unwrapTags(x.text).trim();
  const first = body.split("\n")[0].trim();
  const auto = /^\[[^\]]*\]\s*자동 전달/.test(first);
  const rep = /^\[[^\]]*\]\s*(시작|재개|멈춤)\s*$/.exec(first);
  if (rep) return { kind: HC_REPORT[rep[1]], ts: x.ts, ms: Number(x.ms) || 0, title: first, body: body.split("\n").slice(1).join("\n").trim() };
  return { kind: auto ? "auto" : "say", ts: x.ts, ms: Number(x.ms) || 0, title: first, body: auto ? body.split("\n").slice(1).join("\n").trim() : body.replace(/^\[[^\]]*\]\s*/, "") };
}
// #226 (F): one report = one entry. A 코디네이터 (hub) line that only restates a leader's report is not drawn and not counted: the report is already the
// leader's own reply in its thread. Dedupe key, in order:
//  (1) the hook's prompt id: the hub's reply (`pid`) to the prompt that was a formal report's <hc> copy restates it;
//  (2) without one: the newest formal report at most RESTATE_MS before the line whose leader name and kind word ("결정 필요", "완료", "Opus 필요" ...)
//      the line both names.
// Only formal reports (herdr-team.sh report: the leader's summary items) are keys: a leader's raw line to the hub (<hc> say, 자동 전달) is hidden in the
// thread (rawFold), so the 코디네이터's words about it are the one copy the person reads.
// Either way the line is dropped only when it adds nothing beyond the card: at most RESTATE_EXTRA of its words, and at most a quarter of them, are not
// found in the card's leader / title / body / link / kind word (words of 2+ characters, a trailing particle cut off, relay filler like "보고" ignored).
// A line that adds a recommendation, a question or an answer stays.
const RESTATE_MS = 10 * 60 * 1000, RESTATE_EXTRA = 2;
const REPORT_WORD = { start: "시작", decision: "결정 필요", verify: "최종 확인 요청", done: "완료", stop: "멈춤", resume: "재개", auto: "자동 전달" };
const RESTATE_FILL = new Set(["보고", "보고가", "보고를", "보고입니다", "워커", "워커가", "워커의", "왔습니다", "보냈습니다", "받았습니다", "올렸습니다", "했습니다", "입니다", "요청", "전달", "알림", "내용", "from"]);
// the names a line may call a leader by: its hc name, that without "lead-", and (in the app) its shown session name
const leadNames = (l) => [...new Set([String(l ?? ""), (String(l ?? "").startsWith("lead-") ? String(l).slice(5) : ""), typeof shortName === "function" ? String(shortName(l) ?? "") : ""].filter((n) => n.length >= 2))];
const reportWord = (it) => REPORT_WORD[it?.kind] ?? (noticeLine(it?.title) || "알림");
const restateSq = (v) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase();
// the words a restating line may use: the report's leader names, title, head, lead, body, link and kind word (restatedSays makes it once per report)
const restateCard = (r) => { const it = r?.it ?? {}; return restateSq(`${leadNames(r?.leader).join(" ")} ${it.title ?? ""} ${it.head ?? ""} ${it.lead ?? ""} ${it.body ?? ""} ${it.link ?? ""} ${reportWord(it)}`); };
// a hub line's words, kept by its text (read only)
const restateWords = (text) => tlMemoGet("w", text, (s) => restateSq(unwrapTags(s)).split(/[\s.,:;!?()[\]{}"'`*_~>#|/\\<=·…—]+/).filter((w) => w.length >= 2));
// a word with its trailing particle cut off (kept by the word: the regex ran for every word of every hub line on every call)
const restateStem = (w) => tlMemoGet("st", w, (s) => s.replace(/(으로|에서|에게|께서|은|는|이|가|을|를|의|에|도|로|과|와|요)$/, ""));
// the decision per (line text, card), kept on the report's item while its card is the same string (a redraw of a room asks the same pairs again)
const restateMemo = new WeakMap(), RESTATE_MEMO_MAX = 400;
function restates(text, r, card = restateCard(r)) {
  const it = r?.it, keep = it && typeof it === "object";
  let m = null;
  if (keep) {
    let e = restateMemo.get(it);
    if (!e || e.card !== card) restateMemo.set(it, (e = { card, m: new Map() }));
    m = e.m;
    const hit = m.get(text);
    if (hit !== undefined) return hit;
  }
  const words = restateWords(text);
  let res = false;
  if (words.length) {
    const extra = words.filter((w) => !RESTATE_FILL.has(w) && !card.includes(w) && !(restateStem(w).length >= 2 && card.includes(restateStem(w))));
    res = extra.length <= RESTATE_EXTRA && extra.length * 4 <= words.length;
  }
  if (m) { if (m.size >= RESTATE_MEMO_MAX) m.clear(); m.set(text, res); }
  return res;
}
// -> the indexes of `says` (hub lines, not me) that restate a report of `reps` (see above). `copy` = hcCopyOf(reps, says).
function restatedSays(reps, says, copy) {
  const formal = (r) => r?.it && r.it.kind !== "auto"; // raw traffic (자동 전달) is no key: the 코디네이터's summary of it stays
  const pidRep = new Map(), drop = new Set();
  // a report's names, kind word and card are made once per call, not once per hub line (one call sees one names profile)
  const cands = (reps ?? []).filter(formal).map((c, i) => ({ c, i, ms: Number(c.ms) || 0, names: null, word: null })), cards = new Map();
  const sorted = [...cands].sort((a, b) => a.ms - b.ms || a.i - b.i);
  const lowerMs = (t) => { let lo = 0, hi = sorted.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid].ms < t) lo = mid + 1; else hi = mid; } return lo; };
  const plain = !cands.every((k) => Number.isFinite(k.ms)) || !(says ?? []).every((x) => !x || Number.isFinite(Number(x.ms) || 0)); // an odd time (Infinity): scan every report, as before
  const cardOf = (r) => { let k = cards.get(r); if (k === undefined) cards.set(r, (k = restateCard(r))); return k; };
  for (const [i, r] of copy) { const x = says[i]; if (x?.pid && formal(r)) pidRep.set(x.pid, r); }
  for (const [i, x] of (says ?? []).entries()) {
    if (!x || x.me) continue;
    const ms = Number(x.ms) || 0;
    let r = x.pid ? pidRep.get(x.pid) : null;
    if (!r) {
      const text = String(x.text ?? "");
      // only the reports from RESTATE_MS before the line up to it can match (`sorted` by time, binary search; 1ms of slack, the exact test below decides); the
      // matches are folded in the reports' own order, so the newest one wins and a tie keeps the first, as a plain scan of every report did
      const hit = [];
      if (plain) { for (const k of cands) hit.push(k); }
      else { for (let j = lowerMs(ms - RESTATE_MS - 1); j < sorted.length && sorted[j].ms <= ms + 1; j++) hit.push(sorted[j]); hit.sort((a, b) => a.i - b.i); }
      const named = new Map(), worded = new Map(); // leader -> does the line name it, kind word -> is it in the line (reports share the answers)
      for (const k of hit) {
        const d = ms - k.ms;
        if (d < 0 || d > RESTATE_MS) continue;
        const who = k.c.leader;
        let nm = named.get(who);
        if (nm === undefined) named.set(who, (nm = (k.names ??= leadNames(who)).some((n) => text.includes(n))));
        if (!nm) continue;
        const w = (k.word ??= reportWord(k.c.it));
        let wh = worded.get(w);
        if (wh === undefined) worded.set(w, (wh = text.includes(w)));
        if (!wh) continue;
        if (!r || k.c.ms > r.ms) r = k.c;
      }
    }
    if (r && restates(x.text, r, cardOf(r))) drop.add(i);
  }
  return drop;
}
function timeline(room, leaders, says, mine, waits = [], now = 0) {
  const out = [];
  const seen = new Set();
  for (const { s, owner } of leaders ?? []) {
    if (owner !== room) continue;
    for (const it of s?.items ?? []) {
      const key = `l|${s.leader}|${it.ts}|${it.kind}`; // two reports of one second (a verify and a decision) are two cards
      if (!tlShown(it) || seen.has(key)) continue;
      seen.add(key);
      const w = (waits ?? []).find((x) => x.leader === s.leader && x.ts === it.ts);
      out.push({ key, who: `l:${s.leader}`, ms: Number(it.ms) || 0, ts: it.ts, s, leader: s.leader, it, ...(w ? { waiting: w.kind } : {}) });
    }
    for (const x of s?.subs ?? []) { // a worker's subagent ask / answer (subchat.cjs): a bubble in its thread only, never unread, never a report
      if (!x?.key || seen.has(x.key)) continue;
      seen.add(x.key);
      out.push({ key: x.key, who: `l:${s.leader}`, ms: Number(x.ms) || 0, ts: x.ts, s, leader: s.leader, sub: true, it: { kind: "sub", ts: x.ts, ms: Number(x.ms) || 0, title: "", body: x.text, task: x.title ?? "", from: x.from, to: x.to, type: x.type, ask: Boolean(x.ask), rx: x.rx ?? [] } });
    }
  }
  for (const w of waits ?? []) {
    if (out.some((e) => e.leader === w.leader && e.it?.ts === w.ts)) continue;
    const s = (leaders ?? []).find((l) => l.owner === room && l.s?.leader === w.leader)?.s ?? { leader: w.leader, items: [] };
    out.push({ key: `w|${w.leader}`, who: `l:${w.leader}`, ms: Number(now) || 0, ts: "", s, leader: w.leader, waiting: w.kind, wait: true });
  }
  // A line the person typed into the PO terminal itself arrives from the PO hook as {me: true} and is shown as their own bubble. The desk's
  // own sends are pasted into that terminal too, so the hook sees them as well: such a line is dropped when a desk record that reached the PO
  // (not failed / nopane / gone) has the same text (its `line` or its `text`, whitespace ignored) and came from up to 11 minutes (the Enter
  // button's life) before to 1 minute after it. One desk record covers one typed line.
  // A record the desk marked failed / nopane / gone did not reach the PO as far as the desk knew, so it is matched only after every other record (a hand
  // retyped copy must not turn a failed bubble "sent" while a good record has the same text). When the hook did see its text (#111: the desk's check of
  // the PO's screen can miss a line the PO queued while it was busy), the record IS delivered: it is covered like any other and shown "sent".
  const DESK_BAD = ["failed", "nopane", "gone"];
  const own = (mine ?? []).filter((m) => m.po === room);
  const sentBy = own.filter((m) => !DESK_BAD.includes(m.status)).concat(own.filter((m) => DESK_BAD.includes(m.status)));
  const proven = new Set();
  const pidOf = new Map(); // desk record -> the prompt id of the hook line it matched (#237: a PO reaction names the prompt)
  const taken = new Set();
  const full = tlFull, core = tlCore, cut = tlCut;
  // The PO's reply to a line the desk sent to a leader (#58): the hook gives a prompt and its reply the same pid, and the prompt matched a desk
  // record that has a `to`. Only the 1:1 view reads it (`about`); the bubble does not say "→ leader", since the reply is to the person.
  const about = new Map();
  const fwdOf = new Map(); // desk record -> the forwards of the hook line it matched (the hook line is not drawn then, so the mark moves onto the desk bubble)
  if (room && room !== PO_OTHER) for (const b of sessionBreaks(says)) out.push({ key: `sep|${b.ms}`, who: "sep", ms: b.ms, ts: b.ts, text: `새 세션 시작 · ${NAMES.preset === "coordinator" ? "코디네이터" : "중재자"}`, wait: true }); // #192: a divider where a new Claude session began (wait: it never counts as unread)
  // #87: the PO hook also records a leader's report that arrived as `<hc from=...>`; the report is already on the desk (card or notice), so that copy is not a bubble of the person. One report covers one such line (hcCopyOf).
  // #226 (F): a hub line that only restates a report is not drawn either (restatedSays).
  let hcCopies = new Set(), restated = new Set(); // indexes into `says`
  const turns = []; // #259: the hook's me / say lines in file order ({pid, ms, hc (leader traffic), rec (desk record), ent (the entry drawn)}), paired below
  if (room && room !== PO_OTHER) {
    const reps = out.filter((e) => e.it).map((e) => ({ leader: e.leader, ms: e.ms, it: e.it })); // every shown report, 시작 included
    const copy = hcCopyOf(reps, says);
    hcCopies = new Set(copy.keys());
    restated = restatedSays(reps, says, copy);
  }
  if (room && room !== PO_OTHER) for (const [n, x] of (says ?? []).entries()) {
    if (x.me) {
      if (hcCopies.has(n)) { turns.push({ me: true, pid: x.pid, ms: Number(x.ms) || 0, hc: true, from: x.from || hcSender(x.text) }); continue; }
      const k = hookKey(x.text);
      const i = sentBy.findIndex((m, j) => !taken.has(j) && tlWindow(x.ms, Number(m.ms) || 0) && tlMatches(k, m));
      if (i >= 0) { taken.add(i); proven.add(sentBy[i]); turns.push({ me: true, pid: x.pid, ms: Number(x.ms) || 0, rec: sentBy[i] }); if (x.pid) pidOf.set(sentBy[i], x.pid); if (x.pid && sentBy[i].to) about.set(x.pid, sentBy[i].to); if (x.fwd?.length) fwdOf.set(sentBy[i], x.fwd); continue; }
      const exit = hcExitNotice(x.text) || handoffNotice(x.text);
      if (exit) { out.push({ key: `sys|${x.ms}|${x.text}`, who: "sep", sys: true, ms: Number(x.ms) || 0, ts: x.ts, text: exit, wait: true }); turns.push({ me: true, pid: x.pid, ms: Number(x.ms) || 0, hc: true }); continue; }
      const from = x.from || hcSender(x.text);
      if (from) { // #226: a leader's line the hub received as <hc from=...> that matched no report: the leader's own (an auto-forward is a status, see msgThreads), never "나"
        const s = (leaders ?? []).find((l) => l.owner === room && l.s?.leader === from)?.s ?? { leader: from, items: [] };
        const anon = Boolean(x.anon) || hcAnon(x.text); // #264: no leader of this room, kept out of the person's threads (parsePoLines sets x.anon: the live text has no <hc> wrapper left)
        out.push({ key: `hc|${x.ms}|${from}|${x.text}`, who: `l:${from}`, ms: Number(x.ms) || 0, ts: x.ts, s, leader: from, hc: true, ...(anon ? { anon } : {}), it: hcLineItem(x) });
        turns.push({ me: true, pid: x.pid, ms: Number(x.ms) || 0, hc: true, from, anon });
        continue;
      }
      const ent = { key: `me|${x.ms}|${x.text}`, who: "me", id: "", at: Number(x.ms) || 0, ms: Number(x.ms) || 0, ts: x.ts, text: unwrapTags(x.text), to: "", kind: "chat", status: "sent", typed: true, ...(x.pid ? { pid: x.pid } : {}), ...(x.imgs?.length ? { imgs: x.imgs } : {}), ...(x.files?.length ? { files: x.files } : {}), ...(x.fwd?.length ? { fwd: x.fwd } : {}) };
      out.push(ent);
      turns.push({ me: true, pid: x.pid, ms: ent.ms, ent });
      continue;
    }
    if (restated.has(n)) { turns.push({ pid: x.pid, ms: Number(x.ms) || 0 }); continue; } // #226 (F): only restates a report that is already the leader's reply (#259: it still answered a prompt)
    const po = { key: `po|${x.ms}|${x.text}`, who: "po", ms: Number(x.ms) || 0, ts: x.ts, text: unwrapTags(x.text), to: x.to || "", ...(!x.to && x.pid && about.get(x.pid) ? { about: about.get(x.pid) } : {}), ...(x.card ? { card: x.card } : {}) };
    out.push(po);
    turns.push({ pid: x.pid, ms: po.ms, ent: po });
  }
  const recEnt = new Map(); // desk record -> the entry drawn for it
  for (const x of mine ?? []) if (x.po === room) { const ent = { key: `me|${x.ms}|${x.text}`, who: "me", id: x.id || "", at: Number(x.at ?? x.ms) || 0, ms: Number(x.ms) || 0, ts: x.ts, text: x.text, to: x.to || "", ...(x.tos?.length ? { tos: x.tos } : {}), kind: x.kind || "chat", ...(x.direct ? { direct: true } : {}), ...(x.re ? { re: String(x.re) } : {}), status: proven.has(x) ? "sent" : liveStatus(x.status || "sent", x.at ?? x.ms, now), ...(x.imgs?.length ? { imgs: x.imgs } : {}), ...(x.files?.length ? { files: x.files } : {}), ...(fwdOf.get(x)?.length ? { fwd: fwdOf.get(x) } : {}), ...(pidOf.get(x) ? { pid: pidOf.get(x) } : {}), ...(x.phone ? { phone: true } : {}), ...(x.rq ? { rq: String(x.rq) } : {}) }; out.push(ent); recEnt.set(x, ent); }
  // #260: a card the person already answered is no longer waiting, though the leader's wait label is still set (waitAnswered).
  const lines = out.filter((e) => e.who === "me");
  for (const e of out) if (e.waiting && !e.wait && waitAnswered(e.leader, e.ms, lines)) delete e.waiting;
  // Two entries with the same key (the same text at the same ms) would share one element id: the later ones get a #n suffix.
  const used = new Map();
  for (const e of out) {
    const n = used.get(e.key) ?? 0;
    used.set(e.key, n + 1);
    if (n) e.key = `${e.key}#${n}`;
  }
  // #259: a hook `say` answers one of the person's `me` lines; the 코디네이터's reply goes to the thread of the one it answers (`ans` = that entry's final key). The hook gives a
  // prompt typed while a turn runs the pid of that running turn, and the reply to the queued line comes later under a new pid with no `me` line of its own. So a say with
  // pid P answers (a) the oldest unanswered me line of pid P, else (b) the oldest unanswered me line of a pid that already had its say (a leftover queued line), else
  // nothing (the old placement stays). A leader's traffic (<hc>) is a line in the queue but never an answer target (#264: the say answering it gets hcFrom = its sender). A pid that never said (an interrupted turn) leaves no
  // leftover, and a leftover older than a line that was just answered is dropped (its answer, if any, was folded into an earlier reply).
  const waiting = [], said = new Set();
  for (const t of turns) {
    if (t.me) { waiting.push(t); continue; }
    if (!t.pid) continue;
    let i = waiting.findIndex((m) => m.pid === t.pid);
    const direct = i >= 0;
    if (!direct) i = waiting.findIndex((m) => m.pid && said.has(m.pid) && m.ms <= t.ms);
    said.add(t.pid);
    if (i < 0) continue;
    const [m] = waiting.splice(i, 1);
    if (direct) for (let j = waiting.length - 1; j >= 0; j--) if (waiting[j].pid !== t.pid && waiting[j].ms < m.ms) waiting.splice(j, 1);
    const target = m.hc ? null : m.ent ?? recEnt.get(m.rec);
    if (t.ent && target) t.ent.ans = target.key;
    else if (t.ent && m.hc) { t.ent.hcFrom = m.from || "?"; if (m.anon) t.ent.hcAnon = true; } // #264: the turn began with another agent's <hc>, not with a line of the person
  }
  return out.map((e, i) => ({ e, i })).sort((a, b) => a.e.ms - b.e.ms || a.i - b.i).map((x) => x.e);
}
// #237 reactions: the chips under a message. Three sources, one pure model (reactModel), drawn by the desk at render time (never inside the memoized timeline,
// the automatic ones change with the clock and the live terminal):
//  - react lines: a leader's {kind:"react"} line in its own file (herdr-team.sh react: the target is the newest message sent TO that leader at or before the line's ts),
//    the PO hook's {kind:"react", pid} line (the target is the person's line with that prompt id); op "clear" drops every reaction that actor has on the target,
//    the automatic 👀 / ✅ included;
//  - automatic ones, nothing written: for the NEWEST message to a session, 👀 while the turn that began at / after it is running, ✅ when that turn ended and the
//    session has said nothing since (a 자동 전달 is no reply); a reply (a report or a line of that session after the message) means no automatic reaction;
//  - the person's own: a small fixed set (REACT_SET), kept in the desk's own records (REACT_KEY, main.js), never sent to any session.
const REACT_SET = ["👍", "✅", "❌", "👀", "❤️", "🎉", "🙏"]; // #250: ❌ marks a message as "won't do"
const REACT_MAX = 400; // how many messages keep the person's own reactions (the oldest go first)
const REACT_SLACK_MS = 1000; // a react line's ts has whole seconds, and the hook stamps a prompt a little after the desk pasted it
const rxHash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
const RX_KEYS = new WeakMap();
// The id the person's reactions on a message are stored under: a desk record's id, else a hash of the entry key (who, time and words), stable across restarts.
function rxKey(e) {
  if (!e) return "";
  if (e.id) return `m:${e.id}`;
  let k = RX_KEYS.get(e);
  if (k === undefined) RX_KEYS.set(e, (k = rxHash(String(e.key ?? "").replace(/#\d+$/, ""))));
  return k;
}
// The stored list [{k, e: [emoji], at}] after the person toggled `emoji` on message `k` (a chip of their own clicked again removes it). An emoji outside REACT_SET changes nothing.
// Newest-touched first and at most REACT_MAX messages are kept; a message left with none is dropped.
function reactToggle(list, k, emoji, now = 0) {
  const src = (Array.isArray(list) ? list : []).filter((x) => x && typeof x.k === "string" && Array.isArray(x.e));
  if (!k || !REACT_SET.includes(emoji)) return src;
  const old = src.find((x) => x.k === k);
  const has = old ? old.e.includes(emoji) : false;
  const e = has ? old.e.filter((x) => x !== emoji) : [...(old?.e ?? []), emoji];
  const rest = src.filter((x) => x.k !== k);
  return (e.length ? [{ k, e, at: Number(now) || 0 }, ...rest] : rest).slice(0, REACT_MAX);
}
// {<message id>: [emoji]} of a stored list (only emoji of REACT_SET).
function reactMine(list) {
  const out = {};
  for (const x of Array.isArray(list) ? list : []) if (x && typeof x.k === "string" && Array.isArray(x.e)) { const e = x.e.filter((m) => REACT_SET.includes(m)); if (e.length) out[x.k] = e; }
  return out;
}
// #289: the phone's SET ops [{ms, k, e, on}] (inbox.cjs readRemoteReact) applied to the stored list: only ops newer than `mark` (the newest ms already
// applied), in ms order; an op whose state already holds changes nothing. -> {list (the same array when nothing changed), mark (the newest ms seen, else mark)}.
function reactApplyPhone(list, ops, mark = 0) {
  let out = Array.isArray(list) ? list : [], m = Number(mark) || 0;
  const todo = (Array.isArray(ops) ? ops : []).filter((o) => o && typeof o.ms === "number" && o.ms > m && typeof o.k === "string" && o.k && REACT_SET.includes(o.e) && typeof o.on === "boolean");
  for (const o of todo.sort((a, b) => a.ms - b.ms)) {
    if ((reactMine(out)[o.k] ?? []).includes(o.e) !== o.on) out = reactToggle(out, o.k, o.e, o.ms);
    m = o.ms;
  }
  return { list: out, mark: m };
}
// entries: the room's timeline. ctx: {lr: [{leader, ms, emoji, op}] (leader files), pr: [{ms, emoji, op, pid}] (PO files), mine: reactMine(...),
//   turnOf(actor): the session of actor "po" | "l:<leader>" as {prompt, stop (ms), live ("working" | "blocked" | "idle" | "" when unknown)} or null}.
// The parts reactModel and reactWork share: the room's lines that can carry a reaction (list), the react lines applied (cells: entry key -> {by: Map(actor ->
// Map(emoji -> auto)), off: Set(actor)}, made by cell(e)) and the automatic targets (auto: [{actor, key, open}], open = the turn is running = 👀, else ✅).
function rxBase(entries, ctx = {}) {
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && e.key && !e.wait && e.who !== "sep" && e.who !== "more" && e.who !== "thread" && e.who !== "root-meta");
  const lastReply = new Map(); // "po" | "l:<leader>" -> the newest line of that actor (an auto-forward is none)
  const msgs = [];
  for (const e of list) {
    if (e.who === "me") { msgs.push(e); continue; }
    const who = e.who === "po" || (typeof e.who === "string" && e.who.startsWith("l:")) ? e.who : "";
    const ms = Number(e.ms) || 0;
    if (who && e.it?.kind !== "auto" && !e.sub && ms > (lastReply.get(who) ?? 0)) lastReply.set(who, ms);
  }
  const cells = new Map(); // entry key -> {by: Map(actor -> Map(emoji -> auto)), off: Set(actor)}
  const cell = (e) => { let c = cells.get(e.key); if (!c) cells.set(e.key, (c = { by: new Map(), off: new Set() })); return c; };
  const namesOf = (m) => [...new Set((m.tos?.length ? m.tos : [m.to]).filter(Boolean))];
  // the session a message went to: the leaders it names (a chat line), else the PO (the person's own line in the PO terminal, an answer, a choice)
  const actorsOf = (m) => (m.typed || (m.kind ?? "chat") !== "chat" || !namesOf(m).length ? ["po"] : namesOf(m).map((n) => `l:${n}`));
  // 1. the react lines, oldest first, so a "clear" followed by an "add" keeps the add
  const events = [];
  for (const r of ctx.lr ?? []) if (r?.leader) events.push({ ms: Number(r.ms) || 0, actor: `l:${r.leader}`, emoji: r.emoji, op: r.op, leader: r.leader });
  for (const r of ctx.pr ?? []) if (r?.pid) events.push({ ms: Number(r.ms) || 0, actor: "po", emoji: r.emoji, op: r.op, pid: r.pid });
  events.sort((a, b) => a.ms - b.ms);
  for (const ev of events) {
    let target = null;
    if (ev.pid) target = msgs.find((m) => m.pid === ev.pid) ?? null;
    else for (const m of msgs) if (!m.typed && namesOf(m).includes(ev.leader) && (Number(m.ms) || 0) <= ev.ms + REACT_SLACK_MS && (!target || (Number(m.ms) || 0) >= (Number(target.ms) || 0))) target = m;
    if (!target) continue;
    const c = cell(target);
    if (ev.op === "clear") { c.by.delete(ev.actor); c.off.add(ev.actor); } else if (ev.emoji) { if (!c.by.has(ev.actor)) c.by.set(ev.actor, new Map()); c.by.get(ev.actor).set(ev.emoji, false); }
  }
  // 2. the automatic ones: only the newest message to each session (an older one was answered or passed over), and only a message that reached it
  const newest = new Map();
  for (const m of msgs) if (m.status === "sent") for (const a of actorsOf(m)) if (!newest.has(a) || (Number(m.ms) || 0) >= (Number(newest.get(a).ms) || 0)) newest.set(a, m);
  const auto = [];
  for (const [actor, m] of newest) {
    const ms = Number(m.ms) || 0;
    const c = cell(m);
    const t = typeof ctx.turnOf === "function" ? ctx.turnOf(actor) : null;
    if (c.off.has(actor) || (lastReply.get(actor) ?? 0) > ms || !t || !((Number(t.prompt) || 0) >= ms - REACT_SLACK_MS)) continue; // none yet: no turn began after the message
    // Running: the live terminal status when it is known (a turn the person interrupted fires no Stop hook, the hook times alone would show 👀 forever), else the hook times.
    auto.push({ actor, key: m.key, open: t.live ? t.live === "working" || t.live === "blocked" : (Number(t.prompt) || 0) > (Number(t.stop) || 0) });
  }
  return { list, cells, cell, auto };
}
// -> Map(entry key -> [{emoji, count, mine?, auto?}]): the automatic ones first, then in the order they were added; a message with none is absent.
function reactModel(entries, ctx = {}) {
  const out = new Map();
  const { list, cells, cell, auto } = rxBase(entries, ctx);
  for (const { actor, key, open } of auto) {
    const c = cells.get(key), emoji = open ? "👀" : "✅";
    if (!c.by.has(actor)) c.by.set(actor, new Map());
    if (!c.by.get(actor).has(emoji)) c.by.get(actor).set(emoji, true);
  }
  // 3. the person's own
  const mine = ctx.mine ?? {};
  if (Object.keys(mine).length) for (const e of list) { const em = mine[rxKey(e)]; if (em?.length) { const c = cell(e); c.by.set("me", new Map(em.map((x) => [x, false]))); } }
  for (const [key, c] of cells) {
    const chips = new Map();
    for (const [actor, set] of c.by) for (const [emoji, auto] of set) {
      const x = chips.get(emoji) ?? { emoji, count: 0, auto: true, mine: false };
      x.count++;
      if (!auto) x.auto = false;
      if (actor === "me") x.mine = true;
      chips.set(emoji, x);
    }
    const arr = [...chips.values()].map((x) => ({ emoji: x.emoji, count: x.count, ...(x.mine ? { mine: true } : {}), ...(x.auto ? { auto: true } : {}) }));
    if (arr.length) out.set(key, [...arr.filter((x) => x.auto), ...arr.filter((x) => !x.auto)]);
  }
  return out;
}
// #251: the sessions working on a message right now: Map(entry key -> [actor]) for each automatic target whose turn runs (where reactModel puts the automatic 👀,
// also when the session's own 👀 stands in for it); a cleared, answered or ended one is absent. The desk draws "⚙️ 작업 중" and the step line next to its chips.
function reactWork(entries, ctx = {}) {
  const out = new Map();
  for (const { actor, key, open } of rxBase(entries, ctx).auto) if (open) out.set(key, [...(out.get(key) ?? []), actor]);
  return out;
}
// What the person sent from the desk, one record per send (answer buttons, option chips and the chat box all go through deliver()):
// {id, ts, ms, text (what the person wrote: "확인 완료", "1안 선택", the answer, the chat line - never the long "Panel answer" wrapper), line (what was
// pasted: the retry sends exactly this), to (leader), po (the room), kind: answer | verify | choice | chat, status}. Null when there is nothing to record.
// status follows the real outcome: sending (pasted, Enter on its way) -> sent | noenter (pasted, Enter did not go);
// opening (no PO pane yet, sent by itself once it opens) -> nopane (it did not open in time); held (PO blocked: pasted only); gone (the Enter button found
// the pasted line no longer in the PO's input: send it again); failed (paste failed).
const CHAT_KINDS = ["answer", "verify", "choice", "chat", "shell"];
const CHAT_STATUS = ["sending", "opening", "sent", "noenter", "held", "gone", "nopane", "failed"];
// Control characters (except line break and tab), zero-width and bidi-override characters out of text that is shown or sent: a PO screen read
// back with `hc read` or a typed line must not carry terminal escapes or text-direction tricks into the desk or the PO's input.
const CTRL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const cleanText = (s) => String(s ?? "").replace(/\r\n?/g, "\n").replace(CTRL_CHARS, "");
// ak: the key of the leader's ask card this send answers ("" for none): a resend that goes through marks that card sent again.
function chatRecord(rec, status, now = 0, seq = "") {
  const text = cleanText(rec?.text).trim();
  const imgs = (Array.isArray(rec?.imgs) ? rec.imgs : []).filter((x) => typeof x === "string" && x).slice(0, 4);
  const files = (Array.isArray(rec?.files) ? rec.files : []).filter((x) => typeof x === "string" && x).slice(0, MAX_FILES);
  if ((!text && !imgs.length && !files.length) || !rec?.po) return null;
  const ms = Number(now) || 0;
  const tos = [...new Set((Array.isArray(rec?.tos) ? rec.tos : []).map((x) => String(x ?? "")).filter(Boolean))].slice(0, 8); // every leader the line names (#58); `to` stays the first
  return { id: `${ms}-${String(seq ?? "")}`, at: ms, ts: new Date(ms).toISOString(), ms, text, ...(imgs.length ? { imgs } : {}), ...(files.length ? { files } : {}), line: cutHead(cleanText(rec.line ?? text), 4000), to: String(rec.to ?? ""), ...(tos.length > 1 ? { tos } : {}), po: String(rec.po), kind: CHAT_KINDS.includes(rec.kind) ? rec.kind : "chat", ak: String(rec.ak ?? ""), ...(rec.direct ? { direct: true } : {}), ...(rec.re ? { re: String(rec.re) } : {}), status: CHAT_STATUS.includes(status) ? status : "failed" };
}
// The list with record `id` set to `status` at `now` (null when there is no such record or it already has it).
function setChatStatus(list, id, status, now = 0) {
  if (!CHAT_STATUS.includes(status) || !Array.isArray(list)) return null;
  const i = list.findIndex((x) => x && x.id === id);
  if (i < 0 || list[i].status === status) return null;
  return list.map((x, j) => (j === i ? { ...x, status, at: Number(now) || 0 } : x));
}
// The list without record `id` (null when there is no such record). Only a bubble that failed to send may go (see mineActs' "delete").
function dropChat(list, id) {
  if (!Array.isArray(list) || !list.some((x) => x && x.id === id)) return null;
  return list.filter((x) => !(x && x.id === id));
}
// The person's sends from the phone (inbox.cjs readRemoteSent: remote/sent.jsonl) as read-only "me" records, merged into the desk's own at render time and
// never written to the shared chat store: status "sent" (mineActs gives no resend / delete) and an `r-` id no desk record has. `leaders` = [{s, owner}] as
// view() builds them: a record to a leader goes to the room that owns that leader now, else to the hub it names; one with neither is dropped.
function remoteMine(list, leaders) {
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r !== "object") continue;
    const owner = r.to ? (leaders ?? []).find((l) => l?.s?.leader === r.to)?.owner : "";
    const po = String(owner || r.po || "");
    if (po) out.push({ ...r, status: "sent", phone: true, at: Number(r.ms) || 0, po });
  }
  return out;
}
// #324: what the person read on the phone (inbox.cjs readRemoteSeen: remote/seen.json, {"ch:<channel id>" | "ag:<leader>": ms}) as the desk's marks:
// {rooms: {<room>: ms}, leads: {<leader>: ms}}. A channel's mark is its room's (the channel's po; a key no channel has is taken as a
// room id, as the bridge also sends a room's mark as "ch:<room>"); a leader's covers its thread in any room. Never written to the desk's own marks.
function phoneSeen(map, channels = []) {
  const rooms = {}, leads = {};
  const list = Array.isArray(channels) ? channels : Array.isArray(channels?.channels) ? channels.channels : [];
  for (const [k, v0] of Object.entries(map && typeof map === "object" && !Array.isArray(map) ? map : {})) {
    const v = Number(v0), m = /^(ch|ag):([A-Za-z0-9._-]{1,64})$/.exec(k);
    if (!m || !Number.isFinite(v) || v <= 0) continue;
    let o = leads, id = m[2];
    if (m[1] === "ch") { o = rooms; id = String(list.find((c) => c?.id === id)?.po || id); }
    if (id && v > (o[id] ?? 0)) o[id] = v;
  }
  return { rooms, leads };
}
// A mark map with the phone's laid on: the newer of the two per key (the desk's map is not changed).
function seenMax(desk, phone) {
  const out = { ...(desk && typeof desk === "object" ? desk : {}) };
  for (const [k, v] of Object.entries(phone ?? {})) if (Number(v) > (Number(out[k]) || 0)) out[k] = Number(v);
  return out;
}
// The small dim note under a bubble that is not (fully) sent: "" when it was sent. `blocked`: the PO still waits on a prompt; `age`: ms since
// the status last changed (an Enter button older than ENTER_TTL_MS is gone: the pasted line may not be in the input any more).
const ENTER_TTL_MS = 10 * 60 * 1000;
const MINE_NOTE = { sending: "보내는 중…", opening: "코디네이터 칸을 여는 중 — 열리면 자동으로 보냅니다", held: "코디네이터가 질문 중이라 붙여 넣기만 했습니다 — 아래 질문에 먼저 답하세요", noenter: "붙여 넣었지만 Enter가 눌리지 않았습니다", gone: "보낸 글이 입력창에 없습니다 — 다시 보내세요", nopane: "보내지 못함 — 코디네이터 칸이 열리지 않았습니다", failed: "보내지 못함 — 붙여 넣기 실패" };
function mineNote(status, blocked = true, age = 0) {
  const old = Number(age) > ENTER_TTL_MS;
  if (status === "held" && !blocked) return old ? "오래되어 입력창에 없을 수 있습니다 — 다시 보내세요" : "질문에 답했습니다 — Enter를 눌러 보내거나 다시 보내세요";
  if (status === "noenter" && old) return "오래되어 입력창에 없을 수 있습니다 — 다시 보내세요";
  return MINE_NOTE[status] ?? "";
}
// The buttons a bubble offers, in order: "resend" (nothing reached the PO, or its pasted line is gone: send it again; a bubble that failed also offers "delete": drop it for good) and "enter" (it is pasted
// into a normal prompt: only Enter is missing). A held one offers none while the PO still waits on its question (Enter there would answer the
// question; that is only offered next to the question itself), and Enter and resend after it was answered. An Enter older than ENTER_TTL_MS
// becomes a resend.
function mineActs(status, blocked = false, age = 0) {
  if (status === "nopane" || status === "failed" || status === "gone") return ["resend", "delete"];
  const fresh = !(Number(age) > ENTER_TTL_MS);
  if (status === "noenter") return fresh ? ["enter"] : ["resend"];
  if (status === "held" && !blocked) return fresh ? ["enter", "resend"] : ["resend"];
  return [];
}
// A record that stayed "sending" / "opening" (the desk that was sending it went away) no longer waits: sending -> noenter (maybe pasted, Enter
// unknown: the Enter button is safe, an empty Enter does nothing), opening -> nopane.
const SENDING_STALE_MS = 20000;
const liveStatus = (status, ms, now) => (now - (Number(ms) || 0) <= SENDING_STALE_MS ? status : status === "sending" ? "noenter" : status === "opening" ? "nopane" : status);
// Who writes the app icon badge: one copy at a time (`lease` {id, ts}, shared). "write" when this copy holds it or its holder went quiet
// (ttl: a little over two 30 s refreshes, so a closed pane gives the badge to the next copy within about a minute).
const badgeTurn = (lease, id, now, ttl = 65000) => (!lease || lease.id === id || now - (Number(lease.ts) || 0) > ttl ? "write" : "skip");
// A PO that waits on a prompt: the last lines of its screen, and the numbered choices on it ("❯ 1. Yes" / "2. No ..."). The desk shows them and the
// person presses one; nothing is ever pressed by itself. The choices are the last contiguous run of numbered rows (1, 2, ...) once the footer
// (hint lines like "Esc to cancel · Tab to amend", box borders) at the bottom of the screen is skipped; else none.
// A spinner / timer row of the PO ("✻ Waiting (12s)", "✻ Thinking… (3s · esc to interrupt)"): it changes every second without the question
// changing, so it is neither shown nor part of the signature.
const PROMPT_TIMER = /^[\s│┃|]*[^\p{L}\p{N}\s]?\s*\p{L}[\p{L}\s'-]{0,30}[….]*\s*\((?:\d+\s*[hms]\s*)+[^)]*\)[\s│┃|]*$/u;
const promptTail = (text, n = 10) => cleanText(text).split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() && !PROMPT_TIMER.test(l)).slice(-n).map((l) => (l.length > 140 ? `${cutHead(l, 139)}…` : l));
const PROMPT_NUM = /^[\s│┃|]*([❯>›])?\s*(\d{1,2})[.)]\s+(\S.*?)[\s│┃|]*$/;
const promptFooter = (l) => /^[^\p{L}\p{N}]*$/u.test(l) || (l.length <= 140 && /\b(esc|enter|tab|ctrl|shift|alt)\b|^\s*[↑↓←→]|\? for shortcuts/i.test(l));
// {options: [{key, label, on}], head: the up to 2 lines right above the choices, tabs: the tab bar line of a multi-question prompt or ""}.
// Options only when they are 1..N (2 or more). A choice may carry description lines under it (AskUserQuestion: the row is indented deeper than the
// number): those belong to the choice above and do not break the run. The tab bar ("← ☐ Scope  ☐ Priority  ✔ Submit →") is the line with arrows and
// checkbox marks somewhere above the choices; it is kept so the desk can offer the tab keys.
const promptCol = (l) => l.length - l.replace(/^[\s│┃|]*/, "").length;
const PROMPT_TABS = /←.*→|→.*←/; // the bar has both arrows (and a checkbox mark, below)
const PROMPT_MARK = /[☐☒☑✔✓□■]/;
function promptParse(text) {
  const lines = promptTail(text, 24);
  const num = lines.map((l) => PROMPT_NUM.exec(l));
  const none = { options: [], head: [], tabs: "" };
  // the numbered row that owns line i: itself, or the one up to 4 lines above it when every line between is a description (indented deeper than its number)
  const owner = (i) => {
    for (let j = i; j >= 0 && i - j <= 4; j--) {
      if (!num[j]) continue;
      const col = lines[j].search(/\d/);
      for (let k = j + 1; k <= i; k++) if (promptCol(lines[k]) <= col && !/^[^\p{L}\p{N}]*$/u.test(lines[k])) return -1; // a rule line (no letters or digits) between choices is skipped
      return j;
    }
    return -1;
  };
  let end = lines.length - 1;
  for (let skip = 0; end >= 0 && !num[end] && skip < 6 && promptFooter(lines[end]); skip++) end--;
  if (end < 0) return none;
  end = owner(end);
  if (end < 0) return none;
  const rows = [end];
  while (Number(num[rows[rows.length - 1]][2]) > 1) {
    const prev = owner(rows[rows.length - 1] - 1);
    if (prev < 0) break;
    rows.push(prev);
  }
  rows.reverse();
  const options = rows.map((j) => { const m = num[j]; return { key: m[2], label: cutHead(m[3].trim(), 80), on: m[1] === "❯" || m[1] === "›" }; });
  if (options.length < 2 || !options.every((o, i) => Number(o.key) === i + 1)) return none;
  const start = rows[0];
  const tabs = lines.slice(Math.max(0, start - 5), start).reverse().find((l) => PROMPT_TABS.test(l) && PROMPT_MARK.test(l)) ?? ""; // only near the question: an arrow line far up is output
  return { options: options.slice(0, 8), head: lines.slice(Math.max(0, start - 2), start), tabs: tabs.replace(/[│┃|]/g, " ").replace(/\s+/g, " ").trim() };
}
const promptOptions = (text) => promptParse(text).options;
// Codex's full-screen review of changed hooks ("2 hooks need review before they can run" / "1 hook needs review before it can run", footer "t trust · esc back"
// or "t trust all · enter review · esc close"). hc does not report it as blocked. {all} = the footer offers "t trust all"; null when the screen is not that review.
const CODEX_HOOK_HEAD = /\b\d+ hooks? needs? review before (?:it|they) can run\b/i;
function codexHookReview(text) {
  const squeeze = (lines) => lines.join("\n").replace(/[│┃]/g, " ").replace(/[ \t]+/g, " ");
  if (!CODEX_HOOK_HEAD.test(squeeze(promptTail(text, 40))) || !/\bt trust\b/i.test(squeeze(promptTail(text, 6)))) return null;
  return { all: /\bt trust all\b/i.test(squeeze(promptTail(text, 6))) };
}
// What identifies the question on screen: the choices (without which one is highlighted) and the lines above them, whitespace squeezed; when
// there are no choices, the last 6 lines. Equal before and after means the same question, whatever the status line below it does.
function promptSig(text) {
  const p = promptParse(text);
  const lines = p.options.length ? [...p.head, ...p.options.map((o) => `${o.key}. ${o.label}`)] : promptTail(text, 6);
  return lines.map((l) => l.replace(/\s+/g, " ").trim()).join("\n");
}
// Whether two reads of a PO's screen show the same thing (the last 40 rows, whitespace squeezed, timer rows left out): then the panel is not redrawn.
const promptSame = (a, b) => promptTail(a, 40).map((l) => l.replace(/\s+/g, " ").trim()).join("\n") === promptTail(b, 40).map((l) => l.replace(/\s+/g, " ").trim()).join("\n");
// Whether the pasted `line` is still in the PO's input: the start or the end of its text is among the last 14 screen lines (box borders and
// whitespace ignored), or, for a long / multi-line paste the PO folds into "[Pasted text …]", that marker is.
function inputHas(screen, line) {
  const squeeze = (s) => s.replace(/[│┃|]/g, " ").replace(/\s+/g, " ").trim();
  const want = squeeze(cleanText(line)).replace(/^!\s*/, ""); // bash mode draws the "!" apart from the command
  if (!want) return false;
  const hay = squeeze(cleanText(screen).split("\n").filter((l) => l.trim()).slice(-14).join("\n"));
  if (/\n/.test(cleanText(line).trim()) || want.length > 200) return /\[Pasted text/i.test(hay) || hay.includes(cutHead(want, 24)) || hay.includes(cutTail(want, 24));
  return hay.includes(cutHead(want, 24)) || hay.includes(cutTail(want, 24));
}
// A desk line that is a shell command for the PO's own prompt ("!ls": Claude Code's bash mode starts with "!"). null for any other text,
// "" for a bare "!"; "!!" is not one. The command is the rest of the line, trimmed.
const bangCommand = (text) => { const m = /^\s*!(?!!)([\s\S]*)$/.exec(String(text ?? "")); return m ? m[1].trim() : null; };
// #163: UI mode runs a desk line that starts with "!" as a shell command in the PO's working folder (it is NOT sent to the PO).
// shellIntent(text): {mode: "run", cmd} for "!cmd", {mode: "hint"} for a lone "!" (or "!" + blanks), {mode: "escape", text} for "\!..." (the person wants a literal "!":
// the backslash is dropped and the text goes to the PO as usual), null for anything else ("!!" included: it was never a command).
// The "running" bubble text of a '!' command (same text as inbox.cjs shellRunning; the 30 s limit is SHELL_TIMEOUT_MS there).
function shellRunningText(cmd, dir) {
  return `$ ${String(cmd ?? "").trim().replace(/```/g, "ˋˋˋ")}\n${dir ? `폴더: ${dir}\n` : ""}⏳ 실행 중… (최대 30초) 끝나면 이 말풍선이 결과로 바뀝니다`;
}
function shellIntent(text) {
  const s = String(text ?? "");
  const esc = /^\s*\\(![\s\S]*)$/.exec(s);
  if (esc) return { mode: "escape", text: esc[1] };
  const cmd = bangCommand(s);
  if (cmd === null) return null;
  return cmd ? { mode: "run", cmd } : { mode: "hint" };
}
// What stands in the PO's input box on its screen: the text after the last prompt mark (❯ > ›) among the last 14 lines (box borders ignored), "" for an empty
// box, null when no prompt line is there. A dim placeholder hint reads as text (colors are not on the screen), so the desk then refuses: it never types over text.
function promptInput(screen) {
  const lines = cleanText(screen).split("\n").filter((l) => l.trim()).slice(-14);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^[\s│┃|]*([❯>›])(?:\s+(.*?))?[\s│┃|]*$/.exec(lines[i]);
    if (m) return (m[2] ?? "").trim();
  }
  return null;
}
// Codex 0.179 async questions (request_user_input_async) as measured on its screen; `live` = the ⇧← answer panel can still open (the turn runs).
// After the turn ends the panel is gone and any later prompt line is the reply.
const CX_SQ = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const cxSame = (a, b) => { const x = CX_SQ(a).replace(/…$/, ""), y = CX_SQ(b).replace(/…$/, ""); return Boolean(x && y) && (x.startsWith(y) || y.startsWith(x)); };
function codexAsk(text) {
  const lines = cleanText(text).split("\n").map((l) => l.replace(/[\s│┃]+$/, ""));
  const filled = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
  const composer = filled.slice(-6).reverse().find((i) => /^› /.test(lines[i])) ?? -1;
  let from = 0;
  lines.forEach((l, i) => { if (i !== composer && /^› /.test(l) && !/^› <hc\b/.test(l)) from = i + 1; });
  const qs = [], res = [];
  for (let i = from; i < lines.length; i++) {
    const l = lines[i];
    const re = /^↪ Re: (.+)$/.exec(l);
    if (re) { res.push(re[1]); continue; }
    const q = /^\? (\S.*)$/.exec(l);
    if (!q) continue;
    let title = q[1];
    let j = i + 1;
    for (; j < lines.length && /^ {2}(?![•·] )\S/.test(lines[j]); j++) title += ` ${lines[j].trim()}`;
    const options = [];
    for (; j < lines.length; j++) {
      const o = /^ {2}[•·] (\S.*)$/.exec(lines[j]);
      if (o) { options.push(o[1].trim()); continue; }
      if (options.length && /^ {4}\S/.test(lines[j])) { options[options.length - 1] += ` ${lines[j].trim()}`; continue; }
      if (!lines[j].trim() && !options.length) continue;
      break;
    }
    qs.push({ title: CX_SQ(title), options: options.slice(0, 9) });
    i = j - 1;
  }
  const open = qs.filter((q) => !res.some((r) => cxSame(q.title, r)));
  if (!open.length) return null;
  const tail = lines.slice(-14).join("\n");
  return { qs: open, live: /⇧← to answer/.test(tail) || Boolean(codexPanel(text)) };
}
function codexPanel(text) {
  const lines = cleanText(text).split("\n").map((l) => l.replace(/[\s│┃]+$/, ""));
  let foot = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 8); i--) if (/enter submit\s+⌃\] skip/.test(lines[i])) { foot = i; break; }
  if (foot < 0) return null;
  let head = -1;
  for (let i = foot - 1; i >= Math.max(0, foot - 30); i--) if (/^• Queued follow-up inputs/.test(lines[i])) { head = i; break; }
  if (head < 0) return null;
  const body = lines.slice(head + 1, foot).filter((l) => l.trim() && !/^\s*\d+ of \d+$/.test(l));
  const first = body.findIndex((l) => /^\s*(?:›\s*)?\d+\.\s/.test(l) || /^\s*Type your answer$/.test(l));
  const title = CX_SQ(body.slice(0, first < 0 ? body.length : first).join(" "));
  const options = first < 0 ? [] : body.slice(first).map((l) => /^\s*(?:›\s*)?\d+\.\s+(.+)$/.exec(l)?.[1]?.trim()).filter(Boolean);
  return title ? { title, options, free: !options.length } : null;
}
const codexAnswerLine = (title, answer) => `질문 "${cutHead(CX_SQ(title), 120)}"에 대한 답: ${CX_SQ(answer)}`;
// Slack-style headers: `head` is true for the first entry and whenever the sender changes or the gap to the entry before is over `gap`.
const groupTimeline = (entries, gap = TL_GAP_MS) => (entries ?? []).map((e, i, a) => ({ ...e, head: i === 0 || a[i - 1].who !== e.who || e.ms - a[i - 1].ms > gap }));
// Messages of a room that came after the person last opened it (`seen`, ms; 0/missing = never opened). The person's own lines and
// the made-up "waiting" entry do not count (a waiting leader has its own count).
const unreadCount = (entries, seen) => (entries ?? []).filter((e) => e.who !== "me" && !e.wait && !e.hc && !e.sub && e.it?.kind !== "auto" && e.ms > (Number(seen) || 0)).length; // #226: a leader's <hc> copy (e.hc) is a hub "me" line: roomUnread never counts it either
// #195: unreadCount(timeline(room, leaders, says, mine, waits, now), seen) without building the entries (the tabs of the other rooms are drawn on every
// view()). Only the room's leader reports and the PO's own lines (not the person's: `me`) can be unread: the person's lines, the made-up "waiting" entry and
// the session divider never count, so `mine`, `waits` and `now` do not matter. Same owner match, same de-duplication key as timeline().
function roomUnread(room, leaders, says, seen) {
  const since = Number(seen) || 0;
  const keys = new Set();
  let n = 0;
  for (const { s, owner } of leaders ?? []) {
    if (owner !== room) continue;
    for (const it of s?.items ?? []) {
      const key = `l|${s.leader}|${it.ts}|${it.kind}`;
      if (!tlShown(it) || keys.has(key)) continue;
      keys.add(key);
      if ((Number(it.ms) || 0) > since && it.kind !== "auto") n++; // #226 (F): an auto-forward is never unread
    }
  }
  if (room && room !== PO_OTHER) {
    const reps = [];
    for (const { s, owner } of leaders ?? []) if (owner === room) for (const it of s?.items ?? []) if (tlShown(it)) reps.push({ leader: s.leader, ms: Number(it.ms) || 0, it });
    const drop = restatedSays(reps, says, hcCopyOf(reps, says)); // #226 (F): a restated report counts once (as the report)
    for (const [i, x] of (says ?? []).entries()) if (!x.me && !drop.has(i) && (Number(x.ms) || 0) > since) n++;
  }
  return n;
}
// #195: what the picked room's timeline() result depends on, as one string (the caller adds `gen`: the data generation, and `extra`: the owners
// part it knows). The room's own desk records enter whole; for those still "sending"/"opening" the string also says whether liveStatus() has
// already turned them stale. Equal strings = timeline() would return the same entries (except the made-up waiting ones: see tlRetime).
function tlMemoKey(gen, room, extra, mine, waits, now) {
  const own = (mine ?? []).filter((m) => m.po === room);
  const stale = own.map((m) => ((m.status === "sending" || m.status === "opening") && now - (Number(m.at ?? m.ms) || 0) > SENDING_STALE_MS ? 1 : 0)).join("");
  return `${gen}|${room}|${extra}|${stale}|${JSON.stringify(own)}|${JSON.stringify(waits ?? [])}`;
}
// #195: a memoized timeline() result drawn at another `now`: the made-up waiting entries (key "w|...") carry `now` as their time, so they move to the
// new one and take their place again (after the leader reports of the same ms, before the other entries of it, as timeline() sorts them).
function tlRetime(out, now) {
  const t = Number(now) || 0;
  const made = (e) => e.wait && String(e.key).startsWith("w|");
  if (!out.some((e) => made(e) && e.ms !== t)) return out;
  const rest = out.filter((e) => !made(e));
  const at = rest.findIndex((e) => e.ms > t || (e.ms === t && !e.it));
  const moved = out.filter(made).map((e) => ({ ...e, ms: t }));
  return at < 0 ? rest.concat(moved) : rest.slice(0, at).concat(moved, rest.slice(at));
}
// #420 모두 읽음: every room's marker (SEEN_KEY) and every thread marker (THREAD_SEEN_KEY, the ones kept and `threads` = "<room>|<leader>" of the listed rows) at `now`.
// A marker already past `now` stays. -> {seen, tseen}
function allReadMarks(seen, tseen, rooms, threads, now) {
  const up = (o, keys) => { const out = { ...(o ?? {}) }; for (const k of keys) if (k && !((Number(out[k]) || 0) >= now)) out[k] = now; return out; };
  return { seen: up(seen, rooms ?? []), tseen: up(tseen, [...Object.keys(tseen ?? {}), ...(threads ?? [])]) };
}
// The new {room: last opened ms} after opening `room` with these entries; null when nothing changes.
function seenNext(seenMap, room, entries) {
  const latest = Math.max(0, ...(entries ?? []).filter((e) => !e.wait).map((e) => e.ms));
  if (!room || !(latest > 0) || (Number(seenMap?.[room]) || 0) >= latest) return null;
  return { ...(seenMap ?? {}), [room]: latest };
}
// The chat filter chips, in order: [key, label]. 전체 = everything; 안 읽은 것 = messages newer than the room's seen marker as it was when the
// room was opened (`seen`, a snapshot: opening a room moves the live marker to now, which would empty this filter at once); the rest are the
// leader reports of one kind (결정 필요 = decision, 최종 확인 요청 = verify, 결과 = done, 멈춤 = stop). resume/start/other show only under
// 전체. The person's own lines are only under 전체; the made-up "waiting" entry (no report) counts by the kind the leader waits on.
const CHAT_FILTERS = [["all", "전체"], ["unread", "안 읽은 것"], ["decision", "결정 필요"], ["verify", "최종 확인 요청"], ["done", "결과"], ["stop", "멈춤"]];
const entryKind = (e) => (e?.who === "po" || e?.who === "me" ? "" : e?.waiting || e?.it?.kind || "");
// #140: a decision report is closed (so it leaves the 결정 필요 chip and its count; it stays under 전체) when (1) its own `it.answered` is set (a later
// "answered" line of that leader, markAnswered), or (2) a LATER line of the person is addressed to that leader: a chat line (`to` / `tos`) or one the PO
// forwarded (`fwd`, #82), judged from `entries` (the same set the chips are made from). A later report (done/resume/stop) or a PO line without `fwd`
// does not close it, and neither does a line to another leader. The made-up "waiting" entry is never closed. Any later line to that leader closes it,
// even one that is not an answer: a stale count is better than a hidden question only when it is rare, so this stays this narrow.
function decisionClosed(e, entries) {
  if (e?.waiting || e?.wait || entryKind(e) !== "decision") return false;
  if (e.it?.answered) return true;
  const leader = entryLeader(e);
  const ms = Number(e.ms) || 0;
  return Boolean(leader) && (entries ?? []).some((x) => x?.who === "me" && (Number(x.ms) || 0) > ms && buttonAnswer(x) && toLeader(x, leader));
}
// #377: only an answer made with a card's button (kind answer / verify / choice) answers the card; a chat line to the leader does not.
const buttonAnswer = (x) => ["answer", "verify", "choice"].includes(x.kind);
// #422: the coordinator's "N안" card closes only on a later press of its own button; other lines leave it answerable.
const choicePressed = (lines, ms) => (lines ?? []).some((x) => x?.who === "me" && (Number(x.ms) || 0) > (Number(ms) || 0) && (x.kind === "choice" || /^\d+안 선택$/.test(String(x.text ?? "").trim())));
// #260: a line of the person is addressed to `leader` (`to` / `tos`, or forwarded by the PO: `fwd`).
const toLeader = (x, leader) => x.to === leader || (x.tos ?? []).includes(leader) || (x.fwd ?? []).some((f) => f.to === leader);
// #260: the person already answered the wait on a report of `leader` made at `ms`: a LATER button answer of theirs went to that leader (the desk's answer / choice / verify;
// #377: a chat line or a PO-forwarded one is no answer), judged from `lines` (the timeline's "me" entries or the desk's own records). A leader that never ran `answered` keeps its wait label,
// so the label alone must not keep the card open. A line that did not reach the PO (failed / nopane / gone) is no answer. A NEWER report has a newer `ms`, so it waits again.
function waitAnswered(leader, ms, lines) {
  const at = Number(ms) || 0;
  return Boolean(leader) && at > 0 && (lines ?? []).some((x) => x && (!x.who || x.who === "me") && (Number(x.ms) || 0) > at && buttonAnswer(x) && !["failed", "nopane", "gone"].includes(x.status) && toLeader(x, leader));
}
function filterEntries(entries, filter, seen) {
  const list = entries ?? [];
  if (!filter || filter === "all" || !CHAT_FILTERS.some((f) => f[0] === filter)) return list;
  if (filter === "unread") return list.filter((e) => e.who !== "me" && !e.wait && e.ms > (Number(seen) || 0));
  if (filter === "decision") return list.filter((e) => entryKind(e) === "decision" && !decisionClosed(e, list));
  return list.filter((e) => entryKind(e) === filter);
}
// What the timeline draws under a filter: the filtered entries, and always the pending "waiting" ones (a leader still waiting on the person must not
// vanish because a chip hides its kind). `raw` order is kept. The chip counts are not changed by this.
function keepWaiting(raw, shown) {
  const have = new Set(shown ?? []);
  return (raw ?? []).filter((e) => have.has(e) || e.waiting);
}
// #58: "특정 워커만" — the 1:1 view of one leader inside the picked room, on top of the chips (the chip then filters that leader's entries).
// A leader's entries are its reports (who "l:<leader>", also the made-up waiting one) and the person's lines to it (who "me", `to` = the leader).
const entryLeader = (e) => (String(e?.who ?? "").startsWith("l:") ? String(e.who).slice(2) : "");
// The leaders that have an entry in the room, by shown name: [{id, label, waiting}] (waiting = one of its entries waits on the person).
function roomLeaders(entries, label = (id) => id) {
  const out = [];
  const by = new Map(); // id -> its row in `out` (one lookup per entry, not a scan of the rows)
  for (const e of entries ?? []) {
    const id = entryLeader(e);
    if (!id) continue;
    const had = by.get(id);
    if (had) had.waiting = had.waiting || Boolean(e.waiting);
    else { const x = { id, label: String(label(id) ?? id), waiting: Boolean(e.waiting) }; by.set(id, x); out.push(x); }
  }
  return out.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}
// The leader to filter by: `leader` while the room still has it, else "" (= everyone; a leader that left the room goes back to 전체).
const settleLeader = (choices, leader) => (leader && (choices ?? []).length >= 1 && (choices ?? []).some((x) => x.id === leader) ? String(leader) : "");
// Only the leaders whose terminal is open now stay as choices (a closed leader's session is gone: its history stays under "전체"). A leader is live when a
// terminal carries its hc name, or sits at the address its summary recorded. `sums` = [{leader, terminal}].
const aliveLeaders = (choices, terms, sums) => { // #255: sets, not a scan of every terminal and summary per choice (a busy draw ran past the host's limit)
  const names = new Set((terms ?? []).map((t) => t?.name)), addrs = new Set((terms ?? []).map((t) => t?.address).filter(Boolean));
  const atAddr = new Set((sums ?? []).filter((s) => addrs.has(s?.terminal)).map((s) => s.leader));
  return (choices ?? []).filter((c) => names.has(c.id) || atAddr.has(c.id));
};
// Attributed by a field only, never by guessing from the text: the person's line whose `to` / `tos` names the leader (a chat with @lead-x, an
// answer button of its card, or a line the PO forwarded to it: `fwd`, #82), and the PO's line whose `to` names it or whose `about` does (its reply to a prompt the desk sent to that leader).
const leaderEntries = (entries, leader) => (leader ? (entries ?? []).filter((e) => entryLeader(e) === leader
  || (e?.who === "me" && (e.to === leader || (e.tos ?? []).includes(leader) || (e.fwd ?? []).some((x) => x.to === leader))) || (e?.who === "po" && (e.to === leader || e.about === leader))) : entries ?? []);
// The small line over a bubble of the person's words that the PO passed on (#82): "→ x 그대로 전달" (the same words) or "→ x 다듬어 전달" (reworded). In
// one leader's 1:1 view (`leader`) only that leader's mark shows; in 전체 every leader it went to. `label` = the shown name of a leader. [] when none.
const fwdMarks = (e, leader = "", label = (n) => n) => (e?.who === "me" ? (e.fwd ?? []) : []).filter((x) => !leader || x.to === leader).map((x) => `→ ${label(x.to)} ${x.exact ? "그대로" : "다듬어"} 전달`);
// The "안 읽은 것" base, shared by every copy of the mod (Dock, window, pane): {<room>: {seen, ts}}. The first copy to draw a room takes the room's
// last-opened marker before it moves, and the others use that same value for SNAP_TTL_MS after it was last drawn (each draw renews it).
const SNAP_TTL_MS = 30000;
const snapBase = (snaps, room, seen, now, ttl = SNAP_TTL_MS) => {
  const s = snaps?.[room];
  return s && now - (Number(s.ts) || 0) <= ttl ? Number(s.seen) || 0 : Number(seen?.[room]) || 0;
};
// -> {base, next}: `next` = the map to store (expired rooms dropped, this room renewed at most every ttl/3), null when nothing changes.
function snapStep(snaps, room, seen, now, ttl = SNAP_TTL_MS) {
  if (!room) return { base: 0, next: null };
  const cur = snaps && typeof snaps === "object" ? snaps : {};
  const fresh = Object.fromEntries(Object.entries(cur).filter(([, s]) => now - (Number(s?.ts) || 0) <= ttl));
  const had = fresh[room];
  const base = had ? Number(had.seen) || 0 : Number(seen?.[room]) || 0;
  const touch = !had || now - (Number(had.ts) || 0) > ttl / 3;
  if (!touch && Object.keys(fresh).length === Object.keys(cur).length) return { base, next: null };
  return { base, next: { ...fresh, [room]: { seen: base, ts: touch ? now : had.ts } } };
}
// The element id of a timeline row: the entry key, which ends in the "#n" of a duplicate; a long key keeps its start and gets a hash of the whole.
function tlId(key) {
  const k = String(key ?? "");
  if (k.length <= 80) return `tl-${wellFormed(k)}`;
  let h = 5381;
  for (const ch of k) h = (Math.imul(h, 33) ^ ch.codePointAt(0)) >>> 0;
  return `tl-${wellFormed(cutHead(k, 64))}~${h.toString(16).padStart(8, "0")}`;
}
// {all, unread, decision, verify, done, stop}: how many entries each chip shows.
const filterCounts = (entries, seen) => Object.fromEntries(CHAT_FILTERS.map(([k]) => [k, filterEntries(entries, k, seen).length]));
// Follow-the-newest rule: scroll to the bottom when the room changes or the window opens (`seen` is the last key drawn, "" at first),
// and when a new message arrived while the list was at its bottom; never while the person has scrolled up to read.
const tlKey = (room, entries) => { const l = (entries ?? [])[(entries ?? []).length - 1]; return `${room}|${(entries ?? []).length}|${l ? `${l.ms}|${l.key}` : ""}`; };
const tlFollow = (seen, key, atEnd) => key !== (seen ?? "") && (String(seen ?? "").split("|")[0] !== key.split("|")[0] || Boolean(atEnd));
// Whether a scroll area is at its end (ScrollPosition: offset().y + viewport height >= content height - 1).
const atBottom = (y, viewport, content) => (Number(y) || 0) + (Number(viewport) || 0) >= (Number(content) || 0) - 1;
// A message text as HTML for a TextView: escaped, one paragraph per line, http(s) links clickable (trailing punctuation stays outside).
const escHtml = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function chatHtml(text) { return tlMemoGet("h", text, chatHtmlRaw); }
function chatHtmlRaw(text) {
  return unwrapTags(text).replace(/\r\n?/g, "\n").split("\n").map((line) => {
    const marks = [];
    for (const m of line.matchAll(/https?:\/\/[^\s<>"]+/g)) {
      const url = m[0].replace(/[.,!?:;)\]]+$/, "");
      if (url) marks.push({ start: m.index, end: m.index + url.length, html: `<a href="${escHtml(url)}">${escHtml(url)}</a>` });
    }
    for (const sp of pathSpans(line)) {
      const url = pathUrl(sp.path);
      if (url) marks.push({ start: sp.start, end: sp.end, html: `${sp.ticks}<a href="${escHtml(url)}">${escHtml(sp.text)}</a>${sp.ticks}` });
    }
    let out = "", at = 0;
    for (const mk of marks.sort((x, y) => x.start - y.start)) {
      if (mk.start < at) continue;
      out += escHtml(line.slice(at, mk.start)) + mk.html;
      at = mk.end;
    }
    return `<p>${out + escHtml(line.slice(at)) || "&nbsp;"}</p>`;
  }).join("");
}
// Where "옆에 열기" puts the PO desk. `here`: the panes of the tab being shown (panes() filtered by tab), `f`: focused(), `terms`: terminals().
// Beside the focused pane if it is a leader, else the newest leader of the tab (created_ms, else the higher base-36 address), else the
// focused terminal, else any focused pane. A tab that already has an inbox mod pane gets that one focused instead (one per tab).
// Returns {action: "focus", pane} | {action: "split", pane?}. Pure.
function dockTarget(here, f, terms) {
  const list = Array.isArray(here) ? here : [];
  const byAddr = new Map((Array.isArray(terms) ? terms : []).map((t) => [t.address, t]));
  const leaders = list.filter((p) => p.terminal && isAgentTerm(byAddr.get(p.terminal)));
  const age = (p) => { const ms = Number(byAddr.get(p.terminal)?.created_ms); return Number.isFinite(ms) ? ms : parseInt(String(p.terminal).replace(/^t/, ""), 36) || 0; };
  const leader = leaders.find((p) => p.pane === f?.pane) ?? [...leaders].sort((a, b) => age(b) - age(a))[0];
  const beside = leader ?? list.find((p) => p.pane === f?.pane) ?? list.find((p) => p.focused && p.terminal) ?? list.find((p) => p.focused);
  const have = list.find((p) => p.mod === "inbox");
  if (beside && have) return { action: "focus", pane: have.pane };
  return beside ? { action: "split", pane: beside.pane } : { action: "split" };
}
// The options of a decision report, read strictly from its body (the leader report rule: one "N안: ..." line per option, N = 1..3, and
// optionally a "추천: N안" line). At least two distinct numbers, otherwise none (nothing is guessed: "A:", "1)", "①", "1. step" are not options).
// -> { options: [1, 2], recommended: 2 | 0 }
// "추천"/"권장"/"recommend" mark a recommended option, but not when negated: "비추천", "비권장", "추천하지 않", "권장하지 않", "not recommended",
// "don't recommend" (a negated option is one the report says NOT to pick, so it never gets the "(추천)" mark).
const REC_MARK = /추천|권장|recommend/i;
const REC_NEG = /비\s*추천|비\s*권장|(?:추천|권장)\s*(?:하지\s*(?:않|말)|안\s*함|드리지\s*않|할\s*수\s*없)|(?:not|n['’]t|never)\s+(?:be\s+)?recommend|un-?recommend/i;
const OPT_LINE = /^\s*(?:[-*]\s*)?(?:\*\*)?([1-3])안(?:\*\*)?\s*(?:[(（\[［]([^)）\]］\n]{0,24})[)）\]］])?\s*(?:\*\*)?\s*[:：)]\s*(\S.*)$/; // 1 = number, 2 = marker between number and colon, 3 = the option text
const recMarked = (txt) => REC_MARK.test(String(txt ?? "")) && !REC_NEG.test(String(txt ?? ""));
function decisionOptions(body) {
  const nums = new Set();
  let rec = 0;
  for (const line of String(body ?? "").split(/\r?\n/)) {
    // "1안: …", "1안) …", and with a marker between the number and the colon: "1안(추천): …", "1안 (추천): …", "**1안** [권장]: …"
    let m = line.match(OPT_LINE);
    if (m) {
      const n = Number(m[1]);
      nums.add(n);
      // the recommendation marked on the option itself: "1안(추천):" or "… (추천)" / "★" at the end of its line
      if (!rec && (recMarked(m[2]) || recMarked(line.match(/[(（\[［]([^)）\]］\n]{0,24})[)）\]］]\s*$/)?.[1]) || /[★⭐]\s*$/.test(line))) rec = n;
      continue;
    }
    m = line.match(/^\s*(?:[-*]\s*)?추천\s*[:：]\s*([1-3])안/);
    if (m && !rec) rec = Number(m[1]);
  }
  const options = [...nums].sort((x, y) => x - y);
  if (options.length < 2) return { options: [], recommended: 0 };
  return { options, recommended: options.includes(rec) ? rec : 0 };
}
// #157: the option the PO recommends for a decision card, read from the PO's own chat lines (the PO's timeline entries, `who: "po"`) that
// came after the report: only lines meant for this leader (`to` / `about` names it, or neither is set: the room's own talk). Per sentence: it names
// exactly one "N안" (an offered one) and carries a recommendation mark (not negated, same rule as the leader's) -> that option. The newest such
// line wins. 0 when there is none (nothing is guessed). `entries` = timeline entries, `leader` = the report's leader, `ms` = the report's time,
// `options` = the offered numbers, `only` = this is the room's only open decision (a line with no recipient then belongs to it). -> 1..3 | 0
function poRecommend(entries, leader, ms, options, only = false) {
  const offered = new Set(options ?? []);
  const rows = (entries ?? []).filter((e) => e?.who === "po" && Number(e.ms) > Number(ms) && (e.to ? e.to === leader : e.about ? e.about === leader : only));
  for (const e of rows.sort((x, y) => y.ms - x.ms)) {
    const text = String(e.text ?? "");
    if (text.split(/\r?\n/).filter((l) => OPT_LINE.test(l)).length > 1) continue; // the PO passing the leader's options on, not its own pick
    const hits = [];
    let neg = false;
    for (const seg of text.match(/[^\n.。!?！？]+[.。!?！？]*/g) ?? []) {
      const ns = new Set([...seg.matchAll(/([1-3])\s*안/g)].map((m) => Number(m[1])));
      if (ns.size !== 1 || !REC_MARK.test(seg) || /리더|워커|보고/.test(seg) || /[?？]\s*$/.test(seg)) continue;
      if (!recMarked(seg) || /추천\s*(?:이|은|는)?\s*아[니닙]|취소|철회/.test(seg)) neg = true;
      else hits.push([...ns][0]);
    }
    const n = hits.filter((x) => offered.has(x)).pop();
    if (n) return n;
    if (neg) return 0; // the newest word is a retraction: an older recommendation no longer stands
  }
  return 0;
}
// A decision report that asks several questions (#76): a header line starting with a circled digit ("① 병합 시점", "**② 순서**", "- ③ …") opens a
// question, and the "N안:" lines below it (until the next header) are that question's options. Only when at least two questions each have
// at least two options; otherwise [] and the card reads the whole body as one question (decisionOptions). Options above the first header
// belong to no question and make the body ambiguous, so they also give [].
// -> [{ label: "①", options: [1, 2], recommended: 2 | 0 }, ...]
// A redraw reads the same report bodies again and again (every bubble, every send); the result is a pure function of the body, so it is kept
// (bounded; callers only read it).
const DEC_MEMO_MAX = 600;
function decMemo(fn) {
  const m = new Map();
  return (body) => {
    const k = String(body ?? "");
    if (m.has(k)) return m.get(k);
    const r = fn(k);
    if (m.size >= DEC_MEMO_MAX) m.clear();
    m.set(k, r);
    return r;
  };
}
const decisionGroups = decMemo(decisionGroupsRaw), decisionLayout = decMemo(decisionLayoutRaw), decisionView = decMemo(decisionViewRaw), decisionHints = decMemo(decisionHintsRaw);
const GROUP_HEAD = /^\s*(?:[-*#>]+\s*)?(?:\*\*)?([①②③④⑤⑥⑦⑧⑨⑩])/;
function decisionGroupsRaw(body) {
  const segs = [{ label: "", lines: [] }];
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const m = line.match(GROUP_HEAD);
    if (m) segs.push({ label: m[1], lines: [] });
    else segs[segs.length - 1].lines.push(line);
  }
  if (segs.length < 3 || decisionOptions(segs[0].lines.join("\n")).options.length) return [];
  const groups = segs.slice(1).map((s) => ({ label: s.label, ...decisionOptions(s.lines.join("\n")) }));
  return groups.every((g) => g.options.length >= 2) && new Set(groups.map((g) => g.label)).size === groups.length ? groups : [];
}
// The answer for picks {label: N}: "①1안, ②2안" in the questions' order; "" until every question has a pick that is one of its options.
function groupAnswer(groups, picks) {
  const parts = [];
  for (const g of groups ?? []) {
    const n = picks?.[g.label];
    if (!g.options.includes(n)) return "";
    parts.push(`${g.label}${n}안`);
  }
  return parts.join(", ");
}
// #152: a decision report as a view for the bubble: the question on top, one row per option, the recommended one marked, the "추천: N안" line
// folded into the row it names. Read with the same rules as decisionOptions / decisionGroups (nothing is guessed): -> null when the body has no
// options, or when something that is not an option line, a "추천" line or an indented detail sits between the options (then the bubble draws
// the body as before). A line below the last option that is not its detail stays under the options as "rest".
// decisionLayout(body) -> { question, options: [{ n, text, detail, recommended }], rest, recommended, reason } | null   (one question)
// decisionView(body) -> { intro, groups: [{ label, title, question, options, rest, recommended, reason }] } | null   (label "" = a single question)
const REC_LINE = /^\s*(?:[-*]\s*)?추천\s*[:：]\s*([1-3])안(.*)$/;
const optText = (s) => String(s ?? "").replace(/\s*[(（\[［][^)）\]］\n]{0,24}[)）\]］]\s*$/, (x) => (recMarked(x.replace(/^\s*[(（\[［]|[)）\]］]\s*$/g, "")) ? "" : x)).replace(/\s*[★⭐]+\s*$/, "").trim();
const recReason = (s) => {
  const t = String(s ?? "").trim().replace(/^[\s:：,，.。\-–—~]+/, "").trim();
  return /^[(（].*[)）]$/.test(t) ? t.slice(1, -1).trim() : t;
};
// A text without Markdown marks (bold, `code`, [label](url)) for the option rows, which are drawn as plain text so a press on a row never starts a text selection.
const mdPlain = (s) => String(s ?? "").replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1").replace(/(\*\*|__|`)/g, "");
function decisionLayoutRaw(body) {
  const { options, recommended } = decisionOptions(body);
  if (!options.length) return null;
  const lines = String(body ?? "").split(/\r?\n/);
  const found = lines.map((l) => l.match(OPT_LINE));
  const first = found.findIndex(Boolean);
  const last = found.length - 1 - [...found].reverse().findIndex(Boolean);
  const question = [], rest = [], opts = [];
  let cur = null, gap = false, reason = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = found[i];
    if (m) {
      const n = Number(m[1]);
      if (opts.some((o) => o.n === n)) return null; // the same number twice: not clear which is meant
      cur = { n, text: optText(m[3]) || m[3].trim(), detail: [], recommended: n === recommended };
      opts.push(cur);
      gap = false;
      continue;
    }
    if (recommended && i > last && /^\s*#{1,6}\s+(?:\d+[.)]\s*)?추천\s*$/.test(line)) continue; // the "추천" section heading: its one line is drawn as the tag on the option
    const r = line.match(REC_LINE);
    if (r && Number(r[1]) === recommended) { const t = recReason(r[2]); if (t) reason = reason ? reason + " " + t : t; gap = true; continue; }
    if (!line.trim()) { if (i < first) question.push(line); else if (i > last) rest.push(line); gap = true; continue; }
    if (i < first) { question.push(line); continue; }
    if (cur && !gap && /^(?:\t|\s{2,})\S/.test(line)) { cur.detail.push(line.trim()); continue; }
    if (i < last) return null;
    rest.push(line);
    cur = null;
  }
  const join = (a) => a.join("\n").trim();
  return { question: join(question), options: opts.sort((x, y) => x.n - y.n).map((o) => ({ ...o, detail: o.detail.join("\n") })), rest: join(rest), recommended, reason };
}
function decisionViewRaw(body) {
  const groups = decisionGroups(body);
  if (!groups.length) {
    const l = decisionLayout(body);
    return l ? { intro: "", groups: [{ label: "", title: "", ...l }] } : null;
  }
  const segs = [{ label: "", head: "", lines: [] }];
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const m = line.match(GROUP_HEAD);
    if (m) segs.push({ label: m[1], head: line, lines: [] });
    else segs[segs.length - 1].lines.push(line);
  }
  const out = [];
  for (const sg of segs.slice(1)) {
    const l = decisionLayout(sg.lines.join("\n"));
    if (!l) return null;
    const title = sg.head.replace(/^\s*(?:[-*#>]+\s*)?(?:\*\*)?/, "").replace(sg.label, "").replace(/^[\s.:：)]+/, "").replace(/\*\*/g, "").trim();
    out.push({ label: sg.label, title, ...l });
  }
  return { intro: segs[0].lines.join("\n").trim(), groups: out };
}
// #204: a decision card with options folds like the other long reports. `dropHeadLine(q, head)`: the text without its first line when that line only repeats the
// card's heading. decisionFoldPlan(view, head) -> { multi, intro, groups: [{ q, tail, lead, rest }], foldable }: per group the question `q` split into
// its last non-empty line `tail` (the ask right above the options, always drawn) and `lead` (the background before it); `intro` and `rest` come from the view.
// Collapsed, a card draws the tails and the option cards and hides intro, lead and rest; expanded it draws everything. `foldable` = something is hidden then.
const dropHeadLine = (q, head) => { const ls = String(q ?? "").split("\n"); return head && mdPlain(ls[0]).replace(/^[#>\s*-]+/, "").trim() === head ? ls.slice(1).join("\n").trim() : String(q ?? "").trim(); };
function decisionFoldPlan(view, head) {
  const gs = view?.groups ?? [];
  const multi = gs.length > 0 && gs[0].label !== "";
  const intro = dropHeadLine(view?.intro, head);
  const groups = gs.map((g, gi) => {
    const q = gi === 0 && !multi ? dropHeadLine(g.question, head) : String(g.question ?? "").trim();
    const ls = q.split("\n");
    let at = ls.length - 1;
    while (at > 0 && !ls[at].trim()) at--;
    return { q, tail: ls[at].trim(), lead: ls.slice(0, at).join("\n").trim(), rest: String(g.rest ?? "").trim() };
  });
  return { multi, intro, groups, foldable: Boolean(intro) || groups.some((g) => Boolean(g.lead) || Boolean(g.rest)) };
}
// #379: the question line a coordinator choice card draws above its options. A reply card holds the whole text, so the question is not repeated; only when the card is
// folded (more than 4 parts, not open) is its last non-empty line kept, so the buttons never stand alone. Without a card the whole question is drawn.
function poAskLine(question, card, open) {
  const q = String(question ?? "").trim();
  if (!card) return q;
  if (open || (card.parts?.length ?? 0) <= 4) return "";
  return q.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "";
}
// What a decision report offers when it has no "N안:" lines (#62): its "추천: ..." and "답: ..." lines, shown on the card without opening it,
// and the quoted answers after "답:" ("둘 다 진행" / "#59만" / "보류", also “…” and 「…」) as answer buttons when there are at least two.
// Read strictly from the body; "답" must start a word (not "정답:" / "답변:"). The "추천" line may carry the "답:" part after it on the same line.
// -> { lines: ["추천: ...", "답: ..."], answers: ["둘 다 진행", ...], recommended: "<the answer the 추천 text names>" | "" }
function decisionHintsRaw(body) {
  const lines = [];
  let answers = [];
  let rec = "";
  const cut = (s) => (s.length > 160 ? `${cutHead(s, 159)}…` : s);
  for (const raw of String(body ?? "").split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*]\s*)?/, "").trim();
    const r = line.match(/^추천\s*[:：]\s*(.*?)(?:\s*[.。]?\s+답\s*[:：].*)?$/);
    if (r && r[1] && !rec) { rec = r[1].trim(); lines.push(cut(`추천: ${rec}`)); }
    const a = line.match(/(?:^|[\s.。,)])답\s*[:：]\s*(\S.*)$/);
    if (a && !answers.length && !lines.some((x) => x.startsWith("답:"))) {
      const got = [];
      for (const m of a[1].matchAll(/"([^"\n]{1,40})"|“([^”\n]{1,40})”|「([^」\n]{1,40})」/g)) {
        const w = (m[1] ?? m[2] ?? m[3]).trim();
        if (w && !got.includes(w)) got.push(w);
      }
      answers = got.length >= 2 && got.length <= 6 ? got : [];
      lines.push(cut(`답: ${a[1].trim()}`));
    }
  }
  return { lines, answers, recommended: rec ? (answers.find((w) => rec.includes(w)) ?? "") : "" };
}
// Who is writing right now: the room's PO (its own terminal is working) and its leaders that have work going on -> [{who, name}] (PO first,
// then the leaders by shown name). `who` is the timeline owner key ("po" or "l:<hc name>"), the same the entries use. Pure; the dots
// bubbles read this, never the unread counts. For the "코디네이터 모름" room only leaders count (there is no PO terminal to watch).
// A leader's own hc status is "working" only during its own turns: while it waits for a team member it reads "done" or idle. So a leader has
// work going on when its terminal OR any terminal below it (the `parent` chain) is working or blocked (waiting for a permission), and for
// TYPING_GRACE_MS after the last such moment (`track`, kept by typingSync) so a short gap does not make the dots flicker. The grace ends
// earlier when the leader posts a report (the report bubble replaces the dots) or its terminal is gone. Status only, never screen text.
const isWorking = (t) => String(t?.status ?? "").trim().toLowerCase() === "working";
// #478: a terminal whose agent still runs (hc ls drops a closed one and gives a shell whose agent exited no status), so its worker can take more work.
const termAlive = (t) => Boolean(String(t?.status ?? "").trim()) && (t?.state === undefined || t.state === "live");
const isBusy = (t) => { const s = String(t?.status ?? "").trim().toLowerCase(); return s === "working" || s === "blocked"; };
const TYPING_GRACE_MS = 30000;
const TYPING_HOPS = 8; // how far up the parent chain a busy terminal marks its owners (and a loop guard)
// The addresses with work at or below them: every busy terminal and each terminal on its parent chain.
function busyAddrs(terms) {
  const list = terms ?? [];
  const byAddr = new Map();
  for (const t of list) if (t?.address) byAddr.set(t.address, t);
  const hot = new Set();
  for (const t of list) {
    if (!isBusy(t) || !t.address) continue;
    let cur = t;
    for (let i = 0; cur && i <= TYPING_HOPS; i++) {
      if (hot.has(cur.address)) break; // its owners are marked already (also ends a loop)
      hot.add(cur.address);
      cur = cur.parent ? byAddr.get(cur.parent) : null;
    }
  }
  return hot;
}
// What each address has at or below it, from the hc status of the terminals only: Map<address, {self, work, block}> where self is its own
// "working"/"blocked" (or null), work/block say that it or any terminal below it (the `parent` chain) is working / blocked.
function workStates(terms) {
  const list = terms ?? [];
  const byAddr = new Map();
  for (const t of list) if (t?.address) byAddr.set(t.address, t);
  const st = new Map();
  const get = (a) => { let e = st.get(a); if (!e) { e = { self: null, work: false, block: false }; st.set(a, e); } return e; };
  for (const t of list) {
    if (!isBusy(t) || !t.address) continue;
    const s = String(t.status).trim().toLowerCase();
    get(t.address).self = s;
    let cur = t;
    for (let i = 0; cur && i <= TYPING_HOPS; i++) {
      const e = get(cur.address);
      if (s === "blocked") e.block = true; else e.work = true;
      cur = cur.parent ? byAddr.get(cur.parent) : null;
    }
  }
  return st;
}
// The short label (5 chars at most) beside the dots, from real status only; "" when nothing is worth saying. Priority: waiting for an
// approval (itself or a member) > its own work > a team member's work > only the grace of the last work left (nobody works now).
const LABEL_BLOCKED = "승인 대기", LABEL_WORKING = "작업중", LABEL_TEAM = "팀원 작업", LABEL_GRACE = "잠시 대기";
function typingLabel(states, address) {
  const e = states?.get(address);
  if (e?.block) return LABEL_BLOCKED;
  if (e?.self === "working") return LABEL_WORKING;
  if (e?.work) return LABEL_TEAM;
  return LABEL_GRACE;
}
// The newest shown report of every leader as ms: Map<hc name, ms> from the loaded summaries [{leader, items}].
function leaderSaid(leaders) {
  const m = new Map();
  for (const s of leaders ?? []) {
    let x = 0;
    for (const it of s?.items ?? []) if (tlShown(it) && it.kind !== "start") x = Math.max(x, Number(it.ms) || 0); // #226: a 시작 report opens the work, so the dots go on
    if (x && s?.leader) m.set(s.leader, x);
  }
  return m;
}
// Keeps `track` (Map<hc name, {at, rep, stop, on}>) up to date: at = when work was last seen, on = it was seen at the last sync, rep = the newest
// report seen, stop = a report came after the work began (no grace). Call it with the same terminals and `said` (leaderSaid) the dots are drawn from.
function typingSync(track, terms, said, now) {
  const list = terms ?? [];
  const hot = busyAddrs(list);
  const busy = new Set(), live = new Set();
  for (const t of list) {
    const n = String(t?.name ?? "");
    if (!isAgentName(n)) continue;
    live.add(n);
    if (hot.has(t.address)) busy.add(n);
  }
  for (const n of live) {
    const r = Number(said?.get(n)) || 0;
    let e = track.get(n);
    if (!e) {
      if (!busy.has(n)) continue;
      e = { at: 0, rep: r, stop: false, on: false };
      track.set(n, e);
    }
    if (busy.has(n) && !e.on) e.stop = false; // new work after a quiet moment starts a fresh grace
    if (r > e.rep) { e.rep = r; e.stop = true; }
    if (busy.has(n)) { e.on = true; e.at = now; }
    else { e.on = false; if (e.stop || now - e.at > TYPING_GRACE_MS) track.delete(n); }
  }
  for (const n of [...track.keys()]) if (!live.has(n)) track.delete(n); // the terminal is gone
}
const typingGrace = (e, now) => Boolean(e) && !e.on && !e.stop && e.at > 0 && now - e.at <= TYPING_GRACE_MS;
// The leaders that are only in their grace now, as one text: the poll adds it to statusSig so the dots go away at the end of the grace.
function graceKey(track, now) {
  const out = [];
  for (const [n, e] of track ?? []) if (typingGrace(e, now)) out.push(n);
  return out.sort().join(",");
}
function typingNow(terms, room, memo, track = null, now = 0, subs = null) {
  const list = terms ?? [];
  const out = [];
  if (!room) return out;
  if (room !== PO_OTHER) {
    const po = poList(list).find((p) => p.id === room);
    const term = po ? list.find((t) => t.address === po.address) : null;
    if (term && isWorking(term)) out.push({ who: "po", name: po.label, label: LABEL_WORKING, ...(subs ? { addr: term.address } : {}) });
  }
  if (soloMode(list)) { // #90: the room is one plain Claude terminal: a single "working" line while it works, and nothing about leaders
    const row = soloRooms(list, { [room]: [""] })[0];
    const term = row ? list.find((t) => t.address === row.address) : null;
    return term && isWorking(term) ? [{ who: "po", solo: true, name: row.label, label: LABEL_WORKING }] : [];
  }
  const hot = busyAddrs(list), states = workStates(list);
  const seen = new Set();
  const leaders = [];
  for (const t of list) {
    const n = String(t?.name ?? "");
    if (!isAgentName(n) || seen.has(n) || leaderOwner(list, n, t.address) !== room) continue;
    if (!hot.has(t.address) && !typingGrace(track?.get(n), now)) continue;
    seen.add(n);
    leaders.push({ who: `l:${n}`, name: leaderName(n, t, memo), label: typingLabel(states, t.address), ...(subs ? { addr: t.address } : {}) });
  }
  leaders.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return [...out, ...leaders, ...(subs ? crewRows(list, room, subs, now) : [])]; // #171: team members and subagents under the room's leaders
}
// #171-begin group-chat look: role avatars, the current-step line, the 완료 card and the fold line (pure; copied verbatim into inbox/main.js, a test keeps both the same)
// The role of a team member by its hc name: dev-* / worker-* -> 개발자, review-* -> 검토자, anything else under a leader -> 팀원. `glyph` is the letter in its avatar.
const ROLES = { dev: { label: "개발자", glyph: "개" }, review: { label: "검토자", glyph: "검" }, member: { label: "팀원", glyph: "팀" }, sub: { label: "서브에이전트", glyph: "서" } };
function roleOf(name) {
  const n = String(name ?? "").trim().toLowerCase();
  const key = /^(dev|worker|impl)(-|$)/.test(n) ? "dev" : /^review(er)?(-|$)/.test(n) ? "review" : "member";
  return { key, ...ROLES[key] };
}
// The leader terminal above `t` (its `parent` chain, at most TYPING_HOPS up) or null.
function leaderAbove(list, t) {
  const byAddr = new Map();
  for (const x of list ?? []) if (x?.address) byAddr.set(x.address, x);
  let cur = t?.parent ? byAddr.get(t.parent) : null;
  for (let i = 0; cur && i < TYPING_HOPS; i++) {
    if (isAgentName(cur.name)) return cur;
    cur = cur.parent ? byAddr.get(cur.parent) : null;
  }
  return null;
}
// One line of a hc status message for the grey step line: control characters out, spaces squeezed, at most `max` characters ("…" when cut); "" when there is none.
const STEP_MAX = 100;
function stepLine(msg, max = STEP_MAX) {
  const s = String(typeof msg === "string" ? msg : "").replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g, " ").replace(/\s+/g, " ").trim();
  const a = Array.from(s);
  return a.length > max ? `${a.slice(0, max - 1).join("").trimEnd()}…` : s;
}
// The step line from `hc get <t> --json` ({code, stdout}): its status.msg while the terminal is working / blocked, else "" (nothing is read from the screen).
function stepFromGet(r) {
  if (!r || Number(r.code) !== 0) return "";
  let j = null;
  try { j = JSON.parse(String(r.stdout ?? "")); } catch { return ""; }
  const st = j?.status;
  const s = String(st?.state ?? "").trim().toLowerCase();
  return st && typeof st === "object" && (s === "working" || s === "blocked") ? stepLine(st.msg) : "";
}
// The addresses whose `hc get` status.msg is worth reading: busy terminals that are a hub, a leader or a team member under a leader (at most `cap`).
function stepTargets(terms, cap = 8) {
  const list = terms ?? [];
  const out = [];
  for (const t of list) {
    if (out.length >= cap) break;
    if (!t?.address || !isBusy(t)) continue;
    if (isAgentName(t.name) || isHubTerm(t) || leaderAbove(list, t)) out.push(t.address);
  }
  return out;
}
// #181: what a running subagent does, for its bubble and for the leader's grey line. `task` is the stored description (else the type) up to 80 characters,
// `name` is the same text cut at 40 (the leader line names its subagents with it); the title above a subagent's own bubble is the fixed role label instead.
const SUB_TASK_MAX = 80;
const SUB_NAMES = 2; // the leader line names at most this many running subagents, the rest are "외 N개"
// "45초째" / "1분 20초째" / "2시간 5분째" (nothing for an unknown or future start).
function elapsedText(ms) {
  const s = Math.floor(ms / 1000);
  if (!Number.isFinite(s) || s < 0) return "";
  if (s < 60) return `${s}초째`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}분 ${s % 60}초째` : `${m}분째`;
  return m % 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분째` : `${Math.floor(m / 60)}시간째`;
}
// The bubble text of a subagent row ({task, started}): {head, time}. `head` is always the task text (up to 80 characters) when there is one, else the generic
// "서브에이전트 작업 중 ··" (neither description nor type); `time` is the running time ("" when the start is unknown).
function subBubble(x, now = 0) {
  const task = String(x?.task ?? "");
  const started = Number(x?.started) || 0;
  return { head: task || "서브에이전트 작업 중 ··", time: started > 0 ? elapsedText(now - started) : "" };
}
// The leader's grey line about its running subagents (the `subRunning` list, newest first): "서브 3개: 가 · 나 외 1개"; "" when none runs.
function subSummary(run) {
  const list = Array.isArray(run) ? run : [];
  if (!list.length) return "";
  const names = list.slice(0, SUB_NAMES).map((r) => r.name);
  const rest = list.length - names.length;
  return `서브 ${list.length}개: ${names.join(" · ")}${rest > 0 ? ` 외 ${rest}개` : ""}`;
}
// Running subagents of one terminal address from `inbox.cjs subagents` ({address: [{id, type, desc, state, started}]}): newest first, stale ones (an hour) dropped.
const SUB_RUN_TTL = 60 * 60000, SUB_ROWS = 6;
function subRunning(map, addr, now = 0) {
  const raw = map && typeof map === "object" && Object.prototype.hasOwnProperty.call(map, addr) && Array.isArray(map[addr]) ? map[addr] : [];
  return raw.filter((r) => r && typeof r.id === "string" && r.id && r.state !== "done" && !(now - (Number(r.started) || 0) > SUB_RUN_TTL))
    .sort((a, b) => (Number(b.started) || 0) - (Number(a.started) || 0) || (a.id < b.id ? -1 : 1))
    .map((r) => ({ id: r.id, name: stepLine(r.desc, 40) || stepLine(r.type, 40) || ROLES.sub.label, task: stepLine(r.desc, SUB_TASK_MAX) || stepLine(r.type, SUB_TASK_MAX), started: Number(r.started) || 0 }));
}
// #251: the step text next to a message's "⚙️ 작업 중" chip: the first line of a status message, at most `max` characters ("…" when cut), and only when it has
// Korean in it (the person reads short Korean; a raw English terminal line is not shown inline); "" otherwise.
const WORK_STEP_MAX = 40;
function workStep(msg, max = WORK_STEP_MAX) {
  const s = stepLine(String(typeof msg === "string" ? msg : "").split("\n")[0], max);
  return /[가-힣]/.test(s) ? s : "";
}
// The "working" rows of the team members and subagents of a room's leaders (the leaders' own rows come from typingNow): [{who: "m:<address>" | "s:<address>#<id>",
// name, role, glyph, addr, label}]. A member counts while it is busy itself; a subagent while it runs (the hook records it per owning terminal).
function crewRows(terms, room, subs, now = 0) {
  const list = terms ?? [];
  const out = [];
  if (!room) return out;
  const mine = (t) => { const l = leaderAbove(list, t); return l && leaderOwner(list, l.name, l.address) === room ? l : null; };
  const owned = [];
  for (const t of list) {
    if (!t?.address) continue;
    if (isAgentName(t.name) ? leaderOwner(list, t.name, t.address) === room : !isHubTerm(t) && mine(t)) owned.push(t);
  }
  for (const t of owned.filter((x) => !isAgentName(x.name) && isBusy(x))) {
    const r = roleOf(t.name);
    out.push({ who: `m:${t.address}`, name: r.label, role: r.key, glyph: r.glyph, addr: t.address, label: String(t.status).trim().toLowerCase() === "blocked" ? LABEL_BLOCKED : LABEL_WORKING });
  }
  // #190: running subagents get no rows of their own; the leader's own bubble carries them (subSummary, see typingRow)
  return out;
}
// The short task id of a 완료 card: the report's PR / issue number (#171) when its link has one, else the leader's hc name without the agent prefix.
function taskId(e) {
  const m = /#\d+$/.exec(String(e?.it?.linkRef ?? ""));
  return m ? m[0] : String(e?.leader ?? "").replace(/^[a-z]+-(?=.)/, "");
}
const isDoneCard = (e) => isNotice(e) && e.it.kind === "done";
// #226 (F): in a thread, a report that needs no answer and is no 완료 card (시작, 멈춤, 재개, Opus 필요, other notes) is the leader's plain reply.
const isReply = (e) => String(e?.who ?? "").startsWith("l:") && Boolean(e.it) && !e.waiting && !e.wait && (!e.hc || hcReport(e)) && ["start", "stop", "resume", "other"].includes(e.it.kind);
// The one-line result of a 완료 card (the notice text without the leader's name and the kind word).
const doneResult = (it) => noticeText("", "완료", it).replace(/^완료(?: · )?/, "");
// Folds old announcements: a run of 2+ neighbouring notice rows (any leaders) (resume / stop notices and finished 완료 cards) becomes one
// {who: "fold", key, n (완료 cards), m (other notices), hidden: [entries]}. Never folded: a leader's newest row of any kind, its newest 완료 card, a waiting row,
// anything that is not a notice, and a row `keep(e)` asks to keep (an opened card). `open(key)` says that a fold is expanded: its rows follow the fold line.
function foldRuns(entries, open = () => false, keep = () => false) {
  const list = entries ?? [];
  const newest = new Map(), newestDone = new Map();
  list.forEach((e, i) => {
    if (!e?.leader || !String(e.who ?? "").startsWith("l:")) return;
    newest.set(e.leader, i);
    if (isDoneCard(e)) newestDone.set(e.leader, i);
  });
  const foldable = (e, i) => isNotice(e) && newest.get(e.leader) !== i && newestDone.get(e.leader) !== i && !keep(e);
  const out = [];
  for (let i = 0; i < list.length;) {
    let j = i;
    while (j < list.length && foldable(list[j], j)) j++;
    if (j - i >= 2) {
      const hidden = list.slice(i, j);
      const n = hidden.filter(isDoneCard).length;
      const key = `fold|${hidden[0].leader}|${hidden[0].key}`;
      const isOpen = Boolean(open(key));
      out.push({ key, who: "fold", ms: hidden[0].ms, leader: hidden[0].leader, n, m: hidden.length - n, open: isOpen, count: hidden.length });
      if (isOpen) out.push(...hidden);
      i = j;
    } else { out.push(list[i]); i += 1; }
  }
  return out;
}
const foldLabel = (n, m) => [n > 0 ? `작업 ${n}개` : "", m > 0 ? `중간 메시지 ${m}개` : ""].filter(Boolean).join(" · ");
// #219: the opened 완료 report without its first line when that line is the card's own result (the 핵심 line, with or without "핵심:", markers and
// ** ignored, case ignored): the card already shows it. Any other report is left as it is; a part that is left empty goes.
const doneKey = (s) => noticePlain(s).replace(/^핵심\s*[:：]\s*/, "").replace(/\s+/g, " ").trim().toLowerCase();
function doneParts(parts, result) {
  const list = parts ?? [], p = list[0], want = doneKey(result);
  if (!want || p?.t !== "prose" || typeof p.md !== "string") return list;
  const lines = p.md.split("\n");
  if (doneKey(lines[0]) !== want) return list;
  const md = lines.slice(1).join("\n");
  const h = String(p.html ?? "");
  const html = h.startsWith("<ul>") ? h.replace(/^<ul><li>[\s\S]*?<\/li>/, "<ul>").replace(/^<ul><\/ul>/, "") : h.replace(/^<p>[\s\S]*?<\/p>/, "");
  return md.trim() ? [{ ...p, html, md }, ...list.slice(1)] : list.slice(1);
}
// #171-end
// #69: the rooms with work going on, as a Set of room ids (a PO's id, or PO_OTHER): a room is working when its PO, a leader of it, or a team
// member below them is "working" right now. Status only (the terminals the poll already reads), no grace: it goes out as soon as all stop.
// Waiting for an approval ("blocked") is not working: the room's red count / "질문" chip says that.
function roomWorking(terms) {
  const list = terms ?? [];
  const out = new Set();
  const states = workStates(list);
  for (const p of poList(list)) if (states.get(p.address)?.work) out.add(p.id);
  for (const t of list) {
    if (!isAgentName(t?.name) || !states.get(t.address)?.work) continue;
    if (leaderOwner(list, t.name, t.address) === PO_OTHER) { out.add(PO_OTHER); break; }
  }
  return out;
}
// #119: the rooms whose PO has remote on, as a Set of room ids, from the desk's remote states (room -> {phase}). Only "on" / "already" count: sending, failed and
// unknown (and a room with no state yet) are off, so the mark never claims more than the last screen check or restore saw.
function remoteRooms(rc) {
  const out = new Set();
  for (const [room, r] of rc ?? []) if (r && (r.phase === "on" || r.phase === "already")) out.add(room);
  return out;
}
// A short text that changes exactly when something the desk shows from the terminals changes: the status, the wait label and the shown
// name of every PO and leader, and whether a leader has work below it (a team member working). The 1.5 s poll redraws a copy only when this
// differs from the last one (no redraw on a quiet second).
function statusSig(terms, remote) {
  const rows = [];
  const hot = busyAddrs(terms), states = workStates(terms);
  for (const t of terms ?? []) {
    const lead = isAgentName(t?.name);
    if (!lead && !poId(t)) continue;
    rows.push(`${t.address}|${String(t.status ?? "")}|${lead ? leaderWait(t) : ""}|${lead ? liveName(t) : ""}|${lead && hot.has(t.address) ? 1 : 0}|${lead && hot.has(t.address) ? typingLabel(states, t.address) : ""}`);
  }
  const w = [...roomWorking(terms)].sort().join(",");
  const r = [...(remote ?? [])].sort().join(","); // #119: a room's remote mark comes and goes with the desk's own state, not with a terminal
  return rows.sort().join("\n") + (w ? `\n#w:${w}` : "") + (r ? `\n#r:${r}` : ""); // #69: a working terminal that is no PO/leader (a member right under a PO) still moves a room dot
}
// ---- images (pasted, picked or dropped in the box; or pasted in the PO terminal and read back by the hook)
// A picture lives in <app root>/data/inbox/img/ (0600, written by this helper); a line of the desk's message names it as "[image: <path> — ...]"
// so the PO (Claude) can open it with Read, and the bubble shows the picture (`image()` takes the path relative to the app root, imgRel).
// Only a path inside that folder is ever drawn.
const IMG_EXT = /\.(png|jpe?g|gif|webp)$/i;
const MAX_IMGS = 4;
const imgLine = (p) => `[image: ${p} — open it with the Read tool]`;
const IMG_LINE = /^\[image: (.+?)(?: — [^\]]*)?\]$/;
const slashed = (x) => String(x ?? "").replace(/\\/g, "/");
const IMG_SUB = "data/inbox/img/";
function imgOk(root, p) {
  const d = slashed(root).replace(/\/+$/, "");
  const s = slashed(p);
  if (!d || !s || s.includes("..") || /[\u0000-\u001F]/.test(s)) return false;
  const pre = `${d}/${IMG_SUB}`;
  return s.startsWith(pre) && IMG_EXT.test(s) && s.length > pre.length && !s.slice(pre.length).includes("/");
}
// The path `image()` loads: relative to the app root ("data/inbox/img/<file>"), or "" when the picture may not be drawn.
function imgRel(root, p) { return imgOk(root, p) ? IMG_SUB + slashed(p).slice(slashed(root).replace(/\/+$/, "").length + 1 + IMG_SUB.length) : ""; }
// ---- other files (#179: pasted, picked or dropped in the box). A file is copied to <app root>/data/inbox/file/<8 hex>-<name> by the helper; a line of the
// message names it as "[file: <path> — ...]" so the PO (Claude) opens it with Read, and the bubble shows a chip with its name. Only a path in that folder
// counts as a file line (any other "[file: ...]" stays plain text).
const MAX_FILES = 4;
const fileLine = (p) => `[file: ${p} — open it with the Read tool]`;
const FILE_LINE = /^\[file: (.+?)(?: — [^\]]*)?\]$/;
const FILE_SUB = "data/inbox/file/";
const FILE_TAIL = /^[0-9a-f]{8}-[^/]+$/;
const noCtl = (s) => !!s && !s.includes("..") && !/[\u0000-\u001F]/.test(s);
function fileOk(root, p) {
  const d = slashed(root).replace(/\/+$/, "");
  const s = slashed(p);
  if (!d || !noCtl(s)) return false;
  const pre = `${d}/${FILE_SUB}`;
  return s.startsWith(pre) && FILE_TAIL.test(s.slice(pre.length));
}
// Without the app root (a hook line, a record): the path must still end in "/data/inbox/file/<8 hex>-<name>".
function fileShaped(p) {
  const s = slashed(p);
  const i = s.lastIndexOf(`/${FILE_SUB}`);
  return noCtl(s) && i >= 0 && FILE_TAIL.test(s.slice(i + 1 + FILE_SUB.length));
}
// The name a file is shown by: the saved name without its "<8 hex>-" prefix.
const fileName = (p) => slashed(p).split("/").pop().replace(/^[0-9a-f]{8}-/, "");
// A message text -> {text without its "[file: ...]" lines, files: the paths those lines named}. `root` (the app root) makes the check exact.
function splitFiles(text, root) {
  const s = String(text ?? "");
  if (!s.includes("[file: ")) return { text: s, files: [] };
  const files = [];
  const keep = [];
  for (const ln of s.split("\n")) {
    const m = FILE_LINE.exec(ln.trim());
    if (m && files.length < MAX_FILES && (root ? fileOk(root, m[1]) : fileShaped(m[1]))) files.push(m[1]); else keep.push(ln);
  }
  return { text: keep.join("\n").trim(), files };
}
// The attachments waiting in a box ([{path, file?: true}], pictures and files mixed) -> what goes out: the pictures and files (each capped) and the lines naming them.
function attachParts(list) {
  const a = Array.isArray(list) ? list : [];
  const imgs = a.filter((x) => x && !x.file).slice(0, MAX_IMGS);
  const files = a.filter((x) => x && x.file).slice(0, MAX_FILES);
  return { imgs, files, lines: [...imgs.map((x) => imgLine(x.path)), ...files.map((x) => fileLine(x.path))] };
}
// What a file chip shows: its size ("812 B", "34 KB", "1.5 MB") and an extension badge ("PDF"; "FILE" when the name has none).
const sizeText = (n) => { const b = Number(n) || 0; return b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`; };
const fileExt = (name) => { const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(name ?? "")); return m ? m[1].toUpperCase() : "FILE"; };
// Wrapper tags that are not part of a message: <hc from="..."> ... </hc> (a message another terminal sent to this one) and
// <pasted_content id="..."> ... </pasted_content id="..."> (what the terminal puts around a paste), also with the backslash forms
// (<\pasted_content ...>, <\/pasted_content ...>). Only a tag that opens a line, or a closing tag that ends one, is removed: a text that
// merely mentions a tag in the middle of a sentence keeps it. Pure. WRAP_CLOSE starts with (?<![ \t]) so a long run of blanks is tried from its
// first blank only (without it every blank starts a new attempt that runs to the end: quadratic).
const WRAP_OPEN = /^[ \t]*<[\\/]{0,2}(?:hc|pasted_content)\b[^<>\n]*>[ \t]*/gim;
const WRAP_CLOSE = /(?<![ \t])[ \t]*<\\?\/(?:hc|pasted_content)\b[^<>\n]*>[ \t]*$/gim;
function unwrapTags(text) {
  const t = String(text ?? "");
  if (!t.includes("<")) return t;
  return tlMemoGet("u", t, (s) => s.replace(/\r\n?/g, "\n").replace(WRAP_OPEN, "").replace(WRAP_CLOSE, "").replace(/\n{3,}/g, "\n\n").trim());
}
// A long message drawn in a bubble (#47): at most LONG_LINES lines and LONG_CHARS characters until the person presses "더 보기", so one huge
// paste (a whole log) cannot make every redraw lay out thousands of lines. -> {text, cut: true when something was left out, more: chars left out}.
// The 복사 chip still copies the whole text. Pure.
const LONG_LINES = 14, LONG_CHARS = 1500;
function clipLong(text) {
  const s = String(text ?? "");
  let end = Math.min(s.length, LONG_CHARS), n = 0, i = -1;
  while ((i = s.indexOf("\n", i + 1)) !== -1 && i < end) if (++n >= LONG_LINES) { end = i; break; }
  end = cutPoint(s, end);
  if (end >= s.length) return { text: s, cut: false, more: 0 };
  return { text: s.slice(0, end).trimEnd(), cut: true, more: s.length - end };
}
const moreLabel = (more) => `더 보기 · ${String(Math.max(0, Number(more) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}자 더`;
// A list item line of a Markdown source: "-", "*" or "+", or "1." / "1)", then a blank and some text.
const MD_ITEM = /^\s*(?:[-*+]|(\d{1,9})[.)])\s+\S/;
// A first line like "[lead-po-inbox] 최종 확인 요청": a [tag], a blank, a short title.
const MD_HEAD = /^\s*\[(?![ xX✓✔]?\])[^\]\n]{1,60}\][ \t]+\S[^\n]{0,60}$/; // not a checkbox line: "[ ] 할 일", "[x] 끝"
// pathLink:begin
// #202: a file or folder path in a bubble becomes a link (file:/// URL, percent-encoded) that onLink opens. Copied verbatim into inbox/main.js and inbox.cjs
// (a test keeps both the same). Recognized: /a/b (2+ segments), ~/x, C:\x or C:/x, each with an optional :line[:col] that is shown but not opened; a path with
// spaces only as the whole content of a `code` span. Never: relative paths, fenced code, inside a URL or an existing [..](..) link, [file: ..]/[image: ..] lines.
const PATH_CODE_LINK = true; // a `code` path keeps its code look as [`path`](url); false draws plain link text
const PATH_BAD = "<>\"'`|*?\\[\\](){}:;,，、。：；！？（）［］【】「」『』“”‘’…·"; // never inside a bare path: ends it
const PATH_SEG = `[^\\s/\\\\${PATH_BAD}]+`;
const PATH_BODY = `(?:[A-Za-z]:[\\\\/]${PATH_SEG}(?:[\\\\/]${PATH_SEG})*[\\\\/]?|~(?:/${PATH_SEG})+/?|(?:/${PATH_SEG}){2,}/?)`;
const PATH_LINE = "(?::\\d{1,7}(?::\\d{1,7})?)?";
const PATH_BARE = new RegExp(`(?<![^\\s(\\[{"'“‘=*|「『（［【])${PATH_BODY}${PATH_LINE}`, "g");
const PATH_ONLY = new RegExp(`^${PATH_BODY}$`);
const PATH_CSEG = `[^/\\\\<>"|*?:\\[\\]\\x00-\\x1f]+`; // inside a code span a space and ( ) , are fine
const PATH_CODE = new RegExp(`^(?:[A-Za-z]:[\\\\/]${PATH_CSEG}(?:[\\\\/]${PATH_CSEG})*[\\\\/]?|~(?:/${PATH_CSEG})+/?|(?:/${PATH_CSEG}){2,}/?)${PATH_LINE}$`);
const PATH_KEEP = /(`+[^`\n]*`+|\[[^\]\n]*\]\([^)\n]*\)|<?https?:\/\/[^\s<>"]*>?|www\.[^\s<>"]*)/;
const PATH_PARTICLE = /^(?:에서|에는|에도|에게|으로|부터|까지|처럼|보다|이다|입니다|이고|이며|이라|이나|에|은|는|이|가|을|를|의|와|과|로|도|만|랑|나)+$/; // a Korean particle glued to a path
// The paths of one line: [{start, end, path (without :line), text (shown), ticks ("" or the backticks around a code span)}], in order. Pure.
function pathSpans(line) {
  const out = [];
  if (!/[/\\]/.test(line) || /^\s*(?:[-*]\s+)?\[(?:file|image): /.test(line)) return out;
  let at = 0;
  line.split(PATH_KEEP).forEach((seg, i) => {
    if (i % 2) {
      const c = /^(`+)([^`]+)\1$/.exec(seg), t = c ? c[2].trim() : "";
      if (c && PATH_CODE.test(t)) out.push({ start: at, end: at + seg.length, path: t.replace(/:\d{1,7}(?::\d{1,7})?$/, ""), text: t, ticks: c[1] });
    } else {
      for (const m of seg.matchAll(PATH_BARE)) {
        const sfx = /:\d{1,7}(?::\d{1,7})?$/.exec(m[0])?.[0] ?? "";
        let p = m[0].slice(0, m[0].length - sfx.length);
        if (!sfx) {
          p = p.replace(/[.!]+$/, "");
          const h = /^(.*[A-Za-z0-9_-])([가-힣]+)$/.exec(p);
          if (h && PATH_PARTICLE.test(h[2])) p = h[1];
        }
        if (PATH_ONLY.test(p)) out.push({ start: at + m.index, end: at + m.index + p.length + sfx.length, path: p, text: p + sfx, ticks: "" });
      }
    }
    at += seg.length;
  });
  return out;
}
// The link URL of a path ("" when it cannot be encoded): file:///Users/x%20y/a.md, file:///C:/Users/x, file:///~/x. ( ) ' ! * are encoded too so the Markdown destination stays whole.
function pathUrl(p) {
  try {
    const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    const drive = /^[A-Za-z]:[\\/]/.test(p);
    const parts = (drive ? p : p.replace(/^\//, "")).split(drive ? /[\\/]/ : "/");
    const head = drive ? `${parts.shift()}/` : "";
    return `file:///${head}${parts.map(enc).join("/")}`;
  } catch { return ""; }
}
// The path a pathUrl link carries ("" for any other URL): /Users/x, C:/Users/x, ~/x.
function pathFromUrl(url) {
  const m = /^file:\/\/\/(.*)$/is.exec(String(url ?? ""));
  if (!m) return "";
  const parts = m[1].split("/").map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  const p = parts.join("/");
  if (/[\0\r\n]/.test(p)) return "";
  return /^[A-Za-z]:$/.test(parts[0]) || parts[0] === "~" ? p : `/${p}`;
}
// A Markdown source line with its paths written as links; a line without a path comes back as it is. Link text is backslash-escaped where Markdown would act on it.
function linkPathsMd(line) {
  const spans = pathSpans(line);
  if (!spans.length) return line;
  let out = "", at = 0;
  for (const sp of spans) {
    const url = pathUrl(sp.path);
    if (!url) continue;
    const label = sp.ticks && PATH_CODE_LINK ? `${sp.ticks}${sp.text}${sp.ticks}` : sp.text.replace(/[\\[\]*_`<&~]/g, "\\$&");
    out += `${line.slice(at, sp.start)}[${label}](${url})`;
    at = sp.end;
  }
  return out + line.slice(at);
}
// pathLink:end
// A message text as Markdown for a TextView.markdown(...).raw_html(false): wrapper tags removed first (they would print literally), a line that
// is only 【...】 made bold, images switched off (![x](y) -> a plain link), single line breaks kept as line breaks (Markdown would join them), and
// the list marks people type ("•", "1)") written as real Markdown items with a blank line before the list and after it (#66), so the view draws
// them as a list whose wrapped lines sit under the item text. The words themselves are never changed. Code fences are left as written.
// Never produces HTML: the view shows tags as text. Pure.
// A single "~" is written "\~" so the view does not strike text through between two of them ("3~4.5일 ... 1.5~2일" is a range, not a
// strikethrough); "~~text~~" stays a strikethrough. `code` spans and links/URLs are left as they are (an escape would show inside them). Pure.
const TILDE_KEEP = /(\[[^\]\n]*\]\(file:\/\/\/[^)\n]*\)|`+[^`\n]*`+|\]\([^)\n]*\)|<?(?:https?:\/\/|www\.)[^\s<>)]*>?)/;
function escTilde(ln) {
  if (!ln.includes("~")) return ln;
  return ln.split(TILDE_KEEP).map((seg, i) => (i % 2 ? seg : seg.replace(/(?<![~\\])~(?!~)/g, "\\~"))).join("");
}
function mdText(text) { return tlMemoGet("m", text, mdTextRaw); }
// #305: a message text as the cheap stand-in for its Markdown (the first draws after a restart, when the memo is empty and every bubble would be converted at once):
// the same words, line breaks kept, every character escaped (never raw HTML), no Markdown pass. TextView.html draws it, selectable like the real one. Pure.
function mdColdHtml(text) {
  const s = unwrapTags(text).replace(/\r\n?/g, "\n");
  return `<p>${escHtml(s).replace(/\n/g, "<br>")}</p>`;
}
function mdTextRaw(text) {
  const norm = (ln) => ln.replace(/!\[/g, "!\\[").replace(/^(\s*)[•‣▪◦●・]\s+/, "$1- ").replace(/^(\s*)(\d{1,3})[)）]\s+/, "$1$2. ");
  const src = unwrapTags(text).replace(/\r\n?/g, "\n").split("\n");
  // a first line like "[이름] 종류" over more text is the header of the message: shown bold, as a line of its own
  const first = src.findIndex((l) => l.trim());
  const head = first >= 0 && src.length > first + 1 && src.slice(first + 1).some((l) => l.trim()) && MD_HEAD.test(src[first]) && !src[first].includes("**") && !MD_ITEM.test(norm(src[first]));
  let fence = false, inList = false;
  const rows = [];
  for (let i = 0; i < src.length; i++) {
    const ln = src[i];
    if (/^\s*(?:```|~~~)/.test(ln)) { fence = !fence; inList = false; rows.push({ s: ln, flow: false }); continue; }
    if (fence) { rows.push({ s: ln, flow: false }); continue; }
    let s = escTilde(linkPathsMd(norm(ln)));
    if (head && i === first) s = `**${s.trim()}**`;
    else if (/^\s*【[^】\n]*】[:：]?\s*$/.test(s)) s = `**${s.trim()}**`;
    const m = MD_ITEM.exec(s);
    const item = Boolean(m) && (inList || m[1] === undefined || m[1] === "1"); // a "2025. 11" line is text, not a list that starts at 2025
    const prev = rows[rows.length - 1];
    const blank = !s.trim();
    // blank lines between two items of one list are dropped: a list with a gap between its items is drawn as paragraphs, and a numbered
    // list people write as "1. a", blank, "2. b" must look like the "-" list (compact); a gap only separates real paragraphs
    if (blank && inList) {
      let j = i + 1;
      while (j < src.length && !src[j].trim()) j++;
      if (j < src.length && !/^\s*(?:```|~~~)/.test(src[j]) && MD_ITEM.test(norm(src[j]))) continue;
    }
    // a list needs a blank line before it to be one, and the line after it a blank line to be out of it again
    if (prev?.flow && prev.s.trim() && ((item && !inList) || (!item && !blank && inList && !/^\s/.test(s)))) rows.push({ s: "", flow: true });
    if (blank) inList = false;
    else if (item) inList = true;
    else if (!/^\s{2,}/.test(s)) inList = false;
    rows.push({ s, flow: true, item });
  }
  return rows.map((r, i) => (r.flow && r.s.trim() && rows[i + 1]?.flow && rows[i + 1].s.trim() && !rows[i + 1].item && !/ {2}$/.test(r.s) ? r.s + "  " : r.s)).join("\n");
}
// A whole line that is only **bold** text.
const BOLD_LINE = /^\*\*(\S(?:(?:(?!\*\*).)*?\S)?)\*\*[ \t]*$/;
// The mdText source cut into what is drawn as its own TextView: [{s, bold}]. A line that is only **bold** text is its own block (bold: true, the
// ** removed), because the TextView draws no heavier weight inside a text but the whole view can be given one. Everything between stays
// Markdown as one block. A **bold** run inside a sentence is shown at the normal weight, without markers. Fences are skipped. Pure.
function mdBlocks(md) {
  const out = [];
  let cur = [], fence = false;
  const flush = () => { const s = cur.join("\n").replace(/^\n+|\n+$/g, ""); if (s.trim()) out.push({ s, bold: false }); cur = []; };
  for (const ln of String(md ?? "").split("\n")) {
    if (/^\s*(?:```|~~~)/.test(ln)) { fence = !fence; cur.push(ln); continue; }
    const m = fence ? null : BOLD_LINE.exec(ln);
    if (m) { flush(); out.push({ s: m[1], bold: true }); continue; }
    cur.push(ln);
  }
  flush();
  return out;
}
// A message text -> {text without its "[image: ...]" lines, imgs: the paths those lines named}.
function splitImgs(text) { return tlMemoGet("s", unwrapTags(text), splitImgsRaw); }
function splitImgsRaw(text) {
  const imgs = [];
  const keep = [];
  for (const ln of String(text).split("\n")) {
    const m = IMG_LINE.exec(ln.trim());
    if (m && imgs.length < MAX_IMGS) imgs.push(m[1]); else keep.push(ln);
  }
  return { text: keep.join("\n").trim(), imgs };
}
// What a bubble draws for `text` (+ `extra`, the paths the hook read back): the words, the pictures that may be drawn, and the numbers of
// "[Image #N]" placeholders (a picture pasted in the PO terminal) that have no picture to show - drawn as a small chip, never as raw text.
function bubbleParts(text, extra, root, extraFiles) {
  const si = splitImgs(text);
  const sf = splitFiles(si.text, root); // #179: "[file: ...]" lines (and the record's files) become name chips
  const sp = { text: sf.text, imgs: si.imgs };
  const files = [...sf.files, ...(Array.isArray(extraFiles) ? extraFiles : [])].filter((x, i, a) => a.indexOf(x) === i && fileOk(root, x)).slice(0, MAX_FILES).map((p) => ({ path: p, name: fileName(p) }));
  const nums = [...sp.text.matchAll(/\[Image #(\d+)\]/g)].map((m) => Number(m[1]));
  const words = sp.text.replace(/\[Image #\d+\][ \t]*/g, "").replace(/\n{3,}/g, "\n\n").trim();
  const all = [...sp.imgs, ...(Array.isArray(extra) ? extra : [])].filter((x, i, a) => a.indexOf(x) === i);
  const imgs = all.filter((x) => imgOk(root, x)).slice(0, MAX_IMGS);
  // pictures that may not be drawn (saved by an older version outside the app folder) and placeholders without one stay small chips
  const lost = all.length - imgs.length;
  const chips = [...nums.slice(imgs.length), ...Array.from({ length: Math.max(0, lost - nums.length) }, (_, i) => nums.length + i + 1)].slice(0, MAX_IMGS);
  return { text: words, imgs, chips, files };
}
// The shape a picture is drawn in: fits [w,h] into maxW x maxH keeping its proportions (never enlarged); unknown size -> 4:3.
function fitImg(w, h, maxW = 240, maxH = 200) {
  if (!(Number(w) > 0 && Number(h) > 0)) return { w: Math.min(200, maxW), h: Math.min(150, maxH) };
  const ow = Number(w), oh = Number(h);
  const k = Math.min(1, maxW / ow, maxH / oh);
  return { w: Math.max(24, Math.round(ow * k)), h: Math.max(18, Math.round(oh * k)) };
}
// The width (px) a message bubble asks for: the text's longest line at 12.5px (Korean and other wide glyphs ~13.5px, Latin ~7.4px) plus the
// bubble's padding and border, never under `min`. The bubble is then `w(this).max_w(80%)`: it hugs a short line and stops at the same
// share of the row as the left bubbles on a long one, and does not depend on how a text view reports its own intrinsic width.
function bubbleWidth(text, min = 64) {
  let widest = 0;
  for (const ln of String(text ?? "").split("\n")) {
    let w = 0;
    for (const ch of ln) w += ch.charCodeAt(0) < 0x250 ? 7.4 : 13.5;
    widest = Math.max(widest, w);
  }
  return Math.max(min, Math.ceil(widest * 1.05) + 28);
}
// ---- scroll: stay pinned to the newest while it is at the bottom
const PIN_SLACK = 40; // "at the bottom" means within this many px of it
// One look at the timeline's scroll handle: `st` = {pinned, ct} from the last look, `o` = {y, vh, ch} (offset, viewport and content height now).
// Content that grew while the view was pinned (a row came, the dots appeared, a picture loaded) -> go: scroll to the end again. A view the
// person scrolled up (nothing grew, yet it is not near the end) is not pinned any more and keeps its place.
function pinStep(st, o) {
  const y = Number(o?.y) || 0, vh = Number(o?.vh) || 0, ch = Number(o?.ch) || 0;
  const was = st ? st.pinned !== false : true;
  const prev = Number(st?.ct) || 0;
  const grew = ch > prev + 1;
  const near = y + vh >= ch - PIN_SLACK;
  // The growth only counts for a view that was at the END OF WHAT IT SHOWED before it (the handle's y is still the old layout's): a person
  // reading higher up (an expanded long bubble) is not dragged down by a new row, however often the content grows (#54).
  const nearPrev = prev > 0 ? y + vh >= prev - PIN_SLACK : true;
  // #67: the viewport got shorter (the input box grew under the list) while the view sat at the end of its old size: the end must stay on screen,
  // so it goes to the end again. A view reading higher up (not pinned, or not near the old end) keeps its place.
  const pvh = Number(st?.vh) || 0;
  const shrunk = pvh > 0 && vh < pvh - 1 && y + pvh >= (prev > 0 ? prev : ch) - PIN_SLACK;
  if (near) return { pinned: true, ct: ch, vh, go: was && (grew || shrunk) && y + vh < ch - 1 };
  if (was && grew && nearPrev) return { pinned: true, ct: ch, vh, go: true };
  if (was && shrunk) return { pinned: true, ct: ch, vh, go: true };
  return { pinned: false, ct: ch, vh, go: false };
}
// #72: the "jump to the newest" button shows while the view is scrolled up by more than JUMP_MIN px from the end (more than PIN_SLACK, so it is never
// there while the view follows), and a list that fits its viewport never shows it.
const JUMP_MIN = 80;
const jumpShown = (y, vh, ch) => (Number(ch) || 0) > (Number(vh) || 0) + 1 && (Number(y) || 0) + (Number(vh) || 0) < (Number(ch) || 0) - JUMP_MIN;
// #67: the box grows to this many rows, then scrolls inside itself (the list above keeps the rest of the height).
const INPUT_MAX_LINES = 4;
// A message the person just sent follows to the newest even from higher up: the first draw that shows a new last entry within SEND_FOLLOW_MS of the
// send (`at` = when it was sent, 0 = none) goes to the end once.
const SEND_FOLLOW_MS = 5000;
const sendFollow = (at, now, key, seen) => Number(at) > 0 && now - Number(at) < SEND_FOLLOW_MS && key !== (seen ?? "");
// ScrollHandle.scroll_to_item with an index reveals that row with the smallest scroll, so on a row TALLER than the viewport (an expanded long bubble, #54)
// it lands on the row's top, then on its bottom, then on its top again: every call flips the view. A re-pin call is therefore made only while the
// view is not at its end AND the content grew since the last call (`seen` = the content height at that call): within PIN_SLACK of the end, with
// nothing new to catch up on, a view stays where it is (a call there would flip it just the same).
// #183: and only while the view still sat at the end of the height of that last call (`seen` > 0): a draw's catch-up call fires 60/220ms after the draw
// from a pin that may be stale, so a person who has wheeled up since (reading an expanded long bubble) was pulled to the bottom and the view jumped.
const pinCall = (o, seen) => !atBottom(o?.y, o?.vh, o?.ch) && (Number(o?.ch) || 0) > (Number(seen) || 0) + 1 && !((Number(seen) || 0) > 0 && (Number(o?.y) || 0) + (Number(o?.vh) || 0) < Number(seen) - PIN_SLACK);
// #181: the host cuts a render off when the script takes too long ("This view could not be re-rendered"); a JS catch cannot see it. render() sets a breadcrumb
// (`open` = when the draw began, 0 = none) before building the view and clears it after: a breadcrumb still set after more than CUT_MS means that draw never came back.
const CUT_MS = 100; // #280: render is synchronous, so a breadcrumb open at a timer tick is already dead; this is only a margin (it was 600)
const renderCut = (open, now, ms = CUT_MS) => Number(open) > 0 && now - Number(open) > ms;
// #280: the banner stays until the mod asks for a redraw, and the old check (every PIN_TICK_MS, after CUT_MS) made it last 0.6-0.85s. JS is single-threaded and render() is
// synchronous, so a timer callback that still finds ITS draw's breadcrumb set (`drawCut`) knows that draw never came back: a short one-shot timer armed at the draw's start
// (RECOVER_MS) redraws at once; pinTick stays as the fallback (it only runs between draws, so an open breadcrumb there is dead too: CUT_MS is just a clock-skew margin).
// A cut draw's retry is "lite" (the optional decorations are skipped: LITE_* below) and `cutPlan` backs repeated cuts off so a draw that keeps failing cannot loop.
const RECOVER_MS = 24;
const DRAW_BUDGET_MS = 30; // a draw this far in (script side) drops the optional decorations for the rest of it
const CUT_WINDOW_MS = 20000, LITE_MIN_MS = 1500, LITE_MAX_MS = 30000, BUDGET_LITE_MAX_MS = 3000; // a run of slow (not cut) draws keeps the view lite for 3s at most
const drawCut = (open, id) => Number(id) > 0 && Number(open) === Number(id); // is the breadcrumb still the one of draw `id` (opened at id, never cleared)?
const overBudget = (open, now, ms = DRAW_BUDGET_MS) => Number(open) > 0 && now - Number(open) >= ms;
// #291: may another channel timeline be built in this draw? The first one always (the lists progress frame by frame); the rest only while the draw is within DRAW_BUDGET_MS
// (a channel left out keeps its last rows and the next frame goes on). `built` = how many this draw has built so far.
const roomBuildOk = (built, open, now, ms = DRAW_BUDGET_MS) => !(Number(built) >= 1) || !overBudget(open, now, ms);
// #305: a message's Markdown conversion that is not memoized yet (the first draws after a restart or a reload) runs inside a draw only while the draw is young.
// #309: not even the first one once the draw is past MD_COLD_MS: a load-triggered draw that had already spent ~24ms on the shell still converted one bubble and the host
// cut it off at ~50ms. A bubble left out is drawn as plain text (mdColdHtml), queued (MD_WARM_MAX at most) and converted after the draw in MD_WARM_SLICE_MS slices (mdWarm).
const MD_COLD_MS = 20, MD_WARM_MAX = 40, MD_WARM_SLICE_MS = 8;
const mdBuildOk = (open, now, ms = MD_COLD_MS) => !overBudget(open, now, ms);
// hist = the times of the recent cuts. -> {hist (pruned + now), n (cuts inside CUT_WINDOW_MS), redrawMs (wait before the retry draw: now, then 100ms doubling up to 2s), liteMs (how long draws stay lite: 1.5s doubling up to 30s)}
const cutPlan = (hist, now, liteMax = LITE_MAX_MS) => {
  const h = [...(Array.isArray(hist) ? hist : []).filter((x) => Number(x) <= now && now - Number(x) < CUT_WINDOW_MS), now];
  const n = h.length;
  return { hist: h, n, redrawMs: n <= 1 ? 0 : Math.min(2000, 100 * 2 ** Math.min(n - 2, 5)), liteMs: Math.min(liteMax, LITE_MIN_MS * 2 ** Math.min(n - 1, 5)) };
};
const liteNow = (until, now) => Number(until) > 0 && now < Number(until);
// steps = [[name, ms since the draw began], ...] (numbers and fixed names only, never message text) -> "view@4ms entries@9ms ..."; the last one is where a cut draw stopped
const stepText = (steps) => (Array.isArray(steps) ? steps : []).map(([n, ms]) => `${n}@${Math.max(0, Math.round(Number(ms) || 0))}ms`).join(" ");
// the same steps as the time each one took (from the previous step), the biggest sections of a slow draw's tail: "chat=9ms usage=3ms ..."
const stepSpans = (steps, end) => {
  const a = Array.isArray(steps) ? steps : [];
  return a.map(([n, ms], i) => `${n}=${Math.max(0, Math.round((i + 1 < a.length ? Number(a[i + 1][1]) : Number(end)) - Number(ms)) || 0)}ms`).join(" ");
};
// ---- selection: a drag-selected text must not be rebuilt under the pointer
const SEL_HOLD_MS = 120000, PRESS_HOLD_MS = 8000;
// st = {sel: a selection is settled, selAt, press: the pointer is down in the list, pressAt}. While true, background redraws wait.
const quietNow = (st, now) => Boolean((st?.sel && now - (st.selAt || 0) < SEL_HOLD_MS) || (st?.press && now - (st.pressAt || 0) < PRESS_HOLD_MS));
// #204: a row of the timeline list reports a new height (size-change event, after layout). A tall row can lay out much shorter for a moment (fresh text views) and
// re-expand: gpui clamps the offset to the short content, so the view ends up above the end until the late 60/220/250ms catch-ups. A view that is pinned (and not in
// the 더 보기/자세히 hold, not under a drag/selection) goes back to the end sentinel at once; one the person scrolled up from does not move. `prev` = this row's
// last height (0/missing = first report: nothing to compare), `h` = its height now; both are the row's own numbers (never mixed with the scroll handle's).
// -> { go: scroll to the end now, drop: the row fell by more than ROW_DROP_LOG (worth a diag line) }
const ROW_DROP_LOG = 200, ROW_MOVE = 1, ROW_LOG_MS = 2000;
function sizeFollow(o) {
  const prev = Number(o?.prev), h = Number(o?.h);
  if (!(prev > 0) || !Number.isFinite(h)) return { go: false, drop: false };
  return { go: Math.abs(h - prev) > ROW_MOVE && Boolean(o?.pinned) && !o?.reading && !o?.quiet, drop: prev - h > ROW_DROP_LOG };
}
// #208: the person's own bubble draws its whole text (#178), and its TextView can lay out (near) empty for a frame on a redraw and come back: a 1440px
// bubble reported 60px every few seconds, so the pinned list showed the messages above it and moved twice (the jump up and back). The same words in a
// bubble of the same width and text size cannot get shorter, so its text box keeps the tallest height seen for that (words, width, size) as its min height.
// `prev` = the floor so far (0/missing = none), `h` = the height just reported -> the new floor (never lower; an odd h keeps prev).
const TEXT_FLOOR_MAX = 800;
function textFloor(prev, h) {
  const p = Number(prev) > 0 ? Number(prev) : 0, n = Number(h);
  return Number.isFinite(n) && n > p ? n : p;
}

// A TextView selection event -> {start, end} (UTF-16 offsets into the Markdown source), or null when it carries no usable range.
// `len` is the length of the string the view was given: a range past it belongs to an older text and is dropped.
function selRangeOf(sel, len) {
  const r = sel?.range ?? sel;
  const a = Number(r?.start), b = Number(r?.end);
  return Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b > a && b <= len ? { start: a, end: b } : null;
}

// ---- bubble width: every message bubble (mine on the right, the PO's and the leaders' on the left) stops at a share of the chat column, so a long
// text wraps inside it and never reaches the opposite edge. `colW` is the chat column's width in px (null = not known yet).
const BUBBLE_SHARE = 0.75, BUBBLE_SIDE = 90, BUBBLE_MIN_CAP = 40;
// The chat column: the view's width less the room list beside it (none in a strip).
const chatColW = (winW, strip, narrow, roomW, slimW) => { const w = Number(winW); return Number.isFinite(w) && w > 0 ? Math.max(0, w - (strip ? 0 : narrow ? slimW : roomW)) : null; };

// #68: the room list's width, dragged by the person. Kept inside [ROOM_W_MIN, ROOM_W_MAX] and never wider than half the window, so the chat
// column keeps room; a missing or broken saved value is the default width.
const ROOM_W_MIN = 120, ROOM_W_MAX = 360, ROOM_W_KEY = "inbox.roomw";
const roomWidth = (raw, winW, dflt = 168) => {
  const w = Number(raw), win = Number(winW);
  const cap = Number.isFinite(win) && win > 0 ? Math.max(ROOM_W_MIN, Math.min(ROOM_W_MAX, Math.floor(win / 2))) : ROOM_W_MAX;
  const base = Number.isFinite(w) && raw !== "" && raw !== null ? w : dflt; // a dragged-past-zero value is clamped to the minimum, not replaced
  return Math.max(ROOM_W_MIN, Math.min(cap, Math.round(base)));
};
// #226: the width of the thread side pane, dragged by the person on its left edge. At least THREAD_W_MIN, and never so wide that the timeline
// beside it gets less than THREAD_MAIN_MIN of the chat column (the minimum wins in a narrow column; an unknown column has no cap); a missing or
// broken saved value is the default width.
const THREAD_W_MIN = 260, THREAD_MAIN_MIN = 360, THREAD_W_KEY = "inbox.threadw";
const threadWidth = (raw, colW, dflt = 380) => {
  const w = Number(raw), col = Number(colW);
  const cap = Number.isFinite(col) && col > 0 ? Math.max(THREAD_W_MIN, Math.floor(col - THREAD_MAIN_MIN)) : Infinity;
  const base = Number.isFinite(w) && raw !== "" && raw !== null ? w : dflt; // a dragged-past-zero value is clamped to the minimum, not replaced
  return Math.max(THREAD_W_MIN, Math.min(cap, Math.round(base)));
};
// The px a bubble may take: 75% of the column, and always leaving BUBBLE_SIDE px (the copy chip, the time, the gutters) on its other side, so
// the bubble and its chip fit the column down to narrow docks (150px column -> 60, 200 -> 110, 260 -> 170); only a column under ~130px gets the
// BUBBLE_MIN_CAP floor (a few characters), and the cap is never wider than the column itself. `minInner` is the widest picture (with its padding):
// when it fits beside the chip (minInner <= column - BUBBLE_SIDE) the cap is raised to it, as before; a column narrower than that keeps the cap
// and the caller scales the pictures down to it. null: width unknown, the caller uses a percentage.
function bubbleCap(colW, minInner = 0) {
  const w = Number(colW);
  if (!(Number.isFinite(w) && w > 0)) return null;
  const room = Math.floor(w - BUBBLE_SIDE);
  const cap = Math.min(Math.floor(w), Math.max(BUBBLE_MIN_CAP, Math.min(Math.floor(w * BUBBLE_SHARE), room)));
  const pic = Math.ceil(Number(minInner) || 0);
  return pic > cap && pic <= room ? pic : cap;
}

// ---- "코디네이터 새로 시작": the desk clears the 코디네이터 (/clear) and starts it again (/PO). Everything here is pure.
// #226: a channel's 코디네이터 needs no note (the channel's threads hold what was said): MEDIATOR_RESTART_STEPS 대화 비움 -> 코디네이터 다시 시작.
// Only a legacy /PO hub (a room no channel names as its 코디네이터) still writes a handoff note first: ~/.herdr-inbox/po/<po id>.handoff.md,
// RESTART_STEPS 노트 요청 -> 노트 작성됨 -> 대화 비움 -> 코디네이터 다시 시작. `n` = how many are done.
const RESTART_STEPS = ["노트 요청", "노트 작성됨", "대화 비움", "코디네이터 다시 시작"];
const MEDIATOR_RESTART_STEPS = ["대화 비움", "코디네이터 다시 시작"];
const RESTART_WAIT_MS = 5 * 60 * 1000; // a note that has not appeared by then: 다시 / 취소, nothing is cleared
const RESTART_POLL_MS = 2000; // how often the note file and the PO's state are looked at
const RESTART_CLEAR_MS = 20 * 1000; // how long the PO gets to finish /clear (its turn counter goes up) before /PO is given up on
const RESTART_MARK = "[desk:handoff]"; // first words of the request (the PO's own history shows it; the desk never reads the screen)
// Why the button cannot be pressed ("" when it can): the PO must be idle (not working, not on a prompt), a restart of it must not already run.
function restartBlock({ po = "", status = "", running = false } = {}) {
  const s = String(status ?? "").trim().toLowerCase();
  if (!po) return "코디네이터 터미널을 찾지 못했습니다";
  if (running) return "이 코디네이터를 새로 시작하는 중입니다";
  if (s === "blocked") return "코디네이터가 질문 중입니다 — 먼저 질문에 답하세요";
  if (s === "working") return "코디네이터가 작업 중입니다 — 끝난 뒤에 누르세요";
  return "";
}
// ---- "원격 연결 켜기" (#79): one click sends `/remote-control` to the room's terminal through the same `hc send` path as 새로 시작 (sendLine). The desk cannot
// press it for the person any other way (a skill cannot run the command). Pure part: why it cannot be pressed now ("" when it can).
const REMOTE_CMD = "/remote-control";
// The Remote Control title: without a name Claude Code titles the session from its prompts ("Coordinator session for …"), so a coordinator gets `코디네이터 · <folder>`.
const rcName = (cwd) => { const f = String(cwd ?? "").split(/[\\/]/).filter(Boolean).pop(); return f ? `코디네이터 · ${f}` : "코디네이터"; };
const remoteCmd = (cwd) => `${REMOTE_CMD} ${rcName(cwd)}`;
function remoteBlock({ po = "", status = "", running = false, sending = false } = {}) {
  if (sending) return "원격 연결 명령을 보내는 중입니다";
  return restartBlock({ po, status, running });
}
const CODEX_RC_TIP = "폰 ChatGPT 앱(Codex)에서 이 대화를 이어 쓰게 합니다. 이 Mac의 Codex 원격 연결 서버를 켜고, 실행 중인 Codex를 종료(/quit)한 뒤 같은 대화를 그 서버에 붙여 다시 실행합니다. 처음 연결하는 폰용 페어링 코드를 채널에 보여 줍니다";
const REMOTE_POLLS = 5, REMOTE_POLL_MS = 1000; // after the send: this many screen reads, this far apart (~5 s)
const REMOTE_URL = /https:\/\/claude\.ai\/code\/[^\s)\]>"'`]+/g;
// What the PO's screen says about Remote Control. `menu` = Claude Code's "already connected" menu (Disconnect this session / Show QR code / Continue), `active` = the
// footer says it is on, `url` = the last session link on screen, `off` = a disconnect line is on screen after the last on line (#109: that clears the saved on-record). Text copied from Claude Code's UI and NOT verified against a real terminal (UNVERIFIED).
function remoteScreen(text) {
  const clean = cleanText(text);
  const lines = clean.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
  const tail = lines.slice(-14).join("\n");
  // Only the three numbered option lines together count (prose that merely mentions these words is not the menu).
  const opt = (n, re) => new RegExp(`^\\s*(?:[❯>›▶]\\s*)?${n}[.)]\\s*${re}\\s*$`, "im").test(tail);
  const menu = opt(1, "Disconnect this session") && opt(2, "Show QR code") && opt(3, "Continue");
  const active = menu || /Remote Control (is )?(active|connected)/i.test(lines.slice(-8).join("\n"));
  // `seen` = the transcript line Claude Code prints when it turned on ("/remote-control is active · Continue here, on your phone, or at <url>", copied from a real
  // screen) is on screen and no later line says it was turned off. Weaker than `active`: that line scrolls away, and a disconnect line's wording is UNVERIFIED.
  let on = -1, off = -1;
  lines.forEach((l, i) => { if (/\/?remote[- ]control (is )?(active|connected)/i.test(l)) on = i; if (/remote[- ]control (is )?(disconnected|off|stopped|inactive)|disconnected (this )?session/i.test(l)) off = i; });
  const urls = clean.match(REMOTE_URL) ?? [];
  return { menu, active, seen: active || (on >= 0 && on > off), off: !active && off >= 0 && off > on, url: urls.length ? urls[urls.length - 1].replace(/[.,;:]+$/, "") : "" };
}
// The one-line system note for the room's chat. kind: on | already | fail | unknown.
function remoteNote(kind, r = {}) {
  const { url = "", why = "" } = r ?? {};
  const u = url ? ` — ${url}` : "";
  if (kind === "on") return `원격 연결 켜짐${u}`;
  if (kind === "already") return `이미 켜져 있음${u}`;
  if (kind === "unknown") return "원격 연결 명령을 보냈지만 5초 안에 화면에서 결과를 확인하지 못했습니다. 터미널에서 확인하세요";
  if (kind === "restore") return "Claude를 다시 시작했지만 원격 연결이 켜졌는지 화면에서 확인하지 못했습니다. 터미널에서 확인하세요";
  if (kind === "codex") return codexRemoteNote(r ?? {});
  return `켜지 못함: ${why || "알 수 없는 이유"}`;
}
// A Codex room: the phone's ChatGPT app (Codex) lists this Mac by its server name; a phone not paired yet types the short code before it expires.
function codexRemoteNote({ server = "", code = "", expiresAt = 0 } = {}) {
  const mac = server ? `이 Mac(${server})` : "이 Mac";
  const until = code && expiresAt ? ` · ${new Date(expiresAt).toTimeString().slice(0, 5)}까지` : "";
  return `원격 연결 켜짐 — 폰 ChatGPT 앱의 Codex에서 ${mac}을 고르면 이 대화가 보입니다${code ? `. 처음 연결하는 폰이면 페어링 코드 ${code}${until}` : ""}`;
}
// The line pasted into the PO (English: it is read by an agent). `file` is where the note goes (shown with ~).
function handoffAsk(file) {
  return `${RESTART_MARK} The user will restart you with /clear. Before that, write a handoff note to ${file} (overwrite it; create the folder if needed) so that the next session can continue seamlessly: (1) decisions and final checks the user still has to answer, (2) each running leader with its task, issue/PR and state, (3) what you were doing and the next steps, (4) anything that is only in this conversation. Keep it short and in the user's language. Do nothing else; reply "handoff written" when the file is saved.`;
}
// What the confirm line says: what will happen and how many decisions / final checks still wait on the person. `hand` = the legacy run with a handoff note.
function restartConfirm(decisions = 0, verifies = 0, hand = true) {
  const d = Math.max(0, Number(decisions) || 0), v = Math.max(0, Number(verifies) || 0);
  const wait = d + v ? `결정 대기 ${d}건 · 확인 대기 ${v}건이 있습니다(새로 시작해도 워커 쪽 대기는 그대로입니다).` : "결정·확인 대기는 없습니다.";
  const what = hand ? "코디네이터에게 인수인계 노트를 쓰게 한 뒤 대화를 비우고(/clear) 시작 줄로 다시 시작합니다." : "코디네이터의 대화를 비우고(/clear) 시작 줄로 다시 시작합니다(대화 기록은 채널에 남습니다).";
  return `${what} 코디네이터 입력칸은 비어 있어야 합니다(남은 글이 있으면 함께 보내집니다). ${wait}`;
}
// The steps for the room (four with the handoff note, `hand`, else two): `n` done, `fail` = the step at index n failed (so it shows as stopped).
function restartSteps(n = 0, fail = false, hand = true) {
  const steps = hand ? RESTART_STEPS : MEDIATOR_RESTART_STEPS;
  const k = Math.max(0, Math.min(steps.length, Number(n) || 0));
  return steps.map((label, i) => ({ label, state: i < k ? "done" : i === k ? (fail ? "fail" : "active") : "todo" }));
}
// The note may be fetched (text, not an empty file) and was written after the request (mtime in ms, 1 s slack for coarse file clocks).
const restartNoteFresh = (note, since) => Boolean(note && note.exists && Number(note.size) > 0 && Number(note.ms) >= Number(since) - 1000);
// One poll while the note is awaited: "wait" (no fresh note yet), "timeout" (the time is out), "idle-wait" (the note is there, the PO still works:
// let it finish), "go" (the note is there and the PO is idle for two looks in a row: clear it).
function restartPoll({ note, since, now, status, quiet = 0 } = {}) {
  const fresh = restartNoteFresh(note, since);
  const s = String(status ?? "").trim().toLowerCase();
  if (!fresh) return Number(now) - Number(since) >= RESTART_WAIT_MS ? "timeout" : "wait";
  if (s === "working" || s === "blocked") return "idle-wait";
  return Number(quiet) >= 1 ? "go" : "idle-wait";
}

// ---- Sending goes through `hc send` (the path leaders use), never through the screen: the PO pane may be 2 columns wide, where no row of the
// screen can be matched. `hc send <t> <text> --json` pastes the text and presses Enter; it prints {"started":true,"status":"idle|done","turn":N}
// (status and turn as they were BEFORE the send) or {"error":{"kind":"blocked|status_mismatch|...","message":...}}.
// The result of one `hc send`: ok only on exit code 0 and started === true. `why` is the Korean reason shown to the person, `detail` goes to diag.log.
function restartSendResult(r) {
  const code = r && Number.isFinite(Number(r.code)) ? Number(r.code) : -1;
  const out = String(r?.stdout ?? "").trim(), err = String(r?.stderr ?? "").trim();
  let j = null;
  try { j = JSON.parse(out); } catch {}
  const detail = `code ${code}; stdout ${cutHead(out, 160)}; stderr ${cutHead(err, 160)}`.replace(/\s+/g, " ");
  if (code === 0 && j && j.started === true) {
    const turn = Number(j.turn);
    return { ok: true, turn: Number.isFinite(turn) ? turn : null, status: String(j.status ?? ""), why: "", detail };
  }
  const kind = String(j?.error?.kind ?? "");
  // exit 0 and started:false with no error: `hc send` waited and gave up (a person's unfinished draft in the PO's input) — the text may or may not be in the box
  if (code === 0 && j && j.started === false && !j.error) return { ok: false, notStarted: true, turn: null, status: "", why: "코디네이터가 받아 시작하지 않았습니다(입력창에 쓰던 글이 있는지 확인하세요)", detail };
  const why = kind === "blocked" ? "코디네이터가 질문 중이라 받지 않았습니다"
    : kind === "status_mismatch" ? "코디네이터가 일하는 중이라 받지 않았습니다"
    : j?.error?.message ? `코디네이터가 받지 않았습니다(${cutHead(String(j.error.message), 80)})`
    : `hc send가 실패했습니다(종료 코드 ${code})`;
  return { ok: false, turn: null, status: "", why, detail };
}
// `hc get <t> --json` as {live, status, turn}; null when it did not answer. Status and turn do not depend on the pane's size.
function restartTerm(r) {
  if (!r || Number(r.code) !== 0) return null;
  let j = null;
  try { j = JSON.parse(String(r.stdout ?? "")); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const turn = Number(j.turn);
  return { live: String(j.state ?? "") === "live" && (j.exit_code === null || j.exit_code === undefined), status: String(j?.status?.state ?? "").trim().toLowerCase(), turn: Number.isFinite(turn) ? turn : null };
}
// The agent CLI (claude, codex, agy) a foreground process runs: its name or argv[0], or the script a node runtime runs (node <path>/agy). null = none.
const AGENT_BIN = /(^|[\\/])(claude|codex|agy|antigravity)(\.exe|\.js)?$/i;
const JS_RUNTIME = /(^|[\\/])(node|bun|deno)(\.exe)?$/i;
function procKind(f) {
  const argv = Array.isArray(f?.argv) ? f.argv.map(String) : [];
  const names = [String(f?.name ?? ""), ...argv.slice(0, 1), ...(JS_RUNTIME.test(argv[0] ?? "") || JS_RUNTIME.test(String(f?.name ?? "")) ? argv.slice(1).filter((a) => !a.startsWith("-")).slice(0, 1) : [])];
  for (const n of names) { const m = n.match(AGENT_BIN); if (m) { const b = m[2].toLowerCase(); return b === "agy" ? "antigravity" : b; } } // the kind id, not the binary name
  return null;
}
// The agent process of a terminal from `hc get <t> --json` ({code, stdout}): its foreground process when that is an agent CLI, else null (a shell prompt, a child in front).
function termPid(r) {
  if (!r || Number(r.code) !== 0) return null;
  let j = null;
  try { j = JSON.parse(String(r.stdout ?? "")); } catch { return null; }
  const f = j?.foreground, pid = Number(f?.pid);
  return Number.isInteger(pid) && pid > 1 && procKind(f) ? pid : null;
}
// Why nothing is sent now ("" when it can be): the terminal must be known and running, not on a prompt, not working (idle or done are both fine).
function restartSendBlock(term) {
  if (!term) return "코디네이터 터미널의 상태를 읽지 못했습니다";
  if (!term.live) return "코디네이터 터미널이 실행 중이 아닙니다";
  if (term.status === "blocked") return "코디네이터가 질문 중입니다";
  if (term.status === "working") return "코디네이터가 일하는 중입니다";
  return "";
}
// #133: Esc in the chat box stops the PO's running turn (the way Esc does in its terminal). One Esc only: a second one in a row opens Claude Code's rewind menu,
// so a press locks the key and the button for STOP_LOCK_MS. Why no Esc goes out now ("" when one can): the terminal must be known, running and working.
const STOP_LOCK_MS = 2500;
// #324: `who` names the terminal in the note ("코디네이터", or a leader in its own thread).
function stopBlock(term, who = "코디네이터") {
  if (!term) return `${who} 터미널의 상태를 읽지 못해 Esc를 보내지 않았습니다`;
  if (!term.live) return `${who} 터미널이 실행 중이 아니라 Esc를 보내지 않았습니다`;
  if (term.status === "blocked") return `${who}가 질문 중이라 Esc를 보내지 않았습니다(질문 카드의 Esc를 쓰세요)`;
  if (term.status !== "working") return `${who}가 일하는 중이 아니라 Esc를 보내지 않았습니다`;
  return "";
}
const stopLocked = (at, now) => Number(at) > 0 && Number(now) - Number(at) >= 0 && Number(now) - Number(at) < STOP_LOCK_MS;
// Is the Esc key of the chat box a stop? Only with no menu open, an empty box (text is never touched), the room's PO working now and no press just before.
const stopKey = (key, o) => String(key ?? "").toLowerCase() === "escape" && !o.menu && !String(o.text ?? "").trim() && Boolean(o.working) && !stopLocked(o.at, o.now);
// The room's PO terminal is working right now (its own hc status), from the live terminals: false for "코디네이터 모름" and for no PO.
function stopWorking(terms, pick) {
  const po = pick && pick !== PO_OTHER ? chatTarget(terms, [], pick).po : null;
  return Boolean(po) && String((terms ?? []).find((t) => t?.address === po)?.status ?? "").trim().toLowerCase() === "working";
}
// After `/clear` was sent (`sent` = the turn counter it reported, i.e. from before the command): "wait" while the PO still works or is on a prompt, or the counter
// has not gone up, "done" once the PO is idle/done and the counter is higher (/clear counts as one turn), "gone" when the terminal is not running any more.
// `done` counts too: herdr turns a "done" PO "idle" only once someone looks at its pane. That the line sent was really "/clear" is proven by restartClearCheck.
function restartClearState(sent, term) {
  if (!term || !term.live) return "gone";
  if (term.status === "working" || term.status === "blocked") return "wait";
  return term.turn !== null && sent !== null && term.turn > sent ? "done" : "wait";
}
// `hc send` does not empty the input box: text left there (a draft the person typed, or a chat line the desk only pasted: held / noenter) is sent together with it.
// The desk cannot read the box (no screen reads), so it blocks on its own records: a held / noenter chat line of this room younger than RESTART_DRAFT_MS.
const RESTART_DRAFT_MS = 10 * 60 * 1000;
function restartDraft(mine, room, now) {
  return (mine ?? []).some((m) => m && m.po === room && (m.status === "held" || m.status === "noenter") && Number(now) - (Number(m.at ?? m.ms) || 0) < RESTART_DRAFT_MS)
    ? "먼저 코디네이터 입력칸에 남은 글을 보내거나 지우세요(남아 있으면 함께 보내집니다). 채팅 말풍선의 Enter 버튼으로 보낼 수 있습니다" : "";
}
// What the PO's hook recorded as submitted (UserPromptSubmit -> kind "me" lines of po/<id>.jsonl) is the proof of what `hc send` really sent.
// The step-1 request must come back as exactly itself: a draft left in the input box is sent in front of it ("<draft><request>"), and the run stops.
// recs = [{ms, text}] ("me" lines); since = ms just before the send. "wait" = no record yet, "ok", "mismatch" (something else was submitted).
const SEND_PROOF_BACK_MS = 2000; // a hook line counts as proof of THIS send only from this long before the send started (clock slack); an older identical line is another send
const RESTART_REC_MS = 12 * 1000; // how long the desk waits for the record of a send (the hook writes it when the prompt is submitted)
const restartNorm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
function restartSubmitCheck(recs, since, expected) {
  const fresh = (recs ?? []).filter((x) => x && typeof x.text === "string" && Number(x.ms) >= Number(since));
  if (!fresh.length) return "wait";
  const e = restartNorm(expected);
  const same = (x) => { const r = restartNorm(x.text); return r.endsWith("…") ? e.startsWith(r.slice(0, -1).trimEnd()) : r === e; }; // a record longer than the hook's limit ends in "…"
  return fresh.every(same) ? "ok" : "mismatch";
}
// After the `/clear` send: the built-in /clear fires no UserPromptSubmit (verified on a scratch Claude Code: only SessionStart, source "clear"), so ANY new
// "me" record means the line reached the model as text. "text" = fail (no /PO), "clean" = no such record.
function restartClearCheck(recs, since) {
  return (recs ?? []).some((x) => x && Number(x.ms) >= Number(since)) ? "text" : "clean";
}
// ---- #188 "Claude 새로 시작": end the Claude program in the PO's terminal and start a FRESH Claude conversation in the SAME terminal (to clear a tangled or oversized context), then send /PO.
// Works only in a keep-mode POSIX shell terminal whose foreground program is claude (ending claude elsewhere would close the terminal). Everything here is pure.
const CLAUDE_SHELLS = /^(zsh|bash|sh|dash|fish)$/;
const CLAUDE_CWD_MAX = 1000;
// An absolute folder with no control character (a newline would end the typed line early); a drive path is accepted for a shell on Windows.
const claudeCwdOk = (cwd) => typeof cwd === "string" && cwd.length > 0 && cwd.length <= CLAUDE_CWD_MAX && !/[\x00-\x1f\x7f]/.test(cwd) && /^(\/|[A-Za-z]:[\\/])/.test(cwd);
// `hc get <t> --json` ({code, stdout}) as {live, status, shell (its own program is a POSIX shell), keep, pid (the agent process in front, or null), kind (its CLI id, or null),
// cwd (the folder it runs in, "" when not usable), turn}; null when unreadable.
function restartClaudeTerm(r) {
  if (!r || Number(r.code) !== 0) return null;
  let j = null;
  try { j = JSON.parse(String(r.stdout ?? "")); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const turn = Number(j.turn);
  const base = (Array.isArray(j.argv) ? String(j.argv[0] ?? "") : "").split(/[\\/]/).pop().replace(/^-/, "").replace(/\.exe$/i, "").toLowerCase();
  return {
    live: String(j.state ?? "") === "live" && (j.exit_code === null || j.exit_code === undefined),
    status: String(j?.status?.state ?? "").trim().toLowerCase(),
    shell: CLAUDE_SHELLS.test(base),
    keep: j.keep === true,
    pid: termPid(r),
    kind: termPid(r) ? procKind(j.foreground) : null,
    cwd: claudeCwdOk(j?.foreground?.cwd) ? j.foreground.cwd : "",
    turn: Number.isFinite(turn) ? turn : null,
  };
}
// #192: Claude is gone from a PO terminal that stayed: a live shell with no claude in front and not working or blocked. Anything unreadable or unsure is false (the room stays live).
const claudeGone = (term) => Boolean(term && term.live && term.shell && !term.pid && term.status !== "working" && term.status !== "blocked");
// Why the button cannot be pressed / the run cannot start ("" when it can). "working" is allowed (Esc stops the turn first, the confirm line warns). `running` = any restart of
// this room runs now. `term` (restartClaudeTerm) is checked when given: undefined = not read yet (the button), null = could not be read.
// `gone` (#192, claudeGone(term)): Claude is already gone from the shell, so no claude in front is expected.
// `label` names the agent CLI in the texts (agent-cli.cjs launch: label).
function restartClaudeBlock({ po = "", status = "", running = false, term, gone = false, label = "Claude" } = {}) {
  const s = String(status || term?.status || "").trim().toLowerCase();
  if (!po) return "코디네이터 터미널을 찾지 못했습니다";
  if (running) return "이 코디네이터를 재시작하는 중입니다";
  if (s === "blocked") return "코디네이터가 질문 중입니다 — 먼저 질문에 답하세요";
  if (term === undefined) return "";
  if (term === null) return "코디네이터 터미널의 상태를 읽지 못했습니다";
  if (!term.live) return "코디네이터 터미널이 실행 중이 아닙니다";
  if (!term.shell || !term.keep) return `이 터미널은 ${label}가 끝나면 터미널이 닫힙니다(셸에서 실행한 터미널만 새로 시작할 수 있습니다)`;
  if (!term.pid && !gone) return `${label}가 이 터미널에서 실행 중이 아닙니다`;
  if (!term.cwd) return `${label}가 실행 중인 폴더를 알 수 없어 새로 시작할 수 없습니다`;
  return "";
}
// The confirm sentence: what happens, what stays, the warnings (busy PO, a typed draft) and what still waits on the person.
function restartClaudeConfirm({ status = "", decisions = 0, verifies = 0, remote = false, gone = false, label = "Claude", exit = "/exit" } = {}) {
  const d = Math.max(0, Number(decisions) || 0), v = Math.max(0, Number(verifies) || 0);
  const busy = String(status ?? "").trim().toLowerCase() === "working" ? "코디네이터가 지금 일하는 중입니다 — 하던 작업은 먼저 멈춘(Esc) 뒤에 새로 시작합니다. " : "";
  const wait = d + v ? `결정 대기 ${d}건 · 확인 대기 ${v}건이 있습니다(새로 시작해도 워커 쪽 대기는 그대로입니다).` : "결정·확인 대기는 없습니다.";
  const rc = remote ? "원격 연결(Remote Control)이 켜져 있어 다시 켭니다." : "";
  if (gone) return `${label}가 꺼진 이 터미널에서 ${label}를 새로 실행한 뒤 코디네이터 시작 줄을 보냅니다. 이 방의 대화 기록은 그대로 두고 "새 세션 시작" 구분선 아래로 이어집니다. 역할 라벨(role=po)은 그대로 남습니다. ${rc ? `${rc} ` : ""}입력칸에 쓰던 글은 사라집니다. ${wait}`;
  return `${busy}이 터미널의 ${label}를 종료(${exit})하고, 같은 터미널에서 ${label}를 새로 실행한 뒤 코디네이터 시작 줄을 보냅니다. 지금 대화는 이어지지 않고 새 대화로 시작합니다(맥락을 비우는 용도). 역할 라벨(role=po)은 그대로 남습니다. ${rc ? `${rc} ` : ""}입력칸에 쓰던 글은 사라집니다. ${wait}`;
}
// The mediator (this terminal, role=po) runs on this model and effort; it follows agent-playbook MODEL_ASSIGNMENT (PO/mediator row). Keep it equal to MEDIATOR_CLAUDE in newspace.js
// (a test checks that); a model change is one edit in each. Without these flags the app's claude would start on the account default model.
const MEDIATOR_MODEL = "claude-sonnet-5-5", MEDIATOR_EFFORT = "medium";
// The line typed into the shell after claude exited ("" when the folder is not usable): cd to the folder claude ran in and start a fresh claude there (on the mediator model, see above); when remote control was on,
// the flag (with the room's name PO) turns it on again, appended last. #206: `dir` (a folder claudeAcctDir accepted) starts it on that Claude account
// (CLAUDE_CONFIG_DIR for this one command, quoted like the folder); without it the plain `claude` runs on the default account.
// `launch` = agent-cli.cjs launch's answer ({kind, argv, remoteFlag}): the chosen CLI and flags instead; the account and Remote Control apply only where that CLI has them.
// A Codex `dir` (one codexAcctDir accepted) goes into CODEX_HOME (agent-kinds.cjs KINDS.codex.accountEnv).
const ACCOUNT_ENV = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" };
function restartClaudeLine({ cwd = "", remote = false, dir = null, launch = null } = {}) {
  if (!claudeCwdOk(cwd)) return "";
  const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  const argv = Array.isArray(launch?.argv) && launch.argv.length && launch.argv.every((a) => typeof a === "string" && !/[\x00-\x1f\x7f]/.test(a)) && /^[\w./-]+$/.test(launch.argv[0]) ? launch.argv : null;
  const kind = !argv ? "claude" : launch.kind;
  const dirOk = typeof dir === "string" && claudeCwdOk(dir) && (kind === "claude" || (kind === "codex" && /[\\/]\.codex-accounts[\\/][a-z0-9][a-z0-9-]{0,18}$/.test(dir)));
  const env = dirOk && ACCOUNT_ENV[kind] ? `${ACCOUNT_ENV[kind]}=${q(dir)} ` : "";
  if (!argv) return `cd ${q(cwd)} && ${env}claude --model ${MEDIATOR_MODEL} --effort ${MEDIATOR_EFFORT}${remote ? ` --remote-control ${q(rcName(cwd))}` : ""}`;
  const rc = remote && typeof launch.remoteFlag === "string" && /^--?[a-z][a-z-]*$/.test(launch.remoteFlag) ? ` ${launch.remoteFlag} ${q(rcName(cwd))}` : "";
  return `cd ${q(cwd)} && ${env}${argv[0]}${argv.slice(1).map((a) => ` ${q(a)}`).join("")}${rc}`;
}
// #206: the account folder a new PO session should use, from the answer of `claude-account.cjs resolve --cwd <folder>` (its stdout): the dir only when it is exactly
// <home>/.claude-accounts/<id> with a valid id (the same check as `herdr-team.sh spawn`), else null = the default account (also for a broken or failed answer).
// `base` = ".codex-accounts" for the answer of `agent-account.cjs codex resolve` (a Codex account folder, for CODEX_HOME).
const CLAUDE_ACCT_ID = /^[a-z0-9][a-z0-9-]{0,18}$/;
function claudeAcctDir(stdout, home, base = ".claude-accounts") {
  let j = null;
  try { j = JSON.parse(String(stdout ?? "")); } catch { return null; }
  const dir = j && j.ok === true && typeof j.dir === "string" ? j.dir : "";
  const h = String(home ?? "").replace(/[\\/]+$/, "");
  if (!dir || !h || !claudeCwdOk(dir)) return null;
  for (const sep of ["/", "\\"]) {
    const root = `${h}${sep}${base}${sep}`;
    if (dir.startsWith(root) && CLAUDE_ACCT_ID.test(dir.slice(root.length))) return dir;
  }
  return null;
}
// The steps of the strip: Claude 종료 -> 새로 실행 -> (remote only) 원격 연결 확인 -> 코디네이터 시작. `n` done, `fail` = step n failed. Same shape as restartSteps.
// `unsure` (remote only): the run went on, but the remote step could not be confirmed (it shows as failed although the later step ran).
function restartClaudeSteps(n = 0, fail = false, remote = false, unsure = false, label = "Claude") {
  const labels = remote ? [`${label} 종료`, "새로 실행", "원격 연결 확인", "코디네이터 시작"] : [`${label} 종료`, "새로 실행", "코디네이터 시작"];
  const k = Math.max(0, Math.min(labels.length, Number(n) || 0));
  return labels.map((label, i) => ({ label, state: remote && unsure && i === 2 ? "fail" : i < k ? "done" : i === k ? (fail ? "fail" : "active") : "todo" }));
}
// The result of one `hc send` to the SHELL (no agent there): exit code 0 and no `error` means the line was typed and run (it prints started:false or null here, so
// restartSendResult, which wants started:true, does not fit). `detail` goes to diag.log.
function shellSendResult(r) {
  const code = r && Number.isFinite(Number(r.code)) ? Number(r.code) : -1;
  const out = String(r?.stdout ?? "").trim(), err = String(r?.stderr ?? "").trim();
  let j = null;
  try { j = JSON.parse(out); } catch {}
  const detail = `code ${code}; stdout ${cutHead(out, 160)}; stderr ${cutHead(err, 160)}`.replace(/\s+/g, " ");
  if (code === 0 && j && typeof j === "object" && !j.error) return { ok: true, why: "", detail };
  const why = j?.error?.message ? `터미널이 받지 않았습니다(${cutHead(String(j.error.message), 80)})` : `hc send가 실패했습니다(종료 코드 ${code})`;
  return { ok: false, why, detail };
}
// chat:end
// #219-nav:begin
// Channels (#219): a channel is a named place with an optional Herdr space and an optional PO (its room; the leaders of that PO are its agents). The list lives in
// <inbox dir>/channels.json (docs/inbox-contract.md §14). Pure rules only: no file and no terminal is read here. This block is copied verbatim between the markers into
// inbox/main.js (the mods cannot require a .cjs file); a test keeps the two copies identical.
const CHANNEL_NAME_MAX = 40;
// A channel name: trimmed and cut at CHANNEL_NAME_MAX code points (a surrogate pair is never split; createChannel counts the same way).
const channelName = (s) => [...String(s ?? "").trim()].slice(0, CHANNEL_NAME_MAX).join("");
// A channel description (optional, one line): whitespace runs become one space, trimmed and cut at CHANNEL_DESC_MAX code points.
const CHANNEL_DESC_MAX = 200;
const channelDesc = (s) => [...String(s ?? "").replace(/\s+/g, " ").trim()].slice(0, CHANNEL_DESC_MAX).join("");
// The channels of a parsed channels.json ({v:1, channels:[...]} or the bare array): only well-formed records, de-duplicated by id. A broken value is no channels.
// Fields this code does not know stay on the record (a rewrite must not drop what a newer desk wrote).
function cleanChannels(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.channels) ? raw.channels : [];
  const out = [];
  for (const c of list) {
    const id = typeof c?.id === "string" ? c.id.trim() : "";
    const name = typeof c?.name === "string" ? channelName(c.name) : "";
    if (!id || !name || out.some((x) => x.id === id)) continue;
    const { desc, archived, deleted, ...rest } = c;
    const d = typeof desc === "string" ? channelDesc(desc) : "";
    // desc (optional text), archived (a channel with no PO put in the 보관함) and deleted (a tombstone of a PO channel, kept so migration does not bring it back) are written only when set.
    out.push({ ...rest, id, name, space: typeof c.space === "string" && c.space ? c.space : null, po: typeof c.po === "string" && c.po ? c.po : null, created: typeof c.created === "string" ? c.created : "",
      ...(d ? { desc: d } : {}), ...(archived === true ? { archived: true } : {}), ...(deleted === true ? { deleted: true } : {}) });
  }
  return out;
}
// Adds one channel per PO room that has none yet (`rooms` [{id, name, space}]; a channel has the room when its id or its po is the room's id). The array itself comes
// back when nothing was added (callers compare by identity). Idempotent: two desks migrating the same file converge.
function migrateChannels(channels, rooms, now = Date.now()) {
  const list = cleanChannels(channels);
  const next = list.slice();
  for (const r of rooms ?? []) {
    const id = typeof r?.id === "string" ? r.id.trim() : "";
    if (!id || next.some((c) => c.id === id || c.po === id)) continue;
    next.push({ id, name: channelName(r.name) || channelName(id), space: typeof r.space === "string" && r.space ? r.space : null, po: id, created: new Date(Number(now) || Date.now()).toISOString() });
  }
  return next.length === list.length ? channels : next;
}
// A new channel: {channels: <the list with it>, channel} or {error} (a Korean reason). The name is trimmed, 1..CHANNEL_NAME_MAX chars, unique ignoring case; it only
// names a place: no PO and no space is started (`po` is null until something is attached).
function createChannel(channels, { name, space, account } = {}, now = Date.now()) {
  const list = cleanChannels(channels);
  const nm = String(name ?? "").trim();
  if (!nm) return { error: "채널 이름을 입력하세요." };
  if ([...nm].length > CHANNEL_NAME_MAX) return { error: `채널 이름은 ${CHANNEL_NAME_MAX}자 이하여야 합니다.` };
  if (list.some((c) => !c.deleted && c.name.toLowerCase() === nm.toLowerCase())) return { error: "같은 이름의 채널이 이미 있습니다." };
  let id = "";
  do { id = `ch-${Number(now).toString(36).slice(-5)}${Math.random().toString(36).slice(2, 6)}`; } while (list.some((c) => c.id === id));
  const channel = { id, name: nm, space: typeof space === "string" && space ? space : null, po: null, created: new Date(Number(now) || Date.now()).toISOString(),
    ...(typeof account === "string" && /^[a-z0-9][a-z0-9-]{0,18}$/.test(account) ? { account } : {}) }; // account: the Claude account its coordinator starts on ("default" or an id)
  return { channels: [...list, channel], channel };
}
// The channel a leader reports into: the one whose po is the leader's PO (never inferred from the space).
const channelOfLeader = (channels, leaderPo) => (leaderPo ? (channels ?? []).find((c) => c.po === leaderPo) ?? null : null);
// #260: `lines` = the person's lines (the desk's records): a wait whose report they already answered is shown as not waiting (waitAnswered), as in the timeline.
const waitOf = (t, s, lines) => { const w = leaderWait(t), it = s?.ask ?? s?.open; return w && it && waitAnswered(t.name, it.ms, lines) ? "" : w; };
// The live leaders of a channel for the Agents panel: [{id (hc name), label, address, waiting ("decision"|"verify"|""), working, title (its latest report), ms}], waiting first.
// `sums` = the collector's leaders (summaries), `memo` = the remembered names. A channel with no PO has none.
function channelLeaders(channel, terms, sums, memo, lines = null) {
  if (!channel?.po) return [];
  const out = [];
  for (const t of terms ?? []) {
    if (!isAgentName(t?.name)) continue;
    const s = (sums ?? []).find((l) => l.leader === t.name) ?? (sums ?? []).find((l) => t.address && l.terminal === t.address);
    if (leaderOwner(terms, t.name, t.address, s?.po, s?.channel) !== channel.po) continue;
    const rep = (s?.items ?? []).find((it) => it.kind !== "answered" && it.kind !== "say");
    out.push({ id: t.name, label: leaderName(t.name, t, memo), address: t.address, waiting: waitOf(t, s, lines), working: isWorking(t), title: rep?.title ?? "", ms: Number(rep?.ms) || 0 });
  }
  return out.sort((a, b) => (b.waiting ? 1 : 0) - (a.waiting ? 1 : 0) || a.label.localeCompare(b.label));
}
// Every channel's items in one list, newest first: [{...timeline entry, channel: <channel id>, key: "<channel id>|<key>"}]. `leaders` = [{s, owner}] and `poData` = {po: lines}
// as view() builds them, `mine` the desk's own lines. A channel with no PO has none; session dividers and waiting placeholders are left out. At most `max`.
function inboxAll(channels, leaders, poData, mine, now = 0, max = 100) {
  const out = [];
  for (const c of channels ?? []) {
    if (!c?.po) continue;
    for (const e of timeline(c.po, leaders, poData?.[c.po] ?? [], mine, [], now)) {
      if (e.who === "sep" || e.wait) continue;
      out.push({ ...e, channel: c.id, key: `${c.id}|${e.key}` });
    }
  }
  return out.map((e, i) => ({ e, i })).sort((a, b) => b.e.ms - a.e.ms || a.i - b.i).slice(0, max).map((x) => x.e);
}
// A channel whose space is not among the live spaces (`liveIds` = the ids read from the host, null = could not read: then nothing is called missing).
const spaceMissing = (channel, liveIds) => Boolean(channel?.space) && Array.isArray(liveIds) && !liveIds.includes(channel.space);
// The space id a PO terminal runs in (its `herdr.space` label), "" when unknown.
const poSpaceId = (terms, id) => String((terms ?? []).find((t) => id && poId(t) === id)?.labels?.["herdr.space"] ?? "");
// The rows of the channel list: the channels, plus a plain row for every live room (`rooms` = the view's tabs) no channel has yet (a room whose migration is not written
// yet, or "코디네이터 모름"), so no room is ever hidden. A room in the 보관함 has no row, and neither has a channel whose PO it is (it shows under 보관함 only).
// `gone` = room ids of deleted channels (deletedRooms): they get no plain row either. A channel with no PO that sits in the 보관함 has no row.
function channelRows(channels, rooms, gone = []) {
  const hidden = new Set((rooms ?? []).filter((r) => r?.archived).map((r) => r.id));
  const out = (channels ?? []).filter((c) => !(c.po && hidden.has(c.po)) && !(c.archived && !c.po));
  for (const r of rooms ?? []) {
    if (!r?.id || r.archived || gone.includes(r.id) || out.some((c) => c.id === r.id || c.po === r.id)) continue;
    out.push({ id: r.id, name: channelName(r.label || r.id), space: null, po: r.id, created: "", virtual: true });
  }
  return out;
}
// The channel on screen: the one navigated to while it has no PO or its PO is the room on screen (`pick`); else the channel of that room; else the navigated one.
function selectedChannel(rows, navChannel, pick) {
  const nav = (rows ?? []).find((c) => c.id === navChannel) ?? null;
  if (nav && (!nav.po || nav.po === pick)) return nav;
  return (rows ?? []).find((c) => c.po && c.po === pick) ?? nav ?? (rows ?? [])[0] ?? null;
}
// What a channel row shows: the unread count, the waiting leaders, a blocked PO and an off one, read from the room (`tabs`) of its PO.
function channelStat(channel, tabs) {
  const tab = channel?.po ? (tabs ?? []).find((x) => x.id === channel.po) : null;
  return { unread: tab?.unread ?? 0, n: tab?.n ?? 0, blocked: Boolean(tab?.blocked), off: Boolean(tab?.off), live: Boolean(tab) && !tab.off, remote: Boolean(tab?.remote) };
}
// One channel per po (the first record of it); channels without a po are all kept, in order.
function dedupeChannels(channels) {
  const pos = new Set();
  return (channels ?? []).filter((c) => !c.po || (!pos.has(c.po) && pos.add(c.po)));
}
// The channels to show: the ones not deleted (a tombstone stays in the file, see updateChannel).
const liveChannels = (channels) => (channels ?? []).filter((c) => !c?.deleted);
// The room ids a deleted channel keeps hidden: its own PO id, also while that PO runs again (#391); never another room of its folder.
// The archived rooms the 보관함 shows: not one whose channel was deleted (its tombstone hides the room, as deletedRooms does for the live list).
// Channel rows grouped by the Claude account their coordinator uses: [{label, rows}] in the accounts' order (기본 계정 first, unknown labels last), only groups with
// a channel. null with fewer than two accounts, so the list stays flat. acctOf(row) -> label or null; null goes to the account new sessions use (selected, else the first).
function acctGroups(rows, acctOf, accounts) {
  if (!Array.isArray(accounts) || accounts.length < 2) return null;
  const order = accounts.map((a) => a.label);
  const fallback = (accounts.find((a) => a.selected) ?? accounts[0]).label;
  const by = new Map();
  for (const x of rows ?? []) { const l = acctOf(x) || fallback; if (!by.has(l)) by.set(l, []); by.get(l).push(x); }
  const rank = (l) => { const i = order.indexOf(l); return i < 0 ? order.length : i; };
  return [...by.keys()].sort((a, b) => rank(a) - rank(b)).map((label) => ({ label, rows: by.get(label) }));
}
function keptRooms(tabs, channels) {
  const gone = new Set(deletedRooms(channels));
  return (tabs ?? []).filter((x) => x?.archived && !gone.has(x.id));
}
const deletedRooms = (channels) => (channels ?? []).filter((c) => c?.deleted && c.po).map((c) => c.po);
// Edit one channel of the list: `patch` {name?, desc?, deleted?, archived?, po?} -> {channels, channel, removed?} or {error} (a Korean reason). The name follows createChannel's rules
// (trimmed, 1..CHANNEL_NAME_MAX, unique ignoring case among the channels not deleted, not counting itself); desc is cut by nothing, it must fit CHANNEL_DESC_MAX (empty clears it).
// deleted: a channel with no PO is removed (nothing recreates it); one with a PO stays as a tombstone ({deleted: true}) so the migration does not add it again, and so does every
// other record of the same po, so a twin does not show up in its place. Saving an edit on a tombstone brings it back. `seed` {name, po, space} is the room a plain row
// stands for: when `id` is not in the file the record of that room is found by its po (a live one first, a tombstone too), and only when there is none is one made
// (id = po). So one room never gets a second record.
function updateChannel(channels, id, patch = {}, seed = null, now = Date.now()) {
  const list = cleanChannels(channels);
  let i = list.findIndex((c) => c.id === id);
  if (i < 0) {
    const po = typeof seed?.po === "string" ? seed.po.trim() : "";
    if (!po) return { error: "채널을 찾지 못했습니다." };
    const same = (c) => c.po === po;
    i = list.findIndex((c) => same(c) && !c.deleted);
    if (i < 0) i = list.findIndex(same);
    if (i < 0) i = list.findIndex((c) => c.id === po);
    if (i < 0) {
      if (po !== id) return { error: "채널을 찾지 못했습니다." };
      list.push({ id, name: channelName(seed.name) || channelName(id), space: typeof seed.space === "string" && seed.space ? seed.space : null, po, created: new Date(Number(now) || Date.now()).toISOString() });
      i = list.length - 1;
    }
  }
  const next = { ...list[i] };
  if (patch.name !== undefined || patch.desc !== undefined) delete next.deleted;
  if (patch.name !== undefined) {
    const nm = String(patch.name ?? "").trim();
    if (!nm) return { error: "채널 이름을 입력하세요." };
    if ([...nm].length > CHANNEL_NAME_MAX) return { error: `채널 이름은 ${CHANNEL_NAME_MAX}자 이하여야 합니다.` };
    if (list.some((c, j) => j !== i && !c.deleted && c.name.toLowerCase() === nm.toLowerCase())) return { error: "같은 이름의 채널이 이미 있습니다." };
    next.name = nm;
  }
  if (patch.desc !== undefined) {
    const d = String(patch.desc ?? "").replace(/\s+/g, " ").trim();
    if ([...d].length > CHANNEL_DESC_MAX) return { error: `채널 설명은 ${CHANNEL_DESC_MAX}자 이하여야 합니다.` };
    if (d) next.desc = d; else delete next.desc;
  }
  if (patch.archived !== undefined) { if (patch.archived) next.archived = true; else delete next.archived; }
  if (patch.space !== undefined) { const sp = typeof patch.space === "string" ? patch.space.trim() : ""; if (sp && !/^[A-Za-z0-9._:-]{1,80}$/.test(sp)) return { error: "스페이스 id가 올바르지 않습니다." }; next.space = sp || null; } // connects the channel to a space (null: none)
  if (patch.po !== undefined) {
    // #287: binds a started mediator (PO id) to a channel that has none. Once, never over another PO, never to an id another channel uses; the same id again is a no-op.
    const po = cleanPoId(patch.po);
    if (!po) return { error: "코디네이터 이름이 올바르지 않습니다." };
    if (next.deleted || next.archived) return { error: "지웠거나 보관한 채널에는 코디네이터를 연결할 수 없습니다." };
    if (next.po && next.po !== po) return { error: "이 채널에는 이미 다른 코디네이터가 연결돼 있습니다." };
    // #287: the same po again (a mediator started again for its channel) changes nothing and is not checked against the others
    if (next.po !== po && list.some((c, j) => j !== i && (c.id === po || c.po === po))) return { error: "다른 채널이 쓰는 코디네이터 이름입니다." };
    next.po = po;
  }
  if (patch.deleted === true) {
    if (!next.po) return { channels: list.filter((_, j) => j !== i), channel: next, removed: true };
    next.deleted = true;
    return { channels: list.map((c, j) => (j === i ? next : c.po === next.po ? { ...c, deleted: true } : c)), channel: next };
  }
  return { channels: list.map((c, j) => (j === i ? next : c)), channel: next };
}
// The entries of a channel's right-click menu: [{id: "edit"|"archive"|"restore"|"delete", label, disabled?}]. `o.live` = its PO runs (it cannot be deleted: its reports must stay
// visible), `o.canArchive` = its PO room may go to the 보관함 (the room's own rule: only an off room). A channel with no PO can always be put in the 보관함.
function channelMenuItems(channel, o = {}) {
  if (!channel) return [];
  const out = [{ id: "edit", label: "편집" }];
  if (channel.archived) out.push({ id: "restore", label: "꺼내기" });
  else if (!channel.po || o.canArchive) out.push({ id: "archive", label: "보관" });
  out.push(o.live ? { id: "delete", label: "삭제", disabled: "실행 중인 코디네이터가 연결돼 있어 지울 수 없습니다. 코디네이터를 끝낸 뒤 지우세요", hint: "코디네이터를 끈 뒤 삭제할 수 있습니다" } : { id: "delete", label: "삭제" });
  return out;
}
// The name a room (= the PO id `po`) shows wherever it names the channel (room header, room lists, thread head): the name of the channel whose po is that room
// (`channels` with deleted ones left out, as chans() gives them), else `fallback` (the PO label, as before channels).
const channelTitle = (channels, po, fallback = "") => (po && (channels ?? []).find((c) => c?.po === po)?.name) || fallback;
// #287: start a mediator (PO) for a channel that has none. The pure parts: which PO id it gets, the name and `hc run` arguments of its terminal, the answer of `hc run`, and why the
// button is not offered. The id is the channel's own id when that is a valid PO id nobody else uses, else a safe unique one; a live terminal of the same channel (label `channel`)
// is continued instead of started twice (a retry after a failed start), so orphan terminals do not pile up. A channel that already has a po whose mediator is not running
// (never came up, or its terminal was renamed away) keeps that id: the button starts it again under the same po, and the binding is a no-op.
const MED_NAME_MAX = 32; // hc run --name: 1-32 chars of a-z0-9-_
const MED_ID_MAX = 40; // the default PO id pattern (hubId); cleanPoId has the last word
const medCut = (s, n) => String(s).slice(0, n).replace(/-+$/, "");
const medSlug = (s) => medCut(String(s ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+/, ""), MED_ID_MAX) || "mediator";
// {id, reuse}: reuse = the address of a live PO terminal to continue ("" = start a new one). `terms` = the live terminals [{address, name, labels}].
function mediatorPlan({ ch, channels = [], terms = [] } = {}) {
  const others = (channels ?? []).filter((c) => c && c.id !== ch?.id);
  const used = (id) => others.some((c) => c.id === id || c.po === id);
  const live = [];
  for (const t of terms ?? []) { const po = poId(t); if (po) live.push({ po, address: String(t.address ?? ""), channel: String(t?.labels?.channel ?? "").trim() }); }
  if (cleanPoId(ch?.po)) { // a terminal under that po (its Claude gone), else one labelled with this channel whose po no other channel uses (the label watch renames it back)
    const own = live.find((x) => x.po === ch.po) ?? live.find((x) => x.channel === ch.id && !used(x.po));
    return { id: ch.po, reuse: own?.address ?? "" };
  }
  const mine = live.find((x) => x.channel === ch?.id && !used(x.po)) ?? live.find((x) => !x.channel && x.po === ch?.id && !used(x.po));
  if (mine) return { id: mine.po, reuse: mine.address };
  const taken = (id) => used(id) || live.some((x) => x.po === id);
  const base = cleanPoId(ch?.id) ? ch.id : medSlug(ch?.id);
  let id = base;
  for (let n = 2; (taken(id) || !cleanPoId(id)) && n < 1000; n++) id = `${medCut(base, MED_ID_MAX - String(n).length - 1)}-${n}`;
  return { id, reuse: "" };
}
// The terminal name of a mediator: coord-<channel name, else id> cut to 32, with a number when a live terminal has it (names are unique among the live ones).
function mediatorName(id, terms = [], channelName = "") {
  const names = new Set((terms ?? []).map((t) => String(t?.name ?? "")));
  const slug = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  const base = `coord-${slug(channelName) || slug(id)}`;
  let name = medCut(base, MED_NAME_MAX);
  for (let n = 2; names.has(name) && n < 1000; n++) name = `${medCut(base, MED_NAME_MAX - String(n).length - 1)}-${n}`;
  return name;
}
// The `hc run` arguments: no argv, so it is the machine's own shell (Claude is typed into it afterwards); --keep lets the restart of Claude work in it.
const mediatorRunArgs = ({ name, cwd, id, space, channelId }) => ["run", "--bg", "--json", "--no-parent", "--keep", "--name", name, "--cwd", cwd,
  "--label", `${NAMES.labelRole}=${NAMES.hubRole}`, "--label", `${NAMES.hubIdLabel}=${id}`, ...(space ? ["--label", `herdr.space=${space}`] : []), "--label", `channel=${channelId}`];
// The stdout of `hc run --json` -> {address} | {error} (a short Korean reason).
function mediatorRunResult(stdout) {
  let j = null;
  try { j = JSON.parse(String(stdout ?? "").trim()); } catch {}
  if (!j || typeof j !== "object") return { error: "hc의 결과를 읽지 못했습니다" };
  if (typeof j.address !== "string" || !j.address) return { error: "hc의 결과에 터미널 주소가 없습니다" };
  return { address: j.address };
}
// Why the 코디네이터 켜기 button is not offered ("" = it is): `running` = a start of this channel is under way, `cwd` = the folder of the channel's space ("" = unknown),
// `live` = the channel's po has a running mediator (a channel with a po and none running gets the button too).
function mediatorBlock({ ch, running = false, cwd = "", live = true } = {}) {
  if (!ch) return "채널을 고르세요.";
  if (ch.deleted) return "지운 채널입니다.";
  if (ch.archived) return "보관함에 있는 채널입니다. 꺼낸 뒤에 켜세요.";
  if (ch.po && live) return "이미 코디네이터가 연결돼 있습니다.";
  if (running) return "코디네이터를 켜는 중입니다.";
  if (!cwd) return "이 채널의 공간 폴더를 찾지 못했습니다. 채널을 공간에 연결한 뒤에 켜세요.";
  return "";
}
// #287: after /PO the new mediator's labels are watched for a while: the /PO skill may rename the terminal's po (e.g. to the folder name), which cuts it off from its
// channel (and can look like another channel's mediator). Each read puts the planned labels back at once; one plain line then tells the mediator its id.
const MED_WATCH_MS = 90000; // the longest watch after /PO
const MED_WATCH_MIN_MS = 15000; // the shortest one when Claude was not seen working (its status may lag)
const MED_WATCH_QUIET = 6; // reads in a row with the right labels and Claude idle that end the watch early
const MED_NOTE_TRIES = 3; // sends of the line that may fail before it is dropped
// The labels of an `hc get <t> --json` result ({code, stdout}), or null when unreadable.
function mediatorLabels(r) {
  if (!r || Number(r.code) !== 0) return null;
  let j = null;
  try { j = JSON.parse(String(r.stdout ?? "")); } catch { return null; }
  const l = j?.labels;
  return l && typeof l === "object" && !Array.isArray(l) ? l : null;
}
// The "key=value" labels to set again so the terminal is the mediator `id` of channel `channelId` (role, po, channel); [] when they are right or could not be read.
function mediatorLabelFix({ id, channelId, labels } = {}) {
  if (!labels || typeof labels !== "object" || !cleanPoId(id)) return [];
  const want = [[NAMES.labelRole, NAMES.hubRole], [NAMES.hubIdLabel, id], ["channel", String(channelId ?? "")]];
  return want.filter(([k, v]) => v && String(labels[k] ?? "").trim() !== v).map(([k, v]) => `${k}=${v}`);
}
// The `hc label` arguments that set them.
const mediatorLabelArgs = (address, set) => ["label", String(address ?? ""), ...(set ?? [])];
// The one line the mediator gets after its label was put back (plain text, no reply asked).
const mediatorKeepLine = ({ id, name }) => `Inbox note: your mediator id is po=${id} for the inbox channel "${String(name ?? "").replace(/\s+/g, " ").trim()}". `
  + `Your po label was changed and has been put back to po=${id}. Keep it and do not relabel this terminal. No reply needed.`;
// One read of the watch. `st` = the state so far (null at the start), `term` = restartClaudeTerm of the read (null = unreadable), `labels` = mediatorLabels of it.
// -> {st, fix (labels to set now), note (send the line now), done ("" | "time" | "gone" | "quiet")}. The line waits until the labels are right and Claude is idle.
function mediatorWatchStep(st, { term = null, labels = null, id, channelId, now = Date.now() } = {}) {
  const s = { t0: now, since: now, saw: false, quiet: 0, pending: false, sent: false, fixes: 0, noteFails: 0, ...(st ?? {}) };
  const out = (o) => ({ st: s, fix: [], note: false, done: "", ...o });
  if (now - s.t0 >= MED_WATCH_MS) return out({ done: "time" });
  if (term && !term.live) return out({ done: "gone" });
  if (term?.status === "working") s.saw = true;
  const fix = mediatorLabelFix({ id, channelId, labels });
  if (fix.length) { s.fixes++; s.quiet = 0; if (!s.sent) s.pending = true; return out({ fix }); }
  const busy = !term || !term.pid || term.status === "working" || term.status === "blocked";
  if (!labels || busy) { s.quiet = 0; return out({}); }
  if (s.pending) return out({ note: true });
  s.quiet++;
  if (s.quiet >= MED_WATCH_QUIET && (s.saw || now - s.since >= MED_WATCH_MIN_MS)) return out({ done: "quiet" });
  return out({});
}
// The state after a send of the line: sent -> the quiet count starts again (Claude answers it); failed -> tried again, dropped after MED_NOTE_TRIES.
function mediatorNoteAfter(st, ok, now = Date.now()) {
  const s = { ...(st ?? {}), quiet: 0 };
  if (ok) return { ...s, pending: false, sent: true, since: now, saw: false };
  const noteFails = (s.noteFails ?? 0) + 1;
  return { ...s, noteFails, pending: noteFails < MED_NOTE_TRIES };
}
// #219-nav:end
// The account grouping the desk drew (acctGroups), for the phone: {order: [label], by: {channel id: label}}. The desk writes it through `chan-accts`, the bridge reads it.
const CHAN_ACCT_FILE = "channel-accounts.json";
const ACCT_LABEL = (x) => typeof x === "string" && x.trim() && x.length <= 40 && !/[\u0000-\u001f]/.test(x);
function readChanAccts(dir = inboxDir(), raw = null) {
  let j = null;
  try { j = JSON.parse(raw ?? fs.readFileSync(path.join(dir, CHAN_ACCT_FILE), "utf8")); } catch { return { order: [], by: {} }; }
  const order = (Array.isArray(j?.order) ? j.order : []).filter(ACCT_LABEL).slice(0, 9);
  const by = {};
  for (const [k, v] of Object.entries(j?.by && typeof j.by === "object" ? j.by : {}).slice(0, 200)) if (/^[A-Za-z0-9._-]{1,64}$/.test(k) && ACCT_LABEL(v)) by[k] = v;
  return order.length >= 2 ? { order, by } : { order: [], by: {} };
}
function writeChanAccts(dir, data) {
  const clean = readChanAccts(dir, JSON.stringify(data ?? {}));
  const file = path.join(dir, CHAN_ACCT_FILE);
  if (!clean.order.length) { try { fs.rmSync(file, { force: true }); } catch {} return clean; }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(clean));
  fs.renameSync(`${file}.tmp`, file);
  return clean;
}

// #219: channels.json on disk (the file side of the block above; main.js writes it only through the `channels-*` subcommands below).
const CHANNELS_FILE = "channels.json";
const channelsFile = (dir = inboxDir()) => path.join(dir, CHANNELS_FILE);
// The file as it is: {channels, top, state}. state "ok" (parsed, right shape), "missing" (ENOENT only: no channels yet) or "bad" (unreadable, not JSON, or the wrong
// shape: `channels` stays [] so the screen works read only, but nothing may overwrite the file). `top` = the unknown top-level keys, kept when the file is rewritten.
function readChannelsState(dir = inboxDir()) {
  let text;
  try { text = fs.readFileSync(channelsFile(dir), "utf8"); } catch (e) { return { channels: [], top: {}, state: e?.code === "ENOENT" ? "missing" : "bad" }; }
  try {
    const raw = JSON.parse(text);
    if (Array.isArray(raw)) return { channels: cleanChannels(raw), top: {}, state: "ok" };
    if (raw && typeof raw === "object" && Array.isArray(raw.channels)) { const { v, channels, ...top } = raw; return { channels: cleanChannels(raw), top, state: "ok" }; }
  } catch {}
  return { channels: [], top: {}, state: "bad" };
}
// The channels in the file; a missing, unreadable or broken file is no channels (it is never thrown, never rewritten here).
function readChannels(dir = inboxDir()) { return readChannelsState(dir).channels; }
const CHANNELS_BAD = "채널 파일(channels.json)을 읽지 못해 쓰지 않았습니다. 파일을 확인하세요.";
// Writes {...unknown top keys, v:1, channels} atomically (0600, folder 0700). True when written, false when the folder cannot be written.
function writeChannels(dir, channels, top = {}) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = channelsFile(dir), tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ ...top, v: 1, channels: cleanChannels(channels) }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}
// A lock file next to channels.json (created with O_EXCL; one older than CHANNELS_LOCK_STALE_MS is a dead writer's and is taken over) around read-modify-write. Waits up to ~1 s.
// A stale lock is taken over by renaming it to a unique name: only the rename's winner removes it and retries, a loser just keeps waiting (two takers never delete a fresh lock).
// EEXIST (and EPERM / EBUSY, which Windows gives for a lock that is held) = busy, retry; any other open error (no permission, read-only disk, ...) = the file cannot be written.
// -> fn()'s result; null when the lock stayed taken for the wait (the caller says CHANNELS_BUSY); {lockError: CHANNELS_NOWRITE} at once when the file cannot be written.
const CHANNELS_LOCK_STALE_MS = 10000;
const CHANNELS_BUSY = "다른 곳에서 채널 파일을 쓰는 중입니다. 잠시 뒤 다시 해 주세요.";
const CHANNELS_NOWRITE = "채널 파일을 쓸 수 없습니다. 폴더 권한을 확인하세요.";
function withChannelsLock(dir, fn) {
  const lock = `${channelsFile(dir)}.lock`;
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch {}
  let fd = -1;
  for (let i = 0; i < 40 && fd < 0; i++) {
    try { fd = fs.openSync(lock, "wx", 0o600); } catch (e) {
      if (!["EEXIST", "EPERM", "EBUSY"].includes(e?.code)) return { lockError: CHANNELS_NOWRITE };
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > CHANNELS_LOCK_STALE_MS) {
          const gone = `${lock}.stale-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
          fs.renameSync(lock, gone); // atomic: one taker wins, the others get ENOENT
          try { fs.unlinkSync(gone); } catch {}
          continue;
        }
      } catch {}
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  if (fd < 0) return null;
  try { return fn(); } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}
// Read, add one channel per room that has none, write only when something was added. -> {channels, changed, ok, error?} (ok false: nothing was written)
function migrateChannelsFile(dir, rooms, now = Date.now()) {
  const r = withChannelsLock(dir, () => {
    const cur = readChannelsState(dir);
    if (cur.state === "bad") return { channels: cur.channels, changed: false, ok: false, error: CHANNELS_BAD };
    const next = migrateChannels(cur.channels, rooms, now);
    if (next === cur.channels) return { channels: cur.channels, changed: false, ok: true };
    return { channels: next, changed: true, ok: writeChannels(dir, next, cur.top) };
  });
  return r && !r.lockError ? r : { channels: readChannels(dir), changed: false, ok: false, error: r?.lockError ?? CHANNELS_BUSY };
}
// Read, edit one channel (updateChannel: rename, description, delete, archive), write. -> {channels, channel?, removed?, error?}
function updateChannelFile(dir, id, patch, seed = null, now = Date.now()) {
  const r = withChannelsLock(dir, () => {
    const cur = readChannelsState(dir);
    if (cur.state === "bad") return { channels: cur.channels, error: CHANNELS_BAD };
    const u = updateChannel(cur.channels, id, patch, seed, now);
    if (u.error) return { channels: cur.channels, error: u.error };
    return writeChannels(dir, u.channels, cur.top) ? { channels: u.channels, channel: u.channel, ...(u.removed ? { removed: true } : {}) } : { channels: cur.channels, error: "채널 파일을 쓰지 못했습니다." };
  });
  return r && !r.lockError ? r : { channels: readChannels(dir), error: r?.lockError ?? CHANNELS_BUSY };
}
// #362 스페이스 폴더 바꾸기: the channels of space `from` (deleted ones too, so a restored one follows) now name space `to`. -> {channels, moved: [ids]}. Pure.
function moveChannelSpace(channels, from, to) {
  const list = cleanChannels(channels), a = String(from ?? ""), b = String(to ?? "");
  if (!a || !b || a === b) return { channels: list, moved: [] };
  const moved = [];
  const next = list.map((c) => { if (c.space !== a) return c; moved.push(c.id); return { ...c, space: b }; });
  return { channels: moved.length ? next : list, moved };
}
// Read, move the channels of one space to another (moveChannelSpace), write. -> {channels, moved, error?}
function moveChannelSpaceFile(dir, from, to) {
  const r = withChannelsLock(dir, () => {
    const cur = readChannelsState(dir);
    if (cur.state === "bad") return { channels: cur.channels, moved: [], error: CHANNELS_BAD };
    const m = moveChannelSpace(cur.channels, from, to);
    if (!m.moved.length) return { channels: cur.channels, moved: [] };
    return writeChannels(dir, m.channels, cur.top) ? m : { channels: cur.channels, moved: [], error: "채널 파일을 쓰지 못했습니다." };
  });
  return r && !r.lockError ? r : { channels: readChannels(dir), moved: [], error: r?.lockError ?? CHANNELS_BUSY };
}
// Read, create one channel, write. -> {channels, channel?, error?}
function addChannelFile(dir, spec, now = Date.now()) {
  const r = withChannelsLock(dir, () => {
    const cur = readChannelsState(dir);
    if (cur.state === "bad") return { channels: cur.channels, error: CHANNELS_BAD };
    const c = createChannel(cur.channels, spec, now);
    if (c.error) return { channels: cur.channels, error: c.error };
    return writeChannels(dir, c.channels, cur.top) ? { channels: c.channels, channel: c.channel } : { channels: cur.channels, error: "채널 파일을 쓰지 못했습니다." };
  });
  return r && !r.lockError ? r : { channels: readChannels(dir), error: r?.lockError ?? CHANNELS_BUSY };
}
// #219-threads:begin
// A leader's thread inside a channel (= a room): its reports, the person's lines to it and the PO's lines about it (leaderEntries), oldest first.
// `chatLines` = desk chat records (the CHAT_KEY shape) that may not be in `entries` yet: one that names the leader and has no entry of its id is added as the
// person's line. `seen` = {<leader>: ms the thread was last read}. -> [{lead, items, head, reports, replies, last, unread, waiting, open}], newest activity first:
// `head` = the leader's newest report entry (null: none), `replies` = items after the first one, `last` = the newest real item (the made-up waiting entry is
// no activity), `unread` = the leader's own reports newer than `seen` (the person's lines, the PO's lines about it and the made-up waiting entry never count),
// `open` = the reports a leader still waits on (cards: they stay answerable in the channel).
function threadsOf(entries, chatLines = [], seen = {}) {
  const list = [...(entries ?? [])];
  const ids = new Set(list.filter((e) => e?.who === "me" && e.id).map((e) => e.id));
  for (const x of chatLines ?? []) {
    if (!x || (x.id && ids.has(x.id)) || !(x.to || (x.tos ?? []).length)) continue;
    list.push({ key: `me|${x.ms}|${x.text}`, who: "me", id: x.id || "", at: Number(x.at ?? x.ms) || 0, ms: Number(x.ms) || 0, ts: x.ts, text: x.text, to: x.to || "", ...(x.tos?.length ? { tos: x.tos } : {}), kind: x.kind || "chat", status: x.status || "sent" });
  }
  list.sort((a, b) => (Number(a.ms) || 0) - (Number(b.ms) || 0));
  // One pass puts each entry into the thread of every leader it belongs to (the same test as leaderEntries(list, lead), entries kept in order), instead of a
  // scan of the whole list per leader: a channel with hundreds of reports and leaders made that quadratic.
  const leads = roomLeaders(list).map((x) => x.id);
  const bucket = new Map(leads.map((l) => [l, []]));
  for (const e of list) {
    const to = new Set();
    const own = entryLeader(e);
    if (own) to.add(own);
    if (e?.who === "me") {
      if (bucket.has(e.to)) to.add(e.to);
      const tos = e.tos ?? [], fwd = e.fwd ?? [];
      if (Array.isArray(tos) && Array.isArray(fwd)) {
        for (const x of tos) if (bucket.has(x)) to.add(x);
        for (const x of fwd) if (bucket.has(x?.to)) to.add(x.to);
      } else for (const l of leads) if (tos.includes(l) || fwd.some((x) => x.to === l)) to.add(l); // not lists (old or hand-made records): the test exactly as leaderEntries makes it
    } else if (e?.who === "po") {
      if (bucket.has(e.to)) to.add(e.to);
      if (bucket.has(e.about)) to.add(e.about);
    }
    for (const l of to) bucket.get(l)?.push(e);
  }
  const out = [];
  for (const lead of leads) {
    const items = bucket.get(lead);
    const reports = items.filter((e) => entryLeader(e) === lead);
    const since = Number(seen?.[lead]) || 0;
    let last = 0;
    for (const e of items) if (!e.wait) last = Math.max(last, Number(e.ms) || 0);
    out.push({
      lead, items, reports: reports.length, replies: Math.max(0, items.length - 1), last,
      head: [...reports].reverse().find((e) => e.it && e.it.kind !== "say") ?? null, // #226: a leader's chat line is no report head
      since, // #324: the read mark the unread count is from (the thread's "새 메시지" line)
      unread: reports.filter((e) => !e.wait && (Number(e.ms) || 0) > since).length,
      open: reports.filter((e) => e.waiting),
      waiting: reports.find((e) => e.waiting)?.waiting ?? "",
    });
  }
  return out.sort((a, b) => b.last - a.last || (a.lead < b.lead ? -1 : a.lead > b.lead ? 1 : 0));
}
// The channel timeline with each leader's reports collapsed into ONE summary row ({who: "thread", lead, thread, key, ms}) placed after the leader's newest
// report; a report the leader still waits on stays as its own entry (the card keeps its answer buttons) and the summary row sits right under it.
function threadRows(entries, threads) {
  const by = new Map((threads ?? []).map((t) => [t.lead, t]));
  const list = entries ?? [];
  const lastAt = new Map();
  list.forEach((e, i) => { const l = entryLeader(e); if (l && by.has(l)) lastAt.set(l, i); });
  const out = [];
  list.forEach((e, i) => {
    const l = entryLeader(e);
    if (!l || !by.has(l)) { out.push(e); return; }
    if (e.waiting) out.push(e);
    if (lastAt.get(l) === i) out.push({ key: `th|${l}`, who: "thread", lead: l, thread: by.get(l), ms: Number(e.ms) || 0 });
  });
  return out;
}
// A memoized threadsOf() result drawn at another `now`: the made-up waiting entries (tlRetime) move to the new time and to the end of their thread.
function threadsRetime(threads, now) {
  const t = Number(now) || 0;
  const made = (e) => e.wait && String(e.key).startsWith("w|");
  return (threads ?? []).map((th) => (th.items.some((e) => made(e) && e.ms !== t)
    ? { ...th, items: th.items.filter((e) => !made(e)).concat(th.items.filter(made).map((e) => ({ ...e, ms: t }))) } : th));
}
// #226 (the thread model): the channel shows only the person's own messages; what the agents do about one attaches to it as flat replies (its thread).
// A message's thread key: its desk record id, else a short hash of its timeline key (a line typed into the hub terminal has no id).
function rootKeyOf(e) {
  if (e?.id) return String(e.id);
  const k = String(e?.key ?? "");
  let h = 5381;
  for (let i = 0; i < k.length; i++) h = ((h << 5) + h + k.charCodeAt(i)) | 0;
  return `k${(h >>> 0).toString(36)}`;
}
// An auto-forward (자동 전달): the hub's note that a leader stopped without a report. A status of the thread, never a message of its own.
const isAuto = (e) => e?.it?.kind === "auto";
// #226 (F): raw AI-to-AI traffic: a leader's line the hub received as <hc from=...> (its plain words, kind say) or an auto-forward (자동 전달). It is no
// formal report (herdr-team.sh report: start / decision / verify / done / stop / resume / other): hidden in the channel and the thread, folded into one
// muted "에이전트 간 메시지 N개" line (rawFold); never unread; it still drives the status chips (msgStatus: answered, th.auto, the working line).
const isRaw = (e) => isAuto(e) || (Boolean(e?.hc) && String(e?.who ?? "").startsWith("l:") && !hcReport(e)); // #226: a 시작 / 재개 / 멈춤 report that came only as <hc> is no raw line
// A thread's items with the raw lines folded: they leave the list and one {who: "fold", raw: true, n} entry takes the first one's place; `open` keeps
// them (in place, after that line, which then folds them again). Nothing changes when there is none.
function rawFold(items, key, open) {
  const list = items ?? [];
  const n = list.filter(isRaw).length;
  if (!n) return list;
  const out = [];
  let put = false;
  for (const e of list) {
    if (!isRaw(e)) { out.push(e); continue; }
    if (!put) { out.push({ who: "fold", raw: true, key: `raw|${key}`, n, open: Boolean(open), ms: Number(e.ms) || 0 }); put = true; }
    if (open) out.push(e);
  }
  return out;
}
// #226: the short line of a Claude Code error in an agent's last words (an auto-forward's "핵심" line, a terminal's step line), "" when none. Only the
// phrases Claude Code itself prints; a bare word "error" is not one (a leader may well write about errors).
const AGENT_ERR_RE = /(API Error\b[^\n]*|^\s*Error:[^\n]*|\brate[ _-]?limit(?:ed| reached| exceeded)?\b[^\n]*|\busage limit\b[^\n]*|\blimit reached\b[^\n]*|\boverloaded(?:_error)?\b[^\n]*|authentication_error[^\n]*|Authentication required[^\n]*|Invalid API key[^\n]*|OAuth token (?:has expired|expired|revoked)[^\n]*|Please run \/login[^\n]*|Credit balance is too low[^\n]*|Request timed out[^\n]*|Retrying in \d+[^\n]*|\bECONNRESET\b[^\n]*|\bconnection error\b[^\n]*)/im;
function agentError(text) {
  const m = AGENT_ERR_RE.exec(String(text ?? ""));
  return m ? cutHead(m[0].replace(/^[\s\-*•>]+/, "").trim(), 160) : "";
}
// #226: the room's threads by message. `entries` = the room timeline (timeline()), `chatLines` = the room's desk records (may not be in `entries` yet),
// `seen` = {<thread key>: ms read}. Each of the person's messages is a root ("m"); the agents' lines attach to the message they answer:
// - a line sent from inside a thread (`re` = the thread key) is a reply in that thread, and the agents it names answer there from now on;
// - an answer / verify / choice to a leader goes to the thread that leader last spoke in;
// - a leader's report goes to the newest message addressed to it (to, tos, the hub's forwards) before the report; a leader no message named yet that first
//   speaks after the newest @-less message (one for the 코디네이터) was routed there by the 코디네이터, so it goes to that message too, and stays there;
// - a 코디네이터 line goes to the message it answers (`ans`, #259: the person's entry the hook's reply was paired with, see timeline()), else the message it is about
//   (`about`), else the newest @-less message; the leaders it names or addresses answer there from now on;
// - a leader line with no message before it goes to a thread of its own ("lead:<name>", kind "lead"); a 코디네이터 line with none (#322: it speaks first, or
//   answers another room's 코디네이터) starts a thread of its own (kind "m", the 코디네이터 line as its root), so the person can answer it in a thread.
// Known limit: two messages to one leader before it answers: the answer goes to the second one.
// -> [{key, kind: "m" | "lead", root (the person's entry, #322: or the 코디네이터 line that started it; null for "lead"), lead, items (the root first), replies, repliers, last, unread, open, waiting,
//      head, reports, auto ({it, ms, ask, err} of an auto-forward after the last reply), err (that error line), targets, holds (agents, "po" too, answering here now)}],
// in the order of their roots. Items are the entries themselves (the same objects).
const HUB_ROUTE_MS = 30 * 60 * 1000; // #226 (F): how long after an @-less message a leader's first line still counts as routed there by the 코디네이터
// #382: a worker thread's title, the task name: its newest start line's title (the session label) unless that is the default "[name] 시작", else the start's first body line.
function workerTask(items) {
  const it = [...(items ?? [])].reverse().find((e) => e?.it?.kind === "start")?.it;
  const line = (s) => String(s ?? "").split("\n").map((l) => l.replace(/^\s*(?:[-*•>]|#{1,6})\s*/, "").replace(/\*\*/g, "").trim()).find(Boolean) ?? "";
  const title = String(it?.title ?? "").trim();
  return (title && !/^\[[^\]]*\]\s*시작$/.test(title) ? title : line(it?.body)) || "";
}
function msgThreads(entries, chatLines = [], seen = {}) {
  const list = [...(entries ?? [])];
  const ids = new Set(list.filter((e) => e?.who === "me" && e.id).map((e) => e.id));
  for (const x of chatLines ?? []) {
    if (!x || (x.id && ids.has(x.id))) continue;
    list.push({ key: `me|${x.ms}|${x.text}`, who: "me", id: x.id || "", at: Number(x.at ?? x.ms) || 0, ms: Number(x.ms) || 0, ts: x.ts, text: x.text, to: x.to || "", ...(x.tos?.length ? { tos: x.tos } : {}), kind: x.kind || "chat", ...(x.re ? { re: x.re } : {}), ...(x.rq ? { rq: String(x.rq) } : {}), status: x.status || "sent" });
  }
  const sorted = list.map((e, i) => ({ e, i })).sort((a, b) => (Number(a.e.ms) || 0) - (Number(b.e.ms) || 0) || a.i - b.i).map((x) => x.e);
  const leads = new Set(roomLeaders(sorted).map((x) => x.id));
  const byKey = new Map(), order = [];
  const openBy = new Map(); // agent ("po" = the 코디네이터) -> the thread it answers in now
  const lastRoot = new Map(); // leader -> the thread it last spoke in
  const homeOf = new Map(); // #259: entry key of the person's line -> the thread it was placed in (a 코디네이터 reply with `ans` follows it)
  const poAt = []; // #324: [{e, th}] each 코디네이터 line so far and the thread it went to (a phone reply quoting one goes there)
  const spoke = new Map(); // leader -> ms of its newest line
  const hubTaken = new Map(); // #382: 코디네이터 model: message key -> who took it (workers routed from it, "po" when the 코디네이터 answered it itself)
  const take = (key, who) => { const w = hubTaken.get(key); if (w) w.add(who); else hubTaken.set(key, new Set([who])); };
  const make = (key, kind, root, lead, ms) => { const th = { key, kind, root, lead, ms: Number(ms) || 0, items: [], targets: [] }; byKey.set(key, th); order.push(th); return th; };
  // #270: the thread a leader was handed on purpose (a fwd, an @leader, a reply in its thread) -> a 코디네이터 line that only names the leader elsewhere
  // ("`lead-x`는 작업 중입니다") does not move it; a line that moves it another way (openBy no longer that thread) ends the hold.
  const firm = new Map();
  const bind = (who, key) => { openBy.set(who, key); firm.set(who, key); };
  const point = (who, th) => { if (firm.has(who) && firm.get(who) === openBy.get(who)) return; const cur = byKey.get(openBy.get(who)); if (!cur || cur.ms <= th.ms) openBy.set(who, th.key); };
  const targetsOf = (e) => [...new Set([e.to, ...(Array.isArray(e.tos) ? e.tos : []), ...(Array.isArray(e.fwd) ? e.fwd.map((x) => x?.to) : [])].filter(Boolean).map(String))];
  const toHub = (e) => !e.to && !(Array.isArray(e.tos) && e.tos.length); // no @leader typed: the 코디네이터 took it (its forwards, fwd, are its own routing)
  // #250: the issue / PR numbers a line names (#N, .../issues/N, .../pull/N).
  const refsIn = (s) => [...String(s ?? "").matchAll(/(?:#|\/(?:issues|pull)\/)(\d{1,6})(?!\d)/g)].map((m) => m[1]);
  const textOf = (e) => (e.it ? `${e.it.title ?? ""}\n${e.it.body ?? ""}\n${e.it.link ?? ""}` : String(e.text ?? ""));
  const refsCache = new Map(); // thread key -> [items counted, Set of refs]
  const threadRefs = (th) => {
    let c = refsCache.get(th.key);
    if (!c) { c = [0, new Set()]; refsCache.set(th.key, c); }
    for (; c[0] < th.items.length; c[0]++) for (const r of refsIn(textOf(th.items[c[0]]))) c[1].add(r);
    return c[1];
  };
  // #250: a leader's formal report (not a say, an auto-forward or a raw <hc> line) whose link is an issue / PR that the thread it answers in now never
  // named, while an older thread of this leader (it spoke there, or the message was handed to it) did: the report belongs to that older thread (the
  // person asked about the next task in a new message, and the report on the previous one is no answer to it). Only the link counts: a body often names
  // the previous number too ("#250과 따로 #251"). `th` keeps answering the new message (openBy is not moved).
  const reportHome = (e, lead, th) => {
    if (!th || !e.it || e.hc || isAuto(e) || e.sub || e.it.kind === "say") return null;
    const want = refsIn(e.it.link);
    if (!want.length) return null;
    const here = threadRefs(th);
    if (want.some((r) => here.has(r))) return null;
    for (let i = order.length - 1; i >= 0; i--) {
      const o = order[i];
      if (o === th || !(o.targets.includes(lead) || o.items.some((x) => entryLeader(x) === lead))) continue;
      const refs = threadRefs(o);
      if (want.some((r) => refs.has(r))) return o;
    }
    return null;
  };
  for (const e of sorted) {
    const who = e?.who;
    if (!e || who === "sep" || who === "more" || who === "fold") continue;
    if (who === "me") {
      const tg = targetsOf(e);
      const re = e.re ? byKey.get(String(e.re)) : null;
      if (re) {
        re.items.push(e);
        homeOf.set(e.key, re.key);
        for (const x of tg) bind(x, re.key);
        if (re.kind === "lead") bind(re.lead, re.key);
        else if (toHub(e)) openBy.set("po", re.key);
        continue;
      }
      // #324: a reply typed in a 코디네이터 bubble's thread on the phone has no thread key, only its context line's quote (rq): it goes to the thread of the
      // newest 코디네이터 line at or before it that the quote stands for (its own thread, or the message thread an answer is in), like a desk reply with `re`.
      let qp = null;
      if (e.rq) for (let i = poAt.length - 1; i >= 0 && !qp; i--) if ((Number(poAt[i].e.ms) || 0) <= (Number(e.ms) || 0) && poQuoteFits(e.rq, poAt[i].e.text)) qp = poAt[i];
      if (qp) {
        qp.th.items.push(e);
        homeOf.set(e.key, qp.th.key);
        for (const x of tg) bind(x, qp.th.key);
        if (toHub(e)) openBy.set("po", qp.th.key);
        continue;
      }
      if (["answer", "verify", "choice"].includes(e.kind) && e.to && byKey.get(lastRoot.get(e.to))) { byKey.get(lastRoot.get(e.to)).items.push(e); homeOf.set(e.key, lastRoot.get(e.to)); continue; }
      // #289: a line the person sent from the phone's leader screen (phone, to) names no thread (the phone has no thread keys): it is a reply in the thread
      // that leader answers in now, else the one it last spoke in; only a leader with no thread yet makes it a new message.
      if (e.phone && e.to) { const h = byKey.get(openBy.get(e.to)) ?? byKey.get(lastRoot.get(e.to)); if (h) { h.items.push(e); homeOf.set(e.key, h.key); bind(e.to, h.key); continue; } }
      const th = make(rootKeyOf(e), "m", e, "", e.ms);
      th.items.push(e);
      homeOf.set(e.key, th.key);
      th.targets = tg;
      for (const x of tg) bind(x, th.key);
      if (toHub(e) && e.kind !== "shell") openBy.set("po", th.key);
      continue;
    }
    if (who === "po") {
      // #250: a 코디네이터 line about a leader whose newest report went elsewhere (reportHome) follows that report, not the leader's open thread.
      // #259: the reply the hook paired with a line of the person (ans) goes to the thread that line is in, whatever line came after it (openBy "po" stays where it is).
      // #264: a reply to another agent's <hc> (hcFrom) answers no line of the person: a leader of this room -> the thread that leader answers in, an
      // unnamed sender (hcAnon: another room's 코디네이터) -> a thread of its own (#322: a channel line, but the person can answer it in its thread).
      // #322: a 코디네이터 line with no home starts its own thread; openBy "po" is not moved there (a later line of the 코디네이터 with no home starts its own too).
      const own0 = (x) => { const r = make(rootKeyOf(x), "m", x, "", x.ms); r.items.push(x); homeOf.set(x.key, r.key); poAt.push({ e: x, th: r }); };
      // The coordinator model: the coordinator answers in the channel only (each reply is a channel message); a thread is for the worker that owns it.
      if (NAMES.preset === "coordinator" && e.hcFrom && !e.ans && !e.hcAnon && leads.has(e.hcFrom) && decisionOptions(e.text).options.length < 2) { const h = byKey.get(openBy.get(e.hcFrom)) ?? byKey.get(lastRoot.get(e.hcFrom)); if (h) { h.items.push(e); poAt.push({ e, th: h }); continue; } } // the answer to a worker's report stays in that worker's thread unless it asks the person to choose
      if (NAMES.preset === "coordinator") { const h = e.ans ? byKey.get(homeOf.get(String(e.ans))) : null; if (h) take(h.key, "po"); if (h && h.root?.key !== String(e.ans)) { h.items.push(e); poAt.push({ e, th: h }); } else own0(e); continue; } // #404: the answer to a line typed inside a thread stays in that thread
      if (e.hcFrom && !e.ans) { const h = !e.hcAnon && leads.has(e.hcFrom) ? byKey.get(openBy.get(e.hcFrom)) ?? byKey.get(lastRoot.get(e.hcFrom)) : null; if (h) { h.items.push(e); poAt.push({ e, th: h }); } else own0(e); continue; }
      const own = e.ans ? byKey.get(homeOf.get(String(e.ans))) : null;
      const ob = e.about ? byKey.get(openBy.get(e.about)) : null, lr = e.about ? byKey.get(lastRoot.get(e.about)) : null;
      const th = own ?? (lr && ob && lr !== ob && (spoke.get(e.about) ?? -1) >= ob.ms ? lr : ob) ?? byKey.get(openBy.get("po"));
      if (!th) { own0(e); continue; }
      th.items.push(e);
      poAt.push({ e, th });
      if (e.to && leads.has(e.to)) openBy.set(e.to, th.key);
      const text = String(e.text ?? "");
      for (const l of leads) if (l !== e.to && text.includes(l)) point(l, th);
      continue;
    }
    const lead = entryLeader(e);
    if (!lead) continue;
    if (e.sub) { const h = byKey.get(openBy.get(lead)) ?? byKey.get(lastRoot.get(lead)) ?? byKey.get(`lead:${lead}`) ?? make(`lead:${lead}`, "lead", null, lead, e.ms); h.items.push(e); continue; } // a subagent bubble follows the worker's thread and moves nothing
    let th = byKey.get(openBy.get(lead));
    const hub = byKey.get(openBy.get("po"));
    // #226 (F): a leader's line goes to (1) the thread it answers in now (openBy: a reply there, or the 코디네이터 handing it on), else (2) my newest message
    // to it (a message to a leader always points openBy there, so (1) covers it), else (3) the thread of my newest @-less message (to the 코디네이터) when
    // this is the leader's first line since that message and it came within HUB_ROUTE_MS of it: the thread is bound to the leader so its later
    // reports follow, else (4) its own "lead:<name>" thread.
    if (!th && /-r\d+$/.test(lead)) { const b = lead.replace(/-r\d+$/, ""), h = byKey.get(openBy.get(b)) ?? byKey.get(lastRoot.get(b)); if (h) { th = h; openBy.set(lead, h.key); } } // a replacement worker carries on in its predecessor's thread
    if (!th && hub && !e.anon && hub.ms <= (Number(e.ms) || 0) && ((Number(e.ms) || 0) - hub.ms <= HUB_ROUTE_MS || (NAMES.preset === "coordinator" && e.it?.kind === "start")) && !((spoke.get(lead) ?? -1) >= hub.ms)) { // routed by the 코디네이터
      // #382: the coordinator model gives each worker its own thread; the message it was routed from stays as that thread's start (origin).
      if (NAMES.preset === "coordinator") { th = byKey.get(`lead:${lead}`) ?? make(`lead:${lead}`, "lead", null, lead, e.ms); if (hub.root?.who === "me") th.origin = hub.root; take(hub.key, lead); openBy.set(lead, th.key); }
      else { th = hub; openBy.set(lead, hub.key); }
    }
    if (!th) th = byKey.get(`lead:${lead}`) ?? make(`lead:${lead}`, "lead", null, lead, e.ms);
    th = reportHome(e, lead, th) ?? th;
    // #382: a restart (a start line in a worker thread) moves its origin to the newest message only when that message was not taken by another worker or answered by the 코디네이터, and the worker had not spoken since it
    if (NAMES.preset === "coordinator" && th.kind === "lead" && e.it?.kind === "start" && hub?.root?.who === "me" && !e.anon && hub.ms <= (Number(e.ms) || 0) && hub.ms > (th.origin?.ms ?? -1) && !((spoke.get(lead) ?? -1) >= hub.ms) && [...(hubTaken.get(hub.key) ?? [])].every((w) => w === lead)) { th.origin = hub.root; take(hub.key, lead); }
    th.items.push(e);
    if (!e.wait) spoke.set(lead, Number(e.ms) || 0);
    lastRoot.set(lead, th.key);
  }
  const holds = new Map();
  for (const [who, k] of openBy) { const a = holds.get(k); if (a) a.push(who); else holds.set(k, [who]); }
  const made = (e) => e.wait && String(e.key).startsWith("w|");
  return order.map((th) => {
    const since = Number(seen?.[th.key] ?? seen?.["*"]) || 0;
    const rest = th.items.filter((e) => e !== th.root);
    const real = rest.filter((e) => !made(e) && !isAuto(e) && !e.sub); // a subagent bubble is the worker's own work, not an answer to the person
    const shown = real.filter((e) => !isRaw(e)); // #226 (F): what the thread shows ("답 N개"); a raw AI-to-AI line still answers (status), see rawFold
    const agent = real.filter((e) => e.who !== "me");
    const lastReply = agent.length ? Math.max(...agent.map((e) => Number(e.ms) || 0)) : -1;
    // #226 (E): the person's newest message in the thread (the root or a reply typed there) carries the thread's status: an agent line after it answers it.
    let mi = -1;
    th.items.forEach((e, i) => { if (e.who === "me") mi = i; });
    const mine = mi >= 0 ? th.items[mi] : null;
    const answered = !mine || th.items.slice(mi + 1).some((e) => e.who !== "me" && !made(e) && !isAuto(e) && !e.sub);
    const autos = rest.filter((e) => isAuto(e) && (Number(e.ms) || 0) >= lastReply && th.items.indexOf(e) > mi);
    const au = autos[autos.length - 1];
    const err = autos.map((e) => agentError(`${e.it.title}\n${e.it.body}`)).filter(Boolean).pop() ?? "";
    const repliers = [];
    for (const e of [...agent].reverse()) { const w = e.who === "po" ? "po" : entryLeader(e); if (w && !repliers.includes(w)) repliers.push(w); }
    const reports = th.items.filter((e) => entryLeader(e) && !e.sub);
    let last = 0;
    for (const e of th.items) if (!made(e) && !isRaw(e)) last = Math.max(last, Number(e.ms) || 0);
    return {
      ...th, ...(th.kind === "lead" ? { task: workerTask(th.items) || subtOf(th)?.title || "" } : {}), replies: th.kind === "lead" ? Math.max(0, shown.length - 1) : shown.length, agentReplies: agent.length, repliers, last, mine, answered,
      unread: agent.filter((e) => !e.hc && (Number(e.ms) || 0) > since).length, since, // #324
      open: th.items.filter((e) => e.waiting), waiting: th.items.find((e) => e.waiting)?.waiting ?? "",
      head: [...reports].reverse().find((e) => e.it && e.it.kind !== "say" && e.it.kind !== "auto") ?? null, reports: reports.length,
      auto: au ? { it: au.it, ms: Number(au.ms) || 0, err } : null, err,
      holds: holds.get(th.key) ?? [],
    };
  });
}
// #226: a message's status chip: "err" (⚠️ an agent answering it hit an error: the thread's auto-forward said so, or `live.err` has a line for an agent
// answering here), "ask" (❓ a card waits on the person, or the auto-forward says the leader waits), "work" (⚙️ an auto-forward came, or an agent whose
// open message this is works now: `live.working`, also after it replied), "" (answered: an agent line came after the person's newest message in the
// thread, `th.mine`: the root or a reply typed there), "eyes" (👀 that newest message was delivered, nothing yet), else "". The status belongs to
// `th.mine`: a reply typed in the thread brings the chips back until its answer lands. live = {working: Set, err: Map name -> line}.
// #226 (D): an open card names what it waits on: "decision" (❓ 결정 필요) wins over "verify" (✅ 확인 필요).
// #226 (F): an auto-forward (자동 전달) is raw traffic: it only sets ⚙️ / ⚠️, never ❓ / ✅, even when it guesses "(추정: 최종 확인 요청)". Only a formal report waits.
// #492 a coordinator's own subagent thread (subchat.cjs threadOf): its state, else null. Its name is "sub-<agent id>".
const SUBT_NAME = /^sub-[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;
const isSubThreadName = (n) => SUBT_NAME.test(String(n ?? ""));
const subtOf = (th) => (th?.kind === "lead" && isSubThreadName(th.lead) ? th.items.find((e) => e?.s?.subt)?.s.subt ?? null : null);
function msgStatus(th, live = {}) {
  if (!th) return "";
  const st = subtOf(th); // running -> in progress, done -> 완료, a lost stop -> nothing (resolved)
  if (st) return st.state === "running" ? "work" : st.state === "done" ? "done" : "";
  const holds = th.holds ?? [];
  if (th.err || holds.some((n) => live?.err?.get?.(n))) return "err";
  if (th.open?.length) return th.open.some((e) => e.waiting === "decision") ? "decision" : th.open.some((e) => e.waiting === "verify") ? "verify" : "ask";
  if (th.auto) return "work";
  if (holds.some((n) => live?.working?.has?.(n))) return "work";
  const mine = th.mine === undefined ? (th.kind === "m" ? th.root : null) : th.mine;
  // a worker's 완료 report after the person's newest message, with nobody still on it
  if (th.head?.it?.kind === "done" && (!mine || (Number(th.head.ms) || 0) >= (Number(mine.ms) || 0))) return "done";
  if (th.kind === "lead" && live?.working?.has?.(th.lead)) return "work"; // #475 a worker's own thread is in progress while it works, from its start
  if (th.answered ?? th.agentReplies > 0) return "";
  return mine?.status === "sent" ? "eyes" : "";
}
// The chip of a status: [emoji, label, colour key]; null for none.
// The playbook's status emoji (👀 확인 중, 🔄 진행 중, ✅ 완료, ⚠️ 문제, 🙋 사용자 확인 필요).
const MSG_CHIP = { err: ["⚠️", "오류", "blocked"], decision: ["🙋", "결정 필요", "blocked"], verify: ["🙋", "확인 필요", "blocked"], ask: ["🙋", "답 기다림", "blocked"], work: ["🔄", "진행 중", "working"], done: ["✅", "완료", "dim"], eyes: ["👀", "전달됨", "dim"] };
// What a thread's error line tells the person to do.
const MSG_ERR_HINT = "다시 보내기 또는 터미널 확인";
// The error line of a thread to show (its own, else the live one of an agent answering there), "" for none.
const msgErr = (th, live = {}) => th?.err || (th?.holds ?? []).map((n) => live?.err?.get?.(n)).find(Boolean) || "";
// #226: the channel's rows in the thread model: each of the person's messages, then a "root-meta" row under it (the reply count, the repliers, the status);
// a "lead" thread's lines collapse into one thread row (threadRows' shape) after its newest line; anything in no thread is drawn as before.
// #226 (D): a card that waits on the person (결정 필요 / 최종 확인 요청) is no channel row: it lives in its thread (the root's chip says so and opens its thread); a card in no thread (none can be: every leader line has one) would still be drawn here. `threads` = msgThreads().
function rootRows(entries, threads) {
  const at = new Map();
  for (const th of threads ?? []) for (const e of th.items) at.set(e.key, th);
  const list = entries ?? [];
  const lastAt = new Map();
  list.forEach((e, i) => { const th = at.get(e?.key); if (th?.kind === "lead" && !isRaw(e)) lastAt.set(th.key, i); }); // #226 (F): raw lines make no row
  const out = [];
  list.forEach((e, i) => {
    const th = at.get(e?.key);
    if (!th) { out.push(e); return; }
    if (th.kind === "m") {
      if (th.root && e.key === th.root.key) { out.push(e); out.push({ key: `rm|${th.key}`, who: "root-meta", thread: th, ms: Number(e.ms) || 0 }); }
      return;
    }
    if (lastAt.get(th.key) === i && !subtOf(th)) out.push({ key: `th|${th.lead}`, who: "thread", lead: th.lead, thread: th, ms: Number(e.ms) || 0 }); // #492 a subagent's thread is in the thread list only
  });
  return out;
}
// #226: the agent a reply typed in a message's thread goes to: the newest replier ("" when that is the 코디네이터); with no reply yet, the leader the message
// named (a "lead" thread: its leader), else "" (the 코디네이터).
// A worker in the thread wins over the 코디네이터: the newest worker that replied, then the thread's own worker or the one addressed; "" (the 코디네이터) when
// none. `live` (a Set of open worker names), when given, skips a worker whose terminal is gone, so the reply then goes to the 코디네이터.
function msgReplyTo(th, live = null) {
  const ok = (n) => Boolean(n) && n !== "po" && (!live || live.has(n));
  const pick = (n) => (ok(n) ? n : n && n !== "po" ? successorOf(n, live) : "");
  for (const n of th?.repliers ?? []) { const w = pick(n); if (w) return w; }
  return pick(th?.kind === "lead" ? th.lead : (th?.targets ?? [])[0] ?? "");
}
// The channel's thread list (the side panel, like Claude's 스레드 list): the threads a worker works in (a "lead" thread, or a message thread a worker
// holds or answered), newest activity first, split into open ones and resolved ones (no status left, or ✅ 완료). `q` filters on the title, the summary and
// the message. -> {open: [row], idle: [row], done: [row]}, row = {key, kind, lead, workers, status, title, summary, ms, unread, by (the worker whose ✅ 완료 it is, else "")}.
// #401: a thread no worker works on (all rest) for THREAD_REST_GRACE_MS, or quiet for THREAD_IDLE_MS (when `now` is given), is idle, unless it waits on the person or hit an error.
// #478: a ✅ 완료 thread whose reporting worker (`by`, else its lead) is still alive (`live.alive`) is idle too: a finished worker kept for more work; done once it is gone.
const THREAD_IDLE_MS = 30 * 60 * 1000;
const THREAD_REST_GRACE_MS = 2 * 60 * 1000;
const threadGroup = (row, live = {}, now = 0, idleMs = THREAD_IDLE_MS) => {
  if (row.sub) return row.status === "work" ? "open" : "done"; // #492 no terminal and no idle: running or resolved
  if (row.status === "done") return live?.alive?.has?.(row.by || row.lead) ? "idle" : "done";
  if (!row.status) return "done";
  if (row.status === "err" || row.status === "decision" || row.status === "verify" || row.status === "ask") return "open";
  if (row.workers.some((n) => live?.working?.has?.(n))) return "open";
  const quiet = now > 0 ? now - row.ms : 0;
  return quiet >= idleMs || (row.status === "work" && live?.working instanceof Set && quiet >= THREAD_REST_GRACE_MS) ? "idle" : "open";
};
function threadList(threads, live = {}, q = "", now = 0) {
  const firstLine = (s) => String(s ?? "").replace(/\r/g, "").split("\n").map((l) => l.replace(/^\s*(?:[-*•>]|#{1,6})\s*/, "").replace(/\*\*/g, "").trim()).find(Boolean) ?? "";
  const lineOf = (e) => (e.it ? firstLine(e.it.body) || firstLine(String(e.it.title ?? "").replace(/^\s*\[[^\]]*\]\s*/, "")) : firstLine(e.text));
  const want = String(q ?? "").trim().toLowerCase();
  const groups = { open: [], idle: [], done: [] };
  const own = new Set(), hcOnly = new Set();
  for (const th of threads ?? []) for (const e of th.items) { const n = entryLeader(e); if (n) (e.hc ? hcOnly : own).add(n); }
  const notWorker = (n) => hcOnly.has(n) && !own.has(n) && isHubName(n); // #475 another channel's coordinator (its <hc> lines)
  for (const th of threads ?? []) {
    const workers = [...new Set([th.kind === "lead" ? th.lead : "", ...(th.holds ?? []), ...(th.repliers ?? []), ...th.items.map(entryLeader)].filter((n) => n && n !== "po" && !notWorker(n)))];
    if (!workers.length) continue;
    const shown = th.items.filter((e) => !isAuto(e) && !(e.wait && String(e.key).startsWith("w|")));
    const last = [...shown].reverse().find((e) => entryLeader(e)) ?? shown[shown.length - 1]; // the worker's newest line says what it does
    const by = th.head?.it?.kind === "done" ? entryLeader(th.head) : "";
    // #478: a reused worker sends no new start report, so working past the grace after its 완료 is new work
    const st = msgStatus(th, live), status = st === "done" && now > 0 && live?.working?.has?.(by) && now - (Number(th.head.ms) || 0) >= THREAD_REST_GRACE_MS ? "work" : st;
    const row = { key: th.key, kind: th.kind, lead: th.kind === "lead" ? th.lead : workers[0], workers, status, title: th.root ? firstLine(th.root.text) : th.origin ? firstLine(th.origin.text) : "", task: th.task ?? "", summary: last && last !== th.root ? lineOf(last) : "", ms: Number(th.last) || Number(th.ms) || 0, unread: Number(th.unread) || 0, by: status === "done" ? by : "" };
    const sbt = subtOf(th);
    if (sbt) { // #492 titled by its task, summed up by its answer (its ask is the coordinator's English prompt)
      const ans = [...shown].reverse().find((e) => e.sub && !e.it?.ask && e.it?.from !== "코디네이터");
      Object.assign(row, { sub: { role: sbt.role, state: sbt.state }, task: sbt.title || row.task, summary: ans ? lineOf(ans) : "", by: "" });
    }
    if (want && ![row.title, row.task, row.summary, ...workers].some((x) => String(x).toLowerCase().includes(want))) continue;
    groups[threadGroup(row, live, now)].push(row);
  }
  const by = (a, b) => b.ms - a.ms;
  return { open: groups.open.sort(by), idle: groups.idle.sort(by), done: groups.done.sort(by) };
}
// The resolved rows the thread list draws: the newest THREAD_DONE_MAX until "더 보기" is pressed; a search word shows every match, folded ones included.
// #485 what the channel's 스레드 button tells at a glance (replaces the leader chip strip): how many threads are in progress, who works now (at most `max`
// distinct workers, `more` = the rest) and the unread total of all the channel's threads. `data` = {open, idle, done} rows; `working(name)` tells who works now
// (a thread in progress shows all its working workers; with none of them working it shows its lead).
const threadsSummary = (data, max = 3, working = null) => {
  const open = data?.open ?? [], workers = [...new Set(open.filter((r) => r.status === "work" && !r.sub).flatMap((r) => {
    const now = typeof working === "function" ? (r.workers ?? []).filter(working) : r.workers ?? [];
    return now.length ? now : [r.lead];
  }))];
  const unread = [...open, ...(data?.idle ?? []), ...(data?.done ?? [])].reduce((n, r) => n + (Number(r.unread) || 0), 0);
  return { open: open.length, working: workers.slice(0, max), more: Math.max(0, workers.length - max), unread };
};
const THREAD_DONE_MAX = 20;
const threadDoneShown = (done, more = false, q = "") => (more || String(q ?? "").trim() ? done : done.slice(0, THREAD_DONE_MAX));
// A replacement worker the coordinator started for `name` ("<name>-r2", "-r3" ...: the newest live one), "" when none. `live` = a Set of open worker names.
function successorOf(name, live) {
  const base = String(name ?? "").replace(/-r\d+$/, "");
  let best = "", bn = -1;
  for (const x of live ?? []) { const m = x.startsWith(`${base}-r`) ? /^-r(\d+)$/.exec(x.slice(base.length)) : null; if (m && Number(m[1]) > bn && x !== name) { best = x; bn = Number(m[1]); } }
  return best;
}
// A line that is a command, not a message to the leader: "!cmd" (#163 shell) or "/cmd" (slash command). It keeps its meaning inside a thread.
const threadCommand = (text) => /^[!/]/.test(String(text ?? "").trim());
// #322: what a reply typed in a thread started by a 코디네이터 line (th.root.who "po") delivers to the 코디네이터: the line it answers, cut to 160 characters, on a
// first line in English, then the reply; the bubble and the record keep the reply alone (only the delivered text changes). The text unchanged for any
// other thread, a reply to a leader (to), a "!" / "/" command line, or no text.
const PO_REPLY_CUT = 160;
// #324: the context line poReplyLine puts first (the phone's chat.js PO_CTX_RE), and does its quote stand for a 코디네이터 line: the whole text, or its first
// PO_REPLY_CUT characters and "…" (whitespace folded on both sides).
const PO_CTX_RE = /^\[Reply in the thread of your earlier message: "([^\n]*)"\]\n/;
function poQuoteFits(quote, text) {
  const fold = (x) => String(x ?? "").replace(/\s+/g, " ").trim();
  const q = fold(quote), k = fold(text);
  return Boolean(q) && (k === q || (q.endsWith("…") && q.length > 1 && k.startsWith(q.slice(0, -1))));
}
function poReplyLine(th, text, to = "") {
  const s = String(text ?? "");
  if (th?.root?.who !== "po" || to || !s.trim() || threadCommand(s)) return s;
  const q = String(th.root.text ?? "").replace(/\s+/g, " ").trim();
  if (!q) return s;
  return `[Reply in the thread of your earlier message: "${q.length > PO_REPLY_CUT ? q.slice(0, PO_REPLY_CUT) + "…" : q}"]\n${s}`;
}
// What a reply typed inside a leader's thread sends: "@<lead> <text>" (the PO passes it on), unchanged when it already starts with that mention or is a
// "!" / "/" command line (trimmed); "" for no text.
function threadSendText(lead, text) {
  const s = String(text ?? "").trim(), id = String(lead ?? "");
  if (!id || !s) return "";
  if (threadCommand(s)) return s;
  const at = `@${id}`;
  return s.startsWith(at) && (s.length === at.length || /[\s.,!?:;)]/.test(s[at.length])) ? s : `${at} ${s}`;
}
// The Inbox list (#219): one row per (channel, leader) thread across every channel, newest activity first: [{key, channel, lead, source, ms, preview, unread, waiting,
// replies}]. `channels` = the channels with a PO (a channel with none has no row), `leaders` / `poData` / `mine` as inboxAll takes them. `tseen` = THREAD_SEEN_KEY
// ({"<po>|<leader>": ms}), `roomSeen` = SEEN_KEY ({<po>: ms}): the thread's own marker wins, a thread never opened counts from its room's marker. The PO's lines and the
// person's own lines that belong to no leader have no row (the room still shows them); a PO line that names the leader is the leader's "mention". `waitsBy` =
// {<po>: [{leader, ts, kind}]} (the leaders waiting on the person): the row's `waiting` is that kind; a leader with nothing but a wait has no row.
function inboxThreads(channels, leaders, poData, mine, tseen = {}, roomSeen = {}, now = 0, waitsBy = {}) {
  const out = [];
  for (const c of channels ?? []) {
    if (!c?.po) continue;
    const entries = timeline(c.po, leaders, poData?.[c.po] ?? [], mine, waitsBy?.[c.po] ?? [], now).filter((e) => e.who !== "sep");
    const sn = {};
    for (const l of roomLeaders(entries)) sn[l.id] = Number(tseen?.[`${c.po}|${l.id}`] ?? roomSeen?.[c.po]) || 0;
    out.push(...inboxRowsOf(c, threadsOf(entries, (mine ?? []).filter((m) => m?.po === c.po), sn)));
  }
  return inboxOrder(out);
}
// One channel's Inbox rows from its threads (threadsOf), in the threads' order: the UI feeds it the channel's cached threads, so the Inbox reuses them.
function inboxRowsOf(c, threads) {
  const out = [];
  for (const th of threads ?? []) {
    if (isSubThreadName(th.lead)) continue; // #492 a coordinator subagent's thread is no Inbox row
    const newest = [...th.items].reverse().find((e) => !e.wait);
    if (!newest) continue;
    out.push({ key: `${c.id}|${th.lead}`, channel: c.id, lead: th.lead, source: threadSource(newest, th.lead), ms: th.last, preview: threadPreview(newest), unread: th.unread, since: th.since, waiting: th.waiting, replies: th.replies });
  }
  return out;
}
// #324 the 멘션 view (Slack's Mentions): every line the person sent to a leader of channel `c` (from the desk or the phone: a "me" entry of that leader's
// thread), with the leader's newest report or chat line after it (`reply`: {ms, preview}). state: reply | failed (the line did not reach the PO) | wait.
// unread = the reply is newer than the leader's read mark sn[lead]. The UI merges the channels, newest first (inboxMentions).
const MENTION_MAX = 100;
const MENTION_BAD = new Set(["failed", "nopane", "gone"]);
function inboxMentionsOf(c, threads, sn = {}) {
  const out = [];
  for (const th of threads ?? []) {
    let rep = null;
    for (let i = (th.items ?? []).length - 1; i >= 0; i--) {
      const e = th.items[i];
      if (!e || e.wait) continue;
      if (entryLeader(e) === th.lead) { rep ??= e; continue; }
      if (e.who !== "me") continue;
      const bad = MENTION_BAD.has(e.status), reply = !bad && rep && (Number(rep.ms) || 0) >= (Number(e.ms) || 0) ? rep : null;
      out.push({ key: `${c.id}|${th.lead}|${e.key}`, channel: c.id, lead: th.lead, ekey: e.key, ms: Number(e.ms) || 0, text: threadPreview(e).replace(/^나: /, ""), phone: Boolean(e.phone),
        reply: reply ? { ms: Number(reply.ms) || 0, preview: threadPreview(reply) } : null, state: reply ? "reply" : bad ? "failed" : "wait",
        unread: Boolean(reply && (Number(reply.ms) || 0) > (Number(sn?.[th.lead]) || 0)) });
    }
  }
  return out;
}
const inboxMentions = (parts, max = MENTION_MAX) => (parts ?? []).flat().sort((a, b) => b.ms - a.ms).slice(0, max);
// #324 the Inbox search (Slack's search box): every line of every channel's leader threads (the leaders' reports and lines, the person's lines, the mediator's
// lines inside them) that holds all the words (any case), newest first, at most SEARCH_MAX. The snippet starts a little before the first word: {pre, hit, post}.
const SEARCH_MAX = 50, SEARCH_PRE = 24, SEARCH_SNIP = 160;
const searchWordsOf = (q) => String(q ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
function entrySearchText(e) {
  if (e?.who === "me" || e?.who === "po") return String(e.text ?? "");
  const it = e?.it ?? {};
  return [...new Set([it.title, it.head, it.lead, it.text, it.body].filter((x) => typeof x === "string" && x.trim()))].join("\n");
}
function searchSnipOf(text, ws) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim(), low = flat.toLowerCase();
  let at = -1, len = 0;
  for (const w of ws) { const i = low.indexOf(w); if (i >= 0 && (at < 0 || i < at)) { at = i; len = w.length; } }
  if (at < 0) return { pre: "", hit: "", post: flat.slice(0, SEARCH_SNIP) };
  const from = Math.max(0, at - SEARCH_PRE);
  return { pre: (from > 0 ? "…" : "") + flat.slice(from, at), hit: flat.slice(at, at + len), post: flat.slice(at + len, at + len + SEARCH_SNIP) };
}
function inboxSearchOf(c, threads, q) {
  const ws = searchWordsOf(q), out = [];
  if (!ws.length) return out;
  for (const th of threads ?? []) for (const e of th.items ?? []) {
    if (!e || e.wait) continue;
    const text = entrySearchText(e), low = text.toLowerCase();
    if (!text || !ws.every((w) => low.includes(w))) continue;
    out.push({ key: `${c.id}|${th.lead}|${e.key}`, channel: c.id, lead: th.lead, ekey: e.key, ms: Number(e.ms) || 0, who: e.who === "me" || e.who === "po" ? e.who : th.lead,
      phone: Boolean(e.phone), snip: searchSnipOf(text, ws) });
  }
  return out;
}
// Inbox rows newest activity first; rows of the same time keep their order.
const inboxOrder = (rows) => (rows ?? []).map((r, i) => ({ r, i })).sort((a, b) => b.r.ms - a.r.ms || a.i - b.i).map((x) => x.r);
// What the Inbox shows (#219: a to-do list, not every thread): `rows` = only leaders (isAgentName: a Worker's or Reviewer's name never gets a row) that wait on the
// person (any open wait) or are live (`live` = the row keys "<channel id>|<leader>" of the leaders the Agents panel lists), waiting first, then newest activity; `past` =
// the other leaders' threads (closed after their report), newest first, at most `max` (the "지난 스레드" fold; older ones are reached from their channel).
const INBOX_PAST_MAX = 20;
function inboxSplit(rows, live, max = INBOX_PAST_MAX) {
  const on = live instanceof Set ? live : new Set(live ?? []);
  const now = [], past = [];
  for (const r of rows ?? []) {
    if (!r || !isAgentName(r.lead)) continue;
    (r.waiting || on.has(r.key) ? now : past).push(r);
  }
  const top = now.map((r, i) => ({ r, i })).sort((a, b) => (a.r.waiting ? 0 : 1) - (b.r.waiting ? 0 : 1) || b.r.ms - a.r.ms || a.i - b.i).map((x) => x.r);
  return { rows: top, past: inboxOrder(past).slice(0, Math.max(0, Number(max) || 0)) };
}
// The keys "<channel id>|<leader>" of the live leaders of every channel: exactly the leaders channelLeaders lists for each (the Agents panel's signal), in one pass
// over the terminals (the summaries are looked up by name, then by terminal, like channelLeaders does).
function inboxLive(channels, terms, sums) {
  const byName = new Map(), byTerm = new Map();
  for (const l of sums ?? []) {
    if (!byName.has(l?.leader)) byName.set(l?.leader, l);
    if (!byTerm.has(l?.terminal)) byTerm.set(l?.terminal, l);
  }
  const into = new Map(); // po id -> the live leaders it owns
  for (const t of terms ?? []) {
    if (!isAgentName(t?.name)) continue;
    const s = byName.get(t.name) ?? (t.address ? byTerm.get(t.address) : undefined);
    const po = leaderOwner(terms, t.name, t.address, s?.po, s?.channel);
    const list = into.get(po);
    if (list) list.push(t.name); else into.set(po, [t.name]);
  }
  const out = new Set();
  for (const c of channels ?? []) if (c?.po) for (const name of into.get(c.po) ?? []) out.add(`${c.id}|${name}`);
  return out;
}
// #226: a channel with no PO (direct mode: its leaders were started from a template, no parent PO) still has rows. The desk lists such a channel as a room of its own
// (id = the channel id) once a live leader belongs to it: directChannels gives it `po: <its id>, direct: true` (the channel's PO id is what every thread function keys on).
function directChannels(channels, terms, sums) {
  const owned = new Set();
  for (const t of terms ?? []) {
    if (!isAgentName(t?.name)) continue;
    const s = (sums ?? []).find((l) => l.leader === t.name) ?? (sums ?? []).find((l) => t.address && l.terminal === t.address);
    owned.add(leaderOwner(terms, t.name, t.address, s?.po, s?.channel));
  }
  return (channels ?? []).map((c) => (c && !c.po && !c.deleted && owned.has(c.id) ? { ...c, po: c.id, direct: true } : c));
}
// The room rows (poList's shape, no terminal: address "") of the direct channels directChannels made, so the room list, the pick and the lifecycle know them.
const directRooms = (channels, leaders = []) => (channels ?? []).filter((c) => c?.direct && c.po).map((c) => ({ id: c.po, address: "", label: String(c.name || c.id), title: "", n: (leaders ?? []).filter((l) => l?.owner === c.po).length, direct: true }));
// The Inbox filter (#226): 전체 = every row, 기다림 = leaders that wait on the person, 안 읽음 = rows with an unread line.
const INBOX_FILTERS = ["all", "waiting", "unread", "mention"]; // #324: 멘션 is its own list (inboxMentionsOf), not a row filter
const inboxFilter = (rows, key) => (key === "waiting" ? (rows ?? []).filter((r) => r?.waiting) : key === "unread" ? (rows ?? []).filter((r) => r?.unread > 0) : [...(rows ?? [])]);
const inboxCounts = (rows) => ({ all: (rows ?? []).length, waiting: inboxFilter(rows, "waiting").length, unread: inboxFilter(rows, "unread").length });
// The next thread with something unread after `cur` (a row key, "" = from the top) in the list order, wrapping around; null when nothing is unread.
function nextUnread(rows, cur = "") {
  const list = (rows ?? []).filter((r) => r?.key);
  if (!list.some((r) => r.unread > 0)) return null;
  const at = list.findIndex((r) => r.key === cur);
  for (let i = 1; i <= list.length; i++) { const r = list[(at + i + list.length) % list.length]; if (r.unread > 0 && r.key !== cur) return r; }
  return list[at]?.unread > 0 ? list[at] : null;
}
// "mention" when the newest item of a leader's thread is a PO line that is addressed to the leader or names it, else "thread".
const threadSource = (e, lead) => (e?.who === "po" && lead && (e.to === lead || e.about === lead || String(e.text ?? "").includes(`@${lead}`)) ? "mention" : "thread");
// The Korean source line under a row: "스레드 · #name" or "언급 · #name".
const threadSourceLine = (source, name) => `${source === "mention" ? "언급" : "스레드"} · #${name}`;
// The one-line preview of an item: a report's title (else its text), "나: ..." for the person's line, "코디네이터: ..." for the PO's. First meaningful line, markdown marks dropped.
function threadPreview(e) {
  if (e?.it?.kind === "say") return cutHead(String(e.it.body ?? "").split("\n").map((x) => x.trim()).find(Boolean) ?? "", 160); // #226: a leader's own chat line
  const one = (s) => cutHead(String(s ?? "").split("\n").map((x) => x.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean) ?? "", 160);
  if (e?.who === "me") return `나: ${one(e.text)}`.trim();
  if (e?.who === "po") return `코디네이터: ${one(e.text)}`.trim();
  return one(e?.it?.title) || one(e?.it?.head) || one(e?.it?.lead) || one(e?.it?.text) || one(e?.it?.body);
}
// #324 (Slack): the marks of a thread's list: a day divider ({who:"day"}: 오늘 / 어제 / "12월 9일 (화)") before each day's first timed row, and one
// "새 메시지" line ({who:"new"}) before the first agent row newer than `since` (the read mark from before the thread opened; 0/null = none: no line).
// The person's rows, made-up waiting cards and hc copies never start the line. A row after a mark starts a new group (head). Other rows pass through.
const DAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];
function dayLabelOf(ms, now = Date.now()) {
  const d = new Date(Number(ms) || 0), n = new Date(now);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 86400000);
  if (diff === 0) return "오늘";
  if (diff === 1) return "어제";
  return `${d.getFullYear() !== n.getFullYear() ? `${d.getFullYear()}년 ` : ""}${d.getMonth() + 1}월 ${d.getDate()}일 (${DAY_NAMES[d.getDay()]})`;
}
const TL_PASS = new Set(["more", "sep", "root-meta", "thread", "day", "new"]);
function tlMarks(rows, since = null, now = Date.now()) {
  const out = [];
  let day = "", nl = !(Number(since) > 0);
  for (const e of rows ?? []) {
    const ms = Number(e?.ms) || Number(e?.at) || 0;
    if (!e || TL_PASS.has(e.who) || !(ms > 0)) { out.push(e); continue; }
    const d = new Date(ms), dk = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    let mark = false;
    if (dk !== day) { day = dk; out.push({ who: "day", key: `day|${dk}`, ms, text: dayLabelOf(ms, now) }); mark = true; }
    if (!nl && e.who !== "me" && !e.wait && !e.hc && e.who !== "fold" && ms > Number(since)) { nl = true; out.push({ who: "new", key: "new|line" }); mark = true; }
    out.push(mark && !e.head ? { ...e, head: true } : e);
  }
  return out;
}
// #324 (Slack presence, for AI sessions): a leader state worth flagging, from its terminal status ("" = no live terminal), when its current turn
// began (`prompt`, ms) and its newest report (`last` = kind, `lastAt` = ms). -> {key, text} or null.
//   gone: no live terminal while its work is unfinished (the newest report, within ALERT_RECENT_MS, is not 완료 / 멈춤): a red "꺼짐".
//   long: working LONG_TURN_MS or more in one turn: "N분째 작업 중" (a turn that long may be stuck; the person decides).
const LONG_TURN_MS = 30 * 60 * 1000, ALERT_RECENT_MS = 24 * 3600 * 1000;
const ALERT_REPORTS = new Set(["start", "resume", "decision", "verify", "done", "stop"]);
function leaderAlert({ status = "", prompt = 0, last = "", lastAt = 0, now = Date.now() } = {}) {
  const s = String(status ?? "").trim().toLowerCase();
  if (!s) return ALERT_REPORTS.has(last) && last !== "done" && last !== "stop" && now - (Number(lastAt) || 0) < ALERT_RECENT_MS ? { key: "gone", text: "꺼짐 · 완료 보고 없음" } : null;
  const p = Number(prompt) || 0;
  if (s !== "working" || p <= 0 || now - p < LONG_TURN_MS) return null;
  const m = Math.floor((now - p) / 60000);
  return { key: "long", text: m >= 120 ? `${Math.floor(m / 60)}시간째 작업 중` : `${m}분째 작업 중` };
}
// #324 (Slack's Cmd+K "jump to"): the rows of the desk's 바로 가기 box for `query`. `threads` = the Inbox rows ({key, channel, lead, unread, waiting, ms}, live then past),
// `channels` = [{id, name}], `nameOf(lead)` = the leader's short name. Empty query: leaders that wait, then unread, then the newest threads, then the channels.
// A query keeps rows whose leader (short or full name) or channel name contains it (case ignored), a match at the start of a word first. -> at most `limit`
// rows {kind: "thread"|"channel", key, label, sub, row}. One leader appears once (its first row in that order).
function quickRows(threads = [], channels = [], query = "", nameOf = (x) => x, limit = 10) {
  const q = String(query ?? "").trim().toLowerCase().replace(/^[@#]/, "");
  const chName = new Map((channels ?? []).filter((c) => c?.id).map((c) => [c.id, String(c.name || c.id)]));
  const seen = new Set(), out = [];
  const rank = (...texts) => {
    if (!q) return 0;
    let best = -1;
    for (const t of texts) {
      const s = String(t ?? "").toLowerCase(), at = s.indexOf(q);
      if (at < 0) continue;
      const r = at === 0 ? 2 : /[\s\-_·.]/.test(s[at - 1]) ? 1 : 0;
      if (r > best) best = r;
    }
    return best;
  };
  const th = (threads ?? []).filter((r) => r?.lead && r.key).map((r, i) => ({ r, i }));
  if (!q) th.sort((a, b) => (b.r.waiting ? 1 : 0) - (a.r.waiting ? 1 : 0) || (b.r.unread > 0 ? 1 : 0) - (a.r.unread > 0 ? 1 : 0) || (Number(b.r.ms) || 0) - (Number(a.r.ms) || 0) || a.i - b.i);
  const cand = [];
  th.forEach(({ r }, i) => {
    const s = rank(nameOf(r.lead), r.lead, chName.get(r.channel));
    if (s >= 0) cand.push({ s, i, x: { kind: "thread", key: `t|${r.key}`, label: nameOf(r.lead) || r.lead, sub: chName.get(r.channel) ?? r.channel ?? "", row: r } });
  });
  (channels ?? []).filter((c) => c?.id).forEach((c, j) => {
    const s = rank(c.name, c.id);
    if (s >= 0) cand.push({ s, i: th.length + j, x: { kind: "channel", key: `c|${c.id}`, label: String(c.name || c.id), sub: "채널", row: c } });
  });
  cand.sort((a, b) => b.s - a.s || a.i - b.i);
  for (const { x } of cand) {
    const id = x.kind === "thread" ? `l|${x.row.lead}` : x.key;
    if (seen.has(id)) continue;
    seen.add(id); out.push(x);
    if (out.length >= limit) break;
  }
  return out;
}
// #219-threads:end
// ---- #212: the "/" autocomplete list of the PO desk: Claude Code's commands and skills the PO can run, read from the Claude account folder.
// Order = who wins a name clash: the project's own, the user's, an enabled plugin's, then the built-in commands.
const SLASH_BUILTIN = {
  clear: "대화를 비우고 새로 시작", compact: "대화를 요약해 줄이기", model: "모델 바꾸기", cost: "이번 세션 비용 보기", context: "컨텍스트 사용량 보기",
  help: "도움말", init: "CLAUDE.md 만들기", memory: "메모리 파일 고치기", resume: "지난 대화 이어가기", review: "PR 검토", status: "상태 보기",
  config: "설정 열기", mcp: "MCP 서버 관리", agents: "서브에이전트 관리", hooks: "훅 설정 보기", permissions: "권한 규칙 관리", plugin: "플러그인 관리",
  login: "로그인", logout: "로그아웃", doctor: "설치 상태 점검", export: "대화를 내보내기", "add-dir": "작업 폴더 더하기", bug: "버그 보내기",
  vim: "Vim 편집 모드 켜고 끄기", "terminal-setup": "터미널 줄바꿈 키 설정", "release-notes": "릴리스 노트 보기", rewind: "대화·코드를 이전 시점으로 되돌리기",
  usage: "사용량 보기", exit: "Claude Code 끝내기",
};
const SLASH_DESC_MAX = 120;
// The `key: value` lines between the leading "---" lines (quotes stripped); {} when there is no such block.
function slashFront(text) {
  const m = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(String(text ?? ""));
  const out = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(line);
    if (kv) out[kv[1].toLowerCase()] = kv[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}
const slashDesc = (s) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > SLASH_DESC_MAX ? t.slice(0, SLASH_DESC_MAX - 1) + "…" : t; };
const slashRead = (file) => { try { return fs.readFileSync(file, "utf8").slice(0, 8192); } catch { return null; } };
const slashDirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
// <dir>/**/*.md -> commands named by the relative path (subfolders joined with ":"); `prefix` is "<plugin>:" for a plugin.
function slashCommandsIn(dir, src, prefix = "", sub = "", depth = 0) {
  const out = [];
  for (const e of slashDirs(path.join(dir, sub))) {
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory() && depth < 4) out.push(...slashCommandsIn(dir, src, prefix, rel, depth + 1));
    else if (e.isFile() && /\.md$/i.test(e.name)) {
      const text = slashRead(path.join(dir, rel));
      if (text == null) continue;
      const first = text.replace(/^﻿?---[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "").split(/\r?\n/).map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean);
      out.push({ name: prefix + rel.replace(/\.md$/i, "").split("/").join(":"), desc: slashDesc(slashFront(text).description || first), src });
    }
  }
  return out;
}
// <dir>/*/SKILL.md -> skills named by the frontmatter `name` (may be non-ASCII), else the folder; `user-invocable: false` ones are not commands.
function slashSkillsIn(dir, src, prefix = "") {
  const out = [];
  for (const e of slashDirs(dir)) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const text = slashRead(path.join(dir, e.name, "SKILL.md"));
    if (text == null) continue;
    const f = slashFront(text);
    if (/^false$/i.test(f["user-invocable"] ?? "")) continue;
    out.push({ name: prefix + (f.name || e.name), desc: slashDesc(f.description), src });
  }
  return out;
}
// The commands for the Claude account folder `configDir` ("" -> CLAUDE_CONFIG_DIR, else ~/.claude) and the project folder `cwd` (may be ""). Never throws.
function slashCommands(configDir, cwd = "") {
  const base = configDir || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  const lists = [];
  const add = (fn) => { try { lists.push(fn()); } catch {} };
  if (cwd) { add(() => slashCommandsIn(path.join(cwd, ".claude", "commands"), "project")); add(() => slashSkillsIn(path.join(cwd, ".claude", "skills"), "project")); }
  add(() => slashCommandsIn(path.join(base, "commands"), "user"));
  add(() => slashSkillsIn(path.join(base, "skills"), "user"));
  add(() => {
    let enabled = {}, installed = {};
    try { enabled = JSON.parse(fs.readFileSync(path.join(base, "settings.json"), "utf8")).enabledPlugins ?? {}; } catch {}
    try { installed = JSON.parse(fs.readFileSync(path.join(base, "plugins", "installed_plugins.json"), "utf8")).plugins ?? {}; } catch {}
    const out = [];
    for (const [key, list] of Object.entries(installed)) {
      if (enabled[key] !== true) continue;
      const plugin = key.split("@")[0], root = Array.isArray(list) ? list[0]?.installPath : null;
      if (typeof root !== "string" || !root) continue;
      out.push(...slashCommandsIn(path.join(root, "commands"), "plugin", `${plugin}:`), ...slashSkillsIn(path.join(root, "skills"), "plugin", `${plugin}:`));
    }
    return out;
  });
  lists.push(Object.entries(SLASH_BUILTIN).map(([name, desc]) => ({ name, desc, src: "builtin" })));
  const seen = new Set();
  return lists.flat().filter((c) => c.name && !seen.has(c.name) && seen.add(c.name));
}

// Diagnostics for the desk (what the pointer and the selection do), kept in a small capped file the leader can read: <app root>/data/inbox/diag.log,
// 0600; past DIAG_MAX it is moved to diag.log.1 (the older half is dropped) and a new one starts. Lines carry ids and lengths only, never message text (one exception: a failed restart send logs the trimmed `hc send` output, see restartSendResult; never a screen).
const DIAG_MAX = 64 * 1024;
function diagAppend(lines, root = appRoot()) {
  const dir = path.join(root, "data", "inbox");
  const f = path.join(dir, "diag.log");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let size = 0;
  try { size = fs.statSync(f).size; } catch {}
  if (size > DIAG_MAX) fs.renameSync(f, f + ".1");
  const text = (Array.isArray(lines) ? lines : []).slice(0, 60).map((x) => cutHead(String(x).replace(/[\r\n]+/g, " "), 300)).join("\n") + "\n";
  const fd = fs.openSync(f, "a", 0o600);
  try { try { fs.fchmodSync(fd, 0o600); } catch {} fs.writeSync(fd, text); } finally { fs.closeSync(fd); }
  return f;
}
// The handoff note of a PO (the PO writes it when the desk restarts it): <inbox>/po/<po id>.handoff.md, or null for an invalid id.
const handoffFile = (dir, id) => (cleanPoId(id) ? path.join(dir, NAMES.hubDir, `${cleanPoId(id)}.handoff.md`) : null);
const HANDOFF_MAX = 20000;
// {path (as the PO is told: ~ for the home folder), exists, ms (mtime), size, text (the first HANDOFF_MAX characters, control characters out)}.
// A missing, unreadable or invalid one is {exists: false}. The caller decides whether it is new enough (restartNoteFresh).
function readHandoff(dir = inboxDir(), id = "") {
  const file = handoffFile(dir, id);
  if (!file) return { path: "", exists: false, ms: 0, size: 0, text: "" };
  const home = os.homedir();
  const shown = file.startsWith(home + path.sep) ? `~${file.slice(home.length).split(path.sep).join("/")}` : file;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { path: shown, exists: false, ms: 0, size: 0, text: "" };
    return { path: shown, exists: true, ms: Math.floor(st.mtimeMs), size: st.size, text: cleanText(cutHead(fs.readFileSync(file, "utf8"), HANDOFF_MAX)) };
  } catch { return { path: shown, exists: false, ms: 0, size: 0, text: "" }; }
}

// #138: the unsent chat draft survives a re-init of the mod (a rewrite of the mod's files starts a new copy of the desk, whose box is empty and
// has no focus). One small file, <app root>/data/inbox/chat-draft.json, 0600: {v, at, focus, rooms: {<room id>: {text, range}}}. It is the room
// drafts of main.js (the box of the room shown + `roomDrafts`) written down, not a second store. Text only: mention chips come back as plain text and
// pictures are not kept. `focus` is true only while the chat box had the keyboard, and counts only while it is fresh (DRAFT_FOCUS_MS): the new copy
// takes the keyboard back for the box only then, never on a normal start and never when the person was typing elsewhere.
const CHAT_DRAFT_FILE = "chat-draft.json";
const DRAFT_FOCUS_MS = 30 * 1000;
const DRAFT_KEEP_MS = 12 * 3600 * 1000;
const DRAFT_TEXT_MAX = 6000, DRAFT_TOTAL_MAX = 20000; // per room and in all, the first rooms listed win (the file travels to the helper as a command-line argument, in pieces when it is long: chatDraftPart)
const chatDraftPath = (root = appRoot()) => path.join(root, "data", "inbox", CHAT_DRAFT_FILE);
const draftRange = (r) => (r && Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 0 && r.end >= 0 ? { start: r.start, end: r.end } : null);
// The file's content from the drafts to keep: `drafts` is a Map or an array of [room, {text, range}]; empty texts are left out. `focus`: the box has the keyboard now.
function chatDraftSnap(drafts, focus, now = Date.now()) {
  const rooms = {};
  let total = 0;
  for (const [room, d] of drafts instanceof Map ? drafts : Array.isArray(drafts) ? drafts : []) {
    const text = typeof d?.text === "string" ? cutHead(d.text, DRAFT_TEXT_MAX) : "";
    if (!room || text === "" || total + text.length > DRAFT_TOTAL_MAX) continue;
    total += text.length;
    rooms[String(room)] = { text, range: draftRange(d.range) };
  }
  return { v: 1, at: now, focus: Boolean(focus), rooms };
}
// #147: a snapshot too long for one command-line argument (Windows allows ~32K for the whole line, and every quote of the JSON costs up to 4 characters there)
// reaches the helper in pieces: `draft-part <id> <i>/<n> <piece>`, kept as chat-draft.<id>.<i>.part beside the draft file. Piece 0 removes the pieces of its own id;
// every save and every read removes pieces older than DRAFT_PART_STALE_MS (a try that broke off), never a younger one: a second copy of the desk may be mid-write.
const DRAFT_PART_RE = /^chat-draft\.([a-z0-9]{6,20})\.\d+\.part$/, DRAFT_PART_STALE_MS = 5 * 60 * 1000, DRAFT_PART_MAX = 64;
function sweepDraftParts(dir, own = null) {
  try {
    for (const n of fs.readdirSync(dir)) {
      const m = DRAFT_PART_RE.exec(n);
      if (!m) continue;
      const p = path.join(dir, n);
      try { if (m[1] === own || Date.now() - fs.statSync(p).mtimeMs > DRAFT_PART_STALE_MS) fs.unlinkSync(p); } catch {}
    }
  } catch {}
}
// Writes the snapshot (atomically); a snapshot with no draft and no focus removes the file. Returns "written" | "cleared" | "none" (nothing there to clear) | "failed" (never throws).
function chatDraftWrite(snap, root = appRoot()) {
  const f = chatDraftPath(root);
  sweepDraftParts(path.dirname(f));
  if (!snap || (!snap.focus && !Object.keys(snap.rooms ?? {}).length)) {
    try { fs.unlinkSync(f); return "cleared"; } catch { return "none"; }
  }
  const tmp = `${f}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(snap), { mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch { try { fs.unlinkSync(tmp); } catch {} return "failed"; } // #147: a failed write or rename leaves no .tmp behind, and nothing is thrown at the caller
  return "written";
}
// What the file says now: {rooms: {<room>: {text, range}}, focus} or null (missing, broken, or older than DRAFT_KEEP_MS). `focus` also needs the file to be fresh.
function chatDraftRead(root = appRoot(), now = Date.now()) {
  sweepDraftParts(path.dirname(chatDraftPath(root)));
  let j = null;
  try { j = JSON.parse(fs.readFileSync(chatDraftPath(root), "utf8")); } catch { return null; }
  if (!j || j.v !== 1 || !Number.isFinite(j.at) || now - j.at > DRAFT_KEEP_MS || j.at - now > 60 * 1000) return null;
  const rooms = {};
  for (const [room, d] of Object.entries(j.rooms && typeof j.rooms === "object" ? j.rooms : {})) {
    if (typeof d?.text === "string" && d.text !== "") rooms[room] = { text: cutHead(d.text, DRAFT_TEXT_MAX), range: draftRange(d.range) };
  }
  return { rooms, focus: j.focus === true && now - j.at < DRAFT_FOCUS_MS };
}
// One piece of a long snapshot (see DRAFT_PART_RE): "part" (more to come), else what chatDraftWrite returns; "failed" for a bad call or any error (never throws).
function chatDraftPart(id, idx, count, piece, root = appRoot()) {
  if (!/^[a-z0-9]{6,20}$/.test(String(id)) || !Number.isInteger(idx) || !Number.isInteger(count) || idx < 0 || count < 1 || count > DRAFT_PART_MAX || idx >= count || typeof piece !== "string") return "failed";
  const dir = path.dirname(chatDraftPath(root));
  const part = (i) => path.join(dir, `chat-draft.${id}.${i}.part`);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (idx === 0) sweepDraftParts(dir, id);
    fs.writeFileSync(part(idx), piece, { mode: 0o600 });
    if (idx < count - 1) return "part";
    let json = "";
    for (let i = 0; i < count; i++) json += fs.readFileSync(part(i), "utf8");
    const j = JSON.parse(json);
    return chatDraftWrite(chatDraftSnap(Object.entries(j?.rooms ?? {}), j?.focus === true), root);
  } catch { return "failed"; }
  finally { if (idx === count - 1) for (let i = 0; i < count; i++) { try { fs.unlinkSync(part(i)); } catch {} } }
}

// ---- #163: running a '!' command (Node side; shellIntent above is the pure rule shared with main.js)
const SHELL_TIMEOUT_MS = 30000, SHELL_OUT_MAX = 8192;
const SHELL_TIMEOUT_NOTE = "시간 초과 — 대화형 명령은 지원하지 않습니다";
const ANSI_RE = /\u001b\[[0-9;?]*[ -\/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
// The tail of a command's output (ANSI colors and control characters dropped): {text, cut} with at most `max` characters; `cut` says the head was dropped.
function shellClip(out, max = SHELL_OUT_MAX) {
  const t = cleanText(String(out ?? "").replace(ANSI_RE, "")).replace(/\s+$/, "");
  return t.length > max ? { text: cutTail(t, max), cut: true } : { text: t, cut: false };
}
// The text of the result bubble (markdown): the command, the folder, which GitHub account the repo's commands use, the output in a code fence, then the exit line.
// r: {cmd, dir, fellBack, code, signal, timedOut, out, account}; account: ghAccountLabel's line ("" for none).
function shellBubble(r) {
  const clip = shellClip(r.out);
  const fence = (x) => String(x).replace(/```/g, "ˋˋˋ");
  const lines = [`$ ${fence(String(r.cmd ?? "").trim())}`];
  lines.push(r.fellBack ? `폴더: ${r.dir} (코디네이터 터미널의 작업 폴더를 알 수 없어 홈에서 실행)` : `폴더: ${r.dir}`);
  if (r.account) lines.push(r.account);
  const body = `\n\`\`\`\n${clip.text ? fence(clip.text) : "(출력 없음)"}\n\`\`\``; // no output is still boxed, so every result looks alike
  const tail = [];
  if (clip.cut) tail.push(`출력이 길어 끝 ${SHELL_OUT_MAX.toLocaleString("en-US")}자만 보입니다`);
  if (r.timedOut) tail.push(`${SHELL_TIMEOUT_NOTE} (${Math.round(SHELL_TIMEOUT_MS / 1000)}초)`);
  else if (r.signal) tail.push(`신호로 끝남: ${r.signal}`);
  else tail.push(`종료 코드 ${r.code ?? "?"}`);
  return `${lines.join("\n")}${body}\n${tail.join(" · ")}`;
}
// `gh-account resolve --json` output -> the line above the output. "" (omitted) when the tool did not answer; a folder that is no github repo, or a repo with no
// rule, uses the default account.
function ghAccountLabel(json) {
  let o = null;
  try { o = typeof json === "string" ? JSON.parse(json) : json; } catch { return ""; }
  if (!o || typeof o !== "object" || !("repo" in o)) return "";
  if (!o.repo || !o.account) return "계정: 기본(gh 활성 계정)";
  return `계정: ${String(o.account)} (${String(o.repo)}${o.by === "rule" && o.match ? `, 규칙 ${o.match}` : o.by === "owner" ? ", 로그인된 계정의 저장소" : o.by === "default" ? ", 기본 규칙" : ""})`;
}
// Runs `cmd` with a shell in `cwd` (home when it is not a folder), stdin closed, SHELL_TIMEOUT_MS, and asks gh-account (resolve only, never a switch) for that folder.
// Resolves (never rejects) to {cmd, dir, fellBack, code, signal, timedOut, out, account}. Only the last chars of the output are kept while it runs.
function runShell(cmd, cwd, opts = {}) {
  const { spawn } = require("child_process");
  const home = opts.home || os.homedir();
  let dir = typeof cwd === "string" && path.isAbsolute(cwd) ? cwd : "";
  try { if (!dir || !fs.statSync(dir).isDirectory()) dir = ""; } catch { dir = ""; }
  const fellBack = !dir;
  if (fellBack) dir = home;
  const timeout = opts.timeout ?? SHELL_TIMEOUT_MS;
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", PAGER: "cat", TERM: "dumb", NO_COLOR: "1" };
  const account = new Promise((res) => {
    try {
      const bins = opts.bins || ["gh-account", path.join(home, ".local", "bin", "gh-account")];
      const tryBin = (i) => {
        if (i >= bins.length) { res(""); return; }
        let out = "", done = false, tm = null;
        const fin = (v) => { if (done) return; done = true; clearTimeout(tm); if (v) res(ghAccountLabel(v)); else tryBin(i + 1); };
        const c = spawn(bins[i], ["resolve", "--json"], { cwd: dir, env, stdio: ["ignore", "pipe", "ignore"] });
        tm = setTimeout(() => { try { c.kill("SIGKILL"); } catch {} fin(""); }, 5000);
        c.stdout.setEncoding("utf8");
        c.stdout.on("data", (d) => { out += d; });
        c.on("error", () => fin(""));
        c.on("close", (code) => fin(code === 0 ? out : ""));
      };
      tryBin(0);
    } catch { res(""); }
  });
  const ran = new Promise((res) => {
    let out = "", timedOut = false, done = false, tm = null, child;
    const keep = SHELL_OUT_MAX * 2;
    const fin = (code, signal) => { if (done) return; done = true; clearTimeout(tm); res({ code, signal: signal || "", timedOut, out }); };
    try { child = spawn(cmd, { shell: true, cwd: dir, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" }); }
    catch (e) { res({ code: null, signal: "", timedOut: false, out: String(e?.message ?? e) }); return; }
    const add = (d) => { out += d; if (out.length > keep * 2) out = out.slice(-keep); };
    tm = setTimeout(() => {
      timedOut = true;
      try { if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} }
      setTimeout(() => fin(null, "SIGKILL"), 500);
    }, timeout);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    child.on("error", (e) => { add(String(e?.message ?? e)); fin(null, ""); });
    child.on("close", (code, signal) => fin(code, signal));
  });
  return Promise.all([ran, account]).then(([r, a]) => ({ cmd, dir, fellBack, ...r, account: a }));
}
// ---- #202: `open-path <path>`: what a click on a path link does. A file is never run: a script, app or installer is only shown in the file manager.
// revealed, never opened: scripts, apps, installers and every type the OS runs or follows when it is opened (Windows, macOS, Linux)
const OPEN_NEVER = /\.(?:sh|command|tool|app|pkg|mpkg|exe|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|wsh|ws|msi|msp|mst|lnk|jar|py|com|scr|pif|hta|msc|cpl|reg|inf|scf|appref-ms|application|gadget|url|website|library-ms|settingcontent-ms|diagcab|terminal|fileloc|inetloc|action|workflow|desktop|run|bin|appimage)$/i;
const OPEN_NEVER_DIR = /\.(?:app|workflow|scptd|prefpane|saver)$/i; // folders that `open` would launch
const OPEN_DOC = /\.(?:md|markdown|txt|log|pdf|png|jpe?g|gif|webp|svg|json|csv|tsv|ya?ml|toml|xml|html?|rtf|docx?|xlsx?|pptx?)$/i;
const OPEN_ROOT = /^(?:[\\/]|[A-Za-z]:[\\/]?|\\\\[^\\/]+(?:[\\/][^\\/]+)?[\\/]?)$/; // /, \, C:\, \\server\share\
// The absolute path of a link's path text ("" when it is not a usable one): ~ expanded, a Windows drive path in its own separators.
function openPathResolve(raw, platform = process.platform, home = os.homedir()) {
  let s = String(raw ?? "");
  if (!s || s.length > 4096 || /[\0\r\n]/.test(s)) return "";
  const win = platform === "win32", pp = win ? path.win32 : path.posix;
  if (s.startsWith("~/")) s = pp.join(home, s.slice(2));
  else if (win) s = s.replace(/\//g, "\\");
  return pp.isAbsolute(s) ? pp.normalize(s) : "";
}
// What to do with a resolved path: "open" (default app), "folder" (open the folder), "reveal" (show it in the file manager), "parent" (open the nearest
// existing folder above a path that is gone), "none". `st` = {exists, isDir, mode}, `parent` = that nearest existing folder or "". A filesystem or
// drive root as the only parent is "none" (a mistyped /api/users must not open /). Pure.
function openPathPlan(target, st, platform = process.platform, parent = "") {
  if (!st?.exists) return parent && !OPEN_ROOT.test(parent) ? "parent" : "none";
  if (st.isDir) return OPEN_NEVER_DIR.test(target) ? "reveal" : "folder";
  if (OPEN_NEVER.test(target)) return "reveal";
  if (platform !== "win32" && (Number(st.mode) & 0o111) && !OPEN_DOC.test(target)) return "reveal";
  return "open";
}
// The command of an action ({cmd, args}, never a shell string; null for none). Pure.
function openPathCommand(action, target, platform = process.platform) {
  if (platform === "darwin") return action === "reveal" ? { cmd: "open", args: ["-R", target] } : { cmd: "open", args: [target] };
  if (platform === "win32") {
    if (action === "reveal") return { cmd: "explorer.exe", args: [`/select,${target}`] };
    if (action === "open") return { cmd: "powershell.exe", args: ["-NoProfile", "-Command", `Start-Process -LiteralPath '${target.replace(/['‘’‚‛]/g, "$&$&")}'`] };
    return { cmd: "explorer.exe", args: [target] };
  }
  return { cmd: "xdg-open", args: [action === "reveal" ? path.dirname(target) : target] };
}
// Does it: -> {action, ok}. A default-app open that fails falls back to showing the file. Explorer's exit code is not a result (it is 1 on success).
function openPath(raw, platform = process.platform) {
  const target = openPathResolve(raw, platform);
  if (!target) return { action: "none", ok: false };
  let st = { exists: false }, real = target, parent = "";
  try { real = fs.realpathSync(target); const s = fs.statSync(real); st = { exists: true, isDir: s.isDirectory(), mode: s.mode }; } catch {
    for (let d = path.dirname(target); ; d = path.dirname(d)) {
      try { if (fs.statSync(d).isDirectory()) { parent = d; break; } } catch {}
      if (path.dirname(d) === d) break;
    }
  }
  const action = openPathPlan(real, st, platform, parent);
  if (action === "none") return { action, ok: false };
  const { execFileSync } = require("child_process");
  const run = (a, t) => {
    const c = openPathCommand(a, t, platform);
    try { execFileSync(c.cmd, c.args, { timeout: 8000, stdio: "ignore", windowsHide: true }); return true; } catch { return c.cmd === "explorer.exe"; }
  };
  const first = action === "parent" ? "folder" : action;
  const ok = run(first, action === "parent" ? parent : real);
  if (!ok && action === "open") return { action: "reveal", ok: run("reveal", real) };
  return { action, ok };
}
module.exports = { subtOf, isSubThreadName, SUB_THREADS_MAX, SUB_ARCHIVE_DAYS, newestSubs, codexAsk, codexPanel, cxSame, codexAnswerLine, poAskLine, reportCardText, cardParts, reportCard, sayCard, segsHtml, threadList, threadGroup, termAlive, THREAD_IDLE_MS, THREAD_REST_GRACE_MS, threadDoneShown, THREAD_DONE_MAX, threadsSummary, successorOf, reportMd, hcExitNotice, handoffNotice, acctGroups, CHAN_ACCT_FILE, writeChanAccts, readChanAccts, poCardText, githubRepoOf, linkRefsMd, linkRefsHtml, hubRepo, HARNESS_PROMPT, ACT_KINDS, SP_FOLDER_MAX, spFolderText, moveChannelSpace, moveChannelSpaceFile, remoteActOp, readRemoteAct, remoteActPick, phoneActTouched, REACT_SET, REACT_MAX, rxKey, reactToggle, reactMine, reactApplyPhone, reactModel, rxBase, reactWork, WORK_STEP_MAX, workStep, loneEmoji, parseReacts, parsePoReacts, PATH_CODE_LINK, pathSpans, pathUrl, pathFromUrl, linkPathsMd, openPathResolve, openPathPlan, openPathCommand, openPath, ROLES, roleOf, leaderAbove, STEP_MAX, stepLine, stepFromGet, stepTargets, subRunning, elapsedText, subBubble, subSummary, SUB_TASK_MAX, crewRows, taskId, isDoneCard, doneResult, foldRuns, foldLabel, fwdHash, fwdMarks, ROOM_W_MIN, ROOM_W_MAX, ROOM_W_KEY, roomWidth, THREAD_W_MIN, THREAD_MAIN_MIN, THREAD_W_KEY, threadWidth, soloMode, soloTerm, soloRooms, STOP_LOCK_MS, stopBlock, stopLocked, stopKey, stopWorking, hookProved, initial, cutPoint, cutHead, cutTail, wellFormed, CLIP_TEXT_MAX, clipText, bangCommand, shellIntent, SHELL_TIMEOUT_MS, SHELL_OUT_MAX, SHELL_TIMEOUT_NOTE, shellClip, shellBubble, ghAccountLabel, runShell, promptInput, promptParse, DEFAULT_NAMES, setNames, plainNames, loadNames, isAgentName, isHubTerm, isAgentTerm, labelOf, mentionRe, COST_PRICES, COST_BIG_PROMPT, COST_READ_MAX, COST_IDS, COST_CACHE, PO_SESSION_DIR, modelKey, costTokens, costUsd, costFold, costFresh, costRead, subagentFiles, poSessionFile, sessionRecord, writePoSession, readPoSession, modelName, modelBadge, modelOf, readModel, collectModels, seedSessions, SEED_MAX, MODEL_CACHE, transcriptCwd, roomFolder, roomFolders, roomConfigDirs, poCosts, costLabel, costTip, handoffFile, readHandoff, HANDOFF_MAX, RESTART_STEPS, MEDIATOR_RESTART_STEPS, RESTART_WAIT_MS, RESTART_POLL_MS, RESTART_CLEAR_MS, RESTART_MARK, restartBlock, handoffAsk, restartConfirm, restartSteps, restartNoteFresh, restartPoll, restartSendResult, restartTerm, restartSendBlock, restartClearState, restartDraft, RESTART_DRAFT_MS, restartSubmitCheck, restartClearCheck, restartClaudeTerm, restartClaudeBlock, restartClaudeConfirm, restartClaudeLine, MEDIATOR_MODEL, MEDIATOR_EFFORT, claudeAcctDir, CLAUDE_ACCT_ID, ACCOUNT_ENV, restartClaudeSteps, shellSendResult, claudeCwdOk, procKind, AGENT_BIN, RESTART_REC_MS, SEND_PROOF_BACK_MS, USAGE_FILE, USAGE_REFRESH_MS, USAGE_STALE_MS, USAGE_WARN, USAGE_TRACK_W, USAGE_TRACK_H, usageFill, usageLeft, parseUsage, usageTip, usageFileName, USAGE_STORE, USAGE_LOGIN_CACHE, USAGE_ACCTS_MAX, USAGE_STATE_TEXT, usageAccounts, usageLogins, usageSegment, usageSegText, usageAccountsTip, usageDetail, usageClock, usageResetText, usageMoney, usageFoldText, usageWith5h, roomAgentKind, AGENT_USAGE_TITLE, agentUsageCard, agentUsageRows, agentUsageTip, USAGE_DETAIL_ERR, unwrapTags, clipLong, moreLabel, LONG_LINES, LONG_CHARS, mdText, mdColdHtml, tlMemoHas, mdBlocks, MD_ITEM, IMG_TOTAL_MAX, pruneImages, diagAppend, DIAG_MAX, appRoot, imgRel, fitImg, bubbleWidth, imgSize, imageDims, imgDir, sniffExt, saveImage, importImage, clipImage, transcriptImages, pendingImagePids, MAX_IMG_BYTES, imgOk, imgLine, splitImgs, bubbleParts, MAX_IMGS, MAX_FILES, fileLine, FILE_LINE, fileOk, fileName, splitFiles, attachParts, sizeText, fileExt, sanitizeFileName, fileDir, saveFile, importFile, pruneFiles, clipFiles, parseUriList, MAX_FILE_BYTES, FILE_TOTAL_MAX, pinStep, CUT_MS, renderCut, RECOVER_MS, DRAW_BUDGET_MS, CUT_WINDOW_MS, LITE_MIN_MS, LITE_MAX_MS, BUDGET_LITE_MAX_MS, drawCut, overBudget, roomBuildOk, mdBuildOk, MD_COLD_MS, MD_WARM_MAX, MD_WARM_SLICE_MS, cutPlan, liteNow, stepText, stepSpans, PIN_SLACK, JUMP_MIN, jumpShown, INPUT_MAX_LINES, quietNow, ROW_DROP_LOG, ROW_MOVE, ROW_LOG_MS, sizeFollow, TEXT_FLOOR_MAX, textFloor, decisionFoldPlan, dropHeadLine, PO_OTHER, cleanPoId, poId, poProject, poList, poFile, leaderOwner, setChannelRooms, isHubName, directChannels, directRooms, INBOX_FILTERS, inboxFilter, inboxCounts, nextUnread, choosePick, composeChat, parseMention, PILL_BOT, mentionPills, PILL_KINDS, pillRepo, pillRepos, roomLeadKey, roomRepoLeaders, chatPills, enterIntent, needsNewline, strayBreak, imeHold, holdShown, strayHeld, editCore, strayAt, withoutAt, replacedAt, enterPending, atTextEnd, HELD_BREAK_MS, TL_GAP_MS, timeline, groupTimeline, unreadCount, roomUnread, tlMemoKey, tlRetime, seenNext, allReadMarks, CHAT_FILTERS, filterEntries, filterCounts, decisionClosed, waitAnswered, choicePressed, tlKey, tlFollow, atBottom, chatHtml, chatRecord, setChatStatus, mineNote, mineActs, ENTER_TTL_MS, liveStatus, badgeTurn, cleanText, promptTail, promptSame, PROMPT_TIMER, typingNow, workStates, typingLabel, LABEL_BLOCKED, LABEL_WORKING, LABEL_TEAM, LABEL_GRACE, selRangeOf, bubbleCap, chatColW, BUBBLE_SHARE, BUBBLE_SIDE, typingSync, leaderSaid, graceKey, busyAddrs, TYPING_GRACE_MS, statusSig, promptOptions, codexHookReview, promptSig, inputHas, keepWaiting, snapBase, snapStep, SNAP_TTL_MS, tlId, CHAT_KINDS, CHAT_STATUS, dockTarget, decisionOptions, poRecommend, decisionLayout, decisionView, mdPlain, decisionHints, mentionQuery, slashQuery, slashMenu, SLASH_NATIVE, slashNative, TERM_PREVIEW_LINES, TERM_PREVIEW_MS, TERM_STUCK_HINT, termTail, termEscBlock, TERM_WIN_KEY, TERM_WIN_W, TERM_WIN_H, TERM_BAR_PX, TERM_WINDOW_HINT, termWindowSpec, termViewPlan, TERM_AREA_ID, termAreaPresent, slashFront, slashCommands, SLASH_BUILTIN, leaderMenu, chatTarget, parsePoLines, hookLine, readPo, markAnswered, waitingKind, leaderName, rememberNames, liveName, parseBody, toParts, escapeHtml, inlineSegs, linkLabel, linkRef, enrich, parseLines, openAsk, summarize, collect, LEADER_ARCHIVE_DAYS, LEADER_ARCHIVE_DIR, LEADER_ARCHIVE_MAX, newestLineMs, archiveLeaders, archiveOne, restoreLeader, leaveLeader, leftLeaders, wire, wireItem, wireLeader, WIRE_LIMIT, WIRE_IDLE_MS, WIRE_IDLE_KEEP, WIRE_OLD_MS, WIRE_OLD_KEEP, findPo, answerLine, inboxDir, KINDS, pinCall, COST_KRW_RATE, COST_KRW_NOTE, sendFollow, SEND_FOLLOW_MS, settlePick, staleDrafts, PICK_GRACE_MS, DRAFT_GRACE_MS, DRAFT_KEY_MS, draftWiped, chipErase, chipOnly, swapDraft, ROOM_DRAFTS_MAX, draftTyped, draftHeld, draftThreadId, draftThreadKey, draftKept, threadDraftKept, roomDraftKept, draftSpots, ROOM_ARCHIVE_DAYS, sessionBreaks, offRooms, claudeGone, entryLeader, roomLeaders, settleLeader, aliveLeaders, drawStart, drawEnd, leaderEntries, roomWorking, REMOTE_CMD, rcName, remoteCmd, REMOTE_POLLS, REMOTE_POLL_MS, remoteBlock, remoteScreen, remoteNote, codexRemoteNote, SOLO_DIR, soloEnabled, readSolo, setSolo, SOLO_FLAG, soloFile, decisionGroups, groupAnswer, dropChat, REMOTE_DIR, remoteRecFile, termPid, procStart, bridgeState, readRemoteRec, clearRemote, markRemote, checkRemote, remoteRooms, FONT_BASE, FONT_KEY, FONT_MIN, FONT_MAX, fontOverride, fontScale, NOTICE_KINDS, isNotice, noticeText, startCard, startHead, hcSender, HC_REPORT_MS, hcMatch, hcSame, CHAT_DRAFT_FILE, DRAFT_FOCUS_MS, DRAFT_KEEP_MS, chatDraftPath, chatDraftSnap, chatDraftWrite, chatDraftRead, chatDraftPart, DRAFT_PART_STALE_MS, shellRunningText,
  // phone sends: remote/sent.jsonl (read only) and their read-only "me" records
  REMOTE_SENT_DIR, REMOTE_SENT_FILE, REMOTE_SENT_MAX, remoteSentRecord, readRemoteSent, remoteMine, REMOTE_SEEN_FILE, readRemoteSeen, phoneSeen, seenMax, PO_CTX_RE, poQuoteFits, REMOTE_REACT_FILE, REMOTE_REACT_MAX, readRemoteReact,
  // #219 channels (the #219-nav block + channels.json)
  CHANNEL_NAME_MAX, channelName, cleanChannels, migrateChannels, createChannel, channelOfLeader, channelLeaders, inboxAll, spaceMissing, poSpaceId, channelRows, selectedChannel, channelStat, dedupeChannels, CHANNELS_FILE, channelsFile, readChannels, readChannelsState, writeChannels, withChannelsLock, migrateChannelsFile, addChannelFile,
  // #219: edit, delete and archive of a channel
  readMute, writeMute, CHANNEL_DESC_MAX, channelDesc, liveChannels, deletedRooms, keptRooms, updateChannel, channelMenuItems, updateChannelFile,
  // #287: a mediator for a channel with none
  mediatorPlan, mediatorName, mediatorRunArgs, mediatorRunResult, mediatorBlock, MED_WATCH_MS, MED_WATCH_MIN_MS, MED_WATCH_QUIET, MED_NOTE_TRIES, mediatorLabels, mediatorLabelFix, mediatorLabelArgs, mediatorKeepLine, mediatorWatchStep, mediatorNoteAfter,
  // #219: leader threads in a channel
  threadsOf, threadRows, threadSendText, threadCommand, threadsRetime, msgThreads, msgStatus, msgErr, msgReplyTo, poReplyLine, rootRows, rootKeyOf, isAuto, isRaw, rawFold, agentError, setAutoWaits, leaderWait, HUB_ROUTE_MS, RESTATE_MS, restatedSays, restates, restateCard, leadNames, reportWord, hcCopyOf, MSG_CHIP, MSG_ERR_HINT, inboxThreads, inboxRowsOf, inboxMentionsOf, inboxMentions, MENTION_MAX, inboxSearchOf, searchSnipOf, entrySearchText, SEARCH_MAX, dayLabelOf, tlMarks, leaderAlert, LONG_TURN_MS, quickRows, inboxOrder, inboxSplit, INBOX_PAST_MAX, inboxLive, threadSource, threadSourceLine, threadPreview,
  // #219: the opened 완료 card without the repeated 핵심 line
  doneKey, doneParts,
  // #219: a renamed channel's name on every room title
  channelTitle };

if (require.main === module) {
  // `node inbox.cjs`            -> the panel's data (JSON)
  // `node inbox.cjs clipimg`    -> {"path": <saved picture of the clipboard>|null}
  // `node inbox.cjs handoff <po id>` -> {path, exists, ms, size, text} of that PO's handoff note
  // `node inbox.cjs remote-check <po id> <pid>` -> {on, why, url}; `remote-mark <po id> <pid> [url]` / `remote-clear <po id>` -> {ok} (#109)
  // `node inbox.cjs draft-read` -> {rooms, focus} of the saved chat draft (#138); `draft-write <json {rooms, focus}>` saves it (no draft and no focus removes the file); `draft-part <id> <i>/<n> <piece>` saves a long one in pieces (#147)
  // `node inbox.cjs subagents` -> {<terminal id>: [{id, type, state, started, ended}]} the subagents each terminal's session runs or just ran (#160; written by po-hook via subagents.cjs)
  // `node inbox.cjs open-path <path>` -> {action: open|folder|reveal|parent|none, ok}: what a click on a path link in a bubble did (#202)
  // `node inbox.cjs channels-migrate <json rooms>` / `channel-add <name> [space id]` / `channel-edit <id> <json> [seed]` / `channel-del <id> [seed]` / `channel-arch <id> <1|0>` -> channels.json (#219)
  // `node inbox.cjs addimg <f>` -> {"path": <saved copy of the picture file f>|null}
  // `node inbox.cjs addfile <f>` -> {path, name, size} of the saved copy of the (non-picture) file f, or {path: null}; `node inbox.cjs clipfiles` -> {paths: [...]} the files on the clipboard (#179)
  const [cmd, arg] = process.argv.slice(2);
  loadNames(); // every subcommand reads the profile (hub folder, id pattern); a broken one is reported in the data (`profileError`)
  const shown = (p) => { let d = null; try { const buf = fs.readFileSync(p).subarray(0, 65536); d = imgSize(buf); } catch {} return { path: p || null, ...(d ? { w: d[0], h: d[1] } : {}) }; };
  if (cmd === "clipimg") process.stdout.write(JSON.stringify(shown(clipImage())));
  else if (cmd === "shell") runShell(process.argv[4] ?? "", arg).then((r) => process.stdout.write(JSON.stringify({ ...r, text: shellBubble(r) }))).catch(() => process.stdout.write(JSON.stringify({ text: "" })));
  else if (cmd === "cliptext") { const x = clipText(); process.stdout.write(JSON.stringify({ text: typeof x === "string" && x.length <= CLIP_TEXT_MAX ? x : null })); }
  else if (cmd === "chan-accts") { let r = null; try { r = writeChanAccts(inboxDir(), JSON.parse(arg)); } catch {} process.stdout.write(JSON.stringify({ ok: Boolean(r) })); }
  else if (cmd === "diag") { try { diagAppend(JSON.parse(arg)); } catch {} process.stdout.write("{}"); }
  else if (cmd === "draft-read") { let r = null; try { r = chatDraftRead(); } catch {} process.stdout.write(JSON.stringify(r ?? { rooms: {}, focus: false })); }
  else if (cmd === "draft-write") { let r = "none"; try { const j = JSON.parse(arg); r = chatDraftWrite(chatDraftSnap(Object.entries(j?.rooms ?? {}), j?.focus === true)); } catch {} process.stdout.write(JSON.stringify({ r })); }
  else if (cmd === "draft-part") { let r = "failed"; try { const [i, n] = String(process.argv[4]).split("/").map(Number); r = chatDraftPart(arg, i, n, process.argv[5]); } catch { r = "failed"; } process.stdout.write(JSON.stringify({ r })); }
  else if (cmd === "po-me") { let me = []; try { const f = poFile(inboxDir(), arg); if (f) me = parsePoLines(readTail(f)).filter((x) => x.me).slice(-20).map((x) => ({ ms: x.ms, text: x.text })); } catch {} process.stdout.write(JSON.stringify(me)); }
  else if (cmd === "solo-me") { let me = []; try { const f = soloFile(inboxDir(), arg); if (f) me = parsePoLines(readTail(f)).filter((x) => x.me).slice(-20).map((x) => ({ ms: x.ms, text: x.text })); } catch {} process.stdout.write(JSON.stringify(me)); } // a solo terminal's "me" records (what its hook saw submitted)
  else if (cmd === "solo-on") { let on = false, error = ""; try { on = setSolo(inboxDir(), true); } catch (e) { error = String(e?.message ?? e).slice(0, 120); } process.stdout.write(JSON.stringify({ on, error })); } // the same flag as `install.cjs hook --solo`
  else if (cmd === "mute") { let mute = null; try { mute = writeMute(inboxDir(), arg, process.argv[4], process.argv[5] === "1"); } catch {} process.stdout.write(JSON.stringify(mute ? { mute } : { error: "알림 설정을 저장하지 못했습니다." })); } // #324
  else if (cmd === "handoff") process.stdout.write(JSON.stringify(readHandoff(inboxDir(), arg)));
  else if (cmd === "remote-check") { let r = { on: false, why: "error", url: "" }; try { r = checkRemote(inboxDir(), arg, Number(process.argv[4])); } catch {} process.stdout.write(JSON.stringify(r)); }
  else if (cmd === "remote-mark") { let ok = false; try { ok = markRemote(inboxDir(), arg, Number(process.argv[4]), { url: process.argv[5] ?? "" }); } catch {} process.stdout.write(JSON.stringify({ ok })); }
  else if (cmd === "remote-clear") { let ok = false; try { ok = clearRemote(inboxDir(), arg); } catch {} process.stdout.write(JSON.stringify({ ok })); }
  else if (cmd === "addimg") process.stdout.write(JSON.stringify(shown(importImage(arg))));
  else if (cmd === "addfile") { const p = importFile(arg); let size = 0; try { size = fs.statSync(p).size; } catch {} process.stdout.write(JSON.stringify(p ? { path: p, name: fileName(p), size } : { path: null })); } // #179: a copy of the (non-picture) file f in data/inbox/file/
  else if (cmd === "clipfiles") process.stdout.write(JSON.stringify({ paths: clipFiles() })); // #179: the files on the clipboard (absolute paths)
  else if (cmd === "seed-sessions") { let r = { seeded: 0, checked: 0 }; try { const { execFileSync } = require("child_process"); r = seedSessions(inboxDir(), (args) => { try { return { code: 0, stdout: execFileSync("hc", args, { timeout: 5000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, maxBuffer: 1 << 20 }).toString("utf8") }; } catch { return { code: 1, stdout: "" }; } }); } catch {} process.stdout.write(JSON.stringify(r)); } // #200: {seeded, checked}: session records for open sessions the hook has not seen yet
  else if (cmd === "open-path") { let r = { action: "none", ok: false }; try { r = openPath(arg); } catch {} process.stdout.write(JSON.stringify(r)); } // #202: opens the file or folder a path link names, never runs it: {action, ok}
  else if (cmd === "slashcmds") { let r = []; try { r = slashCommands(arg, process.argv[4] ?? ""); } catch {} process.stdout.write(JSON.stringify(r)); } // #212: the "/" menu list [{name, desc, src}] for the account folder (arg, "" = default) and project folder
  else if (cmd === "room-cfg") process.stdout.write(JSON.stringify(roomConfigDirs(inboxDir())));
  else if (cmd === "room-folders") process.stdout.write(JSON.stringify(roomFolders(inboxDir()))); // #192: {po id: folder of its last session}
  else if (cmd === "subagents") { let r = {}; try { r = require("./subagents.cjs").readAll(inboxDir()); } catch {} process.stdout.write(JSON.stringify(r)); } // {<terminal id>: [{id, type, state, started, ended}]} (#160)
  else if (cmd === "channels-migrate") { let r = { channels: readChannels(), changed: false, ok: false }; try { r = migrateChannelsFile(inboxDir(), JSON.parse(arg)); } catch {} process.stdout.write(JSON.stringify(r)); } // #219: add a channel for each PO room [{id, name, space}] that has none -> {channels, changed, ok}
  else if (cmd === "channel-add") { let r = { channels: readChannels(), error: "채널을 만들지 못했습니다." }; try { r = addChannelFile(inboxDir(), { name: arg, space: process.argv[4] ?? "", account: process.argv[5] ?? "" }); } catch {} process.stdout.write(JSON.stringify(r)); } // #219: `channel-add <name> [space id] [account]` -> {channels, channel} or {channels, error}
  else if (cmd === "channel-space") { let r = { channels: readChannels(), moved: [], error: "채널을 옮기지 못했습니다." }; try { r = moveChannelSpaceFile(inboxDir(), arg, process.argv[4] ?? ""); } catch {} process.stdout.write(JSON.stringify(r)); } // #362: `channel-space <from space id> <to space id>` -> {channels, moved} or {channels, moved, error}
  else if (cmd === "channel-edit") { let r = { channels: readChannels(), error: "채널을 고치지 못했습니다." }; try { r = updateChannelFile(inboxDir(), arg, JSON.parse(process.argv[4]), process.argv[5] ? JSON.parse(process.argv[5]) : null); } catch {} process.stdout.write(JSON.stringify(r)); } // #219: `channel-edit <id> <json {name?, desc?, po? (#287: binds a started mediator)}> [json {name, po, space}]` (the last: a room's plain row not in the file yet) -> {channels, channel} or {channels, error}
  else if (cmd === "channel-del") { let r = { channels: readChannels(), error: "채널을 지우지 못했습니다." }; try { r = updateChannelFile(inboxDir(), arg, { deleted: true }, process.argv[4] ? JSON.parse(process.argv[4]) : null); } catch {} process.stdout.write(JSON.stringify(r)); } // #219: `channel-del <id> [seed json]`: no PO = removed, with a PO = a tombstone (the migration skips it)
  else if (cmd === "leader-archive") { let r = { moved: [], kept: 0 }; try { r = archiveLeaders(inboxDir(), { live: JSON.parse(arg || "[]") }); } catch {} process.stdout.write(JSON.stringify(r)); } // #308: `leader-archive <json [live leader names]>` -> {moved, kept}
  else if (cmd === "leader-leave") { let r = { ok: false }; try { r = leaveLeader(inboxDir(), arg); } catch (e) { r = { ok: false, error: String(e?.message ?? e).slice(0, 120) }; } process.stdout.write(JSON.stringify(r)); } // #421: `leader-leave <leader name>`
  else if (cmd === "leader-restore") { let r = { ok: false }; try { r = restoreLeader(inboxDir(), arg); } catch (e) { r = { ok: false, error: String(e?.message ?? e).slice(0, 120) }; } process.stdout.write(JSON.stringify(r)); } // #308: `leader-restore <leader name>`
  else if (cmd === "channel-arch") { let r = { channels: readChannels(), error: "채널을 옮기지 못했습니다." }; try { r = updateChannelFile(inboxDir(), arg, { archived: process.argv[4] === "1" }); } catch {} process.stdout.write(JSON.stringify(r)); } // #219: `channel-arch <id> <1|0>`: a channel with no PO into / out of the 보관함
  else process.stdout.write(wire(collect())); // #226: the bounded form (wire), never past WIRE_LIMIT
}
