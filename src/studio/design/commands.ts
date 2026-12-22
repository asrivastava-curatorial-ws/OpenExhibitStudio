// What the Design workspace's menus, toolbars, dockers and keys do to the selection: arranging, grouping,
// combining, converting to curves, aligning and distributing, transforming (with copies), shaping, PowerClip,
// effects, text on a path, duplicating, styles and colours.

import { newId } from '../../shared/model';
import type { DColor, DClip, DEffect, DGroup, DObj, DPage, DPath, DText, DTable, DesignDoc, Mat, ObjStyle, DFill, DOutline } from '../../shared/design';
import { findObj, ownerOf, reid, walk, defaultOutline } from '../../shared/design';
import { shapeD, transformD, mul, inv, ap, rotate, scale, skew, translate } from '../../design/shapes';
import { glyphPath, glyphMatrix } from '../../design/text';
import { textLayout, pageBox, unionBoxes, localBox, type Box } from '../../design/render';
import { barcodeD } from '../../design/barcode';
import { effectObjects } from '../../design/effects';
import * as ops from '../../design/paperops';
import { change, sel, page, design, env, fonts, pageMatrix, layer, status, clipboard, defaults, pageId, clipEdit } from './state';
import { signal } from '@preact/signals';
import { textEdit, formatSelection, typeText } from './textedit';
import * as T from '../../design/textops';
import { toast } from '../../ui/kit';

const IDT: Mat = [1, 0, 0, 1, 0, 0];

// ---------------------------------------------------------------- geometry of objects

/** An object's outline as path data in its parent's coordinates (texts as glyph outlines). */
export function outlineD(o: DObj, p: DPage, d: DesignDoc): string {
  const e = { ...env(p), doc: d };
  const own = (): string => {
    const sd = shapeD(o);
    if (sd) return sd;
    if (o.type === 'text') {
      const lay = textLayout(o, e);
      return lay.glyphs.map((g) => transformD(glyphPath(fonts, g), glyphMatrix(g))).join('');
    }
    if (o.type === 'barcode') return barcodeD(o.format, o.value, o.w, o.h, o.ecc).d;
    if (o.type === 'image') return `M0 0H${o.w}V${o.h}H0Z`;
    if (o.type === 'group') return o.children.map((c) => outlineD(c, p, d)).join('');
    if (o.type === 'clip') return outlineD(o.container, p, d);
    if (o.type === 'effect') {
      const g = effectObjects(o);
      return [...g.behind, ...(g.hideSources ? [] : o.sources), ...g.front].map((c) => outlineD(c, p, d)).join('');
    }
    return '';
  };
  const local = own();
  return local ? transformD(local, o.tf) : '';
}

/** Page-coordinate outline (through the object's groups). */
export function pageOutline(p: DPage, d: DesignDoc, id: string): string {
  const f = findObj(p, id);
  if (!f) return '';
  const parent = f.parents.reduce<Mat>((m, par) => mul(m, par.tf), IDT);
  const own = outlineD(f.obj, p, d);
  return own ? transformD(own, parent) : '';
}

export function selectionBox(): Box | null {
  const p = page.value, d = design.value;
  if (!p || !d || !sel.value.length) return null;
  return unionBoxes(sel.value.map((id) => {
    const f = findObj(p, id);
    if (!f) return { x: NaN, y: NaN, w: 0, h: 0 };
    const parent = f.parents.reduce<Mat>((m, par) => mul(m, par.tf), IDT);
    return pageBox(f.obj, env(p), parent);
  }));
}

/** Moves an object by a page-space matrix (applied before its own, inside its parents). */
export function applyPageMatrix(p: DPage, o: DObj, m: Mat) {
  const f = findObj(p, o.id);
  const parent = (f?.parents ?? []).reduce<Mat>((acc, par) => mul(acc, par.tf), IDT);
  // parent · tf' = m · parent · tf  →  tf' = parent⁻¹ · m · parent · tf
  o.tf = mul(inv(parent), mul(m, mul(parent, o.tf)));
}

// ---------------------------------------------------------------- arranging

/** A field ({{page}}, {{pages}}, a merge column) typed at the caret while a text is edited; otherwise a new text
 *  at the foot of the page (on the master page it numbers every page). */
export function insertField(name: string, text = `{{${name}}}`) {
  if (textEdit.value) {
    typeText(text);
    return;
  }
  const p = page.value;
  if (!p) return;
  const t: DText = { id: newId('DO'), tf: [1, 0, 0, 1, p.w / 2, p.h - 28], type: 'text', mode: 'artistic', paras: [{ runs: [{ text, props: { size: 10 } }], props: { align: 'center' } }], fill: { kind: 'solid', color: { rgb: '#000000', cmyk: [0, 0, 0, 100] } }, outline: null, name: name === 'page' ? 'Page number' : 'Field' };
  change((_d, pp) => void (layer.value ? pp.layers.find((l) => l.id === layer.value!.id) ?? pp.layers[0] : pp.layers[0]).objects.push(t));
  sel.value = [t.id];
}

/** The Objects docker's drag and drop: the object goes just in front of (`above`) or behind the target, in the
 *  target's group or layer, or on top of a layer when there is no target. It keeps its place on the page. */
export function moveInTree(dragId: string, targetId: string | null, where: 'above' | 'below', layerId?: string) {
  if (dragId === targetId) return;
  change((_d, p) => {
    const from = ownerOf(p, dragId);
    if (!from) return;
    const parentOf = (id: string) => (findObj(p, id)?.parents ?? []).reduce<Mat>((acc, par) => mul(acc, par.tf), IDT);
    let list: DObj[], at: number, newParent: Mat;
    if (targetId) {
      const t = findObj(p, targetId);
      if (!t || t.parents.some((x) => x.id === dragId)) return;
      const to = ownerOf(p, targetId);
      if (!to) return;
      list = to.list;
      newParent = parentOf(targetId);
      at = to.index + (where === 'above' ? 1 : 0);
    } else {
      const l = p.layers.find((x) => x.id === layerId) ?? from.layer;
      list = l.objects;
      newParent = IDT;
      at = list.length;
    }
    const oldParent = parentOf(dragId);
    const [obj] = from.list.splice(from.index, 1);
    if (list === from.list && from.index < at) at--;
    obj.tf = mul(inv(newParent), mul(oldParent, obj.tf));
    list.splice(Math.max(0, Math.min(list.length, at)), 0, obj);
  });
}

/** Pages in a new order: the page goes to position `to` (0-based). */
export function movePage(id: string, to: number) {
  change((d) => {
    const i = d.pages.findIndex((x) => x.id === id);
    if (i < 0) return;
    const [pg] = d.pages.splice(i, 1);
    d.pages.splice(Math.max(0, Math.min(d.pages.length, to)), 0, pg);
  });
}

type Where = 'front' | 'back' | 'forward' | 'backward';
export function order(where: Where) {
  change((_d, p) => {
    for (const id of where === 'front' || where === 'backward' ? [...sel.value] : [...sel.value].reverse()) {
      const own = ownerOf(p, id);
      if (!own) continue;
      const [o] = own.list.splice(own.index, 1);
      const to = where === 'front' ? own.list.length : where === 'back' ? 0 : where === 'forward' ? Math.min(own.list.length, own.index + 1) : Math.max(0, own.index - 1);
      own.list.splice(to, 0, o);
    }
  });
}

/** Ctrl+G: the selected objects (of one list) into a group. */
export function group() {
  if (sel.value.length < 2) return;
  const g: DGroup = { id: newId('DO'), type: 'group', tf: [...IDT] as Mat, children: [], name: 'Group' };
  change((_d, p) => {
    const owners = sel.value.map((id) => ({ id, own: ownerOf(p, id) })).filter((x) => x.own);
    if (!owners.length) return;
    const list = owners[0].own!.list;
    const picked = owners.filter((x) => x.own!.list === list).sort((a, b) => a.own!.index - b.own!.index);
    const at = picked[picked.length - 1].own!.index;
    for (const x of [...picked].reverse()) {
      const i = list.findIndex((o) => o.id === x.id);
      g.children.unshift(list.splice(i, 1)[0]);
    }
    list.splice(Math.max(0, at - picked.length + 1), 0, g);
  });
  sel.value = [g.id];
}

/** Ctrl+U: groups (and PowerClips, effects) give back their objects. */
export function ungroup(all = false) {
  const out: string[] = [];
  change((_d, p) => {
    const run = (ids: string[]) => {
      for (const id of ids) {
        const own = ownerOf(p, id);
        const o = own?.list[own.index];
        if (!own || !o) continue;
        let kids: DObj[] = [];
        if (o.type === 'group') kids = o.children;
        else if (o.type === 'clip') kids = [o.container, ...o.contents];
        else if (o.type === 'effect') {
          const g = effectObjects(o);
          kids = [...g.behind, ...(g.hideSources ? [] : o.sources), ...g.front];
        } else {
          out.push(id);
          continue;
        }
        for (const k of kids) k.tf = mul(o.tf, k.tf);
        own.list.splice(own.index, 1, ...kids);
        if (all) run(kids.map((k) => k.id));
        else out.push(...kids.map((k) => k.id));
      }
    };
    run(sel.value);
  });
  sel.value = out;
}

/** The target of an operation: the object selected last (CorelDRAW's rule). */
const target = () => sel.value[sel.value.length - 1];

/** Ctrl+L: several shapes into one path with the target's look. */
export function combine() {
  if (sel.value.length < 2) return;
  const t = target();
  change((d, p) => {
    const tgt = findObj(p, t)?.obj;
    if (!tgt) return;
    const parts = sel.value.map((id) => pageOutline(p, d, id)).filter(Boolean);
    const res: DPath = { id: newId('DO'), type: 'path', tf: [...IDT] as Mat, d: parts.join(''), fill: tgt.fill ?? { kind: 'none' }, outline: tgt.outline ?? null, name: 'Curve' };
    replaceWith(p, sel.value, res);
    sel.value = [res.id];
  });
}

/** Removes objects and puts one in the place of the topmost. */
function replaceWith(p: DPage, ids: string[], o: DObj) {
  const owners = ids.map((id) => ownerOf(p, id)).filter(Boolean) as NonNullable<ReturnType<typeof ownerOf>>[];
  if (!owners.length) {
    layerOf(p).objects.push(o);
    return;
  }
  const top = owners.reduce((a, b) => (b.list === a.list && b.index > a.index ? b : a));
  const list = top.list;
  const topId = list[top.index].id;
  for (const id of ids) {
    const own = ownerOf(p, id);
    if (own && id !== topId) own.list.splice(own.index, 1);
  }
  const i = list.findIndex((x) => x.id === topId);
  // Results live on the page (identity of parents is not kept inside groups).
  list.splice(i, 1, o);
}

function layerOf(p: DPage) {
  return p.layers.find((l) => l.id === layer.value?.id) ?? p.layers[p.layers.length - 1];
}

/** Ctrl+K: each sub-path its own object. */
export function breakApart() {
  const made: string[] = [];
  change((d, p) => {
    for (const id of sel.value) {
      const own = ownerOf(p, id);
      const o = own?.list[own.index];
      if (!own || !o) continue;
      const dd = o.type === 'path' ? o.d : outlineD({ ...o, tf: [...IDT] as Mat }, p, d);
      const pieces = ops.breakApart(dd);
      if (pieces.length < 2) continue;
      const objs: DPath[] = pieces.map((piece, i) => ({ id: newId('DO'), type: 'path', tf: [...o.tf] as Mat, d: piece, fill: o.fill, outline: o.outline, name: `Curve ${i + 1}` }));
      own.list.splice(own.index, 1, ...objs);
      made.push(...objs.map((x) => x.id));
    }
  });
  if (made.length) sel.value = made;
}

/** Ctrl+Q: shapes, texts and the like become curves (paths) that keep their look. */
export function toCurves() {
  const made: string[] = [];
  change((d, p) => {
    for (const id of sel.value) {
      const own = ownerOf(p, id);
      const o = own?.list[own.index];
      if (!own || !o || o.type === 'path' || o.type === 'group' || o.type === 'image') {
        if (o) made.push(o.id);
        continue;
      }
      const local = outlineD({ ...o, tf: [...IDT] as Mat }, p, d);
      if (!local) continue;
      const fill: DFill | undefined = o.type === 'text' && (!o.fill || o.fill.kind === 'none') ? { kind: 'solid', color: { rgb: '#000000' } } : o.fill;
      const res: DPath = { id: newId('DO'), type: 'path', tf: o.tf, d: local, fill, outline: o.outline ?? null, transparency: o.transparency, shadow: o.shadow, name: 'Curve' };
      own.list.splice(own.index, 1, res);
      made.push(res.id);
    }
  });
  sel.value = made;
}

export function remove() {
  change((_d, p) => {
    for (const id of sel.value) {
      const own = ownerOf(p, id);
      if (own) own.list.splice(own.index, 1);
    }
  });
  sel.value = [];
}

/** Ctrl+D: copies moved by an offset; '+' copies in place. */
export function duplicate(dx = 18, dy = 18) {
  const made: string[] = [];
  change((_d, p) => {
    for (const id of sel.value) {
      const own = ownerOf(p, id);
      const o = own?.list[own.index];
      if (!own || !o) continue;
      const c = reid(o);
      c.tf = mul(translate(dx, dy), c.tf);
      own.list.splice(own.index + 1, 0, c);
      made.push(c.id);
    }
  });
  sel.value = made;
}

export function copy() {
  clipboard.value = structuredClone(sel.value.map((id) => findObj(page.value!, id)?.obj).filter(Boolean) as DObj[]);
}
export function cut() {
  copy();
  remove();
}
export function paste() {
  const list = clipboard.value.map((o) => reid(o));
  if (!list.length) return;
  change((_d, p) => layerOf(p).objects.push(...list));
  sel.value = list.map((o) => o.id);
}

export function lock(on: boolean) {
  change((_d, p) => {
    for (const id of sel.value) {
      const f = findObj(p, id);
      if (f) f.obj.locked = on;
    }
  });
  if (on) sel.value = [];
}

// ---------------------------------------------------------------- align and distribute

export type AlignTo = 'target' | 'selection' | 'page' | 'pageEdge';
export function align(how: 'left' | 'right' | 'top' | 'bottom' | 'hcenter' | 'vcenter', to: AlignTo = 'target') {
  const p = page.value, d = design.value;
  if (!p || !d || !sel.value.length) return;
  const e = env(p);
  const boxOf = (id: string) => {
    const f = findObj(p, id)!;
    return pageBox(f.obj, e, f.parents.reduce<Mat>((m, par) => mul(m, par.tf), IDT));
  };
  const ref: Box = to === 'page' || to === 'pageEdge' || sel.value.length === 1 ? { x: 0, y: 0, w: p.w, h: p.h } : to === 'selection' ? selectionBox()! : boxOf(target());
  const moving = sel.value.length === 1 || to === 'page' || to === 'pageEdge' || to === 'selection' ? sel.value : sel.value.slice(0, -1);
  change((_d, pp) => {
    for (const id of moving) {
      const f = findObj(pp, id);
      if (!f) continue;
      const b = boxOf(id);
      let dx = 0, dy = 0;
      if (how === 'left') dx = ref.x - b.x;
      else if (how === 'right') dx = ref.x + ref.w - (b.x + b.w);
      else if (how === 'hcenter') dx = ref.x + ref.w / 2 - (b.x + b.w / 2);
      else if (how === 'top') dy = ref.y - b.y;
      else if (how === 'bottom') dy = ref.y + ref.h - (b.y + b.h);
      else dy = ref.y + ref.h / 2 - (b.y + b.h / 2);
      applyPageMatrix(pp, f.obj, translate(dx, dy));
    }
  });
}

export function centreOnPage() {
  align('hcenter', 'page');
  align('vcenter', 'page');
}

export function distribute(how: 'left' | 'hcenter' | 'right' | 'hspace' | 'top' | 'vcenter' | 'bottom' | 'vspace', within: 'selection' | 'page' = 'selection') {
  const p = page.value;
  if (!p || sel.value.length < 2) return;
  const e = env(p);
  const items = sel.value.map((id) => {
    const f = findObj(p, id)!;
    return { id, b: pageBox(f.obj, e, f.parents.reduce<Mat>((m, par) => mul(m, par.tf), IDT)) };
  });
  const horiz = ['left', 'hcenter', 'right', 'hspace'].includes(how);
  const key = (b: Box) => (horiz ? (how === 'left' ? b.x : how === 'right' ? b.x + b.w : b.x + b.w / 2) : how === 'top' ? b.y : how === 'bottom' ? b.y + b.h : b.y + b.h / 2);
  items.sort((a, b) => key(a.b) - key(b.b));
  const ext = within === 'page' ? { x: 0, y: 0, w: p.w, h: p.h } : selectionBox()!;
  const moves = new Map<string, [number, number]>();
  if (how === 'hspace' || how === 'vspace') {
    const total = items.reduce((s, it) => s + (horiz ? it.b.w : it.b.h), 0);
    const gap = ((horiz ? ext.w : ext.h) - total) / (items.length - 1);
    let at = horiz ? ext.x : ext.y;
    for (const it of items) {
      moves.set(it.id, horiz ? [at - it.b.x, 0] : [0, at - it.b.y]);
      at += (horiz ? it.b.w : it.b.h) + gap;
    }
  } else {
    const first = within === 'page' ? (horiz ? ext.x : ext.y) : key(items[0].b), last = within === 'page' ? (horiz ? ext.x + ext.w : ext.y + ext.h) : key(items[items.length - 1].b);
    items.forEach((it, i) => {
      const want = first + ((last - first) * i) / (items.length - 1);
      moves.set(it.id, horiz ? [want - key(it.b), 0] : [0, want - key(it.b)]);
    });
  }
  change((_d, pp) => {
    for (const [id, [dx, dy]] of moves) {
      const f = findObj(pp, id);
      if (f) applyPageMatrix(pp, f.obj, translate(dx, dy));
    }
  });
}

// ---------------------------------------------------------------- transformations

/** A page-space matrix applied to the selection, or to copies of it (`copies` > 0). */
export function transform(m: Mat | ((b: Box) => Mat), copies = 0) {
  const b = selectionBox();
  if (!b) return;
  const mat = typeof m === 'function' ? m(b) : m;
  if (copies <= 0) {
    change((_d, p) => {
      for (const id of sel.value) {
        const f = findObj(p, id);
        if (f && !f.obj.locked) applyPageMatrix(p, f.obj, mat);
      }
    });
    return;
  }
  const made: string[] = [];
  change((_d, p) => {
    for (const id of sel.value) {
      const own = ownerOf(p, id);
      const o = own?.list[own.index];
      if (!own || !o) continue;
      let prev = o;
      for (let k = 1; k <= copies; k++) {
        const c = reid(prev);
        applyPageMatrix(p, c, mat);
        own.list.splice(own.list.indexOf(prev) + 1, 0, c);
        made.push(c.id);
        prev = c;
      }
    }
  });
  sel.value = made.length ? made : sel.value;
}

/** The point of a box that an anchor (tl, t, tr, l, c, r, bl, b, br) names. */
export function anchorOf(b: Box, a: string): [number, number] {
  const x = a.includes('l') ? b.x : a.includes('r') ? b.x + b.w : b.x + b.w / 2;
  const y = a.startsWith('t') ? b.y : a.startsWith('b') ? b.y + b.h : b.y + b.h / 2;
  return [x, y];
}

export const moveBy = (dx: number, dy: number, copies = 0) => transform(translate(dx, dy), copies);
export const rotateBy = (deg: number, anchor = 'c', copies = 0) => transform((b) => rotate(deg, ...anchorOf(b, anchor)), copies);
export const scaleBy = (sx: number, sy: number, anchor = 'c', copies = 0) => transform((b) => scale(sx, sy, ...anchorOf(b, anchor)), copies);
export const skewBy = (ax: number, ay: number, anchor = 'c', copies = 0) => transform((b) => skew(ax, ay, ...anchorOf(b, anchor)), copies);
export const mirror = (h: boolean) => scaleBy(h ? -1 : 1, h ? 1 : -1);
export function sizeTo(w: number | null, h: number | null, anchor = 'tl', keep = false) {
  const b = selectionBox();
  if (!b || !b.w || !b.h) return;
  let sx = w ? w / b.w : 1, sy = h ? h / b.h : 1;
  if (keep) {
    if (w && !h) sy = sx;
    if (h && !w) sx = sy;
  }
  scaleBy(sx, sy, anchor);
}
export function positionTo(x: number | null, y: number | null, anchor = 'tl') {
  const b = selectionBox();
  if (!b) return;
  const [ax, ay] = anchorOf(b, anchor);
  moveBy(x === null ? 0 : x - ax, y === null ? 0 : y - ay);
}

// ---------------------------------------------------------------- shaping

export type ShapeOp = 'weld' | 'trim' | 'intersect' | 'simplify' | 'frontMinusBack' | 'backMinusFront' | 'boundary';

/** The Shaping docker's operations; sources are the selection but the target (selected last). */
export function shaping(op: ShapeOp, keep: { source?: boolean; target?: boolean } = {}) {
  const p = page.value, d = design.value;
  if (!p || !d || sel.value.length < 2) {
    status.value = 'Select two or more objects (the last one is the target)';
    return;
  }
  // Back to front, as they lie on the page.
  const all = [...walk(p.layers.flatMap((l) => l.objects))].map((w) => w.obj.id);
  const ids = [...sel.value].sort((a, b) => all.indexOf(a) - all.indexOf(b));
  const tgt = target();
  const sources = ids.filter((id) => id !== tgt);
  const made: string[] = [];
  change((dd, pp) => {
    const D = (id: string) => pageOutline(pp, dd, id);
    const look = (id: string) => {
      const o = findObj(pp, id)?.obj;
      return { fill: o?.fill ?? ({ kind: 'none' } as DFill), outline: o?.outline ?? null };
    };
    const put = (d0: string, lookId: string, replace: string[]) => {
      if (!d0) return;
      const res: DPath = { id: newId('DO'), type: 'path', tf: [...IDT] as Mat, d: d0, ...look(lookId), name: 'Curve' };
      replaceWith(pp, replace, res);
      made.push(res.id);
    };
    const drop = (list: string[]) => list.filter((id) => (id === tgt ? !keep.target : !keep.source));
    switch (op) {
      case 'weld': put(ops.weld(ids.map(D)), tgt, drop(ids)); break;
      case 'trim': put(ops.trim(D(tgt), sources.map(D)), tgt, drop([tgt])); break;
      case 'intersect': {
        const res = ops.intersect(ids.map(D));
        const o: DPath = { id: newId('DO'), type: 'path', tf: [...IDT] as Mat, d: res, ...look(tgt), name: 'Intersection' };
        if (res) {
          const own = ownerOf(pp, tgt);
          own?.list.splice(own.index + 1, 0, o);
          made.push(o.id);
        }
        break;
      }
      case 'simplify': {
        const res = ops.simplify(ids.map(D));
        ids.forEach((id, i) => {
          const own = ownerOf(pp, id);
          if (!own) return;
          const o: DPath = { id: newId('DO'), type: 'path', tf: [...IDT] as Mat, d: res[i], ...look(id), name: 'Curve' };
          own.list.splice(own.index, 1, o);
          made.push(o.id);
        });
        break;
      }
      case 'frontMinusBack': put(ops.frontMinusBack(D(ids[ids.length - 1]), ids.slice(0, -1).map(D)), ids[ids.length - 1], ids); break;
      case 'backMinusFront': put(ops.backMinusFront(D(ids[0]), ids.slice(1).map(D)), ids[0], ids); break;
      case 'boundary': {
        const res = ops.boundary(ids.map(D));
        const o: DPath = { id: newId('DO'), type: 'path', tf: [...IDT] as Mat, d: res, fill: { kind: 'none' }, outline: defaultOutline(), name: 'Boundary' };
        const own = ownerOf(pp, ids[ids.length - 1]);
        own?.list.splice(own.index + 1, 0, o);
        made.push(o.id);
        break;
      }
    }
  });
  sel.value = made;
}

/** Contour as separate objects (Convert outline to object, Ctrl+Shift+Q). */
export function outlineToObject() {
  const made: string[] = [];
  change((d, p) => {
    for (const id of sel.value) {
      const own = ownerOf(p, id);
      const o = own?.list[own.index];
      if (!own || !o?.outline || o.outline.width <= 0) continue;
      const det = Math.sqrt(Math.abs(o.tf[0] * o.tf[3] - o.tf[1] * o.tf[2])) || 1;
      const width = o.outline.scale ? o.outline.width * det : o.outline.width;
      const dd = ops.strokeOutline(pageOutline(p, d, id), width, o.outline.join, o.outline.cap, o.outline.miter ?? 4);
      const res: DPath = { id: newId('DO'), type: 'path', tf: [...IDT] as Mat, d: dd, fill: { kind: 'solid', color: o.outline.color }, outline: null, name: 'Outline' };
      own.list.splice(own.index + 1, 0, res);
      o.outline = null;
      made.push(res.id);
    }
  });
  if (made.length) sel.value = made;
}

// ---------------------------------------------------------------- PowerClip

/** Puts the selection inside the target (selected last) as its PowerClip contents. */
export function powerClip() {
  if (sel.value.length < 2) return;
  const tgt = target();
  let id = '';
  change((_d, p) => {
    const own = ownerOf(p, tgt);
    const container = own?.list[own.index];
    if (!own || !container) return;
    const contents: DObj[] = [];
    for (const sid of sel.value.slice(0, -1)) {
      const o = ownerOf(p, sid);
      if (o) contents.push(...o.list.splice(o.index, 1));
    }
    const ci = own.list.findIndex((x) => x.id === container.id);
    const clip: DClip = { id: newId('DO'), type: 'clip', tf: [...IDT] as Mat, container, contents, name: 'PowerClip' };
    own.list.splice(ci, 1, clip);
    id = clip.id;
  });
  if (id) sel.value = [id];
}

// ---------------------------------------------------------------- symbols

/** Every instance of a symbol in the design (pages and master pages). */
function instancesOf(d: DesignDoc, symbolId: string): DGroup[] {
  const out: DGroup[] = [];
  for (const pg of [...d.pages, ...d.masters]) for (const l of pg.layers) for (const w of walk(l.objects)) if (w.obj.type === 'group' && w.obj.symbol === symbolId) out.push(w.obj);
  return out;
}

/** The selection becomes a new symbol, and stays on the page as its first instance. */
export function makeSymbol(name: string) {
  const p = page.value;
  if (!p || !sel.value.length) return;
  const own0 = ownerOf(p, sel.value[0]);
  if (!own0) return;
  const symId = newId('SY');
  let made = '';
  change((d, pg) => {
    const list = ownerOf(pg, sel.value[0])!.list;
    const picked = sel.value.map((id) => ({ id, own: ownerOf(pg, id) })).filter((x) => x.own && x.own.list === list).sort((a, b) => a.own!.index - b.own!.index);
    if (!picked.length) return;
    const at = picked[picked.length - 1].own!.index - (picked.length - 1);
    const kids = picked.map((x) => list.splice(list.findIndex((o) => o.id === x.id), 1)[0]);
    const e = env(pg);
    const b = unionBoxes(kids.map((k) => pageBox(k, e)));
    for (const k of kids) k.tf = mul(translate(-b.x, -b.y), k.tf);
    d.symbols ??= [];
    d.symbols.push({ id: symId, name: name || `Symbol ${d.symbols.length + 1}`, objects: structuredClone(kids) });
    const g: DGroup = { id: newId('DO'), type: 'group', tf: [1, 0, 0, 1, b.x, b.y], children: kids, symbol: symId, name: name || undefined };
    list.splice(Math.max(0, at), 0, g);
    made = g.id;
  });
  if (made) sel.value = [made];
}

/** A new instance of a symbol, in the middle of the page (or at a point). */
export function insertSymbol(symbolId: string, at?: [number, number]) {
  const d = design.value, p = page.value;
  const sym = d?.symbols?.find((x) => x.id === symbolId);
  if (!sym || !p) return;
  const kids = sym.objects.map((o) => reid(o));
  const b = unionBoxes(kids.map((k) => pageBox(k, env(p))));
  const [x, y] = at ?? [p.w / 2 - (b.x + b.w / 2), p.h / 2 - (b.y + b.h / 2)];
  const g: DGroup = { id: newId('DO'), type: 'group', tf: [1, 0, 0, 1, x, y], children: kids, symbol: symbolId };
  change((_d, pg) => void (layer.value ? pg.layers.find((l) => l.id === layer.value!.id) ?? pg.layers[0] : pg.layers[0]).objects.push(g));
  sel.value = [g.id];
}

/** The selected instance, as it is now, becomes its symbol: every other instance follows. */
export function updateSymbolFrom(id = sel.value[0]) {
  const p = page.value;
  const f = p && id ? findObj(p, id) : null;
  if (!f || f.obj.type !== 'group' || !f.obj.symbol) return;
  const symId = f.obj.symbol;
  let n = 0;
  change((d, pg) => {
    const inst = findObj(pg, id)?.obj as DGroup | undefined;
    const sym = d.symbols?.find((x) => x.id === symId);
    if (!inst || !sym) return;
    sym.objects = structuredClone(inst.children);
    for (const g of instancesOf(d, symId)) {
      if (g.id === inst.id) continue;
      g.children = sym.objects.map((o) => reid(o));
      n++;
    }
  });
  status.value = n ? `The symbol and its ${n} other instance${n > 1 ? 's' : ''} changed` : 'The symbol changed';
}

/** Instances become ordinary groups (the symbol stays in the library). */
export function breakSymbolLink(ids = sel.value) {
  change((_d, p) => {
    for (const id of ids) {
      const f = findObj(p, id);
      if (f && f.obj.type === 'group' && f.obj.symbol) delete f.obj.symbol;
    }
  });
}

export function renameSymbol(symbolId: string, name: string) {
  change((d) => {
    const sym = d.symbols?.find((x) => x.id === symbolId);
    if (sym && name) sym.name = name;
  });
}

/** Out of the library; its instances stay as ordinary groups. */
export function deleteSymbol(symbolId: string) {
  change((d) => {
    d.symbols = (d.symbols ?? []).filter((x) => x.id !== symbolId);
    for (const g of instancesOf(d, symbolId)) delete g.symbol;
  });
}

/** Copies of another design's symbols (of this exhibit) into this design's library. */
export function copySymbolsFrom(other: DesignDoc) {
  change((d) => {
    d.symbols ??= [];
    for (const sym of other.symbols ?? []) d.symbols.push({ id: newId('SY'), name: d.symbols.some((x) => x.name === sym.name) ? `${sym.name} (${other.name})` : sym.name, objects: sym.objects.map((o) => reid(o)) });
  });
}

export const symbolUses = (d: DesignDoc, symbolId: string) => instancesOf(d, symbolId).length;

/** Edit a PowerClip's contents in place: they show whole and can be picked, moved and changed; Finish (or Esc with
 *  nothing selected) closes it again. */
export function editPowerClip(id = sel.value[0]) {
  const p = page.value;
  const f = p && id ? findObj(p, id) : null;
  if (!f || f.obj.type !== 'clip') return;
  clipEdit.value = f.obj.id;
  sel.value = [];
  status.value = 'Editing the PowerClip: pick, move and change its contents; Finish when done';
}

export function finishPowerClip() {
  const id = clipEdit.value;
  if (!id) return;
  clipEdit.value = null;
  sel.value = page.value && findObj(page.value, id) ? [id] : [];
  status.value = '';
}

export function extractContents() {
  const made: string[] = [];
  change((_d, p) => {
    for (const sid of sel.value) {
      const own = ownerOf(p, sid);
      const o = own?.list[own.index];
      if (!own || o?.type !== 'clip') continue;
      for (const k of o.contents) k.tf = mul(o.tf, k.tf);
      o.container.tf = mul(o.tf, o.container.tf);
      own.list.splice(own.index, 1, o.container, ...o.contents);
      made.push(o.container.id, ...o.contents.map((k) => k.id));
    }
  });
  sel.value = made;
}

// ---------------------------------------------------------------- effects

export function makeEffect(effect: DEffect['effect']) {
  const ids = effect.kind === 'blend' ? sel.value.slice(0, 2) : sel.value;
  if (!ids.length || (effect.kind === 'blend' && ids.length < 2)) {
    status.value = effect.kind === 'blend' ? 'Select two objects to blend' : 'Select an object first';
    return;
  }
  let id = '';
  change((_d, p) => {
    const owners = ids.map((x) => ownerOf(p, x)).filter(Boolean) as NonNullable<ReturnType<typeof ownerOf>>[];
    if (!owners.length) return;
    const list = owners[0].list;
    const sources: DObj[] = [];
    let at = list.length;
    for (const sid of ids) {
      const o = ownerOf(p, sid);
      if (!o || o.list !== list) continue;
      at = Math.min(at, o.index);
      sources.push(...o.list.splice(o.index, 1));
    }
    const fx: DEffect = { id: newId('DO'), type: 'effect', tf: [...IDT] as Mat, effect, sources, name: effect.kind[0].toUpperCase() + effect.kind.slice(1) };
    list.splice(at, 0, fx);
    id = fx.id;
  });
  if (id) sel.value = [id];
}

// ---------------------------------------------------------------- text

/** Fit text to path: the selected text runs along the selected curve. */
export function fitToPath() {
  const p = page.value;
  if (!p) return;
  const objs = sel.value.map((id) => findObj(p, id)?.obj).filter(Boolean) as DObj[];
  const t = objs.find((o) => o.type === 'text') as DText | undefined;
  const path = objs.find((o) => o.type !== 'text' && shapeD(o));
  if (!t || !path) {
    toast('Select a text and a curve or shape', 'warn');
    return;
  }
  change((_d, pp) => {
    const f = findObj(pp, t.id);
    if (f && f.obj.type === 'text') {
      f.obj.onPath = { path: path.id, offset: 0, side: 'left', distance: 0 };
      f.obj.mode = 'artistic';
    }
  });
}

export function straightenText() {
  changeTexts((t) => delete t.onPath);
}

export function changeTexts(fn: (t: DText) => void) {
  change((_d, p) => {
    for (const id of sel.value) {
      const f = findObj(p, id);
      if (f?.obj.type === 'text') fn(f.obj);
    }
  });
}

// ---------------------------------------------------------------- looks

export function setFill(fill: DFill) {
  change((_d, p) => {
    for (const id of sel.value) {
      const f = findObj(p, id);
      if (f) f.obj.fill = structuredClone(fill);
    }
  });
}

export function setOutline(patch: Partial<DOutline> | null) {
  change((_d, p) => {
    for (const id of sel.value) {
      const f = findObj(p, id);
      if (!f) continue;
      f.obj.outline = patch === null ? null : { ...(f.obj.outline ?? defaultOutline()), ...structuredClone(patch) };
    }
  });
}

/** The on-screen palette: left click fills, right click outlines; "none" removes. While text is edited the
 *  colour goes to the selected characters; with nothing selected it becomes the look of new objects. */
export function paletteColor(c: DColor | null, outline: boolean) {
  if (textEdit.value) {
    if (c) formatSelection(outline ? { outline: { ...defaultOutline(), color: c, width: 0.5 } } : { color: c });
    else if (outline) formatSelection({ outline: null });
    return;
  }
  if (!sel.value.length) {
    const df = defaults.value;
    defaults.value = outline ? { ...df, outline: c ? { ...(df.outline ?? defaultOutline()), color: c } : null } : { ...df, fill: c ? { kind: 'solid', color: c } : { kind: 'none' } };
    toast(`New objects will have ${outline ? 'this outline' : 'this fill'}`, 'info');
    return;
  }
  if (outline) setOutline(c ? { color: c } : null);
  else setFill(c ? { kind: 'solid', color: c } : { kind: 'none' });
}

export const paletteRev = signal(0);
export const paletteChanged = () => paletteRev.value++;

/** Colours used in the document (fills and outlines), most used first. */
export function documentColours(): DColor[] {
  const d = design.value;
  if (!d) return [];
  const count = new Map<string, { c: DColor; n: number }>();
  const add = (c?: DColor) => {
    if (!c) return;
    const k = JSON.stringify([c.rgb, c.cmyk, c.spot, c.tint]);
    const e = count.get(k);
    if (e) e.n++;
    else count.set(k, { c, n: 1 });
  };
  for (const pg of [...d.pages, ...d.masters]) for (const l of pg.layers) for (const w of walk(l.objects)) {
    const o = w.obj;
    if (o.fill?.kind === 'solid') add(o.fill.color);
    if (o.fill?.kind === 'fountain') o.fill.stops.forEach((st) => add(st.color));
    add(o.outline?.color);
  }
  return [...count.values()].sort((a, b) => b.n - a.n).slice(0, 48).map((e) => e.c);
}

// ---------------------------------------------------------------- pages, layers, tables, effects

export function addPage(after = true) {
  let id = '';
  change((d, p) => {
    const np = { id: newId('DP'), name: `Page ${d.pages.length + 1}`, w: p.w, h: p.h, master: p.master ?? null, layers: p.layers.map((l) => ({ ...l, id: newId('DL'), objects: [] })) };
    const i = d.pages.findIndex((x) => x.id === p.id);
    d.pages.splice(after ? i + 1 : Math.max(0, i), 0, np);
    id = np.id;
  });
  if (id) pageIdSet(id);
}

export function deletePage() {
  const d = design.value, p = page.value;
  if (!d || !p || d.pages.length < 2) return toast('A design keeps at least one page', 'warn');
  const i = d.pages.findIndex((x) => x.id === p.id);
  change((dd) => void (dd.pages = dd.pages.filter((x) => x.id !== p.id)));
  pageIdSet(d.pages[Math.max(0, i - 1)]?.id ?? '');
}

export function duplicatePage() {
  let id = '';
  change((d, p) => {
    const np = structuredClone(p);
    np.id = newId('DP');
    np.name = `${p.name} copy`;
    for (const l of np.layers) {
      l.id = newId('DL');
      l.objects = l.objects.map((o) => reid(o));
    }
    d.pages.splice(d.pages.findIndex((x) => x.id === p.id) + 1, 0, np);
    id = np.id;
  });
  if (id) pageIdSet(id);
}

export function moveToLayer(layerId: string) {
  change((_d, p) => {
    const to = p.layers.find((l) => l.id === layerId);
    if (!to) return;
    for (const id of sel.value) {
      const own = ownerOf(p, id);
      if (!own || own.layer === to) continue;
      const [o] = own.list.splice(own.index, 1);
      to.objects.push(o);
    }
  });
}

export function tableResize(t: DTable, rows: number, cols: number) {
  rows = Math.max(1, rows);
  cols = Math.max(1, cols);
  const W = t.cols.reduce((a, b) => a + b, 0), H = t.rows.reduce((a, b) => a + b, 0);
  while (t.cols.length < cols) t.cols.push(t.cols[t.cols.length - 1] ?? W / cols);
  t.cols.length = cols;
  while (t.rows.length < rows) t.rows.push(t.rows[t.rows.length - 1] ?? H / rows);
  t.rows.length = rows;
  const like = t.cells[0]?.[0]?.paras[0]?.runs[0]?.props ?? { size: 10 };
  t.cells = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => t.cells[r]?.[c] ?? { paras: [{ runs: [{ text: '', props: like }] }] }));
}

export function tableEven(t: DTable) {
  const W = t.cols.reduce((a, b) => a + b, 0), H = t.rows.reduce((a, b) => a + b, 0);
  t.cols = t.cols.map(() => W / t.cols.length);
  t.rows = t.rows.map(() => H / t.rows.length);
}

export function clearEffect() {
  const made: string[] = [];
  change((_d, p) => {
    for (const id of sel.value) {
      const own = ownerOf(p, id);
      const o = own?.list[own.index];
      if (!own || o?.type !== 'effect') continue;
      for (const k of o.sources) k.tf = mul(o.tf, k.tf);
      own.list.splice(own.index, 1, ...o.sources);
      made.push(...o.sources.map((k) => k.id));
    }
  });
  if (made.length) sel.value = made;
}

/** Back to the object's unturned, unskewed, unscaled self (it keeps its place). */
export function clearTransforms() {
  change((_d, p) => {
    for (const id of sel.value) {
      const f = findObj(p, id);
      if (f) f.obj.tf = [1, 0, 0, 1, f.obj.tf[4], f.obj.tf[5]];
    }
  });
}

export const transformTab = signal<'pos' | 'rot' | 'scale' | 'size' | 'skew'>('pos');

export function applyCharStyle(id: string) {
  const st = textEdit.value;
  if (!st) return;
  change((_d, p) => {
    const f = findObj(p, st.id);
    if (f?.obj.type === 'text') T.format(f.obj.paras, st.caret, st.anchor, {}, id);
  });
}

/** Text converted between artistic and paragraph (Ctrl+F8). */
export function convertText() {
  const e = env(page.value!);
  change((_d, p) => {
    for (const id of sel.value) {
      const f = findObj(p, id);
      if (f?.obj.type !== 'text') continue;
      const t = f.obj;
      if (t.mode === 'artistic') {
        const b = localBoxOf(t, e);
        t.mode = 'paragraph';
        t.w = Math.max(20, b.w + 4);
        t.h = Math.max(20, b.h + 4);
        t.tf = mul(t.tf, translate(b.x, b.y));
        delete t.onPath;
      } else {
        t.mode = 'artistic';
        delete t.next;
      }
    }
  });
}

/** Paragraph text: the font gets smaller (or larger) until the text just fills its frame. */
export function fitTextToFrame() {
  const p0 = page.value;
  if (!p0) return;
  for (const id of sel.value) {
    const f = findObj(p0, id);
    if (f?.obj.type !== 'text' || f.obj.mode !== 'paragraph') continue;
    const base = f.obj;
    let lo = 0.1, hi = 10;
    const fits = (k: number) => {
      const t = structuredClone(base);
      for (const q of t.paras) for (const r of q.runs) r.props = { ...r.props, size: (r.props?.size ?? 24) * k };
      return !textLayout(t, { ...env(p0) }).overflow;
    };
    for (let i = 0; i < 18; i++) {
      const m = (lo + hi) / 2;
      if (fits(m)) lo = m;
      else hi = m;
    }
    const k = lo;
    change((_d, p) => {
      const g = findObj(p, id);
      if (g?.obj.type === 'text') for (const q of g.obj.paras) for (const r of q.runs) r.props = { ...r.props, size: Math.round((r.props?.size ?? 24) * k * 10) / 10 };
    });
  }
}

/** Connects the selected paragraph frames in the order they were selected. */
export function linkFrames() {
  const ids = sel.value;
  change((_d, p) => {
    const frames = ids.map((id) => findObj(p, id)?.obj).filter((o): o is DText => o?.type === 'text' && o.mode === 'paragraph');
    for (let i = 0; i + 1 < frames.length; i++) {
      frames[i].next = frames[i + 1].id;
      frames[i + 1].paras = frames[i + 1].paras.length ? frames[i + 1].paras : [{ runs: [{ text: '' }] }];
    }
  });
}
export function unlinkFrames() {
  changeTexts((t) => void delete t.next);
}

/** Step and repeat: copies placed at even steps. */
export function stepRepeat(n: number, dx: number, dy: number) {
  if (n > 0) moveBy(dx, dy, n);
}

function localBoxOf(t: DText, e: ReturnType<typeof env>) {
  return localBox(t, e);
}

export function newObjectStyle(name: string) {
  const o = sel.value.length ? findObj(page.value!, sel.value[0])?.obj : null;
  if (!o) return;
  const st: ObjStyle = { id: newId('OS'), name, fill: o.fill, outline: o.outline ?? null, shadow: o.shadow ?? null, transparency: o.transparency ?? null };
  change((d) => d.objStyles.push(structuredClone(st)));
  applyObjectStyle(st.id);
}

export function applyObjectStyle(id: string) {
  change((_d, p) => {
    for (const sid of sel.value) {
      const f = findObj(p, sid);
      if (!f) continue;
      f.obj.style = id;
      // The style decides the look: the object's own settings give way.
      delete f.obj.fill;
      delete f.obj.outline;
    }
  });
}

/** Copies the look of one object to the selection (the attributes eyedropper). */
export function copyLook(from: DObj, what: { fill?: boolean; outline?: boolean; text?: boolean; effects?: boolean } = { fill: true, outline: true }) {
  change((_d, p) => {
    for (const id of sel.value) {
      const f = findObj(p, id);
      if (!f) continue;
      if (what.fill) f.obj.fill = structuredClone(from.fill);
      if (what.outline) f.obj.outline = structuredClone(from.outline ?? null);
      if (what.effects) {
        f.obj.shadow = structuredClone(from.shadow ?? null);
        f.obj.transparency = structuredClone(from.transparency ?? null);
      }
      if (what.text && from.type === 'text' && f.obj.type === 'text') {
        const props = from.paras[0]?.runs[0]?.props;
        for (const para of f.obj.paras) for (const r of para.runs) r.props = { ...r.props, ...structuredClone(props) };
      }
    }
  });
}

export { pageMatrix, ap };

function pageIdSet(id: string) {
  pageId.value = id;
  sel.value = [];
}
