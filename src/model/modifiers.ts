// Modifiers: changes to a mesh kept as settings and worked out from its base shape whenever they change (mirror,
// array, screw, subdivision, bevel, solidify, smooth, displace, decimate, weld), until applied. Each takes a geometry and
// gives a new one; nothing is changed in place.

import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { bevel } from './bevel';

export type Modifier =
  | { type: 'mirror'; on?: boolean; axis: 'x' | 'y' | 'z'; merge: number }
  | { type: 'array'; on?: boolean; count: number; offset: [number, number, number]; relative: boolean }
  | { type: 'screw'; on?: boolean; axis: 'x' | 'y' | 'z'; steps: number; angle: number; rise: number }
  | { type: 'subdivide'; on?: boolean; levels: number; smooth: boolean }
  | { type: 'bevel'; on?: boolean; width: number; segments: number; angle: number }
  | { type: 'solidify'; on?: boolean; thickness: number; offset: number }
  | { type: 'smooth'; on?: boolean; iterations: number; factor: number }
  | { type: 'displace'; on?: boolean; strength: number; scale: number; seed: number }
  | { type: 'decimate'; on?: boolean; ratio: number }
  | { type: 'weld'; on?: boolean; distance: number };

export type ModifierType = Modifier['type'];

export const MODIFIERS: { type: ModifierType; label: string; make: () => Modifier }[] = [
  { type: 'mirror', label: 'Mirror', make: () => ({ type: 'mirror', axis: 'x', merge: 0.001 }) },
  { type: 'array', label: 'Array', make: () => ({ type: 'array', count: 3, offset: [1.1, 0, 0], relative: true }) },
  { type: 'screw', label: 'Screw (spiral copies)', make: () => ({ type: 'screw', axis: 'y', steps: 12, angle: 360, rise: 1 }) },
  { type: 'subdivide', label: 'Subdivision surface', make: () => ({ type: 'subdivide', levels: 1, smooth: true }) },
  { type: 'bevel', label: 'Bevel', make: () => ({ type: 'bevel', width: 0.05, segments: 3, angle: 30 }) },
  { type: 'solidify', label: 'Solidify', make: () => ({ type: 'solidify', thickness: 0.05, offset: -1 }) },
  { type: 'smooth', label: 'Smooth', make: () => ({ type: 'smooth', iterations: 5, factor: 0.5 }) },
  { type: 'displace', label: 'Displace (noise)', make: () => ({ type: 'displace', strength: 0.05, scale: 4, seed: 1 }) },
  { type: 'decimate', label: 'Decimate', make: () => ({ type: 'decimate', ratio: 0.5 }) },
  { type: 'weld', label: 'Weld', make: () => ({ type: 'weld', distance: 0.0001 }) },
];

const AX = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

/** Positions and triangles, with points at the same place shared (the shape without seams). */
export interface Solid { pos: Float32Array; tri: Uint32Array }

export function solidOf(g: THREE.BufferGeometry, tol = 1e-5): Solid {
  const src = new THREE.BufferGeometry();
  src.setAttribute('position', g.attributes.position.clone());
  if (g.index) src.setIndex(g.index.clone());
  const m = mergeVertices(src, tol);
  const pos = new Float32Array((m.attributes.position as THREE.BufferAttribute).array);
  const tri = m.index ? new Uint32Array(m.index.array) : new Uint32Array(Array.from({ length: pos.length / 3 }, (_, i) => i));
  return { pos, tri };
}

export function geometryOf(s: Solid): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(s.pos, 3));
  g.setIndex(new THREE.BufferAttribute(s.tri, 1));
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** Only what modifiers can carry through: positions (and the index). */
function plain(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', g.attributes.position.clone());
  if (g.attributes.uv) out.setAttribute('uv', g.attributes.uv.clone());
  if (g.index) out.setIndex(g.index.clone());
  return out;
}

function flipWinding(g: THREE.BufferGeometry) {
  if (g.index) {
    const a = g.index.array as Uint32Array;
    for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; }
    g.index.needsUpdate = true;
    return;
  }
  for (const name of Object.keys(g.attributes)) {
    const at = g.attributes[name] as THREE.BufferAttribute, n = at.itemSize, arr = at.array as Float32Array;
    for (let i = 0; i < at.count; i += 3) for (let k = 0; k < n; k++) { const t = arr[(i + 1) * n + k]; arr[(i + 1) * n + k] = arr[(i + 2) * n + k]; arr[(i + 2) * n + k] = t; }
    at.needsUpdate = true;
  }
}

function finish(g: THREE.BufferGeometry): THREE.BufferGeometry {
  g.deleteAttribute('normal');
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const same = parts.every((p) => !!p.index === !!parts[0].index && Object.keys(p.attributes).sort().join() === Object.keys(parts[0].attributes).sort().join());
  const list = same ? parts : parts.map((p) => { const q = p.index ? p.toNonIndexed() : p; for (const k of Object.keys(q.attributes)) if (k !== 'position' && k !== 'uv') q.deleteAttribute(k); return q; });
  return mergeGeometries(list, false)!;
}

export function mirror(g0: THREE.BufferGeometry, axis: 'x' | 'y' | 'z', mergeDist: number): THREE.BufferGeometry {
  const g = plain(g0), copy = plain(g0);
  const s = new THREE.Vector3(1, 1, 1);
  s[axis] = -1;
  copy.applyMatrix4(new THREE.Matrix4().makeScale(s.x, s.y, s.z));
  flipWinding(copy);
  let out = merged([g, copy]);
  if (mergeDist > 0) { out.deleteAttribute('uv'); out = mergeVertices(out, mergeDist); }
  return finish(out);
}

export function array(g0: THREE.BufferGeometry, count: number, offset: [number, number, number], relative: boolean): THREE.BufferGeometry {
  const g = plain(g0);
  g.computeBoundingBox();
  const size = g.boundingBox!.getSize(new THREE.Vector3());
  const step = new THREE.Vector3(...offset);
  if (relative) step.multiply(size);
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < Math.max(1, Math.round(count)); i++) parts.push(plain(g0).translate(step.x * i, step.y * i, step.z * i));
  return finish(merged(parts));
}

/** Copies turned round an axis step by step, rising along it: spiral stairs from one step. */
export function screw(g0: THREE.BufferGeometry, axis: 'x' | 'y' | 'z', steps: number, angle: number, rise: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const n = Math.max(1, Math.round(steps));
  for (let i = 0; i < n; i++) {
    const m = new THREE.Matrix4().makeRotationAxis(AX[axis], ((angle * Math.PI) / 180) * (i / n));
    const t = AX[axis].clone().multiplyScalar((rise * i) / n);
    parts.push(plain(g0).applyMatrix4(m).translate(t.x, t.y, t.z));
  }
  return finish(merged(parts));
}

/** Edges of a solid: for each, its two ends and the triangles' third points beside it. */
function edgesOf(s: Solid) {
  const edges = new Map<string, { a: number; b: number; opp: number[]; id: number }>();
  const list: { a: number; b: number; opp: number[]; id: number }[] = [];
  const t = s.tri;
  for (let f = 0; f < t.length; f += 3) for (let k = 0; k < 3; k++) {
    const a = t[f + k], b = t[f + ((k + 1) % 3)], c = t[f + ((k + 2) % 3)];
    const key = a < b ? `${a}_${b}` : `${b}_${a}`;
    let e = edges.get(key);
    if (!e) { e = { a: Math.min(a, b), b: Math.max(a, b), opp: [], id: list.length }; edges.set(key, e); list.push(e); }
    e.opp.push(c);
  }
  return { edges, list };
}

/** One level of subdivision: each triangle into four; smooth (Loop's rules) or flat (midpoints). */
export function subdivideOnce(s: Solid, smooth: boolean): Solid {
  const P = s.pos, n = P.length / 3;
  const { edges, list } = edgesOf(s);
  const out = new Float32Array((n + list.length) * 3);
  // Edge points.
  for (const e of list) {
    const o = (n + e.id) * 3;
    for (let k = 0; k < 3; k++) {
      const a = P[e.a * 3 + k], b = P[e.b * 3 + k];
      out[o + k] = smooth && e.opp.length === 2 ? 0.375 * (a + b) + 0.125 * (P[e.opp[0] * 3 + k] + P[e.opp[1] * 3 + k]) : 0.5 * (a + b);
    }
  }
  // Old points: moved towards their neighbours (on the border: along it).
  const nb: Set<number>[] = Array.from({ length: n }, () => new Set());
  const border: number[][] = Array.from({ length: n }, () => []);
  for (const e of list) { nb[e.a].add(e.b); nb[e.b].add(e.a); if (e.opp.length === 1) { border[e.a].push(e.b); border[e.b].push(e.a); } }
  for (let v = 0; v < n; v++) {
    for (let k = 0; k < 3; k++) out[v * 3 + k] = P[v * 3 + k];
    if (!smooth) continue;
    if (border[v].length >= 2) {
      for (let k = 0; k < 3; k++) out[v * 3 + k] = 0.75 * P[v * 3 + k] + 0.125 * (P[border[v][0] * 3 + k] + P[border[v][1] * 3 + k]);
    } else if (!border[v].length && nb[v].size >= 3) {
      const kk = nb[v].size, beta = kk === 3 ? 3 / 16 : 3 / (8 * kk);
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (const u of nb[v]) sum += P[u * 3 + k];
        out[v * 3 + k] = (1 - kk * beta) * P[v * 3 + k] + beta * sum;
      }
    }
  }
  const tri = new Uint32Array(s.tri.length * 4);
  const mid = (a: number, b: number) => n + edges.get(a < b ? `${a}_${b}` : `${b}_${a}`)!.id;
  for (let f = 0, o = 0; f < s.tri.length; f += 3) {
    const a = s.tri[f], b = s.tri[f + 1], c = s.tri[f + 2];
    const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
    tri.set([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca], o);
    o += 12;
  }
  return { pos: out, tri };
}

export function subdivide(g: THREE.BufferGeometry, levels: number, smooth: boolean): THREE.BufferGeometry {
  let s = solidOf(g);
  for (let i = 0; i < Math.min(4, Math.max(0, Math.round(levels))); i++) s = subdivideOnce(s, smooth);
  return geometryOf(s);
}

/** Normals of a solid's points (area weighted). */
export function pointNormals(s: Solid): Float32Array {
  const N = new Float32Array(s.pos.length), P = s.pos;
  for (let f = 0; f < s.tri.length; f += 3) {
    const a = s.tri[f] * 3, b = s.tri[f + 1] * 3, c = s.tri[f + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const i of [a, b, c]) { N[i] += nx; N[i + 1] += ny; N[i + 2] += nz; }
  }
  for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
  return N;
}

/** A surface given thickness: an outer and an inner skin, joined round the open edges. Offset −1 grows inwards,
 *  1 outwards, 0 both ways. */
export function solidify(g: THREE.BufferGeometry, thickness: number, offset: number): THREE.BufferGeometry {
  const s = solidOf(g), n = s.pos.length / 3, N = pointNormals(s);
  const out = (1 + offset) / 2, inn = (1 - offset) / 2;
  const pos = new Float32Array(n * 6);
  for (let v = 0; v < n; v++) for (let k = 0; k < 3; k++) {
    pos[v * 3 + k] = s.pos[v * 3 + k] + N[v * 3 + k] * thickness * out;
    pos[(n + v) * 3 + k] = s.pos[v * 3 + k] - N[v * 3 + k] * thickness * inn;
  }
  const tris: number[] = [];
  for (let f = 0; f < s.tri.length; f += 3) {
    const a = s.tri[f], b = s.tri[f + 1], c = s.tri[f + 2];
    tris.push(a, b, c, n + a, n + c, n + b);
  }
  // The rim: along edges with one triangle, in their direction round that triangle.
  const count = new Map<string, number>();
  for (let f = 0; f < s.tri.length; f += 3) for (let k = 0; k < 3; k++) { const a = s.tri[f + k], b = s.tri[f + ((k + 1) % 3)]; const key = a < b ? `${a}_${b}` : `${b}_${a}`; count.set(key, (count.get(key) ?? 0) + 1); }
  for (let f = 0; f < s.tri.length; f += 3) for (let k = 0; k < 3; k++) {
    const a = s.tri[f + k], b = s.tri[f + ((k + 1) % 3)];
    if (count.get(a < b ? `${a}_${b}` : `${b}_${a}`) !== 1) continue;
    tris.push(b, a, n + a, b, n + a, n + b);
  }
  return geometryOf({ pos, tri: new Uint32Array(tris) });
}

/** Each point moved towards the middle of its neighbours (border points stay). */
export function smoothSolid(s: Solid, iterations: number, factor: number, pinBorder = true): Solid {
  const n = s.pos.length / 3;
  const { list } = edgesOf(s);
  const nb: number[][] = Array.from({ length: n }, () => []);
  const border = new Uint8Array(n);
  for (const e of list) { nb[e.a].push(e.b); nb[e.b].push(e.a); if (e.opp.length === 1) { border[e.a] = 1; border[e.b] = 1; } }
  let P = new Float32Array(s.pos);
  for (let it = 0; it < Math.max(0, Math.round(iterations)); it++) {
    const Q = new Float32Array(P);
    for (let v = 0; v < n; v++) {
      if ((pinBorder && border[v]) || !nb[v].length) continue;
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (const u of nb[v]) sum += P[u * 3 + k];
        Q[v * 3 + k] = P[v * 3 + k] + factor * (sum / nb[v].length - P[v * 3 + k]);
      }
    }
    P = Q;
  }
  return { pos: P, tri: s.tri };
}

export function smooth(g: THREE.BufferGeometry, iterations: number, factor: number): THREE.BufferGeometry {
  return geometryOf(smoothSolid(solidOf(g), iterations, factor));
}

/** Smooth 3D noise in −1…1 (value noise, several octaves). */
export function noise3(x: number, y: number, z: number, seed = 1): number {
  const hash = (i: number, j: number, k: number) => {
    let h = (i * 374761393 + j * 668265263 + k * 2147483647 + seed * 144665) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const one = (x: number, y: number, z: number) => {
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    const fx = x - i, fy = y - j, fz = z - k;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
    const L = (a: number, b: number, t: number) => a + (b - a) * t;
    return L(
      L(L(hash(i, j, k), hash(i + 1, j, k), u), L(hash(i, j + 1, k), hash(i + 1, j + 1, k), u), v),
      L(L(hash(i, j, k + 1), hash(i + 1, j, k + 1), u), L(hash(i, j + 1, k + 1), hash(i + 1, j + 1, k + 1), u), v), w) * 2 - 1;
  };
  let sum = 0, amp = 0.5, f = 1;
  for (let o = 0; o < 4; o++) { sum += amp * one(x * f, y * f, z * f); amp *= 0.5; f *= 2; }
  return sum;
}

/** Points pushed out or in along their normals by noise: rock, bark, rough plaster. */
export function displace(g: THREE.BufferGeometry, strength: number, scale: number, seed: number): THREE.BufferGeometry {
  const s = solidOf(g), N = pointNormals(s), P = new Float32Array(s.pos);
  for (let v = 0; v < P.length; v += 3) {
    const d = noise3(P[v] * scale, P[v + 1] * scale, P[v + 2] * scale, seed) * strength;
    P[v] += N[v] * d; P[v + 1] += N[v + 1] * d; P[v + 2] += N[v + 2] * d;
  }
  return geometryOf({ pos: P, tri: s.tri });
}

export function weld(g: THREE.BufferGeometry, distance: number): THREE.BufferGeometry {
  return geometryOf(solidOf(g, Math.max(1e-7, distance)));
}

export async function decimate(g: THREE.BufferGeometry, ratio: number): Promise<THREE.BufferGeometry> {
  const { SimplifyModifier } = await import('three/examples/jsm/modifiers/SimplifyModifier.js');
  const s = geometryOf(solidOf(g));
  const count = s.attributes.position.count;
  const out = await new SimplifyModifier().modify(s, Math.floor(count * (1 - Math.min(0.98, Math.max(0, ratio)))));
  return finish(out);
}

/** The geometry with the modifiers worked out in order (skipping those turned off). */
export async function evaluate(base: THREE.BufferGeometry, mods: Modifier[]): Promise<THREE.BufferGeometry> {
  let g = base;
  for (const m of mods) {
    if (m.on === false) continue;
    switch (m.type) {
      case 'mirror': g = mirror(g, m.axis, m.merge); break;
      case 'array': g = array(g, m.count, m.offset, m.relative); break;
      case 'screw': g = screw(g, m.axis, m.steps, m.angle, m.rise); break;
      case 'subdivide': g = subdivide(g, m.levels, m.smooth); break;
      case 'bevel': g = bevel(g, m.width, m.segments, m.angle); break;
      case 'solidify': g = solidify(g, m.thickness, m.offset); break;
      case 'smooth': g = smooth(g, m.iterations, m.factor); break;
      case 'displace': g = displace(g, m.strength, m.scale, m.seed); break;
      case 'decimate': g = await decimate(g, m.ratio); break;
      case 'weld': g = weld(g, m.distance); break;
    }
  }
  return g === base ? base.clone() : g;
}
