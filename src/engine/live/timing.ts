// Clip playheads, tempo and modulators: pure functions of the show clock, so every output on
// every computer computes the same frame. The core (live.rs) uses the same formulas for
// autopilot and re-anchoring.

import type { Clip, Composition, Modulator } from '../../shared/model';
import { timecodeAt, type TimecodeState } from '../../shared/timecode';

export interface PlayState {
  clip: string;
  /** Show-clock ms when it started (may be in the future when snapped to a beat). */
  at: number;
  /** Media seconds from the in point at `at`. */
  pos?: number;
  start?: number;
  speed?: number;
  dir?: number;
  /** The clip it replaced, for the layer transition. */
  prev?: PlayState;
  /** Transition start (show ms). */
  tr?: number;
}

export interface Tempo {
  bpm: number;
  /** Show-clock ms of a downbeat. */
  at: number;
  /** The show's timecode, when there is one (clips in timecode mode follow it). */
  tc?: TimecodeState;
}

export function tempoOf(comp: Composition, params: Record<string, any>): Tempo {
  const p = params[`${comp.id}.bpm`];
  const bpm = Math.min(400, Math.max(20, Number(p?.bpm ?? comp.bpm ?? 120) || 120));
  const tc = params.timecode;
  return { bpm, at: Number(p?.at ?? 0) || 0, tc: tc && typeof tc === 'object' && !tc.none ? (tc as TimecodeState) : undefined };
}

/** Beats since the tempo's downbeat (fractional). */
export function beats(tempo: Tempo, now: number): number {
  return (now - tempo.at) / (60000 / tempo.bpm);
}

/** Full media length of a clip's source (seconds), from the asset or the clip's duration. */
export function sourceLength(clip: Clip, mediaDuration?: number): number {
  const d = clip.source.type === 'media' && mediaDuration && mediaDuration > 0 ? mediaDuration : clip.transport?.duration || 10;
  return Math.max(0.04, d);
}

/** Seconds between the in and out points. */
export function clipLength(clip: Clip, mediaDuration?: number): number {
  const full = sourceLength(clip, mediaDuration);
  const tr = clip.transport;
  const inp = Math.min(Math.max(0, tr?.in || 0), full);
  let out = tr?.out || 0;
  if (out <= inp || out > full) out = full;
  return Math.max(0.04, out - inp);
}

/** Media seconds per real second at speed 1. */
export function rate(clip: Clip, tempo: Tempo, len: number): number {
  if (clip.transport?.mode !== 'bpm') return 1;
  const b = Math.max(0.25, clip.transport.beats || 4);
  return len / (b * (60 / tempo.bpm));
}

/** Unwrapped playhead (media seconds from the in point). */
export function unwrapped(play: PlayState, clip: Clip, now: number, tempo: Tempo, len: number): number {
  if (clip.transport?.mode === 'timecode' && tempo.tc) {
    // Locked to the timecode: the in point plays at tcOffset.
    const u = (timecodeAt(tempo.tc, now) - (clip.transport.tcOffset ?? 0)) * (clip.transport.speed ?? 1);
    return (clip.transport.dir ?? 1) < 0 ? len - u : u;
  }
  const dt = Math.max(0, (now - play.at) / 1000);
  return (play.pos ?? 0) + dt * rate(clip, tempo, len) * (play.speed ?? 1) * (play.dir ?? 1);
}

/** Wraps a playhead by the clip's loop mode. `t` is from the in point; `ended` for once/hold past the end. */
export function wrap(u: number, len: number, loop: Clip['transport']['loop']): { t: number; ended: boolean } {
  if (loop === 'bounce') {
    const p = ((u % (2 * len)) + 2 * len) % (2 * len);
    return { t: p < len ? p : 2 * len - p, ended: false };
  }
  if (loop === 'once' || loop === 'hold') {
    const ended = u >= len || u < 0;
    return { t: Math.min(len, Math.max(0, u)), ended };
  }
  return { t: ((u % len) + len) % len, ended: false };
}

/** Where a clip is at `now`: media time (absolute, with the in point), progress 0..1, and whether it shows. */
export function clipTime(play: PlayState, clip: Clip, now: number, tempo: Tempo, mediaDuration?: number): { time: number; local: number; progress: number; visible: boolean; started: boolean } {
  const len = clipLength(clip, mediaDuration);
  const u = unwrapped(play, clip, now, tempo, len);
  const w = wrap(u, len, clip.transport?.loop ?? 'loop');
  const inp = Math.max(0, clip.transport?.in || 0);
  return {
    time: inp + w.t,
    local: w.t,
    progress: w.t / len,
    visible: !(w.ended && clip.transport?.loop === 'once'),
    started: now >= play.at,
  };
}

// ---------------------------------------------------------------- modulators

/** Shape value 0..1 at phase p (cycles). */
export function wave(shape: Modulator['shape'], p: number): number {
  const f = p - Math.floor(p);
  switch (shape) {
    case 'triangle': return 1 - Math.abs(2 * f - 1);
    case 'saw': return f;
    case 'ramp-down': return 1 - f;
    case 'square': return f < 0.5 ? 1 : 0;
    case 'random': {
      const n = Math.floor(p);
      const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
      return x - Math.floor(x);
    }
    default: return 0.5 - 0.5 * Math.cos(2 * Math.PI * f);
  }
}

function smoothRandom(p: number): number {
  const i = Math.floor(p), f = p - i;
  const h = (n: number) => {
    const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  const u = f * f * (3 - 2 * f);
  return h(i) * (1 - u) + h(i + 1) * u;
}

export interface AudioBands {
  level: number;
  bass: number;
  mid: number;
  high: number;
}

export const SILENT: AudioBands = { level: 0, bass: 0, mid: 0, high: 0 };

/** Value of a modulator at show time `now` (ms). */
export function modulate(m: Modulator, now: number, tempo: Tempo, audio: AudioBands = SILENT): number {
  let v: number;
  if (m.type === 'audio') {
    v = Math.min(1, Math.max(0, (audio[m.band ?? 'level'] ?? 0) * (m.gain ?? 1)));
  } else {
    const r = Math.max(1e-4, m.rate || 1);
    const p = (m.sync === 'beats' ? beats(tempo, now) / r : (now / 1000) * r) + (m.phase ?? 0);
    v = m.type === 'random' ? smoothRandom(p) : wave(m.shape ?? 'sine', p);
  }
  return m.min + v * (m.max - m.min);
}

/** Crossfader weight of a layer side at fader position x (0 = A). */
export function sideWeight(side: '' | 'A' | 'B', x: number, curve: 'linear' | 'power'): number {
  if (!side) return 1;
  const t = side === 'A' ? 1 - x : x;
  if (curve === 'power') return Math.sin((Math.PI / 2) * Math.min(1, Math.max(0, t)));
  return Math.min(1, Math.max(0, t));
}
