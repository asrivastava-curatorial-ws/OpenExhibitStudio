// More DATs: table tools (Null, Merge, Sort, Transpose, Evaluate, Convert, Substitute, JSON, FIFO),
// the network itself (OP Find, Assets), and scripts that run when a table or parameters change.

import { defineOp, P, OPS, type CookCtx, type CookResult } from './types';
import { jsonRows } from './dats';
import { glob } from './chops';
import type { Op } from '../../shared/model';

const rowsOf = (r: CookResult | null | undefined): string[][] => r?.table?.rows ?? (r?.text !== undefined ? r.text.split('\n').map((l) => [l]) : []);
const textOf = (r: CookResult | null | undefined): string => r?.text ?? r?.table?.rows.map((x) => x.join('\t')).join('\n') ?? '';

defineOp({ type: 'nulldat', family: 'DAT', label: 'Null', group: 'Routing', inputs: [1, 1], params: [], help: 'Passes its input on (a tidy place to reference).', cook: (ctx) => ctx.inputs[0] ?? { table: { rows: [] } } });

defineOp({
  type: 'mergedat', family: 'DAT', label: 'Merge', group: 'Data', inputs: [2, 4], help: 'Joins tables one below the other (or side by side), or texts one after the other.',
  params: [P.m('how', 'Join', [['rows', 'Rows: one below the other'], ['cols', 'Columns: side by side'], ['text', 'Texts']]), P.b('headers', 'Drop the first row of the later inputs', true)],
  cook(ctx) {
    const list = ctx.inputs.filter(Boolean) as CookResult[];
    if (ctx.p.how === 'text') return { text: list.map(textOf).join('\n') };
    if (ctx.p.how === 'cols') {
      const tables = list.map(rowsOf);
      const n = Math.max(0, ...tables.map((t) => t.length));
      return { table: { rows: Array.from({ length: n }, (_, i) => tables.flatMap((t) => {
        const w = Math.max(0, ...t.map((r) => r.length));
        const row = t[i] ?? [];
        return Array.from({ length: w }, (_, k) => row[k] ?? '');
      })) } };
    }
    return { table: { rows: list.flatMap((r, i) => (i > 0 && ctx.p.headers ? rowsOf(r).slice(1) : rowsOf(r))) } };
  },
});

defineOp({
  type: 'sortdat', family: 'DAT', label: 'Sort', group: 'Data', inputs: [1, 1], help: 'Sorts rows by a column (its name or number from 0), as numbers or text.',
  params: [P.t('column', 'By column', '0'), P.m('as', 'Compare as', [['auto', 'Numbers where they are numbers'], ['text', 'Text'], ['number', 'Numbers']]), P.b('descending', 'Largest first', false), P.b('header', 'Keep the first row on top', true)],
  cook(ctx) {
    const rows = rowsOf(ctx.inputs[0]);
    const head = ctx.p.header && rows.length ? [rows[0]] : [];
    const body = rows.slice(head.length);
    const col = String(ctx.p.column ?? '0');
    const ci = /^\d+$/.test(col) ? Number(col) : Math.max(0, (rows[0] ?? []).indexOf(col));
    const dir = ctx.p.descending ? -1 : 1;
    const asNum = (s: string) => (s.trim() === '' ? NaN : Number(s));
    const sorted = [...body].sort((a, b) => {
      const x = a[ci] ?? '', y = b[ci] ?? '';
      const nx = asNum(x), ny = asNum(y);
      const numeric = ctx.p.as === 'number' || (ctx.p.as === 'auto' && !Number.isNaN(nx) && !Number.isNaN(ny));
      if (numeric) return ((Number.isNaN(nx) ? -Infinity : nx) - (Number.isNaN(ny) ? -Infinity : ny)) * dir;
      return x.localeCompare(y, undefined, { numeric: true }) * dir;
    });
    return { table: { rows: [...head, ...sorted] } };
  },
});

defineOp({
  type: 'transposedat', family: 'DAT', label: 'Transpose', group: 'Data', inputs: [1, 1], help: 'Rows become columns.',
  params: [],
  cook(ctx) {
    const rows = rowsOf(ctx.inputs[0]);
    const w = Math.max(0, ...rows.map((r) => r.length));
    return { table: { rows: Array.from({ length: w }, (_, c) => rows.map((r) => r[c] ?? '')) } };
  },
});

defineOp({
  type: 'evaluatedat', family: 'DAT', label: 'Evaluate', group: 'Data', inputs: [1, 1], help: 'Works out each cell as a JavaScript expression (op(), absTime, var() … are available). Cells that fail keep their text.',
  params: [P.m('cells', 'Cells', [['all', 'Every cell'], ['equals', 'Only cells starting with =']]), P.b('header', 'Leave the first row as it is', true)],
  cook(ctx) {
    const rows = rowsOf(ctx.inputs[0]);
    const scope = ctx.rt.scope(ctx.op);
    const cache = (ctx.state.data.fns ??= new Map()) as Map<string, ((s: any) => unknown) | null>;
    if (cache.size > 2000) cache.clear();
    const evalCell = (cell: string) => {
      const code = ctx.p.cells === 'equals' ? (cell.startsWith('=') ? cell.slice(1) : null) : cell;
      if (code === null || !code.trim()) return cell;
      let fn = cache.get(code);
      if (fn === undefined) {
        try {
          // eslint-disable-next-line no-new-func
          fn = new Function('scope', `with (scope) { return (${code}\n); }`) as (s: any) => unknown;
        } catch {
          fn = null;
        }
        cache.set(code, fn);
      }
      if (!fn) return cell;
      try {
        const v = fn(scope);
        return typeof v === 'number' ? String(Math.round(v * 1e6) / 1e6) : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
      } catch {
        return cell;
      }
    };
    return { table: { rows: rows.map((r, i) => (i === 0 && ctx.p.header ? r : r.map(evalCell))) } };
  },
});

const SEPARATORS: [string, string][] = [['tab', 'Tab'], ['comma', 'Comma'], ['space', 'Spaces'], ['semicolon', 'Semicolon'], ['other', 'Other (below)']];
const sepOf = (ctx: CookCtx) => ({ tab: '\t', comma: ',', space: ' ', semicolon: ';' } as Record<string, string>)[String(ctx.p.sep)] ?? String(ctx.p.other || '|');

defineOp({
  type: 'convertdat', family: 'DAT', label: 'Convert', group: 'Data', inputs: [1, 1], help: 'Text into a table (each line split at a separator), or a table into text.',
  params: [P.m('to', 'Make', [['table', 'A table from text'], ['text', 'Text from a table']]), P.m('sep', 'Separator', SEPARATORS), P.t('other', 'Other separator', '|'), P.b('trim', 'Trim spaces', true)],
  cook(ctx) {
    const sep = sepOf(ctx);
    if (ctx.p.to === 'text') return { text: rowsOf(ctx.inputs[0]).map((r) => r.join(sep)).join('\n') };
    const text = textOf(ctx.inputs[0]);
    const lines = text.split(/\r?\n/).filter((l, i, all) => l !== '' || i < all.length - 1);
    return { table: { rows: lines.map((l) => (ctx.p.sep === 'space' ? l.trim().split(/\s+/) : l.split(sep)).map((c) => (ctx.p.trim ? c.trim() : c))) } };
  },
});

defineOp({
  type: 'substitutedat', family: 'DAT', label: 'Substitute', group: 'Data', inputs: [1, 1], help: 'Finds and replaces text (or a regular expression) in the text or every cell.',
  params: [P.t('find', 'Find', ''), P.t('replace', 'Replace with', ''), P.b('regex', 'Regular expression', false), P.b('case', 'Match case', true)],
  cook(ctx) {
    const find = String(ctx.p.find ?? '');
    const inp = ctx.inputs[0];
    if (!find) return inp ?? { text: '' };
    let re: RegExp;
    try {
      re = new RegExp(ctx.p.regex ? find : find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), ctx.p.case ? 'g' : 'gi');
    } catch (e) {
      throw new Error(`Find: ${(e as Error).message}`);
    }
    const sub = (s: string) => s.replace(re, String(ctx.p.replace ?? ''));
    if (inp?.table) return { table: { rows: inp.table.rows.map((r) => r.map(sub)) } };
    return { text: sub(textOf(inp)) };
  },
});

/** A value in parsed JSON by a path: a.b[0].c, items.*.name (* goes through every item). */
export function jsonPath(v: unknown, path: string): unknown {
  const parts = path.replace(/\[(\d+|\*)\]/g, '.$1').split('.').filter(Boolean);
  let cur: unknown[] = [v];
  let many = false;
  for (const part of parts) {
    const next: unknown[] = [];
    for (const x of cur) {
      if (x == null || typeof x !== 'object') continue;
      if (part === '*') {
        many = true;
        next.push(...(Array.isArray(x) ? x : Object.values(x as object)));
      } else next.push((x as any)[part]);
    }
    cur = next;
  }
  return many ? cur : cur[0];
}

defineOp({
  type: 'jsondat', family: 'DAT', label: 'JSON', group: 'Data', inputs: [0, 1], help: 'A part of JSON (from its input, e.g. a Web Client, or typed in) by a path such as data.items[0].name or items.*.name, as a table or text.',
  params: [P.t('path', 'Path', ''), P.code('json', 'JSON (without an input)', '{ "items": [ { "name": "a", "value": 1 }, { "name": "b", "value": 2 } ] }'), P.m('as', 'Give', [['table', 'A table'], ['text', 'Text (JSON)']])],
  cook(ctx) {
    const src = ctx.inputs[0] ? textOf(ctx.inputs[0]) : String(ctx.p.json ?? '');
    let v: unknown;
    try {
      v = JSON.parse(src || 'null');
    } catch (e) {
      throw new Error(`Not JSON: ${(e as Error).message}`);
    }
    const out = String(ctx.p.path ?? '').trim() ? jsonPath(v, String(ctx.p.path)) : v;
    if (ctx.p.as === 'text') return { text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) ?? '' };
    return { table: { rows: jsonRows(out) } };
  },
});

defineOp({
  type: 'fifodat', family: 'DAT', label: 'FIFO', group: 'Data', inputs: [0, 1], help: 'Keeps the newest rows: added by scripts (me.appendRow([…]), me.append(text), me.clear()) or the last row of its input each time it changes.',
  params: [P.i('rows', 'Rows kept', 10, 1, 100000), P.b('watch', 'Add the input\'s last row when it changes', true), P.t('header', 'First row (column names, by commas)', ''), P.pulse('clear', 'Clear')],
  cook(ctx) {
    const st = ctx.state.data;
    const rows = (st.rows ??= []) as string[][];
    if (ctx.p.clear) rows.length = 0;
    const inp = ctx.inputs[0];
    if (ctx.p.watch && inp) {
      const r = rowsOf(inp);
      const last = r[r.length - 1];
      const sig = last ? JSON.stringify(last) + r.length : '';
      if (last && sig !== st.sig) {
        if (st.sig !== undefined) rows.push([...last]);
        st.sig = sig;
      }
    }
    const max = Math.max(1, Math.round(Number(ctx.p.rows) || 10));
    if (rows.length > max) rows.splice(0, rows.length - max);
    const head = String(ctx.p.header ?? '').trim();
    return { table: { rows: head ? [head.split(',').map((x) => x.trim()), ...rows] : [...rows] } };
  },
  methods: {
    appendRow: (_rt, _op, st, row: unknown) => void ((st.data.rows ??= []) as string[][]).push((Array.isArray(row) ? row : [row]).map((x) => String(x))),
    append: (_rt, _op, st, text: unknown) => void ((st.data.rows ??= []) as string[][]).push([String(text)]),
    clear: (_rt, _op, st) => void (st.data.rows = []),
  },
});

defineOp({
  type: 'opfind', family: 'DAT', label: 'OP Find', group: 'Data', inputs: [0, 0], help: 'The operators of this network (or inside a component) as a table: name, type, family, path, error; filtered by family, type and name.',
  params: [P.t('inside', 'Inside component (empty = the whole network)', ''), P.m('family', 'Family', [['any', 'Any'], ['TOP', 'TOP'], ['CHOP', 'CHOP'], ['SOP', 'SOP'], ['POP', 'POP'], ['DAT', 'DAT'], ['MAT', 'MAT'], ['COMP', 'COMP']]), P.t('type', 'Types (empty = any)', ''), P.t('name', 'Names (* and ? allowed)', '*')],
  cook(ctx) {
    const root = ctx.p.inside ? ctx.rt.resolve(String(ctx.p.inside), ctx.op.id) : undefined;
    const list: [Op, string][] = [];
    const walk = (ops: Op[], path: string) => ops.forEach((o) => {
      list.push([o, `${path}/${o.name}`]);
      if (o.children) walk(o.children, `${path}/${o.name}`);
    });
    if (root) walk(root.children ?? [], '');
    else walk(ctx.rt.net.ops, '');
    const okName = glob(String(ctx.p.name || '*'));
    const types = String(ctx.p.type ?? '').split(/[\s,]+/).filter(Boolean);
    const rows = list.filter(([o]) => (ctx.p.family === 'any' || o.family === ctx.p.family) && (!types.length || types.includes(o.type)) && okName(o.name))
      .map(([o, path]) => [o.name, OPS[o.type]?.label ?? o.type, o.family, path, ctx.rt.states.get(o.id)?.error ? '1' : '0']);
    return { table: { rows: [['name', 'type', 'family', 'path', 'error'], ...rows] } };
  },
});

defineOp({
  type: 'assetsdat', family: 'DAT', label: 'Assets', group: 'Data', inputs: [0, 0], help: 'The exhibit\'s files (pictures, videos, sounds, models, data) as a table: id, name, kind, size, width, height, length.',
  params: [P.t('kinds', 'Kinds (empty = all: image video audio model data …)', ''), P.t('name', 'Names (* and ? allowed)', '*')],
  cook(ctx) {
    const kinds = String(ctx.p.kinds ?? '').split(/[\s,]+/).filter(Boolean);
    const ok = glob(String(ctx.p.name || '*'));
    const list = Object.values(ctx.rt.live.doc()?.assets ?? {}).filter((a) => (!kinds.length || kinds.includes(a.kind)) && ok(a.name)).sort((a, b) => a.name.localeCompare(b.name));
    return { table: { rows: [['id', 'name', 'kind', 'size', 'width', 'height', 'duration'], ...list.map((a) => [a.id, a.name, a.kind, String(a.size ?? ''), String(a.width ?? ''), String(a.height ?? ''), String(a.duration ?? '')])] } };
  },
});

// ---------------------------------------------------------------- scripts on changes

function compile(ctx: CookCtx, code: string, names: string[]): Record<string, ((...a: any[]) => unknown) | undefined> {
  const st = ctx.state.data;
  if (st.code !== code) {
    st.code = code;
    st.err = '';
    try {
      // eslint-disable-next-line no-new-func
      st.cb = new Function('scope', `with (scope) {\n${code}\n;return { ${names.map((n) => `${n}: typeof ${n} === 'function' ? ${n} : undefined`).join(', ')} }; }`)(ctx.rt.scope(ctx.op));
    } catch (e) {
      st.cb = {};
      st.err = `Script: ${(e as Error).message}`;
    }
  }
  if (st.err) throw new Error(st.err);
  return st.cb;
}

const run = (ctx: CookCtx, fn: ((...a: any[]) => unknown) | undefined, ...args: unknown[]) => {
  if (!fn) return;
  try {
    fn(...args);
  } catch (e) {
    ctx.rt.print(ctx.op.name, (e as Error).message ?? String(e), 'error');
  }
};

defineOp({
  type: 'datexec', family: 'DAT', label: 'DAT Execute', group: 'Scripts', inputs: [0, 0], always: true,
  help: 'JavaScript called when a DAT\'s text or table changes: onChange(dat).',
  params: [P.op('dat', 'DAT', 'DAT'), P.code('script', 'Script', '// Called when the DAT changes.\nfunction onChange(dat) {\n  print(dat.numRows + \' rows\');\n}\n'), P.b('active', 'Active', true)],
  cook(ctx) {
    const o = ctx.p.dat ? ctx.rt.resolve(String(ctx.p.dat), ctx.op.id) : undefined;
    if (!ctx.p.active || !o || o.id === ctx.op.id) return { text: String(ctx.p.script ?? '') };
    const cb = compile(ctx, String(ctx.p.script ?? ''), ['onChange']);
    const res = ctx.rt.cook(o.id);
    const sig = res?.table ? JSON.stringify(res.table.rows) : res?.text ?? '';
    if (ctx.state.data.sig !== undefined && sig !== ctx.state.data.sig) run(ctx, cb.onChange, ctx.rt.api(o));
    ctx.state.data.sig = sig;
    return { text: String(ctx.p.script ?? '') };
  },
});

defineOp({
  type: 'parexec', family: 'DAT', label: 'Parameter Execute', group: 'Scripts', inputs: [0, 0], always: true,
  help: 'JavaScript called when parameters of an operator change (typed, from expressions, channels or live values): onValueChange(name, value, previous).',
  params: [P.t('target', 'Operator (name)', ''), P.t('names', 'Parameters (empty = all)', ''), P.code('script', 'Script', '// Called when a watched parameter changes.\nfunction onValueChange(name, value, previous) {\n}\n'), P.b('active', 'Active', true)],
  cook(ctx) {
    const o = ctx.p.target ? ctx.rt.resolve(String(ctx.p.target), ctx.op.id) : undefined;
    if (!ctx.p.active || !o || o.id === ctx.op.id) return { text: String(ctx.p.script ?? '') };
    const cb = compile(ctx, String(ctx.p.script ?? ''), ['onValueChange']);
    const want = String(ctx.p.names ?? '').split(/[\s,]+/).filter(Boolean);
    const vals = ctx.rt.paramValues(o);
    const last = (ctx.state.data.last ??= {}) as Record<string, string>;
    const first = ctx.state.data.first !== false;
    for (const [k, v] of Object.entries(vals)) {
      if (want.length && !want.includes(k)) continue;
      const sig = JSON.stringify(v);
      if (!first && last[k] !== undefined && last[k] !== sig) run(ctx, cb.onValueChange, k, v, JSON.parse(last[k]));
      last[k] = sig;
    }
    ctx.state.data.first = false;
    return { text: String(ctx.p.script ?? '') };
  },
});
