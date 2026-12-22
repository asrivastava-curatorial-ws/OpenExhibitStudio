// TOPs: texture operators. Generators, filters and compositors are fragment shaders; others play
// media, cameras, exhibit scenes and mixer compositions, render 3D, or run your own GLSL.

import * as THREE from 'three';
import { HapPlayer } from '../live/hap';
import { defineOp, P, RES_PARAMS, OPS, type CookCtx, type CookResult, type NParam } from './types';
import { LinearVideo, PRELUDE, QUAD_VERT, pass, linearColor, makeTarget, copy } from '../live/gl';
import { EFFECTS, EFFECT, fxMaterial, setFxUniforms } from '../live/effects';
import { GENERATORS, GENERATOR, GeneratorView } from '../live/generators';
import { ShaderRunner, shaderPicture } from '../live/shaders';
import { streamIn, releaseStream, type StreamIn } from '../live/streams';
import { follow } from '../live/sources';
import { blend as blendTex } from '../live/blend';
import { openCamera, closeCamera } from '../layers/media';
import type { NetworkRuntime, OpState } from './runtime';

export const BLACK = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
BLACK.needsUpdate = true;

/** GLSL: linear light → sRGB values (for pictures read back as bytes: trackers, recordings). */
export const TO_SRGB = 'vec3 toSrgb(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }';

/** The operator's render target `key` at this size (half float; 8 bit when it is read back into bytes). */
export function target(st: OpState, w: number, h: number, key = 'rt', float = true): THREE.WebGLRenderTarget {
  let t = st.data[key] as THREE.WebGLRenderTarget | undefined;
  if (!t || t.width !== w || t.height !== h || (t.texture.type === THREE.HalfFloatType) !== float) {
    t?.dispose();
    t = makeTarget(w, h, float);
    st.data[key] = t;
  }
  return t;
}

export function r(ctx: CookCtx): THREE.WebGLRenderer {
  return ctx.rt.live.host.renderer;
}

/** Shader head of TOPs: inputs I0–I3 (turned the right way up), their sizes inRes0–3, the output size `res`. */
export const HEAD = `${PRELUDE}
uniform sampler2D in0; uniform sampler2D in1; uniform sampler2D in2; uniform sampler2D in3;
uniform vec4 flips; uniform vec2 res; uniform float time; uniform float inCount;
uniform vec2 inRes0; uniform vec2 inRes1; uniform vec2 inRes2; uniform vec2 inRes3;
vec4 I0(vec2 uv) { return texture2D(in0, vec2(uv.x, flips.x > 0.5 ? 1.0 - uv.y : uv.y)); }
vec4 I1(vec2 uv) { return texture2D(in1, vec2(uv.x, flips.y > 0.5 ? 1.0 - uv.y : uv.y)); }
vec4 I2(vec2 uv) { return texture2D(in2, vec2(uv.x, flips.z > 0.5 ? 1.0 - uv.y : uv.y)); }
vec4 I3(vec2 uv) { return texture2D(in3, vec2(uv.x, flips.w > 0.5 ? 1.0 - uv.y : uv.y)); }
`;

export function decl(p: NParam): string {
  if (p.kind === 'color') return `uniform vec3 u_${p.key};`;
  if (p.kind === 'xy') return `uniform vec2 u_${p.key};`;
  if (p.kind === 'xyz') return `uniform vec3 u_${p.key};`;
  if (p.kind === 'text' || p.kind === 'code' || p.kind === 'op' || p.kind === 'asset' || p.kind === 'chan') return '';
  return `uniform float u_${p.key};`;
}

export function setUniforms(m: THREE.ShaderMaterial, params: NParam[], p: Record<string, any>) {
  for (const pd of params) {
    const u = m.uniforms[`u_${pd.key}`];
    if (!u) continue;
    const v = p[pd.key];
    if (pd.kind === 'color') {
      const [a, b, c] = linearColor(String(v ?? pd.default));
      (u.value as THREE.Vector3).set(a, b, c);
    } else if (pd.kind === 'xy') {
      const a = Array.isArray(v) ? v : (pd.default as number[]);
      (u.value as THREE.Vector2).set(Number(a[0]) || 0, Number(a[1]) || 0);
    } else if (pd.kind === 'xyz') {
      const a = Array.isArray(v) ? v : (pd.default as number[]);
      (u.value as THREE.Vector3).set(Number(a[0]) || 0, Number(a[1]) || 0, Number(a[2]) || 0);
    } else if (pd.kind === 'menu') {
      u.value = Math.max(0, pd.options?.findIndex(([k]) => k === v) ?? 0);
    } else if (pd.kind === 'bool') u.value = v ? 1 : 0;
    else u.value = Number(v) || 0;
  }
}

export function bindInputs(m: THREE.ShaderMaterial, inputs: (CookResult | null)[]) {
  const f = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const inp = inputs[i];
    m.uniforms[`in${i}`].value = inp?.tex ?? BLACK;
    f[i] = inp?.flip ? 1 : 0;
    (m.uniforms[`inRes${i}`]?.value as THREE.Vector2 | undefined)?.set(inp?.tex ? inp.w ?? 1 : 1, inp?.tex ? inp.h ?? 1 : 1);
  }
  (m.uniforms.flips.value as THREE.Vector4).set(f[0], f[1], f[2], f[3]);
  m.uniforms.inCount.value = inputs.filter((x) => x?.tex).length;
}

export function headUniforms(): Record<string, THREE.IUniform> {
  return {
    in0: { value: BLACK }, in1: { value: BLACK }, in2: { value: BLACK }, in3: { value: BLACK }, flips: { value: new THREE.Vector4() }, res: { value: new THREE.Vector2(1, 1) }, time: { value: 0 }, inCount: { value: 0 },
    inRes0: { value: new THREE.Vector2(1, 1) }, inRes1: { value: new THREE.Vector2(1, 1) }, inRes2: { value: new THREE.Vector2(1, 1) }, inRes3: { value: new THREE.Vector2(1, 1) },
  };
}

/** A full-screen shader material with the TOP head, its own uniforms and `vec4 top(vec2 uv)`. */
export function topMaterial(glsl: string, uniforms: Record<string, THREE.IUniform> = {}, decls = ''): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ uniforms: { ...headUniforms(), ...uniforms }, vertexShader: QUAD_VERT, fragmentShader: topSource(glsl, decls), depthTest: false, depthWrite: false, toneMapped: false });
}

export function topSource(glsl: string, decls = ''): string {
  return `${HEAD}${decls}\n${glsl}\nvoid main(){ gl_FragColor = top(vUv); }`;
}

const mats = new Map<string, THREE.ShaderMaterial>();

/** The GLSL sources of shader TOPs, for checking that they compile. */
export const SHADER_TOP_SOURCES: { type: string; source: string }[] = [];

export interface ShaderTopSpec {
  type: string; label: string; group: string; inputs: [number, number]; params: NParam[]; help: string; glsl: string;
  /** Extra uniforms (declared in `decls`), set by `prepare` each frame. */
  uniforms?: () => Record<string, THREE.IUniform>;
  decls?: string;
  prepare?: (ctx: CookCtx, m: THREE.ShaderMaterial) => void;
  /** Output size when not the usual (the Width/Height parameters, else the first input or the network). */
  size?: (ctx: CookCtx) => [number, number];
}

/** A TOP made of one fragment shader: parameters become uniforms u_<key>. */
export function shaderTop(spec: ShaderTopSpec) {
  const params = [...spec.params, ...RES_PARAMS];
  const frag = `${HEAD}${spec.params.map(decl).join('\n')}\n${spec.decls ?? ''}\n${spec.glsl}\nvoid main(){ gl_FragColor = top(vUv); }`;
  SHADER_TOP_SOURCES.push({ type: spec.type, source: frag });
  defineOp({
    type: spec.type, label: spec.label, group: spec.group, inputs: spec.inputs, help: spec.help, family: 'TOP', params,
    cook(ctx) {
      let m = mats.get(spec.type);
      if (!m) {
        const uniforms = { ...headUniforms(), ...(spec.uniforms?.() ?? {}) };
        for (const pd of spec.params) {
          if (pd.kind === 'color' || pd.kind === 'xyz') uniforms[`u_${pd.key}`] = { value: new THREE.Vector3() };
          else if (pd.kind === 'xy') uniforms[`u_${pd.key}`] = { value: new THREE.Vector2() };
          else if (decl(pd)) uniforms[`u_${pd.key}`] = { value: 0 };
        }
        m = new THREE.ShaderMaterial({ uniforms, vertexShader: QUAD_VERT, fragmentShader: frag, depthTest: false, depthWrite: false, toneMapped: false });
        mats.set(spec.type, m);
      }
      const [w, h] = spec.size ? spec.size(ctx).map((x) => Math.max(1, Math.min(8192, Math.round(x)))) : [ctx.w, ctx.h];
      setUniforms(m, spec.params, ctx.p);
      bindInputs(m, ctx.inputs);
      m.uniforms.res.value.set(w, h);
      m.uniforms.time.value = ctx.time;
      spec.prepare?.(ctx, m);
      const t = target(ctx.state, w, h);
      pass.run(r(ctx), m, t);
      return { tex: t.texture, w, h, flip: false };
    },
  });
}

const BLENDS: [string, string][] = [['over', 'Over'], ['add', 'Add'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['subtract', 'Subtract'], ['difference', 'Difference'], ['max', 'Maximum'], ['min', 'Minimum'], ['average', 'Average'], ['inside', 'Inside'], ['outside', 'Outside']];

// ---------------------------------------------------------------- generators

shaderTop({ type: 'constant', label: 'Constant', group: 'Generators', inputs: [0, 0], help: 'One colour.', params: [P.c('color', 'Colour', '#ffffff'), P.f('alpha', 'Alpha', 1)],
  glsl: 'vec4 top(vec2 uv){ return vec4(u_color * u_alpha, u_alpha); }' });
shaderTop({ type: 'ramp', label: 'Ramp', group: 'Generators', inputs: [0, 0], help: 'A gradient between two colours.',
  params: [P.m('kind', 'Type', [['horizontal', 'Horizontal'], ['vertical', 'Vertical'], ['radial', 'Radial'], ['circular', 'Circular']]), P.c('a', 'Colour 1', '#000000'), P.c('b', 'Colour 2', '#ffffff'), P.f('phase', 'Phase', 0, -1, 1), P.f('period', 'Period', 1, 0.05, 10)],
  glsl: `vec4 top(vec2 uv){ float k; int t = int(u_kind + 0.5); vec2 p = uv - 0.5;
    if (t == 0) k = uv.x; else if (t == 1) k = uv.y; else if (t == 2) k = length(p * vec2(res.x/res.y, 1.0)) * 2.0; else k = atan(p.y, p.x) / TAU + 0.5;
    k = fract((k + u_phase) / u_period); return vec4(mix(u_a, u_b, k), 1.0); }` });
shaderTop({ type: 'noise', label: 'Noise', group: 'Generators', inputs: [0, 0], help: 'Fractal noise that moves through time.',
  params: [P.f('period', 'Period', 1, 0.01, 20), P.i('harmonics', 'Harmonics', 4, 1, 8), P.f('amp', 'Amplitude', 1, 0, 4), P.f('offset', 'Offset', 0, -1, 1), P.f('speed', 'Speed', 0.2, 0, 10), P.b('mono', 'Monochrome', true), P.xy('translate', 'Translate', [0, 0])],
  glsl: `vec4 top(vec2 uv){ vec2 p = (uv * vec2(res.x/res.y, 1.0) + u_translate) / u_period * 2.0; float z = time * u_speed;
    float a = fbm(p + vec2(z, -z * 0.7), int(u_harmonics)); vec3 c = vec3(a);
    if (u_mono < 0.5) c = vec3(a, fbm(p + 13.1 + z, int(u_harmonics)), fbm(p - 7.7 - z, int(u_harmonics)));
    c = (c - 0.5) * u_amp + 0.5 + u_offset; return vec4(clamp(c, 0.0, 4.0), 1.0); }` });
shaderTop({ type: 'circle', label: 'Circle', group: 'Generators', inputs: [0, 1], help: 'A circle or ring, over its input.',
  params: [P.f('radius', 'Radius', 0.3, 0, 2), P.xy('center', 'Centre', [0, 0]), P.c('fill', 'Fill', '#ffffff'), P.f('fillAlpha', 'Fill alpha', 1), P.c('border', 'Border', '#58a6ff'), P.f('borderWidth', 'Border width', 0, 0, 0.5), P.f('soft', 'Softness', 0.003, 0, 0.5), P.c('bg', 'Background', '#000000'), P.f('bgAlpha', 'Background alpha', 1)],
  glsl: `vec4 top(vec2 uv){ vec2 p = (uv - 0.5 - u_center * 0.5) * vec2(res.x/res.y, 1.0); float d = length(p) - u_radius * 0.5;
    vec4 bg = inCount > 0.5 ? I0(uv) : vec4(u_bg * u_bgAlpha, u_bgAlpha);
    float f = 1.0 - smoothstep(-u_soft, u_soft, d); float b = u_borderWidth > 0.0 ? 1.0 - smoothstep(u_soft, u_soft * 2.0 + 1e-4, abs(d) - u_borderWidth * 0.5) : 0.0;
    vec4 c = mix(bg, vec4(u_fill, 1.0), f * u_fillAlpha); return mix(c, vec4(u_border, 1.0), b); }` });
shaderTop({ type: 'rectangle', label: 'Rectangle', group: 'Generators', inputs: [0, 1], help: 'A rectangle with rounded corners, over its input.',
  params: [P.xy('size', 'Size', [0.5, 0.5]), P.xy('center', 'Centre', [0, 0]), P.f('rotate', 'Rotate', 0, -360, 360), P.f('round', 'Corner radius', 0, 0, 0.5), P.c('fill', 'Fill', '#ffffff'), P.f('soft', 'Softness', 0.002, 0, 0.3), P.c('bg', 'Background', '#000000'), P.f('bgAlpha', 'Background alpha', 1)],
  glsl: `vec4 top(vec2 uv){ vec2 a = vec2(res.x/res.y, 1.0); vec2 p = rot2((uv - 0.5 - u_center * 0.5) * a, -radians(u_rotate));
    vec2 q = abs(p) - u_size * 0.5 * a + u_round; float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_round;
    vec4 bg = inCount > 0.5 ? I0(uv) : vec4(u_bg * u_bgAlpha, u_bgAlpha); return mix(bg, vec4(u_fill, 1.0), 1.0 - smoothstep(-u_soft, u_soft, d)); }` });
shaderTop({ type: 'checker', label: 'Checker', group: 'Generators', inputs: [0, 0], help: 'A checkerboard.', params: [P.f('size', 'Squares across', 8, 1, 200), P.c('a', 'Colour 1', '#ffffff'), P.c('b', 'Colour 2', '#000000')],
  glsl: 'vec4 top(vec2 uv){ vec2 q = floor(uv * vec2(u_size, u_size * res.y / res.x)); return vec4(mod(q.x + q.y, 2.0) < 1.0 ? u_a : u_b, 1.0); }' });

// ---------------------------------------------------------------- filters

shaderTop({ type: 'level', label: 'Level', group: 'Filters', inputs: [1, 1], help: 'Brightness, contrast, gamma, opacity and invert.',
  params: [P.f('bright', 'Brightness', 1, 0, 4), P.f('contrast', 'Contrast', 1, 0, 4), P.f('gamma', 'Gamma', 1, 0.1, 5), P.f('opacity', 'Opacity', 1), P.f('invert', 'Invert', 0), P.f('black', 'Black level', 0, -1, 1)],
  glsl: `vec4 top(vec2 uv){ vec4 c = I0(uv); vec3 v = mix(c.rgb, 1.0 - clamp(c.rgb, 0.0, 1.0), u_invert);
    v = (v - 0.18) * u_contrast + 0.18; v = pow(max(v * u_bright + u_black, 0.0), vec3(1.0 / u_gamma)); return vec4(v, c.a) * u_opacity; }` });
shaderTop({ type: 'hsvadjust', label: 'HSV Adjust', group: 'Filters', inputs: [1, 1], help: 'Shift hue, scale saturation and value.',
  params: [P.f('hue', 'Hue offset', 0, -180, 180), P.f('sat', 'Saturation', 1, 0, 4), P.f('val', 'Value', 1, 0, 4)],
  glsl: 'vec4 top(vec2 uv){ vec4 c = I0(uv); vec3 h = rgb2hsv(max(c.rgb, 0.0)); h.x = fract(h.x + u_hue / 360.0); h.y = clamp(h.y * u_sat, 0.0, 1.0); h.z *= u_val; return vec4(hsv2rgb(h), c.a); }' });
shaderTop({ type: 'blur', label: 'Blur', group: 'Filters', inputs: [1, 1], help: 'Soft blur (size in pixels).', params: [P.f('size', 'Size', 8, 0, 100)],
  glsl: `vec4 top(vec2 uv){ if (u_size < 0.5) return I0(uv); vec4 acc = vec4(0.0); float w = 0.0;
    for (int k = 0; k < 48; k++) { float fk = float(k); float r = sqrt((fk + 0.5) / 48.0); float a = fk * 2.39996; float g = 1.0 - r * 0.6;
      acc += I0(uv + vec2(cos(a), sin(a)) * r * u_size / res) * g; w += g; } return acc / w; }` });
shaderTop({ type: 'edge', label: 'Edge', group: 'Filters', inputs: [1, 1], help: 'Outlines (Sobel).', params: [P.f('strength', 'Strength', 2, 0, 10), P.b('color', 'Keep colour', false)],
  glsl: `vec4 top(vec2 uv){ vec2 p = 1.0 / res; float tl = luma(I0(uv + vec2(-p.x, p.y)).rgb), t = luma(I0(uv + vec2(0.0, p.y)).rgb), tr = luma(I0(uv + p).rgb);
    float l = luma(I0(uv - vec2(p.x, 0.0)).rgb), rr = luma(I0(uv + vec2(p.x, 0.0)).rgb), bl = luma(I0(uv - p).rgb), b = luma(I0(uv - vec2(0.0, p.y)).rgb), br = luma(I0(uv + vec2(p.x, -p.y)).rgb);
    float e = clamp(length(vec2(-tl - 2.0*l - bl + tr + 2.0*rr + br, -tl - 2.0*t - tr + bl + 2.0*b + br)) * u_strength, 0.0, 1.0);
    vec4 c = I0(uv); return u_color > 0.5 ? vec4(c.rgb * e, 1.0) : vec4(vec3(e), 1.0); }` });
shaderTop({ type: 'transform', label: 'Transform', group: 'Filters', inputs: [1, 1], help: 'Move, scale and turn the picture.',
  params: [P.xy('translate', 'Translate', [0, 0]), P.xy('scale', 'Scale', [1, 1]), P.f('rotate', 'Rotate', 0, -360, 360), P.m('extend', 'Outside', [['zero', 'Transparent'], ['hold', 'Hold edge'], ['repeat', 'Repeat'], ['mirror', 'Mirror']]), P.c('bg', 'Background', '#000000')],
  glsl: `vec4 top(vec2 uv){ vec2 a = vec2(res.x/res.y, 1.0); vec2 p = (uv - 0.5 - u_translate * 0.5) * a; p = rot2(p, -radians(u_rotate)) / max(abs(u_scale), vec2(1e-4)) * sign(u_scale + 1e-9);
    vec2 q = p / a + 0.5; int e = int(u_extend + 0.5);
    if (e == 1) q = clamp(q, 0.0, 1.0); else if (e == 2) q = fract(q); else if (e == 3) q = 1.0 - abs(mod(q, 2.0) - 1.0);
    else if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) return vec4(u_bg, 0.0); return I0(q); }` });
shaderTop({ type: 'flip', label: 'Flip', group: 'Filters', inputs: [1, 1], help: 'Mirror horizontally or vertically, or swap axes.', params: [P.b('x', 'Flip X', true), P.b('y', 'Flip Y', false), P.b('flop', 'Swap X and Y', false)],
  glsl: 'vec4 top(vec2 uv){ if (u_flop > 0.5) uv = uv.yx; if (u_x > 0.5) uv.x = 1.0 - uv.x; if (u_y > 0.5) uv.y = 1.0 - uv.y; return I0(uv); }' });
shaderTop({ type: 'crop', label: 'Crop', group: 'Filters', inputs: [1, 1], help: 'Keep a part of the picture (fractions).', params: [P.f('left', 'Left', 0), P.f('right', 'Right', 1), P.f('bottom', 'Bottom', 0), P.f('top', 'Top', 1)],
  glsl: 'vec4 top(vec2 uv){ return I0(vec2(mix(u_left, u_right, uv.x), mix(u_bottom, u_top, uv.y))); }' });
shaderTop({ type: 'threshold', label: 'Threshold', group: 'Filters', inputs: [1, 1], help: 'Black and white by brightness.', params: [P.f('threshold', 'Threshold', 0.3), P.f('soft', 'Softness', 0.02, 0, 0.5), P.b('alpha', 'To alpha', false)],
  glsl: 'vec4 top(vec2 uv){ vec4 c = I0(uv); float k = smoothstep(u_threshold - u_soft, u_threshold + u_soft + 1e-4, luma(c.rgb)); return u_alpha > 0.5 ? vec4(c.rgb, c.a * k) : vec4(vec3(k), 1.0); }' });
shaderTop({ type: 'tile', label: 'Tile', group: 'Filters', inputs: [1, 1], help: 'Repeat the picture.', params: [P.f('x', 'Repeat X', 2, 0.1, 50), P.f('y', 'Repeat Y', 2, 0.1, 50), P.b('mirror', 'Mirror', false)],
  glsl: 'vec4 top(vec2 uv){ vec2 p = uv * vec2(u_x, u_y); vec2 c = floor(p); vec2 q = fract(p); if (u_mirror > 0.5) q = mix(q, 1.0 - q, mod(c, 2.0)); return I0(q); }' });
shaderTop({ type: 'displace', label: 'Displace', group: 'Filters', inputs: [2, 2], help: 'Moves pixels of the first input by the second input (red = x, green = y).', params: [P.f('weight', 'Weight', 0.05, -1, 1), P.f('midpoint', 'Midpoint', 0.5)],
  glsl: 'vec4 top(vec2 uv){ vec2 d = I1(uv).rg - u_midpoint; return I0(uv + d * u_weight); }' });
shaderTop({ type: 'lookup', label: 'Lookup', group: 'Filters', inputs: [2, 2], help: 'Colours the first input by the second (a gradient: brightness picks the colour).', params: [P.f('offset', 'Offset', 0, -1, 1)],
  glsl: 'vec4 top(vec2 uv){ vec4 c = I0(uv); float k = clamp(pow(clamp(luma(c.rgb), 0.0, 1.0), 0.4545) + u_offset, 0.0, 1.0); return vec4(I1(vec2(k, 0.5)).rgb, c.a); }' });
shaderTop({ type: 'mirror', label: 'Mirror', group: 'Filters', inputs: [1, 1], help: 'Kaleidoscope with any number of segments.', params: [P.i('segments', 'Segments', 6, 2, 32), P.f('rotate', 'Rotate', 0, -360, 360)],
  glsl: `vec4 top(vec2 uv){ vec2 a = vec2(res.x/res.y, 1.0); vec2 p = (uv - 0.5) * a; float r = length(p); float an = atan(p.y, p.x) + radians(u_rotate);
    float s = TAU / u_segments; an = abs(mod(an, s) - s * 0.5); return I0(vec2(cos(an), sin(an)) * r / a + 0.5); }` });

// ---------------------------------------------------------------- compositing

shaderTop({ type: 'composite', label: 'Composite', group: 'Compositing', inputs: [2, 4], help: 'Layers inputs with an operation (first input at the bottom).',
  params: [P.m('operand', 'Operation', BLENDS), P.f('opacity', 'Opacity', 1)],
  glsl: `vec4 op2(vec4 b, vec4 t) { int m = int(u_operand + 0.5); t *= u_opacity;
    if (m == 0) return t + b * (1.0 - t.a); if (m == 1) return b + t; if (m == 2) return b * t; if (m == 3) return 1.0 - (1.0 - b) * (1.0 - t);
    if (m == 4) return max(b - t, 0.0); if (m == 5) return abs(b - t); if (m == 6) return max(b, t); if (m == 7) return min(b, t);
    if (m == 8) return (b + t) * 0.5; if (m == 9) return b * t.a; return b * (1.0 - t.a); }
    vec4 top(vec2 uv){ vec4 c = I0(uv); c = op2(c, I1(uv)); if (inCount > 2.5) c = op2(c, I2(uv)); if (inCount > 3.5) c = op2(c, I3(uv)); return c; }` });
shaderTop({ type: 'cross', label: 'Cross', group: 'Compositing', inputs: [2, 2], help: 'Fades from the first input to the second.', params: [P.f('cross', 'Cross', 0.5)],
  glsl: 'vec4 top(vec2 uv){ return mix(I0(uv), I1(uv), u_cross); }' });
shaderTop({ type: 'chromakey', label: 'Chroma Key', group: 'Compositing', inputs: [1, 1], help: 'Keys out a colour (green or blue screen).', params: [P.c('key', 'Key colour', '#00b140'), P.f('tolerance', 'Tolerance', 0.35), P.f('soft', 'Softness', 0.1), P.f('spill', 'Spill removal', 0.6)],
  glsl: `vec2 cbcr(vec3 c){ vec3 g = pow(max(c, 0.0), vec3(0.4545)); return vec2(dot(g, vec3(-0.1146, -0.3854, 0.5)), dot(g, vec3(0.5, -0.4542, -0.0458))); }
    vec4 top(vec2 uv){ vec4 c = I0(uv); float d = distance(cbcr(c.rgb), cbcr(u_key)); float a = smoothstep(u_tolerance * 0.5, u_tolerance * 0.5 + u_soft * 0.5 + 1e-4, d);
    float k = luma(c.rgb); vec3 col = mix(c.rgb, vec3(k) + (c.rgb - vec3(k)) * (1.0 - u_spill * (1.0 - a)), u_spill); return vec4(col * a, c.a * a); }` });

// ---------------------------------------------------------------- pass-through and routing

const passThrough = (type: string, label: string, help: string) => defineOp({
  type, family: 'TOP', label, group: 'Routing', inputs: [1, 1], params: [], help,
  cook: (ctx) => ctx.inputs[0] ?? { tex: null },
});
passThrough('null', 'Null', 'Passes its input on (a tidy place to connect to or reference).');
passThrough('out', 'Out', 'The output of the network: shown by layers, mixer clips and perform mode.');
defineOp({
  type: 'switch', family: 'TOP', label: 'Switch', group: 'Routing', inputs: [1, 4], help: 'Shows one of its inputs.', params: [P.i('index', 'Index', 0, 0, 3)],
  cook: (ctx) => ctx.inputs[Math.max(0, Math.min(ctx.inputs.length - 1, Math.round(Number(ctx.p.index) || 0)))] ?? ctx.inputs[0] ?? { tex: null },
});
defineOp({
  type: 'select', family: 'TOP', label: 'Select', group: 'Routing', inputs: [0, 0], help: 'Shows another TOP anywhere in the network, by name or path.', params: [P.op('top', 'TOP', 'TOP')],
  cook(ctx) {
    const o = ctx.rt.resolve(String(ctx.p.top), ctx.op.id);
    return (o && o.id !== ctx.op.id ? ctx.rt.cook(o.id) : null) ?? { tex: null };
  },
});
defineOp({
  type: 'feedback', family: 'TOP', label: 'Feedback', group: 'Routing', inputs: [1, 1],
  help: 'Last frame of the target TOP (start a feedback loop: input → … → target). The input is shown until the target has drawn once, and when Reset is pulsed.',
  params: [P.op('target', 'Target TOP', 'TOP'), P.pulse('reset', 'Reset')],
  cook(ctx) {
    const inp = ctx.inputs[0];
    const last = ctx.state.data.last as THREE.WebGLRenderTarget | undefined;
    ctx.state.data.target = String(ctx.p.target);
    if (ctx.p.reset) ctx.state.data.have = false;
    if (!last || !ctx.state.data.have) return inp ?? { tex: null };
    return { tex: last.texture, w: last.width, h: last.height, flip: false };
  },
  ...({
    endFrame(rt: NetworkRuntime, op: any, st: OpState) {
      const tgt = rt.resolve(st.data.target ?? '', op.id);
      if (!tgt) return;
      const res = rt.states.get(tgt.id)?.result;
      if (!res?.tex || rt.states.get(tgt.id)?.frame !== rt.frame) return;
      const t = target(st, res.w ?? 1, res.h ?? 1, 'last');
      copy(rt.live.host.renderer, res.tex, t, !!res.flip);
      st.data.have = true;
    },
  } as any),
});

// ---------------------------------------------------------------- effects from the mixer

const effectOptions = (): [string, string][] => EFFECTS.filter((e) => !e.custom).map((e) => [e.id, `${e.group}: ${e.name}`]);

/** Mixer parameter kinds as node parameter kinds (pictures become asset pickers). */
function fxParams(def: { params: { key: string; kind: string; label: string }[]; name: string }, prefix: string): NParam[] {
  return def.params.map((p) => ({
    ...(p as any), key: `${prefix}${p.key}`, page: def.name,
    kind: p.kind === 'choice' ? 'int' : p.kind === 'point' ? 'xy' : p.kind === 'image' ? 'asset' : p.kind,
    ...(p.kind === 'image' ? { assetKind: 'image', default: '' } : {}),
  }) as NParam);
}

function shaderExtra(ctx: CookCtx) {
  const live = ctx.rt.live;
  return {
    image: (a: string) => shaderPicture(live.host.assets.url(a)),
    sound: () => live.audio().shaderTextures(live.frame),
  };
}

defineOp({
  type: 'effect', family: 'TOP', label: 'Effect', group: 'Filters', inputs: [1, 1],
  help: 'Any mixer effect (kaleidoscope, glitch, VHS, halftone, imported ISF and Shadertoy shaders …) as an operator.',
  params: [P.m('fx', 'Effect', effectOptions()), P.f('mix', 'Mix', 1), ...RES_PARAMS],
  ...({
    paramsFor(op: any): NParam[] {
      const def = EFFECT[op.params?.fx ?? EFFECTS[0].id];
      const base = (OPS.effect as any).params as NParam[];
      const head: NParam[] = [{ ...base[0], options: effectOptions() }, base[1]];
      if (!def) return [...head, ...base.slice(2)];
      return [...head, ...fxParams(def, 'fx_'), ...base.slice(2)];
    },
  } as any),
  cook(ctx) {
    const def = EFFECT[String(ctx.p.fx)];
    if (def?.custom) throw new Error('Network effects run in the mixer; inside a network, wire the operators directly');
    const inp = ctx.inputs[0];
    if (!def || !inp?.tex) return inp ?? { tex: null };
    const values: Record<string, any> = {};
    for (const p of def.params) values[p.key] = ctx.p[`fx_${p.key}`] ?? p.default;
    // Effects expect bottom-up textures: flip first when needed.
    let src = inp.tex;
    if (inp.flip) {
      const fl = target(ctx.state, ctx.w, ctx.h, 'flip');
      copy(r(ctx), inp.tex, fl, true);
      src = fl.texture;
    }
    if (def.program) {
      let run = ctx.state.data.runner as ShaderRunner | undefined;
      if (!run || run.prog !== def.program) {
        run?.dispose();
        run = ctx.state.data.runner = new ShaderRunner(def.program);
      }
      const tex = run.render({ r: r(ctx), input: src, w: ctx.w, h: ctx.h, params: values, time: ctx.time, mix: Number(ctx.p.mix ?? 1), ...shaderExtra(ctx) });
      if (run.error) throw new Error(run.error);
      return { tex, w: ctx.w, h: ctx.h, flip: false };
    }
    const m = fxMaterial(def);
    setFxUniforms(m, def, values);
    m.uniforms.tSrc.value = src;
    if (def.feedback) {
      const last = target(ctx.state, ctx.w, ctx.h, 'last');
      m.uniforms.tLast.value = last.texture;
    } else m.uniforms.tLast.value = src;
    m.uniforms.res.value.set(ctx.w, ctx.h);
    m.uniforms.time.value = ctx.time;
    m.uniforms.beat.value = 0;
    m.uniforms.mixAmt.value = Number(ctx.p.mix ?? 1);
    const t = target(ctx.state, ctx.w, ctx.h);
    pass.run(r(ctx), m, t);
    if (def.feedback) copy(r(ctx), t.texture, ctx.state.data.last);
    return { tex: t.texture, w: ctx.w, h: ctx.h, flip: false };
  },
});

// ---------------------------------------------------------------- sources from the mixer

const sourceOptions = (): [string, string][] => GENERATORS.map((g) => [g.id, `${g.group}: ${g.name}`]);

defineOp({
  type: 'mixsource', family: 'TOP', label: 'Mixer source', group: 'Generators', inputs: [0, 0],
  help: 'Any mixer source (plasma, tunnel, starfield, text, imported ISF and Shadertoy shaders …) as an operator.',
  params: [P.m('gen', 'Source', sourceOptions()), ...RES_PARAMS],
  ...({
    paramsFor(op: any): NParam[] {
      const def = GENERATOR[op.params?.gen ?? GENERATORS[0].id];
      const base = (OPS.mixsource as any).params as NParam[];
      const head: NParam[] = [{ ...base[0], options: sourceOptions() }];
      if (!def) return [...head, ...base.slice(1)];
      return [...head, ...fxParams(def, 'g_'), ...base.slice(1)];
    },
  } as any),
  cook(ctx) {
    const def = GENERATOR[String(ctx.p.gen)];
    if (!def) return { tex: null };
    let view = ctx.state.data.view as GeneratorView | undefined;
    if (!view || view.def !== def) {
      view?.dispose();
      view = ctx.state.data.view = new GeneratorView(def);
    }
    const values: Record<string, any> = {};
    for (const p of def.params) values[p.key] = ctx.p[`g_${p.key}`] ?? p.default;
    const t = target(ctx.state, ctx.w, ctx.h);
    const spectrum = def.id === 'spectrum' ? ctx.rt.live.audio().spectrum : null;
    const out = view.render(r(ctx), t, values, ctx.time, 0, spectrum, shaderExtra(ctx));
    if (view.error) throw new Error(view.error);
    return { tex: out.tex, w: ctx.w, h: ctx.h, flip: out.flip };
  },
});

// ---------------------------------------------------------------- your own GLSL

const DEFAULT_GLSL = `// Shadertoy-style: mainImage(out vec4 fragColor, in vec2 fragCoord)
// iTime, iResolution, iChannel0…3 (the wired inputs), u1…u4 (parameters)
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  vec3 col = 0.5 + 0.5 * cos(iTime + uv.xyx + vec3(0, 2, 4));
  fragColor = vec4(col * col, 1.0);
}`;

defineOp({
  type: 'glsl', family: 'TOP', label: 'GLSL', group: 'Generators', inputs: [0, 4],
  help: 'Your own fragment shader (Shadertoy style). Code here or in a Text DAT; iChannel0–3 are the inputs; u1–u4 are parameters.',
  params: [P.code('code', 'Pixel shader', DEFAULT_GLSL, 'GLSL'), P.op('dat', 'Or from Text DAT', 'DAT', 'GLSL'), P.f('u1', 'u1', 0, -10, 10, 'Values'), P.f('u2', 'u2', 0, -10, 10, 'Values'), P.f('u3', 'u3', 0, -10, 10, 'Values'), P.f('u4', 'u4', 0, -10, 10, 'Values'), ...RES_PARAMS],
  cook(ctx) {
    let code = String(ctx.p.code ?? '');
    if (ctx.p.dat) {
      const dat = ctx.rt.resolve(String(ctx.p.dat), ctx.op.id);
      if (dat) code = ctx.rt.cook(dat.id)?.text ?? code;
    }
    const st = ctx.state;
    if (st.data.code !== code) {
      st.data.code = code;
      st.data.mat?.dispose();
      const uniforms = { ...headUniforms(), iTime: { value: 0 }, iResolution: { value: new THREE.Vector3(1, 1, 1) }, iFrame: { value: 0 }, iMouse: { value: new THREE.Vector4() }, u1: { value: 0 }, u2: { value: 0 }, u3: { value: 0 }, u4: { value: 0 } };
      const body = /mainImage\s*\(/.test(code) ? `${code}\nvoid main(){ vec4 c = vec4(0.0); mainImage(c, vUv * iResolution.xy); gl_FragColor = c; }` : code;
      st.data.mat = new THREE.ShaderMaterial({
        uniforms, vertexShader: QUAD_VERT, depthTest: false, depthWrite: false, toneMapped: false,
        fragmentShader: `${HEAD}uniform float iTime; uniform vec3 iResolution; uniform float iFrame; uniform vec4 iMouse; uniform float u1; uniform float u2; uniform float u3; uniform float u4;
#define iChannel0 in0
#define iChannel1 in1
#define iChannel2 in2
#define iChannel3 in3
${body}`,
      });
      st.data.checked = false;
    }
    const m = st.data.mat as THREE.ShaderMaterial;
    bindInputs(m, ctx.inputs);
    m.uniforms.iTime.value = ctx.time;
    m.uniforms.time.value = ctx.time;
    m.uniforms.iFrame.value = ctx.frame;
    (m.uniforms.iResolution.value as THREE.Vector3).set(ctx.w, ctx.h, 1);
    m.uniforms.res.value.set(ctx.w, ctx.h);
    for (const k of ['u1', 'u2', 'u3', 'u4']) m.uniforms[k].value = Number(ctx.p[k]) || 0;
    const t = target(st, ctx.w, ctx.h);
    const rr = r(ctx);
    pass.run(rr, m, t);
    if (!st.data.checked) {
      st.data.checked = true;
      // Compile errors show on the operator.
      const props = (rr.properties.get(m) as any);
      const prog = props?.currentProgram;
      const diag = prog?.diagnostics;
      if (diag && !diag.runnable) {
        const log = diag.fragmentShader?.log || diag.programLog || 'shader does not compile';
        throw new Error(String(log).slice(0, 400));
      }
    }
    return { tex: t.texture, w: ctx.w, h: ctx.h, flip: false };
  },
});

// ---------------------------------------------------------------- text, media, cameras, scenes, compositions

defineOp({
  type: 'text', family: 'TOP', label: 'Text', group: 'Generators', inputs: [0, 1], help: 'Text (several lines), over its input.',
  params: [P.t('text', 'Text', 'Hello'), P.t('font', 'Font', 'Noto Sans'), P.f('size', 'Size', 120, 4, 1000), P.c('color', 'Colour', '#ffffff'), P.c('bg', 'Background', '#000000'), P.f('bgAlpha', 'Background alpha', 0), P.m('align', 'Align', [['center', 'Centre'], ['left', 'Left'], ['right', 'Right']]), P.xy('position', 'Position', [0, 0]), ...RES_PARAMS],
  cook(ctx) {
    const st = ctx.state;
    let c = st.data.canvas as HTMLCanvasElement | undefined;
    if (!c) {
      c = st.data.canvas = document.createElement('canvas');
      st.data.tex = new THREE.CanvasTexture(c);
      st.data.tex.colorSpace = THREE.SRGBColorSpace;
      st.data.tex.flipY = false;
      st.data.tex.minFilter = THREE.LinearFilter;
      st.data.tex.generateMipmaps = false;
    }
    if (c.width !== ctx.w || c.height !== ctx.h) {
      c.width = ctx.w;
      c.height = ctx.h;
      st.data.tex.dispose();
      st.data.tex = new THREE.CanvasTexture(c);
      st.data.tex.colorSpace = THREE.SRGBColorSpace;
      st.data.tex.flipY = false;
      st.data.tex.minFilter = THREE.LinearFilter;
      st.data.tex.generateMipmaps = false;
    }
    const sig = JSON.stringify(ctx.p) + ctx.w + ctx.h;
    if (st.data.sig !== sig) {
      st.data.sig = sig;
      const g = c.getContext('2d')!;
      g.clearRect(0, 0, c.width, c.height);
      if (Number(ctx.p.bgAlpha) > 0) {
        g.globalAlpha = Number(ctx.p.bgAlpha);
        g.fillStyle = ctx.p.bg;
        g.fillRect(0, 0, c.width, c.height);
        g.globalAlpha = 1;
      }
      const size = Number(ctx.p.size) || 100;
      g.font = `700 ${size}px "${ctx.p.font || 'Noto Sans'}", "Noto Sans", sans-serif`;
      g.fillStyle = ctx.p.color;
      g.textAlign = ctx.p.align;
      g.textBaseline = 'middle';
      const lines = String(ctx.p.text ?? '').split('\n');
      const [px, py] = Array.isArray(ctx.p.position) ? ctx.p.position : [0, 0];
      const x = ctx.p.align === 'left' ? c.width * 0.05 : ctx.p.align === 'right' ? c.width * 0.95 : c.width / 2;
      let y = c.height / 2 - ((lines.length - 1) * size * 1.2) / 2 - (py * c.height) / 2;
      for (const line of lines) {
        g.fillText(line, x + (px * c.width) / 2, y);
        y += size * 1.2;
      }
      st.data.tex.needsUpdate = true;
    }
    if (ctx.inputs[0]?.tex) {
      // Over the input.
      const rr = r(ctx);
      const base = target(st, ctx.w, ctx.h, 'base');
      copy(rr, ctx.inputs[0].tex!, base, !!ctx.inputs[0].flip);
      const txt = target(st, ctx.w, ctx.h, 'txt');
      copy(rr, st.data.tex, txt, true);
      const out = target(st, ctx.w, ctx.h);
      blendTex(rr, out, base.texture, txt.texture, 'normal', 1);
      return { tex: out.texture, w: ctx.w, h: ctx.h, flip: false };
    }
    return { tex: st.data.tex, w: ctx.w, h: ctx.h, flip: true };
  },
});

defineOp({
  type: 'moviefilein', family: 'TOP', label: 'Movie File In', group: 'Media', inputs: [0, 0], help: 'A picture or video from the exhibit, playing in time (or at a set position).',
  params: [P.asset('file', 'File', 'image|video'), P.m('play', 'Play', [['loop', 'Loop with time'], ['once', 'Once'], ['index', 'Position (seconds)']]), P.f('speed', 'Speed', 1, -4, 4), P.f('index', 'Position (s)', 0, 0, 3600)],
  cook(ctx) {
    const st = ctx.state;
    const host = ctx.rt.live.host;
    const id = String(ctx.p.file || '');
    const a = host.assets.asset(id);
    if (st.data.file !== id) {
      st.data.file = id;
      st.data.video?.pause();
      st.data.vtex?.dispose();
      st.data.hap?.dispose();
      st.data.video = null;
      st.data.hap = null;
      st.data.img = null;
      if (a?.kind === 'video' && a.codec === 'hap') {
        st.data.hap = new HapPlayer(host.assets.url(id));
      } else if (a?.kind === 'video') {
        st.data.video = host.assets.video(id, false);
        st.data.vtex = new THREE.VideoTexture(st.data.video);
        st.data.vtex.colorSpace = THREE.SRGBColorSpace;
        st.data.vtex.flipY = false;
      } else if (a?.kind === 'image') host.assets.texture(id).then((t) => (st.data.img = t)).catch(() => {});
    }
    if (st.data.img) {
      const im = st.data.img.image as HTMLImageElement;
      return { tex: st.data.img, flip: true, w: im.naturalWidth, h: im.naturalHeight };
    }
    const hap = st.data.hap as HapPlayer | null;
    if (hap) {
      const dur = hap.duration || 1;
      const speed = Number(ctx.p.speed) || 0;
      let t = ctx.time * speed;
      if (ctx.p.play === 'loop') t = ((t % dur) + dur) % dur;
      else if (ctx.p.play === 'once') t = Math.min(Math.max(0, t), dur);
      else t = Number(ctx.p.index) || 0;
      const tex = hap.render(r(ctx), t, ctx.p.play === "index" ? 0 : speed);
      return tex ? { tex, flip: false, w: hap.width, h: hap.height } : { tex: null };
    }
    const v = st.data.video as HTMLVideoElement | null;
    if (!v) return { tex: null };
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 1;
    const speed = Number(ctx.p.speed) || 0;
    let t = ctx.time * speed;
    if (ctx.p.play === 'loop') t = ((t % dur) + dur) % dur;
    else if (ctx.p.play === 'once') t = Math.min(Math.max(0, t), dur);
    else t = Number(ctx.p.index) || 0;
    v.muted = true;
    follow(v, t, ctx.p.play === 'index' ? 0 : speed);
    if (v.readyState < 2) return { tex: null };
    st.data.lin ??= new LinearVideo();
    return { tex: st.data.lin.frame(r(ctx), st.data.vtex, v.videoWidth, v.videoHeight), flip: true, w: v.videoWidth, h: v.videoHeight };
  },
  dispose(st) {
    st.data.video?.pause();
    st.data.vtex?.dispose();
    st.data.hap?.dispose();
    st.data.lin?.dispose();
  },
});

defineOp({
  type: 'fxin', family: 'TOP', label: 'Effect In', group: 'Inputs', inputs: [0, 0],
  help: 'What a mixer layer or clip shows, when this network is used as an effect (Mixer → Effects → Patches → Network). Its output operator gives the result.',
  params: [],
  cook(ctx) {
    const f = ctx.rt.external.get('in');
    return f ? { tex: f.tex, flip: f.flip, w: f.w, h: f.h } : { tex: null };
  },
});

defineOp({
  type: 'fxparams', family: 'CHOP', label: 'Effect Parameters', group: 'Inputs', inputs: [0, 0],
  help: 'The parameters the network effect has in the mixer (A to D, 0–1), as channels a, b, c, d: map them to controllers like any effect parameter.',
  params: [],
  cook(ctx) {
    const v = ctx.rt.externalParams;
    const names = ['a', 'b', 'c', 'd'];
    return { chans: { names, rate: 60, values: names.map((k) => Float32Array.of(Number(v[k] ?? 0) || 0)) } };
  },
});

defineOp({
  type: 'streamin', family: 'TOP', label: 'Stream In', group: 'Inputs', inputs: [0, 0],
  help: 'Live video from another program or computer: OMT, NDI, Spout, Syphon, a WebRTC publisher (OBS), or an output stream (ids such as omt:HOST (Name), spout:Name, webrtc:obs).',
  params: [P.t('stream', 'Stream', ''), ...RES_PARAMS],
  cook(ctx) {
    const id = String(ctx.p.stream || '');
    const st = ctx.state;
    if (st.data.id !== id) {
      st.data.handle?.dispose();
      const s = id ? streamIn(id) : null;
      st.data.id = id;
      st.data.s = s;
      st.data.handle = s ? { dispose: () => releaseStream(s) } : null;
    }
    const s = st.data.s as StreamIn | null;
    if (!s || !s.frames) return { tex: null };
    return { tex: s.tex, flip: true, w: s.w, h: s.h };
  },
});

defineOp({
  type: 'videodevin', family: 'TOP', label: 'Video Device In', group: 'Media', inputs: [0, 0], help: 'A live camera (by name; empty = the default camera).',
  params: [P.t('device', 'Camera', '')],
  cook(ctx) {
    const st = ctx.state;
    const dev = String(ctx.p.device ?? '');
    if (st.data.dev !== dev || !st.data.cam) {
      if (st.data.cam) closeCamera(st.data.dev);
      st.data.dev = dev;
      st.data.cam = openCamera(dev);
      st.data.vtex?.dispose();
      st.data.vtex = new THREE.VideoTexture(st.data.cam.video);
      st.data.vtex.colorSpace = THREE.SRGBColorSpace;
      st.data.vtex.flipY = false;
    }
    const v = st.data.cam.video as HTMLVideoElement;
    if (st.data.cam.error) throw new Error(st.data.cam.error);
    if (v.readyState < 2) return { tex: null };
    st.data.lin ??= new LinearVideo();
    return { tex: st.data.lin.frame(r(ctx), st.data.vtex, v.videoWidth, v.videoHeight), flip: true, w: v.videoWidth, h: v.videoHeight };
  },
  dispose(st) {
    if (st.data.cam) closeCamera(st.data.dev);
    st.data.vtex?.dispose();
    st.data.lin?.dispose();
  },
});

defineOp({
  type: 'scene', family: 'TOP', label: 'Exhibit Scene', group: 'Media', inputs: [0, 0], help: 'An exhibit scene, drawn live (its layers, videos, variables).',
  params: [{ key: 'scene', label: 'Scene', kind: 'text', default: '', help: 'Scene name or id' }],
  cook(ctx) {
    const d = ctx.rt.live.doc();
    const want = String(ctx.p.scene ?? '');
    const s = d?.scenes.find((x) => x.id === want || x.name === want);
    if (!s) return { tex: null };
    const f = ctx.rt.live.sceneTexture(s.id);
    return f ? { tex: f.tex, flip: f.flip, w: f.w, h: f.h } : { tex: null };
  },
});

defineOp({
  type: 'mixer', family: 'TOP', label: 'Mixer Composition', group: 'Media', inputs: [0, 0], help: 'The live picture of a mixer composition.',
  params: [{ key: 'comp', label: 'Composition', kind: 'text', default: '', help: 'Composition name or id' }],
  cook(ctx) {
    const d = ctx.rt.live.doc();
    const want = String(ctx.p.comp ?? '');
    const c = d?.compositions?.find((x) => x.id === want || x.name === want) ?? d?.compositions?.[0];
    if (!c) return { tex: null };
    const f = ctx.rt.live.compTexture(c.id);
    return f ? { tex: f.tex, flip: f.flip, w: f.w, h: f.h } : { tex: null };
  },
});

defineOp({
  type: 'spectrum', family: 'TOP', label: 'Audio Spectrum', group: 'Media', inputs: [0, 0], help: 'The sound spectrum of this computer\'s microphone or line input (128 × 1).',
  params: [],
  cook(ctx) {
    const a = ctx.rt.live.audio(ctx.frame);
    return { tex: a.spectrum, flip: false, w: 128, h: 1 };
  },
});
