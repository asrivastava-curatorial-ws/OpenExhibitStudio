// Sculpting: brushes that push, inflate, smooth, flatten, pinch and grab the points of a mesh under a circle, with
// a soft edge. Works on a "sculpt mesh": the points that share a place moved together, so seams do not tear.

import * as THREE from 'three';

export type Brush = 'draw' | 'inflate' | 'smooth' | 'flatten' | 'pinch' | 'grab' | 'crease';
export const BRUSHES: [Brush, string][] = [['draw', 'Draw'], ['inflate', 'Inflate'], ['smooth', 'Smooth'], ['flatten', 'Flatten'], ['pinch', 'Pinch'], ['crease', 'Crease'], ['grab', 'Grab']];

export interface SculptMesh {
  geometry: THREE.BufferGeometry;
  /** Each vertex's place (index into the place arrays). */
  of: Int32Array;
  members: number[][];
  /** Positions and normals of the places. */
  pos: Float32Array;
  nrm: Float32Array;
  nb: number[][];
}

/** Places (points that share a position) of a geometry, with their neighbours. The geometry must be indexed. */
export function sculptMesh(g: THREE.BufferGeometry): SculptMesh {
  const P = g.attributes.position as THREE.BufferAttribute;
  const of = new Int32Array(P.count), ids = new Map<string, number>(), members: number[][] = [];
  for (let i = 0; i < P.count; i++) {
    const k = `${Math.round(P.getX(i) * 1e5)},${Math.round(P.getY(i) * 1e5)},${Math.round(P.getZ(i) * 1e5)}`;
    let id = ids.get(k);
    if (id === undefined) { ids.set(k, (id = members.length)); members.push([]); }
    of[i] = id;
    members[id].push(i);
  }
  const n = members.length, pos = new Float32Array(n * 3);
  members.forEach((m, i) => pos.set([P.getX(m[0]), P.getY(m[0]), P.getZ(m[0])], i * 3));
  const nbs: Set<number>[] = Array.from({ length: n }, () => new Set());
  const idx = g.index!;
  for (let f = 0; f < idx.count; f += 3) {
    const a = of[idx.getX(f)], b = of[idx.getX(f + 1)], c = of[idx.getX(f + 2)];
    nbs[a].add(b); nbs[a].add(c); nbs[b].add(a); nbs[b].add(c); nbs[c].add(a); nbs[c].add(b);
  }
  const sm: SculptMesh = { geometry: g, of, members, pos, nrm: new Float32Array(n * 3), nb: nbs.map((s) => [...s]) };
  updateNormals(sm);
  return sm;
}

/** Place normals from the triangles (area weighted). */
export function updateNormals(sm: SculptMesh) {
  const N = sm.nrm.fill(0), P = sm.pos, idx = sm.geometry.index!;
  for (let f = 0; f < idx.count; f += 3) {
    const a = sm.of[idx.getX(f)] * 3, b = sm.of[idx.getX(f + 1)] * 3, c = sm.of[idx.getX(f + 2)] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const i of [a, b, c]) { N[i] += nx; N[i + 1] += ny; N[i + 2] += nz; }
  }
  for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
}

/** Writes the places back into the geometry (every vertex at its place) and its normals. */
export function writeBack(sm: SculptMesh, places?: Iterable<number>) {
  const P = sm.geometry.attributes.position as THREE.BufferAttribute;
  const list = places ? [...places] : sm.members.map((_, i) => i);
  for (const p of list) for (const v of sm.members[p]) P.setXYZ(v, sm.pos[p * 3], sm.pos[p * 3 + 1], sm.pos[p * 3 + 2]);
  P.needsUpdate = true;
  sm.geometry.computeVertexNormals();
  sm.geometry.computeBoundingSphere();
}

export interface Dab {
  brush: Brush;
  /** The middle of the brush on the surface and the surface's direction there (geometry coordinates). */
  centre: THREE.Vector3;
  normal: THREE.Vector3;
  radius: number;
  strength: number;
  invert?: boolean;
  /** Grab: how far the brush has moved since the stroke began, and the places' positions then. */
  delta?: THREE.Vector3;
  start?: Float32Array;
  grabbed?: Map<number, number>;
}

const soft = (t: number) => (t >= 1 ? 0 : t <= 0 ? 1 : 1 - t * t * (3 - 2 * t));

/** Places within the brush, with how much the brush acts on each (1 in the middle, 0 at the rim). */
export function within(sm: SculptMesh, c: THREE.Vector3, r: number): Map<number, number> {
  const out = new Map<number, number>(), P = sm.pos;
  for (let i = 0; i < P.length / 3; i++) {
    const d = Math.hypot(P[i * 3] - c.x, P[i * 3 + 1] - c.y, P[i * 3 + 2] - c.z);
    if (d < r) out.set(i, soft(d / r));
  }
  return out;
}

/** One dab of a brush: moves the places it covers; returns them. */
export function dab(sm: SculptMesh, d: Dab): Map<number, number> {
  const P = sm.pos, N = sm.nrm;
  const sign = d.invert ? -1 : 1;
  const k = d.strength * d.radius * 0.08;
  if (d.brush === 'grab') {
    const g = d.grabbed ?? within(sm, d.centre, d.radius);
    for (const [i, f] of g) for (let a = 0; a < 3; a++) P[i * 3 + a] = d.start![i * 3 + a] + (d.delta ? d.delta.getComponent(a) : 0) * f;
    return g;
  }
  const hit = within(sm, d.centre, d.radius);
  if (d.brush === 'smooth' || d.brush === 'flatten') {
    const old = new Float32Array(P);
    for (const [i, f] of hit) {
      const w = Math.min(1, d.strength * f);
      if (d.brush === 'smooth') {
        const nb = sm.nb[i];
        if (!nb.length) continue;
        for (let a = 0; a < 3; a++) {
          let s = 0;
          for (const u of nb) s += old[u * 3 + a];
          P[i * 3 + a] += (s / nb.length - old[i * 3 + a]) * w;
        }
      } else {
        const dist = (old[i * 3] - d.centre.x) * d.normal.x + (old[i * 3 + 1] - d.centre.y) * d.normal.y + (old[i * 3 + 2] - d.centre.z) * d.normal.z;
        for (let a = 0; a < 3; a++) P[i * 3 + a] -= d.normal.getComponent(a) * dist * w * 0.5;
      }
    }
    return hit;
  }
  for (const [i, f] of hit) {
    for (let a = 0; a < 3; a++) {
      const p = i * 3 + a;
      if (d.brush === 'draw') P[p] += d.normal.getComponent(a) * k * f * sign;
      else if (d.brush === 'inflate') P[p] += N[p] * k * f * sign;
      else if (d.brush === 'pinch') P[p] += (d.centre.getComponent(a) - P[p]) * d.strength * f * 0.15 * sign;
      else if (d.brush === 'crease') P[p] += (d.centre.getComponent(a) - P[p]) * d.strength * f * 0.1 - d.normal.getComponent(a) * k * f * 0.6 * sign;
    }
  }
  return hit;
}

/** The same dab mirrored across a plane through the origin (x, y or z = 0): symmetric sculpting. */
export function mirrored(d: Dab, axis: 'x' | 'y' | 'z'): Dab {
  const m = (v: THREE.Vector3) => { const c = v.clone(); c[axis] = -c[axis]; return c; };
  return { ...d, centre: m(d.centre), normal: m(d.normal), delta: d.delta ? m(d.delta) : undefined, grabbed: undefined };
}
