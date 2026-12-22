// Video effects for mixer clips, layers and compositions (and the Effect TOP of node networks).
// Each effect is a fragment shader body `vec4 fx(vec2 uv)` that reads its input with `src(uv)`;
// parameters arrive as uniforms `u_<key>`. Effects run in linear light on half-float textures.

import * as THREE from 'three';
import type { FxInstance } from '../../shared/model';
import { PRELUDE, QUAD_VERT, pass, linearColor, copy, makeTarget, type TargetPool } from './gl';
import { ShaderRunner, type ShaderProgram } from './shaders';
import { MORE_EFFECTS } from './effects2';
import { EFFECTS_3 } from './effects3';

export type FxParamKind = 'float' | 'int' | 'bool' | 'color' | 'choice' | 'point' | 'text' | 'image' | 'network';

export interface FxParam {
  key: string;
  label: string;
  kind: FxParamKind;
  min?: number;
  max?: number;
  step?: number;
  default: number | string | boolean | number[];
  options?: string[];
  /** A point that is a width and height (not a place): its y is not turned to the shader's y-up. */
  extent?: boolean;
}

export interface FxDef {
  id: string;
  name: string;
  group: 'Colour' | 'Distort' | 'Blur' | 'Stylise' | 'Time' | 'Key' | 'Mask' | 'Shaders' | 'Plug-ins' | 'Patches';
  /** Not a shader: a node network does the work (Wire-like patches). */
  custom?: 'network';
  params: FxParam[];
  glsl: string;
  /** Imported shader (ISF, Shadertoy): runs its own passes instead of `glsl`. */
  program?: ShaderProgram;
  /** Reads its own previous output (`last(uv)`): trails, feedback. */
  feedback?: boolean;
  help?: string;
}

const f = (key: string, label: string, min: number, max: number, def: number, step?: number): FxParam => ({ key, label, kind: 'float', min, max, default: def, step });
const i = (key: string, label: string, min: number, max: number, def: number): FxParam => ({ key, label, kind: 'int', min, max, default: def, step: 1 });
const b = (key: string, label: string, def: boolean): FxParam => ({ key, label, kind: 'bool', default: def });
const c = (key: string, label: string, def: string): FxParam => ({ key, label, kind: 'color', default: def });
const ch = (key: string, label: string, options: string[], def = 0): FxParam => ({ key, label, kind: 'choice', default: def, options });
const pt = (key: string, label: string, def: [number, number]): FxParam => ({ key, label, kind: 'point', default: def });

export const EFFECTS: FxDef[] = [
  // ------------------------------------------------------------ colour
  { id: 'brightness', name: 'Brightness & contrast', group: 'Colour', params: [f('bright', 'Brightness', -1, 1, 0), f('contrast', 'Contrast', 0, 3, 1)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); c.rgb = (c.rgb - 0.18) * u_contrast + 0.18 + u_bright * 0.5; return vec4(max(c.rgb, 0.0), c.a); }' },
  { id: 'hsl', name: 'Hue & saturation', group: 'Colour', params: [f('hue', 'Hue', -180, 180, 0), f('sat', 'Saturation', 0, 3, 1), f('light', 'Lightness', -1, 1, 0)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 h = rgb2hsv(c.rgb); h.x = fract(h.x + u_hue / 360.0); h.y = clamp(h.y * u_sat, 0.0, 1.0); h.z = max(0.0, h.z * (1.0 + u_light)); return vec4(hsv2rgb(h), c.a); }' },
  { id: 'invert', name: 'Invert', group: 'Colour', params: [f('amount', 'Amount', 0, 1, 1)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); return vec4(mix(c.rgb, vec3(1.0) - clamp(c.rgb, 0.0, 1.0), u_amount), c.a); }' },
  { id: 'colorize', name: 'Colourise', group: 'Colour', params: [c('color', 'Colour', '#3fb6ff'), f('amount', 'Amount', 0, 1, 1)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); return vec4(mix(c.rgb, luma(c.rgb) * u_color * 2.0, u_amount), c.a); }' },
  { id: 'tint', name: 'Tint', group: 'Colour', params: [c('color', 'Colour', '#ffb347')],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); return vec4(c.rgb * u_color, c.a); }' },
  { id: 'threshold', name: 'Threshold', group: 'Colour', params: [f('level', 'Level', 0, 1, 0.3), f('soft', 'Softness', 0, 0.5, 0.02), c('dark', 'Dark', '#000000'), c('light', 'Light', '#ffffff')],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); float t = smoothstep(u_level - u_soft, u_level + u_soft + 1e-4, luma(c.rgb)); return vec4(mix(u_dark, u_light, t), c.a); }' },
  { id: 'posterize', name: 'Posterise', group: 'Colour', params: [i('levels', 'Levels', 2, 32, 5)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 g = pow(max(c.rgb, 0.0), vec3(1.0/2.2)); g = floor(g * u_levels + 0.5) / u_levels; return vec4(pow(g, vec3(2.2)), c.a); }' },
  { id: 'levels', name: 'Levels', group: 'Colour', params: [f('black', 'Black', 0, 1, 0), f('white', 'White', 0, 1, 1), f('gamma', 'Gamma', 0.1, 5, 1)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 v = clamp((c.rgb - u_black) / max(u_white - u_black, 1e-3), 0.0, 1.0); return vec4(pow(v, vec3(1.0 / u_gamma)), c.a); }' },
  { id: 'rgb-split', name: 'RGB split', group: 'Colour', params: [f('amount', 'Amount', 0, 0.1, 0.01, 0.001), f('angle', 'Angle', 0, 360, 0)],
    glsl: 'vec4 fx(vec2 uv){ vec2 d = vec2(cos(radians(u_angle)), sin(radians(u_angle))) * u_amount; vec4 c = src(uv); return vec4(src(uv + d).r, c.g, src(uv - d).b, c.a); }' },
  { id: 'sepia', name: 'Sepia', group: 'Colour', params: [f('amount', 'Amount', 0, 1, 1)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 s = vec3(dot(c.rgb, vec3(0.393,0.769,0.189)), dot(c.rgb, vec3(0.349,0.686,0.168)), dot(c.rgb, vec3(0.272,0.534,0.131))); return vec4(mix(c.rgb, s, u_amount), c.a); }' },
  { id: 'duotone', name: 'Duotone', group: 'Colour', params: [c('dark', 'Shadows', '#1b0f4d'), c('light', 'Highlights', '#ffd166')],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); return vec4(mix(u_dark, u_light, clamp(pow(luma(c.rgb), 0.4545), 0.0, 1.0)), c.a); }' },
  { id: 'solarize', name: 'Solarise', group: 'Colour', params: [f('level', 'Threshold', 0, 1, 0.5)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); vec3 v = clamp(c.rgb, 0.0, 1.0); return vec4(mix(v, 1.0 - v, step(u_level, v)), c.a); }' },
  { id: 'fade', name: 'Fade to colour', group: 'Colour', params: [c('color', 'Colour', '#000000'), f('amount', 'Amount', 0, 1, 0.5)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); return vec4(mix(c.rgb, u_color, u_amount), c.a); }' },

  // ------------------------------------------------------------ distort
  { id: 'mirror', name: 'Mirror', group: 'Distort', params: [ch('mode', 'Mode', ['Left to right', 'Right to left', 'Top to bottom', 'Bottom to top', 'Four ways'])],
    glsl: `vec4 fx(vec2 uv){ int m = int(u_mode + 0.5);
      if (m == 0) uv.x = uv.x > 0.5 ? 1.0 - uv.x : uv.x;
      else if (m == 1) uv.x = uv.x < 0.5 ? 1.0 - uv.x : uv.x;
      else if (m == 2) uv.y = uv.y < 0.5 ? 1.0 - uv.y : uv.y;
      else if (m == 3) uv.y = uv.y > 0.5 ? 1.0 - uv.y : uv.y;
      else { uv = 0.5 - abs(uv - 0.5); }
      return src(uv); }` },
  { id: 'kaleido', name: 'Kaleidoscope', group: 'Distort', params: [i('segments', 'Segments', 2, 24, 6), f('rotation', 'Rotation', 0, 360, 0), f('zoom', 'Zoom', 0.2, 4, 1), pt('center', 'Centre', [0.5, 0.5])],
    glsl: `vec4 fx(vec2 uv){ vec2 p = (uv - u_center) * vec2(res.x / res.y, 1.0);
      float r = length(p) / u_zoom; float a = atan(p.y, p.x) + radians(u_rotation);
      float s = TAU / u_segments; a = mod(a, s); a = abs(a - s * 0.5);
      vec2 q = vec2(cos(a), sin(a)) * r; q.x /= res.x / res.y; return src(fract(q + 0.5)); }` },
  { id: 'wave', name: 'Wave', group: 'Distort', params: [f('amp', 'Amount', 0, 0.2, 0.02, 0.001), f('freq', 'Frequency', 0, 60, 10), f('speed', 'Speed', 0, 10, 1), ch('axis', 'Direction', ['Horizontal', 'Vertical', 'Both'])],
    glsl: `vec4 fx(vec2 uv){ int a = int(u_axis + 0.5); vec2 d = vec2(0.0);
      if (a != 1) d.x = sin(uv.y * u_freq + time * u_speed * TAU) * u_amp;
      if (a != 0) d.y = sin(uv.x * u_freq + time * u_speed * TAU) * u_amp;
      return src(uv + d); }` },
  { id: 'twirl', name: 'Twirl', group: 'Distort', params: [f('angle', 'Angle', -720, 720, 180), f('radius', 'Radius', 0, 1, 0.5), pt('center', 'Centre', [0.5, 0.5])],
    glsl: `vec4 fx(vec2 uv){ vec2 a = vec2(res.x / res.y, 1.0); vec2 p = (uv - u_center) * a; float r = length(p);
      float k = 1.0 - smoothstep(0.0, max(u_radius, 1e-3), r); p = rot2(p, radians(u_angle) * k * k); return src(p / a + u_center); }` },
  { id: 'pixelate', name: 'Pixelate', group: 'Distort', params: [f('size', 'Pixel size', 1, 200, 16)],
    glsl: 'vec4 fx(vec2 uv){ vec2 s = vec2(u_size) / res; return src((floor(uv / s) + 0.5) * s); }' },
  { id: 'bulge', name: 'Bulge', group: 'Distort', params: [f('amount', 'Amount', -1, 1, 0.5), f('radius', 'Radius', 0.05, 1, 0.5), pt('center', 'Centre', [0.5, 0.5])],
    glsl: `vec4 fx(vec2 uv){ vec2 a = vec2(res.x / res.y, 1.0); vec2 p = (uv - u_center) * a; float r = length(p) / u_radius;
      if (r < 1.0) p *= mix(1.0, smoothstep(0.0, 1.0, r), u_amount); return src(p / a + u_center); }` },
  { id: 'ripple', name: 'Ripple', group: 'Distort', params: [f('amp', 'Amount', 0, 0.1, 0.02, 0.001), f('freq', 'Rings', 1, 80, 30), f('speed', 'Speed', 0, 10, 2), pt('center', 'Centre', [0.5, 0.5])],
    glsl: `vec4 fx(vec2 uv){ vec2 a = vec2(res.x / res.y, 1.0); vec2 p = (uv - u_center) * a; float r = length(p);
      vec2 d = r > 0.0 ? p / r : vec2(0.0); return src(uv + d / a * sin(r * u_freq - time * u_speed * TAU) * u_amp); }` },
  { id: 'polar', name: 'Polar', group: 'Distort', params: [ch('mode', 'Mode', ['Rectangular to polar', 'Polar to rectangular'])],
    glsl: `vec4 fx(vec2 uv){ if (u_mode < 0.5) { vec2 p = uv - 0.5; return src(vec2(atan(p.y, p.x) / TAU + 0.5, length(p) * 2.0)); }
      float a = (uv.x - 0.5) * TAU; return src(0.5 + vec2(cos(a), sin(a)) * uv.y * 0.5); }` },
  { id: 'tile', name: 'Tile', group: 'Distort', params: [f('x', 'Across', 1, 16, 2, 1), f('y', 'Down', 1, 16, 2, 1), b('mirror', 'Mirror', false)],
    glsl: `vec4 fx(vec2 uv){ vec2 p = uv * vec2(u_x, u_y); vec2 cell = floor(p); vec2 q = fract(p);
      if (u_mirror > 0.5) q = mix(q, 1.0 - q, mod(cell, 2.0)); return src(q); }` },
  { id: 'transform', name: 'Transform', group: 'Distort', params: [f('x', 'Move X', -1, 1, 0), f('y', 'Move Y', -1, 1, 0), f('scale', 'Scale', 0, 5, 1), f('rotation', 'Rotation', -360, 360, 0)],
    glsl: `vec4 fx(vec2 uv){ vec2 a = vec2(res.x / res.y, 1.0); vec2 p = (uv - 0.5 - vec2(u_x, u_y) * 0.5) * a;
      p = rot2(p, -radians(u_rotation)) / max(u_scale, 1e-3); vec2 q = p / a + 0.5;
      if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) return vec4(0.0); return src(q); }` },
  { id: 'flip', name: 'Flip', group: 'Distort', params: [b('h', 'Horizontal', true), b('v', 'Vertical', false)],
    glsl: 'vec4 fx(vec2 uv){ if (u_h > 0.5) uv.x = 1.0 - uv.x; if (u_v > 0.5) uv.y = 1.0 - uv.y; return src(uv); }' },
  { id: 'displace', name: 'Noise displace', group: 'Distort', params: [f('amount', 'Amount', 0, 0.3, 0.05, 0.001), f('scale', 'Scale', 0.5, 20, 4), f('speed', 'Speed', 0, 5, 0.5)],
    glsl: `vec4 fx(vec2 uv){ vec2 n = vec2(fbm(uv * u_scale + time * u_speed, 3), fbm(uv * u_scale + 31.7 - time * u_speed, 3)) - 0.5;
      return src(uv + n * u_amount * 2.0); }` },
  { id: 'shift', name: 'Scroll', group: 'Distort', params: [f('x', 'Speed X', -2, 2, 0.1), f('y', 'Speed Y', -2, 2, 0)],
    glsl: 'vec4 fx(vec2 uv){ return src(fract(uv + vec2(u_x, u_y) * time)); }' },

  // ------------------------------------------------------------ blur
  { id: 'blur', name: 'Blur', group: 'Blur', params: [f('radius', 'Radius', 0, 60, 8)],
    glsl: `vec4 fx(vec2 uv){ if (u_radius < 0.5) return src(uv); vec4 acc = vec4(0.0); float w = 0.0;
      for (int k = 0; k < 48; k++) { float fk = float(k); float r = sqrt((fk + 0.5) / 48.0); float a = fk * 2.39996;
        vec2 o = vec2(cos(a), sin(a)) * r * u_radius / res; float g = 1.0 - r * 0.6; acc += src(uv + o) * g; w += g; }
      return acc / w; }` },
  { id: 'radial-blur', name: 'Radial blur', group: 'Blur', params: [f('amount', 'Amount', 0, 1, 0.3), pt('center', 'Centre', [0.5, 0.5])],
    glsl: `vec4 fx(vec2 uv){ vec4 acc = vec4(0.0); vec2 d = uv - u_center;
      for (int k = 0; k < 24; k++) { acc += src(u_center + d * (1.0 - u_amount * 0.5 * float(k) / 24.0)); }
      return acc / 24.0; }` },
  { id: 'glow', name: 'Glow', group: 'Blur', params: [f('threshold', 'Threshold', 0, 1, 0.5), f('intensity', 'Intensity', 0, 5, 1.5), f('radius', 'Radius', 1, 60, 16)],
    glsl: `vec4 fx(vec2 uv){ vec4 base = src(uv); vec3 acc = vec3(0.0); float w = 0.0;
      for (int k = 0; k < 40; k++) { float fk = float(k); float r = sqrt((fk + 0.5) / 40.0); float a = fk * 2.39996;
        vec3 s = src(uv + vec2(cos(a), sin(a)) * r * u_radius / res).rgb; acc += max(s - u_threshold, 0.0) * (1.0 - r); w += 1.0 - r; }
      return vec4(base.rgb + acc / w * u_intensity * 2.0, base.a); }` },
  { id: 'sharpen', name: 'Sharpen', group: 'Blur', params: [f('amount', 'Amount', 0, 5, 1)],
    glsl: `vec4 fx(vec2 uv){ vec2 p = 1.0 / res; vec4 c = src(uv);
      vec4 n = src(uv + vec2(p.x, 0.0)) + src(uv - vec2(p.x, 0.0)) + src(uv + vec2(0.0, p.y)) + src(uv - vec2(0.0, p.y));
      return vec4(max(c.rgb + (c.rgb * 4.0 - n.rgb) * u_amount * 0.25, 0.0), c.a); }` },

  // ------------------------------------------------------------ stylise
  { id: 'edge', name: 'Edges', group: 'Stylise', params: [f('amount', 'Strength', 0, 8, 2), ch('mode', 'Look', ['White on black', 'Black on white', 'Neon (source colour)'])],
    glsl: `vec4 fx(vec2 uv){ vec2 p = 1.0 / res;
      float tl = luma(src(uv + vec2(-p.x, p.y)).rgb), t = luma(src(uv + vec2(0.0, p.y)).rgb), tr = luma(src(uv + p).rgb);
      float l = luma(src(uv - vec2(p.x, 0.0)).rgb), r = luma(src(uv + vec2(p.x, 0.0)).rgb);
      float bl = luma(src(uv - p).rgb), bm = luma(src(uv - vec2(0.0, p.y)).rgb), br = luma(src(uv + vec2(p.x, -p.y)).rgb);
      float gx = -tl - 2.0 * l - bl + tr + 2.0 * r + br, gy = -tl - 2.0 * t - tr + bl + 2.0 * bm + br;
      float e = clamp(length(vec2(gx, gy)) * u_amount, 0.0, 1.0); vec4 c = src(uv); int m = int(u_mode + 0.5);
      if (m == 1) return vec4(vec3(1.0 - e), c.a); if (m == 2) return vec4(c.rgb * e * 3.0, c.a); return vec4(vec3(e), c.a); }` },
  { id: 'emboss', name: 'Emboss', group: 'Stylise', params: [f('amount', 'Amount', 0, 5, 1.5)],
    glsl: `vec4 fx(vec2 uv){ vec2 p = 1.0 / res; vec4 c = src(uv); float d = luma(src(uv - p).rgb) - luma(src(uv + p).rgb);
      return vec4(vec3(0.18 + d * u_amount), c.a); }` },
  { id: 'halftone', name: 'Halftone', group: 'Stylise', params: [f('size', 'Dot size', 2, 60, 10), f('angle', 'Angle', 0, 90, 45), b('color', 'Colour dots', false)],
    glsl: `vec4 fx(vec2 uv){ vec2 px = rot2(uv * res, radians(u_angle)); vec2 cell = floor(px / u_size) * u_size + u_size * 0.5;
      vec2 cuv = rot2(cell, -radians(u_angle)) / res; vec4 c = src(cuv); float l = pow(clamp(luma(c.rgb), 0.0, 1.0), 0.4545);
      float r = sqrt(l) * u_size * 0.7; float d = 1.0 - smoothstep(r - 1.0, r + 1.0, length(px - cell));
      vec3 ink = u_color > 0.5 ? c.rgb / max(l, 0.05) * 0.6 : vec3(1.0); return vec4(ink * d, c.a); }` },
  { id: 'scanlines', name: 'Scan lines', group: 'Stylise', params: [f('density', 'Lines', 50, 1500, 400), f('amount', 'Amount', 0, 1, 0.4), f('speed', 'Roll', -5, 5, 0)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); float s = 0.5 + 0.5 * sin((uv.y + time * u_speed * 0.05) * u_density * PI); return vec4(c.rgb * (1.0 - u_amount * s), c.a); }' },
  { id: 'vhs', name: 'Video tape', group: 'Stylise', params: [f('amount', 'Amount', 0, 1, 0.5), f('speed', 'Speed', 0, 5, 1)],
    glsl: `vec4 fx(vec2 uv){ float t = time * u_speed; float line = floor(uv.y * 240.0);
      float jit = (hash(vec2(line, floor(t * 30.0))) - 0.5) * 0.004 * u_amount;
      float tear = step(0.985, hash(vec2(floor(uv.y * 20.0), floor(t * 7.0)))) * (hash(vec2(t)) - 0.5) * 0.05 * u_amount;
      vec2 q = uv + vec2(jit + tear, 0.0); float sh = 0.004 * u_amount;
      vec3 col = vec3(src(q + vec2(sh, 0.0)).r, src(q).g, src(q - vec2(sh, 0.0)).b);
      col += (hash(uv * res + t) - 0.5) * 0.12 * u_amount; col *= 1.0 - 0.15 * u_amount * (0.5 + 0.5 * sin(uv.y * 900.0));
      return vec4(max(col, 0.0), src(uv).a); }` },
  { id: 'grain', name: 'Film grain', group: 'Stylise', params: [f('amount', 'Amount', 0, 1, 0.2), f('size', 'Size', 1, 6, 1.5)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); float n = hash(floor(uv * res / u_size) + fract(time * 24.0) * 91.0) - 0.5; return vec4(max(c.rgb + n * u_amount * (0.2 + c.rgb), 0.0), c.a); }' },
  { id: 'vignette', name: 'Vignette', group: 'Stylise', params: [f('amount', 'Amount', 0, 1, 0.6), f('radius', 'Radius', 0, 1.5, 0.75), f('softness', 'Softness', 0.01, 1, 0.45)],
    glsl: 'vec4 fx(vec2 uv){ vec4 c = src(uv); vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0); float v = smoothstep(u_radius, u_radius - u_softness, length(p)); return vec4(c.rgb * mix(1.0, v, u_amount), c.a); }' },
  { id: 'glitch', name: 'Glitch', group: 'Stylise', params: [f('amount', 'Amount', 0, 1, 0.4), f('blocks', 'Block size', 4, 200, 40), f('speed', 'Speed', 0, 30, 8)],
    glsl: `vec4 fx(vec2 uv){ float t = floor(time * u_speed); vec2 cell = floor(uv * res / u_blocks);
      float r = hash(cell + t); vec2 q = uv;
      if (r < u_amount * 0.35) q.x += (hash(cell.yy + t) - 0.5) * 0.2;
      vec4 c = src(q); if (r < u_amount * 0.15) c.rgb = vec3(src(q + 0.01).r, c.g, src(q - 0.01).b);
      return c; }` },
  { id: 'dots', name: 'LED dots', group: 'Stylise', params: [f('size', 'Pitch', 3, 60, 12), f('round', 'Roundness', 0, 1, 0.8)],
    glsl: `vec4 fx(vec2 uv){ vec2 px = uv * res; vec2 cell = floor(px / u_size) * u_size + u_size * 0.5; vec4 c = src(cell / res);
      vec2 d = abs(px - cell) / (u_size * 0.5); float m = mix(max(d.x, d.y), length(d), u_round); return vec4(c.rgb * (1.0 - smoothstep(0.7, 0.9, m)), c.a); }` },

  // ------------------------------------------------------------ time
  { id: 'strobe', name: 'Strobe', group: 'Time', params: [f('rate', 'Every (beats)', 0.125, 8, 1), f('duty', 'On for', 0.05, 0.95, 0.5), c('color', 'Off colour', '#000000'), b('flash', 'Flash white', false)],
    glsl: `vec4 fx(vec2 uv){ float p = fract(beat / u_rate); vec4 c = src(uv);
      if (u_flash > 0.5) return p < u_duty ? vec4(1.0) : c; return p < u_duty ? c : vec4(u_color, c.a); }` },
  { id: 'feedback', name: 'Feedback trails', group: 'Time', feedback: true, params: [f('amount', 'Trail', 0, 0.99, 0.85), f('zoom', 'Zoom', 0.9, 1.1, 1.01, 0.001), f('rotate', 'Turn', -10, 10, 0), f('hue', 'Hue drift', -30, 30, 0)],
    glsl: `vec4 fx(vec2 uv){ vec2 a = vec2(res.x / res.y, 1.0); vec2 p = (uv - 0.5) * a; p = rot2(p, -radians(u_rotate)) / u_zoom;
      vec4 old = last(p / a + 0.5); vec3 h = rgb2hsv(max(old.rgb, 0.0)); h.x = fract(h.x + u_hue / 360.0); old.rgb = hsv2rgb(h);
      vec4 c = src(uv); return max(c, old * u_amount); }` },
  { id: 'echo', name: 'Echo', group: 'Time', feedback: true, params: [f('amount', 'Echo', 0, 0.98, 0.7)],
    glsl: 'vec4 fx(vec2 uv){ return mix(src(uv), last(uv), u_amount); }' },

  // ------------------------------------------------------------ keys and masks
  { id: 'chroma-key', name: 'Chroma key', group: 'Key', params: [c('color', 'Key colour', '#00b140'), f('threshold', 'Tolerance', 0, 1, 0.35), f('softness', 'Softness', 0, 1, 0.12), f('spill', 'Spill removal', 0, 1, 0.6)],
    glsl: `vec2 cbcr(vec3 c){ vec3 g = pow(max(c, 0.0), vec3(0.4545)); return vec2(dot(g, vec3(-0.1146, -0.3854, 0.5)), dot(g, vec3(0.5, -0.4542, -0.0458))); }
      vec4 fx(vec2 uv){ vec4 c = src(uv); float d = distance(cbcr(c.rgb), cbcr(u_color));
      float a = smoothstep(u_threshold * 0.5, u_threshold * 0.5 + u_softness * 0.5 + 1e-4, d);
      vec3 col = c.rgb; float k = luma(col); col = mix(col, vec3(k) + (col - vec3(k)) * (1.0 - u_spill * (1.0 - a)), u_spill);
      return vec4(col, c.a * a); }` },
  { id: 'luma-key', name: 'Luma key', group: 'Key', params: [f('threshold', 'Threshold', 0, 1, 0.1), f('softness', 'Softness', 0, 1, 0.1), b('invert', 'Key out bright', false)],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); float l = pow(clamp(luma(c.rgb), 0.0, 1.0), 0.4545);
      float a = smoothstep(u_threshold, u_threshold + u_softness + 1e-4, l); if (u_invert > 0.5) a = 1.0 - a; return vec4(c.rgb, c.a * a); }` },
  { id: 'shape-mask', name: 'Shape mask', group: 'Mask', params: [ch('shape', 'Shape', ['Rectangle', 'Ellipse']), pt('center', 'Centre', [0.5, 0.5]), { ...pt('size', 'Size', [0.6, 0.6]), extent: true }, f('feather', 'Feather', 0, 0.5, 0.05), b('invert', 'Invert', false)],
    glsl: `vec4 fx(vec2 uv){ vec4 c = src(uv); vec2 d = abs(uv - u_center) / max(u_size * 0.5, vec2(1e-4)); float m;
      if (u_shape < 0.5) m = max(d.x, d.y); else m = length(d);
      float a = 1.0 - smoothstep(1.0 - u_feather * 2.0, 1.0, m); if (u_invert > 0.5) a = 1.0 - a; return vec4(c.rgb, c.a * a); }` },
  ...MORE_EFFECTS,
  ...EFFECTS_3,
  // ------------------------------------------------------------ patches (node networks as effects)
  { id: 'network', name: 'Network', group: 'Patches', custom: 'network', glsl: '',
    params: [{ key: 'network', label: 'Network', kind: 'network', default: '' }, { key: 'op', label: 'Output operator', kind: 'text', default: '' },
      f('a', 'A', 0, 1, 0.5), f('b', 'B', 0, 1, 0.5), f('c', 'C', 0, 1, 0.5), f('d', 'D', 0, 1, 0.5)],
    help: 'Your own effect made of operators in Nodes: an Effect In operator gives this layer’s picture, the network’s output (or the operator named here) is the result; A–D reach it through an Effect Parameters operator.' },
];

export const EFFECT: Record<string, FxDef> = Object.fromEntries(EFFECTS.map((e) => [e.id, e]));

/** Plug-ins add effects here (see docs/PLUGINS.md). */
export function registerEffect(def: FxDef) {
  if (EFFECT[def.id]) EFFECTS.splice(EFFECTS.indexOf(EFFECT[def.id]), 1);
  EFFECTS.push(def);
  EFFECT[def.id] = def;
  materials.get(def.id)?.dispose();
  materials.delete(def.id);
}

export function unregisterEffect(id: string) {
  const def = EFFECT[id];
  if (!def) return;
  EFFECTS.splice(EFFECTS.indexOf(def), 1);
  delete EFFECT[id];
  materials.get(id)?.dispose();
  materials.delete(id);
}

export function defaultParams(def: FxDef): Record<string, any> {
  return Object.fromEntries(def.params.map((p) => [p.key, structuredClone(p.default)]));
}

function uniformDecl(p: FxParam): string {
  if (p.kind === 'color') return `uniform vec3 u_${p.key};`;
  if (p.kind === 'point') return `uniform vec2 u_${p.key};`;
  return `uniform float u_${p.key};`;
}

const materials = new Map<string, THREE.ShaderMaterial>();

/** The fragment shader of an effect (GLSL ES 1.0). */
export function fxSource(def: FxDef): string {
  return `${PRELUDE}
uniform sampler2D tSrc; uniform sampler2D tLast; uniform vec2 res; uniform float time; uniform float beat; uniform float mixAmt;
${def.params.map(uniformDecl).join('\n')}
vec4 src(vec2 uv) { return texture2D(tSrc, uv); }
vec4 last(vec2 uv) { return texture2D(tLast, uv); }
${def.glsl}
void main() { vec4 a = texture2D(tSrc, vUv); vec4 r = fx(vUv); gl_FragColor = mix(a, r, mixAmt); }`;
}

/** Shader of an effect (cached). */
export function fxMaterial(def: FxDef): THREE.ShaderMaterial {
  let m = materials.get(def.id);
  if (m) return m;
  const uniforms: Record<string, THREE.IUniform> = {
    tSrc: { value: null }, tLast: { value: null }, res: { value: new THREE.Vector2(1, 1) }, time: { value: 0 }, beat: { value: 0 }, mixAmt: { value: 1 },
  };
  for (const p of def.params) uniforms[`u_${p.key}`] = { value: p.kind === 'color' ? new THREE.Vector3() : p.kind === 'point' ? new THREE.Vector2() : 0 };
  m = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: QUAD_VERT,
    fragmentShader: fxSource(def),
    depthTest: false, depthWrite: false, toneMapped: false,
  });
  materials.set(def.id, m);
  return m;
}

/** Sets an effect's uniforms from parameter values. */
export function setFxUniforms(m: THREE.ShaderMaterial, def: FxDef, values: Record<string, any>) {
  for (const p of def.params) {
    const u = m.uniforms[`u_${p.key}`];
    const v = values[p.key] ?? p.default;
    if (p.kind === 'color') {
      const [r, g, bb] = linearColor(typeof v === 'string' ? v : String(p.default));
      (u.value as THREE.Vector3).set(r, g, bb);
    } else if (p.kind === 'point') {
      const a = Array.isArray(v) ? v : (p.default as number[]);
      const y = Number(a[1]) || 0;
      (u.value as THREE.Vector2).set(Number(a[0]) || 0, p.extent ? y : 1 - y);
    } else if (p.kind === 'bool') u.value = v ? 1 : 0;
    else u.value = Number(v) || 0;
  }
}

export interface FxContext {
  time: number;
  beat: number;
  /** Runs a node network on the picture (network effects); `key` keeps one runtime per effect. */
  network?: (key: string, network: string, op: string, input: THREE.Texture, w: number, h: number, params: Record<string, unknown>) => { tex: THREE.Texture; flip: boolean } | null;
  /** Final parameter values of an effect instance (live values, dashboard, modulators applied). */
  values(inst: FxInstance, def: FxDef): Record<string, any>;
  /** Imported shaders: pictures for image inputs, and the sound input. */
  image?: (asset: string) => THREE.Texture | null;
  sound?: () => { wave: THREE.Texture; fft: THREE.Texture; toy: THREE.Texture } | null;
}

let mixMat: THREE.ShaderMaterial | null = null;

/** Blends an effect's result over its input (`mix` 0–1); `flip` for top-down results. */
function mixPass(r: THREE.WebGLRenderer, input: THREE.Texture, result: THREE.Texture, flip: boolean, mix: number, out: THREE.WebGLRenderTarget) {
  mixMat ??= new THREE.ShaderMaterial({
    uniforms: { tSrc: { value: null }, tRes: { value: null }, flip: { value: 0 }, mixAmt: { value: 1 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `precision highp float; uniform sampler2D tSrc; uniform sampler2D tRes; uniform float flip; uniform float mixAmt; varying vec2 vUv;
      void main() { vec2 ru = vec2(vUv.x, flip > 0.5 ? 1.0 - vUv.y : vUv.y); gl_FragColor = mix(texture2D(tSrc, vUv), texture2D(tRes, ru), mixAmt); }`,
    depthTest: false, depthWrite: false, toneMapped: false,
  });
  mixMat.uniforms.tSrc.value = input;
  mixMat.uniforms.tRes.value = result;
  mixMat.uniforms.flip.value = flip ? 1 : 0;
  mixMat.uniforms.mixAmt.value = mix;
  pass.run(r, mixMat, out);
}

/**
 * Runs a stack of effects on `input` and returns the texture with the result (`input` itself when
 * nothing ran). Temporary targets come from the pool; feedback effects keep their own last frame.
 */
export class EffectStack {
  private lastFrames = new Map<string, THREE.WebGLRenderTarget>();
  private runners = new Map<string, ShaderRunner>();

  run(r: THREE.WebGLRenderer, stack: FxInstance[], input: THREE.Texture, pool: TargetPool, ctx: FxContext): { tex: THREE.Texture; target: THREE.WebGLRenderTarget | null } {
    let tex = input;
    let held: THREE.WebGLRenderTarget | null = null;
    const used = new Set<string>();
    for (const inst of stack) {
      const def = EFFECT[inst.fx];
      if (!def || !inst.on) continue;
      const mixAmt = Math.min(1, Math.max(0, inst.mix ?? 1));
      if (mixAmt <= 0) continue;
      if (def.custom === 'network') {
        const v = ctx.values(inst, def);
        const res = v.network ? ctx.network?.(inst.id, String(v.network), String(v.op ?? ''), tex, pool.w, pool.h, v) : null;
        if (!res) continue;
        const out = pool.take();
        mixPass(r, tex, res.tex, res.flip, mixAmt, out);
        pool.give(held);
        held = out;
        tex = out.texture;
        continue;
      }
      if (def.program) {
        // Imported shaders keep their own buffers per instance.
        used.add(inst.id);
        let run = this.runners.get(inst.id);
        if (!run || run.prog !== def.program) {
          run?.dispose();
          run = new ShaderRunner(def.program);
          this.runners.set(inst.id, run);
        }
        const res = run.render({ r, input: tex, w: pool.w, h: pool.h, params: ctx.values(inst, def), time: ctx.time, mix: mixAmt, image: ctx.image, sound: ctx.sound });
        const out = pool.take();
        copy(r, res, out);
        pool.give(held);
        held = out;
        tex = out.texture;
        continue;
      }
      const m = fxMaterial(def);
      setFxUniforms(m, def, ctx.values(inst, def));
      m.uniforms.tSrc.value = tex;
      m.uniforms.res.value.set(pool.w, pool.h);
      m.uniforms.time.value = ctx.time;
      m.uniforms.beat.value = ctx.beat;
      m.uniforms.mixAmt.value = mixAmt;
      let last: THREE.WebGLRenderTarget | undefined;
      if (def.feedback) {
        used.add(inst.id);
        last = this.lastFrames.get(inst.id);
        if (!last || last.width !== pool.w || last.height !== pool.h) {
          last?.dispose();
          last = makeTarget(pool.w, pool.h);
          this.lastFrames.set(inst.id, last);
        }
        m.uniforms.tLast.value = last.texture;
      } else m.uniforms.tLast.value = tex;
      const out = pool.take();
      pass.run(r, m, out);
      if (last) copy(r, out.texture, last);
      pool.give(held);
      held = out;
      tex = out.texture;
    }
    for (const [id, t] of this.lastFrames) {
      if (!used.has(id) && !stack.some((s) => s.id === id)) {
        t.dispose();
        this.lastFrames.delete(id);
      }
    }
    for (const [id, run] of this.runners) {
      if (!stack.some((s) => s.id === id)) {
        run.dispose();
        this.runners.delete(id);
      }
    }
    return { tex, target: held };
  }

  /** Compile problems of imported shaders in this stack. */
  errors(): string[] {
    return [...this.runners.values()].map((r) => r.error).filter(Boolean);
  }

  dispose() {
    for (const t of this.lastFrames.values()) t.dispose();
    this.lastFrames.clear();
    for (const r of this.runners.values()) r.dispose();
    this.runners.clear();
  }
}
