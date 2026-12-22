// Live effects of design objects, worked out from their sources whenever they change: blends between two
// shapes, contours, extrusions, envelopes, distortions (push-pull, zipper, twister) and perspective.
// The results are plain path objects in the effect's own coordinates, drawn and exported like any other.

import { parsePath, toPathData, segBounds, fitCurve, type Seg } from '../engine/anim/geom';
import { morphPair, morphAt } from '../engine/anim/geom';
import { newId } from '../shared/model';
import type { DColor, DEffect, DFill, DObj, DOutline, DPath } from '../shared/design';
import { hexRgb } from '../shared/design';
import { shapeD, transformD } from './shapes';
import * as ops from './paperops';

/** A source's outline in the effect's coordinates (null for objects without a shape of their own). */
export function sourceD(o: DObj): string | null {
  const d = shapeD(o);
  return d ? transformD(d, o.tf) : null;
}

export function lerpColor(a: DColor, b: DColor, t: number): DColor {
  const [r1, g1, b1] = hexRgb(a.rgb), [r2, g2, b2] = hexRgb(b.rgb);
  const m = (x: number, y: number) => Math.round(x + (y - x) * t);
  const rgb = '#' + [m(r1, r2), m(g1, g2), m(b1, b2)].map((v) => v.toString(16).padStart(2, '0')).join('');
  const out: DColor = { rgb };
  if (a.cmyk && b.cmyk) out.cmyk = a.cmyk.map((v, i) => Math.round(v + (b.cmyk![i] - v) * t)) as [number, number, number, number];
  return out;
}

function lerpFill(a: DFill | undefined, b: DFill | undefined, t: number): DFill {
  if (a?.kind === 'solid' && b?.kind === 'solid') return { kind: 'solid', color: lerpColor(a.color, b.color, t) };
  return t < 0.5 ? a ?? { kind: 'none' } : b ?? { kind: 'none' };
}
function lerpOutline(a: DOutline | null | undefined, b: DOutline | null | undefined, t: number): DOutline | null {
  if (a && b) return { ...a, width: a.width + (b.width - a.width) * t, color: lerpColor(a.color, b.color, t) };
  return t < 0.5 ? a ?? null : b ?? null;
}

const pathObj = (d: string, fill: DFill | undefined, outline: DOutline | null | undefined, name: string): DPath => ({ id: newId('DO'), type: 'path', tf: [1, 0, 0, 1, 0, 0], d, fill: fill ?? { kind: 'none' }, outline: outline ?? null, name });

/** A path under a point map. Each segment (closing lines too) is sampled about every `step` and fitted again on its
 *  own, so corners stay corners; with `lines`, straight segments stay straight (a perspective keeps lines). */
export function warpPathD(d: string, f: (x: number, y: number) => [number, number], lines: boolean, step: number): string {
  const out: Seg[] = [];
  let x = 0, y = 0, sx = 0, sy = 0;
  const run = (pts: [number, number][]) => {
    for (const q of fitCurve(pts.map(([px, py]) => f(px, py)), 0.2, false)) if (q.c !== 'M') out.push(q);
  };
  const count = (len: number) => Math.max(4, Math.min(400, Math.ceil(len / Math.max(1e-6, step))));
  for (const g of parsePath(d)) {
    if (g.c === 'M') {
      x = sx = g.x;
      y = sy = g.y;
      const [mx, my] = f(x, y);
      out.push({ c: 'M', x: mx, y: my });
    } else if (g.c === 'L' || g.c === 'Z') {
      const [ex, ey] = g.c === 'Z' ? [sx, sy] : [g.x, g.y];
      const len = Math.hypot(ex - x, ey - y);
      if (lines) {
        if (g.c === 'L') {
          const [lx, ly] = f(ex, ey);
          out.push({ c: 'L', x: lx, y: ly });
        }
      } else if (len > 1e-9) {
        const n = count(len), pts: [number, number][] = [];
        for (let i = 0; i <= n; i++) pts.push([x + ((ex - x) * i) / n, y + ((ey - y) * i) / n]);
        run(pts);
      }
      if (g.c === 'Z') out.push({ c: 'Z' });
      x = ex;
      y = ey;
    } else {
      const len = Math.hypot(g.x1 - x, g.y1 - y) + Math.hypot(g.x2 - g.x1, g.y2 - g.y1) + Math.hypot(g.x - g.x2, g.y - g.y2);
      const n = count(len), pts: [number, number][] = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n, u = 1 - t;
        pts.push([u * u * u * x + 3 * u * u * t * g.x1 + 3 * u * t * t * g.x2 + t * t * t * g.x, u * u * u * y + 3 * u * u * t * g.y1 + 3 * u * t * t * g.y2 + t * t * t * g.y]);
      }
      run(pts);
      x = g.x;
      y = g.y;
    }
  }
  return toPathData(out, 3);
}

function boxOf(d: string) {
  const b = segBounds(parsePath(d)).box() ?? { x: 0, y: 0, w: 1, h: 1 };
  return { x: b.x, y: b.y, w: b.w || 1, h: b.h || 1 };
}

/** The objects an effect shows, in drawing order (behind first); its sources are drawn by the caller where they belong. */
export function effectObjects(e: DEffect): { behind: DObj[]; front: DObj[]; hideSources?: boolean } {
  const fx = e.effect;
  const src = e.sources;
  switch (fx.kind) {
    case 'blend': {
      if (src.length < 2) return { behind: [], front: [] };
      const [a, b] = src;
      const da = sourceD(a), db = sourceD(b);
      if (!da || !db) return { behind: [], front: [] };
      const pair = morphPair(da, db);
      const out: DObj[] = [];
      const n = Math.max(1, Math.min(500, Math.round(fx.steps)));
      const acc = fx.accelerate ?? 0;
      for (let i = 1; i <= n; i++) {
        let t = i / (n + 1);
        if (acc) t = acc > 0 ? Math.pow(t, 1 + acc * 3) : 1 - Math.pow(1 - t, 1 - acc * 3);
        let d = morphAt(pair, t);
        if (fx.rotate) {
          const bx = boxOf(d);
          const ang = fx.rotate * t;
          const c = Math.cos((ang * Math.PI) / 180), s = Math.sin((ang * Math.PI) / 180), cx = bx.x + bx.w / 2, cy = bx.y + bx.h / 2;
          d = transformD(d, [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy]);
        }
        out.push(pathObj(d, lerpFill(a.fill, b.fill, t), lerpOutline(a.outline, b.outline, t), `Blend ${i}`));
      }
      return { behind: [], front: out };
    }
    case 'contour': {
      const s = src[0];
      const d = s && sourceD(s);
      if (!d) return { behind: [], front: [] };
      const n = Math.max(1, Math.min(200, Math.round(fx.steps)));
      const sign = fx.direction === 'inside' ? -1 : 1;
      const from = s.fill?.kind === 'solid' ? s.fill.color : fx.color ?? { rgb: '#ffffff' };
      const to = fx.fillTo ?? from;
      const out: DObj[] = [];
      for (let i = 1; i <= n; i++) {
        const od = ops.offset(d, sign * fx.offset * i, 'round');
        if (!od) break;
        const t = i / n;
        out.push(pathObj(od, { kind: 'solid', color: lerpColor(from, to, t) }, s.outline ? { ...s.outline, color: fx.color ?? s.outline.color } : null, `Contour ${i}`));
      }
      // Outside contours lie behind (largest first); inside ones on top (smallest last).
      return sign > 0 ? { behind: out.reverse(), front: [] } : { behind: [], front: out };
    }
    case 'extrude': {
      const s = src[0];
      const d = s && sourceD(s);
      if (!d) return { behind: [], front: [] };
      const steps = Math.max(2, Math.min(120, Math.round(fx.depth)));
      const dx = Math.cos((fx.angle * Math.PI) / 180) * fx.depth, dy = Math.sin((fx.angle * Math.PI) / 180) * fx.depth;
      const base = fx.color ?? (s.fill?.kind === 'solid' ? s.fill.color : { rgb: '#808080' });
      const shade = fx.shade ?? { rgb: '#000000' };
      const out: DObj[] = [];
      for (let i = steps; i >= 1; i--) {
        const t = i / steps;
        const k = fx.perspective ? 1 - 0.3 * t : 1;
        const bx = boxOf(d);
        const cx = bx.x + bx.w / 2, cy = bx.y + bx.h / 2;
        const m: [number, number, number, number, number, number] = [k, 0, 0, k, cx - k * cx + dx * t, cy - k * cy + dy * t];
        out.push(pathObj(transformD(d, m), { kind: 'solid', color: lerpColor(base, shade, t * 0.7) }, null, `Extrude ${i}`));
      }
      return { behind: out, front: [] };
    }
    case 'envelope':
    case 'distort':
    case 'perspective': {
      const out: DObj[] = [];
      const all = src.map(sourceD).filter(Boolean) as string[];
      const bx = boxOf(all.join(''));
      // Samples close enough for the finest detail of the warp (a zipper's teeth).
      const step = Math.hypot(bx.w, bx.h) / (fx.kind === 'distort' && fx.mode === 'zipper' ? Math.max(48, (fx.frequency ?? 20) * 8) : 48);
      src.forEach((s, i) => {
        const d = all[i];
        if (!d) return;
        out.push(pathObj(warpPathD(d, (x, y) => warp(fx, x, y, bx), fx.kind === 'perspective', step), s.fill, s.outline, `${fx.kind} ${i + 1}`));
      });
      return { behind: [], front: out, hideSources: true };
    }
    default:
      return { behind: [], front: [] };
  }
}

/** How far an envelope's side bends along it (0–1 across the side): straight lines to a moved middle node, one
 *  arc, or two arcs (an S). */
export function envelopeBow(mode: string, t: number): number {
  if (mode === 'straight') return 1 - Math.abs(2 * t - 1);
  if (mode === 'double-arc') return Math.sin(2 * Math.PI * t);
  return Math.sin(Math.PI * t);
}

/** The unit square to a quadrilateral (corners in order round it), as a projective map. */
export function squareToQuad(c: number[][], u: number, v: number): [number, number] {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = c;
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  let a, b, d, e, g = 0, h = 0;
  if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) {
    a = x1 - x0; b = x3 - x0; d = y1 - y0; e = y3 - y0;
  } else {
    const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
    const den = dx1 * dy2 - dx2 * dy1 || 1e-9;
    g = (sx * dy2 - dx2 * sy) / den;
    h = (dx1 * sy - sx * dy1) / den;
    a = x1 - x0 + g * x1; b = x3 - x0 + h * x3; d = y1 - y0 + g * y1; e = y3 - y0 + h * y3;
  }
  const w = g * u + h * v + 1 || 1e-9;
  return [(a * u + b * v + x0) / w, (d * u + e * v + y0) / w];
}

/** The box an effect's sources fill (the effect's own coordinates): envelopes and perspective bend this box. */
export function effectBox(e: DEffect): { x: number; y: number; w: number; h: number } | null {
  const all = e.sources.map(sourceD).filter(Boolean) as string[];
  if (!all.length) return null;
  const b = boxOf(all.join(''));
  return b.w > 0 && b.h > 0 ? b : null;
}

/** Where a point goes under an envelope, distortion or perspective of a box. */
export function warp(fx: DEffect['effect'], x: number, y: number, b: { x: number; y: number; w: number; h: number }): [number, number] {
  const u = (x - b.x) / b.w, v = (y - b.y) / b.h;
  if (fx.kind === 'envelope') {
    const bow = (t: number) => envelopeBow(fx.mode, t);
    const top = -fx.top * bow(u), bottom = fx.bottom * bow(u), left = -fx.left * bow(v), right = fx.right * bow(v);
    return [x + left * (1 - u) + right * u, y + top * (1 - v) + bottom * v];
  }
  if (fx.kind === 'perspective') {
    // A true perspective (straight lines stay straight): the box's corners go to the four corners, given as
    // fractions of the box (top left, top right, bottom right, bottom left).
    const c = fx.corners.map(([cx, cy]) => [b.x + cx * b.w, b.y + cy * b.h]);
    return squareToQuad(c, u, v);
  }
  if (fx.kind === 'distort') {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const dx = x - cx, dy = y - cy, r = Math.hypot(dx, dy) || 1;
    const R = Math.hypot(b.w, b.h) / 2;
    if (fx.mode === 'push-pull') {
      const k = 1 + (fx.amount / 100) * (r / R);
      return [cx + dx * k, cy + dy * k];
    }
    if (fx.mode === 'twister') {
      const a = ((fx.amount * Math.PI) / 180) * (1 - r / R);
      const c = Math.cos(a), s = Math.sin(a);
      return [cx + dx * c - dy * s, cy + dx * s + dy * c];
    }
    // Zipper: a zigzag across the outline.
    const freq = fx.frequency ?? 20;
    const z = Math.sin(((x + y) / Math.max(1, R)) * freq * Math.PI) * (fx.amount / 10);
    return [x + (dx / r) * z, y + (dy / r) * z];
  }
  return [x, y];
}
