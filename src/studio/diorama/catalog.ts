// The parts of modular diorama kits, made from a few measurements (no model files): floor tiles,
// wall panels, props and the pieces that join them. Millimetres, Y up.
//
// How a kit goes together: floor tiles are joined from below by bow-tie keys in pockets at the
// middle of every edge. A groove runs between neighbouring tiles; walls stand on the grooves with
// a tongue along their foot, and a post with a cross-shaped peg stands at every corner where walls
// meet. Upper floors rest on the walls and posts. A display frame of border pieces can surround
// the ground floor (it continues the grooves and pockets so outer walls sit as firmly).
import * as THREE from 'three';
import { S, Solid, area, clipRect, hash, ngon, noise2, octo, rect, rng, shape, type P2 } from './geo';
import { addMoreParts } from './catalog-more';

// ---------------------------------------------------------------- measurements

export interface Dims {
  /** Grid module (mm). */
  cell: number;
  /** Wall height of a level above the floor slab (mm). */
  storey: number;
  /** Floor slab thickness (mm). */
  slab: number;
  /** Wall thickness (mm). */
  wall: number;
  /** Clearance of slots and keys (mm). */
  fit: number;
  /** Millimetres per real metre at the diorama's scale. */
  u: number;
  /** One level: slab + storey. */
  pitch: number;
  /** Depth of tongues and pegs below the slab top. */
  tab: number;
  key: { l: number; w: number; n: number; t: number };
  /** Width of the display frame. */
  frame: number;
  /** How tiles join: bow-tie keys, dog-bone clips (more forgiving to print), or magnets in pockets under each
   *  edge (for a steel base sheet). */
  joint: Joint;
  /** Magnet diameter and height (mm). */
  magnet: [number, number];
}

export type Joint = 'keys' | 'clips' | 'magnets';
export const JOINTS: [Joint, string][] = [['keys', 'Bow-tie keys'], ['clips', 'Dog-bone clips'], ['magnets', 'Magnets (on a steel sheet)']];
export const MAGNETS: [number, number][] = [[5, 1], [5, 2], [6, 2], [6, 3], [8, 2], [8, 3], [10, 2], [10, 3]];

/** Common miniature scales: the module and storey that suit each (real ≈ 0.9–1.5 m module, 2.7–2.9 m storey). */
export const SCALES: { n: number; name: string; cell: number; storey: number }[] = [
  { n: 12, name: 'Collector', cell: 75, storey: 225 },
  { n: 18, name: 'Action', cell: 50, storey: 150 },
  { n: 24, name: 'Model car', cell: 40, storey: 112 },
  { n: 35, name: 'Military', cell: 30, storey: 78 },
  { n: 56, name: 'Tabletop', cell: 25, storey: 50 },
  { n: 72, name: 'Aircraft', cell: 20, storey: 40 },
  { n: 87, name: 'Railway HO', cell: 20, storey: 32 },
  { n: 144, name: 'Micro', cell: 20, storey: 20 },
];

/** Height of a 1.8 m person at a scale (mm). */
export const figureHeight = (scale: number) => Math.round((1800 / scale) * 10) / 10;

export function scaleLabel(n: number): string {
  const s = SCALES.find((x) => x.n === n);
  return `1:${n}${s ? ` · ${s.name}` : ''} · ${Math.round(figureHeight(n))} mm figure`;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const r2 = (v: number) => Math.round(v * 100) / 100;

export function defaultStorey(scale: number, cell: number): number {
  const s = SCALES.find((x) => x.n === scale);
  if (s && s.cell === cell) return s.storey;
  return Math.round(clamp(2800 / scale, cell * 0.8, cell * 4.5));
}

export function dims(d: { cell: number; storey?: number; scale: number; fit?: number; joint?: Joint; magnet?: [number, number] }): Dims {
  const cell = clamp(d.cell || 50, 10, 200);
  const storey = clamp(d.storey || defaultStorey(d.scale, cell), 8, 600);
  const magnet = d.magnet ?? [6, 2];
  // Magnets need a slab as thick as they are, with a skin over them.
  const slab = Math.max(r2(clamp(cell * 0.1, 3, 8)), d.joint === 'magnets' ? r2(magnet[1] + 1.1) : 0);
  const wall = r2(clamp(cell * 0.1, 2.4, 8));
  const fit = clamp(d.fit ?? 0.15, 0, 1);
  return {
    cell, storey, slab, wall, fit, u: 1000 / (d.scale || 18), pitch: slab + storey,
    tab: r2(slab / 2 - 0.2),
    key: { l: r2(cell * 0.3), w: r2(cell * 0.2), n: r2(cell * 0.1), t: r2(slab / 2 - 0.2) },
    frame: r2(cell * 0.3),
    joint: d.joint ?? 'keys', magnet,
  };
}

/** Magnets a kit needs: four under every floor tile and one under every frame piece that has room for one. */
export function magnetsFit(k: Dims): boolean {
  return k.magnet[0] / 2 + k.fit < (k.frame - k.wall / 4 - k.fit) / 2 - 0.4;
}

// ---------------------------------------------------------------- collections

export type PartKind = 'floor' | 'wall' | 'prop' | 'post' | 'key' | 'frame' | 'corner';

export interface PartDef {
  id: string;
  name: string;
  kind: PartKind;
  /** How it lies on the printer: as placed, on its back (walls: decorated face up) or on its side (posts). */
  print: 'upright' | 'back' | 'side';
  /** Has overhangs that want supports. */
  supports?: boolean;
  /** Floors that face a way (roofs, stairs, roads, tracks): kept as turned, never turned at random. */
  directional?: boolean;
  /** Props: shrinks to fit one cell in a kit. */
  build: (k: Dims, r: () => number) => Solid;
}

export interface Collection {
  id: string;
  name: string;
  blurb: string;
  /** Colours of the slots: base, relief, trim, wood, metal, plant, water, dark, stone, accent. */
  colors: string[];
  floors: string[];
  walls: string[];
  props: string[];
  /** Roofs, stairwells and parapets that suit the collection (any part can be used with any collection). */
  roofs: string[];
  /** Parts the templates use. */
  roles: { floor: string; floor2: string; wall: string; window: string; door: string; arch: string; props: string[]; roof?: string };
}

const PARTS = new Map<string, PartDef>();
const def = (p: PartDef) => void PARTS.set(p.id, p);
export const partDef = (id: string) => PARTS.get(id);
/** Catalogue parts (parts made from the exhibit's models are left out). */
export const allParts = () => [...PARTS.values()].filter((p) => !p.id.startsWith('custom:'));
/** Adds or replaces a part (parts made from models). */
export const definePart = (p: PartDef) => def(p);

/** A plain floor tile (both layers with the kit's joints), for parts made from models to stand on. */
export function plainTile(k: Dims): Solid {
  const s = new Solid();
  tileBase(k, s, S.base);
  return s;
}

/** A plain wall panel with its tongue, for parts made from models to decorate. */
export function plainWall(k: Dims): Solid {
  return wallPanel(k, { surface: 'plain' }, () => 0.5);
}

// ---------------------------------------------------------------- floors

export type Pattern = 'cobble' | 'flags' | 'planks' | 'tiles' | 'bigtiles' | 'checker' | 'tread' | 'concrete' | 'grate' | 'plates' | 'hex' | 'duck' | 'grass' | 'dirt' | 'sand' | 'water' | 'path' | 'gravel' | 'rubble' | 'road' | 'zebra' | 'track' | 'platform';

/** The pocket a joining piece sits in, as (along the edge from its middle, depth in from the edge), grown by
 *  the fit: half a bow-tie key, or half a dog-bone clip (a neck into a round end). Magnets need no pocket here. */
export function pocket(k: Dims): P2[] {
  const f = k.fit, { l, w, n } = k.key;
  if (k.joint === 'magnets') return [];
  if (k.joint === 'clips') {
    const { rc: rc0, nh: nh0 } = clipSize(k);
    const rc = rc0 + f, nh = nh0 + f, cz = l / 2 - rc0;
    const d1 = cz - Math.sqrt(Math.max(0, rc * rc - nh * nh));
    const a0 = Math.atan2(d1 - cz, -nh), a1 = Math.atan2(d1 - cz, nh);
    const pts: P2[] = [[-nh, 0], [-nh, d1]];
    // Round the far side of the circle, from the left of the neck to its right.
    let sweep = a1 - a0;
    if (sweep > 0) sweep -= 2 * Math.PI;
    for (let i = 1; i < 16; i++) {
      const t = a0 + (sweep * i) / 16;
      pts.push([Math.cos(t) * rc, cz + Math.sin(t) * rc]);
    }
    pts.push([nh, d1], [nh, 0]);
    return pts;
  }
  return [[-n / 2 - f, 0], [-w / 2 - f, l / 2 + f], [w / 2 + f, l / 2 + f], [n / 2 + f, 0]];
}

/** A dog-bone clip as long as a key: round ends a quarter of its length across, joined by a neck. */
function clipSize(k: Dims): { rc: number; nh: number } {
  const rc = Math.min(k.key.w / 2, k.key.l / 4);
  return { rc, nh: Math.min(k.key.n / 2, rc * 0.7) };
}

/** The lower layer of a tile: a square with a pocket (half a key or clip) at the middle of each edge. */
function lowerOutline(k: Dims): P2[] {
  const a = k.cell / 2;
  const c: P2[] = [[-a, -a], [a, -a], [a, a], [-a, a]];
  const pk = pocket(k);
  const pts: P2[] = [];
  for (let e = 0; e < 4; e++) {
    const p = c[e], q = c[(e + 1) % 4];
    const dx = (q[0] - p[0]) / (2 * a), dz = (q[1] - p[1]) / (2 * a);
    // Counter-clockwise in (x, z): the inside is on the left of each edge.
    const at = (s: number, d: number): P2 => [p[0] + dx * s - dz * d, p[1] + dz * s + dx * d];
    pts.push(p, ...pk.map(([s, d]) => at(a + s, d)));
  }
  return pts;
}

/** Magnet pockets under a tile: one near the middle of each edge (centres), and their radius with the fit. */
function magnetHoles(k: Dims): { at: P2[]; r: number; depth: number } {
  const a = k.cell / 2, [md, mh] = k.magnet, r = md / 2 + k.fit;
  const inset = r + Math.max(1, k.wall / 4 + k.fit + 0.6);
  return { at: [[0, -a + inset], [a - inset, 0], [0, a - inset], [-a + inset, 0]], r, depth: mh + 0.3 };
}

/** The base of a tile (both layers, with its pockets or magnet holes): `slab` slot, up to the slab's top. */
function tileBase(k: Dims, s: Solid, slab: number) {
  const a = k.cell / 2, g = k.wall / 4 + k.fit, top = k.slab;
  const upper = rect(-a + g, -a + g, a - g, a - g);
  if (k.joint !== 'magnets') {
    s.prism(lowerOutline(k), 0, k.slab / 2, slab);
    s.prism(upper, k.slab / 2 - 0.01, top, slab);
    return;
  }
  // Magnets: round pockets from below, as deep as the magnets, through the lower layer and into the upper one.
  const mh = magnetHoles(k);
  holed(s, slab, lowerOutline(k), upper, k.slab / 2, top, mh.at.map(([x, z]) => ngon(x, z, mh.r, 20)), Math.min(mh.depth, top - 0.8));
}

/**
 * Two layers (the lower outline up to `mid`, the upper one from there to `top`) with blind round holes from below
 * up to `depth` and openings right through, each part a closed solid.
 */
function holed(s: Solid, slot: number, lower: P2[], upper: P2[], mid: number, top: number, holes: P2[][], depth: number, through: P2[][] = []) {
  const flip = (pts: P2[]): P2[] => pts.map(([x, z]): P2 => [x, -z]);
  const cut = (outline: P2[], hs: P2[][], y0: number, y1: number) => {
    if (y1 - y0 < 1e-3) return;
    if (hs.length) s.extrude(shape(flip(outline), hs.map(flip)), y0, y1, slot, 12, MAT_XZ);
    else s.prism(outline, y0, y1, slot);
  };
  const both = [...holes, ...through];
  if (depth <= mid) {
    cut(lower, both, 0, depth);
    cut(lower, through, depth - 0.01, mid);
    cut(upper, through, mid - 0.01, top);
  } else {
    cut(lower, both, 0, mid);
    cut(upper, both, mid - 0.01, depth);
    cut(upper, through, depth - 0.01, top);
  }
}

/** An upper floor tile with an opening the stairs come up through (clear of the pockets and magnets), with a
 *  low rail along its back. */
function stairwellTile(k: Dims): Solid {
  const s = new Solid();
  const mh = magnetHoles(k);
  const a = k.cell / 2, g = k.wall / 4 + k.fit, top = k.slab;
  // The opening stays clear of the pockets (and of the magnets, nearer the middle on small tiles).
  const h = k.joint === 'magnets' ? Math.min(k.cell * 0.3, Math.abs(mh.at[0][1]) - mh.r - 0.6) : k.cell * 0.3;
  const hole = rect(-h, -h, h, h);
  const magnets = k.joint === 'magnets' ? mh.at.map(([x, z]) => ngon(x, z, mh.r, 20)) : [];
  holed(s, S.wood, lowerOutline(k), rect(-a + g, -a + g, a - g, a - g), k.slab / 2, top, magnets, Math.min(mh.depth, top - 0.8), [hole]);
  const u = k.u, pw = Math.max(0.7, 0.05 * u), rh = Math.min(1.0 * u, k.storey * 0.4);
  for (const x of [-h, 0, h - pw]) s.box(x, top - 0.01, -h - pw, x + pw, top + rh, -h, S.metal);
  s.box(-h, top + rh - 0.01, -h - pw, h, top + rh + pw, -h, S.metal);
  return s;
}

/** Shapes drawn in (x, −z) and extruded along +z become prisms standing along +y (x and z kept). */
const MAT_XZ = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

/** Inner square the floor's surface pattern covers (clear of the walls standing on its edges). */
const inner = (k: Dims) => k.cell / 2 - k.wall / 2 - 0.25;

function floorTile(k: Dims, pattern: Pattern, slab: number, relief: number, r: () => number, alt = relief): Solid {
  const s = new Solid();
  const top = k.slab;
  tileBase(k, s, slab);
  const b = inner(k);
  const u = k.u;
  const y0 = top - 0.01;
  const put = (poly: P2[], h: number, slot = relief) => {
    const c = clipRect(poly, -b, -b, b, b);
    if (c.length >= 3) s.prism(c, y0, top + h, slot);
  };
  switch (pattern) {
    case 'cobble': {
      const st = Math.max(2.2, 0.12 * u), gap = Math.max(0.45, st * 0.14), p = st + gap;
      for (let z = -b, row = 0; z < b; z += p, row++)
        for (let x = -b - (row % 2) * (p / 2); x < b; x += p) {
          const w = st * (0.85 + r() * 0.25), h = st * (0.85 + r() * 0.15);
          put(octo(x, z, x + w, z + h, st * 0.2), 0.45 + r() * 0.35);
        }
      break;
    }
    case 'flags': {
      const fh = Math.max(4, 0.45 * u), gap = Math.max(0.5, fh * 0.06);
      for (let z = -b; z < b; ) {
        const h = fh * (0.75 + r() * 0.5);
        for (let x = -b - r() * fh * 0.6; x < b; ) {
          const w = fh * (0.7 + r() * 0.8);
          put(octo(x, z, x + w - gap, z + h - gap, gap * 0.6), 0.45 + r() * 0.25);
          x += w;
        }
        z += h;
      }
      break;
    }
    case 'planks':
    case 'duck': {
      const bw = Math.max(2, 0.16 * u), gap = pattern === 'duck' ? Math.max(0.8, bw * 0.35) : Math.max(0.35, bw * 0.06);
      for (let z = -b; z < b; z += bw + gap)
        for (let x = -b - r() * 2 * u; x < b; ) {
          const len = pattern === 'duck' ? 4 * b : Math.max(6, (0.9 + r() * 1.6) * u);
          put(rect(x, z, x + len - gap, z + bw), 0.55 + r() * 0.15);
          x += len;
        }
      break;
    }
    case 'tiles':
    case 'bigtiles':
    case 'checker': {
      const ts = pattern === 'bigtiles' ? Math.max(4, 0.6 * u) : pattern === 'checker' ? Math.max(3, 0.4 * u) : Math.max(2.4, 0.3 * u);
      const n = Math.max(1, Math.round((2 * b) / ts)), step = (2 * b) / n, gap = Math.max(0.4, step * 0.05);
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          const x = -b + i * step, z = -b + j * step;
          put(rect(x + gap / 2, z + gap / 2, x + step - gap / 2, z + step - gap / 2), 0.5 + r() * 0.08, pattern === 'checker' && (i + j) % 2 ? alt : relief);
        }
      break;
    }
    case 'concrete': {
      const n = Math.max(1, Math.round((2 * b) / Math.max(8, 1.2 * u))), step = (2 * b) / n;
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) put(rect(-b + i * step + 0.3, -b + j * step + 0.3, -b + (i + 1) * step - 0.3, -b + (j + 1) * step - 0.3), 0.35 + r() * 0.1);
      break;
    }
    case 'tread': {
      put(rect(-b, -b, b, b), 0.3);
      const ld = Math.max(1.6, 0.035 * u), pitch = ld * 1.35;
      for (let z = -b + pitch / 2, j = 0; z < b; z += pitch, j++)
        for (let x = -b + pitch / 2, i = 0; x < b; x += pitch, i++) {
          const t = (i + j) % 2 ? Math.PI / 4 : -Math.PI / 4;
          const c = Math.cos(t), sn = Math.sin(t), hl = ld / 2, hw = ld * 0.16;
          const lz: P2[] = [[-hl, 0], [0, -hw], [hl, 0], [0, hw]];
          const poly = lz.map(([px, pz]): P2 => [x + px * c - pz * sn, z + px * sn + pz * c]);
          if (Math.abs(x) + ld < b && Math.abs(z) + ld < b) s.prism(poly, top + 0.28, top + 0.65, relief);
        }
      break;
    }
    case 'grate': {
      const gp = Math.max(1.6, 0.045 * u), bw = Math.max(0.6, gp * 0.35);
      for (let z = -b; z < b - bw; z += gp) put(rect(-b, z, b, z + bw), 0.8);
      for (let x = -b; x < b - bw; x += gp * 4) put(rect(x, -b, x + bw, b), 0.75);
      put(rect(-b, -b, b, -b + bw * 1.5), 0.85);
      put(rect(-b, b - bw * 1.5, b, b), 0.85);
      break;
    }
    case 'plates': {
      const gap = Math.max(0.7, k.cell * 0.015), h = 0.6;
      const pts = [-b, 0, b];
      for (let i = 0; i < 2; i++)
        for (let j = 0; j < 2; j++) {
          const x0 = pts[i] + gap / 2, x1 = pts[i + 1] - gap / 2, z0 = pts[j] + gap / 2, z1 = pts[j + 1] - gap / 2;
          if (i === 1 && j === 0) {
            // A vent plate: ribs.
            put(rect(x0, z0, x1, z1), 0.25);
            const rp = Math.max(1.4, (z1 - z0) / 8);
            for (let z = z0 + rp / 2; z < z1 - rp / 2; z += rp) s.prism(rect(x0 + 1, z, x1 - 1, z + rp * 0.45), top + 0.24, top + h, S.metal);
            continue;
          }
          put(octo(x0, z0, x1, z1, gap), h);
          const bi = Math.max(1, (x1 - x0) * 0.08), br = Math.max(0.45, k.cell * 0.009);
          for (const [bx, bz] of [[x0 + bi, z0 + bi], [x1 - bi, z0 + bi], [x0 + bi, z1 - bi], [x1 - bi, z1 - bi]] as P2[]) s.cyl(br, 0.45, bx, top + h - 0.01, bz, S.metal, { seg: 8 });
        }
      break;
    }
    case 'gravel': {
      const nz = noise2(0x51a7);
      const n = clamp(Math.round((2 * b) / 0.8), 8, 64);
      s.field(-b, -b, b, b, n, n, (x, z) => 0.3 + 0.3 * nz(x / 0.7, z / 0.7) + 0.15 * nz(x / 2.3, z / 2.3), y0, relief);
      break;
    }
    case 'rubble': {
      // Irregular stones on a jittered grid, each its own polygon.
      const st = Math.max(3, 0.4 * u), gap = Math.max(0.5, st * 0.08);
      for (let z = -b + st / 2; z < b + st / 2; z += st)
        for (let x = -b + st / 2; x < b + st / 2; x += st) {
          const cx = x + (r() - 0.5) * st * 0.3, cz = z + (r() - 0.5) * st * 0.3;
          put(ngon(cx, cz, (st / 2 - gap) * (0.85 + r() * 0.3), 5 + Math.floor(r() * 3), r() * Math.PI), 0.5 + r() * 0.7);
        }
      break;
    }
    case 'road':
    case 'zebra': {
      // Asphalt with markings along x (the way the traffic goes).
      const e = k.cell / 2 - k.wall / 4 - k.fit;
      s.field(-e, -e, e, e, 24, 24, (x, z) => 0.25 + 0.06 * Math.sin(x * 3.1 + z * 1.7) * Math.cos(z * 2.3 - x), y0, relief);
      const lw = Math.max(0.8, 0.12 * u), mark = (x0: number, z0: number, x1: number, z1: number) => {
        const c = clipRect(rect(x0, z0, x1, z1), -e, -e, e, e);
        if (c.length >= 3) s.prism(c, y0 + 0.2, top + 0.4, S.trim);
      };
      if (pattern === 'road') {
        const dl = Math.max(3, 3 * u), period = Math.max(5, 6 * u);
        for (let x = -e + (period - dl) / 2; x < e; x += period) mark(x, -lw / 2, Math.min(e, x + dl), lw / 2);
        mark(-e, e - 2 * lw, e, e - lw);
        mark(-e, -e + lw, e, -e + 2 * lw);
      } else {
        const sw = Math.max(2, 0.5 * u);
        for (let z = -e + sw / 2; z < e - sw / 2; z += 2 * sw) mark(-e * 0.8, z, e * 0.8, z + sw);
      }
      break;
    }
    case 'track': {
      // Ballast, sleepers across and two rails along x (standard gauge), reaching the tile's edges.
      const e = k.cell / 2 - k.wall / 4 - k.fit;
      const nz = noise2(0x7a3);
      s.field(-e, -e, e, e, 28, 28, (x, z) => 0.5 + 0.35 * nz(x / 0.6, z / 0.6), y0, S.stone);
      const gauge = 1.435 * u, sl = Math.min(2.6 * u, 2 * e - 1), sw = Math.max(1, 0.25 * u), sp = Math.max(2.4, 0.65 * u);
      const sh = Math.max(0.8, 0.16 * u), rh = Math.max(0.8, 0.15 * u), rw = Math.max(0.6, 0.07 * u);
      for (let x = -e + sp / 2; x < e - sw / 2; x += sp) s.box(x - sw / 2, top + 0.3, -sl / 2, x + sw / 2, top + 0.3 + sh, sl / 2, S.wood);
      for (const z of [-gauge / 2, gauge / 2]) {
        s.box(-e, top + 0.3 + sh - 0.01, z - rw * 1.2, e, top + 0.3 + sh + rh * 0.3, z + rw * 1.2, S.metal);
        s.box(-e, top + 0.3 + sh + rh * 0.3 - 0.01, z - rw / 2, e, top + 0.3 + sh + rh, z + rw / 2, S.metal);
      }
      break;
    }
    case 'platform': {
      // Paving with a yellow safety line and coping stones along the platform edge (+z).
      const ts = Math.max(4, 0.6 * u), n = Math.max(1, Math.round((2 * b) / ts)), step = (2 * b) / n, gap = Math.max(0.4, step * 0.05);
      const edge = b - Math.max(2, 0.5 * u);
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          const x = -b + i * step, z = -b + j * step;
          if (z + step > edge) continue;
          put(rect(x + gap / 2, z + gap / 2, x + step - gap / 2, Math.min(edge - gap, z + step - gap / 2)), 0.45);
        }
      const ly = Math.max(1, 0.1 * u);
      put(rect(-b, edge - ly * 3.5, b, edge - ly * 2.5), 0.6, S.accent);
      put(rect(-b, edge, b, b), 0.8, S.stone);
      break;
    }
    case 'hex': {
      const hr = Math.max(2.2, 0.2 * u), gap = Math.max(0.45, hr * 0.08);
      const w = Math.sqrt(3) * hr;
      for (let row = 0, z = -b - hr; z < b + hr; z += hr * 1.5, row++)
        for (let x = -b - w + (row % 2) * (w / 2); x < b + w; x += w) put(ngon(x, z, hr - gap / 2, 6, Math.PI / 6), 0.5 + r() * 0.1);
      break;
    }
    case 'grass':
    case 'dirt':
    case 'sand':
    case 'water':
    case 'path': {
      const nz = noise2(hash(pattern) ^ 0x9e37);
      const n = clamp(Math.round((2 * b) / 1.1), 8, 56);
      const f = pattern === 'grass'
        ? (x: number, z: number) => 0.45 + 0.55 * nz(x / 2.8, z / 2.8) + 0.25 * nz(x / 0.9, z / 0.9)
        : pattern === 'sand'
          ? (x: number, z: number) => 0.35 + 0.18 * Math.sin(x / 2.2 + 1.3 * nz(x / 9, z / 9) * 3) + 0.1 * nz(x / 4, z / 4)
          : pattern === 'water'
            ? (x: number, z: number) => 0.4 + 0.08 * Math.sin(x / 1.7 + z / 3.1) + 0.06 * Math.sin(z / 1.3 - x / 4)
            : (x: number, z: number) => 0.35 + 0.45 * nz(x / 3.5, z / 3.5);
      s.field(-b, -b, b, b, n, n, f, y0, relief);
      if (pattern === 'path') {
        const st = Math.max(3, 0.45 * u);
        for (let i = 0; i < 5; i++) {
          const x = -b * 0.6 + r() * b * 1.2, z = -b + ((i + 0.5) / 5) * 2 * b;
          put(ngon(x, z, st * (0.4 + r() * 0.2), 7, r()), 0.9, S.stone);
        }
      }
      break;
    }
  }
  return s;
}

function floor(id: string, name: string, pattern: Pattern, slab: number, relief: number, alt?: number) {
  const directional = pattern === 'road' || pattern === 'zebra' || pattern === 'track' || pattern === 'platform';
  def({ id, name, kind: 'floor', print: 'upright', directional, build: (k, r) => floorTile(k, pattern, slab, relief, r, alt) });
}

// ---------------------------------------------------------------- walls

type Surface = 'plain' | 'lime' | 'brick' | 'thinbrick' | 'blocks' | 'planks' | 'ribs' | 'panels' | 'concrete' | 'rubble' | 'render';
type Opening = 'none' | 'window' | 'door' | 'steeldoor' | 'doorway' | 'arch' | 'pointed' | 'archwindow' | 'pointedwindow' | 'slit' | 'shop' | 'jaali' | 'grid' | 'shutter' | 'bulkhead' | 'embrasure' | 'vent' | 'portcullis' | 'console' | 'cell' | 'niche' | 'curtain' | 'counter';

export interface WallSpec {
  surface: Surface;
  opening?: Opening;
  /** Fraction of the storey (low walls). */
  height?: number;
  crenel?: boolean;
  body?: number;
  relief?: number;
  conduit?: boolean;
  /** A balcony in front of a door (railing), or a projecting window bay with a canopy and a small dome (jharokha). */
  balcony?: 'rail' | 'jharokha';
  /** A sloping striped awning over a shop window. */
  awning?: boolean;
}

/** An opening's outline: straight jambs from y0 to y1, then a flat, round, pointed or cut top. */
interface Profile { x0: number; x1: number; y0: number; y1: number; top: 'flat' | 'round' | 'pointed' | 'chamfer' }

/** The profile from its bottom-left up over the top to its bottom-right, grown by `g`. */
function profile(p: Profile, g = 0): P2[] {
  const { x0, x1, y0, y1 } = p;
  const span = x1 - x0, cx = (x0 + x1) / 2;
  const out: P2[] = [[x0 - g, y0]];
  if (p.top === 'flat') out.push([x0 - g, y1 + g], [x1 + g, y1 + g]);
  else if (p.top === 'chamfer') {
    const c = span * 0.28;
    out.push([x0 - g, y1 - c], [x0 + c - g * 0.4, y1 + g], [x1 - c + g * 0.4, y1 + g], [x1 + g, y1 - c]);
  } else if (p.top === 'round') {
    const r = span / 2 + g, n = 16;
    for (let i = 0; i <= n; i++) {
      const t = Math.PI - (i / n) * Math.PI;
      out.push([cx + Math.cos(t) * r, y1 + Math.sin(t) * r]);
    }
  } else {
    // Two-centred pointed arch: centres on the springing line, radius 0.8 of the span.
    const R = span * 0.8, rr = R + g, c1 = x0 + R, c2 = x1 - R;
    const th = Math.acos((cx - c1) / rr);
    const n = 10;
    for (let i = 0; i <= n; i++) {
      const t = Math.PI - (i / n) * (Math.PI - th);
      out.push([c1 + Math.cos(t) * rr, y1 + Math.sin(t) * rr]);
    }
    for (let i = 1; i <= n; i++) {
      const t = Math.PI - th - (i / n) * (Math.PI - th);
      out.push([c2 + Math.cos(t) * rr, y1 + Math.sin(t) * rr]);
    }
  }
  out.push([x1 + g, y0]);
  return out;
}

/** Highest point of a profile (grown by g). */
function profileTop(p: Profile, g = 0): number {
  return Math.max(...profile(p, g).map((q) => q[1]));
}

interface Openings {
  /** Opening reaching the floor (doors): cut from the wall's foot. */
  notch?: Profile;
  holes: P2[][];
  /** Areas the surface pattern stays out of: [x0, y0, x1, y1]. */
  clear: [number, number, number, number][];
  decorate: (s: Solid) => void;
}

function openings(k: Dims, kind: Opening, L: number, H: number, T: number): Openings {
  const u = k.u;
  const fw = Math.max(1.2, 0.08 * u), sd = 0.9;
  const front = T / 2 - 0.01;
  const out: Openings = { holes: [], clear: [], decorate: () => {} };
  const fit = (m: number, max: number) => Math.min(m * u, max);
  /** Band around a profile on the front face (U-shaped for doors, a ring for windows). */
  const surround = (s: Solid, p: Profile, closed: boolean, w = fw, slot: number = S.trim, depth = sd) => {
    const outer = profile(p, w), innerP = profile(p, 0);
    const sh = closed
      ? shape([...outer, [p.x1 + w, p.y0 - w], [p.x0 - w, p.y0 - w]], [innerP])
      : shape([...outer, ...[...innerP].reverse()]);
    s.extrude(sh, front, T / 2 + depth, slot, 12);
    out.clear.push([p.x0 - w - 0.4, closed ? p.y0 - w - 0.4 : -1, p.x1 + w + 0.4, profileTop(p, w) + 0.4]);
  };
  const sill = (s: Solid, p: Profile) => {
    const h = Math.max(1, fw);
    s.box(p.x0 - fw * 1.6, p.y0 - fw - h, front, p.x1 + fw * 1.6, p.y0 - fw + 0.01, T / 2 + 2.2, S.trim);
    out.clear.push([p.x0 - fw * 1.6 - 0.4, p.y0 - fw - h - 0.4, p.x1 + fw * 1.6 + 0.4, p.y0]);
  };
  /** A door leaf filling the opening in the back half of the wall (recessed from the front). */
  const leaf = (s: Solid, p: Profile, slot: number, holes: P2[][] = [], depth = T / 2) => {
    const pts = profile({ ...p, y0: 0 }, 0.05);
    s.extrude(shape([...pts], holes), -T / 2, -T / 2 + depth, slot, 12);
  };
  // Glazing bars are solids of their own across one opening (holes side by side with edges in
  // line would triangulate with cracks).
  const bars: [number, number, number, number][] = [];
  const panes = (x0: number, y0: number, x1: number, y1: number, cols: number, rows: number, bar: number) => {
    out.holes.push(rect(x0, y0, x1, y1));
    const w = (x1 - x0 - bar * (cols - 1)) / cols, h = (y1 - y0 - bar * (rows - 1)) / rows;
    for (let i = 1; i < cols; i++) {
      const bx = x0 + i * (w + bar) - bar;
      bars.push([bx, y0 - 0.02, bx + bar, y1 + 0.02]);
    }
    for (let j = 1; j < rows; j++) {
      const by = y0 + j * (h + bar) - bar;
      bars.push([x0 - 0.02, by, x1 + 0.02, by + bar]);
    }
  };
  switch (kind) {
    case 'none':
      break;
    case 'window': {
      const w = fit(0.9, L * 0.55), h = fit(1.3, H * 0.48), y0 = Math.min(fit(0.9, H * 0.32), H - h - H * 0.14);
      const p: Profile = { x0: -w / 2, x1: w / 2, y0, y1: y0 + h, top: 'flat' };
      panes(p.x0, p.y0, p.x1, p.y1, 2, 2, Math.max(0.9, 0.05 * u));
      out.decorate = (s) => { surround(s, p, true); sill(s, p); };
      break;
    }
    case 'archwindow':
    case 'pointedwindow': {
      const w = fit(0.9, L * 0.5), h = fit(1.1, H * 0.36), y0 = Math.min(fit(0.9, H * 0.3), H * 0.62 - h);
      const p: Profile = { x0: -w / 2, x1: w / 2, y0, y1: y0 + h, top: kind === 'archwindow' ? 'round' : 'pointed' };
      if (profileTop(p, fw) > H - 1) p.y1 = p.y0 + Math.max(1, h - (profileTop(p, fw) - H + 2));
      const pts = profile(p);
      out.holes.push([...pts]);
      out.decorate = (s) => { surround(s, p, true); sill(s, p); };
      break;
    }
    case 'door':
    case 'steeldoor':
    case 'shutter':
    case 'doorway':
    case 'arch':
    case 'pointed':
    case 'bulkhead':
    case 'portcullis': {
      const wide = kind === 'shutter' || kind === 'arch' || kind === 'pointed' || kind === 'portcullis';
      const w = fit(wide ? 1.4 : 1.0, L * (wide ? 0.7 : 0.55));
      const top = kind === 'arch' || kind === 'portcullis' ? 'round' : kind === 'pointed' ? 'pointed' : kind === 'bulkhead' ? 'chamfer' : 'flat';
      let h = fit(top === 'flat' || top === 'chamfer' ? 2.1 : 1.8, H * 0.8);
      const p: Profile = { x0: -w / 2, x1: w / 2, y0: 0, y1: h, top };
      while (profileTop(p, fw) > H - 1 && h > 1) p.y1 = h = h - 0.5;
      out.notch = p;
      out.decorate = (s) => {
        surround(s, p, false, kind === 'bulkhead' ? fw * 1.6 : fw, kind === 'bulkhead' ? S.accent : S.trim, kind === 'bulkhead' ? 1.4 : sd);
        if (kind === 'door') {
          leaf(s, p, S.accent);
          // Vertical boards and a handle on the leaf's face.
          const bw = Math.max(1.4, 0.14 * u);
          for (let x = p.x0 + 0.3; x < p.x1 - 0.5; x += bw) s.box(x, 0.3, -0.01, Math.min(x + bw - 0.35, p.x1 - 0.3), p.y1 - 0.3, 0.35, S.accent);
          s.box(p.x1 - w * 0.22, p.y1 * 0.45, 0.3, p.x1 - w * 0.12, p.y1 * 0.45 + Math.max(0.8, 0.06 * u), 1.1, S.metal);
        } else if (kind === 'steeldoor') {
          leaf(s, p, S.metal);
          const ri = Math.max(0.9, w * 0.1), rr = Math.max(0.4, 0.02 * u);
          for (const y of [p.y1 * 0.12, p.y1 * 0.5, p.y1 * 0.88]) for (const x of [p.x0 + ri, p.x1 - ri]) s.cyl(rr, 0.8, x, y, 0.38, S.dark, { axis: 'z', seg: 8 });
          s.box(-w * 0.32, p.y1 * 0.48, -0.01, w * 0.32, p.y1 * 0.52, 0.5, S.dark);
        } else if (kind === 'shutter') {
          leaf(s, p, S.metal);
          const sp = Math.max(1.2, 0.1 * u);
          for (let y = sp / 2; y < p.y1 - sp / 2; y += sp) s.box(p.x0 + 0.2, y, -0.01, p.x1 - 0.2, y + sp * 0.5, 0.45, S.metal);
          s.box(p.x0 - 0.2, p.y1 - sp * 1.2, -0.01, p.x1 + 0.2, p.y1, 0.7, S.dark);
        } else if (kind === 'bulkhead') {
          leaf(s, p, S.metal);
          s.box(-Math.max(0.3, 0.02 * u), 0.2, -0.01, Math.max(0.3, 0.02 * u), p.y1 + w * 0.1, 0.25, S.dark);
          s.box(p.x0 + 0.5, p.y1 * 0.45, -0.01, p.x1 - 0.5, p.y1 * 0.5, 0.4, S.accent);
        } else if (kind === 'portcullis') {
          // An iron gate in the back third: bars up into the arch.
          const bar = Math.max(0.9, 0.06 * u), z0 = -T / 2, z1 = -T / 2 + T / 3;
          const cx = (p.x0 + p.x1) / 2, r = w / 2;
          const arch = (x: number) => p.y1 + Math.sqrt(Math.max(0, r * r - (x - cx) * (x - cx)));
          const cols = Math.max(3, Math.round(w / Math.max(3, 0.3 * u)));
          for (let i = 1; i < cols; i++) {
            const x = p.x0 + (i * w) / cols - bar / 2;
            const inner = Math.abs(x - cx) < Math.abs(x + bar - cx) ? x : x + bar;
            s.box(x, 0, z0, x + bar, arch(inner) + 0.3, z1, S.metal);
          }
          for (let y = Math.max(3, 0.45 * u); y < profileTop(p) - bar; y += Math.max(4, 0.45 * u)) {
            const half = y <= p.y1 ? r + 0.02 : Math.sqrt(Math.max(0, r * r - (y + bar - p.y1) ** 2)) + 0.3;
            if (half > bar) s.box(cx - half, y, z0, cx + half, y + bar, z1, S.metal);
          }
        }
      };
      break;
    }
    case 'slit':
    case 'embrasure': {
      const w = kind === 'slit' ? Math.max(1.6, 0.16 * u) : L * 0.6;
      const h = kind === 'slit' ? fit(1.1, H * 0.42) : Math.max(1.8, 0.3 * u);
      const y0 = kind === 'slit' ? H * 0.5 - h / 2 : H * 0.48;
      const p: Profile = { x0: -w / 2, x1: w / 2, y0, y1: y0 + h, top: 'flat' };
      out.holes.push(rect(p.x0, p.y0, p.x1, p.y1));
      out.decorate = (s) => surround(s, p, true, kind === 'slit' ? fw * 0.8 : fw * 1.5, S.trim, kind === 'slit' ? 0.6 : 1.8);
      break;
    }
    case 'shop': {
      const w = L * 0.82, y0 = fit(0.5, H * 0.2), y1 = Math.min(fit(2.4, H * 0.78), H - fw - 3);
      const p: Profile = { x0: -w / 2, x1: w / 2, y0, y1, top: 'flat' };
      panes(p.x0, p.y0, p.x1, p.y1, 3, 1, Math.max(0.9, 0.06 * u));
      out.decorate = (s) => {
        surround(s, p, true, fw, S.accent, 1);
        // Sign board above.
        s.box(-L / 2 + 0.5, y1 + fw + 0.4, front, L / 2 - 0.5, Math.min(H - 0.6, y1 + fw + 0.4 + Math.max(2.5, 0.45 * u)), T / 2 + 1.2, S.accent);
        out.clear.push([-L / 2, y1, L / 2, H]);
      };
      break;
    }
    case 'jaali': {
      // A lattice screen: one opening crossed by two families of diagonal bars.
      const w = L * 0.62, h = H * 0.5, y0 = H * 0.3;
      const x0 = -w / 2, x1 = w / 2, y1 = y0 + h;
      const pitch = Math.max(2.6, 0.13 * u), bw = Math.max(0.8, pitch * 0.26);
      out.holes.push(rect(x0, y0, x1, y1));
      const p: Profile = { x0, x1, y0, y1, top: 'flat' };
      out.decorate = (s) => {
        surround(s, p, true, fw * 1.3);
        const reach = w + h, cy = (y0 + y1) / 2, e = bw / Math.SQRT2;
        for (const sign of [1, -1])
          for (let c = -reach; c <= reach; c += pitch) {
            // The band |(x − c) − sign·(y − cy)| ≤ bw·√2 / 2, as a long parallelogram.
            const band: P2[] = [[c - reach - e, cy - sign * reach], [c + reach - e, cy + sign * reach], [c + reach + e, cy + sign * reach], [c - reach + e, cy - sign * reach]];
            const cut = clipRect(band.map(([x, y]) => [x, y] as P2), x0 - 0.02, y0 - 0.02, x1 + 0.02, y1 + 0.02);
            if (cut.length >= 3 && Math.abs(area(cut)) > 0.05) s.extrude(shape(cut), -T / 2, T * 0.3, S.trim);
          }
      };
      break;
    }
    case 'grid': {
      const w = L * 0.72, y0 = H * 0.25, h = Math.min(H * 0.58, H - y0 - fw - 2);
      const p: Profile = { x0: -w / 2, x1: w / 2, y0, y1: y0 + h, top: 'flat' };
      panes(p.x0, p.y0, p.x1, p.y1, 3, Math.max(2, Math.round(h / Math.max(5, 0.5 * u))), Math.max(0.8, 0.04 * u));
      out.decorate = (s) => { surround(s, p, true, fw, S.metal); sill(s, p); };
      break;
    }
    case 'vent': {
      const w = L * 0.38, h = H * 0.22, y0 = H * 0.62;
      const n = Math.max(3, Math.round(h / Math.max(1.6, 0.12 * u)));
      panes(-w / 2, y0, w / 2, y0 + h, 1, n, Math.max(0.8, h / n / 2));
      const p: Profile = { x0: -w / 2, x1: w / 2, y0, y1: y0 + h, top: 'flat' };
      out.decorate = (s) => surround(s, p, true, fw, S.metal, 1.2);
      break;
    }
    case 'cell': {
      // A cell door: a doorway barred from floor to lintel in the back third of the wall.
      const w = fit(1.0, L * 0.55);
      let h = fit(2.0, H * 0.8);
      const p: Profile = { x0: -w / 2, x1: w / 2, y0: 0, y1: h, top: 'flat' };
      while (profileTop(p, fw) > H - 1 && h > 1) p.y1 = h = h - 0.5;
      out.notch = p;
      out.decorate = (s) => {
        surround(s, p, false, fw * 1.4, S.stone, 1.2);
        const bar = Math.max(0.9, 0.05 * u), z0 = -T / 2, z1 = -T / 2 + T / 3;
        const cols = Math.max(3, Math.round(w / Math.max(2.6, 0.14 * u)));
        for (let i = 1; i < cols; i++) {
          const x = p.x0 + (i * w) / cols - bar / 2;
          s.box(x, 0, z0, x + bar, p.y1 + 0.3, z1, S.metal);
        }
        for (const y of [p.y1 * 0.12, p.y1 * 0.55, p.y1 - bar * 1.5]) s.box(p.x0 - 0.02, y, z0, p.x1 + 0.02, y + bar, z1, S.metal);
      };
      break;
    }
    case 'niche': {
      // A shallow round-topped recess (the back half of the wall left in) holding a burning torch.
      const w = fit(0.6, L * 0.32), h = fit(0.8, H * 0.32), y0 = H * 0.42;
      const p: Profile = { x0: -w / 2, x1: w / 2, y0, y1: y0 + h, top: 'round' };
      out.holes.push([...profile(p)]);
      out.decorate = (s) => {
        surround(s, p, true, fw, S.stone, 0.8);
        s.extrude(shape([...profile(p, 0.05)]), -T / 2, 0, S.dark, 12);
        const br = Math.max(0.6, 0.04 * u);
        s.box(-br, y0 + h * 0.2, -0.01, br, y0 + h * 0.62, T * 0.35, S.metal);
        s.cyl(br * 2, br * 3, 0, y0 + h * 0.62, T * 0.35 - br, S.wood, { r2: br * 2.6 });
        s.blob(br * 2.2, 0, y0 + h * 0.62 + br * 4.5, T * 0.35 - br, S.accent, 1.5, 1);
      };
      break;
    }
    case 'curtain': {
      // A glass curtain wall: a grid of panes over most of the wall, glass at the back.
      const w = L * 0.88, y0 = H * 0.06, y1 = H * 0.94;
      const p: Profile = { x0: -w / 2, x1: w / 2, y0, y1, top: 'flat' };
      panes(p.x0, p.y0, p.x1, p.y1, 3, Math.max(3, Math.round((y1 - y0) / Math.max(6, 1.0 * u))), Math.max(0.9, 0.06 * u));
      out.decorate = (s) => {
        surround(s, p, true, fw * 0.8, S.metal, 0.6);
        s.box(p.x0 - 0.02, p.y0 - 0.02, -T / 2, p.x1 + 0.02, p.y1 + 0.02, -T / 2 + Math.max(0.6, T * 0.15), S.water);
      };
      break;
    }
    case 'counter': {
      // A ticket window: a window with a ledge before it and a sign board above.
      const w = fit(1.2, L * 0.6), h = fit(0.9, H * 0.3), y0 = fit(1.0, H * 0.36);
      const p: Profile = { x0: -w / 2, x1: w / 2, y0, y1: y0 + h, top: 'round' };
      if (profileTop(p, fw) > H - 4) p.y1 = p.y0 + Math.max(1, h - (profileTop(p, fw) - H + 5));
      out.holes.push([...profile(p)]);
      out.decorate = (s) => {
        surround(s, p, true, fw, S.trim, 1);
        s.box(p.x0 - fw * 2, y0 - fw - Math.max(1, 0.06 * u), front, p.x1 + fw * 2, y0 - fw + 0.01, T / 2 + Math.max(3, 0.4 * u), S.wood);
        s.box(p.x0, y0 - 0.02, -T / 2, p.x1, y0 + Math.max(0.8, 0.05 * u), -T / 2 + Math.max(2, T * 0.6), S.wood);
        const top = profileTop(p, fw);
        if (top + Math.max(2.4, 0.35 * u) < H - 0.6) s.box(-L * 0.36, top + 0.6, front, L * 0.36, top + 0.6 + Math.max(2.4, 0.35 * u), T / 2 + 0.9, S.accent);
        out.clear.push([-L / 2, y0 - fw - 2, L / 2, H]);
      };
      break;
    }
    case 'console': {
      out.decorate = (s) => {
        const sw = L * 0.6, sy = H * 0.45, sh = H * 0.28;
        s.box(-sw / 2 - 1, sy - 1, front, sw / 2 + 1, sy + sh + 1, T / 2 + 0.8, S.trim);
        s.box(-sw / 2, sy, front, sw / 2, sy + sh, T / 2 + 1.0, S.dark);
        s.box(-L * 0.42, H * 0.3, front, L * 0.42, H * 0.3 + Math.max(1.5, 0.06 * u), T / 2 + Math.max(3, 0.35 * u), S.trim);
        const bs = Math.max(0.9, 0.05 * u);
        for (let i = 0; i < 6; i++) s.box(-L * 0.3 + i * L * 0.12, H * 0.36, front, -L * 0.3 + i * L * 0.12 + bs, H * 0.36 + bs, T / 2 + 1.1, i % 2 ? S.accent : S.metal);
        out.clear.push([-L / 2, H * 0.28, L / 2, sy + sh + 1.4]);
      };
      break;
    }
  }
  if (bars.length) {
    const deco = out.decorate;
    out.decorate = (s) => {
      deco(s);
      // On the wall's back (the printer bed), a little short of its front.
      for (const b of bars) s.box(b[0], b[1], -T / 2, b[2], b[3], T * 0.3, S.trim);
    };
  }
  return out;
}

/** Bricks, blocks, boards or panels on a wall's front, outside the cleared areas. */
function surfacePattern(s: Solid, k: Dims, kind: Surface, slot: number, x0: number, x1: number, y0: number, y1: number, T: number, clear: [number, number, number, number][], r: () => number) {
  const u = k.u, z0 = T / 2 - 0.01;
  const hit = (a0: number, b0: number, a1: number, b1: number) => clear.some(([c0, d0, c1, d1]) => a0 < c1 && a1 > c0 && b0 < d1 && b1 > d0);
  const brick = (a0: number, b0: number, a1: number, b1: number, d: number, sl = slot) => {
    const ca = Math.max(a0, x0), cb = Math.max(b0, y0), cc = Math.min(a1, x1), cd = Math.min(b1, y1);
    if (cc - ca < 0.4 || cd - cb < 0.4 || hit(ca, cb, cc, cd)) return;
    s.box(ca, cb, z0, cc, cd, T / 2 + d, sl);
  };
  switch (kind) {
    case 'brick':
    case 'thinbrick': {
      const bl = Math.max(2.4, (kind === 'thinbrick' ? 0.2 : 0.215) * u), bh = Math.max(1.1, (kind === 'thinbrick' ? 0.04 : 0.065) * u);
      const mg = Math.max(0.35, bh * 0.14);
      for (let y = y0 + mg, row = 0; y < y1; y += bh + mg, row++)
        for (let x = x0 - (row % 2) * (bl / 2); x < x1; x += bl + mg) brick(x, y, x + bl, y + bh, 0.45 + r() * 0.15);
      break;
    }
    case 'blocks': {
      const bh = Math.max(2.4, 0.32 * u), mg = Math.max(0.45, bh * 0.08);
      for (let y = y0 + mg; y < y1; ) {
        const h = bh * (0.8 + r() * 0.4);
        for (let x = x0 - r() * bh; x < x1; ) {
          const w = bh * (1.1 + r() * 1.3);
          brick(x, y, x + w - mg, y + h - mg, 0.4 + r() * 0.6);
          x += w;
        }
        y += h;
      }
      break;
    }
    case 'planks': {
      const bh = Math.max(1.6, 0.2 * u), gap = Math.max(0.35, bh * 0.08);
      for (let y = y0 + gap; y < y1; y += bh) brick(x0, y, x1, y + bh - gap, 0.5 + r() * 0.1);
      break;
    }
    case 'ribs': {
      const p = Math.max(2.4, 0.08 * u);
      for (let x = x0 + p / 4; x < x1; x += p) brick(x, y0, x + p / 2, y1, 0.6);
      break;
    }
    case 'concrete': {
      const bh = Math.max(2, 0.3 * u);
      for (let y = y0 + 0.3; y < y1; y += bh) brick(x0, y, x1, y + bh - 0.45, 0.22 + r() * 0.06);
      break;
    }
    case 'panels': {
      const gap = Math.max(0.7, k.cell * 0.016);
      const cols = 2, rows = 3, pw = (x1 - x0) / cols, ph = (y1 - y0) / rows;
      for (let i = 0; i < cols; i++)
        for (let j = 0; j < rows; j++) {
          const a0 = x0 + i * pw + gap / 2, b0 = y0 + j * ph + gap / 2, a1 = x0 + (i + 1) * pw - gap / 2, b1 = y0 + (j + 1) * ph - gap / 2;
          if (hit(a0, b0, a1, b1)) {
            brick(a0, b0, a1, b1, 0.5);
            continue;
          }
          s.box(a0, b0, z0, a1, b1, T / 2 + 0.55, slot);
          const ri = Math.max(0.9, pw * 0.07), rr = Math.max(0.4, k.cell * 0.008);
          for (const [bx, by] of [[a0 + ri, b0 + ri], [a1 - ri, b0 + ri], [a0 + ri, b1 - ri], [a1 - ri, b1 - ri]] as P2[]) s.cyl(rr, 0.5, bx, by, T / 2 + 0.75, S.metal, { axis: 'z', seg: 8 });
        }
      break;
    }
    case 'rubble': {
      // Rough stones of every size, chamfered.
      const bh = Math.max(2.2, 0.28 * u), mg = Math.max(0.5, bh * 0.1);
      for (let y = y0 + mg; y < y1; ) {
        const h = bh * (0.6 + r() * 0.8);
        for (let x = x0 - r() * bh; x < x1; ) {
          const w = bh * (0.8 + r() * 1.4);
          const ca = Math.max(x, x0), cb = Math.max(y, y0), cc = Math.min(x + w - mg, x1), cd = Math.min(y + h - mg, y1);
          if (cc - ca > 0.8 && cd - cb > 0.8 && !hit(ca, cb, cc, cd)) s.extrude(shape(octo(ca, cb, cc, cd, Math.min(cc - ca, cd - cb) * 0.25)), z0, T / 2 + 0.5 + r() * 0.8, slot);
          x += w;
        }
        y += h;
      }
      break;
    }
    case 'render': {
      // Smooth render: a base course and shallow horizontal reveals.
      brick(x0, y0, x1, y0 + Math.max(2.4, (y1 - y0) * 0.12), 0.7, S.stone);
      const step = Math.max(6, 1.2 * u);
      for (let y = y0 + step; y < y1 - 2; y += step) brick(x0, y, x1, y + Math.max(0.5, 0.03 * u), 0.3, S.trim);
      break;
    }
    case 'lime': {
      // A skirting band and a cornice.
      brick(x0, y0, x1, y0 + Math.max(2, (y1 - y0) * 0.1), 0.8, S.trim);
      brick(x0, y1 - Math.max(1.6, (y1 - y0) * 0.05), x1, y1, 1.1, S.trim);
      break;
    }
    case 'plain':
      break;
  }
}

function wallPanel(k: Dims, spec: WallSpec, r: () => number): Solid {
  const s = new Solid();
  const T = k.wall, L = k.cell - T, H = k.storey * (spec.height ?? 1);
  const x0 = -L / 2, x1 = L / 2;
  const body = spec.body ?? S.base, relief = spec.relief ?? S.relief;
  const op = openings(k, spec.opening ?? 'none', L, H, T);
  const outline: P2[] = [[x0, 0]];
  if (op.notch) outline.push(...profile(op.notch));
  outline.push([x1, 0]);
  if (spec.crenel) {
    const n = 5, seg = L / n, mh = Math.min(Math.max(2, 0.6 * k.u), H * 0.35);
    for (let i = n - 1; i >= 0; i--) {
      const a = x0 + (i + 1) * seg, b = x0 + i * seg;
      if (i % 2 === 0) outline.push([a, H + mh], [b, H + mh]);
      else outline.push([a, H], [b, H]);
    }
    outline.splice(outline.length - 2 * n, 0, [x1, H]);
    outline.push([x0, H]);
  } else outline.push([x1, H], [x0, H]);
  s.extrude(shape(dedupe(outline), op.holes), -T / 2, T / 2, body);
  // The tongue along the foot sits in the groove between floor tiles.
  s.box(x0, -k.tab, -T / 4, x1, 0.01, T / 4, body);
  op.decorate(s);
  if (spec.balcony === 'rail') balcony(s, k, L, H, T, op);
  if (spec.balcony === 'jharokha') jharokha(s, k, L, H, T, op);
  if (spec.awning) awning(s, k, L, H, T, op);
  surfacePattern(s, k, spec.surface, spec.surface === 'lime' ? S.trim : relief, x0, x1, 0, H, T, op.clear, r);
  if (spec.conduit) {
    const cr = Math.max(0.8, 0.045 * k.u), cy = H * 0.86;
    s.cyl(cr, L - 0.2, 0, cy, T / 2 + cr * 0.7, S.metal, { axis: 'x', seg: 10 });
    s.cyl(cr * 0.7, L - 0.2, 0, cy - cr * 2.6, T / 2 + cr * 0.5, S.accent, { axis: 'x', seg: 10 });
  }
  return s;
}

/** A shape drawn in the wall's (z, y) section, pushed along x from x0 to x1. */
function across(s: Solid, sec: P2[], x0: number, x1: number, slot: number) {
  s.extrude(shape(sec), -x1, -x0, slot, 12, new THREE.Matrix4().makeRotationY(-Math.PI / 2));
}

/** A balcony at floor level in front of a door: a slab on brackets, posts and a rail. */
function balcony(s: Solid, k: Dims, L: number, H: number, T: number, op: Openings) {
  const u = k.u, w = Math.min(L * 0.92, (op.notch ? op.notch.x1 - op.notch.x0 : L * 0.5) + 1.2 * u), depth = Math.min(1.0 * u, k.cell * 0.4);
  // The slab clears the relief of a floor tile in front (on the ground floor it is a terrace).
  const lift = 1.3, st = Math.max(1.2, 0.12 * u), z0 = T / 2 - 0.01, z1 = T / 2 + depth;
  s.box(-w / 2, lift, z0, w / 2, lift + st, z1, S.trim);
  const rh = Math.min(1.0 * u, H * 0.45), pw = Math.max(0.7, 0.05 * u), rt = Math.max(0.8, 0.06 * u);
  const n = Math.max(3, Math.round(w / Math.max(2, 0.12 * u)));
  const top = lift + st + rh;
  for (let i = 0; i <= n; i++) {
    const x = -w / 2 + pw / 2 + ((w - pw) * i) / n;
    s.box(x - pw / 2, lift + st - 0.01, z1 - pw, x + pw / 2, top, z1, S.metal);
  }
  for (const side of [-1, 1]) for (let j = 1; j < 3; j++) {
    const z = z0 + ((z1 - z0) * j) / 3;
    s.box(side > 0 ? w / 2 - pw : -w / 2, lift + st - 0.01, z - pw / 2, side > 0 ? w / 2 : -w / 2 + pw, top, z + pw / 2, S.metal);
  }
  s.box(-w / 2, top - 0.01, z1 - rt, w / 2, top + rt * 0.7, z1, S.metal);
  for (const side of [-1, 1]) s.box(side > 0 ? w / 2 - rt : -w / 2, top - 0.01, z0, side > 0 ? w / 2 : -w / 2 + rt, top + rt * 0.7, z1, S.metal);
  op.clear.push([-w / 2 - 0.4, -1, w / 2 + 0.4, top + rt + 1]);
}

/** A projecting window bay on brackets, with pillars, a sloping canopy and a small dome (a jharokha). */
function jharokha(s: Solid, k: Dims, L: number, H: number, T: number, op: Openings) {
  const u = k.u, hole = op.holes[0];
  if (!hole) return;
  const xs = hole.map((q) => q[0]), ys = hole.map((q) => q[1]);
  const hx0 = Math.min(...xs), hx1 = Math.max(...xs), hy0 = Math.min(...ys), hy1 = Math.max(...ys);
  const fw = Math.max(1.2, 0.08 * u), w = Math.min(L * 0.94, hx1 - hx0 + 4 * fw), depth = Math.min(0.7 * u, k.cell * 0.22);
  const z0 = T / 2 - 0.01, z1 = T / 2 + depth, base = hy0 - 2 * fw, pt = Math.max(1, 0.08 * u);
  // The floor of the bay on three brackets.
  s.box(-w / 2, base - pt, z0, w / 2, base, z1, S.trim);
  for (const x of [-w / 2 + pt, 0, w / 2 - pt]) across(s, [[z0, base - pt + 0.01], [z1 - pt, base - pt + 0.01], [z0, base - pt - depth * 0.9]], x - pt * 0.6, x + pt * 0.6, S.trim);
  // A low balustrade and two pillars at the front corners.
  const pw = Math.max(0.8, 0.06 * u), top = Math.min(H - 2.5 * pt, hy1 + fw * 1.5);
  s.box(-w / 2, base - 0.01, z1 - pw, w / 2, base + (hy0 - base) * 0.9 + pw, z1, S.trim);
  for (const x of [-w / 2, w / 2 - pw]) s.box(x, base - 0.01, z1 - pw, x + pw, top, z1, S.trim);
  // A canopy sloping out and down, and a small dome with a finial on it.
  across(s, [[z0, top + pt * 1.6], [z1 + pt, top - 0.01], [z1 + pt, top + pt * 0.6], [z0, top + pt * 2.6]], -w / 2 - pt, w / 2 + pt, S.trim);
  const dr = Math.min(w * 0.28, depth * 0.55);
  const dz = (z0 + z1) / 2;
  if (top + pt * 2.6 + dr * 1.2 < H + dr * 1.5) {
    for (let i = 0; i < 6; i++) {
      const a0 = (i / 6) * (Math.PI / 2), a1 = ((i + 1) / 6) * (Math.PI / 2);
      s.cyl(dr * Math.cos(a0), dr * (Math.sin(a1) - Math.sin(a0)) + 0.02, 0, top + pt * 1.8 + dr * Math.sin(a0), dz, S.trim, { r2: Math.max(0.15, dr * Math.cos(a1)), seg: 16 });
    }
    s.cyl(Math.max(0.3, pw * 0.4), dr * 0.5, 0, top + pt * 1.8 + dr - 0.05, dz, S.accent, { seg: 8 });
  }
  op.clear.push([-w / 2 - 0.4, base - depth, w / 2 + 0.4, H]);
}

/** A striped awning over a shop window, sloping down and out. */
function awning(s: Solid, k: Dims, L: number, H: number, T: number, op: Openings) {
  const u = k.u, hole = op.holes[0];
  const hy1 = hole ? Math.max(...hole.map((q) => q[1])) : H * 0.7;
  const y = Math.min(H - 1, hy1 + Math.max(1.5, 0.15 * u)), depth = Math.min(1.1 * u, k.cell * 0.4), drop = depth * 0.45, t = Math.max(0.8, 0.05 * u);
  const w = L * 0.9, n = 6, sw = w / n;
  for (let i = 0; i < n; i++) across(s, [[T / 2 - 0.01, y], [T / 2 + depth, y - drop], [T / 2 + depth, y - drop + t], [T / 2 - 0.01, y + t]], -w / 2 + i * sw, -w / 2 + (i + 1) * sw + (i < n - 1 ? 0.01 : 0), i % 2 ? S.trim : S.accent);
  op.clear.push([-w / 2 - 0.4, y - drop - 1, w / 2 + 0.4, y + t + 1]);
}

function dedupe(pts: P2[]): P2[] {
  const out: P2[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.abs(q[0] - p[0]) > 1e-6 || Math.abs(q[1] - p[1]) > 1e-6) out.push(p);
  }
  if (out.length > 1 && Math.abs(out[0][0] - out[out.length - 1][0]) < 1e-6 && Math.abs(out[0][1] - out[out.length - 1][1]) < 1e-6) out.pop();
  return out;
}

function wall(id: string, name: string, spec: WallSpec) {
  def({ id, name, kind: 'wall', print: 'back', build: (k, r) => wallPanel(k, spec, r) });
}

/** Hedges, fences and sandbags: walls that are not panels. */
function special(id: string, name: string, kind: 'hedge' | 'picket' | 'rails' | 'sandbags' | 'drystone') {
  def({
    id, name, kind: 'wall', print: kind === 'picket' || kind === 'rails' ? 'back' : 'upright',
    build: (k, r) => {
      const s = new Solid();
      const T = k.wall, L = k.cell - T, x0 = -L / 2, x1 = L / 2, u = k.u;
      const tongue = (slot: number) => s.box(x0, -k.tab, -T / 4, x1, 0.01, T / 4, slot);
      if (kind === 'hedge') {
        const H = Math.min(k.storey * 0.55, Math.max(4, 1.2 * u));
        tongue(S.plant);
        s.box(x0, 0, -T * 0.75, x1, H, T * 0.75, S.plant);
        const br = Math.max(1.4, Math.min(T * 0.6, 0.18 * u));
        for (let x = x0 + br; x < x1 - br * 0.5; x += br * 1.3) {
          s.blob(br * (0.8 + r() * 0.3), x, H - br * 0.2, (r() - 0.5) * T * 0.6, S.plant, 0.8, 0);
          for (let y = br; y < H - br; y += br * 1.4) s.blob(br * (0.7 + r() * 0.3), x + (r() - 0.5) * br, y, T * 0.6, S.plant, 1, 0);
        }
      } else if (kind === 'picket') {
        const H = Math.min(k.storey * 0.6, Math.max(5, 1.0 * u)), t = T * 0.6;
        const pw = Math.max(1.4, 0.08 * u), gap = Math.max(1, 0.06 * u);
        const n = Math.max(2, Math.floor((L + gap) / (pw + gap)));
        const pitch = L / n, w = pitch - gap;
        const base = Math.max(1.2, H * 0.12), rail = H * 0.62, rh = Math.max(1.2, H * 0.1);
        // Pickets on the back (bed) half, rails across them in front.
        for (let i = 0; i < n; i++) {
          const a = x0 + i * pitch + gap / 2, b = a + w;
          s.extrude(shape([[a, 0.01], [b, 0.01], [b, H - w / 2], [(a + b) / 2, H], [a, H - w / 2]]), -t / 2, t / 2, S.wood);
        }
        s.box(x0, 0, -t / 2, x1, base, t / 2 + 0.3, S.wood);
        s.box(x0, rail, -t / 2 + 0.2, x1, rail + rh, t / 2 + 0.6, S.wood);
        s.box(x0, -k.tab, -T / 4, x1, 0.02, T / 4, S.wood);
      } else if (kind === 'rails') {
        const H = Math.min(k.storey * 0.6, Math.max(5, 1.1 * u)), t = T * 0.6;
        const rh = Math.max(1.2, H * 0.12), pw = Math.max(1.6, 0.12 * u);
        s.box(x0, 0, -t / 2, x1, rh, t / 2, S.wood);
        s.box(-pw / 2, rh - 0.02, -t / 2, pw / 2, H, t / 2, S.wood);
        s.box(x0, H * 0.5 - rh / 2, -t / 2, x1, H * 0.5 + rh / 2, t / 2, S.wood);
        s.box(x0, H - rh, -t / 2, x1, H, t / 2, S.wood);
        s.box(x0, -k.tab, -T / 4, x1, 0.02, T / 4, S.wood);
      } else if (kind === 'sandbags') {
        const bh = Math.max(1.6, 0.14 * u), bl = Math.max(4, 0.55 * u), rows = Math.max(2, Math.min(6, Math.round((0.75 * u) / bh)));
        tongue(S.dark);
        s.box(x0, 0, -T / 2, x1, rows * bh * 0.85, T / 2, S.dark);
        for (let row = 0; row < rows; row++) {
          const y = row * bh * 0.85 + bh * 0.42;
          for (let x = x0 + (row % 2 ? bl * 0.5 : 0) + bl / 2 - bl / 2; x < x1; x += bl * 0.95) {
            const a = Math.max(x, x0), b = Math.min(x + bl, x1);
            if (b - a < bl * 0.3) continue;
            const g = new THREE.CylinderGeometry(bh * 0.55, bh * 0.55, b - a - 0.2, 10);
            const m = new THREE.Matrix4().makeRotationZ(Math.PI / 2).premultiply(new THREE.Matrix4().makeScale(1, 0.62 / 0.55 * 0.8, 1.15)).setPosition((a + b) / 2, y, 0);
            s.add(g, S.accent, m);
          }
        }
      } else {
        const H = k.storey * 0.4;
        s.extrude(shape(rect(x0, 0, x1, H)), -T / 2, T / 2, S.base);
        tongue(S.base);
        surfacePattern(s, k, 'blocks', S.stone, x0, x1, 0, H, T, [], r);
        for (let x = x0; x < x1 - 1; ) {
          const w = Math.min(x1 - x, Math.max(2.4, (0.3 + r() * 0.3) * u));
          s.box(x, H - 0.01, -T / 2 - 0.4, x + w - 0.3, H + Math.max(1, (0.12 + r() * 0.08) * u), T / 2 + 0.4, S.stone);
          x += w;
        }
      }
      return s;
    },
  });
}

// ---------------------------------------------------------------- the joining pieces

/** A corner post as tall as `h` with a cross-shaped peg for the crossing grooves under it. */
function postSolid(k: Dims, h: number): Solid {
  const s = new Solid(), T = k.wall;
  s.box(-T / 2, 0, -T / 2, T / 2, h, T / 2, S.trim);
  s.box(-T / 2, -k.tab, -T / 4, T / 2, 0.01, T / 4, S.trim);
  s.box(-T / 4, -k.tab, -T / 2, T / 4, 0.01, T / 2, S.trim);
  return s;
}

def({ id: 'kit.post', name: 'Corner post', kind: 'post', print: 'side', build: (k) => postSolid(k, k.storey) });

/** A key: two dovetails joined at the neck (x across the joint, z along it); with clips, a dog-bone. */
export function keyOutline(k: Dims): P2[] {
  const { l, w, n } = k.key;
  if (k.joint !== 'clips') return [[-l / 2, -w / 2], [0, -n / 2], [l / 2, -w / 2], [l / 2, w / 2], [0, n / 2], [-l / 2, w / 2]];
  const { rc, nh } = clipSize(k), cz = l / 2 - rc;
  const d1 = cz - Math.sqrt(Math.max(0, rc * rc - nh * nh));
  const out: P2[] = [];
  // Two round ends (centres at ±cz across the joint) joined by the neck.
  for (const side of [1, -1]) {
    const a0 = Math.atan2(-nh * side, (d1 - cz) * side), a1 = Math.atan2(nh * side, (d1 - cz) * side);
    let sweep = a1 - a0;
    if (sweep < 0) sweep += 2 * Math.PI;
    for (let i = 0; i <= 16; i++) {
      const t = a0 + (sweep * i) / 16;
      out.push([side * cz + Math.cos(t) * rc, Math.sin(t) * rc]);
    }
  }
  return out;
}

def({ id: 'kit.key', name: 'Key', kind: 'key', print: 'upright', build: (k) => new Solid().prism(keyOutline(k), 0, k.key.t, S.dark) });

def({
  id: 'kit.frame', name: 'Frame piece', kind: 'frame', print: 'upright',
  build: (k) => {
    // Along x, reaching out from the floor's edge (z = 0) to z = −frame.
    const s = new Solid();
    const a = k.cell / 2, f = k.fit, F = k.frame, g = k.wall / 4 + f;
    // The tile's pocket mirrored into the frame (from +x to −x, going in towards −z).
    const lower: P2[] = [[-a, -F], [a, -F], [a, 0], ...[...pocket(k)].reverse().map(([x, d]): P2 => [x, -d]), [-a, 0]];
    const upper = rect(-a, -F, a, -g);
    if (k.joint === 'magnets' && magnetsFit(k)) {
      // In the middle of the frame's top (between its outer edge and the groove).
      holed(s, S.dark, lower, upper, k.slab / 2, k.slab + 0.8, [ngon(0, -(F + g) / 2, k.magnet[0] / 2 + f, 20)], Math.min(k.magnet[1] + 0.3, k.slab));
      return s;
    }
    s.prism(lower, 0, k.slab / 2, S.dark);
    s.prism(upper, k.slab / 2 - 0.01, k.slab + 0.8, S.dark);
    return s;
  },
});

def({
  id: 'kit.corner', name: 'Frame corner', kind: 'corner', print: 'upright',
  build: (k) => new Solid().prism(rect(-k.frame, -k.frame, 0, 0), 0, k.slab + 0.8, S.dark),
});

// ---------------------------------------------------------------- props

function prop(id: string, name: string, build: (u: number, r: () => number) => Solid, supports = false) {
  def({ id, name, kind: 'prop', print: 'upright', supports, build: (k, r) => build(k.u, r) });
}

const M = (u: number) => (m: number) => m * u;

prop('prop.crate', 'Crate', (u) => {
  const m = M(u), s = new Solid(), c = m(0.6), b = m(0.04);
  s.box(-c / 2, 0, -c / 2, c / 2, c, c / 2, S.wood);
  for (const y of [0, c - m(0.08)]) s.box(-c / 2 - b, y, -c / 2 - b, c / 2 + b, y + m(0.08), c / 2 + b, S.wood);
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) s.box(x * c / 2 - b, 0, z * c / 2 - b, x * c / 2 + b, c, z * c / 2 + b, S.dark);
  return s;
});

prop('prop.barrel', 'Barrel', (u) => {
  const m = M(u), s = new Solid(), r = m(0.28), h = m(0.88);
  s.cyl(r, h / 2, 0, 0, 0, S.wood, { r2: r * 1.12, seg: 16 });
  s.cyl(r * 1.12, h / 2, 0, h / 2 - 0.01, 0, S.wood, { r2: r, seg: 16 });
  for (const y of [0.16, 0.8]) s.cyl(r * (y < 0.5 ? 1.08 : 1.08) + m(0.012), m(0.05), 0, y * h - m(0.025), 0, S.metal, { seg: 16 });
  return s;
});

prop('prop.drum', 'Oil drum', (u) => {
  const m = M(u), s = new Solid(), r = m(0.29), h = m(0.88);
  s.cyl(r, h, 0, 0, 0, S.metal, { seg: 18 });
  for (const y of [0.33, 0.66]) s.cyl(r + m(0.015), m(0.03), 0, y * h, 0, S.accent, { seg: 18 });
  return s;
});

prop('prop.sacks', 'Sacks', (u, r) => {
  const m = M(u), s = new Solid();
  for (const [x, z, y] of [[-0.25, 0, 0.16], [0.25, 0.05, 0.16], [0, -0.05, 0.42]]) s.blob(m(0.28), m(x), m(y), m(z) + (r() - 0.5) * m(0.05), S.accent, 0.6, 1);
  return s;
});

prop('prop.bench', 'Bench', (u) => {
  const m = M(u), s = new Solid();
  s.box(-m(0.7), m(0.4), -m(0.2), m(0.7), m(0.46), m(0.2), S.wood);
  s.box(-m(0.7), m(0.46), m(0.14), m(0.7), m(0.85), m(0.2), S.wood);
  for (const x of [-0.6, 0.6]) s.box(m(x - 0.04), 0, -m(0.18), m(x + 0.04), m(0.41), m(0.2), S.metal);
  return s;
});

prop('prop.table', 'Table', (u) => {
  const m = M(u), s = new Solid();
  s.box(-m(0.6), m(0.7), -m(0.38), m(0.6), m(0.75), m(0.38), S.wood);
  for (const [x, z] of [[-0.54, -0.32], [0.54, -0.32], [-0.54, 0.32], [0.54, 0.32]]) s.box(m(x - 0.04), 0, m(z - 0.04), m(x + 0.04), m(0.71), m(z + 0.04), S.wood);
  return s;
}, true);

prop('prop.stool', 'Stool', (u) => {
  const m = M(u), s = new Solid();
  s.cyl(m(0.18), m(0.05), 0, m(0.42), 0, S.wood, { seg: 14 });
  for (const [x, z] of [[-0.11, -0.11], [0.11, -0.11], [-0.11, 0.11], [0.11, 0.11]]) s.box(m(x - 0.025), 0, m(z - 0.025), m(x + 0.025), m(0.43), m(z + 0.025), S.wood);
  return s;
}, true);

prop('prop.lamp', 'Lamp post', (u) => {
  const m = M(u), s = new Solid();
  s.cyl(m(0.16), m(0.35), 0, 0, 0, S.metal, { seg: 10, r2: m(0.1) });
  s.cyl(m(0.05), m(2.4), 0, m(0.34), 0, S.metal, { seg: 10 });
  s.box(-m(0.14), m(2.7), -m(0.14), m(0.14), m(3.0), m(0.14), S.accent);
  s.cyl(m(0.2), m(0.16), 0, m(2.99), 0, S.metal, { seg: 8, r2: 0.2 });
  s.cyl(m(0.08), m(0.1), 0, m(2.66), 0, S.metal, { seg: 8, r2: m(0.12) });
  return s;
});

prop('prop.cart', 'Hand cart', (u) => {
  const m = M(u), s = new Solid();
  s.box(-m(0.6), m(0.42), -m(0.38), m(0.6), m(0.5), m(0.38), S.wood);
  for (const z of [-0.38, 0.38]) s.box(-m(0.6), m(0.5), m(z - 0.03), m(0.6), m(0.72), m(z + 0.03), S.wood);
  for (const z of [-0.45, 0.45]) s.cyl(m(0.3), m(0.06), 0, m(0.3), m(z), S.dark, { axis: 'z', seg: 16 });
  s.cyl(m(0.03), m(0.96), 0, m(0.3), 0, S.metal, { axis: 'z', seg: 8 });
  for (const z of [-0.3, 0.3]) s.box(m(0.6), m(0.44), m(z - 0.03), m(1.15), m(0.5), m(z + 0.03), S.wood);
  s.box(-m(0.6), 0, -m(0.05), -m(0.52), m(0.43), m(0.05), S.wood);
  return s;
}, true);

prop('prop.stall', 'Market stall', (u) => {
  const m = M(u), s = new Solid();
  s.box(-m(0.8), m(0.8), -m(0.45), m(0.8), m(0.86), m(0.45), S.wood);
  s.box(-m(0.78), 0, -m(0.43), m(0.78), m(0.8), m(0.43), S.dark);
  for (const [x, z] of [[-0.76, -0.41], [0.76, -0.41], [-0.76, 0.41], [0.76, 0.41]]) s.box(m(x - 0.03), m(0.85), m(z - 0.03), m(x + 0.03), m(2.0), m(z + 0.03), S.wood);
  s.box(-m(0.9), m(2.0), -m(0.55), m(0.9), m(2.06), m(0.55), S.accent);
  s.box(-m(0.9), m(1.86), m(0.49), m(0.9), m(2.0), m(0.55), S.accent);
  for (let i = 0; i < 5; i++) s.blob(m(0.1), m(-0.6 + i * 0.3), m(0.93), 0, i % 2 ? S.plant : S.accent, 0.8, 0);
  return s;
}, true);

prop('prop.planter', 'Planter', (u, r) => {
  const m = M(u), s = new Solid();
  s.box(-m(0.3), 0, -m(0.3), m(0.3), m(0.45), m(0.3), S.stone);
  s.box(-m(0.25), m(0.44), -m(0.25), m(0.25), m(0.48), m(0.25), S.dark);
  for (let i = 0; i < 4; i++) s.blob(m(0.16 + r() * 0.05), m((r() - 0.5) * 0.25), m(0.6 + r() * 0.15), m((r() - 0.5) * 0.25), S.plant, 1, 1);
  return s;
});

prop('prop.pot', 'Water pot', (u) => {
  const m = M(u), s = new Solid();
  s.cyl(m(0.12), m(0.04), 0, 0, 0, S.relief, { seg: 14, r2: m(0.14) });
  s.blob(m(0.24), 0, m(0.24), 0, S.relief, 0.9, 2);
  s.cyl(m(0.09), m(0.12), 0, m(0.4), 0, S.relief, { seg: 14, r2: m(0.11) });
  return s;
});

prop('prop.charpai', 'Rope cot', (u) => {
  const m = M(u), s = new Solid();
  for (const z of [-0.42, 0.42]) s.box(-m(0.95), m(0.38), m(z - 0.03), m(0.95), m(0.45), m(z + 0.03), S.wood);
  for (const x of [-0.92, 0.92]) s.box(m(x - 0.03), m(0.38), -m(0.42), m(x + 0.03), m(0.45), m(0.42), S.wood);
  s.box(-m(0.89), m(0.4), -m(0.39), m(0.89), m(0.43), m(0.39), S.trim);
  for (const [x, z] of [[-0.92, -0.42], [0.92, -0.42], [-0.92, 0.42], [0.92, 0.42]]) s.cyl(m(0.045), m(0.47), m(x), 0, m(z), S.wood, { seg: 8, r2: m(0.035) });
  return s;
}, true);

prop('prop.workbench', 'Workbench', (u) => {
  const m = M(u), s = new Solid();
  s.box(-m(0.8), m(0.85), -m(0.35), m(0.8), m(0.92), m(0.35), S.wood);
  for (const [x, z] of [[-0.72, -0.28], [0.72, -0.28], [-0.72, 0.28], [0.72, 0.28]]) s.box(m(x - 0.04), 0, m(z - 0.04), m(x + 0.04), m(0.86), m(z + 0.04), S.wood);
  s.box(-m(0.72), m(0.15), -m(0.28), m(0.72), m(0.19), m(0.28), S.wood);
  s.box(m(0.55), m(0.92), m(0.2), m(0.75), m(1.05), m(0.33), S.metal);
  s.box(-m(0.4), m(0.92), -m(0.1), -m(0.1), m(0.98), m(0.12), S.dark);
  return s;
}, true);

prop('prop.gear', 'Gear wheel', (u) => {
  const m = M(u), s = new Solid();
  const R = m(0.55), teeth = 14, tw = (Math.PI * 2) / teeth;
  const out: P2[] = [];
  for (let i = 0; i < teeth; i++) {
    const a = i * tw;
    for (const [da, rr] of [[0, 0.86], [0.18, 1], [0.48, 1], [0.66, 0.86]] as P2[]) out.push([Math.cos(a + da * tw) * R * rr, Math.sin(a + da * tw) * R * rr]);
  }
  const hole: P2[] = ngon(0, 0, R * 0.22, 16).map(([x, y]) => [x, y] as P2);
  const cuts = [0, 1, 2, 3, 4].map((i) => {
    const a = (i / 5) * Math.PI * 2;
    return ngon(Math.cos(a) * R * 0.52, Math.sin(a) * R * 0.52, R * 0.15, 12);
  });
  const base = m(0.25);
  const g = new THREE.Matrix4().makeTranslation(0, R + base, -m(0.06));
  s.extrude(shape(out, [hole, ...cuts]), 0, m(0.12), S.metal, 12, g);
  s.box(-m(0.45), 0, -m(0.3), m(0.45), base + R * 0.2, m(0.3), S.dark);
  return s;
});

prop('prop.machine', 'Lathe', (u) => {
  const m = M(u), s = new Solid();
  s.box(-m(0.9), 0, -m(0.3), m(0.9), m(0.75), m(0.3), S.dark);
  s.box(-m(0.85), m(0.75), -m(0.16), m(0.85), m(0.85), m(0.16), S.metal);
  s.box(-m(0.85), m(0.85), -m(0.22), -m(0.45), m(1.25), m(0.22), S.accent);
  s.cyl(m(0.12), m(0.14), -m(0.38), m(1.03), 0, S.metal, { axis: 'x', seg: 14 });
  s.box(m(0.45), m(0.85), -m(0.15), m(0.7), m(1.12), m(0.15), S.accent);
  s.cyl(m(0.03), m(0.7), m(0.06), m(1.03), 0, S.metal, { axis: 'x', seg: 8 });
  return s;
}, true);

prop('prop.console', 'Control desk', (u) => {
  const m = M(u), s = new Solid();
  const prof: P2[] = [[-0.35, 0], [0.35, 0], [0.35, 0.8], [0.05, 1.05], [-0.35, 0.95]].map(([x, y]) => [m(x), m(y)] as P2);
  s.extrude(shape(prof), -m(0.7), m(0.7), S.base, 4, new THREE.Matrix4().makeRotationY(Math.PI / 2));
  s.box(-m(0.62), m(0.85), m(0.0), m(0.62), m(1.02), m(0.25), S.dark);
  for (let i = 0; i < 5; i++) s.box(m(-0.5 + i * 0.25), m(0.8), m(0.2), m(-0.42 + i * 0.25), m(0.86), m(0.3), i % 2 ? S.accent : S.metal);
  return s;
});

prop('prop.tank', 'Tank', (u) => {
  const m = M(u), s = new Solid();
  for (const [x, z] of [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]]) s.box(m(x - 0.04), 0, m(z - 0.04), m(x + 0.04), m(0.35), m(z + 0.04), S.dark);
  s.cyl(m(0.45), m(1.3), 0, m(0.3), 0, S.metal, { seg: 20 });
  s.blob(m(0.45), 0, m(1.6), 0, S.metal, 0.35, 2);
  for (const y of [0.6, 1.2]) s.cyl(m(0.47), m(0.05), 0, m(y), 0, S.accent, { seg: 20 });
  return s;
});

prop('prop.pylon', 'Light pylon', (u) => {
  const m = M(u), s = new Solid();
  s.box(-m(0.25), 0, -m(0.25), m(0.25), m(0.3), m(0.25), S.dark);
  s.box(-m(0.08), m(0.29), -m(0.08), m(0.08), m(2.4), m(0.08), S.metal);
  s.box(-m(0.15), m(2.4), -m(0.15), m(0.15), m(2.7), m(0.15), S.accent);
  return s;
});

prop('prop.torch', 'Torch stand', (u) => {
  const m = M(u), s = new Solid();
  s.cyl(m(0.2), m(0.1), 0, 0, 0, S.metal, { seg: 10, r2: m(0.12) });
  s.cyl(m(0.04), m(1.3), 0, m(0.09), 0, S.metal, { seg: 8 });
  s.cyl(m(0.06), m(0.18), 0, m(1.38), 0, S.metal, { seg: 10, r2: m(0.18) });
  s.blob(m(0.14), 0, m(1.62), 0, S.accent, 1.4, 0);
  return s;
});

prop('prop.chest', 'Chest', (u) => {
  const m = M(u), s = new Solid();
  s.box(-m(0.45), 0, -m(0.28), m(0.45), m(0.42), m(0.28), S.wood);
  // The lid: a half round, pushed along x.
  const lid: P2[] = [];
  for (let i = 0; i <= 12; i++) lid.push([Math.cos((i / 12) * Math.PI) * m(0.28), Math.sin((i / 12) * Math.PI) * m(0.28)]);
  s.extrude(shape(lid), -m(0.45), m(0.45), S.wood, 12, new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(0, m(0.41), 0));
  for (const x of [-0.3, 0.3]) s.box(m(x - 0.03), 0, -m(0.29), m(x + 0.03), m(0.42), m(0.29), S.metal);
  return s;
});

prop('prop.sandbags', 'Sandbag pile', (u) => {
  const m = M(u), s = new Solid();
  for (let row = 0; row < 3; row++)
    for (let i = 0; i < 3 - row; i++) {
      const g = new THREE.CylinderGeometry(m(0.16), m(0.16), m(0.55), 10);
      s.add(g, S.accent, new THREE.Matrix4().makeRotationZ(Math.PI / 2).premultiply(new THREE.Matrix4().makeScale(1, 0.6, 1)).setPosition(m(-0.3 + i * 0.6 + row * 0.3), m(0.1 + row * 0.18), 0));
    }
  return s;
});

prop('prop.tree', 'Tree', (u, r) => {
  const m = M(u), s = new Solid();
  s.cyl(m(0.16), m(2.0), 0, 0, 0, S.wood, { seg: 9, r2: m(0.1) });
  for (let i = 0; i < 5; i++) {
    const a = r() * Math.PI * 2, d = i ? m(0.5) : 0;
    s.blob(m(0.7 + r() * 0.3), Math.cos(a) * d, m(2.3 + r() * 0.6), Math.sin(a) * d, S.plant, 0.85, 1);
  }
  return s;
}, true);

prop('prop.conifer', 'Conifer', (u) => {
  const m = M(u), s = new Solid();
  s.cyl(m(0.12), m(0.8), 0, 0, 0, S.wood, { seg: 8 });
  for (let i = 0; i < 3; i++) s.cyl(m(0.9 - i * 0.22), m(1.4), 0, m(0.6 + i * 0.85), 0, S.plant, { seg: 10, r2: 0.01 });
  return s;
}, true);

prop('prop.palm', 'Palm', (u) => {
  const m = M(u), s = new Solid();
  let x = 0;
  for (let i = 0; i < 6; i++) {
    const g = new THREE.CylinderGeometry(m(0.11 - i * 0.008), m(0.13 - i * 0.008), m(0.6), 8);
    s.add(g, S.wood, new THREE.Matrix4().makeRotationZ(-0.06 * i).setPosition(x, m(0.3 + i * 0.58), 0));
    x += m(0.04 * i);
  }
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    const g = new THREE.BoxGeometry(m(1.3), m(0.04), m(0.25));
    const mm = new THREE.Matrix4().makeRotationY(a).multiply(new THREE.Matrix4().makeRotationZ(-0.45)).multiply(new THREE.Matrix4().makeTranslation(m(0.6), 0, 0));
    mm.premultiply(new THREE.Matrix4().makeTranslation(x, m(3.55), 0));
    s.add(g, S.plant, mm);
  }
  s.blob(m(0.2), x, m(3.55), 0, S.wood, 1, 0);
  return s;
}, true);

prop('prop.bush', 'Bush', (u, r) => {
  const m = M(u), s = new Solid();
  for (let i = 0; i < 4; i++) s.blob(m(0.3 + r() * 0.15), m((r() - 0.5) * 0.5), m(0.3 + r() * 0.15), m((r() - 0.5) * 0.5), S.plant, 0.8, 1);
  return s;
});

prop('prop.rock', 'Rock', (u, r) => {
  const m = M(u), s = new Solid();
  const g = new THREE.IcosahedronGeometry(m(0.45), 0);
  const p = g.attributes.position as THREE.BufferAttribute;
  // Move shared corners together so the rock stays closed.
  const jit = new Map<string, number>();
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(4)},${p.getY(i).toFixed(4)},${p.getZ(i).toFixed(4)}`;
    if (!jit.has(k)) jit.set(k, 0.75 + r() * 0.5);
    const f = jit.get(k)!;
    p.setXYZ(i, p.getX(i) * f, p.getY(i) * f * 0.65, p.getZ(i) * f);
  }
  g.computeVertexNormals();
  return s.add(g, S.stone, new THREE.Matrix4().makeTranslation(0, m(0.22), 0));
});

prop('prop.log', 'Log', (u) => {
  const m = M(u), s = new Solid();
  s.cyl(m(0.18), m(1.4), 0, m(0.18), 0, S.wood, { axis: 'x', seg: 12 });
  return s;
});

prop('prop.figure', 'Scale figure', (u) => {
  const m = M(u), s = new Solid();
  s.cyl(m(0.25), Math.max(0.8, m(0.03)), 0, 0, 0, S.dark, { seg: 20 });
  const y0 = Math.max(0.8, m(0.03)) - 0.01;
  for (const x of [-0.1, 0.1]) s.cyl(m(0.07), m(0.86), m(x), y0, 0, S.accent, { seg: 8, r2: m(0.08) });
  s.cyl(m(0.17), m(0.62), 0, y0 + m(0.84), 0, S.accent, { seg: 10, r2: m(0.2) });
  for (const x of [-0.26, 0.26]) s.cyl(m(0.05), m(0.62), m(x), y0 + m(0.82), 0, S.accent, { seg: 8, r2: m(0.06) });
  s.cyl(m(0.06), m(0.08), 0, y0 + m(1.45), 0, S.trim, { seg: 8 });
  s.blob(m(0.12), 0, y0 + m(1.65), 0, S.trim, 1.15, 1);
  return s;
});

prop('prop.signpost', 'Sign post', (u) => {
  const m = M(u), s = new Solid();
  s.box(-m(0.05), 0, -m(0.05), m(0.05), m(2.0), m(0.05), S.wood);
  s.box(-m(0.5), m(1.4), -m(0.04), m(0.5), m(1.85), m(0.04), S.accent);
  return s;
});

def({
  id: 'prop.stairs', name: 'Stairs', kind: 'prop', print: 'upright',
  build: (k) => {
    // Rises one level within one cell, going up towards −z, to just under the floor above (a stairwell tile's rim).
    const s = new Solid();
    const H = k.pitch - k.slab - 0.8;
    const w = k.cell * 0.8, n = Math.max(3, Math.min(18, Math.round(H / Math.max(1.6, 0.18 * k.u))));
    const rise = H / n, run = (k.cell * 0.9) / n, z0 = k.cell * 0.45;
    for (let i = 0; i < n; i++) s.box(-w / 2, 0, z0 - (i + 1) * run, w / 2, (i + 1) * rise, z0 - i * run, S.stone);
    return s;
  },
});

/** Props that only make sense in kits (they depend on the level height). */
export const KIT_ONLY = new Set(['prop.stairs']);

// ---------------------------------------------------------------- the collections

const PROPS_ALL = ['prop.crate', 'prop.barrel', 'prop.drum', 'prop.sacks', 'prop.bench', 'prop.table', 'prop.stool', 'prop.lamp', 'prop.cart', 'prop.stall', 'prop.planter', 'prop.pot', 'prop.charpai', 'prop.workbench', 'prop.gear', 'prop.machine', 'prop.console', 'prop.tank', 'prop.pylon', 'prop.torch', 'prop.chest', 'prop.sandbags', 'prop.tree', 'prop.conifer', 'prop.palm', 'prop.bush', 'prop.rock', 'prop.log', 'prop.figure', 'prop.signpost', 'prop.stairs'];

export const COLLECTIONS: Collection[] = [];

function collection(c: Omit<Collection, 'props' | 'roofs'> & { props: string[]; roofs?: string[] }) {
  COLLECTIONS.push({ ...c, roofs: c.roofs ?? ROOFS_OF[c.id] ?? ['roof.flat', 'kit.stairwell', 'kit.railing', 'kit.parapet'], props: [...c.props, ...PROPS_ALL.filter((p) => !c.props.includes(p))] });
}

/** Roofs for the first collections (later ones list their own). */
const ROOFS_OF: Record<string, string[]> = {
  town: ['roof.slope-tiles', 'roof.gable-tiles', 'roof.hip-tiles', 'roof.slope-slate', 'roof.gable-slate', 'roof.flat', 'kit.stairwell', 'kit.railing', 'kit.parapet'],
  heritage: ['roof.flat', 'roof.dome', 'roof.slope-tiles', 'roof.hip-tiles', 'kit.stairwell', 'kit.railing', 'kit.parapet'],
  industrial: ['roof.slope-sheet', 'roof.gable-sheet', 'roof.flat', 'kit.stairwell', 'kit.railing', 'kit.parapet'],
  scifi: ['roof.flat', 'roof.dome', 'kit.stairwell', 'kit.railing', 'kit.parapet'],
  castle: ['roof.slope-slate', 'roof.gable-slate', 'roof.hip-slate', 'roof.flat', 'kit.stairwell', 'kit.railing', 'kit.parapet'],
  bunker: ['roof.flat', 'kit.stairwell', 'kit.railing', 'kit.parapet'],
  nature: ['roof.slope-thatch', 'roof.gable-thatch', 'roof.hip-thatch', 'roof.flat'],
};

floor('town.floor-cobble', 'Cobblestones', 'cobble', S.dark, S.stone);
floor('town.floor-flags', 'Flagstones', 'flags', S.dark, S.stone);
floor('town.floor-planks', 'Floorboards', 'planks', S.dark, S.wood);
wall('town.wall-plaster', 'Plaster wall', { surface: 'lime' });
wall('town.wall-brick', 'Brick wall', { surface: 'brick' });
wall('town.wall-brick-window', 'Brick wall, window', { surface: 'brick', opening: 'window' });
wall('town.wall-brick-door', 'Brick wall, door', { surface: 'brick', opening: 'door' });
wall('town.wall-brick-arch', 'Brick wall, archway', { surface: 'brick', opening: 'arch' });
wall('town.wall-shop', 'Shop front', { surface: 'lime', opening: 'shop' });
wall('town.wall-timber-window', 'Timber wall, window', { surface: 'planks', opening: 'window', relief: S.wood, body: S.wood });
collection({
  id: 'town', name: 'Old town', blurb: 'Cobbled lanes, brick houses and shops.',
  colors: ['#d4c8b0', '#a0563e', '#efe9dc', '#7a5434', '#4f5963', '#5f8f3e', '#4a8fc0', '#4b4741', '#8f8a83', '#2f6b4f'],
  floors: ['town.floor-cobble', 'town.floor-flags', 'town.floor-planks'],
  walls: ['town.wall-brick', 'town.wall-brick-window', 'town.wall-brick-door', 'town.wall-brick-arch', 'town.wall-plaster', 'town.wall-shop', 'town.wall-timber-window'],
  props: ['prop.barrel', 'prop.crate', 'prop.lamp', 'prop.bench', 'prop.cart', 'prop.stall', 'prop.planter'],
  roles: { floor: 'town.floor-cobble', floor2: 'town.floor-planks', wall: 'town.wall-brick', window: 'town.wall-brick-window', door: 'town.wall-brick-door', arch: 'town.wall-brick-arch', props: ['prop.barrel', 'prop.crate', 'prop.lamp'] },
});

floor('heritage.floor-terracotta', 'Terracotta tiles', 'tiles', S.dark, S.relief);
floor('heritage.floor-kota', 'Stone slabs', 'bigtiles', S.dark, S.stone);
floor('heritage.floor-courtyard', 'Courtyard chequer', 'checker', S.dark, S.relief, S.trim);
wall('heritage.wall-lime', 'Lime-plaster wall', { surface: 'lime' });
wall('heritage.wall-jaali', 'Jaali screen', { surface: 'lime', opening: 'jaali' });
wall('heritage.wall-arch', 'Pointed archway', { surface: 'lime', opening: 'pointed' });
wall('heritage.wall-arch-window', 'Arched window', { surface: 'lime', opening: 'pointedwindow' });
wall('heritage.wall-door', 'Painted door', { surface: 'lime', opening: 'door' });
wall('heritage.wall-brick', 'Thin-brick wall', { surface: 'thinbrick' });
collection({
  id: 'heritage', name: 'Heritage', blurb: 'Lime-plastered courtyards, pointed arches and jaali screens.',
  colors: ['#e6d6b5', '#b8653d', '#f6efe1', '#7b4f2a', '#62666b', '#5b8c3c', '#3f8fb0', '#5a4636', '#a9a08a', '#2b7a8c'],
  floors: ['heritage.floor-kota', 'heritage.floor-terracotta', 'heritage.floor-courtyard'],
  walls: ['heritage.wall-lime', 'heritage.wall-arch-window', 'heritage.wall-door', 'heritage.wall-arch', 'heritage.wall-jaali', 'heritage.wall-brick'],
  props: ['prop.pot', 'prop.charpai', 'prop.planter', 'prop.stool', 'prop.palm', 'prop.cart'],
  roles: { floor: 'heritage.floor-courtyard', floor2: 'heritage.floor-kota', wall: 'heritage.wall-lime', window: 'heritage.wall-arch-window', door: 'heritage.wall-door', arch: 'heritage.wall-arch', props: ['prop.pot', 'prop.charpai', 'prop.planter'] },
});

floor('industrial.floor-tread', 'Tread plate', 'tread', S.dark, S.metal);
floor('industrial.floor-concrete', 'Concrete', 'concrete', S.dark, S.stone);
floor('industrial.floor-grate', 'Grating', 'grate', S.dark, S.metal);
wall('industrial.wall-brick', 'Factory brick', { surface: 'brick' });
wall('industrial.wall-brick-window', 'Factory window', { surface: 'brick', opening: 'archwindow' });
wall('industrial.wall-corrugated', 'Corrugated sheet', { surface: 'ribs', body: S.metal, relief: S.metal });
wall('industrial.wall-steel-window', 'Steel window', { surface: 'concrete', opening: 'grid', relief: S.stone });
wall('industrial.wall-shutter', 'Roller shutter', { surface: 'ribs', opening: 'shutter', body: S.metal, relief: S.metal });
wall('industrial.wall-concrete', 'Concrete wall', { surface: 'concrete', relief: S.stone });
collection({
  id: 'industrial', name: 'Industrial', blurb: 'Factory halls: brick, tread plate, corrugated sheet and steel windows.',
  colors: ['#8d9196', '#a5503a', '#c9c3b6', '#6e4b2e', '#7d8a96', '#5f8f3e', '#4a8fc0', '#2f3338', '#9a9a94', '#d29a24'],
  floors: ['industrial.floor-concrete', 'industrial.floor-tread', 'industrial.floor-grate'],
  walls: ['industrial.wall-brick', 'industrial.wall-brick-window', 'industrial.wall-shutter', 'industrial.wall-corrugated', 'industrial.wall-steel-window', 'industrial.wall-concrete'],
  props: ['prop.machine', 'prop.workbench', 'prop.drum', 'prop.gear', 'prop.crate', 'prop.tank'],
  roles: { floor: 'industrial.floor-concrete', floor2: 'industrial.floor-tread', wall: 'industrial.wall-brick', window: 'industrial.wall-brick-window', door: 'industrial.wall-shutter', arch: 'industrial.wall-steel-window', props: ['prop.machine', 'prop.workbench', 'prop.drum'] },
});

floor('scifi.floor-plates', 'Deck plates', 'plates', S.dark, S.relief);
floor('scifi.floor-hex', 'Hex deck', 'hex', S.dark, S.stone);
floor('scifi.floor-grate', 'Deck grating', 'grate', S.dark, S.metal);
wall('scifi.wall-panels', 'Panel wall', { surface: 'panels' });
wall('scifi.wall-slit', 'Viewport', { surface: 'panels', opening: 'embrasure' });
wall('scifi.wall-door', 'Bulkhead door', { surface: 'panels', opening: 'bulkhead' });
wall('scifi.wall-console', 'Console wall', { surface: 'panels', opening: 'console' });
wall('scifi.wall-vent', 'Vent wall', { surface: 'panels', opening: 'vent' });
wall('scifi.wall-conduit', 'Conduit wall', { surface: 'panels', conduit: true });
collection({
  id: 'scifi', name: 'Sci-fi', blurb: 'Station corridors: deck plates, bulkheads, consoles and conduits.',
  colors: ['#9aa4ae', '#c3ccd5', '#5e6b78', '#3d4a57', '#6f7c89', '#3fae7a', '#41b4d8', '#1d232a', '#8994a0', '#f0a030'],
  floors: ['scifi.floor-plates', 'scifi.floor-hex', 'scifi.floor-grate'],
  walls: ['scifi.wall-panels', 'scifi.wall-slit', 'scifi.wall-door', 'scifi.wall-console', 'scifi.wall-vent', 'scifi.wall-conduit'],
  props: ['prop.console', 'prop.tank', 'prop.pylon', 'prop.crate', 'prop.drum'],
  roles: { floor: 'scifi.floor-plates', floor2: 'scifi.floor-grate', wall: 'scifi.wall-panels', window: 'scifi.wall-slit', door: 'scifi.wall-door', arch: 'scifi.wall-conduit', props: ['prop.console', 'prop.tank', 'prop.pylon'] },
});

floor('castle.floor-flags', 'Worn flagstones', 'flags', S.dark, S.stone);
floor('castle.floor-cobble', 'Rough cobbles', 'cobble', S.dark, S.stone);
floor('castle.floor-planks', 'Old boards', 'planks', S.dark, S.wood);
wall('castle.wall-stone', 'Stone wall', { surface: 'blocks' });
wall('castle.wall-slit', 'Arrow slit', { surface: 'blocks', opening: 'slit' });
wall('castle.wall-arch', 'Gothic archway', { surface: 'blocks', opening: 'pointed' });
wall('castle.wall-window', 'Gothic window', { surface: 'blocks', opening: 'pointedwindow' });
wall('castle.wall-gate', 'Portcullis', { surface: 'blocks', opening: 'portcullis' });
wall('castle.wall-battlement', 'Battlement', { surface: 'blocks', height: 0.5, crenel: true });
collection({
  id: 'castle', name: 'Castle', blurb: 'Stone halls and dungeons: arrow slits, gothic arches and battlements.',
  colors: ['#8f8a80', '#a39d92', '#6d675e', '#6b4a2c', '#55595e', '#5a7d3a', '#3d7fa8', '#3a3733', '#8a857b', '#7a2e2a'],
  floors: ['castle.floor-flags', 'castle.floor-cobble', 'castle.floor-planks'],
  walls: ['castle.wall-stone', 'castle.wall-slit', 'castle.wall-window', 'castle.wall-arch', 'castle.wall-gate', 'castle.wall-battlement'],
  props: ['prop.torch', 'prop.chest', 'prop.barrel', 'prop.table', 'prop.bench'],
  roles: { floor: 'castle.floor-flags', floor2: 'castle.floor-planks', wall: 'castle.wall-stone', window: 'castle.wall-window', door: 'castle.wall-gate', arch: 'castle.wall-arch', props: ['prop.torch', 'prop.chest', 'prop.barrel'] },
});

floor('bunker.floor-concrete', 'Bunker floor', 'concrete', S.dark, S.stone);
floor('bunker.floor-duck', 'Duckboards', 'duck', S.dark, S.wood);
floor('bunker.floor-grate', 'Steel grating', 'grate', S.dark, S.metal);
wall('bunker.wall-concrete', 'Cast concrete', { surface: 'concrete', relief: S.relief });
wall('bunker.wall-embrasure', 'Embrasure', { surface: 'concrete', opening: 'embrasure', relief: S.relief });
wall('bunker.wall-door', 'Steel door', { surface: 'concrete', opening: 'steeldoor', relief: S.relief });
wall('bunker.wall-vent', 'Air vent', { surface: 'concrete', opening: 'vent', relief: S.relief });
special('bunker.wall-sandbags', 'Sandbag wall', 'sandbags');
collection({
  id: 'bunker', name: 'Bunker', blurb: 'Cast concrete, steel doors, embrasures and sandbags.',
  colors: ['#8e8c84', '#a19e95', '#6f6c64', '#8a7048', '#55604a', '#6b7a3c', '#4a7f9a', '#2b2b28', '#7f7d76', '#a8956a'],
  floors: ['bunker.floor-concrete', 'bunker.floor-duck', 'bunker.floor-grate'],
  walls: ['bunker.wall-concrete', 'bunker.wall-embrasure', 'bunker.wall-door', 'bunker.wall-vent', 'bunker.wall-sandbags'],
  props: ['prop.crate', 'prop.sandbags', 'prop.drum', 'prop.table', 'prop.chest'],
  roles: { floor: 'bunker.floor-concrete', floor2: 'bunker.floor-duck', wall: 'bunker.wall-concrete', window: 'bunker.wall-embrasure', door: 'bunker.wall-door', arch: 'bunker.wall-vent', props: ['prop.crate', 'prop.sandbags', 'prop.drum'] },
});

floor('nature.floor-grass', 'Grass', 'grass', S.base, S.relief);
floor('nature.floor-path', 'Dirt path', 'path', S.base, S.base);
floor('nature.floor-sand', 'Sand', 'sand', S.base, S.accent);
floor('nature.floor-water', 'Water', 'water', S.base, S.water);
special('nature.wall-hedge', 'Hedge', 'hedge');
special('nature.wall-picket', 'Picket fence', 'picket');
special('nature.wall-rails', 'Rail fence', 'rails');
special('nature.wall-drystone', 'Dry-stone wall', 'drystone');
collection({
  id: 'nature', name: 'Outdoors', blurb: 'Gardens and fields: grass, paths, water, hedges, fences and trees.',
  colors: ['#7a6a52', '#6f9a45', '#9a958c', '#6e4e2e', '#5a5f66', '#4f8a3a', '#3d86b8', '#4a3c2c', '#8c8880', '#d8c48c'],
  floors: ['nature.floor-grass', 'nature.floor-path', 'nature.floor-sand', 'nature.floor-water'],
  walls: ['nature.wall-hedge', 'nature.wall-picket', 'nature.wall-rails', 'nature.wall-drystone'],
  props: ['prop.tree', 'prop.conifer', 'prop.bush', 'prop.rock', 'prop.log', 'prop.palm', 'prop.bench', 'prop.signpost'],
  roles: { floor: 'nature.floor-grass', floor2: 'nature.floor-path', wall: 'nature.wall-hedge', window: 'nature.wall-picket', door: 'nature.wall-rails', arch: 'nature.wall-drystone', props: ['prop.tree', 'prop.bush', 'prop.rock'] },
});

addMoreParts({ def, floor, wall, prop, collection, tileBase, across, stairwell: stairwellTile, PROPS_ALL, COLLECTIONS });

export const collectionOf = (id: string): Collection => COLLECTIONS.find((c) => c.id === id) ?? COLLECTIONS[0];

/** The collection a part comes from ('' for props and the joining pieces). */
export const partCollection = (id: string) => (id.startsWith('prop.') || id.startsWith('kit.') ? '' : id.split('.')[0]);

// ---------------------------------------------------------------- building

const cache = new Map<string, THREE.BufferGeometry>();

/** Signature of a part's geometry: the same signature prints the same file. */
export function partKey(id: string, k: Dims, kit: boolean): string {
  return `${id}|${k.cell}|${k.storey}|${k.u.toFixed(4)}|${k.fit}|${k.joint}|${k.magnet.join('x')}|${kit ? 'k' : 's'}`;
}

/** Forget the built geometry of a part (a custom part whose model arrived). */
export function forgetPart(id: string) {
  for (const key of [...cache.keys()]) if (key.startsWith(`${id}|`)) {
    cache.get(key)?.dispose();
    cache.delete(key);
  }
}

/**
 * A part's geometry (millimetres, groups = colour slots). In kits, props shrink to fit their
 * cell. Cached: callers must not change it.
 */
export function partGeometry(id: string, k: Dims, kit = true): THREE.BufferGeometry {
  const key = partKey(id, k, kit);
  let g = cache.get(key);
  if (g) return g;
  const p = PARTS.get(id);
  const post = id.startsWith('kit.post:') ? Number(id.slice(9)) / 10 : 0;
  const s = post > 0 ? postSolid(k, post) : p ? p.build(k, rng(hash(id))) : new Solid().box(-k.cell * 0.3, 0, -k.cell * 0.3, k.cell * 0.3, k.cell * 0.3, k.cell * 0.3, S.accent);
  g = s.geometry();
  if (kit && p?.kind === 'prop' && !KIT_ONLY.has(id)) {
    const bb = g.boundingBox!;
    const span = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z);
    const room = k.cell * 0.9;
    if (span > room) {
      g.scale(room / span, room / span, room / span);
      g.computeBoundingBox();
      g.computeBoundingSphere();
    }
  }
  cache.set(key, g);
  if (cache.size > 600) {
    const first = cache.keys().next().value!;
    cache.get(first)?.dispose();
    cache.delete(first);
  }
  return g;
}

/** A part turned the way it prints, standing on y = 0 and centred over the origin. */
export function printMatrix(id: string, g: THREE.BufferGeometry): THREE.Matrix4 {
  const p = PARTS.get(id.startsWith('kit.post') ? 'kit.post' : id);
  const m = new THREE.Matrix4();
  if (p?.print === 'back') m.makeRotationX(-Math.PI / 2);
  else if (p?.print === 'side') m.makeRotationZ(Math.PI / 2);
  const bb = g.boundingBox!.clone().applyMatrix4(m);
  const c = bb.getCenter(new THREE.Vector3());
  m.premultiply(new THREE.Matrix4().makeTranslation(-c.x, -bb.min.y, -c.z));
  return m;
}

/** Materials for a collection's colour slots (cached per colour set). */
const mats = new Map<string, THREE.MeshStandardMaterial[]>();
export function materials(colors: string[], tint?: string): THREE.MeshStandardMaterial[] {
  const key = colors.join() + (tint ?? '');
  let m = mats.get(key);
  if (m) return m;
  m = colors.map((c, i) => {
    const col = i === 0 && tint ? tint : c;
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: i === 4 ? 0.45 : i === 6 ? 0.15 : 0.85, metalness: i === 4 ? 0.55 : 0 });
    mat.name = ['base', 'relief', 'trim', 'wood', 'metal', 'plant', 'water', 'dark', 'stone', 'accent'][i] ?? `slot ${i}`;
    return mat;
  });
  mats.set(key, m);
  return m;
}

/** The colour a part prints in (its main slot). */
export function mainColor(id: string, colors: string[], tint?: string): string {
  const g = partGeometry(id, dims({ cell: 50, scale: 18 }), true);
  let best = 0, n = -1;
  for (const gr of g.groups) if (gr.count > n) { n = gr.count; best = gr.materialIndex ?? 0; }
  return best === 0 && tint ? tint : colors[best] ?? '#cccccc';
}
