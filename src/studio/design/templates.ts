// Starting points for new designs: a blank page, an exhibit panel, an object label for print merge, an event
// poster and a gallery floor map. Placeholder words only; every picture is a frame to fill.

import type { DesignDoc, DObj, DText, Mat, CharProps, ParaProps, DFill, DColor } from '../../shared/design';
import { newDesign, makeObj, parasOf, PAGE_SIZES, toPt, cmyk, rgb, WHITE, BLACK } from '../../shared/design';
import { newId } from '../../shared/model';

export const TEMPLATES: { id: string; name: string; about: string }[] = [
  { id: 'blank', name: 'Blank A4', about: 'An empty A4 page' },
  { id: 'panel', name: 'Exhibit panel', about: '1200 × 900 mm: title, lead text in columns, picture frames, captions, QR code' },
  { id: 'label', name: 'Object label', about: '150 × 100 mm with {{fields}} for print merge from a spreadsheet' },
  { id: 'poster', name: 'Event poster', about: 'A3: big title, fountain background, details and a QR code' },
  { id: 'map', name: 'Floor map', about: 'Galleries, paths with connectors, a scale bar and callouts' },
];

const mm = (v: number) => toPt(v, 'mm');
const tf = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];

function text(x: number, y: number, s: string, c: CharProps, p?: ParaProps, frame?: { w: number; h: number; columns?: number; gutter?: number }): DText {
  const t = makeObj('text', x, y) as DText;
  t.paras = parasOf(s, c, p);
  t.fill = { kind: 'solid', color: c.color ?? BLACK };
  if (frame) Object.assign(t, { mode: 'paragraph', w: frame.w, h: frame.h, columns: frame.columns ?? 1, gutter: frame.gutter ?? mm(10) });
  return t;
}

function rect(x: number, y: number, w: number, h: number, fill: DFill, outline: DColor | null = null, r = 0): DObj {
  const o = makeObj('rect', x, y, w, h) as Extract<DObj, { type: 'rect' }>;
  o.fill = fill;
  o.outline = outline ? { width: 0.75, color: outline, cap: 'butt', join: 'miter', miter: 4 } : null;
  o.corners = [r, r, r, r];
  return o;
}

/** A picture frame to fill later: a light hatched box with a note. */
function frame(x: number, y: number, w: number, h: number, note: string): DObj[] {
  const box = rect(x, y, w, h, { kind: 'pattern', preset: 'diagonal', fg: cmyk(0, 0, 0, 12), bg: cmyk(0, 0, 0, 4), scale: mm(8), angle: 0 }, cmyk(0, 0, 0, 30));
  box.name = 'Picture frame';
  const t = text(x + w / 2, y + h / 2 - 10, note, { size: Math.max(10, Math.min(28, w / 20)), color: cmyk(0, 0, 0, 50) }, { align: 'center' });
  return [box, t];
}

export function newDesignFromTemplate(id: string): DesignDoc {
  switch (id) {
    case 'panel': return panel();
    case 'label': return label();
    case 'poster': return poster();
    case 'map': return floorMap();
    default: {
      const d = newDesign('Design', PAGE_SIZES[0]);
      return d;
    }
  }
}

function panel(): DesignDoc {
  const d = newDesign('Exhibit panel', PAGE_SIZES.find((s) => s.name.startsWith('Exhibit panel'))!);
  const p = d.pages[0];
  const W = p.w, H = p.h;
  const teal = cmyk(85, 20, 45, 30), paper = cmyk(2, 3, 8, 0);
  d.swatches.push({ id: newId('SW'), name: 'Panel teal', color: teal }, { id: newId('SW'), name: 'Paper', color: paper });
  p.background = paper;
  d.paraStyles.push(
    { id: 'PS-lead', name: 'Lead', props: { align: 'left', leading: 1.3, spaceAfter: 18 }, char: { font: 'Noto Sans', size: 34, weight: 400 } },
    { id: 'PS-caption', name: 'Caption', props: { align: 'left', leading: 1.25 }, char: { font: 'Noto Sans', size: 20, weight: 400, italic: true } },
  );
  const objs: DObj[] = [
    rect(0, 0, mm(70), H, { kind: 'solid', color: { ...teal, swatch: d.swatches[0].id } }),
    text(mm(110), mm(70), 'Panel title', { size: 150, weight: 700, color: teal }),
    text(mm(112), mm(150), 'A short line that says what this panel is about', { size: 54, weight: 300, color: cmyk(0, 0, 0, 75) }),
  ];
  const lead = text(mm(112), mm(220), 'Write the lead text here. Two or three short paragraphs carry the story of the panel; visitors read standing up, so keep lines short and the type large.\nA second paragraph continues the story and flows on to the next column on its own.\nAdd pictures in the frames, then write a caption under each one.', {}, undefined, { w: mm(520), h: mm(420), columns: 2, gutter: mm(18) });
  for (const q of lead.paras) q.style = 'PS-lead';
  objs.push(lead);
  objs.push(...frame(mm(680), mm(220), mm(460), mm(300), 'Main picture'));
  const cap = text(mm(680), mm(530), 'Caption: what the picture shows, who made it and when.', {}, undefined, { w: mm(460), h: mm(60) });
  for (const q of cap.paras) q.style = 'PS-caption';
  objs.push(cap);
  objs.push(...frame(mm(112), mm(660), mm(250), mm(170), 'Picture'), ...frame(mm(382), mm(660), mm(250), mm(170), 'Picture'));
  const box = rect(mm(680), mm(620), mm(330), mm(210), { kind: 'solid', color: cmyk(0, 10, 60, 0) }, null, mm(12));
  box.name = 'Did you know box';
  objs.push(box);
  objs.push(text(mm(700), mm(640), 'Did you know?', { size: 40, weight: 700, color: teal }));
  objs.push(text(mm(700), mm(700), 'One surprising fact in two short sentences. It invites the visitor to look again.', { size: 26 }, { leading: 1.3 }, { w: mm(290), h: mm(120) }));
  const qr = makeObj('barcode', mm(1040), mm(700), mm(110), mm(110)) as Extract<DObj, { type: 'barcode' }>;
  qr.value = 'https://example.org/panel';
  qr.fill = { kind: 'solid', color: teal };
  objs.push(qr);
  objs.push(text(mm(1040), mm(828), 'Scan for more', { size: 20, color: cmyk(0, 0, 0, 60) }));
  p.layers[0].objects = objs;
  p.guides = [{ axis: 'x', at: mm(112) }, { axis: 'x', at: W - mm(50) }, { axis: 'y', at: mm(50) }, { axis: 'y', at: H - mm(50) }];
  return d;
}

function label(): DesignDoc {
  const d = newDesign('Object labels', PAGE_SIZES.find((s) => s.name.startsWith('Object label'))!, true);
  const p = d.pages[0];
  p.w = mm(150);
  p.h = mm(100);
  const ink = cmyk(0, 0, 0, 90);
  const objs: DObj[] = [
    rect(0, 0, mm(4), p.h, { kind: 'solid', color: cmyk(0, 60, 100, 0) }),
    text(mm(12), mm(10), '{{title}}', { size: 22, weight: 700, color: ink }),
    text(mm(12), mm(22), '{{maker}}, {{year}}', { size: 13, italic: true, color: cmyk(0, 0, 0, 65) }),
    text(mm(12), mm(34), '{{text}}', { size: 11.5, color: ink }, { leading: 1.35 }, { w: mm(100), h: mm(55) }),
  ];
  const qr = makeObj('barcode', mm(118), mm(62), mm(26), mm(26)) as Extract<DObj, { type: 'barcode' }>;
  qr.value = '{{url}}';
  objs.push(qr);
  objs.push(text(mm(118), mm(90), '{{number}}', { size: 9, font: 'JetBrains Mono', color: cmyk(0, 0, 0, 55) }));
  p.layers[0].objects = objs;
  d.print = { marks: true, registration: true, colorBars: false, pageInfo: false, nup: [1, 2] };
  return d;
}

function poster(): DesignDoc {
  const d = newDesign('Event poster', PAGE_SIZES.find((s) => s.name === 'A3')!);
  const p = d.pages[0];
  const W = p.w, H = p.h;
  const bg = rect(-d.bleed, -d.bleed, W + 2 * d.bleed, H + 2 * d.bleed, { kind: 'fountain', type: 'linear', stops: [{ at: 0, color: cmyk(100, 85, 0, 40) }, { at: 0.6, color: cmyk(70, 90, 0, 0) }, { at: 1, color: cmyk(0, 75, 60, 0) }], x1: 0.5, y1: 0, x2: 0.5, y2: 1 });
  bg.name = 'Background';
  const objs: DObj[] = [bg];
  for (let i = 0; i < 18; i++) {
    const s = makeObj('polygon', ((i * 97) % 100) / 100 * W, ((i * 53) % 60) / 100 * H, 6 + (i % 4) * 5, 6 + (i % 4) * 5) as Extract<DObj, { type: 'polygon' }>;
    Object.assign(s, { points: 5, sharpness: 0.55, fill: { kind: 'solid', color: WHITE }, outline: null, transparency: { kind: 'uniform', opacity: 0.4 + (i % 3) * 0.2 } });
    objs.push(s);
  }
  objs.push(text(mm(20), mm(150), 'NIGHT AT\nTHE MUSEUM', { size: 96, weight: 900, color: WHITE }, { leading: 0.95 }));
  objs.push(text(mm(22), mm(250), 'Telescopes on the lawn · talks · late galleries', { size: 26, color: cmyk(0, 10, 40, 0) }));
  const info = text(mm(22), mm(300), 'Saturday, from 6 pm to 11 pm\nFree entry · all ages\nBring a torch with a red filter', { size: 24, weight: 600, color: WHITE }, { leading: 1.4 }, { w: mm(180), h: mm(80) });
  objs.push(info);
  const qr = makeObj('barcode', W - mm(70), H - mm(75), mm(50), mm(50)) as Extract<DObj, { type: 'barcode' }>;
  qr.value = 'https://example.org/night';
  qr.fill = { kind: 'solid', color: WHITE };
  objs.push(qr);
  p.layers[0].objects = objs;
  return d;
}

function floorMap(): DesignDoc {
  const d = newDesign('Floor map', PAGE_SIZES.find((s) => s.name === 'A3')!, true);
  const p = d.pages[0];
  const wall = cmyk(0, 0, 0, 80);
  const rooms: [string, number, number, number, number, DColor][] = [
    ['Entrance hall', 20, 140, 90, 100, cmyk(0, 5, 20, 0)],
    ['Gallery 1', 120, 30, 130, 100, cmyk(25, 0, 10, 0)],
    ['Gallery 2', 260, 30, 130, 100, cmyk(10, 0, 30, 0)],
    ['Gallery 3', 120, 140, 130, 120, cmyk(0, 15, 10, 0)],
    ['Café', 260, 140, 130, 60, cmyk(0, 25, 35, 0)],
    ['Shop', 260, 210, 130, 50, cmyk(15, 10, 0, 0)],
  ];
  const objs: DObj[] = [];
  const ids: string[] = [];
  for (const [name, x, y, w, h, c] of rooms) {
    const r = rect(mm(x), mm(y), mm(w), mm(h), { kind: 'solid', color: c }, wall, mm(2));
    r.name = name;
    ids.push(r.id);
    objs.push(r);
    objs.push(text(mm(x + w / 2), mm(y + h / 2 - 3), name, { size: 14, weight: 600, color: wall }, { align: 'center' }));
  }
  const conn = (a: number, b: number) => {
    const c = makeObj('connector', 0, 0) as Extract<DObj, { type: 'connector' }>;
    c.tf = [1, 0, 0, 1, 0, 0];
    c.a = { obj: ids[a], x: 0, y: 0 };
    c.b = { obj: ids[b], x: 0, y: 0 };
    c.route = 'straight';
    c.outline = { width: 2, color: cmyk(0, 80, 95, 0), cap: 'round', join: 'round', dash: [2, 2], end: 'triangle' };
    c.fill = { kind: 'none' };
    return c;
  };
  objs.push(conn(0, 3), conn(3, 1), conn(1, 2), conn(2, 4), conn(4, 5));
  const dim = makeObj('dimension', 0, 0) as Extract<DObj, { type: 'dimension' }>;
  Object.assign(dim, { tf: tf(0, 0), kind: 'horizontal', pts: [[mm(20), mm(280)], [mm(70), mm(280)], [mm(70), mm(276)]], prefix: '', suffix: '', showUnit: false, digits: 0, size: 9 });
  dim.prefix = 'Scale: ';
  objs.push(dim);
  objs.push(text(mm(20), mm(284), '50 mm on paper = 10 m', { size: 9, color: wall }));
  const call = makeObj('dimension', 0, 0) as Extract<DObj, { type: 'dimension' }>;
  Object.assign(call, { tf: tf(0, 0), kind: 'callout', pts: [[mm(65), mm(190)], [mm(40), mm(120)], [mm(75), mm(120)]], prefix: 'You are here', size: 12 });
  objs.push(call);
  objs.push(text(mm(20), mm(12), 'Ground floor', { size: 28, weight: 700, color: wall }));
  p.layers[0].objects = objs;
  void rgb;
  return d;
}
