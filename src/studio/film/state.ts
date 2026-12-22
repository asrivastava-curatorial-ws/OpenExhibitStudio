// Film workspace state: the film and timeline open, the page, playheads, selections, the source
// viewer, tools and playback (the picture follows the sound's clock while playing).

import { signal } from '@preact/signals';
import type { Asset, Exhibit } from '../../shared/model';
import type { Film, FilmClip, FilmTimeline, FilmTrack, Multicam, PoolClip, TrackKind } from '../../shared/film';
import {
  clipsForMulticam, defaultAudio, defaultVideo, exactFps, newFilm, newTimeline, nominalFps, timelineEnd, tracksOf,
} from '../../shared/film';
import { newId } from '../../shared/model';
import type { Engine } from '../../engine/engine';
import { FilmAudio, MediaSound } from '../../engine/film/audio';
import { FilmRenderer } from '../../engine/film/render';
import type { SourceFrame } from '../../engine/live/sources';
import { doc, update } from '../state';

export type FilmPage = 'media' | 'photo' | 'cut' | 'edit' | 'composite' | 'colour' | 'sound' | 'deliver';

export const PAGES: [FilmPage, string, string][] = [
  ['media', 'Media', '🗂'], ['photo', 'Photo', '🖼'], ['cut', 'Cut', '✂'], ['edit', 'Edit', '🎬'],
  ['composite', 'Composite', '⧉'], ['colour', 'Colour', '◐'], ['sound', 'Sound', '♫'], ['deliver', 'Deliver', '🚀'],
];

export const page = signal<FilmPage>('edit');
export const filmId = signal('');
export const tlId = signal('');

export function films(): Film[] {
  return doc.value?.films ?? [];
}

export function film(): Film | undefined {
  const fs = films();
  return fs.find((f) => f.id === filmId.value) ?? fs[0];
}

export function timeline(): FilmTimeline | undefined {
  const f = film();
  if (!f) return undefined;
  return f.timelines.find((t) => t.id === (tlId.value || f.current)) ?? f.timelines[0];
}

export function asset(id: string | undefined): Asset | undefined {
  return id ? doc.value?.assets[id] : undefined;
}

export function changeFilm(fn: (f: Film, d: Exhibit) => void, coalesce = '') {
  const id = film()?.id;
  if (!id) return;
  update((d) => {
    const f = d.films?.find((x) => x.id === id);
    if (f) fn(f, d);
  }, coalesce);
}

export function changeTl(fn: (tl: FilmTimeline, f: Film, d: Exhibit) => void, coalesce = '') {
  const tid = timeline()?.id;
  changeFilm((f, d) => {
    const t = f.timelines.find((x) => x.id === tid);
    if (t) fn(t, f, d);
  }, coalesce);
}

export function createFilm(name: string, width = 1920, height = 1080, fps = 25) {
  const f = newFilm(name, width, height, fps);
  update((d) => void (d.films ??= []).push(f));
  filmId.value = f.id;
  tlId.value = f.timelines[0].id;
  return f;
}

export function openTimeline(id: string) {
  tlId.value = id;
  changeFilm((f) => void (f.current = id), 'open-timeline');
  sel.value = [];
  playhead.value = heads.get(id) ?? 0;
}

export function newTimelineIn(name: string, bin?: string): FilmTimeline {
  const f = film()!;
  const t = newTimeline(name, f.settings.width, f.settings.height, f.settings.fps);
  changeFilm((x) => {
    x.timelines.push(t);
    x.pool.push({ id: newId('P'), bin: bin ?? x.bins[0].id, kind: 'timeline', name, timeline: t.id });
  });
  openTimeline(t.id);
  return t;
}

// ---------------------------------------------------------------- editing state

/** Timeline playhead (frames); each timeline keeps its own while Studio runs. */
export const playhead = signal(0);
const heads = new Map<string, number>();
export function setPlayhead(f: number) {
  const t = timeline();
  const v = Math.max(0, Math.round(f));
  playhead.value = v;
  if (t) heads.set(t.id, v);
}

export const sel = signal<string[]>([]);
export const selMarker = signal<string>('');
/** The edit point selected for trimming: a clip edge, or both sides of a cut (roll). */
export const selEdge = signal<null | { clip: string; edge: 'start' | 'end'; roll?: string }>(null);
export type Tool = 'select' | 'trim' | 'blade' | 'dynamic';
export const tool = signal<Tool>('select');
export const snapping = signal(true);
export const linkedSel = signal(true);
/** Timeline zoom: pixels per frame. */
export const scale = signal(3);
export const trackHeight = signal<Record<TrackKind, number>>({ video: 54, audio: 48, subtitle: 28 });
/** Tracks the source goes to (V and A destinations). */
export const destVideo = signal('');
export const destAudio = signal('');
/** Which viewer the transport keys act on. */
export const focus = signal<'source' | 'timeline'>('timeline');
export const previewScale = signal<'auto' | 'full' | 'half' | 'quarter'>('auto');
export const showSubtitles = signal(true);
export const loopPlay = signal(false);
export const bypassGrades = signal(false);
export const bypassFx = signal(false);
export const clipboard = signal<FilmClip[]>([]);

// ---------------------------------------------------------------- the source viewer

export interface SourceState {
  /** A pool clip (media), a timeline or a multicam clip opened as a source. */
  asset?: string;
  pool?: string;
  timeline?: string;
  multicam?: string;
  /** Marks, frames of the source timeline. */
  in?: number;
  out?: number;
}

export const source = signal<SourceState | null>(null);
export const sourceHead = signal(0);

const sourceTls = new Map<string, FilmTimeline>();

/** A media file as a little timeline of its own (picture on V1, sound on A1), for the source viewer. */
export function sourceTimeline(a: Asset): FilmTimeline {
  const f = film();
  const fps = a.fps || a.media?.video?.fps || f?.settings.fps || 25;
  const key = `${a.id}|${a.duration}|${fps}|${a.width}x${a.height}|${a.proxy ?? ''}`;
  let t = sourceTls.get(key);
  if (t) return t;
  const w = a.media?.video?.width ?? a.width ?? f?.settings.width ?? 1920;
  const h = a.media?.video?.height ?? a.height ?? f?.settings.height ?? 1080;
  t = newTimeline(a.name, w, h, fps);
  t.id = `src:${a.id}`;
  const v = t.tracks[0], au = t.tracks[1];
  const len = a.kind === 'image' ? 10 * nominalFps(fps) : Math.max(1, Math.round((a.duration ?? 10) * exactFps(fps)));
  if (a.kind === 'video' || a.kind === 'image') t.clips.push({ id: 'sv', track: v.id, start: 0, length: len, in: 0, src: { kind: 'media', asset: a.id }, video: defaultVideo() });
  if (a.kind === 'audio' || (a.kind === 'video' && (a.media ? !!a.media.audio : true))) t.clips.push({ id: 'sa', track: au.id, start: 0, length: len, in: 0, src: { kind: 'media', asset: a.id }, audio: defaultAudio() });
  sourceTls.set(key, t);
  return t;
}

/** A multicam clip as a source: its first angle's picture and sound for its whole length. */
export function multicamTimeline(m: Multicam): FilmTimeline {
  const f = film();
  const first = asset(m.angles[0]?.asset);
  const fps = first?.fps || first?.media?.video?.fps || f?.settings.fps || 25;
  const key = `mc|${m.id}|${m.length}|${fps}|${m.angles.map((a) => `${a.asset}@${a.offset}`).join(',')}`;
  let t = sourceTls.get(key);
  if (t) return t;
  const w = first?.media?.video?.width ?? first?.width ?? f?.settings.width ?? 1920;
  const h = first?.media?.video?.height ?? first?.height ?? f?.settings.height ?? 1080;
  t = newTimeline(m.name, w, h, fps);
  t.id = `mc:${m.id}`;
  t.clips.push(...clipsForMulticam(t, m, 0, t.tracks[0].id, t.tracks[1].id));
  sourceTls.set(key, t);
  return t;
}

export function sourceTl(): FilmTimeline | undefined {
  const s = source.value;
  if (!s) return undefined;
  if (s.timeline) return film()?.timelines.find((t) => t.id === s.timeline);
  if (s.multicam) {
    const m = film()?.multicams.find((x) => x.id === s.multicam);
    return m ? multicamTimeline(m) : undefined;
  }
  const a = asset(s.asset);
  return a ? sourceTimeline(a) : undefined;
}

export function openSource(s: SourceState) {
  stopPlay();
  source.value = s;
  const pc = s.pool ? film()?.pool.find((p) => p.id === s.pool) : undefined;
  const t = sourceTl();
  if (pc && t) {
    // Marks kept on the pool clip (seconds).
    const fps = exactFps(t.fps);
    source.value = { ...s, in: pc.in !== undefined ? Math.round(pc.in * fps) : undefined, out: pc.out !== undefined ? Math.round(pc.out * fps) : undefined };
  }
  sourceHead.value = source.value?.in ?? 0;
  focus.value = 'source';
}

/** Saves source marks on its pool clip. */
export function setSourceMarks(inF: number | undefined, outF: number | undefined) {
  const s = source.value;
  if (!s) return;
  source.value = { ...s, in: inF, out: outF };
  const t = sourceTl();
  if (s.pool && t) {
    const fps = exactFps(t.fps);
    changeFilm((f) => {
      const p = f.pool.find((x) => x.id === s.pool);
      if (!p) return;
      p.in = inF === undefined ? undefined : inF / fps;
      p.out = outF === undefined ? undefined : outF / fps;
    }, `marks-${s.pool}`);
  }
}

// ---------------------------------------------------------------- views and playback

/** The engine that draws every viewer (set by the workspace). */
export let engine: Engine | null = null;
export let sound: MediaSound | null = null;
export let audio: FilmAudio | null = null;
const renderers = new Map<string, FilmRenderer>();

export function attachEngine(e: Engine | null) {
  if (!e) {
    stopPlay();
    for (const r of renderers.values()) r.dispose();
    renderers.clear();
    audio?.dispose();
    audio = null;
    sound = null;
    engine = null;
    return;
  }
  engine = e;
  sound = new MediaSound(e.assets);
  audio = new FilmAudio(e.assets, sound);
}

/** A renderer of its own for each viewer (they show different frames). */
export function rendererFor(key: string): FilmRenderer | null {
  if (!engine) return null;
  let r = renderers.get(key);
  if (!r) renderers.set(key, (r = new FilmRenderer(engine.liveRenderer)));
  return r;
}

export function releaseRenderer(key: string) {
  renderers.get(key)?.dispose();
  renderers.delete(key);
}

const views = new Map<string, { el: HTMLElement; frame: () => SourceFrame | null; checker?: boolean }>();
export const viewsRev = signal(0);

export function setView(key: string, el: HTMLElement | null, frame?: () => SourceFrame | null, checker = false) {
  if (el && frame) views.set(key, { el, frame, checker });
  else views.delete(key);
  viewsRev.value++;
}

export function viewList() {
  return [...views.values()].map((v) => ({ el: v.el, source: { frame: v.frame }, checker: v.checker }));
}

/** How big viewers draw: their own size, or a part of the timeline's. */
export function scaleFor(tl: FilmTimeline, el: HTMLElement | null): number {
  const q = previewScale.value;
  if (q === 'full') return 1;
  if (q === 'half') return 0.5;
  if (q === 'quarter') return 0.25;
  const w = (el?.clientWidth ?? 640) * (window.devicePixelRatio || 1);
  const h = (el?.clientHeight ?? 360) * (window.devicePixelRatio || 1);
  return Math.min(1, Math.max(0.1, Math.max(w / tl.width, h / tl.height)));
}

/** Work done after each frame the engine draws (scopes, meters). */
export const frameHooks = new Set<() => void>();

export const playing = signal<{ which: 'source' | 'timeline'; rate: number } | null>(null);
let raf = 0;

function tlFor(which: 'source' | 'timeline') {
  return which === 'source' ? sourceTl() : timeline();
}

/** Plays a viewer at a rate (1, 2, 4 … or backwards). */
export function startPlay(which: 'source' | 'timeline', rate = 1) {
  const f = film();
  const t = tlFor(which);
  if (!f || !t) return;
  stopPlay();
  const head = which === 'source' ? sourceHead : playhead;
  const fps = exactFps(t.fps);
  const end = which === 'source' ? (source.value?.out ?? timelineEnd(t)) : Math.max(1, timelineEnd(t));
  const start = which === 'source' ? (source.value?.in ?? 0) : 0;
  let from = head.value;
  if (rate > 0 && from >= end - 1) from = start;
  playing.value = { which, rate };
  void audio?.play(f, t, from, rate);
  const t0 = performance.now();
  const f0 = from;
  const tick = () => {
    raf = requestAnimationFrame(tick);
    const heard = audio?.running ? audio.frame() : null;
    let pos = heard ?? f0 + ((performance.now() - t0) / 1000) * fps * rate;
    if (rate > 0 && pos >= end) {
      if (loopPlay.value) {
        startPlay(which, rate);
        return;
      }
      pos = end - 1;
      stopPlay();
    } else if (rate < 0 && pos <= start) {
      pos = start;
      stopPlay();
    }
    if (which === 'source') sourceHead.value = Math.max(0, Math.floor(pos));
    else setPlayhead(Math.floor(pos));
  };
  raf = requestAnimationFrame(tick);
}

export function stopPlay() {
  cancelAnimationFrame(raf);
  raf = 0;
  audio?.stop();
  playing.value = null;
}

/** J, K and L: backwards, stop, forwards; pressed again, faster. */
export function shuttle(dir: -1 | 0 | 1) {
  const which = focus.value;
  const p = playing.value;
  if (dir === 0) return stopPlay();
  const cur = p && p.which === which ? p.rate : 0;
  const next = Math.sign(cur) === dir ? Math.min(32, Math.abs(cur) * 2) * dir : dir;
  startPlay(which, next);
}

export function togglePlay(which = focus.value) {
  if (playing.value) stopPlay();
  else startPlay(which, 1);
}

/** Sound under the playhead as it is dragged. */
export const scrubSound = signal(true);
export function scrubAt(which: 'source' | 'timeline', f: number) {
  if (!scrubSound.value || playing.value) return;
  const fl = film();
  const t = tlFor(which);
  if (fl && t) void audio?.scrub(fl, t, f);
}

// ---------------------------------------------------------------- helpers

export function trackLabel(t: FilmTrack): string {
  return t.name;
}

/** Destination tracks (the first of each kind when none is chosen). */
export function destinations(tl: FilmTimeline): { v?: string; a?: string } {
  const vs = tracksOf(tl, 'video'), as = tracksOf(tl, 'audio');
  return {
    v: vs.find((t) => t.id === destVideo.value)?.id ?? vs[0]?.id,
    a: as.find((t) => t.id === destAudio.value)?.id ?? as[0]?.id,
  };
}

export function poolClipOf(f: Film, id: string): PoolClip | undefined {
  return f.pool.find((p) => p.id === id);
}

/** Whether the viewer can play a file itself (else it needs optimised media). */
const playableCache = new Map<string, Promise<boolean>>();
export function playable(a: Asset): Promise<boolean> {
  if (a.kind === 'image') {
    if (/\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(a.path)) return Promise.resolve(true);
    return Promise.resolve(false);
  }
  if (a.codec === 'hap') return Promise.resolve(true);
  let p = playableCache.get(a.path);
  if (!p) {
    p = new Promise<boolean>((ok) => {
      const el = document.createElement(a.kind === 'audio' ? 'audio' : 'video');
      el.preload = 'auto';
      el.muted = true;
      const done = (v: boolean) => {
        clearTimeout(timer);
        el.removeAttribute('src');
        el.load();
        ok(v);
      };
      const timer = setTimeout(() => done(false), 6000);
      el.onloadeddata = () => done(a.kind === 'audio' || (el as HTMLVideoElement).videoWidth > 0);
      el.onerror = () => done(false);
      el.src = '/assets/' + a.path.replace(/^assets\//, '').split('/').map(encodeURIComponent).join('/');
    });
    playableCache.set(a.path, p);
  }
  return p;
}

export function fmtDuration(s: number | undefined): string {
  if (s === undefined || !Number.isFinite(s)) return '';
  const m = Math.floor(s / 60), sec = s - m * 60;
  return m ? `${m}:${sec.toFixed(0).padStart(2, '0')}` : `${sec.toFixed(1)} s`;
}
