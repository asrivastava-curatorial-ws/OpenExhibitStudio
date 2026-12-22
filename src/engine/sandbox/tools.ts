// Sandbox tools: what a pointer does in the Studio's Sandbox workspace and on a kiosk. The sketch tool reads
// strokes (a loop: circle, box or outline; a small circle on things: an axle; a zig-zag: a spring; a scribble: rub
// out; a line: a track); the others make boxes, circles, gears, ground planes, springs, hinges, glue, chains,
// thrusters, laser pens, tracers and water, move, turn, resize, cut, paint and rub out, and grab things while the
// simulation runs.

import type { SbAttachment, SbJoint, SbObject } from '../../shared/model';
import { MATERIALS, type SandboxSim } from './sim';
import { brushOutlines, cutOutline, dist, eraseOutline, polygonFrom, recognize, segDist, strokeOutline, toLocal, toWorld, worldOutline, type P } from './geom';
import { toScreen, type View } from './draw';

export type ToolId =
  | 'sketch' | 'move' | 'drag' | 'rotate' | 'scale' | 'cut' | 'brush' | 'eraser' | 'polygon' | 'box' | 'circle' | 'gear' | 'plane'
  | 'spring' | 'fixate' | 'hinge' | 'chain' | 'thruster' | 'laser' | 'tracer' | 'water';

export const TOOLS: { id: ToolId; icon: string; label: string; key: string; help: string }[] = [
  { id: 'sketch', icon: '✎', label: 'Sketch', key: 'k', help: 'Draw: a loop makes a circle, box or shape; a small circle on things adds an axle; a zig-zag makes a spring; a scribble rubs out; a line makes a track' },
  { id: 'move', icon: '✥', label: 'Move', key: 'm', help: 'Move things (drag on empty space to select several)' },
  { id: 'drag', icon: '✋', label: 'Drag', key: 'd', help: 'Grab and throw things while it runs' },
  { id: 'rotate', icon: '⟳', label: 'Rotate', key: 'r', help: 'Turn things (Shift: 15° steps)' },
  { id: 'scale', icon: '⤢', label: 'Scale', key: 's', help: 'Make things bigger or smaller' },
  { id: 'cut', icon: '✂', label: 'Cut', key: 'x', help: 'Cut things in pieces along a line' },
  { id: 'brush', icon: '🖌', label: 'Brush', key: 'n', help: 'Paint shapes' },
  { id: 'eraser', icon: '⌫', label: 'Eraser', key: 'e', help: 'Rub out parts of things (and water)' },
  { id: 'polygon', icon: '⬠', label: 'Polygon', key: 'p', help: 'Click corners; click the first again (or double-click) to finish' },
  { id: 'box', icon: '▭', label: 'Box', key: 'b', help: 'Drag a box (Shift: square)' },
  { id: 'circle', icon: '◯', label: 'Circle', key: 'c', help: 'Drag from the centre' },
  { id: 'gear', icon: '⚙', label: 'Gear', key: 'g', help: 'Drag from the centre: a gear that meshes with others' },
  { id: 'plane', icon: '▁', label: 'Plane', key: 'l', help: 'Click for ground that goes on for ever; drag to tilt it' },
  { id: 'spring', icon: '⌇', label: 'Spring', key: 'i', help: 'Drag from one thing to another (or to the background)' },
  { id: 'fixate', icon: '✚', label: 'Fixate', key: 'f', help: 'Click where things overlap to glue them; click one thing to pin it to the background (again: free it)' },
  { id: 'hinge', icon: '⊕', label: 'Axle', key: 'h', help: 'Click on a thing: it turns about this point (on the thing under it, or the background)' },
  { id: 'chain', icon: '⛓', label: 'Chain', key: 'o', help: 'Drag a chain; its ends hold on to what they start and end on' },
  { id: 'thruster', icon: '🚀', label: 'Thruster', key: 't', help: 'Click on a thing to add a rocket that pushes it' },
  { id: 'laser', icon: '⌁', label: 'Laser', key: 'a', help: 'Click (and drag the way it shines) to add a laser pen' },
  { id: 'tracer', icon: '∴', label: 'Tracer', key: 'q', help: 'Click on a thing: it leaves a trail' },
  { id: 'water', icon: '💧', label: 'Water', key: 'w', help: 'Pour water' },
];

export interface NewStyle {
  /** Fill colour; '' picks a different one each time. */
  color: string;
  material: string;
  layers: string;
}

export interface ToolEnv {
  sim: SandboxSim;
  view(): View;
  style(): NewStyle;
  /** After a tool changed the scene. */
  changed(what: string): void;
  selection(): string[];
  select(ids: string[]): void;
  /** Visitors: taps press things (onClick) instead of selecting them. */
  kiosk?: boolean;
}

export interface Mods {
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  /** 2 on a double click. */
  clicks?: number;
}

const PALETTE = ['#f85149', '#f0883e', '#d29922', '#3fb950', '#39c5cf', '#58a6ff', '#bc8cff', '#ff7b72', '#ffa657', '#7ee787', '#79c0ff', '#d2a8ff'];
let seq = 0;
export const sbId = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

export class SandboxTools {
  tool: ToolId = 'sketch';
  /** Brush and eraser size (screen pixels). */
  brush = 14;
  private stroke: P[] = [];
  private start: P | null = null;
  private cur: P | null = null;
  private down0 = false;
  private moving: { ids: string[]; from: P; orig: Map<string, { x: number; y: number; angle: number }> } | null = null;
  private turning: { id: string; c: P; a0: number; angle: number } | null = null;
  private sizing: { id: string; c: P; d0: number; orig: SbObject } | null = null;
  private band: [P, P] | null = null;
  private poly: P[] = [];
  private spray: { id: string; last: number } | null = null;
  private colorTurn = 0;
  private mods: Mods = {};

  constructor(private env: ToolEnv) {}

  private get sim() {
    return this.env.sim;
  }

  private px(): number {
    return this.env.view().zoom;
  }

  /** A new thing in the chosen look and material. */
  private fresh(kind: SbObject['kind'], extra: Partial<SbObject>): SbObject {
    const st = this.env.style();
    const mat = MATERIALS[st.material] ?? MATERIALS.Default;
    const color = st.color || (st.material !== 'Default' && mat.color) || PALETTE[this.colorTurn++ % PALETTE.length];
    return {
      id: sbId('O'), kind, x: 0, y: 0, angle: 0, density: 2, friction: 0.5, restitution: 0.2, ...mat, color, layers: st.layers || 'A', ...extra,
    } as SbObject;
  }

  private addObject(o: SbObject, what: string) {
    this.sim.add(o);
    this.env.changed(what);
    if (!this.env.kiosk) this.env.select([o.id]);
  }

  /** The thing on top at a point (not planes unless asked). */
  private top(p: P, planes = false): string | null {
    const ids = this.sim.objectsAt(p).filter((id) => planes || this.sim.objs.get(id)?.def.kind !== 'plane');
    return ids[ids.length - 1] ?? null;
  }

  /** The two things on top at a point (the second may be '' for the background). */
  private pair(p: P): [string, string] | null {
    const ids = this.sim.objectsAt(p).filter((id) => this.sim.objs.get(id)?.def.kind !== 'water');
    if (!ids.length) return null;
    const a = ids[ids.length - 1];
    let b = ids.length > 1 ? ids[ids.length - 2] : '';
    if (b && this.sim.objs.get(b)?.def.kind === 'plane') b = '';
    if (this.sim.objs.get(a)?.def.kind === 'plane') return null;
    return [a, b];
  }

  private anchor(id: string, p: P): P {
    const t = this.sim.transformOf(id);
    return t ? toLocal(t, p) : p;
  }

  private joint(kind: SbJoint['kind'], a: string, b: string, pa: P, pb: P, extra: Partial<SbJoint> = {}) {
    const j: SbJoint = { id: sbId('J'), kind, a, b, pa: this.anchor(a, pa), pb: b ? this.anchor(b, pb) : pb, ...extra };
    this.sim.addJoint(j);
    this.env.changed(kind === 'hinge' ? 'Axle' : kind === 'spring' ? 'Spring' : 'Fixate');
    return j;
  }

  // ---------------------------------------------------------------- pointer

  down(p: P, mods: Mods = {}) {
    this.mods = mods;
    this.down0 = true;
    this.start = p;
    this.cur = p;
    this.stroke = [p];
    const sim = this.sim;
    switch (this.tool) {
      case 'drag':
        if (sim.running) {
          if (!sim.startDrag(p) && this.env.kiosk) sim.click(p);
          return;
        }
        this.beginMove(p, mods);
        return;
      case 'move':
        this.beginMove(p, mods);
        return;
      case 'rotate': {
        const id = this.top(p, true);
        if (!id) return;
        const t = sim.transformOf(id)!;
        this.turning = { id, c: [t.x, t.y], a0: Math.atan2(p[1] - t.y, p[0] - t.x), angle: t.angle };
        if (!this.env.kiosk) this.env.select([id]);
        return;
      }
      case 'scale': {
        const id = this.top(p);
        if (!id || ['water', 'plane'].includes(sim.objs.get(id)!.def.kind)) return;
        const t = sim.transformOf(id)!;
        const c: P = sim.objs.get(id)!.def.kind === 'chain' ? centreOf(sim.objs.get(id)!.def.points ?? []) : [t.x, t.y];
        this.sizing = { id, c, d0: Math.max(1e-3, dist(p, c)), orig: JSON.parse(JSON.stringify(sim.objects().find((o) => o.id === id))) };
        if (!this.env.kiosk) this.env.select([id]);
        return;
      }
      case 'polygon': {
        const first = this.poly[0];
        if (first && this.poly.length >= 3 && (dist(p, first) * this.px() < 12 || (mods.clicks ?? 1) >= 2)) {
          this.finishPolygon();
          return;
        }
        this.poly.push(p);
        return;
      }
      case 'water': {
        let id = this.spray?.id;
        if (!id || !sim.objs.has(id)) {
          const o = this.fresh('water', { name: 'Water', density: 1, friction: 0, restitution: 0, color: '#3d8fd6', opacity: 0.8, particles: [], refraction: 1.33 });
          sim.add(o);
          id = o.id;
        }
        this.spray = { id, last: 0 };
        this.pour(p);
        return;
      }
    }
  }

  move(p: P) {
    if (!this.down0) {
      this.cur = p;
      return;
    }
    this.cur = p;
    const sim = this.sim;
    if (this.stroke.length === 0 || dist(this.stroke[this.stroke.length - 1], p) * this.px() > 1.5) this.stroke.push(p);
    if ((this.tool === 'drag' || this.partDrag) && sim.dragging) {
      sim.moveDrag(p);
      return;
    }
    if (this.moving) {
      const dx = p[0] - this.moving.from[0], dy = p[1] - this.moving.from[1];
      for (const id of this.moving.ids) {
        const o = this.moving.orig.get(id);
        if (o) sim.place(id, o.x + dx, o.y + dy, o.angle);
      }
      return;
    }
    if (this.band) {
      this.band[1] = p;
      return;
    }
    if (this.turning) {
      const t = this.turning;
      let a = t.angle + Math.atan2(p[1] - t.c[1], p[0] - t.c[0]) - t.a0;
      if (this.mods.shift) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
      sim.place(t.id, t.c[0], t.c[1], a);
      return;
    }
    if (this.sizing) {
      const s = this.sizing;
      const k = Math.max(0.05, dist(p, s.c) / s.d0);
      sim.change(s.id, (o) => scaleObject(o, s.orig, k, s.c));
      return;
    }
    if (this.tool === 'water' && this.spray) this.pour(p);
  }

  up(p: P) {
    if (!this.down0) return;
    this.down0 = false;
    this.cur = p;
    const sim = this.sim;
    const a = this.start ?? p;
    const px = this.px();
    const far = dist(a, p) * px > 6;
    const tool = this.tool;
    try {
      if ((tool === 'drag' || this.partDrag) && sim.dragging) {
        this.partDrag = false;
        sim.endDrag();
        this.env.changed('Part');
        return;
      }
      if (this.moving) {
        const moved = dist(this.moving.from, p) * px > 1;
        const ids = this.moving.ids;
        this.moving = null;
        // Round things dropped by a peg hang on it.
        for (const id of ids) sim.snapToPeg(id);
        if (moved) this.env.changed('Move');
        else if (this.env.kiosk && sim.running) sim.click(p);
        return;
      }
      if (this.band) {
        const [b0, b1] = this.band;
        this.band = null;
        const x0 = Math.min(b0[0], b1[0]), x1 = Math.max(b0[0], b1[0]), y0 = Math.min(b0[1], b1[1]), y1 = Math.max(b0[1], b1[1]);
        const ids = sim.def.objects.filter((o) => {
          if (o.kind === 'plane') return false;
          const t = sim.transformOf(o.id);
          if (!t) return false;
          const c: P = o.kind === 'water' || o.kind === 'chain' ? centreOfBodies(sim, o.id) : [t.x, t.y];
          return c[0] >= x0 && c[0] <= x1 && c[1] >= y0 && c[1] <= y1;
        }).map((o) => o.id);
        this.env.select(this.mods.shift ? [...new Set([...this.env.selection(), ...ids])] : ids);
        return;
      }
      if (this.turning) {
        this.turning = null;
        this.env.changed('Rotate');
        return;
      }
      if (this.sizing) {
        this.sizing = null;
        this.env.changed('Scale');
        return;
      }
      switch (tool) {
        case 'sketch':
          this.sketch();
          return;
        case 'box':
          if (far) {
            let w = Math.abs(p[0] - a[0]), h = Math.abs(p[1] - a[1]);
            if (this.mods.shift) w = h = Math.max(w, h);
            const cx = a[0] + (Math.sign(p[0] - a[0]) * w) / 2, cy = a[1] + (Math.sign(p[1] - a[1]) * h) / 2;
            this.addObject(this.fresh('box', { x: cx, y: cy, w, h }), 'Box');
          }
          return;
        case 'circle':
          if (far) this.addObject(this.fresh('circle', { x: a[0], y: a[1], radius: dist(a, p) }), 'Circle');
          return;
        case 'gear':
          if (far) {
            const r = dist(a, p);
            this.addObject(this.fresh('gear', { x: a[0], y: a[1], radius: r, teeth: Math.max(8, Math.round((2 * Math.PI * r) / 0.2)) }), 'Gear');
          }
          return;
        case 'plane': {
          const ang = far ? Math.atan2(p[1] - a[1], p[0] - a[0]) : 0;
          const level = Math.abs(ang) > Math.PI / 2 ? ang - Math.sign(ang) * Math.PI : ang;
          this.addObject(this.fresh('plane', { name: 'Ground', x: a[0], y: a[1], angle: level, fixed: true, color: '#5b8c3a', friction: 0.6, restitution: 0.1, layers: 'ABCDEFGHIJ' }), 'Plane');
          return;
        }
        case 'spring': {
          if (!far) return;
          const A = this.top(a), B = this.top(p);
          if (!A && !B) return;
          if (A) this.joint('spring', A, B ?? '', a, p, { k: 60, damping: 0.1 });
          else this.joint('spring', B!, '', p, a, { k: 60, damping: 0.1 });
          return;
        }
        case 'hinge': {
          const pr = this.pair(p);
          if (pr) this.joint('hinge', pr[0], pr[1], p, p);
          return;
        }
        case 'fixate': {
          const pr = this.pair(p);
          if (!pr) return;
          if (pr[1]) this.joint('fixate', pr[0], pr[1], p, p);
          else {
            sim.change(pr[0], (o) => void (o.fixed = !o.fixed));
            this.env.changed(sim.objs.get(pr[0])?.def.fixed ? 'Pin' : 'Unpin');
          }
          return;
        }
        case 'chain': {
          if (!far) return;
          const end = (q: P) => {
            const id = this.top(q);
            return id && sim.objs.get(id)?.def.kind !== 'water' ? id : 'bg';
          };
          const pts = this.stroke.length > 2 && pathFar(this.stroke) ? simplifyTo(this.stroke, 6 / px) : [a, p];
          this.addObject(this.fresh('chain', { name: 'Chain', points: pts, link: 0.25, thickness: 0.07, ends: [end(a), end(p)], color: '#8b949e', density: 3 }), 'Chain');
          return;
        }
        case 'thruster': {
          const id = this.top(p);
          if (!id) return;
          const t = sim.transformOf(id)!;
          this.addAttachment({ id: sbId('T'), kind: 'thruster', on: id, at: toLocal(t, p), angle: Math.PI / 2 - t.angle, force: 20 }, 'Thruster');
          return;
        }
        case 'tracer': {
          const id = this.top(p);
          if (!id) return;
          this.addAttachment({ id: sbId('R'), kind: 'tracer', on: id, at: toLocal(sim.transformOf(id)!, p), angle: 0, color: PALETTE[this.colorTurn++ % PALETTE.length], size: 3, fade: 5 }, 'Tracer');
          return;
        }
        case 'laser': {
          const id = this.top(a);
          const ang = far ? Math.atan2(p[1] - a[1], p[0] - a[0]) : 0;
          const t = id ? sim.transformOf(id) : null;
          this.addAttachment({ id: sbId('L'), kind: 'laser', on: id ?? '', at: t ? toLocal(t, a) : a, angle: t ? ang - t.angle : ang, color: '#ff3030', width: 3, reach: 200 }, 'Laser');
          return;
        }
        case 'cut':
          this.cut();
          return;
        case 'brush': {
          const r = this.brush / px;
          for (const outline of brushOutlines(this.stroke, r)) {
            if (outline.length < 3) continue;
            const pf = polygonFrom(outline);
            this.addObject(this.fresh('polygon', { x: pf.x, y: pf.y, points: pf.points, fixed: !!this.mods.shift }), 'Brush');
          }
          return;
        }
        case 'eraser':
          this.erase();
          return;
        case 'water':
          if (this.spray) {
            const l = sim.objs.get(this.spray.id);
            if (l && !l.bodies.length) sim.remove(this.spray.id);
            this.spray = null;
            this.env.changed('Water');
          }
          return;
      }
    } finally {
      this.stroke = [];
      this.start = null;
    }
  }

  cancel() {
    this.down0 = false;
    if (this.sim.dragging) this.sim.endDrag();
    this.moving = null;
    this.turning = null;
    this.sizing = null;
    this.band = null;
    this.poly = [];
    this.stroke = [];
    this.start = null;
  }

  /** Enter finishes a polygon; Escape drops it. */
  key(key: string): boolean {
    if (this.tool === 'polygon' && this.poly.length) {
      if (key === 'Enter' && this.poly.length >= 3) this.finishPolygon();
      else if (key === 'Escape') this.poly = [];
      else return false;
      return true;
    }
    return false;
  }

  private beginMove(p: P, mods: Mods) {
    const sim = this.sim;
    const id = this.top(p, true);
    if (!id) {
      if (!this.env.kiosk) {
        this.band = [p, p];
        if (!mods.shift) this.env.select([]);
      }
      return;
    }
    let ids = this.env.selection();
    if (!this.env.kiosk) {
      if (mods.shift) {
        ids = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
        this.env.select(ids);
      } else if (!ids.includes(id)) {
        ids = [id];
        this.env.select(ids);
      }
    } else ids = [id];
    const orig = new Map<string, { x: number; y: number; angle: number }>();
    for (const x of ids) {
      sim.unpeg(x);
      const t = sim.transformOf(x);
      if (t) orig.set(x, t);
    }
    this.moving = { ids: ids.filter((x) => orig.has(x)), from: p, orig };
  }

  /** Takes a ready-made part from the tray: it appears under the pointer and follows it. */
  grabPart(template: SbObject, p: P) {
    const sim = this.sim;
    const id = sim.spawnPart(template, p[0], p[1]);
    this.down0 = true;
    this.start = p;
    this.cur = p;
    this.stroke = [p];
    if (sim.running && sim.startDrag(p)) {
      this.tool = this.tool === 'drag' ? 'drag' : this.tool;
      this.partDrag = true;
      return id;
    }
    const t = sim.transformOf(id);
    this.moving = { ids: [id], from: p, orig: new Map(t ? [[id, t]] : []) };
    if (!this.env.kiosk) this.env.select([id]);
    return id;
  }

  private partDrag = false;

  private addAttachment(a: SbAttachment, what: string) {
    this.sim.addAttachment(a);
    this.env.changed(what);
  }

  private finishPolygon() {
    const pts = this.poly;
    this.poly = [];
    if (pts.length < 3) return;
    const pf = polygonFrom(pts);
    this.addObject(this.fresh('polygon', { x: pf.x, y: pf.y, points: pf.points }), 'Polygon');
  }

  private pour(p: P) {
    const sim = this.sim;
    const sp = this.spray;
    if (!sp) return;
    const size = sim.def.world.waterSize ?? 0.1;
    const now = performance.now();
    if (now - sp.last < 30) return;
    sp.last = now;
    // A small round blob of particles that do not overlap what is there.
    const r = size * 2.2;
    const near = sim.bodiesOf(sp.id).map((b) => b.getPosition()).filter((q) => Math.abs(q.x - p[0]) < r * 2 && Math.abs(q.y - p[1]) < r * 2);
    const pts: number[] = [];
    for (let y = -r; y <= r; y += size * 1.02) {
      for (let x = -r; x <= r; x += size * 1.02) {
        if (x * x + y * y > r * r) continue;
        const q: P = [p[0] + x, p[1] + y];
        if (near.some((n) => (n.x - q[0]) ** 2 + (n.y - q[1]) ** 2 < size * size * 0.95)) continue;
        if (sim.objectsAt(q).some((id) => sim.objs.get(id)?.def.kind !== 'water')) continue;
        pts.push(q[0], q[1], 0, 0);
      }
    }
    if (pts.length) sim.addParticles(sp.id, pts);
  }

  private sketch() {
    const sim = this.sim;
    const px = this.px();
    const g = recognize(this.stroke, px);
    switch (g.kind) {
      case 'tap': {
        if (this.env.kiosk || sim.running) {
          sim.click(g.at);
          if (this.env.kiosk) return;
        }
        const id = this.top(g.at, true);
        this.env.select(id ? [id] : []);
        return;
      }
      case 'circle': {
        // A small circle drawn on a thing: an axle.
        if (g.r * px < 26) {
          const pr = this.pair(g.at);
          if (pr) {
            this.joint('hinge', pr[0], pr[1], g.at, g.at);
            return;
          }
        }
        this.addObject(this.fresh('circle', { x: g.at[0], y: g.at[1], radius: g.r }), 'Circle');
        return;
      }
      case 'box':
        this.addObject(this.fresh('box', { x: g.at[0], y: g.at[1], w: g.w, h: g.h, angle: g.angle }), 'Box');
        return;
      case 'polygon': {
        const pf = polygonFrom(g.points);
        this.addObject(this.fresh('polygon', { x: pf.x, y: pf.y, points: pf.points }), 'Shape');
        return;
      }
      case 'zigzag': {
        const A = this.top(g.from), B = this.top(g.to);
        if (A) this.joint('spring', A, B ?? '', g.from, g.to, { k: 60, damping: 0.1 });
        else if (B) this.joint('spring', B, '', g.to, g.from, { k: 60, damping: 0.1 });
        return;
      }
      case 'scribble': {
        const hit = new Set<string>();
        for (const q of this.stroke) for (const id of sim.objectsAt(q)) if (sim.objs.get(id)?.def.kind !== 'plane') hit.add(id);
        let n = 0;
        for (const id of hit) {
          if (sim.objs.get(id)?.def.kind === 'water') n += sim.removeParticles(id, (x, y) => this.stroke.some((q) => (q[0] - x) ** 2 + (q[1] - y) ** 2 < (g.r * 0.6) ** 2));
          else {
            sim.remove(id);
            n++;
          }
        }
        // Joints and attachments drawn over go too.
        for (const [jid] of sim.joints) {
          const e = sim.jointEnds(jid);
          if (e && this.stroke.some((q) => dist(q, e[0]) * px < 10)) {
            sim.removeJoint(jid);
            n++;
          }
        }
        if (n) this.env.changed('Rub out');
        return;
      }
      case 'line': {
        const width = Math.max(0.04, 7 / px);
        const outline = strokeOutline(g.points, width);
        if (outline.length < 3) return;
        const pf = polygonFrom(outline);
        this.addObject(this.fresh('polygon', { name: 'Track', x: pf.x, y: pf.y, points: pf.points, fixed: true }), 'Track');
        return;
      }
    }
  }

  private cut() {
    const sim = this.sim;
    if (this.stroke.length < 2) return;
    const gap = Math.max(0.004, 2 / this.px());
    let did = false;
    for (const o of sim.objects()) {
      if (!['circle', 'box', 'polygon', 'gear'].includes(o.kind)) continue;
      const outline = worldOutline(o, 40);
      if (!this.stroke.some((q, i) => i > 0 && crossesOutline(this.stroke[i - 1], q, outline))) continue;
      const pieces = cutOutline(outline, this.stroke, gap);
      if (!pieces || pieces.length < 2) continue;
      this.replace(o, pieces);
      did = true;
    }
    if (did) this.env.changed('Cut');
  }

  private erase() {
    const sim = this.sim;
    const r = this.brush / this.px();
    if (!this.stroke.length) return;
    const rub = brushOutlines(this.stroke, r);
    let did = false;
    for (const o of sim.objects()) {
      if (o.kind === 'plane') continue;
      if (o.kind === 'water') {
        if (sim.removeParticles(o.id, (x, y) => this.stroke.some((q) => (q[0] - x) ** 2 + (q[1] - y) ** 2 < r * r))) did = true;
        continue;
      }
      if (o.kind === 'chain') {
        const pts = o.points ?? [];
        if (this.stroke.some((q) => pts.some((c, i) => i > 0 && segDist(q, pts[i - 1], c) < r))) {
          sim.remove(o.id);
          did = true;
        }
        continue;
      }
      const outline = worldOutline(o, 40);
      const touched = this.stroke.some((q) => outline.some((c, i) => segDist(q, outline[i ? i - 1 : outline.length - 1], c) < r) || inside(q, outline));
      if (!touched) continue;
      this.replace(o, eraseOutline(outline, rub));
      did = true;
    }
    if (did) this.env.changed('Erase');
  }

  /** An object replaced by pieces (same material and speed); joints and attachments go to the piece under them. */
  private replace(o: SbObject, pieces: P[][]) {
    const sim = this.sim;
    const joints = [...sim.joints.values()].map((j) => j.def).filter((j) => j.a === o.id || j.b === o.id);
    const atts = [...sim.atts.values()].filter((a) => a.on === o.id);
    const t = { x: o.x, y: o.y, angle: o.angle };
    const ids: { id: string; outline: P[] }[] = [];
    sim.remove(o.id);
    for (const piece of pieces) {
      if (piece.length < 3) continue;
      const pf = polygonFrom(piece);
      const n: SbObject = { ...JSON.parse(JSON.stringify(o)), id: sbId('O'), kind: 'polygon', x: pf.x, y: pf.y, angle: 0, points: pf.points, radius: undefined, w: undefined, h: undefined, teeth: undefined };
      sim.add(n);
      ids.push({ id: n.id, outline: piece });
    }
    const pieceAt = (p: P) => ids.find((x) => inside(p, x.outline))?.id;
    for (const j of joints) {
      const mine = j.a === o.id ? j.pa : j.pb;
      const w = toWorld(t, mine);
      const to = pieceAt(w);
      if (!to) continue;
      const n: SbJoint = JSON.parse(JSON.stringify(j));
      n.id = sbId('J');
      if (j.a === o.id) {
        n.a = to;
        n.pa = toLocal(sim.transformOf(to)!, w);
      } else {
        n.b = to;
        n.pb = toLocal(sim.transformOf(to)!, w);
      }
      sim.addJoint(n);
    }
    for (const a of atts) {
      const w = toWorld(t, a.at);
      const to = pieceAt(w);
      if (!to) continue;
      const nt = sim.transformOf(to)!;
      sim.addAttachment({ ...a, id: sbId('A'), on: to, at: toLocal(nt, w), angle: a.angle + o.angle - nt.angle });
    }
  }

  // ---------------------------------------------------------------- what is being drawn

  overlay(ctx: CanvasRenderingContext2D, v: View, dpr = 1) {
    const s = (p: P) => toScreen(v, p);
    ctx.save();
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.fillStyle = 'rgba(88,166,255,0.18)';
    const a = this.start, b = this.cur;
    const line = (pts: P[]) => {
      ctx.beginPath();
      pts.forEach((p, i) => {
        const q = s(p);
        if (i) ctx.lineTo(q[0], q[1]);
        else ctx.moveTo(q[0], q[1]);
      });
      ctx.stroke();
    };
    if (this.down0 && a && b) {
      switch (this.tool) {
        case 'sketch':
        case 'cut':
          ctx.strokeStyle = this.tool === 'cut' ? 'rgba(248,81,73,0.95)' : 'rgba(255,255,255,0.95)';
          if (this.tool === 'cut') ctx.setLineDash([6 * dpr, 4 * dpr]);
          line(this.stroke);
          ctx.setLineDash([]);
          break;
        case 'brush':
        case 'eraser':
          ctx.strokeStyle = this.tool === 'eraser' ? 'rgba(248,81,73,0.45)' : 'rgba(255,255,255,0.45)';
          ctx.lineWidth = this.brush * 2 * dpr;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          line(this.stroke);
          break;
        case 'box': {
          const p = s(a), q = s(b);
          ctx.fillRect(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]));
          ctx.strokeRect(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]));
          break;
        }
        case 'circle':
        case 'gear': {
          const p = s(a);
          ctx.beginPath();
          ctx.arc(p[0], p[1], dist(a, b) * v.zoom, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          break;
        }
        case 'spring':
        case 'laser':
        case 'plane':
          line([a, b]);
          break;
        case 'chain':
          ctx.setLineDash([3 * dpr, 3 * dpr]);
          line(this.stroke.length > 2 ? this.stroke : [a, b]);
          ctx.setLineDash([]);
          break;
      }
    }
    if (this.band) {
      const p = s(this.band[0]), q = s(this.band[1]);
      ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.strokeStyle = '#58a6ff';
      ctx.fillRect(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]));
      ctx.strokeRect(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]));
      ctx.setLineDash([]);
    }
    if (this.poly.length) {
      const pts = b ? [...this.poly, b] : this.poly;
      line(pts);
      for (const p of this.poly) {
        const q = s(p);
        ctx.fillStyle = '#fff';
        ctx.fillRect(q[0] - 3 * dpr, q[1] - 3 * dpr, 6 * dpr, 6 * dpr);
      }
    }
    if (!this.down0 && b && (this.tool === 'brush' || this.tool === 'eraser' || this.tool === 'water')) {
      const q = s(b);
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = 1 * dpr;
      ctx.beginPath();
      ctx.arc(q[0], q[1], this.tool === 'water' ? (this.sim.def.world.waterSize ?? 0.1) * 2.2 * v.zoom : this.brush * dpr, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function inside(p: P, poly: P[]): boolean {
  let k = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) k = !k;
  }
  return k;
}

function crossesOutline(a: P, b: P, poly: P[]): boolean {
  if (inside(a, poly) !== inside(b, poly)) return true;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (segmentsCross(a, b, poly[j], poly[i])) return true;
  return false;
}

function segmentsCross(p1: P, p2: P, q1: P, q2: P): boolean {
  const d = (a: P, b: P, c: P) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(q1, q2, p1), d2 = d(q1, q2, p2), d3 = d(p1, p2, q1), d4 = d(p1, p2, q2);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

function centreOf(pts: P[]): P {
  if (!pts.length) return [0, 0];
  return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
}

function centreOfBodies(sim: SandboxSim, id: string): P {
  const bs = sim.bodiesOf(id);
  if (!bs.length) return [0, 0];
  let x = 0, y = 0;
  for (const b of bs) {
    x += b.getPosition().x;
    y += b.getPosition().y;
  }
  return [x / bs.length, y / bs.length];
}

function pathFar(pts: P[]): boolean {
  if (pts.length < 3) return false;
  const a = pts[0], b = pts[pts.length - 1];
  return pts.some((p) => segDist(p, a, b) > dist(a, b) * 0.08);
}

function simplifyTo(pts: P[], tol: number): P[] {
  const out: P[] = [pts[0]];
  for (const p of pts.slice(1)) if (dist(out[out.length - 1], p) > tol) out.push(p);
  if (out[out.length - 1] !== pts[pts.length - 1]) out.push(pts[pts.length - 1]);
  return out;
}

/** A copy of `orig` made k times bigger about point c (world). */
export function scaleObject(o: SbObject, orig: SbObject, k: number, c: P) {
  if (orig.kind === 'chain') {
    o.points = (orig.points ?? []).map((p) => [c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k]);
    o.thickness = (orig.thickness ?? 0.08) * k;
    o.link = (orig.link ?? 0.25) * k;
    return;
  }
  o.x = c[0] + (orig.x - c[0]) * k;
  o.y = c[1] + (orig.y - c[1]) * k;
  if (orig.radius !== undefined) o.radius = orig.radius * k;
  if (orig.w !== undefined) o.w = orig.w * k;
  if (orig.h !== undefined) o.h = orig.h * k;
  if (orig.points) o.points = orig.points.map((p) => [p[0] * k, p[1] * k]);
  if (orig.textSize) o.textSize = orig.textSize * k;
}
