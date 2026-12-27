// Self-contained PNG encoder and store-mode ZIP packer (mirrors section 11 of the v3 prototype;
// output bytes stay identical to the prototype).
// PNG: RGBA8 with straight alpha, filter 0 on every row; CompressionStream('deflate') when available,
// otherwise a zlib stream built from stored blocks.

const CRC_TABLE = (function () {
  const tb = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    tb[n] = c >>> 0;
  }
  return tb;
})();

/** Standard CRC32 (shared by ZIP entries and PNG chunks). */
export function crc32(b) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function be32(v) {
  return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
}

/** Builds a PNG chunk: length (BE) + type + data + CRC(type+data). */
export function pngChunk(type, data) {
  const buf = new Uint8Array(12 + data.length);
  buf.set(be32(data.length), 0);
  for (let i = 0; i < 4; i++) buf[4 + i] = type.charCodeAt(i);
  buf.set(data, 8);
  buf.set(be32(crc32(buf.subarray(4, 8 + data.length))), 8 + data.length);
  return buf;
}

/** Adler-32 checksum (zlib stream trailer). */
export function adler32(b) {
  let a = 1, s = 0;
  for (let i = 0; i < b.length; i++) {
    a = (a + b[i]) % 65521;
    s = (s + a) % 65521;
  }
  return ((s << 16) | a) >>> 0;
}

/** Fallback: a valid zlib stream made of stored blocks (no CompressionStream dependency). */
export function zlibStore(raw) {
  const n = Math.ceil(raw.length / 65535) || 1;
  const out = new Uint8Array(2 + raw.length + n * 5 + 4);
  let p = 0;
  out[p++] = 0x78; out[p++] = 0x01;
  for (let i = 0; i < n; i++) {
    const st = i * 65535, len = Math.min(65535, raw.length - st);
    out[p++] = i === n - 1 ? 1 : 0;
    out[p++] = len & 255; out[p++] = len >> 8; out[p++] = (~len) & 255; out[p++] = ((~len) >> 8) & 255;
    out.set(raw.subarray(st, st + len), p);
    p += len;
  }
  out.set(be32(adler32(raw)), p);
  return Promise.resolve(out);
}

/** zlib deflate compression; falls back to stored blocks when CompressionStream is unavailable. */
export function zlibPack(raw) {
  if (typeof CompressionStream === 'undefined') return zlibStore(raw);
  const cs = new CompressionStream('deflate'), w = cs.writable.getWriter();
  w.write(raw); w.close();
  return new Response(cs.readable).arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
}

/**
 * Crops one tile from offscreen atlas pixels and encodes it as an 8-bit RGBA PNG with straight alpha.
 * px is the full atlas returned by readPixels (bottom-up row order); the crop box (cx, cy, cw, ch) is top-down.
 * @param {Uint8Array} px
 * @param {number} W Atlas width in pixels
 * @param {number} H Atlas height in pixels
 * @param {number} cx Crop left x
 * @param {number} cy Crop top y (top-down)
 * @param {number} cw Crop width
 * @param {number} ch Crop height
 * @returns {Promise<Uint8Array>}
 */
export function encodePNG(px, W, H, cx, cy, cw, ch) {
  const raw = new Uint8Array((cw * 4 + 1) * ch);
  let o = 0;
  for (let r = 0; r < ch; r++) {
    const start = ((H - 1 - (cy + r)) * W + cx) * 4;
    raw[o++] = 0; // filter type: none
    raw.set(px.subarray(start, start + cw * 4), o);
    o += cw * 4;
  }
  return zlibPack(raw).then(function (z) {
    const ihdr = new Uint8Array(13);
    ihdr.set(be32(cw), 0); ihdr.set(be32(ch), 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
    const parts = [
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', z),
      pngChunk('IEND', new Uint8Array(0))
    ];
    let total = 0;
    for (let i = 0; i < parts.length; i++) total += parts[i].length;
    const out = new Uint8Array(total);
    let q = 0;
    for (let i = 0; i < parts.length; i++) { out.set(parts[i], q); q += parts[i].length; }
    return out;
  });
}

/**
 * Packs a store-mode ZIP (no compression): UTF-8 name flag 0x0800, fixed DOS time 0x21, unchanged CRC32.
 * The prototype returned a Blob; the desktop build returns a Uint8Array for platform.saveBytes.
 * @param {{name: string, data: Uint8Array}[]} files
 * @returns {Uint8Array}
 */
export function makeZipBytes(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0, cdSize = 0;
  files.forEach(function (f) {
    const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true); lh.setUint16(10, 0, true); lh.setUint16(12, 0x21, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, f.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true); ch.setUint16(12, 0, true); ch.setUint16(14, 0x21, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, size, true); ch.setUint32(24, size, true);
    ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    cdSize += 46 + name.length;
    offset += 30 + name.length + size;
  });
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = parts.concat(central, [new Uint8Array(end.buffer)]);
  let total = 0;
  for (let i = 0; i < all.length; i++) total += all[i].length;
  const out = new Uint8Array(total);
  let q = 0;
  for (let i = 0; i < all.length; i++) { out.set(all[i], q); q += all[i].length; }
  return out;
}
