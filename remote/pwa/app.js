// Phone side of Herdr 원격: the same channels → conversation → leader threads as the desk's conversation mode, over the encrypted relay.
// Text from reports is never parsed as HTML: everything is built with DOM nodes and textContent.
import { Channel, importKey, randomId, ROOM_RE, KEY_RE } from "./crypto.js";
import { pairSays, answerInline, choicePressed, reactModel, workLabel, stepLine, subLine, untag, mentionOf, mentionAt, decisionHints, poRecommend, noticeText, foldRuns, foldLabel,
  hiddenLeads, mentionPills, chatPills, pillRepo, pillRepos, PILL_BOT, cleanScreen, tidyScreen, screenKinds, cleanPrompt, optionText, imgNameOf, imgPart, enterable, ENTER_TTL_MS,
  leaderAlert, TWRITE_MAX, TWRITE_KEYBAR, twriteLen, twriteMsg, cleanTwriteAck,
  isTab, shortcuts, firstUnread, ACT_FILTERS, activityRows, mentionRows, searchHits, hitParts, cleanSearch, mergeHits, stripPoCtx, unwrapTags, ATTACH_RE, stripAttach, mineSame, answerParse, relayLine, ownAnswerIn, relayDupIn, foldWs, poRootId, poThreads, workerCard, poChoices, poCardText, reportCardText, linkRefsMd,
  threadDoneShown, threadFolds, threadsBtnText, threadsSummary, threadsKnown, swReloadNeeded, pastChannels, leaderSplit, flatLeaders, THREAD_DONE_MAX, prChipRefs, prChipLabel, prPart, prStateLabel, mergeLabel, prChecksText, diffRows, canMerge, mergeAsk, cleanThreads, cleanHide, lineHome, threadSearch,
  SUB_REC_KINDS, subBubbles, isSubThread, subThreadInfo, reportRx, SUB_RX_TIP, KIND_FULL, kindBadge, kindCounts, chanSubtitle, workingNow, workerCounts, ROLE_LABEL, REVIEWER_AUTO, PERM_LABEL, roleSummary, LOGIN_RUNNING, acctState, cleanAgentUsage } from "./chat.js";
import { initSched } from "./sched.js";

// The build the phone runs: the same name as sw.js CACHE (a test keeps them equal), shown in the desktop sheet.
const APP_VERSION = "herdr-remote-v89";

// ---- small helpers ----------------------------------------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const h = (tag, cls, ...kids) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids) if (k !== null && k !== undefined && k !== false && k !== "") e.append(k);
  return e;
};
const ms = (ts) => { const t = Date.parse(ts); return Number.isNaN(t) ? 0 : t; };
const hm = (t) => new Date(t).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
const dayKey = (t) => new Date(t).toDateString();
const dayLabel = (t) => {
  const d = new Date(t), now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return "오늘";
  if (d.toDateString() === y.toDateString()) return "어제";
  return d.toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "short", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
};
const ago = (t) => {
  if (!t) return "";
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "방금";
  if (s < 3600) return `${Math.floor(s / 60)}분`;
  if (dayKey(t) === dayKey(Date.now())) return hm(t);
  if (s < 86400 * 2) return "어제";
  return new Date(t).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" });
};
// "3분 전" style, for how long the desk has been away.
const since = (t) => {
  const s = Math.max(0, (Date.now() - t) / 1000);
  return s < 60 ? "방금" : s < 3600 ? `${Math.floor(s / 60)}분 전` : s < 86400 ? `${Math.floor(s / 3600)}시간 전` : `${Math.floor(s / 86400)}일 전`;
};
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
// A leader's shown name: the desk's session name (the one its @ menu tags, sent in meta.names), else the hc name without "lead-".
const stripRe = () => { try { return new RegExp(A.meta?.strip || "^lead-"); } catch { return /^lead-/; } };
const short = (name) => A.meta?.names?.[name] || String(name).replace(stripRe(), "");
// The coordinator preset: the coordinator answers only in the channel (never in a worker's thread), and its bubbles start no thread.
const coordMode = () => A.meta?.preset === "coordinator";
const hue = (s) => { let x = 0; for (const c of String(s)) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x % 360; };
const oneLine = (s, n = 90) => String(s ?? "").replace(/\[(image|file): [^\]]*\]/g, (_, k) => (k === "image" ? "📷 사진" : "📎 파일")).replace(/[#*`>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);

const KIND = { start: "시작", done: "완료", decision: "결정 필요", verify: "확인 요청", stop: "멈춤", resume: "재개", answered: "답함", other: "알림", say: "" };
const KIND_CLS = { start: "blue", done: "green", decision: "orange", verify: "orange", stop: "red", resume: "blue", answered: "gray", other: "gray" };
const STATUS = { working: "작업 중", idle: "대기", blocked: "질문에 답 기다림", done: "끝남" };
const NOTICE_WORD = { start: "시작", resume: "재개", stop: "중단" }; // the desk's words (KIND in inbox/main.js)
const PLAIN_TITLE = /^(결정 필요|확인 요청|최종 확인 요청|완료|시작|멈춤|재개|자동 전달|알림)$/;

// ---- state ------------------------------------------------------------------------------------------------------------------
// Several desktops (one Mac each) can be paired. Each has its own relay room, key and connection; the screen shows one at a time (A).
// Global keys: the pairing list and the active room. Per-desktop data lives under "<key>:<room>".
const K = { pairs: "herdr-remote-pairs", active: "herdr-remote-active", hide: "herdr-remote-install-hidden",
  recs: "herdr-remote-recs", mine: "herdr-remote-mine", seen: "herdr-remote-seen", meta: "herdr-remote-meta", first: "herdr-remote-first", myrx: "herdr-remote-myrx", rxsync: "herdr-remote-rxsync",
  fold: "herdr-remote-fold", // #289 home sections the person folded {key: 1}
  draft: "herdr-remote-draft", deskmine: "herdr-remote-deskmine", tfont: "herdr-remote-tfont" }; // tfont: 터미널 보기 font size the person chose (null = fit, not below TERM_FONT_MIN) // #289 unsent text {conversation key: text}; direct messages typed at the desk
const OLD_PAIR = "herdr-remote"; // the single pairing of earlier versions
const PER = ["recs", "mine", "seen", "meta", "first", "myrx", "rxsync", "fold", "draft", "deskmine"];
// The person's own emoji (the desk's REACT_SET, inbox main.js): set from a long press on a bubble or a card, kept on the desk.
const REACT_SET = ["👍", "✅", "❌", "👀", "❤️", "🎉", "🙏"];
const RX_K = /^[\x21-\x7e]{1,80}$/;
const dk = (d, name) => `${K[name]}:${d.r}`;
// act: the 활동 tab's filter chip; q: the 검색 tab's words; since: {k, at} the open conversation's last-read time, taken when it opened (새 메시지 line)
const S = { view: { type: "home" }, files: [], pushOn: false, desks: [], act: "all", q: "", since: null };
let A = null; // the desktop on screen
// The files of a sent message stay in memory (never in storage) so a failed message can upload them again.
const FILES = new WeakMap();

// Earlier versions kept one pairing and unsuffixed data keys: move them under the room once, without losing history.
// Safe to run again after an interruption: a key already moved is simply absent.
function migrate() {
  if (localStorage.getItem(K.pairs) !== null) return;
  const old = load(OLD_PAIR, null);
  if (!old || !ROOM_RE.test(old.r) || !KEY_RE.test(old.k)) return;
  for (const name of PER) {
    const v = localStorage.getItem(K[name]);
    if (v === null) continue;
    localStorage.removeItem(K[name]); // removed first so a full quota still has room for the copy
    try { localStorage.setItem(`${K[name]}:${old.r}`, v); } catch { try { localStorage.setItem(K[name], v); } catch {} }
  }
  if (save(K.pairs, [{ r: old.r, k: old.k, name: "", n: 1 }])) { save(K.active, old.r); localStorage.removeItem(OLD_PAIR); }
}
const loadPairs = () => { const a = load(K.pairs, []); return Array.isArray(a) ? a.filter((p) => p && ROOM_RE.test(p.r) && KEY_RE.test(p.k)) : []; };
// A link opened again updates the key of its room; a new room gets the lowest free number for its default name.
function addPair(p) {
  const list = loadPairs(), x = list.find((q) => q.r === p.r);
  if (x) x.k = p.k;
  else { let n = 1; while (list.some((q) => q.n === n)) n++; list.push({ r: p.r, k: p.k, name: "", n }); }
  save(K.pairs, list); save(K.active, p.r);
}
const savePairs = () => save(K.pairs, S.desks.map((d) => d.p));
// Shown name: the one the person gave, else the Mac's host name from the bridge (newer bridges), else "데스크톱 N".
// Two Macs with the same host name (or name) get " 2", " 3" after the first, in list order, so the chips stay apart.
const baseLabel = (d) => d.p.name || d.meta.host || `데스크톱 ${d.p.n || S.desks.indexOf(d) + 1}`;
function label(d) {
  const b = baseLabel(d), same = S.desks.filter((x) => baseLabel(x) === b);
  return same.length > 1 && same.indexOf(d) > 0 ? `${b} ${same.indexOf(d) + 1}` : b;
}

function makeDesk(p) {
  const d = {
    p, r: p.r, recs: [], keys: new Map(), draft: cleanDrafts(load(`${K.draft}:${p.r}`, {})), deskmine: cleanDeskMine(load(`${K.deskmine}:${p.r}`, [])),
    meta: load(`${K.meta}:${p.r}`, { channels: [], roster: {} }), mine: load(`${K.mine}:${p.r}`, []), seen: load(`${K.seen}:${p.r}`, {}), first: load(`${K.first}:${p.r}`, 0),
    // the person's own emoji {rx key: [emoji]} as the desk last said, and the taps it has not acknowledged yet (id -> {k, e, on})
    myrx: cleanRx(load(`${K.myrx}:${p.r}`, {})), rxPend: new Map(), actReq: new Map(), actWait: new Set(), spaces: [], arch: [], fold: load(`${K.fold}:${p.r}`, {}),
    linked: false, desk: false,
    // relay presence details: seenDesk = last time the desk was alive (undefined: an older relay that does not say), why = "stop" | "lost" | "moved" | null
    seenDesk: undefined, why: null,
    // connection: socket, encrypted channel (one per desktop, frames sealed and opened in order), replies awaited by "<t>:<id>"
    ws: null, ch: null, chain: Promise.resolve(), waiters: new Map(), tries: 0, pongs: false, closed: false, persistT: null,
    reconnect: null, wake: null, stop: null,
    // #289: pictures being received ("imgpart" frames by request id), the cap on kept records (raised by 이전 기록 더 보기)
    imgWait: new Map(), recCap: 1500,
  };
  if (!d.first) { d.first = Date.now(); save(dk(d, "first"), d.first); }
  if (!Array.isArray(d.mine)) d.mine = [];
  for (const m of d.mine) if (/중$/.test(m.status ?? "")) { m.status = "응답 없음"; m.failed = true; } // the page was closed while sending
  addRecs(d, load(dk(d, "recs"), []));
  return d;
}

// #289 drafts survive a reload: {"ch:<id>" | "ag:<leader>": text}, per desktop, at most DRAFT_KEYS conversations of DRAFT_LEN characters.
const DRAFT_KEYS = 50, DRAFT_LEN = 8000, DRAFT_K = /^(ch|ag):[^\s]{1,80}$/;
function cleanDrafts(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return {};
  return Object.fromEntries(Object.entries(o).filter(([k, v]) => DRAFT_K.test(k) && typeof v === "string" && v.trim()).slice(-DRAFT_KEYS).map(([k, v]) => [k, v.slice(0, DRAFT_LEN)]));
}
function setDraft(d, k, v) {
  if (!d || d.closed || !k) return;
  const t = String(v ?? "");
  if ((d.draft[k] ?? "") === t) return;
  if (t.trim()) { delete d.draft[k]; d.draft[k] = t.slice(0, DRAFT_LEN); } else delete d.draft[k]; // re-added last: the newest stay when capped
  clearTimeout(d.draftT);
  d.draftT = setTimeout(() => { if (!d.closed) save(dk(d, "draft"), cleanDrafts(d.draft)); }, 400);
}
// #289 direct messages the person typed at the desk ({t:"deskmine"}): only known fields; shown as sent bubbles "데스크톱에서".
const DESK_ID = /^[A-Za-z0-9_-]{1,40}$/, AGENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DESK_STATUS = { sending: "보내는 중", opening: "보내는 중", sent: "전달됨", noenter: "Enter 안 눌림", held: "붙여 넣기만 함", gone: "보내지 못함", nopane: "보내지 못함", failed: "보내지 못함" };
function cleanDeskMine(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(-100).filter((x) => x && DESK_ID.test(String(x.id ?? "")) && AGENT_RE.test(String(x.to ?? "")) && typeof x.text === "string" && Number.isFinite(x.ms))
    .map((x) => ({ id: x.id, ms: x.ms, text: x.text.slice(0, 4000), to: x.to, status: typeof x.status === "string" && x.status in DESK_STATUS ? x.status : "sent",
      ...(/^[a-z0-9-]{1,40}$/.test(String(x.po ?? "")) ? { po: x.po } : {}) })); // #324 po: the channel it was typed in (멘션 rows show "# 채널")
}
// A desk record as a mineRow message: sid gives its emoji key m:<id> (the desk's own key for the record).
const deskMsg = (x) => ({ text: x.text, at: x.ms, status: DESK_STATUS[x.status], failed: ["gone", "nopane", "failed"].includes(x.status), from: "데스크톱에서", sid: x.id, key: `ag:${x.to}`, desk: true });
// the body length is capped at what persistSoon keeps, so a long record read back from storage matches the same record sent again
const recKey = (r) => `${r.agent}|${r.ts}|${r.kind}|${r.pid ?? ""}|${r.to ?? ""}|${(r.title ?? "").length}|${Math.min((r.body ?? "").length, 4000)}|${r.op ?? ""}${r.emoji ?? ""}${r.ref ? `|${r.ref}|${r.by ?? ""}` : ""}`;
// older: records the person asked for with 이전 기록 더 보기 (#289): the cap grows for them (at most REC_CAP_MAX) and a record trimmed before comes back.
const REC_CAP_MAX = 4000;
function addRecs(d, list, older = false) {
  let added = 0;
  if (older) d.recCap = Math.min(REC_CAP_MAX, Math.max(d.recCap ?? 1500, d.recs.length + list.length));
  for (const m of list) {
    if (!m || typeof m.agent !== "string" || !m.rec || typeof m.rec !== "object" || (m.file !== "po" && m.file !== "agent")) continue;
    const r = { ...m.rec, agent: m.agent, file: m.file, at: ms(m.rec.ts) };
    if (r.file === "po" && r.kind === "me" && typeof r.body === "string") {
      r.body = unwrapTags(r.body); // #471 a bridge from before the fix sends the wrapper
      const v = relayLine(d.meta?.answerLine, r.body); // #483 the desk's "Panel answer (…) for …" line is how an answer reaches the 코디네이터: the person's words only
      if (v) { r.body = v.body; r.relay = v.agent; }
    }
    const k = recKey(r), had = d.keys.get(k);
    if (had && older && had.out) { had.out = false; d.recs.push(had); added++; continue; }
    // a record seen before: a newer bridge may now say which key the desk keeps its emoji under
    if (had) { if (typeof r.rx === "string" && had.rx !== r.rx) { had.rx = r.rx; added++; } continue; }
    d.keys.set(k, r); d.recs.push(r); added++;
  }
  if (added) {
    d.recs.sort((a, b) => a.at - b.at);
    const cap = d.recCap ?? 1500;
    // their keys stay (marked out), so a later sync does not bring them back; only 이전 기록 더 보기 does
    if (d.recs.length > cap) for (const x of d.recs.splice(0, d.recs.length - cap)) x.out = true;
    persistSoon(d);
  }
  return added;
}
function persistSoon(d) {
  if (d.closed) return; // a removed desktop must not write its data back
  clearTimeout(d.persistT);
  d.persistT = setTimeout(() => {
    // sent messages first, so the record cache below can never crowd them out of the storage quota
    d.mine = d.mine.slice(-200);
    // keep picture thumbnails only on the newest 30 messages so local storage stays small
    d.mine.slice(0, -30).forEach((m) => m.files?.forEach((f) => delete f.thumb));
    if (!save(dk(d, "mine"), d.mine)) { d.mine.forEach((m) => m.files?.forEach((f) => delete f.thumb)); save(dk(d, "mine"), d.mine); }
    let keep = d.recs.slice(-400).map(({ agent, file, at, ...rec }) => ({ agent, file, rec: { ...rec, body: rec.body?.slice(0, 4000) } }));
    while (keep.length && !save(dk(d, "recs"), keep)) keep = keep.slice(Math.floor(keep.length / 2));
  }, 400);
}

// Channels, leaders and who is waiting, derived from a desktop's records on each render (a few hundred records: cheap).
function derive(d = A) {
  const channels = new Map(), byPo = new Map();
  for (const c of d.meta.channels ?? []) { const x = { ...c, hub: c.po, leaders: new Set(), last: null }; channels.set(c.id, x); byPo.set(c.po, x); }
  const hubChan = (po) => {
    let c = byPo.get(po);
    if (!c) { c = { id: po, name: po, hub: po, po, leaders: new Set(), last: null, guess: true }; channels.set(po, c); byPo.set(po, c); }
    return c;
  };
  const leaders = new Map(), hubs = new Map();
  // a channel deleted at the desk: its room's records stay hidden, even when its coordinator runs again (the desk's deletedRooms)
  const gone = new Set((d.meta.gone ?? []).filter((po) => !byPo.has(po)));
  const leader = (name) => { let L = leaders.get(name); if (!L) leaders.set(name, (L = { name, recs: [], chan: null, open: null, last: null })); return L; };
  const reacts = [], subRecs = new Map();
  const hide = hiddenLeads(d.recs, { left: d.meta.left, gone, live: new Set(channels.keys()), hubOf: d.meta.hubOf, roster: d.meta.roster }); // #420/#421
  for (const r of d.recs) {
    if (r.kind === "react") { if (r.emoji || r.op === "clear") reacts.push({ actor: r.agent, at: r.at, emoji: r.emoji, op: r.op, pid: r.file === "po" ? r.pid : undefined }); continue; }
    if (r.file === "po" && gone.has(r.agent.slice(3))) continue;
    if (r.file === "po") {
      const po = r.agent.slice(3), c = hubChan(po);
      (hubs.get(po) ?? hubs.set(po, []).get(po)).push(r);
      if (r.kind === "fwd" && !hide.has(r.to)) { const L = leader(r.to); L.chan ??= c.id; c.leaders.add(r.to); }
      if (((r.kind === "me" && !r.hc) || r.kind === "say") && !relayDup(r, d)) c.last = r;
      continue;
    }
    if (hide.has(r.agent)) continue;
    if (SUB_REC_KINDS.has(r.kind)) { (subRecs.get(r.agent) ?? subRecs.set(r.agent, []).get(r.agent)).push(r); continue; } // a worker's subagent talk: bubbles in its thread only
    const L = leader(r.agent);
    L.recs.push(r);
    if (ALERT_KINDS.has(r.kind)) L.rep = r; // #324 the newest report, for leaderAlert
    if (!isNote(r)) L.last = r;
    const c = (r.channel && channels.get(r.channel)) || (r.po && !gone.has(r.po) && hubChan(r.po)) || null;
    if (c) { L.chan = c.id; c.leaders.add(r.agent); }
    if (r.kind === "decision" || r.kind === "verify") L.open = r; else if (r.kind === "answered") L.open = null;
  }
  for (const name of Object.keys(d.meta.roster ?? {})) {
    if (hide.has(name)) continue;
    const L = leader(name), po = gone.has(d.meta.hubOf?.[name]) ? "" : d.meta.hubOf?.[name];
    if (po && !L.chan) { const c = hubChan(po); L.chan = c.id; c.leaders.add(name); }
  }
  const subt = new Map(); // #492 a coordinator subagent's own thread: no reports, so no leader (never in a channel's worker list)
  for (const [name, list] of subRecs) { const L = leaders.get(name); if (L) L.subs = list; else if (isSubThread(name)) subt.set(name, { name, recs: [], subs: list, open: null }); }
  // #329/#377 like the desk (waitAnswered): a later button answer from this phone (확인 완료, a choice) closes the leader's wait; a chat line does not.
  // A failed send is no answer. A newer report waits again.
  const toAt = new Map(), mark = (n, at) => { if (n && at > (toAt.get(n) ?? 0)) toAt.set(n, at); };
  for (const m of d.mine) if (m.btn && !m.failed && m.status?.startsWith("전달")) mark(m.key.startsWith("ag:") ? m.key.slice(3) : m.to?.direct ? m.to.agent : "", m.at);
  // the card itself keeps its buttons (L.ask) until the leader closes it or asks again: a button answer ends the 답 기다림 only
  for (const L of leaders.values()) { L.ask = L.open; if (L.open && (toAt.get(L.name) ?? 0) > L.open.at) L.open = null; }
  for (const c of channels.values()) for (const n of c.leaders) { const r = leaders.get(n)?.last; if (r && (!c.last || r.at > c.last.at)) c.last = r; }
  const ans = new Map(), hcSays = new Map(), placed = new Set(), hcPlaced = new Set(); // hcPlaced: says shown in a leader's thread
  for (const hub of hubs.values()) {
    const p = pairSays(hub);
    for (const [say, me] of p.ans) { (ans.get(me) ?? ans.set(me, []).get(me)).push(say); placed.add(say); }
    // a reply to a leader's <hc> goes to that leader's thread when it is a leader of this desktop (a bare terminal id stays in the channel)
    if (!coordMode()) for (const [say, from] of p.hcFrom) if (leaders.get(from)?.recs.length) { (hcSays.get(from) ?? hcSays.set(from, []).get(from)).push(say); placed.add(say); hcPlaced.add(say); }
  }
  // #324 every 코디네이터 bubble in the channel (not one shown in a leader's thread) can start a thread, answers to the person's lines too.
  // #324 the 코디네이터 bubble threads: which `me` lines are replies in a bubble's thread (by their context line), per hub
  const pthOf = new Map(), pthBy = new Map();
  if (!coordMode()) for (const hub of hubs.values()) { const t = poThreads(hub, hcPlaced); for (const [k, v] of t.of) pthOf.set(k, v); for (const [k, v] of t.byRoot) pthBy.set(k, v); }
  const lastFwd = new Map(); // #329 per hub and leader, the newest hand-over: the desk shows one thread row per leader, so the chip sits there only
  for (const [po, hub] of hubs) for (const r of hub) if (r.kind === "fwd") lastFwd.set(`${po}|${r.to}`, r);
  const D = { channels, leaders, subt, hubs, ans, hcSays, placed, hcPlaced, lastFwd, pthOf, pthBy };
  D.rx = reactions(d, D, reacts);
  if (d === A) lastD = D;
  return D;
}
// Emoji under the person's bubbles and who works on them (chat.js reactModel), from the leaders' and hubs' reactions and the desk's live state.
// A channel line goes to its hub ("po:<id>") and to each leader it was handed to; a direct message to its leader once delivered;
// a channel message from this phone counts only until the hub writes it back (then the hub's line stands for it).
function reactions(d, D, reacts) {
  const msgs = [], lastReply = {};
  for (const [po, hub] of D.hubs) {
    const actor = `po:${po}`, fw = new Map();
    for (const r of hub) {
      if (r.kind === "fwd" && r.pid) (fw.get(r.pid) ?? fw.set(r.pid, new Set()).get(r.pid)).add(r.to);
      if (r.kind === "say") lastReply[actor] = r.at;
    }
    for (const r of hub) if (r.kind === "me" && !r.hc && !relayDup(r, d)) {
      msgs.push({ id: r, at: r.at, actor, pid: r.pid });
      for (const to of fw.get(r.pid) ?? []) msgs.push({ id: r, at: r.at, actor: to });
    }
  }
  for (const L of D.leaders.values()) if (L.last) lastReply[L.name] = L.last.at;
  for (const m of d.mine) {
    if (m.failed || !m.status?.startsWith("전달")) continue;
    if (m.key.startsWith("ag:")) msgs.push({ id: m, at: m.at, actor: m.key.slice(3) });
    else if (m.to?.direct && m.to.agent) msgs.push({ id: m, at: m.at, actor: m.to.agent });
    else if (m.key.startsWith("ch:") && !mineMatched(D, m)) { const c = D.channels.get(m.key.slice(3)); if (c) msgs.push({ id: m, at: m.at, actor: `po:${c.hub}` }); }
  }
  for (const x of d.deskmine ?? []) if (x.status === "sent") msgs.push({ id: deskMsgOf(d, x), at: x.ms, actor: x.to });
  return reactModel(msgs, reacts, lastReply, d.live ?? {});
}
// one object per desk record per desktop, so reactions and rows refer to the same message across renders
const deskMsgs = new WeakMap();
function deskMsgOf(d, x) {
  let m = deskMsgs.get(x);
  if (!m) deskMsgs.set(x, (m = deskMsg(x)));
  return m;
}
// A channel message from this phone that the hub already wrote back as its own "me" line.
function mineMatched(D, m) {
  const c = D.channels.get(m.key.slice(3));
  return (D.hubs.get(c?.hub) ?? []).some((r) => r.kind === "me" && !r.hc && r.at >= m.at - 60e3 && mineSame(r.body, m.text));
}
// #368 does the person's own bubble for `name` (sent from this phone, or from the desk) already carry this answer text (an attachment line aside)? `at`: when the hub wrote it.
const ownAnswer = (name, text, at, d = A) => ownAnswerIn(d.mine, d.deskmine, name, text, at);
// #483 the hub's copy of an answer's relay line (r.relay = the agent it was for) when this phone or the desk already shows that answer as the person's own bubble
const relayDup = (r, d = A) => relayDupIn(r, d.mine, d.deskmine);
// Leaders with an open decision or verify from the last 7 days: the home "답 기다림" list and the app badge.
const waitingOf = (D) => [...D.leaders.values()].filter((L) => L.open && Date.now() - L.open.at < 7 * 86400e3).sort((a, b) => b.open.at - a.open.at);
const waitN = (d) => waitingOf(derive(d)).length;
let badgeN = -1;
// The app badge counts what waits on every desktop.
function appBadge() {
  const n = S.desks.reduce((s, d) => s + waitN(d), 0);
  if (n === badgeN || !("setAppBadge" in navigator)) return;
  badgeN = n;
  try { (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {}); } catch {}
}
const statusOf = (name) => A.meta.roster?.[name] ?? "";
// #493 a channel's workers that exist now (a terminal in the roster); c.leaders also keeps every closed one the channel ever had
const liveWorkers = (c) => workerCounts(c?.leaders, A.meta.roster).live;
// the roster starts as {} and stays so until the first meta of the desktop arrives: nothing is known about terminals then (an empty roster after it is real)
const rosterKnown = (d = A) => d?.meta?.got === true;
const seenAt = (key, d = A) => Math.max(d.seen[key] ?? 0, d.first);
// #324 the service worker closes the notifications of leaders read since they came (sw.js closeRead), here or (through "seen") elsewhere.
function swRead(d = A) {
  const rd = {};
  for (const [k, v] of Object.entries(d.seen ?? {})) if (k.startsWith("ag:")) rd[k.slice(3)] = v;
  try { navigator.serviceWorker?.ready.then((g) => g.active?.postMessage({ t: "read", r: d.r, rd })).catch(() => {}); } catch {}
}
// #289 the bridge keeps what was read for the other phones of this desk (remote/seen.json); at most one post per conversation per 5 s.
const seenPosted = new Map();
function markSeen(key) {
  const at = Date.now();
  A.seen[key] = at; save(dk(A, "seen"), A.seen); swRead(A);
  if (key.startsWith("ag:")) thLastRead(key.slice(3));
  const pk = `${A.r}|${key}`;
  if (A.linked && A.desk && at - (seenPosted.get(pk) ?? 0) > 5000) { seenPosted.set(pk, at); post(A, { t: "seen", k: key, at }).catch(() => {}); }
}
// an answered mark or a raw 자동 전달 is no reply: never unread, never a leader's last word (the desk's isAuto)
const isNote = (r) => r.kind === "answered" || r.kind === "auto";
const unreadLeader = (L, d = A) => L.recs.filter((r) => r.at > seenAt(`ag:${L.name}`, d) && !isNote(r)).length;
function unreadChan(c, D, d = A) {
  const since = seenAt(`ch:${c.id}`, d);
  let n = (D.hubs.get(c.hub) ?? []).filter((r) => r.kind === "say" && r.at > since).length;
  for (const name of c.leaders) { const L = D.leaders.get(name); if (L) n += L.recs.filter((r) => r.at > Math.max(since, seenAt(`ag:${name}`, d)) && !isNote(r)).length; }
  return n;
}
// #324 mute (Slack's 알림 끄기): the bridge keeps ~/.herdr-inbox/mute.json, shared with the desk, and sends it in meta. A muted channel or leader
// sends no push, is dimmed with 🔕 and leaves the unread dot alone; its own unread count still shows.
const cleanMute = (m) => ({ channels: Array.isArray(m?.channels) ? m.channels.filter((x) => typeof x === "string").slice(0, 200) : [],
  leads: Array.isArray(m?.leads) ? m.leads.filter((x) => typeof x === "string").slice(0, 200) : [] });
const mutedChan = (id, d = A) => Boolean(d.meta.mute?.channels.includes(id));
const mutedLead = (name, d = A) => Boolean(d.meta.mute?.leads.includes(name));
// #324 notify level: 모든 메시지 (the bridge's notify.json, sent as meta.loud) / 결정·확인만 (the default) / 끔 (mute).
const loudOf = (kind, id, d = A) => Boolean(d.meta.loud?.[kind === "channel" ? "channels" : "leads"]?.includes(id));
const levelOf = (kind, id, d = A) => ((kind === "channel" ? mutedChan(id, d) : mutedLead(id, d)) ? "off" : loudOf(kind, id, d) ? "all" : "key");
const LEVEL_TXT = { all: "🔔 모든 메시지", key: "❗ 결정·확인만 (기본)", off: "🔕 끔" };
function setLevel(kind, target, level) {
  if (!A.linked || !A.desk) { alert("데스크톱이 연결되어 있을 때 바꿀 수 있습니다"); return; }
  const key = kind === "channel" ? "channels" : "leads", m = cleanMute(A.meta.mute), l = cleanMute(A.meta.loud);
  const put = (o, on) => { o[key] = on ? [...new Set([...o[key], target])] : o[key].filter((x) => x !== target); };
  put(m, level === "off"); put(l, level === "all");
  A.meta.mute = m; A.meta.loud = l; render(); // the bridge's next meta confirms it
  post(A, { t: "level", kind, target, level }).catch(() => {});
}
function levelItems(item, kind, id) {
  const cur = levelOf(kind, id);
  return ["all", "key", "off"].map((lv) => item(`${LEVEL_TXT[lv]}${lv === cur ? "  ✓" : ""}`, () => { if (lv !== cur) setLevel(kind, id, lv); }));
}
const muteMark = () => { const t = h("span", "mutem", "🔕"); t.title = "알림 꺼짐"; return t; };
// #493 the channel info sheet's top: the coordinator's AI and state, the live workers per AI, and who works now with what each does.
function chanInfo(c) {
  if (!c) return [];
  const live = A.live ?? {}, po = live[`po:${c.hub}`], lw = liveWorkers(c);
  const ai = po ? [kindBadge(po.k, po.md) || "AI 모름", workLabel(po) || "대기"].join(" · ") : A.desk ? "꺼져 있음" : "";
  const wk = kindCounts(lw.map((x) => live[x]?.k)), rows = workingNow([`po:${c.hub}`, ...lw], live, (a) => (a.startsWith("po:") ? "코디네이터" : short(a)));
  return [
    ai ? h("p", "", h("b", "", "코디네이터"), ` · ${ai}`) : null,
    h("p", "", h("b", "", `워커 ${lw.length}명`), wk ? ` · ${wk}` : "", h("span", "mut", " (지금 켜져 있는 워커)")),
    h("div", "sgroup", "지금 일하는 중"),
    ...(rows.length ? rows.map((r) => h("p", "", h("b", "", r.who), ` · ${r.what}`, r.step ? h("span", "mut", ` — ${r.step}`) : null)) : [h("p", "mut", "지금 일하는 곳이 없습니다")]),
  ].filter(Boolean);
}
// The title of a channel or leader view opens its details, like Slack's channel name: what it is, and its notify level.
function detailSheet(D) {
  const v = S.view, { sh, item } = sheet();
  if (v.type === "chan" || v.type === "pthread") {
    const c = D.channels.get(v.id);
    sh.append(h("div", "shead", `# ${c?.name ?? v.id}`), h("div", "cinfo", ...chanInfo(c), h("p", "", "알림 받을 범위")));
    sh.append(...levelItems(item, "channel", v.id));
    if (c && !c.guess) sh.append(...chanActs(c));
  } else if (v.type === "lead") {
    const L = D.leaders.get(v.name), con = L?.chan && levelOf("channel", L.chan);
    sh.append(h("div", "shead", short(v.name)), h("div", "cinfo", h("p", "", L?.chan ? `# ${D.channels.get(L.chan)?.name ?? L.chan} 채널의 워커` : "채널 밖 워커"),
      con === "off" ? h("p", "", "채널 알림이 꺼져 있어 이 워커도 알리지 않습니다") : con === "all" ? h("p", "", "채널이 모든 메시지를 알려 이 워커도 모두 알립니다") : null,
      h("p", "", "알림 받을 범위")));
    sh.append(...levelItems(item, "lead", v.name), h("div", "sgroup", "세션 관리"), item("🚪 세션 나가기", () => leaveLead(L, v.name), "bad"));
  }
}
// #421 세션 나가기 (Slack's leave): the desk moves the session's log into its archive; it leaves the lists and the unread counts, and 나간 세션 brings it back.
function leaveLead(L, name) {
  if (L?.open) { alert("답을 기다리는 결정·확인 요청이 있어 나갈 수 없습니다"); return; }
  if (["working", "blocked"].includes(statusOf(name))) { alert("작업 중인 세션은 나갈 수 없습니다. 작업이 끝난 뒤 나가세요"); return; }
  if (confirm(`${short(name)} 세션에서 나갈까요? 목록과 안 읽음에서 빠지고, 홈의 나간 세션에서 되돌릴 수 있습니다`)) deskAct("lead-leave", { name }, "세션 나가기");
}
// #420 모두 읽음: every channel and leader of this desktop with something unread is read now (each mark reaches the desk and the other phones like an opened one).
function markAllRead(D) {
  for (const c of D.channels.values()) if (unreadChan(c, D)) markSeen(`ch:${c.id}`);
  for (const L of D.leaders.values()) if (unreadLeader(L)) markSeen(`ag:${L.name}`);
  render();
}
// ---- #324 desk actions from the phone: 채널 추가 / 편집 / 보관 / 삭제, 코디네이터 켜기 / 새로 시작, Claude 새로 시작, 원격 연결 켜기 ----------------------
// Only the desk can run them: the bridge writes the request for the desk ({t:"act"}, answered {t:"actack"} with its id) and the desk's answer comes back
// in {t:"deskact"}; this phone shows the answers to its own requests as a toast.
const ACT_SLOW_MS = 30000;
function deskAct(kind, fields, what) {
  if (!A.linked || !A.desk) { alert("데스크톱이 연결되어 있을 때 할 수 있습니다"); return; }
  const rid = `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  A.actReq.set(rid, what);
  post(A, { t: "act", rid, kind, ...fields }).then(() => toast(`데스크톱에 요청했습니다: ${what}`)).catch(() => { A.actReq.delete(rid); toast("보내지 못했습니다. 연결을 확인하세요"); });
}
const poLive = (c) => Boolean(A.live?.[`po:${c.hub}`]);
// #427 코디네이터 끄기: like the desk's menu, a second question when workers of the channel are busy.
const busyWorkers = (c) => [...(c.leaders ?? [])].filter((name) => statusOf(name) === "working").length;
function chanStop(c, why) {
  const busy = busyWorkers(c);
  if (confirm(`${why}${busy ? `\n워커 ${busy}명이 일하는 중입니다.` : ""}`)) deskAct("ch-stop", { ch: c.id }, "코디네이터 끄기");
}
function chanActs(c) {
  const { item } = sheetItem(), live = poLive(c), arch = (A.arch ?? []).includes(c.po);
  const ask = (q, fn) => () => { if (confirm(q)) fn(); };
  return [
    h("div", "sgroup", "채널 관리"),
    item("✏️ 이름·설명 바꾸기", () => chanEdit(c)),
    live ? null : item("▶️ 코디네이터 켜기", ask(`#${c.name}에 코디네이터를 켤까요? 데스크톱에 새 터미널이 열립니다`, () => deskAct("med-on", { ch: c.id }, "코디네이터 켜기"))),
    live ? item("🔄 코디네이터 새로 시작", ask("코디네이터를 새로 시작할까요? (/clear 후 다시 시작합니다. 워커는 그대로입니다)", () => deskAct("med-restart", { ch: c.id }, "코디네이터 새로 시작"))) : null,
    item("♻️ Claude 새로 시작", ask("코디네이터 터미널의 Claude를 끄고 새로 시작할까요?", () => deskAct("claude-restart", { ch: c.id }, "Claude 새로 시작"))),
    live ? item("⏻ 코디네이터 끄기", () => chanStop(c, `#${c.name}의 코디네이터를 끌까요? 데스크톱의 코디네이터 터미널 창이 닫힙니다`)) : null,
    live ? item("📡 원격 연결 켜기", ask("코디네이터에 Remote Control을 켤까요?", () => deskAct("remote-on", { ch: c.id }, "원격 연결 켜기"))) : null,
    arch ? item("📤 보관에서 꺼내기", () => deskAct("ch-arch", { ch: c.id, on: false }, "채널 꺼내기"))
      : live ? null : item("📦 채널 보관", ask(`#${c.name}을 보관할까요?`, () => deskAct("ch-arch", { ch: c.id, on: true }, "채널 보관"))),
    item("🗑 채널 지우기", live ? () => chanStop(c, "실행 중인 코디네이터가 연결돼 있어 바로 지울 수 없습니다. 코디네이터를 끄고 지울까요? (끈 뒤 한 번 더 지우기를 누르세요)") : ask(`#${c.name} 채널을 지울까요? 대화 기록은 지우지 않습니다`, () => deskAct("ch-del", { ch: c.id }, "채널 지우기")), "bad"),
  ].filter(Boolean);
}
// item() of sheet() for rows built before the sheet opens: closes whichever sheet holds it.
function sheetItem() {
  return { item: (label, fn, cls = "") => { const b = h("button", "item " + cls, label); b.onclick = () => { b.closest(".sheet-bg")?.remove(); fn(); }; return b; } };
}
// 새 채널 / 채널 편집: one sheet with a name box (and the spaces as chips, or the description box).
function chanForm(title, init, onOk) {
  const { sh } = sheet();
  const name = h("input", "fin"); name.placeholder = "채널 이름"; name.value = init.name ?? ""; name.maxLength = 80;
  sh.append(h("div", "shead", title), h("label", "flab", "이름"), name);
  let desc = null, space = "";
  if (init.edit) { desc = h("input", "fin"); desc.placeholder = "무엇을 하는 채널인지 한 줄로 (선택)"; desc.value = init.desc ?? ""; desc.maxLength = 300; sh.append(h("label", "flab", "설명"), desc); }
  else {
    const chips = h("div", "chips");
    const draw = () => { chips.replaceChildren(...[{ id: "", name: "스페이스 없음" }, ...(A.spaces ?? [])].map((x) => { const b = h("button", "chip" + (x.id === space ? " on" : ""), x.name); b.type = "button"; b.onclick = () => { space = x.id; draw(); }; return b; })); };
    draw();
    sh.append(h("label", "flab", "스페이스"), chips, h("p", "fnote", "채널은 이름과 스페이스만 기록합니다. 코디네이터는 채널을 연 뒤 ‘코디네이터 켜기’로 켭니다."));
  }
  const ok = h("button", "item prim", init.edit ? "저장" : "만들기");
  ok.onclick = () => { const n = name.value.trim(); if (!n) { name.focus(); return; } sh.closest(".sheet-bg")?.remove(); onOk({ name: n, desc: desc ? desc.value : "", space }); };
  sh.append(ok);
  setTimeout(() => name.focus(), 50);
}
const chanAdd = () => chanForm("새 채널", {}, (f) => deskAct("ch-add", { name: f.name, ...(f.space ? { space: f.space } : {}) }, `#${f.name} 만들기`));
// #362 스페이스: a new space in a folder typed here, or 폴더 바꾸기 of a space (the desk makes a space in the new folder, moves its channels, and closes
// the old one when asked and no agent works there). The folder is a path on the desktop: "/..." or "~/..." (the desktop's home).
const folderOk = (f) => /^(\/|~(\/|$))/.test(f) && !/[\x00-\x1f\x7f]/.test(f);
function folderBox(init) {
  const box = h("input", "fin"); box.placeholder = "/Users/나/repo 또는 ~/repo"; box.value = init ?? ""; box.maxLength = 1024;
  box.autocapitalize = "off"; box.autocomplete = "off"; box.spellcheck = false;
  const seen = [...new Set((A.spaces ?? []).map((x) => x.folder).filter(Boolean))].slice(0, 8);
  const chips = h("div", "chips");
  chips.append(...seen.map((f) => { const b = h("button", "chip", f.split("/").filter(Boolean).pop() || f); b.type = "button"; b.title = f; b.onclick = () => { box.value = f; box.focus(); }; return b; }));
  return { box, chips: seen.length ? chips : null };
}
function spaceAdd() {
  const { sh } = sheet();
  const name = h("input", "fin"); name.placeholder = "비우면 폴더 이름"; name.maxLength = 80;
  const { box, chips } = folderBox("");
  sh.append(h("div", "shead", "새 스페이스"), h("label", "flab", "작업 폴더 (데스크톱 경로)"), box, ...(chips ? [h("p", "fnote", "지금 스페이스들의 폴더 (눌러서 채우기)"), chips] : []), h("label", "flab", "이름"), name);
  const ok = h("button", "item prim", "만들기");
  ok.onclick = () => {
    const f = box.value.trim(), n = name.value.trim();
    if (!folderOk(f)) { alert("폴더는 / 또는 ~ 로 시작하는 전체 경로로 쓰세요"); box.focus(); return; }
    sh.closest(".sheet-bg")?.remove();
    deskAct("sp-add", { folder: f, ...(n ? { name: n } : {}) }, `스페이스 만들기 (${f})`);
  };
  sh.append(ok);
  setTimeout(() => box.focus(), 50);
}
function spaceFolderForm() {
  const list = A.spaces ?? [];
  if (!list.length) { alert("데스크톱에 이 컴퓨터의 스페이스가 없습니다"); return; }
  const { sh } = sheet();
  let pick = list[0];
  const { box, chips } = folderBox(pick.folder ?? "");
  const cur = h("p", "fnote", ""), busy = h("p", "fnote", "");
  const close = h("input"); close.type = "checkbox"; close.checked = true;
  const spChips = h("div", "chips");
  const draw = () => {
    spChips.replaceChildren(...list.map((x) => { const b = h("button", "chip" + (x.id === pick.id ? " on" : ""), x.name); b.type = "button"; b.onclick = () => { pick = x; box.value = x.folder ?? ""; draw(); }; return b; }));
    cur.textContent = `지금 폴더: ${pick.folder || "홈"}`;
    busy.textContent = pick.busy ? "⚠️ 지금 에이전트가 일하고 있어 예전 스페이스는 닫지 않고 남겨 둡니다" : "";
  };
  draw();
  const closeRow = h("label", "fnote", close, " 옮긴 뒤 예전 스페이스 닫기 (에이전트가 일하지 않을 때만)");
  sh.append(h("div", "shead", "스페이스 폴더 바꾸기"), h("label", "flab", "스페이스"), spChips, cur, h("label", "flab", "새 작업 폴더 (데스크톱 경로)"), box, ...(chips ? [chips] : []), closeRow, busy,
    h("p", "fnote", "폴더는 만든 뒤 바꿀 수 없어, 새 폴더에 같은 이름의 스페이스를 만들고 채널을 그리로 옮깁니다. 코디네이터는 새 스페이스에서 다시 켜야 합니다."));
  const ok = h("button", "item prim", "바꾸기");
  ok.onclick = () => {
    const f = box.value.trim();
    if (!folderOk(f)) { alert("폴더는 / 또는 ~ 로 시작하는 전체 경로로 쓰세요"); box.focus(); return; }
    if (f === (pick.folder ?? "")) { alert("지금과 같은 폴더입니다"); return; }
    if (!confirm(`‘${pick.name}’ 스페이스를 ${f} 폴더로 바꿀까요?${close.checked ? " 예전 스페이스의 터미널은 닫힙니다." : ""}`)) return;
    sh.closest(".sheet-bg")?.remove();
    deskAct("sp-folder", { space: pick.id, folder: f, on: close.checked }, `‘${pick.name}’ 폴더 바꾸기`);
  };
  sh.append(ok);
}
const chanEdit = (c) => chanForm(`# ${c.name} 편집`, { edit: true, name: c.name, desc: c.desc ?? "" }, (f) => deskAct("ch-edit", { ch: c.id, name: f.name, desc: f.desc }, "채널 편집"));
// The desk's answers: a toast for each one this phone asked for (an answer seen once is not shown again).
function actAnswers(d, list) {
  for (const x of list) {
    if (!d.actWait.has(x.id)) continue;
    d.actWait.delete(x.id);
    if (d === A) toast(`${x.bad ? "⚠️" : "✅"} ${x.text}`);
  }
}
// Everything unread on a desktop: its channels plus the leaders outside any channel (the desktop sheet's dot).
function unreadAll(d, D) {
  let n = 0;
  for (const c of D.channels.values()) if (!mutedChan(c.id, d)) n += unreadChan(c, D, d); // #324 muted ones never light the dot, like Slack
  for (const L of D.leaders.values()) if (!L.chan && !mutedLead(L.name, d)) n += unreadLeader(L, d);
  return n;
}

// ---- rendering pieces -------------------------------------------------------------------------------------------------------
function avatar(name, cls = "") {
  const a = h("span", "av " + cls, name === "코디네이터" ? "◆" : (short(name).match(/[A-Za-z0-9가-힣]/)?.[0] ?? "?").toUpperCase());
  a.style.setProperty("--h", name === "코디네이터" ? 262 : hue(name));
  return a;
}
const dot = (status) => h("span", `dot ${status || "off"}`);
// #324 (Slack presence for AI sessions): a leader gone without a 완료 report gets a red dot; one working for a long time says how long (chat.js leaderAlert)
const ALERT_KINDS = new Set(["start", "resume", "decision", "verify", "done", "stop"]);
let lastD = null; // the newest derive() of the desktop on screen
function alertOf(name) {
  const r = lastD?.leaders.get(name)?.rep;
  if (!rosterKnown()) return null; // no roster yet: nothing is known about terminals
  return leaderAlert({ status: statusOf(name), prompt: A.live?.[name]?.p, last: r?.kind ?? "", lastAt: r?.at ?? 0 });
}
// #448 the AI behind a live terminal (the bridge's live k / md) as the desk's small badge ("Codex gpt-5.5"); none while the desk does not know it.
const kindOfLive = (key) => (A.live?.[key]?.k ? key : "");
function kindTag(key, tip = "") {
  const t = key ? A.live?.[key] : null, text = t ? kindBadge(t.k, t.md) : "";
  if (!text) return null;
  const b = h("span", `kbadge k-${t.k}`, text);
  b.title = `${tip ? `${tip}: ` : ""}${KIND_FULL[t.k]}${t.md ? ` · ${t.md}` : ""}`;
  return b;
}
const ldot = (name) => { const a = alertOf(name); return a?.key === "gone" ? h("span", "dot gone") : dot(statusOf(name)); };
const pill = (kind) => (KIND[kind] ? h("span", `pill ${KIND_CLS[kind] ?? "gray"}`, KIND[kind]) : null);

// Inline: **bold**, `code`, [label](url) and bare links. A "`🤖 name`" code span is a leader pill (chat.js mentionPills / chatPills, like the desk).
// Only http(s) targets become links; any other target (a desk file:/// path) shows its label only.
const INLINE_RE = /(\[[^\]\n]{0,300}\]\([^)\s]{0,2000}\)|\*\*[^*\n]+\*\*|`[^`\n]+`|https?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?])/g;
const codeOrPill = (c) => (c.startsWith(`${PILL_BOT} `) ? h("span", "mention", c) : h("code", "", c));
function inline(el, text) {
  text = String(text ?? "");
  let i = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    if (m.index > i) el.append(text.slice(i, m.index));
    const t = m[0];
    if (t.startsWith("[")) {
      const [, lab, url] = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(t);
      const code = /^`([^`]+)`$/.exec(lab), kid = code ? codeOrPill(code[1]) : lab;
      if (/^https?:\/\//i.test(url)) { const a = h("a", /^#\d+$/.test(lab) ? "issue" : "", kid); a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer"; el.append(a); }
      else el.append(kid);
    } else if (t.startsWith("**")) el.append(inline(h("b", ""), t.slice(2, -2)));
    else if (t.startsWith("`")) el.append(codeOrPill(t.slice(1, -1)));
    else { const a = h("a", "", t); a.href = t; a.target = "_blank"; a.rel = "noopener noreferrer"; el.append(a); }
    i = m.index + t.length;
  }
  if (i < text.length) el.append(text.slice(i));
  return el;
}
// Pills (the desk's #226 / #304): set once per render from the desktop's leaders and the GitHub links of its reports (pillCtx).
// mentionPills only runs on chat lines (`at`), like the desk; chatPills on every line. Converted lines are cached per context.
let PX = { names: [], repo: "", repos: [], label: (n) => n, sig: "", cache: new Map() };
function pillCtx(D) {
  const names = [...D.leaders.keys()].filter((n) => /^(?:lead|dev)-[a-z0-9_-]+$/.test(n));
  const links = A.recs.map((r) => r.link).filter((l) => typeof l === "string");
  const repo = pillRepo(links), repos = pillRepos(links), labels = names.map((n) => short(n));
  const sig = `${repo}\u0001${repos.join(",")}\u0001${names.join(",")}\u0001${labels.join(",")}`;
  if (sig !== PX.sig) PX = { names, repo, repos, label: (n) => short(n), sig, cache: new Map() };
}
function pillLine(line, at) {
  const k = `${at ? 1 : 0}${line}`, c = PX.cache;
  let r = c.get(k);
  if (r === undefined) {
    // an older Safari (before 16.4) cannot build the pill regex (lookbehind): the line stays plain rather than the screen failing
    try { r = chatPills(at ? mentionPills(line, PX.names, PX.label) : line, PX).s; } catch { r = line; }
    if (c.size > 3000) c.clear();
    c.set(k, r);
  }
  return r;
}
async function copyText(t, btn) {
  try {
    await navigator.clipboard.writeText(t);
    if (btn) { btn.textContent = "복사됨"; setTimeout(() => (btn.textContent = "복사"), 1500); } else toast("복사했습니다");
  } catch { toast("복사하지 못했습니다"); }
}
// Blocks: ``` fences (with a 복사 button), # headings, - / 1. bullets, paragraphs. The desk's attachment lines become chips.
// at: a chat line (the 코디네이터's or the person's words), where "@lead-x" becomes a pill.
function md(text, { at = false } = {}) {
  const box = h("div", "md"), chips = [];
  const lines = String(text ?? "").split("\n");
  let para = null, list = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const att = raw.trim().match(ATTACH_RE);
    if (att) { chips.push(attachChip(att[1], att[2])); continue; }
    if (/^\s*(?:```|~~~)/.test(raw)) {
      const code = [], end = raw.trim().slice(0, 3);
      for (i++; i < lines.length && !lines[i].trim().startsWith(end); i++) code.push(lines[i]);
      const src = code.join("\n"), cp = h("button", "copy", "복사");
      cp.onclick = (e) => { e.stopPropagation(); copyText(src, cp); };
      box.append(h("div", "codebox", h("pre", "", h("code", "", src)), cp)); para = list = null; continue;
    }
    const line = raw.trim() ? pillLine(raw, at) : raw;
    if (!line.trim()) { para = list = null; continue; }
    const hd = line.match(/^\s*(#{1,4})\s+(.*)/);
    if (hd) { box.append(inline(h("div", `hd h${hd[1].length}`), hd[2])); para = list = null; continue; }
    const li = line.match(/^(\s*)([-*•]|\d{1,2}[.)])\s+(.*)/);
    if (li) {
      if (!list) { list = h("ul", ""); box.append(list); para = null; }
      const item = inline(h("li", li[1].length >= 2 ? "sub" : ""), li[3]);
      if (/\d/.test(li[2])) { item.dataset.n = li[2]; item.classList.add("num"); }
      list.append(item); continue;
    }
    if (list && /^\s{2,}\S/.test(line)) { inline(list.lastChild, " " + line.trim()); continue; }
    if (!para) { para = h("p", ""); box.append(para); list = null; } else para.append(h("br"));
    inline(para, line);
  }
  if (chips.length) box.append(h("div", "chips", ...chips));
  return box;
}
function attachChip(kind, p) {
  const name = kind === "image" ? "사진" : String(p).split("/").pop().replace(/^[0-9a-f]{8}-/, "");
  const img = kind === "image" ? imgNameOf(p) : "";
  if (!img) return h("span", "att", kind === "image" ? "📷 " : "📎 ", name);
  // #289: a picture of the desk's picture folder opens full screen (the bridge sends only files of that folder)
  return imgChip(img, "사진");
}
function imgChip(name, label) {
  const b = h("button", "att tap", "📷 ", label);
  b.type = "button"; b.setAttribute("aria-label", `${label} 크게 보기`);
  b.onclick = (e) => { e.stopPropagation(); openImage(name); };
  return b;
}
// #325: which long messages the person opened, kept across redraws (a redraw rebuilds every bubble, which used to fold them again)
const openFolds = new Set();
const foldKey = (s) => { let x = 0; for (let i = 0; i < s.length; i++) x = (Math.imul(x, 31) + s.charCodeAt(i)) | 0; return `${s.length}:${x}`; };
function foldable(node, text, full) {
  const s = String(text ?? "");
  if (s.length <= 420 && s.split("\n").length <= 9) return node;
  node.classList.add("fold");
  const k = foldKey(s), was = openFolds.has(k);
  if (was) node.classList.add("open");
  const more = h("button", "more", was ? "접기" : "더 보기");
  more.onclick = () => {
    const open = node.classList.toggle("open"); more.textContent = open ? "접기" : "더 보기";
    if (open) { openFolds.add(k); if (openFolds.size > 200) openFolds.delete(openFolds.values().next().value); } else openFolds.delete(k);
  };
  const acts = h("div", "fold-acts", more);
  if (full) { const b = h("button", "more", "전체 보기"); b.onclick = full; acts.append(b); }
  return h("div", "", node, acts);
}
// Full-screen reader for a long report (and the picture viewer, the terminal view). It takes a history entry, so the back gesture closes it.
let readerEl = null;
const closeReader = () => { const el = readerEl; readerEl = null; el?.remove(); el?.cleanup?.(); };
function overlay(title, sub, body, acts = [], cleanup = null, cls = "") {
  closeReader();
  const x = h("button", "icon-btn", "✕"); x.setAttribute("aria-label", "닫기");
  x.onclick = () => (history.state?.reader ? history.back() : closeReader());
  readerEl = h("div", `reader${cls ? ` ${cls}` : ""}`, h("div", "rbar", h("div", "ttl", h("b", "", title), sub ? h("div", "rsub", ...[].concat(sub)) : null), ...acts, x), body);
  readerEl.cleanup = cleanup;
  document.body.append(readerEl);
  history.pushState({ ...S.view, room: A?.r, reader: true }, "");
  return readerEl;
}
function openReader({ label, at, kind, title, body }) {
  overlay(title || KIND[kind] || "보고", [pill(kind), h("span", "", `${label} · ${dayLabel(at)} ${hm(at)}`)], h("div", "rbody", md(body)));
}
// #289 보고 속 사진 보기: one picture of the desk's picture folder, by its file name, in parts ("imgpart"), shown full screen. Nothing is kept.
function openImage(name) {
  const d = A;
  if (!(d.linked && d.desk)) { toast("데스크톱이 연결돼 있지 않습니다"); return; }
  const id = randomId(6), body = h("div", "rbody imgbox", h("div", "empty", "사진을 받는 중…"));
  let url = "", timer = null;
  const done = (r) => {
    clearTimeout(timer); d.imgWait.delete(id);
    if (!body.isConnected) return;
    if (!r.ok) { body.replaceChildren(h("div", "empty", r.msg)); return; }
    try {
      const parts = r.parts.map((p) => { const s = atob(p), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; });
      url = URL.createObjectURL(new Blob(parts, { type: r.mime }));
      const img = h("img", ""); img.alt = name; img.src = url;
      img.onerror = () => body.replaceChildren(h("div", "empty", "사진을 열지 못했습니다"));
      body.replaceChildren(img);
    } catch { body.replaceChildren(h("div", "empty", "사진을 열지 못했습니다")); }
  };
  d.imgWait.set(id, { acc: {}, done });
  overlay("사진", h("span", "", name), body, [], () => { clearTimeout(timer); d.imgWait.delete(id); if (url) URL.revokeObjectURL(url); }, "imgview");
  timer = setTimeout(() => done({ ok: false, msg: "데스크톱이 답하지 않았습니다" }), 60000);
  post(d, { t: "img", id, name }).catch(() => done({ ok: false, msg: "연결이 끊겼습니다" }));
}
// #289 터미널 보기: the last lines of the 코디네이터's or a leader's terminal; 다시 읽기 reads again.
// 터미널 쓰기 under it: text sent with Enter (hc cannot type without it) and a key bar. The bridge answers with the screen read again.
const TWRITE_WAIT_MS = 70000; // a text send waits while the person drafts at the desk (up to about 60 s)
const SCREEN_AUTO_MS = 3000; // 터미널 보기 reads the screen again by itself while it is open and on screen
// xterm.js (vendor/, MIT) draws the screen as a real terminal grid; loaded on the first 터미널 보기. null when it cannot load (the plain rows are used then).
let xtermP = null;
const loadXterm = () => (xtermP ??= new Promise((ok) => {
  const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "vendor/xterm.css"; document.head.append(css);
  const js = document.createElement("script"); js.src = "vendor/xterm.js";
  js.onload = () => ok(typeof globalThis.Terminal === "function" ? globalThis.Terminal : null);
  js.onerror = () => { xtermP = null; ok(null); };
  document.head.append(js);
}));
const TERM_FONT_MIN = 11, TERM_FONT_MAX = 22; // below 11px the grid is unreadable on a phone; wider screens scroll sideways instead
const termFont = (w, cols) => { const f = load(K.tfont, null); return typeof f === "number" ? Math.max(TERM_FONT_MIN - 3, Math.min(TERM_FONT_MAX, f)) : Math.max(TERM_FONT_MIN, Math.min(13, Math.floor((w / (cols * 0.6)) * 10) / 10)); };
// The screen in the grid: as many columns as its widest row (the desk's width); the font fits the phone but not below TERM_FONT_MIN, or is the size the person picked.
function xtermShow(T, holder, prev, lines) {
  const wide = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}]/u; // two cells each, as the terminal draws them
  const cols = Math.min(220, Math.max(40, ...lines.map((l) => [...l].reduce((n, ch) => n + (wide.test(ch) ? 2 : 1), 0))));
  const w = Math.max(200, holder.clientWidth - 4);
  const fontSize = termFont(w, cols);
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = dark ? { background: "#16181d", foreground: "#e6e6ea", cursor: "#16181d" } : { background: "#fbfbfc", foreground: "#1d1f24", cursor: "#fbfbfc", selectionBackground: "#c9d7ff" };
  let term = prev;
  if (!term) { term = new T({ disableStdin: true, cursorBlink: false, scrollback: 0, fontFamily: "ui-monospace, Menlo, monospace", fontSize, theme, cols, rows: Math.max(1, lines.length) }); term.open(holder); }
  else { term.options.fontSize = fontSize; term.options.theme = theme; }
  term.resize(cols, Math.max(1, lines.length));
  term.reset();
  term.write(lines.join("\r\n"));
  return term;
}
function openScreen(target, title) {
  const d = A, body = h("div", "rbody term"), sub = h("span", "", "읽는 중…");
  const again = h("button", "linkish", "다시 읽기");
  let who = title, status = "";
  const stamp = () => { sub.textContent = `${who}${status ? ` · ${STATUS[status] ?? status}` : ""} · ${hm(Date.now())} 기준`; };
  // the newest answer wins (a read or a write's fresh read), and the output stays scrolled to its end
  // lines wrap to the phone width; tidyScreen drops the desk-wide layout (padding, box borders, long bars, block banners) so nothing wraps into noise
  // each row is its own block so the person's prompts (me), the session's answers (ai) and tool rows (dim) can look different
  let T = null, term = null, holder = null, reading = false, busyWrite = false, lastLines = null;
  loadXterm().then((x) => { T = x; });
  const show = (lines) => {
    if (T) {
      try {
        if (!holder || !holder.isConnected) { holder = h("div", "xt"); term?.dispose?.(); term = null; body.replaceChildren(holder); }
        lastLines = lines;
        term = xtermShow(T, holder, term, lines.length ? lines : ["(빈 화면)"]);
        body.scrollTop = body.scrollHeight;
        return;
      } catch { T = null; term = null; holder = null; }
    }
    const t = tidyScreen(lines), kinds = screenKinds(t);
    body.replaceChildren(t.length ? h("pre", "", ...t.map((l, i) => h("span", `trow${kinds[i] ? ` ${kinds[i]}` : ""}`, l || " "))) : h("pre", "", "(빈 화면)"));
    body.scrollTop = body.scrollHeight;
  };
  const read = async (auto = false) => {
    if (!(d.linked && d.desk)) { if (!auto) body.replaceChildren(h("div", "empty", "데스크톱이 연결돼 있지 않습니다")); holder = null; return; }
    if (reading) return;
    reading = true;
    if (!auto) { again.disabled = true; sub.textContent = "읽는 중…"; }
    try { await readNow(auto); } finally { reading = false; }
  };
  const readNow = async (auto) => {
    const id = randomId(6);
    let r;
    try { r = cleanScreen(await request(d, { t: "screen", id, ...target }, "screen", id, 20000)); } catch (e) { r = { ok: false, msg: e.message, lines: [] }; }
    again.disabled = false;
    if (!body.isConnected) return;
    who = r.who || title; status = r.status; stamp();
    if (!r.ok) { if (!auto) { body.replaceChildren(h("div", "empty", r.msg || "화면을 읽지 못했습니다")); holder = null; } return; }
    show(r.lines);
  };
  again.onclick = () => read();
  const setFont = (f) => { save(K.tfont, f == null ? null : Math.round(Math.max(TERM_FONT_MIN - 3, Math.min(TERM_FONT_MAX, f)) * 2) / 2); if (lastLines && term) show(lastLines); };
  const curFont = () => term?.options?.fontSize ?? termFont(300, 80);
  const fminus = h("button", "linkish tfz", "가−"), fplus = h("button", "linkish tfz", "가+");
  fminus.title = "글자 작게"; fplus.title = "글자 크게"; fminus.onclick = () => setFont(curFont() - 1); fplus.onclick = () => setFont(curFont() + 1);
  fminus.ondblclick = fplus.ondblclick = () => setFont(null);
  let pinch = null;
  const gap = (e) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
  body.addEventListener("touchstart", (e) => { if (e.touches.length === 2) pinch = { d: gap(e), f: curFont() }; }, { passive: true });
  body.addEventListener("touchmove", (e) => { if (pinch && e.touches.length === 2) { e.preventDefault(); const f = pinch.f * gap(e) / pinch.d; if (Math.abs(f - curFont()) >= 0.5) setFont(f); } }, { passive: false });
  body.addEventListener("touchend", (e) => { if (e.touches.length < 2) pinch = null; }, { passive: true });
  const auto = setInterval(() => { if (!body.isConnected) { clearInterval(auto); term?.dispose?.(); return; } if (document.visibilityState === "visible" && !busyWrite) read(true); }, SCREEN_AUTO_MS);

  // one write: {text} or {key}. Resolves to the cleaned ack, or null when nothing was sent or no answer came.
  const write = async (what) => {
    if (!(d.linked && d.desk)) { toast("데스크톱이 연결돼 있지 않습니다"); return null; }
    const id = randomId(6), { m, error } = twriteMsg(target, id, what);
    if (error) { toast(error); return null; }
    let r;
    busyWrite = true;
    try { r = cleanTwriteAck(await request(d, m, "twriteack", id, TWRITE_WAIT_MS)); } catch { if (body.isConnected) toast("데스크톱이 답하지 않았습니다. 다시 읽기로 화면을 확인하세요"); return null; } finally { busyWrite = false; }
    if (!body.isConnected) return r;
    if (r.ok && r.lines) { show(r.lines); stamp(); }
    if (!r.ok || !r.lines) toast(r.msg || (r.ok ? "보냈지만 화면은 읽지 못했습니다" : "보내지 못했습니다")); // a failed write, nosubmit, or ok with no screen read
    return r;
  };

  const field = h("textarea", "tw-text"); field.rows = 1; field.placeholder = "터미널에 보낼 글 (보내면 Enter까지 누릅니다)";
  field.setAttribute("aria-label", "터미널에 보낼 글"); field.autocapitalize = "off"; field.autocomplete = "off"; field.spellcheck = false;
  const count = h("div", "tw-count"); count.hidden = true;
  const send = h("button", "tw-btn go", "보내기"); send.type = "button";
  let sending = false;
  const sync = () => {
    field.style.height = "auto"; field.style.height = Math.min(field.scrollHeight + 2, 120) + "px";
    const n = twriteLen(field.value);
    count.hidden = n < TWRITE_MAX - 200; count.textContent = `${n} / ${TWRITE_MAX}`; count.classList.toggle("over", n > TWRITE_MAX);
    send.disabled = sending || !field.value;
  };
  field.addEventListener("input", sync);
  send.onclick = async () => {
    if (sending) return;
    const text = field.value;
    sending = true; send.textContent = "보내는 중…"; sync();
    const r = await write({ text });
    sending = false; send.textContent = "보내기";
    if (r?.ok && field.value === text) field.value = ""; // what was typed meanwhile stays
    sync();
  };
  // each key waits for its own answer (the bridge refuses more than about 10 a second); Ctrl+C / Ctrl+D are asked first
  const keys = h("div", "tw-keys", ...TWRITE_KEYBAR.map((k) => {
    const b = h("button", `tw-key${k.confirm ? " warn" : ""}`, k.label); b.type = "button";
    if (k.aria) b.setAttribute("aria-label", k.aria);
    b.onclick = async () => {
      if (b.disabled || (k.confirm && !confirm(`정말 ${k.label}를 보낼까요?`))) return;
      b.disabled = true;
      try { await write({ key: k.key }); } finally { b.disabled = false; }
    };
    return b;
  }));
  // a tap on a button keeps the keyboard up (the field keeps focus)
  for (const b of [send, ...keys.children]) b.addEventListener("mousedown", (e) => e.preventDefault());
  const comp = h("div", "tw", count, h("div", "tw-row", field, send), keys);

  // the on-screen keyboard: the view is sized to the visual viewport (--vh, see fit) and the output keeps its end in sight
  const vv = window.visualViewport, onVv = () => { if (document.activeElement === field) body.scrollTop = body.scrollHeight; };
  vv?.addEventListener("resize", onVv);
  const el = overlay(title, sub, body, [fminus, fplus, again], () => { vv?.removeEventListener("resize", onVv); document.body.classList.remove("termopen"); }, "termview");
  document.body.classList.add("termopen"); // after overlay: closing an earlier reader runs its cleanup
  el.append(comp);
  sync();
  loadXterm().then(() => read());
}

// Decision options: "1안: …" lines (optionally under ①–⑩ groups) or "A. …" lines.
function options(body) {
  const groups = []; let g = null;
  for (const raw of String(body ?? "").split("\n")) {
    let line = raw.replace(/\*\*/g, "").replace(/^\s*(?:[-*•]\s*)?/, "");
    const gm = line.match(/^([①-⑩])\s*(.*)$/);
    if (gm) {
      line = gm[2];
      if (!g || g.mark !== gm[1]) { g = { mark: gm[1], opts: [] }; groups.push(g); }
      if (!/^\d{1,2}\s*안/.test(line)) continue;
    }
    const om = line.match(/^(\d{1,2})\s*안\s*(\([^)]*\))?\s*[:：.)\-–]\s*(.+)$/) || line.match(/^([A-F])\s*[.)]\s*(\([^)]*\))?\s*(.+)$/);
    if (!om) continue;
    if (!g) { g = { mark: "", opts: [] }; groups.push(g); }
    const id = /^\d/.test(om[1]) ? `${om[1]}안` : om[1];
    if (!g.opts.some((o) => o.id === id)) g.opts.push({ id, text: om[3].trim().slice(0, 140), rec: /추천/.test((om[2] ?? "") + om[3].slice(0, 12)) });
  }
  return groups.filter((x) => x.opts.length >= 2);
}
const PICKS = new WeakMap(); // decision record -> Map(group index -> picked option)
// 코디네이터 추천 (#157): the option the mediator recommends in its own lines after the report, like the desk. Its lines are the says of the leader's
// channel hub (one the person's message in that turn was handed to this leader is "about" it) and its replies to this leader's <hc> lines.
// A line about no leader counts only when this is the channel's only open decision. -> 1..3 | 0
function mediatorPick(D, L, r, nums) {
  const c = L.chan ? D.channels.get(L.chan) : null, hub = c ? D.hubs.get(c.hub) ?? [] : [];
  const fw = new Map();
  for (const x of hub) if (x.kind === "fwd" && x.pid) (fw.get(x.pid) ?? fw.set(x.pid, new Set()).get(x.pid)).add(x.to);
  const about = (pid) => { const t = fw.get(pid); return !t ? "" : t.has(L.name) ? L.name : [...t][0]; };
  const hcOf = new Map();
  for (const [name, says] of D.hcSays) for (const x of says) hcOf.set(x, name);
  const entries = hub.filter((x) => x.kind === "say").map((x) => ({ who: "po", ms: x.at, text: untag(x.body), about: hcOf.get(x) ?? about(x.pid) }));
  for (const x of D.hcSays.get(L.name) ?? []) if (!hub.includes(x)) entries.push({ who: "po", ms: x.at, text: untag(x.body), about: L.name });
  const only = c ? [...c.leaders].filter((n) => D.leaders.get(n)?.open?.kind === "decision").length === 1 : true;
  return poRecommend(entries, L.name, r.at, nums, only);
}
function decisionBox(L, r, again = false, D = derive()) {
  const box = h("div", "choose");
  // #331 a verify is answered by a line that is just 확인 완료: another line (even one that mentions it) to the leader (a question, a test) keeps the button
  const sent = !again && A.mine.find((m) => m.key === `ag:${L.name}` && m.btn && !m.failed && m.at > r.at && (r.kind !== "verify" || /^\s*(@\S+\s+)?확인\s*완료\s*[.!]?\s*$/.test(m.text ?? "")));
  if (sent) {
    const re = h("button", "linkish", "다시 답하기");
    re.onclick = () => box.replaceWith(decisionBox(L, r, true, D));
    box.classList.add("done");
    box.append(h("div", "hint", `답을 보냈습니다: “${oneLine(sent.text || "첨부", 40)}” · 워커가 받으면 닫힙니다`), re);
    return box;
  }
  if (r.kind === "verify") {
    const b = h("button", "opt wide", "✅ 확인 완료");
    b.onclick = () => sendText({ agent: L.name }, "확인 완료");
    box.append(b, h("div", "hint", "고칠 점이 있으면 아래 입력창에 적어 보내세요"));
    return box;
  }
  const groups = options(r.body);
  if (!groups.length) {
    // #62: no "N안:" lines: the quoted answers after "답:" are buttons (the one "추천:" names is marked), like the desk
    const hint = decisionHints(r.body);
    if (hint.answers.length) {
      box.append(h("div", "opts", ...hint.answers.map((w) => {
        const b = h("button", "opt" + (w === hint.recommended ? " rec" : ""), h("span", "", w));
        b.onclick = () => sendText({ agent: L.name }, w);
        return b;
      })), h("div", "hint", "다르게 하고 싶으면 아래 입력창에 직접 적어도 됩니다"));
    } else box.append(h("div", "hint", "아래 입력창에 답을 적어 보내세요"));
    return box;
  }
  // 코디네이터 추천: only for one group of "N안" options (1..3), the desk's decisionOptions shape
  const nums = groups.length === 1 && groups[0].opts.every((o) => /^[1-3]안$/.test(o.id)) ? groups[0].opts.map((o) => Number(o.id[0])) : [];
  const poPick = nums.length >= 2 ? mediatorPick(D, L, r, nums) : 0;
  // the picks live outside the box: the screen is rebuilt when something new comes in (live status every few seconds)
  const kept = PICKS.get(r) ?? PICKS.set(r, new Map()).get(r), pick = new Map();
  const send = h("button", "send-choice", "선택 보내기");
  groups.forEach((g, i) => { const o = kept.get(i); if (o && g.opts.some((x) => x.id === o)) pick.set(g, o); });
  send.disabled = pick.size < groups.length;
  for (const [gi, g] of groups.entries()) {
    const row = h("div", "opts");
    if (g.mark) row.append(h("span", "mark", g.mark));
    for (const o of g.opts) {
      const po = poPick && o.id === `${poPick}안` ? h("span", "potag", "코디네이터 추천") : null;
      const b = h("button", "opt" + (o.rec ? " rec" : "") + (pick.get(g) === o.id ? " on" : ""), h("b", "", o.id), h("span", "", o.text), po);
      b.onclick = () => {
        pick.set(g, o.id); kept.set(gi, o.id);
        for (const x of row.querySelectorAll(".opt")) x.classList.toggle("on", x === b);
        send.disabled = pick.size < groups.length;
      };
      row.append(b);
    }
    box.append(row);
  }
  send.onclick = () => sendText({ agent: L.name }, groups.length === 1 ? `${pick.get(groups[0])} 선택` : groups.map((g) => `${g.mark}${pick.get(g)}`).join(", "));
  box.append(send, h("div", "hint", "다르게 하고 싶으면 아래 입력창에 직접 적어도 됩니다"));
  return box;
}

// Desk side: Slack-like rows (avatar, name, time). My own words: quiet gray bubbles on the right.
// A report is a bordered card (its title as the heading, a long body folded), like the desk's chat; a plain line (the hub's own words) has no card.
function msgRow({ who, label, at, kind, title, body: raw, extra, rk = "", rxEl = null }, head = true) {
  const body = untag(raw);
  const ask = kind === "decision" || kind === "verify";
  const content = h("div", "mc", head ? h("div", "mh", h("b", "", label), h("time", "", hm(at))) : null);
  const tt = String(title ?? "").replace(/^\[[^\]]+\]\s*/, "").trim();
  if (KIND[kind]) {
    const card = h("div", `card${ask ? " ask" : ""}`, h("div", "ch", pill(kind), head ? null : h("time", "", hm(at))));
    if (tt && !PLAIN_TITLE.test(tt)) card.append(h("div", "mt", tt));
    if (body) card.append(foldable(md(body), body, () => openReader({ label, at, kind, title: PLAIN_TITLE.test(tt) ? "" : tt, body })));
    if (extra) card.append(extra);
    content.append(card);
    pressable(card, rk, [tt && !PLAIN_TITLE.test(tt) ? tt : "", body].filter(Boolean).join("\n\n"));
  } else {
    if (body) { const b = foldable(md(body, { at: true }), body); pressable(b, rk, body); content.append(b); }
    if (extra) content.append(extra);
  }
  if (rxEl) content.append(rxEl);
  return h("div", `msg${head ? "" : " cont"}`, head ? avatar(who) : h("span", "gut"), content);
}
function mineRow(m, head = true, rx = null) {
  const { text, at, status, failed, files, from } = m;
  const bub = h("div", "bub");
  if (from) bub.append(h("div", "from", from));
  const body = md(text, { at: true });
  const pics = (files ?? []).filter((f) => f.thumb), rest = (files ?? []).filter((f) => !f.thumb);
  if (pics.length) bub.append(h("div", "pics", ...pics.map((f) => { const i = h("img", ""); i.alt = f.name;
    i.onload = () => { const mn = $("main"); if (mn.scrollHeight - mn.scrollTop - mn.clientHeight < i.height + 160) mn.scrollTop = mn.scrollHeight; };
    i.src = f.thumb; return i; })));
  if (rest.length) body.append(h("div", "chips", ...rest.map((f) => h("span", "att", f.image ? "📷 " : "📎 ", f.name))));
  if (text || rest.length) bub.append(body); else bub.classList.add("only-pics");
  const own = A.mine.includes(m);
  // #289: the desk's 'Enter 누르기' in the long-press menu, for a message of this phone the desk took in the last 10 minutes
  const enterItem = own && !failed && m.sid && Date.now() - at < ENTER_TTL_MS ? [["⏎ Enter 누르기", () => pressEnter(m)]] : [];
  pressable(bub, rxKeyOf(m), stripAttach(text), enterItem);
  const row = h("div", `mine${head ? "" : " cont"}`, h("div", "side", status ? h("span", failed ? "st bad" : "st", status) : null, h("time", "", hm(at))), bub);
  if (own && enterable(m)) {
    // pasted into the terminal's input box but no turn started (the desk's noenter note and button)
    const b = h("button", "linkish", "Enter 누르기"); b.onclick = () => pressEnter(m);
    return h("div", "grp", row, rx, h("div", "retry note", h("span", "", "붙여 넣었지만 Enter가 눌리지 않았습니다"), b));
  }
  if (!failed || !own) return rx ? h("div", "grp", row, rx) : row;
  // a failed message of this phone: send it again, or take it away
  const again = h("button", "linkish", "다시 보내기"), del = h("button", "linkish bad", "삭제");
  again.onclick = () => resend(m);
  del.onclick = () => { A.mine = A.mine.filter((x) => x !== m); FILES.delete(m); persistSoon(A); render(); };
  return h("div", "grp", row, rx, h("div", "retry", again, del));
}
// Like the desk's chat: a run of messages from the same sender within 5 minutes draws its avatar and name once (`head`).
// #289: a "새 메시지" line above the first message that came after the conversation was last read (not the person's own, no notes).
let divN = 0;
function timeline(items) {
  const out = []; let day = "", prev = null;
  const list = items.sort((a, b) => a.at - b.at), vk = viewKey(S.view);
  const fu = firstUnread(list.map((it) => ({ at: it.at, mine: it.by === "me" || Boolean(it.note) })), S.since?.k === vk ? S.since.at : Infinity);
  divN = fu.n;
  for (const [i, it] of list.entries()) {
    if (dayKey(it.at) !== day) { day = dayKey(it.at); prev = null; out.push(h("div", "day", h("span", "", dayLabel(it.at)))); }
    if (i === fu.at) { out.push(h("div", "newline", h("span", "", "새 메시지"))); prev = null; }
    const head = !it.by || !prev || prev.by !== it.by || it.at - prev.at > 5 * 60e3;
    const el = it.node(head);
    if (el?.dataset) el.dataset.at = String(it.at); // #324 a 멘션 row opens the thread at this time (focusAt)
    out.push(el);
    prev = it;
  }
  return out;
}
// The emoji under one of the person's bubbles (👀 / ✅ automatic, others from the reply), like the desk's chat.
// The person's own emoji join them (a chip of the same emoji counts one more); tapping one of those takes it off again. left: under a desk-side row.
function rxRow(D, id, key = rxKeyOf(id), left = false) {
  const cs = (D.rx?.chips.get(id) ?? []).map((c) => ({ ...c }));
  for (const e of (key && A.myrx[key]) || []) {
    const c = cs.find((x) => !x.auto && x.emoji === e);
    if (c) { c.count++; c.mine = true; } else cs.push({ emoji: e, count: 1, mine: true });
  }
  if (!cs.length) return null;
  return h("div", `rx${left ? " left" : ""}`, ...cs.map((c) => {
    const el = h(c.mine ? "button" : "span", `rxc${c.auto ? " auto" : ""}${c.mine ? " mine" : ""}`, c.emoji, c.count > 1 ? h("b", "", String(c.count)) : null);
    if (c.mine) { el.setAttribute("aria-label", `${c.emoji} 지우기`); el.onclick = () => react(A, key, c.emoji); }
    return el;
  }));
}
// The key the desk keeps the person's emoji on a line under (inbox.cjs rxKey): a record's rx from the bridge, or "m:<id>" for a message this phone sent
// (the id the desk gave it in its sent list). "" when unknown (an older bridge, a message not delivered): then the line takes no emoji.
const rxKeyOf = (x) => (typeof x?.rx === "string" && RX_K.test(x.rx) ? x.rx : typeof x?.sid === "string" && x.sid ? `m:${x.sid}` : "");
function cleanRx(o) {
  const out = {};
  if (!o || typeof o !== "object" || Array.isArray(o)) return out;
  for (const [k, v] of Object.entries(o).slice(0, 5000)) {
    if (k === "__proto__" || !RX_K.test(k) || !Array.isArray(v)) continue;
    const es = [...new Set(v.filter((e) => REACT_SET.includes(e)))];
    if (es.length) out[k] = es;
  }
  return out;
}
function rxApply(map, { k, e, on }) {
  const cur = (map[k] ?? []).filter((x) => x !== e);
  if (on) cur.push(e);
  if (cur.length) map[k] = cur; else delete map[k];
}
// A tap shows at once; the desk's next list replaces it (with the taps it has not acknowledged laid on top). No answer in 20 s: taken back.
function react(d, k, e) {
  if (!k || k === "__proto__" || !REACT_SET.includes(e)) return;
  if (!(d.linked && d.desk)) { toast("데스크톱이 연결돼 있지 않습니다"); return; }
  const id = randomId(6), op = { k, e, on: !(d.myrx[k] ?? []).includes(e) };
  rxApply(d.myrx, op); d.rxPend.set(id, op); save(dk(d, "myrx"), d.myrx); touch(d);
  post(d, { t: "react", id, k, e, on: op.on }).catch(() => rxFail(d, id, "연결이 끊겼습니다"));
  setTimeout(() => rxFail(d, id, "데스크톱이 답하지 않았습니다"), 20000);
}
function rxFail(d, id, msg) {
  const op = d.rxPend.get(id);
  if (!op) return;
  d.rxPend.delete(id);
  rxApply(d.myrx, { ...op, on: !op.on });
  save(dk(d, "myrx"), d.myrx); toast(`이모지를 남기지 못했습니다: ${msg}`); touch(d);
}
// A long press (or a right click) on a bubble or a card: the emoji to set on it and 복사, like the desk's hover bar.
function pressable(el, key, text, more = []) {
  let t = null, x0 = 0, y0 = 0, fired = false;
  const cancel = () => { clearTimeout(t); t = null; };
  const fire = () => { cancel(); fired = true; navigator.vibrate?.(10); pickSheet(key, text, more); };
  el.classList.add("press");
  el.addEventListener("pointerdown", (e) => { if (e.button > 0) return; fired = false; x0 = e.clientX; y0 = e.clientY; cancel(); t = setTimeout(fire, 450); });
  el.addEventListener("pointermove", (e) => { if (t && Math.hypot(e.clientX - x0, e.clientY - y0) > 10) cancel(); });
  for (const ev of ["pointerup", "pointercancel", "pointerleave"]) el.addEventListener(ev, cancel);
  el.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!fired) fire(); });
  // the click that ends a long press must not also open the reader or a link
  el.addEventListener("click", (e) => { if (fired) { e.preventDefault(); e.stopPropagation(); fired = false; } }, true);
}
function pickSheet(key, text, more = []) {
  const d = A, { sh, item } = sheet();
  if (key) {
    const on = d.myrx[key] ?? [];
    sh.append(h("div", "rxpick", ...REACT_SET.map((e) => {
      const b = h("button", on.includes(e) ? "on" : "", e);
      b.onclick = () => { sh.parentElement?.remove(); react(d, key, e); };
      return b;
    })));
  }
  if (text) sh.append(item("📋 복사", async () => {
    try { await navigator.clipboard.writeText(text); toast("복사했습니다"); } catch { toast("복사하지 못했습니다"); }
  }));
  for (const [label, fn] of more) sh.append(item(label, fn));
}
// #289 Enter 누르기 (the desk's enterNow): the desk checks the line it pasted is still in the terminal's input box and that no question is open,
// then presses Enter only. Asked first, since a key reaches a real terminal.
async function pressEnter(m) {
  const d = A;
  if (!(d.linked && d.desk)) { toast("데스크톱이 연결돼 있지 않습니다"); return; }
  const dst = m.to?.hub !== undefined || m.key?.startsWith("ch:") ? "코디네이터" : "워커";
  if (!confirm(`${dst}의 입력창에 보낸 글이 아직 있는지 확인한 뒤 Enter만 누릅니다(질문 중이면 누르지 않습니다). 누를까요?`)) return;
  const id = randomId(6);
  try {
    const r = await request(d, { t: "enter", id, ref: m.id }, "enterack", id, 30000);
    const msg = typeof r.msg === "string" ? r.msg.slice(0, 200) : "";
    if (r.ok === true || r.gone === true) { m.noenter = false; persistSoon(d); touch(d); }
    toast(msg || (r.ok ? "Enter를 눌렀습니다" : "Enter를 누르지 못했습니다"));
  } catch (e) { toast(`Enter를 누르지 못했습니다: ${e.message}`); }
}
// Who is working right now at the bottom of a conversation, like the desk's typing rows: name, 작업 중 / 팀원 작업 중 / 승인 대기, and what it says it does
// (else its running subagents, like the desk's workStep || subSummary).
function workRows(D, actors, { lead = "" } = {}) {
  const live = A.live ?? {}, rows = [];
  for (const a of actors) {
    const t = live[a], what = workLabel(t);
    if (!what) continue;
    const who = a.startsWith("po:") ? "코디네이터" : a, step = t.s === "working" || t.s === "blocked" ? stepLine(t.m) || subLine(t) : "";
    // #289 멈추기: like the desk, for a channel's 코디네이터 while it works; #324: and for a leader in its own conversation (the desk's leader thread)
    let stop = null;
    if (t.s === "working" && (a.startsWith("po:") || (lead && a === lead))) {
      stop = h("button", "stopbtn", "■ 멈추기"); stop.type = "button";
      stop.onclick = () => stopTerm(a.startsWith("po:") ? { hub: a.slice(3) } : { agent: a });
    }
    rows.push(h("div", `working${what === "승인 대기" ? " ask" : ""}`, avatar(who, "sm"), h("div", "col",
      h("div", "wl", h("b", "", who === "코디네이터" ? who : short(who)), kindTag(kindOfLive(a)), h("span", "", what), h("span", "dots", h("i"), h("i"), h("i"))),
      step ? h("div", "step", step) : null), stop));
  }
  return rows.length ? h("div", "workbox", ...rows) : null;
}
// #289 멈추기 (the desk's stopPo): one Esc to the channel's 코디네이터 (or #324 a leader: {agent}), which the bridge sends only while it still works. Asked first.
async function stopTerm(to) {
  const d = A;
  if (!(d.linked && d.desk)) { toast("데스크톱이 연결돼 있지 않습니다"); return; }
  if (!confirm(`${to.agent ? `${short(to.agent)} 워커` : "코디네이터"}의 지금 작업을 멈출까요? (터미널에서 Esc를 누르는 것과 같습니다)`)) return;
  const id = randomId(6);
  try {
    const r = await request(d, { t: "stop", id, ...to }, "stopack", id, 20000);
    toast(typeof r.msg === "string" && r.msg ? r.msg.slice(0, 200) : r.ok ? "Esc를 보냈습니다" : "멈추지 못했습니다");
  } catch (e) { toast(`멈추지 못했습니다: ${e.message}`); }
}

// ---- views ------------------------------------------------------------------------------------------------------------------
// #324 desk schedules (예약): the list and pages live in sched.js
const sched = initSched({ h, sheet, toast, request, randomId, md, copy: copyText, getA: () => A, go, render, back: () => $("back").onclick() });
const connCls = (d) => (!d.linked ? "wait" : d.desk ? "on" : "off");
function header(D, acts = true) {
  const v = S.view, tab = isTab(v.type);
  $("back").hidden = tab;
  $("menu").hidden = !tab;
  $("tabs").hidden = !tab;
  $("fab").hidden = !(v.type === "home" || v.type === "leaders");
  for (const b of $("tabs").querySelectorAll("button[data-tab]")) {
    const on = b.dataset.tab === v.type;
    b.classList.toggle("on", on);
    if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  }
  const ad = $("tabs").querySelector(".tdot"); if (ad && tab) ad.hidden = !unreadAll(A, D);
  $("conn").className = "conn " + connCls(A) + (tab ? "" : " dotonly"); // #488 a conversation's header keeps the state as a dot; a tap tells more
  $("connText").textContent = !A.linked ? "연결 중" : A.desk ? "연결됨" : A.why === "moved" ? "새 링크로 옮겨짐" : `데스크톱 꺼짐${typeof A.seenDesk === "number" ? ` · ${since(A.seenDesk)}` : ""}`;
  const t = $("title"), sub = $("sub");
  sub.replaceChildren();
  // #289: every tab is titled with the desktop on screen; a tap on it opens the desktop sheet (switch or add one)
  t.classList.toggle("desk", tab);
  for (const a of ["role", "tabindex", "aria-label"]) t.removeAttribute(a);
  if (tab) {
    t.replaceChildren(h("span", "dn", label(A)), h("span", "caret", "▾"));
    t.setAttribute("role", "button"); t.tabIndex = 0; t.setAttribute("aria-label", `${label(A)} · 데스크톱 바꾸기`);
  }
  else if (v.type === "chan") {
    const c = D.channels.get(v.id);
    t.textContent = `# ${c?.name ?? v.id}`;
    if (mutedChan(v.id)) t.append(" ", muteMark());
    if (rosterKnown()) { const w = workerCounts(c?.leaders, A.meta.roster); sub.append(chanSubtitle(w.workers, w.working)); } // #493 only the state now; the rest is in the sheet a tap opens
  } else if (v.type === "threads") { // #400
    t.textContent = "스레드";
    sub.append(`# ${D.channels.get(v.id)?.name ?? v.id}`);
  } else if (v.type === "pthread") { // #324
    t.textContent = "스레드";
    sub.append(`# ${D.channels.get(v.id)?.name ?? v.id} · 코디네이터`);
  } else if (v.type === "sched") { // #324
    t.textContent = sched.title(v);
    sub.append(sched.sub(v));
  } else if (isSubThread(v.name)) { // #492
    const x = subThreadInfo(D.subt?.get(v.name)?.subs, v.name, thr?.data ? [...thr.data.open, ...thr.data.idle, ...thr.data.done].find((r) => r.lead === v.name) : null);
    t.textContent = x.title;
    sub.append(`${x.role} · 코디네이터의 서브에이전트 · ${x.running ? "작업 중" : "끝남"}`);
  } else {
    t.textContent = short(v.name);
    if (mutedLead(v.name)) t.append(" ", muteMark());
    const st = statusOf(v.name), al = alertOf(v.name);
    sub.append(ldot(v.name), " ", al ? h("span", `alert ${al.key}`, al.text) : STATUS[st] ?? (st || "터미널 없음"));
    const kt = kindTag(kindOfLive(v.name)); if (kt) sub.append(" ", kt);
  }
  sub.hidden = tab;
  $("conn").setAttribute("aria-label", `연결 상태 보기 · ${$("connText").textContent}`);
  if (acts) $("acts").replaceChildren(...headActs(D, v)); // #488 스레드 and 터미널 are header icons, not rows of their own
  const tappable = !tab && v.type !== "sched" && !(v.type === "lead" && isSubThread(v.name)); // #493 the subtitle opens the same sheet as the title: the same role, focus and label
  for (const el of [t, sub]) {
    if (!tappable) { if (el === sub) for (const a of ["role", "tabindex", "aria-label"]) el.removeAttribute(a); continue; }
    el.setAttribute("role", "button"); el.tabIndex = 0; el.setAttribute("aria-label", "자세히 · 알림 설정");
  }
}

// #289 home, laid out like a team-chat app's mobile home: shortcut cards, then folding one-line sections (답 기다림, 채널, 개별 워커).
const CARD_ICON = { wait: "⏳", unread: "●", draft: "✎" };
const draftKeys = (d = A) => Object.keys(d.draft).filter((k) => String(d.draft[k] ?? "").trim());
// #327 "✏️ 작성 중" like the desk: unsent text waits in that leader's thread or channel box (a channel also counts its leaders' threads)
const hasDraft = (k) => Boolean(String(A.draft[k] ?? "").trim());
const chanDraft = (c) => hasDraft(`ch:${c.id}`) || [...c.leaders].some((n) => hasDraft(`ag:${n}`));
const draftTag = (small = false) => { const t = h("span", "dtag", small ? "✏️" : "✏️ 작성 중"); t.title = "보내지 않은 글이 남아 있습니다"; return t; };
// #327 the desk's Claude usage (sent by the bridge; kept in memory only): one segment per logged-in account
const USE_STATE = { login: "로그인 필요", none: "사용률 없음" };
const ustr = (v, n = 80) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, n) : "");
const unum = (v) => (Number.isFinite(v) ? v : null);
// The usage panel's detail of one account (plan, account, per-model weekly rows, extra usage, error code); null when the desk sent none.
function cleanDetail(x) {
  if (!x || typeof x !== "object") return null;
  const models = Array.isArray(x.models) ? x.models.slice(0, 6).filter((m) => m && typeof m.name === "string" && Number.isFinite(m.percent))
    .map((m) => ({ name: ustr(m.name, 40), percent: Math.max(0, Math.min(999, Math.round(m.percent))), resetsAt: unum(m.resetsAt) ?? 0 })) : [];
  const e = x.extra && typeof x.extra === "object" ? { enabled: x.extra.enabled === true, used: unum(x.extra.used), limit: unum(x.extra.limit), percent: unum(x.extra.percent) } : null;
  return { plan: ustr(x.plan, 30), account: ustr(x.account), models, extra: e, error: ustr(x.error, 30), fetchedAt: unum(x.fetchedAt) ?? 0 };
}
function cleanUsage(list) {
  if (!Array.isArray(list)) return null;
  return list.slice(0, 8).filter((g) => g && typeof g.name === "string").map((g) => ({
    name: g.name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 40), selected: g.selected === true, state: USE_STATE[g.state] ? g.state : "ok",
    rows: Array.isArray(g.rows) ? g.rows.slice(0, 4).filter((r) => r && /^(5h|7d)$/.test(r.label) && Number.isFinite(r.percent))
      .map((r) => ({ label: r.label, percent: Math.max(0, Math.min(999, Math.round(r.percent))), resetsAt: Number.isFinite(r.resetsAt) ? r.resetsAt : 0 })) : [],
    detail: cleanDetail(g.detail),
  }));
}
function usageLeft(ms, now = Date.now()) {
  const mins = Math.floor((ms - now) / 60000);
  if (!ms || !Number.isFinite(mins) || mins < 0) return "";
  if (mins === 0) return "1분 미만";
  return [[Math.floor(mins / 1440), "일"], [Math.floor(mins / 60) % 24, "시간"], [mins % 60, "분"]].filter(([n]) => n > 0).map(([n, u]) => n + u).join(" ");
}
function usageBox() {
  const list = A.usage ?? [], ag = (A.agentUsage ?? []).filter((c) => c.rows.length);
  if (!list.length && !ag.length) return null;
  const old = !A.desk;
  const bar = (r) => h("span", "ubar" + (r.percent >= 80 ? " warn" : ""), h("i", "", ""));
  const box = h("button", "usage" + (old ? " old" : ""));
  box.type = "button";
  for (const g of list) {
    const line = h("div", "uline", h("b", "", g.name), g.selected && list.length > 1 ? h("span", "usel", "사용 중") : null);
    if (g.rows.length) for (const r of g.rows) { const b = bar(r); b.firstChild.style.width = `${Math.min(100, r.percent)}%`; line.append(h("span", "urow", r.label, b, `${r.percent}%`)); }
    else line.append(h("span", "ust", USE_STATE[g.state] ?? USE_STATE.none));
    box.append(line);
  }
  for (const c of ag) { // #446 the Codex / Antigravity numbers too: the fullest window of each
    const r = c.rows.reduce((a, b) => (b.percent > a.percent ? b : a)), b = bar(r);
    b.firstChild.style.width = `${Math.min(100, r.percent)}%`;
    box.append(h("div", "uline", h("b", "", c.label && c.label !== "기본 계정" ? `${c.title} · ${c.label}` : c.title), h("span", "urow", r.name, b, `${r.percent}%`)));
  }
  if (old) box.append(h("div", "uold", `데스크톱 꺼짐 · ${ago(A.usageAt)} 값`));
  box.onclick = () => usageSheet(list);
  return box;
}
// The reset as the desk's usage panel words it: "4시간 47분 후 재설정 · 오후 5:00" ("월 오후 10:00" on another day).
function usageClock(ms, now = Date.now()) {
  if (!ms) return "";
  const d = new Date(ms), n = new Date(now), hr = d.getHours();
  const hm = `${hr < 12 ? "오전" : "오후"} ${hr % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === n.toDateString() ? hm : `${"일월화수목금토"[d.getDay()]} ${hm}`;
}
function usageReset(ms, now = Date.now()) { const l = usageLeft(ms, now); return l ? `${l} 후 재설정 · ${usageClock(ms, now)}` : ""; }
const USE_ERR = { login: "이 계정의 Claude Code 로그인을 찾지 못했습니다.", token: "로그인이 만료됐습니다. Claude Code를 한 번 쓰면 다시 받아 옵니다.", network: "사용량 API에 연결하지 못했습니다." };
const usd = (n) => `US$${n.toFixed(2)}`;
// The usage sheet: one card per account like the desk's usage panel (session/weekly bars, per-model weekly, extra usage, plan, account).
function usageSheet(list) {
  const { sh } = sheet();
  sh.append(h("div", "shead", "사용량"));
  const bar = (name, right, pct, sub) => {
    const b = h("div", "ubig" + (pct >= 80 ? " warn" : ""), h("i", "", ""));
    b.firstChild.style.width = `${Math.max(0, Math.min(100, pct || 0))}%`;
    return h("div", "uitem", h("div", "uhead", h("span", "", name), h("span", "umut", right)), b, sub ? h("div", "usub", sub) : null);
  };
  for (const g of list) {
    const x = g.detail;
    const card = h("div", "ucard", h("div", "uhead", h("b", "", list.length > 1 ? `Claude · ${g.name}` : "Claude"), x?.plan ? h("span", "uplan", x.plan) : null));
    const rows = g.rows.length && !g.rows.some((r) => r.label === "5h") ? [{ label: "5h", percent: 0, resetsAt: 0 }, ...g.rows] : g.rows;
    if (rows.length) for (const r of rows) card.append(bar(r.label === "5h" ? "세션" : "주간", `${r.percent}% 사용됨`, r.percent, usageReset(r.resetsAt) || (r.label === "5h" && !r.resetsAt ? "이번 5시간 창은 아직 시작되지 않았습니다" : "")));
    else card.append(h("p", "usub", g.state === "login" ? "로그인되지 않은 계정입니다" : "5h·7d 사용률이 10분 넘게 갱신되지 않았습니다"));
    for (const m of x?.models ?? []) card.append(bar(`Weekly · ${m.name}`, `${m.percent}% 사용됨`, m.percent, usageReset(m.resetsAt)));
    const e = x?.extra;
    if (e && (e.enabled || e.used !== null)) {
      const pct = e.percent ?? (e.used !== null && e.limit > 0 ? (e.used / e.limit) * 100 : 0);
      card.append(bar("Extra usage", e.used === null ? "" : e.limit !== null ? `${usd(e.used)} / ${usd(e.limit)}` : usd(e.used), pct, ""));
    }
    if (e) card.append(h("div", "uhead usub", h("span", "", "Extra usage"), h("span", "", e.enabled ? "Enabled" : "Disabled")));
    if (x?.account) card.append(h("div", "usub", x.account));
    if (x?.error) card.append(h("div", "usub uerr", USE_ERR[x.error] ?? `상세 정보를 받지 못했습니다(${x.error}).`));
    sh.append(card);
  }
  for (const c of A.agentUsage ?? []) sh.append(agentUsageCard(c, bar));
  if (!list.some((g) => g.detail)) sh.append(h("p", "usub upad", "Claude 모델별·추가 사용량·플랜과 Antigravity 한도는 데스크톱 사용량 패널에서 상세 조회를 켜면 보입니다. Codex는 세션 기록만 읽습니다."));
}
// #446 a Codex or Antigravity card, like the desk's agentUsageCard: its rows as bars, or the note when it has none, and the age of the numbers.
function agentUsageCard(c, bar) {
  const card = h("div", "ucard", h("div", "uhead", h("b", "", c.label ? `${c.title} · ${c.label}` : c.title), c.plan ? h("span", "uplan", c.plan) : null,
    c.loggedIn === true && !c.rows.length ? h("span", "umut", "로그인됨") : null, c.selected ? h("span", "umut", "새 세션에 사용") : null));
  for (const r of c.rows) card.append(bar(r.name, `${r.percent}% 사용됨`, r.percent, r.reset ? "그 뒤로 창이 재설정됐습니다" : usageReset(r.resetsAt)));
  if (c.credits) card.append(h("div", "uhead usub", h("span", "", "크레딧"), h("span", "", c.credits)));
  if (c.note) card.append(h("div", `usub${c.loggedIn === false ? " uerr" : ""}`, c.note));
  if (c.at && c.rows.length) { const a = ago(c.at); card.append(h("div", "usub", `${c.kind === "codex" ? "마지막 Codex 응답 기준" : "agy usage"} · ${a}${/분$/.test(a) ? " 전" : ""}`)); }
  return card;
}
// With two or more Claude accounts the desk groups channels by the account their coordinator uses (meta.acct); the phone draws the same headers.
function acctRows(chans, D) {
  const ac = A.meta.acct, order = ac?.order ?? [];
  if (order.length < 2) return chans.map((c) => chanRow(c, D));
  const fallback = order[0], by = new Map();
  for (const c of chans) { const l = ac.by?.[c.id] ?? fallback; if (!by.has(l)) by.set(l, []); by.get(l).push(c); }
  const rank = (l) => { const i = order.indexOf(l); return i < 0 ? order.length : i; };
  return [...by.keys()].sort((a, b) => rank(a) - rank(b)).flatMap((l) => [{ node: h("div", "cacct", l), hot: false }, ...by.get(l).map((c) => chanRow(c, D))]);
}
function homeView(D) {
  const box = h("div", "home");
  const ib = installBanner(); if (ib) box.append(ib);
  if (!A.recs.length && !(A.meta.channels ?? []).length) {
    box.append(h("div", "empty", h("div", "big", "💬"), A.desk ? "아직 받은 대화가 없습니다" : "데스크톱이 켜지면 대화가 여기에 나타납니다"));
    return box;
  }
  const waiting = waitingOf(D);
  const ub = usageBox(); if (ub) box.append(ub);
  box.append(h("div", "cards", ...shortcuts({ wait: waiting.length, unread: unreadAll(A, D), drafts: draftKeys().length }).map((c) => {
    const b = h("button", `scard ${c.k}${c.n ? " on" : ""}`, h("span", "sic", CARD_ICON[c.k]), h("b", "", c.label), h("span", "sn", c.sub));
    b.type = "button";
    b.onclick = () => (c.k === "draft" ? draftSheet(D) : tab("activity", c.k));
    return b;
  })));
  // #327 채널 first, then 답 기다림 (the person's order)
  const chans = [...D.channels.values()].filter((c) => !c.guess || c.last).sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));
  { // #324 + 채널 추가 at the end of the list, like Slack's "Add channels"
    const add = h("button", "crow add", h("span", "ch", "+"), h("span", "nm", "채널 추가"));
    add.onclick = chanAdd;
    box.append(...section("chan", "채널", [...acctRows(chans, D), { node: add, hot: false }]));
  }
  { const sr = h("button", "crow", h("span", "ch", "⏰"), h("span", "nm", "예약")); sr.type = "button"; sr.onclick = () => sched.open(); box.append(sr); } // #324
  const ar = (A.meta.archived ?? []).filter((x) => !D.channels.has(x.id));
  if (ar.length) box.append(...section("arch", "보관된 채널", ar.map((x) => {
    const row = h("button", "crow muted", h("span", "ch", "#"), h("span", "nm", x.name));
    row.onclick = () => { const { sh, item } = sheet(); sh.append(h("div", "shead", `# ${x.name} (보관됨)`), item("📤 보관에서 꺼내기", () => deskAct("ch-arch", { ch: x.id, on: false }, "채널 꺼내기")),
      item("🗑 채널 지우기", () => { if (confirm(`#${x.name} 채널을 지울까요?`)) deskAct("ch-del", { ch: x.id }, "채널 지우기"); }, "bad")); };
    return { node: row, hot: false };
  }), ar.length));
  const left = (A.meta.left ?? []).slice(0, LEFT_SHOWN); // #421 like the desk's 보관함: the newest sessions left
  if (left.length) box.append(...section("left", "나간 세션", left.map((name) => {
    const row = h("button", "crow muted", h("span", "avw", avatar(name, "xs")), h("span", "nm", short(name)));
    row.onclick = () => { const { sh, item } = sheet(); sh.append(h("div", "shead", `${short(name)} (나간 세션)`), item("↩️ 세션 되돌리기", () => deskAct("lead-back", { name }, "세션 되돌리기"))); };
    return { node: row, hot: false };
  }), left.length));
  if (waiting.length) box.append(...section("wait", "답 기다림", waiting.map((L) => {
    const c = D.channels.get(L.chan);
    const row = h("button", "wait-card", avatar(L.name), h("div", "col",
      h("div", "top", h("b", "", short(L.name)), pill(L.open.kind), h("time", "", ago(L.open.at))),
      h("div", "pre", oneLine(stripAttach(L.open.body) || L.open.title, 120)),
      c ? h("div", "where", `# ${c.name}`) : null));
    row.onclick = () => go({ type: "lead", name: L.name });
    return { node: row, hot: false }; // #329 folding 답기다림 hides it (the 답 기다림 card above still counts it)
  }), waiting.length, "warn"));
  const loose = flatLeaders(pastSplit([...D.leaders.values()].filter((L) => !L.chan)));
  if (loose.length) box.append(...section("lead", "개별 워커", loose.map((x) => { const r = miniLeader(x.L); if (x.past) r.node.classList.add("past"); return r; })));
  return box;
}
// A section header that folds its rows (kept per desktop); a folded section still shows its rows marked hot (unread).
function section(key, title, rows, cnt = 0, cls = "") {
  const shut = Boolean(A.fold[key]);
  const hd = h("button", "sec fold" + (shut ? " shut" : ""), h("span", "caret", "▾"), h("span", "", title), cnt ? h("span", `cnt ${cls}`, String(cnt)) : null);
  hd.type = "button"; hd.setAttribute("aria-expanded", String(!shut));
  hd.onclick = () => { if (A.fold[key]) delete A.fold[key]; else A.fold[key] = 1; save(dk(A, "fold"), A.fold); render(); };
  return [hd, h("div", "list", ...(shut ? rows.filter((r) => r.hot) : rows).map((r) => r.node))];
}
const countBadge = (n) => (n ? h("span", "badge", n > 99 ? "99+" : String(n)) : null);
function chanRow(c, D) {
  const n = unreadChan(c, D), working = [...c.leaders].filter((x) => statusOf(x) === "working").length, dr = chanDraft(c);
  const mu = mutedChan(c.id);
  const row = h("button", "crow" + (n ? " unread" : "") + (mu ? " muted" : ""), h("span", "ch", "#"), h("span", "nm", c.name), mu ? muteMark() : null, dr ? draftTag() : null,
    working ? h("span", "work", dot("working"), String(working)) : null, countBadge(n));
  row.onclick = () => go({ type: "chan", id: c.id });
  return { node: row, hot: (n > 0 && !mu) || dr };
}
function miniLeader(L) {
  const n = unreadLeader(L);
  const dr = hasDraft(`ag:${L.name}`);
  const mu = mutedLead(L.name);
  const row = h("button", "crow" + (n ? " unread" : "") + (mu ? " muted" : ""), h("span", "avw", avatar(L.name, "xs"), ldot(L.name)), h("span", "nm", short(L.name)),
    mu ? muteMark() : null, dr ? draftTag() : null, L.open ? pill(L.open.kind) : null, countBadge(n));
  row.onclick = () => go({ type: "lead", name: L.name });
  return { node: row, hot: n > 0 || Boolean(L.open) || dr };
}
const LEFT_SHOWN = 20;
const pastSplit = (ls) => leaderSplit(ls, (L) => Boolean(L.open || statusOf(L.name)));
// #289 the desktop sheet (from the title): every paired desktop with its state, the one on screen checked, then 데스크톱 추가.
function deskSheet() {
  const { sh, item } = sheet();
  const DOT_T = { on: "연결됨", off: "꺼짐", wait: "연결 중" };
  sh.append(h("div", "shead", "데스크톱"));
  for (const d of S.desks) {
    const Dd = derive(d), w = waitingOf(Dd).length, u = w ? 0 : unreadAll(d, Dd), st = connCls(d);
    const b = item(h("span", "drow", h("i", `cdot ${st}`), h("span", "nm", label(d)), h("span", "st", DOT_T[st]),
      w ? h("span", "badge wait", w > 99 ? "99+" : String(w)) : u ? h("span", "udot") : null,
      h("span", "chk", d === A ? "✓" : "")), () => switchTo(d), d === A ? "cur" : "");
    b.setAttribute("aria-label", `${label(d)}: ${DOT_T[st]}${w ? `, 답 기다림 ${w}` : ""}${u ? ", 새 메시지" : ""}`);
    if (d === A) b.setAttribute("aria-current", "true");
    sh.append(b);
  }
  sh.append(item(h("span", "drow add", h("span", "plus", "＋"), h("span", "nm", "데스크톱 추가")), addSheet));
  sh.append(h("div", "hint", `앱 버전 ${APP_VERSION.replace(/^herdr-remote-/, "")}`));
}
// 워커 tab: every leader of this desktop, the live ones then the closed ones without a channel (#466), newest first; a channel's closed ones
// are reached from its thread list.
function leadersView(D) {
  const box = h("div", "home");
  const { now, past } = pastSplit([...D.leaders.values()]);
  if (!now.length && !past.length) { box.append(h("div", "empty", h("div", "big", "🧑‍💻"), "아직 워커가 없습니다")); return box; }
  const { chans, loose } = pastChannels(past, D.channels);
  const ls = flatLeaders({ now, past: loose });
  box.append(h("div", "sec", `워커 ${ls.length}명`), h("div", "list", ...ls.map((x) => { const r = leaderRow(x.L); if (x.past) r.classList.add("past"); return r; })));
  if (chans.length) box.append(h("div", "sec", "스레드 목록"), h("div", "list", ...chans.map((c) => threadsBtn(c.id, `# ${c.name}`, chanSum(D, c)))));
  return box;
}
// 활동 tab: the leaders' reports and the 코디네이터's lines, newest first, under filter chips.
const ACT_MAX = 100;
function activityItems(D) {
  const out = [];
  for (const L of D.leaders.values()) {
    const since = seenAt(`ag:${L.name}`), live = L.open && Date.now() - L.open.at < 7 * 86400e3;
    for (const r of L.recs) if (!isNote(r)) out.push({ at: r.at, kind: r.kind, r, name: L.name, chan: L.chan, open: live && L.open === r, unread: r.at > since });
  }
  for (const c of D.channels.values()) {
    const since = seenAt(`ch:${c.id}`);
    for (const r of D.hubs.get(c.hub) ?? []) if (r.kind === "say") out.push({ at: r.at, kind: "say", r, c, po: true, unread: r.at > since });
  }
  return out.sort((a, b) => b.at - a.at);
}
function activityView(D) {
  const box = h("div", "home act");
  if (S.act === "mention") box.dataset.act = "mention";
  box.append(h("div", "chips", ...ACT_FILTERS.map(([k, t]) => {
    const b = h("button", "chip" + (S.act === k ? " on" : ""), t); b.type = "button";
    b.setAttribute("aria-pressed", String(S.act === k));
    b.onclick = () => { S.act = k; render(); };
    return b;
  })));
  if (unreadAll(A, D)) { const b = h("button", "chip", "✓ 모두 읽음"); b.type = "button"; b.onclick = () => markAllRead(D); box.lastChild.append(b); } // #420
  if (S.act === "mention") { box.append(mentionList(D)); return box; }
  const list = activityRows(activityItems(D), S.act).slice(0, ACT_MAX);
  if (!list.length) { box.append(h("div", "empty", S.act === "all" ? "아직 활동이 없습니다" : "이 조건에 맞는 활동이 없습니다")); return box; }
  box.append(h("div", "list", ...list.map((g) => {
    const x = g.last, where = g.po ? g.c.name : D.channels.get(g.chan)?.name;
    const row = h("button", "arow" + (g.unread ? " unread" : ""), g.po ? avatar("코디네이터", "sm") : h("span", "avw", avatar(g.name, "sm"), ldot(g.name)),
      h("div", "col",
        h("div", "top", h("b", "", g.po ? "코디네이터" : short(g.name)), pill(x.kind), g.open ? h("span", "pill orange", "답 기다림") : null, h("time", "", ago(x.at))),
        h("div", "pre", oneLine(stripAttach(x.r.body) || x.r.title, 140)),
        h("div", "where", [where ? `# ${where}` : "", `${g.po ? "대화" : "보고"} ${g.count}개`].filter(Boolean).join(" · "))),
      countBadge(g.unread));
    row.onclick = () => go(g.po ? { type: "chan", id: g.c.id } : { type: "lead", name: g.name });
    return row;
  })));
  return box;
}
// #324 멘션 (활동 tab chip, like Slack's mentions list): every line the person sent to one leader by "@<leader>", newest first:
// from this phone, a channel line with an @ (A.mine: key ch:<id>, to.direct); from the desk, its direct records (A.deskmine: the desk's "@<leader>"
// chat lines and a direct leader's card answers). Each row: the leader (status dot), # 채널, time, my words, then the leader's newest report after
// it or a state. A tap opens that leader's thread at the line's time (focusAt).
function mentionItems(D) {
  const out = [], chanOfPo = (po) => [...D.channels.values()].find((c) => c.hub === po)?.name;
  for (const m of A.mine) if (m.key.startsWith("ch:") && m.to?.direct && m.to.agent) {
    out.push({ at: m.at, to: m.to.agent, text: stripAttach(m.text), files: m.files?.length ?? 0, src: "폰", failed: Boolean(m.failed),
      pending: !m.failed && !String(m.status ?? "").startsWith("전달"), status: m.status, where: D.channels.get(m.key.slice(3))?.name });
  }
  for (const x of A.deskmine) {
    const m = deskMsgOf(A, x);
    out.push({ at: x.ms, to: x.to, text: stripAttach(x.text), src: "데스크톱", failed: m.failed, pending: !m.failed && x.status !== "sent", status: m.status,
      where: (x.po && chanOfPo(x.po)) || D.channels.get(D.leaders.get(x.to)?.chan)?.name });
  }
  return out;
}
const MENTION_STATE = { failed: ["red", "보내지 못함"], wait: ["orange", "답 기다림"], none: ["gray", "아직 답 없음"] };
function mentionList(D) {
  const replies = new Map([...D.leaders].map(([n, L]) => [n, L.recs.filter((r) => !isNote(r))]));
  const seen = new Map([...D.leaders.keys()].map((n) => [n, seenAt(`ag:${n}`)]));
  const rows = mentionRows(mentionItems(D), replies, A.meta.roster ?? {}, seen, ACT_MAX);
  if (!rows.length) return h("div", "empty", "아직 @워커로 보낸 글이 없습니다");
  return h("div", "list", ...rows.map((x) => {
    const [cls, word] = x.state === "sending" ? ["gray", x.status || "보내는 중"] : MENTION_STATE[x.state] ?? [];
    const st = STATUS[statusOf(x.to)];
    const row = h("button", "arow mrow" + (x.unread ? " unread" : ""), h("span", "avw", avatar(x.to, "sm"), ldot(x.to)),
      h("div", "col",
        h("div", "top", h("b", "", short(x.to)), st ? h("span", "mst", st) : null, h("time", "", ago(x.at))),
        h("div", "where", `${x.where ? `# ${x.where} · ` : ""}${x.src}에서`),
        h("div", "pre", h("span", "me", "나: "), oneLine(x.text, 140) || (x.files ? "📎 첨부" : "")),
        x.reply ? h("div", "mre", avatar(x.to, "xs"), h("span", "", oneLine(stripAttach(x.reply.body) || x.reply.title, 120)), pill(x.reply.kind), h("time", "", ago(x.reply.at)))
          : word ? h("div", "mre none", h("span", `pill ${cls}`, word)) : null),
      x.unread ? h("span", "udot") : null);
    row.onclick = () => { focusAt = x.at; go({ type: "lead", name: x.to }); };
    return row;
  }));
}
// 검색 tab: while the desktop is connected the bridge searches every inbox file ({t:"search"}) and this phone adds what it sent;
// offline, the records this phone holds (leaders' reports, channel lines, what it sent).
function searchItems(D) {
  const out = [];
  for (const L of D.leaders.values()) for (const r of L.recs) if (!isNote(r)) {
    out.push({ at: r.at, text: `${r.title ?? ""}\n${stripAttach(r.body)}`, who: short(L.name), av: L.name, kind: r.kind, v: { type: "lead", name: L.name } });
  }
  for (const c of D.channels.values()) for (const r of D.hubs.get(c.hub) ?? []) if (((r.kind === "me" && !r.hc) || r.kind === "say") && !relayDup(r)) {
    out.push({ at: r.at, text: stripAttach(r.body), who: r.kind === "me" ? "나" : "코디네이터", av: r.kind === "me" ? "" : "코디네이터", where: c.name, v: { type: "chan", id: c.id } });
  }
  for (const m of A.mine) {
    if (m.key.startsWith("ch:") && mineMatched(D, m)) continue;
    const ch = m.key.startsWith("ch:");
    out.push({ at: m.at, text: m.text, who: "나", av: "", where: ch ? D.channels.get(m.key.slice(3))?.name : short(m.key.slice(3)),
      v: ch ? { type: "chan", id: m.key.slice(3) } : { type: "lead", name: m.key.slice(3) } });
  }
  for (const x of A.deskmine) out.push({ at: x.ms, text: x.text, who: "나", av: "", where: short(x.to), v: { type: "lead", name: x.to } });
  return out;
}
const SEARCH_MAX = 50;
function searchView(D) {
  const input = h("input", "search"); input.type = "search"; input.placeholder = "메시지 검색"; input.value = S.q;
  input.autocomplete = "off"; input.enterKeyHint = "search"; input.setAttribute("aria-label", "이 폰에 받은 메시지 검색");
  const res = h("div", "results");
  input.oninput = () => { S.q = input.value; fillSearch(res, derive()); };
  input.onkeydown = (e) => { if (e.key === "Enter") input.blur(); };
  fillSearch(res, D);
  const box = h("div", "home srch", h("div", "sbox", input), res);
  box.dataset.view = "search";
  return box;
}
// The desk's answer for the words on screen: {r: room, q, st: "wait" | "ok" | "fail", list, cut}. One request per words (debounced).
let srch = null, srchT = null;
function deskSearch(q) {
  const d = A;
  if (srch?.r === d.r && srch.q === q) return srch;
  srch = { r: d.r, q, st: "wait", list: [], cut: false };
  const mine = srch;
  clearTimeout(srchT);
  srchT = setTimeout(async () => {
    if (srch !== mine) return;
    const id = randomId(6);
    try {
      const m = await request(d, { t: "search", id, q }, "search", id, 20000);
      if (srch !== mine) return;
      Object.assign(mine, m.ok ? { st: "ok", list: cleanSearch(m.list), cut: m.cut === true } : { st: "fail", msg: typeof m.msg === "string" ? m.msg.slice(0, 80) : "" });
    } catch { if (srch === mine) mine.st = "fail"; }
    if (srch === mine && A === d && S.view.type === "search") { const res = $("main").querySelector(".srch .results"); if (res) fillSearch(res, derive()); }
  }, 350);
  return srch;
}
// A desk hit as a search row: a leader's report opens that leader; a channel line its channel (when this phone knows the channel).
function srvItems(D, list) {
  const out = [];
  for (const x of list) {
    if (x.file === "po") {
      const hub = x.agent.slice(3), c = [...D.channels.values()].find((y) => y.hub === hub);
      if (!c) continue;
      out.push({ at: x.at, text: x.snip, who: x.kind === "me" ? "나" : "코디네이터", av: x.kind === "me" ? "" : "코디네이터", where: c.name, v: { type: "chan", id: c.id } });
    } else out.push({ at: x.at, text: x.snip, who: short(x.agent), av: x.agent, kind: x.kind, v: { type: "lead", name: x.agent } });
  }
  return out;
}
function fillSearch(res, D) {
  const q = S.q.trim();
  const online = A.linked && A.desk;
  if (!q) { res.replaceChildren(h("div", "empty", "워커 보고와 채널 대화에서 찾습니다", h("div", "hint", online ? "데스크톱의 기록 전체에서 찾습니다" : "데스크톱이 연결돼 있지 않아 이 폰에 받아 둔 기록만 검색됩니다"))); return; }
  const local = searchHits(searchItems(D), q, SEARCH_MAX);
  let hits = local, note = online ? "" : "오프라인: 이 폰에 받아 둔 기록만 검색했습니다", more = hits.length === SEARCH_MAX;
  if (online && q.length <= 100) {
    const r = deskSearch(q);
    if (r.st === "ok") {
      const own = searchHits(searchItems(D).filter((x) => x.who === "나"), q, SEARCH_MAX);
      hits = mergeHits(srvItems(D, r.list), own, SEARCH_MAX); more = r.cut || hits.length === SEARCH_MAX;
    } else note = r.st === "wait" ? "데스크톱 기록 검색 중…" : `데스크톱 검색 실패${r.msg ? `: ${r.msg}` : ""} — 이 폰에 받아 둔 기록만 보여 줍니다`;
  }
  const hint = note ? h("div", "hint", note) : null;
  if (!hits.length) { res.replaceChildren(h("div", "empty", `‘${q.slice(0, 40)}’에 맞는 메시지가 없습니다`, hint)); return; }
  res.replaceChildren(h("div", "sec", `결과 ${hits.length}${more ? "+" : ""}개`), ...(hint ? [hint] : []), h("div", "list", ...hits.map((x) => {
    const row = h("button", "arow", x.av ? avatar(x.av, "sm") : h("span", "av sm me", "나"), h("div", "col",
      h("div", "top", h("b", "", x.who), x.kind ? pill(x.kind) : null, h("time", "", ago(x.at))),
      h("div", "pre hit", ...hitParts(x.text, q).map(([t, on]) => (on ? h("mark", "", t) : t))),
      x.where ? h("div", "where", x.v.type === "chan" ? `# ${x.where}` : x.where) : null));
    row.onclick = () => go(x.v);
    return row;
  })));
}
// The + button: pick where to write, then the conversation opens with the keyboard up (focus inside the tap, for iOS).
function composeSheet() {
  const D = derive(), { sh, item } = sheet();
  const open = (v) => { go(v); $("composer").hidden = false; text.focus(); };
  sh.append(h("div", "shead", "어디에 보낼까요?"));
  const chans = [...D.channels.values()].filter((c) => !c.guess || c.last).sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));
  for (const c of chans) sh.append(item(h("span", "drow", h("span", "ch", "#"), h("span", "nm", c.name)), () => open({ type: "chan", id: c.id })));
  const { now } = pastSplit([...D.leaders.values()]);
  if (now.length) sh.append(h("div", "shead", "워커에게 직접"));
  for (const L of now) sh.append(item(h("span", "drow", avatar(L.name, "xs"), h("span", "nm", short(L.name)),
    L.chan ? h("span", "st", `# ${D.channels.get(L.chan)?.name ?? L.chan}`) : null), () => open({ type: "lead", name: L.name })));
  if (!chans.length && !now.length) sh.append(h("div", "cinfo", h("p", "", "아직 보낼 곳이 없습니다. 데스크톱에서 채널이나 워커가 생기면 여기에 나타납니다.")));
}
// 초안 card: the conversations with unsent text (kept in this phone's storage per desktop, cleared on send).
function draftSheet(D) {
  const { sh, item } = sheet();
  sh.append(h("div", "shead", "보내지 않은 초안"));
  for (const k of draftKeys()) {
    const ch = k.startsWith("ch:"), name = ch ? `# ${D.channels.get(k.slice(3))?.name ?? k.slice(3)}` : short(k.slice(3));
    sh.append(item(h("span", "drow col2", h("b", "nm", name), h("span", "st", oneLine(A.draft[k], 80))),
      () => go(ch ? { type: "chan", id: k.slice(3) } : { type: "lead", name: k.slice(3) })));
  }
}
function leaderRow(L) {
  const n = unreadLeader(L);
  const row = h("button", "row" + (n ? " unread" : ""), h("span", "avw", avatar(L.name), ldot(L.name)), h("div", "col",
    h("div", "top", h("b", "", short(L.name)), kindTag(kindOfLive(L.name)), hasDraft(`ag:${L.name}`) ? draftTag() : null, L.open ? pill(L.open.kind) : null, h("time", "", ago(L.last?.at))),
    h("div", "pre", L.last ? oneLine(stripAttach(L.last.body) || L.last.title) : STATUS[statusOf(L.name)] ?? "")),
    n ? h("span", "badge", n > 99 ? "99+" : String(n)) : null);
  row.onclick = () => go({ type: "lead", name: L.name });
  return row;
}

// ---- #400 the channel's thread list (the desk's 스레드 panel): the bridge answers with the desk's own rows (진행 중 / 유휴 / 해결됨) ----------------------
const TH_ICON = { err: "⚠️", decision: "🙋", verify: "🙋", ask: "🙋", work: "🔄", eyes: "👀", done: "✓", "": "✓" };
let thr = null, thDone = null, thIdle = null, thMore = false; // thr: {r, id, st: "wait" | "ok" | "fail", data, msg, at, busy, q}
const THR_STALE_MS = 15000;
const thLast = new Map(); // #498 the last list per desktop + channel: the header badge keeps it while a fresh one is on its way
const thLastKey = (r, id) => `${r}:${id}`;
const thLastDrop = (r) => { for (const k of [...thLast.keys()]) if (k.startsWith(`${r}:`)) thLast.delete(k); };
function thLastRead(name) { for (const data of [...thLast.values(), thr?.data]) for (const r of [...(data?.open ?? []), ...(data?.idle ?? []), ...(data?.done ?? [])]) if (r.unread && (r.lead === name || r.workers?.includes(name))) r.unread = 0; }
const chanSum = (D, c) => threadsSummary(threadsKnown(null, thLast.get(thLastKey(A.r, c.id))), 3, (n) => statusOf(n) === "working");
function deskThreads(id, lines) { // lines: how many hub lines the channel view has now (a change asks again, #404)
  const d = A;
  if (!thr || thr.r !== d.r || thr.id !== id) { thr = { r: d.r, id, st: "wait", data: null, msg: "", at: 0, busy: false, q: "" }; thDone = null; thIdle = null; thMore = false; }
  const cur = thr;
  const idle = Date.now() - cur.at;
  if (!cur.busy && (idle > THR_STALE_MS || (lines !== undefined && lines !== cur.lines && idle > 2000))) {
    cur.busy = true; cur.at = Date.now(); cur.lines = lines;
    const rid = randomId(6);
    request(d, { t: "threads", id: rid, ch: id }, "threads", rid, 20000).then((m) => {
      if (m.ok) { cur.st = "ok"; cur.data = cleanThreads(m); cur.hide = cleanHide(m); thLast.set(thLastKey(d.r, id), cur.data); } else { thLast.delete(thLastKey(d.r, id)); if (!cur.data) { cur.st = "fail"; cur.msg = typeof m.msg === "string" ? m.msg.slice(0, 80) : ""; } }
    }, () => { thLast.delete(thLastKey(d.r, id)); if (!cur.data) { cur.st = "fail"; cur.msg = "응답이 없습니다. 데스크톱의 원격 연결(브리지)을 새 버전으로 다시 켜 주세요"; } }).finally(() => {
      cur.busy = false; cur.at = Date.now();
      if (thr === cur && A === d && S.view.type === "threads" && S.view.id === id) { const res = $("main").querySelector(".thl"); if (res) fillThreads(res, derive(), id); }
      else if (thr === cur && A === d && (S.view.type === "chan" || S.view.type === "lead")) render(); // #404 the channel and the worker's thread draw again with the thread lines moved
    });
  }
  return cur;
}
const SVG_NS = "http://www.w3.org/2000/svg";
function icon(d) {
  const s = document.createElementNS(SVG_NS, "svg"); s.setAttribute("viewBox", "0 0 24 24");
  const p = document.createElementNS(SVG_NS, "path"); p.setAttribute("d", d); s.append(p);
  return s;
}
const ICON_THREADS = "M4 5h16v11H9l-5 4zM8 9h8M8 12h5", ICON_TERM = "M3 5h18v14H3zM7 10l3 2-3 2M12 15h5";
// #488 the channel header's 스레드 icon: the unread count (or the open count) as its badge; the working leaders' avatars (#485) beside it
function threadsBtn(id, text, sum) {
  const who = sum?.working.length ? ` · 작업 중 ${sum.working.map(short).join(", ")}${sum.more ? ` 외 ${sum.more}명` : ""}` : "";
  const hav = who ? h("span", "hav", ...sum.working.map((n) => avatar(n, "xs")), h("span", "dot working")) : null;
  const b = h("button", "icon-btn hact th", hav, icon(ICON_THREADS), sum?.unread ? h("span", "hbadge", String(sum.unread)) : sum?.open ? h("span", "hbadge n", String(sum.open)) : null);
  b.type = "button"; b.setAttribute("aria-label", `${text}${sum?.unread ? ` · 안 읽음 ${sum.unread}` : ""}${who}`); b.title = b.getAttribute("aria-label");
  b.onclick = () => go({ type: "threads", id });
  return b;
}
function chanThreadSum(D, id) {
  const c = D.channels.get(id); if (!c) return null;
  const tdata = threadsKnown(deskThreads(id, (D.hubs.get(c.hub) ?? []).length).data, thLast.get(thLastKey(A.r, id)));
  return threadsSummary(tdata, 3, (n) => statusOf(n) === "working");
}
function headActs(D, v) {
  if (v.type === "chan") { const c = D.channels.get(v.id), tsum = c ? chanThreadSum(D, v.id) : null; return c ? [threadsBtn(v.id, threadsBtnText(tsum.open), tsum), termBtn({ hub: c.hub }, "코디네이터 터미널")] : []; }
  if (v.type === "lead" && isSubThread(v.name)) return []; // #492 a subagent has no terminal
  if (v.type === "lead") return [termBtn({ agent: v.name }, `${short(v.name)} 터미널`)];
  return [];
}
function threadRow(r, resting = false) {
  const who = r.sub ? r.sub.role || "서브에이전트" : r.workers.map(short).join(", "); // #492 a subagent's thread names its role
  const row = h("button", "crow th" + (r.unread ? " unread" : ""), h("span", "avw", avatar(r.sub ? who : r.lead, "xs"), r.sub ? null : ldot(r.lead)),
    h("span", "col", h("span", "nm", r.task || who), h("span", "sum", oneLine((r.task ? `${who} · ` : "") + (r.summary || r.title || (r.sub ? (r.status === "work" ? "작업 중" : "끝남") : "(내용 없음)")), 90))),
    h("span", "ti", resting && r.status !== "done" ? "💤" : TH_ICON[r.status] ?? "·"), h("time", "", ago(r.ms)), r.unread ? h("span", "udot") : null);
  row.onclick = () => go({ type: "lead", name: r.kind === "lead" ? r.lead : r.workers[0] ?? r.lead });
  return row;
}
function fillThreads(res, D, id) {
  const st = deskThreads(id);
  if (!st.data) { res.replaceChildren(h("div", "hint", st.st === "fail" ? st.msg || "스레드 목록을 불러오지 못했습니다" : "스레드 목록을 불러오는 중…")); return; }
  const open = threadSearch(st.data.open, st.q), idle = threadSearch(st.data.idle, st.q), done = threadSearch(st.data.done, st.q);
  const fold = threadFolds(open.length, thIdle, thDone);
  const ih = h("button", "sec fold" + (fold.idle ? "" : " shut"), h("span", "caret", "▾"), h("span", "", `유휴 · ${idle.length}`));
  ih.type = "button"; ih.setAttribute("aria-expanded", String(fold.idle));
  ih.onclick = () => { thIdle = !fold.idle; fillThreads(res, D, id); };
  const dh = h("button", "sec fold" + (fold.done ? "" : " shut"), h("span", "caret", "▾"), h("span", "", `해결됨 · ${done.length}`));
  dh.type = "button"; dh.setAttribute("aria-expanded", String(fold.done));
  dh.onclick = () => { thDone = !fold.done; fillThreads(res, D, id); };
  const shown = threadDoneShown(done, thMore, st.q), more = h("button", "thmore", `더 보기 · ${done.length - THREAD_DONE_MAX}개`);
  more.type = "button"; more.onclick = () => { thMore = true; fillThreads(res, D, id); };
  res.replaceChildren(h("div", "sec", `진행 중 · ${open.length}`),
    ...(open.length ? open.map(threadRow) : [h("div", "hint", st.q ? "찾는 스레드가 없습니다" : "진행 중인 스레드가 없습니다")]),
    ...(idle.length ? [ih, ...(fold.idle ? idle.map((r) => threadRow(r, true)) : [])] : []),
    ...(done.length ? [dh, ...(fold.done ? shown.map(threadRow) : [])] : []),
    ...(fold.done && shown.length < done.length ? [more] : []));
}
function threadsView(D, id) {
  if (thr?.id === id) thr.at = 0; // coming back to the list asks again: the read marks moved
  const st = deskThreads(id);
  const input = h("input", "search"); input.type = "search"; input.placeholder = "스레드 검색"; input.value = st.q; input.autocomplete = "off"; input.enterKeyHint = "search";
  input.setAttribute("aria-label", "스레드 검색");
  const res = h("div", "results thl");
  input.oninput = () => { st.q = input.value; fillThreads(res, D, id); };
  input.onkeydown = (e) => { if (e.key === "Enter") input.blur(); };
  fillThreads(res, D, id);
  const box = h("div", "home srch", h("div", "sbox", input), res);
  box.dataset.view = "threads";
  return box;
}
function chanView(D, id) {
  const c = D.channels.get(id);
  const hub = c ? D.hubs.get(c.hub) ?? [] : [];
  const box = h("div", "conv");
  const byPid = new Map();
  for (const r of hub) if (r.pid && (r.kind === "fwd" || r.kind === "img")) (byPid.get(r.pid) ?? byPid.set(r.pid, []).get(r.pid)).push(r);
  const items = [], usedPid = new Set(), hide = c ? deskThreads(id, hub.length).hide : null; // #404 the desk's channel body leaves a thread's replies out
  const pending = A.mine.filter((x) => x.key === `ch:${id}` && !x.thread && !mineMatched(D, x));
  const own = [...hub.filter((x) => x.kind === "me" && !x.hc && !relayDup(x) && !lineHome(hide, x) && !D.pthOf.has(x)), ...pending];
  const sayItem = (s) => ({ at: s.at, by: "po", node: (hd) => h("div", "grp", poSayRow(D, id, s, hd), poThreadChip(D, id, s)) });
  for (const r of hub) {
    if (relayDup(r)) { usedPid.add(r.pid); continue; }
    if (lineHome(hide, r)) { if (r.kind === "me" && !r.hc) usedPid.add(r.pid); continue; }
    if (r.kind === "me" && !r.hc && D.pthOf.has(r)) { usedPid.add(r.pid); continue; } // #324 a reply in a 코디네이터 bubble's thread shows in that thread
    if (r.kind === "me" && !r.hc) {
      const att = byPid.get(r.pid) ?? []; usedPid.add(r.pid);
      const all = D.ans.get(r) ?? [], rep = all.filter((s) => answerInline(r, s, own));
      for (const s of all) if (!rep.includes(s)) items.push(sayItem(s));
      items.push({ at: r.at, by: rep.length ? "po" : "me", node: (hd) => {
        const row = mineRow({ text: r.body, at: r.at, rx: r.rx }, hd, rxRow(D, r)), ex = threadChips(att, D);
        if (!ex && !rep.length) return row;
        // the 코디네이터's answer right under the line it answers, before any later message (the desk puts it in that line's thread)
        return h("div", "grp", row, ...rep.flatMap((s, i) => [poSayRow(D, id, s, i === 0), poThreadChip(D, id, s)]), ex);
      } });
    } else if (r.kind === "say" && !D.placed.has(r)) items.push(sayItem(r));
    else if (r.kind === "me" && r.hc && coordMode()) { const w = workerCard(r.body); if (w) items.push({ at: r.at, by: r.hc, node: () => reportRow(r.hc, w, r.at) }); }
  }
  for (const [pid, att] of byPid) if (!usedPid.has(pid)) items.push({ at: att[0].at, node: () => threadChips(att, D) ?? h("span") });
  // what this phone sent that the hub has not written back yet
  for (const m of pending) items.push({ at: m.at, by: "me", node: (hd) => mineRow(m, hd, rxRow(D, m)) }); // #324 a thread reply waits in its thread
  const tl = h("div", "tl", ...timeline(items));
  if (!items.length) tl.append(h("div", "empty", "이 채널의 대화가 아직 없습니다"));
  if (c) box.append(olderRow(`ch:${id}`, { hub: c.hub }, hub[0]?.at));
  box.append(tl);
  // #289: the blocked 코디네이터's question, answered from here (the desk's promptPanel)
  if (c && A.live?.[`po:${c.hub}`]?.s === "blocked") box.append(promptPanel(c.hub));
  else if (c && PROMPT?.hub === c.hub) PROMPT = null; // the next question is read afresh
  const wk = workRows(D, c ? [`po:${c.hub}`, ...c.leaders] : []);
  if (wk) box.append(wk);
  return box;
}
// #324 under a 코디네이터 bubble that answers none of the person's lines: 스레드로 답하기, or how many replies its thread has (the desk's #322)
function poThreadChip(D, id, r) {
  if (coordMode()) return null; // free answers go in the channel's own input
  const rid = poRootId(r), mine = A.mine.filter((m) => m.key === `ch:${id}` && m.thread === rid && !mineMatched(D, m));
  const n = (D.pthBy.get(r)?.length ?? 0) + mine.length;
  const b = h("button", "thread", h("span", "n", n ? `답글 ${n}개` : "스레드로 답하기"), h("span", "go", "›"));
  b.onclick = () => go({ type: "pthread", id, root: rid });
  return h("div", "threads", b);
}
// A 코디네이터 bubble; in the coordinator preset one with a single "N안:" group gets a choice card (the desk's poDecision).
function poSayRow(D, id, s, head) {
  const base = { who: "코디네이터", label: "코디네이터", at: s.at, rk: rxKeyOf(s), rxEl: rxRow(D, s, rxKeyOf(s), true) };
  const ch = coordMode() ? poChoices(untag(s.body)) : null, pc = coordMode() ? poCardText(untag(s.body)) : null;
  if (!ch && !pc) return msgRow({ ...base, body: s.body }, head);
  const c = D.channels.get(id), hub = D.hubs.get(c?.hub) ?? [];
  // the leader report cards' look: title, sections, PR buttons; the choice card (if any) sits inside it
  const wrap = pc ? cardBox(pc, s.body, A.meta?.repos?.[c?.hub] ?? "", "코디네이터", s.at) : null;
  if (!ch) return msgRow({ ...base, body: "", extra: wrap }, head);
  const done = choicePressed([...hub.filter((x) => x.kind === "me" && !x.hc).map((x) => ({ at: x.at, text: stripAttach(x.body) })), ...A.mine.filter((m) => m.key === `ch:${id}` && !m.failed).map((m) => ({ at: m.at, btn: m.btn }))], s.at);
  const card = h("div", "pochoice" + (done ? " done" : ""), h("div", "pch", "결정 필요"));
  for (const o of ch.opts) {
    const rec = o.n === ch.rec;
    const b = h("button", "pco" + (rec ? " rec" : ""), h("b", "", `${o.n}안`), h("span", "t", o.text), rec ? h("span", "tag", "추천") : null);
    b.disabled = done;
    if (!done) b.onclick = () => send({ hub: c?.hub ?? id, key: `ch:${id}`, btn: true }, `${o.n}안 선택`, []);
    card.append(b);
  }
  if (ch.rec && ch.why) card.append(h("div", "why", `추천 이유: ${ch.why}`));
  card.append(h("div", "hint", done ? "답한 질문입니다" : "다른 답은 아래 입력창에 적어 보내세요"));
  if (wrap) { wrap.append(card); return msgRow({ ...base, body: "", extra: wrap }, head); }
  return msgRow({ ...base, body: ch.intro, extra: card }, head);
}
// The 코디네이터 card (title, sections, PR buttons): its channel bubbles, and (#434) the report and reply bubbles of a thread
function cardBox(pc, raw, repo, label, at, top = null, agent = "") {
  const wrap = h("div", "card pocard", top);
  if (pc.title) wrap.append(h("div", "mt", pc.title));
  const body = linkRefsMd(pc.body, repo);
  if (pc.body) wrap.append(foldable(md(body), pc.body, () => openReader({ label, at, title: pc.title, body })));
  const pr = prChips(agent, raw, repo);
  if (pr) wrap.append(pr);
  return wrap;
}
// #434 a 코디네이터 line inside a thread: the channel's card when it has a title or sections, else the plain bubble
function poReplyRow(D, s, hd, repo) {
  const pc = coordMode() ? poCardText(untag(s.body)) : null;
  return msgRow({ who: "코디네이터", label: "코디네이터", at: s.at, body: pc ? "" : s.body, extra: pc ? cardBox(pc, s.body, repo, "코디네이터", s.at) : null, rk: rxKeyOf(s), rxEl: rxRow(D, s, rxKeyOf(s), true) }, hd);
}
// A worker's report to the coordinator, as one line in the channel: who, what kind, the line that matters. Tapping opens the worker.
function reportRow(name, w, at) {
  const b = h("button", "rline", avatar(name, "sm"), h("b", "nm", short(name)), pill(w.kind), h("span", "t", w.line || KIND[w.kind]), h("time", "", hm(at)));
  b.onclick = () => go({ type: "lead", name });
  return h("div", "rlinew", b);
}
// #324 one 코디네이터 bubble's thread: the bubble, the person's replies in it (context line hidden) with the 코디네이터's answers, and what this phone sent
// that the hub has not written back yet. The composer under it sends thread replies (the bridge adds the context line).
function poRootOf(D, v) {
  const c = D.channels.get(v.id);
  return (D.hubs.get(c?.hub) ?? []).find((r) => r.kind === "say" && !D.hcPlaced.has(r) && poRootId(r) === v.root) ?? null;
}
function pthreadView(D, v) {
  const root = poRootOf(D, v), items = [];
  const say = (s, hd) => poReplyRow(D, s, hd, A.meta?.repos?.[D.channels.get(v.id)?.hub] ?? "");
  if (root) items.push({ at: root.at, by: "po", node: (hd) => say(root, hd) });
  const hub = D.hubs.get(D.channels.get(v.id)?.hub) ?? [];
  for (const r of (root && D.pthBy.get(root)) ?? []) {
    const ex = threadChips(hub.filter((x) => x.pid && x.pid === r.pid && (x.kind === "fwd" || x.kind === "img")), D); // its pictures and hand-overs
    items.push({ at: r.at, by: "me", node: (hd) => { const row = mineRow({ text: stripPoCtx(r.body), at: r.at, rx: r.rx }, hd, rxRow(D, r)); return ex ? h("div", "grp", row, ex) : row; } });
    for (const s of D.ans.get(r) ?? []) items.push({ at: s.at, by: "po", node: (hd) => say(s, hd) });
  }
  for (const m of A.mine.filter((x) => x.key === `ch:${v.id}` && x.thread === v.root)) {
    if (!mineMatched(D, m)) items.push({ at: m.at, by: "me", node: (hd) => mineRow(m, hd, rxRow(D, m)) });
  }
  const tl = h("div", "tl", ...timeline(items));
  if (!root) tl.prepend(h("div", "empty", "이 스레드의 원래 메시지가 이 폰에 없습니다"));
  return h("div", "conv", tl);
}
const IMG_FILE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,119}$/;
// #289 터미널 보기 (read only), #488 as a header icon of the conversation
function termBtn(target, title) {
  const b = h("button", "icon-btn hact", icon(ICON_TERM)); b.type = "button";
  b.setAttribute("aria-label", "터미널 보기"); b.title = "터미널 보기";
  b.onclick = () => openScreen(target, title);
  return b;
}
// #289 이전 기록 더 보기: older records of this conversation's inbox file, a page at a time, merged like any other (addRecs).
// Per desktop and view: where the desk's file read stopped (next) and whether its start was reached (done). In memory only.
const OLDER = new Map();
let focusAt = null; // #324 a 멘션 row: the next render of a leader's thread scrolls to the first row at or after this time
let anchorNext = null; // the distance from the bottom to keep in the next render, so records added above do not move what is on screen
function olderRow(vk, target, oldest) {
  const st = OLDER.get(`${A.r}|${vk}`) ?? {};
  if (st.done) return h("div", "older", h("span", "", "처음 기록까지 모두 받았습니다"));
  const b = h("button", "linkish", st.busy ? "불러오는 중…" : "이전 기록 더 보기"); b.type = "button"; b.disabled = Boolean(st.busy);
  b.onclick = () => loadOlder(A, vk, target, oldest);
  return h("div", "older", b);
}
async function loadOlder(d, vk, target, oldest) {
  if (!(d.linked && d.desk)) { toast("데스크톱이 연결돼 있지 않습니다"); return; }
  const k = `${d.r}|${vk}`, st = OLDER.get(k) ?? {};
  if (st.busy) return;
  st.busy = true; OLDER.set(k, st); touch(d);
  let got = 0;
  try {
    // a window of the file can hold only records the phone has: up to 3 reads further back before saying so
    for (let n = 0; n < 3 && !got && !st.done; n++) {
      const id = randomId(6);
      const r = await request(d, { t: "older", id, ...target, before: Number.isFinite(oldest) ? oldest : 0, off: st.next || 0 }, "older", id, 30000);
      if (r.ok !== true) { toast(typeof r.msg === "string" && r.msg ? r.msg.slice(0, 120) : "이전 기록을 받지 못했습니다"); break; }
      got += Number.isInteger(r.n) ? r.n : 0;
      st.next = Number.isInteger(r.next) && r.next > 0 ? r.next : 0;
      if (!st.next) st.done = true;
    }
    if (!got && st.done) toast("더 이전 기록이 없습니다");
  } catch (e) { toast(`이전 기록을 받지 못했습니다: ${e.message}`); }
  st.busy = false; touch(d);
}
// #289: the blocked 코디네이터's question panel. PROMPT = {d, hub, busy, p (cleanPrompt)}: read once when the 코디네이터 becomes blocked, again on 다시 읽기
// and after a key. The keys are sent with the signature of the question they were built from; the desk refuses them on any other screen.
let PROMPT = null;
function loadPrompt(hub) {
  const d = A;
  const mine = { d, hub, busy: true, p: PROMPT?.d === d && PROMPT.hub === hub ? PROMPT.p : null };
  PROMPT = mine;
  if (!(d.linked && d.desk)) { mine.busy = false; mine.p = { ok: false, msg: "데스크톱이 연결돼 있지 않습니다", lines: [], options: [] }; return; }
  const id = randomId(6);
  request(d, { t: "prompt", id, hub }, "prompt", id, 20000).then(cleanPrompt, (e) => ({ ok: false, msg: e.message, lines: [], options: [] }))
    .then((p) => { if (PROMPT !== mine) return; mine.busy = false; mine.p = p; touch(d); });
}
async function pressPrompt(hub, key) {
  const d = A, P = PROMPT;
  if (!P || P.hub !== hub || P.busy) return;
  if (!P.p?.ok || !P.p.sig) { toast(`코디네이터의 화면을 읽지 못해 처음 본 질문이 없어 ${key}를 누르지 않았습니다. 다시 읽기를 누르세요.`); return; }
  P.busy = true; touch(d);
  const id = randomId(6);
  let r;
  try { r = await request(d, { t: "pkey", id, hub, key, sig: P.p.sig }, "pkeyack", id, 20000); } catch (e) { r = { ok: false, msg: `${key}를 누르지 못했습니다: ${e.message}` }; }
  P.busy = false;
  toast(typeof r.msg === "string" && r.msg ? r.msg.slice(0, 200) : r.ok ? `${key}를 눌렀습니다` : `${key}를 누르지 못했습니다`);
  if (PROMPT !== P) return;
  if (r.changed) loadPrompt(hub); // a new question: the person reads it before any key
  else if (r.ok) setTimeout(() => { if (PROMPT === P) { loadPrompt(hub); touch(d); } }, 700);
  touch(d);
}
function promptPanel(hub) {
  if (!PROMPT || PROMPT.d !== A || PROMPT.hub !== hub) loadPrompt(hub);
  const P = PROMPT, p = P.p, lines = p?.ok ? p.lines : [], opts = p?.ok ? p.options : [];
  const note = !p ? "화면을 읽는 중…"
    : !p.ok ? p.msg || "화면을 읽지 못했습니다. '다시 읽기'를 누르세요."
    : !lines.length ? "화면을 읽지 못했습니다. '다시 읽기'를 누르거나 데스크톱에서 직접 답하세요."
    : !opts.length ? "선택지를 찾지 못했습니다. 아래 화면 그대로를 보고 Enter / Esc로 답하거나 데스크톱에서 직접 답하세요." : "";
  const off = !p?.ok || P.busy;
  const key = (k, label, cls = "") => { const b = h("button", `pk${cls}`, label); b.type = "button"; b.disabled = off; b.onclick = () => pressPrompt(hub, k); return b; };
  const again = h("button", "pk", P.busy ? "읽는 중…" : "다시 읽기"); again.type = "button"; again.disabled = P.busy;
  again.onclick = () => { loadPrompt(hub); touch(A); };
  return h("div", "pp",
    h("div", "pp-t", "코디네이터가 질문 중입니다 — 화면 끝"),
    note ? h("div", "pp-n", note) : null,
    lines.length ? h("pre", "pp-l", lines.join("\n")) : null,
    h("div", "pp-k", ...opts.map((o) => { const b = key(o.key, optionText(o), o.on ? " on" : ""); b.title = o.label; return b; }),
      ...(p?.tabs ? [key("left", "← 이전 질문"), key("right", "다음 질문 →")] : []),
      key("enter", "Enter"), key("esc", "Esc"), again));
}
function threadChips(att, D) {
  const out = [];
  const imgs = att.filter((r) => r.kind === "img").reduce((n, r) => n + (r.n ?? 0), 0);
  // #289: the pictures a newer bridge names open full screen; the rest stay one count chip
  const named = att.filter((r) => r.kind === "img").flatMap((r) => (Array.isArray(r.imgs) ? r.imgs : [])).filter((x) => typeof x === "string" && IMG_FILE.test(x)).slice(0, 8);
  named.forEach((x, i) => out.push(imgChip(x, named.length > 1 ? `사진 ${i + 1}` : "사진")));
  if (imgs > named.length) out.push(h("span", "att", `📷 사진 ${named.length ? `${imgs - named.length}장 더` : `${imgs}장`}`));
  const seen = new Set();
  for (const r of att.filter((x) => x.kind === "fwd")) {
    if (seen.has(r.to)) continue; seen.add(r.to);
    const newest = D.lastFwd.get(`${r.agent.slice(3)}|${r.to}`);
    if (newest && newest !== r) { out.push(h("span", "att", `→ ${short(r.to)}`)); continue; } // the thread itself is under the newer message
    const L = D.leaders.get(r.to);
    const replies = L ? L.recs.filter((x) => !isNote(x)) : [];
    const last = replies.at(-1);
    const b = h("button", "thread", h("span", "avw", avatar(r.to, "xs"), ldot(r.to)), h("b", "", short(r.to)),
      h("span", "n", replies.length ? `답글 ${replies.length}개 · ${ago(last.at)}` : "전달됨"), last ? pill(last.kind) : null, h("span", "go", "›"));
    b.onclick = () => go({ type: "lead", name: r.to });
    out.push(b);
  }
  return out.length ? h("div", "threads", ...out) : null;
}

function leadView(D, name) {
  const L = D.leaders.get(name) ?? D.subt?.get(name) ?? { name, recs: [], open: null };
  const items = [], repo = pillRepo(L.recs.map((x) => x.link)); // #324 a bare "PR #N" belongs to the repo this leader's links name
  const rrx = reportRx(L.subs), agRx = (r) => agentChips(rrx.get(String(r.at)), name); // #482 the reviewer's 👍 / 🔧, the 🎉 of a merge
  for (const r of L.recs) {
    if (r.kind === "answered") { items.push({ at: r.at, note: true, node: () => h("div", "sys", "✓ 답을 받았습니다") }); continue; }
    // a hook's raw 자동 전달: a quiet status line, never a card (the desk's autoRow); its words open in the reader
    if (r.kind === "auto") {
      const body = untag(r.body);
      items.push({ at: r.at, note: true, node: () => { const b = h("button", "sys auto", "↪ 자동 전달", body ? h("span", "", ` · ${oneLine(body)}`) : null);
        b.onclick = () => openReader({ label: short(name), at: r.at, title: "자동 전달", body }); return b; } });
      continue;
    }
    const isOpen = L.open === r || L.ask === r, fe = { key: `${r.at}:${r.kind}`, who: `l:${name}`, leader: name, ms: r.at, it: { kind: r.kind }, waiting: L.open === r };
    // 시작: one centered line like the desk's notice; a tap opens the whole report
    const word = NOTICE_WORD[r.kind];
    if (r.kind === "start" && !isOpen) {
      const tt = String(r.title ?? "").replace(/^\[[^\]]+\]\s*/, "").trim(), title = PLAIN_TITLE.test(tt) ? "" : tt, body = untag(r.body);
      items.push({ at: r.at, fe, node: () => { const b = h("button", "notice", h("span", "", noticeText(short(name), word, { title, body })));
        b.onclick = () => openReader({ label: short(name), at: r.at, kind: r.kind, title, body }); return b; } });
      continue;
    }
    // #434 a report that needs no answer: the 코디네이터's card (the desk thread's reportReply), its kind on top
    const tt = String(r.title ?? "").replace(/^\[[^\]]+\]\s*/, "").trim();
    const pc = isOpen || r.kind === "decision" || r.kind === "verify" ? null : reportCardText(tt, untag(r.body));
    if (pc) {
      const raw = `${r.link ?? ""}\n${r.title ?? ""}\n${r.body ?? ""}`, rr = pillRepo([r.link]) || repo;
      items.push({ at: r.at, by: name, fe, node: (hd) => msgRow({ who: name, label: short(name), at: r.at, body: "",
        extra: h("div", "", cardBox(pc, raw, rr, short(name), r.at, KIND[r.kind] ? h("div", "ch", pill(r.kind)) : null, name), r.link && !String(r.body ?? "").includes(r.link) ? inline(h("div", "link"), r.link) : null, agRx(r)),
        rk: rxKeyOf(r), rxEl: rxRow(D, r, rxKeyOf(r), true) }, hd) });
      continue;
    }
    items.push({ at: r.at, by: name, fe, node: (hd) => msgRow({ who: name, label: short(name), at: r.at, kind: r.kind, title: r.title, body: r.body,
      extra: h("div", "", r.link && !String(r.body ?? "").includes(r.link) ? inline(h("div", "link"), r.link) : null,
        prChips(name, `${r.link ?? ""}\n${r.title ?? ""}\n${r.body ?? ""}`, pillRepo([r.link]) || repo, isOpen && r.kind === "verify"), isOpen ? decisionBox(L, r, false, D) : null, agRx(r)),
      rk: rxKeyOf(r), rxEl: rxRow(D, r, rxKeyOf(r), true) }, hd) });
  }
  // the person's channel messages that were handed to this leader, and (#404) the lines typed in this thread and answered there, which the channel body leaves out
  const hide = L.chan && D.channels.get(L.chan) ? deskThreads(L.chan, (D.hubs.get(D.channels.get(L.chan).hub) ?? []).length).hide : null;
  for (const [hk, hub] of D.hubs) {
    const fw = new Set(hub.filter((r) => r.kind === "fwd" && r.to === name).map((r) => r.pid));
    if (fw.size) for (const r of hub) if (r.kind === "me" && !r.hc && fw.has(r.pid)) {
      if (r.relay === name && relayDup(r)) continue; // #368 #483 the answer line is not what the person wrote: their words only, and not at all when the same answer is already their own bubble
      items.push({ at: r.at, by: "me", node: (hd) => mineRow({ text: stripPoCtx(r.body), at: r.at, rx: r.rx, from: "채널에서" }, hd, rxRow(D, r)) });
    }
    for (const r of hub) {
      if (lineHome(hide, r) !== name || (r.kind === "me" && fw.has(r.pid)) || relayDup(r)) continue;
      if (r.kind === "me") items.push({ at: r.at, by: "me", node: (hd) => mineRow({ text: stripPoCtx(r.body), at: r.at, rx: r.rx }, hd, rxRow(D, r)) });
      else items.push({ at: r.at, by: "po", node: (hd) => poReplyRow(D, r, hd, A.meta?.repos?.[hk] ?? repo) });
    }
  }
  for (const b of subBubbles(L.subs, name)) items.push({ at: b.at, by: `sub:${b.from}`, note: true, node: (hd) => subRow(name, b, hd) });
  for (const m of A.mine.filter((x) => x.key === `ag:${name}`)) items.push({ at: m.at, by: "me", node: (hd) => mineRow(m, hd, rxRow(D, m)) });
  for (const x of A.deskmine.filter((y) => y.to === name)) { const m = deskMsgOf(A, x); items.push({ at: m.at, by: "me", node: (hd) => mineRow(m, hd, rxRow(D, m)) }); }
  // what the 코디네이터 answered to this leader's messages (kept out of the channel, like the desk)
  for (const s of D.hcSays.get(name) ?? []) items.push({ at: s.at, by: "po", node: (hd) => poReplyRow(D, s, hd, repo) });
  const tl = h("div", "tl", ...timeline(foldItems(items)));
  if (!items.length) tl.append(h("div", "empty", isSubThread(name) ? "이 서브에이전트의 글이 아직 없습니다" : "아직 보고가 없습니다"));
  if (isSubThread(name)) {
    // #492 the bridge's backlog keeps only the newest subagent threads: an older one fetches its own file once
    if (!L.subs?.length && !OLDER.has(`${A.r}|ag:${name}`) && A.linked && A.desk) queueMicrotask(() => loadOlder(A, `ag:${name}`, { agent: name }));
    return h("div", "conv", olderRow(`ag:${name}`, { agent: name }, L.subs?.[0]?.at), tl, h("div", "hint", "코디네이터가 띄운 서브에이전트의 스레드입니다. 답은 채널에서 코디네이터에게 보내세요."));
  }
  return h("div", "conv", olderRow(`ag:${name}`, { agent: name }, L.recs[0]?.at), tl, workRows(D, [name], { lead: name }));
}
// "<emoji> <who>" chips of the agents' reactions (a worker's own name shortened), or null.
function agentChips(list, worker) {
  if (!list?.length) return null;
  return h("div", "rx left", ...list.map((r) => { const who = r.by === worker || /^[a-z]+-\d+-/.test(r.by) ? short(r.by) : r.by; const c = h("span", "chip subrx", `${r.emoji} ${who}`); c.title = `${who}${SUB_RX_TIP[r.emoji] ? ` · ${SUB_RX_TIP[r.emoji]}` : ""}`; return c; }));
}
// A worker's subagent conversation (the desk's subRow, #442): the worker's ask and the subagent's answer as named bubbles, the subagent's reactions under the ask.
// #482: a progress note (type "note") has no addressee; the coordinator's message (type "hc") has the 코디네이터's name.
function subRow(worker, b, head) {
  const who = b.ask ? short(worker) : b.from, to = b.type === "note" ? "" : b.ask ? b.to : b.to === "코디네이터" ? b.to : short(b.to || worker);
  const coord = b.type === "hc" || b.from === "코디네이터"; // the 코디네이터's own avatar and colour, like the desk
  const av = avatar(b.ask ? worker : coord ? "코디네이터" : `${worker}/${b.from}`);
  if (!b.ask && !coord) av.textContent = (b.from.match(/[A-Za-z0-9가-힣]/)?.[0] ?? "?").toUpperCase();
  const content = h("div", "mc", head ? h("div", "mh", h("b", "", who), to ? h("span", "subto", `→ ${to}`) : null, h("time", "", hm(b.at))) : null);
  if (b.title) content.append(subAsk(b, `${who}${to ? ` → ${to}` : ""}`)); // #482: the Korean task name, the whole (often English) prompt under 지시문 보기
  else {
    const body = b.body || "(내용 없음)", node = md(body);
    node.classList.add("subbub");
    content.append(foldable(node, body, () => openReader({ label: `${who}${to ? ` → ${to}` : ""}`, at: b.at, title: "", body })));
  }
  const chips = agentChips(b.rx, worker);
  if (chips) content.append(chips);
  return h("div", `msg sub${head ? "" : " cont"}`, head ? av : h("span", "gut"), content);
}
function subAsk(b, label) {
  const box = h("div", "subbub subask", h("div", "", b.title));
  if (!b.body) return box;
  const btn = h("button", "subtoggle", "지시문 보기");
  let shown = null;
  btn.onclick = () => {
    if (shown) { shown.remove(); shown = null; btn.textContent = "지시문 보기"; return; }
    shown = foldable(md(b.body), b.body, () => openReader({ label, at: b.at, title: b.title, body: b.body }));
    shown.classList.add("subprompt");
    box.append(shown);
    btn.textContent = "지시문 접기";
  };
  box.append(btn);
  return box;
}
// Run folds (the desk's #171): 2+ older notices of a leader in a row become one "▸ 작업 N개 · 중간 메시지 M개" line; a tap opens them in place.
const FOLDS = new Set();
function foldItems(items) {
  const list = [...items].sort((a, b) => a.at - b.at);
  const ents = list.map((it, i) => it.fe ? { ...it.fe, i } : { key: `x${i}`, who: it.by ?? "sys", ms: it.at, i });
  const out = [];
  for (const e of foldRuns(ents, (k) => FOLDS.has(k))) {
    if (e.who !== "fold") { out.push(list[e.i]); continue; }
    out.push({ at: e.ms, node: () => { const b = h("button", "foldrow", `${e.open ? "▾" : "▸"} ${foldLabel(e.n, e.m)}`);
      b.title = e.open ? "눌러서 접기" : "눌러서 이전 알림 펼치기";
      b.onclick = () => { if (FOLDS.has(e.key)) FOLDS.delete(e.key); else FOLDS.add(e.key); render(); }; return b; } });
  }
  return out;
}

// ---- install (Add to Home Screen) -------------------------------------------------------------------------------------------
let installEvt = null;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; render(); });
addEventListener("appinstalled", () => { installEvt = null; save(K.hide, true); render(); });
const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const UA = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
function shareIcon() {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("class", "ico");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", "M12 15V3M8 7l4-4 4 4M7 10H5v11h14V10h-2");
  s.append(p); return s;
}
function installSteps() {
  if (isIOS) return [
    h("span", "", "아래 ", h("b", "", "‘연결 링크 복사’"), "를 누릅니다 (홈 화면 앱은 Safari와 저장소가 따로라 한 번 붙여넣어야 합니다)"),
    h("span", "", "Safari의 ", h("b", "", "공유 버튼 ", shareIcon()), " → 목록을 내려 ", h("b", "", "‘홈 화면에 추가’")),
    h("span", "", "홈 화면의 Herdr를 열고 ", h("b", "", "‘클립보드에서 붙여넣기’")),
  ];
  if (/SamsungBrowser/.test(UA)) return [h("span", "", "아래쪽 ", h("b", "", "≡ 메뉴"), " → ", h("b", "", "‘현재 페이지 추가’"), " → ", h("b", "", "‘홈 화면’"))];
  return [h("span", "", "오른쪽 위 ", h("b", "", "⋮ 메뉴"), " → ", h("b", "", "‘홈 화면에 추가’"), " 또는 ", h("b", "", "‘앱 설치’"))];
}
function installCard(full) {
  const logo = h("img", "logo"); logo.src = "icon-192.png"; logo.alt = "";
  const top = h("div", "itop", logo, h("div", "col", h("b", "", "홈 화면에 추가하기"), h("span", "", "앱처럼 바로 열리고 화면을 꽉 채워 씁니다")));
  if (!full) { const x = h("button", "x", "✕"); x.setAttribute("aria-label", "닫기"); x.onclick = () => { save(K.hide, true); toast("오른쪽 위 ⋯ 메뉴에서 다시 볼 수 있습니다"); render(); }; top.append(x); }
  const card = h("div", "install", top);
  if (installEvt) {
    const b = h("button", "primary", "지금 설치");
    b.onclick = async () => { installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; render(); };
    card.append(b);
  } else {
    card.append(h("ol", "steps", ...installSteps().map((t, i) => h("li", "", h("span", "n", String(i + 1)), t))));
    if (isIOS) { const b = h("button", "primary", "연결 링크 복사"); b.onclick = () => copyLink(b); card.append(b); }
  }
  return card;
}
const installBanner = () => (standalone() || load(K.hide, false) ? null : installCard(false));
// The link of the desktop on screen.
async function copyLink(btn) {
  const p = A?.p; if (!p) return;
  const link = `${location.origin}${location.pathname}#r=${p.r}&k=${p.k}`;
  try { await navigator.clipboard.writeText(link); btn.textContent = "복사됨 ✓"; toast("복사했습니다. 다른 사람에게 보내지 마세요"); }
  catch { prompt("이 링크를 복사하세요 (다른 사람에게 보내지 마세요)", link); }
}

// ---- 에이전트 CLI (#441): the settings window's agent CLI section and the Codex / Antigravity accounts, through the bridge ({t:"agents"}) ----------------
// Which CLI, model, effort and permission the coordinator and the workers start with (agent-cli.json), the accounts and their login. The phone logs in with
// the code (device) login only; a coordinator already running keeps its CLI until it is started again. 적용 범위 picks the defaults or one channel's own choice
// (agent-cli.json channels.<id>: a role there replaces the default for that channel; 기본값 따름 removes it).
async function agentAsk(m, ms_ = 45000) {
  const id = randomId(6);
  try { return await request(A, { t: "agents", id, ...m }, "agents", id, ms_); } catch (e) { return { ok: false, msg: e.message }; }
}
function agentSheet() {
  const { sh } = sheet(), box = h("div", "agsheet");
  sh.append(h("div", "shead", h("b", "", "에이전트 CLI·계정")), box);
  let data = null, note = null, poll = null, scope = ""; // scope: "" = the defaults, else a channel id
  const bg = sh.parentElement, alive = () => bg.isConnected;
  const say = (text, bad = false) => { note = text ? { text, bad } : null; draw(); };
  const opt = (v, label, cur) => { const o = h("option", "", label); o.value = v; o.selected = v === cur; return o; };
  const sel = (label, cur, opts, onPick) => {
    const x = h("select", "fin"); x.append(...opts.map(([v, l]) => opt(v, l, cur)));
    x.onchange = () => onPick(x.value);
    return [h("label", "flab", label), x];
  };
  const save = async (role, patch) => {
    say("저장하는 중…");
    const r = await agentAsk({ op: "set", patch: { ...(scope ? { channel: scope } : {}), [role]: patch } });
    if (r.ok) { data.store = r.store; data.effective = r.effective; data.chans = r.chans ?? {}; say(`${ROLE_LABEL[role]} 설정을 저장했습니다. ${role === "reviewer" ? "코디네이터가 다음에 맡기는 리뷰부터" : `다음에 띄우는 ${role === "coordinator" ? "코디네이터" : "워커"}부터`} 씁니다.`); }
    else say(r.msg || "저장하지 못했습니다", true);
  };
  const chans = () => (A.meta.channels ?? []).filter((c) => c && typeof c.id === "string" && !c.deleted);
  const ownOf = (id) => data.store?.channels?.[id] ?? null;
  const scopeBox = () => {
    const opts = [["", "기본값 (모든 채널)"], ...chans().map((c) => [c.id, `# ${c.name ?? c.id}${ownOf(c.id) ? " · 따로 정함" : ""}`])];
    if (scope && !opts.some(([v]) => v === scope)) scope = "";
    return sel("적용 범위", scope, opts, (v) => { scope = v; note = null; draw(); });
  };
  const roleBox = (role) => {
    const own = scope ? ownOf(scope)?.[role] ?? null : null, def = data.effective?.[role] ?? {};
    const st = scope ? own ?? {} : data.store?.[role] ?? {}, eff = scope ? data.chans?.[scope]?.[role] ?? def : def;
    const rev = role === "reviewer";
    const kind = rev && !st.program ? null : data.kinds.find((k) => k.id === (st.program || "claude")) ?? data.kinds[0];
    const out = [h("div", "agrole", h("b", "", ROLE_LABEL[role]), h("span", "umut", rev && !eff.program ? `기본 (${REVIEWER_AUTO})` : roleSummary(eff)))];
    const defName = rev && !def.program ? REVIEWER_AUTO : KIND_FULL[def.program] ?? def.program ?? "Claude";
    if (scope) out.push(...sel("프로그램", own ? own.program : "~", [["~", `기본값 따름 (${defName})`], ...data.kinds.map((k) => [k.id, k.label])], (v) => save(role, v === "~" ? null : { program: v })));
    else out.push(...sel("프로그램", st.program || "", [["", rev ? `기본 (${REVIEWER_AUTO})` : "기본 (Claude)"], ...data.kinds.map((k) => [k.id, k.label])], (v) => save(role, { program: v })));
    if (kind && (!scope || own)) {
      const models = [...new Set([...(kind.models ?? []), ...(st.model ? [st.model] : [])])];
      const dflt = role === "coordinator" ? (eff.program === "claude" && !st.model ? eff.model : kind.defaultModel) : "";
      out.push(...sel("모델", st.model || "", [["", `기본${dflt ? ` (${dflt})` : ""}`], ...models.map((m) => [m, kind.modelNames?.[m] ? `${kind.modelNames[m]} (${m})` : m])], (v) => save(role, { model: v })));
      if (kind.efforts?.length) out.push(...sel("노력", st.effort || "", [["", `기본${role === "coordinator" && eff.effort && !st.effort ? ` (${eff.effort})` : ""}`], ...kind.efforts.map((e) => [e, e])], (v) => save(role, { effort: v })));
      if (kind.permModes?.length) out.push(...sel("권한", st.perm || "", [["", PERM_LABEL[""]], ...kind.permModes.map((p) => [p, PERM_LABEL[p] ?? p])], (v) => save(role, { perm: v })));
    }
    return out;
  };
  const acctAct = async (kind, m, busyText) => {
    say(busyText);
    const r = await agentAsk({ op: "acct", kind, ...m }, m.cmd === "check" ? 120000 : 45000);
    if (r.accts) data.accts[kind] = r.accts;
    if (r.login) data.login[kind] = r.login;
    say(r.msg || (r.ok ? "" : "처리하지 못했습니다"), !r.ok);
    watch();
  };
  const loginBox = (kind) => {
    const l = data.login?.[kind] ?? {};
    if (!LOGIN_RUNNING.has(l.state)) return l.state === "failed" || l.state === "cancelled" ? [h("p", "fnote bad", l.message || "로그인이 끝나지 않았습니다")] : [];
    const out = [h("p", "fnote", `${l.label || KIND_FULL[kind]} 로그인 진행 중${l.state === "starting" ? " (주소를 기다리는 중)" : ""}`)];
    if (l.url) { const a = h("a", "linkish", "로그인 주소 열기"); a.href = l.url; a.target = "_blank"; a.rel = "noopener"; out.push(h("div", "agline", a, h("button", "linkish", "주소 복사"))); out.at(-1).lastChild.onclick = () => copyText(l.url); }
    if (l.screen) out.push(h("pre", "agscreen", l.screen));
    out.push(h("p", "fnote", kind === "antigravity" ? "주소에서 Google 계정으로 로그인한 뒤 브라우저가 보여 주는 코드를 아래에 넣으세요." : "주소를 열고 위 화면의 코드를 넣어 승인하면 저절로 끝납니다."));
    if (kind === "antigravity") {
      const code = h("input", "fin"); code.placeholder = "브라우저가 보여 준 코드"; code.autocomplete = "off";
      const go = h("button", "item prim", "코드 넣기");
      go.onclick = () => { if (code.value.trim()) acctAct(kind, { cmd: "code", code: code.value.trim() }, "코드를 넣는 중…"); };
      out.push(code, go);
    }
    const stop = h("button", "linkish bad", "로그인 그만두기"); stop.onclick = () => acctAct(kind, { cmd: "cancel" }, "그만두는 중…");
    out.push(h("div", "agline", stop));
    return out;
  };
  const acctBox = (kind) => {
    const a = data.accts?.[kind], out = [h("div", "agrole", h("b", "", `${KIND_FULL[kind]} 계정`))];
    if (!a?.ok) { out.push(h("p", "fnote bad", a?.msg || "계정을 읽지 못했습니다")); return out; }
    const running = LOGIN_RUNNING.has(data.login?.[kind]?.state);
    for (const x of a.accounts) {
      const row = h("div", "agacct", h("span", "nm", x.label), h("span", "umut", acctState(x.status)), x.selected && a.multi ? h("span", "usel", "새 세션에 사용") : null);
      const acts = h("span", "agacts");
      if (a.multi && !x.selected) { const b = h("button", "linkish", "사용"); b.onclick = () => acctAct(kind, { cmd: "select", id: x.id }, "바꾸는 중…"); acts.append(b); }
      if (!running && x.status?.loggedIn !== true) { const b = h("button", "linkish", "로그인"); b.onclick = () => acctAct(kind, { cmd: "login", id: x.id }, "로그인 터미널을 여는 중…"); acts.append(b); }
      row.append(acts);
      out.push(row);
    }
    out.push(...loginBox(kind));
    const line = h("div", "agline");
    if (a.multi) { const b = h("button", "linkish", "+ 계정 추가"); b.onclick = () => { const l = prompt("새 Codex 계정 이름 (예: 회사)"); if (l?.trim()) acctAct(kind, { cmd: "add", label: l.trim() }, "계정을 만드는 중…"); }; line.append(b); }
    if (!a.multi && !running && a.accounts[0]?.status?.loggedIn === true) { const b = h("button", "linkish", "다른 계정으로 로그인"); b.onclick = () => alert("Antigravity는 컴퓨터마다 로그인이 하나입니다. 데스크톱 설정 창의 에이전트 CLI 칸에서 로그아웃한 뒤 여기서 다시 로그인하세요."); line.append(b); }
    const chk = h("button", "linkish", "로그인 상태 다시 확인"); chk.onclick = () => acctAct(kind, { cmd: "check" }, "확인하는 중…"); line.append(chk);
    out.push(line);
    return out;
  };
  function draw() {
    if (!alive()) return;
    if (!data) { box.replaceChildren(h("p", "fnote", note?.text ?? "읽는 중…")); return; }
    box.replaceChildren(
      ...(data.ok ? [...scopeBox(), ...roleBox("coordinator"), ...roleBox("worker"), ...roleBox("reviewer")] : [h("p", "fnote bad", data.msg || "설정을 읽지 못했습니다")]),
      h("p", "fnote", "지금 도는 코디네이터·워커는 그대로이고, 새로 띄울 때부터 바뀐 CLI를 씁니다. 리뷰어는 코디네이터가 다음에 맡기는 리뷰부터 씁니다. 원격 연결(Remote Control)은 Claude만 됩니다."),
      ...acctBox("codex"), ...acctBox("antigravity"),
      ...(note ? [h("p", `fnote${note.bad ? " bad" : ""}`, note.text)] : []));
  }
  function watch() { // a login in progress: its address and code come in through the status, every 3 s while this sheet is open
    clearTimeout(poll);
    const k = ["codex", "antigravity"].find((x) => LOGIN_RUNNING.has(data?.login?.[x]?.state));
    if (!k || !alive()) return;
    poll = setTimeout(async () => {
      if (!alive()) return;
      const r = await agentAsk({ op: "acct", kind: k, cmd: "status" });
      if (r.login) data.login[k] = r.login;
      if (r.accts) data.accts[k] = r.accts;
      if (r.login?.state === "done") note = { text: `${KIND_FULL[k]} 로그인이 끝났습니다.`, bad: false };
      draw(); watch();
    }, 3000);
  }
  draw();
  agentAsk({ op: "get" }).then((r) => { data = { ...r, kinds: r.kinds ?? [], accts: r.accts ?? {}, login: r.login ?? {} }; draw(); watch(); });
}

// ---- menu sheet -------------------------------------------------------------------------------------------------------------
function sheet() {
  const sh = h("div", "sheet", h("div", "grab")), bg = h("div", "sheet-bg", sh);
  bg.onclick = (e) => { if (e.target === bg) bg.remove(); };
  const item = (label, fn, cls = "") => { const b = h("button", "item " + cls, label); b.onclick = () => { bg.remove(); fn(); }; return b; };
  document.body.append(bg);
  return { sh, item };
}
const pushable = () => "serviceWorker" in navigator && "PushManager" in window;
$("menu").onclick = () => {
  const { sh, item } = sheet();
  if (!standalone()) sh.append(installCard(true));
  const multi = S.desks.length > 1;
  if (multi) sh.append(h("div", "shead", "지금 보는 데스크톱: ", h("b", "", label(A))));
  // DOM append turns null into the text "null": the items that do not apply are dropped first
  sh.append(...[
    A.desk ? item("➕ 채널 추가", chanAdd) : null,
    A.desk ? item("🗂 스페이스 추가", spaceAdd) : null,
    A.desk ? item("📁 스페이스 폴더 바꾸기", spaceFolderForm) : null,
    item("⏰ 예약", () => sched.open()),
    A.desk ? item("🤖 에이전트 CLI·계정", agentSheet) : null,
    item("🔄 대화 다시 받기", () => { A.recs = []; A.keys.clear(); save(dk(A, "recs"), []); requestSync(A, 0); render(); }),
    pushable() || (isIOS && !standalone()) ? (S.pushOn ? item("🔕 알림 끄기", pushOff) : blocked() ? item("🚫 알림 차단됨 — 푸는 법 보기", () => alert(SAMSUNG ? SAMSUNG_HELP : BLOCKED_HELP)) : item("🔔 알림 켜기", pushOn)) : null,
    item(multi ? "🔗 이 데스크톱 연결 링크 복사" : "🔗 연결 링크 복사 (다른 기기·홈 화면 앱용)", () => copyLink(h("button"))),
    multi ? item("✏️ 데스크톱 이름 바꾸기", renameDesk) : null,
    item("➕ 다른 데스크톱(맥) 추가", addSheet),
    multi ? item("🗑 이 데스크톱 연결 지우기", () => { if (confirm(`‘${label(A)}’ 연결과 이 폰에 저장된 대화를 지웁니다. 다른 데스크톱은 그대로입니다`)) removeDesk(A); }, "bad") : null,
    item(multi ? "🧹 이 기기에서 모든 연결 지우기" : "🧹 이 기기에서 연결 지우기", () => {
      if (!confirm(multi ? "이 폰에 저장된 모든 데스크톱의 연결 정보와 대화를 지웁니다" : "이 폰에 저장된 연결 정보와 대화를 지웁니다")) return;
      for (const d of S.desks) d.stop?.();
      for (const k of Object.keys(localStorage)) if (k === OLD_PAIR || k.startsWith(OLD_PAIR + "-")) localStorage.removeItem(k);
      location.replace(location.pathname);
    }, "bad"),
  ].filter(Boolean));
};
function renameDesk() {
  const d = A, v = prompt("데스크톱 이름 (비우면 기본 이름으로 돌아갑니다)", label(d));
  if (v === null) return;
  d.p.name = v.replace(/\s+/g, " ").trim().slice(0, 30);
  savePairs(); render();
}
// Another Mac: its own pairing link (its bridge's `pair`). Opening it here adds it; the home-screen app needs it pasted.
function addSheet() {
  const { sh } = sheet();
  sh.append(h("div", "cinfo", h("b", "", "다른 데스크톱(맥) 추가"),
    h("p", "", "그 맥에서 ", h("code", "", PAIR_CMD), "로 만든 연결 링크를 이 폰에서 열면 추가됩니다. 맥마다 링크가 따로 있습니다."),
    h("p", "mut", "홈 화면 앱에서는 링크를 복사한 뒤 아래에 붙여넣으세요. 기존 데스크톱은 그대로 남고, 위쪽 이름(▾)을 눌러 바꿔 볼 수 있습니다."),
    h("div", "addp", ...pasteBox())));
}
// Removes one desktop: its connection, its pairing and its data on this phone. The relay stops pushing for it.
function removeDesk(d) {
  d.closed = true; clearTimeout(d.persistT); setTimeout(swKeys, 0);
  pushSub().then((sub) => { if (sub) plain(d, { type: "push-unsub", endpoint: sub.endpoint }); }).catch(() => {}).finally(() => d.stop?.());
  for (const n of PER) localStorage.removeItem(dk(d, n));
  S.desks = S.desks.filter((x) => x !== d); savePairs();
  if (location.hash && parsePair(location.hash)?.r === d.r) history.replaceState(null, "", location.pathname + location.search);
  toast(`‘${label(d)}’ 연결을 지웠습니다`);
  if (S.desks.length) { if (d === A) switchTo(S.desks[0]); else render(); return; }
  localStorage.removeItem(K.active); A = null; S.view = { type: "home" };
  badgeN = -1; appBadge();
  unpaired();
}

// ---- connection status sheet ------------------------------------------------------------------------------------------------
const RUN_CMD = "node remote/bridge/bridge.cjs run", PAIR_CMD = "node remote/bridge/bridge.cjs pair";
$("conn").onclick = () => {
  const { sh, item } = sheet();
  const cmd = () => h("code", "", RUN_CMD);
  let head, lines;
  if (!A.linked) { head = "연결 중"; lines = [h("p", "", "중계 서버에 연결하고 있습니다. 오래 걸리면 휴대폰의 인터넷 연결을 확인해 주세요.")]; }
  else if (A.desk) { head = "연결됨"; lines = [h("p", "", "데스크톱과 연결돼 있습니다. 보고가 오면 바로 보입니다.")]; }
  else {
    head = A.why === "moved" ? "새 링크로 옮겨짐" : "데스크톱 꺼짐";
    if (A.why === "moved") lines = [h("p", "", "이 맥은 새 링크로 다시 연결되었습니다. 이 연결로는 더 이상 보고가 오지 않습니다."),
      h("p", "", "맥에서 받은 새 링크를 휴대폰에서 열고, 메뉴에서 이 데스크톱 연결을 지워 주세요.")];
    else if (A.why === "stop") lines = [h("p", "", "맥의 연결 프로그램이 꺼졌습니다."), h("p", "", "설치했다면 맥에 로그인하면 다시 켜집니다. 아니면 맥에서 ", cmd(), "를 실행해 주세요.")];
    else if (A.why === "lost") lines = [h("p", "", "맥이 잠자기 중이거나 인터넷이 끊겼습니다."), h("p", "", "맥을 깨우거나 맥의 인터넷을 확인해 주세요. 다시 연결되면 저절로 이어집니다.")];
    else if (A.seenDesk === null) lines = [h("p", "", "연결 프로그램이 아직 실행된 적이 없습니다."), h("p", "", "맥에서 ", cmd(), "를 실행해 주세요.")];
    else lines = [h("p", "", "데스크톱이 연결돼 있지 않습니다."), h("p", "", "맥이 켜져 있는지, 연결 프로그램이 실행 중인지 확인해 주세요.")];
    if (typeof A.seenDesk === "number" && A.why !== "moved") lines.push(h("p", "mut", `마지막 연결: ${since(A.seenDesk)} (${dayLabel(A.seenDesk)} ${hm(A.seenDesk)})`));
  }
  if (S.desks.length > 1) head = `${label(A)} · ${head}`;
  sh.append(h("div", "cinfo", h("div", `conn ${connCls(A)}`, h("i"), h("span", "", head)), ...lines));
  if (!A.linked) { const d = A; sh.append(item("🔄 지금 다시 연결", () => d.reconnect?.())); }
};

// ---- navigation -------------------------------------------------------------------------------------------------------------
const viewKey = (v) => (v.type === "chan" ? `ch:${v.id}` : v.type === "lead" ? `ag:${v.name}` : "");
function go(v, push = true) {
  const k = viewKey(S.view), nk = viewKey(v);
  if (k) { setDraft(A, k, text.value); markSeen(k); }
  if (nk !== k) S.since = nk ? { k: nk, at: seenAt(nk) } : null; // taken before this visit marks it read
  S.view = v;
  if (push) history.pushState({ ...v, room: A.r }, "");
  S.files = [];
  text.value = A.draft[nk] ?? ""; grow();
  render(true);
  if (nk) markSeen(nk);
}
// #289 the bottom tabs: a tab replaces the history entry it stands on, so 뒤로 from a conversation comes back to that tab.
function tab(t, act) {
  if (act) S.act = act;
  if (S.view.type === t) { $("main").scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); render(); return; }
  go({ type: t }, false);
  history.replaceState({ type: t, room: A.r }, "");
}
for (const b of $("tabs").querySelectorAll("button[data-tab]")) b.onclick = () => tab(b.dataset.tab);
const titleTap = () => { if (!A || S.view.type === "sched" || (S.view.type === "lead" && isSubThread(S.view.name))) return; if (isTab(S.view.type)) deskSheet(); else detailSheet(derive()); };
$("title").onclick = titleTap;
$("sub").onclick = titleTap;
for (const id of ["title", "sub"]) $(id).onkeydown = (e) => { if ((e.key === "Enter" || e.key === " ") && A) { e.preventDefault(); titleTap(); } };
$("fab").onclick = () => composeSheet();
// A history entry of another desktop (left from before a switch) leads to home.
addEventListener("popstate", (e) => {
  if (readerEl) { closeReader(); return; }
  if (!A) return;
  const st = e.state;
  go(st?.type && (!st.room || st.room === A.r) ? st : { type: "home" }, false);
});
$("back").onclick = () => (history.state?.type && !isTab(history.state.type) ? history.back() : go({ type: "home" }, false));

// "새 메시지 ↓": new timeline rows arrived while the person was reading further up.
const pillEl = $("newpill"), nearBottom = (el, px = 120) => el.scrollHeight - el.scrollTop - el.clientHeight < px;
let tlCount = 0, tlView = "";
// #324: a plain round "↓" when the person has read more than a screen up (Slack's jump to the end), the same as the desk thread
const ARROW_DOWN = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>'; // an icon, not the "↓" glyph (its font metrics sat it off centre)
const pillSet = (t) => { if (t === "↓") pillEl.innerHTML = ARROW_DOWN; else pillEl.textContent = t; pillEl.classList.toggle("round", t === "↓"); pillEl.setAttribute("aria-label", t === "↓" ? "맨 아래로" : t); pillEl.hidden = false; };
pillEl.onclick = () => { pillEl.hidden = true; const mn = $("main"); mn.scrollTo({ top: mn.scrollHeight, behavior: "smooth" }); };
$("main").addEventListener("scroll", () => {
  const mn = $("main");
  if (nearBottom(mn, 40)) { pillEl.hidden = true; return; }
  if (pillEl.hidden && A && !isTab(S.view.type) && S.view.type !== "sched" && mn.scrollHeight - mn.scrollTop - mn.clientHeight > mn.clientHeight) pillSet("↓");
}, { passive: true });

let raf = 0, jumpNext = false;
let sentNext = false; // #331 a send scrolls to its own message at the end, never back up to the 새 메시지 line
function render(jump = false, sent = false) {
  if (!A) return; // not paired: the pairing screen stays
  jumpNext ||= jump; sentNext ||= sent;
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const j = jumpNext, sj = sentNext; jumpNext = sentNext = false;
    if (!A || nudgeCheck()) return; // a switch renders again
    const D = derive(), v = S.view, main = $("main");
    pillCtx(D); header(D); appBadge();
    const stick = j || nearBottom(main), prevTop = main.scrollTop, tabV = isTab(v.type);
    $("composer").hidden = tabV || v.type === "sched" || v.type === "threads" || (v.type === "lead" && isSubThread(v.name)); // #492 a subagent thread takes no reply
    if (v.type === "sched") { pillEl.hidden = true; hideMention(); main.replaceChildren(sched.view(v)); main.scrollTop = j ? 0 : prevTop; return; } // #324
    // the search tab keeps its box (and the keyboard) while records arrive: only its results are drawn again
    if (v.type === "search" && !j && main.firstElementChild?.dataset.view === "search") { fillSearch(main.querySelector(".results"), D); return; }
    if (v.type === "threads" && !j && main.firstElementChild?.dataset.view === "threads") { fillThreads(main.querySelector(".results"), D, v.id); return; } // #400 keeps the search box (and the keyboard)
    main.replaceChildren(v.type === "home" ? homeView(D) : v.type === "leaders" ? leadersView(D) : v.type === "activity" ? activityView(D)
      : v.type === "search" ? searchView(D) : v.type === "chan" ? chanView(D, v.id) : v.type === "pthread" ? pthreadView(D, v) : v.type === "threads" ? threadsView(D, v.id) : leadView(D, v.name));
    if (tabV) { if (j) main.scrollTop = 0; else main.scrollTop = prevTop; return; }
    text.placeholder = v.type === "chan" ? `#${D.channels.get(v.id)?.name ?? v.id}에 메시지 · @로 워커에게` : v.type === "pthread" ? "스레드에 답하기" : "답장 보내기";
    if (v.type !== "chan") hideMention();
    grow(); renderTray(); updateSend();
    if (anchorNext !== null) { main.scrollTop = main.scrollHeight - anchorNext; anchorNext = null; } // 이전 기록 더 보기 (#289)
    else main.scrollTop = stick ? main.scrollHeight : prevTop;
    // #289: on opening, the 새 메시지 line is brought into sight when it is above the screen
    const ft = focusAt !== null && v.type === "lead" ? [...main.querySelectorAll(".tl > [data-at]")].find((e) => Number(e.dataset.at) >= focusAt) : null;
    focusAt = null;
    if (ft) { ft.scrollIntoView({ block: "center" }); ft.classList.add("flash"); }
    const nl = j && !sj && !ft ? main.querySelector(".newline") : null;
    if (nl) { const off = nl.getBoundingClientRect().top - main.getBoundingClientRect().top - 56; if (off < 0) main.scrollTop += off; }
    const pl = main.querySelector(".pp-l"); if (pl) pl.scrollTop = pl.scrollHeight; // the question panel shows the screen's end
    const n = main.querySelector(".tl")?.childElementCount ?? 0, vk = viewKey(v);
    if (nl && !nearBottom(main, 40)) pillSet(`↓ 새 메시지 ${divN}`);
    else if (stick || vk !== tlView) pillEl.hidden = true;
    else if (n > tlCount) pillSet("새 메시지 ↓");
    tlCount = n; tlView = vk;
    markSeenSoon();
  });
}
let seenT = null;
function markSeenSoon() { clearTimeout(seenT); seenT = setTimeout(() => { const k = viewKey(S.view); if (k && !isTab(S.view.type) && document.visibilityState === "visible") markSeen(k); }, 800); } // #324 a thread view has no key

// ---- composer and attachments -----------------------------------------------------------------------------------------------
const text = $("text");
function grow() { if ($("composer").hidden) return; text.style.height = "auto"; text.style.height = Math.min(text.scrollHeight + 2, 140) + "px"; }
text.addEventListener("input", () => { grow(); updateSend(); mentionMenu(); const k = A ? viewKey(S.view) : ""; if (k) setDraft(A, k, text.value); });
// #289: in a channel, "@" opens a row of leaders above the composer; a tap puts "@<hc name> " in the text (the desk's @ menu).
// #324 a box that starts "@<template>" (a template no leader of this channel is called): {name, task}, else null. The desk's tplMention.
function tplLine(raw, leaders) {
  const m = /^@(\S+)(?:\s|$)/.exec(String(raw ?? "").trimStart());
  if (!m) return null;
  const k = m[1].toLowerCase();
  if (k === "here" || leaders.some((n) => n.toLowerCase() === k)) return null;
  const x = (A.meta.templates ?? []).find((t) => t.name.toLowerCase() === k);
  return x ? { name: x.name, task: String(raw).trimStart().slice(m[0].length).trim() } : null;
}
function knownLeaders(D = derive()) {
  const c = S.view.type === "chan" ? D.channels.get(S.view.id) : null;
  return [...new Set([...(c?.leaders ?? []), ...Object.keys(A.meta.roster ?? {})])];
}
function hideMention() { const el = $("mention"); el.hidden = true; el.replaceChildren(); }
// #324 the desk's "/" menu (#212): "/<query>" typed at the start of the box of a channel, a 코디네이터 thread or a leader's thread (the bridge sends a
// "/command" line to that terminal as typed, so it runs there) -> its commands, names that start
// with the query first, then those that contain it. null when the box does not start with one.
function slashAt(raw, cur) {
  const m = /^(\s*)\/(\S*)$/.exec(String(raw ?? "").slice(0, cur));
  return m ? { at: m[1].length, q: m[2].toLowerCase() } : null;
}
function slashRows(list, q, max = 8) {
  const rows = (list ?? []).map((c) => ({ ...c, i: c.name.toLowerCase().indexOf(q) })).filter((r) => r.i >= 0);
  return [...rows.filter((r) => r.i === 0), ...rows.filter((r) => r.i > 0)].slice(0, max);
}
function slashMenu() {
  const sl = ["chan", "pthread", "lead"].includes(S.view.type) ? slashAt(text.value, text.selectionStart ?? text.value.length) : null;
  const rows = sl ? slashRows(A.meta.slash, sl.q) : [];
  if (!rows.length) return false;
  $("mention").replaceChildren(...rows.map((c) => {
    const b = h("button", "mchip slash", h("span", "avw", h("span", "tplic", "/")), h("span", "nm", c.name), h("small", "", c.desc || "명령"));
    b.type = "button"; b.onpointerdown = (e) => e.preventDefault();
    b.onclick = () => {
      const end = text.selectionStart ?? text.value.length, ins = `/${c.name} `;
      text.value = text.value.slice(0, sl.at) + ins + text.value.slice(end);
      const pos = sl.at + ins.length; text.setSelectionRange(pos, pos); text.focus();
      hideMention(); grow(); updateSend(); const k = viewKey(S.view); if (k) setDraft(A, k, text.value);
    };
    return b;
  }));
  $("mention").hidden = false;
  return true;
}
function mentionMenu() {
  if (slashMenu()) return;
  // #324 like the desk's box: the leader list in a channel and in both thread views; the templates only in a channel (a thread never launches one)
  const at = ["chan", "pthread", "lead"].includes(S.view.type) ? mentionAt(text.value, text.selectionStart ?? text.value.length) : null;
  if (!at) { hideMention(); return; }
  const q = at.q.toLowerCase(), leaders = knownLeaders(), list = leaders.filter((n) => !q || n.toLowerCase().includes(q) || short(n).toLowerCase().includes(q)).slice(0, 8);
  // #324 the desk's templates, like its "@" menu: only at the start of the box (a line "@<template> <task>" starts a leader of it), a name no leader has
  const have = new Set(leaders.map((n) => n.toLowerCase()));
  const tpls = S.view.type !== "chan" || text.value.slice(0, at.at).trim() ? [] : (A.meta.templates ?? []).filter((x) => !have.has(x.name.toLowerCase()) && x.name.toLowerCase().startsWith(q.replace(/^@/, ""))).slice(0, 6);
  if (!list.length && !tpls.length) { hideMention(); return; }
  const el = $("mention");
  const put = (n) => {
    const end = text.selectionStart ?? text.value.length, ins = `@${n} `;
    text.value = text.value.slice(0, at.at) + ins + text.value.slice(end);
    const pos = at.at + ins.length; text.setSelectionRange(pos, pos); text.focus();
    hideMention(); grow(); updateSend();
  };
  el.replaceChildren(...tpls.map((x) => {
    const b = h("button", "mchip tpl", h("span", "avw", h("span", "tplic", "＋")), h("span", "nm", x.name), h("small", "", ["템플릿", x.sub].filter(Boolean).join(" · ")));
    b.type = "button"; b.onpointerdown = (e) => e.preventDefault(); b.onclick = () => put(x.name);
    return b;
  }), ...list.map((n) => {
    const b = h("button", "mchip", h("span", "avw", avatar(n, "sm"), ldot(n)), h("span", "nm", short(n)), h("small", "", n));
    b.type = "button";
    b.onpointerdown = (e) => e.preventDefault(); // keep the keyboard up
    b.onclick = () => {
      const end = text.selectionStart ?? text.value.length, ins = `@${n} `;
      text.value = text.value.slice(0, at.at) + ins + text.value.slice(end);
      const pos = at.at + ins.length; text.setSelectionRange(pos, pos); text.focus();
      hideMention(); grow(); updateSend();
    };
    return b;
  }));
  el.hidden = false;
}
function updateSend() { $("send").disabled = !(A.linked && A.desk) || (!text.value.trim() && !S.files.length); }
$("attach").onclick = () => $("file").click();
$("file").onchange = () => {
  for (const f of $("file").files) {
    if (S.files.length >= 4) { toast("첨부는 한 번에 4개까지입니다"); break; }
    if (f.size > 20 * 1024 * 1024 && !f.type.startsWith("image/")) { toast(`${f.name}: 20MB보다 큰 파일은 보낼 수 없습니다`); continue; }
    S.files.push({ f, url: f.type.startsWith("image/") ? URL.createObjectURL(f) : "" });
  }
  $("file").value = "";
  renderTray(); updateSend();
};
function renderTray() {
  const tray = $("tray");
  tray.hidden = !S.files.length;
  tray.replaceChildren(...S.files.map((x, i) => {
    const rm = h("button", "rm", "✕"); rm.setAttribute("aria-label", "빼기");
    rm.onclick = () => { if (x.url) URL.revokeObjectURL(x.url); S.files.splice(i, 1); renderTray(); updateSend(); };
    if (x.url) { const img = h("img"); img.src = x.url; return h("div", "thumb", img, rm); }
    return h("div", "thumb file", h("span", "", "📎"), h("small", "", x.f.name), rm);
  }));
}
$("form").onsubmit = (e) => {
  e.preventDefault();
  const v = S.view; if (isTab(v.type)) return;
  let target = { agent: v.name, key: `ag:${v.name}` };
  if (v.type === "chan") {
    const tp = tplLine(text.value, knownLeaders());
    if (tp) { // #324 "@<template> <task>": the desk starts a leader of that template in this channel
      if (S.files.length) { toast("템플릿으로 워커를 띄울 때는 첨부를 함께 보낼 수 없습니다"); return; }
      if (!tp.task) { toast("할 일을 함께 적어 주세요"); return; }
      if (!(A.linked && A.desk)) { toast("데스크톱이 연결돼 있지 않습니다"); return; }
      hideMention(); deskAct("tpl", { ch: v.id, tpl: tp.name, task: tp.task }, `@${tp.name} 워커 띄우기`);
      text.value = ""; grow(); updateSend(); setDraft(A, viewKey(v), "");
      return;
    }
    const hub = derive().channels.get(v.id)?.hub ?? v.id, at = mentionOf(text.value, knownLeaders());
    if (at?.many) { toast("한 번에 한 워커에게만 보낼 수 있습니다. 워커를 하나만 부르세요."); return; }
    target = at ? { agent: at.agent, chan: hub, direct: true, key: `ch:${v.id}` } : { hub, key: `ch:${v.id}` };
  } else if (v.type === "pthread") { // #324 a reply in a 코디네이터 bubble's thread: to the hub, with the bubble's text for the context line
    const D = derive(), root = poRootOf(D, v);
    if (!root) { toast("이 스레드의 원래 메시지를 찾지 못해 보낼 수 없습니다"); return; }
    target = { hub: D.channels.get(v.id)?.hub ?? v.id, key: `ch:${v.id}`, thread: v.root, quote: String(root.body ?? "").slice(0, QUOTE_MAX) };
  }
  hideMention();
  send(target, text.value, S.files.splice(0));
};
text.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("form").requestSubmit(); });
const sendText = (target, t) => send({ ...target, key: `ag:${target.agent}`, btn: true }, t, []);

async function send(target, raw, files) {
  const t = String(raw ?? "").trim();
  if (!t && !files.length) return;
  const d = A; // the message belongs to the desktop on screen now, even if the person switches while it uploads
  if (!(d.linked && d.desk)) { toast("데스크톱이 연결돼 있지 않습니다"); S.files = files; renderTray(); return; }
  const thumbs = await Promise.all(files.map((x) => (x.url ? thumbOf(x.url) : null)));
  const m = { id: randomId(6), key: target.key, ...(target.btn ? { btn: true } : {}), ...(target.thread ? { thread: target.thread } : {}), to: target.hub ? { hub: target.hub, ...(target.quote ? { quote: target.quote } : {}) } : { agent: target.agent, ...(target.direct ? { direct: true, chan: target.chan } : {}) }, text: t, at: Date.now(), status: files.length ? "올리는 중" : "보내는 중",
    files: files.map((x, i) => ({ name: x.f.name, image: Boolean(x.url), ...(thumbs[i] ? { thumb: thumbs[i] } : {}) })) };
  d.mine.push(m);
  const here = target.thread ? S.view.type === "pthread" && S.view.root === target.thread : target.key === viewKey(S.view);
  if (d === A && here) { text.value = ""; grow(); }
  if (!target.thread) setDraft(d, target.key, ""); // #324 a thread reply leaves the channel's draft alone
  render(true, true);
  try { await deliver(d, m, files.map((x) => x.f)); } finally { for (const x of files) if (x.url) URL.revokeObjectURL(x.url); }
}
// Uploads the files, then hands the text to the desk. Shared by send and resend; the files stay in memory until the desk takes the message.
async function deliver(d, m, raw) {
  FILES.set(m, raw);
  try {
    const fids = [];
    for (let i = 0; i < raw.length; i++) {
      fids.push(await upload(d, raw[i], (p) => { m.status = `올리는 중 ${raw.length > 1 ? `${i + 1}/${raw.length} ` : ""}${Math.round(p * 100)}%`; touch(d); }));
    }
    m.status = "보내는 중"; touch(d);
    const res = await request(d, { t: "reply", id: m.id, ...m.to, text: m.text, files: fids }, "ack", m.id, 300000); // the desk may try hc up to 3 times (90 s each)
    m.status = res.ok ? "전달됨" : `실패: ${res.msg}`; m.failed = !res.ok;
    m.noenter = res.ok === true && res.noenter === true; // pasted, no turn started: the bubble offers 'Enter 누르기' (#289)
    if (m.noenter) toast(typeof res.msg === "string" ? res.msg.slice(0, 200) : "붙여 넣었지만 Enter가 눌리지 않았습니다");
    if (res.ok && typeof res.sid === "string" && RX_K.test(`m:${res.sid}`)) m.sid = res.sid; // the desk's id for it: the key its emoji go under
  } catch (e) { m.status = `실패: ${e.message}`; m.failed = true; }
  if (!m.failed) FILES.delete(m);
  persistSoon(d); touch(d);
}
// #324 the bridge takes at most this much of the bubble's text (it needs only the first 160 characters)
const QUOTE_MAX = 2000;
const targetOf = (key, d) => (key.startsWith("ch:") ? { hub: derive(d).channels.get(key.slice(3))?.hub ?? key.slice(3) } : { agent: key.slice(3) });
// A failed message goes again to the same place as the newest message. After a reload its files are gone: then only the text goes.
function resend(m) {
  const d = A;
  if (!(d.linked && d.desk)) { toast("데스크톱이 연결돼 있지 않습니다"); return; }
  const raw = FILES.get(m) ?? [];
  if (m.files?.length && !raw.length) {
    if (!m.text) { toast("첨부 파일이 이 기기에 남아 있지 않습니다. 다시 첨부해 보내 주세요"); return; }
    m.files = []; toast("첨부 파일이 남아 있지 않아 글만 다시 보냅니다");
  }
  m.to ??= targetOf(m.key, d);
  Object.assign(m, { id: randomId(6), at: Date.now(), failed: false, status: raw.length ? "올리는 중" : "보내는 중" });
  d.mine = [...d.mine.filter((x) => x !== m), m];
  render(true, true);
  deliver(d, m, raw);
}

// A small JPEG kept with the sent message (stored locally) so the bubble can show the picture.
async function thumbOf(url) {
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 320 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.7);
  } catch { return null; }
}
// Pictures over 2048 px or 1.5 MB become smaller JPEGs; GIFs and small PNGs go as they are.
async function prepare(f) {
  const raw = async () => ({ name: f.name, mime: f.type, buf: new Uint8Array(await f.arrayBuffer()) });
  if (!f.type.startsWith("image/") || f.type === "image/gif" || (f.type === "image/png" && f.size < 1.5e6)) return raw();
  try {
    const bmp = await createImageBitmap(f);
    const scale = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
    if (scale === 1 && f.size < 1.5e6 && f.type === "image/jpeg") { bmp.close?.(); return raw(); }
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close?.();
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
    if (!blob) throw new Error("no blob");
    return { name: f.name.replace(/\.[^.]+$/, "") + ".jpg", mime: "image/jpeg", buf: new Uint8Array(await blob.arrayBuffer()) };
  } catch { return raw(); } // e.g. HEIC the browser cannot draw: sent as is
}
const CHUNK = 96 * 1024;
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
async function upload(d, f, progress) {
  const { name, mime, buf } = await prepare(f);
  if (buf.length > 20 * 1024 * 1024) throw new Error(`${name}: 20MB보다 큽니다`);
  const fid = randomId(9), n = Math.max(1, Math.ceil(buf.length / CHUNK));
  const done = waitFor(d, "fileack", fid, 120000);
  try {
    for (let i = 0; i < n; i++) {
      while (d.ws?.readyState === 1 && d.ws.bufferedAmount > 512 * 1024) await new Promise((r) => setTimeout(r, 60));
      await post(d, { t: "file", fid, name, mime, i, n, data: b64(buf.subarray(i * CHUNK, (i + 1) * CHUNK)) });
      progress((i + 1) / n);
    }
  } catch (e) { done.catch(() => {}); post(d, { t: "filedrop", fid }).catch(() => {}); throw e; }
  const res = await done.catch((e) => { post(d, { t: "filedrop", fid }).catch(() => {}); throw e; });
  if (!res.ok) throw new Error(`${name}: ${res.msg}`);
  return fid;
}

// ---- #324 PR review on the phone --------------------------------------------------------------------------------------------
// A leader card that names a PR gets a "PR 보기" chip; it opens the PR (state, branch, +/-, CI, mergeable, files with their diff) read by
// the bridge's gh in "pr" frames. A bare "PR #N" with no known repo goes as {agent} and the bridge asks that leader's checkout; a coordinator
// card has no agent, so it uses its room's repo (meta.repos) or shows no chip.
// Opened from an open verify card, the sheet ends with the same ✅ 확인 완료 as the card. Nothing is kept: a new open reads again.
const PR_WAIT_MS = 60000;
const prWaits = new Map(); // request id -> {d, acc, done}
function prChips(agent, text, repo, verify = false) {
  const refs = prChipRefs(text, repo, agent);
  if (!refs.length) return null;
  return h("div", "prchips", ...refs.map((ref) => { const b = h("button", "chip prchip", prChipLabel(refs, ref)); b.onclick = () => openPr(ref, { agent, verify }); return b; }));
}
function prDiff(f) {
  const rows = diffRows(f.patch);
  if (!rows.length) return h("div", "prdiff", h("div", "hint", f.cut ? "diff가 길어 여기서는 생략했습니다 · 데스크에서 전체 보기" : "글자 변경이 없습니다 (바이너리나 권한 변경)"));
  return h("div", "prdiff", h("div", "lines", ...rows.map((x) => h("div", x.cls, x.text || " "))), f.cut ? h("div", "hint prcut", "… 데스크에서 전체 보기") : null);
}
// #324 머지: confirm (CI failures and runs named), then {t:"prmerge"} with the head commit this sheet showed; the bridge reads the PR again.
async function mergePr(d, p, btn, reload) {
  if (!confirm(mergeAsk(p))) return;
  btn.disabled = true; btn.textContent = "머지하는 중…";
  const id = randomId(6);
  try {
    const r = await request(d, { t: "prmerge", id, n: p.number, repo: p.repo, sha: p.sha }, "prmergeack", id, PR_WAIT_MS);
    toast(typeof r.msg === "string" && r.msg ? r.msg.slice(0, 200) : r.ok ? "머지했습니다" : "머지하지 못했습니다");
    if (r.ok || r.merged || !btn.isConnected) { if (btn.isConnected) reload(); return; }
  } catch (e) { toast(`머지하지 못했습니다: ${e.message}`); }
  btn.disabled = false; btn.textContent = "⤵️ 머지";
}
function openPr(ref, { agent = "", verify = false } = {}) {
  const d = A;
  if (!(d.linked && d.desk)) { toast("데스크톱이 연결돼 있지 않습니다"); return; }
  const body = h("div", "rbody prview"), sub = h("span", "", `${ref.repo ? `${ref.repo} ` : ""}#${ref.n}`);
  let id = "", timer = null;
  const stop = () => { clearTimeout(timer); if (id) prWaits.delete(id); };
  const close = () => (history.state?.reader ? history.back() : closeReader());
  const show = (r) => {
    if (!r.ok) { body.replaceChildren(h("div", "empty", r.msg)); return; }
    const p = r.pr, st = prStateLabel(p), ci = prChecksText(p.checks), mg = mergeLabel(p);
    const ttl = readerEl?.querySelector(".ttl > b");
    if (ttl && p.title) ttl.textContent = p.title;
    sub.textContent = `${p.repo || ref.repo} #${p.number || ref.n}`;
    let gh = null;
    if (p.url) { gh = h("a", "linkish", "GitHub에서 열기 ↗"); gh.href = p.url; gh.target = "_blank"; gh.rel = "noopener noreferrer"; }
    const files = h("div", "prfiles");
    for (const f of r.files) {
      const row = h("button", "prfile", h("span", "path", f.path), h("span", "add", `+${f.add}`), h("span", "del", `−${f.del}`));
      let open = null;
      row.onclick = () => { if (open) { open.remove(); open = null; } else row.after((open = prDiff(f))); row.classList.toggle("open", Boolean(open)); };
      files.append(row);
    }
    let ok = null;
    if (verify && agent) { ok = h("button", "opt wide", "✅ 확인 완료"); ok.onclick = () => { sendText({ agent }, "확인 완료"); close(); }; }
    // 머지: the person's own merge, when no leader waits for its 확인 완료 (that leader merges after it). Asked first, with the CI state.
    else if (canMerge(p)) { ok = h("button", "opt wide", "⤵️ 머지"); ok.onclick = () => mergePr(d, p, ok, load); }
    body.replaceChildren(...[ // replaceChildren writes a null as the text "null": drop the parts that are not there
      h("div", "prhead",
        h("div", "prmeta", st.text ? h("span", `prstate ${st.cls}`, st.text) : null, p.head ? h("span", "prbr", `${p.head} → ${p.base}`) : null),
        h("div", "prmeta", h("span", "add", `+${p.add}`), h("span", "del", `−${p.del}`), h("span", "", `파일 ${p.changed}개`)),
        h("div", `prci ${ci.cls}`, ci.text, p.checks.failed.length ? h("div", "prfail", `실패: ${p.checks.failed.join(", ")}`) : null),
        mg ? h("div", `prmerge${p.mergeable === "CONFLICTING" ? " bad" : ""}`, mg) : null, gh),
      p.nodiff ? h("div", "hint", `diff를 받지 못했습니다: ${p.nodiff}`) : null,
      r.files.length < p.changed ? h("div", "hint", `파일 ${p.changed}개 중 ${r.files.length}개만 보입니다 · 데스크에서 전체 보기`) : null,
      r.files.length ? files : h("div", "empty", "바뀐 파일이 없습니다"), ok].filter(Boolean));
  };
  const load = () => {
    stop();
    if (!(d.linked && d.desk)) { body.replaceChildren(h("div", "empty", "데스크톱이 연결돼 있지 않습니다")); return; }
    const my = (id = randomId(6));
    body.replaceChildren(h("div", "empty", "PR을 읽는 중…"));
    prWaits.set(my, { d, acc: {}, done: (r) => { if (my !== id) return; stop(); if (body.isConnected) show(r); } });
    timer = setTimeout(() => prWaits.get(my)?.done({ ok: false, msg: "데스크톱이 답하지 않았습니다" }), PR_WAIT_MS);
    post(d, { t: "pr", id: my, n: ref.n, ...(ref.repo ? { repo: ref.repo } : { agent }) }).catch(() => prWaits.get(my)?.done({ ok: false, msg: "연결이 끊겼습니다" }));
  };
  const again = h("button", "linkish", "다시 읽기");
  again.onclick = load;
  overlay(`PR #${ref.n}`, sub, body, [again], stop, "prsheet");
  load();
}

// ---- connection -------------------------------------------------------------------------------------------------------------
// Every paired desktop keeps its own socket, channel, keepalive and awaited replies, and all stay connected at once,
// so the desktop sheet, the badge and push subscriptions cover every Mac while the screen shows one.
function waitFor(d, t, id, ms_) {
  return new Promise((resolve, reject) => {
    const k = `${t}:${id}`;
    const timer = setTimeout(() => { d.waiters.delete(k); reject(new Error("응답 없음")); }, ms_);
    d.waiters.set(k, (m) => { clearTimeout(timer); d.waiters.delete(k); resolve(m); });
  });
}
function request(d, m, t, id, ms_) { const p = waitFor(d, t, id, ms_); post(d, m).catch(() => {}); return p; }
// One frame at a time, in order: the desk refuses a frame whose counter is not higher than the last one it saw.
function post(d, m) {
  const p = d.chain.then(async () => { if (d.ws?.readyState !== 1 || !d.ch) throw new Error("연결이 끊겼습니다"); const f = await d.ch.seal(m); d.ws.send(f); });
  d.chain = p.catch(() => {});
  return p;
}
// Once per desktop the whole backlog again: records cached before the bridge sent emoji keys (rx) get them (addRecs updates a record seen before).
function requestSync(d, since) {
  if (!(d.linked && d.desk)) return;
  const full = !load(dk(d, "rxsync"), 0);
  post(d, { t: "sync", since: full ? 0 : since }).then(() => { if (full) save(dk(d, "rxsync"), 1); }).catch(() => {});
}
const lastTs = (d) => (d.recs.length ? d.recs.at(-1).at - 60e3 : 0);
// A change on a desktop: the screen is rebuilt when it shows that desktop; otherwise only the badge moves
// (rebuilding a conversation for another desktop's news would drop the person's picks in it).
function touch(d) { if (d === A) render(); else appBadge(); }

// {name: value} from the bridge with string keys and values that pass `re` (at most 200).
const cleanMap = (o, re) => (o && typeof o === "object" ? Object.fromEntries(Object.entries(o).filter(([k, v]) => typeof k === "string" && k.length <= 64 && typeof v === "string" && re.test(v)).slice(0, 200)) : {});
function onDesk(d, m) {
  if (m?.t === "rec") { if (addRecs(d, [m])) touch(d); }
  else if (m?.t === "recs") { if (addRecs(d, Array.isArray(m.list) ? m.list : [])) touch(d); }
  else if (m?.t === "meta") {
    d.meta = { got: true, channels: Array.isArray(m.channels) ? m.channels : [], roster: m.roster && typeof m.roster === "object" ? m.roster : {},
      names: m.names && typeof m.names === "object" ? Object.fromEntries(Object.entries(m.names).filter(([, v]) => typeof v === "string").map(([k, v]) => [k, v.slice(0, 40)])) : {},
      mute: cleanMute(m.mute), loud: cleanMute(m.loud), archived: Array.isArray(m.archived) ? m.archived.filter((x) => x && typeof x.id === "string" && typeof x.name === "string").slice(0, 200).map((x) => ({ id: x.id.slice(0, 64), name: x.name.slice(0, 60) })) : [],
      templates: Array.isArray(m.templates) ? m.templates.filter((x) => x && typeof x.name === "string" && /^[^\s@]{1,64}$/.test(x.name)).slice(0, 100).map((x) => ({ name: x.name, sub: String(x.sub ?? "").slice(0, 60) })) : [],
      slash: Array.isArray(m.slash) ? m.slash.filter((x) => x && typeof x.name === "string" && /^[^\s/]{1,64}$/.test(x.name)).slice(0, 300).map((x) => ({ name: x.name, desc: String(x.desc ?? "").slice(0, 60) })) : [],
      // every field the phone reads must be copied here: one left out is dropped before derive() sees it (gone, preset, ... were, and did nothing)
      gone: Array.isArray(m.gone) ? m.gone.filter((x) => typeof x === "string" && /^[a-z0-9-]{1,40}$/.test(x)).slice(0, 200) : [],
      left: Array.isArray(m.left) ? m.left.filter((x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(x)).slice(0, 500) : [], // #421 sessions left, newest first
      preset: typeof m.preset === "string" ? m.preset.slice(0, 20) : "", strip: typeof m.strip === "string" ? m.strip.slice(0, 80) : "",
      answerLine: typeof m.answerLine === "string" ? m.answerLine.slice(0, 300) : "",
      hubOf: cleanMap(m.hubOf, /^[a-z0-9-]{1,40}$/),
      acct: { order: Array.isArray(m.acct?.order) ? m.acct.order.filter((x) => typeof x === "string" && x.length <= 40).slice(0, 9) : [], by: cleanMap(m.acct?.by, /^[^\u0000-\u001f]{1,40}$/) }, repos: cleanMap(m.repos, /^[\w.-]+\/[\w.-]+$/) };
    // newer bridges may send the Mac's name; older ones do not, and the default "데스크톱 N" is used
    const host = typeof m.host === "string" ? m.host.trim().replace(/\.local$/i, "").slice(0, 40) : "";
    if (host) d.meta.host = host;
    save(dk(d, "meta"), d.meta); touch(d);
  } else if (m?.t === "live") { d.live = cleanLive(m.live); touch(d); }
  else if (m?.t === "myreact") { d.myrx = cleanRx(m.map); for (const op of d.rxPend.values()) rxApply(d.myrx, op); save(dk(d, "myrx"), d.myrx); touch(d); }
  else if (m?.t === "seen") { // #289 read marks of the desk and of this desk's other phones: kept when newer
    let moved = false;
    if (m.map && typeof m.map === "object") for (const [k, v] of Object.entries(m.map).slice(0, 1000)) {
      if (!/^(ch|ag):[A-Za-z0-9._-]{1,64}$/.test(k) || !Number.isFinite(v) || v > Date.now() + 60000) continue;
      if (v > (d.seen[k] ?? 0)) { d.seen[k] = v; moved = true; }
    }
    if (moved) { save(dk(d, "seen"), d.seen); touch(d); swRead(d); }
  } else if (m?.t === "usage") { d.usage = cleanUsage(m.list); d.agentUsage = cleanAgentUsage(m.agents); d.usageAt = Date.now(); touch(d); }
  else if (m?.t === "deskmine") {
    const list = cleanDeskMine(m.list);
    if (JSON.stringify(list) !== JSON.stringify(d.deskmine)) { d.deskmine = list; save(dk(d, "deskmine"), list); touch(d); }
  }
  else if (m?.t === "actack") { // #324
    const what = d.actReq.get(m.rid); d.actReq.delete(m.rid);
    if (m.ok && typeof m.id === "string") {
      d.actWait.add(m.id);
      if (d === A) setTimeout(() => { if (d.actWait.has(m.id)) toast(`⚠️ ${what ?? "요청"}: 데스크톱이 아직 실행하지 않았습니다. 데스크톱의 Herdr 앱을 확인하세요`); }, ACT_SLOW_MS);
    } else if (d === A) toast(`⚠️ ${what ?? "요청"}: ${typeof m.msg === "string" ? m.msg.slice(0, 80) : "거부됨"}`);
  } else if (m?.t === "deskact") {
    const list = (Array.isArray(m.list) ? m.list : []).filter((x) => x && typeof x.id === "string" && typeof x.text === "string").map((x) => ({ id: x.id, text: x.text.slice(0, 200), bad: x.bad === true }));
    d.spaces = (Array.isArray(m.spaces) ? m.spaces : []).filter((x) => x && typeof x.id === "string").slice(0, 100).map((x) => ({ id: x.id, name: String(x.name ?? x.id).slice(0, 60), folder: typeof x.folder === "string" ? x.folder.slice(0, 1024) : "", busy: x.busy === true }));
    const arch = (Array.isArray(m.arch) ? m.arch : []).filter((x) => typeof x === "string").slice(0, 200);
    const moved = JSON.stringify(arch) !== JSON.stringify(d.arch ?? []);
    d.arch = arch;
    actAnswers(d, list);
    if (moved) touch(d);
  }
  else if (m?.t === "reactack") { if (m.ok) d.rxPend.delete(m.id); else rxFail(d, m.id, typeof m.msg === "string" ? m.msg.slice(0, 80) : "거부됨"); }
  else if (m?.t === "ack" || m?.t === "fileack") d.waiters.get(`${m.t}:${m.t === "ack" ? m.id : m.fid}`)?.(m);
  // #289: the answers to the conversation-mode controls, matched by the request id this phone gave
  else if (["stopack", "screen", "twriteack", "prompt", "pkeyack", "enterack", "older", "search", "sched", "prmergeack", "threads", "agents"].includes(m?.t) && typeof m.id === "string") d.waiters.get(`${m.t}:${m.id}`)?.(m);
  else if (m?.t === "oldrecs") {
    // older records above what is on screen: keep the person's place (its distance from the bottom) in the next render
    const mn = $("main"), from = mn.scrollHeight - mn.scrollTop;
    if (addRecs(d, Array.isArray(m.list) ? m.list.slice(0, 2000) : [], true)) { if (d === A && !isTab(S.view.type) && anchorNext === null) anchorNext = from; touch(d); }
  } else if (m?.t === "imgpart" && typeof m.id === "string") { const w = d.imgWait.get(m.id); const r = w ? imgPart(w.acc, m) : null; if (r) w.done(r); }
  else if (m?.t === "pr" && typeof m.id === "string") { const w = prWaits.get(m.id); const r = w?.d === d ? prPart(w.acc, m) : null; if (r) w.done(r); } // #324
}
// The desk's live state ({"po:<id>" | leader: {s, crew, p, e, m}}): only known fields of the expected types; kept in memory only (stale after a restart).
function cleanLive(o) {
  const out = {};
  if (!o || typeof o !== "object") return out;
  for (const [k, v] of Object.entries(o).slice(0, 200)) {
    if (typeof k !== "string" || k.length > 80 || !v || typeof v !== "object") continue;
    const e = { s: typeof v.s === "string" ? v.s.slice(0, 20) : "" };
    if (v.crew === "working" || v.crew === "blocked") e.crew = v.crew;
    if (Number.isFinite(v.p)) e.p = v.p;
    if (Number.isFinite(v.e)) e.e = v.e;
    if (typeof v.m === "string") e.m = v.m.slice(0, 200);
    if (Array.isArray(v.u)) { const u = v.u.filter((x) => typeof x === "string" && x).slice(0, 5).map((x) => x.slice(0, 40)); if (u.length) e.u = u; }
    if (Number.isFinite(v.uc) && v.uc > 0) e.uc = Math.min(999, Math.floor(v.uc));
    if (KIND_FULL[v.k]) e.k = v.k;
    if (typeof v.md === "string" && v.md) e.md = v.md.slice(0, 60);
    out[k] = e;
  }
  return out;
}
const plain = (d, o) => { if (d.ws?.readyState === 1) d.ws.send(JSON.stringify(o)); }; // relay controls: not encrypted, never reach the desk
function onPresence(d, c) {
  const was = d.desk;
  d.desk = Boolean(c.desk);
  if (was !== d.desk) thLastDrop(d.r);
  if (!d.desk) d.live = null; // nothing is known to be working while the desk is away
  d.seenDesk = !("seen" in c) ? undefined : typeof c.seen === "number" ? c.seen : null;
  d.why = c.why === "stop" || c.why === "lost" || c.why === "moved" ? c.why : null;
  if (d.desk && !was) requestSync(d, lastTs(d));
  touch(d);
}
// Keepalive: "ping" every 25 s, answered "pong" by the relay. Once a pong has been seen (an older relay sends none), 60 s with nothing
// at all coming in means the socket died without the browser noticing (phone slept, network switched): drop it and reconnect.
async function start(d) {
  let beat = null, probe = null, lastIn = 0, lastPing = 0;
  const ping = (sock) => { lastPing = Date.now(); try { sock.send("ping"); } catch {} };
  const down = (sock) => {
    if (d.ws !== sock) return;
    d.ws = null; clearInterval(beat); clearTimeout(probe);
    d.linked = false; d.desk = false; thLastDrop(d.r); touch(d);
    try { sock.close(); } catch {}
    if (!d.closed) setTimeout(connect, Math.min(15000, 1000 * 2 ** Math.min(d.tries++, 4)));
  };
  const connect = () => {
    if (d.closed || !d.ch || (d.ws && d.ws.readyState <= 1)) return;
    const me = (d.ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/${d.r}?role=phone`));
    me.onopen = () => {
      if (d.ws !== me) return;
      d.tries = 0; lastIn = Date.now(); thLastDrop(d.r); d.linked = true; touch(d); ping(me); resubscribe(d);
      clearInterval(beat);
      let lastTick = Date.now();
      beat = setInterval(() => {
        const now = Date.now();
        // a long gap between ticks: timers were frozen in the background, so ask for a reply within about 10 s instead of trusting the socket
        if (now - lastTick > 15000) { lastIn = Math.min(lastIn, now - 52000); ping(me); }
        lastTick = now;
        if (d.pongs && now - lastIn > 60000) down(me); else if (now - lastPing >= 25000) ping(me);
      }, 5000);
    };
    me.onclose = () => down(me);
    me.onerror = () => {};
    me.onmessage = async (ev) => {
      if (d.ws !== me) return;
      lastIn = Date.now(); clearTimeout(probe);
      if (typeof ev.data !== "string") return;
      if (ev.data === "pong") { d.pongs = true; return; }
      try {
        const c = JSON.parse(ev.data);
        if (c.type === "presence") { onPresence(d, c); return; }
      } catch { return; }
      let m; try { m = await d.ch.open(ev.data); } catch { return; } // wrong key, wrong direction or duplicate: ignored
      if (!d.closed) onDesk(d, m);
    };
  };
  // now, without waiting for the backoff; a socket stuck while opening is given up
  d.reconnect = () => { d.tries = 0; if (d.ws?.readyState === 0) { const s = d.ws; d.ws = null; try { s.close(); } catch {} } connect(); };
  // back from the background: the socket may be dead without knowing it; a pong (or anything) within 8 s proves it is not
  d.wake = () => {
    if (!d.ws || d.ws.readyState > 1) { d.tries = 0; connect(); }
    else if (d.ws.readyState === 1) {
      const me = d.ws;
      ping(me); requestSync(d, lastTs(d));
      if (d.pongs) { clearTimeout(probe); probe = setTimeout(() => down(me), 8000); }
    }
  };
  // for good: the desktop was removed (or everything is being cleared)
  d.stop = () => {
    d.closed = true; clearInterval(beat); clearTimeout(probe);
    const s = d.ws; d.ws = null; d.linked = false; d.desk = false; thLastDrop(d.r);
    try { s?.close(); } catch {}
  };
  try { d.ch = new Channel(await importKey(d.p.k), "phone"); }
  catch { toast(`${label(d)}: 연결 키를 읽지 못했습니다. 연결 링크를 다시 열어 주세요`); return; }
  connect();
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") { noteAway(); return; }
  badgeN = -1; armNudge();
  for (const d of S.desks) { d.wake?.(); swRead(d); }
  render();
});
// keep "데스크톱 꺼짐 · 3분 전" current without rebuilding the page
setInterval(() => { if (A?.linked && !A.desk && typeof A.seenDesk === "number") header(derive(), false); }, 30000); // only "꺼짐 · N분 전": the header icons would ask the desk for threads

// ---- switching desktops -----------------------------------------------------------------------------------------------------
// Shows another desktop: home, from the top. Unsent text stays with the desktop and its conversation.
function switchTo(d) {
  nudgeUntil = 0;
  if (!d || d === A || d.closed) return;
  const k = A && !A.closed ? viewKey(S.view) : "";
  if (k) { setDraft(A, k, text.value); markSeen(k); }
  closeReader();
  A = d; save(K.active, d.r);
  S.view = { type: "home" }; S.files = []; text.value = "";
  // iPhone Safari keeps the pairing link in the address bar for "홈 화면에 추가": it follows the desktop on screen
  const url = location.hash && parsePair(location.hash) ? `${location.pathname}${location.search}#r=${d.r}&k=${d.p.k}` : location.href;
  history.replaceState({ type: "home", room: d.r }, "", url);
  render(true);
}
// A tapped notification names its desktop and conversation (sw.js, openFrom below). An older relay or bridge sends an empty push, which does not:
// then the best guess: within 15 s of the app coming back (or starting), if the desktop on screen has nothing waiting and another one
// gained a request waiting for an answer since the app was last in front, switch to that one once.
let nudgeUntil = 0;
// sw.js opens push previews with the pairing keys, which it reads from IndexedDB (it cannot read localStorage). Written on start and on a removal.
function swKeys() {
  try {
    const q = indexedDB.open("herdr-push", 1);
    q.onupgradeneeded = () => q.result.createObjectStore("kv");
    q.onsuccess = () => { try { q.result.transaction("kv", "readwrite").objectStore("kv").put(loadPairs().map((p) => ({ r: p.r, k: p.k })), "pairs"); } catch {} };
  } catch {}
}
// {r, go}: from a tapped notification (sw.js). Shows that desktop and conversation; false when the desktop is not paired here.
function openFrom(o) {
  const d = typeof o?.r === "string" ? S.desks.find((x) => x.r === o.r && !x.closed) : null;
  if (!d) return false;
  nudgeUntil = 0;
  closeReader();
  if (d !== A) switchTo(d);
  const v = o.go;
  if (v?.type === "lead" && typeof v.name === "string" && v.name) go({ type: "lead", name: v.name });
  else if (v?.type === "chan" && typeof v.id === "string" && v.id) go({ type: "chan", id: v.id });
  return true;
}
const goHash = () => { try { const m = /^#go=(.+)$/.exec(location.hash); return m ? JSON.parse(decodeURIComponent(m[1])) : null; } catch { return null; } };
function noteAway() { for (const d of S.desks) d.waitBase = waitN(d); }
const armNudge = () => { nudgeUntil = Date.now() + 15000; };
function nudgeCheck() {
  if (!nudgeUntil) return false;
  if (Date.now() > nudgeUntil) { nudgeUntil = 0; return false; }
  if (S.desks.length < 2 || !isTab(S.view.type) || readerEl || waitN(A)) return false;
  const d = S.desks.find((x) => x !== A && waitN(x) > (x.waitBase ?? 0));
  if (!d) return false;
  switchTo(d);
  toast(`${label(d)}에 답을 기다리는 요청이 있어 바꿨습니다`);
  return true;
}

// ---- push notifications -----------------------------------------------------------------------------------------------------
// The relay pushes an empty message when a leader posts a decision, verify or stop report; sw.js shows a fixed notification.
const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const granted = () => typeof Notification !== "undefined" && Notification.permission === "granted";
const blocked = () => typeof Notification !== "undefined" && Notification.permission === "denied";
const BLOCKED_HELP = "알림이 막혀 있습니다.\n\n폰 설정 > 애플리케이션 > Herdr > 알림 > 허용\n(목록에 Herdr가 없으면: Chrome > 설정 > 사이트 설정 > 알림 > 이 앱 주소 허용)\n\n그다음 앱을 껐다 켜고 메뉴에서 \"알림 켜기\"를 눌러 주세요.";
// Samsung Internet keeps its own per-site permission apart from the phone's app setting (the app can be allowed while the site is not).
const SAMSUNG = /SamsungBrowser/i.test(navigator.userAgent);
const SAMSUNG_HELP = "삼성 인터넷은 알림 허용 창을 띄우지 않는 경우가 많습니다 (사이트·앱 알림을 모두 허용해도).\n\n가장 확실한 방법: Chrome으로 여세요.\n1. 메뉴(≡) > \"연결 링크 복사\"\n2. Chrome 주소창에 붙여넣어 열기\n3. Chrome 메뉴 > 홈 화면에 추가 → 그 아이콘으로 열어 \"알림 켜기\"\n\n삼성 인터넷에서 계속 쓰려면: 메뉴(≡) > 설정 > 사이트 및 다운로드 > 알림 에서 \"웹사이트 알림 자동 차단\"을 끄고, 이 앱 주소가 차단 목록에 있으면 허용으로 바꿔 보세요.";
const QUIET_HELP = SAMSUNG ? SAMSUNG_HELP : "알림 허용 창이 뜨지 않았거나 닫혔습니다.\n(창을 몇 번 닫으면 Chrome이 한동안 창을 띄우지 않습니다)\n\n직접 허용하기:\n폰 설정 > 애플리케이션 > Herdr > 알림 > 허용\n(목록에 Herdr가 없으면: Chrome > 설정 > 사이트 설정 > 알림 > 이 앱 주소 허용)\n\n그다음 앱을 껐다 켜고 메뉴에서 \"알림 켜기\"를 다시 눌러 주세요.";
// A failed "알림 켜기" says why in a box that stays until it is read (a toast behind the closing menu was easy to miss).
const pushFail = (m) => { toast(m); setTimeout(() => alert(m), 50); };
// A step that never settles (a browser without a working push service can leave subscribe() pending forever) fails with its own reason.
const inTime = (p, ms, why) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(why)), ms))]);
async function pushSub() {
  if (!pushable()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}
async function refreshPush() { try { const sub = await pushSub(); S.pushOn = Boolean(sub) && granted(); } catch {} }
// On every (re)connect of a desktop: tell its relay room the subscription again, so it stays fresh there.
async function resubscribe(d) {
  try {
    const sub = await pushSub();
    S.pushOn = Boolean(sub) && granted();
    if (S.pushOn) plain(d, { type: "push-sub", sub: sub.toJSON() });
  } catch {}
}
async function pushOn() {
  if (isIOS && !standalone()) { toast("홈 화면에 추가한 앱에서만 알림을 켤 수 있습니다 (iOS 16.4 이상)"); return; }
  if (!pushable() || typeof Notification === "undefined") { pushFail("이 브라우저는 알림을 지원하지 않습니다 (Chrome으로 설치한 앱에서 켜 주세요)"); return; }
  toast("알림 켜는 중…");
  // asked first, still inside the tap: iOS allows the permission prompt only from a user gesture
  const perm = await inTime(Promise.resolve(Notification.requestPermission()), 60000, "권한 창 응답 없음").catch(() => Notification.permission);
  // "default" with no prompt on screen: Android Chrome quietly blocks the prompt of a site whose prompt was closed a few times (for a while) or in its
  // "조용한 알림 요청" mode, and a call outside a tap gets no prompt either. Only the settings below allow it then.
  if (perm !== "granted") { pushFail(perm === "denied" && !SAMSUNG ? BLOCKED_HELP : QUIET_HELP); return; }
  let step = "중계 서버 알림 키 받기";
  try {
    const res = await fetch("/vapid", { cache: "no-store" });
    const key = res.ok ? (await res.json().catch(() => null))?.key : null;
    if (typeof key !== "string" || !key) { pushFail("이 중계 서버는 알림이 설정되지 않았습니다"); return; }
    step = "앱 준비 확인";
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no(new Error("앱 준비가 끝나지 않았습니다")), 10000))]);
    const app = b64u(key);
    let sub = await reg.pushManager.getSubscription();
    const same = (buf) => !buf || buf.byteLength === app.length && new Uint8Array(buf).every((x, i) => x === app[i]);
    if (sub && !same(sub.options?.applicationServerKey)) { await sub.unsubscribe().catch(() => {}); sub = null; } // the relay's key changed (unknown when the browser does not say: kept)
    step = "폰의 푸시 서비스에 등록";
    sub ??= await inTime(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: app }), 20000, "20초 안에 응답이 없습니다 (폰의 Google Play 서비스나 브라우저 푸시가 막혔을 수 있음)");
    S.pushOn = true;
    for (const d of S.desks) plain(d, { type: "push-sub", sub: sub.toJSON() }); // every desktop's room, so each Mac can notify
    toast(S.desks.every((d) => d.ws?.readyState === 1) ? "알림을 켰습니다. 결정·확인 요청이 오면 알려 드립니다" : "알림을 켰습니다. 다시 연결되면 중계 서버에 등록합니다");
  } catch (e) { pushFail(`알림을 켜지 못했습니다 (${step} 단계)\n${e.name || ""} ${e.message}\n권한: ${Notification.permission}`); }
}
async function pushOff() {
  try {
    const sub = await pushSub();
    if (sub) { for (const d of S.desks) plain(d, { type: "push-unsub", endpoint: sub.endpoint }); await sub.unsubscribe(); }
    S.pushOn = false; toast("알림을 껐습니다");
  } catch (e) { toast(`알림을 끄지 못했습니다: ${e.message}`); }
}

let toastT = null;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3500); }

// The on-screen keyboard shrinks the visual viewport: size the page to it so the composer stays above the keyboard.
if (window.visualViewport) {
  const fit = () => { document.documentElement.style.setProperty("--vh", `${visualViewport.height}px`); window.scrollTo(0, 0); if (!isTab(S.view.type) && document.activeElement === text) $("main").scrollTop = $("main").scrollHeight; };
  visualViewport.addEventListener("resize", fit); fit();
}

// ---- pairing ----------------------------------------------------------------------------------------------------------------
// #r=<room>&k=<key> is saved, then taken out of the address bar, except in iPhone Safari: there it stays so that
// "홈 화면에 추가" keeps it (the home-screen app does not share Safari's storage).
function parsePair(s) {
  const q = new URLSearchParams(String(s).replace(/^[^#]*#/, ""));
  const r = q.get("r") ?? "", k = q.get("k") ?? "";
  return ROOM_RE.test(r) && KEY_RE.test(k) ? { r, k } : null;
}
// The paste box of the pairing screen and of "다른 데스크톱(맥) 추가": a link adds its desktop (or renews its key) and shows it.
function pasteBox() {
  const input = h("input", "paste"); input.placeholder = "https://…/#r=…&k=…"; input.autocomplete = "off";
  const tryIt = (s) => { const p = parsePair(s); if (!p) { toast("올바른 연결 링크가 아닙니다"); return; } addPair(p); location.replace(location.pathname); };
  const ok = h("button", "primary", "연결"); ok.onclick = () => tryIt(input.value);
  const clip = h("button", "primary", "📋 클립보드에서 붙여넣기");
  clip.onclick = async () => { try { tryIt(await navigator.clipboard.readText()); } catch { toast("붙여넣기가 막혔습니다. 아래 칸에 직접 붙여넣어 주세요"); } };
  return [clip, h("div", "or", "또는"), input, ok];
}
function unpaired() {
  $("composer").hidden = true; $("conn").hidden = true; $("acts").replaceChildren(); $("menu").hidden = true; $("tabs").hidden = true; $("fab").hidden = true;
  const logo = h("img", "logo"); logo.src = "icon-192.png"; logo.alt = "";
  $("main").replaceChildren(h("div", "pair", logo, h("h2", "", "데스크톱과 연결하기"),
    h("p", "", "데스크톱에서 만든 연결 링크를 이 폰에서 열거나, 복사한 뒤 아래에 붙여넣으세요."),
    ...pasteBox(),
    h("p", "mut", "링크에는 암호 키가 들어 있습니다. 다른 사람에게 보내지 마세요."),
    h("p", "mut", "맥이 여러 대면 맥마다 연결 링크를 열면 됩니다. 위쪽 이름(▾)을 눌러 바꿔 볼 수 있습니다.")));
}
// A pairing link opened while the app is already open (typed into the same tab): add it, or show its desktop.
addEventListener("hashchange", () => {
  const p = parsePair(location.hash); if (!p) return;
  const d = S.desks.find((x) => x.r === p.r && x.p.k === p.k);
  if (d) switchTo(d); else location.reload();
});

migrate();
const fromHash = location.hash ? parsePair(location.hash) : null;
// a link that brings a new desktop (or a new key, or another desktop to the front) is the person's choice: no guessing after it
const fresh = Boolean(fromHash) && (load(K.active, null) !== fromHash.r || !loadPairs().some((p) => p.r === fromHash.r && p.k === fromHash.k));
if (fromHash) {
  addPair(fromHash);
  if (!isIOS || standalone()) history.replaceState(null, "", location.pathname + location.search);
}
S.desks = loadPairs().map(makeDesk);
A = S.desks.find((d) => d.r === load(K.active, null)) ?? S.desks[0] ?? null;
if (!A) unpaired();
else {
  const tapped = goHash();
  if (tapped) { const d = S.desks.find((x) => x.r === tapped.r); if (d) { A = d; } }
  save(K.active, A.r);
  noteAway();
  if (!fresh && !tapped) armNudge();
  history.replaceState({ type: "home", room: A.r }, "", tapped ? location.pathname + location.search : location.href);
  render(true);
  if (tapped) openFrom(tapped);
  for (const d of S.desks) start(d);
  refreshPush();
  swKeys();
}
const swDone = () => { try { return sessionStorage.getItem("herdr-sw-reload") ?? ""; } catch { return ""; } };
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").then((g) => g.update?.()).catch(() => {});
  // #489 a new service worker took over and names its version: reload once only when this page runs an older app.js (not after every update: the page
  // already loads the new files from the network, and a reload would show the launch splash a second time)
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data?.t === "open") openFrom(e.data);
    else if (swReloadNeeded(APP_VERSION, e.data, swDone())) { try { sessionStorage.setItem("herdr-sw-reload", e.data.v); } catch {} location.reload(); }
  });
  navigator.serviceWorker.startMessages?.();
}
