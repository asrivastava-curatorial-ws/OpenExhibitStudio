// The animation editor's stage: the timeline in edit drawn at the playhead (onion skins, the rest
// of the movie dimmed while a symbol or group is edited in place), and the drawing tools —
// selection, subselection, free transform, pen, text, line, rectangle, oval, polystar, pencil,
// brush, paint bucket, ink bottle, eyedropper, eraser, hand and zoom.
import { useEffect, useRef, useState } from 'preact/hooks';
import { useSignalEffect } from '@preact/signals';
import type { AnimCamera, AnimElement, AnimLayer, AnimTimeline, Animation, VPath } from '../../shared/model';
import { newId } from '../../shared/model';
import { IDENTITY, apply, ellipsePath, fitCurve, invert, mul, nearestOnPaths, parsePath, polyStarPath, rectPath, rotation, segBounds, simplifyPolyline, toPathData, transformPathData, translation, type M, type Seg } from '../../engine/anim/geom';
import { drawItem, drawTimeline, elementBounds, fontOf, hitElement, path2d, textBox } from '../../engine/anim/render';
import { animCamera, cameraAt, evalLayer, keyCamera, keyframePaths, symbolOf } from '../../engine/anim/timeline';
import { brushOutline, variableWidth, type StrokePt } from '../../engine/anim/brush';
import { armTree, boneable, hangsFrom, jointAt, matrixOf, moveSubtree, poseOf, solveIK } from '../../engine/anim/bones';
import { findElement, hintPair, insertKeyframe, keyAtFrame, removeShapeHint, splitAt, wouldNest } from '../../engine/anim/edit';
import { changeKeyframe } from './commands';
import { doc } from '../state';
import { assetUrl } from '../../shared/api';
import {
  animId, beginWork, cancelWork, chainMatrix, change, commitWork, currentAnim, currentLayer, editList, editorEnv, enterSymbol, exitLevel, fillColor, frame, groups,
  layerId, levels, listMatrix, onion, onionRange, picRev, pickableLayers, playing, prepareList, sel, selectedItems, selectionBounds, strokeColor, strokeWidth,
  symbolLevel, timelineOf, tool, toolOpts, touched, view, viewCamera, camView, showHints, workRev, working, type Sel,
} from './model';

type P = [number, number];
type Handle = 'tl' | 't' | 'tr' | 'r' | 'br' | 'b' | 'bl' | 'l';
const HANDLES: Handle[] = ['tl', 't', 'tr', 'r', 'br', 'b', 'bl', 'l'];
const SEL_COLOR = '#4493f8';

type Drag =
  | { kind: 'move'; start: P; moved: boolean; base: Map<string, M>; copy: boolean }
  | { kind: 'marquee'; start: P; now: P; add: boolean }
  | { kind: 'scale'; handle: Handle; start: P; box: Box; base: Map<string, M>; pivot: P }
  | { kind: 'rotate'; start: P; base: Map<string, M>; pivot: P }
  | { kind: 'skew'; edge: 't' | 'b' | 'l' | 'r'; start: P; box: Box; base: Map<string, M>; pivot: P }
  | { kind: 'pivot' }
  | { kind: 'shape'; tool: 'line' | 'rect' | 'oval' | 'star'; start: P; now: P; shift: boolean; alt: boolean }
  | { kind: 'free'; tool: 'pencil' | 'brush'; points: P[]; pr: number[]; ts: number[] }
  | { kind: 'camera'; start: P; base: AnimCamera; scale: number; rot: number }
  | { kind: 'hint'; index: number; moved: boolean }
  | { kind: 'bone'; layer: string; from: string; start: P; now: P }
  | { kind: 'ik'; layer: string; el: string; grab: P; root: boolean; last: P; moved: boolean }
  | { kind: 'erase'; hits: number }
  | { kind: 'anchor'; layer: string; id: string; path: number; seg: number; part: 'p' | 'c1' | 'c2'; segs: Seg[][]; inv: M }
  | { kind: 'pan'; start: P; view: { zoom: number; x: number; y: number }; scale: number }
  | { kind: 'pen' };

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PenPoint {
  x: number;
  y: number;
  /** Handle out of the point (the incoming one mirrors it). */
  hx: number;
  hy: number;
}

/** Stage geometry of the current view: device pixels per stage unit and where the stage sits. */
interface ViewGeo {
  z: number;
  /** Stage → canvas CSS pixels. */
  V: M;
}

function viewGeo(a: Animation, w: number, h: number, v: { zoom: number; x: number; y: number }): ViewGeo {
  const fit = Math.max(0.02, Math.min((w - 60) / a.width, (h - 60) / a.height));
  const z = v.zoom > 0 ? v.zoom : fit;
  const cx = v.zoom > 0 ? v.x : a.width / 2, cy = v.zoom > 0 ? v.y : a.height / 2;
  return { z, V: [z, 0, 0, z, w / 2 - cx * z, h / 2 - cy * z] };
}

const keyOf = (s: Sel) => `${s.layer}/${s.id}`;

/** Elements a tool may act on at a point, top-most first. */
function hitAt(a: Animation, tl: AnimTimeline, f: number, x: number, y: number, slop: number, only?: (layer: AnimLayer, el: AnimElement) => boolean): { layer: AnimLayer; el: AnimElement; offset: number; parent: M } | null {
  const env = editorEnv();
  for (const layer of pickableLayers(tl)) {
    const g = groups.value;
    if (g && g.layer === layer.id) {
      const e = editList(layer, f);
      if (!e) continue;
      const parent = listMatrix(layer, f);
      for (let i = e.list.length - 1; i >= 0; i--) if ((!only || only(layer, e.list[i])) && hitElement(a, e.list[i], f - e.key.at, parent, x, y, env, slop)) return { layer, el: e.list[i], offset: f - e.key.at, parent };
      continue;
    }
    const items = evalLayer(tl, layer, f).items;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.el.id.endsWith(':morph') || (only && !only(layer, it.el))) continue;
      if (hitElement(a, it.el, it.offset, IDENTITY, x, y, env, slop)) return { layer, el: it.el, offset: it.offset, parent: IDENTITY };
    }
  }
  return null;
}

/** The path of a shape under a point (in the shape's list coordinates), top-most first. */
function pathAt(el: Extract<AnimElement, { kind: 'shape' }>, parent: M, x: number, y: number, slop: number): { index: number; inFill: boolean } | null {
  const ctx = hitCtx();
  const m = mul(parent, el.matrix ?? IDENTITY);
  ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
  const s = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
  for (let i = el.paths.length - 1; i >= 0; i--) {
    const p = el.paths[i];
    const pp = path2d(p.d);
    ctx.lineWidth = Math.max(p.stroke ? p.width ?? 1 : 0, (slop * 2) / s);
    if (p.stroke && ctx.isPointInStroke(pp, x, y)) return { index: i, inFill: false };
    if (ctx.isPointInPath(pp, x, y, p.rule ?? 'nonzero')) return { index: i, inFill: true };
    if (!p.stroke && ctx.isPointInStroke(pp, x, y)) return { index: i, inFill: false };
  }
  return null;
}

let hc: CanvasRenderingContext2D | null = null;
function hitCtx(): CanvasRenderingContext2D {
  if (!hc) hc = document.createElement('canvas').getContext('2d')!;
  return hc;
}

/** A new shape element from path data in list coordinates: its own 0, 0 at the top-left of its bounds. */
export function shapeFrom(d: string, style: Omit<VPath, 'd'>): Extract<AnimElement, { kind: 'shape' }> | null {
  const b = segBounds(parsePath(d)).box();
  if (!b) return null;
  return { id: newId('e'), kind: 'shape', paths: [{ d: transformPathData(d, translation(-b.x, -b.y)), ...style }], matrix: [1, 0, 0, 1, b.x, b.y] };
}

function styleNow(closed: boolean): Omit<VPath, 'd'> {
  const out: Omit<VPath, 'd'> = {};
  if (closed && fillColor.value) out.fill = fillColor.value;
  if (strokeColor.value && strokeWidth.value > 0) {
    out.stroke = strokeColor.value;
    out.width = strokeWidth.value;
    out.join = 'round';
    out.cap = 'round';
  }
  return out;
}

function constrain45(a: P, b: P): P {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(dx, dy);
  return [a[0] + Math.cos(ang) * len, a[1] + Math.sin(ang) * len];
}

/** Path data for a line, rectangle, oval or polystar dragged from `a` to `b`. */
function dragShape(kind: 'line' | 'rect' | 'oval' | 'star', a: P, b: P, shift: boolean, alt: boolean): string | null {
  if (kind === 'line') {
    const e = shift ? constrain45(a, b) : b;
    if (Math.hypot(e[0] - a[0], e[1] - a[1]) < 1) return null;
    return `M${a[0]} ${a[1]}L${e[0]} ${e[1]}`;
  }
  let w = b[0] - a[0], h = b[1] - a[1];
  if (shift) {
    const s = Math.max(Math.abs(w), Math.abs(h));
    w = Math.sign(w || 1) * s;
    h = Math.sign(h || 1) * s;
  }
  let x = a[0], y = a[1];
  if (alt) {
    x -= w;
    y -= h;
    w *= 2;
    h *= 2;
  }
  if (Math.abs(w) < 1 && Math.abs(h) < 1) return null;
  const o = toolOpts.value;
  if (kind === 'rect') return rectPath(x, y, w, h, o.radius);
  if (kind === 'oval') return ellipsePath(x + w / 2, y + h / 2, w / 2, h / 2);
  // Polygons and stars grow from their centre, pointing at the pointer.
  const r = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (r < 1) return null;
  return polyStarPath(a[0], a[1], r, o.sides, o.starOn ? o.star : 0, Math.atan2(b[1] - a[1], b[0] - a[0]));
}

function penPath(points: PenPoint[], closed: boolean): string {
  if (!points.length) return '';
  const segs: Seg[] = [{ c: 'M', x: points[0].x, y: points[0].y }];
  const seg = (p: PenPoint, q: PenPoint): Seg => {
    if (!p.hx && !p.hy && !q.hx && !q.hy) return { c: 'L', x: q.x, y: q.y };
    return { c: 'C', x1: p.x + p.hx, y1: p.y + p.hy, x2: q.x - q.hx, y2: q.y - q.hy, x: q.x, y: q.y };
  };
  for (let i = 1; i < points.length; i++) segs.push(seg(points[i - 1], points[i]));
  if (closed && points.length > 2) {
    segs.push(seg(points[points.length - 1], points[0]));
    segs.push({ c: 'Z' });
  }
  return toPathData(segs);
}

export function Stage() {
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const drag = useRef<Drag | null>(null);
  const pen = useRef<PenPoint[]>([]);
  const pivot = useRef<{ key: string; p: P } | null>(null);
  const hover = useRef<P | null>(null);
  const space = useRef(false);
  const [cursor, setCursor] = useState('default');
  const [editText, setEditText] = useState<{ layer: string; id: string; value: string; left: number; top: number; width: number; font: string; color: string; align: string; lh: number; isNew: boolean } | null>(null);
  const raf = useRef(0);

  // ------------------------------------------------------------ geometry

  const geo = (): ViewGeo | null => {
    const a = currentAnim();
    return a ? viewGeo(a, size.w, size.h, view.value) : null;
  };
  /** Canvas CSS pixels → timeline coordinates (and → the edited list's, inside a group). */
  const toTimeline = (e: { clientX: number; clientY: number }): P => {
    const r = cv.current!.getBoundingClientRect();
    const g = geo()!;
    const inv = invert(mul(mul(g.V, viewCamera()), chainMatrix()));
    return apply(inv, e.clientX - r.left, e.clientY - r.top);
  };
  const screenOf = (m: M): M => {
    const g = geo()!;
    return mul(mul(g.V, viewCamera()), mul(chainMatrix(), m));
  };
  /** Stage units per screen pixel at the edited timeline (for slops and handle sizes). */
  const unit = (): number => {
    const g = geo();
    const c = chainMatrix();
    const v = viewCamera();
    return 1 / Math.max(1e-6, (g?.z ?? 1) * Math.sqrt(Math.abs(v[0] * v[3] - v[1] * v[2])) * Math.sqrt(Math.abs(c[0] * c[3] - c[1] * c[2])));
  };

  // ------------------------------------------------------------ drawing

  const schedule = () => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      draw();
    });
  };

  const draw = () => {
    const c = cv.current;
    const a = currentAnim();
    if (!c || !a) return;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(size.w * dpr)), H = Math.max(1, Math.round(size.h * dpr));
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    const ctx = c.getContext('2d')!;
    const g = viewGeo(a, size.w, size.h, view.value);
    const lv = symbolLevel();
    const tl = timelineOf(a);
    const f = frame.value;
    // Through the camera: everything drawn as the camera sees it; the stage's frame stays put.
    const CV = viewCamera(a, f);
    const VV = mul(g.V, CV);
    const D = (m: M) => {
      const t = mul([dpr, 0, 0, dpr, 0, 0], mul(VV, m));
      ctx.setTransform(t[0], t[1], t[2], t[3], t[4], t[5]);
    };
    const D0 = (m: M) => {
      const t = mul([dpr, 0, 0, dpr, 0, 0], mul(g.V, m));
      ctx.setTransform(t[0], t[1], t[2], t[3], t[4], t[5]);
    };
    const camInv = CV === IDENTITY ? undefined : invert(CV);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    const fromLibrary = lv && !lv.path;
    ctx.fillStyle = fromLibrary ? a.background || '#ffffff' : '#1c2128';
    ctx.fillRect(0, 0, W, H);
    if (!fromLibrary) {
      D0(IDENTITY);
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 12 * dpr;
      ctx.fillStyle = a.background || '#ffffff';
      ctx.fillRect(0, 0, a.width, a.height);
      ctx.restore();
    }
    const editing = editText;
    const skipText = editing ? `${groupPrefix(editing.layer)}/${editing.id}` : '';
    const env = { ...editorEnv({ skip: skipText ? (p) => p === skipText : undefined }), camInv };
    // The rest of the movie, dimmed, while a symbol is edited in place.
    if (lv && lv.path) {
      D(IDENTITY);
      ctx.save();
      ctx.globalAlpha = 0.3;
      drawTimeline(ctx, a, a.timeline, lv.rootFrame, editorEnv({ skip: (p) => p === lv.path }));
      ctx.restore();
    }
    const C = chainMatrix();
    // Onion skins: earlier frames bluish, later ones greenish, fading with distance.
    if (onion.value && !playing.value) {
      const [before, after] = onionRange.value;
      for (let d = Math.max(before, after); d >= 1; d--) {
        for (const ff of [f - d, f + d]) {
          if (ff < 0 || (ff < f && d > before) || (ff > f && d > after)) continue;
          D(C);
          ctx.save();
          ctx.globalAlpha = 0.28 * (1 - (d - 1) / (Math.max(before, after) + 1));
          drawTimeline(ctx, a, tl, ff, env);
          ctx.restore();
        }
      }
    }
    D(C);
    const gr = groups.value;
    if (gr) {
      // Inside a group: everything else dimmed, the group's elements at full strength.
      const gpath = '/' + gr.ids.join('/');
      ctx.save();
      ctx.globalAlpha = 0.35;
      drawTimeline(ctx, a, tl, f, { ...editorEnv({ skip: (p) => p === gpath }), camInv });
      ctx.restore();
      const layer = tl.layers.find((l) => l.id === gr.layer);
      const e = layer ? editList(layer, f) : null;
      if (layer && e) {
        D(mul(C, listMatrix(layer, f)));
        for (const el of e.list) drawItem(ctx, a, { el, offset: f - e.key.at, key: e.key, tweened: false }, env, gpath, 0, layer.outline ? layer.color ?? SEL_COLOR : null);
      }
    } else drawTimeline(ctx, a, tl, f, env);
    if (fromLibrary) {
      // The symbol's registration point.
      D(C);
      const u = unit();
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = u;
      ctx.beginPath();
      ctx.moveTo(-8 * u, 0);
      ctx.lineTo(8 * u, 0);
      ctx.moveTo(0, -8 * u);
      ctx.lineTo(0, 8 * u);
      ctx.stroke();
    }
    // The camera (a camera layer): through it, the stage's frame is the camera's; otherwise its frame is drawn
    // where it looks, with the rest dimmed.
    if (!lv && tl.layers.some((l) => l.kind === 'camera' && l.visible)) {
      const u = 1 / g.z;
      ctx.save();
      if (CV !== IDENTITY) {
        D0(IDENTITY);
        ctx.strokeStyle = '#f0883e';
        ctx.lineWidth = 2 * u;
        ctx.strokeRect(0, 0, a.width, a.height);
        ctx.fillStyle = '#f0883e';
        ctx.font = `${12 * u}px JetBrains Mono, monospace`;
        ctx.fillText('🎥 Camera view', 0, -6 * u);
      } else {
        const inv = invert(animCamera(a, f));
        const pts = [[0, 0], [a.width, 0], [a.width, a.height], [0, a.height]].map(([x, y]) => apply(inv, x, y));
        D0(IDENTITY);
        ctx.beginPath();
        ctx.rect(-1e5, -1e5, 2e5, 2e5);
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (const q of pts.slice(1).reverse()) ctx.lineTo(q[0], q[1]);
        ctx.closePath();
        ctx.fillStyle = 'rgba(13,17,23,0.35)';
        ctx.fill('evenodd');
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (const q of pts.slice(1)) ctx.lineTo(q[0], q[1]);
        ctx.closePath();
        ctx.strokeStyle = '#f0883e';
        ctx.setLineDash([6 * u, 4 * u]);
        ctx.lineWidth = 1.5 * u;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#f0883e';
        ctx.font = `${12 * u}px JetBrains Mono, monospace`;
        ctx.fillText('🎥', pts[0][0] + 4 * u, pts[0][1] + 14 * u);
      }
      ctx.restore();
    }
    if (!playing.value) drawOverlays(ctx, a, tl, D);
  };

  const groupPrefix = (layer: string) => {
    const gr = groups.value;
    return gr && gr.layer === layer ? '/' + gr.ids.join('/') : '';
  };

  const drawOverlays = (ctx: CanvasRenderingContext2D, a: Animation, tl: AnimTimeline, D: (m: M) => void) => {
    const C = chainMatrix();
    const u = unit();
    const env = editorEnv();
    const t = tool.value;
    // Bones of the current layer's armature (and the one being drawn).
    const cl = currentLayer(tl);
    const arm = cl?.armature;
    if (arm?.bones.length && !groups.value) {
      D(C);
      const items = evalLayer(tl, cl!, frame.value).items;
      const mats = new Map(items.map((it) => [it.el.id, matrixOf(it.el)] as const));
      const selIds = new Set(sel.value.map((s) => s.id));
      for (const b of arm.bones) {
        const mp = mats.get(b.parent), mc = mats.get(b.el);
        if (!mp || !mc) continue;
        const [hx, hy] = jointAt(arm, b.parent, mp), [tx, ty] = jointAt(arm, b.el, mc);
        drawBone(ctx, hx, hy, tx, ty, u, selIds.has(b.el) ? '#f0883e' : cl!.color ?? '#a371f7');
      }
      for (const id of armTree(arm).order) {
        const m = mats.get(id);
        if (!m) continue;
        const [x, y] = jointAt(arm, id, m);
        ctx.strokeStyle = '#e6edf3';
        ctx.lineWidth = 1.5 * u;
        ctx.beginPath();
        ctx.arc(x, y, 4 * u, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    const bd = drag.current;
    if (bd?.kind === 'bone') {
      D(C);
      drawBone(ctx, bd.start[0], bd.start[1], bd.now[0], bd.now[1], u, '#a371f7');
    }
    // Shape hints: red until placed on the shape's edge, then yellow at the tween's start and green at its end.
    const h = hintsHere();
    if (h) {
      D(C);
      h.list.forEach(([x, y], i) => {
        const on = (nearestOnPaths(h.outline, x, y)?.d ?? Infinity) <= 1.5 * u;
        ctx.fillStyle = on ? (h.pr.side === 0 ? '#e3b341' : '#3fb950') : '#f85149';
        ctx.strokeStyle = '#0d1117';
        ctx.lineWidth = u;
        ctx.beginPath();
        ctx.arc(x, y, 8 * u, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#0d1117';
        ctx.font = `bold ${11 * u}px JetBrains Mono, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String.fromCharCode(97 + i), x, y + 0.5 * u);
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
      });
    }
    // Selection boxes.
    const items = selectedItems(a, tl);
    D(C);
    ctx.lineWidth = u;
    ctx.strokeStyle = SEL_COLOR;
    ctx.setLineDash([]);
    if (t !== 'transform' && t !== 'subselect') {
      for (const it of items) {
        const b = elementBounds(a, it.el, it.offset, it.parent, env);
        if (b) ctx.strokeRect(b.x, b.y, b.w, b.h);
      }
      if (items.length > 1) {
        const b = selectionBounds(a, tl, env);
        if (b) {
          ctx.setLineDash([4 * u, 3 * u]);
          ctx.strokeRect(b.x - 2 * u, b.y - 2 * u, b.w + 4 * u, b.h + 4 * u);
          ctx.setLineDash([]);
        }
      }
    }
    if (t === 'transform' && items.length) {
      const b = selectionBounds(a, tl, env);
      if (b) {
        ctx.strokeRect(b.x, b.y, b.w, b.h);
        for (const h of HANDLES) {
          const [hx, hy] = handlePos(b, h);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(hx - 3.5 * u, hy - 3.5 * u, 7 * u, 7 * u);
          ctx.strokeRect(hx - 3.5 * u, hy - 3.5 * u, 7 * u, 7 * u);
        }
        const pv = pivotFor(b);
        ctx.beginPath();
        ctx.arc(pv[0], pv[1], 4 * u, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.stroke();
      }
    }
    if (t === 'subselect') {
      for (const it of items) {
        if (it.el.kind !== 'shape') {
          const b = elementBounds(a, it.el, it.offset, it.parent, env);
          if (b) ctx.strokeRect(b.x, b.y, b.w, b.h);
          continue;
        }
        const m = mul(it.parent, it.el.matrix ?? IDENTITY);
        for (const p of it.el.paths) {
          const segs = parsePath(p.d);
          ctx.strokeStyle = SEL_COLOR;
          D(mul(C, m));
          ctx.lineWidth = u / Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]) || 1);
          ctx.stroke(path2d(p.d));
          D(C);
          ctx.lineWidth = u;
          let px = 0, py = 0;
          for (const s of segs) {
            if (s.c === 'Z') continue;
            if (s.c === 'C') {
              const [ax, ay] = apply(m, px, py), [c1x, c1y] = apply(m, s.x1, s.y1), [c2x, c2y] = apply(m, s.x2, s.y2), [ex, ey] = apply(m, s.x, s.y);
              ctx.beginPath();
              ctx.moveTo(ax, ay);
              ctx.lineTo(c1x, c1y);
              ctx.moveTo(ex, ey);
              ctx.lineTo(c2x, c2y);
              ctx.stroke();
              for (const [hx, hy] of [[c1x, c1y], [c2x, c2y]]) {
                ctx.beginPath();
                ctx.arc(hx, hy, 2.5 * u, 0, Math.PI * 2);
                ctx.fillStyle = SEL_COLOR;
                ctx.fill();
              }
            }
            const [x, y] = apply(m, s.x, s.y);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(x - 3 * u, y - 3 * u, 6 * u, 6 * u);
            ctx.strokeRect(x - 3 * u, y - 3 * u, 6 * u, 6 * u);
            px = s.x;
            py = s.y;
          }
        }
      }
    }
    const d = drag.current;
    if (d?.kind === 'marquee') {
      D(C);
      ctx.lineWidth = u;
      ctx.setLineDash([3 * u, 3 * u]);
      ctx.strokeStyle = '#8b949e';
      ctx.strokeRect(Math.min(d.start[0], d.now[0]), Math.min(d.start[1], d.now[1]), Math.abs(d.now[0] - d.start[0]), Math.abs(d.now[1] - d.start[1]));
      ctx.setLineDash([]);
    }
    // Shapes being drawn.
    const layer = currentLayer(tl);
    const LM = layer ? mul(C, listMatrix(layer)) : C;
    const preview = (dd: string, closed: boolean, width?: number, color?: string) => {
      D(LM);
      const st = styleNow(closed);
      const pp = path2d(dd);
      if (st.fill && closed) {
        ctx.fillStyle = st.fill as string;
        ctx.fill(pp);
      }
      if (st.stroke || width) {
        ctx.lineWidth = width ?? st.width ?? 1;
        ctx.strokeStyle = color ?? (st.stroke as string);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke(pp);
      }
    };
    if (d?.kind === 'shape') {
      const dd = dragShape(d.tool, d.start, d.now, d.shift, d.alt);
      if (dd) preview(dd, d.tool !== 'line');
    }
    if (d?.kind === 'free' && d.points.length > 1) {
      const dd = 'M' + d.points.map((p) => `${p[0]} ${p[1]}`).join('L');
      const stroke = d.tool === 'brush' ? strokePts(d) : [];
      if (d.tool === 'brush' && variableWidth(brushOpts(u), stroke)) {
        D(LM);
        ctx.fillStyle = fillColor.value || '#000000';
        ctx.fill(new Path2D(brushOutline(stroke, { ...brushOpts(u), smooth: 0.5 * u })));
      } else if (d.tool === 'brush') preview(dd, false, toolOpts.value.brush, fillColor.value || '#000000');
      else preview(dd, false, Math.max(1, strokeWidth.value), strokeColor.value || '#000000');
    }
    if (t === 'pen' && pen.current.length) {
      const pts = pen.current;
      const h = hover.current;
      const dd = penPath(h && !drag.current ? [...pts, { x: h[0], y: h[1], hx: 0, hy: 0 }] : pts, false);
      D(LM);
      ctx.lineWidth = u;
      ctx.strokeStyle = SEL_COLOR;
      ctx.stroke(path2d(dd));
      for (const p of pts) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(p.x - 3 * u, p.y - 3 * u, 6 * u, 6 * u);
        ctx.strokeRect(p.x - 3 * u, p.y - 3 * u, 6 * u, 6 * u);
        if (p.hx || p.hy) {
          ctx.beginPath();
          ctx.moveTo(p.x - p.hx, p.y - p.hy);
          ctx.lineTo(p.x + p.hx, p.y + p.hy);
          ctx.stroke();
        }
      }
    }
  };

  // Redraw when anything shown changes.
  useSignalEffect(() => {
    void [animId.value, doc.value, working.value, workRev.value, frame.value, sel.value, groups.value, levels.value, view.value, onion.value, onionRange.value, picRev.value, tool.value, playing.value, layerId.value, camView.value, showHints.value];
    schedule();
  });
  useEffect(() => schedule(), [size, editText]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // The pen's path is finished by Enter or Esc (Esc drops it); the space bar pans while held.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const inField = (e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable]');
      if (inField) return;
      if (e.key === ' ' && !space.current) {
        space.current = true;
        setCursor('grab');
      }
      if (tool.value === 'pen' && pen.current.length && (e.key === 'Enter' || e.key === 'Escape')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.key === 'Enter') finishPen(false);
        else pen.current = [];
        schedule();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        space.current = false;
        setCursor(cursorFor(tool.value));
      }
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up);
    };
  }, [size]);

  useSignalEffect(() => {
    const t = tool.value;
    if (t !== 'pen') pen.current = [];
    setCursor(cursorFor(t));
  });

  // ------------------------------------------------------------ helpers for tools

  const pivotFor = (b: Box): P => {
    const key = sel.value.map(keyOf).join(',');
    if (pivot.current && pivot.current.key === key) return pivot.current.p;
    return [b.x + b.w / 2, b.y + b.h / 2];
  };

  /** Starts working on a copy: auto keyframes made, and each selected element's matrix noted. */
  const beginSelected = (): Map<string, M> | null => {
    const w = beginWork();
    if (!w) return null;
    const tl = timelineOf(w);
    const base = new Map<string, M>();
    for (const layer of tl.layers) {
      const ids = sel.value.filter((s) => s.layer === layer.id);
      if (!ids.length) continue;
      const list = prepareList(w, tl, layer);
      if (!list) continue;
      for (const s of ids) {
        const hit = findElement(list, s.id);
        if (hit) base.set(keyOf(s), ((hit.el as any).matrix as M | undefined) ?? IDENTITY);
      }
    }
    return base;
  };

  /** Sets each selected element's matrix (on the working copy) to T × its starting matrix (T in timeline coordinates). */
  const applyT = (T: M, base: Map<string, M>) => {
    const w = working.value;
    if (!w) return;
    const tl = timelineOf(w);
    for (const layer of tl.layers) {
      const e = editList(layer);
      if (!e) continue;
      const G = listMatrix(layer);
      const TT = mul(invert(G), mul(T, G));
      for (const s of sel.value) {
        if (s.layer !== layer.id) continue;
        const m0 = base.get(keyOf(s));
        const hit = findElement(e.list, s.id);
        if (!m0 || !hit) continue;
        (hit.el as any).matrix = mul(TT, m0);
      }
    }
    touched();
  };

  /** Adds new elements to the current layer at the playhead (one undo step) and selects them. */
  const addElements = (els: AnimElement[]) => {
    const layer = currentLayer();
    if (!layer || !els.length) return;
    if (layer.locked || !layer.visible) {
      flash('The layer is locked or hidden');
      return;
    }
    change((a, tl) => {
      const l = tl.layers.find((x) => x.id === layer.id);
      const list = l ? prepareList(a, tl, l) : null;
      list?.push(...els);
    });
    sel.value = els.map((e) => ({ layer: layer.id, id: e.id }));
  };

  const [note, setNote] = useState('');
  const flash = (t: string) => {
    setNote(t);
    setTimeout(() => setNote(''), 1800);
  };

  /** Converts a timeline point into the current layer's list coordinates (inside groups). */
  const toList = (p: P): P => {
    const layer = currentLayer();
    return layer ? apply(invert(listMatrix(layer)), p[0], p[1]) : p;
  };

  const finishPen = (closed: boolean) => {
    const pts = pen.current;
    pen.current = [];
    if (pts.length < 2) return;
    const d = penPath(pts, closed);
    const el = shapeFrom(d, styleNow(closed));
    if (el) addElements([el]);
  };

  // ------------------------------------------------------------ pointer

  /** Shape hints shown at the playhead: the current layer's keyframe there starts or ends a shape tween. */
  const hintsHere = () => {
    const a = currentAnim();
    const l = currentLayer();
    if (!a || !l || !showHints.value || l.locked || !l.visible || playing.value) return null;
    const pr = hintPair(l, frame.value);
    if (!pr) return null;
    const k = l.keyframes[pr.side === 0 ? pr.a : pr.b];
    return { layer: l, pr, k, list: k.hints ?? [], outline: keyframePaths(k).map((p) => p.d) };
  };

  /** Pen pressure (a mouse counts as full pressure). */
  const pressureOf = (e: PointerEvent) => (e.pointerType === 'mouse' || !e.pressure ? 1 : e.pressure);
  const strokePts = (d: { points: P[]; pr: number[]; ts: number[] }): StrokePt[] => d.points.map((q, i) => ({ x: q[0], y: q[1], p: d.pr[i] ?? 1, t: d.ts[i] ?? i * 16 }));
  const brushOpts = (u: number) => {
    const o = toolOpts.value;
    return { size: o.brush, pressure: o.pressure, speed: o.speed, taper: o.taper, unit: u, smooth: Math.max(0.5, o.smooth) * u };
  };

  const onDown = (e: PointerEvent) => {
    const a = currentAnim();
    if (!a || e.button === 2) return;
    // The stage keeps the keyboard where it is (a text box opened by this press keeps its focus).
    e.preventDefault();
    if (playing.value) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const tl = timelineOf(a);
    const p = toTimeline(e);
    const u = unit();
    const t = space.current || e.button === 1 ? 'hand' : tool.value;
    const f = frame.value;
    if (editText) return;
    // The camera layer: dragging moves the camera (what it sees follows the pointer).
    const cur = currentLayer();
    if (cur?.kind === 'camera' && t !== 'hand' && t !== 'zoom') {
      const k = keyAtFrame(cur, f);
      if (cur.locked || !k) return;
      const base = keyCamera(cur, cur.keyframes.indexOf(k), a.width, a.height);
      const now = cameraAt(tl, f, a.width, a.height) ?? base;
      const through = viewCamera(a, f) !== IDENTITY;
      // Seen through the camera the view zooms with it; seen from outside, the frame moves with the pointer.
      drag.current = { kind: 'camera', start: [e.clientX, e.clientY], base, scale: geo()!.z * (through ? now.zoom : -1), rot: through ? now.rotation : 0 };
      setCursor('move');
      return;
    }
    if (t === 'select' || t === 'transform') {
      const h = hintsHere();
      const i = h ? h.list.findIndex(([x, y]) => Math.hypot(x - p[0], y - p[1]) <= 10 * u) : -1;
      if (h && i >= 0) {
        drag.current = { kind: 'hint', index: i, moved: false };
        return;
      }
    }
    if (t === 'bone') {
      // Bone tool: from the element the bone starts at (its joint, or where pressed) to the one it ends on.
      if (groups.value) return flash('Leave the group to add bones');
      const hit = hitAt(a, tl, f, p[0], p[1], 3 * u, (_l, el) => boneable(el));
      if (!hit) return flash('Press on an instance (or a shape) where the bone should start');
      const j = hit.layer.armature?.joints[hit.el.id];
      const start: P = j ? apply(matrixOf(hit.el), j[0], j[1]) : p;
      drag.current = { kind: 'bone', layer: hit.layer.id, from: hit.el.id, start, now: p };
      return;
    }
    if (t === 'select' && !e.altKey && !groups.value) {
      // An element of an armature: posed by inverse kinematics (Alt: moved as usual).
      const hit = hitAt(a, tl, f, p[0], p[1], 3 * u);
      const arm = hit?.layer.armature;
      if (hit && arm?.bones.length) {
        const tree = armTree(arm);
        if (tree.parent.has(hit.el.id) || tree.kids.has(hit.el.id)) {
          const grab = apply(invert(matrixOf(hit.el)), p[0], p[1]);
          sel.value = [{ layer: hit.layer.id, id: hit.el.id }];
          layerId.value = hit.layer.id;
          drag.current = { kind: 'ik', layer: hit.layer.id, el: hit.el.id, grab: [grab[0], grab[1]], root: !tree.parent.has(hit.el.id), last: p, moved: false };
          return;
        }
      }
    }
    switch (t) {
      case 'hand': {
        const g = geo()!;
        const v = view.value.zoom > 0 ? view.value : { zoom: g.z, x: a.width / 2, y: a.height / 2 };
        drag.current = { kind: 'pan', start: [e.clientX, e.clientY], view: v, scale: g.z };
        setCursor('grabbing');
        return;
      }
      case 'zoom': {
        const g = geo()!;
        const r = cv.current!.getBoundingClientRect();
        const sp = apply(invert(g.V), e.clientX - r.left, e.clientY - r.top);
        const z = Math.max(0.05, Math.min(32, g.z * (e.altKey ? 0.5 : 2)));
        // Keep the clicked point under the pointer.
        const cx = sp[0] - (e.clientX - r.left - size.w / 2) / z, cy = sp[1] - (e.clientY - r.top - size.h / 2) / z;
        view.value = { zoom: z, x: cx, y: cy };
        return;
      }
      case 'select':
      case 'transform': {
        if (t === 'transform' && sel.value.length) {
          const b = selectionBounds(a, tl, editorEnv());
          if (b) {
            const zone = transformZone(b, p, u);
            if (zone) {
              if (zone.kind === 'pivot') {
                drag.current = { kind: 'pivot' };
                return;
              }
              const base = beginSelected();
              if (!base) return;
              const pv = pivotFor(b);
              if (zone.kind === 'scale') drag.current = { kind: 'scale', handle: zone.handle, start: p, box: b, base, pivot: pv };
              else if (zone.kind === 'rotate') drag.current = { kind: 'rotate', start: p, base, pivot: pv };
              else if (zone.kind === 'skew') drag.current = { kind: 'skew', edge: zone.edge, start: p, box: b, base, pivot: pv };
              else drag.current = { kind: 'move', start: p, moved: false, base, copy: false };
              return;
            }
          }
        }
        const hit = hitAt(a, tl, f, p[0], p[1], 4 * u);
        if (!hit) {
          if (!e.shiftKey) sel.value = [];
          drag.current = { kind: 'marquee', start: p, now: p, add: e.shiftKey };
          return;
        }
        const s = { layer: hit.layer.id, id: hit.el.id };
        layerId.value = hit.layer.id;
        const already = sel.value.some((x) => keyOf(x) === keyOf(s));
        if (e.shiftKey) {
          sel.value = already ? sel.value.filter((x) => keyOf(x) !== keyOf(s)) : [...sel.value, s];
          if (already) return;
        } else if (!already) sel.value = [s];
        pivot.current = null;
        const base = beginSelected();
        if (!base) return;
        drag.current = { kind: 'move', start: p, moved: false, base, copy: e.altKey };
        return;
      }
      case 'subselect': {
        const pick = anchorAt(a, tl, p, u);
        if (pick) {
          drag.current = pick;
          beginWork();
          return;
        }
        const hit = hitAt(a, tl, f, p[0], p[1], 4 * u);
        sel.value = hit ? [{ layer: hit.layer.id, id: hit.el.id }] : [];
        if (hit) layerId.value = hit.layer.id;
        return;
      }
      case 'line':
      case 'rect':
      case 'oval':
      case 'star': {
        const q = toList(p);
        drag.current = { kind: 'shape', tool: t, start: q, now: q, shift: e.shiftKey, alt: e.altKey };
        return;
      }
      case 'pencil':
      case 'brush':
        drag.current = { kind: 'free', tool: t, points: [toList(p)], pr: [pressureOf(e)], ts: [e.timeStamp] };
        return;
      case 'pen': {
        const q = toList(p);
        const pts = pen.current;
        if (pts.length > 1 && Math.hypot(q[0] - pts[0].x, q[1] - pts[0].y) < 6 * u) {
          finishPen(true);
          schedule();
          return;
        }
        pts.push({ x: q[0], y: q[1], hx: 0, hy: 0 });
        drag.current = { kind: 'pen' };
        schedule();
        return;
      }
      case 'text': {
        const hit = hitAt(a, tl, f, p[0], p[1], 2 * u);
        if (hit && hit.el.kind === 'text') {
          startText(hit.layer, hit.el, hit.parent, false);
          return;
        }
        const layer = currentLayer(tl);
        if (!layer || layer.locked) return flash('The layer is locked');
        const q = toList(p);
        const o = toolOpts.value;
        const el: AnimElement = { id: newId('e'), kind: 'text', text: '', font: o.font, size: o.size, color: fillColor.value || '#000000', align: 'left', matrix: [1, 0, 0, 1, q[0], q[1]], w: 0, h: 0 };
        startText(layer, el, listMatrix(layer), true);
        return;
      }
      case 'bucket':
      case 'ink':
      case 'dropper': {
        const hit = hitAt(a, tl, f, p[0], p[1], 3 * u);
        if (!hit) return;
        if (t === 'dropper') {
          if (hit.el.kind === 'text') fillColor.value = hit.el.color;
          if (hit.el.kind !== 'shape') return;
          const ph = pathAt(hit.el, hit.parent, p[0], p[1], 3 * u);
          const path = ph ? hit.el.paths[ph.index] : null;
          if (!path) return;
          if (ph!.inFill && typeof path.fill === 'string') {
            fillColor.value = path.fill;
            tool.value = 'bucket';
          } else if (typeof path.stroke === 'string') {
            strokeColor.value = path.stroke;
            strokeWidth.value = path.width ?? 1;
            tool.value = 'ink';
          }
          return;
        }
        if (hit.el.kind !== 'shape') return;
        const ph = pathAt(hit.el, hit.parent, p[0], p[1], 3 * u);
        if (!ph) return;
        const id = hit.el.id, layer = hit.layer.id;
        change((aa, ttl) => {
          const l = ttl.layers.find((x) => x.id === layer);
          const list = l ? prepareList(aa, ttl, l) : null;
          const found = list ? findElement(list, id) : null;
          if (!found || found.el.kind !== 'shape') return;
          const path = found.el.paths[ph.index];
          if (!path) return;
          if (t === 'bucket') path.fill = fillColor.value || undefined;
          else {
            path.stroke = strokeColor.value || undefined;
            path.width = strokeWidth.value;
          }
        });
        return;
      }
      case 'eraser': {
        beginWork();
        drag.current = { kind: 'erase', hits: 0 };
        eraseAt(p, u, e.shiftKey);
        return;
      }
    }
  };

  const onMove = (e: PointerEvent) => {
    const a = currentAnim();
    if (!a) return;
    const p = toTimeline(e);
    hover.current = toList(p);
    const d = drag.current;
    const u = unit();
    if (!d) {
      if (tool.value === 'pen' && pen.current.length) schedule();
      if (tool.value === 'transform' && sel.value.length) {
        const b = selectionBounds(a, timelineOf(a), editorEnv());
        const z = b ? transformZone(b, p, u) : null;
        setCursor(z ? zoneCursor(z) : 'default');
      }
      return;
    }
    switch (d.kind) {
      case 'pan': {
        const dx = (e.clientX - d.start[0]) / d.scale, dy = (e.clientY - d.start[1]) / d.scale;
        view.value = { zoom: d.view.zoom, x: d.view.x - dx, y: d.view.y - dy };
        return;
      }
      case 'move': {
        let dx = p[0] - d.start[0], dy = p[1] - d.start[1];
        if (!d.moved && Math.hypot(dx, dy) < 2 * u) return;
        if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
        if (!d.moved && d.copy) duplicateOnWork();
        d.moved = true;
        applyT(translation(dx, dy), d.base);
        return;
      }
      case 'marquee':
        d.now = p;
        schedule();
        return;
      case 'scale': {
        const [hx, hy] = handlePos(d.box, d.handle);
        const anchor: P = e.altKey ? d.pivot : opposite(d.box, d.handle);
        let sx = d.handle === 't' || d.handle === 'b' ? 1 : (p[0] - anchor[0]) / (hx - anchor[0] || 1e-6);
        let sy = d.handle === 'l' || d.handle === 'r' ? 1 : (p[1] - anchor[1]) / (hy - anchor[1] || 1e-6);
        if (e.shiftKey && d.handle.length === 2) {
          const s = Math.max(Math.abs(sx), Math.abs(sy));
          sx = Math.sign(sx || 1) * s;
          sy = Math.sign(sy || 1) * s;
        }
        applyT(mul(translation(anchor[0], anchor[1]), mul([sx, 0, 0, sy, 0, 0], translation(-anchor[0], -anchor[1]))), d.base);
        return;
      }
      case 'rotate': {
        let ang = Math.atan2(p[1] - d.pivot[1], p[0] - d.pivot[0]) - Math.atan2(d.start[1] - d.pivot[1], d.start[0] - d.pivot[0]);
        if (e.shiftKey) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
        applyT(rotation(ang, d.pivot[0], d.pivot[1]), d.base);
        return;
      }
      case 'skew': {
        const T: M = d.edge === 't' || d.edge === 'b'
          ? [1, 0, (p[0] - d.start[0]) / ((d.edge === 't' ? d.box.y : d.box.y + d.box.h) - d.pivot[1] || 1e-6), 1, 0, 0]
          : [1, (p[1] - d.start[1]) / ((d.edge === 'l' ? d.box.x : d.box.x + d.box.w) - d.pivot[0] || 1e-6), 0, 1, 0, 0];
        applyT(mul(translation(d.pivot[0], d.pivot[1]), mul(T, translation(-d.pivot[0], -d.pivot[1]))), d.base);
        return;
      }
      case 'pivot':
        pivot.current = { key: sel.value.map(keyOf).join(','), p };
        schedule();
        return;
      case 'shape':
        d.now = toList(p);
        d.shift = e.shiftKey;
        d.alt = e.altKey;
        schedule();
        return;
      case 'free': {
        const q = toList(p);
        const last = d.points[d.points.length - 1];
        if (Math.hypot(q[0] - last[0], q[1] - last[1]) > 0.75 * u) {
          d.points.push(q);
          d.pr.push(pressureOf(e));
          d.ts.push(e.timeStamp);
        }
        schedule();
        return;
      }
      case 'bone':
        d.now = toTimeline(e);
        schedule();
        return;
      case 'ik': {
        const q = toTimeline(e);
        if (!d.moved) {
          // The pose goes on a keyframe at the playhead (made there when it is between poses).
          const w = beginWork();
          if (!w) return;
          const wt = timelineOf(w);
          const layer = wt.layers.find((l) => l.id === d.layer);
          if (!layer) return;
          const k = keyAtFrame(layer, frame.value);
          if (!k) insertKeyframe(w, wt, layer, frame.value, false);
          else if (k.at !== frame.value) splitAt(w, wt, layer, frame.value);
          d.moved = true;
        }
        const w = working.value;
        const layer = w ? timelineOf(w).layers.find((l) => l.id === d.layer) : null;
        const k = layer ? keyAtFrame(layer, frame.value) : null;
        const arm = layer?.armature;
        if (!w || !layer || !k || !arm) return;
        const mats = poseOf(arm, k.elements);
        if (d.root) moveSubtree(armTree(arm), mats, d.el, q[0] - d.last[0], q[1] - d.last[1]);
        else solveIK(arm, mats, d.el, d.grab, q[0], q[1]);
        d.last = q;
        for (const el of k.elements) {
          const m = mats.get(el.id);
          if (m) (el as any).matrix = m;
        }
        touched();
        schedule();
        return;
      }
      case 'hint': {
        const h = hintsHere();
        if (!h) return;
        const q = toTimeline(e);
        // Snaps to the outline when near it (a hint works on the shape's edge).
        const near = nearestOnPaths(h.outline, q[0], q[1]);
        const at: [number, number] = near && near.d <= 8 * u ? [near.x, near.y] : q;
        d.moved = true;
        const side = h.pr.side === 0 ? h.pr.a : h.pr.b;
        change((_a, t) => {
          const layer = t.layers.find((x) => x.id === h.layer.id);
          const k = layer?.keyframes[side];
          if (k?.hints && k.hints[d.index]) k.hints[d.index] = at;
        }, 'hint-drag');
        schedule();
        return;
      }
      case 'camera': {
        const dx = e.clientX - d.start[0], dy = e.clientY - d.start[1];
        const r = (d.rot * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
        const cam = { ...d.base, x: d.base.x - (c * dx - sn * dy) / d.scale, y: d.base.y - (sn * dx + c * dy) / d.scale };
        changeKeyframe((kk) => void (kk.camera = cam), 'camera-drag');
        schedule();
        return;
      }
      case 'pen': {
        const pts = pen.current;
        const last = pts[pts.length - 1];
        const q = toList(p);
        last.hx = q[0] - last.x;
        last.hy = q[1] - last.y;
        schedule();
        return;
      }
      case 'erase':
        eraseAt(p, u, e.shiftKey);
        return;
      case 'anchor':
        moveAnchor(d, p);
        return;
    }
  };

  const onUp = (e: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    const a = currentAnim();
    if (!d || !a) return;
    switch (d.kind) {
      case 'pan':
        setCursor(cursorFor(tool.value));
        return;
      case 'move':
        if (d.moved) commitWork();
        else {
          cancelWork();
          if (!e.shiftKey && sel.value.length > 1) {
            const hit = hitAt(a, timelineOf(a), frame.value, d.start[0], d.start[1], 4 * unit());
            if (hit) sel.value = [{ layer: hit.layer.id, id: hit.el.id }];
          }
        }
        return;
      case 'scale':
      case 'rotate':
      case 'skew':
      case 'anchor':
        commitWork();
        return;
      case 'erase':
        if (d.hits) commitWork();
        else cancelWork();
        return;
      case 'marquee': {
        const tl = timelineOf(a);
        const x0 = Math.min(d.start[0], d.now[0]), x1 = Math.max(d.start[0], d.now[0]);
        const y0 = Math.min(d.start[1], d.now[1]), y1 = Math.max(d.start[1], d.now[1]);
        const picked: Sel[] = d.add ? [...sel.value] : [];
        if (x1 - x0 > 1 || y1 - y0 > 1) {
          const env = editorEnv();
          for (const layer of pickableLayers(tl)) {
            const gr = groups.value;
            const list = gr && gr.layer === layer.id
              ? (editList(layer)?.list ?? []).map((el) => ({ el, offset: 0, parent: listMatrix(layer) }))
              : evalLayer(tl, layer, frame.value).items.map((it) => ({ el: it.el, offset: it.offset, parent: IDENTITY }));
            for (const it of list) {
              if (it.el.id.endsWith(':morph')) continue;
              const b = elementBounds(a, it.el, it.offset, it.parent, env);
              if (b && b.x < x1 && b.x + b.w > x0 && b.y < y1 && b.y + b.h > y0 && !picked.some((s) => s.layer === layer.id && s.id === it.el.id)) picked.push({ layer: layer.id, id: it.el.id });
            }
          }
        }
        sel.value = picked;
        schedule();
        return;
      }
      case 'shape': {
        const dd = dragShape(d.tool, d.start, d.now, d.shift, d.alt);
        if (dd) {
          const el = shapeFrom(dd, styleNow(d.tool !== 'line'));
          if (el) addElements([el]);
        }
        schedule();
        return;
      }
      case 'free': {
        const u = unit();
        const pts = d.points;
        if (pts.length < 2) {
          schedule();
          return;
        }
        const smooth = Math.max(0.5, toolOpts.value.smooth) * u;
        const segs = fitCurve(simplifyPolyline(pts, smooth * 0.5), smooth * 2);
        if (d.tool === 'brush') {
          const stroke = strokePts(d);
          const bo = brushOpts(u);
          if (variableWidth(bo, stroke)) {
            // Pressure, speed or tapers: the stroke becomes a filled shape of varying width.
            const el = shapeFrom(brushOutline(stroke, bo), { fill: fillColor.value || '#000000' });
            if (el) addElements([el]);
            schedule();
            return;
          }
        }
        const dd = toPathData(segs);
        const style: Omit<VPath, 'd'> = d.tool === 'brush'
          ? { stroke: fillColor.value || '#000000', width: toolOpts.value.brush, cap: 'round', join: 'round' }
          : { stroke: strokeColor.value || '#000000', width: Math.max(0.5, strokeWidth.value), cap: 'round', join: 'round' };
        const el = shapeFrom(dd, style);
        if (el) addElements([el]);
        schedule();
        return;
      }
      case 'camera':
        setCursor(cursorFor(tool.value));
        return;
      case 'ik':
        if (d.moved) commitWork();
        schedule();
        return;
      case 'bone': {
        const tl = timelineOf(a);
        const f = frame.value;
        const hit = hitAt(a, tl, f, d.now[0], d.now[1], 3 * unit(), (l, el) => l.id === d.layer && el.id !== d.from && boneable(el));
        if (!hit) {
          schedule();
          return flash('End the bone on another element of the same layer');
        }
        const layer0 = tl.layers.find((l) => l.id === d.layer);
        const tree0 = layer0?.armature ? armTree(layer0.armature) : null;
        if (tree0?.parent.has(hit.el.id)) return flash('That element already hangs from a bone');
        if (tree0 && (hit.el.id === d.from || hangsFrom(tree0, d.from, hit.el.id))) return flash('A bone cannot make a loop');
        change((_a, t) => {
          const layer = t.layers.find((l) => l.id === d.layer);
          const k = layer ? keyAtFrame(layer, f) : null;
          if (!layer || !k) return;
          const from = k.elements.find((x) => x.id === d.from), to = k.elements.find((x) => x.id === hit.el.id);
          if (!from || !to) return;
          const arm = (layer.armature ??= { joints: {}, bones: [] });
          const mf = matrixOf(from), mt = matrixOf(to);
          if (!arm.joints[from.id]) {
            const j = apply(invert(mf), d.start[0], d.start[1]);
            arm.joints[from.id] = [j[0], j[1]];
          }
          const j = apply(invert(mt), d.now[0], d.now[1]);
          arm.joints[to.id] = [j[0], j[1]];
          const rest = ((Math.atan2(mt[1], mt[0]) - Math.atan2(mf[1], mf[0])) * 180) / Math.PI;
          arm.bones.push({ el: to.id, parent: from.id, rest: Math.round(Math.atan2(Math.sin((rest * Math.PI) / 180), Math.cos((rest * Math.PI) / 180)) * 180 / Math.PI * 100) / 100 });
        });
        sel.value = [{ layer: d.layer, id: hit.el.id }];
        layerId.value = d.layer;
        schedule();
        return;
      }
      case 'hint': {
        // Dragged off the stage: the hint goes (from both ends of the tween).
        const h = hintsHere();
        const pt = h?.list[d.index];
        if (h && pt && !symbolLevel() && (pt[0] < 0 || pt[1] < 0 || pt[0] > a.width || pt[1] > a.height)) {
          const f = frame.value;
          change((_a, t) => {
            const layer = t.layers.find((x) => x.id === h.layer.id);
            if (layer) removeShapeHint(layer, f, d.index);
          });
        }
        schedule();
        return;
      }
      case 'pen':
      case 'pivot':
        schedule();
        return;
    }
  };

  const onDouble = (e: MouseEvent) => {
    const a = currentAnim();
    if (!a || playing.value) return;
    const t = tool.value;
    if (t === 'pen') {
      // The double-click's first click added a point: finish the open path there.
      if (pen.current.length > 1) {
        pen.current.pop();
        finishPen(false);
      }
      schedule();
      return;
    }
    if (t !== 'select' && t !== 'transform' && t !== 'subselect') return;
    const tl = timelineOf(a);
    const p = toTimeline(e);
    const hit = hitAt(a, tl, frame.value, p[0], p[1], 4 * unit());
    if (!hit) {
      exitLevel();
      return;
    }
    if (hit.el.kind === 'instance') {
      const lv = symbolLevel();
      if (wouldNest(a, lv?.symbol ?? null, hit.el.symbol) && lv?.symbol === hit.el.symbol) return;
      const prefix = groupPrefix(hit.layer.id);
      const path = lv && !lv.path ? '' : `${lv?.path ?? ''}${prefix}/${hit.el.id}`;
      const chain = mul(chainMatrix(), mul(hit.parent, hit.el.matrix));
      enterSymbol(hit.el.symbol, { path, chain });
      return;
    }
    if (hit.el.kind === 'group') {
      const gr = groups.value;
      groups.value = { layer: hit.layer.id, ids: [...(gr && gr.layer === hit.layer.id ? gr.ids : []), hit.el.id] };
      sel.value = [];
      return;
    }
    if (hit.el.kind === 'text') startText(hit.layer, hit.el, hit.parent, false);
  };

  const onWheel = (e: WheelEvent) => {
    const a = currentAnim();
    if (!a) return;
    e.preventDefault();
    const g = geo()!;
    const v = view.value.zoom > 0 ? view.value : { zoom: g.z, x: a.width / 2, y: a.height / 2 };
    if (e.ctrlKey || e.metaKey) {
      const r = cv.current!.getBoundingClientRect();
      const sp = apply(invert(g.V), e.clientX - r.left, e.clientY - r.top);
      const z = Math.max(0.05, Math.min(32, v.zoom * Math.exp(-e.deltaY * 0.0015)));
      view.value = { zoom: z, x: sp[0] - (e.clientX - r.left - size.w / 2) / z, y: sp[1] - (e.clientY - r.top - size.h / 2) / z };
    } else {
      view.value = { zoom: v.zoom, x: v.x + (e.shiftKey ? e.deltaY : e.deltaX) / v.zoom, y: v.y + (e.shiftKey ? 0 : e.deltaY) / v.zoom };
    }
  };

  // ------------------------------------------------------------ tool details

  const duplicateOnWork = () => {
    const w = working.value;
    if (!w) return;
    const tl = timelineOf(w);
    const next: Sel[] = [];
    const base = (drag.current as any)?.base as Map<string, M> | undefined;
    for (const layer of tl.layers) {
      const e = editList(layer);
      if (!e) continue;
      for (const s of sel.value.filter((x) => x.layer === layer.id)) {
        const hit = findElement(e.list, s.id);
        if (!hit) continue;
        const copy = structuredClone(hit.el) as AnimElement;
        copy.id = newId('e');
        hit.list.splice(hit.index + 1, 0, copy);
        const ns = { layer: layer.id, id: copy.id };
        next.push(ns);
        if (base) base.set(keyOf(ns), base.get(keyOf(s)) ?? IDENTITY);
      }
    }
    sel.value = next;
  };

  const eraseAt = (p: P, u: number, fillsOnly: boolean) => {
    const w = working.value;
    const d = drag.current;
    if (!w || d?.kind !== 'erase') return;
    const tl = timelineOf(w);
    const hit = hitAt(w, tl, frame.value, p[0], p[1], (toolOpts.value.brush / 2) * u);
    if (!hit || hit.el.kind !== 'shape') return;
    const list = prepareList(w, tl, hit.layer);
    const found = list ? findElement(list, hit.el.id) : null;
    if (!found || found.el.kind !== 'shape') return;
    const ph = pathAt(found.el, hit.parent, p[0], p[1], (toolOpts.value.brush / 2) * u);
    if (!ph) return;
    const path = found.el.paths[ph.index];
    // Faucet: one click takes a whole fill (or outline); otherwise the touched path goes.
    if (toolOpts.value.faucet || fillsOnly) {
      if (ph.inFill) delete path.fill;
      else delete path.stroke;
      if (!path.fill && !path.stroke) found.el.paths.splice(ph.index, 1);
    } else found.el.paths.splice(ph.index, 1);
    if (!found.el.paths.length) found.list.splice(found.index, 1);
    d.hits++;
    touched();
  };

  const anchorAt = (a: Animation, tl: AnimTimeline, p: P, u: number): Extract<Drag, { kind: 'anchor' }> | null => {
    for (const it of selectedItems(a, tl)) {
      if (it.el.kind !== 'shape') continue;
      const m = mul(it.parent, it.el.matrix ?? IDENTITY);
      const all = it.el.paths.map((x) => parsePath(x.d));
      for (let pi = 0; pi < all.length; pi++) {
        const segs = all[pi];
        for (let si = 0; si < segs.length; si++) {
          const s = segs[si];
          if (s.c === 'Z') continue;
          const near = (x: number, y: number) => {
            const q = apply(m, x, y);
            return Math.hypot(q[0] - p[0], q[1] - p[1]) < 6 * u;
          };
          if (s.c === 'C' && near(s.x1, s.y1)) return { kind: 'anchor', layer: it.layer.id, id: it.el.id, path: pi, seg: si, part: 'c1', segs: all, inv: invert(m) };
          if (s.c === 'C' && near(s.x2, s.y2)) return { kind: 'anchor', layer: it.layer.id, id: it.el.id, path: pi, seg: si, part: 'c2', segs: all, inv: invert(m) };
          if (near(s.x, s.y)) return { kind: 'anchor', layer: it.layer.id, id: it.el.id, path: pi, seg: si, part: 'p', segs: all, inv: invert(m) };
        }
      }
    }
    return null;
  };

  const moveAnchor = (d: Extract<Drag, { kind: 'anchor' }>, p: P) => {
    const w = working.value;
    if (!w) return;
    const tl = timelineOf(w);
    const layer = tl.layers.find((l) => l.id === d.layer);
    const list = layer ? prepareList(w, tl, layer) : null;
    const found = list ? findElement(list, d.id) : null;
    if (!found || found.el.kind !== 'shape') return;
    const [x, y] = apply(d.inv, p[0], p[1]);
    const segs = d.segs[d.path].map((s) => ({ ...s })) as Seg[];
    const s = segs[d.seg] as any;
    if (d.part === 'c1') {
      s.x1 = x;
      s.y1 = y;
    } else if (d.part === 'c2') {
      s.x2 = x;
      s.y2 = y;
    } else {
      const dx = x - s.x, dy = y - s.y;
      s.x = x;
      s.y = y;
      // The handles on both sides of a point move with it.
      if (s.c === 'C') {
        s.x2 += dx;
        s.y2 += dy;
      }
      const next = segs[d.seg + 1] as any;
      if (next?.c === 'C') {
        next.x1 += dx;
        next.y1 += dy;
      }
      // A closed path's first point is also where its last segment ends.
      if (s.c === 'M') {
        let j = d.seg + 1;
        while (j < segs.length && segs[j].c !== 'M' && segs[j].c !== 'Z') j++;
        const last = segs[j - 1] as any;
        if (segs[j]?.c === 'Z' && last && j - 1 !== d.seg && Math.abs(last.x - (x - dx)) < 1e-6 && Math.abs(last.y - (y - dy)) < 1e-6) {
          last.x = x;
          last.y = y;
          if (last.c === 'C') {
            last.x2 += dx;
            last.y2 += dy;
          }
        }
      }
    }
    d.segs[d.path] = segs;
    found.el.paths[d.path] = { ...found.el.paths[d.path], d: toPathData(segs) };
    touched();
  };

  const transformZone = (b: Box, p: P, u: number): { kind: 'scale'; handle: Handle } | { kind: 'rotate' } | { kind: 'skew'; edge: 't' | 'b' | 'l' | 'r' } | { kind: 'pivot' } | { kind: 'move' } | null => {
    const pv = pivotFor(b);
    if (Math.hypot(p[0] - pv[0], p[1] - pv[1]) < 6 * u) return { kind: 'pivot' };
    for (const h of HANDLES) {
      const [hx, hy] = handlePos(b, h);
      if (Math.abs(p[0] - hx) < 6 * u && Math.abs(p[1] - hy) < 6 * u) return { kind: 'scale', handle: h };
    }
    const inside = p[0] >= b.x && p[0] <= b.x + b.w && p[1] >= b.y && p[1] <= b.y + b.h;
    for (const h of ['tl', 'tr', 'br', 'bl'] as Handle[]) {
      const [hx, hy] = handlePos(b, h);
      if (!inside && Math.hypot(p[0] - hx, p[1] - hy) < 22 * u) return { kind: 'rotate' };
    }
    const near = 4 * u;
    if (p[0] > b.x && p[0] < b.x + b.w) {
      if (Math.abs(p[1] - b.y) < near) return { kind: 'skew', edge: 't' };
      if (Math.abs(p[1] - (b.y + b.h)) < near) return { kind: 'skew', edge: 'b' };
    }
    if (p[1] > b.y && p[1] < b.y + b.h) {
      if (Math.abs(p[0] - b.x) < near) return { kind: 'skew', edge: 'l' };
      if (Math.abs(p[0] - (b.x + b.w)) < near) return { kind: 'skew', edge: 'r' };
    }
    if (inside) return { kind: 'move' };
    return null;
  };

  // ------------------------------------------------------------ text

  const startText = (layer: AnimLayer, el: Extract<AnimElement, { kind: 'text' }>, parent: M, isNew: boolean) => {
    const g = geo();
    if (!g) return;
    const m = screenOf(mul(parent, el.matrix));
    const s = Math.hypot(m[0], m[1]);
    const box = textBox(el);
    setEditText({
      layer: layer.id, id: el.id, value: el.text, left: m[4], top: m[5], width: Math.max(160, (el.w || box.w) * s + 24),
      font: fontOf({ ...el, size: el.size * s }), color: el.color, align: el.align, lh: (el.lineHeight ?? 1.2) * el.size * s, isNew,
    });
    if (isNew) pendingText.current = el;
    sel.value = [{ layer: layer.id, id: el.id }];
    layerId.value = layer.id;
  };
  const pendingText = useRef<AnimElement | null>(null);

  const finishText = (value: string) => {
    const t = editText;
    setEditText(null);
    if (!t) return;
    const fresh = pendingText.current;
    pendingText.current = null;
    if (t.isNew) {
      if (!value.trim() || !fresh) {
        sel.value = [];
        return;
      }
      addElements([{ ...(fresh as Extract<AnimElement, { kind: 'text' }>), text: value }]);
      return;
    }
    change((a, tl) => {
      const layer = tl.layers.find((l) => l.id === t.layer);
      const list = layer ? prepareList(a, tl, layer) : null;
      const found = list ? findElement(list, t.id) : null;
      if (!found || found.el.kind !== 'text') return;
      if (!value.trim()) found.list.splice(found.index, 1);
      else found.el.text = value;
    });
  };

  // ------------------------------------------------------------ dropping from the library

  const onDrop = (e: DragEvent) => {
    const a = currentAnim();
    if (!a) return;
    e.preventDefault();
    const sym = e.dataTransfer?.getData('application/x-oex-symbol');
    const asset = e.dataTransfer?.getData('application/x-oex-asset');
    const p = toList(toTimeline(e));
    if (sym) {
      const s = symbolOf(a, sym) ?? a.library.find((x) => x.id === sym);
      const lv = symbolLevel();
      if (!s) return;
      if (lv && wouldNest(a, lv.symbol, s.id)) return flash('A symbol cannot hold itself');
      const el: AnimElement = { id: newId('e'), kind: 'instance', symbol: s.id, matrix: [1, 0, 0, 1, Math.round(p[0]), Math.round(p[1])], alpha: 1, ...(s.kind === 'graphic' ? { loop: 'loop' as const } : {}) };
      addElements([el]);
    } else if (asset) {
      const as = doc.value?.assets[asset];
      if (!as) return;
      const place = (w: number, h: number) => addElements([{ id: newId('e'), kind: 'bitmap', asset, matrix: [1, 0, 0, 1, Math.round(p[0] - w / 2), Math.round(p[1] - h / 2)], w, h }]);
      if (as.width && as.height) place(as.width, as.height);
      else {
        const img = new Image();
        img.onload = () => place(img.naturalWidth, img.naturalHeight);
        img.src = assetUrl(as);
      }
    }
  };

  const layer = currentLayer();
  const lockedNote = layer?.kind === 'camera'
    ? 'Camera layer: drag the stage to move the camera; zoom and turn it below or in Properties'
    : layer && (layer.locked || !layer.visible) && ['pen', 'text', 'line', 'rect', 'oval', 'star', 'pencil', 'brush'].includes(tool.value) ? 'The current layer is locked or hidden' : '';
  const camLayer = currentAnim()?.timeline.layers.find((l) => l.kind === 'camera');
  return (
    <div class="an-stage" ref={wrap} style={{ cursor }} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <canvas
        ref={cv}
        style={{ width: `${size.w}px`, height: `${size.h}px` }}
        onPointerDown={onDown as any}
        onPointerMove={onMove as any}
        onPointerUp={onUp as any}
        onPointerCancel={() => {
          drag.current = null;
          cancelWork();
          schedule();
        }}
        onDblClick={onDouble as any}
        onWheel={onWheel as any}
        onContextMenu={(e) => e.preventDefault()}
      />
      {editText && (
        <textarea
          class="an-textedit"
          ref={(el) => {
            if (el && document.activeElement !== el) el.focus();
          }}
          value={editText.value}
          style={{ left: `${editText.left}px`, top: `${editText.top}px`, width: `${editText.width}px`, font: editText.font, color: editText.color, textAlign: editText.align as any, lineHeight: `${editText.lh}px` }}
          onInput={(e) => setEditText({ ...editText, value: (e.target as HTMLTextAreaElement).value })}
          onBlur={(e) => finishText((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) (e.target as HTMLTextAreaElement).blur();
          }}
        />
      )}
      {(note || lockedNote) && <div class="an-note">{note || lockedNote}</div>}
      {camLayer && !symbolLevel() && <CameraBar current={layer?.kind === 'camera'} />}
    </div>
  );
}

/** The camera's controls under the stage: zoom and turn the camera at the playhead's keyframe. */
function CameraBar(p: { current: boolean }) {
  const a = currentAnim();
  const cam = a?.timeline.layers.find((l) => l.kind === 'camera');
  if (!a || !cam) return null;
  const k = keyAtFrame(cam, frame.value);
  const c = k ? keyCamera(cam, cam.keyframes.indexOf(k), a.width, a.height) : null;
  const set = (patch: Partial<AnimCamera>, key: string) => {
    if (!k || !c) return;
    const at = frame.value;
    // Changes go to the camera layer's keyframe at the playhead (the camera layer becomes current).
    layerId.value = cam.id;
    frame.value = at;
    changeKeyframe((kk) => void (kk.camera = { ...c, ...patch }), key);
  };
  return (
    <div class="an-cambar">
      <button class={`small ${camView.value ? 'active' : ''}`} title="See the stage through the camera" onClick={() => (camView.value = !camView.value)}>🎥 {camView.value ? 'Camera view' : 'Stage view'}</button>
      {p.current && c && (
        <span class="row">
          <label class="small muted">Zoom</label>
          <input type="range" min={-230} max={230} value={Math.round(Math.log(c.zoom) * 100)} onInput={(e) => set({ zoom: Math.exp(Number(e.currentTarget.value) / 100) }, 'cam-zoom')} />
          <span class="small an-cam-num">{Math.round(c.zoom * 100)}%</span>
          <label class="small muted">Turn</label>
          <input type="range" min={-180} max={180} value={Math.round(c.rotation)} onInput={(e) => set({ rotation: Number(e.currentTarget.value) }, 'cam-rot')} />
          <span class="small an-cam-num">{Math.round(c.rotation)}°</span>
          <button class="small" title="Back to the whole stage, unturned" onClick={() => set({ x: a.width / 2, y: a.height / 2, zoom: 1, rotation: 0 }, '')}>Reset</button>
        </span>
      )}
    </div>
  );
}

/** A bone: a narrow diamond from its head (round) to its tail. */
function drawBone(ctx: CanvasRenderingContext2D, hx: number, hy: number, tx: number, ty: number, u: number, color: string) {
  const len = Math.hypot(tx - hx, ty - hy);
  if (len < 1e-6) return;
  const ux = (tx - hx) / len, uy = (ty - hy) / len;
  const w = Math.min(len * 0.12, 9 * u);
  const mx = hx + ux * Math.min(len * 0.18, 14 * u), my = hy + uy * Math.min(len * 0.18, 14 * u);
  ctx.save();
  ctx.globalAlpha = 0.85;
  ctx.fillStyle = color;
  ctx.strokeStyle = '#0d1117';
  ctx.lineWidth = u;
  ctx.beginPath();
  ctx.moveTo(hx, hy);
  ctx.lineTo(mx - uy * w, my + ux * w);
  ctx.lineTo(tx, ty);
  ctx.lineTo(mx + uy * w, my - ux * w);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(hx, hy, Math.max(2.5 * u, w * 0.6), 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function handlePos(b: Box, h: Handle): P {
  const x = h.includes('l') ? b.x : h.includes('r') ? b.x + b.w : b.x + b.w / 2;
  const y = h.includes('t') ? b.y : h.includes('b') ? b.y + b.h : b.y + b.h / 2;
  return [x, y];
}

function opposite(b: Box, h: Handle): P {
  const map: Record<Handle, Handle> = { tl: 'br', t: 'b', tr: 'bl', r: 'l', br: 'tl', b: 't', bl: 'tr', l: 'r' };
  return handlePos(b, map[h]);
}

function cursorFor(t: string): string {
  switch (t) {
    case 'hand': return 'grab';
    case 'zoom': return 'zoom-in';
    case 'text': return 'text';
    case 'select': case 'transform': case 'subselect': return 'default';
    default: return 'crosshair';
  }
}

function zoneCursor(z: { kind: string; handle?: Handle; edge?: string }): string {
  switch (z.kind) {
    case 'scale': return z.handle === 'tl' || z.handle === 'br' ? 'nwse-resize' : z.handle === 'tr' || z.handle === 'bl' ? 'nesw-resize' : z.handle === 't' || z.handle === 'b' ? 'ns-resize' : 'ew-resize';
    case 'rotate': return 'alias';
    case 'skew': return z.edge === 't' || z.edge === 'b' ? 'col-resize' : 'row-resize';
    case 'pivot': return 'crosshair';
    case 'move': return 'move';
  }
  return 'default';
}
