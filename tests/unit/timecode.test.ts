import { describe, expect, it } from 'vitest';
import { fromFrames, parseTc, rateOf, tcLabel, timecodeAt, toFrames } from '../../src/shared/timecode';
import { LtcDecoder, encodeLtc, ltcSeconds, type LtcFrame } from '../../src/engine/live/ltc';
import { clipTime, tempoOf } from '../../src/engine/live/timing';
import type { Clip, Composition } from '../../src/shared/model';

const DF = 30000 / 1001;

describe('SMPTE arithmetic', () => {
  it('counts drop-frame labels like the core', () => {
    expect(toFrames(0, 1, 0, 2, DF, true)).toBe(1800);
    expect(fromFrames(1800, DF, true)).toEqual([0, 1, 0, 2]);
    expect(fromFrames(1799, DF, true)).toEqual([0, 0, 59, 29]);
    expect(toFrames(0, 10, 0, 0, DF, true)).toBe(17982);
    for (const n of [0, 1, 1799, 1800, 17981, 17982, 107892, 2589407]) {
      const [h, m, s, f] = fromFrames(n, DF, true);
      expect(toFrames(h, m, s, f, DF, true)).toBe(n);
    }
    expect(tcLabel(3723 + 4 / 25, 25, false)).toBe('01:02:03:04');
    expect(tcLabel(60.06, DF, true)).toBe('00:01:00;02');
  });
  it('reads typed timecodes and seconds', () => {
    expect(parseTc('01:02:03:04', 25, false)).toBeCloseTo(3723.16, 6);
    expect(parseTc('02:03:04', 25, false)).toBeCloseTo(123.16, 6);
    expect(parseTc('90.5', 25, false)).toBe(90.5);
    expect(parseTc('90s', 25, false)).toBe(90);
    expect(parseTc('00:01:00;02', DF, true)).toBeCloseTo(60.06, 6);
    expect(parseTc('00:00:00:25', 25, false)).toBeNull();
    expect(parseTc('x', 25, false)).toBeNull();
    expect(rateOf(29.97)).toEqual({ fps: DF, df: true });
    expect(timecodeAt({ src: 'internal', run: true, tc: 10, at: 1000, fps: 25, df: false }, 3000)).toBe(12);
    expect(timecodeAt({ src: 'internal', run: false, tc: 10, at: 1000, fps: 25, df: false }, 3000)).toBe(10);
  });
});

function decodeAll(samples: Float32Array, rate: number, chunk = 1024): LtcFrame[] {
  const dec = new LtcDecoder(rate);
  const out: LtcFrame[] = [];
  for (let i = 0; i < samples.length; i += chunk) {
    const part = samples.subarray(i, Math.min(samples.length, i + chunk));
    out.push(...dec.push(part, ((i + part.length - 1) / rate) * 1000));
  }
  return out;
}

describe('LTC', () => {
  it('decodes what it encodes at 25 fps', () => {
    const first = toFrames(1, 0, 0, 0, 25, false);
    // The last frame's final bit ends with the next frame's first edge: 50 frames give 49.
    const frames = decodeAll(encodeLtc(first, 50, 25, false, 48000), 48000);
    expect(frames.length).toBe(49);
    expect(frames[0]).toMatchObject({ h: 1, m: 0, s: 0, f: 0, df: false, fps: 25 });
    expect(frames[48]).toMatchObject({ h: 1, m: 0, s: 1, f: 23 });
    // Each frame ends 40 ms after the one before.
    expect(frames[10].at - frames[9].at).toBeCloseTo(40, 0);
    expect(ltcSeconds(frames[0])).toBeCloseTo(3600.04, 6);
  });
  it('reads 29.97 drop-frame across a minute, quietly and upside down', () => {
    const first = toFrames(0, 0, 59, 25, DF, true);
    const sig = encodeLtc(first, 12, DF, true, 44100, 0.05).map((v, i) => -v + 0.002 * Math.sin(i * 0.37));
    const frames = decodeAll(sig, 44100, 512);
    expect(frames.length).toBeGreaterThanOrEqual(11);
    const labels = frames.map((f) => `${f.m}:${f.s}:${f.f}`);
    expect(labels).toContain('0:59:29');
    expect(labels[labels.indexOf('0:59:29') + 1]).toBe('1:0:2');
    expect(frames[frames.length - 1].fps).toBeCloseTo(DF, 6);
  });
  it('tells 24 and 30 frames a second apart', () => {
    expect(decodeAll(encodeLtc(0, 10, 24, false, 44100), 44100).pop()!.fps).toBe(24);
    expect(decodeAll(encodeLtc(0, 10, 30, false, 48000), 48000).pop()!.fps).toBe(30);
  });
});

describe('timecode clips', () => {
  const comp = { id: 'C', bpm: 120 } as Composition;
  const clip = { id: 'k', source: { type: 'generator' }, transport: { mode: 'timecode', loop: 'once', speed: 1, dir: 1, in: 0, out: 0, beats: 4, duration: 10, tcOffset: 100 } } as unknown as Clip;
  it('plays where the timecode is, and holds when it stops', () => {
    const params = { timecode: { src: 'mtc', run: true, tc: 103, at: 5000, fps: 25, df: false } };
    const ct = clipTime({ clip: 'k', at: 0 }, clip, 6000, tempoOf(comp, params), undefined);
    expect(ct.local).toBeCloseTo(4, 6);
    expect(ct.visible).toBe(true);
    const before = clipTime({ clip: 'k', at: 0 }, clip, 6000, tempoOf(comp, { timecode: { ...params.timecode, tc: 50 } }), undefined);
    expect(before.visible).toBe(false);
    const held = clipTime({ clip: 'k', at: 0 }, clip, 9000, tempoOf(comp, { timecode: { ...params.timecode, run: false } }), undefined);
    expect(held.local).toBeCloseTo(3, 6);
  });
});
