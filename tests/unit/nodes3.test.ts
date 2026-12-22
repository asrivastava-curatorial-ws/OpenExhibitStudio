// The 2.0 gap-closing operators that need no GPU: CHOPs (shaping, time, sequencer, file input,
// audio without a sound card), DATs, SOPs (shapes, editing, curves, booleans), keyframes of the
// Animation COMP, blob finding, and the POP family's registration.

import { beforeAll, describe, expect, it } from 'vitest';
import type { Op, OpFamily } from '../../src/shared/model';

let OPS: Record<string, any>;
let NetworkRuntime: any;
let sops3: typeof import('../../src/engine/nodes/sops3');
let anim: typeof import('../../src/engine/nodes/anim');
let chops3: typeof import('../../src/engine/nodes/chops3');
let tracking: typeof import('../../src/engine/nodes/tracking');

beforeAll(async () => {
  await import('../../src/engine/layers/index');
  const m = await import('../../src/engine/nodes/index');
  OPS = m.OPS;
  NetworkRuntime = m.NetworkRuntime;
  sops3 = await import('../../src/engine/nodes/sops3');
  anim = await import('../../src/engine/nodes/anim');
  chops3 = await import('../../src/engine/nodes/chops3');
  tracking = await import('../../src/engine/nodes/tracking');
});

let n = 0;
function op(type: string, params: Record<string, any> = {}, inputs: string[] = [], extra: Partial<Op> = {}): Op {
  const def = OPS[type];
  if (!def) throw new Error(`no operator ${type}`);
  const p: Record<string, any> = {};
  for (const pd of def.params) p[pd.key] = structuredClone(pd.default);
  return { id: `M${++n}`, name: extra.name ?? `${type}${n}`, type, family: def.family as OpFamily, x: 0, y: 0, inputs, params: { ...p, ...params }, ...extra };
}

function net(ops: Op[]) {
  const network = { id: 'NET', name: 'net', resolution: [64, 36] as [number, number], ops };
  const doc = { networks: [network], compositions: [], scenes: [], assets: {}, settings: {} };
  const live: any = { doc: () => doc, params: () => ({}), frame: 0, t: 0, host: {}, audio: () => ({ bands: { level: 0, bass: 0, mid: 0, high: 0 }, spectrum: { image: { data: new Float32Array(128) } } }) };
  const bridge = { primary: true, vars: () => ({}), channels: () => ({}), setVar() {}, emit() {}, output() {}, setParam() {}, controls: () => ({}), act() {} };
  const rt = new NetworkRuntime(network, live, bridge);
  let t = 0;
  const check = (o: Op) => { if (rt.state(o.id).error) throw new Error(`${o.type}: ${rt.state(o.id).error}`); };
  return {
    rt,
    step(dt = 1 / 60) { t += dt; rt.end(); rt.begin(t * 1000, dt); for (const id of rt.byId.keys()) rt.cook(id); },
    chans(o: Op): Record<string, any> {
      const c = rt.cook(o.id)?.chans;
      check(o);
      return c ? Object.fromEntries(c.names.map((k: string, i: number) => [k, c.values[i].length === 1 ? c.values[i][0] : Array.from(c.values[i])])) : {};
    },
    rows(o: Op) { const r = rt.cook(o.id); check(o); return r?.table?.rows; },
    geo(o: Op) { const r = rt.cook(o.id); check(o); return r?.geo; },
  };
}

const constant = (vals: Record<string, number>) => op('constantchop', Object.fromEntries(Object.entries(vals).flatMap(([k, v], i) => [[`name${i}`, k], [`value${i}`, v]])));
const pattern = (name: string, shape = 'line', length = 8) => op('pattern', { shape, length, name, cycles: 1 });
const table = (rows: string[][]) => op('table', {}, [], { table: rows });
const close = (a: number, b: number, eps = 1e-4) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThan(eps);

describe('about 150 new operators', () => {
  it('are registered, POPs as a seventh family, each with labelled parameters', () => {
    const fresh = ['channelmix', 'rgbtohsv', 'hsvtorgb', 'lumalevel', 'rgbkey', 'functiontop', 'screen', 'under', 'inside', 'outside', 'layermix', 'antialias', 'convolve', 'emboss', 'sharpen', 'slopetop', 'pixelate', 'posterize', 'dither', 'vignette',
      'radialblur', 'directionalblur', 'chromatic', 'lens', 'remap', 'projection', 'linetop', 'polygontop', 'patterntop', 'cellstop', 'corners', 'glslmulti', 'timemachine', 'opticalflow', 'moviefileout',
      'angle', 'blendchop', 'copychop', 'cycle', 'deletechop', 'reorderchop', 'replace', 'shift', 'sortchop', 'splice', 'scurve', 'transformchop', 'lag', 'pulse', 'record', 'gesture', 'sequencer', 'feedbackchop', 'parameterchop', 'objectchop', 'performchop', 'fileinchop',
      'joystick', 'tablet', 'multitouch', 'motionchop', 'audiofilein', 'audioplay', 'audiooscillator', 'audiodevicein', 'audiofilter', 'audioeq', 'audiodynamics', 'audiodelay', 'audioreverb', 'audiomix', 'audiospectrum', 'audiodeviceout',
      'handtrack', 'posetrack', 'facetrack', 'blobtrack', 'poptochop',
      'rectanglesop', 'superquad', 'lsystem', 'textsop', 'metaball', 'terrain', 'align', 'blendsop', 'booleansop', 'clipsop', 'convertsop', 'deletesop', 'extrudesop', 'polyreduce', 'projectsop', 'smoothsop', 'mirrorsop', 'magnet', 'lattice', 'sortsop',
      'resamplesop', 'carve', 'skin', 'linethick', 'trailsop', 'tracesop', 'wireframesop', 'poptosop',
      'xmldat', 'insertdat', 'reorderdat', 'switchdat', 'joindat', 'aggregatedat', 'infodat', 'errordat', 'lambertmat', 'physicalmat', 'linemat', 'depthmat', 'shadowmat', 'spritemat',
      'pointgen', 'soptopop', 'choptopop', 'toptopop', 'noisepop', 'transformpop', 'randompop', 'colorpop', 'limitpop', 'lookuptexpop', 'glslpop', 'particlepop', 'flockpop', 'trailpop', 'mergepop', 'switchpop', 'nullpop', 'animation'];
    for (const t of fresh) expect(OPS[t], t).toBeTruthy();
    expect(new Set(fresh).size).toBe(fresh.length);
    expect(fresh.length).toBeGreaterThanOrEqual(135);
    expect(Object.values(OPS).filter((d: any) => d.family === 'POP').length).toBeGreaterThanOrEqual(17);
    for (const t of fresh) for (const p of OPS[t].params) expect(p.label, `${t}.${p.key}`).toBeTruthy();
  });
});

describe('CHOPs', () => {
  it('angle, copy, cycle, delete, reorder, replace, shift, sort, splice', () => {
    const deg = constant({ a: 450, b: -90 });
    const ang = op('angle', { from: 'deg', to: 'turn', wrap: 'pos' }, [deg.id]);
    const cp = op('copychop', { copies: 3, add: 10 }, [deg.id]);
    const pat = pattern('p', 'line', 4);
    const cyc = op('cycle', { times: 3, mirror: true }, [pat.id]);
    const del = op('deletechop', { names: 'b' }, [deg.id]);
    const keep = op('deletechop', { names: 'b', keep: true }, [deg.id]);
    const re = op('reorderchop', { method: 'names', names: 'b' }, [deg.id]);
    const other = constant({ b: 7, c: 9 });
    const rep = op('replace', { add: true }, [deg.id, other.id]);
    const sh = op('shift', { offset: 1, wrap: true }, [pat.id]);
    const so = op('sortchop', { order: 'down' }, [pat.id]);
    const sp = op('splice', { at: 2, remove: 1 }, [pat.id, pat.id]);
    const w = net([deg, ang, cp, pat, cyc, del, keep, re, other, rep, sh, so, sp]);
    w.step();
    close(w.chans(ang).a, 0.25);
    close(w.chans(ang).b, 0.75);
    expect(Object.keys(w.chans(cp))).toEqual(['a1', 'b1', 'a2', 'b2', 'a3', 'b3']);
    close(w.chans(cp).a3, 470);
    const p = w.chans(pat).p as number[];
    expect(p.length).toBe(4);
    expect((w.chans(cyc).p as number[]).length).toBe(12);
    close((w.chans(cyc).p as number[])[4], p[3]);
    expect(Object.keys(w.chans(del))).toEqual(['a']);
    expect(Object.keys(w.chans(keep))).toEqual(['b']);
    expect(Object.keys(w.chans(re))).toEqual(['b', 'a']);
    expect(w.chans(rep)).toEqual({ a: 450, b: 7, c: 9 });
    close((w.chans(sh).p as number[])[1], p[0]);
    close((w.chans(so).p as number[])[0], Math.max(...p));
    expect((w.chans(sp).p as number[]).length).toBe(4 - 1 + 4);
  });

  it('blend, S curve and transform', () => {
    const wts = constant({ w1: 1, w2: 3 });
    const a = constant({ x: 0 }), b = constant({ x: 8 });
    const bl = op('blendchop', {}, [wts.id, a.id, b.id]);
    const sc = op('scurve', { length: 5, from: 0, to: 10, shape: 'smooth' });
    const tf = op('transformchop', { t: [1, 2, 3], r: [0, 90, 0], s: [2, 2, 2] });
    const w = net([wts, a, b, bl, sc, tf]);
    w.step();
    close(w.chans(bl).x, 6);
    expect(w.chans(sc).curve).toEqual([0, 1.5625, 5, 8.4375, 10].map((v) => expect.closeTo(v, 4)));
    const t = w.chans(tf);
    close(t.tx, 1); close(t.tz, 3); close(t.ry, 90, 1e-3); close(t.sx, 2);
    close(t.m12, 1); close(t.m0, 0, 1e-6);
  });

  it('lag, pulse, record, gesture and the sequencer follow time', () => {
    const src = constant({ v: 0 });
    const lag = op('lag', { up: 0.5, down: 0.1 }, [src.id]);
    const pl = op('pulse', { interval: 0.1, width: 0 });
    const rec = op('record', { record: true, length: 5 }, [src.id]);
    const seq = op('sequencer', { steps: 'a: 1 2 3 4', bpm: 60, per: 4, global: true });
    const w = net([src, lag, pl, rec, seq]);
    let pulses = 0;
    w.step(1 / 60);
    src.params.value0 = 1;
    for (let i = 0; i < 59; i++) { w.step(1 / 60); pulses += w.chans(pl).pulse; }
    const v = w.chans(lag).v;
    expect(v).toBeGreaterThan(0.8);
    expect(v).toBeLessThan(0.9);
    expect(pulses).toBeGreaterThanOrEqual(9);
    expect(pulses).toBeLessThanOrEqual(10);
    expect((w.chans(rec).v as number[]).length).toBe(5);
    // 60 BPM, 4 steps per beat: after one second it is on step 4 (back to the first value).
    expect(w.chans(seq).step).toBe(0);
    close(w.chans(seq).a, 1);
    const g = op('gesture', { record: true }, [src.id]);
    src.params.value0 = 1;
    const w2 = net([src, g]);
    for (let i = 0; i < 10; i++) w2.step();
    g.params.record = false;
    w2.step();
    expect(w2.chans(g).playing).toBe(1);
  });

  it('parameters, performance and CSV or JSON files as channels', () => {
    const tf = op('transformchop', { t: [4, 5, 6] }, [], { name: 'xf' });
    const par = op('parameterchop', { op: 'xf', names: 't*' });
    const perf = op('performchop');
    const w = net([tf, par, perf]);
    w.step();
    expect(w.chans(par)).toEqual({ tx: 4, ty: 5, tz: 6 });
    expect(w.chans(perf).fps).toBeGreaterThan(0);
    const csv = chops3.parseChannels('x,y\n1,2\n3,4\n', true);
    expect(csv.names).toEqual(['x', 'y']);
    expect(Array.from(csv.values[1])).toEqual([2, 4]);
    const json = chops3.parseChannels('[{"a": 1, "b": "x"}, {"a": 2}]', true);
    expect(json.names).toEqual(['a']);
    expect(chops3.parseChannels('[1,2,3]', true).values[0].length).toBe(3);
    expect(chops3.nameMatch('a* b?')('apple')).toBe(true);
    expect(chops3.nameMatch('a* b?')('bob')).toBe(false);
  });

  it('inputs and audio cook quietly without devices', () => {
    const ops = ['joystick', 'tablet', 'multitouch', 'motionchop', 'audiofilein', 'audioplay', 'audiooscillator', 'audiodevicein', 'audiospectrum'].map((t) => op(t));
    const filt = op('audiofilter', {}, [ops[6].id]);
    const out = op('audiodeviceout', {}, [filt.id]);
    const w = net([...ops, filt, out]);
    w.step();
    expect(w.chans(ops[0]).connected).toBe(0);
    expect(w.chans(ops[2]).count).toBe(0);
    expect(w.chans(out).level).toBe(0);
    expect((w.chans(ops[8]).spectrum as number[]).length).toBe(64);
  });
});

describe('keyframes', () => {
  it('ease between keys; smooth keys pass through without overshoot at turns', () => {
    const k = [{ t: 0, v: 0, ease: 'linear' as const }, { t: 1, v: 10, ease: 'step' as const }, { t: 2, v: 20, ease: 'easeinout' as const }, { t: 3, v: 0 }];
    close(anim.animValue(k, 0.5), 5);
    close(anim.animValue(k, 1.5), 10);
    close(anim.animValue(k, 2.5), 10);
    close(anim.animValue(k, -1), 0);
    close(anim.animValue(k, 9), 0);
    const s = [{ t: 0, v: 0 }, { t: 1, v: 1 }, { t: 2, v: 0 }];
    for (let t = 0; t <= 2; t += 0.05) expect(anim.animValue(s, t)).toBeLessThanOrEqual(1 + 1e-9);
    close(anim.animValue(s, 1), 1);
  });

  it('the Animation COMP plays and loops its channels', () => {
    const a = op('animation', { length: 2, loop: true, clock: 'own', speed: 1 }, [], { anim: { channels: [{ name: 'x', keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 2, v: 4, ease: 'linear' }] }] } });
    const w = net([a]);
    for (let i = 0; i < 30; i++) w.step(1 / 30);
    close(w.chans(a).x, 2, 1e-3);
    close(w.chans(a).progress, 0.5, 1e-3);
    for (let i = 0; i < 45; i++) w.step(1 / 30);
    close(w.chans(a).x, 1, 1e-3);
  });
});

describe('DATs', () => {
  it('insert, reorder, switch, join, aggregate, info and errors', () => {
    const t = table([['name', 'hall', 'visits'], ['a', 'north', '3'], ['b', 'south', '10'], ['c', 'north', '4']]);
    const ins = op('insertdat', { what: 'col', at: 1, values: 'id, 1, 2, 3' }, [t.id]);
    const ord = op('reorderdat', { how: 'sort', col: 'visits', down: true }, [t.id]);
    const sw = op('switchdat', { index: 1 }, [t.id, ord.id]);
    const halls = table([['hall', 'floor'], ['north', '1'], ['south', '2']]);
    const jn = op('joindat', { key: 'hall' }, [t.id, halls.id]);
    const ag = op('aggregatedat', { by: 'hall', fn: 'sum', of: 'visits' }, [t.id]);
    const info = op('infodat', { op: t.name });
    const err = op('errordat');
    const w = net([t, ins, ord, sw, halls, jn, ag, info, err]);
    w.step();
    expect(w.rows(ins)![1]).toEqual(['a', '1', 'north', '3']);
    expect(w.rows(ord)!.map((r) => r[0])).toEqual(['name', 'b', 'c', 'a']);
    expect(w.rows(sw)).toEqual(w.rows(ord));
    expect(w.rows(jn)![0]).toEqual(['name', 'hall', 'visits', 'floor']);
    expect(w.rows(jn)![2]).toEqual(['b', 'south', '10', '2']);
    expect(w.rows(ag)).toEqual([['hall', 'sum visits'], ['south', '10'], ['north', '7']]);
    expect(w.rows(info)!.find((r) => r[0] === 'rows')?.[1]).toBe('4');
    expect(w.rows(err)).toEqual([['name', 'type', 'message']]);
  });
});

describe('SOPs', () => {
  it('shapes: rectangle, superquad, L-system, terrain and metaballs', () => {
    const rc = op('rectanglesop', { size: [2, 1], round: 0.2 });
    const out = op('rectanglesop', { size: [2, 1], outline: true });
    const sq = op('superquad', { e1: 0.2, e2: 0.2, rows: 8, cols: 8 });
    const ls = op('lsystem', { iterations: 2 });
    const te = op('terrain', { div: 16, water: 0.3 });
    const mb = op('metaball', { res: 20, balls: 3 });
    const w = net([rc, out, sq, ls, te, mb]);
    w.step();
    expect(w.geo(rc)!.attributes.position.count).toBeGreaterThan(8);
    expect(w.geo(out)!.userData.lines).toBe('strip');
    w.geo(sq)!.computeBoundingBox();
    close(w.geo(sq)!.boundingBox!.max.x, 0.5, 1e-3);
    expect(w.geo(ls)!.userData.lines).toBe('segments');
    expect(w.geo(ls)!.attributes.position.count).toBeGreaterThan(20);
    const ty = Array.from({ length: w.geo(te)!.attributes.position.count }, (_, i) => w.geo(te)!.attributes.position.getY(i));
    close(Math.min(...ty), 0.3 * 0.8, 1e-5);
    expect(w.geo(mb)!.attributes.position.count).toBeGreaterThan(100);
    expect(sops3.lsystem('F', { F: 'F+F' }, 3, 90, 1, 1).length).toBe(8 * 6);
  });

  it('contours of a picture become shapes with holes', () => {
    // A ring: a filled square with a square hole.
    const W = 20, f = new Float32Array(W * W);
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) f[y * W + x] = x >= 3 && x < 17 && y >= 3 && y < 17 && !(x >= 8 && x < 12 && y >= 8 && y < 12) ? 1 : 0;
    const loops = sops3.contours(f, W, W, 0.5);
    expect(loops.length).toBe(2);
    const shapes = sops3.loopsToShapes(loops.map((l) => sops3.simplify(l, 0.1)));
    expect(shapes.length).toBe(1);
    expect(shapes[0].holes.length).toBe(1);
  });

  it('editing: align, blend, boolean, clip, convert, delete, extrude, mirror, magnet, lattice, sort, smooth, project', () => {
    const box = op('box', { size: [1, 1, 1] });
    const al = op('align', { y: 'min' }, [box.id]);
    const big = op('transformsop', { s: [2, 2, 2] }, [box.id]);
    const bl = op('blendsop', { blend: 0.5 }, [box.id, big.id]);
    const sph = op('sphere', { radius: 0.6, rows: 12, cols: 16 });
    const bo = op('booleansop', { op: 'subtract' }, [box.id, sph.id]);
    const cl = op('clipsop', { origin: [0, 0, 0], dir: [0, 1, 0] }, [box.id]);
    const cv = op('convertsop', { to: 'outline' }, [box.id]);
    const del = op('deletesop', { by: 'facing', dir: [0, 1, 0], angle: 10 }, [box.id]);
    const circ = op('rectanglesop', { size: [1, 1], outline: true });
    const ex = op('extrudesop', { depth: 0.5, bevel: 0 }, [circ.id]);
    const mi = op('mirrorsop', { axis: 'x', at: 1 }, [box.id]);
    const mg = op('magnet', { center: [0.5, 0.5, 0.5], radius: 0.5, strength: 0.5, mode: 'toward' }, [sph.id]);
    const lt = op('lattice', { c6: [0, 0, 0], c7: [0.5, 0, 0] }, [box.id]);
    const so = op('sortsop', { by: 'y' }, [sph.id]);
    const sm = op('smoothsop', { iterations: 3 }, [box.id]);
    const grid = op('grid', { size: [4, 4], rows: 4, cols: 4 });
    const flat = op('transformsop', { r: [-90, 0, 0] }, [grid.id]);
    const pr = op('projectsop', { how: 'dir', dir: [0, -1, 0] }, [box.id, flat.id]);
    const w = net([box, al, big, bl, sph, bo, cl, cv, del, circ, ex, mi, mg, lt, so, sm, grid, flat, pr]);
    w.step();
    const bb = (o: Op) => { const g = w.geo(o)!; g.computeBoundingBox(); return g.boundingBox!; };
    close(bb(al).min.y, 0);
    close(bb(bl).max.x, 0.75);
    expect(w.geo(bo)!.attributes.position.count).toBeGreaterThan(w.geo(box)!.attributes.position.count);
    close(bb(cl).min.y, 0, 1e-4);
    close(bb(cl).max.y, 0.5, 1e-4);
    expect(w.geo(cv)!.userData.lines).toBe('segments');
    expect(w.geo(cv)!.attributes.position.count).toBe(24);
    expect(w.geo(del)!.attributes.position.count).toBe(36 - 6);
    close(bb(ex).max.z - bb(ex).min.z, 0.5, 1e-4);
    close(bb(mi).max.x, 2.5);
    expect(w.geo(mi)!.attributes.position.count).toBe(72);
    close(bb(lt).max.x, 1, 1e-4);
    const sy = w.geo(so)!.attributes.position;
    for (let i = 1; i < sy.count; i++) expect(sy.getY(i)).toBeGreaterThanOrEqual(sy.getY(i - 1) - 1e-9);
    expect(w.geo(sm)!.attributes.position.count).toBeGreaterThan(0);
    const py = w.geo(pr)!.attributes.position;
    for (let i = 0; i < py.count; i++) close(py.getY(i), 0, 1e-4);
    void mg;
  });

  it('curves: resample, carve, skin, line thick, trail and wireframe', () => {
    const line = op('line', { from: [0, 0, 0], to: [4, 0, 0], points: 3 });
    const rs = op('resamplesop', { points: 9 }, [line.id]);
    const cv = op('carve', { from: 0, to: 0.5 }, [rs.id]);
    const up = op('transformsop', { t: [0, 1, 0] }, [rs.id]);
    const sk = op('skin', { points: 9, steps: 2 }, [rs.id, up.id]);
    const lt = op('linethick', { width: 0.2 }, [rs.id]);
    const tr = op('trailsop', { length: 4, max: 3 }, [rs.id]);
    const box = op('box');
    const wf = op('wireframesop', { radius: 0.02, sides: 4, joints: false }, [box.id]);
    const w = net([line, rs, cv, up, sk, lt, tr, box, wf]);
    for (let i = 0; i < 5; i++) w.step();
    const p = w.geo(rs)!.attributes.position;
    expect(p.count).toBe(9);
    close(p.getX(1), 0.5);
    const c = w.geo(cv)!;
    c.computeBoundingBox();
    close(c.boundingBox!.max.x, 2, 0.1);
    expect(w.geo(sk)!.index!.count).toBe(8 * 2 * 6);
    expect(w.geo(lt)!.attributes.position.count).toBe(18);
    expect(w.geo(tr)!.attributes.position.count).toBe(3 * 3 * 2);
    expect(w.geo(wf)!.attributes.position.count).toBe(12 * 4 * 6);
  });
});

describe('tracking', () => {
  it('finds bright blobs, largest first', () => {
    const W = 40, H = 20, data = new Uint8ClampedArray(W * H * 4);
    const put = (x0: number, y0: number, s: number) => { for (let y = y0; y < y0 + s; y++) for (let x = x0; x < x0 + s; x++) data.set([255, 255, 255, 255], (y * W + x) * 4); };
    put(2, 2, 4);
    put(20, 8, 8);
    const b = tracking.findBlobs({ data, width: W, height: H }, 0.5, 2, 8);
    expect(b.length).toBe(2);
    close(b[0].x, 24 / W);
    close(b[0].y, 1 - 12 / H);
    close(b[0].area, 64 / (W * H));
    close(b[1].w, 4 / W);
  });
});
