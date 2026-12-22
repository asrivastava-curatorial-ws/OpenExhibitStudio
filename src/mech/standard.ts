// Standard parts made from a few numbers (mm, degrees): spur gears with involute teeth, hexagon bolts, nuts and
// washers, ball bearings, timing pulleys, shafts and springs. Each is built on a plane (its axis along the plane's
// normal) at the plane's origin.

type V3 = [number, number, number];
type Rep = typeof import('replicad');
type Shape3D = import('replicad').Shape3D;
interface Frame { o: V3; x: V3; y: V3; n: V3 }

export interface StandardDef {
  id: string;
  name: string;
  params: { key: string; label: string; def: string }[];
}

export const STANDARD_PARTS: StandardDef[] = [
  { id: 'gear', name: 'Spur gear', params: [{ key: 'module', label: 'Module', def: '2' }, { key: 'teeth', label: 'Teeth', def: '20' }, { key: 'thickness', label: 'Thickness', def: '8' }, { key: 'bore', label: 'Bore', def: '6' }, { key: 'angle', label: 'Pressure angle', def: '20' }] },
  { id: 'rack', name: 'Gear rack', params: [{ key: 'module', label: 'Module', def: '2' }, { key: 'teeth', label: 'Teeth', def: '12' }, { key: 'thickness', label: 'Thickness', def: '8' }, { key: 'height', label: 'Height below teeth', def: '6' }, { key: 'angle', label: 'Pressure angle', def: '20' }] },
  { id: 'bolt', name: 'Hexagon bolt', params: [{ key: 'diameter', label: 'Diameter (M)', def: '6' }, { key: 'length', label: 'Length', def: '20' }] },
  { id: 'nut', name: 'Hexagon nut', params: [{ key: 'diameter', label: 'Diameter (M)', def: '6' }] },
  { id: 'washer', name: 'Washer', params: [{ key: 'diameter', label: 'Diameter (M)', def: '6' }] },
  { id: 'bearing', name: 'Ball bearing', params: [{ key: 'bore', label: 'Bore', def: '8' }, { key: 'outer', label: 'Outside diameter', def: '22' }, { key: 'width', label: 'Width', def: '7' }] },
  { id: 'pulley', name: 'Timing pulley (2 mm pitch)', params: [{ key: 'teeth', label: 'Teeth', def: '20' }, { key: 'width', label: 'Belt width', def: '6' }, { key: 'bore', label: 'Bore', def: '5' }] },
  { id: 'shaft', name: 'Shaft', params: [{ key: 'diameter', label: 'Diameter', def: '8' }, { key: 'length', label: 'Length', def: '60' }, { key: 'flat', label: 'D-flat depth (0 = none)', def: '0' }] },
  { id: 'spring', name: 'Compression spring', params: [{ key: 'diameter', label: 'Coil diameter', def: '12' }, { key: 'wire', label: 'Wire', def: '1.2' }, { key: 'pitch', label: 'Pitch', def: '4' }, { key: 'turns', label: 'Turns', def: '8' }] },
];

/** Across-flats sizes of ISO hexagon heads and nuts, by thread diameter. */
const HEX: Record<number, number> = { 2: 4, 2.5: 5, 3: 5.5, 4: 7, 5: 8, 6: 10, 8: 13, 10: 16, 12: 18, 14: 21, 16: 24, 20: 30, 24: 36 };
const hexAcross = (d: number) => HEX[d] ?? Math.round(d * 1.6 * 2) / 2;

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];

export type GearOp = { op: 'line'; to: [number, number] } | { op: 'bezier'; c1: [number, number]; c2: [number, number]; to: [number, number] } | { op: 'arc'; mid: [number, number]; to: [number, number] };

/** The outline of a spur gear (counter-clockwise, centred on 0,0): each involute flank as one cubic curve, round
 *  tips and roots: a start point and the pieces after it. */
export function gearPath(m: number, z: number, pressureDeg = 20): { start: [number, number]; ops: GearOp[] } {
  const a = (pressureDeg * Math.PI) / 180;
  const rp = (m * z) / 2, rb = rp * Math.cos(a), ra = rp + m, rf = rp - 1.25 * m;
  const inv = (t: number) => Math.tan(t) - t;
  // The tooth's half-width as an angle, at a radius (widest at the base circle, half a pitch at the pitch circle).
  const psi = (r: number) => Math.max(0, Math.PI / (2 * z) + inv(a) - inv(Math.acos(Math.min(1, rb / r))));
  const r0 = Math.max(rb, rf);
  const P = (r: number, th: number): [number, number] => [r * Math.cos(th), r * Math.sin(th)];
  /** A flank from radius r1 to r2 on the side `sign` of the tooth's centre c, as a cubic (Hermite tangents). */
  const flank = (c: number, sign: number, r1: number, r2: number): GearOp => {
    const at = (r: number) => P(r, c + sign * psi(r));
    const p0 = at(r1), p3 = at(r2);
    const h = (r2 - r1) * 1e-3;
    const t0 = at(r1 + h), t3 = at(r2 - h);
    const L = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]) / 3;
    const u0 = [t0[0] - p0[0], t0[1] - p0[1]], u3 = [p3[0] - t3[0], p3[1] - t3[1]];
    const n0 = Math.hypot(u0[0], u0[1]) || 1, n3 = Math.hypot(u3[0], u3[1]) || 1;
    return { op: 'bezier', c1: [p0[0] + (u0[0] / n0) * L, p0[1] + (u0[1] / n0) * L], c2: [p3[0] - (u3[0] / n3) * L, p3[1] - (u3[1] / n3) * L], to: p3 };
  };
  const ops: GearOp[] = [];
  const first = P(rf, -Math.PI / z);
  for (let k = 0; k < z; k++) {
    const c = (2 * Math.PI * k) / z;
    // Root up to the flank, the flank, round the tip, down the other flank, the root to the next tooth.
    ops.push({ op: 'arc', mid: P(rf, c - Math.PI / (2 * z) - psi(r0) / 2 - Math.PI / (4 * z) + Math.PI / (4 * z)), to: P(rf, c - psi(r0)) });
    if (r0 > rf + 1e-9) ops.push({ op: 'line', to: P(r0, c - psi(r0)) });
    ops.push(flank(c, -1, r0, ra));
    ops.push({ op: 'arc', mid: P(ra, c), to: P(ra, c + psi(ra)) });
    ops.push(flank(c, 1, ra, r0));
    if (r0 > rf + 1e-9) ops.push({ op: 'line', to: P(rf, c + psi(r0)) });
    ops.push({ op: 'arc', mid: P(rf, c + Math.PI / z / 2 + psi(r0) / 2), to: P(rf, c + Math.PI / z) });
  }
  return { start: first, ops };
}

/** Points along the gear's outline (for checks and drawings). */
export function gearOutline(m: number, z: number, pressureDeg = 20): [number, number][] {
  const { start, ops } = gearPath(m, z, pressureDeg);
  const out: [number, number][] = [start];
  for (const o of ops) out.push(o.op === 'line' ? o.to : o.op === 'arc' ? o.mid : o.c1, o.to);
  return out;
}

export function standardPart(r: Rep, id: string, p: Record<string, number>, f: Frame, planeOf: (f: Frame) => import('replicad').Plane): Shape3D {
  const extrude = (d: import('replicad').Drawing, h: number, base = 0) => d.sketchOnPlane(planeOf({ ...f, o: add(f.o, mul(f.n, base)) })).extrude(h, { extrusionDirection: f.n }) as Shape3D;
  const hex = (across: number) => r.drawPolysides(across / Math.sqrt(3), 6);
  switch (id) {
    case 'gear': {
      const m = p.module || 2, z = Math.max(6, Math.round(p.teeth || 20)), t = p.thickness || 8;
      const { start, ops } = gearPath(m, z, p.angle || 20);
      let pen = r.draw(start);
      for (const o of ops) pen = o.op === 'line' ? pen.lineTo(o.to) : o.op === 'arc' ? pen.threePointsArcTo(o.to, o.mid) : pen.cubicBezierCurveTo(o.to, o.c1, o.c2);
      let d = pen.close();
      if (p.bore > 0) d = d.cut(r.drawCircle(p.bore / 2));
      return extrude(d, t);
    }
    case 'rack': {
      const m = p.module || 2, n = Math.max(1, Math.round(p.teeth || 12)), t = p.thickness || 8, h = p.height || 6;
      const ta = Math.tan(((p.angle || 20) * Math.PI) / 180), pitch = Math.PI * m, ded = 1.25 * m;
      let pen = r.draw([0, -ded - h]).lineTo([0, -ded]);
      for (let k = 0; k < n; k++) {
        const xc = (k + 0.5) * pitch;
        pen = pen.lineTo([xc - pitch / 4 - ded * ta, -ded]).lineTo([xc - pitch / 4 + m * ta, m]).lineTo([xc + pitch / 4 - m * ta, m]).lineTo([xc + pitch / 4 + ded * ta, -ded]);
      }
      pen = pen.lineTo([n * pitch, -ded]).lineTo([n * pitch, -ded - h]);
      return extrude(pen.close(), t);
    }
    case 'bolt': {
      // The head stands on the plane; the shank goes into it.
      const d = p.diameter || 6, len = p.length || 20;
      const head = extrude(hex(hexAcross(d)), 0.7 * d);
      return head.fuse(r.makeCylinder(d / 2, len, f.o, mul(f.n, -1)) as Shape3D);
    }
    case 'nut': {
      const d = p.diameter || 6;
      return extrude(hex(hexAcross(d)).cut(r.drawCircle(d / 2)), 0.8 * d);
    }
    case 'washer': {
      const d = p.diameter || 6;
      return extrude(r.drawCircle(d * 1.05).cut(r.drawCircle(d / 2 + 0.2)), Math.max(0.5, 0.18 * d));
    }
    case 'bearing': {
      const bore = p.bore || 8, D = p.outer || 22, B = p.width || 7;
      const ring = (ro: number, ri: number) => r.drawCircle(ro).cut(r.drawCircle(ri));
      const t = (D - bore) / 2;
      const outerRing = extrude(ring(D / 2, D / 2 - t * 0.3), B);
      const innerRing = extrude(ring(bore / 2 + t * 0.3, bore / 2), B);
      const shield = extrude(ring(D / 2 - t * 0.3, bore / 2 + t * 0.3), B - 0.6, 0.3);
      return outerRing.fuse(innerRing).fuse(shield);
    }
    case 'pulley': {
      const z = Math.max(8, Math.round(p.teeth || 20)), w = p.width || 6, bore = p.bore || 5;
      const pd = (2 * z) / Math.PI, od = pd - 0.508;
      // Teeth as notches on the rim; flanges on both sides.
      let rim = r.drawCircle(od / 2);
      for (let k = 0; k < z; k++) {
        const th = (2 * Math.PI * k) / z;
        rim = rim.cut(r.drawCircle(0.55).translate((od / 2) * Math.cos(th), (od / 2) * Math.sin(th)));
      }
      rim = rim.cut(r.drawCircle(bore / 2));
      const flange = (base: number) => extrude(r.drawCircle(od / 2 + 1.5).cut(r.drawCircle(bore / 2)), 1, base);
      const hub = extrude(r.drawCircle(Math.min(od / 2 - 1, bore / 2 + 4)).cut(r.drawCircle(bore / 2)), 7, w + 2);
      return extrude(rim, w + 0.01, 1).fuse(flange(0)).fuse(flange(w + 1)).fuse(hub);
    }
    case 'shaft': {
      const d = p.diameter || 8, len = p.length || 60;
      let s = r.drawCircle(d / 2);
      if (p.flat > 0) s = s.cut(r.drawRectangle(d, d).translate(0, d - p.flat));
      return extrude(s, len);
    }
    case 'spring': {
      const D = p.diameter || 12, wire = p.wire || 1.2, pitch = p.pitch || 4, turns = p.turns || 8;
      const helix = r.makeHelix(pitch, pitch * turns, D / 2, f.o, f.n);
      const start = add(f.o, mul(f.x, D / 2));
      const profile = r.assembleWire([r.makeCircle(wire / 2, start, f.y)]);
      return r.genericSweep(profile, helix, { frenet: true }, false) as Shape3D;
    }
  }
  throw new Error(`Unknown standard part ${id}`);
}
