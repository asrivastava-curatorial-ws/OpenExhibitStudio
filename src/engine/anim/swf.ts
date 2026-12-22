// Reading Flash movies (SWF) into editable animations: shapes (solid, gradient and picture fills,
// strokes), morph shapes (shape tweens), sprites (movie clips), buttons, static and editable text,
// pictures (lossless and JPEG), sounds (MP3, PCM, ADPCM, streamed), labels and simple
// ActionScript 1/2 frame and button scripts (converted to JavaScript where they are simple).
// Placements over frames become keyframes; runs of frames that a classic or shape tween
// reproduces become tweens again. Written from the published SWF file format specification.
//
// Pictures and sounds come out as media with placeholder ids ("swfimg_12"); the Studio stores
// them in the exhibit and swaps the placeholders for asset ids.

import type { AnimElement, AnimFilter, AnimKeyframe, AnimLayer, AnimSymbol, AnimTimeline, Animation, ColorTransform, Paint, VPath } from '../../shared/model';
import { newId } from '../../shared/model';
import { IDENTITY, eased, lerpMatrix, mul, type M } from './geom';
import { LAYER_COLORS } from './edit';
import { lzmaDecode } from './lzma';

export interface SwfMedia {
  /** Placeholder id used in the animation until the media is stored. */
  id: string;
  kind: 'image' | 'audio';
  name: string;
  /** Encoded file (JPEG, PNG, GIF, MP3, WAV), when the bytes are already a file. */
  file?: Uint8Array;
  mime?: string;
  /** Lossless pictures: pixels to encode as PNG. */
  rgba?: { w: number; h: number; pixels: Uint8ClampedArray };
  /** JPEG with a separate alpha plane (one byte per pixel). */
  alpha?: Uint8Array;
}

export interface SwfImport {
  anim: Animation;
  media: SwfMedia[];
  notes: string[];
  version: number;
}

// ---------------------------------------------------------------- bytes and bits

class Reader {
  pos = 0;
  private bits = 0;
  private cur = 0;
  readonly dv: DataView;
  constructor(public b: Uint8Array, start = 0) {
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    this.pos = start;
  }
  align() {
    this.bits = 0;
  }
  u8(): number {
    this.bits = 0;
    return this.b[this.pos++] ?? 0;
  }
  u16(): number {
    this.bits = 0;
    const v = this.pos + 2 <= this.b.length ? this.dv.getUint16(this.pos, true) : 0;
    this.pos += 2;
    return v;
  }
  s16(): number {
    this.bits = 0;
    const v = this.pos + 2 <= this.b.length ? this.dv.getInt16(this.pos, true) : 0;
    this.pos += 2;
    return v;
  }
  u32(): number {
    this.bits = 0;
    const v = this.pos + 4 <= this.b.length ? this.dv.getUint32(this.pos, true) : 0;
    this.pos += 4;
    return v;
  }
  s32(): number {
    this.bits = 0;
    const v = this.pos + 4 <= this.b.length ? this.dv.getInt32(this.pos, true) : 0;
    this.pos += 4;
    return v;
  }
  f32(): number {
    this.bits = 0;
    const v = this.pos + 4 <= this.b.length ? this.dv.getFloat32(this.pos, true) : 0;
    this.pos += 4;
    return v;
  }
  /** SWF doubles keep their two 32-bit halves swapped. */
  f64swapped(): number {
    this.bits = 0;
    if (this.pos + 8 > this.b.length) {
      this.pos += 8;
      return 0;
    }
    const tmp = new DataView(new ArrayBuffer(8));
    tmp.setUint32(0, this.dv.getUint32(this.pos + 4, true), true);
    tmp.setUint32(4, this.dv.getUint32(this.pos, true), true);
    this.pos += 8;
    return tmp.getFloat64(0, true);
  }
  fixed16(): number {
    return this.s32() / 65536;
  }
  fixed8(): number {
    return this.s16() / 256;
  }
  bytes(n: number): Uint8Array {
    this.bits = 0;
    const out = this.b.subarray(this.pos, Math.min(this.b.length, this.pos + n));
    this.pos += n;
    return out;
  }
  str(): string {
    this.bits = 0;
    let end = this.pos;
    while (end < this.b.length && this.b[end] !== 0) end++;
    const s = new TextDecoder('utf-8').decode(this.b.subarray(this.pos, end));
    this.pos = end + 1;
    return s;
  }
  ub(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (this.bits === 0) {
        this.cur = this.b[this.pos++] ?? 0;
        this.bits = 8;
      }
      v = v * 2 + ((this.cur >> --this.bits) & 1);
    }
    return v;
  }
  sb(n: number): number {
    if (n === 0) return 0;
    const v = this.ub(n);
    return v >= 2 ** (n - 1) ? v - 2 ** n : v;
  }
  fb(n: number): number {
    return this.sb(n) / 65536;
  }
  rect(): { x0: number; x1: number; y0: number; y1: number } {
    this.align();
    const n = this.ub(5);
    const r = { x0: this.sb(n), x1: this.sb(n), y0: this.sb(n), y1: this.sb(n) };
    this.align();
    return r;
  }
  /** A placement matrix; translation in twips. */
  matrix(): M {
    this.align();
    let a = 1, d = 1, b = 0, c = 0;
    if (this.ub(1)) {
      const n = this.ub(5);
      a = this.fb(n);
      d = this.fb(n);
    }
    if (this.ub(1)) {
      const n = this.ub(5);
      b = this.fb(n);
      c = this.fb(n);
    }
    const n = this.ub(5);
    const tx = this.sb(n), ty = this.sb(n);
    this.align();
    return [a, b, c, d, tx, ty];
  }
  /** Colour transform: multipliers (1 = unchanged) and additions (−255…255), alpha last. */
  cxform(alpha: boolean): Cx {
    this.align();
    const hasAdd = this.ub(1), hasMult = this.ub(1);
    const n = this.ub(4);
    const cx: Cx = [1, 1, 1, 1, 0, 0, 0, 0];
    if (hasMult) {
      cx[0] = this.sb(n) / 256;
      cx[1] = this.sb(n) / 256;
      cx[2] = this.sb(n) / 256;
      if (alpha) cx[3] = this.sb(n) / 256;
    }
    if (hasAdd) {
      cx[4] = this.sb(n);
      cx[5] = this.sb(n);
      cx[6] = this.sb(n);
      if (alpha) cx[7] = this.sb(n);
    }
    this.align();
    return cx;
  }
  rgb(): string {
    return hex(this.u8(), this.u8(), this.u8(), 255);
  }
  rgba(): string {
    return hex(this.u8(), this.u8(), this.u8(), this.u8());
  }
  argb(): string {
    const a = this.u8();
    return hex(this.u8(), this.u8(), this.u8(), a);
  }
}

/** rm, gm, bm, am, ra, ga, ba, aa */
type Cx = [number, number, number, number, number, number, number, number];
const CX_ID: Cx = [1, 1, 1, 1, 0, 0, 0, 0];

function hex(r: number, g: number, b: number, a: number): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}${a >= 255 ? '' : h(a)}`;
}

const px = (tw: number) => Math.round(tw * 5) / 100;
const pxMatrix = (m: M): M => [m[0], m[1], m[2], m[3], px(m[4]), px(m[5])];

/** zlib data (as in CWS files and lossless pictures); returns what could be read. */
export async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  writer.write(data as unknown as BufferSource).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      parts.push(value);
      n += value.length;
    }
  } catch {
    /* truncated or followed by junk: keep what came out */
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ---------------------------------------------------------------- shapes

interface Fill {
  kind: 'solid' | 'linear' | 'radial' | 'focal' | 'bitmap';
  color?: string;
  stops?: [number, string][];
  spread?: 'reflect' | 'repeat';
  linear?: boolean;
  /** Gradient matrix (translation in twips) or picture matrix (all twips). */
  m?: M;
  focal?: number;
  bitmap?: number;
  repeat?: boolean;
  smooth?: boolean;
}

interface Line {
  width: number;
  color: string;
  fill?: Fill;
  cap?: VPath['cap'];
  join?: VPath['join'];
  /** Not scaled with the shape (LINESTYLE2 no-scale flags). */
  fixed?: boolean;
}

type Rec =
  | { k: 'style'; move?: [number, number]; f0?: number; f1?: number; ls?: number; styles?: { fills: Fill[]; lines: Line[] } }
  | { k: 'line'; dx: number; dy: number }
  | { k: 'curve'; cdx: number; cdy: number; adx: number; ady: number };

/**
 * Gradient stops as Flash draws them: ratios never go back (a smaller one counts as the one
 * before it), and of several stops on the very first or last ratio, the innermost one shows.
 */
export function flashStops(raw: [number, string][]): [number, string][] {
  const stops: [number, string][] = [];
  for (const [o, c] of raw) stops.push([Math.max(o, stops.length ? stops[stops.length - 1][0] : 0), c]);
  while (stops.length > 1 && stops[0][0] <= 0 && stops[1][0] <= 0) stops.shift();
  while (stops.length > 1 && stops[stops.length - 1][0] >= 1 && stops[stops.length - 2][0] >= 1) stops.pop();
  return stops;
}

const SPREADS = [undefined, 'reflect', 'repeat', undefined] as const;

function readGradient(r: Reader, alpha: boolean): { stops: [number, string][]; spread?: 'reflect' | 'repeat'; linear?: boolean } {
  r.align();
  const spread = SPREADS[r.ub(2)];
  const interp = r.ub(2);
  const n = r.ub(4);
  const stops: [number, string][] = [];
  for (let i = 0; i < n; i++) stops.push([r.u8() / 255, alpha ? r.rgba() : r.rgb()]);
  return { stops: flashStops(stops), spread, linear: interp === 1 || undefined };
}

function readFill(r: Reader, v: number): Fill {
  const type = r.u8();
  const alpha = v >= 3;
  if (type === 0x00) return { kind: 'solid', color: alpha ? r.rgba() : r.rgb() };
  if (type === 0x10 || type === 0x12 || type === 0x13) {
    const m = r.matrix();
    const g = readGradient(r, alpha);
    const focal = type === 0x13 ? r.fixed8() : undefined;
    return { kind: type === 0x10 ? 'linear' : type === 0x12 ? 'radial' : 'focal', m, stops: g.stops, focal, spread: g.spread, linear: g.linear };
  }
  if (type >= 0x40 && type <= 0x43) {
    const bitmap = r.u16();
    const m = r.matrix();
    return { kind: 'bitmap', bitmap, m, repeat: type === 0x40 || type === 0x42, smooth: type === 0x40 || type === 0x41 };
  }
  return { kind: 'solid', color: '#00000000' };
}

function readFills(r: Reader, v: number): Fill[] {
  let n = r.u8();
  if (n === 0xff && v >= 2) n = r.u16();
  const out: Fill[] = [];
  for (let i = 0; i < n; i++) out.push(readFill(r, v));
  return out;
}

const CAPS: VPath['cap'][] = ['round', 'butt', 'square'];
const JOINS: VPath['join'][] = ['round', 'bevel', 'miter'];

function readLines(r: Reader, v: number): Line[] {
  let n = r.u8();
  if (n === 0xff) n = r.u16();
  const out: Line[] = [];
  for (let i = 0; i < n; i++) {
    const width = r.u16();
    if (v >= 4) {
      r.align();
      const cap = r.ub(2), join = r.ub(2), hasFill = r.ub(1);
      const noH = r.ub(1), noV = r.ub(1);
      r.ub(1);
      r.ub(5);
      r.ub(1);
      r.ub(2); // end cap
      r.align();
      if (join === 2) r.u16();
      // Strokes that scale in neither direction keep their width (one-way scaling is drawn as normal scaling).
      const fixed = !!(noH && noV) || undefined;
      if (hasFill) {
        const f = readFill(r, v);
        out.push({ width, color: f.color ?? f.stops?.[0]?.[1] ?? '#000000', fill: f, cap: CAPS[cap], join: JOINS[join], fixed });
      } else out.push({ width, color: r.rgba(), cap: CAPS[cap], join: JOINS[join], fixed });
    } else out.push({ width, color: v >= 3 ? r.rgba() : r.rgb(), cap: 'round', join: 'round' });
  }
  return out;
}

/** Shape records; `styles` reads a new set of fill and line styles (DefineShape2 and later). */
function readRecords(r: Reader, fillBits: number, lineBits: number, v: number, end: number, newStyles: boolean): Rec[] {
  const out: Rec[] = [];
  r.align();
  while (r.pos < end) {
    const edge = r.ub(1);
    if (!edge) {
      const flags = r.ub(5);
      if (flags === 0) break;
      const rec: Extract<Rec, { k: 'style' }> = { k: 'style' };
      if (flags & 1) {
        const n = r.ub(5);
        rec.move = [r.sb(n), r.sb(n)];
      }
      if (flags & 2) rec.f0 = r.ub(fillBits);
      if (flags & 4) rec.f1 = r.ub(fillBits);
      if (flags & 8) rec.ls = r.ub(lineBits);
      if (flags & 16 && newStyles) {
        r.align();
        rec.styles = { fills: readFills(r, v), lines: readLines(r, v) };
        r.align();
        fillBits = r.ub(4);
        lineBits = r.ub(4);
      }
      out.push(rec);
      continue;
    }
    const straight = r.ub(1);
    const n = r.ub(4) + 2;
    if (straight) {
      if (r.ub(1)) out.push({ k: 'line', dx: r.sb(n), dy: r.sb(n) });
      else if (r.ub(1)) out.push({ k: 'line', dx: 0, dy: r.sb(n) });
      else out.push({ k: 'line', dx: r.sb(n), dy: 0 });
    } else out.push({ k: 'curve', cdx: r.sb(n), cdy: r.sb(n), adx: r.sb(n), ady: r.sb(n) });
  }
  r.align();
  return out;
}

interface Edge {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cx?: number;
  cy?: number;
}

const rev = (e: Edge): Edge => ({ x0: e.x1, y0: e.y1, x1: e.x0, y1: e.y0, cx: e.cx, cy: e.cy });
const key = (x: number, y: number) => `${x},${y}`;

/** Closed outlines of one fill from its edges (fill style 1 edges forward, fill style 0 edges backward). */
function fillData(edges: Edge[], f: (x: number, y: number) => [number, number]): string {
  const byStart = new Map<string, number[]>();
  edges.forEach((e, i) => {
    const k = key(e.x0, e.y0);
    const l = byStart.get(k);
    if (l) l.push(i);
    else byStart.set(k, [i]);
  });
  const used = new Uint8Array(edges.length);
  let d = '';
  for (let i = 0; i < edges.length; i++) {
    if (used[i]) continue;
    let cur = i;
    const first = edges[i];
    const [sx, sy] = f(first.x0, first.y0);
    d += `M${sx} ${sy}`;
    for (;;) {
      used[cur] = 1;
      const e = edges[cur];
      const [x, y] = f(e.x1, e.y1);
      if (e.cx !== undefined) {
        const [cx, cy] = f(e.cx, e.cy!);
        d += `Q${cx} ${cy} ${x} ${y}`;
      } else d += `L${x} ${y}`;
      const nexts = byStart.get(key(e.x1, e.y1));
      const nx = nexts?.find((j) => !used[j]);
      if (nx === undefined) break;
      cur = nx;
    }
    d += 'Z';
  }
  return d;
}

function lineData(contours: Edge[][], f: (x: number, y: number) => [number, number]): string {
  let d = '';
  for (const c of contours) {
    if (!c.length) continue;
    const [sx, sy] = f(c[0].x0, c[0].y0);
    d += `M${sx} ${sy}`;
    for (const e of c) {
      const [x, y] = f(e.x1, e.y1);
      if (e.cx !== undefined) {
        const [cx, cy] = f(e.cx, e.cy!);
        d += `Q${cx} ${cy} ${x} ${y}`;
      } else d += `L${x} ${y}`;
    }
  }
  return d;
}

/** Paths of a shape: per style group, its fills (in style order), then its lines. */
function shapePaths(fills: Fill[], lines: Line[], recs: Rec[], bitmaps: (id: number) => string | null, f: (x: number, y: number) => [number, number] = (x, y) => [px(x), px(y)]): VPath[] {
  const out: VPath[] = [];
  let groupFills = fills, groupLines = lines;
  let fillEdges = new Map<number, Edge[]>();
  let lineEdges = new Map<number, Edge[][]>();
  let x = 0, y = 0, f0 = 0, f1 = 0, ls = 0;
  const flush = () => {
    for (const [i, edges] of [...fillEdges].sort((a, b) => a[0] - b[0])) {
      const st = groupFills[i - 1];
      if (!st || !edges.length) continue;
      const paint = toPaint(st, bitmaps);
      if (!paint) continue;
      out.push({ d: fillData(edges, f), fill: paint, rule: 'evenodd' });
    }
    for (const [i, cs] of [...lineEdges].sort((a, b) => a[0] - b[0])) {
      const st = groupLines[i - 1];
      if (!st || !cs.length) continue;
      const paint = st.fill ? toPaint(st.fill, bitmaps) ?? st.color : st.color;
      out.push({ d: lineData(cs, f), stroke: paint, width: px(st.width), cap: st.cap, join: st.join, ...(st.fixed ? { fixedWidth: true } : {}) });
    }
    fillEdges = new Map();
    lineEdges = new Map();
  };
  const addLine = (e: Edge) => {
    if (!ls) return;
    let cs = lineEdges.get(ls);
    if (!cs) lineEdges.set(ls, (cs = []));
    const last = cs[cs.length - 1];
    const tail = last?.[last.length - 1];
    if (tail && tail.x1 === e.x0 && tail.y1 === e.y0) last.push(e);
    else cs.push([e]);
  };
  const addFill = (i: number, e: Edge) => {
    if (!i) return;
    const l = fillEdges.get(i);
    if (l) l.push(e);
    else fillEdges.set(i, [e]);
  };
  for (const r of recs) {
    if (r.k === 'style') {
      if (r.styles) {
        flush();
        groupFills = r.styles.fills;
        groupLines = r.styles.lines;
        f0 = f1 = ls = 0;
      }
      if (r.move) [x, y] = r.move;
      if (r.f0 !== undefined) f0 = r.f0;
      if (r.f1 !== undefined) f1 = r.f1;
      if (r.ls !== undefined) ls = r.ls;
      continue;
    }
    const e: Edge = r.k === 'line'
      ? { x0: x, y0: y, x1: x + r.dx, y1: y + r.dy }
      : { x0: x, y0: y, cx: x + r.cdx, cy: y + r.cdy, x1: x + r.cdx + r.adx, y1: y + r.cdy + r.ady };
    x = e.x1;
    y = e.y1;
    addFill(f1, e);
    addFill(f0, rev(e));
    addLine(e);
  }
  flush();
  return out;
}

function toPaint(st: Fill, bitmaps: (id: number) => string | null): Paint | null {
  switch (st.kind) {
    case 'solid':
      return st.color ?? null;
    case 'linear':
    case 'radial':
    case 'focal':
      return {
        type: st.kind === 'linear' ? 'linear' : 'radial', stops: st.stops ?? [], x1: 0, y1: 0, x2: 0, y2: 0, matrix: pxMatrix(st.m ?? IDENTITY),
        ...(st.focal ? { focal: st.focal } : {}), ...(st.spread ? { spread: st.spread } : {}), ...(st.linear ? { linearRgb: true } : {}),
      };
    case 'bitmap': {
      const asset = st.bitmap !== undefined ? bitmaps(st.bitmap) : null;
      if (!asset) return null;
      const m = st.m ?? IDENTITY;
      return { type: 'bitmap', asset, matrix: [m[0] / 20, m[1] / 20, m[2] / 20, m[3] / 20, px(m[4]), px(m[5])], repeat: st.repeat, smooth: st.smooth };
    }
  }
}

// ---------------------------------------------------------------- morph shapes

interface Morph {
  start: { fills: Fill[]; lines: Line[]; recs: Rec[] };
  end: { fills: Fill[]; lines: Line[]; recs: Rec[] };
}

function readMorph(r: Reader, v2: boolean, end: number): Morph {
  r.rect();
  r.rect();
  if (v2) {
    r.rect();
    r.rect();
    r.u8();
  }
  const offset = r.u32();
  const endEdgesAt = r.pos + offset;
  // Fill styles: start and end versions side by side.
  let n = r.u8();
  if (n === 0xff) n = r.u16();
  const sf: Fill[] = [], ef: Fill[] = [];
  for (let i = 0; i < n; i++) {
    const type = r.u8();
    if (type === 0) {
      sf.push({ kind: 'solid', color: r.rgba() });
      ef.push({ kind: 'solid', color: r.rgba() });
    } else if (type === 0x10 || type === 0x12 || type === 0x13) {
      const sm = r.matrix(), em = r.matrix();
      const head = r.u8();
      const k = head & 15;
      const spread = SPREADS[(head >> 6) & 3], linear = ((head >> 4) & 3) === 1 || undefined;
      const ss: [number, string][] = [], es: [number, string][] = [];
      for (let j = 0; j < k; j++) {
        ss.push([r.u8() / 255, r.rgba()]);
        es.push([r.u8() / 255, r.rgba()]);
      }
      const kind = type === 0x10 ? 'linear' : 'radial';
      const focal = type === 0x13 ? r.fixed8() : undefined;
      sf.push({ kind, m: sm, stops: flashStops(ss), focal, spread, linear });
      ef.push({ kind, m: em, stops: flashStops(es), focal, spread, linear });
    } else if (type >= 0x40 && type <= 0x43) {
      const id = r.u16();
      const sm = r.matrix(), em = r.matrix();
      const base = { kind: 'bitmap' as const, bitmap: id, repeat: type === 0x40 || type === 0x42, smooth: type === 0x40 || type === 0x41 };
      sf.push({ ...base, m: sm });
      ef.push({ ...base, m: em });
    }
  }
  n = r.u8();
  if (n === 0xff) n = r.u16();
  const sl: Line[] = [], el: Line[] = [];
  for (let i = 0; i < n; i++) {
    const sw = r.u16(), ew = r.u16();
    if (v2) {
      r.align();
      const cap = r.ub(2), join = r.ub(2), hasFill = r.ub(1);
      r.ub(3);
      r.ub(5);
      r.ub(1);
      r.ub(2);
      r.align();
      if (join === 2) r.u16();
      if (hasFill) {
        // A filled line: its first colours.
        const t = r.u8();
        let sc = '#000000', ec = '#000000';
        if (t === 0) {
          sc = r.rgba();
          ec = r.rgba();
        } else if (t === 0x10 || t === 0x12 || t === 0x13) {
          r.matrix();
          r.matrix();
          const k = r.u8() & 15;
          for (let j = 0; j < k; j++) {
            const s0 = [r.u8(), r.rgba()] as const, e0 = [r.u8(), r.rgba()] as const;
            if (j === 0) {
              sc = s0[1];
              ec = e0[1];
            }
          }
          if (t === 0x13) r.fixed8();
        } else {
          r.u16();
          r.matrix();
          r.matrix();
        }
        sl.push({ width: sw, color: sc, cap: CAPS[cap], join: JOINS[join] });
        el.push({ width: ew, color: ec, cap: CAPS[cap], join: JOINS[join] });
      } else {
        sl.push({ width: sw, color: r.rgba(), cap: CAPS[cap], join: JOINS[join] });
        el.push({ width: ew, color: r.rgba(), cap: CAPS[cap], join: JOINS[join] });
      }
    } else {
      sl.push({ width: sw, color: r.rgba(), cap: 'round', join: 'round' });
      el.push({ width: ew, color: r.rgba(), cap: 'round', join: 'round' });
    }
  }
  r.align();
  let fb = r.ub(4), lb = r.ub(4);
  const sRecs = readRecords(r, fb, lb, 3, endEdgesAt, false);
  r.pos = endEdgesAt;
  r.align();
  fb = r.ub(4);
  lb = r.ub(4);
  const eRecs = readRecords(r, fb, lb, 3, end, false);
  return { start: { fills: sf, lines: sl, recs: sRecs }, end: { fills: ef, lines: el, recs: eRecs } };
}

function lerpN(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function lerpHex(a: string, b: string, t: number): string {
  const p = (c: string) => [1, 3, 5, 7].map((i) => (i < c.length ? parseInt(c.slice(i, i + 2), 16) : 255));
  const x = p(a), y = p(b);
  return hex(lerpN(x[0], y[0], t), lerpN(x[1], y[1], t), lerpN(x[2], y[2], t), lerpN(x[3], y[3], t));
}

/** A morph shape at a ratio 0…1 (start and end edges correspond one to one). */
function morphPaths(m: Morph, t: number, bitmaps: (id: number) => string | null): VPath[] {
  const fills: Fill[] = m.start.fills.map((s, i) => {
    const e = m.end.fills[i] ?? s;
    if (s.kind === 'solid') return { kind: 'solid', color: lerpHex(s.color!, e.color!, t) };
    const mm = s.m && e.m ? (s.m.map((v, j) => lerpN(v, e.m![j], t)) as M) : s.m;
    return { ...s, m: mm, stops: s.stops?.map((st, j) => [lerpN(st[0], e.stops?.[j]?.[0] ?? st[0], t), lerpHex(st[1], e.stops?.[j]?.[1] ?? st[1], t)] as [number, string]) };
  });
  const lines: Line[] = m.start.lines.map((s, i) => {
    const e = m.end.lines[i] ?? s;
    return { ...s, width: lerpN(s.width, e.width, t), color: lerpHex(s.color, e.color, t) };
  });
  const ends = m.end.recs;
  const recs: Rec[] = [];
  let j = 0;
  for (const s of m.start.recs) {
    if (s.k === 'style') {
      // The end edges have a style record (with the move) where the start edges do.
      const e = ends[j]?.k === 'style' ? (ends[j++] as Extract<Rec, { k: 'style' }>) : undefined;
      const mv: [number, number] | undefined = s.move && e?.move ? [lerpN(s.move[0], e.move[0], t), lerpN(s.move[1], e.move[1], t)] : s.move;
      recs.push({ ...s, move: mv });
      continue;
    }
    while (j < ends.length && ends[j].k === 'style') j++;
    const e = ends[j++];
    if (!e || e.k === 'style') {
      recs.push(s);
      continue;
    }
    const curve = (r: Rec): [number, number, number, number] =>
      r.k === 'curve' ? [r.cdx, r.cdy, r.adx, r.ady] : r.k === 'line' ? [r.dx / 2, r.dy / 2, r.dx / 2, r.dy / 2] : [0, 0, 0, 0];
    if (s.k === 'line' && e.k === 'line') recs.push({ k: 'line', dx: lerpN(s.dx, e.dx, t), dy: lerpN(s.dy, e.dy, t) });
    else {
      const a = curve(s), b = curve(e);
      recs.push({ k: 'curve', cdx: lerpN(a[0], b[0], t), cdy: lerpN(a[1], b[1], t), adx: lerpN(a[2], b[2], t), ady: lerpN(a[3], b[3], t) });
    }
  }
  return shapePaths(fills, lines, recs, bitmaps);
}

// ---------------------------------------------------------------- fonts and text

interface Font {
  name: string;
  em: number;
  glyphs: Rec[][];
  bold?: boolean;
  italic?: boolean;
}

function readFont1(r: Reader, end: number): Font {
  const start = r.pos;
  const first = r.u16();
  const n = first / 2;
  const offsets = [first];
  for (let i = 1; i < n; i++) offsets.push(r.u16());
  const glyphs: Rec[][] = [];
  for (let i = 0; i < n; i++) {
    r.pos = start + offsets[i];
    r.align();
    const fb = r.ub(4), lb = r.ub(4);
    glyphs.push(readRecords(r, fb, lb, 1, i + 1 < n ? start + offsets[i + 1] : end, false));
  }
  return { name: 'sans-serif', em: 1024, glyphs };
}

function readFont23(r: Reader, v3: boolean): Font {
  const flags = r.u8();
  const wideOffsets = !!(flags & 8);
  r.u8(); // language
  const nameLen = r.u8();
  const name = new TextDecoder('utf-8').decode(r.bytes(nameLen)).replace(/\0+$/, '');
  const n = r.u16();
  const start = r.pos;
  const offsets: number[] = [];
  for (let i = 0; i < n; i++) offsets.push(wideOffsets ? r.u32() : r.u16());
  const codeOffset = n > 0 ? (wideOffsets ? r.u32() : r.u16()) : 0;
  const glyphs: Rec[][] = [];
  for (let i = 0; i < n; i++) {
    r.pos = start + offsets[i];
    r.align();
    const fb = r.ub(4), lb = r.ub(4);
    glyphs.push(readRecords(r, fb, lb, 1, i + 1 < n ? start + offsets[i + 1] : start + codeOffset, false));
  }
  return { name: name || 'sans-serif', em: v3 ? 20480 : 1024, glyphs, bold: !!(flags & 1), italic: !!(flags & 2) };
}

/** Static text: its glyph outlines as filled paths, in the text's coordinates. */
function readText(r: Reader, v2: boolean, fonts: Map<number, Font>, end: number): VPath[] {
  r.rect();
  const tm = r.matrix();
  const glyphBits = r.u8(), advBits = r.u8();
  const out: VPath[] = [];
  let font: Font | undefined, color = '#000000', x = 0, y = 0, height = 240;
  while (r.pos < end) {
    const flags = r.u8();
    if (flags === 0) break;
    if (flags & 8) font = fonts.get(r.u16());
    if (flags & 4) color = v2 ? r.rgba() : r.rgb();
    if (flags & 1) x = r.s16();
    if (flags & 2) y = r.s16();
    if (flags & 8) height = r.u16();
    const count = r.u8();
    r.align();
    let d = '';
    for (let i = 0; i < count; i++) {
      const g = r.ub(glyphBits);
      const adv = r.sb(advBits);
      const recs = font?.glyphs[g];
      if (recs) {
        const s = height / (font!.em || 1024);
        const gx = x;
        const f = (vx: number, vy: number): [number, number] => {
          const tx = gx + vx * s, ty = y + vy * s;
          return [px(tm[0] * tx + tm[2] * ty + tm[4]), px(tm[1] * tx + tm[3] * ty + tm[5])];
        };
        // Glyphs use fill style 1 for their insides.
        const paths = shapePaths([{ kind: 'solid', color }], [], recs, () => null, f);
        for (const p of paths) d += p.d;
      }
      x += adv;
    }
    r.align();
    if (d) out.push({ d, fill: color, rule: 'nonzero' });
  }
  return out;
}

interface EditText {
  bounds: { x0: number; y0: number; x1: number; y1: number };
  text: string;
  font: string;
  size: number;
  color: string;
  align: 'left' | 'center' | 'right';
  variable: string;
  bold?: boolean;
  italic?: boolean;
}

function readEditText(r: Reader, fonts: Map<number, Font>): EditText {
  const bounds = r.rect();
  const f1 = r.u8(), f2 = r.u8();
  const hasText = !!(f1 & 0x80), hasColor = !!(f1 & 0x04), hasMax = !!(f1 & 0x02), hasFont = !!(f1 & 0x01);
  const hasFontClass = !!(f2 & 0x80), hasLayout = !!(f2 & 0x20), html = !!(f2 & 0x02);
  let font = 'sans-serif', size = 12, color = '#000000', align: EditText['align'] = 'left';
  let bold: boolean | undefined, italic: boolean | undefined;
  if (hasFont) {
    const fid = r.u16();
    const f = fonts.get(fid);
    if (f) {
      font = f.name;
      bold = f.bold;
      italic = f.italic;
    }
  }
  if (hasFontClass) font = r.str() || font;
  if (hasFont || hasFontClass) size = r.u16() / 20;
  if (hasColor) color = r.rgba();
  if (hasMax) r.u16();
  if (hasLayout) {
    align = (['left', 'right', 'center', 'left'] as const)[r.u8() & 3];
    r.u16();
    r.u16();
    r.u16();
    r.s16();
  }
  const variable = r.str();
  let text = hasText ? r.str() : '';
  if (html) {
    text = text
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&')
      .replace(/\n$/, '');
  }
  return { bounds, text, font, size, color, align, variable: variable.replace(/^.*[.:/]/, ''), bold, italic };
}

// ---------------------------------------------------------------- ActionScript 1/2 → JavaScript

const AS_PROPS = ['_x', '_y', '_xscale', '_yscale', '_currentframe', '_totalframes', '_alpha', '_visible', '_width', '_height', '_rotation', '_target', '_framesloaded', '_name'];

function targetExpr(t: string): string | null {
  if (!t || t === 'this') return 'this';
  let path = t.replace(/^_level0/, '_root').replace(/^\//, '_root/').replace(/\//g, '.').replace(/\.\.$/, '_parent').replace(/\.\.\./g, '._parent.');
  path = path.replace(/^\.\./, '_parent');
  const parts = path.split('.').filter(Boolean);
  if (!parts.length) return 'this';
  const out = ['this'];
  for (const p of parts) {
    if (p === '_root') out.splice(0, out.length, 'this.root');
    else if (p === '_parent' || p === '..') out.push('parent');
    else if (/^[A-Za-z_$][\w$]*$/.test(p)) out.push(p);
    else return null;
  }
  return out.join('.');
}

/** Converts simple ActionScript 1/2 byte code to JavaScript; complex code becomes a comment. */
export function actionsToJs(bytes: Uint8Array, start = 0, end = bytes.length): { js: string; converted: boolean } {
  const r = new Reader(bytes, start);
  const out: string[] = [];
  const stack: string[] = [];
  let pool: string[] = [];
  let target = 'this';
  let failed = '';
  let stops = 0;
  const pop = () => (stack.length ? stack.pop()! : 'undefined');
  const lit = (v: string): string | null => {
    try {
      const x = JSON.parse(v);
      return typeof x === 'string' ? x : null;
    } catch {
      return null;
    }
  };
  const name = (v: string) => {
    const s = lit(v);
    if (s === null) return null;
    if (s === '_root' || s === '_level0') return 'this.root';
    if (s === '_parent') return 'this.parent';
    if (s === 'this') return 'this';
    if (/^[A-Za-z_$][\w$]*$/.test(s)) return /^(Math|Number|String|parseInt|parseFloat|isNaN|Array|Object|Date)$/.test(s) ? s : `this.${s}`;
    return null;
  };
  const member = (obj: string, prop: string, write: boolean) => {
    const s = lit(prop);
    if (s === null) return `${obj}[${prop}]`;
    switch (s) {
      case '_x': return `${obj}.x`;
      case '_y': return `${obj}.y`;
      case '_rotation': return `${obj}.rotation`;
      case '_visible': return `${obj}.visible`;
      case '_currentframe': return `${obj}.currentFrame`;
      case '_totalframes': return `${obj}.totalFrames`;
      case '_name': return `${obj}.name`;
      case '_alpha': return write ? `${obj}.alpha` : `(${obj}.alpha * 100)`;
      case '_xscale': return write ? `${obj}.scaleX` : `(${obj}.scaleX * 100)`;
      case '_yscale': return write ? `${obj}.scaleY` : `(${obj}.scaleY * 100)`;
    }
    return /^[A-Za-z_$][\w$]*$/.test(s) ? `${obj}.${s}` : `${obj}[${prop}]`;
  };
  const scaled = (prop: string, value: string) => (['"_alpha"', '"_xscale"', '"_yscale"'].includes(prop) ? `(${value}) / 100` : value);
  const bin = (op: string) => {
    const b = pop(), a = pop();
    stack.push(`(${a} ${op} ${b})`);
  };
  while (r.pos < end && !failed) {
    const code = r.u8();
    if (code === 0) break;
    const len = code >= 0x80 ? r.u16() : 0;
    const next = r.pos + len;
    switch (code) {
      case 0x04: out.push(`${target}.nextFrame();`); break;
      case 0x05: out.push(`${target}.prevFrame();`); break;
      case 0x06: {
        // gotoAndPlay is a goto followed by play.
        const last = out[out.length - 1];
        if (last && last.startsWith(`${target}.gotoAndStop(`)) out[out.length - 1] = last.replace('.gotoAndStop(', '.gotoAndPlay(');
        else out.push(`${target}.play();`);
        break;
      }
      case 0x07: out.push(`${target}.stop();`); stops++; break;
      case 0x08: break;
      case 0x09: out.push('// stopAllSounds()'); break;
      case 0x81: out.push(`${target}.gotoAndStop(${r.u16() + 1});`); break;
      case 0x8c: out.push(`${target}.gotoAndStop(${JSON.stringify(r.str())});`); break;
      case 0x83: {
        const url = r.str(), win = r.str();
        if (/^fscommand:/i.test(url)) out.push(`exhibit.emit(${JSON.stringify(url.slice(10))}, ${JSON.stringify(win)});`);
        else out.push(`// getURL(${JSON.stringify(url)}, ${JSON.stringify(win)})`);
        break;
      }
      case 0x8b: {
        const t = targetExpr(r.str());
        if (t === null) failed = 'tellTarget path';
        else target = t;
        break;
      }
      case 0x88: {
        const n = r.u16();
        pool = [];
        for (let i = 0; i < n; i++) pool.push(r.str());
        break;
      }
      case 0x96:
        while (r.pos < next) {
          const t = r.u8();
          switch (t) {
            case 0: stack.push(JSON.stringify(r.str())); break;
            case 1: stack.push(String(r.f32())); break;
            case 2: stack.push('null'); break;
            case 3: stack.push('undefined'); break;
            case 4: r.u8(); failed = 'registers'; break;
            case 5: stack.push(r.u8() ? 'true' : 'false'); break;
            case 6: stack.push(String(r.f64swapped())); break;
            case 7: stack.push(String(r.s32())); break;
            case 8: stack.push(JSON.stringify(pool[r.u8()] ?? '')); break;
            case 9: stack.push(JSON.stringify(pool[r.u16()] ?? '')); break;
            default: failed = 'push'; r.pos = next;
          }
        }
        break;
      case 0x17: {
        const v = pop();
        if (/\)$/.test(v) && !/^\(/.test(v)) out.push(`${v};`);
        break;
      }
      case 0x1c: {
        const n = name(pop());
        if (n === null) failed = 'variable path';
        else stack.push(n);
        break;
      }
      case 0x1d: {
        const value = pop();
        const n = name(pop());
        if (n === null) failed = 'variable path';
        else out.push(`${n} = ${value};`);
        break;
      }
      case 0x4e: {
        const prop = pop(), obj = pop();
        stack.push(member(obj, prop, false));
        break;
      }
      case 0x4f: {
        const value = pop(), prop = pop(), obj = pop();
        out.push(`${member(obj, prop, true)} = ${scaled(prop, value)};`);
        break;
      }
      case 0x22: {
        const idx = Number(pop()), t = pop();
        const obj = t === '""' ? target : targetExpr(lit(t) ?? '');
        if (!obj || !AS_PROPS[idx]) failed = 'property';
        else stack.push(member(obj, JSON.stringify(AS_PROPS[idx]), false));
        break;
      }
      case 0x23: {
        const value = pop(), idx = Number(pop()), t = pop();
        const obj = t === '""' ? target : targetExpr(lit(t) ?? '');
        if (!obj || !AS_PROPS[idx]) failed = 'property';
        else out.push(`${member(obj, JSON.stringify(AS_PROPS[idx]), true)} = ${scaled(JSON.stringify(AS_PROPS[idx]), value)};`);
        break;
      }
      case 0x3d: {
        const fn = lit(pop());
        const n = Number(pop());
        const args: string[] = [];
        for (let i = 0; i < n; i++) args.push(pop());
        if (fn === null || !Number.isFinite(n)) {
          failed = 'call';
          break;
        }
        if (fn === 'random') stack.push(`Math.floor(Math.random() * ${args[0] ?? 1})`);
        else if (fn === 'int') stack.push(`Math.floor(${args[0]})`);
        else if (/^(Number|String|parseInt|parseFloat|isNaN)$/.test(fn)) stack.push(`${fn}(${args.join(', ')})`);
        else if (/^(gotoAndPlay|gotoAndStop|play|stop|nextFrame|prevFrame)$/.test(fn)) stack.push(`${target}.${fn}(${args.join(', ')})`);
        else stack.push(`this.${fn}(${args.join(', ')})`);
        break;
      }
      case 0x52: {
        const m = lit(pop());
        const obj = pop();
        const n = Number(pop());
        const args: string[] = [];
        for (let i = 0; i < n; i++) args.push(pop());
        if (m === null || !Number.isFinite(n)) {
          failed = 'method';
          break;
        }
        stack.push(`${obj}.${m}(${args.join(', ')})`);
        break;
      }
      case 0x9f: {
        const flags = r.u8();
        if (flags & 2) r.u16();
        out.push(`${target}.${flags & 1 ? 'gotoAndPlay' : 'gotoAndStop'}(${pop()});`);
        break;
      }
      case 0x9a: {
        r.u8();
        const win = pop(), url = pop();
        const u = lit(url);
        if (u && /^fscommand:/i.test(u)) out.push(`exhibit.emit(${JSON.stringify(u.slice(10))}, ${win});`);
        else out.push(`// getURL(${url}, ${win})`);
        break;
      }
      case 0x26: out.push(`trace(${pop()});`); break;
      case 0x0a: case 0x47: case 0x21: bin('+'); break;
      case 0x0b: bin('-'); break;
      case 0x0c: bin('*'); break;
      case 0x0d: bin('/'); break;
      case 0x3f: bin('%'); break;
      case 0x0e: case 0x49: bin('=='); break;
      case 0x66: bin('==='); break;
      case 0x0f: case 0x48: bin('<'); break;
      case 0x67: bin('>'); break;
      case 0x10: bin('&&'); break;
      case 0x11: bin('||'); break;
      case 0x12: stack.push(`!(${pop()})`); break;
      case 0x50: stack.push(`(${pop()} + 1)`); break;
      case 0x51: stack.push(`(${pop()} - 1)`); break;
      case 0x4c: {
        const v = pop();
        stack.push(v, v);
        break;
      }
      case 0x4d: {
        const a = pop(), b = pop();
        stack.push(a, b);
        break;
      }
      case 0x20: {
        const t = targetExpr(lit(pop()) ?? '\u0000');
        if (t === null) failed = 'tellTarget path';
        else target = t;
        break;
      }
      default:
        failed = `action 0x${code.toString(16)}`;
    }
    if (code >= 0x80) r.pos = next;
  }
  if (failed) {
    // Branches, functions and the like: kept out, but a stop() in it still stops.
    return { js: `// ActionScript that was not converted (${failed}).${stops ? '\nthis.stop();' : ''}`, converted: false };
  }
  return { js: out.join('\n'), converted: true };
}

// ---------------------------------------------------------------- sounds

const RATES = [5512.5, 11025, 22050, 44100];

function wav(samples: Uint8Array | Int16Array, rate: number, channels: number, bits: 8 | 16): Uint8Array {
  const data = samples instanceof Int16Array ? new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength) : samples;
  const out = new Uint8Array(44 + data.length);
  const dv = new DataView(out.buffer);
  const w = (o: number, s: string) => [...s].forEach((c, i) => (out[o + i] = c.charCodeAt(0)));
  w(0, 'RIFF');
  dv.setUint32(4, 36 + data.length, true);
  w(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, channels, true);
  dv.setUint32(24, Math.round(rate), true);
  dv.setUint32(28, Math.round(rate) * channels * (bits / 8), true);
  dv.setUint16(32, channels * (bits / 8), true);
  dv.setUint16(34, bits, true);
  w(36, 'data');
  dv.setUint32(40, data.length, true);
  out.set(data, 44);
  return out;
}

const IMA_STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const IMA_INDEX: Record<number, number[]> = {
  2: [-1, 2],
  3: [-1, -1, 2, 4],
  4: [-1, -1, -1, -1, 2, 4, 6, 8],
  5: [-1, -1, -1, -1, -1, -1, -1, -1, 1, 2, 4, 6, 8, 10, 13, 16],
};

/** SWF ADPCM to 16-bit samples. */
function adpcm(data: Uint8Array, channels: number, maxSamples = Infinity): Int16Array {
  const r = new Reader(data);
  const bits = r.ub(2) + 2;
  const table = IMA_INDEX[bits];
  const out: number[] = [];
  const signBit = 1 << (bits - 1);
  const end = data.length * 8;
  const bitPos = () => r.pos * 8;
  while (bitPos() < end - 22 * channels && out.length / channels < maxSamples) {
    const sample: number[] = [], index: number[] = [];
    for (let c = 0; c < channels; c++) {
      sample.push(r.sb(16));
      index.push(r.ub(6));
      out.push(sample[c]);
    }
    for (let i = 0; i < 4095 && bitPos() + bits * channels <= end; i++) {
      for (let c = 0; c < channels; c++) {
        const code = r.ub(bits);
        const step = IMA_STEPS[index[c]];
        let diff = step >> (bits - 1);
        for (let k = bits - 2, m = 1; k >= 0; k--, m++) if (code & (1 << k)) diff += step >> (m - 1);
        if (code & signBit) diff = -diff;
        sample[c] = Math.max(-32768, Math.min(32767, sample[c] + diff));
        index[c] = Math.max(0, Math.min(88, index[c] + table[code & (signBit - 1)]));
        out.push(sample[c]);
      }
    }
  }
  return Int16Array.from(out);
}

/** A SWF sound as a file: MP3 as it is, PCM and ADPCM as WAV; null for codecs we cannot read. */
function soundFile(format: number, rate: number, is16: boolean, stereo: boolean, data: Uint8Array): { file: Uint8Array; mime: string; ext: string } | null {
  const channels = stereo ? 2 : 1;
  switch (format) {
    case 2: return { file: data, mime: 'audio/mpeg', ext: 'mp3' };
    case 0:
    case 3: return { file: wav(data, rate, channels, is16 ? 16 : 8), mime: 'audio/wav', ext: 'wav' };
    case 1: return { file: wav(adpcm(data, channels), rate, channels, 16), mime: 'audio/wav', ext: 'wav' };
    default: return null;
  }
}

// ---------------------------------------------------------------- the movie

type Op =
  | { op: 'place'; depth: number; move: boolean; char?: number; m?: M; cx?: Cx; ratio?: number; name?: string; clip?: number; filters?: AnimFilter[]; blend?: number; visible?: boolean }
  | { op: 'remove'; depth: number }
  | { op: 'label'; name: string }
  | { op: 'script'; js: string }
  | { op: 'sound'; id: number; stop: boolean }
  | { op: 'stream'; data: Uint8Array };

interface Timeline {
  frames: Op[][];
  frameCount: number;
  stream?: { format: number; rate: number; is16: boolean; stereo: boolean };
  /** Frame labels kept apart from the frames (DefineSceneAndFrameLabelData). */
  labels?: [number, string][];
}

type Character =
  | { t: 'shape'; paths: VPath[] }
  | { t: 'morph'; morph: Morph }
  | { t: 'sprite'; tl: Timeline }
  | { t: 'button'; records: { char: number; depth: number; m: M; cx?: Cx; states: number; filters?: AnimFilter[]; blend?: number }[]; js: string }
  | { t: 'image'; media: string }
  | { t: 'font'; font: Font }
  | { t: 'text'; paths: VPath[] }
  | { t: 'edit'; edit: EditText }
  | { t: 'sound'; media: string; format: number }
  | { t: 'video' };

const BLENDS: Record<number, string> = { 3: 'multiply', 4: 'screen', 5: 'lighten', 6: 'darken', 7: 'difference', 8: 'add', 13: 'overlay', 14: 'hard-light' };

function readFilters(r: Reader, notes: Set<string>): AnimFilter[] {
  const n = r.u8();
  const out: AnimFilter[] = [];
  for (let i = 0; i < n; i++) {
    const id = r.u8();
    switch (id) {
      case 0: {
        const color = r.rgba(), bx = r.fixed16();
        r.fixed16();
        const angle = r.fixed16(), distance = r.fixed16();
        r.fixed8();
        r.u8();
        out.push({ type: 'shadow', color, blur: bx, distance, angle: (angle * 180) / Math.PI });
        break;
      }
      case 1: {
        const bx = r.fixed16();
        r.fixed16();
        r.u8();
        out.push({ type: 'blur', blur: bx });
        break;
      }
      case 2: {
        const color = r.rgba(), bx = r.fixed16();
        r.fixed16();
        r.fixed8();
        r.u8();
        out.push({ type: 'glow', color, blur: bx });
        break;
      }
      case 3:
        r.bytes(27);
        notes.add('Bevel filters were left out.');
        break;
      case 4:
      case 7: {
        const k = r.u8();
        r.bytes(k * 5 + 19);
        notes.add('Gradient glow and bevel filters were left out.');
        break;
      }
      case 5: {
        const x = r.u8(), y = r.u8();
        r.bytes(8 + 4 * x * y + 5);
        notes.add('Convolution filters were left out.');
        break;
      }
      case 6:
        r.bytes(80);
        notes.add('Colour matrix filters were left out.');
        break;
      default:
        return out;
    }
  }
  return out;
}

interface Ctx {
  version: number;
  chars: Map<number, Character>;
  fonts: Map<number, Font>;
  media: SwfMedia[];
  notes: Set<string>;
  names: Map<number, string>;
  jpegTables: Uint8Array | null;
  background: string;
  buttonSounds: number;
}

/**
 * JPEG data as browsers read it: old SWFs put an end-and-start marker pair (FF D9 FF D8) before
 * the picture, or between its tables and its image; those pairs go (they cannot occur inside
 * the compressed image data, where FF is always followed by 00 or a restart marker).
 */
function stripJpeg(b: Uint8Array): Uint8Array {
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd9 && b[2] === 0xff && b[3] === 0xd8) b = b.subarray(4);
  if (b[0] === 0x89 || b[0] === 0x47) return b;
  const cuts: number[] = [];
  for (let i = 2; i + 3 < b.length; i++) if (b[i] === 0xff && b[i + 1] === 0xd9 && b[i + 2] === 0xff && b[i + 3] === 0xd8) cuts.push(i);
  if (!cuts.length) return b;
  const out = new Uint8Array(b.length - cuts.length * 4);
  let o = 0, from = 0;
  for (const c of cuts) {
    out.set(b.subarray(from, c), o);
    o += c - from;
    from = c + 4;
  }
  out.set(b.subarray(from), o);
  return out;
}

function imageKind(b: Uint8Array): { mime: string; ext: string } {
  if (b[0] === 0x89 && b[1] === 0x50) return { mime: 'image/png', ext: 'png' };
  if (b[0] === 0x47 && b[1] === 0x49) return { mime: 'image/gif', ext: 'gif' };
  return { mime: 'image/jpeg', ext: 'jpg' };
}

/** Reads the tags of a timeline (the movie or a sprite) up to its End tag. */
async function readTags(c: Ctx, b: Uint8Array, start: number, end: number, frameCount: number): Promise<Timeline> {
  const r = new Reader(b, start);
  const tl: Timeline = { frames: [[]], frameCount };
  const cur = () => tl.frames[tl.frames.length - 1];
  while (r.pos < end) {
    const head = r.u16();
    let len = head & 0x3f;
    const code = head >> 6;
    if (len === 0x3f) len = r.u32();
    const at = r.pos, next = Math.min(end, at + len);
    try {
      await readTag(c, r, code, at, next, tl, cur);
    } catch (e) {
      c.notes.add(`A part of the movie could not be read (tag ${code}): ${(e as Error)?.message ?? e}`);
    }
    if (code === 0) break;
    r.pos = next;
  }
  if (!cur().length && tl.frames.length > 1) tl.frames.pop();
  return tl;
}

async function readTag(c: Ctx, r: Reader, code: number, at: number, next: number, tl: Timeline, cur: () => Op[]) {
  const v = c.version;
  switch (code) {
    case 0:
      return;
    case 1:
      tl.frames.push([]);
      return;
    case 9:
      c.background = r.rgb();
      return;
    case 2:
    case 22:
    case 32:
    case 83: {
      const id = r.u16();
      r.rect();
      const sv = code === 2 ? 1 : code === 22 ? 2 : code === 32 ? 3 : 4;
      if (sv === 4) {
        r.rect();
        r.u8();
      }
      const fills = readFills(r, sv), lines = readLines(r, sv);
      r.align();
      const fb = r.ub(4), lb = r.ub(4);
      const recs = readRecords(r, fb, lb, sv, next, sv >= 2);
      c.chars.set(id, { t: 'shape', paths: shapePaths(fills, lines, recs, (bid) => imageId(c, bid)) });
      return;
    }
    case 46:
    case 84: {
      const id = r.u16();
      c.chars.set(id, { t: 'morph', morph: readMorph(r, code === 84, next) });
      return;
    }
    case 4: {
      const char = r.u16(), depth = r.u16();
      const m = r.matrix();
      const cx = r.pos < next ? r.cxform(false) : undefined;
      cur().push({ op: 'place', depth, move: false, char, m, cx });
      return;
    }
    case 26:
    case 70: {
      const f1 = r.u8();
      const f2 = code === 70 ? r.u8() : 0;
      const depth = r.u16();
      if (code === 70 && (f2 & 0x08 || (f2 & 0x10 && f1 & 0x02))) r.str();
      const op: Extract<Op, { op: 'place' }> = { op: 'place', depth, move: !!(f1 & 1) };
      if (f1 & 0x02) op.char = r.u16();
      if (f1 & 0x04) op.m = r.matrix();
      if (f1 & 0x08) op.cx = r.cxform(true);
      if (f1 & 0x10) op.ratio = r.u16();
      if (f1 & 0x20) op.name = r.str();
      if (f1 & 0x40) op.clip = r.u16();
      if (f2 & 0x01) op.filters = readFilters(r, c.notes);
      if (f2 & 0x02) op.blend = r.u8();
      if (f2 & 0x04) r.u8();
      if (f2 & 0x20) op.visible = r.u8() !== 0;
      if (f1 & 0x80) c.notes.add('Clip event scripts (onClipEvent) were left out.');
      cur().push(op);
      return;
    }
    case 5:
      r.u16();
      cur().push({ op: 'remove', depth: r.u16() });
      return;
    case 28:
      cur().push({ op: 'remove', depth: r.u16() });
      return;
    case 43:
      cur().push({ op: 'label', name: r.str() });
      return;
    case 12: {
      const { js, converted } = actionsToJs(r.b, at, next);
      if (!converted) c.notes.add('Some ActionScript was too complex to convert; those frames have a comment (and keep their stop()).');
      if (js.trim()) cur().push({ op: 'script', js });
      return;
    }
    case 59:
      c.notes.add('Init scripts (DoInitAction) were left out.');
      return;
    case 72:
    case 82:
      c.notes.add('ActionScript 3 code is not converted: interactive AS3 movies are best played as they are with the SWF layer.');
      return;
    case 39: {
      const id = r.u16(), frames = r.u16();
      c.chars.set(id, { t: 'sprite', tl: await readTags(c, r.b, r.pos, next, frames) });
      return;
    }
    case 7:
    case 34: {
      const id = r.u16();
      let actionOffset = 0;
      if (code === 34) {
        r.u8();
        actionOffset = r.u16();
      }
      const offsetBase = r.pos - 2;
      const records: Extract<Character, { t: 'button' }>['records'] = [];
      for (;;) {
        const flags = r.u8();
        if (flags === 0 || r.pos >= next) break;
        const char = r.u16(), depth = r.u16();
        const m = r.matrix();
        const rec: (typeof records)[number] = { char, depth, m, states: flags & 0x0f };
        if (code === 34) {
          rec.cx = r.cxform(true);
          if (flags & 0x10) rec.filters = readFilters(r, c.notes);
          if (flags & 0x20) rec.blend = r.u8();
        }
        records.push(rec);
      }
      let js = '';
      if (code === 7) js = actionsToJs(r.b, r.pos, next).js;
      else if (actionOffset) {
        // Condition actions: the one that runs on release (over, down → over, up).
        let p = offsetBase + actionOffset;
        for (;;) {
          const rr = new Reader(r.b, p);
          const size = rr.u16();
          const cond = rr.u16();
          const body = rr.pos;
          const stop = size ? p + size : next;
          if (cond & 0x0008) {
            const res = actionsToJs(r.b, body, stop);
            js += (js ? '\n' : '') + res.js;
            if (!res.converted) c.notes.add('Some button scripts were too complex to convert.');
          } else if (cond & 0xfe77) c.notes.add('Button scripts for press, roll over and keys were left out (release scripts are kept).');
          if (!size) break;
          p += size;
          if (p >= next) break;
        }
      }
      c.chars.set(id, { t: 'button', records, js });
      return;
    }
    case 17:
      c.buttonSounds++;
      return;
    case 8:
      c.jpegTables = stripJpeg(r.bytes(next - r.pos));
      return;
    case 6: {
      const id = r.u16();
      let data = stripJpeg(r.bytes(next - r.pos));
      if (c.jpegTables && c.jpegTables.length > 4) {
        // Tables (without their end marker) then the picture (without its start marker).
        const t = c.jpegTables;
        const tEnd = t[t.length - 2] === 0xff && t[t.length - 1] === 0xd9 ? t.length - 2 : t.length;
        const dStart = data[0] === 0xff && data[1] === 0xd8 ? 2 : 0;
        const merged = new Uint8Array(tEnd + data.length - dStart);
        merged.set(t.subarray(0, tEnd));
        merged.set(data.subarray(dStart), tEnd);
        data = merged;
      }
      addImage(c, id, { file: data, mime: 'image/jpeg' });
      return;
    }
    case 21: {
      const id = r.u16();
      const data = stripJpeg(r.bytes(next - r.pos));
      addImage(c, id, { file: data, mime: imageKind(data).mime });
      return;
    }
    case 35:
    case 90: {
      const id = r.u16();
      const size = r.u32();
      if (code === 90) r.u16();
      const data = stripJpeg(r.bytes(size));
      const kind = imageKind(data);
      if (kind.mime !== 'image/jpeg') {
        addImage(c, id, { file: data, mime: kind.mime });
        return;
      }
      const alpha = await inflate(r.bytes(next - r.pos));
      addImage(c, id, { file: data, mime: 'image/jpeg', alpha: alpha.length ? alpha : undefined });
      return;
    }
    case 20:
    case 36: {
      const id = r.u16();
      const format = r.u8();
      const w = r.u16(), h = r.u16();
      const colors = format === 3 ? r.u8() + 1 : 0;
      const raw = await inflate(r.bytes(next - r.pos));
      const pixels = lossless(raw, format, w, h, colors, code === 36);
      if (pixels) addImage(c, id, { rgba: { w, h, pixels } });
      else c.notes.add('A picture in an unknown format was left out.');
      return;
    }
    case 10:
      c.fonts.set(r.u16(), readFont1(r, next));
      return;
    case 48:
    case 75: {
      const id = r.u16();
      c.fonts.set(id, readFont23(r, code === 75));
      return;
    }
    case 11:
    case 33: {
      const id = r.u16();
      c.chars.set(id, { t: 'text', paths: readText(r, code === 33, c.fonts, next) });
      return;
    }
    case 37: {
      const id = r.u16();
      c.chars.set(id, { t: 'edit', edit: readEditText(r, c.fonts) });
      return;
    }
    case 14: {
      const id = r.u16();
      const flags = r.u8();
      const format = flags >> 4, rate = RATES[(flags >> 2) & 3], is16 = !!(flags & 2), stereo = !!(flags & 1);
      r.u32();
      let data = r.bytes(next - r.pos);
      if (format === 2) data = data.subarray(2);
      const f = soundFile(format, rate, is16, stereo, data);
      if (!f) {
        c.notes.add('Sounds in Nellymoser or Speex format were left out.');
        return;
      }
      const mid = `swfsnd_${id}`;
      c.media.push({ id: mid, kind: 'audio', name: `${c.names.get(id) ?? `sound ${id}`}.${f.ext}`, file: f.file, mime: f.mime });
      c.chars.set(id, { t: 'sound', media: mid, format });
      return;
    }
    case 15: {
      const id = r.u16();
      const flags = r.u8();
      cur().push({ op: 'sound', id, stop: !!(flags & 0x20) });
      return;
    }
    case 89:
      c.notes.add('Sounds started by class name (StartSound2) were left out.');
      return;
    case 18:
    case 45: {
      r.u8();
      const f = r.u8();
      tl.stream = { format: f >> 4, rate: RATES[(f >> 2) & 3], is16: !!(f & 2), stereo: !!(f & 1) };
      return;
    }
    case 19:
      if (tl.stream) cur().push({ op: 'stream', data: r.bytes(next - r.pos) });
      return;
    case 56:
    case 76: {
      const n = r.u16();
      for (let i = 0; i < n; i++) {
        const id = r.u16();
        const name = r.str();
        if (id) c.names.set(id, name.replace(/^.*\./, ''));
      }
      return;
    }
    case 60:
      c.chars.set(r.u16(), { t: 'video' });
      c.notes.add('Embedded video was left out: play the movie with the SWF layer, or export the video as a file.');
      return;
    case 78:
      c.notes.add('9-slice scaling of symbols is not kept.');
      return;
    case 86: {
      const scenes = readU30(r);
      for (let i = 0; i < scenes; i++) {
        readU30(r);
        r.str();
      }
      const labels = readU30(r);
      for (let i = 0; i < labels; i++) {
        const frame = readU30(r);
        const name = r.str();
        // Labels of AS3 movies: kept on their frames.
        (tl.labels ??= []).push([frame, name]);
      }
      return;
    }
    default:
      return;
  }
}

function readU30(r: Reader): number {
  let v = 0;
  for (let i = 0; i < 5; i++) {
    const b = r.u8();
    v |= (b & 0x7f) << (7 * i);
    if (!(b & 0x80)) break;
  }
  return v >>> 0;
}

function imageId(c: Ctx, id: number): string | null {
  return c.chars.get(id)?.t === 'image' ? (c.chars.get(id) as { media: string }).media : null;
}

function addImage(c: Ctx, id: number, m: Omit<SwfMedia, 'id' | 'kind' | 'name'>) {
  const mid = `swfimg_${id}`;
  const ext = m.rgba || m.alpha ? 'png' : imageKind(m.file!).ext;
  c.media.push({ id: mid, kind: 'image', name: `${c.names.get(id) ?? `picture ${id}`}.${ext}`, ...m });
  c.chars.set(id, { t: 'image', media: mid });
}

/** Lossless picture data to straight RGBA. */
function lossless(raw: Uint8Array, format: number, w: number, h: number, colors: number, alpha: boolean): Uint8ClampedArray | null {
  const out = new Uint8ClampedArray(w * h * 4);
  const un = (v: number, a: number) => (a > 0 && a < 255 ? Math.min(255, Math.round((v * 255) / a)) : v);
  if (format === 3) {
    const cs = alpha ? 4 : 3;
    const pal = raw.subarray(0, colors * cs);
    const stride = (w + 3) & ~3;
    const base = colors * cs;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = raw[base + y * stride + x] ?? 0;
        const o = (y * w + x) * 4;
        const a = alpha ? pal[i * 4 + 3] ?? 255 : 255;
        out[o] = un(pal[i * cs] ?? 0, a);
        out[o + 1] = un(pal[i * cs + 1] ?? 0, a);
        out[o + 2] = un(pal[i * cs + 2] ?? 0, a);
        out[o + 3] = a;
      }
    return out;
  }
  if (format === 4) {
    const stride = (w * 2 + 3) & ~3;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const v = (raw[y * stride + x * 2] << 8) | raw[y * stride + x * 2 + 1];
        const o = (y * w + x) * 4;
        out[o] = ((v >> 10) & 31) * 8.25;
        out[o + 1] = ((v >> 5) & 31) * 8.25;
        out[o + 2] = (v & 31) * 8.25;
        out[o + 3] = 255;
      }
    return out;
  }
  if (format === 5) {
    for (let i = 0; i < w * h; i++) {
      const a = alpha ? raw[i * 4] : 255;
      out[i * 4] = un(raw[i * 4 + 1], a);
      out[i * 4 + 1] = un(raw[i * 4 + 2], a);
      out[i * 4 + 2] = un(raw[i * 4 + 3], a);
      out[i * 4 + 3] = a;
    }
    return out;
  }
  return null;
}

// ---------------------------------------------------------------- display list → layers

interface State {
  char: number;
  born: number;
  m: M;
  cx: Cx;
  ratio: number;
  name?: string;
  clip?: number;
  filters?: AnimFilter[];
  blend?: number;
  visible: boolean;
}

function sameM(a: M, b: M, tol = 1e-4, ttol = 0.01): boolean {
  for (let i = 0; i < 4; i++) if (Math.abs(a[i] - b[i]) > tol) return false;
  return Math.abs(a[4] - b[4]) <= ttol && Math.abs(a[5] - b[5]) <= ttol;
}

function sameState(a: State, b: State): boolean {
  return a.char === b.char && a.born === b.born && sameM(a.m, b.m) && a.cx.every((v, i) => Math.abs(v - b.cx[i]) < 1e-3) && a.ratio === b.ratio && a.name === b.name && a.clip === b.clip && a.blend === b.blend && a.visible === b.visible && JSON.stringify(a.filters ?? null) === JSON.stringify(b.filters ?? null);
}

/** Display list per frame: depth → state. */
function simulate(tl: Timeline): Map<number, State>[] {
  const out: Map<number, State>[] = [];
  let list = new Map<number, State>();
  const total = Math.max(tl.frameCount, tl.frames.length);
  for (let f = 0; f < total; f++) {
    const ops = tl.frames[f] ?? [];
    const next = new Map(list);
    for (const o of ops) {
      if (o.op === 'remove') next.delete(o.depth);
      else if (o.op === 'place') {
        const old = next.get(o.depth);
        if (!o.move || !old) {
          if (o.char === undefined) continue;
          next.set(o.depth, { char: o.char, born: f, m: o.m ?? IDENTITY, cx: o.cx ?? CX_ID, ratio: o.ratio ?? 0, name: o.name, clip: o.clip, filters: o.filters, blend: o.blend, visible: o.visible ?? true });
        } else {
          const s: State = { ...old };
          if (o.char !== undefined && o.char !== old.char) {
            s.char = o.char;
            s.born = f;
          }
          if (o.m) s.m = o.m;
          if (o.cx) s.cx = o.cx;
          if (o.ratio !== undefined) s.ratio = o.ratio;
          if (o.name !== undefined) s.name = o.name;
          if (o.clip !== undefined) s.clip = o.clip;
          if (o.filters) s.filters = o.filters;
          if (o.blend !== undefined) s.blend = o.blend;
          if (o.visible !== undefined) s.visible = o.visible;
          next.set(o.depth, s);
        }
      }
    }
    list = next;
    out.push(list);
  }
  return out;
}

interface Builder {
  c: Ctx;
  anim: Animation;
  symbols: Map<number, string>;
  shapeSymbols: Map<number, string>;
}

const isIdCx = (cx: Cx) => cx.every((v, i) => Math.abs(v - CX_ID[i]) < 1e-3);

function cxOf(cx: Cx): { alpha: number; cx?: ColorTransform } {
  const alpha = Math.max(0, Math.min(1, cx[3] + cx[7] / 255));
  const rgbId = Math.abs(cx[0] - 1) < 1e-3 && Math.abs(cx[1] - 1) < 1e-3 && Math.abs(cx[2] - 1) < 1e-3 && !cx[4] && !cx[5] && !cx[6];
  return rgbId ? { alpha } : { alpha, cx: [cx[0], cx[1], cx[2], cx[4], cx[5], cx[6]] };
}

/** The element a placement shows (null when the character cannot be shown). */
function elementFor(b: Builder, s: State, id: string): AnimElement | null {
  const ch = b.c.chars.get(s.char);
  if (!ch) return null;
  const m = pxMatrix(s.m);
  const needsInstance = !isIdCx(s.cx) || !!s.name || !!s.filters?.length || (s.blend !== undefined && !!BLENDS[s.blend]) || !s.visible;
  const instance = (symbol: string): AnimElement => {
    const { alpha, cx } = cxOf(s.cx);
    const el: Extract<AnimElement, { kind: 'instance' }> = { id, kind: 'instance', symbol, matrix: m, alpha: s.visible ? alpha : 0 };
    if (cx) el.cx = cx;
    if (s.name) el.name = s.name;
    if (s.filters?.length) el.filters = s.filters;
    if (s.blend !== undefined && BLENDS[s.blend]) el.blend = BLENDS[s.blend] as Extract<AnimElement, { kind: 'instance' }>['blend'];
    return el;
  };
  switch (ch.t) {
    case 'shape':
    case 'text':
      if (needsInstance) return instance(shapeSymbol(b, s.char, ch.paths, ch.t === 'text' ? 'Text' : 'Shape'));
      return { id, kind: 'shape', paths: ch.paths, matrix: m };
    case 'morph':
      return { id, kind: 'shape', paths: morphPaths(ch.morph, s.ratio / 65535, (bid) => imageId(b.c, bid)), matrix: m };
    case 'sprite':
      return instance(spriteSymbol(b, s.char));
    case 'button': {
      const el = instance(buttonSymbol(b, s.char)) as Extract<AnimElement, { kind: 'instance' }>;
      if (ch.js.trim()) el.onRelease = ch.js;
      return el;
    }
    case 'edit': {
      const e = ch.edit;
      const el: Extract<AnimElement, { kind: 'text' }> = {
        id, kind: 'text', text: e.text, font: e.font, size: e.size, color: e.color.slice(0, 7), align: e.align,
        matrix: mul(m, [1, 0, 0, 1, px(e.bounds.x0), px(e.bounds.y0)]), w: px(e.bounds.x1 - e.bounds.x0), h: px(e.bounds.y1 - e.bounds.y0),
      };
      if (e.variable) el.variable = e.variable;
      if (s.name) el.name = s.name;
      if (e.bold) el.bold = true;
      if (e.italic) el.italic = true;
      return el;
    }
    default:
      return null;
  }
}

function shapeSymbol(b: Builder, char: number, paths: VPath[], base: string): string {
  let id = b.shapeSymbols.get(char);
  if (id) return id;
  const sym = symbolWith(b, b.c.names.get(char) ?? `${base} ${char}`, 'graphic', { layers: [layerOf('Layer 1', 0, [{ at: 0, duration: 1, elements: [{ id: newId('e'), kind: 'shape', paths }] }])] });
  b.shapeSymbols.set(char, sym.id);
  return sym.id;
}

function symbolWith(b: Builder, name: string, kind: AnimSymbol['kind'], timeline: AnimTimeline): AnimSymbol {
  const sym: AnimSymbol = { id: newId('sy'), name, kind, timeline };
  b.anim.library.push(sym);
  return sym;
}

function layerOf(name: string, i: number, keyframes: AnimKeyframe[]): AnimLayer {
  return { id: newId('al'), name, kind: 'normal', visible: true, locked: false, color: LAYER_COLORS[i % LAYER_COLORS.length], keyframes };
}

function spriteSymbol(b: Builder, char: number): string {
  const have = b.symbols.get(char);
  if (have) return have;
  const ch = b.c.chars.get(char) as Extract<Character, { t: 'sprite' }>;
  const sym = symbolWith(b, b.c.names.get(char) ?? `Sprite ${char}`, 'movieclip', { layers: [] });
  b.symbols.set(char, sym.id);
  sym.timeline = buildTimeline(b, ch.tl);
  return sym.id;
}

function buttonSymbol(b: Builder, char: number): string {
  const have = b.symbols.get(char);
  if (have) return have;
  const ch = b.c.chars.get(char) as Extract<Character, { t: 'button' }>;
  const sym = symbolWith(b, b.c.names.get(char) ?? `Button ${char}`, 'button', { layers: [] });
  b.symbols.set(char, sym.id);
  const depths = [...new Set(ch.records.map((r) => r.depth))].sort((x, y) => y - x);
  sym.timeline.layers = depths.map((depth, i) => {
    const recs = ch.records.filter((r) => r.depth === depth);
    const id = newId('e');
    const keys: AnimKeyframe[] = [];
    for (let state = 0; state < 4; state++) {
      const rec = recs.find((r) => r.states & (1 << state));
      const el = rec ? elementFor(b, { char: rec.char, born: 0, m: rec.m, cx: rec.cx ?? CX_ID, ratio: 0, filters: rec.filters, blend: rec.blend, visible: true }, id) : null;
      keys.push({ at: state, duration: 1, elements: el ? [el] : [] });
    }
    return layerOf(`Layer ${depths.length - i}`, i, keys);
  });
  return sym.id;
}

/** How far a frame's state is along from `a` to `z` (the component that changes most). */
function progress(a: State, z: State, s: State): number | null {
  const da = decomposeTw(a), dz = decomposeTw(z), ds = decomposeTw(s);
  let best = -1, t = 0;
  const comps: [number, number, number, number][] = [
    [da.x, dz.x, ds.x, 1 / 20], [da.y, dz.y, ds.y, 1 / 20], [da.sx, dz.sx, ds.sx, 100], [da.sy, dz.sy, ds.sy, 100], [da.r, dz.r, ds.r, 100],
    [a.cx[3], z.cx[3], s.cx[3], 100], [a.ratio, z.ratio, s.ratio, 0.01],
  ];
  for (const [p, q, v, w] of comps) {
    const span = Math.abs(q - p) * w;
    if (span > best && Math.abs(q - p) > 1e-9) {
      best = span;
      t = (v - p) / (q - p);
    }
  }
  return best < 0 ? null : t;
}

function decomposeTw(s: State) {
  const m = s.m;
  return { x: m[4], y: m[5], sx: Math.hypot(m[0], m[1]), sy: Math.hypot(m[2], m[3]), r: Math.atan2(m[1], m[0]) };
}

/** Whether frames a…z of a run are what a tween from a to z (with this ease) would show. */
function tweenFits(run: State[], a: number, z: number): number | null {
  const A = run[a], Z = run[z];
  if (A.char !== Z.char || A.born !== Z.born || A.name !== Z.name || A.clip !== Z.clip || A.blend !== Z.blend || A.visible !== Z.visible) return null;
  if (JSON.stringify(A.filters?.map((f) => f.type) ?? null) !== JSON.stringify(Z.filters?.map((f) => f.type) ?? null)) return null;
  // Ease from the in-between frames' progress (least squares on t = u + e·u·(1−u)).
  let num = 0, den = 0;
  for (let i = a + 1; i < z; i++) {
    const u = (i - a) / (z - a);
    const t = progress(A, Z, run[i]);
    if (t === null) return null;
    const k = u * (1 - u);
    num += (t - u) * k;
    den += k * k;
  }
  const e = den > 0 ? Math.max(-1, Math.min(1, num / den)) : 0;
  const ease = Math.round(e * 100);
  const ma = pxMatrix(A.m), mz = pxMatrix(Z.m);
  for (let i = a + 1; i < z; i++) {
    const t = eased((i - a) / (z - a), ease);
    const want = lerpMatrix(ma, mz, t);
    if (!sameM(want, pxMatrix(run[i].m), 0.012, 0.6)) return null;
    for (let k = 0; k < 8; k++) {
      const v = A.cx[k] + (Z.cx[k] - A.cx[k]) * t;
      if (Math.abs(v - run[i].cx[k]) > (k < 4 ? 0.02 : 3)) return null;
    }
    if (Math.abs(A.ratio + (Z.ratio - A.ratio) * t - run[i].ratio) > 400) return null;
  }
  return ease;
}

/** One layer's keyframes from its depth's states (null = nothing there), with tweens found again. */
function keysFor(b: Builder, states: (State | null)[]): AnimKeyframe[] {
  const keys: AnimKeyframe[] = [];
  let ids = new Map<string, string>();
  const idFor = (s: State) => {
    const k = `${s.char}@${s.born}`;
    let id = ids.get(k);
    if (!id) {
      id = newId('e');
      ids.set(k, id);
    }
    return id;
  };
  const push = (at: number, duration: number, s: State | null, tween?: { type: 'classic' | 'shape'; ease: number }) => {
    const el = s ? elementFor(b, s, idFor(s)) : null;
    const k: AnimKeyframe = { at, duration, elements: el ? [el] : [] };
    if (tween && el) k.tween = tween;
    keys.push(k);
  };
  let f = 0;
  const n = states.length;
  while (f < n) {
    const s = states[f];
    if (!s) {
      let g = f + 1;
      while (g < n && !states[g]) g++;
      push(f, g - f, null);
      f = g;
      continue;
    }
    // Frames that look the same.
    let h = f + 1;
    while (h < n && states[h] && sameState(states[h]!, s)) h++;
    if (h >= n || !states[h] || states[h]!.born !== s.born || states[h]!.char !== s.char) {
      push(f, h - f, s);
      f = h;
      continue;
    }
    // Something changes at h: hold up to h − 1, then look for the longest tween from h − 1.
    const startAt = h - 1;
    if (startAt > f) push(f, startAt - f, s);
    const run: State[] = [];
    for (let i = startAt; i < n && states[i] && states[i]!.born === s.born && states[i]!.char === s.char; i++) run.push(states[i]!);
    let best = 1, bestEase = 0;
    for (let z = 2; z < run.length; z++) {
      const e = tweenFits(run, 0, z);
      if (e === null) break;
      best = z;
      bestEase = e;
    }
    const isMorph = b.c.chars.get(s.char)?.t === 'morph';
    if (best >= 2) push(startAt, best, run[0], { type: isMorph ? 'shape' : 'classic', ease: bestEase });
    else push(startAt, 1, run[0]);
    f = startAt + (best >= 2 ? best : 1);
  }
  ids = new Map();
  return keys;
}

function buildTimeline(b: Builder, tl: Timeline): AnimTimeline {
  const frames = simulate(tl);
  const n = Math.max(1, frames.length);
  const depths = [...new Set(frames.flatMap((m) => [...m.keys()]))].sort((x, y) => y - x);
  const layers: AnimLayer[] = [];
  const clipOf = new Map<number, number>();
  const depthOf = new Map<AnimLayer, number>();
  depths.forEach((depth, i) => {
    const states = frames.map((m) => m.get(depth) ?? null);
    const first = states.find(Boolean);
    const ch = first ? b.c.chars.get(first.char) : undefined;
    const label = first?.name ? first.name : ch?.t === 'sprite' || ch?.t === 'button' ? b.c.names.get(first!.char) ?? `Layer ${depth}` : `Layer ${depth}`;
    const l = layerOf(label, i, keysFor(b, states));
    depthOf.set(l, depth);
    if (first?.clip) clipOf.set(depth, first.clip);
    layers.push(l);
  });
  // Masks: the masking depth sits right above the depths it clips, which become masked.
  for (const [depth, clip] of clipOf) {
    const mi = layers.findIndex((l) => depthOf.get(l) === depth);
    if (mi < 0) continue;
    const [mask] = layers.splice(mi, 1);
    mask.kind = 'mask';
    const inside = layers.filter((l) => depthOf.get(l)! > depth && depthOf.get(l)! <= clip && l.kind === 'normal');
    if (!inside.length) {
      mask.kind = 'guide';
      layers.splice(mi, 0, mask);
      continue;
    }
    const top = layers.indexOf(inside[0]);
    layers.splice(top, 0, mask);
    for (const l of inside) l.kind = 'masked';
  }
  // Labels, scripts and sounds on layers of their own at the top.
  const marks: AnimKeyframe[] = [];
  const labels = new Map<number, string>(tl.labels ?? []);
  tl.frames.forEach((ops, f) => {
    const label = ops.find((o): o is Extract<Op, { op: 'label' }> => o.op === 'label')?.name ?? labels.get(f);
    const script = ops.filter((o): o is Extract<Op, { op: 'script' }> => o.op === 'script').map((o) => o.js).join('\n');
    if (label || script) marks.push({ at: f, duration: 1, elements: [], ...(label ? { label } : {}), ...(script ? { script } : {}) });
  });
  const sounds: Extract<Op, { op: 'sound' }>[][] = tl.frames.map((ops) => ops.filter((o): o is Extract<Op, { op: 'sound' }> => o.op === 'sound' && !o.stop));
  const soundLayers: AnimLayer[] = [];
  const most = Math.max(0, ...sounds.map((s) => s.length));
  for (let k = 0; k < most; k++) {
    const keys: AnimKeyframe[] = [];
    sounds.forEach((list, f) => {
      const op = list[k];
      const ch = op ? b.c.chars.get(op.id) : undefined;
      if (ch?.t === 'sound') keys.push({ at: f, duration: 1, elements: [], sound: ch.media });
    });
    if (keys.length) soundLayers.push(layerOf(k ? `Sounds ${k + 1}` : 'Sounds', layers.length + k, spread(keys, n)));
  }
  // A streamed sound (music synced to the timeline) becomes one sound that starts where it began.
  if (tl.stream) {
    const blocks = tl.frames.map((ops, f) => [f, ops.filter((o): o is Extract<Op, { op: 'stream' }> => o.op === 'stream')] as const).filter(([, l]) => l.length);
    if (blocks.length) {
      const st = tl.stream;
      const parts = blocks.flatMap(([, l]) => l.map((o) => (st.format === 2 ? o.data.subarray(4) : o.data)));
      let total = 0;
      for (const p of parts) total += p.length;
      const all = new Uint8Array(total);
      let o = 0;
      for (const p of parts) {
        all.set(p, o);
        o += p.length;
      }
      const f = st.format === 1 ? { file: wav(concatAdpcm(parts, st.stereo ? 2 : 1), st.rate, st.stereo ? 2 : 1, 16), mime: 'audio/wav', ext: 'wav' } : soundFile(st.format, st.rate, st.is16, st.stereo, all);
      if (f) {
        const mid = `swfstream_${b.c.media.length}`;
        b.c.media.push({ id: mid, kind: 'audio', name: `${b.anim.name} music.${f.ext}`, file: f.file, mime: f.mime });
        soundLayers.push(layerOf('Music', layers.length + soundLayers.length, spread([{ at: blocks[0][0], duration: 1, elements: [], sound: mid }], n)));
      } else b.c.notes.add('A streamed sound in Nellymoser or Speex format was left out.');
    }
  }
  const out: AnimLayer[] = [];
  if (marks.length) out.push(layerOf('Actions', 0, spread(marks, n)));
  out.push(...soundLayers, ...layers);
  if (!out.length) out.push(layerOf('Layer 1', 0, [{ at: 0, duration: n, elements: [] }]));
  // Every layer reaches the last frame.
  for (const l of out) {
    const last = l.keyframes[l.keyframes.length - 1];
    if (last && last.at + last.duration < n) last.duration = n - last.at;
  }
  return { layers: out };
}

function concatAdpcm(parts: Uint8Array[], channels: number): Int16Array {
  const all = parts.map((p) => adpcm(p, channels));
  let n = 0;
  for (const a of all) n += a.length;
  const out = new Int16Array(n);
  let o = 0;
  for (const a of all) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

/** Single-frame marks into spans that fill the layer (blank keyframes in between). */
function spread(marks: AnimKeyframe[], n: number): AnimKeyframe[] {
  const sorted = [...marks].sort((a, b) => a.at - b.at);
  const out: AnimKeyframe[] = [];
  if (!sorted.length || sorted[0].at > 0) out.push({ at: 0, duration: sorted[0]?.at ?? n, elements: [] });
  sorted.forEach((k, i) => {
    const end = i + 1 < sorted.length ? sorted[i + 1].at : n;
    out.push({ ...k, duration: Math.max(1, end - k.at) });
  });
  return out;
}

/** Reads a SWF file into an animation. */
export async function readSwf(bytes: Uint8Array, name: string): Promise<SwfImport> {
  if (bytes.length < 8) throw new Error('This file is too short to be a Flash movie.');
  const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
  const version = bytes[3];
  let body: Uint8Array;
  if (sig === 'FWS') body = bytes;
  else if (sig === 'CWS') {
    const rest = await inflate(bytes.subarray(8));
    body = new Uint8Array(8 + rest.length);
    body.set(bytes.subarray(0, 8));
    body.set(rest, 8);
  } else if (sig === 'ZWS') {
    const total = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
    if (bytes.length < 17 || total > 256 * 1024 * 1024) throw new Error('This LZMA-compressed movie is damaged.');
    const rest = lzmaDecode(bytes.subarray(12, 17), bytes.subarray(17), Math.max(0, total - 8));
    body = new Uint8Array(8 + rest.length);
    body.set(bytes.subarray(0, 8));
    body.set(rest, 8);
  }
  else throw new Error('This is not a Flash movie (SWF).');
  const r = new Reader(body, 8);
  const frame = r.rect();
  const fps = r.u16() / 256 || 24;
  const frames = r.u16();
  const c: Ctx = { version, chars: new Map(), fonts: new Map(), media: [], notes: new Set(), names: new Map(), jpegTables: null, background: '#ffffff', buttonSounds: 0 };
  // Library names first (they come late in the file), so symbols and media get them.
  prescanNames(c, body, r.pos);
  const main = await readTags(c, body, r.pos, body.length, frames);
  if (c.buttonSounds) c.notes.add('Button sounds were left out.');
  const anim: Animation = {
    id: newId('an'), name: name.replace(/\.swf$/i, '') || 'Movie', width: Math.max(1, Math.round(px(frame.x1 - frame.x0))), height: Math.max(1, Math.round(px(frame.y1 - frame.y0))),
    fps: Math.round(fps * 100) / 100, background: c.background, timeline: { layers: [] }, library: [],
  };
  const b: Builder = { c, anim, symbols: new Map(), shapeSymbols: new Map() };
  anim.timeline = buildTimeline(b, main);
  if (frame.x0 || frame.y0) {
    // A stage that does not start at 0, 0: move everything so it does.
    for (const l of anim.timeline.layers) for (const k of l.keyframes) for (const el of k.elements) if ('matrix' in el && el.matrix) el.matrix = mul([1, 0, 0, 1, -px(frame.x0), -px(frame.y0)], el.matrix);
  }
  return { anim, media: c.media, notes: [...c.notes], version };
}

function prescanNames(c: Ctx, b: Uint8Array, start: number) {
  const r = new Reader(b, start);
  while (r.pos < b.length) {
    const head = r.u16();
    let len = head & 0x3f;
    const code = head >> 6;
    if (len === 0x3f) len = r.u32();
    const next = r.pos + len;
    if (code === 56 || code === 76) {
      const n = r.u16();
      for (let i = 0; i < n && r.pos < next; i++) {
        const id = r.u16();
        const nm = r.str();
        if (id) c.names.set(id, nm.replace(/^.*\./, ''));
      }
    }
    if (code === 0) break;
    r.pos = next;
  }
}
