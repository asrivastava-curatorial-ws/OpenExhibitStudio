import { describe, expect, it } from 'vitest';
import { LoudnessMeter, measureLoudness, newFilm, type FilmClip } from '../../src/shared/film';
import { RATE, decodeWav, encodeWav, peaks, pitchShift, stretch } from '../../src/engine/film/dsp';
import { audibleSpan, clipSound, sampleOf, timelineSound, type MediaSound } from '../../src/engine/film/audio';

const sine = (hz: number, seconds: number, amp = 0.5) => {
  const n = Math.round(seconds * RATE);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = amp * Math.sin((2 * Math.PI * hz * i) / RATE);
  return x;
};

/** Frequency from upward zero crossings (skipping the ends). */
function frequency(x: Float32Array): number {
  const a = Math.floor(x.length * 0.1), b = Math.floor(x.length * 0.9);
  let first = -1, last = -1, n = 0;
  for (let i = a + 1; i < b; i++) {
    if (x[i - 1] < 0 && x[i] >= 0) {
      if (first < 0) first = i;
      last = i;
      n++;
    }
  }
  return ((n - 1) * RATE) / (last - first);
}

/** A sound source of numbered samples: left = index / 1e6, right = -left (exact to check where clips read). */
function counting(seconds = 100): MediaSound {
  const total = seconds * RATE;
  return {
    assets: { asset: (id: string) => (id === 'snd' ? { id, kind: 'audio', path: 'assets/snd.wav', duration: seconds } : undefined) },
    async read(_id: string, a: number, n: number) {
      const l = new Float32Array(n), r = new Float32Array(n);
      for (let j = 0; j < n; j++) {
        const i = a + j;
        if (i >= 0 && i < total) {
          l[j] = i / 1e7;
          r[j] = -i / 1e7;
        }
      }
      return [l, r];
    },
  } as unknown as MediaSound;
}

function timeline() {
  const film = newFilm('F', 1920, 1080, 25);
  const tl = film.timelines[0];
  const a = tl.tracks.find((t) => t.kind === 'audio')!.id;
  const mk = (id: string, start: number, length: number, inSec: number, extra: Partial<FilmClip> = {}): FilmClip => ({ id, track: a, start, length, in: inSec, src: { kind: 'media', asset: 'snd' }, ...extra });
  return { film, tl, a, mk };
}

describe('film sound processing', () => {
  it('stretches keeping the pitch, and shifts pitch keeping the length', () => {
    const x = sine(440, 1);
    const [y] = stretch([x], 1.5);
    expect(y.length).toBe(Math.round(x.length * 1.5));
    expect(frequency(y)).toBeCloseTo(440, -1);
    const [z] = stretch([x], 0.5);
    expect(z.length).toBe(x.length / 2);
    expect(Math.abs(frequency(z) - 440)).toBeLessThan(8);
    const [up] = pitchShift([x], 12);
    expect(up.length).toBe(x.length);
    expect(Math.abs(frequency(up) - 880)).toBeLessThan(15);
    const [down] = pitchShift([x], -12);
    expect(Math.abs(frequency(down) - 220)).toBeLessThan(5);
  });

  it('writes and reads WAV files', () => {
    const l = sine(1000, 0.1, 0.9), r = sine(250, 0.1, -0.3);
    for (const bits of [16, 24, 32] as const) {
      const back = decodeWav(encodeWav([l, r], RATE, bits));
      expect(back.rate).toBe(RATE);
      expect(back.channels.length).toBe(2);
      const tol = bits === 16 ? 1e-4 : 1e-6;
      for (let i = 0; i < l.length; i += 97) {
        expect(Math.abs(back.channels[0][i] - l[i])).toBeLessThan(tol);
        expect(Math.abs(back.channels[1][i] - r[i])).toBeLessThan(tol);
      }
    }
  });

  it('measures loudness piece by piece as it does whole', () => {
    // A tone that steps up halfway, so gating and range matter.
    const n = 12 * RATE;
    const l = new Float32Array(n), r = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const amp = i < n / 2 ? 0.05 : 0.3;
      l[i] = amp * Math.sin((2 * Math.PI * 997 * i) / RATE);
      r[i] = amp * Math.sin((2 * Math.PI * 503 * i) / RATE + 1);
    }
    const whole = measureLoudness([l, r], RATE);
    const m = new LoudnessMeter(RATE);
    for (let a = 0; a < n; a += 77777) m.push([l.subarray(a, Math.min(n, a + 77777)), r.subarray(a, Math.min(n, a + 77777))]);
    const pieces = m.result();
    expect(pieces.integrated).toBeCloseTo(whole.integrated, 3);
    expect(pieces.momentaryMax).toBeCloseTo(whole.momentaryMax, 3);
    expect(pieces.shortTermMax).toBeCloseTo(whole.shortTermMax, 3);
    expect(pieces.range).toBeCloseTo(whole.range, 3);
    expect(pieces.truePeak).toBeCloseTo(whole.truePeak, 3);
    expect(peaks([l, r]).truePeak).toBeCloseTo(whole.truePeak, 2);
  });
});

describe('film clip sound', () => {
  it('reads media where the clip is, sample for sample', async () => {
    const { film, tl, mk } = timeline();
    const c = mk('A', 50, 25, 3);
    tl.clips.push(c);
    const sound = counting();
    // Frames 50…75 at 25 fps are samples 96000…144000; the clip starts 3 s into its media.
    const res = (await clipSound(film, tl, c, 0, 10 * RATE, sound))!;
    expect(res.at).toBe(sampleOf(tl, 50));
    expect(res.ch[0].length).toBe(sampleOf(tl, 75) - sampleOf(tl, 50));
    expect(res.ch[0][0]).toBeCloseTo((3 * RATE) / 1e7, 9);
    expect(res.ch[0][1000]).toBeCloseTo((3 * RATE + 1000) / 1e7, 9);
    expect(res.ch[1][1000]).toBeCloseTo(-(3 * RATE + 1000) / 1e7, 9);
    // Only part of it asked for.
    const part = (await clipSound(film, tl, c, 100000, 100100, sound))!;
    expect(part.at).toBe(100000);
    expect(part.ch[0][0]).toBeCloseTo((3 * RATE + 100000 - 96000) / 1e7, 9);
    expect(await clipSound(film, tl, c, 0, 90000, sound)).toBeNull();
  });

  it('applies gain, fades, pan, channels and speed', async () => {
    const { film, tl, mk } = timeline();
    const sound = counting();
    const c = mk('A', 0, 50, 1, { audio: { gain: -6.0206, pan: 0 }, fadeIn: 10 });
    tl.clips.push(c);
    let res = (await clipSound(film, tl, c, 0, RATE * 2, sound))!;
    // Half gain, and fading in over 10 frames (0.4 s).
    expect(res.ch[0][0]).toBeCloseTo(0, 9);
    const mid = Math.round(0.2 * RATE);
    expect(res.ch[0][mid] / ((RATE + mid) / 1e7)).toBeCloseTo(0.25, 2);
    expect(res.ch[0][RATE] / ((2 * RATE) / 1e7)).toBeCloseTo(0.5, 3);
    c.fadeIn = undefined;
    c.audio = { gain: 0, pan: -1, channels: 'right' };
    res = (await clipSound(film, tl, c, 0, RATE, sound))!;
    // Panned hard left: the right ear is silent; the left carries the source's right channel.
    expect(res.ch[1][500]).toBeCloseTo(0, 9);
    expect(res.ch[0][500]).toBeCloseTo(-(RATE + 500) / 1e7, 6);
    // Backwards at normal speed with the pitch following: the media runs down.
    c.audio = { gain: 0, pan: 0, varispeed: true };
    c.speed = -1;
    c.in = 5;
    res = (await clipSound(film, tl, c, 0, RATE, sound))!;
    expect(res.ch[0][0]).toBeCloseTo((5 * RATE) / 1e7, 6);
    expect(res.ch[0][2000]).toBeCloseTo((5 * RATE - 2000) / 1e7, 6);
    // Twice as fast keeping the pitch: the same length on the timeline.
    c.audio = { gain: 0, pan: 0 };
    c.speed = 2;
    res = (await clipSound(film, tl, c, 0, RATE * 2, sound))!;
    expect(res.ch[0].length).toBe(2 * RATE);
  });

  it('crossfades across a transition into the next clip', async () => {
    const { film, tl, mk } = timeline();
    const sound = counting();
    const a = mk('A', 0, 50, 10), b = mk('B', 50, 50, 20, { trans: { kind: 'cross0', frames: 10, align: 'centre' } });
    tl.clips.push(a, b);
    // The transition runs from frame 45 to 55: A is heard until 55, B from 45.
    expect(audibleSpan(tl, a)).toEqual([0, 55]);
    expect(audibleSpan(tl, b)).toEqual([45, 100]);
    const at = sampleOf(tl, 50);
    const ra = (await clipSound(film, tl, a, at, at + 1, sound))!;
    const rb = (await clipSound(film, tl, b, at, at + 1, sound))!;
    // Halfway through a linear crossfade each is at half.
    expect(ra.ch[0][0] / ((10 * RATE + at) / 1e7)).toBeCloseTo(0.5, 2);
    expect(rb.ch[0][0] / ((20 * RATE) / 1e7)).toBeCloseTo(0.5, 2);
    const mix = await timelineSound(film, tl, at, at + 1, sound);
    expect(mix[0][0]).toBeCloseTo(ra.ch[0][0] + rb.ch[0][0], 6);
  });
});
