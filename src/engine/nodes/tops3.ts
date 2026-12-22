// Still more TOPs: colour and channel tools (Channel Mix, HSV ↔ RGB, Luma Level, RGB Key, Function),
// blends (Screen, Under, Inside, Outside, Layer Mix), filters (Anti-alias, Convolve, Emboss, Sharpen,
// Slope, Pixelate, Posterize, Dither, Vignette, Radial and Directional Blur, Chromatic, Lens,
// Remap), projections for domes and panoramas, generators (Line, Polygon, Pattern, Cells, Four
// Corners), and TOPs that keep pictures over time (GLSL Multi, Time Machine, Optical Flow, Movie
// File Out).

import * as THREE from 'three';
import { defineOp, P, RES_PARAMS, type CookCtx } from './types';
import { shaderTop, target, r, headUniforms, bindInputs, HEAD, SHADER_TOP_SOURCES, TO_SRGB } from './tops';
import { pass, QUAD_VERT } from '../live/gl';

const AMOUNT = P.f('amount', 'Amount', 1, 0, 1);
const gen = (ctx: CookCtx): [number, number] => [Number(ctx.p.resw) || ctx.rt.net.resolution[0], Number(ctx.p.resh) || ctx.rt.net.resolution[1]];

// ---------------------------------------------------------------- colour and channels

shaderTop({ type: 'channelmix', label: 'Channel Mix', group: 'Filters', inputs: [1, 1], help: 'Each output channel as a mix of the input\'s red, green and blue (rows of a matrix), plus an offset.',
  params: [P.xyz('rrow', 'Red from (r g b)', [1, 0, 0]), P.xyz('grow', 'Green from (r g b)', [0, 1, 0]), P.xyz('brow', 'Blue from (r g b)', [0, 0, 1]), P.xyz('offset', 'Add', [0, 0, 0])],
  glsl: 'vec4 top(vec2 uv){ vec4 c = I0(uv); return vec4(dot(c.rgb, u_rrow), dot(c.rgb, u_grow), dot(c.rgb, u_brow), c.a) + vec4(u_offset, 0.0); }' });

shaderTop({ type: 'rgbtohsv', label: 'RGB to HSV', group: 'Filters', inputs: [1, 1], help: 'Red, green, blue become hue, saturation, value (to work on them with other TOPs).', params: [],
  glsl: 'vec4 top(vec2 uv){ vec4 c = I0(uv); return vec4(rgb2hsv(c.rgb), c.a); }' });

shaderTop({ type: 'hsvtorgb', label: 'HSV to RGB', group: 'Filters', inputs: [1, 1], help: 'Hue, saturation, value (red, green, blue of the input) back to colours.', params: [],
  glsl: 'vec4 top(vec2 uv){ vec4 c = I0(uv); return vec4(hsv2rgb(vec3(fract(c.r), c.g, c.b)), c.a); }' });

shaderTop({ type: 'lumalevel', label: 'Luma Level', group: 'Filters', inputs: [1, 1], help: 'Levels on brightness only (black and white point, gamma), keeping colours.',
  params: [P.f('black', 'Black point', 0), P.f('white', 'White point', 1), P.f('gamma', 'Gamma', 1, 0.1, 5), P.f('sat', 'Saturation', 1, 0, 3)],
  glsl: `vec4 top(vec2 uv){ vec4 c = I0(uv); float l = luma(c.rgb); float n = clamp((l - u_black) / max(u_white - u_black, 1e-4), 0.0, 1.0); n = pow(n, 1.0 / max(u_gamma, 0.01));
    vec3 k = l > 1e-5 ? c.rgb * (n / l) : vec3(n); return vec4(mix(vec3(luma(k)), k, u_sat), c.a); }` });

shaderTop({ type: 'rgbkey', label: 'RGB Key', group: 'Compositing', inputs: [1, 1], help: 'Transparent where red, green and blue are all inside their ranges.',
  params: [P.xy('rrange', 'Red range', [0, 0.3]), P.xy('grange', 'Green range', [0.6, 1]), P.xy('brange', 'Blue range', [0, 0.3]), P.f('soft', 'Softness', 0.05, 0, 0.5), P.b('invert', 'Invert', false)],
  glsl: `float inr(float v, vec2 r){ return smoothstep(r.x - u_soft, r.x + 1e-4, v) * (1.0 - smoothstep(r.y - 1e-4, r.y + u_soft, v)); }
    vec4 top(vec2 uv){ vec4 c = I0(uv); float k = inr(c.r, u_rrange) * inr(c.g, u_grange) * inr(c.b, u_brange); if (u_invert > 0.5) k = 1.0 - k; return c * (1.0 - k); }` });

shaderTop({ type: 'functiontop', label: 'Function', group: 'Filters', inputs: [1, 1], help: 'A function of every pixel value: sine, power, logarithm, step …',
  params: [P.m('fn', 'Function', [['sin', 'Sine'], ['cos', 'Cosine'], ['pow', 'Power'], ['exp', 'Exponential'], ['log', 'Logarithm'], ['sqrt', 'Square root'], ['abs', 'Absolute'], ['fract', 'Fraction'], ['step', 'Step'], ['smooth', 'Smooth step'], ['invert', '1 − x'], ['square', 'x²']]),
    P.f('freq', 'Multiply first', 1, -50, 50), P.f('exponent', 'Exponent / edge', 2, -10, 10), P.b('alpha', 'Also alpha', false)],
  glsl: `vec4 f(vec4 x){ int m = int(u_fn + 0.5); x *= u_freq;
    if (m == 0) return sin(x); if (m == 1) return cos(x); if (m == 2) return pow(abs(x), vec4(u_exponent)); if (m == 3) return exp(x); if (m == 4) return log(max(x, vec4(1e-6)));
    if (m == 5) return sqrt(max(x, vec4(0.0))); if (m == 6) return abs(x); if (m == 7) return fract(x); if (m == 8) return step(vec4(u_exponent), x); if (m == 9) return smoothstep(vec4(0.0), vec4(max(u_exponent, 1e-4)), x);
    if (m == 10) return 1.0 - x; return x * x; }
    vec4 top(vec2 uv){ vec4 c = I0(uv); vec4 v = f(c); if (u_alpha < 0.5) v.a = c.a; return v; }` });

// ---------------------------------------------------------------- blends

const blend2 = (type: string, label: string, help: string, expr: string) =>
  shaderTop({ type, label, group: 'Compositing', inputs: [2, 2], help, params: [AMOUNT],
    glsl: `vec4 top(vec2 uv){ vec4 a = I0(uv); vec4 b = I1(uv); vec4 c; ${expr} return mix(a, c, u_amount); }` });
blend2('screen', 'Screen', 'Brightens: 1 − (1 − a)(1 − b), never darker than either input.', 'c = vec4(1.0 - (1.0 - a.rgb) * (1.0 - b.rgb), max(a.a, b.a));');
blend2('under', 'Under', 'The first input under the second (the second\'s transparent parts show the first).', 'c = b + a * (1.0 - b.a);');
blend2('inside', 'Inside', 'The first input only where the second is opaque.', 'c = a * b.a;');
blend2('outside', 'Outside', 'The first input only where the second is transparent.', 'c = a * (1.0 - b.a);');

const MODES: [string, string][] = [['normal', 'Normal'], ['add', 'Add'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'], ['difference', 'Difference'], ['lighten', 'Lighten'], ['darken', 'Darken']];
shaderTop({ type: 'layermix', label: 'Layer Mix', group: 'Compositing', inputs: [2, 4], help: 'Layers its inputs like an editing program: each layer above the first with its own blend mode and opacity.',
  params: [1, 2, 3].flatMap((i) => [P.m(`mode${i}`, `Layer ${i + 1} mode`, MODES), P.f(`op${i}`, `Layer ${i + 1} opacity`, 1)]),
  glsl: `vec3 blendc(vec3 a, vec3 b, float m) { int k = int(m + 0.5);
      if (k == 1) return a + b; if (k == 2) return a * b; if (k == 3) return 1.0 - (1.0 - a) * (1.0 - b);
      if (k == 4) return mix(2.0 * a * b, 1.0 - 2.0 * (1.0 - a) * (1.0 - b), step(0.5, a)); if (k == 5) return abs(a - b); if (k == 6) return max(a, b); if (k == 7) return min(a, b); return b; }
    vec4 layer(vec4 base, vec4 l, float m, float o) { float a = l.a * o; return vec4(mix(base.rgb, blendc(base.rgb, l.rgb, m), a), base.a + a * (1.0 - base.a)); }
    vec4 top(vec2 uv){ vec4 c = I0(uv); c = layer(c, I1(uv), u_mode1, u_op1); if (inCount > 2.5) c = layer(c, I2(uv), u_mode2, u_op2); if (inCount > 3.5) c = layer(c, I3(uv), u_mode3, u_op3); return c; }` });

// ---------------------------------------------------------------- filters

shaderTop({ type: 'antialias', label: 'Anti-alias', group: 'Filters', inputs: [1, 1], help: 'Smooths jagged edges (FXAA): for 3D renders and drawn lines.', params: [P.f('strength', 'Strength', 1)],
  glsl: `vec4 top(vec2 uv){ vec2 px = 1.0 / res; vec4 c = I0(uv);
    float n = luma(I0(uv + vec2(0.0, px.y)).rgb), s = luma(I0(uv - vec2(0.0, px.y)).rgb), e = luma(I0(uv + vec2(px.x, 0.0)).rgb), w = luma(I0(uv - vec2(px.x, 0.0)).rgb), m = luma(c.rgb);
    float hi = max(max(max(n, s), max(e, w)), m), lo = min(min(min(n, s), min(e, w)), m);
    if (hi - lo < max(0.0312, 0.125 * hi)) return c;
    vec2 g = vec2(e - w, n - s); vec2 dir = normalize(vec2(-g.y, g.x) + 1e-6) * px;
    vec4 a = 0.5 * (I0(uv - dir * 0.5) + I0(uv + dir * 0.5));
    vec4 b = 0.5 * a + 0.25 * (I0(uv - dir * 1.5) + I0(uv + dir * 1.5));
    float lb = luma(b.rgb); return mix(c, (lb < lo || lb > hi) ? a : b, u_strength); }` });

shaderTop({ type: 'convolve', label: 'Convolve', group: 'Filters', inputs: [1, 1], help: 'A 3 × 3 filter kernel: sharpen, outline, emboss, blur or your own nine numbers.',
  params: [P.m('kernel', 'Kernel', [['sharpen', 'Sharpen'], ['outline', 'Outline'], ['emboss', 'Emboss'], ['blur', 'Box blur'], ['gauss', 'Gaussian'], ['custom', 'Own (below)']]),
    P.xyz('k0', 'Top row', [0, 0, 0]), P.xyz('k1', 'Middle row', [0, 1, 0]), P.xyz('k2', 'Bottom row', [0, 0, 0]), P.f('scale', 'Multiply', 1, -10, 10), P.f('bias', 'Add', 0, -1, 1), P.f('step', 'Step (pixels)', 1, 0.5, 8)],
  glsl: `vec4 top(vec2 uv){ int k = int(u_kernel + 0.5); vec3 r0 = u_k0, r1 = u_k1, r2 = u_k2;
    if (k == 0) { r0 = vec3(0.0, -1.0, 0.0); r1 = vec3(-1.0, 5.0, -1.0); r2 = r0; }
    else if (k == 1) { r0 = vec3(-1.0); r1 = vec3(-1.0, 8.0, -1.0); r2 = vec3(-1.0); }
    else if (k == 2) { r0 = vec3(-2.0, -1.0, 0.0); r1 = vec3(-1.0, 1.0, 1.0); r2 = vec3(0.0, 1.0, 2.0); }
    else if (k == 3) { r0 = vec3(1.0 / 9.0); r1 = r0; r2 = r0; }
    else if (k == 4) { r0 = vec3(1.0, 2.0, 1.0) / 16.0; r1 = vec3(2.0, 4.0, 2.0) / 16.0; r2 = r0; }
    vec2 d = u_step / res; vec4 s = vec4(0.0);
    s += I0(uv + vec2(-d.x, d.y)) * r0.x + I0(uv + vec2(0.0, d.y)) * r0.y + I0(uv + d) * r0.z;
    s += I0(uv + vec2(-d.x, 0.0)) * r1.x + I0(uv) * r1.y + I0(uv + vec2(d.x, 0.0)) * r1.z;
    s += I0(uv - d) * r2.x + I0(uv + vec2(0.0, -d.y)) * r2.y + I0(uv + vec2(d.x, -d.y)) * r2.z;
    vec4 o = s * u_scale + u_bias; o.a = I0(uv).a; return o; }` });

shaderTop({ type: 'emboss', label: 'Emboss', group: 'Filters', inputs: [1, 1], help: 'Relief: the picture as if pressed into metal, lit from an angle.',
  params: [P.f('angle', 'Light from (degrees)', 135, 0, 360), P.f('strength', 'Strength', 2, 0, 20), P.f('dist', 'Distance (pixels)', 1, 0.5, 10), P.b('colour', 'Keep colours', false)],
  glsl: `vec4 top(vec2 uv){ float a = radians(u_angle); vec2 d = vec2(cos(a), sin(a)) * u_dist / res;
    float h = luma(I0(uv - d).rgb) - luma(I0(uv + d).rgb); vec4 c = I0(uv);
    vec3 e = vec3(0.5 + h * u_strength); return vec4(u_colour > 0.5 ? c.rgb * e * 2.0 : e, c.a); }` });

shaderTop({ type: 'sharpen', label: 'Sharpen', group: 'Filters', inputs: [1, 1], help: 'Crisper detail (unsharp mask): the picture plus its difference from a blurred copy.',
  params: [P.f('amount', 'Amount', 1, 0, 5), P.f('radius', 'Radius (pixels)', 1.5, 0.5, 10), P.f('threshold', 'Ignore below', 0, 0, 0.5)],
  glsl: `vec4 top(vec2 uv){ vec2 d = u_radius / res; vec4 c = I0(uv);
    vec4 b = (I0(uv + vec2(d.x, 0.0)) + I0(uv - vec2(d.x, 0.0)) + I0(uv + vec2(0.0, d.y)) + I0(uv - vec2(0.0, d.y))) * 0.125
      + (I0(uv + d) + I0(uv - d) + I0(uv + vec2(d.x, -d.y)) + I0(uv + vec2(-d.x, d.y))) * 0.0625 + c * 0.25;
    vec4 diff = c - b; diff *= step(u_threshold, abs(luma(diff.rgb))); return vec4(c.rgb + diff.rgb * u_amount, c.a); }` });

shaderTop({ type: 'slopetop', label: 'Slope', group: 'Filters', inputs: [1, 1], help: 'How fast brightness changes: red = across, green = down the picture (0.5 = flat); for normal maps and flow.',
  params: [P.f('gain', 'Gain', 4, 0, 100)],
  glsl: `vec4 top(vec2 uv){ vec2 d = 1.0 / res; float x = luma(I0(uv + vec2(d.x, 0.0)).rgb) - luma(I0(uv - vec2(d.x, 0.0)).rgb);
    float y = luma(I0(uv + vec2(0.0, d.y)).rgb) - luma(I0(uv - vec2(0.0, d.y)).rgb); return vec4(0.5 + 0.5 * vec2(x, y) * u_gain, 0.5, 1.0); }` });

shaderTop({ type: 'pixelate', label: 'Pixelate', group: 'Filters', inputs: [1, 1], help: 'Big square pixels (mosaic).',
  params: [P.f('size', 'Block size (pixels)', 16, 1, 512), P.b('round', 'Round dots', false)],
  glsl: `vec4 top(vec2 uv){ vec2 b = max(u_size, 1.0) / res; vec2 cell = (floor(uv / b) + 0.5) * b; vec4 c = I0(cell);
    if (u_round > 0.5) { vec2 q = (uv - cell) / b; c *= step(length(q), 0.5); } return c; }` });

shaderTop({ type: 'posterize', label: 'Posterize', group: 'Filters', inputs: [1, 1], help: 'Fewer colour levels (flat poster colours).',
  params: [P.i('levels', 'Levels', 4, 2, 64), P.f('gamma', 'Gamma', 1, 0.2, 5)],
  glsl: `vec4 top(vec2 uv){ vec4 c = I0(uv); vec3 g = pow(max(c.rgb, 0.0), vec3(u_gamma)); float n = max(u_levels - 1.0, 1.0);
    return vec4(pow(floor(g * n + 0.5) / n, vec3(1.0 / u_gamma)), c.a); }` });

shaderTop({ type: 'dither', label: 'Dither', group: 'Filters', inputs: [1, 1], help: 'Ordered dithering to a few levels (retro screens, e-paper look).',
  params: [P.i('levels', 'Levels', 2, 2, 32), P.f('scale', 'Pattern size', 1, 1, 16), P.b('mono', 'Black and white', false)],
  glsl: `float bayer(vec2 p){ p = floor(mod(p, 4.0)); float x = p.x, y = p.y;
      float v = mod(x, 2.0) * 8.0 + mod(y, 2.0) * 4.0 - mod(x, 2.0) * mod(y, 2.0) * 8.0 + floor(x / 2.0) * 2.0 + floor(y / 2.0) * 1.0 - floor(x / 2.0) * floor(y / 2.0) * 2.0;
      return (v + 0.5) / 16.0; }
    vec4 top(vec2 uv){ vec4 c = I0(uv); if (u_mono > 0.5) c.rgb = vec3(luma(c.rgb)); float n = u_levels - 1.0; float t = bayer(uv * res / u_scale) - 0.5;
    return vec4(floor(c.rgb * n + 0.5 + t) / n, c.a); }` });

shaderTop({ type: 'vignette', label: 'Vignette', group: 'Filters', inputs: [1, 1], help: 'Darker (or coloured) towards the edges.',
  params: [P.f('size', 'Size', 0.75, 0, 1.5), P.f('soft', 'Softness', 0.45, 0.01, 1.5), P.c('color', 'Colour', '#000000'), P.b('round', 'Round (ignore the picture\'s shape)', false)],
  glsl: `vec4 top(vec2 uv){ vec2 p = uv - 0.5; if (u_round > 0.5) p.x *= res.x / res.y; float d = length(p) * 1.4142;
    float k = smoothstep(u_size, u_size - u_soft, d); vec4 c = I0(uv); return vec4(mix(u_color, c.rgb, k), c.a); }` });

shaderTop({ type: 'radialblur', label: 'Radial Blur', group: 'Filters', inputs: [1, 1], help: 'Zooms (or spins) the picture into a blur from a centre.',
  params: [P.xy('center', 'Centre', [0.5, 0.5]), P.f('amount', 'Amount', 0.15, 0, 1), P.m('kind', 'Kind', [['zoom', 'Zoom'], ['spin', 'Spin']])],
  glsl: `vec4 top(vec2 uv){ vec4 s = vec4(0.0); vec2 d = uv - u_center;
    for (int i = 0; i < 32; i++) { float t = float(i) / 31.0; vec2 q;
      if (u_kind > 0.5) q = u_center + rot2(d, (t - 0.5) * u_amount * 2.0); else q = u_center + d * (1.0 - u_amount * t);
      s += I0(q); } return s / 32.0; }` });

shaderTop({ type: 'directionalblur', label: 'Directional Blur', group: 'Filters', inputs: [1, 1], help: 'Motion blur along a direction.',
  params: [P.f('angle', 'Angle (degrees)', 0, 0, 360), P.f('length', 'Length (pixels)', 24, 0, 400)],
  glsl: `vec4 top(vec2 uv){ float a = radians(u_angle); vec2 d = vec2(cos(a), sin(a)) * u_length / res; vec4 s = vec4(0.0);
    for (int i = 0; i < 32; i++) s += I0(uv + d * (float(i) / 31.0 - 0.5)); return s / 32.0; }` });

shaderTop({ type: 'chromatic', label: 'Chromatic', group: 'Filters', inputs: [1, 1], help: 'Splits red and blue apart like a cheap lens (more towards the edges).',
  params: [P.f('amount', 'Amount (pixels)', 6, 0, 100), P.b('radial', 'From the centre', true), P.f('angle', 'Angle (degrees)', 0, 0, 360)],
  glsl: `vec4 top(vec2 uv){ vec2 d = u_radial > 0.5 ? (uv - 0.5) * 2.0 : vec2(cos(radians(u_angle)), sin(radians(u_angle))); d *= u_amount / res;
    vec4 c = I0(uv); return vec4(I0(uv + d).r, c.g, I0(uv - d).b, c.a); }` });

shaderTop({ type: 'lens', label: 'Lens', group: 'Filters', inputs: [1, 1], help: 'Barrel or pincushion distortion (and taking it out of a camera picture).',
  params: [P.f('k1', 'Bend (k1)', 0.2, -1, 1), P.f('k2', 'Outer bend (k2)', 0, -1, 1), P.f('zoom', 'Zoom', 1, 0.2, 4), P.b('undo', 'Undo the distortion', false)],
  glsl: `vec4 top(vec2 uv){ vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0) / u_zoom; vec2 q = p;
    if (u_undo > 0.5) { for (int i = 0; i < 6; i++) { float r2 = dot(q, q); q = p / (1.0 + u_k1 * r2 + u_k2 * r2 * r2); } }
    else { float r2 = dot(p, p); q = p * (1.0 + u_k1 * r2 + u_k2 * r2 * r2); }
    vec2 s = q * vec2(res.y / res.x, 1.0) + 0.5; return any(lessThan(s, vec2(0.0))) || any(greaterThan(s, vec2(1.0))) ? vec4(0.0) : I0(s); }` });

shaderTop({ type: 'remap', label: 'Remap', group: 'Filters', inputs: [2, 2], help: 'Shows the first input where the second input\'s red and green point (a UV map, as from a projection or a 3D render).',
  params: [P.m('origin', 'Green 0 is', [['bottom', 'At the bottom'], ['top', 'At the top']]), P.b('maskalpha', 'Hide where the map is transparent', true)],
  glsl: `vec4 top(vec2 uv){ vec4 m = I1(uv); vec2 q = m.rg; if (u_origin > 0.5) q.y = 1.0 - q.y; vec4 c = I0(q); return u_maskalpha > 0.5 ? c * m.a : c; }` });

shaderTop({ type: 'projection', label: 'Projection', group: 'Filters', inputs: [1, 1], help: 'Converts between a 360° panorama (equirectangular), a dome master (fisheye) and a cylinder strip.',
  params: [P.m('mode', 'Convert', [['eq2fish', 'Panorama → dome master'], ['fish2eq', 'Dome master → panorama'], ['eq2cyl', 'Panorama → cylinder strip']]),
    P.f('fov', 'Dome field of view (degrees)', 180, 10, 360), P.f('tilt', 'Tilt (degrees)', 0, -90, 90), P.f('turn', 'Turn (degrees)', 0, -180, 180), P.f('height', 'Cylinder height (degrees)', 60, 1, 170)],
  glsl: `vec3 rotX(vec3 v, float a){ float c = cos(a), s = sin(a); return vec3(v.x, c * v.y - s * v.z, s * v.y + c * v.z); }
    vec2 dirToEq(vec3 d){ return vec2(atan(d.x, -d.z) / TAU + 0.5 + u_turn / 360.0, 0.5 + asin(clamp(d.y, -1.0, 1.0)) / PI); }
    vec4 top(vec2 uv){ int m = int(u_mode + 0.5);
      if (m == 0) { vec2 p = (uv - 0.5) * 2.0; p.x *= res.x / res.y; float r = length(p); if (r > 1.0) return vec4(0.0);
        float th = r * radians(u_fov) * 0.5, ph = atan(p.y, p.x); vec3 d = vec3(sin(th) * cos(ph), cos(th), sin(th) * sin(ph));
        d = rotX(d, radians(u_tilt)); vec2 e = dirToEq(d); e.x = fract(e.x); return I0(e); }
      if (m == 1) { float lon = (uv.x - 0.5) * TAU - radians(u_turn), lat = (uv.y - 0.5) * PI; vec3 d = vec3(cos(lat) * sin(lon), sin(lat), -cos(lat) * cos(lon));
        d = rotX(d, -radians(u_tilt)); float th = acos(clamp(d.y, -1.0, 1.0)); if (th > radians(u_fov) * 0.5) return vec4(0.0);
        float r = th / (radians(u_fov) * 0.5); vec2 p = r * normalize(vec2(d.x, d.z) + 1e-9); return I0(p * 0.5 + 0.5); }
      float lon = (uv.x - 0.5) * TAU + radians(u_turn); float y = (uv.y - 0.5) * 2.0 * tan(radians(u_height) * 0.5); float lat = atan(y);
      return I0(vec2(fract(lon / TAU + 0.5), 0.5 + lat / PI)); }` });

// ---------------------------------------------------------------- generators

const SHAPE = [P.c('color', 'Colour', '#ffffff'), P.c('bg', 'Background', '#000000'), P.f('bgalpha', 'Background alpha', 1)];
const sized = (ctx: CookCtx) => gen(ctx);

shaderTop({ type: 'linetop', label: 'Line', group: 'Generators', inputs: [0, 0], help: 'A straight line between two points (0–1, y up), with round or square ends.',
  params: [P.xy('from', 'From', [0.2, 0.3]), P.xy('to', 'To', [0.8, 0.7]), P.f('width', 'Width (pixels)', 8, 0.5, 500), P.f('soft', 'Softness (pixels)', 1, 0, 100), P.b('round', 'Round ends', true), ...SHAPE],
  size: sized,
  glsl: `vec4 top(vec2 uv){ vec2 p = uv * res, a = u_from * res, b = u_to * res, ab = b - a; float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
    float d = length(p - (a + ab * t)); if (u_round < 0.5) { float tt = dot(p - a, ab) / max(dot(ab, ab), 1e-6); if (tt < 0.0 || tt > 1.0) d = 1e6; }
    float k = 1.0 - smoothstep(u_width * 0.5 - u_soft * 0.5 - 0.5, u_width * 0.5 + u_soft * 0.5 + 0.5, d); return mix(vec4(u_bg, u_bgalpha), vec4(u_color, 1.0), k); }` });

shaderTop({ type: 'polygontop', label: 'Polygon', group: 'Generators', inputs: [0, 0], help: 'A regular polygon or star, filled or outlined.',
  params: [P.i('sides', 'Sides', 6, 3, 64), P.f('radius', 'Radius', 0.35, 0, 2), P.f('star', 'Star (inner radius)', 1, 0.05, 1), P.f('rotate', 'Turn (degrees)', 0, -360, 360), P.xy('center', 'Centre', [0.5, 0.5]),
    P.f('outline', 'Outline width (0 = filled)', 0, 0, 0.5), P.f('soft', 'Softness', 0.003, 0, 0.2), ...SHAPE],
  size: sized,
  glsl: `vec4 top(vec2 uv){ vec2 p = (uv - u_center) * vec2(res.x / res.y, 1.0); p = rot2(p, -radians(u_rotate)); float n = u_sides;
    float a = atan(p.y, p.x) + PI * 0.5; float seg = TAU / n; float f = mod(a, seg) / seg; float k = abs(f - 0.5) * 2.0;
    float rr = mix(u_radius * u_star, u_radius, k); float edge = cos(PI / n) / cos(mod(a, seg) - seg * 0.5);
    float lim = u_star < 0.999 ? rr : u_radius * edge; float d = length(p) - lim;
    float v = u_outline > 0.0 ? 1.0 - smoothstep(u_outline * 0.5 - u_soft, u_outline * 0.5 + u_soft, abs(d)) : 1.0 - smoothstep(-u_soft, u_soft, d);
    return mix(vec4(u_bg, u_bgalpha), vec4(u_color, 1.0), v); }` });

shaderTop({ type: 'patterntop', label: 'Pattern', group: 'Generators', inputs: [0, 0], help: 'Stripes, dots, a grid, hexagons or waves.',
  params: [P.m('kind', 'Pattern', [['stripes', 'Stripes'], ['dots', 'Dots'], ['grid', 'Grid'], ['hex', 'Hexagons'], ['waves', 'Waves'], ['checker', 'Diagonal checks']]),
    P.f('count', 'How many across', 12, 1, 400), P.f('width', 'Line or dot size', 0.5, 0, 1), P.f('angle', 'Angle (degrees)', 0, -180, 180), P.f('speed', 'Moves (per second)', 0, -10, 10), P.f('soft', 'Softness', 0.05, 0, 0.5), ...SHAPE],
  size: sized,
  glsl: `vec4 top(vec2 uv){ vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0); p = rot2(p, radians(u_angle)) * u_count; p.x += time * u_speed; int k = int(u_kind + 0.5); float v;
    if (k == 0) v = 1.0 - smoothstep(u_width - u_soft, u_width + u_soft, abs(fract(p.x) - 0.5) * 2.0);
    else if (k == 1) v = 1.0 - smoothstep(u_width - u_soft, u_width + u_soft, length(fract(p) - 0.5) * 2.0);
    else if (k == 2) { vec2 g = abs(fract(p) - 0.5) * 2.0; v = smoothstep(1.0 - u_width * 0.3 - u_soft, 1.0 - u_width * 0.3 + u_soft, max(g.x, g.y)); }
    else if (k == 3) { vec2 r = vec2(1.0, 1.7320508); vec2 h = r * 0.5; vec2 a = mod(p, r) - h, b = mod(p - h, r) - h; vec2 g = dot(a, a) < dot(b, b) ? a : b;
      vec2 q = abs(g); float e = max(dot(q, normalize(vec2(1.0, 1.7320508))), q.x); v = smoothstep(0.5 - u_width * 0.2 - u_soft, 0.5 - u_width * 0.2 + u_soft, e); }
    else if (k == 4) v = 1.0 - smoothstep(u_width * 0.5 - u_soft, u_width * 0.5 + u_soft, abs(fract(p.y + 0.25 * sin(p.x * 1.3)) - 0.5) * 2.0);
    else { vec2 c = floor(vec2(p.x + p.y, p.x - p.y) * 0.70710678); v = mod(c.x + c.y, 2.0); }
    return mix(vec4(u_bg, u_bgalpha), vec4(u_color, 1.0), v); }` });

shaderTop({ type: 'cellstop', label: 'Cells', group: 'Generators', inputs: [0, 0], help: 'Cellular (Voronoi) noise: cells, their edges or distances, slowly moving.',
  params: [P.f('scale', 'Cells across', 8, 1, 200), P.m('out', 'Shows', [['dist', 'Distance to the nearest point'], ['edges', 'Edges between cells'], ['cells', 'Cells in random colours']]), P.f('speed', 'Speed', 0.3, 0, 5), P.f('jitter', 'Jitter', 1), P.f('edge', 'Edge width', 0.08, 0, 1)],
  size: sized,
  glsl: `vec2 h2(vec2 p){ return vec2(hash(p), hash(p + 17.3)); }
    vec4 top(vec2 uv){ vec2 p = uv * vec2(res.x / res.y, 1.0) * u_scale; vec2 i = floor(p), f = fract(p); float d1 = 8.0, d2 = 8.0; vec2 id = vec2(0.0);
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(float(x), float(y)); vec2 o = 0.5 + 0.5 * sin(time * u_speed + TAU * h2(i + g)) * u_jitter;
        float d = length(g + o - f); if (d < d1) { d2 = d1; d1 = d; id = i + g; } else if (d < d2) d2 = d; }
      int k = int(u_out + 0.5); if (k == 0) return vec4(vec3(d1), 1.0); if (k == 1) return vec4(vec3(1.0 - smoothstep(0.0, u_edge, d2 - d1)), 1.0);
      return vec4(hsv2rgb(vec3(hash(id), 0.6, 0.9)), 1.0); }` });

shaderTop({ type: 'corners', label: 'Four Corners', group: 'Generators', inputs: [0, 0], help: 'A smooth gradient between four corner colours.',
  params: [P.c('tl', 'Top left', '#ff3355'), P.c('tr', 'Top right', '#ffd23f'), P.c('bl', 'Bottom left', '#3355ff'), P.c('br', 'Bottom right', '#33ffaa'), P.f('gamma', 'Gamma', 2.2, 1, 3)],
  size: sized,
  glsl: `vec4 top(vec2 uv){ vec3 g = vec3(u_gamma); vec3 a = mix(pow(u_bl, g), pow(u_br, g), uv.x), b = mix(pow(u_tl, g), pow(u_tr, g), uv.x); return vec4(pow(mix(a, b, uv.y), 1.0 / g), 1.0); }` });

// ---------------------------------------------------------------- GLSL Multi

const MULTI_DEFAULT_A = `// Buffer A: a dot that leaves a trail (reads its own last frame).
void mainImage(out vec4 c, vec2 p) {
  vec2 uv = p / iResolution.xy;
  vec2 dot = vec2(0.5 + 0.35 * cos(iTime), 0.5 + 0.35 * sin(iTime * 1.3));
  float d = length((uv - dot) * vec2(iResolution.x / iResolution.y, 1.0));
  c = max(texture2D(BufferA, uv) * 0.97, vec4(smoothstep(0.05, 0.0, d)));
}`;
const MULTI_DEFAULT_IMAGE = `// Image: what the TOP shows (BufferA–D are the passes above).
void mainImage(out vec4 c, vec2 p) {
  vec2 uv = p / iResolution.xy;
  vec4 a = texture2D(BufferA, uv);
  c = vec4(a.r, a.r * 0.6, a.r * 0.2 + 0.1, 1.0);
}`;

const MULTI_HEAD = `${HEAD}uniform float iTime; uniform vec3 iResolution; uniform float iFrame; uniform float iTimeDelta; uniform vec4 iMouse;
uniform float u1; uniform float u2; uniform float u3; uniform float u4;
uniform sampler2D BufferA; uniform sampler2D BufferB; uniform sampler2D BufferC; uniform sampler2D BufferD;
#define iChannel0 in0
#define iChannel1 in1
#define iChannel2 in2
#define iChannel3 in3
`;
const multiSource = (code: string) => `${MULTI_HEAD}${code}\nvoid main(){ vec4 c = vec4(0.0); mainImage(c, vUv * iResolution.xy); gl_FragColor = c; }`;
SHADER_TOP_SOURCES.push({ type: 'glslmulti', source: multiSource(MULTI_DEFAULT_A) }, { type: 'glslmulti', source: multiSource(MULTI_DEFAULT_IMAGE) });

defineOp({
  type: 'glslmulti', family: 'TOP', label: 'GLSL Multi', group: 'Generators', inputs: [0, 4],
  help: 'Several shader passes in a row (Shadertoy style): Buffer A–D, each read by later passes this frame and by itself and earlier passes from the last frame, then Image. Inputs are iChannel0–3.',
  params: [P.code('a', 'Buffer A', MULTI_DEFAULT_A, 'Buffer A'), P.code('b', 'Buffer B', '', 'Buffer B'), P.code('c', 'Buffer C', '', 'Buffer C'), P.code('d', 'Buffer D', '', 'Buffer D'), P.code('image', 'Image', MULTI_DEFAULT_IMAGE, 'Image'),
    P.f('u1', 'u1', 0, -10, 10, 'Values'), P.f('u2', 'u2', 0, -10, 10, 'Values'), P.f('u3', 'u3', 0, -10, 10, 'Values'), P.f('u4', 'u4', 0, -10, 10, 'Values'), P.b('float', 'Buffers in full precision', true, 'Values'), P.pulse('reset', 'Clear the buffers', 'Values'), ...RES_PARAMS],
  cook(ctx) {
    const st = ctx.state.data;
    const [w, h] = [ctx.w, ctx.h];
    const rr = r(ctx);
    const names = ['a', 'b', 'c', 'd'] as const;
    // Two targets per buffer (this frame and the last), made when the size or precision changes.
    const key = `${w}x${h}:${ctx.p.float ? 'f' : 'b'}`;
    if (st.key !== key || ctx.p.reset) {
      for (const t of (st.bufs ?? []) as THREE.WebGLRenderTarget[][]) t.forEach((x) => x.dispose());
      st.bufs = names.map(() => [0, 1].map(() => new THREE.WebGLRenderTarget(w, h, { type: ctx.p.float ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter })));
      st.cur = [0, 0, 0, 0];
      st.key = key;
    }
    st.mats ??= {};
    const mat = (pass: string, code: string): THREE.ShaderMaterial => {
      const m = st.mats[pass] as THREE.ShaderMaterial | undefined;
      if (m && m.userData.code === code) return m;
      m?.dispose();
      const uniforms = { ...headUniforms(), iTime: { value: 0 }, iResolution: { value: new THREE.Vector3(1, 1, 1) }, iFrame: { value: 0 }, iTimeDelta: { value: 0 }, iMouse: { value: new THREE.Vector4() },
        u1: { value: 0 }, u2: { value: 0 }, u3: { value: 0 }, u4: { value: 0 }, BufferA: { value: null }, BufferB: { value: null }, BufferC: { value: null }, BufferD: { value: null } };
      const n = new THREE.ShaderMaterial({ uniforms, vertexShader: QUAD_VERT, fragmentShader: multiSource(code), depthTest: false, depthWrite: false, toneMapped: false });
      n.userData.code = code;
      n.userData.checked = false;
      st.mats[pass] = n;
      return n;
    };
    const bufs = st.bufs as THREE.WebGLRenderTarget[][];
    const cur = st.cur as number[];
    const prepare = (m: THREE.ShaderMaterial) => {
      bindInputs(m, ctx.inputs);
      m.uniforms.iTime.value = ctx.time;
      m.uniforms.time.value = ctx.time;
      m.uniforms.iFrame.value = ctx.frame;
      m.uniforms.iTimeDelta.value = ctx.dt;
      (m.uniforms.iResolution.value as THREE.Vector3).set(w, h, 1);
      m.uniforms.res.value.set(w, h);
      for (const k of ['u1', 'u2', 'u3', 'u4']) m.uniforms[k].value = Number(ctx.p[k]) || 0;
      names.forEach((nm, i) => (m.uniforms[`Buffer${nm.toUpperCase()}`].value = bufs[i][cur[i]].texture));
    };
    const check = (m: THREE.ShaderMaterial, label: string) => {
      if (m.userData.checked) return;
      m.userData.checked = true;
      const diag = (rr.properties.get(m) as any)?.currentProgram?.diagnostics;
      if (diag && !diag.runnable) throw new Error(`${label}: ${String(diag.fragmentShader?.log || diag.programLog || 'does not compile').slice(0, 400)}`);
    };
    names.forEach((nm, i) => {
      const code = String(ctx.p[nm] ?? '').trim();
      if (!code) return;
      const m = mat(nm, code);
      prepare(m);
      const next = 1 - cur[i];
      pass.run(rr, m, bufs[i][next]);
      check(m, `Buffer ${nm.toUpperCase()}`);
      // Later passes (and Image) read this frame's result.
      cur[i] = next;
    });
    const m = mat('image', String(ctx.p.image ?? '') || 'void mainImage(out vec4 c, vec2 p){ c = texture2D(BufferA, p / iResolution.xy); }');
    prepare(m);
    const out = target(ctx.state, w, h);
    pass.run(rr, m, out);
    check(m, 'Image');
    return { tex: out.texture, w, h, flip: false };
  },
  dispose(st) {
    for (const t of (st.data.bufs ?? []) as THREE.WebGLRenderTarget[][]) t.forEach((x) => x.dispose());
    for (const m of Object.values(st.data.mats ?? {}) as THREE.ShaderMaterial[]) m.dispose();
  },
});

// ---------------------------------------------------------------- Time Machine

const TM_FRAG = `precision highp float; precision highp sampler2DArray;
in vec2 vUv; out vec4 outColor;
uniform sampler2DArray frames; uniform sampler2D map; uniform float mapFlip; uniform float count; uniform float head; uniform float filled; uniform float invert; uniform float scale;
void main(){ vec2 mu = vec2(vUv.x, mapFlip > 0.5 ? 1.0 - vUv.y : vUv.y); vec4 m = texture(map, mu);
  float k = dot(m.rgb, vec3(0.2126, 0.7152, 0.0722)) * scale; if (invert > 0.5) k = 1.0 - k;
  float back = clamp(k, 0.0, 1.0) * max(filled - 1.0, 0.0); float b0 = floor(back), t = back - b0;
  float l0 = mod(head - b0 + count, count), l1 = mod(head - b0 - 1.0 + count, count);
  outColor = mix(texture(frames, vec3(vUv, l0)), texture(frames, vec3(vUv, l1)), b0 + 1.0 < filled ? t : 0.0); }`;
const TM_VERT = 'in vec3 position; in vec2 uv; out vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

/** Shaders of TOPs written in GLSL ES 3.0, for checking that they compile. */
export const GLSL3_TOP_SOURCES = [{ type: 'timemachine', source: TM_FRAG }];

defineOp({
  type: 'timemachine', family: 'TOP', label: 'Time Machine', group: 'Routing', inputs: [2, 2],
  help: 'Keeps the last frames of the first input and shows, at each pixel, a frame from the past chosen by the second input\'s brightness (black = now, white = the oldest): slit-scan and time-warp effects.',
  params: [P.i('length', 'Frames kept', 60, 2, 240), P.f('scale', 'Brightness × ', 1, 0, 4), P.b('invert', 'White = now', false), P.pulse('clear', 'Clear')],
  cook(ctx) {
    const inp = ctx.inputs[0], map = ctx.inputs[1];
    if (!inp?.tex) return { tex: null };
    const st = ctx.state.data;
    const n = Math.max(2, Math.min(240, Math.round(Number(ctx.p.length) || 2)));
    const w = Math.max(1, Math.min(2048, inp.w ?? ctx.w)), h = Math.max(1, Math.min(2048, inp.h ?? ctx.h));
    let arr = st.arr as THREE.WebGLArrayRenderTarget | undefined;
    if (!arr || arr.depth !== n || arr.width !== w || arr.height !== h || ctx.p.clear) {
      arr?.dispose();
      arr = st.arr = new THREE.WebGLArrayRenderTarget(w, h, n, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      st.head = -1;
      st.filled = 0;
    }
    const rr = r(ctx);
    st.copy ??= new THREE.ShaderMaterial({ uniforms: { ...headUniforms() }, vertexShader: QUAD_VERT, fragmentShader: `${HEAD}\nvoid main(){ gl_FragColor = I0(vUv); }`, depthTest: false, depthWrite: false, toneMapped: false });
    st.head = (st.head + 1) % n;
    st.filled = Math.min(n, st.filled + 1);
    bindInputs(st.copy, [inp]);
    // Draw the new frame into its layer.
    st.scene ??= new THREE.Scene();
    st.cam ??= new THREE.Camera();
    st.quad ??= new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    const quad = st.quad as THREE.Mesh;
    if (quad.parent !== st.scene) (st.scene as THREE.Scene).add(quad);
    quad.material = st.copy;
    const prev = rr.getRenderTarget();
    rr.setRenderTarget(arr, st.head);
    rr.render(st.scene, st.cam);
    rr.setRenderTarget(prev);
    st.show ??= new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: TM_VERT, fragmentShader: TM_FRAG, depthTest: false, depthWrite: false,
      uniforms: { frames: { value: null }, map: { value: null }, mapFlip: { value: 0 }, count: { value: n }, head: { value: 0 }, filled: { value: 0 }, invert: { value: 0 }, scale: { value: 1 } },
    });
    const m = st.show as THREE.RawShaderMaterial;
    m.uniforms.frames.value = arr.texture;
    m.uniforms.map.value = map?.tex ?? null;
    m.uniforms.mapFlip.value = map?.flip ? 1 : 0;
    m.uniforms.count.value = n;
    m.uniforms.head.value = st.head;
    m.uniforms.filled.value = map?.tex ? st.filled : 1;
    m.uniforms.invert.value = ctx.p.invert ? 1 : 0;
    m.uniforms.scale.value = Number(ctx.p.scale) || 0;
    const out = target(ctx.state, w, h);
    pass.run(rr, m as unknown as THREE.ShaderMaterial, out);
    return { tex: out.texture, w, h, flip: false };
  },
  dispose(st) {
    (st.data.arr as THREE.WebGLArrayRenderTarget | undefined)?.dispose();
  },
});

// ---------------------------------------------------------------- Optical Flow

const FLOW = `${HEAD}uniform sampler2D prev; uniform float gain; uniform float win; uniform float smoothing;
float L(vec2 uv){ return luma(I0(uv).rgb); } float Lp(vec2 uv){ return luma(texture2D(prev, uv).rgb); }
vec4 top(vec2 uv){ vec2 px = 1.0 / res; float a = 0.0, b = 0.0, c = 0.0, d = 0.0, e = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { vec2 q = uv + vec2(float(x), float(y)) * px * win;
    float ix = (L(q + vec2(px.x, 0.0)) - L(q - vec2(px.x, 0.0))) * 0.5, iy = (L(q + vec2(0.0, px.y)) - L(q - vec2(0.0, px.y))) * 0.5, it = L(q) - Lp(q);
    a += ix * ix; b += ix * iy; c += iy * iy; d += ix * it; e += iy * it; }
  float det = a * c - b * b + smoothing; vec2 v = det > 1e-6 ? vec2(-(c * d - b * e), -(a * e - b * d)) / det : vec2(0.0);
  return vec4(0.5 + v * gain * 0.5, 0.5, 1.0); }
void main(){ gl_FragColor = top(vUv); }`;
SHADER_TOP_SOURCES.push({ type: 'opticalflow', source: FLOW });

defineOp({
  type: 'opticalflow', family: 'TOP', label: 'Optical Flow', group: 'Filters', inputs: [1, 1],
  help: 'Which way things move between frames (Lucas–Kanade): red = right, green = up, 0.5 = still. Feed it to Displace, a Slope-driven effect or TOP to CHOP.',
  params: [P.f('gain', 'Gain', 4, 0, 100), P.f('win', 'Window (pixels per step)', 2, 1, 8), P.f('smoothing', 'Smoothing', 0.001, 0, 0.1), P.i('scale', 'Work at 1/N size', 2, 1, 8)],
  cook(ctx) {
    const inp = ctx.inputs[0];
    if (!inp?.tex) return { tex: null };
    const st = ctx.state.data;
    const k = Math.max(1, Math.round(Number(ctx.p.scale) || 1));
    const w = Math.max(8, Math.round((inp.w ?? ctx.w) / k)), h = Math.max(8, Math.round((inp.h ?? ctx.h) / k));
    st.copy ??= new THREE.ShaderMaterial({ uniforms: { ...headUniforms() }, vertexShader: QUAD_VERT, fragmentShader: `${HEAD}\nvoid main(){ gl_FragColor = I0(vUv); }`, depthTest: false, depthWrite: false, toneMapped: false });
    st.flow ??= new THREE.ShaderMaterial({ uniforms: { ...headUniforms(), prev: { value: null }, gain: { value: 1 }, win: { value: 1 }, smoothing: { value: 0 } }, vertexShader: QUAD_VERT, fragmentShader: FLOW, depthTest: false, depthWrite: false, toneMapped: false });
    const rr = r(ctx);
    // The current frame at working size, and the one before it.
    const cur = target(ctx.state, w, h, st.flip ? 'fa' : 'fb'), old = target(ctx.state, w, h, st.flip ? 'fb' : 'fa');
    bindInputs(st.copy, [inp]);
    pass.run(rr, st.copy, cur);
    const m = st.flow as THREE.ShaderMaterial;
    bindInputs(m, [{ tex: cur.texture, w, h, flip: false }]);
    m.uniforms.prev.value = st.have ? old.texture : cur.texture;
    m.uniforms.res.value.set(w, h);
    m.uniforms.gain.value = Number(ctx.p.gain) || 0;
    m.uniforms.win.value = Number(ctx.p.win) || 1;
    m.uniforms.smoothing.value = Number(ctx.p.smoothing) || 0;
    const out = target(ctx.state, w, h);
    pass.run(rr, m, out);
    st.flip = !st.flip;
    st.have = true;
    return { tex: out.texture, w, h, flip: false };
  },
});

// ---------------------------------------------------------------- Movie File Out

defineOp({
  type: 'moviefileout', family: 'TOP', label: 'Movie File Out', group: 'Outputs', inputs: [1, 1], always: true,
  help: 'Records its input to a video file (WebM) in the exhibit\'s media while Record is on; the file is added when recording stops. Only the main window records.',
  params: [P.b('record', 'Record', false), P.t('name', 'File name', 'recording'), P.i('fps', 'Frames per second', 30, 1, 60), P.i('maxw', 'Largest width', 1280, 64, 3840), P.f('mbps', 'Quality (Mbit/s)', 8, 0.5, 100)],
  cook(ctx) {
    const inp = ctx.inputs[0];
    const st = ctx.state.data;
    const on = !!ctx.p.record && ctx.rt.bridge.primary && typeof MediaRecorder !== 'undefined';
    if (on && inp?.tex && !st.rec) {
      const s = Math.min(1, (Number(ctx.p.maxw) || 1280) / (inp.w ?? 1));
      const w = Math.max(2, Math.round(((inp.w ?? 2) * s) / 2) * 2), h = Math.max(2, Math.round(((inp.h ?? 2) * s) / 2) * 2);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const stream = canvas.captureStream(Number(ctx.p.fps) || 30);
      const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
      const rec = new MediaRecorder(stream, { mimeType: type || undefined, videoBitsPerSecond: (Number(ctx.p.mbps) || 8) * 1e6 });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const name = `${String(ctx.p.name || 'recording').replace(/[^\w\- ]+/g, '').trim() || 'recording'}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.webm`;
      rec.onstop = async () => {
        try {
          const blob = new Blob(chunks, { type: 'video/webm' });
          const r2 = await fetch(`/api/project/upload?name=${encodeURIComponent(name)}`, { method: 'POST', body: blob, credentials: 'same-origin' });
          if (!r2.ok) throw new Error(await r2.text());
          st.saved = name;
        } catch (e) {
          st.failed = String(e);
        }
      };
      rec.start(1000);
      st.rec = rec;
      st.canvas = canvas;
      st.target = target(ctx.state, w, h, 'small', false);
      st.px = new Uint8Array(w * h * 4);
      st.img = new ImageData(w, h);
    }
    if ((!on || !inp?.tex) && st.rec) {
      (st.rec as MediaRecorder).stop();
      st.rec = null;
    }
    if (st.rec && inp?.tex) {
      // Read the frame back at recording size and draw it into the recorded canvas.
      const t = st.target as THREE.WebGLRenderTarget;
      st.copy ??= new THREE.ShaderMaterial({ uniforms: { ...headUniforms() }, vertexShader: QUAD_VERT, fragmentShader: `${HEAD}\n${TO_SRGB}\nvoid main(){ vec4 c = I0(vec2(vUv.x, 1.0 - vUv.y)); gl_FragColor = vec4(toSrgb(c.rgb), 1.0); }`, depthTest: false, depthWrite: false, toneMapped: false });
      bindInputs(st.copy, [inp]);
      const rr = r(ctx);
      pass.run(rr, st.copy, t);
      rr.readRenderTargetPixels(t, 0, 0, t.width, t.height, st.px);
      (st.img as ImageData).data.set(st.px);
      (st.canvas as HTMLCanvasElement).getContext('2d')!.putImageData(st.img, 0, 0);
    }
    if (st.failed) throw new Error(`Recording not saved: ${st.failed}`);
    return inp ?? { tex: null };
  },
  dispose(st) {
    if (st.data.rec) (st.data.rec as MediaRecorder).stop();
  },
});

