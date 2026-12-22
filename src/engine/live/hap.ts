// HAP video (the open GPU codec of VJ software, by Vidvox): every frame is a texture the graphics
// card decodes itself — DXT1 (HAP), DXT5 (HAP Alpha), scaled YCoCg DXT5 (HAP Q), YCoCg + RGTC1
// alpha (HAP Q Alpha), BC7 (HAP R) or BC4 (HAP Alpha-only) — usually Snappy-compressed, in a
// QuickTime or MP4 file. Frames are read from the file on demand (HTTP ranges), so many layers of
// large HAP movies play and scrub without the browser's video decoder.

import * as THREE from 'three';

// ---------------------------------------------------------------- container (QuickTime / MP4)

export interface HapIndex {
  fourcc: string;
  width: number;
  height: number;
  /** Seconds. */
  duration: number;
  fps: number;
  offsets: number[];
  sizes: number[];
  /** Start time of each frame (seconds). */
  times: number[];
}

export const HAP_CODECS = ['Hap1', 'Hap5', 'HapY', 'HapM', 'HapA', 'Hap7', 'HapH'];

export type ReadRange = (start: number, end: number) => Promise<{ bytes: Uint8Array; total: number }>;

/** Reads byte ranges of a URL (end exclusive). */
export function httpRange(url: string): ReadRange {
  return async (start, end) => {
    const r = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    const cr = r.headers.get('content-range');
    const total = cr ? Number(cr.split('/')[1]) : r.status === 200 ? bytes.length : NaN;
    // A server that ignores ranges sends the whole file.
    if (r.status === 200 && (start > 0 || bytes.length > end - start)) return { bytes: bytes.subarray(start, end), total: bytes.length };
    return { bytes, total };
  };
}

const fourcc = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

/** Finds the movie box and the first video track's samples. Null when the file is not a HAP movie. */
export async function readIndex(read: ReadRange): Promise<HapIndex | null> {
  let pos = 0;
  let total = Infinity;
  for (let guard = 0; guard < 64 && pos < total; guard++) {
    const head = await read(pos, pos + 16);
    if (Number.isFinite(head.total)) total = head.total;
    const b = head.bytes;
    if (b.length < 8) return null;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let size = dv.getUint32(0);
    const type = fourcc(b, 4);
    let hdr = 8;
    if (size === 1) {
      size = Number(dv.getBigUint64(8));
      hdr = 16;
    } else if (size === 0) size = total - pos;
    if (size < hdr) return null;
    if (type === 'moov') {
      const m = await read(pos, pos + size);
      return parseMoov(m.bytes, hdr, size);
    }
    pos += size;
  }
  return null;
}

interface Track {
  handler: string;
  timescale: number;
  duration: number;
  fourcc: string;
  width: number;
  height: number;
  stts: [number, number][];
  stsc: [number, number][];
  stsz: number[];
  chunks: number[];
}

function parseMoov(b: Uint8Array, start: number, end: number): HapIndex | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tracks: Track[] = [];
  let cur: Track | null = null;
  const walk = (s: number, e: number) => {
    let p = s;
    while (p + 8 <= e) {
      let size = dv.getUint32(p);
      const type = fourcc(b, p + 4);
      let h = 8;
      if (size === 1) {
        size = Number(dv.getBigUint64(p + 8));
        h = 16;
      } else if (size === 0) size = e - p;
      if (size < h || p + size > e) break;
      const c = p + h;
      switch (type) {
        case 'trak':
          cur = { handler: '', timescale: 1, duration: 0, fourcc: '', width: 0, height: 0, stts: [], stsc: [], stsz: [], chunks: [] };
          tracks.push(cur);
          walk(c, p + size);
          break;
        case 'mdia': case 'minf': case 'stbl': case 'edts':
          walk(c, p + size);
          break;
        case 'mdhd': {
          const v = b[c];
          if (cur) {
            cur.timescale = dv.getUint32(c + (v === 1 ? 20 : 12));
            cur.duration = v === 1 ? Number(dv.getBigUint64(c + 24)) : dv.getUint32(c + 16);
          }
          break;
        }
        case 'hdlr':
          // QuickTime has a second handler (the data handler) inside 'minf': the first one counts.
          if (cur && !cur.handler) cur.handler = fourcc(b, c + 8);
          break;
        case 'stsd':
          if (cur && dv.getUint32(c + 4) > 0) {
            const en = c + 8;
            cur.fourcc = fourcc(b, en + 4);
            // Video sample description: 16 bytes of the entry header, then 16 more to width/height.
            cur.width = dv.getUint16(en + 32);
            cur.height = dv.getUint16(en + 34);
          }
          break;
        case 'stts':
          if (cur) for (let i = 0, n = dv.getUint32(c + 4); i < n; i++) cur.stts.push([dv.getUint32(c + 8 + i * 8), dv.getUint32(c + 12 + i * 8)]);
          break;
        case 'stsc':
          if (cur) for (let i = 0, n = dv.getUint32(c + 4); i < n; i++) cur.stsc.push([dv.getUint32(c + 8 + i * 12), dv.getUint32(c + 12 + i * 12)]);
          break;
        case 'stsz':
          if (cur) {
            const fixed = dv.getUint32(c + 4), n = dv.getUint32(c + 8);
            for (let i = 0; i < n; i++) cur.stsz.push(fixed || dv.getUint32(c + 12 + i * 4));
          }
          break;
        case 'stco':
          if (cur) for (let i = 0, n = dv.getUint32(c + 4); i < n; i++) cur.chunks.push(dv.getUint32(c + 8 + i * 4));
          break;
        case 'co64':
          if (cur) for (let i = 0, n = dv.getUint32(c + 4); i < n; i++) cur.chunks.push(Number(dv.getBigUint64(c + 8 + i * 8)));
          break;
      }
      p += size;
    }
  };
  walk(start, end);
  const t = tracks.find((x) => x.handler === 'vide' && HAP_CODECS.includes(x.fourcc));
  if (!t || !t.stsz.length) return null;
  // Sample offsets from chunks: runs of samples per chunk.
  const offsets: number[] = [];
  let sample = 0;
  for (let ci = 0; ci < t.chunks.length && sample < t.stsz.length; ci++) {
    let per = t.stsc[0]?.[1] ?? 1;
    for (const [first, n] of t.stsc) if (first <= ci + 1) per = n;
    let off = t.chunks[ci];
    for (let k = 0; k < per && sample < t.stsz.length; k++) {
      offsets.push(off);
      off += t.stsz[sample++];
    }
  }
  const times: number[] = [];
  let now = 0;
  for (const [n, d] of t.stts) for (let i = 0; i < n; i++) {
    times.push(now / t.timescale);
    now += d;
  }
  while (times.length < offsets.length) times.push(times.length ? times[times.length - 1] + 1 / 30 : 0);
  const count = Math.min(offsets.length, t.stsz.length);
  const duration = t.duration / t.timescale || now / t.timescale;
  return { fourcc: t.fourcc, width: t.width, height: t.height, duration, fps: count / (duration || 1), offsets: offsets.slice(0, count), sizes: t.stsz.slice(0, count), times: times.slice(0, count) };
}

// ---------------------------------------------------------------- Snappy

export function snappyDecompress(src: Uint8Array): Uint8Array {
  let p = 0, len = 0, shift = 0;
  for (;;) {
    const c = src[p++];
    len |= (c & 0x7f) << shift;
    if (!(c & 0x80)) break;
    shift += 7;
  }
  const out = new Uint8Array(len >>> 0);
  let o = 0;
  while (p < src.length) {
    const tag = src[p++];
    const t = tag & 3;
    if (t === 0) {
      let n = tag >>> 2;
      if (n >= 60) {
        const bytes = n - 59;
        n = 0;
        for (let i = 0; i < bytes; i++) n |= src[p++] << (8 * i);
      }
      n += 1;
      out.set(src.subarray(p, p + n), o);
      p += n;
      o += n;
    } else {
      let n: number, off: number;
      if (t === 1) {
        n = ((tag >>> 2) & 7) + 4;
        off = ((tag >>> 5) << 8) | src[p++];
      } else if (t === 2) {
        n = (tag >>> 2) + 1;
        off = src[p] | (src[p + 1] << 8);
        p += 2;
      } else {
        n = (tag >>> 2) + 1;
        off = (src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24)) >>> 0;
        p += 4;
      }
      if (off === 0 || off > o) throw new Error('snappy: bad copy');
      if (off >= n) out.copyWithin(o, o - off, o - off + n);
      else for (let i = 0; i < n; i++) out[o + i] = out[o + i - off];
      o += n;
    }
  }
  if (o !== out.length) throw new Error('snappy: short data');
  return out;
}

/** Snappy compression (greedy, 4-byte hash): what HAP writers use for the second stage. */
export function snappyCompress(src: Uint8Array): Uint8Array {
  const out: number[] = [];
  let n = src.length;
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  const table = new Int32Array(1 << 14).fill(-1);
  const hash = (i: number) => (Math.imul(src[i] | (src[i + 1] << 8) | (src[i + 2] << 16) | (src[i + 3] << 24), 0x1e35a7bd) >>> 18) & 0x3fff;
  const literal = (s: number, e: number) => {
    while (s < e) {
      const len = Math.min(65536, e - s);
      const l = len - 1;
      if (l < 60) out.push(l << 2);
      else if (l < 256) out.push(60 << 2, l);
      else out.push(61 << 2, l & 0xff, l >>> 8);
      for (let i = 0; i < len; i++) out.push(src[s + i]);
      s += len;
    }
  };
  let i = 0, lit = 0;
  while (i + 4 <= src.length) {
    const h = hash(i);
    const cand = table[h];
    table[h] = i;
    if (cand >= 0 && i - cand <= 65535 && src[cand] === src[i] && src[cand + 1] === src[i + 1] && src[cand + 2] === src[i + 2] && src[cand + 3] === src[i + 3]) {
      literal(lit, i);
      let len = 4;
      while (i + len < src.length && src[cand + len] === src[i + len] && len < 64) len++;
      const off = i - cand;
      if (len < 12 && off < 2048 && len >= 4) out.push(1 | ((len - 4) << 2) | ((off >>> 8) << 5), off & 0xff);
      else out.push(2 | ((len - 1) << 2), off & 0xff, off >>> 8);
      i += len;
      lit = i;
    } else i++;
  }
  literal(lit, src.length);
  return Uint8Array.from(out);
}

// ---------------------------------------------------------------- HAP frames

export type HapFormat = 'dxt1' | 'dxt5' | 'ycocg' | 'rgtc1' | 'bc7' | 'bc6u' | 'bc6s';
export interface HapTexture {
  format: HapFormat;
  data: Uint8Array;
}

const FORMATS: Record<number, HapFormat> = { 0xb: 'dxt1', 0xe: 'dxt5', 0xf: 'ycocg', 0x1: 'rgtc1', 0xc: 'bc7', 0x2: 'bc6u', 0x3: 'bc6s' };

function section(b: Uint8Array, p: number): { type: number; start: number; size: number } {
  const size = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16);
  const type = b[p + 3];
  if (size === 0) return { type, start: p + 8, size: (b[p + 4] | (b[p + 5] << 8) | (b[p + 6] << 16) | (b[p + 7] << 24)) >>> 0 };
  return { type, start: p + 4, size };
}

/** Decodes one HAP frame into its texture(s): two for HAP Q Alpha (colour, then alpha). */
export function decodeHapFrame(b: Uint8Array): HapTexture[] {
  const top = section(b, 0);
  if (top.type === 0x0d) {
    const out: HapTexture[] = [];
    for (let p = top.start; p < top.start + top.size;) {
      const s = section(b, p);
      out.push(texSection(b, s));
      p = s.start + s.size;
    }
    return out;
  }
  return [texSection(b, top)];
}

function texSection(b: Uint8Array, s: { type: number; start: number; size: number }): HapTexture {
  const format = FORMATS[s.type & 0x0f];
  if (!format) throw new Error(`HAP: unknown texture format 0x${s.type.toString(16)}`);
  const payload = b.subarray(s.start, s.start + s.size);
  const comp = s.type & 0xf0;
  if (comp === 0xa0) return { format, data: payload };
  if (comp === 0xb0) return { format, data: snappyDecompress(payload) };
  if (comp === 0xc0) return { format, data: complexChunks(payload) };
  throw new Error(`HAP: unknown compressor 0x${comp.toString(16)}`);
}

/** "Complex" frames: chunks compressed one by one, listed in decode instructions. */
function complexChunks(b: Uint8Array): Uint8Array {
  const ins = section(b, 0);
  if (ins.type !== 0x01) throw new Error('HAP: missing decode instructions');
  let compressors: Uint8Array | null = null;
  let sizes: number[] = [];
  let offsets: number[] | null = null;
  for (let p = ins.start; p < ins.start + ins.size;) {
    const s = section(b, p);
    const d = new DataView(b.buffer, b.byteOffset + s.start, s.size);
    if (s.type === 0x02) compressors = b.subarray(s.start, s.start + s.size);
    else if (s.type === 0x03) sizes = Array.from({ length: s.size / 4 }, (_, i) => d.getUint32(i * 4, true));
    else if (s.type === 0x04) offsets = Array.from({ length: s.size / 4 }, (_, i) => d.getUint32(i * 4, true));
    p = s.start + s.size;
  }
  if (!compressors || sizes.length !== compressors.length) throw new Error('HAP: bad decode instructions');
  const base = ins.start + ins.size;
  const parts: Uint8Array[] = [];
  let pos = base, total = 0;
  for (let i = 0; i < sizes.length; i++) {
    const at = offsets ? base + offsets[i] : pos;
    const chunk = b.subarray(at, at + sizes[i]);
    const part = compressors[i] === 0x0b ? snappyDecompress(chunk) : chunk;
    parts.push(part);
    total += part.length;
    pos = at + sizes[i];
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** A HAP frame of one texture (for writing HAP files): DXT1 or DXT5 data, Snappy-compressed. */
export function encodeHapFrame(data: Uint8Array, format: 'dxt1' | 'dxt5', snappy = true): Uint8Array {
  const fmt = format === 'dxt1' ? 0x0b : 0x0e;
  const body = snappy ? snappyCompress(data) : data;
  const type = (snappy ? 0xb0 : 0xa0) | fmt;
  const big = body.length > 0xffffff;
  const out = new Uint8Array(body.length + (big ? 8 : 4));
  if (big) {
    out.set([0, 0, 0, type, body.length & 0xff, (body.length >>> 8) & 0xff, (body.length >>> 16) & 0xff, body.length >>> 24]);
    out.set(body, 8);
  } else {
    out.set([body.length & 0xff, (body.length >>> 8) & 0xff, body.length >>> 16, type]);
    out.set(body, 4);
  }
  return out;
}

// ---------------------------------------------------------------- block textures on the CPU

const rgb565 = (c: number, out: number[]) => {
  out[0] = (((c >>> 11) & 31) * 527 + 23) >>> 6;
  out[1] = (((c >>> 5) & 63) * 259 + 33) >>> 6;
  out[2] = ((c & 31) * 527 + 23) >>> 6;
};

/** Decodes block-compressed data (DXT1, DXT5 or BC4) into RGBA8 rows, top row first. */
export function decodeBlocks(format: HapFormat, data: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  const bsize = format === 'dxt1' || format === 'rgtc1' ? 8 : 16;
  const c0 = [0, 0, 0], c1 = [0, 0, 0];
  const pal = new Uint8Array(16);
  const alpha = new Uint8Array(8);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const o = (by * bw + bx) * bsize;
    if (format === 'rgtc1') {
      bc4(data, o, alpha);
      for (let i = 0; i < 16; i++) {
        const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
        if (x >= w || y >= h) continue;
        const bit = i * 3;
        const idx = Number((readBits48(data, o + 2) >> BigInt(bit)) & 7n);
        const p = (y * w + x) * 4;
        out[p] = out[p + 1] = out[p + 2] = alpha[idx];
        out[p + 3] = 255;
      }
      continue;
    }
    const co = bsize === 16 ? o + 8 : o;
    const a0 = data[co] | (data[co + 1] << 8), a1 = data[co + 2] | (data[co + 3] << 8);
    rgb565(a0, c0);
    rgb565(a1, c1);
    for (let k = 0; k < 3; k++) {
      pal[k] = c0[k];
      pal[4 + k] = c1[k];
      if (a0 > a1 || bsize === 16) {
        pal[8 + k] = (2 * c0[k] + c1[k] + 1) / 3;
        pal[12 + k] = (c0[k] + 2 * c1[k] + 1) / 3;
      } else {
        pal[8 + k] = (c0[k] + c1[k]) >>> 1;
        pal[12 + k] = 0;
      }
    }
    pal[3] = pal[7] = pal[11] = 255;
    pal[15] = a0 > a1 || bsize === 16 ? 255 : 0;
    if (bsize === 16) bc4(data, o, alpha);
    const bits = data[co + 4] | (data[co + 5] << 8) | (data[co + 6] << 16) | (data[co + 7] << 24);
    const abits = bsize === 16 ? readBits48(data, o + 2) : 0n;
    for (let i = 0; i < 16; i++) {
      const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
      if (x >= w || y >= h) continue;
      const idx = (bits >>> (i * 2)) & 3;
      const p = (y * w + x) * 4;
      out[p] = pal[idx * 4];
      out[p + 1] = pal[idx * 4 + 1];
      out[p + 2] = pal[idx * 4 + 2];
      out[p + 3] = bsize === 16 ? alpha[Number((abits >> BigInt(i * 3)) & 7n)] : pal[idx * 4 + 3];
    }
  }
  return out;
}

function readBits48(d: Uint8Array, o: number): bigint {
  let v = 0n;
  for (let i = 5; i >= 0; i--) v = (v << 8n) | BigInt(d[o + i]);
  return v;
}

function bc4(d: Uint8Array, o: number, a: Uint8Array) {
  const a0 = d[o], a1 = d[o + 1];
  a[0] = a0;
  a[1] = a1;
  if (a0 > a1) for (let i = 1; i < 7; i++) a[i + 1] = ((7 - i) * a0 + i * a1 + 3) / 7;
  else {
    for (let i = 1; i < 5; i++) a[i + 1] = ((5 - i) * a0 + i * a1 + 2) / 5;
    a[6] = 0;
    a[7] = 255;
  }
}

/** Scaled YCoCg (HAP Q texture values) to RGB, as the reference shader does. */
export function ycocgToRgb(px: Uint8Array) {
  for (let i = 0; i < px.length; i += 4) {
    const co = px[i] / 255 - 128 / 255, cg = px[i + 1] / 255 - 128 / 255, s = (px[i + 2] / 255) * (255 / 8) + 1, y = px[i + 3] / 255;
    const r = y + co / s - cg / s, g = y + cg / s, b = y - co / s - cg / s;
    px[i] = Math.max(0, Math.min(255, Math.round(r * 255)));
    px[i + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
    px[i + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
    px[i + 3] = 255;
  }
}

// ---------------------------------------------------------------- DXT encoding (for converting to HAP)

/**
 * DXT1/DXT5 encoder: per 4×4 block, the colour line along the principal axis of the block's
 * colours, end points refined once by least squares. RGBA8 input, top row first.
 */
export function encodeBlocks(rgba: Uint8Array, w: number, h: number, format: 'dxt1' | 'dxt5'): Uint8Array {
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  const bsize = format === 'dxt1' ? 8 : 16;
  const out = new Uint8Array(bw * bh * bsize);
  const px = new Float32Array(48);
  const al = new Uint8Array(16);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    for (let i = 0; i < 16; i++) {
      const x = Math.min(w - 1, bx * 4 + (i & 3)), y = Math.min(h - 1, by * 4 + (i >> 2));
      const p = (y * w + x) * 4;
      px[i * 3] = rgba[p];
      px[i * 3 + 1] = rgba[p + 1];
      px[i * 3 + 2] = rgba[p + 2];
      al[i] = rgba[p + 3];
    }
    const o = (by * bw + bx) * bsize;
    if (format === 'dxt5') encodeAlpha(al, out, o);
    encodeColor(px, out, o + bsize - 8);
  }
  return out;
}

const to565 = (r: number, g: number, b: number) => ((Math.round(Math.max(0, Math.min(255, r)) * 31 / 255) << 11) | (Math.round(Math.max(0, Math.min(255, g)) * 63 / 255) << 5) | Math.round(Math.max(0, Math.min(255, b)) * 31 / 255));

function encodeColor(px: Float32Array, out: Uint8Array, o: number) {
  let mr = 0, mg = 0, mb = 0;
  for (let i = 0; i < 16; i++) {
    mr += px[i * 3];
    mg += px[i * 3 + 1];
    mb += px[i * 3 + 2];
  }
  mr /= 16; mg /= 16; mb /= 16;
  // Covariance, principal axis by power iteration.
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (let i = 0; i < 16; i++) {
    const r = px[i * 3] - mr, g = px[i * 3 + 1] - mg, b = px[i * 3 + 2] - mb;
    xx += r * r; xy += r * g; xz += r * b; yy += g * g; yz += g * b; zz += b * b;
  }
  let vx = 1, vy = 1, vz = 1;
  for (let k = 0; k < 6; k++) {
    const nx = xx * vx + xy * vy + xz * vz, ny = xy * vx + yy * vy + yz * vz, nz = xz * vx + yz * vy + zz * vz;
    const len = Math.hypot(nx, ny, nz) || 1;
    vx = nx / len; vy = ny / len; vz = nz / len;
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 16; i++) {
    const t = (px[i * 3] - mr) * vx + (px[i * 3 + 1] - mg) * vy + (px[i * 3 + 2] - mb) * vz;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  let a = to565(mr + vx * hi, mg + vy * hi, mb + vz * hi);
  let b2 = to565(mr + vx * lo, mg + vy * lo, mb + vz * lo);
  if (a < b2) [a, b2] = [b2, a];
  const c0 = [0, 0, 0], c1 = [0, 0, 0];
  rgb565(a, c0);
  rgb565(b2, c1);
  const pal = [c0, c1, c0.map((v, k) => (2 * v + c1[k]) / 3), c0.map((v, k) => (v + 2 * c1[k]) / 3)];
  let bits = 0;
  for (let i = 0; i < 16; i++) {
    let best = 0, bd = Infinity;
    for (let k = 0; k < 4; k++) {
      const d = (px[i * 3] - pal[k][0]) ** 2 + (px[i * 3 + 1] - pal[k][1]) ** 2 + (px[i * 3 + 2] - pal[k][2]) ** 2;
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    bits |= best << (i * 2);
  }
  if (a === b2) bits = 0;
  out[o] = a & 0xff; out[o + 1] = a >>> 8; out[o + 2] = b2 & 0xff; out[o + 3] = b2 >>> 8;
  out[o + 4] = bits & 0xff; out[o + 5] = (bits >>> 8) & 0xff; out[o + 6] = (bits >>> 16) & 0xff; out[o + 7] = bits >>> 24;
}

function encodeAlpha(al: Uint8Array, out: Uint8Array, o: number) {
  let lo = 255, hi = 0;
  for (let i = 0; i < 16; i++) {
    if (al[i] < lo) lo = al[i];
    if (al[i] > hi) hi = al[i];
  }
  out[o] = hi;
  out[o + 1] = lo;
  const pal = [hi, lo];
  for (let i = 1; i < 7; i++) pal.push(hi > lo ? ((7 - i) * hi + i * lo + 3) / 7 : hi);
  let bits = 0n;
  for (let i = 0; i < 16; i++) {
    let best = 0, bd = Infinity;
    for (let k = 0; k < 8; k++) {
      const d = Math.abs(al[i] - pal[k]);
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    bits |= BigInt(best) << BigInt(i * 3);
  }
  for (let i = 0; i < 6; i++) out[o + 2 + i] = Number((bits >> BigInt(i * 8)) & 0xffn);
}

// ---------------------------------------------------------------- the player

const VERT = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const FRAG = `
precision highp float;
uniform sampler2D map;
uniform sampler2D alphaMap;
uniform int mode;
uniform vec2 scale;
varying vec2 vUv;
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  // HAP frames start with the top row; render targets start with the bottom one.
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y) * scale;
  vec4 c = texture2D(map, uv);
  if (mode == 1 || mode == 2) {
    vec4 s = c + vec4(-0.50196078431373, -0.50196078431373, 0.0, 0.0);
    float k = s.z * (255.0 / 8.0) + 1.0;
    float co = s.x / k, cg = s.y / k, y = s.w;
    c = vec4(y + co - cg, y + cg, y - co - cg, 1.0);
    if (mode == 2) c.a = texture2D(alphaMap, uv).r;
  } else if (mode == 3) {
    c = vec4(1.0, 1.0, 1.0, c.r);
  }
  gl_FragColor = vec4(toLinear(clamp(c.rgb, 0.0, 1.0)), c.a);
}`;

interface Pending {
  index: number;
  promise: Promise<HapTexture[] | null>;
}

/** Plays a HAP movie into a render target (linear colour, like the other sources). */
export class HapPlayer {
  index: HapIndex | null = null;
  error = '';
  readonly ready: Promise<boolean>;
  private read: ReadRange;
  private target: THREE.WebGLRenderTarget | null = null;
  private tex: THREE.Texture | null = null;
  private alphaTex: THREE.Texture | null = null;
  private mat: THREE.ShaderMaterial | null = null;
  private quad: THREE.Mesh | null = null;
  private scene = new THREE.Scene();
  private cam = new THREE.Camera();
  private shown = -1;
  private cache = new Map<number, HapTexture[]>();
  private pending = new Map<number, Pending>();
  private gpu: { s3tc: boolean; bptc: boolean; rgtc: boolean } | null = null;
  private warned = false;
  private lastWant = -1;
  private loadMs = 40;

  constructor(readonly url: string, read?: ReadRange) {
    // Visible to tests and the console: what each HAP player is doing.
    ((globalThis as any).__hap ??= new Set<HapPlayer>()).add(this);
    this.read = read ?? httpRange(url);
    this.ready = readIndex(this.read).then((ix) => {
      this.index = ix;
      if (!ix) this.error = 'not a HAP movie';
      return !!ix;
    }).catch((e) => {
      this.error = String((e as Error).message ?? e);
      return false;
    });
  }

  get width() {
    return this.index?.width ?? 0;
  }
  get height() {
    return this.index?.height ?? 0;
  }
  get duration() {
    return this.index?.duration ?? 0;
  }

  /** The frame shown at `time` seconds. */
  frameAt(time: number): number {
    const ix = this.index;
    if (!ix || !ix.times.length) return 0;
    let lo = 0, hi = ix.times.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ix.times[mid] <= time + 1e-6) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private load(i: number): Promise<HapTexture[] | null> {
    const ix = this.index!;
    const have = this.pending.get(i);
    if (have) return have.promise;
    const t0 = performance.now();
    const promise = this.read(ix.offsets[i], ix.offsets[i] + ix.sizes[i]).then(({ bytes }) => {
      const t = decodeHapFrame(bytes);
      this.cache.set(i, t);
      // How long a frame takes to arrive (smoothed), to read far enough ahead.
      this.loadMs = this.loadMs * 0.8 + (performance.now() - t0) * 0.2;
      return t;
    }).catch((e) => {
      this.error = String((e as Error).message ?? e);
      return null;
    }).finally(() => this.pending.delete(i));
    this.pending.set(i, { index: i, promise });
    return promise;
  }

  /**
   * Draws the frame for `time` (seconds; `rate` says which frames to read ahead) and returns the
   * texture, or null before the first frame arrives.
   */
  render(r: THREE.WebGLRenderer, time: number, rate = 1): THREE.Texture | null {
    if (this.error && !this.warned) {
      this.warned = true;
      console.warn(`HAP movie: ${this.error}`);
    }
    const ix = this.index;
    if (!ix) return null;
    const want = this.frameAt(Math.max(0, Math.min(time, ix.duration - 1e-4)));
    this.lastWant = want;
    // Read ahead in the direction of play, by as many frames as reading one takes; keep the
    // cache small.
    const dir = rate < 0 ? -1 : 1;
    const n = ix.offsets.length;
    const lead = rate === 0 ? 0 : Math.min(30, Math.ceil((this.loadMs / 1000) * ix.fps * Math.abs(rate)));
    const ahead = rate === 0 ? 0 : 3;
    for (let k = 0; k <= lead + ahead && this.pending.size < 6; k++) {
      // The frame wanted now first, then the ones playing will reach once they are read.
      const i = k === 0 ? want : want + (lead + k - 1) * dir;
      const j = rate !== 0 && ix.duration > 0 ? ((i % n) + n) % n : i;
      if (j >= 0 && j < n && !this.cache.has(j)) void this.load(j);
    }
    for (const k of this.cache.keys()) if (Math.abs(k - want) > lead + 12 && Math.abs(k - want) < n - lead - 12) this.cache.delete(k);
    // The wanted frame, or the nearest one already read on the way to it (frames are dropped,
    // never waited for).
    let pick = this.cache.has(want) ? want : -1;
    if (pick < 0) {
      let best = Infinity;
      for (const k of this.cache.keys()) {
        const d = (want - k) * dir;
        if (d >= 0 && d < best && (this.shown < 0 || (k - this.shown) * dir > 0 || Math.abs(want - this.shown) > lead + 12)) {
          best = d;
          pick = k;
        }
      }
    }
    if (pick >= 0 && pick !== this.shown) {
      this.upload(r, this.cache.get(pick)!);
      this.shown = pick;
    }
    return this.shown >= 0 && this.target ? this.target.texture : null;
  }

  private upload(r: THREE.WebGLRenderer, frame: HapTexture[]) {
    const ix = this.index!;
    const w4 = Math.ceil(ix.width / 4) * 4, h4 = Math.ceil(ix.height / 4) * 4;
    if (!this.gpu) this.gpu = { s3tc: r.extensions.has('WEBGL_compressed_texture_s3tc'), bptc: r.extensions.has('EXT_texture_compression_bptc'), rgtc: r.extensions.has('EXT_texture_compression_rgtc') };
    const tex = (t: HapTexture, old: THREE.Texture | null): THREE.Texture => {
      const gpuOk = (t.format === 'dxt1' || t.format === 'dxt5' || t.format === 'ycocg') ? this.gpu!.s3tc : t.format === 'rgtc1' ? this.gpu!.rgtc : this.gpu!.bptc;
      if (gpuOk) {
        const fmt = t.format === 'dxt1' ? THREE.RGB_S3TC_DXT1_Format : t.format === 'dxt5' || t.format === 'ycocg' ? THREE.RGBA_S3TC_DXT5_Format
          : t.format === 'rgtc1' ? THREE.RED_RGTC1_Format : t.format === 'bc7' ? THREE.RGBA_BPTC_Format : THREE.RGB_BPTC_UNSIGNED_Format;
        if (old instanceof THREE.CompressedTexture && old.format === fmt && old.image.width === w4) {
          old.mipmaps = [{ data: t.data, width: w4, height: h4 }] as any;
          old.needsUpdate = true;
          return old;
        }
        old?.dispose();
        const ct = new THREE.CompressedTexture([{ data: t.data, width: w4, height: h4 }] as any, w4, h4, fmt as any);
        ct.minFilter = THREE.LinearFilter;
        ct.magFilter = THREE.LinearFilter;
        ct.generateMipmaps = false;
        ct.needsUpdate = true;
        return ct;
      }
      if (t.format === 'bc7' || t.format === 'bc6u' || t.format === 'bc6s') throw new Error('this graphics card cannot show HAP R or HAP HDR');
      // Without the extension: decode the blocks here.
      const px = decodeBlocks(t.format, t.data, w4, h4);
      if (old instanceof THREE.DataTexture && old.image.width === w4) {
        (old.image.data as Uint8Array).set(px);
        old.needsUpdate = true;
        return old;
      }
      old?.dispose();
      const dt = new THREE.DataTexture(px, w4, h4, THREE.RGBAFormat);
      dt.minFilter = THREE.LinearFilter;
      dt.magFilter = THREE.LinearFilter;
      dt.needsUpdate = true;
      return dt;
    };
    try {
      this.tex = tex(frame[0], this.tex);
      if (frame[1]) this.alphaTex = tex(frame[1], this.alphaTex);
    } catch (e) {
      this.error = String((e as Error).message ?? e);
      return;
    }
    if (!this.target || this.target.width !== ix.width || this.target.height !== ix.height) {
      this.target?.dispose();
      this.target = new THREE.WebGLRenderTarget(ix.width, ix.height, { type: THREE.HalfFloatType, depthBuffer: false });
      this.target.texture.minFilter = THREE.LinearFilter;
      this.target.texture.magFilter = THREE.LinearFilter;
    }
    if (!this.mat) {
      this.mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { map: { value: null }, alphaMap: { value: null }, mode: { value: 0 }, scale: { value: new THREE.Vector2(1, 1) } }, depthTest: false, depthWrite: false });
      this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
      this.quad.frustumCulled = false;
      this.scene.add(this.quad);
    }
    const f = frame[0].format;
    this.mat.uniforms.map.value = this.tex;
    this.mat.uniforms.alphaMap.value = this.alphaTex;
    this.mat.uniforms.mode.value = f === 'ycocg' ? (frame[1] ? 2 : 1) : f === 'rgtc1' ? 3 : 0;
    this.mat.uniforms.scale.value.set(ix.width / w4, ix.height / h4);
    const prev = r.getRenderTarget();
    r.setRenderTarget(this.target);
    r.render(this.scene, this.cam);
    r.setRenderTarget(prev);
  }

  /** For tests and the console. */
  get state() {
    return { url: this.url, frames: this.index?.offsets.length ?? 0, want: this.lastWant, shown: this.shown, cached: [...this.cache.keys()], pending: [...this.pending.keys()], error: this.error, gpu: this.gpu };
  }

  dispose() {
    (globalThis as any).__hap?.delete(this);
    this.target?.dispose();
    this.tex?.dispose();
    this.alphaTex?.dispose();
    this.mat?.dispose();
    this.quad?.geometry.dispose();
    this.cache.clear();
  }
}

/** A frame of a HAP movie as a picture (for thumbnails): decoded here, no graphics card needed. */
export async function hapPoster(url: string, at = 0.5, maxWidth = 320): Promise<HTMLCanvasElement | null> {
  const read = httpRange(url);
  const ix = await readIndex(read);
  if (!ix) return null;
  const i = Math.min(ix.offsets.length - 1, Math.max(0, Math.round(at * ix.fps)));
  const { bytes } = await read(ix.offsets[i], ix.offsets[i] + ix.sizes[i]);
  const tex = decodeHapFrame(bytes);
  if (tex[0].format === 'bc7' || tex[0].format === 'bc6u' || tex[0].format === 'bc6s') return null;
  const w4 = Math.ceil(ix.width / 4) * 4, h4 = Math.ceil(ix.height / 4) * 4;
  const px = decodeBlocks(tex[0].format, tex[0].data, w4, h4);
  if (tex[0].format === 'ycocg') ycocgToRgb(px);
  if (tex[1]) {
    const a = decodeBlocks(tex[1].format, tex[1].data, w4, h4);
    for (let k = 0; k < w4 * h4; k++) px[k * 4 + 3] = a[k * 4];
  }
  const full = document.createElement('canvas');
  full.width = w4;
  full.height = h4;
  full.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(px), w4, h4), 0, 0);
  const k = Math.min(1, maxWidth / ix.width);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(ix.width * k));
  out.height = Math.max(1, Math.round(ix.height * k));
  out.getContext('2d')!.drawImage(full, 0, 0, ix.width, ix.height, 0, 0, out.width, out.height);
  return out;
}

/** Probes a movie file: its HAP index, or null for other movies. */
export async function probeHap(url: string): Promise<HapIndex | null> {
  try {
    return await readIndex(httpRange(url));
  } catch {
    return null;
  }
}
