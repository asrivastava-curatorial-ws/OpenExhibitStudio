// Compositing passes for the mixer: placing a clip in the composition (fit, position, scale,
// rotation), layer transitions between clips, and blending a layer onto the layers below.

import * as THREE from 'three';
import type { BlendMode, MixTransition } from '../../shared/model';
import { PRELUDE, QUAD_VERT, pass } from './gl';

export const BLEND_MODES: [BlendMode, string][] = [
  ['normal', 'Normal'], ['add', 'Add'], ['screen', 'Screen'], ['multiply', 'Multiply'], ['overlay', 'Overlay'],
  ['lighten', 'Lighten'], ['darken', 'Darken'], ['difference', 'Difference'], ['subtract', 'Subtract'], ['exclusion', 'Exclusion'],
  ['dodge', 'Colour dodge'], ['burn', 'Colour burn'], ['hard-light', 'Hard light'], ['soft-light', 'Soft light'],
  ['luma-key', 'Luma key (black is clear)'], ['mask', 'Mask (shows layers below)'],
];
const MODE_INDEX: Record<string, number> = Object.fromEntries(BLEND_MODES.map(([m], i) => [m, i]));
MODE_INDEX.alpha = 0;

export const TRANSITIONS: [MixTransition, string][] = [
  ['cut', 'Cut'], ['fade', 'Fade'], ['wipe-left', 'Wipe left'], ['wipe-right', 'Wipe right'], ['wipe-up', 'Wipe up'], ['wipe-down', 'Wipe down'],
  ['dissolve', 'Dissolve'], ['zoom', 'Zoom'], ['push-left', 'Push left'], ['push-right', 'Push right'], ['iris', 'Iris'], ['blur', 'Blur'],
];
const TRANSITION_INDEX: Record<string, number> = Object.fromEntries(TRANSITIONS.map(([m], i) => [m, i]));

const placeMat = new THREE.ShaderMaterial({
  uniforms: {
    src: { value: null }, flip: { value: 0 }, srcSize: { value: new THREE.Vector2(1, 1) }, dstSize: { value: new THREE.Vector2(1, 1) },
    fit: { value: 0 }, offset: { value: new THREE.Vector2() }, scale: { value: new THREE.Vector2(1, 1) }, rot: { value: 0 }, opacity: { value: 1 },
  },
  vertexShader: QUAD_VERT,
  fragmentShader: `${PRELUDE}
uniform sampler2D src; uniform float flip; uniform vec2 srcSize; uniform vec2 dstSize; uniform int fit; uniform vec2 offset; uniform vec2 scale; uniform float rot; uniform float opacity;
void main() {
  vec2 p = (vUv - 0.5) * dstSize - offset;
  p = rot2(p, -rot) / max(abs(scale), vec2(1e-4)) * sign(scale + 1e-9);
  vec2 fitted;
  if (fit == 2) fitted = dstSize;
  else if (fit == 3) fitted = srcSize;
  else if (fit == 1) fitted = srcSize * max(dstSize.x / srcSize.x, dstSize.y / srcSize.y);
  else fitted = srcSize * min(dstSize.x / srcSize.x, dstSize.y / srcSize.y);
  vec2 uv = p / fitted + 0.5;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { gl_FragColor = vec4(0.0); return; }
  if (flip > 0.5) uv.y = 1.0 - uv.y;
  vec4 c = texture2D(src, uv);
  gl_FragColor = vec4(c.rgb, c.a * opacity);
}`,
  depthTest: false, depthWrite: false, toneMapped: false,
});

const FIT: Record<string, number> = { fit: 0, fill: 1, stretch: 2, native: 3 };

/** Draws a source into a composition-sized target with the clip's fit and transform. */
export function place(r: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, src: THREE.Texture, flip: boolean, srcW: number, srcH: number,
  o: { fit: string; x: number; y: number; scale: number; scaleX: number; scaleY: number; rotation: number; opacity: number }) {
  const u = placeMat.uniforms;
  u.src.value = src;
  u.flip.value = flip ? 1 : 0;
  u.srcSize.value.set(Math.max(1, srcW), Math.max(1, srcH));
  u.dstSize.value.set(target.width, target.height);
  u.fit.value = FIT[o.fit] ?? 0;
  u.offset.value.set(o.x, -o.y);
  u.scale.value.set(o.scale * (o.scaleX ?? 1), o.scale * (o.scaleY ?? 1));
  u.rot.value = (-(o.rotation || 0) * Math.PI) / 180;
  u.opacity.value = o.opacity;
  pass.run(r, placeMat, target);
}

const transMat = new THREE.ShaderMaterial({
  uniforms: { a: { value: null }, b: { value: null }, p: { value: 0 }, kind: { value: 1 }, res: { value: new THREE.Vector2(1, 1) } },
  vertexShader: QUAD_VERT,
  fragmentShader: `${PRELUDE}
uniform sampler2D a; uniform sampler2D b; uniform float p; uniform int kind; uniform vec2 res;
vec4 A(vec2 uv) { return (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? vec4(0.0) : texture2D(a, uv); }
vec4 B(vec2 uv) { return (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? vec4(0.0) : texture2D(b, uv); }
void main() {
  vec2 uv = vUv; float q = p * p * (3.0 - 2.0 * p); float e = 0.03;
  if (kind == 0) { gl_FragColor = B(uv); return; }
  if (kind == 1) { gl_FragColor = mix(A(uv), B(uv), q); return; }
  if (kind == 2) { gl_FragColor = mix(A(uv), B(uv), smoothstep(uv.x - e, uv.x + e, q * (1.0 + 2.0 * e) - e)); return; }
  if (kind == 3) { gl_FragColor = mix(A(uv), B(uv), smoothstep(1.0 - uv.x - e, 1.0 - uv.x + e, q * (1.0 + 2.0 * e) - e)); return; }
  if (kind == 4) { gl_FragColor = mix(A(uv), B(uv), smoothstep(uv.y - e, uv.y + e, q * (1.0 + 2.0 * e) - e)); return; }
  if (kind == 5) { gl_FragColor = mix(A(uv), B(uv), smoothstep(1.0 - uv.y - e, 1.0 - uv.y + e, q * (1.0 + 2.0 * e) - e)); return; }
  if (kind == 6) { float n = fbm(uv * res / 40.0, 3); gl_FragColor = mix(A(uv), B(uv), smoothstep(n - 0.08, n + 0.08, q * 1.3 - 0.15)); return; }
  if (kind == 7) { vec2 za = (uv - 0.5) / (1.0 + q * 0.6) + 0.5; vec2 zb = (uv - 0.5) / (0.6 + q * 0.4) + 0.5; gl_FragColor = mix(A(za), B(zb), q); return; }
  if (kind == 8) { gl_FragColor = uv.x < 1.0 - q ? A(uv + vec2(q, 0.0)) : B(uv - vec2(1.0 - q, 0.0)); return; }
  if (kind == 9) { gl_FragColor = uv.x > q ? A(uv - vec2(q, 0.0)) : B(uv + vec2(1.0 - q, 0.0)); return; }
  if (kind == 10) { float r = length((uv - 0.5) * vec2(res.x / res.y, 1.0)); float lim = q * 1.2; gl_FragColor = mix(A(uv), B(uv), smoothstep(r - 0.02, r + 0.02, lim)); return; }
  if (kind == 11) { float bl = sin(q * PI) * 12.0; vec4 sa = vec4(0.0), sb = vec4(0.0);
    for (int k = 0; k < 16; k++) { float fk = float(k); float r = sqrt((fk + 0.5) / 16.0); float ang = fk * 2.39996; vec2 o = vec2(cos(ang), sin(ang)) * r * bl / res; sa += A(uv + o); sb += B(uv + o); }
    gl_FragColor = mix(sa, sb, q) / 16.0; return; }
  gl_FragColor = B(uv);
}`,
  depthTest: false, depthWrite: false, toneMapped: false,
});

/** Mixes the outgoing clip `a` into the incoming `b` at progress p (0..1). */
export function transition(r: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, a: THREE.Texture, b: THREE.Texture, p: number, kind: MixTransition) {
  const u = transMat.uniforms;
  u.a.value = a;
  u.b.value = b;
  u.p.value = Math.min(1, Math.max(0, p));
  u.kind.value = TRANSITION_INDEX[kind] ?? 1;
  u.res.value.set(target.width, target.height);
  pass.run(r, transMat, target);
}

const blendMat = new THREE.ShaderMaterial({
  uniforms: { base: { value: null }, top: { value: null }, mask: { value: null }, hasMask: { value: 0 }, opacity: { value: 1 }, mode: { value: 0 } },
  vertexShader: QUAD_VERT,
  fragmentShader: `${PRELUDE}
uniform sampler2D base; uniform sampler2D top; uniform sampler2D mask; uniform float hasMask; uniform float opacity; uniform int mode;
vec3 over(vec3 b, vec3 t) { return mix(2.0 * b * t, 1.0 - 2.0 * (1.0 - b) * (1.0 - t), step(0.5, b)); }
vec3 mixMode(vec3 b, vec3 t) {
  vec3 bc = clamp(b, 0.0, 1.0), tc = clamp(t, 0.0, 1.0);
  if (mode == 1) return b + t;
  if (mode == 2) return 1.0 - (1.0 - bc) * (1.0 - tc);
  if (mode == 3) return b * t;
  if (mode == 4) return over(bc, tc);
  if (mode == 5) return max(b, t);
  if (mode == 6) return min(b, t);
  if (mode == 7) return abs(b - t);
  if (mode == 8) return max(b - t, 0.0);
  if (mode == 9) return bc + tc - 2.0 * bc * tc;
  if (mode == 10) return min(bc / max(1.0 - tc, 1e-3), vec3(1.0));
  if (mode == 11) return 1.0 - min((1.0 - bc) / max(tc, 1e-3), vec3(1.0));
  if (mode == 12) return over(tc, bc);
  if (mode == 13) return (1.0 - 2.0 * tc) * bc * bc + 2.0 * tc * bc;
  return t;
}
void main() {
  vec4 b = texture2D(base, vUv); vec4 t = texture2D(top, vUv);
  float a = t.a * opacity;
  if (hasMask > 0.5) a *= luma(texture2D(mask, vec2(vUv.x, 1.0 - vUv.y)).rgb);
  if (mode == 15) { float k = mix(1.0, luma(t.rgb) * t.a, opacity); gl_FragColor = vec4(b.rgb * k, b.a * k); return; }
  if (mode == 14) a *= smoothstep(0.004, 0.03, luma(t.rgb));
  vec3 c = mix(b.rgb, mixMode(b.rgb, t.rgb), a);
  gl_FragColor = vec4(max(c, 0.0), b.a + a * (1.0 - b.a));
}`,
  depthTest: false, depthWrite: false, toneMapped: false,
});

/** Puts layer `top` over `base` with a blend mode and opacity (and an optional mask picture). */
export function blend(r: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, base: THREE.Texture, top: THREE.Texture, mode: string, opacity: number, mask: THREE.Texture | null = null) {
  const u = blendMat.uniforms;
  u.base.value = base;
  u.top.value = top;
  u.mask.value = mask;
  u.hasMask.value = mask ? 1 : 0;
  u.opacity.value = Math.min(1, Math.max(0, opacity));
  u.mode.value = MODE_INDEX[mode] ?? 0;
  pass.run(r, blendMat, target);
}
