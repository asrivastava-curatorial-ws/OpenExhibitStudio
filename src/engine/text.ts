// Text drawn with the browser's own shaping, so every script (Kannada, Devanagari, Tamil …)
// renders correctly, then uploaded as a texture.

import { pathText } from '../shared/datapath';
import type { I18n } from '../shared/model';
import { text as pick } from '../shared/model';

export interface TextStyle {
  font: string;
  size: number;
  weight: string;
  color: string;
  align: 'left' | 'center' | 'right' | string;
  valign: 'top' | 'middle' | 'bottom' | string;
  lineHeight: number;
}

export function fontCss(s: Pick<TextStyle, 'font' | 'size' | 'weight'> | Record<string, any>, scale = 1): string {
  const f = String(s.font || 'Noto Sans');
  const family = f === 'JetBrains Mono' ? "'JetBrains Mono', monospace" : f === 'serif' ? "'Noto Serif', Georgia, serif" : f === 'Noto Sans' ? "'Noto Sans', sans-serif" : `'${f.replace(/'/g, '')}', 'Noto Sans', sans-serif`;
  return `${s.weight || '400'} ${Math.max(1, s.size * scale)}px ${family}`;
}

/** Wraps text into lines that fit `width` (respecting explicit line breaks). */
export function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    // Break on spaces; scripts without spaces (or very long words) break by grapheme.
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (ctx.measureText(test).width <= width || !line.trim()) {
        if (ctx.measureText(test).width > width && !line.trim()) {
          // A single word wider than the box: split it.
          let chunk = '';
          for (const ch of segment(w)) {
            if (ctx.measureText(chunk + ch).width > width && chunk) {
              out.push(chunk);
              chunk = ch;
            } else chunk += ch;
          }
          line = chunk;
        } else line = test;
      } else {
        out.push(line.trimEnd());
        line = w.trimStart();
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

function segment(s: string): string[] {
  const Seg = (Intl as any).Segmenter;
  if (Seg) return Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(s), (x: any) => x.segment);
  return Array.from(s);
}

/** Draws wrapped, aligned text in a box. */
export function drawText(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, w: number, h: number, s: TextStyle | Record<string, any>) {
  ctx.font = fontCss(s);
  ctx.fillStyle = s.color;
  ctx.textBaseline = 'alphabetic';
  const lines = wrap(ctx, value, w);
  const lh = s.size * (s.lineHeight || 1.25);
  const total = lines.length * lh;
  let top = s.valign === 'middle' ? y + (h - total) / 2 : s.valign === 'bottom' ? y + h - total : y;
  const ascent = s.size * 0.93;
  for (const line of lines) {
    const tw = ctx.measureText(line).width;
    const lx = s.align === 'center' ? x + (w - tw) / 2 : s.align === 'right' ? x + w - tw : x;
    ctx.fillText(line, lx, top + ascent + (lh - s.size) / 2);
    top += lh;
  }
}

/** Replaces {variable} placeholders (and a few built-ins) with live values. Paths reach into
 * outside data: {weather.current.temp}, {headlines[0].title}, {headlines[].title} (one per line). */
export function interpolate(template: string, vars: Record<string, any>, extra: Record<string, string> = {}): string {
  if (!template.includes('{')) return template;
  return template.replace(/\{([\w.\-]+(?:\[-?\d*\][\w.\-]*)*)\}/g, (_, key: string) => {
    if (key in extra) return extra[key];
    if (key === 'time') return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (key === 'date') return new Date().toLocaleDateString();
    if (!(key in vars)) {
      const at = key.search(/[.[]/);
      if (at > 0 && key.slice(0, at) in vars) return pathText(vars[key.slice(0, at)], key.slice(at), shown);
    }
    return shown(vars[key]);
  });
}

function shown(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  if (Array.isArray(v)) return String(v.length);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function localText(v: I18n | undefined, lang: string): string {
  return pick(v, lang);
}

/** Rounded rectangle path. */
export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
