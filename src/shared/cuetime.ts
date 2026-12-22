// Show-control cue timing shared by the pages that play cues and the Studio that shows them running: the cue
// engine (src-tauri/src/cues.rs) sends every running cue with its show-clock times and envelopes.

export type CueEnv = [number, number, number, number, number];

export interface ActiveCue {
  inst: number;
  cue: string;
  list: string;
  type: string;
  parent: number | null;
  phase: 'pre' | 'action' | 'post';
  /** Show time (ms) it was started, its action started (or will), and it was paused. */
  started: number;
  at: number;
  paused: number | null;
  /** Action length (s); null: until stopped. */
  len: number | null;
  armed: boolean;
  /** One pass of looping media (s). */
  pass?: number | null;
  level?: CueEnv;
  pan?: CueEnv;
  opacity?: CueEnv;
  x?: CueEnv;
  y?: CueEnv;
  scale?: CueEnv;
  stopAt?: number | null;
}

export interface CuesState {
  lists: Record<string, { playhead: string }>;
  active: ActiveCue[];
  lights: [number, number, number][];
}

/** An envelope's value at show time `now` (ms): [from, to, start, duration, curve (0 linear, 1 s-curve, 2 exponential)]. */
export function envAt(e: CueEnv | undefined, now: number, d = 0): number {
  if (!e) return d;
  const [from, to, start, dur, curve] = e;
  if (dur <= 0 || now >= start + dur) return to;
  if (now <= start) return from;
  const t = (now - start) / dur;
  const k = curve === 1 ? t * t * (3 - 2 * t) : curve === 2 ? t * t : t;
  return from + (to - from) * k;
}

export const dbToGain = (db: number) => (db <= -59.5 ? 0 : Math.pow(10, db / 20));

/** Seconds since a running cue's action started (its pre-wait counts as negative). */
export function actionElapsed(a: ActiveCue, now: number): number {
  return ((a.paused ?? now) - a.at) / 1000;
}

/** "1:05.2", "12.0" … */
export function clockText(s: number, tenths = true): string {
  if (!Number.isFinite(s)) return '∞';
  const neg = s < 0;
  s = Math.abs(s);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  const sec = tenths ? r.toFixed(1) : String(Math.floor(r));
  const body = m > 0 ? `${m}:${(tenths ? r < 10 : Math.floor(r) < 10) ? '0' : ''}${sec}` : sec;
  return neg ? `-${body}` : body;
}
