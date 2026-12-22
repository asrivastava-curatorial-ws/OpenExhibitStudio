// Geometry for diorama parts. Every part is built from closed solids (boxes, cylinders, prisms,
// extruded outlines, height fields), so each one prints as it is; millimetres, Y up. A part's
// solids are merged with one material group per colour slot.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type P2 = [number, number];

/** Colour slots of a part; every collection gives a colour for each. */
export const S = { base: 0, relief: 1, trim: 2, wood: 3, metal: 4, plant: 5, water: 6, dark: 7, stone: 8, accent: 9 } as const;
export const SLOTS = 10;

/** Repeatable random numbers (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A number from a text (FNV-1a), for seeds. */
export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Smooth value noise in 0..1 (repeatable for a seed). */
export function noise2(seed: number): (x: number, z: number) => number {
  const cell = (i: number, j: number) => {
    let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ seed;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const s = (t: number) => t * t * (3 - 2 * t);
  return (x, z) => {
    const i = Math.floor(x), j = Math.floor(z);
    const fx = s(x - i), fz = s(z - j);
    const a = cell(i, j), b = cell(i + 1, j), c = cell(i, j + 1), d = cell(i + 1, j + 1);
    return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
  };
}

export const rect = (x0: number, z0: number, x1: number, z1: number): P2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

/** A rectangle with its corners cut by `c` (stones, tiles, bolts heads). */
export function octo(x0: number, z0: number, x1: number, z1: number, c: number): P2[] {
  c = Math.min(c, (x1 - x0) / 2.5, (z1 - z0) / 2.5);
  if (c <= 0.01) return rect(x0, z0, x1, z1);
  return [[x0 + c, z0], [x1 - c, z0], [x1, z0 + c], [x1, z1 - c], [x1 - c, z1], [x0 + c, z1], [x0, z1 - c], [x0, z0 + c]];
}

/** A regular polygon (hexagons, octagons). */
export function ngon(cx: number, cz: number, r: number, n: number, turn = 0): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < n; i++) {
    const a = turn + (i / n) * Math.PI * 2;
    out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
  }
  return out;
}

/** The part of a polygon inside a rectangle (Sutherland–Hodgman; convex polygons stay convex). */
export function clipRect(poly: P2[], x0: number, z0: number, x1: number, z1: number): P2[] {
  const edge = (pts: P2[], inside: (p: P2) => boolean, cut: (a: P2, b: P2) => P2): P2[] => {
    const out: P2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const ia = inside(a), ib = inside(b);
      if (ia) out.push(a);
      if (ia !== ib) out.push(cut(a, b));
    }
    return out;
  };
  const atX = (x: number) => (a: P2, b: P2): P2 => [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])];
  const atZ = (z: number) => (a: P2, b: P2): P2 => [a[0] + ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]), z];
  let p = poly;
  p = edge(p, (q) => q[0] >= x0, atX(x0));
  if (p.length) p = edge(p, (q) => q[0] <= x1, atX(x1));
  if (p.length) p = edge(p, (q) => q[1] >= z0, atZ(z0));
  if (p.length) p = edge(p, (q) => q[1] <= z1, atZ(z1));
  return p;
}

export function area(poly: P2[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/**
 * A ring without repeated points or points on a straight run: triangulation drops those, which
 * would leave cracks between a solid's ends and its sides.
 */
export function clean(pts: P2[]): P2[] {
  let out = pts.filter((p, i) => {
    const q = pts[(i + pts.length - 1) % pts.length];
    return Math.abs(p[0] - q[0]) > 1e-6 || Math.abs(p[1] - q[1]) > 1e-6;
  });
  for (let changed = true; changed && out.length > 3; ) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length];
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      const scale = Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1]);
      if (Math.abs(cross) <= 1e-9 * Math.max(scale, 1e-12)) {
        out = out.filter((_, j) => j !== i);
        changed = true;
        break;
      }
    }
  }
  return out;
}

/**
 * An outline (and holes) in a plane, as a three.js shape: the outline counter-clockwise and the
 * holes clockwise, the pairing extrusion needs to keep every face turned outwards.
 */
export function shape(outline: P2[], holes: P2[][] = []): THREE.Shape {
  const o = clean(outline);
  const s = new THREE.Shape((area(o) < 0 ? o.reverse() : o).map(([x, y]) => new THREE.Vector2(x, y)));
  for (const h of holes) {
    const c = clean(h);
    s.holes.push(new THREE.Path((area(c) > 0 ? c.reverse() : c).map(([x, y]) => new THREE.Vector2(x, y))));
  }
  return s;
}

/** Collects closed solids of a part, each in a colour slot. */
export class Solid {
  readonly list: { g: THREE.BufferGeometry; slot: number }[] = [];

  /** Adds a closed solid (a copy, placed by `m`). */
  add(g: THREE.BufferGeometry, slot: number, m?: THREE.Matrix4): this {
    const x = g.index ? g.toNonIndexed() : g.clone();
    for (const k of Object.keys(x.attributes)) if (k !== 'position' && k !== 'normal') x.deleteAttribute(k);
    if (m) x.applyMatrix4(m);
    if (!x.attributes.normal) x.computeVertexNormals();
    g.dispose();
    this.list.push({ g: x, slot });
    return this;
  }

  /** Everything another part holds, placed by `m`. */
  merge(o: Solid, m?: THREE.Matrix4): this {
    for (const e of o.list) this.add(e.g, e.slot, m);
    return this;
  }

  /** An axis-aligned box between two corners. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, slot: number): this {
    const w = x1 - x0, h = y1 - y0, d = z1 - z0;
    if (!(w > 1e-3 && h > 1e-3 && d > 1e-3)) return this;
    return this.add(new THREE.BoxGeometry(w, h, d), slot, new THREE.Matrix4().makeTranslation((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2));
  }

  /** A box turned about the vertical axis, standing on y0 (centre x, z). */
  boxAt(x: number, y0: number, z: number, w: number, h: number, d: number, turn: number, slot: number): this {
    if (!(w > 1e-3 && h > 1e-3 && d > 1e-3)) return this;
    const m = new THREE.Matrix4().makeRotationY(turn).setPosition(x, y0 + h / 2, z);
    return this.add(new THREE.BoxGeometry(w, h, d), slot, m);
  }

  /**
   * A cylinder (or cone with `r2` at the top). Upright: standing on y; along x or z: centred on
   * (x, y, z) with `h` its length.
   */
  cyl(r: number, h: number, x: number, y: number, z: number, slot: number, o: { seg?: number; r2?: number; axis?: 'x' | 'y' | 'z' } = {}): this {
    if (!(r > 1e-3 && h > 1e-3)) return this;
    const g = new THREE.CylinderGeometry(o.r2 ?? r, r, h, o.seg ?? 12);
    const m = new THREE.Matrix4();
    if (o.axis === 'x') m.makeRotationZ(-Math.PI / 2).setPosition(x, y, z);
    else if (o.axis === 'z') m.makeRotationX(Math.PI / 2).setPosition(x, y, z);
    else m.makeTranslation(x, y + h / 2, z);
    return this.add(g, slot, m);
  }

  /** A lumpy ball (foliage, rocks): an icosahedron, squashed by `sy`. */
  blob(r: number, x: number, y: number, z: number, slot: number, sy = 1, detail = 1): this {
    if (!(r > 1e-3)) return this;
    const m = new THREE.Matrix4().makeScale(1, sy, 1).setPosition(x, y, z);
    return this.add(new THREE.IcosahedronGeometry(r, detail), slot, m);
  }

  /** A polygon in the ground plane (x, z) raised from y0 to y1. */
  prism(poly: P2[], y0: number, y1: number, slot: number): this {
    poly = clean(poly);
    if (poly.length < 3 || y1 - y0 < 1e-3 || Math.abs(area(poly)) < 1e-4) return this;
    const p = area(poly) < 0 ? [...poly].reverse() : poly;
    const pos: number[] = [];
    const v = (q: P2, y: number) => pos.push(q[0], y, q[1]);
    const tris = THREE.ShapeUtils.triangulateShape(p.map(([x, z]) => new THREE.Vector2(x, z)), []);
    for (const [a, b, c] of tris) {
      const ccw = (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[b][1] - p[a][1]) * (p[c][0] - p[a][0]) > 0;
      const [i, j, k] = ccw ? [a, b, c] : [a, c, b];
      // Counter-clockwise in (x, z) faces down: the bottom as is, the top turned over.
      v(p[i], y0); v(p[j], y0); v(p[k], y0);
      v(p[i], y1); v(p[k], y1); v(p[j], y1);
    }
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      v(a, y0); v(b, y1); v(b, y0);
      v(a, y0); v(a, y1); v(b, y1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return this.add(g, slot);
  }

  /** An outline in the x–y plane pushed along z from z0 to z1. */
  extrude(s: THREE.Shape, z0: number, z1: number, slot: number, curveSegments = 12, m?: THREE.Matrix4): this {
    if (z1 - z0 < 1e-3) return this;
    const g = new THREE.ExtrudeGeometry(s, { depth: z1 - z0, bevelEnabled: false, curveSegments });
    const t = new THREE.Matrix4().makeTranslation(0, 0, z0);
    return this.add(g, slot, m ? m.clone().multiply(t) : t);
  }

  /**
   * A closed solid whose top follows h(x, z) (above y0) over a rectangle, with an n × n grid of
   * points on the top and the flat bottom so every edge is shared.
   */
  field(x0: number, z0: number, x1: number, z1: number, nx: number, nz: number, h: (x: number, z: number) => number, y0: number, slot: number): this {
    const g = fieldGeometry(x0, z0, x1, z1, nx, nz, h, y0);
    return this.add(g, slot);
  }

  /** The merged part: one group per colour slot (the group's material index is the slot). */
  geometry(): THREE.BufferGeometry {
    if (!this.list.length) return new THREE.BufferGeometry();
    const sorted = [...this.list].sort((a, b) => a.slot - b.slot);
    const g = mergeGeometries(sorted.map((e) => e.g), false)!;
    g.clearGroups();
    let start = 0;
    for (let i = 0; i < sorted.length; ) {
      const slot = sorted[i].slot;
      let n = 0;
      while (i < sorted.length && sorted[i].slot === slot) n += sorted[i++].g.attributes.position.count;
      g.addGroup(start, n, slot);
      start += n;
    }
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

/** The closed height-field solid (top at y0 + h, flat bottom at y0) as a non-indexed geometry. */
export function fieldGeometry(x0: number, z0: number, x1: number, z1: number, nx: number, nz: number, h: (x: number, z: number) => number, y0: number): THREE.BufferGeometry {
  const xs = (i: number) => x0 + ((x1 - x0) * i) / nx, zs = (j: number) => z0 + ((z1 - z0) * j) / nz;
  const top: number[] = [];
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) top.push(y0 + Math.max(0.05, h(xs(i), zs(j))));
  const T = (i: number, j: number): [number, number, number] => [xs(i), top[j * (nx + 1) + i], zs(j)];
  const B = (i: number, j: number): [number, number, number] => [xs(i), y0, zs(j)];
  const pos: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => pos.push(...a, ...b, ...c);
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      // Top faces up: (i,j) → (i,j+1) → (i+1,j) is counter-clockwise seen from above.
      tri(T(i, j), T(i, j + 1), T(i + 1, j));
      tri(T(i + 1, j), T(i, j + 1), T(i + 1, j + 1));
      tri(B(i, j), B(i + 1, j), B(i, j + 1));
      tri(B(i + 1, j), B(i + 1, j + 1), B(i, j + 1));
    }
  for (let i = 0; i < nx; i++) {
    // Back side (z0) faces −z, front side (z1) faces +z.
    tri(B(i, 0), T(i, 0), T(i + 1, 0));
    tri(B(i, 0), T(i + 1, 0), B(i + 1, 0));
    tri(B(i, nz), B(i + 1, nz), T(i + 1, nz));
    tri(B(i, nz), T(i + 1, nz), T(i, nz));
  }
  for (let j = 0; j < nz; j++) {
    // Left side (x0) faces −x, right side (x1) faces +x.
    tri(B(0, j), B(0, j + 1), T(0, j + 1));
    tri(B(0, j), T(0, j + 1), T(0, j));
    tri(B(nx, j), T(nx, j), T(nx, j + 1));
    tri(B(nx, j), T(nx, j + 1), B(nx, j + 1));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** Enclosed volume of a closed mesh (mm³ for millimetre parts). */
export function volume(g: THREE.BufferGeometry): number {
  const p = g.attributes.position as THREE.BufferAttribute;
  const idx = g.index;
  const n = idx ? idx.count : p.count;
  let v = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < n; t += 3) {
    a.fromBufferAttribute(p, idx ? idx.getX(t) : t);
    b.fromBufferAttribute(p, idx ? idx.getX(t + 1) : t + 1);
    c.fromBufferAttribute(p, idx ? idx.getX(t + 2) : t + 2);
    v += a.dot(b.clone().cross(c)) / 6;
  }
  return v;
}

/**
 * How well a mesh is closed: edges used an odd number of times (holes) and edges whose two
 * uses run the same way (faces turned inside out). Both are 0 for a part that prints.
 */
export function closedness(g: THREE.BufferGeometry): { open: number; flipped: number; triangles: number } {
  const p = g.attributes.position as THREE.BufferAttribute;
  const idx = g.index;
  const n = idx ? idx.count : p.count;
  const keyOf = new Map<string, number>();
  const id = (i: number) => {
    const k = `${Math.round(p.getX(i) * 1000)},${Math.round(p.getY(i) * 1000)},${Math.round(p.getZ(i) * 1000)}`;
    let v = keyOf.get(k);
    if (v === undefined) keyOf.set(k, (v = keyOf.size));
    return v;
  };
  const directed = new Map<string, number>();
  for (let t = 0; t < n; t += 3) {
    const v = [id(idx ? idx.getX(t) : t), id(idx ? idx.getX(t + 1) : t + 1), id(idx ? idx.getX(t + 2) : t + 2)];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue;
    for (let e = 0; e < 3; e++) {
      const k = `${v[e]}>${v[(e + 1) % 3]}`;
      directed.set(k, (directed.get(k) ?? 0) + 1);
    }
  }
  let open = 0, flipped = 0;
  const seen = new Set<string>();
  for (const [k, c] of directed) {
    const [a, b] = k.split('>');
    const u = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(u)) continue;
    seen.add(u);
    const r = directed.get(`${b}>${a}`) ?? 0;
    if ((c + r) % 2) open++;
    else if (c !== r) flipped++;
  }
  return { open, flipped, triangles: n / 3 };
}
