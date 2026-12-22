// More TOPs: two-input compositors (Over, Add, Multiply, Subtract, Difference), channel and colour
// tools (Reorder, Monochrome, Luma Key, Matte, Math), the picture's shape and size (Corner Pin,
// Resolution, Fit, Layout), Bloom, Luma Blur, Normal Map, Analyze, Cache, CHOP to TOP, and Stream
// Out (a TOP sent to other programs as a live video stream).

import * as THREE from 'three';
import { defineOp, P, RES_PARAMS, type CookCtx, type CookResult } from './types';
import { shaderTop, target, r, topMaterial, topSource, bindInputs, SHADER_TOP_SOURCES } from './tops';
import { pass, copy, makeTarget } from '../live/gl';
import type { OpState } from './runtime';

const netSize = (ctx: CookCtx): [number, number] => [Number(ctx.p.resw) || ctx.rt.net.resolution[0], Number(ctx.p.resh) || ctx.rt.net.resolution[1]];
const AMOUNT = P.f('amount', 'Amount', 1, 0, 1);

// ---------------------------------------------------------------- two inputs

const two = (type: string, label: string, help: string, expr: string, extra: ReturnType<typeof P.f>[] = []) =>
  shaderTop({ type, label, group: 'Compositing', inputs: [2, 2], help, params: [...extra, AMOUNT],
    glsl: `vec4 top(vec2 uv){ vec4 a = I0(uv); vec4 b = I1(uv); vec4 c; ${expr} return mix(a, c, u_amount); }` });

shaderTop({ type: 'over', label: 'Over', group: 'Compositing', inputs: [2, 2], help: 'The first input over the second (its transparent parts show the second).',
  params: [P.f('opacity', 'Opacity', 1), P.b('swap', 'Second over first', false)],
  glsl: 'vec4 top(vec2 uv){ vec4 a = I0(uv); vec4 b = I1(uv); if (u_swap > 0.5) { vec4 t = a; a = b; b = t; } a *= u_opacity; return a + b * (1.0 - a.a); }' });
two('add', 'Add', 'Adds the two inputs (light on light).', 'c = vec4(a.rgb + b.rgb, max(a.a, b.a));');
two('multiply', 'Multiply', 'Multiplies the two inputs (white keeps, black hides).', 'c = a * b;');
two('subtract', 'Subtract', 'The first input minus the second.', 'c = vec4(max(a.rgb - b.rgb, 0.0), a.a);');
two('difference', 'Difference', 'How much the two inputs differ (black where they are the same).', 'c = vec4(abs(a.rgb - b.rgb), max(a.a, b.a));');

shaderTop({ type: 'matte', label: 'Matte', group: 'Compositing', inputs: [3, 3], help: 'The first input where the third (the matte) is white, the second where it is black.',
  params: [P.m('channel', 'Matte from', [['luma', 'Brightness'], ['alpha', 'Alpha'], ['r', 'Red'], ['g', 'Green'], ['b', 'Blue']]), P.b('invert', 'Invert', false)],
  glsl: `vec4 top(vec2 uv){ vec4 m = I2(uv); int c = int(u_channel + 0.5); float k = c == 0 ? luma(m.rgb) : c == 1 ? m.a : c == 2 ? m.r : c == 3 ? m.g : m.b;
    k = clamp(k, 0.0, 1.0); if (u_invert > 0.5) k = 1.0 - k; return mix(I1(uv), I0(uv), k); }` });

// ---------------------------------------------------------------- channels and colour

const INPUTS: [string, string][] = [['0', 'Input 1'], ['1', 'Input 2'], ['2', 'Input 3'], ['3', 'Input 4']];
const CHANNELS: [string, string][] = [['r', 'Red'], ['g', 'Green'], ['b', 'Blue'], ['a', 'Alpha'], ['luma', 'Brightness'], ['one', '1'], ['zero', '0']];
shaderTop({ type: 'reorder', label: 'Reorder', group: 'Filters', inputs: [1, 4], help: 'Builds a picture from channels of its inputs (red from the second input\'s alpha …).',
  params: (['r', 'g', 'b', 'a'] as const).flatMap((c, i) => [P.m(`${c}in`, `${['Red', 'Green', 'Blue', 'Alpha'][i]} from`, INPUTS), P.m(`${c}ch`, `${['Red', 'Green', 'Blue', 'Alpha'][i]} channel`, CHANNELS, c)]),
  glsl: `vec4 pick(float k, vec2 uv) { int i = int(k + 0.5); if (i == 1) return I1(uv); if (i == 2) return I2(uv); if (i == 3) return I3(uv); return I0(uv); }
    float chan(vec4 c, float k) { int j = int(k + 0.5); if (j == 0) return c.r; if (j == 1) return c.g; if (j == 2) return c.b; if (j == 3) return c.a; if (j == 4) return luma(c.rgb); if (j == 5) return 1.0; return 0.0; }
    vec4 top(vec2 uv){ return vec4(chan(pick(u_rin, uv), u_rch), chan(pick(u_gin, uv), u_gch), chan(pick(u_bin, uv), u_bch), chan(pick(u_ain, uv), u_ach)); }` });

shaderTop({ type: 'monochrome', label: 'Monochrome', group: 'Filters', inputs: [1, 1], help: 'Grey from brightness, the average, the brightest or darkest channel, or one channel.',
  params: [P.m('method', 'Grey from', [['luma', 'Brightness'], ['average', 'Average'], ['max', 'Brightest channel'], ['min', 'Darkest channel'], ['r', 'Red'], ['g', 'Green'], ['b', 'Blue'], ['a', 'Alpha']]),
    P.m('alpha', 'Alpha', [['keep', 'Keep'], ['one', 'Opaque'], ['grey', 'Same as the grey']])],
  glsl: `vec4 top(vec2 uv){ vec4 c = I0(uv); int m = int(u_method + 0.5); float v;
    if (m == 0) v = luma(c.rgb); else if (m == 1) v = (c.r + c.g + c.b) / 3.0; else if (m == 2) v = max(c.r, max(c.g, c.b)); else if (m == 3) v = min(c.r, min(c.g, c.b));
    else if (m == 4) v = c.r; else if (m == 5) v = c.g; else if (m == 6) v = c.b; else v = c.a;
    int a = int(u_alpha + 0.5); return vec4(vec3(v), a == 0 ? c.a : a == 1 ? 1.0 : v); }` });

shaderTop({ type: 'lumakey', label: 'Luma Key', group: 'Compositing', inputs: [1, 1], help: 'Makes dark (or bright) parts transparent.',
  params: [P.f('low', 'Keep above', 0.1), P.f('high', 'Keep below', 1.01, 0, 1.01), P.f('soft', 'Softness', 0.05, 0, 0.5), P.b('invert', 'Invert', false)],
  glsl: `vec4 top(vec2 uv){ vec4 c = I0(uv); float l = luma(c.rgb);
    float k = smoothstep(u_low - u_soft, u_low + u_soft + 1e-4, l) * (1.0 - smoothstep(u_high - u_soft - 1e-4, u_high + u_soft, l));
    if (u_invert > 0.5) k = 1.0 - k; return c * k; }` });

shaderTop({ type: 'mathtop', label: 'Math', group: 'Filters', inputs: [1, 2], help: 'Adds, multiplies and re-ranges pixel values; combines with a second input.',
  params: [P.m('combine', 'With the second input', [['off', 'Off'], ['add', 'Add'], ['subtract', 'Subtract'], ['multiply', 'Multiply'], ['divide', 'Divide'], ['max', 'Maximum'], ['min', 'Minimum'], ['average', 'Average']]),
    P.f('preadd', 'Pre-add', 0, -10, 10), P.f('gain', 'Multiply', 1, -10, 10), P.f('postadd', 'Post-add', 0, -10, 10), P.b('range', 'Map a range', false), P.xy('from', 'From range', [0, 1]), P.xy('to', 'To range', [0, 1]),
    P.b('alpha', 'Also alpha', false), P.b('clamp', 'Clamp 0–1', false)],
  glsl: `vec4 top(vec2 uv){ vec4 c = I0(uv); float a0 = c.a; vec4 d = I1(uv); int m = int(u_combine + 0.5);
    if (inCount > 1.5) { if (m == 1) c += d; else if (m == 2) c -= d; else if (m == 3) c *= d; else if (m == 4) c /= max(d, vec4(1e-5)); else if (m == 5) c = max(c, d); else if (m == 6) c = min(c, d); else if (m == 7) c = (c + d) * 0.5; }
    vec4 v = (c + u_preadd) * u_gain + u_postadd;
    if (u_range > 0.5) { float span = u_from.y - u_from.x; if (abs(span) < 1e-6) span = 1e-6; v = u_to.x + (v - u_from.x) / span * (u_to.y - u_to.x); }
    if (u_clamp > 0.5) v = clamp(v, 0.0, 1.0); if (u_alpha < 0.5) v.a = a0; return v; }` });

// ---------------------------------------------------------------- shape and size

/** The projective map of the unit square onto four corners (row-major 3×3), or null. */
export function squareToQuad(c: [number, number][]): number[] | null {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = c;
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-12) return null;
  const g = (dx3 * dy2 - dx2 * dy3) / det, h = (dx1 * dy3 - dx3 * dy1) / det;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

shaderTop({ type: 'cornerpin', label: 'Corner Pin', group: 'Filters', inputs: [1, 1], help: 'Pins the corners of the picture to four points (0–1 across the output, y up), with perspective.',
  params: [P.xy('bl', 'Bottom left', [0, 0]), P.xy('br', 'Bottom right', [1, 0]), P.xy('tr', 'Top right', [1, 1]), P.xy('tl', 'Top left', [0, 1]), P.c('bg', 'Outside', '#000000'), P.f('bgAlpha', 'Outside alpha', 0)],
  uniforms: () => ({ u_h: { value: new THREE.Matrix3() } }), decls: 'uniform mat3 u_h;',
  prepare(ctx, m) {
    const pt = (k: string, d: [number, number]): [number, number] => (Array.isArray(ctx.p[k]) ? [Number(ctx.p[k][0]) || 0, Number(ctx.p[k][1]) || 0] : d);
    const q = squareToQuad([pt('bl', [0, 0]), pt('br', [1, 0]), pt('tr', [1, 1]), pt('tl', [0, 1])]);
    const mat = m.uniforms.u_h.value as THREE.Matrix3;
    if (!q) mat.identity();
    else {
      mat.set(q[0], q[1], q[2], q[3], q[4], q[5], q[6], q[7], q[8]);
      mat.invert();
    }
  },
  glsl: `vec4 top(vec2 uv){ vec3 q = u_h * vec3(uv, 1.0); if (abs(q.z) < 1e-6) return vec4(u_bg * u_bgAlpha, u_bgAlpha); vec2 s = q.xy / q.z;
    if (q.z < 0.0 || s.x < 0.0 || s.y < 0.0 || s.x > 1.0 || s.y > 1.0) return vec4(u_bg * u_bgAlpha, u_bgAlpha); return I0(s); }` });

shaderTop({ type: 'resolution', label: 'Resolution', group: 'Filters', inputs: [1, 1], help: 'Changes the size of the picture: Width and Height, or a scale of the input.',
  params: [P.f('scale', 'Scale (when no width and height)', 0.5, 0.01, 8), P.m('filter', 'Sampling', [['smooth', 'Smooth'], ['nearest', 'Nearest (blocky)']])],
  size: (ctx) => {
    const inp = ctx.inputs[0];
    const k = Number(ctx.p.scale) || 1;
    const iw = inp?.w ?? ctx.rt.net.resolution[0], ih = inp?.h ?? ctx.rt.net.resolution[1];
    const w = Number(ctx.p.resw) || 0, h = Number(ctx.p.resh) || 0;
    if (w && h) return [w, h];
    if (w) return [w, (w * ih) / iw];
    if (h) return [(h * iw) / ih, h];
    return [iw * k, ih * k];
  },
  glsl: 'vec4 top(vec2 uv){ if (u_filter > 0.5) uv = (floor(uv * inRes0) + 0.5) / inRes0; return I0(uv); }' });

const FIT: [string, string][] = [['fit', 'Fit inside (bars)'], ['fill', 'Fill (crop)'], ['stretch', 'Stretch'], ['native', 'Its own size']];
shaderTop({ type: 'fit', label: 'Fit', group: 'Filters', inputs: [1, 1], help: 'Fits the picture into a size (the network\'s, or Width and Height): inside with bars, filling, stretched or at its own size.',
  params: [P.m('mode', 'Fit', FIT), P.xy('align', 'Align (-1 to 1)', [0, 0]), P.c('bg', 'Bars', '#000000'), P.f('bgAlpha', 'Bars alpha', 1)],
  size: netSize,
  glsl: `vec4 top(vec2 uv){ float ai = inRes0.x / inRes0.y, ao = res.x / res.y; vec2 s = vec2(1.0); int m = int(u_mode + 0.5);
    if (m == 0) s = ai > ao ? vec2(1.0, ao / ai) : vec2(ai / ao, 1.0); else if (m == 1) s = ai > ao ? vec2(ai / ao, 1.0) : vec2(1.0, ao / ai); else if (m == 3) s = inRes0 / res;
    vec2 off = u_align * (1.0 - s) * 0.5; vec2 q = (uv - 0.5 - off) / s + 0.5;
    if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) return vec4(u_bg * u_bgAlpha, u_bgAlpha); return I0(q); }` });

shaderTop({ type: 'layout', label: 'Layout', group: 'Compositing', inputs: [1, 4], help: 'Puts its inputs side by side, one above the other, or in a grid (each fitted into its cell).',
  params: [P.m('mode', 'Arrange', [['row', 'In a row'], ['column', 'In a column'], ['grid', 'In a grid']]), P.f('gap', 'Gap (pixels)', 8, 0, 200), P.c('bg', 'Background', '#000000'), P.f('bgAlpha', 'Background alpha', 1)],
  size: netSize,
  glsl: `vec4 cell(int i, vec2 q, vec2 cellPx) { vec2 ir = i == 0 ? inRes0 : i == 1 ? inRes1 : i == 2 ? inRes2 : inRes3; float ai = ir.x / ir.y, ac = cellPx.x / cellPx.y;
      vec2 s = ai > ac ? vec2(1.0, ac / ai) : vec2(ai / ac, 1.0); vec2 p = (q - 0.5) / s + 0.5;
      if (p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0) return vec4(-1.0);
      return i == 0 ? I0(p) : i == 1 ? I1(p) : i == 2 ? I2(p) : I3(p); }
    vec4 top(vec2 uv){ float n = max(1.0, inCount); int m = int(u_mode + 0.5); float cols = m == 0 ? n : m == 1 ? 1.0 : ceil(sqrt(n)); float rows = ceil(n / cols);
      vec4 bg = vec4(u_bg * u_bgAlpha, u_bgAlpha); vec2 px = uv * res; vec2 cellPx = (res - u_gap * vec2(cols + 1.0, rows + 1.0)) / vec2(cols, rows);
      if (cellPx.x < 1.0 || cellPx.y < 1.0) return bg;
      vec2 fromTop = vec2(px.x, res.y - px.y) - u_gap; vec2 k = floor(fromTop / (cellPx + u_gap)); vec2 inCell = fromTop - k * (cellPx + u_gap);
      if (k.x < 0.0 || k.y < 0.0 || k.x >= cols || k.y >= rows || inCell.x > cellPx.x || inCell.y > cellPx.y) return bg;
      float idx = k.y * cols + k.x; if (idx >= n) return bg;
      vec4 c = cell(int(idx + 0.5), vec2(inCell.x, cellPx.y - inCell.y) / cellPx, cellPx); return c.a < 0.0 ? bg : c + bg * (1.0 - c.a); }` });

// ---------------------------------------------------------------- blurs and surfaces

shaderTop({ type: 'lumablur', label: 'Luma Blur', group: 'Filters', inputs: [2, 2], help: 'Blurs the first input as much as the second input is bright (white: the full size).',
  params: [P.f('size', 'Size (pixels)', 16, 0, 100), P.b('invert', 'Blur where dark', false)],
  glsl: `vec4 top(vec2 uv){ float k = luma(I1(uv).rgb); if (u_invert > 0.5) k = 1.0 - k; float sz = u_size * clamp(k, 0.0, 1.0); if (sz < 0.5) return I0(uv);
    vec4 acc = vec4(0.0); float w = 0.0; for (int i = 0; i < 40; i++) { float fi = float(i); float r = sqrt((fi + 0.5) / 40.0); float a = fi * 2.39996; float g = 1.0 - r * 0.6;
      acc += I0(uv + vec2(cos(a), sin(a)) * r * sz / res) * g; w += g; } return acc / w; }` });

shaderTop({ type: 'normalmap', label: 'Normal Map', group: 'Filters', inputs: [1, 1], help: 'A normal map (for lit materials) from the picture as heights.',
  params: [P.f('strength', 'Strength', 4, 0, 50), P.m('from', 'Height from', [['luma', 'Brightness'], ['alpha', 'Alpha'], ['r', 'Red']])],
  glsl: `float ht(vec2 uv) { vec4 c = I0(uv); int m = int(u_from + 0.5); return m == 0 ? luma(c.rgb) : m == 1 ? c.a : c.r; }
    vec4 top(vec2 uv){ vec2 t = 1.0 / inRes0; float dx = ht(uv + vec2(t.x, 0.0)) - ht(uv - vec2(t.x, 0.0)); float dy = ht(uv + vec2(0.0, t.y)) - ht(uv - vec2(0.0, t.y));
      vec3 n = normalize(vec3(-dx * u_strength, -dy * u_strength, 1.0)); return vec4(n * 0.5 + 0.5, 1.0); }` });

// Bloom: bright parts, blurred at half and quarter size, added back.
const BRIGHT = 'vec4 top(vec2 uv){ vec4 c = I0(uv); float l = luma(c.rgb); float k = smoothstep(u_threshold, u_threshold + u_knee + 1e-4, l); return vec4(c.rgb * k, 1.0); }';
const BLUR9 = `vec4 top(vec2 uv){ vec2 d = u_dir / inRes0; vec4 c = I0(uv) * 0.2270270270;
  c += (I0(uv + d * 1.3846153846) + I0(uv - d * 1.3846153846)) * 0.3162162162; c += (I0(uv + d * 3.2307692308) + I0(uv - d * 3.2307692308)) * 0.0702702703; return c; }`;
const BLOOM_MIX = 'vec4 top(vec2 uv){ vec4 c = I0(uv); vec3 b = I1(uv).rgb * 0.6 + I2(uv).rgb * 0.4; return vec4(c.rgb + b * u_strength * u_tint, c.a); }';
SHADER_TOP_SOURCES.push({ type: 'bloom:bright', source: topSource(BRIGHT, 'uniform float u_threshold; uniform float u_knee;') },
  { type: 'bloom:blur', source: topSource(BLUR9, 'uniform vec2 u_dir;') }, { type: 'bloom:mix', source: topSource(BLOOM_MIX, 'uniform float u_strength; uniform vec3 u_tint;') });
let bloomMats: { bright: THREE.ShaderMaterial; blur: THREE.ShaderMaterial; mix: THREE.ShaderMaterial } | null = null;

defineOp({
  type: 'bloom', family: 'TOP', label: 'Bloom', group: 'Filters', inputs: [1, 1], help: 'A glow around the bright parts of the picture.',
  params: [P.f('threshold', 'Threshold', 0.6), P.f('knee', 'Softness', 0.2, 0, 1), P.f('size', 'Size', 1, 0.1, 4), P.f('strength', 'Strength', 1, 0, 10), P.c('tint', 'Tint', '#ffffff'), ...RES_PARAMS],
  cook(ctx) {
    const inp = ctx.inputs[0];
    if (!inp?.tex) return { tex: null };
    bloomMats ??= {
      bright: topMaterial(BRIGHT, { u_threshold: { value: 0 }, u_knee: { value: 0 } }, 'uniform float u_threshold; uniform float u_knee;'),
      blur: topMaterial(BLUR9, { u_dir: { value: new THREE.Vector2() } }, 'uniform vec2 u_dir;'),
      mix: topMaterial(BLOOM_MIX, { u_strength: { value: 1 }, u_tint: { value: new THREE.Vector3(1, 1, 1) } }, 'uniform float u_strength; uniform vec3 u_tint;'),
    };
    const { bright, blur, mix } = bloomMats;
    const rr = r(ctx), w = ctx.w, h = ctx.h, st = ctx.state;
    const half = target(st, Math.ceil(w / 2), Math.ceil(h / 2), 'h1'), half2 = target(st, Math.ceil(w / 2), Math.ceil(h / 2), 'h2');
    const q = target(st, Math.ceil(w / 4), Math.ceil(h / 4), 'q1'), q2 = target(st, Math.ceil(w / 4), Math.ceil(h / 4), 'q2');
    bright.uniforms.u_threshold.value = Number(ctx.p.threshold);
    bright.uniforms.u_knee.value = Number(ctx.p.knee);
    bindInputs(bright, [inp]);
    pass.run(rr, bright, half);
    const size = Number(ctx.p.size) || 1;
    const blurPass = (src: THREE.WebGLRenderTarget, dst: THREE.WebGLRenderTarget, dir: [number, number]) => {
      bindInputs(blur, [{ tex: src.texture, w: src.width, h: src.height, flip: false }]);
      (blur.uniforms.u_dir.value as THREE.Vector2).set(dir[0] * size, dir[1] * size);
      pass.run(rr, blur, dst);
    };
    blurPass(half, half2, [1, 0]);
    blurPass(half2, half, [0, 1]);
    copy(rr, half.texture, q);
    blurPass(q, q2, [2, 0]);
    blurPass(q2, q, [0, 2]);
    blurPass(q, q2, [3, 0]);
    blurPass(q2, q, [0, 3]);
    mix.uniforms.u_strength.value = Number(ctx.p.strength);
    const c = new THREE.Color(String(ctx.p.tint || '#ffffff'));
    (mix.uniforms.u_tint.value as THREE.Vector3).set(c.r, c.g, c.b);
    bindInputs(mix, [inp, { tex: half.texture, w: half.width, h: half.height }, { tex: q.texture, w: q.width, h: q.height }]);
    const out = target(st, w, h);
    pass.run(rr, mix, out);
    return { tex: out.texture, w, h, flip: false };
  },
});

// ---------------------------------------------------------------- reading pictures back (Analyze, TOP to CHOP)

const REDUCE = `vec4 top(vec2 uv){ vec2 t = 1.0 / inRes0; vec2 base = (floor(uv * res) * u_f + 0.5) * t; int m = int(u_mode + 0.5);
  vec4 acc = m == 1 ? vec4(-1e9) : m == 2 ? vec4(1e9) : vec4(0.0); float n = 0.0;
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) { if (float(x) >= u_f.x || float(y) >= u_f.y) continue;
    vec2 p = base + vec2(float(x), float(y)) * t; if (p.x > 1.0 || p.y > 1.0) continue;
    vec4 c = I0(p); if (m == 1) acc = max(acc, c); else if (m == 2) acc = min(acc, c); else acc += c; n += 1.0; }
  return m == 0 ? acc / max(n, 1.0) : acc; }`;
SHADER_TOP_SOURCES.push({ type: 'analyze:reduce', source: topSource(REDUCE, 'uniform float u_mode; uniform vec2 u_f;') });
let reduceMat: THREE.ShaderMaterial | null = null;

// Shrinking by averages: each output pixel is the average of the source pixels under it, weighted
// by how much of each it covers (the source is at most about 5 times larger), so sizes that do not
// divide evenly are not biased.
const RESAMPLE = `vec4 top(vec2 uv){ vec2 scale = inRes0 / res; vec2 o = floor(uv * res); vec2 a = o * scale; vec2 b = (o + 1.0) * scale;
  vec4 acc = vec4(0.0); float wsum = 0.0;
  for (int y = 0; y < 8; y++) for (int x = 0; x < 8; x++) {
    vec2 t = floor(a) + vec2(float(x), float(y)); if (t.x >= b.x || t.y >= b.y || t.x >= inRes0.x || t.y >= inRes0.y) continue;
    vec2 ov = max(min(b, t + 1.0) - max(a, t), 0.0); float w = ov.x * ov.y; if (w <= 0.0) continue;
    acc += I0((t + 0.5) / inRes0) * w; wsum += w; }
  return wsum > 0.0 ? acc / wsum : vec4(0.0); }`;
SHADER_TOP_SOURCES.push({ type: 'analyze:resample', source: topSource(RESAMPLE) });
let resampleMat: THREE.ShaderMaterial | null = null;

function floatTarget(st: OpState, w: number, h: number, key: string): THREE.WebGLRenderTarget {
  let t = st.data[key] as THREE.WebGLRenderTarget | undefined;
  if (!t || t.width !== w || t.height !== h) {
    t?.dispose();
    t = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, depthBuffer: false });
    t.texture.minFilter = THREE.NearestFilter;
    t.texture.magFilter = THREE.NearestFilter;
    t.texture.generateMipmaps = false;
    st.data[key] = t;
  }
  return t;
}

/**
 * Reads a picture back as RGBA floats, rows from the top. It is first shrunk about 4× per step —
 * averages weighted by area, or the maximum or minimum of each 4 × 4 block: with `exact`, to near
 * `size` and then to exactly `size`; otherwise until it is no larger than `size`, read as it is.
 */
export function readPicture(ctx: CookCtx, inp: CookResult, size: [number, number], mode: 'average' | 'max' | 'min' = 'average', exact = false): { w: number; h: number; data: Float32Array } | null {
  if (!inp.tex) return null;
  reduceMat ??= topMaterial(REDUCE, { u_mode: { value: 0 }, u_f: { value: new THREE.Vector2(4, 4) } }, 'uniform float u_mode; uniform vec2 u_f;');
  resampleMat ??= topMaterial(RESAMPLE);
  const rr = r(ctx), st = ctx.state;
  let src: CookResult = inp;
  let w = Math.max(1, inp.w ?? 1), h = Math.max(1, inp.h ?? 1), step = 0;
  reduceMat.uniforms.u_mode.value = mode === 'max' ? 1 : mode === 'min' ? 2 : 0;
  // Each direction shrinks on its own: a tall, thin read keeps its rows.
  const shrinkX = () => (exact ? w >= size[0] * 4 : w > size[0]), shrinkY = () => (exact ? h >= size[1] * 4 : h > size[1]);
  while ((shrinkX() || shrinkY()) && step < 16) {
    let nw = w, nh = h;
    let m: THREE.ShaderMaterial;
    if (mode === 'average') {
      // Never below the size asked for, and at least 4× smaller (the shader looks at up to 8 pixels).
      if (shrinkX()) nw = Math.max(exact ? size[0] : 1, Math.floor(w / 4));
      if (shrinkY()) nh = Math.max(exact ? size[1] : 1, Math.floor(h / 4));
      m = resampleMat;
    } else {
      const fx = shrinkX() ? 4 : 1, fy = shrinkY() ? 4 : 1;
      nw = Math.max(1, Math.ceil(w / fx));
      nh = Math.max(1, Math.ceil(h / fy));
      (reduceMat.uniforms.u_f.value as THREE.Vector2).set(fx, fy);
      m = reduceMat;
    }
    const t = floatTarget(st, nw, nh, `red${step % 2}`);
    bindInputs(m, [src]);
    m.uniforms.res.value.set(nw, nh);
    pass.run(rr, m, t);
    src = { tex: t.texture, w: nw, h: nh, flip: false };
    w = nw;
    h = nh;
    step++;
  }
  const [ow, oh] = exact ? size : [w, h];
  const out = floatTarget(st, ow, oh, 'read');
  if (exact) {
    bindInputs(resampleMat, [src]);
    resampleMat.uniforms.res.value.set(ow, oh);
    pass.run(rr, resampleMat, out);
  } else copy(rr, src.tex!, out, !!src.flip);
  const data = new Float32Array(ow * oh * 4);
  rr.readRenderTargetPixels(out, 0, 0, ow, oh, data);
  // GL rows go up from the bottom: turn them so row 0 is the top of the picture.
  const row = ow * 4, flipped = new Float32Array(data.length);
  for (let y = 0; y < oh; y++) flipped.set(data.subarray((oh - 1 - y) * row, (oh - y) * row), y * row);
  return { w: ow, h: oh, data: flipped };
}

defineOp({
  type: 'analyze', family: 'TOP', label: 'Analyze', group: 'Filters', inputs: [1, 1], help: 'One pixel: the average, brightest or darkest colour of the picture (read it with a TOP to CHOP).',
  params: [P.m('mode', 'Find', [['average', 'Average'], ['max', 'Maximum (each channel)'], ['min', 'Minimum (each channel)']])],
  cook(ctx) {
    const inp = ctx.inputs[0];
    if (!inp?.tex) return { tex: null };
    const mode = ctx.p.mode === 'max' ? 'max' : ctx.p.mode === 'min' ? 'min' : 'average';
    const pic = readPicture(ctx, inp, [8, 8], mode);
    if (!pic) return { tex: null };
    const v = [0, 0, 0, 0];
    const n = pic.w * pic.h;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 4; k++) {
        const x = pic.data[i * 4 + k];
        if (i === 0) v[k] = x;
        else v[k] = mode === 'max' ? Math.max(v[k], x) : mode === 'min' ? Math.min(v[k], x) : v[k] + x;
      }
    }
    if (mode === 'average') for (let k = 0; k < 4; k++) v[k] /= n;
    let tex = ctx.state.data.px as THREE.DataTexture | undefined;
    if (!tex) {
      tex = ctx.state.data.px = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
    }
    (tex.image.data as Float32Array).set(v);
    tex.needsUpdate = true;
    ctx.state.data.value = v;
    return { tex, w: 1, h: 1, flip: false };
  },
  dispose(st) {
    st.data.px?.dispose();
  },
});

// ---------------------------------------------------------------- Cache

const ENCODE = 'vec4 top(vec2 uv){ vec4 c = I0(uv); return vec4(pow(max(c.rgb, 0.0), vec3(1.0 / 2.2)), c.a); }';
const DECODE = 'vec4 top(vec2 uv){ vec4 c = I0(uv); return vec4(pow(c.rgb, vec3(2.2)), c.a); }';
SHADER_TOP_SOURCES.push({ type: 'cache:encode', source: topSource(ENCODE) }, { type: 'cache:decode', source: topSource(DECODE) });
let codec: { enc: THREE.ShaderMaterial; dec: THREE.ShaderMaterial } | null = null;

defineOp({
  type: 'cache', family: 'TOP', label: 'Cache', group: 'Routing', inputs: [1, 1],
  help: 'Keeps the last frames of its input and shows one of them (0 = now): delays, freezes and time echoes. Each frame of 1920 × 1080 takes 8 MB of video memory.',
  params: [P.i('length', 'Frames kept', 30, 1, 240), P.i('index', 'Frames ago', 10, 0, 239), P.b('active', 'Recording', true), P.pulse('clear', 'Clear')],
  cook(ctx) {
    const inp = ctx.inputs[0];
    const st = ctx.state.data;
    const n = Math.max(1, Math.min(240, Math.round(Number(ctx.p.length) || 1)));
    const w = inp?.w ?? ctx.w, h = inp?.h ?? ctx.h;
    let ring = st.ring as THREE.WebGLRenderTarget[] | undefined;
    if (!ring || ring.length !== n || ring[0].width !== w || ring[0].height !== h || ctx.p.clear) {
      ring?.forEach((t) => t.dispose());
      ring = st.ring = Array.from({ length: n }, () => makeTarget(w, h, false));
      st.head = -1;
      st.filled = 0;
    }
    codec ??= { enc: topMaterial(ENCODE), dec: topMaterial(DECODE) };
    const rr = r(ctx);
    if (ctx.p.active && inp?.tex) {
      st.head = (st.head + 1) % n;
      bindInputs(codec.enc, [inp]);
      pass.run(rr, codec.enc, ring[st.head]);
      st.filled = Math.min(n, st.filled + 1);
    }
    if (st.head < 0 || !st.filled) return inp ?? { tex: null };
    const back = Math.min(st.filled - 1, Math.max(0, Math.round(Number(ctx.p.index) || 0)));
    const slot = ring[(st.head - back + n) % n];
    bindInputs(codec.dec, [{ tex: slot.texture, w, h, flip: false }]);
    const out = target(ctx.state, w, h);
    pass.run(rr, codec.dec, out);
    return { tex: out.texture, w, h, flip: false };
  },
  dispose(st) {
    (st.data.ring as THREE.WebGLRenderTarget[] | undefined)?.forEach((t) => t.dispose());
  },
});

// ---------------------------------------------------------------- CHOP to TOP

defineOp({
  type: 'choptop', family: 'TOP', label: 'CHOP to', group: 'Generators', inputs: [0, 1],
  help: 'Channels as a picture: one row per channel (samples across), or red, green, blue and alpha from the first four channels. Wire a CHOP in or name one.',
  params: [P.op('chop', 'CHOP', 'CHOP'), P.m('layout', 'Pixels', [['rows', 'A row per channel (grey)'], ['rgba', 'Red, green, blue, alpha from channels 1–4']])],
  cook(ctx) {
    let c = ctx.inputs[0]?.chans;
    if (ctx.p.chop) {
      const o = ctx.rt.resolve(String(ctx.p.chop), ctx.op.id);
      c = o && o.id !== ctx.op.id ? ctx.rt.cook(o.id)?.chans : undefined;
    }
    if (!c || !c.names.length) return { tex: null };
    const samples = Math.min(16384, Math.max(1, ...c.values.map((v) => v.length)));
    const rgba = ctx.p.layout === 'rgba';
    const w = samples, h = rgba ? 1 : Math.min(256, c.names.length);
    let tex = ctx.state.data.tex as THREE.DataTexture | undefined;
    if (!tex || tex.image.width !== w || tex.image.height !== h) {
      tex?.dispose();
      tex = ctx.state.data.tex = new THREE.DataTexture(new Float32Array(w * h * 4), w, h, THREE.RGBAFormat, THREE.FloatType);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
    }
    const data = tex.image.data as Float32Array;
    const at = (ch: number, i: number) => {
      const v = c!.values[ch];
      return v ? v[Math.min(i, v.length - 1)] ?? 0 : 0;
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        if (rgba) {
          data[o] = at(0, x);
          data[o + 1] = c.names.length > 1 ? at(1, x) : at(0, x);
          data[o + 2] = c.names.length > 2 ? at(2, x) : at(0, x);
          data[o + 3] = c.names.length > 3 ? at(3, x) : 1;
        } else {
          const v = at(y, x);
          data[o] = data[o + 1] = data[o + 2] = v;
          data[o + 3] = 1;
        }
      }
    }
    tex.needsUpdate = true;
    // Row 0 is the first channel, at the top.
    return { tex, w, h, flip: true };
  },
  dispose(st) {
    st.data.tex?.dispose();
  },
});

// ---------------------------------------------------------------- Stream Out

export const STREAM_PROTOCOLS: [string, string][] = [['omt', 'OMT'], ['ndi', 'NDI'], ['spout', 'Spout (Windows)'], ['syphon', 'Syphon (macOS)'], ['v4l2', 'Video device (Linux)']];

defineOp({
  type: 'streamout', family: 'TOP', label: 'Stream Out', group: 'Outputs', inputs: [1, 1],
  help: 'Sends its input as a live video stream other programs and computers can receive (OMT, NDI, Spout, Syphon), and WebRTC players can pull. The computer that runs the exhibit sends it.',
  params: [P.t('name', 'Stream name', ''), P.b('active', 'Sending', true), ...STREAM_PROTOCOLS.map(([k, l]) => P.b(`send_${k}`, l, k === 'omt')), P.f('fps', 'Frames per second', 30, 1, 60), ...RES_PARAMS],
  cook: (ctx) => ctx.inputs[0] ?? { tex: null },
});
