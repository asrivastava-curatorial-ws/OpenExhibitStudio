import { beforeAll, describe, expect, test } from 'vitest';
import { join } from 'node:path';
import { loadSolver, solve, regions, YAXIS } from '../../src/mech/sketch';
import { filletCorner, trimAt, mirrorGeom, offsetGeom } from '../../src/mech/sketch-edit';
import type { SkCons, SkGeom } from '../../src/shared/mech';

let n = 0;
const id = (p: string) => `${p}${++n}`;
const P = (i: string, x: number, y: number): SkGeom => ({ id: i, type: 'point', x, y });
const L = (i: string, a: string, b: string): SkGeom => ({ id: i, type: 'line', a, b });
/** A rectangle 40 × 20, counter-clockwise, fully constrained. */
function rect(): { geom: SkGeom[]; cons: SkCons[] } {
  return {
    geom: [P('a', 0, 0), P('b', 40, 0), P('c', 40, 20), P('d', 0, 20), L('l1', 'a', 'b'), L('l2', 'b', 'c'), L('l3', 'c', 'd'), L('l4', 'd', 'a')],
    cons: [
      { id: 'h1', type: 'horizontal', refs: ['l1'] }, { id: 'h2', type: 'horizontal', refs: ['l3'] }, { id: 'v1', type: 'vertical', refs: ['l2'] }, { id: 'v2', type: 'vertical', refs: ['l4'] },
      { id: 'o', type: 'coincident', refs: ['a', 'O'] }, { id: 'w', type: 'distance', refs: ['l1'], value: '40' }, { id: 'h', type: 'distance', refs: ['l2'], value: '20' },
    ],
  };
}
const values = (cons: SkCons[]) => Object.fromEntries(cons.filter((c) => c.value !== undefined).map((c) => [c.id, Number(c.value)]));
const pt = (g: SkGeom[], i: string) => { const q = g.find((x) => x.id === i) as Extract<SkGeom, { type: 'point' }>; return [+q.x.toFixed(6), +q.y.toFixed(6)]; };

beforeAll(async () => {
  await loadSolver(join(process.cwd(), 'node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm'));
});

describe('sketch editing', () => {
  test('fillet a corner: an arc tangent to both lines, the corner kept as a virtual sharp, still fully constrained', () => {
    const r = rect();
    const e = filletCorner(r.geom, r.cons, 'c', 5, id);
    if (typeof e === 'string') throw new Error(e);
    expect(e.geom.find((q) => q.id === 'c')).toMatchObject({ type: 'point', construction: true });
    expect(e.cons.find((c) => c.id === 'h')!.refs).toEqual(['b', 'c']);
    const arc = e.geom.find((q) => q.type === 'arc') as Extract<SkGeom, { type: 'arc' }>;
    expect(pt(e.geom, arc.c)).toEqual([35, 15]);
    const s = solve(e.geom, e.cons, values(e.cons));
    expect(s.ok).toBe(true);
    expect(s.dof).toBe(0);
    // The plate's area loses the corner outside the quarter circle: 25 − π·25/4.
    // (Areas come from arcs cut into short pieces: close, not exact.)
    expect(regions(s.geom)[0].area).toBeCloseTo(800 - (25 - (Math.PI * 25) / 4), 1);
    // Changing the width keeps the fillet on the corner.
    const wider = e.cons.map((c) => (c.id === 'w' ? { ...c, value: '60' } : c));
    const s2 = solve(e.geom, wider, values(wider));
    const arc2 = s2.geom.find((q) => q.type === 'arc') as Extract<SkGeom, { type: 'arc' }>;
    expect(pt(s2.geom, arc2.c)).toEqual([55, 15]);
    expect(filletCorner(r.geom, r.cons, 'c', 25, id)).toMatch(/too big/);
  });

  test('trim: the piece between crossings goes; circles become arcs', () => {
    // A horizontal line crossed by a vertical one; trim its right part.
    const g: SkGeom[] = [P('p1', 0, 0), P('p2', 20, 0), P('p3', 10, -10), P('p4', 10, 10), L('h', 'p1', 'p2'), L('v', 'p3', 'p4')];
    const e = trimAt(g, [], 'h', [15, 0], id);
    if (typeof e === 'string') throw new Error(e);
    const h = e.geom.find((q) => q.id === 'h') as Extract<SkGeom, { type: 'line' }>;
    expect(pt(e.geom, h.a)).toEqual([0, 0]);
    expect(pt(e.geom, h.b)).toEqual([10, 0]);
    expect(e.geom.some((q) => q.id === 'p2')).toBe(false);
    expect(e.cons.some((c) => c.type === 'pointOn' && c.refs[1] === 'v')).toBe(true);
    // The middle of a line between two crossings: two lines.
    const g2: SkGeom[] = [...g, P('p5', 15, -10), P('p6', 15, 10), L('v2', 'p5', 'p6')];
    const e2 = trimAt(g2, [{ id: 'hh', type: 'horizontal', refs: ['h'] }], 'h', [12, 0], id);
    if (typeof e2 === 'string') throw new Error(e2);
    expect(e2.geom.filter((q) => q.type === 'line').length).toBe(4);
    expect(e2.cons.filter((c) => c.type === 'horizontal').length).toBe(2);
    // A circle crossed by a line through its centre: trimming the top leaves the bottom half.
    const g3: SkGeom[] = [P('c0', 0, 0), { id: 'k', type: 'circle', c: 'c0', r: 10 }, P('q1', -20, 0), P('q2', 20, 0), L('m', 'q1', 'q2')];
    const e3 = trimAt(g3, [], 'k', [0, 10], id);
    if (typeof e3 === 'string') throw new Error(e3);
    const arc = e3.geom.find((q) => q.id === 'k') as Extract<SkGeom, { type: 'arc' }>;
    expect(arc.type).toBe('arc');
    expect(pt(e3.geom, arc.a)).toEqual([-10, 0]);
    expect(pt(e3.geom, arc.b)).toEqual([10, 0]);
    // A curve that crosses nothing is deleted.
    const e4 = trimAt([P('z1', 0, 50), P('z2', 5, 50), L('z', 'z1', 'z2')], [], 'z', [2, 50], id);
    expect(typeof e4 !== 'string' && e4.geom.length).toBe(0);
  });

  test('mirror about the vertical axis: tied by symmetry, arcs turned round', () => {
    const g: SkGeom[] = [P('a', 5, 0), P('b', 10, 10), L('l', 'a', 'b'), P('c', 20, 0), P('s', 25, 0), P('t', 15, 0), { id: 'arc', type: 'arc', c: 'c', a: 's', b: 't', r: 5 }];
    const e = mirrorGeom(g, [], ['l', 'arc'], YAXIS, id);
    if (typeof e === 'string') throw new Error(e);
    const lines = e.geom.filter((q) => q.type === 'line') as Extract<SkGeom, { type: 'line' }>[];
    expect(lines.length).toBe(2);
    expect(pt(e.geom, lines[1].a)).toEqual([-5, 0]);
    expect(pt(e.geom, lines[1].b)).toEqual([-10, 10]);
    const arc2 = e.geom.filter((q) => q.type === 'arc')[1] as Extract<SkGeom, { type: 'arc' }>;
    // Counter-clockwise from (−15, 0) to (−25, 0): the same upper half, mirrored.
    expect(pt(e.geom, arc2.a)).toEqual([-15, 0]);
    expect(pt(e.geom, arc2.b)).toEqual([-25, 0]);
    expect(e.cons.filter((c) => c.type === 'symmetric').length).toBe(5);
    // Moving an original point moves its image once solved.
    const moved = e.geom.map((q) => (q.id === 'b' ? { ...q, x: 12 } as SkGeom : q));
    const s = solve(moved, [...e.cons, { id: 'fx', type: 'fix', refs: ['b'] }], {});
    expect(pt(s.geom, lines[1].b)).toEqual([-12, 10]);
  });

  test('offset a closed loop outwards and a circle', () => {
    const r = rect();
    const e = offsetGeom(r.geom, r.cons, ['l1', 'l2', 'l3', 'l4'], 2, id);
    if (typeof e === 'string') throw new Error(e);
    const s = solve(e.geom, e.cons, values(e.cons));
    const areas = regions(s.geom).map((x) => Math.round(x.outer.area)).sort((a, b) => a - b);
    expect(areas).toEqual([800, 44 * 24]);
    const c = offsetGeom([P('o', 0, 0), { id: 'k', type: 'circle', c: 'o', r: 10 }], [], ['k'], -3, id);
    expect(typeof c !== 'string' && (c.geom.find((q) => q.type === 'circle' && q.id !== 'k') as any).r).toBe(7);
    expect(offsetGeom(r.geom, r.cons, ['l1', 'l3'], 2, id)).toMatch(/connected chain/);
  });
});
