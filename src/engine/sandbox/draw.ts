// Drawing a sandbox on a 2D canvas: sky and grid, ground planes, objects (fill, outline, a spoke on round things,
// pictures, text), water, chains, hinges, glue, springs, thrusters, laser pens and their beams, tracer marks,
// speed arrows and the selection.

import type { SbAttachment, SbObject } from '../../shared/model';
import type { SandboxSim } from './sim';
import { localOutline, toWorld, type P } from './geom';

export interface View {
  /** World point at the canvas centre (m), pixels per metre, canvas size (px). */
  x: number;
  y: number;
  zoom: number;
  w: number;
  h: number;
}

export const toScreen = (v: View, p: P): P => [v.w / 2 + (p[0] - v.x) * v.zoom, v.h / 2 - (p[1] - v.y) * v.zoom];
export const toWorldPt = (v: View, s: P): P => [v.x + (s[0] - v.w / 2) / v.zoom, v.y - (s[1] - v.h / 2) / v.zoom];

export interface DrawOpts {
  selection?: Set<string>;
  /** Speed arrows. */
  velocities?: boolean;
  /** Pictures for objects' textures (asset id → image, when loaded). */
  picture?: (asset: string) => CanvasImageSource | null;
  /** Hide the grid (kiosks may). */
  grid?: boolean;
  dpr?: number;
}

const SKIES: Record<string, [string, string]> = {
  day: ['#6fb7f2', '#d9efff'],
  dusk: ['#24305e', '#f6a35c'],
  night: ['#02040c', '#14223f'],
  blueprint: ['#0b3a86', '#0d4aa8'],
};

export function shade(hex: string, k: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(k < 0 ? c * (1 + k) : c + (255 - c) * k)));
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

function rgba(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function drawSandbox(ctx: CanvasRenderingContext2D, sim: SandboxSim, v: View, o: DrawOpts = {}) {
  const dpr = o.dpr ?? 1;
  const w = sim.def.world;
  ctx.save();
  // Sky.
  const sky = SKIES[w.sky ?? 'day'];
  if (sky && w.sky !== 'plain') {
    const g = ctx.createLinearGradient(0, 0, 0, v.h);
    g.addColorStop(0, sky[0]);
    g.addColorStop(1, sky[1]);
    ctx.fillStyle = g;
  } else ctx.fillStyle = w.background || '#0d1117';
  ctx.fillRect(0, 0, v.w, v.h);
  if (w.sky === 'night') drawStars(ctx, v);
  if ((o.grid ?? w.grid) !== false) drawGrid(ctx, v, w.sky === 'blueprint' || w.sky === 'night' || w.sky === 'plain' ? 'rgba(255,255,255,' : 'rgba(255,255,255,', dpr);
  const objs = sim.def.objects;
  // Planes and platforms first, then everything in order (later on top).
  for (const ob of objs) if (ob.kind === 'plane') drawPlane(ctx, sim, ob, v);
  for (const ob of objs) if (ob.platform && ob.kind !== 'plane') drawBody(ctx, sim, ob, v, o);
  for (const a of sim.atts.values()) if (a.kind === 'fan') drawFanStream(ctx, sim, a, v, dpr);
  // Pegs are on the background, behind what hangs on them.
  for (const a of sim.atts.values()) {
    if (a.kind !== 'peg') continue;
    const pose = sim.attachmentPose(a);
    if (!pose) continue;
    const s = toScreen(v, pose.at);
    ctx.fillStyle = '#6e7681';
    ctx.strokeStyle = '#161b22';
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.arc(s[0], s[1], 5 * dpr, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  for (const ob of objs) {
    if (ob.kind === 'plane' || ob.platform) continue;
    if (ob.kind === 'water') drawWater(ctx, sim, ob, v);
    else if (ob.kind === 'chain') drawChain(ctx, sim, ob, v);
    else drawBody(ctx, sim, ob, v, o);
  }
  // Tracer marks.
  for (const a of sim.atts.values()) if (a.kind === 'tracer') drawTrace(ctx, sim, a, v);
  // Joints.
  for (const [id, j] of sim.joints) {
    const ends = sim.jointEnds(id);
    if (!ends) continue;
    const [A, B] = [toScreen(v, ends[0]), toScreen(v, ends[1])];
    if (j.def.kind === 'spring') drawSpring(ctx, A, B, j.def.color || '#d0d7de', dpr);
    else if (j.def.kind === 'hinge') drawHinge(ctx, A, !!j.def.motor || !!j.def.keys?.cw || !!j.def.keys?.ccw, dpr);
    else if (j.def.kind === 'fixate') drawPin(ctx, A, dpr);
  }
  for (const j of sim.joints.values()) if (j.def.kind === 'belt') drawBelt(ctx, sim, j.def.ja ?? '', j.def.jb ?? '', !!j.def.crossed, j.def.color || '#2d333b', v, dpr);
  // Attachments.
  for (const a of sim.atts.values()) {
    const pose = sim.attachmentPose(a);
    if (!pose) continue;
    const s = toScreen(v, pose.at);
    if (a.kind === 'thruster') drawThruster(ctx, s, pose.angle, !a.keys || a.keys.split(/\s+/).some((k) => sim.keys.has(k)), sim.running, dpr);
    else if (a.kind === 'laser') drawPen(ctx, s, pose.angle, a.color ?? '#ff3030', dpr);
    else if (a.kind === 'fan') drawFan(ctx, s, pose.angle, sim.isOn(a.id), sim.time, dpr);
    else if (a.kind === 'emitter') drawNozzle(ctx, s, pose.angle, a.template ? '#8b949e' : '#3d8fd6', dpr);

    else if (a.kind === 'tracer') {
      ctx.fillStyle = a.color ?? '#ffd33d';
      ctx.beginPath();
      ctx.arc(s[0], s[1], 3 * dpr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // Laser beams.
  drawBeams(ctx, sim, v, dpr);
  if (o.velocities) drawVelocities(ctx, sim, v, dpr);
  // The pointer's spring while dragging.
  const dl = sim.dragLine();
  if (dl) {
    const [a, b] = [toScreen(v, dl[0]), toScreen(v, dl[1])];
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 1.5 * dpr;
    ctx.setLineDash([4 * dpr, 4 * dpr]);
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (o.selection?.size) drawSelection(ctx, sim, v, o.selection, dpr);
  ctx.restore();
}

function drawStars(ctx: CanvasRenderingContext2D, v: View) {
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  for (let i = 0; i < 160; i++) {
    const x = ((i * 7919) % 1000) / 1000 * v.w, y = ((i * 104729) % 1000) / 1000 * v.h * 0.8;
    ctx.fillRect(x, y, 1.5, 1.5);
  }
}

function drawGrid(ctx: CanvasRenderingContext2D, v: View, base: string, dpr: number) {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500];
  const step = steps.find((s) => s * v.zoom >= 28 * dpr) ?? 1000;
  const [x0, y1] = toWorldPt(v, [0, 0]);
  const [x1, y0] = toWorldPt(v, [v.w, v.h]);
  ctx.lineWidth = 1;
  for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) {
    const sx = Math.round(toScreen(v, [x, 0])[0]) + 0.5;
    const major = Math.abs(Math.round(x / (step * 5)) * step * 5 - x) < step / 2;
    ctx.strokeStyle = `${base}${major ? 0.28 : 0.12})`;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, v.h);
    ctx.stroke();
  }
  for (let y = Math.floor(y0 / step) * step; y <= y1; y += step) {
    const sy = Math.round(toScreen(v, [0, y])[1]) + 0.5;
    const major = Math.abs(Math.round(y / (step * 5)) * step * 5 - y) < step / 2;
    ctx.strokeStyle = `${base}${major ? 0.28 : 0.12})`;
    ctx.beginPath();
    ctx.moveTo(0, sy);
    ctx.lineTo(v.w, sy);
    ctx.stroke();
  }
}

function drawPlane(ctx: CanvasRenderingContext2D, sim: SandboxSim, ob: SbObject, v: View) {
  const t = sim.transformOf(ob.id) ?? ob;
  const L = 4000;
  const poly: P[] = [[-L, 0], [L, 0], [L, -L], [-L, -L]].map((p) => toScreen(v, toWorld(t, p as P)));
  ctx.globalAlpha = ob.opacity ?? 1;
  ctx.fillStyle = ob.color;
  path(ctx, poly);
  ctx.fill();
  ctx.strokeStyle = ob.outline || shade(ob.color, -0.35);
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(poly[0][0], poly[0][1]);
  ctx.lineTo(poly[1][0], poly[1][1]);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function path(ctx: CanvasRenderingContext2D, pts: P[]) {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
}

function drawBody(ctx: CanvasRenderingContext2D, sim: SandboxSim, ob: SbObject, v: View, o: DrawOpts) {
  const t = sim.transformOf(ob.id) ?? ob;
  const local = localOutline(ob, ob.kind === 'circle' ? 48 : 40);
  if (!local.length) return;
  const pts = local.map((p) => toScreen(v, toWorld(t, p)));
  const alpha = ob.opacity ?? 1;
  ctx.globalAlpha = alpha;
  const sc = toScreen(v, [t.x, t.y]);
  const rPx = ob.kind === 'circle' || ob.kind === 'gear' ? (ob.radius ?? 0.5) * v.zoom : 0;
  if (rPx > 4) {
    const g = ctx.createRadialGradient(sc[0] - rPx * 0.35, sc[1] - rPx * 0.35, rPx * 0.1, sc[0], sc[1], rPx);
    g.addColorStop(0, shade(ob.color, 0.25));
    g.addColorStop(1, ob.color);
    ctx.fillStyle = g;
  } else ctx.fillStyle = ob.color;
  path(ctx, pts);
  ctx.fill();
  const pic = ob.texture ? o.picture?.(ob.texture) : null;
  if (pic) {
    ctx.save();
    path(ctx, pts);
    ctx.clip();
    const xs = local.map((p) => p[0]), ys = local.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    ctx.translate(sc[0], sc[1]);
    ctx.rotate(-t.angle);
    ctx.drawImage(pic, x0 * v.zoom, -y1 * v.zoom, (x1 - x0) * v.zoom, (y1 - y0) * v.zoom);
    ctx.restore();
  }
  ctx.globalAlpha = Math.max(alpha, 0.6);
  ctx.strokeStyle = ob.outline || shade(ob.color, -0.4);
  ctx.lineWidth = Math.max(1, Math.min(2.5, v.zoom * 0.03));
  path(ctx, pts);
  ctx.stroke();
  // A spoke shows round things turning.
  if (ob.kind === 'circle' && rPx > 6) {
    const e = toScreen(v, toWorld(t, [(ob.radius ?? 0.5) * 0.85, 0]));
    ctx.beginPath();
    ctx.moveTo(sc[0], sc[1]);
    ctx.lineTo(e[0], e[1]);
    ctx.stroke();
  }
  if (ob.drive?.kind === 'conveyor') drawConveyor(ctx, sim, ob, t, v);
  if (ob.text) {
    const size = Math.max(6, (ob.textSize ?? 0.3) * v.zoom);
    ctx.save();
    ctx.translate(sc[0], sc[1]);
    ctx.rotate(-t.angle);
    ctx.globalAlpha = 1;
    ctx.fillStyle = shade(ob.color, -0.75);
    ctx.font = `600 ${size}px 'Noto Sans', sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ob.text.split('\n').forEach((line, i, all) => ctx.fillText(line, 0, (i - (all.length - 1) / 2) * size * 1.2));
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

function drawWater(ctx: CanvasRenderingContext2D, sim: SandboxSim, ob: SbObject, v: View) {
  const r = Math.max(1.2, ((sim.def.world.waterSize ?? 0.1) / 2) * v.zoom * 1.45);
  ctx.fillStyle = rgba(ob.color || '#3d8fd6', ob.opacity ?? 0.8);
  ctx.beginPath();
  for (const b of sim.bodiesOf(ob.id)) {
    const p = b.getPosition();
    const s = toScreen(v, [p.x, p.y]);
    if (s[0] < -r || s[1] < -r || s[0] > v.w + r || s[1] > v.h + r) continue;
    ctx.moveTo(s[0] + r, s[1]);
    ctx.arc(s[0], s[1], r, 0, Math.PI * 2);
  }
  ctx.fill();
}

function drawChain(ctx: CanvasRenderingContext2D, sim: SandboxSim, ob: SbObject, v: View) {
  const thick = Math.max(2, (ob.thickness ?? 0.08) * v.zoom);
  ctx.lineCap = 'round';
  for (const b of sim.bodiesOf(ob.id)) {
    const f = b.getFixtureList();
    if (!f) continue;
    const s = f.getShape() as unknown as { m_vertices: { x: number; y: number }[] };
    const hx = Math.abs(s.m_vertices[1].x) * 0.92;
    const t = { x: b.getPosition().x, y: b.getPosition().y, angle: b.getAngle() };
    const a = toScreen(v, toWorld(t, [-hx, 0])), c = toScreen(v, toWorld(t, [hx, 0]));
    ctx.strokeStyle = shade(ob.color, -0.4);
    ctx.lineWidth = thick + 2;
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(c[0], c[1]);
    ctx.stroke();
    ctx.strokeStyle = ob.color;
    ctx.lineWidth = thick;
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
}

function drawTrace(ctx: CanvasRenderingContext2D, sim: SandboxSim, a: SbAttachment, v: View) {
  const m = sim.tracers.get(a.id);
  if (!m || m.length < 6) return;
  const fade = a.fade ?? 5;
  ctx.lineWidth = a.size ?? 3;
  ctx.lineCap = 'round';
  for (let i = 3; i < m.length; i += 3) {
    const age = sim.time - m[i + 2];
    ctx.strokeStyle = rgba(a.color ?? '#ffd33d', Math.max(0, 1 - age / fade));
    const p = toScreen(v, [m[i - 3], m[i - 2]]), q = toScreen(v, [m[i], m[i + 1]]);
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    ctx.lineTo(q[0], q[1]);
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
}

function drawSpring(ctx: CanvasRenderingContext2D, a: P, b: P, color: string, dpr: number) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const ux = dx / len, uy = dy / len;
  const coils = Math.max(4, Math.min(24, Math.round(len / (10 * dpr))));
  const amp = 6 * dpr;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 * dpr;
  ctx.beginPath();
  ctx.moveTo(a[0], a[1]);
  const lead = Math.min(10 * dpr, len * 0.15);
  ctx.lineTo(a[0] + ux * lead, a[1] + uy * lead);
  for (let i = 0; i <= coils; i++) {
    const t = lead + ((len - 2 * lead) * i) / coils;
    const side = i === 0 || i === coils ? 0 : i % 2 ? 1 : -1;
    ctx.lineTo(a[0] + ux * t - uy * amp * side, a[1] + uy * t + ux * amp * side);
  }
  ctx.lineTo(b[0], b[1]);
  ctx.stroke();
  for (const p of [a, b]) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p[0], p[1], 3 * dpr, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawHinge(ctx: CanvasRenderingContext2D, p: P, motor: boolean, dpr: number) {
  const r = 6 * dpr;
  ctx.fillStyle = '#f0f6fc';
  ctx.strokeStyle = '#161b22';
  ctx.lineWidth = 1.5 * dpr;
  ctx.beginPath();
  ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(p[0] - r * 0.6, p[1]);
  ctx.lineTo(p[0] + r * 0.6, p[1]);
  ctx.moveTo(p[0], p[1] - r * 0.6);
  ctx.lineTo(p[0], p[1] + r * 0.6);
  ctx.stroke();
  if (motor) {
    ctx.strokeStyle = '#f0883e';
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    ctx.arc(p[0], p[1], r * 1.8, -0.3, Math.PI * 1.3);
    ctx.stroke();
    const e: P = [p[0] + Math.cos(Math.PI * 1.3) * r * 1.8, p[1] + Math.sin(Math.PI * 1.3) * r * 1.8];
    ctx.beginPath();
    ctx.moveTo(e[0], e[1]);
    ctx.lineTo(e[0] + 5 * dpr, e[1] - 2 * dpr);
    ctx.lineTo(e[0] + 1 * dpr, e[1] + 4 * dpr);
    ctx.closePath();
    ctx.fillStyle = '#f0883e';
    ctx.fill();
  }
}

function drawPin(ctx: CanvasRenderingContext2D, p: P, dpr: number) {
  const r = 5 * dpr;
  ctx.strokeStyle = '#161b22';
  ctx.lineWidth = 4 * dpr;
  ctx.beginPath();
  ctx.moveTo(p[0] - r, p[1] - r);
  ctx.lineTo(p[0] + r, p[1] + r);
  ctx.moveTo(p[0] + r, p[1] - r);
  ctx.lineTo(p[0] - r, p[1] + r);
  ctx.stroke();
  ctx.strokeStyle = '#f0f6fc';
  ctx.lineWidth = 2 * dpr;
  ctx.stroke();
}

function drawThruster(ctx: CanvasRenderingContext2D, s: P, angle: number, firing: boolean, running: boolean, dpr: number) {
  ctx.save();
  ctx.translate(s[0], s[1]);
  ctx.rotate(-angle);
  ctx.fillStyle = '#8b949e';
  ctx.strokeStyle = '#161b22';
  ctx.lineWidth = 1.2 * dpr;
  ctx.beginPath();
  ctx.moveTo(4 * dpr, -5 * dpr);
  ctx.lineTo(4 * dpr, 5 * dpr);
  ctx.lineTo(-8 * dpr, 8 * dpr);
  ctx.lineTo(-8 * dpr, -8 * dpr);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  if (firing && running) {
    const n = 14 + Math.random() * 10;
    const g = ctx.createLinearGradient(-8 * dpr, 0, (-8 - n) * dpr, 0);
    g.addColorStop(0, 'rgba(255,230,120,0.95)');
    g.addColorStop(1, 'rgba(255,90,20,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-8 * dpr, -6 * dpr);
    ctx.lineTo((-8 - n) * dpr, 0);
    ctx.lineTo(-8 * dpr, 6 * dpr);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawPen(ctx: CanvasRenderingContext2D, s: P, angle: number, color: string, dpr: number) {
  ctx.save();
  ctx.translate(s[0], s[1]);
  ctx.rotate(-angle);
  ctx.fillStyle = '#30363d';
  ctx.strokeStyle = '#8b949e';
  ctx.lineWidth = 1 * dpr;
  ctx.fillRect(-16 * dpr, -3.5 * dpr, 16 * dpr, 7 * dpr);
  ctx.strokeRect(-16 * dpr, -3.5 * dpr, 16 * dpr, 7 * dpr);
  ctx.fillStyle = color;
  ctx.fillRect(-2 * dpr, -2 * dpr, 3 * dpr, 4 * dpr);
  ctx.restore();
}

function drawBeams(ctx: CanvasRenderingContext2D, sim: SandboxSim, v: View, dpr: number) {
  if (!sim.beams.length) return;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  for (const beam of sim.beams) {
    for (const s of beam.segs) {
      const a = toScreen(v, s.a), b = toScreen(v, s.b);
      ctx.strokeStyle = rgba(beam.color, 0.25 * s.power);
      ctx.lineWidth = beam.width * 3 * dpr;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
      ctx.strokeStyle = rgba(beam.color, Math.min(1, 0.4 + s.power));
      ctx.lineWidth = Math.max(1, beam.width * dpr * Math.sqrt(s.power));
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawVelocities(ctx: CanvasRenderingContext2D, sim: SandboxSim, v: View, dpr: number) {
  ctx.strokeStyle = '#3fb950';
  ctx.fillStyle = '#3fb950';
  ctx.lineWidth = 2 * dpr;
  for (const ob of sim.def.objects) {
    if (ob.kind === 'plane' || ob.kind === 'water' || ob.kind === 'chain') continue;
    const b = sim.bodiesOf(ob.id)[0];
    if (!b || !b.isDynamic()) continue;
    const c = b.getWorldCenter(), vel = b.getLinearVelocity();
    if (Math.hypot(vel.x, vel.y) < 0.05) continue;
    const a = toScreen(v, [c.x, c.y]);
    const e = toScreen(v, [c.x + vel.x * 0.25, c.y + vel.y * 0.25]);
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(e[0], e[1]);
    ctx.stroke();
    const ang = Math.atan2(e[1] - a[1], e[0] - a[0]);
    ctx.beginPath();
    ctx.moveTo(e[0], e[1]);
    ctx.lineTo(e[0] - Math.cos(ang - 0.4) * 8 * dpr, e[1] - Math.sin(ang - 0.4) * 8 * dpr);
    ctx.lineTo(e[0] - Math.cos(ang + 0.4) * 8 * dpr, e[1] - Math.sin(ang + 0.4) * 8 * dpr);
    ctx.closePath();
    ctx.fill();
  }
}

function drawSelection(ctx: CanvasRenderingContext2D, sim: SandboxSim, v: View, sel: Set<string>, dpr: number) {
  ctx.strokeStyle = '#58a6ff';
  ctx.lineWidth = 2 * dpr;
  ctx.setLineDash([5 * dpr, 4 * dpr]);
  for (const id of sel) {
    const ob = sim.objs.get(id)?.def;
    if (!ob) continue;
    if (ob.kind === 'water' || ob.kind === 'chain') {
      const bs = sim.bodiesOf(id);
      if (!bs.length) continue;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const b of bs) {
        const p = b.getPosition();
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x);
        y1 = Math.max(y1, p.y);
      }
      const a = toScreen(v, [x0, y1]), b = toScreen(v, [x1, y0]);
      ctx.strokeRect(a[0] - 6, a[1] - 6, b[0] - a[0] + 12, b[1] - a[1] + 12);
      continue;
    }
    if (ob.kind === 'plane') {
      const t = sim.transformOf(id)!;
      const a = toScreen(v, toWorld(t, [-50, 0])), b = toScreen(v, toWorld(t, [50, 0]));
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
      continue;
    }
    const pts = sim.outline(id).map((p) => toScreen(v, p));
    path(ctx, pts);
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

/** Arrows along a conveyor that move as it runs. */
function drawConveyor(ctx: CanvasRenderingContext2D, sim: SandboxSim, ob: SbObject, t: { x: number; y: number; angle: number }, v: View) {
  const len = ob.kind === 'box' ? (ob.w ?? 1) : (ob.radius ?? 0.5) * 2;
  const speed = (sim.isOn(ob.id) ? ob.drive?.speed ?? 1 : 0);
  const step = 0.25;
  const shift = ((sim.time * speed) % step + step) % step;
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 1.5;
  for (let x = -len / 2 + shift; x < len / 2; x += step) {
    const a = toScreen(v, toWorld(t, [x - 0.05, 0.06])), b = toScreen(v, toWorld(t, [x + 0.03, 0])), c = toScreen(v, toWorld(t, [x - 0.05, -0.06]));
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.lineTo(c[0], c[1]);
    ctx.stroke();
  }
  ctx.restore();
}

function drawBelt(ctx: CanvasRenderingContext2D, sim: SandboxSim, ja: string, jb: string, crossed: boolean, color: string, v: View, dpr: number) {
  const wheel = (jid: string) => {
    const j = sim.joints.get(jid);
    if (!j) return null;
    const ob = sim.objs.get(j.def.a)?.def;
    const t = sim.transformOf(j.def.a);
    if (!ob || !t) return null;
    return { c: toScreen(v, [t.x, t.y]), r: ((ob.kind === 'circle' || ob.kind === 'gear') ? ob.radius ?? 0.5 : 0.3) * v.zoom };
  };
  const A = wheel(ja), B = wheel(jb);
  if (!A || !B) return;
  const dx = B.c[0] - A.c[0], dy = B.c[1] - A.c[1];
  const d = Math.hypot(dx, dy);
  if (d < 1) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = 3 * dpr;
  const base = Math.atan2(dy, dx);
  for (const side of [1, -1]) {
    // Tangent lines: outer for an open belt, inner (crossing) for a crossed one.
    const rb = crossed ? -B.r : B.r;
    const k = (A.r - rb) / d;
    if (Math.abs(k) > 1) return;
    const ang = base + side * Math.acos(k);
    const ax = A.c[0] + Math.cos(ang) * A.r, ay = A.c[1] + Math.sin(ang) * A.r;
    const bx = B.c[0] + Math.cos(ang) * rb, by = B.c[1] + Math.sin(ang) * rb;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
  }
}

function drawFan(ctx: CanvasRenderingContext2D, s: P, angle: number, on: boolean, time: number, dpr: number) {
  ctx.save();
  ctx.translate(s[0], s[1]);
  ctx.rotate(-angle);
  ctx.fillStyle = '#30363d';
  ctx.strokeStyle = '#8b949e';
  ctx.lineWidth = 1.2 * dpr;
  ctx.fillRect(-10 * dpr, -12 * dpr, 10 * dpr, 24 * dpr);
  ctx.strokeRect(-10 * dpr, -12 * dpr, 10 * dpr, 24 * dpr);
  // Blades seen from the side.
  const phase = on ? Math.sin(time * 40) : 0.6;
  ctx.fillStyle = '#c9d1d9';
  ctx.fillRect(-4 * dpr, -10 * dpr * Math.abs(phase), 3 * dpr, 20 * dpr * Math.abs(phase));
  ctx.restore();
}

function drawFanStream(ctx: CanvasRenderingContext2D, sim: SandboxSim, a: SbAttachment, v: View, dpr: number) {
  if (!sim.isOn(a.id)) return;
  const pose = sim.attachmentPose(a);
  if (!pose) return;
  const reach = a.reach ?? 4, half = (a.spread ?? 0.8) / 2;
  const s = toScreen(v, pose.at);
  ctx.save();
  ctx.translate(s[0], s[1]);
  ctx.rotate(-pose.angle);
  const L = reach * v.zoom, H = half * v.zoom;
  const g = ctx.createLinearGradient(0, 0, L, 0);
  g.addColorStop(0, 'rgba(201,209,217,0.18)');
  g.addColorStop(1, 'rgba(201,209,217,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, -H, L, 2 * H);
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  ctx.lineWidth = 1 * dpr;
  const off = (sim.time * 2.5 * v.zoom) % (0.6 * v.zoom);
  for (let y = -H * 0.8; y <= H * 0.8; y += Math.max(6 * dpr, H / 3)) {
    for (let x = off; x < L; x += 0.6 * v.zoom) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 0.25 * v.zoom, y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawNozzle(ctx: CanvasRenderingContext2D, s: P, angle: number, color: string, dpr: number) {
  ctx.save();
  ctx.translate(s[0], s[1]);
  ctx.rotate(-angle);
  ctx.fillStyle = '#6e7681';
  ctx.strokeStyle = '#161b22';
  ctx.lineWidth = 1.2 * dpr;
  ctx.beginPath();
  ctx.moveTo(-14 * dpr, -6 * dpr);
  ctx.lineTo(0, -3.5 * dpr);
  ctx.lineTo(0, 3.5 * dpr);
  ctx.lineTo(-14 * dpr, 6 * dpr);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fillRect(-1 * dpr, -2.5 * dpr, 3 * dpr, 5 * dpr);
  ctx.restore();
}
