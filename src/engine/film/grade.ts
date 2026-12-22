// Colour grading on the GPU: a clip's grade (a tree of corrector nodes joined by parallel and layer
// mixers) worked out on its picture. Grades work on the picture's own code values (the numbers in
// the file, as a Rec. 709 timeline holds them), so wheels and curves behave as colourists expect:
// the picture comes in linear, is encoded, graded node by node, and decoded again.
//
// A corrector node: primaries (offset, lift, gamma, gain, contrast round a pivot, saturation, hue,
// temperature and tint, colour boost, shadows and highlights), custom and HSL curves, a LUT, a
// matte from a qualifier and power windows (or a key from another node, inverted for "outside"
// nodes) that limits where it works, blur or sharpening, and sizing. Every node's output keeps its
// matte in alpha, for mixers and keys.

import * as THREE from 'three';
import type { CurvePoint, Curves, Grade, GradeNode, Primaries, PowerWindow } from '../../shared/film';
import { defaultPrimaries, gradeOrder } from '../../shared/film';
import { PRELUDE, QUAD_VERT, pass, TargetPool } from '../live/gl';

// ---------------------------------------------------------------- curves

/** Samples a curve through points (x 0..1) with monotone cubic interpolation: `n` values. */
export function sampleCurve(points: CurvePoint[], n = 1024, periodic = false, rest = NaN): Float32Array {
  const out = new Float32Array(n);
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  if (!pts.length) {
    out.fill(Number.isNaN(rest) ? 0 : rest);
    if (Number.isNaN(rest)) for (let i = 0; i < n; i++) out[i] = i / (n - 1);
    return out;
  }
  // Periodic curves (hue) wrap: copies of the points one turn either side.
  const p = periodic ? [...pts.map(([x, y]) => [x - 1, y] as CurvePoint), ...pts, ...pts.map(([x, y]) => [x + 1, y] as CurvePoint)] : pts;
  const m = p.length;
  const d: number[] = [];
  for (let i = 0; i < m - 1; i++) d.push((p[i + 1][1] - p[i][1]) / Math.max(1e-9, p[i + 1][0] - p[i][0]));
  const t: number[] = new Array(m).fill(0);
  for (let i = 0; i < m; i++) {
    if (i === 0) t[i] = d[0] ?? 0;
    else if (i === m - 1) t[i] = d[m - 2] ?? 0;
    else t[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  }
  // Fritsch–Carlson: keep it monotone where the points are.
  for (let i = 0; i < m - 1; i++) {
    if (Math.abs(d[i]) < 1e-12) {
      t[i] = t[i + 1] = 0;
      continue;
    }
    const a = t[i] / d[i], b = t[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      t[i] = k * a * d[i];
      t[i + 1] = k * b * d[i];
    }
  }
  let seg = 0;
  for (let k = 0; k < n; k++) {
    const x = k / (n - 1);
    if (x <= p[0][0]) {
      out[k] = p[0][1];
      continue;
    }
    if (x >= p[m - 1][0]) {
      out[k] = p[m - 1][1];
      continue;
    }
    while (seg < m - 2 && x > p[seg + 1][0]) seg++;
    const x0 = p[seg][0], x1 = p[seg + 1][0], h = x1 - x0;
    const u = (x - x0) / h;
    const h00 = 2 * u * u * u - 3 * u * u + 1, h10 = u * u * u - 2 * u * u + u, h01 = -2 * u * u * u + 3 * u * u, h11 = u * u * u - u * u;
    out[k] = h00 * p[seg][1] + h10 * h * t[seg] + h01 * p[seg + 1][1] + h11 * h * t[seg + 1];
  }
  return out;
}

function curvesTexture(c: Curves | undefined, existing?: THREE.DataTexture): THREE.DataTexture {
  const n = 1024;
  const y = sampleCurve(c?.y ?? [[0, 0], [1, 1]], n);
  const ch = [c?.r, c?.g, c?.b].map((pts) => sampleCurve(pts ?? [[0, 0], [1, 1]], n));
  const k = (c?.intensity ?? 100) / 100;
  const data = new Float32Array(n * 4);
  const at = (arr: Float32Array, v: number) => {
    const f = Math.min(n - 1, Math.max(0, v * (n - 1)));
    const i = Math.floor(f), j = Math.min(n - 1, i + 1);
    return arr[i] + (arr[j] - arr[i]) * (f - i);
  };
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    const yy = x + (y[i] - x) * k;
    for (let c2 = 0; c2 < 3; c2++) data[i * 4 + c2] = at(ch[c2], yy);
    data[i * 4 + 3] = 1;
  }
  const t = existing ?? new THREE.DataTexture(data, n, 1, THREE.RGBAFormat, THREE.FloatType);
  if (existing) (t.image.data as Float32Array).set(data);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

const HSL_ROWS: (keyof Curves)[] = ['hueHue', 'hueSat', 'hueLum', 'lumSat', 'satSat', 'satLum'];

function hslTexture(c: Curves | undefined, existing?: THREE.DataTexture): THREE.DataTexture {
  const n = 256;
  const data = new Float32Array(n * HSL_ROWS.length * 4);
  HSL_ROWS.forEach((row, r) => {
    const pts = (c?.[row] as CurvePoint[] | undefined) ?? [];
    const s = sampleCurve(pts, n, row.startsWith('hue'), 0.5);
    for (let i = 0; i < n; i++) {
      data[(r * n + i) * 4] = s[i];
      data[(r * n + i) * 4 + 3] = 1;
    }
  });
  const t = existing ?? new THREE.DataTexture(data, n, HSL_ROWS.length, THREE.RGBAFormat, THREE.FloatType);
  if (existing) (t.image.data as Float32Array).set(data);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------- LUTs

export interface Lut {
  size: number;
  /** RGB triples, red fastest. */
  data: Float32Array;
  min: [number, number, number];
  max: [number, number, number];
}

/** Reads a .cube file (3D). */
export function parseCube(text: string): Lut {
  let size = 0;
  const min: [number, number, number] = [0, 0, 0], max: [number, number, number] = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if (key === 'LUT_3D_SIZE') size = Number(parts[1]);
    else if (key === 'DOMAIN_MIN') parts.slice(1, 4).forEach((v, i) => (min[i] = Number(v)));
    else if (key === 'DOMAIN_MAX') parts.slice(1, 4).forEach((v, i) => (max[i] = Number(v)));
    else if (key === 'LUT_1D_SIZE') throw new Error('1D LUTs are not supported: use a 3D .cube');
    else if (/^[-+0-9.eE]+$/.test(parts[0]) && parts.length >= 3) values.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
  }
  if (size < 2 || values.length !== size * size * size * 3) throw new Error(`not a 3D LUT (size ${size}, ${values.length / 3} entries)`);
  return { size, data: new Float32Array(values), min, max };
}

/** A LUT from a colour function (code values in, code values out). */
export function makeLut(fn: (r: number, g: number, b: number) => [number, number, number], size = 33): Lut {
  const data = new Float32Array(size * size * size * 3);
  let i = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    const o = fn(r / (size - 1), g / (size - 1), b / (size - 1));
    data[i++] = o[0];
    data[i++] = o[1];
    data[i++] = o[2];
  }
  return { size, data, min: [0, 0, 0], max: [1, 1, 1] };
}

const lumaOf = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Log encodings (published curves) to a Rec. 709 picture, for camera footage. */
function fromLog(decode: (v: number) => number): (r: number, g: number, b: number) => [number, number, number] {
  // Scene-linear to display: a gentle filmic curve with Rec. 709 encoding.
  const tone = (x: number) => {
    const y = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
    const c = clamp01(y);
    return c < 0.018 ? c * 4.5 : 1.099 * Math.pow(c, 0.45) - 0.099;
  };
  return (r, g, b) => [tone(decode(r) * 0.8), tone(decode(g) * 0.8), tone(decode(b) * 0.8)];
}

/** Built-in LUTs (looks and camera log conversions), by name. */
export const BUILTIN_LUTS: Record<string, { name: string; group: string; fn: (r: number, g: number, b: number) => [number, number, number] }> = {
  'warm': { name: 'Warm', group: 'Looks', fn: (r, g, b) => [clamp01(r * 1.06 + 0.01), clamp01(g * 1.01), clamp01(b * 0.9)] },
  'cool': { name: 'Cool', group: 'Looks', fn: (r, g, b) => [clamp01(r * 0.92), clamp01(g * 1.0), clamp01(b * 1.08 + 0.01)] },
  'teal-orange': { name: 'Teal and orange', group: 'Looks', fn: (r, g, b) => {
    const y = lumaOf(r, g, b);
    const k = smooth(0.15, 0.85, y);
    const tr = 0.0 + 0.12 * k - 0.06 * (1 - k), tb = -0.1 * k + 0.08 * (1 - k);
    return [clamp01(r + tr), clamp01(g + 0.01 * (1 - k)), clamp01(b + tb)];
  } },
  'bleach': { name: 'Bleach bypass', group: 'Looks', fn: (r, g, b) => {
    const y = lumaOf(r, g, b);
    const ov = (a: number, l: number) => (l < 0.5 ? 2 * a * l : 1 - 2 * (1 - a) * (1 - l));
    return [clamp01(0.5 * r + 0.5 * ov(r, y)), clamp01(0.5 * g + 0.5 * ov(g, y)), clamp01(0.5 * b + 0.5 * ov(b, y))].map((v, i) => clamp01(y + (v - y) * 0.6)) as [number, number, number];
  } },
  'film': { name: 'Film print', group: 'Looks', fn: (r, g, b) => {
    const s = (x: number) => clamp01(0.03 + 0.94 * (x * x * (3 - 2 * x)) * 0.92 + x * 0.06);
    return [s(r * 0.98 + 0.01), s(g), s(b * 0.95 + 0.02)];
  } },
  'mono': { name: 'Black and white', group: 'Looks', fn: (r, g, b) => {
    const y = lumaOf(r, g, b);
    return [y, y, y];
  } },
  'sepia': { name: 'Sepia', group: 'Looks', fn: (r, g, b) => {
    const y = lumaOf(r, g, b);
    return [clamp01(y * 1.07 + 0.03), clamp01(y * 0.95 + 0.01), clamp01(y * 0.78)];
  } },
  'night': { name: 'Day for night', group: 'Looks', fn: (r, g, b) => {
    const y = lumaOf(r, g, b);
    return [clamp01(y * 0.25 + r * 0.05), clamp01(y * 0.33 + g * 0.05), clamp01(y * 0.55 + b * 0.1)];
  } },
  'faded': { name: 'Faded', group: 'Looks', fn: (r, g, b) => [r, g, b].map((v) => clamp01(0.08 + v * 0.84)) as [number, number, number] },
  'punch': { name: 'Punchy', group: 'Looks', fn: (r, g, b) => {
    const y = lumaOf(r, g, b);
    const c = (v: number) => clamp01((v - 0.45) * 1.18 + 0.45);
    return [c(y + (r - y) * 1.25), c(y + (g - y) * 1.25), c(y + (b - y) * 1.25)];
  } },
  'slog3': { name: 'S-Log3 to Rec. 709', group: 'Camera log', fn: fromLog((v) => (v >= 171.2102946929 / 1023 ? Math.pow(10, (v * 1023 - 420) / 261.5) * (0.18 + 0.01) - 0.01 : ((v * 1023 - 95) * 0.01125) / (171.2102946929 - 95))) },
  'logc3': { name: 'LogC3 (EI 800) to Rec. 709', group: 'Camera log', fn: fromLog((v) => (v > 0.1496582 ? (Math.pow(10, (v - 0.385537) / 0.2471896) - 0.052272) / 5.555556 : (v - 0.092809) / 5.367655)) },
  'vlog': { name: 'V-Log to Rec. 709', group: 'Camera log', fn: fromLog((v) => (v < 0.181 ? (v - 0.125) / 5.6 : Math.pow(10, (v - 0.598206) / 0.241514) - 0.00873)) },
  'clog3': { name: 'C-Log3 to Rec. 709', group: 'Camera log', fn: fromLog((v) => (v < 0.097465473 ? -(Math.pow(10, (0.12783901 - v) / 0.36726845) - 1) / 14.98325 : v <= 0.15277891 ? (v - 0.12512219) / 1.9754798 : (Math.pow(10, (v - 0.12240537) / 0.36726845) - 1) / 14.98325)) },
  'hlg': { name: 'HLG to Rec. 709', group: 'HDR', fn: fromLog((v) => {
    const a = 0.17883277, b = 0.28466892, c = 0.55991073;
    return (v <= 0.5 ? (v * v) / 3 : (Math.exp((v - c) / a) + b) / 12) * 4;
  }) },
  'pq': { name: 'PQ (ST 2084) to Rec. 709', group: 'HDR', fn: fromLog((v) => {
    const m1 = 0.1593017578125, m2 = 78.84375, c1 = 0.8359375, c2 = 18.8515625, c3 = 18.6875;
    const p = Math.pow(Math.max(v, 0), 1 / m2);
    return Math.pow(Math.max(p - c1, 0) / (c2 - c3 * p), 1 / m1) * 100;
  }) },
};

function lutTexture(l: Lut): THREE.Data3DTexture {
  const n = l.size;
  const half = new Uint16Array(n * n * n * 4);
  for (let i = 0; i < n * n * n; i++) {
    half[i * 4] = THREE.DataUtils.toHalfFloat(l.data[i * 3]);
    half[i * 4 + 1] = THREE.DataUtils.toHalfFloat(l.data[i * 3 + 1]);
    half[i * 4 + 2] = THREE.DataUtils.toHalfFloat(l.data[i * 3 + 2]);
    half[i * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
  }
  const t = new THREE.Data3DTexture(half, n, n, n);
  t.format = THREE.RGBAFormat;
  t.type = THREE.HalfFloatType;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapR = t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

/** LUTs in use: built-in ones by name, files by asset id (read by `load`). */
export class LutLibrary {
  private cache = new Map<string, { tex: THREE.Data3DTexture; lut: Lut } | 'loading' | 'failed'>();
  constructor(private load: (asset: string) => Promise<string>) {}

  get(id: string): { tex: THREE.Data3DTexture; lut: Lut } | null {
    const c = this.cache.get(id);
    if (c && c !== 'loading' && c !== 'failed') return c;
    if (c) return null;
    if (id.startsWith('builtin:')) {
      const b = BUILTIN_LUTS[id.slice(8)];
      if (!b) return null;
      const lut = makeLut(b.fn);
      const v = { tex: lutTexture(lut), lut };
      this.cache.set(id, v);
      return v;
    }
    this.cache.set(id, 'loading');
    this.load(id).then((text) => {
      const lut = parseCube(text);
      this.cache.set(id, { tex: lutTexture(lut), lut });
    }).catch(() => this.cache.set(id, 'failed'));
    return null;
  }

  /** True when every LUT of a grade is ready (renders wait for them). */
  ready(g: Grade | undefined): boolean {
    for (const n of g?.nodes ?? []) {
      if (!n.lut) continue;
      const c = this.cache.get(n.lut);
      if (c === 'failed') continue;
      if (!c || c === 'loading') {
        this.get(n.lut);
        return false;
      }
    }
    return true;
  }

  dispose() {
    for (const c of this.cache.values()) if (c !== 'loading' && c !== 'failed') c.tex.dispose();
    this.cache.clear();
  }
}

// ---------------------------------------------------------------- shaders

const MAX_WINDOWS = 8;
const MAX_POLY = 32;

const ENCODE = /* glsl */ `
vec3 enc(vec3 c){ return mix(c*12.92, 1.055*pow(max(c,0.0), vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); }
vec3 dec(vec3 c){ return mix(c/12.92, pow(max((c + 0.055)/1.055, 0.0), vec3(2.4)), step(0.04045, c)); }`;

const codeMat = (decode: boolean) => new THREE.ShaderMaterial({
  uniforms: { src: { value: null }, flip: { value: 0 } },
  vertexShader: QUAD_VERT,
  fragmentShader: `precision highp float; varying vec2 vUv; uniform sampler2D src; uniform float flip; ${ENCODE}
void main(){ vec4 c = texture2D(src, vec2(vUv.x, flip > 0.5 ? 1.0 - vUv.y : vUv.y)); gl_FragColor = vec4(${decode ? 'dec(c.rgb)' : 'enc(c.rgb)'}, c.a); }`,
  depthTest: false, depthWrite: false, toneMapped: false,
});

const CORRECTOR = /* glsl */ `${PRELUDE}
uniform sampler2D tIn; uniform sampler2D tKey; uniform float hasKey; uniform float keyInvert;
uniform sampler2D tMatte; uniform float hasMatte;
uniform vec4 lift; uniform vec4 gamma; uniform vec4 gain; uniform vec4 offs;
uniform float contrast; uniform float pivot; uniform float sat; uniform float hue; uniform float temp; uniform float tint;
uniform float boost; uniform float shadows; uniform float highlights; uniform float lumMix;
uniform sampler2D tCurves; uniform float curvesOn; uniform sampler2D tHsl; uniform float hslOn;
uniform float qualOn; uniform float qualInvert; uniform int qualMode; uniform vec3 qH; uniform vec3 qS; uniform vec3 qL;
uniform vec3 qR; uniform vec3 qG; uniform vec3 qB; uniform float qCleanB; uniform float qCleanW;
uniform int nWin; uniform vec4 winA[${MAX_WINDOWS}]; uniform vec4 winB[${MAX_WINDOWS}]; uniform vec4 winC[${MAX_WINDOWS}];
uniform vec2 poly[${MAX_POLY}];
uniform float lutOn; uniform highp sampler3D tLut; uniform float lutSize; uniform vec3 lutMin; uniform vec3 lutMax;
uniform vec2 res; uniform vec4 sizing; uniform float keyGain; uniform float keyOffset; uniform float matteOnly;

float band(float v, vec3 r) { // low, high, softness
  float lo = smoothstep(r.x - r.z, r.x + 1e-5, v);
  float hi = 1.0 - smoothstep(r.y - 1e-5, r.y + r.z, v);
  return lo * hi;
}
float hueBand(float h, vec3 q) { // centre, width, softness (fractions of the circle)
  float d = abs(fract(h - q.x + 0.5) - 0.5);
  return 1.0 - smoothstep(q.y * 0.5, q.y * 0.5 + q.z + 1e-5, d);
}
vec3 rgb2hsl(vec3 c) {
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  float l = (mx + mn) * 0.5, d = mx - mn;
  if (d < 1e-6) return vec3(0.0, 0.0, l);
  float s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
  float h = mx == c.r ? (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0) : mx == c.g ? (c.b - c.r) / d + 2.0 : (c.r - c.g) / d + 4.0;
  return vec3(h / 6.0, s, l);
}
vec3 hsl2rgb(vec3 c) {
  vec3 rgb = clamp(abs(mod(c.x * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return c.z + c.y * (rgb - 0.5) * (1.0 - abs(2.0 * c.z - 1.0));
}
float curveRow(float row, float x) { return texture2D(tHsl, vec2(clamp(x, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, (row + 0.5) / 6.0)).r; }
float lumaY(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

float windowMatte(vec2 p) {
  if (nWin == 0) return -1.0;
  float m = 0.0;
  for (int i = 0; i < ${MAX_WINDOWS}; i++) {
    if (i >= nWin) break;
    vec4 a = winA[i]; vec4 b = winB[i]; vec4 c = winC[i];
    int shape = int(a.x + 0.5);
    vec2 centre = vec2(a.y, a.z);
    vec2 q = rot2((p - centre) * vec2(res.x / res.y, 1.0), -b.y);
    float w = max(a.w * res.x / res.y, 1e-4), h = max(b.x, 1e-4);
    float softIn = b.z, softOut = b.w;
    float d; // signed distance-like: negative inside
    if (shape == 0) { d = (length(q / vec2(w, h) * 2.0) - 1.0) * min(w, h) * 0.5; }
    else if (shape == 1) { vec2 e = abs(q) - vec2(w, h) * 0.5; d = length(max(e, 0.0)) + min(max(e.x, e.y), 0.0); }
    else if (shape == 3) { d = -q.y; softIn = softIn + softOut; softOut = 0.0; }
    else {
      int first = int(c.y + 0.5), count = int(c.z + 0.5);
      bool inside = false; float best = 1e9;
      vec2 pp = p * vec2(res.x / res.y, 1.0);
      for (int k = 0; k < ${MAX_POLY}; k++) {
        if (k >= count) break;
        int j = k == 0 ? count - 1 : k - 1;
        vec2 vi = poly[first + k] * vec2(res.x / res.y, 1.0), vj = poly[first + j] * vec2(res.x / res.y, 1.0);
        if (((vi.y > pp.y) != (vj.y > pp.y)) && (pp.x < (vj.x - vi.x) * (pp.y - vi.y) / (vj.y - vi.y + 1e-9) + vi.x)) inside = !inside;
        vec2 e = vj - vi; float t = clamp(dot(pp - vi, e) / max(dot(e, e), 1e-9), 0.0, 1.0);
        best = min(best, length(pp - vi - e * t));
      }
      d = inside ? -best : best;
    }
    float v = 1.0 - smoothstep(-softIn - 1e-5, softOut + 1e-5, d);
    if (c.x > 0.5) v = 1.0 - v;
    m = max(m, v);
  }
  return m;
}

float qualMatte(vec3 c) {
  float m;
  if (qualMode == 1) m = band(c.r, qR) * band(c.g, qG) * band(c.b, qB);
  else if (qualMode == 2) m = band(lumaY(c), qL);
  else { vec3 h = rgb2hsl(clamp(c, 0.0, 1.0)); m = hueBand(h.x, qH) * band(h.y, qS) * band(h.z, qL); }
  m = clamp((m - qCleanB) / max(qCleanW - qCleanB, 1e-4), 0.0, 1.0);
  return qualInvert > 0.5 ? 1.0 - m : m;
}

vec3 primaries(vec3 c) {
  c += offs.rgb + offs.a;
  vec3 g = gain.rgb * gain.a;
  vec3 l = lift.rgb + lift.a;
  vec3 gm = gamma.rgb + gamma.a;
  c = c * g;
  c = c + l * (1.0 - c);
  c = sign(c) * pow(abs(c), 1.0 / max(1.0 + gm, 0.05));
  c = (c - pivot) * contrast + pivot;
  // Temperature (warm +) and tint (magenta +).
  c *= vec3(1.0 + temp * 0.1, 1.0 - tint * 0.08, 1.0 - temp * 0.1);
  float y = lumaY(c);
  c += shadows * 0.25 * (1.0 - smoothstep(0.0, 0.5, y)) + highlights * 0.25 * smoothstep(0.5, 1.0, y);
  // Saturation keeps luminance; hue turns the colour round the grey axis.
  y = lumaY(c);
  vec3 ch = c - y;
  float ang = radians(hue);
  vec3 k = normalize(vec3(1.0));
  ch = ch * cos(ang) + cross(k, ch) * sin(ang) + k * dot(k, ch) * (1.0 - cos(ang));
  float s0 = length(ch);
  float vib = 1.0 + boost * (1.0 - clamp(s0 * 2.0, 0.0, 1.0));
  c = y + ch * sat * vib;
  return c;
}

void main() {
  vec2 p = vUv;
  // Sizing: zoom, pan, turn about the centre.
  if (sizing.x != 1.0 || sizing.y != 0.0 || sizing.z != 0.0 || sizing.w != 0.0) {
    vec2 q = (p - 0.5) * vec2(res.x / res.y, 1.0);
    q = rot2(q, -sizing.w) / max(sizing.x, 1e-3) - vec2(sizing.y, sizing.z) / res.y;
    p = q / vec2(res.x / res.y, 1.0) + 0.5;
  }
  vec4 src = texture2D(tIn, p);
  vec3 c = src.rgb;
  // Where it works: the qualifier (or its precomputed, blurred matte) and the windows, or the key it was given.
  float m = 1.0;
  if (hasMatte > 0.5) m = texture2D(tMatte, vUv).r;
  else if (qualOn > 0.5) m = qualMatte(c);
  float w = windowMatte(vUv);
  if (w >= 0.0) m *= w;
  if (hasKey > 0.5) { float k = texture2D(tKey, vUv).a; m *= keyInvert > 0.5 ? 1.0 - k : k; }
  m = clamp(m * keyGain + keyOffset, 0.0, 1.0);
  if (matteOnly > 0.5) { gl_FragColor = vec4(vec3(m), m); return; }
  vec3 g = primaries(c);
  if (curvesOn > 0.5) {
    vec3 u = clamp(g, 0.0, 1.0) * (1023.0 / 1024.0) + 0.5 / 1024.0;
    vec3 cu = vec3(texture2D(tCurves, vec2(u.r, 0.5)).r, texture2D(tCurves, vec2(u.g, 0.5)).g, texture2D(tCurves, vec2(u.b, 0.5)).b);
    // Outside 0..1 the curves continue straight.
    g = cu + (g - clamp(g, 0.0, 1.0));
  }
  if (hslOn > 0.5) {
    vec3 h = rgb2hsl(clamp(g, 0.0, 1.0));
    float h2 = fract(h.x + (curveRow(0.0, h.x) - 0.5));
    float s2 = h.y * curveRow(1.0, h.x) * 2.0 * curveRow(3.0, h.z) * 2.0 * curveRow(4.0, h.y) * 2.0;
    float l2 = h.z + (curveRow(2.0, h.x) - 0.5) * 0.5 + (curveRow(5.0, h.y) - 0.5) * 0.5;
    vec3 back = hsl2rgb(vec3(h2, clamp(s2, 0.0, 1.0), clamp(l2, 0.0, 1.0)));
    // Values outside 0..1 keep their excess.
    g = back + (g - clamp(g, 0.0, 1.0));
  }
  if (lutOn > 0.5) {
    vec3 u = clamp((g - lutMin) / max(lutMax - lutMin, vec3(1e-4)), 0.0, 1.0);
    u = u * ((lutSize - 1.0) / lutSize) + 0.5 / lutSize;
    g = texture(tLut, u).rgb;
  }
  gl_FragColor = vec4(mix(src.rgb, g, m), m);
}`;

const MIXER = /* glsl */ `precision highp float; varying vec2 vUv;
uniform sampler2D t0; uniform sampler2D t1; uniform sampler2D t2; uniform sampler2D t3; uniform sampler2D t4; uniform sampler2D t5;
uniform sampler2D tBase; uniform int n; uniform int layer;
vec4 at(int i) { if (i == 0) return texture2D(t0, vUv); if (i == 1) return texture2D(t1, vUv); if (i == 2) return texture2D(t2, vUv);
  if (i == 3) return texture2D(t3, vUv); if (i == 4) return texture2D(t4, vUv); return texture2D(t5, vUv); }
void main() {
  vec3 base = texture2D(tBase, vUv).rgb;
  if (layer == 1) {
    vec4 r = at(0);
    vec3 c = r.rgb;
    for (int i = 1; i < 6; i++) { if (i >= n) break; vec4 x = at(i); c = mix(c, x.rgb, x.a); }
    gl_FragColor = vec4(c, 1.0);
    return;
  }
  // Parallel: each node's change from the common input, shared where their keys overlap.
  vec3 sum = vec3(0.0); float keys = 0.0;
  for (int i = 0; i < 6; i++) { if (i >= n) break; vec4 x = at(i); sum += x.rgb - base; keys += x.a; }
  gl_FragColor = vec4(base + sum / max(keys, 1.0), 1.0);
}`;

const BLUR = /* glsl */ `precision highp float; varying vec2 vUv; uniform sampler2D src; uniform vec2 dir; uniform float radius;
void main() {
  if (radius < 0.5) { gl_FragColor = texture2D(src, vUv); return; }
  vec4 acc = vec4(0.0); float wsum = 0.0;
  float sigma = radius / 2.0;
  for (int i = -24; i <= 24; i++) {
    float x = float(i) * radius / 24.0;
    float w = exp(-x * x / (2.0 * sigma * sigma + 1e-4));
    acc += texture2D(src, vUv + dir * x) * w; wsum += w;
  }
  gl_FragColor = acc / wsum;
}`;

const SHARPEN = /* glsl */ `precision highp float; varying vec2 vUv; uniform sampler2D src; uniform sampler2D blurred; uniform float amount; uniform sampler2D tM;
void main() { vec4 a = texture2D(src, vUv); vec4 b = texture2D(blurred, vUv); float m = texture2D(tM, vUv).a;
  gl_FragColor = vec4(mix(a.rgb, a.rgb + (a.rgb - b.rgb) * amount, m), a.a); }`;

const MATTE_MIX = /* glsl */ `precision highp float; varying vec2 vUv; uniform sampler2D a; uniform sampler2D b;
void main() { vec4 x = texture2D(a, vUv); vec4 y = texture2D(b, vUv); gl_FragColor = vec4(mix(x.rgb, y.rgb, y.a), y.a); }`;

function mat(frag: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ uniforms, vertexShader: QUAD_VERT, fragmentShader: frag, depthTest: false, depthWrite: false, toneMapped: false });
}

/** A window's tracked offset at a frame of the clip (between tracked frames: in between). */
export function trackAt(track: { f: number; dx: number; dy: number }[], f: number): [number, number] {
  if (f <= track[0].f) return [track[0].dx, track[0].dy];
  const last = track[track.length - 1];
  if (f >= last.f) return [last.dx, last.dy];
  let i = 0;
  while (i < track.length - 1 && track[i + 1].f <= f) i++;
  const a = track[i], b = track[i + 1];
  const t = (f - a.f) / Math.max(1e-9, b.f - a.f);
  return [a.dx + (b.dx - a.dx) * t, a.dy + (b.dy - a.dy) * t];
}

const v4 = (w: number[] | undefined, d: number) => new THREE.Vector4(w?.[0] ?? d, w?.[1] ?? d, w?.[2] ?? d, w?.[3] ?? d);

interface NodeTex {
  curves?: THREE.DataTexture;
  hsl?: THREE.DataTexture;
  curvesKey: string;
  hslKey: string;
}

/** Works out grades on pictures. One per renderer; textures for curves are kept per node. */
export class GradeRunner {
  private corrector = mat(CORRECTOR, {
    tIn: { value: null }, tKey: { value: null }, hasKey: { value: 0 }, keyInvert: { value: 0 }, tMatte: { value: null }, hasMatte: { value: 0 },
    lift: { value: new THREE.Vector4() }, gamma: { value: new THREE.Vector4() }, gain: { value: new THREE.Vector4(1, 1, 1, 1) }, offs: { value: new THREE.Vector4() },
    contrast: { value: 1 }, pivot: { value: 0.435 }, sat: { value: 1 }, hue: { value: 0 }, temp: { value: 0 }, tint: { value: 0 }, boost: { value: 0 },
    shadows: { value: 0 }, highlights: { value: 0 }, lumMix: { value: 100 },
    tCurves: { value: null }, curvesOn: { value: 0 }, tHsl: { value: null }, hslOn: { value: 0 },
    qualOn: { value: 0 }, qualInvert: { value: 0 }, qualMode: { value: 0 }, qH: { value: new THREE.Vector3() }, qS: { value: new THREE.Vector3() }, qL: { value: new THREE.Vector3() },
    qR: { value: new THREE.Vector3(0, 1, 0.1) }, qG: { value: new THREE.Vector3(0, 1, 0.1) }, qB: { value: new THREE.Vector3(0, 1, 0.1) }, qCleanB: { value: 0 }, qCleanW: { value: 1 },
    nWin: { value: 0 }, winA: { value: Array.from({ length: MAX_WINDOWS }, () => new THREE.Vector4()) }, winB: { value: Array.from({ length: MAX_WINDOWS }, () => new THREE.Vector4()) },
    winC: { value: Array.from({ length: MAX_WINDOWS }, () => new THREE.Vector4()) }, poly: { value: Array.from({ length: MAX_POLY }, () => new THREE.Vector2()) },
    lutOn: { value: 0 }, tLut: { value: null }, lutSize: { value: 2 }, lutMin: { value: new THREE.Vector3() }, lutMax: { value: new THREE.Vector3(1, 1, 1) },
    res: { value: new THREE.Vector2(1, 1) }, sizing: { value: new THREE.Vector4(1, 0, 0, 0) }, keyGain: { value: 1 }, keyOffset: { value: 0 }, matteOnly: { value: 0 },
  });
  private mixer = mat(MIXER, { t0: { value: null }, t1: { value: null }, t2: { value: null }, t3: { value: null }, t4: { value: null }, t5: { value: null }, tBase: { value: null }, n: { value: 0 }, layer: { value: 0 } });
  private blurMat = mat(BLUR, { src: { value: null }, dir: { value: new THREE.Vector2() }, radius: { value: 0 } });
  private sharpenMat = mat(SHARPEN, { src: { value: null }, blurred: { value: null }, amount: { value: 0 }, tM: { value: null } });
  private matteMix = mat(MATTE_MIX, { a: { value: null }, b: { value: null } });
  private passMat = mat('precision highp float; varying vec2 vUv; uniform sampler2D src; void main(){ gl_FragColor = vec4(texture2D(src, vUv).rgb, 1.0); }', { src: { value: null } });
  private toCode = codeMat(false);
  private toLinear = codeMat(true);
  private nodeTex = new Map<string, NodeTex>();
  private white = new THREE.DataTexture(new Float32Array([1, 1, 1, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  private emptyLut = lutTexture(makeLut((r, g, b) => [r, g, b], 2));
  constructor(public luts: LutLibrary) {
    this.white.needsUpdate = true;
  }

  /** Linear picture → code values (top-down sources flipped upright). */
  encode(r: THREE.WebGLRenderer, src: THREE.Texture, flip: boolean, out: THREE.WebGLRenderTarget) {
    this.toCode.uniforms.src.value = src;
    this.toCode.uniforms.flip.value = flip ? 1 : 0;
    pass.run(r, this.toCode, out);
  }

  decode(r: THREE.WebGLRenderer, src: THREE.Texture, out: THREE.WebGLRenderTarget) {
    this.toLinear.uniforms.src.value = src;
    this.toLinear.uniforms.flip.value = 0;
    pass.run(r, this.toLinear, out);
  }

  private textures(n: GradeNode): NodeTex {
    let t = this.nodeTex.get(n.id);
    if (!t) {
      t = { curvesKey: '', hslKey: '' };
      this.nodeTex.set(n.id, t);
    }
    const ck = JSON.stringify([n.curves?.y, n.curves?.r, n.curves?.g, n.curves?.b, n.curves?.intensity]);
    if (ck !== t.curvesKey) {
      t.curves = curvesTexture(n.curves, t.curves);
      t.curvesKey = ck;
    }
    const hk = JSON.stringify(HSL_ROWS.map((k) => n.curves?.[k]));
    if (hk !== t.hslKey) {
      t.hsl = hslTexture(n.curves, t.hsl);
      t.hslKey = hk;
    }
    return t;
  }

  private blur(r: THREE.WebGLRenderer, src: THREE.Texture, radius: number, ratio: number, pool: TargetPool): THREE.WebGLRenderTarget {
    const a = pool.take(), b = pool.take();
    const u = this.blurMat.uniforms;
    u.src.value = src;
    u.radius.value = radius;
    u.dir.value.set((1 / pool.w) * Math.max(0, Math.min(2, 1 + ratio)), 0);
    pass.run(r, this.blurMat, a);
    u.src.value = a.texture;
    u.dir.value.set(0, (1 / pool.h) * Math.max(0, Math.min(2, 1 - ratio)));
    pass.run(r, this.blurMat, b);
    pool.give(a);
    return b;
  }

  private setCorrector(n: GradeNode, input: THREE.Texture, key: THREE.Texture | null, pool: TargetPool, values: (path: string, v: number) => number, rel: number) {
    const u = this.corrector.uniforms;
    const p: Primaries = n.prim ?? defaultPrimaries();
    const val = (path: string, v: number) => values(`${n.id}.${path}`, v);
    const wheel = (name: 'lift' | 'gamma' | 'gain' | 'offset', d: number) => p[name].map((v, i) => val(`prim.${name}.${i}`, v ?? d));
    u.tIn.value = input;
    u.lift.value = v4(wheel('lift', 0), 0);
    u.gamma.value = v4(wheel('gamma', 0), 0);
    u.gain.value = v4(wheel('gain', 1), 1);
    u.offs.value = v4(wheel('offset', 0), 0);
    u.contrast.value = val('prim.contrast', p.contrast);
    u.pivot.value = val('prim.pivot', p.pivot);
    u.sat.value = val('prim.sat', p.sat);
    u.hue.value = val('prim.hue', p.hue);
    u.temp.value = val('prim.temp', p.temp);
    u.tint.value = val('prim.tint', p.tint);
    u.boost.value = val('prim.boost', p.boost);
    u.shadows.value = val('prim.shadows', p.shadows);
    u.highlights.value = val('prim.highlights', p.highlights);
    const tx = this.textures(n);
    u.tCurves.value = tx.curves;
    u.curvesOn.value = n.curves ? 1 : 0;
    u.tHsl.value = tx.hsl;
    u.hslOn.value = n.curves && HSL_ROWS.some((k) => (n.curves![k] as CurvePoint[] | undefined)?.length) ? 1 : 0;
    const q = n.qual;
    u.qualOn.value = q?.on ? 1 : 0;
    if (q?.on) {
      u.qualInvert.value = q.invert ? 1 : 0;
      u.qualMode.value = q.mode === 'rgb' ? 1 : q.mode === 'luma' ? 2 : 0;
      u.qH.value.set(...q.hue);
      u.qS.value.set(...q.sat);
      u.qL.value.set(...q.lum);
      u.qR.value.set(...(q.red ?? [0, 1, 0.1]));
      u.qG.value.set(...(q.green ?? [0, 1, 0.1]));
      u.qB.value.set(...(q.blue ?? [0, 1, 0.1]));
      u.qCleanB.value = q.cleanBlack ?? 0;
      u.qCleanW.value = q.cleanWhite ?? 1;
    }
    const wins = (n.windows ?? []).filter((w) => w.on).slice(0, MAX_WINDOWS);
    u.nWin.value = wins.length;
    let polyAt = 0;
    wins.forEach((w: PowerWindow, i) => {
      const shape = { circle: 0, linear: 1, polygon: 2, gradient: 3 }[w.shape];
      const tr = w.track?.length ? w.track : null;
      const [dx, dy] = tr ? trackAt(tr, rel) : [0, 0];
      u.winA.value[i].set(shape, w.x + dx, 1 - (w.y + dy), w.w);
      u.winB.value[i].set(w.h, (w.rot * Math.PI) / 180, w.softIn, w.softOut);
      let count = 0;
      if (w.shape === 'polygon' && w.points?.length) {
        count = Math.min(w.points.length, MAX_POLY - polyAt);
        for (let k = 0; k < count; k++) u.poly.value[polyAt + k].set(w.points[k][0] + dx, 1 - (w.points[k][1] + dy));
      }
      u.winC.value[i].set(w.invert ? 1 : 0, polyAt, count, tr ? 1 : 0);
      polyAt += count;
    });
    const lut = n.lut ? this.luts.get(n.lut) : null;
    u.lutOn.value = lut ? 1 : 0;
    u.tLut.value = lut?.tex ?? this.emptyLut;
    u.lutSize.value = lut?.lut.size ?? 2;
    if (lut) {
      u.lutMin.value.set(...lut.lut.min);
      u.lutMax.value.set(...lut.lut.max);
    }
    u.res.value.set(pool.w, pool.h);
    const sz = n.sizing;
    u.sizing.value.set(sz?.zoom ?? 1, sz?.x ?? 0, sz?.y ?? 0, ((sz?.rot ?? 0) * Math.PI) / 180);
    u.tKey.value = key ?? this.white;
    u.hasKey.value = key ? 1 : 0;
    u.keyInvert.value = n.keyInvert ? 1 : 0;
    u.keyGain.value = n.key?.gain ?? 1;
    u.keyOffset.value = n.key?.offset ?? 0;
    u.tMatte.value = this.white;
    u.hasMatte.value = 0;
    u.matteOnly.value = 0;
  }

  /**
   * Grades a picture already in code values (`input`, upright). Returns a target from the pool with
   * the result (code values; alpha = the last node's matte) — or null when the grade changes nothing.
   * `values` gives animated values (keys) of node settings.
   */
  run(r: THREE.WebGLRenderer, g: Grade | undefined, input: THREE.Texture, pool: TargetPool, values: (path: string, v: number) => number = (_p, v) => v, matteOf?: string, rel = 0): THREE.WebGLRenderTarget | null {
    if (!g?.nodes.length) return null;
    const order = gradeOrder(g);
    if (!order.length) return null;
    const out = new Map<string, THREE.WebGLRenderTarget>();
    const tex = (id: string) => (id === 'src' ? input : out.get(id)?.texture ?? input);
    let lastMatte: THREE.WebGLRenderTarget | null = null;
    for (const n of order) {
      if (n.kind === 'corrector') {
        const into = n.inputs[0] ?? 'src';
        if (!n.on) {
          // A disabled node passes its input on, working everywhere (matte 1).
          const t = pool.take();
          this.passMat.uniforms.src.value = tex(into);
          pass.run(r, this.passMat, t);
          out.set(n.id, t);
          continue;
        }
        const key = n.keyFrom ? out.get(n.keyFrom)?.texture ?? null : null;
        this.setCorrector(n, tex(into), key, pool, values, rel);
        const u = this.corrector.uniforms;
        // A blurred qualifier matte: worked out first, blurred, then used.
        let matte: THREE.WebGLRenderTarget | null = null;
        if (n.qual?.on && (n.qual.blur ?? 0) > 0) {
          const m = pool.take();
          u.matteOnly.value = 1;
          pass.run(r, this.corrector, m);
          matte = this.blur(r, m.texture, n.qual.blur!, 0, pool);
          pool.give(m);
          u.matteOnly.value = 0;
          u.tMatte.value = matte.texture;
          u.hasMatte.value = 1;
          u.nWin.value = 0;
          u.hasKey.value = 0;
        }
        let t = pool.take();
        pass.run(r, this.corrector, t);
        if (matte) pool.give(matte);
        // Blur (or sharpening) of the node's result, within its matte.
        const radius = values(`${n.id}.blur.radius`, n.blur?.radius ?? 0);
        if (Math.abs(radius) >= 0.5) {
          const b = this.blur(r, t.texture, Math.abs(radius), n.blur?.ratio ?? 0, pool);
          const s = pool.take();
          this.sharpenMat.uniforms.src.value = t.texture;
          this.sharpenMat.uniforms.blurred.value = b.texture;
          this.sharpenMat.uniforms.amount.value = radius > 0 ? -1 : Math.min(4, Math.abs(radius) / 4);
          this.sharpenMat.uniforms.tM.value = t.texture;
          pass.run(r, this.sharpenMat, s);
          pool.give(b);
          pool.give(t);
          t = s;
        }
        out.set(n.id, t);
        if (matteOf === n.id) lastMatte = t;
      } else {
        // Mixers: up to six inputs; parallel ones share the first input's own input as the base.
        const ins = n.inputs.slice(0, 6);
        const u = this.mixer.uniforms;
        const first = g.nodes.find((x) => x.id === ins[0]);
        u.tBase.value = tex(first?.inputs[0] ?? 'src');
        ins.forEach((id, i) => (u[`t${i}`].value = tex(id)));
        for (let i = ins.length; i < 6; i++) u[`t${i}`].value = this.white;
        u.n.value = ins.length;
        u.layer.value = n.kind === 'layer' ? 1 : 0;
        const t = pool.take();
        pass.run(r, this.mixer, t);
        out.set(n.id, t);
      }
    }
    const last = order[order.length - 1];
    const result = out.get(matteOf && lastMatte ? matteOf : last.id) ?? null;
    for (const [id, t] of out) if (t !== result) pool.give(t);
    return result;
  }

  /** A node's matte (black and white) for the Colour page's highlight view. */
  matte(r: THREE.WebGLRenderer, g: Grade, node: string, input: THREE.Texture, pool: TargetPool, rel = 0): THREE.WebGLRenderTarget | null {
    return this.run(r, g, input, pool, undefined, node, rel);
  }

  forget(nodeIds: Set<string>) {
    for (const [id, t] of this.nodeTex) {
      if (!nodeIds.has(id)) {
        t.curves?.dispose();
        t.hsl?.dispose();
        this.nodeTex.delete(id);
      }
    }
  }

  dispose() {
    for (const t of this.nodeTex.values()) {
      t.curves?.dispose();
      t.hsl?.dispose();
    }
    this.nodeTex.clear();
    for (const m of [this.corrector, this.mixer, this.blurMat, this.sharpenMat, this.matteMix, this.passMat, this.toCode, this.toLinear]) m.dispose();
    this.white.dispose();
    this.emptyLut.dispose();
    this.luts.dispose();
  }
}

/** The same primaries on the CPU (tests, and pictures graded without a GPU). Code values in and out. */
export function gradePixel([r0, g0, b0]: [number, number, number], p: Primaries): [number, number, number] {
  let c = [r0, g0, b0].map((v, i) => v + p.offset[i] + p.offset[3]);
  c = c.map((v, i) => v * p.gain[i] * p.gain[3]);
  c = c.map((v, i) => v + (p.lift[i] + p.lift[3]) * (1 - v));
  c = c.map((v, i) => Math.sign(v) * Math.pow(Math.abs(v), 1 / Math.max(1 + p.gamma[i] + p.gamma[3], 0.05)));
  c = c.map((v) => (v - p.pivot) * p.contrast + p.pivot);
  c = [c[0] * (1 + p.temp * 0.1), c[1] * (1 - p.tint * 0.08), c[2] * (1 - p.temp * 0.1)];
  const y0 = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  c = c.map((v) => v + p.shadows * 0.25 * (1 - smooth(0, 0.5, y0)) + p.highlights * 0.25 * smooth(0.5, 1, y0));
  const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  let ch = c.map((v) => v - y);
  if (p.hue) {
    const a = (p.hue * Math.PI) / 180, k = 1 / Math.sqrt(3);
    const cos = Math.cos(a), sin = Math.sin(a), dot = k * (ch[0] + ch[1] + ch[2]);
    const cross = [k * (ch[2] - ch[1]), k * (ch[0] - ch[2]), k * (ch[1] - ch[0])];
    ch = ch.map((v, i) => v * cos + cross[i] * sin + k * dot * (1 - cos));
  }
  const s0 = Math.hypot(ch[0], ch[1], ch[2]);
  const vib = 1 + p.boost * (1 - clamp01(s0 * 2));
  return ch.map((v) => y + v * p.sat * vib) as [number, number, number];
}
