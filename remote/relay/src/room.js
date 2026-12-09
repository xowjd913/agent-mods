// Pure relay logic (no Cloudflare APIs, only WebCrypto): what to do with a frame from a role, the history of desk frames, the desk token,
// push subscriptions and the VAPID JWT. The relay never decrypts anything. A frame is an envelope {iv, ct, b?, n?}; only its shape is checked.
// Besides envelopes a few plaintext controls exist (they carry no content): desk {"type":"wipe"} | {"type":"bye"},
// phone {"type":"push-sub","sub":{endpoint,...}} | {"type":"push-unsub","endpoint"}.
export const MAX_FRAME = 256 * 1024;
export const ROOM_RE = /^[A-Za-z0-9_-]{22}$/;
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // desk token: 32 random bytes
export const HISTORY_TTL_MS = 7 * 24 * 3600 * 1000;
export const SUB_MAX = 5;
const te = new TextEncoder();
const b64u = (u8) => { let s = ""; for (const b of u8) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
export const sha256b64u = async (text) => b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(text))));
const hkey = (n) => `h:${String(n).padStart(12, "0")}`;
// DO storage deletes at most 128 keys per call
async function delKeys(storage, keys) { for (let i = 0; i < keys.length; i += 128) await storage.delete(keys.slice(i, i + 128)); }

export function parseEnvelope(text) {
  if (typeof text !== "string" || text.length > MAX_FRAME) return null;
  try {
    const f = JSON.parse(text);
    return f && typeof f.iv === "string" && typeof f.ct === "string" ? f : null;
  } catch { return null; }
}
export function parseControl(text) {
  if (typeof text !== "string" || text.length > 4096) return null;
  try { const o = JSON.parse(text); return o && typeof o.type === "string" ? o : null; } catch { return null; }
}
// A push subscription's endpoint, or null: https only, at most 500 characters. The keys are not needed: pushes carry no payload.
export function subEndpoint(sub) {
  const e = sub?.endpoint;
  if (typeof e !== "string" || e.length > 500) return null;
  try { return new URL(e).protocol === "https:" ? e : null; } catch { return null; }
}
export const subKey = async (endpoint) => `p:${(await sha256b64u(endpoint)).slice(0, 16)}`;

// storage: { get(key), put(key, value), delete(key | keys[]), list({prefix, reverse?, limit?}) -> Map } (Durable Object storage shape).
export class Room {
  constructor(storage, max = 200) { this.storage = storage; this.max = max; }
  // -> { to: "phone" | "desk" | null, notify?: true, ctl?: string, ok?: bool }: the role the frame is forwarded to. A desk frame flagged b:1 also
  // goes to the history; one flagged n:1 asks for a push (notify). Plaintext controls are handled here and never forwarded.
  async route(role, text, now = Date.now()) {
    if (role !== "desk" && role !== "phone") return { to: null };
    const f = parseEnvelope(text);
    if (!f) return this.control(role, text, now);
    if (role === "desk" && f.b === 1) await this.remember(text, now);
    return { to: role === "desk" ? "phone" : "desk", ...(role === "desk" && f.n === 1 ? { notify: true } : {}) };
  }
  async control(role, text, now = Date.now()) {
    const o = parseControl(text);
    if (role === "desk" && o?.type === "wipe") { await this.wipe(); return { to: null, ctl: "wipe" }; }
    if (role === "desk" && o?.type === "bye") return { to: null, ctl: "bye" };
    if (role === "phone" && o?.type === "push-sub") return { to: null, ctl: "push-sub", ok: await this.addSub(o.sub, now) };
    if (role === "phone" && o?.type === "push-unsub") return { to: null, ctl: "push-unsub", ok: await this.dropSub(o.endpoint) };
    return { to: null };
  }
  // Storage writes stay low (Workers Free: 100k rows/day): the counter lives in memory (read once from the newest key), so a buffered frame costs one put
  // plus one delete of the frame that fell out of the last `max`. A value is {at, f}: the frame and when it came.
  async remember(text, now = Date.now()) {
    if (this.seq === undefined) {
      const newest = [...(await this.storage.list({ prefix: "h:", reverse: true, limit: 1 })).keys()][0];
      this.seq = newest ? Number(newest.slice(2)) : 0;
    }
    const seq = ++this.seq;
    await this.storage.put(hkey(seq), { at: now, f: text });
    if (seq > this.max) await this.storage.delete(hkey(seq - this.max));
  }
  // The frames of the last 7 days, oldest first. Older ones (and pre-TTL plain-string values) are deleted in one batch.
  async history(now = Date.now()) {
    const out = [], old = [];
    for (const [k, v] of await this.storage.list({ prefix: "h:" })) {
      if (v && typeof v === "object" && typeof v.f === "string" && now - v.at < HISTORY_TTL_MS) out.push(v.f); else old.push(k);
    }
    if (old.length) await delKeys(this.storage, old);
    return out;
  }
  async wipe() { await delKeys(this.storage, [...(await this.storage.list({ prefix: "h:" })).keys()]); this.seq = 0; }
  // Desk token (trust on first use): once a hash is stored, a desk must present the matching token; before one is stored, none is needed (older bridges).
  async deskAuth(t) {
    if (t != null && !TOKEN_RE.test(t)) return false;
    const want = await this.storage.get("dt");
    if (want) return t != null && (await sha256b64u(t)) === want;
    if (t != null) await this.storage.put("dt", await sha256b64u(t));
    return true;
  }
  // -> [[key, {endpoint, at}]]
  async subs() { return [...(await this.storage.list({ prefix: "p:" }))].filter(([, v]) => typeof v?.endpoint === "string"); }
  // At most SUB_MAX; a new one pushes out the oldest. A known endpoint costs no write.
  async addSub(sub, now = Date.now()) {
    const e = subEndpoint(sub);
    if (!e) return false;
    const key = await subKey(e), all = await this.subs();
    if (all.some(([k]) => k === key)) return true;
    const drop = all.sort((a, b) => (a[1].at ?? 0) - (b[1].at ?? 0)).slice(0, Math.max(0, all.length - SUB_MAX + 1)).map(([k]) => k);
    if (drop.length) await this.storage.delete(drop);
    await this.storage.put(key, { endpoint: e, at: now });
    return true;
  }
  async dropSub(endpoint) { if (typeof endpoint !== "string" || endpoint.length > 500) return false; await this.storage.delete(await subKey(endpoint)); return true; }
}

// seen: ms of the last time the desk was known alive (or null); why: null | "stop" (the bridge said bye) | "lost" (gone silent or dropped)
// | "moved" (the Mac was paired again with a new link: this room will not come back).
export const presence = (desk, seen = null, why = null) =>
  JSON.stringify({ type: "presence", desk: Boolean(desk), seen: Number.isFinite(seen) ? seen : null, why: !desk && (why === "stop" || why === "lost" || why === "moved") ? why : null });

// ---- Web Push (RFC 8030 + VAPID RFC 8292), empty payload: the push only wakes the phone; it learns nothing from the relay ----
export async function importVapidKey(jwk) {
  const { kty, crv, x, y, d } = typeof jwk === "string" ? JSON.parse(jwk) : jwk;
  return crypto.subtle.importKey("jwk", { kty, crv, x, y, d }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}
// ES256 JWT for one push service. WebCrypto ECDSA signatures are raw r||s (64 bytes), which is what JWS wants.
export async function vapidJwt(key, endpoint, sub, now = Date.now()) {
  const enc = (o) => b64u(te.encode(JSON.stringify(o)));
  const body = `${enc({ typ: "JWT", alg: "ES256" })}.${enc({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub })}`;
  return `${body}.${b64u(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(body))))}`;
}
export const pushInit = (jwt, pub) => ({ method: "POST", body: "", headers: { TTL: "86400", Urgency: "high", Authorization: `vapid t=${jwt}, k=${pub}` } }) // body "" -> the runtime sends Content-Length: 0;
