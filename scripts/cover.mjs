// Generates cover.png (800x534) for gladys-asana-clickup-linear: plain Node, no dependency.
// A task list with a done, a due and an overdue row, and a clock badge, on a gradient
// (no brand logo).
// Usage: node scripts/cover.mjs cover.png
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const W = 800;
const H = 534;
const px = Buffer.alloc(W * H * 3);
const set = (x, y, [r, g, b], a = 1) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  px[i] = px[i] * (1 - a) + r * a;
  px[i + 1] = px[i + 1] * (1 - a) + g * a;
  px[i + 2] = px[i + 2] * (1 - a) + b * a;
};
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const t = (x / W) * 0.6 + (y / H) * 0.4;
    set(x, y, [20 + 30 * t, 120 + 50 * t, 140 - 40 * t]);
  }
}
/** A rounded rectangle, anti-aliased on its corners. */
const box = (x0, y0, w, h, r, color, alpha = 1) => {
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      const cx = Math.min(Math.max(x + 0.5, x0 + r), x0 + w - r);
      const cy = Math.min(Math.max(y + 0.5, y0 + r), y0 + h - r);
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const a = Math.max(0, Math.min(1, r - d + 0.5));
      if (a > 0) set(x, y, color, a * alpha);
    }
  }
};
const white = [255, 255, 255];
const dark = [24, 34, 58];
const screen = [236, 242, 250];
const green = [124, 92, 224];
const blue = [60, 120, 220];
const grey = [175, 186, 204];
const red = [220, 80, 90];
const amber = [240, 170, 60];

// A task list on a card: three rows with a box (checked, due, overdue) and text lines.
box(210, 70, 380, 400, 28, dark, 0.25);
box(200, 60, 380, 400, 28, white);
box(200, 60, 380, 70, 28, blue);
box(200, 100, 380, 30, 0, blue);
box(240, 85, 180, 18, 9, white, 0.9);
for (const [i, color, done] of [
  [0, green, true],
  [1, amber, false],
  [2, red, false],
]) {
  const y = 170 + i * 95;
  box(235, y, 44, 44, 10, color);
  if (done) {
    for (let k = 0; k < 10; k += 1) box(244 + k, y + 20 + k, 7, 7, 3, white);
    for (let k = 0; k < 18; k += 1) box(253 + k, y + 29 - k, 7, 7, 3, white);
  } else {
    box(250, y + 15, 14, 14, 7, white);
  }
  box(300, y + 6, 240 - i * 40, 14, 7, grey);
  box(300, y + 28, 150 + i * 20, 10, 5, screen);
}
// A small clock badge for the dues.
box(520, 380, 90, 90, 45, white);
box(528, 388, 74, 74, 37, blue);
box(562, 400, 6, 30, 3, white);
box(562, 425, 26, 6, 3, white);

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y += 1) {
  raw[y * (W * 3 + 1)] = 0;
  px.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(process.argv[2] ?? 'cover.png', png);
console.log('cover', png.length, 'bytes');
