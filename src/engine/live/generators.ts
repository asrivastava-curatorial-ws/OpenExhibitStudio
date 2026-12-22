// Generators: clips that make their own pictures (colours, patterns, noise, tunnels, text, audio
// spectrum …). Shader generators draw `vec4 gen(vec2 uv, vec2 px)`; text and clocks draw with
// the 2D canvas. `time` is the clip's own playhead, so generators are in step on every output.

import * as THREE from 'three';
import { PRELUDE, QUAD_VERT, pass, linearColor, copy } from './gl';
import type { FxParam } from './effects';
import { ShaderRunner, type ShaderProgram } from './shaders';
import { MORE_GENERATORS } from './generators2';
import { GENERATORS_3 } from './generators3';

export interface GenDef {
  id: string;
  name: string;
  group: 'Colour' | 'Pattern' | 'Motion' | 'Text' | 'Audio' | 'Shaders' | 'Capture' | 'Plug-ins';
  params: FxParam[];
  glsl?: string;
  /** Imported shader (ISF, Shadertoy). */
  program?: ShaderProgram;
  /** Canvas generators draw with the 2D API (y down). */
  canvas?: (ctx: CanvasRenderingContext2D, w: number, h: number, p: Record<string, any>, time: number) => void;
}

const f = (key: string, label: string, min: number, max: number, def: number, step?: number): FxParam => ({ key, label, kind: 'float', min, max, default: def, step });
const i = (key: string, label: string, min: number, max: number, def: number): FxParam => ({ key, label, kind: 'int', min, max, default: def, step: 1 });
const b = (key: string, label: string, def: boolean): FxParam => ({ key, label, kind: 'bool', default: def });
const c = (key: string, label: string, def: string): FxParam => ({ key, label, kind: 'color', default: def });
const ch = (key: string, label: string, options: string[], def = 0): FxParam => ({ key, label, kind: 'choice', default: def, options });
const t = (key: string, label: string, def: string): FxParam => ({ key, label, kind: 'text', default: def });

export const GENERATORS: GenDef[] = [
  { id: 'solid', name: 'Solid colour', group: 'Colour', params: [c('color', 'Colour', '#1f6feb')],
    glsl: 'vec4 gen(vec2 uv, vec2 px){ return vec4(u_color, 1.0); }' },
  { id: 'gradient', name: 'Gradient', group: 'Colour', params: [c('a', 'From', '#0d1117'), c('b', 'To', '#58a6ff'), f('angle', 'Angle', 0, 360, 90), ch('kind', 'Kind', ['Linear', 'Radial']), f('speed', 'Turn speed', -2, 2, 0)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ float k; vec2 p = uv - 0.5;
      if (u_kind < 0.5) { float a = radians(u_angle) + time * u_speed; k = dot(p, vec2(cos(a), sin(a))) + 0.5; }
      else k = length(p * vec2(res.x / res.y, 1.0)) * 1.4;
      return vec4(mix(u_a, u_b, clamp(k, 0.0, 1.0)), 1.0); }` },
  { id: 'checker', name: 'Checkerboard', group: 'Pattern', params: [f('size', 'Square size', 4, 400, 80), c('a', 'Colour 1', '#ffffff'), c('b', 'Colour 2', '#000000'), f('speed', 'Scroll', -400, 400, 0)],
    glsl: 'vec4 gen(vec2 uv, vec2 px){ vec2 q = floor((px + vec2(time * u_speed, 0.0)) / u_size); return vec4(mod(q.x + q.y, 2.0) < 1.0 ? u_a : u_b, 1.0); }' },
  { id: 'stripes', name: 'Stripes', group: 'Pattern', params: [f('count', 'Stripes', 1, 100, 12), f('angle', 'Angle', 0, 180, 0), f('width', 'Width', 0.02, 0.98, 0.5), f('speed', 'Speed', -5, 5, 0.5), c('a', 'Colour 1', '#ffffff'), c('b', 'Colour 2', '#000000'), f('soft', 'Softness', 0, 0.5, 0.02)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0); float a = radians(u_angle);
      float s = fract(dot(p, vec2(cos(a), sin(a))) * u_count + time * u_speed);
      float m = smoothstep(u_width - u_soft, u_width + u_soft, s) * (1.0 - smoothstep(1.0 - u_soft, 1.0, s));
      return vec4(mix(u_a, u_b, m), 1.0); }` },
  { id: 'noise', name: 'Noise', group: 'Motion', params: [f('scale', 'Scale', 0.5, 40, 4), f('speed', 'Speed', 0, 5, 0.3), i('octaves', 'Detail', 1, 6, 4), c('a', 'Dark', '#000000'), c('b', 'Light', '#ffffff'), f('contrast', 'Contrast', 0.2, 4, 1)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = uv * vec2(res.x / res.y, 1.0) * u_scale; float n = fbm(p + vec2(time * u_speed, -time * u_speed * 0.7), int(u_octaves));
      n = clamp((n - 0.5) * u_contrast + 0.5, 0.0, 1.0); return vec4(mix(u_a, u_b, n), 1.0); }` },
  { id: 'plasma', name: 'Plasma', group: 'Motion', params: [f('speed', 'Speed', 0, 5, 1), f('scale', 'Scale', 0.5, 20, 6), f('hue', 'Hue', 0, 360, 0), f('sat', 'Saturation', 0, 1, 0.85)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0) * u_scale; float tt = time * u_speed;
      float v = sin(p.x + tt) + sin((p.y + tt) * 0.5) + sin((p.x + p.y + tt) * 0.5) + sin(length(p + vec2(sin(tt * 0.3), cos(tt * 0.5)) * 3.0) + tt);
      vec3 col = hsv2rgb(vec3(fract(v * 0.125 + u_hue / 360.0), u_sat, 1.0)); return vec4(col * col, 1.0); }` },
  { id: 'tunnel', name: 'Tunnel', group: 'Motion', params: [f('speed', 'Speed', -5, 5, 1), f('twist', 'Twist', -5, 5, 0.5), i('rings', 'Rings', 1, 40, 8), i('segments', 'Segments', 1, 32, 8), c('a', 'Colour 1', '#58a6ff'), c('b', 'Colour 2', '#0d1117')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0); float r = length(p) + 1e-3; float a = atan(p.y, p.x) / TAU;
      float z = 0.3 / r + time * u_speed; float s = a + z * u_twist * 0.1;
      float k = step(0.5, fract(z * u_rings * 0.25)) * 0.5 + step(0.5, fract(s * u_segments)) * 0.5; k = abs(k - 0.5) * 2.0;
      return vec4(mix(u_b, u_a, k) * smoothstep(0.0, 0.25, r), 1.0); }` },
  { id: 'rings', name: 'Rings', group: 'Pattern', params: [f('count', 'Rings', 1, 60, 10), f('speed', 'Speed', -5, 5, 0.5), f('width', 'Width', 0.02, 0.9, 0.3), c('color', 'Colour', '#ffffff'), c('bg', 'Background', '#000000')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ float r = length((uv - 0.5) * vec2(res.x / res.y, 1.0)); float s = fract(r * u_count - time * u_speed);
      float m = smoothstep(0.0, 0.02, s) * (1.0 - smoothstep(u_width, u_width + 0.02, s)); return vec4(mix(u_bg, u_color, m), 1.0); }` },
  { id: 'starfield', name: 'Star field', group: 'Motion', params: [f('speed', 'Speed', 0, 5, 1), f('density', 'Density', 0.1, 1, 0.5), c('color', 'Colour', '#ffffff')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0); vec3 col = vec3(0.0);
      for (int l = 0; l < 4; l++) { float fl = float(l); float z = fract(fl * 0.25 + time * u_speed * 0.1); float sc = mix(20.0, 0.5, z);
        vec2 q = p * sc + fl * 7.3; vec2 cell = floor(q); vec2 o = vec2(hash(cell), hash(cell + 3.1)) - 0.5;
        float d = length(fract(q) - 0.5 - o * 0.8); float on = step(1.0 - u_density * 0.6, hash(cell + 9.7));
        col += u_color * on * smoothstep(0.08 * z + 0.01, 0.0, d) * z * 1.6; }
      return vec4(col, 1.0); }` },
  { id: 'voronoi', name: 'Cells', group: 'Pattern', params: [f('scale', 'Cells', 1, 40, 8), f('speed', 'Speed', 0, 3, 0.4), c('a', 'Cell colour', '#3fb950'), c('b', 'Edge colour', '#0d1117'), f('edge', 'Edge width', 0, 0.5, 0.06)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = uv * vec2(res.x / res.y, 1.0) * u_scale; vec2 g = floor(p); float d1 = 9.0, d2 = 9.0; float id = 0.0;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 c = g + vec2(float(x), float(y));
        vec2 o = 0.5 + 0.4 * sin(time * u_speed + TAU * vec2(hash(c), hash(c + 1.7))); float d = length(p - c - o);
        if (d < d1) { d2 = d1; d1 = d; id = hash(c + 5.0); } else if (d < d2) d2 = d; }
      float e = smoothstep(u_edge, u_edge + 0.02, d2 - d1); return vec4(mix(u_b, u_a * (0.6 + 0.4 * id), e), 1.0); }` },
  { id: 'clouds', name: 'Clouds', group: 'Motion', params: [f('scale', 'Scale', 0.5, 10, 2.5), f('speed', 'Wind', 0, 2, 0.15), f('cover', 'Cover', 0, 1, 0.5), c('sky', 'Sky', '#2f6fc0'), c('cloud', 'Clouds', '#ffffff')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = uv * vec2(res.x / res.y, 1.0) * u_scale + vec2(time * u_speed, 0.0);
      float n = fbm(p, 6); float m = smoothstep(1.0 - u_cover - 0.15, 1.0 - u_cover + 0.25, n); return vec4(mix(u_sky * (0.7 + 0.3 * uv.y), u_cloud, m), 1.0); }` },
  { id: 'fire', name: 'Fire', group: 'Motion', params: [f('speed', 'Speed', 0, 5, 1.2), f('height', 'Height', 0.1, 2, 0.9)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = uv * vec2(res.x / res.y, 1.0) * vec2(4.0, 3.0); float n = fbm(p - vec2(0.0, time * u_speed * 2.0), 5);
      float k = clamp(n * 1.6 - uv.y / u_height + 0.15, 0.0, 1.0); vec3 col = vec3(1.0, 0.35, 0.05) * k * 2.0 + vec3(1.0, 0.9, 0.4) * pow(k, 3.0);
      return vec4(col * col, 1.0); }` },
  { id: 'spectrum', name: 'Audio spectrum', group: 'Audio', params: [i('bars', 'Bars', 4, 128, 32), c('color', 'Colour', '#58a6ff'), c('peak', 'Top colour', '#f85149'), b('mirror', 'Mirror', false), f('gain', 'Gain', 0.1, 5, 1)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ float x = u_mirror > 0.5 ? abs(uv.x - 0.5) * 2.0 : uv.x; float bar = floor(x * u_bars);
      float v = texture2D(spectrum, vec2((bar + 0.5) / u_bars, 0.5)).r * u_gain; float gap = fract(x * u_bars);
      float on = step(uv.y, v) * step(0.1, gap) * step(gap, 0.9); return vec4(mix(u_color, u_peak, uv.y) * on, 1.0); }` },
  { id: 'lissajous', name: 'Lissajous', group: 'Motion', params: [f('a', 'X ratio', 1, 9, 3, 1), f('b', 'Y ratio', 1, 9, 2, 1), f('speed', 'Speed', 0, 3, 0.4), f('width', 'Line', 0.5, 20, 3), c('color', 'Colour', '#d2a8ff')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0); float d = 9.0;
      for (int k = 0; k < 200; k++) { float s = float(k) / 200.0 * TAU; vec2 q = 0.4 * vec2(sin(u_a * s + time * u_speed), sin(u_b * s));
        d = min(d, length(p - q)); }
      return vec4(u_color * smoothstep(u_width / res.y, 0.0, d), 1.0); }` },
  { id: 'polygon', name: 'Polygon', group: 'Pattern', params: [i('sides', 'Sides', 3, 12, 6), f('size', 'Size', 0.05, 1, 0.4), f('spin', 'Spin', -3, 3, 0.3), c('fill', 'Fill', '#f0883e'), f('outline', 'Outline only', 0, 0.2, 0)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0); p = rot2(p, time * u_spin);
      float a = atan(p.y, p.x); float n = u_sides; float r = cos(PI / n) / cos(mod(a, TAU / n) - PI / n) * u_size; float d = length(p) - r;
      float m = u_outline > 0.0 ? 1.0 - smoothstep(0.0, 0.004, abs(d) - u_outline * 0.5) : 1.0 - smoothstep(0.0, 0.004, d);
      return vec4(u_fill * m, 1.0); }` },
  { id: 'testcard', name: 'Test card', group: 'Pattern', params: [ch('kind', 'Pattern', ['Colour bars', 'Grid and circles', 'Gradient ramp'])],
    glsl: `vec4 gen(vec2 uv, vec2 px){ int k = int(u_kind + 0.5);
      if (k == 0) { int bar = int(uv.x * 7.0); vec3 cols[7]; cols[0]=vec3(0.75); cols[1]=vec3(0.75,0.75,0.0); cols[2]=vec3(0.0,0.75,0.75); cols[3]=vec3(0.0,0.75,0.0); cols[4]=vec3(0.75,0.0,0.75); cols[5]=vec3(0.75,0.0,0.0); cols[6]=vec3(0.0,0.0,0.75);
        vec3 c = vec3(0.0); for (int j = 0; j < 7; j++) if (j == bar) c = cols[j]; return vec4(pow(c, vec3(2.2)), 1.0); }
      if (k == 1) { vec2 g = abs(fract(px / 80.0 + 0.5) - 0.5) * 80.0; float line = 1.0 - smoothstep(0.5, 1.5, min(g.x, g.y));
        vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0); float circ = 1.0 - smoothstep(0.0, 0.003, abs(length(p) - 0.45));
        return vec4(vec3(0.02) + vec3(line * 0.6 + circ), 1.0); }
      return vec4(vec3(pow(floor(uv.x * 16.0) / 15.0, 2.2)), 1.0); }` },
  { id: 'text', name: 'Text', group: 'Text', params: [t('text', 'Text', 'OpenExhibit'), t('font', 'Font', 'Noto Sans'), f('size', 'Size', 8, 600, 140), c('color', 'Colour', '#ffffff'), c('bg', 'Background', '#00000000'), ch('scroll', 'Scroll', ['Still', 'Left', 'Up']), f('speed', 'Speed', 0, 2000, 200), ch('align', 'Align', ['Centre', 'Left', 'Right'])],
    canvas: (ctx, w, h, p, time) => {
      ctx.clearRect(0, 0, w, h);
      if (typeof p.bg === 'string' && p.bg && !/^#[0-9a-f]{6}00$/i.test(p.bg)) {
        ctx.fillStyle = p.bg;
        ctx.fillRect(0, 0, w, h);
      }
      const size = Number(p.size) || 100;
      ctx.font = `700 ${size}px "${p.font || 'Noto Sans'}", "Noto Sans", sans-serif`;
      ctx.fillStyle = p.color || '#fff';
      ctx.textBaseline = 'middle';
      const lines = String(p.text ?? '').split('\n');
      const scroll = Number(p.scroll) || 0;
      const speed = Number(p.speed) || 0;
      if (scroll === 1) {
        const text = lines.join('   ');
        const tw = ctx.measureText(text).width + w * 0.25;
        let x = w - ((time * speed) % (tw + w));
        ctx.textAlign = 'left';
        for (; x < w; x += tw + w) ctx.fillText(text, x, h / 2);
        return;
      }
      const lh = size * 1.2;
      let y = h / 2 - ((lines.length - 1) * lh) / 2;
      if (scroll === 2) y = h + lh / 2 - ((time * speed) % (h + lines.length * lh + lh));
      const align = Number(p.align) || 0;
      ctx.textAlign = align === 1 ? 'left' : align === 2 ? 'right' : 'center';
      const x = align === 1 ? w * 0.05 : align === 2 ? w * 0.95 : w / 2;
      for (const line of lines) {
        ctx.fillText(line, x, y);
        y += lh;
      }
    } },
  { id: 'clock', name: 'Clock', group: 'Text', params: [ch('format', 'Shows', ['Time (24 h)', 'Time (12 h)', 'Date', 'Countdown to time']), t('target', 'Countdown to (HH:MM)', '18:00'), f('size', 'Size', 8, 600, 200), c('color', 'Colour', '#ffffff')],
    canvas: (ctx, w, h, p) => {
      ctx.clearRect(0, 0, w, h);
      const now = new Date();
      const two = (n: number) => String(n).padStart(2, '0');
      let text: string;
      switch (Number(p.format) || 0) {
        case 1: text = `${((now.getHours() + 11) % 12) + 1}:${two(now.getMinutes())}:${two(now.getSeconds())} ${now.getHours() < 12 ? 'AM' : 'PM'}`; break;
        case 2: text = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); break;
        case 3: {
          const [hh, mm] = String(p.target || '18:00').split(':').map(Number);
          const target = new Date(now);
          target.setHours(hh || 0, mm || 0, 0, 0);
          let s = Math.max(0, Math.round((target.getTime() - now.getTime()) / 1000));
          const hrs = Math.floor(s / 3600);
          s -= hrs * 3600;
          text = `${hrs}:${two(Math.floor(s / 60))}:${two(s % 60)}`;
          break;
        }
        default: text = `${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`;
      }
      ctx.font = `700 ${Number(p.size) || 200}px "JetBrains Mono", monospace`;
      ctx.fillStyle = p.color || '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, w / 2, h / 2);
    } },
  ...MORE_GENERATORS,
  ...GENERATORS_3,
];

export const GENERATOR: Record<string, GenDef> = Object.fromEntries(GENERATORS.map((g) => [g.id, g]));

export function registerGenerator(def: GenDef) {
  if (GENERATOR[def.id]) GENERATORS.splice(GENERATORS.indexOf(GENERATOR[def.id]), 1);
  GENERATORS.push(def);
  GENERATOR[def.id] = def;
  genMaterials.get(def.id)?.dispose();
  genMaterials.delete(def.id);
}

export function unregisterGenerator(id: string) {
  const def = GENERATOR[id];
  if (!def) return;
  GENERATORS.splice(GENERATORS.indexOf(def), 1);
  delete GENERATOR[id];
  genMaterials.get(id)?.dispose();
  genMaterials.delete(id);
}

/** The fragment shader of a shader generator (GLSL ES 1.0). */
export function genSource(def: GenDef): string {
  const decl = def.params.filter((p) => p.kind !== 'text').map((p) => `uniform ${p.kind === 'color' ? 'vec3' : p.kind === 'point' ? 'vec2' : 'float'} u_${p.key};`);
  return `${PRELUDE}
uniform vec2 res; uniform float time; uniform float beat; uniform sampler2D spectrum;
${decl.join('\n')}
${def.glsl}
void main() { gl_FragColor = gen(vUv, vUv * res); }`;
}

const genMaterials = new Map<string, THREE.ShaderMaterial>();

function genMaterial(def: GenDef): THREE.ShaderMaterial {
  let m = genMaterials.get(def.id);
  if (m) return m;
  const uniforms: Record<string, THREE.IUniform> = { res: { value: new THREE.Vector2(1, 1) }, time: { value: 0 }, beat: { value: 0 }, spectrum: { value: null } };
  for (const p of def.params) {
    if (p.kind === 'color') uniforms[`u_${p.key}`] = { value: new THREE.Vector3() };
    else if (p.kind === 'point') uniforms[`u_${p.key}`] = { value: new THREE.Vector2() };
    else if (p.kind !== 'text') uniforms[`u_${p.key}`] = { value: 0 };
  }
  m = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: QUAD_VERT,
    fragmentShader: genSource(def),
    depthTest: false, depthWrite: false, toneMapped: false,
  });
  genMaterials.set(def.id, m);
  return m;
}

/** Draws one generator frame into a target. */
export interface GenExtra {
  image?: (asset: string) => THREE.Texture | null;
  sound?: () => { wave: THREE.Texture; fft: THREE.Texture; toy: THREE.Texture } | null;
}

export class GeneratorView {
  private canvas: HTMLCanvasElement | null = null;
  private tex: THREE.CanvasTexture | null = null;
  private runner: ShaderRunner | null = null;
  constructor(public def: GenDef) {}

  /** Compile problem of an imported shader. */
  get error(): string {
    return this.runner?.error ?? '';
  }

  /** Returns the texture: the target (shaders) or a canvas texture (text). `flip` for canvas textures. */
  render(r: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, params: Record<string, any>, time: number, beat: number, spectrum: THREE.Texture | null, extra: GenExtra = {}): { tex: THREE.Texture; flip: boolean } {
    const def = this.def;
    if (def.program) {
      if (!this.runner || this.runner.prog !== def.program) {
        this.runner?.dispose();
        this.runner = new ShaderRunner(def.program);
      }
      const tex = this.runner.render({ r, input: null, w: target.width, h: target.height, params, time, image: extra.image, sound: extra.sound });
      copy(r, tex, target);
      return { tex: target.texture, flip: false };
    }
    if (def.canvas) {
      const w = target.width, h = target.height;
      if (!this.canvas) {
        this.canvas = document.createElement('canvas');
        this.tex = new THREE.CanvasTexture(this.canvas);
        this.tex.colorSpace = THREE.SRGBColorSpace;
        this.tex.flipY = false;
        this.tex.minFilter = THREE.LinearFilter;
        this.tex.generateMipmaps = false;
      }
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
        this.tex!.dispose();
        this.tex = new THREE.CanvasTexture(this.canvas);
        this.tex.colorSpace = THREE.SRGBColorSpace;
        this.tex.flipY = false;
        this.tex.minFilter = THREE.LinearFilter;
        this.tex.generateMipmaps = false;
      }
      def.canvas(this.canvas.getContext('2d')!, w, h, params, time);
      this.tex!.needsUpdate = true;
      return { tex: this.tex!, flip: true };
    }
    const m = genMaterial(def);
    for (const p of def.params) {
      const u = m.uniforms[`u_${p.key}`];
      if (!u) continue;
      const v = params[p.key] ?? p.default;
      if (p.kind === 'color') {
        const [rr, gg, bb] = linearColor(String(v));
        (u.value as THREE.Vector3).set(rr, gg, bb);
      } else if (p.kind === 'point') {
        const a = Array.isArray(v) ? v : (p.default as number[]);
        (u.value as THREE.Vector2).set(Number(a[0]) || 0, 1 - (Number(a[1]) || 0));
      } else if (p.kind === 'bool') u.value = v ? 1 : 0;
      else u.value = Number(v) || 0;
    }
    m.uniforms.res.value.set(target.width, target.height);
    m.uniforms.time.value = time;
    m.uniforms.beat.value = beat;
    m.uniforms.spectrum.value = spectrum;
    pass.run(r, m, target);
    return { tex: target.texture, flip: false };
  }

  dispose() {
    this.runner?.dispose();
    this.runner = null;
    this.tex?.dispose();
    this.canvas = null;
  }
}

export function defaultGenParams(def: GenDef): Record<string, any> {
  return Object.fromEntries(def.params.map((p) => [p.key, structuredClone(p.default)]));
}
