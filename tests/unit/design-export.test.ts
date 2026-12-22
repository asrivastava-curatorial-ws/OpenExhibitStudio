import { beforeAll, describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Fonts, ready } from '../../src/design/text';
import { drawPage, fieldsOf, textLayout } from '../../src/design/render';
import { Recorder, withRecording, parseColor } from '../../src/design/record';
import { writePdf } from '../../src/design/pdfout';
import { writeSvg } from '../../src/design/svgout';
import { importSvg, parseXml, parseTransform } from '../../src/design/svgin';
import { trace, outlines, simplifyLoop } from '../../src/design/trace';
import { bsplineD, mediaShape } from '../../src/design/strokes';
import { newDesign, makeObj, parasOf, cmyk, type DText, type DObj } from '../../src/shared/design';
import * as ops from '../../src/design/paperops';

const fonts = new Fonts();
beforeAll(async () => {
  await ready();
  await fonts.builtins(async (f) => {
    const b = readFileSync(join(__dirname, '../../public/fonts', f));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  });
}, 60000);

const noCanvas = () => {
  throw new Error('no canvas in tests');
};

function sample() {
  const d = newDesign('Test');
  const p = d.pages[0];
  const r = makeObj('rect', 10, 10, 100, 50);
  r.fill = { kind: 'solid', color: cmyk(0, 60, 100, 0) };
  r.outline = { width: 2, color: { rgb: '#000000', cmyk: [0, 0, 0, 100] }, cap: 'round', join: 'round', dash: [2, 1] };
  const e = makeObj('ellipse', 150, 10, 80, 80);
  e.fill = { kind: 'fountain', type: 'linear', stops: [{ at: 0, color: cmyk(100, 0, 0, 0) }, { at: 0.5, color: cmyk(0, 0, 100, 0) }, { at: 1, color: cmyk(0, 100, 0, 0) }], x1: 0, y1: 0.5, x2: 1, y2: 0.5 };
  e.outline = null;
  const spot = makeObj('rect', 10, 100, 60, 30);
  spot.fill = { kind: 'solid', color: { rgb: '#1f6feb', cmyk: [88, 55, 0, 0], spot: 'Gallery Blue', tint: 60 } };
  spot.outline = null;
  spot.transparency = { kind: 'uniform', opacity: 0.5 };
  spot.blend = 'multiply';
  const t = makeObj('text', 20, 200) as DText;
  t.paras = parasOf('Hello ನಮಸ್ಕಾರ', { size: 24, color: cmyk(0, 0, 0, 100) });
  p.layers[0].objects = [r, e, spot, t];
  return d;
}

function record(d: ReturnType<typeof newDesign>) {
  const p = d.pages[0];
  const k = 2;
  const rec = new Recorder(Math.ceil(p.w * k), Math.ceil(p.h * k), noCanvas as any);
  withRecording(() => {
    rec.setTransform(k, 0, 0, k, 0, 0);
    drawPage(rec as unknown as CanvasRenderingContext2D, { doc: d, page: p, fonts, image: () => null, view: 'normal', print: true });
  });
  return { rec, p, k };
}

describe('design exports', () => {
  test('recording keeps vectors, gradients and the real colours', () => {
    const { rec } = record(sample());
    const paths = rec.prims.filter((x) => x.t === 'path');
    // Background, rectangle fill + stroke, ellipse, spot rectangle, text glyphs.
    expect(paths.length).toBeGreaterThanOrEqual(5);
    const orange = paths.find((x) => x.t === 'path' && x.fill?.kind === 'solid' && x.fill.c.color?.cmyk?.join() === '0,60,100,0');
    expect(orange).toBeTruthy();
    const stroke = paths.find((x) => x.t === 'path' && x.stroke && x.stroke.dash.length);
    expect(stroke && stroke.t === 'path' && stroke.stroke!.cap).toBe('round');
    const grad = paths.find((x) => x.t === 'path' && x.fill?.kind === 'linear');
    expect(grad && grad.t === 'path' && grad.fill?.kind === 'linear' && grad.fill.stops.length).toBe(3);
    const spot = paths.find((x) => x.t === 'path' && x.fill?.kind === 'solid' && x.fill.c.color?.spot === 'Gallery Blue');
    expect(spot?.alpha).toBeCloseTo(0.5, 5);
    expect(spot?.blend).toBe('multiply');
    // Text arrives as glyph outlines.
    const text = paths.find((x) => x.t === 'path' && x.fill?.kind === 'solid' && x.fill.c.color?.cmyk?.join() === '0,0,0,100' && x.segs.length > 40);
    expect(text).toBeTruthy();
    expect(parseColor('rgba(1,2,3,0.5)').a).toBe(0.5);
  });
  test('PDF: CMYK, spot separation, shading, transparency, boxes', async () => {
    const { rec, p, k } = record(sample());
    const bytes = await writePdf([{ w: p.w, h: p.h, k, prims: rec.prims, trim: [0, 0, p.w, p.h] }], { cmyk: true, title: 'Test नमस्ते', compress: false });
    const s = new TextDecoder('latin1').decode(bytes);
    expect(s.startsWith('%PDF-1.6')).toBe(true);
    expect(s).toMatch(/0 0\.6 1 0 k/);
    expect(s).toMatch(/\/Separation \/Gallery#20Blue \/DeviceCMYK/);
    expect(s).toMatch(/\/ShadingType 2/);
    expect(s).toMatch(/\/FunctionType 3/);
    expect(s).toMatch(/\/BM \/Multiply/);
    expect(s).toMatch(/\/ca 0\.5/);
    expect(s).toMatch(/\/TrimBox \[0 0 595/);
    expect(s).toMatch(/startxref\n\d+\n%%EOF/);
    // The xref offsets point at the objects.
    const xref = s.slice(s.lastIndexOf('\nxref\n') + 1);
    const first = Number(xref.split('\n')[3].slice(0, 10));
    expect(s.slice(first, first + 8)).toBe('1 0 obj\n');
    // RGB mode has no CMYK operators.
    const rgb = new TextDecoder('latin1').decode(await writePdf([{ w: p.w, h: p.h, k, prims: rec.prims }], { cmyk: false, compress: false }));
    expect(rgb).not.toMatch(/ k\n/);
    expect(rgb).toMatch(/ rg\n/);
    // Compressed streams.
    const z = new TextDecoder('latin1').decode(await writePdf([{ w: p.w, h: p.h, k, prims: rec.prims }], { cmyk: true }));
    expect(z).toMatch(/\/FlateDecode/);
  });
  test('SVG: paths, gradient, opacity and blend', async () => {
    const { rec, p, k } = record(sample());
    const svg = await writeSvg({ w: p.w, h: p.h, k, prims: rec.prims }, async () => null, 'Test');
    expect(svg).toMatch(/^<\?xml/);
    expect(svg).toMatch(/<linearGradient id="g\d+" gradientUnits="userSpaceOnUse"/);
    expect(svg).toMatch(/stroke-dasharray/);
    expect(svg).toMatch(/mix-blend-mode:multiply/);
    expect(svg).toMatch(/opacity="0\.5"/);
    const again = importSvg(svg);
    let n = 0;
    const count = (l: DObj[]) => l.forEach((o) => (o.type === 'group' ? count(o.children) : n++));
    count(again.objects);
    expect(n).toBeGreaterThan(4);
  });
  test('SVG import: shapes, styles, gradients, transforms, text and use', () => {
    const src = `<?xml version="1.0"?><!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100mm" height="50mm" viewBox="0 0 200 100">
      <style>.a{fill:#ff0000;stroke:blue;stroke-width:2} #big { opacity: .5 }</style>
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000"/><stop offset="100%" style="stop-color:white;stop-opacity:0.5"/></linearGradient>
      <rect id="tpl" width="10" height="10"/></defs>
      <g transform="translate(10,10) rotate(45)"><rect class="a" x="0" y="0" width="40" height="20" rx="4"/><circle cx="50" cy="50" r="10" fill="url(#g)"/></g>
      <path id="big" d="M0 0 h50 v50 z" fill-rule="evenodd" stroke-dasharray="4 2" stroke="#000" stroke-width="2"/>
      <text x="20" y="90" font-size="12" text-anchor="middle" font-weight="bold">Hi <tspan x="20" dy="14">there</tspan></text>
      <use xlink:href="#tpl" x="150" y="10" fill="green"/>
      <polygon points="0,0 10,0 5,8"/>
    </svg>`;
    const r = importSvg(src);
    expect(r.w).toBeCloseTo((100 / 25.4) * 72, 1);
    const flat: DObj[] = [];
    const walk = (l: DObj[]) => l.forEach((o) => (o.type === 'group' ? walk(o.children) : flat.push(o)));
    walk(r.objects);
    const rect = flat.find((o) => o.type === 'rect' && o.fill?.kind === 'solid' && o.fill.color.rgb === '#ff0000')!;
    expect(rect).toBeTruthy();
    expect(rect.outline?.color.rgb).toBe('#0000ff');
    // 200 user units over 100 mm: the 2-unit stroke is 1 mm wide.
    expect(rect.outline!.width).toBeCloseTo((1 / 25.4) * 72, 1);
    const circle = flat.find((o) => o.type === 'ellipse')!;
    expect(circle.fill?.kind).toBe('fountain');
    const big = flat.find((o) => o.name === 'big')!;
    expect(big.transparency).toEqual({ kind: 'uniform', opacity: 0.5 });
    expect((big as any).evenodd).toBe(true);
    expect(big.outline?.dash).toEqual([2, 1]);
    const texts = flat.filter((o) => o.type === 'text') as DText[];
    expect(texts.map((t) => t.paras[0].runs[0].text)).toEqual(['Hi', 'there']);
    expect(texts[0].paras[0].props?.align).toBe('center');
    expect(texts[0].paras[0].runs[0].props?.weight).toBe(700);
    expect(flat.find((o) => o.type === 'rect' && o.fill?.kind === 'solid' && o.fill.color.rgb === '#008000')).toBeTruthy();
    expect(flat.some((o) => o.type === 'path' && /Z/.test(o.d))).toBe(true);
    expect(parseXml('<a x="1 > 2"><b/>t&amp;u</a>').kids[0].attrs.x).toBe('1 > 2');
    const m = parseTransform('translate(10 20) scale(2)');
    expect(m).toEqual([2, 0, 0, 2, 10, 20]);
  });
  test('trace: a two-colour picture becomes shapes with holes', () => {
    const w = 40, h = 30;
    const px = new Uint8ClampedArray(w * h * 4).fill(255);
    // A black ring: a square with a square hole.
    for (let y = 5; y < 25; y++) for (let x = 5; x < 35; x++) {
      const inHole = x >= 12 && x < 28 && y >= 10 && y < 20;
      if (!inHole) {
        const i = (y * w + x) * 4;
        px[i] = px[i + 1] = px[i + 2] = 0;
      }
    }
    const loops = outlines(w, h, (i) => px[i * 4] === 0);
    expect(loops.length).toBe(2);
    const shapes = trace(px, w, h, { colors: 2, detail: 0.5, smooth: 0, dropBackground: true, threshold: 128 });
    expect(shapes.length).toBe(1);
    expect(shapes[0].color).toEqual([0, 0, 0]);
    // Even-odd area: the ring without its hole.
    const pieces = shapes[0].d.split('Z').filter(Boolean).map((p) => Math.abs(ops.area(p + 'Z')));
    expect(pieces.sort((a, b) => b - a)).toEqual([600, 160]);
    expect(simplifyLoop([[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [0, 2]], 0.1).length).toBe(4);
    // Colour pictures: k-means colours.
    const cpx = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const x = i % w;
      cpx.set(x < 13 ? [220, 30, 30, 255] : x < 26 ? [30, 200, 40, 255] : [20, 40, 220, 255], i * 4);
    }
    const cs = trace(cpx, w, h, { colors: 3, detail: 1, smooth: 0.5, dropBackground: false });
    expect(cs.length).toBe(3);
  });
  test('B-splines and artistic media shapes', () => {
    expect(bsplineD([[0, 0], [10, 10], [20, 0], [30, 10]])).toMatch(/^M0 0C/);
    const d = mediaShape(Array.from({ length: 30 }, (_, i) => [i * 3, Math.sin(i / 3) * 10] as [number, number]), 'brush', 8);
    expect(d).toMatch(/z$/i);
    expect(Math.abs(ops.area(d))).toBeGreaterThan(100);
  });
});

import { primsToObjects } from '../../src/design/pdfin';
import type { Prim, RClip, RPaint } from '../../src/design/record';

describe('fields in texts', () => {
  test('page numbers follow the page (also from the master page) and merge values come after', () => {
    const d = newDesign('Book', { name: 'A5', w: 148, h: 210, unit: 'mm' });
    d.pages.push({ ...structuredClone(d.pages[0]), id: 'P2', name: 'Page 2', layers: [] }, { ...structuredClone(d.pages[0]), id: 'P3', name: 'Page 3', layers: [] });
    const t = makeObj('text', 10, 10) as DText;
    t.paras = parasOf('Page {{page}} of {{pages}} · {{title}}');
    d.masters[0].layers[0].objects.push(t);
    const env = (i: number, record: Record<string, string> | null = null) => ({ doc: d, page: d.pages[i], fonts, image: () => null, record });
    expect(fieldsOf(env(1))).toMatchObject({ page: '2', pages: '3' });
    expect(fieldsOf({ doc: d, page: d.masters[0], record: null }).page).toBe('#');
    expect(fieldsOf(env(0, { title: 'Light', page: 'x' }))).toMatchObject({ page: 'x', title: 'Light' });
    // Each page lays out its own number (a glyph per character, spaces too).
    const n = (i: number, rec: Record<string, string> | null) => textLayout(t, env(i, rec)).glyphs.length;
    expect(n(0, { title: 'Light' })).toBe('Page 1 of 3 · Light'.length);
    expect(n(2, null)).toBe('Page 3 of 3 · {{title}}'.length);
  });
});

describe('PDF pages into objects', () => {
  test('paths, shared clips, text runs, pictures and tiles', () => {
    const clip: RClip = { segs: [{ c: 'M', x: 10, y: 10 }, { c: 'L', x: 50, y: 10 }, { c: 'L', x: 50, y: 50 }, { c: 'Z' }], m: [1, 0, 0, 1, 0, 0], rule: 'nonzero' };
    const pageClip: RClip = { segs: [{ c: 'M', x: 0, y: 0 }, { c: 'L', x: 200, y: 0 }, { c: 'L', x: 200, y: 100 }, { c: 'L', x: 0, y: 100 }, { c: 'Z' }], m: [1, 0, 0, 1, 0, 0], rule: 'nonzero' };
    const sq = [{ c: 'M', x: 0, y: 0 }, { c: 'L', x: 10, y: 0 }, { c: 'L', x: 10, y: 10 }, { c: 'Z' }] as any;
    const red: RPaint = { kind: 'solid', c: { rgb: [255, 0, 0], a: 1 } };
    const clips = [pageClip, clip];
    const prims: Prim[] = [
      { t: 'path', segs: sq, m: [1, 0, 0, 1, 0, 0], rule: 'nonzero', fill: red, alpha: 1, blend: 'source-over', clips: [pageClip] },
      { t: 'path', segs: sq, m: [1, 0, 0, 1, 20, 20], rule: 'evenodd', fill: red, stroke: { paint: { kind: 'solid', c: { rgb: [0, 0, 255], a: 1 } }, width: 2, cap: 'round', join: 'round', miter: 4, dash: [4, 2], dashOffset: 0 }, alpha: 0.5, blend: 'multiply', clips },
      { t: 'path', segs: sq, m: [1, 0, 0, 1, 30, 30], rule: 'nonzero', fill: { kind: 'linear', x0: 0, y0: 0, x1: 10, y1: 0, stops: [{ at: 0, c: { rgb: [0, 0, 0], a: 1 } }, { at: 1, c: { rgb: [255, 255, 255], a: 1 } }] }, alpha: 1, blend: 'source-over', clips },
      { t: 'text', text: 'H', m: [1, 0, 0, 1, 100, 60], font: 'bold 12px sans-serif', fill: { kind: 'solid', c: { rgb: [0, 0, 0], a: 1 } }, alpha: 1, blend: 'source-over', clips: [pageClip] },
      { t: 'text', text: 'i', m: [1, 0, 0, 1, 108, 60], font: 'bold 12px sans-serif', fill: { kind: 'solid', c: { rgb: [0, 0, 0], a: 1 } }, alpha: 1, blend: 'source-over', clips: [pageClip] },
      { t: 'text', text: 'there', m: [1, 0, 0, 1, 120, 60], font: 'bold 12px sans-serif', fill: { kind: 'solid', c: { rgb: [0, 0, 0], a: 1 } }, alpha: 1, blend: 'source-over', clips: [pageClip] },
      { t: 'image', src: {} as any, sx: 0, sy: 0, sw: 40, sh: 20, m: [40, 0, 0, 20, 150, 10], alpha: 1, blend: 'source-over', clips: [pageClip] },
      { t: 'path', segs: sq, m: [1, 0, 0, 1, 0, 80], rule: 'nonzero', fill: { kind: 'tile', tile: {} as any, tw: 8, th: 8, pm: [0.5, 0, 0, 0.5, 0, 0] }, alpha: 1, blend: 'source-over', clips: [pageClip] },
    ];
    const r = primsToObjects(prims, 1, 200, 100);
    const types = r.objects.map((o) => o.type);
    expect(types).toEqual(['path', 'clip', 'text', 'image', 'path']);
    const c = r.objects[1] as Extract<DObj, { type: 'clip' }>;
    expect(c.contents.length).toBe(2);
    const p1 = c.contents[0] as Extract<DObj, { type: 'path' }>;
    expect(p1.tf).toEqual([1, 0, 0, 1, 20, 20]);
    expect(p1.transparency).toEqual({ kind: 'uniform', opacity: 0.5 });
    expect(p1.blend).toBe('multiply');
    expect((p1 as any).evenodd).toBe(true);
    expect(p1.outline).toMatchObject({ width: 2, cap: 'round', dash: [2, 1], scale: true });
    expect(c.contents[1].fill?.kind).toBe('fountain');
    const t = r.objects[2] as DText;
    expect(t.paras[0].runs[0].text).toBe('Hi there');
    expect(t.paras[0].runs[0].props?.weight).toBe(700);
    const img = r.objects[3] as Extract<DObj, { type: 'image' }>;
    expect([img.w, img.h]).toEqual([40, 20]);
    expect(img.tf).toEqual([1, 0, 0, 1, 150, 10]);
    const tile = r.objects[4];
    expect(tile.fill?.kind === 'pattern' && tile.fill.scale).toBe(4);
    expect(r.pictures.length).toBe(2);
  });
});
