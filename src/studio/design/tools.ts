// The toolbox's tools: what pressing, dragging and releasing on the drawing does with each, and what they
// draw over it while they work (handles, nodes, rubber bands, previews).

import { signal } from '@preact/signals';
import { newId } from '../../shared/model';
import type { DColor, DFill, DObj, DPage, DPath, DText, Mat, DEffect, DLayer } from '../../shared/design';
import { findObj, ownerOf, makeObj, parasOf, defaultOutline, rgb, BLACK } from '../../shared/design';
import { BASIC_SHAPES, ap, inv, mul, rotate, scale, skew, translate, transformD, shapeD } from '../../design/shapes';
import { toSubs, fromSubs, moveNode, moveHandle, nearestOnSub, addNode, deleteNode, segment, pointOn, type Sub } from '../../design/nodes';
import * as ops from '../../design/paperops';
import { bsplineD, mediaShape } from '../../design/strokes';
import { effectBox, envelopeBow, warp } from '../../design/effects';
import { path2d, pageBox, unionBoxes, type Box } from '../../design/render';
import { toPathData, type Seg } from '../../engine/anim/geom';
import { change, sel, page, design, tool, toolOpts, view, layer, nodeSel, status, env, pageMatrix, defaults, type Tool } from './state';
import { vt, toPage, toScreen, objectAt, objectsIn, boxOf, snapPoint, snapBox, snapMarks, zoomBy, zoomTo, panBy, outlineAt } from './view';
import { selectionBox, pageOutline, transform, applyPageMatrix, makeEffect, copyLook, anchorOf, editPowerClip } from './commands';
import { textEdit, startEditing, stopEditing, clickAt, dragTo, overText } from './textedit';

export interface Ptr { x: number; y: number; sx: number; sy: number; shift: boolean; ctrl: boolean; alt: boolean; button: number; detail: number }
export interface ToolImpl {
  cursor?: (p: Ptr | null) => string;
  down?(p: Ptr): void;
  move?(p: Ptr, pressed: boolean): void;
  up?(p: Ptr): void;
  dbl?(p: Ptr): void;
  key?(e: KeyboardEvent): boolean;
  overlay?(g: CanvasRenderingContext2D): void;
  cancel?(): void;
  hint?: string;
}

export const overlayRev = signal(0);
const redraw = () => overlayRev.value++;

const ACCENT = '#58a6ff', HANDLE = '#ffffff', WIRE = '#58a6ff';
const IDT: Mat = [1, 0, 0, 1, 0, 0];

// ---------------------------------------------------------------- drawing helpers (screen space)

function S(x: number, y: number) {
  return toScreen(x, y);
}
function strokePage(g: CanvasRenderingContext2D, d: string | Path2D, m: Mat = IDT, color = WIRE, dash: number[] = []) {
  const t = vt.value;
  g.save();
  g.transform(t.s, 0, 0, t.s, t.ox, t.oy);
  g.transform(...(m as [number, number, number, number, number, number]));
  const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
  g.lineWidth = 1 / (t.s * k);
  g.setLineDash(dash.map((v) => v / (t.s * k)));
  g.strokeStyle = color;
  g.stroke(typeof d === 'string' ? path2d(d) : d);
  g.restore();
}
function square(g: CanvasRenderingContext2D, x: number, y: number, r = 3.5, fill = HANDLE, stroke = '#0d1117') {
  g.fillStyle = fill;
  g.strokeStyle = stroke;
  g.lineWidth = 1;
  g.fillRect(Math.round(x - r) + 0.5, Math.round(y - r) + 0.5, r * 2, r * 2);
  g.strokeRect(Math.round(x - r) + 0.5, Math.round(y - r) + 0.5, r * 2, r * 2);
}
function dot(g: CanvasRenderingContext2D, x: number, y: number, r = 3.5, fill = HANDLE, stroke = '#0d1117') {
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fillStyle = fill;
  g.fill();
  g.strokeStyle = stroke;
  g.lineWidth = 1;
  g.stroke();
}
function rectScreen(g: CanvasRenderingContext2D, b: Box, color = ACCENT, dash = [4, 3]) {
  const [x0, y0] = S(b.x, b.y), [x1, y1] = S(b.x + b.w, b.y + b.h);
  g.save();
  g.strokeStyle = color;
  g.setLineDash(dash);
  g.lineWidth = 1;
  g.strokeRect(Math.round(Math.min(x0, x1)) + 0.5, Math.round(Math.min(y0, y1)) + 0.5, Math.round(Math.abs(x1 - x0)), Math.round(Math.abs(y1 - y0)));
  g.restore();
}
function boxFrom(a: [number, number], b: [number, number]): Box {
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) };
}

/** A drag box as drawing tools take it: Ctrl makes it square, Shift draws from the centre. */
function dragBox(a: [number, number], b: [number, number], p: Ptr): Box {
  let dx = b[0] - a[0], dy = b[1] - a[1];
  if (p.ctrl) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * m;
    dy = Math.sign(dy || 1) * m;
  }
  if (p.shift) return { x: a[0] - Math.abs(dx), y: a[1] - Math.abs(dy), w: Math.abs(dx) * 2, h: Math.abs(dy) * 2 };
  return boxFrom(a, [a[0] + dx, a[1] + dy]);
}

const moved = (a: { sx: number; sy: number }, b: { sx: number; sy: number }, px = 3) => Math.hypot(a.sx - b.sx, a.sy - b.sy) > px;

// ---------------------------------------------------------------- adding objects

function liveLayer(p: DPage): DLayer {
  const id = layer.value?.id;
  return p.layers.find((l) => l.id === id) ?? p.layers.find((l) => !l.locked) ?? p.layers[0];
}

export function addObject(o: DObj, select = true) {
  change((_d, p) => void liveLayer(p).objects.push(o));
  if (select) sel.value = [o.id];
}

function withDefaults<T extends DObj>(o: T): T {
  const df = defaults.value;
  if (o.type === 'text') o.fill = structuredClone(df.textFill);
  else if (o.type !== 'image' && o.type !== 'barcode' && o.type !== 'group' && o.type !== 'clip') {
    o.fill = structuredClone(df.fill);
    o.outline = structuredClone(df.outline);
  }
  return o;
}

function pathObj(d: string, name = 'Curve'): DPath {
  return withDefaults({ id: newId('DO'), type: 'path', tf: [...IDT] as Mat, d, fill: { kind: 'none' }, outline: defaultOutline(), name });
}

// ---------------------------------------------------------------- pick tool

type Handle = 'tl' | 't' | 'tr' | 'r' | 'br' | 'b' | 'bl' | 'l' | 'c';
export const rotateMode = signal(false);
let rotCentre: [number, number] | null = null;
let lastSelKey = '';

interface PickDrag {
  kind: 'move' | 'marquee' | 'scale' | 'rotate' | 'skew' | 'centre' | 'guide' | 'click';
  start: Ptr;
  box: Box;
  handle?: Handle;
  m: Mat;
  copy: boolean;
  outlines: { d: string }[];
  guide?: { where: 'page' | 'doc'; index: number; axis: 'x' | 'y'; at: number };
  clicked?: string;
  wasSelected?: boolean;
  last?: Ptr;
}
let pd: PickDrag | null = null;

function handlesOf(b: Box): [Handle, number, number][] {
  const [x0, y0] = S(b.x, b.y), [x1, y1] = S(b.x + b.w, b.y + b.h);
  const o = 6, mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
  return [['tl', x0 - o, y0 - o], ['t', mx, y0 - o], ['tr', x1 + o, y0 - o], ['r', x1 + o, my], ['br', x1 + o, y1 + o], ['b', mx, y1 + o], ['bl', x0 - o, y1 + o], ['l', x0 - o, my]];
}

function centreOf(b: Box): [number, number] {
  return rotCentre ?? [b.x + b.w / 2, b.y + b.h / 2];
}

function handleAt(p: Ptr): Handle | null {
  const b = selectionBox();
  if (!b || !sel.value.length) return null;
  if (rotateMode.value) {
    const [cx, cy] = S(...centreOf(b));
    if (Math.hypot(p.sx - cx, p.sy - cy) < 7) return 'c';
  }
  for (const [h, x, y] of handlesOf(b)) if (Math.abs(p.sx - x) < 7 && Math.abs(p.sy - y) < 7) return h;
  return null;
}

function guideAt(p: Ptr): PickDrag['guide'] | null {
  const pg = page.value, d = design.value;
  if (!pg || !d) return null;
  const lists: ['page' | 'doc', typeof d.guides][] = [['page', pg.guides ?? []], ['doc', d.guides]];
  for (const [where, list] of lists) {
    for (let i = 0; i < list.length; i++) {
      const g = list[i];
      if (g.locked) continue;
      const [sx, sy] = S(g.axis === 'x' ? g.at : 0, g.axis === 'y' ? g.at : 0);
      if ((g.axis === 'x' && Math.abs(p.sx - sx) < 4) || (g.axis === 'y' && Math.abs(p.sy - sy) < 4)) return { where, index: i, axis: g.axis, at: g.at };
    }
  }
  return null;
}

function selKey() {
  return sel.value.join(',');
}
function checkSel() {
  const k = selKey();
  if (k !== lastSelKey) {
    lastSelKey = k;
    rotateMode.value = false;
    rotCentre = null;
  }
}

function outlinesOfSelection(): { d: string }[] {
  const p = page.value, d = design.value;
  if (!p || !d) return [];
  return sel.value.map((id) => ({ d: pageOutline(p, d, id) || boxD(boxOf(findObj(p, id)!.obj, findObj(p, id)!.parents)) }));
}
const boxD = (b: Box) => `M${b.x} ${b.y}H${b.x + b.w}V${b.y + b.h}H${b.x}Z`;

const pick: ToolImpl = {
  hint: 'Click to select, Shift+click to add, drag to move (right-click while dragging leaves a copy); click a selected object again to rotate and skew',
  cursor: (p) => {
    if (!p) return 'default';
    const h = handleAt(p);
    if (h) return h === 'c' ? 'move' : rotateMode.value ? (h.length === 2 ? 'alias' : h === 't' || h === 'b' ? 'ew-resize' : 'ns-resize') : ({ tl: 'nwse-resize', br: 'nwse-resize', tr: 'nesw-resize', bl: 'nesw-resize', t: 'ns-resize', b: 'ns-resize', l: 'ew-resize', r: 'ew-resize' } as Record<string, string>)[h];
    const g = guideAt(p);
    if (g) return g.axis === 'x' ? 'col-resize' : 'row-resize';
    return 'default';
  },
  down(p) {
    checkSel();
    if (textEdit.value) stopEditing();
    const b = selectionBox() ?? { x: 0, y: 0, w: 0, h: 0 };
    const h = handleAt(p);
    if (h) {
      const kind = h === 'c' ? 'centre' : rotateMode.value ? (h.length === 2 ? 'rotate' : 'skew') : 'scale';
      pd = { kind, start: p, box: b, handle: h, m: [...IDT] as Mat, copy: false, outlines: outlinesOfSelection() };
      return;
    }
    const g = guideAt(p);
    if (g) {
      pd = { kind: 'guide', start: p, box: b, m: [...IDT] as Mat, copy: false, outlines: [], guide: g };
      return;
    }
    const hit = objectAt(p.x, p.y, p.ctrl);
    if (hit) {
      const id = hit.obj.id;
      const was = sel.value.includes(id);
      if (p.shift) sel.value = was ? sel.value.filter((x) => x !== id) : [...sel.value, id];
      else if (!was) sel.value = [id];
      checkSel();
      if (p.shift && was) {
        pd = null;
        return;
      }
      pd = { kind: 'click', start: p, box: selectionBox() ?? b, m: [...IDT] as Mat, copy: false, outlines: [], clicked: id, wasSelected: was };
      return;
    }
    if (!p.shift) sel.value = [];
    checkSel();
    pd = { kind: 'marquee', start: p, box: b, m: [...IDT] as Mat, copy: false, outlines: [] };
  },
  move(p, pressed) {
    if (!pressed || !pd) return;
    pd.last = p;
    const st = pd.start;
    if (pd.kind === 'click') {
      if (!moved(st, p)) return;
      pd.kind = 'move';
      pd.outlines = outlinesOfSelection();
    }
    if (p.button === 2) pd.copy = true;
    switch (pd.kind) {
      case 'move': {
        let dx = p.x - st.x, dy = p.y - st.y;
        if (p.ctrl) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
        [dx, dy] = snapBox(pd.box, dx, dy, new Set(sel.value));
        if (p.ctrl) Math.abs(p.x - st.x) > Math.abs(p.y - st.y) ? (dy = 0) : (dx = 0);
        pd.m = translate(dx, dy);
        status.value = `Move: ${fmtD(dx)}, ${fmtD(dy)}${pd.copy ? ' (a copy)' : ''}`;
        break;
      }
      case 'scale': {
        const b = pd.box, h = pd.handle!;
        const opp: Record<string, string> = { tl: 'br', t: 'b', tr: 'bl', r: 'l', br: 'tl', b: 't', bl: 'tr', l: 'r' };
        const [ax, ay] = p.shift ? [b.x + b.w / 2, b.y + b.h / 2] : anchorOf(b, opp[h]);
        const [hx, hy] = anchorOf(b, h);
        const [cx, cy] = snapPoint(p.x, p.y);
        let sx = h.includes('l') || h.includes('r') ? (cx - ax) / (hx - ax || 1) : 1;
        let sy = h.startsWith('t') || h.startsWith('b') ? (cy - ay) / (hy - ay || 1) : 1;
        if (h.length === 2 && !p.alt) {
          const s = Math.abs(sx) > Math.abs(sy) ? sx : sy;
          sx = Math.sign(sx || 1) * Math.abs(s);
          sy = Math.sign(sy || 1) * Math.abs(s);
          if (Math.sign(sx) !== Math.sign(sy)) sy = sx;
        }
        if (p.ctrl) {
          sx = Math.sign(sx) * Math.max(1, Math.round(Math.abs(sx)));
          sy = Math.sign(sy) * Math.max(1, Math.round(Math.abs(sy)));
        }
        pd.m = scale(sx, sy, ax, ay);
        status.value = `Scale: ${(sx * 100).toFixed(1)}% × ${(sy * 100).toFixed(1)}%`;
        break;
      }
      case 'rotate': {
        const [cx, cy] = centreOf(pd.box);
        let a = ((Math.atan2(p.y - cy, p.x - cx) - Math.atan2(st.y - cy, st.x - cx)) * 180) / Math.PI;
        if (p.ctrl) a = Math.round(a / 15) * 15;
        pd.m = rotate(a, cx, cy);
        status.value = `Rotate: ${(((a % 360) + 540) % 360 - 180).toFixed(1)}°`;
        break;
      }
      case 'skew': {
        const [cx, cy] = centreOf(pd.box);
        const h = pd.handle!;
        const [hx, hy] = anchorOf(pd.box, h);
        if (h === 't' || h === 'b') {
          let deg = (Math.atan((p.x - st.x) / (hy - cy || 1)) * 180) / Math.PI;
          if (p.ctrl) deg = Math.round(deg / 15) * 15;
          pd.m = skew(deg, 0, cx, cy);
          status.value = `Skew: ${deg.toFixed(1)}°`;
        } else {
          let deg = (Math.atan((p.y - st.y) / (hx - cx || 1)) * 180) / Math.PI;
          if (p.ctrl) deg = Math.round(deg / 15) * 15;
          pd.m = skew(0, deg, cx, cy);
          status.value = `Skew: ${deg.toFixed(1)}°`;
        }
        break;
      }
      case 'centre':
        rotCentre = snapPoint(p.x, p.y);
        break;
      case 'guide': {
        const g = pd.guide!;
        const [x, y] = snapPoint(p.x, p.y);
        g.at = g.axis === 'x' ? x : y;
        break;
      }
    }
    redraw();
  },
  up(p) {
    const d = pd;
    pd = null;
    snapMarks.value = [];
    if (!d) return;
    if (d.kind === 'click') {
      // A second click on a selected object switches between sizing and rotating handles.
      if (d.wasSelected && !p.shift && sel.value.length) rotateMode.value = !rotateMode.value;
      if (!d.wasSelected) rotateMode.value = false;
      redraw();
      return;
    }
    if (d.kind === 'marquee') {
      if (moved(d.start, p)) {
        const ids = objectsIn(boxFrom([d.start.x, d.start.y], [p.x, p.y]), p.alt);
        sel.value = p.shift ? [...new Set([...sel.value, ...ids])] : ids;
      }
      checkSel();
      redraw();
      return;
    }
    if (d.kind === 'guide') {
      const g = d.guide!;
      const off = p.sx < 0 || p.sy < 0;
      change((dd, pp) => {
        const list = g.where === 'page' ? (pp.guides ??= []) : dd.guides;
        if (off) list.splice(g.index, 1);
        else list[g.index] = { ...list[g.index], at: g.at };
      });
      return;
    }
    if (d.kind === 'centre') {
      redraw();
      return;
    }
    if (d.kind === 'move' || d.kind === 'scale' || d.kind === 'rotate' || d.kind === 'skew') {
      transform(d.m, d.copy ? 1 : 0);
      status.value = '';
    }
    redraw();
  },
  dbl(p) {
    const hit = objectAt(p.x, p.y, p.ctrl);
    if (!hit) return;
    if (hit.obj.type === 'text') {
      tool.value = 'text';
      startEditing(hit.obj.id, [p.x, p.y]);
    } else if (hit.obj.type === 'path' || hit.obj.type === 'rect' || hit.obj.type === 'ellipse' || hit.obj.type === 'polygon') {
      sel.value = [hit.obj.id];
      tool.value = 'shape';
    } else if (hit.obj.type === 'clip') editPowerClip(hit.obj.id);
  },
  key(e) {
    if (pd && (e.key === '+' || e.key === '=')) {
      pd.copy = true;
      redraw();
      return true;
    }
    if (e.key === 'Escape' && pd) {
      pd = null;
      redraw();
      return true;
    }
    return false;
  },
  overlay(g) {
    if (pd && (pd.kind === 'move' || pd.kind === 'scale' || pd.kind === 'rotate' || pd.kind === 'skew')) {
      for (const o of pd.outlines) strokePage(g, o.d, pd.m, WIRE);
    }
    if (pd?.kind === 'marquee' && pd.last) rectScreen(g, boxFrom([pd.start.x, pd.start.y], [pd.last.x, pd.last.y]));
    if (pd?.kind === 'guide') {
      const gd = pd.guide!;
      const t = vt.value;
      g.save();
      g.strokeStyle = ACCENT;
      g.setLineDash([5, 3]);
      g.beginPath();
      if (gd.axis === 'x') {
        const [x] = S(gd.at, 0);
        g.moveTo(Math.round(x) + 0.5, 0);
        g.lineTo(Math.round(x) + 0.5, t.h);
      } else {
        const [, y] = S(0, gd.at);
        g.moveTo(0, Math.round(y) + 0.5);
        g.lineTo(t.w, Math.round(y) + 0.5);
      }
      g.stroke();
      g.restore();
    }
    selectionOverlay(g);
  },
};

export function selectionOverlay(g: CanvasRenderingContext2D) {
  checkSel();
  const b = selectionBox();
  if (!b || !sel.value.length) return;
  const p = page.value!;
  // Outlines of each selected object (thin), the box handles.
  if (sel.value.length > 1) for (const id of sel.value) {
    const f = findObj(p, id);
    if (f) rectScreen(g, boxOf(f.obj, f.parents), 'rgba(88,166,255,0.6)', [2, 2]);
  }
  if (rotateMode.value) {
    for (const [h, x, y] of handlesOf(b)) {
      g.save();
      g.strokeStyle = '#0d1117';
      g.fillStyle = HANDLE;
      g.lineWidth = 1;
      g.beginPath();
      if (h.length === 2) {
        g.arc(x, y, 5, 0, Math.PI * 1.5);
      } else if (h === 't' || h === 'b') {
        g.moveTo(x - 7, y);
        g.lineTo(x + 7, y);
        g.moveTo(x - 4, y - 3);
        g.lineTo(x - 7, y);
        g.lineTo(x - 4, y + 3);
        g.moveTo(x + 4, y - 3);
        g.lineTo(x + 7, y);
        g.lineTo(x + 4, y + 3);
      } else {
        g.moveTo(x, y - 7);
        g.lineTo(x, y + 7);
        g.moveTo(x - 3, y - 4);
        g.lineTo(x, y - 7);
        g.lineTo(x + 3, y - 4);
        g.moveTo(x - 3, y + 4);
        g.lineTo(x, y + 7);
        g.lineTo(x + 3, y + 4);
      }
      g.lineWidth = 3;
      g.strokeStyle = '#0d1117';
      g.stroke();
      g.lineWidth = 1.5;
      g.strokeStyle = HANDLE;
      g.stroke();
      g.restore();
    }
    const [cx, cy] = S(...centreOf(b));
    dot(g, cx, cy, 5, 'rgba(0,0,0,0)', ACCENT);
    dot(g, cx, cy, 1.5, ACCENT, ACCENT);
  } else {
    for (const [, x, y] of handlesOf(b)) square(g, x, y);
    const [cx, cy] = S(b.x + b.w / 2, b.y + b.h / 2);
    g.save();
    g.strokeStyle = '#0d1117';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(cx - 3, cy - 3);
    g.lineTo(cx + 3, cy + 3);
    g.moveTo(cx + 3, cy - 3);
    g.lineTo(cx - 3, cy + 3);
    g.stroke();
    g.restore();
  }
}

function fmtD(pt: number) {
  const d = design.value;
  if (!d) return pt.toFixed(1);
  const k = { mm: 72 / 25.4, cm: 720 / 25.4, in: 72, pt: 1, px: 0.75, pc: 12 }[d.unit];
  return `${(pt / k).toFixed(d.unit === 'in' ? 3 : 2)} ${d.unit}`;
}

// ---------------------------------------------------------------- shape tool (nodes)

interface ShapeDrag {
  kind: 'node' | 'handle' | 'curve' | 'marquee' | 'param';
  start: Ptr;
  last: Ptr;
  key?: string;
  which?: 'hin' | 'hout';
  seg?: { si: number; i: number; t: number };
  work: Sub[];
  orig: Sub[];
  param?: string;
}
let sd: ShapeDrag | null = null;

function editTarget(): { o: DObj; m: Mat } | null {
  const p = page.value;
  if (!p || sel.value.length !== 1) return null;
  const f = findObj(p, sel.value[0]);
  if (!f) return null;
  return { o: f.obj, m: pageMatrix(p, f.obj.id) };
}

function subsOf(o: DObj): Sub[] | null {
  return o.type === 'path' ? toSubs(o.d) : null;
}

const nk = (si: number, ni: number) => `${si}:${ni}`;

function nodeAtScreen(subs: Sub[], m: Mat, p: Ptr): string | null {
  for (let si = 0; si < subs.length; si++) for (let ni = 0; ni < subs[si].nodes.length; ni++) {
    const [x, y] = S(...ap(m, ...subs[si].nodes[ni].p));
    if (Math.abs(x - p.sx) < 6 && Math.abs(y - p.sy) < 6) return nk(si, ni);
  }
  return null;
}

function handleAtScreen(subs: Sub[], m: Mat, p: Ptr): { key: string; which: 'hin' | 'hout' } | null {
  for (const key of nodeSel.value) {
    const [si, ni] = key.split(':').map(Number);
    const n = subs[si]?.nodes[ni];
    if (!n) continue;
    for (const which of ['hin', 'hout'] as const) {
      const h = n[which];
      if (!h) continue;
      const [x, y] = S(...ap(m, ...h));
      if (Math.hypot(x - p.sx, y - p.sy) < 6) return { key, which };
    }
  }
  return null;
}

function segmentAt(subs: Sub[], m: Mat, p: Ptr): { si: number; i: number; t: number } | null {
  const [lx, ly] = ap(inv(m), p.x, p.y);
  let best: { si: number; i: number; t: number; d: number } | null = null;
  subs.forEach((s, si) => {
    const h = nearestOnSub(s, lx, ly);
    if (!h) return;
    const [px, py] = S(...ap(m, ...h.p));
    const d = Math.hypot(px - p.sx, py - p.sy);
    if (d < 6 && (!best || d < best.d)) best = { si, i: h.seg, t: h.t, d };
  });
  return best;
}

/** Parameter handles of shapes the shape tool can edit without converting them (corners, pie angles, star points). */
function paramHandles(o: DObj, m: Mat): { key: string; x: number; y: number }[] {
  if (o.type === 'rect') {
    const r = o.corners ?? [0, 0, 0, 0];
    const w = o.w, h = o.h;
    return [
      { key: 'c0', x: Math.min(r[0], w / 2), y: 0 }, { key: 'c1', x: w - Math.min(r[1], w / 2), y: 0 },
      { key: 'c2', x: w, y: h - Math.min(r[2], h / 2) }, { key: 'c3', x: 0, y: h - Math.min(r[3], h / 2) },
    ].map((q) => ({ key: q.key, ...pt(ap(m, q.x, q.y)) }));
  }
  if (o.type === 'ellipse') {
    const at = (deg: number) => ap(m, o.w / 2 + (o.w / 2) * Math.cos((deg * Math.PI) / 180), o.h / 2 + (o.h / 2) * Math.sin((deg * Math.PI) / 180));
    if ((o.mode ?? 'ellipse') === 'ellipse') return [{ key: 'start', ...pt(at(-90)) }];
    return [{ key: 'start', ...pt(at(o.start ?? 0)) }, { key: 'end', ...pt(at(o.end ?? 270)) }];
  }
  if (o.type === 'effect' && (o.effect.kind === 'envelope' || o.effect.kind === 'perspective')) {
    const b = effectBox(o);
    if (!b) return [];
    const fx = o.effect;
    const at = (u: number, v: number) => pt(ap(m, ...warp(fx, b.x + u * b.w, b.y + v * b.h, b)));
    if (fx.kind === 'perspective') return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v], i) => ({ key: `p${i}`, ...at(u, v) }));
    const k = fx.mode === 'double-arc' ? 0.25 : 0.5;
    return [{ key: 'eT', ...at(k, 0) }, { key: 'eB', ...at(k, 1) }, { key: 'eL', ...at(0, k) }, { key: 'eR', ...at(1, k) }];
  }
  if (o.type === 'polygon' && !o.complex) {
    const n = Math.max(3, Math.round(o.points));
    const inner = Math.cos(Math.PI / n) * (1 - (o.sharpness ?? 0));
    const a = -Math.PI / 2 + Math.PI / n;
    return [{ key: 'inner', ...pt(ap(m, o.w / 2 + (o.w / 2) * inner * Math.cos(a), o.h / 2 + (o.h / 2) * inner * Math.sin(a))) }];
  }
  return [];
}
const pt = (q: [number, number]) => ({ x: q[0], y: q[1] });

/** The Inkscape-style weights that let a dragged point of a curve follow the pointer. */
function dragCurve(s: Sub, i: number, t: number, dx: number, dy: number) {
  const a = s.nodes[i], b = s.nodes[(i + 1) % s.nodes.length];
  if (!a.hout) a.hout = [a.p[0] + (b.p[0] - a.p[0]) / 3, a.p[1] + (b.p[1] - a.p[1]) / 3];
  if (!b.hin) b.hin = [a.p[0] + ((b.p[0] - a.p[0]) * 2) / 3, a.p[1] + ((b.p[1] - a.p[1]) * 2) / 3];
  t = Math.max(0.02, Math.min(0.98, t));
  let w: number;
  if (t <= 1 / 6) w = 0;
  else if (t <= 0.5) w = Math.pow((6 * t - 1) / 2, 3) / 2;
  else if (t <= 5 / 6) w = (1 - Math.pow((6 * (1 - t) - 1) / 2, 3)) / 2 + 0.5;
  else w = 1;
  const k0 = (1 - w) / (3 * t * (1 - t) * (1 - t)), k1 = w / (3 * t * t * (1 - t));
  a.hout = [a.hout[0] + k0 * dx, a.hout[1] + k0 * dy];
  b.hin = [b.hin[0] + k1 * dx, b.hin[1] + k1 * dy];
  if (a.type !== 'cusp' && a.hin) moveHandle(a, 'hout', a.hout);
  if (b.type !== 'cusp' && b.hout) moveHandle(b, 'hin', b.hin);
}

function commitSubs(id: string, subs: Sub[]) {
  const d = fromSubs(subs);
  change((_d, p) => {
    const f = findObj(p, id);
    if (f && f.obj.type === 'path') f.obj.d = d;
  });
}

/** Node edits the property bar and keys run on the selected nodes. */
export function editNodes(fn: (subs: Sub[], picked: [number, number][]) => void) {
  const t = editTarget();
  if (!t || t.o.type !== 'path') return;
  const subs = toSubs(t.o.d);
  const picked = nodeSel.value.map((k) => k.split(':').map(Number) as [number, number]).filter(([si, ni]) => subs[si]?.nodes[ni]);
  fn(subs, picked);
  commitSubs(t.o.id, subs);
}

const shape: ToolImpl = {
  hint: 'Click a node to select it, drag nodes, handles or curves; double-click a curve to add a node, a node to delete it',
  cursor: () => 'default',
  down(p) {
    const t = editTarget();
    if (t) {
      const subs = subsOf(t.o);
      if (subs) {
        const h = handleAtScreen(subs, t.m, p);
        if (h) {
          sd = { kind: 'handle', start: p, last: p, key: h.key, which: h.which, work: structuredClone(subs), orig: subs };
          return;
        }
        const n = nodeAtScreen(subs, t.m, p);
        if (n) {
          if (p.shift) nodeSel.value = nodeSel.value.includes(n) ? nodeSel.value.filter((k) => k !== n) : [...nodeSel.value, n];
          else if (!nodeSel.value.includes(n)) nodeSel.value = [n];
          sd = { kind: 'node', start: p, last: p, key: n, work: structuredClone(subs), orig: subs };
          redraw();
          return;
        }
        const seg = segmentAt(subs, t.m, p);
        if (seg) {
          sd = { kind: 'curve', start: p, last: p, seg, work: structuredClone(subs), orig: subs };
          return;
        }
      } else {
        for (const h of paramHandles(t.o, t.m)) {
          const [x, y] = S(h.x, h.y);
          if (Math.hypot(x - p.sx, y - p.sy) < 7) {
            sd = { kind: 'param', start: p, last: p, param: h.key, work: [], orig: [] };
            return;
          }
        }
      }
    }
    const hit = objectAt(p.x, p.y, true);
    if (hit && hit.obj.id !== sel.value[0]) {
      sel.value = [hit.obj.id];
      nodeSel.value = [];
      redraw();
      return;
    }
    sd = { kind: 'marquee', start: p, last: p, work: [], orig: [] };
  },
  move(p, pressed) {
    if (!pressed || !sd) return;
    const t = editTarget();
    sd.last = p;
    if (!t) return;
    const mi = inv(t.m);
    if (sd.kind === 'node' || sd.kind === 'handle' || sd.kind === 'curve') {
      sd.work = structuredClone(sd.orig);
      const [sx, sy] = snapPoint(p.x, p.y, new Set([t.o.id]));
      const [l0x, l0y] = ap(mi, sd.start.x, sd.start.y), [l1x, l1y] = ap(mi, sx, sy);
      const dx = l1x - l0x, dy = l1y - l0y;
      if (sd.kind === 'node') {
        for (const k of nodeSel.value) {
          const [si, ni] = k.split(':').map(Number);
          const n = sd.work[si]?.nodes[ni];
          if (n) moveNode(n, dx, dy);
        }
      } else if (sd.kind === 'handle') {
        const [si, ni] = sd.key!.split(':').map(Number);
        const n = sd.work[si].nodes[ni];
        const h = sd.orig[si].nodes[ni][sd.which!]!;
        moveHandle(n, sd.which!, [h[0] + dx, h[1] + dy]);
      } else {
        const sg = sd.seg!;
        dragCurve(sd.work[sg.si], sg.i, sg.t, dx, dy);
      }
    } else if (sd.kind === 'param') {
      const o = t.o;
      const [lx, ly] = ap(mi, p.x, p.y);
      change((_d, pp) => {
        const f = findObj(pp, o.id);
        if (!f) return;
        const q = f.obj;
        if (q.type === 'rect') {
          const k = Number(sd!.param!.slice(1));
          const r = Math.max(0, Math.min(Math.min(Math.abs(q.w), Math.abs(q.h)) / 2, k === 0 ? lx : k === 1 ? q.w - lx : k === 2 ? q.h - ly : q.h - ly));
          q.corners = p.ctrl ? (q.corners ?? [0, 0, 0, 0]).map((v, i) => (i === k ? r : v)) as [number, number, number, number] : [r, r, r, r];
        } else if (q.type === 'ellipse') {
          const nx = (lx - q.w / 2) / (q.w / 2 || 1), ny = (ly - q.h / 2) / (q.h / 2 || 1);
          const deg = (Math.atan2(ny, nx) * 180) / Math.PI;
          const inside = Math.hypot(nx, ny) < 1;
          if ((q.mode ?? 'ellipse') === 'ellipse') {
            q.mode = inside ? 'pie' : 'arc';
            q.start = -90;
            q.end = deg;
            sd!.param = 'end';
          } else {
            q.mode = inside ? 'pie' : 'arc';
            if (sd!.param === 'start') q.start = deg;
            else q.end = deg;
          }
        } else if (q.type === 'polygon') {
          const nx = (lx - q.w / 2) / (q.w / 2 || 1), ny = (ly - q.h / 2) / (q.h / 2 || 1);
          const n = Math.max(3, Math.round(q.points));
          q.sharpness = Math.max(0, Math.min(0.99, 1 - Math.hypot(nx, ny) / Math.cos(Math.PI / n)));
        } else if (q.type === 'effect') {
          // Envelope sides and perspective corners follow the pointer.
          const b = effectBox(q);
          const fx = q.effect;
          if (!b) return;
          const key = sd!.param!;
          if (fx.kind === 'perspective') {
            const i = Number(key.slice(1));
            fx.corners = fx.corners.map((c, j) => (j === i ? [(lx - b.x) / b.w, (ly - b.y) / b.h] : c)) as [number, number][];
          } else if (fx.kind === 'envelope') {
            const bow = envelopeBow(fx.mode, fx.mode === 'double-arc' ? 0.25 : 0.5) || 1;
            if (key === 'eT') fx.top = -(ly - b.y) / bow;
            else if (key === 'eB') fx.bottom = (ly - (b.y + b.h)) / bow;
            else if (key === 'eL') fx.left = -(lx - b.x) / bow;
            else if (key === 'eR') fx.right = (lx - (b.x + b.w)) / bow;
          }
        }
      }, `param:${o.id}`);
    }
    redraw();
  },
  up(p) {
    const d = sd;
    sd = null;
    snapMarks.value = [];
    const t = editTarget();
    if (!d) return;
    if (d.kind === 'marquee') {
      if (t && t.o.type === 'path' && moved(d.start, p)) {
        const r = boxFrom([d.start.x, d.start.y], [p.x, p.y]);
        const subs = toSubs(t.o.d);
        const keys: string[] = [];
        subs.forEach((s, si) => s.nodes.forEach((n, ni) => {
          const [x, y] = ap(t.m, ...n.p);
          if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) keys.push(nk(si, ni));
        }));
        nodeSel.value = p.shift ? [...new Set([...nodeSel.value, ...keys])] : keys;
      } else if (!moved(d.start, p) && !p.shift) {
        const hit = objectAt(p.x, p.y, true);
        if (!hit) {
          sel.value = [];
          nodeSel.value = [];
        }
      }
      redraw();
      return;
    }
    if (!t) return;
    if ((d.kind === 'node' || d.kind === 'handle' || d.kind === 'curve') && moved(d.start, p, 1)) commitSubs(t.o.id, d.work);
    redraw();
  },
  dbl(p) {
    const t = editTarget();
    if (!t || t.o.type !== 'path') return;
    const subs = toSubs(t.o.d);
    const n = nodeAtScreen(subs, t.m, p);
    if (n) {
      const [si, ni] = n.split(':').map(Number);
      deleteNode(subs, si, ni);
      nodeSel.value = [];
      commitSubs(t.o.id, subs);
      return;
    }
    const seg = segmentAt(subs, t.m, p);
    if (seg) {
      const i = addNode(subs[seg.si], seg.i, seg.t);
      nodeSel.value = [nk(seg.si, i)];
      commitSubs(t.o.id, subs);
    }
  },
  key(e) {
    const t = editTarget();
    if (!t || t.o.type !== 'path') return false;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (!nodeSel.value.length) return false;
      editNodes((subs, picked) => {
        for (const [si, ni] of [...picked].sort((a, b) => b[0] - a[0] || b[1] - a[1])) deleteNode(subs, si, ni);
      });
      nodeSel.value = [];
      return true;
    }
    if ((e.key === '+' || e.key === 'Insert') && nodeSel.value.length) {
      editNodes((subs, picked) => {
        for (const [si, ni] of [...picked].sort((a, b) => b[0] - a[0] || b[1] - a[1])) if (segment(subs[si], ni)) addNode(subs[si], ni, 0.5);
      });
      return true;
    }
    if (e.ctrlKey && e.key.toLowerCase() === 'a') {
      nodeSel.value = toSubs(t.o.d).flatMap((s, si) => s.nodes.map((_, ni) => nk(si, ni)));
      redraw();
      return true;
    }
    if (e.key.startsWith('Arrow') && nodeSel.value.length) {
      const k = (e.shiftKey ? 10 : e.ctrlKey ? 0.1 : 1) * (design.value ? { mm: 72 / 25.4, cm: 72 / 2.54 / 10, in: 7.2, pt: 1, px: 0.75, pc: 6 }[design.value.unit] : 1);
      const [dx, dy] = e.key === 'ArrowLeft' ? [-k, 0] : e.key === 'ArrowRight' ? [k, 0] : e.key === 'ArrowUp' ? [0, -k] : [0, k];
      const mi = inv(t.m);
      const [a0, b0] = ap(mi, 0, 0), [a1, b1] = ap(mi, dx, dy);
      editNodes((subs, picked) => {
        for (const [si, ni] of picked) moveNode(subs[si].nodes[ni], a1 - a0, b1 - b0);
      });
      return true;
    }
    return false;
  },
  overlay(g) {
    const t = editTarget();
    if (!t) return;
    const subs = sd && (sd.kind === 'node' || sd.kind === 'handle' || sd.kind === 'curve') ? sd.work : subsOf(t.o);
    if (subs) {
      strokePage(g, fromSubs(subs), t.m, WIRE);
      const picked = new Set(nodeSel.value);
      subs.forEach((s, si) => s.nodes.forEach((n, ni) => {
        const [x, y] = S(...ap(t.m, ...n.p));
        const on = picked.has(nk(si, ni));
        if (on) for (const which of ['hin', 'hout'] as const) {
          const h = n[which];
          if (!h) continue;
          const [hx, hy] = S(...ap(t.m, ...h));
          g.save();
          g.strokeStyle = ACCENT;
          g.setLineDash([3, 2]);
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(hx, hy);
          g.stroke();
          g.restore();
          dot(g, hx, hy, 3, ACCENT, '#0d1117');
        }
        if (n.type === 'cusp') {
          square(g, x, y, ni === 0 ? 4.5 : 3.5, on ? ACCENT : HANDLE);
        } else {
          g.save();
          g.translate(x, y);
          g.rotate(Math.PI / 4);
          square(g, 0, 0, ni === 0 ? 4.5 : 3.5, on ? ACCENT : HANDLE);
          g.restore();
        }
      }));
    } else if (t.o.type === 'effect') warpOverlay(g);
    else {
      for (const h of paramHandles(t.o, t.m)) {
        const [x, y] = S(h.x, h.y);
        square(g, x, y, 4, ACCENT);
      }
    }
    if (sd?.kind === 'marquee') rectScreen(g, boxFrom([sd.start.x, sd.start.y], [sd.last.x, sd.last.y]));
  },
};

// ---------------------------------------------------------------- box-drawn shapes

function boxTool(make: (b: Box) => DObj | null, hint: string): ToolImpl {
  let a: [number, number] | null = null, cur: Box | null = null, ptr: Ptr | null = null;
  return {
    hint,
    cursor: () => 'crosshair',
    down(p) {
      a = snapPoint(p.x, p.y);
      ptr = p;
      cur = null;
    },
    move(p, pressed) {
      if (!pressed || !a) return;
      const b = snapPoint(p.x, p.y);
      cur = dragBox(a, b, p);
      ptr = p;
      status.value = `${fmtD(cur.w)} × ${fmtD(cur.h)}`;
      redraw();
    },
    up(p) {
      snapMarks.value = [];
      if (!a || !cur || !ptr || !moved(ptr, p, 0) && cur.w < 1 && cur.h < 1) {
        a = null;
        cur = null;
        return;
      }
      const o = make(cur);
      a = null;
      cur = null;
      if (o) addObject(o);
      status.value = '';
      redraw();
    },
    overlay(g) {
      if (cur) rectScreen(g, cur, WIRE, []);
      selectionOverlay(g);
    },
    cancel() {
      a = null;
      cur = null;
    },
  };
}

const sized = (type: DObj['type'], extra: (o: any) => void = () => {}) => (b: Box): DObj | null => {
  if (b.w < 0.5 && b.h < 0.5) return null;
  const o = withDefaults(makeObj(type, b.x, b.y, Math.max(0.5, b.w), Math.max(0.5, b.h)));
  extra(o);
  return o;
};

// ---------------------------------------------------------------- three-point shapes

function threePoint(make: (a: [number, number], b: [number, number], c: [number, number]) => DObj | null, hint: string): ToolImpl {
  let a: [number, number] | null = null, b: [number, number] | null = null, c: [number, number] | null = null, phase = 0;
  const reset = () => {
    a = b = c = null;
    phase = 0;
  };
  return {
    hint,
    cursor: () => 'crosshair',
    down(p) {
      if (phase === 0) {
        a = snapPoint(p.x, p.y);
        b = a;
        phase = 1;
      } else if (phase === 2) {
        const o = make(a!, b!, snapPoint(p.x, p.y));
        reset();
        if (o) addObject(o);
      }
    },
    move(p, pressed) {
      if (phase === 1 && pressed) {
        b = snapPoint(p.x, p.y);
        if (p.ctrl) {
          const ang = Math.round(Math.atan2(b[1] - a![1], b[0] - a![0]) / (Math.PI / 12)) * (Math.PI / 12), len = Math.hypot(b[0] - a![0], b[1] - a![1]);
          b = [a![0] + Math.cos(ang) * len, a![1] + Math.sin(ang) * len];
        }
      } else if (phase === 2) c = [p.x, p.y];
      redraw();
    },
    up() {
      if (phase === 1) phase = a && b && Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.5 ? 2 : 0;
    },
    key(e) {
      if (e.key === 'Escape' && phase) {
        reset();
        redraw();
        return true;
      }
      return false;
    },
    overlay(g) {
      if (a && b) {
        const preview = c ? make(a, b, c) : null;
        if (preview) strokePage(g, outlineOfObj(preview), IDT, WIRE);
        else strokePage(g, `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`, IDT, WIRE);
      }
      selectionOverlay(g);
    },
    cancel: reset,
  };
}

function outlineOfObj(o: DObj): string {
  const p = page.value, d = design.value;
  if (!p || !d) return '';
  const local = o.type === 'path' ? o.d : o.type === 'rect' || o.type === 'ellipse' ? (o.type === 'rect' ? `M0 0H${o.w}V${o.h}H0Z` : ellipseLocal(o.w, o.h)) : '';
  return local ? transformD(local, o.tf) : '';
}
function ellipseLocal(w: number, h: number) {
  const k = 0.5523;
  const rx = w / 2, ry = h / 2;
  return `M${rx} 0C${rx + rx * k} 0 ${w} ${ry - ry * k} ${w} ${ry}C${w} ${ry + ry * k} ${rx + rx * k} ${h} ${rx} ${h}C${rx - rx * k} ${h} 0 ${ry + ry * k} 0 ${ry}C0 ${ry - ry * k} ${rx - rx * k} 0 ${rx} 0Z`;
}

/** A rectangle or ellipse from a base line (a→b) and a height point. */
function frameFrom3(type: 'rect' | 'ellipse', a: [number, number], b: [number, number], c: [number, number]): DObj | null {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
  if (L < 0.5) return null;
  const ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
  const h = (c[0] - a[0]) * nx + (c[1] - a[1]) * ny;
  const o = withDefaults(makeObj(type, 0, 0, L, Math.abs(h) || 1));
  // Local x along a→b, local y along the normal towards c.
  const sgn = h < 0 ? -1 : 1;
  o.tf = [ux, uy, nx * sgn, ny * sgn, a[0], a[1]];
  return o;
}

// ---------------------------------------------------------------- lines and curves

function smoothD(pts: [number, number][], tolerance: number, close = false): string {
  if (pts.length < 2) return '';
  const d = 'M' + pts.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L') + (close ? 'Z' : '');
  return ops.reduceNodes(d, tolerance) || d;
}

const freehand: ToolImpl = (() => {
  let pts: [number, number][] = [];
  let clickStart: [number, number] | null = null;
  let downAt: Ptr | null = null;
  return {
    hint: 'Drag to draw freely; click twice for a straight line; ending where you began closes the shape',
    cursor: () => 'crosshair',
    down(p) {
      downAt = p;
      pts = [snapPoint(p.x, p.y)];
    },
    move(p, pressed) {
      if (pressed && downAt) {
        pts.push([p.x, p.y]);
        redraw();
      } else if (clickStart) redraw();
    },
    up(p) {
      if (!downAt) return;
      if (!moved(downAt, p)) {
        // Click–click: a straight line.
        if (!clickStart) clickStart = snapPoint(p.x, p.y);
        else {
          const e = snapPoint(p.x, p.y);
          addObject(pathObj(`M${clickStart[0]} ${clickStart[1]}L${e[0]} ${e[1]}`, 'Line'));
          clickStart = null;
        }
        downAt = null;
        pts = [];
        return;
      }
      const tol = (toolOpts.value.smooth ?? 50) / 25 / vt.value.s + 0.2;
      const close = pts.length > 4 && Math.hypot(pts[0][0] - p.x, pts[0][1] - p.y) * vt.value.s < 8;
      const d = smoothD(pts, tol, close);
      if (d) addObject(pathObj(d));
      pts = [];
      downAt = null;
      snapMarks.value = [];
    },
    key(e) {
      if (e.key === 'Escape' && (clickStart || pts.length)) {
        clickStart = null;
        pts = [];
        redraw();
        return true;
      }
      return false;
    },
    overlay(g) {
      if (pts.length > 1) strokePage(g, 'M' + pts.map(([x, y]) => `${x} ${y}`).join('L'), IDT, WIRE);
      selectionOverlay(g);
    },
    cancel() {
      pts = [];
      clickStart = null;
    },
  };
})();

const line2: ToolImpl = (() => {
  let a: [number, number] | null = null, b: [number, number] | null = null;
  return {
    hint: 'Drag a straight line (Ctrl: steps of 15°)',
    cursor: () => 'crosshair',
    down(p) {
      a = snapPoint(p.x, p.y);
      b = a;
    },
    move(p, pressed) {
      if (!pressed || !a) return;
      b = snapPoint(p.x, p.y);
      if (p.ctrl) {
        const ang = Math.round(Math.atan2(b[1] - a[1], b[0] - a[0]) / (Math.PI / 12)) * (Math.PI / 12), len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        b = [a[0] + Math.cos(ang) * len, a[1] + Math.sin(ang) * len];
      }
      status.value = `Length ${fmtD(Math.hypot(b[0] - a[0], b[1] - a[1]))}, angle ${((-Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI).toFixed(1)}°`;
      redraw();
    },
    up() {
      if (a && b && Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.3) addObject(pathObj(`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`, 'Line'));
      a = b = null;
      snapMarks.value = [];
    },
    overlay(g) {
      if (a && b) strokePage(g, `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`, IDT, WIRE);
      selectionOverlay(g);
    },
  };
})();

/** Bézier and pen: click for corners, drag for smooth nodes; double-click, Enter or Space ends; clicking the
 *  first node closes. */
function bezierTool(pen: boolean): ToolImpl {
  let subs: Sub | null = null;
  let dragging = false;
  let hover: [number, number] | null = null;
  const finish = (close = false) => {
    if (subs && subs.nodes.length > 1) {
      subs.closed = close;
      addObject(pathObj(fromSubs([subs])));
    }
    subs = null;
    redraw();
  };
  return {
    hint: pen ? 'Click for corners, drag for curves; double-click or Enter ends, clicking the first node closes' : 'Click for nodes, drag to bend; double-click or Enter ends',
    cursor: () => 'crosshair',
    down(p) {
      const q = snapPoint(p.x, p.y);
      if (subs && subs.nodes.length > 1) {
        const [fx, fy] = S(...subs.nodes[0].p);
        if (Math.hypot(fx - p.sx, fy - p.sy) < 7) {
          finish(true);
          return;
        }
      }
      if (!subs) subs = { nodes: [], closed: false };
      subs.nodes.push({ p: q, type: 'cusp' });
      dragging = true;
      redraw();
    },
    move(p, pressed) {
      hover = [p.x, p.y];
      if (pressed && dragging && subs) {
        const n = subs.nodes[subs.nodes.length - 1];
        const dx = p.x - n.p[0], dy = p.y - n.p[1];
        if (Math.hypot(dx, dy) * vt.value.s > 3) {
          n.hout = [n.p[0] + dx, n.p[1] + dy];
          n.hin = [n.p[0] - dx, n.p[1] - dy];
          n.type = 'symmetric';
        }
      }
      redraw();
    },
    up() {
      dragging = false;
    },
    dbl() {
      // The double click's second press added a node at the same place: drop it.
      if (subs && subs.nodes.length > 1) {
        const a = subs.nodes[subs.nodes.length - 1], b = subs.nodes[subs.nodes.length - 2];
        if (Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]) * vt.value.s < 4) subs.nodes.pop();
      }
      finish();
    },
    key(e) {
      if (!subs) return false;
      if (e.key === 'Enter' || e.key === ' ') {
        finish();
        return true;
      }
      if (e.key === 'Escape') {
        subs = null;
        redraw();
        return true;
      }
      if (e.key === 'Backspace') {
        subs.nodes.pop();
        if (!subs.nodes.length) subs = null;
        redraw();
        return true;
      }
      return false;
    },
    overlay(g) {
      if (subs) {
        const d = fromSubs([subs]);
        if (subs.nodes.length > 1) strokePage(g, d, IDT, WIRE);
        const last = subs.nodes[subs.nodes.length - 1];
        if (hover && !dragging && (pen || true)) {
          const c1 = last.hout ?? last.p;
          strokePage(g, `M${last.p[0]} ${last.p[1]}C${c1[0]} ${c1[1]} ${hover[0]} ${hover[1]} ${hover[0]} ${hover[1]}`, IDT, WIRE, pen ? [] : [4, 3]);
        }
        for (const n of subs.nodes) {
          const [x, y] = S(...n.p);
          square(g, x, y, 3, HANDLE);
        }
        if (last.hout) {
          const [hx, hy] = S(...last.hout), [hx2, hy2] = S(...(last.hin ?? last.p)), [x, y] = S(...last.p);
          g.save();
          g.strokeStyle = ACCENT;
          g.beginPath();
          g.moveTo(hx2, hy2);
          g.lineTo(hx, hy);
          g.stroke();
          g.restore();
          dot(g, hx, hy, 3, ACCENT);
          dot(g, hx2, hy2, 3, ACCENT);
          void x;
          void y;
        }
      }
      selectionOverlay(g);
    },
    cancel() {
      subs = null;
    },
  };
}

const bspline: ToolImpl = (() => {
  let pts: [number, number][] = [];
  let hover: [number, number] | null = null;
  const finish = (closed = false) => {
    if (pts.length > 1) addObject(pathObj(bsplineD(pts, closed)));
    pts = [];
    redraw();
  };
  return {
    hint: 'Click control points; the curve follows them smoothly. Double-click or Enter ends; clicking the first point closes',
    cursor: () => 'crosshair',
    down(p) {
      const q = snapPoint(p.x, p.y);
      if (pts.length > 2) {
        const [fx, fy] = S(...pts[0]);
        if (Math.hypot(fx - p.sx, fy - p.sy) < 7) return finish(true);
      }
      pts.push(q);
      redraw();
    },
    move(p) {
      hover = [p.x, p.y];
      if (pts.length) redraw();
    },
    dbl() {
      if (pts.length > 1) {
        const a = pts[pts.length - 1], b = pts[pts.length - 2];
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) * vt.value.s < 4) pts.pop();
      }
      finish();
    },
    key(e) {
      if (!pts.length) return false;
      if (e.key === 'Enter' || e.key === ' ') return finish(), true;
      if (e.key === 'Escape') {
        pts = [];
        redraw();
        return true;
      }
      return false;
    },
    overlay(g) {
      if (pts.length) {
        const all = hover ? [...pts, hover] : pts;
        strokePage(g, 'M' + all.map(([x, y]) => `${x} ${y}`).join('L'), IDT, 'rgba(88,166,255,0.5)', [3, 3]);
        strokePage(g, bsplineD(all), IDT, WIRE);
        for (const q of pts) {
          const [x, y] = S(...q);
          dot(g, x, y, 3, HANDLE);
        }
      }
      selectionOverlay(g);
    },
    cancel() {
      pts = [];
    },
  };
})();

const polyline: ToolImpl = (() => {
  let pts: [number, number][] = [];
  let hover: [number, number] | null = null;
  let down: Ptr | null = null;
  const finish = (close = false) => {
    if (pts.length > 1) addObject(pathObj('M' + pts.map(([x, y]) => `${x} ${y}`).join('L') + (close ? 'Z' : ''), 'Polyline'));
    pts = [];
    redraw();
  };
  return {
    hint: 'Click for straight segments, drag for freehand parts; double-click or Enter ends',
    cursor: () => 'crosshair',
    down(p) {
      const q = snapPoint(p.x, p.y);
      if (pts.length > 2) {
        const [fx, fy] = S(...pts[0]);
        if (Math.hypot(fx - p.sx, fy - p.sy) < 7) return finish(true);
      }
      pts.push(q);
      down = p;
      redraw();
    },
    move(p, pressed) {
      hover = [p.x, p.y];
      if (pressed && down && moved(down, p)) pts.push([p.x, p.y]);
      if (pts.length) redraw();
    },
    up() {
      down = null;
    },
    dbl() {
      finish();
    },
    key(e) {
      if (!pts.length) return false;
      if (e.key === 'Enter' || e.key === ' ') return finish(), true;
      if (e.key === 'Escape') {
        pts = [];
        redraw();
        return true;
      }
      return false;
    },
    overlay(g) {
      if (pts.length) strokePage(g, 'M' + [...pts, ...(hover ? [hover] : [])].map(([x, y]) => `${x} ${y}`).join('L'), IDT, WIRE);
      selectionOverlay(g);
    },
    cancel() {
      pts = [];
    },
  };
})();

const curve3 = threePoint((a, b, c) => {
  // The curve passes through c halfway: its quadratic control point, raised to a cubic.
  const qx = 2 * c[0] - (a[0] + b[0]) / 2, qy = 2 * c[1] - (a[1] + b[1]) / 2;
  const c1 = [a[0] + ((qx - a[0]) * 2) / 3, a[1] + ((qy - a[1]) * 2) / 3], c2 = [b[0] + ((qx - b[0]) * 2) / 3, b[1] + ((qy - b[1]) * 2) / 3];
  return pathObj(`M${a[0]} ${a[1]}C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${b[0]} ${b[1]}`);
}, 'Drag from the start to the end of the curve, then move to bend it and click');

const media: ToolImpl = (() => {
  let pts: [number, number][] = [];
  return {
    hint: 'Drag to paint a stroke with the brush chosen on the property bar',
    cursor: () => 'crosshair',
    down(p) {
      pts = [[p.x, p.y]];
    },
    move(p, pressed) {
      if (pressed && pts.length) {
        pts.push([p.x, p.y]);
        redraw();
      }
    },
    up() {
      const o = toolOpts.value;
      const d = mediaShape(pts, o.brush ?? 'brush', o.mediaWidth ?? 8, o.nibAngle ?? 45);
      pts = [];
      if (!d) return;
      const color: DColor = defaults.value.outline?.color ?? BLACK;
      const obj: DPath = { id: newId('DO'), type: 'path', tf: [...IDT] as Mat, d, fill: { kind: 'solid', color }, outline: null, name: 'Artistic media', media: { kind: (o.brush ?? 'brush') as 'brush', width: o.mediaWidth ?? 8 } };
      addObject(obj);
    },
    overlay(g) {
      if (pts.length > 1) {
        const o = toolOpts.value;
        strokePage(g, mediaShape(pts, o.brush ?? 'brush', o.mediaWidth ?? 8, o.nibAngle ?? 45), IDT, WIRE);
      }
      selectionOverlay(g);
    },
  };
})();

// ---------------------------------------------------------------- text

const text: ToolImpl = (() => {
  let a: [number, number] | null = null, cur: Box | null = null, downP: Ptr | null = null, selecting = false;
  return {
    hint: 'Click for artistic text, drag a frame for paragraph text; click a curve to write along it',
    cursor: (p) => (p && textEdit.value && overText(p.x, p.y) ? 'text' : 'crosshair'),
    down(p) {
      downP = p;
      if (textEdit.value && overText(p.x, p.y)) {
        clickAt(p.x, p.y, p.shift, p.detail);
        selecting = true;
        return;
      }
      const hit = objectAt(p.x, p.y, true);
      if (hit?.obj.type === 'text') {
        sel.value = [hit.obj.id];
        startEditing(hit.obj.id, [p.x, p.y]);
        selecting = true;
        return;
      }
      if (textEdit.value) stopEditing();
      a = snapPoint(p.x, p.y);
      cur = null;
    },
    move(p, pressed) {
      if (!pressed) return;
      if (selecting) {
        dragTo(p.x, p.y);
        redraw();
        return;
      }
      if (!a) return;
      cur = boxFrom(a, snapPoint(p.x, p.y));
      redraw();
    },
    up(p) {
      snapMarks.value = [];
      if (selecting) {
        selecting = false;
        return;
      }
      if (!a || !downP) return;
      const size = toolOpts.value.textSize ?? 24;
      const font = toolOpts.value.textFont ?? 'Noto Sans';
      let t: DText;
      if (cur && moved(downP, p)) {
        t = withDefaults(makeObj('text', cur.x, cur.y)) as DText;
        Object.assign(t, { mode: 'paragraph', w: Math.max(10, cur.w), h: Math.max(10, cur.h), paras: parasOf('', { font, size }) });
      } else {
        // On a curve's outline: text that follows it (from where it was clicked).
        const along = outlineAt(p.x, p.y);
        t = withDefaults(makeObj('text', a[0], a[1] - size * 0.9)) as DText;
        t.paras = parasOf('', { font, size });
        if (along) {
          t.tf = [...IDT] as Mat;
          // Start where the curve was clicked.
          let offset = 0;
          const d = shapeD(along);
          if (d) {
            const pm = ops.pathMeasure(transformD(d, along.tf));
            let best = Infinity;
            for (let k = 0; k <= 400; k++) {
              const q = pm.at((pm.length * k) / 400);
              if (!q) continue;
              const dd = Math.hypot(q.x - a[0], q.y - a[1]);
              if (dd < best) {
                best = dd;
                offset = k / 400;
              }
            }
          }
          t.onPath = { path: along.id, offset, side: 'left', distance: 0 };
        }
      }
      a = null;
      cur = null;
      addObject(t);
      startEditing(t.id);
    },
    dbl(p) {
      if (textEdit.value) clickAt(p.x, p.y, false, 2);
    },
    overlay(g) {
      if (cur) rectScreen(g, cur, WIRE, [3, 3]);
      if (!textEdit.value) selectionOverlay(g);
    },
    cancel() {
      a = null;
      cur = null;
    },
  };
})();

// ---------------------------------------------------------------- table, dimensions, connectors

const tableTool = boxTool((b) => {
  if (b.w < 4 || b.h < 4) return null;
  const cols = Math.max(1, toolOpts.value.tableCols ?? 3), rows = Math.max(1, toolOpts.value.tableRows ?? 3);
  const t = makeObj('table', b.x, b.y, b.w, b.h) as Extract<DObj, { type: 'table' }>;
  t.cols = Array.from({ length: cols }, () => b.w / cols);
  t.rows = Array.from({ length: rows }, () => b.h / rows);
  t.cells = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ paras: parasOf('', { size: 10 }) })));
  return t;
}, 'Drag to place a table (rows and columns on the property bar)');

function dimensionTool(kind: 'horizontal' | 'vertical' | 'parallel' | 'angular' | 'callout'): ToolImpl {
  let pts: [number, number][] = [];
  let hover: [number, number] | null = null;
  const need = 3;
  const make = (ps: [number, number][]) => {
    const o = makeObj('dimension', 0, 0) as Extract<DObj, { type: 'dimension' }>;
    o.tf = [...IDT] as Mat;
    o.kind = kind;
    o.pts = ps.map((q) => [...q] as [number, number]);
    if (kind === 'callout') o.prefix = toolOpts.value.calloutText ?? 'Label';
    o.outline = { ...defaultOutline(), width: 0.5 };
    return o;
  };
  return {
    hint: kind === 'angular' ? 'Click the corner, then a point on each arm' : kind === 'callout' ? 'Click the point to label, then the elbow, then where the label sits' : 'Click the two points to measure, then where the dimension line goes',
    cursor: () => 'crosshair',
    down(p) {
      pts.push(snapPoint(p.x, p.y));
      if (pts.length >= need) {
        addObject(make(pts.slice(0, 3)));
        pts = [];
      }
      redraw();
    },
    move(p) {
      hover = snapPoint(p.x, p.y);
      if (pts.length) redraw();
    },
    key(e) {
      if (e.key === 'Escape' && pts.length) {
        pts = [];
        redraw();
        return true;
      }
      return false;
    },
    overlay(g) {
      if (pts.length && hover) {
        const ps = [...pts, hover];
        strokePage(g, 'M' + ps.map(([x, y]) => `${x} ${y}`).join('L'), IDT, WIRE, [3, 3]);
      }
      selectionOverlay(g);
    },
    cancel() {
      pts = [];
    },
  };
}

function connectorTool(route: 'straight' | 'elbow' | 'curved'): ToolImpl {
  let a: { obj?: string; x: number; y: number } | null = null, b: [number, number] | null = null;
  return {
    hint: 'Drag from one object to another to join them; the line follows when they move',
    cursor: () => 'crosshair',
    down(p) {
      const hit = objectAt(p.x, p.y);
      const [x, y] = snapPoint(p.x, p.y);
      a = { obj: hit?.obj.id, x, y };
      b = [x, y];
    },
    move(p, pressed) {
      if (!pressed || !a) return;
      b = snapPoint(p.x, p.y);
      redraw();
    },
    up(p) {
      if (!a || !b) return;
      const hit = objectAt(p.x, p.y);
      const o = makeObj('connector', 0, 0) as Extract<DObj, { type: 'connector' }>;
      o.tf = [...IDT] as Mat;
      o.a = { ...a };
      o.b = { obj: hit && hit.obj.id !== a.obj ? hit.obj.id : undefined, x: b[0], y: b[1] };
      o.route = route;
      o.outline = { ...(defaults.value.outline ?? defaultOutline()), end: toolOpts.value.connectorArrow === false ? undefined : 'triangle' };
      o.fill = { kind: 'none' };
      a = null;
      b = null;
      if (Math.hypot(o.b.x - o.a.x, o.b.y - o.a.y) < 1 && !o.b.obj) return;
      addObject(o);
      snapMarks.value = [];
    },
    overlay(g) {
      if (a && b) strokePage(g, `M${a.x} ${a.y}L${b[0]} ${b[1]}`, IDT, WIRE, [4, 3]);
      selectionOverlay(g);
    },
  };
}

// ---------------------------------------------------------------- interactive effects

function onObject(p: Ptr) {
  const hit = objectAt(p.x, p.y);
  return hit?.obj ?? null;
}

function dragOnObject(hint: string, apply: (o: DObj, from: Ptr, to: Ptr) => void, preview?: (g: CanvasRenderingContext2D, o: DObj, from: Ptr, to: Ptr) => void): ToolImpl {
  let st: { o: DObj; from: Ptr; to: Ptr } | null = null;
  return {
    hint,
    cursor: () => 'crosshair',
    down(p) {
      const o = onObject(p);
      if (o) {
        sel.value = [o.id];
        st = { o, from: p, to: p };
      }
    },
    move(p, pressed) {
      if (pressed && st) {
        st.to = p;
        redraw();
      }
    },
    up(p) {
      const s = st;
      st = null;
      if (s) apply(s.o, s.from, p);
      redraw();
    },
    overlay(g) {
      if (st) {
        if (preview) preview(g, st.o, st.from, st.to);
        const [ax, ay] = [st.from.sx, st.from.sy];
        g.save();
        g.strokeStyle = ACCENT;
        g.setLineDash([4, 3]);
        g.beginPath();
        g.moveTo(ax, ay);
        g.lineTo(st.to.sx, st.to.sy);
        g.stroke();
        g.restore();
        square(g, ax, ay, 4, HANDLE);
        square(g, st.to.sx, st.to.sy, 4, ACCENT);
      }
      selectionOverlay(g);
    },
  };
}

const blend: ToolImpl = (() => {
  let a: DObj | null = null, to: Ptr | null = null, from: Ptr | null = null;
  return {
    hint: 'Drag from one object to another to blend them (steps on the property bar)',
    cursor: () => 'crosshair',
    down(p) {
      a = onObject(p);
      from = p;
    },
    move(p, pressed) {
      if (pressed && a) {
        to = p;
        redraw();
      }
    },
    up(p) {
      const b = onObject(p);
      if (a && b && a.id !== b.id) {
        sel.value = [a.id, b.id];
        makeEffect({ kind: 'blend', steps: toolOpts.value.blendSteps ?? 20, rotate: 0, accelerate: 0, colorPath: 'direct' });
      } else if (a) status.value = 'End the drag on a second object';
      a = null;
      to = null;
    },
    overlay(g) {
      if (a && to && from) {
        g.save();
        g.strokeStyle = ACCENT;
        g.setLineDash([4, 3]);
        g.beginPath();
        g.moveTo(from.sx, from.sy);
        g.lineTo(to.sx, to.sy);
        g.stroke();
        g.restore();
      }
      selectionOverlay(g);
    },
  };
})();

const contour = dragOnObject('Drag from an object outwards or inwards for contour lines', (o, from, to) => {
  const b = boxOf(o);
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const outward = Math.hypot(to.x - cx, to.y - cy) > Math.hypot(from.x - cx, from.y - cy);
  const dist = Math.max(1, Math.hypot(to.x - from.x, to.y - from.y));
  const steps = toolOpts.value.contourSteps ?? 4;
  makeEffect({ kind: 'contour', direction: outward ? 'outside' : 'inside', steps, offset: dist / steps });
});

const distort = dragOnObject('Drag on an object to distort it (push and pull, zipper or twister on the property bar)', (o, from, to) => {
  const mode = (toolOpts.value.distortMode ?? 'push-pull') as 'push-pull' | 'zipper' | 'twister';
  const b = boxOf(o);
  const dist = (to.x - from.x) / Math.max(1, b.w);
  const amount = mode === 'twister' ? (to.x - from.x) * 2 : Math.max(-100, Math.min(100, dist * 100));
  makeEffect({ kind: 'distort', mode, amount, frequency: 6, smooth: true });
});

const shadowTool = dragOnObject('Drag from an object to cast its drop shadow', (o, from, to) => {
  const dx = to.x - from.x, dy = to.y - from.y;
  change((_d, p) => {
    const f = findObj(p, o.id);
    if (f) f.obj.shadow = { dx: Math.round(dx * 10) / 10 || 4, dy: Math.round(dy * 10) / 10 || 4, blur: toolOpts.value.shadowBlur ?? 8, color: BLACK, opacity: (toolOpts.value.shadowOpacity ?? 50) / 100, kind: (toolOpts.value.shadowKind ?? 'drop') as 'drop' };
  });
});

/** The envelope's or perspective's outline and handles on the overlay (the Envelope and Shape tools). */
function warpOverlay(g: CanvasRenderingContext2D) {
  const t = editTarget();
  if (!t || t.o.type !== 'effect' || (t.o.effect.kind !== 'envelope' && t.o.effect.kind !== 'perspective')) return;
  const b = effectBox(t.o);
  if (!b) return;
  const fx = t.o.effect;
  g.save();
  g.strokeStyle = ACCENT;
  g.setLineDash([4, 3]);
  g.beginPath();
  const edge: [number, number][] = [];
  for (let i = 0; i <= 20; i++) edge.push([i / 20, 0]);
  for (let i = 1; i <= 20; i++) edge.push([1, i / 20]);
  for (let i = 19; i >= 0; i--) edge.push([i / 20, 1]);
  for (let i = 19; i > 0; i--) edge.push([0, i / 20]);
  edge.forEach(([u, v], i) => {
    const [x, y] = S(...ap(t.m, ...warp(fx, b.x + u * b.w, b.y + v * b.h, b)));
    if (i) g.lineTo(x, y);
    else g.moveTo(x, y);
  });
  g.closePath();
  g.stroke();
  g.restore();
  for (const h of paramHandles(t.o, t.m)) {
    const [x, y] = S(h.x, h.y);
    square(g, x, y, 4, ACCENT);
  }
}

const envelope: ToolImpl = (() => {
  let editing = false;
  const onHandle = (p: Ptr) => {
    const t = editTarget();
    return !!t && t.o.type === 'effect' && paramHandles(t.o, t.m).some((h) => {
      const [x, y] = S(h.x, h.y);
      return Math.hypot(x - p.sx, y - p.sy) < 7;
    });
  };
  return {
    hint: 'Click an object to put it in an envelope, then drag the middle of a side to bend it (straight, one arc or two arcs on the property bar)',
    cursor: () => 'crosshair',
    down(p) {
      if (onHandle(p)) {
        editing = true;
        shape.down!(p);
        return;
      }
      const o = onObject(p);
      if (!o) return;
      sel.value = [o.id];
      if (o.type === 'effect' && (o.effect.kind === 'envelope' || o.effect.kind === 'perspective')) return;
      makeEffect({ kind: 'envelope', mode: (toolOpts.value.envelopeMode ?? 'single-arc') as 'single-arc', top: 0, bottom: 0, left: 0, right: 0 });
    },
    move(p, pressed) {
      if (editing) shape.move!(p, pressed);
    },
    up(p) {
      if (!editing) return;
      editing = false;
      shape.up!(p);
    },
    overlay(g) {
      selectionOverlay(g);
      warpOverlay(g);
    },
  };
})();

const extrude = dragOnObject('Drag from an object to extrude it into depth', (_o, from, to) => {
  const dx = to.x - from.x, dy = to.y - from.y;
  makeEffect({ kind: 'extrude', depth: Math.max(1, Math.hypot(dx, dy)), angle: (Math.atan2(dy, dx) * 180) / Math.PI, shade: { rgb: '#555555' } });
});

const transparency = dragOnObject('Click an object for even transparency, drag across it for a fountain', (o, from, to) => {
  const b = boxOf(o);
  const fx = (from.x - b.x) / Math.max(1, b.w), fy = (from.y - b.y) / Math.max(1, b.h), tx = (to.x - b.x) / Math.max(1, b.w), ty = (to.y - b.y) / Math.max(1, b.h);
  const drag = moved(from, to);
  change((_d, p) => {
    const f = findObj(p, o.id);
    if (!f) return;
    f.obj.transparency = drag ? { kind: 'fountain', type: 'linear', from: 1, to: 0, x1: fx, y1: fy, x2: tx, y2: ty } : { kind: 'uniform', opacity: (100 - (toolOpts.value.transparency ?? 50)) / 100 };
  });
});

// ---------------------------------------------------------------- colour tools

export const picked = signal<{ color?: DColor; obj?: DObj } | null>(null);

const eyedropper: ToolImpl = {
  hint: 'Click to take a colour; then click objects to fill them (Shift: outline). Esc takes a new colour',
  cursor: () => (picked.value?.color ? 'copy' : 'crosshair'),
  down(p) {
    const hit = onObject(p);
    if (!picked.value?.color) {
      if (!hit) return;
      const f = hit.fill;
      const c = f?.kind === 'solid' ? f.color : f?.kind === 'fountain' ? f.stops[0]?.color : hit.outline?.color;
      if (c) {
        picked.value = { color: c };
        status.value = `Took ${c.cmyk ? `C${c.cmyk[0]} M${c.cmyk[1]} Y${c.cmyk[2]} K${c.cmyk[3]}` : c.rgb}`;
      }
      return;
    }
    if (!hit) return;
    const c = picked.value.color;
    change((_d, pg) => {
      const f = findObj(pg, hit.id);
      if (!f) return;
      if (p.shift) f.obj.outline = { ...(f.obj.outline ?? defaultOutline()), color: structuredClone(c) };
      else f.obj.fill = { kind: 'solid', color: structuredClone(c) };
    });
  },
  key(e) {
    if (e.key === 'Escape' && picked.value) {
      picked.value = null;
      return true;
    }
    return false;
  },
};

const attributes: ToolImpl = {
  hint: 'Click an object to take its look, then click objects to give them that look. Esc starts again',
  cursor: () => (picked.value?.obj ? 'copy' : 'crosshair'),
  down(p) {
    const hit = onObject(p);
    if (!hit) return;
    if (!picked.value?.obj) {
      picked.value = { obj: structuredClone(hit) };
      status.value = 'Look taken: click objects to apply it';
      return;
    }
    const keep = sel.value;
    sel.value = [hit.id];
    copyLook(picked.value.obj, { fill: true, outline: true, effects: true, text: true });
    sel.value = keep;
  },
  key: eyedropper.key,
};

const fillTool = dragOnObject('Drag across an object for a fountain fill from one colour to another', (o, from, to) => {
  const b = boxOf(o);
  const f0 = o.fill?.kind === 'solid' ? o.fill.color : rgb('#ffffff');
  const fill: DFill = moved(from, to)
    ? { kind: 'fountain', type: (toolOpts.value.fountainType ?? 'linear') as 'linear', stops: [{ at: 0, color: f0 }, { at: 1, color: rgb('#000000') }], x1: (from.x - b.x) / Math.max(1, b.w), y1: (from.y - b.y) / Math.max(1, b.h), x2: (to.x - b.x) / Math.max(1, b.w), y2: (to.y - b.y) / Math.max(1, b.h) }
    : { kind: 'solid', color: f0 };
  change((_d, p) => {
    const f = findObj(p, o.id);
    if (f) f.obj.fill = fill;
  });
});

const meshTool: ToolImpl = {
  hint: 'Click an object to give it a mesh fill; set its colours in the Properties docker',
  cursor: () => 'crosshair',
  down(p) {
    const o = onObject(p);
    if (!o) return;
    sel.value = [o.id];
    const base = o.fill?.kind === 'solid' ? o.fill.color : rgb('#58a6ff');
    const rows = toolOpts.value.meshRows ?? 3, cols = toolOpts.value.meshCols ?? 3;
    const colors: DColor[] = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) colors.push((r + c) % 2 ? base : rgb('#ffffff'));
    change((_d, pg) => {
      const f = findObj(pg, o.id);
      if (f) f.obj.fill = { kind: 'mesh', rows, cols, colors };
    });
  },
  overlay: selectionOverlay,
};

const smartfill: ToolImpl = {
  hint: 'Click inside an area enclosed by objects to make a new filled object of it',
  cursor: () => 'cell',
  down(p) {
    const pg = page.value, d = design.value;
    if (!pg || !d) return;
    const shapes: { d: string; closed: boolean; width?: number }[] = [];
    for (const l of pg.layers) {
      if (!l.visible) continue;
      for (const o of l.objects) {
        const od = pageOutline(pg, d, o.id);
        if (od) shapes.push({ d: od, closed: /z/i.test(od), width: o.outline?.width });
      }
    }
    const res = ops.smartFill(shapes, p.x, p.y, pg);
    if (!res) {
      status.value = 'No enclosed area there';
      return;
    }
    const o = pathObj(res, 'Smart fill');
    o.fill = { kind: 'solid', color: defaults.value.fill.kind === 'solid' ? defaults.value.fill.color : rgb('#58a6ff') };
    o.outline = null;
    addObject(o);
  },
  overlay: selectionOverlay,
};

// ---------------------------------------------------------------- crop, knife, eraser

const crop: ToolImpl = (() => {
  let a: [number, number] | null = null, r: Box | null = null;
  const apply = () => {
    if (!r) return;
    const box = r;
    const pg = page.value, d = design.value;
    if (!pg || !d) return;
    const ids = sel.value.length ? sel.value : pickableIds(pg);
    const rd = `M${box.x} ${box.y}H${box.x + box.w}V${box.y + box.h}H${box.x}Z`;
    change((dd, pp) => {
      for (const id of ids) {
        const own = ownerOf(pp, id);
        const o = own?.list[own.index];
        if (!own || !o || o.locked) continue;
        if (o.type === 'image') {
          // Crop the picture: its frame shrinks to the box (in its own coordinates).
          const m = o.tf, mi = inv(m);
          const pts = [ap(mi, box.x, box.y), ap(mi, box.x + box.w, box.y + box.h)];
          const x0 = Math.max(0, Math.min(pts[0][0], pts[1][0])), y0 = Math.max(0, Math.min(pts[0][1], pts[1][1]));
          const x1 = Math.min(o.w, Math.max(pts[0][0], pts[1][0])), y1 = Math.min(o.h, Math.max(pts[0][1], pts[1][1]));
          if (x1 <= x0 || y1 <= y0) {
            own.list.splice(own.index, 1);
            continue;
          }
          const c = o.crop ?? [0, 0, 1, 1];
          const fx = (v: number) => c[0] + (v / o.w) * c[2], fy = (v: number) => c[1] + (v / o.h) * c[3];
          o.crop = [fx(x0), fy(y0), fx(x1) - fx(x0), fy(y1) - fy(y0)];
          o.tf = mul(m, translate(x0, y0));
          o.w = x1 - x0;
          o.h = y1 - y0;
          continue;
        }
        if (o.type === 'text' || o.type === 'group' || o.type === 'clip' || o.type === 'effect' || o.type === 'table') continue;
        const od = pageOutline(pp, dd, id);
        if (!od) continue;
        const res = ops.intersect([od, rd]);
        if (!res) {
          own.list.splice(own.index, 1);
          continue;
        }
        const np: DPath = { id: o.id, type: 'path', tf: [...IDT] as Mat, d: res, fill: o.fill, outline: o.outline, transparency: o.transparency, shadow: o.shadow, name: o.name };
        own.list.splice(own.index, 1, np);
      }
    });
    a = null;
    r = null;
    redraw();
  };
  return {
    hint: 'Drag the area to keep, then double-click inside it or press Enter (Esc cancels)',
    cursor: () => 'crosshair',
    down(p) {
      if (r && p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h && p.detail >= 2) return apply();
      a = snapPoint(p.x, p.y);
      r = null;
    },
    move(p, pressed) {
      if (pressed && a) {
        r = boxFrom(a, snapPoint(p.x, p.y));
        redraw();
      }
    },
    up() {
      a = null;
      snapMarks.value = [];
    },
    key(e) {
      if (!r) return false;
      if (e.key === 'Enter') return apply(), true;
      if (e.key === 'Escape') {
        r = null;
        redraw();
        return true;
      }
      return false;
    },
    overlay(g) {
      if (r) {
        const t = vt.value;
        const [x0, y0] = S(r.x, r.y), [x1, y1] = S(r.x + r.w, r.y + r.h);
        g.save();
        g.fillStyle = 'rgba(1,4,9,0.45)';
        g.beginPath();
        g.rect(0, 0, t.w, t.h);
        g.rect(x0, y0, x1 - x0, y1 - y0);
        g.fill('evenodd');
        g.restore();
        rectScreen(g, r, ACCENT, []);
      }
      selectionOverlay(g);
    },
    cancel() {
      a = null;
      r = null;
    },
  };
})();

function pickableIds(p: DPage): string[] {
  return p.layers.filter((l) => l.visible && !l.locked).flatMap((l) => l.objects.filter((o) => !o.locked).map((o) => o.id));
}

const knife: ToolImpl = (() => {
  let pts: [number, number][] = [];
  return {
    hint: 'Drag a cut across objects to split them',
    cursor: () => 'crosshair',
    down(p) {
      pts = [[p.x, p.y]];
    },
    move(p, pressed) {
      if (pressed && pts.length) {
        pts.push([p.x, p.y]);
        redraw();
      }
    },
    up() {
      const line = pts;
      pts = [];
      if (line.length < 2) return;
      const pg = page.value, d = design.value;
      if (!pg || !d) return;
      const box = unionBoxes([boxFrom(line[0], line[line.length - 1]), ...line.map(([x, y]) => ({ x, y, w: 0, h: 0 }))]);
      const ids = (sel.value.length ? sel.value : pickableIds(pg)).filter((id) => {
        const f = findObj(pg, id);
        if (!f) return false;
        const b = boxOf(f.obj, f.parents);
        return b.x <= box.x + box.w && b.x + b.w >= box.x && b.y <= box.y + box.h && b.y + b.h >= box.y;
      });
      const made: string[] = [];
      change((dd, pp) => {
        for (const id of ids) {
          const own = ownerOf(pp, id);
          const o = own?.list[own.index];
          if (!own || !o || o.type === 'text' || o.type === 'group' || o.type === 'image' || o.type === 'table' || o.type === 'effect' || o.type === 'clip') continue;
          const od = pageOutline(pp, dd, id);
          const pieces = ops.knife(od, line, /z/i.test(od));
          if (pieces.length < 2) continue;
          const objs: DPath[] = pieces.map((piece) => ({ id: newId('DO'), type: 'path', tf: [...IDT] as Mat, d: piece, fill: o.fill, outline: o.outline, name: o.name ?? 'Curve' }));
          own.list.splice(own.index, 1, ...objs);
          made.push(...objs.map((x) => x.id));
        }
      });
      if (made.length) sel.value = made;
      else status.value = 'The cut did not cross any shape';
      redraw();
    },
    overlay(g) {
      if (pts.length > 1) strokePage(g, 'M' + pts.map(([x, y]) => `${x} ${y}`).join('L'), IDT, '#f85149');
      selectionOverlay(g);
    },
  };
})();

const eraser: ToolImpl = (() => {
  let pts: [number, number][] = [];
  let hover: [number, number] | null = null;
  return {
    hint: 'Drag over the selected objects to rub parts away (width on the property bar)',
    cursor: () => 'crosshair',
    down(p) {
      if (!sel.value.length) {
        const hit = onObject(p);
        if (hit) sel.value = [hit.id];
      }
      pts = [[p.x, p.y]];
    },
    move(p, pressed) {
      hover = [p.x, p.y];
      if (pressed && pts.length) pts.push([p.x, p.y]);
      redraw();
    },
    up() {
      const stroke = pts;
      pts = [];
      if (!stroke.length || !sel.value.length) return;
      const width = toolOpts.value.eraserWidth ?? 12;
      change((dd, pp) => {
        for (const id of sel.value) {
          const own = ownerOf(pp, id);
          const o = own?.list[own.index];
          if (!own || !o || o.type === 'text' || o.type === 'group' || o.type === 'image' || o.type === 'table' || o.type === 'effect' || o.type === 'clip') continue;
          const od = pageOutline(pp, dd, id);
          const res = ops.erase(od, stroke.length === 1 ? [stroke[0], [stroke[0][0] + 0.01, stroke[0][1]]] : stroke, width);
          if (!res) {
            own.list.splice(own.index, 1);
            continue;
          }
          own.list.splice(own.index, 1, { id: o.id, type: 'path', tf: [...IDT] as Mat, d: res, fill: o.fill, outline: o.outline, name: o.name } as DPath);
        }
      });
      redraw();
    },
    overlay(g) {
      const w = (toolOpts.value.eraserWidth ?? 12) * vt.value.s;
      if (pts.length > 1) {
        g.save();
        g.strokeStyle = 'rgba(248,81,73,0.35)';
        g.lineWidth = w;
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.beginPath();
        pts.forEach(([x, y], i) => {
          const [sx, sy] = S(x, y);
          if (i) g.lineTo(sx, sy);
          else g.moveTo(sx, sy);
        });
        g.stroke();
        g.restore();
      }
      if (hover) {
        const [sx, sy] = S(...hover);
        g.save();
        g.strokeStyle = '#f85149';
        g.beginPath();
        g.arc(sx, sy, w / 2, 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }
      selectionOverlay(g);
    },
  };
})();

// ---------------------------------------------------------------- zoom and pan

const zoomTool: ToolImpl = (() => {
  let a: Ptr | null = null, b: Ptr | null = null;
  return {
    hint: 'Click to zoom in, right-click or Shift+click to zoom out, drag around an area to zoom to it',
    cursor: (p) => (p?.shift ? 'zoom-out' : 'zoom-in'),
    down(p) {
      a = p;
      b = null;
    },
    move(p, pressed) {
      if (pressed && a) {
        b = p;
        redraw();
      }
    },
    up(p) {
      if (a && b && moved(a, b, 4)) zoomTo(boxFrom([a.x, a.y], [p.x, p.y]), 0);
      else zoomBy(p.shift || p.button === 2 ? 0.5 : 2, p.sx, p.sy);
      a = b = null;
      redraw();
    },
    overlay(g) {
      if (a && b) rectScreen(g, boxFrom([a.x, a.y], [b.x, b.y]));
      selectionOverlay(g);
    },
  };
})();

const panTool: ToolImpl = (() => {
  let last: Ptr | null = null;
  return {
    hint: 'Drag to move the view',
    cursor: (p) => (last && p ? 'grabbing' : 'grab'),
    down(p) {
      last = p;
    },
    move(p, pressed) {
      if (pressed && last) {
        panBy(p.sx - last.sx, p.sy - last.sy);
        last = { ...p };
      }
    },
    up() {
      last = null;
    },
    overlay: selectionOverlay,
  };
})();

// ---------------------------------------------------------------- the registry

function basicShape(b: Box): DObj | null {
  if (b.w < 1 && b.h < 1) return null;
  const [group, name] = String(toolOpts.value.basic ?? 'Arrows/Arrow right').split('/');
  const maker = BASIC_SHAPES[group]?.[name];
  if (!maker) return null;
  const o = pathObj(maker(Math.max(1, b.w), Math.max(1, b.h)), name);
  o.tf = translate(b.x, b.y);
  return o;
}

export const TOOLS: Partial<Record<Tool, ToolImpl>> = {
  pick, shape, crop, knife, eraser, zoom: zoomTool, pan: panTool,
  freehand, line: line2, bezier: bezierTool(false), pen: bezierTool(true), bspline, polyline, curve3, media,
  rect: boxTool(sized('rect', (o) => (o.corners = [0, 0, 0, 0].map(() => toolOpts.value.cornerRadius ?? 0))), 'Drag a rectangle (Ctrl: square, Shift: from the centre)'),
  rect3: threePoint((a, b, c) => frameFrom3('rect', a, b, c), 'Drag the base line, then click the height'),
  ellipse: boxTool(sized('ellipse'), 'Drag an ellipse (Ctrl: circle, Shift: from the centre)'),
  ellipse3: threePoint((a, b, c) => frameFrom3('ellipse', a, b, c), 'Drag the axis, then click the width'),
  polygon: boxTool(sized('polygon', (o) => Object.assign(o, { points: toolOpts.value.points ?? 5, sharpness: 0 })), 'Drag a polygon (points on the property bar)'),
  star: boxTool(sized('polygon', (o) => Object.assign(o, { points: toolOpts.value.points ?? 5, sharpness: toolOpts.value.sharpness ?? 0.5 })), 'Drag a star (points and sharpness on the property bar)'),
  cstar: boxTool(sized('polygon', (o) => Object.assign(o, { points: Math.max(5, toolOpts.value.points ?? 9), sharpness: toolOpts.value.sharpness ?? 0.5, complex: true })), 'Drag a complex star'),
  graph: boxTool(sized('graph', (o) => Object.assign(o, { cols: toolOpts.value.cols ?? 4, rows: toolOpts.value.rows ?? 3 })), 'Drag graph paper (columns and rows on the property bar)'),
  spiral: boxTool(sized('spiral', (o) => Object.assign(o, { turns: toolOpts.value.turns ?? 4, expansion: toolOpts.value.expansion ?? 1, fill: { kind: 'none' } })), 'Drag a spiral (turns and expansion on the property bar)'),
  basic: boxTool(basicShape, 'Drag the shape chosen on the property bar'),
  text, table: tableTool,
  'dim-h': dimensionTool('horizontal'), 'dim-v': dimensionTool('vertical'), 'dim-p': dimensionTool('parallel'), 'dim-a': dimensionTool('angular'), callout: dimensionTool('callout'),
  conn: connectorTool('straight'), 'conn-elbow': connectorTool('elbow'), 'conn-curve': connectorTool('curved'),
  blend, contour, distort, shadow: shadowTool, envelope, extrude, transparency,
  eyedropper, attributes, fill: fillTool, smartfill, mesh: meshTool,
};

export function toolImpl(t: Tool): ToolImpl {
  return TOOLS[t] ?? pick;
}

export function cancelTool() {
  for (const t of Object.values(TOOLS)) t?.cancel?.();
  pd = null;
  sd = null;
  redraw();
}

export { boxFrom, pick as pickTool, IDT };
export type { DEffect };
