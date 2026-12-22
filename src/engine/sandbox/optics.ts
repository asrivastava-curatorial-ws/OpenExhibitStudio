// Laser light in the sandbox: rays that stop at opaque things, bounce off mirrors and bend through transparent
// ones (Snell's law, with part of the light reflected by Fresnel's rule and total internal reflection), drawn as
// glowing segments.

import type { P } from './geom';

export interface OpticBody {
  id: string;
  /** World outline (anticlockwise) or a circle. */
  poly?: P[];
  circle?: { c: P; r: number };
  /** Refractive index (0: opaque). */
  n: number;
  reflective: boolean;
}

export interface RaySeg {
  a: P;
  b: P;
  /** 0–1. */
  power: number;
}

export interface RayHit {
  body: string;
  at: P;
  power: number;
}

interface Hit {
  t: number;
  body: OpticBody;
  normal: P;
}

const EPS = 1e-6;

function hitPoly(o: P, d: P, poly: P[]): { t: number; normal: P } | null {
  let best: { t: number; normal: P } | null = null;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const den = d[0] * ey - d[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const ax = a[0] - o[0], ay = a[1] - o[1];
    const t = (ax * ey - ay * ex) / den;
    const u = (ax * d[1] - ay * d[0]) / den;
    if (t > EPS && u >= 0 && u <= 1 && (!best || t < best.t)) {
      // Outward normal of an anticlockwise edge.
      const l = Math.hypot(ex, ey) || 1;
      best = { t, normal: [ey / l, -ex / l] };
    }
  }
  return best;
}

function hitCircle(o: P, d: P, c: P, r: number): { t: number; normal: P } | null {
  const fx = o[0] - c[0], fy = o[1] - c[1];
  const b = fx * d[0] + fy * d[1];
  const cc = fx * fx + fy * fy - r * r;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  let t = -b - s;
  if (t <= EPS) t = -b + s;
  if (t <= EPS) return null;
  const px = o[0] + d[0] * t, py = o[1] + d[1] * t;
  return { t, normal: [(px - c[0]) / r, (py - c[1]) / r] };
}

function nearest(o: P, d: P, bodies: OpticBody[]): Hit | null {
  let best: Hit | null = null;
  for (const body of bodies) {
    const h = body.circle ? hitCircle(o, d, body.circle.c, body.circle.r) : body.poly ? hitPoly(o, d, body.poly) : null;
    if (h && (!best || h.t < best.t)) best = { t: h.t, body, normal: h.normal };
  }
  return best;
}

function inside(p: P, b: OpticBody): boolean {
  if (b.circle) return Math.hypot(p[0] - b.circle.c[0], p[1] - b.circle.c[1]) < b.circle.r;
  const poly = b.poly!;
  let k = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) k = !k;
  }
  return k;
}

/**
 * Traces one laser: from `o` in direction `d` (unit), as far as `reach`. Returns the beam's segments and what
 * it hit (first the things the main beam hits).
 */
export function traceLaser(o: P, d: P, reach: number, bodies: OpticBody[], maxSegments = 96): { segs: RaySeg[]; hits: RayHit[] } {
  const segs: RaySeg[] = [];
  const hits: RayHit[] = [];
  // The medium where the laser starts (a pen inside glass shines from the glass).
  const start = bodies.find((b) => b.n > 0 && inside(o, b));
  const queue: { o: P; d: P; power: number; left: number; n: number; depth: number }[] = [{ o, d, power: 1, left: reach, n: start ? start.n : 1, depth: 0 }];
  while (queue.length && segs.length < maxSegments) {
    const r = queue.shift()!;
    const h = nearest(r.o, r.d, bodies);
    if (!h || h.t > r.left) {
      segs.push({ a: r.o, b: [r.o[0] + r.d[0] * r.left, r.o[1] + r.d[1] * r.left], power: r.power });
      continue;
    }
    const p: P = [r.o[0] + r.d[0] * h.t, r.o[1] + r.d[1] * h.t];
    segs.push({ a: r.o, b: p, power: r.power });
    if (hits.length < 16) hits.push({ body: h.body.id, at: p, power: r.power });
    const left = r.left - h.t;
    if (r.depth > 24) continue;
    let nx = h.normal[0], ny = h.normal[1];
    let cosI = -(r.d[0] * nx + r.d[1] * ny);
    const entering = cosI > 0;
    if (!entering) {
      nx = -nx;
      ny = -ny;
      cosI = -cosI;
    }
    const reflect = (power: number) => {
      const rd: P = [r.d[0] + 2 * cosI * nx, r.d[1] + 2 * cosI * ny];
      if (power > 0.02) queue.push({ o: [p[0] + rd[0] * 1e-5, p[1] + rd[1] * 1e-5], d: rd, power, left, n: r.n, depth: r.depth + 1 });
    };
    if (h.body.reflective) {
      reflect(r.power * 0.92);
      continue;
    }
    if (!(h.body.n > 0)) continue;
    const n1 = r.n;
    const n2 = entering ? h.body.n : 1;
    const eta = n1 / n2;
    const sinT2 = eta * eta * (1 - cosI * cosI);
    if (sinT2 > 1) {
      reflect(r.power);
      continue;
    }
    const cosT = Math.sqrt(1 - sinT2);
    // Fresnel (Schlick) for how much reflects.
    const r0 = ((n1 - n2) / (n1 + n2)) ** 2;
    const R = r0 + (1 - r0) * Math.pow(1 - (n1 > n2 ? cosT : cosI), 5);
    reflect(r.power * R);
    const td: P = [eta * r.d[0] + (eta * cosI - cosT) * nx, eta * r.d[1] + (eta * cosI - cosT) * ny];
    const l = Math.hypot(td[0], td[1]) || 1;
    const tdn: P = [td[0] / l, td[1] / l];
    const power = r.power * (1 - R);
    if (power > 0.02) queue.push({ o: [p[0] + tdn[0] * 1e-5, p[1] + tdn[1] * 1e-5], d: tdn, power, left, n: n2, depth: r.depth + 1 });
  }
  return { segs, hits };
}
