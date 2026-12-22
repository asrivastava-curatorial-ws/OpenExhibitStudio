// Sound of film timelines. Every audio track is a channel strip (EQ, gate, compressor, effects,
// limiter, pan, fader, meter) feeding a bus or the main output; clips are mixed into their
// track's strip with their speed, pitch, gain, fades, crossfades and pan already applied.
//
// Media sound comes from the core, decoded once by FFmpeg into 48 kHz stereo (any codec), and is
// read in pieces; without FFmpeg the browser decodes the file itself. The same mixer plays live
// (the viewer and the Film layer), mixes offline for renders and bounces, and measures loudness.

import type { AudioFx, AudioFxKind, Film, FilmClip, FilmTimeline, Strip } from '../../shared/film';
import { LoudnessMeter, clipEnd, clipGainAt, crossfadeGains, defaultStrip, exactFps, sourceTime, speedAt, tracksOf, transitionSpan, valueAt } from '../../shared/film';
import { kWeighting } from '../../shared/film';
import type { Assets } from '../assets';
import { RATE, dbGain, fromS16, impulse, panGains, pitchShift, readAt, stretch } from './dsp';

const JSON_HEADERS = { 'content-type': 'application/json' };

// ---------------------------------------------------------------- media sound

interface SoundInfo {
  seconds: number;
  /** Read from the core's decoded copy (rather than decoded here). */
  core: boolean;
  buffer?: AudioBuffer;
  error?: string;
}

export interface Waveform {
  /** Per bucket: left min, left max, right min, right max (-128 … 127). */
  data: Int8Array;
  perSecond: number;
}

/** Sound of the exhibit's media files at 48 kHz stereo. */
export class MediaSound {
  static CHUNK = 1 << 18;
  private infos = new Map<string, Promise<SoundInfo>>();
  private chunks = new Map<string, Promise<Float32Array[]>>();
  private waves = new Map<string, Promise<Waveform | null>>();

  constructor(public assets: Assets) {}

  /** Seconds of sound in a file (0: none), decoding it once. */
  info(id: string): Promise<SoundInfo> {
    const a = this.assets.asset(id);
    if (!a || (a.kind !== 'video' && a.kind !== 'audio')) return Promise.resolve({ seconds: 0, core: false });
    const key = `${a.path}|${a.proxy ?? ''}`;
    let p = this.infos.get(key);
    if (!p) {
      p = (async (): Promise<SoundInfo> => {
        try {
          const r = await fetch('/api/film/audio', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ path: a.path }) });
          const j = await r.json();
          if (r.ok && j.seconds > 0) return { seconds: j.seconds, core: true };
          // FFmpeg is there but found no sound.
          if (r.ok && j.tools !== false) return { seconds: 0, core: true, error: j.error };
        } catch {
          // No core (a plain web page): decode here.
        }
        try {
          const data = await (await fetch(this.assets.url(id))).arrayBuffer();
          const buffer = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(data);
          return { seconds: buffer.duration, core: false, buffer };
        } catch (e) {
          return { seconds: 0, core: false, error: String((e as Error).message ?? e) };
        }
      })();
      this.infos.set(key, p);
    }
    return p;
  }

  /** Samples [a, a + n) of a file (48 kHz, left and right); silence outside it. */
  async read(id: string, a: number, n: number): Promise<Float32Array[]> {
    const out = [new Float32Array(Math.max(0, n)), new Float32Array(Math.max(0, n))];
    if (n <= 0) return out;
    const info = await this.info(id);
    if (!info.seconds) return out;
    const total = Math.round(info.seconds * RATE);
    const from = Math.max(0, a), to = Math.min(total, a + n);
    if (to <= from) return out;
    if (info.buffer) {
      const b = info.buffer;
      for (let c = 0; c < 2; c++) out[c].set(b.getChannelData(Math.min(c, b.numberOfChannels - 1)).subarray(from, to), from - a);
      return out;
    }
    const C = MediaSound.CHUNK;
    const path = this.assets.asset(id)!.path;
    const jobs: Promise<void>[] = [];
    for (let k = Math.floor(from / C); k * C < to; k++) {
      jobs.push(this.chunk(path, k, total).then((chunk) => {
        const c0 = k * C;
        const s = Math.max(from, c0), e = Math.min(to, c0 + chunk[0].length);
        if (e > s) for (let c = 0; c < 2; c++) out[c].set(chunk[c].subarray(s - c0, e - c0), s - a);
      }));
    }
    await Promise.all(jobs);
    return out;
  }

  private chunk(path: string, k: number, total: number): Promise<Float32Array[]> {
    const key = `${path}#${k}`;
    let p = this.chunks.get(key);
    if (p) {
      // Most recently used last.
      this.chunks.delete(key);
      this.chunks.set(key, p);
      return p;
    }
    const C = MediaSound.CHUNK;
    p = fetch(`/api/film/pcm?path=${encodeURIComponent(path)}&a=${k * C}&n=${Math.min(C, total - k * C)}`).then(async (r) => {
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'no sound');
      return fromS16(await r.arrayBuffer());
    });
    p.catch(() => this.chunks.delete(key));
    this.chunks.set(key, p);
    // About 2 MB each: keep the last 40.
    while (this.chunks.size > 40) this.chunks.delete(this.chunks.keys().next().value!);
    return p;
  }

  /** The waveform of a file (for timelines and the media pool). */
  waveform(id: string): Promise<Waveform | null> {
    const a = this.assets.asset(id);
    if (!a || (a.kind !== 'video' && a.kind !== 'audio')) return Promise.resolve(null);
    let p = this.waves.get(a.path);
    if (!p) {
      p = (async () => {
        const info = await this.info(id);
        if (!info.seconds) return null;
        if (info.core) {
          const r = await fetch(`/api/film/peaks?path=${encodeURIComponent(a.path)}`);
          if (r.ok) return { data: new Int8Array(await r.arrayBuffer()), perSecond: Number(r.headers.get('x-per-second')) || 200 };
        }
        if (!info.buffer) return null;
        return waveformOf(info.buffer, 200);
      })().catch(() => null);
      this.waves.set(a.path, p);
    }
    return p;
  }

  /** Forgets a file (after it changes). */
  forget(id: string) {
    const a = this.assets.asset(id);
    if (!a) return;
    for (const k of [...this.infos.keys()]) if (k.startsWith(`${a.path}|`)) this.infos.delete(k);
    for (const k of [...this.chunks.keys()]) if (k.startsWith(`${a.path}#`)) this.chunks.delete(k);
    this.waves.delete(a.path);
  }
}

export function waveformOf(b: AudioBuffer | { numberOfChannels: number; length: number; sampleRate: number; getChannelData(c: number): Float32Array }, perSecond: number): Waveform {
  const per = Math.max(1, Math.round(b.sampleRate / perSecond));
  const buckets = Math.ceil(b.length / per);
  const data = new Int8Array(buckets * 4);
  for (let c = 0; c < 2; c++) {
    const x = b.getChannelData(Math.min(c, b.numberOfChannels - 1));
    for (let k = 0; k < buckets; k++) {
      let lo = 0, hi = 0;
      for (let i = k * per, e = Math.min(b.length, i + per); i < e; i++) {
        if (x[i] < lo) lo = x[i];
        if (x[i] > hi) hi = x[i];
      }
      data[k * 4 + c * 2] = Math.max(-128, Math.round(lo * 128));
      data[k * 4 + c * 2 + 1] = Math.min(127, Math.round(hi * 128));
    }
  }
  return { data, perSecond: b.sampleRate / per };
}

// ---------------------------------------------------------------- a clip's sound

/** Timeline sample of a frame. */
export const sampleOf = (tl: { fps: number }, f: number) => Math.round((f / exactFps(tl.fps)) * RATE);

/** Frames over which a clip is heard: its own, and into its neighbours under transitions. */
export function audibleSpan(tl: FilmTimeline, c: FilmClip): [number, number] {
  let a = c.start, b = clipEnd(c);
  const inSpan = transitionSpan(tl, c);
  if (inSpan?.prev) a = Math.min(a, inSpan.from);
  const next = outgoing(tl, c);
  if (next) b = Math.max(b, next.span.to);
  return [a, b];
}

function outgoing(tl: FilmTimeline, c: FilmClip) {
  const end = clipEnd(c);
  const next = tl.clips.find((x) => x.track === c.track && x.id !== c.id && x.start === end && x.trans);
  const span = next ? transitionSpan(tl, next) : null;
  return next && span?.prev?.id === c.id ? { clip: next, span } : null;
}

const audioKind = (k: string) => (k === 'cross0' || k === 'cross3' || k === 'cross-3' ? k : 'cross3');

type Reader = (a: number, n: number) => Promise<Float32Array[]>;

/** How to read a clip's source sound: samples of its media (or of the timeline inside a compound clip). */
function readerOf(film: Film, tl: FilmTimeline, c: FilmClip, sound: MediaSound, depth: number): Reader | null {
  const src = c.src;
  if (src.kind === 'media') {
    const a = sound.assets.asset(src.asset);
    if (!a || (a.kind !== 'video' && a.kind !== 'audio')) return null;
    return (s, n) => sound.read(src.asset, s, n);
  }
  if (src.kind === 'multicam') {
    const m = film.multicams.find((x) => x.id === src.multicam);
    const angle = m?.angles[src.audioAngle ?? src.angle];
    if (!angle) return null;
    const off = Math.round(angle.offset * RATE);
    return (s, n) => sound.read(angle.asset, s + off, n);
  }
  if (src.kind === 'compound') {
    const inner = film.timelines.find((x) => x.id === src.timeline);
    if (!inner || inner.id === tl.id) return null;
    return (s, n) => timelineSound(film, inner, s, s + n, sound, depth + 1);
  }
  return null;
}

/**
 * A clip's sound over timeline samples [s0, s1): its media through its speed (pitch kept, or
 * following the speed), pitch shift and channels, with its gain, fades, crossfades and pan.
 */
export async function clipSound(film: Film, tl: FilmTimeline, c: FilmClip, s0: number, s1: number, sound: MediaSound, depth = 0): Promise<{ at: number; ch: Float32Array[] } | null> {
  if (c.on === false || depth > 4) return null;
  const [fa, fb] = audibleSpan(tl, c);
  const a = Math.max(s0, sampleOf(tl, fa)), b = Math.min(s1, sampleOf(tl, fb));
  if (b <= a) return null;
  const read = readerOf(film, tl, c, sound, depth);
  if (!read) return null;
  const n = b - a;
  const fps = exactFps(tl.fps);
  const speed = c.speed ?? 1;
  const toFrame = (s: number) => (s / RATE) * fps;
  let ch: Float32Array[];
  if (!c.ramp?.length) {
    if (speed === 0) return null;
    // Media sample at timeline sample a.
    const m0 = (c.in + (a / RATE - c.start / fps) * speed) * RATE;
    if (speed === 1) ch = await read(Math.round(m0), n);
    else if (!c.audio?.varispeed) {
      // The pitch kept: the media this part covers, stretched to fit.
      const len = Math.max(1, Math.round(n * Math.abs(speed)));
      const raw = await read(speed > 0 ? Math.round(m0) : Math.round(m0) - len, len);
      if (speed < 0) raw.forEach((x) => x.reverse());
      ch = stretch(raw, n / len);
    } else {
      const lo = Math.floor(Math.min(m0, m0 + speed * n));
      const raw = await read(lo, Math.ceil(Math.abs(speed) * n) + 2);
      const pos = new Float64Array(n);
      for (let j = 0; j < n; j++) pos[j] = m0 + j * speed - lo;
      ch = raw.map((x) => readAt(x, pos));
    }
  } else {
    // Speed ramps: the media position frame by frame, as the picture has it; the pitch follows.
    const f0 = Math.floor(toFrame(a)), f1 = Math.ceil(toFrame(b)) + 1;
    const marks = new Float64Array(f1 - f0 + 1);
    let t = f0 <= c.start ? c.in + ((f0 - c.start) * speedAt(c, 0)) / fps : sourceTime(tl, c, f0);
    for (let i = 0; i <= f1 - f0; i++) {
      marks[i] = t * RATE;
      const rel = f0 + i - c.start;
      t += speedAt(c, rel < 0 ? 0 : rel + 0.5) / fps;
    }
    const pos = new Float64Array(n);
    let lo = Infinity, hi = -Infinity;
    for (let j = 0; j < n; j++) {
      const fr = toFrame(a + j) - f0;
      const i = Math.min(marks.length - 2, Math.floor(fr));
      const p = marks[i] + (marks[i + 1] - marks[i]) * (fr - i);
      pos[j] = p;
      if (p < lo) lo = p;
      if (p > hi) hi = p;
    }
    const start = Math.floor(lo);
    const raw = await read(start, Math.ceil(hi) - start + 2);
    for (let j = 0; j < n; j++) pos[j] -= start;
    ch = raw.map((x) => readAt(x, pos));
  }
  if (c.audio?.pitch) ch = pitchShift(ch, c.audio.pitch);
  const mode = c.audio?.channels ?? 'stereo';
  if (mode === 'left') ch = [ch[0], ch[0].slice()];
  else if (mode === 'right') ch = [ch[1].slice(), ch[1]];
  else if (mode === 'mono') {
    const m = new Float32Array(n);
    for (let j = 0; j < n; j++) m[j] = (ch[0][j] + ch[1][j]) * 0.5;
    ch = [m, m.slice()];
  }
  // Gain, fades and crossfades (worked out every millisecond, smooth in between), and pan.
  const inSpan = transitionSpan(tl, c);
  const out = outgoing(tl, c);
  const gain = (s: number) => {
    const f = toFrame(s);
    let g = clipGainAt(c, Math.max(0, Math.min(c.length, f - c.start)));
    if (inSpan?.prev && f < inSpan.to) g *= crossfadeGains(audioKind(c.trans!.kind), (f - inSpan.from) / Math.max(1, inSpan.to - inSpan.from))[1];
    if (out && f >= out.span.from) g *= crossfadeGains(audioKind(out.clip.trans!.kind), (f - out.span.from) / Math.max(1, out.span.to - out.span.from))[0];
    return g;
  };
  const [pl, pr] = panGains(c.audio?.pan ?? 0);
  const STEP = 48;
  let g0 = gain(a);
  for (let j = 0; j < n; j += STEP) {
    const e = Math.min(n, j + STEP);
    const g1 = gain(a + e);
    for (let k = j; k < e; k++) {
      const g = g0 + ((g1 - g0) * (k - j)) / STEP;
      ch[0][k] *= g * pl;
      ch[1][k] *= g * pr;
    }
    g0 = g1;
  }
  return { at: a, ch };
}

/** Tracks heard: on, not muted, and soloed when any track is. */
export function audibleTracks(tl: FilmTimeline) {
  const tracks = tracksOf(tl, 'audio');
  const solo = tracks.some((t) => t.strip?.solo);
  return tracks.filter((t) => t.on && !t.strip?.mute && (!solo || t.strip?.solo));
}

/** A timeline's sound without its strips' processing (compound clips, scrubbing): clips × faders and pans. */
export async function timelineSound(film: Film, tl: FilmTimeline, s0: number, s1: number, sound: MediaSound, depth = 0): Promise<Float32Array[]> {
  const n = Math.max(0, s1 - s0);
  const out = [new Float32Array(n), new Float32Array(n)];
  for (const track of audibleTracks(tl)) {
    const parts = await Promise.all(tl.clips.filter((c) => c.track === track.id).map((c) => clipSound(film, tl, c, s0, s1, sound, depth)));
    const g = dbGain(track.strip?.gain ?? 0);
    const [pl, pr] = panGains(track.strip?.pan ?? 0);
    for (const p of parts) {
      if (!p) continue;
      const o = p.at - s0;
      for (let j = 0; j < p.ch[0].length; j++) {
        out[0][o + j] += p.ch[0][j] * g * pl;
        out[1][o + j] += p.ch[1][j] * g * pr;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- processors

// Gate, de-esser and pitch shifter run as audio worklets (WebAudio has no node for them); where
// worklets are missing they pass the sound through unchanged.
const WORKLETS = String.raw`
const db = (x) => Math.pow(10, x / 20);
class Gate extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'threshold', defaultValue: -50 }, { name: 'range', defaultValue: -60 }, { name: 'attack', defaultValue: 1 }, { name: 'hold', defaultValue: 50 }, { name: 'release', defaultValue: 120 }];
  }
  constructor() { super(); this.env = 0; this.g = 0; this.held = 0; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const n = inp[0].length;
    const th = db(p.threshold[0]), floor = db(p.range[0]);
    const att = 1 - Math.exp(-1 / (sampleRate * Math.max(1e-4, p.attack[0] / 1000)));
    const rel = 1 - Math.exp(-1 / (sampleRate * Math.max(1e-3, p.release[0] / 1000)));
    const fall = Math.exp(-1 / (sampleRate * 0.01));
    const hold = (p.hold[0] / 1000) * sampleRate;
    for (let i = 0; i < n; i++) {
      let m = 0;
      for (let c = 0; c < inp.length; c++) m = Math.max(m, Math.abs(inp[c][i]));
      this.env = Math.max(m, this.env * fall);
      let target = floor;
      if (this.env > th) { this.held = hold; target = 1; } else if (this.held > 0) { this.held--; target = 1; }
      this.g += (target - this.g) * (target > this.g ? att : rel);
      for (let c = 0; c < out.length; c++) out[c][i] = (inp[c] || inp[0])[i] * this.g;
    }
    return true;
  }
}
class DeEsser extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'freq', defaultValue: 6000 }, { name: 'threshold', defaultValue: -30 }, { name: 'ratio', defaultValue: 6 }];
  }
  constructor() { super(); this.s = [[0, 0, 0, 0], [0, 0, 0, 0]]; this.env = 0; this.f = 0; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const n = inp[0].length;
    const f = Math.min(sampleRate * 0.45, Math.max(1000, p.freq[0]));
    if (f !== this.f) {
      // A 2nd-order high-pass: the band the esses live in. The rest is the input minus it.
      this.f = f;
      const w = 2 * Math.PI * f / sampleRate, al = Math.sin(w) / (2 * Math.SQRT1_2), cw = Math.cos(w), a0 = 1 + al;
      this.k = [(1 + cw) / 2 / a0, -(1 + cw) / a0, (1 + cw) / 2 / a0, -2 * cw / a0, (1 - al) / a0];
    }
    const [b0, b1, b2, a1, a2] = this.k;
    const th = p.threshold[0], ratio = Math.max(1, p.ratio[0]);
    const att = 1 - Math.exp(-1 / (sampleRate * 0.002)), rel = 1 - Math.exp(-1 / (sampleRate * 0.08));
    const hp = [new Float32Array(n), new Float32Array(n)];
    for (let c = 0; c < Math.min(2, inp.length); c++) {
      const s = this.s[c], x = inp[c];
      for (let i = 0; i < n; i++) {
        const y = b0 * x[i] + b1 * s[0] + b2 * s[1] - a1 * s[2] - a2 * s[3];
        s[1] = s[0]; s[0] = x[i]; s[3] = s[2]; s[2] = y;
        hp[c][i] = y;
      }
    }
    for (let i = 0; i < n; i++) {
      const m = Math.max(Math.abs(hp[0][i]), Math.abs(hp[1][i] || 0));
      this.env += (m - this.env) * (m > this.env ? att : rel);
      const over = 20 * Math.log10(Math.max(this.env, 1e-9)) - th;
      const g = over > 0 ? db(-over * (1 - 1 / ratio)) : 1;
      for (let c = 0; c < out.length; c++) {
        const x = (inp[c] || inp[0])[i], h = (hp[c] || hp[0])[i];
        out[c][i] = x - h + h * g;
      }
    }
    return true;
  }
}
class Pitch extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'semitones', defaultValue: 0 }, { name: 'mix', defaultValue: 1 }]; }
  constructor() { super(); this.size = 1 << 14; this.buf = [new Float32Array(this.size), new Float32Array(this.size)]; this.w = 0; this.ph = 0; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const n = inp[0].length, W = Math.round(sampleRate * 0.05), mask = this.size - 1;
    const r = Math.pow(2, p.semitones[0] / 12), mix = p.mix[0];
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 2; c++) this.buf[c][this.w] = (inp[c] || inp[0])[i];
      // Two taps sliding through a 50 ms delay, each faded in and out (sin² windows sum to one).
      this.ph = (this.ph + (1 - r) / W + 1) % 1;
      const p2 = (this.ph + 0.5) % 1;
      const g1 = Math.sin(Math.PI * this.ph) ** 2, g2 = Math.sin(Math.PI * p2) ** 2;
      for (let c = 0; c < out.length; c++) {
        const b = this.buf[Math.min(c, 1)];
        const tap = (d) => { const x = this.w - d - 1 + this.size * 2; const k = Math.floor(x); const f = x - k; return b[k & mask] * (1 - f) + b[(k + 1) & mask] * f; };
        const y = g1 * tap(this.ph * W) + g2 * tap(p2 * W);
        out[c][i] = (inp[c] || inp[0])[i] * (1 - mix) + y * mix;
      }
      this.w = (this.w + 1) & mask;
    }
    return true;
  }
}
registerProcessor('oex-gate', Gate);
registerProcessor('oex-deesser', DeEsser);
registerProcessor('oex-pitch', Pitch);
`;

const worklets = new WeakMap<BaseAudioContext, Promise<boolean>>();

/** Loads the processors into a context (once); false where worklets are missing. */
export function loadWorklets(ctx: BaseAudioContext): Promise<boolean> {
  let p = worklets.get(ctx);
  if (!p) {
    p = (async () => {
      if (!ctx.audioWorklet || typeof Blob === 'undefined') return false;
      const url = URL.createObjectURL(new Blob([WORKLETS], { type: 'text/javascript' }));
      try {
        await ctx.audioWorklet.addModule(url);
        return true;
      } catch {
        return false;
      } finally {
        URL.revokeObjectURL(url);
      }
    })();
    worklets.set(ctx, p);
  }
  return p;
}

// ---------------------------------------------------------------- channel strips

export interface FxParam {
  key: string;
  name: string;
  min: number;
  max: number;
  step: number;
  default: number;
  unit?: string;
}

export const FX_KINDS: { kind: AudioFxKind; name: string; params: FxParam[] }[] = [
  { kind: 'reverb', name: 'Reverb', params: [
    { key: 'size', name: 'Length', min: 0.2, max: 8, step: 0.1, default: 1.8, unit: 's' },
    { key: 'decay', name: 'Decay', min: 0.5, max: 8, step: 0.1, default: 2.5 },
    { key: 'predelay', name: 'Pre-delay', min: 0, max: 200, step: 1, default: 20, unit: 'ms' },
    { key: 'damping', name: 'Damping', min: 0, max: 1, step: 0.01, default: 0.5 },
    { key: 'mix', name: 'Mix', min: 0, max: 1, step: 0.01, default: 0.25 },
  ] },
  { kind: 'delay', name: 'Echo', params: [
    { key: 'time', name: 'Time', min: 1, max: 2000, step: 1, default: 350, unit: 'ms' },
    { key: 'feedback', name: 'Feedback', min: 0, max: 0.95, step: 0.01, default: 0.35 },
    { key: 'tone', name: 'Tone', min: 500, max: 20000, step: 10, default: 8000, unit: 'Hz' },
    { key: 'mix', name: 'Mix', min: 0, max: 1, step: 0.01, default: 0.3 },
  ] },
  { kind: 'chorus', name: 'Chorus', params: [
    { key: 'rate', name: 'Rate', min: 0.05, max: 8, step: 0.05, default: 0.8, unit: 'Hz' },
    { key: 'depth', name: 'Depth', min: 0, max: 10, step: 0.1, default: 3, unit: 'ms' },
    { key: 'delay', name: 'Delay', min: 2, max: 40, step: 0.5, default: 12, unit: 'ms' },
    { key: 'mix', name: 'Mix', min: 0, max: 1, step: 0.01, default: 0.5 },
  ] },
  { kind: 'deesser', name: 'De-esser', params: [
    { key: 'freq', name: 'Frequency', min: 2000, max: 12000, step: 50, default: 6000, unit: 'Hz' },
    { key: 'threshold', name: 'Threshold', min: -60, max: 0, step: 0.5, default: -30, unit: 'dB' },
    { key: 'ratio', name: 'Ratio', min: 1, max: 20, step: 0.5, default: 6 },
  ] },
  { kind: 'noisegate', name: 'Noise gate', params: [
    { key: 'threshold', name: 'Threshold', min: -90, max: 0, step: 0.5, default: -50, unit: 'dB' },
    { key: 'range', name: 'Range', min: -90, max: 0, step: 1, default: -40, unit: 'dB' },
    { key: 'attack', name: 'Attack', min: 0.1, max: 100, step: 0.1, default: 1, unit: 'ms' },
    { key: 'hold', name: 'Hold', min: 0, max: 1000, step: 1, default: 50, unit: 'ms' },
    { key: 'release', name: 'Release', min: 5, max: 2000, step: 1, default: 150, unit: 'ms' },
  ] },
  { kind: 'pitch', name: 'Pitch', params: [
    { key: 'semitones', name: 'Semitones', min: -12, max: 12, step: 0.1, default: 0 },
    { key: 'mix', name: 'Mix', min: 0, max: 1, step: 0.01, default: 1 },
  ] },
];

export const FX_KIND = Object.fromEntries(FX_KINDS.map((k) => [k.kind, k])) as Record<AudioFxKind, (typeof FX_KINDS)[number]>;

export function fxParams(f: AudioFx): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of FX_KIND[f.kind]?.params ?? []) out[p.key] = f.params[p.key] ?? p.default;
  return out;
}

interface Stage {
  input: AudioNode;
  output: AudioNode;
  set(s: Strip): void;
  dispose(): void;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, Number.isFinite(x) ? x : a));

function setParam(p: AudioParam, v: number, ctx: BaseAudioContext, smooth: boolean) {
  if (smooth) p.setTargetAtTime(v, ctx.currentTime, 0.015);
  else p.value = v;
}

const BIQUAD: Record<string, BiquadFilterType> = { lowcut: 'highpass', highcut: 'lowpass', lowshelf: 'lowshelf', highshelf: 'highshelf', bell: 'peaking', notch: 'notch' };

function pass(ctx: BaseAudioContext): Stage {
  const g = ctx.createGain();
  return { input: g, output: g, set() {}, dispose: () => g.disconnect() };
}

function worklet(ctx: BaseAudioContext, ok: boolean, name: string, values: (s: Strip) => Record<string, number> | null, smooth: () => boolean): Stage {
  if (!ok) return pass(ctx);
  let node: AudioWorkletNode;
  try {
    node = new AudioWorkletNode(ctx, name, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
  } catch {
    return pass(ctx);
  }
  return {
    input: node, output: node,
    set(s) {
      const v = values(s);
      if (!v) return;
      for (const [k, x] of Object.entries(v)) {
        const p = node.parameters.get(k);
        if (p) setParam(p, x, ctx, smooth());
      }
    },
    dispose: () => node.disconnect(),
  };
}

/** One mixer channel: EQ → gate → compressor → effects → limiter → pan → fader, with a meter after the fader. */
export class StripChain {
  readonly input: GainNode;
  readonly pan: StereoPannerNode;
  readonly fader: GainNode;
  readonly meters: AnalyserNode[] = [];
  private split: ChannelSplitterNode | null = null;
  private stages: Stage[] = [];
  private shape = '';
  private dest: AudioNode | null = null;
  /** Fader and pan follow automation (not the strip's values). */
  automated = { gain: false, pan: false };
  live = true;

  constructor(readonly ctx: BaseAudioContext, readonly worklets: boolean, meter: boolean) {
    this.input = ctx.createGain();
    this.pan = ctx.createStereoPanner();
    this.fader = ctx.createGain();
    this.input.connect(this.pan);
    this.pan.connect(this.fader);
    if (meter) {
      this.split = ctx.createChannelSplitter(2);
      this.fader.connect(this.split);
      for (let i = 0; i < 2; i++) {
        const a = ctx.createAnalyser();
        a.fftSize = 2048;
        this.split.connect(a, i);
        this.meters.push(a);
      }
    }
  }

  private smooth = () => this.live && this.ctx instanceof AudioContext && this.ctx.state === 'running';

  apply(s: Strip, heard: boolean) {
    const shape = JSON.stringify([
      s.eq?.on ? s.eq.bands.map((b) => (b.on ? b.type : '')) : 0, s.dyn?.gate?.on ? 1 : 0, s.dyn?.comp?.on ? 1 : 0,
      (s.fx ?? []).map((f) => (f.on ? f.kind : '')), s.dyn?.limiter?.on ? 1 : 0,
    ]);
    if (shape !== this.shape) this.rebuild(s, shape);
    for (const st of this.stages) st.set(s);
    if (!this.automated.pan) setParam(this.pan.pan, clamp(s.pan ?? 0, -1, 1), this.ctx, this.smooth());
    if (!this.automated.gain) setParam(this.fader.gain, heard && !s.mute ? dbGain(s.gain ?? 0) : 0, this.ctx, this.smooth());
  }

  private rebuild(s: Strip, shape: string) {
    this.input.disconnect();
    for (const st of this.stages) st.dispose();
    const ctx = this.ctx;
    const st: Stage[] = [];
    s.eq?.bands.forEach((b, i) => {
      if (!s.eq?.on || !b.on) return;
      const f = ctx.createBiquadFilter();
      st.push({
        input: f, output: f,
        set: (x) => {
          const band = x.eq?.bands[i];
          if (!band) return;
          f.type = BIQUAD[band.type] ?? 'peaking';
          setParam(f.frequency, clamp(band.f, 10, ctx.sampleRate * 0.49), ctx, this.smooth());
          setParam(f.Q, clamp(band.q, 0.05, 30), ctx, this.smooth());
          setParam(f.gain, clamp(band.gain, -30, 30), ctx, this.smooth());
        },
        dispose: () => f.disconnect(),
      });
    });
    if (s.dyn?.gate?.on) st.push(worklet(ctx, this.worklets, 'oex-gate', (x) => { const g = x.dyn?.gate; return g ? { threshold: g.threshold, range: g.range, attack: g.attack, hold: g.hold, release: g.release } : null; }, this.smooth));
    if (s.dyn?.comp?.on) {
      const c = ctx.createDynamicsCompressor();
      const makeup = ctx.createGain();
      c.connect(makeup);
      st.push({
        input: c, output: makeup,
        set: (x) => {
          const v = x.dyn?.comp;
          if (!v) return;
          c.threshold.value = clamp(v.threshold, -100, 0);
          c.knee.value = clamp(v.knee, 0, 40);
          c.ratio.value = clamp(v.ratio, 1, 20);
          c.attack.value = clamp(v.attack / 1000, 0, 1);
          c.release.value = clamp(v.release / 1000, 0, 1);
          setParam(makeup.gain, dbGain(v.makeup), ctx, this.smooth());
        },
        dispose: () => { c.disconnect(); makeup.disconnect(); },
      });
    }
    (s.fx ?? []).forEach((f, i) => {
      if (f.on) st.push(this.effect(f.kind, i));
    });
    if (s.dyn?.limiter?.on) {
      const l = ctx.createDynamicsCompressor();
      l.ratio.value = 20;
      l.knee.value = 0;
      l.attack.value = 0.001;
      st.push({
        input: l, output: l,
        set: (x) => {
          const v = x.dyn?.limiter;
          if (!v) return;
          l.threshold.value = clamp(v.threshold, -60, 0);
          l.release.value = clamp(v.release / 1000, 0.01, 1);
        },
        dispose: () => l.disconnect(),
      });
    }
    let prev: AudioNode = this.input;
    for (const x of st) {
      prev.connect(x.input);
      prev = x.output;
    }
    prev.connect(this.pan);
    this.stages = st;
    this.shape = shape;
  }

  private effect(kind: AudioFxKind, i: number): Stage {
    const ctx = this.ctx;
    const values = (s: Strip) => {
      const f = s.fx?.[i];
      return f && f.kind === kind ? fxParams(f) : null;
    };
    if (kind === 'deesser') return worklet(ctx, this.worklets, 'oex-deesser', values, this.smooth);
    if (kind === 'noisegate') return worklet(ctx, this.worklets, 'oex-gate', values, this.smooth);
    if (kind === 'pitch') return worklet(ctx, this.worklets, 'oex-pitch', values, this.smooth);
    const input = ctx.createGain(), output = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain();
    input.connect(dry).connect(output);
    wet.connect(output);
    const nodes: AudioNode[] = [input, output, dry, wet];
    let set: (p: Record<string, number>) => void = () => {};
    if (kind === 'reverb') {
      const conv = ctx.createConvolver();
      input.connect(conv).connect(wet);
      nodes.push(conv);
      let key = '';
      set = (p) => {
        const k = `${p.size}|${p.decay}|${p.predelay}|${p.damping}`;
        if (k !== key) {
          key = k;
          const ir = impulse(p.size, p.decay, p.predelay, p.damping, ctx.sampleRate);
          const b = ctx.createBuffer(2, ir[0].length, ctx.sampleRate);
          b.getChannelData(0).set(ir[0]);
          b.getChannelData(1).set(ir[1]);
          conv.buffer = b;
        }
        setParam(dry.gain, 1 - p.mix * 0.5, ctx, this.smooth());
        setParam(wet.gain, p.mix, ctx, this.smooth());
      };
    } else if (kind === 'delay') {
      const d = ctx.createDelay(2.5), tone = ctx.createBiquadFilter(), fb = ctx.createGain();
      tone.type = 'lowpass';
      input.connect(d).connect(tone).connect(wet);
      tone.connect(fb).connect(d);
      nodes.push(d, tone, fb);
      set = (p) => {
        setParam(d.delayTime, clamp(p.time / 1000, 0.001, 2.5), ctx, this.smooth());
        setParam(fb.gain, clamp(p.feedback, 0, 0.95), ctx, this.smooth());
        setParam(tone.frequency, clamp(p.tone, 200, ctx.sampleRate * 0.49), ctx, this.smooth());
        setParam(dry.gain, 1, ctx, this.smooth());
        setParam(wet.gain, p.mix, ctx, this.smooth());
      };
    } else if (kind === 'chorus') {
      // Each ear its own delay swept the opposite way.
      const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
      const dl = ctx.createDelay(0.1), dr = ctx.createDelay(0.1);
      const lfo = ctx.createOscillator(), depth = ctx.createGain(), inv = ctx.createGain();
      inv.gain.value = -1;
      input.connect(split);
      split.connect(dl, 0);
      split.connect(dr, 1);
      dl.connect(merge, 0, 0);
      dr.connect(merge, 0, 1);
      merge.connect(wet);
      lfo.connect(depth);
      depth.connect(dl.delayTime);
      depth.connect(inv).connect(dr.delayTime);
      lfo.start();
      nodes.push(split, merge, dl, dr, depth, inv);
      set = (p) => {
        setParam(lfo.frequency, clamp(p.rate, 0.01, 20), ctx, this.smooth());
        setParam(depth.gain, clamp(p.depth / 1000, 0, 0.02), ctx, this.smooth());
        setParam(dl.delayTime, clamp(p.delay / 1000, 0.001, 0.05), ctx, this.smooth());
        setParam(dr.delayTime, clamp(p.delay / 1000, 0.001, 0.05), ctx, this.smooth());
        setParam(dry.gain, 1 - p.mix * 0.5, ctx, this.smooth());
        setParam(wet.gain, p.mix, ctx, this.smooth());
      };
      return {
        input, output,
        set: (s) => { const v = values(s); if (v) set(v); },
        dispose: () => { try { lfo.stop(); } catch { /* not started */ } lfo.disconnect(); nodes.forEach((n) => n.disconnect()); },
      };
    }
    return {
      input, output,
      set: (s) => { const v = values(s); if (v) set(v); },
      dispose: () => nodes.forEach((n) => n.disconnect()),
    };
  }

  connect(dest: AudioNode) {
    if (this.dest === dest) return;
    if (this.dest) try { this.fader.disconnect(this.dest); } catch { /* not connected */ }
    this.fader.connect(dest);
    this.dest = dest;
  }

  /** Peak and RMS after the fader, dBFS, left and right. */
  level(buf: Float32Array<ArrayBuffer>): { peak: [number, number]; rms: [number, number] } {
    const peak: [number, number] = [-Infinity, -Infinity], rms: [number, number] = [-Infinity, -Infinity];
    this.meters.forEach((a, c) => {
      a.getFloatTimeDomainData(buf);
      let m = 0, s = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = Math.abs(buf[i]);
        if (v > m) m = v;
        s += v * v;
      }
      peak[c] = m > 0 ? 20 * Math.log10(m) : -Infinity;
      rms[c] = s > 0 ? 10 * Math.log10(s / buf.length) : -Infinity;
    });
    return { peak, rms };
  }

  dispose() {
    for (const st of this.stages) st.dispose();
    this.stages = [];
    for (const n of [this.input, this.pan, this.fader, this.split, ...this.meters]) n?.disconnect();
  }
}

/** Track automation: fader (dB) and pan at a timeline frame, or null where there is none. */
function automation(tl: FilmTimeline, trackId: string, prop: 'gain' | 'pan', f: number): number | null {
  const keys = tl.tracks.find((t) => t.id === trackId)?.auto?.[prop];
  return keys?.length ? valueAt(keys, f, 0) : null;
}

/** All the strips of a timeline: tracks into buses or the main output. */
export class Mixer {
  readonly strips = new Map<string, StripChain>();
  readonly master: StripChain;
  /** K-weighted main output (left, right) for loudness meters. */
  readonly loudness: AnalyserNode[] = [];
  private loudNodes: AudioNode[] = [];

  constructor(readonly ctx: BaseAudioContext, dest: AudioNode, readonly worklets: boolean, readonly meter = true) {
    this.master = new StripChain(ctx, worklets, meter);
    this.master.connect(dest);
    if (meter && typeof ctx.createIIRFilter === 'function') {
      const [shelf, hp] = kWeighting(ctx.sampleRate);
      const a = ctx.createIIRFilter(shelf.slice(0, 3), [1, shelf[3], shelf[4]]);
      const b = ctx.createIIRFilter(hp.slice(0, 3), [1, hp[3], hp[4]]);
      const split = ctx.createChannelSplitter(2);
      this.master.fader.connect(a).connect(b).connect(split);
      for (let i = 0; i < 2; i++) {
        const an = ctx.createAnalyser();
        an.fftSize = 32768;
        split.connect(an, i);
        this.loudness.push(an);
      }
      this.loudNodes = [a, b, split];
    }
  }

  private strip(id: string): StripChain {
    let s = this.strips.get(id);
    if (!s) {
      s = new StripChain(this.ctx, this.worklets, this.meter);
      this.strips.set(id, s);
    }
    return s;
  }

  /** Follows the timeline's tracks, buses and their settings. */
  sync(tl: FilmTimeline) {
    const want = new Set<string>();
    const tracks = tracksOf(tl, 'audio');
    const solo = tracks.some((t) => t.strip?.solo);
    for (const b of tl.buses) {
      want.add(b.id);
      const s = this.strip(b.id);
      s.apply(b.strip, true);
      s.connect(this.master.input);
    }
    for (const t of tracks) {
      want.add(t.id);
      const strip = t.strip ?? defaultStrip();
      const s = this.strip(t.id);
      const heard = t.on && !strip.mute && (!solo || !!strip.solo);
      // Automation drives the fader of a track that is heard; a silenced one stays at zero.
      s.automated = { gain: heard && !!t.auto?.gain?.length, pan: !!t.auto?.pan?.length };
      s.apply(strip, heard);
      const bus = strip.bus && tl.buses.some((b) => b.id === strip.bus) ? this.strips.get(strip.bus)! : this.master;
      s.connect(bus.input);
    }
    this.master.apply(tl.master, true);
    for (const [id, s] of this.strips) {
      if (!want.has(id)) {
        s.dispose();
        this.strips.delete(id);
      }
    }
  }

  input(trackId: string): AudioNode | null {
    return this.strips.get(trackId)?.input ?? null;
  }

  /** Schedules track automation for timeline frames [f0, f1), frame f0 at context time c0 (rate: timeline seconds per second). */
  automate(tl: FilmTimeline, f0: number, f1: number, c0: number, rate: number) {
    const fps = exactFps(tl.fps);
    for (const t of tracksOf(tl, 'audio')) {
      const s = this.strips.get(t.id);
      if (!s) continue;
      for (const prop of ['gain', 'pan'] as const) {
        if (!(prop === 'gain' ? s.automated.gain : s.automated.pan)) continue;
        const param = prop === 'gain' ? s.fader.gain : s.pan.pan;
        const step = Math.max(1, Math.round(fps * 0.02));
        const lo = Math.min(f0, f1), hi = Math.max(f0, f1);
        for (let f = lo; f <= hi; f += step) {
          const v = automation(tl, t.id, prop, f);
          if (v === null) continue;
          const when = c0 + (f - f0) / fps / rate;
          if (when < this.ctx.currentTime) continue;
          param.linearRampToValueAtTime(prop === 'gain' ? dbGain(v) : clamp(v, -1, 1), when);
        }
      }
    }
  }

  dispose() {
    for (const s of this.strips.values()) s.dispose();
    this.strips.clear();
    this.master.dispose();
    for (const n of [...this.loudNodes, ...this.loudness]) n.disconnect();
  }
}

// ---------------------------------------------------------------- playing

interface Playing {
  film: Film;
  tl: FilmTimeline;
  /** Timeline seconds at context time c0; rate in timeline seconds per second (negative: backwards). */
  t0: number;
  c0: number;
  rate: number;
  /** Timeline seconds scheduled up to (or down to, backwards). */
  next: number;
  sources: Set<AudioBufferSourceNode>;
  timer: number;
  busy: boolean;
}

export interface Recording {
  /** Context time it began. */
  readonly startedAt: number;
  /** Highest input level since the last call (0 … 1). */
  level(): number;
  stop(): Promise<Float32Array[]>;
}

const XFADE = 480;

/** Plays timelines live: what the viewer and the Film layer hear. */
export class FilmAudio {
  readonly ctx: AudioContext;
  readonly sound: MediaSound;
  readonly output: GainNode;
  private mixer: Mixer | null = null;
  readonly ready: Promise<Mixer>;
  private playing: Playing | null = null;
  private scrubbing: AudioBufferSourceNode[] = [];
  private meterBuf = new Float32Array(2048);
  private loudBuf = new Float32Array(32768);
  private loudTimer = 0;
  private blockPowers: number[] = [];
  private short: number[] = [];
  private livePeak = 0;
  private gated: number[] = [];

  constructor(assets: Assets, sound?: MediaSound, out?: (ctx: AudioContext) => AudioNode) {
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
    } catch {
      ctx = new AudioContext({ latencyHint: 'interactive' });
    }
    this.ctx = ctx;
    this.sound = sound ?? new MediaSound(assets);
    this.output = ctx.createGain();
    this.output.connect(out?.(ctx) ?? ctx.destination);
    this.ready = loadWorklets(ctx).then((w) => (this.mixer = new Mixer(ctx, this.output, w)));
  }

  /** Overall volume (0 … 1, after the main output's fader). */
  set volume(v: number) {
    const g = Math.max(0, Math.min(2, v));
    if (Math.abs(this.output.gain.value - g) > 1e-4) this.output.gain.setTargetAtTime(g, this.ctx.currentTime, 0.02);
  }

  /** The context runs (it waits for a click before it may make sound). */
  get running(): boolean {
    return this.ctx.state === 'running';
  }

  async resume() {
    if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
  }

  /** Strip settings changed (faders, EQ, mutes …): applied at once. */
  async sync(tl: FilmTimeline) {
    (await this.ready).sync(tl);
  }

  get isPlaying(): boolean {
    return !!this.playing;
  }

  /** Playing rate (0 when stopped). */
  get rate(): number {
    return this.playing?.rate ?? 0;
  }

  /** When playing began: the context time and the timeline seconds heard then. */
  playingFrom(): { c0: number; t0: number; rate: number } | null {
    const p = this.playing;
    return p ? { c0: p.c0, t0: p.t0, rate: p.rate } : null;
  }

  /** Starts playing a timeline from a frame at a rate (1 forwards, -1 backwards, 2 twice as fast …). */
  async play(film: Film, tl: FilmTimeline, frame: number, rate = 1) {
    this.stop();
    const mixer = await this.ready;
    await this.resume();
    mixer.sync(tl);
    if (!rate) return;
    const fps = exactFps(tl.fps);
    const p: Playing = { film, tl, t0: frame / fps, c0: this.ctx.currentTime + 0.08, rate, next: frame / fps, sources: new Set(), timer: 0, busy: false };
    this.playing = p;
    this.resetLoudness(false);
    void this.fill(p);
    p.timer = window.setInterval(() => void this.fill(p), 150);
    this.loudTimer = window.setInterval(() => this.measure(), 100);
  }

  /** Clips or their sound changed while playing: carries on from where it is with the new sound. */
  async edit(film: Film, tl: FilmTimeline) {
    const p = this.playing;
    if (!p) return this.sync(tl);
    const f = this.frame();
    if (f !== null) await this.play(film, tl, f, p.rate);
  }

  stop() {
    const p = this.playing;
    if (!p) return;
    this.playing = null;
    clearInterval(p.timer);
    clearInterval(this.loudTimer);
    for (const s of p.sources) {
      try {
        s.stop();
      } catch {
        /* not started */
      }
      s.disconnect();
    }
    p.sources.clear();
    const m = this.mixer;
    if (m) for (const s of m.strips.values()) {
      s.fader.gain.cancelScheduledValues(0);
      s.pan.pan.cancelScheduledValues(0);
    }
  }

  /** The frame heard now (null when not playing). */
  frame(): number | null {
    const p = this.playing;
    if (!p) return null;
    const lat = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
    const t = p.t0 + Math.max(0, this.ctx.currentTime - lat - p.c0) * p.rate;
    return Math.max(0, t * exactFps(p.tl.fps));
  }

  private async fill(p: Playing) {
    if (p.busy || this.playing !== p) return;
    p.busy = true;
    try {
      const at = (t: number) => p.c0 + (t - p.t0) / p.rate;
      while (this.playing === p && at(p.next) - this.ctx.currentTime < 1.2) {
        const span = 0.5 * Math.abs(p.rate);
        const ta = p.rate > 0 ? p.next : p.next - span;
        const tb = p.rate > 0 ? p.next + span : p.next;
        p.next = p.rate > 0 ? tb : ta;
        if (tb <= 0) break;
        await this.block(p, Math.max(0, ta), tb);
      }
    } finally {
      p.busy = false;
    }
  }

  /** Schedules timeline seconds [ta, tb) of every heard track. */
  private async block(p: Playing, ta: number, tb: number) {
    const mixer = this.mixer!;
    const sa = Math.round(ta * RATE), sb = Math.round(tb * RATE);
    const fps = exactFps(p.tl.fps);
    const at = (t: number) => p.c0 + (t - p.t0) / p.rate;
    mixer.automate(p.tl, ta * fps, tb * fps, at(ta), p.rate);
    const jobs: Promise<void>[] = [];
    for (const track of audibleTracks(p.tl)) {
      const input = mixer.input(track.id);
      if (!input) continue;
      for (const c of p.tl.clips) {
        if (c.track !== track.id) continue;
        const [fa, fb] = audibleSpan(p.tl, c);
        const A = sampleOf(p.tl, fa), B = sampleOf(p.tl, fb);
        if (B <= sa || A >= sb) continue;
        const end = Math.min(B, sb + XFADE);
        jobs.push(clipSound(p.film, p.tl, c, sa, end, this.sound).then((res) => {
          if (!res || this.playing !== p) return;
          const len = res.ch[0].length;
          // Pieces overlap by 10 ms and cross-fade, so joins are smooth even where speed changes stretch the sound.
          if (res.at === sa && sa > A) for (let i = 0; i < Math.min(XFADE, len); i++) { res.ch[0][i] *= i / XFADE; res.ch[1][i] *= i / XFADE; }
          if (end > sb) for (let i = Math.max(0, sb - res.at); i < len; i++) { const g = (end - res.at - i) / XFADE; res.ch[0][i] *= g; res.ch[1][i] *= g; }
          this.schedule(p, input, res.at, res.ch, at);
        }).catch(() => {}));
      }
    }
    await Promise.all(jobs);
  }

  private schedule(p: Playing, input: AudioNode, at: number, ch: Float32Array[], ctxAt: (t: number) => number) {
    const len = ch[0].length;
    if (!len) return;
    const buf = this.ctx.createBuffer(2, len, RATE);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      d.set(ch[c]);
      if (p.rate < 0) d.reverse();
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.abs(p.rate);
    src.connect(input);
    let when = p.rate > 0 ? ctxAt(at / RATE) : ctxAt((at + len) / RATE);
    let offset = 0;
    const now = this.ctx.currentTime;
    if (when < now) {
      offset = (now - when) * Math.abs(p.rate);
      when = now;
      if (offset >= buf.duration) return;
    }
    src.start(when, offset);
    p.sources.add(src);
    src.onended = () => {
      p.sources.delete(src);
      src.disconnect();
    };
  }

  /** A moment of sound at a frame, as the playhead is dragged. */
  async scrub(film: Film, tl: FilmTimeline, frame: number) {
    if (this.playing) return;
    const mixer = await this.ready;
    await this.resume();
    mixer.sync(tl);
    for (const s of this.scrubbing) {
      try {
        s.stop();
      } catch {
        /* ended */
      }
    }
    this.scrubbing = [];
    const sa = sampleOf(tl, frame), n = Math.round(RATE * 0.08), fade = Math.round(RATE * 0.005);
    for (const track of audibleTracks(tl)) {
      const input = mixer.input(track.id);
      if (!input) continue;
      const parts = await Promise.all(tl.clips.filter((c) => c.track === track.id).map((c) => clipSound(film, tl, c, sa, sa + n, this.sound).catch(() => null)));
      const buf = this.ctx.createBuffer(2, n, RATE);
      let any = false;
      for (const p of parts) {
        if (!p) continue;
        any = true;
        for (let c = 0; c < 2; c++) {
          const d = buf.getChannelData(c);
          for (let j = 0; j < p.ch[c].length; j++) d[p.at - sa + j] += p.ch[c][j];
        }
      }
      if (!any) continue;
      for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < fade; i++) {
          d[i] *= i / fade;
          d[n - 1 - i] *= i / fade;
        }
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(input);
      src.start();
      this.scrubbing.push(src);
    }
  }

  /** Meter readings of every strip ('master' for the main output). */
  levels(): Record<string, { peak: [number, number]; rms: [number, number] }> {
    const m = this.mixer;
    const out: Record<string, { peak: [number, number]; rms: [number, number] }> = {};
    if (!m) return out;
    for (const [id, s] of m.strips) out[id] = s.level(this.meterBuf);
    out.master = m.master.level(this.meterBuf);
    return out;
  }

  private measure() {
    const an = this.mixer?.loudness;
    if (!an?.length || !this.playing) return;
    const N = this.loudBuf.length, w400 = Math.round(0.4 * this.ctx.sampleRate), w100 = Math.round(0.1 * this.ctx.sampleRate);
    let m400 = 0, m100 = 0;
    for (const a of an) {
      a.getFloatTimeDomainData(this.loudBuf);
      for (let i = N - w400; i < N; i++) {
        const v = this.loudBuf[i] * this.loudBuf[i];
        m400 += v;
        if (i >= N - w100) m100 += v;
      }
    }
    m400 /= w400;
    m100 /= w100;
    this.blockPowers = [...this.blockPowers.slice(-3), m400];
    this.short = [...this.short.slice(-29), m100];
    this.gated.push(m400);
    // True peak of the main output's last moment.
    const master = this.mixer!.master.meters;
    for (const a of master) {
      a.getFloatTimeDomainData(this.meterBuf);
      const b = this.meterBuf;
      for (let i = 1; i + 2 < b.length; i++) {
        const p0 = b[i - 1], p1 = b[i], p2 = b[i + 1], p3 = b[i + 2];
        if (Math.abs(p1) > this.livePeak) this.livePeak = Math.abs(p1);
        for (let k = 1; k < 4; k++) {
          const t = k / 4;
          const v = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
          if (Math.abs(v) > this.livePeak) this.livePeak = Math.abs(v);
        }
      }
    }
  }

  /** Live loudness of the main output: momentary (400 ms), short-term (3 s), integrated since reset, true peak. */
  loudness(): { momentary: number; shortTerm: number; integrated: number; truePeak: number } {
    const lufs = (p: number) => (p > 0 ? -0.691 + 10 * Math.log10(p) : -Infinity);
    const last = this.blockPowers[this.blockPowers.length - 1] ?? 0;
    const st = this.short.length ? this.short.reduce((a, b) => a + b, 0) / this.short.length : 0;
    const abs = this.gated.filter((p) => lufs(p) > -70);
    const mean = abs.reduce((a, b) => a + b, 0) / Math.max(1, abs.length);
    const rel = abs.filter((p) => lufs(p) > lufs(mean) - 10);
    const integrated = rel.length ? lufs(rel.reduce((a, b) => a + b, 0) / rel.length) : -Infinity;
    return { momentary: lufs(last), shortTerm: lufs(st), integrated, truePeak: this.livePeak > 0 ? 20 * Math.log10(this.livePeak) : -Infinity };
  }

  resetLoudness(all = true) {
    this.blockPowers = [];
    this.short = [];
    if (all) {
      this.gated = [];
      this.livePeak = 0;
    }
  }

  /** Records from a microphone (or another input) until stopped. */
  async record(deviceId?: string): Promise<Recording> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } },
    });
    await this.resume();
    const ctx = this.ctx;
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 2, 2);
    const silent = ctx.createGain();
    silent.gain.value = 0;
    const parts: Float32Array[][] = [];
    let peak = 0;
    proc.onaudioprocess = (e) => {
      const b = e.inputBuffer;
      const l = b.getChannelData(0).slice();
      const r = (b.numberOfChannels > 1 ? b.getChannelData(1) : b.getChannelData(0)).slice();
      parts.push([l, r]);
      for (let i = 0; i < l.length; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
    };
    src.connect(proc);
    proc.connect(silent).connect(ctx.destination);
    const startedAt = ctx.currentTime;
    return {
      startedAt,
      level: () => {
        const p = peak;
        peak = 0;
        return p;
      },
      stop: async () => {
        src.disconnect();
        proc.disconnect();
        silent.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        const n = parts.reduce((a, p) => a + p[0].length, 0);
        let ch: Float32Array[] = [new Float32Array(n), new Float32Array(n)];
        let o = 0;
        for (const p of parts) {
          ch[0].set(p[0], o);
          ch[1].set(p[1], o);
          o += p[0].length;
        }
        if (ctx.sampleRate !== RATE) {
          const k = ctx.sampleRate / RATE;
          const m = Math.floor(n / k);
          const pos = new Float64Array(m);
          for (let j = 0; j < m; j++) pos[j] = j * k;
          ch = ch.map((c) => readAt(c, pos));
        }
        return ch;
      },
    };
  }

  dispose() {
    this.stop();
    this.mixer?.dispose();
    void this.ctx.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- mixing offline

export interface MixOptions {
  signal?: AbortSignal;
  /** Seconds mixed at a time. */
  piece?: number;
  progress?: (done: number) => void;
}

/**
 * Mixes a timeline's sound over frames [from, to) through all its strips, piece by piece (each
 * starts 2 s early so reverbs and compressors are settled, and joins the last with a 10 ms
 * crossfade). Each piece is handed on as it is done, with its first sample's place from `from`.
 */
export async function renderMix(film: Film, tl: FilmTimeline, from: number, to: number, sound: MediaSound, each: (ch: Float32Array[], at: number) => void | Promise<void>, o: MixOptions = {}) {
  const S0 = sampleOf(tl, from), S1 = sampleOf(tl, to);
  const L = Math.round((o.piece ?? 20) * RATE), P = 2 * RATE;
  let tail: Float32Array[] | null = null;
  for (let w0 = S0; w0 < S1; w0 += L) {
    if (o.signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    const w1 = Math.min(S1, w0 + L);
    const r0 = Math.max(0, w0 - P), r1 = w1 + XFADE;
    const ctx = new OfflineAudioContext(2, r1 - r0, RATE);
    const mixer = new Mixer(ctx, ctx.destination, await loadWorklets(ctx), false);
    mixer.sync(tl);
    const fps = exactFps(tl.fps);
    mixer.automate(tl, (r0 / RATE) * fps, (r1 / RATE) * fps, 0, 1);
    const jobs: Promise<void>[] = [];
    for (const track of audibleTracks(tl)) {
      const input = mixer.input(track.id);
      if (!input) continue;
      for (const c of tl.clips) {
        if (c.track !== track.id) continue;
        jobs.push(clipSound(film, tl, c, r0, r1, sound).then((res) => {
          if (!res) return;
          const b = ctx.createBuffer(2, res.ch[0].length, RATE);
          b.getChannelData(0).set(res.ch[0]);
          b.getChannelData(1).set(res.ch[1]);
          const src = ctx.createBufferSource();
          src.buffer = b;
          src.connect(input);
          src.start((res.at - r0) / RATE);
        }));
      }
    }
    await Promise.all(jobs);
    const out = await ctx.startRendering();
    mixer.dispose();
    const ch = [0, 1].map((i) => out.getChannelData(i));
    const piece = ch.map((c) => c.slice(w0 - r0, w1 - r0));
    if (tail) {
      for (let c = 0; c < 2; c++) {
        for (let i = 0; i < Math.min(XFADE, piece[c].length); i++) piece[c][i] = tail[c][i] * (1 - i / XFADE) + piece[c][i] * (i / XFADE);
      }
    }
    tail = ch.map((c) => c.slice(w1 - r0, w1 - r0 + XFADE));
    await each(piece, w0 - S0);
    o.progress?.((w1 - S0) / Math.max(1, S1 - S0));
  }
}

/** The whole mix of frames [from, to) in memory (bounces and short renders). */
export async function mixdown(film: Film, tl: FilmTimeline, from: number, to: number, sound: MediaSound, o: MixOptions = {}): Promise<Float32Array[]> {
  const n = sampleOf(tl, to) - sampleOf(tl, from);
  const out = [new Float32Array(Math.max(0, n)), new Float32Array(Math.max(0, n))];
  await renderMix(film, tl, from, to, sound, (ch, at) => {
    out[0].set(ch[0], at);
    out[1].set(ch[1], at);
  }, o);
  return out;
}

/** Measures a timeline's mix (BS.1770 / EBU R128): integrated, range, highest momentary and short-term, true peak. */
export async function measureMix(film: Film, tl: FilmTimeline, from: number, to: number, sound: MediaSound, o: MixOptions = {}) {
  const meter = new LoudnessMeter(RATE);
  await renderMix(film, tl, from, to, sound, (ch) => meter.push(ch), o);
  return meter.result();
}
