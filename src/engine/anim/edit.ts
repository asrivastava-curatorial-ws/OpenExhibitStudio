// Editing vector animations: the timeline's frame commands (F5 insert frame, F6 keyframe, F7 blank
// keyframe, Shift+F5 remove frames, Shift+F6 clear keyframe, tweens, copy/paste, reverse, moving
// keyframes), layers, and the Modify menu (convert to symbol, break apart, group, arrange,
// distribute to layers). Pure functions on data the caller owns: the Studio runs them on the copy
// inside an undo step, and the unit tests run them without a page.
//
// Layers keep the usual frame spans: keyframes in order, the first at frame 0, each lasting until
// the next one; a layer ends after its last keyframe's frames.

import type { AnimElement, AnimKeyframe, AnimLayer, AnimSymbol, AnimTimeline, Animation, Id } from '../../shared/model';
import { newId } from '../../shared/model';
import { BoxBuilder, IDENTITY, mul, parsePath, segBounds, translation, type M } from './geom';
import { cameraAt, evalLayer, frameCount, graphicFrame, keyIndexAt, symbolOf } from './timeline';

type Instance = Extract<AnimElement, { kind: 'instance' }>;

/** Outline colours given to new layers in turn. */
export const LAYER_COLORS = ['#4493f8', '#3fb950', '#d29922', '#f778ba', '#a371f7', '#39c5cf', '#f85149', '#e3b341'];

// ---------------------------------------------------------------- basics

/** Frames a layer covers (0 when it has none). */
export function layerEnd(l: AnimLayer): number {
  const k = l.keyframes[l.keyframes.length - 1];
  return k ? k.at + k.duration : 0;
}

/** Keyframes in order, at least one frame long, each lasting until the next. */
export function tidy(l: AnimLayer) {
  const ks = [...l.keyframes].sort((a, b) => a.at - b.at);
  const out: AnimKeyframe[] = [];
  for (const k of ks) {
    k.at = Math.max(0, Math.floor(k.at));
    k.duration = Math.max(1, Math.floor(k.duration));
    const prev = out[out.length - 1];
    if (prev && prev.at === k.at) {
      // Two keyframes on one frame: the later one wins.
      out[out.length - 1] = k;
      continue;
    }
    out.push(k);
  }
  if (out.length && out[0].at > 0) out.unshift({ at: 0, duration: out[0].at, elements: [] });
  for (let i = 0; i + 1 < out.length; i++) out[i].duration = out[i + 1].at - out[i].at;
  l.keyframes = out;
}

/** Element ids used anywhere in an element list (groups included). */
function eachElement(list: AnimElement[], fn: (el: AnimElement) => void) {
  for (const el of list) {
    fn(el);
    if (el.kind === 'group') eachElement(el.children, fn);
  }
}

/** Gives elements fresh ids, the same new id wherever an old one repeats (so tweens still pair up). */
export function reid(keys: AnimKeyframe[] | AnimElement[][], map = new Map<string, string>()): Map<string, string> {
  const lists = (keys as any[]).map((k) => (Array.isArray(k) ? k : (k as AnimKeyframe).elements)) as AnimElement[][];
  for (const list of lists)
    eachElement(list, (el) => {
      let id = map.get(el.id);
      if (!id) {
        id = newId('e');
        map.set(el.id, id);
      }
      el.id = id;
    });
  return map;
}

/** `base` when it is free, otherwise "base 2", "base 3" …; `numbered` always adds a number ("Layer 1"). */
export function uniqueName(existing: string[], base: string, numbered = false): string {
  const taken = new Set(existing.map((s) => s.trim().toLowerCase()));
  if (!numbered && !taken.has(base.trim().toLowerCase())) return base;
  const stem = base.replace(/\s+\d+$/, '').trim() || base;
  for (let n = numbered ? 1 : 2; ; n++) {
    const name = `${stem} ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

export function newLayer(name: string, index = 0, kind: AnimLayer['kind'] = 'normal'): AnimLayer {
  return { id: newId('al'), name, kind, visible: true, locked: false, color: LAYER_COLORS[index % LAYER_COLORS.length], keyframes: [{ at: 0, duration: 1, elements: [] }] };
}

export function newAnimation(name: string, width = 1280, height = 720, fps = 24): Animation {
  return { id: newId('an'), name, width, height, fps, background: '#ffffff', timeline: { layers: [newLayer('Layer 1')] }, library: [] };
}

export function newSymbol(name: string, kind: AnimSymbol['kind'], elements: AnimElement[] = []): AnimSymbol {
  const layer = newLayer('Layer 1');
  layer.keyframes[0].elements = elements;
  return { id: newId('sy'), name, kind, timeline: { layers: [layer] } };
}

/** The keyframe whose span holds `frame` (null past the layer's end). */
export function keyAtFrame(l: AnimLayer, frame: number): AnimKeyframe | null {
  const i = keyIndexAt(l, frame);
  return i >= 0 ? l.keyframes[i] : null;
}

// ---------------------------------------------------------------- what a frame holds

/**
 * What a layer shows at a frame, as elements for a new keyframe: tweened places where a tween
 * runs (a shape tween's in-between shape becomes a plain shape), and graphic symbols moved on so
 * they keep playing from where they were.
 */
export function contentAt(anim: Animation | null, tl: AnimTimeline, l: AnimLayer, frame: number): AnimElement[] {
  const v = evalLayer(tl, l, frame);
  return v.items.map((it) => {
    const el = structuredClone(it.el) as AnimElement;
    if (el.id.endsWith(':morph')) el.id = newId('e');
    if (anim && el.kind === 'instance' && it.offset > 0) {
      const sym = symbolOf(anim, el.symbol);
      if (sym?.kind === 'graphic' && (el.loop ?? 'loop') !== 'single') {
        el.firstFrame = graphicFrame(el, it.offset, frameCount(sym.timeline));
      }
    }
    return el;
  });
}

/** Makes sure a keyframe starts at `frame` (copying what is shown there); false past the end. */
export function splitAt(anim: Animation | null, tl: AnimTimeline, l: AnimLayer, frame: number): boolean {
  const i = keyIndexAt(l, frame);
  if (i < 0) return false;
  const k = l.keyframes[i];
  if (k.at === frame) return true;
  const nk: AnimKeyframe = { at: frame, duration: k.at + k.duration - frame, elements: contentAt(anim, tl, l, frame) };
  if (k.tween) nk.tween = { ...k.tween };
  cameraHere(anim, tl, l, frame, nk);
  k.duration = frame - k.at;
  l.keyframes.splice(i + 1, 0, nk);
  return true;
}

/** A keyframe made inside a camera layer's span keeps the camera as it is there (tweened). */
function cameraHere(anim: Animation | null, tl: AnimTimeline, l: AnimLayer, frame: number, nk: AnimKeyframe) {
  if (l.kind !== 'camera' || !anim) return;
  const c = cameraAt(tl, frame, anim.width, anim.height);
  if (c) nk.camera = { ...c };
}

// ---------------------------------------------------------------- frame commands

/** F5: inserts `n` frames at `frame`; past the end, the layer is stretched to reach it. */
export function insertFrames(l: AnimLayer, frame: number, n = 1) {
  if (n <= 0) return;
  const end = layerEnd(l);
  if (!l.keyframes.length) {
    l.keyframes.push({ at: 0, duration: frame + n, elements: [] });
    return;
  }
  if (frame >= end) {
    const last = l.keyframes[l.keyframes.length - 1];
    last.duration = frame + n - last.at;
    return;
  }
  const i = Math.max(0, keyIndexAt(l, frame));
  l.keyframes[i].duration += n;
  for (let j = i + 1; j < l.keyframes.length; j++) l.keyframes[j].at += n;
}

/** Shift+F5: removes frames from `from` to `from + n − 1`; a keyframe with frames left keeps its content. */
export function removeFrames(l: AnimLayer, from: number, n = 1) {
  if (n <= 0) return;
  const to = from + n;
  const out: AnimKeyframe[] = [];
  for (const k of l.keyframes) {
    const s = k.at, e = k.at + k.duration;
    const keep = Math.max(0, Math.min(e, from) - s) + Math.max(0, e - Math.max(s, to));
    if (keep <= 0) continue;
    k.at = s < from ? s : s >= to ? s - n : from;
    k.duration = keep;
    out.push(k);
  }
  l.keyframes = out;
  if (out.length) tidy(l);
}

/**
 * F6 (and F7 with `blank`): a keyframe at `frame` with what the layer shows there. On an
 * existing keyframe the next frame gets one instead. Returns the frame of the new keyframe.
 */
export function insertKeyframe(anim: Animation | null, tl: AnimTimeline, l: AnimLayer, frame: number, blank = false): number {
  frame = Math.max(0, Math.floor(frame));
  if (!l.keyframes.length) {
    if (frame > 0) l.keyframes.push({ at: 0, duration: frame, elements: [] });
    l.keyframes.push({ at: frame, duration: 1, elements: [] });
    return frame;
  }
  const end = layerEnd(l);
  if (frame >= end) {
    const last = l.keyframes[l.keyframes.length - 1];
    const els = blank ? [] : contentAt(anim, tl, l, end - 1);
    last.duration = frame - last.at;
    l.keyframes.push({ at: frame, duration: 1, elements: els });
    return frame;
  }
  const i = keyIndexAt(l, frame);
  const k = l.keyframes[i];
  if (k.at === frame) {
    // Already a keyframe: carry on to the next frame (pressing F6 again and again keys frame after frame).
    const next = l.keyframes[i + 1];
    if (next && next.at === frame + 1) return frame + 1;
    return insertKeyframe(anim, tl, l, frame + 1, blank);
  }
  const nk: AnimKeyframe = { at: frame, duration: k.at + k.duration - frame, elements: blank ? [] : contentAt(anim, tl, l, frame) };
  if (k.tween && !blank) nk.tween = { ...k.tween };
  cameraHere(anim, tl, l, frame, nk);
  k.duration = frame - k.at;
  l.keyframes.splice(i + 1, 0, nk);
  return frame;
}

/** Shift+F6: the keyframe at `frame` goes and its frames join the one before (the first keyframe is emptied instead). */
export function clearKeyframe(l: AnimLayer, frame: number): boolean {
  const i = l.keyframes.findIndex((k) => k.at === frame);
  if (i < 0) return false;
  if (i === 0) {
    const k = l.keyframes[0];
    k.elements = [];
    delete k.tween;
    return true;
  }
  l.keyframes[i - 1].duration += l.keyframes[i].duration;
  l.keyframes.splice(i, 1);
  return true;
}

/** Convert to Keyframes / Blank Keyframes: every frame from `from` to `from + n − 1` becomes one. */
export function convertToKeyframes(anim: Animation | null, tl: AnimTimeline, l: AnimLayer, from: number, n: number, blank = false) {
  for (let f = from; f < from + n; f++) {
    if (f >= layerEnd(l)) insertKeyframe(anim, tl, l, f, blank);
    else if (splitAt(anim, tl, l, f) && blank) {
      const k = l.keyframes[keyIndexAt(l, f)];
      k.elements = [];
      delete k.tween;
    }
    if (f + 1 < layerEnd(l)) splitAt(anim, tl, l, f + 1);
  }
}

/** Clear Frames: the frames keep their timing but show nothing. */
export function clearFrames(anim: Animation | null, tl: AnimTimeline, l: AnimLayer, from: number, n: number) {
  const end = layerEnd(l);
  if (from >= end || n <= 0) return;
  const to = Math.min(end, from + n);
  if (to < end) splitAt(anim, tl, l, to);
  splitAt(anim, tl, l, from);
  const i = keyIndexAt(l, from);
  const k = l.keyframes[i];
  k.elements = [];
  delete k.tween;
  delete k.script;
  delete k.sound;
  // Merge the keyframes inside the cleared range into the first one.
  let j = i + 1;
  while (j < l.keyframes.length && l.keyframes[j].at < to) {
    k.duration += l.keyframes[j].duration;
    l.keyframes.splice(j, 1);
  }
}

/** Create Classic Tween / Create Shape Tween / Remove Tween for the span holding `frame`. */
export function setTween(anim: Animation | null, tl: AnimTimeline, l: AnimLayer, frame: number, type: 'classic' | 'shape' | null): boolean {
  const i = keyIndexAt(l, frame);
  if (i < 0) return false;
  const k = l.keyframes[i];
  if (!type) {
    delete k.tween;
    return true;
  }
  if (l.kind === 'camera') type = 'classic';
  // A tween needs an end: the last span of a layer gets a keyframe on its last frame.
  if (i === l.keyframes.length - 1 && k.duration > 1) splitAt(anim, tl, l, k.at + k.duration - 1);
  k.tween = k.tween?.type === type ? k.tween : { type, ease: k.tween?.ease ?? 0 };
  return true;
}

/** Whether the span holding `frame` has a tween that can run (a next keyframe and something to change). */
export function tweenWorks(l: AnimLayer, frame: number): boolean {
  const i = keyIndexAt(l, frame);
  if (i < 0) return false;
  const k = l.keyframes[i], next = l.keyframes[i + 1];
  if (!k.tween || !next || next.at !== k.at + k.duration) return false;
  if (l.kind === 'camera') return k.tween.type === 'classic';
  if (k.tween.type === 'shape') return k.elements.some((e) => e.kind === 'shape') && next.elements.some((e) => e.kind === 'shape');
  return k.elements.some((e) => next.elements.some((x) => x.id === e.id && x.kind === e.kind));
}

// ---------------------------------------------------------------- shape hints

/** The shape tween whose hints show at a keyframe: the one it starts (side 0) or, failing that, the one it ends
 * (side 1). Keyframe indices of the tween's start and end; null off a keyframe or without a shape tween. */
export function hintPair(l: AnimLayer, frame: number): { a: number; b: number; side: 0 | 1 } | null {
  const i = l.keyframes.findIndex((k) => k.at === frame);
  if (i < 0) return null;
  const k = l.keyframes[i], next = l.keyframes[i + 1], prev = l.keyframes[i - 1];
  const shapes = (x: AnimKeyframe) => x.elements.some((e) => e.kind === 'shape');
  if (k.tween?.type === 'shape' && next && next.at === k.at + k.duration && shapes(k) && shapes(next)) return { a: i, b: i + 1, side: 0 };
  if (prev?.tween?.type === 'shape' && prev.at + prev.duration === k.at && shapes(prev) && shapes(k)) return { a: i - 1, b: i, side: 1 };
  return null;
}

/** Modify → Shape → Add Shape Hint: a new hint (a, b, c …) in the middle of the shapes at both ends. */
export function addShapeHint(l: AnimLayer, frame: number): number {
  const pr = hintPair(l, frame);
  if (!pr) return -1;
  const ka = l.keyframes[pr.a], kb = l.keyframes[pr.b];
  const n = Math.max(ka.hints?.length ?? 0, kb.hints?.length ?? 0);
  if (n >= 26) return -1;
  const mid = (k: AnimKeyframe): [number, number] => {
    const b = new BoxBuilder();
    for (const el of k.elements) {
      if (el.kind !== 'shape') continue;
      for (const p of el.paths) segBounds(parsePath(p.d), el.matrix ?? IDENTITY, b);
    }
    return b.empty ? [0, 0] : [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  };
  const pad = (k: AnimKeyframe) => {
    const list = (k.hints ??= []);
    const c = mid(k);
    while (list.length < n) list.push([...c] as [number, number]);
    list.push(c);
  };
  pad(ka);
  pad(kb);
  return n;
}

/** Modify → Shape → Remove All Hints (of the shape tween at a keyframe). */
export function removeShapeHints(l: AnimLayer, frame: number): boolean {
  const pr = hintPair(l, frame);
  if (!pr) return false;
  const ka = l.keyframes[pr.a], kb = l.keyframes[pr.b];
  if (!ka.hints?.length && !kb.hints?.length) return false;
  delete ka.hints;
  delete kb.hints;
  return true;
}

/** One hint off both ends (dragged off the stage). */
export function removeShapeHint(l: AnimLayer, frame: number, index: number) {
  const pr = hintPair(l, frame);
  if (!pr) return;
  for (const k of [l.keyframes[pr.a], l.keyframes[pr.b]]) {
    k.hints?.splice(index, 1);
    if (k.hints && !k.hints.length) delete k.hints;
  }
}

/** Drags a keyframe to another frame of its layer (the frames it leaves join the keyframe before). */
export function moveKeyframe(l: AnimLayer, from: number, to: number): boolean {
  const i = l.keyframes.findIndex((k) => k.at === from);
  if (i < 0 || to === from || to < 0) return false;
  const moved = l.keyframes[i];
  // Take it out.
  if (i === 0) {
    l.keyframes[0] = { at: 0, duration: moved.duration, elements: [] };
  } else {
    l.keyframes[i - 1].duration += moved.duration;
    l.keyframes.splice(i, 1);
  }
  // Put it in.
  const end = layerEnd(l);
  if (to >= end) {
    const last = l.keyframes[l.keyframes.length - 1];
    last.duration = to - last.at;
    l.keyframes.push({ ...moved, at: to, duration: 1 });
    return true;
  }
  const j = keyIndexAt(l, to);
  const k = l.keyframes[j];
  if (k.at === to) {
    l.keyframes[j] = { ...moved, at: to, duration: k.duration };
    return true;
  }
  const tail = k.at + k.duration - to;
  k.duration = to - k.at;
  l.keyframes.splice(j + 1, 0, { ...moved, at: to, duration: tail });
  return true;
}

/**
 * Reverse Frames: the frames from `from` to `to − 1` play backwards. Both ends become keyframes
 * first; keyframes then swap places around the middle and each tween runs the other way.
 */
export function reverseFrames(anim: Animation | null, tl: AnimTimeline, l: AnimLayer, from: number, to: number) {
  to = Math.min(to, layerEnd(l));
  if (to - from < 2) return;
  if (to < layerEnd(l)) splitAt(anim, tl, l, to);
  splitAt(anim, tl, l, from);
  splitAt(anim, tl, l, to - 1);
  const inside = l.keyframes.filter((k) => k.at >= from && k.at < to);
  // A tween ran from a keyframe to the next; backwards it runs from the next keyframe to this one.
  const tweens = inside.map((k) => k.tween);
  inside.forEach((k, n) => {
    k.at = from + to - 1 - k.at;
    // Backwards, easing in becomes easing out and turns go the other way.
    const t = tweens[n - 1];
    if (t) k.tween = { ...t, ease: -t.ease, ...(t.rotate ? { rotate: -t.rotate } : {}) };
    else delete k.tween;
  });
  inside.sort((a, b) => a.at - b.at);
  inside.forEach((k, i) => (k.duration = (i + 1 < inside.length ? inside[i + 1].at : to) - k.at));
  tidy(l);
}

// ---------------------------------------------------------------- copy and paste frames

export interface FramesClip {
  length: number;
  layers: { name: string; kind: AnimLayer['kind']; keyframes: AnimKeyframe[] }[];
}

/** Copy Frames: frames from `from` to `to − 1` of some layers (keyframes start at 0 in the clip). */
export function copyFrames(anim: Animation | null, tl: AnimTimeline, layerIds: Id[], from: number, to: number): FramesClip {
  const clip: FramesClip = { length: Math.max(1, to - from), layers: [] };
  for (const l of tl.layers) {
    if (!layerIds.includes(l.id)) continue;
    const copy: AnimLayer = structuredClone(l);
    const end = layerEnd(copy);
    if (from < end) splitAt(anim, tl, copy, from);
    if (to < end) splitAt(anim, tl, copy, to);
    const keys = copy.keyframes.filter((k) => k.at >= from && k.at < to).map((k) => ({ ...k, at: k.at - from }));
    if (keys.length && keys[0].at > 0) keys.unshift({ at: 0, duration: keys[0].at, elements: [] });
    if (!keys.length) keys.push({ at: 0, duration: clip.length, elements: [] });
    const last = keys[keys.length - 1];
    last.duration = Math.min(last.duration, clip.length - last.at);
    clip.layers.push({ name: l.name, kind: l.kind, keyframes: keys });
  }
  return clip;
}

/**
 * Paste Frames: the clip goes in at `frame`, layer after layer from `layerIndex` (new layers are
 * added when there are not enough). `overwrite` replaces as many frames as the clip has;
 * otherwise later frames move along. Elements get fresh ids.
 */
export function pasteFrames(anim: Animation | null, tl: AnimTimeline, layerIndex: number, frame: number, clip: FramesClip, overwrite = true) {
  const ids = new Map<string, string>();
  clip.layers.forEach((cl, n) => {
    let l = tl.layers[layerIndex + n];
    if (!l) {
      l = newLayer(uniqueName(tl.layers.map((x) => x.name), cl.name), tl.layers.length, cl.kind);
      l.keyframes = [];
      tl.layers.push(l);
    }
    const keys: AnimKeyframe[] = structuredClone(cl.keyframes);
    reid(keys, ids);
    const end = layerEnd(l);
    if (end < frame) {
      if (end === 0) l.keyframes.push({ at: 0, duration: frame, elements: [] });
      else l.keyframes[l.keyframes.length - 1].duration = frame - l.keyframes[l.keyframes.length - 1].at;
    }
    if (overwrite) {
      if (frame + clip.length < layerEnd(l)) splitAt(anim, tl, l, frame + clip.length);
      removeFrames(l, frame, Math.min(clip.length, Math.max(0, layerEnd(l) - frame)));
    }
    // Make room, then drop the clip's keyframes in.
    if (frame < layerEnd(l)) {
      splitAt(anim, tl, l, frame);
      for (const k of l.keyframes) if (k.at >= frame) k.at += clip.length;
      const i = l.keyframes.findIndex((k) => k.at >= frame + clip.length);
      l.keyframes.splice(i < 0 ? l.keyframes.length : i, 0, ...keys.map((k) => ({ ...k, at: k.at + frame })));
    } else {
      l.keyframes.push(...keys.map((k) => ({ ...k, at: k.at + frame })));
    }
    tidy(l);
  });
}

// ---------------------------------------------------------------- layers

export function addLayer(tl: AnimTimeline, index: number, kind: AnimLayer['kind'] = 'normal', name?: string): AnimLayer {
  const n = tl.layers.length;
  if (kind === 'camera') {
    const had = tl.layers.find((x) => x.kind === 'camera');
    if (had) return had;
    index = 0;
  }
  const l = newLayer(name ?? (kind === 'camera' ? 'Camera' : uniqueName(tl.layers.map((x) => x.name), kind === 'guide' ? 'Guide' : kind === 'mask' ? 'Mask' : 'Layer', true)), n, kind);
  // A new layer is as long as the timeline, so its first keyframe covers what is there.
  l.keyframes[0].duration = Math.max(1, frameCount(tl));
  tl.layers.splice(Math.max(0, Math.min(n, index)), 0, l);
  fixLayerKinds(tl);
  return l;
}

/** Deletes layers (a timeline keeps one); guides and masks that pointed at them let go. */
export function deleteLayers(tl: AnimTimeline, ids: Id[]) {
  const keep = tl.layers.filter((l) => !ids.includes(l.id));
  tl.layers = keep.length ? keep : [newLayer('Layer 1')];
  for (const l of tl.layers) if (l.guide && !tl.layers.some((g) => g.id === l.guide)) delete l.guide;
  fixLayerKinds(tl);
}

export function moveLayer(tl: AnimTimeline, id: Id, toIndex: number) {
  const i = tl.layers.findIndex((l) => l.id === id);
  if (i < 0) return;
  const [l] = tl.layers.splice(i, 1);
  tl.layers.splice(Math.max(0, Math.min(tl.layers.length, toIndex > i ? toIndex - 1 : toIndex)), 0, l);
  fixLayerKinds(tl);
}

export function duplicateLayer(tl: AnimTimeline, id: Id): AnimLayer | null {
  const i = tl.layers.findIndex((l) => l.id === id);
  if (i < 0) return null;
  const copy: AnimLayer = structuredClone(tl.layers[i]);
  copy.id = newId('al');
  copy.name = uniqueName(tl.layers.map((l) => l.name), `${tl.layers[i].name} copy`);
  reid(copy.keyframes);
  tl.layers.splice(i, 0, copy);
  fixLayerKinds(tl);
  return copy;
}

/** Masked layers sit right below their mask (or another masked layer); others become normal. */
export function fixLayerKinds(tl: AnimTimeline) {
  // One camera, always the top layer, holding no drawings.
  const cams = tl.layers.filter((l) => l.kind === 'camera');
  for (const c of cams.slice(1)) c.kind = 'normal';
  if (cams.length && tl.layers[0] !== cams[0]) {
    tl.layers.splice(tl.layers.indexOf(cams[0]), 1);
    tl.layers.unshift(cams[0]);
  }
  if (cams.length) for (const k of cams[0].keyframes) k.elements = [];
  for (let i = 0; i < tl.layers.length; i++) {
    const l = tl.layers[i];
    if (l.kind !== 'masked') continue;
    const above = tl.layers[i - 1];
    if (!above || (above.kind !== 'mask' && above.kind !== 'masked')) l.kind = 'normal';
  }
  for (const l of tl.layers) {
    if (!l.guide) continue;
    const g = tl.layers.find((x) => x.id === l.guide);
    if (!g || g.kind !== 'guide') delete l.guide;
  }
}

// ---------------------------------------------------------------- elements

/** Finds an element by id in a list (groups included); returns the list that holds it. */
export function findElement(list: AnimElement[], id: Id): { el: AnimElement; list: AnimElement[]; index: number } | null {
  for (let i = 0; i < list.length; i++) {
    const el = list[i];
    if (el.id === id) return { el, list, index: i };
    if (el.kind === 'group') {
      const r = findElement(el.children, id);
      if (r) return r;
    }
  }
  return null;
}

/** Modify ▸ Arrange: bring to front, forward, backward, send to back (elements draw first-to-last). */
export function arrange(list: AnimElement[], ids: Id[], how: 'front' | 'forward' | 'backward' | 'back') {
  const picked = list.filter((e) => ids.includes(e.id));
  if (!picked.length) return;
  if (how === 'front' || how === 'back') {
    const rest = list.filter((e) => !ids.includes(e.id));
    list.splice(0, list.length, ...(how === 'front' ? [...rest, ...picked] : [...picked, ...rest]));
    return;
  }
  if (how === 'forward') {
    for (let i = list.length - 2; i >= 0; i--) {
      if (ids.includes(list[i].id) && !ids.includes(list[i + 1].id)) [list[i], list[i + 1]] = [list[i + 1], list[i]];
    }
  } else {
    for (let i = 1; i < list.length; i++) {
      if (ids.includes(list[i].id) && !ids.includes(list[i - 1].id)) [list[i], list[i - 1]] = [list[i - 1], list[i]];
    }
  }
}

/** Ctrl+G: the elements become one group, where the topmost of them was. */
export function group(list: AnimElement[], ids: Id[]): AnimElement | null {
  const picked = list.filter((e) => ids.includes(e.id));
  if (!picked.length) return null;
  const top = Math.max(...picked.map((e) => list.indexOf(e)));
  const g: AnimElement = { id: newId('e'), kind: 'group', children: picked, matrix: [...IDENTITY] as M };
  const before = list.slice(0, top + 1).filter((e) => !ids.includes(e.id));
  const after = list.slice(top + 1);
  list.splice(0, list.length, ...before, g, ...after);
  return g;
}

/** Ctrl+Shift+G: groups give back their elements, placed where they were drawn. */
export function ungroup(list: AnimElement[], ids: Id[]): Id[] {
  const out: AnimElement[] = [];
  const freed: Id[] = [];
  for (const el of list) {
    if (el.kind === 'group' && ids.includes(el.id)) {
      for (const c of el.children) {
        const m = (c as any).matrix as M | undefined;
        (c as any).matrix = mul(el.matrix, m ?? IDENTITY);
        out.push(c);
        freed.push(c.id);
      }
    } else out.push(el);
  }
  list.splice(0, list.length, ...out);
  return freed;
}

/**
 * Ctrl+B: a symbol instance becomes what it shows (its frame's elements, every layer, placed where
 * they were drawn); a group gives back its elements; a picture becomes a shape filled with it.
 * Returns the new elements (empty when the element cannot be broken apart).
 */
export function breakApart(anim: Animation, el: AnimElement, natural?: [number, number]): AnimElement[] {
  switch (el.kind) {
    case 'group': {
      const list = [el];
      ungroup(list, [el.id]);
      return list;
    }
    case 'instance': {
      const sym = symbolOf(anim, el.symbol);
      if (!sym) return [];
      const total = frameCount(sym.timeline);
      const frame = sym.kind === 'graphic' ? graphicFrame(el, 0, total) : 0;
      const out: AnimElement[] = [];
      // Bottom layer first, so the result stacks as it was drawn.
      for (let i = sym.timeline.layers.length - 1; i >= 0; i--) {
        const l = sym.timeline.layers[i];
        if (l.kind === 'guide') continue;
        for (const it of evalLayer(sym.timeline, l, frame).items) {
          const c = structuredClone(it.el) as AnimElement;
          (c as any).matrix = mul(el.matrix, ((c as any).matrix as M | undefined) ?? IDENTITY);
          if (c.kind === 'instance' && el.alpha !== undefined && el.alpha < 1) c.alpha = (c.alpha ?? 1) * el.alpha;
          out.push(c);
        }
      }
      reid(out.map((x) => [x]));
      return out;
    }
    case 'bitmap': {
      const [iw, ih] = natural ?? [el.w, el.h];
      const sx = el.w / Math.max(1, iw), sy = el.h / Math.max(1, ih);
      return [{ id: newId('e'), kind: 'shape', matrix: [...el.matrix] as M, paths: [{ d: `M0 0H${el.w}V${el.h}H0Z`, fill: { type: 'bitmap', asset: el.asset, matrix: [sx, 0, 0, sy, 0, 0], smooth: true } }] }];
    }
    default:
      return [];
  }
}

// ---------------------------------------------------------------- symbols

/**
 * F8: the elements become a new symbol; an instance of it takes their place. `reg` is the
 * registration point (in the layer's coordinates) that becomes the symbol's 0, 0.
 */
export function convertToSymbol(anim: Animation, list: AnimElement[], ids: Id[], name: string, kind: AnimSymbol['kind'], reg: [number, number]): { symbol: AnimSymbol; instance: Instance } | null {
  const picked = list.filter((e) => ids.includes(e.id));
  if (!picked.length) return null;
  const shift = translation(-reg[0], -reg[1]);
  const inner = picked.map((e) => {
    const c = structuredClone(e) as AnimElement;
    (c as any).matrix = mul(shift, ((c as any).matrix as M | undefined) ?? IDENTITY);
    return c;
  });
  const symbol = newSymbol(uniqueName(anim.library.map((s) => s.name), name), kind, inner);
  anim.library.push(symbol);
  const instance: Instance = { id: newId('e'), kind: 'instance', symbol: symbol.id, matrix: translation(reg[0], reg[1]), alpha: 1 };
  if (kind === 'graphic') instance.loop = 'loop';
  const top = Math.max(...picked.map((e) => list.indexOf(e)));
  const before = list.slice(0, top + 1).filter((e) => !ids.includes(e.id));
  list.splice(0, list.length, ...before, instance, ...list.slice(top + 1));
  return { symbol, instance };
}

/** Every timeline of an animation: the main one, then each symbol's. */
export function timelines(anim: Animation): { owner: AnimSymbol | null; tl: AnimTimeline }[] {
  return [{ owner: null, tl: anim.timeline }, ...anim.library.map((s) => ({ owner: s, tl: s.timeline }))];
}

function eachInstance(anim: Animation, fn: (el: Instance, list: AnimElement[]) => void) {
  const walk = (list: AnimElement[]) => {
    for (const el of list) {
      if (el.kind === 'instance') fn(el, list);
      else if (el.kind === 'group') walk(el.children);
    }
  };
  for (const { tl } of timelines(anim)) for (const l of tl.layers) for (const k of l.keyframes) walk(k.elements);
}

/** How many instances of a symbol there are (in every timeline). */
export function symbolUses(anim: Animation, id: Id): number {
  let n = 0;
  eachInstance(anim, (el) => {
    if (el.symbol === id) n++;
  });
  return n;
}

/** Deletes symbols and every instance of them. */
export function deleteSymbols(anim: Animation, ids: Id[]) {
  anim.library = anim.library.filter((s) => !ids.includes(s.id));
  const strip = (list: AnimElement[]) => {
    for (let i = list.length - 1; i >= 0; i--) {
      const el = list[i];
      if (el.kind === 'instance' && ids.includes(el.symbol)) list.splice(i, 1);
      else if (el.kind === 'group') strip(el.children);
    }
  };
  for (const { tl } of timelines(anim)) for (const l of tl.layers) for (const k of l.keyframes) strip(k.elements);
}

export function duplicateSymbol(anim: Animation, id: Id): AnimSymbol | null {
  const s = symbolOf(anim, id) ?? anim.library.find((x) => x.id === id);
  if (!s) return null;
  const copy: AnimSymbol = structuredClone(s);
  copy.id = newId('sy');
  copy.name = uniqueName(anim.library.map((x) => x.name), `${s.name} copy`);
  for (const l of copy.timeline.layers) {
    l.id = newId('al');
    reid(l.keyframes);
  }
  anim.library.push(copy);
  return copy;
}

/** Whether placing `inner` inside `outer` would make a symbol contain itself. */
export function wouldNest(anim: Animation, outer: Id | null, inner: Id): boolean {
  if (!outer) return false;
  const seen = new Set<string>();
  const contains = (sym: Id): boolean => {
    if (sym === outer) return true;
    if (seen.has(sym)) return false;
    seen.add(sym);
    const s = anim.library.find((x) => x.id === sym);
    if (!s) return false;
    let found = false;
    const walk = (list: AnimElement[]) => {
      for (const el of list) {
        if (found) return;
        if (el.kind === 'instance' && contains(el.symbol)) found = true;
        else if (el.kind === 'group') walk(el.children);
      }
    };
    for (const l of s.timeline.layers) for (const k of l.keyframes) walk(k.elements);
    return found;
  };
  return contains(inner);
}

/** Distribute to Layers: each element moves to a new layer of its own, right below `layerId`. */
export function distributeToLayers(anim: Animation, tl: AnimTimeline, layerId: Id, frame: number, ids: Id[]): AnimLayer[] {
  const li = tl.layers.findIndex((l) => l.id === layerId);
  const l = tl.layers[li];
  const k = l ? keyAtFrame(l, frame) : null;
  if (!l || !k) return [];
  const picked = k.elements.filter((e) => ids.includes(e.id));
  k.elements = k.elements.filter((e) => !ids.includes(e.id));
  const made: AnimLayer[] = [];
  // Topmost element first, so the new layers stack as the elements did.
  for (const el of [...picked].reverse()) {
    const base = el.kind === 'instance' ? el.name || symbolOf(anim, el.symbol)?.name || 'Layer' : (el as any).name || 'Layer';
    const nl = newLayer(uniqueName([...tl.layers, ...made].map((x) => x.name), base), tl.layers.length + made.length);
    nl.keyframes = [];
    if (k.at > 0) nl.keyframes.push({ at: 0, duration: k.at, elements: [] });
    nl.keyframes.push({ at: k.at, duration: k.duration, elements: [el] });
    made.push(nl);
  }
  tl.layers.splice(li + 1, 0, ...made);
  return made;
}

/** Changes a list's elements where `fn` says so (groups included). */
export function mapElements(list: AnimElement[], fn: (el: AnimElement) => AnimElement | null): AnimElement[] {
  const out: AnimElement[] = [];
  for (const el of list) {
    const r = fn(el);
    if (!r) continue;
    if (r.kind === 'group') out.push({ ...r, children: mapElements(r.children, fn) });
    else out.push(r);
  }
  return out;
}

/** Element of a keyframe's list at a path of group ids (for editing inside groups). */
export function listAt(list: AnimElement[], groups: Id[]): AnimElement[] | null {
  let cur = list;
  for (const g of groups) {
    const el = cur.find((e) => e.id === g);
    if (!el || el.kind !== 'group') return null;
    cur = el.children;
  }
  return cur;
}

/** The matrix that takes a group path's coordinates to the keyframe's. */
export function groupMatrix(list: AnimElement[], groups: Id[]): M {
  let m: M = IDENTITY;
  let cur = list;
  for (const g of groups) {
    const el = cur.find((e) => e.id === g);
    if (!el || el.kind !== 'group') break;
    m = mul(m, el.matrix);
    cur = el.children;
  }
  return m;
}

/** Labels, scripts and sounds of a timeline, for the timeline's markers and the movie explorer. */
export function frameMarks(tl: AnimTimeline): { layer: Id; at: number; label?: string; script: boolean; sound?: string }[] {
  const out: { layer: Id; at: number; label?: string; script: boolean; sound?: string }[] = [];
  for (const l of tl.layers) for (const k of l.keyframes) if (k.label || k.script || k.sound) out.push({ layer: l.id, at: k.at, label: k.label, script: !!k.script?.trim(), sound: k.sound });
  return out;
}
