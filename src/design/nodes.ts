// Nodes of curves for the shape tool: path data as sub-paths of nodes with their control handles, and the edits
// on them — move, add (splitting a segment), delete, break, join, to line, to curve, cusp/smooth/symmetric,
// reverse, close and open.

import { parsePath, toPathData, type Seg } from '../engine/anim/geom';

export type P = [number, number];
export interface Node {
  p: P;
  /** The handle towards the previous node, and towards the next one (absent: a straight segment that side). */
  hin?: P;
  hout?: P;
  type: 'cusp' | 'smooth' | 'symmetric';
}
export interface Sub { nodes: Node[]; closed: boolean }

const near = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;

export function toSubs(d: string): Sub[] {
  const out: Sub[] = [];
  let cur: Sub | null = null;
  for (const s of parsePath(d) as Seg[]) {
    if (s.c === 'M') {
      cur = { nodes: [{ p: [s.x, s.y], type: 'cusp' }], closed: false };
      out.push(cur);
    } else if (s.c === 'L' && cur) cur.nodes.push({ p: [s.x, s.y], type: 'cusp' });
    else if (s.c === 'C' && cur) {
      const last = cur.nodes[cur.nodes.length - 1];
      last.hout = [s.x1, s.y1];
      cur.nodes.push({ p: [s.x, s.y], hin: [s.x2, s.y2], type: 'cusp' });
    } else if (s.c === 'Z' && cur) {
      cur.closed = true;
      // A closing segment that came back to the first node: merge the two.
      const first = cur.nodes[0], last = cur.nodes[cur.nodes.length - 1];
      if (cur.nodes.length > 1 && near(first.p, last.p)) {
        first.hin = last.hin;
        cur.nodes.pop();
      }
    }
  }
  // Smooth where the handles line up with the node.
  for (const sub of out) for (const n of sub.nodes) {
    if (n.hin && n.hout) {
      const a = [n.p[0] - n.hin[0], n.p[1] - n.hin[1]], b = [n.hout[0] - n.p[0], n.hout[1] - n.p[1]];
      const la = Math.hypot(a[0], a[1]), lb = Math.hypot(b[0], b[1]);
      if (la > 1e-6 && lb > 1e-6 && Math.abs((a[0] * b[1] - a[1] * b[0]) / (la * lb)) < 0.01 && a[0] * b[0] + a[1] * b[1] > 0) n.type = Math.abs(la - lb) < 0.01 ? 'symmetric' : 'smooth';
    }
  }
  return out;
}

export function fromSubs(subs: Sub[]): string {
  const segs: Seg[] = [];
  for (const sub of subs) {
    const ns = sub.nodes;
    if (!ns.length) continue;
    segs.push({ c: 'M', x: ns[0].p[0], y: ns[0].p[1] });
    const seg = (a: Node, b: Node) => {
      if (a.hout || b.hin) {
        const c1 = a.hout ?? a.p, c2 = b.hin ?? b.p;
        segs.push({ c: 'C', x1: c1[0], y1: c1[1], x2: c2[0], y2: c2[1], x: b.p[0], y: b.p[1] });
      } else segs.push({ c: 'L', x: b.p[0], y: b.p[1] });
    };
    for (let i = 1; i < ns.length; i++) seg(ns[i - 1], ns[i]);
    if (sub.closed) {
      if (ns.length > 1 && (ns[ns.length - 1].hout || ns[0].hin)) seg(ns[ns.length - 1], ns[0]);
      segs.push({ c: 'Z' });
    }
  }
  return toPathData(segs, 3);
}

/** Moves a node with its handles. */
export function moveNode(n: Node, dx: number, dy: number) {
  n.p = [n.p[0] + dx, n.p[1] + dy];
  if (n.hin) n.hin = [n.hin[0] + dx, n.hin[1] + dy];
  if (n.hout) n.hout = [n.hout[0] + dx, n.hout[1] + dy];
}

/** Moves one handle; smooth nodes keep the other in line, symmetric ones mirror it. */
export function moveHandle(n: Node, which: 'hin' | 'hout', to: P) {
  n[which] = to;
  const other = which === 'hin' ? 'hout' : 'hin';
  const o = n[other];
  if (!o || n.type === 'cusp') return;
  const v = [n.p[0] - to[0], n.p[1] - to[1]], len = Math.hypot(v[0], v[1]) || 1;
  const keep = n.type === 'symmetric' ? len : Math.hypot(o[0] - n.p[0], o[1] - n.p[1]);
  n[other] = [n.p[0] + (v[0] / len) * keep, n.p[1] + (v[1] / len) * keep];
}

const lerp = (a: P, b: P, t: number): P => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** The segment after node i, as four points (a straight segment's controls on its ends). */
export function segment(sub: Sub, i: number): [P, P, P, P] | null {
  const a = sub.nodes[i], b = sub.nodes[(i + 1) % sub.nodes.length];
  if (!a || !b || (i === sub.nodes.length - 1 && !sub.closed)) return null;
  return [a.p, a.hout ?? a.p, b.hin ?? b.p, b.p];
}

export function pointOn(s: [P, P, P, P], t: number): P {
  const ab = lerp(s[0], s[1], t), bc = lerp(s[1], s[2], t), cd = lerp(s[2], s[3], t);
  return lerp(lerp(ab, bc, t), lerp(bc, cd, t), t);
}

/** The nearest point on a sub-path's segments: which segment, where (t) and how far. */
export function nearestOnSub(sub: Sub, x: number, y: number): { seg: number; t: number; dist: number; p: P } | null {
  let best: { seg: number; t: number; dist: number; p: P } | null = null;
  for (let i = 0; i < sub.nodes.length; i++) {
    const s = segment(sub, i);
    if (!s) continue;
    for (let k = 0; k <= 64; k++) {
      const t = k / 64;
      const p = pointOn(s, t);
      const d = Math.hypot(p[0] - x, p[1] - y);
      if (!best || d < best.dist) best = { seg: i, t, dist: d, p };
    }
  }
  if (best) {
    // Refine around the best sample.
    const s = segment(sub, best.seg)!;
    let lo = Math.max(0, best.t - 1 / 64), hi = Math.min(1, best.t + 1 / 64);
    for (let k = 0; k < 20; k++) {
      const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
      const d1 = Math.hypot(pointOn(s, m1)[0] - x, pointOn(s, m1)[1] - y), d2 = Math.hypot(pointOn(s, m2)[0] - x, pointOn(s, m2)[1] - y);
      if (d1 < d2) hi = m2;
      else lo = m1;
    }
    const t = (lo + hi) / 2, p = pointOn(s, t);
    best = { seg: best.seg, t, dist: Math.hypot(p[0] - x, p[1] - y), p };
  }
  return best;
}

/** Adds a node on segment i at t (the curve keeps its shape: de Casteljau). */
export function addNode(sub: Sub, i: number, t: number): number {
  const s = segment(sub, i);
  if (!s) return -1;
  const a = sub.nodes[i], b = sub.nodes[(i + 1) % sub.nodes.length];
  const straight = !a.hout && !b.hin;
  const p01 = lerp(s[0], s[1], t), p12 = lerp(s[1], s[2], t), p23 = lerp(s[2], s[3], t);
  const p012 = lerp(p01, p12, t), p123 = lerp(p12, p23, t), mid = lerp(p012, p123, t);
  const n: Node = straight ? { p: mid, type: 'cusp' } : { p: mid, hin: p012, hout: p123, type: 'smooth' };
  if (!straight) {
    a.hout = p01;
    b.hin = p23;
  }
  sub.nodes.splice(i + 1, 0, n);
  return i + 1;
}

export function deleteNode(subs: Sub[], si: number, ni: number) {
  const sub = subs[si];
  sub.nodes.splice(ni, 1);
  if (sub.nodes.length < (sub.closed ? 2 : 1)) subs.splice(si, 1);
}

/** Breaks a sub-path at a node into two ends (a closed one opens there). */
export function breakAt(subs: Sub[], si: number, ni: number) {
  const sub = subs[si];
  const n = sub.nodes[ni];
  if (sub.closed) {
    const nodes = [...sub.nodes.slice(ni), ...sub.nodes.slice(0, ni)];
    const end: Node = { p: [...n.p] as P, hin: n.hin ? ([...n.hin] as P) : undefined, type: 'cusp' };
    nodes[0] = { p: n.p, hout: n.hout, type: 'cusp' };
    nodes.push(end);
    subs[si] = { nodes, closed: false };
    return;
  }
  if (ni === 0 || ni === sub.nodes.length - 1) return;
  const a = sub.nodes.slice(0, ni + 1), b = sub.nodes.slice(ni);
  a[a.length - 1] = { p: n.p, hin: n.hin, type: 'cusp' };
  b[0] = { p: [...n.p] as P, hout: n.hout, type: 'cusp' };
  subs.splice(si, 1, { nodes: a, closed: false }, { nodes: b, closed: false });
}

/** Joins two end nodes (of one open sub-path: closes it; of two: makes one). */
export function join(subs: Sub[], a: [number, number], b: [number, number]) {
  const [sa, na] = a, [sb, nb] = b;
  const A = subs[sa], B = subs[sb];
  if (!A || !B || A.closed || B.closed) return;
  const endA = na === A.nodes.length - 1, startA = na === 0, endB = nb === B.nodes.length - 1, startB = nb === 0;
  if (sa === sb) {
    if ((startA && endB) || (endA && startB)) {
      const first = A.nodes[0], last = A.nodes[A.nodes.length - 1];
      first.p = lerp(first.p, last.p, 0.5);
      first.hin = last.hin;
      A.nodes.pop();
      A.closed = true;
    }
    return;
  }
  let an = A.nodes, bn = B.nodes;
  if (startA) an = reverseNodes(an);
  if (endB) bn = reverseNodes(bn);
  if (!(endA || startA) || !(startB || endB)) return;
  const m = an[an.length - 1], f = bn[0];
  m.p = lerp(m.p, f.p, 0.5);
  m.hout = f.hout;
  const merged: Sub = { nodes: [...an, ...bn.slice(1)], closed: false };
  const keep = subs.filter((_, i) => i !== sa && i !== sb);
  subs.length = 0;
  subs.push(...keep, merged);
}

function reverseNodes(ns: Node[]): Node[] {
  return [...ns].reverse().map((n) => ({ ...n, hin: n.hout, hout: n.hin }));
}

export function reverse(sub: Sub) {
  sub.nodes = reverseNodes(sub.nodes);
}

/** The segment after node i straight. */
export function toLine(sub: Sub, i: number) {
  const a = sub.nodes[i], b = sub.nodes[(i + 1) % sub.nodes.length];
  if (!a || !b) return;
  delete a.hout;
  delete b.hin;
  a.type = b.type = 'cusp';
}

/** The segment after node i a curve (handles a third of the way along). */
export function toCurve(sub: Sub, i: number) {
  const a = sub.nodes[i], b = sub.nodes[(i + 1) % sub.nodes.length];
  if (!a || !b) return;
  if (!a.hout) a.hout = lerp(a.p, b.p, 1 / 3);
  if (!b.hin) b.hin = lerp(a.p, b.p, 2 / 3);
}

export function setType(sub: Sub, i: number, type: Node['type']) {
  const n = sub.nodes[i];
  if (!n) return;
  n.type = type;
  if (type === 'cusp' || !n.hin || !n.hout) return;
  // Line the handles up through the node (symmetric: equal lengths).
  const a = [n.p[0] - n.hin[0], n.p[1] - n.hin[1]], b = [n.hout[0] - n.p[0], n.hout[1] - n.p[1]];
  const dir = [a[0] + b[0], a[1] + b[1]], dl = Math.hypot(dir[0], dir[1]) || 1;
  const la = Math.hypot(a[0], a[1]), lb = Math.hypot(b[0], b[1]);
  const len = type === 'symmetric' ? (la + lb) / 2 : 0;
  n.hin = [n.p[0] - (dir[0] / dl) * (len || la), n.p[1] - (dir[1] / dl) * (len || la)];
  n.hout = [n.p[0] + (dir[0] / dl) * (len || lb), n.p[1] + (dir[1] / dl) * (len || lb)];
}
