import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { conformalUv } from '../../src/model/uvs';

/** Mean difference (degrees) between each triangle's angles on the surface and in the texture; folded share. */
function distortion(g: THREE.BufferGeometry) {
  const P = g.attributes.position as THREE.BufferAttribute, U = g.attributes.uv as THREE.BufferAttribute;
  let diff = 0, n = 0, folded = 0, total = 0;
  const angles = (a: number[][]) => [0, 1, 2].map((k) => {
    const p = a[k], q = a[(k + 1) % 3], r = a[(k + 2) % 3];
    const u = q.map((x, i) => x - p[i]), v = r.map((x, i) => x - p[i]);
    const d = u.reduce((s, x, i) => s + x * v[i], 0) / (Math.hypot(...u) * Math.hypot(...v) || 1);
    return (Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI;
  });
  for (let f = 0; f < P.count / 3; f++) {
    const p3 = [0, 1, 2].map((k) => [P.getX(f * 3 + k), P.getY(f * 3 + k), P.getZ(f * 3 + k)]);
    const p2 = [0, 1, 2].map((k) => [U.getX(f * 3 + k), U.getY(f * 3 + k)]);
    const s = (p2[1][0] - p2[0][0]) * (p2[2][1] - p2[0][1]) - (p2[2][0] - p2[0][0]) * (p2[1][1] - p2[0][1]);
    total += Math.abs(s);
    if (s < 0) folded += -s;
    const a = angles(p3), b = angles(p2);
    for (let k = 0; k < 3; k++) { diff += Math.abs(a[k] - b[k]); n++; }
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < U.count; i++) { lo = Math.min(lo, U.getX(i), U.getY(i)); hi = Math.max(hi, U.getX(i), U.getY(i)); }
  return { mean: diff / n, folded: folded / total, lo, hi };
}

describe('conformal unwrap', () => {
  it('lays a cylinder out as its caps and its side cut open, with no stretching of angles', () => {
    const g = conformalUv(new THREE.CylinderGeometry(0.5, 0.5, 2, 24, 4));
    const d = distortion(g);
    expect(g.userData.uvPieces).toBe(4);
    expect(d.folded).toBe(0);
    expect(d.mean).toBeLessThan(0.5);
    expect(d.lo).toBeGreaterThanOrEqual(-1e-6);
    expect(d.hi).toBeLessThanOrEqual(1 + 1e-6);
  });
  it('cuts a closed sphere and a torus into discs and flattens them conformally', () => {
    for (const geo of [new THREE.SphereGeometry(1, 32, 16), new THREE.TorusGeometry(1, 0.3, 12, 32)]) {
      const g = conformalUv(geo);
      const d = distortion(g);
      expect(d.folded).toBeLessThan(0.002);
      expect(d.mean).toBeLessThan(6);
      expect(g.userData.uvPieces).toBeGreaterThanOrEqual(2);
      expect(d.hi).toBeLessThanOrEqual(1 + 1e-6);
    }
  });
  it('splits a cube into its six sides', () => {
    const g = conformalUv(new THREE.BoxGeometry(1, 2, 3));
    expect(g.userData.uvPieces).toBe(6);
    expect(distortion(g).mean).toBeLessThan(1e-3);
  });
});

import { bevel } from '../../src/model/bevel';

/** Edges with other than two triangles (after joining points at one place), and the enclosed volume. */
function closedVolume(g: THREE.BufferGeometry) {
  const P = g.attributes.position as THREE.BufferAttribute;
  const id = new Map<string, number>(), of: number[] = [];
  for (let i = 0; i < P.count; i++) {
    const k = `${Math.round(P.getX(i) * 1e5)},${Math.round(P.getY(i) * 1e5)},${Math.round(P.getZ(i) * 1e5)}`;
    if (!id.has(k)) id.set(k, id.size);
    of.push(id.get(k)!);
  }
  const count = new Map<string, number>();
  let vol = 0;
  for (let f = 0; f < P.count / 3; f++) {
    const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(P, f * 3 + k));
    vol += a.dot(b.clone().cross(c)) / 6;
    for (let k = 0; k < 3; k++) {
      const p = of[f * 3 + k], q = of[f * 3 + ((k + 1) % 3)];
      const e = p < q ? `${p}_${q}` : `${q}_${p}`;
      count.set(e, (count.get(e) ?? 0) + 1);
    }
  }
  const open = [...count.values()].filter((n) => n !== 2).length;
  return { open, vol, triangles: P.count / 3 };
}

describe('bevel modifier', () => {
  it('chamfers a cube: six smaller sides, twelve strips, eight corners, closed, the right volume', () => {
    const w = 0.1;
    const g = bevel(new THREE.BoxGeometry(1, 1, 1), w, 1, 30);
    const c = closedVolume(g);
    expect(c.triangles).toBe(12 + 24 + 8);
    expect(c.open).toBe(0);
    // Twelve edge prisms of w²/2 by 1 − 2w, and at each corner all but a sixth of a w cube.
    expect(c.vol).toBeCloseTo(1 - 6 * w * w * (1 - 2 * w) - (20 / 3) * w ** 3, 6);
  });
  it('rounds a cube with more segments: closed, tending to the box with a ball rolled round it', () => {
    const w = 0.2, a = 1 - 2 * w;
    const ideal = a ** 3 + 6 * a * a * w + 3 * Math.PI * a * w * w + ((4 * Math.PI) / 3) * w ** 3;
    let last = 0;
    for (const s of [2, 4, 8]) {
      const c = closedVolume(bevel(new THREE.BoxGeometry(1, 1, 1), w, s));
      expect(c.open).toBe(0);
      expect(c.vol).toBeGreaterThan(last);
      expect(c.vol).toBeLessThan(ideal);
      last = c.vol;
    }
    expect(ideal - last).toBeLessThan(0.003);
  });
  it('bevels a cylinder’s rims only, holds a too-wide width back, and leaves a flat plane alone', () => {
    const g = bevel(new THREE.CylinderGeometry(0.5, 0.5, 1, 32), 0.05, 2);
    const c = closedVolume(g);
    expect(c.open).toBe(0);
    expect(c.vol).toBeLessThan(Math.PI * 0.25);
    expect(c.vol).toBeGreaterThan(Math.PI * 0.25 * 0.95);
    const wide = bevel(new THREE.BoxGeometry(1, 1, 1), 5, 1);
    expect(wide.userData.bevelWidth).toBeLessThan(0.5);
    expect(closedVolume(wide).open).toBe(0);
    const plane = new THREE.PlaneGeometry(1, 1, 2, 2);
    expect(bevel(plane, 0.1).attributes.position.count).toBe(plane.toNonIndexed().attributes.position.count);
  });
});

import { dissolve, bridge } from '../../src/model/editops';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Edges by place: how many triangles each has, and whether each shared edge is run once each way (consistent). */
function topo(g: THREE.BufferGeometry) {
  const P = g.attributes.position as THREE.BufferAttribute;
  const idx = g.index ? Array.from(g.index.array) : Array.from({ length: P.count }, (_, i) => i);
  const id = new Map<string, number>(), of: number[] = [];
  for (let i = 0; i < P.count; i++) {
    const k = `${Math.round(P.getX(i) * 1e5)},${Math.round(P.getY(i) * 1e5)},${Math.round(P.getZ(i) * 1e5)}`;
    if (!id.has(k)) id.set(k, id.size);
    of.push(id.get(k)!);
  }
  const directed = new Map<string, number>(), undirected = new Map<string, number>();
  let area = 0;
  for (let f = 0; f < idx.length; f += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(P, idx[f + k]));
    area += b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
    for (let k = 0; k < 3; k++) {
      const p = of[idx[f + k]], q = of[idx[f + ((k + 1) % 3)]];
      directed.set(`${p}>${q}`, (directed.get(`${p}>${q}`) ?? 0) + 1);
      const u = p < q ? `${p}_${q}` : `${q}_${p}`;
      undirected.set(u, (undirected.get(u) ?? 0) + 1);
    }
  }
  const border = [...undirected.values()].filter((n) => n === 1).length;
  const inconsistent = [...directed.values()].filter((n) => n > 1).length;
  return { triangles: idx.length / 3, border, inconsistent, area };
}

describe('dissolve and bridge', () => {
  it('dissolves a point in a flat sheet: the hole is filled without new points and the area is kept', () => {
    const g = new THREE.PlaneGeometry(1, 1, 2, 2);
    const centre = [...Array(g.attributes.position.count).keys()].find((i) => Math.hypot(g.attributes.position.getX(i), g.attributes.position.getY(i)) < 1e-9)!;
    const r = dissolve(g, [centre]);
    const t = topo(r.geometry);
    expect(t.area).toBeCloseTo(1, 9);
    expect(t.inconsistent).toBe(0);
    expect(t.border).toBe(8);
    expect(r.faces.length).toBeGreaterThan(0);
    const n = new THREE.Vector3();
    const P = r.geometry.attributes.position as THREE.BufferAttribute, I = r.geometry.index!;
    for (const f of r.faces) {
      const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(P, I.getX(f * 3 + k)));
      n.add(b.sub(a).cross(c.sub(a)));
    }
    expect(n.z).toBeGreaterThan(0);
  });
  it('dissolves a corner of a closed box and it stays closed', () => {
    const g = new THREE.BoxGeometry(1, 1, 1);
    const corner = [...Array(g.attributes.position.count).keys()].find((i) => g.attributes.position.getX(i) > 0 && g.attributes.position.getY(i) > 0 && g.attributes.position.getZ(i) > 0)!;
    const t = topo(dissolve(g, [corner]).geometry);
    expect(t.border).toBe(0);
    expect(t.inconsistent).toBe(0);
  });
  it('bridges the facing rims of two tubes into one, running the same way as the tubes', () => {
    const lower = new THREE.CylinderGeometry(1, 1, 0.8, 16, 1, true).translate(0, -0.6, 0);
    const upper = new THREE.CylinderGeometry(1, 1, 0.8, 16, 1, true).translate(0, 0.6, 0);
    const g = mergeGeometries([lower, upper])!;
    const P = g.attributes.position as THREE.BufferAttribute;
    const rims = [...Array(P.count).keys()].filter((i) => Math.abs(Math.abs(P.getY(i)) - 0.2) < 1e-6);
    const r = bridge(g, rims);
    if ('error' in r) throw new Error(r.error);
    expect(r.faces.length).toBe(32);
    const t = topo(r.geometry);
    expect(t.border).toBe(32);
    expect(t.inconsistent).toBe(0);
    const one = bridge(g, rims.filter((i) => P.getY(i) > 0));
    expect('error' in one).toBe(true);
  });
});
