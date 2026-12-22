// A recording canvas: the renderer draws into it exactly as it draws on screen, and it keeps what was drawn as
// vector shapes (paths with fills, gradients and strokes, clips, transparency, blend modes) and pictures. The
// PDF and SVG writers turn the recording into files, so exports look like the screen. Pattern and conical fills
// and picture filters become pictures (clipped to their shapes); layers the renderer composes (shadows,
// fountain transparency) arrive as pictures at the export resolution.

import { parsePath, type Seg } from '../engine/anim/geom';
import type { DColor, Mat } from '../shared/design';
import { hexRgb } from '../shared/design';

// ---------------------------------------------------------------- colours through the renderer

/** While recording, the renderer's colours carry an index into this table (in the alpha's last digits), so
 *  CMYK values and spot inks survive the trip through CSS colour strings. */
export const colorTable: { on: boolean; list: { c: DColor; a: number }[] } = { on: false, list: [] };

export function tokenColor(c: DColor, opacity: number, rgbCss: string): string {
  if (!colorTable.on) return rgbCss;
  const id = colorTable.list.length;
  colorTable.list.push({ c, a: opacity });
  const [r, g, b] = rgbCss.match(/\d+(\.\d+)?/g)!.map(Number);
  const a = (Math.max(0, Math.min(1, opacity)) * 0.999).toFixed(4);
  return `rgba(${r},${g},${b},${a}${String(id).padStart(6, '0')})`;
}

export interface RColor { rgb: [number, number, number]; a: number; color?: DColor }

export function parseColor(s: string): RColor {
  s = s.trim();
  const m = s.match(/^rgba?\(([^)]*)\)$/i);
  if (m) {
    const parts = m[1].split(',').map((x) => x.trim());
    const [r, g, b] = parts.slice(0, 3).map(Number);
    let a = parts[3] !== undefined ? Number(parts[3]) : 1;
    let color: DColor | undefined;
    const tok = parts[3]?.match(/^0\.\d{4}(\d{6})$/);
    if (tok) {
      const e = colorTable.list[Number(tok[1])];
      if (e) {
        color = e.c;
        a = e.a;
      }
    }
    return { rgb: [r, g, b], a, color };
  }
  if (s.startsWith('#')) {
    const h = s.slice(1);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
    return { rgb: hexRgb('#' + (h.length === 4 ? h.slice(0, 3) : h.slice(0, 6))), a };
  }
  const named: Record<string, [number, number, number]> = { black: [0, 0, 0], white: [255, 255, 255], transparent: [0, 0, 0] };
  return { rgb: named[s.toLowerCase()] ?? [0, 0, 0], a: s.toLowerCase() === 'transparent' ? 0 : 1 };
}

// ---------------------------------------------------------------- matrices and paths

const IDT: Mat = [1, 0, 0, 1, 0, 0];
export function mmul(m: Mat, n: Mat): Mat {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}
export function minv(m: Mat): Mat {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-12;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}
const apply = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** A DOMMatrix stand-in with what the renderer reads (a–f, inverse). */
export class Mx {
  a: number; b: number; c: number; d: number; e: number; f: number;
  constructor(m: Mat | number[] = IDT) {
    [this.a, this.b, this.c, this.d, this.e, this.f] = m as Mat;
  }
  get m(): Mat {
    return [this.a, this.b, this.c, this.d, this.e, this.f];
  }
  inverse() {
    return new Mx(minv(this.m));
  }
  multiply(o: { a: number; b: number; c: number; d: number; e: number; f: number }) {
    return new Mx(mmul(this.m, [o.a, o.b, o.c, o.d, o.e, o.f]));
  }
}
const toMat = (o: any): Mat => (Array.isArray(o) ? (o as Mat) : o && typeof o.a === 'number' ? [o.a, o.b, o.c, o.d, o.e, o.f] : IDT);

export function transformSegs(segs: Seg[], m: Mat): Seg[] {
  if (m === IDT) return segs;
  return segs.map((s): Seg => {
    if (s.c === 'Z') return s;
    if (s.c === 'C') {
      const [x1, y1] = apply(m, s.x1, s.y1), [x2, y2] = apply(m, s.x2, s.y2), [x, y] = apply(m, s.x, s.y);
      return { c: 'C', x1, y1, x2, y2, x, y };
    }
    const [x, y] = apply(m, s.x, s.y);
    return { c: s.c, x, y } as Seg;
  });
}

export function segsBox(segs: Seg[]): { x: number; y: number; w: number; h: number } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of segs) {
    if (s.c === 'Z') continue;
    const pts = s.c === 'C' ? [[s.x1, s.y1], [s.x2, s.y2], [s.x, s.y]] : [[s.x, s.y]];
    for (const [x, y] of pts) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const K = 0.5522847498;
function arcSegs(cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): Seg[] {
  let sweep = a1 - a0;
  if (!ccw && sweep < 0) sweep += Math.PI * 2;
  if (ccw && sweep > 0) sweep -= Math.PI * 2;
  if (Math.abs(sweep) > Math.PI * 2) sweep = Math.sign(sweep) * Math.PI * 2;
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
  const out: Seg[] = [];
  const step = sweep / n;
  const kk = (4 / 3) * Math.tan(step / 4);
  let a = a0;
  for (let i = 0; i < n; i++) {
    const b = a + step;
    const p0 = [cx + r * Math.cos(a), cy + r * Math.sin(a)], p3 = [cx + r * Math.cos(b), cy + r * Math.sin(b)];
    out.push({ c: 'C', x1: p0[0] - kk * r * Math.sin(a), y1: p0[1] + kk * r * Math.cos(a), x2: p3[0] + kk * r * Math.sin(b), y2: p3[1] - kk * r * Math.cos(b), x: p3[0], y: p3[1] });
    a = b;
  }
  void K;
  return out;
}

/** The browser's Path2D, when there is one: recording paths are real Path2D objects too (a subclass), so code
 *  that hands them to real canvases while a recording runs (pdf.js's scratch canvases) keeps working. */
const NativePath2D: any = typeof Path2D !== 'undefined' ? Path2D : null;
const PathBase: any = NativePath2D ?? class {};

/** Path2D's stand-in while recording: a real Path2D that also keeps its segments. */
export class RecPath2D extends PathBase {
  segs: Seg[] = [];
  private cur: [number, number] = [0, 0];
  private start: [number, number] = [0, 0];
  constructor(src?: string | RecPath2D) {
    super(...(NativePath2D && src !== undefined ? [src] : []));
    if (typeof src === 'string') {
      try {
        this.segs = src ? parsePath(src) : [];
      } catch {
        this.segs = [];
      }
    }
    else if (src instanceof RecPath2D) this.segs = [...src.segs];
    const last = [...this.segs].reverse().find((s) => s.c !== 'Z') as any;
    if (last) this.cur = [last.x, last.y];
  }
  addPath(p: RecPath2D, m?: any) {
    if (NativePath2D) super.addPath(p, m);
    if (!(p instanceof RecPath2D)) return;
    this.segs.push(...transformSegs(p.segs, m ? toMat(m) : IDT));
  }
  moveTo(x: number, y: number) {
    if (NativePath2D) super.moveTo(x, y);
    this.segs.push({ c: 'M', x, y });
    this.cur = this.start = [x, y];
  }
  lineTo(x: number, y: number) {
    if (!this.segs.length) return this.moveTo(x, y);
    if (NativePath2D) super.lineTo(x, y);
    this.segs.push({ c: 'L', x, y });
    this.cur = [x, y];
  }
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number) {
    if (!this.segs.length) this.moveTo(x1, y1);
    if (NativePath2D) super.bezierCurveTo(x1, y1, x2, y2, x, y);
    this.segs.push({ c: 'C', x1, y1, x2, y2, x, y });
    this.cur = [x, y];
  }
  quadraticCurveTo(qx: number, qy: number, x: number, y: number) {
    const [x0, y0] = this.cur;
    this.bezierCurveTo(x0 + ((qx - x0) * 2) / 3, y0 + ((qy - y0) * 2) / 3, x + ((qx - x) * 2) / 3, y + ((qy - y) * 2) / 3, x, y);
  }
  closePath() {
    if (NativePath2D) super.closePath();
    this.segs.push({ c: 'Z' });
    this.cur = this.start;
  }
  rect(x: number, y: number, w: number, h: number) {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }
  arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw = false) {
    const sx = cx + r * Math.cos(a0), sy = cy + r * Math.sin(a0);
    if (this.segs.length) this.lineTo(sx, sy);
    else this.moveTo(sx, sy);
    for (const s of arcSegs(cx, cy, r, a0, a1, ccw)) {
      if (s.c === 'C') this.bezierCurveTo(s.x1, s.y1, s.x2, s.y2, s.x, s.y);
    }
    this.cur = [cx + r * Math.cos(a1), cy + r * Math.sin(a1)];
  }
  ellipse(cx: number, cy: number, rx: number, ry: number, rot: number, a0: number, a1: number, ccw = false) {
    const c = Math.cos(rot), s = Math.sin(rot);
    const m: Mat = [c * rx, s * rx, -s * ry, c * ry, cx, cy];
    const t = transformSegs(arcSegs(0, 0, 1, a0, a1, ccw), m);
    const [sx, sy] = apply(m, Math.cos(a0), Math.sin(a0));
    if (this.segs.length) this.lineTo(sx, sy);
    else this.moveTo(sx, sy);
    for (const q of t) if (q.c === 'C') this.bezierCurveTo(q.x1, q.y1, q.x2, q.y2, q.x, q.y);
  }
  roundRect(x: number, y: number, w: number, h: number) {
    this.rect(x, y, w, h);
  }
}

// ---------------------------------------------------------------- what is recorded

export interface RStop { at: number; c: RColor }
export type RPaint =
  | { kind: 'solid'; c: RColor }
  /** A picture repeated across the shape (pattern and texture fills); `pm` maps tile pixels to user space. */
  | { kind: 'tile'; tile: CanvasImageSource; tw: number; th: number; pm: Mat }
  | { kind: 'linear'; x0: number; y0: number; x1: number; y1: number; stops: RStop[] }
  | { kind: 'radial'; x0: number; y0: number; r0: number; x1: number; y1: number; r1: number; stops: RStop[] };

export interface RStroke { paint: RPaint; width: number; cap: string; join: string; miter: number; dash: number[]; dashOffset: number }
export interface RClip { segs: Seg[]; m: Mat; rule: 'nonzero' | 'evenodd' }

export type Prim =
  | { t: 'path'; segs: Seg[]; m: Mat; rule: 'nonzero' | 'evenodd'; fill?: RPaint; stroke?: RStroke; alpha: number; blend: string; clips: RClip[] }
  | { t: 'image'; src: CanvasImageSource; sx: number; sy: number; sw: number; sh: number; m: Mat; alpha: number; blend: string; clips: RClip[]; key?: string }
  /** Text drawn with a font the recorder cannot see (imports: PDFs with fonts that are not embedded). */
  | { t: 'text'; text: string; m: Mat; font: string; fill?: RPaint; alpha: number; blend: string; clips: RClip[] };

class RGrad {
  stops: RStop[] = [];
  constructor(public kind: 'linear' | 'radial' | 'conic', public args: number[]) {}
  addColorStop(at: number, color: string) {
    this.stops.push({ at, c: parseColor(color) });
  }
}
class RPattern {
  m: Mat = IDT;
  constructor(public tile: CanvasImageSource, public rep: string) {}
  setTransform(t?: any) {
    this.m = toMat(t);
  }
}

interface State {
  m: Mat;
  alpha: number;
  blend: string;
  clips: RClip[];
  fill: string | RGrad | RPattern;
  stroke: string | RGrad | RPattern;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  dash: number[];
  dashOffset: number;
  filter: string;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
}

type MakeCanvas = (w: number, h: number) => HTMLCanvasElement | OffscreenCanvas;

/** The recording context (pass it to the renderer as its canvas context). */
export class Recorder {
  prims: Prim[] = [];
  /** What the recorder pretends its canvas is (pdf.js asks it for its context and size). */
  canvas: { width: number; height: number; getContext: () => Recorder; style: Record<string, string> };
  private st: State;
  private stack: State[] = [];
  private path = new RecPath2D();
  constructor(width: number, height: number, private makeCanvas: MakeCanvas) {
    this.canvas = { width, height, getContext: () => this, style: {} };
    this.st = { m: IDT, alpha: 1, blend: 'source-over', clips: [], fill: '#000', stroke: '#000', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', miterLimit: 10, dash: [], dashOffset: 0, filter: 'none', shadowColor: 'rgba(0,0,0,0)', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0 };
  }
  // State
  save() {
    this.stack.push({ ...this.st, dash: [...this.st.dash] });
  }
  restore() {
    const s = this.stack.pop();
    if (s) this.st = s;
  }
  get fillStyle(): any {
    return this.st.fill;
  }
  set fillStyle(v: any) {
    this.st.fill = v;
  }
  get strokeStyle(): any {
    return this.st.stroke;
  }
  set strokeStyle(v: any) {
    this.st.stroke = v;
  }
  get globalAlpha() {
    return this.st.alpha;
  }
  set globalAlpha(v: number) {
    this.st.alpha = v;
  }
  get globalCompositeOperation() {
    return this.st.blend;
  }
  set globalCompositeOperation(v: string) {
    this.st.blend = v;
  }
  get lineWidth() {
    return this.st.lineWidth;
  }
  set lineWidth(v: number) {
    this.st.lineWidth = v;
  }
  get lineCap() {
    return this.st.lineCap;
  }
  set lineCap(v: string) {
    this.st.lineCap = v;
  }
  get lineJoin() {
    return this.st.lineJoin;
  }
  set lineJoin(v: string) {
    this.st.lineJoin = v;
  }
  get miterLimit() {
    return this.st.miterLimit;
  }
  set miterLimit(v: number) {
    this.st.miterLimit = v;
  }
  get lineDashOffset() {
    return this.st.dashOffset;
  }
  set lineDashOffset(v: number) {
    this.st.dashOffset = v;
  }
  setLineDash(d: number[]) {
    this.st.dash = [...d];
  }
  getLineDash() {
    return [...this.st.dash];
  }
  get filter() {
    return this.st.filter;
  }
  set filter(v: string) {
    this.st.filter = v;
  }
  get shadowColor() {
    return this.st.shadowColor;
  }
  set shadowColor(v: string) {
    this.st.shadowColor = v;
  }
  get shadowBlur() {
    return this.st.shadowBlur;
  }
  set shadowBlur(v: number) {
    this.st.shadowBlur = v;
  }
  get shadowOffsetX() {
    return this.st.shadowOffsetX;
  }
  set shadowOffsetX(v: number) {
    this.st.shadowOffsetX = v;
  }
  get shadowOffsetY() {
    return this.st.shadowOffsetY;
  }
  set shadowOffsetY(v: number) {
    this.st.shadowOffsetY = v;
  }
  // Transforms
  setTransform(a: any, b?: number, c?: number, d?: number, e?: number, f?: number) {
    this.st.m = typeof a === 'number' ? [a, b!, c!, d!, e!, f!] : toMat(a ?? IDT);
  }
  resetTransform() {
    this.st.m = IDT;
  }
  transform(a: number, b: number, c: number, d: number, e: number, f: number) {
    this.st.m = mmul(this.st.m, [a, b, c, d, e, f]);
  }
  translate(x: number, y: number) {
    this.transform(1, 0, 0, 1, x, y);
  }
  scale(x: number, y: number) {
    this.transform(x, 0, 0, y, 0, 0);
  }
  rotate(a: number) {
    const c = Math.cos(a), s = Math.sin(a);
    this.transform(c, s, -s, c, 0, 0);
  }
  getTransform() {
    return typeof DOMMatrix !== 'undefined' ? new DOMMatrix(this.st.m) : (new Mx(this.st.m) as any);
  }
  // Paint makers
  createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
    return new RGrad('linear', [x0, y0, x1, y1]);
  }
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
    return new RGrad('radial', [x0, y0, r0, x1, y1, r1]);
  }
  createConicGradient(a: number, x: number, y: number) {
    return new RGrad('conic', [a, x, y]);
  }
  createPattern(tile: CanvasImageSource, rep: string) {
    // Canvases and bitmaps may be reused or emptied by whoever made them (pdf.js does): keep a copy.
    return new RPattern(this.keep(tile, 0, 0, (tile as any).width, (tile as any).height)[0], rep);
  }
  /** A copy of a canvas or bitmap part (pictures stay as they are). */
  private keep(src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number): [CanvasImageSource, number, number, number, number] {
    const isCanvas = (typeof HTMLCanvasElement !== 'undefined' && src instanceof HTMLCanvasElement) || (typeof OffscreenCanvas !== 'undefined' && src instanceof OffscreenCanvas) || (typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap);
    if (!isCanvas) return [src, sx, sy, sw, sh];
    const w = Math.max(1, Math.round(sw)), h = Math.max(1, Math.round(sh));
    const c = this.makeCanvas(w, h);
    try {
      (c.getContext('2d') as CanvasRenderingContext2D).drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
    } catch {
      /* an empty source: an empty copy */
    }
    return [c, 0, 0, w, h];
  }
  // The current path (in device coordinates)
  beginPath() {
    this.path = new RecPath2D();
  }
  moveTo(x: number, y: number) {
    const [a, b] = apply(this.st.m, x, y);
    this.path.moveTo(a, b);
  }
  lineTo(x: number, y: number) {
    const [a, b] = apply(this.st.m, x, y);
    this.path.lineTo(a, b);
  }
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number) {
    const p = [apply(this.st.m, x1, y1), apply(this.st.m, x2, y2), apply(this.st.m, x, y)];
    this.path.bezierCurveTo(p[0][0], p[0][1], p[1][0], p[1][1], p[2][0], p[2][1]);
  }
  quadraticCurveTo(qx: number, qy: number, x: number, y: number) {
    const [a, b] = apply(this.st.m, qx, qy), [c, d] = apply(this.st.m, x, y);
    this.path.quadraticCurveTo(a, b, c, d);
  }
  closePath() {
    this.path.closePath();
  }
  rect(x: number, y: number, w: number, h: number) {
    const p = new RecPath2D();
    p.rect(x, y, w, h);
    this.path.addPath(p, new Mx(this.st.m));
  }
  arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw = false) {
    const p = new RecPath2D();
    p.arc(cx, cy, r, a0, a1, ccw);
    this.path.addPath(p, new Mx(this.st.m));
  }
  // Drawing
  private shape(p?: RecPath2D | string): { segs: Seg[]; m: Mat } {
    if (p instanceof RecPath2D) return { segs: p.segs, m: this.st.m };
    return { segs: this.path.segs, m: IDT };
  }
  private paint(style: string | RGrad | RPattern, segs: Seg[], m: Mat): RPaint | 'raster' | null {
    if (typeof style === 'string') {
      const c = parseColor(style);
      return c.a <= 0 ? null : { kind: 'solid', c };
    }
    if (style instanceof RGrad) {
      // Gradients are in the user space the shape is drawn in; shapes from the current path are in device space.
      const inv = m === IDT ? minv(this.st.m) : IDT;
      // Conical fountains and stops that fade (alpha) are painted as pictures.
      if (style.kind === 'conic' || style.stops.length === 0 || style.stops.some((s) => s.c.a < 0.999)) return 'raster';
      const stops = [...style.stops].sort((a, b) => a.at - b.at);
      if (style.kind === 'linear') {
        const [x0, y0, x1, y1] = style.args;
        if (inv !== IDT) return 'raster';
        return { kind: 'linear', x0, y0, x1, y1, stops };
      }
      const [x0, y0, r0, x1, y1, r1] = style.args;
      if (inv !== IDT) return 'raster';
      return { kind: 'radial', x0, y0, r0, x1, y1, r1, stops };
    }
    if (style instanceof RPattern && style.rep === 'repeat' && m !== IDT) {
      const tw = (style.tile as any).width, th = (style.tile as any).height;
      if (tw > 0 && th > 0) return { kind: 'tile', tile: style.tile, tw, th, pm: style.m };
    }
    return 'raster';
  }
  private push(p: Prim) {
    this.prims.push(p);
  }
  fill(a?: RecPath2D | string, b?: string) {
    const path = a instanceof RecPath2D ? a : undefined;
    const rule = ((typeof a === 'string' ? a : b) ?? 'nonzero') as 'nonzero' | 'evenodd';
    const { segs, m } = this.shape(path);
    if (!segs.length) return;
    const fs = this.st.fill;
    if (fs instanceof RPattern && fs.rep === 'no-repeat' && m !== IDT) {
      // A one-off picture (square fountains, meshes): the picture itself, clipped to the shape.
      const tw = (fs.tile as any).width, th = (fs.tile as any).height;
      if (tw > 0 && th > 0) {
        this.push({ t: 'image', src: fs.tile, sx: 0, sy: 0, sw: tw, sh: th, m: mmul(m, mmul(fs.m, [tw, 0, 0, th, 0, 0])), alpha: this.st.alpha, blend: this.st.blend, clips: [...this.st.clips, { segs, m, rule }] });
        return;
      }
    }
    const p = this.paint(fs, segs, m);
    if (!p) return;
    if (p === 'raster') return this.rasterFill(segs, m, rule, fs);
    this.push({ t: 'path', segs, m, rule, fill: p, alpha: this.st.alpha, blend: this.st.blend, clips: this.st.clips });
  }
  stroke(a?: RecPath2D) {
    const { segs, m } = this.shape(a instanceof RecPath2D ? a : undefined);
    if (!segs.length) return;
    const p0 = this.paint(this.st.stroke, segs, m);
    const p = p0 && p0 !== 'raster' && p0.kind === 'tile' ? 'raster' : p0;
    if (!p || p === 'raster') {
      if (p === 'raster') this.rasterStroke(segs, m);
      return;
    }
    // Strokes of the current path were built in device space: their widths come through the transform.
    const k = m === IDT ? Math.sqrt(Math.abs(this.st.m[0] * this.st.m[3] - this.st.m[1] * this.st.m[2])) || 1 : 1;
    this.push({ t: 'path', segs, m, rule: 'nonzero', stroke: { paint: p, width: this.st.lineWidth * k, cap: this.st.lineCap, join: this.st.lineJoin, miter: this.st.miterLimit, dash: this.st.dash.map((v) => v * k), dashOffset: this.st.dashOffset * k }, alpha: this.st.alpha, blend: this.st.blend, clips: this.st.clips });
  }
  clip(a?: RecPath2D | string, b?: string) {
    const path = a instanceof RecPath2D ? a : undefined;
    const rule = ((typeof a === 'string' ? a : b) ?? 'nonzero') as 'nonzero' | 'evenodd';
    const { segs, m } = this.shape(path);
    this.st.clips = [...this.st.clips, { segs, m, rule }];
  }
  fillRect(x: number, y: number, w: number, h: number) {
    const p = new RecPath2D();
    p.rect(x, y, w, h);
    this.fill(p);
  }
  strokeRect(x: number, y: number, w: number, h: number) {
    const p = new RecPath2D();
    p.rect(x, y, w, h);
    this.stroke(p);
  }
  clearRect() {
    /* nothing to record */
  }
  isPointInPath() {
    return false;
  }
  isPointInStroke() {
    return false;
  }
  private fontSpec = '10px sans-serif';
  get font() {
    return this.fontSpec;
  }
  set font(v: string) {
    this.fontSpec = v;
  }
  measureText(t: string) {
    const size = Number(this.fontSpec.match(/([\d.]+)px/)?.[1] ?? 10);
    return { width: t.length * size * 0.55, actualBoundingBoxAscent: size * 0.8, actualBoundingBoxDescent: size * 0.2 };
  }
  fillText(text: string, x: number, y: number) {
    const p = this.paint(this.st.fill, [], IDT);
    this.push({ t: 'text', text, m: mmul(this.st.m, [1, 0, 0, 1, x, y]), font: this.fontSpec, fill: p && p !== 'raster' ? p : undefined, alpha: this.st.alpha, blend: this.st.blend, clips: this.st.clips });
  }
  strokeText() {
    /* outlined text from fonts we cannot see is left out */
  }
  createImageData(w: number, h: number) {
    return new ImageData(Math.max(1, w), Math.max(1, h));
  }
  getImageData(_x: number, _y: number, w: number, h: number) {
    return new ImageData(Math.max(1, w), Math.max(1, h));
  }
  /** Pixels put straight onto the canvas (no transform), kept as a picture. */
  putImageData(data: ImageData, dx: number, dy: number) {
    const c = this.makeCanvas(data.width, data.height);
    (c.getContext('2d') as CanvasRenderingContext2D).putImageData(data, 0, 0);
    this.push({ t: 'image', src: c, sx: 0, sy: 0, sw: data.width, sh: data.height, m: [data.width, 0, 0, data.height, dx, dy], alpha: 1, blend: 'source-over', clips: [] });
  }
  drawImage(img: CanvasImageSource, ...a: number[]) {
    const iw = (img as any).naturalWidth ?? (img as any).width, ih = (img as any).naturalHeight ?? (img as any).height;
    let sx = 0, sy = 0, sw = iw, sh = ih, dx: number, dy: number, dw: number, dh: number;
    if (a.length === 2) [dx, dy, dw, dh] = [a[0], a[1], iw, ih];
    else if (a.length === 4) [dx, dy, dw, dh] = a as [number, number, number, number];
    else [sx, sy, sw, sh, dx, dy, dw, dh] = a as [number, number, number, number, number, number, number, number];
    let src: CanvasImageSource = img;
    if (!(sw > 0 && sh > 0)) return;
    [src, sx, sy, sw, sh] = this.keep(img, sx, sy, sw, sh);
    if (this.st.filter && this.st.filter !== 'none') {
      // Filters (picture adjustments) are baked into a copy of the visible part.
      const c = this.makeCanvas(Math.max(1, Math.round(sw)), Math.max(1, Math.round(sh)));
      const g = c.getContext('2d') as CanvasRenderingContext2D;
      g.filter = this.st.filter;
      g.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
      src = c;
      [sx, sy, sw, sh] = [0, 0, c.width, c.height];
    }
    const m = mmul(this.st.m, [dw, 0, 0, dh, dx, dy]);
    this.push({ t: 'image', src, sx, sy, sw, sh, m, alpha: this.st.alpha, blend: this.st.blend, clips: this.st.clips });
  }

  /** A fill the writers cannot express: painted at the device resolution, clipped to the shape. */
  private rasterFill(segs: Seg[], m: Mat, rule: 'nonzero' | 'evenodd', style: string | RGrad | RPattern) {
    const dev = transformSegs(segs, m);
    const b = segsBox(dev);
    if (!b || b.w <= 0 || b.h <= 0) return;
    const x0 = Math.floor(b.x), y0 = Math.floor(b.y), w = Math.ceil(b.x + b.w) - x0 + 1, h = Math.ceil(b.y + b.h) - y0 + 1;
    if (w * h > 60e6) return;
    const c = this.makeCanvas(w, h);
    const g = c.getContext('2d') as CanvasRenderingContext2D;
    const user = m === IDT ? this.st.m : m;
    g.setTransform(user[0], user[1], user[2], user[3], user[4] - x0, user[5] - y0);
    g.fillStyle = realStyle(g, style);
    g.fillRect(-1e6, -1e6, 2e6, 2e6);
    this.push({ t: 'image', src: c, sx: 0, sy: 0, sw: w, sh: h, m: [w, 0, 0, h, x0, y0], alpha: this.st.alpha, blend: this.st.blend, clips: [...this.st.clips, { segs, m, rule }] });
  }

  private rasterStroke(segs: Seg[], m: Mat) {
    const dev = transformSegs(segs, m);
    const b = segsBox(dev);
    if (!b) return;
    const pad = this.st.lineWidth * 4 + 2;
    const x0 = Math.floor(b.x - pad), y0 = Math.floor(b.y - pad), w = Math.ceil(b.w + 2 * pad) + 1, h = Math.ceil(b.h + 2 * pad) + 1;
    if (w * h > 60e6) return;
    const c = this.makeCanvas(w, h);
    const g = c.getContext('2d') as CanvasRenderingContext2D;
    const user = m === IDT ? IDT : m;
    g.setTransform(user[0], user[1], user[2], user[3], user[4] - x0, user[5] - y0);
    g.strokeStyle = realStyle(g, this.st.stroke);
    g.lineWidth = this.st.lineWidth;
    g.lineCap = this.st.lineCap as CanvasLineCap;
    g.lineJoin = this.st.lineJoin as CanvasLineJoin;
    g.setLineDash(this.st.dash);
    g.stroke(realPath(toD(segs)));
    this.push({ t: 'image', src: c, sx: 0, sy: 0, sw: w, sh: h, m: [w, 0, 0, h, x0, y0], alpha: this.st.alpha, blend: this.st.blend, clips: this.st.clips });
  }
}

/** A recorded paint made real on a canvas (for the parts that become pictures). */
function realStyle(g: CanvasRenderingContext2D, s: string | RGrad | RPattern): string | CanvasGradient | CanvasPattern {
  if (typeof s === 'string') return s;
  if (s instanceof RGrad) {
    const a = s.args;
    const gr = s.kind === 'linear' ? g.createLinearGradient(a[0], a[1], a[2], a[3]) : s.kind === 'radial' ? g.createRadialGradient(a[0], a[1], a[2], a[3], a[4], a[5]) : g.createConicGradient(a[0], a[1], a[2]);
    for (const st of s.stops) gr.addColorStop(Math.max(0, Math.min(1, st.at)), `rgba(${st.c.rgb.join(',')},${st.c.a})`);
    return gr;
  }
  const p = g.createPattern(s.tile, s.rep as any)!;
  if (p && s.m !== IDT) p.setTransform(new DOMMatrix(s.m));
  return p;
}

export function toD(segs: Seg[], digits = 3): string {
  const f = (v: number) => String(+v.toFixed(digits));
  let out = '';
  for (const s of segs) {
    if (s.c === 'Z') out += 'Z';
    else if (s.c === 'C') out += `C${f(s.x1)} ${f(s.y1)} ${f(s.x2)} ${f(s.y2)} ${f(s.x)} ${f(s.y)}`;
    else out += `${s.c}${f(s.x)} ${f(s.y)}`;
  }
  return out;
}

let realPath2D: any = null;

/** A real Path2D (while recording, the global one is the recording kind). */
export function realPath(d?: string): Path2D {
  const P = realPath2D ?? (globalThis as any).Path2D;
  return new P(d);
}

/** Runs a drawing function with Path2D swapped for the recording kind (the renderer builds its paths with it). */
export function withRecording<T>(fn: () => T): T {
  const g = globalThis as any;
  const real = g.Path2D;
  const realDM = g.DOMMatrix;
  realPath2D = real;
  g.Path2D = RecPath2D;
  if (!realDM) g.DOMMatrix = Mx;
  colorTable.on = true;
  try {
    return fn();
  } finally {
    g.Path2D = real;
    if (!realDM) g.DOMMatrix = realDM;
    colorTable.on = false;
  }
}

/** Like withRecording, for drawing code that works asynchronously (PDF pages read by pdf.js). Only Path2D is
 *  swapped; while it runs, other drawing in the page must wait (Studio pauses its drawing window). */
export async function withRecordingAsync<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as any;
  const real = g.Path2D;
  realPath2D = real;
  g.Path2D = RecPath2D;
  try {
    return await fn();
  } finally {
    g.Path2D = real;
  }
}

/** Drawing on a real canvas in the middle of a recording (layers the renderer composes). */
export function suspend<T>(fn: () => T): T {
  if (!colorTable.on) return fn();
  const g = globalThis as any;
  const rec = g.Path2D;
  g.Path2D = realPath2D;
  colorTable.on = false;
  try {
    return fn();
  } finally {
    g.Path2D = rec;
    colorTable.on = true;
  }
}
