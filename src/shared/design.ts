// Design documents: vector drawings and page layouts for print and screens (posters, panels, labels, leaflets,
// signage). Pages hold layers of objects; master pages carry what repeats; colours are RGB, CMYK or spot inks;
// styles keep objects, paragraphs and characters consistent. Geometry is in points (1/72 inch); y grows down.

import { newId, type Id } from './model';

export type Unit = 'mm' | 'cm' | 'in' | 'pt' | 'px' | 'pc';
export const PT_PER: Record<Unit, number> = { pt: 1, mm: 72 / 25.4, cm: 720 / 25.4, in: 72, px: 0.75, pc: 12 };
export const toPt = (v: number, u: Unit) => v * PT_PER[u];
export const fromPt = (v: number, u: Unit) => v / PT_PER[u];
export function fmtUnit(pt: number, u: Unit, digits?: number): string {
  const v = fromPt(pt, u);
  const d = digits ?? (u === 'pt' || u === 'px' ? 1 : u === 'in' ? 3 : 2);
  return `${+v.toFixed(d)}`;
}

/** An affine matrix [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f. */
export type Mat = [number, number, number, number, number, number];
export const IDENT: Mat = [1, 0, 0, 1, 0, 0];

// ---------------------------------------------------------------- colour

/** A colour: always with its screen RGB; with CMYK values (0–100) when it is a process colour for print, and a
 *  spot ink's name and tint when it is a spot colour; `swatch` links it to a document colour (colour styles). */
export interface DColor {
  rgb: string;
  cmyk?: [number, number, number, number];
  spot?: string;
  tint?: number;
  swatch?: Id;
}
export interface Swatch { id: Id; name: string; color: DColor }

export interface Stop { at: number; color: DColor; opacity?: number }

export type DFill =
  | { kind: 'none' }
  | { kind: 'solid'; color: DColor }
  /** Handles in the object's own box (0–1 across its width and height): from (x1, y1) to (x2, y2). */
  | { kind: 'fountain'; type: 'linear' | 'radial' | 'conical' | 'square'; stops: Stop[]; x1: number; y1: number; x2: number; y2: number; repeat?: 'pad' | 'repeat' | 'reflect' }
  /** Two-colour and vector patterns from a preset, or a picture tiled. */
  | { kind: 'pattern'; preset: string; fg: DColor; bg: DColor; scale: number; angle: number; asset?: Id }
  /** Procedural textures: noise, wood, marble, clouds … */
  | { kind: 'texture'; preset: string; colors: DColor[]; scale: number; seed: number }
  /** A mesh of colours over the object's box (rows × columns of control colours, smoothly blended). */
  | { kind: 'mesh'; rows: number; cols: number; colors: DColor[] };

export interface DOutline {
  /** Points; 0 draws a hairline. */
  width: number;
  color: DColor;
  /** Dash pattern in multiples of the width. */
  dash?: number[];
  cap: 'butt' | 'round' | 'square';
  join: 'miter' | 'round' | 'bevel';
  miter?: number;
  start?: string;
  end?: string;
  behind?: boolean;
  scale?: boolean;
  /** Calligraphic nib: stretch 0.05–1 (1 = round) at an angle in degrees. */
  nib?: { stretch: number; angle: number };
}

export interface DShadow { dx: number; dy: number; blur: number; color: DColor; opacity: number; kind?: 'drop' | 'inner' | 'block' }

/** Transparency: uniform, or a fountain of opacities (handles as fills). */
export type DTransparency =
  | { kind: 'uniform'; opacity: number }
  | { kind: 'fountain'; type: 'linear' | 'radial'; from: number; to: number; x1: number; y1: number; x2: number; y2: number };

// ---------------------------------------------------------------- text

export interface CharProps {
  font?: string;
  size?: number;
  weight?: number;
  italic?: boolean;
  color?: DColor;
  outline?: DOutline | null;
  /** Thousandths of an em between letters. */
  tracking?: number;
  baselineShift?: number;
  underline?: boolean;
  strike?: boolean;
  caps?: 'none' | 'all' | 'small';
  /** OpenType features: 'liga', 'smcp', 'onum' … on (1) or off (0). */
  features?: Record<string, number>;
  lang?: string;
}
export interface ParaProps {
  align?: 'left' | 'center' | 'right' | 'justify' | 'justify-all';
  /** Line height as a multiple of the size, or in points when `leadingPt`. */
  leading?: number;
  leadingPt?: boolean;
  spaceBefore?: number;
  spaceAfter?: number;
  indentFirst?: number;
  indentLeft?: number;
  indentRight?: number;
  dropCap?: number;
  bullet?: string;
  /** Lines snap to the document's baseline grid. */
  grid?: boolean;
  hyphenate?: boolean;
}
export interface TextRun { text: string; char?: Id; props?: CharProps }
export interface Paragraph { runs: TextRun[]; style?: Id; props?: ParaProps }

export interface CharStyle { id: Id; name: string; props: CharProps }
export interface ParaStyle { id: Id; name: string; base?: Id; props: ParaProps; char: CharProps }
export interface ObjStyle { id: Id; name: string; fill?: DFill; outline?: DOutline | null; shadow?: DShadow | null; transparency?: DTransparency | null }

// ---------------------------------------------------------------- objects

interface Base {
  id: Id;
  name?: string;
  /** Local → page (or → the parent group). */
  tf: Mat;
  fill?: DFill;
  outline?: DOutline | null;
  transparency?: DTransparency | null;
  blend?: string;
  shadow?: DShadow | null;
  style?: Id;
  locked?: boolean;
  hidden?: boolean;
  /** Text flows around it: 'none', its outline ('contour') or its box ('square'), with a gap in points. */
  wrap?: { mode: 'none' | 'contour' | 'square'; gap: number };
  /** Data merge: a field fills this object's text or picture ({{name}} also works inside texts). */
  field?: string;
}

export interface DRect extends Base { type: 'rect'; w: number; h: number; corners?: [number, number, number, number]; cornerKind?: 'round' | 'scallop' | 'chamfer' }
export interface DEllipse extends Base { type: 'ellipse'; w: number; h: number; mode?: 'ellipse' | 'pie' | 'arc'; start?: number; end?: number }
export interface DPolygon extends Base { type: 'polygon'; w: number; h: number; points: number; /** Star: 0 = polygon … 1 = needle-sharp. */ sharpness?: number; complex?: boolean }
export interface DSpiral extends Base { type: 'spiral'; w: number; h: number; turns: number; expansion: number }
export interface DGraph extends Base { type: 'graph'; w: number; h: number; cols: number; rows: number }
export interface DPath extends Base { type: 'path'; d: string; /** Artistic media: a brush along the path. */ media?: { kind: 'brush' | 'calligraphic' | 'pressure'; width: number; preset?: string } }
export interface DText extends Base {
  type: 'text';
  mode: 'artistic' | 'paragraph';
  paras: Paragraph[];
  /** Paragraph text: its frame, columns and the next frame the text flows on to. */
  w?: number;
  h?: number;
  columns?: number;
  gutter?: number;
  next?: Id;
  valign?: 'top' | 'middle' | 'bottom';
  /** Text fitted to a path object: which one, where it starts (0–1), and on which side. */
  onPath?: { path: Id; offset: number; side?: 'left' | 'right'; distance?: number };
}
export interface DImage extends Base { type: 'image'; asset: Id; w: number; h: number; crop?: [number, number, number, number]; adjust?: { brightness?: number; contrast?: number; saturation?: number; hue?: number; gray?: boolean; invert?: boolean; blur?: number } }
/** A group; with `symbol` it is an instance of one of the design's symbols (its children are a copy of the symbol's
 *  objects, kept in step when the symbol changes). */
export interface DGroup extends Base { type: 'group'; children: DObj[]; symbol?: Id }
/** A reusable drawing (a logo, an icon of a floor map): instances are linked groups. Objects are in the symbol's own
 *  coordinates, its top-left corner at 0,0. */
export interface DSymbol { id: Id; name: string; objects: DObj[] }
/** PowerClip: the contents show only inside the container. */
export interface DClip extends Base { type: 'clip'; container: DObj; contents: DObj[] }
export interface DTableCell { paras: Paragraph[]; fill?: DFill; span?: [number, number]; valign?: 'top' | 'middle' | 'bottom' }
export interface DTable extends Base { type: 'table'; cols: number[]; rows: number[]; cells: DTableCell[][]; border: DOutline; padding: number }
export interface DDimension extends Base {
  type: 'dimension';
  kind: 'horizontal' | 'vertical' | 'parallel' | 'angular' | 'segment' | 'callout';
  pts: [number, number][];
  unit?: Unit;
  digits?: number;
  showUnit?: boolean;
  prefix?: string;
  suffix?: string;
  size?: number;
}
export interface DConnector extends Base { type: 'connector'; a: { obj?: Id; x: number; y: number }; b: { obj?: Id; x: number; y: number }; route: 'straight' | 'elbow' | 'curved' }
export interface DBarcode extends Base { type: 'barcode'; format: 'qr' | 'code128' | 'ean13'; value: string; w: number; h: number; ecc?: 'L' | 'M' | 'Q' | 'H'; text?: boolean }
/** Live effects: generated from their source objects every time they change. */
export interface DEffect extends Base {
  type: 'effect';
  effect:
    | { kind: 'blend'; steps: number; rotate?: number; accelerate?: number; colorPath?: 'direct' | 'clockwise' | 'counter' }
    | { kind: 'contour'; direction: 'inside' | 'outside' | 'center'; steps: number; offset: number; color?: DColor; fillTo?: DColor }
    | { kind: 'extrude'; depth: number; angle: number; color?: DColor; shade?: DColor; perspective?: boolean }
    | { kind: 'envelope'; mode: 'straight' | 'single-arc' | 'double-arc' | 'free'; top: number; bottom: number; left: number; right: number; d?: string }
    | { kind: 'distort'; mode: 'push-pull' | 'zipper' | 'twister'; amount: number; frequency?: number; smooth?: boolean }
    | { kind: 'perspective'; corners: [number, number][] }
    | { kind: 'lens'; lens: 'magnify' | 'brighten' | 'invert' | 'tint' | 'gray' | 'wireframe'; amount: number; color?: DColor };
  sources: DObj[];
}

export type DObj = DRect | DEllipse | DPolygon | DSpiral | DGraph | DPath | DText | DImage | DGroup | DClip | DTable | DDimension | DConnector | DBarcode | DEffect;
export type DObjType = DObj['type'];

export interface DLayer { id: Id; name: string; visible: boolean; printable: boolean; locked: boolean; color: string; objects: DObj[] }
export interface DPage { id: Id; name: string; w: number; h: number; master?: Id | null; layers: DLayer[]; background?: DColor | null; guides?: Guide[] }
export interface Guide { axis: 'x' | 'y'; at: number; color?: string; locked?: boolean }

export interface DesignDoc {
  id: Id;
  name: string;
  unit: Unit;
  pages: DPage[];
  masters: DPage[];
  swatches: Swatch[];
  objStyles: ObjStyle[];
  paraStyles: ParaStyle[];
  charStyles: CharStyle[];
  /** Grid spacing and the baseline grid (points). */
  grid: { x: number; y: number; show: boolean; snap: boolean; baseline: number; baselineStart: number; showBaseline: boolean };
  bleed: number;
  guides: Guide[];
  /** Data merge: the CSV asset whose rows fill {{fields}} and named objects. */
  merge?: { asset: Id; header: boolean } | null;
  /** The design's symbol library. */
  symbols?: DSymbol[];
  /** Spot inks used (names) and how process colours print. */
  print?: { marks: boolean; registration: boolean; colorBars: boolean; pageInfo: boolean; nup?: [number, number]; booklet?: boolean; sheet?: [number, number] | null };
}

// ---------------------------------------------------------------- sizes

export const PAGE_SIZES: { name: string; w: number; h: number; unit: Unit }[] = [
  { name: 'A4', w: 210, h: 297, unit: 'mm' }, { name: 'A3', w: 297, h: 420, unit: 'mm' }, { name: 'A5', w: 148, h: 210, unit: 'mm' },
  { name: 'A2', w: 420, h: 594, unit: 'mm' }, { name: 'A1', w: 594, h: 841, unit: 'mm' }, { name: 'A0', w: 841, h: 1189, unit: 'mm' },
  { name: 'Letter', w: 8.5, h: 11, unit: 'in' }, { name: 'Legal', w: 8.5, h: 14, unit: 'in' }, { name: 'Tabloid', w: 11, h: 17, unit: 'in' },
  { name: 'Business card', w: 85, h: 55, unit: 'mm' }, { name: 'DL envelope', w: 220, h: 110, unit: 'mm' },
  { name: 'Exhibit panel 1200 × 900', w: 1200, h: 900, unit: 'mm' }, { name: 'Roll-up banner 850 × 2000', w: 850, h: 2000, unit: 'mm' },
  { name: 'Object label 150 × 100', w: 150, h: 100, unit: 'mm' }, { name: 'Screen 1920 × 1080', w: 1920, h: 1080, unit: 'px' },
];

// ---------------------------------------------------------------- making

export const rgb = (hex: string): DColor => ({ rgb: hex });
export const cmyk = (c: number, m: number, y: number, k: number): DColor => ({ rgb: cmykToRgb(c, m, y, k), cmyk: [c, m, y, k] });
export const BLACK: DColor = { rgb: '#000000', cmyk: [0, 0, 0, 100] };
export const WHITE: DColor = { rgb: '#ffffff', cmyk: [0, 0, 0, 0] };

export function cmykToRgb(c: number, m: number, y: number, k: number): string {
  const ch = (x: number) => Math.round(255 * (1 - x / 100) * (1 - k / 100));
  return '#' + [ch(c), ch(m), ch(y)].map((v) => v.toString(16).padStart(2, '0')).join('');
}
export function rgbToCmyk(hex: string): [number, number, number, number] {
  const [r, g, b] = hexRgb(hex).map((v) => v / 255);
  const k = 1 - Math.max(r, g, b);
  if (k >= 1) return [0, 0, 0, 100];
  const f = (x: number) => Math.round(((1 - x - k) / (1 - k)) * 100);
  return [f(r), f(g), f(b), Math.round(k * 100)];
}
export function hexRgb(hex: string): [number, number, number] {
  let h = (hex || '#000').replace('#', '');
  if (h.length === 3) h = [...h].map((x) => x + x).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** A spot colour's screen look at a tint (0–100). */
export function tinted(c: DColor): string {
  if (c.tint === undefined || c.tint >= 100) return c.rgb;
  const [r, g, b] = hexRgb(c.rgb);
  const t = Math.max(0, c.tint) / 100;
  const m = (v: number) => Math.round(255 - (255 - v) * t);
  return '#' + [m(r), m(g), m(b)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** The default palette: CMYK process colours as most print designs start with. */
export const DEFAULT_PALETTE: DColor[] = [
  [0, 0, 0, 100], [0, 0, 0, 80], [0, 0, 0, 60], [0, 0, 0, 40], [0, 0, 0, 20], [0, 0, 0, 0],
  [0, 100, 100, 0], [0, 60, 100, 0], [0, 20, 100, 0], [0, 0, 100, 0], [40, 0, 100, 0], [60, 0, 100, 0], [100, 0, 100, 0],
  [100, 0, 40, 0], [100, 0, 0, 0], [100, 60, 0, 0], [100, 100, 0, 0], [60, 100, 0, 0], [20, 100, 0, 0], [0, 100, 0, 0],
  [0, 100, 60, 0], [0, 40, 20, 0], [0, 20, 40, 0], [20, 0, 40, 0], [40, 0, 20, 0], [20, 20, 0, 0],
  [0, 60, 100, 40], [0, 40, 60, 20], [40, 0, 100, 40], [100, 0, 100, 40], [100, 60, 0, 40], [40, 100, 0, 20], [0, 100, 100, 40],
].map(([c, m, y, k]) => cmyk(c, m, y, k));

export function newLayer(name: string, color = '#58a6ff'): DLayer {
  return { id: newId('DL'), name, visible: true, printable: true, locked: false, color, objects: [] };
}

export function newPage(name: string, w: number, h: number): DPage {
  return { id: newId('DP'), name, w, h, master: null, layers: [newLayer('Layer 1')] };
}

export function newDesign(name: string, size = PAGE_SIZES[0], landscape = false): DesignDoc {
  const w = toPt(size.w, size.unit), h = toPt(size.h, size.unit);
  const page = newPage('Page 1', landscape ? h : w, landscape ? w : h);
  const master = newPage('Master page', page.w, page.h);
  master.layers[0].name = 'Master layer';
  page.master = master.id;
  return {
    id: newId('DD'), name, unit: size.unit === 'px' ? 'px' : size.unit === 'in' ? 'in' : 'mm',
    pages: [page], masters: [master],
    swatches: [], objStyles: [], paraStyles: [{ id: 'PS-body', name: 'Body', props: { align: 'left', leading: 1.25, spaceAfter: 6 }, char: { font: 'Noto Sans', size: 11, weight: 400 } }],
    charStyles: [],
    grid: { x: toPt(5, 'mm'), y: toPt(5, 'mm'), show: false, snap: false, baseline: 14, baselineStart: toPt(15, 'mm'), showBaseline: false },
    bleed: toPt(3, 'mm'), guides: [], merge: null,
    print: { marks: true, registration: true, colorBars: false, pageInfo: true },
  };
}

const DEFAULT_OUTLINE: DOutline = { width: 0.5, color: BLACK, cap: 'butt', join: 'miter', miter: 4 };
export const defaultOutline = (): DOutline => structuredClone(DEFAULT_OUTLINE);

/** A new object of a kind at (x, y) of size w × h (points), with the default look. */
export function makeObj(type: DObjType, x: number, y: number, w = 100, h = 100): DObj {
  const base = { id: newId('DO'), tf: [1, 0, 0, 1, x, y] as Mat, fill: { kind: 'none' } as DFill, outline: defaultOutline() };
  switch (type) {
    case 'rect': return { ...base, type, w, h, corners: [0, 0, 0, 0], cornerKind: 'round' };
    case 'ellipse': return { ...base, type, w, h, mode: 'ellipse', start: 0, end: 270 };
    case 'polygon': return { ...base, type, w, h, points: 5, sharpness: 0 };
    case 'spiral': return { ...base, type, w, h, turns: 4, expansion: 1 };
    case 'graph': return { ...base, type, w, h, cols: 4, rows: 3 };
    case 'path': return { ...base, type, d: `M0 0L${w} ${h}` };
    case 'text': return { ...base, type, mode: 'artistic', paras: [{ runs: [{ text: 'Text' }] }], fill: { kind: 'solid', color: BLACK }, outline: null };
    case 'image': return { ...base, type, asset: '', w, h, outline: null };
    case 'group': return { ...base, type, children: [], fill: undefined, outline: undefined };
    case 'clip': return { ...base, type, container: makeObj('rect', 0, 0, w, h), contents: [] };
    case 'table': return { ...base, type, cols: [w / 3, w / 3, w / 3], rows: [h / 3, h / 3, h / 3], cells: Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => ({ paras: [{ runs: [{ text: '' }] }] }))), border: defaultOutline(), padding: 4 };
    case 'dimension': return { ...base, type, kind: 'horizontal', pts: [[0, 0], [w, 0], [w, -20]], digits: 1, showUnit: true, size: 9, fill: { kind: 'solid', color: BLACK } };
    case 'connector': return { ...base, type, a: { x: 0, y: 0 }, b: { x: w, y: h }, route: 'straight' };
    case 'barcode': return { ...base, type, format: 'qr', value: 'https://example.org', w, h, ecc: 'M', text: false, fill: { kind: 'solid', color: BLACK }, outline: null };
    case 'effect': return { ...base, type, effect: { kind: 'contour', direction: 'outside', steps: 3, offset: 4 }, sources: [] };
  }
}

// ---------------------------------------------------------------- walking

/** Every object of a list, depth first (children, PowerClip contents, effect sources), with its parent chain. */
export function* walk(objs: DObj[], parents: DObj[] = []): Generator<{ obj: DObj; parents: DObj[] }> {
  for (const o of objs) {
    yield { obj: o, parents };
    if (o.type === 'group') yield* walk(o.children, [...parents, o]);
    else if (o.type === 'clip') yield* walk([o.container, ...o.contents], [...parents, o]);
    else if (o.type === 'effect') yield* walk(o.sources, [...parents, o]);
  }
}

export function findObj(page: DPage, id: Id): { obj: DObj; layer: DLayer; parents: DObj[] } | null {
  for (const layer of page.layers) for (const w of walk(layer.objects)) if (w.obj.id === id) return { ...w, layer };
  return null;
}

/** The list an object sits in (a layer's objects, a group's children …) and its index there. */
export function ownerOf(page: DPage, id: Id): { list: DObj[]; index: number; layer: DLayer } | null {
  for (const layer of page.layers) {
    const stack: DObj[][] = [layer.objects];
    while (stack.length) {
      const list = stack.pop()!;
      const i = list.findIndex((o) => o.id === id);
      if (i >= 0) return { list, index: i, layer };
      for (const o of list) {
        if (o.type === 'group') stack.push(o.children);
        else if (o.type === 'clip') stack.push(o.contents);
        else if (o.type === 'effect') stack.push(o.sources);
      }
    }
  }
  return null;
}

/** Plain text of paragraphs (data merge, searching, accessibility). */
export const plainText = (paras: Paragraph[]) => paras.map((p) => p.runs.map((r) => r.text).join('')).join('\n');

/** Paragraphs from plain text with one look. */
export function parasOf(text: string, props?: CharProps, para?: ParaProps): Paragraph[] {
  return text.split('\n').map((line) => ({ runs: [{ text: line, ...(props ? { props } : {}) }], ...(para ? { props: para } : {}) }));
}

/** New ids for an object and everything inside it (copies). */
export function reid<T extends DObj>(o: T): T {
  const c = structuredClone(o);
  for (const w of walk([c])) (w.obj as { id: Id }).id = newId('DO');
  return c;
}
