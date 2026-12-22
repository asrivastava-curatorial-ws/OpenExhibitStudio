// An SVG writer for recorded pages: paths with their fills, gradients and strokes, clip paths, transparency
// and blend modes, pictures as embedded data. Sizes in points (1 user unit = 1 pt).

import type { Mat } from '../shared/design';
import { hexRgb, tinted } from '../shared/design';
import type { Prim, RClip, RColor, RPaint } from './record';
import { toD } from './record';

export interface SvgPage { w: number; h: number; k: number; prims: Prim[] }

const num = (v: number) => String(Math.round(v * 1000) / 1000);
const mat = (m: Mat) => `matrix(${m.map(num).join(' ')})`;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function colorOf(c: RColor): string {
  const rgb = c.color ? hexRgb(tinted(c.color)) : c.rgb;
  return '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}

/** `toDataUrl` turns a picture part into a data URL (the caller has canvases). */
export async function writeSvg(pg: SvgPage, toDataUrl: (src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, maxW: number, maxH: number) => Promise<string | null>, title = ''): Promise<string> {
  const defs: string[] = [];
  const body: string[] = [];
  let id = 0;
  const nextId = (p: string) => `${p}${id++}`;
  const tileIds = new Map<CanvasImageSource, string>();
  const paintAttr = async (p: RPaint, what: 'fill' | 'stroke'): Promise<string> => {
    if (p.kind === 'tile') {
      let pid = tileIds.get(p.tile);
      if (!pid) {
        const url = await toDataUrl(p.tile, 0, 0, p.tw, p.th, p.tw, p.th);
        if (!url) return ` ${what}="none"`;
        pid = nextId('p');
        tileIds.set(p.tile, pid);
        defs.push(`<pattern id="${pid}" patternUnits="userSpaceOnUse" width="${num(p.tw)}" height="${num(p.th)}" patternTransform="${mat(p.pm)}"><image href="${url}" width="${num(p.tw)}" height="${num(p.th)}"/></pattern>`);
      }
      return ` ${what}="url(#${pid})"`;
    }
    if (p.kind === 'solid') {
      const a = p.c.a;
      return ` ${what}="${colorOf(p.c)}"${a < 1 ? ` ${what}-opacity="${num(a)}"` : ''}`;
    }
    const gid = nextId('g');
    const stops = p.stops.map((s) => `<stop offset="${num(Math.max(0, Math.min(1, s.at)))}" stop-color="${colorOf(s.c)}"${s.c.a < 1 ? ` stop-opacity="${num(s.c.a)}"` : ''}/>`).join('');
    if (p.kind === 'linear') defs.push(`<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${num(p.x0)}" y1="${num(p.y0)}" x2="${num(p.x1)}" y2="${num(p.y1)}">${stops}</linearGradient>`);
    else defs.push(`<radialGradient id="${gid}" gradientUnits="userSpaceOnUse" fx="${num(p.x0)}" fy="${num(p.y0)}" fr="${num(p.r0)}" cx="${num(p.x1)}" cy="${num(p.y1)}" r="${num(p.r1)}">${stops}</radialGradient>`);
    return ` ${what}="url(#${gid})"`;
  };
  const clipIds = new Map<RClip, string>();
  const clipOf = (c: RClip) => {
    let cid = clipIds.get(c);
    if (!cid) {
      cid = nextId('c');
      clipIds.set(c, cid);
      defs.push(`<clipPath id="${cid}" clipPathUnits="userSpaceOnUse"><path d="${toD(c.segs)}" transform="${mat(c.m)}" clip-rule="${c.rule}"/></clipPath>`);
    }
    return cid;
  };
  let open: RClip[] = [];
  const setClips = (clips: RClip[]) => {
    // Close groups down to the shared start of the two stacks, then open the new ones.
    let same = 0;
    while (same < open.length && same < clips.length && open[same] === clips[same]) same++;
    for (let i = open.length; i > same; i--) body.push('</g>');
    for (let i = same; i < clips.length; i++) body.push(`<g clip-path="url(#${clipOf(clips[i])})">`);
    open = clips;
  };
  for (const p of pg.prims) {
    if (p.t === 'text') continue;
    setClips(p.clips);
    const style = p.blend && p.blend !== 'source-over' ? ` style="mix-blend-mode:${p.blend}"` : '';
    const op = p.alpha < 1 ? ` opacity="${num(p.alpha)}"` : '';
    if (p.t === 'path') {
      let a = '';
      a += p.fill ? await paintAttr(p.fill, 'fill') : ' fill="none"';
      if (p.fill && p.rule === 'evenodd') a += ' fill-rule="evenodd"';
      if (p.stroke) {
        const s = p.stroke;
        a += await paintAttr(s.paint, 'stroke');
        a += ` stroke-width="${num(s.width)}"`;
        if (s.cap !== 'butt') a += ` stroke-linecap="${s.cap}"`;
        if (s.join !== 'miter') a += ` stroke-linejoin="${s.join}"`;
        else a += ` stroke-miterlimit="${num(s.miter)}"`;
        if (s.dash.length) a += ` stroke-dasharray="${s.dash.map(num).join(' ')}"${s.dashOffset ? ` stroke-dashoffset="${num(s.dashOffset)}"` : ''}`;
      }
      body.push(`<path d="${toD(p.segs)}"${p.m.some((v, i) => v !== [1, 0, 0, 1, 0, 0][i]) ? ` transform="${mat(p.m)}"` : ''}${a}${op}${style}/>`);
    } else {
      const dw = Math.hypot(p.m[0], p.m[1]), dh = Math.hypot(p.m[2], p.m[3]);
      const url = await toDataUrl(p.src, p.sx, p.sy, p.sw, p.sh, Math.max(1, Math.ceil(Math.min(p.sw, dw))), Math.max(1, Math.ceil(Math.min(p.sh, dh))));
      if (!url) continue;
      body.push(`<image href="${url}" x="0" y="0" width="1" height="1" preserveAspectRatio="none" transform="${mat(p.m)}"${op}${style}/>`);
    }
  }
  setClips([]);
  const k = pg.k;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${num(pg.w)}pt" height="${num(pg.h)}pt" viewBox="0 0 ${num(pg.w)} ${num(pg.h)}">${title ? `<title>${esc(title)}</title>` : ''}${defs.length ? `<defs>${defs.join('')}</defs>` : ''}<g transform="scale(${num(1 / k)})">${body.join('')}</g></svg>\n`;
}
