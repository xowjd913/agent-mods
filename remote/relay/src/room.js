// Pure relay logic (no Cloudflare APIs, only WebCrypto): what to do with a frame from a role, the history of desk frames, the desk token,
// push subscriptions and the VAPID JWT. The relay never decrypts anything. A frame is an envelope {iv, ct, b?, n?}; only its shape is checked.
// Besides envelopes a few plaintext controls exist (they carry no content): desk {"type":"wipe"} | {"type":"bye"},
// phone {"type":"push-sub","sub":{endpoint,keys:{p256dh,auth}}} | {"type":"push-unsub","endpoint"}.
export const MAX_FRAME = 256 * 1024;
export const ROOM_RE = /^[A-Za-z0-9_-]{22}$/;
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // desk token: 32 random bytes
export const HISTORY_TTL_MS = 7 * 24 * 3600 * 1000;
export const SUB_MAX = 5;
export const NOTE_MAX = 2048; // a desk frame's sealed preview (f.p): the relay passes it on in the push, unread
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
// A push subscription's endpoint, or null: https only, at most 500 characters.
export function subEndpoint(sub) {
  const e = sub?.endpoint;
  if (typeof e !== "string" || e.length > 500) return null;
  try { return new URL(e).protocol === "https:" ? e : null; } catch { return null; }
}
// Its payload keys {p256dh (65-byte P-256 point), auth (16 bytes)}, base64url, or null (then pushes to it stay empty).
export function subKeys(sub) {
  const p = sub?.keys?.p256dh, a = sub?.keys?.auth;
  return typeof p === "string" && /^[A-Za-z0-9_-]{86,88}={0,2}$/.test(p) && typeof a === "string" && /^[A-Za-z0-9_-]{22,24}={0,2}$/.test(a)
    ? { p256dh: p.replace(/=+$/, ""), auth: a.replace(/=+$/, "") } : null;
}
export const subKey = async (endpoint) => `p:${(await sha256b64u(endpoint)).slice(0, 16)}`;

// storage: { get(key), put(key, value), delete(key | keys[]), list({prefix, reverse?, limit?}) -> Map } (Durable Object storage shape).
export class Room {
  constructor(storage, max = 200) { this.storage = storage; this.max = max; }
  // -> { to: "phone" | "desk" | null, notify?: true, note?: string, ctl?: string, ok?: bool }: the role the frame is forwarded to. A desk frame flagged
  // b:1 also goes to the history; one flagged n:1 asks for a push (notify), whose payload is the frame's sealed preview p (note) when it has one. Plaintext controls are handled here and never forwarded.
  async route(role, text, now = Date.now()) {
    if (role !== "desk" && role !== "phone") return { to: null };
    const f = parseEnvelope(text);
    if (!f) return this.control(role, text, now);
    if (role === "desk" && f.b === 1) await this.remember(text, now);
    const note = typeof f.p === "string" && f.p.length <= NOTE_MAX ? f.p : null;
    return { to: role === "desk" ? "phone" : "desk", ...(role === "desk" && f.n === 1 ? { notify: true, ...(note ? { note } : {}) } : {}) };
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
  // -> [[key, {endpoint, at, keys?}]]
  async subs() { return [...(await this.storage.list({ prefix: "p:" }))].filter(([, v]) => typeof v?.endpoint === "string"); }
  // At most SUB_MAX; a new one pushes out the oldest. A known endpoint with the same keys costs no write (one stored before keys were kept gets them).
  async addSub(sub, now = Date.now()) {
    const e = subEndpoint(sub);
    if (!e) return false;
    const keys = subKeys(sub), key = await subKey(e), all = await this.subs();
    const known = all.find(([k]) => k === key);
    if (known && (!keys || (known[1].keys?.p256dh === keys.p256dh && known[1].keys?.auth === keys.auth))) return true;
    if (!known) {
      const drop = all.sort((a, b) => (a[1].at ?? 0) - (b[1].at ?? 0)).slice(0, Math.max(0, all.length - SUB_MAX + 1)).map(([k]) => k);
      if (drop.length) await this.storage.delete(drop);
    }
    await this.storage.put(key, { endpoint: e, at: known?.[1].at ?? now, ...(keys ? { keys } : {}) });
    return true;
  }
  async dropSub(endpoint) { if (typeof endpoint !== "string" || endpoint.length > 500) return false; await this.storage.delete(await subKey(endpoint)); return true; }
}

// seen: ms of the last time the desk was known alive (or null); why: null | "stop" (the bridge said bye) | "lost" (gone silent or dropped)
// | "moved" (the Mac was paired again with a new link: this room will not come back).
export const presence = (desk, seen = null, why = null) =>
  JSON.stringify({ type: "presence", desk: Boolean(desk), seen: Number.isFinite(seen) ? seen : null, why: !desk && (why === "stop" || why === "lost" || why === "moved") ? why : null });

// ---- Web Push (RFC 8030 + VAPID RFC 8292 + payload encryption RFC 8291) ----
// The payload is {r: room, p: the desk's sealed preview}: the relay cannot read p (the pairing key never reaches it), and the push service cannot read
// the payload (only the phone holds the subscription's private key). A subscription without keys, or a frame without p, gets an empty push.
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
const fromB64u = (s) => { s = String(s).replace(/-/g, "+").replace(/_/g, "/"); s += "=".repeat((4 - (s.length % 4)) % 4); return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
const cat = (...a) => { const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { out.set(x, i); i += x.length; } return out; };
const hmac = async (key, data) => new Uint8Array(await crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), data));
// RFC 8291 (aes128gcm, one record): body = salt(16) | rs(4) | idlen(1) | as_public(65) | AES-128-GCM(plaintext | 0x02).
// keys = the subscription's {p256dh, auth}; opts {salt, asKeys: {publicKey, privateKey} ECDH} only for tests (fixed vectors).
export async function encryptPush(plain, keys, opts = {}) {
  const ua = fromB64u(keys.p256dh), auth = fromB64u(keys.auth);
  if (ua.length !== 65 || auth.length !== 16) throw new Error("bad subscription keys");
  const as = opts.asKeys ?? await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", as.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, as.privateKey, 256));
  const ikm = await hmac(await hmac(auth, ecdh), cat(te.encode("WebPush: info\0"), ua, asPub, new Uint8Array([1])));
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, te.encode("Content-Encoding: aes128gcm\0\x01"))).slice(0, 16);
  const nonce = (await hmac(prk, te.encode("Content-Encoding: nonce\0\x01"))).slice(0, 12);
  const body = typeof plain === "string" ? te.encode(plain) : plain;
  const k = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, k, cat(body, new Uint8Array([2]))));
  const head = new Uint8Array(21); head.set(salt); new DataView(head.buffer).setUint32(16, 4096); head[20] = 65;
  return cat(head, asPub, ct);
}
// body: the encrypted payload (encryptPush), or none: "" -> the runtime sends Content-Length: 0
export const pushInit = (jwt, pub, body = null) => ({ method: "POST", body: body ?? "", headers: { TTL: "86400", Urgency: "high", Authorization: `vapid t=${jwt}, k=${pub}`, ...(body ? { "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream" } : {}) } });

// #324: Digital Asset Links for the Android app (TWA) built by remote/tools/android-app.cjs, so it opens without a URL bar and
// its notifications show under the app. ANDROID_APP (a secret, set per relay): "<package>:<sha256 fingerprint>[,<fingerprint>...]".
// Returns the JSON body, or null when unset or malformed (then /.well-known/assetlinks.json answers 404).
const PKG_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/, FP_RE = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
export function assetLinks(spec) {
  const m = /^([^:]+):(.+)$/.exec(String(spec ?? "").trim());
  if (!m || !PKG_RE.test(m[1])) return null;
  const fps = m[2].split(",").map((f) => f.trim().toUpperCase());
  if (!fps.length || !fps.every((f) => FP_RE.test(f))) return null;
  return [{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: m[1], sha256_cert_fingerprints: fps } }];
}
