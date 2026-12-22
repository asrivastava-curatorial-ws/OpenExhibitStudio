// Still more video effects (see effects.ts for how an effect is written): exposure and white
// balance, channel mixer, black and white with filters, false colour, bleach bypass, cross
// process, colour pass, curves and vibrance; fish eye, sphere, slice shift, tiles, perspective,
// shear, infinite zoom, stretch and mirror tiles; zoom blur, tilt shift, bokeh and smart blur;
// pencil, cross hatch, stained glass, pixel sort, bricks, contour lines, prism, light leaks, lens
// flare and bloom; wipe and iris reveals, gradient mask and soft edges; slit scan, colour trails,
// datamosh, beat flash, beat shake and beat flip.

import type { FxDef, FxParam } from './effects';

const f = (key: string, label: string, min: number, max: number, def: number, step?: number): FxParam => ({ key, label, kind: 'float', min, max, default: def, step });
const i = (key: string, label: string, min: number, max: number, def: number): FxParam => ({ key, label, kind: 'int', min, max, default: def, step: 1 });
const b = (key: string, label: string, def: boolean): FxParam => ({ key, label, kind: 'bool', default: def });
const c = (key: string, label: string, def: string): FxParam => ({ key, label, kind: 'color', default: def });
const ch = (key: string, label: string, options: string[], def = 0): FxParam => ({ key, label, kind: 'choice', default: def, options });
const pt = (key: string, label: string, def: [number, number]): FxParam => ({ key, label, kind: 'point', default: def });

/** Perceptual (gamma) and linear light: effects that think in display values convert. */
const GAMMA = 'vec3 toG(vec3 c){ return pow(max(c, 0.0), vec3(1.0 / 2.2)); } vec3 toL(vec3 c){ return pow(max(c, 0.0), vec3(2.2)); }';

export const EFFECTS_3: FxDef[] = [
  // ------------------------------------------------------------ colour
  { id: 'exposure', name: 'Exposure', group: 'Colour', params: [f('stops', 'Exposure (stops)', -5, 5, 0, 0.1), f('offset', 'Offset', -0.5, 0.5, 0), f('gamma', 'Gamma', 0.2, 3, 1)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 o = max(c.rgb * exp2(u_stops) + u_offset, 0.0); return vec4(pow(o, vec3(1.0 / u_gamma)), c.a); }' },
  { id: 'white-balance', name: 'White balance', group: 'Colour', params: [f('temp', 'Temperature', -1, 1, 0), f('tint', 'Tint', -1, 1, 0)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 k = vec3(1.0 + u_temp * 0.3, 1.0 - u_tint * 0.2, 1.0 - u_temp * 0.3); return vec4(c.rgb * k, c.a); }' },
  { id: 'channel-mixer', name: 'Channel mixer', group: 'Colour',
    params: [f('rr', 'Red from red', -2, 2, 1), f('rg', 'Red from green', -2, 2, 0), f('rb', 'Red from blue', -2, 2, 0), f('gr', 'Green from red', -2, 2, 0), f('gg', 'Green from green', -2, 2, 1), f('gb', 'Green from blue', -2, 2, 0), f('br', 'Blue from red', -2, 2, 0), f('bg', 'Blue from green', -2, 2, 0), f('bb', 'Blue from blue', -2, 2, 1)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 o = vec3(dot(c.rgb, vec3(u_rr, u_rg, u_rb)), dot(c.rgb, vec3(u_gr, u_gg, u_gb)), dot(c.rgb, vec3(u_br, u_bg, u_bb))); return vec4(max(o, 0.0), c.a); }' },
  { id: 'black-white', name: 'Black & white', group: 'Colour', params: [ch('filter', 'Filter', ['None', 'Red', 'Orange', 'Yellow', 'Green', 'Blue']), f('contrast', 'Contrast', 0.2, 3, 1.1)],
    glsl: `${GAMMA} vec4 fx(vec2 uv){ vec4 c = src(uv); float m = floor(u_filter + 0.5);
      vec3 w = vec3(0.2126, 0.7152, 0.0722); if (m == 1.0) w = vec3(0.9, 0.1, 0.0); else if (m == 2.0) w = vec3(0.65, 0.35, 0.0); else if (m == 3.0) w = vec3(0.5, 0.5, 0.0); else if (m == 4.0) w = vec3(0.1, 0.8, 0.1); else if (m == 5.0) w = vec3(0.05, 0.15, 0.8);
      float g = dot(toG(c.rgb), w); g = clamp((g - 0.5) * u_contrast + 0.5, 0.0, 1.0); return vec4(toL(vec3(g)), c.a); }` },
  { id: 'false-color', name: 'False colour', group: 'Colour', params: [i('steps', 'Steps', 2, 12, 7), f('amount', 'Amount', 0, 1, 1)],
    glsl: `${GAMMA} vec4 fx(vec2 uv){ vec4 c = src(uv); float l = toG(vec3(luma(c.rgb))).r; float s = floor(l * u_steps) / max(1.0, u_steps - 1.0);
      vec3 p = hsv2rgb(vec3(0.7 - 0.7 * clamp(s, 0.0, 1.0), 0.9, 1.0)); return vec4(mix(c.rgb, toL(p), u_amount), c.a); }` },
  { id: 'bleach', name: 'Bleach bypass', group: 'Colour', params: [f('amount', 'Amount', 0, 1, 0.7)],
    glsl: `${GAMMA} vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 g = toG(c.rgb); float l = luma(g); vec3 bl = vec3(l);
      vec3 hi = 1.0 - 2.0 * (1.0 - bl) * (1.0 - g); vec3 lo = 2.0 * bl * g; vec3 o = mix(lo, hi, step(0.45, l)); return vec4(toL(mix(g, o, u_amount)), c.a); }` },
  { id: 'cross-process', name: 'Cross process', group: 'Colour', params: [f('amount', 'Amount', 0, 1, 0.8)],
    glsl: `${GAMMA} vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 g = toG(c.rgb);
      vec3 o = vec3(smoothstep(0.05, 0.95, g.r), g.g * 0.9 + 0.08 * sin(g.g * PI), g.b * 0.7 + 0.15); return vec4(toL(mix(g, o, u_amount)), c.a); }` },
  { id: 'color-pass', name: 'Colour pass', group: 'Colour', params: [f('hue', 'Keep hue', 0, 360, 0), f('width', 'Width', 1, 180, 30), f('soft', 'Softness', 0, 90, 15)],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 h = rgb2hsv(max(c.rgb, 0.0)); float d = abs(fract(h.x - u_hue / 360.0 + 0.5) - 0.5) * 360.0;
      float k = 1.0 - smoothstep(u_width * 0.5, u_width * 0.5 + u_soft, d); return vec4(mix(vec3(luma(c.rgb)), c.rgb, k), c.a); }` },
  { id: 'curves', name: 'Curves', group: 'Colour', params: [f('shadows', 'Shadows', -0.5, 0.5, 0), f('midtones', 'Midtones', -0.5, 0.5, 0), f('highlights', 'Highlights', -0.5, 0.5, 0), f('s', 'S-curve', 0, 1, 0)],
    glsl: `${GAMMA} vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 g = toG(c.rgb);
      vec3 o = g + u_shadows * (1.0 - g) * (1.0 - g) * 2.0 * (1.0 - g) + u_midtones * 4.0 * g * (1.0 - g) + u_highlights * g * g;
      vec3 sc = o * o * (3.0 - 2.0 * o); o = mix(o, sc, u_s); return vec4(toL(clamp(o, 0.0, 1.0)), c.a); }` },
  { id: 'vibrance', name: 'Vibrance', group: 'Colour', params: [f('amount', 'Amount', -1, 2, 0.5)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); float mx = max(c.r, max(c.g, c.b)); float mn = min(c.r, min(c.g, c.b)); float sat = (mx - mn) / (mx + 1e-4); float l = luma(c.rgb); return vec4(max(mix(vec3(l), c.rgb, 1.0 + u_amount * (1.0 - sat)), 0.0), c.a); }' },
  // ------------------------------------------------------------ distort
  { id: 'fisheye', name: 'Fish eye', group: 'Distort', params: [f('amount', 'Amount', -1, 1, 0.5), pt('center', 'Centre', [0.5, 0.5])],
    glsl: 'vec4 fx(vec2 uv){ vec2 p = (uv - u_center) * vec2(res.x / res.y, 1.0); float r = length(p); float k = 1.0 + u_amount * r * r * 2.0; p /= k; return src(p / vec2(res.x / res.y, 1.0) + u_center); }' },
  { id: 'sphere', name: 'Sphere', group: 'Distort', params: [f('radius', 'Radius', 0.05, 1, 0.4), f('refraction', 'Bulge', 0, 2, 1), pt('center', 'Centre', [0.5, 0.5])],
    glsl: `vec4 fx(vec2 uv){ vec2 p = (uv - u_center) * vec2(res.x / res.y, 1.0); float r = length(p) / u_radius; if (r >= 1.0) return src(uv);
      float z = sqrt(1.0 - r * r); vec2 q = p * mix(1.0, z, u_refraction * 0.6); vec4 c = src(q / vec2(res.x / res.y, 1.0) + u_center); return vec4(c.rgb * (0.6 + 0.4 * z), c.a); }` },
  { id: 'slice-shift', name: 'Slice shift', group: 'Distort', params: [i('slices', 'Slices', 2, 64, 12), f('amount', 'Amount', 0, 0.5, 0.08), f('speed', 'Change (a second)', 0, 30, 4), b('vertical', 'Vertical', false)],
    glsl: `vec4 fx(vec2 uv){ float a = u_vertical > 0.5 ? uv.x : uv.y; float k = floor(a * u_slices); float tt = floor(time * u_speed);
      float o = (hash(vec2(k, tt)) - 0.5) * 2.0 * u_amount; return src(u_vertical > 0.5 ? uv + vec2(0.0, o) : uv + vec2(o, 0.0)); }` },
  { id: 'tiles', name: 'Tiles with gaps', group: 'Distort', params: [i('count', 'Across', 1, 40, 8), f('gap', 'Gap', 0, 0.4, 0.06), c('grout', 'Gap colour', '#000000'), f('round', 'Rounding', 0, 0.5, 0.1)],
    glsl: `vec4 fx(vec2 uv){ vec2 n = vec2(u_count, max(1.0, floor(u_count * res.y / res.x + 0.5))); vec2 cell = floor(uv * n); vec2 f2 = fract(uv * n) - 0.5;
      vec2 d = abs(f2) - (0.5 - u_gap * 0.5 - u_round); float sd = length(max(d, 0.0)) - u_round; vec4 c = src((cell + 0.5) / n + f2 / n * (1.0 - u_gap));
      return mix(vec4(u_grout, 1.0), c, 1.0 - smoothstep(-0.01, 0.01, sd)); }` },
  { id: 'perspective', name: 'Perspective', group: 'Distort', params: [f('tiltx', 'Tilt left/right', -1, 1, 0), f('tilty', 'Tilt up/down', -1, 1, 0.3), f('zoom', 'Zoom', 0.3, 3, 1)],
    glsl: `vec4 fx(vec2 uv){ vec2 p = uv - 0.5; float w = 1.0 + p.x * u_tiltx + p.y * u_tilty; if (w <= 0.05) return vec4(0.0);
      vec2 q = p / w / u_zoom + 0.5; if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) return vec4(0.0); return src(q); }` },
  { id: 'shear', name: 'Shear', group: 'Distort', params: [f('x', 'Horizontal', -2, 2, 0.3), f('y', 'Vertical', -2, 2, 0)],
    glsl: 'vec4 fx(vec2 uv){ vec2 p = uv - 0.5; p = vec2(p.x + p.y * u_x, p.y + p.x * u_y); return src(fract(p + 0.5)); }' },
  { id: 'infinite-zoom', name: 'Infinite zoom', group: 'Time', feedback: true, params: [f('zoom', 'Zoom', 0.5, 0.99, 0.85), f('rotate', 'Turn', -30, 30, 3), f('keep', 'Inner picture', 0.1, 0.9, 0.5)],
    glsl: `vec4 fx(vec2 uv){ vec2 p = uv - 0.5; float k = u_keep; vec4 cur = src(uv);
      vec2 q = rot2(p / u_zoom, radians(u_rotate)) + 0.5; vec4 prev = (q.x >= 0.0 && q.y >= 0.0 && q.x <= 1.0 && q.y <= 1.0) ? last(q) : vec4(0.0);
      float inside = step(max(abs(p.x), abs(p.y)), k * 0.5); return mix(cur, prev, inside * 0.97); }` },
  { id: 'stretch', name: 'Stretch', group: 'Distort', params: [f('amount', 'Amount', -1, 1, 0.4), f('angle', 'Direction', 0, 180, 0), pt('center', 'Centre', [0.5, 0.5])],
    glsl: `vec4 fx(vec2 uv){ vec2 dir = vec2(cos(radians(u_angle)), sin(radians(u_angle))); vec2 p = uv - u_center; float a = dot(p, dir);
      float k = 1.0 + u_amount * (1.0 - smoothstep(0.0, 0.7, abs(a))); return src(u_center + p - dir * a + dir * a / k); }` },
  // ------------------------------------------------------------ blur
  { id: 'zoom-blur', name: 'Zoom blur', group: 'Blur', params: [f('amount', 'Amount', 0, 0.5, 0.15), pt('center', 'Centre', [0.5, 0.5])],
    glsl: 'vec4 fx(vec2 uv){ vec4 acc = vec4(0.0); for (int k = 0; k < 20; k++) { float s = 1.0 - u_amount * float(k) / 19.0; acc += src(u_center + (uv - u_center) * s); } return acc / 20.0; }' },
  { id: 'tilt-shift', name: 'Tilt shift', group: 'Blur', params: [f('focus', 'Sharp line', 0, 1, 0.5), f('band', 'Sharp band', 0, 0.8, 0.15), f('blur', 'Blur (pixels)', 0, 30, 10), f('sat', 'Saturation', 0, 2, 1.3)],
    glsl: `vec4 fx(vec2 uv){ float d = max(0.0, abs(uv.y - u_focus) - u_band * 0.5); float r = clamp(d * 4.0, 0.0, 1.0) * u_blur; vec4 acc = vec4(0.0); float n = 0.0;
      for (int x = -3; x <= 3; x++) for (int y = -3; y <= 3; y++) { vec2 o = vec2(float(x), float(y)) / 3.0 * r / res; acc += src(uv + o); n += 1.0; }
      vec4 c = acc / n; return vec4(mix(vec3(luma(c.rgb)), c.rgb, u_sat), c.a); }` },
  { id: 'bokeh', name: 'Bokeh', group: 'Blur', params: [f('radius', 'Radius (pixels)', 0, 40, 12), f('bright', 'Highlight boost', 0, 4, 1.5)],
    glsl: `vec4 fx(vec2 uv){ vec3 acc = vec3(0.0); float wsum = 0.0; float a = 0.0;
      for (int k = 0; k < 48; k++) { float t = float(k) / 48.0; float rr = sqrt(t); float an = float(k) * 2.39996; vec2 o = vec2(cos(an), sin(an)) * rr * u_radius / res;
        vec4 s = src(uv + o); float w = 1.0 + pow(luma(s.rgb), 2.0) * u_bright; acc += s.rgb * w; wsum += w; a += s.a; }
      return vec4(acc / wsum, a / 48.0); }` },
  { id: 'smart-blur', name: 'Smart blur', group: 'Blur', params: [f('radius', 'Radius (pixels)', 1, 12, 4), f('edges', 'Keep edges', 0.01, 1, 0.15)],
    glsl: `vec4 fx(vec2 uv){ vec4 c0 = src(uv); vec3 acc = vec3(0.0); float ws = 0.0;
      for (int x = -3; x <= 3; x++) for (int y = -3; y <= 3; y++) { vec2 o = vec2(float(x), float(y)) / 3.0 * u_radius / res; vec3 s = src(uv + o).rgb;
        float w = exp(-dot(s - c0.rgb, s - c0.rgb) / (u_edges * u_edges)); acc += s * w; ws += w; }
      return vec4(acc / ws, c0.a); }` },
  // ------------------------------------------------------------ stylise
  { id: 'pencil', name: 'Pencil sketch', group: 'Stylise', params: [f('strength', 'Lines', 0.5, 8, 3), f('paper', 'Paper', 0, 1, 0.9), b('color', 'Keep colour', false)],
    glsl: `${GAMMA} vec4 fx(vec2 uv){ vec2 px = 1.0 / res; float l00 = luma(toG(src(uv - px).rgb)), l10 = luma(toG(src(uv + vec2(px.x, -px.y)).rgb)), l01 = luma(toG(src(uv + vec2(-px.x, px.y)).rgb)), l11 = luma(toG(src(uv + px).rgb));
      float e = length(vec2(l00 - l11, l10 - l01)) * u_strength; float g = clamp(1.0 - e, 0.0, 1.0) * u_paper + (1.0 - u_paper) * 0.5;
      g *= 0.92 + 0.08 * hash(floor(uv * res / 2.0)); vec3 o = u_color > 0.5 ? toG(src(uv).rgb) * g : vec3(g); return vec4(toL(o), src(uv).a); }` },
  { id: 'cross-hatch', name: 'Cross hatch', group: 'Stylise', params: [f('spacing', 'Line spacing', 3, 30, 8), c('ink', 'Ink', '#101820'), c('paper', 'Paper', '#f4efe2')],
    glsl: `${GAMMA} vec4 fx(vec2 uv){ vec4 c = src(uv); float l = luma(toG(c.rgb)); vec2 p = uv * res; float s = u_spacing; float ink = 0.0;
      if (l < 0.8 && mod(p.x + p.y, s) < 1.2) ink = 1.0; if (l < 0.6 && mod(p.x - p.y, s) < 1.2) ink = 1.0;
      if (l < 0.4 && mod(p.x + p.y - s * 0.5, s) < 1.2) ink = 1.0; if (l < 0.2 && mod(p.x - p.y - s * 0.5, s) < 1.2) ink = 1.0;
      return vec4(mix(u_paper, u_ink, ink), c.a); }` },
  { id: 'stained-glass', name: 'Stained glass', group: 'Stylise', params: [f('cells', 'Cells across', 4, 120, 30), f('lead', 'Lead lines', 0, 0.3, 0.08), c('leadc', 'Lead colour', '#101010')],
    glsl: `vec4 fx(vec2 uv){ vec2 asp = vec2(res.x / res.y, 1.0); vec2 p = uv * asp * u_cells / asp.x; vec2 ip = floor(p); float d1 = 9.0, d2 = 9.0; vec2 best = vec2(0.0);
      for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) { vec2 g = ip + vec2(float(x), float(y)); vec2 o = g + vec2(hash(g), hash(g + 7.3)); float d = length(p - o);
        if (d < d1) { d2 = d1; d1 = d; best = o; } else if (d < d2) { d2 = d; } }
      vec4 c = src(best / (asp * u_cells / asp.x)); float edge = smoothstep(u_lead * 0.5, u_lead, d2 - d1); return vec4(mix(u_leadc, c.rgb * 1.1, edge), c.a); }` },
  { id: 'pixel-sort', name: 'Pixel sort', group: 'Stylise', params: [f('threshold', 'Bright above', 0, 1, 0.5), f('length', 'Length (pixels)', 2, 200, 60), b('vertical', 'Vertical', true)],
    glsl: `vec4 fx(vec2 uv){ vec2 dir = u_vertical > 0.5 ? vec2(0.0, 1.0) : vec2(1.0, 0.0); vec4 c = src(uv); if (luma(c.rgb) < u_threshold) return c; vec4 best = c;
      for (int k = 1; k < 24; k++) { vec4 s = src(uv - dir * float(k) / 23.0 * u_length / res); if (luma(s.rgb) < u_threshold) break; if (luma(s.rgb) > luma(best.rgb)) best = s; }
      return best; }` },
  { id: 'bricks', name: 'Bricks', group: 'Stylise', params: [i('size', 'Brick (pixels)', 4, 80, 16), f('shade', 'Studs', 0, 1, 0.5)],
    glsl: `vec4 fx(vec2 uv){ vec2 p = uv * res / u_size; vec2 cell = floor(p); vec2 f2 = fract(p) - 0.5; vec4 c = src((cell + 0.5) * u_size / res);
      float r = length(f2); float stud = smoothstep(0.32, 0.28, r) * (0.5 + 0.5 * dot(normalize(f2 + 1e-4), vec2(-0.7, 0.7))); float edge = smoothstep(0.5, 0.44, max(abs(f2.x), abs(f2.y)));
      return vec4(c.rgb * (0.75 + 0.25 * edge) * (1.0 + stud * u_shade * 0.4), c.a); }` },
  { id: 'contour', name: 'Contour lines', group: 'Stylise', params: [i('lines', 'Lines', 2, 40, 10), f('width', 'Line width', 0.01, 0.4, 0.08), c('color', 'Line colour', '#7ee787'), b('keep', 'Keep picture', true)],
    glsl: `${GAMMA} vec4 fx(vec2 uv){ vec4 c = src(uv); float l = luma(toG(c.rgb)) * u_lines; float d = abs(fract(l) - 0.5);
      float line = smoothstep(0.5 - u_width - 0.03, 0.5 - u_width, d); vec3 base = u_keep > 0.5 ? c.rgb * 0.5 : vec3(0.0); return vec4(mix(base, u_color, line), c.a); }` },
  { id: 'prism', name: 'Prism', group: 'Stylise', params: [i('copies', 'Copies', 2, 8, 3), f('spread', 'Spread', 0, 0.3, 0.05), f('spin', 'Spin (turns a second)', -1, 1, 0.05)],
    glsl: `vec4 fx(vec2 uv){ vec4 acc = vec4(0.0); for (int k = 0; k < 8; k++) { if (float(k) >= u_copies) break; float a = float(k) / u_copies * TAU + time * u_spin * TAU;
      vec3 tint = hsv2rgb(vec3(float(k) / u_copies, 0.7, 1.0)); vec4 s = src(uv + vec2(cos(a), sin(a)) * u_spread); acc += vec4(s.rgb * tint, s.a); }
      return acc / u_copies * 1.6; }` },
  { id: 'light-leak', name: 'Light leaks', group: 'Stylise', params: [f('amount', 'Amount', 0, 1, 0.5), f('speed', 'Speed', 0, 2, 0.2), c('color', 'Colour', '#ff8a3d')],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); float n = fbm(vec2(uv.x * 1.5 + time * u_speed, uv.y * 0.8 - time * u_speed * 0.5), 3); float edge = smoothstep(0.4, 1.0, max(uv.x, 1.0 - uv.y) + n * 0.4);
      return vec4(c.rgb + u_color * edge * u_amount * 1.5, c.a); }` },
  { id: 'lens-flare', name: 'Lens flare', group: 'Stylise', params: [pt('pos', 'Light', [0.75, 0.75]), f('amount', 'Amount', 0, 2, 0.8), c('color', 'Colour', '#ffd8a8')],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); vec2 asp = vec2(res.x / res.y, 1.0); vec2 p = (uv - u_pos) * asp; vec2 axis = (vec2(0.5) - u_pos) * asp; float glow = 0.02 / (dot(p, p) + 0.02);
      float ghosts = 0.0; for (int k = 1; k <= 4; k++) { vec2 g = u_pos * asp + axis * float(k) * 0.55; float d = length(uv * asp - g); ghosts += smoothstep(0.06 + float(k) * 0.01, 0.0, d) * 0.3; }
      float streak = 0.004 / (abs(p.y) + 0.004) * smoothstep(0.6, 0.0, abs(p.x)); return vec4(c.rgb + u_color * (glow + ghosts + streak * 0.5) * u_amount, c.a); }` },
  { id: 'bloom', name: 'Bloom', group: 'Stylise', params: [f('threshold', 'Brighter than', 0, 2, 0.7), f('radius', 'Radius (pixels)', 1, 60, 20), f('amount', 'Amount', 0, 3, 1)],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 acc = vec3(0.0); float n = 0.0;
      for (int k = 0; k < 32; k++) { float t = float(k) / 32.0; float an = float(k) * 2.39996; vec2 o = vec2(cos(an), sin(an)) * sqrt(t) * u_radius / res; vec3 s = src(uv + o).rgb; acc += max(s - u_threshold, 0.0); n += 1.0; }
      return vec4(c.rgb + acc / n * u_amount * 4.0, c.a); }` },
  // ------------------------------------------------------------ mask and reveal
  { id: 'wipe', name: 'Wipe', group: 'Mask', params: [f('progress', 'Progress', 0, 1, 0.5), f('angle', 'Angle', 0, 360, 0), f('soft', 'Softness', 0, 0.5, 0.05)],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); vec2 d = vec2(cos(radians(u_angle)), sin(radians(u_angle))); float a = dot(uv - 0.5, d) / (abs(d.x) * 0.5 + abs(d.y) * 0.5) * 0.5 + 0.5;
      float k = 1.0 - smoothstep(u_progress - u_soft, u_progress + u_soft + 1e-4, a + u_soft * (1.0 - 2.0 * u_progress)); return vec4(c.rgb, c.a * k); }` },
  { id: 'iris', name: 'Iris', group: 'Mask', params: [f('progress', 'Opening', 0, 1, 0.5), pt('center', 'Centre', [0.5, 0.5]), f('soft', 'Softness', 0, 0.3, 0.03)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); float r = length((uv - u_center) * vec2(res.x / res.y, 1.0)); float R = u_progress * 1.2; return vec4(c.rgb, c.a * (1.0 - smoothstep(R - u_soft, R + 1e-4, r))); }' },
  { id: 'gradient-mask', name: 'Gradient mask', group: 'Mask', params: [ch('shape', 'Shape', ['Linear', 'Radial']), f('angle', 'Angle', 0, 360, 90), f('start', 'From', 0, 1, 0.3), f('end', 'To', 0, 1, 0.8), b('invert', 'Invert', false)],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); float a; if (u_shape < 0.5) { vec2 d = vec2(cos(radians(u_angle)), sin(radians(u_angle))); a = dot(uv - 0.5, d) + 0.5; }
      else a = length((uv - 0.5) * vec2(res.x / res.y, 1.0)) * 1.4; float k = 1.0 - smoothstep(u_start, u_end + 1e-4, a); if (u_invert > 0.5) k = 1.0 - k; return vec4(c.rgb, c.a * k); }` },
  { id: 'soft-edges', name: 'Soft edges', group: 'Mask', params: [f('left', 'Left', 0, 0.5, 0.05), f('right', 'Right', 0, 0.5, 0.05), f('top', 'Top', 0, 0.5, 0.05), f('bottom', 'Bottom', 0, 0.5, 0.05), f('curve', 'Curve', 0.5, 3, 1.5)],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); float k = smoothstep(0.0, u_left + 1e-4, uv.x) * smoothstep(0.0, u_right + 1e-4, 1.0 - uv.x) * smoothstep(0.0, u_bottom + 1e-4, uv.y) * smoothstep(0.0, u_top + 1e-4, 1.0 - uv.y);
      return vec4(c.rgb, c.a * pow(k, u_curve)); }` },
  // ------------------------------------------------------------ time
  { id: 'slit-scan', name: 'Slit scan', group: 'Time', feedback: true, params: [f('speed', 'Pixels a frame', 1, 20, 2), b('vertical', 'Vertical', false), f('slit', 'Slit', 0, 1, 0.5)],
    glsl: `vec4 fx(vec2 uv){ vec2 step2 = (u_vertical > 0.5 ? vec2(0.0, u_speed) : vec2(u_speed, 0.0)) / res; float a = u_vertical > 0.5 ? uv.y : uv.x;
      if (abs(a - u_slit) < (u_vertical > 0.5 ? u_speed / res.y : u_speed / res.x)) return src(uv); return last(uv + (a > u_slit ? -step2 : step2)); }` },
  { id: 'mirror-tiles', name: 'Mirror tiles', group: 'Distort', params: [i('x', 'Across', 1, 16, 2), i('y', 'Down', 1, 16, 2), f('offset', 'Slide', -1, 1, 0)],
    glsl: 'vec4 fx(vec2 uv){ vec2 n = vec2(u_x, u_y); vec2 p = uv * n + vec2(u_offset, 0.0); vec2 k = floor(p); vec2 f2 = fract(p); f2 = mix(f2, 1.0 - f2, mod(k, 2.0)); return src(f2); }' },
  { id: 'color-trails', name: 'Colour trails', group: 'Time', feedback: true, params: [f('keep', 'Keep', 0.5, 0.99, 0.9), f('hue', 'Hue drift', 0, 0.1, 0.02), f('zoom', 'Grow', 0.98, 1.05, 1.0)],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); vec4 l = last((uv - 0.5) / u_zoom + 0.5); vec3 h = rgb2hsv(max(l.rgb, 0.0)); h.x = fract(h.x + u_hue); vec3 tr = hsv2rgb(h) * u_keep;
      return vec4(max(c.rgb, tr), max(c.a, l.a * u_keep)); }` },
  { id: 'datamosh', name: 'Datamosh', group: 'Time', feedback: true, params: [f('amount', 'Smear', 0, 1, 0.7), f('block', 'Block (pixels)', 4, 64, 16), f('refresh', 'Refresh (a second)', 0, 4, 0.5)],
    glsl: `vec4 fx(vec2 uv){ vec2 blk = floor(uv * res / u_block); vec4 c = src(uv); float t = floor(time * u_refresh * 4.0); if (hash(blk + t) < 0.05 * u_refresh) return c;
      vec2 mv = (vec2(hash(blk + 3.1 + t * 0.0), hash(blk + 7.7)) - 0.5) * 2.0 * u_block / res * u_amount; float diff = length(c.rgb - last(uv).rgb);
      return diff > 0.35 * (1.0 - u_amount) + 0.05 ? mix(last(uv + mv), c, 0.15) : last(uv + mv * 0.5); }` },
  { id: 'beat-flash', name: 'Beat flash', group: 'Time', params: [c('color', 'Colour', '#ffffff'), f('every', 'Every (beats)', 0.25, 8, 1), f('decay', 'Decay', 2, 30, 10), f('amount', 'Amount', 0, 1, 0.6)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); float p = fract(beat / u_every); return vec4(mix(c.rgb, u_color, u_amount * exp(-p * u_decay)), c.a); }' },
  { id: 'beat-shake', name: 'Beat shake', group: 'Time', params: [f('amount', 'Amount', 0, 0.1, 0.02), f('every', 'Every (beats)', 0.25, 8, 1), f('decay', 'Decay', 2, 30, 8)],
    glsl: 'vec4 fx(vec2 uv){ float p = fract(beat / u_every); float k = floor(beat / u_every); vec2 o = (vec2(hash(vec2(k, 1.0)), hash(vec2(k, 2.0))) - 0.5) * 2.0 * u_amount * exp(-p * u_decay); return src(uv + o); }' },
  { id: 'beat-flip', name: 'Beat flip', group: 'Time', params: [f('every', 'Every (beats)', 0.25, 8, 1), ch('mode', 'Change', ['Mirror', 'Flip', 'Both', 'Random'])],
    glsl: `vec4 fx(vec2 uv){ float k = floor(beat / u_every); float m = floor(u_mode + 0.5); float s = mod(k, 4.0);
      if (m == 3.0) s = floor(hash(vec2(k, 5.0)) * 4.0); vec2 q = uv; bool fx1 = (m == 0.0 || m == 2.0 || m == 3.0) && (s == 1.0 || s == 3.0); bool fy = (m == 1.0 || m == 2.0 || m == 3.0) && (s == 2.0 || s == 3.0);
      if (m == 1.0) fy = mod(k, 2.0) == 1.0; if (m == 0.0) fx1 = mod(k, 2.0) == 1.0; if (fx1) q.x = 1.0 - q.x; if (fy) q.y = 1.0 - q.y; return src(q); }` },
];
