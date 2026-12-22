// Drawing design pages with the Canvas 2D API: fills (uniform, fountain, pattern, texture, mesh), outline pens
// (dashes, caps, joins, arrowheads, calligraphic nibs, behind the fill, scaling), transparency, blend modes,
// shadows, pictures with adjustments, text from its glyph outlines, groups, PowerClips, tables, dimensions,
// connectors, barcodes and live effects; master pages, layers, merged data; normal, wireframe and draft views.

import { parsePath, segBounds } from '../engine/anim/geom';
import type { DColor, DesignDoc, DFill, DObj, DOutline, DPage, DText, DTransparency, Mat, Paragraph, DImage } from '../shared/design';
import { tinted, hexRgb, fmtUnit, plainText } from '../shared/design';
import { shapeD, ARROWS, mul, ap, inv, transformD } from './shapes';
import { barcodeD } from './barcode';
import { effectObjects } from './effects';
import { Fonts, layoutText, glyphPath, glyphMatrix, type TextLayout } from './text';
import { pathMeasure } from './paperops';
import { colorTable, tokenColor, suspend } from './record';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export interface Box { x: number; y: number; w: number; h: number }

export interface RenderEnv {
  doc: DesignDoc;
  page: DPage;
  fonts: Fonts;
  /** A loaded picture for an asset (null while it loads; `changed` is called when it arrives). */
  image(asset: string): CanvasImageSource | null;
  view?: 'normal' | 'wireframe' | 'draft';
  /** Exports: leave out non-printing layers. */
  print?: boolean;
  /** Data merge: one record's values by field name. */
  record?: Record<string, string> | null;
  /** Objects not to draw (being edited). */
  skip?: Set<string>;
  /** A PowerClip whose contents are being edited: they show whole, faintly, outside the container too. */
  editClip?: string | null;
}

// ---------------------------------------------------------------- colours

export function css(c: DColor | undefined, opacity = 1): string {
  if (!c) return 'rgba(0,0,0,0)';
  const [r, g, b] = hexRgb(tinted(c));
  const s = opacity >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${opacity})`;
  // Exports keep the colour itself (CMYK, spot ink) alongside the screen colour.
  return colorTable.on ? tokenColor(c, opacity, s) : s;
}

/** A document colour linked to a swatch takes the swatch's current values. */
export function live(doc: DesignDoc, c: DColor | undefined): DColor | undefined {
  if (!c?.swatch) return c;
  const s = doc.swatches.find((x) => x.id === c.swatch);
  return s ? { ...s.color, tint: c.tint ?? s.color.tint, swatch: c.swatch } : c;
}

// ---------------------------------------------------------------- geometry

const p2dCache = new Map<string, Path2D>();
/** The browser's own Path2D (recordings swap the global one for a while). */
const RealPath2D: typeof Path2D | undefined = typeof Path2D !== 'undefined' ? Path2D : undefined;
export function path2d(d: string): Path2D {
  if (colorTable.on) return new (globalThis as any).Path2D(d || 'M0 0');
  let p = p2dCache.get(d);
  if (!p) {
    p = new (RealPath2D ?? (globalThis as any).Path2D)(d || 'M0 0') as Path2D;
    if (p2dCache.size > 4000) p2dCache.clear();
    p2dCache.set(d, p);
  }
  return p;
}

export function boundsOfD(d: string): Box {
  const b = segBounds(parsePath(d)).box() ?? { x: 0, y: 0, w: 0, h: 0 };
  return { x: b.x, y: b.y, w: b.w, h: b.h };
}

const textCache = new Map<string, TextLayout>();

/** What {{fields}} in texts show: the page's number and the number of pages (on a master page, each page's own;
 *  # while the master itself is edited), then a data-merge record or the exhibit's variables. */
export function fieldsOf(env: Pick<RenderEnv, 'doc' | 'page' | 'record'>): Record<string, string> {
  const i = env.doc.pages.findIndex((p) => p.id === env.page.id);
  return { page: i >= 0 ? String(i + 1) : '#', pages: String(env.doc.pages.length), ...(env.record ?? {}) };
}

function merged(paras: Paragraph[], env: RenderEnv): Paragraph[] {
  if (!paras.some((p) => p.runs.some((r) => r.text.includes('{{')))) return paras;
  const rec = fieldsOf(env);
  return paras.map((p) => ({ ...p, runs: p.runs.map((r) => ({ ...r, text: r.text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (m, k) => rec[k] ?? m) })) }));
}

/** The layout of a text object (cached), following frames linked before it and a path it sits on. */
export function textLayout(t: DText, env: RenderEnv): TextLayout {
  let from: [number, number] | undefined;
  // A frame later in a chain starts where the one before it stopped.
  const prev = env.page.layers.flatMap((l) => l.objects).find((o) => o.type === 'text' && o.next === t.id) as DText | undefined;
  if (prev && prev !== t) {
    const pl = textLayout(prev, env);
    from = pl.rest;
    if (!from) return { lines: [], glyphs: [], width: 0, height: 0, overflow: false };
  }
  const source = prev ? headOf(prev, env) : t;
  const paras = merged(source.paras, env);
  let pathKey = '';
  let measure: ReturnType<typeof pathMeasure> | null = null;
  if (t.onPath) {
    const p = env.page.layers.flatMap((l) => l.objects).find((o) => o.id === t.onPath!.path);
    const d = p && shapeD(p);
    if (p && d) {
      // The path in the text's own coordinates.
      const local = transformD(d, mul(inv(t.tf), p.tf));
      pathKey = local;
      measure = pathMeasure(local);
    }
  }
  const key = JSON.stringify([t.id, paras, t.mode, t.w, t.h, t.columns, t.gutter, t.valign, t.onPath, pathKey, from, env.doc.paraStyles, env.doc.charStyles, env.doc.grid.baseline, env.doc.grid.baselineStart, env.fonts.version]);
  let lay = textCache.get(key);
  if (!lay) {
    lay = layoutText(env.fonts, env.doc, { ...t, paras }, { from, pathLength: measure?.length, pathPoints: measure?.at });
    if (textCache.size > 500) textCache.clear();
    textCache.set(key, lay);
  }
  return lay;
}

function headOf(t: DText, env: RenderEnv): DText {
  const all = env.page.layers.flatMap((l) => l.objects);
  let cur = t;
  for (let i = 0; i < 100; i++) {
    const p = all.find((o) => o.type === 'text' && o.next === cur.id) as DText | undefined;
    if (!p) return cur;
    cur = p;
  }
  return cur;
}

/** The outline of a text's glyphs as one path (local coordinates). */
export function textPath(lay: TextLayout, fonts: Fonts): Path2D {
  const p = new Path2D();
  for (const g of lay.glyphs) {
    const d = glyphPath(fonts, g);
    if (!d) continue;
    const m = glyphMatrix(g);
    p.addPath(path2d(d), new DOMMatrix(m));
  }
  return p;
}

/** The object's own box (local coordinates). */
export function localBox(o: DObj, env: RenderEnv): Box {
  switch (o.type) {
    case 'rect': case 'ellipse': case 'polygon': case 'spiral': case 'graph': case 'image': case 'barcode':
      return { x: Math.min(0, o.w), y: Math.min(0, o.h), w: Math.abs(o.w), h: Math.abs(o.h) };
    case 'table':
      return { x: 0, y: 0, w: o.cols.reduce((a, b) => a + b, 0), h: o.rows.reduce((a, b) => a + b, 0) };
    case 'text': {
      if (o.mode === 'paragraph' && !o.onPath) return { x: 0, y: 0, w: o.w ?? 200, h: o.h ?? 100 };
      const lay = textLayout(o, env);
      if (!lay.glyphs.length) return { x: 0, y: -10, w: 10, h: 12 };
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      // Along a path only the glyphs count (their lines keep the straight layout's places).
      if (!o.onPath) for (const l of lay.lines) {
        x0 = Math.min(x0, l.x);
        x1 = Math.max(x1, l.x + l.width);
        y0 = Math.min(y0, l.y - l.ascent);
        y1 = Math.max(y1, l.y + l.descent);
      }
      if (o.onPath) for (const g of lay.glyphs) {
        // The glyph's corners turned with it.
        const c = Math.cos(g.rot ?? 0), sn = Math.sin(g.rot ?? 0);
        for (const [u, v] of [[0, -g.size * 0.8], [g.adv, -g.size * 0.8], [0, g.size * 0.25], [g.adv, g.size * 0.25]]) {
          const px = g.x + u * c - v * sn, py = g.y + u * sn + v * c;
          x0 = Math.min(x0, px);
          x1 = Math.max(x1, px);
          y0 = Math.min(y0, py);
          y1 = Math.max(y1, py);
        }
      }
      return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
    }
    case 'group': case 'clip': case 'effect': {
      const kids = o.type === 'group' ? o.children : o.type === 'clip' ? [o.container] : [...o.sources, ...effectObjects(o).behind, ...effectObjects(o).front];
      return unionBoxes(kids.map((k) => pageBox(k, env, IDT)));
    }
    case 'dimension': {
      const xs = o.pts.map((p) => p[0]), ys = o.pts.map((p) => p[1]);
      return { x: Math.min(...xs), y: Math.min(...ys) - (o.size ?? 9) * 1.5, w: Math.max(1, Math.max(...xs) - Math.min(...xs)), h: Math.max(1, Math.max(...ys) - Math.min(...ys)) + (o.size ?? 9) * 3 };
    }
    default: {
      const d = shapeD(o);
      return d ? boundsOfD(d) : { x: 0, y: 0, w: 1, h: 1 };
    }
  }
}

const IDT: Mat = [1, 0, 0, 1, 0, 0];

/** The page box of an object under a parent matrix. */
export function pageBox(o: DObj, env: RenderEnv, parent: Mat = IDT): Box {
  const b = localBox(o, env);
  const m = mul(parent, o.tf);
  const pts = [ap(m, b.x, b.y), ap(m, b.x + b.w, b.y), ap(m, b.x + b.w, b.y + b.h), ap(m, b.x, b.y + b.h)];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

export function unionBoxes(bs: Box[]): Box {
  const ok = bs.filter((b) => Number.isFinite(b.x));
  if (!ok.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x0 = Math.min(...ok.map((b) => b.x)), y0 = Math.min(...ok.map((b) => b.y));
  return { x: x0, y: y0, w: Math.max(...ok.map((b) => b.x + b.w)) - x0, h: Math.max(...ok.map((b) => b.y + b.h)) - y0 };
}

/** The path that shapes an object (local coordinates): shapes, texts' glyphs, pictures' and tables' boxes. */
export function objPath(o: DObj, env: RenderEnv): Path2D | null {
  const d = shapeD(o);
  if (d) return path2d(d);
  if (o.type === 'text') return textPath(textLayout(o, env), env.fonts);
  if (o.type === 'barcode') return path2d(barcodeD(o.format, merge1(o.value, env), o.w, o.h, o.ecc).d);
  if (o.type === 'image' || o.type === 'table') {
    const b = localBox(o, env);
    const p = new Path2D();
    p.rect(b.x, b.y, b.w, b.h);
    return p;
  }
  return null;
}

const merge1 = (s: string, env: RenderEnv) => (s.includes('{{') ? ((rec) => s.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (m, k) => rec[k] ?? m))(fieldsOf(env)) : s);

// ---------------------------------------------------------------- fills

const tiles = new Map<string, CanvasImageSource>();
function canvasOf(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

function stopsOf(env: RenderEnv, f: Extract<DFill, { kind: 'fountain' }>, add: (at: number, color: string) => void) {
  const stops = [...f.stops].sort((a, b) => a.at - b.at);
  const rep = f.repeat ?? 'pad';
  if (rep === 'pad') {
    for (const s of stops) add(Math.max(0, Math.min(1, s.at)), css(live(env.doc, s.color), s.opacity ?? 1));
    return;
  }
  // Repeats: the stops packed several times into 0–1 (the gradient is drawn over a longer span by the caller).
  const N = 8;
  for (let k = 0; k < N; k++) {
    const list = rep === 'reflect' && k % 2 ? [...stops].reverse().map((s) => ({ ...s, at: 1 - s.at })) : stops;
    for (const s of list) add(Math.max(0, Math.min(1, (k + s.at) / N)), css(live(env.doc, s.color), s.opacity ?? 1));
  }
}

/** A fill style for a local box (the context is in the object's own coordinates). */
export function fillStyle(ctx: Ctx, f: DFill, box: Box, env: RenderEnv): string | CanvasGradient | CanvasPattern | null {
  switch (f.kind) {
    case 'none': return null;
    case 'solid': return css(live(env.doc, f.color));
    case 'fountain': {
      const x1 = box.x + f.x1 * box.w, y1 = box.y + f.y1 * box.h, x2 = box.x + f.x2 * box.w, y2 = box.y + f.y2 * box.h;
      const rep = (f.repeat ?? 'pad') !== 'pad' ? 8 : 1;
      let g: CanvasGradient;
      if (f.type === 'linear') g = ctx.createLinearGradient(x1, y1, x1 + (x2 - x1) * rep, y1 + (y2 - y1) * rep);
      else if (f.type === 'radial') g = ctx.createRadialGradient(x1, y1, 0, x1, y1, Math.max(0.01, Math.hypot(x2 - x1, y2 - y1)) * rep);
      else if (f.type === 'conical') g = ctx.createConicGradient(Math.atan2(y2 - y1, x2 - x1), x1, y1);
      else return squarePattern(ctx, f, x1, y1, Math.max(0.5, Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1))), env);
      stopsOf(env, f, (at, c) => g.addColorStop(at, c));
      return g;
    }
    case 'pattern': return patternFill(ctx, f, env);
    case 'texture': return textureFill(ctx, f, env);
    case 'mesh': return meshFill(ctx, f, box, env);
  }
}

/** Square fountain: concentric squares into a tile, placed on the centre. */
function squarePattern(ctx: Ctx, f: Extract<DFill, { kind: 'fountain' }>, cx: number, cy: number, r: number, env: RenderEnv) {
  const N = 256;
  const key = 'sq' + JSON.stringify(f.stops) + f.repeat;
  let tile = tiles.get(key);
  if (!tile) {
    const c = canvasOf(N, N);
    const x = c.getContext('2d') as any;
    const g = x.createLinearGradient(0, 0, N / 2, 0);
    stopsOf(env, f, (at, col) => g.addColorStop(at, col));
    // Paint from the outside in, each square the colour at its distance from the centre.
    const strip = canvasOf(N / 2, 1);
    const sx = strip.getContext('2d') as any;
    sx.fillStyle = g;
    sx.fillRect(0, 0, N / 2, 1);
    const data = sx.getImageData(0, 0, N / 2, 1).data;
    for (let i = N / 2 - 1; i >= 0; i--) {
      x.fillStyle = `rgba(${data[i * 4]},${data[i * 4 + 1]},${data[i * 4 + 2]},${data[i * 4 + 3] / 255})`;
      x.fillRect(N / 2 - i - 1, N / 2 - i - 1, (i + 1) * 2, (i + 1) * 2);
    }
    tile = c;
    tiles.set(key, tile);
  }
  const p = ctx.createPattern(tile as any, 'no-repeat')!;
  p.setTransform(new DOMMatrix([(2 * r) / N, 0, 0, (2 * r) / N, cx - r, cy - r]));
  return p;
}

const PATTERNS: Record<string, (x: any, s: number) => void> = {
  dots: (x, s) => { x.beginPath(); x.arc(s / 2, s / 2, s * 0.2, 0, Math.PI * 2); x.fill(); },
  stripes: (x, s) => x.fillRect(0, 0, s, s * 0.4),
  diagonal: (x, s) => { x.beginPath(); x.moveTo(0, s); x.lineTo(s, 0); x.lineTo(s, s * 0.3); x.lineTo(s * 0.3, s); x.closePath(); x.fill(); x.beginPath(); x.moveTo(0, 0); x.lineTo(s * 0.3, 0); x.lineTo(0, s * 0.3); x.closePath(); x.fill(); },
  checks: (x, s) => { x.fillRect(0, 0, s / 2, s / 2); x.fillRect(s / 2, s / 2, s / 2, s / 2); },
  grid: (x, s) => { x.fillRect(0, 0, s, s * 0.1); x.fillRect(0, 0, s * 0.1, s); },
  crosshatch: (x, s) => { x.lineWidth = s * 0.1; x.strokeStyle = x.fillStyle; x.beginPath(); x.moveTo(0, 0); x.lineTo(s, s); x.moveTo(s, 0); x.lineTo(0, s); x.stroke(); },
  bricks: (x, s) => { x.fillRect(0, 0, s, s * 0.06); x.fillRect(0, s / 2, s, s * 0.06); x.fillRect(s / 2, 0, s * 0.06, s / 2); x.fillRect(0, s / 2, s * 0.06, s / 2); },
  waves: (x, s) => { x.lineWidth = s * 0.12; x.strokeStyle = x.fillStyle; x.beginPath(); x.moveTo(0, s / 2); x.bezierCurveTo(s / 4, s * 0.1, s / 4, s * 0.1, s / 2, s / 2); x.bezierCurveTo(s * 0.75, s * 0.9, s * 0.75, s * 0.9, s, s / 2); x.stroke(); },
  triangles: (x, s) => { x.beginPath(); x.moveTo(s / 2, s * 0.1); x.lineTo(s * 0.9, s * 0.9); x.lineTo(s * 0.1, s * 0.9); x.closePath(); x.fill(); },
  hexagons: (x, s) => { x.lineWidth = s * 0.08; x.strokeStyle = x.fillStyle; x.beginPath(); for (let i = 0; i < 6; i++) { const a = (Math.PI / 3) * i; x.lineTo(s / 2 + s * 0.4 * Math.cos(a), s / 2 + s * 0.4 * Math.sin(a)); } x.closePath(); x.stroke(); },
};
export const PATTERN_NAMES = Object.keys(PATTERNS);
export const TEXTURE_NAMES = ['noise', 'wood', 'marble', 'clouds'];

function patternFill(ctx: Ctx, f: Extract<DFill, { kind: 'pattern' }>, env: RenderEnv) {
  const s = 64;
  let tile: CanvasImageSource | null = null;
  if (f.asset) tile = env.image(f.asset);
  if (!tile) {
    const key = `pt${f.preset}${css(live(env.doc, f.fg))}${css(live(env.doc, f.bg))}`;
    tile = tiles.get(key) ?? null;
    if (!tile) {
      const c = canvasOf(s, s);
      const x = c.getContext('2d') as any;
      x.fillStyle = css(live(env.doc, f.bg));
      x.fillRect(0, 0, s, s);
      x.fillStyle = css(live(env.doc, f.fg));
      (PATTERNS[f.preset] ?? PATTERNS.dots)(x, s);
      tile = c;
      tiles.set(key, tile);
    }
  }
  const p = ctx.createPattern(tile as any, 'repeat');
  if (!p) return null;
  // `scale` is the tile's size on the page (points), whatever its pixel size.
  const k = (f.scale || 10) / (f.asset ? ((tile as any).naturalWidth || (tile as any).width || s) : s);
  const a = ((f.angle ?? 0) * Math.PI) / 180;
  p.setTransform(new DOMMatrix([k * Math.cos(a), k * Math.sin(a), -k * Math.sin(a), k * Math.cos(a), 0, 0]));
  return p;
}

/** Value noise with a few octaves, mapped through the texture's colours. */
function textureFill(ctx: Ctx, f: Extract<DFill, { kind: 'texture' }>, env: RenderEnv) {
  const N = 256;
  const key = 'tx' + JSON.stringify([f.preset, f.colors.map((c) => live(env.doc, c)?.rgb), f.seed]);
  let tile = tiles.get(key);
  if (!tile) {
    const c = canvasOf(N, N);
    const x = c.getContext('2d') as any;
    const img = x.createImageData(N, N);
    const rnd = (i: number, j: number, o: number) => {
      let h = (((i % 8) + 8) % 8) * 374761393 + (((j % 8) + 8) % 8) * 668265263 + (f.seed + o) * 1442695041;
      h = (h ^ (h >>> 13)) * 1274126177;
      return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
    };
    const noise = (u: number, v: number, o: number, period: number) => {
      const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
      const sm = (t: number) => t * t * (3 - 2 * t);
      const w = (a: number, b: number) => rnd(((a % period) + period) % period, ((b % period) + period) % period, o);
      const top = w(i, j) + (w(i + 1, j) - w(i, j)) * sm(fu), bot = w(i, j + 1) + (w(i + 1, j + 1) - w(i, j + 1)) * sm(fu);
      return top + (bot - top) * sm(fv);
    };
    const cols = (f.colors.length ? f.colors : [{ rgb: '#222' }, { rgb: '#ddd' }]).map((cc) => hexRgb(tinted(live(env.doc, cc)!)));
    for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
      const u = (px / N) * 8, v = (py / N) * 8;
      let n = 0, amp = 0.5, fr = 1;
      for (let o = 0; o < 4; o++) {
        n += amp * noise(u * fr, v * fr, o, 8 * fr);
        amp /= 2;
        fr *= 2;
      }
      if (f.preset === 'wood') n = ((n * 12) % 1);
      else if (f.preset === 'marble') n = 0.5 + 0.5 * Math.sin((u + n * 4) * Math.PI);
      else if (f.preset === 'clouds') n = Math.min(1, n * 1.4);
      const t = Math.max(0, Math.min(0.9999, n)) * (cols.length - 1);
      const k = Math.floor(t), fr2 = t - k;
      const a = cols[k], b = cols[Math.min(cols.length - 1, k + 1)];
      const o = (py * N + px) * 4;
      img.data[o] = a[0] + (b[0] - a[0]) * fr2;
      img.data[o + 1] = a[1] + (b[1] - a[1]) * fr2;
      img.data[o + 2] = a[2] + (b[2] - a[2]) * fr2;
      img.data[o + 3] = 255;
    }
    x.putImageData(img, 0, 0);
    tile = c;
    tiles.set(key, tile);
  }
  const p = ctx.createPattern(tile as any, 'repeat')!;
  const k = (f.scale || 100) / N;
  p.setTransform(new DOMMatrix([k, 0, 0, k, 0, 0]));
  return p;
}

/** Mesh: the colours at the grid's corners blended smoothly over the box. */
function meshFill(ctx: Ctx, f: Extract<DFill, { kind: 'mesh' }>, box: Box, env: RenderEnv) {
  const W = 96, H = 96;
  const key = 'mesh' + JSON.stringify([f.rows, f.cols, f.colors.map((c) => live(env.doc, c)?.rgb)]);
  let tile = tiles.get(key);
  if (!tile) {
    const c = canvasOf(W, H);
    const x = c.getContext('2d') as any;
    const img = x.createImageData(W, H);
    // Rows × columns of control colours (at least 2 × 2), blended between neighbours.
    const cols = Math.max(2, f.cols), rows = Math.max(2, f.rows);
    const at = (i: number, j: number) => hexRgb(tinted(live(env.doc, f.colors[Math.min(f.colors.length - 1, j * cols + i)] ?? { rgb: '#808080' })!));
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
      const u = (px / (W - 1)) * (cols - 1), v = (py / (H - 1)) * (rows - 1);
      const i = Math.min(cols - 2, Math.floor(u)), j = Math.min(rows - 2, Math.floor(v));
      const fu = u - i, fv = v - j;
      const a = at(i, j), b = at(i + 1, j), cc = at(i, j + 1), d = at(i + 1, j + 1);
      const o = (py * W + px) * 4;
      for (let ch = 0; ch < 3; ch++) img.data[o + ch] = (a[ch] * (1 - fu) + b[ch] * fu) * (1 - fv) + (cc[ch] * (1 - fu) + d[ch] * fu) * fv;
      img.data[o + 3] = 255;
    }
    x.putImageData(img, 0, 0);
    tile = c;
    tiles.set(key, tile);
  }
  const p = ctx.createPattern(tile as any, 'no-repeat')!;
  p.setTransform(new DOMMatrix([box.w / W, 0, 0, box.h / H, box.x, box.y]));
  return p;
}

// ---------------------------------------------------------------- outlines

function strokeOutline(ctx: Ctx, path: Path2D, ol: DOutline, o: DObj, env: RenderEnv, d: string | null) {
  const det = Math.abs(o.tf[0] * o.tf[3] - o.tf[1] * o.tf[2]) || 1;
  const scaleK = ol.scale ? 1 : 1 / Math.sqrt(det);
  const t = ctx.getTransform();
  const dev = Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1;
  const width = ol.width > 0 ? ol.width * scaleK : 1 / dev;
  ctx.save();
  ctx.strokeStyle = css(live(env.doc, ol.color));
  ctx.lineWidth = width;
  ctx.lineCap = ol.cap;
  ctx.lineJoin = ol.join;
  ctx.miterLimit = ol.miter ?? 4;
  ctx.setLineDash(ol.dash?.length ? ol.dash.map((v) => v * Math.max(width, 0.5)) : []);
  if (ol.nib && ol.nib.stretch < 0.999) {
    // A flat nib: stroke in a space where the round pen becomes an ellipse at the nib's angle.
    const a = (ol.nib.angle * Math.PI) / 180;
    const T = new DOMMatrix().rotate((a * 180) / Math.PI).scale(1, Math.max(0.05, ol.nib.stretch));
    const p2 = new Path2D();
    p2.addPath(path, T.inverse());
    ctx.transform(T.a, T.b, T.c, T.d, T.e, T.f);
    ctx.stroke(p2);
  } else ctx.stroke(path);
  ctx.restore();
  if ((ol.start || ol.end) && d) arrowheads(ctx, d, ol, width, env);
}

function arrowheads(ctx: Ctx, d: string, ol: DOutline, width: number, env: RenderEnv) {
  const segs = parsePath(d);
  if (segs.length < 2 || segs.some((s) => s.c === 'Z')) return;
  const pts: [number, number][] = [];
  for (const s of segs) {
    if (s.c === 'C') pts.push([s.x1, s.y1], [s.x2, s.y2], [s.x, s.y]);
    else if (s.c !== 'Z') pts.push([s.x, s.y]);
  }
  const end = (tip: [number, number], from: [number, number], name: string) => {
    const a = ARROWS[name];
    if (!a) return;
    const ang = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
    ctx.save();
    ctx.translate(tip[0], tip[1]);
    ctx.rotate(ang);
    ctx.scale(Math.max(width, 0.5), Math.max(width, 0.5));
    const p = path2d(a.d);
    if (a.fill) {
      ctx.fillStyle = css(live(env.doc, ol.color));
      ctx.fill(p);
    } else {
      ctx.strokeStyle = css(live(env.doc, ol.color));
      ctx.lineWidth = 1;
      ctx.stroke(p);
    }
    ctx.restore();
  };
  const firstDifferent = (list: [number, number][]) => list.find((p) => Math.hypot(p[0] - list[0][0], p[1] - list[0][1]) > 1e-6) ?? list[1];
  if (ol.start) end(pts[0], firstDifferent(pts), ol.start);
  if (ol.end) {
    const rev = [...pts].reverse();
    end(rev[0], firstDifferent(rev), ol.end);
  }
}

// ---------------------------------------------------------------- objects

/** Draws a list of objects (bottom first) under the context's current transform. */
export function drawObjects(ctx: Ctx, list: DObj[], env: RenderEnv) {
  for (const o of list) drawObj(ctx, o, env);
}

/** Draws one object with its look, transparency, blend mode and shadow. */
export function drawObj(ctx: Ctx, o: DObj, env: RenderEnv) {
  if (o.hidden || env.skip?.has(o.id)) return;
  const tr = transparencyOf(o, env);
  const blend = o.blend && o.blend !== 'normal' ? o.blend : null;
  const shadow = o.shadow && env.view !== 'wireframe' ? o.shadow : null;
  if ((tr && tr.kind === 'fountain') || shadow) {
    const b = pageBoxDevice(ctx, o, env);
    if (!b) return;
    if (colorTable.on && tr?.kind !== 'fountain') {
      // Exports: the shadow as a picture under the object, which stays vector.
      if (shadow && shadow.kind !== 'inner') layered(ctx, b, (lc) => dropShadow(ctx, lc, o, env, shadow));
      ctx.save();
      if (tr?.kind === 'uniform') ctx.globalAlpha *= Math.max(0, Math.min(1, tr.opacity));
      if (blend) ctx.globalCompositeOperation = blend as GlobalCompositeOperation;
      drawPlain(ctx, o, env);
      ctx.restore();
      if (shadow?.kind === 'inner') layered(ctx, b, (lc) => innerShadow(lc, o, env, shadow), tr?.kind === 'uniform' ? tr.opacity : 1, blend);
      return;
    }
    // Through a layer of its own: the fountain mask, the shadow of the whole object.
    layered(ctx, b, (lc) => {
      if (shadow && shadow.kind !== 'inner') dropShadow(ctx, lc, o, env, shadow);
      drawPlain(lc, o, env);
      if (shadow?.kind === 'inner') innerShadow(lc, o, env, shadow);
      if (tr?.kind === 'fountain') fountainMask(lc, o, env, tr);
    }, tr?.kind === 'uniform' ? tr.opacity : 1, blend);
    return;
  }
  ctx.save();
  if (tr?.kind === 'uniform') ctx.globalAlpha *= Math.max(0, Math.min(1, tr.opacity));
  if (blend) ctx.globalCompositeOperation = blend as GlobalCompositeOperation;
  drawPlain(ctx, o, env);
  ctx.restore();
}

/** A drop or block shadow of the whole object, drawn into a layer. */
function dropShadow(ctx: Ctx, lc: Ctx, o: DObj, env: RenderEnv, shadow: NonNullable<DObj['shadow']>) {
  const t = ctx.getTransform();
  const k = Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1;
  if (shadow.kind === 'block') {
    const steps = Math.max(1, Math.ceil(Math.hypot(shadow.dx, shadow.dy) * k));
    for (let i = steps; i >= 1; i--) {
      lc.save();
      lc.translate((shadow.dx * i) / steps, (shadow.dy * i) / steps);
      silhouette(lc, o, env, css(live(env.doc, shadow.color), shadow.opacity));
      lc.restore();
    }
    return;
  }
  lc.save();
  lc.shadowColor = css(live(env.doc, shadow.color), shadow.opacity);
  lc.shadowBlur = shadow.blur * k;
  lc.shadowOffsetX = (shadow.dx * t.a + shadow.dy * t.c);
  lc.shadowOffsetY = (shadow.dx * t.b + shadow.dy * t.d);
  // The shadow alone, from a copy drawn far outside the layer.
  lc.translate(1e5 / k, 0);
  lc.shadowOffsetX -= 1e5;
  silhouette(lc, o, env, '#000');
  lc.restore();
}

function transparencyOf(o: DObj, env: RenderEnv): DTransparency | null {
  if (o.transparency) return o.transparency;
  const st = o.style ? env.doc.objStyles.find((s) => s.id === o.style) : null;
  return st?.transparency ?? null;
}

/** The fill and outline an object shows (its own, else its object style's). */
export function lookOf(o: DObj, env: RenderEnv): { fill?: DFill; outline?: DOutline | null } {
  const st = o.style ? env.doc.objStyles.find((s) => s.id === o.style) : null;
  return { fill: o.fill ?? st?.fill, outline: o.outline !== undefined ? o.outline : st?.outline };
}

/** The object in one flat colour (shadows). */
function silhouette(ctx: Ctx, o: DObj, env: RenderEnv, color: string) {
  ctx.save();
  ctx.transform(...(o.tf as [number, number, number, number, number, number]));
  if (o.type === 'group' || o.type === 'clip' || o.type === 'effect') {
    const kids = o.type === 'group' ? o.children : o.type === 'clip' ? [o.container] : o.sources;
    for (const k of kids) silhouette(ctx, k, env, color);
  } else if (o.type === 'image') {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, o.w, o.h);
  } else {
    const p = objPath(o, env);
    if (p) {
      ctx.fillStyle = color;
      ctx.fill(p, 'nonzero');
      const ol = lookOf(o, env).outline;
      if (ol && ol.width > 0) {
        ctx.strokeStyle = color;
        ctx.lineWidth = ol.width;
        ctx.stroke(p);
      }
    }
  }
  ctx.restore();
}

function innerShadow(ctx: Ctx, o: DObj, env: RenderEnv, s: NonNullable<DObj['shadow']>) {
  const p = objPath(o, env);
  if (!p) return;
  const t = ctx.getTransform();
  const k = Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1;
  ctx.save();
  ctx.transform(...(o.tf as [number, number, number, number, number, number]));
  ctx.clip(p);
  ctx.shadowColor = css(live(env.doc, s.color), s.opacity);
  ctx.shadowBlur = s.blur * k;
  ctx.shadowOffsetX = s.dx * k;
  ctx.shadowOffsetY = s.dy * k;
  const b = localBox(o, env);
  const frame = new Path2D();
  frame.rect(b.x - 1000, b.y - 1000, b.w + 2000, b.h + 2000);
  frame.addPath(p);
  ctx.fillStyle = '#000';
  ctx.fill(frame, 'evenodd');
  ctx.restore();
}

function fountainMask(ctx: Ctx, o: DObj, env: RenderEnv, tr: Extract<DTransparency, { kind: 'fountain' }>) {
  const b = localBox(o, env);
  ctx.save();
  ctx.transform(...(o.tf as [number, number, number, number, number, number]));
  const x1 = b.x + tr.x1 * b.w, y1 = b.y + tr.y1 * b.h, x2 = b.x + tr.x2 * b.w, y2 = b.y + tr.y2 * b.h;
  const g = tr.type === 'linear' ? ctx.createLinearGradient(x1, y1, x2, y2) : ctx.createRadialGradient(x1, y1, 0, x1, y1, Math.max(0.01, Math.hypot(x2 - x1, y2 - y1)));
  g.addColorStop(0, `rgba(0,0,0,${Math.max(0, Math.min(1, tr.from))})`);
  g.addColorStop(1, `rgba(0,0,0,${Math.max(0, Math.min(1, tr.to))})`);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = g;
  ctx.fillRect(b.x - 1e4, b.y - 1e4, b.w + 2e4, b.h + 2e4);
  ctx.restore();
}

/** The device-pixel box of an object (for layers), clipped to the canvas. */
function pageBoxDevice(ctx: Ctx, o: DObj, env: RenderEnv): Box | null {
  const pb = pageBox(o, env);
  const s = o.shadow;
  const pad = s ? Math.abs(s.dx) + Math.abs(s.dy) + s.blur * 2 : 0;
  const t = ctx.getTransform();
  const corners = [[pb.x - pad, pb.y - pad], [pb.x + pb.w + pad, pb.y - pad], [pb.x + pb.w + pad, pb.y + pb.h + pad], [pb.x - pad, pb.y + pb.h + pad]].map(([x, y]) => [t.a * x + t.c * y + t.e, t.b * x + t.d * y + t.f]);
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0])) - 4)), y0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1])) - 4));
  const x1 = Math.min(cw, Math.ceil(Math.max(...corners.map((c) => c[0])) + 4)), y1 = Math.min(ch, Math.ceil(Math.max(...corners.map((c) => c[1])) + 4));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Draws into an offscreen layer covering a device box, then onto the context. */
export function layered(ctx: Ctx, b: Box, draw: (lc: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D) => void, alpha = 1, blend: string | null = null) {
  const c = canvasOf(b.w, b.h);
  const lc = c.getContext('2d') as CanvasRenderingContext2D;
  const t = ctx.getTransform();
  lc.setTransform(t.a, t.b, t.c, t.d, t.e - b.x, t.f - b.y);
  suspend(() => draw(lc));
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha *= alpha;
  if (blend) ctx.globalCompositeOperation = blend as GlobalCompositeOperation;
  ctx.drawImage(c as any, b.x, b.y);
  ctx.restore();
}

/** The object itself: its fill, outline and contents (no transparency or shadow). */
function drawPlain(ctx: Ctx, o: DObj, env: RenderEnv) {
  ctx.save();
  ctx.transform(...(o.tf as [number, number, number, number, number, number]));
  const wire = env.view === 'wireframe';
  switch (o.type) {
    case 'group':
      drawObjects(ctx, o.children, env);
      break;
    case 'clip': {
      const p = objPath(o.container, env);
      // The container's fill behind, the contents clipped to it, the container's outline on top.
      ctx.save();
      ctx.transform(...(o.container.tf as [number, number, number, number, number, number]));
      if (p && !wire) paintShape(ctx, o.container, env, p, false);
      ctx.restore();
      if (p && env.editClip === o.id) {
        ctx.save();
        ctx.globalAlpha *= 0.35;
        drawObjects(ctx, o.contents, env);
        ctx.restore();
      }
      if (p) {
        ctx.save();
        ctx.transform(...(o.container.tf as [number, number, number, number, number, number]));
        ctx.clip(p);
        ctx.transform(...(inv(o.container.tf) as [number, number, number, number, number, number]));
        drawObjects(ctx, o.contents, env);
        ctx.restore();
        ctx.save();
        ctx.transform(...(o.container.tf as [number, number, number, number, number, number]));
        const ol = lookOf(o.container, env).outline;
        if (ol || wire) strokeOutline(ctx, p, ol ?? wireOutline, o.container, env, shapeD(o.container));
        ctx.restore();
      }
      break;
    }
    case 'effect': {
      const gen = effectObjects(o);
      drawObjects(ctx, gen.behind, env);
      if (!gen.hideSources) drawObjects(ctx, o.sources, env);
      drawObjects(ctx, gen.front, env);
      break;
    }
    case 'image':
      drawImage(ctx, o, env);
      break;
    case 'table':
      drawTable(ctx, o, env);
      break;
    case 'dimension':
      drawDimension(ctx, o, env);
      break;
    case 'text': {
      const lay = textLayout(o, env);
      drawText(ctx, o, lay, env);
      break;
    }
    case 'barcode': {
      const bc = barcodeD(o.format, merge1(o.value, env), o.w, o.text ? o.h * 0.82 : o.h, o.ecc);
      const p = path2d(bc.d);
      const fill = lookOf(o, env).fill;
      ctx.fillStyle = wire ? 'rgba(0,0,0,0)' : (fill && fillStyle(ctx, fill, { x: 0, y: 0, w: o.w, h: o.h }, env)) || '#000';
      ctx.fill(p);
      if (o.text && bc.caption) {
        const lay = layoutText(env.fonts, env.doc, { ...(o as any), type: 'text', mode: 'artistic', paras: [{ runs: [{ text: bc.caption, props: { size: o.h * 0.13, font: 'Noto Sans' } }], props: { align: 'center' } }] } as DText);
        ctx.save();
        ctx.translate(o.w / 2, o.h * 0.97);
        ctx.fillStyle = typeof ctx.fillStyle === 'string' ? ctx.fillStyle : '#000';
        ctx.fill(textPath(lay, env.fonts));
        ctx.restore();
      }
      if (wire) {
        ctx.strokeStyle = '#4493f8';
        ctx.lineWidth = 1 / devScale(ctx);
        ctx.stroke(p);
      }
      break;
    }
    default: {
      const p = objPath(o, env);
      if (p) paintShape(ctx, o, env, p, true);
    }
  }
  ctx.restore();
}

const wireOutline: DOutline = { width: 0, color: { rgb: '#4493f8' }, cap: 'butt', join: 'miter' };
const devScale = (ctx: Ctx) => {
  const t = ctx.getTransform();
  return Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1;
};

/** A shape's fill and outline (local coordinates). */
function paintShape(ctx: Ctx, o: DObj, env: RenderEnv, p: Path2D, withOutline: boolean) {
  const d = shapeD(o);
  if (env.view === 'wireframe') {
    strokeOutline(ctx, p, wireOutline, o, env, null);
    return;
  }
  const { fill, outline } = lookOf(o, env);
  const rule: CanvasFillRule = o.type === 'path' && (o as any).evenodd ? 'evenodd' : 'nonzero';
  if (withOutline && outline?.behind) strokeOutline(ctx, p, outline, o, env, d);
  if (fill && fill.kind !== 'none') {
    const st = fillStyle(ctx, fill, localBox(o, env), env);
    if (st) {
      ctx.fillStyle = env.view === 'draft' && fill.kind !== 'solid' ? css(fallbackColor(fill)) : st;
      ctx.fill(p, rule);
    }
  }
  if (withOutline && outline && !outline.behind) strokeOutline(ctx, p, outline, o, env, d);
}

function fallbackColor(f: DFill): DColor {
  if (f.kind === 'fountain') return f.stops[0]?.color ?? { rgb: '#888' };
  if (f.kind === 'pattern') return f.fg;
  if (f.kind === 'texture' || f.kind === 'mesh') return f.colors[0] ?? { rgb: '#888' };
  return { rgb: '#888' };
}

function drawImage(ctx: Ctx, o: DImage, env: RenderEnv) {
  const rec = env.record && o.field ? env.record[o.field] : null;
  const assetId = rec ? env.doc && (findAssetByName(rec) ?? o.asset) : o.asset;
  const img = env.view === 'wireframe' ? null : env.image(assetId);
  if (img) {
    ctx.save();
    const a = o.adjust;
    if (a) {
      const parts: string[] = [];
      if (a.brightness !== undefined) parts.push(`brightness(${1 + a.brightness / 100})`);
      if (a.contrast !== undefined) parts.push(`contrast(${1 + a.contrast / 100})`);
      if (a.saturation !== undefined) parts.push(`saturate(${1 + a.saturation / 100})`);
      if (a.hue) parts.push(`hue-rotate(${a.hue}deg)`);
      if (a.gray) parts.push('grayscale(1)');
      if (a.invert) parts.push('invert(1)');
      if (a.blur) parts.push(`blur(${a.blur * devScale(ctx)}px)`);
      if (parts.length) ctx.filter = parts.join(' ');
    }
    const iw = (img as any).naturalWidth ?? (img as any).width, ih = (img as any).naturalHeight ?? (img as any).height;
    const [cx, cy, cw, ch] = o.crop ?? [0, 0, 1, 1];
    ctx.drawImage(img, cx * iw, cy * ih, cw * iw, ch * ih, 0, 0, o.w, o.h);
    ctx.restore();
  } else {
    ctx.save();
    ctx.fillStyle = env.view === 'wireframe' ? 'rgba(0,0,0,0)' : '#30363d';
    ctx.fillRect(0, 0, o.w, o.h);
    ctx.strokeStyle = '#8b949e';
    ctx.lineWidth = 1 / devScale(ctx);
    ctx.strokeRect(0, 0, o.w, o.h);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(o.w, o.h);
    ctx.moveTo(o.w, 0);
    ctx.lineTo(0, o.h);
    ctx.stroke();
    ctx.restore();
  }
  const ol = lookOf(o, env).outline;
  if (ol) {
    const p = new Path2D();
    p.rect(0, 0, o.w, o.h);
    strokeOutline(ctx, p, ol, o, env, null);
  }
}

let assetNames: ((name: string) => string | null) | null = null;
/** How data merge finds a picture by its file name (set by Studio and exports). */
export function setAssetNames(f: (name: string) => string | null) {
  assetNames = f;
}
const findAssetByName = (name: string) => assetNames?.(name) ?? null;

function drawText(ctx: Ctx, o: DText, lay: TextLayout, env: RenderEnv) {
  const wire = env.view === 'wireframe';
  const { fill, outline } = lookOf(o, env);
  // Runs with their own colours are drawn per glyph; the rest takes the object's fill (any kind).
  const plain = new Path2D();
  const byColor = new Map<string, Path2D>();
  for (const g of lay.glyphs) {
    const d = glyphPath(env.fonts, g);
    if (!d) continue;
    const m = new DOMMatrix(glyphMatrix(g));
    const color = g.props.color ? css(live(env.doc, g.props.color)) : null;
    if (color && !wire) {
      let p = byColor.get(color);
      if (!p) byColor.set(color, (p = new Path2D()));
      p.addPath(path2d(d), m);
    } else plain.addPath(path2d(d), m);
  }
  if (wire) {
    strokeOutline(ctx, plain, wireOutline, o, env, null);
    return;
  }
  if (outline?.behind) strokeOutline(ctx, plain, outline, o, env, null);
  if (fill && fill.kind !== 'none') {
    const st = fillStyle(ctx, fill, localBox(o, env), env);
    if (st) {
      ctx.fillStyle = st;
      ctx.fill(plain);
    }
  }
  for (const [color, p] of byColor) {
    ctx.fillStyle = color;
    ctx.fill(p);
  }
  if (outline && !outline.behind) {
    strokeOutline(ctx, plain, outline, o, env, null);
    for (const p of byColor.values()) strokeOutline(ctx, p, outline, o, env, null);
  }
  // Underlines and strike-throughs, run by run along each line.
  for (const l of lay.lines) {
    for (const g of l.glyphs) {
      if (!g.props.underline && !g.props.strike) continue;
      const color = g.props.color ? css(live(env.doc, g.props.color)) : fill?.kind === 'solid' ? css(live(env.doc, fill.color)) : '#000';
      ctx.fillStyle = color;
      const th = g.size * 0.06;
      if (g.props.underline) ctx.fillRect(g.x - g.dx, g.y + g.size * 0.12, g.adv, th);
      if (g.props.strike) ctx.fillRect(g.x - g.dx, g.y - g.size * 0.28, g.adv, th);
    }
  }
}

function drawTable(ctx: Ctx, o: Extract<DObj, { type: 'table' }>, env: RenderEnv) {
  let y = 0;
  o.rows.forEach((rh, r) => {
    let x = 0;
    o.cols.forEach((cw, c) => {
      const cell = o.cells[r]?.[c];
      if (cell && cell.span?.[0] === 0) {
        x += cw;
        return;
      }
      const w = cell?.span ? o.cols.slice(c, c + cell.span[1]).reduce((a, b) => a + b, 0) : cw;
      const h = cell?.span ? o.rows.slice(r, r + cell.span[0]).reduce((a, b) => a + b, 0) : rh;
      if (cell?.fill && cell.fill.kind !== 'none' && env.view !== 'wireframe') {
        const st = fillStyle(ctx, cell.fill, { x, y, w, h }, env);
        if (st) {
          ctx.fillStyle = st;
          ctx.fillRect(x, y, w, h);
        }
      }
      if (cell?.paras && plainText(cell.paras).trim()) {
        const t: DText = { id: `${o.id}:${r}:${c}`, type: 'text', mode: 'paragraph', paras: cell.paras, w: w - 2 * o.padding, h: h - 2 * o.padding, valign: cell.valign ?? 'top', tf: [1, 0, 0, 1, 0, 0], fill: { kind: 'solid', color: { rgb: '#000000' } } };
        const lay = textLayout(t, env);
        ctx.save();
        ctx.translate(x + o.padding, y + o.padding);
        drawText(ctx, t, lay, env);
        ctx.restore();
      }
      x += cw;
    });
    y += rh;
  });
  // The grid of borders.
  const W = o.cols.reduce((a, b) => a + b, 0), H = o.rows.reduce((a, b) => a + b, 0);
  const p = new Path2D();
  let yy = 0;
  for (const rh of [0, ...o.rows]) {
    yy += rh;
    p.moveTo(0, yy);
    p.lineTo(W, yy);
  }
  let xx = 0;
  for (const cw of [0, ...o.cols]) {
    xx += cw;
    p.moveTo(xx, 0);
    p.lineTo(xx, H);
  }
  strokeOutline(ctx, p, env.view === 'wireframe' ? wireOutline : o.border, o, env, null);
}

/** A dimension's lines and its measurement (in the document's units). */
export function dimensionParts(o: Extract<DObj, { type: 'dimension' }>, doc: DesignDoc): { d: string; label: string; at: [number, number]; angle: number } {
  const [a, b, c] = o.pts;
  const unit = o.unit ?? doc.unit;
  const scaleK = Math.sqrt(Math.abs(o.tf[0] * o.tf[3] - o.tf[1] * o.tf[2])) || 1;
  const fmt = (v: number) => `${o.prefix ?? ''}${fmtUnit(v * scaleK, unit, o.digits ?? 1)}${o.showUnit !== false ? ` ${unit}` : ''}${o.suffix ?? ''}`;
  if (o.kind === 'angular' && c) {
    const a1 = Math.atan2(b[1] - a[1], b[0] - a[0]), a2 = Math.atan2(c[1] - a[1], c[0] - a[0]);
    let deg = ((a2 - a1) * 180) / Math.PI;
    while (deg < 0) deg += 360;
    const r = Math.min(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - a[0], c[1] - a[1])) * 0.6;
    const mid = a1 + ((deg / 2) * Math.PI) / 180;
    const d = `M${a[0]} ${a[1]}L${b[0]} ${b[1]}M${a[0]} ${a[1]}L${c[0]} ${c[1]}M${a[0] + r * Math.cos(a1)} ${a[1] + r * Math.sin(a1)}A${r} ${r} 0 ${deg > 180 ? 1 : 0} 1 ${a[0] + r * Math.cos(a2)} ${a[1] + r * Math.sin(a2)}`;
    return { d, label: `${(+deg.toFixed(o.digits ?? 1))}°`, at: [a[0] + (r + 8) * Math.cos(mid), a[1] + (r + 8) * Math.sin(mid)], angle: 0 };
  }
  if (o.kind === 'callout') return { d: `M${a[0]} ${a[1]}L${b[0]} ${b[1]}H${(c ?? b)[0]}`, label: o.prefix ?? '', at: [(c ?? b)[0], b[1] - 3], angle: 0 };
  // Linear: the measured points a and b, the line through c (offset).
  let p1: [number, number], p2: [number, number], len: number;
  const off = c ?? [b[0], b[1] - 20];
  if (o.kind === 'horizontal') {
    p1 = [a[0], off[1]];
    p2 = [b[0], off[1]];
    len = Math.abs(b[0] - a[0]);
  } else if (o.kind === 'vertical') {
    p1 = [off[0], a[1]];
    p2 = [off[0], b[1]];
    len = Math.abs(b[1] - a[1]);
  } else {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    const nx = -dy / L, ny = dx / L;
    const dist = (off[0] - a[0]) * nx + (off[1] - a[1]) * ny;
    p1 = [a[0] + nx * dist, a[1] + ny * dist];
    p2 = [b[0] + nx * dist, b[1] + ny * dist];
    len = L;
  }
  const d = `M${a[0]} ${a[1]}L${p1[0]} ${p1[1]}M${b[0]} ${b[1]}L${p2[0]} ${p2[1]}M${p1[0]} ${p1[1]}L${p2[0]} ${p2[1]}`;
  const angle = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]);
  return { d, label: fmt(len), at: [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2], angle: Math.abs(angle) > Math.PI / 2 ? angle + Math.PI : angle };
}

function drawDimension(ctx: Ctx, o: Extract<DObj, { type: 'dimension' }>, env: RenderEnv) {
  const parts = dimensionParts(o, env.doc);
  const ol: DOutline = { ...(lookOf(o, env).outline ?? { width: 0.5, color: { rgb: '#000000' }, cap: 'butt', join: 'miter' }) };
  const p = path2d(parts.d);
  strokeOutline(ctx, p, env.view === 'wireframe' ? wireOutline : ol, o, env, null);
  if (o.kind !== 'angular' && o.kind !== 'callout') {
    // Arrowheads at both ends of the dimension line.
    const segs = parsePath(parts.d).filter((s) => s.c !== 'Z') as { x: number; y: number }[];
    const p1 = segs[segs.length - 2], p2 = segs[segs.length - 1];
    if (p1 && p2) arrowheads(ctx, `M${p1.x} ${p1.y}L${p2.x} ${p2.y}`, { ...ol, start: 'triangle', end: 'triangle' }, Math.max(ol.width, 0.5), env);
  }
  const t: DText = { id: `${o.id}:label`, type: 'text', mode: 'artistic', paras: [{ runs: [{ text: parts.label, props: { size: o.size ?? 9 } }], props: { align: 'center' } }], tf: [1, 0, 0, 1, 0, 0], fill: lookOf(o, env).fill ?? { kind: 'solid', color: { rgb: '#000000' } } };
  const lay = layoutText(env.fonts, env.doc, t);
  ctx.save();
  ctx.translate(parts.at[0], parts.at[1]);
  ctx.rotate(parts.angle);
  ctx.translate(0, -2);
  drawText(ctx, t, lay, env);
  ctx.restore();
}

// ---------------------------------------------------------------- pages

/** The page: its background, then the master page's layers and its own (as the layers' order says). */
export function drawPage(ctx: Ctx, env: RenderEnv, opts: { background?: boolean } = {}) {
  const page = env.page;
  if (opts.background !== false) {
    ctx.save();
    ctx.fillStyle = page.background ? css(live(env.doc, page.background)) : '#ffffff';
    ctx.fillRect(0, 0, page.w, page.h);
    ctx.restore();
  }
  const master = page.master ? env.doc.masters.find((m) => m.id === page.master) : null;
  const layers = [...(master?.layers ?? []), ...page.layers];
  for (const l of layers) {
    if (!l.visible || (env.print && !l.printable)) continue;
    drawObjects(ctx, l.objects, env);
  }
}

/** Is the point (page coordinates) on the object (its fill, or near its outline)? */
export function hitTest(ctx: Ctx, o: DObj, env: RenderEnv, x: number, y: number, tol: number, parent: Mat = IDT): boolean {
  const m = mul(parent, o.tf);
  if (o.type === 'group') return o.children.some((k) => hitTest(ctx, k, env, x, y, tol, m));
  if (o.type === 'clip') return hitTest(ctx, o.container, env, x, y, tol, m);
  if (o.type === 'effect') return o.sources.some((k) => hitTest(ctx, k, env, x, y, tol, m)) || [...effectObjects(o).behind, ...effectObjects(o).front].some((k) => hitTest(ctx, k, env, x, y, tol, m));
  const [lx, ly] = ap(inv(m), x, y);
  const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
  if (o.type === 'text' || o.type === 'image' || o.type === 'table' || o.type === 'barcode' || o.type === 'dimension') {
    const b = localBox(o, env);
    const t = tol / k;
    return lx >= b.x - t && lx <= b.x + b.w + t && ly >= b.y - t && ly <= b.y + b.h + t;
  }
  const p = objPath(o, env);
  if (!p) return false;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const filled = lookOf(o, env).fill;
  let hit = !!filled && filled.kind !== 'none' && ctx.isPointInPath(p, lx, ly);
  if (!hit) {
    const ol = lookOf(o, env).outline;
    ctx.lineWidth = Math.max((ol?.width ?? 0) / k, (2 * tol) / k);
    hit = ctx.isPointInStroke(p, lx, ly);
  }
  ctx.restore();
  return hit;
}
