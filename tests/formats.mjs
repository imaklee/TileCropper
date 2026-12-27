// Test-side format parsers: PNG decode (RGBA8, non-interlaced) and ZIP parse (store mode)
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Parses a PNG: returns dimensions, color type and decoded RGBA pixels */
export function decodePng(bytes) {
  const b = Buffer.from(bytes);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!b.subarray(0, 8).equals(sig)) throw new Error('不是有效的 PNG 文件');
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (pos < b.length) {
    const len = b.readUInt32BE(pos);
    const type = b.toString('ascii', pos + 4, pos + 8);
    const data = b.subarray(pos + 8, pos + 8 + len);
    const crc = b.readUInt32BE(pos + 8 + len);
    const expect = crc32(b.subarray(pos + 4, pos + 8 + len));
    if (crc !== expect) throw new Error(`PNG 块 ${type} CRC 校验失败`);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0) {
    throw new Error(`不支持的 PNG 格式：bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}`);
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const srcBpp = colorType === 6 ? 4 : 3, srcStride = width * srcBpp;
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(srcStride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (srcStride + 1)];
    const line = raw.subarray(y * (srcStride + 1) + 1, (y + 1) * (srcStride + 1));
    const cur = Buffer.alloc(srcStride);
    for (let i = 0; i < srcStride; i++) {
      const a = i >= srcBpp ? cur[i - srcBpp] : 0;
      const up = prev[i];
      const c = i >= srcBpp ? prev[i - srcBpp] : 0;
      let v = line[i];
      if (filter === 1) v = (v + a) & 255;
      else if (filter === 2) v = (v + up) & 255;
      else if (filter === 3) v = (v + ((a + up) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + up - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
        v = (v + pr) & 255;
      } else if (filter !== 0) throw new Error('未知 PNG 行过滤器：' + filter);
      cur[i] = v;
    }
    // Normalize to RGBA8 (screenshots are usually RGB; fill alpha with 255)
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, s = x * srcBpp;
      out[o] = cur[s]; out[o + 1] = cur[s + 1]; out[o + 2] = cur[s + 2];
      out[o + 3] = srcBpp === 4 ? cur[s + 3] : 255;
    }
    prev = cur;
  }
  return { width, height, bitDepth, colorType, data: out };
}

/** Returns one RGBA pixel */
export function pixelAt(png, x, y) {
  const o = (y * png.width + x) * 4;
  return [png.data[o], png.data[o + 1], png.data[o + 2], png.data[o + 3]];
}

/** Parses a store-mode ZIP: validates local file headers, CRC and EOCD entry count */
export function parseZip(bytes) {
  const b = Buffer.from(bytes);
  const entries = [];
  let pos = 0;
  while (pos + 4 <= b.length && b.readUInt32LE(pos) === 0x04034b50) {
    const method = b.readUInt16LE(pos + 8);
    const crc = b.readUInt32LE(pos + 14);
    const csize = b.readUInt32LE(pos + 18);
    const usize = b.readUInt32LE(pos + 22);
    const nameLen = b.readUInt16LE(pos + 26);
    const extraLen = b.readUInt16LE(pos + 28);
    const name = b.toString('utf8', pos + 30, pos + 30 + nameLen);
    const dataStart = pos + 30 + nameLen + extraLen;
    const data = b.subarray(dataStart, dataStart + csize);
    if (method !== 0) throw new Error('ZIP 条目使用了非 store 压缩：' + method);
    if (csize !== usize) throw new Error('ZIP 条目大小不一致');
    if (crc32(data) !== crc) throw new Error('ZIP 条目 CRC 校验失败：' + name);
    entries.push({ name, data, crc });
    pos = dataStart + csize;
  }
  const eocdPos = b.length - 22;
  if (b.readUInt32LE(eocdPos) !== 0x06054b50) throw new Error('未找到 ZIP 结束记录（EOCD）');
  const total = b.readUInt16LE(eocdPos + 10);
  if (total !== entries.length) throw new Error(`ZIP 条目数不一致：EOCD=${total} 实际=${entries.length}`);
  return { entries, total };
}

/** Reads dimensions before the PNG chunks (no full decode, for quick assertions) */
export function pngSize(bytes) {
  const b = Buffer.from(bytes);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG');
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}
