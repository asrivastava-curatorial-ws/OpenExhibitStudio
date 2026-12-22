// GPU helpers for live rendering: full-screen passes, a pool of render targets, copies and
// letterboxed blits. Live textures are linear half-float, like screens.

import * as THREE from 'three';

export const QUAD_VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

/** GLSL shared by effects and generators. */
export const PRELUDE = /* glsl */ `
precision highp float;
varying vec2 vUv;
#define PI 3.14159265359
#define TAU 6.28318530718
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float hash1(float n) { return fract(sin(n) * 43758.5453123); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p, int oct) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 8; i++) { if (i >= oct) break; v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return v;
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
vec2 rot2(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
`;

export function makeTarget(w: number, h: number, float = true): THREE.WebGLRenderTarget {
  const t = new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), { type: float ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: false });
  t.texture.minFilter = THREE.LinearFilter;
  t.texture.magFilter = THREE.LinearFilter;
  t.texture.generateMipmaps = false;
  return t;
}

/** Reusable render targets of one size: take, use within the frame, give back. */
export class TargetPool {
  private free: THREE.WebGLRenderTarget[] = [];
  private all = new Set<THREE.WebGLRenderTarget>();
  constructor(public w: number, public h: number) {}
  resize(w: number, h: number) {
    if (w === this.w && h === this.h) return;
    this.dispose();
    this.w = w;
    this.h = h;
  }
  take(): THREE.WebGLRenderTarget {
    const t = this.free.pop() ?? makeTarget(this.w, this.h);
    this.all.add(t);
    return t;
  }
  give(t: THREE.WebGLRenderTarget | null | undefined) {
    if (t && this.all.has(t) && !this.free.includes(t)) this.free.push(t);
  }
  dispose() {
    for (const t of this.all) t.dispose();
    this.all.clear();
    this.free = [];
  }
}

/** One full-screen triangle pair drawn with any material. */
export class Pass {
  private scene = new THREE.Scene();
  private cam = new THREE.Camera();
  private mesh: THREE.Mesh;
  constructor() {
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }
  run(r: THREE.WebGLRenderer, material: THREE.Material, target: THREE.WebGLRenderTarget | null) {
    this.mesh.material = material;
    const prev = r.getRenderTarget();
    r.setRenderTarget(target);
    r.render(this.scene, this.cam);
    r.setRenderTarget(prev);
  }
}

export const pass = new Pass();

const copyMat = new THREE.ShaderMaterial({
  uniforms: { src: { value: null }, flip: { value: 0 }, opacity: { value: 1 } },
  vertexShader: QUAD_VERT,
  fragmentShader: 'uniform sampler2D src; uniform float flip; uniform float opacity; varying vec2 vUv; void main(){ vec4 c = texture2D(src, vec2(vUv.x, flip > 0.5 ? 1.0 - vUv.y : vUv.y)); gl_FragColor = vec4(c.rgb, c.a * opacity); }',
  depthTest: false, depthWrite: false, transparent: false, toneMapped: false,
});

const clearMat = new THREE.ShaderMaterial({
  uniforms: { color: { value: new THREE.Vector4(0, 0, 0, 0) } },
  vertexShader: QUAD_VERT,
  fragmentShader: 'uniform vec4 color; void main(){ gl_FragColor = color; }',
  depthTest: false, depthWrite: false, toneMapped: false,
});

export function copy(r: THREE.WebGLRenderer, src: THREE.Texture, target: THREE.WebGLRenderTarget | null, flip = false) {
  copyMat.uniforms.src.value = src;
  copyMat.uniforms.flip.value = flip ? 1 : 0;
  copyMat.uniforms.opacity.value = 1;
  pass.run(r, copyMat, target);
}

export function fill(r: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, rgba: [number, number, number, number]) {
  clearMat.uniforms.color.value.set(...rgba);
  pass.run(r, clearMat, target);
}

/** sRGB colour text (#rrggbb or #rrggbbaa) → linear RGBA. */
export function linearColor(css: string | undefined, fallback: [number, number, number, number] = [0, 0, 0, 1]): [number, number, number, number] {
  if (!css || typeof css !== 'string' || !css.startsWith('#')) return fallback;
  const hex = css.slice(1);
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) return fallback;
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return [lin(n(0)), lin(n(2)), lin(n(4)), hex.length === 8 ? n(6) : 1];
}

/**
 * Video frames in linear light. three.js uploads video frames without sRGB decoding (its own
 * materials decode in their shaders), so a video texture sampled in our shaders gives encoded
 * values: one pass per new frame decodes them into a half-float target, like every other source.
 */
const videoLinearMat = new THREE.ShaderMaterial({
  uniforms: { src: { value: null } },
  vertexShader: QUAD_VERT,
  fragmentShader: /* glsl */ `
    uniform sampler2D src; varying vec2 vUv;
    vec3 lin(vec3 c){ return mix(c / 12.92, pow((max(c, 0.0) + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
    void main(){ vec4 c = texture2D(src, vUv); gl_FragColor = vec4(lin(c.rgb), c.a); }`,
  depthTest: false, depthWrite: false, transparent: false, toneMapped: false,
});

export class LinearVideo {
  private rt: THREE.WebGLRenderTarget | null = null;
  private seen = -1;
  /** The video texture's latest frame, linear (same rows as the video texture). */
  frame(r: THREE.WebGLRenderer, tex: THREE.VideoTexture, w: number, h: number): THREE.Texture {
    if (!this.rt || this.rt.width !== w || this.rt.height !== h) {
      this.rt?.dispose();
      this.rt = makeTarget(w, h);
      this.seen = -1;
    }
    // With frame callbacks the texture's version moves with each new frame; without them, every time.
    const video = tex.image as HTMLVideoElement;
    if (this.seen !== tex.version || !('requestVideoFrameCallback' in video)) {
      videoLinearMat.uniforms.src.value = tex;
      const prev = r.getRenderTarget();
      pass.run(r, videoLinearMat, this.rt);
      r.setRenderTarget(prev);
      this.seen = tex.version;
    }
    return this.rt.texture;
  }
  dispose() {
    this.rt?.dispose();
    this.rt = null;
  }
}

/** Draws a texture letterboxed into a viewport of the canvas (linear → sRGB on screen). */
const showMat = new THREE.ShaderMaterial({
  uniforms: { src: { value: null }, flip: { value: 0 }, checker: { value: 0 }, raw: { value: 0 }, res: { value: new THREE.Vector2(1, 1) } },
  vertexShader: QUAD_VERT,
  fragmentShader: /* glsl */ `
    uniform sampler2D src; uniform float flip; uniform float checker; uniform float raw; uniform vec2 res; varying vec2 vUv;
    vec3 s(vec3 c){ return mix(c*12.92, 1.055*pow(max(c,0.0), vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); }
    void main(){
      vec4 c = texture2D(src, vec2(vUv.x, flip > 0.5 ? 1.0 - vUv.y : vUv.y));
      vec3 bg = vec3(0.0);
      if (checker > 0.5) { vec2 q = floor(vUv * res / 12.0); bg = vec3(mod(q.x + q.y, 2.0) > 0.5 ? 0.06 : 0.03); }
      if (raw > 0.5) { gl_FragColor = vec4(c.rgb, 1.0); return; }
      gl_FragColor = vec4(s(mix(bg, c.rgb, clamp(c.a, 0.0, 1.0))), 1.0);
    }`,
  depthTest: false, depthWrite: false, toneMapped: false,
});

export function show(r: THREE.WebGLRenderer, tex: THREE.Texture, x: number, y: number, w: number, h: number, canvasH: number, o: { flip?: boolean; checker?: boolean; aspect?: number; scissor?: [number, number, number, number]; raw?: boolean } = {}) {
  let vx = x, vy = y, vw = w, vh = h;
  if (o.aspect) {
    const a = w / h;
    if (a > o.aspect) {
      vw = h * o.aspect;
      vx = x + (w - vw) / 2;
    } else {
      vh = w / o.aspect;
      vy = y + (h - vh) / 2;
    }
  }
  showMat.uniforms.src.value = tex;
  showMat.uniforms.flip.value = o.flip ? 1 : 0;
  showMat.uniforms.checker.value = o.checker ? 1 : 0;
  showMat.uniforms.raw.value = o.raw ? 1 : 0;
  showMat.uniforms.res.value.set(vw, vh);
  const gy = canvasH - (vy + vh);
  const prev = r.getRenderTarget();
  r.setRenderTarget(null);
  r.setViewport(vx, gy, vw, vh);
  let sc: [number, number, number, number] = [vx, gy, vw, vh];
  if (o.scissor) {
    const [ax, ay, aw, ah] = o.scissor;
    const l = Math.max(ax, vx), b = Math.max(ay, gy), rr = Math.min(ax + aw, vx + vw), tt = Math.min(ay + ah, gy + vh);
    sc = [l, b, Math.max(0, rr - l), Math.max(0, tt - b)];
  }
  r.setScissor(...sc);
  r.setScissorTest(true);
  pass.run(r, showMat, null);
  r.setScissorTest(false);
  r.setRenderTarget(prev);
}
