// A PDF writer for recorded pages: vector paths with process (CMYK or RGB) and spot colours (Separation),
// axial and radial shadings, clipping, transparency and blend modes (ExtGState), pictures (JPEG, or deflated with
// a soft mask), page boxes for print (media, bleed, trim) — PDF 1.6, compressed streams.

import type { DColor, Mat } from '../shared/design';
import { rgbToCmyk, hexRgb, tinted } from '../shared/design';
import type { Seg } from '../engine/anim/geom';
import type { Prim, RClip, RColor, RPaint } from './record';
import { mmul, transformSegs } from './record';

export interface PdfPage {
  /** Media box (points). */
  w: number;
  h: number;
  /** Trim and bleed boxes, [x0, y0, x1, y1] in points from the media's lower-left corner. */
  trim?: [number, number, number, number];
  bleed?: [number, number, number, number];
  /** Device pixels per point of the recorded prims (their origin: the media's top-left corner). */
  k: number;
  prims: Prim[];
}

export interface PdfOptions {
  /** Colours as CMYK and spot inks (print); otherwise RGB (screens). */
  cmyk: boolean;
  title?: string;
  compress?: boolean;
  /** How a picture is made into bytes: JPEG when opaque, else raw RGB + alpha. Given by the caller (needs canvases). */
  encodeImage?: (src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, maxW: number, maxH: number) => Promise<PdfImage | null>;
}

export type PdfImage = { w: number; h: number; jpeg?: Uint8Array; rgb?: Uint8Array; alpha?: Uint8Array };

const enc = new TextEncoder();
const num = (v: number) => {
  if (!Number.isFinite(v)) return '0';
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};
const name = (s: string) => '/' + s.replace(/[^A-Za-z0-9._-]/g, (c) => '#' + c.charCodeAt(0).toString(16).padStart(2, '0'));
const pdfString = (s: string) => {
  // UTF-16BE with BOM for anything outside ASCII.
  if (/^[\x20-\x7e]*$/.test(s)) return '(' + s.replace(/[\\()]/g, (c) => '\\' + c) + ')';
  let hex = 'FEFF';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp > 0xffff) {
      const v = cp - 0x10000;
      hex += (0xd800 + (v >> 10)).toString(16).padStart(4, '0') + (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, '0');
    } else hex += cp.toString(16).padStart(4, '0');
  }
  return '<' + hex.toUpperCase() + '>';
};

export async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const cs = new (globalThis as any).CompressionStream('deflate');
  const w = cs.writable.getWriter();
  void w.write(data);
  void w.close();
  const chunks: Uint8Array[] = [];
  const r = cs.readable.getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    chunks.push(value);
  }
  return concat(chunks);
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

class Doc {
  objs: (Uint8Array | null)[] = [];
  alloc(): number {
    this.objs.push(null);
    return this.objs.length;
  }
  set(n: number, body: string | Uint8Array) {
    this.objs[n - 1] = typeof body === 'string' ? enc.encode(body) : body;
  }
  add(body: string | Uint8Array): number {
    const n = this.alloc();
    this.set(n, body);
    return n;
  }
  async stream(dict: string, data: Uint8Array | string, compress: boolean, already?: string): Promise<number> {
    let bytes = typeof data === 'string' ? enc.encode(data) : data;
    let filter = already ? `/Filter /${already}` : '';
    if (!already && compress && typeof (globalThis as any).CompressionStream !== 'undefined') {
      bytes = await deflate(bytes);
      filter = '/Filter /FlateDecode';
    }
    const head = enc.encode(`<< ${dict} ${filter} /Length ${bytes.length} >>\nstream\n`);
    return this.add(concat([head, bytes, enc.encode('\nendstream')]));
  }
  bytes(root: number, info: number): Uint8Array {
    const parts: Uint8Array[] = [enc.encode('%PDF-1.6\n%\xe2\xe3\xcf\xd3\n')];
    const offsets: number[] = [];
    let at = parts[0].length;
    this.objs.forEach((o, i) => {
      offsets.push(at);
      const b = concat([enc.encode(`${i + 1} 0 obj\n`), o ?? enc.encode('null'), enc.encode('\nendobj\n')]);
      parts.push(b);
      at += b.length;
    });
    let xref = `xref\n0 ${this.objs.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) xref += `${String(o).padStart(10, '0')} 00000 n \n`;
    xref += `trailer\n<< /Size ${this.objs.length + 1} /Root ${root} 0 R /Info ${info} 0 R >>\nstartxref\n${at}\n%%EOF\n`;
    parts.push(enc.encode(xref));
    return concat(parts);
  }
}

interface Res {
  gs: Map<string, string>;
  cs: Map<string, string>;
  pat: Map<string, number>;
  img: Map<string, number>;
}

export async function writePdf(pages: PdfPage[], o: PdfOptions): Promise<Uint8Array> {
  const doc = new Doc();
  const compress = o.compress !== false;
  const catalog = doc.alloc(), pagesObj = doc.alloc();
  const pageRefs: number[] = [];
  // Shared colour spaces (spot inks) and pictures.
  const spotObjs = new Map<string, number>();
  const imgObjs = new Map<CanvasImageSource, Map<string, number>>();
  const spotSpace = (inkName: string, cmyk: [number, number, number, number]) => {
    const key = inkName;
    let n = spotObjs.get(key);
    if (!n) {
      const c1 = cmyk.map((v) => num(v / 100)).join(' ');
      n = doc.add(`[/Separation ${name(inkName)} /DeviceCMYK << /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [${c1}] /N 1 >>]`);
      spotObjs.set(key, n);
    }
    return n;
  };

  /** A picture (part) as an image XObject, shared between pages. */
  const imageRef = async (src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, maxW: number, maxH: number): Promise<number | null> => {
    const key = `${sx},${sy},${sw},${sh},${maxW},${maxH}`;
    let perSrc = imgObjs.get(src);
    if (!perSrc) imgObjs.set(src, (perSrc = new Map()));
    const have = perSrc.get(key);
    if (have !== undefined) return have;
    const im = o.encodeImage ? await o.encodeImage(src, sx, sy, sw, sh, maxW, maxH) : null;
    if (!im) return null;
    let smask = '';
    if (im.alpha) {
      const sm = await doc.stream(`/Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceGray /BitsPerComponent 8`, im.alpha, compress);
      smask = ` /SMask ${sm} 0 R`;
    }
    const ref = im.jpeg
      ? await doc.stream(`/Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8${smask}`, im.jpeg, false, 'DCTDecode')
      : await doc.stream(`/Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8${smask}`, im.rgb!, compress);
    perSrc.set(key, ref);
    return ref;
  };

  for (const pg of pages) {
    const res: Res = { gs: new Map(), cs: new Map(), pat: new Map(), img: new Map() };
    const base: Mat = [1 / pg.k, 0, 0, -1 / pg.k, 0, pg.h];
    const out: string[] = [];
    out.push(`${num(base[0])} 0 0 ${num(base[3])} 0 ${num(pg.h)} cm`);
    let gsCount = 0, csCount = 0, patCount = 0, imgCount = 0;

    const gsName = (ca: number, CA: number, bm: string) => {
      const key = `${num(ca)}|${num(CA)}|${bm}`;
      let n = res.gs.get(key);
      if (!n) {
        n = `GS${gsCount++}`;
        res.gs.set(key, n);
      }
      return n;
    };

    /** The operators that set a colour (fill or stroke). */
    const setColor = (c: RColor, stroke: boolean): string => {
      const dc = c.color;
      if (o.cmyk && dc?.spot) {
        const cm = dc.cmyk ?? rgbToCmyk(dc.rgb);
        const obj = spotSpace(dc.spot, cm);
        const key = `sp${obj}`;
        let n = res.cs.get(key);
        if (!n) {
          n = `CS${csCount++}`;
          res.cs.set(key, n);
          resCsObj.set(n, obj);
        }
        const tint = (dc.tint ?? 100) / 100;
        return stroke ? `/${n} CS ${num(tint)} SCN` : `/${n} cs ${num(tint)} scn`;
      }
      if (o.cmyk) {
        const cm = dc?.cmyk ?? (dc ? rgbToCmyk(tinted(dc)) : rgbToCmyk(rgbHex(c.rgb)));
        const v = cm.map((x) => num(x / 100)).join(' ');
        return stroke ? `${v} K` : `${v} k`;
      }
      const rgb = dc ? hexRgb(tinted(dc)) : c.rgb;
      const v = rgb.map((x) => num(x / 255)).join(' ');
      return stroke ? `${v} RG` : `${v} rg`;
    };
    const resCsObj = new Map<string, number>();

    const shading = async (p: Extract<RPaint, { kind: 'linear' | 'radial' }>, m: Mat): Promise<string> => {
      const stops = [...p.stops];
      if (stops[0].at > 0) stops.unshift({ ...stops[0], at: 0 });
      if (stops[stops.length - 1].at < 1) stops.push({ ...stops[stops.length - 1], at: 1 });
      const space = o.cmyk ? 'DeviceCMYK' : 'DeviceRGB';
      const comp = (c: RColor) => {
        if (o.cmyk) {
          const cm = c.color?.cmyk ?? rgbToCmyk(c.color ? tinted(c.color) : rgbHex(c.rgb));
          return cm.map((x) => num(x / 100)).join(' ');
        }
        const rgb = c.color ? hexRgb(tinted(c.color)) : c.rgb;
        return rgb.map((x) => num(x / 255)).join(' ');
      };
      const fns: string[] = [];
      for (let i = 0; i + 1 < stops.length; i++) fns.push(`<< /FunctionType 2 /Domain [0 1] /C0 [${comp(stops[i].c)}] /C1 [${comp(stops[i + 1].c)}] /N 1 >>`);
      const fn = fns.length === 1 ? fns[0] : `<< /FunctionType 3 /Domain [0 1] /Functions [${fns.join(' ')}] /Bounds [${stops.slice(1, -1).map((s) => num(Math.max(0, Math.min(1, s.at)))).join(' ')}] /Encode [${fns.map(() => '0 1').join(' ')}] >>`;
      const coords = p.kind === 'linear' ? [p.x0, p.y0, p.x1, p.y1] : [p.x0, p.y0, p.r0, p.x1, p.y1, p.r1];
      const sh = doc.add(`<< /ShadingType ${p.kind === 'linear' ? 2 : 3} /ColorSpace /${space} /Coords [${coords.map(num).join(' ')}] /Function ${fn} /Extend [true true] >>`);
      const mm = mmul(base, m);
      const patObj = doc.add(`<< /Type /Pattern /PatternType 2 /Shading ${sh} 0 R /Matrix [${mm.map(num).join(' ')}] >>`);
      const n = `P${patCount++}`;
      res.pat.set(n, patObj);
      return n;
    };

    /** A tiling pattern of a picture (pattern and texture fills). */
    const tiling = async (p: Extract<RPaint, { kind: 'tile' }>, m: Mat): Promise<string | null> => {
      const ref = await imageRef(p.tile, 0, 0, p.tw, p.th, p.tw, p.th);
      if (ref === null) return null;
      const mm = mmul(base, mmul(m, p.pm));
      const patObj = await doc.stream(`/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 ${num(p.tw)} ${num(p.th)}] /XStep ${num(p.tw)} /YStep ${num(p.th)} /Matrix [${mm.map(num).join(' ')}] /Resources << /XObject << /T0 ${ref} 0 R >> >>`, `q ${num(p.tw)} 0 0 ${num(-p.th)} 0 ${num(p.th)} cm /T0 Do Q`, compress);
      const n = `P${patCount++}`;
      res.pat.set(n, patObj);
      return n;
    };

    const pathOps = (segs: Seg[]) => {
      const ops: string[] = [];
      for (const s of segs) {
        if (s.c === 'M') ops.push(`${num(s.x)} ${num(s.y)} m`);
        else if (s.c === 'L') ops.push(`${num(s.x)} ${num(s.y)} l`);
        else if (s.c === 'C') ops.push(`${num(s.x1)} ${num(s.y1)} ${num(s.x2)} ${num(s.y2)} ${num(s.x)} ${num(s.y)} c`);
        else if (s.c === 'Z') ops.push('h');
      }
      return ops.join('\n');
    };

    const clipOps = (clips: RClip[]) => clips.map((c) => `${pathOps(transformSegs(c.segs, c.m))}\n${c.rule === 'evenodd' ? 'W*' : 'W'} n`).join('\n');

    let curClips: RClip[] | null = null;
    const openClips = (clips: RClip[]) => {
      if (curClips === clips) return;
      if (curClips) out.push('Q');
      curClips = clips;
      out.push('q');
      if (clips.length) out.push(clipOps(clips));
    };

    for (const prim of pg.prims) {
      if (prim.t === 'text') continue;
      openClips(prim.clips);
      const bm = blendName(prim.blend);
      if (prim.t === 'path') {
        out.push('q');
        const fa = prim.fill ? (prim.fill.kind === 'solid' ? prim.fill.c.a : 1) * prim.alpha : 1;
        const sa = prim.stroke ? (prim.stroke.paint.kind === 'solid' ? prim.stroke.paint.c.a : 1) * prim.alpha : 1;
        if (fa < 1 || sa < 1 || bm) out.push(`/${gsName(Math.min(1, fa), Math.min(1, sa), bm)} gs`);
        let fillOp = '', strokeOp = '';
        if (prim.fill) {
          if (prim.fill.kind === 'solid') out.push(setColor(prim.fill.c, false));
          else if (prim.fill.kind === 'tile') {
            const n = await tiling(prim.fill, prim.m);
            if (n) out.push(`/Pattern cs /${n} scn`);
          } else out.push(`/Pattern cs /${await shading(prim.fill, prim.m)} scn`);
          fillOp = prim.rule === 'evenodd' ? 'f*' : 'f';
        }
        if (prim.stroke) {
          const st = prim.stroke;
          if (st.paint.kind === 'solid') out.push(setColor(st.paint.c, true));
          else if (st.paint.kind !== 'tile') out.push(`/Pattern CS /${await shading(st.paint, prim.m)} SCN`);
          strokeOp = 'S';
        }
        out.push(`${prim.m.map(num).join(' ')} cm`);
        if (prim.stroke) {
          const st = prim.stroke;
          out.push(`${num(st.width)} w ${({ butt: 0, round: 1, square: 2 } as Record<string, number>)[st.cap] ?? 0} J ${({ miter: 0, round: 1, bevel: 2 } as Record<string, number>)[st.join] ?? 0} j ${num(Math.max(1, st.miter))} M`);
          out.push(st.dash.length ? `[${st.dash.map(num).join(' ')}] ${num(st.dashOffset)} d` : '[] 0 d');
        }
        out.push(pathOps(prim.segs));
        out.push(fillOp && strokeOp ? (prim.rule === 'evenodd' ? 'B*' : 'B') : fillOp || strokeOp || 'n');
        out.push('Q');
      } else {
        // The picture at the resolution it is printed at (no more pixels than the device has).
        const dw = Math.hypot(prim.m[0], prim.m[1]), dh = Math.hypot(prim.m[2], prim.m[3]);
        const ref = await imageRef(prim.src, prim.sx, prim.sy, prim.sw, prim.sh, Math.max(1, Math.ceil(Math.min(prim.sw, dw))), Math.max(1, Math.ceil(Math.min(prim.sh, dh))));
        if (ref === null) continue;
        let n = [...res.img.entries()].find(([, v]) => v === ref)?.[0];
        if (!n) {
          n = `Im${imgCount++}`;
          res.img.set(n, ref);
        }
        out.push('q');
        if (prim.alpha < 1 || bm) out.push(`/${gsName(Math.min(1, prim.alpha), Math.min(1, prim.alpha), bm)} gs`);
        out.push(`${mmul(prim.m, [1, 0, 0, -1, 0, 1]).map(num).join(' ')} cm /${n} Do`);
        out.push('Q');
      }
    }
    if (curClips) out.push('Q');

    const content = await doc.stream('', out.join('\n'), compress);
    const gsDict = [...res.gs.entries()].map(([key, n]) => {
      const [ca, CA, bm] = key.split('|');
      return `/${n} << /Type /ExtGState /ca ${ca} /CA ${CA}${bm ? ` /BM /${bm}` : ''} >>`;
    }).join(' ');
    const csDict = [...resCsObj.entries()].map(([n, obj]) => `/${n} ${obj} 0 R`).join(' ');
    const patDict = [...res.pat.entries()].map(([n, obj]) => `/${n} ${obj} 0 R`).join(' ');
    const imgDict = [...res.img.entries()].map(([n, obj]) => `/${n} ${obj} 0 R`).join(' ');
    const boxes = `${pg.trim ? ` /TrimBox [${pg.trim.map(num).join(' ')}]` : ''}${pg.bleed ? ` /BleedBox [${pg.bleed.map(num).join(' ')}]` : ''}`;
    const page = doc.add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${num(pg.w)} ${num(pg.h)}]${boxes} /Contents ${content} 0 R /Resources << /ProcSet [/PDF /ImageC /ImageB]${gsDict ? ` /ExtGState << ${gsDict} >>` : ''}${csDict ? ` /ColorSpace << ${csDict} >>` : ''}${patDict ? ` /Pattern << ${patDict} >>` : ''}${imgDict ? ` /XObject << ${imgDict} >>` : ''} >> /Group << /Type /Group /S /Transparency /CS /${o.cmyk ? 'DeviceCMYK' : 'DeviceRGB'} >> >>`);
    pageRefs.push(page);
  }
  doc.set(pagesObj, `<< /Type /Pages /Kids [${pageRefs.map((r) => `${r} 0 R`).join(' ')}] /Count ${pageRefs.length} >>`);
  doc.set(catalog, `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`);
  const now = new Date();
  const date = `D:${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}${String(now.getUTCHours()).padStart(2, '0')}${String(now.getUTCMinutes()).padStart(2, '0')}${String(now.getUTCSeconds()).padStart(2, '0')}Z`;
  const info = doc.add(`<< /Title ${pdfString(o.title ?? 'Design')} /Creator (OpenExhibit Studio) /Producer (OpenExhibit Studio Design) /CreationDate (${date}) >>`);
  return doc.bytes(catalog, info);
}

function rgbHex(rgb: [number, number, number]): string {
  return '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}

const BLENDS: Record<string, string> = { multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', darken: 'Darken', lighten: 'Lighten', 'color-dodge': 'ColorDodge', 'color-burn': 'ColorBurn', 'hard-light': 'HardLight', 'soft-light': 'SoftLight', difference: 'Difference', exclusion: 'Exclusion', hue: 'Hue', saturation: 'Saturation', color: 'Color', luminosity: 'Luminosity' };
const blendName = (b: string) => BLENDS[b] ?? '';

export type { DColor };
