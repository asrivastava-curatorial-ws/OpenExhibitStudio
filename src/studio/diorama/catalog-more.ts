// More of the diorama catalogue: roofs, a stairwell and parapets, the Dungeon, City and Railway
// collections, more Heritage pieces, balconies, and their props. Built with the catalogue's own helpers
// (handed over by catalog.ts, so there is no import cycle). Millimetres, Y up.
import * as THREE from 'three';
import type { Collection, Dims, PartDef, Pattern, WallSpec } from './catalog';
import { S, Solid, noise2, type P2 } from './geo';

export interface KitApi {
  def: (p: PartDef) => void;
  floor: (id: string, name: string, pattern: Pattern, slab: number, relief: number, alt?: number) => void;
  wall: (id: string, name: string, spec: WallSpec) => void;
  prop: (id: string, name: string, build: (u: number, r: () => number) => Solid, supports?: boolean) => void;
  collection: (c: Omit<Collection, 'props' | 'roofs'> & { props: string[]; roofs?: string[] }) => void;
  tileBase: (k: Dims, s: Solid, slab: number) => void;
  across: (s: Solid, sec: P2[], x0: number, x1: number, slot: number) => void;
  stairwell: (k: Dims) => Solid;
  PROPS_ALL: string[];
  COLLECTIONS: Collection[];
}

const M = (u: number) => (m: number) => m * u;
const rad = THREE.MathUtils.degToRad;

type RoofStyle = 'tiles' | 'slate' | 'sheet' | 'thatch';
const ROOF_SLOT: Record<RoofStyle, number> = { tiles: S.relief, slate: S.dark, sheet: S.metal, thatch: S.wood };
const STYLE_NAME: Record<RoofStyle, string> = { tiles: 'clay tiles', slate: 'slates', sheet: 'corrugated sheet', thatch: 'thatch' };

/**
 * A roof tile: a floor tile's base (it joins and rests like one) with a roof on it. Gable: the ridge runs along x
 * over the middle. Slope: one pitch rising towards −z (two, turned to face each other on neighbouring cells, make
 * a gable two cells wide). Hip: four pitches to a point.
 */
function roofSolid(api: KitApi, k: Dims, form: 'gable' | 'slope' | 'hip', style: RoofStyle, r: () => number): Solid {
  const s = new Solid();
  api.tileBase(k, s, S.trim);
  const e = k.cell / 2 - k.wall / 4 - k.fit, y0 = k.slab - 0.01, slot = ROOF_SLOT[style], u = k.u;
  const eave = Math.max(0.8, 0.06 * u);
  if (form === 'hip') {
    const h = e * Math.tan(rad(40));
    const cone = new THREE.ConeGeometry(e * Math.SQRT2, h, 4, 1, false, Math.PI / 4);
    s.add(cone, slot, new THREE.Matrix4().makeTranslation(0, y0 + h / 2, 0));
    s.cyl(Math.max(0.4, 0.04 * u), Math.max(1.5, 0.35 * u), 0, y0 + h - 0.3, 0, S.metal, { seg: 8 });
    return s;
  }
  const pitch = rad(form === 'gable' ? 40 : 35);
  // Each pitch: from its eave E up to its top T, in the (z, y) section.
  const pitches: [P2, P2][] = [];
  if (form === 'gable') {
    const h = e * Math.tan(pitch);
    api.across(s, [[-e, y0], [e, y0], [0, y0 + h]], -e, e, slot);
    pitches.push([[e, y0], [0, y0 + h]], [[-e, y0], [0, y0 + h]]);
    // A ridge cap.
    const rc = Math.max(0.9, 0.12 * u);
    api.across(s, [[-rc, y0 + h - rc * 0.8], [rc, y0 + h - rc * 0.8], [0, y0 + h + rc * 0.7]], -e, e, slot === S.dark ? S.stone : S.dark);
  } else {
    const h = 2 * e * Math.tan(pitch);
    api.across(s, [[-e, y0], [e, y0], [e, y0 + eave], [-e, y0 + eave + h]], -e, e, slot);
    pitches.push([[e, y0 + eave], [-e, y0 + eave + h]]);
    // Half a ridge cap at the high edge: two facing slopes make a whole one.
    const rc = Math.max(0.9, 0.12 * u);
    api.across(s, [[-e, y0 + eave + h - rc * 0.8], [-e + rc, y0 + eave + h - rc * 0.8], [-e, y0 + eave + h + rc * 0.7]], -e, e, slot === S.dark ? S.stone : S.dark);
  }
  for (const [E, T] of pitches) {
    const len = Math.hypot(T[0] - E[0], T[1] - E[1]);
    const v: P2 = [(T[0] - E[0]) / len, (T[1] - E[1]) / len];
    // The outward normal (away from the roof's inside).
    const n: P2 = v[0] < 0 ? [-v[1], v[0]] : [v[1], -v[0]];
    if (n[1] < 0) { n[0] = -n[0]; n[1] = -n[1]; }
    const P = (t: number, off: number): P2 => [E[0] + v[0] * t + n[0] * off, E[1] + v[1] * t + n[1] * off];
    if (style === 'sheet') {
      // Corrugations running down the slope.
      const pitchX = Math.max(1.8, 0.08 * u), rw = pitchX * 0.45, rh = Math.max(0.35, 0.025 * u);
      for (let x = -e + pitchX / 2; x < e - rw; x += pitchX) api.across(s, [P(0, -0.01), P(len, -0.01), P(len, rh), P(0, rh)], x, x + rw, slot);
      continue;
    }
    // Courses laid from the eave up, each lapping the one below.
    const cw = style === 'thatch' ? Math.max(2.4, 0.4 * u) : style === 'slate' ? Math.max(1.4, 0.22 * u) : Math.max(1.6, 0.28 * u);
    const th = style === 'thatch' ? Math.max(1.2, 0.18 * u) : Math.max(0.5, 0.05 * u);
    for (let t = 0; t < len - 0.2; t += cw) {
      const t1 = Math.min(len, t + cw);
      const lo = th * (style === 'thatch' ? 0.8 + r() * 0.5 : 1);
      api.across(s, [P(t, -0.01), P(t1, -0.01), P(t1, lo * 0.25), P(t, lo)], -e, e, slot);
    }
  }
  return s;
}

/** A flat roof: gravel, a hatch and a vent pipe. */
function flatRoof(api: KitApi, k: Dims): Solid {
  const s = new Solid();
  api.tileBase(k, s, S.trim);
  const b = k.cell / 2 - k.wall / 2 - 0.25, y0 = k.slab - 0.01, u = k.u;
  const nz = noise2(0x1f3);
  const n = Math.max(8, Math.min(48, Math.round((2 * b) / 1.2)));
  s.field(-b, -b, b, b, n, n, (x, z) => 0.25 + 0.25 * nz(x / 0.8, z / 0.8), y0, S.stone);
  const hw = Math.min(0.8 * u, b * 0.5);
  s.box(-b * 0.5, y0, -b * 0.5, -b * 0.5 + hw, y0 + Math.max(1.5, 0.25 * u), -b * 0.5 + hw, S.dark);
  s.cyl(Math.max(0.6, 0.08 * u), Math.max(2, 0.6 * u), b * 0.45, y0, b * 0.4, S.metal, { seg: 10 });
  return s;
}

/** A dome on a drum (domed pavilions, observatories). */
function domeRoof(api: KitApi, k: Dims): Solid {
  const s = new Solid();
  api.tileBase(k, s, S.trim);
  const e = k.cell / 2 - k.wall / 4 - k.fit, y0 = k.slab - 0.01, u = k.u;
  const R = e * 0.82, drum = Math.max(1.5, e * 0.25);
  s.cyl(R, drum, 0, y0, 0, S.trim, { seg: 24 });
  dome(s, R * 0.94, y0 + drum - 0.02, S.base, 8);
  s.cyl(Math.max(0.4, 0.04 * u), Math.max(1.5, R * 0.35), 0, y0 + drum + R * 0.94 - 0.4, 0, S.accent, { seg: 8 });
  return s;
}

/** A half sphere of stacked frustums standing on y (each a closed solid). */
function dome(s: Solid, R: number, y: number, slot: number, n = 8) {
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * (Math.PI / 2), a1 = ((i + 1) / n) * (Math.PI / 2);
    s.cyl(R * Math.cos(a0), R * (Math.sin(a1) - Math.sin(a0)) + 0.02, 0, y + R * Math.sin(a0), 0, slot, { r2: Math.max(0.15, R * Math.cos(a1)), seg: 24 });
  }
}

export function addMoreParts(api: KitApi) {
  const { def, floor, wall, prop, collection } = api;

  // ------------------------------------------------------------ roofs, stairwell, parapet
  for (const style of ['tiles', 'slate', 'sheet', 'thatch'] as RoofStyle[]) {
    def({ id: `roof.slope-${style}`, name: `Roof slope, ${STYLE_NAME[style]}`, kind: 'floor', print: 'upright', directional: true, build: (k, r) => roofSolid(api, k, 'slope', style, r) });
    def({ id: `roof.gable-${style}`, name: `Gable roof, ${STYLE_NAME[style]}`, kind: 'floor', print: 'upright', directional: true, build: (k, r) => roofSolid(api, k, 'gable', style, r) });
    def({ id: `roof.hip-${style}`, name: `Hipped roof, ${STYLE_NAME[style]}`, kind: 'floor', print: 'upright', build: (k, r) => roofSolid(api, k, 'hip', style, r) });
  }
  def({ id: 'roof.flat', name: 'Flat roof', kind: 'floor', print: 'upright', build: (k) => flatRoof(api, k) });
  def({ id: 'roof.dome', name: 'Dome', kind: 'floor', print: 'upright', build: (k) => domeRoof(api, k) });
  def({ id: 'kit.stairwell', name: 'Stairwell floor', kind: 'floor', print: 'upright', build: (k) => api.stairwell(k) });
  wall('kit.parapet', 'Parapet', { surface: 'lime', height: 0.25 });
  def({
    id: 'kit.railing', name: 'Railing', kind: 'wall', print: 'back',
    build: (k) => {
      // Balusters between a bottom and a top rail, on the tongue walls stand on.
      const s = new Solid(), T = k.wall, L = k.cell - T, x0 = -L / 2, x1 = L / 2, u = k.u;
      const H = Math.min(1.0 * u, k.storey * 0.45), t = T * 0.5, rh = Math.max(1, 0.06 * u), bw = Math.max(0.8, 0.05 * u);
      s.box(x0, -k.tab, -T / 4, x1, 0.01, T / 4, S.metal);
      s.box(x0, 0, -t / 2, x1, rh, t / 2, S.metal);
      s.box(x0, H - rh, -t / 2, x1, H, t / 2, S.metal);
      const n = Math.max(3, Math.round(L / Math.max(2.4, 0.15 * u)));
      for (let i = 0; i <= n; i++) {
        const x = x0 + ((L - bw) * i) / n;
        s.box(x, rh - 0.01, -t / 2 + 0.1, x + bw, H - rh + 0.01, t / 2 - 0.1, S.metal);
      }
      return s;
    },
  });

  // ------------------------------------------------------------ balconies for the first collections
  wall('town.wall-balcony', 'Brick wall, balcony', { surface: 'brick', opening: 'door', balcony: 'rail' });
  wall('heritage.wall-jharokha', 'Jharokha window', { surface: 'lime', opening: 'pointedwindow', balcony: 'jharokha' });
  wall('heritage.wall-balcony', 'Carved balcony', { surface: 'lime', opening: 'pointed', balcony: 'rail' });
  const col = (id: string) => api.COLLECTIONS.find((c) => c.id === id)!;
  col('town').walls.push('town.wall-balcony');
  col('heritage').walls.push('heritage.wall-jharokha', 'heritage.wall-balcony');

  // ------------------------------------------------------------ props
  prop('prop.brazier', 'Brazier', (u, r) => {
    const m = M(u), s = new Solid();
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      s.cyl(m(0.025), m(0.75), Math.cos(a) * m(0.2), 0, Math.sin(a) * m(0.2), S.metal, { seg: 6 });
    }
    s.cyl(m(0.16), m(0.2), 0, m(0.72), 0, S.metal, { r2: m(0.3), seg: 14 });
    for (let i = 0; i < 4; i++) s.blob(m(0.09 + r() * 0.05), (r() - 0.5) * m(0.2), m(0.95) + r() * m(0.12), (r() - 0.5) * m(0.2), S.accent, 1.6, 1);
    return s;
  });
  prop('prop.column', 'Stone column', (u) => {
    const m = M(u), s = new Solid();
    s.box(-m(0.3), 0, -m(0.3), m(0.3), m(0.2), m(0.3), S.stone);
    s.cyl(m(0.2), m(2.2), 0, m(0.19), 0, S.stone, { seg: 16, r2: m(0.18) });
    s.box(-m(0.3), m(2.38), -m(0.3), m(0.3), m(2.6), m(0.3), S.stone);
    return s;
  });
  prop('prop.well', 'Well', (u) => {
    const m = M(u), s = new Solid();
    s.cyl(m(0.6), m(0.8), 0, 0, 0, S.stone, { seg: 20 });
    s.cyl(m(0.45), m(0.04), 0, m(0.79), 0, S.dark, { seg: 20 });
    for (const x of [-0.55, 0.55]) s.box(m(x) - m(0.05), m(0.75), -m(0.05), m(x) + m(0.05), m(1.8), m(0.05), S.wood);
    s.box(-m(0.7), m(1.7), -m(0.06), m(0.7), m(1.82), m(0.06), S.wood);
    s.cyl(m(0.08), m(0.25), 0, m(1.2), 0, S.metal, { seg: 10 });
    return s;
  });
  prop('prop.trafficlight', 'Traffic light', (u) => {
    const m = M(u), s = new Solid();
    s.cyl(m(0.06), m(3.0), 0, 0, 0, S.metal, { seg: 10 });
    s.box(-m(0.16), m(2.1), -m(0.12), m(0.16), m(3.0), m(0.12), S.dark);
    [S.relief, S.accent, S.plant].forEach((slot, i) => s.cyl(m(0.09), m(0.06), 0, m(2.85 - i * 0.3), m(0.14), slot, { axis: 'z', seg: 12 }));
    return s;
  });
  prop('prop.busstop', 'Bus shelter', (u) => {
    const m = M(u), s = new Solid();
    for (const x of [-1.1, 1.1]) s.box(m(x) - m(0.05), 0, -m(0.55), m(x) + m(0.05), m(2.3), -m(0.45), S.metal);
    s.box(-m(1.25), m(2.3), -m(0.7), m(1.25), m(2.42), m(0.6), S.metal);
    s.box(-m(1.05), m(0.2), -m(0.54), m(1.05), m(2.2), -m(0.5), S.water);
    s.box(-m(0.9), m(0.45), -m(0.45), m(0.9), m(0.5), -m(0.15), S.wood);
    s.box(m(0.9), 0, -m(0.45), m(1.0), m(1.9), -m(0.35), S.accent);
    return s;
  });
  prop('prop.bin', 'Litter bin', (u) => {
    const m = M(u), s = new Solid();
    s.cyl(m(0.25), m(0.85), 0, 0, 0, S.plant, { seg: 14, r2: m(0.28) });
    s.cyl(m(0.3), m(0.08), 0, m(0.84), 0, S.dark, { seg: 14 });
    return s;
  });
  prop('prop.hydrant', 'Fire hydrant', (u) => {
    const m = M(u), s = new Solid();
    s.cyl(m(0.14), m(0.6), 0, 0, 0, S.relief, { seg: 12 });
    s.cyl(m(0.16), m(0.08), 0, m(0.58), 0, S.relief, { seg: 12, r2: m(0.08) });
    s.cyl(m(0.05), m(0.42), 0, m(0.38), 0, S.relief, { axis: 'x', seg: 8 });
    return s;
  });
  prop('prop.bollard', 'Bollard', (u) => {
    const m = M(u), s = new Solid();
    s.cyl(m(0.1), m(0.9), 0, 0, 0, S.metal, { seg: 12 });
    s.cyl(m(0.11), m(0.06), 0, m(0.7), 0, S.accent, { seg: 12 });
    return s;
  });
  prop('prop.signal', 'Signal', (u) => {
    const m = M(u), s = new Solid();
    s.box(-m(0.3), 0, -m(0.3), m(0.3), m(0.15), m(0.3), S.stone);
    s.cyl(m(0.07), m(3.4), 0, m(0.14), 0, S.metal, { seg: 10 });
    s.box(-m(0.18), m(2.6), -m(0.1), m(0.18), m(3.4), m(0.14), S.dark);
    s.cyl(m(0.1), m(0.06), 0, m(3.2), m(0.16), S.relief, { axis: 'z', seg: 12 });
    s.cyl(m(0.1), m(0.06), 0, m(2.85), m(0.16), S.plant, { axis: 'z', seg: 12 });
    return s;
  });
  prop('prop.trolley', 'Luggage trolley', (u) => {
    const m = M(u), s = new Solid();
    s.box(-m(0.7), m(0.3), -m(0.35), m(0.7), m(0.36), m(0.35), S.wood);
    s.box(-m(0.75), m(0.36), -m(0.35), -m(0.69), m(1.1), m(0.35), S.metal);
    for (const x of [-0.5, 0.5]) s.cyl(m(0.15), m(0.76), m(x), m(0.15), 0, S.dark, { axis: 'z', seg: 12 });
    s.box(-m(0.55), m(0.36), -m(0.25), -m(0.05), m(0.7), m(0.2), S.accent);
    return s;
  });
  prop('prop.clock', 'Platform clock', (u) => {
    const m = M(u), s = new Solid();
    s.cyl(m(0.06), m(2.6), 0, 0, 0, S.metal, { seg: 10 });
    s.cyl(m(0.3), m(0.16), 0, m(2.9), 0, S.dark, { axis: 'z', seg: 20 });
    s.cyl(m(0.26), m(0.2), 0, m(2.9), 0, S.trim, { axis: 'z', seg: 20 });
    return s;
  });
  prop('prop.buffer', 'Buffer stop', (u) => {
    const m = M(u), s = new Solid();
    for (const z of [-0.75, 0.75]) {
      s.box(-m(0.1), 0, m(z) - m(0.08), m(0.9), m(0.3), m(z) + m(0.08), S.relief);
      s.cyl(m(0.18), m(0.35), -m(0.25), m(1.0), m(z), S.metal, { axis: 'x', seg: 12 });
    }
    s.box(-m(0.1), m(0.8), -m(1.0), m(0.15), m(1.2), m(1.0), S.relief);
    for (const z of [-0.75, 0.75]) s.extrude(new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(m(0.9), 0), new THREE.Vector2(0.01, m(1.0))]), m(z) - m(0.07), m(z) + m(0.07), S.relief);
    return s;
  });
  prop('prop.chhatri', 'Chhatri', (u) => {
    // A domed pavilion: a plinth, four pillars, a deep eave and a dome with a finial.
    const m = M(u), s = new Solid();
    s.box(-m(1.0), 0, -m(1.0), m(1.0), m(0.3), m(1.0), S.stone);
    for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) s.box(m(x * 0.8) - m(0.09), m(0.29), m(z * 0.8) - m(0.09), m(x * 0.8) + m(0.09), m(2.1), m(z * 0.8) + m(0.09), S.trim);
    s.box(-m(1.15), m(2.1), -m(1.15), m(1.15), m(2.25), m(1.15), S.trim);
    s.box(-m(0.9), m(2.24), -m(0.9), m(0.9), m(2.4), m(0.9), S.base);
    dome(s, m(0.85), m(2.39), S.base, 8);
    s.cyl(m(0.05), m(0.5), 0, m(3.2), 0, S.accent, { seg: 8 });
    return s;
  });
  prop('prop.pillar', 'Carved pillar', (u) => {
    const m = M(u), s = new Solid();
    s.box(-m(0.25), 0, -m(0.25), m(0.25), m(0.25), m(0.25), S.stone);
    const rings = [0.16, 0.2, 0.14, 0.19, 0.15, 0.18];
    let y = m(0.24);
    for (let i = 0; i < 12; i++) {
      const rr = rings[i % rings.length], h = m(0.18);
      s.cyl(m(rr), h + 0.02, 0, y, 0, S.stone, { seg: 8, r2: m(rings[(i + 1) % rings.length]) });
      y += h;
    }
    s.box(-m(0.4), y - 0.01, -m(0.15), m(0.4), y + m(0.15), m(0.15), S.stone);
    return s;
  });
  const added = ['prop.brazier', 'prop.column', 'prop.well', 'prop.trafficlight', 'prop.busstop', 'prop.bin', 'prop.hydrant', 'prop.bollard', 'prop.signal', 'prop.trolley', 'prop.clock', 'prop.buffer', 'prop.chhatri', 'prop.pillar'];
  api.PROPS_ALL.push(...added);
  // Every collection offers every prop (its own first).
  for (const c of api.COLLECTIONS) for (const id of added) if (!c.props.includes(id)) c.props.push(id);
  col('heritage').props.unshift('prop.chhatri', 'prop.pillar');
  col('town').props.splice(3, 0, 'prop.well');
  col('castle').props.splice(1, 0, 'prop.brazier', 'prop.column');

  // ------------------------------------------------------------ Dungeon
  floor('dungeon.floor-rubble', 'Rough stone', 'rubble', S.dark, S.stone);
  floor('dungeon.floor-flags', 'Dungeon flags', 'flags', S.dark, S.stone);
  floor('dungeon.floor-grate', 'Drain grate', 'grate', S.dark, S.metal);
  wall('dungeon.wall-rubble', 'Rubble wall', { surface: 'rubble', relief: S.stone });
  wall('dungeon.wall-cell', 'Cell door', { surface: 'rubble', opening: 'cell', relief: S.stone });
  wall('dungeon.wall-niche', 'Torch niche', { surface: 'rubble', opening: 'niche', relief: S.stone });
  wall('dungeon.wall-arch', 'Round archway', { surface: 'blocks', opening: 'arch', relief: S.stone });
  wall('dungeon.wall-slit', 'Air slit', { surface: 'rubble', opening: 'slit', relief: S.stone });
  wall('dungeon.wall-door', 'Iron-bound door', { surface: 'blocks', opening: 'steeldoor', relief: S.stone });
  collection({
    id: 'dungeon', name: 'Dungeon', blurb: 'Rough stone vaults: cell doors, torch niches, drains and round arches.',
    colors: ['#6e6a62', '#857f75', '#55524c', '#5e4630', '#4a4d52', '#4f6b3a', '#35607a', '#26241f', '#77736a', '#d9822b'],
    floors: ['dungeon.floor-rubble', 'dungeon.floor-flags', 'dungeon.floor-grate'],
    walls: ['dungeon.wall-rubble', 'dungeon.wall-cell', 'dungeon.wall-niche', 'dungeon.wall-arch', 'dungeon.wall-slit', 'dungeon.wall-door'],
    props: ['prop.brazier', 'prop.torch', 'prop.chest', 'prop.barrel', 'prop.column', 'prop.well'],
    roofs: ['roof.flat', 'kit.stairwell', 'kit.railing', 'kit.parapet'],
    roles: { floor: 'dungeon.floor-rubble', floor2: 'dungeon.floor-flags', wall: 'dungeon.wall-rubble', window: 'dungeon.wall-niche', door: 'dungeon.wall-cell', arch: 'dungeon.wall-arch', props: ['prop.brazier', 'prop.chest', 'prop.barrel'], roof: 'roof.flat' },
  });

  // ------------------------------------------------------------ City
  floor('city.floor-pavement', 'Pavement', 'bigtiles', S.dark, S.stone);
  floor('city.floor-road', 'Road', 'road', S.dark, S.dark);
  floor('city.floor-crossing', 'Zebra crossing', 'zebra', S.dark, S.dark);
  floor('city.floor-plaza', 'Plaza tiles', 'tiles', S.dark, S.relief);
  wall('city.wall-render', 'Rendered wall', { surface: 'render' });
  wall('city.wall-window', 'Flat window', { surface: 'render', opening: 'window' });
  wall('city.wall-balcony', 'Balcony', { surface: 'render', opening: 'door', balcony: 'rail' });
  wall('city.wall-glass', 'Glass front', { surface: 'plain', opening: 'curtain' });
  wall('city.wall-shop', 'Shop with awning', { surface: 'render', opening: 'shop', awning: true });
  wall('city.wall-garage', 'Garage door', { surface: 'render', opening: 'shutter', relief: S.stone });
  collection({
    id: 'city', name: 'City', blurb: 'Streets and blocks of flats: roads, crossings, glass fronts, balconies and shops.',
    colors: ['#d9d4cb', '#c4473a', '#f2f2f2', '#7d5a3c', '#8a939c', '#4f9a4a', '#6fb3d9', '#3a3d42', '#a8a49c', '#e0a526'],
    floors: ['city.floor-pavement', 'city.floor-road', 'city.floor-crossing', 'city.floor-plaza'],
    walls: ['city.wall-render', 'city.wall-window', 'city.wall-balcony', 'city.wall-glass', 'city.wall-shop', 'city.wall-garage'],
    props: ['prop.trafficlight', 'prop.busstop', 'prop.bin', 'prop.hydrant', 'prop.bollard', 'prop.lamp', 'prop.bench', 'prop.tree'],
    roofs: ['roof.flat', 'roof.slope-sheet', 'kit.stairwell', 'kit.railing', 'kit.parapet'],
    roles: { floor: 'city.floor-pavement', floor2: 'city.floor-plaza', wall: 'city.wall-render', window: 'city.wall-window', door: 'city.wall-shop', arch: 'city.wall-glass', props: ['prop.busstop', 'prop.bin', 'prop.trafficlight'], roof: 'roof.flat' },
  });

  // ------------------------------------------------------------ Railway
  floor('railway.floor-platform', 'Platform edge', 'platform', S.dark, S.relief);
  floor('railway.floor-track', 'Track', 'track', S.dark, S.stone);
  floor('railway.floor-ballast', 'Ballast', 'gravel', S.dark, S.stone);
  floor('railway.floor-boards', 'Station boards', 'planks', S.dark, S.wood);
  wall('railway.wall-brick', 'Station brick', { surface: 'brick' });
  wall('railway.wall-window', 'Station window', { surface: 'brick', opening: 'archwindow' });
  wall('railway.wall-ticket', 'Ticket window', { surface: 'brick', opening: 'counter' });
  wall('railway.wall-door', 'Station door', { surface: 'brick', opening: 'door' });
  wall('railway.wall-arch', 'Archway', { surface: 'brick', opening: 'arch' });
  collection({
    id: 'railway', name: 'Railway', blurb: 'Stations and lines: track, platforms with a safety line, ticket windows, signals and clocks.',
    colors: ['#b9ad98', '#9c4a34', '#efe6d2', '#6b4a2b', '#5d646b', '#4f8a3a', '#4a8fc0', '#2e2b27', '#8c867c', '#e8c22a'],
    floors: ['railway.floor-platform', 'railway.floor-track', 'railway.floor-ballast', 'railway.floor-boards'],
    walls: ['railway.wall-brick', 'railway.wall-window', 'railway.wall-ticket', 'railway.wall-door', 'railway.wall-arch', 'nature.wall-picket'],
    props: ['prop.signal', 'prop.clock', 'prop.trolley', 'prop.buffer', 'prop.bench', 'prop.lamp'],
    roofs: ['roof.slope-slate', 'roof.gable-slate', 'roof.slope-sheet', 'roof.flat', 'kit.stairwell', 'kit.railing', 'kit.parapet'],
    roles: { floor: 'railway.floor-platform', floor2: 'railway.floor-boards', wall: 'railway.wall-brick', window: 'railway.wall-window', door: 'railway.wall-door', arch: 'railway.wall-ticket', props: ['prop.bench', 'prop.clock', 'prop.trolley'], roof: 'roof.slope-slate' },
  });

  // Roofs the first collections' templates use.
  col('town').roles.roof = 'roof.slope-tiles';
  col('heritage').roles.roof = 'roof.flat';
  col('industrial').roles.roof = 'roof.slope-sheet';
  col('scifi').roles.roof = 'roof.flat';
  col('castle').roles.roof = 'roof.slope-slate';
  col('bunker').roles.roof = 'roof.flat';
  col('nature').roles.roof = 'roof.slope-thatch';
}
