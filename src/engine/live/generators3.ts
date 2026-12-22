// Still more sources (see generators.ts): a projection grid, beat pulses, a particle fountain, a
// sound waveform and VU rings, kaleidoscope, Truchet tiles, Mandelbrot and Julia fractals, light
// rays, aurora, water caustics, laser scanners, a hexagon grid, spirals, a colour wheel, a retro
// sunset grid and a double helix.

import type { GenDef } from './generators';
import type { FxParam } from './effects';

const f = (key: string, label: string, min: number, max: number, def: number, step?: number): FxParam => ({ key, label, kind: 'float', min, max, default: def, step });
const i = (key: string, label: string, min: number, max: number, def: number): FxParam => ({ key, label, kind: 'int', min, max, default: def, step: 1 });
const b = (key: string, label: string, def: boolean): FxParam => ({ key, label, kind: 'bool', default: def });
const c = (key: string, label: string, def: string): FxParam => ({ key, label, kind: 'color', default: def });

const ASPECT = 'vec2 asp(vec2 uv){ return (uv - 0.5) * vec2(res.x / res.y, 1.0); }';

export const GENERATORS_3: GenDef[] = [
  { id: 'grid', name: 'Grid', group: 'Pattern', params: [i('x', 'Across', 1, 64, 16), i('y', 'Down', 1, 64, 9), f('width', 'Line (pixels)', 1, 10, 2), c('color', 'Lines', '#ffffff'), c('bg', 'Background', '#000000'), b('circle', 'Circle', true)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 n = vec2(u_x, u_y); vec2 g = abs(fract(uv * n + 0.5) - 0.5) / n * res; float l = step(min(g.x, g.y), u_width * 0.5);
      vec2 p = (uv - 0.5) * res; float r = length(p) / (min(res.x, res.y) * 0.45); float circ = u_circle > 0.5 ? step(abs(r - 1.0) * min(res.x, res.y) * 0.45, u_width * 0.5) : 0.0;
      float cross = step(abs(p.x), u_width * 0.5) + step(abs(p.y), u_width * 0.5); return vec4(mix(u_bg, u_color, clamp(l + circ + cross, 0.0, 1.0)), 1.0); }` },
  { id: 'beat-pulse', name: 'Beat pulses', group: 'Motion', params: [f('every', 'Every (beats)', 0.25, 8, 1), f('speed', 'Grow', 0.2, 4, 1.2), f('width', 'Ring', 0.005, 0.3, 0.04), c('color', 'Colour', '#f778ba')],
    glsl: `${ASPECT} vec4 gen(vec2 uv, vec2 px){ float r = length(asp(uv)); float v = 0.0;
      for (int k = 0; k < 4; k++) { float age = fract(beat / u_every) + float(k); float R = age * u_speed * 0.4; v += smoothstep(u_width, 0.0, abs(r - R)) * exp(-age * 1.2); }
      return vec4(u_color * v, 1.0); }` },
  { id: 'particles', name: 'Particle fountain', group: 'Motion', params: [i('count', 'Particles', 10, 400, 160), f('speed', 'Speed', 0.1, 3, 1), f('gravity', 'Gravity', 0, 3, 1), f('size', 'Size', 0.002, 0.03, 0.008), c('a', 'Colour 1', '#ffa657'), c('b', 'Colour 2', '#58a6ff')],
    glsl: `${ASPECT} vec4 gen(vec2 uv, vec2 px){ vec2 p = asp(uv) + vec2(0.0, 0.45); vec3 col = vec3(0.0);
      for (int k = 0; k < 400; k++) { if (float(k) >= u_count) break; float s = float(k); float life = 2.0 / u_speed; float t = mod(time + hash1(s) * life, life);
        vec2 v = vec2((hash1(s + 3.1) - 0.5) * 0.6, 0.8 + hash1(s + 7.7) * 0.5) * u_speed; vec2 q = v * t - vec2(0.0, 0.5 * u_gravity * t * t);
        float d = length(p - q); col += mix(u_a, u_b, hash1(s + 1.3)) * smoothstep(u_size, 0.0, d) * (1.0 - t / life); }
      return vec4(col, 1.0); }` },
  { id: 'waveform', name: 'Sound waveform', group: 'Audio', params: [f('gain', 'Gain', 0.1, 5, 1.5), f('width', 'Line', 0.002, 0.05, 0.008), c('color', 'Colour', '#3fb950'), b('round', 'Round', false)],
    glsl: `${ASPECT} vec4 gen(vec2 uv, vec2 px){ float x = uv.x; vec2 p = asp(uv); float d;
      if (u_round > 0.5) { float a = atan(p.y, p.x) / TAU + 0.5; float s = texture2D(spectrum, vec2(a, 0.5)).r; d = abs(length(p) - 0.25 - s * 0.15 * u_gain); }
      else { float s = texture2D(spectrum, vec2(x, 0.5)).r; d = abs(uv.y - 0.5 - (s - 0.25) * 0.5 * u_gain * sin(x * 60.0 + time * 6.0)); }
      return vec4(u_color * smoothstep(u_width, 0.0, d), 1.0); }` },
  { id: 'vu-rings', name: 'VU rings', group: 'Audio', params: [i('rings', 'Rings', 2, 32, 12), f('gain', 'Gain', 0.2, 5, 1.5), c('low', 'Quiet', '#1f6feb'), c('high', 'Loud', '#f85149')],
    glsl: `${ASPECT} vec4 gen(vec2 uv, vec2 px){ vec2 p = asp(uv); float r = length(p) * 2.2; float k = floor(r * u_rings) / u_rings; if (r > 1.0) return vec4(0.0, 0.0, 0.0, 1.0);
      float lev = texture2D(spectrum, vec2(k, 0.5)).r * u_gain; float a = atan(p.y, p.x) / TAU + 0.5; float on = step(a, lev) * step(0.15, fract(r * u_rings));
      return vec4(mix(u_low, u_high, k) * on, 1.0); }` },
  { id: 'kaleido-pattern', name: 'Kaleidoscope pattern', group: 'Motion', params: [i('segments', 'Segments', 3, 24, 8), f('speed', 'Speed', 0, 3, 0.5), f('scale', 'Scale', 1, 20, 6), f('hue', 'Hue', 0, 360, 200)],
    glsl: `${ASPECT} vec4 gen(vec2 uv, vec2 px){ vec2 p = asp(uv); float a = atan(p.y, p.x); float r = length(p); float seg = TAU / u_segments; a = abs(mod(a, seg) - seg * 0.5);
      vec2 q = vec2(cos(a), sin(a)) * r * u_scale + time * u_speed; float v = fbm(q, 4); vec3 col = hsv2rgb(vec3(fract(u_hue / 360.0 + v * 0.5 + r * 0.3), 0.8, smoothstep(0.2, 0.8, v)));
      return vec4(col * col, 1.0); }` },
  { id: 'truchet', name: 'Truchet tiles', group: 'Pattern', params: [i('cells', 'Across', 2, 60, 14), f('width', 'Line', 0.02, 0.3, 0.1), f('change', 'Changes a second', 0, 5, 0.5), c('color', 'Colour', '#d2a8ff'), c('bg', 'Background', '#0d1117')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 n = vec2(u_cells, floor(u_cells * res.y / res.x + 0.5)); vec2 p = uv * n; vec2 cell = floor(p); vec2 f2 = fract(p);
      if (hash(cell + floor(time * u_change)) > 0.5) f2.x = 1.0 - f2.x; float d = min(abs(length(f2) - 0.5), abs(length(f2 - 1.0) - 0.5));
      return vec4(mix(u_bg, u_color, smoothstep(u_width, u_width * 0.6, d)), 1.0); }` },
  { id: 'mandelbrot', name: 'Mandelbrot zoom', group: 'Motion', params: [f('speed', 'Zoom speed', 0, 1, 0.15), i('iter', 'Detail', 20, 300, 120), f('hue', 'Hue', 0, 360, 30)],
    glsl: `${ASPECT} vec4 gen(vec2 uv, vec2 px){ float z = exp(-mod(time * u_speed, 9.0)); vec2 c2 = vec2(-0.743643887, 0.131825904) + asp(uv) * 3.0 * z; vec2 zz = vec2(0.0); float k = 0.0;
      for (int it = 0; it < 300; it++) { if (float(it) >= u_iter) break; zz = vec2(zz.x * zz.x - zz.y * zz.y, 2.0 * zz.x * zz.y) + c2; if (dot(zz, zz) > 16.0) break; k += 1.0; }
      if (k >= u_iter) return vec4(0.0, 0.0, 0.0, 1.0); float sm = k - log2(log2(dot(zz, zz))) + 4.0; vec3 col = hsv2rgb(vec3(fract(u_hue / 360.0 + sm * 0.02), 0.85, 1.0));
      return vec4(col * col, 1.0); }` },
  { id: 'julia', name: 'Julia set', group: 'Motion', params: [f('speed', 'Change', 0, 1, 0.1), i('iter', 'Detail', 20, 200, 100), f('hue', 'Hue', 0, 360, 260)],
    glsl: `${ASPECT} vec4 gen(vec2 uv, vec2 px){ vec2 cc = 0.7885 * vec2(cos(time * u_speed), sin(time * u_speed)); vec2 zz = asp(uv) * 2.6; float k = 0.0;
      for (int it = 0; it < 200; it++) { if (float(it) >= u_iter) break; zz = vec2(zz.x * zz.x - zz.y * zz.y, 2.0 * zz.x * zz.y) + cc; if (dot(zz, zz) > 16.0) break; k += 1.0; }
      vec3 col = hsv2rgb(vec3(fract(u_hue / 360.0 + k / u_iter), 0.8, k >= u_iter ? 0.0 : sqrt(k / u_iter))); return vec4(col * col, 1.0); }` },
  { id: 'light-rays', name: 'Light rays', group: 'Motion', params: [f('rays', 'Rays', 3, 60, 18), f('speed', 'Turn', -1, 1, 0.05), f('softness', 'Softness', 0.01, 1, 0.3), c('color', 'Colour', '#ffd166'), b('fade', 'Fade outwards', true)],
    glsl: `${ASPECT} vec4 gen(vec2 uv, vec2 px){ vec2 p = asp(uv); float a = atan(p.y, p.x) / TAU + time * u_speed;
      float v = sin(fract(a * u_rays) * PI); v = pow(v, 1.0 / (u_softness + 0.05)); float fade = u_fade > 0.5 ? exp(-length(p) * 1.8) : 1.0; return vec4(u_color * v * fade, 1.0); }` },
  { id: 'aurora', name: 'Aurora', group: 'Motion', params: [f('speed', 'Speed', 0, 2, 0.3), c('a', 'Colour 1', '#3fb950'), c('b', 'Colour 2', '#a371f7'), f('height', 'Height', 0.1, 1, 0.5)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec3 col = vec3(0.0); for (int k = 0; k < 5; k++) { float fk = float(k); float y = u_height + 0.15 * sin(uv.x * (3.0 + fk) + time * u_speed * (1.0 + fk * 0.3)) + fbm(vec2(uv.x * 4.0 + fk * 3.0, time * u_speed * 0.4), 3) * 0.2;
        float band = exp(-abs(uv.y - y) * (14.0 - fk * 1.5)) * smoothstep(y - 0.3, y, uv.y); col += mix(u_a, u_b, fk / 4.0) * band * (0.6 + 0.4 * noise(vec2(uv.x * 30.0, time * u_speed * 3.0 + fk))); }
      return vec4(col * 0.6, 1.0); }` },
  { id: 'caustics', name: 'Water caustics', group: 'Motion', params: [f('scale', 'Scale', 1, 20, 5), f('speed', 'Speed', 0, 3, 0.6), c('deep', 'Deep', '#03396c'), c('light', 'Light', '#9be7ff')],
    glsl: `${ASPECT} vec4 gen(vec2 uv, vec2 px){ vec2 p = asp(uv) * u_scale; float tt = time * u_speed; vec2 q = p; float v = 0.0;
      for (int k = 0; k < 4; k++) { float fk = float(k) + 1.0; q += vec2(sin(q.y * 1.3 + tt * fk * 0.4), cos(q.x * 1.1 - tt * fk * 0.3)) * 0.6 / fk; v += abs(sin(q.x + q.y)) / fk; }
      v = pow(clamp(1.0 - v * 0.55, 0.0, 1.0), 3.0); return vec4(mix(u_deep, u_light, v), 1.0); }` },
  { id: 'scanners', name: 'Laser scanners', group: 'Motion', params: [i('beams', 'Beams', 1, 16, 6), f('speed', 'Speed', 0, 3, 0.8), f('width', 'Beam', 0.001, 0.05, 0.006), c('color', 'Colour', '#ff3b3b'), b('beat', 'Sweep with the beat', true)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 o = vec2(0.5, 1.05); vec3 col = vec3(0.0); float tt = u_beat > 0.5 ? beat * 0.5 : time;
      for (int k = 0; k < 16; k++) { if (float(k) >= u_beams) break; float fk = float(k); float a = -PI * 0.5 + sin(tt * u_speed + fk * 1.7) * 0.9 + (fk - u_beams * 0.5) * 0.08;
        vec2 d = vec2(cos(a), sin(a)); vec2 p = (uv - o) * vec2(res.x / res.y, 1.0); float dist = abs(p.x * d.y - p.y * d.x); col += u_color * smoothstep(u_width, 0.0, dist) * step(0.0, dot(p, d)); }
      return vec4(col, 1.0); }` },
  { id: 'hex-grid', name: 'Hexagon grid', group: 'Pattern', params: [f('size', 'Size', 4, 60, 18), f('speed', 'Pulse speed', 0, 4, 1), c('color', 'Colour', '#58a6ff'), c('bg', 'Background', '#010409')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = px / u_size; vec2 r = vec2(1.0, 1.732); vec2 h = r * 0.5; vec2 a = mod(p, r) - h; vec2 bb = mod(p - h, r) - h; vec2 g = dot(a, a) < dot(bb, bb) ? a : bb;
      vec2 id = p - g; float edge = 0.5 - max(abs(g.x) * 0.866 + abs(g.y) * 0.5, abs(g.y)); float pulse = 0.5 + 0.5 * sin(time * u_speed * 3.0 - length(id) * 0.4 + hash(floor(id * 10.0)) * 6.0);
      return vec4(mix(u_bg, u_color, smoothstep(0.02, 0.06, edge) * pulse * 0.8 + smoothstep(0.03, 0.0, edge) * 0.6), 1.0); }` },
  { id: 'spiral', name: 'Spiral', group: 'Pattern', params: [i('arms', 'Arms', 1, 12, 3), f('twist', 'Twist', -20, 20, 6), f('speed', 'Speed', -3, 3, 0.5), c('a', 'Colour 1', '#f78166'), c('b', 'Colour 2', '#0d1117')],
    glsl: `${ASPECT} vec4 gen(vec2 uv, vec2 px){ vec2 p = asp(uv); float a = atan(p.y, p.x); float r = length(p); float v = sin(a * u_arms + log(r + 1e-3) * u_twist - time * u_speed * TAU);
      return vec4(mix(u_b, u_a, smoothstep(-0.1, 0.1, v)), 1.0); }` },
  { id: 'color-wheel', name: 'Colour wheel', group: 'Colour', params: [f('speed', 'Turn', -2, 2, 0.1), f('sat', 'Saturation', 0, 1, 1), b('radial', 'Fade to white at the centre', true)],
    glsl: `${ASPECT} vec4 gen(vec2 uv, vec2 px){ vec2 p = asp(uv); float a = atan(p.y, p.x) / TAU + time * u_speed; float r = clamp(length(p) * 2.2, 0.0, 1.0);
      vec3 col = hsv2rgb(vec3(fract(a), u_sat * (u_radial > 0.5 ? r : 1.0), 1.0)); return vec4(col * col, 1.0); }` },
  { id: 'retro-grid', name: 'Retro sunset grid', group: 'Motion', params: [f('speed', 'Speed', 0, 4, 1), c('sky', 'Sky', '#2a0845'), c('sun', 'Sun', '#ff7b54'), c('lines', 'Grid', '#ff2fd4')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ float hz = 0.42; vec3 col;
      if (uv.y > hz) {
        vec2 sp = (uv - vec2(0.5, hz + 0.2)) * vec2(res.x / res.y, 1.0); float sd = length(sp); float sy = sp.y / 0.2;
        float gap = sy < 0.0 ? step(fract(uv.y * 34.0), 0.12 - sy * 0.4) : 0.0;
        col = mix(u_sky, u_sky * 1.8, (uv.y - hz) * 1.5) + u_sun * smoothstep(0.2, 0.195, sd) * (1.0 - gap) + u_sun * 0.25 * exp(-sd * 6.0);
      } else {
        float d = hz - uv.y; float z = 1.0 / max(d, 1e-3); float x = (uv.x - 0.5) * z;
        float gx = abs(fract(x * 2.0) - 0.5); float gz = abs(fract(z * 0.5 - time * u_speed) - 0.5);
        float lx = 1.0 - smoothstep(0.0, 3.0 * z / res.y, 0.5 - gx); float lz = 1.0 - smoothstep(0.0, 1.5 * z * z / res.y, 0.5 - gz);
        float line = max(lx, lz) * exp(-z * 0.08); col = u_lines * line + u_sky * 0.25 * (1.0 - d * 2.0);
      }
      return vec4(col, 1.0); }` },
  { id: 'helix', name: 'Double helix', group: 'Motion', params: [f('turns', 'Turns', 1, 10, 3), f('speed', 'Speed', -3, 3, 1), i('rungs', 'Rungs', 4, 60, 24), c('a', 'Strand 1', '#58a6ff'), c('b', 'Strand 2', '#f778ba')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ float y = uv.y; float ph = y * u_turns * TAU + time * u_speed; float x1 = 0.5 + 0.18 * sin(ph); float x2 = 0.5 + 0.18 * sin(ph + PI);
      float z1 = cos(ph), z2 = -z1; float w = 0.012; vec3 col = vec3(0.0); col += u_a * smoothstep(w * (1.2 + z1 * 0.4), 0.0, abs(uv.x - x1)) * (0.6 + 0.4 * z1);
      col += u_b * smoothstep(w * (1.2 + z2 * 0.4), 0.0, abs(uv.x - x2)) * (0.6 + 0.4 * z2); float rung = step(0.85, fract(y * u_rungs)) * step(min(x1, x2), uv.x) * step(uv.x, max(x1, x2));
      col += mix(u_a, u_b, (uv.x - min(x1, x2)) / (abs(x1 - x2) + 1e-3)) * rung * 0.5; return vec4(col, 1.0); }` },
];
