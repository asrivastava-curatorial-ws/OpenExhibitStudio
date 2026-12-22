import { describe, expect, it } from 'vitest';
import { BeatTracker, OnsetDetector } from '../../src/engine/live/beat';

/** A made-up drum track: kick on every beat, hi-hat between, a snare on 2 and 4, some noise. */
function track(bpm: number, seconds: number, rate = 48000, offset = 0.13, seed = 7) {
  const n = Math.round(seconds * rate);
  const out = new Float32Array(n);
  let r = seed;
  const rnd = () => ((r = (Math.imul(r, 1103515245) + 12345) >>> 0) / 0xffffffff) * 2 - 1;
  const beat = 60 / bpm;
  for (let i = 0; i < n; i++) out[i] = rnd() * 0.02;
  const hit = (t: number, f: number, len: number, amp: number, noise = 0) => {
    const i0 = Math.round(t * rate);
    for (let i = 0; i < len * rate && i0 + i < n; i++) {
      const tt = i / rate;
      out[i0 + i] += amp * Math.exp(-tt / (len / 4)) * ((1 - noise) * Math.sin(2 * Math.PI * f * tt) + noise * rnd());
    }
  };
  for (let k = 0; offset + k * beat < seconds; k++) {
    const t = offset + k * beat;
    hit(t, 55, 0.15, 0.9);
    hit(t + beat / 2, 8000, 0.04, 0.2, 1);
    if (k % 2 === 1) hit(t, 200, 0.1, 0.4, 0.7);
  }
  return out;
}

function run(bpm: number, seconds = 10, rate = 48000, offset = 0.13) {
  const det = new OnsetDetector(rate, 512);
  const tr = new BeatTracker(det.fps);
  const s = track(bpm, seconds, rate, offset);
  // In chunks, as the sound card gives them.
  for (let i = 0; i < s.length; i += 1024) for (const o of det.push(s.subarray(i, i + 1024))) tr.add(o);
  const est = tr.estimate()!;
  // Time of the newest frame's end, and of the beat the tracker found.
  const end = (tr.frames * 512) / rate;
  const beatTime = end - est.since / det.fps;
  const period = 60 / bpm;
  const err = (((beatTime - offset) % period) + period) % period;
  return { est, phaseError: Math.min(err, period - err) };
}

describe('beats in sound', () => {
  it('finds the tempo of drum tracks from 90 to 150 BPM', () => {
    for (const bpm of [90, 100, 120, 128, 140, 150]) {
      const { est } = run(bpm);
      expect(Math.abs(est.bpm - bpm), `${bpm} → ${est.bpm}`).toBeLessThan(1);
      expect(est.confidence).toBeGreaterThan(0.1);
    }
  });

  it('puts the beat where the kicks are (within 25 ms)', () => {
    for (const [bpm, off] of [[128, 0.13], [100, 0.31], [140, 0.05]] as const) {
      const { phaseError } = run(bpm, 10, 48000, off);
      expect(phaseError * 1000, `${bpm}`).toBeLessThan(25);
    }
  });

  it('is unsure about noise', () => {
    const det = new OnsetDetector(44100, 512);
    const tr = new BeatTracker(det.fps);
    let r = 3;
    const s = new Float32Array(44100 * 9).map(() => ((r = (Math.imul(r, 1103515245) + 12345) >>> 0) / 0xffffffff - 0.5) * 0.3);
    for (const o of det.push(s)) tr.add(o);
    const est = tr.estimate();
    expect(est === null || est.confidence < 0.15).toBe(true);
  });
});
