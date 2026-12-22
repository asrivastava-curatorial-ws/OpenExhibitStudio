import { beforeAll, describe, expect, test } from 'vitest';
import { join } from 'node:path';
import { initKernel, buildPart, exportStep, projectView, STD_FRAMES } from '../../src/mech/kernel';
import { paramValues, length, evaluate } from '../../src/mech/expr';
import { gearOutline } from '../../src/mech/standard';
import { newPart, type MechPart, type SkGeom, type SkCons, type Feature } from '../../src/shared/mech';

const NM = join(__dirname, '../../node_modules');
beforeAll(async () => {
  await initKernel({ occtWasm: join(NM, 'replicad-opencascadejs/dist/replicad_single.wasm'), gcsWasm: join(NM, '@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm') });
}, 60000);

const P = (id: string, x: number, y: number): SkGeom => ({ id, type: 'point', x, y });
const Ln = (id: string, a: string, b: string): SkGeom => ({ id, type: 'line', a, b });
/** A rectangle w×h from the origin, held by constraints, and a circle (diameter d) at cx, cy. */
function plateSketch(id: string, w: string, h: string, d: string, cx: number, cy: number): Feature {
  const geom: SkGeom[] = [P('p1', 0, 0), P('p2', 50, 3), P('p3', 52, 33), P('p4', -1, 28), Ln('l1', 'p1', 'p2'), Ln('l2', 'p2', 'p3'), Ln('l3', 'p3', 'p4'), Ln('l4', 'p4', 'p1'), P('c', cx + 1, cy - 1), { id: 'k', type: 'circle', c: 'c', r: 4 }];
  const cons: SkCons[] = [
    { id: 'h1', type: 'horizontal', refs: ['l1'] }, { id: 'h2', type: 'horizontal', refs: ['l3'] }, { id: 'v1', type: 'vertical', refs: ['l2'] }, { id: 'v2', type: 'vertical', refs: ['l4'] },
    { id: 'o', type: 'coincident', refs: ['p1', 'O'] }, { id: 'dw', type: 'distance', refs: ['l1'], value: w }, { id: 'dh', type: 'distance', refs: ['l2'], value: h },
    { id: 'dd', type: 'diameter', refs: ['k'], value: d }, { id: 'cx', type: 'hdistance', refs: ['O', 'c'], value: String(cx) }, { id: 'cy', type: 'vdistance', refs: ['O', 'c'], value: String(cy) },
  ];
  return { id, name: 'Plate sketch', type: 'sketch', plane: { kind: 'std', name: 'XY' }, geom, cons };
}

function plate(): MechPart {
  const p = newPart('Plate');
  p.params = [{ name: 'w', expr: '60 mm' }, { name: 'thick', expr: '8' }];
  p.features = [
    plateSketch('S1', 'w', '40', '10', 30, 20),
    { id: 'E1', name: 'Extrude', type: 'extrude', sketch: 'S1', extent: { kind: 'distance', value: 'thick' }, op: 'new' },
  ];
  return p;
}

describe('expressions', () => {
  test('units, kinds and parameters', () => {
    const { vars, errors } = paramValues([{ name: 'a', expr: '2 in' }, { name: 'b', expr: 'a / 2 + 3' }, { name: 'n', expr: '4' }, { name: 'bad', expr: 'bad + 1' }], 'mm');
    expect(vars.a.v).toBeCloseTo(50.8);
    expect(vars.b.v).toBeCloseTo(28.4); // 25.4 + 3 mm
    expect(errors.bad).toBeTruthy();
    expect(length('n * 2', vars, 'in')).toBeCloseTo(8 * 25.4); // bare numbers are the document's unit
    expect(evaluate('atan(1)', {}, 'mm')).toMatchObject({ v: 45, ang: true });
    expect(() => evaluate('3 mm + 2 deg', {}, 'mm')).toThrow();
  });
});

describe('parts', () => {
  test('a plate with a hole: sketch solved, extruded, measured', async () => {
    const { result } = await buildPart(plate());
    expect(result.errors).toEqual({});
    const sk = result.sketches[0];
    expect(sk.solved.ok).toBe(true);
    expect(sk.solved.dof).toBe(0);
    expect(sk.regions).toHaveLength(2);
    expect(result.volume).toBeCloseTo(60 * 40 * 8 - Math.PI * 25 * 8, 0);
    expect(result.mass).toBeCloseTo(result.volume * 1e-9 * 2700, 6);
    expect(result.com[0]).toBeGreaterThan(29.9);
    const b = result.bodies[0];
    expect(b.faces.length).toBeGreaterThanOrEqual(7);
    expect(b.faceGroups.every((g) => g.face >= 0)).toBe(true);
    expect(b.edgeGroups.every((g) => g.edge >= 0)).toBe(true);
  });

  test('fillet, chamfer, hole on a face, circular pattern, then the width changed', async () => {
    const p = plate();
    p.features.push(
      { id: 'F1', name: 'Fillet', type: 'fillet', radius: '5', edges: [[0, 0], [60, 0], [60, 40], [0, 40]].map(([x, y]) => ({ at: [x, y, 4] as [number, number, number], rel: [x / 60, y / 40, 0.5] as [number, number, number], dir: [0, 0, 1] as [number, number, number], kind: 'LINE' })) },
      { id: 'S2', name: 'Holes', type: 'sketch', plane: { kind: 'face', face: { at: [30, 20, 8], dir: [0, 0, 1] } }, geom: [P('h', 45, 20)], cons: [] },
      { id: 'H1', name: 'Hole', type: 'hole', sketch: 'S2', diameter: '4', depth: 'through', kind: 'simple' },
      { id: 'PT', name: 'Pattern', type: 'pattern', kind: 'circular', features: ['H1'], count: '4', axis: 'Z', angle: '360' },
    );
    const base = 60 * 40 * 8 - Math.PI * 25 * 8 - 4 * (25 - (Math.PI * 25) / 4) * 8;
    const { result } = await buildPart(p);
    expect(result.errors).toEqual({});
    // The pattern turns about the world's Z axis (through the plate's corner): 3 of the 4 holes miss the plate.
    expect(result.volume).toBeCloseTo(base - Math.PI * 4 * 8, 0);
    p.params[0].expr = '70 mm';
    const again = await buildPart(p);
    expect(again.result.errors.F1).toBeFalsy();
    expect(again.result.bbox![1][0]).toBeCloseTo(70, 3);
  });

  test('revolve, a sweep, a loft and standard parts', async () => {
    const p = newPart('Turned');
    const rect: SkGeom[] = [P('a', 10, 0), P('b', 20, 0), P('c', 20, 30), P('d', 10, 30), Ln('1', 'a', 'b'), Ln('2', 'b', 'c'), Ln('3', 'c', 'd'), Ln('4', 'd', 'a')];
    p.features = [
      { id: 'S', name: 'Profile', type: 'sketch', plane: { kind: 'std', name: 'XZ' }, geom: rect, cons: [] },
      { id: 'R', name: 'Revolve', type: 'revolve', sketch: 'S', axis: 'Y', angle: '360', op: 'new' },
    ];
    let { result } = await buildPart(p);
    expect(result.errors).toEqual({});
    expect(result.volume).toBeCloseTo(Math.PI * (400 - 100) * 30, -1);

    const sw = newPart('Swept');
    sw.features = [
      { id: 'PS', name: 'Path', type: 'sketch', plane: { kind: 'std', name: 'XZ' }, geom: [P('a', 0, 0), P('b', 0, 40), Ln('l', 'a', 'b')], cons: [] },
      { id: 'CS', name: 'Circle', type: 'sketch', plane: { kind: 'std', name: 'XY' }, geom: [P('c', 0, 0), { id: 'k', type: 'circle', c: 'c', r: 3 }], cons: [] },
      { id: 'SW', name: 'Sweep', type: 'sweep', sketch: 'CS', path: 'PS', op: 'new' },
      { id: 'TS', name: 'Top', type: 'sketch', plane: { kind: 'std', name: 'XY', offset: '60' }, geom: [P('c', 0, 0), { id: 'k', type: 'circle', c: 'c', r: 6 }], cons: [] },
      { id: 'LO', name: 'Loft', type: 'loft', sketches: ['CS', 'TS'], op: 'new' },
    ];
    result = (await buildPart(sw)).result;
    expect(result.errors).toEqual({});
    expect(result.bodies).toHaveLength(2);
    expect(result.bodies[0].volume).toBeCloseTo(Math.PI * 9 * 40, -1);
    expect(result.bodies[1].volume).toBeCloseTo((Math.PI * 60 * (9 + 18 + 36)) / 3, -1);

    const gear = newPart('Gear');
    gear.features = [{ id: 'G', name: 'Gear', type: 'standard', part: 'gear', params: { module: '2', teeth: '20', thickness: '8', bore: '6' }, plane: { kind: 'std', name: 'XY' }, at: ['0', '0'], op: 'new' }];
    result = (await buildPart(gear)).result;
    expect(result.errors).toEqual({});
    // Between the root and the tip circles.
    expect(result.volume).toBeGreaterThan(Math.PI * (17.5 ** 2 - 9) * 8);
    expect(result.volume).toBeLessThan(Math.PI * (22 ** 2 - 9) * 8);
    expect(gearOutline(2, 20).length).toBeGreaterThan(20 * 6);
  });

  test('STEP out and back in, views for drawings, and errors reported per feature', async () => {
    const built = await buildPart(plate());
    const step = exportStep(built.shapes, ['Plate']);
    const bytes = new Uint8Array(await step.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 20))).toContain('ISO-10303');
    const imp = newPart('Imported');
    imp.features = [{ id: 'I', name: 'Import', type: 'import', asset: 'A1', op: 'new' }];
    const back = await buildPart(imp, { assets: async () => bytes.buffer });
    expect(back.result.errors).toEqual({});
    expect(back.result.volume).toBeCloseTo(built.result.volume, 0);
    const v = projectView(built.shapes, 'top');
    expect(v.visible.length).toBeGreaterThanOrEqual(2); // the outline and the hole
    const bad = plate();
    bad.features.push({ id: 'F', name: 'Fillet', type: 'fillet', radius: '50', edges: [{ at: [0, 20, 8], dir: [0, 1, 0] }] });
    const r = await buildPart(bad);
    expect(r.result.errors.F).toMatch(/fillet/i);
    expect(r.result.bodies).toHaveLength(1);
    expect(STD_FRAMES.XZ.y).toEqual([0, 0, 1]);
  });
});

import { solveAssembly, jointValues, urdf } from '../../src/mech/assembly';
import { newAssembly } from '../../src/shared/mech';
import * as THREE from 'three';

describe('draft', () => {
  test('a draft angle narrows the sides away from the sketch; negative widens', async () => {
    const tapered = (deg: string, flip = false) => {
      const p = newPart('Block');
      const geom: SkGeom[] = [P('a', 0, 0), P('b', 40, 0), P('c', 40, 30), P('d', 0, 30), Ln('l1', 'a', 'b'), Ln('l2', 'b', 'c'), Ln('l3', 'c', 'd'), Ln('l4', 'd', 'a')];
      p.features = [
        { id: 'S', name: 'Sketch', type: 'sketch', plane: { kind: 'std', name: 'XY' }, geom, cons: [] },
        { id: 'E', name: 'Extrude', type: 'extrude', sketch: 'S', extent: { kind: 'distance', value: '20' }, op: 'new', taper: deg, ...(flip ? { flip: true } : {}) },
      ];
      return buildPart(p, { mesh: false });
    };
    const inward = (await tapered('10')).result, outward = (await tapered('-10')).result, down = (await tapered('10', true)).result;
    expect(JSON.stringify(inward.errors)).toBe("{}");
    const t = 20 * Math.tan((10 * Math.PI) / 180);
    // A prismatoid: the base 40 × 30 at the sketch, every side in by t at the top (h/6 · (base + 4 · middle + top)).
    const frustum = (a: number, b: number) => (20 / 6) * (a * b + 4 * (a - t) * (b - t) + (a - 2 * t) * (b - 2 * t));
    expect(inward.volume).toBeCloseTo(frustum(40, 30), 0);
    expect(inward.bbox![1][2]).toBeCloseTo(20, 6);
    expect(outward.bbox![1][0] - outward.bbox![0][0]).toBeCloseTo(40 + 2 * t, 3);
    // The other way (downwards from the sketch) also narrows away from it.
    expect(down.bbox![0][2]).toBeCloseTo(-20, 6);
    expect(down.volume).toBeCloseTo(frustum(40, 30), 0);
  });
});

describe('assemblies', () => {
  test('a wheel on a revolute joint turns; a linked gear follows by its ratio; a slider slides', () => {
    const a = newAssembly('Mechanism');
    a.components = [
      { id: 'base', name: 'Base', part: 'P1', place: [0, 0, 0, 0, 0, 0], grounded: true },
      { id: 'wheel', name: 'Wheel', part: 'P2', place: [0, 0, 0, 0, 0, 0] },
      { id: 'gear', name: 'Gear', part: 'P2', place: [0, 0, 0, 0, 0, 0] },
      { id: 'slide', name: 'Slide', part: 'P3', place: [0, 0, 0, 0, 0, 0] },
    ];
    // The wheel's hole centre (0,0,0, axis −Z, its bottom face) onto the base's pin top (10,0,5, axis +Z).
    a.joints = [
      { id: 'J1', name: 'Axle', kind: 'revolute', parent: 'base', child: 'wheel', a: { at: [10, 0, 5], z: [0, 0, 1], x: [1, 0, 0] }, b: { at: [0, 0, 0], z: [0, 0, -1], x: [1, 0, 0] }, value: 90 },
      { id: 'J2', name: 'Gear axle', kind: 'revolute', parent: 'base', child: 'gear', a: { at: [40, 0, 5], z: [0, 0, 1], x: [1, 0, 0] }, b: { at: [0, 0, 0], z: [0, 0, -1], x: [1, 0, 0] }, value: 0, link: { joint: 'J1', ratio: -0.5 } },
      { id: 'J3', name: 'Rail', kind: 'slider', parent: 'base', child: 'slide', a: { at: [0, 20, 0], z: [1, 0, 0], x: [0, 1, 0] }, b: { at: [0, 0, 0], z: [-1, 0, 0], x: [0, 1, 0] }, value: 25, min: 0, max: 20 },
    ];
    const s = solveAssembly(a);
    const w = s.matrices.get('wheel')!;
    // The wheel's origin is on the pin top; its x axis turned by 90° (and flipped over, faces meeting).
    expect(new THREE.Vector3(0, 0, 0).applyMatrix4(w).toArray().map((v) => +v.toFixed(6))).toEqual([10, 0, 5]);
    const x = new THREE.Vector3(1, 0, 0).applyMatrix4(w).sub(new THREE.Vector3(10, 0, 5));
    expect(Math.abs(x.y)).toBeCloseTo(1, 6);
    expect(jointValues(a).get('J2')![0]).toBe(-45);
    // Clamped to its limit (20) along +X.
    expect(new THREE.Vector3(0, 0, 0).applyMatrix4(s.matrices.get('slide')!).toArray().map((v) => +v.toFixed(6))).toEqual([20, 20, 0]);
    const u = urdf(a, new Map([['P1', 'Base'], ['P2', 'Wheel'], ['P3', 'Slide']]), new Map());
    expect(u).toContain('<joint name="Axle" type="continuous">');
    expect(u).toContain('<joint name="Rail" type="prismatic">');
  });

  const up = (x: number, y = 0) => ({ at: [x, y, 0] as [number, number, number], z: [0, 0, 1] as [number, number, number], x: [1, 0, 0] as [number, number, number] });
  const down = (x: number, y = 0) => ({ at: [x, y, 0] as [number, number, number], z: [0, 0, -1] as [number, number, number], x: [1, 0, 0] as [number, number, number] });
  const pt = (m: THREE.Matrix4, x: number, y = 0) => new THREE.Vector3(x, y, 0).applyMatrix4(m);

  test('a four-bar linkage closes its loop at every crank angle and stays on its branch', () => {
    // Ground pivots 60 apart, crank 20, coupler 60, rocker 50 (a crank and rocker).
    const a = newAssembly('Four-bar');
    a.components = ['ground', 'crank', 'coupler', 'rocker'].map((id) => ({ id, name: id, part: 'P', place: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number], grounded: id === 'ground' }));
    a.joints = [
      { id: 'J1', name: 'Crank', kind: 'revolute', parent: 'ground', child: 'crank', a: up(0), b: down(0), value: 0 },
      { id: 'J2', name: 'Crank pin', kind: 'revolute', parent: 'crank', child: 'coupler', a: up(20), b: down(0), value: 50, solved: true },
      { id: 'J3', name: 'Rocker', kind: 'revolute', parent: 'ground', child: 'rocker', a: up(60), b: down(0), value: 90, solved: true },
      { id: 'J4', name: 'Rocker pin', kind: 'revolute', parent: 'coupler', child: 'rocker', a: up(60), b: down(50), value: 0 },
    ];
    let guess: Record<string, number> = {};
    const angles: number[] = [];
    for (let th = 0; th <= 360; th += 15) {
      const s = solveAssembly(a, { J1: th }, guess);
      guess = s.values;
      expect(s.open).toEqual([]);
      const A = pt(s.matrices.get('crank')!, 20), B = pt(s.matrices.get('rocker')!, 50), Bc = pt(s.matrices.get('coupler')!, 60);
      expect(B.distanceTo(Bc)).toBeLessThan(1e-3);
      expect(A.distanceTo(B)).toBeCloseTo(60, 3);
      expect(B.distanceTo(new THREE.Vector3(60, 0, 0))).toBeCloseTo(50, 3);
      // The analytic rocker position (the upper branch, where it started).
      const ax = 20 * Math.cos(th * Math.PI / 180), ay = 20 * Math.sin(th * Math.PI / 180);
      const dx = 60 - ax, dy = -ay, d = Math.hypot(dx, dy), k = (60 * 60 - 50 * 50 + d * d) / (2 * d), h = Math.sqrt(60 * 60 - k * k);
      const bx = ax + (k * dx) / d - (h * dy) / d, by = ay + (k * dy) / d + (h * dx) / d;
      expect(B.x).toBeCloseTo(bx, 2);
      expect(B.y).toBeCloseTo(by, 2);
      angles.push(Math.atan2(B.y, B.x - 60) * 180 / Math.PI);
    }
    // The rocker rocks between its two dead points (crank and coupler in line: 87.1° and 138.6°), never round.
    expect(Math.min(...angles)).toBeGreaterThan(87);
    expect(Math.max(...angles)).toBeLessThan(138.6);
    expect(Math.max(...angles) - Math.min(...angles)).toBeGreaterThan(50);
    // In a motion study only the crank is driven; the rest follows.
    const m = assemblyMotion(a, 4, 49);
    const last = new THREE.Matrix4().fromArray(m.matrices.get('rocker')![48]), first = new THREE.Matrix4().fromArray(m.matrices.get('rocker')![0]);
    expect(pt(last, 50).distanceTo(pt(first, 50))).toBeLessThan(1e-2);
  });

  test('a crank and slider: the piston follows the crank; an impossible loop is reported open', () => {
    const a = newAssembly('Crank and slider');
    a.components = ['ground', 'crank', 'rod', 'piston'].map((id) => ({ id, name: id, part: 'P', place: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number], grounded: id === 'ground' }));
    a.joints = [
      { id: 'J1', name: 'Crank', kind: 'revolute', parent: 'ground', child: 'crank', a: up(0), b: down(0), value: 0 },
      { id: 'J2', name: 'Crank pin', kind: 'revolute', parent: 'crank', child: 'rod', a: up(15), b: down(0), value: 0, solved: true },
      { id: 'J3', name: 'Cylinder', kind: 'slider', parent: 'ground', child: 'piston', a: { at: [0, 0, 0], z: [1, 0, 0], x: [0, 1, 0] }, b: { at: [0, 0, 0], z: [-1, 0, 0], x: [0, 1, 0] }, value: 65, solved: true },
      { id: 'J4', name: 'Gudgeon pin', kind: 'revolute', parent: 'rod', child: 'piston', a: up(50), b: down(0), value: 0 },
    ];
    let guess: Record<string, number> = {};
    for (let th = 0; th <= 360; th += 30) {
      const s = solveAssembly(a, { J1: th }, guess);
      guess = s.values;
      expect(s.open).toEqual([]);
      const r = th * Math.PI / 180;
      expect(s.values.J3).toBeCloseTo(15 * Math.cos(r) + Math.sqrt(50 * 50 - (15 * Math.sin(r)) ** 2), 3);
      expect(pt(s.matrices.get('piston')!, 0).y).toBeCloseTo(0, 6);
    }
    // A rod too short to reach the cylinder's line from the crank's top: the loop stays open.
    const short = { ...a, joints: a.joints.map((j) => (j.id === 'J4' ? { ...j, a: up(5) } : j)) };
    expect(solveAssembly(short, { J1: 90 }).open).toEqual(['J4']);
  });
});

import { toGlb } from '../../src/mech/glb';
import { assemblyMotion } from '../../src/mech/assembly';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

describe('GLB out', () => {
  test('a gear pair turning: meshes, nodes and the motion as an animation that three.js reads', async () => {
    const gear = (id: string, teeth: string): MechPart => ({ ...newPart(id), id, features: [{ id: 'G', name: 'Gear', type: 'standard', part: 'gear', params: { module: '2', teeth, thickness: '6', bore: '5' }, plane: { kind: 'std', name: 'XY' }, at: ['0', '0'], op: 'new' }] });
    const g1 = gear('G20', '20'), g2 = gear('G40', '40');
    const r1 = (await buildPart(g1)).result, r2 = (await buildPart(g2)).result;
    const a = newAssembly('Gears');
    a.components = [
      { id: 'base', name: 'Frame', part: 'G20', place: [0, 0, -20, 0, 0, 0], grounded: true, hidden: true },
      { id: 'small', name: 'Small gear', part: 'G20', place: [0, 0, 0, 0, 0, 0] },
      { id: 'big', name: 'Big gear', part: 'G40', place: [0, 0, 0, 0, 0, 0] },
    ];
    a.joints = [
      { id: 'J1', name: 'Small axle', kind: 'revolute', parent: 'base', child: 'small', a: { at: [0, 0, 20], z: [0, 0, 1], x: [1, 0, 0] }, b: { at: [0, 0, 0], z: [0, 0, 1], x: [1, 0, 0] }, value: 0, flip: true },
      { id: 'J2', name: 'Big axle', kind: 'revolute', parent: 'base', child: 'big', a: { at: [60, 0, 20], z: [0, 0, 1], x: [1, 0, 0] }, b: { at: [0, 0, 0], z: [0, 0, 1], x: [1, 0, 0] }, value: 0, flip: true, link: { joint: 'J1', ratio: -0.5 } },
    ];
    const m = assemblyMotion(a, 4, 9);
    // Halfway, the small gear has turned 180° and the big one −90°.
    const bigHalf = m.matrices.get('big')![4];
    expect([bigHalf[0], bigHalf[1]].map((v) => +v.toFixed(6))).toEqual([0, -1]);
    const glb = toGlb([{ name: 'Gear 20', color: '#c9a54a', metal: true, bodies: r1.bodies }, { name: 'Gear 40', color: '#a8adb4', bodies: r2.bodies }],
      [{ name: 'Small gear', mesh: 0, matrix: m.matrices.get('small')![0] }, { name: 'Big gear', mesh: 1, matrix: m.matrices.get('big')![0] }],
      [{ name: 'Motion', times: m.times, tracks: [{ node: 0, matrices: m.matrices.get('small')! }, { node: 1, matrices: m.matrices.get('big')! }] }], 'Gears');
    const gltf = await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer, '');
    expect(gltf.animations[0].name).toBe('Motion');
    expect(gltf.animations[0].tracks).toHaveLength(4);
    const names: string[] = [];
    gltf.scene.traverse((o) => names.push(o.name));
    // (three.js puts _ for spaces in names.)
    expect(names).toEqual(expect.arrayContaining(['Gears', 'Small_gear', 'Big_gear']));
    const big = gltf.scene.getObjectByName('Big_gear')!;
    // 60 mm along X, in metres.
    expect(big.position.x).toBeCloseTo(0.06, 6);
  });
});
