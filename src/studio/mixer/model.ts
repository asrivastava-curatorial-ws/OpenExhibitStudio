// Mixer document helpers: new compositions, layers, columns, decks, clips and effects, and the
// workspace's own selection.

import { signal } from '@preact/signals';
import type { Asset, Clip, ClipSource, Composition, FxInstance, MixColumn, MixDeck, MixGroup, MixLayer } from '../../shared/model';
import { newId } from '../../shared/model';
import { EFFECT, defaultParams } from '../../engine/live/effects';
import { GENERATOR, defaultGenParams } from '../../engine/live/generators';
import { doc, update } from '../state';

export function makeMixLayer(n: number): MixLayer {
  return {
    id: newId('ML'), name: `Layer ${n}`, opacity: 1, blend: 'normal', side: '', bypass: false, solo: false, volume: 1, effects: [],
    transition: { type: 'fade', duration: 0.5 }, snap: 'off', autopilot: 'off', autopilotLoops: 1,
  };
}

export function makeGroup(n: number): MixGroup {
  return { id: newId('MG'), name: `Group ${n}`, opacity: 1, blend: 'normal', side: '', bypass: false, solo: false, effects: [] };
}

export function makeColumn(n: number): MixColumn {
  return { id: newId('MC'), name: `Column ${n}`, clips: {} };
}

export function makeDeck(n: number, columns = 8): MixDeck {
  return { id: newId('MD'), name: `Deck ${n}`, columns: Array.from({ length: columns }, (_, i) => makeColumn(i + 1)) };
}

export function makeComposition(name = 'Composition', w = 1920, h = 1080): Composition {
  return {
    id: newId('MX'), name, width: w, height: h, background: '#000000', bpm: 120, beatsPerBar: 4,
    layers: [makeMixLayer(1), makeMixLayer(2), makeMixLayer(3)], decks: [makeDeck(1)], effects: [], opacity: 1, xfade: 0.5,
    xfadeCurve: 'power', columnClears: true, volume: 1,
    dashboard: Array.from({ length: 8 }, (_, i) => ({ name: `Link ${i + 1}`, value: 0, links: [] })),
  };
}

export function makeClip(source: ClipSource, name: string, duration = 10): Clip {
  return {
    id: newId('CL'), name, source, trigger: 'normal', snap: 'layer',
    transport: { mode: 'time', loop: 'loop', speed: 1, dir: 1, in: 0, out: 0, beats: 4, duration },
    opacity: 1, fit: 'fit', transform: { x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0 }, volume: 1, effects: [],
  };
}

export function clipFromAsset(a: Asset): Clip | null {
  if (!['image', 'video', 'audio'].includes(a.kind)) return null;
  const name = a.name.replace(/\.[a-z0-9]+$/i, '');
  return makeClip({ type: 'media', asset: a.id }, name, a.duration || 10);
}

export function clipFromGenerator(gen: string): Clip | null {
  const def = GENERATOR[gen];
  if (!def) return null;
  return makeClip({ type: 'generator', gen, params: defaultGenParams(def) }, def.name);
}

export function makeFx(fx: string): FxInstance | null {
  const def = EFFECT[fx];
  if (!def) return null;
  return { id: newId('FX'), fx, on: true, mix: 1, params: defaultParams(def) };
}

/** What the browser drags: an asset, a generator, a scene, a network, a camera, an effect … */
export type DragItem =
  | { kind: 'asset'; id: string }
  | { kind: 'gen'; id: string }
  | { kind: 'scene'; id: string }
  | { kind: 'network'; id: string }
  | { kind: 'animation'; id: string }
  | { kind: 'sketch'; id: string }
  | { kind: 'hologram'; id: string }
  | { kind: 'sandbox'; id: string }
  | { kind: 'tour'; id: string }
  | { kind: 'sky'; id: string }
  | { kind: 'dome'; id: string }
  | { kind: 'camera'; id: string }
  | { kind: 'comp'; id: string }
  | { kind: 'stream'; id: string; label?: string }
  | { kind: 'route'; id: string; label: string }
  | { kind: 'fx'; id: string }
  | { kind: 'clip'; id: string; from: { deck: string; column: number; layer: string } };

export const DRAG_TYPE = 'application/x-oex-mixer';

export function dragData(e: DragEvent): DragItem | null {
  try {
    const s = e.dataTransfer?.getData(DRAG_TYPE);
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}

export function clipFromDrag(item: DragItem): Clip | null {
  const d = doc.value;
  if (!d) return null;
  switch (item.kind) {
    case 'asset': {
      const a = d.assets[item.id];
      if (!a) return null;
      if (/\.swf$/i.test(a.name)) return makeClip({ type: 'swf', asset: a.id }, a.name.replace(/\.swf$/i, ''));
      if (/\.(dcr|dir|dxr)$/i.test(a.name)) return makeClip({ type: 'shockwave', asset: a.id }, a.name.replace(/\.[a-z]+$/i, ''));
      return clipFromAsset(a);
    }
    case 'gen': return clipFromGenerator(item.id);
    case 'scene': return makeClip({ type: 'scene', scene: item.id }, d.scenes.find((s) => s.id === item.id)?.name ?? 'Scene');
    case 'network': return makeClip({ type: 'nodes', network: item.id }, d.networks?.find((n) => n.id === item.id)?.name ?? 'Network');
    case 'animation': return makeClip({ type: 'animation', animation: item.id }, d.animations?.find((n) => n.id === item.id)?.name ?? 'Animation');
    case 'sketch': return makeClip({ type: 'sketch', sketch: item.id }, d.sketches?.find((n) => n.id === item.id)?.name ?? 'Sketch');
    case 'hologram': return makeClip({ type: 'hologram', hologram: item.id }, d.holograms?.find((n) => n.id === item.id)?.name ?? 'Hologram');
    case 'sandbox': return makeClip({ type: 'sandbox', sandbox: item.id }, d.sandboxes?.find((n) => n.id === item.id)?.name ?? 'Sandbox');
    case 'tour': return makeClip({ type: 'tour', tour: item.id }, d.tours?.find((n) => n.id === item.id)?.name ?? 'Tour');
    case 'sky': return makeClip({ type: 'sky', sky: item.id }, d.skies?.find((n) => n.id === item.id)?.name ?? 'Sky');
    case 'dome': return makeClip({ type: 'dome', dome: item.id }, d.domes?.find((n) => n.id === item.id)?.name ?? 'Dome');
    case 'camera': return makeClip({ type: 'camera', device: item.id }, item.id ? `Camera ${item.id.slice(0, 12)}` : 'Camera');
    case 'comp': return makeClip({ type: 'composition', comp: item.id }, d.compositions?.find((c) => c.id === item.id)?.name ?? 'Composition');
    case 'stream': return makeClip({ type: 'stream', stream: item.id }, item.label ?? item.id.replace(/^[a-z0-9]+:/, ''));
    case 'route': return makeClip({ type: 'layer', layer: item.id }, `↪ ${item.label}`);
    default: return null;
  }
}

// ---------------------------------------------------------------- workspace selection

export type MixSel =
  | { kind: 'comp' }
  | { kind: 'layer'; layer: string }
  | { kind: 'group'; group: string }
  | { kind: 'clip'; clip: string; layer: string; column: number };

export const mixComp = signal<string>('');
export const mixSel = signal<MixSel>({ kind: 'comp' });
export const mixPanel = signal<'comp' | 'layer' | 'clip'>('clip');
/** Show time when the selected clip started in the preview monitor. */
export const previewAt = signal(0);

export function currentComp(): Composition | undefined {
  const list = doc.value?.compositions ?? [];
  return list.find((c) => c.id === mixComp.value) ?? list[0];
}

/** Changes one composition (undoable; same-key edits within a second share one step). */
export function updateComp(id: string, fn: (c: Composition) => void, coalesce = '') {
  update((d) => {
    const c = d.compositions?.find((x) => x.id === id);
    if (c) fn(c);
  }, coalesce);
}

export function findClipAt(comp: Composition, clipId: string): { deck: MixDeck; column: MixColumn; columnIndex: number; layer: string; clip: Clip } | null {
  for (const deck of comp.decks)
    for (let i = 0; i < deck.columns.length; i++)
      for (const [layer, clip] of Object.entries(deck.columns[i].clips)) if (clip.id === clipId) return { deck, column: deck.columns[i], columnIndex: i, layer, clip };
  return null;
}

/** Edits a clip wherever it is. */
export function updateClip(compId: string, clipId: string, fn: (c: Clip) => void, coalesce = '') {
  updateComp(compId, (c) => {
    const f = findClipAt(c, clipId);
    if (f) fn(f.clip);
  }, coalesce);
}

/** Finds an effect instance (clip, layer or composition) by id. */
export function findFx(comp: Composition, fxId: string): FxInstance | undefined {
  for (const f of comp.effects) if (f.id === fxId) return f;
  for (const l of comp.layers) for (const f of l.effects) if (f.id === fxId) return f;
  for (const d of comp.decks) for (const col of d.columns) for (const clip of Object.values(col.clips)) for (const f of clip.effects) if (f.id === fxId) return f;
  return undefined;
}

/** Copy of a clip with new ids (clip and effects). */
export function cloneClip(c: Clip): Clip {
  const x = structuredClone(c);
  x.id = newId('CL');
  for (const f of x.effects) f.id = newId('FX');
  return x;
}
