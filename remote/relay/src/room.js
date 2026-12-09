// Pure relay logic (no Cloudflare APIs): what to do with a frame from a role, and the history of desk frames.
// The relay never decrypts anything. A frame is an envelope {iv, ct, b?}; only the envelope shape is checked.
export const MAX_FRAME = 256 * 1024;
export const ROOM_RE = /^[A-Za-z0-9_-]{22}$/;

export function parseEnvelope(text) {
  if (typeof text !== "string" || text.length > MAX_FRAME) return null;
  try {
    const f = JSON.parse(text);
    return f && typeof f.iv === "string" && typeof f.ct === "string" ? f : null;
  } catch { return null; }
}

// storage: { get(key), put(key, value), delete(keys[]), list({prefix}) -> Map } (Durable Object storage shape).
export class Room {
  constructor(storage, max = 200) { this.storage = storage; this.max = max; }
  // -> { to: "phone" | "desk" | null }: the role the frame is forwarded to. A desk frame flagged b:1 also goes to the history.
  async route(role, text) {
    const f = parseEnvelope(text);
    if (!f || (role !== "desk" && role !== "phone")) return { to: null };
    if (role === "desk" && f.b === 1) await this.remember(text);
    return { to: role === "desk" ? "phone" : "desk" };
  }
  // Storage writes stay low (Workers Free: 100k rows/day): the counter lives in memory (read once from the newest key), so a buffered frame costs one put
  // plus one delete of the frame that fell out of the last `max`.
  async remember(text) {
    if (this.seq === undefined) {
      const newest = [...(await this.storage.list({ prefix: "h:", reverse: true, limit: 1 })).keys()][0];
      this.seq = newest ? Number(newest.slice(2)) : 0;
    }
    const key = (n) => `h:${String(n).padStart(12, "0")}`;
    const seq = ++this.seq;
    await this.storage.put(key(seq), text);
    if (seq > this.max) await this.storage.delete(key(seq - this.max));
  }
  async history() { return [...(await this.storage.list({ prefix: "h:" })).values()]; }
}
export const presence = (desk) => JSON.stringify({ type: "presence", desk: Boolean(desk) });
