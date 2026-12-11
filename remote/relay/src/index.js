// Cloudflare Worker + one Durable Object per room (WebSocket Hibernation API). Static files (the PWA) come from `assets`, which answers first:
// this code only sees the misses (/ws/<room>, /vapid, /.well-known/assetlinks.json). Only ciphertext passes through; the key lives in the pairing link and never reaches this code.
// Env (secrets): ANDROID_APP (see assetLinks in room.js), VAPID_PUBLIC (65-byte P-256 point, base64url), VAPID_PRIVATE_JWK (JSON P-256 JWK), VAPID_SUBJECT (optional mailto:/https: URL).
import { Room, ROOM_RE, presence, importVapidKey, vapidJwt, pushInit, encryptPush, assetLinks } from "./room.js";

const ALARM_MS = 30000, STALE_MS = 75000, PUSH_WINDOW_MS = 60000, PUSH_MAX = 8;
const att = (ws) => { try { return ws.deserializeAttachment() ?? {}; } catch { return {}; } };

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/.well-known/assetlinks.json") { const a = assetLinks(env.ANDROID_APP); return a ? Response.json(a, { headers: { "cache-control": "max-age=300" } }) : new Response("not found", { status: 404 }); }
    if (url.pathname === "/vapid") return env.VAPID_PUBLIC ? Response.json({ key: env.VAPID_PUBLIC }, { headers: { "cache-control": "no-store" } }) : new Response("not found", { status: 404 });
    const m = /^\/ws\/([^/]+)$/.exec(url.pathname);
    if (!m) return new Response("not found", { status: 404 });
    if (req.headers.get("Upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
    const role = url.searchParams.get("role");
    if (!ROOM_RE.test(m[1]) || (role !== "desk" && role !== "phone")) return new Response("bad request", { status: 400 });
    return env.ROOM.get(env.ROOM.idFromName(m[1])).fetch(req);
  },
};

// Desk liveness: the bridge (and the phone) send "ping" every 25 s and the runtime answers "pong" without waking this object; the time of the
// last answer per socket is what an alarm checks. A desk socket's attachment: {at: ms of its connect or last frame, host, done?: no longer counted}.
export class RoomDO {
  constructor(state, env) {
    this.state = state; this.env = env ?? {}; this.room = new Room(state.storage); this.pushed = []; this.lost = new WeakSet();
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }
  socks(role) { return this.state.getWebSockets(role); }
  desks() { return this.socks("desk").filter((s) => !this.lost.has(s) && !att(s).done); }
  seen(ws) { return Math.max(this.state.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0, att(ws).at ?? 0) || null; }
  async lastSeen() { return (this.pres ??= (await this.state.storage.get("pres")) ?? { seen: null, why: null }); }
  async fetch(req) {
    const url = new URL(req.url), role = url.searchParams.get("role");
    if (role === "desk" && !(await this.room.deskAuth(url.searchParams.get("t")))) return new Response("forbidden", { status: 403 });
    if (role === "phone") { const d = this.desks()[0]; if (d) await this.stale(d); }
    const [client, server] = Object.values(new WebSocketPair());
    if (role === "desk") for (const old of this.desks()) { this.lost.add(old); try { old.serializeAttachment({ ...att(old), done: true }); old.close(1000, "replaced"); } catch {} } // one desk per room
    this.state.acceptWebSocket(server, [role]);
    const now = Date.now();
    if (role === "desk") {
      server.serializeAttachment({ at: now, host: url.host, room: /^\/ws\/([^/]+)$/.exec(url.pathname)?.[1] });
      this.tell("phone", presence(true, now));
      await this.state.storage.setAlarm(now + ALARM_MS);
    } else {
      const d = this.desks()[0];
      if (d) server.send(presence(true, this.seen(d)));
      else { const p = await this.lastSeen(); server.send(presence(false, p.seen, p.why)); }
      for (const f of await this.room.history()) server.send(f); // ciphertext of the last desk records
      if (d && (await this.state.storage.getAlarm()) == null) await this.state.storage.setAlarm(now + ALARM_MS);
    }
    return new Response(null, { status: 101, webSocket: client });
  }
  tell(role, text) { for (const ws of this.socks(role)) { try { ws.send(text); } catch {} } }
  async webSocketMessage(ws, msg) {
    if (typeof msg !== "string") return;
    const role = this.state.getTags(ws)[0];
    if (role === "desk") { const a = att(ws), now = Date.now(); if (!a.done && now - (a.at ?? 0) > 20000) try { ws.serializeAttachment({ ...a, at: now }); } catch {} } // any desk frame shows it is alive (not a storage write)
    const r = await this.room.route(role, msg);
    if (r.ctl === "wipe") { try { ws.serializeAttachment({ ...att(ws), moving: true }); } catch {} return; } // pair on the Mac: this room is being left for a new one
    if (r.ctl === "bye") { await this.lose(ws, "stop"); try { ws.close(1000, "bye"); } catch {} return; }
    if (r.to) this.tell(r.to, msg);
    if (r.notify) this.notify(att(ws), r.note); // after forwarding, not awaited
  }
  async webSocketClose(ws) { if (this.state.getTags(ws)[0] === "desk") await this.lose(ws, "lost"); try { ws.close(1000); } catch {} }
  async webSocketError(ws) { if (this.state.getTags(ws)[0] === "desk") await this.lose(ws, "lost"); }
  // A desk socket stops counting (once). If no other desk is left, phones are told and {seen, why} is kept for phones that come later (one write).
  async lose(ws, why) {
    if (this.lost.has(ws) || att(ws).done) return;
    this.lost.add(ws);
    try { ws.serializeAttachment({ ...att(ws), done: true }); } catch {}
    if (att(ws).moving) why = "moved";
    if (this.desks().length) return;
    this.pres = { seen: why !== "lost" ? Date.now() : this.seen(ws), why };
    this.tell("phone", presence(false, this.pres.seen, why));
    await this.state.storage.put("pres", this.pres);
  }
  // A desk that has not answered a ping for 75 s (a sleeping Mac, a dead network) is closed and reported lost.
  async stale(d, now = Date.now()) {
    if (now - (this.seen(d) ?? now) <= STALE_MS) return false;
    const p = this.lose(d, "lost");
    try { d.close(4000, "stale"); } catch {}
    await p;
    return true;
  }
  // Re-armed only while a phone is connected (setAlarm is a storage write); a phone that connects later checks the desk itself and re-arms.
  async alarm() {
    const d = this.desks()[0];
    if (!d || (await this.stale(d))) return;
    if (this.socks("phone").length) await this.state.storage.setAlarm(Date.now() + ALARM_MS);
  }
  // At most PUSH_MAX push rounds a minute per room (in memory). A push carries {r: room, p: the sealed preview} when the frame had one and the
  // subscription gave its keys; the phone opens p with the pairing key and shows who and what. Otherwise it is empty: a generic notification.
  notify(a, note) {
    const e = this.env, now = Date.now(), sub = e.VAPID_SUBJECT || (a.host ? `https://${a.host}` : "");
    this.pushed = this.pushed.filter((t) => now - t < PUSH_WINDOW_MS);
    if (!e.VAPID_PUBLIC || !e.VAPID_PRIVATE_JWK || !sub || this.pushed.length >= PUSH_MAX) return;
    this.pushed.push(now);
    const p = this.pushAll(sub, note ? JSON.stringify({ ...(a.room ? { r: a.room } : {}), p: note }) : null).catch(() => {});
    this.state.waitUntil?.(p);
  }
  async pushAll(sub, payload) {
    const subs = await this.room.subs();
    if (!subs.length) return;
    this.vkey ??= await importVapidKey(this.env.VAPID_PRIVATE_JWK);
    await Promise.all(subs.map(async ([k, s]) => {
      try {
        const body = payload && s.keys ? await encryptPush(payload, s.keys).catch(() => null) : null;
        const r = await fetch(s.endpoint, pushInit(await vapidJwt(this.vkey, s.endpoint, sub), this.env.VAPID_PUBLIC, body));
        try { await r.body?.cancel(); } catch {}
        if (r.status === 404 || r.status === 410) await this.state.storage.delete(k); // the subscription is gone
      } catch {}
    }));
  }
}
