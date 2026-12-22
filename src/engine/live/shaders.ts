// Imported shaders as mixer effects and sources (and node operators): ISF files (JSON header +
// GLSL, several passes, persistent buffers, typed inputs, audio) and Shadertoy shaders (Image pass,
// Buffers A–D, Common code, iChannel inputs). They are compiled for WebGL2 (GLSL ES 3.00) and run
// in display (sRGB) values, as their authors wrote them; the live pipeline around them is linear.

import * as THREE from 'three';
import { newId, type Exhibit, type LiveShader } from '../../shared/model';
import { EFFECT, registerEffect, unregisterEffect, type FxDef, type FxParam } from './effects';
import { GENERATOR, registerGenerator, unregisterGenerator, type GenDef } from './generators';
import { makeTarget, pass } from './gl';

// ---------------------------------------------------------------- programs

export interface ProgramPass {
  /** Fragment shader (complete GLSL ES 3.00 source after the version line). */
  frag: string;
  /** Vertex shader for ISF shaders with their own .vs, else the default. */
  vert?: string;
  /** Buffer written by this pass ('' = the output). */
  target: string;
  persistent: boolean;
  width?: string;
  height?: string;
  /** Shadertoy: what iChannel0…3 show ('input', 'self', 'A'…'D', 'noise', 'audio', 'asset:<id>', ''). */
  channels?: string[];
  /** Where the author's code starts in `frag` and `vert` (1-based lines), to report errors at their own lines. */
  segments: { name: string; line: number; offset?: number }[];
  vertSegments?: { name: string; line: number; offset?: number }[];
}

const lines = (s: string) => (s.match(/\n/g) ?? []).length;

export interface ShaderProgram {
  /** The exhibit shader it came from. */
  id?: string;
  format: 'isf' | 'shadertoy';
  role: 'effect' | 'source';
  passes: ProgramPass[];
  params: FxParam[];
  /** Samplers the program reads: buffer names and image inputs. */
  images: string[];
  /** ISF long inputs: index → value. */
  values: Record<string, number[]>;
  /** ISF point2D inputs given in pixels (the parameter is 0…1 of the picture). */
  pixelPoints: string[];
  /** Uses the sound input (ISF audio/audioFFT inputs, Shadertoy audio channels). */
  audio: { wave: string[]; fft: string[] };
  /** Uniforms the author declared in Shadertoy code (with // [min, max, default] notes). */
  uniforms: { name: string; type: string }[];
  /** ISF: the input that receives the effect's picture. */
  inputImage: string;
  credit?: string;
  description?: string;
}

const VERT_DEFAULT = `in vec3 position; in vec2 uv; out vec2 isf_FragNormCoord;
void isf_vertShaderInit(){ gl_Position = vec4(position.xy, 0.0, 1.0); isf_FragNormCoord = uv; }
void main(){ isf_vertShaderInit(); }`;

/** Reads the JSON header of an ISF file (tolerating trailing commas and // comments). */
export function parseIsfHeader(text: string): { json: any; body: string; bodyLine: number } {
  const m = /^\s*\/\*([\s\S]*?)\*\//.exec(text);
  if (!m) throw new Error('This is not an ISF file: it must start with a /*{ … }*/ header.');
  let j = m[1].trim();
  const start = j.indexOf('{'), end = j.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('The ISF header has no JSON object.');
  j = j.slice(start, end + 1).replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1');
  let json: any;
  try {
    json = JSON.parse(j);
  } catch (e: any) {
    throw new Error(`The ISF header is not valid JSON: ${e?.message ?? e}`);
  }
  const cut = m.index + m[0].length;
  return { json, body: text.slice(cut), bodyLine: (text.slice(0, cut).match(/\n/g) ?? []).length };
}

/** Rewrites ISF image macros and desktop GLSL into GLSL ES 3.00. */
function isfBody(src: string): string {
  return src
    .replace(/^\s*#version.*$/gm, '')
    .replace(/IMG_SIZE\s*\(\s*(\w+)\s*\)/g, '_$1_imgSize')
    .replace(/IMG_THIS_NORM_PIXEL\s*\(\s*(\w+)\s*\)/g, 'texture($1, isf_FragNormCoord)')
    .replace(/IMG_THIS_PIXEL\s*\(\s*(\w+)\s*\)/g, 'texture($1, isf_FragNormCoord)')
    .replace(/IMG_NORM_PIXEL\s*\(\s*(\w+)\s*,/g, 'texture($1,')
    .replace(/IMG_PIXEL\s*\(\s*(\w+)\s*,/g, '_isfPixel($1, _$1_imgSize,')
    .replace(/\bvv_FragNormCoord\b/g, 'isf_FragNormCoord')
    .replace(/\btexture2DRect\b/g, 'texture')
    .replace(/\btexture2D\b/g, 'texture');
}

const ISF_HEAD = `precision highp float; precision highp int;
uniform int PASSINDEX; uniform vec2 RENDERSIZE; uniform float TIME; uniform float TIMEDELTA; uniform vec4 DATE; uniform int FRAMEINDEX;
vec4 _isfPixel(sampler2D s, vec2 size, vec2 c) { return texture(s, c / size); }
`;

/** ISF file → program. */
export function compileIsf(text: string, vertex = ''): ShaderProgram {
  const { json, body, bodyLine } = parseIsfHeader(text);
  const inputs: any[] = Array.isArray(json.INPUTS) ? json.INPUTS : [];
  const params: FxParam[] = [];
  const decl: string[] = [];
  const images: string[] = [];
  const values: Record<string, number[]> = {};
  const pixelPoints: string[] = [];
  const audio = { wave: [] as string[], fft: [] as string[] };
  let inputImage = '';
  const num = (v: any, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  for (const inp of inputs) {
    const name = String(inp?.NAME ?? '');
    if (!/^[A-Za-z_]\w*$/.test(name)) continue;
    const label = String(inp.LABEL ?? name);
    switch (String(inp.TYPE)) {
      case 'image':
        decl.push(`uniform sampler2D ${name}; uniform vec2 _${name}_imgSize; uniform vec4 _${name}_imgRect; uniform bool _${name}_flip;`);
        images.push(name);
        if (name === 'inputImage' || (!inputImage && name.toLowerCase().includes('input'))) inputImage = name;
        else params.push({ key: name, label, kind: 'image', default: '' });
        break;
      case 'audio':
      case 'audioFFT':
        decl.push(`uniform sampler2D ${name}; uniform vec2 _${name}_imgSize; uniform vec4 _${name}_imgRect; uniform bool _${name}_flip;`);
        images.push(name);
        (inp.TYPE === 'audio' ? audio.wave : audio.fft).push(name);
        break;
      case 'float':
        decl.push(`uniform float ${name};`);
        params.push({ key: name, label, kind: 'float', min: num(inp.MIN, 0), max: num(inp.MAX, 1), default: num(inp.DEFAULT, num(inp.MIN, 0)) });
        break;
      case 'bool':
      case 'event':
        decl.push(`uniform bool ${name};`);
        params.push({ key: name, label: inp.TYPE === 'event' ? `${label} (event)` : label, kind: 'bool', default: !!inp.DEFAULT });
        break;
      case 'long': {
        decl.push(`uniform int ${name};`);
        const vals: number[] = Array.isArray(inp.VALUES) ? inp.VALUES.map((v: any) => Number(v)) : [];
        if (vals.length) {
          values[name] = vals;
          const labels: string[] = Array.isArray(inp.LABELS) ? inp.LABELS.map(String) : vals.map(String);
          const di = Math.max(0, vals.indexOf(num(inp.DEFAULT, vals[0])));
          params.push({ key: name, label, kind: 'choice', default: di, options: labels });
        } else params.push({ key: name, label, kind: 'int', min: num(inp.MIN, 0), max: num(inp.MAX, 10), default: num(inp.DEFAULT, 0), step: 1 });
        break;
      }
      case 'point2D': {
        decl.push(`uniform vec2 ${name};`);
        const d = Array.isArray(inp.DEFAULT) ? inp.DEFAULT.map(Number) : [0.5, 0.5];
        const mx = Array.isArray(inp.MAX) ? Math.max(...inp.MAX.map(Number)) : 1;
        const pixels = mx > 1.5 || d[0] > 1.5 || d[1] > 1.5;
        if (pixels) pixelPoints.push(name);
        const w = Array.isArray(inp.MAX) && pixels ? Number(inp.MAX[0]) || 1920 : 1920, h = Array.isArray(inp.MAX) && pixels ? Number(inp.MAX[1]) || 1080 : 1080;
        // The parameter is 0…1 with y down, like other points in the mixer.
        params.push({ key: name, label, kind: 'point', default: pixels ? [d[0] / w, 1 - d[1] / h] : [d[0], 1 - d[1]] });
        break;
      }
      case 'color': {
        decl.push(`uniform vec4 ${name};`);
        const d = Array.isArray(inp.DEFAULT) ? inp.DEFAULT.map(Number) : [1, 1, 1, 1];
        const hex = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
        params.push({ key: name, label, kind: 'color', default: `#${hex(d[0])}${hex(d[1])}${hex(d[2])}${hex(d[3] ?? 1)}` });
        break;
      }
    }
  }
  // Passes, and their buffers (ISF 1 listed persistent buffers apart).
  const persistentNames = new Set<string>();
  const pb = json.PERSISTENT_BUFFERS;
  if (Array.isArray(pb)) for (const n of pb) persistentNames.add(String(n));
  else if (pb && typeof pb === 'object') for (const n of Object.keys(pb)) persistentNames.add(n);
  const passDefs: any[] = Array.isArray(json.PASSES) && json.PASSES.length ? json.PASSES : [{}];
  const targets: string[] = [];
  for (const p of passDefs) if (p?.TARGET && !targets.includes(String(p.TARGET))) targets.push(String(p.TARGET));
  for (const t of targets) {
    decl.push(`uniform sampler2D ${t}; uniform vec2 _${t}_imgSize; uniform vec4 _${t}_imgRect; uniform bool _${t}_flip;`);
    images.push(t);
  }
  const code = isfBody(body);
  const head = `${ISF_HEAD}${decl.join('\n')}\nin vec2 isf_FragNormCoord;\nout vec4 isf_FragColor;\n#define gl_FragColor isf_FragColor\n#define varying in\n`;
  const vhead = `${ISF_HEAD}${decl.join('\n')}\nin vec3 position; in vec2 uv; out vec2 isf_FragNormCoord;\n#define varying out\nvoid isf_vertShaderInit(){ gl_Position = vec4(position.xy, 0.0, 1.0); isf_FragNormCoord = uv; }\n`;
  const vert = vertex ? vhead + isfBody(vertex) : undefined;
  const passes: ProgramPass[] = passDefs.map((p) => ({
    frag: head + code,
    segments: [{ name: 'Line', line: lines(head) + 1, offset: bodyLine }],
    vert,
    vertSegments: [{ name: 'Vertex shader', line: lines(vhead) + 1 }],
    target: p?.TARGET ? String(p.TARGET) : '',
    persistent: !!p?.PERSISTENT || persistentNames.has(String(p?.TARGET ?? '')),
    width: p?.WIDTH !== undefined ? String(p.WIDTH) : undefined,
    height: p?.HEIGHT !== undefined ? String(p.HEIGHT) : undefined,
  }));
  return {
    format: 'isf', role: inputImage ? 'effect' : 'source', passes, params, images, values, pixelPoints, audio, uniforms: [], inputImage,
    credit: json.CREDIT ? String(json.CREDIT) : undefined, description: json.DESCRIPTION ? String(json.DESCRIPTION) : undefined,
  };
}

const TOY_HEAD = `precision highp float; precision highp int; precision highp sampler2D;
uniform vec3 iResolution; uniform float iTime; uniform float iTimeDelta; uniform float iFrameRate; uniform int iFrame;
uniform vec4 iMouse; uniform vec4 iDate; uniform float iSampleRate; uniform vec3 iChannelResolution[4]; uniform float iChannelTime[4];
uniform sampler2D iChannel0; uniform sampler2D iChannel1; uniform sampler2D iChannel2; uniform sampler2D iChannel3;
out vec4 isf_FragColor;
`;

/** Uniforms declared in Shadertoy code, with optional `// [min, max, default]` notes, become parameters. */
function toyUniforms(code: string): { params: FxParam[]; uniforms: { name: string; type: string }[] } {
  const params: FxParam[] = [];
  const uniforms: { name: string; type: string }[] = [];
  const re = /^\s*uniform\s+(float|int|bool|vec2|vec3|vec4)\s+(\w+)\s*;[ \t]*(?:\/\/\s*(.*))?$/gm;
  for (const m of code.matchAll(re)) {
    const [, type, name, note] = m;
    if (/^i[A-Z]/.test(name)) continue;
    uniforms.push({ name, type });
    const nums = (note ?? '').match(/-?\d*\.?\d+(?:e-?\d+)?/gi)?.map(Number) ?? [];
    const label = (note ?? '').replace(/\[[^\]]*\]/, '').trim() || name;
    if (type === 'float') params.push({ key: name, label, kind: 'float', min: nums[0] ?? 0, max: nums[1] ?? 1, default: nums[2] ?? nums[0] ?? 0 });
    else if (type === 'int') params.push({ key: name, label, kind: 'int', min: nums[0] ?? 0, max: nums[1] ?? 10, default: nums[2] ?? 0, step: 1 });
    else if (type === 'bool') params.push({ key: name, label, kind: 'bool', default: !!nums[0] });
    else if (type === 'vec2') params.push({ key: name, label, kind: 'point', default: [nums[0] ?? 0.5, 1 - (nums[1] ?? 0.5)] });
    else params.push({ key: name, label, kind: 'color', default: '#ffffff' });
  }
  return { params, uniforms };
}

/** Shadertoy shader (Image pass, optional Buffers A–D and Common) → program. */
export function compileShadertoy(s: Pick<LiveShader, 'code' | 'common' | 'buffers' | 'channels' | 'role'>): ShaderProgram {
  const common = s.common ?? '';
  const all = [s.code, common, ...(s.buffers ?? []).map((b) => b.code)].join('\n');
  const { params, uniforms } = toyUniforms(all);
  const role = s.role === 'effect' ? 'effect' : 'source';
  if (/\biMouse\b/.test(all)) params.push({ key: 'iMouse', label: 'Mouse', kind: 'point', default: [0.5, 0.5] });
  // Uniforms are declared once in the head (the author's own become parameters).
  const strip = (c: string) => c.replace(/^[ \t]*uniform[ \t]+(float|int|bool|vec2|vec3|vec4|sampler2D)[ \t]+(\w+)[ \t]*(\[[ \t]*\d+[ \t]*\])?[ \t]*;.*$/gm, '').replace(/^\s*#version.*$/gm, '');
  const main = (alpha: boolean) => `\nvoid main(){ vec4 c = vec4(0.0, 0.0, 0.0, 1.0); mainImage(c, gl_FragCoord.xy); isf_FragColor = ${alpha ? 'c' : 'vec4(c.rgb, 1.0)'}; }`;
  const head = TOY_HEAD + uniformsDecl(uniforms);
  const passes: ProgramPass[] = [];
  const audio = { wave: [] as string[], fft: [] as string[] };
  const segs = (name: string) => [{ name: 'Common', line: lines(head) + 1 }, { name, line: lines(head) + lines(strip(common)) + 2 }];
  for (const b of s.buffers ?? []) {
    passes.push({ frag: `${head}${strip(common)}\n${strip(b.code)}${main(true)}`, target: b.name, persistent: true, channels: b.channels ?? [], segments: segs(`Buffer ${b.name}`) });
  }
  passes.push({ frag: `${head}${strip(common)}\n${strip(s.code)}${main(false)}`, target: '', persistent: false, channels: s.channels ?? [role === 'effect' ? 'input' : ''], segments: segs('Image') });
  return { format: 'shadertoy', role, passes, params, images: (s.buffers ?? []).map((b) => b.name), values: {}, pixelPoints: [], audio, uniforms, inputImage: '' };
}

function uniformsDecl(list: { name: string; type: string }[]): string {
  return list.map((u) => `uniform ${u.type} ${u.name};\n`).join('');
}

export function compileShader(s: LiveShader): ShaderProgram {
  return s.format === 'isf' ? compileIsf(s.code, s.vertex) : compileShadertoy(s);
}

// ---------------------------------------------------------------- Shadertoy's JSON

/** Shadertoy's API JSON (one shader, a list, or { Shader }) → shaders. */
export function fromShadertoyJson(text: string): LiveShader[] {
  const j = JSON.parse(text);
  const list: any[] = Array.isArray(j) ? j : Array.isArray(j?.Shaders) ? j.Shaders : [j?.Shader ?? j];
  const out: LiveShader[] = [];
  for (const sh of list) {
    const passes: any[] = sh?.renderpass ?? [];
    if (!passes.length) continue;
    const names = new Map<string, 'A' | 'B' | 'C' | 'D'>();
    const bufs = passes.filter((p) => p.type === 'buffer');
    bufs.forEach((p, i) => {
      const letter = (/Buffer ([A-D])/.exec(p.name ?? '')?.[1] ?? 'ABCD'[i]) as 'A' | 'B' | 'C' | 'D';
      for (const o of p.outputs ?? []) names.set(String(o.id), letter);
    });
    const channels = (p: any): string[] => {
      const ch = ['', '', '', ''];
      for (const inp of p.inputs ?? []) {
        const c = Number(inp.channel) || 0;
        if (c < 0 || c > 3) continue;
        if (inp.ctype === 'buffer') ch[c] = names.get(String(inp.id)) ?? '';
        else if (inp.ctype === 'texture' || inp.ctype === 'volume' || inp.ctype === 'cubemap') ch[c] = 'noise';
        else if (inp.ctype === 'mic' || inp.ctype === 'music' || inp.ctype === 'musicstream') ch[c] = 'audio';
        else if (inp.ctype === 'webcam' || inp.ctype === 'video') ch[c] = 'input';
      }
      return ch;
    };
    const image = passes.find((p) => p.type === 'image');
    if (!image) continue;
    const imageChannels = channels(image);
    out.push({
      id: newId('SH'),
      name: String(sh.info?.name ?? 'Shadertoy shader'),
      format: 'shadertoy',
      role: imageChannels.includes('input') ? 'effect' : 'source',
      code: String(image.code ?? ''),
      common: passes.find((p) => p.type === 'common')?.code ?? '',
      buffers: bufs.map((p) => ({ name: names.get(String(p.outputs?.[0]?.id)) ?? 'A', code: String(p.code ?? ''), channels: channels(p) })),
      channels: imageChannels,
      source: sh.info?.id ? `shadertoy.com/view/${sh.info.id}${sh.info.username ? ` by ${sh.info.username}` : ''}` : 'Shadertoy',
    });
  }
  return out;
}

// ---------------------------------------------------------------- running

export interface RunEnv {
  r: THREE.WebGLRenderer;
  /** Effects: the picture to work on (linear, bottom-up). */
  input: THREE.Texture | null;
  w: number;
  h: number;
  params: Record<string, any>;
  time: number;
  /** Dry/wet for effects. */
  mix?: number;
  /** Pictures for image parameters and iChannels. */
  image?: (asset: string) => THREE.Texture | null;
  /** Sound input: waveform and spectrum textures (filled when asked). */
  sound?: () => { wave: THREE.Texture; fft: THREE.Texture; toy: THREE.Texture } | null;
}

const toDisplay = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3,
  uniforms: { src: { value: null } },
  vertexShader: 'in vec3 position; in vec2 uv; out vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: `precision highp float; uniform sampler2D src; in vec2 vUv; out vec4 o;
vec3 enc(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main(){ vec4 c = texture(src, vUv); o = vec4(enc(c.rgb), c.a); }`,
  depthTest: false, depthWrite: false,
});

const toLinear = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3,
  uniforms: { src: { value: null }, dry: { value: null }, mixAmt: { value: 1 }, hasDry: { value: 0 } },
  vertexShader: 'in vec3 position; in vec2 uv; out vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: `precision highp float; uniform sampler2D src; uniform sampler2D dry; uniform float mixAmt; uniform float hasDry; in vec2 vUv; out vec4 o;
vec3 dec(vec3 c){ c = max(c, 0.0); return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main(){ vec4 c = texture(src, vUv); c = vec4(dec(c.rgb), clamp(c.a, 0.0, 1.0)); if (hasDry > 0.5) c = mix(texture(dry, vUv), c, mixAmt); o = c; }`,
  depthTest: false, depthWrite: false,
});

let noiseTex: THREE.DataTexture | null = null;
function noise(): THREE.DataTexture {
  if (noiseTex) return noiseTex;
  const n = 256, d = new Uint8Array(n * n * 4);
  let seed = 1234567;
  for (let i = 0; i < d.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    d[i] = seed >> 23;
  }
  noiseTex = new THREE.DataTexture(d, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  noiseTex.wrapS = noiseTex.wrapT = THREE.RepeatWrapping;
  noiseTex.minFilter = THREE.LinearFilter;
  noiseTex.magFilter = THREE.LinearFilter;
  noiseTex.needsUpdate = true;
  return noiseTex;
}

let black: THREE.DataTexture | null = null;
function blackTex(): THREE.DataTexture {
  if (!black) {
    black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    black.needsUpdate = true;
  }
  return black;
}

/** Evaluates ISF pass sizes such as "$WIDTH/2.0" or "floor($HEIGHT*$scale)". */
export function evalSize(expr: string | undefined, vars: Record<string, number>, fallback: number): number {
  if (expr === undefined || expr === '') return fallback;
  let s = String(expr).replace(/\$(\w+)/g, (_, n) => String(vars[n] ?? 0));
  if (!/^[\d\s+\-*/().,a-z]*$/i.test(s)) return fallback;
  s = s.replace(/\b(floor|ceil|round|max|min|pow|abs|sqrt)\b/g, 'Math.$1');
  if (/[a-z]/i.test(s.replace(/Math\.(floor|ceil|round|max|min|pow|abs|sqrt)/g, ''))) return fallback;
  try {
    const v = Number(new Function(`return (${s});`)());
    return Number.isFinite(v) && v >= 1 ? Math.min(8192, Math.round(v)) : fallback;
  } catch {
    return fallback;
  }
}

interface Buffer {
  read: THREE.WebGLRenderTarget;
  write: THREE.WebGLRenderTarget;
}

/** Compiler messages at the author's own line numbers ("Image line 4: 'speed' : undeclared identifier"). */
function explain(log: string, segments: { name: string; line: number; offset?: number }[], pass: string): string {
  const out: string[] = [];
  for (const raw of log.split('\n')) {
    const m = /^(ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/.exec(raw.trim());
    if (!m) {
      if (raw.trim()) out.push(raw.trim());
      continue;
    }
    // Line 1 is the version line added for compiling.
    const at = Number(m[2]) - 1;
    let seg = segments[0];
    for (const sgm of segments) if (at >= sgm.line) seg = sgm;
    const where = at >= (segments[0]?.line ?? 1) ? `${seg.name === 'Line' ? 'line' : `${seg.name} line`} ${at - seg.line + 1 + (seg.offset ?? 0)}` : `${pass || 'shader'} (generated code)`;
    out.push(`${m[1] === 'ERROR' ? 'Error' : 'Warning'} — ${where}: ${m[3]}`);
  }
  return out.join('\n') || 'The shader does not compile.';
}

/** One running copy of a program (an effect instance, a clip, an operator): keeps its buffers. */
export class ShaderRunner {
  private mats: THREE.RawShaderMaterial[] = [];
  private buffers = new Map<string, Buffer>();
  private inDisplay: THREE.WebGLRenderTarget | null = null;
  private out: THREE.WebGLRenderTarget | null = null;
  private frame = 0;
  private last = -1;
  error = '';
  private checked = false;

  constructor(public prog: ShaderProgram) {
    this.mats = prog.passes.map((p) => {
      const uniforms: Record<string, THREE.IUniform> = {};
      return new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms, vertexShader: p.vert ?? VERT_DEFAULT, fragmentShader: p.frag, depthTest: false, depthWrite: false });
    });
  }

  private buffer(name: string, w: number, h: number): Buffer {
    let b = this.buffers.get(name);
    if (!b || b.read.width !== w || b.read.height !== h) {
      b?.read.dispose();
      b?.write.dispose();
      b = { read: makeTarget(w, h), write: makeTarget(w, h) };
      this.buffers.set(name, b);
    }
    return b;
  }

  private validated = false;

  /** Compiles each pass with the raw context first, so a broken shader reports its own lines and never draws. */
  private validate(r: THREE.WebGLRenderer): string {
    const gl = r.getContext() as WebGL2RenderingContext;
    for (const p of this.prog.passes) {
      for (const [type, src] of [[gl.FRAGMENT_SHADER, p.frag], [gl.VERTEX_SHADER, p.vert]] as [number, string | undefined][]) {
        if (!src) continue;
        const sh = gl.createShader(type);
        if (!sh) continue;
        gl.shaderSource(sh, `#version 300 es\n${src}`);
        gl.compileShader(sh);
        const ok = gl.getShaderParameter(sh, gl.COMPILE_STATUS);
        const log = ok ? '' : gl.getShaderInfoLog(sh) ?? 'does not compile';
        gl.deleteShader(sh);
        if (!ok) return explain(log, type === gl.VERTEX_SHADER ? p.vertSegments ?? [{ name: 'Vertex', line: 1 }] : p.segments, p.target ? `Buffer ${p.target}` : '');
      }
    }
    return '';
  }

  /** Renders a frame and returns the picture (linear, bottom-up; owned by the runner). */
  render(env: RunEnv): THREE.Texture {
    const { r, w, h } = env;
    const prog = this.prog;
    if (!this.validated) {
      this.validated = true;
      this.error = this.validate(r);
      if (prog.id) {
        if (this.error) shaderRuntimeErrors.set(prog.id, this.error);
        else shaderRuntimeErrors.delete(prog.id);
      }
    }
    if (this.error) return this.passThrough(env);
    if (env.time < this.last) this.frame = 0;
    const dt = this.last >= 0 ? Math.max(0, env.time - this.last) : 1 / 60;
    this.last = env.time;
    // The effect's input in display values.
    let input: THREE.Texture | null = null;
    if (env.input) {
      if (!this.inDisplay || this.inDisplay.width !== w || this.inDisplay.height !== h) {
        this.inDisplay?.dispose();
        this.inDisplay = makeTarget(w, h);
      }
      toDisplay.uniforms.src.value = env.input;
      pass.run(r, toDisplay, this.inDisplay);
      input = this.inDisplay.texture;
    }
    const sound = prog.audio.wave.length || prog.audio.fft.length || prog.passes.some((p) => p.channels?.includes('audio')) ? env.sound?.() ?? null : null;
    const now = new Date();
    const date: [number, number, number, number] = [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds() + now.getMilliseconds() / 1000];
    const vars: Record<string, number> = { WIDTH: w, HEIGHT: h };
    for (const p of prog.params) if (typeof env.params[p.key] === 'number') vars[p.key] = env.params[p.key];
    // Every buffer exists before any pass reads it.
    const sizes = prog.passes.map((p) => [evalSize(p.width, vars, w), evalSize(p.height, vars, h)] as [number, number]);
    prog.passes.forEach((p, i) => p.target && this.buffer(p.target, sizes[i][0], sizes[i][1]));
    const isImageParam = (t: string) => !this.buffers.has(t) && t !== prog.inputImage && !prog.audio.wave.includes(t) && !prog.audio.fft.includes(t);
    let result: THREE.Texture = blackTex();
    for (let i = 0; i < prog.passes.length; i++) {
      const p = prog.passes[i];
      const m = this.mats[i];
      const [pw, ph] = sizes[i];
      const u = m.uniforms;
      const set = (name: string, value: any) => {
        if (u[name]) u[name].value = value;
        else u[name] = { value };
      };
      const sampler = (name: string, tex: THREE.Texture, size: [number, number]) => {
        set(name, tex);
        if (prog.format === 'isf') {
          set(`_${name}_imgSize`, new THREE.Vector2(size[0], size[1]));
          set(`_${name}_imgRect`, new THREE.Vector4(0, 0, size[0], size[1]));
          set(`_${name}_flip`, false);
        }
      };
      if (prog.format === 'isf') {
        set('PASSINDEX', i);
        set('RENDERSIZE', new THREE.Vector2(pw, ph));
        set('TIME', env.time);
        set('TIMEDELTA', dt);
        set('FRAMEINDEX', this.frame);
        set('DATE', new THREE.Vector4(...date));
        if (prog.inputImage) sampler(prog.inputImage, input ?? blackTex(), [w, h]);
        for (const name of prog.audio.wave) sampler(name, sound?.wave ?? blackTex(), [512, 1]);
        for (const name of prog.audio.fft) sampler(name, sound?.fft ?? blackTex(), [512, 1]);
        for (const [name, b] of this.buffers) sampler(name, b.read.texture, [b.read.width, b.read.height]);
        for (const t of prog.images) {
          if (!isImageParam(t)) continue;
          const asset = String(env.params[t] ?? '');
          const tex = asset ? env.image?.(asset) ?? null : null;
          const img: any = tex?.image;
          sampler(t, tex ?? blackTex(), [img?.width ?? 1, img?.height ?? 1]);
        }
      } else {
        set('iResolution', new THREE.Vector3(pw, ph, 1));
        set('iTime', env.time);
        set('iTimeDelta', dt);
        set('iFrameRate', dt > 0 ? 1 / dt : 60);
        set('iFrame', this.frame);
        set('iDate', new THREE.Vector4(...date));
        set('iSampleRate', 44100);
        const mp = env.params.iMouse;
        set('iMouse', new THREE.Vector4(Array.isArray(mp) ? mp[0] * pw : 0, Array.isArray(mp) ? (1 - mp[1]) * ph : 0, 0, 0));
        const res: THREE.Vector3[] = [];
        const ch = p.channels ?? [];
        for (let c = 0; c < 4; c++) {
          const what = ch[c] ?? '';
          let tex: THREE.Texture = blackTex();
          let size: [number, number] = [1, 1];
          if (what === 'input' && input) [tex, size] = [input, [w, h]];
          else if (what === 'noise') [tex, size] = [noise(), [256, 256]];
          else if (what === 'audio' && sound) [tex, size] = [sound.toy, [512, 2]];
          else if (/^[A-D]$/.test(what) || what === 'self') {
            const b = this.buffers.get(what === 'self' ? p.target : what);
            if (b) [tex, size] = [b.read.texture, [b.read.width, b.read.height]];
          } else if (what.startsWith('asset:')) {
            const t = env.image?.(what.slice(6)) ?? null;
            const img: any = t?.image;
            if (t) [tex, size] = [t, [img?.width ?? 1, img?.height ?? 1]];
          }
          set(`iChannel${c}`, tex);
          res.push(new THREE.Vector3(size[0], size[1], 1));
        }
        set('iChannelResolution', res);
        set('iChannelTime', [env.time, env.time, env.time, env.time]);
      }
      // Parameters.
      for (const prm of prog.params) {
        if (prm.kind === 'image' || prm.key === 'iMouse') continue;
        const v = env.params[prm.key] ?? prm.default;
        if (prm.kind === 'color') {
          const hex = typeof v === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v) ? v : String(prm.default);
          const n = (k: number) => parseInt(hex.slice(1 + k * 2, 3 + k * 2), 16) / 255;
          const a = hex.length >= 9 ? n(3) : 1;
          const decl = prog.uniforms.find((x) => x.name === prm.key)?.type;
          set(prm.key, decl === 'vec3' ? new THREE.Vector3(n(0), n(1), n(2)) : new THREE.Vector4(n(0), n(1), n(2), a));
        } else if (prm.kind === 'point') {
          const a = Array.isArray(v) ? v : (prm.default as number[]);
          const x = Number(a[0]) || 0, y = 1 - (Number(a[1]) || 0);
          set(prm.key, prog.pixelPoints.includes(prm.key) ? new THREE.Vector2(x * pw, y * ph) : new THREE.Vector2(x, y));
        } else if (prm.kind === 'bool') set(prm.key, !!v);
        else if (prm.kind === 'choice') set(prm.key, prog.values[prm.key]?.[Number(v) || 0] ?? (Number(v) || 0));
        else if (prm.kind === 'int') set(prm.key, Math.round(Number(v) || 0));
        else set(prm.key, Number(v) || 0);
      }
      // Into the pass's buffer (it reads last frame's copy, writes this one) or the output.
      if (p.target) {
        const b = this.buffers.get(p.target)!;
        pass.run(r, m, b.write);
        [b.read, b.write] = [b.write, b.read];
        result = b.read.texture;
      } else {
        if (!this.out || this.out.width !== pw || this.out.height !== ph) {
          this.out?.dispose();
          this.out = makeTarget(pw, ph);
        }
        pass.run(r, m, this.out);
        result = this.out.texture;
      }
      if (!this.checked) this.check(r, m);
    }
    this.checked = true;
    this.frame++;
    // Back to linear (mixed with the input for effects).
    if (!this.finalTarget || this.finalTarget.width !== w || this.finalTarget.height !== h) {
      this.finalTarget?.dispose();
      this.finalTarget = makeTarget(w, h);
    }
    toLinear.uniforms.src.value = result;
    toLinear.uniforms.dry.value = env.input ?? blackTex();
    toLinear.uniforms.hasDry.value = env.input ? 1 : 0;
    toLinear.uniforms.mixAmt.value = env.mix ?? 1;
    pass.run(r, toLinear, this.finalTarget);
    return this.finalTarget.texture;
  }

  private finalTarget: THREE.WebGLRenderTarget | null = null;

  /** A shader that does not compile shows its input unchanged (effects) or black (sources). */
  private passThrough(env: RunEnv): THREE.Texture {
    if (!this.finalTarget || this.finalTarget.width !== env.w || this.finalTarget.height !== env.h) {
      this.finalTarget?.dispose();
      this.finalTarget = makeTarget(env.w, env.h);
    }
    if (env.input) {
      toLinear.uniforms.src.value = blackTex();
      toLinear.uniforms.dry.value = env.input;
      toLinear.uniforms.hasDry.value = 1;
      toLinear.uniforms.mixAmt.value = 0;
    } else {
      toLinear.uniforms.src.value = blackTex();
      toLinear.uniforms.dry.value = blackTex();
      toLinear.uniforms.hasDry.value = 0;
      toLinear.uniforms.mixAmt.value = 1;
    }
    pass.run(env.r, toLinear, this.finalTarget);
    return this.finalTarget.texture;
  }

  /** Compile errors (three keeps the program's diagnostics). */
  private check(r: THREE.WebGLRenderer, m: THREE.Material) {
    const props = r.properties.get(m) as any;
    const diag = props?.currentProgram?.diagnostics;
    if (diag && !diag.runnable) this.error = String(diag.fragmentShader?.log || diag.vertexShader?.log || diag.programLog || 'The shader does not compile.').slice(0, 1200);
  }

  dispose() {
    for (const m of this.mats) m.dispose();
    for (const b of this.buffers.values()) {
      b.read.dispose();
      b.write.dispose();
    }
    this.buffers.clear();
    this.inDisplay?.dispose();
    this.out?.dispose();
    this.finalTarget?.dispose();
  }
}

// ---------------------------------------------------------------- the exhibit's shader library

/** Compile problems of the exhibit's shaders, by shader id (header and setup errors). */
export const shaderProblems = new Map<string, string>();
/** Compiler messages of shaders that ran on this page, by shader id. */
export const shaderRuntimeErrors = new Map<string, string>();
const registered = new Map<string, { sig: string; kind: 'effect' | 'source' }>();

export function shaderFxId(s: { id: string }): string {
  return `shader:${s.id}`;
}

/** Registers the exhibit's imported shaders as mixer effects and sources (and drops removed ones). */
export function syncShaders(doc: Exhibit | null) {
  const list = doc?.shaders ?? [];
  const seen = new Set<string>();
  for (const s of list) {
    const id = shaderFxId(s);
    seen.add(id);
    const sig = JSON.stringify([s.name, s.format, s.role, s.code, s.vertex, s.common, s.buffers, s.channels]);
    if (registered.get(id)?.sig === sig) continue;
    let program: ShaderProgram;
    try {
      program = compileShader(s);
      program.id = s.id;
      shaderProblems.delete(s.id);
      shaderRuntimeErrors.delete(s.id);
    } catch (e: any) {
      shaderProblems.set(s.id, String(e?.message ?? e));
      continue;
    }
    const prev = registered.get(id);
    if (prev && prev.kind !== program.role) {
      if (prev.kind === 'effect') unregisterEffect(id);
      else unregisterGenerator(id);
    }
    if (program.role === 'effect') {
      const def: FxDef = { id, name: s.name, group: 'Shaders', params: program.params, glsl: '', program, help: program.description };
      registerEffect(def);
    } else {
      const def: GenDef = { id, name: s.name, group: 'Shaders', params: program.params, program };
      registerGenerator(def);
    }
    registered.set(id, { sig, kind: program.role });
  }
  for (const [id, r] of registered) {
    if (seen.has(id)) continue;
    if (r.kind === 'effect' && EFFECT[id]) unregisterEffect(id);
    if (r.kind === 'source' && GENERATOR[id]) unregisterGenerator(id);
    registered.delete(id);
  }
}

// ---------------------------------------------------------------- pictures for image inputs

const pictures = new Map<string, THREE.Texture | null>();
/** A picture as shaders expect it (display values, no colour decoding). */
export function shaderPicture(url: string): THREE.Texture | null {
  if (!url) return null;
  if (!pictures.has(url)) {
    pictures.set(url, null);
    new THREE.TextureLoader().load(url, (t) => {
      t.colorSpace = THREE.NoColorSpace;
      t.flipY = true;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.minFilter = THREE.LinearFilter;
      t.generateMipmaps = false;
      t.needsUpdate = true;
      pictures.set(url, t);
    });
  }
  return pictures.get(url) ?? null;
}
