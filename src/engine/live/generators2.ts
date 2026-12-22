// More generators (see generators.ts): a text animator that brings text in letter by letter, code
// rain, a countdown, metaballs, a radar sweep, a dot grid, flowing colour, moving bars and a round
// audio spectrum.

import type { GenDef } from './generators';
import type { FxParam } from './effects';

const f = (key: string, label: string, min: number, max: number, def: number, step?: number): FxParam => ({ key, label, kind: 'float', min, max, default: def, step });
const i = (key: string, label: string, min: number, max: number, def: number): FxParam => ({ key, label, kind: 'int', min, max, default: def, step: 1 });
const b = (key: string, label: string, def: boolean): FxParam => ({ key, label, kind: 'bool', default: def });
const c = (key: string, label: string, def: string): FxParam => ({ key, label, kind: 'color', default: def });
const ch = (key: string, label: string, options: string[], def = 0): FxParam => ({ key, label, kind: 'choice', default: def, options });
const t = (key: string, label: string, def: string): FxParam => ({ key, label, kind: 'text', default: def });

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const easeOut = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
const easeBack = (x: number) => {
  const k = 1.70158;
  const y = clamp01(x) - 1;
  return y * y * ((k + 1) * y + k) + 1;
};
/** Repeatable 0–1 noise from two numbers. */
const rnd = (a: number, b2: number) => {
  const s = Math.sin(a * 127.1 + b2 * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

export const ANIMATIONS = ['Typewriter', 'Fade in letters', 'Rise', 'Bounce', 'Wave', 'Zoom in', 'Random letters', 'Spread from the middle'];

/**
 * Text animator: lines of text come in letter by letter (`stagger` seconds apart, each taking
 * `letter` seconds), stay, and go out. Wave keeps moving. Time is the clip's own playhead.
 */
function textAnimator(ctx: CanvasRenderingContext2D, w: number, h: number, p: Record<string, any>, time: number) {
  ctx.clearRect(0, 0, w, h);
  if (typeof p.bg === 'string' && p.bg && !/^#[0-9a-f]{6}00$/i.test(p.bg)) {
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, w, h);
  }
  const text = String(p.text ?? '').replace(/\\n/g, '\n');
  const lines = text.split('\n');
  const size = Math.max(4, Number(p.size) || 100) * (h / 1080);
  ctx.font = `${p.bold ? '700' : '400'} ${size}px "${String(p.font || 'Noto Sans').replace(/"/g, '')}", sans-serif`;
  ctx.textBaseline = 'middle';
  const lineH = size * (Number(p.spacing) || 1.2);
  const anim = Number(p.animation) || 0;
  const stagger = Math.max(0, Number(p.stagger) || 0.05);
  const dur = Math.max(0.01, Number(p.letter) || 0.4);
  const total = text.replace(/\n/g, '').length;
  const inEnd = (total - 1) * stagger + dur;
  const hold = Math.max(0, Number(p.hold) || 0);
  const out = Number(p.out) || 0; // 0 none, 1 fade, 2 backwards
  const outT = out ? clamp01((time - inEnd - hold) / Math.max(0.05, dur + stagger * Math.min(total, 20))) : 0;
  const align = Number(p.align) || 0;
  let k = 0;
  const top = h / 2 - ((lines.length - 1) * lineH) / 2;
  lines.forEach((line, li) => {
    const widths = [...line].map((chr) => ctx.measureText(chr).width);
    const lw = widths.reduce((a, x) => a + x, 0);
    let x = align === 1 ? w * 0.05 : align === 2 ? w * 0.95 - lw : (w - lw) / 2;
    const y = top + li * lineH;
    [...line].forEach((chr, ci) => {
      const cw = widths[ci];
      const order = anim === 7 ? Math.abs(ci - (line.length - 1) / 2) : anim === 6 ? rnd(k, li) * total : k;
      const pIn = clamp01((time - order * stagger) / dur);
      let pOut = 0;
      if (out === 1) pOut = outT;
      else if (out === 2) pOut = clamp01(outT * (total + 4) - (total - 1 - k) * 0.25);
      const vis = pIn * (1 - pOut);
      k++;
      if (vis <= 0 || chr === ' ') {
        x += cw;
        return;
      }
      let dx = 0, dy = 0, sc = 1, alpha = 1;
      switch (anim) {
        case 0: alpha = pIn >= 1 ? 1 : pIn > 0 ? 1 : 0; break;
        case 1: alpha = vis; break;
        case 2: dy = (1 - easeOut(pIn)) * size * 0.8; alpha = easeOut(pIn); break;
        case 3: dy = -Math.sin(pIn * Math.PI) * size * 0.6 * (1 - pIn) ; sc = easeBack(pIn); break;
        case 4: dy = Math.sin(time * 4 + ci * 0.5) * size * 0.15; alpha = easeOut(pIn); break;
        case 5: sc = easeBack(pIn); alpha = clamp01(pIn * 2); break;
        default: alpha = easeOut(pIn); sc = 0.6 + 0.4 * easeOut(pIn);
      }
      alpha *= 1 - pOut;
      if (alpha <= 0.002 || sc <= 0.001) {
        x += cw;
        return;
      }
      ctx.save();
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.translate(x + cw / 2 + dx, y + dy);
      ctx.scale(sc, sc);
      if (Number(p.outline) > 0) {
        ctx.lineWidth = Number(p.outline) * (h / 1080);
        ctx.strokeStyle = p.outlineColor || '#000000';
        ctx.lineJoin = 'round';
        ctx.strokeText(chr, -cw / 2, 0);
      }
      ctx.fillStyle = p.color || '#ffffff';
      ctx.fillText(chr, -cw / 2, 0);
      ctx.restore();
      x += cw;
    });
  });
}

const GLYPHS = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789';

/** Code rain: columns of falling characters, each column at its own speed. */
function codeRain(ctx: CanvasRenderingContext2D, w: number, h: number, p: Record<string, any>, time: number) {
  ctx.fillStyle = p.bg || '#000000';
  ctx.fillRect(0, 0, w, h);
  const size = Math.max(6, Number(p.size) || 24) * (h / 1080);
  const cols = Math.ceil(w / size);
  const rows = Math.ceil(h / size) + 1;
  const tail = Math.max(3, Number(p.tail) || 18);
  ctx.font = `${size}px "Noto Sans Mono", monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const density = clamp01(Number(p.density) ?? 0.7);
  for (let col = 0; col < cols; col++) {
    if (rnd(col, 3.1) > density) continue;
    const speed = (0.5 + rnd(col, 7.7)) * (Number(p.speed) || 1) * 12;
    const head = ((time * speed + rnd(col, 1.3) * (rows + tail)) % (rows + tail)) - 1;
    for (let r = 0; r < tail; r++) {
      const row = Math.floor(head) - r;
      if (row < 0 || row >= rows) continue;
      const a = r === 0 ? 1 : 1 - r / tail;
      const g = GLYPHS[Math.floor(rnd(col * 31 + row, Math.floor(time * 6 + rnd(row, col) * 10)) * GLYPHS.length)];
      ctx.globalAlpha = a;
      ctx.fillStyle = r === 0 ? p.head || '#e6ffe6' : p.color || '#3fb950';
      ctx.fillText(g, col * size + size / 2, row * size);
    }
  }
  ctx.globalAlpha = 1;
}

/** Countdown from `from` seconds by the clip's playhead, then the end text. */
function countdown(ctx: CanvasRenderingContext2D, w: number, h: number, p: Record<string, any>, time: number) {
  ctx.clearRect(0, 0, w, h);
  const left = Math.max(0, (Number(p.from) || 60) - time);
  const s = Math.ceil(left - 1e-6);
  const two = (n: number) => String(n).padStart(2, '0');
  const text = left <= 0 ? String(p.end ?? '') : s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
  const size = Math.max(8, Number(p.size) || 220) * (h / 1080);
  ctx.font = `700 ${size}px "Noto Sans", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = left <= Number(p.warn || 0) && left > 0 ? p.warnColor || '#f85149' : p.color || '#ffffff';
  ctx.fillText(text, w / 2, h / 2);
  if (p.ring) {
    const r = Math.min(w, h) * 0.4;
    ctx.lineWidth = Math.max(4, size * 0.06);
    ctx.strokeStyle = '#ffffff22';
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = ctx.fillStyle;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (left / Math.max(1, Number(p.from) || 60)));
    ctx.stroke();
  }
}

export const MORE_GENERATORS: GenDef[] = [
  { id: 'text-animator', name: 'Text animator', group: 'Text',
    params: [t('text', 'Text (\\n: new line)', 'OPEN\\nEXHIBIT'), ch('animation', 'Animation', ANIMATIONS, 2), f('letter', 'Each letter takes (s)', 0.05, 3, 0.5), f('stagger', 'Letters apart (s)', 0, 1, 0.06),
      f('hold', 'Stays for (s)', 0, 60, 3), ch('out', 'Then', ['Stays', 'Fades out', 'Goes letter by letter'], 1), t('font', 'Font', 'Noto Sans'), b('bold', 'Bold', true), f('size', 'Size', 8, 600, 160),
      f('spacing', 'Line spacing', 0.6, 3, 1.15), c('color', 'Colour', '#ffffff'), f('outline', 'Outline', 0, 30, 0), c('outlineColor', 'Outline colour', '#000000'), c('bg', 'Background', '#00000000'), ch('align', 'Align', ['Centre', 'Left', 'Right'])],
    canvas: textAnimator },
  { id: 'code-rain', name: 'Code rain', group: 'Text', params: [f('size', 'Character size', 8, 80, 24), f('speed', 'Speed', 0.1, 5, 1), f('density', 'Columns', 0.05, 1, 0.7), i('tail', 'Trail', 3, 60, 18), c('color', 'Colour', '#3fb950'), c('head', 'Leading colour', '#e6ffe6'), c('bg', 'Background', '#000000')],
    canvas: codeRain },
  { id: 'countdown', name: 'Countdown', group: 'Text', params: [f('from', 'From (seconds)', 1, 86400, 60, 1), t('end', 'Then shows', 'GO!'), f('size', 'Size', 8, 800, 240), c('color', 'Colour', '#ffffff'), f('warn', 'Warn in the last (s)', 0, 600, 10, 1), c('warnColor', 'Warning colour', '#f85149'), b('ring', 'Ring', true)],
    canvas: countdown },
  { id: 'metaballs', name: 'Metaballs', group: 'Motion', params: [i('count', 'Balls', 2, 8, 5), f('size', 'Size', 0.02, 0.4, 0.12), f('speed', 'Speed', 0, 3, 0.4), c('a', 'Colour 1', '#58a6ff'), c('b', 'Colour 2', '#bc8cff'), c('bg', 'Background', '#0d1117')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0); float field = 0.0; float hueMix = 0.0;
      for (int k = 0; k < 8; k++) { if (float(k) >= u_count) break; float s = float(k) * 1.618;
        vec2 c2 = 0.32 * vec2(sin(time * u_speed * (0.7 + 0.13 * s) + s * 2.0) * (res.x / res.y), cos(time * u_speed * (0.9 + 0.07 * s) + s));
        float v = u_size * u_size / max(dot(p - c2, p - c2), 1e-5); field += v; hueMix += v * fract(s); }
      float edge = smoothstep(0.95, 1.05, field); vec3 col = mix(u_a, u_b, clamp(hueMix / max(field, 1e-4), 0.0, 1.0));
      return vec4(mix(u_bg, col * (0.75 + 0.25 * smoothstep(1.0, 3.0, field)), edge), 1.0); }` },
  { id: 'radar', name: 'Radar sweep', group: 'Motion', params: [f('speed', 'Turns a second', -2, 2, 0.25), i('rings', 'Rings', 1, 12, 4), c('color', 'Colour', '#3fb950'), c('bg', 'Background', '#020a04')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0) * 2.0; float r = length(p); float a = atan(p.y, p.x);
      float sweep = fract((a - time * u_speed * TAU) / TAU); float trail = pow(1.0 - sweep, 8.0) * step(r, 1.0);
      float rings = (1.0 - smoothstep(0.0, 0.012, abs(fract(r * u_rings) - 0.5) - 0.48)) * step(r, 1.0) * 0.35;
      float cross = (1.0 - smoothstep(0.0, 0.006, min(abs(p.x), abs(p.y)))) * step(r, 1.0) * 0.3;
      return vec4(u_bg + u_color * (trail + rings + cross), 1.0); }` },
  { id: 'dot-grid', name: 'Dot grid', group: 'Pattern', params: [f('pitch', 'Spacing (pixels)', 6, 200, 40), f('wave', 'Wave', 0, 1, 0.6), f('speed', 'Speed', 0, 5, 1), c('color', 'Colour', '#ffffff'), c('bg', 'Background', '#000000')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 cell = floor(px / u_pitch); vec2 f2 = fract(px / u_pitch) - 0.5; vec2 cc = (cell + 0.5) * u_pitch / res - 0.5;
      float s = 0.5 - u_wave * 0.5 + u_wave * 0.5 * sin(length(cc * vec2(res.x / res.y, 1.0)) * 12.0 - time * u_speed * 3.0);
      float d = 1.0 - smoothstep(s * 0.45 - 0.04, s * 0.45, length(f2)); return vec4(mix(u_bg, u_color, d), 1.0); }` },
  { id: 'flow', name: 'Colour flow', group: 'Colour', params: [c('a', 'Colour 1', '#0b1d51'), c('b', 'Colour 2', '#1f6feb'), c('c', 'Colour 3', '#f778ba'), f('scale', 'Scale', 0.3, 10, 2), f('speed', 'Speed', 0, 3, 0.25)],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = uv * vec2(res.x / res.y, 1.0) * u_scale; float tt = time * u_speed;
      vec2 q = vec2(fbm(p + tt, 4), fbm(p + vec2(5.2, 1.3) - tt, 4)); float v = fbm(p + 3.0 * q + vec2(1.7, 9.2) + tt * 0.5, 4);
      vec3 col = v < 0.5 ? mix(u_a, u_b, v * 2.0) : mix(u_b, u_c, v * 2.0 - 1.0); return vec4(col, 1.0); }` },
  { id: 'bars', name: 'Moving bars', group: 'Pattern', params: [i('count', 'Bars', 1, 64, 8), ch('dir', 'Direction', ['Across', 'Down']), f('width', 'Width', 0.02, 1, 0.3), f('speed', 'Speed', -4, 4, 0.5), b('beats', 'On the beat', false), c('color', 'Colour', '#ffffff'), c('bg', 'Background', '#000000')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ float x = u_dir > 0.5 ? uv.y : uv.x; float t = u_beats > 0.5 ? floor(beat) * 0.125 : time * u_speed;
      float f2 = fract(x * u_count - t); float on = step(f2, u_width); return vec4(mix(u_bg, u_color, on), 1.0); }` },
  { id: 'radial-spectrum', name: 'Round spectrum', group: 'Audio', params: [i('bars', 'Bars', 8, 128, 64), f('inner', 'Hole', 0, 0.8, 0.3), f('gain', 'Gain', 0.1, 5, 1.2), f('turn', 'Turn speed', -1, 1, 0.05), c('color', 'Colour', '#58a6ff'), c('peak', 'Tips', '#f778ba')],
    glsl: `vec4 gen(vec2 uv, vec2 px){ vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0) * 2.0; float r = length(p); float a = fract(atan(p.y, p.x) / TAU + 0.5 + time * u_turn);
      float bar = floor(a * u_bars); float gap = fract(a * u_bars); float v = texture2D(spectrum, vec2((abs(bar - u_bars * 0.5) * 2.0 + 0.5) / (u_bars + 1.0), 0.5)).r * u_gain;
      float len = u_inner + v * (1.0 - u_inner) * 0.9; float on = step(u_inner, r) * step(r, len) * step(0.15, gap) * step(gap, 0.85);
      return vec4(mix(u_color, u_peak, clamp((r - u_inner) / max(1.0 - u_inner, 1e-3), 0.0, 1.0)) * on, 1.0); }` },
];
