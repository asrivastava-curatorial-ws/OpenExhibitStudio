// Planner workspace state: the open document (floor plan, diagram or schedule), what is selected, the tool, and
// text for drawing (on screen with the canvas; for PDF and SVG as outlines of the bundled fonts).

import { signal, computed } from '@preact/signals';
import type { Exhibit } from '../../shared/model';
import type { PlannerDoc, FloorPlan, Diagram, Schedule } from '../../shared/planner';
import { doc, update } from '../state';
import type { Look, TextOpts } from '../../planner/draw';
import { makeObj, parasOf, type DText } from '../../shared/design';
import { layoutText, glyphPath, glyphMatrix } from '../../design/text';
import { fonts } from '../design/state';

export const docId = signal('');
export const plannerDoc = computed<PlannerDoc | null>(() => {
  const list = doc.value?.planner ?? [];
  return list.find((d) => d.id === docId.value) ?? null;
});
export const floorPlan = computed<FloorPlan | null>(() => (plannerDoc.value?.kind === 'plan' ? plannerDoc.value : null));
export const diagram = computed<Diagram | null>(() => (plannerDoc.value?.kind === 'diagram' ? plannerDoc.value : null));
export const schedule = computed<Schedule | null>(() => (plannerDoc.value?.kind === 'schedule' ? plannerDoc.value : null));

/** Edits the open document (with undo). */
export function change<T extends PlannerDoc = PlannerDoc>(fn: (d: T) => void, coalesce = '') {
  const id = plannerDoc.value?.id;
  if (!id) return;
  update((x: Exhibit) => {
    const d = (x.planner ?? []).find((y) => y.id === id);
    if (d) fn(d as T);
  }, coalesce);
}

/** Selected items (plan items, diagram nodes and connectors, tasks). */
export const sel = signal<string[]>([]);
export const status = signal('');

// ---------------------------------------------------------------- text

const measureCtx = (() => {
  try { return document.createElement('canvas').getContext('2d'); } catch { return null; }
})();
const css = (size: number, weight = 400) => `${weight} ${size}px "Noto Sans", sans-serif`;

/** Text on screen: the canvas's own. */
export function screenLook(k: number): Look {
  return {
    k,
    text: (g, s, x, y, size, o: TextOpts) => {
      g.font = css(size, o.weight);
      g.fillStyle = o.color;
      g.textAlign = o.align ?? 'left';
      g.textBaseline = o.baseline ?? 'alphabetic';
      g.fillText(s, x, y);
    },
    measure: (s, size, weight) => {
      if (!measureCtx) return s.length * size * 0.55;
      measureCtx.font = css(size, weight);
      return measureCtx.measureText(s).width;
    },
  };
}

function laid(s: string, size: number, weight = 400) {
  const t = makeObj('text', 0, 0) as DText;
  t.paras = parasOf(s, { font: 'Noto Sans', size, weight });
  return layoutText(fonts, null, t);
}

/** Text for print: glyph outlines (call prepareFonts first), so PDF and SVG need no fonts. */
export function printLook(k: number): Look {
  return {
    k,
    print: true,
    text: (g, s, x, y, size, o) => {
      if (!s) return;
      const lay = laid(s, size, o.weight);
      const w = lay.width;
      const base = lay.lines[0]?.y ?? size * 0.8;
      const dy = o.baseline === 'middle' ? -base + size * 0.36 : o.baseline === 'top' ? -base + size * 0.78 : -base;
      g.save();
      g.translate(x + (o.align === 'center' ? -w / 2 : o.align === 'right' ? -w : 0), y + dy);
      const p = new Path2D();
      for (const gl of lay.glyphs) {
        const d = glyphPath(fonts, gl);
        if (d) p.addPath(new Path2D(d), new DOMMatrix(glyphMatrix(gl)));
      }
      g.fillStyle = o.color;
      g.fill(p);
      g.restore();
    },
    measure: (s, size, weight) => laid(s, size, weight).width,
  };
}
