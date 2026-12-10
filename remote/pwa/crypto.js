// Shared by the PWA (browser) and the desktop bridge (Node): AES-256-GCM frames, one key from the pairing link.
// wire frame = JSON {iv, ct, b?, n?, p?} (base64url; b:1 = the relay keeps it in its history, n:1 = the relay sends a Web Push, p = what that push
// carries: a preview sealed by sealNote, which the phone's service worker opens with openNote). plaintext = JSON {d: sender role, s: session id, n: counter, ts, m: payload}.
// The sender role is also the GCM additional data, so a frame sent in one direction cannot be replayed in the other.
const te = new TextEncoder(), td = new TextDecoder();

export const toB64u = (u8) => { let s = ""; for (const b of u8) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
export const fromB64u = (s) => { s = String(s).replace(/-/g, "+").replace(/_/g, "/"); s += "=".repeat((4 - (s.length % 4)) % 4); return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
export const randomId = (bytes = 16) => toB64u(crypto.getRandomValues(new Uint8Array(bytes)));
export const newKey = () => randomId(32);
export const ROOM_RE = /^[A-Za-z0-9_-]{22}$/; // 16 random bytes
export const KEY_RE = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes

export async function importKey(k) {
  const raw = fromB64u(k);
  if (raw.length !== 32) throw new Error("key must be 32 bytes");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// role: "desk" | "phone" (what this side is). opts: { maxAgeMs (reject older frames), monotonic (counter must rise within a session) }.
export class Channel {
  constructor(key, role, opts = {}) {
    this.key = key; this.role = role; this.peer = role === "desk" ? "phone" : "desk";
    this.sid = randomId(8); this.n = 0; this.opts = opts; this.seen = new Set(); this.last = new Map();
  }
  async seal(payload, { buffer = false, notify = false, note = null } = {}) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = te.encode(JSON.stringify({ d: this.role, s: this.sid, n: ++this.n, ts: Date.now(), m: payload }));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: te.encode(this.role) }, this.key, plain));
    return JSON.stringify({ iv: toB64u(iv), ct: toB64u(ct), ...(buffer ? { b: 1 } : {}), ...(notify ? { n: 1 } : {}), ...(notify && note ? { p: note } : {}) });
  }
  // -> payload; throws on a bad frame, wrong direction, duplicate or (with maxAgeMs) stale frame.
  async open(text) {
    const f = JSON.parse(text);
    const iv = fromB64u(f.iv);
    if (iv.length !== 12 || typeof f.ct !== "string") throw new Error("bad frame");
    let plain;
    try { plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: te.encode(this.peer) }, this.key, fromB64u(f.ct)); }
    catch { throw new Error("decrypt failed"); }
    const o = JSON.parse(td.decode(plain));
    if (o.d !== this.peer) throw new Error("wrong direction");
    if (typeof o.s !== "string" || !Number.isInteger(o.n)) throw new Error("bad header");
    const id = `${o.s}:${o.n}`;
    if (this.seen.has(id)) throw new Error("duplicate");
    if (this.opts.maxAgeMs && Math.abs(Date.now() - o.ts) > this.opts.maxAgeMs) throw new Error("stale");
    if (this.opts.monotonic && o.n <= (this.last.get(o.s) ?? 0)) throw new Error("replayed");
    this.seen.add(id); if (this.seen.size > 5000) this.seen.delete(this.seen.values().next().value);
    this.last.set(o.s, o.n); if (this.last.size > 50) this.last.delete(this.last.keys().next().value);
    return o.m;
  }
}

// A push preview {t: title, b: body, go: view, ts}: its own additional data, so it can never be taken for a frame (nor a frame for it).
const NOTE_AD = te.encode("desk-note");
export async function sealNote(key, note) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: NOTE_AD }, key, te.encode(JSON.stringify(note))));
  return JSON.stringify({ iv: toB64u(iv), ct: toB64u(ct) });
}
export async function openNote(key, text) {
  const f = JSON.parse(text);
  return JSON.parse(td.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64u(f.iv), additionalData: NOTE_AD }, key, fromB64u(f.ct))));
}
