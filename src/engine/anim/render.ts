// Drawing vector animations with the canvas 2D API: shapes with solid, gradient and picture
// paints, text, pictures, nested symbols with colour effects, blend modes and filters, and masks.
// Also hit-testing and bounds, which follow exactly the same tree.

import type { AnimElement, AnimLayer, AnimTimeline, Animation, ColorTransform, Paint, VPath } from '../../shared/model';
import { BoxBuilder, IDENTITY, apply, invert, mul, parsePath, parseColor, segBounds, type Box, type M } from './geom';
import { animCamera, evalLayer, frameCount, graphicFrame, symbolOf, type Item } from './timeline';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface RenderEnv {
  /** A loaded picture (null while it loads: the caller redraws later). */
  image(asset: string): CanvasImageSource | null;
  /** Exhibit variables for dynamic text. */
  vars?(): Record<string, unknown>;
  /** Text placeholders ({score} …). */
  text?(s: string): string;
  /** Frame a movie clip instance shows (the player keeps one playhead per clip). */
  clipFrame?(path: string, el: Extract<AnimElement, { kind: 'instance' }>, offset: number, total: number): number;
  /** Button state at a path: 0 up, 1 over, 2 down. */
  buttonState?(path: string): number;
  /** Editor: hidden layers, outline colours, guide layers shown. */
  hidden?(layer: AnimLayer): boolean;
  outline?(layer: AnimLayer): string | null;
  showGuides?: boolean;
  /** Runtime changes to named elements (scripts): x, y, alpha, visible, text … */
  override?(path: string): Record<string, unknown> | undefined;
  /** Editor: elements left out (the symbol being edited in place, drawn on its own). */
  skip?(path: string): boolean;
  /** Undoes the camera for layers attached to it (set while a camera draws the main timeline). */
  camInv?: M;
}

// ---------------------------------------------------------------- caches

const paths = new Map<string, Path2D>();
export function path2d(d: string): Path2D {
  let p = paths.get(d);
  if (!p) {
    try {
      p = new Path2D(d);
    } catch {
      p = new Path2D();
    }
    if (paths.size > 4000) paths.clear();
    paths.set(d, p);
  }
  return p;
}

const pool: (HTMLCanvasElement | OffscreenCanvas)[] = [];
/** Scratch canvas number `i` at a size (reused from frame to frame). */
export function scratch(i: number, w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  let c = pool[i];
  if (!c) {
    c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : document.createElement('canvas');
    pool[i] = c;
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

let measureCtx: Ctx | null = null;
function measurer(): Ctx {
  if (!measureCtx) measureCtx = (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(4, 4) : document.createElement('canvas')).getContext('2d') as Ctx;
  return measureCtx;
}

export const filterSupported = (() => {
  try {
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : typeof document !== 'undefined' ? document.createElement('canvas') : null;
    const x = c?.getContext('2d') as any;
    return !!x && typeof x.filter === 'string';
  } catch {
    return false;
  }
})();

// ---------------------------------------------------------------- paints

const GRAD = 819.2;

/** Periods drawn on each side of a repeated or mirrored gradient. */
const SPREAD_PERIODS = 12;

function toLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function toSrgb(v: number): number {
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, c)) * 255);
}

/** Stops with in-between colours worked out in linear light (canvas blends in sRGB). */
function linearStops(stops: [number, string][]): [number, string][] {
  const out: [number, string][] = [];
  for (let i = 0; i < stops.length; i++) {
    out.push(stops[i]);
    const next = stops[i + 1];
    if (!next || next[0] <= stops[i][0]) continue;
    const a = parseColor(stops[i][1]), b = parseColor(next[1]);
    for (let k = 1; k < 8; k++) {
      const t = k / 8;
      const ch = (j: number) => toSrgb(toLinear(a[j]) + (toLinear(b[j]) - toLinear(a[j])) * t);
      const al = a[3] + (b[3] - a[3]) * t;
      out.push([stops[i][0] + (next[0] - stops[i][0]) * t, `rgba(${ch(0)},${ch(1)},${ch(2)},${al.toFixed(3)})`]);
    }
  }
  return out;
}

function gradient(ctx: Ctx, p: Extract<Paint, { type: 'linear' | 'radial' }>, unit: boolean): CanvasGradient {
  let g: CanvasGradient;
  const spread = p.spread === 'reflect' || p.spread === 'repeat' ? p.spread : null;
  // Repeated and mirrored gradients: many periods in one canvas gradient.
  const k = spread ? SPREAD_PERIODS : 0;
  if (unit) {
    g = p.type === 'linear'
      ? ctx.createLinearGradient(-GRAD * (2 * k + 1), 0, GRAD * (2 * k + 1), 0)
      : ctx.createRadialGradient((p.focal ?? 0) * GRAD, 0, 0, 0, 0, GRAD * (k + 1));
  } else if (p.type === 'linear') {
    const dx = p.x2 - p.x1, dy = p.y2 - p.y1;
    g = ctx.createLinearGradient(p.x1 - dx * k, p.y1 - dy * k, p.x2 + dx * k, p.y2 + dy * k);
  } else {
    const r = Math.max(0.01, p.r ?? Math.hypot(p.x2 - p.x1, p.y2 - p.y1));
    g = ctx.createRadialGradient(p.x1, p.y1, 0, p.x1, p.y1, r * (k + 1));
  }
  const base = p.linearRgb ? linearStops(p.stops) : p.stops;
  const add = (o: number, c: string) => {
    try {
      g.addColorStop(Math.max(0, Math.min(1, o)), c);
    } catch {
      /* bad colour: skip the stop */
    }
  };
  if (!spread) {
    for (const [o, c] of base) add(o, c);
    return g;
  }
  const periods = p.type === 'linear' ? 2 * k + 1 : k + 1;
  const first = p.type === 'linear' ? -k : 0;
  for (let j = 0; j < periods; j++) {
    const mirrored = spread === 'reflect' && (first + j) % 2 !== 0;
    const list = mirrored ? [...base].reverse().map(([o, c]) => [1 - o, c] as [number, string]) : base;
    for (const [o, c] of list) add((j + Math.max(0, Math.min(1, o))) / periods, c);
  }
  return g;
}

/** Fills or strokes a path with any paint. */
export function paintPath(ctx: Ctx, path: Path2D, paint: Paint, env: RenderEnv, stroke: boolean, rule: CanvasFillRule) {
  if (typeof paint === 'string') {
    if (stroke) {
      ctx.strokeStyle = paint;
      ctx.stroke(path);
    } else {
      ctx.fillStyle = paint;
      ctx.fill(path, rule);
    }
    return;
  }
  if (paint.type === 'bitmap') {
    const img = env.image(paint.asset);
    if (!img) return;
    const pat = ctx.createPattern(img, paint.repeat ? 'repeat' : 'no-repeat');
    if (!pat) return;
    try {
      pat.setTransform(new DOMMatrix(paint.matrix));
    } catch {
      /* old engines: unscaled */
    }
    const smooth = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = paint.smooth !== false;
    if (stroke) {
      ctx.strokeStyle = pat;
      ctx.stroke(path);
    } else {
      ctx.fillStyle = pat;
      ctx.fill(path, rule);
    }
    ctx.imageSmoothingEnabled = smooth;
    return;
  }
  if (!paint.matrix) {
    const g = gradient(ctx, paint, false);
    if (stroke) {
      ctx.strokeStyle = g;
      ctx.stroke(path);
    } else {
      ctx.fillStyle = g;
      ctx.fill(path, rule);
    }
    return;
  }
  // Gradient placed by a matrix: draw in gradient space with the path brought back into it.
  const m = paint.matrix;
  if (Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-9) return;
  const inv = invert(m);
  const p = new Path2D();
  p.addPath(path, new DOMMatrix(inv));
  ctx.save();
  ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
  const g = gradient(ctx, paint, true);
  if (stroke) {
    // Keep the stroke width as it was before the gradient's matrix.
    const s = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    ctx.lineWidth = ctx.lineWidth / (s || 1);
    ctx.strokeStyle = g;
    ctx.stroke(p);
  } else {
    ctx.fillStyle = g;
    ctx.fill(p, rule);
  }
  ctx.restore();
}

export function scaleOf(ctx: Ctx): number {
  const t = ctx.getTransform();
  return Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1;
}

export function drawPaths(ctx: Ctx, list: VPath[], env: RenderEnv, outline: string | null = null) {
  for (const vp of list) {
    const p = path2d(vp.d);
    if (outline) {
      ctx.lineWidth = 1 / scaleOf(ctx);
      ctx.strokeStyle = outline;
      ctx.stroke(p);
      continue;
    }
    const rule: CanvasFillRule = vp.rule ?? 'nonzero';
    if (vp.fill) paintPath(ctx, p, vp.fill, env, false, rule);
    if (vp.stroke && (vp.width ?? 1) >= 0) {
      const w = vp.width ?? 1;
      // Never thinner than a pixel (width 0 is a hairline); fixed widths ignore scaling.
      const s = scaleOf(ctx);
      ctx.lineWidth = vp.fixedWidth ? Math.max(w, 1) / s : Math.max(w, 1 / s);
      ctx.lineCap = vp.cap ?? 'round';
      ctx.lineJoin = vp.join ?? 'round';
      ctx.miterLimit = 3;
      paintPath(ctx, p, vp.stroke, env, true, rule);
    }
  }
}

// ---------------------------------------------------------------- text

function textValue(el: Extract<AnimElement, { kind: 'text' }>, env: RenderEnv, path: string): string {
  const o = env.override?.(path);
  if (o && typeof o.text === 'string') return o.text;
  if (el.variable) {
    const v = env.vars?.()[el.variable];
    return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  return env.text ? env.text(el.text) : el.text;
}

export function fontOf(el: { font: string; size: number; bold?: boolean; italic?: boolean }): string {
  return `${el.italic ? 'italic ' : ''}${el.bold ? '700' : '400'} ${Math.max(1, el.size)}px "${el.font}", "Noto Sans", sans-serif`;
}

/** Lines of a text element (wrapped to its box width when it has one). */
export function textLines(el: Extract<AnimElement, { kind: 'text' }>, value: string, ctx: Ctx = measurer()): string[] {
  ctx.font = fontOf(el);
  const out: string[] = [];
  for (const para of value.split('\n')) {
    if (!(el.w > 0)) {
      out.push(para);
      continue;
    }
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const next = line + word;
      if (line && ctx.measureText(next).width > el.w && word.trim()) {
        out.push(line.trimEnd());
        line = word.trimStart();
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

/** Size of a text element's box (auto-width text measures its longest line). */
export function textBox(el: Extract<AnimElement, { kind: 'text' }>, value = el.text): { w: number; h: number } {
  const ctx = measurer();
  const lines = textLines(el, value, ctx);
  const lh = el.size * (el.lineHeight ?? 1.2);
  const w = el.w > 0 ? el.w : Math.max(1, ...lines.map((l) => ctx.measureText(l).width));
  return { w, h: Math.max(el.h || 0, lines.length * lh) };
}

export function drawText(ctx: Ctx, el: Extract<AnimElement, { kind: 'text' }>, env: RenderEnv, path: string, outline: string | null) {
  const value = textValue(el, env, path);
  const lines = textLines(el, value, ctx);
  const lh = el.size * (el.lineHeight ?? 1.2);
  const box = textBox(el, value);
  if (outline) {
    ctx.lineWidth = 1 / scaleOf(ctx);
    ctx.strokeStyle = outline;
    ctx.strokeRect(0, 0, box.w, box.h);
    return;
  }
  ctx.font = fontOf(el);
  ctx.fillStyle = el.color;
  ctx.textAlign = el.align;
  ctx.textBaseline = 'alphabetic';
  const x = el.align === 'center' ? box.w / 2 : el.align === 'right' ? box.w : 0;
  for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], x, i * lh + el.size * 0.95 + (lh - el.size) / 2);
}

// ---------------------------------------------------------------- colour effects

/** The colour transform of an instance (tint and brightness become one), or null. */
export function colorTransformOf(el: Extract<AnimElement, { kind: 'instance' }>): ColorTransform | null {
  if (el.cx) return el.cx;
  if (el.tint && el.tint[1] > 0) {
    const [r, g, b] = parseColor(el.tint[0]);
    const t = Math.max(0, Math.min(1, el.tint[1]));
    return [1 - t, 1 - t, 1 - t, r * t, g * t, b * t];
  }
  if (el.brightness) {
    const b = Math.max(-1, Math.min(1, el.brightness));
    return b > 0 ? [1 - b, 1 - b, 1 - b, 255 * b, 255 * b, 255 * b] : [1 + b, 1 + b, 1 + b, 0, 0, 0];
  }
  return null;
}

/** Applies a colour transform to what is already drawn on a scratch canvas (keeping its alpha). */
export function applyColor(c: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, cx: ColorTransform, w: number, h: number) {
  const [rm, gm, bm, ra, ga, ba] = cx;
  const equal = Math.abs(rm - gm) < 1e-3 && Math.abs(gm - bm) < 1e-3;
  if (equal && Math.abs(1 - rm) < 1e-3 && !ra && !ga && !ba) return;
  const k = 1 - rm;
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  if (equal && rm >= 0 && k > 1e-3 && Math.max(ra, ga, ba) / k <= 255.5 && Math.min(ra, ga, ba) >= 0) {
    // colour·m + add = mix(colour, add / (1 − m), 1 − m): one fill over what is drawn.
    c.globalCompositeOperation = 'source-atop';
    c.globalAlpha = k;
    c.fillStyle = `rgb(${ra / k},${ga / k},${ba / k})`;
    c.fillRect(0, 0, w, h);
    c.restore();
    return;
  }
  // General case: multiply each channel, then add, then put the original alpha back.
  const keep = scratch(90, w, h);
  const kc = keep.getContext('2d') as OffscreenCanvasRenderingContext2D;
  kc.setTransform(1, 0, 0, 1, 0, 0);
  kc.globalCompositeOperation = 'copy';
  kc.drawImage(c.canvas as CanvasImageSource, 0, 0);
  kc.globalCompositeOperation = 'source-over';
  if (rm < 1 || gm < 1 || bm < 1) {
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = `rgb(${Math.max(0, Math.min(255, rm * 255))},${Math.max(0, Math.min(255, gm * 255))},${Math.max(0, Math.min(255, bm * 255))})`;
    c.fillRect(0, 0, w, h);
  }
  if (ra > 0 || ga > 0 || ba > 0) {
    c.globalCompositeOperation = 'lighter';
    c.fillStyle = `rgb(${Math.max(0, ra)},${Math.max(0, ga)},${Math.max(0, ba)})`;
    c.fillRect(0, 0, w, h);
  }
  c.globalCompositeOperation = 'destination-in';
  c.drawImage(keep as CanvasImageSource, 0, 0);
  c.restore();
}

export const BLEND: Record<string, GlobalCompositeOperation> = {
  normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten',
  difference: 'difference', add: 'lighter', 'hard-light': 'hard-light',
};

// ---------------------------------------------------------------- drawing

export interface DrawOptions {
  /** Nesting depth (scratch canvases are per depth). */
  depth?: number;
}

/** Draws a timeline at a frame in the context's current transform. */
export function drawTimeline(ctx: Ctx, anim: Animation, tl: AnimTimeline, frame: number, env: RenderEnv, path = '', depth = 0) {
  const layers = tl.layers;
  // Units from top to bottom: single layers, or a mask with the masked layers right below it.
  const units: { mask: AnimLayer | null; layers: AnimLayer[] }[] = [];
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (l.kind === 'mask') {
      const masked: AnimLayer[] = [];
      while (i + 1 < layers.length && layers[i + 1].kind === 'masked') masked.push(layers[++i]);
      units.push({ mask: l, layers: masked });
    } else units.push({ mask: null, layers: [l] });
  }
  for (let u = units.length - 1; u >= 0; u--) {
    const unit = units[u];
    if (!unit.mask) {
      drawLayer(ctx, anim, tl, unit.layers[0], frame, env, path, depth);
      continue;
    }
    const mask = unit.mask;
    const outline = env.outline?.(mask);
    // In the editor a hidden or outlined mask layer does not mask.
    if (env.hidden?.(mask) || outline) {
      for (let i = unit.layers.length - 1; i >= 0; i--) drawLayer(ctx, anim, tl, unit.layers[i], frame, env, path, depth);
      if (outline && !env.hidden?.(mask)) drawLayer(ctx, anim, tl, mask, frame, env, path, depth);
      continue;
    }
    const w = ctx.canvas.width, h = ctx.canvas.height;
    const content = scratch(depth * 4 + 2, w, h), maskC = scratch(depth * 4 + 3, w, h);
    const cc = content.getContext('2d') as OffscreenCanvasRenderingContext2D, mc = maskC.getContext('2d') as OffscreenCanvasRenderingContext2D;
    const tf = ctx.getTransform();
    for (const c of [cc, mc]) {
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      c.clearRect(0, 0, w, h);
      c.setTransform(tf);
    }
    for (let i = unit.layers.length - 1; i >= 0; i--) drawLayer(cc, anim, tl, unit.layers[i], frame, env, path, depth + 1);
    drawLayer(mc, anim, tl, mask, frame, env, path, depth + 1, true);
    cc.setTransform(1, 0, 0, 1, 0, 0);
    cc.globalCompositeOperation = 'destination-in';
    cc.drawImage(maskC as CanvasImageSource, 0, 0);
    cc.globalCompositeOperation = 'source-over';
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(content as CanvasImageSource, 0, 0);
    ctx.restore();
  }
}

function drawLayer(ctx: Ctx, anim: Animation, tl: AnimTimeline, layer: AnimLayer, frame: number, env: RenderEnv, path: string, depth: number, asMask = false) {
  if ((layer.kind === 'guide' && !env.showGuides) || layer.kind === 'camera') return;
  if (env.hidden?.(layer)) return;
  const view = evalLayer(tl, layer, frame);
  const outline = asMask ? null : env.outline?.(layer) ?? null;
  const fixed = depth === 0 && layer.attached && env.camInv && tl === anim.timeline;
  if (fixed) {
    const m = env.camInv!;
    ctx.save();
    ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
  }
  for (const it of view.items) drawItem(ctx, anim, it, env, path, depth, outline);
  if (fixed) ctx.restore();
}

export function drawItem(ctx: Ctx, anim: Animation, it: Item, env: RenderEnv, path: string, depth: number, outline: string | null) {
  const el = it.el;
  const here = `${path}/${el.id}`;
  if (env.skip?.(here)) return;
  const o = (el as any).name ? env.override?.(here) : undefined;
  if (o && o.visible === false) return;
  const m = overridden((el as any).matrix ?? IDENTITY, o);
  switch (el.kind) {
    case 'shape':
      ctx.save();
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      drawPaths(ctx, el.paths, env, outline);
      ctx.restore();
      return;
    case 'text':
      ctx.save();
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      if (o && typeof o.alpha === 'number') ctx.globalAlpha *= o.alpha;
      drawText(ctx, el, env, here, outline);
      ctx.restore();
      return;
    case 'bitmap': {
      ctx.save();
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      if (outline) {
        ctx.lineWidth = 1 / scaleOf(ctx);
        ctx.strokeStyle = outline;
        ctx.strokeRect(0, 0, el.w, el.h);
      } else {
        const img = env.image(el.asset);
        if (img) ctx.drawImage(img, 0, 0, el.w, el.h);
      }
      ctx.restore();
      return;
    }
    case 'group':
      ctx.save();
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      for (const child of el.children) drawItem(ctx, anim, { ...it, el: child }, env, here, depth, outline);
      ctx.restore();
      return;
    case 'instance':
      drawInstance(ctx, anim, it, el, m, env, here, depth, outline, o);
  }
}

function overridden(m: M, o: Record<string, unknown> | undefined): M {
  if (!o) return m;
  let out = m;
  if (typeof o.x === 'number' || typeof o.y === 'number') out = [out[0], out[1], out[2], out[3], typeof o.x === 'number' ? o.x : out[4], typeof o.y === 'number' ? o.y : out[5]];
  if (typeof o.rotation === 'number' || typeof o.scaleX === 'number' || typeof o.scaleY === 'number') {
    const sx = typeof o.scaleX === 'number' ? o.scaleX : Math.hypot(out[0], out[1]);
    const sy = typeof o.scaleY === 'number' ? o.scaleY : Math.hypot(out[2], out[3]);
    const r = typeof o.rotation === 'number' ? (o.rotation * Math.PI) / 180 : Math.atan2(out[1], out[0]);
    out = [sx * Math.cos(r), sx * Math.sin(r), -sy * Math.sin(r), sy * Math.cos(r), out[4], out[5]];
  }
  return out;
}

/** Frame an instance shows now. */
export function instanceFrame(anim: Animation, el: Extract<AnimElement, { kind: 'instance' }>, offset: number, env: RenderEnv, path: string): number {
  const sym = symbolOf(anim, el.symbol);
  if (!sym) return 0;
  const total = frameCount(sym.timeline);
  if (sym.kind === 'button') return Math.min(env.buttonState?.(path) ?? 0, total - 1);
  if (sym.kind === 'movieclip' && env.clipFrame) return env.clipFrame(path, el, offset, total);
  return graphicFrame(el, offset, total);
}

function drawInstance(ctx: Ctx, anim: Animation, it: Item, el: Extract<AnimElement, { kind: 'instance' }>, m: M, env: RenderEnv, path: string, depth: number, outline: string | null, o: Record<string, unknown> | undefined) {
  const sym = symbolOf(anim, el.symbol);
  if (!sym || depth > 24) return;
  const frame = instanceFrame(anim, el, it.offset, env, path);
  const alpha = Math.max(0, Math.min(1, typeof o?.alpha === 'number' ? o.alpha : el.alpha ?? 1));
  if (alpha <= 0 && !outline) return;
  const cx = outline ? null : colorTransformOf(el);
  const blend = outline ? 'normal' : el.blend ?? 'normal';
  const filters = outline ? [] : el.filters ?? [];
  if (!cx && blend === 'normal' && !filters.length) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    drawTimeline(ctx, anim, sym.timeline, frame, outline ? { ...env, outline: () => outline } : env, path, depth + 1);
    ctx.restore();
    return;
  }
  // Colour effects, blend modes and filters work on the instance drawn on its own.
  const w = ctx.canvas.width, h = ctx.canvas.height;
  const off = scratch(depth * 4 + 1, w, h);
  const oc = off.getContext('2d') as OffscreenCanvasRenderingContext2D;
  oc.setTransform(1, 0, 0, 1, 0, 0);
  oc.globalCompositeOperation = 'source-over';
  oc.globalAlpha = 1;
  (oc as any).filter = 'none';
  oc.clearRect(0, 0, w, h);
  oc.setTransform(ctx.getTransform());
  oc.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
  drawTimeline(oc, anim, sym.timeline, frame, env, path, depth + 1);
  if (cx) applyColor(oc, cx, w, h);
  ctx.save();
  const s = scaleOf(ctx);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha *= alpha;
  ctx.globalCompositeOperation = BLEND[blend] ?? 'source-over';
  // Shadows and glows first, drawn on their own (the picture itself far away, its shadow in place).
  const FAR = w + 4 * Math.max(16, ...filters.map((f) => f.blur * s));
  for (const f of filters) {
    if (f.type === 'blur') continue;
    const a = f.type === 'shadow' ? (f.angle * Math.PI) / 180 : 0;
    const dist = f.type === 'shadow' ? f.distance * s : 0;
    ctx.shadowColor = f.color;
    ctx.shadowBlur = f.blur * s;
    ctx.shadowOffsetX = Math.cos(a) * dist + FAR;
    ctx.shadowOffsetY = Math.sin(a) * dist;
    for (let i = 0; i < (f.type === 'glow' ? 2 : 1); i++) ctx.drawImage(off as CanvasImageSource, -FAR, 0);
  }
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  const blur = Math.max(0, ...filters.map((f) => (f.type === 'blur' ? f.blur : 0)));
  if (blur > 0 && filterSupported) (ctx as any).filter = `blur(${(blur * s) / 2}px)`;
  ctx.drawImage(off as CanvasImageSource, 0, 0);
  ctx.restore();
}

/** Draws a whole animation's main timeline at a frame into a box of the given size. */
export function drawAnimation(ctx: Ctx, anim: Animation, frame: number, env: RenderEnv, opts: { background?: boolean; camera?: boolean } = {}) {
  if (opts.background !== false && anim.background) {
    ctx.fillStyle = anim.background;
    ctx.fillRect(0, 0, anim.width, anim.height);
  }
  // The camera (a camera layer): the stage seen panned, zoomed and turned.
  const cam = opts.camera === false ? IDENTITY : animCamera(anim, frame);
  if (cam !== IDENTITY) {
    ctx.save();
    ctx.transform(cam[0], cam[1], cam[2], cam[3], cam[4], cam[5]);
    drawTimeline(ctx, anim, anim.timeline, frame, { ...env, camInv: invert(cam) });
    ctx.restore();
    return;
  }
  drawTimeline(ctx, anim, anim.timeline, frame, env);
}

// ---------------------------------------------------------------- bounds

/** Bounds of an element (in its parent's coordinates when `m` is its matrix chain). */
export function elementBounds(anim: Animation, el: AnimElement, offset: number, m: M, env: RenderEnv = { image: () => null }, path = '', depth = 0): Box | null {
  const b = new BoxBuilder();
  const mm = mul(m, (el as any).matrix ?? IDENTITY);
  switch (el.kind) {
    case 'shape':
      for (const p of el.paths) {
        const bb = segBounds(parsePath(p.d), mm);
        if (!bb.empty && p.stroke && (p.width ?? 1) > 0) {
          const s = Math.sqrt(Math.abs(mm[0] * mm[3] - mm[1] * mm[2])) * (p.width ?? 1) / 2;
          bb.add(bb.x0 - s, bb.y0 - s);
          bb.add(bb.x1 + s, bb.y1 + s);
        }
        if (!bb.empty) b.addBox(bb.box());
      }
      break;
    case 'text': {
      const box = textBox(el, textValue(el, env, `${path}/${el.id}`));
      b.addBox({ x: 0, y: 0, w: box.w, h: box.h }, mm);
      break;
    }
    case 'bitmap':
      b.addBox({ x: 0, y: 0, w: el.w, h: el.h }, mm);
      break;
    case 'group':
      for (const c of el.children) b.addBox(elementBounds(anim, c, offset, mm, env, `${path}/${el.id}`, depth + 1));
      break;
    case 'instance': {
      const sym = symbolOf(anim, el.symbol);
      if (!sym || depth > 24) break;
      const frame = instanceFrame(anim, el, offset, env, `${path}/${el.id}`);
      b.addBox(timelineBounds(anim, sym.timeline, frame, mm, env, `${path}/${el.id}`, depth + 1));
      break;
    }
  }
  return b.box();
}

export function timelineBounds(anim: Animation, tl: AnimTimeline, frame: number, m: M = IDENTITY, env: RenderEnv = { image: () => null }, path = '', depth = 0): Box | null {
  const b = new BoxBuilder();
  for (const l of tl.layers) {
    if (l.kind === 'guide') continue;
    for (const it of evalLayer(tl, l, frame).items) b.addBox(elementBounds(anim, it.el, it.offset, m, env, path, depth));
  }
  return b.box();
}

// ---------------------------------------------------------------- hit testing

let hitCtx: Ctx | null = null;
function hitter(): Ctx {
  if (!hitCtx) hitCtx = (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(4, 4) : document.createElement('canvas')).getContext('2d') as Ctx;
  return hitCtx;
}

/** Whether a point (in the coordinates `m` maps into) touches an element; `slop` widens strokes and thin shapes. */
export function hitElement(anim: Animation, el: AnimElement, offset: number, m: M, x: number, y: number, env: RenderEnv, slop = 3, path = '', depth = 0, hitFrame = false): boolean {
  const mm = mul(m, (el as any).matrix ?? IDENTITY);
  switch (el.kind) {
    case 'shape': {
      const ctx = hitter();
      ctx.setTransform(mm[0], mm[1], mm[2], mm[3], mm[4], mm[5]);
      const s = Math.sqrt(Math.abs(mm[0] * mm[3] - mm[1] * mm[2])) || 1;
      for (const p of el.paths) {
        const pp = path2d(p.d);
        if (p.fill && ctx.isPointInPath(pp, x, y, p.rule ?? 'nonzero')) return true;
        ctx.lineWidth = Math.max(p.stroke ? p.width ?? 1 : 0, (slop * 2) / s);
        if (ctx.isPointInStroke(pp, x, y)) return true;
      }
      return false;
    }
    case 'text':
    case 'bitmap': {
      const box = el.kind === 'text' ? textBox(el, textValue(el, env, `${path}/${el.id}`)) : { w: el.w, h: el.h };
      const [lx, ly] = apply(invert(mm), x, y);
      return lx >= 0 && ly >= 0 && lx <= box.w && ly <= box.h;
    }
    case 'group':
      return el.children.some((c) => hitElement(anim, c, offset, mm, x, y, env, slop, `${path}/${el.id}`, depth + 1));
    case 'instance': {
      const sym = symbolOf(anim, el.symbol);
      if (!sym || depth > 24) return false;
      let frame = instanceFrame(anim, el, offset, env, `${path}/${el.id}`);
      // Buttons are pressed where their Hit frame has content (or their Up frame when Hit is empty).
      if (sym.kind === 'button' && hitFrame) frame = timelineHasContent(sym.timeline, 3) ? 3 : 0;
      return hitTimeline(anim, sym.timeline, frame, mm, x, y, env, slop, `${path}/${el.id}`, depth + 1);
    }
  }
}

function timelineHasContent(tl: AnimTimeline, frame: number): boolean {
  return tl.layers.some((l) => evalLayer(tl, l, frame).items.length > 0);
}

export function hitTimeline(anim: Animation, tl: AnimTimeline, frame: number, m: M, x: number, y: number, env: RenderEnv, slop = 3, path = '', depth = 0): boolean {
  for (const l of tl.layers) {
    if (l.kind === 'guide' || env.hidden?.(l)) continue;
    const items = evalLayer(tl, l, frame).items;
    for (let i = items.length - 1; i >= 0; i--) if (hitElement(anim, items[i].el, items[i].offset, m, x, y, env, slop, path, depth)) return true;
  }
  return false;
}
