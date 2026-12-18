// Service worker: caches the app shell so the page opens offline (Add to Home Screen), and shows report notifications.
// WebSockets and the relay's /vapid answer are never cached.
const CACHE = "herdr-remote-v84";
const SHELL = ["./", "index.html", "app.js", "crypto.js", "chat.js", "sched.js", "style.css", "manifest.json", "icon.svg", "icon-180.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "badge-96.png", "vendor/xterm.js", "vendor/xterm.css"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()).then(() => self.clients.matchAll({ type: "window", includeUncontrolled: true })).then((all) => all.forEach((c) => c.postMessage({ t: "sw", v: CACHE })))); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/ws/") || u.pathname === "/vapid") return;
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then((r) => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); } return r; }).catch(() => caches.match(e.request)));
});
// A push's payload is {r: room, p: a preview the bridge sealed with the pairing key (crypto.js sealNote)}: the relay could not read it. The page keeps
// its pairing keys in IndexedDB (herdr-push / kv / "pairs" = [{r, k}]) for this. No payload, no key that opens it: the generic text.
// Always show a notification: iOS revokes push for silent ones.
const te = new TextEncoder(), td = new TextDecoder();
const b64 = (s) => { s = String(s).replace(/-/g, "+").replace(/_/g, "/"); s += "=".repeat((4 - (s.length % 4)) % 4); return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
const pairs = () => new Promise((ok) => {
  const q = indexedDB.open("herdr-push", 1);
  q.onupgradeneeded = () => q.result.createObjectStore("kv");
  q.onerror = () => ok([]);
  q.onsuccess = () => { try { const g = q.result.transaction("kv").objectStore("kv").get("pairs"); g.onsuccess = () => ok(Array.isArray(g.result) ? g.result : []); g.onerror = () => ok([]); } catch { ok([]); } };
});
async function openPush(text) {
  const o = JSON.parse(text), f = JSON.parse(o.p), all = await pairs();
  for (const p of [...all.filter((x) => x.r === o.r), ...all.filter((x) => x.r !== o.r)]) { // the named room first; an older relay names none
    try {
      const key = await crypto.subtle.importKey("raw", b64(p.k), "AES-GCM", false, ["decrypt"]);
      return { r: p.r, n: JSON.parse(td.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(f.iv), additionalData: te.encode("desk-note") }, key, b64(f.ct)))) };
    } catch {}
  }
  return null;
}
const VIEW = (v) => (v?.type === "lead" && typeof v.name === "string" && v.name ? { type: "lead", name: v.name.slice(0, 64) } : v?.type === "chan" && typeof v.id === "string" && v.id ? { type: "chan", id: v.id.slice(0, 64) } : null);
// Notifications of desk r whose conversation was read since they came (rd {<leader>: ms}) are closed; one without a time counts as old.
async function closeRead(r, rd) {
  for (const n of await self.registration.getNotifications()) {
    const d = n.data, at = Number(d?.ts) || n.timestamp || 0, v = d?.go?.type === "lead" ? Number(rd[d.go.name]) : NaN;
    if (d?.r === r && Number.isFinite(v) && v >= at) n.close();
  }
}
self.addEventListener("message", (e) => { const m = e.data; if (m?.t === "read" && typeof m.r === "string" && m.rd && typeof m.rd === "object") e.waitUntil(closeRead(m.r, m.rd).catch(() => {})); });
self.addEventListener("push", (e) => {
  e.waitUntil((async () => {
    let x = null;
    try { if (e.data) x = await openPush(e.data.text()); } catch {}
    const n = x?.n, go = VIEW(n?.go);
    const opts = { body: n ? String(n.b ?? "").slice(0, 200) : "확인이 필요한 보고가 있습니다", tag: go ? `herdr:${x.r}:${go.type}:${go.name ?? go.id}` : "herdr-report", renotify: true, icon: "icon-192.png", badge: "badge-96.png", data: x ? { r: x.r, go } : null };
    if (Number.isFinite(n?.ts)) { opts.timestamp = n.ts; if (opts.data) opts.data.ts = n.ts; }
    if (x && n?.rd && typeof n.rd === "object") await closeRead(x.r, n.rd).catch(() => {});
    return self.registration.showNotification(typeof n?.t === "string" && n.t ? n.t.slice(0, 80) : "Herdr", opts);
  })());
});
// Tapped: the open app is brought up and told which desktop and conversation to show (app.js openFrom); else the app opens with them in #go=.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const d = e.notification.data;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (list) => {
    const c = list.find((x) => "focus" in x);
    if (c) { await c.focus().catch(() => {}); if (d) c.postMessage({ t: "open", ...d }); return; }
    const u = new URL("./", self.registration.scope);
    if (d) u.hash = `go=${encodeURIComponent(JSON.stringify(d))}`;
    return self.clients.openWindow(u.href);
  }));
});
