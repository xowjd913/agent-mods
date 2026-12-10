// Service worker: caches the app shell so the page opens offline (Add to Home Screen), and shows report notifications.
// WebSockets and the relay's /vapid answer are never cached.
const CACHE = "herdr-remote-v45";
const SHELL = ["./", "index.html", "app.js", "crypto.js", "chat.js", "style.css", "manifest.json", "icon.svg", "icon-180.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "badge-96.png"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/ws/") || u.pathname === "/vapid") return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); } return r; }).catch(() => caches.match(e.request)));
});
// The relay's push has no payload (it cannot read the reports). Always show a notification: iOS revokes push for silent ones.
self.addEventListener("push", (e) => {
  e.waitUntil(self.registration.showNotification("Herdr", { body: "확인이 필요한 보고가 있습니다", tag: "herdr-report", renotify: true, icon: "icon-192.png", badge: "badge-96.png" }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const c = list.find((x) => "focus" in x);
    return c ? c.focus() : self.clients.openWindow(new URL("./", self.registration.scope).href);
  }));
});
