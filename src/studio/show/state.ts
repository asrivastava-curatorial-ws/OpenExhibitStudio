// Show workspace state: the timeline being edited, its playhead and selection, Studio's own preview transport and
// the online transport (the real session, through Try it).

import { signal, computed } from '@preact/signals';
import type { Action, Asset, Cue, CueTweenProp, Exhibit, Keyframe, LayerType, MediaCue, Timeline, TimelineLayer } from '../../shared/model';
import { newId } from '../../shared/model';
import { LAYER, makeTimeline } from '../../shared/defs';
import { api } from '../../shared/api';
import { doc, update, live, coreState, trying, setTrying } from '../state';
import { naturalSize, cueValue, type ShowTransport } from '../../engine/show/show';
import { errorToast } from '../../ui/kit';

export const tlId = signal('');
/** Seconds. */
export const playhead = signal(0);
/** Studio's preview plays: the show-clock ms at which the playhead was at 0. */
export const playOrigin = signal<number | null>(null);
/** The real session plays the timeline (Try it runs). */
export const online = signal(false);
export const selCues = signal<string[]>([]);
export const selKey = signal<{ cue: string; prop: CueTweenProp; i: number } | null>(null);
export const inspect = signal<{ kind: 'cue' | 'control' | 'marker' | 'timeline' | 'display'; id: string } | null>(null);
/** Pixels a second in the timeline. */
export const pxPerSec = signal(60);
export const snap = signal(true);
/** Stage changes make keys at the playhead (else they change the cue, or the key already at the playhead). */
export const keyMode = signal(false);
/** Tween rows shown under the selected cue. */
export const expanded = signal(true);
export const displaysMode = signal(false);
export const muted = signal(false);

export const timelines = computed(() => doc.value?.timelines ?? []);
export const current = computed<Timeline | null>(() => timelines.value.find((t) => t.id === tlId.value) ?? timelines.value.find((t) => !t.aux && t.layers) ?? timelines.value[0] ?? null);

export function stageOf(tl: Timeline | null, d: Exhibit | null = doc.value): string {
  return tl?.stage || d?.screens[0]?.id || '';
}

export function changeTl(fn: (t: Timeline) => void, key = '') {
  const id = current.value?.id;
  if (!id) return;
  update((d) => {
    const t = d.timelines.find((x) => x.id === id);
    if (t) {
      fn(t);
      fitDuration(t);
    }
  }, key);
}

/** A show timeline is at least as long as its last cue. */
export function fitDuration(t: Timeline) {
  const end = Math.max(0, ...(t.layers ?? []).flatMap((l) => l.cues.map((c) => c.start + c.duration)), ...t.cues.map((c) => c.at));
  if (end > t.duration) t.duration = Math.ceil(end * 10) / 10;
}

export function findCue(t: Timeline | null, id: string): { cue: MediaCue; layer: TimelineLayer } | null {
  for (const layer of t?.layers ?? []) {
    const cue = layer.cues.find((c) => c.id === id);
    if (cue) return { cue, layer };
  }
  return null;
}

export function changeCue(id: string, fn: (c: MediaCue) => void, key = '') {
  changeTl((t) => {
    const f = findCue(t, id);
    if (f) fn(f.cue);
  }, key);
}

export function newShowTimeline(name: string, aux = false): Timeline {
  const t = makeTimeline(name);
  t.layers = [{ id: newId('TL'), name: 'Layer 1', cues: [] }, { id: newId('TL'), name: 'Layer 2', cues: [] }, { id: newId('TL'), name: 'Layer 3', cues: [] }];
  t.duration = 60;
  if (aux) t.aux = true;
  return t;
}

/** Makes the current timeline a show (layers of media cues) if it is not one. */
export function ensureLayers(t: Timeline) {
  t.layers ??= [{ id: newId('TL'), name: 'Layer 1', cues: [] }];
  if (!t.layers.length) t.layers.push({ id: newId('TL'), name: 'Layer 1', cues: [] });
}

/** What can be dropped on the stage or the timeline. */
export type MediaItem = { kind: 'asset'; asset: string } | { kind: 'layer'; type: LayerType; props?: Record<string, any> };
export const DRAG_TYPE = 'application/x-oex-media';

export function itemName(item: MediaItem, d: Exhibit | null = doc.value): string {
  return item.kind === 'asset' ? d?.assets[item.asset]?.name ?? 'Media' : LAYER[item.type]?.label ?? item.type;
}

/** A new cue for media, at `start` seconds, centred at (x, y) on the stage. */
export function makeCue(item: MediaItem, start: number, x: number | null, y: number | null, d: Exhibit): MediaCue {
  const stage = d.screens.find((s) => s.id === stageOf(current.value, d)) ?? d.screens[0];
  const W = stage?.width ?? 1920, H = stage?.height ?? 1080;
  let w: number, h: number, duration = 10;
  if (item.kind === 'asset') {
    const a: Asset | undefined = d.assets[item.asset];
    [w, h] = a?.kind === 'audio' ? [Math.round(W / 4), Math.round(H / 8)] : naturalSize(a, W, H);
    if (a?.duration && (a.kind === 'video' || a.kind === 'audio')) duration = Math.round(a.duration * 100) / 100;
  } else {
    const def = LAYER[item.type];
    [w, h] = item.type === 'shape' ? [W, H] : def ? [Math.min(W, def.size[0]), Math.min(H, def.size[1])] : [W / 2, H / 2];
  }
  return {
    id: newId('MC'), name: itemName(item, d), start: Math.max(0, start), duration,
    source: item.kind === 'asset' ? { kind: 'asset', asset: item.asset } : { kind: 'layer', type: item.type, props: { ...structuredClone(LAYER[item.type]?.defaults ?? {}), ...(item.props ?? {}) } },
    x: x ?? W / 2, y: y ?? H / 2, w, h, rotation: 0, scale: 1, opacity: 1, volume: 1, fadeIn: 0, fadeOut: 0, inPoint: 0, rate: 1, loop: false, blend: 'normal', tweens: [],
  };
}

/** Puts media on the timeline: on `layerId` (or the first layer free at that time), selected. */
export function addCue(item: MediaItem, start: number, layerId: string | null, x: number | null = null, y: number | null = null): string {
  const d = doc.value;
  if (!d || !current.value) return '';
  const cue = makeCue(item, start, x, y, d);
  changeTl((t) => {
    ensureLayers(t);
    const free = (l: TimelineLayer) => !l.locked && !l.cues.some((c) => c.start < cue.start + cue.duration && cue.start < c.start + c.duration);
    let layer = t.layers!.find((l) => l.id === layerId && !l.locked) ?? t.layers!.find(free);
    if (!layer) {
      layer = { id: newId('TL'), name: `Layer ${t.layers!.length + 1}`, cues: [] };
      t.layers!.push(layer);
    }
    layer.cues.push(cue);
    layer.cues.sort((a, b) => a.start - b.start);
  });
  selCues.value = [cue.id];
  inspect.value = { kind: 'cue', id: cue.id };
  return cue.id;
}

/** Sets a property of a cue at the playhead: its key there (when it has a tween, or in key mode), else the cue's own value. */
export function setAtPlayhead(c: MediaCue, prop: CueTweenProp, value: number, forceKey = keyMode.value) {
  const rel = Math.max(0, Math.min(c.duration, playhead.value - c.start));
  let tw = c.tweens.find((x) => x.prop === prop);
  if (!tw && forceKey) {
    // A new tween starts with the value the cue had.
    tw = { prop, keys: [{ at: 0, value: cueValue(c, prop, 0), ease: 'smooth' }] };
    c.tweens.push(tw);
  }
  if (!tw) {
    if (prop === 'x' || prop === 'y' || prop === 'scale' || prop === 'rotation' || prop === 'opacity' || prop === 'volume') (c as any)[prop] = value;
    return;
  }
  const near = tw.keys.findIndex((k) => Math.abs(k.at - rel) < 1 / 50);
  if (near >= 0) tw.keys[near].value = value;
  else {
    tw.keys.push({ at: Math.round(rel * 100) / 100, value, ease: 'smooth' });
    tw.keys.sort((a, b) => a.at - b.at);
  }
}

export const TWEEN_PROPS: [CueTweenProp, string, number, number][] = [
  ['x', 'Position x', -100000, 100000], ['y', 'Position y', -100000, 100000], ['scale', 'Scale', 0, 50], ['rotation', 'Rotation (°)', -3600, 3600],
  ['opacity', 'Opacity', 0, 1], ['volume', 'Volume', 0, 1], ['cropL', 'Crop left', 0, 1], ['cropT', 'Crop top', 0, 1], ['cropR', 'Crop right', 0, 1], ['cropB', 'Crop bottom', 0, 1],
];
export const TWEEN_LABEL = Object.fromEntries(TWEEN_PROPS.map(([p, l]) => [p, l])) as Record<CueTweenProp, string>;

export function addTween(cueId: string, prop: CueTweenProp) {
  changeCue(cueId, (c) => {
    if (c.tweens.some((x) => x.prop === prop)) return;
    const v0 = cueValue(c, prop, 0);
    const keys: Keyframe[] = [{ at: 0, value: v0, ease: 'smooth' }, { at: Math.round(c.duration * 100) / 100, value: prop === 'opacity' && v0 > 0 ? 0 : v0, ease: 'smooth' }];
    c.tweens.push({ prop, keys });
  });
}

// ---------------------------------------------------------------- control cues

export type ControlKind = 'pause' | 'jump' | 'start' | 'stop' | 'actions';

export function controlKind(c: Cue, tl: Timeline): ControlKind {
  const a = c.actions[0] as Action | undefined;
  if (c.actions.length === 1 && a) {
    if (a.type === 'pause' && a.timeline === tl.id) return 'pause';
    if (a.type === 'seek' && a.timeline === tl.id) return 'jump';
    if (a.type === 'play') return 'start';
    if (a.type === 'stop') return 'stop';
  }
  return 'actions';
}

export const CONTROL_ICON: Record<ControlKind, string> = { pause: '❚❚', jump: '↷', start: '▶', stop: '■', actions: '⚡' };
export const CONTROL_LABEL: Record<ControlKind, string> = { pause: 'Pause', jump: 'Jump to', start: 'Start a timeline', stop: 'Stop a timeline', actions: 'Actions' };

export function controlActions(kind: ControlKind, tl: Timeline, target = '', to = 0): Action[] {
  switch (kind) {
    case 'pause': return [{ type: 'pause', timeline: tl.id }];
    case 'jump': return [{ type: 'seek', timeline: tl.id, at: to }];
    case 'start': return [{ type: 'play', timeline: target || (timelines.value.find((x) => x.aux)?.id ?? '') }];
    case 'stop': return [{ type: 'stop', timeline: target || (timelines.value.find((x) => x.aux)?.id ?? '') }];
    default: return [];
  }
}

export function addControl(kind: ControlKind, at: number) {
  const tl = current.value;
  if (!tl) return;
  const c: Cue = { id: newId('C'), at: Math.max(0, Math.round(at * 100) / 100), actions: controlActions(kind, tl), label: '' };
  changeTl((t) => void t.cues.push(c));
  inspect.value = { kind: 'control', id: c.id };
}

// ---------------------------------------------------------------- transport

/** The position of the current timeline in the real session (online). */
export function onlinePos(): { pos: number; playing: boolean } {
  const tl = current.value;
  const tr = tl ? coreState.value.state?.timelines?.[tl.id] : null;
  if (!tl || !tr) return { pos: 0, playing: false };
  if (!tr.playing) return { pos: tr.pos, playing: false };
  let pos = (live.clock.now() - tr.origin) / 1000;
  if (tl.loop && tl.duration > 0) pos = ((pos % tl.duration) + tl.duration) % tl.duration;
  else pos = Math.min(pos, tl.duration);
  return { pos, playing: true };
}

/** What the stage preview plays: the real session online, else Studio's own transport of this timeline. */
export function previewTransports(): Record<string, ShowTransport> {
  if (online.value) return coreState.value.state?.timelines ?? {};
  const tl = current.value;
  if (!tl) return {};
  const o = playOrigin.value;
  return { [tl.id]: o !== null ? { playing: true, origin: o, pos: 0, shown: true } : { playing: false, origin: 0, pos: playhead.value, shown: true } };
}

function sessionAction(a: Action) {
  return api('/api/session/actions', { actions: [a] }).catch(errorToast);
}

export async function goOnline(on: boolean) {
  if (on && !trying.value) await setTrying(true);
  online.value = on;
  if (on) stopLocal();
}

export function play() {
  const tl = current.value;
  if (!tl) return;
  if (online.value) {
    const p = onlinePos();
    if (Math.abs(p.pos - playhead.value) > 0.05) void sessionAction({ type: 'seek', timeline: tl.id, at: playhead.value }).then(() => sessionAction({ type: 'play', timeline: tl.id }));
    else void sessionAction({ type: 'play', timeline: tl.id });
    return;
  }
  if (playhead.value >= tl.duration - 0.01) playhead.value = 0;
  playOrigin.value = live.clock.now() - playhead.value * 1000;
}

export function pause() {
  const tl = current.value;
  if (!tl) return;
  if (online.value) return void sessionAction({ type: 'pause', timeline: tl.id });
  stopLocal();
}

export function stop() {
  const tl = current.value;
  if (!tl) return;
  if (online.value) return void sessionAction({ type: 'stop', timeline: tl.id });
  stopLocal();
  playhead.value = 0;
}

export function stopLocal() {
  if (playOrigin.value !== null) playhead.value = (live.clock.now() - playOrigin.value) / 1000;
  playOrigin.value = null;
}

export const isPlaying = computed(() => (online.value ? !!coreState.value.state?.timelines?.[current.value?.id ?? '']?.playing : playOrigin.value !== null));

/** Moves the playhead (and the real session's, online). */
export function seek(t: number) {
  const tl = current.value;
  if (!tl) return;
  const at = Math.max(0, Math.min(tl.duration, t));
  playhead.value = at;
  if (online.value) void sessionAction({ type: 'seek', timeline: tl.id, at });
  else if (playOrigin.value !== null) playOrigin.value = live.clock.now() - at * 1000;
}

/** The current timeline, ready to be a show: made if there is none. */
export function ensureShow(d: Exhibit): string {
  const t = d.timelines.find((x) => x.layers) ?? null;
  if (t) return t.id;
  const n = newShowTimeline('Main show');
  update((x) => void x.timelines.unshift(n));
  return n.id;
}

export { timecode, parseTime } from '../../engine/show/show';
