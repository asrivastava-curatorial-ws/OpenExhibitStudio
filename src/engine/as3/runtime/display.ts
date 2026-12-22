// flash.display: the display list. Display objects with transforms, colour, filters, masks and
// events; containers; Sprite with drawing (Graphics); MovieClip, which plays a timeline of the
// animation (placing, tweening and removing its children frame by frame, running frame scripts);
// SimpleButton; Bitmap and BitmapData; Stage; Loader. Also hit testing for the mouse.

import type { AnimElement, AnimSymbol, AnimTimeline, Paint, VPath } from '../../../shared/model';
import { BoxBuilder, IDENTITY, apply, invert, mul, parsePath, segBounds, type Box, type M } from '../../anim/geom';
import { colorTransformOf, drawItem, drawPaths, elementBounds, hitElement, path2d } from '../../anim/render';
import { currentLabel, evalTimeline, frameCount, graphicFrame, labels, resolveFrame, symbolOf } from '../../anim/timeline';
import { AS3Object, AS3RangeError, AS3TypeError, ArgumentError, DEFS, IllegalOperationError, ctxOrNull, define, type AS3Context } from './core';
import { Event, EventDispatcher, props } from './events';
import { ColorTransform, Matrix, Point, Rectangle, Transform } from './geom';
import { drawChildren, drawObject, type DrawState } from './draw';
import { fromAnimFilters } from './filters';

type G = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Inst = Extract<AnimElement, { kind: 'instance' }>;

let instanceCount = 0;

// ---------------------------------------------------------------- Graphics

interface LineStyle {
  paint: Paint;
  width: number;
  cap: 'butt' | 'round' | 'square';
  join: 'miter' | 'round' | 'bevel';
  fixed: boolean;
}

const colorOf = (c: unknown, a: unknown = 1) => {
  const v = Number(c) >>> 0;
  const al = Math.max(0, Math.min(1, Number(a ?? 1)));
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${al})`;
};

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? +x.toFixed(3) : 0;
};

/** Vector drawing commands (beginFill, lineTo, drawCircle …), kept as paths the renderer draws. */
export class Graphics extends AS3Object {
  _paths: VPath[] = [];
  _fill: { paint: Paint; d: string[] } | null = null;
  _line: LineStyle | null = null;
  _lineD: string[] = [];
  _strokes: VPath[] = [];
  _x = 0;
  _y = 0;
  _version = 0;
  _cache: { version: number; list: VPath[]; box: Box | null } | null = null;

  private touch() {
    this._version++;
    this._cache = null;
  }

  private endStroke() {
    if (this._line && this._lineD.length > 1) {
      const l = this._line;
      this._strokes.push({ d: this._lineD.join(' '), stroke: l.paint, width: l.width, cap: l.cap, join: l.join, fixedWidth: l.fixed });
    }
    this._lineD = this._line ? [`M${n(this._x)} ${n(this._y)}`] : [];
  }

  /** Ends the current fill and its lines (they are drawn over it). */
  private flush() {
    this.endStroke();
    if (this._fill && this._fill.d.length) this._paths.push({ d: this._fill.d.join(' '), fill: this._fill.paint, rule: 'evenodd' });
    this._paths.push(...this._strokes);
    this._strokes = [];
    this._fill = null;
    this._lineD = this._line ? [`M${n(this._x)} ${n(this._y)}`] : [];
  }

  private add(fillCmd: string, lineCmd = fillCmd, startsSubpath = false) {
    if (this._fill) {
      if (!this._fill.d.length && !startsSubpath) this._fill.d.push(`M${n(this._x)} ${n(this._y)}`);
      this._fill.d.push(fillCmd);
    }
    if (this._line) this._lineD.push(lineCmd);
    this.touch();
  }

  beginFill(color: unknown, alpha: unknown = 1) {
    this.flush();
    this._fill = { paint: colorOf(color, alpha), d: [] };
    this.touch();
  }

  beginGradientFill(type: unknown, colors: unknown, alphas: unknown, ratios: unknown, matrix: unknown = null, spread: unknown = 'pad', interp: unknown = 'rgb', focal: unknown = 0) {
    this.flush();
    this._fill = { paint: gradientPaint(type, colors, alphas, ratios, matrix, spread, interp, focal), d: [] };
    this.touch();
  }

  beginBitmapFill(bitmap: unknown, matrix: unknown = null, repeat: unknown = true, smooth: unknown = false) {
    this.flush();
    const bd = bitmap as BitmapData;
    if (!(bd instanceof BitmapData)) throw new AS3TypeError('Error #2007: Parameter bitmap must be non-null.', 2007);
    const m = matrix instanceof Matrix ? matrix.toArray() : ([1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]);
    this._fill = { paint: { type: 'bitmap', asset: bd._id, matrix: m, repeat: !!repeat, smooth: !!smooth }, d: [] };
    this.touch();
  }

  endFill() {
    // Fills close themselves.
    if (this._fill && this._fill.d.length) this._fill.d.push('Z');
    this.flush();
    this.touch();
  }

  lineStyle(thickness: unknown = NaN, color: unknown = 0, alpha: unknown = 1, _hinting: unknown = false, scaleMode: unknown = 'normal', caps: unknown = null, joints: unknown = null, _miter: unknown = 3) {
    this.endStroke();
    const w = Number(thickness);
    if (thickness === undefined || thickness === null || Number.isNaN(w)) {
      this._line = null;
      this._lineD = [];
    } else {
      this._line = {
        paint: colorOf(color, alpha),
        width: Math.max(0, w),
        cap: caps === 'none' ? 'butt' : caps === 'square' ? 'square' : 'round',
        join: joints === 'miter' ? 'miter' : joints === 'bevel' ? 'bevel' : 'round',
        fixed: scaleMode === 'none',
      };
      this._lineD = [`M${n(this._x)} ${n(this._y)}`];
    }
    this.touch();
  }

  lineGradientStyle(type: unknown, colors: unknown, alphas: unknown, ratios: unknown, matrix: unknown = null, spread: unknown = 'pad', interp: unknown = 'rgb', focal: unknown = 0) {
    if (!this._line) return;
    this.endStroke();
    this._line = { ...this._line, paint: gradientPaint(type, colors, alphas, ratios, matrix, spread, interp, focal) };
    this._lineD = [`M${n(this._x)} ${n(this._y)}`];
  }

  lineBitmapStyle(bitmap: unknown, matrix: unknown = null, repeat: unknown = true, smooth: unknown = false) {
    if (!this._line || !(bitmap instanceof BitmapData)) return;
    this.endStroke();
    const m = matrix instanceof Matrix ? matrix.toArray() : ([1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]);
    this._line = { ...this._line, paint: { type: 'bitmap', asset: bitmap._id, matrix: m, repeat: !!repeat, smooth: !!smooth } };
    this._lineD = [`M${n(this._x)} ${n(this._y)}`];
  }

  moveTo(x: unknown, y: unknown) {
    this._x = Number(x);
    this._y = Number(y);
    const c = `M${n(x)} ${n(y)}`;
    if (this._fill) this._fill.d.push(c);
    if (this._line) this._lineD.push(c);
    this.touch();
  }

  lineTo(x: unknown, y: unknown) {
    this.add(`L${n(x)} ${n(y)}`);
    this._x = Number(x);
    this._y = Number(y);
  }

  curveTo(cx: unknown, cy: unknown, ax: unknown, ay: unknown) {
    this.add(`Q${n(cx)} ${n(cy)} ${n(ax)} ${n(ay)}`);
    this._x = Number(ax);
    this._y = Number(ay);
  }

  cubicCurveTo(c1x: unknown, c1y: unknown, c2x: unknown, c2y: unknown, ax: unknown, ay: unknown) {
    this.add(`C${n(c1x)} ${n(c1y)} ${n(c2x)} ${n(c2y)} ${n(ax)} ${n(ay)}`);
    this._x = Number(ax);
    this._y = Number(ay);
  }

  private shape(d: string, x: number, y: number) {
    if (this._fill) this._fill.d.push(d);
    if (this._line) this._lineD.push(d);
    this._x = x;
    this._y = y;
    this.touch();
  }

  drawRect(x: unknown, y: unknown, w: unknown, h: unknown) {
    const X = n(x), Y = n(y), W = n(w), H = n(h);
    this.shape(`M${X} ${Y} L${n(X + W)} ${Y} L${n(X + W)} ${n(Y + H)} L${X} ${n(Y + H)} Z`, X, Y);
  }

  drawRoundRect(x: unknown, y: unknown, w: unknown, h: unknown, ew: unknown, eh: unknown = NaN) {
    const X = Number(x), Y = Number(y), W = Number(w), H = Number(h);
    let rx = Number(ew) / 2, ry = Number.isNaN(Number(eh)) ? rx : Number(eh) / 2;
    rx = Math.max(0, Math.min(rx, Math.abs(W) / 2));
    ry = Math.max(0, Math.min(ry, Math.abs(H) / 2));
    if (!rx || !ry) return this.drawRect(x, y, w, h);
    const k = 0.5523;
    const d = [
      `M${n(X + rx)} ${n(Y)}`, `L${n(X + W - rx)} ${n(Y)}`, `C${n(X + W - rx + rx * k)} ${n(Y)} ${n(X + W)} ${n(Y + ry - ry * k)} ${n(X + W)} ${n(Y + ry)}`,
      `L${n(X + W)} ${n(Y + H - ry)}`, `C${n(X + W)} ${n(Y + H - ry + ry * k)} ${n(X + W - rx + rx * k)} ${n(Y + H)} ${n(X + W - rx)} ${n(Y + H)}`,
      `L${n(X + rx)} ${n(Y + H)}`, `C${n(X + rx - rx * k)} ${n(Y + H)} ${n(X)} ${n(Y + H - ry + ry * k)} ${n(X)} ${n(Y + H - ry)}`,
      `L${n(X)} ${n(Y + ry)}`, `C${n(X)} ${n(Y + ry - ry * k)} ${n(X + rx - rx * k)} ${n(Y)} ${n(X + rx)} ${n(Y)}`, 'Z',
    ].join(' ');
    this.shape(d, X, Y);
  }

  drawRoundRectComplex(x: unknown, y: unknown, w: unknown, h: unknown, tl: unknown, tr: unknown, bl: unknown, br: unknown) {
    const X = Number(x), Y = Number(y), W = Number(w), H = Number(h);
    const r = (v: unknown) => Math.max(0, Math.min(Number(v) || 0, Math.abs(W) / 2, Math.abs(H) / 2));
    const a = r(tl), b = r(tr), c = r(br), d0 = r(bl);
    const d = `M${n(X + a)} ${n(Y)} L${n(X + W - b)} ${n(Y)} Q${n(X + W)} ${n(Y)} ${n(X + W)} ${n(Y + b)} L${n(X + W)} ${n(Y + H - c)} Q${n(X + W)} ${n(Y + H)} ${n(X + W - c)} ${n(Y + H)} L${n(X + d0)} ${n(Y + H)} Q${n(X)} ${n(Y + H)} ${n(X)} ${n(Y + H - d0)} L${n(X)} ${n(Y + a)} Q${n(X)} ${n(Y)} ${n(X + a)} ${n(Y)} Z`;
    this.shape(d, X, Y);
  }

  drawCircle(x: unknown, y: unknown, r: unknown) {
    this.drawEllipse(Number(x) - Number(r), Number(y) - Number(r), 2 * Number(r), 2 * Number(r));
    this._x = Number(x) + Number(r);
    this._y = Number(y);
  }

  drawEllipse(x: unknown, y: unknown, w: unknown, h: unknown) {
    const rx = Number(w) / 2, ry = Number(h) / 2, cx = Number(x) + rx, cy = Number(y) + ry;
    const k = 0.5523;
    const d = [
      `M${n(cx + rx)} ${n(cy)}`,
      `C${n(cx + rx)} ${n(cy + ry * k)} ${n(cx + rx * k)} ${n(cy + ry)} ${n(cx)} ${n(cy + ry)}`,
      `C${n(cx - rx * k)} ${n(cy + ry)} ${n(cx - rx)} ${n(cy + ry * k)} ${n(cx - rx)} ${n(cy)}`,
      `C${n(cx - rx)} ${n(cy - ry * k)} ${n(cx - rx * k)} ${n(cy - ry)} ${n(cx)} ${n(cy - ry)}`,
      `C${n(cx + rx * k)} ${n(cy - ry)} ${n(cx + rx)} ${n(cy - ry * k)} ${n(cx + rx)} ${n(cy)}`, 'Z',
    ].join(' ');
    this.shape(d, cx + rx, cy);
  }

  drawPath(commands: unknown, data: unknown, _winding: unknown = 'evenOdd') {
    const cmds = Array.isArray(commands) ? commands.map(Number) : [];
    const d = Array.isArray(data) ? data.map(Number) : [];
    let i = 0;
    for (const c of cmds) {
      switch (c) {
        case 1: this.moveTo(d[i], d[i + 1]); i += 2; break;
        case 2: this.lineTo(d[i], d[i + 1]); i += 2; break;
        case 3: this.curveTo(d[i], d[i + 1], d[i + 2], d[i + 3]); i += 4; break;
        case 4: this.moveTo(d[i + 2], d[i + 3]); i += 4; break;
        case 5: this.lineTo(d[i + 2], d[i + 3]); i += 4; break;
        case 6: this.cubicCurveTo(d[i], d[i + 1], d[i + 2], d[i + 3], d[i + 4], d[i + 5]); i += 6; break;
      }
    }
  }

  drawTriangles(vertices: unknown, indices: unknown = null, _uvt: unknown = null, _culling: unknown = 'none') {
    const v = Array.isArray(vertices) ? vertices.map(Number) : [];
    const idx = Array.isArray(indices) ? indices.map(Number) : Array.from({ length: v.length / 2 }, (_, i) => i);
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
      this.shape(`M${n(v[a * 2])} ${n(v[a * 2 + 1])} L${n(v[b * 2])} ${n(v[b * 2 + 1])} L${n(v[c * 2])} ${n(v[c * 2 + 1])} Z`, this._x, this._y);
    }
  }

  clear() {
    this._paths = [];
    this._fill = null;
    this._line = null;
    this._lineD = [];
    this._strokes = [];
    this._x = this._y = 0;
    this.touch();
  }

  copyFrom(g: Graphics) {
    this.clear();
    this._paths = g._list().map((p) => ({ ...p }));
    this.touch();
  }

  /** Everything drawn so far, the open fill and lines included. */
  _list(): VPath[] {
    if (this._cache && this._cache.version === this._version) return this._cache.list;
    const list = [...this._paths];
    if (this._fill && this._fill.d.length) list.push({ d: this._fill.d.join(' '), fill: this._fill.paint, rule: 'evenodd' });
    list.push(...this._strokes);
    if (this._line && this._lineD.length > 1) {
      const l = this._line;
      list.push({ d: this._lineD.join(' '), stroke: l.paint, width: l.width, cap: l.cap, join: l.join, fixedWidth: l.fixed });
    }
    this._cache = { version: this._version, list, box: pathsBox(list) };
    return list;
  }

  _box(): Box | null {
    this._list();
    return this._cache!.box;
  }
}

function gradientPaint(type: unknown, colors: unknown, alphas: unknown, ratios: unknown, matrix: unknown, spread: unknown, interp: unknown, focal: unknown): Paint {
  const cs = Array.isArray(colors) ? colors : [];
  const as = Array.isArray(alphas) ? alphas : [];
  const rs = Array.isArray(ratios) ? ratios : [];
  const stops: [number, string][] = cs.map((c, i) => [Math.max(0, Math.min(255, Number(rs[i] ?? (i / Math.max(1, cs.length - 1)) * 255))) / 255, colorOf(c, as[i] ?? 1)]);
  const m = matrix instanceof Matrix ? matrix.toArray() : ([1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]);
  return {
    type: type === 'radial' ? 'radial' : 'linear', stops, x1: -819.2, y1: 0, x2: 819.2, y2: 0, r: 819.2, matrix: m,
    focal: Number(focal) || 0, spread: spread === 'reflect' ? 'reflect' : spread === 'repeat' ? 'repeat' : 'pad', linearRgb: interp === 'linearRGB',
  };
}

function pathsBox(list: VPath[]): Box | null {
  const b = new BoxBuilder();
  for (const p of list) {
    const before = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
    const bb = segBounds(parsePath(p.d));
    if (bb.empty) continue;
    const half = p.stroke ? Math.max(0.5, (p.width ?? 1) / 2) : 0;
    b.add(bb.x0 - half, bb.y0 - half);
    b.add(bb.x1 + half, bb.y1 + half);
    void before;
  }
  return b.box();
}

let hitCtx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
function hitter() {
  if (!hitCtx) {
    if (typeof OffscreenCanvas !== 'undefined') hitCtx = new OffscreenCanvas(4, 4).getContext('2d');
    else if (typeof document !== 'undefined') hitCtx = document.createElement('canvas').getContext('2d');
  }
  hitCtx?.setTransform(1, 0, 0, 1, 0, 0);
  return hitCtx;
}

/** A point of a shape's own coordinates is on its fills or lines. */
function hitPaths(list: VPath[], x: number, y: number, scale: number): boolean {
  const c = hitter();
  if (!c) {
    // No canvas (headless checks): the shapes' boxes.
    const b = pathsBox(list);
    return !!b && x >= b.x && y >= b.y && x <= b.x + b.w && y <= b.y + b.h;
  }
  for (const p of list) {
    const pp = path2d(p.d);
    if (p.fill && c.isPointInPath(pp, x, y, p.rule ?? 'nonzero')) return true;
    if (p.stroke) {
      c.lineWidth = Math.max(p.width ?? 1, 2 / Math.max(scale, 1e-6));
      c.lineCap = p.cap ?? 'round';
      c.lineJoin = p.join ?? 'round';
      if (c.isPointInStroke(pp, x, y)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------- DisplayObject

interface Dec {
  sx: number;
  sy: number;
  skx: number;
  sky: number;
}

const toDeg = (r: number) => (r * 180) / Math.PI;
const toRad = (d: number) => (d * Math.PI) / 180;
const wrapDeg = (d: number) => {
  let r = d % 360;
  if (r > 180) r -= 360;
  else if (r < -180) r += 360;
  return r;
};

export class DisplayObject extends EventDispatcher {
  _m: M = [1, 0, 0, 1, 0, 0];
  _dec: Dec | null = null;
  _ct = new ColorTransform();
  _visible = true;
  _name: string;
  _parent: DisplayObjectContainer | null = null;
  _filters: any[] = [];
  _blend = 'normal';
  _mask: DisplayObject | null = null;
  _maskOf: DisplayObject | null = null;
  _scrollRect: Rectangle | null = null;
  _cacheAsBitmap = false;
  _opaque: number | null = null;
  /** Set when code changes it: the timeline stops moving it. */
  _scripted = false;
  /** Timeline placement: key, depth, mask layer grouping. */
  _tlKey: string | null = null;
  _depth = -1;
  _clipGroup: string | null = null;
  _clipMasker: string | null = null;
  /** On a layer attached to the camera: stays still in the view while the camera moves. */
  _camFixed = false;
  _ctx: AS3Context | null;

  constructor() {
    super();
    if (new.target === DisplayObject) throw new ArgumentError('Error #2012: DisplayObject class cannot be instantiated.', 2012);
    this._ctx = ctxOrNull();
    this._name = `instance${++instanceCount}`;
  }

  get _isDisplayObject() {
    return true;
  }

  get _eventParent(): any {
    return this._parent;
  }

  // ------------------------------------------------------------ transform

  _getDec(): Dec {
    if (this._dec) return this._dec;
    const [a, b, c, d] = this._m;
    const sx = Math.hypot(a, b);
    let sy = Math.hypot(c, d);
    if (a * d - b * c < 0) sy = -sy;
    const sky = Math.atan2(b, a);
    const skx = sy < 0 ? Math.atan2(c, -d) : Math.atan2(-c, d);
    this._dec = { sx, sy, skx, sky };
    return this._dec;
  }

  _compose(dec: Dec) {
    const { sx, sy, skx, sky } = dec;
    this._m = [sx * Math.cos(sky), sx * Math.sin(sky), -sy * Math.sin(skx), sy * Math.cos(skx), this._m[4], this._m[5]];
    this._dec = { ...dec };
  }

  _setMatrix(m: readonly number[], byScript: boolean) {
    this._m = [m[0], m[1], m[2], m[3], m[4], m[5]];
    this._dec = null;
    if (byScript) this._scripted = true;
  }

  _setColor(c: ColorTransform, byScript: boolean) {
    this._ct = c;
    if (byScript) this._scripted = true;
  }

  get x() { return this._m[4]; }
  set x(v: number) {
    const x = Number(v);
    if (!Number.isFinite(x)) return;
    this._m[4] = x;
    this._scripted = true;
  }
  get y() { return this._m[5]; }
  set y(v: number) {
    const y = Number(v);
    if (!Number.isFinite(y)) return;
    this._m[5] = y;
    this._scripted = true;
  }
  get z() { return 0; }
  set z(_v: number) {}
  get scaleX() { return this._getDec().sx; }
  set scaleX(v: number) {
    const d = this._getDec();
    this._compose({ ...d, sx: Number(v) });
    this._scripted = true;
  }
  get scaleY() { return this._getDec().sy; }
  set scaleY(v: number) {
    const d = this._getDec();
    this._compose({ ...d, sy: Number(v) });
    this._scripted = true;
  }
  get scaleZ() { return 1; }
  set scaleZ(_v: number) {}
  get rotation() { return wrapDeg(toDeg(this._getDec().sky)); }
  set rotation(v: number) {
    const r = Number(v);
    if (!Number.isFinite(r)) return;
    const d = this._getDec();
    const nr = toRad(wrapDeg(r));
    this._compose({ ...d, skx: d.skx + (nr - d.sky), sky: nr });
    this._scripted = true;
  }
  get rotationX() { return 0; }
  set rotationX(_v: number) {}
  get rotationY() { return 0; }
  set rotationY(_v: number) {}
  get rotationZ() { return this.rotation; }
  set rotationZ(v: number) { this.rotation = v; }
  get alpha() { return this._ct.alphaMultiplier; }
  set alpha(v: number) {
    this._ct.alphaMultiplier = Math.max(0, Math.min(1, Number(v)));
    this._scripted = true;
  }
  get visible() { return this._visible; }
  set visible(v: boolean) { this._visible = !!v; }
  get name() { return this._name; }
  set name(v: string) {
    if (this._tlKey) throw new IllegalOperationError('Error #2078: The name property of a Timeline-placed object cannot be modified.', 2078);
    this._name = String(v);
  }
  get parent(): DisplayObjectContainer | null { return this._parent; }
  get stage(): any {
    let o: DisplayObject | null = this;
    while (o) {
      if (o instanceof Stage) return o;
      o = o._parent;
    }
    return null;
  }
  get root(): any {
    const s = this.stage;
    if (!s) return this instanceof Stage ? this : null;
    let o: DisplayObject = this;
    while (o._parent && !(o._parent instanceof Stage)) o = o._parent;
    return o instanceof Stage ? o : o;
  }
  get loaderInfo(): LoaderInfo | null {
    const r = this.root;
    if (!r) return null;
    return ((r as any)._loaderInfo ??= new LoaderInfo(r));
  }
  get mouseX() {
    const c = this._ctx;
    return c ? this._fromStage(c.mouse.x, c.mouse.y)[0] : 0;
  }
  get mouseY() {
    const c = this._ctx;
    return c ? this._fromStage(c.mouse.x, c.mouse.y)[1] : 0;
  }
  get transform() { return new Transform(this); }
  set transform(t: Transform) {
    this._setMatrix(t._o._m, true);
    this._setColor(t._o._ct.clone(), true);
  }
  get filters(): any[] { return this._filters.map((f) => (f?.clone ? f.clone() : f)); }
  set filters(v: any[]) {
    this._filters = Array.isArray(v) ? v.map((f) => (f?.clone ? f.clone() : f)) : [];
  }
  get blendMode() { return this._blend; }
  set blendMode(v: string) { this._blend = String(v ?? 'normal'); }
  get mask(): DisplayObject | null { return this._mask; }
  set mask(v: DisplayObject | null) {
    if (this._mask) this._mask._maskOf = null;
    this._mask = v instanceof DisplayObject ? v : null;
    if (this._mask) this._mask._maskOf = this;
  }
  get scrollRect() { return this._scrollRect?.clone() ?? null; }
  set scrollRect(r: Rectangle | null) { this._scrollRect = r instanceof Rectangle ? r.clone() : null; }
  get cacheAsBitmap() { return this._cacheAsBitmap; }
  set cacheAsBitmap(v: boolean) { this._cacheAsBitmap = !!v; }
  get opaqueBackground() { return this._opaque; }
  set opaqueBackground(v: number | null) { this._opaque = v === null || v === undefined ? null : Number(v); }
  get scale9Grid() { return null; }
  set scale9Grid(_v: unknown) {}
  get accessibilityProperties() { return null; }
  set accessibilityProperties(_v: unknown) {}

  get width(): number {
    const b = this._boundsIn(this._m);
    return b ? b.w : 0;
  }
  set width(v: number) {
    const b = this._boundsIn(IDENTITY);
    if (!b || !b.w) return;
    const d = this._getDec();
    this._compose({ ...d, sx: Number(v) / b.w });
    this._scripted = true;
  }
  get height(): number {
    const b = this._boundsIn(this._m);
    return b ? b.h : 0;
  }
  set height(v: number) {
    const b = this._boundsIn(IDENTITY);
    if (!b || !b.h) return;
    const d = this._getDec();
    this._compose({ ...d, sy: Number(v) / b.h });
    this._scripted = true;
  }

  /** Local → stage matrix. */
  _toStageMatrix(): M {
    let m: M = this._m;
    for (let p = this._parent; p && !(p instanceof Stage); p = p._parent) m = mul(p._m, m);
    return m;
  }

  _toStage(x: number, y: number): [number, number] {
    return apply(this._toStageMatrix(), x, y);
  }

  _fromStage(x: number, y: number): [number, number] {
    return apply(invert(this._toStageMatrix()), x, y);
  }

  localToGlobal(p: Point) {
    const [x, y] = this._toStage(p.x, p.y);
    return new Point(x, y);
  }
  globalToLocal(p: Point) {
    const [x, y] = this._fromStage(p.x, p.y);
    return new Point(x, y);
  }
  local3DToGlobal(p: any) { return this.localToGlobal(new Point(p.x, p.y)); }

  getBounds(target: DisplayObject | null = null): Rectangle {
    const t = target ?? this;
    const m = mul(invert(t._toStageMatrix()), this._toStageMatrix());
    const b = this._boundsIn(m);
    return b ? new Rectangle(b.x, b.y, b.w, b.h) : new Rectangle(m[4], m[5], 0, 0);
  }
  getRect(target: DisplayObject | null = null): Rectangle {
    return this.getBounds(target);
  }

  hitTestObject(o: DisplayObject): boolean {
    if (!(o instanceof DisplayObject)) return false;
    return this.getBounds(this.stage ?? this.root ?? this).intersects(o.getBounds(this.stage ?? this.root ?? this));
  }

  hitTestPoint(x: unknown, y: unknown, shapeFlag: unknown = false): boolean {
    const sx = Number(x), sy = Number(y);
    if (!shapeFlag) {
      const b = this._boundsIn(this._toStageMatrix());
      return !!b && sx >= b.x && sy >= b.y && sx <= b.x + b.w && sy <= b.y + b.h;
    }
    const [lx, ly] = this._fromStage(sx, sy);
    return this._hitLocal(lx, ly, true);
  }

  // ------------------------------------------------------------ for subclasses

  /** Bounds of what it draws itself (its own coordinates), not its children. */
  _contentBox(): Box | null {
    return null;
  }

  /** Bounds of content and children with matrix m applied. */
  _boundsIn(m: M): Box | null {
    const b = new BoxBuilder();
    b.addBox(this._contentBox(), m);
    return b.box();
  }

  /** Content at a point of its own coordinates. */
  _hitContent(_x: number, _y: number): boolean {
    return false;
  }

  /** Content or children at a point of its own coordinates. */
  _hitLocal(x: number, y: number, _shape: boolean): boolean {
    if (this._scrollRect) {
      const r = this._scrollRect;
      if (x < 0 || y < 0 || x > r.width || y > r.height) return false;
      x += r.x;
      y += r.y;
    }
    return this._hitContent(x, y);
  }

  /** Draws its content (and children) in its own coordinates. */
  _draw(_g: G, _st: DrawState) {}

  /** The timeline element it came from changed (a tween, a new keyframe). */
  _fromElement(el: AnimElement, _offset: number) {
    if (this._scripted) return;
    const m = (el as any).matrix as M | undefined;
    if (m) this._setMatrix(m, false);
    if (el.kind === 'instance') {
      const cx = colorTransformOf(el);
      const ct = cx ? new ColorTransform(cx[0], cx[1], cx[2], el.alpha ?? 1, cx[3], cx[4], cx[5], 0) : new ColorTransform(1, 1, 1, el.alpha ?? 1);
      this._setColor(ct, false);
      this._blend = el.blend === 'hard-light' ? 'hardlight' : el.blend ?? 'normal';
      this._filters = fromAnimFilters(el.filters);
    }
  }

  toString() {
    return `[object ${(this.constructor as any).$$fullName?.split('.').pop() ?? this.constructor.name}]`;
  }
}

export class InteractiveObject extends DisplayObject {
  _mouseEnabled = true;
  _doubleClick = false;
  _tabEnabled = false;
  _tabIndex = -1;
  _focusRect: unknown = null;
  constructor() {
    super();
    if (new.target === InteractiveObject) throw new ArgumentError('Error #2012: InteractiveObject class cannot be instantiated.', 2012);
  }
  get mouseEnabled() { return this._mouseEnabled; }
  set mouseEnabled(v: boolean) { this._mouseEnabled = !!v; }
  get doubleClickEnabled() { return this._doubleClick; }
  set doubleClickEnabled(v: boolean) { this._doubleClick = !!v; }
  get tabEnabled() { return this._tabEnabled; }
  set tabEnabled(v: boolean) { this._tabEnabled = !!v; }
  get tabIndex() { return this._tabIndex; }
  set tabIndex(v: number) { this._tabIndex = Number(v) | 0; }
  get focusRect() { return this._focusRect; }
  set focusRect(v: unknown) { this._focusRect = v; }
  get contextMenu() { return null; }
  set contextMenu(_v: unknown) {}
  get needsSoftKeyboard() { return false; }
  set needsSoftKeyboard(_v: boolean) {}
  requestSoftKeyboard() { return false; }
}

// ---------------------------------------------------------------- containers

export class DisplayObjectContainer extends InteractiveObject {
  _children: DisplayObject[] = [];
  _mouseChildren = true;
  _tabChildren = true;

  constructor() {
    super();
    if (new.target === DisplayObjectContainer) throw new ArgumentError('Error #2012: DisplayObjectContainer class cannot be instantiated.', 2012);
  }

  get numChildren() { return this._children.length; }
  get mouseChildren() { return this._mouseChildren; }
  set mouseChildren(v: boolean) { this._mouseChildren = !!v; }
  get tabChildren() { return this._tabChildren; }
  set tabChildren(v: boolean) { this._tabChildren = !!v; }
  get textSnapshot() { return null; }

  addChild(child: DisplayObject): DisplayObject {
    return this.addChildAt(child, child?._parent === this ? this._children.length - 1 : this._children.length);
  }

  addChildAt(child: DisplayObject, index: unknown): DisplayObject {
    if (!(child instanceof DisplayObject)) throw new AS3TypeError('Error #2007: Parameter child must be non-null.', 2007);
    if (child === this) throw new ArgumentError('Error #2024: An object cannot be added as a child of itself.', 2024);
    for (let p: DisplayObject | null = this; p; p = p._parent) if (p === child) throw new ArgumentError('Error #2150: An object cannot be added as a child to one of it\'s children (or children\'s children, etc.).', 2150);
    if (child instanceof Stage) throw new IllegalOperationError('Error #2069: The Stage class does not implement this property or method.', 2069);
    let i = Number(index) | 0;
    if (child._parent === this) {
      const cur = this._children.indexOf(child);
      if (i < 0 || i >= this._children.length) throw new AS3RangeError('Error #2006: The supplied index is out of bounds.', 2006);
      this._children.splice(cur, 1);
      this._children.splice(i, 0, child);
      return child;
    }
    if (i < 0 || i > this._children.length) throw new AS3RangeError('Error #2006: The supplied index is out of bounds.', 2006);
    if (child._parent) child._parent.removeChild(child);
    this._children.splice(i, 0, child);
    child._parent = this;
    child.dispatchEvent(new Event(Event.ADDED, true));
    if (this.stage) addedToStage(child);
    return child;
  }

  removeChild(child: DisplayObject): DisplayObject {
    if (!(child instanceof DisplayObject)) throw new AS3TypeError('Error #2007: Parameter child must be non-null.', 2007);
    const i = this._children.indexOf(child);
    if (i < 0) throw new ArgumentError('Error #2025: The supplied DisplayObject must be a child of the caller.', 2025);
    return this.removeChildAt(i);
  }

  removeChildAt(index: unknown): DisplayObject {
    const i = Number(index) | 0;
    const child = this._children[i];
    if (!child) throw new AS3RangeError('Error #2006: The supplied index is out of bounds.', 2006);
    child.dispatchEvent(new Event(Event.REMOVED, true));
    if (this.stage) removedFromStage(child);
    const at = this._children.indexOf(child);
    if (at >= 0) this._children.splice(at, 1);
    child._parent = null;
    const c = this._ctx ?? child._ctx;
    if (c?.focus === child || (c?.focus && isInside(c.focus, child))) c?.setFocus(null);
    return child;
  }

  removeChildren(begin: unknown = 0, end: unknown = 0x7fffffff) {
    const b = Number(begin) | 0, e = Math.min(Number(end) | 0, this._children.length - 1);
    if (b < 0 || (this._children.length && b > this._children.length - 1 && b !== 0)) throw new AS3RangeError('Error #2006: The supplied index is out of bounds.', 2006);
    for (let i = e; i >= b; i--) this.removeChildAt(i);
  }

  getChildAt(index: unknown): DisplayObject {
    const c = this._children[Number(index) | 0];
    if (!c) throw new AS3RangeError('Error #2006: The supplied index is out of bounds.', 2006);
    return c;
  }

  getChildByName(name: unknown): DisplayObject | null {
    return this._children.find((c) => c._name === String(name)) ?? null;
  }

  getChildIndex(child: DisplayObject): number {
    const i = this._children.indexOf(child);
    if (i < 0) throw new ArgumentError('Error #2025: The supplied DisplayObject must be a child of the caller.', 2025);
    return i;
  }

  setChildIndex(child: DisplayObject, index: unknown) {
    const cur = this.getChildIndex(child);
    const i = Number(index) | 0;
    if (i < 0 || i >= this._children.length) throw new AS3RangeError('Error #2006: The supplied index is out of bounds.', 2006);
    this._children.splice(cur, 1);
    this._children.splice(i, 0, child);
  }

  swapChildren(a: DisplayObject, b: DisplayObject) {
    this.swapChildrenAt(this.getChildIndex(a), this.getChildIndex(b));
  }

  swapChildrenAt(i: unknown, j: unknown) {
    const a = Number(i) | 0, b = Number(j) | 0;
    if (!this._children[a] || !this._children[b]) throw new AS3RangeError('Error #2006: The supplied index is out of bounds.', 2006);
    [this._children[a], this._children[b]] = [this._children[b], this._children[a]];
  }

  contains(child: DisplayObject): boolean {
    for (let o: DisplayObject | null = child; o; o = o._parent) if (o === this) return true;
    return false;
  }

  getObjectsUnderPoint(p: Point): DisplayObject[] {
    const out: DisplayObject[] = [];
    const walk = (c: DisplayObjectContainer) => {
      for (const k of c._children) {
        if (!k._visible) continue;
        if (k.hitTestPoint(p.x, p.y, true)) out.push(k);
        if (k instanceof DisplayObjectContainer) walk(k);
      }
    };
    walk(this);
    return out;
  }

  areInaccessibleObjectsUnderPoint() {
    return false;
  }

  stopAllMovieClips() {
    const walk = (o: DisplayObject) => {
      if (o instanceof MovieClip) o.stop();
      if (o instanceof DisplayObjectContainer) o._children.forEach(walk);
    };
    walk(this);
  }

  _boundsIn(m: M): Box | null {
    const b = new BoxBuilder();
    b.addBox(this._contentBox(), m);
    for (const k of this._children) {
      if (!k._visible || k._maskOf || k._clipMasker) continue;
      const kb = k._boundsIn(mul(m, k._m));
      if (kb) {
        b.add(kb.x, kb.y);
        b.add(kb.x + kb.w, kb.y + kb.h);
      }
    }
    return b.box();
  }

  _hitLocal(x: number, y: number, shape: boolean): boolean {
    if (this._scrollRect) {
      const r = this._scrollRect;
      if (x < 0 || y < 0 || x > r.width || y > r.height) return false;
      x += r.x;
      y += r.y;
    }
    if (this._hitContent(x, y)) return true;
    for (let i = this._children.length - 1; i >= 0; i--) {
      const k = this._children[i];
      if (!k._visible || k._maskOf || k._clipMasker) continue;
      const [lx, ly] = apply(invert(k._m), x, y);
      if (k._hitLocal(lx, ly, shape) && maskAllows(this, k, x, y)) return true;
    }
    return false;
  }

  _draw(g: G, st: DrawState) {
    drawChildren(g, this._children, st);
  }
}

/** A child under a timeline mask layer is only there where the mask has content. */
function maskAllows(parent: DisplayObjectContainer, k: DisplayObject, x: number, y: number): boolean {
  if (k._mask) {
    const [sx, sy] = parent._toStage(x, y);
    if (!k._mask.hitTestPoint(sx, sy, true)) return false;
  }
  if (!k._clipGroup) return true;
  for (const m of parent._children) {
    if (m._clipMasker !== k._clipGroup) continue;
    const [lx, ly] = apply(invert(m._m), x, y);
    if (m._hitLocal(lx, ly, true)) return true;
  }
  return false;
}

function isInside(o: DisplayObject, of: DisplayObject): boolean {
  for (let p: DisplayObject | null = o; p; p = p._parent) if (p === of) return true;
  return false;
}

function addedToStage(o: DisplayObject) {
  o.dispatchEvent(new Event(Event.ADDED_TO_STAGE));
  if (o instanceof DisplayObjectContainer) for (const k of [...o._children]) addedToStage(k);
}

function removedFromStage(o: DisplayObject) {
  o.dispatchEvent(new Event(Event.REMOVED_FROM_STAGE));
  if (o instanceof DisplayObjectContainer) for (const k of [...o._children]) removedFromStage(k);
}

// ---------------------------------------------------------------- Sprite, Shape

export class Sprite extends DisplayObjectContainer {
  _graphics: Graphics | null = null;
  _buttonMode = false;
  _handCursor = true;
  _hitArea: Sprite | null = null;
  _dropTarget: DisplayObject | null = null;
  _soundTransform: unknown = null;

  get graphics(): Graphics {
    return (this._graphics ??= new Graphics());
  }
  get buttonMode() { return this._buttonMode; }
  set buttonMode(v: boolean) { this._buttonMode = !!v; }
  get useHandCursor() { return this._handCursor; }
  set useHandCursor(v: boolean) { this._handCursor = !!v; }
  get hitArea() { return this._hitArea; }
  set hitArea(v: Sprite | null) { this._hitArea = v instanceof Sprite ? v : null; }
  get dropTarget() { return this._dropTarget; }
  get soundTransform() { return this._soundTransform; }
  set soundTransform(v: unknown) { this._soundTransform = v; }

  startDrag(lockCenter: unknown = false, bounds: unknown = null) {
    const c = this._ctx;
    if (!c) return;
    const [mx, my] = this._parent ? this._parent._fromStage(c.mouse.x, c.mouse.y) : [c.mouse.x, c.mouse.y];
    c.dragging = { obj: this, lockCenter: !!lockCenter, bounds: bounds instanceof Rectangle ? bounds.clone() : null, dx: lockCenter ? 0 : this.x - mx, dy: lockCenter ? 0 : this.y - my };
  }

  stopDrag() {
    const c = this._ctx;
    if (c?.dragging?.obj === this) c.dragging = null;
  }

  startTouchDrag(_id: unknown, lockCenter: unknown = false, bounds: unknown = null) {
    this.startDrag(lockCenter, bounds);
  }
  stopTouchDrag(_id: unknown) {
    this.stopDrag();
  }

  _contentBox(): Box | null {
    return this._graphics?._box() ?? null;
  }

  _hitContent(x: number, y: number): boolean {
    return !!this._graphics && hitPaths(this._graphics._list(), x, y, 1);
  }

  _draw(g: G, st: DrawState) {
    if (this._graphics) drawPaths(g, this._graphics._list(), st.env);
    drawChildren(g, this._children, st);
  }
}

export class Shape extends DisplayObject {
  _graphics: Graphics | null = null;
  get graphics(): Graphics {
    return (this._graphics ??= new Graphics());
  }
  _contentBox(): Box | null {
    return this._graphics?._box() ?? null;
  }
  _hitContent(x: number, y: number): boolean {
    return !!this._graphics && hitPaths(this._graphics._list(), x, y, 1);
  }
  _draw(g: G, st: DrawState) {
    if (this._graphics) drawPaths(g, this._graphics._list(), st.env);
  }
}

/** A shape, group, static text or graphic symbol from a timeline (drawn like the editor draws it). */
export class TimelineItem extends Shape {
  _el: AnimElement;
  _offset = 0;
  _bare: AnimElement;
  constructor(el: AnimElement, offset: number) {
    super();
    this._el = el;
    this._bare = bare(el);
    this._offset = offset;
  }
  _fromElement(el: AnimElement, offset: number) {
    super._fromElement(el, offset);
    if (el !== this._el) {
      this._el = el;
      this._bare = bare(el);
    }
    this._offset = offset;
  }
  _contentBox(): Box | null {
    const c = this._ctx;
    if (!c) return null;
    return elementBounds(c.anim, this._bare, this._offset, IDENTITY, c.env);
  }
  _hitContent(x: number, y: number): boolean {
    const c = this._ctx;
    if (!c) return false;
    if (this._bare.kind === 'text') {
      const b = this._contentBox();
      return !!b && x >= b.x && y >= b.y && x <= b.x + b.w && y <= b.y + b.h;
    }
    return hitElement(c.anim, this._bare, this._offset, IDENTITY, x, y, c.env, 0);
  }
  _draw(g: G, st: DrawState) {
    drawItem(g, st.anim, { el: this._bare, offset: this._offset, key: null as any, tweened: false }, st.env, `/${this._tlKey ?? this._name}`, st.depth, null);
  }
}

/** The element without its placement and colour (the display object has those). */
function bare(el: AnimElement): AnimElement {
  if (el.kind === 'instance') return { ...el, matrix: IDENTITY, alpha: 1, tint: undefined, brightness: undefined, cx: undefined, filters: undefined, blend: undefined };
  if ('matrix' in el) return { ...el, matrix: IDENTITY } as AnimElement;
  return el;
}

// ---------------------------------------------------------------- Bitmap, BitmapData

let bitmapIds = 0;
/** BitmapData by id (bitmap fills name them like pictures). */
export const BITMAPS = new Map<string, WeakRef<BitmapData>>();

export class BitmapData extends AS3Object {
  _w: number;
  _h: number;
  _transparent: boolean;
  _canvas: HTMLCanvasElement | OffscreenCanvas;
  _g: OffscreenCanvasRenderingContext2D;
  /** Pixels being read or written one by one (flushed to the canvas before drawing). */
  _img: ImageData | null = null;
  _imgDirty = false;
  _id: string;
  _asset: string | null = null;
  _disposed = false;

  constructor(width: unknown, height: unknown, transparent: unknown = true, fillColor: unknown = 0xffffffff) {
    super();
    const w = Number(width) | 0, h = Number(height) | 0;
    if (w <= 0 || h <= 0 || w > 16384 || h > 16384) throw new ArgumentError('Error #2015: Invalid BitmapData.', 2015);
    this._w = w;
    this._h = h;
    this._transparent = !!transparent;
    this._canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    this._g = this._canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
    const f = Number(fillColor) >>> 0;
    this._g.fillStyle = argb(this._transparent ? f : (f | 0xff000000) >>> 0);
    this._g.fillRect(0, 0, w, h);
    this._id = `bmd:${++bitmapIds}`;
    BITMAPS.set(this._id, new WeakRef(this));
  }

  static _fromImage(img: CanvasImageSource, w: number, h: number): BitmapData {
    const b = new BitmapData(Math.max(1, w), Math.max(1, h), true, 0);
    b._g.drawImage(img, 0, 0, w, h);
    return b;
  }

  get width() { return this._w; }
  get height() { return this._h; }
  get transparent() { return this._transparent; }
  get rect() { return new Rectangle(0, 0, this._w, this._h); }

  /** The canvas with any pixel changes applied. */
  _source(): CanvasImageSource {
    if (this._img && this._imgDirty) {
      this._g.putImageData(this._img, 0, 0);
      this._imgDirty = false;
    }
    return this._canvas as CanvasImageSource;
  }

  private pixels(): ImageData {
    if (!this._img) this._img = this._g.getImageData(0, 0, this._w, this._h);
    return this._img;
  }

  /** The canvas is about to be drawn on: pixel edits go in first, and the pixel copy is stale after. */
  _drawing() {
    this._source();
    this._img = null;
  }

  getPixel(x: unknown, y: unknown): number {
    const X = Number(x) | 0, Y = Number(y) | 0;
    if (X < 0 || Y < 0 || X >= this._w || Y >= this._h) return 0;
    const d = this.pixels().data, i = (Y * this._w + X) * 4;
    return (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
  }
  getPixel32(x: unknown, y: unknown): number {
    const X = Number(x) | 0, Y = Number(y) | 0;
    if (X < 0 || Y < 0 || X >= this._w || Y >= this._h) return 0;
    const d = this.pixels().data, i = (Y * this._w + X) * 4;
    return ((d[i + 3] << 24) | (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]) >>> 0;
  }
  setPixel(x: unknown, y: unknown, c: unknown) {
    const X = Number(x) | 0, Y = Number(y) | 0;
    if (X < 0 || Y < 0 || X >= this._w || Y >= this._h) return;
    const d = this.pixels().data, i = (Y * this._w + X) * 4, v = Number(c) >>> 0;
    d[i] = (v >> 16) & 255;
    d[i + 1] = (v >> 8) & 255;
    d[i + 2] = v & 255;
    d[i + 3] = 255;
    this._imgDirty = true;
  }
  setPixel32(x: unknown, y: unknown, c: unknown) {
    const X = Number(x) | 0, Y = Number(y) | 0;
    if (X < 0 || Y < 0 || X >= this._w || Y >= this._h) return;
    const d = this.pixels().data, i = (Y * this._w + X) * 4, v = Number(c) >>> 0;
    d[i] = (v >> 16) & 255;
    d[i + 1] = (v >> 8) & 255;
    d[i + 2] = v & 255;
    d[i + 3] = this._transparent ? (v >>> 24) & 255 : 255;
    this._imgDirty = true;
  }
  getVector(r: Rectangle): number[] {
    const out: number[] = [];
    for (let y = r.y | 0; y < ((r.y + r.height) | 0); y++) for (let x = r.x | 0; x < ((r.x + r.width) | 0); x++) out.push(this.getPixel32(x, y));
    return out;
  }
  setVector(r: Rectangle, v: number[]) {
    let i = 0;
    for (let y = r.y | 0; y < ((r.y + r.height) | 0); y++) for (let x = r.x | 0; x < ((r.x + r.width) | 0); x++) this.setPixel32(x, y, v[i++]);
  }
  fillRect(r: Rectangle, color: unknown) {
    this._drawing();
    const v = Number(color) >>> 0;
    this._g.save();
    this._g.globalCompositeOperation = 'copy';
    this._g.fillStyle = argb(this._transparent ? v : (v | 0xff000000) >>> 0);
    this._g.beginPath();
    this._g.rect(r.x, r.y, r.width, r.height);
    this._g.clip();
    this._g.fillRect(r.x, r.y, r.width, r.height);
    this._g.restore();
  }
  floodFill(x: unknown, y: unknown, color: unknown) {
    const X = Number(x) | 0, Y = Number(y) | 0;
    if (X < 0 || Y < 0 || X >= this._w || Y >= this._h) return;
    const target = this.getPixel32(X, Y), c = Number(color) >>> 0;
    if (target === c) return;
    const stack = [X + Y * this._w];
    const seen = new Uint8Array(this._w * this._h);
    while (stack.length) {
      const p = stack.pop()!;
      if (seen[p]) continue;
      seen[p] = 1;
      const px = p % this._w, py = (p / this._w) | 0;
      if (this.getPixel32(px, py) !== target) continue;
      this.setPixel32(px, py, c);
      if (px > 0) stack.push(p - 1);
      if (px < this._w - 1) stack.push(p + 1);
      if (py > 0) stack.push(p - this._w);
      if (py < this._h - 1) stack.push(p + this._w);
    }
  }
  copyPixels(src: BitmapData, r: Rectangle, dest: Point, _alphaBitmap: unknown = null, _alphaPoint: unknown = null, mergeAlpha: unknown = false) {
    const s = src._source();
    this._drawing();
    this._g.save();
    this._g.globalCompositeOperation = mergeAlpha ? 'source-over' : 'copy';
    this._g.beginPath();
    this._g.rect(dest.x, dest.y, r.width, r.height);
    this._g.clip();
    this._g.drawImage(s, r.x, r.y, r.width, r.height, dest.x, dest.y, r.width, r.height);
    this._g.restore();
  }
  copyChannel(src: BitmapData, r: Rectangle, dest: Point, from: unknown, to: unknown) {
    const ch = (c: number) => (c === 1 ? 0 : c === 2 ? 1 : c === 4 ? 2 : 3);
    const a = ch(Number(from)), b = ch(Number(to));
    for (let y = 0; y < r.height; y++) {
      for (let x = 0; x < r.width; x++) {
        const v = src.getPixel32(r.x + x, r.y + y);
        const comps = [(v >> 16) & 255, (v >> 8) & 255, v & 255, v >>> 24];
        const t = this.getPixel32(dest.x + x, dest.y + y);
        const tc = [(t >> 16) & 255, (t >> 8) & 255, t & 255, t >>> 24];
        tc[b] = comps[a];
        this.setPixel32(dest.x + x, dest.y + y, ((tc[3] << 24) | (tc[0] << 16) | (tc[1] << 8) | tc[2]) >>> 0);
      }
    }
  }
  draw(source: unknown, matrix: unknown = null, colorTransform: unknown = null, blendMode: unknown = null, clipRect: unknown = null, smoothing: unknown = false) {
    this._drawing();
    const g = this._g;
    g.save();
    if (clipRect instanceof Rectangle) {
      g.beginPath();
      g.rect(clipRect.x, clipRect.y, clipRect.width, clipRect.height);
      g.clip();
    }
    if (matrix instanceof Matrix) g.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty);
    g.imageSmoothingEnabled = !!smoothing;
    if (blendMode) g.globalCompositeOperation = ({ add: 'lighter', multiply: 'multiply', screen: 'screen', difference: 'difference', erase: 'destination-out', overlay: 'overlay', darken: 'darken', lighten: 'lighten', hardlight: 'hard-light' } as Record<string, GlobalCompositeOperation>)[String(blendMode)] ?? 'source-over';
    if (colorTransform instanceof ColorTransform) g.globalAlpha = Math.max(0, Math.min(1, colorTransform.alphaMultiplier));
    if (source instanceof BitmapData) g.drawImage(source._source(), 0, 0);
    else if (source instanceof DisplayObject) {
      const c = source._ctx ?? ctxOrNull();
      if (c) {
        const st: DrawState = { env: c.env, anim: c.anim, depth: 40, stageTf: new DOMMatrix([g.getTransform().a, g.getTransform().b, g.getTransform().c, g.getTransform().d, g.getTransform().e, g.getTransform().f]), scale: 1, now: c.time, focus: null };
        // Drawn in its own coordinates (not its placement), as Flash does.
        const saved = source._m;
        source._m = [1, 0, 0, 1, 0, 0];
        try {
          drawObject(g, source, st);
        } finally {
          source._m = saved;
        }
      }
    }
    g.restore();
  }
  colorTransform(r: Rectangle, ct: ColorTransform) {
    const d = this.pixels().data;
    for (let y = Math.max(0, r.y | 0); y < Math.min(this._h, (r.y + r.height) | 0); y++) {
      for (let x = Math.max(0, r.x | 0); x < Math.min(this._w, (r.x + r.width) | 0); x++) {
        const i = (y * this._w + x) * 4;
        d[i] = d[i] * ct.redMultiplier + ct.redOffset;
        d[i + 1] = d[i + 1] * ct.greenMultiplier + ct.greenOffset;
        d[i + 2] = d[i + 2] * ct.blueMultiplier + ct.blueOffset;
        d[i + 3] = d[i + 3] * ct.alphaMultiplier + ct.alphaOffset;
      }
    }
    this._imgDirty = true;
  }
  applyFilter(src: BitmapData, r: Rectangle, dest: Point, filter: any) {
    if (filter?._kind === 'blur') {
      this._drawing();
      const b = (Number(filter.blurX) + Number(filter.blurY)) / 4;
      this._g.save();
      (this._g as any).filter = `blur(${b}px)`;
      this._g.globalCompositeOperation = 'copy';
      this._g.drawImage(src._source(), r.x, r.y, r.width, r.height, dest.x, dest.y, r.width, r.height);
      this._g.restore();
      return;
    }
    this.copyPixels(src, r, dest);
    if (filter?._kind === 'colorMatrix') {
      const m = filter.matrix as number[];
      const d = this.pixels().data;
      for (let i = 0; i < d.length; i += 4) {
        const [R, G, B, A] = [d[i], d[i + 1], d[i + 2], d[i + 3]];
        d[i] = m[0] * R + m[1] * G + m[2] * B + m[3] * A + m[4];
        d[i + 1] = m[5] * R + m[6] * G + m[7] * B + m[8] * A + m[9];
        d[i + 2] = m[10] * R + m[11] * G + m[12] * B + m[13] * A + m[14];
        d[i + 3] = m[15] * R + m[16] * G + m[17] * B + m[18] * A + m[19];
      }
      this._imgDirty = true;
    }
  }
  generateFilterRect(r: Rectangle, _f: unknown) {
    return r.clone();
  }
  noise(seed: unknown, low: unknown = 0, high: unknown = 255, channels: unknown = 7, gray: unknown = false) {
    let s = (Number(seed) | 0) || 1;
    const rnd = () => ((s = (Math.imul(s, 16807) % 2147483647) | 0), (s & 0x7fffffff) / 2147483647);
    const lo = Number(low) | 0, hi = Number(high) | 0, ch = Number(channels) | 0;
    const d = this.pixels().data;
    for (let i = 0; i < d.length; i += 4) {
      const v = () => lo + Math.floor(rnd() * (hi - lo + 1));
      if (gray) {
        const g = v();
        d[i] = d[i + 1] = d[i + 2] = g;
      } else {
        d[i] = ch & 1 ? v() : 0;
        d[i + 1] = ch & 2 ? v() : 0;
        d[i + 2] = ch & 4 ? v() : 0;
      }
      d[i + 3] = ch & 8 ? v() : 255;
    }
    this._imgDirty = true;
  }
  perlinNoise(baseX: unknown, baseY: unknown, octaves: unknown, seed: unknown, stitch: unknown, _fractal: unknown, channels: unknown = 7, gray: unknown = false) {
    const bx = Math.max(1, Number(baseX)), by = Math.max(1, Number(baseY)), oct = Math.max(1, Number(octaves) | 0), sd = Number(seed) | 0;
    void stitch;
    const hash = (x: number, y: number, c: number) => {
      let h = (x * 374761393 + y * 668265263 + c * 2147483647 + sd * 1442695041) | 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
    };
    const smooth = (t: number) => t * t * (3 - 2 * t);
    const noise = (x: number, y: number, c: number) => {
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = smooth(x - x0), fy = smooth(y - y0);
      const a = hash(x0, y0, c), b = hash(x0 + 1, y0, c), cc = hash(x0, y0 + 1, c), d = hash(x0 + 1, y0 + 1, c);
      return a + (b - a) * fx + (cc - a) * fy + (a - b - cc + d) * fx * fy;
    };
    const ch = Number(channels) | 0;
    const d = this.pixels().data;
    for (let y = 0; y < this._h; y++) {
      for (let x = 0; x < this._w; x++) {
        const val = (c: number) => {
          let v = 0, amp = 1, tot = 0, f = 1;
          for (let o = 0; o < oct; o++) {
            v += noise((x / bx) * f, (y / by) * f, c) * amp;
            tot += amp;
            amp /= 2;
            f *= 2;
          }
          return Math.round((v / tot) * 255);
        };
        const i = (y * this._w + x) * 4;
        if (gray) d[i] = d[i + 1] = d[i + 2] = val(0);
        else {
          d[i] = ch & 1 ? val(0) : 0;
          d[i + 1] = ch & 2 ? val(1) : 0;
          d[i + 2] = ch & 4 ? val(2) : 0;
        }
        d[i + 3] = ch & 8 ? val(3) : 255;
      }
    }
    this._imgDirty = true;
  }
  scroll(dx: unknown, dy: unknown) {
    this._drawing();
    const copy = this._g.getImageData(0, 0, this._w, this._h);
    this._g.putImageData(copy, Number(dx) | 0, Number(dy) | 0);
  }
  threshold(src: BitmapData, r: Rectangle, dest: Point, op: unknown, threshold: unknown, color: unknown = 0, mask: unknown = 0xffffffff, copySource: unknown = false): number {
    let count = 0;
    const t = Number(threshold) >>> 0, msk = Number(mask) >>> 0, c = Number(color) >>> 0;
    const test = (v: number) => {
      const a = (v & msk) >>> 0, b = (t & msk) >>> 0;
      switch (String(op)) {
        case '<': return a < b;
        case '<=': return a <= b;
        case '>': return a > b;
        case '>=': return a >= b;
        case '==': return a === b;
        case '!=': return a !== b;
      }
      return false;
    };
    for (let y = 0; y < r.height; y++) {
      for (let x = 0; x < r.width; x++) {
        const v = src.getPixel32(r.x + x, r.y + y);
        if (test(v)) {
          this.setPixel32(dest.x + x, dest.y + y, c);
          count++;
        } else if (copySource) this.setPixel32(dest.x + x, dest.y + y, v);
      }
    }
    return count;
  }
  getColorBoundsRect(mask: unknown, color: unknown, findColor: unknown = true): Rectangle {
    const msk = Number(mask) >>> 0, col = Number(color) >>> 0;
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let y = 0; y < this._h; y++) {
      for (let x = 0; x < this._w; x++) {
        const hit = ((this.getPixel32(x, y) & msk) >>> 0) === ((col & msk) >>> 0);
        if (hit === !!findColor) {
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x);
          y1 = Math.max(y1, y);
        }
      }
    }
    return x1 < 0 ? new Rectangle() : new Rectangle(x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  }
  hitTest(first: Point, alpha: unknown, second: unknown, _secondPoint: unknown = null, _secondAlpha: unknown = 1): boolean {
    if (second instanceof Point) return (this.getPixel32(second.x - first.x, second.y - first.y) >>> 24) >= (Number(alpha) >>> 0);
    if (second instanceof Rectangle) {
      for (let y = 0; y < second.height; y++) for (let x = 0; x < second.width; x++) if ((this.getPixel32(second.x + x - first.x, second.y + y - first.y) >>> 24) >= (Number(alpha) >>> 0)) return true;
    }
    return false;
  }
  clone(): BitmapData {
    const b = new BitmapData(this._w, this._h, this._transparent, 0);
    b._g.globalCompositeOperation = 'copy';
    b._g.drawImage(this._source(), 0, 0);
    b._g.globalCompositeOperation = 'source-over';
    return b;
  }
  compare(other: BitmapData): unknown {
    if (other._w !== this._w) return -3;
    if (other._h !== this._h) return -4;
    for (let y = 0; y < this._h; y++) for (let x = 0; x < this._w; x++) if (this.getPixel32(x, y) !== other.getPixel32(x, y)) return new BitmapData(this._w, this._h, true, 0);
    return 0;
  }
  merge(src: BitmapData, r: Rectangle, dest: Point, rm: unknown, gm: unknown, bm: unknown, am: unknown) {
    const mm = [Number(rm), Number(gm), Number(bm), Number(am)].map((v) => v / 256);
    for (let y = 0; y < r.height; y++) {
      for (let x = 0; x < r.width; x++) {
        const s = src.getPixel32(r.x + x, r.y + y), d = this.getPixel32(dest.x + x, dest.y + y);
        const sc = [(s >> 16) & 255, (s >> 8) & 255, s & 255, s >>> 24], dc = [(d >> 16) & 255, (d >> 8) & 255, d & 255, d >>> 24];
        const o = dc.map((v, i) => Math.round(sc[i] * mm[i] + v * (1 - mm[i])));
        this.setPixel32(dest.x + x, dest.y + y, ((o[3] << 24) | (o[0] << 16) | (o[1] << 8) | o[2]) >>> 0);
      }
    }
  }
  lock() {}
  unlock(_r: unknown = null) {
    this._source();
  }
  dispose() {
    this._disposed = true;
    BITMAPS.delete(this._id);
  }
  histogram(_r: unknown = null): number[][] {
    const h = [0, 1, 2, 3].map(() => new Array(256).fill(0));
    const d = this.pixels().data;
    for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 4; c++) h[c][d[i + c]]++;
    return h;
  }
}

const argb = (v: number) => `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${((v >>> 24) & 255) / 255})`;

export class Bitmap extends DisplayObject {
  _bd: BitmapData | null;
  _smoothing: boolean;
  _snapping: string;
  /** Timeline pictures: drawn straight from the exhibit's picture. */
  _asset: { id: string; w: number; h: number } | null = null;
  constructor(bitmapData: unknown = null, pixelSnapping: unknown = 'auto', smoothing: unknown = false) {
    super();
    this._bd = bitmapData instanceof BitmapData ? bitmapData : null;
    this._snapping = String(pixelSnapping);
    this._smoothing = !!smoothing;
  }
  get bitmapData(): BitmapData | null {
    if (!this._bd && this._asset) {
      const img = this._ctx?.env.image(this._asset.id);
      if (img) this._bd = BitmapData._fromImage(img, this._asset.w, this._asset.h);
    }
    return this._bd;
  }
  set bitmapData(v: BitmapData | null) {
    this._bd = v instanceof BitmapData ? v : null;
    this._asset = null;
  }
  get smoothing() { return this._smoothing; }
  set smoothing(v: boolean) { this._smoothing = !!v; }
  get pixelSnapping() { return this._snapping; }
  set pixelSnapping(v: string) { this._snapping = String(v); }
  _size(): [number, number] {
    if (this._bd) return [this._bd._w, this._bd._h];
    if (this._asset) return [this._asset.w, this._asset.h];
    return [0, 0];
  }
  _contentBox(): Box | null {
    const [w, h] = this._size();
    return w || h ? { x: 0, y: 0, w, h } : null;
  }
  _hitContent(x: number, y: number): boolean {
    const [w, h] = this._size();
    return x >= 0 && y >= 0 && x <= w && y <= h;
  }
  _draw(g: G, st: DrawState) {
    const smooth = g.imageSmoothingEnabled;
    g.imageSmoothingEnabled = this._smoothing || !!this._asset;
    if (this._bd && !this._bd._disposed) g.drawImage(this._bd._source(), 0, 0);
    else if (this._asset) {
      const img = st.env.image(this._asset.id);
      if (img) g.drawImage(img, 0, 0, this._asset.w, this._asset.h);
    }
    g.imageSmoothingEnabled = smooth;
  }
}

// ---------------------------------------------------------------- MovieClip

export class FrameLabel extends AS3Object {
  constructor(public _n: string, public _f: number) {
    super();
  }
  get name() { return this._n; }
  get frame() { return this._f; }
}

export class Scene extends AS3Object {
  constructor(public _n: string, public _labels: FrameLabel[], public _frames: number) {
    super();
  }
  get name() { return this._n; }
  get labels() { return [...this._labels]; }
  get numFrames() { return this._frames; }
}

type Scripts = NonNullable<ReturnType<AS3Context['scriptsFor']>>;

export class MovieClip extends Sprite {
  _tl: AnimTimeline | null = null;
  _tlId: string | null = null;
  _frame = 0;
  _playing = true;
  _scripts: Scripts | null = null;
  _slots = new Map<string, DisplayObject>();
  _frameScripts = new Map<number, Function>();
  _enabled = true;
  _trackAsMenu = false;
  /** Frame whose scripts are waiting to run (−1: none). */
  _queued = -1;
  _bornTick = -1;

  constructor() {
    super();
    const c = this._ctx;
    const t = c?.timelineFor(new.target);
    if (t) this._attach(t);
  }

  _attach(t: { id: string; tl: AnimTimeline; kind?: string }) {
    this._tl = t.tl;
    this._tlId = t.id;
    this._frame = 0;
    this._playing = true;
    const c = this._ctx!;
    this._bornTick = (c as any).frameNo ?? -1;
    this._scripts = c.scriptsFor(t.id);
    if (this._scripts) this._scripts.install(this);
    // The main timeline is on the stage before its class's constructor runs (stage works there).
    if (t.kind === 'main' && c.stage && !this._parent) c.stage.addChildAt(this, 0);
    this._place(0);
    this._enter();
  }

  get currentFrame() { return this._frame + 1; }
  get totalFrames() { return this._tl ? frameCount(this._tl) : 1; }
  get framesLoaded() { return this.totalFrames; }
  get currentLabel(): string | null { return this._tl ? currentLabel(this._tl, this._frame) || null : null; }
  get currentFrameLabel(): string | null {
    if (!this._tl) return null;
    return labels(this._tl).find((l) => l.at === this._frame)?.label ?? null;
  }
  get currentLabels(): FrameLabel[] {
    return this._tl ? labels(this._tl).map((l) => new FrameLabel(l.label, l.at + 1)) : [];
  }
  get currentScene() { return new Scene('Scene 1', this.currentLabels, this.totalFrames); }
  get scenes() { return [this.currentScene]; }
  get isPlaying() { return this._playing; }
  get enabled() { return this._enabled; }
  set enabled(v: boolean) { this._enabled = !!v; }
  get trackAsMenu() { return this._trackAsMenu; }
  set trackAsMenu(v: boolean) { this._trackAsMenu = !!v; }

  play() { this._playing = true; }
  stop() { this._playing = false; }
  gotoAndPlay(frame: unknown, _scene: unknown = null) {
    this._goto(frame);
    this._playing = true;
  }
  gotoAndStop(frame: unknown, _scene: unknown = null) {
    this._goto(frame);
    this._playing = false;
  }
  nextFrame() {
    if (this._frame + 1 < this.totalFrames) this._goto(this._frame + 2);
    this._playing = false;
  }
  prevFrame() {
    if (this._frame > 0) this._goto(this._frame);
    this._playing = false;
  }
  nextScene() {}
  prevScene() {}
  /** addFrameScript(frame0, fn, frame0, fn …): functions run when the playhead enters those frames. */
  addFrameScript(...args: unknown[]) {
    for (let i = 0; i + 1 < args.length; i += 2) {
      const f = Number(args[i]) | 0, fn = args[i + 1];
      if (typeof fn === 'function') this._frameScripts.set(f, fn);
      else this._frameScripts.delete(f);
    }
  }

  _goto(target: unknown) {
    if (!this._tl) return;
    const f = typeof target === 'string' ? resolveFrame(this._tl, target) : resolveFrame(this._tl, Number(target));
    if (f < 0) throw new ArgumentError(`Error #2109: Frame label ${target} not found in scene Scene 1.`, 2109);
    const to = Math.min(f, this.totalFrames - 1);
    if (to === this._frame) return;
    this._frame = to;
    this._place(to);
    this._enter();
  }

  /** One frame on (the player calls this for playing clips). */
  _advance(loop = true) {
    if (!this._tl || !this._playing) return;
    const total = this.totalFrames;
    let next = this._frame + 1;
    if (next >= total) {
      if (!loop) {
        this._playing = false;
        return;
      }
      next = 0;
    }
    if (next === this._frame) return;
    this._frame = next;
    this._place(next);
    this._enter();
  }

  /** The frame's scripts will run (after the current script, or in the frame's script phase). */
  _enter() {
    this._queued = this._frame;
    this._ctx?.queueScript(this);
  }

  /** Runs the scripts of the queued frame. */
  _runScripts() {
    const f = this._queued;
    this._queued = -1;
    if (f < 0 || f !== this._frame || !this._tl) return;
    const c = this._ctx!;
    const fs = this._scripts?.frames;
    if (fs) {
      for (const layer of this._tl.layers) {
        const run = fs[`${layer.id}:${f}`];
        if (run) {
          try {
            run(this);
          } catch (e) {
            c.error(e, `frame ${f + 1}`);
          }
          if (this._frame !== f) return;
        }
      }
    }
    const extra = this._frameScripts.get(f);
    if (extra) {
      try {
        extra.call(this);
      } catch (e) {
        c.error(e, `frame ${f + 1}`);
      }
    }
  }

  // ------------------------------------------------------------ timeline placement

  /** Puts the timeline's content for a frame on the display list (keeping what stays, tweening it). */
  _place(frame: number) {
    const tl = this._tl, c = this._ctx;
    if (!tl || !c) return;
    const views = evalTimeline(tl, frame);
    const L = views.length;
    const seen = new Set<string>();
    // The mask layer above each layer (masked layers sit right under their mask).
    const maskOf = new Map<string, string>();
    for (let i = 0; i < L; i++) {
      const l = views[i].layer;
      if (l.kind === 'mask') for (let j = i + 1; j < L && views[j].layer.kind === 'masked'; j++) maskOf.set(views[j].layer.id, l.id);
    }
    for (let li = L - 1; li >= 0; li--) {
      const v = views[li];
      const layer = v.layer;
      if (layer.kind === 'guide') continue;
      v.items.forEach((it, ii) => {
        const key = `${layer.id}/${it.el.id}`;
        seen.add(key);
        const depth = (L - 1 - li) * 10000 + ii;
        let o = this._slots.get(key);
        if (o && (o._parent !== this || !fits(o, it.el, c))) {
          if (o._parent === this) this._removeTimelineChild(o);
          this._slots.delete(key);
          o = undefined;
        }
        if (!o) {
          o = makeChild(it.el, it.offset, c, this) ?? undefined;
          if (!o) return;
          o._tlKey = key;
          o._depth = depth;
          o._clipGroup = layer.kind === 'masked' ? maskOf.get(layer.id) ?? null : null;
          o._clipMasker = layer.kind === 'mask' ? layer.id : null;
          o._camFixed = !!layer.attached && this._tl === ctxOrNull()?.anim.timeline;
          o._fromElement(it.el, it.offset);
          this._slots.set(key, o);
          this._insertByDepth(o);
          const nm = (it.el as any).name as string | undefined;
          if (nm) {
            o._name = nm;
            (this as any)[nm] = o;
          }
          if (it.el.kind === 'instance' && it.el.onRelease && this._scripts?.buttons[it.el.id]) {
            const run = this._scripts.buttons[it.el.id], holder = this;
            o.addEventListener('click', (e: unknown) => run(holder, e));
          }
        } else {
          o._depth = depth;
          o._fromElement(it.el, it.offset);
        }
      });
    }
    for (const [key, o] of [...this._slots]) {
      if (seen.has(key)) continue;
      this._slots.delete(key);
      if (o._parent === this) this._removeTimelineChild(o);
    }
  }

  private _insertByDepth(o: DisplayObject) {
    const kids = this._children;
    let at = kids.length;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (k._tlKey && k._depth > o._depth) {
        at = i;
        break;
      }
    }
    this.addChildAt(o, at);
  }

  private _removeTimelineChild(o: DisplayObject) {
    this.removeChild(o);
    const nm = o._name;
    if (nm && (this as any)[nm] === o) (this as any)[nm] = null;
  }
}
(MovieClip as any).$$dynamic = true;

/** The object already on stage can show the new element (same kind and symbol). */
function fits(o: DisplayObject, el: AnimElement, c: AS3Context): boolean {
  if (el.kind === 'instance') {
    const sym = symbolOf(c.anim, el.symbol);
    if (!sym) return false;
    if (sym.kind === 'graphic') return o instanceof TimelineItem && (o._el as Inst).symbol === el.symbol;
    return (o as any)._symbol === el.symbol;
  }
  if (el.kind === 'text') return (el.name || el.variable ? (o as any)._isTextField === true : o instanceof TimelineItem);
  if (el.kind === 'bitmap') return o instanceof Bitmap && o._asset?.id === el.asset;
  return o instanceof TimelineItem && o._el.kind === el.kind;
}

/** Hooks the text field module fills in (it imports this one). */
export const hooks: { textField: ((el: Extract<AnimElement, { kind: 'text' }>, c: AS3Context) => DisplayObject) | null } = { textField: null };

/** A display object for a timeline element. */
function makeChild(el: AnimElement, offset: number, c: AS3Context, parent: MovieClip): DisplayObject | null {
  void parent;
  switch (el.kind) {
    case 'shape':
    case 'group':
      return new TimelineItem(el, offset);
    case 'text':
      if ((el.name || el.variable) && hooks.textField) return hooks.textField(el, c);
      return new TimelineItem(el, offset);
    case 'bitmap': {
      const b = new Bitmap(null, 'auto', true);
      b._asset = { id: el.asset, w: el.w, h: el.h };
      return b;
    }
    case 'instance': {
      const sym = symbolOf(c.anim, el.symbol);
      if (!sym) return null;
      if (sym.kind === 'graphic') return new TimelineItem(el, offset);
      return makeSymbol(sym, c);
    }
  }
}

/** A new instance of a library symbol (its linked class, or MovieClip / SimpleButton). */
export function makeSymbol(sym: AnimSymbol, c: AS3Context): DisplayObject {
  const linked = c.classForSymbol(sym) as any;
  const Cls = linked ?? (sym.kind === 'button' ? SimpleButton : MovieClip);
  c.pushTimeline({ cls: Cls, id: sym.id, tl: sym.timeline, symbol: sym.id, kind: sym.kind });
  let o: any;
  try {
    o = new Cls();
  } finally {
    c.dropTimeline(Cls);
  }
  o._symbol = sym.id;
  return o;
}

// ---------------------------------------------------------------- SimpleButton

export class SimpleButton extends InteractiveObject {
  _up: DisplayObject | null;
  _over: DisplayObject | null;
  _down: DisplayObject | null;
  _hit: DisplayObject | null;
  _enabled = true;
  _handCursor = true;
  _trackAsMenu = false;
  /** 0 up, 1 over, 2 down. */
  _state = 0;
  _symbol: string | null = null;
  _soundTransform: unknown = null;

  constructor(upState: unknown = null, overState: unknown = null, downState: unknown = null, hitTestState: unknown = null) {
    super();
    const as = (v: unknown) => (v instanceof DisplayObject ? v : null);
    this._up = as(upState);
    this._over = as(overState);
    this._down = as(downState);
    this._hit = as(hitTestState);
    const c = this._ctx;
    const t = c?.timelineFor(new.target);
    if (t && c) {
      // A button symbol: its first four frames are Up, Over, Down and Hit.
      const total = frameCount(t.tl);
      const frame = (i: number) => {
        c.pushTimeline({ cls: MovieClip, id: t.id, tl: t.tl, symbol: t.id, kind: 'buttonState' });
        let mc: MovieClip;
        try {
          mc = new MovieClip();
        } finally {
          c.dropTimeline(MovieClip);
        }
        mc._goto(Math.min(i, total - 1) + 1);
        mc.stop();
        (mc as any)._stateOf = this;
        return mc;
      };
      this._up = frame(0);
      this._over = total > 1 ? frame(1) : this._up;
      this._down = total > 2 ? frame(2) : this._over;
      this._hit = total > 3 ? frame(3) : this._up;
    }
  }
  get upState() { return this._up; }
  set upState(v: DisplayObject | null) { this._up = v; }
  get overState() { return this._over; }
  set overState(v: DisplayObject | null) { this._over = v; }
  get downState() { return this._down; }
  set downState(v: DisplayObject | null) { this._down = v; }
  get hitTestState() { return this._hit; }
  set hitTestState(v: DisplayObject | null) { this._hit = v; }
  get enabled() { return this._enabled; }
  set enabled(v: boolean) { this._enabled = !!v; }
  get useHandCursor() { return this._handCursor; }
  set useHandCursor(v: boolean) { this._handCursor = !!v; }
  get trackAsMenu() { return this._trackAsMenu; }
  set trackAsMenu(v: boolean) { this._trackAsMenu = !!v; }
  get soundTransform() { return this._soundTransform; }
  set soundTransform(v: unknown) { this._soundTransform = v; }

  _current(): DisplayObject | null {
    return (this._state === 2 ? this._down : this._state === 1 ? this._over : this._up) ?? this._up;
  }
  _contentBox(): Box | null {
    const s = this._current();
    return s ? s._boundsIn(s._m) : null;
  }
  _boundsIn(m: M): Box | null {
    const s = this._current();
    return s ? s._boundsIn(mul(m, s._m)) : null;
  }
  _hitLocal(x: number, y: number, _shape: boolean): boolean {
    const h = this._hit ?? this._up;
    if (!h || !this._enabled) return false;
    const [lx, ly] = apply(invert(h._m), x, y);
    return h._hitLocal(lx, ly, true);
  }
  _draw(g: G, st: DrawState) {
    const s = this._current();
    if (s) drawObject(g, s, st);
  }
}

// ---------------------------------------------------------------- Stage

export class Stage extends DisplayObjectContainer {
  /** The camera's stage → view matrix this frame (null without one). */
  _cam: M | null = null;
  _w: number;
  _h: number;
  _color: number;
  _scaleMode = 'showAll';
  _align = '';
  _quality = 'high';
  _displayState = 'normal';
  constructor(w: number, h: number, color: number) {
    super();
    this._w = w;
    this._h = h;
    this._color = color;
    this._name = 'stage';
  }
  get stageWidth() { return this._w; }
  set stageWidth(_v: number) {}
  get stageHeight() { return this._h; }
  set stageHeight(_v: number) {}
  get frameRate() { return this._ctx?.frameRate ?? 24; }
  set frameRate(v: number) { this._ctx?.setFrameRate(Number(v)); }
  get focus() { return this._ctx?.focus ?? null; }
  set focus(v: any) { this._ctx?.setFocus(v instanceof InteractiveObject ? v : null); }
  get color() { return this._color; }
  set color(v: number) { this._color = Number(v) >>> 0; }
  get scaleMode() { return this._scaleMode; }
  set scaleMode(v: string) { this._scaleMode = String(v); }
  get align() { return this._align; }
  set align(v: string) { this._align = String(v); }
  get quality() { return this._quality; }
  set quality(v: string) { this._quality = String(v); }
  get displayState() { return this._displayState; }
  set displayState(v: string) { this._displayState = String(v); }
  get fullScreenWidth() { return this._w; }
  get fullScreenHeight() { return this._h; }
  get fullScreenSourceRect() { return null; }
  set fullScreenSourceRect(_v: unknown) {}
  get stageFocusRect() { return false; }
  set stageFocusRect(_v: boolean) {}
  get showDefaultContextMenu() { return false; }
  set showDefaultContextMenu(_v: boolean) {}
  get allowsFullScreen() { return false; }
  get contentsScaleFactor() { return 1; }
  get nativeWindow() { return null; }
  get softKeyboardRect() { return new Rectangle(); }
  invalidate() {
    (this as any)._invalid = true;
  }
  get stage() { return this; }
  get root() { return this; }
  get parent() { return null; }
}

// ---------------------------------------------------------------- Loader

export class LoaderInfo extends EventDispatcher {
  _content: any;
  _loader: any = null;
  _url = '';
  _bytesLoaded = 0;
  _bytesTotal = 0;
  _w = 0;
  _h = 0;
  constructor(content: any = null, loader: any = null) {
    super();
    this._content = content;
    this._loader = loader;
  }
  get content() { return this._content; }
  get loader() { return this._loader; }
  get url() { return this._url; }
  get loaderURL() { return typeof location !== 'undefined' ? location.href : ''; }
  get bytesLoaded() { return this._bytesLoaded; }
  get bytesTotal() { return this._bytesTotal; }
  get width() { return this._w || (this._content?._ctx?.anim.width ?? 0); }
  get height() { return this._h || (this._content?._ctx?.anim.height ?? 0); }
  get frameRate() { return this._content?._ctx?.frameRate ?? 24; }
  get parameters() { return {}; }
  get contentType() { return 'application/x-shockwave-flash'; }
  get swfVersion() { return 32; }
  get actionScriptVersion() { return 3; }
  get sameDomain() { return true; }
  get childAllowsParent() { return true; }
  get parentAllowsChild() { return true; }
  get applicationDomain() { return null; }
  get sharedEvents() { return this; }
  get uncaughtErrorEvents() { return ((this as any)._uncaught ??= new EventDispatcher()); }
}

export class Loader extends DisplayObjectContainer {
  _info: LoaderInfo;
  _content: DisplayObject | null = null;
  constructor() {
    super();
    this._info = new LoaderInfo(null, this);
  }
  get content() { return this._content; }
  get contentLoaderInfo() { return this._info; }
  get uncaughtErrorEvents() { return this._info.uncaughtErrorEvents; }
  load(request: any, _context: unknown = null) {
    const c = this._ctx;
    const url = String(request?.url ?? request ?? '');
    this._info._url = url;
    const src = c?.resolveUrl(url) ?? null;
    const fail = (why: string) => c?.run(() => this._info.dispatchEvent(new (DEFS_GET('flash.events.IOErrorEvent'))('ioError', false, false, `Error #2035: URL Not Found. URL: ${url} ${why}`, 2035)));
    if (!src || /\.swf(\?|$)/i.test(url)) {
      setTimeout(() => fail(/\.swf/i.test(url) ? '(loading other movies is not supported)' : ''), 0);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      c?.run(() => {
        const bmp = new Bitmap(BitmapData._fromImage(img, img.naturalWidth, img.naturalHeight), 'auto', true);
        this.unload();
        this._content = bmp;
        this.addChild(bmp);
        this._info._content = bmp;
        this._info._w = img.naturalWidth;
        this._info._h = img.naturalHeight;
        this._info._bytesLoaded = this._info._bytesTotal = img.naturalWidth * img.naturalHeight * 4;
        this._info.dispatchEvent(new Event('open'));
        this._info.dispatchEvent(new Event(Event.INIT));
        this._info.dispatchEvent(new Event(Event.COMPLETE));
      });
    };
    img.onerror = () => fail('');
    img.src = src;
  }
  loadBytes(_bytes: unknown, _context: unknown = null) {
    throw new IllegalOperationError('Loader.loadBytes is not supported.', 2004);
  }
  unload() {
    if (this._content && this._content._parent === this) this.removeChild(this._content);
    this._content = null;
  }
  unloadAndStop(_gc: unknown = true) {
    this.unload();
  }
  close() {}
}

function DEFS_GET(name: string): any {
  return DEFS.get(name);
}

// ---------------------------------------------------------------- mouse targets

/**
 * The interactive object under a stage point (what gets mouse events), or null for the stage.
 * Shapes and other non-interactive content give their nearest mouse-enabled container.
 */
export function targetAt(stage: Stage, sx: number, sy: number): InteractiveObject | null {
  const visit = (o: DisplayObjectContainer, x: number, y: number): { hit: boolean; target: InteractiveObject | null } => {
    if (o._scrollRect) {
      const r = o._scrollRect;
      if (x < 0 || y < 0 || x > r.width || y > r.height) return { hit: false, target: null };
      x += r.x;
      y += r.y;
    }
    const kids = o._children;
    for (let i = kids.length - 1; i >= 0; i--) {
      const k = kids[i];
      if (!k._visible || k._maskOf || k._clipMasker) continue;
      // Attached to the camera: the view's point, not the stage's.
      const [lx, ly] = k._camFixed && stage._cam ? apply(invert(k._m), ...apply(stage._cam, x, y)) : apply(invert(k._m), x, y);
      if (!maskAllows(o, k, x, y)) continue;
      if (k instanceof DisplayObjectContainer) {
        if (k instanceof Sprite && k._hitArea) {
          const [hx, hy] = k._hitArea._fromStage(...o._toStage(x, y));
          if (k._hitArea._hitLocal(hx, hy, true) && k._mouseEnabled) return { hit: true, target: k };
          continue;
        }
        if (!k._mouseChildren) {
          if (k._hitLocal(lx, ly, true)) {
            if (k._mouseEnabled) return { hit: true, target: k };
            continue;
          }
          continue;
        }
        const r = visit(k, lx, ly);
        if (r.target) return r;
        if (r.hit) {
          if (k._mouseEnabled) return { hit: true, target: k };
          continue;
        }
        if (k._hitContent(lx, ly)) {
          if (k._mouseEnabled) return { hit: true, target: k };
          continue;
        }
        continue;
      }
      if (k instanceof InteractiveObject) {
        if (k._hitLocal(lx, ly, true)) {
          if (k._mouseEnabled) return { hit: true, target: k };
          continue;
        }
        continue;
      }
      // Shapes, bitmaps, static text: hit, but the container is the target.
      if (k._hitLocal(lx, ly, true)) return { hit: true, target: null };
    }
    return { hit: false, target: null };
  };
  const r = visit(stage, sx, sy);
  return r.target;
}

// ---------------------------------------------------------------- constants

export class StageScaleMode extends AS3Object {
  static EXACT_FIT = 'exactFit';
  static NO_BORDER = 'noBorder';
  static NO_SCALE = 'noScale';
  static SHOW_ALL = 'showAll';
}
export class StageAlign extends AS3Object {
  static TOP = 'T';
  static BOTTOM = 'B';
  static LEFT = 'L';
  static RIGHT = 'R';
  static TOP_LEFT = 'TL';
  static TOP_RIGHT = 'TR';
  static BOTTOM_LEFT = 'BL';
  static BOTTOM_RIGHT = 'BR';
}
export class StageQuality extends AS3Object {
  static LOW = 'low';
  static MEDIUM = 'medium';
  static HIGH = 'high';
  static BEST = 'best';
  static HIGH_8X8 = '8x8';
  static HIGH_8X8_LINEAR = '8x8linear';
  static HIGH_16X16 = '16x16';
  static HIGH_16X16_LINEAR = '16x16linear';
}
export class StageDisplayState extends AS3Object {
  static FULL_SCREEN = 'fullScreen';
  static FULL_SCREEN_INTERACTIVE = 'fullScreenInteractive';
  static NORMAL = 'normal';
}
export class BlendMode extends AS3Object {
  static ADD = 'add';
  static ALPHA = 'alpha';
  static DARKEN = 'darken';
  static DIFFERENCE = 'difference';
  static ERASE = 'erase';
  static HARDLIGHT = 'hardlight';
  static INVERT = 'invert';
  static LAYER = 'layer';
  static LIGHTEN = 'lighten';
  static MULTIPLY = 'multiply';
  static NORMAL = 'normal';
  static OVERLAY = 'overlay';
  static SCREEN = 'screen';
  static SHADER = 'shader';
  static SUBTRACT = 'subtract';
}
export class GradientType extends AS3Object {
  static LINEAR = 'linear';
  static RADIAL = 'radial';
}
export class SpreadMethod extends AS3Object {
  static PAD = 'pad';
  static REFLECT = 'reflect';
  static REPEAT = 'repeat';
}
export class InterpolationMethod extends AS3Object {
  static LINEAR_RGB = 'linearRGB';
  static RGB = 'rgb';
}
export class CapsStyle extends AS3Object {
  static NONE = 'none';
  static ROUND = 'round';
  static SQUARE = 'square';
}
export class JointStyle extends AS3Object {
  static BEVEL = 'bevel';
  static MITER = 'miter';
  static ROUND = 'round';
}
export class LineScaleMode extends AS3Object {
  static HORIZONTAL = 'horizontal';
  static NONE = 'none';
  static NORMAL = 'normal';
  static VERTICAL = 'vertical';
}
export class PixelSnapping extends AS3Object {
  static ALWAYS = 'always';
  static AUTO = 'auto';
  static NEVER = 'never';
}
export class BitmapDataChannel extends AS3Object {
  static RED = 1;
  static GREEN = 2;
  static BLUE = 4;
  static ALPHA = 8;
}
export class GraphicsPathCommand extends AS3Object {
  static NO_OP = 0;
  static MOVE_TO = 1;
  static LINE_TO = 2;
  static CURVE_TO = 3;
  static WIDE_MOVE_TO = 4;
  static WIDE_LINE_TO = 5;
  static CUBIC_CURVE_TO = 6;
}
export class GraphicsPathWinding extends AS3Object {
  static EVEN_ODD = 'evenOdd';
  static NON_ZERO = 'nonZero';
}
export class TriangleCulling extends AS3Object {
  static NEGATIVE = 'negative';
  static NONE = 'none';
  static POSITIVE = 'positive';
}
export class FrameLabels extends AS3Object {}

(Stage as any).$$final = true;
for (const [nm, C] of Object.entries({
  DisplayObject, InteractiveObject, DisplayObjectContainer, Sprite, Shape, MovieClip, Graphics, Bitmap, BitmapData, SimpleButton, Stage, Loader, LoaderInfo,
  FrameLabel, Scene, StageScaleMode, StageAlign, StageQuality, StageDisplayState, BlendMode, GradientType, SpreadMethod, InterpolationMethod, CapsStyle, JointStyle,
  LineScaleMode, PixelSnapping, BitmapDataChannel, GraphicsPathCommand, GraphicsPathWinding, TriangleCulling,
})) define(`flash.display.${nm}`, C);
const IBitmapDrawable = function IBitmapDrawable() {} as any;
IBitmapDrawable.$$interface = true;
IBitmapDrawable.$$extends = [];
define('flash.display.IBitmapDrawable', IBitmapDrawable);
(DisplayObject as any).$$impl = [IBitmapDrawable];
(BitmapData as any).$$impl = [IBitmapDrawable];
props(Graphics, []);
