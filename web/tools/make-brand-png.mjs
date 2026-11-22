#!/usr/bin/env node
// Rasterises the Peerova mark (same geometry as public/brand/logo-mark.svg, 64-unit grid) into PNG icons
// and a PNG-in-ICO favicon, using only node:zlib. No dependencies.
//   node tools/make-brand-png.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const OUT = new URL('../public/', import.meta.url);
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

const inRoundRect = (x, y, rx0, ry0, w, h, r) => {
  if (x < rx0 || y < ry0 || x > rx0 + w || y > ry0 + h) return false;
  const cx = Math.min(Math.max(x, rx0 + r), rx0 + w - r), cy = Math.min(Math.max(y, ry0 + r), ry0 + h - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const inCircle = (x, y, cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
function inPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Same geometry as tools/make-brand-svg.mjs (Peerova "P" path mark).
const COL = { a: hex('#FF7A59'), b: hex('#5B8CFF'), wall: hex('#64748B') };
const segDist = (x, y, x1, y1, x2, y2) => {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
};
const arcDist = (x, y, cx, cy, r, a0, a1) => { // angles in degrees, screen coords, a0 < a1
  const ang = Math.atan2(y - cy, x - cx) * 180 / Math.PI;
  const inRange = (v) => v >= a0 && v <= a1;
  if (inRange(ang) || inRange(ang + 360) || inRange(ang - 360)) return Math.abs(Math.hypot(x - cx, y - cy) - r);
  const p = (deg) => [cx + r * Math.cos(deg * Math.PI / 180), cy + r * Math.sin(deg * Math.PI / 180)];
  const [x0, y0] = p(a0), [x1, y1] = p(a1);
  return Math.min(Math.hypot(x - x0, y - y0), Math.hypot(x - x1, y - y1));
};
const HALF = 3.5;
function onPath(x, y) {
  return segDist(x, y, 14, 48, 14, 18) <= HALF || arcDist(x, y, 20, 18, 6, 180, 270) <= HALF || segDist(x, y, 20, 12, 34, 12) <= HALF ||
    arcDist(x, y, 34, 25, 13, -90, 90) <= HALF || segDist(x, y, 34, 38, 31, 38) <= HALF;
}
function gradAt(x, y) { // linear gradient (14,54) -> (48,12)
  const gx = 34, gy = -42; const t = Math.max(0, Math.min(1, ((x - 14) * gx + (y - 54) * gy) / (gx * gx + gy * gy)));
  return COL.a.map((v, i) => Math.round(v + (COL.b[i] - v) * t));
}
const MARK = [
  { f: (x, y) => inRoundRect(x, y, 34.5, 22.5, 6.5, 5, 2.5) || inRoundRect(x, y, 53, 22.5, 6.5, 5, 2.5), c: () => COL.wall },
  { f: onPath, c: gradAt },
  { f: (x, y) => inCircle(x, y, 14, 52, 7), c: () => COL.a },
  { f: (x, y) => inCircle(x, y, 27, 38, 6.5), c: () => COL.b },
];

/** size px; tile: 'round' | 'square'; markScale: fraction of the canvas the 64-grid mark occupies. */
function render(size, { tile = 'round', markScale = 0.83, bg = '#070A12' } = {}) {
  const px = new Uint8Array(size * size * 4);
  const SS = 4;
  const off = (1 - markScale) / 2 * 64;
  const B = hex(bg);
  for (let py = 0; py < size; py++) for (let pxi = 0; pxi < size; pxi++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const u = ((pxi + (sx + 0.5) / SS) / size) * 64, v = ((py + (sy + 0.5) / SS) / size) * 64;
      const inTile = tile === 'square' || inRoundRect(u, v, 0, 0, 64, 64, 14);
      if (!inTile) continue;
      let col = B;
      const mu = (u - off) / markScale, mv = (v - off) / markScale;
      for (const l of MARK) if (l.f(mu, mv)) col = l.c(mu, mv);
      r += col[0]; g += col[1]; b += col[2]; a += 255;
    }
    const n = SS * SS, i = (py * size + pxi) * 4;
    const cov = a / n;
    px[i] = cov ? Math.round((r / n) * 255 / cov) : 0;
    px[i + 1] = cov ? Math.round((g / n) * 255 / cov) : 0;
    px[i + 2] = cov ? Math.round((b / n) * 255 / cov) : 0;
    px[i + 3] = Math.round(cov);
  }
  return encodePng(size, size, px);
}

const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function encodeIco(pngs) {
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  const dirs = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, png } of pngs) {
    const d = Buffer.alloc(16);
    d[0] = size >= 256 ? 0 : size; d[1] = size >= 256 ? 0 : size; d[2] = 0; d[3] = 0;
    d.writeUInt16LE(1, 4); d.writeUInt16LE(32, 6); d.writeUInt32LE(png.length, 8); d.writeUInt32LE(offset, 12);
    offset += png.length; dirs.push(d);
  }
  return Buffer.concat([head, ...dirs, ...pngs.map((p) => p.png)]);
}

const files = {
  'brand/apple-touch-icon.png': render(180, { tile: 'square', markScale: 0.72 }),
  'brand/icon-192.png': render(192),
  'brand/icon-512.png': render(512),
  'brand/icon-maskable-512.png': render(512, { tile: 'square', markScale: 0.6 }),
  'brand/mark-16.png': render(16),
};
for (const [p, buf] of Object.entries(files)) writeFileSync(new URL(p, OUT), buf);
writeFileSync(new URL('apple-touch-icon.png', OUT), files['brand/apple-touch-icon.png']);
writeFileSync(new URL('favicon.ico', OUT), encodeIco([16, 32, 48].map((s) => ({ size: s, png: render(s) }))));
console.log('wrote', Object.keys(files).join(', '), ', apple-touch-icon.png, favicon.ico');
