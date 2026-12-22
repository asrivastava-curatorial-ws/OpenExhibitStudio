// Node network documents: new operators and networks, starter networks, the editor's selection
// and where it is (which component it is inside).

import { DEFAULT_ANIM } from '../../engine/nodes/anim';
import { signal } from '@preact/signals';
import type { Network, Op, OpFamily } from '../../shared/model';
import { newId } from '../../shared/model';
import { OPS } from '../../engine/nodes';
import { doc, update } from '../state';

export const netId = signal('');
/** Path of components the editor is inside (ids), root first. */
export const netPath = signal<string[]>([]);
export const netSel = signal<string[]>([]);
export const wireSel = signal<{ to: string; index: number } | null>(null);

export function currentNet(): Network | undefined {
  const list = doc.value?.networks ?? [];
  return list.find((n) => n.id === netId.value) ?? list[0];
}

/** Operators of the level the editor shows. */
export function levelOps(net: Network, path: string[]): Op[] {
  let ops = net.ops;
  for (const id of path) {
    const c = ops.find((o) => o.id === id);
    if (!c) return net.ops;
    ops = c.children ?? (c.children = []);
  }
  return ops;
}

export function allOps(net: Network): Op[] {
  const out: Op[] = [];
  const walk = (l: Op[]) => l.forEach((o) => { out.push(o); if (o.children) walk(o.children); });
  walk(net.ops);
  return out;
}

/** A name like noise1, noise2 … unique among siblings. */
export function uniqueName(base: string, siblings: Op[]): string {
  const stem = base.replace(/\d+$/, '') || 'op';
  for (let i = 1; ; i++) if (!siblings.some((o) => o.name === `${stem}${i}`)) return `${stem}${i}`;
}

const SHORT: Record<string, string> = {
  constantchop: 'constant', noisechop: 'noise', nullchop: 'null', outchop: 'out', selectchop: 'select', expressionchop: 'expression', transformsop: 'transform',
  noisesop: 'noise', mergesop: 'merge', circlesop: 'circle', nullsop: 'null', textdat: 'text', fileindat: 'filein', selectdat: 'select', constantmat: 'constant', exhibitdat: 'variables',
  mathtop: 'math', choptop: 'chopto', streamout: 'streamout', lookupchop: 'lookup', switchchop: 'switch', crosschop: 'cross', analyzechop: 'analyze', functionchop: 'function',
  randomchop: 'random', infochop: 'info', timecodechop: 'timecode', actionchop: 'action', midiinchop: 'midiin', midioutchop: 'midiout', oscinchop: 'oscin', oscoutchop: 'oscout',
  dmxinchop: 'dmxin', dmxoutchop: 'dmxout', midiindat: 'midiin', oscindat: 'oscin', serialdat: 'serial', tcpdat: 'tcpip', udpdat: 'udp', websocketdat: 'websocket',
  keyboardindat: 'keyboardin', nulldat: 'null', mergedat: 'merge', sortdat: 'sort', transposedat: 'transpose', evaluatedat: 'evaluate', convertdat: 'convert',
  substitutedat: 'substitute', jsondat: 'json', fifodat: 'fifo', assetsdat: 'assets', copysop: 'copy', pointsop: 'point', sweepsop: 'sweep', chopsop: 'chopto',
  particlesop: 'particles', fitsop: 'fit', texturesop: 'texture', phongmat: 'phong', toonmat: 'toon', matcapmat: 'matcap', wireframemat: 'wireframe', glslmat: 'glsl',
};

export function makeOp(type: string, siblings: Op[], x = 0, y = 0): Op {
  const def = OPS[type];
  const params: Record<string, any> = {};
  for (const p of def.params) params[p.key] = structuredClone(p.default);
  const op: Op = { id: newId('N'), name: uniqueName(SHORT[type] ?? type, siblings), type, family: def.family, x, y, inputs: [], params };
  if (type === 'textdat') op.text = '';
  if (type === 'table') op.table = [['name', 'value'], ['a', '1']];
  if (type === 'animation') op.anim = structuredClone(DEFAULT_ANIM);
  if (type === 'base') op.children = [];
  return op;
}

/**
 * Gives operators (and everything inside components) new ids, in place, keeping wires and channel
 * binds among them: for pasting and for components from the palette. Returns the same list.
 */
export function withNewIds(ops: Op[]): Op[] {
  const map = new Map<string, string>();
  const walk = (o: Op) => {
    map.set(o.id, newId('N'));
    o.children?.forEach(walk);
  };
  ops.forEach(walk);
  const fix = (o: Op) => {
    o.id = map.get(o.id)!;
    o.inputs = o.inputs.map((i) => (i && map.has(i) ? map.get(i)! : i));
    if (o.binds) for (const b of Object.values(o.binds)) if (map.has(b.op)) b.op = map.get(b.op)!;
    o.children?.forEach(fix);
  };
  ops.forEach(fix);
  return ops;
}

/** Changes a network (undoable; drags share one step). */
export function updateNet(id: string, fn: (n: Network) => void, coalesce = '') {
  update((d) => {
    const n = d.networks?.find((x) => x.id === id);
    if (n) fn(n);
  }, coalesce);
}

// ---------------------------------------------------------------- starter networks

export type Spec = [type: string, name: string, x: number, y: number, inputs: string[], params?: Record<string, any>, extra?: Partial<Op>];

/** Operators from short specs, wired by name. */
export function buildOps(specs: Spec[]): Op[] {
  const ops: Op[] = [];
  const byName = new Map<string, Op>();
  for (const [type, nm, x, y, , params, extra] of specs) {
    const op = makeOp(type, ops, x, y);
    op.name = nm;
    Object.assign(op.params, params ?? {});
    Object.assign(op, extra ?? {});
    ops.push(op);
    byName.set(nm, op);
  }
  specs.forEach(([, nm, , , inputs]) => {
    byName.get(nm)!.inputs = inputs.map((i) => byName.get(i)?.id ?? null);
  });
  return ops;
}

function build(name: string, specs: Spec[], output?: string): Network {
  const ops: Op[] = [];
  const byName = new Map<string, Op>();
  for (const [type, nm, x, y, , params, extra] of specs) {
    const op = makeOp(type, ops, x, y);
    op.name = nm;
    Object.assign(op.params, params ?? {});
    Object.assign(op, extra ?? {});
    ops.push(op);
    byName.set(nm, op);
  }
  specs.forEach(([, nm, , , inputs]) => {
    byName.get(nm)!.inputs = inputs.map((i) => byName.get(i)?.id ?? null);
  });
  const out = output ? byName.get(output) : undefined;
  if (out) out.flags = { display: true };
  return { id: newId('NW'), name, ops, resolution: [1280, 720] };
}

export const STARTERS: { id: string; name: string; help: string; make: () => Network }[] = [
  { id: 'empty', name: 'Empty network', help: 'Start from nothing (Tab adds operators).', make: () => build('Network', [['constant', 'constant1', 0, 0, []], ['out', 'out1', 200, 0, ['constant1']]], 'out1') },
  {
    id: 'feedback', name: 'Feedback trails', help: 'Noise drawn over a zoomed, faded copy of the last frame.',
    make: () => {
      const n = build('Feedback trails', [
        ['noise', 'noise1', 0, 0, [], { period: 0.6, speed: 0.6, mono: false, harmonics: 3 }],
        ['circle', 'circle1', 0, 160, [], { radius: 0.18, bgAlpha: 0, fill: '#58a6ff' }],
        ['composite', 'comp1', 200, 0, ['noise1', 'circle1'], { operand: 'multiply' }],
        ['feedback', 'feedback1', 200, 160, ['comp1'], { target: 'level1' }],
        ['transform', 'transform1', 400, 160, ['feedback1'], { scale: [1.02, 1.02], rotate: 0.6 }],
        ['level', 'level1', 600, 80, ['over1'], { opacity: 1, bright: 0.97 }],
        ['composite', 'over1', 400, 0, ['transform1', 'comp1'], { operand: 'max' }],
        ['out', 'out1', 800, 80, ['level1']],
      ], 'out1');
      return n;
    },
  },
  {
    id: 'instancing', name: 'Audio-reactive spheres', help: 'A ring of spheres drawn from channels (instancing); their sizes follow the sound.',
    make: () => build('Audio spheres', [
      ['pattern', 'ring', 0, 0, [], { length: 60, shape: 'line', name: 'i' }],
      ['audioin', 'audio1', 0, 200, [], { gain: 2 }],
      ['expressionchop', 'tx', 200, -200, ['ring'], { expr: 'Math.cos(value * Math.PI * 2) * 1.2' }],
      ['expressionchop', 'ty', 200, -70, ['ring'], { expr: 'Math.sin(value * 12 + time * 2) * 0.15' }],
      ['expressionchop', 'tz', 200, 60, ['ring'], { expr: 'Math.sin(value * Math.PI * 2) * 1.2' }],
      ['expressionchop', 'size', 200, 190, ['ring'], { expr: '0.6 + op("audio1").bass * 3 * (0.5 + 0.5 * Math.sin(value * 30 + time * 4))' }],
      ['rename', 'name_tx', 400, -200, ['tx'], { from: 'i', to: 'tx' }],
      ['rename', 'name_ty', 400, -70, ['ty'], { from: 'i', to: 'ty' }],
      ['rename', 'name_tz', 400, 60, ['tz'], { from: 'i', to: 'tz' }],
      ['rename', 'name_scale', 400, 190, ['size'], { from: 'i', to: 'scale' }],
      ['merge', 'inst1', 600, 0, ['name_tx', 'name_ty', 'name_tz', 'name_scale']],
      ['sphere', 'sphere1', 600, 260, [], { radius: 0.06, rows: 12, cols: 16 }],
      ['pbrmat', 'pbr1', 800, 400, [], { color: '#58a6ff', roughness: 0.3, metalness: 0.2, emissive: '#1f6feb', glow: 0.5 }],
      ['geo', 'geo1', 800, 260, ['sphere1'], { material: 'pbr1', instance: 'inst1', itx: 'tx', ity: 'ty', itz: 'tz', iscale: 'scale', irot: 'ry', icolor: '' }],
      ['cam', 'cam1', 1000, 400, [], { t: [0, 1.5, 3], look: [0, 0, 0] }],
      ['render', 'render1', 1000, 100, [], { camera: 'cam1', bg: '#05070a' }],
      ['out', 'out1', 1200, 100, ['render1']],
    ], 'out1'),
  },
  {
    id: 'shader', name: 'Shader (Shadertoy style)', help: 'Your own GLSL with iTime, iResolution and inputs as iChannel0–3.',
    make: () => build('Shader', [['glsl', 'glsl1', 0, 0, []], ['out', 'out1', 200, 0, ['glsl1']]], 'out1'),
  },
  {
    id: 'camera', name: 'Kaleidoscope camera', help: 'A live camera through a kaleidoscope and colour shift.',
    make: () => build('Kaleido camera', [
      ['videodevin', 'camera1', 0, 0, []], ['mirror', 'mirror1', 200, 0, ['camera1'], { segments: 8 }],
      ['lfo', 'lfo1', 200, 160, [], { frequency: 0.05, amp: 180, bipolar: true, name: 'hue' }],
      ['hsvadjust', 'hsv1', 400, 0, ['mirror1'], { sat: 1.4 }, { binds: {} }],
      ['out', 'out1', 600, 0, ['hsv1']],
    ], 'out1'),
  },
  {
    id: 'mixerfx', name: 'Effect for the mixer', help: 'A patch for Mixer → Effects → Patches → Network: the layer’s picture comes in through Effect In; parameters A–D through Effect Parameters.',
    make: () => build('Neon edges effect', [
      ['fxin', 'fxin1', 0, 0, []],
      ['fxparams', 'params1', 0, 200, []],
      ['edge', 'edge1', 200, 0, ['fxin1']],
      ['hsvadjust', 'hsv1', 400, 0, ['edge1'], { sat: 1.6, hue: 140 }],
      ['blur', 'glow1', 400, 160, ['hsv1'], { size: 8 }],
      ['composite', 'add1', 600, 0, ['hsv1', 'glow1'], { operand: 'add' }],
      ['composite', 'over1', 800, 0, ['add1', 'fxin1'], { operand: 'screen' }],
      ['out', 'out1', 1000, 0, ['over1']],
    ], 'out1'),
  },
  {
    id: 'logic', name: 'Exhibit logic', help: 'A timer that tells the exhibit every 30 seconds (CHOP Execute → exhibit.emit).',
    make: () => build('Logic', [
      ['timer', 'timer1', 0, 0, [], { length: 30, loop: true }],
      ['logic', 'logic1', 200, 0, ['timer1'], { threshold: 0.98 }],
      ['chopexec', 'chopexec1', 400, 0, [], { chop: 'logic1', script: "function onOffToOn(name) {\n  exhibit.emit('half-minute', absTime.seconds);\n  print('half a minute');\n}\n" }],
      ['exhibitin', 'vars', 0, 160, [], { vars: '*' }],
    ]),
  },
];

/** Fix-ups after building a starter (binds need ids). */
export function finishStarter(n: Network): Network {
  const byName = new Map(n.ops.map((o) => [o.name, o]));
  const hsv = byName.get('hsv1');
  const lfo = byName.get('lfo1');
  if (hsv && lfo) hsv.binds = { hue: { op: lfo.id, chan: 'hue' } };
  return n;
}

export function familyOf(type: string): OpFamily | undefined {
  return OPS[type]?.family;
}
