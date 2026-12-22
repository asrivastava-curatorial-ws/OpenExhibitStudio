// Procedural 360° panoramas (equirectangular) of a small museum, for the virtual-tour example: three rooms side by
// side, traced as rays from eye height, so a doorway shows the room beyond it. Pan 0 is the middle of the picture
// and looks along −x; pan 90 looks along −z (up on the floor plan).

type RGB = [number, number, number];
type V = [number, number, number];

interface Panel { axis: 'x' | 'z'; at: number; a0: number; a1: number; y0: number; y1: number; style: 'rings' | 'bars' | 'wave' | 'grid' | 'dots'; color: RGB; ink: RGB }
interface Box { x0: number; x1: number; z0: number; z1: number; h: number; color: RGB }
interface Ball { c: V; r: number; look: 'metal' | 'copper' | 'banded' | 'blue' | 'red' | 'sun' | 'moon' }
export interface Room {
  name: string;
  cx: number; cz: number; hx: number; hz: number; h: number;
  wall: RGB; floor: (x: number, z: number) => RGB; ceiling: (x: number, z: number) => RGB; skirting: RGB;
  dark?: boolean; stars?: boolean;
  panels: Panel[]; boxes: Box[]; balls: Ball[];
}
export interface Door { axis: 'x' | 'z'; at: number; a0: number; a1: number; top: number }

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const scale = (a: RGB, k: number): RGB => [a[0] * k, a[1] * k, a[2] * k];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

export function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function noise(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const s = (t: number) => t * t * (3 - 2 * t);
  const u = s(fx), v = s(fy), w = s(fz);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz);
  return l(l(l(c(0, 0, 0), c(1, 0, 0), u), l(c(0, 1, 0), c(1, 1, 0), u), v), l(l(c(0, 0, 1), c(1, 0, 1), u), l(c(0, 1, 1), c(1, 1, 1), u), v), w);
}

export const fbm = (x: number, y: number, z: number) => noise(x, y, z) * 0.5 + noise(x * 2.1, y * 2.1, z * 2.1) * 0.27 + noise(x * 4.3, y * 4.3, z * 4.3) * 0.15 + noise(x * 8.7, y * 8.7, z * 8.7) * 0.08;

/** The museum: an entrance hall between a machines gallery (−x) and a space gallery (−z). */
export function museum(): { rooms: Room[]; doors: Door[] } {
  const tile = (a: string, b: string, size: number) => {
    const A = hex(a), B = hex(b);
    return (x: number, z: number): RGB => ((Math.floor(x / size) + Math.floor(z / size)) & 1 ? A : B);
  };
  const entrance: Room = {
    name: 'Entrance hall', cx: 0, cz: 0, hx: 5, hz: 4, h: 4.2, wall: hex('#d8cdb6'), skirting: hex('#5b4632'),
    floor: tile('#e9e3d5', '#b7aa92', 0.8),
    ceiling: (x, z) => (Math.abs(x) < 2.2 && Math.abs(z) < 1.6 ? ((Math.abs(x % 1.1) < 0.04 || Math.abs(z % 0.8) < 0.04) ? hex('#8b949e') : hex('#f4f8ff')) : hex('#efe9dc')),
    panels: [
      { axis: 'x', at: 5, a0: -2.6, a1: -0.4, y0: 1.0, y1: 2.6, style: 'rings', color: hex('#1f6feb'), ink: hex('#f0f6fc') },
      { axis: 'x', at: 5, a0: 0.4, a1: 2.6, y0: 1.0, y1: 2.6, style: 'bars', color: hex('#0d1117'), ink: hex('#3fb950') },
      { axis: 'z', at: 4, a0: -3.6, a1: -1.0, y0: 1.0, y1: 2.5, style: 'wave', color: hex('#f0f6fc'), ink: hex('#bf4b8a') },
      { axis: 'z', at: 4, a0: 1.0, a1: 3.6, y0: 1.0, y1: 2.5, style: 'grid', color: hex('#9e6a03'), ink: hex('#f0e4c8') },
      { axis: 'x', at: -5, a0: -3.4, a1: -1.6, y0: 1.1, y1: 2.4, style: 'dots', color: hex('#21262d'), ink: hex('#d29922') },
      { axis: 'z', at: -4, a0: 1.8, a1: 3.8, y0: 1.1, y1: 2.4, style: 'rings', color: hex('#8957e5'), ink: hex('#f0f6fc') },
    ],
    boxes: [{ x0: 1.2, x1: 2.4, z0: 1.4, z1: 2.4, h: 1.05, color: hex('#f0f0ec') }],
    balls: [{ c: [1.8, 1.05 + 0.32, 1.9], r: 0.32, look: 'metal' }],
  };
  const machines: Room = {
    name: 'Machines gallery', cx: -12, cz: 0, hx: 7, hz: 4.5, h: 5, wall: hex('#9aa7b4'), skirting: hex('#30363d'),
    floor: (x, z) => {
      const g = Math.abs(x - Math.round(x)) < 0.02 || Math.abs(z - Math.round(z)) < 0.02;
      const n = noise(x * 3, 0.5, z * 3) * 0.08;
      return scale(g ? hex('#5a636d') : hex('#7d8590'), 0.96 + n);
    },
    ceiling: (x, z) => (Math.abs((z % 1.5 + 1.5) % 1.5 - 0.75) < 0.08 ? hex('#fffbe6') : hex('#484f58')),
    panels: [
      { axis: 'x', at: -19, a0: -3.6, a1: -1.0, y0: 1.2, y1: 3.0, style: 'grid', color: hex('#0d1117'), ink: hex('#58a6ff') },
      { axis: 'x', at: -19, a0: 1.0, a1: 3.6, y0: 1.2, y1: 3.0, style: 'bars', color: hex('#f0f6fc'), ink: hex('#da3633') },
      { axis: 'z', at: -4.5, a0: -17, a1: -14, y0: 1.2, y1: 2.8, style: 'wave', color: hex('#161b22'), ink: hex('#f0883e') },
      { axis: 'z', at: 4.5, a0: -10, a1: -7, y0: 1.2, y1: 2.8, style: 'dots', color: hex('#e6edf3'), ink: hex('#1f6feb') },
    ],
    boxes: [
      { x0: -15.6, x1: -14.0, z0: -1.0, z1: 0.6, h: 0.9, color: hex('#d0d7de') },
      { x0: -10.6, x1: -9.4, z0: 1.6, z1: 2.8, h: 1.0, color: hex('#d0d7de') },
      { x0: -10.4, x1: -9.2, z0: -3.0, z1: -1.8, h: 1.0, color: hex('#d0d7de') },
    ],
    balls: [
      { c: [-14.8, 0.9 + 0.62, -0.2], r: 0.62, look: 'metal' },
      { c: [-10.0, 1.0 + 0.3, 2.2], r: 0.3, look: 'copper' },
      { c: [-9.8, 1.0 + 0.3, -2.4], r: 0.3, look: 'metal' },
    ],
  };
  const space: Room = {
    name: 'Space gallery', cx: 0, cz: -11, hx: 6, hz: 7, h: 6, wall: hex('#161b2e'), skirting: hex('#0b0f1a'), dark: true, stars: true,
    floor: (x, z) => scale(hex('#1b2236'), 0.9 + noise(x * 6, 1, z * 6) * 0.2),
    ceiling: () => hex('#05070d'),
    panels: [
      { axis: 'x', at: 6, a0: -14, a1: -11.5, y0: 1.2, y1: 2.8, style: 'rings', color: hex('#0d1117'), ink: hex('#d29922') },
      { axis: 'x', at: -6, a0: -10.5, a1: -8, y0: 1.2, y1: 2.8, style: 'dots', color: hex('#0d1117'), ink: hex('#79c0ff') },
    ],
    boxes: [],
    balls: [
      { c: [0, 3.6, -15.5], r: 1.1, look: 'sun' },
      { c: [-3.2, 2.6, -12.5], r: 0.75, look: 'banded' },
      { c: [3.0, 2.2, -12.0], r: 0.5, look: 'blue' },
      { c: [2.6, 3.6, -15.0], r: 0.35, look: 'red' },
      { c: [-2.2, 1.9, -8.6], r: 0.22, look: 'moon' },
    ],
  };
  const doors: Door[] = [
    { axis: 'x', at: -5, a0: -0.9, a1: 0.9, top: 2.6 },
    { axis: 'z', at: -4, a0: -1.0, a1: 1.0, top: 2.8 },
  ];
  return { rooms: [entrance, machines, space], doors };
}

interface Hit { t: number; n: V; color: RGB; emit?: boolean }

function roomAt(rooms: Room[], x: number, z: number): Room | null {
  return rooms.find((r) => Math.abs(x - r.cx) <= r.hx + 1e-6 && Math.abs(z - r.cz) <= r.hz + 1e-6) ?? null;
}

function panelColor(p: Panel, s: number, t: number): RGB {
  // s, t in 0–1 across the panel (t up); a thin frame round it.
  const fw = 0.035;
  if (s < fw || s > 1 - fw || t < fw * 1.4 || t > 1 - fw * 1.4) return hex('#2d2a26');
  const u = (s - fw) / (1 - 2 * fw), v = (t - fw * 1.4) / (1 - 2 * fw * 1.4);
  switch (p.style) {
    case 'rings': {
      const d = Math.hypot(u - 0.5, (v - 0.5) * 0.8);
      return Math.abs(Math.sin(d * 34)) < 0.35 && d < 0.42 ? p.ink : p.color;
    }
    case 'bars': {
      const k = Math.floor(u * 7);
      const h = 0.15 + 0.7 * hash3(k, 3, 7);
      return v < h && (u * 7) % 1 > 0.18 && (u * 7) % 1 < 0.82 && v > 0.08 ? p.ink : p.color;
    }
    case 'wave': {
      const y = 0.5 + 0.3 * Math.sin(u * Math.PI * 4) * Math.exp(-u * 1.2);
      return Math.abs(v - y) < 0.035 ? p.ink : p.color;
    }
    case 'grid':
      return (u * 8) % 1 < 0.08 || (v * 6) % 1 < 0.08 ? p.ink : p.color;
    case 'dots': {
      const gx = u * 9, gy = v * 7;
      return Math.hypot((gx % 1) - 0.5, (gy % 1) - 0.5) < 0.22 * (0.4 + hash3(Math.floor(gx), Math.floor(gy), 1)) ? p.ink : p.color;
    }
  }
}

function ballColor(b: Ball, n: V, d: V, light: V, p: V): RGB {
  const ndl = Math.max(0, n[0] * light[0] + n[1] * light[1] + n[2] * light[2]);
  switch (b.look) {
    case 'sun': {
      const f = fbm(n[0] * 4 + 9, n[1] * 4, n[2] * 4);
      const rim = Math.max(0, -(n[0] * d[0] + n[1] * d[1] + n[2] * d[2]));
      return scale(mix(hex('#ff9e2c'), hex('#fff2b0'), clamp01(f * 1.4 - 0.2)), 0.75 + 0.35 * rim);
    }
    case 'banded': {
      const lat = Math.asin(n[1]);
      const band = Math.sin(lat * 14 + fbm(n[0] * 3, n[1] * 3, n[2] * 3) * 3);
      return scale(mix(hex('#c9a27e'), hex('#f1dfc6'), band * 0.5 + 0.5), 0.25 + 0.85 * ndl);
    }
    case 'blue': {
      const land = fbm(n[0] * 3 + 4, n[1] * 3, n[2] * 3);
      const cloud = fbm(n[0] * 6, n[1] * 6 + 7, n[2] * 6);
      let c = land > 0.55 ? hex('#3f7f4a') : hex('#1f5fbf');
      if (cloud > 0.62) c = mix(c, [245, 248, 255], 0.8);
      return scale(c, 0.2 + 0.9 * ndl);
    }
    case 'red':
      return scale(mix(hex('#a4462a'), hex('#d9784a'), fbm(n[0] * 5, n[1] * 5, n[2] * 5)), 0.2 + 0.9 * ndl);
    case 'moon':
      return scale(mix(hex('#8b8b8b'), hex('#d8d8d8'), fbm(n[0] * 7, n[1] * 7, n[2] * 7)), 0.2 + 0.9 * ndl);
    default: {
      // Polished metal: what it reflects (light ceiling above, floor below) and a highlight.
      const dn = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
      const r: V = [d[0] - 2 * dn * n[0], d[1] - 2 * dn * n[1], d[2] - 2 * dn * n[2]];
      const env = r[1] > 0 ? mix(hex('#8d96a0'), hex('#f2f5f8'), r[1]) : mix(hex('#8d96a0'), hex('#3a3f46'), -r[1]);
      const spec = Math.pow(Math.max(0, r[0] * light[0] + r[1] * light[1] + r[2] * light[2]), 60);
      const base = b.look === 'copper' ? mix(env, hex('#c87533'), 0.55) : env;
      void p;
      return mix(base, [255, 255, 255], spec);
    }
  }
}

/** Traces one ray from `o` along `d` (unit) through the museum. */
function trace(rooms: Room[], doors: Door[], o: V, d: V, depth = 0): RGB {
  const room = roomAt(rooms, o[0], o[2]);
  if (!room || depth > 3) return [0, 0, 0];
  const x0 = room.cx - room.hx, x1 = room.cx + room.hx, z0 = room.cz - room.hz, z1 = room.cz + room.hz;
  const tx = d[0] > 1e-9 ? (x1 - o[0]) / d[0] : d[0] < -1e-9 ? (x0 - o[0]) / d[0] : Infinity;
  const tz = d[2] > 1e-9 ? (z1 - o[2]) / d[2] : d[2] < -1e-9 ? (z0 - o[2]) / d[2] : Infinity;
  const ty = d[1] > 1e-9 ? (room.h - o[1]) / d[1] : d[1] < -1e-9 ? -o[1] / d[1] : Infinity;
  let best: Hit | null = null;
  const t = Math.min(tx, tz, ty);
  const p: V = [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
  // Through a doorway into the next room.
  if (t !== ty) {
    const axis: 'x' | 'z' = t === tx ? 'x' : 'z';
    const at = axis === 'x' ? p[0] : p[2], along = axis === 'x' ? p[2] : p[0];
    for (const dr of doors) {
      if (dr.axis !== axis || Math.abs(dr.at - at) > 1e-6) continue;
      if (along > dr.a0 && along < dr.a1 && p[1] < dr.top) {
        const q: V = [p[0] + d[0] * 1e-4, p[1] + d[1] * 1e-4, p[2] + d[2] * 1e-4];
        const c = trace(rooms, doors, q, d, depth + 1);
        return c;
      }
      // The door frame.
      if (along > dr.a0 - 0.12 && along < dr.a1 + 0.12 && p[1] < dr.top + 0.12) best = { t, n: [0, 0, 0], color: hex('#3d2b1f') };
    }
  }
  if (!best) {
    let color: RGB, n: V;
    if (t === ty) {
      if (d[1] < 0) {
        color = room.floor(p[0], p[2]);
        n = [0, 1, 0];
      } else {
        color = room.ceiling(p[0] - room.cx, p[2] - room.cz);
        n = [0, -1, 0];
        if (room.stars) {
          const cx = Math.floor(p[0] * 12), cz = Math.floor(p[2] * 12);
          const h = hash3(cx, 5, cz);
          if (h < 0.06 && Math.hypot(p[0] * 12 - cx - 0.5, p[2] * 12 - cz - 0.5) < 0.18) color = mix(color, [235, 240, 255], 0.4 + h * 9);
        }
      }
    } else {
      const axis: 'x' | 'z' = t === tx ? 'x' : 'z';
      n = axis === 'x' ? [d[0] > 0 ? -1 : 1, 0, 0] : [0, 0, d[2] > 0 ? -1 : 1];
      const at = axis === 'x' ? p[0] : p[2], along = axis === 'x' ? p[2] : p[0];
      color = p[1] < 0.14 ? room.skirting : room.wall;
      if (room.stars && p[1] > 0.14) {
        const ca = Math.floor(along * 14), cy = Math.floor(p[1] * 14);
        const h = hash3(ca, cy, axis === 'x' ? 11 : 13);
        if (h < 0.05 && Math.hypot(along * 14 - ca - 0.5, p[1] * 14 - cy - 0.5) < 0.17) color = mix(color, [235, 240, 255], 0.35 + h * 10);
        // A faint band of the galaxy.
        const band = Math.exp(-Math.pow((p[1] - 3.4 - Math.sin(along * 0.4) * 0.8) / 0.7, 2));
        color = mix(color, hex('#3b3f63'), band * 0.6 * fbm(along * 1.5, p[1] * 1.5, 3));
      }
      for (const pn of room.panels) {
        if (pn.axis !== axis || Math.abs(pn.at - at) > 1e-6) continue;
        if (along >= pn.a0 && along <= pn.a1 && p[1] >= pn.y0 && p[1] <= pn.y1) {
          // Seen from inside the room: s runs left to right.
          const flip = (axis === 'x' && n[0] > 0) || (axis === 'z' && n[2] < 0);
          const s = (along - pn.a0) / (pn.a1 - pn.a0);
          color = panelColor(pn, flip ? 1 - s : s, (p[1] - pn.y0) / (pn.y1 - pn.y0));
        }
      }
    }
    best = { t, n, color };
  }
  // Plinths and spheres.
  for (const b of room.boxes) {
    const bt = rayBox(o, d, b);
    if (bt && bt.t < best.t) best = { t: bt.t, n: bt.n, color: b.color };
  }
  for (const b of room.balls) {
    const oc: V = [o[0] - b.c[0], o[1] - b.c[1], o[2] - b.c[2]];
    const bb = oc[0] * d[0] + oc[1] * d[1] + oc[2] * d[2];
    const cc = oc[0] * oc[0] + oc[1] * oc[1] + oc[2] * oc[2] - b.r * b.r;
    const disc = bb * bb - cc;
    if (disc <= 0) continue;
    const bt = -bb - Math.sqrt(disc);
    if (bt <= 1e-4 || bt >= best.t) continue;
    const hp: V = [o[0] + d[0] * bt, o[1] + d[1] * bt, o[2] + d[2] * bt];
    const n: V = [(hp[0] - b.c[0]) / b.r, (hp[1] - b.c[1]) / b.r, (hp[2] - b.c[2]) / b.r];
    const light = norm([room.cx - hp[0], room.h - 0.4 - hp[1], room.cz - hp[2]]);
    const sunLit = room.dark ? norm([0 - hp[0], 3.6 - hp[1], -15.5 - hp[2]]) : light;
    best = { t: bt, n, color: ballColor(b, n, d, sunLit, hp), emit: true };
  }
  const hp: V = [o[0] + d[0] * best.t, o[1] + d[1] * best.t, o[2] + d[2] * best.t];
  if (best.emit) return best.color;
  return shade(room, best, hp);
}

function norm(v: V): V {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function rayBox(o: V, d: V, b: Box): { t: number; n: V } | null {
  let tmin = -Infinity, tmax = Infinity;
  let n: V = [0, 0, 0];
  const lo = [b.x0, 0, b.z0], hi = [b.x1, b.h, b.z1];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      if (o[i] < lo[i] || o[i] > hi[i]) return null;
      continue;
    }
    let t1 = (lo[i] - o[i]) / d[i], t2 = (hi[i] - o[i]) / d[i];
    let s = -1;
    if (t1 > t2) {
      [t1, t2] = [t2, t1];
      s = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      n = [0, 0, 0];
      n[i] = s;
    }
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  return tmin > 1e-4 ? { t: tmin, n } : null;
}

/** Light from the middle of the ceiling, softly darker in corners and under the plinths. */
function shade(room: Room, hit: Hit, p: V): RGB {
  const L: V = [room.cx - p[0], room.h - 0.4 - p[1], room.cz - p[2]];
  const dist = Math.hypot(L[0], L[1], L[2]);
  const ndl = Math.max(0, (hit.n[0] * L[0] + hit.n[1] * L[1] + hit.n[2] * L[2]) / dist);
  const fall = Math.min(1, 14 / (dist * dist + 6));
  let k = (room.dark ? 0.75 : 0.5) + (room.dark ? 0.25 : 0.62) * ndl * fall;
  // Corners and edges.
  const dx = Math.min(p[0] - (room.cx - room.hx), room.cx + room.hx - p[0]);
  const dz = Math.min(p[2] - (room.cz - room.hz), room.cz + room.hz - p[2]);
  const dy = Math.min(p[1], room.h - p[1]);
  let e: number;
  if (hit.n[1] !== 0) e = Math.min(dx, dz);
  else if (hit.n[0] !== 0) e = Math.min(dz, dy);
  else e = Math.min(dx, dy);
  k *= 1 - 0.28 * Math.exp(-e / 0.4);
  if (hit.n[1] === 1) {
    for (const b of room.boxes) {
      const ox = Math.max(b.x0 - p[0], 0, p[0] - b.x1), oz = Math.max(b.z0 - p[2], 0, p[2] - b.z1);
      k *= 1 - 0.4 * Math.exp(-Math.hypot(ox, oz) / 0.18);
    }
    for (const b of room.balls) k *= 1 - (room.dark ? 0.2 : 0.35) * Math.exp(-Math.hypot(p[0] - b.c[0], p[2] - b.c[2]) / (b.r * 1.2)) * (b.c[1] < 2 ? 1 : 0.4);
  }
  return scale(hit.color, k);
}

/** The panorama seen from (x, eye, z): w × w/2 RGBA. */
export function render(world: { rooms: Room[]; doors: Door[] }, at: [number, number], w = 2048, eye = 1.6): Uint8Array {
  const h = w / 2;
  const out = new Uint8Array(w * h * 4);
  const o: V = [at[0], eye, at[1]];
  // 2 × 2 samples a pixel.
  const ss = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let r = 0, g = 0, b = 0;
      for (const [sx, sy] of ss) {
        const pan = (((i + sx) / w) - 0.5) * 2 * Math.PI, tilt = (0.5 - (j + sy) / h) * Math.PI;
        const d: V = [-Math.cos(pan) * Math.cos(tilt), Math.sin(tilt), -Math.sin(pan) * Math.cos(tilt)];
        const c = trace(world.rooms, world.doors, o, d);
        r += c[0];
        g += c[1];
        b += c[2];
      }
      const k = (j * w + i) * 4;
      out[k] = Math.min(255, r / 4);
      out[k + 1] = Math.min(255, g / 4);
      out[k + 2] = Math.min(255, b / 4);
      out[k + 3] = 255;
    }
  }
  return out;
}

/** Pan and tilt (degrees) from the eye at `at` to a point. */
export function aim(at: [number, number], p: V, eye = 1.6): [number, number] {
  const d = norm([p[0] - at[0], p[1] - eye, p[2] - at[1]]);
  const pan = (Math.atan2(-d[2], -d[0]) * 180) / Math.PI;
  const tilt = (Math.asin(d[1]) * 180) / Math.PI;
  return [Math.round(pan * 10) / 10, Math.round(tilt * 10) / 10];
}

/** The floor plan: rooms, doorways and plinths, top-down (−z up), as w × h RGBA; and where a point lands (0–1). */
export function plan(world: { rooms: Room[]; doors: Door[] }, w = 900): { rgba: Uint8Array; w: number; h: number; at: (x: number, z: number) => [number, number] } {
  const xs = world.rooms.flatMap((r) => [r.cx - r.hx, r.cx + r.hx]), zs = world.rooms.flatMap((r) => [r.cz - r.hz, r.cz + r.hz]);
  const minX = Math.min(...xs) - 1, maxX = Math.max(...xs) + 1, minZ = Math.min(...zs) - 1, maxZ = Math.max(...zs) + 1;
  const k = w / (maxX - minX);
  const h = Math.round((maxZ - minZ) * k);
  const out = new Uint8Array(w * h * 4);
  const bg = hex('#0d1117'), wallC = hex('#c9d1d9'), floorC = hex('#21262d'), plinth = hex('#6e7681'), door = hex('#58a6ff');
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = minX + (i + 0.5) / k, z = minZ + (j + 0.5) / k;
      let c = bg;
      const room = roomAt(world.rooms, x, z);
      if (room) {
        c = floorC;
        const e = Math.min(x - (room.cx - room.hx), room.cx + room.hx - x, z - (room.cz - room.hz), room.cz + room.hz - z);
        if (e < 0.18) c = wallC;
        for (const dr of world.doors) {
          const at = dr.axis === 'x' ? x : z, along = dr.axis === 'x' ? z : x;
          if (Math.abs(at - dr.at) < 0.25 && along > dr.a0 && along < dr.a1) c = door;
        }
        for (const b of room.boxes) if (x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1) c = plinth;
        for (const b of room.balls) if (Math.hypot(x - b.c[0], z - b.c[2]) < b.r) c = b.look === 'sun' ? hex('#d29922') : plinth;
      }
      const q = (j * w + i) * 4;
      out[q] = c[0];
      out[q + 1] = c[1];
      out[q + 2] = c[2];
      out[q + 3] = 255;
    }
  }
  return { rgba: out, w, h, at: (x, z) => [Math.round(((x - minX) / (maxX - minX)) * 1000) / 1000, Math.round(((z - minZ) / (maxZ - minZ)) * 1000) / 1000] };
}
