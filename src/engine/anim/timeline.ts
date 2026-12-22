// What a vector animation timeline shows at a frame: each layer's elements with classic tweens
// (placement, colour, along motion guides) and shape tweens worked out. Shared by the player,
// the editor's stage and the exporters; no drawing here.

import type { AnimCamera, AnimElement, AnimKeyframe, AnimLayer, AnimSymbol, AnimTimeline, Animation, ColorTransform, VPath } from '../../shared/model';
import { IDENTITY, apply, flatten, lerpColor, lerpMatrix, morphPaths, mul, nearestOnPolyline, parsePath, pointAtLength, rotation, transformPathData, tweenProgress, type M, type Polyline } from './geom';
import { poseOf, tweenPose } from './bones';

export interface Item {
  /** The element as shown at this frame (tweened copy, or the keyframe's own object). */
  el: AnimElement;
  /** Frames since its keyframe began (graphic symbols play in step with their parent). */
  offset: number;
  key: AnimKeyframe;
  tweened: boolean;
}

export interface LayerView {
  layer: AnimLayer;
  key: AnimKeyframe | null;
  items: Item[];
}

/** Number of frames of a timeline (at least 1). */
export function frameCount(tl: AnimTimeline): number {
  let n = 1;
  for (const l of tl.layers) for (const k of l.keyframes) n = Math.max(n, k.at + k.duration);
  return n;
}

/** Index of the keyframe whose span holds `frame`, or −1. */
export function keyIndexAt(layer: AnimLayer, frame: number): number {
  const ks = layer.keyframes;
  for (let i = ks.length - 1; i >= 0; i--) {
    const k = ks[i];
    if (k.at <= frame) return frame < k.at + k.duration ? i : -1;
  }
  return -1;
}

export function keyAt(layer: AnimLayer, frame: number): AnimKeyframe | null {
  const i = keyIndexAt(layer, frame);
  return i >= 0 ? layer.keyframes[i] : null;
}

const symbolMaps = new WeakMap<Animation, Map<string, AnimSymbol>>();
export function symbolOf(anim: Animation, id: string): AnimSymbol | undefined {
  let m = symbolMaps.get(anim);
  if (!m) {
    m = new Map(anim.library.map((s) => [s.id, s]));
    symbolMaps.set(anim, m);
  }
  return m.get(id);
}

/** Frame of a graphic symbol instance placed `offset` frames ago. */
export function graphicFrame(el: Extract<AnimElement, { kind: 'instance' }>, offset: number, total: number): number {
  const first = Math.max(0, Math.min(total - 1, el.firstFrame ?? 0));
  switch (el.loop ?? 'loop') {
    case 'single': return first;
    case 'once': return Math.min(total - 1, first + offset);
    default: return (first + offset) % total;
  }
}

export function elementMatrix(el: AnimElement): M {
  return (el as any).matrix ?? IDENTITY;
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function lerpCx(a: ColorTransform | undefined, b: ColorTransform | undefined, t: number): ColorTransform | undefined {
  if (!a && !b) return undefined;
  const x = a ?? [1, 1, 1, 0, 0, 0], y = b ?? [1, 1, 1, 0, 0, 0];
  return x.map((v, i) => lerp(v, y[i], t)) as ColorTransform;
}

/** Classic tween between two copies of the same element. */
export function lerpElement(a: AnimElement, b: AnimElement, t: number, rotate = 0): AnimElement {
  if (a.kind !== b.kind) return a;
  const m = lerpMatrix(elementMatrix(a), elementMatrix(b), t, rotate);
  switch (a.kind) {
    case 'instance': {
      const bb = b as typeof a;
      const ta = a.tint ?? (bb.tint ? [bb.tint[0], 0] : undefined), tb = bb.tint ?? (a.tint ? [a.tint[0], 0] : undefined);
      return {
        ...a,
        matrix: m,
        alpha: lerp(a.alpha ?? 1, bb.alpha ?? 1, t),
        tint: ta && tb ? [lerpColor(ta[0], tb[0], t), lerp(ta[1], tb[1], t)] : undefined,
        brightness: a.brightness !== undefined || bb.brightness !== undefined ? lerp(a.brightness ?? 0, bb.brightness ?? 0, t) : undefined,
        cx: lerpCx(a.cx, bb.cx, t),
        filters: a.filters && bb.filters && a.filters.length === bb.filters.length && a.filters.every((f, i) => f.type === bb.filters![i].type)
          ? a.filters.map((f, i) => {
              const g = bb.filters![i] as any;
              const out: any = { ...f };
              for (const k of Object.keys(f)) if (typeof (f as any)[k] === 'number') out[k] = lerp((f as any)[k], g[k], t);
              if ('color' in f) out.color = lerpColor((f as any).color, g.color, t);
              return out;
            })
          : a.filters,
      };
    }
    case 'text': {
      const bb = b as typeof a;
      return { ...a, matrix: m, color: lerpColor(a.color, bb.color, t), size: lerp(a.size, bb.size, t) };
    }
    default:
      return { ...a, matrix: m } as AnimElement;
  }
}

/** Every path of the shape elements of a keyframe, in the layer's coordinates. */
export function keyframePaths(k: AnimKeyframe): VPath[] {
  const out: VPath[] = [];
  for (const el of k.elements) {
    if (el.kind !== 'shape') continue;
    const m = el.matrix;
    for (const p of el.paths) out.push(m && !isIdentity(m) ? { ...p, d: transformPathData(p.d, m) } : p);
  }
  return out;
}

function isIdentity(m: M): boolean {
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;
}

/** First path of a guide layer at a frame, flattened in the layer's coordinates. */
export function guidePath(tl: AnimTimeline, guideId: string, frame: number): Polyline | null {
  const g = tl.layers.find((l) => l.id === guideId);
  const k = g ? keyAt(g, frame) : null;
  if (!k) return null;
  for (const el of k.elements) {
    if (el.kind !== 'shape' || !el.paths.length) continue;
    const segs = parsePath(el.matrix ? transformPathData(el.paths[0].d, el.matrix) : el.paths[0].d);
    const polys = flatten(segs, 0.5);
    if (polys.length) return polys[0];
  }
  return null;
}

/** What one layer shows at a frame. */
export function evalLayer(tl: AnimTimeline, layer: AnimLayer, frame: number): LayerView {
  const i = keyIndexAt(layer, frame);
  if (i < 0) return { layer, key: null, items: [] };
  const k = layer.keyframes[i];
  const offset = frame - k.at;
  const next = layer.keyframes[i + 1];
  if (!k.tween || !next || next.at !== k.at + k.duration || offset === 0) {
    return { layer, key: k, items: k.elements.map((el) => ({ el, offset, key: k, tweened: false })) };
  }
  const t = tweenProgress(k.tween, offset / k.duration);
  if (k.tween.type === 'shape') {
    const a = keyframePaths(k), b = keyframePaths(next);
    const rest = k.elements.filter((e) => e.kind !== 'shape').map((el) => ({ el, offset, key: k, tweened: false }));
    if (!a.length && !b.length) return { layer, key: k, items: rest };
    const morph: AnimElement = { id: `${layer.id}:morph`, kind: 'shape', paths: morphPaths(a, b, t, k.hints, next.hints) };
    return { layer, key: k, items: [...rest, { el: morph, offset, key: k, tweened: true }] };
  }
  const guide = layer.guide ? guidePath(tl, layer.guide, k.at) : null;
  // An armature: its elements turn relative to their parents (joints stay joined).
  const pose = layer.armature?.bones.length ? tweenPose(layer.armature, poseOf(layer.armature, k.elements), poseOf(layer.armature, next.elements), t, k.tween!.rotate ?? 0) : null;
  const items = k.elements.map((el): Item => {
    const end = next.elements.find((x) => x.id === el.id);
    if (!end || end.kind !== el.kind) return { el, offset, key: k, tweened: false };
    let out = lerpElement(el, end, t, k.tween!.rotate ?? 0);
    const posed = pose?.get(el.id);
    if (posed) return { el: { ...out, matrix: posed } as AnimElement, offset, key: k, tweened: true };
    if (guide && 'matrix' in out && out.matrix) {
      const m0 = elementMatrix(el), m1 = elementMatrix(end);
      const s0 = nearestOnPolyline(guide, m0[4], m0[5]).s, s1 = nearestOnPolyline(guide, m1[4], m1[5]).s;
      const p = pointAtLength(guide, s0 + (s1 - s0) * t);
      let m = out.matrix as M;
      if (k.tween!.orient) {
        const start = pointAtLength(guide, s0).angle;
        m = mul(rotation(p.angle - start, m[4], m[5]), m);
      }
      out = { ...out, matrix: [m[0], m[1], m[2], m[3], p.x, p.y] } as AnimElement;
    }
    return { el: out, offset, key: k, tweened: true };
  });
  return { layer, key: k, items };
}

/** Every layer at a frame, top layer first (as stored). */
export function evalTimeline(tl: AnimTimeline, frame: number): LayerView[] {
  return tl.layers.map((l) => evalLayer(tl, l, frame));
}

/** A frame number or a label to a 0-based frame (−1 when unknown). */
export function resolveFrame(tl: AnimTimeline, target: number | string): number {
  if (typeof target === 'number') return Math.max(0, Math.floor(target) - 1);
  const n = Number(target);
  if (target.trim() !== '' && Number.isFinite(n)) return Math.max(0, Math.floor(n) - 1);
  for (const l of tl.layers) for (const k of l.keyframes) if (k.label === target) return k.at;
  return -1;
}

/** Labels of a timeline in frame order. */
export function labels(tl: AnimTimeline): { label: string; at: number }[] {
  const out: { label: string; at: number }[] = [];
  for (const l of tl.layers) for (const k of l.keyframes) if (k.label) out.push({ label: k.label, at: k.at });
  return out.sort((a, b) => a.at - b.at);
}

/** The label of the frame or the nearest label before it. */
export function currentLabel(tl: AnimTimeline, frame: number): string {
  let best = '', at = -1;
  for (const { label, at: f } of labels(tl)) if (f <= frame && f >= at) {
    best = label;
    at = f;
  }
  return best;
}

/** Where a point of the layer's coordinates lands after a chain of matrices. */
export function toStage(chain: M[], x: number, y: number): [number, number] {
  let p: [number, number] = [x, y];
  for (let i = chain.length - 1; i >= 0; i--) p = apply(chain[i], p[0], p[1]);
  return p;
}

// ---------------------------------------------------------------- camera

/** The camera of a keyframe: its own, else the one before it, else looking at the middle unzoomed. */
export function keyCamera(layer: AnimLayer, i: number, w: number, h: number): AnimCamera {
  for (let j = i; j >= 0; j--) if (layer.keyframes[j]?.camera) return layer.keyframes[j].camera!;
  return { x: w / 2, y: h / 2, zoom: 1, rotation: 0 };
}

/** The camera of a timeline at a frame (tweened between its keyframes), or null without a camera layer. */
export function cameraAt(tl: AnimTimeline, frame: number, w: number, h: number): AnimCamera | null {
  const layer = tl.layers.find((l) => l.kind === 'camera');
  // A camera layer turned off (hidden) leaves the stage as it is.
  if (!layer || !layer.keyframes.length || layer.visible === false) return null;
  let i = keyIndexAt(layer, frame);
  if (i < 0) {
    // Past the camera layer's end: it stays where it was.
    i = layer.keyframes.length - 1;
    while (i > 0 && layer.keyframes[i].at > frame) i--;
    return keyCamera(layer, i, w, h);
  }
  const k = layer.keyframes[i];
  const a = keyCamera(layer, i, w, h);
  const next = layer.keyframes[i + 1];
  if (!k.tween || !next || next.at !== k.at + k.duration) return a;
  const b = keyCamera(layer, i + 1, w, h);
  const t = tweenProgress(k.tween, (frame - k.at) / k.duration);
  const l = (x: number, y: number) => x + (y - x) * t;
  // Zoom in equal steps of scale (a zoom from 1 to 4 passes 2 halfway).
  const zoom = a.zoom > 0 && b.zoom > 0 ? a.zoom * Math.pow(b.zoom / a.zoom, t) : l(a.zoom, b.zoom);
  return { x: l(a.x, b.x), y: l(a.y, b.y), zoom, rotation: l(a.rotation, b.rotation) };
}

/** Stage → view matrix of a camera for a movie of size w × h (identity when it looks at the middle unzoomed). */
export function cameraMatrix(cam: AnimCamera | null, w: number, h: number): M {
  if (!cam) return IDENTITY;
  const z = cam.zoom > 0 ? cam.zoom : 1;
  const r = (-cam.rotation * Math.PI) / 180, c = Math.cos(r) * z, s = Math.sin(r) * z;
  // translate(w/2, h/2) · rotate(−rotation) · scale(zoom) · translate(−x, −y)
  return [c, s, -s, c, w / 2 - (c * cam.x - s * cam.y), h / 2 - (s * cam.x + c * cam.y)];
}

/** The main timeline's camera matrix at a frame. */
export function animCamera(a: Animation, frame: number): M {
  return cameraMatrix(cameraAt(a.timeline, frame, a.width, a.height), a.width, a.height);
}
