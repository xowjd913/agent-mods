// Phone side: reads the pairing link, connects to the relay, decrypts records, shows threads by agent and sends replies.
import { Channel, importKey, randomId, ROOM_RE, KEY_RE } from "./crypto.js";

const $ = (id) => document.getElementById(id);
const STORE = "herdr-remote";
const KIND = { start: "시작", done: "완료", decision: "결정 필요", verify: "확인 필요", stop: "중단", resume: "재개", answered: "답변됨", other: "알림", say: "말", me: "나" };
const ASK = new Set(["decision", "verify"]);

// 1. pairing link: #r=<room>&k=<key> -> localStorage, then the hash is removed from the address bar
function pairing() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (ROOM_RE.test(h.get("r") ?? "") && KEY_RE.test(h.get("k") ?? "")) {
    localStorage.setItem(STORE, JSON.stringify({ r: h.get("r"), k: h.get("k") }));
    history.replaceState(null, "", location.pathname + location.search);
  }
  try { const o = JSON.parse(localStorage.getItem(STORE)); return ROOM_RE.test(o?.r) && KEY_RE.test(o?.k) ? o : null; } catch { return null; }
}

const threads = new Map(); // agent -> { agent, recs: [], seen: Set, unread, last }
let open = null, deskOnline = false, linked = false, ch = null, ws = null, tries = 0;

const ms = (ts) => { const t = Date.parse(ts); return Number.isNaN(t) ? 0 : t; };
const when = (t) => { if (!t) return ""; const d = new Date(t), now = new Date(); return d.toDateString() === now.toDateString() ? d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" }) + " " + d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }); };
const label = (agent) => (agent.startsWith("po:") ? `중재자 (${agent.slice(3)})` : agent.replace(/^lead-/, ""));

function addRec({ agent, rec }) {
  if (typeof agent !== "string" || !rec || typeof rec !== "object") return;
  let t = threads.get(agent);
  if (!t) threads.set(agent, (t = { agent, recs: [], seen: new Set(), unread: 0 }));
  const key = `${rec.ts}|${rec.kind}|${rec.title ?? ""}|${(rec.body ?? "").length}`;
  if (t.seen.has(key)) return;
  t.seen.add(key);
  t.recs.push({ ...rec, at: ms(rec.ts) });
  t.recs.sort((a, b) => a.at - b.at);
  if (open !== agent && rec.kind !== "answered" && rec.kind !== "me") t.unread++;
}

// 2. rendering (textContent only: report text is never interpreted as HTML)
function linkify(el, text) {
  for (const part of text.split(/(https?:\/\/[^\s<>)]+)/g)) {
    if (/^https?:\/\//.test(part)) { const a = document.createElement("a"); a.href = part; a.textContent = part; a.target = "_blank"; a.rel = "noopener noreferrer"; el.append(a); }
    else el.append(part);
  }
}
function bubble(r) {
  const d = document.createElement("div");
  const mine = r.kind === "me" && r.local;
  d.className = "msg" + (mine || r.kind === "me" ? " me" : "") + (ASK.has(r.kind) ? " ask" : "") + (r.failed ? " fail" : "");
  const m = document.createElement("span"); m.className = "meta";
  const b = document.createElement("b"); b.textContent = r.local ? "나" : KIND[r.kind] ?? r.kind;
  m.append(b, ` · ${when(r.at)}${r.status ? " · " + r.status : ""}`);
  d.append(m);
  if (r.title && r.kind !== "say") { const t = document.createElement("div"); t.style.fontWeight = "600"; t.textContent = r.title; d.append(t); }
  const body = document.createElement("div"); linkify(body, r.body ?? ""); d.append(body);
  if (r.link) { const l = document.createElement("div"); linkify(l, r.link); d.append(l); }
  return d;
}
function render() {
  const state = $("state");
  state.textContent = !linked ? "서버 연결 중" : deskOnline ? "데스크톱 연결됨" : "데스크톱 꺼짐";
  state.className = "pill " + (linked && deskOnline ? "on" : "off");
  $("send").disabled = !(linked && deskOnline);
  const list = $("list");
  if (open) {
    const t = threads.get(open);
    $("title").textContent = label(open);
    const box = $("msgs"), stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.replaceChildren(...(t?.recs ?? []).map(bubble));
    if (stick) box.scrollTop = box.scrollHeight;
    return;
  }
  $("title").textContent = "Herdr 원격";
  const rows = [...threads.values()].sort((a, b) => (b.recs.at(-1)?.at ?? 0) - (a.recs.at(-1)?.at ?? 0)).map((t) => {
    const last = t.recs.at(-1), row = document.createElement("button"); row.className = "row";
    const col = document.createElement("div"); col.className = "col";
    const n = document.createElement("div"); n.className = "name"; n.textContent = label(t.agent);
    const l = document.createElement("div"); l.className = "last"; l.textContent = `${KIND[last?.kind] ?? ""} ${last?.title || last?.body || ""}`.replace(/\s+/g, " ").trim();
    col.append(n, l); row.append(col);
    if (t.unread) { const bd = document.createElement("span"); bd.className = "badge"; bd.textContent = t.unread; row.append(bd); }
    row.onclick = () => show(t.agent);
    return row;
  });
  if (rows.length) list.replaceChildren(...rows);
  else { const e = document.createElement("p"); e.className = "empty"; e.textContent = deskOnline ? "아직 보고가 없습니다" : "데스크톱이 연결되면 보고가 여기에 나타납니다"; list.replaceChildren(e); }
}
function show(agent) {
  open = agent; const t = threads.get(agent); if (t) t.unread = 0;
  $("list").hidden = agent !== null; $("thread").hidden = agent === null; $("back").hidden = agent === null;
  if (agent) history.pushState({ agent }, "");
  render();
  if (agent) { const b = $("msgs"); b.scrollTop = b.scrollHeight; }
}
$("back").onclick = () => history.back();
addEventListener("popstate", () => { open = null; $("list").hidden = false; $("thread").hidden = true; $("back").hidden = true; render(); });

// 3. replies
$("form").onsubmit = async (e) => {
  e.preventDefault();
  const text = $("text").value.trim();
  if (!text || !open || !ch || ws?.readyState !== 1) return;
  const id = randomId(6), t = threads.get(open);
  const local = { kind: "me", local: true, body: text, at: Date.now(), ts: new Date().toISOString(), status: "전송 중", id };
  t.recs.push(local); t.seen.add(`local|${id}`);
  $("text").value = "";
  ws.send(await ch.seal({ t: "reply", id, agent: open, text }));
  setTimeout(() => { if (local.status === "전송 중") { local.status = "응답 없음"; local.failed = true; render(); } }, 20000);
  render();
};
function ack({ id, ok, msg }) {
  for (const t of threads.values()) for (const r of t.recs) if (r.id === id) { r.status = ok ? "전달됨" : `실패: ${msg}`; r.failed = !ok; }
}

// 4. connection
async function start(p) {
  ch = new Channel(await importKey(p.k), "phone");
  const connect = () => {
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/${p.r}?role=phone`);
    ws.onopen = () => { tries = 0; linked = true; render(); };
    ws.onclose = () => { linked = false; deskOnline = false; render(); setTimeout(connect, Math.min(15000, 1000 * 2 ** Math.min(tries++, 4))); };
    ws.onerror = () => {};
    ws.onmessage = async (ev) => {
      if (typeof ev.data !== "string") return;
      try {
        const c = JSON.parse(ev.data);
        if (c.type === "presence") { deskOnline = Boolean(c.desk); return render(); }
      } catch { return; }
      let m; try { m = await ch.open(ev.data); } catch { return; } // wrong key, wrong direction or duplicate: ignored
      if (m?.t === "rec") addRec(m); else if (m?.t === "ack") ack(m);
      render();
    };
  };
  connect();
}

const p = pairing();
if (!p) { $("unpaired").hidden = false; $("list").hidden = true; $("state").hidden = true; }
else { render(); start(p); }
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
