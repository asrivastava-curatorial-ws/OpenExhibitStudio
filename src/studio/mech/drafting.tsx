// 2D drawings, drafting style: a command line (LINE, CIRCLE, TRIM… with coordinates typed as x,y or @dx,dy or
// @length<angle), object snaps (end, middle, centre, quadrant, crossing), ortho, grid, layers with colours and line
// types, dimensions, hatching, blocks, views of parts (hidden lines dashed), a parts list, a sheet with a title block,
// and DXF, PDF and SVG out (DXF in). Y goes up; units are the drawing's (mm by default).

import { useEffect, useRef, useState } from 'preact/hooks';
import { signal, effect } from '@preact/signals';
import { newId } from '../../shared/model';
import { DEFAULT_LAYERS, type DraftEntity, type DraftLayer, type MechDrawing, type MechPart, type MechAssembly } from '../../shared/mech';
import { segments, distanceTo, snapPoints, intersect, moveEntity, rotateEntity, scaleEntity, mirrorEntity, offsetEntity, trimEntity, extendEntity, filletLines, bbox, dimValue, toDxf, fromDxf, catmull, type XY, type Seg } from '../../mech/draft';
import { Select, errorToast, promptBox, confirmBox } from '../../ui/kit';
import { saveFile } from '../../shared/api';
import { doc } from '../state';
import { drawing, change, status, assetUrls } from './state';
import { viewOf } from './kernel-client';
import { Recorder, withRecording } from '../../design/record';
import { writePdf } from '../../design/pdfout';
import { writeSvg } from '../../design/svgout';
import { layoutText, glyphPath, glyphMatrix } from '../../design/text';
import { fonts, prepareFonts } from '../design/state';
import { makeObj, parasOf, type DText } from '../../shared/design';

const D = Math.PI / 180;
const sel = signal<Set<string>>(new Set());
const current = signal('0');
const toggles = signal({ osnap: true, ortho: false, grid: true, snap: false });
const prompt = signal('Command:');
const history = signal<string[]>([]);
/** Projected views of parts, by part version and direction. */
const views = signal<Map<string, { visible: Path2D[]; hidden: Path2D[]; visibleD: string[]; hiddenD: string[] }>>(new Map());

type Cmd = {
  name: string;
  pts: XY[];
  /** Typed options or values gathered so far. */
  data: Record<string, any>;
  /** What the next click or value is for. */
  step: string;
};
const cmd = signal<Cmd | null>(null);

const layers = () => drawing.value?.layers ?? DEFAULT_LAYERS();
const layerOf = (e: DraftEntity) => layers().find((l) => l.id === e.layer);

function addEntities(list: DraftEntity[]) {
  change<MechDrawing>((d) => void d.entities.push(...list));
}
function replaceEntities(remove: string[], add: DraftEntity[]) {
  const rm = new Set(remove);
  change<MechDrawing>((d) => void (d.entities = [...d.entities.filter((e) => !rm.has(e.id)), ...add]));
}

// ---------------------------------------------------------------- commands

const ALIASES: Record<string, string> = {
  L: 'LINE', PL: 'PLINE', REC: 'RECTANG', C: 'CIRCLE', A: 'ARC', POL: 'POLYGON', EL: 'ELLIPSE', SPL: 'SPLINE', T: 'TEXT', DT: 'TEXT', H: 'HATCH',
  M: 'MOVE', CO: 'COPY', CP: 'COPY', RO: 'ROTATE', SC: 'SCALE', MI: 'MIRROR', O: 'OFFSET', TR: 'TRIM', EX: 'EXTEND', F: 'FILLET', E: 'ERASE', X: 'EXPLODE', AR: 'ARRAY',
  DLI: 'DIMLINEAR', DAL: 'DIMALIGNED', DRA: 'DIMRADIUS', DDI: 'DIMDIAMETER', DAN: 'DIMANGULAR', B: 'BLOCK', I: 'INSERT', Z: 'ZOOM', U: 'UNDO', LA: 'LAYER', MA: 'MATCHPROP', DI: 'DIST',
};

const PROMPTS: Record<string, string[]> = {
  LINE: ['First point', 'Next point (Enter to end, C to close)'],
  PLINE: ['Start point', 'Next point (Enter to end, C to close, A for an arc segment)'],
  RECTANG: ['First corner', 'Other corner (or @width,height)'],
  CIRCLE: ['Centre', 'Radius (or D then a diameter)'],
  ARC: ['Start point', 'Point on the arc', 'End point'],
  POLYGON: ['Number of sides', 'Centre', 'Corner (radius)'],
  ELLIPSE: ['Centre', 'End of the first axis', 'Other half-axis length'],
  SPLINE: ['First point', 'Next point (Enter to end, C to close)'],
  TEXT: ['Where', 'Height', 'Text'],
  HATCH: ['Click inside closed outlines, or select them (Enter to finish); pattern: S solid, L lines, X cross, B brick, D dots'],
  MOVE: ['Select objects (Enter when done)', 'Base point', 'To point'],
  COPY: ['Select objects (Enter when done)', 'Base point', 'To point (Enter to end)'],
  ROTATE: ['Select objects (Enter when done)', 'Centre', 'Angle'],
  SCALE: ['Select objects (Enter when done)', 'Base point', 'Factor'],
  MIRROR: ['Select objects (Enter when done)', 'First point of the mirror line', 'Second point'],
  OFFSET: ['Distance', 'Object to offset', 'Side'],
  TRIM: ['Click the parts to cut away (Enter to end)'],
  EXTEND: ['Click the ends to extend (Enter to end)'],
  FILLET: ['Radius (R) or first line', 'Second line'],
  ERASE: ['Select objects (Enter to erase)'],
  EXPLODE: ['Select objects (Enter to explode)'],
  ARRAY: ['Select objects (Enter when done)', 'Rows', 'Columns', 'Row spacing', 'Column spacing'],
  DIMLINEAR: ['First point', 'Second point', 'Where the dimension line goes'],
  DIMALIGNED: ['First point', 'Second point', 'Where the dimension line goes'],
  DIMRADIUS: ['Click a circle or arc', 'Where the text goes'],
  DIMDIAMETER: ['Click a circle or arc', 'Where the text goes'],
  DIMANGULAR: ['Corner', 'Point on the first side', 'Point on the second side', 'Where the arc goes'],
  BLOCK: ['Name', 'Select objects (Enter when done)', 'Base point'],
  INSERT: ['Block name', 'Where'],
  VIEW: ['Where'],
  BOM: ['Where'],
  DIST: ['First point', 'Second point'],
  MATCHPROP: ['Source object', 'Objects to change (Enter to end)'],
};

export function startCommand(raw: string) {
  const name = ALIASES[raw.toUpperCase()] ?? raw.toUpperCase();
  if (name === 'UNDO') { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })); return; }
  if (name === 'ZOOM') { zoomExtents(); return; }
  if (name === 'LAYER') { status.value = 'Layers are on the left'; return; }
  if (!PROMPTS[name]) { status.value = `Unknown command: ${raw}`; return; }
  history.value = [...history.value.slice(-30), name];
  const c: Cmd = { name, pts: [], data: {}, step: PROMPTS[name][0] };
  // Commands on objects use what is already selected.
  if (['MOVE', 'COPY', 'ROTATE', 'SCALE', 'MIRROR', 'ARRAY', 'ERASE', 'EXPLODE'].includes(name) && sel.value.size) {
    c.data.objects = [...sel.value];
    c.step = PROMPTS[name][1] ?? '';
    if (name === 'ERASE' || name === 'EXPLODE') { cmd.value = c; finishSelection(); return; }
  }
  cmd.value = c;
  prompt.value = `${name}: ${c.step}`;
}

function setStep(c: Cmd, i: number) {
  const list = PROMPTS[c.name];
  c.step = list[Math.min(i, list.length - 1)];
  c.data.stepIndex = i;
  cmd.value = { ...c };
  prompt.value = `${c.name}: ${c.step}`;
}
const stepIndex = (c: Cmd) => c.data.stepIndex ?? 0;

export function endCommand() {
  const c = cmd.value;
  if (c && (c.name === 'LINE' || c.name === 'PLINE' || c.name === 'SPLINE') && c.pts.length >= 2) finishPath(c, false);
  cmd.value = null;
  prompt.value = 'Command:';
}

function finishPath(c: Cmd, close: boolean) {
  const layer = current.value;
  if (c.name === 'PLINE') addEntities([{ id: newId('E'), layer, type: 'polyline', pts: c.pts, closed: close, bulges: c.data.bulges }]);
  else if (c.name === 'SPLINE') addEntities([{ id: newId('E'), layer, type: 'spline', pts: c.pts, closed: close }]);
  else if (close && c.pts.length > 2) addEntities([{ id: newId('E'), layer, type: 'line', a: c.pts[c.pts.length - 1], b: c.pts[0] }]);
}

/** Enter (or right click) while selecting objects: on to the next step. */
function finishSelection() {
  const c = cmd.value;
  if (!c) return;
  const objs: string[] = c.data.objects ?? [...sel.value];
  if (c.name === 'ERASE') {
    replaceEntities(objs, []);
    sel.value = new Set();
    endCommand();
    return;
  }
  if (c.name === 'EXPLODE') {
    const d = drawing.value!;
    const out: DraftEntity[] = [];
    for (const e of d.entities.filter((x) => objs.includes(x.id))) {
      if (e.type === 'polyline') segments(e).forEach((s) => out.push(s.k === 'line' ? { id: newId('E'), layer: e.layer, type: 'line', a: s.a, b: s.b } : { id: newId('E'), layer: e.layer, type: 'arc', c: s.c, r: s.r, a0: s.a0, a1: s.a1 }));
      else if (e.type === 'insert') out.push(...insertEntities(e));
      else out.push(e);
    }
    replaceEntities(objs, out);
    sel.value = new Set();
    endCommand();
    return;
  }
  if (c.name === 'HATCH') {
    makeHatch(c);
    endCommand();
    return;
  }
  if (c.name === 'TRIM' || c.name === 'EXTEND' || c.name === 'MATCHPROP') { endCommand(); return; }
  c.data.objects = objs;
  setStep(c, (c.name === 'BLOCK' ? 2 : 1));
}

/** A typed value on the command line. */
export function commandInput(text: string, last: XY | null) {
  const t = text.trim();
  const c = cmd.value;
  if (!c) { if (t) startCommand(t); return; }
  if (!t) {
    if (c.step.startsWith('Select') || c.name === 'HATCH') finishSelection();
    else endCommand();
    return;
  }
  // Coordinates: x,y  @dx,dy  @len<angle  <angle (direction) or a plain distance along the pointer's direction.
  const num = Number(t.replace(',', '.'));
  const base = c.pts[c.pts.length - 1] ?? [0, 0];
  let pt: XY | null = null;
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^@?\s*(-?[\d.]+)\s*<\s*(-?[\d.]+)$/))) pt = [base[0] + Number(m[1]) * Math.cos(Number(m[2]) * D), base[1] + Number(m[1]) * Math.sin(Number(m[2]) * D)];
  else if ((m = t.match(/^@\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)$/))) pt = [base[0] + Number(m[1]), base[1] + Number(m[2])];
  else if ((m = t.match(/^(-?[\d.]+)\s*,\s*(-?[\d.]+)$/))) pt = [Number(m[1]), Number(m[2])];
  const wantsPoint = /point|corner|centre|where|end|start|base|to point|mirror line|side|corner \(radius\)|on the arc|first|second/i.test(c.step) && !/number|radius \(|height|text|factor|angle$|distance|rows|columns|spacing|name|length/i.test(c.step);
  if (!pt && wantsPoint && Number.isFinite(num) && c.pts.length && last) {
    // A distance along the direction to the pointer (direct distance entry).
    const dx = last[0] - base[0], dy = last[1] - base[1], l = Math.hypot(dx, dy) || 1;
    pt = [base[0] + (dx / l) * num, base[1] + (dy / l) * num];
  }
  if (pt) { pointInput(pt); return; }
  value(c, t, num);
}

/** Values that are not points: counts, radii, heights, factors, options. */
function value(c: Cmd, t: string, num: number) {
  const up = t.toUpperCase();
  const i = stepIndex(c);
  if ((c.name === 'LINE' || c.name === 'PLINE' || c.name === 'SPLINE') && up === 'C') { finishPath(c, true); cmd.value = null; prompt.value = 'Command:'; return; }
  if (c.name === 'PLINE' && up === 'A') { c.data.arcNext = true; status.value = 'The next segment is an arc (a half circle bulge); type L for lines again'; return; }
  if (c.name === 'PLINE' && up === 'L') { c.data.arcNext = false; return; }
  if (c.name === 'CIRCLE' && i === 1) {
    if (up === 'D') { c.data.diameter = true; prompt.value = 'CIRCLE: Diameter'; return; }
    if (Number.isFinite(num) && num > 0) { addEntities([{ id: newId('E'), layer: current.value, type: 'circle', c: c.pts[0], r: c.data.diameter ? num / 2 : num }]); endCommand(); }
    return;
  }
  if (c.name === 'POLYGON' && i === 0 && num >= 3) { c.data.sides = Math.round(num); setStep(c, 1); return; }
  if (c.name === 'POLYGON' && i === 2 && num > 0) { polygonAt(c, c.pts[0], [c.pts[0][0] + num, c.pts[0][1]]); return; }
  if (c.name === 'ELLIPSE' && i === 2 && num > 0) { ellipseAt(c, num); return; }
  if (c.name === 'TEXT' && i === 1 && num > 0) { c.data.height = num; setStep(c, 2); return; }
  if (c.name === 'TEXT' && i === 2) { addEntities([{ id: newId('E'), layer: current.value, type: 'text', at: c.pts[0], text: t, height: c.data.height ?? 3.5, rot: 0 }]); endCommand(); return; }
  if (c.name === 'ROTATE' && i === 2 && Number.isFinite(num)) { transformSel(c, (e) => rotateEntity(e, c.pts[0], num)); return; }
  if (c.name === 'SCALE' && i === 2 && num > 0) { transformSel(c, (e) => scaleEntity(e, c.pts[0], num)); return; }
  if (c.name === 'OFFSET' && i === 0 && num > 0) { c.data.distance = num; setStep(c, 1); return; }
  if (c.name === 'FILLET' && (up === 'R' || up.startsWith('R'))) { const r = Number(up.slice(1)); if (r >= 0 && up.length > 1) c.data.radius = r; else c.data.askRadius = true; prompt.value = 'FILLET: Radius'; return; }
  if (c.name === 'FILLET' && c.data.askRadius && Number.isFinite(num)) { c.data.radius = num; c.data.askRadius = false; prompt.value = 'FILLET: First line'; return; }
  if (c.name === 'ARRAY' && i >= 1 && i <= 4 && Number.isFinite(num)) {
    const key = ['', 'rows', 'cols', 'dy', 'dx'][i];
    c.data[key] = num;
    if (i < 4) { setStep(c, i + 1); return; }
    const d = drawing.value!;
    const src = d.entities.filter((e) => c.data.objects.includes(e.id));
    const out: DraftEntity[] = [];
    for (let r = 0; r < (c.data.rows || 1); r++) for (let k = 0; k < (c.data.cols || 1); k++) if (r || k) for (const e of src) out.push({ ...moveEntity(e, k * (c.data.dx || 0), r * (c.data.dy || 0)), id: newId('E') });
    addEntities(out);
    endCommand();
    return;
  }
  if (c.name === 'HATCH' && /^[SLXBD]$/.test(up)) { c.data.pattern = { S: 'solid', L: 'lines', X: 'cross', B: 'brick', D: 'dots' }[up]; status.value = `Pattern: ${c.data.pattern}`; return; }
  if (c.name === 'BLOCK' && i === 0) { c.data.name = t; setStep(c, 1); return; }
  if (c.name === 'INSERT' && i === 0) {
    const b = drawing.value!.blocks.find((x) => x.name.toLowerCase() === t.toLowerCase());
    if (!b) { status.value = `No block called ${t}`; return; }
    c.data.block = b.id;
    setStep(c, 1);
    return;
  }
  status.value = `Not understood: ${t}`;
}

function polygonAt(c: Cmd, centre: XY, corner: XY) {
  const n = c.data.sides ?? 6, r = Math.hypot(corner[0] - centre[0], corner[1] - centre[1]), a0 = Math.atan2(corner[1] - centre[1], corner[0] - centre[0]);
  addEntities([{ id: newId('E'), layer: current.value, type: 'polyline', closed: true, pts: Array.from({ length: n }, (_, i) => [centre[0] + r * Math.cos(a0 + (2 * Math.PI * i) / n), centre[1] + r * Math.sin(a0 + (2 * Math.PI * i) / n)] as XY) }]);
  endCommand();
}
function ellipseAt(c: Cmd, ry: number) {
  const [cen, ax] = c.pts;
  addEntities([{ id: newId('E'), layer: current.value, type: 'ellipse', c: cen, rx: Math.hypot(ax[0] - cen[0], ax[1] - cen[1]), ry, rot: Math.atan2(ax[1] - cen[1], ax[0] - cen[0]) / D }]);
  endCommand();
}

function transformSel(c: Cmd, f: (e: DraftEntity) => DraftEntity, copy = false) {
  const ids: string[] = c.data.objects ?? [];
  const d = drawing.value!;
  const src = d.entities.filter((e) => ids.includes(e.id));
  if (copy) addEntities(src.map((e) => ({ ...f(e), id: newId('E') })));
  else replaceEntities(ids, src.map(f));
  if (!copy) endCommand();
}

/** A point given (clicked or typed). */
export function pointInput(p: XY) {
  const c = cmd.value;
  if (!c) return;
  const i = stepIndex(c);
  const layer = current.value;
  const push = () => { c.pts = [...c.pts, p]; };
  switch (c.name) {
    case 'LINE':
      if (c.pts.length) addEntities([{ id: newId('E'), layer, type: 'line', a: c.pts[c.pts.length - 1], b: p }]);
      push();
      setStep(c, 1);
      return;
    case 'PLINE': case 'SPLINE':
      if (c.name === 'PLINE') c.data.bulges = [...(c.data.bulges ?? []).slice(0, Math.max(0, c.pts.length - 1)), ...(c.pts.length ? [c.data.arcNext ? 1 : 0] : []), 0];
      push();
      setStep(c, 1);
      return;
    case 'RECTANG':
      if (!c.pts.length) { push(); setStep(c, 1); return; }
      { const a = c.pts[0]; addEntities([{ id: newId('E'), layer, type: 'polyline', closed: true, pts: [a, [p[0], a[1]], p, [a[0], p[1]]] }]); }
      endCommand();
      return;
    case 'CIRCLE':
      if (!c.pts.length) { push(); setStep(c, 1); return; }
      addEntities([{ id: newId('E'), layer, type: 'circle', c: c.pts[0], r: Math.hypot(p[0] - c.pts[0][0], p[1] - c.pts[0][1]) * (c.data.diameter ? 0.5 : 1) }]);
      endCommand();
      return;
    case 'ARC':
      push();
      if (c.pts.length < 3) { setStep(c, c.pts.length); return; }
      { const arc = arc3(c.pts[0], c.pts[1], c.pts[2]); if (arc) addEntities([{ id: newId('E'), layer, type: 'arc', ...arc }]); }
      endCommand();
      return;
    case 'POLYGON':
      if (i === 1) { push(); setStep(c, 2); return; }
      if (i === 2) { polygonAt(c, c.pts[0], p); return; }
      return;
    case 'ELLIPSE':
      push();
      if (c.pts.length < 3) { setStep(c, c.pts.length); return; }
      { const [cen, ax] = c.pts; const ux = ax[0] - cen[0], uy = ax[1] - cen[1], l = Math.hypot(ux, uy) || 1; ellipseAt(c, Math.abs((p[0] - cen[0]) * -uy / l + (p[1] - cen[1]) * ux / l)); }
      return;
    case 'TEXT':
      push();
      setStep(c, 1);
      prompt.value = 'TEXT: Height (Enter for 3.5)';
      c.data.height = 3.5;
      return;
    case 'MOVE': case 'COPY':
      if (i === 1) { push(); setStep(c, 2); return; }
      { const [b] = c.pts; transformSel(c, (e) => moveEntity(e, p[0] - b[0], p[1] - b[1]), c.name === 'COPY'); }
      return;
    case 'ROTATE':
      if (i === 1) { push(); setStep(c, 2); return; }
      if (i === 2) { const a = Math.atan2(p[1] - c.pts[0][1], p[0] - c.pts[0][0]) / D; transformSel(c, (e) => rotateEntity(e, c.pts[0], a)); }
      return;
    case 'SCALE':
      if (i === 1) { push(); setStep(c, 2); return; }
      return;
    case 'MIRROR':
      if (i === 1) { push(); setStep(c, 2); return; }
      if (i === 2) { const a = c.pts[0]; transformSel(c, (e) => mirrorEntity(e, a, p), true); endCommand(); }
      return;
    case 'DIMLINEAR': case 'DIMALIGNED':
      push();
      if (c.pts.length < 3) { setStep(c, c.pts.length); return; }
      {
        const [a, b, t] = c.pts;
        const horizontal = Math.abs(t[1] - (a[1] + b[1]) / 2) > Math.abs(t[0] - (a[0] + b[0]) / 2);
        addEntities([{ id: newId('E'), layer: dimLayer(), type: 'dim', kind: c.name === 'DIMLINEAR' ? 'linear' : 'aligned', pts: [a, b, t], horizontal }]);
      }
      endCommand();
      return;
    case 'DIMANGULAR':
      push();
      if (c.pts.length < 4) { setStep(c, c.pts.length); return; }
      addEntities([{ id: newId('E'), layer: dimLayer(), type: 'dim', kind: 'angle', pts: c.pts }]);
      endCommand();
      return;
    case 'DIMRADIUS': case 'DIMDIAMETER': {
      if (i === 0) {
        const e = entityAt(p);
        if (!e || (e.type !== 'circle' && e.type !== 'arc')) { status.value = 'Click a circle or an arc'; return; }
        c.data.centre = e.c;
        c.data.r = e.r;
        setStep(c, 1);
        return;
      }
      const cen: XY = c.data.centre, r: number = c.data.r;
      const ang = Math.atan2(p[1] - cen[1], p[0] - cen[0]);
      addEntities([{ id: newId('E'), layer: dimLayer(), type: 'dim', kind: c.name === 'DIMRADIUS' ? 'radius' : 'diameter', pts: [cen, [cen[0] + r * Math.cos(ang), cen[1] + r * Math.sin(ang)], p] }]);
      endCommand();
      return;
    }
    case 'OFFSET':
      if (i === 1) { const e = entityAt(p); if (e) { c.data.target = e.id; setStep(c, 2); } return; }
      if (i === 2) {
        const e = drawing.value!.entities.find((x) => x.id === c.data.target);
        const o = e && offsetEntity(e, c.data.distance ?? 10, p);
        if (o) addEntities([o]);
        setStep(c, 1);
      }
      return;
    case 'TRIM': case 'EXTEND': {
      const all = drawing.value!.entities;
      const e = entityAt(p);
      if (!e) return;
      if (c.name === 'TRIM') { const out = trimEntity(all, e, p); if (out) replaceEntities([e.id], out); }
      else { const out = extendEntity(all, e, p); if (out) replaceEntities([e.id], [out]); }
      return;
    }
    case 'FILLET': {
      const e = entityAt(p);
      if (!e || e.type !== 'line') { status.value = 'Click a line'; return; }
      if (!c.data.first) { c.data.first = e.id; setStep(c, 1); return; }
      const l1 = drawing.value!.entities.find((x) => x.id === c.data.first) as Extract<DraftEntity, { type: 'line' }>;
      const out = filletLines(l1, e, c.data.radius ?? 0);
      if (out) replaceEntities([l1.id, e.id], out);
      endCommand();
      return;
    }
    case 'HATCH': {
      // A click inside a closed outline (polyline, circle, rectangle) picks it.
      const d = drawing.value!;
      const inside = d.entities.filter((e) => (e.type === 'polyline' && e.closed) || e.type === 'circle' || e.type === 'ellipse').filter((e) => pointIn(p, outline(e))).sort((a, b) => area(outline(a)) - area(outline(b)));
      if (inside[0]) {
        c.data.loops = [...(c.data.loops ?? []), outline(inside[0])];
        // Outlines inside it are holes.
        for (const o of d.entities) if (o !== inside[0] && ((o.type === 'polyline' && o.closed) || o.type === 'circle') && pointIn(outline(o)[0], outline(inside[0])) && !pointIn(p, outline(o))) c.data.loops.push(outline(o));
        status.value = `${c.data.loops.length} outline(s); Enter to hatch`;
      }
      return;
    }
    case 'BLOCK':
      if (i === 2) {
        const d = drawing.value!;
        const ids: string[] = c.data.objects ?? [];
        const ents = d.entities.filter((e) => ids.includes(e.id));
        const id = newId('B');
        change<MechDrawing>((dd) => {
          dd.blocks.push({ id, name: c.data.name || `Block ${dd.blocks.length + 1}`, base: p, entities: ents.map((e) => moveEntity(e, -p[0], -p[1])) });
          dd.entities = [...dd.entities.filter((e) => !ids.includes(e.id)), { id: newId('E'), layer: current.value, type: 'insert', block: id, at: p, scale: 1, rot: 0 }];
        });
        endCommand();
      }
      return;
    case 'INSERT':
      if (i === 1) { addEntities([{ id: newId('E'), layer: current.value, type: 'insert', block: c.data.block, at: p, scale: 1, rot: 0 }]); endCommand(); }
      return;
    case 'VIEW':
      addEntities([{ id: newId('E'), layer: 'L-outline', type: 'view', source: c.data.source, dir: c.data.dir ?? 'front', at: p, scale: c.data.scale ?? 1, hidden: true }]);
      endCommand();
      return;
    case 'BOM':
      addEntities([{ id: newId('E'), layer: 'L-text', type: 'bom', source: c.data.source, at: p, height: 3.5 }]);
      endCommand();
      return;
    case 'DIST':
      push();
      if (c.pts.length === 2) {
        const [a, b] = c.pts;
        status.value = `Distance ${+Math.hypot(b[0] - a[0], b[1] - a[1]).toFixed(4)}, ΔX ${+(b[0] - a[0]).toFixed(4)}, ΔY ${+(b[1] - a[1]).toFixed(4)}, angle ${+(Math.atan2(b[1] - a[1], b[0] - a[0]) / D).toFixed(3)}°`;
        endCommand();
      } else setStep(c, 1);
      return;
    case 'MATCHPROP': {
      const e = entityAt(p);
      if (!e) return;
      if (!c.data.source) { c.data.source = e.layer; setStep(c, 1); return; }
      change<MechDrawing>((d) => { const x = d.entities.find((y) => y.id === e.id); if (x) x.layer = c.data.source; });
      return;
    }
  }
}

const dimLayer = () => (layers().some((l) => l.id === 'L-dims') ? 'L-dims' : current.value);

function arc3(a: XY, m: XY, b: XY): { c: XY; r: number; a0: number; a1: number } | null {
  const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
  if (Math.abs(d) < 1e-12) return null;
  const s = (p: XY) => p[0] * p[0] + p[1] * p[1];
  const c: XY = [(s(a) * (m[1] - b[1]) + s(m) * (b[1] - a[1]) + s(b) * (a[1] - m[1])) / d, (s(a) * (b[0] - m[0]) + s(m) * (a[0] - b[0]) + s(b) * (m[0] - a[0])) / d];
  const ang = (p: XY) => Math.atan2(p[1] - c[1], p[0] - c[0]) / D;
  let a0 = ang(a), a1 = ang(b);
  const n = (x: number) => ((x % 360) + 360) % 360;
  if (n(ang(m) - a0) > n(a1 - a0)) [a0, a1] = [a1, a0];
  return { c, r: Math.hypot(a[0] - c[0], a[1] - c[1]), a0, a1 };
}

function outline(e: DraftEntity): XY[] {
  if (e.type === 'circle') return Array.from({ length: 72 }, (_, i) => [e.c[0] + e.r * Math.cos((i * 5) * D), e.c[1] + e.r * Math.sin((i * 5) * D)] as XY);
  return segments(e).flatMap((s) => (s.k === 'line' ? [s.a] : Array.from({ length: 24 }, (_, i) => { const a = s.a0 + ((((s.a1 - s.a0) % 360) + 360) % 360 || 360) * (i / 24); return [s.c[0] + s.r * Math.cos(a * D), s.c[1] + s.r * Math.sin(a * D)] as XY; })));
}
function pointIn(p: XY, poly: XY[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function area(poly: XY[]) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const [a, b] = [poly[i], poly[(i + 1) % poly.length]]; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s / 2);
}

function makeHatch(c: Cmd) {
  const loops: XY[][] = c.data.loops ?? [];
  const fromSel = drawing.value!.entities.filter((e) => sel.value.has(e.id) && ((e.type === 'polyline' && e.closed) || e.type === 'circle')).map(outline);
  const all = loops.length ? loops : fromSel;
  if (!all.length) { status.value = 'No closed outline picked'; return; }
  addEntities([{ id: newId('E'), layer: layers().some((l) => l.id === 'L-hatch') ? 'L-hatch' : current.value, type: 'hatch', loops: all, pattern: c.data.pattern ?? 'lines', scale: 1, angle: 45 }]);
  sel.value = new Set();
}

function insertEntities(e: Extract<DraftEntity, { type: 'insert' }>): DraftEntity[] {
  const b = drawing.value?.blocks.find((x) => x.id === e.block);
  if (!b) return [];
  return b.entities.map((x) => ({ ...moveEntity(rotateEntity(scaleEntity(x, [0, 0], e.scale), [0, 0], e.rot), e.at[0], e.at[1]), id: newId('E') }));
}

let entityAt: (p: XY) => DraftEntity | null = () => null;
let zoomExtents: () => void = () => {};

// ---------------------------------------------------------------- views of parts

const viewKey = (part: MechPart, dir: string) => `${part.id}:${dir}:${JSON.stringify(part.features).length}:${JSON.stringify(part.params)}`;
async function ensureView(part: MechPart, dir: string) {
  const key = viewKey(part, dir);
  if (views.value.has(key)) return;
  views.value = new Map(views.value).set(key, { visible: [], hidden: [], visibleD: [], hiddenD: [] });
  try {
    const r = await viewOf(part, dir, assetUrls());
    views.value = new Map(views.value).set(key, { visible: r.view.visible.map((d) => new Path2D(d)), hidden: r.view.hidden.map((d) => new Path2D(d)), visibleD: r.view.visible, hiddenD: r.view.hidden });
  } catch (e) {
    status.value = `View of ${part.name}: ${(e as Error).message}`;
  }
}

// ---------------------------------------------------------------- drawing it (screen, PDF, SVG)

type G = CanvasRenderingContext2D;
interface Look { k: number; selected: Set<string>; hover: string | null; print: boolean; layerOf: (e: DraftEntity) => DraftLayer | undefined; textAsPaths: boolean }

const DASH: Record<DraftLayer['linetype'], number[]> = { continuous: [], dashed: [5, 2.5], center: [10, 2, 2, 2], hidden: [2.5, 1.25] };

function strokeSeg(g: G, s: Seg) {
  if (s.k === 'line') { g.moveTo(s.a[0], s.a[1]); g.lineTo(s.b[0], s.b[1]); }
  else {
    const span = ((((s.a1 - s.a0) % 360) + 360) % 360) || 360;
    g.moveTo(s.c[0] + s.r * Math.cos(s.a0 * D), s.c[1] + s.r * Math.sin(s.a0 * D));
    g.arc(s.c[0], s.c[1], s.r, s.a0 * D, (s.a0 + span) * D, false);
  }
}

/** A text, upright in a y-up drawing: outlines (for PDF and SVG) or the browser's text (on screen). */
function drawText(g: G, text: string, at: XY, height: number, rot: number, align: 'left' | 'center' | 'right', asPaths: boolean) {
  g.save();
  g.translate(at[0], at[1]);
  g.rotate(rot * D);
  g.scale(1, -1);
  if (asPaths && fonts.families.size) {
    const t = makeObj('text', 0, 0) as DText;
    t.paras = parasOf(text, { font: 'Noto Sans', size: height / 0.714 });
    const lay = layoutText(fonts, null, t);
    const w = lay.width;
    // The anchor is the first line's baseline (layouts measure from the top of the text).
    g.translate(align === 'center' ? -w / 2 : align === 'right' ? -w : 0, -(lay.lines[0]?.y ?? 0));
    const p = new Path2D();
    for (const gl of lay.glyphs) {
      const d = glyphPath(fonts, gl);
      if (d) p.addPath(new Path2D(d), new DOMMatrix(glyphMatrix(gl)));
    }
    g.fill(p);
  } else {
    g.font = `${height / 0.714}px "Noto Sans", sans-serif`;
    g.textAlign = align;
    g.textBaseline = 'alphabetic';
    g.fillText(text, 0, 0);
  }
  g.restore();
}

function arrow(g: G, tip: XY, from: XY, size: number) {
  const a = Math.atan2(from[1] - tip[1], from[0] - tip[0]);
  g.beginPath();
  g.moveTo(tip[0], tip[1]);
  g.lineTo(tip[0] + size * Math.cos(a + 0.3), tip[1] + size * Math.sin(a + 0.3));
  g.lineTo(tip[0] + size * Math.cos(a - 0.3), tip[1] + size * Math.sin(a - 0.3));
  g.closePath();
  g.fill();
}

function drawDim(g: G, e: Extract<DraftEntity, { type: 'dim' }>, d: MechDrawing, L: Look) {
  const st = d.dimStyle ?? { textHeight: 3.5, arrow: 3, decimals: 1 };
  const v = dimValue(e);
  const txt = e.text ?? (e.kind === 'radius' ? `R${+v.toFixed(st.decimals)}` : e.kind === 'diameter' ? `Ø${+v.toFixed(st.decimals)}` : e.kind === 'angle' ? `${+v.toFixed(st.decimals)}°` : `${+v.toFixed(st.decimals)}`);
  const ln = (a: XY, b: XY) => { g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); };
  if (e.kind === 'linear' || e.kind === 'aligned') {
    const [a, b, t] = e.pts;
    let p1: XY, p2: XY;
    if (e.kind === 'linear') {
      if (e.horizontal) { p1 = [a[0], t[1]]; p2 = [b[0], t[1]]; } else { p1 = [t[0], a[1]]; p2 = [t[0], b[1]]; }
    } else {
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      const n: XY = [-dy / l, dx / l];
      const off = (t[0] - a[0]) * n[0] + (t[1] - a[1]) * n[1];
      p1 = [a[0] + n[0] * off, a[1] + n[1] * off]; p2 = [b[0] + n[0] * off, b[1] + n[1] * off];
    }
    ln(a, p1); ln(b, p2); ln(p1, p2);
    arrow(g, p1, p2, st.arrow); arrow(g, p2, p1, st.arrow);
    const ang = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) / D;
    const up = ang > 90 || ang <= -90 ? ang + 180 : ang;
    const m: XY = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    const nx = -Math.sin(up * D), ny = Math.cos(up * D);
    drawText(g, txt, [m[0] + nx * 1, m[1] + ny * 1], st.textHeight, up, 'center', L.textAsPaths);
  } else if (e.kind === 'radius' || e.kind === 'diameter') {
    const [c, p, t] = e.pts;
    const far: XY = e.kind === 'diameter' ? [2 * c[0] - p[0], 2 * c[1] - p[1]] : c;
    ln(far, p); ln(p, t);
    arrow(g, p, far, st.arrow);
    if (e.kind === 'diameter') arrow(g, far, p, st.arrow);
    drawText(g, txt, [t[0] + 1, t[1] + 1], st.textHeight, 0, 'left', L.textAsPaths);
  } else if (e.kind === 'angle') {
    const [c, p1, p2, t] = e.pts;
    const r = Math.hypot(t[0] - c[0], t[1] - c[1]);
    let a1 = Math.atan2(p1[1] - c[1], p1[0] - c[0]), a2 = Math.atan2(p2[1] - c[1], p2[0] - c[0]);
    if ((((a2 - a1) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) > Math.PI) [a1, a2] = [a2, a1];
    g.beginPath();
    g.arc(c[0], c[1], r, a1, a2, false);
    g.stroke();
    const e1: XY = [c[0] + r * Math.cos(a1), c[1] + r * Math.sin(a1)], e2: XY = [c[0] + r * Math.cos(a2), c[1] + r * Math.sin(a2)];
    ln(p1, e1); ln(p2, e2);
    drawText(g, txt, t, st.textHeight, 0, 'center', L.textAsPaths);
  }
}

function drawHatch(g: G, e: Extract<DraftEntity, { type: 'hatch' }>, L: Look) {
  g.save();
  const clip = new Path2D();
  for (const l of e.loops) { l.forEach((p, i) => (i ? clip.lineTo(p[0], p[1]) : clip.moveTo(p[0], p[1]))); clip.closePath(); }
  if (e.pattern === 'solid') { g.fill(clip, 'evenodd'); g.restore(); return; }
  g.clip(clip, 'evenodd');
  const b = bbox([{ id: 'x', layer: '0', type: 'polyline', pts: e.loops.flat(), closed: true }]);
  if (!b) { g.restore(); return; }
  const [lo, hi] = b;
  const step = 3 * e.scale, diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1]);
  const c: XY = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
  g.lineWidth = 0.13;
  const family = (ang: number, sp: number) => {
    const ux = Math.cos(ang * D), uy = Math.sin(ang * D);
    g.beginPath();
    for (let s = -diag; s <= diag; s += sp) {
      const ox = c[0] - uy * s, oy = c[1] + ux * s;
      g.moveTo(ox - ux * diag, oy - uy * diag);
      g.lineTo(ox + ux * diag, oy + uy * diag);
    }
    g.stroke();
  };
  if (e.pattern === 'lines') family(e.angle, step);
  else if (e.pattern === 'cross') { family(e.angle, step); family(e.angle + 90, step); }
  else if (e.pattern === 'brick') {
    family(0, step * 2);
    g.beginPath();
    for (let y = lo[1] - step * 2; y < hi[1]; y += step * 2) for (let x = lo[0] - step * 4; x < hi[0]; x += step * 4) {
      const off = Math.round((y - lo[1]) / (step * 2)) % 2 ? step * 2 : 0;
      g.moveTo(x + off, y); g.lineTo(x + off, y + step * 2);
    }
    g.stroke();
  } else {
    for (let y = lo[1]; y < hi[1]; y += step) for (let x = lo[0]; x < hi[0]; x += step) { g.beginPath(); g.arc(x, y, 0.2 * e.scale, 0, 2 * Math.PI); g.fill(); }
  }
  void L;
  g.restore();
}

function drawEntity(g: G, e: DraftEntity, d: MechDrawing, L: Look, depth = 0) {
  const layer = L.layerOf(e);
  if (layer && !layer.visible) return;
  const on = L.selected.has(e.id), hov = L.hover === e.id;
  const colour = L.print ? '#000000' : on ? '#58a6ff' : hov ? '#f0883e' : layer?.color ?? '#e6edf3';
  g.strokeStyle = colour;
  g.fillStyle = colour;
  g.lineWidth = L.print ? Math.max(0.13, layer?.lineweight ?? 0.25) : Math.max(1 / L.k, ((layer?.lineweight ?? 0.25) >= 0.5 ? 2 : 1) / L.k);
  g.setLineDash((DASH[layer?.linetype ?? 'continuous'] ?? []).map((x) => x * (L.print ? 1 : Math.max(1, 1 / L.k / 0.2))));
  switch (e.type) {
    case 'text': drawText(g, e.text, e.at, e.height, e.rot, e.align ?? 'left', L.textAsPaths); return;
    case 'dim': g.setLineDash([]); drawDim(g, e, d, L); return;
    case 'hatch': drawHatch(g, e, L); return;
    case 'insert': if (depth < 4) for (const x of insertEntities(e)) drawEntity(g, { ...x, layer: x.layer === '0' ? e.layer : x.layer }, d, L, depth + 1); return;
    case 'view': {
      const part = (doc.value?.mechanics ?? []).find((x) => x.id === e.source && x.kind === 'part') as MechPart | undefined;
      if (!part) return;
      const v = views.value.get(viewKey(part, e.dir));
      if (!v) { void ensureView(part, e.dir); return; }
      g.save();
      g.translate(e.at[0], e.at[1]);
      // Projections come y down: flip them up.
      g.scale(e.scale, -e.scale);
      g.lineWidth = (L.print ? 0.5 : 1.5 / L.k) / e.scale;
      g.setLineDash([]);
      // Printing records paths: they are made again from their data (screen paths are kept).
      const paths = (list: Path2D[], data: string[]) => (L.print ? data.map((dd) => new Path2D(dd)) : list);
      // Hidden edges first, so that visible edges in front of them (a hole's far rim under its near one) stay solid.
      if (e.hidden) {
        g.save();
        g.strokeStyle = L.print ? '#000000' : on ? '#58a6ff' : '#8b949e';
        g.lineWidth = (L.print ? 0.25 : 1 / L.k) / e.scale;
        g.setLineDash([2.5 / e.scale, 1.25 / e.scale]);
        for (const p of paths(v.hidden, v.hiddenD)) g.stroke(p);
        g.restore();
      }
      for (const p of paths(v.visible, v.visibleD)) g.stroke(p);
      g.restore();
      if (!L.print) drawText(g, `${part.name} — ${e.dir}, ${e.scale}:1`, [e.at[0], e.at[1] - 8 / L.k * 1.2 - 4], 2.5, 0, 'left', false);
      return;
    }
    case 'bom': {
      const asm = (doc.value?.mechanics ?? []).find((x) => x.id === e.source && x.kind === 'assembly') as MechAssembly | undefined;
      if (!asm) return;
      const parts = (doc.value?.mechanics ?? []).filter((x) => x.kind === 'part') as MechPart[];
      const rows: string[][] = [['ITEM', 'PART', 'QTY', 'MATERIAL']];
      parts.filter((p) => asm.components.some((c) => c.part === p.id)).forEach((p, i) => rows.push([String(i + 1), p.name, String(asm.components.filter((c) => c.part === p.id).length), p.material.name]));
      const h = e.height * 2, widths = [12, 60, 14, 40];
      g.setLineDash([]);
      rows.forEach((r, ri) => {
        let x = e.at[0];
        const y = e.at[1] - ri * h;
        r.forEach((cell, ci) => { g.strokeRect(x, y - h, widths[ci], h); drawText(g, cell, [x + 1.5, y - h + 0.3 * h], e.height, 0, 'left', L.textAsPaths); x += widths[ci]; });
      });
      return;
    }
  }
  g.beginPath();
  if (e.type === 'ellipse') g.ellipse(e.c[0], e.c[1], e.rx, e.ry, e.rot * D, 0, 2 * Math.PI);
  else if (e.type === 'spline') catmull(e.pts, !!e.closed).forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
  else for (const s of segments(e)) strokeSeg(g, s);
  g.stroke();
}

function drawSheet(g: G, d: MechDrawing, L: Look) {
  const s = d.sheet;
  if (!s) return;
  g.save();
  g.setLineDash([]);
  g.strokeStyle = L.print ? '#000' : '#6e7681';
  g.fillStyle = g.strokeStyle;
  g.lineWidth = L.print ? 0.5 : 1 / L.k;
  g.strokeRect(0, 0, s.w, s.h);
  g.lineWidth = L.print ? 0.7 : 1.5 / L.k;
  g.strokeRect(10, 10, s.w - 20, s.h - 20);
  // Title block, bottom right: 180 × 32.
  const x0 = s.w - 10 - 180, y0 = 10;
  g.strokeRect(x0, y0, 180, 32);
  g.lineWidth = L.print ? 0.35 : 1 / L.k;
  for (const [x, y, w, h] of [[x0, y0 + 16, 180, 0], [x0 + 110, y0, 0, 16], [x0 + 145, y0, 0, 16]] as number[][]) { g.beginPath(); g.moveTo(x, y); g.lineTo(x + w, y + h); g.stroke(); }
  const t = (text: string, x: number, y: number, h: number) => drawText(g, text, [x, y], h, 0, 'left', L.textAsPaths);
  t(s.title || d.name, x0 + 3, y0 + 21, 6);
  t(`Drawn by: ${s.drawnBy || '—'}`, x0 + 3, y0 + 9, 2.5);
  t(`Date: ${s.date || new Date().toISOString().slice(0, 10)}`, x0 + 3, y0 + 3, 2.5);
  t(`Scale ${s.scale}`, x0 + 113, y0 + 6, 2.5);
  t(`No. ${s.number || '—'}`, x0 + 148, y0 + 6, 2.5);
  t(`Units: ${d.unit}`, x0 + 113, y0 + 1.5, 1.8);
  g.restore();
}

/** The drawing as vector prims (for PDF and SVG), its sheet (or its extents) on one page. */
async function recordDrawing(d: MechDrawing) {
  await prepareFonts();
  const ents = d.entities;
  for (const e of ents) if (e.type === 'view') { const p = (doc.value?.mechanics ?? []).find((x) => x.id === e.source) as MechPart | undefined; if (p) await ensureView(p, e.dir); }
  const ext = d.sheet ? ([[0, 0], [d.sheet.w, d.sheet.h]] as [XY, XY]) : bbox(ents) ?? ([[0, 0], [210, 297]] as [XY, XY]);
  const [lo, hi] = ext;
  const wmm = hi[0] - lo[0] + (d.sheet ? 0 : 20), hmm = hi[1] - lo[1] + (d.sheet ? 0 : 20);
  const k = 72 / 25.4;
  const W = wmm * k, H = hmm * k;
  const prims = withRecording(() => {
    const rec = new Recorder(W, H, (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; });
    const g = rec as unknown as G;
    g.save();
    g.scale(k, -k);
    g.translate(-(lo[0] - (d.sheet ? 0 : 10)), -(hi[1] + (d.sheet ? 0 : 10)));
    const L: Look = { k: 1, selected: new Set(), hover: null, print: true, layerOf: (e) => d.layers.find((l) => l.id === e.layer), textAsPaths: true };
    drawSheet(g, d, L);
    for (const e of ents) drawEntity(g, e, d, L);
    g.restore();
    return rec.prims;
  });
  return { prims, W, H };
}

async function exportDrawing(kind: 'dxf' | 'pdf' | 'svg') {
  const d = drawing.value;
  if (!d) return;
  const base = d.name.replace(/[^\w\- ]+/g, '').trim() || 'drawing';
  try {
    if (kind === 'dxf') {
      // Views go out as their lines; dimensions as lines and text; blocks exploded.
      const extra = (e: DraftEntity): DraftEntity[] => {
        if (e.type === 'insert') return insertEntities(e);
        if (e.type === 'dim') {
          const v = dimValue(e);
          return [...segments(e).map((s) => ({ id: newId('E'), layer: e.layer, type: 'line' as const, a: (s as any).a, b: (s as any).b })), { id: newId('E'), layer: e.layer, type: 'text', at: e.pts[e.pts.length - 1], text: `${+v.toFixed(d.dimStyle?.decimals ?? 1)}`, height: d.dimStyle?.textHeight ?? 3.5, rot: 0 }];
        }
        if (e.type === 'view') {
          const part = (doc.value?.mechanics ?? []).find((x) => x.id === e.source) as MechPart | undefined;
          const v = part && views.value.get(viewKey(part, e.dir));
          if (!v) return [];
          return [...v.visibleD.map((p) => [p, e.layer] as const), ...(e.hidden ? v.hiddenD.map((p) => [p, 'L-hidden'] as const) : [])].flatMap(([dd, layer]) => pathToLines(dd).map(([a, b]) => ({ id: newId('E'), layer, type: 'line' as const, a: [e.at[0] + a[0] * e.scale, e.at[1] - a[1] * e.scale] as XY, b: [e.at[0] + b[0] * e.scale, e.at[1] - b[1] * e.scale] as XY })));
        }
        return [];
      };
      await saveFile(`${base}.dxf`, new Blob([toDxf(d, extra)], { type: 'application/dxf' }), [{ name: 'DXF', ext: ['dxf'] }], 'Export');
    } else {
      const { prims, W, H } = await recordDrawing(d);
      if (kind === 'pdf') {
        const bytes = await writePdf([{ w: W, h: H, k: 1, prims }], { cmyk: false, title: d.name });
        await saveFile(`${base}.pdf`, new Blob([bytes as BlobPart], { type: 'application/pdf' }), [{ name: 'PDF', ext: ['pdf'] }], 'Export');
      } else {
        const svg = await writeSvg({ w: W, h: H, k: 1, prims }, async () => null, d.name);
        await saveFile(`${base}.svg`, new Blob([svg], { type: 'image/svg+xml' }), [{ name: 'SVG', ext: ['svg'] }], 'Export');
      }
    }
  } catch (e) {
    errorToast(e);
  }
}

/** Straight segments of SVG path data with M, L, C, Q, A and Z (curves as short pieces). */
function pathToLines(d: string): [XY, XY][] {
  const out: [XY, XY][] = [];
  const t = d.match(/[MLHVCSQTAZmlhvcsqtaz]|-?[\d.]+(?:e[-+]?\d+)?/g) ?? [];
  let i = 0, cur: XY = [0, 0], start: XY = [0, 0], cmd = '';
  const n = () => Number(t[i++]);
  while (i < t.length) {
    if (/[A-Za-z]/.test(t[i])) cmd = t[i++];
    if (cmd === 'Z' || cmd === 'z') { out.push([cur, start]); cur = start; continue; }
    if (cmd === 'M') { cur = [n(), n()]; start = cur; cmd = 'L'; continue; }
    if (cmd === 'L') { const p: XY = [n(), n()]; out.push([cur, p]); cur = p; continue; }
    if (cmd === 'C') { const c1: XY = [n(), n()], c2: XY = [n(), n()], p: XY = [n(), n()]; let prev = cur; for (let k = 1; k <= 12; k++) { const s = k / 12, u = 1 - s; const q: XY = [u * u * u * cur[0] + 3 * u * u * s * c1[0] + 3 * u * s * s * c2[0] + s * s * s * p[0], u * u * u * cur[1] + 3 * u * u * s * c1[1] + 3 * u * s * s * c2[1] + s * s * s * p[1]]; out.push([prev, q]); prev = q; } cur = p; continue; }
    if (cmd === 'Q') { const c1: XY = [n(), n()], p: XY = [n(), n()]; let prev = cur; for (let k = 1; k <= 10; k++) { const s = k / 10, u = 1 - s; const q: XY = [u * u * cur[0] + 2 * u * s * c1[0] + s * s * p[0], u * u * cur[1] + 2 * u * s * c1[1] + s * s * p[1]]; out.push([prev, q]); prev = q; } cur = p; continue; }
    if (cmd === 'A') { n(); n(); n(); n(); n(); const p: XY = [n(), n()]; out.push([cur, p]); cur = p; continue; }
    i++;
  }
  return out;
}

// ---------------------------------------------------------------- the editor

class DraftCanvas {
  c: HTMLCanvasElement;
  scale = 3; // px per unit
  ox = 60; oy = 0; // screen position of the origin
  private raf = 0;
  mouse: XY | null = null;
  snap: { p: XY; kind: string } | null = null;
  hover: string | null = null;
  private pan: { x: number; y: number; ox: number; oy: number } | null = null;
  private box: { a: XY; b: XY } | null = null;

  constructor(private el: HTMLElement) {
    this.c = document.createElement('canvas');
    this.c.className = 'mk-draft-canvas';
    this.c.tabIndex = 0;
    el.appendChild(this.c);
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(el);
    this.disposers.push(() => ro.disconnect());
    this.c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.c.addEventListener('pointerdown', (e) => this.onDown(e));
    this.c.addEventListener('pointermove', (e) => this.onMove(e));
    this.c.addEventListener('pointerup', (e) => this.onUp(e));
    this.c.addEventListener('contextmenu', (e) => e.preventDefault());
    this.resize();
    this.oy = el.clientHeight - 60;
  }
  private disposers: (() => void)[] = [];
  dispose() { cancelAnimationFrame(this.raf); this.disposers.forEach((f) => f()); this.c.remove(); }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    this.c.width = this.el.clientWidth * dpr;
    this.c.height = this.el.clientHeight * dpr;
    this.c.style.width = `${this.el.clientWidth}px`;
    this.c.style.height = `${this.el.clientHeight}px`;
    this.draw();
  }
  toWorld(sx: number, sy: number): XY { return [(sx - this.ox) / this.scale, (this.oy - sy) / this.scale]; }
  toScreen(p: XY): XY { return [this.ox + p[0] * this.scale, this.oy - p[1] * this.scale]; }
  private local(e: { clientX: number; clientY: number }): [number, number] { const r = this.c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  fit() {
    const d = drawing.value;
    if (!d) return;
    const b = d.sheet ? ([[0, 0], [d.sheet.w, d.sheet.h]] as [XY, XY]) : bbox(d.entities) ?? ([[0, 0], [200, 150]] as [XY, XY]);
    const w = Math.max(1, b[1][0] - b[0][0]), h = Math.max(1, b[1][1] - b[0][1]);
    this.scale = Math.min((this.el.clientWidth - 60) / w, (this.el.clientHeight - 60) / h);
    this.ox = 30 - b[0][0] * this.scale + ((this.el.clientWidth - 60) - w * this.scale) / 2;
    this.oy = this.el.clientHeight - 30 + b[0][1] * this.scale - ((this.el.clientHeight - 60) - h * this.scale) / 2;
    this.draw();
  }

  /** The point to use for the pointer: an object snap near it, the grid, or ortho from the last point. */
  snapped(p: XY): XY {
    const tg = toggles.value, d = drawing.value!;
    const tol = 10 / this.scale;
    this.snap = null;
    if (tg.osnap) {
      let best: { p: XY; kind: string; dd: number } | null = null;
      const near = d.entities.filter((e) => distanceTo(e, p) < tol * 3);
      for (const e of near) for (const s of snapPoints(e)) { const dd = Math.hypot(s.p[0] - p[0], s.p[1] - p[1]); if (dd < tol && (!best || dd < best.dd)) best = { p: s.p, kind: s.kind, dd }; }
      // Crossings of the objects near the pointer.
      if (!best) for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) for (const s1 of segments(near[i])) for (const s2 of segments(near[j])) for (const x of intersect(s1, s2)) { const dd = Math.hypot(x[0] - p[0], x[1] - p[1]); if (dd < tol && (!best || dd < best.dd)) best = { p: x, kind: 'int', dd }; }
      if (best) { this.snap = { p: best.p, kind: best.kind }; return best.p; }
    }
    const c = cmd.value;
    const last = c?.pts[c.pts.length - 1];
    if (tg.ortho && last) {
      const dx = p[0] - last[0], dy = p[1] - last[1];
      p = Math.abs(dx) > Math.abs(dy) ? [p[0], last[1]] : [last[0], p[1]];
    }
    if (tg.snap) { const s = gridStep(this.scale); p = [Math.round(p[0] / s) * s, Math.round(p[1] / s) * s]; }
    return p;
  }

  entityAt(p: XY): DraftEntity | null {
    const d = drawing.value!;
    const tol = 6 / this.scale;
    let best: { e: DraftEntity; dd: number } | null = null;
    for (const e of d.entities) {
      const l = d.layers.find((x) => x.id === e.layer);
      if (l && (!l.visible || l.locked)) continue;
      const dd = e.type === 'view' || e.type === 'bom' ? Math.hypot(p[0] - e.at[0], p[1] - e.at[1]) * 0.3 : distanceTo(e, p);
      if (dd < tol && (!best || dd < best.dd)) best = { e, dd };
    }
    return best?.e ?? null;
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    const [sx, sy] = this.local(e);
    const before = this.toWorld(sx, sy);
    this.scale *= Math.exp(-e.deltaY * 0.0015);
    this.scale = Math.min(1e4, Math.max(1e-3, this.scale));
    this.ox = sx - before[0] * this.scale;
    this.oy = sy + before[1] * this.scale;
    this.draw();
  }
  private onDown(e: PointerEvent) {
    this.c.focus();
    const [sx, sy] = this.local(e);
    if (e.button === 1 || (e.button === 0 && e.altKey)) { this.pan = { x: sx, y: sy, ox: this.ox, oy: this.oy }; return; }
    if (e.button === 2) {
      const c = cmd.value;
      if (c && (c.step.startsWith('Select') || c.name === 'HATCH')) finishSelection();
      else endCommand();
      return;
    }
    const p = this.toWorld(sx, sy);
    const c = cmd.value;
    if (c && !c.step.startsWith('Select')) { pointInput(this.snapped(p)); this.draw(); return; }
    const hit = this.entityAt(p);
    if (hit) {
      const s = new Set(e.shiftKey || c ? sel.value : []);
      if (s.has(hit.id) && e.shiftKey) s.delete(hit.id); else s.add(hit.id);
      sel.value = s;
    } else this.box = { a: p, b: p };
    this.draw();
  }
  private onMove(e: PointerEvent) {
    const [sx, sy] = this.local(e);
    if (this.pan) { this.ox = this.pan.ox + sx - this.pan.x; this.oy = this.pan.oy + sy - this.pan.y; this.draw(); return; }
    const p = this.toWorld(sx, sy);
    this.mouse = cmd.value && !cmd.value.step.startsWith('Select') ? this.snapped(p) : p;
    if (this.box) this.box.b = p;
    const h = this.entityAt(p);
    this.hover = h?.id ?? null;
    this.draw();
  }
  private onUp(e: PointerEvent) {
    this.pan = null;
    if (this.box) {
      const { a, b } = this.box;
      this.box = null;
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) * this.scale > 4) {
        // Left to right: wholly inside; right to left: touching (crossing).
        const crossing = b[0] < a[0];
        const lo: XY = [Math.min(a[0], b[0]), Math.min(a[1], b[1])], hi: XY = [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
        const s = new Set(e.shiftKey || cmd.value ? sel.value : []);
        for (const en of drawing.value!.entities) {
          const bb = bbox([en]) ?? (('at' in en) ? [en.at, en.at] as [XY, XY] : null);
          if (!bb) continue;
          const inside = bb[0][0] >= lo[0] && bb[0][1] >= lo[1] && bb[1][0] <= hi[0] && bb[1][1] <= hi[1];
          const touch = bb[0][0] <= hi[0] && bb[1][0] >= lo[0] && bb[0][1] <= hi[1] && bb[1][1] >= lo[1];
          if (crossing ? touch : inside) s.add(en.id);
        }
        sel.value = s;
      } else if (!e.shiftKey && !cmd.value) sel.value = new Set();
      this.draw();
    }
  }

  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); });
  }

  private paint() {
    const d = drawing.value;
    const g = this.c.getContext('2d')!;
    const dpr = window.devicePixelRatio || 1;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#0d1117';
    g.fillRect(0, 0, this.c.width, this.c.height);
    if (!d) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Grid.
    if (toggles.value.grid) {
      const s = gridStep(this.scale);
      const [x0, y1] = this.toWorld(0, 0), [x1, y0] = this.toWorld(this.el.clientWidth, this.el.clientHeight);
      g.fillStyle = '#30363d';
      for (let x = Math.floor(x0 / s) * s; x < x1; x += s) for (let y = Math.floor(y0 / s) * s; y < y1; y += s) { const [px, py] = this.toScreen([x, y]); g.fillRect(px - 0.5, py - 0.5, 1, 1); }
    }
    g.save();
    g.translate(this.ox, this.oy);
    g.scale(this.scale, -this.scale);
    const L: Look = { k: this.scale, selected: sel.value, hover: this.hover, print: false, layerOf: (e) => d.layers.find((l) => l.id === e.layer), textAsPaths: false };
    drawSheet(g, d, L);
    for (const e of d.entities) drawEntity(g, e, d, L);
    // The command's rubber band.
    const c = cmd.value, m = this.mouse;
    if (c && m && !c.step.startsWith('Select')) {
      g.strokeStyle = '#58a6ff';
      g.lineWidth = 1 / this.scale;
      g.setLineDash([4 / this.scale, 3 / this.scale]);
      const last = c.pts[c.pts.length - 1];
      g.beginPath();
      if (c.name === 'RECTANG' && last) { g.rect(last[0], last[1], m[0] - last[0], m[1] - last[1]); }
      else if ((c.name === 'CIRCLE' || (c.name === 'POLYGON' && c.pts.length)) && last) { g.arc(last[0], last[1], Math.hypot(m[0] - last[0], m[1] - last[1]), 0, 2 * Math.PI); }
      else if (last) { g.moveTo(last[0], last[1]); g.lineTo(m[0], m[1]); }
      g.stroke();
      g.setLineDash([]);
    }
    g.restore();
    // Snap marker and cursor.
    if (this.snap) {
      const [x, y] = this.toScreen(this.snap.p);
      g.strokeStyle = '#d29922';
      g.lineWidth = 1.5;
      g.strokeRect(x - 5, y - 5, 10, 10);
      g.fillStyle = '#d29922';
      g.font = '10px "JetBrains Mono", monospace';
      g.fillText(this.snap.kind, x + 8, y - 8);
    }
    if (this.box) {
      const [ax, ay] = this.toScreen(this.box.a), [bx, by] = this.toScreen(this.box.b);
      g.fillStyle = bx < ax ? 'rgba(63,185,80,0.12)' : 'rgba(88,166,255,0.12)';
      g.strokeStyle = bx < ax ? '#3fb950' : '#58a6ff';
      g.setLineDash(bx < ax ? [4, 3] : []);
      g.fillRect(ax, ay, bx - ax, by - ay);
      g.strokeRect(ax, ay, bx - ax, by - ay);
      g.setLineDash([]);
    }
    if (this.mouse) {
      const [x, y] = this.toScreen(this.mouse);
      g.strokeStyle = '#8b949e';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x - 14, y); g.lineTo(x + 14, y); g.moveTo(x, y - 14); g.lineTo(x, y + 14);
      g.stroke();
    }
  }
}

function gridStep(scale: number) {
  const want = 20 / scale;
  const p = 10 ** Math.floor(Math.log10(want));
  return [1, 2, 5, 10].map((k) => k * p).find((s) => s >= want) ?? 10 * p;
}

function Layers() {
  const d = drawing.value!;
  const set = (id: string, patch: Partial<DraftLayer>) => change<MechDrawing>((x) => { const l = x.layers.find((y) => y.id === id); if (l) Object.assign(l, patch); }, `layer-${id}`);
  return (
    <div>
      <div class="mk-bsec">Layers</div>
      {d.layers.map((l) => (
        <div key={l.id} class={`mk-bitem ${current.value === l.id ? 'on' : ''}`} onClick={() => (current.value = l.id)} onDblClick={async () => { const n = await promptBox('Layer name', l.name); if (n) set(l.id, { name: n }); }}>
          <input type="color" value={l.color} onClick={(e) => e.stopPropagation()} onInput={(e) => set(l.id, { color: e.currentTarget.value })} style={{ width: '18px', height: '16px', padding: 0, border: 'none' }} />
          <span class="grow">{l.name}</span>
          <select class="tiny" value={l.linetype} onClick={(e) => e.stopPropagation()} onChange={(e) => set(l.id, { linetype: e.currentTarget.value as DraftLayer['linetype'] })}>{['continuous', 'dashed', 'center', 'hidden'].map((t) => <option key={t} value={t}>{t.slice(0, 4)}</option>)}</select>
          <button class="icon ghost tiny" title={l.visible ? 'Hide' : 'Show'} onClick={(e) => { e.stopPropagation(); set(l.id, { visible: !l.visible }); }}>{l.visible ? '👁' : '◌'}</button>
          <button class="icon ghost tiny" title={l.locked ? 'Unlock' : 'Lock'} onClick={(e) => { e.stopPropagation(); set(l.id, { locked: !l.locked }); }}>{l.locked ? '🔒' : '🔓'}</button>
        </div>
      ))}
      <button class="small" onClick={() => change<MechDrawing>((x) => void x.layers.push({ id: newId('L'), name: `Layer ${x.layers.length}`, color: '#e6edf3', visible: true, locked: false, lineweight: 0.25, linetype: 'continuous' }))}>＋ Layer</button>
      {sel.value.size > 0 && (
        <div class="mk-asm-panel">
          <div class="small">{sel.value.size} selected</div>
          <div class="mk-row"><span>Layer</span><Select value="" options={[['', 'Move to…'], ...d.layers.map((l) => [l.id, l.name] as [string, string])]} onChange={(v) => v && change<MechDrawing>((x) => { for (const e of x.entities) if (sel.value.has(e.id)) e.layer = v; })} /></div>
        </div>
      )}
    </div>
  );
}

function SheetPanel() {
  const d = drawing.value!;
  const s = d.sheet;
  const set = (patch: Partial<NonNullable<MechDrawing['sheet']>>) => change<MechDrawing>((x) => void (x.sheet = { ...(x.sheet ?? { w: 420, h: 297, title: x.name, drawnBy: '', scale: '1:1', number: '' }), ...patch }), 'sheet');
  return (
    <div>
      <div class="mk-bsec">Sheet</div>
      <div class="mk-row"><span>Size</span><Select value={s ? `${s.w}x${s.h}` : ''} options={[['', 'None'], ['297x210', 'A4'], ['420x297', 'A3'], ['594x420', 'A2'], ['841x594', 'A1'], ['279.4x215.9', 'Letter']]} onChange={(v) => { if (!v) change<MechDrawing>((x) => void delete x.sheet); else { const [w, h] = v.split('x').map(Number); set({ w, h }); } }} /></div>
      {s && <>
        <div class="mk-row"><span>Title</span><input value={s.title} onInput={(e) => set({ title: e.currentTarget.value })} /></div>
        <div class="mk-row"><span>Drawn by</span><input value={s.drawnBy} onInput={(e) => set({ drawnBy: e.currentTarget.value })} /></div>
        <div class="mk-row"><span>Scale</span><input value={s.scale} onInput={(e) => set({ scale: e.currentTarget.value })} /></div>
        <div class="mk-row"><span>Number</span><input value={s.number} onInput={(e) => set({ number: e.currentTarget.value })} /></div>
      </>}
    </div>
  );
}

const TOOLS: [string, string, string][] = [
  ['LINE', '╱', 'Line (L)'], ['PLINE', '⌇', 'Polyline (PL)'], ['RECTANG', '▭', 'Rectangle (REC)'], ['CIRCLE', '◯', 'Circle (C)'], ['ARC', '◠', 'Arc (A)'], ['POLYGON', '⬡', 'Polygon (POL)'], ['ELLIPSE', '⬭', 'Ellipse (EL)'], ['SPLINE', '∿', 'Spline (SPL)'], ['TEXT', 'A', 'Text (T)'], ['HATCH', '▨', 'Hatch (H)'],
];
const MODIFY: [string, string, string][] = [
  ['MOVE', '✥', 'Move (M)'], ['COPY', '⧉', 'Copy (CO)'], ['ROTATE', '⟳', 'Rotate (RO)'], ['SCALE', '⤢', 'Scale (SC)'], ['MIRROR', '⇋', 'Mirror (MI)'], ['OFFSET', '⫽', 'Offset (O)'], ['TRIM', '✂', 'Trim (TR)'], ['EXTEND', '⇥', 'Extend (EX)'], ['FILLET', '◜', 'Fillet (F)'], ['ARRAY', '⁘', 'Array (AR)'], ['EXPLODE', '✳', 'Explode (X)'], ['ERASE', '✕', 'Erase (E)'],
];
const ANNOTATE: [string, string, string][] = [['DIMLINEAR', '↔', 'Linear (DLI)'], ['DIMALIGNED', '⤡', 'Aligned (DAL)'], ['DIMRADIUS', 'R', 'Radius (DRA)'], ['DIMDIAMETER', 'Ø', 'Diameter (DDI)'], ['DIMANGULAR', '∠', 'Angle (DAN)'], ['DIST', '📏', 'Measure (DI)']];

export function DrawingEditor() {
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<DraftCanvas | null>(null);
  const d = drawing.value!;
  useEffect(() => {
    const v = new DraftCanvas(ref.current!);
    setView(v);
    (window as any).__draftView = v;
    entityAt = (p) => v.entityAt(p);
    zoomExtents = () => v.fit();
    setTimeout(() => v.fit(), 30);
    void prepareFonts();
    const stops = [effect(() => { void drawing.value; void sel.value; void cmd.value; void views.value; void toggles.value; v.draw(); })];
    return () => { stops.forEach((s) => s()); v.dispose(); cmd.value = null; sel.value = new Set(); };
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t?.closest?.('.mk-modal') || (t?.closest?.('input,select,textarea') && t !== inputRef.current)) return;
      if (e.key === 'F3') { e.preventDefault(); toggles.value = { ...toggles.value, osnap: !toggles.value.osnap }; return; }
      if (e.key === 'F7') { e.preventDefault(); toggles.value = { ...toggles.value, grid: !toggles.value.grid }; return; }
      if (e.key === 'F8') { e.preventDefault(); toggles.value = { ...toggles.value, ortho: !toggles.value.ortho }; return; }
      if (e.key === 'F9') { e.preventDefault(); toggles.value = { ...toggles.value, snap: !toggles.value.snap }; return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') { endCommand(); sel.value = new Set(); if (inputRef.current) inputRef.current.value = ''; e.preventDefault(); return; }
      if ((e.key === 'Delete') && sel.value.size && !cmd.value) { replaceEntities([...sel.value], []); sel.value = new Set(); e.preventDefault(); return; }
      // Typing goes to the command line.
      if (t !== inputRef.current && (e.key.length === 1 || e.key === 'Enter' || e.key === ' ')) {
        inputRef.current?.focus();
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); commandInput(inputRef.current?.value ?? '', view?.mouse ?? null); if (inputRef.current) inputRef.current.value = ''; }
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [view]);
  const run = (name: string) => { startCommand(name); view?.c.focus(); };
  const partsList = (doc.value?.mechanics ?? []).filter((x) => x.kind === 'part') as MechPart[];
  const asms = (doc.value?.mechanics ?? []).filter((x) => x.kind === 'assembly') as MechAssembly[];
  const [viewOpt, setViewOpt] = useState<{ source: string; dir: string; scale: number }>({ source: '', dir: 'front', scale: 1 });
  const importDxf = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.dxf';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      try {
        const r = fromDxf(await f.text());
        change<MechDrawing>((x) => {
          for (const l of r.layers) if (!x.layers.some((y) => y.name === l.name)) x.layers.push(l);
          const byName = new Map(x.layers.map((l) => [l.name, l.id]));
          const idOf = new Map(r.layers.map((l) => [l.id, byName.get(l.name) ?? '0']));
          x.entities.push(...r.entities.map((e) => ({ ...e, layer: idOf.get(e.layer) ?? '0' })));
        });
        status.value = `${r.entities.length} objects read${r.skipped ? `, ${r.skipped} left out` : ''}`;
        setTimeout(() => view?.fit(), 50);
      } catch (e) {
        errorToast(e);
      }
    };
    input.click();
  };
  return (
    <div class="mk-part">
      <div class="mk-ribbon"><div class="mk-groups">
        <div class="mk-group"><div class="mk-group-tools">{TOOLS.map(([c, i, l]) => <button key={c} class={`mk-tool ${cmd.value?.name === c ? 'on' : ''}`} data-tool={c} title={l} onClick={() => run(c)}><span class="mk-ico">{i}</span><span class="mk-lbl">{l.split(' (')[0]}</span></button>)}</div><div class="mk-group-title">DRAW</div></div>
        <div class="mk-group"><div class="mk-group-tools">{MODIFY.map(([c, i, l]) => <button key={c} class={`mk-tool ${cmd.value?.name === c ? 'on' : ''}`} data-tool={c} title={l} onClick={() => run(c)}><span class="mk-ico">{i}</span><span class="mk-lbl">{l.split(' (')[0]}</span></button>)}</div><div class="mk-group-title">MODIFY</div></div>
        <div class="mk-group"><div class="mk-group-tools">{ANNOTATE.map(([c, i, l]) => <button key={c} class={`mk-tool ${cmd.value?.name === c ? 'on' : ''}`} data-tool={c} title={l} onClick={() => run(c)}><span class="mk-ico">{i}</span><span class="mk-lbl">{l.split(' (')[0]}</span></button>)}</div><div class="mk-group-title">ANNOTATE</div></div>
        <div class="mk-group"><div class="mk-group-tools">
          <button class="mk-tool" data-tool="Block" title="Block (B): name, objects, base point" onClick={() => run('BLOCK')}><span class="mk-ico">⧈</span><span class="mk-lbl">Block</span></button>
          <button class="mk-tool" data-tool="Insert" title="Insert a block (I)" disabled={!d.blocks.length} onClick={() => run('INSERT')}><span class="mk-ico">⤓</span><span class="mk-lbl">Insert</span></button>
        </div><div class="mk-group-title">BLOCKS</div></div>
        <div class="mk-group"><div class="mk-group-tools">
          <button class="mk-tool" data-tool="DXF in" onClick={importDxf}><span class="mk-ico">⇩</span><span class="mk-lbl">DXF in</span></button>
          <button class="mk-tool" data-tool="DXF" onClick={() => exportDrawing('dxf')}><span class="mk-ico">⇪</span><span class="mk-lbl">DXF</span></button>
          <button class="mk-tool" data-tool="PDF" onClick={() => exportDrawing('pdf')}><span class="mk-ico">⇪</span><span class="mk-lbl">PDF</span></button>
          <button class="mk-tool" data-tool="SVG" onClick={() => exportDrawing('svg')}><span class="mk-ico">⇪</span><span class="mk-lbl">SVG</span></button>
        </div><div class="mk-group-title">FILE</div></div>
        <div class="grow" />
        <div class="mk-group"><div class="mk-group-tools"><button class="mk-tool" onClick={() => view?.fit()}><span class="mk-ico">⤢</span><span class="mk-lbl">Extents</span></button></div><div class="mk-group-title">VIEW</div></div>
      </div></div>
      <div class="mk-main">
        <div class="mk-draft-side">
          <Layers />
          <div class="mk-bsec">Views of parts</div>
          <div class="mk-row"><span>Part</span><Select value={viewOpt.source} options={[['', partsList.length ? 'Choose…' : 'No parts yet'], ...partsList.map((p) => [p.id, p.name] as [string, string])]} onChange={(v) => setViewOpt({ ...viewOpt, source: v })} /></div>
          <div class="mk-row"><span>Direction</span><Select value={viewOpt.dir} options={['front', 'top', 'right', 'left', 'back', 'bottom', 'iso'].map((x) => [x, x] as [string, string])} onChange={(v) => setViewOpt({ ...viewOpt, dir: v })} /></div>
          <div class="mk-row"><span>Scale</span><Select value={String(viewOpt.scale)} options={[['0.1', '1:10'], ['0.2', '1:5'], ['0.5', '1:2'], ['1', '1:1'], ['2', '2:1'], ['5', '5:1']]} onChange={(v) => setViewOpt({ ...viewOpt, scale: Number(v) })} /></div>
          <button class="small" disabled={!viewOpt.source} onClick={() => { startCommand('VIEW'); const c = cmd.value!; c.data = { ...c.data, ...viewOpt }; prompt.value = 'VIEW: Where (click)'; }}>Place the view</button>
          {asms.length > 0 && <>
            <div class="mk-bsec">Parts list</div>
            <Select value="" options={[['', 'Place the list of…'], ...asms.map((a) => [a.id, a.name] as [string, string])]} onChange={(v) => { if (!v) return; startCommand('BOM'); cmd.value!.data.source = v; prompt.value = 'BOM: Where (click)'; }} />
          </>}
          <SheetPanel />
        </div>
        <div class="mk-centre">
          <div class="mk-view" ref={ref} />
          <div class="mk-status">{status.value}</div>
        </div>
      </div>
      <div class="mk-cmdline">
        <span class="mk-prompt">{prompt.value}</span>
        <input ref={inputRef} class="mk-cmd" spellcheck={false} placeholder="Type a command (L, C, REC, TR, DLI…) or a value; Enter repeats the last"
          onKeyDown={(e) => {
            if (e.key === 'Enter' || (e.key === ' ' && !(cmd.value?.name === 'TEXT' && stepIndex(cmd.value) === 2))) {
              e.preventDefault();
              e.stopPropagation();
              const v = e.currentTarget.value;
              if (!v && !cmd.value && history.value.length) startCommand(history.value[history.value.length - 1]);
              else commandInput(v, view?.mouse ?? null);
              e.currentTarget.value = '';
            } else if (e.key === 'Escape') { endCommand(); e.currentTarget.value = ''; }
          }} />
        <span class="mk-toggles">
          {(['snap', 'grid', 'ortho', 'osnap'] as const).map((k) => <button key={k} class={`small ${toggles.value[k] ? 'on' : ''}`} title={{ snap: 'F9', grid: 'F7', ortho: 'F8', osnap: 'F3' }[k]} onClick={() => (toggles.value = { ...toggles.value, [k]: !toggles.value[k] })}>{k.toUpperCase()}</button>)}
        </span>
        <span class="small muted">{view?.mouse ? `${+view.mouse[0].toFixed(2)}, ${+view.mouse[1].toFixed(2)} ${d.unit}` : ''}</span>
      </div>
    </div>
  );
}

export { confirmBox };
