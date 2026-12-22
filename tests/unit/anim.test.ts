// Vector animations: geometry, timeline evaluation, the player (scripts, movie clips, buttons)
// and the editor's frame and symbol commands. No canvas: pictures stand in for hit areas.
import { describe, expect, it } from 'vitest';
import type { AnimElement, AnimLayer, AnimTimeline, Animation } from '../../src/shared/model';
import { apply, eased, lerpMatrix, morphPath, parsePath, rotation, segBounds, toPathData, transformPathData, rectPath, ellipsePath, parseColor, formatColor, decompose, compose } from '../../src/engine/anim/geom';
import { evalLayer, frameCount, graphicFrame, resolveFrame, currentLabel } from '../../src/engine/anim/timeline';
import { AnimPlayer } from '../../src/engine/anim/player';
import * as E from '../../src/engine/anim/edit';

type Inst = Extract<AnimElement, { kind: 'instance' }>;

const shape = (id: string, d = rectPath(0, 0, 10, 10), fill = '#ff0000'): AnimElement => ({ id, kind: 'shape', paths: [{ d, fill }] });
const inst = (id: string, symbol: string, x = 0, y = 0, extra: Partial<Inst> = {}): AnimElement => ({ id, kind: 'instance', symbol, matrix: [1, 0, 0, 1, x, y], alpha: 1, ...extra });
const pic = (id: string, x: number, y: number, w: number, h: number): AnimElement => ({ id, kind: 'bitmap', asset: 'a1', matrix: [1, 0, 0, 1, x, y], w, h });
const layer = (keys: [number, number, AnimElement[], Partial<AnimLayer['keyframes'][number]>?][], extra: Partial<AnimLayer> = {}): AnimLayer => ({
  id: extra.id ?? 'L' + Math.random().toString(36).slice(2, 6), name: 'Layer', kind: 'normal', visible: true, locked: false,
  keyframes: keys.map(([at, duration, elements, more]) => ({ at, duration, elements, ...(more ?? {}) })), ...extra,
});
const anim = (layers: AnimLayer[], library: Animation['library'] = []): Animation => ({ id: 'A', name: 'A', width: 200, height: 100, fps: 10, background: '#fff', timeline: { layers }, library });
const spans = (l: AnimLayer) => l.keyframes.map((k) => [k.at, k.duration]);
const xOf = (el: AnimElement) => (el as any).matrix[4];

describe('geometry', () => {
  it('reads and writes path data, quadratics and arcs become cubics', () => {
    const segs = parsePath('M0 0 L10 0 Q20 0 20 10 A5 5 0 0 1 10 20 Z');
    expect(segs[0]).toMatchObject({ c: 'M' });
    const d = toPathData(segs);
    expect(d.startsWith('M0 0')).toBe(true);
    expect(d).not.toMatch(/[QA]/);
    const b = segBounds(parsePath(d)).box()!;
    expect(b.x).toBeCloseTo(0);
    expect(b.w).toBeGreaterThan(19);
  });
  it('moves path data with a matrix, and finds bounds', () => {
    const d = transformPathData(rectPath(0, 0, 10, 20), [2, 0, 0, 1, 5, 5]);
    const b = segBounds(parsePath(d)).box()!;
    expect([b.x, b.y, b.w, b.h].map((v) => Math.round(v))).toEqual([5, 5, 20, 20]);
    const e = segBounds(parsePath(ellipsePath(50, 50, 10, 5))).box()!;
    expect(e.w).toBeCloseTo(20, 1);
    expect(e.h).toBeCloseTo(10, 1);
  });
  it('tweens matrices through rotation, eases both ways', () => {
    const m = lerpMatrix([1, 0, 0, 1, 0, 0], rotation(Math.PI / 2), 0.5);
    const [x, y] = apply(m, 1, 0);
    expect(x).toBeCloseTo(Math.SQRT1_2);
    expect(y).toBeCloseTo(Math.SQRT1_2);
    expect(eased(0.5, 0)).toBeCloseTo(0.5);
    expect(eased(0.5, 100)).toBeGreaterThan(0.5); // ease out: fast first
    expect(eased(0.5, -100)).toBeLessThan(0.5);
    const d = decompose([2, 0, 0, 3, 4, 5]);
    expect(compose(d).map((v) => Math.round(v * 1000) / 1000)).toEqual([2, 0, 0, 3, 4, 5]);
  });
  it('morphs between shapes with different numbers of points', () => {
    const a = rectPath(0, 0, 10, 10), b = ellipsePath(50, 50, 20, 20);
    expect(segBounds(parsePath(morphPath(a, b, 0))).box()!.w).toBeCloseTo(10, 0);
    const end = segBounds(parsePath(morphPath(a, b, 1))).box()!;
    expect(end.x).toBeCloseTo(30, 0);
    expect(end.w).toBeCloseTo(40, 0);
  });
  it('reads colours', () => {
    expect(parseColor('#ff000080')).toEqual([255, 0, 0, 128 / 255]);
    expect(formatColor(0, 128, 255, 1)).toMatch(/^#0080ff/i);
  });
});

describe('timeline', () => {
  it('tweens a symbol instance between keyframes, with easing', () => {
    const l = layer([[0, 10, [inst('i', 's', 0, 0)], { tween: { type: 'classic', ease: 0 } }], [10, 1, [inst('i', 's', 100, 0)]]]);
    const tl: AnimTimeline = { layers: [l] };
    expect(xOf(evalLayer(tl, l, 5).items[0].el)).toBeCloseTo(50);
    expect(evalLayer(tl, l, 5).items[0].tweened).toBe(true);
    l.keyframes[0].tween!.ease = 100;
    expect(xOf(evalLayer(tl, l, 5).items[0].el)).toBeGreaterThan(50);
    expect(frameCount(tl)).toBe(11);
  });
  it('shape tweens make one in-between shape', () => {
    const l = layer([[0, 4, [shape('a', rectPath(0, 0, 10, 10))], { tween: { type: 'shape', ease: 0 } }], [4, 1, [shape('b', rectPath(100, 0, 10, 10))]]]);
    const v = evalLayer({ layers: [l] }, l, 2);
    expect(v.items).toHaveLength(1);
    const b = segBounds(parsePath((v.items[0].el as any).paths[0].d)).box()!;
    expect(b.x).toBeCloseTo(50, 0);
  });
  it('follows a motion guide', () => {
    const guide = layer([[0, 11, [{ id: 'g', kind: 'shape', paths: [{ d: 'M0 0 L100 0 L100 100', stroke: '#000' }] }]]], { kind: 'guide', id: 'G' });
    const l = layer([[0, 10, [inst('i', 's', 0, 0)], { tween: { type: 'classic', ease: 0 } }], [10, 1, [inst('i', 's', 100, 100)]]], { guide: 'G' });
    const v = evalLayer({ layers: [guide, l] }, l, 5);
    const m = (v.items[0].el as any).matrix;
    // Half way along the guide is its corner, not the straight line's middle.
    expect(m[4]).toBeCloseTo(100, 0);
    expect(m[5]).toBeCloseTo(0, 0);
  });
  it('plays graphic symbols in step, and resolves labels', () => {
    const el = inst('i', 's', 0, 0, { firstFrame: 2 }) as Inst;
    expect(graphicFrame(el, 3, 4)).toBe(1);
    expect(graphicFrame({ ...el, loop: 'once' }, 9, 4)).toBe(3);
    expect(graphicFrame({ ...el, loop: 'single' }, 9, 4)).toBe(2);
    const tl: AnimTimeline = { layers: [layer([[0, 5, [], { label: 'intro' }], [5, 5, [], { label: 'game' }]])] };
    expect(resolveFrame(tl, 'game')).toBe(5);
    expect(resolveFrame(tl, 3)).toBe(2);
    expect(resolveFrame(tl, 'nope')).toBe(-1);
    expect(currentLabel(tl, 7)).toBe('game');
  });
});

describe('player', () => {
  it('runs frame scripts: stop, goto labels, values on the timeline, talking to the exhibit', () => {
    const events: [string, unknown][] = [];
    const sets: [string, unknown][] = [];
    const a = anim([
      layer([
        [0, 3, [], { script: 'this.count = (this.count || 0) + 1;' }],
        [3, 1, [], { script: 'if (this.count < 2) this.gotoAndPlay(1); else { this.stop(); exhibit.emit("done", this.count); exhibit.set("score", 7); }' }],
        [4, 2, [], { label: 'never' }],
      ]),
    ]);
    const p = new AnimPlayer(a, { image: () => null, emit: (n, v) => events.push([n, v]), set: (n, v) => sets.push([n, v]) });
    for (let i = 0; i < 20; i++) p.tick();
    expect(p.frame).toBe(3);
    expect(p.playing).toBe(false);
    expect(events).toEqual([['done', 2]]);
    expect(sets).toEqual([['score', 7]]);
  });
  it('gives movie clips their own playhead and named access', () => {
    const clip = { id: 'mc', name: 'Spinner', kind: 'movieclip' as const, timeline: { layers: [layer([[0, 1, []], [1, 1, []], [2, 1, [], { script: 'this.stop()' }]])] } };
    const a = anim([layer([[0, 1, [inst('i1', 'mc', 0, 0, { name: 'spin' })], { script: 'this.stop(); this.spin.x = 42;' }]])], [clip]);
    const traces: string[] = [];
    const p = new AnimPlayer(a, { image: () => null, trace: (t) => traces.push(t) });
    for (let i = 0; i < 5; i++) p.tick();
    expect(p.frame).toBe(0);
    // The clip played on to its own last frame while the main timeline stood still.
    expect((p as any).clips.get('/i1').frame).toBe(2);
    expect((p as any).overrides.get('/i1').x).toBe(42);
  });
  it('presses buttons: Over and Down frames, and the release script', () => {
    const btn = {
      id: 'b', name: 'Button', kind: 'button' as const,
      timeline: { layers: [layer([[0, 1, [pic('up', 0, 0, 20, 10)]], [1, 1, [pic('over', 0, 0, 20, 10)]], [2, 1, [pic('down', 0, 0, 20, 10)]], [3, 1, [pic('hit', 0, 0, 20, 10)]]])] },
    };
    const emitted: string[] = [];
    const a = anim([layer([[0, 1, [inst('b1', 'b', 50, 50, { onRelease: 'exhibit.emit("pressed"); this.gotoAndStop(1);' })]]])], [btn]);
    const p = new AnimPlayer(a, { image: () => null, emit: (n) => emitted.push(n) });
    p.tick();
    expect(p.pointer('move', 55, 55)).toBe(true);
    expect((p as any).buttons.get('/b1')).toBe(1);
    expect(p.pointer('down', 55, 55)).toBe(true);
    expect((p as any).buttons.get('/b1')).toBe(2);
    expect(p.pointer('up', 55, 55)).toBe(true);
    expect(emitted).toEqual(['pressed']);
    // Missed: nothing happens.
    expect(p.pointer('down', 5, 5)).toBe(false);
    expect(p.pointer('up', 5, 5)).toBe(false);
    expect(emitted).toHaveLength(1);
  });
  it('does not talk to the exhibit from a copy that should stay quiet', () => {
    const a = anim([layer([[0, 1, [], { script: 'exhibit.emit("x")' }]])]);
    const got: string[] = [];
    const p = new AnimPlayer(a, { image: () => null, emit: (n) => got.push(n), talks: () => false });
    p.tick();
    expect(got).toEqual([]);
  });
});

describe('frame commands', () => {
  const tlOf = (...layers: AnimLayer[]): AnimTimeline => ({ layers });
  it('F5 inserts frames inside a span and stretches past the end', () => {
    const l = layer([[0, 5, [shape('a')]], [5, 5, [shape('b')]]]);
    E.insertFrames(l, 2, 3);
    expect(spans(l)).toEqual([[0, 8], [8, 5]]);
    E.insertFrames(l, 20);
    expect(spans(l)).toEqual([[0, 8], [8, 13]]);
  });
  it('Shift+F5 removes frames; a keyframe with frames left keeps its content', () => {
    const l = layer([[0, 5, [shape('a')]], [5, 5, [shape('b')]]]);
    E.removeFrames(l, 3, 4);
    expect(spans(l)).toEqual([[0, 3], [3, 3]]);
    expect(l.keyframes[1].elements[0].id).toBe('b');
    E.removeFrames(l, 0, 3);
    expect(spans(l)).toEqual([[0, 3]]);
  });
  it('F6 keys what is shown (tweened places too); again on a keyframe keys the next frame', () => {
    const l = layer([[0, 10, [inst('i', 's', 0, 0)], { tween: { type: 'classic', ease: 0 } }], [10, 1, [inst('i', 's', 100, 0)]]]);
    const tl = tlOf(l);
    expect(E.insertKeyframe(null, tl, l, 5)).toBe(5);
    expect(spans(l)).toEqual([[0, 5], [5, 5], [10, 1]]);
    expect(xOf(l.keyframes[1].elements[0])).toBeCloseTo(50);
    expect(l.keyframes[1].elements[0].id).toBe('i');
    expect(l.keyframes[1].tween?.type).toBe('classic');
    // The motion is unchanged by the new keyframe.
    expect(xOf(evalLayer(tl, l, 7).items[0].el)).toBeCloseTo(70);
    expect(E.insertKeyframe(null, tl, l, 5)).toBe(6);
    expect(spans(l)).toEqual([[0, 5], [5, 1], [6, 4], [10, 1]]);
    // Past the end: frames up to it, then a keyframe with the last content.
    expect(E.insertKeyframe(null, tl, l, 14)).toBe(14);
    expect(spans(l).slice(-2)).toEqual([[10, 4], [14, 1]]);
    expect(xOf(l.keyframes[l.keyframes.length - 1].elements[0])).toBe(100);
    // F7: blank.
    E.insertKeyframe(null, tl, l, 16, true);
    expect(l.keyframes[l.keyframes.length - 1].elements).toEqual([]);
  });
  it('F6 inside a graphic symbol keeps it playing from where it was', () => {
    const sym = { id: 'g', name: 'G', kind: 'graphic' as const, timeline: { layers: [layer([[0, 4, []]])] } };
    sym.timeline.layers[0].keyframes[0].duration = 6;
    const a = anim([layer([[0, 10, [inst('i', 'g')]]])], [sym]);
    const l = a.timeline.layers[0];
    E.insertKeyframe(a, a.timeline, l, 4);
    expect((l.keyframes[1].elements[0] as Inst).firstFrame).toBe(4);
  });
  it('Shift+F6 clears a keyframe into the one before; tweens get an end', () => {
    const l = layer([[0, 3, [shape('a')]], [3, 3, [shape('b')]]]);
    expect(E.clearKeyframe(l, 3)).toBe(true);
    expect(spans(l)).toEqual([[0, 6]]);
    const tl = tlOf(l);
    E.setTween(null, tl, l, 2, 'classic');
    expect(spans(l)).toEqual([[0, 5], [5, 1]]);
    expect(l.keyframes[0].tween?.type).toBe('classic');
    // Same element on both ends, but nothing moved yet: the tween can still run (and stays put).
    expect(E.tweenWorks(l, 2)).toBe(true);
    E.setTween(null, tl, l, 2, null);
    expect(l.keyframes[0].tween).toBeUndefined();
  });
  it('drags a keyframe to another frame', () => {
    const l = layer([[0, 5, [shape('a')]], [5, 5, [shape('b')]]]);
    expect(E.moveKeyframe(l, 5, 7)).toBe(true);
    expect(spans(l)).toEqual([[0, 7], [7, 3]]);
    expect(l.keyframes[1].elements[0].id).toBe('b');
    E.moveKeyframe(l, 7, 12);
    expect(spans(l)).toEqual([[0, 12], [12, 1]]);
  });
  it('reverses frames, turning tweens around', () => {
    const l = layer([[0, 3, [inst('i', 's', 0, 0)], { tween: { type: 'classic', ease: 50 } }], [3, 7, [inst('i', 's', 90, 0)]]]);
    E.reverseFrames(null, tlOf(l), l, 0, 10);
    // Holds 90, then tweens back to 0 on the last frame.
    expect(spans(l)).toEqual([[0, 6], [6, 3], [9, 1]]);
    expect(l.keyframes.map((k) => xOf(k.elements[0]))).toEqual([90, 90, 0]);
    expect(l.keyframes[1].tween?.ease).toBe(-50);
    expect(l.keyframes[0].tween).toBeUndefined();
    expect(xOf(evalLayer(tlOf(l), l, 9).items[0].el)).toBe(0);
    expect(xOf(evalLayer(tlOf(l), l, 3).items[0].el)).toBe(90);
    const m = layer([[0, 2, [inst('i', 's', 0, 0)], { tween: { type: 'classic', ease: 50 } }], [2, 2, [inst('i', 's', 10, 0)]], [4, 1, [inst('i', 's', 20, 0)]]]);
    E.reverseFrames(null, tlOf(m), m, 0, 5);
    expect(m.keyframes.map((k) => xOf(k.elements[0]))).toEqual([20, 10, 0]);
    expect(m.keyframes[1].tween?.ease).toBe(-50);
  });
  it('copies and pastes frames (overwrite and insert), with fresh element ids', () => {
    const src = layer([[0, 2, [shape('a')]], [2, 2, [shape('b')]]], { id: 'S' });
    const dst = layer([[0, 6, [shape('c')]]], { id: 'D' });
    const tl = tlOf(src, dst);
    const clip = E.copyFrames(null, tl, ['S'], 1, 3);
    expect(clip.length).toBe(2);
    expect(clip.layers[0].keyframes.map((k) => [k.at, k.duration])).toEqual([[0, 1], [1, 1]]);
    E.pasteFrames(null, tl, 1, 2, clip, true);
    expect(spans(dst)).toEqual([[0, 2], [2, 1], [3, 1], [4, 2]]);
    expect(dst.keyframes[1].elements[0].id).not.toBe('a');
    expect(dst.keyframes[3].elements[0].id).toBe('c');
    E.pasteFrames(null, tl, 1, 0, clip, false);
    expect(spans(dst)[0]).toEqual([0, 1]);
    expect(E.layerEnd(dst)).toBe(8);
    // More clip layers than layers below: new ones are added.
    const two = E.copyFrames(null, tl, ['S', 'D'], 0, 2);
    E.pasteFrames(null, tl, 1, 0, two, true);
    expect(tl.layers).toHaveLength(3);
  });
  it('clears frames and converts to keyframes', () => {
    const l = layer([[0, 6, [shape('a')]]]);
    const tl = tlOf(l);
    E.clearFrames(null, tl, l, 2, 2);
    expect(spans(l)).toEqual([[0, 2], [2, 2], [4, 2]]);
    expect(l.keyframes[1].elements).toEqual([]);
    expect(l.keyframes[2].elements[0].id).toBe('a');
    const k = layer([[0, 4, [shape('a')]]]);
    E.convertToKeyframes(null, tlOf(k), k, 1, 2);
    expect(spans(k)).toEqual([[0, 1], [1, 1], [2, 1], [3, 1]]);
  });
});

describe('layers and symbols', () => {
  it('adds, moves, duplicates and deletes layers; masked layers stay under masks', () => {
    const tl: AnimTimeline = { layers: [layer([[0, 8, [shape('a')]]], { id: 'A', name: 'Layer 1' })] };
    const m = E.addLayer(tl, 0, 'mask');
    expect(tl.layers[0].id).toBe(m.id);
    expect(E.layerEnd(m)).toBe(8);
    tl.layers[1].kind = 'masked';
    E.moveLayer(tl, 'A', 0);
    expect(tl.layers[0].id).toBe('A');
    expect(tl.layers[0].kind).toBe('normal');
    const d = E.duplicateLayer(tl, 'A')!;
    expect(d.name).toBe('Layer 1 copy');
    expect(d.keyframes[0].elements[0].id).not.toBe('a');
    E.deleteLayers(tl, tl.layers.map((l) => l.id));
    expect(tl.layers).toHaveLength(1);
    expect(E.uniqueName(['Symbol 1', 'Symbol 2'], 'Symbol 1')).toBe('Symbol 3');
    expect(E.uniqueName(['Layer 1'], 'Layer', true)).toBe('Layer 2');
  });
  it('groups, ungroups and arranges', () => {
    const list: AnimElement[] = [shape('a'), shape('b'), shape('c')];
    E.arrange(list, ['a'], 'front');
    expect(list.map((e) => e.id)).toEqual(['b', 'c', 'a']);
    E.arrange(list, ['a'], 'backward');
    expect(list.map((e) => e.id)).toEqual(['b', 'a', 'c']);
    const g = E.group(list, ['b', 'a'])!;
    expect(list.map((e) => e.id)).toEqual([g.id, 'c']);
    (g as any).matrix = [1, 0, 0, 1, 10, 0];
    E.ungroup(list, [g.id]);
    expect(list.map((e) => e.id)).toEqual(['b', 'a', 'c']);
    expect(xOf(list[0])).toBe(10);
  });
  it('converts to a symbol around a registration point, and breaks it apart again', () => {
    const a = anim([layer([[0, 1, [shape('a', rectPath(100, 50, 20, 20)), shape('b')]]])]);
    const list = a.timeline.layers[0].keyframes[0].elements;
    const r = E.convertToSymbol(a, list, ['a'], 'Box', 'movieclip', [110, 60])!;
    expect(a.library).toHaveLength(1);
    expect(list.map((e) => e.kind)).toEqual(['instance', 'shape']);
    expect(xOf(r.instance)).toBe(110);
    const inner = r.symbol.timeline.layers[0].keyframes[0].elements[0] as any;
    expect(inner.matrix[4]).toBe(-110);
    expect(E.symbolUses(a, r.symbol.id)).toBe(1);
    const parts = E.breakApart(a, r.instance);
    expect(parts).toHaveLength(1);
    expect((parts[0] as any).matrix[4]).toBeCloseTo(0);
    const dup = E.duplicateSymbol(a, r.symbol.id)!;
    expect(dup.name).toBe('Box copy');
    expect(E.wouldNest(a, r.symbol.id, r.symbol.id)).toBe(true);
    expect(E.wouldNest(a, dup.id, r.symbol.id)).toBe(false);
    E.deleteSymbols(a, [r.symbol.id]);
    expect(list.map((e) => e.kind)).toEqual(['shape']);
  });
  it('distributes elements to layers of their own', () => {
    const sym = { id: 's', name: 'Ball', kind: 'graphic' as const, timeline: { layers: [layer([[0, 1, []]])] } };
    const a = anim([layer([[0, 2, []], [2, 3, [inst('x', 's'), shape('y')]]], { id: 'L' })], [sym]);
    const made = E.distributeToLayers(a, a.timeline, 'L', 3, ['x', 'y']);
    expect(made.map((l) => l.name)).toEqual(['Layer 2', 'Ball']);
    expect(a.timeline.layers.map((l) => l.id).slice(0, 1)).toEqual(['L']);
    expect(spans(made[1])).toEqual([[0, 2], [2, 3]]);
    expect(a.timeline.layers[0].keyframes[1].elements).toEqual([]);
  });
});
