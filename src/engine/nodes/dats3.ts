// Still more DATs (XML, Insert, Reorder, Switch, Join, Aggregate, Info, Errors) and materials
// (Lambert, Physical with clear coat and glass, Line, Depth, Shadow catcher, Sprite).

import * as THREE from 'three';
import { defineOp, P, type CookCtx, type CookResult } from './types';
import { mat, texParam, SIDE, side } from './three';

const num = (v: unknown, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const rowsOf = (r: CookResult | null | undefined): string[][] => r?.table?.rows ?? (r?.text ? r.text.split('\n').map((l) => [l]) : []);
const tableOf = (ctx: CookCtx, i = 0) => rowsOf(ctx.inputs[i]);
const colIndex = (rows: string[][], c: string) => { const n = Number(c); if (String(c).trim() !== '' && Number.isInteger(n)) return n; return (rows[0] ?? []).indexOf(String(c)); };

// ---------------------------------------------------------------- tables

/** XML text → rows: one per element named `tag` (any depth), columns from its attributes and child elements' text. */
export function xmlRows(text: string, tag: string): string[][] {
  if (typeof DOMParser === 'undefined') return [];
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('not valid XML');
  let els = Array.from(doc.getElementsByTagName(tag || '*'));
  if (!tag) {
    // The most repeated element name.
    const count = new Map<string, number>();
    for (const e of els) count.set(e.tagName, (count.get(e.tagName) ?? 0) + 1);
    const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    els = els.filter((e) => e.tagName === best);
  }
  const cols: string[] = [];
  const recs = els.map((e) => {
    const r: Record<string, string> = {};
    for (const a of Array.from(e.attributes)) r[`@${a.name}`] = a.value;
    for (const c of Array.from(e.children)) if (!c.children.length) r[c.tagName] = c.textContent?.trim() ?? '';
    if (!e.children.length) r['#text'] = e.textContent?.trim() ?? '';
    for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
    return r;
  });
  return [cols, ...recs.map((r) => cols.map((c) => r[c] ?? ''))];
}

defineOp({
  type: 'xmldat', family: 'DAT', label: 'XML', group: 'Data', inputs: [1, 1], help: 'XML (an RSS feed, a sensor reply, a catalogue export) in its input as a table: one row per element of a name, columns from attributes and child elements.',
  params: [P.t('tag', 'Element (empty = the most repeated)', '')],
  cook(ctx) {
    const text = ctx.inputs[0]?.text ?? '';
    return { table: { rows: text.trim() ? xmlRows(text, String(ctx.p.tag ?? '').trim()) : [] } };
  },
});

defineOp({
  type: 'insertdat', family: 'DAT', label: 'Insert', group: 'Data', inputs: [1, 1], help: 'Adds a row or a column (values separated by commas) at a position.',
  params: [P.m('what', 'Insert a', [['row', 'Row'], ['col', 'Column']]), P.i('at', 'At position (−1 = at the end)', -1, -1, 100000), P.t('values', 'Values (comma separated)', 'new')],
  cook(ctx) {
    const rows = tableOf(ctx).map((r) => r.slice());
    const vals = String(ctx.p.values ?? '').split(',').map((v) => v.trim());
    const at = Math.round(num(ctx.p.at, -1));
    if (ctx.p.what === 'col') rows.forEach((r, i) => r.splice(at < 0 ? r.length : at, 0, vals[i] ?? vals[vals.length - 1] ?? ''));
    else rows.splice(at < 0 ? rows.length : at, 0, vals);
    return { table: { rows } };
  },
});

defineOp({
  type: 'reorderdat', family: 'DAT', label: 'Reorder', group: 'Data', inputs: [1, 1], help: 'Sorts rows by a column (numbers or text, keeping the header), reverses them, or puts columns in a listed order.',
  params: [P.m('how', 'Order', [['sort', 'Rows by a column'], ['reverse', 'Rows reversed'], ['cols', 'Columns as listed']]), P.t('col', 'Column (name or number)', '0'), P.b('down', 'Largest first', false), P.b('header', 'First row is a header', true), P.t('cols', 'Columns (names or numbers, comma separated)', '')],
  cook(ctx) {
    const rows = tableOf(ctx).map((r) => r.slice());
    const head = ctx.p.header && rows.length ? [rows.shift()!] : [];
    if (ctx.p.how === 'reverse') rows.reverse();
    else if (ctx.p.how === 'cols') {
      const all = [...head, ...rows];
      const want = String(ctx.p.cols ?? '').split(',').map((c) => colIndex(all, c.trim())).filter((i) => i >= 0);
      return { table: { rows: all.map((r) => want.map((i) => r[i] ?? '')) } };
    } else {
      const c = colIndex([...head, ...rows], String(ctx.p.col ?? '0'));
      const numeric = rows.every((r) => r[c] === undefined || r[c] === '' || Number.isFinite(Number(r[c])));
      rows.sort((a, b) => (numeric ? Number(a[c] ?? 0) - Number(b[c] ?? 0) : String(a[c] ?? '').localeCompare(String(b[c] ?? ''))) * (ctx.p.down ? -1 : 1));
    }
    return { table: { rows: [...head, ...rows] } };
  },
});

defineOp({
  type: 'switchdat', family: 'DAT', label: 'Switch', group: 'Routing', inputs: [1, 4], help: 'Passes on one of its inputs (0 = the first), chosen by a number (bind it to a channel).',
  params: [P.i('index', 'Input', 0, 0, 3)],
  cook(ctx) {
    const list = ctx.inputs.filter(Boolean) as CookResult[];
    const r = list[Math.max(0, Math.min(list.length - 1, Math.round(num(ctx.p.index))))];
    return r ? { table: r.table, text: r.text } : { text: '' };
  },
});

defineOp({
  type: 'joindat', family: 'DAT', label: 'Join', group: 'Data', inputs: [2, 2], help: 'Joins two tables on a column both have (like a lookup): each row of the first gets the matching row\'s other columns from the second.',
  params: [P.t('key', 'Column in the first', '0'), P.t('key2', 'Column in the second (empty = same name)', ''), P.b('keep', 'Keep rows without a match', true)],
  cook(ctx) {
    const a = tableOf(ctx, 0), b = tableOf(ctx, 1);
    if (!a.length || !b.length) return { table: { rows: a } };
    const ka = colIndex(a, String(ctx.p.key ?? '0'));
    const kb = String(ctx.p.key2 ?? '').trim() ? colIndex(b, String(ctx.p.key2)) : (b[0] ?? []).indexOf(a[0]?.[ka] ?? '');
    if (ka < 0 || kb < 0) throw new Error('the join column is not in both tables');
    const extra = (b[0] ?? []).map((_, i) => i).filter((i) => i !== kb);
    const index = new Map(b.slice(1).map((r) => [r[kb], r]));
    const rows = [[...a[0], ...extra.map((i) => b[0][i])]];
    for (const r of a.slice(1)) {
      const m = index.get(r[ka]);
      if (!m && !ctx.p.keep) continue;
      rows.push([...r, ...extra.map((i) => m?.[i] ?? '')]);
    }
    return { table: { rows } };
  },
});

defineOp({
  type: 'aggregatedat', family: 'DAT', label: 'Aggregate', group: 'Data', inputs: [1, 1], help: 'Groups rows by a column and counts them, or sums, averages or finds the smallest or largest of another column (visitor counts per exhibit, per hour …).',
  params: [P.t('by', 'Group by column', '0'), P.m('fn', 'Gives', [['count', 'How many rows'], ['sum', 'Sum'], ['avg', 'Average'], ['min', 'Smallest'], ['max', 'Largest']]), P.t('of', 'Of column', '1'), P.b('header', 'First row is a header', true), P.b('sort', 'Largest result first', true)],
  cook(ctx) {
    const rows = tableOf(ctx);
    const head = ctx.p.header && rows.length ? rows[0] : null;
    const body = head ? rows.slice(1) : rows;
    const by = colIndex(rows, String(ctx.p.by ?? '0')), of = colIndex(rows, String(ctx.p.of ?? '1'));
    const groups = new Map<string, number[]>();
    for (const r of body) { const k = r[by] ?? ''; const v = Number(r[of]); (groups.get(k) ?? groups.set(k, []).get(k)!).push(Number.isFinite(v) ? v : NaN); }
    const fn = String(ctx.p.fn);
    const out = [...groups.entries()].map(([k, vs]) => {
      const nums = vs.filter((v) => !Number.isNaN(v));
      const v = fn === 'count' ? vs.length : fn === 'sum' ? nums.reduce((s, x) => s + x, 0) : fn === 'avg' ? (nums.length ? nums.reduce((s, x) => s + x, 0) / nums.length : 0) : fn === 'min' ? Math.min(...nums) : Math.max(...nums);
      return [k, String(Math.round(v * 1e6) / 1e6)];
    });
    if (ctx.p.sort) out.sort((a, b) => Number(b[1]) - Number(a[1]));
    return { table: { rows: [[head?.[by] ?? 'group', fn === 'count' ? 'count' : `${fn} ${head?.[of] ?? ''}`.trim()], ...out] } };
  },
});

defineOp({
  type: 'infodat', family: 'DAT', label: 'Info', group: 'Data', inputs: [0, 0], help: 'Everything about another operator as a table: type, family, size or channels or rows, cook time, error, and its parameters.',
  params: [P.t('op', 'Operator', '')],
  cook(ctx) {
    const o = ctx.rt.resolve(String(ctx.p.op ?? ''), ctx.op.id);
    if (!o) return { table: { rows: [['name', 'value']] } };
    const st = ctx.rt.states.get(o.id);
    const res = st?.result;
    const rows = [['name', 'value'], ['name', o.name], ['type', o.type], ['family', o.family], ['cook ms', (st?.ms ?? 0).toFixed(3)], ['error', st?.error ?? '']];
    if (res?.w) rows.push(['width', String(res.w)], ['height', String(res.h)]);
    if (res?.chans) rows.push(['channels', String(res.chans.names.length)], ['samples', String(res.chans.values[0]?.length ?? 0)]);
    if (res?.table) rows.push(['rows', String(res.table.rows.length)], ['columns', String(res.table.rows[0]?.length ?? 0)]);
    if (res?.geo) rows.push(['points', String(res.geo.attributes.position?.count ?? 0)]);
    const vals = ctx.rt.paramValues(o);
    for (const [k, v] of Object.entries(vals)) rows.push([`par.${k}`, typeof v === 'object' ? JSON.stringify(v) : String(v)]);
    return { table: { rows } };
  },
});

defineOp({
  type: 'errordat', family: 'DAT', label: 'Errors', group: 'Data', inputs: [0, 0], help: 'Every operator of this network that has an error or warning now: name, type and the message (show it on a staff screen).',
  params: [],
  cook(ctx) {
    const rows = [['name', 'type', 'message']];
    for (const [id, st] of ctx.rt.states) {
      if (!st.error || id === ctx.op.id) continue;
      const o = ctx.rt.byId.get(id);
      rows.push([o?.name ?? id, o?.type ?? '', st.error]);
    }
    return { table: { rows } };
  },
});

// ---------------------------------------------------------------- materials

defineOp({
  type: 'lambertmat', family: 'MAT', label: 'Lambert', group: 'Materials', inputs: [0, 0], help: 'A matte lit material (no highlights): cheap and soft.',
  params: [P.c('color', 'Colour', '#cccccc'), P.c('emissive', 'Glow colour', '#000000'), P.op('map', 'Colour map (TOP)', 'TOP'), P.f('alpha', 'Alpha', 1), P.m('side', 'Sides', SIDE)],
  cook: (ctx) => mat(ctx, () => new THREE.MeshLambertMaterial(), (m) => {
    m.color.set(ctx.p.color);
    m.emissive.set(ctx.p.emissive);
    const map = texParam(ctx, 'map');
    if (m.map !== map) { m.map = map; m.needsUpdate = true; }
    m.opacity = num(ctx.p.alpha, 1);
    m.transparent = m.opacity < 1;
    m.side = side(String(ctx.p.side));
  }),
});

defineOp({
  type: 'physicalmat', family: 'MAT', label: 'Physical', group: 'Materials', inputs: [0, 0], help: 'The fullest material: clear coat (car paint), sheen (cloth), iridescence (soap bubbles) and transmission (glass, water) on top of PBR.',
  params: [P.c('color', 'Colour', '#ffffff'), P.f('metal', 'Metalness', 0), P.f('rough', 'Roughness', 0.2), P.f('clearcoat', 'Clear coat', 0), P.f('ccrough', 'Clear coat roughness', 0.1), P.f('sheen', 'Sheen', 0), P.c('sheencolor', 'Sheen colour', '#ffffff'),
    P.f('iridescence', 'Iridescence', 0), P.f('transmission', 'Transmission (glass)', 0), P.f('thickness', 'Thickness', 0.5, 0, 10), P.f('ior', 'Index of refraction', 1.5, 1, 2.333), P.op('map', 'Colour map (TOP)', 'TOP'), P.m('side', 'Sides', SIDE)],
  cook: (ctx) => mat(ctx, () => new THREE.MeshPhysicalMaterial(), (m) => {
    m.color.set(ctx.p.color);
    m.metalness = num(ctx.p.metal); m.roughness = num(ctx.p.rough, 0.2);
    m.clearcoat = num(ctx.p.clearcoat); m.clearcoatRoughness = num(ctx.p.ccrough, 0.1);
    m.sheen = num(ctx.p.sheen); m.sheenColor.set(ctx.p.sheencolor);
    m.iridescence = num(ctx.p.iridescence);
    m.transmission = num(ctx.p.transmission); m.thickness = num(ctx.p.thickness, 0.5); m.ior = num(ctx.p.ior, 1.5);
    const map = texParam(ctx, 'map');
    if (m.map !== map) { m.map = map; m.needsUpdate = true; }
    m.side = side(String(ctx.p.side));
  }),
});

defineOp({
  type: 'linemat', family: 'MAT', label: 'Line', group: 'Materials', inputs: [0, 0], help: 'For geometry drawn as lines (curves, L-systems, trails, edges): colour, see-through and dashes.',
  params: [P.c('color', 'Colour', '#ffffff'), P.f('alpha', 'Alpha', 1), P.b('dashed', 'Dashed', false), P.f('dash', 'Dash length', 0.1, 0.001, 10), P.f('gap', 'Gap length', 0.05, 0.001, 10), P.b('add', 'Add light (glow)', false)],
  cook: (ctx) => {
    const want = ctx.p.dashed ? 'dashed' : 'basic';
    if (ctx.state.data.kind !== want) { ctx.state.data.kind = want; ctx.state.data.mat?.dispose?.(); ctx.state.data.mat = undefined; }
    return mat(ctx, () => (ctx.p.dashed ? new THREE.LineDashedMaterial() : new THREE.LineBasicMaterial()) as THREE.LineBasicMaterial, (m) => {
      m.color.set(ctx.p.color);
      m.opacity = num(ctx.p.alpha, 1);
      m.transparent = m.opacity < 1 || !!ctx.p.add;
      m.blending = ctx.p.add ? THREE.AdditiveBlending : THREE.NormalBlending;
      if (m instanceof THREE.LineDashedMaterial) { m.dashSize = num(ctx.p.dash, 0.1); m.gapSize = num(ctx.p.gap, 0.05); }
    });
  },
});

defineOp({
  type: 'depthmat', family: 'MAT', label: 'Depth', group: 'Materials', inputs: [0, 0], help: 'Shows distance from the camera as grey (near = white): for depth passes, fog masks and projection on 3D objects.',
  params: [],
  cook: (ctx) => mat(ctx, () => new THREE.MeshDepthMaterial(), () => {}),
});

defineOp({
  type: 'shadowmat', family: 'MAT', label: 'Shadow Catcher', group: 'Materials', inputs: [0, 0], help: 'Invisible except for the shadows that fall on it: a floor for objects composited over video.',
  params: [P.f('alpha', 'Shadow darkness', 0.5)],
  cook: (ctx) => mat(ctx, () => new THREE.ShadowMaterial(), (m) => { m.opacity = num(ctx.p.alpha, 0.5); }),
});

let dot: THREE.Texture | null = null;
function softDot(): THREE.Texture | null {
  if (dot || typeof document === 'undefined') return dot;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.4, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  dot = new THREE.CanvasTexture(c);
  return dot;
}

defineOp({
  type: 'spritemat', family: 'MAT', label: 'Sprite', group: 'Materials', inputs: [0, 0], help: 'Soft round glowing points (stars, sparks, dust) for geometry drawn as points, sized by distance.',
  params: [P.c('color', 'Colour', '#ffd9a0'), P.f('size', 'Size', 0.08, 0, 10), P.b('attenuate', 'Smaller far away', true), P.op('map', 'Sprite picture (TOP, empty = soft dot)', 'TOP'), P.b('add', 'Add light (glow)', true)],
  cook: (ctx) => mat(ctx, () => new THREE.PointsMaterial({ transparent: true, depthWrite: false }), (m) => {
    m.color.set(ctx.p.color);
    m.size = num(ctx.p.size, 0.08);
    m.sizeAttenuation = !!ctx.p.attenuate;
    const map = texParam(ctx, 'map') ?? softDot();
    if (m.map !== map) { m.map = map; m.needsUpdate = true; }
    m.blending = ctx.p.add ? THREE.AdditiveBlending : THREE.NormalBlending;
  }),
});
