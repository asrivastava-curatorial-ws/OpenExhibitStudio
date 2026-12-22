// Plane frames and small vector helpers shared by the kernel and the editor.

export type V3 = [number, number, number];

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** A plane's frame: origin, its x and y directions and its normal. Sketch point (u, v) is o + u·x + v·y. */
export interface Frame { o: V3; x: V3; y: V3; n: V3 }

export const STD_FRAMES: Record<'XY' | 'XZ' | 'YZ', Frame> = {
  XY: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  XZ: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
  YZ: { o: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] },
};

export const toWorld = (f: Frame, u: number, v: number, w = 0): V3 => add(add(add(f.o, mul(f.x, u)), mul(f.y, v)), mul(f.n, w));
export function toLocal(f: Frame, p: V3): [number, number, number] {
  const d = sub(p, f.o);
  return [dot(d, f.x), dot(d, f.y), dot(d, f.n)];
}
export const offsetFrame = (f: Frame, d: number): Frame => ({ ...f, o: add(f.o, mul(f.n, d)) });

/** A frame on a flat face: its normal, x along the world's X (or Y) as seen on it, origin where the world's
 *  origin falls on it (so sketches stay put when the face changes size). */
export function faceFrame(center: V3, normal: V3): Frame {
  const n = norm(normal);
  let x: V3 = Math.abs(n[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  x = norm(sub(x, mul(n, dot(x, n))));
  const y = cross(n, x);
  const o = sub([0, 0, 0], mul(n, dot(sub([0, 0, 0], center), n)));
  return { o, x, y, n };
}
