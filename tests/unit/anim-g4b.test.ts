// Animation editor gaps: custom eases, the camera layer, shape hints, the pressure brush and bones (armatures).
import { describe, expect, it } from 'vitest';
import type { AnimElement, AnimLayer, Animation } from '../../src/shared/model';
import { EASE_PRESETS, apply, bezierEase, easePieces, parsePath, piecesToCurve, rectPath, segBounds, tweenProgress, nearestOnPaths, type M } from '../../src/engine/anim/geom';
import { animCamera, cameraAt, cameraMatrix, evalLayer } from '../../src/engine/anim/timeline';
import { brushOutline, variableWidth } from '../../src/engine/anim/brush';
import { armTree, jointAt, poseOf, solveIK, tweenPose } from '../../src/engine/anim/bones';
import * as E from '../../src/engine/anim/edit';

const layer = (keys: [number, number, AnimElement[], Partial<AnimLayer['keyframes'][number]>?][], extra: Partial<AnimLayer> = {}): AnimLayer => ({
  id: extra.id ?? 'L' + Math.random().toString(36).slice(2, 6), name: 'Layer', kind: 'normal', visible: true, locked: false,
  keyframes: keys.map(([at, duration, elements, more]) => ({ at, duration, elements, ...(more ?? {}) })), ...extra,
});
const anim = (layers: AnimLayer[]): Animation => ({ id: 'A', name: 'A', width: 200, height: 100, fps: 10, background: '#fff', timeline: { layers }, library: [] });
const shape = (id: string, d: string, matrix?: M): AnimElement => ({ id, kind: 'shape', paths: [{ d, fill: '#f00' }], ...(matrix ? { matrix } : {}) });
const inst = (id: string, m: M): AnimElement => ({ id, kind: 'instance', symbol: 'S', matrix: m, alpha: 1 });
const near = (a: number, b: number, eps = 1e-3) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe('eases', () => {
  it('named eases, one-piece curves and many pieces', () => {
    near(tweenProgress({ ease: 0, preset: 'quad-in' }, 0.5), 0.25);
    near(tweenProgress({ ease: 0, preset: 'cubic-out' }, 0.5), 0.875);
    near(tweenProgress({ ease: 0, curve: [0.25, 0.25, 0.75, 0.75] }, 0.3), 0.3, 1e-3);
    // An anchor at (0.5, 0.8): the curve goes through it.
    const c = [0.2, 0.4, 0.4, 0.75, 0.5, 0.8, 0.7, 0.85, 0.9, 0.95];
    near(bezierEase(c, 0.5), 0.8, 1e-4);
    expect(easePieces(c)).toHaveLength(2);
    expect(piecesToCurve(easePieces(c))).toEqual(c);
    // Ends are fixed; every preset maps 0 → 0 and 1 → 1.
    for (const [name, fn] of Object.entries(EASE_PRESETS)) {
      near(fn(0), 0, 1e-6);
      expect(Math.abs(fn(1) - 1)).toBeLessThan(1e-6);
      expect(Number.isFinite(fn(0.37)), name).toBe(true);
    }
    // The simple ease still works when nothing else is set.
    expect(tweenProgress({ ease: 100 }, 0.5)).toBeGreaterThan(0.5);
  });
});

describe('camera layer', () => {
  const camLayer = (keys: [number, number, Partial<AnimLayer['keyframes'][number]>][]) => layer(keys.map(([at, d, more]) => [at, d, [], more]), { id: 'cam', kind: 'camera', name: 'Camera' });

  it('the matrix looks at a point, zooms and turns', () => {
    const I = cameraMatrix({ x: 100, y: 50, zoom: 1, rotation: 0 }, 200, 100);
    expect(apply(I, 10, 20)).toEqual([10, 20]);
    const Z = cameraMatrix({ x: 50, y: 25, zoom: 2, rotation: 0 }, 200, 100);
    expect(apply(Z, 50, 25)).toEqual([100, 50]);
    expect(apply(Z, 60, 25)).toEqual([120, 50]);
    const R = cameraMatrix({ x: 100, y: 50, zoom: 1, rotation: 90 }, 200, 100);
    const p = apply(R, 110, 50);
    near(p[0], 100);
    near(p[1], 40);
  });

  it('tweens between keyframes (zoom in equal steps of scale) and keyframes without a camera keep the one before', () => {
    const l = camLayer([[0, 10, { camera: { x: 100, y: 50, zoom: 1, rotation: 0 }, tween: { type: 'classic', ease: 0 } }], [10, 5, { camera: { x: 150, y: 50, zoom: 4, rotation: 0 } }], [15, 5, {}]]);
    const a = anim([l]);
    const mid = cameraAt(a.timeline, 5, 200, 100)!;
    near(mid.zoom, 2);
    near(mid.x, 125);
    expect(cameraAt(a.timeline, 16, 200, 100)!.zoom).toBe(4);
    // Past the end it stays.
    expect(cameraAt(a.timeline, 40, 200, 100)!.x).toBe(150);
    // Hidden: off.
    l.visible = false;
    expect(cameraAt(a.timeline, 5, 200, 100)).toBeNull();
    expect(animCamera(a, 5)).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('one camera, always on top, holding no drawings; a key made mid-tween keeps the tweened camera', () => {
    const a = anim([layer([[0, 20, []]], { id: 'n' })]);
    const tl = a.timeline;
    const c = E.addLayer(tl, 1, 'camera');
    expect(tl.layers[0]).toBe(c);
    expect(E.addLayer(tl, 1, 'camera')).toBe(c);
    c.keyframes[0].camera = { x: 100, y: 50, zoom: 1, rotation: 0 };
    E.insertKeyframe(a, tl, c, 10);
    c.keyframes[1].camera = { x: 100, y: 50, zoom: 3, rotation: 30 };
    E.setTween(a, tl, c, 0, 'shape');
    expect(c.keyframes[0].tween?.type).toBe('classic');
    expect(E.tweenWorks(c, 3)).toBe(true);
    E.splitAt(a, tl, c, 5);
    near(c.keyframes[1].camera!.rotation, 15);
    near(c.keyframes[1].camera!.zoom, Math.sqrt(3));
    tl.layers.push(tl.layers.shift()!);
    E.fixLayerKinds(tl);
    expect(tl.layers[0].kind).toBe('camera');
  });
});

describe('shape hints', () => {
  it('belong to the tween a keyframe starts or ends, and steer the morph', () => {
    const sq = rectPath(0, 0, 100, 100);
    const l = layer([[0, 10, [shape('a', sq)], { tween: { type: 'shape', ease: 0 } }], [10, 1, [shape('b', sq, [1, 0, 0, 1, 200, 0])]]]);
    expect(E.hintPair(l, 0)).toEqual({ a: 0, b: 1, side: 0 });
    expect(E.hintPair(l, 10)).toEqual({ a: 0, b: 1, side: 1 });
    expect(E.hintPair(l, 5)).toBeNull();
    expect(E.addShapeHint(l, 0)).toBe(0);
    expect(l.keyframes[0].hints).toEqual([[50, 50]]);
    expect(l.keyframes[1].hints).toEqual([[250, 50]]);
    // Hint a: top-left corner of the first square ↔ bottom-right corner of the second.
    l.keyframes[0].hints = [[0, 0]];
    l.keyframes[1].hints = [[300, 100]];
    const mid = evalLayer({ layers: [l] }, l, 5).items.find((it) => it.el.kind === 'shape')!.el as Extract<AnimElement, { kind: 'shape' }>;
    const segs = parsePath(mid.paths[0].d);
    const anchors = segs.filter((s): s is Extract<typeof s, { x: number }> => 'x' in s).map((s) => [s.x, s.y]);
    expect(anchors.some(([x, y]) => Math.hypot(x - 150, y - 50) < 1)).toBe(true);
    E.removeShapeHint(l, 0, 0);
    expect(l.keyframes[0].hints).toBeUndefined();
    E.addShapeHint(l, 10);
    expect(E.removeShapeHints(l, 0)).toBe(true);
    expect(l.keyframes[1].hints).toBeUndefined();
  });

  it('snap to the nearest point of an outline', () => {
    const n = nearestOnPaths([rectPath(0, 0, 100, 100)], 50, -7)!;
    near(n.x, 50, 0.05);
    near(n.y, 0, 0.05);
    near(n.d, 7, 0.05);
  });
});

describe('pressure brush', () => {
  const stroke = (p: (i: number) => number) => Array.from({ length: 41 }, (_, i) => ({ x: i * 5, y: 0, p: p(i), t: i * 16 }));
  it('is a plain line unless pressure varies, speed counts or the ends taper', () => {
    const o = { size: 20, pressure: true, speed: false, taper: 0, unit: 1, smooth: 1 };
    expect(variableWidth(o, stroke(() => 1))).toBe(false);
    expect(variableWidth(o, stroke((i) => i / 40))).toBe(true);
    expect(variableWidth({ ...o, taper: 0.2 }, stroke(() => 1))).toBe(true);
  });
  it('makes a filled outline as wide as the pressure', () => {
    const o = { size: 20, pressure: true, speed: false, taper: 0, unit: 1, smooth: 0.5 };
    const d = brushOutline(stroke((i) => (i < 20 ? 0.25 : 1)), o);
    expect(d.trim().endsWith('Z')).toBe(true);
    const width = (x0: number, x1: number) => {
      const b = segBounds(parsePath(d)).box()!;
      // Sample the outline: the band between x0 and x1.
      let lo = Infinity, hi = -Infinity;
      for (let y = b.y; y <= b.y + b.h; y += 0.25) for (let x = x0; x <= x1; x += 2) {
        const c = new OffscreenTester(d);
        if (c.inside(x, y)) {
          lo = Math.min(lo, y);
          hi = Math.max(hi, y);
        }
      }
      return hi - lo;
    };
    const thin = width(30, 60), thick = width(140, 170);
    expect(thin).toBeLessThan(thick * 0.6);
    near(thick, 20, 2.5);
  });
});

/** Point-in-polygon on a path flattened to line pieces (tests have no canvas). */
class OffscreenTester {
  private poly: [number, number][] = [];
  constructor(d: string) {
    let x = 0, y = 0;
    for (const s of parsePath(d)) {
      if (s.c === 'M' || s.c === 'L') {
        x = s.x;
        y = s.y;
        this.poly.push([x, y]);
      } else if (s.c === 'C') {
        for (let k = 1; k <= 8; k++) {
          const t = k / 8, u = 1 - t;
          this.poly.push([u * u * u * x + 3 * u * u * t * s.x1 + 3 * u * t * t * s.x2 + t * t * t * s.x, u * u * u * y + 3 * u * u * t * s.y1 + 3 * u * t * t * s.y2 + t * t * t * s.y]);
        }
        x = s.x;
        y = s.y;
      }
    }
  }
  inside(px: number, py: number): boolean {
    let c = false;
    const p = this.poly;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      if ((p[i][1] > py) !== (p[j][1] > py) && px < ((p[j][0] - p[i][0]) * (py - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
    }
    return c;
  }
}

describe('bones', () => {
  // An arm: upper (root, joint at its left end), fore (joint at the elbow), hand (joint at the wrist).
  const arm = () => ({
    joints: { up: [0, 0] as [number, number], fore: [0, 0] as [number, number], hand: [0, 0] as [number, number] },
    bones: [{ el: 'fore', parent: 'up', rest: 0 }, { el: 'hand', parent: 'fore', rest: 0 }],
  });
  const straight = () => [inst('up', [1, 0, 0, 1, 0, 0]), inst('fore', [1, 0, 0, 1, 100, 0]), inst('hand', [1, 0, 0, 1, 200, 0])];

  it('poses tween joint by joint: the elbow stays on the upper arm', () => {
    const A = arm();
    // Second pose: the upper arm turned 90° about the shoulder; the forearm turned another 90° about the elbow.
    const bent = [inst('up', [0, 1, -1, 0, 0, 0]), inst('fore', [-1, 0, 0, -1, 0, 100]), inst('hand', [-1, 0, 0, -1, -100, 100])];
    const pose = tweenPose(A, poseOf(A, straight()), poseOf(A, bent), 0.5);
    const up = pose.get('up')!, fore = pose.get('fore')!;
    // The elbow is 100 along the upper arm.
    const elbowOnUpper = apply(up, 100, 0), elbow = jointAt(A, 'fore', fore);
    near(elbow[0], elbowOnUpper[0], 1e-6);
    near(elbow[1], elbowOnUpper[1], 1e-6);
    // Halfway: 45° at the shoulder.
    near(Math.atan2(up[1], up[0]), Math.PI / 4, 1e-6);
  });

  it('inverse kinematics brings the hand to a point the arm can reach, and respects fixed joints', () => {
    const A = arm();
    const mats = poseOf(A, straight());
    solveIK(A, mats, 'hand', [0, 0], 120, 90);
    const w = jointAt(A, 'hand', mats.get('hand')!);
    expect(Math.hypot(w[0] - 120, w[1] - 90)).toBeLessThan(0.5);
    // The shoulder stays put; the bones keep their lengths.
    expect(jointAt(A, 'up', mats.get('up')!)).toEqual([0, 0]);
    const e = jointAt(A, 'fore', mats.get('fore')!);
    near(Math.hypot(e[0], e[1]), 100, 1e-6);
    near(Math.hypot(w[0] - e[0], w[1] - e[1]), 100, 1e-6);
    // The elbow fixed: the arm stays straight while it turns.
    const B = arm();
    (B.bones[0] as any).fixed = true;
    const m2 = poseOf(B, straight());
    solveIK(B, m2, 'hand', [0, 0], 0, 200);
    const e2 = jointAt(B, 'fore', m2.get('fore')!), w2 = jointAt(B, 'hand', m2.get('hand')!);
    near(Math.atan2(e2[1], e2[0]), Math.atan2(w2[1] - e2[1], w2[0] - e2[0]), 1e-6);
  });

  it('a tree knows its order, and evalLayer uses poses for armature layers', () => {
    const A = arm();
    expect(armTree(A).order).toEqual(['up', 'fore', 'hand']);
    const bent = [inst('up', [0, 1, -1, 0, 0, 0]), inst('fore', [-1, 0, 0, -1, 0, 100]), inst('hand', [-1, 0, 0, -1, -100, 100])];
    const l = layer([[0, 10, straight(), { tween: { type: 'classic', ease: 0 } }], [10, 1, bent]], { armature: A });
    const items = evalLayer({ layers: [l] }, l, 5).items;
    const up = (items.find((i) => i.el.id === 'up')!.el as any).matrix as M;
    const fore = (items.find((i) => i.el.id === 'fore')!.el as any).matrix as M;
    const elbow = apply(up, 100, 0);
    near(fore[4], elbow[0], 1e-6);
    near(fore[5], elbow[1], 1e-6);
  });
});
