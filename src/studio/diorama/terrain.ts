// The ground of a scene diorama: heights on a grid of points over the case floor, raised,
// lowered, smoothed, flattened and painted with brushes; shown with a colour per point and
// printed as a closed relief, cut into tiles that fit the printer.
import * as THREE from 'three';
import type { Diorama } from '../../shared/model';
import { fieldGeometry, noise2 } from './geo';

export type Terrain = NonNullable<Diorama['terrain']>;

/** Ground colours to paint with. */
export const PAINTS: [string, string][] = [
  ['#6f9a45', 'Grass'], ['#a7b86a', 'Dry grass'], ['#3f6e34', 'Forest floor'], ['#8a6f4e', 'Earth'], ['#d8c48c', 'Sand'],
  ['#8c8880', 'Rock'], ['#5c5a55', 'Road'], ['#3d86b8', 'Water bed'], ['#f2f4f5', 'Snow'],
];

/** Height every new ground starts at (so there is room to dig). */
export const GROUND = 20;
/** Thickness under the lowest point of a printed relief. */
export const PRINT_BASE = 3;

export function caseSize(d: Diorama): [number, number, number] {
  const c = d.case ?? [1200, 600, 600];
  return [c[0], c[1], c[2]];
}

/** A flat ground for a case: points about every `spacing` mm. */
export function newTerrain(w: number, depth: number, spacing = 10): Terrain {
  const cols = Math.max(8, Math.min(257, Math.round(w / spacing) + 1));
  const rows = Math.max(8, Math.min(257, Math.round(depth / spacing) + 1));
  return { cols, rows, heights: new Array(cols * rows).fill(GROUND), paint: new Array(cols * rows).fill(PAINTS[0][0]) };
}

/** The same ground on a new grid (finer or coarser), keeping its shape and colours. */
export function resample(t: Terrain, cols: number, rows: number): Terrain {
  const out: Terrain = { cols, rows, heights: new Array(cols * rows), paint: new Array(cols * rows) };
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const u = i / (cols - 1), v = j / (rows - 1);
      out.heights[j * cols + i] = sample(t, u, v);
      const si = Math.round(u * (t.cols - 1)), sj = Math.round(v * (t.rows - 1));
      out.paint[j * cols + i] = t.paint[sj * t.cols + si] ?? PAINTS[0][0];
    }
  return out;
}

/** Height at a fraction (0..1) across and back to front. */
export function sample(t: Terrain, u: number, v: number): number {
  const x = Math.max(0, Math.min(1, u)) * (t.cols - 1), z = Math.max(0, Math.min(1, v)) * (t.rows - 1);
  const i = Math.min(t.cols - 2, Math.floor(x)), j = Math.min(t.rows - 2, Math.floor(z));
  const fx = x - i, fz = z - j;
  const h = (a: number, b: number) => t.heights[b * t.cols + a];
  return (h(i, j) * (1 - fx) + h(i + 1, j) * fx) * (1 - fz) + (h(i, j + 1) * (1 - fx) + h(i + 1, j + 1) * fx) * fz;
}

/** Ground height (mm) at a point given in millimetres from the case centre. */
export function heightAt(t: Terrain | undefined, w: number, depth: number, x: number, z: number): number {
  if (!t) return 0;
  return sample(t, x / w + 0.5, z / depth + 0.5);
}

export type BrushMode = 'raise' | 'lower' | 'smooth' | 'flatten' | 'noise' | 'paint';

const bump = noise2(7331);

/**
 * One dab of a brush at (x, z) (mm from the centre). Strength 0..1; `target` is the flatten
 * height; returns whether anything changed.
 */
export function dab(t: Terrain, w: number, depth: number, x: number, z: number, radius: number, strength: number, mode: BrushMode, o: { target?: number; color?: string; max?: number } = {}): boolean {
  const sx = w / (t.cols - 1), sz = depth / (t.rows - 1);
  const ci = (x + w / 2) / sx, cj = (z + depth / 2) / sz;
  const ri = radius / sx, rj = radius / sz;
  const i0 = Math.max(0, Math.floor(ci - ri)), i1 = Math.min(t.cols - 1, Math.ceil(ci + ri));
  const j0 = Math.max(0, Math.floor(cj - rj)), j1 = Math.min(t.rows - 1, Math.ceil(cj + rj));
  const step = radius * 0.05 * strength;
  const max = o.max ?? 1e9;
  const src = mode === 'smooth' ? t.heights.slice() : t.heights;
  let changed = false;
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const dx = (i - ci) * sx, dz = (j - cj) * sz;
      const r = Math.hypot(dx, dz) / radius;
      if (r >= 1) continue;
      const f = 0.5 + 0.5 * Math.cos(Math.PI * r);
      const n = j * t.cols + i;
      const h = t.heights[n];
      let v = h;
      switch (mode) {
        case 'raise': v = h + step * f; break;
        case 'lower': v = h - step * f; break;
        case 'flatten': v = h + ((o.target ?? h) - h) * Math.min(1, strength * f * 0.6); break;
        case 'noise': v = h + (bump(i * 0.35, j * 0.35) - 0.5) * 2 * step * f; break;
        case 'smooth': {
          let s = 0, c = 0;
          for (let b = -1; b <= 1; b++)
            for (let a = -1; a <= 1; a++) {
              const ii = i + a, jj = j + b;
              if (ii < 0 || jj < 0 || ii >= t.cols || jj >= t.rows) continue;
              s += src[jj * t.cols + ii];
              c++;
            }
          v = h + (s / c - h) * Math.min(1, strength * f);
          break;
        }
        case 'paint':
          if (r < 0.35 + 0.6 * strength && o.color && t.paint[n] !== o.color) {
            t.paint[n] = o.color;
            changed = true;
          }
          continue;
      }
      v = Math.max(0, Math.min(max, v));
      if (Math.abs(v - h) > 1e-4) {
        t.heights[n] = v;
        changed = true;
      }
    }
  return changed;
}

/** Heights from a picture's brightness: black at `low`, white at `high` (mm). */
export function fromPicture(t: Terrain, img: CanvasImageSource & { width: number; height: number }, low: number, high: number) {
  const c = document.createElement('canvas');
  c.width = t.cols;
  c.height = t.rows;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, t.cols, t.rows);
  const px = g.getImageData(0, 0, t.cols, t.rows).data;
  for (let n = 0; n < t.cols * t.rows; n++) {
    const l = (0.2126 * px[n * 4] + 0.7152 * px[n * 4 + 1] + 0.0722 * px[n * 4 + 2]) / 255;
    t.heights[n] = low + (high - low) * l;
  }
}

const colorCache = new Map<string, THREE.Color>();
const col = (s: string) => {
  let c = colorCache.get(s);
  if (!c) colorCache.set(s, (c = new THREE.Color(s)));
  return c;
};

/**
 * The ground as shown: its top (a colour per point, smooth) and its sides and bottom down to
 * `-base`; millimetres, centred on the case.
 */
export class GroundMesh {
  top: THREE.Mesh;
  sides: THREE.Mesh;
  group = new THREE.Group();
  private t: Terrain;
  constructor(t: Terrain, readonly w: number, readonly depth: number, private base = 12, sideColor = '#3a3530') {
    this.t = t;
    const g = new THREE.BufferGeometry();
    const n = t.cols * t.rows;
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    const idx: number[] = [];
    for (let j = 0; j < t.rows - 1; j++)
      for (let i = 0; i < t.cols - 1; i++) {
        const a = j * t.cols + i, b = a + 1, c = a + t.cols, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    g.setIndex(idx);
    this.top = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }));
    this.top.receiveShadow = true;
    this.top.castShadow = true;
    this.top.name = 'Ground';
    this.sides = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ color: sideColor, roughness: 0.9 }));
    this.sides.name = 'Ground base';
    this.group.add(this.top, this.sides);
    this.update();
  }

  get terrain() { return this.t; }

  /** Takes changed heights and colours (the same grid). */
  update(t = this.t) {
    this.t = t;
    const { cols, rows } = t;
    const g = this.top.geometry;
    const p = g.attributes.position as THREE.BufferAttribute, c = g.attributes.color as THREE.BufferAttribute, uv = g.attributes.uv as THREE.BufferAttribute;
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const n = j * cols + i;
        p.setXYZ(n, (i / (cols - 1) - 0.5) * this.w, t.heights[n], (j / (rows - 1) - 0.5) * this.depth);
        const k = col(t.paint[n] ?? PAINTS[0][0]);
        c.setXYZ(n, k.r, k.g, k.b);
        uv.setXY(n, i / (cols - 1), 1 - j / (rows - 1));
      }
    p.needsUpdate = c.needsUpdate = uv.needsUpdate = true;
    g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    // Sides: a strip down from the edge heights, and the bottom.
    const pos: number[] = [];
    const edge = (pts: [number, number, number][]) => {
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        pos.push(a[0], a[1], a[2], a[0], -this.base, a[2], b[0], -this.base, b[2]);
        pos.push(a[0], a[1], a[2], b[0], -this.base, b[2], b[0], b[1], b[2]);
      }
    };
    const P = (i: number, j: number): [number, number, number] => [(i / (cols - 1) - 0.5) * this.w, t.heights[j * cols + i], (j / (rows - 1) - 0.5) * this.depth];
    const back: [number, number, number][] = [], front: [number, number, number][] = [], left: [number, number, number][] = [], right: [number, number, number][] = [];
    for (let i = 0; i < cols; i++) { back.push(P(cols - 1 - i, 0)); front.push(P(i, rows - 1)); }
    for (let j = 0; j < rows; j++) { left.push(P(0, j)); right.push(P(cols - 1, rows - 1 - j)); }
    edge(back); edge(front); edge(left); edge(right);
    const hw = this.w / 2, hd = this.depth / 2, y = -this.base;
    pos.push(-hw, y, -hd, hw, y, -hd, hw, y, hd, -hw, y, -hd, hw, y, hd, -hw, y, hd);
    const s = new THREE.BufferGeometry();
    s.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    s.computeVertexNormals();
    this.sides.geometry.dispose();
    this.sides.geometry = s;
  }

  dispose() {
    this.top.geometry.dispose();
    this.sides.geometry.dispose();
    (this.top.material as THREE.Material).dispose();
    (this.sides.material as THREE.Material).dispose();
  }
}

/**
 * The ground as printable tiles: closed solids standing on y = 0 with `base` mm under the lowest
 * point, cut on the grid so neighbouring tiles meet exactly and each fits the bed.
 */
export function reliefTiles(t: Terrain, w: number, depth: number, bed: [number, number], base = PRINT_BASE, margin = 10): { name: string; geometry: THREE.BufferGeometry; at: [number, number] }[] {
  const sx = w / (t.cols - 1), sz = depth / (t.rows - 1);
  const maxX = Math.max(1, Math.floor((bed[0] - margin) / sx)), maxZ = Math.max(1, Math.floor((bed[1] - margin) / sz));
  const nx = Math.ceil((t.cols - 1) / maxX), nz = Math.ceil((t.rows - 1) / maxZ);
  const per = (n: number, total: number) => Array.from({ length: n + 1 }, (_, i) => Math.round((i * total) / n));
  const xs = per(nx, t.cols - 1), zs = per(nz, t.rows - 1);
  const low = Math.min(...t.heights);
  const out: { name: string; geometry: THREE.BufferGeometry; at: [number, number] }[] = [];
  for (let b = 0; b < nz; b++)
    for (let a = 0; a < nx; a++) {
      const i0 = xs[a], i1 = xs[a + 1], j0 = zs[b], j1 = zs[b + 1];
      const x0 = i0 * sx, x1 = i1 * sx, z0 = j0 * sz, z1 = j1 * sz;
      const h = (x: number, z: number) => base + sample(t, x / w, z / depth) - low;
      const g = fieldGeometry(0, 0, x1 - x0, z1 - z0, i1 - i0, j1 - j0, (x, z) => h(x + x0, z + z0), 0);
      out.push({ name: nx * nz > 1 ? `Ground ${String.fromCharCode(65 + b)}${a + 1}` : 'Ground', geometry: g, at: [x0 - w / 2, z0 - depth / 2] });
    }
  return out;
}
