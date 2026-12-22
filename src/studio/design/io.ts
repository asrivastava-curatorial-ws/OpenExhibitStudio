// Design files in and out: PDF (vector, CMYK and spot inks, bleed and printer's marks, n-up and booklet
// imposition), SVG, PNG and JPEG, printing, print merge from CSV data, importing SVG drawings, pictures, PDF
// pages and design files, converting to bitmaps, tracing pictures into vectors, and showing a page on a screen.

import JSZip from 'jszip';
import { newId, type Asset } from '../../shared/model';
import type { DColor, DesignDoc, DImage, DObj, DPage, DText, Mat } from '../../shared/design';
import { PAGE_SIZES, toPt, findObj, ownerOf, walk, parasOf, newDesign } from '../../shared/design';
import { drawPage, drawObj, pageBox, unionBoxes, setAssetNames } from '../../design/render';
import { Recorder, withRecording, withRecordingAsync, type Prim, type RClip } from '../../design/record';
import { primsToObjects } from '../../design/pdfin';
import { writePdf, type PdfImage, type PdfPage } from '../../design/pdfout';
import { writeSvg } from '../../design/svgout';
import { importSvg } from '../../design/svgin';
import { trace, type TraceOptions } from '../../design/trace';
import { parseCsv } from '../../engine/layers/design';
import { mul, translate } from '../../design/shapes';
import { assetUrl, saveFile, printHtml } from '../../shared/api';
import { makeLayer } from '../../shared/defs';
import { toast } from '../../ui/kit';
import { doc, update, sceneId } from '../state';
import { importFiles } from '../media-import';
import { design, page, sel, change, prepareFonts, fonts, imageOf, rev, importing, status } from './state';
import { addDesign } from './workspace';

// ---------------------------------------------------------------- getting ready

/** Fonts loaded and every picture the design uses decoded (exports must not draw placeholders). */
async function ready(d: DesignDoc) {
  await prepareFonts();
  const ids = new Set<string>();
  for (const pg of [...d.pages, ...d.masters]) for (const l of pg.layers) for (const w of walk(l.objects)) {
    if (w.obj.type === 'image' && w.obj.asset) ids.add(w.obj.asset);
    if (w.obj.fill?.kind === 'pattern' && w.obj.fill.asset) ids.add(w.obj.fill.asset);
  }
  await Promise.all([...ids].map((id) => loadImage(id)));
}

const loaded = new Map<string, HTMLImageElement>();
function loadImage(id: string): Promise<HTMLImageElement | null> {
  const a = doc.value?.assets[id];
  if (!a) return Promise.resolve(null);
  const have = loaded.get(id);
  if (have) return Promise.resolve(have);
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      loaded.set(id, img);
      res(img);
    };
    img.onerror = () => res(null);
    img.src = assetUrl(a);
  });
}
const pictureOf = (id: string) => loaded.get(id) ?? imageOf(id);

setAssetNames((name) => Object.values(doc.value?.assets ?? {}).find((a) => a.name === name || a.path.endsWith('/' + name))?.id ?? null);

// ---------------------------------------------------------------- recording pages

export interface PrintOpts {
  dpi: number;
  bleed: boolean;
  marks: boolean;
  record?: Record<string, string> | null;
  background?: boolean;
}

const REG: DColor = { rgb: '#000000', cmyk: [100, 100, 100, 100], spot: 'All', tint: 100 };
const MARK_SPACE = 28;

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** One page recorded for PDF or SVG: device pixels at `dpi`, media = page + bleed (+ room for marks). */
export function recordPage(d: DesignDoc, p: DPage, o: PrintOpts): PdfPage {
  const k = o.dpi / 72;
  const bleed = o.bleed || o.marks ? d.bleed : 0;
  const margin = bleed + (o.marks ? MARK_SPACE : 0);
  const W = p.w + 2 * margin, H = p.h + 2 * margin;
  const rec = new Recorder(Math.ceil(W * k), Math.ceil(H * k), canvas);
  withRecording(() => {
    rec.save();
    rec.setTransform(k, 0, 0, k, margin * k, margin * k);
    // Nothing past the bleed prints.
    rec.beginPath();
    rec.rect(-bleed, -bleed, p.w + 2 * bleed, p.h + 2 * bleed);
    rec.clip();
    drawPage(rec as unknown as CanvasRenderingContext2D, { doc: d, page: p, fonts, image: pictureOf, view: 'normal', print: true, record: o.record ?? null }, { background: o.background !== false });
    rec.restore();
    if (o.marks) {
      rec.save();
      rec.setTransform(k, 0, 0, k, margin * k, margin * k);
      marks(rec, d, p, bleed);
      rec.restore();
    }
  });
  return {
    w: W, h: H, k, prims: rec.prims,
    trim: [margin, margin, margin + p.w, margin + p.h],
    bleed: [margin - bleed, margin - bleed, margin + p.w + bleed, margin + p.h + bleed],
  };
}

/** Crop marks at the corners, registration targets at the edges, a colour bar and the page's name. */
function marks(rec: Recorder, d: DesignDoc, p: DPage, bleed: number) {
  const g = rec as unknown as CanvasRenderingContext2D;
  const reg = cssToken(REG);
  g.strokeStyle = reg;
  g.lineWidth = 0.25;
  const off = bleed + 3, L = 16;
  const corner = (x: number, y: number, sx: number, sy: number) => {
    g.beginPath();
    g.moveTo(x + sx * off, y);
    g.lineTo(x + sx * (off + L), y);
    g.moveTo(x, y + sy * off);
    g.lineTo(x, y + sy * (off + L));
    g.stroke();
  };
  corner(0, 0, -1, -1);
  corner(p.w, 0, 1, -1);
  corner(0, p.h, -1, 1);
  corner(p.w, p.h, 1, 1);
  const target = (x: number, y: number) => {
    g.beginPath();
    g.arc(x, y, 5, 0, Math.PI * 2);
    g.moveTo(x - 8, y);
    g.lineTo(x + 8, y);
    g.moveTo(x, y - 8);
    g.lineTo(x, y + 8);
    g.stroke();
  };
  const m = bleed + MARK_SPACE / 2;
  target(p.w / 2, -m);
  target(p.w / 2, p.h + m);
  target(-m, p.h / 2);
  target(p.w + m, p.h / 2);
  if (d.print?.colorBars !== false) {
    const bars: DColor[] = [[100, 0, 0, 0], [0, 100, 0, 0], [0, 0, 100, 0], [0, 0, 0, 100], [100, 100, 0, 0], [0, 100, 100, 0], [100, 0, 100, 0], [0, 0, 0, 50], [0, 0, 0, 25]].map((c) => ({ rgb: '#000', cmyk: c as [number, number, number, number] }));
    bars.forEach((c, i) => {
      g.fillStyle = cssToken({ ...c, rgb: cmykCss(c.cmyk!) });
      g.fillRect(p.w / 2 + 16 + i * 9, -m - 4, 8, 8);
    });
  }
  // The page's name, date and page number (as outlines, in registration colour).
  const info: DText = { id: 'info', type: 'text', mode: 'artistic', tf: [1, 0, 0, 1, 0, p.h + bleed + 6], paras: parasOf(`${d.name} — ${p.name} — ${localStamp()}`, { size: 6, font: 'Noto Sans' }), fill: { kind: 'solid', color: REG } };
  drawObj(g, info, { doc: d, page: p, fonts, image: () => null, view: 'normal', print: true });
}

import { css as renderCss } from '../../design/render';

/** The local date and time, as printers' marks show it. */
function localStamp(): string {
  const n = new Date();
  const z = (v: number) => String(v).padStart(2, '0');
  return `${n.getFullYear()}-${z(n.getMonth() + 1)}-${z(n.getDate())} ${z(n.getHours())}:${z(n.getMinutes())}`;
}
import { cmykToRgb } from '../../shared/design';
const cssToken = (c: DColor) => renderCss(c);
const cmykCss = (c: [number, number, number, number]) => cmykToRgb(...c);

// ---------------------------------------------------------------- pictures for the writers

async function encodeImage(src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, maxW: number, maxH: number): Promise<PdfImage | null> {
  const w = Math.max(1, Math.min(Math.round(sw), maxW, 6000)), h = Math.max(1, Math.min(Math.round(sh), maxH, 6000));
  const c = canvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  try {
    g.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  } catch {
    return null;
  }
  const px = g.getImageData(0, 0, w, h).data;
  let opaque = true;
  for (let i = 3; i < px.length; i += 4) if (px[i] < 255) {
    opaque = false;
    break;
  }
  if (opaque) {
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92));
    if (blob) return { w, h, jpeg: new Uint8Array(await blob.arrayBuffer()) };
  }
  const rgb = new Uint8Array(w * h * 3), alpha = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < w * h; i++, j += 4) {
    rgb[i * 3] = px[j];
    rgb[i * 3 + 1] = px[j + 1];
    rgb[i * 3 + 2] = px[j + 2];
    alpha[i] = px[j + 3];
  }
  return { w, h, rgb, alpha: opaque ? undefined : alpha };
}

async function dataUrl(src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, maxW: number, maxH: number): Promise<string | null> {
  const w = Math.max(1, Math.min(Math.round(sw), maxW, 6000)), h = Math.max(1, Math.min(Math.round(sh), maxH, 6000));
  const c = canvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  try {
    g.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  } catch {
    return null;
  }
  const px = g.getImageData(0, 0, w, h).data;
  let opaque = true;
  for (let i = 3; i < px.length; i += 4) if (px[i] < 255) {
    opaque = false;
    break;
  }
  return c.toDataURL(opaque ? 'image/jpeg' : 'image/png', 0.92);
}

// ---------------------------------------------------------------- page lists, merge, imposition

export function pagesFrom(d: DesignDoc, spec: string): DPage[] {
  if (spec === 'all') return d.pages;
  if (spec === 'current') return page.value && d.pages.includes(page.value) ? [page.value] : [d.pages[0]];
  const out: DPage[] = [];
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) continue;
    const a = Number(m[1]), b = Number(m[2] ?? m[1]);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (d.pages[i - 1]) out.push(d.pages[i - 1]);
  }
  return out.length ? out : d.pages;
}

/** The rows of the design's merge data (a CSV asset with a header row). */
export async function mergeData(d: DesignDoc): Promise<Record<string, string>[]> {
  const id = d.merge?.asset;
  const a = id ? doc.value?.assets[id] : null;
  if (!a) return [];
  const rows = parseCsv(await (await fetch(assetUrl(a))).text());
  if (d.merge?.header === false) return rows.map((r) => Object.fromEntries(r.map((v, i) => [`field${i + 1}`, v])));
  const head = rows[0] ?? [];
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])));
}

/** Saddle-stitched booklet order: sheet sides of two pages each (pages padded to a multiple of 4). */
export function bookletOrder(n: number): [number, number][] {
  const total = Math.ceil(n / 4) * 4;
  const out: [number, number][] = [];
  for (let i = 0; i < total / 2; i += 2) {
    out.push([total - 1 - i, i]);
    out.push([i + 1, total - 2 - i]);
  }
  return out.map(([a, b]) => [a < n ? a : -1, b < n ? b : -1]);
}

/** Pages placed on sheets: n-up (columns × rows) or a booklet; prims scaled into their cells. */
function impose(pages: PdfPage[], o: { nup?: [number, number] | null; booklet?: boolean; sheet?: [number, number] | null }): PdfPage[] {
  if (!o.booklet && (!o.nup || (o.nup[0] === 1 && o.nup[1] === 1))) return pages;
  const k = pages[0]?.k ?? 1;
  const out: PdfPage[] = [];
  if (o.booklet) {
    const pw = pages[0].w, ph = pages[0].h;
    const SW = o.sheet?.[0] ?? pw * 2, SH = o.sheet?.[1] ?? ph;
    const s = Math.min(SW / (pw * 2), SH / ph);
    for (const [a, b] of bookletOrder(pages.length)) {
      const prims: Prim[] = [];
      [a, b].forEach((idx, side) => {
        if (idx < 0) return;
        // Left page against the spine from the left, right page from the spine.
        const x = side === 0 ? SW / 2 - pw * s : SW / 2, y = (SH - ph * s) / 2;
        prims.push(...placePrims(pages[idx].prims, [s, 0, 0, s, x * k, y * k]));
      });
      out.push({ w: SW, h: SH, k, prims });
    }
    return out;
  }
  const [cols, rows] = o.nup!;
  const pw = pages[0].w, ph = pages[0].h;
  const SW = o.sheet?.[0] ?? pw * cols, SH = o.sheet?.[1] ?? ph * rows;
  const s = Math.min(1, SW / (pw * cols), SH / (ph * rows));
  const ox = (SW - pw * s * cols) / 2, oy = (SH - ph * s * rows) / 2;
  for (let i = 0; i < pages.length; i += cols * rows) {
    const prims: Prim[] = [];
    for (let j = 0; j < cols * rows && i + j < pages.length; j++) {
      const c = j % cols, r = Math.floor(j / cols);
      prims.push(...placePrims(pages[i + j].prims, [s, 0, 0, s, (ox + c * pw * s) * k, (oy + r * ph * s) * k]));
    }
    out.push({ w: SW, h: SH, k, prims });
  }
  return out;
}

function placePrims(prims: Prim[], m: Mat): Prim[] {
  const clipItems = new Map<RClip, RClip>();
  const clipLists = new Map<RClip[], RClip[]>();
  const listOf = (cl: RClip[]) => {
    let out = clipLists.get(cl);
    if (!out) {
      // Lists shared by neighbours stay shared (the writers group prims by them).
      out = cl.map((c) => {
        let n = clipItems.get(c);
        if (!n) clipItems.set(c, (n = { ...c, m: mul(m, c.m) }));
        return n;
      });
      clipLists.set(cl, out);
    }
    return out;
  };
  return prims.map((p) => ({ ...p, m: mul(m, p.m), clips: listOf(p.clips) }) as Prim);
}

// ---------------------------------------------------------------- export

export interface ExportOpts {
  format: 'pdf' | 'svg' | 'png' | 'jpeg' | 'design';
  pages: string;
  dpi: number;
  bleed: boolean;
  marks: boolean;
  cmyk: boolean;
  transparent: boolean;
  quality: number;
  merge: boolean;
  nup?: [number, number] | null;
  booklet?: boolean;
  sheet?: string;
}

function sheetSize(name?: string): [number, number] | null {
  const s = PAGE_SIZES.find((x) => x.name === name);
  return s ? [toPt(s.w, s.unit), toPt(s.h, s.unit)] : null;
}

const safeName = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'design';

/** Builds the export's bytes (and its file name). */
export async function buildExport(o: ExportOpts, onProgress?: (s: string) => void): Promise<{ name: string; blob: Blob }> {
  const d = design.value;
  if (!d) throw new Error('No design is open');
  await ready(d);
  const base = safeName(d.name);
  if (o.format === 'design') return { name: `${base}.oexdesign.json`, blob: new Blob([JSON.stringify(d, null, 1)], { type: 'application/json' }) };
  const pages = pagesFrom(d, o.pages);
  const records: (Record<string, string> | null)[] = o.merge ? await mergeData(d) : [null];
  if (o.merge && !records.length) throw new Error('The merge data has no rows: choose a CSV file in Print merge');
  const jobs: { p: DPage; record: Record<string, string> | null }[] = [];
  for (const r of records) for (const p of pages) jobs.push({ p, record: r });
  if (o.format === 'pdf') {
    const recs: PdfPage[] = [];
    for (let i = 0; i < jobs.length; i++) {
      onProgress?.(`Page ${i + 1} of ${jobs.length}`);
      recs.push(recordPage(d, jobs[i].p, { dpi: o.dpi, bleed: o.bleed, marks: o.marks, record: jobs[i].record }));
      await new Promise((r) => setTimeout(r));
    }
    const sheets = impose(recs, { nup: o.nup, booklet: o.booklet, sheet: sheetSize(o.sheet) });
    onProgress?.('Writing the PDF');
    const bytes = await writePdf(sheets, { cmyk: o.cmyk, title: d.name, encodeImage });
    return { name: `${base}.pdf`, blob: new Blob([bytes as BlobPart], { type: 'application/pdf' }) };
  }
  const files: { name: string; blob: Blob }[] = [];
  for (let i = 0; i < jobs.length; i++) {
    const { p, record } = jobs[i];
    onProgress?.(`Page ${i + 1} of ${jobs.length}`);
    const suffix = jobs.length > 1 ? `-${String(i + 1).padStart(3, '0')}` : '';
    if (o.format === 'svg') {
      const rp = recordPage(d, p, { dpi: Math.min(o.dpi, 300), bleed: o.bleed, marks: false, record, background: !o.transparent });
      files.push({ name: `${base}${suffix}.svg`, blob: new Blob([await writeSvg(rp, dataUrl, `${d.name} — ${p.name}`)], { type: 'image/svg+xml' }) });
    } else {
      const c = rasterPage(d, p, o.dpi, o.bleed, record, o.format === 'png' && o.transparent);
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), o.format === 'png' ? 'image/png' : 'image/jpeg', o.quality));
      files.push({ name: `${base}${suffix}.${o.format === 'png' ? 'png' : 'jpg'}`, blob });
    }
    await new Promise((r) => setTimeout(r));
  }
  if (files.length === 1) return files[0];
  const zip = new JSZip();
  for (const f of files) zip.file(f.name, f.blob);
  return { name: `${base}-${o.format}.zip`, blob: await zip.generateAsync({ type: 'blob' }) };
}

export async function exportDesign(o: ExportOpts, onProgress?: (s: string) => void) {
  const { name, blob } = await buildExport(o, onProgress);
  const ext = name.split('.').pop()!;
  const where = await saveFile(name, blob, [{ name: ext.toUpperCase(), ext: [ext] }], 'Export');
  if (where) toast(`Exported ${name}`, 'ok');
}

/** A page drawn on a canvas at a resolution (bleed included when asked). */
export function rasterPage(d: DesignDoc, p: DPage, dpi: number, bleed: boolean, record: Record<string, string> | null, transparent = false): HTMLCanvasElement {
  const k = dpi / 72;
  const b = bleed ? d.bleed : 0;
  const c = canvas((p.w + 2 * b) * k, (p.h + 2 * b) * k);
  if (c.width * c.height > 268e6) throw new Error('That is too many pixels: choose a lower resolution');
  const g = c.getContext('2d')!;
  g.setTransform(k, 0, 0, k, b * k, b * k);
  drawPage(g, { doc: d, page: p, fonts, image: pictureOf, view: 'normal', print: true, record }, { background: !transparent });
  return c;
}

// ---------------------------------------------------------------- printing

export interface PrintJob { pages: string; dpi: number; copies: number; merge: boolean; nup: [number, number]; sheet: string; marks: boolean; fit: boolean }

export async function printDesign(o: PrintJob) {
  const d = design.value;
  if (!d) return;
  await ready(d);
  const pages = pagesFrom(d, o.pages);
  const records: (Record<string, string> | null)[] = o.merge ? await mergeData(d) : [null];
  const imgs: { url: string; w: number; h: number }[] = [];
  for (let c = 0; c < Math.max(1, o.copies); c++) for (const r of records) for (const p of pages) {
    const cv = rasterPage(d, p, o.dpi, false, r);
    imgs.push({ url: cv.toDataURL('image/jpeg', 0.92), w: p.w, h: p.h });
  }
  const [cols, rows] = o.nup;
  const sheet = sheetSize(o.sheet) ?? [imgs[0].w * cols, imgs[0].h * rows];
  const per = cols * rows;
  const sheets: string[] = [];
  for (let i = 0; i < imgs.length; i += per) {
    const cells = imgs.slice(i, i + per).map((im) => `<div class="cell"><img src="${im.url}" style="${o.fit ? 'width:100%;height:100%;object-fit:contain' : `width:${im.w}pt;height:${im.h}pt`}"></div>`).join('');
    sheets.push(`<section class="sheet" style="grid-template-columns:repeat(${cols},1fr);grid-template-rows:repeat(${rows},1fr)">${cells}</section>`);
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${d.name}</title><style>
@page { size: ${sheet[0]}pt ${sheet[1]}pt; margin: 0 }
html, body { margin: 0; padding: 0 }
.sheet { width: ${sheet[0]}pt; height: ${sheet[1]}pt; display: grid; place-items: center; page-break-after: always; break-after: page; overflow: hidden }
.cell { width: 100%; height: 100%; display: grid; place-items: center; overflow: hidden }
img { display: block }
</style></head><body>${sheets.join('')}<script>window.onload = () => setTimeout(() => print(), 300)</script></body></html>`;
  await printHtml(html, `Print ${d.name}`);
}

// ---------------------------------------------------------------- importing

function pickFiles(accept: string, multiple = true): Promise<File[]> {
  return new Promise((res) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.onchange = () => res([...(input.files ?? [])]);
    input.click();
  });
}

function dataUrlFile(url: string, name: string): File {
  const [head, data] = url.split(',');
  const mime = head.match(/data:([^;]+)/)?.[1] ?? 'application/octet-stream';
  const bin = head.includes(';base64') ? atob(data) : decodeURIComponent(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const ext = mime.split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg') ?? 'bin';
  return new File([bytes], `${name}.${ext}`, { type: mime });
}

/** Puts objects on the current page (made a group when there are several), centred on the page. */
function place(objs: DObj[], name: string, centre = true) {
  if (!objs.length) return;
  const p = page.value!, d = design.value!;
  let list = objs;
  if (objs.length > 1) list = [{ id: newId('DO'), type: 'group', tf: [1, 0, 0, 1, 0, 0], children: objs, name } as DObj];
  if (centre) {
    const env = { doc: d, page: p, fonts, image: pictureOf, view: 'normal' as const };
    const b = unionBoxes(list.map((o) => pageBox(o, env)));
    if (Number.isFinite(b.x)) for (const o of list) o.tf = mul(translate(p.w / 2 - (b.x + b.w / 2), p.h / 2 - (b.y + b.h / 2)), o.tf);
  }
  change((_d, pp) => {
    const l = pp.layers.find((x) => !x.locked && x.visible) ?? pp.layers[0];
    l.objects.push(...list);
  });
  sel.value = list.map((o) => o.id);
  void p;
}

export async function importIntoDesign(kind?: 'image') {
  const files = await pickFiles(kind === 'image' ? 'image/*' : '.svg,.pdf,.json,.oexdesign,image/*');
  if (!files.length) return;
  for (const f of files) {
    const lower = f.name.toLowerCase();
    if (lower.endsWith('.json') || lower.endsWith('.oexdesign')) {
      const d = JSON.parse(await f.text()) as DesignDoc;
      if (!d?.pages?.length) throw new Error(`${f.name} is not a design`);
      d.id = newId('DD');
      addDesign(d);
      continue;
    }
    if (!design.value) addDesign(newDesign(f.name.replace(/\.[^.]+$/, '')));
    if (lower.endsWith('.svg')) {
      const res = importSvg(await f.text());
      // Embedded pictures become assets of the exhibit.
      for (const pic of res.pictures) {
        const [asset] = await importFiles([dataUrlFile(pic.href, `${f.name.replace(/\.svg$/i, '')}-picture`)]);
        for (const w of walk(res.objects)) if (w.obj.id === pic.id && w.obj.type === 'image' && asset) w.obj.asset = asset.id;
      }
      // A new design takes the drawing's size.
      const p = page.value!;
      const empty = p.layers.every((l) => !l.objects.length);
      if (empty && res.w > 10 && res.h > 10) change((_d, pp) => { pp.w = res.w; pp.h = res.h; });
      place(res.objects, f.name.replace(/\.svg$/i, ''));
      if (res.skipped.length) toast(`Left out: ${[...new Set(res.skipped)].join(', ')}`, 'warn');
      continue;
    }
    if (lower.endsWith('.pdf')) {
      await importPdf(f);
      continue;
    }
    const [asset] = await importFiles([f]);
    if (!asset) continue;
    if (asset.kind === 'image') await placePicture(asset, false);
  }
  rev.value++;
}

/** A PDF's pages as editable vectors (paths, fills, strokes, clips, pictures; text as curves, or as text where
 *  its font is not in the file). The first page goes on the current page when that is empty, the rest on new
 *  pages of the same size. */
export async function importPdf(f: File | Blob, name = (f as File).name ?? 'PDF') {
  status.value = 'Reading the PDF…';
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const data = new Uint8Array(await f.arrayBuffer());
  const pdf = await pdfjs.getDocument({ data, disableFontFace: true, isEvalSupported: false } as any).promise;
  const n = Math.min(pdf.numPages, 50);
  const base = name.replace(/\.pdf$/i, '');
  for (let i = 1; i <= n; i++) {
    status.value = `Reading page ${i} of ${n}…`;
    const pg = await pdf.getPage(i);
    const vp = pg.getViewport({ scale: 1 });
    const rec = new Recorder(Math.ceil(vp.width), Math.ceil(vp.height), canvas);
    importing.value = true;
    try {
      await withRecordingAsync(() => pg.render({ canvasContext: rec as any, viewport: vp } as any).promise);
    } finally {
      importing.value = false;
    }
    const res = primsToObjects(rec.prims, 1, vp.width, vp.height);
    // Pictures become assets of the exhibit.
    for (const pic of res.pictures) {
      const c = canvas(Math.max(1, Math.round(pic.sw)), Math.max(1, Math.round(pic.sh)));
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(pic.src, pic.sx, pic.sy, pic.sw, pic.sh, 0, 0, c.width, c.height);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      let opaque = true;
      for (let j = 3; j < px.length; j += 4) if (px[j] < 255) {
        opaque = false;
        break;
      }
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), opaque ? 'image/jpeg' : 'image/png', 0.92));
      const [asset] = await importFiles([new File([blob], `${safeName(base)}-p${i}-picture.${opaque ? 'jpg' : 'png'}`, { type: blob.type })]);
      if (asset) {
        await loadImage(asset.id);
        for (const w of walk(res.objects)) {
          if (w.obj.id === pic.id && w.obj.type === 'image') w.obj.asset = asset.id;
          if (w.obj.fill?.kind === 'pattern' && w.obj.fill.asset === pic.id) w.obj.fill.asset = asset.id;
        }
      }
    }
    const p = page.value!;
    const empty = p.layers.every((l) => !l.objects.length);
    if (i > 1 || !empty) {
      const { addPage } = await import('./commands');
      addPage(true);
    }
    change((_d, pp) => {
      pp.w = vp.width;
      pp.h = vp.height;
    });
    place(res.objects, `${base} — page ${i}`, false);
  }
  status.value = '';
  await (pdf as any).loadingTask?.destroy?.();
}

async function placePicture(a: Asset, fill: boolean) {
  const img = await loadImage(a.id);
  const p = page.value!;
  const nw = img?.naturalWidth ?? 800, nh = img?.naturalHeight ?? 600;
  // At 150 dpi, no larger than the page.
  let w = (nw / 150) * 72, h = (nh / 150) * 72;
  const s = fill ? Math.min(p.w / w, p.h / h) : Math.min(1, (p.w * 0.9) / w, (p.h * 0.9) / h);
  w *= s;
  h *= s;
  const o: DImage = { id: newId('DO'), type: 'image', tf: [1, 0, 0, 1, (p.w - w) / 2, (p.h - h) / 2], asset: a.id, w, h, outline: null, name: a.name };
  place([o], a.name, false);
}

// ---------------------------------------------------------------- bitmaps

/** The selection drawn into a picture (an asset), which takes its place. */
export async function convertToBitmap(dpi: number, transparent: boolean) {
  const d = design.value, p = page.value;
  if (!d || !p || !sel.value.length) return;
  await ready(d);
  const env = { doc: d, page: p, fonts, image: pictureOf, view: 'normal' as const, print: true };
  const items = sel.value.map((id) => findObj(p, id)).filter(Boolean) as NonNullable<ReturnType<typeof findObj>>[];
  const box = unionBoxes(items.map((f) => pageBox(f.obj, env, f.parents.reduce<Mat>((m, par) => mul(m, par.tf), [1, 0, 0, 1, 0, 0]))));
  const k = dpi / 72;
  const c = canvas(box.w * k, box.h * k);
  const g = c.getContext('2d')!;
  if (!transparent) {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, c.width, c.height);
  }
  g.setTransform(k, 0, 0, k, -box.x * k, -box.y * k);
  for (const f of items) {
    g.save();
    for (const par of f.parents) g.transform(...(par.tf as [number, number, number, number, number, number]));
    drawObj(g, f.obj, env);
    g.restore();
  }
  const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
  const [asset] = await importFiles([new File([blob], `${safeName(d.name)}-bitmap.png`, { type: 'image/png' })]);
  if (!asset) return;
  await loadImage(asset.id);
  const img: DImage = { id: newId('DO'), type: 'image', tf: [1, 0, 0, 1, box.x, box.y], asset: asset.id, w: box.w, h: box.h, outline: null, name: 'Bitmap' };
  const ids = [...sel.value];
  change((_d, pp) => {
    const own = ownerOf(pp, ids[ids.length - 1]);
    const list = own?.list ?? pp.layers[0].objects;
    const at = own ? own.index : list.length;
    list.splice(at + 1, 0, img);
    for (const id of ids) {
      const o = ownerOf(pp, id);
      if (o) o.list.splice(o.index, 1);
    }
  });
  sel.value = [img.id];
}

/** Traces the selected picture into filled shapes (grouped, over the picture). */
export async function traceSelected(o: TraceOptions & { keepImage: boolean }) {
  const p = page.value;
  const im = sel.value.length === 1 && p ? findObj(p, sel.value[0])?.obj : null;
  if (!im || im.type !== 'image') throw new Error('Select one picture to trace');
  const img = await loadImage(im.asset);
  if (!img) throw new Error('The picture did not load');
  const [cx, cy, cw, ch] = im.crop ?? [0, 0, 1, 1];
  const sw = img.naturalWidth * cw, sh = img.naturalHeight * ch;
  const s = Math.min(1, 900 / Math.max(sw, sh));
  const w = Math.max(2, Math.round(sw * s)), h = Math.max(2, Math.round(sh * s));
  const c = canvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, cx * img.naturalWidth, cy * img.naturalHeight, sw, sh, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  const shapes = trace(px, w, h, o, im.w / w);
  if (!shapes.length) throw new Error('Nothing to trace: try more colours or a different threshold');
  const kids: DObj[] = shapes.map((sh2, i) => ({
    id: newId('DO'), type: 'path', tf: [1, 0, 0, 1, 0, 0], d: sh2.d, evenodd: false, name: `Traced ${i + 1}`,
    fill: { kind: 'solid', color: { rgb: '#' + sh2.color.map((v) => v.toString(16).padStart(2, '0')).join('') } }, outline: null,
  } as DObj));
  const group: DObj = { id: newId('DO'), type: 'group', tf: [...im.tf] as Mat, children: kids, name: 'Traced picture' };
  change((_d, pp) => {
    const own = ownerOf(pp, im.id);
    if (!own) return;
    own.list.splice(own.index + 1, 0, group);
    if (!o.keepImage) own.list.splice(own.index, 1);
  });
  sel.value = [group.id];
  return shapes.length;
}

// ---------------------------------------------------------------- screens

/** Adds a Design page layer for the current page to the scene open in Screens. */
export async function putOnScreen() {
  const d = design.value, p = page.value, ex = doc.value;
  if (!d || !p || !ex) return;
  const scene = ex.scenes.find((s) => s.id === sceneId.value) ?? ex.scenes[0];
  if (!scene) throw new Error('Make a scene first (Screens)');
  const l = makeLayer('design', 0, 0);
  const fit = Math.min(scene.width / p.w, scene.height / p.h);
  Object.assign(l, { name: `${d.name} — ${p.name}`, w: Math.round(p.w * fit), h: Math.round(p.h * fit), x: Math.round((scene.width - p.w * fit) / 2), y: Math.round((scene.height - p.h * fit) / 2) });
  l.props.design = d.id;
  l.props.page = d.pages.indexOf(p) + 1;
  update((x) => void x.scenes.find((s) => s.id === scene.id)?.layers.push(l));
  toast(`Added to the scene “${scene.name}”`, 'ok');
}

export { translate };
