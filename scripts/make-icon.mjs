// Generates the application icon source image (1024x1024 PNG):
// a dark rounded square with a blue outlined isometric cube (TileCropper brand mark).
// Run: node scripts/make-icon.mjs  (output: assets/icon-source.png)
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SIZE = 1024;

const BG = [0x10, 0x16, 0x1f];
const FG = [0x4a, 0x73, 0xa8];

// Cube geometry in a 24-unit viewBox (same proportions as the Tabler "cube" icon).
const HEX = [
  [12, 2], [21, 6.95], [21, 17.05], [12, 22], [3, 17.05], [3, 6.95]
];
const CENTER = [12, 12];
const SPOKES = [
  [CENTER, [12, 22]],
  [CENTER, [21, 6.95]],
  [CENTER, [3, 6.95]]
];
const SEGMENTS = [];
for (let i = 0; i < HEX.length; i++) SEGMENTS.push([HEX[i], HEX[(i + 1) % HEX.length]]);
for (const s of SPOKES) SEGMENTS.push(s);

const SCALE = 34.4; // 24-unit glyph -> ~620 px wide hexagon on a 1024 canvas
const OFFSET = SIZE / 2 - 12 * SCALE; // maps viewBox center (12, 12) to canvas center
const HALF_STROKE = 0.9 * SCALE; // stroke width ~1.8 units
const AA = 1.4;

function smooth(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function distToSegment(px, py, a, b) {
  const ax = a[0] * SCALE + OFFSET, ay = a[1] * SCALE + OFFSET;
  const bx = b[0] * SCALE + OFFSET, by = b[1] * SCALE + OFFSET;
  const vx = bx - ax, vy = by - ay;
  const wx = px - ax, wy = py - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, (wx * vx + wy * vy) / len2)) : 0;
  return Math.hypot(wx - vx * t, wy - vy * t);
}

const px = Buffer.alloc(SIZE * SIZE * 4);
const cx = SIZE / 2, cy = SIZE / 2;
const R = 190; // corner radius of the rounded square
const INSET = 28;

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const dx = x + 0.5 - cx, dy = y + 0.5 - cy;

    // Rounded square background (signed distance field).
    const qx = Math.abs(dx) - (SIZE / 2 - INSET - R);
    const qy = Math.abs(dy) - (SIZE / 2 - INSET - R);
    const dRound = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - R;
    const bgA = 1 - smooth(-AA, AA, dRound);

    // Distance to the cube stroke (union of round-capped segments).
    let dMin = Infinity;
    for (let i = 0; i < SEGMENTS.length; i++) {
      const d = distToSegment(x + 0.5, y + 0.5, SEGMENTS[i][0], SEGMENTS[i][1]);
      if (d < dMin) dMin = d;
    }
    const fgA = 1 - smooth(-AA, AA, dMin - HALF_STROKE);

    const o = (y * SIZE + x) * 4;
    px[o] = Math.round(BG[0] * (1 - fgA) + FG[0] * fgA);
    px[o + 1] = Math.round(BG[1] * (1 - fgA) + FG[1] * fgA);
    px[o + 2] = Math.round(BG[2] * (1 - fgA) + FG[2] * fgA);
    px[o + 3] = Math.round(255 * bgA);
  }
}

// Minimal PNG encoder (RGBA8).
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0;
  px.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
}
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const outDir = path.join(root, 'assets');
await mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, 'icon-source.png');
await writeFile(outFile, png);
console.log('Icon source written:', outFile, png.length, 'bytes');
