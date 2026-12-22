// More video effects (see effects.ts for how an effect is written): colour cycling, heat-camera
// and gradient maps, channel swaps, directional blur, chromatic aberration, noise warp, hexagons,
// character art, ordered dither, CRT, cartoon, painting, neon edges, night vision, letterbox,
// beat zoom, freeze and stutter.

import type { FxDef, FxParam } from './effects';

const f = (key: string, label: string, min: number, max: number, def: number, step?: number): FxParam => ({ key, label, kind: 'float', min, max, default: def, step });
const i = (key: string, label: string, min: number, max: number, def: number): FxParam => ({ key, label, kind: 'int', min, max, default: def, step: 1 });
const b = (key: string, label: string, def: boolean): FxParam => ({ key, label, kind: 'bool', default: def });
const c = (key: string, label: string, def: string): FxParam => ({ key, label, kind: 'color', default: def });
const ch = (key: string, label: string, options: string[], def = 0): FxParam => ({ key, label, kind: 'choice', default: def, options });
const pt = (key: string, label: string, def: [number, number]): FxParam => ({ key, label, kind: 'point', default: def });

export const MORE_EFFECTS: FxDef[] = [
  // ------------------------------------------------------------ colour
  { id: 'hue-cycle', name: 'Colour cycle', group: 'Colour', params: [f('speed', 'Turns', -4, 4, 0.25), b('beats', 'Per beat (else per second)', false)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 h = rgb2hsv(max(c.rgb, 0.0)); h.x = fract(h.x + (u_beats > 0.5 ? beat : time) * u_speed); return vec4(hsv2rgb(h), c.a); }' },
  { id: 'gradient-map', name: 'Gradient map', group: 'Colour', params: [c('dark', 'Shadows', '#120a3a'), c('mid', 'Middle', '#d03c6e'), c('light', 'Highlights', '#ffe08a'), f('amount', 'Amount', 0, 1, 1)],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); float l = pow(clamp(luma(c.rgb), 0.0, 1.0), 1.0 / 2.2);
      vec3 g = l < 0.5 ? mix(u_dark, u_mid, l * 2.0) : mix(u_mid, u_light, l * 2.0 - 1.0); return vec4(mix(c.rgb, g, u_amount), c.a); }` },
  { id: 'thermal', name: 'Heat camera', group: 'Colour', params: [f('amount', 'Amount', 0, 1, 1), f('gain', 'Gain', 0.2, 4, 1)],
    glsl: `vec3 heat(float t){ t = clamp(t, 0.0, 1.0); vec3 a = vec3(0.0, 0.0, 0.12); vec3 p = vec3(0.35, 0.0, 0.55); vec3 r = vec3(0.92, 0.08, 0.15); vec3 y = vec3(1.0, 0.78, 0.0);
      if (t < 0.25) return mix(a, p, t * 4.0); if (t < 0.5) return mix(p, r, t * 4.0 - 1.0); if (t < 0.75) return mix(r, y, t * 4.0 - 2.0); return mix(y, vec3(1.0), t * 4.0 - 3.0); }
      vec4 fx(vec2 uv){ vec4 c = src(uv); float l = pow(clamp(luma(c.rgb) * u_gain, 0.0, 1.0), 1.0 / 2.2); return vec4(mix(c.rgb, pow(heat(l), vec3(2.2)), u_amount), c.a); }` },
  { id: 'channel-swap', name: 'Swap channels', group: 'Colour', params: [ch('order', 'Order', ['RGB', 'RBG', 'GRB', 'GBR', 'BRG', 'BGR'], 5)],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 o = c.rgb; float m = floor(u_order + 0.5);
      if (m == 1.0) o = c.rbg; else if (m == 2.0) o = c.grb; else if (m == 3.0) o = c.gbr; else if (m == 4.0) o = c.brg; else if (m == 5.0) o = c.bgr; return vec4(o, c.a); }` },
  // ------------------------------------------------------------ distort
  { id: 'chromatic', name: 'Chromatic aberration', group: 'Distort', params: [f('amount', 'Amount', 0, 1, 0.3), pt('center', 'Centre', [0.5, 0.5])],
    glsl: 'vec4 fx(vec2 uv){ vec2 d = (uv - u_center) * u_amount * 0.06; vec4 c = src(uv); return vec4(src(uv + d).r, c.g, src(uv - d).b, c.a); }' },
  { id: 'noise-warp', name: 'Noise warp', group: 'Distort', params: [f('amount', 'Amount', 0, 0.2, 0.03, 0.001), f('scale', 'Scale', 0.5, 30, 4), f('speed', 'Speed', 0, 5, 0.5)],
    glsl: `vec4 fx(vec2 uv){ vec2 p = uv * u_scale + time * u_speed; vec2 o = vec2(fbm(p, 4), fbm(p + 13.7, 4)) - 0.5; return src(uv + o * u_amount * 2.0); }` },
  { id: 'beat-zoom', name: 'Beat zoom', group: 'Time', params: [f('amount', 'Zoom', 0, 0.5, 0.08), f('every', 'Every (beats)', 0.25, 8, 1), f('decay', 'Decay', 1, 20, 6)],
    glsl: 'vec4 fx(vec2 uv){ float p = fract(beat / u_every); float k = 1.0 + u_amount * exp(-p * u_decay); return src((uv - 0.5) / k + 0.5); }' },
  // ------------------------------------------------------------ blur
  { id: 'dir-blur', name: 'Directional blur', group: 'Blur', params: [f('length', 'Length (pixels)', 0, 200, 30), f('angle', 'Angle', 0, 360, 0)],
    glsl: `vec4 fx(vec2 uv){ vec2 dir = vec2(cos(radians(u_angle)), sin(radians(u_angle))) * u_length / res; vec4 acc = vec4(0.0);
      for (int k = 0; k < 16; k++) { acc += src(uv + dir * (float(k) / 15.0 - 0.5)); } return acc / 16.0; }` },
  // ------------------------------------------------------------ stylise
  { id: 'hexagons', name: 'Hexagons', group: 'Stylise', params: [f('size', 'Size', 3, 120, 18)],
    glsl: `vec4 fx(vec2 uv){ vec2 p = uv * res / u_size; vec2 r = vec2(1.0, 1.7320508); vec2 h = r * 0.5;
      vec2 a = mod(p, r) - h; vec2 q = mod(p - h, r) - h; vec2 g = dot(a, a) < dot(q, q) ? a : q; return src((p - g) * u_size / res); }` },
  { id: 'ascii', name: 'Character art', group: 'Stylise', params: [f('size', 'Cell (pixels)', 4, 48, 10), b('colour', 'In colour', true), c('ink', 'Ink', '#7ee787'), c('paper', 'Paper', '#000000')],
    glsl: `float glyph(vec2 p, float l){ vec2 q = abs(p - 0.5);
      if (l < 0.12) return 0.0;
      if (l < 0.3) return 1.0 - step(0.12, length(p - 0.5));
      if (l < 0.5) return step(q.x, 0.08) * step(q.y, 0.32);
      if (l < 0.7) return clamp(step(q.x, 0.07) * step(q.y, 0.38) + step(q.y, 0.07) * step(q.x, 0.38), 0.0, 1.0);
      if (l < 0.85) return clamp(step(abs(q.x - q.y), 0.08) * step(max(q.x, q.y), 0.4) + step(q.y, 0.07) * step(q.x, 0.4), 0.0, 1.0);
      return step(max(q.x, q.y), 0.4); }
      vec4 fx(vec2 uv){ vec2 cells = res / u_size; vec2 cell = floor(uv * cells); vec4 c = src((cell + 0.5) / cells);
        float l = pow(clamp(luma(c.rgb), 0.0, 1.0), 1.0 / 2.2); float g = glyph(fract(uv * cells), l);
        vec3 ink = u_colour > 0.5 ? c.rgb / max(max(c.r, max(c.g, c.b)), 0.05) : u_ink; return vec4(mix(u_paper, ink, g), 1.0); }` },
  { id: 'dither', name: 'Dither', group: 'Stylise', params: [i('levels', 'Levels', 2, 16, 2), f('scale', 'Dot size', 1, 12, 2), b('mono', 'Black and white', false)],
    glsl: `float b2(vec2 p){ return mod(2.0 * p.x + 3.0 * p.y, 4.0); }
      float bayer(vec2 p){ p = floor(mod(p, 4.0)); return (4.0 * b2(mod(p, 2.0)) + b2(floor(p / 2.0))) / 16.0; }
      vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 g = pow(clamp(c.rgb, 0.0, 1.0), vec3(1.0 / 2.2)); if (u_mono > 0.5) g = vec3(luma(g));
        float t = bayer(floor(uv * res / u_scale)) - 0.5; float n = max(u_levels - 1.0, 1.0);
        vec3 q = floor(g * n + 0.5 + t) / n; return vec4(pow(clamp(q, 0.0, 1.0), vec3(2.2)), c.a); }` },
  { id: 'crt', name: 'Old TV screen', group: 'Stylise', params: [f('curve', 'Curve', 0, 1, 0.5), f('lines', 'Scan lines', 0, 1, 0.5), f('mask', 'Phosphor mask', 0, 1, 0.4), f('vignette', 'Dark corners', 0, 1, 0.6)],
    glsl: `vec4 fx(vec2 uv){ vec2 p = uv * 2.0 - 1.0; p *= 1.0 + u_curve * 0.25 * dot(p.yx, p.yx); vec2 q = p * 0.5 + 0.5;
      if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) return vec4(0.0, 0.0, 0.0, 1.0);
      vec4 c = src(q); c.rgb *= mix(1.0, 0.55 + 0.45 * sin(q.y * res.y * PI), u_lines);
      float m = mod(floor(q.x * res.x), 3.0); vec3 mask = m < 1.0 ? vec3(1.0, 0.6, 0.6) : m < 2.0 ? vec3(0.6, 1.0, 0.6) : vec3(0.6, 0.6, 1.0);
      c.rgb *= mix(vec3(1.0), mask * 1.3, u_mask); c.rgb *= 1.0 - u_vignette * dot(p, p) * 0.3; return c; }` },
  { id: 'toon', name: 'Cartoon', group: 'Stylise', params: [i('levels', 'Colours', 2, 12, 5), f('edge', 'Outline', 0.005, 0.3, 0.06, 0.005), c('ink', 'Outline colour', '#000000')],
    glsl: `vec4 fx(vec2 uv){ vec2 px = 1.0 / res; float gx = luma(src(uv + vec2(px.x, 0.0)).rgb) - luma(src(uv - vec2(px.x, 0.0)).rgb);
      float gy = luma(src(uv + vec2(0.0, px.y)).rgb) - luma(src(uv - vec2(0.0, px.y)).rgb); float e = smoothstep(u_edge, u_edge * 2.0 + 1e-3, length(vec2(gx, gy)));
      vec4 c = src(uv); vec3 g = pow(max(c.rgb, 0.0), vec3(1.0 / 2.2)); g = floor(g * u_levels + 0.5) / u_levels; return vec4(mix(pow(g, vec3(2.2)), u_ink, e), c.a); }` },
  { id: 'painting', name: 'Painting', group: 'Stylise', params: [f('size', 'Brush (pixels)', 1, 16, 5)],
    glsl: `vec4 fx(vec2 uv){ vec2 px = vec2(u_size) / res / 3.0; vec3 m0 = vec3(0.0), m1 = vec3(0.0), m2 = vec3(0.0), m3 = vec3(0.0); vec3 s0 = vec3(0.0), s1 = vec3(0.0), s2 = vec3(0.0), s3 = vec3(0.0);
      for (int j = 0; j < 4; j++) { for (int k = 0; k < 4; k++) { vec2 o = vec2(float(k), float(j)) * px;
        vec3 a = src(uv - o).rgb; m0 += a; s0 += a * a; vec3 q = src(uv + vec2(o.x, -o.y)).rgb; m1 += q; s1 += q * q;
        vec3 r = src(uv + o).rgb; m2 += r; s2 += r * r; vec3 t = src(uv + vec2(-o.x, o.y)).rgb; m3 += t; s3 += t * t; } }
      m0 /= 16.0; m1 /= 16.0; m2 /= 16.0; m3 /= 16.0;
      float v0 = dot(s0 / 16.0 - m0 * m0, vec3(1.0)), v1 = dot(s1 / 16.0 - m1 * m1, vec3(1.0)), v2 = dot(s2 / 16.0 - m2 * m2, vec3(1.0)), v3 = dot(s3 / 16.0 - m3 * m3, vec3(1.0));
      vec3 best = m0; float bv = v0; if (v1 < bv) { best = m1; bv = v1; } if (v2 < bv) { best = m2; bv = v2; } if (v3 < bv) { best = m3; }
      return vec4(best, src(uv).a); }` },
  { id: 'neon-edges', name: 'Neon edges', group: 'Stylise', params: [f('gain', 'Glow', 0.5, 10, 3), f('speed', 'Colour speed', 0, 2, 0.2), b('keep', 'Keep the picture', false)],
    glsl: `vec4 fx(vec2 uv){ vec2 px = 1.0 / res; float gx = luma(src(uv + vec2(px.x, 0.0)).rgb) - luma(src(uv - vec2(px.x, 0.0)).rgb);
      float gy = luma(src(uv + vec2(0.0, px.y)).rgb) - luma(src(uv - vec2(0.0, px.y)).rgb); float e = clamp(length(vec2(gx, gy)) * u_gain, 0.0, 1.0);
      vec3 col = hsv2rgb(vec3(fract(uv.x * 0.5 + uv.y * 0.3 + time * u_speed), 0.8, 1.0)) * e; vec4 c = src(uv);
      return vec4(u_keep > 0.5 ? c.rgb * 0.35 + col : col, c.a); }` },
  { id: 'night-vision', name: 'Night vision', group: 'Stylise', params: [f('gain', 'Gain', 0.5, 6, 2), f('noise', 'Noise', 0, 0.6, 0.2), b('scope', 'Round scope', true)],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); float l = pow(clamp(luma(c.rgb) * u_gain, 0.0, 1.0), 1.0 / 2.2); l += (hash(uv * res + floor(time * 30.0)) - 0.5) * u_noise;
      vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0); l *= 1.0 - dot(p, p) * 1.2; if (u_scope > 0.5) l *= 1.0 - smoothstep(0.45, 0.5, length(p));
      vec3 g = vec3(0.12, 1.0, 0.22) * clamp(l, 0.0, 1.0); return vec4(pow(g, vec3(2.2)), c.a); }` },
  // ------------------------------------------------------------ mask
  { id: 'letterbox', name: 'Letterbox & crop', group: 'Mask', params: [f('top', 'Top', 0, 0.5, 0.12), f('bottom', 'Bottom', 0, 0.5, 0.12), f('left', 'Left', 0, 0.5, 0), f('right', 'Right', 0, 0.5, 0), c('color', 'Bars', '#000000')],
    glsl: 'vec4 fx(vec2 uv){ if (uv.x < u_left || uv.x > 1.0 - u_right || uv.y < u_bottom || uv.y > 1.0 - u_top) return vec4(u_color, 1.0); return src(uv); }' },
  // ------------------------------------------------------------ time
  { id: 'freeze', name: 'Freeze frame', group: 'Time', feedback: true, params: [b('hold', 'Hold', false)], help: 'Map Hold to a button to freeze the picture while it is on.',
    glsl: 'vec4 fx(vec2 uv){ return u_hold > 0.5 ? last(uv) : src(uv); }' },
  { id: 'stutter', name: 'Stutter', group: 'Time', feedback: true, params: [f('every', 'Every (beats)', 0.125, 4, 0.5), f('hold', 'Held for', 0, 0.95, 0.5)],
    glsl: 'vec4 fx(vec2 uv){ float p = fract(beat / u_every); return p > 1.0 - u_hold ? last(uv) : src(uv); }' },
];
