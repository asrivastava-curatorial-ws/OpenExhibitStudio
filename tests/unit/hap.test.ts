// HAP movies: made with ffmpeg (skipped where it has no HAP encoder), read and decoded here, and
// compared with ffmpeg's own decoding.
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeBlocks, decodeHapFrame, encodeBlocks, encodeHapFrame, readIndex, snappyCompress, snappyDecompress, ycocgToRgb, type ReadRange } from '../../src/engine/live/hap';

const ffmpeg = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
const have = ffmpeg.status === 0 && /\bhap\b/.test(ffmpeg.stdout);
const dir = mkdtempSync(join(tmpdir(), 'oex-hap-'));

function fileRange(path: string): ReadRange {
  const buf = new Uint8Array(readFileSync(path));
  return async (s, e) => ({ bytes: buf.subarray(s, Math.min(e, buf.length)), total: buf.length });
}

function make(name: string, args: string[], size = '160x90') {
  const out = join(dir, name);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=25`, '-t', '1', ...args, out]);
  return out;
}

function reference(path: string, frame: number, w: number, h: number): Uint8Array {
  const raw = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', path, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
  expect(raw.length).toBe(w * h * 4);
  return new Uint8Array(raw);
}

/** Mean absolute difference of the RGB channels, and the share of pixels off by more than `tol`. */
function compare(a: Uint8Array, b: Uint8Array, w: number, h: number, alpha = false) {
  let sum = 0, bad = 0;
  for (let i = 0; i < w * h; i++) {
    let worst = 0;
    for (let k = 0; k < (alpha ? 4 : 3); k++) {
      const d = Math.abs(a[i * 4 + k] - b[i * 4 + k]);
      sum += d;
      worst = Math.max(worst, d);
    }
    if (worst > 8) bad++;
  }
  return { mean: sum / (w * h * (alpha ? 4 : 3)), bad: bad / (w * h) };
}

/** Decoded pixels of a frame, cropped from the padded texture to the movie size. */
async function decode(path: string, frame: number) {
  const ix = (await readIndex(fileRange(path)))!;
  const buf = new Uint8Array(readFileSync(path));
  const tex = decodeHapFrame(buf.subarray(ix.offsets[frame], ix.offsets[frame] + ix.sizes[frame]));
  const w4 = Math.ceil(ix.width / 4) * 4, h4 = Math.ceil(ix.height / 4) * 4;
  const px = decodeBlocks(tex[0].format, tex[0].data, w4, h4);
  if (tex[0].format === 'ycocg') ycocgToRgb(px);
  if (tex[1]) {
    const a = decodeBlocks(tex[1].format, tex[1].data, w4, h4);
    for (let i = 0; i < w4 * h4; i++) px[i * 4 + 3] = a[i * 4];
  }
  const out = new Uint8Array(ix.width * ix.height * 4);
  for (let y = 0; y < ix.height; y++) out.set(px.subarray(y * w4 * 4, y * w4 * 4 + ix.width * 4), y * ix.width * 4);
  return { ix, tex, px: out };
}

describe('HAP', () => {
  it('compresses and decompresses Snappy', () => {
    const src = new Uint8Array(20000);
    for (let i = 0; i < src.length; i++) src[i] = i % 97 < 50 ? (i * 7) & 0xff : 3;
    const c = snappyCompress(src);
    expect(c.length).toBeLessThan(src.length / 2);
    expect(snappyDecompress(c)).toEqual(src);
    const rnd = new Uint8Array(5000).map((_, i) => (Math.imul(i + 1, 2654435761) >>> 24) & 0xff);
    expect(snappyDecompress(snappyCompress(rnd))).toEqual(rnd);
  });

  it('encodes DXT1 and DXT5 close to the picture', () => {
    const w = 64, h = 32;
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      rgba.set([x * 4, y * 8, 255 - x * 4, (x + y) * 3], p);
    }
    for (const f of ['dxt1', 'dxt5'] as const) {
      const back = decodeBlocks(f, encodeBlocks(rgba, w, h, f), w, h);
      const { mean } = compare(back, rgba, w, h, f === 'dxt5');
      expect(mean, f).toBeLessThan(4);
    }
    // A frame written for a HAP file decodes back to the same blocks.
    const blocks = encodeBlocks(rgba, w, h, 'dxt5');
    expect(decodeHapFrame(encodeHapFrame(blocks, 'dxt5'))[0]).toEqual({ format: 'dxt5', data: blocks });
  });

  it.skipIf(!have)('reads HAP, HAP Alpha and HAP Q movies like ffmpeg does', async () => {
    const cases = [
      { name: 'hap.mov', args: ['-c:v', 'hap', '-format', 'hap'], fmt: 'dxt1', tol: 1 },
      { name: 'hap-chunks.mov', args: ['-c:v', 'hap', '-format', 'hap', '-chunks', '4'], fmt: 'dxt1', tol: 1 },
      { name: 'hap-plain.mov', args: ['-c:v', 'hap', '-format', 'hap', '-compressor', 'none'], fmt: 'dxt1', tol: 1 },
      { name: 'hap-alpha.mov', args: ['-pix_fmt', 'rgba', '-c:v', 'hap', '-format', 'hap_alpha'], fmt: 'dxt5', tol: 1 },
      { name: 'hapq.mov', args: ['-c:v', 'hap', '-format', 'hap_q'], fmt: 'ycocg', tol: 3 },
      { name: 'hap-faststart.mov', args: ['-c:v', 'hap', '-format', 'hap', '-movflags', '+faststart'], fmt: 'dxt1', tol: 1 },
    ];
    for (const c of cases) {
      const path = make(c.name, c.args, '160x92');
      const { ix, tex, px } = await decode(path, 12);
      expect(ix.width, c.name).toBe(160);
      expect(ix.height).toBe(92);
      expect(ix.offsets.length).toBe(25);
      expect(Math.abs(ix.duration - 1)).toBeLessThan(0.05);
      expect(Math.abs(ix.times[12] - 12 / 25)).toBeLessThan(1e-6);
      expect(tex[0].format).toBe(c.fmt);
      const ref = reference(path, 12, 160, 92);
      const { mean, bad } = compare(px, ref, 160, 92);
      expect(mean, `${c.name} mean`).toBeLessThan(c.tol);
      expect(bad, `${c.name} pixels off`).toBeLessThan(0.01);
    }
  }, 60000);
});
