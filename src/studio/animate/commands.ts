// Commands of the animation editor that work on frames, layers and the selection: the timeline's
// frame menu (F5, F6, F7, Shift+F5, Shift+F6, tweens, copy/paste, reverse), layer commands and
// the Modify menu (group, break apart, arrange, align, distribute to layers, convert to symbol).
import type { AnimElement, AnimLayer, AnimSymbol } from '../../shared/model';
import { IDENTITY, mul, translation, type M } from '../../engine/anim/geom';
import { frameCount } from '../../engine/anim/timeline';
import { elementBounds } from '../../engine/anim/render';
import * as E from '../../engine/anim/edit';
import { doc } from '../state';
import { change, currentAnim, currentLayer, currentTimeline, editorEnv, frame, frameSel, groups, layerId, prepareList, sel, selectedItems, selectionBounds, showHints, symbolLevel, type Sel } from './model';

/** The frames a frame command works on: the timeline selection, or the playhead on the current layer. */
export function targetFrames(): { layers: string[]; from: number; to: number } | null {
  const fs = frameSel.value;
  if (fs && fs.layers.length) return fs;
  const l = currentLayer();
  return l ? { layers: [l.id], from: frame.value, to: frame.value + 1 } : null;
}

function eachTargetLayer(fn: (l: AnimLayer, from: number, to: number) => void, key = '') {
  const t = targetFrames();
  if (!t) return;
  change((_a, tl) => {
    for (const l of tl.layers) if (t.layers.includes(l.id)) fn(l, t.from, t.to);
  }, key);
}

/** F5 */
export function insertFramesCmd() {
  const t = targetFrames();
  if (!t) return;
  eachTargetLayer((l, from, to) => E.insertFrames(l, from, Math.max(1, to - from)));
}

/** Shift+F5 */
export function removeFramesCmd() {
  eachTargetLayer((l, from, to) => E.removeFrames(l, from, Math.max(1, to - from)));
  frameSel.value = null;
}

/** F6, F7 */
export function keyframeCmd(blank = false) {
  const t = targetFrames();
  if (!t) return;
  let landed = frame.value;
  change((a, tl) => {
    for (const l of tl.layers) {
      if (!t.layers.includes(l.id)) continue;
      if (t.to - t.from > 1) E.convertToKeyframes(a, tl, l, t.from, t.to - t.from, blank);
      else landed = E.insertKeyframe(a, tl, l, t.from, blank);
    }
  });
  if (t.to - t.from <= 1) {
    frame.value = landed;
    frameSel.value = { layers: t.layers, from: landed, to: landed + 1 };
  }
}

/** Shift+F6 */
export function clearKeyframeCmd() {
  eachTargetLayer((l, from, to) => {
    for (let f = to - 1; f >= from; f--) E.clearKeyframe(l, f);
  });
}

export function clearFramesCmd() {
  const t = targetFrames();
  if (!t) return;
  change((a, tl) => {
    for (const l of tl.layers) if (t.layers.includes(l.id)) E.clearFrames(a, tl, l, t.from, t.to - t.from);
  });
}

export function tweenCmd(type: 'classic' | 'shape' | null) {
  const t = targetFrames();
  if (!t) return;
  change((a, tl) => {
    for (const l of tl.layers) {
      if (!t.layers.includes(l.id)) continue;
      // Every span the selection touches.
      const starts = new Set<number>();
      for (let f = t.from; f < Math.max(t.to, t.from + 1); f++) {
        const k = E.keyAtFrame(l, f);
        if (k) starts.add(k.at);
      }
      for (const s of [...starts].sort((x, y) => y - x)) E.setTween(a, tl, l, s, type);
    }
  });
}

export function reverseCmd() {
  const t = targetFrames();
  if (!t || t.to - t.from < 2) return;
  change((a, tl) => {
    for (const l of tl.layers) if (t.layers.includes(l.id)) E.reverseFrames(a, tl, l, t.from, t.to);
  });
}

let framesClip: E.FramesClip | null = null;

export function copyFramesCmd(cut = false) {
  const a = currentAnim();
  const tl = currentTimeline();
  const t = targetFrames();
  if (!a || !tl || !t) return;
  framesClip = E.copyFrames(a, tl, t.layers, t.from, t.to);
  if (cut) {
    change((aa, ttl) => {
      for (const l of ttl.layers) if (t.layers.includes(l.id)) E.clearFrames(aa, ttl, l, t.from, t.to - t.from);
    });
  }
}

export function hasFramesClip(): boolean {
  return !!framesClip;
}

export function pasteFramesCmd(overwrite = true) {
  const clip = framesClip;
  const tl = currentTimeline();
  const t = targetFrames();
  if (!clip || !tl || !t) return;
  const first = Math.max(0, tl.layers.findIndex((l) => t.layers.includes(l.id)));
  change((a, ttl) => E.pasteFrames(a, ttl, first, t.from, clip, overwrite));
  const after = currentTimeline();
  frameSel.value = after ? { layers: after.layers.slice(first, first + clip.layers.length).map((l) => l.id), from: t.from, to: t.from + clip.length } : null;
}

export function selectAllFrames() {
  const tl = currentTimeline();
  if (!tl) return;
  frameSel.value = { layers: tl.layers.map((l) => l.id), from: 0, to: frameCount(tl) };
}

/** The keyframe a frame belongs to on the current layer, for frame properties (label, script, sound, tween). */
export function changeKeyframe(fn: (k: NonNullable<ReturnType<typeof E.keyAtFrame>>, l: AnimLayer) => void, key = '') {
  const l = currentLayer();
  if (!l) return;
  const f = frame.value;
  change((_a, tl) => {
    const layer = tl.layers.find((x) => x.id === l.id);
    const k = layer ? E.keyAtFrame(layer, f) : null;
    if (layer && k) fn(k, layer);
  }, key);
}

// ---------------------------------------------------------------- shape hints

/** Ctrl+Shift+H: a shape hint on the shape tween at the playhead's keyframe (false when there is none). */
export function addShapeHintCmd(): boolean {
  const l = currentLayer();
  const tl = currentTimeline();
  if (!l || !tl) return false;
  const f = frame.value;
  if (!E.hintPair(l, f)) return false;
  change((_a, t) => {
    const layer = t.layers.find((x) => x.id === l.id);
    if (layer) E.addShapeHint(layer, f);
  });
  showHints.value = true;
  return true;
}

export function removeShapeHintsCmd() {
  const l = currentLayer();
  if (!l) return;
  const f = frame.value;
  change((_a, t) => {
    const layer = t.layers.find((x) => x.id === l.id);
    if (layer) E.removeShapeHints(layer, f);
  });
}

// ---------------------------------------------------------------- layers

/** Adds the camera (a layer at the top whose keyframes pan, zoom and turn the view), or selects it. */
export function addCameraCmd() {
  const tl = currentTimeline();
  if (!tl || symbolLevel()) return;
  const had = tl.layers.find((l) => l.kind === 'camera');
  if (had) {
    layerId.value = had.id;
    return;
  }
  let id = '';
  change((a, t) => {
    const l = E.addLayer(t, 0, 'camera');
    const k = l.keyframes[0];
    if (k) k.camera = { x: a.width / 2, y: a.height / 2, zoom: 1, rotation: 0 };
    id = l.id;
  });
  if (id) layerId.value = id;
}

export function addLayerCmd(kind: AnimLayer['kind'] = 'normal') {
  const tl = currentTimeline();
  if (!tl) return;
  const i = Math.max(0, tl.layers.findIndex((l) => l.id === layerId.value));
  let made = '';
  change((_a, ttl) => {
    made = E.addLayer(ttl, i, kind).id;
  });
  layerId.value = made;
}

/** A guide layer right above the current layer, which the current layer's tweens then follow. */
export function addMotionGuide() {
  const l = currentLayer();
  if (!l || l.kind === 'guide') return;
  change((_a, tl) => {
    const i = tl.layers.findIndex((x) => x.id === l.id);
    const g = E.addLayer(tl, i, 'guide', E.uniqueName(tl.layers.map((x) => x.name), `Guide: ${l.name}`));
    const me = tl.layers.find((x) => x.id === l.id);
    if (me) me.guide = g.id;
  });
}

export function deleteLayerCmd(ids: string[] = [layerId.value]) {
  const tl = currentTimeline();
  if (!tl) return;
  const i = tl.layers.findIndex((l) => ids.includes(l.id));
  change((_a, ttl) => E.deleteLayers(ttl, ids));
  const after = currentTimeline();
  layerId.value = after?.layers[Math.max(0, Math.min(i, (after?.layers.length ?? 1) - 1))]?.id ?? '';
  sel.value = sel.value.filter((s) => !ids.includes(s.layer));
  frameSel.value = null;
}

export function changeLayer(id: string, fn: (l: AnimLayer) => void, key = '') {
  change((_a, tl) => {
    const l = tl.layers.find((x) => x.id === id);
    if (l) fn(l);
    E.fixLayerKinds(tl);
  }, key);
}

// ---------------------------------------------------------------- the Modify menu

/** The list of each layer holding part of the selection, made ready for changes (auto keyframes). */
function bySelectedLayer(fn: (list: AnimElement[], ids: string[], layer: AnimLayer) => void) {
  const s = sel.value;
  change((a, tl) => {
    for (const layer of tl.layers) {
      const ids = s.filter((x) => x.layer === layer.id).map((x) => x.id);
      if (!ids.length) continue;
      const list = prepareList(a, tl, layer);
      if (list) fn(list, ids, layer);
    }
  });
}

export function groupCmd() {
  const made: Sel[] = [];
  bySelectedLayer((list, ids, layer) => {
    const g = E.group(list, ids);
    if (g) made.push({ layer: layer.id, id: g.id });
  });
  sel.value = made;
}

export function ungroupCmd() {
  const freed: Sel[] = [];
  bySelectedLayer((list, ids, layer) => {
    for (const id of E.ungroup(list, ids)) freed.push({ layer: layer.id, id });
  });
  sel.value = freed;
}

/** Ctrl+B: instances, groups and pictures break into their parts. */
export function breakApartCmd() {
  const assets = doc.value?.assets ?? {};
  const out: Sel[] = [];
  const s = sel.value;
  change((a, tl) => {
    for (const layer of tl.layers) {
      const ids = s.filter((x) => x.layer === layer.id).map((x) => x.id);
      if (!ids.length) continue;
      const list = prepareList(a, tl, layer);
      if (!list) continue;
      for (let i = list.length - 1; i >= 0; i--) {
        const el = list[i];
        if (!ids.includes(el.id)) continue;
        const as = el.kind === 'bitmap' ? assets[el.asset] : undefined;
        const parts = E.breakApart(a, el, as?.width && as?.height ? [as.width, as.height] : undefined);
        if (!parts.length) {
          out.push({ layer: layer.id, id: el.id });
          continue;
        }
        list.splice(i, 1, ...parts);
        for (const p of parts) out.push({ layer: layer.id, id: p.id });
      }
    }
  });
  sel.value = out;
}

export function arrangeCmd(how: 'front' | 'forward' | 'backward' | 'back') {
  bySelectedLayer((list, ids) => E.arrange(list, ids, how));
}

export function distributeCmd() {
  const s = sel.value;
  const l = currentLayer();
  if (!s.length || !l) return;
  const made: Sel[] = [];
  change((a, tl) => {
    for (const layer of [...tl.layers]) {
      const ids = s.filter((x) => x.layer === layer.id).map((x) => x.id);
      if (!ids.length) continue;
      prepareList(a, tl, layer);
      for (const nl of E.distributeToLayers(a, tl, layer.id, frame.value, ids)) for (const el of nl.keyframes[nl.keyframes.length - 1].elements) made.push({ layer: nl.id, id: el.id });
    }
  });
  sel.value = made;
}

/**
 * Align panel: lines the selection's elements up by their bounds (or against the stage),
 * or spaces them evenly.
 */
export function alignCmd(how: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom' | 'hspace' | 'vspace', toStage: boolean) {
  const a = currentAnim();
  const tl = currentTimeline();
  if (!a || !tl) return;
  const env = editorEnv();
  const items = selectedItems(a, tl);
  if (!items.length || (!toStage && items.length < 2 && !how.endsWith('space'))) return;
  const boxes = items.map((it) => ({ it, b: elementBounds(a, it.el, it.offset, it.parent, env) })).filter((x) => x.b) as { it: (typeof items)[number]; b: { x: number; y: number; w: number; h: number } }[];
  const all = toStage ? { x: 0, y: 0, w: a.width, h: a.height } : selectionBounds(a, tl, env)!;
  const moves = new Map<string, [number, number]>();
  if (how === 'hspace' || how === 'vspace') {
    const h = how === 'hspace';
    const sorted = [...boxes].sort((p, q) => (h ? p.b.x + p.b.w / 2 - (q.b.x + q.b.w / 2) : p.b.y + p.b.h / 2 - (q.b.y + q.b.h / 2)));
    if (sorted.length < 3 && !toStage) return;
    const first = h ? sorted[0].b.x + sorted[0].b.w / 2 : sorted[0].b.y + sorted[0].b.h / 2;
    const lastB = sorted[sorted.length - 1].b;
    const last = h ? lastB.x + lastB.w / 2 : lastB.y + lastB.h / 2;
    sorted.forEach((x, i) => {
      const want = first + ((last - first) * i) / Math.max(1, sorted.length - 1);
      const now = h ? x.b.x + x.b.w / 2 : x.b.y + x.b.h / 2;
      moves.set(`${x.it.layer.id}/${x.it.el.id}`, h ? [want - now, 0] : [0, want - now]);
    });
  } else {
    for (const { it, b } of boxes) {
      let dx = 0, dy = 0;
      if (how === 'left') dx = all.x - b.x;
      if (how === 'hcenter') dx = all.x + all.w / 2 - (b.x + b.w / 2);
      if (how === 'right') dx = all.x + all.w - (b.x + b.w);
      if (how === 'top') dy = all.y - b.y;
      if (how === 'vcenter') dy = all.y + all.h / 2 - (b.y + b.h / 2);
      if (how === 'bottom') dy = all.y + all.h - (b.y + b.h);
      moves.set(`${it.layer.id}/${it.el.id}`, [dx, dy]);
    }
  }
  moveElements(moves);
}

/** Moves elements by timeline offsets (keys "layer/id"), as one undo step. */
export function moveElements(moves: Map<string, [number, number]>, key = '') {
  change((a, tl) => {
    for (const layer of tl.layers) {
      const ours = [...moves].filter(([k]) => k.startsWith(layer.id + '/'));
      if (!ours.length) continue;
      const list = prepareList(a, tl, layer);
      if (!list) continue;
      const G = groups.value && groups.value.layer === layer.id ? E.groupMatrix(E.keyAtFrame(layer, frame.value)!.elements, groups.value.ids) : IDENTITY;
      for (const [k, [dx, dy]] of ours) {
        const id = k.slice(layer.id.length + 1);
        const hit = E.findElement(list, id);
        if (!hit) continue;
        // An offset in timeline coordinates, turned into the list's (inside a group).
        const inv = invertLinear(G);
        const lx = inv[0] * dx + inv[2] * dy, ly = inv[1] * dx + inv[3] * dy;
        const m = ((hit.el as any).matrix as M | undefined) ?? IDENTITY;
        (hit.el as any).matrix = mul(translation(lx, ly), m);
      }
    }
  }, key);
}

/** Transforms the selected elements by T (in timeline coordinates), as one undo step. */
export function transformSelection(T: M, key = '') {
  const s = sel.value;
  change((a, tl) => {
    for (const layer of tl.layers) {
      const ids = s.filter((x) => x.layer === layer.id).map((x) => x.id);
      if (!ids.length) continue;
      const list = prepareList(a, tl, layer);
      if (!list) continue;
      const G = groups.value && groups.value.layer === layer.id ? E.groupMatrix(E.keyAtFrame(layer, frame.value)!.elements, groups.value.ids) : IDENTITY;
      const TT = mul(invertFull(G), mul(T, G));
      for (const id of ids) {
        const hit = E.findElement(list, id);
        if (!hit) continue;
        (hit.el as any).matrix = mul(TT, ((hit.el as any).matrix as M | undefined) ?? IDENTITY);
      }
    }
  }, key);
}

function invertFull(m: M): M {
  const det = m[0] * m[3] - m[1] * m[2] || 1;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

function invertLinear(m: M): M {
  const det = m[0] * m[3] - m[1] * m[2] || 1;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, 0, 0];
}

/** F8: the selection becomes a symbol; `reg` is where its registration point goes (0…1 of the bounds). */
export function convertToSymbolCmd(name: string, kind: AnimSymbol['kind'], reg: [number, number]) {
  const a = currentAnim();
  const tl = currentTimeline();
  const l = currentLayer();
  if (!a || !tl || !l || !sel.value.length) return;
  const b = selectionBounds(a, tl, editorEnv());
  if (!b) return;
  // Only elements of one layer can become one symbol (as with drawing, the current layer's).
  const layer = sel.value.some((s) => s.layer === l.id) ? l.id : sel.value[0].layer;
  const ids = sel.value.filter((s) => s.layer === layer).map((s) => s.id);
  const point: [number, number] = [b.x + b.w * reg[0], b.y + b.h * reg[1]];
  let made: { symbol: AnimSymbol; instance: AnimElement } | null = null;
  change((aa, ttl) => {
    const L = ttl.layers.find((x) => x.id === layer);
    const list = L ? prepareList(aa, ttl, L) : null;
    if (!list) return;
    const G = groups.value && groups.value.layer === layer && L ? E.groupMatrix(E.keyAtFrame(L, frame.value)!.elements, groups.value.ids) : IDENTITY;
    const inv = invertLinear(G);
    const local: [number, number] = [inv[0] * (point[0] - G[4]) + inv[2] * (point[1] - G[5]), inv[1] * (point[0] - G[4]) + inv[3] * (point[1] - G[5])];
    made = E.convertToSymbol(aa, list, ids, name, kind, local);
  });
  if (made) sel.value = [{ layer, id: (made as { instance: AnimElement }).instance.id }];
}

/** Ctrl+F8: a new empty symbol, opened for editing. */
export function newSymbolCmd(name: string, kind: AnimSymbol['kind']): string {
  let id = '';
  change((a) => {
    const s = E.newSymbol(E.uniqueName(a.library.map((x) => x.name), name), kind);
    a.library.push(s);
    id = s.id;
  });
  return id;
}

/** Names of the main timeline's current frame for status lines (frame, label). */
export function timelineSummary(): { frames: number; seconds: number } {
  const a = currentAnim();
  const tl = currentTimeline();
  return { frames: tl ? frameCount(tl) : 1, seconds: a ? (frame.value + 1) / Math.max(1, a.fps) : 0 };
}

/** Swap Symbol: the selected instances show another symbol. */
export function swapSymbolCmd(symbolId: string) {
  const a = currentAnim();
  if (!a) return;
  bySelectedLayer((list, ids) => {
    for (const el of list) if (ids.includes(el.id) && el.kind === 'instance' && !E.wouldNest(a, symbolLevel()?.symbol ?? null, symbolId)) el.symbol = symbolId;
  });
}
