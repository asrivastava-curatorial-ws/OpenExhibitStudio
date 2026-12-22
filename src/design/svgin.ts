// Reading SVG drawings into design objects: groups, paths and basic shapes, text, gradients as fountain fills,
// strokes with dashes, caps and joins, opacity, transforms, <use>, and stylesheets with simple selectors
// (class, id, element) as drawing programs write them. Pictures embedded as data come back for the caller.

import type { DColor, DFill, DObj, DOutline, DText, Mat, Stop } from '../shared/design';
import { newId } from '../shared/model';
import { parasOf } from '../shared/design';
import { mul as mmul, scale as mscale, translate as mtranslate, rotate as mrotate, skew as mskew } from './shapes';

// ---------------------------------------------------------------- a small XML reader

export interface XNode { tag: string; attrs: Record<string, string>; kids: XNode[]; text: string }

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m));

export function parseXml(src: string): XNode {
  const root: XNode = { tag: '#root', attrs: {}, kids: [], text: '' };
  const stack: XNode[] = [root];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const textPart = src.slice(i, lt < 0 ? src.length : lt);
    if (textPart) {
      const top = stack[stack.length - 1];
      top.text += decode(textPart);
      top.kids.push({ tag: '#text', attrs: {}, kids: [], text: decode(textPart) });
    }
    if (lt < 0) break;
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt);
      i = e < 0 ? src.length : e + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const e = src.indexOf(']]>', lt);
      const t = src.slice(lt + 9, e < 0 ? src.length : e);
      const top = stack[stack.length - 1];
      top.text += t;
      top.kids.push({ tag: '#text', attrs: {}, kids: [], text: t });
      i = e < 0 ? src.length : e + 3;
      continue;
    }
    if (src[lt + 1] === '?' || src[lt + 1] === '!') {
      // Declarations and doctypes (with an internal subset in brackets).
      let depth = 0, j = lt + 1;
      for (; j < src.length; j++) {
        if (src[j] === '[') depth++;
        else if (src[j] === ']') depth--;
        else if (src[j] === '>' && depth <= 0) break;
      }
      i = j + 1;
      continue;
    }
    if (src[lt + 1] === '/') {
      const e = src.indexOf('>', lt);
      const tag = src.slice(lt + 2, e).trim();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === tag) {
          stack.length = k;
          break;
        }
      }
      i = e + 1;
      continue;
    }
    // A start tag: name, attributes (quoted values may hold '>').
    let j = lt + 1;
    while (j < src.length && !/[\s/>]/.test(src[j])) j++;
    const node: XNode = { tag: src.slice(lt + 1, j), attrs: {}, kids: [], text: '' };
    let selfClose = false;
    for (;;) {
      while (j < src.length && /\s/.test(src[j])) j++;
      if (src[j] === '/' && src[j + 1] === '>') {
        selfClose = true;
        j += 2;
        break;
      }
      if (src[j] === '>' || j >= src.length) {
        j++;
        break;
      }
      let k = j;
      while (k < src.length && !/[\s=/>]/.test(src[k])) k++;
      const key = src.slice(j, k);
      j = k;
      while (/\s/.test(src[j])) j++;
      let val = '';
      if (src[j] === '=') {
        j++;
        while (/\s/.test(src[j])) j++;
        const q = src[j];
        if (q === '"' || q === "'") {
          const e = src.indexOf(q, j + 1);
          val = src.slice(j + 1, e < 0 ? src.length : e);
          j = (e < 0 ? src.length : e) + 1;
        } else {
          let e = j;
          while (e < src.length && !/[\s>]/.test(src[e])) e++;
          val = src.slice(j, e);
          j = e;
        }
      }
      if (key) node.attrs[key] = decode(val);
    }
    stack[stack.length - 1].kids.push(node);
    if (!selfClose) stack.push(node);
    i = j;
  }
  return root;
}

const localName = (t: string) => t.replace(/^.*:/, '');

// ---------------------------------------------------------------- CSS (simple selectors)

interface Rule { sel: string; spec: number; decls: Record<string, string>; order: number }
function parseCss(css: string): Rule[] {
  const out: Rule[] = [];
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let order = 0;
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const decls = parseDecls(m[2]);
    for (const sel of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      if (/[\s>+~:[]/.test(sel)) continue;
      const spec = (sel.match(/#/g)?.length ?? 0) * 100 + (sel.match(/\./g)?.length ?? 0) * 10 + (/^[a-z]/i.test(sel) ? 1 : 0);
      out.push({ sel, spec, decls, order: order++ });
    }
  }
  return out;
}
function parseDecls(s: string): Record<string, string> {
  const d: Record<string, string> = {};
  for (const part of s.split(';')) {
    const i = part.indexOf(':');
    if (i > 0) d[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim().replace(/\s*!important$/, '');
  }
  return d;
}
function matches(sel: string, n: XNode): boolean {
  const tag = sel.match(/^[a-z][\w-]*/i)?.[0];
  if (tag && localName(n.tag) !== tag) return false;
  const id = sel.match(/#([\w-]+)/)?.[1];
  if (id && n.attrs.id !== id) return false;
  const classes = [...sel.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const have = (n.attrs.class ?? '').split(/\s+/);
  return classes.every((c) => have.includes(c));
}

// ---------------------------------------------------------------- values

const NAMED: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff',
  gray: '#808080', grey: '#808080', silver: '#c0c0c0', maroon: '#800000', olive: '#808000', lime: '#00ff00', teal: '#008080', navy: '#000080', purple: '#800080', orange: '#ffa500',
  brown: '#a52a2a', pink: '#ffc0cb', gold: '#ffd700', indigo: '#4b0082', violet: '#ee82ee', darkgray: '#a9a9a9', lightgray: '#d3d3d3', darkgreen: '#006400', darkblue: '#00008b', darkred: '#8b0000',
};

export function parseColorValue(v: string): { rgb: string; a: number } | null {
  v = v.trim().toLowerCase();
  if (!v || v === 'none' || v === 'transparent') return null;
  if (v.startsWith('#')) {
    let h = v.slice(1);
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    const a = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
    return { rgb: '#' + h.slice(0, 6), a };
  }
  const m = v.match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    const ch = (s: string) => (s.endsWith('%') ? (parseFloat(s) / 100) * 255 : parseFloat(s));
    const [r, g, b] = parts.slice(0, 3).map(ch).map((x) => Math.max(0, Math.min(255, Math.round(x))));
    const a = parts[3] !== undefined ? (parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) : 1;
    return { rgb: '#' + [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join(''), a };
  }
  if (NAMED[v]) return { rgb: NAMED[v], a: 1 };
  return null;
}

/** A length in user units (px), with units converted. */
function len(v: string | undefined, ref = 0, def = 0): number {
  if (v === undefined || v === '') return def;
  const m = v.trim().match(/^(-?[\d.eE+-]+)\s*(px|pt|pc|mm|cm|in|em|ex|%)?$/);
  if (!m) return def;
  const n = parseFloat(m[1]);
  switch (m[2]) {
    case 'pt': return n * (96 / 72);
    case 'pc': return n * 16;
    case 'mm': return n * (96 / 25.4);
    case 'cm': return n * (96 / 2.54);
    case 'in': return n * 96;
    case 'em': return n * 16;
    case 'ex': return n * 8;
    case '%': return (n / 100) * ref;
    default: return n;
  }
}

export function parseTransform(v: string | undefined): Mat {
  let m: Mat = [1, 0, 0, 1, 0, 0];
  if (!v) return m;
  for (const t of v.matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g)) {
    const a = t[2].split(/[\s,]+/).filter(Boolean).map(Number);
    let n: Mat;
    switch (t[1]) {
      case 'matrix': n = [a[0], a[1], a[2], a[3], a[4], a[5]]; break;
      case 'translate': n = mtranslate(a[0] ?? 0, a[1] ?? 0); break;
      case 'scale': n = mscale(a[0] ?? 1, a[1] ?? a[0] ?? 1); break;
      case 'rotate': n = mrotate(a[0] ?? 0, a[1] ?? 0, a[2] ?? 0); break;
      case 'skewX': n = mskew(a[0] ?? 0, 0); break;
      default: n = mskew(0, a[0] ?? 0); break;
    }
    m = mmul(m, n);
  }
  return m;
}

// ---------------------------------------------------------------- the conversion

export interface SvgImport { objects: DObj[]; w: number; h: number; pictures: { id: string; href: string }[]; skipped: string[] }

const INHERIT = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'fill-rule', 'font-size', 'font-family', 'font-weight', 'font-style', 'text-anchor', 'color', 'fill-opacity', 'stroke-opacity', 'visibility'];
const PRESENT = [...INHERIT, 'opacity', 'display', 'stop-color', 'stop-opacity', 'mix-blend-mode'];

export function importSvg(src: string): SvgImport {
  const doc = parseXml(src);
  const svg = findFirst(doc, 'svg');
  if (!svg) throw new Error('This is not an SVG drawing');
  const rules = collect(doc, 'style').flatMap((s) => parseCss(s.text));
  const ids = new Map<string, XNode>();
  const walkIds = (n: XNode) => {
    if (n.attrs.id) ids.set(n.attrs.id, n);
    n.kids.forEach(walkIds);
  };
  walkIds(doc);
  // Size: width/height with units, or the viewBox; user units to points.
  const vb = (svg.attrs.viewBox ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
  const wpx = len(svg.attrs.width, 0, vb[2] ?? 300), hpx = len(svg.attrs.height, 0, vb[3] ?? 150);
  let base: Mat = [0.75, 0, 0, 0.75, 0, 0];
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    const sx = wpx / vb[2], sy = hpx / vb[3];
    const s = Math.min(sx, sy);
    base = mmul([0.75, 0, 0, 0.75, 0, 0], mmul(mscale(s, s), mtranslate(-vb[0], -vb[1])));
  }
  const out: SvgImport = { objects: [], w: wpx * 0.75, h: hpx * 0.75, pictures: [], skipped: [] };
  const styleOf = (n: XNode, parent: Record<string, string>): Record<string, string> => {
    const st: Record<string, string> = {};
    for (const k of INHERIT) if (parent[k] !== undefined) st[k] = parent[k];
    for (const k of PRESENT) if (n.attrs[k] !== undefined) st[k] = n.attrs[k];
    const applied = rules.filter((r) => matches(r.sel, n)).sort((a, b) => a.spec - b.spec || a.order - b.order);
    for (const r of applied) Object.assign(st, r.decls);
    if (n.attrs.style) Object.assign(st, parseDecls(n.attrs.style));
    return st;
  };
  const visit = (n: XNode, m: Mat, parent: Record<string, string>, into: DObj[], depth = 0) => {
    if (depth > 60) return;
    const tag = localName(n.tag);
    if (tag === '#text' || ['defs', 'style', 'title', 'desc', 'metadata', 'clipPath', 'mask', 'linearGradient', 'radialGradient', 'pattern', 'symbol', 'marker', 'filter', 'script', 'namedview', 'sodipodi:namedview'].includes(tag)) return;
    const st = styleOf(n, parent);
    if (st.display === 'none' || st.visibility === 'hidden') return;
    const tm = mmul(m, parseTransform(n.attrs.transform));
    const look = (o: DObj, bbox: { x: number; y: number; w: number; h: number } | null) => {
      o.fill = paintToFill(st.fill ?? 'black', st, ids, bbox, Number(st['fill-opacity'] ?? 1));
      o.outline = strokeOf(st, tm);
      const op = Number(st.opacity ?? 1) * (st.fill && st.stroke === undefined ? 1 : 1);
      const fop = Number(st['fill-opacity'] ?? 1);
      const total = op * (o.outline ? 1 : fop);
      if (total < 0.999) o.transparency = { kind: 'uniform', opacity: Math.max(0, total) };
      if (st['mix-blend-mode'] && st['mix-blend-mode'] !== 'normal') o.blend = st['mix-blend-mode'];
      if (st['fill-rule'] === 'evenodd') (o as any).evenodd = true;
      if (n.attrs.id) o.name = n.attrs.id;
      return o;
    };
    const path = (d: string, bbox: { x: number; y: number; w: number; h: number } | null) => {
      if (!d) return;
      into.push(look({ id: newId('DO'), type: 'path', tf: tm, d } as DObj, bbox));
    };
    switch (tag) {
      case 'svg':
      case 'g':
      case 'a':
      case 'switch': {
        const kids: DObj[] = [];
        let inner = tm;
        if (tag === 'svg' && depth > 0) {
          inner = mmul(tm, mtranslate(len(n.attrs.x), len(n.attrs.y)));
        }
        for (const k of n.kids) visit(k, inner, st, kids, depth + 1);
        if (!kids.length) return;
        if (depth === 0 || kids.length === 1) {
          into.push(...kids);
          return;
        }
        const g: DObj = { id: newId('DO'), type: 'group', tf: [1, 0, 0, 1, 0, 0], children: kids, name: n.attrs.id ?? n.attrs['inkscape:label'] ?? 'Group' };
        const op = Number(st.opacity ?? 1);
        if (op < 0.999) g.transparency = { kind: 'uniform', opacity: op };
        into.push(g);
        return;
      }
      case 'use': {
        const ref = ids.get((n.attrs.href ?? n.attrs['xlink:href'] ?? '').replace(/^#/, ''));
        if (!ref) return;
        const um = mmul(tm, mtranslate(len(n.attrs.x), len(n.attrs.y)));
        const kids: DObj[] = [];
        if (localName(ref.tag) === 'symbol') for (const k of ref.kids) visit(k, um, st, kids, depth + 1);
        else visit(ref, um, st, kids, depth + 1);
        into.push(...kids);
        return;
      }
      case 'path':
        path(n.attrs.d ?? '', null);
        return;
      case 'rect': {
        const x = len(n.attrs.x), y = len(n.attrs.y), w = len(n.attrs.width), h = len(n.attrs.height);
        if (w <= 0 || h <= 0) return;
        let rx = len(n.attrs.rx, 0, NaN), ry = len(n.attrs.ry, 0, NaN);
        if (isNaN(rx)) rx = isNaN(ry) ? 0 : ry;
        const r = Math.min(rx, w / 2, h / 2);
        into.push(look({ id: newId('DO'), type: 'rect', tf: mmul(tm, mtranslate(x, y)), w, h, corners: [r, r, r, r], cornerKind: 'round' } as DObj, { x: 0, y: 0, w, h }));
        return;
      }
      case 'circle':
      case 'ellipse': {
        const cx = len(n.attrs.cx), cy = len(n.attrs.cy);
        const rx = tag === 'circle' ? len(n.attrs.r) : len(n.attrs.rx), ry = tag === 'circle' ? len(n.attrs.r) : len(n.attrs.ry);
        if (rx <= 0 || ry <= 0) return;
        into.push(look({ id: newId('DO'), type: 'ellipse', tf: mmul(tm, mtranslate(cx - rx, cy - ry)), w: rx * 2, h: ry * 2, mode: 'ellipse' } as DObj, { x: 0, y: 0, w: rx * 2, h: ry * 2 }));
        return;
      }
      case 'line':
        path(`M${len(n.attrs.x1)} ${len(n.attrs.y1)}L${len(n.attrs.x2)} ${len(n.attrs.y2)}`, null);
        return;
      case 'polyline':
      case 'polygon': {
        const pts = (n.attrs.points ?? '').trim().split(/[\s,]+/).map(Number);
        if (pts.length < 4) return;
        let d = `M${pts[0]} ${pts[1]}`;
        for (let i = 2; i + 1 < pts.length; i += 2) d += `L${pts[i]} ${pts[i + 1]}`;
        path(d + (tag === 'polygon' ? 'Z' : ''), null);
        return;
      }
      case 'text': {
        const lines: { text: string; x: number; y: number; st: Record<string, string> }[] = [];
        const x0 = len(n.attrs.x?.split(/[\s,]+/)[0]), y0 = len(n.attrs.y?.split(/[\s,]+/)[0]);
        let own = '';
        for (const k of n.kids) {
          if (k.tag === '#text') own += k.text;
          else if (localName(k.tag) === 'tspan') {
            const kst = styleOf(k, st);
            lines.push({ text: k.text.replace(/\s+/g, ' '), x: k.attrs.x !== undefined ? len(k.attrs.x.split(/[\s,]+/)[0]) : x0, y: k.attrs.y !== undefined ? len(k.attrs.y.split(/[\s,]+/)[0]) : y0 + len(k.attrs.dy), st: kst });
          }
        }
        if (own.trim()) lines.unshift({ text: own.replace(/\s+/g, ' ').trim(), x: x0, y: y0, st });
        for (const l of lines) {
          if (!l.text.trim()) continue;
          const size = len(l.st['font-size'] ?? '16', 16, 16);
          const anchor = l.st['text-anchor'];
          const family = (l.st['font-family'] ?? 'Noto Sans').split(',')[0].replace(/['"]/g, '').trim();
          const fc = parseColorValue(l.st.fill ?? 'black');
          const t: DText = {
            id: newId('DO'), type: 'text', mode: 'artistic', tf: mmul(tm, mtranslate(l.x, l.y - size * 0.93)),
            paras: parasOf(l.text, { size: size, font: /mono/i.test(family) ? 'JetBrains Mono' : family, weight: /bold|[6-9]00/.test(l.st['font-weight'] ?? '') ? 700 : 400, italic: /italic|oblique/.test(l.st['font-style'] ?? '') }, anchor === 'middle' ? { align: 'center' } : anchor === 'end' ? { align: 'right' } : undefined),
            fill: fc ? { kind: 'solid', color: { rgb: fc.rgb } } : { kind: 'none' }, outline: strokeOf(l.st, tm),
          };
          into.push(t);
        }
        return;
      }
      case 'image': {
        const href = n.attrs.href ?? n.attrs['xlink:href'] ?? '';
        const w = len(n.attrs.width), h = len(n.attrs.height);
        if (!href.startsWith('data:') || w <= 0 || h <= 0) {
          out.skipped.push('a linked picture');
          return;
        }
        const id = newId('DO');
        out.pictures.push({ id, href });
        into.push({ id, type: 'image', tf: mmul(tm, mtranslate(len(n.attrs.x), len(n.attrs.y))), asset: '', w, h, outline: null } as DObj);
        return;
      }
      default:
        if (n.kids.length) for (const k of n.kids) visit(k, tm, st, into, depth + 1);
    }
  };
  visit(svg, base, { fill: 'black' }, out.objects);
  return out;
}

function findFirst(n: XNode, tag: string): XNode | null {
  if (localName(n.tag) === tag) return n;
  for (const k of n.kids) {
    const f = findFirst(k, tag);
    if (f) return f;
  }
  return null;
}
function collect(n: XNode, tag: string, out: XNode[] = []): XNode[] {
  if (localName(n.tag) === tag) out.push(n);
  for (const k of n.kids) collect(k, tag, out);
  return out;
}

function paintToFill(v: string, st: Record<string, string>, ids: Map<string, XNode>, bbox: { x: number; y: number; w: number; h: number } | null, opacity: number): DFill {
  v = v.trim();
  if (v === 'currentColor') v = st.color ?? 'black';
  const url = v.match(/^url\(\s*['"]?#([^'")]+)['"]?\s*\)/);
  if (url) {
    const g = ids.get(url[1]);
    if (g) {
      const f = gradientFill(g, ids, bbox);
      if (f) return f;
    }
    const fallback = v.replace(/^url\([^)]*\)\s*/, '');
    return fallback ? paintToFill(fallback, st, ids, bbox, opacity) : { kind: 'none' };
  }
  const c = parseColorValue(v);
  return c ? { kind: 'solid', color: { rgb: c.rgb } } : { kind: 'none' };
}

/** A gradient (following href chains for stops) as a fountain fill over the object's box. */
function gradientFill(g: XNode, ids: Map<string, XNode>, bbox: { x: number; y: number; w: number; h: number } | null): DFill | null {
  const tag = localName(g.tag);
  if (tag !== 'linearGradient' && tag !== 'radialGradient') return null;
  let stopsNode: XNode | null = g;
  const seen = new Set<XNode>();
  const attr = (k: string): string | undefined => {
    let n: XNode | undefined = g;
    while (n && !seen.has(n)) {
      seen.add(n);
      if (n.attrs[k] !== undefined) return n.attrs[k];
      n = ids.get((n.attrs.href ?? n.attrs['xlink:href'] ?? '').replace(/^#/, ''));
    }
    seen.clear();
    return undefined;
  };
  while (stopsNode && !stopsNode.kids.some((k) => localName(k.tag) === 'stop')) {
    const next = ids.get((stopsNode.attrs.href ?? stopsNode.attrs['xlink:href'] ?? '').replace(/^#/, ''));
    if (!next || next === stopsNode) break;
    stopsNode = next;
  }
  const stops: Stop[] = (stopsNode?.kids ?? []).filter((k) => localName(k.tag) === 'stop').map((k) => {
    const sd = k.attrs.style ? parseDecls(k.attrs.style) : {};
    const off = k.attrs.offset ?? '0';
    const at = off.endsWith('%') ? parseFloat(off) / 100 : parseFloat(off);
    const c = parseColorValue(sd['stop-color'] ?? k.attrs['stop-color'] ?? 'black') ?? { rgb: '#000000', a: 1 };
    const op = Number(sd['stop-opacity'] ?? k.attrs['stop-opacity'] ?? 1) * c.a;
    return { at: Math.max(0, Math.min(1, at || 0)), color: { rgb: c.rgb }, ...(op < 1 ? { opacity: op } : {}) };
  });
  if (!stops.length) return null;
  const user = (attr('gradientUnits') ?? 'objectBoundingBox') === 'userSpaceOnUse';
  const frac = (v: string | undefined, def: number, axis: 'x' | 'y') => {
    if (v === undefined) return def;
    const n = v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v);
    if (!user) return n;
    if (!bbox || !(axis === 'x' ? bbox.w : bbox.h)) return def;
    return axis === 'x' ? (n - bbox.x) / bbox.w : (n - bbox.y) / bbox.h;
  };
  const spread = attr('spreadMethod');
  const repeat = spread === 'repeat' ? 'repeat' : spread === 'reflect' ? 'reflect' : 'pad';
  if (tag === 'linearGradient') {
    return { kind: 'fountain', type: 'linear', stops, x1: frac(attr('x1'), 0, 'x'), y1: frac(attr('y1'), 0, 'y'), x2: frac(attr('x2'), 1, 'x'), y2: frac(attr('y2'), 0, 'y'), repeat };
  }
  const cx = frac(attr('cx'), 0.5, 'x'), cy = frac(attr('cy'), 0.5, 'y');
  const r = attr('r');
  const rr = r === undefined ? 0.5 : r.endsWith('%') ? parseFloat(r) / 100 : user && bbox ? parseFloat(r) / Math.max(1, bbox.w) : parseFloat(r);
  return { kind: 'fountain', type: 'radial', stops, x1: cx, y1: cy, x2: cx + rr, y2: cy, repeat };
}

function strokeOf(st: Record<string, string>, m: Mat): DOutline | null {
  let v = st.stroke;
  if (!v || v === 'none') return null;
  if (v === 'currentColor') v = st.color ?? 'black';
  const c = parseColorValue(v.replace(/^url\([^)]*\)\s*/, '')) ?? (v.startsWith('url(') ? { rgb: '#000000', a: 1 } : null);
  if (!c) return null;
  const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
  const w = len(st['stroke-width'] ?? '1', 0, 1);
  const dash = st['stroke-dasharray'] && st['stroke-dasharray'] !== 'none' ? st['stroke-dasharray'].split(/[\s,]+/).map(Number).filter((x) => x >= 0) : undefined;
  return {
    width: w * k,
    color: { rgb: c.rgb } as DColor,
    cap: (['butt', 'round', 'square'].includes(st['stroke-linecap']) ? st['stroke-linecap'] : 'butt') as DOutline['cap'],
    join: (st['stroke-linejoin'] === 'round' ? 'round' : st['stroke-linejoin'] === 'bevel' ? 'bevel' : 'miter') as DOutline['join'],
    miter: Number(st['stroke-miterlimit'] ?? 4),
    // Our dashes are in multiples of the line width.
    ...(dash && dash.length && w > 0 ? { dash: dash.map((x) => x / w) } : {}),
    // The width is given in page units already (the object keeps its matrix): do not scale it again.
    scale: false,
  };
}
