#!/usr/bin/env node
// Draws the phone app's PNG icons (Home Screen icons need PNG on iPhone) with no dependencies: node tools/make-icons.cjs
// The drawing matches pwa/icon.svg: a blue tile, a white "H" and a yellow message dot. 64-unit coordinates, 4x4 supersampling.
"use strict";
const fs = require("fs"), path = require("path"), zlib = require("zlib");

const TOP = [0x5b, 0x6c, 0xf0], BOT = [0x3c, 0x48, 0xc4], WHITE = [255, 255, 255], YELLOW = [0xfe, 0xe5, 0x00];
const STROKES = [[19, 22, 19, 46], [41, 22, 41, 46], [19, 34, 41, 34]], STROKE_R = 3.6;
const DOT = { x: 50, y: 14, r: 6, ring: 2 };

function segDist(px, py, [x1, y1, x2, y2]) {
  const dx = x2 - x1, dy = y2 - y1, t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
function inRounded(x, y, r) {
  const cx = Math.min(Math.max(x, r), 64 - r), cy = Math.min(Math.max(y, r), 64 - r);
  return x >= 0 && y >= 0 && x <= 64 && y <= 64 && Math.hypot(x - cx, y - cy) <= r;
}
// Colour and coverage at one point of the 64-unit tile. scale < 1 shrinks the artwork toward the centre (maskable safe zone).
function sample(x, y, { radius, scale }) {
  if (!inRounded(x, y, radius)) return null;
  const bg = TOP.map((c, i) => c + (BOT[i] - c) * (y / 64));
  const ax = 32 + (x - 32) / scale, ay = 32 + (y - 32) / scale;
  const d = Math.hypot(ax - DOT.x, ay - DOT.y);
  if (d <= DOT.r) return YELLOW;
  if (d <= DOT.r + DOT.ring) return bg;
  if (STROKES.some((s) => segDist(ax, ay, s) <= STROKE_R)) return WHITE;
  return bg;
}
function draw(size, opts) {
  const px = Buffer.alloc(size * size * 4), N = 4;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sj = 0; sj < N; sj++) for (let si = 0; si < N; si++) {
      const c = sample(((i + (si + 0.5) / N) / size) * 64, ((j + (sj + 0.5) / N) / size) * 64, opts);
      if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
    }
    const o = (j * size + i) * 4;
    if (a) { px[o] = Math.round(r / a); px[o + 1] = Math.round(g / a); px[o + 2] = Math.round(b / a); px[o + 3] = Math.round((255 * a) / (N * N)); }
  }
  return png(size, px);
}

const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const x of buf) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4), crc = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const out = path.join(__dirname, "..", "pwa");
const jobs = [
  ["icon-192.png", 192, { radius: 14, scale: 1 }],
  ["icon-512.png", 512, { radius: 14, scale: 1 }],
  ["icon-maskable-512.png", 512, { radius: 0, scale: 0.78 }], // Android crops it to its own shape
  ["icon-180.png", 180, { radius: 0, scale: 0.9 }],            // iPhone rounds the corners itself
];
for (const [name, size, opts] of jobs) { fs.writeFileSync(path.join(out, name), draw(size, opts)); console.log(`wrote pwa/${name}`); }
