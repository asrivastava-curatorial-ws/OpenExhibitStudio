import { describe, expect, test } from 'vitest';
import { rectD, ellipseD, polygonD, spiralD, graphD, BASIC_SHAPES, mul, inv, ap, rotate, decompose, transformD } from '../../src/design/shapes';
import { code128Values, eanCheck, ean13D, qrModules, barcodeD } from '../../src/design/barcode';
import * as ops from '../../src/design/paperops';
import { parsePath, segBounds } from '../../src/engine/anim/geom';
import { cmykToRgb, rgbToCmyk, toPt, fromPt, newDesign, makeObj, walk, reid, findObj, ownerOf } from '../../src/shared/design';

const box = (d: string) => {
  const b = segBounds(parsePath(d)).box()!;
  return [b.x, b.y, b.w, b.h].map((v) => Math.round(v * 100) / 100);
};

describe('design shapes', () => {
  test('rectangles with round, chamfered and scalloped corners keep their box', () => {
    for (const kind of ['round', 'chamfer', 'scallop'] as const) {
      const d = rectD({ w: 100, h: 60, corners: [10, 20, 5, 0], cornerKind: kind });
      expect(box(d)).toEqual([0, 0, 100, 60]);
      expect(ops.area(d)).toBeLessThan(6000);
    }
    expect(ops.area(rectD({ w: 100, h: 60 }))).toBeCloseTo(6000, 3);
    // A round corner of radius r takes (1 − π/4) r² away.
    expect(ops.area(rectD({ w: 100, h: 100, corners: [10, 10, 10, 10] }))).toBeCloseTo(10000 - 4 * (1 - Math.PI / 4) * 100, 0);
  });
  test('ellipses, pies, polygons, stars, complex stars, spirals, graph paper', () => {
    expect(ops.area(ellipseD({ w: 100, h: 60 }))).toBeCloseTo(Math.PI * 50 * 30, -1);
    expect(ops.area(ellipseD({ w: 100, h: 100, mode: 'pie', start: 0, end: 90 }))).toBeCloseTo((Math.PI * 2500) / 4, -1);
    expect(parsePath(polygonD({ w: 100, h: 100, points: 6 })).filter((s) => s.c === 'L').length).toBe(5);
    const star = polygonD({ w: 100, h: 100, points: 5, sharpness: 0.5 });
    expect(parsePath(star).filter((s) => s.c !== 'Z').length).toBe(10);
    // {7/2} and {8/2} complex stars: one loop and two loops.
    expect(parsePath(polygonD({ w: 100, h: 100, points: 7, complex: true, sharpness: 0 })).filter((s) => s.c === 'M').length).toBe(1);
    expect(parsePath(polygonD({ w: 100, h: 100, points: 8, complex: true, sharpness: 0 })).filter((s) => s.c === 'M').length).toBe(2);
    const sp = box(spiralD({ w: 100, h: 100, turns: 3, expansion: 1 }));
    expect(sp[2]).toBeGreaterThan(90);
    expect(parsePath(graphD({ w: 40, h: 30, cols: 4, rows: 3 })).filter((s) => s.c === 'M').length).toBe(12);
    for (const group of Object.values(BASIC_SHAPES)) for (const [name, make] of Object.entries(group)) {
      const b = box(make(80, 50));
      expect(b[2], name).toBeGreaterThan(30);
    }
  });
  test('matrices', () => {
    const m = mul(rotate(30, 10, 10), [2, 0, 0, 3, 5, 6]);
    const [x, y] = ap(m, 7, 8);
    const back = ap(inv(m), x, y);
    expect(back[0]).toBeCloseTo(7, 9);
    expect(back[1]).toBeCloseTo(8, 9);
    expect(decompose(rotate(30)).rotate).toBeCloseTo(30, 9);
    expect(box(transformD('M0 0H10V10H0Z', [1, 0, 0, 1, 5, 5]))).toEqual([5, 5, 10, 10]);
  });
});

describe('shaping with curves kept', () => {
  const a = 'M0 0H100V100H0Z', b = 'M50 50H150V150H50Z';
  test('weld, trim, intersect, simplify, boundary', () => {
    expect(ops.area(ops.weld([a, b]))).toBeCloseTo(17500, 3);
    expect(ops.area(ops.trim(a, [b]))).toBeCloseTo(7500, 3);
    expect(ops.area(ops.intersect([a, b]))).toBeCloseTo(2500, 3);
    const [back, front] = ops.simplify([a, b]);
    expect(ops.area(back)).toBeCloseTo(7500, 3);
    expect(ops.area(front)).toBeCloseTo(10000, 3);
    const circle = ops.intersect([a, ellipseD({ w: 100, h: 100 })]);
    // Curves stay curves.
    expect(circle).toMatch(/c/i);
  });
  test('contours, outlines to objects, break apart, knife, eraser, smart fill', () => {
    expect(ops.area(ops.offset(a, 10))).toBeCloseTo(10000 + 4000 + Math.PI * 100, 0);
    expect(ops.area(ops.offset(a, -10))).toBeCloseTo(6400, 0);
    expect(ops.area(ops.strokeOutline('M0 0L100 0', 10, 'round', 'round'))).toBeCloseTo(1000 + Math.PI * 25, 0);
    expect(ops.breakApart('M0 0H10V10H0ZM20 0H30V10H20Z').length).toBe(2);
    const pieces = ops.knife(a, [[50, -10], [50, 110]]);
    expect(pieces.length).toBe(2);
    expect(ops.area(pieces[0]) + ops.area(pieces[1])).toBeCloseTo(10000, -1);
    expect(ops.area(ops.erase(a, [[-10, 50], [110, 50]], 10))).toBeCloseTo(9000, -1);
    // Two crossing lines inside a square: the quarter holding the point.
    const filled = ops.smartFill([{ d: a, closed: true }, { d: 'M50 0L50 100', closed: false, width: 0.2 }, { d: 'M0 50L100 50', closed: false, width: 0.2 }], 20, 20, { w: 100, h: 100 });
    expect(filled).toBeTruthy();
    expect(ops.area(filled!)).toBeCloseTo(2500, -2);
    expect(ops.smartFill([{ d: a, closed: true }], 300, 300, { w: 100, h: 100 })).toBeNull();
  });
});

describe('barcodes', () => {
  test('Code 128 values and check symbol; EAN-13 check digit; QR', () => {
    const v = code128Values('PJJ123C');
    expect(v[0]).toBe(104);
    expect(v[v.length - 1]).toBe(106);
    const body = v.slice(0, -2);
    expect(v[v.length - 2]).toBe(body.reduce((s, x, i) => s + x * (i === 0 ? 1 : i), 0) % 103);
    // A run of digits switches to set C (two digits per symbol).
    expect(code128Values('ABC123456')).toContain(99);
    expect(eanCheck('400638133393')).toBe(1);
    expect(ean13D('400638133393', 100, 50).digits).toBe('4006381333931');
    // 95 modules: 30 bars (EAN-13 always has 30 dark bars).
    expect(ean13D('400638133393', 100, 50).d.match(/M/g)!.length).toBeLessThanOrEqual(30);
    expect(qrModules('https://example.org').length).toBe(25);
    expect(barcodeD('qr', 'x', 100, 100).d).toMatch(/^M/);
  });
});

describe('design documents', () => {
  test('units, colours, walking objects, copies', () => {
    expect(toPt(210, 'mm')).toBeCloseTo(595.28, 2);
    expect(fromPt(72, 'in')).toBe(1);
    expect(cmykToRgb(0, 0, 0, 100)).toBe('#000000');
    expect(rgbToCmyk('#ff0000')).toEqual([0, 100, 100, 0]);
    const doc = newDesign('Poster');
    expect(doc.pages[0].w).toBeCloseTo(595.28, 2);
    const g = makeObj('group', 0, 0) as any;
    const r = makeObj('rect', 10, 10);
    g.children.push(r);
    doc.pages[0].layers[0].objects.push(g);
    expect([...walk(doc.pages[0].layers[0].objects)].length).toBe(2);
    expect(findObj(doc.pages[0], r.id)?.parents[0]).toBe(g);
    expect(ownerOf(doc.pages[0], r.id)?.list).toBe(g.children);
    const c = reid(g);
    expect(c.id).not.toBe(g.id);
    expect(c.children[0].id).not.toBe(r.id);
  });
});

import { toSubs, fromSubs, addNode, deleteNode, breakAt, join, toLine, toCurve, setType, moveHandle, nearestOnSub } from '../../src/design/nodes';

describe('nodes of curves', () => {
  test('round trip, add a node keeping the curve, delete, break and join', () => {
    const d = 'M0 0C30 -20 70 -20 100 0L100 100L0 100Z';
    const subs = toSubs(d);
    expect(subs.length).toBe(1);
    expect(subs[0].closed).toBe(true);
    expect(subs[0].nodes.length).toBe(4);
    expect(ops.area(fromSubs(subs))).toBeCloseTo(ops.area(d), 3);
    const before = ops.area(fromSubs(subs));
    const i = addNode(subs[0], 0, 0.5);
    expect(i).toBe(1);
    expect(subs[0].nodes.length).toBe(5);
    expect(ops.area(fromSubs(subs))).toBeCloseTo(before, 3);
    deleteNode(subs, 0, 1);
    expect(subs[0].nodes.length).toBe(4);
    breakAt(subs, 0, 2);
    expect(subs[0].closed).toBe(false);
    const n = subs[0].nodes.length;
    join(subs, [0, 0], [0, n - 1]);
    expect(subs[0].closed).toBe(true);
  });
  test('line and curve segments, node types, nearest point', () => {
    const subs = toSubs('M0 0L100 0');
    toCurve(subs[0], 0);
    expect(fromSubs(subs)).toMatch(/C/);
    toLine(subs[0], 0);
    expect(fromSubs(subs)).not.toMatch(/C/);
    const s2 = toSubs('M0 0C10 10 20 10 30 0C40 -10 50 -10 60 0');
    setType(s2[0], 1, 'symmetric');
    moveHandle(s2[0].nodes[1], 'hout', [40, 5]);
    const n = s2[0].nodes[1];
    expect(Math.hypot(n.hin![0] - n.p[0], n.hin![1] - n.p[1])).toBeCloseTo(Math.hypot(n.hout![0] - n.p[0], n.hout![1] - n.p[1]), 6);
    const hit = nearestOnSub(toSubs('M0 0L100 0')[0], 40, 10)!;
    expect(hit.p[0]).toBeCloseTo(40, 3);
    expect(hit.dist).toBeCloseTo(10, 3);
  });
});

import { squareToQuad, warp, envelopeBow } from '../../src/design/effects';

describe('envelopes and perspective', () => {
  const box = { x: 10, y: 20, w: 200, h: 100 };
  test('perspective sends the corners where asked and keeps straight lines straight', () => {
    const fx = { kind: 'perspective' as const, corners: [[0, 0], [1, 0.2], [0.9, 0.8], [0.1, 1]] as [number, number][] };
    const at = (u: number, v: number) => warp(fx, box.x + u * box.w, box.y + v * box.h, box);
    expect(at(0, 0)).toEqual([10, 20]);
    const tr = at(1, 0), br = at(1, 1), bl = at(0, 1);
    expect(tr[0]).toBeCloseTo(210, 6);
    expect(tr[1]).toBeCloseTo(40, 6);
    expect(br[0]).toBeCloseTo(190, 6);
    expect(br[1]).toBeCloseTo(100, 6);
    expect(bl[0]).toBeCloseTo(30, 6);
    expect(bl[1]).toBeCloseTo(120, 6);
    // Points of the diagonal stay on the line between its mapped ends.
    const [a, b] = [at(0, 0), br];
    for (const t of [0.2, 0.5, 0.7]) {
      const [x, y] = at(t, t);
      const cross = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
      expect(Math.abs(cross)).toBeLessThan(1e-6);
    }
    // A square stays a square (the affine case).
    expect(squareToQuad([[0, 0], [2, 0], [2, 2], [0, 2]], 0.25, 0.5)).toEqual([0.5, 1]);
  });
  test('envelope sides bend by their amounts', () => {
    expect(envelopeBow('straight', 0.5)).toBe(1);
    expect(envelopeBow('straight', 0.25)).toBe(0.5);
    expect(envelopeBow('single-arc', 0.5)).toBeCloseTo(1, 9);
    expect(envelopeBow('double-arc', 0.25)).toBeCloseTo(1, 9);
    const fx = { kind: 'envelope' as const, mode: 'single-arc' as const, top: 15, bottom: 0, left: 0, right: 8 };
    const top = warp(fx, box.x + box.w / 2, box.y, box);
    expect(top[1]).toBeCloseTo(box.y - 15, 6);
    const right = warp(fx, box.x + box.w, box.y + box.h / 2, box);
    expect(right[0]).toBeCloseTo(box.x + box.w + 8, 6);
    expect(warp(fx, box.x, box.y, box)).toEqual([box.x, box.y]);
  });
});

import { warpPathD, effectObjects } from '../../src/design/effects';

describe('warped paths', () => {
  test('an envelope bends straight sides and keeps the corners', () => {
    const box = { x: 0, y: 0, w: 100, h: 50 };
    const fx = { kind: 'envelope' as const, mode: 'single-arc' as const, top: 20, bottom: 0, left: 0, right: 0 };
    const d = warpPathD('M0 0L100 0L100 50L0 50Z', (x, y) => warp(fx, x, y, box), false, 3);
    const b = segBounds(parsePath(d)).box()!;
    expect(b.y).toBeCloseTo(-20, 0); // the top side rose in the middle
    expect(b.h).toBeCloseTo(70, 0);
    // The corners are still nodes of the path.
    for (const [cx, cy] of [[0, 0], [100, 0], [100, 50], [0, 50]]) expect(d).toMatch(new RegExp(`(^|[MLC ])${cx} ${cy}(?![\\d.])`));
  });
  test('perspective keeps lines as lines and the effect draws through it', () => {
    const box = { x: 0, y: 0, w: 100, h: 100 };
    const fx = { kind: 'perspective' as const, corners: [[0, 0], [1, 0.25], [1, 0.75], [0, 1]] as [number, number][] };
    const d = warpPathD('M0 0L100 0L100 100L0 100Z', (x, y) => warp(fx, x, y, box), true, 3);
    expect(d.replace(/[\d.\s-]/g, '')).toBe('MLLLZ');
    const e = makeObj('effect', 0, 0) as Extract<ReturnType<typeof makeObj>, { type: 'effect' }>;
    const r = makeObj('rect', 0, 0, 100, 100);
    Object.assign(e, { effect: fx, sources: [r] });
    const out = effectObjects(e);
    expect(out.hideSources).toBe(true);
    expect(out.front).toHaveLength(1);
  });
});
