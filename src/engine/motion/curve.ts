// Animation curves of animatronics: keys with Bézier handles (automatic ones are smooth and do not overshoot),
// values of a clip at a time, output units of a channel, thinning recorded movement into keys, and mouth movement
// from a sound's loudness (lip-sync). The core (src-tauri/src/motion.rs) evaluates curves the same way.

import type { MotionChannel, MotionClip, MotionKey } from '../../shared/model';

export interface Handles {
  inT: number;
  inV: number;
  outT: number;
  outV: number;
}

/** Each key's handles: automatic ones (smooth, flat at peaks and ends, never past the neighbouring values) or as set. */
export function resolveHandles(keys: MotionKey[]): Handles[] {
  return keys.map((k, i) => {
    const prev = keys[i - 1], next = keys[i + 1];
    const dIn = prev ? k.t - prev.t : 0, dOut = next ? next.t - k.t : 0;
    if (k.mode === 'free' && k.outT !== undefined && k.inT !== undefined) {
      return { inT: Math.max(-dIn, Math.min(0, k.inT)), inV: k.inV ?? 0, outT: Math.max(0, Math.min(dOut, k.outT)), outV: k.outV ?? 0 };
    }
    let m = 0;
    if (prev && next) {
      const a = k.v - prev.v, b = next.v - k.v;
      if (a * b > 0) m = (next.v - prev.v) / (next.t - prev.t);
    }
    let outT = dOut / 3, outV = m * outT, inT = -dIn / 3, inV = m * inT;
    // No overshoot past the next or previous value.
    if (next) outV = clampToward(outV, next.v - k.v);
    if (prev) inV = clampToward(inV, prev.v - k.v);
    return { inT, inV, outT, outV };
  });
}

function clampToward(h: number, toward: number): number {
  if (toward >= 0) return Math.max(0, Math.min(toward, h));
  return Math.min(0, Math.max(toward, h));
}

/** The value of keys (sorted by time) at time t. */
export function evalKeys(keys: MotionKey[], t: number, handles = resolveHandles(keys)): number {
  if (!keys.length) return NaN;
  if (t <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.v;
  let lo = 0, hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const k0 = keys[lo], k1 = keys[lo + 1];
  return segment(k0, k1, handles[lo], handles[lo + 1], t);
}

/** One segment: step, straight or a cubic Bézier in time and value. */
export function segment(k0: MotionKey, k1: MotionKey, h0: Handles, h1: Handles, t: number): number {
  const dt = k1.t - k0.t;
  if (dt <= 0) return k1.v;
  if (k0.mode === 'step') return k0.v;
  if (k0.mode === 'linear') return k0.v + ((t - k0.t) / dt) * (k1.v - k0.v);
  const x1 = Math.max(0, Math.min(dt, h0.outT)), x2 = dt + Math.max(-dt, Math.min(0, h1.inT));
  const y0 = k0.v, y1 = k0.v + h0.outV, y2 = k1.v + h1.inV, y3 = k1.v;
  const x = t - k0.t;
  // Solve x(u) = x (x(u) rises from 0 to dt): Newton, then halving when it strays.
  const bx = (u: number) => 3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u * dt;
  const dbx = (u: number) => 3 * (1 - u) * (1 - u) * x1 + 6 * (1 - u) * u * (x2 - x1) + 3 * u * u * (dt - x2);
  let u = x / dt;
  for (let i = 0; i < 8; i++) {
    const e = bx(u) - x;
    if (Math.abs(e) < 1e-7) break;
    const d = dbx(u);
    if (Math.abs(d) < 1e-9) break;
    u = Math.max(0, Math.min(1, u - e / d));
  }
  if (Math.abs(bx(u) - x) > 1e-5) {
    let a = 0, b = 1;
    for (let i = 0; i < 40; i++) {
      u = (a + b) / 2;
      if (bx(u) < x) a = u;
      else b = u;
    }
  }
  const w = 1 - u;
  return w * w * w * y0 + 3 * w * w * u * y1 + 3 * w * u * u * y2 + u * u * u * y3;
}

/** Every channel's value (0–1) in a clip at time t (channels without keys stay at home). */
export function clipValues(clip: MotionClip | null, channels: MotionChannel[], t: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const ch of channels) out[ch.id] = ch.home;
  if (!clip) return out;
  for (const tr of clip.tracks) {
    if (tr.mute || !tr.keys.length || !(tr.channel in out)) continue;
    const v = evalKeys(tr.keys, t);
    if (Number.isFinite(v)) out[tr.channel] = Math.max(0, Math.min(1, v));
  }
  return out;
}

/** The output of a channel for a value: pulse width, steps, level. */
export function toUnits(ch: MotionChannel, v: number): number {
  const x = Math.max(0, Math.min(1, ch.invert ? 1 - v : v));
  const u = ch.min + x * (ch.max - ch.min);
  return ch.kind === 'servo' ? Math.round(u * 4) / 4 : Math.round(u);
}

/** Sorts keys by time and merges keys at the same time. */
export function tidy(keys: MotionKey[]): MotionKey[] {
  const s = [...keys].sort((a, b) => a.t - b.t);
  const out: MotionKey[] = [];
  for (const k of s) {
    if (out.length && Math.abs(out[out.length - 1].t - k.t) < 1e-4) out[out.length - 1] = k;
    else out.push(k);
  }
  return out;
}

/** Thins recorded points (time, value) into keys: the fewest that stay within `tol` of every point. */
export function simplify(points: [number, number][], tol = 0.015): MotionKey[] {
  if (points.length <= 2) return points.map(([t, v]) => ({ t, v }));
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ta, va] = points[a], [tb, vb] = points[b];
    let worst = -1, wd = tol;
    for (let i = a + 1; i < b; i++) {
      const [t, v] = points[i];
      const line = tb === ta ? va : va + ((t - ta) / (tb - ta)) * (vb - va);
      const d = Math.abs(v - line);
      if (d > wd) {
        wd = d;
        worst = i;
      }
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out: MotionKey[] = [];
  points.forEach(([t, v], i) => keep[i] && out.push({ t: Math.round(t * 1000) / 1000, v: Math.round(v * 10000) / 10000 }));
  return out;
}

export interface LipSync {
  /** Frames a second the loudness is measured at. */
  fps: number;
  /** Quieter than this (dB below the loudest) keeps the mouth shut. */
  floor: number;
  /** Seconds to open and to close (smoothing). */
  attack: number;
  release: number;
  /** The channel's value with the mouth shut and wide open. */
  closed: number;
  open: number;
  /** How closely the keys follow (0–1 values). */
  tolerance: number;
}

export const LIPSYNC: LipSync = { fps: 50, floor: 30, attack: 0.03, release: 0.08, closed: 0, open: 1, tolerance: 0.04 };

/** Keys for a mouth (jaw) channel from a sound's samples (mono, `rate` a second), starting at `offset` seconds. */
export function lipSync(samples: Float32Array, rate: number, o: Partial<LipSync> = {}, offset = 0): MotionKey[] {
  const p = { ...LIPSYNC, ...o };
  const hop = Math.max(1, Math.round(rate / p.fps));
  const n = Math.floor(samples.length / hop);
  const db = new Float32Array(n);
  let top = -120;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) sum += samples[j] * samples[j];
    const rms = Math.sqrt(sum / hop);
    db[i] = 20 * Math.log10(rms + 1e-9);
    if (db[i] > top) top = db[i];
  }
  const pts: [number, number][] = [];
  let level = 0;
  const ka = 1 - Math.exp(-1 / (p.fps * Math.max(0.005, p.attack))), kr = 1 - Math.exp(-1 / (p.fps * Math.max(0.005, p.release)));
  for (let i = 0; i < n; i++) {
    const target = Math.max(0, Math.min(1, (db[i] - (top - p.floor)) / p.floor));
    level += (target - level) * (target > level ? ka : kr);
    pts.push([offset + i / p.fps, p.closed + (p.open - p.closed) * level]);
  }
  pts.push([offset + n / p.fps, p.closed]);
  return simplify(pts, p.tolerance).map((k) => ({ ...k }));
}
