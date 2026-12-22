// The physics sandbox simulation (planck.js, a Box2D port): objects (circles, boxes, any outline, gears, ground
// planes, chains, water), hinges with motors and keys, glue, springs, thrusters, laser pens with optics, tracers,
// graphs, air (friction, buoyancy, wind), attraction, collision layers, killers, sounds and scripts. The same
// simulation runs in the Studio's Sandbox workspace and in exhibits (the 'sandbox' scene layer).

import * as planck from 'planck';
import type { Sandbox, SbAttachment, SbControl, SbJoint, SbObject, SbPlot } from '../../shared/model';
import { area as polyArea, convexPieces, fillPoints, gearOutline, localOutline, pointInPoly, toLocal, toWorld, worldOutline, type P } from './geom';
import { traceLaser, type OpticBody, type RaySeg } from './optics';

export interface SimHost {
  /** Exhibit variables and events for scripts (scene layers). */
  exhibit?: { get(name: string): unknown; set(name: string, v: unknown): void; emit(name: string, v?: unknown): void };
  sound?(asset: string, volume: number): void;
  log?(text: string, kind: 'error' | 'info'): void;
}

interface Tag {
  obj: string;
  part: number;
}

interface Live {
  def: SbObject;
  /** Length along its own x (wings). */
  chord: number;
  /** The body (one for most kinds; water particles and chain links have one each). */
  bodies: planck.Body[];
  /** Area (m²) of each body, for air buoyancy and wind. */
  areas: number[];
  scripts: Partial<Record<keyof NonNullable<SbObject['scripts']>, ScriptFn>>;
  /** Chains: joints between links (and to their ends). */
  inner: planck.Joint[];
  lastSound: number;
}

type ScriptFn = (e: unknown, self: ObjApi, world: WorldApi, exhibit: SimHost['exhibit']) => void;

export const LAYERS = 'ABCDEFGHIJ';
const layerBits = (s: string | undefined) => {
  let b = 0;
  for (const ch of (s ?? 'A').toUpperCase()) {
    const i = LAYERS.indexOf(ch);
    if (i >= 0) b |= 1 << i;
  }
  return b;
};

const PLANE_HALF = 2000;
const MAX_V = 8;

export const MATERIALS: Record<string, Partial<SbObject>> = {
  Default: { density: 2, friction: 0.5, restitution: 0.2 },
  Wood: { density: 0.6, friction: 0.6, restitution: 0.3, color: '#b07c46' },
  Steel: { density: 7.8, friction: 0.4, restitution: 0.25, color: '#8b98a5' },
  Rubber: { density: 1.2, friction: 0.95, restitution: 0.85, color: '#2d333b' },
  Ice: { density: 0.92, friction: 0.03, restitution: 0.05, color: '#c4e4ff', refraction: 1.31 },
  Glass: { density: 2.5, friction: 0.4, restitution: 0.15, color: '#9fd8ff', refraction: 1.5, opacity: 0.35 },
  Gold: { density: 19.3, friction: 0.5, restitution: 0.15, color: '#e3b341' },
  Stone: { density: 2.7, friction: 0.8, restitution: 0.1, color: '#6e7681' },
  Helium: { density: 0.0002, friction: 0.3, restitution: 0.4, color: '#f0b4f4' },
  Bouncy: { density: 1, friction: 0.6, restitution: 1, color: '#3fb950' },
  Mirror: { density: 2.5, friction: 0.3, restitution: 0.2, color: '#d0d7de', reflective: true },
};

/** A fresh sandbox scene. */
export function defaultSandbox(name: string, id: string): Sandbox {
  return {
    id, name,
    world: { gravity: 9.81, gravityAngle: -90, air: 0.01, airDensity: 0.0012, wind: 0, attraction: 1, hz: 60, timeScale: 1, grid: true, sky: 'day', waterSize: 0.1, viscosity: 0.3 },
    objects: [{ id: `${id}-ground`, kind: 'plane', name: 'Ground', x: 0, y: 0, angle: 0, fixed: true, density: 2, friction: 0.6, restitution: 0.1, color: '#5b8c3a', layers: 'ABCDEFGHIJ' }],
    joints: [],
    attachments: [],
    plots: [],
    view: { x: 0, y: 4, zoom: 60 },
    kiosk: { tools: ['sketch', 'drag', 'box', 'circle', 'hinge', 'spring', 'water', 'eraser'], autoplay: true, resetAfter: 120, lesson: true, pan: true },
  };
}

let uid = 0;

export class SandboxSim {
  world!: planck.World;
  def!: Sandbox;
  objs = new Map<string, Live>();
  joints = new Map<string, { def: SbJoint; joint: planck.Joint | null }>();
  atts = new Map<string, SbAttachment>();
  ground!: planck.Body;
  time = 0;
  running = false;
  keys = new Set<string>();
  /** Tracer marks (x, y, time …) and graph points (time, value …). */
  tracers = new Map<string, number[]>();
  plots = new Map<string, number[]>();
  beams: { id: string; color: string; width: number; segs: RaySeg[] }[] = [];
  /** Things scripts printed. */
  output: string[] = [];
  private acc = 0;
  private gone = new Set<string>();
  private touches: { a: string; b: string; impulse: number; at: P }[] = [];
  private dragJoint: planck.MouseJoint | null = null;
  private sceneFns: { onStart?: Function; postStep?: Function; onKey?: Function } = {};
  private errored = new Set<string>();
  private chainGroup = 0;
  private sampleAt = 0;
  /** Controls: targets switched on (buttons, switches) and values set by sliders (`target:what`). */
  private on = new Map<string, boolean>();
  private vals = new Map<string, number>();
  private reversed = new Set<string>();
  private controlled = new Set<string>();
  /** Emitters: what is owed, and what they dropped (id, time). */
  private emitAcc = new Map<string, number>();
  private emitted = new Map<string, { id: string; t: number }[]>();
  readonly api: WorldApi;

  constructor(def: Sandbox, readonly host: SimHost = {}) {
    this.api = new WorldApi(this);
    this.load(def);
  }

  /** (Re)builds everything from a scene. Running stays as it was. */
  load(def: Sandbox) {
    this.def = JSON.parse(JSON.stringify(def));
    this.objs.clear();
    this.joints.clear();
    this.atts.clear();
    this.tracers.clear();
    this.plots.clear();
    this.dragJoint = null;
    this.acc = 0;
    this.chainGroup = 0;
    const w = this.def.world;
    this.world = new planck.World({ gravity: gravityVec(w) });
    this.world.setAllowSleeping(true);
    this.ground = this.world.createBody();
    this.world.on('post-solve', (contact, impulse) => {
      const a = contact.getFixtureA().getBody().getUserData() as Tag | null;
      const b = contact.getFixtureB().getBody().getUserData() as Tag | null;
      if (!a || !b) return;
      const imp = Math.max(0, ...impulse.normalImpulses);
      const m = contact.getWorldManifold(null);
      this.touches.push({ a: a.obj, b: b.obj, impulse: imp, at: m?.points[0] ? [m.points[0].x, m.points[0].y] : [0, 0] });
    });
    this.world.on('begin-contact', (contact) => {
      if (!contact.getFixtureA().isSensor() && !contact.getFixtureB().isSensor()) return;
      const a = contact.getFixtureA().getBody().getUserData() as Tag | null;
      const b = contact.getFixtureB().getBody().getUserData() as Tag | null;
      if (a && b) this.touches.push({ a: a.obj, b: b.obj, impulse: 0, at: [0, 0] });
    });
    this.world.on('pre-solve', (contact) => {
      // Conveyor surfaces carry what touches them.
      for (const f of [contact.getFixtureA(), contact.getFixtureB()]) {
        const tag = f.getBody().getUserData() as Tag | null;
        const d = tag ? this.objs.get(tag.obj)?.def.drive : undefined;
        if (d?.kind === 'conveyor' && this.isOn(tag!.obj)) contact.setTangentSpeed((this.vals.get(`${tag!.obj}:speed`) ?? d.speed ?? 1) * (this.reversed.has(tag!.obj) ? -1 : 1));
      }
    });
    for (const o of this.def.objects) this.build(o);
    for (const j of this.def.joints) if (j.kind !== 'belt') this.buildJoint(j);
    for (const j of this.def.joints) if (j.kind === 'belt') this.buildJoint(j);
    for (const a of this.def.attachments) this.atts.set(a.id, a);
    this.on.clear();
    this.vals.clear();
    this.reversed.clear();
    this.controlled.clear();
    this.emitAcc.clear();
    this.emitted.clear();
    for (const c of this.def.kiosk?.controls ?? []) {
      if (c.kind === 'slider') {
        if (c.value !== undefined) this.vals.set(`${c.target}:${c.what ?? 'speed'}`, c.value);
      } else {
        this.controlled.add(c.target);
        if (c.kind === 'switch' && c.value) this.on.set(c.target, true);
      }
    }
    this.compileScene();
    this.updateBeams(false);
  }

  // ---------------------------------------------------------------- controls

  /** Presses (true) or lets go of (false) a button, flips a switch, or sets a slider. */
  control(c: SbControl, v: boolean | number) {
    if (c.kind === 'slider') {
      const what = c.what ?? 'speed';
      const n = Number(v);
      this.vals.set(`${c.target}:${what}`, n);
      if (c.target === 'world' && (what === 'gravity' || what === 'wind')) this.setWorld((w) => void (w[what] = n));
      return;
    }
    this.controlled.add(c.target);
    this.on.set(c.target, !!v);
    if (c.reverse && v) this.reversed.add(c.target);
    else if (c.reverse) this.reversed.delete(c.target);
    for (const b of this.bodiesOf(c.target)) b.setAwake(true);
    const j = this.joints.get(c.target)?.joint;
    if (j) {
      j.getBodyA().setAwake(true);
      j.getBodyB().setAwake(true);
    }
  }

  /** A control's state now. */
  controlValue(c: SbControl): boolean | number {
    if (c.kind === 'slider') return this.vals.get(`${c.target}:${c.what ?? 'speed'}`) ?? c.value ?? c.min ?? 0;
    return !!this.on.get(c.target);
  }

  /** Whether something a control may switch is on (things no control works are always on). */
  isOn(target: string): boolean {
    return this.controlled.has(target) ? !!this.on.get(target) : true;
  }

  private value(target: string, what: string, d: number): number {
    return this.vals.get(`${target}:${what}`) ?? d;
  }

  // ---------------------------------------------------------------- building

  private build(o: SbObject) {
    const outline = localOutline(o, 16);
    const chord = outline.length ? Math.max(...outline.map((p) => p[0])) - Math.min(...outline.map((p) => p[0])) : 0.5;
    const live: Live = { def: o, chord, bodies: [], areas: [], scripts: {}, inner: [], lastSound: -1 };
    this.objs.set(o.id, live);
    const w = this.def.world;
    const fix = (density: number): planck.FixtureOpt => ({
      density: Math.max(1e-6, density), friction: o.friction, restitution: o.restitution, isSensor: !!o.sensor,
      filterCategoryBits: layerBits(o.layers), filterMaskBits: layerBits(o.layers),
    });
    const tag = (part: number): Tag => ({ obj: o.id, part });
    if (o.kind === 'water') {
      const p = o.particles ?? [];
      for (let i = 0; i + 3 < p.length; i += 4) this.particle(live, p[i], p[i + 1], p[i + 2], p[i + 3]);
    } else if (o.kind === 'chain') {
      this.buildChain(live, fix(o.density || 2));
    } else {
      const driven = o.drive && o.drive.kind !== 'conveyor' && o.kind !== 'plane';
      const b = this.world.createBody({
        type: driven ? 'kinematic' : o.fixed || o.kind === 'plane' ? 'static' : 'dynamic',
        position: { x: o.x, y: o.y }, angle: o.angle,
        fixedRotation: !!o.noRotate,
        linearDamping: w.topDown ? 0 : w.air ?? 0, angularDamping: w.topDown ? 0 : (w.air ?? 0) * 0.5,
      });
      const f = { ...fix(o.density), isSensor: !!o.sensor || (!!o.platform && !!w.topDown) };
      let ar = 0;
      if (o.kind === 'circle') {
        b.createFixture(new planck.Circle(o.radius ?? 0.5), f);
        ar = Math.PI * (o.radius ?? 0.5) ** 2;
      } else if (o.kind === 'box') {
        b.createFixture(new planck.Box((o.w ?? 1) / 2, (o.h ?? 1) / 2), f);
        ar = (o.w ?? 1) * (o.h ?? 1);
      } else if (o.kind === 'plane') {
        b.createFixture(new planck.Box(PLANE_HALF, PLANE_HALF / 2, { x: 0, y: -PLANE_HALF / 2 }, 0), f);
        ar = 0;
      } else if (o.kind === 'gear') {
        const r = o.radius ?? 0.5;
        const teeth = Math.max(4, Math.round(o.teeth ?? 16));
        const outline = gearOutline(r, teeth);
        const root = Math.hypot(outline[0][0], outline[0][1]);
        b.createFixture(new planck.Circle(root), f);
        for (let i = 0; i < teeth; i++) {
          const q = outline.slice(i * 4, i * 4 + 4).map((p) => planck.Vec2(p[0], p[1]));
          b.createFixture(new planck.Polygon(q), f);
        }
        ar = Math.abs(polyArea(outline));
      } else if (o.kind === 'polygon') {
        for (const piece of convexPieces(o.points ?? [], MAX_V)) {
          b.createFixture(new planck.Polygon(piece.map((p) => planck.Vec2(p[0], p[1]))), f);
          ar += Math.abs(polyArea(piece));
        }
        if (!b.getFixtureList()) b.createFixture(new planck.Circle(0.05), f);
      }
      if (!o.fixed && o.kind !== 'plane' && !driven) {
        b.setLinearVelocity({ x: o.vx ?? 0, y: o.vy ?? 0 });
        b.setAngularVelocity(o.spin ?? 0);
      }
      b.setUserData(tag(0));
      live.bodies.push(b);
      live.areas.push(ar);
    }
    for (const [k, code] of Object.entries(o.scripts ?? {})) {
      const fn = this.compile(code, `${o.name || o.kind} ${k}`);
      if (fn) live.scripts[k as keyof Live['scripts']] = fn;
    }
    return live;
  }

  /** A water particle of a water object. */
  private particle(live: Live, x: number, y: number, vx: number, vy: number) {
    const o = live.def;
    const r = (this.def.world.waterSize ?? 0.1) / 2;
    const b = this.world.createBody({ type: 'dynamic', position: { x, y }, fixedRotation: true, linearDamping: 0.05 });
    b.setLinearVelocity({ x: vx, y: vy });
    b.createFixture(new planck.Circle(r), {
      density: Math.max(1e-6, o.density || 1), friction: 0, restitution: 0, isSensor: !!o.sensor,
      filterCategoryBits: layerBits(o.layers), filterMaskBits: layerBits(o.layers),
    });
    b.setUserData({ obj: o.id, part: live.bodies.length } as Tag);
    live.bodies.push(b);
    live.areas.push(Math.PI * r * r);
  }

  /** Adds water particles (x, y, vx, vy …) to a water object. */
  addParticles(id: string, pts: number[]) {
    const l = this.objs.get(id);
    if (!l || l.def.kind !== 'water') return;
    for (let i = 0; i + 3 < pts.length; i += 4) this.particle(l, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]);
    if (!this.running) l.def.particles = [...(l.def.particles ?? []), ...pts];
  }

  /** Removes the particles of a water object where `test` says (returns how many). */
  removeParticles(id: string, test: (x: number, y: number) => boolean): number {
    const l = this.objs.get(id);
    if (!l || l.def.kind !== 'water') return 0;
    let n = 0;
    for (let i = l.bodies.length - 1; i >= 0; i--) {
      const p = l.bodies[i].getPosition();
      if (!test(p.x, p.y)) continue;
      this.world.destroyBody(l.bodies[i]);
      l.bodies.splice(i, 1);
      l.areas.splice(i, 1);
      n++;
    }
    if (n && !this.running) l.def.particles = this.snapshotOf(l).particles;
    return n;
  }

  private buildChain(live: Live, f: planck.FixtureOpt) {
    const o = live.def;
    const pts = o.points ?? [];
    const link = Math.max(0.05, o.link ?? 0.3);
    const thick = Math.max(0.02, o.thickness ?? 0.08);
    const group = -(++this.chainGroup);
    // Points every `link` metres along the line.
    const along: P[] = [];
    if (pts.length) along.push(pts[0]);
    let carry = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let d = link - carry;
      while (d <= len) {
        along.push([a[0] + ((b[0] - a[0]) * d) / len, a[1] + ((b[1] - a[1]) * d) / len]);
        d += link;
      }
      carry = len - (d - link);
    }
    if (pts.length > 1 && along.length < 2) along.push(pts[pts.length - 1]);
    let prev: planck.Body | null = null;
    for (let i = 1; i < along.length; i++) {
      const a = along[i - 1], b = along[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const body = this.world.createBody({ type: 'dynamic', position: { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 }, angle: Math.atan2(b[1] - a[1], b[0] - a[0]), linearDamping: this.def.world.air ?? 0, angularDamping: 0.2 });
      body.createFixture(new planck.Box(len / 2, thick / 2), { ...f, filterGroupIndex: group });
      body.setUserData({ obj: o.id, part: i - 1 } as Tag);
      if (prev) {
        const j = this.world.createJoint(new planck.RevoluteJoint({}, prev, body, { x: a[0], y: a[1] }));
        if (j) live.inner.push(j);
      }
      live.bodies.push(body);
      live.areas.push(len * thick);
      prev = body;
    }
    const tie = (end: string, body: planck.Body | undefined, at: P) => {
      if (!body || !end) return;
      const other = end === 'bg' ? this.ground : this.bodyAt(end, at);
      if (!other) return;
      const j = this.world.createJoint(new planck.RevoluteJoint({}, other, body, { x: at[0], y: at[1] }));
      if (j) live.inner.push(j);
    };
    if (along.length > 1) {
      tie(o.ends?.[0] ?? '', live.bodies[0], along[0]);
      tie(o.ends?.[1] ?? '', live.bodies[live.bodies.length - 1], along[along.length - 1]);
    }
  }

  /** The body of an object nearest a point (chains and water have many). */
  private bodyAt(id: string, at?: P): planck.Body | null {
    if (!id || id === 'bg') return this.ground;
    const l = this.objs.get(id);
    if (!l || !l.bodies.length) return null;
    if (l.bodies.length === 1 || !at) return l.bodies[0];
    let best = l.bodies[0], d = Infinity;
    for (const b of l.bodies) {
      const p = b.getPosition();
      const dd = (p.x - at[0]) ** 2 + (p.y - at[1]) ** 2;
      if (dd < d) {
        d = dd;
        best = b;
      }
    }
    return best;
  }

  private buildJoint(j: SbJoint) {
    const entry = { def: j, joint: null as planck.Joint | null };
    this.joints.set(j.id, entry);
    if (j.kind === 'belt') {
      const J1 = this.joints.get(j.ja ?? '')?.joint, J2 = this.joints.get(j.jb ?? '')?.joint;
      if (!(J1 instanceof planck.RevoluteJoint) || !(J2 instanceof planck.RevoluteJoint)) return entry;
      const ra = wheelRadius(this.objs.get(this.joints.get(j.ja!)!.def.a)?.def), rb = wheelRadius(this.objs.get(this.joints.get(j.jb!)!.def.a)?.def);
      const ratio = (j.crossed ? 1 : -1) * (rb / ra);
      entry.joint = this.world.createJoint(new planck.GearJoint({}, J1.getBodyB(), J2.getBodyB(), J1, J2, ratio));
      return entry;
    }
    const ta = this.transformOf(j.a), tb = this.transformOf(j.b);
    if (!ta) return entry;
    const wa = toWorld(ta, j.pa);
    const wb = tb ? toWorld(tb, j.pb) : (j.b ? null : j.pb);
    const A = this.bodyAt(j.a, wa), B = j.b ? this.bodyAt(j.b, wb ?? wa) : this.ground;
    if (!A || !B || A === B || !wb) return entry;
    if (A.isStatic() && B.isStatic()) return entry;
    let joint: planck.Joint | null = null;
    if (j.kind === 'hinge') {
      const lim = j.limits;
      joint = new planck.RevoluteJoint({
        enableMotor: !!j.motor && !j.keys?.cw && !j.keys?.ccw, motorSpeed: motorSpeed(j), maxMotorTorque: j.torque ?? 1000,
        enableLimit: !!lim, lowerAngle: lim ? (lim[0] * Math.PI) / 180 : 0, upperAngle: lim ? (lim[1] * Math.PI) / 180 : 0,
      }, B, A, { x: wa[0], y: wa[1] });
    } else if (j.kind === 'fixate') {
      joint = new planck.WeldJoint({}, B, A, { x: wa[0], y: wa[1] });
    } else if (j.kind === 'spring') {
      const ma = A.isStatic() ? Infinity : A.getMass(), mb = B.isStatic() ? Infinity : B.getMass();
      const m = !Number.isFinite(ma) ? mb : !Number.isFinite(mb) ? ma : (ma * mb) / (ma + mb);
      const k = Math.max(0.01, j.k ?? 50);
      const hz = Math.min(30, Math.sqrt(k / Math.max(1e-4, m)) / (2 * Math.PI));
      const len = j.length && j.length > 0 ? j.length : Math.hypot(wb[0] - wa[0], wb[1] - wa[1]);
      joint = new planck.DistanceJoint({ frequencyHz: hz, dampingRatio: j.damping ?? 0.1, length: len, collideConnected: true }, A, B, { x: wa[0], y: wa[1] }, { x: wb[0], y: wb[1] });
    }
    if (joint) entry.joint = this.world.createJoint(joint);
    return entry;
  }

  // ---------------------------------------------------------------- reading the state

  /** Where an object is now (its first body for water and chains). */
  transformOf(id: string): { x: number; y: number; angle: number } | null {
    if (!id || id === 'bg') return null;
    const l = this.objs.get(id);
    if (!l) return null;
    if (l.def.kind === 'water' || l.def.kind === 'chain') return { x: 0, y: 0, angle: 0 };
    const b = l.bodies[0];
    if (!b) return { x: l.def.x, y: l.def.y, angle: l.def.angle };
    const p = b.getPosition();
    return { x: p.x, y: p.y, angle: b.getAngle() };
  }

  /** The object (on top) at a world point, or null. */
  objectAt(p: P): string | null {
    const ids = this.objectsAt(p);
    return ids[ids.length - 1] ?? null;
  }

  /** Every object at a point, bottom to top (planes first). */
  objectsAt(p: P): string[] {
    const hits = new Set<string>();
    const r = 0.001;
    this.world.queryAABB({ lowerBound: { x: p[0] - r, y: p[1] - r }, upperBound: { x: p[0] + r, y: p[1] + r } }, (f) => {
      const tag = f.getBody().getUserData() as Tag | null;
      if (tag && (f.testPoint({ x: p[0], y: p[1] }) || this.objs.get(tag.obj)?.def.kind === 'water')) hits.add(tag.obj);
      return true;
    });
    const order = this.def.objects.map((o) => o.id);
    return [...hits].sort((a, b) => {
      const pa = this.objs.get(a)?.def.kind === 'plane' ? -1 : order.indexOf(a);
      const pb = this.objs.get(b)?.def.kind === 'plane' ? -1 : order.indexOf(b);
      return pa - pb;
    });
  }

  /** The current state of every object (positions and speeds when it has run). */
  objects(): SbObject[] {
    const out: SbObject[] = [];
    for (const o of this.def.objects) {
      if (this.gone.has(o.id)) continue;
      const l = this.objs.get(o.id);
      if (!l) continue;
      out.push(this.snapshotOf(l));
    }
    return out;
  }

  private snapshotOf(l: Live): SbObject {
    const o: SbObject = JSON.parse(JSON.stringify(l.def));
    if (o.kind === 'water') {
      const p: number[] = [];
      for (const b of l.bodies) {
        const x = b.getPosition(), v = b.getLinearVelocity();
        p.push(r4(x.x), r4(x.y), r4(v.x), r4(v.y));
      }
      o.particles = p;
    } else if (o.kind === 'chain') {
      const pts: P[] = [];
      l.bodies.forEach((b, i) => {
        const f = b.getFixtureList()!;
        const shape = f.getShape() as planck.Polygon;
        const hx = Math.abs(shape.m_vertices[1].x);
        const t = { x: b.getPosition().x, y: b.getPosition().y, angle: b.getAngle() };
        if (i === 0) pts.push(toWorld(t, [-hx, 0]).map(r4) as P);
        pts.push(toWorld(t, [hx, 0]).map(r4) as P);
      });
      if (pts.length >= 2) o.points = pts;
    } else if (l.bodies[0] && this.time > 0) {
      const b = l.bodies[0];
      const p = b.getPosition(), v = b.getLinearVelocity();
      o.x = r4(p.x);
      o.y = r4(p.y);
      o.angle = r4(b.getAngle());
      if (!o.fixed && o.kind !== 'plane') {
        o.vx = r4(v.x);
        o.vy = r4(v.y);
        o.spin = r4(b.getAngularVelocity());
      }
    }
    return o;
  }

  /** The whole scene as it is now. */
  scene(): Sandbox {
    return {
      ...JSON.parse(JSON.stringify(this.def)),
      objects: this.objects(),
      joints: [...this.joints.values()].map((j) => j.def).filter((j) => this.objs.has(j.a) && (!j.b || this.objs.has(j.b))),
      attachments: [...this.atts.values()].filter((a) => !a.on || this.objs.has(a.on)),
    };
  }

  /** A body's mass (kg) and speed. */
  info(id: string): { mass: number; area: number; speed: number; vx: number; vy: number; spin: number; inertia: number } | null {
    const l = this.objs.get(id);
    if (!l) return null;
    let mass = 0, area = 0, vx = 0, vy = 0, inertia = 0;
    l.bodies.forEach((b, i) => {
      if (!b.isStatic()) mass += b.getMass();
      area += l.areas[i];
      const v = b.getLinearVelocity();
      vx += v.x * (b.getMass() || 1);
      vy += v.y * (b.getMass() || 1);
      inertia += b.getInertia();
    });
    const m = mass || l.bodies.length || 1;
    vx /= m;
    vy /= m;
    const spin = l.bodies[0]?.getAngularVelocity() ?? 0;
    return { mass, area, speed: Math.hypot(vx, vy), vx, vy, spin, inertia };
  }

  // ---------------------------------------------------------------- changing it

  /** Adds an object (during a run its onSpawn script runs). */
  add(o: SbObject): string {
    this.def.objects.push(o);
    const l = this.build(o);
    this.gone.delete(o.id);
    if (this.running) this.call(l, 'onSpawn', {});
    return o.id;
  }

  remove(id: string) {
    if (this.world.isLocked()) {
      this.gone.add(id);
      return;
    }
    this.removeNow(id);
  }

  /** Belts that turn with the given hinges (they must go before the hinges). */
  private beltsOn(hinges: Set<string>): SbJoint[] {
    return [...this.joints.values()].map((j) => j.def).filter((j) => j.kind === 'belt' && (hinges.has(j.ja ?? '') || hinges.has(j.jb ?? '')));
  }

  private dropJoint(id: string) {
    const e = this.joints.get(id);
    if (e?.joint) this.world.destroyJoint(e.joint);
    this.joints.delete(id);
  }

  private removeNow(id: string) {
    const l = this.objs.get(id);
    if (!l) return;
    const hinges = new Set([...this.joints.values()].filter((j) => j.def.a === id || j.def.b === id).map((j) => j.def.id));
    for (const b of this.beltsOn(hinges)) {
      this.dropJoint(b.id);
      this.def.joints = this.def.joints.filter((x) => x.id !== b.id);
    }
    for (const [jid, j] of this.joints) {
      if (j.def.a === id || j.def.b === id) {
        if (j.joint) this.world.destroyJoint(j.joint);
        this.joints.delete(jid);
      }
    }
    for (const b of l.bodies) {
      if (this.dragJoint && (this.dragJoint.getBodyB() === b)) this.endDrag();
      this.world.destroyBody(b);
    }
    for (const [aid, a] of this.atts) if (a.on === id) this.atts.delete(aid);
    this.objs.delete(id);
    this.def.objects = this.def.objects.filter((o) => o.id !== id);
    this.def.joints = this.def.joints.filter((j) => j.a !== id && j.b !== id);
    this.def.attachments = this.def.attachments.filter((a) => a.on !== id);
    this.gone.delete(id);
  }

  /** Changes an object (it is built again where it is now; joints on it are made again). */
  change(id: string, fn: (o: SbObject) => void) {
    const l = this.objs.get(id);
    if (!l) return;
    const now = this.snapshotOf(l);
    fn(now);
    const idx = this.def.objects.findIndex((o) => o.id === id);
    const touching = [...this.joints.values()].filter((j) => j.def.a === id || j.def.b === id).map((j) => j.def);
    const belts = this.beltsOn(new Set(touching.map((j) => j.id)));
    for (const j of [...belts, ...touching]) this.dropJoint(j.id);
    for (const j of l.inner) this.world.destroyJoint(j);
    for (const b of l.bodies) this.world.destroyBody(b);
    this.def.objects[idx] = now;
    this.build(now);
    for (const j of touching) this.buildJoint(j);
    for (const j of belts) this.buildJoint(j);
  }

  addJoint(j: SbJoint) {
    this.def.joints.push(j);
    this.buildJoint(j);
  }

  removeJoint(id: string) {
    for (const b of this.beltsOn(new Set([id]))) {
      this.dropJoint(b.id);
      this.def.joints = this.def.joints.filter((x) => x.id !== b.id);
    }
    this.dropJoint(id);
    this.def.joints = this.def.joints.filter((j) => j.id !== id);
  }

  changeJoint(id: string, fn: (j: SbJoint) => void) {
    const e = this.joints.get(id);
    if (!e) return;
    const j = JSON.parse(JSON.stringify(e.def)) as SbJoint;
    fn(j);
    const belts = this.beltsOn(new Set([id]));
    for (const b of belts) this.dropJoint(b.id);
    this.dropJoint(id);
    const i = this.def.joints.findIndex((x) => x.id === id);
    if (i >= 0) this.def.joints[i] = j;
    this.buildJoint(j);
    for (const b of belts) this.buildJoint(b);
  }

  // ---------------------------------------------------------------- pegs and parts

  /** Takes a round thing off its peg (when it is picked up). */
  unpeg(id: string) {
    for (const j of [...this.joints.values()].map((x) => x.def)) if (j.peg && j.a === id) this.removeJoint(j.id);
  }

  /** A round thing dropped near a peg hangs on it (returns the peg). */
  snapToPeg(id: string): string | null {
    const l = this.objs.get(id);
    if (!l || !['circle', 'gear'].includes(l.def.kind) || l.def.fixed) return null;
    const t = this.transformOf(id)!;
    let best: SbAttachment | null = null, d = Infinity;
    for (const a of this.atts.values()) {
      if (a.kind !== 'peg') continue;
      const pose = this.attachmentPose(a);
      if (!pose) continue;
      const dd = Math.hypot(pose.at[0] - t.x, pose.at[1] - t.y);
      if (dd < (a.snap ?? 0.35) && dd < d) {
        d = dd;
        best = a;
      }
    }
    if (!best) return null;
    // A peg holds one thing (nothing else may already turn there on the background).
    const pose = this.attachmentPose(best)!;
    for (const j of this.joints.values()) {
      if (j.def.kind !== 'hinge' || j.def.b || j.def.a === id) continue;
      const e = this.jointEnds(j.def.id);
      if (e && Math.hypot(e[0][0] - pose.at[0], e[0][1] - pose.at[1]) < 0.05) return null;
    }
    this.unpeg(id);
    this.place(id, pose.at[0], pose.at[1], t.angle);
    this.addJoint({ id: `${best.id}~${id}`, kind: 'hinge', a: id, b: '', pa: [0, 0], pb: pose.at, peg: true });
    return best.id;
  }

  /** A copy of a ready-made part at a place. */
  spawnPart(template: SbObject, x: number, y: number): string {
    const o: SbObject = JSON.parse(JSON.stringify(template));
    o.id = `P${Date.now().toString(36)}${(uid++).toString(36)}`;
    o.x = x;
    o.y = y;
    if (o.kind === 'chain' && o.points?.length) {
      const c = o.points[0];
      o.points = o.points.map((p) => [p[0] - c[0] + x, p[1] - c[1] + y]);
    }
    return this.add(o);
  }

  addAttachment(a: SbAttachment) {
    this.def.attachments.push(a);
    this.atts.set(a.id, a);
  }

  removeAttachment(id: string) {
    this.atts.delete(id);
    this.tracers.delete(id);
    this.def.attachments = this.def.attachments.filter((a) => a.id !== id);
  }

  changeAttachment(id: string, fn: (a: SbAttachment) => void) {
    const a = this.atts.get(id);
    if (!a) return;
    fn(a);
    const i = this.def.attachments.findIndex((x) => x.id === id);
    if (i >= 0) this.def.attachments[i] = a;
  }

  /** Moves an object to a place (and stops it). */
  place(id: string, x: number, y: number, angle?: number) {
    const l = this.objs.get(id);
    if (!l) return;
    if (l.def.kind === 'water' || l.def.kind === 'chain') {
      const t = this.transformOf(id)!;
      const dx = x - t.x, dy = y - t.y;
      for (const b of l.bodies) {
        const p = b.getPosition();
        b.setTransform({ x: p.x + dx, y: p.y + dy }, b.getAngle());
      }
      if (l.def.points) l.def.points = l.def.points.map((p) => [p[0] + dx, p[1] + dy]);
      if (l.def.particles) for (let i = 0; i + 1 < l.def.particles.length; i += 4) {
        l.def.particles[i] += dx;
        l.def.particles[i + 1] += dy;
      }
      return;
    }
    const b = l.bodies[0];
    const a = angle ?? b.getAngle();
    b.setTransform({ x, y }, a);
    b.setLinearVelocity({ x: 0, y: 0 });
    b.setAngularVelocity(0);
    b.setAwake(true);
    l.def.x = x;
    l.def.y = y;
    l.def.angle = a;
    l.def.vx = l.def.vy = l.def.spin = 0;
  }

  setWorld(fn: (w: Sandbox['world']) => void) {
    fn(this.def.world);
    this.world.setGravity(gravityVec(this.def.world));
    for (const l of this.objs.values()) for (const b of l.bodies) {
      b.setLinearDamping(this.def.world.air ?? 0);
      b.setAngularDamping((this.def.world.air ?? 0) * 0.5);
      b.setAwake(true);
    }
  }

  /** Turns a shape into water filling the same place. */
  liquify(id: string) {
    const l = this.objs.get(id);
    if (!l || ['water', 'plane', 'chain'].includes(l.def.kind)) return null;
    const now = this.snapshotOf(l);
    const size = this.def.world.waterSize ?? 0.1;
    const pts = fillPoints(worldOutline(now, 32), size);
    if (!pts.length) return null;
    const v = l.bodies[0].getLinearVelocity();
    const water: SbObject = { id: `W${Date.now().toString(36)}${(uid++).toString(36)}`, kind: 'water', name: 'Water', x: 0, y: 0, angle: 0, density: 1, friction: 0, restitution: 0, color: '#3d8fd6', opacity: 0.8, layers: now.layers, particles: pts.flatMap((p) => [p[0], p[1], v.x, v.y]) };
    this.remove(id);
    this.add(water);
    return water.id;
  }

  /** Grabbing a thing while it runs (the drag tool): it follows the pointer on a spring. */
  startDrag(p: P): string | null {
    const id = this.objectAt(p);
    if (!id) return null;
    const l = this.objs.get(id)!;
    const b = this.bodyAt(id, p);
    if (!b || b.isStatic() || l.def.kind === 'plane') return null;
    this.endDrag();
    this.unpeg(id);
    b.setAwake(true);
    this.dragJoint = this.world.createJoint(new planck.MouseJoint({ maxForce: 600 * Math.max(0.2, b.getMass()), frequencyHz: 6, dampingRatio: 0.8 }, this.ground, b, { x: p[0], y: p[1] }));
    this.dragged = id;
    return id;
  }

  private dragged = '';

  moveDrag(p: P) {
    this.dragJoint?.setTarget({ x: p[0], y: p[1] });
  }

  endDrag() {
    if (this.dragJoint) this.world.destroyJoint(this.dragJoint);
    this.dragJoint = null;
    if (this.dragged && this.objs.has(this.dragged)) this.snapToPeg(this.dragged);
    this.dragged = '';
  }

  get dragging(): boolean {
    return !!this.dragJoint;
  }

  dragLine(): [P, P] | null {
    const j = this.dragJoint;
    if (!j) return null;
    const t = j.getTarget();
    const a = j.getAnchorB();
    return [[a.x, a.y], [t.x, t.y]];
  }

  // ---------------------------------------------------------------- running

  /** Starts running (scripts' onStart and onSpawn run on the first start). */
  start() {
    if (this.running) return;
    this.running = true;
    if (this.time === 0) {
      this.callScene('onStart');
      for (const l of this.objs.values()) this.call(l, 'onSpawn', {});
    }
  }

  stop() {
    this.running = false;
    this.endDrag();
  }

  /** Advances by real seconds (steps of 1/hz, sped up or slowed by the time scale). */
  advance(realDt: number) {
    if (!this.running) return;
    const w = this.def.world;
    const dt = 1 / Math.max(10, Math.min(600, w.hz ?? 60));
    this.acc += Math.min(0.1, Math.max(0, realDt)) * Math.max(0, w.timeScale ?? 1);
    let n = 0;
    while (this.acc >= dt && n < 16) {
      this.step(dt);
      this.acc -= dt;
      n++;
    }
    if (n === 16) this.acc = 0;
  }

  /** The length of the current step (s). */
  private dt = 1 / 60;

  /** One step of the simulation. */
  step(dt: number) {
    this.dt = dt;
    const w = this.def.world;
    const g = gravityVec(w);
    const gl = Math.hypot(g.x, g.y);
    const airDensity = (w.air ?? 0) > 0 && !w.topDown ? (w.airDensity ?? 0.0012) : 0;
    const wind = w.wind ?? 0;
    const attractors: { b: planck.Body; a: number }[] = [];
    for (const l of this.objs.values()) {
      for (let i = 0; i < l.bodies.length; i++) {
        const b = l.bodies[i];
        if (!b.isDynamic() || !b.isAwake()) continue;
        const A = l.areas[i];
        // Air: things lighter than air rise (buoyancy); wind pushes.
        if (airDensity > 0 && A > 0 && gl > 0) b.applyForceToCenter({ x: (-g.x * airDensity * A), y: (-g.y * airDensity * A) }, false);
        if (wind && A > 0) {
          const v = b.getLinearVelocity();
          b.applyForceToCenter({ x: clampPush((wind - v.x) * Math.sqrt(A) * 0.6, b.getMass(), wind - v.x, dt), y: 0 }, true);
        }
      }
      if (l.def.attraction && l.bodies[0]) attractors.push({ b: l.bodies[0], a: l.def.attraction });
    }
    const G = w.attraction ?? 1;
    for (let i = 0; i < attractors.length; i++) {
      for (let k = i + 1; k < attractors.length; k++) {
        const p = attractors[i].b.getWorldCenter(), q = attractors[k].b.getWorldCenter();
        const dx = q.x - p.x, dy = q.y - p.y;
        const r2 = Math.max(0.04, dx * dx + dy * dy);
        const r = Math.sqrt(r2);
        const f = (G * attractors[i].a * attractors[k].a) / r2;
        attractors[i].b.applyForceToCenter({ x: (f * dx) / r, y: (f * dy) / r }, true);
        attractors[k].b.applyForceToCenter({ x: (-f * dx) / r, y: (-f * dy) / r }, true);
      }
    }
    this.thrust();
    this.motors();
    this.drives(dt);
    this.fans();
    this.wings();
    if (w.topDown) this.floor(dt);
    this.waterForces();
    this.touches.length = 0;
    this.world.step(dt, 8, 3);
    this.time += dt;
    this.afterStep(dt);
    this.emit(dt);
  }

  /** Things that move by themselves (kinematic): spin, shake, slide. */
  private drives(dt: number) {
    for (const l of this.objs.values()) {
      const d = l.def.drive;
      const b = l.bodies[0];
      if (!d || !b || d.kind === 'conveyor' || !b.isKinematic()) continue;
      const on = this.isOn(l.def.id);
      const sign = this.reversed.has(l.def.id) ? -1 : 1;
      const ax = ((d.axis ?? 0) * Math.PI) / 180;
      const ux = Math.cos(ax), uy = Math.sin(ax);
      if (!on) {
        b.setLinearVelocity({ x: 0, y: 0 });
        b.setAngularVelocity(0);
        continue;
      }
      if (d.kind === 'spin') b.setAngularVelocity(((this.value(l.def.id, 'speed', d.speed ?? 10) * Math.PI * 2) / 60) * sign);
      else if (d.kind === 'slide') {
        const v = this.value(l.def.id, 'speed', d.speed ?? 0.5) * sign;
        b.setLinearVelocity({ x: ux * v, y: uy * v });
      } else if (d.kind === 'shake') {
        const A = this.value(l.def.id, 'amplitude', d.amplitude ?? 0.1);
        const f = this.value(l.def.id, 'frequency', d.frequency ?? 2);
        const t1 = this.time + dt;
        const off = A * Math.sin(2 * Math.PI * f * t1);
        const tx = l.def.x + ux * off, ty = l.def.y + uy * off;
        const p = b.getPosition();
        b.setLinearVelocity({ x: (tx - p.x) / dt, y: (ty - p.y) / dt });
      }
      b.setAwake(true);
    }
  }

  /** Fans blow what is in front of them (light and wide things fly further). */
  private fans() {
    const fans = [...this.atts.values()].filter((a) => a.kind === 'fan' && this.isOn(a.id) && (!a.keys || a.keys.split(/\s+/).some((k) => k && this.keys.has(k))));
    if (!fans.length) return;
    for (const a of fans) {
      const pose = this.attachmentPose(a);
      if (!pose) continue;
      const dx = Math.cos(pose.angle), dy = Math.sin(pose.angle);
      const reach = a.reach ?? 4, half = (a.spread ?? 0.8) / 2;
      // The air leaves at this speed (m/s) and slows with distance; things are pushed by how much faster it is.
      const air = this.value(a.id, 'force', a.force ?? 5);
      for (const l of this.objs.values()) {
        if (l.def.id === a.on) continue;
        l.bodies.forEach((b, i) => {
          if (!b.isDynamic()) return;
          const c = b.getWorldCenter();
          const rx = c.x - pose.at[0], ry = c.y - pose.at[1];
          const along = rx * dx + ry * dy;
          if (along <= 0 || along > reach) return;
          const across = Math.abs(-rx * dy + ry * dx);
          if (across > half) return;
          const u = air * (1 - along / reach) * (1 - (across / half) * 0.5);
          const v = b.getLinearVelocity();
          const rel = u - (v.x * dx + v.y * dy);
          // Never more than brings it to the air's speed in one step (light things would shake otherwise).
          const k = clampPush(0.3 * rel * Math.abs(rel) * Math.sqrt(Math.max(1e-4, l.areas[i])), b.getMass(), rel, this.dt);
          b.applyForceToCenter({ x: dx * k, y: dy * k }, true);
        });
      }
    }
  }

  /**
   * Wings (things with aero): lift across the airflow and drag along it, at the centre, and a turn that keeps the
   * nose a little above the flight path (trim), so flyers glide. The wing's size comes from its length (nose along +x).
   */
  private wings() {
    for (const l of this.objs.values()) {
      const k = l.def.aero;
      const b = l.bodies[0];
      if (!k || !b || !b.isDynamic()) continue;
      const v = b.getLinearVelocity();
      const sp2 = v.x * v.x + v.y * v.y;
      if (sp2 < 0.04) continue;
      const sp = Math.sqrt(sp2);
      const ang = b.getAngle();
      const nx = Math.cos(ang), ny = Math.sin(ang);
      // Angle of attack: from the flight path to the nose (anticlockwise positive).
      const alpha = Math.atan2(v.x * ny - v.y * nx, v.x * nx + v.y * ny);
      const chord = l.chord;
      const S = 0.15 * k * chord * chord;
      const qS = 0.6 * sp2 * S;
      const a = Math.abs(alpha);
      const cl = (a < 0.3 ? 5.5 * alpha : Math.sign(alpha) * 1.65 * Math.max(0.35, Math.cos(a - 0.3))) * (a > Math.PI / 2 ? -1 : 1);
      const cd = 0.03 + 1.2 * Math.sin(alpha) ** 2;
      const most = (b.getMass() * sp) / this.dt * 0.5;
      const lift = Math.max(-most, Math.min(most, qS * cl));
      const drag = Math.min(most, qS * cd);
      const ux = v.x / sp, uy = v.y / sp;
      b.applyForceToCenter({ x: -uy * lift - ux * drag, y: ux * lift - uy * drag }, true);
      // Trim: the nose settles a little above the flight path; turning is damped.
      const trim = 0.08;
      const torque = -0.5 * qS * chord * Math.sin(alpha - trim) - 0.25 * qS * chord * chord * b.getAngularVelocity() / Math.max(1, sp);
      const I = b.getInertia();
      const mostT = (I * Math.max(1, Math.abs(b.getAngularVelocity()) + 1)) / this.dt * 0.5;
      b.applyTorque(Math.max(-mostT, Math.min(mostT, torque)), true);
    }
  }

  /** Seen from above: things slide on the floor (friction) and ride the platforms under them. */
  private floor(dt: number) {
    const w = this.def.world;
    const mu = w.floorFriction ?? 0.4;
    const platforms = [...this.objs.values()].filter((l) => l.def.platform && l.bodies[0]);
    const outline = new Map<string, P[]>();
    for (const pl of platforms) outline.set(pl.def.id, this.outline(pl.def.id));
    for (const l of this.objs.values()) {
      if (l.def.platform) continue;
      l.bodies.forEach((b) => {
        if (!b.isDynamic()) return;
        const c = b.getWorldCenter();
        let tvx = 0, tvy = 0, tw = 0, m = mu;
        for (let i = platforms.length - 1; i >= 0; i--) {
          const pl = platforms[i];
          if (!pointInPoly([c.x, c.y], outline.get(pl.def.id)!)) continue;
          const pb = pl.bodies[0];
          const pv = pb.getLinearVelocityFromWorldPoint(c);
          tvx = pv.x;
          tvy = pv.y;
          tw = pb.getAngularVelocity();
          m = pl.def.friction ?? mu;
          break;
        }
        const v = b.getLinearVelocity();
        const rx = tvx - v.x, ry = tvy - v.y;
        const rel = Math.hypot(rx, ry);
        const dv = Math.min(rel, m * 9.81 * dt);
        if (rel > 1e-6) b.setLinearVelocity({ x: v.x + (rx / rel) * dv, y: v.y + (ry / rel) * dv });
        const wv = b.getAngularVelocity();
        const dw = Math.min(Math.abs(tw - wv), m * 9.81 * dt * 4);
        b.setAngularVelocity(wv + Math.sign(tw - wv) * dw);
        b.setAwake(true);
      });
    }
  }

  /** Emitters pour water or drop copies of a thing. */
  private emit(dt: number) {
    for (const a of this.atts.values()) {
      if (a.kind !== 'emitter' || !this.isOn(a.id)) continue;
      const pose = this.attachmentPose(a);
      if (!pose) continue;
      const rate = this.value(a.id, 'rate', a.rate ?? 10);
      let owed = (this.emitAcc.get(a.id) ?? 0) + rate * dt;
      const speed = a.speed ?? 1;
      const dx = Math.cos(pose.angle), dy = Math.sin(pose.angle);
      let list = this.emitted.get(a.id);
      if (!list) this.emitted.set(a.id, (list = []));
      while (owed >= 1) {
        owed -= 1;
        const jitter = (Math.random() - 0.5) * 0.02;
        const x = pose.at[0] + dx * 0.05 + -dy * jitter, y = pose.at[1] + dy * 0.05 + dx * jitter;
        if (!a.template) {
          const wid = `${a.id}~water`;
          if (!this.objs.has(wid)) this.add({ id: wid, kind: 'water', name: 'Water', x: 0, y: 0, angle: 0, density: 1, friction: 0, restitution: 0, color: a.color ?? '#3d8fd6', opacity: 0.8, particles: [], refraction: 1.33 });
          const l = this.objs.get(wid)!;
          this.particle(l, x, y, dx * speed, dy * speed);
          if (a.max && l.bodies.length > a.max) {
            this.world.destroyBody(l.bodies[0]);
            l.bodies.shift();
            l.areas.shift();
          }
        } else {
          const o: SbObject = JSON.parse(JSON.stringify(a.template));
          o.id = `${a.id}~${(uid++).toString(36)}`;
          o.x = x;
          o.y = y;
          o.vx = dx * speed;
          o.vy = dy * speed;
          this.add(o);
          list.push({ id: o.id, t: this.time });
          if (a.max && list.length > a.max) this.removeNow(list.shift()!.id);
        }
      }
      this.emitAcc.set(a.id, owed);
      if (a.life && a.template) while (list.length && this.time - list[0].t > a.life) this.removeNow(list.shift()!.id);
    }
  }

  private thrust() {
    for (const a of this.atts.values()) {
      if (a.kind !== 'thruster' || !a.on) continue;
      if (this.controlled.has(a.id) ? !this.on.get(a.id) : a.keys && !a.keys.split(/\s+/).some((k) => k && this.keys.has(k))) continue;
      const b = this.bodyAt(a.on);
      if (!b || !b.isDynamic()) continue;
      const t = { x: b.getPosition().x, y: b.getPosition().y, angle: b.getAngle() };
      const at = toWorld(t, a.at);
      const ang = t.angle + a.angle;
      const f = this.value(a.id, 'force', a.force ?? 20);
      b.applyForce({ x: Math.cos(ang) * f, y: Math.sin(ang) * f }, { x: at[0], y: at[1] }, true);
    }
  }

  private motors() {
    for (const { def, joint } of this.joints.values()) {
      if (def.kind !== 'hinge' || !joint) continue;
      const r = joint as planck.RevoluteJoint;
      if (this.controlled.has(def.id) || this.vals.has(`${def.id}:speed`)) {
        const on = this.controlled.has(def.id) ? !!this.on.get(def.id) : !!def.motor;
        const speed = Math.abs(motorSpeed({ ...def, speed: this.value(def.id, 'speed', def.speed ?? 30) })) * (def.reverse ? -1 : 1) * (this.reversed.has(def.id) ? -1 : 1);
        r.enableMotor(on);
        r.setMotorSpeed(speed);
        r.setMaxMotorTorque(def.torque ?? 1000);
        if (on) {
          r.getBodyA().setAwake(true);
          r.getBodyB().setAwake(true);
        }
        continue;
      }
      if (!(def.keys?.cw || def.keys?.ccw || def.keys?.brake)) continue;
      const k = def.keys!;
      const cw = !!k.cw && this.keys.has(k.cw), ccw = !!k.ccw && this.keys.has(k.ccw), brake = !!k.brake && this.keys.has(k.brake);
      const speed = Math.abs(motorSpeed(def));
      if (brake) {
        r.enableMotor(true);
        r.setMotorSpeed(0);
        r.setMaxMotorTorque((def.torque ?? 1000) * 4);
      } else if (cw || ccw) {
        r.enableMotor(true);
        r.setMotorSpeed(ccw ? speed : -speed);
        r.setMaxMotorTorque(def.torque ?? 1000);
      } else r.enableMotor(false);
      r.getBodyA().setAwake(true);
      r.getBodyB().setAwake(true);
    }
  }

  /** Water: neighbouring particles share their speed a little (viscosity) and hold together a little. */
  private waterForces() {
    const vis = this.def.world.viscosity ?? 0.3;
    if (vis <= 0) return;
    const size = this.def.world.waterSize ?? 0.1;
    const h = size * 1.6;
    const cell = new Map<string, planck.Body[]>();
    const all: planck.Body[] = [];
    for (const l of this.objs.values()) if (l.def.kind === 'water') for (const b of l.bodies) {
      const p = b.getPosition();
      const key = `${Math.floor(p.x / h)},${Math.floor(p.y / h)}`;
      let c = cell.get(key);
      if (!c) cell.set(key, (c = []));
      c.push(b);
      all.push(b);
    }
    if (all.length < 2) return;
    for (const b of all) {
      const p = b.getPosition();
      const cx = Math.floor(p.x / h), cy = Math.floor(p.y / h);
      const v = b.getLinearVelocity();
      let sx = 0, sy = 0, n = 0;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const c = cell.get(`${cx + dx},${cy + dy}`);
        if (!c) continue;
        for (const o of c) {
          if (o === b) continue;
          const q = o.getPosition();
          const d2 = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
          if (d2 > h * h) continue;
          const w = 1 - Math.sqrt(d2) / h;
          const u = o.getLinearVelocity();
          sx += (u.x - v.x) * w;
          sy += (u.y - v.y) * w;
          n++;
        }
      }
      if (n) {
        const m = b.getMass();
        const k = (vis * 30 * m) / Math.max(1, n);
        b.applyForceToCenter({ x: sx * k, y: sy * k }, false);
      }
    }
  }

  private afterStep(dt: number) {
    // Touches: killers, sounds, scripts.
    for (const t of this.touches) {
      const A = this.objs.get(t.a), B = this.objs.get(t.b);
      if (!A || !B) continue;
      for (const [x, y] of [[A, B], [B, A]] as [Live, Live][]) {
        if (x.def.killer && !y.def.immortal && y.def.kind !== 'plane') {
          if (y.def.kind === 'water') this.removeParticleNear(y, t.at);
          else this.gone.add(y.def.id);
        }
        if (x.def.sound && t.impulse > 1.5 && this.time - x.lastSound > 0.12) {
          x.lastSound = this.time;
          this.host.sound?.(x.def.sound, Math.min(1, t.impulse / 25));
        }
        if (x.scripts.onCollide) this.call(x, 'onCollide', { other: this.api.obj(y.def.id), impulse: t.impulse, at: { x: t.at[0], y: t.at[1] } });
      }
    }
    for (const id of [...this.gone]) this.removeNow(id);
    for (const l of this.objs.values()) if (l.scripts.postStep) this.call(l, 'postStep', { dt });
    if (this.sceneFns.postStep) this.runScene('postStep', dt);
    // Marks and graphs, 30 times a second.
    if (this.time >= this.sampleAt) {
      this.sampleAt = this.time + 1 / 30;
      this.sampleTracers();
      this.samplePlots();
    }
    this.updateBeams(true);
    if (this.dragJoint) this.dragJoint.getBodyB().setAwake(true);
    void dt;
  }

  private removeParticleNear(l: Live, at: P) {
    let best = -1, d = Infinity;
    l.bodies.forEach((b, i) => {
      const p = b.getPosition();
      const dd = (p.x - at[0]) ** 2 + (p.y - at[1]) ** 2;
      if (dd < d) {
        d = dd;
        best = i;
      }
    });
    if (best < 0) return;
    const b = l.bodies[best];
    l.bodies.splice(best, 1);
    l.areas.splice(best, 1);
    // Touches are handled after the step, when the world may change.
    this.world.destroyBody(b);
  }

  private sampleTracers() {
    for (const a of this.atts.values()) {
      if (a.kind !== 'tracer') continue;
      const t = this.transformOf(a.on);
      const b = this.bodyAt(a.on);
      if (!t || !b) continue;
      const p = toWorld({ x: b.getPosition().x, y: b.getPosition().y, angle: b.getAngle() }, a.at);
      let m = this.tracers.get(a.id);
      if (!m) this.tracers.set(a.id, (m = []));
      m.push(p[0], p[1], this.time);
      const fade = a.fade ?? 5;
      let cut = 0;
      while (cut < m.length && m[cut + 2] < this.time - fade) cut += 3;
      if (cut) m.splice(0, cut);
    }
  }

  private samplePlots() {
    for (const p of this.def.plots ?? []) {
      const v = this.quantity(p);
      if (v === null) continue;
      let m = this.plots.get(p.id);
      if (!m) this.plots.set(p.id, (m = []));
      m.push(this.time, v);
      if (m.length > 2 * 30 * 60) m.splice(0, m.length - 2 * 30 * 60);
    }
  }

  /** A plotted quantity of an object now. */
  quantity(p: Pick<SbPlot, 'obj' | 'what'>): number | null {
    const l = this.objs.get(p.obj);
    const b = l?.bodies[0];
    if (!b) return null;
    const pos = b.getWorldCenter(), v = b.getLinearVelocity();
    const g = gravityVec(this.def.world);
    const gl = Math.hypot(g.x, g.y);
    const height = gl ? -(pos.x * g.x + pos.y * g.y) / gl : 0;
    const kinetic = 0.5 * b.getMass() * (v.x * v.x + v.y * v.y) + 0.5 * b.getInertia() * b.getAngularVelocity() ** 2;
    const potential = b.getMass() * gl * height;
    switch (p.what) {
      case 'x': return pos.x;
      case 'y': return pos.y;
      case 'vx': return v.x;
      case 'vy': return v.y;
      case 'speed': return Math.hypot(v.x, v.y);
      case 'angle': return (b.getAngle() * 180) / Math.PI;
      case 'spin': return b.getAngularVelocity();
      case 'kinetic': return kinetic;
      case 'potential': return potential;
      case 'energy': return kinetic + potential;
    }
    return null;
  }

  /** Optical things as they are now. */
  private opticBodies(): OpticBody[] {
    const out: OpticBody[] = [];
    for (const l of this.objs.values()) {
      const o = l.def;
      if (o.kind === 'water') {
        if (!(o.refraction ?? 1.33)) continue;
        const r = (this.def.world.waterSize ?? 0.1) * 0.5;
        for (const b of l.bodies) {
          const p = b.getPosition();
          out.push({ id: o.id, circle: { c: [p.x, p.y], r }, n: o.refraction ?? 1.33, reflective: false });
        }
        continue;
      }
      if (o.kind === 'chain') {
        for (const b of l.bodies) {
          const f = b.getFixtureList();
          if (!f) continue;
          const s = f.getShape() as planck.Polygon;
          const t = { x: b.getPosition().x, y: b.getPosition().y, angle: b.getAngle() };
          out.push({ id: o.id, poly: s.m_vertices.map((v) => toWorld(t, [v.x, v.y])), n: o.refraction ?? 0, reflective: !!o.reflective });
        }
        continue;
      }
      const t = this.transformOf(o.id);
      if (!t) continue;
      if (o.kind === 'circle') out.push({ id: o.id, circle: { c: [t.x, t.y], r: o.radius ?? 0.5 }, n: o.refraction ?? 0, reflective: !!o.reflective });
      else if (o.kind === 'plane') {
        const L = PLANE_HALF;
        const poly: P[] = [[-L, -L], [L, -L], [L, 0], [-L, 0]].map((p) => toWorld(t, p as P));
        out.push({ id: o.id, poly, n: 0, reflective: !!o.reflective });
      } else out.push({ id: o.id, poly: localOutline({ ...o }, 32).map((p) => toWorld(t, p)), n: o.refraction ?? 0, reflective: !!o.reflective });
    }
    return out;
  }

  /** Traces every laser (and, while running, tells the things they hit). */
  updateBeams(events: boolean) {
    const lasers = [...this.atts.values()].filter((a) => a.kind === 'laser');
    if (!lasers.length) {
      this.beams = [];
      return;
    }
    const bodies = this.opticBodies();
    this.beams = [];
    for (const a of lasers) {
      let o: P, ang: number;
      if (a.on) {
        const b = this.bodyAt(a.on);
        if (!b) continue;
        const t = { x: b.getPosition().x, y: b.getPosition().y, angle: b.getAngle() };
        o = toWorld(t, a.at);
        ang = t.angle + a.angle;
      } else {
        o = a.at;
        ang = a.angle;
      }
      // The pen's own body does not stop its beam.
      const others = bodies.filter((b) => b.id !== a.on);
      const { segs, hits } = traceLaser(o, [Math.cos(ang), Math.sin(ang)], a.reach ?? 100, others);
      this.beams.push({ id: a.id, color: a.color ?? '#ff3030', width: a.width ?? 3, segs });
      if (events) for (const h of hits) {
        const l = this.objs.get(h.body);
        if (l?.scripts.onLaserHit) this.call(l, 'onLaserHit', { laser: a.id, at: { x: h.at[0], y: h.at[1] }, power: h.power });
      }
    }
  }

  // ---------------------------------------------------------------- input and scripts

  key(key: string, down: boolean) {
    if (down) this.keys.add(key);
    else this.keys.delete(key);
    if (!this.running) return;
    for (const l of this.objs.values()) if (l.scripts.onKey) this.call(l, 'onKey', { key, down });
    if (this.sceneFns.onKey) this.runScene('onKey', { key, down });
  }

  /** A tap on an object while it runs. */
  click(p: P): string | null {
    const id = this.objectAt(p);
    const l = id ? this.objs.get(id) : null;
    if (l?.scripts.onClick) this.call(l, 'onClick', { at: { x: p[0], y: p[1] } });
    return id;
  }

  private compile(code: string | undefined, name: string): ScriptFn | null {
    if (!code?.trim()) return null;
    try {
      return new Function('e', 'self', 'world', 'exhibit', `"use strict";\n${code}\n//# sourceURL=sandbox-${name.replace(/[^\w-]+/g, '-')}.js`) as ScriptFn;
    } catch (err) {
      this.host.log?.(`${name}: ${(err as Error).message}`, 'error');
      return null;
    }
  }

  private call(l: Live, which: keyof Live['scripts'], e: unknown) {
    const fn = l.scripts[which];
    if (!fn) return;
    try {
      fn(e, this.api.obj(l.def.id), this.api, this.host.exhibit);
    } catch (err) {
      const key = `${l.def.id}:${which}`;
      if (!this.errored.has(key)) {
        this.errored.add(key);
        this.host.log?.(`${l.def.name || l.def.kind} ${which}: ${(err as Error).message}`, 'error');
      }
    }
  }

  private compileScene() {
    this.sceneFns = {};
    const code = this.def.script;
    if (!code?.trim()) return;
    try {
      const f = new Function('world', 'exhibit', `"use strict";\n${code}\nreturn { onStart: typeof onStart === 'function' ? onStart : undefined, postStep: typeof postStep === 'function' ? postStep : undefined, onKey: typeof onKey === 'function' ? onKey : undefined };\n//# sourceURL=sandbox-scene.js`);
      this.sceneFns = f(this.api, this.host.exhibit) ?? {};
    } catch (err) {
      this.host.log?.(`scene script: ${(err as Error).message}`, 'error');
    }
  }

  private callScene(which: 'onStart') {
    if (this.sceneFns[which]) this.runScene(which);
  }

  private runScene(which: 'onStart' | 'postStep' | 'onKey', arg?: unknown) {
    try {
      this.sceneFns[which]?.(this.api, arg);
    } catch (err) {
      if (!this.errored.has(`scene:${which}`)) {
        this.errored.add(`scene:${which}`);
        this.host.log?.(`scene ${which}: ${(err as Error).message}`, 'error');
      }
    }
  }

  /** Whether a lesson step's condition holds now. */
  check(cond: string): boolean {
    try {
      return !!new Function('world', `"use strict"; return (${cond});`)(this.api);
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------- for drawing

  /** World outline of a body-backed object now. */
  outline(id: string): P[] {
    const l = this.objs.get(id);
    const t = this.transformOf(id);
    if (!l || !t) return [];
    return localOutline(l.def, 40).map((p) => toWorld(t, p));
  }

  bodiesOf(id: string): planck.Body[] {
    return this.objs.get(id)?.bodies ?? [];
  }

  /** World anchors of a joint now. */
  jointEnds(id: string): [P, P] | null {
    const e = this.joints.get(id);
    if (!e) return null;
    if (e.joint) {
      const a = e.joint.getAnchorA(), b = e.joint.getAnchorB();
      return [[b.x, b.y], [a.x, a.y]];
    }
    const ta = this.transformOf(e.def.a), tb = this.transformOf(e.def.b);
    if (!ta) return null;
    return [toWorld(ta, e.def.pa), tb ? toWorld(tb, e.def.pb) : e.def.pb];
  }

  /** Where an attachment is and which way it points (world). */
  attachmentPose(a: SbAttachment): { at: P; angle: number } | null {
    if (!a.on) return { at: a.at, angle: a.angle };
    const b = this.bodyAt(a.on);
    if (!b) return null;
    const t = { x: b.getPosition().x, y: b.getPosition().y, angle: b.getAngle() };
    return { at: toWorld(t, a.at), angle: t.angle + a.angle };
  }

  /** Whether a world point is inside an object's outline (for picking joints' objects). */
  contains(id: string, p: P): boolean {
    const l = this.objs.get(id);
    if (!l) return false;
    if (l.def.kind === 'plane') {
      const t = this.transformOf(id)!;
      return toLocal(t, p)[1] <= 0;
    }
    return pointInPoly(p, this.outline(id));
  }
}

/** A push (N) no bigger than what brings a body's speed `rel` to zero in one step (half of it, to stay calm). */
function clampPush(f: number, mass: number, rel: number, dt: number): number {
  const most = (mass * Math.abs(rel)) / dt * 0.5;
  return Math.max(-most, Math.min(most, f));
}

function wheelRadius(o: SbObject | undefined): number {
  if (!o) return 1;
  if (o.kind === 'circle' || o.kind === 'gear') return o.radius ?? 0.5;
  if (o.kind === 'box') return Math.min(o.w ?? 1, o.h ?? 1) / 2;
  return 0.5;
}

function r4(v: number) {
  return Math.round(v * 1e4) / 1e4;
}

function gravityVec(w: Sandbox['world']): planck.Vec2 {
  if (w.topDown) return planck.Vec2(0, 0);
  const a = ((w.gravityAngle ?? -90) * Math.PI) / 180;
  return planck.Vec2(Math.cos(a) * w.gravity, Math.sin(a) * w.gravity);
}

export function motorSpeed(j: SbJoint): number {
  return ((j.speed ?? 30) * Math.PI * 2) / 60 * (j.reverse ? -1 : 1);
}

// ---------------------------------------------------------------- what scripts see

/** An object as scripts see it (`self`, `e.other`, `world.find(name)`). */
export class ObjApi {
  constructor(private sim: SandboxSim, readonly id: string) {}
  private get live() {
    return (this.sim as any).objs.get(this.id) as Live | undefined;
  }
  private get body() {
    return this.live?.bodies[0];
  }
  get exists() {
    return !!this.live;
  }
  get name() {
    return this.live?.def.name ?? '';
  }
  get kind() {
    return this.live?.def.kind ?? '';
  }
  get x() {
    return this.body?.getPosition().x ?? 0;
  }
  get y() {
    return this.body?.getPosition().y ?? 0;
  }
  get angle() {
    return this.body?.getAngle() ?? 0;
  }
  get vx() {
    return this.body?.getLinearVelocity().x ?? 0;
  }
  get vy() {
    return this.body?.getLinearVelocity().y ?? 0;
  }
  get spin() {
    return this.body?.getAngularVelocity() ?? 0;
  }
  get mass() {
    return this.body?.getMass() ?? 0;
  }
  get color() {
    return this.live?.def.color ?? '';
  }
  set color(c: string) {
    if (this.live) this.live.def.color = String(c);
  }
  get text() {
    return this.live?.def.text ?? '';
  }
  set text(t: string) {
    if (this.live) this.live.def.text = String(t);
  }
  set x(v: number) {
    this.sim.place(this.id, v, this.y, this.angle);
  }
  set y(v: number) {
    this.sim.place(this.id, this.x, v, this.angle);
  }
  set angle(v: number) {
    this.sim.place(this.id, this.x, this.y, v);
  }
  setVelocity(vx: number, vy: number) {
    this.body?.setLinearVelocity({ x: vx, y: vy });
    this.body?.setAwake(true);
  }
  setSpin(w: number) {
    this.body?.setAngularVelocity(w);
  }
  /** A push (impulse, N·s) at its centre. */
  push(ix: number, iy: number) {
    this.body?.applyLinearImpulse({ x: ix, y: iy }, this.body.getWorldCenter(), true);
  }
  force(fx: number, fy: number) {
    this.body?.applyForceToCenter({ x: fx, y: fy }, true);
  }
  remove() {
    this.sim.remove(this.id);
  }
  /** A copy of it here (or moved by dx, dy). */
  clone(dx = 0, dy = 0): ObjApi | null {
    const l = this.live;
    if (!l) return null;
    const c: SbObject = JSON.parse(JSON.stringify(l.def));
    c.id = `${l.def.id}c${(uid++).toString(36)}`;
    c.x = this.x + dx;
    c.y = this.y + dy;
    c.angle = this.angle;
    this.sim.add(c);
    return new ObjApi(this.sim, c.id);
  }
}

/** The world as scripts see it (`world`). */
export class WorldApi {
  private cache = new Map<string, ObjApi>();
  constructor(private sim: SandboxSim) {}
  obj(id: string): ObjApi {
    let o = this.cache.get(id);
    if (!o) this.cache.set(id, (o = new ObjApi(this.sim, id)));
    return o;
  }
  get time() {
    return this.sim.time;
  }
  get gravity() {
    return this.sim.def.world.gravity;
  }
  set gravity(g: number) {
    this.sim.setWorld((w) => void (w.gravity = Number(g) || 0));
  }
  get wind() {
    return this.sim.def.world.wind ?? 0;
  }
  set wind(v: number) {
    this.sim.setWorld((w) => void (w.wind = Number(v) || 0));
  }
  keyDown(k: string) {
    return this.sim.keys.has(k);
  }
  find(name: string): ObjApi | null {
    const o = this.sim.def.objects.find((x) => x.name === name);
    return o ? this.obj(o.id) : null;
  }
  objects(): ObjApi[] {
    return this.sim.def.objects.map((o) => this.obj(o.id));
  }
  get count() {
    return this.sim.def.objects.length;
  }
  /** Adds a circle, box or polygon: { kind, x, y, radius | w, h | points, color, density … }. */
  add(spec: Partial<SbObject>): ObjApi {
    const o: SbObject = { id: `S${Date.now().toString(36)}${(uid++).toString(36)}`, kind: 'circle', x: 0, y: 0, angle: 0, density: 2, friction: 0.5, restitution: 0.2, color: '#58a6ff', radius: 0.3, ...spec } as SbObject;
    this.sim.add(o);
    return this.obj(o.id);
  }
  print(...args: unknown[]) {
    const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    this.sim.output.push(line);
    if (this.sim.output.length > 200) this.sim.output.splice(0, this.sim.output.length - 200);
    this.sim.host.log?.(line, 'info');
  }
  /** Water particles left in the scene. */
  get water(): number {
    let n = 0;
    for (const o of this.sim.def.objects) if (o.kind === 'water') n += this.sim.bodiesOf(o.id).length;
    return n;
  }
}
