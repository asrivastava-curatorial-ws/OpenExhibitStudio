// Curves the drawing tools make: uniform cubic B-splines through control points, and artistic-media strokes
// (a freehand line turned into a filled shape: a brush with tapered ends, a calligraphic nib, or pressure from
// the drawing speed).

import { toPathData, type Seg } from '../engine/anim/geom';
import * as ops from './paperops';

/** A uniform cubic B-spline through control points, as Bézier segments (clamped at both ends). */
export function bsplineD(ctrl: [number, number][], closed = false): string {
  if (ctrl.length < 2) return '';
  if (ctrl.length === 2) return `M${ctrl[0][0]} ${ctrl[0][1]}L${ctrl[1][0]} ${ctrl[1][1]}`;
  const P = closed ? [...ctrl, ctrl[0], ctrl[1], ctrl[2]] : [ctrl[0], ctrl[0], ...ctrl, ctrl[ctrl.length - 1], ctrl[ctrl.length - 1]];
  const segs: Seg[] = [];
  for (let i = 0; i + 3 < P.length; i++) {
    const [p0, p1, p2, p3] = [P[i], P[i + 1], P[i + 2], P[i + 3]];
    const s: [number, number] = [(p0[0] + 4 * p1[0] + p2[0]) / 6, (p0[1] + 4 * p1[1] + p2[1]) / 6];
    const c1: [number, number] = [(2 * p1[0] + p2[0]) / 3, (2 * p1[1] + p2[1]) / 3];
    const c2: [number, number] = [(p1[0] + 2 * p2[0]) / 3, (p1[1] + 2 * p2[1]) / 3];
    const e: [number, number] = [(p1[0] + 4 * p2[0] + p3[0]) / 6, (p1[1] + 4 * p2[1] + p3[1]) / 6];
    if (!segs.length) segs.push({ c: 'M', x: s[0], y: s[1] });
    segs.push({ c: 'C', x1: c1[0], y1: c1[1], x2: c2[0], y2: c2[1], x: e[0], y: e[1] });
  }
  if (closed) segs.push({ c: 'Z' });
  return toPathData(segs, 3);
}

/** Artistic media: a freehand stroke turned into a filled shape (brush with tapered ends, calligraphic nib,
 *  or pressure from the drawing speed). */
export function mediaShape(pts: [number, number][], kind: string, width: number, nibAngle = 45): string {
  if (pts.length < 2) return '';
  // Even spacing first.
  const even: [number, number][] = [pts[0]];
  for (const q of pts.slice(1)) {
    const l = even[even.length - 1];
    if (Math.hypot(q[0] - l[0], q[1] - l[1]) >= Math.max(0.5, width / 6)) even.push(q);
  }
  if (even.length < 2) even.push(pts[pts.length - 1]);
  const n = even.length;
  const left: [number, number][] = [], right: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = even[Math.max(0, i - 1)], b = even[Math.min(n - 1, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    const nx = -dy / L, ny = dx / L;
    const t = i / (n - 1);
    let w = width / 2;
    if (kind === 'brush') w *= Math.min(1, Math.sin(Math.PI * t) * 1.6 + 0.08);
    else if (kind === 'calligraphic') {
      const ang = Math.atan2(dy, dx) - (nibAngle * Math.PI) / 180;
      w *= Math.max(0.12, Math.abs(Math.sin(ang)));
    } else if (kind === 'pressure') {
      const sp = i > 0 ? Math.hypot(even[i][0] - even[i - 1][0], even[i][1] - even[i - 1][1]) : 1;
      w *= Math.max(0.25, Math.min(1.2, 1.4 - sp / (width * 1.5))) * Math.min(1, Math.sin(Math.PI * t) * 2 + 0.15);
    }
    left.push([even[i][0] + nx * w, even[i][1] + ny * w]);
    right.push([even[i][0] - nx * w, even[i][1] - ny * w]);
  }
  const ring = [...left, ...right.reverse()];
  const d = 'M' + ring.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L') + 'Z';
  return ops.reduceNodes(d, Math.max(0.1, width / 30)) || d;
}

