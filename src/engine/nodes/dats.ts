// DATs: text and tables — notes, scripts that run every frame or when channels change, data
// files and web data, and conversions between tables and channels.

import { defineOp, P, type CookCtx } from './types';
import type { NetworkRuntime } from './runtime';

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === '\t') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** JSON → rows: arrays of objects become a table with a header; objects become name/value rows. */
export function jsonRows(v: unknown): string[][] {
  if (Array.isArray(v)) {
    if (v.length && typeof v[0] === 'object' && v[0] && !Array.isArray(v[0])) {
      const keys = [...new Set(v.flatMap((o) => Object.keys(o as object)))];
      return [keys, ...v.map((o) => keys.map((k) => fmt((o as any)[k])))];
    }
    return v.map((x) => (Array.isArray(x) ? x.map(fmt) : [fmt(x)]));
  }
  if (v && typeof v === 'object') return Object.entries(v).map(([k, x]) => [k, fmt(x)]);
  return [[fmt(v)]];
}

function fmt(x: unknown): string {
  return x == null ? '' : typeof x === 'object' ? JSON.stringify(x) : String(x);
}

defineOp({
  type: 'textdat', family: 'DAT', label: 'Text', group: 'Data', inputs: [0, 0], help: 'Text: notes, shader code, JSON, anything (scripts can change it while running).',
  params: [],
  cook: (ctx) => ({ text: ctx.rt.datOverrides.get(ctx.op.id)?.text ?? ctx.op.text ?? '' }),
});

defineOp({
  type: 'table', family: 'DAT', label: 'Table', group: 'Data', inputs: [0, 0], help: 'A table of cells (first row: column names).',
  params: [],
  cook: (ctx) => ({ table: { rows: ctx.rt.datOverrides.get(ctx.op.id)?.table ?? ctx.op.table ?? [['name', 'value']] } }),
});

type Callbacks = { onStart?: () => void; onFrameStart?: (frame: number) => void; onValueChange?: (name: string, value: number, prev: number) => void; onOffToOn?: (name: string) => void; onOnToOff?: (name: string) => void; cook?: () => unknown };

function compile(ctx: CookCtx, code: string): Callbacks {
  const st = ctx.state.data;
  if (st.code !== code) {
    st.code = code;
    st.started = false;
    try {
      // eslint-disable-next-line no-new-func
      const fn = new Function('scope', `with (scope) {\n${code}\n;return { onStart: typeof onStart === 'function' ? onStart : undefined, onFrameStart: typeof onFrameStart === 'function' ? onFrameStart : undefined, onValueChange: typeof onValueChange === 'function' ? onValueChange : undefined, onOffToOn: typeof onOffToOn === 'function' ? onOffToOn : undefined, onOnToOff: typeof onOnToOff === 'function' ? onOnToOff : undefined, cook: typeof cook === 'function' ? cook : undefined }; }`);
      st.cb = fn(ctx.rt.scope(ctx.op));
      st.err = '';
    } catch (e) {
      st.cb = {};
      st.err = `Script: ${(e as Error).message}`;
    }
  }
  if (st.err) throw new Error(st.err);
  return st.cb as Callbacks;
}

const EXEC_DEFAULT = `// Runs while the exhibit runs. Available: op('name'), me, absTime, exhibit.set/emit/output/param, print.
function onStart() {
  print('started');
}

function onFrameStart(frame) {
  // e.g. every 10 seconds tell the exhibit:
  // if (frame % 600 === 0) exhibit.emit('tick', absTime.seconds);
}
`;

defineOp({
  type: 'execute', family: 'DAT', label: 'Execute', group: 'Scripts', inputs: [0, 0], always: true,
  help: 'JavaScript that runs when the network starts (onStart) and every frame (onFrameStart).',
  params: [P.code('script', 'Script', EXEC_DEFAULT), P.b('active', 'Active', true)],
  cook(ctx) {
    if (!ctx.p.active) return { text: String(ctx.p.script ?? '') };
    const cb = compile(ctx, String(ctx.p.script ?? ''));
    if (!ctx.state.data.started) {
      ctx.state.data.started = true;
      cb.onStart?.();
    }
    cb.onFrameStart?.(ctx.frame);
    return { text: String(ctx.p.script ?? '') };
  },
});

const CHOPEXEC_DEFAULT = `// Called when channels of the watched CHOP change.
function onValueChange(name, value, prev) {
}

function onOffToOn(name) {
  // exhibit.emit('pressed', name);
}

function onOnToOff(name) {
}
`;

defineOp({
  type: 'chopexec', family: 'DAT', label: 'CHOP Execute', group: 'Scripts', inputs: [0, 0], always: true,
  help: 'JavaScript called when a CHOP\'s channels change, go on (above 0.5) or off.',
  params: [P.op('chop', 'CHOP', 'CHOP'), P.code('script', 'Script', CHOPEXEC_DEFAULT), P.b('active', 'Active', true)],
  cook(ctx) {
    const o = ctx.rt.resolve(String(ctx.p.chop ?? ''), ctx.op.id);
    const c = o ? ctx.rt.cook(o.id)?.chans : undefined;
    if (!ctx.p.active || !c) return { text: String(ctx.p.script ?? '') };
    const cb = compile(ctx, String(ctx.p.script ?? ''));
    const last = (ctx.state.data.last ??= {}) as Record<string, number>;
    c.names.forEach((n, i) => {
      const v = c.values[i][0];
      const prev = last[n];
      if (prev !== undefined && v !== prev) {
        cb.onValueChange?.(n, v, prev);
        if (v > 0.5 && prev <= 0.5) cb.onOffToOn?.(n);
        if (v <= 0.5 && prev > 0.5) cb.onOnToOff?.(n);
      }
      last[n] = v;
    });
    return { text: String(ctx.p.script ?? '') };
  },
});

defineOp({
  type: 'scriptdat', family: 'DAT', label: 'Script', group: 'Scripts', inputs: [0, 0],
  help: 'A table or text made by JavaScript: define cook() returning rows (an array of arrays) or text.',
  params: [P.code('script', 'Script', `function cook() {\n  return [['time', absTime.seconds.toFixed(1)]];\n}\n`)],
  cook(ctx) {
    const cb = compile(ctx, String(ctx.p.script ?? ''));
    const out = cb.cook?.();
    if (Array.isArray(out)) return { table: { rows: out.map((r) => (Array.isArray(r) ? r.map(String) : [String(r)])) } };
    return { text: out == null ? '' : String(out) };
  },
});

async function fetchText(rt: NetworkRuntime, url: string): Promise<string> {
  // Through the core: no cross-origin limits, works offline for exhibit files.
  const res = await fetch(`/api/data/fetch?url=${encodeURIComponent(url)}`, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  void rt;
  return res.text();
}

function parsed(text: string, format: string): { table?: { rows: string[][] }; text: string } {
  if (format === 'csv') return { table: { rows: parseCsv(text) }, text };
  if (format === 'json') {
    try {
      return { table: { rows: jsonRows(JSON.parse(text)) }, text };
    } catch {
      return { text };
    }
  }
  return { text };
}

defineOp({
  type: 'fileindat', family: 'DAT', label: 'File In', group: 'Data', inputs: [0, 0], help: 'A text, CSV or JSON file from the exhibit, as text or a table.',
  params: [P.asset('file', 'File', 'data'), P.m('format', 'Read as', [['csv', 'CSV table'], ['json', 'JSON'], ['text', 'Text']])],
  cook(ctx) {
    const st = ctx.state.data;
    const id = String(ctx.p.file ?? '');
    if (st.file !== id) {
      st.file = id;
      st.text = '';
      const url = ctx.rt.live.host.assets.url(id);
      if (url) fetch(url).then((r) => r.text()).then((t) => (st.text = t)).catch((e) => (st.err = String(e)));
    }
    if (st.err) throw new Error(st.err);
    return parsed(st.text ?? '', String(ctx.p.format));
  },
});

defineOp({
  type: 'webclient', family: 'DAT', label: 'Web Client', group: 'Data', inputs: [0, 0], help: 'Reads a web address now and then (through the core), as text, CSV or JSON.',
  params: [P.t('url', 'Address', 'https://'), P.f('interval', 'Every (seconds)', 60, 1, 86400), P.m('format', 'Read as', [['json', 'JSON'], ['csv', 'CSV table'], ['text', 'Text']]), P.pulse('fetch', 'Read now')],
  cook(ctx) {
    const st = ctx.state.data;
    const url = String(ctx.p.url ?? '');
    const due = !st.at || ctx.time - st.at > Number(ctx.p.interval) || st.url !== url || ctx.p.fetch;
    if (due && /^https?:\/\/./.test(url) && !st.busy) {
      st.busy = true;
      st.at = ctx.time;
      st.url = url;
      fetchText(ctx.rt, url).then((t) => { st.text = t; st.err = ''; }).catch((e) => (st.err = String((e as Error).message ?? e))).finally(() => (st.busy = false));
    }
    if (st.err) ctx.state.error = st.err;
    return parsed(st.text ?? '', String(ctx.p.format));
  },
});

defineOp({
  type: 'chopto', family: 'DAT', label: 'CHOP to', group: 'Data', inputs: [0, 0], help: 'A CHOP\'s channels as a table (names in the first row).',
  params: [P.op('chop', 'CHOP', 'CHOP')],
  cook(ctx) {
    const o = ctx.rt.resolve(String(ctx.p.chop ?? ''), ctx.op.id);
    const c = o ? ctx.rt.cook(o.id)?.chans : undefined;
    if (!c) return { table: { rows: [] } };
    const n = Math.max(1, ...c.values.map((v) => v.length));
    const rows = [c.names];
    for (let i = 0; i < n; i++) rows.push(c.values.map((v) => String(Math.round((v[Math.min(i, v.length - 1)] ?? 0) * 10000) / 10000)));
    return { table: { rows } };
  },
});

defineOp({
  type: 'selectdat', family: 'DAT', label: 'Select', group: 'Data', inputs: [0, 1], help: 'Rows and columns of another table (indices from 0, ranges like 1-5).',
  params: [P.op('dat', 'DAT (empty = input)', 'DAT'), P.t('rows', 'Rows', '*'), P.t('cols', 'Columns', '*')],
  cook(ctx) {
    let rows = ctx.inputs[0]?.table?.rows ?? [];
    if (ctx.p.dat) {
      const o = ctx.rt.resolve(String(ctx.p.dat), ctx.op.id);
      rows = (o ? ctx.rt.cook(o.id)?.table?.rows : undefined) ?? [];
    }
    const pick = (spec: string, n: number) => {
      if (!spec || spec.trim() === '*') return Array.from({ length: n }, (_, i) => i);
      const out: number[] = [];
      for (const part of spec.split(/[\s,]+/).filter(Boolean)) {
        const m = part.match(/^(\d+)-(\d+)$/);
        if (m) for (let i = Number(m[1]); i <= Number(m[2]); i++) out.push(i);
        else if (/^\d+$/.test(part)) out.push(Number(part));
      }
      return out.filter((i) => i < n);
    };
    const ri = pick(String(ctx.p.rows), rows.length);
    const ci = pick(String(ctx.p.cols), Math.max(0, ...rows.map((r) => r.length)));
    return { table: { rows: ri.map((r) => ci.map((c) => rows[r]?.[c] ?? '')) } };
  },
});

defineOp({
  type: 'exhibitdat', family: 'DAT', label: 'Exhibit Variables', group: 'Data', inputs: [0, 0], help: 'The exhibit\'s variables as a table (name, value).',
  params: [],
  cook: (ctx) => ({ table: { rows: [['name', 'value'], ...Object.entries(ctx.rt.bridge.vars()).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)])] } }),
});
