// The drawing window's view (zoom and scroll), page↔screen conversion, hit testing, snapping, and the
// overlay state tools draw (previews, marquee, snap marks).

import { signal } from '@preact/signals';
import type { DObj, DPage, Mat, Unit } from '../../shared/design';
import { PT_PER, findObj } from '../../shared/design';
import { hitTest, pageBox, unionBoxes, objPath, type Box } from '../../design/render';
import { mul, ap, inv } from '../../design/shapes';
import { view, page, design, snap, env, sel, clipEdit } from './state';
import { toSubs } from '../../design/nodes';

export interface ViewTf { s: number; ox: number; oy: number; w: number; h: number }

/** The current transform from page points to CSS pixels of the drawing area. */
export const vt = signal<ViewTf>({ s: 1, ox: 0, oy: 0, w: 800, h: 600 });

export function computeView(w: number, h: number): ViewTf {
  const p = page.value;
  const v = view.value;
  if (!p) return { s: 1, ox: 0, oy: 0, w, h };
  if (!v.zoom) {
    const s = Math.max(0.01, Math.min((w - 48) / p.w, (h - 48) / p.h));
    return { s, ox: w / 2 - (p.w / 2) * s, oy: h / 2 - (p.h / 2) * s, w, h };
  }
  return { s: v.zoom, ox: w / 2 - v.x * v.zoom, oy: h / 2 - v.y * v.zoom, w, h };
}

export const toPage = (sx: number, sy: number, t = vt.value): [number, number] => [(sx - t.ox) / t.s, (sy - t.oy) / t.s];
export const toScreen = (x: number, y: number, t = vt.value): [number, number] => [x * t.s + t.ox, y * t.s + t.oy];
// Tests convert page points to the overlay's pixels with these.
if ((globalThis as any).__oexDesign) Object.assign((globalThis as any).__oexDesign, { toScreen, toPage });

/** Zooms by a factor around a screen point (the centre when none). */
export function zoomBy(f: number, sx?: number, sy?: number) {
  const t = vt.value;
  const cx = sx ?? t.w / 2, cy = sy ?? t.h / 2;
  const [px, py] = toPage(cx, cy, t);
  const s = Math.max(0.02, Math.min(256, t.s * f));
  // Keep the page point under (cx, cy).
  const x = px - (cx - t.w / 2) / s, y = py - (cy - t.h / 2) / s;
  view.value = { zoom: s, x, y };
}

export function zoomTo(b: Box | null, margin = 24) {
  const t = vt.value;
  if (!b || !(b.w > 0 || b.h > 0)) return;
  const s = Math.max(0.02, Math.min(256, Math.min((t.w - margin * 2) / Math.max(b.w, 1), (t.h - margin * 2) / Math.max(b.h, 1))));
  view.value = { zoom: s, x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

export const zoomFit = () => (view.value = { zoom: 0, x: 0, y: 0 });
/** "100%": one point is 1⅓ CSS pixels, as print size shows on a 96 dpi screen. */
export function zoomActual() {
  const t = vt.value;
  const [x, y] = toPage(t.w / 2, t.h / 2);
  view.value = { zoom: 96 / 72, x, y };
}
export function panBy(dx: number, dy: number) {
  const t = vt.value;
  const [x, y] = toPage(t.w / 2 - dx, t.h / 2 - dy);
  view.value = { zoom: t.s, x, y };
}

// ---------------------------------------------------------------- hit testing

let probe: CanvasRenderingContext2D | null = null;
export function probeCtx(): CanvasRenderingContext2D {
  if (!probe) probe = document.createElement('canvas').getContext('2d')!;
  return probe;
}

/** Objects of the page that can be picked, topmost first: [object, parents]. */
export function pickable(p: DPage): { obj: DObj; parents: DObj[]; layer: string }[] {
  const out: { obj: DObj; parents: DObj[]; layer: string }[] = [];
  const editing = clipEdit.value ? findObj(p, clipEdit.value) : null;
  if (editing && editing.obj.type === 'clip') {
    const clip = editing.obj;
    for (const o of [...clip.contents].reverse()) if (!o.locked && !o.hidden) out.push({ obj: o, parents: [...editing.parents, clip], layer: editing.layer.id });
    return out;
  }
  for (const l of [...p.layers].reverse()) {
    if (!l.visible || l.locked) continue;
    for (const o of [...l.objects].reverse()) if (!o.locked && !o.hidden) out.push({ obj: o, parents: [], layer: l.id });
  }
  return out;
}

/** The topmost object under a page point; `deep` reaches inside groups (Ctrl+click). */
export function objectAt(x: number, y: number, deep = false): { obj: DObj; parents: DObj[] } | null {
  const p = page.value;
  if (!p || !design.value) return null;
  const e = env(p);
  const tol = 4 / vt.value.s;
  const ctx = probeCtx();
  for (const { obj, parents: ps } of pickable(p)) {
    const pm = ps.reduce<Mat>((m, q) => mul(m, q.tf), [1, 0, 0, 1, 0, 0]);
    if (!hitTest(ctx, obj, e, x, y, tol, pm)) continue;
    if (!deep || (obj.type !== 'group' && obj.type !== 'clip')) return { obj, parents: ps };
    // Down into groups to the object itself.
    let cur: DObj = obj, parents: DObj[] = ps, m: Mat = pm;
    for (;;) {
      const kids = cur.type === 'group' ? cur.children : cur.type === 'clip' ? [...cur.contents, cur.container] : null;
      if (!kids) break;
      const mm = mul(m, cur.tf);
      const hit = [...kids].reverse().find((k) => hitTest(ctx, k, e, x, y, tol, mm));
      if (!hit) break;
      parents = [...parents, cur];
      m = mm;
      cur = hit;
    }
    return { obj: cur, parents };
  }
  return null;
}

/** The topmost shape whose outline passes near a page point (not its inside): text goes along it. */
export function outlineAt(x: number, y: number): DObj | null {
  const p = page.value;
  if (!p || !design.value) return null;
  const e = env(p);
  const ctx = probeCtx();
  const tol = 5 / vt.value.s;
  for (const { obj } of pickable(p)) {
    if (obj.type === 'text' || obj.type === 'image' || obj.type === 'group' || obj.type === 'table' || obj.type === 'barcode' || obj.type === 'clip' || obj.type === 'effect') continue;
    const path = objPath(obj, e);
    if (!path) continue;
    const [lx, ly] = ap(inv(obj.tf), x, y);
    const k = Math.sqrt(Math.abs(obj.tf[0] * obj.tf[3] - obj.tf[1] * obj.tf[2])) || 1;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.lineWidth = (2 * tol) / k;
    const on = ctx.isPointInStroke(path, lx, ly);
    ctx.restore();
    if (on) return obj;
  }
  return null;
}

export function boxOf(o: DObj, parents: DObj[] = []): Box {
  const p = page.value!;
  return pageBox(o, env(p), parents.reduce<Mat>((m, par) => mul(m, par.tf), [1, 0, 0, 1, 0, 0]));
}

/** Objects inside a page rectangle (wholly, or touching with `touch`). */
export function objectsIn(r: Box, touch = false): string[] {
  const p = page.value;
  if (!p) return [];
  const out: string[] = [];
  for (const { obj, parents } of pickable(p)) {
    const b = boxOf(obj, parents);
    const inside = b.x >= r.x && b.y >= r.y && b.x + b.w <= r.x + r.w && b.y + b.h <= r.y + r.h;
    const touching = b.x <= r.x + r.w && b.x + b.w >= r.x && b.y <= r.y + r.h && b.y + b.h >= r.y;
    if (touch ? touching : inside) out.push(obj.id);
  }
  return out.reverse();
}

export function allObjectsBox(): Box | null {
  const p = page.value;
  if (!p) return null;
  const bs = pickable(p).map(({ obj }) => boxOf(obj)).filter((b) => isFinite(b.x));
  return bs.length ? unionBoxes(bs) : null;
}

// ---------------------------------------------------------------- snapping

export interface SnapMark { x?: number; y?: number; kind: string }
export const snapMarks = signal<SnapMark[]>([]);

interface Targets { xs: { v: number; kind: string }[]; ys: { v: number; kind: string }[]; pts: { x: number; y: number; kind: string }[] }
let targetCache: { key: string; t: Targets } | null = null;

function targets(exclude: Set<string>): Targets {
  const p = page.value!, d = design.value!;
  // Pages are new objects after every change, so the page itself tells when to look again.
  const sig = `${JSON.stringify(snap.value)}|${[...exclude].join(',')}`;
  if (targetCache && targetCache.key === sig && targetDoc === p && targetDesign === d) return targetCache.t;
  const t: Targets = { xs: [], ys: [], pts: [] };
  const sn = snap.value;
  if (sn.page) {
    t.xs.push({ v: 0, kind: 'page' }, { v: p.w / 2, kind: 'page centre' }, { v: p.w, kind: 'page' });
    t.ys.push({ v: 0, kind: 'page' }, { v: p.h / 2, kind: 'page centre' }, { v: p.h, kind: 'page' });
  }
  if (sn.guides) for (const g of [...(p.guides ?? []), ...d.guides]) (g.axis === 'x' ? t.xs : t.ys).push({ v: g.at, kind: 'guide' });
  if (sn.objects || sn.nodes) {
    for (const { obj } of pickable(p)) {
      if (exclude.has(obj.id)) continue;
      const b = boxOf(obj);
      if (!isFinite(b.x)) continue;
      if (sn.objects) {
        t.xs.push({ v: b.x, kind: 'edge' }, { v: b.x + b.w / 2, kind: 'centre' }, { v: b.x + b.w, kind: 'edge' });
        t.ys.push({ v: b.y, kind: 'edge' }, { v: b.y + b.h / 2, kind: 'centre' }, { v: b.y + b.h, kind: 'edge' });
      }
      if (sn.nodes && obj.type === 'path') {
        for (const s of toSubs(obj.d)) for (const n of s.nodes) {
          const m = obj.tf;
          t.pts.push({ x: m[0] * n.p[0] + m[2] * n.p[1] + m[4], y: m[1] * n.p[0] + m[3] * n.p[1] + m[5], kind: 'node' });
        }
      }
    }
  }
  targetCache = { key: sig, t };
  targetDoc = p;
  targetDesign = d;
  return t;
}
let targetDoc: DPage | null = null;
let targetDesign: unknown = null;

const gridOn = () => snap.value.grid || !!design.value?.grid.snap;

/** Snaps a page point; returns the point and the marks to show. */
export function snapPoint(x: number, y: number, exclude: Set<string> = new Set(sel.value), off = false): [number, number] {
  if (off || !page.value || !design.value) {
    snapMarks.value = [];
    return [x, y];
  }
  const tol = 8 / vt.value.s;
  const t = targets(exclude);
  const marks: SnapMark[] = [];
  // Nodes first (both axes at once).
  let best = Infinity, bp: { x: number; y: number } | null = null;
  for (const p of t.pts) {
    const dd = Math.hypot(p.x - x, p.y - y);
    if (dd < tol && dd < best) {
      best = dd;
      bp = p;
    }
  }
  if (bp) {
    snapMarks.value = [{ x: bp.x, y: bp.y, kind: 'node' }];
    return [bp.x, bp.y];
  }
  let sx = x, sy = y;
  const nx = nearest(t.xs, x, tol), ny = nearest(t.ys, y, tol);
  if (nx) {
    sx = nx.v;
    marks.push({ x: nx.v, kind: nx.kind });
  } else if (gridOn()) sx = Math.round(x / design.value.grid.x) * design.value.grid.x;
  if (ny) {
    sy = ny.v;
    marks.push({ y: ny.v, kind: ny.kind });
  } else if (gridOn()) sy = Math.round(y / design.value.grid.y) * design.value.grid.y;
  snapMarks.value = marks;
  return [sx, sy];
}

/** Snaps a box being moved by (dx, dy): its edges and centre to the targets; returns the corrected move. */
export function snapBox(b: Box, dx: number, dy: number, exclude: Set<string>, off = false): [number, number] {
  if (off || !page.value || !design.value) {
    snapMarks.value = [];
    return [dx, dy];
  }
  const tol = 8 / vt.value.s;
  const t = targets(exclude);
  const marks: SnapMark[] = [];
  let bx = Infinity, rx = dx, by = Infinity, ry = dy;
  for (const k of [0, 0.5, 1]) {
    const x = b.x + dx + b.w * k, y = b.y + dy + b.h * k;
    const nx = nearest(t.xs, x, tol), ny = nearest(t.ys, y, tol);
    if (nx && Math.abs(nx.v - x) < bx) {
      bx = Math.abs(nx.v - x);
      rx = dx + nx.v - x;
      marks[0] = { x: nx.v, kind: nx.kind };
    }
    if (ny && Math.abs(ny.v - y) < by) {
      by = Math.abs(ny.v - y);
      ry = dy + ny.v - y;
      marks[1] = { y: ny.v, kind: ny.kind };
    }
  }
  if (bx === Infinity && gridOn()) rx = Math.round((b.x + dx) / design.value.grid.x) * design.value.grid.x - b.x;
  if (by === Infinity && gridOn()) ry = Math.round((b.y + dy) / design.value.grid.y) * design.value.grid.y - b.y;
  snapMarks.value = marks.filter(Boolean);
  return [rx, ry];
}

function nearest(list: { v: number; kind: string }[], v: number, tol: number) {
  let best: { v: number; kind: string } | null = null, bd = tol;
  for (const it of list) {
    const d = Math.abs(it.v - v);
    if (d <= bd) {
      bd = d;
      best = it;
    }
  }
  return best;
}

// ---------------------------------------------------------------- units

export function niceStep(unitPerPx: number, minPx = 60): number {
  const raw = unitPerPx * minPx;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

/** Nudge distance (points) for a unit: 1 mm, 0.1 in, 1 pt, 1 px … */
export function nudgeOf(u: Unit): number {
  return ({ mm: 1, cm: 0.1, in: 0.1, pt: 1, px: 1, pc: 0.5 } as Record<Unit, number>)[u] * PT_PER[u];
}
