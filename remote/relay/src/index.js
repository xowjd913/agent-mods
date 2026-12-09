// Cloudflare Worker + one Durable Object per room (WebSocket Hibernation API). Static files (the PWA) come from `assets`.
// Only ciphertext passes through; the key lives in the pairing link and never reaches this code.
import { Room, ROOM_RE, presence } from "./room.js";

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = /^\/ws\/([^/]+)$/.exec(url.pathname);
    if (!m) return new Response("not found", { status: 404 });
    if (req.headers.get("Upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
    const role = url.searchParams.get("role");
    if (!ROOM_RE.test(m[1]) || (role !== "desk" && role !== "phone")) return new Response("bad request", { status: 400 });
    return env.ROOM.get(env.ROOM.idFromName(m[1])).fetch(req);
  },
};

export class RoomDO {
  constructor(state) {
    this.state = state;
    this.room = new Room(state.storage);
  }
  socks(role) { return this.state.getWebSockets(role); }
  async fetch(req) {
    const role = new URL(req.url).searchParams.get("role");
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    if (role === "desk") for (const old of this.socks("desk")) { try { old.close(1000, "replaced"); } catch {} } // one desk per room
    this.state.acceptWebSocket(server, [role]);
    if (role === "desk") this.tell("phone", presence(true));
    else {
      server.send(presence(this.socks("desk").length > 0));
      for (const f of await this.room.history()) server.send(f); // ciphertext of the last desk records
    }
    return new Response(null, { status: 101, webSocket: client });
  }
  tell(role, text) { for (const ws of this.socks(role)) { try { ws.send(text); } catch {} } }
  async webSocketMessage(ws, msg) {
    const role = this.state.getTags(ws)[0];
    const { to } = await this.room.route(role, msg);
    if (to) this.tell(to, msg);
  }
  async webSocketClose(ws) { this.gone(ws); }
  async webSocketError(ws) { this.gone(ws); }
  gone(ws) {
    if (this.state.getTags(ws)[0] === "desk" && this.socks("desk").filter((s) => s !== ws).length === 0) this.tell("phone", presence(false));
  }
}
