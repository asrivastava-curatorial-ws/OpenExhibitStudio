// Transitions between clips on a film timeline: dissolves, wipes, irises and motion. Each one is a
// shader body `vec4 tr(vec2 uv)` that mixes the outgoing picture A(uv) into the incoming B(uv) as
// the progress p goes from 0 to 1 (eased), with its own settings.

import * as THREE from 'three';
import { PRELUDE, QUAD_VERT, linearColor, pass } from '../live/gl';

export interface TransitionParam {
  key: string;
  label: string;
  kind: 'float' | 'color' | 'choice' | 'bool';
  min?: number;
  max?: number;
  default: number | string | boolean;
  options?: string[];
}

export interface TransitionDef {
  id: string;
  name: string;
  group: 'Dissolve' | 'Wipe' | 'Iris' | 'Motion' | 'Light';
  params: TransitionParam[];
  glsl: string;
}

const soft: TransitionParam = { key: 'soft', label: 'Softness', kind: 'float', min: 0, max: 0.5, default: 0.02 };
const border: TransitionParam = { key: 'border', label: 'Border', kind: 'float', min: 0, max: 0.05, default: 0 };
const borderColour: TransitionParam = { key: 'borderColour', label: 'Border colour', kind: 'color', default: '#ffffff' };
const angle = (d = 0): TransitionParam => ({ key: 'angle', label: 'Angle', kind: 'float', min: -180, max: 180, default: d });
const direction: TransitionParam = { key: 'dir', label: 'Direction', kind: 'choice', options: ['From the left', 'From the right', 'From the top', 'From the bottom'], default: 0 };
const reverse: TransitionParam = { key: 'reverse', label: 'Reverse', kind: 'bool', default: false };

// Wipes and irises: `edge` is where the incoming picture ends at progress p (with border and softness).
const EDGE = `vec4 edge(vec2 uv, float v, float lim) {
  float s = max(u_soft, 1e-4);
  float inB = 1.0 - smoothstep(lim - s, lim + s, v);
  float b = u_border > 0.0 ? (1.0 - smoothstep(u_border, u_border + s * 0.5, abs(v - lim))) * step(0.001, p) * step(p, 0.999) : 0.0;
  vec4 c = mix(A(uv), B(uv), inB);
  return mix(c, vec4(u_borderColour, 1.0), b);
}`;

const iris = (id: string, name: string, shape: string): TransitionDef => ({
  id, name, group: 'Iris', params: [soft, border, borderColour, reverse],
  glsl: `float dot2(vec2 v) { return dot(v, v); }
float shapeD(vec2 q) { ${shape} }
${EDGE}
vec4 tr(vec2 uv) {
  vec2 q = (uv - 0.5) * vec2(res.x / res.y, 1.0);
  // Distance measured so the shape reaches the corners at the end.
  float d = shapeD(q) / max(shapeD(vec2(0.5 * res.x / res.y, 0.5)), max(shapeD(vec2(-0.5 * res.x / res.y, -0.5)), 1e-3));
  if (u_reverse > 0.5) { float s = max(u_soft, 1e-4); float lim = (1.0 - p) * 1.05; return mix(B(uv), A(uv), 1.0 - smoothstep(lim - s, lim + s, d)); }
  return edge(uv, d, p * 1.05);
}`,
});

export const FILM_TRANSITIONS: TransitionDef[] = [
  // ---- dissolves
  { id: 'cross', name: 'Cross dissolve', group: 'Dissolve', params: [], glsl: 'vec4 tr(vec2 uv) { return mix(A(uv), B(uv), p); }' },
  { id: 'additive', name: 'Additive dissolve', group: 'Dissolve', params: [], glsl: 'vec4 tr(vec2 uv) { return A(uv) * min(1.0, 2.0 * (1.0 - p)) + B(uv) * min(1.0, 2.0 * p); }' },
  { id: 'nonadditive', name: 'Non-additive dissolve', group: 'Dissolve', params: [],
    glsl: 'vec4 tr(vec2 uv) { vec4 a = A(uv), b = B(uv); float k = smoothstep(-0.02, 0.02, luma(b.rgb) * p - luma(a.rgb) * (1.0 - p)); return mix(a * min(1.0, 2.0 * (1.0 - p)), b * min(1.0, 2.0 * p), k); }' },
  { id: 'blur', name: 'Blur dissolve', group: 'Dissolve', params: [{ key: 'amount', label: 'Blur', kind: 'float', min: 0, max: 60, default: 24 }],
    glsl: `vec4 tr(vec2 uv) { float bl = sin(p * PI) * u_amount; vec4 sa = vec4(0.0), sb = vec4(0.0);
      for (int k = 0; k < 24; k++) { float fk = float(k); float r = sqrt((fk + 0.5) / 24.0); float an = fk * 2.39996; vec2 o = vec2(cos(an), sin(an)) * r * bl / res; sa += A(uv + o); sb += B(uv + o); }
      return mix(sa, sb, p) / 24.0; }` },
  { id: 'dip', name: 'Dip to colour', group: 'Dissolve', params: [{ key: 'colour', label: 'Colour', kind: 'color', default: '#000000' }, { key: 'hold', label: 'Hold (part)', kind: 'float', min: 0, max: 0.8, default: 0 }],
    glsl: `vec4 tr(vec2 uv) { float h = u_hold * 0.5; vec4 c = vec4(u_colour, 1.0);
      if (p < 0.5 - h) return mix(A(uv), c, p / (0.5 - h)); if (p > 0.5 + h) return mix(c, B(uv), (p - 0.5 - h) / (0.5 - h)); return c; }` },
  { id: 'smooth', name: 'Smooth cut', group: 'Dissolve', params: [],
    glsl: `vec4 tr(vec2 uv) { float bl = sin(p * PI) * 3.0; vec4 sa = vec4(0.0), sb = vec4(0.0);
      for (int k = 0; k < 8; k++) { float an = float(k) * 0.785398; vec2 o = vec2(cos(an), sin(an)) * bl / res; sa += A(uv + o); sb += B(uv + o); }
      return mix(sa, sb, smoothstep(0.2, 0.8, p)) / 8.0; }` },
  // ---- wipes
  { id: 'edge', name: 'Edge wipe', group: 'Wipe', params: [angle(0), soft, border, borderColour],
    glsl: `${EDGE} vec4 tr(vec2 uv) { vec2 d = vec2(cos(radians(u_angle)), sin(radians(u_angle))); float v = dot(uv - 0.5, d) / (abs(d.x) * 0.5 + abs(d.y) * 0.5) * 0.5 + 0.5; return edge(uv, v, p * (1.0 + 2.0 * u_soft) - u_soft); }` },
  { id: 'centre', name: 'Centre wipe', group: 'Wipe', params: [angle(0), soft, border, borderColour],
    glsl: `${EDGE} vec4 tr(vec2 uv) { vec2 d = vec2(cos(radians(u_angle)), sin(radians(u_angle))); float v = abs(dot(uv - 0.5, d)) * 2.0; return edge(uv, v, p * (1.0 + 2.0 * u_soft) - u_soft); }` },
  { id: 'clock', name: 'Clock wipe', group: 'Wipe', params: [angle(90), soft, reverse],
    glsl: `${EDGE} vec4 tr(vec2 uv) { vec2 q = (uv - 0.5) * vec2(res.x / res.y, 1.0); float a = atan(q.y, q.x) - radians(u_angle);
      float v = fract(a / TAU + 1.0); if (u_reverse < 0.5) v = 1.0 - v; return edge(uv, v, p * (1.0 + 2.0 * u_soft) - u_soft); }` },
  { id: 'band', name: 'Band wipe', group: 'Wipe', params: [angle(0), { key: 'count', label: 'Bands', kind: 'float', min: 2, max: 32, default: 6 }, soft],
    glsl: `${EDGE} vec4 tr(vec2 uv) { vec2 d = vec2(cos(radians(u_angle)), sin(radians(u_angle))); vec2 n = vec2(-d.y, d.x);
      float band = floor(dot(uv - 0.5, n) * u_count + u_count * 0.5); float v = dot(uv - 0.5, d) + 0.5; if (mod(band, 2.0) > 0.5) v = 1.0 - v;
      return edge(uv, v, p * (1.0 + 2.0 * u_soft) - u_soft); }` },
  { id: 'venetian', name: 'Venetian blind', group: 'Wipe', params: [angle(90), { key: 'count', label: 'Slats', kind: 'float', min: 2, max: 40, default: 10 }, soft],
    glsl: `${EDGE} vec4 tr(vec2 uv) { vec2 d = vec2(cos(radians(u_angle)), sin(radians(u_angle))); float v = fract(dot(uv - 0.5, d) * u_count + 0.5); return edge(uv, v, p * (1.0 + 2.0 * u_soft) - u_soft); }` },
  { id: 'spiral', name: 'Spiral wipe', group: 'Wipe', params: [soft, { key: 'turns', label: 'Turns', kind: 'float', min: 1, max: 6, default: 2 }],
    glsl: `${EDGE} vec4 tr(vec2 uv) { vec2 q = (uv - 0.5) * vec2(res.x / res.y, 1.0); float r = length(q) / length(vec2(0.5 * res.x / res.y, 0.5));
      float a = fract(atan(q.y, q.x) / TAU + 1.0); float v = (floor(r * u_turns) + a) / u_turns; return edge(uv, v, p * (1.0 + 2.0 * u_soft) - u_soft); }` },
  { id: 'xwipe', name: 'X wipe', group: 'Wipe', params: [soft, border, borderColour],
    glsl: `${EDGE} vec4 tr(vec2 uv) { float v = min(abs(uv.x - uv.y), abs(uv.x + uv.y - 1.0)) * 1.4142; return edge(uv, v, p * 0.75); }` },
  { id: 'checker', name: 'Checker wipe', group: 'Wipe', params: [{ key: 'count', label: 'Squares', kind: 'float', min: 2, max: 32, default: 8 }, soft],
    glsl: `${EDGE} vec4 tr(vec2 uv) { vec2 c = floor(uv * vec2(u_count * res.x / res.y, u_count)); float off = mod(c.x + c.y, 2.0) * 0.5; float v = fract(uv.x * u_count * res.x / res.y) * 0.5 + off; return edge(uv, v, p * (1.0 + 2.0 * u_soft) - u_soft); }` },
  // ---- irises
  iris('iris-oval', 'Oval iris', 'return length(q);'),
  iris('iris-square', 'Square iris', 'return max(abs(q.x), abs(q.y));'),
  iris('iris-diamond', 'Diamond iris', 'return abs(q.x) + abs(q.y);'),
  iris('iris-cross', 'Cross iris', 'return min(abs(q.x), abs(q.y)) * 3.0 + max(abs(q.x), abs(q.y)) * 0.25;'),
  iris('iris-triangle', 'Triangle iris', 'vec2 r = vec2(abs(q.x), q.y + 0.1); return max(r.x * 0.866 + r.y * 0.5, -r.y) + 0.05;'),
  iris('iris-hexagon', 'Hexagon iris', 'vec2 a = abs(q); return max(a.x * 0.866 + a.y * 0.5, a.y);'),
  iris('iris-star', 'Star iris', 'float an = atan(q.y, q.x); float r = length(q); return r * (1.0 + 0.35 * cos(5.0 * an));'),
  iris('iris-heart', 'Heart iris', `vec2 h = q * 1.6 + vec2(0.0, 0.55); h.x = abs(h.x);
    float sd = h.y + h.x > 1.0 ? sqrt(dot2(h - vec2(0.25, 0.75))) - 0.35355 : sqrt(min(dot2(h - vec2(0.0, 1.0)), dot2(h - 0.5 * max(h.x + h.y, 0.0)))) * sign(h.x - h.y);
    return sd + 0.42;`),
  // ---- motion
  { id: 'push', name: 'Push', group: 'Motion', params: [direction],
    glsl: `vec4 tr(vec2 uv) { int d = int(u_dir + 0.5); float q = p * p * (3.0 - 2.0 * p);
      if (d == 0) return uv.x < q ? B(uv + vec2(1.0 - q, 0.0)) : A(uv - vec2(q, 0.0));
      if (d == 1) return uv.x > 1.0 - q ? B(uv - vec2(1.0 - q, 0.0)) : A(uv + vec2(q, 0.0));
      if (d == 2) return uv.y > 1.0 - q ? B(uv - vec2(0.0, 1.0 - q)) : A(uv + vec2(0.0, q));
      return uv.y < q ? B(uv + vec2(0.0, 1.0 - q)) : A(uv - vec2(0.0, q)); }` },
  { id: 'slide', name: 'Slide', group: 'Motion', params: [direction],
    glsl: `vec4 tr(vec2 uv) { int d = int(u_dir + 0.5); float q = p * p * (3.0 - 2.0 * p);
      if (d == 0) return uv.x < q ? B(uv + vec2(1.0 - q, 0.0)) : A(uv);
      if (d == 1) return uv.x > 1.0 - q ? B(uv - vec2(1.0 - q, 0.0)) : A(uv);
      if (d == 2) return uv.y > 1.0 - q ? B(uv - vec2(0.0, 1.0 - q)) : A(uv);
      return uv.y < q ? B(uv + vec2(0.0, 1.0 - q)) : A(uv); }` },
  { id: 'split', name: 'Split', group: 'Motion', params: [{ key: 'vertical', label: 'Up and down', kind: 'bool', default: false }],
    glsl: `vec4 tr(vec2 uv) { float q = p * p * (3.0 - 2.0 * p) * 0.5; float c = u_vertical > 0.5 ? uv.y : uv.x;
      // The outgoing picture parts from the middle, showing the incoming one behind it.
      if (abs(c - 0.5) < q) return B(uv);
      vec2 o = u_vertical > 0.5 ? vec2(0.0, sign(uv.y - 0.5) * q) : vec2(sign(uv.x - 0.5) * q, 0.0); return A(uv - o); }` },
  { id: 'zoom', name: 'Cross zoom', group: 'Motion', params: [{ key: 'amount', label: 'Zoom', kind: 'float', min: 0, max: 2, default: 0.6 }],
    glsl: `vec4 tr(vec2 uv) { float q = p * p * (3.0 - 2.0 * p); vec2 za = (uv - 0.5) / (1.0 + q * u_amount) + 0.5; vec2 zb = (uv - 0.5) / (1.0 + (1.0 - q) * u_amount) + 0.5;
      // Zooming in on the outgoing picture and out of the incoming one, blurred along the zoom.
      float bl = sin(q * PI) * 0.12 * u_amount; vec4 sa = vec4(0.0), sb = vec4(0.0);
      for (int k = 0; k < 12; k++) { float t = 1.0 - bl * float(k) / 12.0; sa += A((za - 0.5) * t + 0.5); sb += B((zb - 0.5) * t + 0.5); }
      return mix(sa, sb, q) / 12.0; }` },
  { id: 'spin', name: 'Spin', group: 'Motion', params: [{ key: 'turns', label: 'Turns', kind: 'float', min: -3, max: 3, default: 1 }],
    glsl: `vec4 tr(vec2 uv) { float q = p * p * (3.0 - 2.0 * p); vec2 c = (uv - 0.5) * vec2(res.x / res.y, 1.0); float a = q * u_turns * TAU; float sc = 1.0 + sin(q * PI) * 0.6;
      vec2 r = rot2(c, -a) * sc / vec2(res.x / res.y, 1.0) + 0.5; return mix(A(r), B(r), q); }` },
  // ---- light
  { id: 'flash', name: 'Brightness flash', group: 'Light', params: [{ key: 'colour', label: 'Colour', kind: 'color', default: '#ffffff' }, { key: 'amount', label: 'Strength', kind: 'float', min: 0, max: 4, default: 1.5 }],
    glsl: 'vec4 tr(vec2 uv) { float f = pow(sin(p * PI), 2.0) * u_amount; vec4 c = mix(A(uv), B(uv), smoothstep(0.4, 0.6, p)); return vec4(c.rgb + u_colour * f, c.a); }' },
];

export const FILM_TRANSITION: Record<string, TransitionDef> = Object.fromEntries(FILM_TRANSITIONS.map((t) => [t.id, t]));

/** Transitions between sound clips: crossfades of three shapes. */
export { AUDIO_TRANSITIONS, crossfadeGains } from '../../shared/film';

const materials = new Map<string, THREE.ShaderMaterial>();

function material(def: TransitionDef): THREE.ShaderMaterial {
  let m = materials.get(def.id);
  if (m) return m;
  const uniforms: Record<string, THREE.IUniform> = { ta: { value: null }, tb: { value: null }, p: { value: 0 }, res: { value: new THREE.Vector2(1, 1) } };
  // Wipes share an edge with softness and a border: declared for every transition (0 when it has none).
  const params = [...def.params, ...[soft, border, borderColour].filter((x) => !def.params.some((y) => y.key === x.key)).map((x) => ({ ...x, default: x.kind === 'color' ? '#ffffff' : 0 }))];
  for (const x of params) uniforms[`u_${x.key}`] = { value: x.kind === 'color' ? new THREE.Vector3(1, 1, 1) : x.key === 'soft' ? 0.001 : 0 };
  const decl = params.map((x) => (x.kind === 'color' ? `uniform vec3 u_${x.key};` : `uniform float u_${x.key};`)).join('\n');
  m = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: QUAD_VERT,
    fragmentShader: `${PRELUDE}
uniform sampler2D ta; uniform sampler2D tb; uniform float p; uniform vec2 res;
${decl}
vec4 A(vec2 uv) { return (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? vec4(0.0) : texture2D(ta, uv); }
vec4 B(vec2 uv) { return (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? vec4(0.0) : texture2D(tb, uv); }
${def.glsl}
void main() { gl_FragColor = tr(vUv); }`,
    depthTest: false, depthWrite: false, toneMapped: false,
  });
  materials.set(def.id, m);
  return m;
}

/** Mixes outgoing `a` into incoming `b` (both upright, frame-sized) at progress p. */
export function runTransition(r: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, a: THREE.Texture, b: THREE.Texture, kind: string, p: number, params: Record<string, unknown> = {}) {
  const def = FILM_TRANSITION[kind] ?? FILM_TRANSITION.cross;
  const m = material(def);
  m.uniforms.ta.value = a;
  m.uniforms.tb.value = b;
  m.uniforms.p.value = Math.min(1, Math.max(0, p));
  m.uniforms.res.value.set(target.width, target.height);
  for (const x of def.params) {
    const v = params[x.key] ?? x.default;
    if (x.kind === 'color') {
      const c = linearColor(String(v));
      (m.uniforms[`u_${x.key}`].value as THREE.Vector3).set(c[0], c[1], c[2]);
    } else if (x.kind === 'bool') m.uniforms[`u_${x.key}`].value = v ? 1 : 0;
    else m.uniforms[`u_${x.key}`].value = Number(v) || 0;
  }
  pass.run(r, m, target);
}
