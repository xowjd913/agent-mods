// Pure chat logic of the phone app (no DOM), shared with the tests in remote/test.

// Which of the person's lines each 코디네이터 reply answers, like the desk (inbox.cjs timeline, #259 / #264). The PO hook writes {me, pid} when a prompt
// arrives and {say, pid} when the turn ends; a prompt typed while a turn runs gets the running turn's pid, and its answer comes later under a new pid
// with no `me` line. So a say with pid P answers the oldest unanswered `me` of P, else the oldest unanswered `me` of a pid that already had its say.
// A leader's <hc> line waits in the same queue but is never the person's: the say answering it gets hcFrom = that leader.
// -> { ans: Map(say rec -> me rec), hcFrom: Map(say rec -> leader name) }
export function pairSays(hub) {
  const ans = new Map(), hcFrom = new Map(), waiting = [], said = new Set();
  for (const r of hub) {
    if (r.kind === "me") { waiting.push(r); continue; }
    if (r.kind !== "say" || !r.pid) continue;
    let i = waiting.findIndex((m) => m.pid === r.pid);
    const direct = i >= 0;
    if (!direct) i = waiting.findIndex((m) => m.pid && said.has(m.pid) && m.at <= r.at);
    said.add(r.pid);
    if (i < 0) continue;
    const [m] = waiting.splice(i, 1);
    if (direct) for (let j = waiting.length - 1; j >= 0; j--) if (waiting[j].pid !== r.pid && waiting[j].at < m.at) waiting.splice(j, 1);
    if (m.hc) hcFrom.set(r, m.hc); else ans.set(r, m);
  }
  return { ans, hcFrom };
}
// #496 an answer draws right under the line it answers only when none of the person's later lines came before it; else at its own time, in the desk's order.
// later: the person's own channel lines (hub records and this phone's pending sends), each {at}.
export const answerInline = (line, say, later) => !later.some((x) => x !== line && x.at > line.at && x.at < say.at);

// ---- #324 the 코디네이터 bubble threads (the desk's #322) ---------------------------------------------------------------------------------
// A reply in a 코디네이터 bubble's thread reaches the hub with the desk's English context line (inbox.cjs poReplyLine) in front of the person's words:
// `[Reply in the thread of your earlier message: "<the bubble's first 160 characters, whitespace folded>…"]`. The line tells which bubble it answers.
export const PO_CTX_RE = /^\[Reply in the thread of your earlier message: "([^\n]*)"\]\n/;
export const foldWs = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export function poCtx(body) {
  const s = String(body ?? ""), m = s.match(PO_CTX_RE);
  return m ? { quote: m[1], text: s.slice(m[0].length) } : null;
}
// #471 the desk's unwrapTags (inbox.cjs): the <hc ...> / <pasted_content ...> wrapper (also <\pasted_content ...>) around a hook-recorded line.
const WRAP_OPEN = /^[ \t]*<[\\/]{0,2}(?:hc|pasted_content)\b[^<>\n]*>[ \t]*/gim;
const WRAP_CLOSE = /(?<![ \t])[ \t]*<\\?\/(?:hc|pasted_content)\b[^<>\n]*>[ \t]*$/gim;
export function unwrapTags(text) {
  const t = String(text ?? "");
  if (!t.includes("<")) return t;
  return t.replace(/\r\n?/g, "\n").replace(WRAP_OPEN, "").replace(WRAP_CLOSE, "").replace(/\n{3,}/g, "\n\n").trim();
}
export const stripPoCtx = (body) => poCtx(body)?.text ?? String(body ?? "");
export const ATTACH_RE = /^\[(image|file): (.+?) — open it with the Read tool\]$/;
// the words of a line without its attachment lines (and #324 without a thread reply's context line)
export const stripAttach = (t) => stripPoCtx(t).split("\n").filter((l) => !ATTACH_RE.test(l.trim())).join("\n").trim();
// #471 the hub's own copy of a message this phone sent: blanks folded, since unwrapTags squeezes runs of empty lines
export const mineSame = (body, text) => foldWs(stripAttach(body)) === foldWs(text);
// #368 the desk's answer line as it reaches the hub terminal (inbox.cjs answerLine): `Panel answer (verify) for lead-x: "확인 완료". Target: <link>`, the
// template coming from the bridge (meta.answerLine; this default is the bridge's own). Read it back with the same template. A `{… {link} …}` group of the
// template is optional. Only the first line is the wrapper; the lines after it (attachment lines) stay with the text.
// -> { kind, agent, text, link } or null (not such a line)
export const ANSWER_LINE = 'Panel answer ({kind}) for {agent}: "{text}".{ Target: {link}}';
const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function answerParse(tpl, body) {
  const lines = String(body ?? "").trim().split("\n"), first = lines.shift().trim(), rest = lines.join("\n").trim();
  const order = [], parts = String(typeof tpl === "string" && tpl ? tpl : ANSWER_LINE).split(/\{([^{}]*)\{link\}([^{}]*)\}|\{(kind|agent|text|link)\}/);
  const cap = { kind: "([A-Za-z_-]+)", agent: "([A-Za-z0-9._-]+)", text: "(.+?)", link: "(\\S+)" };
  let src = "";
  for (let i = 0; i < parts.length; i += 4) { // literal, then (before, after) of an optional link group or one placeholder
    src += reEsc(parts[i]);
    if (i + 1 >= parts.length) break;
    if (parts[i + 3]) { src += cap[parts[i + 3]]; order.push(parts[i + 3]); } else { src += `(?:${reEsc(parts[i + 1])}${cap.link}${reEsc(parts[i + 2])})?`; order.push("link"); }
  }
  const m = new RegExp(`^${src}$`).exec(first);
  if (!m) return null;
  const v = {};
  order.forEach((k, i) => { v[k] = m[i + 1] ?? ""; });
  if (!v.text || !v.agent || !v.kind) return null;
  return { kind: v.kind, agent: v.agent, text: rest ? `${v.text}\n${rest}` : v.text, link: v.link ?? "" };
}
// #483 a hub `me` line that is the desk's answer line (also inside a <pasted_content> wrapper, and behind a thread context line): the person's words only.
// -> { agent, kind, body } with the wrapper gone and any context line kept (thread placing reads it), or null (an ordinary line)
export function relayLine(tpl, body) {
  const s = unwrapTags(body), c = poCtx(s), a = answerParse(tpl, c ? c.text : s);
  return a ? { agent: a.agent, kind: a.kind, body: c ? s.slice(0, s.length - c.text.length) + a.text : a.text } : null;
}
// #368 #483 does the person's own bubble for `name` (a phone send in `mine` {key:"ag:<name>", at, text}, a desk send in `deskmine` {to, ms, text}) already carry this
// answer text (an attachment line aside)? `at`: when the hub wrote it; the bubble may be up to 60 s after it or 11 min before it.
export function ownAnswerIn(mine, deskmine, name, text, at) {
  const t = foldWs(stripAttach(text)), near = (ms) => at >= ms - 60e3 && at - ms <= 11 * 60e3, same = (x) => foldWs(stripAttach(x ?? "")) === t;
  return (mine ?? []).some((m) => m.key === `ag:${name}` && near(m.at) && same(m.text)) || (deskmine ?? []).some((x) => x.to === name && near(x.ms) && same(x.text));
}
// the hub's copy of an answer's relay line (r.relay, set by the phone) when that answer already shows as the person's own bubble
export const relayDupIn = (r, mine, deskmine) => r.kind === "me" && !r.hc && Boolean(r.relay) && ownAnswerIn(mine, deskmine, r.relay, r.body, r.at);
// Does a context line's quote stand for this bubble? The whole text, or its first 160 characters and "…".
export function quoteFits(quote, body) {
  const q = foldWs(quote), k = foldWs(body);
  if (!q) return false;
  return k === q || (q.endsWith("…") && q.length > 1 && k.startsWith(q.slice(0, -1)));
}
// A thread's id: the root bubble's time and turn (stable across renders and reloads).
export const poRootId = (r) => `${r.at}|${r.pid ?? ""}`;
// Like the desk: every 코디네이터 line that answers none of the person's lines (not in placed) starts its own thread. A `me` line (not a leader's <hc>)
// whose context line quotes such a bubble belongs to the newest one at or before it. -> { of: Map(me -> root say), byRoot: Map(root say -> [me]) }
export function poThreads(hub, placed = new Set()) {
  const roots = hub.filter((r) => r.kind === "say" && !placed.has(r)), of = new Map(), byRoot = new Map();
  for (const r of hub) {
    if (r.kind !== "me" || r.hc) continue;
    const c = poCtx(r.body);
    if (!c) continue;
    let root = null;
    for (const s of roots) if (s.at <= r.at && quoteFits(c.quote, s.body) && (!root || s.at >= root.at)) root = s;
    if (!root) continue;
    of.set(r, root);
    (byRoot.get(root) ?? byRoot.set(root, []).get(root)).push(r);
  }
  return { of, byRoot };
}

// ---- who is working, and the emoji under the person's messages (desk chat mode: #226 status, #237 reactions) -------------------------------
// live = the bridge's {t:"live"} map: {"po:<hub>" | <leader>: {s, crew?, p?, e?, m?}} (bridge.cjs liveState).
// A leader starts its report and reply text with its English tag "[lead-...]"; the row already shows its name, so the tag goes (a Markdown link "[text](url)" stays).
export const untag = (body) => String(body ?? "").replace(/^\s*\[[^\]\n]+\](?!\()[ \t]*\n?/, "");
export const isBusy = (s) => s === "working" || s === "blocked";
// The words of a working row, like the desk's typingLabel: 승인 대기 (blocked anywhere) > 작업 중 (itself) > 팀원 작업 중 (a terminal under it). "" = not working.
export function workLabel(t) {
  if (!t) return "";
  if (t.s === "blocked" || t.crew === "blocked") return "승인 대기";
  if (t.s === "working") return "작업 중";
  if (t.crew === "working") return "팀원 작업 중";
  return "";
}
// What a working terminal says it does, like the desk's workStep: its first line, cut to 40, only when it is Korean (English status lines are tool noise).
export function stepLine(m) {
  const l = String(m ?? "").split("\n")[0].trim();
  return /[가-힣]/.test(l) ? (l.length > 40 ? `${l.slice(0, 40)}…` : l) : "";
}
// The grey line about a working terminal's running subagents, like the desk's subSummary: "서브 3개: 가 · 나 외 1개"; "" when none runs.
// #289: an "@<leader>" in a channel line sends it straight to that leader's terminal, like the desk's parseMention + chatTarget (one leader
// per line). `known`: the hc names the phone knows. -> null (no known leader named), {agent}, or {many: [names]}.
export const MENTION_RE = /(^|\s)@([A-Za-z0-9_-]+)(?=$|[^A-Za-z0-9_-])/g;
export function mentionOf(text, known) {
  const set = new Set(known ?? []), names = [];
  for (const m of String(text ?? "").matchAll(MENTION_RE)) if (set.has(m[2]) && !names.includes(m[2])) names.push(m[2]);
  return !names.length ? null : names.length > 1 ? { many: names } : { agent: names[0] };
}
// The "@word" being typed just before the caret, for the leader menu: {q, at} (at = index of "@") or null.
export function mentionAt(text, caret) {
  const m = /(^|\s)@([A-Za-z0-9_-]*)$/.exec(String(text ?? "").slice(0, caret));
  return m ? { q: m[2], at: m.index + m[1].length } : null;
}
export function subLine(t) {
  const names = Array.isArray(t?.u) ? t.u.map(String).filter(Boolean) : [], n = Math.max(Number(t?.uc) || 0, names.length);
  return n ? `서브 ${n}개: ${names.join(" · ")}${n > names.length ? ` 외 ${n - names.length}개` : ""}` : "";
}
// msgs: the person's delivered messages, one entry per (message, who it went to): {id, at, actor, pid?} (id: any object; one id may go to several actors).
// reacts: [{actor, at, emoji, op: "add"|"clear", pid?}]. A reaction with a pid (the mediator's) lands on the message with that pid; a leader's on its newest
// message sent at most 1 s after it. "clear" takes that actor's emoji off the message. lastReply: {actor: ms of its newest line}.
// Automatic emoji, like the desk's rxBase: on the newest message to each actor that it has not answered or reacted to, once a turn began after it:
// 👀 while that turn runs (the live status wins: an interrupted turn writes no stop), ✅ once it ended.
// -> { chips: Map(id -> [{emoji, count, auto?}]), work: Map(id -> [actor]) }  (work: actors whose 👀 is on that message)
export function reactModel(msgs, reacts, lastReply = {}, live = {}) {
  const byActor = new Map();
  for (const m of msgs) (byActor.get(m.actor) ?? byActor.set(m.actor, []).get(m.actor)).push(m);
  for (const l of byActor.values()) l.sort((a, b) => a.at - b.at);
  const marks = new Map(), touched = new Map(); // id -> Map(actor -> Set(emoji)); id -> Set(actor) that reacted or cleared
  const target = (r) => {
    const l = byActor.get(r.actor) ?? [];
    if (r.pid) return l.find((m) => m.pid === r.pid) ?? null;
    let t = null; for (const m of l) if (m.at <= r.at + 1000) t = m;
    return t;
  };
  for (const r of [...reacts].sort((a, b) => a.at - b.at)) {
    const m = target(r); if (!m) continue;
    (touched.get(m.id) ?? touched.set(m.id, new Set()).get(m.id)).add(r.actor);
    const per = marks.get(m.id) ?? marks.set(m.id, new Map()).get(m.id);
    if (r.op === "clear") per.delete(r.actor);
    else if (r.emoji) (per.get(r.actor) ?? per.set(r.actor, new Set()).get(r.actor)).add(r.emoji);
  }
  const auto = new Map(), work = new Map();
  for (const [actor, l] of byActor) {
    const m = l.at(-1), t = live[actor];
    if (!t || !(Number(t.p) >= m.at - 1000) || (lastReply[actor] ?? 0) > m.at || touched.get(m.id)?.has(actor)) continue;
    const open = t.s ? isBusy(t.s) : Number(t.p) > Number(t.e || 0);
    (auto.get(m.id) ?? auto.set(m.id, []).get(m.id)).push(open ? "👀" : "✅");
    if (open) (work.get(m.id) ?? work.set(m.id, []).get(m.id)).push(actor);
  }
  const chips = new Map();
  for (const id of new Set([...auto.keys(), ...marks.keys()])) {
    const out = [], add = (emoji, isAuto) => { const c = out.find((x) => x.emoji === emoji && Boolean(x.auto) === isAuto); if (c) c.count++; else out.push({ emoji, count: 1, ...(isAuto ? { auto: true } : {}) }); };
    for (const e of auto.get(id) ?? []) add(e, true);
    for (const set of marks.get(id)?.values() ?? []) for (const e of set) add(e, false);
    if (out.length) chips.set(id, out);
  }
  return { chips, work };
}

// ---- desk conversation-mode display helpers, ported from herdr/mods/inbox/inbox.cjs (the parity tests in remote/test keep them identical) ----

// Never cut between the two halves of a surrogate pair (inbox.cjs cutPoint / cutHead).
const cutPoint = (s, n) => {
  const a = s.charCodeAt(n - 1), b = s.charCodeAt(n);
  return n > 0 && n < s.length && a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff ? n - 1 : n;
};
const cutHead = (v, n) => { const s = String(v ?? ""); return s.slice(0, cutPoint(s, Math.max(0, n))); };

// 코디네이터 추천 (#157): "추천"/"권장"/"recommend" mark a pick unless negated; an "N안: ..." line is an offered option.
export const REC_MARK = /추천|권장|recommend/i;
export const REC_NEG = /비\s*추천|비\s*권장|(?:추천|권장)\s*(?:하지\s*(?:않|말)|안\s*함|드리지\s*않|할\s*수\s*없)|(?:not|n['’]t|never)\s+(?:be\s+)?recommend|un-?recommend/i;
export const OPT_LINE = /^\s*(?:[-*]\s*)?(?:\*\*)?([1-3])안(?:\*\*)?\s*(?:[(（\[［]([^)）\]］\n]{0,24})[)）\]］])?\s*(?:\*\*)?\s*[:：)]\s*(\S.*)$/;
export const recMarked = (txt) => REC_MARK.test(String(txt ?? "")) && !REC_NEG.test(String(txt ?? ""));
// The option the mediator recommends, read from its own lines after the report (entries: {who: "po", ms, text, to?, about?}). -> 1..3 | 0
export function poRecommend(entries, leader, ms, options, only = false) {
  const offered = new Set(options ?? []);
  const rows = (entries ?? []).filter((e) => e?.who === "po" && Number(e.ms) > Number(ms) && (e.to ? e.to === leader : e.about ? e.about === leader : only));
  for (const e of rows.sort((x, y) => y.ms - x.ms)) {
    const text = String(e.text ?? "");
    if (text.split(/\r?\n/).filter((l) => OPT_LINE.test(l)).length > 1) continue; // the mediator passing the leader's options on, not its own pick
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
    if (neg) return 0; // the newest word is a retraction
  }
  return 0;
}

// 답 buttons (#62): a decision report without "N안:" lines offers its "추천: ..." / "답: ..." lines, and the quoted answers after "답:" as buttons.
// -> { lines: ["추천: ...", "답: ..."], answers: ["둘 다 진행", ...], recommended: "<answer the 추천 text names>" | "" }
export function decisionHints(body) {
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

// One-line notices (#87): start / done / resume / stop reports that wait for nothing are drawn as "<name> · <kind> · <headline>".
export const NOTICE_KINDS = new Set(["start", "done", "resume", "stop"]);
export const isNotice = (e) => String(e?.who ?? "").startsWith("l:") && Boolean(e.it) && NOTICE_KINDS.has(e.it.kind) && !e.waiting && !e.wait;
const noticeLine = (s) => String(s ?? "").replace(/^\s*\[[^\]]*\]\s*/, "").replace(/\s+/g, " ").trim();
const noticePlain = (l) => {
  let s = String(l ?? "").replace(/\s+/g, " ").trim();
  if (s.startsWith("```")) return "";
  for (let p = null; p !== s;) { p = s; s = s.replace(/^(?:#{1,6}(?=\s|$)|>+(?=\s|$)|[-*+](?=\s|$)|\d{1,3}[.)](?=\s|$)|-{3,}$|\*{3,}$|_{3,}$)\s*/, ""); }
  return s.replace(/\*\*(\S|\S.*?\S)\*\*/g, "$1").replace(/`(\S|\S[^`]*?\S)`/g, "$1").replace(/\s+/g, " ").trim();
};
export const noticeText = (name, kind, it) => {
  let head = noticeLine(it?.head || it?.lead || it?.title);
  if (!head || head === kind) head = kind === "시작" ? startHead(it?.body) : String(it?.body ?? "").replace(/\r/g, "").split("\n").map(noticePlain).find(Boolean) ?? "";
  return [name, kind, head].filter(Boolean).join(" · ");
};
// #378: a 시작 prompt opens with a "요약:" block (a Korean one-liner, then its non-blank lines) right after the "# Task" heading. -> {title, rest, more}:
// with the block, the card shows it and the prompt is `more` (folded); without, `head` (first plain line, `english` when it has no Hangul) and up to two plain lines in `rest` show, `more` says whether anything is cut.
const START_BLOCK_LINES = 8, START_PREVIEW_LINES = 3, START_PREVIEW_CHARS = 140;
export const startCard = (body) => {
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
export const startHead = (body) => { const c = startCard(body); return c.title || (c.head && c.english ? `${c.head} (영어 원문)` : c.head); };

// Run folds: 2+ neighbouring notices become one {who: "fold", key, n (완료), m (others), open, count} row; a leader's newest row and newest 완료 stay.
// entries: [{key, who: "l:<name>" | ..., leader, ms, it: {kind}, waiting?, wait?}]
export const isDoneCard = (e) => isNotice(e) && e.it.kind === "done";
export function foldRuns(entries, open = () => false, keep = () => false) {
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
export const foldLabel = (n, m) => [n > 0 ? `작업 ${n}개` : "", m > 0 ? `중간 메시지 ${m}개` : ""].filter(Boolean).join(" · ");

// Pills (#226 / #304): "@lead-x" -> "`🤖 <shown name>`" (known names only), #123 -> its issue link, a commit sha -> code (linked when the repo is known),
// branches / paths / versions / terminal ids -> code. Pure Markdown in, Markdown out, like the desk.
const AGENT_AT = /(^|\s)@(here|(?:[A-Za-z0-9_-]+))(?=$|[\s.,!?:;)])/g;
export const PILL_BOT = "🤖";
export const pillLabel = (label, name) => { let t = ""; try { t = typeof label === "function" ? String(label(name) ?? "") : ""; } catch {} t = t.replace(/[`\r\n]+/g, " ").replace(/\s+/g, " ").trim(); return t || name; };
export function mentionPills(src, names = [], label) {
  const s = String(src ?? "");
  const known = new Set([...(names ?? [])].map((n) => String(n ?? "")).filter(Boolean));
  if (!known.size || !s.includes("@")) return s;
  let fence = false;
  return s.split("\n").map((line) => {
    if (/^\s*(?:```|~~~)/.test(line)) { fence = !fence; return line; }
    if (fence || !line.includes("@")) return line;
    const parts = line.split(/(`+[^`]*`+)/);
    if (parts.some((p, i) => i % 2 === 0 && p.includes("`"))) return line;
    return parts.map((p, i) => (i % 2 ? p : p.replace(new RegExp(AGENT_AT.source, "g"), (m, pre, name) => (known.has(name) ? `${pre}\`${PILL_BOT} ${pillLabel(label, name)}\`` : m)))).join("");
  }).join("\n");
}
export const PILL_KEEP = /(`+[^`\n]*?`+|\[[^\]\n]{0,300}\]\([^)\n]{0,2000}\)|<https?:\/\/[^>\s]{0,2000}>|https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/;
export const PILL_SHA = /^(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}$/;
export const PILL_BRANCH = /^(?:feature|feat|fix|hotfix|bugfix|release|chore|docs|refactor)\/[A-Za-z0-9._/-]*[A-Za-z0-9_]$/;
export const PILL_VERSION = /^v\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
export const PILL_TERM = /^t\d[a-z]{2}$/;
export function pillRepo(links) {
  const n = new Map();
  for (const l of links ?? []) { const m = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\//i.exec(String(l ?? "")); if (m) n.set(m[1], (n.get(m[1]) ?? 0) + 1); }
  let best = "", hi = 0;
  for (const [k, c] of n) if (c > hi) { best = k; hi = c; }
  return best;
}
export function pillRepos(links) {
  const out = [];
  for (const l of links ?? []) { const m = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\//i.exec(String(l ?? "")); if (m && !out.includes(m[1])) out.push(m[1]); }
  return out;
}
let pillWord = null; // the word regex for the last `known` list (it only changes with the roster)
export function chatPills(md, { names = [], repo = "", repos = [], label } = {}) {
  const src = String(md ?? "");
  const known = [...new Set((names ?? []).map((x) => String(x ?? "")).filter((x) => /^[\w.-]{2,}$/.test(x)))].sort((a, b) => b.length - a.length);
  const rp = /^[\w.-]+\/[\w.-]+$/.test(String(repo ?? "")) ? String(repo) : "";
  const byName = new Map([...(repos ?? []), rp].map((x) => String(x ?? "")).filter((x) => /^[\w.-]+\/[\w.-]+$/.test(x)).map((x) => [x.split("/")[1].toLowerCase(), x]));
  const kindOf = (w) => (PILL_SHA.test(w) ? "sha" : PILL_BRANCH.test(w) ? "branch" : PILL_VERSION.test(w) ? "version" : PILL_TERM.test(w) ? "term" : "");
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sig = known.join("|");
  if (!pillWord || pillWord.sig !== sig) pillWord = { sig, re: new RegExp(`(?<![\\w#&/@.~-])(?:(?<ref>(?:[\\w.-]{1,100}\\/)?[\\w.-]{0,100}[A-Za-z][\\w.-]{0,100})#(?<refn>\\d{1,6})(?!\\w)|#(?<issue>\\d{1,6})(?!\\w)|(?<path>(?:[\\w.-]{1,100}\\/){1,40}[\\w-][\\w.-]{0,100}\\.[A-Za-z]{1,6}(?::\\d{1,7}){0,2})(?![\\w/-])|(?<branch>(?:feature|feat|fix|hotfix|bugfix|release|chore|docs|refactor)\\/[A-Za-z0-9._/-]*[A-Za-z0-9_])(?![\\w/-])|(?<version>v\\d+\\.\\d+(?:\\.\\d+)?(?:-[0-9A-Za-z]+(?:\\.[0-9A-Za-z]+)*)?)(?![\\w.-]*\\w)|(?<sha>[0-9a-f]{7,40})(?![\\w-])|(?<term>t\\d[a-z]{2})(?![\\w-])${known.length ? `|(?<mention>${known.map(esc).join("|")})(?![\\w-])` : ""})`, "g") };
  const word = pillWord.re;
  const spans = [];
  let out = "", fence = false, found = 0;
  const put = (text, kind, from = 0, len = text.length) => { if (kind) spans.push({ start: out.length + from, end: out.length + from + len, kind }); out += text; };
  src.split("\n").forEach((line, li) => {
    if (li) out += "\n";
    if (/^\s*(?:```|~~~)/.test(line)) { fence = !fence; out += line; return; }
    if (fence) { out += line; return; }
    const segs = line.split(PILL_KEEP);
    if (segs.some((p, i) => i % 2 === 0 && p.includes("`"))) { out += line; return; }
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
        return put(seg, "");
      }
      let at = 0;
      word.lastIndex = 0;
      for (const m of seg.matchAll(word)) {
        if (++found > 500) break; // a paste of thousands of #N makes thousands of links: the rest stays plain
        out += seg.slice(at, m.index);
        at = m.index + m[0].length;
        const g = m.groups;
        if (g.ref) { const full = g.ref.includes("/") ? g.ref : byName.get(g.ref.toLowerCase()); if (full) put(`[${m[0]}](https://github.com/${full}/issues/${g.refn})`, "issue", 1, m[0].length); else out += m[0]; }
        else if (g.issue) { if (rp) put(`[${m[0]}](https://github.com/${rp}/issues/${g.issue})`, "issue", 1, m[0].length); else put(m[0], "issue"); }
        else if (g.sha) { if (PILL_SHA.test(g.sha)) put(rp ? `[\`${g.sha}\`](https://github.com/${rp}/commit/${g.sha})` : `\`${g.sha}\``, "sha", rp ? 2 : 1, g.sha.length); else out += m[0]; }
        else if (g.mention) { const lb = pillLabel(label, m[0]); put(`\`${PILL_BOT} ${lb}\``, "mention", 1 + PILL_BOT.length + 1, lb.length); }
        else put(`\`${m[0]}\``, g.path ? "path" : g.branch ? "branch" : g.version ? "version" : "term", 1, m[0].length);
      }
      out += seg.slice(at);
    });
  });
  return { s: out, spans };
}

// ---- the desk's conversation-mode controls (#289): what the phone keeps of the bridge's answers ------------------------------
// Every field is checked here (type, length, count) before the UI draws it with textContent.
const str = (s, n) => (typeof s === "string" ? s.slice(0, n) : "");
export const SCREEN_MAX = 60, SCREEN_LINE_MAX = 300;
const lines = (a, n = SCREEN_MAX, w = SCREEN_LINE_MAX) => (Array.isArray(a) ? a.slice(-n).map((l) => str(l, w)) : []);
// {t:"screen"} -> {ok, msg, lines, who, status}
export function cleanScreen(m) {
  return { ok: m?.ok === true, msg: str(m?.msg, 200), lines: lines(m?.lines), who: str(m?.who, 60), status: str(m?.status, 20) };
}
// {t:"prompt"} -> {ok, off, msg, lines, options [{key "1".."8", label, on}], head, tabs, sig}: the desk's question panel
export const PROMPT_KEYS = /^([1-8]|enter|esc|left|right)$/;
export function cleanPrompt(m) {
  const options = (Array.isArray(m?.options) ? m.options : []).filter((o) => o && /^[1-8]$/.test(String(o.key))).slice(0, 8)
    .map((o) => ({ key: String(o.key), label: str(o.label, 80), on: o.on === true }));
  return { ok: m?.ok === true, off: m?.off === true, msg: str(m?.msg, 200), lines: lines(m?.lines), options, head: lines(m?.head, 2, 140), tabs: str(m?.tabs, 200), sig: str(m?.sig, 4000) };
}
// The desk's option button: "1. label" with a long label cut at 32 characters.
export const optionText = (o) => `${o.key}. ${o.label.length > 32 ? `${o.label.slice(0, 31)}…` : o.label}`;
// A picture of the desk's picture folder (<app>/data/inbox/img/<name>): the file name the phone may ask for ("" for any other path).
export const IMG_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,119}$/;
const IMG_PATH = /\/data\/inbox\/img\/([^/]+\.(?:png|jpe?g|gif|webp))$/i;
export const imgNameOf = (p) => { const m = String(p ?? "").match(IMG_PATH); return m && IMG_NAME.test(m[1]) && !m[1].includes("..") ? m[1] : ""; };
// {t:"imgpart"} frames of one picture -> {done, url-ready parts} kept until all n arrived. Returns null while waiting, {ok:false,msg} or {ok:true,mime,parts}.
export const IMG_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const IMG_PARTS_MAX = 80; // 5 MB in 72 KB parts
export function imgPart(acc, m) {
  if (m?.ok !== true) return { ok: false, msg: str(m?.msg, 200) || "사진을 받지 못했습니다" };
  const n = Number(m.n), i = Number(m.i);
  if (!Number.isInteger(n) || n < 1 || n > IMG_PARTS_MAX || !Number.isInteger(i) || i < 0 || i >= n || !IMG_MIMES.has(m.mime) || typeof m.data !== "string") return { ok: false, msg: "사진을 받지 못했습니다" };
  if (!acc.parts || acc.n !== n || acc.mime !== m.mime) Object.assign(acc, { n, mime: m.mime, parts: new Array(n), got: 0 });
  if (acc.parts[i] === undefined) { acc.parts[i] = m.data; acc.got++; }
  return acc.got === n ? { ok: true, mime: acc.mime, parts: acc.parts } : null;
}
// The desk's 'Enter 누르기' on a bubble: a line this phone sent that the desk pasted but did not start, while it is fresh (ENTER_TTL_MS).
export const ENTER_TTL_MS = 10 * 60 * 1000;
export const enterable = (m, now = Date.now()) => Boolean(m && m.noenter && !m.failed && typeof m.id === "string" && m.id && now - Number(m.at) >= 0 && now - Number(m.at) < ENTER_TTL_MS);
// #289 터미널 쓰기: text (always followed by Enter: hc cannot type without it) or one key into the terminal 터미널 보기 shows.
// {t:"twrite", id, hub|agent, text, submit:true} or {t:"twrite", id, hub|agent, key}; the bridge checks the same rules again.
export const TWRITE_MAX = 2000;
export const TWRITE_KEYBAR = [
  { key: "enter", label: "Enter" }, { key: "esc", label: "Esc" }, { key: "tab", label: "Tab" }, { key: "backspace", label: "⌫", aria: "Backspace" },
  { key: "left", label: "←", aria: "왼쪽" }, { key: "up", label: "↑", aria: "위" }, { key: "down", label: "↓", aria: "아래" }, { key: "right", label: "→", aria: "오른쪽" },
  { key: "ctrl-c", label: "Ctrl+C", confirm: true }, { key: "ctrl-d", label: "Ctrl+D", confirm: true },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ key: String(n), label: String(n) })),
];
export const TWRITE_KEYS = new Set(TWRITE_KEYBAR.map((k) => k.key));
const TWRITE_BAD = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/; // control characters (C0, DEL, C1) except \n, like the bridge
export const twriteLen = (s) => [...String(s ?? "")].length; // code points, as the bridge counts
// The field's text as sent: line breaks made \n (a pasted \r\n or \r would be refused).
export const twriteText = (s) => String(s ?? "").replace(/\r\n?/g, "\n");
// "" when the text can go, else the reason (Korean, for a toast).
export function twriteCheck(text) {
  if (typeof text !== "string" || !text) return "보낼 글이 없습니다";
  const n = twriteLen(text);
  if (n > TWRITE_MAX) return `글은 ${TWRITE_MAX}자까지입니다 (지금 ${n}자)`;
  if (TWRITE_BAD.test(text)) return "글에 보낼 수 없는 제어 문자(탭 등)가 있습니다";
  return "";
}
// target {hub} or {agent} (as 터미널 보기 got it), what {text} or {key} -> {m} (the frame) or {error}.
export function twriteMsg(target, id, what) {
  const own = (k) => Boolean(target) && typeof target === "object" && Object.prototype.hasOwnProperty.call(target, k);
  const hub = own("hub"), agent = own("agent");
  if (hub === agent || typeof id !== "string" || !id) return { error: "보낼 터미널을 모릅니다" };
  const to = hub ? { hub: target.hub } : { agent: target.agent };
  const hasText = what?.text !== undefined, hasKey = what?.key !== undefined;
  if (hasText === hasKey) return { error: "글이나 키 중 하나만 보내세요" };
  if (hasKey) return TWRITE_KEYS.has(what.key) ? { m: { t: "twrite", id, ...to, key: what.key } } : { error: "알 수 없는 키" };
  const text = twriteText(what.text), bad = twriteCheck(text);
  return bad ? { error: bad } : { m: { t: "twrite", id, ...to, text, submit: true } };
}
// {t:"twriteack"} -> {ok, msg, lines (null when absent), nosubmit}
export function cleanTwriteAck(m) {
  return { ok: m?.ok === true, msg: str(m?.msg, 200), lines: Array.isArray(m?.lines) ? lines(m.lines) : null, nosubmit: m?.nosubmit === true };
}

// ---- #289 main screen (tab bar, shortcut cards, activity, search, unread divider) ------------------------------------------------
// The bottom tabs; any other view type is a conversation (back button, composer, no tab bar).
export const TABS = ["home", "leaders", "activity", "search"];
export const isTab = (t) => TABS.includes(t);
// Home's shortcut cards from data the phone has: what waits for an answer, what is unread, and the unsent drafts (kept per desktop;
// the card is left out when there is none, since nothing else backs it).
export function shortcuts({ wait = 0, unread = 0, drafts = 0 } = {}) {
  const sub = (n) => (n > 0 ? `${n > 99 ? "99+" : n}개` : "없음");
  const out = [{ k: "wait", label: "답 기다림", n: wait, sub: sub(wait) }, { k: "unread", label: "안 읽음", n: unread, sub: sub(unread) }];
  if (drafts > 0) out.push({ k: "draft", label: "초안", n: drafts, sub: sub(drafts) });
  return out;
}
// The 새 메시지 line of a conversation: the first item after the time it was last read that is not the person's own, and how many such items.
export function firstUnread(items, since) {
  let at = -1, n = 0;
  items.forEach((it, i) => { if (it.at > since && !it.mine) { if (at < 0) at = i; n++; } });
  return { at, n };
}
// #420/#421 the leaders the phone leaves out of its lists and unread counts: the ones left (`left`: their log is in the desk's archive) and the ones whose
// records name only deleted channels' rooms (`gone`), as the desk hides that room. `live` = channel ids; `hubOf` = {leader: room} of the live sessions.
// A live session (`roster` {leader: status}) stays in sight while it works or waits on an answer (an open decision/verify in `recs`); a closed one's old
// decision does not count (one answered in words leaves no answered line).
export function hiddenLeads(recs, { left = [], gone = new Set(), live = new Set(), hubOf = {}, roster = {} } = {}) {
  const out = new Set(left), placed = new Set(), lost = new Set(), open = new Map();
  for (const r of recs ?? []) {
    if (r?.kind === "react") continue;
    if (r?.file === "po") { if (r.kind === "fwd" && !gone.has(String(r.agent).slice(3))) placed.add(r.to); continue; }
    if ((r?.channel && live.has(r.channel)) || (r?.po && !gone.has(r.po))) placed.add(r.agent);
    else if (r?.po) lost.add(r.agent);
    if (r?.kind === "decision" || r?.kind === "verify") open.set(r.agent, true); else if (r?.kind === "answered") open.set(r.agent, false);
  }
  for (const [name, po] of Object.entries(hubOf ?? {})) if (po) (gone.has(po) ? lost : placed).add(name);
  for (const n of lost) if (!placed.has(n)) out.add(n);
  for (const n of out) if (Object.hasOwn(roster ?? {}, n) && (open.get(n) || isBusy(roster[n]))) out.delete(n);
  return out;
}
// The activity feed's filter chips. Items: {kind, po (a 코디네이터 line), open (still waits), unread}.
export const ACT_FILTERS = [["all", "전체"], ["mention", "멘션"], ["wait", "답 기다림"], ["report", "보고"], ["po", "코디네이터"], ["unread", "안 읽음"]];
// #324 멘션: what the person sent to one leader by "@<leader>" (sent = [{at, to, text, failed?, pending?, ...}]), newest first, at most max.
// Each row gets that leader's newest report after it (reply, from replies: Map leader -> [{at, ...}] in any order; null when none) and a state:
// "reply" | "failed" | "sending" (not delivered yet) | "wait" (no reply, the leader works now: live[leader] === "working") | "none" (no reply).
// seen: Map leader -> the time its thread was last read; unread = a reply newer than that.
export function mentionRows(sent, replies = new Map(), live = {}, seen = new Map(), max = 100) {
  const newest = (name, at) => { let r = null; for (const x of replies.get(name) ?? []) if (x.at > at && (!r || x.at > r.at)) r = x; return r; };
  return [...sent].filter((s) => s && s.to && Number.isFinite(s.at)).sort((a, b) => b.at - a.at).slice(0, max).map((s) => {
    const reply = s.failed ? null : newest(s.to, s.at);
    const state = reply ? "reply" : s.failed ? "failed" : s.pending ? "sending" : live?.[s.to] === "working" ? "wait" : "none";
    return { ...s, reply, state, unread: Boolean(reply && reply.at > (seen.get(s.to) ?? 0)) };
  });
}
const REPORT_KINDS = new Set(["done", "decision", "verify", "stop"]);
export function activityPick(items, f = "all") {
  const ok = { all: () => true, wait: (x) => x.open, report: (x) => !x.po && REPORT_KINDS.has(x.kind), po: (x) => x.po, unread: (x) => x.unread }[f] ?? (() => true);
  return items.filter(ok);
}
// #428 the activity feed as a messenger's chat list: one row per session (a leader's thread, or a channel's 코디네이터 lines), newest first.
// Row: {key, po, name, c, chan, last (its newest item), count, unread (how many of its items are unread), open (any item still waits), items}.
// A filter keeps the rows with at least one item that passes it, so a row waits if any of its items waits.
export function activityRows(items, f = "all") {
  const rows = new Map();
  for (const x of items) {
    const key = x.po ? `ch:${x.c.id}` : `ag:${x.name}`;
    let row = rows.get(key);
    if (!row) rows.set(key, row = { key, po: Boolean(x.po), name: x.name, c: x.c, chan: x.chan, last: x, count: 0, unread: 0, open: false, items: [] });
    if (x.at > row.last.at) row.last = x;
    row.count++; row.items.push(x);
    if (x.unread) row.unread++;
    if (x.open) row.open = true;
  }
  return [...rows.values()].filter((row) => activityPick(row.items, f).length).sort((a, b) => b.last.at - a.last.at);
}
// Search over the messages this phone holds: every word must appear (case ignored); newest first, at most max.
export const searchWords = (q) => String(q ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
export function searchHits(items, q, max = 50) {
  const ws = searchWords(q);
  if (!ws.length) return [];
  return items.filter((x) => { const t = String(x.text ?? "").toLowerCase(); return ws.every((w) => t.includes(w)); }).sort((a, b) => b.at - a.at).slice(0, max);
}
// #289 the bridge's 검색 answer ({t:"search", list}): only checked fields; at = the record's ms. Bad items are dropped.
const SRCH_AGENT = /^(po:[a-z0-9-]{1,40}|[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/;
export function cleanSearch(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const x of list.slice(0, 50)) {
    if (!x || typeof x !== "object" || !SRCH_AGENT.test(String(x.agent ?? "")) || (x.file !== "po" && x.file !== "agent") || (x.file === "po") !== String(x.agent).startsWith("po:")) continue;
    const at = Date.parse(String(x.ts ?? ""));
    if (!Number.isFinite(at) || typeof x.snip !== "string") continue;
    out.push({ agent: x.agent, file: x.file, at, kind: typeof x.kind === "string" ? x.kind.slice(0, 16) : "", title: typeof x.title === "string" ? x.title.slice(0, 120) : "", snip: x.snip.slice(0, 400) });
  }
  return out;
}
// The desk's hits first, then this phone's own (what it sent, what the desk sent directly), one per time and sender; newest first, at most max.
export function mergeHits(server, local, max = 50) {
  const seen = new Set(), out = [];
  for (const x of [...server, ...local]) { const k = `${x.at}|${x.who}`; if (seen.has(k)) continue; seen.add(k); out.push(x); }
  return out.sort((a, b) => b.at - a.at).slice(0, max);
}
// A one-line window of text around the first hit, cut to about n characters, split into [piece, isHit] for bolding (no HTML).
export function hitParts(text, q, n = 120) {
  let t = String(text ?? "").replace(/\s+/g, " ").trim();
  const ws = searchWords(q), low = t.toLowerCase();
  const first = ws.reduce((m, w) => { const i = low.indexOf(w); return i >= 0 && (m < 0 || i < m) ? i : m; }, -1);
  if (first > n / 3) t = `…${t.slice(first - Math.floor(n / 4))}`;
  if (t.length > n) t = `${t.slice(0, n - 1)}…`;
  if (!ws.length) return [[t, false]];
  const re = new RegExp(`(${ws.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return t.split(re).filter(Boolean).map((p) => [p, ws.includes(p.toLowerCase())]);
}

// #324 (Slack presence, for AI sessions): a leader state worth flagging, from its terminal status ("" = no live terminal), when its current turn
// began (`prompt`, ms) and its newest report (`last` = kind, `lastAt` = ms). -> {key, text} or null.
//   gone: no live terminal while its work is unfinished (the newest report, within ALERT_RECENT_MS, is not 완료 / 멈춤): a red "꺼짐".
//   long: working LONG_TURN_MS or more in one turn: "N분째 작업 중" (a turn that long may be stuck; the person decides).
export const LONG_TURN_MS = 30 * 60 * 1000, ALERT_RECENT_MS = 24 * 3600 * 1000;
const ALERT_REPORTS = new Set(["start", "resume", "decision", "verify", "done", "stop"]);
export function leaderAlert({ status = "", prompt = 0, last = "", lastAt = 0, now = Date.now() } = {}) {
  const s = String(status ?? "").trim().toLowerCase();
  if (!s) return ALERT_REPORTS.has(last) && last !== "done" && last !== "stop" && now - (Number(lastAt) || 0) < ALERT_RECENT_MS ? { key: "gone", text: "꺼짐 · 완료 보고 없음" } : null;
  const p = Number(prompt) || 0;
  if (s !== "working" || p <= 0 || now - p < LONG_TURN_MS) return null;
  const m = Math.floor((now - p) / 60000);
  return { key: "long", text: m >= 120 ? `${Math.floor(m / 60)}시간째 작업 중` : `${m}분째 작업 중` };
}
// ---- #324 PR review on the phone ----------------------------------------------------------------------------------------------
// The PRs a record names: full /pull/N links (their own repo) and bare "PR #N" (the record's repo, else "" = the bridge asks the leader's
// checkout). "PR #N" also starts a list ("PR: #1463(#1452), #1464(#1453) 및 #1465"): every #N of it is a PR, and the (#N) after each
// one is its issue, so it is skipped. A bare number a link already named is the same PR. Unique, links first, at most PR_REFS.
export const PR_REFS = 10;
export const SAFE_REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const PR_URL = /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)\/pull\/(\d{1,7})(?!\d)/gi;
const PR_ONE = String.raw`#\d{1,7}(?!\d)(?:\s*\([^)\n]{0,40}\))?`;
const PR_BARE = new RegExp(String.raw`(?<![\w/#])PRs?\s*[:：]?\s*(${PR_ONE}(?:\s*(?:,|、|/|및|와|과|and)\s*${PR_ONE})*)`, "gi");
export function prRefs(text, repo = "") {
  const out = [], s = String(text ?? ""), own = SAFE_REPO.test(String(repo ?? "")) ? String(repo) : "";
  const add = (r, n) => { if (n > 0 && out.length < PR_REFS && !out.some((x) => x.n === n && (x.repo === r || !r))) out.push({ repo: r, n }); };
  for (const m of s.matchAll(PR_URL)) add(m[1], Number(m[2]));
  for (const m of s.matchAll(PR_BARE)) for (const k of m[1].replace(/\([^)]*\)/g, "").matchAll(/#(\d{1,7})/g)) add(own, Number(k[1]));
  return out;
}
// A bare "PR #N" needs a repo: the record's own, or a leader to ask. A coordinator card has neither unless its room's repo is known: no chip then.
export const prChipRefs = (text, repo = "", agent = "") => prRefs(text, repo).filter((ref) => ref.repo || agent);
export const prChipLabel = (refs, ref) => (refs.length > 1 ? `PR #${ref.n} 보기` : "PR 보기");
// {t:"pr"} frames of one PR -> null while parts are missing, then {ok, pr, files} (or {ok:false, msg}). Every field re-checked: the
// sheet only ever shows text from here.
export const PR_PARTS_MAX = 40;
const prN = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0);
const PR_STATES = ["OPEN", "MERGED", "CLOSED"], PR_MERGE = ["MERGEABLE", "CONFLICTING", "UNKNOWN"];
function cleanPr(p) {
  const c = p?.checks ?? {};
  return { number: prN(p?.number), title: str(p?.title, 300), state: PR_STATES.includes(p?.state) ? p.state : "", draft: p?.draft === true,
    url: /^https:\/\/github\.com\/\S+$/.test(String(p?.url ?? "")) ? String(p.url).slice(0, 300) : "", repo: SAFE_REPO.test(String(p?.repo ?? "")) ? p.repo : "",
    head: str(p?.head, 120), base: str(p?.base, 120), sha: /^[0-9a-f]{40}$/.test(String(p?.sha ?? "")) ? p.sha : "", add: prN(p?.add), del: prN(p?.del), changed: prN(p?.changed),
    mergeable: PR_MERGE.includes(p?.mergeable) ? p.mergeable : "UNKNOWN", nodiff: str(p?.nodiff, 200),
    checks: { pass: prN(c.pass), fail: prN(c.fail), run: prN(c.run), skip: prN(c.skip), total: prN(c.total), failed: (Array.isArray(c.failed) ? c.failed : []).map((x) => str(x, 80)).filter(Boolean).slice(0, 10) } };
}
const cleanPrFile = (f) => (f && typeof f.path === "string" && f.path ? { path: f.path.slice(0, 400), add: prN(f.add), del: prN(f.del), patch: str(f.patch, 64 * 1024), cut: f.cut === true } : null);
export function prPart(acc, m) {
  if (m?.ok !== true) return { ok: false, msg: str(m?.msg, 200) || "PR을 읽지 못했습니다" };
  const n = Number(m.parts), i = Number(m.i);
  if (!Number.isInteger(n) || n < 1 || n > PR_PARTS_MAX || !Number.isInteger(i) || i < 0 || i >= n || !Array.isArray(m.files)) return { ok: false, msg: "PR을 읽지 못했습니다" };
  if (!acc.parts || acc.n !== n) Object.assign(acc, { n, parts: new Array(n), got: 0, pr: null });
  if (i === 0 && m.pr && typeof m.pr === "object") acc.pr = m.pr;
  if (acc.parts[i] === undefined) { acc.parts[i] = m.files; acc.got++; }
  if (acc.got < n) return null;
  return acc.pr ? { ok: true, pr: cleanPr(acc.pr), files: acc.parts.flat().map(cleanPrFile).filter(Boolean) } : { ok: false, msg: "PR을 읽지 못했습니다" };
}
// Header words: state (a draft is 초안 while open), mergeable (only while open), and the CI line {cls, text}; failing names go apart.
export function prStateLabel(pr) {
  if (pr?.state === "OPEN") return pr.draft ? { cls: "draft", text: "초안" } : { cls: "open", text: "열림" };
  return pr?.state === "MERGED" ? { cls: "merged", text: "병합됨" } : pr?.state === "CLOSED" ? { cls: "closed", text: "닫힘" } : { cls: "", text: "" };
}
export const mergeLabel = (pr) => (pr?.state !== "OPEN" ? "" : pr.mergeable === "MERGEABLE" ? "병합 가능" : pr.mergeable === "CONFLICTING" ? "충돌 있음" : "병합 여부 확인 중");
// #324 머지 on the phone: only an open, non-draft, mergeable PR whose head commit the bridge sent; the question names the target and the CI state.
export const canMerge = (p) => p?.state === "OPEN" && !p.draft && p.mergeable === "MERGEABLE" && /^[0-9a-f]{40}$/.test(String(p.sha ?? "")) && SAFE_REPO.test(String(p.repo ?? "")) && p.number > 0;
export function mergeAsk(p) {
  const c = p?.checks ?? {}, warn = [];
  if (c.fail) warn.push(`CI 실패 ${c.fail}건${c.failed?.length ? ` (${c.failed.slice(0, 3).join(", ")})` : ""}이 있습니다.`);
  if (c.run) warn.push(`CI ${c.run}건이 아직 진행 중입니다.`);
  return [`${p.repo} PR #${p.number}을 ${p.base || "기본 브랜치"}에 머지할까요?`, ...warn, "머지 커밋으로 합치고 브랜치는 남겨 둡니다."].join("\n");
}
export function prChecksText(c) {
  if (!c?.total) return { cls: "none", text: "CI 없음" };
  const skip = c.skip ? ` · 건너뜀 ${c.skip}` : "";
  if (c.fail) return { cls: "bad", text: `CI 실패 ${c.fail}/${c.total}${c.run ? ` · 진행 ${c.run}` : ""}` };
  if (c.run) return { cls: "run", text: `CI 진행 중 · 통과 ${c.pass}/${c.total}${skip}` };
  return { cls: "ok", text: `CI 통과 ${c.pass}/${c.total}${skip}` };
}
// One file's patch -> rows for the diff view: hunk headers, added, removed, meta (mode/rename/binary/"\ No newline") and context.
export function diffRows(patch) {
  if (!patch) return [];
  return String(patch).split("\n").map((t) => ({ cls: t.startsWith("@@") ? "hunk" : t[0] === "+" ? "add" : t[0] === "-" ? "del" : t === "" || t[0] === " " ? "ctx" : "meta", text: t }));
}

// #324 터미널 보기 on a phone: a desk screen is ~100 columns wide, padded with spaces to the edge and boxed with │, so on a narrow phone each line
// wraps and leaves the right border and the padding as stray rows. The phone shows the text, not the layout: trailing padding and the box's
// side borders go, runs of alignment spaces shrink to two, long bars are cut, rows that are only box edges become one blank, and a right-aligned part loses its indent, and a big
// block-letter banner (▀▄█) is left out.
const SIDE = "│┃║", EDGE_ONLY = /^[\s─━═│┃║╭╮╰╯┌┐└┘├┤┬┴┼╔╗╚╝╠╣]*$/, BLOCKS = /^[\s▀▄█▌▐▖▗▘▙▚▛▜▝▞▟■▬]+$/;
export function tidyScreen(lines) {
  const out = [];
  for (const raw of Array.isArray(lines) ? lines : []) {
    let l = String(raw ?? "").replace(/\s+$/, "");
    while (l.length && SIDE.includes(l.at(-1))) l = l.slice(0, -1).replace(/\s+$/, "");
    l = l.replace(new RegExp(`^(\\s*[${SIDE}])+ ?`), "").replace(/^ {6,}/, ""); // a right-aligned part keeps no desk-wide indent
    if (BLOCKS.test(l)) continue;
    l = l.replace(/[─━═▰▱\-]{13,}/g, (m) => m.slice(0, 12)).replace(/(\S) {3,}(?=\S)/g, "$1  ");
    if (EDGE_ONLY.test(l)) l = "";
    if (l === "" && (out.length === 0 || out.at(-1) === "")) continue;
    out.push(l);
  }
  while (out.length && out.at(-1) === "") out.pop();
  return out;
}

// #324 터미널 보기: which tidied line is what, so the person's own prompts stand out from the session's answers.
// "me": a "❯ " prompt and its indented continuation rows; "ai": a "⏺" answer's first row; "dim": tool summaries ("  Ran 2 shell commands",
// "  ⎿ …") and the turn-time footer ("Cooked 8s ✦ Medium · …"); "" for the rest.
const TOOL_ROW = /^ {2}(⎿|Ran \d|Read \d|Wrote |Edited |Searched |Listed |Called |Fetched |Did not run|did not run)/, TIME_ROW = /^\S+ \d+(\.\d+)?(ms|s|m)\b.*✦/;
export function screenKinds(lines) {
  const out = []; let me = false;
  for (const l of Array.isArray(lines) ? lines : []) {
    if (l.startsWith("❯")) me = true;
    else if (me && !(l.startsWith("  ") && l.trim())) me = false;
    out.push(me ? "me" : l.startsWith("⏺") ? "ai" : TOOL_ROW.test(l) || TIME_ROW.test(l) ? "dim" : "");
  }
  return out;
}

// ---- the coordinator preset (agent-playbook /coordinator; the desk's coordinator.cjs workerReport) --------------------------------------------
// A worker's `hc send` report in the coordinator's file: "[<name>] 완료|막힘|질문|리뷰 반영" then "브랜치: / SHA: / PR: / 검증: / 질문: / 막힘:" lines.
// -> { kind, line, link } for a one-line card, or null when the text is not such a report.
const REPORT_WORD = { 완료: "done", 막힘: "stop", 질문: "decision", "리뷰 반영": "other" };
export function workerCard(body) {
  const lines = String(body ?? "").replace(/<\/?(?:hc|pasted_content)\b[^>]*>/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const m = /^\[[^\]\n]+\]\s*(완료|막힘|질문|리뷰 반영)(?=\s|$)\s*(.*)$/.exec(lines[0] ?? "");
  if (!m) return null;
  const field = (k) => { const l = lines.find((x) => new RegExp(`^${k}\\s*[:：]`).test(x)); return l ? l.replace(/^[^:：]+[:：]\s*/, "") : ""; };
  const kind = REPORT_WORD[m[1]];
  const pr = field("PR"), url = /https?:\/\/\S+/.exec(pr || lines.join("\n"))?.[0] ?? "";
  const line = (kind === "decision" ? field("질문") : kind === "stop" ? field("막힘") : "") || m[2] || field("검증") || pr || field("브랜치");
  return { kind, line: line.length > 120 ? `${line.slice(0, 120)}…` : line, link: url };
}
// #422 like the desk (choicePressed in inbox.cjs): the "N안" card closes only on a later press of its button; `lines` = [{at, text, btn}]
export const choicePressed = (lines, at) => lines.some((x) => x.at > at && (x.btn || /^\d+안 선택$/.test(String(x.text ?? "").trim())));
// A coordinator line asking the person to pick: one group of 2..3 "N안:" lines (the desk's poDecision). -> { intro, opts: [{n, text}], rec, why } | null
export function poChoices(body) {
  const lines = String(body ?? "").split(/\r?\n/), opts = [], intro = [];
  let rec = 0, why = "";
  let last = -1;
  lines.forEach((l, i) => { if (OPT_LINE.test(l)) last = i; });
  if (lines.filter((l) => /^\s*(?:[-*#>]+\s*)?(?:\*\*)?[①②③④⑤⑥⑦⑧⑨⑩]/.test(l)).length >= 2) return null; // several questions: the desk draws no choice card either
  for (const [i, l] of lines.entries()) {
    const o = OPT_LINE.exec(l);
    if (o) { const n = Number(o[1]); if (opts.some((x) => x.n === n)) return null; opts.push({ n, text: o[3].replace(/\*\*/g, "").trim() }); continue; }
    const r = /^\s*(?:[-*]\s*)?(?:\*\*)?추천(?:\*\*)?\s*[:：]\s*(.*)$/.exec(l);
    if (r) { const n = /([1-3])\s*안/.exec(r[1]); if (n) rec = Number(n[1]); why = r[1].replace(/^[1-3]\s*안\s*[,.·:-]?\s*/, "").replace(/\*\*/g, "").trim(); continue; }
    if (!opts.length) { intro.push(l); continue; }
    if (i < last && l.trim() && !/^(?:\t|\s{2,})\S/.test(l)) return null; // a plain line between the options
  }
  if (opts.length < 2) return null;
  return { intro: intro.join("\n").trim(), opts, rec: opts.some((x) => x.n === rec) ? rec : 0, why };
}

// A coordinator reply drawn as a report card (the leader cards' look): "# 제목" or a lone "**제목**" first line is the title; "## 라벨" and the project's
// "- **라벨**" outer bullets are section headings (their indented bullets move up one level); beside a choice card (2+ "N안:" lines) the option and 추천 lines go.
// -> { title, body, links } or null for a plain chat line (no title and no heading).
export function poCardText(text) {
  const OPT = /^\s*(?:[-*]\s*)?(?:\*\*)?[1-3]안(?:\*\*)?\s*(?:[(（\[［][^)）\]］\n]{0,24}[)）\]］])?\s*(?:\*\*)?\s*[:：)]\s*\S/;
  const REC = /^\s*(?:[-*]\s*)?(?:\*\*)?추천(?:\*\*)?\s*[:：]/;
  let lines = String(text ?? "").replace(/\r/g, "").split("\n");
  if (poChoices(String(text ?? ""))) lines = lines.filter((l) => !OPT.test(l) && !REC.test(l));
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
export function reportCardText(title, body) {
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

// "#198" and a bare commit sha in a coordinator card become links to the room's GitHub repo (its folder's origin remote): no tokens spent on links.
const REF_SHA = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g;
const REF_NUM = /(^|[^\w&/#\[])#(\d{1,6})\b/g;
export function githubRepoOf(url) {
  const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(String(url ?? "").trim());
  return m ? `${m[1]}/${m[2]}` : "";
}
// Markdown text (the phone): outside code spans and existing links.
export function linkRefsMd(text, repo) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(String(repo ?? ""))) return String(text ?? "");
  const base = `https://github.com/${repo}`;
  return String(text ?? "").split(/(`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+)/).map((seg, i) => (i % 2 ? seg
    : seg.replace(REF_NUM, (_, p, n) => `${p}[#${n}](${base}/issues/${n})`).replace(REF_SHA, (s) => `[${s.slice(0, 7)}](${base}/commit/${s})`))).join("");
}

// ---- #400 the channel's thread list (the desk's 스레드 panel) -----------------------------------------------------------------------------
// The bridge answers {t:"threads"} with the desk's own rows: {open, idle, done: [row], counts}, row = {key, kind, lead, workers, status, title, task, summary, ms,
// unread, lines: [[who, ms]]}. cleanThreads keeps only the fields the list reads (a newer bridge may add more, an older one sends none).
const TH_STATUS = new Set(["", "err", "decision", "verify", "ask", "work", "done", "eyes"]);
const thText = (s, n) => (typeof s === "string" ? s.slice(0, n) : "");
export function cleanThreads(m) {
  const rows = (a) => (Array.isArray(a) ? a : []).filter((r) => r && typeof r.key === "string" && typeof r.lead === "string" && Array.isArray(r.workers)).slice(0, 200).map((r) => ({
    key: r.key.slice(0, 120), kind: r.kind === "m" ? "m" : "lead", lead: r.lead.slice(0, 64), workers: r.workers.filter((w) => typeof w === "string").slice(0, 8).map((w) => w.slice(0, 64)),
    status: TH_STATUS.has(r.status) ? r.status : "", title: thText(r.title, 200), task: thText(r.task, 120), summary: thText(r.summary, 200), ms: Number(r.ms) || 0, unread: Math.max(0, Number(r.unread) || 0),
    ...(r.sub && typeof r.sub === "object" ? { sub: { role: thText(r.sub.role, 40), state: ["running", "done", "stale"].includes(r.sub.state) ? r.sub.state : "" } } : {}), // #492 a coordinator subagent's thread
  }));
  return { open: rows(m?.open), idle: rows(m?.idle), done: rows(m?.done) };
}
// #404 the bridge's `hide` (bridge.cjs hiddenLines): the hub lines that sit in a worker's thread on the desk -> {ms: Map(time -> worker), pid: Map(prompt id -> worker)}.
// A bridge that sends none hides nothing.
export function cleanHide(m) {
  const pick = (o, key, n) => new Map(Object.entries(o && typeof o === "object" ? o : {}).filter(([k, v]) => key(k) && typeof v === "string" && v && v.length <= 64).slice(-n));
  return { ms: pick(m?.hide?.ms, (k) => Number.isFinite(Number(k)), 2000), pid: pick(m?.hide?.pid, (k) => k && k.length <= 80, 2000) };
}
// The worker whose thread a hub line belongs to ("" for a line of the channel body): a 코디네이터 line by its time, a person's line by its prompt id (or its time).
export function lineHome(hide, r) {
  if (!hide || r.hc) return "";
  if (r.kind === "say") return hide.ms.get(String(r.at)) ?? "";
  return r.kind === "me" ? (r.pid && hide.pid.get(r.pid)) || hide.ms.get(String(r.at)) || "" : "";
}
// The desk's search (inbox.cjs threadList `q`): the words, case ignored, in the title, the task, the summary or a worker's name.
export function threadSearch(rows, q) {
  const want = String(q ?? "").trim().toLowerCase();
  if (!want) return rows;
  return rows.filter((r) => [r.title, r.task, r.summary, ...r.workers].some((x) => String(x).toLowerCase().includes(want)));
}
// The desk's resolved rows (inbox.cjs threadDoneShown): the newest THREAD_DONE_MAX until "더 보기", a search word shows every match.
export const THREAD_DONE_MAX = 20;
export const threadDoneShown = (done, more = false, q = "") => (more || String(q ?? "").trim() ? done : done.slice(0, THREAD_DONE_MAX));
// #471 the 유휴 and 해결됨 folds: what the person chose (true/false), else open when no thread is in progress, so the list does not look empty.
export const threadFolds = (openN, idle = null, done = null) => ({ idle: idle ?? openN === 0, done: done ?? openN === 0 });
// The thread button's text, like the desk's channel header: the open count after it when there is one.
// #485 what the channel's 스레드 button tells at a glance (replaces the leader chip strip): how many threads are in progress, who works now (at most `max`
// distinct workers, `more` = the rest) and the unread total of all the channel's threads. `data` = {open, idle, done} rows; `working(name)` tells who works now
// (a thread in progress shows all its working workers; with none of them working it shows its lead).
export const threadsSummary = (data, max = 3, working = null) => {
  const open = data?.open ?? [], workers = [...new Set(open.filter((r) => r.status === "work" && !r.sub).flatMap((r) => {
    const now = typeof working === "function" ? (r.workers ?? []).filter(working) : r.workers ?? [];
    return now.length ? now : [r.lead];
  }))];
  const unread = [...open, ...(data?.idle ?? []), ...(data?.done ?? [])].reduce((n, r) => n + (Number(r.unread) || 0), 0);
  return { open: open.length, working: workers.slice(0, max), more: Math.max(0, workers.length - max), unread };
};
// #498 the list the header badge counts: the fresh one, else the last one received for the channel, else none (never a count the list does not have).
export const threadsKnown = (fresh, last) => fresh ?? last ?? null;
export const threadsBtnText = (open) => `🧵 스레드${open > 0 ? ` ${open}` : ""}`;
// The desk's split (#219): leaders that wait on the person or are live (`live(L)`) stay first; the others with a last line are finished, newest
// first, at most PAST_MAX. #466: no fold for them any more: flatLeaders lists the finished ones (past: true) right after the live ones.
export const PAST_MAX = 20;
export function leaderSplit(ls, live, max = PAST_MAX) {
  const now = [], past = [];
  for (const L of ls ?? []) (live(L) ? now : L.last ? past : null)?.push(L);
  const by = (a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0);
  return { now: now.sort(by), past: past.sort(by).slice(0, max) };
}
export const flatLeaders = ({ now, past }) => [...now.map((L) => ({ L, past: false })), ...past.map((L) => ({ L, past: true }))];
// 지난 워커 of a desktop split for the 워커 tab: the channels whose thread list holds them, and the ones with no channel (no list to reach them from).
export function pastChannels(past, channels) {
  const chans = [...channels.values()].filter((c) => past.some((L) => L.chan === c.id));
  return { chans, loose: past.filter((L) => !channels.has(L.chan)) };
}

// ---- 멀티에이전트: subagent bubbles, the AI kind badge, the agent CLI settings, other CLIs' usage cards ----------------------------------------------
// A worker's subagent lines (sub / subfill / subrx records, the desk's subchat.cjs parseSubs) -> its bubbles, oldest first: the worker's ask (its text
// replaced by a longer subfill of the same ref) with the subagent's reactions on it, and the subagent's answer. Never reports, unread or waits.
export const SUB_REC_KINDS = new Set(["sub", "subfill", "subrx"]);
// #482: also the worker's progress notes (type "note") and the coordinator's messages (type "hc"); a reaction's `on` picks the ref's first bubble ("ask")
// or its second ("reply"); "report" reactions are reportRx's.
// The opener of a ref is the worker's or the 코디네이터's line, the reply is the subagent's (decided by the sender, so a backlog cut cannot swap them).
// The desk's subchat.cjs askView / parseSubs: keep them in step.
const ASK_PREFIX = /^\s*(리뷰|검토|조사|테스트|구현|설계|문서)\s*[:：]\s*/;
const PREFIX_ROLE = { 리뷰: "리뷰어", 검토: "리뷰어", 조사: "조사", 테스트: "테스트", 구현: "구현", 설계: "설계", 문서: "문서" };
export function askView(text, desc) {
  let d = String(desc ?? "").trim(), prompt = String(text ?? "");
  if (!d) { const m = /^\*\*([^*\n]+)\*\*(?:\n|$)/.exec(prompt); if (m) { d = m[1].trim(); prompt = prompt.slice(m[0].length); } }
  const first = prompt.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const title = d ? d.replace(ASK_PREFIX, "").trim() || d : [...first].length > 80 ? `${[...first].slice(0, 79).join("")}…` : first;
  return { title, text: prompt.trim(), role: PREFIX_ROLE[ASK_PREFIX.exec(d)?.[1]] ?? "" };
}
// #492 a coordinator's own subagent thread ("sub-<agent id>", the desk's subchat.cjs threadOf): its task name, its role and whether it still works
// (the 👀 on the coordinator's ask), from its bubbles.
export const isSubThread = (name) => /^sub-[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/.test(String(name ?? ""));
// `row` = its row of the desk's thread list when the phone has it (the desk's state wins); a start an hour old with no stop is no longer running (SUBT_STALE_MS).
export function subThreadInfo(recs, name = "", row = null, now = Date.now()) {
  const ask = subBubbles(recs, name).find((b) => b.from === "코디네이터" && b.type !== "hc" && b.type !== "note");
  const running = row?.sub ? row.sub.state === "running" : Boolean(ask?.rx?.some((r) => r.emoji === "👀")) && now - (ask?.at ?? 0) <= 60 * 60000;
  return { title: row?.task || ask?.title || "서브에이전트", role: row?.sub?.role || ask?.to || "서브에이전트", running };
}
export function subBubbles(recs, worker = "") {
  const subs = [], fills = new Map(), rxs = [];
  for (const r of recs ?? []) {
    if (!r || typeof r.ref !== "string" || !r.ref) continue;
    if (r.kind === "sub" && typeof r.from === "string" && r.from) {
      const ask = r.ask === true || r.from === worker;
      subs.push({ key: `sub|${worker}|${r.ref}|${r.from}`, ref: r.ref, at: Number(r.at) || 0, from: r.from, to: String(r.to ?? ""), type: String(r.type ?? ""), body: String(r.body ?? ""), desc: String(r.desc ?? ""), ask, first: ask || r.from === "코디네이터", rx: [] });
    } else if (r.kind === "subfill") {
      const f = fills.get(r.ref) ?? {};
      if (typeof r.body === "string" && r.body) f.body = r.body;
      if (typeof r.desc === "string" && r.desc) { f.desc = r.desc; f.to = String(r.to ?? ""); }
      fills.set(r.ref, f);
    } else if (r.kind === "subrx" && (r.op === "add" || r.op === "clear") && r.emoji) rxs.push(r);
  }
  const seen = new Set(), out = [];
  for (const s of subs) {
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    if (s.first) {
      const f = fills.get(s.ref) ?? {};
      if (f.body && [...f.body].length > [...s.body].length) s.body = f.body;
      if (s.type !== "note" && s.type !== "hc") { const v = askView(s.body, f.desc || s.desc); s.title = v.title; s.body = v.text; s.to = f.to || v.role || s.to; }
    }
    s.rx = rxApply(rxs.filter((r) => r.ref === s.ref && (r.on ?? "ask") === (s.first ? "ask" : "reply")));
    delete s.first; delete s.desc;
    out.push(s);
  }
  return out.sort((a, b) => a.at - b.at);
}
function rxApply(list) {
  const on = [];
  for (const r of list) {
    const by = String(r.by ?? ""), at = on.findIndex((x) => x.emoji === r.emoji && x.by === by);
    if (r.op === "add" && at < 0) on.push({ emoji: r.emoji, by });
    if (r.op === "clear" && at >= 0) on.splice(at, 1);
  }
  return on;
}
// #482 the agents' reactions on a worker's reports: Map(<report ms as text> -> [{emoji, by}]).
export function reportRx(recs) {
  const by = new Map(), out = new Map();
  for (const r of recs ?? []) if (r?.kind === "subrx" && r.on === "report" && typeof r.ref === "string" && (r.op === "add" || r.op === "clear") && r.emoji) (by.get(r.ref) ?? by.set(r.ref, []).get(r.ref)).push(r);
  for (const [ref, list] of by) { const on = rxApply(list); if (on.length) out.set(ref, on); }
  return out;
}
export const SUB_RX_TIP = { "👀": "확인 중", "⚠️": "답 없이 끝남", "✅": "확인·반영함", "👍": "지적 없음", "🔧": "고칠 점 있음", "🎉": "병합됨" };

// The AI behind a terminal (the bridge's live k: agent-kinds.cjs ids) and the desk's badge text ("Claude Opus 5.5", "Codex gpt-5.5", "Agy"; agenttree.js agBadge).
export const KIND_FULL = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
export const KIND_LABEL = { claude: "Claude", codex: "Codex", antigravity: "Agy" };
export function kindBadge(kind, model = "") {
  const label = KIND_LABEL[kind];
  if (!label) return "";
  const m = String(model ?? "").split(" · ")[0].trim();
  return m ? `${label} ${m}` : label;
}
// "Claude 2 · Codex 1": the workers' AIs of a channel (a worker whose AI is unknown is left out), like the desk's room header (roomKinds).
export function kindCounts(kinds) {
  const n = new Map();
  for (const k of kinds ?? []) if (KIND_FULL[k]) n.set(k, (n.get(k) ?? 0) + 1);
  return [...n].map(([k, c]) => `${KIND_FULL[k]} ${c}`).join(" · ");
}
// #493 the workers of a channel that exist now, and the ones of them that work: a worker counts while the bridge's roster ({name: terminal status}) has its
// terminal; a closed one the channel ever had does not. The desk counts the same way (agenttree.js roomWorkers).
export function workerCounts(names, roster) {
  const live = [...(names ?? [])].filter((n) => roster?.[n]);
  return { live, workers: live.length, working: live.filter((n) => roster[n] === "working").length };
}
// #493 the channel header's grey line: the state now and nothing else, "작업 중 2 · 워커 11" (nobody working: "워커 11"). Both numbers count live workers only.
export function chanSubtitle(workers, working) {
  const w = Math.max(0, Number(workers) || 0), n = Math.min(w, Math.max(0, Number(working) || 0));
  return `${n ? `작업 중 ${n} · ` : ""}${w ? `워커 ${w}` : "워커 없음"}`;
}
// #493 the channel info sheet's "지금 일하는 중" rows: [{who, what, step}] of the actors that work (itself, a team member under it, or wait for an approval), with what each says it does.
export function workingNow(actors, live, nameOf = (a) => a) {
  const rows = [];
  for (const a of actors ?? []) {
    const t = live?.[a], what = workLabel(t);
    if (what) rows.push({ who: nameOf(a), what, step: t.s === "working" || t.s === "blocked" ? stepLine(t.m) || subLine(t) : "" });
  }
  return rows;
}

// The settings window's 에이전트 CLI words (settings/main.js): what an empty value starts with, per role.
export const ROLE_LABEL = { coordinator: "코디네이터", worker: "스레드(워커)", reviewer: "리뷰어" };
export const REVIEWER_AUTO = "구현자와 다른 도구"; // agent-cli.json reviewer.program "": the coordinator's rules pick
export const PERM_LABEL = { "": "기본(플래그 없음)", default: "default", auto: "auto", acceptEdits: "acceptEdits", plan: "plan", bypassPermissions: "bypassPermissions", "accept-edits": "accept-edits" };
export function roleSummary(eff) {
  if (!eff || !KIND_FULL[eff.program]) return "";
  return [KIND_FULL[eff.program], eff.model, eff.effort, eff.perm ? `권한 ${eff.perm}` : ""].filter(Boolean).join(" · ");
}
export const LOGIN_RUNNING = new Set(["starting", "waiting"]);
export function acctState(st) {
  if (!st || st.loggedIn === null || st.loggedIn === undefined) return "확인 안 됨";
  return st.loggedIn ? `로그인됨${st.method === "api-key" ? " (API 키)" : ""}` : "로그인 안 됨";
}

// Codex / Antigravity usage cards (usage-status/agent-usage.cjs collect) as the phone keeps them: known fields of the expected types only.
export function cleanAgentUsage(list) {
  if (!Array.isArray(list)) return [];
  const s = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, n) : "");
  return list.slice(0, 10).filter((c) => c && (c.kind === "codex" || c.kind === "antigravity")).map((c) => ({
    kind: c.kind, key: s(c.key, 40), title: s(c.title, 30), label: s(c.label, 40), plan: s(c.plan, 30), note: s(c.note, 200), credits: s(c.credits, 30),
    selected: c.selected === true, loggedIn: typeof c.loggedIn === "boolean" ? c.loggedIn : null, at: Number.isFinite(c.at) ? c.at : 0,
    rows: Array.isArray(c.rows) ? c.rows.slice(0, 12).filter((r) => r && typeof r.name === "string" && Number.isFinite(r.percent))
      .map((r) => ({ name: s(r.name, 60), percent: Math.max(0, Math.min(999, Math.round(r.percent))), resetsAt: Number.isFinite(r.resetsAt) ? r.resetsAt : 0, ...(r.reset === true ? { reset: true } : {}) })) : [],
  }));
}

// #489 a new service worker took over and says its version: reload only when this page runs another app version (it was opened from an old cache), and
// never twice for the same version. A page that already loaded the new files keeps its screen (no second splash).
export const swReloadNeeded = (appVersion, msg, doneVersion = "") => msg?.t === "sw" && typeof msg.v === "string" && msg.v !== "" && msg.v !== appVersion && msg.v !== doneVersion;
