// The Replicator COMP: copies of a template operator (or a whole component), one per row of a
// table or a number of them, made while the network runs. Each copy sees `replica` in its
// expressions (index, count, its row by column name), so one template becomes a wall of videos,
// a row of buttons or a field of objects. The copies are shown together.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { defineOp, P, RES_PARAMS, type CookCtx, type CookResult, type Channels } from './types';
import { target, r, topMaterial, bindInputs, SHADER_TOP_SOURCES, topSource } from './tops';
import { pass, fill } from '../live/gl';
import { plain } from './three2';
import type { Op } from '../../shared/model';
import type { NetworkRuntime } from './runtime';

const MAX_COPIES = 256;

/**
 * A copy of an operator and everything in it, with new ids (`rootId` for the top one) and wires
 * kept inside; `sources` gets each copy's original id.
 */
export function cloneOp(template: Op, rootId: string, sources?: Map<string, string>): Op {
  const map = new Map<string, string>();
  const walkIds = (o: Op, id: string) => {
    map.set(o.id, id);
    for (const c of o.children ?? []) walkIds(c, `${id}/${c.id}`);
  };
  walkIds(template, rootId);
  const copy = (o: Op): Op => {
    const c: Op = { ...structuredClone({ ...o, children: undefined }), id: map.get(o.id)! };
    sources?.set(c.id, o.id);
    c.inputs = o.inputs.map((i) => (i && map.has(i) ? map.get(i)! : i));
    if (o.binds) c.binds = Object.fromEntries(Object.entries(o.binds).map(([k, b]) => [k, { ...b, op: map.get(b.op) ?? b.op }]));
    if (o.children) c.children = o.children.map(copy);
    else delete c.children;
    return c;
  };
  return copy(template);
}

const PLACE = 'vec4 top(vec2 uv){ return I0(uv); }';
SHADER_TOP_SOURCES.push({ type: 'replicator:place', source: topSource(PLACE) });
const placeMats: Record<string, THREE.ShaderMaterial> = {};

function placeMat(blend: 'none' | 'over' | 'add'): THREE.ShaderMaterial {
  let m = placeMats[blend];
  if (!m) {
    m = placeMats[blend] = topMaterial(PLACE);
    if (blend === 'over') {
      m.blending = THREE.CustomBlending;
      m.blendSrc = THREE.OneFactor;
      m.blendDst = THREE.OneMinusSrcAlphaFactor;
      m.blendSrcAlpha = THREE.OneFactor;
      m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    } else if (blend === 'add') {
      m.blending = THREE.CustomBlending;
      m.blendSrc = THREE.OneFactor;
      m.blendDst = THREE.OneFactor;
    } else m.blending = THREE.NoBlending;
    m.transparent = blend !== 'none';
  }
  return m;
}

/** Cells of a grid (rows from the top) fitting `n` pictures into w × h with a gap, as GL rectangles. */
export function cells(n: number, w: number, h: number, mode: string, gap: number): [number, number, number, number][] {
  const cols = mode === 'row' ? n : mode === 'column' ? 1 : Math.ceil(Math.sqrt(n));
  const rows = Math.max(1, Math.ceil(n / Math.max(1, cols)));
  const cw = (w - gap * (cols + 1)) / cols, ch = (h - gap * (rows + 1)) / rows;
  return Array.from({ length: n }, (_, i) => {
    const cx = i % cols, cy = Math.floor(i / cols);
    return [gap + cx * (cw + gap), h - (gap + (cy + 1) * ch + cy * gap), cw, ch];
  });
}

function combinePictures(ctx: CookCtx, list: CookResult[]): CookResult {
  const w = ctx.w, h = ctx.h;
  const out = target(ctx.state, w, h);
  const rr = r(ctx);
  const mode = String(ctx.p.combine);
  const bg = new THREE.Color(String(ctx.p.bg || '#000000'));
  const a = Number(ctx.p.bgAlpha ?? 1);
  fill(rr, out, [bg.r * a, bg.g * a, bg.b * a, a]);
  if (mode === 'over' || mode === 'add') {
    const m = placeMat(mode);
    for (const res of mode === 'over' ? [...list].reverse() : list) {
      bindInputs(m, [res]);
      pass.run(rr, m, out);
    }
    return { tex: out.texture, w, h, flip: false };
  }
  const m = placeMat('none');
  const rects = cells(list.length, w, h, mode, Number(ctx.p.gap) || 0);
  list.forEach((res, i) => {
    const [x, y, cw, ch] = rects[i];
    if (cw < 1 || ch < 1) return;
    // Fitted inside its cell.
    const ai = (res.w ?? 1) / (res.h ?? 1), ac = cw / ch;
    const fw = ai > ac ? cw : ch * ai, fh = ai > ac ? cw / ai : ch;
    const rx = Math.round(x + (cw - fw) / 2), ry = Math.round(y + (ch - fh) / 2);
    out.viewport.set(rx, ry, Math.max(1, Math.round(fw)), Math.max(1, Math.round(fh)));
    out.scissor.copy(out.viewport);
    out.scissorTest = true;
    bindInputs(m, [res]);
    pass.run(rr, m, out);
  });
  out.viewport.set(0, 0, w, h);
  out.scissor.set(0, 0, w, h);
  out.scissorTest = false;
  return { tex: out.texture, w, h, flip: false };
}

function combineChannels(ctx: CookCtx, list: Channels[]): Channels {
  if (ctx.p.channels === 'rename') {
    const names: string[] = [], values: Float32Array[] = [];
    list.forEach((c, i) => c.names.forEach((n, k) => {
      names.push(`${n}${i}`);
      values.push(c.values[k]);
    }));
    return { names, values };
  }
  // One sample per copy (ready for instancing).
  const names = [...new Set(list.flatMap((c) => c.names))];
  return { names, values: names.map((n) => Float32Array.from(list.map((c) => c.values[c.names.indexOf(n)]?.[0] ?? 0))) };
}

export function rowsOf(res: CookResult | null | undefined): string[][] {
  return res?.table?.rows ?? (res?.text !== undefined ? res.text.split('\n').map((l) => [l]) : []);
}

defineOp({
  type: 'replicator', family: 'COMP', label: 'Replicator', group: 'Networks', inputs: [0, 1],
  help: 'Copies of a template (an operator or a component beside it), one for each row of a table after the first, or a number of them. In each copy, expressions see replica.index, replica.count and replica.row.<column>. The copies are shown together: pictures in a grid or over each other, channels as one sample per copy, geometry merged, 3D objects in the Render TOP.',
  params: [P.t('template', 'Template (name of an operator beside it)', ''), P.op('table', 'Table (DAT; or wire one in)', 'DAT'), P.i('count', 'Copies (without a table)', 4, 0, MAX_COPIES),
    P.m('combine', 'Pictures', [['grid', 'In a grid'], ['row', 'In a row'], ['column', 'In a column'], ['over', 'Over each other (the first on top)'], ['add', 'Added']]), P.f('gap', 'Gap (pixels)', 0, 0, 200),
    P.c('bg', 'Background', '#000000'), P.f('bgAlpha', 'Background alpha', 1), P.m('channels', 'Channels', [['samples', 'One sample per copy'], ['rename', 'Each copy\'s own (named 0, 1 …)']]), ...RES_PARAMS],
  cook(ctx) {
    const rt = ctx.rt, st = ctx.state.data;
    const tpl = ctx.p.template ? rt.resolve(String(ctx.p.template), ctx.op.id) : undefined;
    if (!tpl || tpl.id === ctx.op.id || rt.virtual.has(tpl.id)) {
      clear(rt, ctx.op.id, st);
      if (ctx.p.template) ctx.state.error = `No operator “${ctx.p.template}” beside the Replicator`;
      return {};
    }
    // The rows: a table (first row: column names), or a number of copies.
    const tableOp = ctx.p.table ? rt.resolve(String(ctx.p.table), ctx.op.id) : undefined;
    const rows = tableOp ? rowsOf(rt.cook(tableOp.id)) : ctx.inputs[0] ? rowsOf(ctx.inputs[0]) : null;
    const head = rows?.[0] ?? [];
    const body = rows ? rows.slice(1) : Array.from({ length: Math.max(0, Math.round(Number(ctx.p.count) || 0)) }, () => [] as string[]);
    const n = Math.min(MAX_COPIES, body.length);
    // Copies are made again when the template changes (its parameters, children or wiring).
    const sig = JSON.stringify(tpl);
    if (st.sig !== sig) {
      clear(rt, ctx.op.id, st);
      st.sig = sig;
    }
    const ids = (st.ids ??= []) as string[];
    const parent = rt.parentOf.get(tpl.id) ?? '';
    while (ids.length > n) rt.dropVirtual(ids.pop()!);
    while (ids.length < n) {
      const id = `${ctx.op.id}~${ids.length}`;
      const sources = new Map<string, string>();
      const c = cloneOp(tpl, id, sources);
      c.name = `${tpl.name}_${ids.length}`;
      rt.addVirtual(c, parent, ctx.op.id, sources);
      ids.push(id);
    }
    const results: CookResult[] = [];
    ids.forEach((id, i) => {
      const row: Record<string, string> = {};
      (body[i] ?? []).forEach((v, k) => {
        row[head[k] || String(k)] = v;
        row[String(k)] = v;
      });
      rt.replicas.set(id, { index: i, count: n, row, name: `${tpl.name}_${i}` });
      const res = rt.cook(id);
      if (res) results.push(res);
    });
    st.count = n;
    if (!results.length) return {};
    const first = results[0];
    if (first.tex) return combinePictures(ctx, results.filter((x) => x.tex));
    if (first.chans) return { chans: combineChannels(ctx, results.map((x) => x.chans!).filter(Boolean)) };
    if (first.geo) {
      const list = results.map((x) => x.geo).filter(Boolean) as THREE.BufferGeometry[];
      const key = list.map((g) => `${g.uuid}:${(g.attributes.position as THREE.BufferAttribute | undefined)?.version ?? 0}`).join(',');
      if (st.geoKey !== key) {
        st.geo?.dispose();
        const parts = list.map(plain);
        st.geo = mergeGeometries(parts) ?? new THREE.BufferGeometry();
        parts.forEach((p) => p.dispose());
        st.geoKey = key;
      }
      return { geo: st.geo };
    }
    if (first.obj !== undefined) {
      const group: THREE.Group = (st.group ??= new THREE.Group());
      group.clear();
      for (const x of results) if (x.obj) group.add(x.obj);
      return { obj: group };
    }
    if (first.table || first.text !== undefined) {
      const all = results.map(rowsOf);
      return { table: { rows: [...(all[0]?.length ? [all[0][0]] : []), ...all.flatMap((t) => t.slice(1))] } };
    }
    return first;
  },
  dispose(st) {
    st.data.geo?.dispose();
  },
  methods: {
    /** The copies (as operators scripts can use). */
    replicas: (rt, op, st) => ((st.data.ids ?? []) as string[]).map((id) => rt.api(rt.byId.get(id)!)).filter(Boolean),
    count: (_rt, _op, st) => st.data.count ?? 0,
  },
});

function clear(rt: NetworkRuntime, _owner: string, st: Record<string, any>) {
  for (const id of (st.ids ?? []) as string[]) rt.dropVirtual(id);
  st.ids = [];
  st.sig = '';
}
