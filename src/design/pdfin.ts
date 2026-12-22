// PDF pages into design objects: a page read by pdf.js onto the recording canvas becomes paths with their
// fills (uniform, linear and radial fountains), strokes, transparency and blend modes, PowerClips for clipped
// parts, pictures, and text from fonts that were not embedded as editable text. Embedded text arrives as glyph
// outlines (curves).

import type { DColor, DFill, DObj, DOutline, DText, Mat } from '../shared/design';
import { newId } from '../shared/model';
import { parasOf } from '../shared/design';
import type { Prim, RClip, RColor, RPaint } from './record';
import { segsBox, toD, mmul, transformSegs } from './record';

export interface PdfPicture { id: string; src: CanvasImageSource; sx: number; sy: number; sw: number; sh: number }
export interface PdfImport { objects: DObj[]; pictures: PdfPicture[] }

const hex = (c: RColor): DColor => ({ rgb: '#' + c.rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('') });

function fillOf(p: RPaint | undefined, box: { x: number; y: number; w: number; h: number } | null, tiles: PdfPicture[]): { fill: DFill; alpha: number } {
  if (!p) return { fill: { kind: 'none' }, alpha: 1 };
  if (p.kind === 'solid') return { fill: { kind: 'solid', color: p.c.color ?? hex(p.c) }, alpha: p.c.a };
  if (p.kind === 'tile') {
    // A repeated picture: a pattern fill whose tile becomes an asset (its id is set once it is uploaded).
    const id = newId('TILE');
    tiles.push({ id, src: p.tile, sx: 0, sy: 0, sw: p.tw, sh: p.th });
    const size = Math.hypot(p.pm[0], p.pm[1]) * p.tw;
    return { fill: { kind: 'pattern', preset: 'dots', fg: { rgb: '#000000' }, bg: { rgb: '#ffffff' }, scale: size, angle: (Math.atan2(p.pm[1], p.pm[0]) * 180) / Math.PI, asset: id }, alpha: 1 };
  }
  const b = box && box.w > 0 && box.h > 0 ? box : { x: 0, y: 0, w: 1, h: 1 };
  const fx = (x: number) => (x - b.x) / b.w, fy = (y: number) => (y - b.y) / b.h;
  const stops = p.stops.map((s) => ({ at: s.at, color: s.c.color ?? hex(s.c), ...(s.c.a < 1 ? { opacity: s.c.a } : {}) }));
  if (p.kind === 'linear') return { fill: { kind: 'fountain', type: 'linear', stops, x1: fx(p.x0), y1: fy(p.y0), x2: fx(p.x1), y2: fy(p.y1) }, alpha: 1 };
  return { fill: { kind: 'fountain', type: 'radial', stops, x1: fx(p.x1), y1: fy(p.y1), x2: fx(p.x1 + p.r1), y2: fy(p.y1) }, alpha: 1 };
}

/** Clips that cover the whole page (most PDFs clip everything to it) are left out. */
function useful(c: RClip, pageW: number, pageH: number): boolean {
  const b = segsBox(transformSegs(c.segs, c.m));
  if (!b) return false;
  return !(b.x <= 0.5 && b.y <= 0.5 && b.x + b.w >= pageW - 0.5 && b.y + b.h >= pageH - 0.5);
}

/** Objects from the prims of one page recorded at `k` device pixels per point. */
export function primsToObjects(prims: Prim[], k: number, pageW: number, pageH: number): PdfImport {
  const toPage: Mat = [1 / k, 0, 0, 1 / k, 0, 0];
  const pictures: PdfPicture[] = [];
  const top: DObj[] = [];
  // Consecutive objects under the same clips share one PowerClip.
  let open: { clips: RClip[]; list: DObj[] } | null = null;
  const flush = () => {
    if (!open) return;
    let objs = open.list;
    for (const c of [...open.clips].reverse()) {
      const container: DObj = { id: newId('DO'), type: 'path', tf: mmul(toPage, c.m), d: toD(c.segs), fill: { kind: 'none' }, outline: null, name: 'Clip', ...(c.rule === 'evenodd' ? { evenodd: true } : {}) } as DObj;
      objs = [{ id: newId('DO'), type: 'clip', tf: [1, 0, 0, 1, 0, 0], container, contents: objs, name: 'Clipped' } as DObj];
    }
    top.push(...objs);
    open = null;
  };
  // Text from missing fonts: characters on one line joined.
  let run: { t: DText; x: number; y: number; size: number; m: Mat; font: string } | null = null;
  const endRun = (into: DObj[]) => {
    if (run) into.push(run.t);
    run = null;
  };
  for (const p of prims) {
    const clips = p.clips.filter((c) => useful(c, pageW * k, pageH * k));
    const same = open && open.clips.length === clips.length && open.clips.every((c, i) => c === clips[i]);
    if (!same) {
      if (run && open) endRun(open.list);
      flush();
      if (clips.length) open = { clips, list: [] };
    }
    const into = open ? open.list : top;
    if (p.t !== 'text' && run) endRun(into);
    if (p.t === 'path') {
      const box = segsBox(p.segs);
      const f = fillOf(p.fill, box, pictures);
      let outline: DOutline | null = null;
      if (p.stroke) {
        const sc = p.stroke.paint.kind === 'solid' ? (p.stroke.paint.c.color ?? hex(p.stroke.paint.c)) : { rgb: '#000000' };
        const w = p.stroke.width;
        outline = { width: w, color: sc, cap: (p.stroke.cap as DOutline['cap']) ?? 'butt', join: (p.stroke.join as DOutline['join']) ?? 'miter', miter: p.stroke.miter, scale: true, ...(p.stroke.dash.length && w > 0 ? { dash: p.stroke.dash.map((v) => v / w) } : {}) };
      }
      const o: DObj = { id: newId('DO'), type: 'path', tf: mmul(toPage, p.m), d: toD(p.segs), fill: f.fill, outline, name: p.fill && p.stroke ? 'Curve' : p.stroke ? 'Line' : 'Shape', ...(p.rule === 'evenodd' ? { evenodd: true } : {}) } as DObj;
      const a = f.alpha * p.alpha;
      if (a < 0.999) o.transparency = { kind: 'uniform', opacity: a };
      if (p.blend && p.blend !== 'source-over') o.blend = p.blend;
      into.push(o);
    } else if (p.t === 'image') {
      const w = Math.hypot(p.m[0], p.m[1]) / k, h = Math.hypot(p.m[2], p.m[3]) / k;
      if (w < 0.01 || h < 0.01) continue;
      const id = newId('DO');
      pictures.push({ id, src: p.src, sx: p.sx, sy: p.sy, sw: p.sw, sh: p.sh });
      // The prim maps the unit square to the device; the picture's own box is w × h points.
      const tf = mmul(toPage, mmul(p.m, [1 / w, 0, 0, 1 / h, 0, 0]));
      const o: DObj = { id, type: 'image', tf, asset: '', w, h, outline: null, name: 'Picture' } as DObj;
      if (p.alpha < 0.999) o.transparency = { kind: 'uniform', opacity: p.alpha };
      into.push(o);
    } else {
      const size = Number(p.font.match(/([\d.]+)px/)?.[1] ?? 12);
      const bold = /bold|[6-9]00/.test(p.font), italic = /italic|oblique/.test(p.font);
      const [x, y] = [p.m[4] / k, p.m[5] / k];
      const scaleK = Math.hypot(p.m[0], p.m[1]) / k;
      const color = p.fill?.kind === 'solid' ? (p.fill.c.color ?? hex(p.fill.c)) : { rgb: '#000000' };
      const r = run as { t: DText; x: number; y: number; size: number; m: Mat; font: string } | null;
      const em = size * scaleK;
      const width = textWidth(p.text) * em;
      // The same line and font, starting near where the last characters ended: one text; a gap is a space.
      if (r && r.font === p.font && Math.abs(r.y - y) < em * 0.2 && x >= r.x - em * 0.3 && x <= r.x + em * 2.5) {
        const gap = x - r.x > em * 0.18 ? ' ' : '';
        r.t.paras[0].runs[0].text += gap + p.text;
        r.x = x + width;
        continue;
      }
      if (r) endRun(into);
      const m = mmul(toPage, p.m);
      const t: DText = { id: newId('DO'), type: 'text', mode: 'artistic', tf: [m[0] / scaleK, m[1] / scaleK, m[2] / scaleK, m[3] / scaleK, x, y - em * 0.93], paras: parasOf(p.text, { size: em, weight: bold ? 700 : 400, italic }), fill: { kind: 'solid', color }, outline: null };
      run = { t, x: x + width, y, size, m, font: p.font };
    }
  }
  if (run) endRun(open ? (open as { list: DObj[] }).list : top);
  flush();
  return { objects: top, pictures };
}

/** A rough width of text in ems (narrow and wide letters told apart), to tell letters from word gaps. */
function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += /[iljtf.,:;'!|]/.test(ch) ? 0.3 : /[mwMW@]/.test(ch) ? 0.85 : /[A-Z0-9]/.test(ch) ? 0.65 : /\s/.test(ch) ? 0.28 : 0.55;
  return w;
}
