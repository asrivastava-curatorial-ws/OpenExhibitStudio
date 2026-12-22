import { describe, expect, test } from 'vitest';
import { intersect, trimEntity, extendEntity, offsetEntity, filletLines, mirrorEntity, rotateEntity, toDxf, fromDxf, dimValue, snapPoints, distanceTo, bbox, segments } from '../../src/mech/draft';
import { newDrawing, type DraftEntity } from '../../src/shared/mech';

const line = (id: string, a: [number, number], b: [number, number]): Extract<DraftEntity, { type: 'line' }> => ({ id, layer: '0', type: 'line', a, b });

describe('drafting geometry', () => {
  test('crossings of lines and circles', () => {
    expect(intersect({ k: 'line', a: [0, 0], b: [10, 10] }, { k: 'line', a: [0, 10], b: [10, 0] })).toEqual([[5, 5]]);
    const pts = intersect({ k: 'line', a: [-10, 0], b: [10, 0] }, { k: 'arc', c: [0, 0], r: 5, a0: 0, a1: 360 });
    expect(pts.map((p) => +p[0].toFixed(9)).sort((a, b) => a - b)).toEqual([-5, 5]);
    // Only the upper half of the circle: none on the x axis except its ends.
    expect(intersect({ k: 'line', a: [-10, -1], b: [10, -1] }, { k: 'arc', c: [0, 0], r: 5, a0: 0, a1: 180 })).toEqual([]);
    expect(intersect({ k: 'arc', c: [0, 0], r: 5, a0: 0, a1: 360 }, { k: 'arc', c: [8, 0], r: 5, a0: 0, a1: 360 })).toHaveLength(2);
  });

  test('trim, extend, offset, fillet, mirror, rotate', () => {
    const h = line('h', [0, 0], [20, 0]), v1 = line('v1', [5, -5], [5, 5]), v2 = line('v2', [15, -5], [15, 5]);
    const t = trimEntity([h, v1, v2], h, [10, 0])!;
    expect(t.map((e) => (e.type === 'line' ? [e.a[0], e.b[0]] : null))).toEqual([[0, 5], [15, 20]]);
    const short = line('s', [0, 0], [3, 0]);
    const ext = extendEntity([short, v1], short, [3, 0]) as Extract<DraftEntity, { type: 'line' }>;
    expect(ext.b).toEqual([5, 0]);
    const off = offsetEntity(h, 2, [10, 5]) as Extract<DraftEntity, { type: 'line' }>;
    expect(off.a[1]).toBeCloseTo(2);
    const sq: DraftEntity = { id: 'sq', layer: '0', type: 'polyline', pts: [[0, 0], [10, 0], [10, 10], [0, 10]], closed: true };
    const big = offsetEntity(sq, 1, [20, 20]) as Extract<DraftEntity, { type: 'polyline' }>;
    expect(big.pts.map((p) => p.map((x) => +x.toFixed(6)))).toEqual([[-1, -1], [11, -1], [11, 11], [-1, 11]]);
    const f = filletLines(line('a', [0, 0], [10, 0]), line('b', [10, 0], [10, 10]), 2)!;
    expect(f).toHaveLength(3);
    const arc = f[2] as Extract<DraftEntity, { type: 'arc' }>;
    expect(arc.c.map((x) => +x.toFixed(6))).toEqual([8, 2]);
    expect(arc.r).toBe(2);
    const m = mirrorEntity({ id: 'm', layer: '0', type: 'arc', c: [5, 0], r: 2, a0: 0, a1: 90 }, [0, -1], [0, 1]) as Extract<DraftEntity, { type: 'arc' }>;
    expect(m.c).toEqual([-5, 0]);
    expect([((m.a0 % 360) + 360) % 360, ((m.a1 % 360) + 360) % 360]).toEqual([90, 180]);
    const r = rotateEntity(h, [0, 0], 90) as Extract<DraftEntity, { type: 'line' }>;
    expect(r.b.map((x) => +x.toFixed(9))).toEqual([0, 20]);
  });

  test('snaps, distances, sizes and dimensions', () => {
    const c: DraftEntity = { id: 'c', layer: '0', type: 'circle', c: [0, 0], r: 5 };
    expect(snapPoints(c).map((s) => s.kind)).toEqual(['cen', 'quad', 'quad', 'quad', 'quad']);
    expect(distanceTo(c, [8, 0])).toBeCloseTo(3);
    expect(bbox([c, line('l', [10, 2], [12, 9])])).toEqual([[-5, -5], [12, 9]]);
    expect(dimValue({ id: 'd', layer: '0', type: 'dim', kind: 'linear', pts: [[0, 0], [30, 10], [15, 20]], horizontal: true })).toBe(30);
    expect(dimValue({ id: 'd', layer: '0', type: 'dim', kind: 'angle', pts: [[0, 0], [10, 0], [0, 10]] })).toBeCloseTo(90);
    // A polyline with a bulge of 1: a half circle.
    const half = segments({ id: 'p', layer: '0', type: 'polyline', pts: [[0, 0], [10, 0]], bulges: [1] })[0];
    expect(half.k === 'arc' && +half.r.toFixed(9)).toBe(5);
  });

  test('DXF out and back in', () => {
    const d = newDrawing('Bracket');
    d.entities = [
      line('l1', [0, 0], [100, 0]),
      { id: 'c1', layer: 'L-outline', type: 'circle', c: [50, 20], r: 8 },
      { id: 'a1', layer: 'L-outline', type: 'arc', c: [0, 0], r: 10, a0: 0, a1: 90 },
      { id: 'p1', layer: '0', type: 'polyline', pts: [[0, 0], [10, 0], [10, 10]], closed: true, bulges: [0, 0.5, 0] },
      { id: 't1', layer: 'L-text', type: 'text', at: [5, 30], text: 'Bracket', height: 3.5, rot: 0 },
    ];
    const dxf = toDxf(d);
    expect(dxf).toContain('LWPOLYLINE');
    const back = fromDxf(dxf);
    expect(back.entities.map((e) => e.type)).toEqual(['line', 'circle', 'arc', 'polyline', 'text']);
    const arc = back.entities[2] as Extract<DraftEntity, { type: 'arc' }>;
    expect([arc.a0, arc.a1].map((x) => +x.toFixed(6))).toEqual([0, 90]);
    expect(back.layers.map((l) => l.name)).toContain('Outline');
    expect((back.entities[3] as Extract<DraftEntity, { type: 'polyline' }>).bulges?.[1]).toBeCloseTo(0.5);
    expect((back.entities[4] as Extract<DraftEntity, { type: 'text' }>).text).toBe('Bracket');
  });
});
