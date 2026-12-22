// Text for design documents, laid out with HarfBuzz so that what Studio shows is exactly what prints: fonts (the
// bundled Noto families and the exhibit's own fonts, variable weights), fallback by script (Devanagari, Bengali,
// Tamil, Telugu, Kannada …), shaping with OpenType features, line breaking, paragraphs in frames with columns
// and frames linked one after another, artistic text, text along a path, and glyph outlines for drawing,
// exporting and converting text to curves.

import type { CharProps, DesignDoc, DText, Paragraph, ParaProps } from '../shared/design';

// HarfBuzz and the WOFF2 decoder load on first use (they are large).
type HB = typeof import('harfbuzzjs');
let hbPromise: Promise<HB> | null = null;
export const harfbuzz = (): Promise<HB> => (hbPromise ??= import('harfbuzzjs'));
let woff2: Promise<(b: Uint8Array) => Promise<Uint8Array>> | null = null;
const woff2Decoder = () => (woff2 ??= typeof document !== 'undefined' ? browserWoff2() : import('wawoff2/decompress.js').then((m: any) => (m.default ?? m) as (b: Uint8Array) => Promise<Uint8Array>));

/** In pages the decoder's Emscripten build runs as a classic script (it exports through a global there). */
async function browserWoff2(): Promise<(b: Uint8Array) => Promise<Uint8Array>> {
  const url = (await import('wawoff2/build/decompress_binding.js?url')).default as string;
  const g = globalThis as any;
  g.__oexWoff2 ??= new Promise((resolve, reject) => {
    g.Module = { onRuntimeInitialized: () => resolve(g.Module) };
    const s = document.createElement('script');
    s.src = url;
    s.onerror = () => reject(new Error('The WOFF2 font decoder did not load'));
    document.head.appendChild(s);
  });
  const mod = await g.__oexWoff2;
  return async (b: Uint8Array) => {
    const r = mod.decompress(b);
    if (r === false) throw new Error('This WOFF2 font could not be read');
    return r as Uint8Array;
  };
}

export interface FontEntry {
  key: string;
  family: string;
  italic: boolean;
  weight: [number, number];
  variable: boolean;
  upem: number;
  ascender: number;
  descender: number;
  lineGap: number;
  coverage: Set<number>;
  face: any;
  base: any;
  sized: Map<number, any>;
}

/** The bundled font files, the family each belongs to and, for a script's font, the characters that need it. */
export const BUILTIN_FONTS: { file: string; family: string; script?: RegExp }[] = [
  { file: 'NotoSans.woff2', family: 'Noto Sans' },
  { file: 'JetBrainsMono.woff2', family: 'JetBrains Mono' },
  { file: 'NotoSansDevanagari.woff2', family: 'Noto Sans', script: /[\u0900-\u097f\u1cd0-\u1cff\ua8e0-\ua8ff]/ },
  { file: 'NotoSansBengali.woff2', family: 'Noto Sans', script: /[\u0980-\u09ff]/ },
  { file: 'NotoSansTamil.woff2', family: 'Noto Sans', script: /[\u0b80-\u0bff]/ },
  { file: 'NotoSansTelugu.woff2', family: 'Noto Sans', script: /[\u0c00-\u0c7f]/ },
  { file: 'NotoSansKannada.woff2', family: 'Noto Sans', script: /[\u0c80-\u0cff]/ },
];

/** Fonts available to designs: bundled ones and the exhibit's. Each family can hold several files (scripts, styles). */
export class Fonts {
  families = new Map<string, FontEntry[]>();
  /** Goes up whenever a font is added (cached layouts made before it are stale). */
  version = 0;
  private loading = new Map<string, Promise<void>>();
  private queue: Promise<unknown> = Promise.resolve();
  /** Families used when the chosen one lacks a character, in order. */
  fallback = ['Noto Sans'];

  async addBytes(family: string, data: ArrayBuffer | Uint8Array, opts: { italic?: boolean; weight?: number } = {}): Promise<FontEntry> {
    const hb = await harfbuzz();
    let bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x32) bytes = await (await woff2Decoder())(bytes);
    else if (bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x46) bytes = await woff1ToSfnt(bytes);
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const face = new hb.Face(new hb.Blob(buf));
    const base = new hb.Font(face);
    const axes = face.getAxisInfos?.() ?? {};
    const variable = !!axes.wght;
    const ext = base.hExtents();
    const entry: FontEntry = {
      key: `${family}#${this.families.get(family)?.length ?? 0}`, family, italic: !!opts.italic,
      weight: variable ? [axes.wght.min, axes.wght.max] : [opts.weight ?? 400, opts.weight ?? 400], variable,
      upem: face.upem, ascender: ext.ascender, descender: ext.descender, lineGap: ext.lineGap,
      coverage: new Set(face.collectUnicodes()), face, base, sized: new Map(),
    };
    const list = this.families.get(family) ?? [];
    list.push(entry);
    this.families.set(family, list);
    this.version++;
    return entry;
  }

  /** The bundled fonts, read with `get` (their address on the server, or a file in tests). With `text`, only the
   *  script fonts its characters need: the Latin faces always come, and first. All files are fetched at once and
   *  added in the listed order; each is read once, however often this is called. */
  builtins(get: (file: string) => Promise<ArrayBuffer>, text?: string): Promise<void> {
    const want = BUILTIN_FONTS.filter((f) => !f.script || text === undefined || f.script.test(text));
    const jobs = want.map((f) => {
      let p = this.loading.get(f.file);
      if (!p) {
        const data = get(f.file);
        data.catch(() => {});
        p = this.queue.then(async () => void (await this.addBytes(f.family, await data)));
        this.queue = p.catch(() => {});
        this.loading.set(f.file, p);
      }
      return p;
    });
    return Promise.all(jobs).then(() => {});
  }

  has(family: string) {
    return this.families.has(family);
  }

  /** The font for a character: the family asked for if it has it, else the fallbacks; the closest weight. */
  pick(family: string, weight: number, italic: boolean, cp: number): FontEntry | null {
    const tryFamily = (fam: string) => {
      const list = this.families.get(fam);
      if (!list) return null;
      const ok = list.filter((e) => e.coverage.has(cp));
      if (!ok.length) return null;
      return ok.sort((a, b) => score(a) - score(b))[0];
    };
    const score = (e: FontEntry) => (e.italic === italic ? 0 : 1000) + (weight < e.weight[0] ? e.weight[0] - weight : weight > e.weight[1] ? weight - e.weight[1] : 0);
    return tryFamily(family) ?? this.fallback.map(tryFamily).find(Boolean) ?? this.families.get(family)?.[0] ?? this.families.get(this.fallback[0])?.[0] ?? null;
  }

  /** A HarfBuzz font at a weight (variable fonts get that weight). */
  instance(e: FontEntry, weight: number): any {
    const w = e.variable ? Math.max(e.weight[0], Math.min(e.weight[1], Math.round(weight))) : e.weight[0];
    let f = e.sized.get(w);
    if (!f) {
      f = e.base.subFont();
      if (e.variable) {
        const hb = hbSync!;
        f.setVariations([new hb.Variation('wght', w)]);
      }
      e.sized.set(w, f);
    }
    return f;
  }
}

let hbSync: HB | null = null;
/** Must be awaited once before layout (layout itself is synchronous). */
export async function ready(): Promise<HB> {
  hbSync = await harfbuzz();
  return hbSync;
}

/** WOFF (version 1): its tables inflated back into a TrueType/OpenType file. */
async function woff1ToSfnt(b: Uint8Array): Promise<Uint8Array> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const flavor = dv.getUint32(4), num = dv.getUint16(12);
  const tables: { tag: number; data: Uint8Array; checksum: number }[] = [];
  for (let i = 0; i < num; i++) {
    const o = 44 + i * 20;
    const tag = dv.getUint32(o), off = dv.getUint32(o + 4), compLen = dv.getUint32(o + 8), origLen = dv.getUint32(o + 12), checksum = dv.getUint32(o + 16);
    let data = b.subarray(off, off + compLen);
    if (compLen < origLen) data = new Uint8Array(await new Response(new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    tables.push({ tag, data, checksum });
  }
  let size = 12 + 16 * num;
  for (const t of tables) size += (t.data.length + 3) & ~3;
  const out = new Uint8Array(size);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, flavor);
  ov.setUint16(4, num);
  let p = 12 + 16 * num;
  tables.forEach((t, i) => {
    const o = 12 + i * 16;
    ov.setUint32(o, t.tag);
    ov.setUint32(o + 4, t.checksum);
    ov.setUint32(o + 8, p);
    ov.setUint32(o + 12, t.data.length);
    out.set(t.data, p);
    p += (t.data.length + 3) & ~3;
  });
  return out;
}

// ---------------------------------------------------------------- shaping

export interface Glyph {
  font: FontEntry;
  weight: number;
  gid: number;
  /** Advance and offsets in points. */
  adv: number;
  dx: number;
  dy: number;
  /** The character this glyph starts (index in the paragraph's text) and how many it covers. */
  cl: number;
  size: number;
  props: ResolvedChar;
}

export interface ResolvedChar {
  font: string;
  size: number;
  weight: number;
  italic: boolean;
  color?: CharProps['color'];
  outline?: CharProps['outline'];
  tracking: number;
  baselineShift: number;
  underline: boolean;
  strike: boolean;
  caps: 'none' | 'all' | 'small';
  features: Record<string, number>;
  lang?: string;
}

export function resolveChar(...layers: (CharProps | undefined)[]): ResolvedChar {
  const r: ResolvedChar = { font: 'Noto Sans', size: 24, weight: 400, italic: false, tracking: 0, baselineShift: 0, underline: false, strike: false, caps: 'none', features: {} };
  for (const l of layers) {
    if (!l) continue;
    for (const [k, v] of Object.entries(l)) if (v !== undefined) (r as any)[k] = k === 'features' ? { ...r.features, ...(v as object) } : v;
  }
  return r;
}

/** Shapes a paragraph's text, run by run and font by font. */
export function shapePara(fonts: Fonts, text: string, runs: { start: number; end: number; props: ResolvedChar }[]): Glyph[] {
  const hb = hbSync;
  if (!hb) throw new Error('text: call ready() first');
  const out: Glyph[] = [];
  for (const run of runs) {
    const p = run.props;
    let src = text.slice(run.start, run.end);
    if (p.caps === 'all') src = src.toUpperCase();
    // Split the run where the font changes (a script the chosen family lacks).
    const items: { start: number; end: number; font: FontEntry }[] = [];
    let i = 0;
    for (const ch of src) {
      const cp = ch.codePointAt(0)!;
      const font = /\s/.test(ch) && items.length ? items[items.length - 1].font : fonts.pick(p.font, p.weight, p.italic, cp);
      if (!font) {
        i += ch.length;
        continue;
      }
      const last = items[items.length - 1];
      if (last && last.font === font && last.end === i) last.end = i + ch.length;
      else items.push({ start: i, end: i + ch.length, font });
      i += ch.length;
    }
    for (const it of items) {
      const f = fonts.instance(it.font, p.weight);
      const buf = new hb.Buffer();
      buf.addText(src, it.start, it.end - it.start);
      buf.guessSegmentProperties();
      if (p.lang) buf.setLanguage(p.lang);
      const feats = Object.entries(p.features).map(([tag, v]) => new hb.Feature(tag, v));
      if (p.caps === 'small') feats.push(new hb.Feature('smcp', 1));
      hb.shape(f, buf, feats);
      const k = p.size / it.font.upem;
      const glyphs = buf.getGlyphInfosAndPositions();
      // Clusters are UTF-16 indices into `src`, which matches `text` from run.start.
      for (const g of glyphs) {
        out.push({ font: it.font, weight: p.weight, gid: g.codepoint, adv: (g.xAdvance ?? 0) * k + (p.tracking / 1000) * p.size, dx: (g.xOffset ?? 0) * k, dy: (g.yOffset ?? 0) * k, cl: run.start + g.cluster, size: p.size, props: p });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- layout

export interface LaidGlyph extends Glyph { x: number; y: number; rot?: number }
export interface Line { para: number; start: number; end: number; x: number; y: number; width: number; ascent: number; descent: number; column: number; glyphs: LaidGlyph[] }
export interface TextLayout { lines: Line[]; glyphs: LaidGlyph[]; width: number; height: number; overflow: boolean; /** Where the text that did not fit starts: [paragraph, character]. */ rest?: [number, number] }

interface Frame { x: number; y: number; w: number; h: number }

/** Where a line may break: after spaces and hyphens (character indices that start a new line). */
export function breaks(text: string): Set<number> {
  const out = new Set<number>();
  for (let i = 1; i < text.length; i++) {
    const prev = text[i - 1], ch = text[i];
    if (/\s/.test(prev) && !/\s/.test(ch)) out.add(i);
    else if ((prev === '-' || prev === '–' || prev === '/') && /\S/.test(ch) && !/\d/.test(ch)) out.add(i);
    else if (/[\u3000-\u9fff\uac00-\ud7af]/.test(ch) || /[\u3000-\u9fff\uac00-\ud7af]/.test(prev)) out.add(i);
  }
  return out;
}

const SEG = typeof Intl !== 'undefined' && (Intl as any).Segmenter ? new (Intl as any).Segmenter(undefined, { granularity: 'grapheme' }) : null;
function graphemeBreaks(text: string): number[] {
  if (!SEG) return [...text].map((_, i) => i);
  return [...SEG.segment(text)].map((s: any) => s.index);
}

export interface LayoutOpts {
  /** Artistic text: no wrapping. */
  artistic: boolean;
  frames: Frame[];
  columns: number;
  gutter: number;
  valign: 'top' | 'middle' | 'bottom';
  baseline?: { step: number; start: number };
  /** Character and paragraph defaults (the object's paragraph style). */
  styles?: { para: (id?: string) => { props?: ParaProps; char?: CharProps } | undefined; char: (id?: string) => CharProps | undefined };
  /** Where to begin (the rest of a previous frame in a chain). */
  from?: [number, number];
}

/** Lays out paragraphs in frames (paragraph text) or freely (artistic text). */
export function layout(fonts: Fonts, paras: Paragraph[], o: LayoutOpts): TextLayout {
  const lines: Line[] = [];
  const glyphsAll: LaidGlyph[] = [];
  let fi = 0, col = 0;
  const colW = (f: Frame) => (o.artistic ? Infinity : Math.max(1, (f.w - o.gutter * (o.columns - 1)) / o.columns));
  let frame = o.frames[0] ?? { x: 0, y: 0, w: Infinity, h: Infinity };
  /** The previous line's baseline in this column (from the column's top); null at the top. */
  let prevBase: number | null = null;
  let pending = 0;
  let overflow = false;
  let rest: [number, number] | undefined;
  let maxW = 0;
  const startPara = o.from?.[0] ?? 0;
  paraLoop: for (let pi = startPara; pi < paras.length; pi++) {
    const para = paras[pi];
    const st = o.styles?.para(para.style);
    const pp: ParaProps = { align: 'left', leading: 1.2, spaceBefore: 0, spaceAfter: 0, indentFirst: 0, indentLeft: 0, indentRight: 0, ...st?.props, ...para.props };
    let text = '';
    const runs: { start: number; end: number; props: ResolvedChar }[] = [];
    for (const r of para.runs) {
      const start = text.length;
      text += r.text;
      runs.push({ start, end: text.length, props: resolveChar(st?.char, o.styles?.char(r.char), r.props) });
    }
    const baseProps = runs[0]?.props ?? resolveChar(st?.char);
    const glyphs = text.length ? shapePara(fonts, text, runs) : [];
    const brk = breaks(text);
    const from = pi === startPara && o.from ? o.from[1] : 0;
    let pos = from;
    if (prevBase !== null) pending += pp.spaceBefore ?? 0;
    const span = (a: number, b: number) => {
      let w = 0;
      for (const g of glyphs) if (g.cl >= a && g.cl < b) w += g.adv;
      return w;
    };
    const metrics = (a: number, b: number) => {
      let size = 0, asc = 0, desc = 0;
      for (const g of glyphs) if (g.cl >= a && g.cl < b) {
        size = Math.max(size, g.size);
        asc = Math.max(asc, (g.font.ascender / g.font.upem) * g.size);
        desc = Math.max(desc, (-g.font.descender / g.font.upem) * g.size);
      }
      if (!size) {
        size = baseProps.size;
        const f0 = fonts.pick(baseProps.font, baseProps.weight, baseProps.italic, 32);
        asc = f0 ? (f0.ascender / f0.upem) * size : size * 0.9;
        desc = f0 ? (-f0.descender / f0.upem) * size : size * 0.25;
      }
      const lead = pp.leadingPt ? pp.leading ?? size * 1.2 : (pp.leading ?? 1.2) * size;
      return { size, asc, desc, lead };
    };
    let firstLine = pos === 0;
    let guard = 0;
    do {
      if (++guard > 100000) break;
      const indent = (firstLine ? pp.indentFirst ?? 0 : 0) + (pp.indentLeft ?? 0);
      const avail = colW(frame) - indent - (pp.indentRight ?? 0);
      // The longest piece that fits, ending at a break; at least one grapheme.
      let end = text.length;
      if (avail !== Infinity && span(pos, text.length) > avail) {
        let best = -1;
        for (const b of [...brk].filter((b) => b > pos).sort((a, b) => a - b)) {
          let trimmed = b;
          while (trimmed > pos && /\s/.test(text[trimmed - 1])) trimmed--;
          if (span(pos, trimmed) <= avail) best = b;
          else break;
        }
        if (best < 0) {
          const gb = graphemeBreaks(text).filter((g) => g > pos);
          best = gb[0] ?? text.length;
          for (const g of gb) {
            if (span(pos, g) <= avail) best = g;
            else break;
          }
        }
        end = best;
      }
      const m = metrics(pos, end === pos ? pos + 1 : end);
      let baseline = prevBase === null ? m.asc : prevBase + m.lead + pending;
      if (pp.grid && o.baseline) {
        const abs = frame.y + baseline;
        baseline = o.baseline.start + Math.ceil((abs - o.baseline.start - 1e-6) / o.baseline.step) * o.baseline.step - frame.y;
      }
      if (!o.artistic && baseline + m.desc > frame.h + 1e-6) {
        // Past the frame's foot: the next column, the next frame, or the text overflows.
        if (prevBase !== null || frame.h < m.asc + m.desc) {
          if (col + 1 < o.columns) {
            col++;
            prevBase = null;
            pending = 0;
            continue;
          }
          if (fi + 1 < o.frames.length) {
            fi++;
            frame = o.frames[fi];
            col = 0;
            prevBase = null;
            pending = 0;
            continue;
          }
          overflow = true;
          rest = [pi, pos];
          break paraLoop;
        }
      }
      let visEnd = end;
      while (visEnd > pos && /\s/.test(text[visEnd - 1])) visEnd--;
      const width = span(pos, visEnd);
      const fw = o.artistic ? 0 : colW(frame) - indent - (pp.indentRight ?? 0);
      const lastLine = end >= text.length;
      let x0 = indent, gap = 0;
      const align = pp.align ?? 'left';
      if (!o.artistic) {
        if (align === 'center') x0 += (fw - width) / 2;
        else if (align === 'right') x0 += fw - width;
        else if ((align === 'justify' && !lastLine) || align === 'justify-all') {
          const spaces = [...text.slice(pos, visEnd)].filter((c) => c === ' ').length;
          if (spaces) gap = (fw - width) / spaces;
        }
      }
      const cx = o.artistic ? 0 : col * (colW(frame) + o.gutter);
      const line: Line = { para: pi, start: pos, end, x: frame.x + cx + x0, y: frame.y + baseline, width: gap ? fw : width, ascent: m.asc, descent: m.desc, column: col, glyphs: [] };
      let x = frame.x + cx + x0;
      for (const g of glyphs) {
        if (g.cl < pos || g.cl >= end) continue;
        const lg: LaidGlyph = { ...g, x: x + g.dx, y: frame.y + baseline - g.dy - g.props.baselineShift };
        line.glyphs.push(lg);
        glyphsAll.push(lg);
        x += g.adv + (gap && text[g.cl] === ' ' ? gap : 0);
      }
      lines.push(line);
      maxW = Math.max(maxW, line.width + indent);
      prevBase = baseline;
      pending = 0;
      pos = end;
      firstLine = false;
    } while (pos < text.length);
    pending += pp.spaceAfter ?? 0;
  }
  if (o.artistic) {
    // Artistic text: lines aligned against each other around x = 0.
    for (const l of lines) {
      const pp = { ...o.styles?.para(paras[l.para].style)?.props, ...paras[l.para].props };
      const dx = pp.align === 'center' ? -l.width / 2 : pp.align === 'right' ? -l.width : 0;
      if (!dx) continue;
      l.x += dx;
      for (const g of l.glyphs) g.x += dx;
    }
  } else if (o.valign !== 'top' && !overflow && o.frames.length === 1 && o.columns === 1 && lines.length) {
    const used = lines[lines.length - 1].y + lines[lines.length - 1].descent - frame.y;
    const dy = (frame.h - used) * (o.valign === 'middle' ? 0.5 : 1);
    if (dy > 0) for (const l of lines) {
      l.y += dy;
      for (const g of l.glyphs) g.y += dy;
    }
  }
  const height = lines.length ? lines[lines.length - 1].y + lines[lines.length - 1].descent - (lines[0].y - lines[0].ascent) : 0;
  return { lines, glyphs: glyphsAll, width: maxW, height, overflow, rest };
}

/** Layout of a text object (in its own coordinates): artistic, paragraph (in its frame), or along a path. */
export function layoutText(fonts: Fonts, doc: DesignDoc | null, t: DText, opts: { from?: [number, number]; pathPoints?: (s: number) => { x: number; y: number; angle: number } | null; pathLength?: number } = {}): TextLayout {
  const styles = doc ? {
    para: (id?: string) => {
      const s = doc.paraStyles.find((x) => x.id === id) ?? doc.paraStyles[0];
      return s ? { props: s.props, char: s.char } : undefined;
    },
    char: (id?: string) => doc.charStyles.find((x) => x.id === id)?.props,
  } : undefined;
  const artistic = t.mode === 'artistic' || !!t.onPath;
  const lay = layout(fonts, t.paras, {
    artistic, frames: artistic ? [{ x: 0, y: 0, w: Infinity, h: Infinity }] : [{ x: 0, y: 0, w: t.w ?? 200, h: t.h ?? 100 }],
    columns: Math.max(1, t.columns ?? 1), gutter: t.gutter ?? 12, valign: t.valign ?? 'top',
    baseline: doc ? { step: doc.grid.baseline, start: doc.grid.baselineStart } : undefined, styles, from: opts.from,
  });
  if (t.onPath && opts.pathPoints && opts.pathLength) {
    // Along a path: each glyph turned to the path at the middle of its advance.
    const L = opts.pathLength;
    let s = (t.onPath.offset ?? 0) * L;
    const side = t.onPath.side === 'right' ? -1 : 1;
    const lift = t.onPath.distance ?? 0;
    for (const l of lay.lines.slice(0, 1)) for (const g of l.glyphs) {
      const mid = s + g.adv / 2;
      const p = opts.pathPoints(Math.max(0, Math.min(L, mid)));
      if (p) {
        const nx = -Math.sin(p.angle) * (lift * side), ny = Math.cos(p.angle) * (lift * side);
        g.rot = p.angle;
        g.x = p.x + nx - Math.cos(p.angle) * (g.adv / 2);
        g.y = p.y + ny - Math.sin(p.angle) * (g.adv / 2);
      }
      s += g.adv;
    }
    lay.glyphs = lay.lines[0]?.glyphs ?? [];
    lay.lines = lay.lines.slice(0, 1);
  }
  return lay;
}

// ---------------------------------------------------------------- outlines

const outlineCache = new Map<string, string>();
/** A glyph's outline as path data in font units (y up). */
export function glyphPath(fonts: Fonts, g: { font: FontEntry; weight: number; gid: number }): string {
  const key = `${g.font.key}|${g.weight}|${g.gid}`;
  let d = outlineCache.get(key);
  if (d === undefined) {
    d = fonts.instance(g.font, g.weight).glyphToPath(g.gid) as string;
    outlineCache.set(key, d);
  }
  return d;
}

/** Placement of a glyph's outline (font units, y up) on the page: scale, flip, rotate, move. */
export function glyphMatrix(g: LaidGlyph): [number, number, number, number, number, number] {
  const k = g.size / g.font.upem;
  const skew = g.props.italic && !g.font.italic ? Math.tan((12 * Math.PI) / 180) : 0;
  if (!g.rot) return [k, 0, skew * k, -k, g.x, g.y];
  const c = Math.cos(g.rot), s = Math.sin(g.rot);
  // rotate · [k, 0, skew k, −k]
  return [c * k, s * k, c * skew * k + s * k, s * skew * k - c * k, g.x, g.y];
}
