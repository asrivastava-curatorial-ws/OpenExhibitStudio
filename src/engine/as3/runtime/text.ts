// flash.text: TextField (dynamic and input text with formats, word wrap, auto size, scrolling,
// HTML text and editing) and TextFormat.

import type { AnimElement } from '../../../shared/model';
import { BoxBuilder, type Box, type M } from '../../anim/geom';
import { AS3Object, define, type AS3Context } from './core';
import { Event, TextEvent, props } from './events';
import { Rectangle } from './geom';
import { InteractiveObject, hooks } from './display';
import type { DrawState } from './draw';

type G = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export class TextFormat extends AS3Object {
  font: string | null;
  size: number | null;
  color: number | null;
  bold: boolean | null;
  italic: boolean | null;
  underline: boolean | null;
  url: string | null;
  target: string | null;
  align: string | null;
  leftMargin: number | null;
  rightMargin: number | null;
  indent: number | null;
  leading: number | null;
  letterSpacing: number | null = null;
  kerning: boolean | null = null;
  blockIndent: number | null = null;
  bullet: boolean | null = null;
  tabStops: number[] | null = null;
  display = 'block';
  constructor(font: unknown = null, size: unknown = null, color: unknown = null, bold: unknown = null, italic: unknown = null, underline: unknown = null, url: unknown = null, target: unknown = null, align: unknown = null, leftMargin: unknown = null, rightMargin: unknown = null, indent: unknown = null, leading: unknown = null) {
    super();
    const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
    const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    const b = (v: unknown) => (v === null || v === undefined ? null : !!v);
    this.font = s(font);
    this.size = num(size);
    this.color = color === null || color === undefined ? null : Number(color) >>> 0;
    this.bold = b(bold);
    this.italic = b(italic);
    this.underline = b(underline);
    this.url = s(url);
    this.target = s(target);
    this.align = s(align);
    this.leftMargin = num(leftMargin);
    this.rightMargin = num(rightMargin);
    this.indent = num(indent);
    this.leading = num(leading);
  }
}

/** A complete format (every field known). */
interface Fmt {
  font: string;
  size: number;
  color: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  url: string;
  align: string;
  leading: number;
  letterSpacing: number;
  leftMargin: number;
  rightMargin: number;
  indent: number;
}

const BASE: Fmt = { font: 'Times New Roman', size: 12, color: 0, bold: false, italic: false, underline: false, url: '', align: 'left', leading: 0, letterSpacing: 0, leftMargin: 0, rightMargin: 0, indent: 0 };

function merge(f: Fmt, t: TextFormat): Fmt {
  return {
    font: t.font ?? f.font, size: t.size ?? f.size, color: t.color ?? f.color, bold: t.bold ?? f.bold, italic: t.italic ?? f.italic, underline: t.underline ?? f.underline,
    url: t.url ?? f.url, align: t.align ?? f.align, leading: t.leading ?? f.leading, letterSpacing: t.letterSpacing ?? f.letterSpacing,
    leftMargin: t.leftMargin ?? f.leftMargin, rightMargin: t.rightMargin ?? f.rightMargin, indent: t.indent ?? f.indent,
  };
}

function toTextFormat(f: Fmt): TextFormat {
  const t = new TextFormat(f.font, f.size, f.color, f.bold, f.italic, f.underline, f.url || null, null, f.align, f.leftMargin, f.rightMargin, f.indent, f.leading);
  t.letterSpacing = f.letterSpacing;
  return t;
}

const sameFmt = (a: Fmt, b: Fmt) => a === b || (a.font === b.font && a.size === b.size && a.color === b.color && a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.url === b.url && a.align === b.align && a.leading === b.leading && a.letterSpacing === b.letterSpacing);

export function cssFont(f: Fmt): string {
  const fam = f.font === '_sans' ? 'sans-serif' : f.font === '_serif' ? 'serif' : f.font === '_typewriter' ? 'monospace' : `"${f.font}", "Noto Sans", sans-serif`;
  return `${f.italic ? 'italic ' : ''}${f.bold ? '700' : '400'} ${Math.max(1, f.size)}px ${fam}`;
}

let mctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
function measure(): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D {
  if (!mctx) {
    if (typeof OffscreenCanvas !== 'undefined') mctx = new OffscreenCanvas(4, 4).getContext('2d') as any;
    else if (typeof document !== 'undefined') mctx = document.createElement('canvas').getContext('2d');
    else {
      // No canvas (checks without a browser): characters are 0.55 of the font size wide.
      let size = 12;
      mctx = {
        set font(f: string) { size = Number(/(\d+(?:\.\d+)?)px/.exec(f)?.[1] ?? 12); },
        get font() { return `${size}px sans-serif`; },
        measureText: (t: string) => ({ width: t.length * size * 0.55 }),
      } as any;
    }
  }
  return mctx!;
}

interface Seg {
  text: string;
  fmt: Fmt;
  x: number;
  w: number;
  start: number;
}

interface Line {
  segs: Seg[];
  start: number;
  end: number;
  width: number;
  ascent: number;
  descent: number;
  height: number;
  align: string;
  /** Characters' x positions (start of each char, plus the end). */
  xs: number[];
}

const GUTTER = 2;

export class TextField extends InteractiveObject {
  _text = '';
  _fmts: Fmt[] = [];
  _default: Fmt = { ...BASE };
  _w = 100;
  _h = 100;
  _autoSize = 'none';
  _wordWrap = false;
  _multiline = false;
  _selectable = true;
  _type = 'dynamic';
  _border = false;
  _borderColor = 0;
  _background = false;
  _backgroundColor = 0xffffff;
  _maxChars = 0;
  _restrict: string | null = null;
  _password = false;
  _scrollV = 1;
  _scrollH = 0;
  _caret = 0;
  _selBegin = 0;
  _selEnd = 0;
  _lines: Line[] | null = null;
  _embedFonts = false;
  _condenseWhite = false;
  _antiAlias = 'normal';
  /** Exhibit variable this field shows (timeline dynamic text). */
  _variable: string | null = null;
  _textSet = false;

  get _isTextField() {
    return true;
  }

  private dirty() {
    this._lines = null;
  }

  // ------------------------------------------------------------ text and formats

  get text() {
    return this._shown();
  }
  set text(v: string) {
    this._setText(v === null || v === undefined ? '' : String(v));
  }

  _shown(): string {
    if (this._variable && !this._textSet) {
      const v = this._ctx?.env.vars?.()[this._variable];
      return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    }
    return this._text;
  }

  _setText(s: string) {
    const t = s.replace(/\r\n|\n/g, '\r');
    this._text = t;
    this._fmts = new Array(t.length).fill(this._default);
    this._textSet = true;
    this._caret = Math.min(this._caret, t.length);
    this._selBegin = this._selEnd = this._caret;
    this.dirty();
    this.autoSizeNow();
  }

  get htmlText(): string {
    let out = '';
    let para = '';
    let cur: Fmt | null = null;
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const open = (f: Fmt) => `<FONT FACE="${f.font}" SIZE="${f.size}" COLOR="#${f.color.toString(16).padStart(6, '0').toUpperCase()}" LETTERSPACING="${f.letterSpacing}" KERNING="0">${f.bold ? '<B>' : ''}${f.italic ? '<I>' : ''}${f.underline ? '<U>' : ''}`;
    const close = (f: Fmt) => `${f.underline ? '</U>' : ''}${f.italic ? '</I>' : ''}${f.bold ? '</B>' : ''}</FONT>`;
    const flush = (align: string) => {
      if (cur) para += close(cur);
      out += `<P ALIGN="${align.toUpperCase()}">${para}</P>`;
      para = '';
      cur = null;
    };
    let align = (this._fmts[0] ?? this._default).align;
    for (let i = 0; i < this._text.length; i++) {
      const ch = this._text[i], f = this._fmts[i] ?? this._default;
      if (ch === '\r') {
        flush(align);
        align = (this._fmts[i + 1] ?? this._default).align;
        continue;
      }
      if (!cur || !sameFmt(cur, f)) {
        if (cur) para += close(cur);
        para += open(f);
        cur = f;
      }
      para += esc(ch);
    }
    flush(align);
    return out;
  }
  set htmlText(v: string) {
    const { text, fmts } = parseHtml(String(v ?? ''), this._default, this._condenseWhite);
    this._text = text;
    this._fmts = fmts;
    this._textSet = true;
    this._caret = Math.min(this._caret, text.length);
    this.dirty();
    this.autoSizeNow();
  }

  get length() { return this._shown().length; }
  get defaultTextFormat() { return toTextFormat(this._default); }
  set defaultTextFormat(t: TextFormat) {
    if (t instanceof TextFormat) this._default = merge(this._default, t);
  }
  get textColor() { return (this._fmts[0] ?? this._default).color; }
  set textColor(v: number) {
    const c = Number(v) >>> 0;
    this._default = { ...this._default, color: c };
    const cache = new Map<Fmt, Fmt>();
    this._fmts = this._fmts.map((f) => {
      let g = cache.get(f);
      if (!g) cache.set(f, (g = { ...f, color: c }));
      return g;
    });
  }

  setTextFormat(t: TextFormat, begin: unknown = -1, end: unknown = -1) {
    if (!(t instanceof TextFormat)) return;
    let b = Number(begin) | 0, e = Number(end) | 0;
    if (b < 0) {
      b = 0;
      e = this._text.length;
    } else if (e < 0) e = b + 1;
    e = Math.min(e, this._text.length);
    const cache = new Map<Fmt, Fmt>();
    for (let i = b; i < e; i++) {
      const f = this._fmts[i] ?? this._default;
      let g = cache.get(f);
      if (!g) cache.set(f, (g = merge(f, t)));
      this._fmts[i] = g;
    }
    // Paragraph formats (alignment) apply to whole paragraphs.
    if (t.align !== null) {
      let s = b;
      while (s > 0 && this._text[s - 1] !== '\r') s--;
      let x = e;
      while (x < this._text.length && this._text[x] !== '\r') x++;
      for (let i = s; i < x; i++) this._fmts[i] = { ...this._fmts[i], align: t.align };
    }
    this.dirty();
    this.autoSizeNow();
  }

  getTextFormat(begin: unknown = -1, end: unknown = -1): TextFormat {
    let b = Number(begin) | 0, e = Number(end) | 0;
    if (b < 0) {
      b = 0;
      e = this._text.length;
    } else if (e < 0) e = b + 1;
    const list = this._fmts.slice(b, Math.max(b + 1, e));
    if (!list.length) return toTextFormat(this._default);
    const t = toTextFormat(list[0]);
    for (const f of list) {
      if (f.font !== t.font) t.font = null;
      if (f.size !== t.size) t.size = null;
      if (f.color !== t.color) t.color = null;
      if (f.bold !== t.bold) t.bold = null;
      if (f.italic !== t.italic) t.italic = null;
      if (f.underline !== t.underline) t.underline = null;
      if (f.align !== t.align) t.align = null;
    }
    return t;
  }

  appendText(s: unknown) {
    this.replaceText(this._text.length, this._text.length, String(s));
  }

  replaceText(begin: unknown, end: unknown, s: unknown) {
    const b = Math.max(0, Math.min(Number(begin) | 0, this._text.length)), e = Math.max(b, Math.min(Number(end) | 0, this._text.length));
    const add = String(s).replace(/\r\n|\n/g, '\r');
    const f = this._fmts[Math.max(0, b - 1)] ?? this._default;
    this._text = this._text.slice(0, b) + add + this._text.slice(e);
    this._fmts.splice(b, e - b, ...new Array(add.length).fill(f));
    this._textSet = true;
    this.dirty();
    this.autoSizeNow();
  }

  replaceSelectedText(s: unknown) {
    const b = Math.min(this._selBegin, this._selEnd), e = Math.max(this._selBegin, this._selEnd);
    this.replaceText(b, e, s);
    this._caret = this._selBegin = this._selEnd = b + String(s).length;
  }

  setSelection(b: unknown, e: unknown) {
    this._selBegin = Math.max(0, Math.min(Number(b) | 0, this._text.length));
    this._selEnd = Math.max(0, Math.min(Number(e) | 0, this._text.length));
    this._caret = this._selEnd;
  }

  get caretIndex() { return this._caret; }
  get selectionBeginIndex() { return Math.min(this._selBegin, this._selEnd); }
  get selectionEndIndex() { return Math.max(this._selBegin, this._selEnd); }

  // ------------------------------------------------------------ properties

  get autoSize() { return this._autoSize; }
  set autoSize(v: string) {
    const s = String(v);
    this._autoSize = s === 'true' ? 'left' : s === 'false' ? 'none' : s;
    this.autoSizeNow();
  }
  get wordWrap() { return this._wordWrap; }
  set wordWrap(v: boolean) { this._wordWrap = !!v; this.dirty(); this.autoSizeNow(); }
  get multiline() { return this._multiline; }
  set multiline(v: boolean) { this._multiline = !!v; }
  get selectable() { return this._selectable; }
  set selectable(v: boolean) { this._selectable = !!v; }
  get type() { return this._type; }
  set type(v: string) { this._type = String(v) === 'input' ? 'input' : 'dynamic'; }
  get border() { return this._border; }
  set border(v: boolean) { this._border = !!v; }
  get borderColor() { return this._borderColor; }
  set borderColor(v: number) { this._borderColor = Number(v) >>> 0; }
  get background() { return this._background; }
  set background(v: boolean) { this._background = !!v; }
  get backgroundColor() { return this._backgroundColor; }
  set backgroundColor(v: number) { this._backgroundColor = Number(v) >>> 0; }
  get maxChars() { return this._maxChars; }
  set maxChars(v: number) { this._maxChars = Math.max(0, Number(v) | 0); }
  get restrict() { return this._restrict; }
  set restrict(v: string | null) { this._restrict = v === null || v === undefined ? null : String(v); }
  get displayAsPassword() { return this._password; }
  set displayAsPassword(v: boolean) { this._password = !!v; this.dirty(); }
  get embedFonts() { return this._embedFonts; }
  set embedFonts(v: boolean) { this._embedFonts = !!v; }
  get antiAliasType() { return this._antiAlias; }
  set antiAliasType(v: string) { this._antiAlias = String(v); }
  get gridFitType() { return 'pixel'; }
  set gridFitType(_v: string) {}
  get sharpness() { return 0; }
  set sharpness(_v: number) {}
  get thickness() { return 0; }
  set thickness(_v: number) {}
  get condenseWhite() { return this._condenseWhite; }
  set condenseWhite(v: boolean) { this._condenseWhite = !!v; }
  get mouseWheelEnabled() { return true; }
  set mouseWheelEnabled(_v: boolean) {}
  get alwaysShowSelection() { return false; }
  set alwaysShowSelection(_v: boolean) {}
  get useRichTextClipboard() { return false; }
  set useRichTextClipboard(_v: boolean) {}
  get styleSheet() { return null; }
  set styleSheet(_v: unknown) {}
  get textInteractionMode() { return 'normal'; }

  get width() { return this._w * Math.abs(this._getDec().sx); }
  set width(v: number) {
    this._w = Math.max(0, Number(v) / (Math.abs(this._getDec().sx) || 1));
    this.dirty();
  }
  get height() { return this._h * Math.abs(this._getDec().sy); }
  set height(v: number) {
    this._h = Math.max(0, Number(v) / (Math.abs(this._getDec().sy) || 1));
  }

  get textWidth() {
    const ls = this.layout();
    return Math.max(0, ...ls.map((l) => l.width));
  }
  get textHeight() {
    return this.layout().reduce((s, l) => s + l.height, 0);
  }
  get numLines() { return this.layout().length; }
  get scrollV() { return this._scrollV; }
  set scrollV(v: number) { this._scrollV = Math.max(1, Math.min(this.maxScrollV, Number(v) | 0)); }
  get maxScrollV() {
    const ls = this.layout();
    let h = 0, i = ls.length;
    while (i > 0 && h + ls[i - 1].height <= this._h - 2 * GUTTER) h += ls[--i].height;
    return Math.max(1, i + 1);
  }
  get bottomScrollV() {
    const ls = this.layout();
    let h = 0, i = this._scrollV - 1;
    while (i < ls.length && h + ls[i].height <= this._h - 2 * GUTTER) h += ls[i++].height;
    return Math.max(this._scrollV, i);
  }
  get scrollH() { return this._scrollH; }
  set scrollH(v: number) { this._scrollH = Math.max(0, Math.min(this.maxScrollH, Number(v))); }
  get maxScrollH() { return Math.max(0, this.textWidth - (this._w - 2 * GUTTER)); }

  getLineText(i: unknown): string {
    const l = this.layout()[Number(i) | 0];
    return l ? this._shown().slice(l.start, l.end) : '';
  }
  getLineLength(i: unknown): number {
    const l = this.layout()[Number(i) | 0];
    return l ? l.end - l.start : 0;
  }
  getLineOffset(i: unknown): number {
    return this.layout()[Number(i) | 0]?.start ?? -1;
  }
  getLineIndexOfChar(i: unknown): number {
    const k = Number(i) | 0;
    return this.layout().findIndex((l) => k >= l.start && k <= l.end);
  }
  getLineMetrics(i: unknown) {
    const l = this.layout()[Number(i) | 0];
    return new TextLineMetrics(0, l?.width ?? 0, l?.height ?? 0, l?.ascent ?? 0, l?.descent ?? 0, 0);
  }
  getCharBoundaries(i: unknown): Rectangle | null {
    const k = Number(i) | 0;
    const ls = this.layout();
    let y = GUTTER;
    for (const l of ls) {
      if (k >= l.start && k < l.end) {
        const x0 = l.xs[k - l.start], x1 = l.xs[k - l.start + 1];
        return new Rectangle(this.lineX(l) + x0, y, x1 - x0, l.height);
      }
      y += l.height;
    }
    return null;
  }
  getCharIndexAtPoint(x: unknown, y: unknown): number {
    const k = this.indexAt(Number(x), Number(y), false);
    return k;
  }
  getLineIndexAtPoint(_x: unknown, y: unknown): number {
    const ls = this.layout();
    let top = GUTTER;
    for (let i = this._scrollV - 1; i < ls.length; i++) {
      if (Number(y) >= top && Number(y) < top + ls[i].height) return i;
      top += ls[i].height;
    }
    return -1;
  }
  getFirstCharInParagraph(i: unknown): number {
    let k = Number(i) | 0;
    while (k > 0 && this._text[k - 1] !== '\r') k--;
    return k;
  }
  getParagraphLength(i: unknown): number {
    const s = this.getFirstCharInParagraph(i);
    let e = s;
    while (e < this._text.length && this._text[e] !== '\r') e++;
    return e - s + (e < this._text.length ? 1 : 0);
  }

  // ------------------------------------------------------------ layout

  private autoSizeNow() {
    if (this._autoSize === 'none') return;
    const ls = this.layout();
    const tw = Math.max(0, ...ls.map((l) => l.width)), th = ls.reduce((s, l) => s + l.height, 0);
    const oldW = this._w;
    if (!this._wordWrap) {
      this._w = tw + 2 * GUTTER;
      const d = this._w - oldW;
      if (this._autoSize === 'center') this._m[4] -= d / 2;
      else if (this._autoSize === 'right') this._m[4] -= d;
    }
    this._h = th + 2 * GUTTER;
    this.dirty();
  }

  /** Lines of the text as they are drawn. */
  layout(): Line[] {
    if (this._lines && !this._variable) return this._lines;
    const text = this._shown();
    const fmts = this._variable && !this._textSet ? new Array(text.length).fill(this._default) : this._fmts;
    const c = measure();
    const wrapW = this._wordWrap ? Math.max(1, this._w - 2 * GUTTER) : Infinity;
    const shown = this._password ? '*'.repeat(text.length) : text;
    const lines: Line[] = [];
    let i = 0;
    const paras: [number, number][] = [];
    for (let s = 0; s <= shown.length;) {
      let e = s;
      while (e < shown.length && shown[e] !== '\r') e++;
      paras.push([s, e]);
      if (e >= shown.length) break;
      s = e + 1;
    }
    for (const [ps, pe] of paras) {
      // Character widths with their formats.
      const ws: number[] = [];
      for (i = ps; i < pe; i++) {
        const f = fmts[i] ?? this._default;
        c.font = cssFont(f);
        ws.push(c.measureText(shown[i]).width + (f.letterSpacing || 0));
      }
      const pf = fmts[ps] ?? this._default;
      let ls = ps;
      while (true) {
        let w = 0, le = ls, lastBreak = -1;
        const indent = ls === ps ? pf.indent : 0;
        const avail = wrapW - pf.leftMargin - pf.rightMargin - indent;
        while (le < pe) {
          const cw = ws[le - ps];
          if (w + cw > avail && le > ls) break;
          w += cw;
          if (shown[le] === ' ' || shown[le] === '\t' || shown[le] === '-') lastBreak = le + 1;
          le++;
        }
        if (le < pe && lastBreak > ls) le = lastBreak;
        lines.push(this.makeLine(shown, fmts, ls, le, ws, ps, pf));
        ls = le;
        if (ls >= pe) break;
      }
      if (pe === ps) {
        // An empty paragraph still has a line.
        if (!lines.length || lines[lines.length - 1].start !== ps || lines[lines.length - 1].end !== pe) lines.push(this.makeLine(shown, fmts, ps, pe, ws, ps, pf));
      }
    }
    if (!lines.length) lines.push(this.makeLine(shown, fmts, 0, 0, [], 0, this._default));
    if (!this._variable) this._lines = lines;
    return lines;
  }

  private makeLine(text: string, fmts: Fmt[], s: number, e: number, ws: number[], ps: number, pf: Fmt): Line {
    const segs: Seg[] = [];
    let x = (s === ps ? pf.indent : 0) + pf.leftMargin;
    const xs: number[] = [];
    let maxSize = 0, leading = 0;
    for (let i = s; i < e; i++) {
      const f = fmts[i] ?? this._default;
      xs.push(x);
      const w = ws[i - ps];
      const last = segs[segs.length - 1];
      if (last && sameFmt(last.fmt, f)) {
        last.text += text[i];
        last.w += w;
      } else segs.push({ text: text[i], fmt: f, x, w, start: i });
      x += w;
      maxSize = Math.max(maxSize, f.size);
      leading = Math.max(leading, f.leading);
    }
    xs.push(x);
    if (!maxSize) {
      const f = fmts[Math.max(0, s - 1)] ?? this._default;
      maxSize = f.size;
      leading = f.leading;
    }
    const ascent = maxSize * 0.9, descent = maxSize * 0.25;
    // Trailing spaces do not count for alignment.
    let width = x;
    for (let i = e - 1; i >= s && text[i] === ' '; i--) width -= ws[i - ps];
    return { segs, start: s, end: e, width, ascent, descent, height: ascent + descent + leading, align: pf.align, xs };
  }

  private lineX(l: Line): number {
    const room = this._w - 2 * GUTTER;
    const x = l.align === 'center' ? (room - l.width) / 2 : l.align === 'right' ? room - l.width : 0;
    return GUTTER + Math.max(0, x) - this._scrollH;
  }

  /** Character index at a point of the field (for the caret). */
  indexAt(x: number, y: number, nearest = true): number {
    const ls = this.layout();
    let top = GUTTER;
    for (let i = this._scrollV - 1; i < ls.length; i++) {
      const l = ls[i];
      const last = i === ls.length - 1;
      if ((y >= top && y < top + l.height) || (nearest && last && y >= top)) {
        const lx = x - this.lineX(l);
        for (let k = 0; k < l.xs.length - 1; k++) if (lx < (l.xs[k] + l.xs[k + 1]) / 2) return l.start + k;
        return nearest ? l.end : -1;
      }
      top += l.height;
    }
    return nearest ? this._text.length : -1;
  }

  // ------------------------------------------------------------ display

  _contentBox(): Box | null {
    return { x: 0, y: 0, w: this._w, h: this._h };
  }

  _boundsIn(m: M): Box | null {
    const b = new BoxBuilder();
    b.addBox(this._contentBox(), m);
    return b.box();
  }

  _hitContent(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x <= this._w && y <= this._h;
  }

  _draw(g: G, st: DrawState) {
    const w = this._w, h = this._h;
    g.save();
    if (this._background) {
      g.fillStyle = `#${this._backgroundColor.toString(16).padStart(6, '0').slice(-6)}`;
      g.fillRect(0, 0, w, h);
    }
    if (this._border) {
      g.strokeStyle = `#${this._borderColor.toString(16).padStart(6, '0').slice(-6)}`;
      g.lineWidth = 1;
      g.strokeRect(0.5, 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
    }
    g.beginPath();
    g.rect(0, 0, w, h);
    g.clip();
    const ls = this.layout();
    let y = GUTTER;
    const focused = st.focus === this && this._type === 'input';
    const sb = this.selectionBeginIndex, se = this.selectionEndIndex;
    for (let i = this._scrollV - 1; i < ls.length; i++) {
      const l = ls[i];
      if (y > h) break;
      const lx = this.lineX(l);
      const base = y + l.ascent;
      if (focused && se > sb) {
        const a = Math.max(sb, l.start), b = Math.min(se, l.end);
        if (b > a) {
          g.fillStyle = 'rgba(56,139,253,0.35)';
          g.fillRect(lx + l.xs[a - l.start], y, l.xs[b - l.start] - l.xs[a - l.start], l.height);
        }
      }
      for (const s of l.segs) {
        g.font = cssFont(s.fmt);
        g.fillStyle = `#${(s.fmt.color >>> 0).toString(16).padStart(6, '0').slice(-6)}`;
        g.textBaseline = 'alphabetic';
        g.textAlign = 'left';
        if (s.fmt.letterSpacing) {
          let x = lx + s.x;
          for (const ch of s.text) {
            g.fillText(ch, x, base);
            x += g.measureText(ch).width + s.fmt.letterSpacing;
          }
        } else g.fillText(s.text, lx + s.x, base);
        if (s.fmt.underline || s.fmt.url) {
          g.fillRect(lx + s.x, base + Math.max(1, s.fmt.size * 0.08), s.w, Math.max(1, s.fmt.size / 14));
        }
      }
      if (focused && Math.floor(st.now * 2) % 2 === 0 && this._caret >= l.start && (this._caret < l.end || (this._caret === l.end && (i === ls.length - 1 || ls[i + 1].start > l.end)))) {
        const cx = lx + l.xs[Math.min(this._caret - l.start, l.xs.length - 1)];
        g.fillStyle = `#${((this._fmts[Math.max(0, this._caret - 1)] ?? this._default).color >>> 0).toString(16).padStart(6, '0').slice(-6)}`;
        g.fillRect(cx, y, 1, l.height);
      }
      y += l.height;
    }
    g.restore();
  }

  // ------------------------------------------------------------ editing (input fields)

  /** A key for this field while it has the focus; true when the field used it. */
  _key(e: { key: string; ctrl: boolean; shift: boolean }): boolean {
    if (this._type !== 'input') return false;
    const t = this._text;
    const b = this.selectionBeginIndex, en = this.selectionEndIndex;
    const replace = (s: string) => {
      let add = s;
      if (this._restrict !== null) add = [...add].filter((ch) => allowed(ch, this._restrict!)).join('');
      if (this._maxChars) add = add.slice(0, Math.max(0, this._maxChars - (t.length - (en - b))));
      if (!add && s) return true;
      if (add) {
        const ev = new TextEvent(TextEvent.TEXT_INPUT, true, true, add);
        this.dispatchEvent(ev);
        if (ev.isDefaultPrevented()) return true;
      }
      this.replaceText(b, en, add);
      this._caret = this._selBegin = this._selEnd = b + add.length;
      this.dispatchEvent(new Event(Event.CHANGE, true));
      return true;
    };
    switch (e.key) {
      case 'Backspace':
        if (en > b) return replace('');
        if (b > 0) {
          this._selBegin = b - 1;
          this._selEnd = b;
          return this._keyReplaceSel();
        }
        return true;
      case 'Delete':
        if (en > b) return replace('');
        if (b < t.length) {
          this._selBegin = b;
          this._selEnd = b + 1;
          return this._keyReplaceSel();
        }
        return true;
      case 'ArrowLeft':
        this._caret = Math.max(0, (en > b ? b : this._caret) - (en > b ? 0 : 1));
        if (!e.shift) this._selBegin = this._selEnd = this._caret;
        return true;
      case 'ArrowRight':
        this._caret = Math.min(t.length, (en > b ? en : this._caret) + (en > b ? 0 : 1));
        if (!e.shift) this._selBegin = this._selEnd = this._caret;
        return true;
      case 'Home':
        this._caret = this._selBegin = this._selEnd = 0;
        return true;
      case 'End':
        this._caret = this._selBegin = this._selEnd = t.length;
        return true;
      case 'Enter':
        return this._multiline ? replace('\r') : false;
      case 'Tab':
        return false;
    }
    if (e.ctrl && e.key.toLowerCase() === 'a') {
      this.setSelection(0, t.length);
      return true;
    }
    if (e.key.length === 1 && !e.ctrl) return replace(e.key);
    return false;
  }

  private _keyReplaceSel(): boolean {
    const b = this.selectionBeginIndex, e = this.selectionEndIndex;
    this.replaceText(b, e, '');
    this._caret = this._selBegin = this._selEnd = b;
    this.dispatchEvent(new Event(Event.CHANGE, true));
    return true;
  }
}

/** A character allowed by a restrict pattern ("0-9", "A-Za-z ", "^0-9", "A-Z^Q"). */
function allowed(ch: string, r: string): boolean {
  if (r === '') return false;
  let neg = false;
  // Starting with ^: everything is allowed except what is listed.
  let ok = r[0] === '^';
  for (let k = 0; k < r.length; k++) {
    let a = r[k];
    if (a === '^') {
      neg = !neg;
      continue;
    }
    if (a === '\\' && k + 1 < r.length) a = r[++k];
    let z = a;
    if (r[k + 1] === '-' && k + 2 < r.length) {
      z = r[k + 2];
      k += 2;
      if (z === '\\' && k + 1 < r.length) z = r[++k];
    }
    if (ch >= a && ch <= z) ok = !neg;
  }
  return ok;
}

/** HTML text (b, i, u, font, p, br, a, li, textformat) to plain text and formats. */
function parseHtml(html: string, def: Fmt, condense: boolean): { text: string; fmts: Fmt[] } {
  let text = '';
  const fmts: Fmt[] = [];
  const stack: Fmt[] = [def];
  const top = () => stack[stack.length - 1];
  const re = /<(\/?)([a-zA-Z]+)([^>]*)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  const attr = (s: string, n: string) => new RegExp(`${n}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(s)?.slice(2).find((x) => x !== undefined);
  const entity = (s: string) => s.replace(/&(lt|gt|amp|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/gi, (_: string, e: string) => {
    const k = e.toLowerCase();
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'amp') return '&';
    if (k === 'quot') return '"';
    if (k === 'apos') return "'";
    if (k === 'nbsp') return '\u00a0';
    if (k.startsWith('#x')) return String.fromCharCode(parseInt(k.slice(2), 16));
    return String.fromCharCode(parseInt(k.slice(1), 10));
  });
  const push = (s: string) => {
    for (const ch of s) {
      text += ch;
      fmts.push(top());
    }
  };
  let paraOpen = false;
  while ((m = re.exec(html))) {
    if (m[4] !== undefined) {
      let s = entity(m[4]);
      if (condense) s = s.replace(/\s+/g, ' ');
      else s = s.replace(/\r\n|\n/g, '\r');
      push(s);
      continue;
    }
    const closing = m[1] === '/', tag = m[2].toLowerCase(), rest = m[3];
    if (closing) {
      if (['b', 'i', 'u', 'font', 'a', 'textformat', 'span'].includes(tag) && stack.length > 1) stack.pop();
      if (tag === 'p' || tag === 'li') {
        if (stack.length > 1) stack.pop();
        push('\r');
        paraOpen = false;
      }
      continue;
    }
    const f = { ...top() };
    switch (tag) {
      case 'b': f.bold = true; break;
      case 'i': f.italic = true; break;
      case 'u': f.underline = true; break;
      case 'br':
        push('\r');
        continue;
      case 'font': {
        const color = attr(rest, 'color'), size = attr(rest, 'size'), face = attr(rest, 'face');
        if (color) f.color = parseInt(color.replace('#', ''), 16) >>> 0;
        if (size) f.size = /^[+-]/.test(size) ? f.size + Number(size) : Number(size);
        if (face) f.font = face.split(',')[0].trim();
        break;
      }
      case 'p': {
        if (paraOpen) push('\r');
        paraOpen = true;
        const al = attr(rest, 'align');
        if (al) f.align = al.toLowerCase();
        break;
      }
      case 'li':
        push('• ');
        break;
      case 'a':
        f.url = attr(rest, 'href') ?? '';
        f.underline = true;
        break;
      case 'textformat': {
        const lead = attr(rest, 'leading'), ind = attr(rest, 'indent'), lm = attr(rest, 'leftmargin');
        if (lead) f.leading = Number(lead);
        if (ind) f.indent = Number(ind);
        if (lm) f.leftMargin = Number(lm);
        break;
      }
      case 'img':
        continue;
      default:
        if (rest.trim().endsWith('/')) continue;
    }
    if (!rest.trim().endsWith('/')) stack.push(f);
  }
  // A trailing paragraph break of the last paragraph is not kept.
  if (text.endsWith('\r')) {
    text = text.slice(0, -1);
    fmts.pop();
  }
  return { text, fmts };
}

export class TextLineMetrics extends AS3Object {
  constructor(public x: number, public width: number, public height: number, public ascent: number, public descent: number, public leading: number) {
    super();
  }
}

export class TextFieldAutoSize extends AS3Object {
  static CENTER = 'center';
  static LEFT = 'left';
  static NONE = 'none';
  static RIGHT = 'right';
}
export class TextFieldType extends AS3Object {
  static DYNAMIC = 'dynamic';
  static INPUT = 'input';
}
export class TextFormatAlign extends AS3Object {
  static CENTER = 'center';
  static END = 'end';
  static JUSTIFY = 'justify';
  static LEFT = 'left';
  static RIGHT = 'right';
  static START = 'start';
}
export class AntiAliasType extends AS3Object {
  static ADVANCED = 'advanced';
  static NORMAL = 'normal';
}
export class GridFitType extends AS3Object {
  static NONE = 'none';
  static PIXEL = 'pixel';
  static SUBPIXEL = 'subpixel';
}
export class TextFormatDisplay extends AS3Object {
  static BLOCK = 'block';
  static INLINE = 'inline';
}
export class Font extends AS3Object {
  static registerFont(_c: unknown) {}
  static enumerateFonts(_device = false) {
    return [];
  }
  get fontName() { return '_sans'; }
  get fontStyle() { return 'regular'; }
  get fontType() { return 'device'; }
  hasGlyphs(_s: string) { return true; }
}
export class StyleSheet extends AS3Object {
  _styles: Record<string, unknown> = {};
  get styleNames() { return Object.keys(this._styles); }
  setStyle(n: string, s: unknown) { this._styles[n] = s; }
  getStyle(n: string) { return this._styles[n] ?? {}; }
  clear() { this._styles = {}; }
  parseCSS(_s: string) {}
}
export class StaticText extends InteractiveObject {
  get text() { return ''; }
}

props(TextFormat, ['font', 'size', 'color', 'bold', 'italic', 'underline', 'url', 'target', 'align', 'leftMargin', 'rightMargin', 'indent', 'leading', 'letterSpacing', 'kerning', 'blockIndent', 'bullet', 'tabStops', 'display']);
props(TextLineMetrics, ['x', 'width', 'height', 'ascent', 'descent', 'leading']);
for (const [nm, C] of Object.entries({ TextField, TextFormat, TextLineMetrics, TextFieldAutoSize, TextFieldType, TextFormatAlign, AntiAliasType, GridFitType, TextFormatDisplay, Font, StyleSheet, StaticText })) define(`flash.text.${nm}`, C);

/** Dynamic text placed on a timeline becomes a TextField. */
hooks.textField = (el: Extract<AnimElement, { kind: 'text' }>, _c: AS3Context) => {
  const tf = new TextField();
  const color = parseInt(el.color.replace('#', '').slice(0, 6), 16) >>> 0;
  tf._default = { ...BASE, font: el.font, size: el.size, color, bold: !!el.bold, italic: !!el.italic, align: el.align, leading: Math.max(0, el.size * ((el.lineHeight ?? 1.2) - 1.15)) };
  tf._wordWrap = el.w > 0;
  tf._multiline = true;
  tf._selectable = false;
  tf._w = (el.w > 0 ? el.w : 100) + 2 * GUTTER;
  tf._h = Math.max(el.h, el.size * 1.2) + 2 * GUTTER;
  if (el.variable) tf._variable = el.variable;
  tf._setText(el.text);
  tf._textSet = false;
  if (!(el.w > 0)) tf._autoSize = 'left';
  (tf as any)._fromTimeline = el;
  return tf;
};

/** Timeline text keeps its box where the editor shows it (fields have a 2 px gutter inside). */
const baseFrom = InteractiveObject.prototype._fromElement;
(TextField.prototype as any)._fromElement = function (this: TextField, el: AnimElement, offset: number) {
  baseFrom.call(this, el, offset);
  if (!this._scripted && (el as any).matrix) {
    const m = (el as any).matrix as number[];
    this._m[4] = m[4] - GUTTER * m[0] - GUTTER * m[2];
    this._m[5] = m[5] - GUTTER * m[1] - GUTTER * m[3];
  }
  if (el.kind === 'text' && (this as any)._fromTimeline !== el && !this._textSet) {
    (this as any)._fromTimeline = el;
    this._setText(el.text);
    this._textSet = false;
  }
};
