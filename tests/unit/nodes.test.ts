// Node operators that need no GPU (CHOPs, DATs, SOPs, panel COMPs, the I/O bridges' logic),
// cooked in a network runtime with a stand-in renderer.

import { beforeAll, describe, expect, it } from 'vitest';
import type { Op, OpFamily } from '../../src/shared/model';

let OPS: Record<string, any>;
let NetworkRuntime: any;
let io: typeof import('../../src/engine/nodes/io');
let tops2: typeof import('../../src/engine/nodes/tops2');
let chops2: typeof import('../../src/engine/nodes/chops2');
let dats2: typeof import('../../src/engine/nodes/dats2');
let three2: typeof import('../../src/engine/nodes/three2');

beforeAll(async () => {
  // The layers load first, as in the app (they register with the live renderer).
  await import('../../src/engine/layers/index');
  const m = await import('../../src/engine/nodes/index');
  OPS = m.OPS;
  NetworkRuntime = m.NetworkRuntime;
  io = await import('../../src/engine/nodes/io');
  tops2 = await import('../../src/engine/nodes/tops2');
  chops2 = await import('../../src/engine/nodes/chops2');
  dats2 = await import('../../src/engine/nodes/dats2');
  three2 = await import('../../src/engine/nodes/three2');
});

let n = 0;
function op(type: string, params: Record<string, any> = {}, inputs: string[] = [], extra: Partial<Op> = {}): Op {
  const def = OPS[type];
  if (!def) throw new Error(`no operator ${type}`);
  const p: Record<string, any> = {};
  for (const pd of def.params) p[pd.key] = structuredClone(pd.default);
  return { id: `N${++n}`, name: extra.name ?? `${type}${n}`, type, family: def.family as OpFamily, x: 0, y: 0, inputs, params: { ...p, ...params }, ...extra };
}

function net(ops: Op[], o: { params?: Record<string, any>; controls?: Record<string, number>; doc?: Record<string, any>; primary?: boolean } = {}) {
  const network = { id: 'NET', name: 'net', resolution: [64, 36] as [number, number], ops };
  const doc = { networks: [network], compositions: [], scenes: [], assets: {}, settings: {}, ...o.doc };
  const live: any = {
    doc: () => doc, params: () => o.params ?? {}, frame: 0, t: 0, host: {},
    audio: () => ({ bands: { level: 0, bass: 0, mid: 0, high: 0 }, spectrum: { image: { data: new Float32Array(128) } } }),
  };
  const acted: any[] = [];
  const bridge = {
    primary: o.primary ?? true, vars: () => ({}), channels: () => ({}), setVar() {}, emit() {}, output() {}, setParam() {},
    controls: () => o.controls ?? {}, act: (a: any[]) => acted.push(...a),
  };
  const rt = new NetworkRuntime(network, live, bridge);
  let t = 0;
  return {
    rt, acted, doc,
    /** Advances the network by `dt` seconds (a new frame) and cooks every operator, as the editor does. */
    step(dt = 1 / 60) {
      t += dt;
      rt.end();
      rt.begin(t * 1000, dt);
      for (const id of rt.byId.keys()) rt.cook(id);
    },
    chans(o: Op) {
      const c = rt.cook(o.id)?.chans;
      if (rt.state(o.id).error) throw new Error(rt.state(o.id).error);
      return c ? Object.fromEntries(c.names.map((k: string, i: number) => [k, c.values[i].length === 1 ? c.values[i][0] : Array.from(c.values[i])])) : {};
    },
    rows(o: Op) {
      const r = rt.cook(o.id);
      if (rt.state(o.id).error) throw new Error(rt.state(o.id).error);
      return r?.table?.rows ?? r?.text;
    },
    geo(o: Op) {
      const r = rt.cook(o.id);
      if (rt.state(o.id).error) throw new Error(rt.state(o.id).error);
      return r?.geo;
    },
  };
}

const constant = (vals: Record<string, number>) => op('constantchop', Object.fromEntries(Object.entries(vals).flatMap(([k, v], i) => [[`name${i}`, k], [`value${i}`, v]])));
const close = (a: number, b: number, eps = 1e-4) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe('new operators', () => {
  it('are registered in every family, about eighty of them', () => {
    const fresh = ['over', 'add', 'multiply', 'subtract', 'difference', 'matte', 'reorder', 'monochrome', 'lumakey', 'mathtop', 'cornerpin', 'resolution', 'fit', 'layout', 'lumablur', 'normalmap', 'bloom', 'analyze', 'cache', 'choptop', 'streamout',
      'spring', 'slope', 'hold', 'delay', 'trail', 'envelope', 'fan', 'shuffle', 'resample', 'trim', 'join', 'lookupchop', 'switchchop', 'crosschop', 'analyzechop', 'functionchop', 'clock', 'randomchop', 'infochop', 'topto', 'sopto',
      'midiinchop', 'midioutchop', 'oscinchop', 'oscoutchop', 'dmxinchop', 'dmxoutchop', 'timecodechop', 'actionchop',
      'midiindat', 'oscindat', 'serialdat', 'tcpdat', 'udpdat', 'websocketdat', 'keyboardindat', 'nulldat', 'mergedat', 'sortdat', 'transposedat', 'evaluatedat', 'convertdat', 'substitutedat', 'jsondat', 'fifodat', 'opfind', 'assetsdat', 'datexec', 'parexec',
      'polyhedron', 'capsule', 'lathe', 'sweepsop', 'chopsop', 'copysop', 'pointsop', 'subdivide', 'scatter', 'fitsop', 'texturesop', 'particlesop',
      'phongmat', 'toonmat', 'matcapmat', 'wireframemat', 'glslmat', 'envlight', 'knob', 'xypad', 'field', 'radio'];
    for (const t of fresh) expect(OPS[t], t).toBeTruthy();
    expect(fresh.length).toBeGreaterThanOrEqual(80);
    const fams = new Set(fresh.map((t) => OPS[t].family));
    expect([...fams].sort()).toEqual(['CHOP', 'COMP', 'DAT', 'MAT', 'SOP', 'TOP']);
    for (const t of fresh) for (const p of OPS[t].params) expect(p.label, `${t}.${p.key}`).toBeTruthy();
  });
});

describe('CHOPs', () => {
  it('spring overshoots and settles; slope is the speed', () => {
    const src = constant({ x: 0 });
    const sp = op('spring', { k: 60, damping: 3 }, [src.id]);
    const sl = op('slope', {}, [src.id]);
    const w = net([src, sp, sl]);
    w.step();
    w.chans(sp);
    src.params.value0 = 1;
    let peak = 0;
    for (let i = 0; i < 300; i++) {
      w.step();
      peak = Math.max(peak, w.chans(sp).x as number);
    }
    expect(peak).toBeGreaterThan(1.05);
    close(w.chans(sp).x as number, 1, 0.01);
    // Slope: a jump of 2 in one frame of 1/60 s is 120 per second.
    src.params.value0 = 3;
    w.step();
    close(w.chans(sl).x as number, 120, 1e-3);
    w.step();
    close(w.chans(sl).x as number, 0);
  });

  it('hold, delay and trail keep values over time', () => {
    const v = constant({ a: 1 });
    const trig = constant({ t: 0 });
    const hold = op('hold', {}, [v.id, trig.id]);
    const del = op('delay', { seconds: 0.45 }, [v.id]);
    const tr = op('trail', { window: 1, samples: 11 }, [v.id]);
    const w = net([v, trig, hold, del, tr]);
    w.step(0.1);
    expect(w.chans(hold).a).toBe(1);
    v.params.value0 = 5;
    w.step(0.1);
    expect(w.chans(hold).a).toBe(1);
    trig.params.value0 = 1;
    w.step(0.1);
    expect(w.chans(hold).a).toBe(5);
    v.params.value0 = 7;
    w.step(0.1);
    expect(w.chans(hold).a).toBe(5);
    // 0.45 s ago (0.1 s steps): values were 1, 5, 5, 7, 7 …
    for (let i = 0; i < 3; i++) w.step(0.1);
    expect(w.chans(del).a).toBe(5);
    w.step(0.1);
    w.step(0.1);
    expect(w.chans(del).a).toBe(7);
    const trail = w.chans(tr).a as number[];
    expect(trail.length).toBe(11);
    expect(trail[10]).toBe(7);
  });

  it('envelope, fan, shuffle, resample, trim, join and analyze reshape channels', () => {
    const pat = op('pattern', { shape: 'line', length: 5, amp: 4 });
    const env = op('envelope', { over: 'samples', method: 'peak' }, [pat.id]);
    const rs = op('resample', { samples: 9 }, [pat.id]);
    const tm = op('trim', { unit: 'index', start: 1, end: 3 }, [pat.id]);
    const jn = op('join', {}, [pat.id, pat.id]);
    const an = op('analyzechop', { fn: 'argmax' }, [pat.id]);
    const sh = op('shuffle', { mode: 'split' }, [pat.id]);
    const idx = constant({ i: 2 });
    const fo = op('fan', { count: 4 }, [idx.id]);
    const fi = op('fan', { mode: 'in' }, [fo.id]);
    const w = net([pat, env, rs, tm, jn, an, sh, idx, fo, fi]);
    w.step();
    expect(w.chans(env).chan1).toBe(4);
    expect((w.chans(rs).chan1 as number[]).length).toBe(9);
    close((w.chans(rs).chan1 as number[])[1], 0.5);
    expect(w.chans(tm).chan1).toEqual([1, 2, 3]);
    expect((w.chans(jn).chan1 as number[]).length).toBe(10);
    expect(w.chans(an).chan1).toBe(4);
    expect(Object.keys(w.chans(sh))).toEqual(['chan1_0', 'chan1_1', 'chan1_2', 'chan1_3', 'chan1_4']);
    expect(w.chans(fo)).toEqual({ chan0: 0, chan1: 0, chan2: 1, chan3: 0 });
    expect(w.chans(fi)).toEqual({ index: 2 });
  });

  it('lookup, switch, cross and function', () => {
    const at = constant({ p: 0.5 });
    const curve = op('pattern', { shape: 'line', length: 3, amp: 10 });
    const lk = op('lookupchop', {}, [at.id, curve.id]);
    const a = constant({ v: 0 }), b = constant({ v: 10 });
    const sw = op('switchchop', { index: 1 }, [a.id, b.id]);
    const cr = op('crosschop', { cross: 0.25 }, [a.id, b.id]);
    const ang = constant({ deg: 90 });
    const fn = op('functionchop', { fn: 'sin', degrees: true }, [ang.id]);
    const w = net([at, curve, lk, a, b, sw, cr, ang, fn]);
    w.step();
    close(w.chans(lk).chan1 as number, 5);
    expect(w.chans(sw).v).toBe(10);
    close(w.chans(cr).v as number, 2.5);
    close(w.chans(fn).deg as number, 1);
    close(chops2.applyFunction('atan2', 1, 1, { degrees: true }), 45);
    close(chops2.applyFunction('log', 8, 0, { base: 2 }), 3);
  });

  it('clock, random and info', () => {
    const clk = op('clock');
    const rnd = op('randomchop', { channels: 3, min: 1, max: 6, integer: true, seed: 4 });
    const inf = op('infochop', { target: '' });
    const w = net([clk, rnd, inf]);
    w.step();
    const c = w.chans(clk);
    expect(c.year).toBeGreaterThanOrEqual(2024);
    expect(c.hour).toBeGreaterThanOrEqual(0);
    const r1 = w.chans(rnd);
    for (const v of Object.values(r1)) expect(Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 6).toBe(true);
    // Same seed, same values; New gives new ones.
    w.step();
    expect(w.chans(rnd)).toEqual(r1);
    w.rt.api(rnd).pulse('next');
    w.step();
    expect(w.chans(rnd)).not.toEqual(r1);
    inf.params.target = rnd.name;
    w.step();
    expect(w.chans(inf).channels).toBe(3);
    expect(w.chans(inf).operators).toBe(3);
  });

  it('SOP to CHOP gives point positions', () => {
    const box = op('box');
    const so = op('sopto', {}, [box.id]);
    const w = net([box, so]);
    w.step();
    const c = w.chans(so);
    expect((c.tx as number[]).length).toBe(24);
    expect(Math.max(...(c.tx as number[]))).toBe(0.5);
  });
});

describe('I/O bridges', () => {
  it('MIDI in names notes and controllers; MIDI out builds messages', () => {
    const seen = { 'midi:note:1:60': 1, 'midi:note:2:61': 0.5, 'midi:cc:1:7': 0.25, 'midi:pb:3': 0.75 };
    expect(io.midiChannels(seen, { channel: 0, kind: 'both', from: 60, to: 61, names: 'short' }).names).toEqual(['n60', 'n61', 'c60', 'c61']);
    const any = io.midiChannels(seen, { channel: 0, kind: 'notes', from: 60, to: 61, names: 'short' });
    expect(Array.from(any.values.map((v) => v[0]))).toEqual([1, 0.5]);
    const ch1 = io.midiChannels(seen, { channel: 1, kind: 'controllers', from: 7, to: 7, names: 'channel' });
    expect(ch1.names).toEqual(['ch1c7']);
    expect(ch1.values[0][0]).toBe(0.25);
    expect(io.midiChannels(seen, { channel: 0, kind: 'bend', from: 0, to: 0, names: 'short' }).values[0][0]).toBe(0.75);
    const o = { mode: 'auto', channel: 2, first: 1, range: '1' };
    expect(io.midiMessage('c7', 0, 1, o)).toEqual([0xb1, 7, 127]);
    expect(io.midiMessage('n60', 0, 0.5, o)).toEqual([0x91, 60, 64]);
    expect(io.midiMessage('n60', 0, 0, o)).toEqual([0x81, 60, 0]);
    expect(io.midiMessage('bend', 0, 0.5, o)).toEqual([0xe1, 0, 64]);
    expect(io.midiMessage('anything', 3, 64, { mode: 'cc', channel: 1, first: 20, range: '127' })).toEqual([0xb0, 23, 64]);
    expect(io.midiMessage('volume', 0, 1, o)).toBeNull();
  });

  it('OSC messages and DMX levels', () => {
    const c = { names: ['a', 'b'], values: [Float32Array.of(0.5), Float32Array.of(2, 3)] };
    expect(io.oscMessages(c, { prefix: '/x/', mode: 'each', ints: true })).toEqual([{ address: '/x/a', args: [0.5] }, { address: '/x/b', args: [{ int: 2 }] }]);
    expect(io.oscMessages(c, { prefix: '/x', mode: 'all', ints: false })).toEqual([{ address: '/x', args: [0.5, 2] }]);
    expect(io.oscMessages(c, { prefix: '/x', mode: 'samples', ints: false })[1].args).toEqual([2, 3]);
    // Channel 512 is the last of a universe: the next value goes to channel 1 of the next one.
    const lv = io.dmxLevels({ names: ['r', 'g'], values: [Float32Array.of(1), Float32Array.of(0.5)] }, { universe: 2, start: 512, layout: 'channels', range: '1', fine: false });
    expect([...lv.keys()]).toEqual([2, 3]);
    expect(lv.get(2)![511]).toBe(255);
    expect(lv.get(2)![510]).toBe(0);
    expect(lv.get(3)![0]).toBe(128);
    const fine = io.dmxLevels({ names: ['x'], values: [Float32Array.of(0.5)] }, { universe: 0, start: 1, layout: 'channels', range: '1', fine: true });
    expect(Array.from(fine.get(0)!.subarray(0, 2))).toEqual([128, 0]);
    const samples = io.dmxLevels({ names: ['x'], values: [Float32Array.of(0, 255, 51)] }, { universe: 0, start: 10, layout: 'samples', range: '255', fine: false });
    expect(Array.from(samples.get(0)!.subarray(9, 12))).toEqual([0, 255, 51]);
  });

  it('In CHOPs read MIDI, OSC and DMX controls seen by the core', () => {
    const mi = op('midiinchop', { kind: 'both', from: 60, to: 60 });
    const oi = op('oscinchop', { prefix: '/deck' });
    const di = op('dmxinchop', { universe: 1, start: 3, count: 2, range: '255' });
    const w = net([mi, oi, di], { controls: { 'midi:note:1:60': 0.5, 'osc:/deck/fader1': 0.7, 'osc:/other': 1, 'dmx:1:3': 1, 'dmx:1:4': 0.2 } });
    w.step();
    expect(w.chans(mi)).toEqual({ n60: 0.5, c60: 0 });
    close(w.chans(oi).fader1 as number, 0.7);
    expect(Object.keys(w.chans(oi))).toEqual(['fader1']);
    expect(w.chans(di)).toEqual({ ch3: 255, ch4: 51 });
  });

  it('MIDI and OSC In DATs log new messages and call onReceive', () => {
    const md = op('midiindat', { script: 'function onReceive(kind, ch, num, v) { exhibit.emit(kind, num); }' });
    const od = op('oscindat', { prefix: '/a' });
    const w = net([md, od]);
    w.step();
    w.rows(md);
    w.rows(od);
    io.noteControl('midi:cc:1:7', 0.5);
    io.noteControl('osc:/a/b', 3);
    io.noteControl('osc:/z', 1);
    w.step();
    expect((w.rows(md) as string[][]).slice(1).map((r) => r.slice(1))).toEqual([['controller', '1', '7', '0.5']]);
    expect((w.rows(od) as string[][]).slice(1).map((r) => r.slice(1))).toEqual([['/a/b', '3']]);
    w.step();
    expect((w.rows(od) as string[][]).length).toBe(2);
  });

  it('Timecode CHOP reads the show timecode and asks the core to play and locate', () => {
    const tc = op('timecodechop', { to: '00:01:00:00' });
    const w = net([tc], { params: { timecode: { src: 'internal', run: true, tc: 3600 + 2.5, at: 0, fps: 25, df: false } } });
    w.step(1);
    const c = w.chans(tc);
    expect(c.running).toBe(1);
    close(c.seconds as number, 3603.5);
    expect([c.hours, c.minutes, c.secs, c.frames]).toEqual([1, 0, 3, 12]);
    w.rt.api(tc).pulse('play');
    w.rt.api(tc).pulse('locate');
    w.step();
    w.chans(tc);
    expect(w.acted).toEqual([{ type: 'timecode', op: 'play' }, { type: 'timecode', op: 'locate', at: 60 }]);
  });

  it('Exhibit Action CHOP runs actions when its channel goes on', () => {
    const btn = constant({ b: 0 });
    const ac = op('actionchop', { action: 'column', target: 'Show', value: '2' }, [btn.id]);
    const w = net([btn, ac], { doc: { compositions: [{ id: 'C1', name: 'Show', layers: [{ id: 'L1', name: 'Layer 1' }] }] } });
    w.step();
    w.chans(ac);
    btn.params.value0 = 1;
    w.step();
    expect(w.chans(ac).fired).toBe(1);
    w.step();
    expect(w.chans(ac).fired).toBe(1);
    expect(w.acted).toEqual([{ type: 'mixer', comp: 'C1', op: 'column', column: 2 }]);
    expect(io.actionsFor('emit', 'hello', '', 0.5, null)).toEqual([{ type: 'emit', event: 'hello', value: { value: 0.5 } }]);
    expect(io.actionsFor('next', 'Show/Layer 1', '', 1, { compositions: [{ id: 'C1', name: 'Show', layers: [{ id: 'L1', name: 'Layer 1' }] }] })).toEqual([{ type: 'mixer', comp: 'C1', op: 'next', layer: 'L1' }]);
    expect(io.actionsFor('webhook', 'ftp://x', '', 1, null)).toEqual([]);
    expect(io.actionsFor('json', '', '[{"type":"reset"}]', 1, null)).toEqual([{ type: 'reset' }]);
  });

  it('only the main renderer sends', () => {
    const btn = constant({ b: 1 });
    const ac = op('actionchop', { action: 'emit', target: 'x' }, [btn.id]);
    const w = net([btn, ac], { primary: false });
    w.step();
    w.chans(ac);
    btn.params.value0 = 0;
    w.step();
    w.chans(ac);
    btn.params.value0 = 1;
    w.step();
    w.chans(ac);
    expect(w.acted).toEqual([]);
  });
});

describe('DATs', () => {
  const table = (rows: string[][], name?: string) => op('table', {}, [], { table: rows, name });

  it('merge, sort, transpose, convert, substitute', () => {
    const a = table([['name', 'n'], ['b', '10'], ['a', '9']]);
    const b = table([['name', 'n'], ['c', '1']]);
    const mg = op('mergedat', {}, [a.id, b.id]);
    const so = op('sortdat', { column: 'n' }, [mg.id]);
    const tp = op('transposedat', {}, [so.id]);
    const cv = op('convertdat', { to: 'text', sep: 'comma' }, [so.id]);
    const back = op('convertdat', { to: 'table', sep: 'comma' }, [cv.id]);
    const sub = op('substitutedat', { find: 'a', replace: 'A' }, [so.id]);
    const w = net([a, b, mg, so, tp, cv, back, sub]);
    w.step();
    expect(w.rows(mg)).toEqual([['name', 'n'], ['b', '10'], ['a', '9'], ['c', '1']]);
    expect(w.rows(so)).toEqual([['name', 'n'], ['c', '1'], ['a', '9'], ['b', '10']]);
    expect(w.rows(tp)).toEqual([['name', 'c', 'a', 'b'], ['n', '1', '9', '10']]);
    expect(w.rows(cv)).toBe('name,n\nc,1\na,9\nb,10');
    expect(w.rows(back)).toEqual(w.rows(so));
    expect((w.rows(sub) as string[][])[0]).toEqual(['nAme', 'n']);
  });

  it('evaluate, JSON and FIFO', () => {
    const t = table([['expr'], ['1 + 2'], ['=Math.max(4, 7)'], ['plain text']]);
    const ev = op('evaluatedat', {}, [t.id]);
    const ev2 = op('evaluatedat', { cells: 'equals' }, [t.id]);
    const js = op('jsondat', { path: 'items.*.name' });
    const js2 = op('jsondat', { path: 'items' });
    const fifo = op('fifodat', { rows: 2, watch: false });
    const w = net([t, ev, ev2, js, js2, fifo]);
    w.step();
    expect(w.rows(ev)).toEqual([['expr'], ['3'], ['=Math.max(4, 7)'], ['plain text']]);
    expect(w.rows(ev2)).toEqual([['expr'], ['1 + 2'], ['7'], ['plain text']]);
    expect(w.rows(js)).toEqual([['a'], ['b']]);
    expect(w.rows(js2)).toEqual([['name', 'value'], ['a', '1'], ['b', '2']]);
    expect(dats2.jsonPath({ a: { b: [5, 6] } }, 'a.b[1]')).toBe(6);
    const api = w.rt.api(fifo);
    api.appendRow(['x', 1]);
    api.append('y');
    api.appendRow(['z']);
    w.step();
    expect(w.rows(fifo)).toEqual([['y'], ['z']]);
    api.clear();
    w.step();
    expect(w.rows(fifo)).toEqual([]);
  });

  it('OP Find, Assets, DAT Execute and Parameter Execute', () => {
    const lfo = op('lfo', {}, [], { name: 'wave' });
    const t = table([['a']], 'data');
    const find = op('opfind', { family: 'CHOP' });
    const assets = op('assetsdat', { kinds: 'image' });
    const dx = op('datexec', { dat: 'data', script: 'function onChange(dat) { exhibit.emit("changed", dat.numRows); }' });
    const px = op('parexec', { target: 'wave', names: 'frequency', script: 'function onValueChange(name, v, prev) { exhibit.emit(name, v); }' });
    const w = net([lfo, t, find, assets, dx, px], { doc: { assets: { A1: { id: 'A1', name: 'b.png', kind: 'image', size: 10 }, A2: { id: 'A2', name: 'a.mp4', kind: 'video', size: 5 } } } });
    const emitted: unknown[] = [];
    w.rt.bridge.emit = (name: string, v: unknown) => emitted.push([name, v]);
    w.step();
    expect(w.rows(find)).toEqual([['name', 'type', 'family', 'path', 'error'], ['wave', 'LFO', 'CHOP', '/wave', '0']]);
    expect((w.rows(assets) as string[][]).map((r) => r[1])).toEqual(['name', 'b.png']);
    w.rt.datOverrides.set(t.id, { table: [['a'], ['b']] });
    lfo.params.frequency = 3;
    w.step();
    expect(emitted).toEqual([['changed', 2], ['frequency', 3]]);
  });
});

describe('SOPs', () => {
  it('shapes: polyhedron, capsule, lathe, sweep and CHOP to SOP', () => {
    const ico = op('polyhedron', { detail: 1 });
    const cap = op('capsule');
    const lat = op('lathe', { segments: 8 });
    const pat = op('pattern', { shape: 'sine', length: 20, name: 'ty' });
    const line = op('pattern', { shape: 'line', length: 20, name: 'tx' });
    const mg = op('merge', {}, [line.id, pat.id]);
    const cs = op('chopsop', {}, [mg.id]);
    const sw = op('sweepsop', { segments: 32, sides: 6 }, [cs.id]);
    const w = net([ico, cap, lat, pat, line, mg, cs, sw]);
    w.step();
    expect(w.geo(ico).attributes.position.count).toBe(240);
    expect(w.geo(cap).attributes.position.count).toBeGreaterThan(100);
    expect(w.geo(lat).attributes.position.count).toBe(9 * 7);
    expect(w.geo(cs).attributes.position.count).toBe(20);
    expect(w.geo(sw).attributes.position.count).toBe(33 * 7);
  });

  it('copy, point, subdivide, scatter, fit and texture', () => {
    const box = op('box');
    const cp = op('copysop', { copies: 3, t: [2, 0, 0] }, [box.id]);
    const pt = op('pointsop', { ex: 'x * 2', ey: 'y', ez: 'z' }, [box.id]);
    const sd = op('subdivide', { times: 2 }, [box.id]);
    const sc = op('scatter', { count: 50, seed: 3 }, [box.id]);
    const big = op('transformsop', { scale: 10 }, [box.id]);
    const ft = op('fitsop', { size: 2, ground: true }, [big.id]);
    const tx = op('texturesop', { project: 'top' }, [box.id]);
    const w = net([box, cp, pt, sd, sc, big, ft, tx]);
    w.step();
    expect(w.geo(cp).attributes.position.count).toBe(36 * 3);
    w.geo(cp).computeBoundingBox();
    close(w.geo(cp).boundingBox.max.x, 4.5);
    w.geo(pt).computeBoundingBox();
    close(w.geo(pt).boundingBox.max.x, 1);
    expect(w.geo(sd).attributes.position.count).toBe(36 * 16);
    const s1 = Array.from(w.geo(sc).attributes.position.array as Float32Array);
    expect(s1.length).toBe(150);
    expect(s1.every((v) => Math.abs(v) <= 0.5 + 1e-6)).toBe(true);
    w.geo(ft).computeBoundingBox();
    close(w.geo(ft).boundingBox.min.y, 0);
    close(w.geo(ft).boundingBox.max.y, 2);
    const uv = w.geo(tx).attributes.uv.array as Float32Array;
    expect(Math.min(...uv)).toBe(0);
    expect(Math.max(...uv)).toBe(1);
    // Rounded subdivision puts every point at the same distance.
    const g = three2.subdivide(w.geo(box), 2, true);
    const p = g.attributes.position;
    const d0 = Math.hypot(p.getX(0), p.getY(0), p.getZ(0));
    for (let i = 0; i < p.count; i += 37) close(Math.hypot(p.getX(i), p.getY(i), p.getZ(i)), d0);
  });

  it('point expressions follow time; particles are born, fall and die', () => {
    const grid = op('grid', { rows: 1, cols: 1 });
    const pt = op('pointsop', { ex: 'x', ey: 'y', ez: 'time' }, [grid.id]);
    const ps = op('particlesop', { rate: 100, life: 0.5, max: 1000, vel: [0, 0, 0], random: 0, gravity: [0, -10, 0], drag: 0, turbulence: 0 });
    const w = net([grid, pt, ps]);
    w.step(0.1);
    const z1 = w.geo(pt).attributes.position.getZ(0);
    w.step(0.1);
    close(w.geo(pt).attributes.position.getZ(0) - z1, 0.1, 1e-6);
    for (let i = 0; i < 4; i++) w.step(0.1);
    const g = w.geo(ps);
    // About 50 alive (100 a second for half a second), all falling.
    expect(g.drawRange.count).toBeGreaterThan(30);
    expect(g.drawRange.count).toBeLessThan(70);
    let below = 0;
    for (let i = 0; i < g.drawRange.count; i++) if (g.attributes.position.getY(i) < 0) below++;
    expect(below).toBe(g.drawRange.count);
  });
});

describe('MATs, COMPs and shapes of pictures', () => {
  it('materials and panels cook', () => {
    const ph = op('phongmat', { shininess: 50 });
    const tn = op('toonmat', { steps: 4 });
    const wf = op('wireframemat');
    const gl = op('glslmat');
    const kb = op('knob', { value: 0.3 });
    const xy = op('xypad', { x: 0.1, y: 0.9 });
    const fd = op('field', { text: 'hello' });
    const rd = op('radio', { value: 1 });
    const w = net([ph, tn, wf, gl, kb, xy, fd, rd], { params: { [`${xy.id}.x`]: 0.4 } });
    w.step();
    expect(w.rt.cook(ph.id).mat.shininess).toBe(50);
    expect(w.rt.cook(tn.id).mat.gradientMap.image.width).toBe(4);
    expect(w.rt.cook(wf.id).mat.wireframe).toBe(true);
    expect(w.rt.cook(gl.id).mat.isShaderMaterial).toBe(true);
    expect(w.chans(kb).v1).toBeCloseTo(0.3, 6);
    // A live value (from perform mode) wins over the parameter.
    expect(w.chans(xy).x).toBeCloseTo(0.4, 6);
    expect(w.chans(xy).y).toBeCloseTo(0.9, 6);
    expect(w.rt.api(fd).text).toBe('hello');
    expect(w.rt.cook(rd.id).text).toBe('Two');
  });

  it('corner pin maps the corners', () => {
    const q = tops2.squareToQuad([[0.1, 0.2], [0.9, 0.1], [0.8, 0.9], [0.2, 0.7]])!;
    const map = (u: number, v: number) => {
      const w = q[6] * u + q[7] * v + q[8];
      return [(q[0] * u + q[1] * v + q[2]) / w, (q[3] * u + q[4] * v + q[5]) / w];
    };
    const want = [[0.1, 0.2], [0.9, 0.1], [0.8, 0.9], [0.2, 0.7]];
    [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => {
      const [x, y] = map(u, v);
      close(x, want[i][0], 1e-9);
      close(y, want[i][1], 1e-9);
    });
    expect(tops2.squareToQuad([[0, 0], [0, 0], [0, 0], [0, 0]])).toBeNull();
  });

  it('Stream Out operators become output streams', async () => {
    const { nodeStreams } = await import('../../src/shared/model');
    const so = op('streamout', { name: 'Wall', send_ndi: true, fps: 25, resw: 320 });
    const off = op('streamout', { active: false });
    const d: any = { networks: [{ id: 'NET', name: 'Visuals', resolution: [640, 360], ops: [op('base', {}, [], { children: [so, off] })] }] };
    expect(nodeStreams(d)).toEqual([{ id: `nodes-${so.id}`, name: 'Wall', on: true, source: { type: 'network', network: 'NET', op: so.id }, width: 320, height: 360, fps: 25, send: ['omt', 'ndi'] }]);
  });
});

describe('custom parameters, replicators and instancing', () => {
  it('COMPs have parameters of their own, read inside with parent()', () => {
    const lfo = op('lfo', {}, [], { exprs: { frequency: 'parent().par.Speed * 2' } });
    const base = op('base', { Speed: 1.5 }, [], { children: [lfo], custom: [{ key: 'Speed', label: 'Speed', kind: 'float', default: 1, min: 0, max: 10 }] });
    const w = net([base]);
    w.step();
    const ps = w.rt.params(base);
    expect(ps.find((p: any) => p.key === 'Speed')).toMatchObject({ page: 'Custom', kind: 'float', label: 'Speed' });
    expect(w.rt.paramValues(lfo).frequency).toBe(3);
    // Like every parameter, a live value (MIDI, OSC, a panel) drives it.
    const live = net([base], { params: { [`${base.id}.Speed`]: 4 } });
    live.step();
    expect(live.rt.paramValues(lfo).frequency).toBe(8);
    expect(live.rt.api(lfo).name).toBe(lfo.name);
    expect(w.rt.run(`parent ? 1 : 0`)).toBe(1);
  });

  it('a Replicator copies a CHOP per row of a table, with replica.row and replica.index', () => {
    const tpl = op('constantchop', { name0: 'v' }, [], { name: 'item', exprs: { value0: 'Number(replica.row.size) * 10 + replica.index' } });
    const tbl = op('table', {}, [], { name: 'rows', table: [['name', 'size'], ['a', '1'], ['b', '2'], ['c', '5']] });
    const rep = op('replicator', { template: 'item', table: 'rows' });
    const ren = op('replicator', { template: 'item', table: 'rows', channels: 'rename' });
    const w = net([tpl, tbl, rep, ren]);
    w.step();
    expect(w.chans(rep)).toEqual({ v: [10, 21, 52] });
    expect(w.chans(ren)).toEqual({ v0: 10, v1: 21, v2: 52 });
    // The copies are operators scripts can reach.
    const copies = w.rt.api(rep).replicas();
    expect(copies.map((c: any) => c.name)).toEqual(['item_0', 'item_1', 'item_2']);
    expect(copies[2].chan('v')).toBe(52);
    // Fewer rows: the extra copies go; more: new ones come.
    w.rt.datOverrides.set(tbl.id, { table: [['name', 'size'], ['a', '3']] });
    w.step();
    expect(w.chans(rep)).toEqual({ v: 30 });
    expect([...w.rt.byId.keys()].filter((k: string) => k.startsWith(`${rep.id}~`))).toEqual([`${rep.id}~0`]);
  });

  it('copies of a component get their own children and follow the template', () => {
    const k = op('constantchop', { name0: 'n' }, [], { name: 'k', exprs: { value0: 'replica.index + parent().par.Base' } });
    const cell = op('base', { Base: 100 }, [], { name: 'cell', children: [k], custom: [{ key: 'Base', label: 'Base', kind: 'int', default: 0 }] });
    const rep = op('replicator', { template: 'cell', count: 3 });
    const w = net([cell, rep]);
    w.step();
    const child = (i: number) => `${rep.id}~${i}/${k.id}`;
    expect(w.rt.cook(child(2)).chans.values[0][0]).toBe(102);
    // The network document changes (an edit): copies and their state stay.
    const st = w.rt.state(child(1));
    w.rt.setNetwork({ ...w.rt.net, ops: [...w.rt.net.ops] });
    w.step();
    expect(w.rt.byId.has(child(1))).toBe(true);
    expect(w.rt.state(child(1))).toBe(st);
    // A changed template makes new copies.
    cell.params.Base = 200;
    w.step();
    expect(w.rt.cook(child(0)).chans.values[0][0]).toBe(200);
    // Template gone: so are the copies.
    rep.params.template = '';
    w.step();
    expect([...w.rt.byId.keys()].some((id: string) => id.startsWith(`${rep.id}~`))).toBe(false);
  });

  it('a live value on the template drives every copy', () => {
    const tpl = op('constantchop', { name0: 'v', value0: 1 }, [], { name: 'item' });
    const rep = op('replicator', { template: 'item', count: 2 });
    const w = net([tpl, rep], { params: { [`${tpl.id}.value0`]: 7 } });
    w.step();
    expect(w.chans(rep)).toEqual({ v: [7, 7] });
  });

  it('replicated geometry is merged', () => {
    const box = op('box', {}, [], { name: 'b', exprs: { size: '[replica.index + 1, 1, 1]' } });
    const rep = op('replicator', { template: 'b', count: 2 });
    const w = net([box, rep]);
    w.step();
    const g = w.geo(rep);
    expect(g.attributes.position.count).toBe(72);
    g.computeBoundingBox();
    expect(g.boundingBox.max.x).toBe(1);
  });

  it('instances come from channels, tables, points and pixels', async () => {
    const inst = await import('../../src/engine/nodes/instancing');
    const THREE = await import('three');
    const t = inst.fromTable([['tx', 'ry', 'r'], ['1', '90', '0.5'], ['2', '', 'x']]);
    expect(t.count).toBe(2);
    expect([t.get('tx', 1, 0), t.get('ry', 1, 7), t.get('r', 1, 1), t.get('nope', 0, 3)]).toEqual([2, 7, 1, 3]);
    const g = new THREE.BoxGeometry();
    const fg = inst.fromGeometry(g);
    expect(fg.count).toBe(24);
    expect(fg.has('nx') && !fg.has('r')).toBe(true);
    const px = inst.fromPixels({ w: 2, h: 2, data: Float32Array.from([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 1]) }, 'grid', 2);
    expect([px.get('tx', 0, 9), px.get('ty', 0, 9), px.get('tx', 3, 9), px.get('ty', 3, 9), px.get('g', 1, 9)]).toEqual([-1, 1, 1, -1, 1]);
    const pos = inst.fromPixels({ w: 1, h: 1, data: Float32Array.from([0.2, 0.3, 0.4, 1]) }, 'position', 1);
    expect([pos.get('tx', 0, 0), pos.get('ty', 0, 0), pos.get('tz', 0, 0)].map((x) => Math.round(x * 10) / 10)).toEqual([0.2, 0.3, 0.4]);
    // Matrices and colours.
    const mesh = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial(), 2);
    inst.applyInstances(mesh, t, { itx: 'tx', irot: 'ry', icolor: 'r r r', isize: 2 });
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    mesh.getMatrixAt(0, m);
    m.decompose(p, q, s);
    expect([p.x, Math.round(s.x * 1000) / 1000]).toEqual([1, 2]);
    expect(Math.round(new THREE.Euler().setFromQuaternion(q).y * 180 / Math.PI)).toBe(90);
    const c = new THREE.Color();
    mesh.getColorAt(0, c);
    expect(Math.round(c.r * 100) / 100).toBe(0.5);
  });

  it('a Geometry COMP is instanced from a table', () => {
    const box = op('box');
    const tbl = op('table', {}, [], { name: 'spots', table: [['tx', 'ty'], ['0', '0'], ['1', '0'], ['2', '1']] });
    const geo = op('geo', { instance: 'spots' }, [box.id]);
    const w = net([box, tbl, geo]);
    w.step();
    const obj = w.rt.cook(geo.id).obj;
    expect(obj.isInstancedMesh).toBe(true);
    expect(obj.count).toBe(3);
  });
});
