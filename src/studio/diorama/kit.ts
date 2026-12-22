// Kit layouts: where every part of a modular diorama goes (the pieces placed and the posts, keys
// and frame pieces they need), the parts list, print plates, assembly steps, checks and the
// starting layouts.
import * as THREE from 'three';
import type { Diorama, DioramaPiece } from '../../shared/model';
import { collectionOf, dims, magnetsFit, partDef, partGeometry, printMatrix, type Collection, type Dims, type PartKind } from './catalog';
import { hash, volume } from './geo';
import { defineCustoms } from './custom';

export interface Placed {
  /** Unique within the layout. */
  key: string;
  part: string;
  /** The piece it is (absent for posts, keys and frame pieces, which follow from the layout). */
  piece?: DioramaPiece;
  kind: PartKind | 'model';
  level: number;
  /** Placement in millimetres (grid corner at the origin). */
  m: THREE.Matrix4;
}

export const kitDims = (d: Diorama): Dims => dims({ cell: d.cell, storey: d.storey, scale: d.scale, fit: d.fit, joint: d.joints, magnet: d.magnet });

export function kindOf(part: string): PartKind | 'model' {
  if (part.startsWith('asset:')) return 'model';
  if (part.startsWith('kit.post')) return 'post';
  return partDef(part)?.kind ?? 'prop';
}

/** A wall's edge: 'h' runs along x at the back of its cell, 'v' along z at its left. */
export const edgeOf = (rot: number): 'h' | 'v' => ((((Math.round(rot / 90) % 2) + 2) % 2) === 0 ? 'h' : 'v');
const rad = THREE.MathUtils.degToRad;

export function wallMatrix(k: Dims, x: number, level: number, z: number, rot: number): THREE.Matrix4 {
  const m = new THREE.Matrix4().makeRotationY(rad(rot));
  const y = level * k.pitch + k.slab;
  if (edgeOf(rot) === 'h') m.setPosition((x + 0.5) * k.cell, y, z * k.cell);
  else m.setPosition(x * k.cell, y, (z + 0.5) * k.cell);
  return m;
}

/** Floor tiles turn by a quarter now and then so a floor does not look stamped (their joints are the same all round). */
export const tileTurn = (x: number, level: number, z: number) => (hash(`${x},${level},${z}`) % 4) * 90;

export function cellMatrix(k: Dims, x: number, level: number, z: number, rot: number, lift = 0): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(rad(rot)).setPosition((x + 0.5) * k.cell, level * k.pitch + lift, (z + 0.5) * k.cell);
}

/** A post's part: posts are as tall as the tallest wall they join. */
export const postPart = (h: number) => `kit.post:${Math.round(h * 10)}`;

/** Wall height (mm) of a wall part (its top above the floor). */
function wallTop(part: string, k: Dims): number {
  const g = partGeometry(part, k, true);
  return Math.round(g.boundingBox!.max.y * 10) / 10;
}

/** Everything the layout places, posts, keys and frame pieces included. */
export function layout(d: Diorama): Placed[] {
  defineCustoms(d);
  const k = kitDims(d);
  const out: Placed[] = [];
  const [W, L] = d.grid;
  const floors = new Set<string>();
  const posts = new Map<string, { x: number; z: number; level: number; h: number }>();
  for (const p of d.pieces) {
    const kind = kindOf(p.part);
    if (kind === 'floor') {
      floors.add(`${p.x},${p.y},${p.z}`);
      out.push({ key: p.id, part: p.part, piece: p, kind, level: p.y, m: cellMatrix(k, p.x, p.y, p.z, p.rotation + (partDef(p.part)?.directional ? 0 : tileTurn(p.x, p.y, p.z))) });
    } else if (kind === 'wall') {
      out.push({ key: p.id, part: p.part, piece: p, kind, level: p.y, m: wallMatrix(k, p.x, p.y, p.z, p.rotation) });
      const h = wallTop(p.part, k);
      const ends = edgeOf(p.rotation) === 'h' ? [[p.x, p.z], [p.x + 1, p.z]] : [[p.x, p.z], [p.x, p.z + 1]];
      for (const [vx, vz] of ends) {
        const key = `${vx},${p.y},${vz}`;
        const cur = posts.get(key);
        if (!cur || cur.h < h) posts.set(key, { x: vx, z: vz, level: p.y, h });
      }
    } else {
      const lift = kind === 'model' ? k.slab : k.slab + 0.5;
      const m = cellMatrix(k, p.x, p.y, p.z, p.rotation, lift);
      if (kind === 'model') m.multiply(new THREE.Matrix4().makeScale(k.u * (p.scale ?? 1), k.u * (p.scale ?? 1), k.u * (p.scale ?? 1)));
      out.push({ key: p.id, part: p.part, piece: p, kind, level: p.y, m });
    }
  }
  for (const [key, v] of posts) {
    out.push({ key: `post:${key}`, part: postPart(v.h), kind: 'post', level: v.level, m: new THREE.Matrix4().makeTranslation(v.x * k.cell, v.level * k.pitch + k.slab, v.z * k.cell) });
  }
  // Keys (or clips) join neighbouring tiles (and tiles to the frame); magnets need none.
  const has = (x: number, y: number, z: number) => floors.has(`${x},${y},${z}`) && k.joint !== 'magnets';
  for (const f of floors) {
    const [x, y, z] = f.split(',').map(Number);
    if (has(x + 1, y, z)) out.push({ key: `key:${x},${y},${z}:x`, part: 'kit.key', kind: 'key', level: y, m: new THREE.Matrix4().makeTranslation((x + 1) * k.cell, y * k.pitch, (z + 0.5) * k.cell) });
    if (has(x, y, z + 1)) out.push({ key: `key:${x},${y},${z}:z`, part: 'kit.key', kind: 'key', level: y, m: new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition((x + 0.5) * k.cell, y * k.pitch, (z + 1) * k.cell) });
  }
  if (d.base === 'frame') {
    const seg = (key: string, rot: number, x: number, z: number, keyed: boolean) => {
      out.push({ key: `frame:${key}`, part: 'kit.frame', kind: 'frame', level: 0, m: new THREE.Matrix4().makeRotationY(rad(rot)).setPosition(x, 0, z) });
      if (keyed) out.push({ key: `key:frame:${key}`, part: 'kit.key', kind: 'key', level: 0, m: new THREE.Matrix4().makeRotationY(rad(rot + 90)).setPosition(x, 0, z) });
    };
    for (let x = 0; x < W; x++) {
      seg(`b${x}`, 0, (x + 0.5) * k.cell, 0, has(x, 0, 0));
      seg(`f${x}`, 180, (x + 0.5) * k.cell, L * k.cell, has(x, 0, L - 1));
    }
    for (let z = 0; z < L; z++) {
      seg(`l${z}`, 90, 0, (z + 0.5) * k.cell, has(0, 0, z));
      seg(`r${z}`, 270, W * k.cell, (z + 0.5) * k.cell, has(W - 1, 0, z));
    }
    const corner = (key: string, rot: number, x: number, z: number) => out.push({ key: `corner:${key}`, part: 'kit.corner', kind: 'corner', level: 0, m: new THREE.Matrix4().makeRotationY(rad(rot)).setPosition(x, 0, z) });
    corner('bl', 0, 0, 0);
    corner('br', 270, W * k.cell, 0);
    corner('fr', 180, W * k.cell, L * k.cell);
    corner('fl', 90, 0, L * k.cell);
  }
  return out;
}

// ---------------------------------------------------------------- editing helpers

export const wallAt = (d: Diorama, edge: 'h' | 'v', x: number, y: number, z: number) =>
  d.pieces.find((p) => kindOf(p.part) === 'wall' && p.x === x && p.y === y && p.z === z && edgeOf(p.rotation) === edge);
export const floorAt = (d: Diorama, x: number, y: number, z: number) => d.pieces.find((p) => kindOf(p.part) === 'floor' && p.x === x && p.y === y && p.z === z);
export const propsAt = (d: Diorama, x: number, y: number, z: number) => d.pieces.filter((p) => (kindOf(p.part) === 'prop' || kindOf(p.part) === 'model') && p.x === x && p.y === y && p.z === z);

/** The way a new wall faces: its decorated front away from the floor it stands on (outwards). */
export function outward(d: Diorama, edge: 'h' | 'v', x: number, y: number, z: number): number {
  if (edge === 'h') {
    const front = !!floorAt(d, x, y, z), back = !!floorAt(d, x, y, z - 1);
    return front && !back ? 180 : 0;
  }
  const right = !!floorAt(d, x, y, z), left = !!floorAt(d, x - 1, y, z);
  return right && !left ? 270 : 90;
}

/** Inside the grid (walls may sit on the far edges). */
export function inGrid(d: Diorama, kind: 'cell' | 'h' | 'v', x: number, y: number, z: number): boolean {
  const [W, L, H] = d.grid;
  if (y < 0 || y >= H) return false;
  if (kind === 'h') return x >= 0 && x < W && z >= 0 && z <= L;
  if (kind === 'v') return x >= 0 && x <= W && z >= 0 && z < L;
  return x >= 0 && x < W && z >= 0 && z < L;
}

/** Things wrong with a layout that printing would show: floating walls, floors and props. */
export function problems(d: Diorama): string[] {
  const out: string[] = [];
  const floors = d.pieces.filter((p) => kindOf(p.part) === 'floor');
  const walls = d.pieces.filter((p) => kindOf(p.part) === 'wall');
  const floor = (x: number, y: number, z: number) => floors.some((f) => f.x === x && f.y === y && f.z === z);
  let floatingWalls = 0, floatingFloors = 0, floatingProps = 0, outside = 0;
  for (const w of walls) {
    if (!inGrid(d, edgeOf(w.rotation), w.x, w.y, w.z)) { outside++; continue; }
    const ok = edgeOf(w.rotation) === 'h' ? floor(w.x, w.y, w.z) || floor(w.x, w.y, w.z - 1) : floor(w.x, w.y, w.z) || floor(w.x - 1, w.y, w.z);
    if (!ok) floatingWalls++;
  }
  for (const f of floors) {
    if (!inGrid(d, 'cell', f.x, f.y, f.z)) { outside++; continue; }
    if (f.y === 0) continue;
    const below = walls.some((w) => w.y === f.y - 1 && (edgeOf(w.rotation) === 'h' ? w.x === f.x && (w.z === f.z || w.z === f.z + 1) : w.z === f.z && (w.x === f.x || w.x === f.x + 1)));
    if (!below) floatingFloors++;
  }
  for (const p of d.pieces) {
    const k = kindOf(p.part);
    if (k !== 'prop' && k !== 'model') continue;
    if (!inGrid(d, 'cell', p.x, p.y, p.z)) outside++;
    else if (!floor(p.x, p.y, p.z)) floatingProps++;
  }
  if (outside) out.push(`${outside} piece${outside > 1 ? 's are' : ' is'} outside the grid (make the grid bigger or remove ${outside > 1 ? 'them' : 'it'})`);
  if (floatingWalls) out.push(`${floatingWalls} wall${floatingWalls > 1 ? 's have' : ' has'} no floor tile on either side`);
  if (floatingFloors) out.push(`${floatingFloors} upper floor tile${floatingFloors > 1 ? 's rest' : ' rests'} on no wall below`);
  if (floatingProps) out.push(`${floatingProps} prop${floatingProps > 1 ? 's stand' : ' stands'} where there is no floor tile`);
  return out;
}

// ---------------------------------------------------------------- parts list and plates

export interface BillLine {
  part: string;
  name: string;
  kind: PartKind;
  count: number;
  /** Size as printed: width, depth, height (mm). */
  size: [number, number, number];
  /** Volume of one (mm³). */
  volume: number;
  supports: boolean;
}

export function partName(part: string, k?: Dims): string {
  if (part.startsWith('kit.post:')) return `Corner post, ${(Number(part.slice(9)) / 10).toFixed(0)} mm`;
  if (part === 'kit.key' && k?.joint === 'clips') return 'Clip';
  return partDef(part)?.name ?? part;
}

/** Print geometry of a part: lying the way it prints, on y = 0 (millimetres). */
export function printGeometry(part: string, k: Dims): THREE.BufferGeometry {
  const g = partGeometry(part, k, true);
  return g.clone().applyMatrix4(printMatrix(part, g));
}

export function bill(d: Diorama, placed = layout(d)): BillLine[] {
  const k = kitDims(d);
  const count = new Map<string, number>();
  for (const p of placed) if (p.kind !== 'model') count.set(p.part, (count.get(p.part) ?? 0) + 1);
  const order: Record<string, number> = { floor: 0, wall: 1, post: 2, prop: 3, key: 4, frame: 5, corner: 6 };
  return [...count.entries()].map(([part, n]) => {
    const g = printGeometry(part, k);
    g.computeBoundingBox();
    const s = g.boundingBox!.getSize(new THREE.Vector3());
    const v = volume(g);
    g.dispose();
    const kind = kindOf(part) as PartKind;
    return { part, name: partName(part, k), kind, count: n, size: [round1(s.x), round1(s.z), round1(s.y)] as [number, number, number], volume: v, supports: !!partDef(part)?.supports };
  }).sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || a.name.localeCompare(b.name));
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Things to buy for a kit: magnets (four under each floor tile and one in each frame piece with room). */
export function hardware(d: Diorama, placed = layout(d)): { name: string; count: number }[] {
  const k = kitDims(d);
  if (k.joint !== 'magnets') return [];
  const tiles = placed.filter((p) => p.kind === 'floor').length;
  const frames = magnetsFit(k) ? placed.filter((p) => p.kind === 'frame').length : 0;
  return [{ name: `Round magnets ${k.magnet[0]} × ${k.magnet[1]} mm`, count: tiles * 4 + frames }, { name: 'Steel sheet (or a steel-faced board) to stand the tiles on', count: 1 }];
}

export interface PlateItem { part: string; x: number; z: number; turn: boolean; w: number; d: number }
export interface Plate { items: PlateItem[] }

/**
 * Lays every printed piece out on printer beds: skyline packing, longest pieces first, each
 * piece turned whichever way leaves the lowest skyline, earlier beds filled first.
 */
export function packPlates(lines: BillLine[], bed: [number, number], gap = 4, margin = 5): { plates: Plate[]; tooBig: string[] } {
  const W = bed[0] - 2 * margin, D = bed[1] - 2 * margin;
  const tooBig: string[] = [];
  const items: { part: string; w: number; d: number }[] = [];
  for (const l of lines) {
    const [w, d] = [l.size[0], l.size[1]];
    if (!((w <= W && d <= D) || (d <= W && w <= D))) {
      tooBig.push(l.name);
      continue;
    }
    for (let i = 0; i < l.count; i++) items.push({ part: l.part, w, d });
  }
  items.sort((a, b) => Math.max(b.w, b.d) - Math.max(a.w, a.d) || Math.min(b.w, b.d) - Math.min(a.w, a.d));
  type Seg = { x: number; w: number; y: number };
  const sheets: { plate: Plate; sky: Seg[] }[] = [];
  const fitIn = (sky: Seg[], w: number, d: number) => {
    let best: { x: number; y: number } | null = null;
    for (const s of sky) {
      const x = s.x;
      if (x + w > W + 1e-6) continue;
      let y = 0;
      for (const t of sky) if (t.x < x + w + gap - 1e-6 && t.x + t.w > x + 1e-6) y = Math.max(y, t.y);
      if (y + d > D + 1e-6) continue;
      if (!best || y + d < best.y + d - 1e-6 || (Math.abs(y + d - (best.y + d)) < 1e-6 && x < best.x)) best = { x, y };
    }
    return best;
  };
  const raise = (sky: Seg[], x: number, w: number, y: number): Seg[] => {
    const out: Seg[] = [];
    for (const s of sky) {
      const s1 = s.x + s.w;
      if (s1 <= x + 1e-9 || s.x >= x + w - 1e-9) out.push(s);
      else {
        if (s.x < x) out.push({ x: s.x, w: x - s.x, y: s.y });
        if (s1 > x + w) out.push({ x: x + w, w: s1 - x - w, y: s.y });
      }
    }
    out.push({ x, w, y });
    out.sort((a, b) => a.x - b.x);
    const merged: Seg[] = [];
    for (const s of out) {
      const m = merged[merged.length - 1];
      if (m && Math.abs(m.y - s.y) < 1e-9 && Math.abs(m.x + m.w - s.x) < 1e-9) m.w += s.w;
      else merged.push({ ...s });
    }
    return merged;
  };
  for (const it of items) {
    let placed = false;
    for (let pass = 0; pass < 2 && !placed; pass++) {
      if (pass === 1) sheets.push({ plate: { items: [] }, sky: [{ x: 0, w: W + gap, y: 0 }] });
      for (const sh of pass === 0 ? sheets : [sheets[sheets.length - 1]]) {
        let best: { x: number; y: number; w: number; d: number; turn: boolean } | null = null;
        for (const turn of [false, true]) {
          const w = turn ? it.d : it.w, d = turn ? it.w : it.d;
          if (turn && it.w === it.d) continue;
          const at = fitIn(sh.sky, w, d);
          if (at && (!best || at.y + d < best.y + best.d - 1e-6)) best = { ...at, w, d, turn };
        }
        if (!best) continue;
        sh.plate.items.push({ part: it.part, x: margin + best.x + best.w / 2, z: margin + best.y + best.d / 2, turn: best.turn, w: best.w, d: best.d });
        sh.sky = raise(sh.sky, best.x, best.w + gap, best.y + best.d + gap);
        placed = true;
        break;
      }
    }
  }
  return { plates: sheets.map((s) => s.plate), tooBig };
}

// ---------------------------------------------------------------- assembly steps

export interface Step { title: string; text: string; keys: string[] }

export function steps(d: Diorama, placed = layout(d)): Step[] {
  const out: Step[] = [];
  const H = d.grid[2];
  const at = (level: number, kinds: string[]) => placed.filter((p) => p.level === level && kinds.includes(p.kind)).map((p) => p.key);
  const base = at(0, ['floor', 'key', 'frame', 'corner']);
  const joint = d.joints ?? 'keys';
  const piece = joint === 'clips' ? 'clip' : 'key';
  if (base.length)
    out.push({
      title: 'Lay the base',
      text: joint === 'magnets'
        ? `Glue a magnet into every pocket under the floor tiles${d.base === 'frame' ? ' and frame pieces' : ''} (all with the same pole down), then stand them in their places on the steel sheet.${d.base === 'frame' ? ' The frame corners sit in the four corners.' : ''}`
        : d.base === 'frame'
          ? `Turn the floor tiles and frame pieces upside down in their places, press a ${piece} into every pair of pockets, then turn the base over. The frame corners sit in the four corners.`
          : `Turn the floor tiles upside down in their places, press a ${piece} into every pair of pockets, then turn the floor over.`,
      keys: base,
    });
  for (let lv = 0; lv < H; lv++) {
    const walls = at(lv, ['wall', 'post']);
    if (walls.length)
      out.push({
        title: H > 1 ? `Walls of level ${lv + 1}` : 'Walls',
        text: 'Stand each wall in the groove between the tiles with its decorated face outwards, then push a post into each corner where walls meet.',
        keys: walls,
      });
    if (lv + 1 < H) {
      const up = at(lv + 1, ['floor', 'key']);
      if (up.length) out.push({ title: `Floor of level ${lv + 2}`, text: joint === 'magnets' ? 'Lay the upper floor tiles (and roofs) on the walls and posts.' : `Join the upper floor tiles (and roofs) with ${piece}s from below, then lay them on the walls and posts.`, keys: up });
    }
  }
  const props = placed.filter((p) => p.kind === 'prop' || p.kind === 'model').map((p) => p.key);
  if (props.length) out.push({ title: 'Props', text: 'Place the props (glue them if the diorama will be moved).', keys: props });
  return out;
}

// ---------------------------------------------------------------- starting layouts

type NewPiece = Omit<DioramaPiece, 'id'>;

export interface Template {
  id: string;
  name: string;
  blurb: string;
  grid: [number, number, number];
  make: (c: Collection, W: number, L: number, H: number) => NewPiece[];
}

const floorAll = (part: string, W: number, L: number, y = 0): NewPiece[] => {
  const out: NewPiece[] = [];
  for (let x = 0; x < W; x++) for (let z = 0; z < L; z++) out.push({ part, x, y, z, rotation: 0 });
  return out;
};
/**
 * Walls round a rectangle of cells (back, front, left, right sides as asked): decorated faces
 * outwards for buildings, inwards for stages, streets and courtyards seen from inside.
 */
const ring = (c: Collection, W: number, L: number, y: number, sides: { back?: boolean; front?: boolean; left?: boolean; right?: boolean; inward?: boolean }, special: Record<string, string> = {}): NewPiece[] => {
  const out: NewPiece[] = [];
  const pick = (k: string) => special[k] ?? c.roles.wall;
  const t = sides.inward ? 180 : 0;
  if (sides.back) for (let x = 0; x < W; x++) out.push({ part: pick(`b${x}`), x, y, z: 0, rotation: (180 + t) % 360 });
  if (sides.front) for (let x = 0; x < W; x++) out.push({ part: pick(`f${x}`), x, y, z: L, rotation: (0 + t) % 360 });
  if (sides.left) for (let z = 0; z < L; z++) out.push({ part: pick(`l${z}`), x: 0, y, z, rotation: (270 + t) % 360 });
  if (sides.right) for (let z = 0; z < L; z++) out.push({ part: pick(`r${z}`), x: W, y, z, rotation: (90 + t) % 360 });
  return out;
};
const prop = (part: string, x: number, z: number, rotation = 0, y = 0): NewPiece => ({ part, x, y, z, rotation });

export const TEMPLATES: Template[] = [
  { id: 'empty', name: 'Empty base', blurb: 'Floor tiles only.', grid: [3, 3, 1], make: (c, W, L) => floorAll(c.roles.floor, W, L) },
  {
    id: 'stage', name: 'Open-front stage', blurb: 'Back and side walls, open to the viewer: the classic display diorama.', grid: [4, 3, 1],
    make: (c, W, L) => [
      ...floorAll(c.roles.floor, W, L),
      ...ring(c, W, L, 0, { back: true, left: true, right: true, inward: true }, { b1: c.roles.window, b2: c.roles.door, l1: c.roles.window }),
      prop(c.roles.props[0], 0, 0), prop(c.roles.props[1], W - 1, 0), prop(c.roles.props[2] ?? c.roles.props[0], 1, L - 1),
    ],
  },
  {
    id: 'room', name: 'Room', blurb: 'Four walls with a door and windows.', grid: [3, 3, 1],
    make: (c, W, L) => [
      ...floorAll(c.roles.floor2, W, L),
      ...ring(c, W, L, 0, { back: true, front: true, left: true, right: true }, { f1: c.roles.door, b1: c.roles.window, l1: c.roles.window, r1: c.roles.window }),
      prop(c.roles.props[0], 0, 0), prop(c.roles.props[1], W - 1, 0),
    ],
  },
  {
    id: 'corridor', name: 'Corridor', blurb: 'A long passage between two walls.', grid: [4, 1, 1],
    make: (c, W, L) => [
      ...floorAll(c.roles.floor, W, L),
      ...ring(c, W, L, 0, { back: true, front: true, inward: true }, { b1: c.roles.arch, f2: c.roles.window }),
      prop(c.roles.props[0], W - 1, 0),
    ],
  },
  {
    id: 'two-rooms', name: 'Two rooms', blurb: 'Two rooms joined by a doorway.', grid: [4, 2, 1],
    make: (c, W, L) => {
      const half = Math.floor(W / 2);
      const out = [...floorAll(c.roles.floor2, W, L), ...ring(c, W, L, 0, { back: true, front: true, left: true, right: true }, { f0: c.roles.door, b1: c.roles.window, b2: c.roles.window, f3: c.roles.window })];
      for (let z = 0; z < L; z++) out.push({ part: z === 0 ? c.roles.arch : c.roles.wall, x: half, y: 0, z, rotation: 90 });
      out.push(prop(c.roles.props[0], 0, 0), prop(c.roles.props[1], W - 1, L - 1));
      return out;
    },
  },
  {
    id: 'courtyard', name: 'Courtyard', blurb: 'Walls all round with an archway, open to the sky.', grid: [4, 4, 1],
    make: (c, W, L) => [
      ...floorAll(c.roles.floor, W, L),
      ...ring(c, W, L, 0, { back: true, left: true, right: true, front: true, inward: true }, { f1: c.roles.arch, b1: c.roles.window, b2: c.roles.window, l2: c.roles.window, r1: c.roles.window }),
      prop(c.roles.props[0], 1, 1), prop(c.roles.props[1], 2, 2, 90), prop(c.roles.props[2] ?? c.roles.props[0], 0, L - 1),
    ],
  },
  {
    id: 'two-storeys', name: 'Two storeys', blurb: 'A house of two levels with an upper floor and stairs.', grid: [3, 2, 2],
    make: (c, W, L) => [
      ...floorAll(c.roles.floor, W, L, 0),
      ...ring(c, W, L, 0, { back: true, front: true, left: true, right: true }, { f1: c.roles.door, b0: c.roles.window, b2: c.roles.window, l0: c.roles.window, r1: c.roles.window }),
      // The stairs in the far corner come up through a stairwell tile.
      ...floorAll(c.roles.floor2, W, L, 1).map((p) => (p.x === W - 1 && p.z === L - 1 ? { ...p, part: 'kit.stairwell' } : p)),
      ...ring(c, W, L, 1, { back: true, front: true, left: true, right: true }, { f0: c.roles.window, f2: c.roles.window, b1: c.roles.window, l1: c.roles.window, r0: c.roles.window }),
      prop('prop.stairs', W - 1, L - 1, 0),
    ],
  },
  {
    id: 'house', name: 'House with a roof', blurb: 'A room with a door and windows under a pitched roof (or a flat roof with a parapet).', grid: [3, 2, 2],
    make: (c, W, L) => {
      const roof = c.roles.roof ?? 'roof.slope-tiles';
      const out = [
        ...floorAll(c.roles.floor2, W, L, 0),
        ...ring(c, W, L, 0, { back: true, front: true, left: true, right: true }, { f1: c.roles.door, f0: c.roles.window, f2: c.roles.window, b1: c.roles.window, l0: c.roles.window, r1: c.roles.window }),
        prop(c.roles.props[0], 0, 0),
      ];
      if (partDef(roof)?.directional) {
        // Slopes facing each other across the middle: the back row turned round, the ridge between the rows.
        for (let x = 0; x < W; x++) for (let z = 0; z < L; z++) out.push({ part: roof, x, y: 1, z, rotation: z < L / 2 ? 180 : 0 });
      } else {
        out.push(...floorAll(roof, W, L, 1), ...ring(c, W, L, 1, { back: true, front: true, left: true, right: true }, Object.fromEntries([...Array(Math.max(W, L)).keys()].flatMap((i) => ['b', 'f', 'l', 'r'].map((sd) => [`${sd}${i}`, 'kit.parapet'])))));
      }
      return out;
    },
  },
];

/** Makes a kit diorama from a starting layout. */
export function fromTemplate(t: Template, collection: string, d: Pick<Diorama, 'scale' | 'cell'>, newId: () => string): Pick<Diorama, 'grid' | 'pieces'> {
  const c = collectionOf(collection);
  const [W, L, H] = t.grid;
  return { grid: [W, L, H], pieces: t.make(c, W, L, H).map((p) => ({ ...p, id: newId() })) };
}
