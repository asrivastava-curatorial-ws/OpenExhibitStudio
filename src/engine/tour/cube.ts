// Six cube faces (front, right, back, left, up, down: each square, seen from inside) to one equirectangular
// panorama, so tours made from cube faces play like any other: pan 0 is the front face's middle.

export type Face = 'front' | 'right' | 'back' | 'left' | 'up' | 'down';
export const FACES: Face[] = ['front', 'right', 'back', 'left', 'up', 'down'];

type V = [number, number, number];
/** Each face's forward, right and up directions (pan 0 looks along −x, pan 90 along −z, tilt + up). */
const AXES: Record<Face, [V, V, V]> = {
  front: [[-1, 0, 0], [0, 0, -1], [0, 1, 0]],
  right: [[0, 0, -1], [1, 0, 0], [0, 1, 0]],
  back: [[1, 0, 0], [0, 0, 1], [0, 1, 0]],
  left: [[0, 0, 1], [-1, 0, 0], [0, 1, 0]],
  up: [[0, 1, 0], [0, 0, -1], [1, 0, 0]],
  down: [[0, -1, 0], [0, 0, -1], [-1, 0, 0]],
};

/** Which face a file is, from its name (f/front/pz…, as cube tools name them); null when unclear. */
export function faceOf(name: string): Face | null {
  const n = name.toLowerCase().replace(/\.[a-z0-9]+$/, '');
  const tests: [Face, RegExp][] = [
    ['front', /(^|[^a-z])(front|f|0)$/], ['right', /(^|[^a-z])(right|r|1)$/], ['back', /(^|[^a-z])(back|b|2)$/],
    ['left', /(^|[^a-z])(left|l|3)$/], ['up', /(^|[^a-z])(up|top|u|t|4)$/], ['down', /(^|[^a-z])(down|bottom|d|5)$/],
  ];
  for (const [f, re] of tests) if (re.test(n)) return f;
  return null;
}

export interface FacePixels {
  data: Uint8ClampedArray;
  size: number;
}

/** The panorama (RGBA, w × w/2) from the faces' pixels (RGBA, each size × size). */
export function cubeToEquirect(faces: Record<Face, FacePixels>, w: number): Uint8ClampedArray {
  const h = w / 2;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) {
    const tilt = (0.5 - (j + 0.5) / h) * Math.PI;
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    for (let i = 0; i < w; i++) {
      const pan = ((i + 0.5) / w - 0.5) * 2 * Math.PI;
      const d: V = [-Math.cos(pan) * ct, st, -Math.sin(pan) * ct];
      let best: Face = 'front', bd = -2;
      for (const f of FACES) {
        const F = AXES[f][0];
        const k = d[0] * F[0] + d[1] * F[1] + d[2] * F[2];
        if (k > bd) {
          bd = k;
          best = f;
        }
      }
      const [F, R, U] = AXES[best];
      void F;
      const s = (d[0] * R[0] + d[1] * R[1] + d[2] * R[2]) / bd, t = (d[0] * U[0] + d[1] * U[1] + d[2] * U[2]) / bd;
      const face = faces[best];
      const n = face.size;
      const x = Math.max(0, Math.min(n - 1.001, ((s + 1) / 2) * n - 0.5)), y = Math.max(0, Math.min(n - 1.001, ((1 - t) / 2) * n - 0.5));
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      const o = (j * w + i) * 4;
      for (let c = 0; c < 3; c++) {
        const p = (yy: number, xx: number) => face.data[(yy * n + xx) * 4 + c];
        const top = p(y0, x0) + (p(y0, x0 + 1) - p(y0, x0)) * fx;
        const bot = p(y0 + 1, x0) + (p(y0 + 1, x0 + 1) - p(y0 + 1, x0)) * fx;
        out[o + c] = top + (bot - top) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}
