// SMPTE timecode: positions as hours:minutes:seconds:frames. Positions are kept in real seconds;
// 29.97 is drop-frame (frame labels 0 and 1 are skipped each minute except every tenth), so its
// labels stay in step with the clock. The core (timecode.rs) uses the same arithmetic.

import type { Exhibit } from './model';

/** The live value `timecode` the core sends: position `tc` (seconds) at show time `at` (ms). */
export interface TimecodeState {
  src: 'internal' | 'mtc' | 'ltc';
  run: boolean;
  tc: number;
  at: number;
  fps: number;
  df: boolean;
  /** No signal yet (MTC or LTC). */
  none?: boolean;
}

/** Real frame rate and drop-frame for a setting (24, 25, 29.97, 30). */
export function rateOf(fps: number | undefined): { fps: number; df: boolean } {
  if (fps && Math.abs(fps - 29.97) < 0.01) return { fps: 30000 / 1001, df: true };
  if (fps === 24 || fps === 25 || fps === 30) return { fps, df: false };
  return { fps: 25, df: false };
}

export function settingsRate(d: Exhibit | null | undefined): { fps: number; df: boolean } {
  return rateOf(d?.settings.timecode?.fps);
}

/** Position (seconds) of a timecode state at show time `now`. */
export function timecodeAt(t: TimecodeState, now: number): number {
  return Math.max(0, t.run ? t.tc + (now - t.at) / 1000 : t.tc);
}

export function nominal(fps: number): number {
  return Math.max(1, Math.round(fps));
}

export function toFrames(h: number, m: number, s: number, f: number, fps: number, df: boolean): number {
  const n = nominal(fps);
  const total = ((h * 60 + m) * 60 + s) * n + f;
  if (!df) return total;
  const minutes = h * 60 + m;
  return total - 2 * (minutes - Math.floor(minutes / 10));
}

export function fromFrames(frames: number, fps: number, df: boolean): [number, number, number, number] {
  const n = nominal(fps);
  let f = Math.max(0, Math.floor(frames));
  if (df) {
    const d = Math.floor(f / 17982), m = f % 17982;
    f += 18 * d + (m > 1 ? 2 * Math.floor((m - 2) / 1798) : 0);
  }
  const secs = Math.floor(f / n);
  return [Math.floor(secs / 3600) % 24, Math.floor(secs / 60) % 60, secs % 60, f % n];
}

const two = (n: number) => String(n).padStart(2, '0');

/** "01:02:03:04" (";" before the frames for drop-frame). */
export function tcLabel(seconds: number, fps: number, df: boolean): string {
  const [h, m, s, f] = fromFrames(Math.floor(seconds * fps + 1e-6), fps, df);
  return `${two(h)}:${two(m)}:${two(s)}${df ? ';' : ':'}${two(f)}`;
}

/**
 * Seconds of a typed timecode: "01:02:03:04", "1:02:03;04", "02:03:04" (minutes, seconds,
 * frames), "03:04" (seconds, frames) or a number of seconds ("90.5s" or "90.5"). Null if unreadable.
 */
export function parseTc(text: string, fps: number, df: boolean): number | null {
  const t = text.trim();
  if (!t) return null;
  const secs = /^(\d+(?:\.\d+)?)\s*s?$/i.exec(t);
  if (secs && !t.includes(':')) return Number(secs[1]);
  const parts = t.split(/[:;.]/).map((x) => x.trim());
  if (parts.some((x) => !/^\d+$/.test(x)) || parts.length < 2 || parts.length > 4) return null;
  const n = parts.map(Number);
  while (n.length < 4) n.unshift(0);
  const [h, m, s, f] = n;
  if (m > 59 || s > 59 || f >= nominal(fps)) return null;
  return toFrames(h, m, s, f, fps, df) / fps;
}
