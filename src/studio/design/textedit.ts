// Editing text on the drawing: a caret and a selection drawn over the laid-out glyphs, typing through a
// hidden text box (so input methods for Indian scripts work), arrow keys by character, word and line,
// formatting the selection, linked frames (the text belongs to the first frame of the chain).

import { signal } from '@preact/signals';
import type { CharProps, DPage, DText, Mat, Paragraph } from '../../shared/design';
import { findObj } from '../../shared/design';
import { textLayout } from '../../design/render';
import type { Line, TextLayout } from '../../design/text';
import * as T from '../../design/textops';
import type { Pos } from '../../design/textops';
import { ap, inv, mul } from '../../design/shapes';
import { change, page, env, sel, pageMatrix, design, rev } from './state';

export interface TextEditState { id: string; caret: Pos; anchor: Pos; /** Look for the next typed characters (Ctrl+B with nothing selected). */ pending?: CharProps | null }
export const textEdit = signal<TextEditState | null>(null);
/** Wanted x of the caret while moving up and down lines. */
let goalX: number | null = null;

/** The first frame of a chain: it holds the text. */
export function headOf(p: DPage, t: DText): DText {
  const all = p.layers.flatMap((l) => l.objects);
  let cur = t;
  for (let i = 0; i < 100; i++) {
    const prev = all.find((o) => o.type === 'text' && o.next === cur.id) as DText | undefined;
    if (!prev) return cur;
    cur = prev;
  }
  return cur;
}

/** The frames of a chain from its head. */
export function chainOf(p: DPage, head: DText): DText[] {
  const all = p.layers.flatMap((l) => l.objects);
  const out = [head];
  let cur: DText = head;
  for (let i = 0; i < 100 && cur.next; i++) {
    const nx = all.find((o) => o.id === cur.next && o.type === 'text') as DText | undefined;
    if (!nx || out.includes(nx)) break;
    out.push(nx);
    cur = nx;
  }
  return out;
}

export function editingObject(): { head: DText; frames: { t: DText; lay: TextLayout; m: Mat }[] } | null {
  const st = textEdit.value, p = page.value;
  if (!st || !p || !design.value) return null;
  const f = findObj(p, st.id);
  if (!f || f.obj.type !== 'text') return null;
  const head = headOf(p, f.obj);
  const e = env(p);
  return { head, frames: chainOf(p, head).map((t) => ({ t, lay: textLayout(t, e), m: pageMatrix(p, t.id) })) };
}

export function startEditing(id: string, at?: [number, number], select = false) {
  const p = page.value;
  const f = p && findObj(p, id);
  if (!p || !f || f.obj.type !== 'text') return;
  const head = headOf(p, f.obj);
  textEdit.value = { id: head.id, caret: [0, 0], anchor: [0, 0] };
  const pos = at ? posAt(at[0], at[1]) : T.endPos(head.paras);
  textEdit.value = { id: head.id, caret: pos ?? T.endPos(head.paras), anchor: select ? [0, 0] : pos ?? T.endPos(head.paras) };
  sel.value = [head.id];
  goalX = null;
}

export const stopEditing = () => {
  textEdit.value = null;
  goalX = null;
};

// ---------------------------------------------------------------- geometry of the caret

function lineX(l: Line, ci: number): number {
  if (!l.glyphs.length) return l.x;
  // The glyph that starts at the character, else the nearest one before it (clusters: inside one glyph).
  let best = l.glyphs[0], after = false;
  for (const g of l.glyphs) {
    if (g.cl === ci) return g.x;
    if (g.cl < ci && g.cl >= best.cl) {
      best = g;
      after = true;
    }
  }
  if (ci >= l.end || (after && best === l.glyphs[l.glyphs.length - 1])) {
    const last = l.glyphs[l.glyphs.length - 1];
    return ci >= l.end ? last.x + last.adv : best.x + best.adv;
  }
  return after ? best.x + best.adv : l.x;
}

/** Where the caret is: the frame, its line and the point (local coordinates). */
export function caretPlace(pos: Pos): { frame: number; line: Line; x: number } | null {
  const ed = editingObject();
  if (!ed) return null;
  let fallback: { frame: number; line: Line; x: number } | null = null;
  for (let fi = 0; fi < ed.frames.length; fi++) {
    const lines = ed.frames[fi].lay.lines;
    for (let li = 0; li < lines.length; li++) {
      const l = lines[li];
      if (l.para !== pos[0]) continue;
      const next = lines[li + 1];
      const isLastOfPara = !next || next.para !== l.para;
      if (pos[1] >= l.start && (pos[1] < l.end || (isLastOfPara && pos[1] <= l.end) || (pos[1] === l.end && !isLastOfPara && next.start > l.end))) return { frame: fi, line: l, x: lineX(l, pos[1]) };
      if (pos[1] >= l.start) fallback = { frame: fi, line: l, x: lineX(l, Math.min(pos[1], l.end)) };
    }
  }
  if (fallback) return fallback;
  // An empty paragraph or text: the first line of the first frame.
  const l0 = ed.frames[0].lay.lines[0];
  return l0 ? { frame: 0, line: l0, x: l0.x } : null;
}

/** The text position at a page point (the nearest line and the nearest gap between glyphs). */
export function posAt(x: number, y: number): Pos | null {
  const ed = editingObject();
  if (!ed) return null;
  let best: { d: number; pos: Pos } | null = null;
  for (const fr of ed.frames) {
    const [lx, ly] = ap(inv(fr.m), x, y);
    for (const l of fr.lay.lines) {
      const top = l.y - l.ascent, bot = l.y + l.descent;
      const dy = ly < top ? top - ly : ly > bot ? ly - bot : 0;
      const dx = lx < l.x ? l.x - lx : lx > l.x + l.width ? lx - (l.x + l.width) : 0;
      const d = dy * 4 + dx;
      if (best && d >= best.d) continue;
      // The gap nearest lx.
      let ci = l.start, bd = Math.abs(lx - lineX(l, l.start));
      for (const g of l.glyphs) {
        const a = Math.abs(lx - g.x);
        if (a < bd) {
          bd = a;
          ci = g.cl;
        }
        const b = Math.abs(lx - (g.x + g.adv));
        if (b < bd) {
          bd = b;
          ci = nextCl(l, g.cl);
        }
      }
      best = { d, pos: [l.para, ci] };
    }
  }
  if (!best) return [0, 0];
  return best.pos;
}

function nextCl(l: Line, cl: number): number {
  let n = l.end;
  for (const g of l.glyphs) if (g.cl > cl && g.cl < n) n = g.cl;
  return n;
}

/** Rectangles (frame, local box) covering the selection. */
export function selectionRects(): { m: Mat; x: number; y: number; w: number; h: number }[] {
  const st = textEdit.value, ed = editingObject();
  if (!st || !ed || !T.cmp(st.caret, st.anchor)) return [];
  const [s, e] = T.order(st.caret, st.anchor);
  const out: { m: Mat; x: number; y: number; w: number; h: number }[] = [];
  for (const fr of ed.frames) {
    for (const l of fr.lay.lines) {
      const ls: Pos = [l.para, l.start], le: Pos = [l.para, l.end];
      if (T.cmp(le, s) <= 0 || T.cmp(ls, e) >= 0) {
        // An empty line (paragraph) inside the selection still shows.
        if (!(l.start === l.end && T.cmp(ls, s) >= 0 && T.cmp(ls, e) < 0)) continue;
      }
      const a = T.cmp(s, ls) > 0 ? lineX(l, s[1]) : l.x;
      const b = T.cmp(e, le) < 0 ? lineX(l, e[1]) : l.x + l.width + (l.start === l.end ? 4 : 0);
      out.push({ m: fr.m, x: Math.min(a, b), y: l.y - l.ascent, w: Math.abs(b - a), h: l.ascent + l.descent });
    }
  }
  return out;
}

// ---------------------------------------------------------------- changes

function edit(fn: (paras: Paragraph[], st: TextEditState) => Pos | void, key = 'type') {
  const st = textEdit.value;
  if (!st) return;
  let caret: Pos | null = null;
  change((_d, p) => {
    const f = findObj(p, st.id);
    if (!f || f.obj.type !== 'text') return;
    caret = fn(f.obj.paras, st) ?? null;
  }, `${key}:${st.id}`);
  if (caret) textEdit.value = { ...st, caret, anchor: caret, pending: key === 'type' ? st.pending : null };
  goalX = null;
}

export function typeText(s: string) {
  if (!s) return;
  edit((paras, st) => {
    let at = st.caret;
    if (T.cmp(st.caret, st.anchor)) at = T.remove(paras, st.caret, st.anchor);
    const look = T.runAt(paras, at);
    const props = st.pending ? { ...look.props, ...st.pending } : look.props;
    return T.insert(paras, at, s, { char: look.char, props });
  });
}

export function deleteText(dir: -1 | 1, word = false) {
  edit((paras, st) => {
    if (T.cmp(st.caret, st.anchor)) return T.remove(paras, st.caret, st.anchor);
    const other = T.step(paras, st.caret, dir, word);
    return T.remove(paras, st.caret, other);
  });
}

export function newParagraph() {
  edit((paras, st) => {
    let at = st.caret;
    if (T.cmp(st.caret, st.anchor)) at = T.remove(paras, st.caret, st.anchor);
    T.split(paras, at);
    return [at[0] + 1, 0];
  });
}

/** Character settings for the selection (or for the next typed text when there is no selection). */
export function formatSelection(patch: CharProps) {
  const st = textEdit.value;
  if (!st) return false;
  if (!T.cmp(st.caret, st.anchor)) {
    textEdit.value = { ...st, pending: { ...st.pending, ...patch } };
    return true;
  }
  change((_d, p) => {
    const f = findObj(p, st.id);
    if (f?.obj.type === 'text') T.format(f.obj.paras, st.caret, st.anchor, patch);
  }, 'format');
  return true;
}

/** Paragraph settings for the paragraphs the selection touches. */
export function formatParagraphs(fn: (p: Paragraph) => void) {
  const st = textEdit.value;
  if (!st) return false;
  const [s, e] = T.order(st.caret, st.anchor);
  change((_d, p) => {
    const f = findObj(p, st.id);
    if (f?.obj.type === 'text') for (let i = s[0]; i <= e[0]; i++) fn(f.obj.paras[i]);
  }, 'paraformat');
  return true;
}

export function selectionFormat(): CharProps | null {
  const st = textEdit.value, ed = editingObject();
  if (!st || !ed) return null;
  return { ...T.formatOf(ed.head.paras, st.caret, st.anchor), ...st.pending };
}

export function selectedText(): string {
  const st = textEdit.value, ed = editingObject();
  if (!st || !ed) return '';
  return T.textOf(ed.head.paras, st.caret, st.anchor);
}

// ---------------------------------------------------------------- keys

function moveTo(pos: Pos, extend: boolean, keepGoal = false) {
  const st = textEdit.value!;
  textEdit.value = { ...st, caret: pos, anchor: extend ? st.anchor : pos, pending: null };
  if (!keepGoal) goalX = null;
}

function lineStep(dir: -1 | 1): Pos | null {
  const st = textEdit.value!, ed = editingObject();
  if (!ed) return null;
  const at = caretPlace(st.caret);
  if (!at) return null;
  const all: { fi: number; l: Line }[] = ed.frames.flatMap((fr, fi) => fr.lay.lines.map((l) => ({ fi, l })));
  const i = all.findIndex((x) => x.l === at.line);
  const tgt = all[i + dir];
  if (goalX === null) goalX = at.x;
  if (!tgt) return dir < 0 ? [0, 0] : T.endPos(ed.head.paras);
  const l = tgt.l;
  let ci = l.start, bd = Infinity;
  for (const g of l.glyphs) {
    const a = Math.abs(goalX - g.x);
    if (a < bd) {
      bd = a;
      ci = g.cl;
    }
  }
  const last = l.glyphs[l.glyphs.length - 1];
  if (last && Math.abs(goalX - (last.x + last.adv)) < bd) ci = l.end;
  return [l.para, ci];
}

/** Keys while editing; false: not handled here. */
export function textKey(e: KeyboardEvent): boolean {
  const st = textEdit.value, ed = editingObject();
  if (!st || !ed) return false;
  const paras = ed.head.paras;
  const mod = e.ctrlKey || e.metaKey;
  switch (e.key) {
    case 'Escape':
      stopEditing();
      return true;
    case 'ArrowLeft':
    case 'ArrowRight': {
      const dir = e.key === 'ArrowLeft' ? -1 : 1;
      if (!e.shiftKey && T.cmp(st.caret, st.anchor)) {
        const [s, en] = T.order(st.caret, st.anchor);
        moveTo(dir < 0 ? s : en, false);
      } else moveTo(T.step(paras, st.caret, dir, mod), e.shiftKey);
      return true;
    }
    case 'ArrowUp':
    case 'ArrowDown': {
      const p = lineStep(e.key === 'ArrowUp' ? -1 : 1);
      if (p) moveTo(p, e.shiftKey, true);
      return true;
    }
    case 'Home':
    case 'End': {
      if (mod) {
        moveTo(e.key === 'Home' ? [0, 0] : T.endPos(paras), e.shiftKey);
        return true;
      }
      const at = caretPlace(st.caret);
      if (at) moveTo([at.line.para, e.key === 'Home' ? at.line.start : at.line.end], e.shiftKey);
      return true;
    }
    case 'Backspace':
      deleteText(-1, mod);
      return true;
    case 'Delete':
      deleteText(1, mod);
      return true;
    case 'Enter':
      if (mod) {
        stopEditing();
        return true;
      }
      newParagraph();
      return true;
    case 'Tab':
      typeText('\t');
      return true;
  }
  if (mod) {
    const k = e.key.toLowerCase();
    if (k === 'a') {
      textEdit.value = { ...st, anchor: [0, 0], caret: T.endPos(paras) };
      return true;
    }
    const cur = selectionFormat() ?? {};
    if (k === 'b') return formatSelection({ weight: (cur.weight ?? 400) >= 600 ? 400 : 700 });
    if (k === 'i') return formatSelection({ italic: !cur.italic });
    if (k === 'u') return formatSelection({ underline: !cur.underline });
  }
  return false;
}

export function selectAllText() {
  const st = textEdit.value, ed = editingObject();
  if (st && ed) textEdit.value = { ...st, anchor: [0, 0], caret: T.endPos(ed.head.paras) };
}

/** Clicks and drags inside the text being edited (Shift extends; a double click takes the word). */
export function clickAt(x: number, y: number, extend: boolean, detail = 1) {
  const st = textEdit.value, ed = editingObject();
  if (!st || !ed) return;
  const pos = posAt(x, y);
  if (!pos) return;
  if (detail === 2) {
    const s = T.paraText(ed.head.paras[pos[0]] ?? { runs: [] });
    let a = pos[1], b = pos[1];
    while (a > 0 && /\w|[\u0900-\u0DFF]/.test(s[a - 1])) a--;
    while (b < s.length && /\w|[\u0900-\u0DFF]/.test(s[b])) b++;
    textEdit.value = { ...st, anchor: [pos[0], a], caret: [pos[0], b], pending: null };
    return;
  }
  if (detail >= 3) {
    const s = T.paraText(ed.head.paras[pos[0]] ?? { runs: [] });
    textEdit.value = { ...st, anchor: [pos[0], 0], caret: [pos[0], s.length], pending: null };
    return;
  }
  moveTo(pos, extend);
}

export function dragTo(x: number, y: number) {
  const st = textEdit.value;
  const pos = st && posAt(x, y);
  if (st && pos) textEdit.value = { ...st, caret: pos };
}

/** Is a page point over the text being edited (any of its frames)? */
export function overText(x: number, y: number): boolean {
  const ed = editingObject();
  if (!ed) return false;
  for (const fr of ed.frames) {
    const [lx, ly] = ap(inv(fr.m), x, y);
    if (fr.t.mode === 'paragraph' && !fr.t.onPath) {
      if (lx >= 0 && ly >= 0 && lx <= (fr.t.w ?? 0) && ly <= (fr.t.h ?? 0)) return true;
      continue;
    }
    for (const l of fr.lay.lines) if (lx >= l.x - 6 && lx <= l.x + l.width + 6 && ly >= l.y - l.ascent - 4 && ly <= l.y + l.descent + 4) return true;
    if (fr.t.onPath) for (const g of fr.lay.glyphs) if (Math.hypot(g.x - lx, g.y - ly) < g.size) return true;
  }
  return false;
}

export { mul, rev };
