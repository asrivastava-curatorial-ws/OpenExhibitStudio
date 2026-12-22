// Ready-made sandbox scenes: hands-on exhibits of the kinds museums build (our own designs) — a marble machine, a
// gear wall, mechanisms (linkage, piston, cam, Geneva drive, belt), an air column, a shake table, a water table,
// rocket and flyer launchers, light and lenses, a turntable, magnets, a car race and a ball-track wall. Each has
// controls and tools for visitors (scene layers run them as kiosks).

import type { Sandbox, SbAttachment, SbControl, SbJoint, SbObject } from '../../shared/model';
import { defaultSandbox } from './sim';
import { circleOutline, eraseOutline, polygonFrom, rectOutline, strokeOutline, toLocal, unionOutline, type P } from './geom';

class Builder {
  s: Sandbox;
  private n = 0;
  constructor(name: string, id: string) {
    this.s = defaultSandbox(name, id);
    this.s.kiosk = { tools: ['drag', 'move'], autoplay: true, resetAfter: 120, lesson: true, pan: false, controls: [], parts: [] };
  }
  id(p: string) {
    return `${this.s.id}-${p}${++this.n}`;
  }
  obj(o: Partial<SbObject> & { kind: SbObject['kind'] }, part = false): SbObject {
    const x: SbObject = { id: this.id('o'), x: 0, y: 0, angle: 0, density: 2, friction: 0.5, restitution: 0.2, color: '#58a6ff', layers: 'A', ...o } as SbObject;
    if (part) this.s.kiosk!.parts!.push(x);
    else this.s.objects.push(x);
    return x;
  }
  circle(x: number, y: number, r: number, extra: Partial<SbObject> = {}, part = false) {
    return this.obj({ kind: 'circle', x, y, radius: r, ...extra }, part);
  }
  box(x: number, y: number, w: number, h: number, extra: Partial<SbObject> = {}, part = false) {
    return this.obj({ kind: 'box', x, y, w, h, ...extra }, part);
  }
  poly(world: P[], extra: Partial<SbObject> = {}, part = false) {
    const pf = polygonFrom(world);
    return this.obj({ kind: 'polygon', x: pf.x, y: pf.y, points: pf.points, ...extra }, part);
  }
  /** A glued track along points. */
  track(pts: P[], width = 0.12, extra: Partial<SbObject> = {}, part = false) {
    return this.poly(strokeOutline(pts, width), { fixed: true, color: '#8b5a2b', friction: 0.3, restitution: 0.2, name: 'Track', ...extra }, part);
  }
  /** A thin bar from one point to another. */
  rod(a: P, b: P, width = 0.1, extra: Partial<SbObject> = {}) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return this.box((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, len, width, { angle: Math.atan2(b[1] - a[1], b[0] - a[0]), ...extra });
  }
  private local(o: SbObject | null, at: P): P {
    return o ? toLocal(o, at) : at;
  }
  joint(kind: SbJoint['kind'], a: SbObject, b: SbObject | null, at: P, extra: Partial<SbJoint> = {}, atB?: P): SbJoint {
    const j: SbJoint = { id: this.id('j'), kind, a: a.id, b: b?.id ?? '', pa: this.local(a, at), pb: this.local(b, atB ?? at), ...extra };
    this.s.joints.push(j);
    return j;
  }
  hinge(a: SbObject, b: SbObject | null, at: P, extra: Partial<SbJoint> = {}) {
    return this.joint('hinge', a, b, at, extra);
  }
  att(a: Partial<SbAttachment> & { kind: SbAttachment['kind'] }): SbAttachment {
    const x = { id: this.id('a'), on: '', at: [0, 0] as P, angle: 0, ...a } as SbAttachment;
    this.s.attachments.push(x);
    return x;
  }
  control(c: Omit<SbControl, 'id'>) {
    const x = { id: this.id('k'), ...c };
    this.s.kiosk!.controls!.push(x);
    return x;
  }
  lesson(title: string, steps: [string, string, string?][]) {
    this.s.lesson = { title, steps: steps.map(([t, text, check]) => ({ title: t, text, ...(check ? { check } : {}) })) };
  }
}

/** A biconvex lens: centre, half its height, thickness in the middle. */
function lensOutline(cx: number, cy: number, h: number, t: number): P[] {
  const s = t / 2;
  const R = (h * h + s * s) / (2 * s);
  const A = Math.asin(h / R);
  const out: P[] = [];
  for (let i = 0; i <= 16; i++) {
    const a = -A + (2 * A * i) / 16;
    out.push([cx + s - R + R * Math.cos(a), cy + R * Math.sin(a)]);
  }
  for (let i = 0; i <= 16; i++) {
    const a = A - (2 * A * i) / 16;
    out.push([cx - s + R - R * Math.cos(a), cy + R * Math.sin(a)]);
  }
  return out;
}

const BALL = (extra: Partial<SbObject> = {}): SbObject => ({ id: 'ball', kind: 'circle', x: 0, y: 0, angle: 0, radius: 0.15, density: 7.8, friction: 0.3, restitution: 0.3, color: '#d0d7de', layers: 'A', name: 'Ball', ...extra });

function marbleMachine(id: string): Sandbox {
  const b = new Builder('Marble machine', id);
  b.s.view = { x: -1, y: 5, zoom: 68 };
  b.s.world.sky = 'dusk';
  const feeder = b.att({ kind: 'emitter', at: [-9, 10], angle: 0, rate: 0.8, speed: 1.2, template: BALL(), max: 30, life: 90 });
  b.track([[-9.4, 9.6], [-2.4, 8.7]]);
  // Each track catches the balls flying off the one above (and walls send them back).
  b.track([[0.3, 8.1], [-8.2, 6.7]]);
  b.track([[0.4, 8.05], [0.4, 8.8]]);
  b.track([[-10.2, 6.3], [-2.9, 5.0]]);
  b.track([[-10.3, 6.2], [-10.3, 7.0]]);
  // A paddle wheel the balls turn.
  const blades = [0, 1, 2, 3].map((k) => rectOutline(-2.3, 4.3, 1.5, 0.12, (k * Math.PI) / 4));
  const wheel = b.poly(unionOutline([...blades, circleOutline(-2.3, 4.3, 0.2, 16)]), { name: 'Paddle wheel', color: '#f0883e', density: 1, layers: 'A' });
  b.hinge(wheel, null, [-2.3, 4.3]);
  b.track([[-3.6, 3.3], [3.5, 2.5]]);
  // A pendulum the balls knock.
  const bob = b.circle(0.5, 3.2, 0.18, { color: '#d29922', density: 3, name: 'Pendulum' });
  const arm = b.rod([0.5, 4.8], [0.5, 3.2], 0.05, { color: '#8b949e', density: 0.5, layers: '' });
  b.joint('fixate', bob, arm, [0.5, 3.2]);
  b.hinge(arm, null, [0.5, 4.8]);
  // A seesaw that tips them into the funnel.
  const plank = b.box(3.0, 1.3, 2.6, 0.12, { color: '#bc8cff', density: 1, name: 'Seesaw' });
  b.hinge(plank, null, [3.0, 1.3], { limits: [-20, 20] });
  b.track([[4.0, 0.8], [5.1, 0.45]]);
  b.track([[6.6, 1.2], [5.7, 0.45]]);
  b.box(5.4, 0.2, 0.6, 0.4, { fixed: true, sensor: true, killer: true, color: '#161b22', name: 'Drain', layers: 'A' });
  b.control({ kind: 'switch', label: 'Balls', target: feeder.id, value: 1, color: '#3fb950' });
  b.s.kiosk!.tools = ['drag', 'move'];
  b.lesson('Where does the energy go?', [
    ['Watch', 'Each ball starts high up with stored (potential) energy. Follow one all the way down.'],
    ['Find the changes', 'Which parts turn the ball’s motion into something else: the paddle wheel, the pendulum, the seesaw?'],
    ['Try', 'Drag the pendulum or the seesaw while it runs. What changes?'],
  ]);
  return b.s;
}

function gearWall(id: string): Sandbox {
  const b = new Builder('Gear wall', id);
  b.s.view = { x: 1.5, y: 3, zoom: 95 };
  b.s.world.sky = 'plain';
  b.s.world.background = '#2d333b';
  const R = 0.55, T = 17;
  for (const y of [2.5, 3.5]) for (let x = -3; x <= 3; x++) b.att({ kind: 'peg', at: [x, y], snap: 0.4 });
  const crank = b.obj({ kind: 'gear', x: -3, y: 3.5, radius: R, teeth: T, color: '#f0883e', density: 1, name: 'Handle gear' });
  const h = b.hinge(crank, null, [-3, 3.5], { motor: true, speed: 15, torque: 400 });
  const colors = ['#58a6ff', '#3fb950', '#d29922', '#bc8cff', '#f85149', '#39c5cf'];
  colors.forEach((c, i) => b.obj({ kind: 'gear', x: 4 + (i % 3) * 1.2, y: 0.6 + Math.floor(i / 3) * 1.2, radius: R, teeth: T, color: c, density: 1 }));
  b.control({ kind: 'slider', label: 'Handle', target: h.id, what: 'speed', min: -40, max: 40, value: 15, color: '#f0883e' });
  b.s.kiosk!.tools = ['drag'];
  b.lesson('Make the last gear turn', [
    ['Hang gears', 'Drag gears onto the pegs so their teeth touch. The orange gear turns by itself.', 'world.objects().filter((o) => o.kind === "gear" && o.y > 2).length >= 3'],
    ['Which way?', 'Each gear turns the other way from the one before. Which way does the third gear turn?'],
    ['Faster or slower?', 'Move the Handle slider: gears the same size turn at the same speed.'],
  ]);
  return b.s;
}

function mechanisms(id: string): Sandbox {
  const b = new Builder('Mechanisms', id);
  b.s.view = { x: 0.5, y: 2.6, zoom: 70 };
  b.s.world.sky = 'blueprint';
  const pin = { color: '#c9d1d9', layers: '' } as Partial<SbObject>;
  // Four-bar linkage (crank, coupler, rocker) with a tracer drawing the coupler's path.
  const A: P = [-8.2, 3], D: P = [-6.7, 3], B: P = [-7.7, 3], C: P = [-6.367, 4.491];
  const crank = b.rod(A, B, 0.12, { ...pin, color: '#f0883e' });
  const coupler = b.rod(B, C, 0.1, { ...pin, color: '#58a6ff' });
  const rocker = b.rod(D, C, 0.1, { ...pin, color: '#3fb950' });
  b.hinge(crank, null, A, { motor: true, speed: 30, torque: 300 });
  b.hinge(coupler, crank, B);
  b.hinge(rocker, coupler, C);
  b.hinge(rocker, null, D);
  b.att({ kind: 'tracer', on: coupler.id, at: [0.3, 0.3], color: '#ffd33d', size: 2, fade: 4 });
  // Crank and slider: a piston in a channel.
  const O: P = [-3.6, 3], Bc: P = [-3.1, 3], Pp: P = [-1.5, 3];
  const crank2 = b.rod(O, Bc, 0.12, { ...pin, color: '#f0883e' });
  const conrod = b.rod(Bc, Pp, 0.1, { ...pin, color: '#58a6ff' });
  const piston = b.box(Pp[0], Pp[1], 0.5, 0.4, { color: '#8b949e', layers: 'B', noRotate: true, friction: 0.05, name: 'Piston' });
  b.box(-1.5, 3.25, 2.2, 0.1, { fixed: true, layers: 'B', color: '#6e7681', friction: 0.05 });
  b.box(-1.5, 2.75, 2.2, 0.1, { fixed: true, layers: 'B', color: '#6e7681', friction: 0.05 });
  b.hinge(crank2, null, O, { motor: true, speed: 40, torque: 300 });
  b.hinge(conrod, crank2, Bc);
  b.hinge(piston, conrod, Pp);
  // Cam and follower.
  const cam: P[] = Array.from({ length: 48 }, (_, i) => {
    const t = (i / 48) * Math.PI * 2;
    const r = 0.42 + 0.3 * Math.max(0, Math.cos(t)) ** 2;
    return [2.2 + r * Math.cos(t), 2.4 + r * Math.sin(t)] as P;
  });
  // Turns about its axle, not its centre of area.
  const camObj = b.poly(cam, { color: '#f0883e', layers: 'C', friction: 0.1, name: 'Cam' });
  camObj.points = cam.map((p) => [p[0] - 2.2, p[1] - 2.4]);
  camObj.x = 2.2;
  camObj.y = 2.4;
  b.hinge(camObj, null, [2.2, 2.4], { motor: true, speed: 25, torque: 300 });
  const follower = b.box(2.2, 3.85, 0.16, 1.6, { color: '#58a6ff', layers: 'C', noRotate: true, density: 1, friction: 0.05, name: 'Follower' });
  const roller = b.circle(2.2, 2.95, 0.12, { color: '#c9d1d9', layers: 'C', density: 1, friction: 0.05 });
  b.joint('fixate', roller, follower, [2.2, 3.05]);
  b.box(1.98, 4.2, 0.12, 1.4, { fixed: true, layers: 'C', color: '#6e7681', friction: 0.02 });
  b.box(2.42, 4.2, 0.12, 1.4, { fixed: true, layers: 'C', color: '#6e7681', friction: 0.02 });
  // Geneva drive: the slotted wheel turns a quarter at a time.
  const W: P = [6.8, 2.6], Dv: P = [5.8, 2.6];
  const slots = [45, 135, 225, 315].map((deg) => {
    const a = (deg * Math.PI) / 180;
    const u: P = [Math.cos(a), Math.sin(a)], w: P = [-Math.sin(a), Math.cos(a)];
    const r0 = 0.27, r1 = 0.8, hw = 0.085;
    return [[W[0] + u[0] * r0 - w[0] * hw, W[1] + u[1] * r0 - w[1] * hw], [W[0] + u[0] * r1 - w[0] * hw, W[1] + u[1] * r1 - w[1] * hw], [W[0] + u[0] * r1 + w[0] * hw, W[1] + u[1] * r1 + w[1] * hw], [W[0] + u[0] * r0 + w[0] * hw, W[1] + u[1] * r0 + w[1] * hw]] as P[];
  });
  const wheelOutline = eraseOutline(circleOutline(W[0], W[1], 0.707, 48), slots)[0];
  if (wheelOutline) {
    const gw = b.poly(wheelOutline, { color: '#bc8cff', layers: 'D', density: 1, friction: 0.2, name: 'Geneva wheel' });
    b.hinge(gw, null, W);
  }
  const arm = b.rod(Dv, [Dv[0] + 0.707 * Math.cos(Math.PI), Dv[1]], 0.1, { ...pin, color: '#f0883e' });
  const pinBody = b.circle(Dv[0] - 0.707, Dv[1], 0.07, { color: '#f0f6fc', layers: 'D', density: 2 });
  b.joint('fixate', pinBody, arm, [Dv[0] - 0.707, Dv[1]]);
  b.hinge(arm, null, Dv, { motor: true, speed: -20, torque: 400 });
  // A belt drive: a small pulley turns a big one.
  const p1 = b.circle(-6.5, 0.9, 0.3, { ...pin, color: '#f0883e' });
  const p2 = b.circle(-4.0, 0.9, 0.6, { ...pin, color: '#58a6ff' });
  const h1 = b.hinge(p1, null, [-6.5, 0.9], { motor: true, speed: 60, torque: 200 });
  const h2 = b.hinge(p2, null, [-4.0, 0.9]);
  b.s.joints.push({ id: b.id('j'), kind: 'belt', a: p1.id, b: p2.id, pa: [0, 0], pb: [0, 0], ja: h1.id, jb: h2.id, color: '#30363d' });
  b.s.objects = b.s.objects.filter((o) => o.kind !== 'plane');
  b.s.world.gravity = 9.81;
  b.s.kiosk!.tools = ['drag'];
  b.lesson('Turning into moving', [
    ['Four bars', 'One crank goes round and round; the green bar only rocks. The yellow line is the path of a point on the blue bar.'],
    ['Piston', 'A crank and a rod turn round-and-round into back-and-forth, like an engine (in reverse).'],
    ['Cam', 'The bump on the cam lifts the follower once a turn.'],
    ['Geneva drive', 'The pin turns the slotted wheel a quarter turn, then lets it rest: film projectors and clocks work like this.'],
    ['Belt', 'The big pulley turns half as fast as the small one, with twice the force.'],
  ]);
  return b.s;
}

function airColumn(id: string): Sandbox {
  const b = new Builder('Air column', id);
  b.s.view = { x: 0, y: 3.4, zoom: 110 };
  b.s.world.sky = 'plain';
  b.s.world.background = '#1c2128';
  b.box(-0.95, 3.2, 0.1, 6, { fixed: true, color: '#8b949e', opacity: 0.35, refraction: 1.5, name: 'Tube wall' });
  b.box(0.95, 3.2, 0.1, 6, { fixed: true, color: '#8b949e', opacity: 0.35, refraction: 1.5, name: 'Tube wall' });
  const fan = b.att({ kind: 'fan', at: [0, 0.25], angle: Math.PI / 2, force: 6, reach: 6.5, spread: 1.8 });
  const things: [string, Partial<SbObject> & { kind: SbObject['kind'] }][] = [
    ['Balloon', { kind: 'circle', radius: 0.22, density: 0.03, color: '#f778ba' }],
    ['Scarf', { kind: 'box', w: 0.7, h: 0.03, density: 0.05, color: '#d29922' }],
    ['Paper', { kind: 'box', w: 0.42, h: 0.02, density: 0.08, color: '#f0f6fc' }],
    ['Cone', { kind: 'polygon', points: [[-0.2, -0.15], [0.2, -0.15], [0, 0.25]], density: 0.12, color: '#3fb950' }],
    ['Steel ball', { kind: 'circle', radius: 0.12, density: 7.8, color: '#8b949e' }],
  ];
  things.forEach(([name, o], i) => {
    b.obj({ ...o, name, x: 1.6 + (i % 3) * 0.6, y: 0.4 + Math.floor(i / 3) * 0.5 });
    b.obj({ ...o, name }, true);
  });
  b.control({ kind: 'switch', label: 'Fan', target: fan.id, value: 1, color: '#58a6ff' });
  b.control({ kind: 'slider', label: 'Air speed', target: fan.id, what: 'force', min: 0, max: 12, value: 6 });
  b.s.kiosk!.tools = ['drag'];
  b.lesson('What will fly?', [
    ['Guess', 'Which of the things on the right will the air lift? Drag one over the fan.'],
    ['Change the air', 'Slide the air speed down: which things fall first? Light, wide things catch the most air for their weight.'],
  ]);
  return b.s;
}

function shakeTable(id: string): Sandbox {
  const b = new Builder('Shake table', id);
  b.s.view = { x: 0, y: 2, zoom: 100 };
  const table = b.box(0, 0.45, 6, 0.3, { color: '#6e7681', friction: 0.9, name: 'Shake table', drive: { kind: 'shake', amplitude: 0.06, frequency: 2.5, axis: 0 } });
  for (let i = 0; i < 6; i++) b.box(-1.8, 0.8 + i * 0.4, 0.4, 0.4, { color: '#d29922', friction: 0.8, density: 1.5 });
  // A braced frame: columns and beams glued together.
  const c1 = b.box(0.8, 1.8, 0.15, 2.4, { color: '#58a6ff', friction: 0.9 });
  const c2 = b.box(2.2, 1.8, 0.15, 2.4, { color: '#58a6ff', friction: 0.9 });
  const beam = b.box(1.5, 3.07, 1.7, 0.15, { color: '#3fb950', friction: 0.9 });
  const brace = b.rod([0.85, 0.7], [2.15, 2.95], 0.08, { color: '#f0883e' });
  b.joint('fixate', beam, c1, [0.8, 3.0]);
  b.joint('fixate', beam, c2, [2.2, 3.0]);
  b.joint('fixate', brace, c1, [0.85, 0.7]);
  b.joint('fixate', brace, c2, [2.15, 2.95]);
  b.box(0, 0, 0.4, 0.4, { color: '#d29922', friction: 0.8, density: 1.5, name: 'Block' }, true);
  b.box(0, 0, 1.6, 0.15, { color: '#3fb950', friction: 0.9, name: 'Beam' }, true);
  b.box(0, 0, 0.15, 1.6, { color: '#58a6ff', friction: 0.9, name: 'Column' }, true);
  b.poly([[-0.4, -0.35], [0.4, -0.35], [0, 0.35]], { color: '#f0883e', friction: 0.9, name: 'Triangle' }, true);
  b.control({ kind: 'button', label: 'Earthquake!', target: table.id, color: '#f85149' });
  b.control({ kind: 'slider', label: 'Strength', target: table.id, what: 'amplitude', min: 0.01, max: 0.15, value: 0.06 });
  b.control({ kind: 'slider', label: 'Shakes a second', target: table.id, what: 'frequency', min: 0.5, max: 5, value: 2.5 });
  b.s.kiosk!.tools = ['drag', 'move', 'rotate', 'fixate', 'eraser'];
  b.lesson('Build to survive', [
    ['Shake', 'Hold Earthquake! Which tower falls first?'],
    ['Brace it', 'Glue blocks together with the fixate tool, add triangles. Does it stand up better?'],
    ['Fast or slow', 'Tall towers sway slowly; short ones quickly. Change the shakes a second and see which one rocks most.'],
  ]);
  return b.s;
}

function waterTable(id: string): Sandbox {
  const b = new Builder('Water table', id);
  b.s.view = { x: 0, y: 3, zoom: 62 };
  b.s.world.waterSize = 0.12;
  b.s.world.viscosity = 0.2;
  b.poly([[-8.5, 0], [8.5, 0], [8.5, 3], [8.2, 3], [8.2, 0.3], [-8.2, 0.3], [-8.2, 3], [-8.5, 3]], { fixed: true, color: '#8b949e', name: 'Basin' });
  const tap = b.att({ kind: 'emitter', at: [-7.2, 6.6], angle: -Math.PI / 2, rate: 22, speed: 1, max: 700 });
  b.box(-7.2, 6.8, 0.8, 0.3, { fixed: true, color: '#6e7681', name: 'Tap' });
  const blades = [0, 1, 2].map((k) => rectOutline(-6.4, 4.4, 1.8, 0.1, (k * Math.PI) / 3));
  const wheel = b.poly(unionOutline([...blades, circleOutline(-6.4, 4.4, 0.22, 16)]), { color: '#f0883e', density: 0.5, name: 'Water wheel' });
  b.hinge(wheel, null, [-6.4, 4.4]);
  b.box(7.5, 0.55, 1.0, 0.5, { fixed: true, sensor: true, killer: true, color: '#161b22', name: 'Drain' });
  b.box(1.5, 2.6, 1.2, 0.35, { color: '#b07c46', density: 0.5, name: 'Boat' });
  b.box(4.0, 2.6, 0.8, 0.3, { color: '#b07c46', density: 0.5, name: 'Boat' });
  b.control({ kind: 'switch', label: 'Tap', target: tap.id, value: 1, color: '#58a6ff' });
  b.control({ kind: 'slider', label: 'Flow', target: tap.id, what: 'rate', min: 0, max: 50, value: 22 });
  b.s.kiosk!.tools = ['brush', 'eraser', 'drag', 'water'];
  b.lesson('Steer the water', [
    ['Dams', 'Paint a wall with the brush to hold the water back. Rub it out to let the water through.'],
    ['Power', 'Turn the flow up: the water wheel spins faster.'],
    ['Float', 'Which floats, a boat or a steel ball? Pour water round them.'],
  ]);
  return b.s;
}

function rocketLaunch(id: string): Sandbox {
  const b = new Builder('Rocket launch', id);
  b.s.view = { x: 0, y: 12, zoom: 40 };
  b.box(0, 0.2, 2.4, 0.4, { fixed: true, color: '#6e7681', name: 'Pad' });
  b.box(-0.32, 2.4, 0.08, 4, { fixed: true, color: '#8b949e', name: 'Rail' });
  b.box(0.32, 2.4, 0.08, 4, { fixed: true, color: '#8b949e', name: 'Rail' });
  const body = unionOutline([rectOutline(0, 1.4, 0.5, 1.6), [[-0.25, 2.2], [0.25, 2.2], [0, 2.75]], [[-0.25, 0.6], [-0.25, 1.1], [-0.55, 0.6]] as P[], [[0.25, 0.6], [0.25, 1.1], [0.55, 0.6]] as P[]]);
  const rocket = b.poly(body, { color: '#f0f6fc', density: 0.3, name: 'Rocket', restitution: 0.05 });
  // It rises between the rails without touching them (they only show the way up).
  rocket.layers = 'B';
  const thr = b.att({ kind: 'thruster', on: rocket.id, at: [0, 0.6 - rocket.y], angle: Math.PI / 2, force: 9 });
  b.att({ kind: 'tracer', on: rocket.id, at: [0, 2.7 - rocket.y], color: '#f0883e', size: 2, fade: 8 });
  b.s.objects.find((o) => o.name === 'Pad')!.layers = 'AB';
  b.control({ kind: 'button', label: 'Launch', target: thr.id, color: '#f85149' });
  b.control({ kind: 'slider', label: 'Thrust', target: thr.id, what: 'force', min: 2, max: 20, value: 9 });
  b.control({ kind: 'slider', label: 'Wind', target: 'world', what: 'wind', min: -6, max: 6, value: 0 });
  b.s.kiosk!.tools = ['drag'];
  b.lesson('Up and back', [
    ['Launch', 'Hold Launch: the rocket rises while it pushes harder than its weight.'],
    ['Thrust', 'With little thrust it cannot leave the pad. How much does it need?'],
    ['Wind', 'Wind blows it off course: watch the trail.'],
  ]);
  return b.s;
}

function flyerLauncher(id: string): Sandbox {
  const b = new Builder('Flyer launcher', id);
  b.s.view = { x: 3, y: 4, zoom: 46 };
  b.box(-8.5, 1.55, 3.2, 0.08, { fixed: true, color: '#8b949e', name: 'Tube' });
  b.box(-8.5, 2.05, 3.2, 0.08, { fixed: true, color: '#8b949e', name: 'Tube' });
  const fan = b.att({ kind: 'fan', at: [-10.2, 1.8], angle: 0, force: 22, reach: 4, spread: 0.45 });
  const glider: Partial<SbObject> & { kind: 'polygon' } = { kind: 'polygon', points: [[-0.45, -0.02], [0.35, -0.02], [0.45, 0.02], [-0.45, 0.04]], density: 1.6, aero: 1.2, color: '#58a6ff', name: 'Glider' };
  const dart: Partial<SbObject> & { kind: 'polygon' } = { kind: 'polygon', points: [[-0.35, -0.06], [0.35, 0], [-0.35, 0.06]], density: 2, aero: 0.5, color: '#3fb950', name: 'Dart' };
  const brick: Partial<SbObject> & { kind: 'box' } = { kind: 'box', w: 0.3, h: 0.15, density: 3, color: '#f85149', name: 'Brick' };
  b.obj({ ...glider, x: -9.2, y: 1.8 });
  for (const o of [glider, dart, brick]) b.obj(o, true);
  for (const x of [-5, 0, 5, 10, 15]) b.box(x, 0.15, 0.05, 0.3, { fixed: true, layers: '', color: '#f0f6fc', text: `${x + 5} m`, textSize: 0.35 });
  b.control({ kind: 'button', label: 'Launch', target: fan.id, color: '#f85149' });
  b.control({ kind: 'slider', label: 'Air', target: fan.id, what: 'force', min: 5, max: 35, value: 22 });
  b.s.kiosk!.tools = ['drag', 'move', 'rotate'];
  b.lesson('Fly further', [
    ['Launch', 'Put a flyer in the tube and hold Launch.'],
    ['Wings', 'The glider’s long wing keeps it up; the brick has none. Which goes furthest?'],
    ['Aim', 'Tilt the flyer a little up (rotate tool) before launching.'],
  ]);
  return b.s;
}

function lightAndLenses(id: string): Sandbox {
  const b = new Builder('Light and lenses', id);
  b.s.view = { x: 0, y: 0, zoom: 70 };
  b.s.world.topDown = true;
  b.s.world.floorFriction = 3;
  b.s.world.sky = 'night';
  b.s.objects = [];
  b.att({ kind: 'laser', at: [-9, 1], angle: 0, color: '#ff3030', width: 3, reach: 60 });
  b.att({ kind: 'laser', at: [-9, -1.2], angle: 0.08, color: '#3fb950', width: 3, reach: 60 });
  const glass = { color: '#9fd8ff', opacity: 0.35, refraction: 1.5, friction: 0.5, layers: 'A' };
  b.poly([[-4.6, -0.6], [-2.6, -0.6], [-3.6, 1.4]], { ...glass, name: 'Prism' });
  b.poly(lensOutline(1, 0, 1.2, 0.5), { ...glass, name: 'Lens' });
  b.box(6, 1.8, 0.15, 2.2, { angle: 0.5, reflective: true, color: '#d0d7de', name: 'Mirror' });
  b.box(0.5, -3.2, 2.4, 1.4, { color: '#3d8fd6', opacity: 0.4, refraction: 1.33, name: 'Water tank' });
  b.poly([[-1, -0.6], [1, -0.6], [0, 1.1]], { ...glass, name: 'Prism' }, true);
  b.box(0, 0, 0.15, 2, { reflective: true, color: '#d0d7de', name: 'Mirror' }, true);
  b.box(0, 0, 1.6, 1, { ...glass, name: 'Glass block' }, true);
  b.s.kiosk!.tools = ['move', 'rotate'];
  b.lesson('Bend the light', [
    ['Prism', 'Light slows down in glass and bends where it goes in and out.'],
    ['Lens', 'A curved lens bends light towards a point. Move the lens: where do the beams meet?'],
    ['Mirror', 'Turn the mirror to send the beam back through the lens.'],
  ]);
  return b.s;
}

function turntable(id: string): Sandbox {
  const b = new Builder('Turntable', id);
  b.s.view = { x: 0, y: 0, zoom: 70 };
  b.s.world.topDown = true;
  b.s.world.floorFriction = 0.6;
  b.s.world.sky = 'plain';
  b.s.world.background = '#21262d';
  b.s.objects = [];
  const disc = b.circle(0, 0, 3, { platform: true, color: '#30363d', friction: 0.5, drive: { kind: 'spin', speed: 8 }, name: 'Turntable', layers: '' });
  for (const [x, y, w, h] of [[0, 6.5, 14, 0.3], [0, -6.5, 14, 0.3], [6.9, 0, 0.3, 13], [-6.9, 0, 0.3, 13]]) b.box(x, y, w, h, { fixed: true, color: '#6e7681', name: 'Fence' });
  const puck = (x: number, y: number, c: string, extra: Partial<SbObject> = {}) => b.circle(x, y, 0.25, { color: c, friction: 0.5, ...extra });
  const a = puck(0.8, 0, '#58a6ff');
  const p2 = puck(1.8, 0.4, '#3fb950');
  puck(2.6, -0.6, '#d29922');
  b.box(-1.4, 1.0, 0.45, 0.45, { color: '#bc8cff' });
  b.att({ kind: 'tracer', on: a.id, at: [0, 0], color: '#58a6ff', fade: 6 });
  b.att({ kind: 'tracer', on: p2.id, at: [0, 0], color: '#3fb950', fade: 6 });
  b.circle(0, 0, 0.25, { color: '#58a6ff', name: 'Puck' }, true);
  b.circle(0, 0, 0.25, { color: '#8b949e', density: 8, name: 'Heavy puck' }, true);
  b.box(0, 0, 0.45, 0.45, { color: '#bc8cff', name: 'Cube' }, true);
  b.control({ kind: 'switch', label: 'Spin', target: disc.id, value: 1, color: '#3fb950' });
  b.control({ kind: 'slider', label: 'Speed (rev/min)', target: disc.id, what: 'speed', min: 0, max: 60, value: 8 });
  b.s.kiosk!.tools = ['drag', 'move'];
  b.lesson('Hold on!', [
    ['Spin up', 'Turn the speed up slowly. Which pucks fly off first: near the middle or near the edge?'],
    ['Heavy or light', 'A heavy puck and a light one at the same place: which slides first? (Neither, until the speed is the same.)'],
  ]);
  return b.s;
}

function magnets(id: string): Sandbox {
  const b = new Builder('Magnets', id);
  b.s.view = { x: 0, y: 0, zoom: 80 };
  b.s.world.topDown = true;
  b.s.world.floorFriction = 1;
  b.s.world.attraction = 1;
  b.s.world.sky = 'plain';
  b.s.world.background = '#22272e';
  b.s.objects = [];
  for (const [x, y] of [[-3, 1], [0, -1.5], [3, 1]]) b.circle(x, y, 0.5, { fixed: true, attraction: 25, color: '#da3633', name: 'Magnet', text: 'N', textSize: 0.4 });
  for (let i = 0; i < 18; i++) b.circle(-6 + (i % 6) * 0.5, 3.6 + Math.floor(i / 6) * 0.5, 0.15, { density: 7.8, attraction: 0.4, color: '#8b949e', name: 'Washer' });
  b.circle(0, 0, 0.15, { density: 7.8, attraction: 0.4, color: '#8b949e', name: 'Washer' }, true);
  b.box(0, 0, 0.8, 0.08, { density: 7.8, attraction: 0.4, color: '#6e7681', name: 'Nail' }, true);
  b.s.kiosk!.tools = ['drag'];
  b.lesson('Build on magnets', [
    ['Pull', 'Drag washers near a magnet: close up the pull is strong; a little further away it is much weaker.'],
    ['Stack', 'How many washers can one magnet hold in a chain?'],
  ]);
  return b.s;
}

function carRace(id: string): Sandbox {
  const b = new Builder('Car race', id);
  b.s.view = { x: 1, y: 3, zoom: 52 };
  b.poly([[-13, 0], [-5, 0], [-12.5, 6], [-13, 6]], { fixed: true, color: '#8b5a2b', name: 'Ramp', friction: 0.7 });
  const slope = (x: number) => 6 * (x + 5) / -7.5;
  const gx = -10.6;
  const gate = b.box(gx, slope(gx) + 0.7, 0.15, 1.4, { color: '#f85149', name: 'Gate', drive: { kind: 'slide', axis: 90, speed: 4 }, scripts: { postStep: 'if (!world.t0 && self.y > ' + (slope(gx) + 1.6).toFixed(2) + ') world.t0 = world.time;' } });
  const chassis = b.box(-11.6, slope(-11.6) + 0.75, 1.3, 0.25, { color: '#58a6ff', density: 1, name: 'Car' });
  chassis.angle = Math.atan(-6 / 7.5);
  const w1 = b.circle(-12.05, slope(-12.05) + 0.45, 0.25, { color: '#2d333b', friction: 0.9, density: 1 });
  const w2 = b.circle(-11.15, slope(-11.15) + 0.45, 0.25, { color: '#2d333b', friction: 0.9, density: 1 });
  b.hinge(w1, chassis, [w1.x, w1.y]);
  b.hinge(w2, chassis, [w2.x, w2.y]);
  b.box(12, 1.5, 0.2, 3, { fixed: true, sensor: true, color: '#f0f6fc', opacity: 0.5, name: 'Finish', layers: 'A', textSize: 0.4, scripts: { onCollide: 'if (!self.done) { self.done = true; self.text = ((world.time - (world.t0 || 0))).toFixed(2) + " s"; }' } });
  b.box(0, 0, 1.3, 0.25, { color: '#58a6ff', density: 1, name: 'Chassis' }, true);
  b.circle(0, 0, 0.2, { color: '#2d333b', friction: 0.9, density: 1, name: 'Small wheel' }, true);
  b.circle(0, 0, 0.35, { color: '#2d333b', friction: 0.9, density: 1, name: 'Big wheel' }, true);
  b.box(0, 0, 0.3, 0.3, { color: '#8b949e', density: 8, name: 'Weight' }, true);
  b.control({ kind: 'switch', label: 'Open the gate', target: gate.id, color: '#3fb950' });
  b.s.kiosk!.tools = ['drag', 'move', 'rotate', 'hinge', 'fixate', 'eraser'];
  b.lesson('Fastest car', [
    ['Race', 'Open the gate. The finish line shows the time.'],
    ['Change it', 'Build your own car: a chassis, wheels on axles (axle tool), and weights glued on. Big wheels or small? Heavy or light?'],
  ]);
  return b.s;
}

function ballTrackWall(id: string): Sandbox {
  const b = new Builder('Ball track wall', id);
  b.s.view = { x: 0, y: 5, zoom: 66 };
  b.s.world.sky = 'plain';
  b.s.world.background = '#2d333b';
  b.s.objects = b.s.objects.filter((o) => o.kind !== 'plane');
  const feeder = b.att({ kind: 'emitter', at: [-9, 9.6], angle: 0, rate: 2, speed: 1.4, template: BALL({ color: '#ffd33d', density: 2 }), max: 15, life: 60 });
  b.box(-9.3, 9.6, 0.4, 0.5, { fixed: true, color: '#6e7681', name: 'Feeder' });
  b.poly([[4.5, 0.5], [7.5, 0.5], [7.5, 2.1], [7.4, 2.1], [7.4, 0.6], [4.6, 0.6], [4.6, 2.1], [4.5, 2.1]], { fixed: true, color: '#8b949e', name: 'Bucket' });
  b.box(6, 0.9, 2.6, 0.5, { fixed: true, sensor: true, color: '#3fb950', opacity: 0.25, name: 'Catch', textSize: 0.45, scripts: { onCollide: 'if (e.other.name === "Ball") { self.count = (self.count || 0) + 1; self.text = String(self.count); }' } });
  b.box(0, -0.5, 30, 0.4, { fixed: true, sensor: true, killer: true, color: '#161b22', name: 'Floor drain' });
  for (const [x, y] of [[-4, 6], [0, 4], [3, 7]]) b.att({ kind: 'peg', at: [x, y], snap: 0.45 });
  const wood = { color: '#b07c46', friction: 0.3 };
  b.track([[0, 0], [3, -0.4]], 0.12, wood, true).name = 'Long ramp';
  b.track([[0, 0], [1.5, -0.25]], 0.12, wood, true).name = 'Short ramp';
  b.track(Array.from({ length: 9 }, (_, i) => {
    const t = (i / 8) * (Math.PI / 2);
    return [1.5 * (1 - Math.cos(t)), -1.5 * Math.sin(t)] as P;
  }), 0.12, wood, true).name = 'Curve';
  b.poly([[-0.9, 0.6], [-0.8, 0.6], [-0.1, 0], [0.1, 0], [0.8, 0.6], [0.9, 0.6], [0.15, -0.1], [-0.15, -0.1]], { fixed: true, color: '#8b949e', name: 'Funnel' }, true);
  b.circle(0, 0, 0.2, { fixed: true, restitution: 0.9, color: '#f85149', name: 'Bumper' }, true);
  const blades = [0, 1].map((k) => rectOutline(0, 0, 1.2, 0.08, (k * Math.PI) / 2));
  b.poly(unionOutline([...blades, circleOutline(0, 0, 0.12, 12)]), { color: '#bc8cff', density: 0.5, name: 'Spinner (hang it on a peg)' }, true);
  b.control({ kind: 'button', label: 'Drop balls', target: feeder.id, color: '#ffd33d' });
  b.s.kiosk!.tools = ['move', 'rotate', 'eraser'];
  b.lesson('Get the balls in the bucket', [
    ['Build', 'Drag ramps from the tray onto the wall; turn them with the rotate tool.'],
    ['Test', 'Hold Drop balls. How many land in the bucket?', 'world.find("Catch") && world.find("Catch").count >= 5'],
  ]);
  return b.s;
}

export const SANDBOX_EXAMPLES: { id: string; title: string; summary: string; make: (id: string) => Sandbox }[] = [
  { id: 'marble', title: 'Marble machine', summary: 'Balls run down ramps, turn a paddle wheel, knock a pendulum and tip a seesaw.', make: marbleMachine },
  { id: 'gears', title: 'Gear wall', summary: 'Hang gears on pegs so a turning handle drives them all.', make: gearWall },
  { id: 'mechanisms', title: 'Mechanisms', summary: 'A four-bar linkage, a piston, a cam, a Geneva drive and a belt.', make: mechanisms },
  { id: 'air', title: 'Air column', summary: 'A fan in a tube: what flies and what falls.', make: airColumn },
  { id: 'shake', title: 'Shake table', summary: 'Build towers and shake them with an earthquake.', make: shakeTable },
  { id: 'water', title: 'Water table', summary: 'A tap, a drain, a water wheel and boats; paint dams.', make: waterTable },
  { id: 'rocket', title: 'Rocket launch', summary: 'Thrust, weight and wind.', make: rocketLaunch },
  { id: 'flyers', title: 'Flyer launcher', summary: 'Air shoots flyers out of a tube; wings keep them up.', make: flyerLauncher },
  { id: 'light', title: 'Light and lenses', summary: 'Lasers through a prism, a lens, a mirror and water.', make: lightAndLenses },
  { id: 'turntable', title: 'Turntable', summary: 'Things on a spinning disc, seen from above.', make: turntable },
  { id: 'magnets', title: 'Magnets', summary: 'Washers drawn to magnets, seen from above.', make: magnets },
  { id: 'race', title: 'Car race', summary: 'Build a car; the finish line times it.', make: carRace },
  { id: 'balltrack', title: 'Ball track wall', summary: 'Place ramps, funnels and spinners to get balls into a bucket.', make: ballTrackWall },
];
