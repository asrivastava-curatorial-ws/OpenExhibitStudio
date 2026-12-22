// State of the animation editor: the animation and timeline being edited (main timeline or a
// symbol, entered in place or from the library), the playhead, selections on the stage and in
// the timeline, tools and their options, and how edits reach the document (one undo step each;
// drags work on a copy that is written once when the drag ends).
import { signal } from '@preact/signals';
import type { AnimElement, AnimKeyframe, AnimLayer, AnimSymbol, AnimTimeline, Animation, Paint } from '../../shared/model';
import { newId } from '../../shared/model';
import { assetUrl } from '../../shared/api';
import { IDENTITY, invert, mul, type M } from '../../engine/anim/geom';
import { animCamera, evalLayer, frameCount, symbolOf } from '../../engine/anim/timeline';
import { elementBounds, type RenderEnv } from '../../engine/anim/render';
import { insertKeyframe, keyAtFrame, listAt, groupMatrix, splitAt, findElement } from '../../engine/anim/edit';
import { doc, update } from '../state';

export type Tool = 'select' | 'subselect' | 'transform' | 'pen' | 'text' | 'line' | 'rect' | 'oval' | 'star' | 'pencil' | 'brush' | 'bucket' | 'ink' | 'dropper' | 'eraser' | 'bone' | 'camera' | 'hand' | 'zoom';

/** A symbol being edited. In place: drawn where its instance is, the rest of the stage dimmed. */
export interface Level {
  symbol: string;
  /** Path of the instance edited in place (as the renderer names it), or '' from the library. */
  path: string;
  /** Stage coordinates of the symbol's 0, 0 and its axes. */
  chain: M;
  /** Frame of the main timeline under it. */
  rootFrame: number;
  /** Frame and layer of the timeline it was entered from (restored on the way out). */
  backFrame: number;
  backLayer: string;
}

export interface Sel {
  layer: string;
  id: string;
}

export const animId = signal('');
export const levels = signal<Level[]>([]);
/** Groups entered with a double-click: the layer and the group ids inside its keyframe. */
export const groups = signal<{ layer: string; ids: string[] } | null>(null);
export const frame = signal(0);
export const layerId = signal('');
export const sel = signal<Sel[]>([]);
export const frameSel = signal<{ layers: string[]; from: number; to: number } | null>(null);
export const tool = signal<Tool>('select');
export const strokeColor = signal('#000000');
export const fillColor = signal('#4493f8');
export const strokeWidth = signal(2);
export const toolOpts = signal({ radius: 0, sides: 5, star: 0.5, starOn: false, brush: 10, smooth: 2, faucet: false, font: 'JetBrains Mono', size: 36, pressure: true, speed: false, taper: 0 });
export const onion = signal(false);
export const onionRange = signal<[number, number]>([2, 2]);
export const playing = signal(false);
export const loopPlay = signal(true);
export const autoKey = signal(true);
/** zoom 0 = fit the stage in the view. */
export const view = signal({ zoom: 0, x: 0, y: 0 });
/** A drag in progress works on this copy, drawn instead of the document's animation. */
export const working = signal<Animation | null>(null);
export const workRev = signal(0);
export const panel = signal<'props' | 'library' | 'actions' | 'classes' | 'errors'>('props');
export const testing = signal(false);
/** Pictures finished loading: the stage and thumbnails redraw. */
export const picRev = signal(0);

export function animations(): Animation[] {
  return doc.value?.animations ?? [];
}

/** The animation being edited (the drag copy while a drag runs). */
export function currentAnim(): Animation | null {
  const w = working.value;
  if (w && w.id === animId.value) return w;
  const list = animations();
  return list.find((a) => a.id === animId.value) ?? null;
}

export function symbolLevel(): Level | null {
  const l = levels.value;
  return l[l.length - 1] ?? null;
}

export function currentSymbol(a: Animation | null = currentAnim()): AnimSymbol | null {
  const lv = symbolLevel();
  return a && lv ? a.library.find((s) => s.id === lv.symbol) ?? null : null;
}

export function timelineOf(a: Animation): AnimTimeline {
  const lv = symbolLevel();
  if (!lv) return a.timeline;
  return a.library.find((s) => s.id === lv.symbol)?.timeline ?? a.timeline;
}

export function currentTimeline(): AnimTimeline | null {
  const a = currentAnim();
  return a ? timelineOf(a) : null;
}

export function currentLayer(tl: AnimTimeline | null = currentTimeline()): AnimLayer | null {
  if (!tl) return null;
  return tl.layers.find((l) => l.id === layerId.value) ?? tl.layers[0] ?? null;
}

/** Switches to another animation: back to its main timeline, frame 1, nothing selected. */
export function openAnimation(id: string) {
  stopPlaying();
  animId.value = id;
  levels.value = [];
  groups.value = null;
  frame.value = 0;
  sel.value = [];
  frameSel.value = null;
  const a = animations().find((x) => x.id === id);
  layerId.value = a?.timeline.layers[0]?.id ?? '';
}

/**
 * Changes the animation being edited, as one undo step (`key` joins quick changes, such as
 * nudges, into one). `fn` gets the document's copy of the animation and the timeline in edit.
 */
export function change(fn: (a: Animation, tl: AnimTimeline) => void, key = '') {
  const id = animId.value;
  update((d) => {
    const a = d.animations?.find((x) => x.id === id);
    if (a) fn(a, timelineOf(a));
  }, key);
}

// ---------------------------------------------------------------- drags on a copy

/** Starts a drag: later changes go to a copy of the animation until `commit` or `cancel`. */
export function beginWork(): Animation | null {
  const a = animations().find((x) => x.id === animId.value);
  if (!a) return null;
  working.value = structuredClone(a);
  return working.value;
}

export function touched() {
  workRev.value++;
}

export function commitWork() {
  const w = working.value;
  if (!w) return;
  working.value = null;
  update((d) => {
    const i = d.animations?.findIndex((x) => x.id === w.id) ?? -1;
    if (i >= 0) d.animations![i] = w;
  });
}

export function cancelWork() {
  working.value = null;
}

// ---------------------------------------------------------------- what is edited at the playhead

/** The element list a layer shows at a frame (inside entered groups), and its keyframe. */
export function editList(layer: AnimLayer, f = frame.value): { key: AnimKeyframe; list: AnimElement[] } | null {
  const k = keyAtFrame(layer, f);
  if (!k) return null;
  const g = groups.value;
  const list = g && g.layer === layer.id ? listAt(k.elements, g.ids) : k.elements;
  return list ? { key: k, list } : null;
}

/**
 * The list to change for a layer at the playhead, made ready: past the layer's end a blank
 * keyframe is added; with auto keyframe on, a frame inside a span becomes a keyframe first.
 */
export function prepareList(a: Animation, tl: AnimTimeline, layer: AnimLayer, f = frame.value): AnimElement[] | null {
  const k = keyAtFrame(layer, f);
  if (!k) insertKeyframe(a, tl, layer, f, true);
  else if (autoKey.value && k.at !== f && !groups.value) splitAt(a, tl, layer, f);
  return editList(layer, f)?.list ?? null;
}

/** The matrix from the edited list's coordinates to the timeline's (entered groups). */
export function listMatrix(layer: AnimLayer, f = frame.value): M {
  const g = groups.value;
  if (!g || g.layer !== layer.id) return IDENTITY;
  const k = keyAtFrame(layer, f);
  return k ? groupMatrix(k.elements, g.ids) : IDENTITY;
}

/** Layers whose elements can be picked on the stage (visible, unlocked; only the group's layer inside a group). */
export function pickableLayers(tl: AnimTimeline): AnimLayer[] {
  const g = groups.value;
  // Seen through the camera, layers attached to it are edited by selecting them (the view then leaves the camera).
  const through = viewCamera() !== IDENTITY;
  return tl.layers.filter((l) => l.visible && !l.locked && l.kind !== 'camera' && !(through && l.attached) && (!g || g.layer === l.id));
}

/** View → Show Shape Hints. */
export const showHints = signal(true);

/** View → Through camera: the stage seen as the camera sees it (when the movie has a camera). */
export const camView = signal(true);

/** The camera's matrix for the editor view: the main timeline's camera when it has a shown camera layer, the view
 * is through the camera and the current layer is not attached to the camera; otherwise none (IDENTITY). */
export function viewCamera(a: Animation | null = currentAnim(), f = frame.value): M {
  if (!a || !camView.value || symbolLevel()) return IDENTITY;
  const cam = a.timeline.layers.find((l) => l.kind === 'camera');
  if (!cam || !cam.visible) return IDENTITY;
  if (currentLayer()?.attached) return IDENTITY;
  return animCamera(a, f);
}

/** The selected elements as shown at the playhead (tweened places included). */
export function selectedItems(_a: Animation, tl: AnimTimeline, f = frame.value): { layer: AnimLayer; el: AnimElement; offset: number; parent: M }[] {
  const out: { layer: AnimLayer; el: AnimElement; offset: number; parent: M }[] = [];
  for (const s of sel.value) {
    const layer = tl.layers.find((l) => l.id === s.layer);
    if (!layer) continue;
    const g = groups.value;
    if (g && g.layer === layer.id) {
      const e = editList(layer, f);
      const el = e?.list.find((x) => x.id === s.id);
      if (el) out.push({ layer, el, offset: f - e!.key.at, parent: listMatrix(layer, f) });
      continue;
    }
    const it = evalLayer(tl, layer, f).items.find((x) => x.el.id === s.id);
    if (it) out.push({ layer, el: it.el, offset: it.offset, parent: IDENTITY });
  }
  return out;
}

/** Bounds of the selection in the timeline's coordinates. */
export function selectionBounds(a: Animation, tl: AnimTimeline, env: RenderEnv): { x: number; y: number; w: number; h: number } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of selectedItems(a, tl)) {
    const b = elementBounds(a, it.el, it.offset, it.parent, env);
    if (!b) continue;
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return x0 <= x1 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** Changes the selected elements in the document (each in its layer's list at the playhead). */
export function changeSelected(fn: (el: AnimElement, layer: AnimLayer) => AnimElement | void, key = '') {
  const s = sel.value;
  if (!s.length) return;
  change((a, tl) => {
    for (const layer of tl.layers) {
      const ids = s.filter((x) => x.layer === layer.id).map((x) => x.id);
      if (!ids.length) continue;
      const list = prepareList(a, tl, layer);
      if (!list) continue;
      for (const id of ids) {
        const hit = findElement(list, id);
        if (!hit) continue;
        const r = fn(hit.el, layer);
        if (r) hit.list[hit.index] = r;
      }
    }
  }, key);
}

// ---------------------------------------------------------------- the renderer's view of the editor

class Pictures {
  private map = new Map<string, HTMLImageElement | null>();
  get(asset: string): HTMLImageElement | null {
    if (!this.map.has(asset)) {
      this.map.set(asset, null);
      const a = doc.value?.assets[asset];
      if (a) {
        const img = new Image();
        img.onload = () => {
          this.map.set(asset, img);
          picRev.value++;
        };
        img.src = assetUrl(a);
      }
    }
    return this.map.get(asset) ?? null;
  }
}
export const pictures = new Pictures();

export function editorEnv(extra: Partial<RenderEnv> = {}): RenderEnv {
  return {
    image: (asset) => pictures.get(asset),
    vars: () => ({}),
    hidden: (l) => !l.visible,
    outline: (l) => (l.outline ? l.color ?? '#4493f8' : null),
    showGuides: true,
    ...extra,
  };
}

// ---------------------------------------------------------------- symbols

/** Enters a symbol: in place (where `path` names its instance, with its stage matrix) or from the library. */
export function enterSymbol(symbolId: string, place: { path: string; chain: M } | null) {
  const a = currentAnim();
  const sym = a?.library.find((s) => s.id === symbolId);
  if (!a || !sym) return;
  stopPlaying();
  const outer = symbolLevel();
  const chain = place ? place.chain : mul([1, 0, 0, 1, a.width / 2, a.height / 2], IDENTITY);
  levels.value = [...levels.value, { symbol: symbolId, path: place?.path ?? '', chain, rootFrame: outer ? outer.rootFrame : frame.value, backFrame: frame.value, backLayer: layerId.value }];
  groups.value = null;
  frame.value = 0;
  sel.value = [];
  frameSel.value = null;
  layerId.value = sym.timeline.layers[0]?.id ?? '';
}

/** Leaves the innermost group, else the innermost symbol (Esc, double-click outside). */
export function exitLevel(all = false) {
  const g = groups.value;
  if (g && !all) {
    const ids = g.ids.slice(0, -1);
    sel.value = [{ layer: g.layer, id: g.ids[g.ids.length - 1] }];
    groups.value = ids.length ? { layer: g.layer, ids } : null;
    return;
  }
  groups.value = null;
  const lv = levels.value;
  if (!lv.length) return;
  const back = all ? lv[0] : lv[lv.length - 1];
  levels.value = all ? [] : lv.slice(0, -1);
  frame.value = back.backFrame;
  layerId.value = back.backLayer;
  sel.value = [];
  frameSel.value = null;
}

/** Stage coordinates → coordinates of the edited timeline. */
export function chainMatrix(): M {
  return symbolLevel()?.chain ?? IDENTITY;
}

export function chainInverse(): M {
  return invert(chainMatrix());
}

// ---------------------------------------------------------------- playback in the editor

let timer: ReturnType<typeof setInterval> | null = null;

export function stopPlaying() {
  if (timer) clearInterval(timer);
  timer = null;
  playing.value = false;
}

/** Enter: plays the edited timeline (no scripts, as while editing), from the start when at the end. */
export function togglePlay() {
  if (playing.value) return stopPlaying();
  const a = currentAnim();
  const tl = currentTimeline();
  if (!a || !tl) return;
  if (frame.value >= frameCount(tl) - 1) frame.value = 0;
  playing.value = true;
  sel.value = [];
  timer = setInterval(() => {
    const t = currentTimeline();
    if (!t) return stopPlaying();
    const total = frameCount(t);
    if (frame.value + 1 >= total) {
      if (!loopPlay.value) return stopPlaying();
      frame.value = 0;
    } else frame.value++;
  }, 1000 / Math.max(1, a.fps || 24));
}

// ---------------------------------------------------------------- clipboard (elements)

let clipboard: { elements: AnimElement[]; from: string } | null = null;

export function copySelection(cut = false) {
  const a = currentAnim();
  const tl = currentTimeline();
  if (!a || !tl || !sel.value.length) return;
  clipboard = { elements: selectedItems(a, tl).map((it) => structuredClone(it.el) as AnimElement), from: a.id };
  if (cut) deleteSelection();
}

export function hasClipboard(): boolean {
  return !!clipboard?.elements.length;
}

/** Ctrl+V: the copied elements, on the current layer (in place, or moved to the middle of the view). */
export function pasteElements(offset: [number, number] | null) {
  const c = clipboard;
  const layer = currentLayer();
  if (!c || !layer || layer.locked) return;
  const els = c.elements.map((e) => {
    const copy = structuredClone(e) as AnimElement;
    copy.id = newId('e');
    if (offset && 'matrix' in copy && copy.matrix) copy.matrix = [copy.matrix[0], copy.matrix[1], copy.matrix[2], copy.matrix[3], copy.matrix[4] + offset[0], copy.matrix[5] + offset[1]];
    return copy;
  });
  change((a, tl) => {
    const l = tl.layers.find((x) => x.id === layer.id);
    const list = l ? prepareList(a, tl, l) : null;
    if (!list) return;
    // Symbols from another animation are not in this library: their instances would show nothing.
    list.push(...els.filter((e) => e.kind !== 'instance' || !!symbolOf(a, e.symbol)));
  });
  sel.value = els.map((e) => ({ layer: layer.id, id: e.id }));
}

export function deleteSelection() {
  const s = sel.value;
  if (!s.length) return;
  change((a, tl) => {
    for (const layer of tl.layers) {
      const ids = s.filter((x) => x.layer === layer.id).map((x) => x.id);
      if (!ids.length) continue;
      const list = prepareList(a, tl, layer);
      if (!list) continue;
      for (const id of ids) {
        const hit = findElement(list, id);
        if (hit) hit.list.splice(hit.index, 1);
      }
    }
  });
  sel.value = [];
}

/** A plain colour of a paint (the first stop of a gradient). */
export function paintColor(p: Paint | undefined): string {
  if (!p) return '';
  if (typeof p === 'string') return p;
  if (p.type === 'bitmap') return '';
  return p.stops[0]?.[1] ?? '';
}
