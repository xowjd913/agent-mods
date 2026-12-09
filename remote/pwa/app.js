// Phone side of Herdr 원격: the same channels → conversation → leader threads as the desk's conversation mode, over the encrypted relay.
// Text from reports is never parsed as HTML: everything is built with DOM nodes and textContent.
import { Channel, importKey, randomId, ROOM_RE, KEY_RE } from "./crypto.js";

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
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
// A leader's shown name: the desk's session name (the one its @ menu tags, sent in meta.names), else the hc name without "lead-".
const short = (name) => S.meta?.names?.[name] || String(name).replace(/^lead-/, "");
const hue = (s) => { let x = 0; for (const c of String(s)) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x % 360; };
const oneLine = (s, n = 90) => String(s ?? "").replace(/\[(image|file): [^\]]*\]/g, (_, k) => (k === "image" ? "📷 사진" : "📎 파일")).replace(/[#*`>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);

const KIND = { start: "시작", done: "완료", decision: "결정 필요", verify: "확인 요청", stop: "멈춤", resume: "재개", answered: "답함", other: "알림", say: "" };
const KIND_CLS = { start: "blue", done: "green", decision: "orange", verify: "orange", stop: "red", resume: "blue", answered: "gray", other: "gray" };
const STATUS = { working: "작업 중", idle: "대기", blocked: "질문에 답 기다림", done: "끝남" };
const ATTACH_RE = /^\[(image|file): (.+?) — open it with the Read tool\]$/;
const PLAIN_TITLE = /^(결정 필요|확인 요청|최종 확인 요청|완료|시작|멈춤|재개|자동 전달|알림)$/;

// ---- state ------------------------------------------------------------------------------------------------------------------
const K = { pair: "herdr-remote", recs: "herdr-remote-recs", mine: "herdr-remote-mine", seen: "herdr-remote-seen", meta: "herdr-remote-meta", hide: "herdr-remote-install-hidden", first: "herdr-remote-first" };
const S = {
  recs: [], keys: new Set(), meta: load(K.meta, { channels: [], roster: {} }), mine: load(K.mine, []), seen: load(K.seen, {}),
  first: load(K.first, 0), linked: false, desk: false, view: { type: "home" }, draft: {}, files: [],
};
if (!S.first) { S.first = Date.now(); save(K.first, S.first); }
for (const m of S.mine) if (/중$/.test(m.status ?? "")) { m.status = "응답 없음"; m.failed = true; } // the page was closed while sending

const recKey = (r) => `${r.agent}|${r.ts}|${r.kind}|${r.pid ?? ""}|${r.to ?? ""}|${(r.title ?? "").length}|${(r.body ?? "").length}`;
function addRecs(list) {
  let added = 0;
  for (const m of list) {
    if (!m || typeof m.agent !== "string" || !m.rec || typeof m.rec !== "object" || (m.file !== "po" && m.file !== "agent")) continue;
    const r = { ...m.rec, agent: m.agent, file: m.file, at: ms(m.rec.ts) };
    const k = recKey(r);
    if (S.keys.has(k)) continue;
    S.keys.add(k); S.recs.push(r); added++;
  }
  if (added) { S.recs.sort((a, b) => a.at - b.at); if (S.recs.length > 1500) S.recs.splice(0, S.recs.length - 1500); persistSoon(); }
  return added;
}
let persistT = null;
function persistSoon() {
  clearTimeout(persistT);
  persistT = setTimeout(() => {
    // sent messages first, so the record cache below can never crowd them out of the storage quota
    S.mine = S.mine.slice(-200);
    // keep picture thumbnails only on the newest 30 messages so local storage stays small
    S.mine.slice(0, -30).forEach((m) => m.files?.forEach((f) => delete f.thumb));
    if (!save(K.mine, S.mine)) { S.mine.forEach((m) => m.files?.forEach((f) => delete f.thumb)); save(K.mine, S.mine); }
    let keep = S.recs.slice(-400).map(({ agent, file, at, ...rec }) => ({ agent, file, rec: { ...rec, body: rec.body?.slice(0, 4000) } }));
    while (keep.length && !save(K.recs, keep)) keep = keep.slice(Math.floor(keep.length / 2));
  }, 400);
}
addRecs(load(K.recs, []));

// Channels, leaders and who is waiting, derived from the records on each render (a few hundred records: cheap).
function derive() {
  const channels = new Map(), byPo = new Map();
  for (const c of S.meta.channels ?? []) { const x = { ...c, hub: c.po, leaders: new Set(), last: null }; channels.set(c.id, x); byPo.set(c.po, x); }
  const hubChan = (po) => {
    let c = byPo.get(po);
    if (!c) { c = { id: po, name: po, hub: po, po, leaders: new Set(), last: null, guess: true }; channels.set(po, c); byPo.set(po, c); }
    return c;
  };
  const leaders = new Map(), hubs = new Map();
  const leader = (name) => { let L = leaders.get(name); if (!L) leaders.set(name, (L = { name, recs: [], chan: null, open: null, last: null })); return L; };
  for (const r of S.recs) {
    if (r.file === "po") {
      const po = r.agent.slice(3), c = hubChan(po);
      (hubs.get(po) ?? hubs.set(po, []).get(po)).push(r);
      if (r.kind === "fwd") { const L = leader(r.to); L.chan ??= c.id; c.leaders.add(r.to); }
      if ((r.kind === "me" && !r.hc) || r.kind === "say") c.last = r;
      continue;
    }
    const L = leader(r.agent);
    L.recs.push(r);
    if (r.kind !== "answered") L.last = r;
    const c = (r.channel && channels.get(r.channel)) || (r.po && hubChan(r.po)) || null;
    if (c) { L.chan = c.id; c.leaders.add(r.agent); }
    if (r.kind === "decision" || r.kind === "verify") L.open = r; else if (r.kind === "answered") L.open = null;
  }
  for (const name of Object.keys(S.meta.roster ?? {})) leader(name);
  for (const c of channels.values()) for (const n of c.leaders) { const r = leaders.get(n)?.last; if (r && (!c.last || r.at > c.last.at)) c.last = r; }
  return { channels, leaders, hubs };
}
const statusOf = (name) => S.meta.roster?.[name] ?? "";
const seenAt = (key) => Math.max(S.seen[key] ?? 0, S.first);
function markSeen(key) { S.seen[key] = Date.now(); save(K.seen, S.seen); }
const unreadLeader = (L) => L.recs.filter((r) => r.at > seenAt(`ag:${L.name}`) && r.kind !== "answered").length;
function unreadChan(c, D) {
  const since = seenAt(`ch:${c.id}`);
  let n = (D.hubs.get(c.hub) ?? []).filter((r) => r.kind === "say" && r.at > since).length;
  for (const name of c.leaders) { const L = D.leaders.get(name); if (L) n += L.recs.filter((r) => r.at > Math.max(since, seenAt(`ag:${name}`)) && r.kind !== "answered").length; }
  return n;
}

// ---- rendering pieces -------------------------------------------------------------------------------------------------------
function avatar(name, cls = "") {
  const a = h("span", "av " + cls, name === "중재자" ? "◆" : (short(name).match(/[A-Za-z0-9가-힣]/)?.[0] ?? "?").toUpperCase());
  a.style.setProperty("--h", name === "중재자" ? 262 : hue(name));
  return a;
}
const dot = (status) => h("span", `dot ${status || "off"}`);
const pill = (kind) => (KIND[kind] ? h("span", `pill ${KIND_CLS[kind] ?? "gray"}`, KIND[kind]) : null);

// Inline: **bold**, `code`, links.
function inline(el, text) {
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`|https?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?])/g;
  let i = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > i) el.append(text.slice(i, m.index));
    const t = m[0];
    if (t.startsWith("**")) el.append(h("b", "", t.slice(2, -2)));
    else if (t.startsWith("`")) el.append(h("code", "", t.slice(1, -1)));
    else { const a = h("a", "", t); a.href = t; a.target = "_blank"; a.rel = "noopener noreferrer"; el.append(a); }
    i = m.index + t.length;
  }
  if (i < text.length) el.append(text.slice(i));
  return el;
}
// Blocks: ``` fences, # headings, - / 1. bullets, paragraphs. The desk's attachment lines become chips.
function md(text) {
  const box = h("div", "md"), chips = [];
  const lines = String(text ?? "").split("\n");
  let para = null, list = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const att = line.trim().match(ATTACH_RE);
    if (att) { chips.push(attachChip(att[1], att[2])); continue; }
    if (/^\s*```/.test(line)) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      box.append(h("pre", "", h("code", "", code.join("\n")))); para = list = null; continue;
    }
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
  return h("span", "att", kind === "image" ? "📷 " : "📎 ", name);
}
function foldable(node, text) {
  const s = String(text ?? "");
  if (s.length <= 420 && s.split("\n").length <= 9) return node;
  node.classList.add("fold");
  const more = h("button", "more", "더 보기");
  more.onclick = () => { const open = node.classList.toggle("open"); more.textContent = open ? "접기" : "더 보기"; };
  return h("div", "", node, more);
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
function decisionBox(L, r, again = false) {
  const box = h("div", "choose");
  const sent = !again && S.mine.find((m) => m.key === `ag:${L.name}` && !m.failed && m.at > r.at);
  if (sent) {
    const re = h("button", "linkish", "다시 답하기");
    re.onclick = () => box.replaceWith(decisionBox(L, r, true));
    box.classList.add("done");
    box.append(h("div", "hint", `답을 보냈습니다: “${oneLine(sent.text || "첨부", 40)}” · 리더가 받으면 닫힙니다`), re);
    return box;
  }
  if (r.kind === "verify") {
    const b = h("button", "opt wide", "✅ 확인 완료");
    b.onclick = () => sendText({ agent: L.name }, "확인 완료");
    box.append(b, h("div", "hint", "고칠 점이 있으면 아래 입력창에 적어 보내세요"));
    return box;
  }
  const groups = options(r.body);
  if (!groups.length) { box.append(h("div", "hint", "아래 입력창에 답을 적어 보내세요")); return box; }
  const pick = new Map();
  const send = h("button", "send-choice", "선택 보내기"); send.disabled = true;
  for (const g of groups) {
    const row = h("div", "opts");
    if (g.mark) row.append(h("span", "mark", g.mark));
    for (const o of g.opts) {
      const b = h("button", "opt" + (o.rec ? " rec" : ""), h("b", "", o.id), h("span", "", o.text));
      b.onclick = () => {
        pick.set(g, o.id);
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
function msgRow({ who, label, at, kind, title, body, extra }, head = true) {
  const ask = kind === "decision" || kind === "verify";
  const content = h("div", "mc", head ? h("div", "mh", h("b", "", label), h("time", "", hm(at))) : null);
  const tt = String(title ?? "").replace(/^\[[^\]]+\]\s*/, "").trim();
  if (KIND[kind]) {
    const card = h("div", `card${ask ? " ask" : ""}`, h("div", "ch", pill(kind), head ? null : h("time", "", hm(at))));
    if (tt && !PLAIN_TITLE.test(tt)) card.append(h("div", "mt", tt));
    if (body) card.append(foldable(md(body), body));
    if (extra) card.append(extra);
    content.append(card);
  } else {
    if (body) content.append(foldable(md(body), body));
    if (extra) content.append(extra);
  }
  return h("div", `msg${head ? "" : " cont"}`, head ? avatar(who) : h("span", "gut"), content);
}
function mineRow({ text, at, status, failed, files, from }, head = true) {
  const bub = h("div", "bub");
  if (from) bub.append(h("div", "from", from));
  const body = md(text);
  const pics = (files ?? []).filter((f) => f.thumb), rest = (files ?? []).filter((f) => !f.thumb);
  if (pics.length) bub.append(h("div", "pics", ...pics.map((f) => { const i = h("img", ""); i.alt = f.name;
    i.onload = () => { const mn = $("main"); if (mn.scrollHeight - mn.scrollTop - mn.clientHeight < i.height + 160) mn.scrollTop = mn.scrollHeight; };
    i.src = f.thumb; return i; })));
  if (rest.length) body.append(h("div", "chips", ...rest.map((f) => h("span", "att", f.image ? "📷 " : "📎 ", f.name))));
  if (text || rest.length) bub.append(body); else bub.classList.add("only-pics");
  return h("div", `mine${head ? "" : " cont"}`, h("div", "side", status ? h("span", failed ? "st bad" : "st", status) : null, h("time", "", hm(at))), bub);
}
// Like the desk's chat: a run of messages from the same sender within 5 minutes draws its avatar and name once (`head`).
function timeline(items) {
  const out = []; let day = "", prev = null;
  for (const it of items.sort((a, b) => a.at - b.at)) {
    if (dayKey(it.at) !== day) { day = dayKey(it.at); prev = null; out.push(h("div", "day", h("span", "", dayLabel(it.at)))); }
    const head = !it.by || !prev || prev.by !== it.by || it.at - prev.at > 5 * 60e3;
    out.push(it.node(head));
    prev = it;
  }
  return out;
}
const stripAttach = (t) => String(t ?? "").split("\n").filter((l) => !ATTACH_RE.test(l.trim())).join("\n").trim();

// ---- views ------------------------------------------------------------------------------------------------------------------
function header(D) {
  const v = S.view;
  $("back").hidden = v.type === "home";
  $("menu").hidden = v.type !== "home";
  $("conn").className = "conn " + (!S.linked ? "wait" : S.desk ? "on" : "off");
  $("connText").textContent = !S.linked ? "연결 중" : S.desk ? "연결됨" : "데스크톱 꺼짐";
  const t = $("title"), sub = $("sub");
  sub.replaceChildren();
  if (v.type === "home") t.textContent = "Herdr";
  else if (v.type === "chan") {
    const c = D.channels.get(v.id);
    t.textContent = `# ${c?.name ?? v.id}`;
    const n = [...(c?.leaders ?? [])].filter((x) => statusOf(x) === "working").length;
    sub.append(`리더 ${c?.leaders.size ?? 0}명${n ? ` · ${n}명 작업 중` : ""}`);
  } else {
    t.textContent = short(v.name);
    const st = statusOf(v.name);
    sub.append(dot(st), " ", STATUS[st] ?? (st || "터미널 없음"));
  }
  sub.hidden = v.type === "home";
}

function homeView(D) {
  const box = h("div", "home");
  const ib = installBanner(); if (ib) box.append(ib);
  if (!S.recs.length && !(S.meta.channels ?? []).length) {
    box.append(h("div", "empty", h("div", "big", "💬"), S.desk ? "아직 받은 대화가 없습니다" : "데스크톱이 켜지면 대화가 여기에 나타납니다"));
    return box;
  }
  const waiting = [...D.leaders.values()].filter((L) => L.open && Date.now() - L.open.at < 7 * 86400e3).sort((a, b) => b.open.at - a.open.at);
  if (waiting.length) {
    box.append(h("div", "sec", "답 기다림", h("span", "cnt", String(waiting.length))));
    for (const L of waiting) {
      const c = D.channels.get(L.chan);
      const row = h("button", "wait-card", avatar(L.name), h("div", "col",
        h("div", "top", h("b", "", short(L.name)), pill(L.open.kind), h("time", "", ago(L.open.at))),
        h("div", "pre", oneLine(stripAttach(L.open.body) || L.open.title, 120)),
        c ? h("div", "where", `# ${c.name}`) : null));
      row.onclick = () => go({ type: "lead", name: L.name });
      box.append(row);
    }
  }
  const chans = [...D.channels.values()].filter((c) => !c.guess || c.last).sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));
  if (chans.length) {
    box.append(h("div", "sec", "채널"));
    const list = h("div", "list");
    for (const c of chans) {
      const n = unreadChan(c, D), working = [...c.leaders].filter((x) => statusOf(x) === "working").length, last = c.last;
      const who = !last ? "" : last.file === "po" ? (last.kind === "me" ? "나: " : "중재자: ") : `${short(last.agent)}: `;
      const row = h("button", "row" + (n ? " unread" : ""), h("span", "hash", "#"), h("div", "col",
        h("div", "top", h("b", "", c.name), working ? h("span", "work", dot("working"), String(working)) : null, h("time", "", ago(last?.at))),
        h("div", "pre", last ? who + oneLine(stripAttach(last.body) || last.title) : "아직 대화 없음")),
        n ? h("span", "badge", n > 99 ? "99+" : String(n)) : null);
      row.onclick = () => go({ type: "chan", id: c.id });
      list.append(row);
    }
    box.append(list);
  }
  const loose = [...D.leaders.values()].filter((L) => !L.chan && (statusOf(L.name) || (L.last && Date.now() - L.last.at < 3 * 86400e3))).sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));
  if (loose.length) { box.append(h("div", "sec", "개별 리더")); box.append(h("div", "list", ...loose.map(leaderRow))); }
  return box;
}
function leaderRow(L) {
  const n = unreadLeader(L);
  const row = h("button", "row" + (n ? " unread" : ""), h("span", "avw", avatar(L.name), dot(statusOf(L.name))), h("div", "col",
    h("div", "top", h("b", "", short(L.name)), L.open ? pill(L.open.kind) : null, h("time", "", ago(L.last?.at))),
    h("div", "pre", L.last ? oneLine(stripAttach(L.last.body) || L.last.title) : STATUS[statusOf(L.name)] ?? "")),
    n ? h("span", "badge", n > 99 ? "99+" : String(n)) : null);
  row.onclick = () => go({ type: "lead", name: L.name });
  return row;
}

function chanView(D, id) {
  const c = D.channels.get(id);
  const hub = c ? D.hubs.get(c.hub) ?? [] : [];
  const box = h("div", "conv");
  // this channel's leaders, like the desk's member strip
  const ls = [...(c?.leaders ?? [])].map((n) => D.leaders.get(n)).filter(Boolean).sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));
  if (ls.length) {
    box.append(h("div", "strip", ...ls.map((L) => {
      const n = unreadLeader(L);
      const b = h("button", "lchip" + (L.open ? " ask" : ""), h("span", "avw", avatar(L.name, "sm"), dot(statusOf(L.name))), h("span", "nm", short(L.name)), n ? h("span", "badge sm", String(n)) : null);
      b.onclick = () => go({ type: "lead", name: L.name });
      return b;
    })));
  }
  const byPid = new Map();
  for (const r of hub) if (r.pid && (r.kind === "fwd" || r.kind === "img")) (byPid.get(r.pid) ?? byPid.set(r.pid, []).get(r.pid)).push(r);
  const mes = hub.filter((r) => r.kind === "me" && !r.hc);
  const items = [], usedPid = new Set();
  for (const r of hub) {
    if (r.kind === "me" && !r.hc) {
      const att = byPid.get(r.pid) ?? []; usedPid.add(r.pid);
      items.push({ at: r.at, by: "me", node: (hd) => { const row = mineRow({ text: r.body, at: r.at }, hd), ex = threadChips(att, D); return ex ? h("div", "grp", row, ex) : row; } });
    } else if (r.kind === "say") items.push({ at: r.at, by: "po", node: (hd) => msgRow({ who: "중재자", label: "중재자", at: r.at, body: r.body }, hd) });
  }
  for (const [pid, att] of byPid) if (!usedPid.has(pid)) items.push({ at: att[0].at, node: () => threadChips(att, D) ?? h("span") });
  // what this phone sent that the hub has not written back yet
  for (const m of S.mine.filter((x) => x.key === `ch:${id}`)) {
    if (!mes.some((r) => r.at >= m.at - 60e3 && stripAttach(r.body) === m.text.trim())) items.push({ at: m.at, by: "me", node: (hd) => mineRow(m, hd) });
  }
  const tl = h("div", "tl", ...timeline(items));
  if (!items.length) tl.append(h("div", "empty", "이 채널의 대화가 아직 없습니다"));
  box.append(tl);
  return box;
}
function threadChips(att, D) {
  const out = [];
  const imgs = att.filter((r) => r.kind === "img").reduce((n, r) => n + (r.n ?? 0), 0);
  if (imgs) out.push(h("span", "att", `📷 사진 ${imgs}장`));
  const seen = new Set();
  for (const r of att.filter((x) => x.kind === "fwd")) {
    if (seen.has(r.to)) continue; seen.add(r.to);
    const L = D.leaders.get(r.to);
    const replies = L ? L.recs.filter((x) => x.at >= r.at && x.kind !== "answered") : [];
    const last = replies.at(-1);
    const b = h("button", "thread", h("span", "avw", avatar(r.to, "xs"), dot(statusOf(r.to))), h("b", "", short(r.to)),
      h("span", "n", replies.length ? `답 ${replies.length}` : "전달됨"), last ? pill(last.kind) : null, h("span", "go", "›"));
    b.onclick = () => go({ type: "lead", name: r.to });
    out.push(b);
  }
  return out.length ? h("div", "threads", ...out) : null;
}

function leadView(D, name) {
  const L = D.leaders.get(name) ?? { name, recs: [], open: null };
  const items = [];
  for (const r of L.recs) {
    if (r.kind === "answered") { items.push({ at: r.at, node: () => h("div", "sys", "✓ 답을 받았습니다") }); continue; }
    const isOpen = L.open === r;
    items.push({ at: r.at, by: name, node: (hd) => msgRow({ who: name, label: short(name), at: r.at, kind: r.kind, title: r.title, body: r.body,
      extra: h("div", "", r.link && !String(r.body ?? "").includes(r.link) ? inline(h("div", "link"), r.link) : null, isOpen ? decisionBox(L, r) : null) }, hd) });
  }
  // the person's channel messages that were handed to this leader
  for (const hub of D.hubs.values()) {
    const fw = new Set(hub.filter((r) => r.kind === "fwd" && r.to === name).map((r) => r.pid));
    if (fw.size) for (const r of hub) if (r.kind === "me" && !r.hc && fw.has(r.pid)) items.push({ at: r.at, by: "me", node: (hd) => mineRow({ text: r.body, at: r.at, from: "채널에서" }, hd) });
  }
  for (const m of S.mine.filter((x) => x.key === `ag:${name}`)) items.push({ at: m.at, by: "me", node: (hd) => mineRow(m, hd) });
  const tl = h("div", "tl", ...timeline(items));
  if (!items.length) tl.append(h("div", "empty", "아직 보고가 없습니다"));
  return h("div", "conv", tl);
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
async function copyLink(btn) {
  const p = load(K.pair, null); if (!p) return;
  const link = `${location.origin}${location.pathname}#r=${p.r}&k=${p.k}`;
  try { await navigator.clipboard.writeText(link); btn.textContent = "복사됨 ✓"; toast("복사했습니다. 다른 사람에게 보내지 마세요"); }
  catch { prompt("이 링크를 복사하세요 (다른 사람에게 보내지 마세요)", link); }
}

// ---- menu sheet -------------------------------------------------------------------------------------------------------------
$("menu").onclick = () => {
  const sh = h("div", "sheet", h("div", "grab")), bg = h("div", "sheet-bg", sh);
  bg.onclick = (e) => { if (e.target === bg) bg.remove(); };
  const item = (label, fn, cls = "") => { const b = h("button", "item " + cls, label); b.onclick = () => { bg.remove(); fn(); }; return b; };
  if (!standalone()) sh.append(installCard(true));
  sh.append(
    item("🔄 대화 다시 받기", () => { S.recs = []; S.keys.clear(); save(K.recs, []); requestSync(0); render(); }),
    item("🔗 연결 링크 복사 (다른 기기·홈 화면 앱용)", () => copyLink(h("button"))),
    item("🧹 이 기기에서 연결 지우기", () => { if (confirm("이 폰에 저장된 연결 정보와 대화를 지웁니다")) { for (const k of Object.values(K)) localStorage.removeItem(k); location.replace(location.pathname); } }, "bad"),
  );
  document.body.append(bg);
};

// ---- navigation -------------------------------------------------------------------------------------------------------------
const viewKey = (v) => (v.type === "chan" ? `ch:${v.id}` : v.type === "lead" ? `ag:${v.name}` : "");
function go(v, push = true) {
  const k = viewKey(S.view);
  if (k) { S.draft[k] = text.value; markSeen(k); }
  S.view = v;
  if (push) history.pushState(v, "");
  S.files = [];
  text.value = S.draft[viewKey(v)] ?? ""; grow();
  render(true);
  if (v.type !== "home") markSeen(viewKey(v));
}
addEventListener("popstate", (e) => go(e.state?.type ? e.state : { type: "home" }, false));
$("back").onclick = () => (history.state?.type && history.state.type !== "home" ? history.back() : go({ type: "home" }, false));

let raf = 0, jumpNext = false;
function render(jump = false) {
  jumpNext ||= jump;
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const j = jumpNext; jumpNext = false;
    const D = derive(), v = S.view, main = $("main");
    header(D);
    const stick = j || main.scrollHeight - main.scrollTop - main.clientHeight < 120, prevTop = main.scrollTop;
    main.replaceChildren(v.type === "home" ? homeView(D) : v.type === "chan" ? chanView(D, v.id) : leadView(D, v.name));
    $("composer").hidden = v.type === "home";
    if (v.type === "home") { if (j) main.scrollTop = 0; else main.scrollTop = prevTop; return; }
    text.placeholder = v.type === "chan" ? `#${D.channels.get(v.id)?.name ?? v.id}에 메시지` : "답장 보내기";
    grow(); renderTray(); updateSend();
    main.scrollTop = stick ? main.scrollHeight : prevTop;
    markSeenSoon();
  });
}
let seenT = null;
function markSeenSoon() { clearTimeout(seenT); seenT = setTimeout(() => { if (S.view.type !== "home" && document.visibilityState === "visible") markSeen(viewKey(S.view)); }, 800); }

// ---- composer and attachments -----------------------------------------------------------------------------------------------
const text = $("text");
function grow() { if ($("composer").hidden) return; text.style.height = "auto"; text.style.height = Math.min(text.scrollHeight + 2, 140) + "px"; }
text.addEventListener("input", () => { grow(); updateSend(); });
function updateSend() { $("send").disabled = !(S.linked && S.desk) || (!text.value.trim() && !S.files.length); }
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
  const v = S.view; if (v.type === "home") return;
  const target = v.type === "chan" ? { hub: derive().channels.get(v.id)?.hub ?? v.id, key: `ch:${v.id}` } : { agent: v.name, key: `ag:${v.name}` };
  send(target, text.value, S.files.splice(0));
};
text.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("form").requestSubmit(); });
const sendText = (target, t) => send({ ...target, key: `ag:${target.agent}` }, t, []);

async function send(target, raw, files) {
  const t = String(raw ?? "").trim();
  if (!t && !files.length) return;
  if (!(S.linked && S.desk)) { toast("데스크톱이 연결돼 있지 않습니다"); S.files = files; renderTray(); return; }
  const thumbs = await Promise.all(files.map((x) => (x.url ? thumbOf(x.url) : null)));
  const m = { id: randomId(6), key: target.key, text: t, at: Date.now(), status: files.length ? "올리는 중" : "보내는 중", files: files.map((x, i) => ({ name: x.f.name, image: Boolean(x.url), ...(thumbs[i] ? { thumb: thumbs[i] } : {}) })) };
  S.mine.push(m);
  if (target.key === viewKey(S.view)) { text.value = ""; grow(); }
  delete S.draft[target.key];
  render(true);
  try {
    const fids = [];
    for (let i = 0; i < files.length; i++) {
      fids.push(await upload(files[i].f, (p) => { m.status = `올리는 중 ${files.length > 1 ? `${i + 1}/${files.length} ` : ""}${Math.round(p * 100)}%`; render(); }));
    }
    m.status = "보내는 중"; render();
    const res = await request({ t: "reply", id: m.id, ...(target.hub ? { hub: target.hub } : { agent: target.agent }), text: t, files: fids }, "ack", m.id, 300000); // the desk may try hc up to 3 times (90 s each)
    m.status = res.ok ? "전달됨" : `실패: ${res.msg}`; m.failed = !res.ok;
  } catch (e) { m.status = `실패: ${e.message}`; m.failed = true; }
  finally { for (const x of files) if (x.url) URL.revokeObjectURL(x.url); }
  persistSoon(); render();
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
async function upload(f, progress) {
  const { name, mime, buf } = await prepare(f);
  if (buf.length > 20 * 1024 * 1024) throw new Error(`${name}: 20MB보다 큽니다`);
  const fid = randomId(9), n = Math.max(1, Math.ceil(buf.length / CHUNK));
  const done = waitFor("fileack", fid, 120000);
  try {
    for (let i = 0; i < n; i++) {
      while (ws?.readyState === 1 && ws.bufferedAmount > 512 * 1024) await new Promise((r) => setTimeout(r, 60));
      await post({ t: "file", fid, name, mime, i, n, data: b64(buf.subarray(i * CHUNK, (i + 1) * CHUNK)) });
      progress((i + 1) / n);
    }
  } catch (e) { done.catch(() => {}); post({ t: "filedrop", fid }).catch(() => {}); throw e; }
  const res = await done.catch((e) => { post({ t: "filedrop", fid }).catch(() => {}); throw e; });
  if (!res.ok) throw new Error(`${name}: ${res.msg}`);
  return fid;
}

// ---- connection -------------------------------------------------------------------------------------------------------------
let ch = null, ws = null, tries = 0, chain = Promise.resolve();
const waiters = new Map(); // "<t>:<id>" -> resolve
function waitFor(t, id, ms_) {
  return new Promise((resolve, reject) => {
    const k = `${t}:${id}`;
    const timer = setTimeout(() => { waiters.delete(k); reject(new Error("응답 없음")); }, ms_);
    waiters.set(k, (m) => { clearTimeout(timer); waiters.delete(k); resolve(m); });
  });
}
function request(m, t, id, ms_) { const p = waitFor(t, id, ms_); post(m).catch(() => {}); return p; }
// One frame at a time, in order: the desk refuses a frame whose counter is not higher than the last one it saw.
function post(m) {
  const p = chain.then(async () => { if (ws?.readyState !== 1) throw new Error("연결이 끊겼습니다"); const f = await ch.seal(m); ws.send(f); });
  chain = p.catch(() => {});
  return p;
}
function requestSync(since) { if (S.linked && S.desk) post({ t: "sync", since }).catch(() => {}); }
const lastTs = () => (S.recs.length ? S.recs.at(-1).at - 60e3 : 0);

function onDesk(m) {
  if (m?.t === "rec") { if (addRecs([m])) render(); }
  else if (m?.t === "recs") { if (addRecs(Array.isArray(m.list) ? m.list : [])) render(); }
  else if (m?.t === "meta") {
    S.meta = { channels: Array.isArray(m.channels) ? m.channels : [], roster: m.roster && typeof m.roster === "object" ? m.roster : {},
      names: m.names && typeof m.names === "object" ? Object.fromEntries(Object.entries(m.names).filter(([, v]) => typeof v === "string").map(([k, v]) => [k, v.slice(0, 40)])) : {} };
    save(K.meta, S.meta); render();
  } else if (m?.t === "ack" || m?.t === "fileack") waiters.get(`${m.t}:${m.t === "ack" ? m.id : m.fid}`)?.(m);
}
async function start(p) {
  ch = new Channel(await importKey(p.k), "phone");
  const connect = () => {
    if (ws && ws.readyState <= 1) return;
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/${p.r}?role=phone`);
    const me = ws;
    ws.onopen = () => { tries = 0; S.linked = true; render(); };
    ws.onclose = () => { if (ws !== me) return; S.linked = false; S.desk = false; render(); setTimeout(connect, Math.min(15000, 1000 * 2 ** Math.min(tries++, 4))); };
    ws.onerror = () => {};
    ws.onmessage = async (ev) => {
      if (typeof ev.data !== "string") return;
      try {
        const c = JSON.parse(ev.data);
        if (c.type === "presence") { const was = S.desk; S.desk = Boolean(c.desk); if (S.desk && !was) requestSync(lastTs()); render(); return; }
      } catch { return; }
      let m; try { m = await ch.open(ev.data); } catch { return; } // wrong key, wrong direction or duplicate: ignored
      onDesk(m);
    };
  };
  connect();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (!ws || ws.readyState > 1) { tries = 0; connect(); } else requestSync(lastTs());
    render();
  });
}

let toastT = null;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3500); }

// The on-screen keyboard shrinks the visual viewport: size the page to it so the composer stays above the keyboard.
if (window.visualViewport) {
  const fit = () => { document.documentElement.style.setProperty("--vh", `${visualViewport.height}px`); window.scrollTo(0, 0); if (S.view.type !== "home" && document.activeElement === text) $("main").scrollTop = $("main").scrollHeight; };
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
function pairing() {
  const fromHash = location.hash ? parsePair(location.hash) : null;
  if (fromHash) {
    save(K.pair, fromHash);
    if (!isIOS || standalone()) history.replaceState(null, "", location.pathname + location.search);
  }
  const o = load(K.pair, null);
  return o && ROOM_RE.test(o.r) && KEY_RE.test(o.k) ? o : null;
}
function unpaired() {
  $("composer").hidden = true; $("conn").hidden = true; $("menu").hidden = true;
  const input = h("input", "paste"); input.placeholder = "https://…/#r=…&k=…"; input.autocomplete = "off";
  const tryIt = (s) => { const p = parsePair(s); if (!p) { toast("올바른 연결 링크가 아닙니다"); return; } save(K.pair, p); location.replace(location.pathname); };
  const ok = h("button", "primary", "연결"); ok.onclick = () => tryIt(input.value);
  const clip = h("button", "primary", "📋 클립보드에서 붙여넣기");
  clip.onclick = async () => { try { tryIt(await navigator.clipboard.readText()); } catch { toast("붙여넣기가 막혔습니다. 아래 칸에 직접 붙여넣어 주세요"); } };
  const logo = h("img", "logo"); logo.src = "icon-192.png"; logo.alt = "";
  $("main").replaceChildren(h("div", "pair", logo, h("h2", "", "데스크톱과 연결하기"),
    h("p", "", "데스크톱에서 만든 연결 링크를 이 폰에서 열거나, 복사한 뒤 아래에 붙여넣으세요."),
    clip, h("div", "or", "또는"), input, ok,
    h("p", "mut", "링크에는 암호 키가 들어 있습니다. 다른 사람에게 보내지 마세요.")));
}

const P = pairing();
if (!P) unpaired();
else { history.replaceState({ type: "home" }, "", location.href); render(true); start(P); }
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
