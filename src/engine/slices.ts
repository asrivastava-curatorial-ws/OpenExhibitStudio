// Advanced output: slices. Each slice takes an area of a screen's content and places it on the
// output with a corner pin, a smooth cubic (bezier) patch or a point grid, with feathered edges,
// a mask and its own colour. One projector can so map several objects or faces.

import * as THREE from 'three';
import type { Output, Slice, Vec2 } from '../shared/model';
import { applyH, squareToQuad } from './math';

// ---------------------------------------------------------------- geometry (pure)

function bern(i: number, t: number): number {
  const s = 1 - t;
  return i === 0 ? s * s * s : i === 1 ? 3 * t * s * s : i === 2 ? 3 * t * t * s : t * t * t;
}

/** Raster position (0..1, y down) of slice-local point (u, v). */
export function slicePoint(s: Slice, u: number, v: number): Vec2 {
  if (s.warp === 'bezier' && s.points?.length === 16) {
    let x = 0, y = 0;
    for (let j = 0; j < 4; j++) {
      const bj = bern(j, v);
      for (let i = 0; i < 4; i++) {
        const w = bern(i, u) * bj;
        const p = s.points[j * 4 + i];
        x += p[0] * w;
        y += p[1] * w;
      }
    }
    return [x, y];
  }
  if (s.warp === 'grid' && s.points && s.cols && s.rows && s.points.length === s.cols * s.rows && s.cols >= 2 && s.rows >= 2) {
    const fx = Math.min(s.cols - 1 - 1e-9, Math.max(0, u * (s.cols - 1)));
    const fy = Math.min(s.rows - 1 - 1e-9, Math.max(0, v * (s.rows - 1)));
    const i = Math.floor(fx), j = Math.floor(fy);
    const tx = fx - i, ty = fy - j;
    const p = (a: number, b: number) => s.points![b * s.cols! + a];
    const a = p(i, j), b = p(i + 1, j), c = p(i, j + 1), d = p(i + 1, j + 1);
    return [
      (a[0] * (1 - tx) + b[0] * tx) * (1 - ty) + (c[0] * (1 - tx) + d[0] * tx) * ty,
      (a[1] * (1 - tx) + b[1] * tx) * (1 - ty) + (c[1] * (1 - tx) + d[1] * tx) * ty,
    ];
  }
  return applyH(squareToQuad(s.corners), u, v);
}

/** Control points for a warp mode, starting from the slice's current shape. */
export function pointsFor(s: Slice, mode: Slice['warp'], cols = 4, rows = 4): Partial<Slice> {
  if (mode === 'quad') {
    return { warp: 'quad', corners: [slicePoint(s, 0, 0), slicePoint(s, 1, 0), slicePoint(s, 1, 1), slicePoint(s, 0, 1)], points: undefined, cols: undefined, rows: undefined };
  }
  if (mode === 'bezier') {
    const pts: Vec2[] = [];
    // Control points that reproduce the current shape closely: sample it on a 4×4 grid and fit.
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) pts.push(slicePoint(s, i / 3, j / 3));
    return { warp: 'bezier', points: bezierFromSamples(pts) };
  }
  const pts: Vec2[] = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) pts.push(slicePoint(s, i / (cols - 1), j / (rows - 1)));
  return { warp: 'grid', points: pts, cols, rows };
}

/**
 * Bezier control points whose patch passes through 4×4 samples at u, v ∈ {0, 1/3, 2/3, 1}
 * (solves the cubic Bernstein system in each direction).
 */
export function bezierFromSamples(samples: Vec2[]): Vec2[] {
  // M[i][k] = bern(k, i/3); control = M⁻¹ · samples (per row, then per column).
  const M = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((k) => bern(k, i / 3)));
  const inv = invert4(M);
  const rows: Vec2[] = [];
  for (let j = 0; j < 4; j++) {
    for (let k = 0; k < 4; k++) {
      let x = 0, y = 0;
      for (let i = 0; i < 4; i++) {
        x += inv[k][i] * samples[j * 4 + i][0];
        y += inv[k][i] * samples[j * 4 + i][1];
      }
      rows.push([x, y]);
    }
  }
  const out: Vec2[] = new Array(16);
  for (let i = 0; i < 4; i++) {
    for (let k = 0; k < 4; k++) {
      let x = 0, y = 0;
      for (let j = 0; j < 4; j++) {
        x += inv[k][j] * rows[j * 4 + i][0];
        y += inv[k][j] * rows[j * 4 + i][1];
      }
      out[k * 4 + i] = [x, y];
    }
  }
  return out;
}

function invert4(m: number[][]): number[][] {
  const n = 4;
  const a = m.map((r, i) => [...r, ...[0, 1, 2, 3].map((k) => (k === i ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    [a[c], a[p]] = [a[p], a[c]];
    const d = a[c][c];
    for (let k = 0; k < 2 * n; k++) a[c][k] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = a[r][c];
      for (let k = 0; k < 2 * n; k++) a[r][k] -= f * a[c][k];
    }
  }
  return a.map((r) => r.slice(n));
}

/** Screen UV (x right, y down) shown at slice-local (u, v): input area, rotation and flips. */
export function sliceInput(s: Slice, u: number, v: number): Vec2 {
  let x = s.flipX ? 1 - u : u, y = s.flipY ? 1 - v : v;
  switch (s.inputRotation ?? 0) {
    case 90: [x, y] = [y, 1 - x]; break;
    case 180: [x, y] = [1 - x, 1 - y]; break;
    case 270: [x, y] = [1 - y, x]; break;
  }
  const [ix, iy, iw, ih] = s.input;
  return [ix + x * iw, iy + y * ih];
}

export function makeSlice(name: string, input: [number, number, number, number] = [0, 0, 1, 1], corners?: [Vec2, Vec2, Vec2, Vec2]): Slice {
  const [x, y, w, h] = input;
  return {
    id: 'SL' + Math.random().toString(36).slice(2, 10), name, enabled: true, input,
    warp: 'quad', corners: corners ?? [[x, y], [x + w, y], [x + w, y + h], [x, y + h]],
    softEdge: [0, 0, 0, 0], opacity: 1, brightness: 0, contrast: 1, saturation: 1, hue: 0,
  };
}

// ---------------------------------------------------------------- rendering

const VERT = /* glsl */ `
in vec2 position;
in vec2 aUv;
out vec2 vUv;
void main() { vUv = aUv; gl_Position = vec4(position, 0.0, 1.0); }`;

const FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D src;
uniform sampler2D maskTex;
uniform float hasMask;
uniform vec4 inputRect;
uniform int rot;
uniform vec2 flip;
uniform vec4 soft;
uniform float curve;
uniform float opacity;
uniform vec4 cc;
uniform float wrapU;
vec3 rgb2hsv(vec3 c) { vec4 K = vec4(0.0, -1.0/3.0, 2.0/3.0, -1.0); vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g)); vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r)); float d = q.x - min(q.w, q.y); return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x); }
vec3 hsv2rgb(vec3 c) { vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0); return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y); }
float ramp(float d, float w) { if (w <= 0.0) return 1.0; float t = clamp(d / w, 0.0, 1.0); return curve > 1.01 ? (t < 0.5 ? 0.5 * pow(2.0 * t, curve) : 1.0 - 0.5 * pow(2.0 * (1.0 - t), curve)) : t; }
void main() {
  vec2 q = vUv;
  if (flip.x > 0.5) q.x = 1.0 - q.x;
  if (flip.y > 0.5) q.y = 1.0 - q.y;
  if (rot == 1) q = vec2(q.y, 1.0 - q.x); else if (rot == 2) q = 1.0 - q; else if (rot == 3) q = vec2(1.0 - q.y, q.x);
  vec2 s = inputRect.xy + q * inputRect.zw;
  if (wrapU > 0.5) s.x = fract(s.x);
  vec3 c = texture(src, vec2(s.x, 1.0 - s.y)).rgb;
  c = max((c - 0.18) * cc.y + 0.18 + cc.x * 0.5, 0.0);
  if (abs(cc.z - 1.0) > 1e-3 || abs(cc.w) > 1e-3) { vec3 h = rgb2hsv(c); h.x = fract(h.x + cc.w / 360.0); h.y = clamp(h.y * cc.z, 0.0, 1.0); c = hsv2rgb(h); }
  float a = ramp(vUv.x, soft.x) * ramp(1.0 - vUv.x, soft.y) * ramp(vUv.y, soft.z) * ramp(1.0 - vUv.y, soft.w) * opacity;
  if (hasMask > 0.5) a *= texture(maskTex, vec2(vUv.x, 1.0 - vUv.y)).r;
  outColor = vec4(c * a, a);
}`;

interface SliceView {
  key: string;
  mesh: THREE.Mesh;
  maskKey: string;
  mask: THREE.CanvasTexture | null;
}

/** Draws an output's slices into a target at the output's resolution. */
export class SliceRenderer {
  target: THREE.WebGLRenderTarget;
  private scene = new THREE.Scene();
  private cam = new THREE.Camera();
  private views = new Map<string, SliceView>();
  private material: THREE.RawShaderMaterial;

  constructor(w: number, h: number) {
    this.target = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false });
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false, transparent: true,
      // Later slices cover earlier ones; feathered edges fade to black (premultiplied "over").
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: {
        src: { value: null }, maskTex: { value: null }, hasMask: { value: 0 }, inputRect: { value: new THREE.Vector4(0, 0, 1, 1) }, rot: { value: 0 },
        flip: { value: new THREE.Vector2() }, soft: { value: new THREE.Vector4() }, curve: { value: 2 }, opacity: { value: 1 },
        cc: { value: new THREE.Vector4(0, 1, 1, 0) }, wrapU: { value: 0 },
      },
    });
  }

  private geometry(s: Slice): THREE.BufferGeometry {
    const nx = s.warp === 'grid' ? Math.max(2, ((s.cols ?? 2) - 1) * 8) : s.warp === 'bezier' ? 32 : 16;
    const ny = s.warp === 'grid' ? Math.max(2, ((s.rows ?? 2) - 1) * 8) : s.warp === 'bezier' ? 32 : 16;
    const pos = new Float32Array((nx + 1) * (ny + 1) * 2);
    const uv = new Float32Array(pos.length);
    let k = 0;
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++) {
        const u = i / nx, v = j / ny;
        const [x, y] = slicePoint(s, u, v);
        pos[k] = x * 2 - 1;
        pos[k + 1] = 1 - y * 2;
        uv[k] = u;
        uv[k + 1] = v;
        k += 2;
      }
    const idx: number[] = [];
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 2));
    g.setAttribute('aUv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    return g;
  }

  private maskTexture(s: Slice): THREE.CanvasTexture | null {
    if (!s.mask || s.mask.length < 3) return null;
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = s.maskInvert ? '#fff' : '#000';
    ctx.fillRect(0, 0, 512, 512);
    ctx.filter = (s.maskFeather ?? 0) > 0 ? `blur(${Math.max(0.5, (s.maskFeather ?? 0) * 512)}px)` : 'none';
    ctx.beginPath();
    s.mask.forEach(([x, y], i) => (i ? ctx.lineTo(x * 512, y * 512) : ctx.moveTo(x * 512, y * 512)));
    ctx.closePath();
    ctx.fillStyle = s.maskInvert ? '#000' : '#fff';
    ctx.fill();
    const t = new THREE.CanvasTexture(c);
    t.flipY = false;
    t.colorSpace = THREE.NoColorSpace;
    return t;
  }

  /** Renders the slices of `o`; `screen(id)` gives a screen's content texture (null when not drawn). */
  render(r: THREE.WebGLRenderer, o: Output, screen: (id: string) => { tex: THREE.Texture; wrap: boolean } | null, defaultScreen: string): THREE.Texture {
    const [w, h] = o.resolution;
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
    const prev = r.getRenderTarget();
    r.setRenderTarget(this.target);
    r.setClearColor(0x000000, 1);
    r.clear();
    const keep = new Set<string>();
    for (const s of o.slices ?? []) {
      if (!s.enabled) continue;
      keep.add(s.id);
      const src = screen(s.screen || defaultScreen);
      if (!src) continue;
      let v = this.views.get(s.id);
      const key = JSON.stringify([s.warp, s.corners, s.points, s.cols, s.rows]);
      const maskKey = JSON.stringify([s.mask, s.maskInvert, s.maskFeather]);
      if (!v) {
        v = { key: '', mesh: new THREE.Mesh(new THREE.BufferGeometry(), this.material), maskKey: '', mask: null };
        v.mesh.frustumCulled = false;
        this.views.set(s.id, v);
      }
      if (v.key !== key) {
        v.mesh.geometry.dispose();
        v.mesh.geometry = this.geometry(s);
        v.key = key;
      }
      if (v.maskKey !== maskKey) {
        v.mask?.dispose();
        v.mask = this.maskTexture(s);
        v.maskKey = maskKey;
      }
      const u = this.material.uniforms;
      u.src.value = src.tex;
      u.wrapU.value = src.wrap ? 1 : 0;
      u.maskTex.value = v.mask;
      u.hasMask.value = v.mask ? 1 : 0;
      u.inputRect.value.set(...s.input);
      u.rot.value = ({ 0: 0, 90: 1, 180: 2, 270: 3 } as Record<number, number>)[s.inputRotation ?? 0] ?? 0;
      u.flip.value.set(s.flipX ? 1 : 0, s.flipY ? 1 : 0);
      u.soft.value.set(...s.softEdge);
      u.curve.value = s.softCurve ?? 2;
      u.opacity.value = s.opacity ?? 1;
      u.cc.value.set(s.brightness ?? 0, s.contrast ?? 1, s.saturation ?? 1, s.hue ?? 0);
      this.scene.add(v.mesh);
      r.render(this.scene, this.cam);
      this.scene.remove(v.mesh);
    }
    for (const [id, v] of this.views) {
      if (!keep.has(id)) {
        v.mesh.geometry.dispose();
        v.mask?.dispose();
        this.views.delete(id);
      }
    }
    r.setRenderTarget(prev);
    return this.target.texture;
  }

  dispose() {
    for (const v of this.views.values()) {
      v.mesh.geometry.dispose();
      v.mask?.dispose();
    }
    this.views.clear();
    this.material.dispose();
    this.target.dispose();
  }
}

/** The output as the final pass sees it when slices place the content: whole raster, no blend weights. */
export function sliceOutput(o: Output): Output {
  const screen = o.source.type === 'screen' ? o.source.screen : o.slices?.find((s) => s.screen)?.screen ?? '';
  return { ...o, source: { type: 'screen', screen, view: [0, 0, 1, 1] }, blend: { ...o.blend, mode: o.blend.mode === 'manual' ? 'manual' : 'off' } };
}
