// The Design workspace's state: which document and page, the selection, the tool, the view, snapping, and the
// fonts and pictures the renderer needs. Changes go through change(), which edits the exhibit (with undo).

import { signal, computed, effect } from '@preact/signals';
import type { Exhibit } from '../../shared/model';
import type { DesignDoc, DObj, DPage, DLayer, Mat } from '../../shared/design';
import { findObj, ownerOf, walk } from '../../shared/design';
import { doc, update } from '../state';
import { assetUrl } from '../../shared/api';
import { Fonts, ready } from '../../design/text';
import { fontFamily } from '../../engine/assets';
import type { RenderEnv } from '../../design/render';
import { setAssetNames } from '../../design/render';
import { fixConnectors } from './connect';

export type Tool =
  | 'pick' | 'shape' | 'crop' | 'knife' | 'eraser' | 'zoom' | 'pan'
  | 'freehand' | 'line' | 'bezier' | 'pen' | 'bspline' | 'polyline' | 'curve3' | 'media'
  | 'rect' | 'rect3' | 'ellipse' | 'ellipse3' | 'polygon' | 'star' | 'cstar' | 'graph' | 'spiral' | 'basic'
  | 'text' | 'table' | 'dim-h' | 'dim-v' | 'dim-p' | 'dim-a' | 'callout' | 'conn' | 'conn-elbow' | 'conn-curve'
  | 'blend' | 'contour' | 'distort' | 'shadow' | 'envelope' | 'extrude' | 'transparency'
  | 'eyedropper' | 'attributes' | 'fill' | 'smartfill' | 'mesh';

export const designId = signal('');
export const pageId = signal('');
/** Editing the master page instead of the page. */
export const onMaster = signal(false);
export const sel = signal<string[]>([]);
export const tool = signal<Tool>('pick');
/** Options of drawing tools: the basic shape chosen, the polygon's points, the media brush … */
export const toolOpts = signal<Record<string, any>>({ basic: 'Arrows/Arrow right', points: 5, sharpness: 0.5, cols: 4, rows: 3, turns: 4, expansion: 1, brush: 'brush', mediaWidth: 8 });
export const view = signal<{ zoom: number; x: number; y: number }>({ zoom: 0, x: 0, y: 0 });
export const viewMode = signal<'normal' | 'wireframe' | 'draft'>('normal');
export const snap = signal({ grid: false, guides: true, objects: true, page: true, nodes: true });
export const showRulers = signal(true);
export const showGuides = signal(true);
export const activeLayer = signal('');
export const docker = signal<'props' | 'objects' | 'transform' | 'align' | 'shaping' | 'styles' | 'palettes' | 'effects' | 'symbols'>('props');
/** Nodes selected by the shape tool: "sub:node" keys of the one path being edited. */
export const nodeSel = signal<string[]>([]);
/** Bumped when pictures or fonts arrive, to draw again. */
export const rev = signal(0);
export const status = signal('');
export const editingText = signal<string | null>(null);
export const cursorPos = signal<[number, number] | null>(null);
export const clipboard = signal<DObj[]>([]);
/** A PDF is being read (the drawing window waits: Path2D is swapped meanwhile). */
export const importing = signal(false);
/** The look new objects get (the palette with nothing selected changes it). */
export const defaults = signal<{ fill: import('../../shared/design').DFill; outline: import('../../shared/design').DOutline | null; textFill: import('../../shared/design').DFill }>({
  fill: { kind: 'none' },
  outline: { width: 0.5, color: { rgb: '#000000', cmyk: [0, 0, 0, 100] }, cap: 'butt', join: 'miter', miter: 4 },
  textFill: { kind: 'solid', color: { rgb: '#000000', cmyk: [0, 0, 0, 100] } },
});

export const design = computed<DesignDoc | null>(() => {
  const list = doc.value?.designs ?? [];
  return list.find((d) => d.id === designId.value) ?? list[0] ?? null;
});

export const page = computed<DPage | null>(() => {
  const d = design.value;
  if (!d) return null;
  if (onMaster.value) {
    const p = d.pages.find((x) => x.id === pageId.value) ?? d.pages[0];
    return d.masters.find((m) => m.id === p?.master) ?? d.masters[0] ?? null;
  }
  return d.pages.find((x) => x.id === pageId.value) ?? d.pages[0] ?? null;
});

export const layer = computed<DLayer | null>(() => {
  const p = page.value;
  if (!p) return null;
  return p.layers.find((l) => l.id === activeLayer.value && !l.locked) ?? [...p.layers].reverse().find((l) => !l.locked && l.visible) ?? p.layers[0] ?? null;
});

/** Selected objects (those still on the page), in selection order. */
export const selected = computed<DObj[]>(() => {
  const p = page.value;
  if (!p) return [];
  return sel.value.map((id) => findObj(p, id)?.obj).filter(Boolean) as DObj[];
});

/** Edits the current design (with undo); `fn` gets the live copy of the document and of the page. */
export function change(fn: (d: DesignDoc, p: DPage) => void, coalesce = '') {
  update((x: Exhibit) => {
    const d = (x.designs ?? []).find((y) => y.id === design.value?.id);
    if (!d) return;
    const p = onMaster.value
      ? d.masters.find((m) => m.id === (d.pages.find((pp) => pp.id === pageId.value) ?? d.pages[0])?.master) ?? d.masters[0]
      : d.pages.find((pp) => pp.id === pageId.value) ?? d.pages[0];
    if (!p) return;
    fn(d, p);
    fixConnectors(d, p, (dd, pp) => ({ doc: dd, page: pp, fonts, image: imageOf, view: 'normal' }));
  }, coalesce);
}

/** Changes each selected object (in the live copy). */
export function changeSelected(fn: (o: DObj, d: DesignDoc, p: DPage) => void, coalesce = '') {
  const ids = sel.value;
  change((d, p) => {
    for (const id of ids) {
      const f = findObj(p, id);
      if (f) fn(f.obj, d, p);
    }
  }, coalesce);
}

/** The matrix from an object's own coordinates to the page (through its groups). */
export function pageMatrix(p: DPage, id: string): Mat {
  const f = findObj(p, id);
  if (!f) return [1, 0, 0, 1, 0, 0];
  let m: Mat = [1, 0, 0, 1, 0, 0];
  for (const par of [...f.parents, f.obj]) {
    const t = par.tf;
    m = [m[0] * t[0] + m[2] * t[1], m[1] * t[0] + m[3] * t[1], m[0] * t[2] + m[2] * t[3], m[1] * t[2] + m[3] * t[3], m[0] * t[4] + m[2] * t[5] + m[4], m[1] * t[4] + m[3] * t[5] + m[5]];
  }
  return m;
}

export { findObj, ownerOf, walk };

// ---------------------------------------------------------------- fonts and pictures

export const fonts = new Fonts();
export const fontsReady = signal(false);
const loadedFontAssets = new Set<string>();

/** Loads HarfBuzz, the bundled fonts and the exhibit's font files (once each). */
export async function prepareFonts() {
  await ready();
  await fonts.builtins(async (f) => (await fetch(`/fonts/${f}`)).arrayBuffer());
  for (const a of Object.values(doc.value?.assets ?? {})) {
    if (a.kind !== 'font' || loadedFontAssets.has(a.id)) continue;
    loadedFontAssets.add(a.id);
    try {
      await fonts.addBytes(fontFamily(a), await (await fetch(assetUrl(a), { credentials: 'same-origin' })).arrayBuffer(), { italic: /italic|oblique/i.test(a.name), weight: /bold/i.test(a.name) ? 700 : /light/i.test(a.name) ? 300 : 400 });
    } catch (e) {
      console.warn('font', a.name, e);
    }
  }
  fontsReady.value = true;
  rev.value++;
}

/** Families to choose from: the bundled ones and the exhibit's fonts. */
export function familyNames(): string[] {
  return [...fonts.families.keys()].sort((a, b) => (a === 'Noto Sans' ? -1 : b === 'Noto Sans' ? 1 : a.localeCompare(b)));
}

const images = new Map<string, HTMLImageElement>();
export function imageOf(id: string): HTMLImageElement | null {
  const a = doc.value?.assets[id];
  if (!a) return null;
  const url = assetUrl(a);
  let img = images.get(url);
  if (!img) {
    img = new Image();
    img.onload = () => rev.value++;
    img.src = url;
    images.set(url, img);
  }
  return img.complete && img.naturalWidth ? img : null;
}

setAssetNames((name) => Object.values(doc.value?.assets ?? {}).find((a) => a.name === name || a.path.endsWith('/' + name))?.id ?? null);

/** The PowerClip whose contents are being edited (Object ▸ PowerClip ▸ Edit the contents), or null. */
export const clipEdit = signal<string | null>(null);
// Another page, design or the master page closes it.
effect(() => {
  void pageId.value;
  void designId.value;
  void onMaster.value;
  clipEdit.value = null;
});

export function env(p: DPage, extra: Partial<RenderEnv> = {}): RenderEnv {
  return { doc: design.value!, page: p, fonts, image: imageOf, view: viewMode.value, editClip: clipEdit.value, ...extra };
}

// For tests and the browser console: the workspace's state.
import { textLayout as _textLayout } from '../../design/render';
(globalThis as any).__oexDesign = { design, page, sel, tool, view, fonts, fontsReady, env, textLayout: _textLayout };
