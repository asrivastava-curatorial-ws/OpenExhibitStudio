// The node palette: built-in components and the ones saved on this computer, to drop into a
// network; saving an operator (with what is inside it) to the palette; component files to share.
// The custom parameters editor of COMPs lives here too.

import { useEffect, useState } from 'preact/hooks';
import type { CustomParam, Network, Op } from '../../shared/model';
import { OPS } from '../../engine/nodes';
import { api } from '../../shared/api';
import { Modal, Text, Num, toast, errorToast, confirmBox, promptBox } from '../../ui/kit';
import { BUILTIN_COMPONENTS } from './components';
import { levelOps, netPath, netSel, uniqueName, updateNet, withNewIds } from './model';

interface Saved {
  id: string;
  name: string;
  description: string;
  saved: string;
  type: string;
  family: string;
}

/** Puts a component into the network level the editor shows, to the right of what is there. */
export function insertComponent(net: Network, op: Op) {
  updateNet(net.id, (n) => {
    const list = levelOps(n, netPath.value);
    const [c] = withNewIds([structuredClone(op)]);
    c.name = uniqueName(c.name || 'component1', list);
    c.x = list.length ? Math.max(...list.map((o) => o.x)) + 180 : 0;
    c.y = list.length ? Math.min(...list.map((o) => o.y)) : 0;
    if (c.flags) c.flags = { ...c.flags, display: false };
    list.push(c);
    netSel.value = [c.id];
  });
}

export function PaletteDialog(p: { net: Network; onClose: () => void }) {
  const [saved, setSaved] = useState<Saved[] | null>(null);
  const load = () => api<{ items: Saved[] }>('/api/nodes/palette').then((r) => setSaved(r.items)).catch((e) => { setSaved([]); errorToast(e); });
  useEffect(() => void load(), []);
  const cats = [...new Set(BUILTIN_COMPONENTS.map((c) => c.category))];
  const insertSaved = async (s: Saved) => {
    try {
      const r = await api<{ op: Op }>(`/api/nodes/palette/${encodeURIComponent(s.id)}`);
      insertComponent(p.net, r.op);
      p.onClose();
    } catch (e) {
      errorToast(e);
    }
  };
  const download = async (s: Saved) => {
    const r = await api(`/api/nodes/palette/${encodeURIComponent(s.id)}`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }));
    a.download = `${s.name.replace(/[^\w ._-]+/g, '').trim() || 'component'}.oexcomp.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const importFile = async (f: File) => {
    try {
      const v = JSON.parse(await f.text());
      const op = v?.op ?? v;
      if (!op?.type || !OPS[op.type]) throw new Error('This file is not an OpenExhibit component.');
      await api('/api/nodes/palette', { name: v.name || op.name || f.name.replace(/\..*$/, ''), description: v.description ?? '', op });
      toast(`${v.name || op.name} added to the palette`, 'ok');
      load();
    } catch (e) {
      errorToast(e);
    }
  };
  return (
    <Modal title="Palette" wide onClose={p.onClose} actions={<button onClick={p.onClose}>Close</button>}>
      <p class="small muted" style={{ marginTop: 0 }}>Components to drop into this network: click one. Their own parameters are on their Custom page; open one with I to see inside.</p>
      {cats.map((cat) => (
        <div key={cat} class="palette-group">
          <h3 class="small-head">{cat}</h3>
          <div class="grid3">
            {BUILTIN_COMPONENTS.filter((c) => c.category === cat).map((c) => (
              <button key={c.id} class="card palette-item" style={{ textAlign: 'left' }} onClick={() => { insertComponent(p.net, c.make()); p.onClose(); }}>
                <b>{c.name}</b>
                <div class="small muted" style={{ marginTop: '4px' }}>{c.help}</div>
              </button>
            ))}
          </div>
        </div>
      ))}
      <div class="palette-group">
        <h3 class="small-head">Saved on this computer</h3>
        {saved === null && <p class="small muted">Loading…</p>}
        {saved?.length === 0 && <p class="small muted">None yet: select an operator or component and choose “Save to palette…” in its parameters.</p>}
        <div class="grid3">
          {(saved ?? []).map((s) => (
            <div key={s.id} class="card palette-item saved" title={s.description}>
              <button class="ghost" style={{ textAlign: 'left', flex: 1 }} onClick={() => insertSaved(s)}>
                <b>{s.name}</b>
                <div class="small muted">{s.description || `${OPS[s.type]?.label ?? s.type} ${s.family}`} · {s.saved}</div>
              </button>
              <button class="icon ghost" title="Download as a file" onClick={() => download(s).catch(errorToast)}>⇩</button>
              <button class="icon ghost danger" title="Remove from the palette" onClick={async () => { if (await confirmBox(`Remove ${s.name} from the palette?`, '', 'Remove', true)) api(`/api/nodes/palette/${encodeURIComponent(s.id)}`, undefined, 'DELETE').then(load).catch(errorToast); }}>✕</button>
            </div>
          ))}
        </div>
        <label class="button ghost" style={{ marginTop: '8px', display: 'inline-block' }}>Add a component file…
          <input type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={(e) => { const f = e.currentTarget.files?.[0]; if (f) importFile(f); e.currentTarget.value = ''; }} />
        </label>
      </div>
    </Modal>
  );
}

/** Saves an operator (and what is inside it) to this computer's palette. */
export async function saveToPalette(op: Op) {
  const name = await promptBox('Save to the palette', op.name, 'A name for this component in the palette of this computer.', 'Save');
  if (!name) return;
  const description = (await promptBox('Description (optional)', OPS[op.type]?.label ?? '', 'What it does, shown in the palette.', 'Save')) ?? '';
  try {
    await api('/api/nodes/palette', { name, description, op });
    toast(`${name} is in the palette`, 'ok');
  } catch (e) {
    errorToast(e);
  }
}

// ---------------------------------------------------------------- custom parameters

const KINDS: [CustomParam['kind'], string][] = [['float', 'Number'], ['int', 'Whole number'], ['bool', 'On/off'], ['color', 'Colour'], ['menu', 'Menu'], ['text', 'Text'], ['xy', 'Two numbers'], ['xyz', 'Three numbers'], ['pulse', 'Pulse (a button)']];

const defaultFor = (k: CustomParam['kind']): CustomParam['default'] => (k === 'bool' ? false : k === 'color' ? '#ffffff' : k === 'text' || k === 'menu' ? '' : k === 'xy' ? [0, 0] : k === 'xyz' ? [0, 0, 0] : 0);

/** Parameter names: letters, digits and _, not starting with a digit. */
export function cleanKey(s: string): string {
  const k = s.trim().replace(/[^\w]+/g, '_').replace(/^(\d)/, '_$1');
  return k.slice(0, 40);
}

export function CustomParamsDialog(p: { net: Network; op: Op; onClose: () => void }) {
  const builtIn = new Set((OPS[p.op.type]?.params ?? []).map((x) => x.key));
  const [list, setList] = useState<CustomParam[]>(structuredClone(p.op.custom ?? []));
  const edit = (i: number, patch: Partial<CustomParam>) => setList((l) => l.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  const problems = list.map((c, i) => {
    if (!c.key) return 'needs a name';
    if (builtIn.has(c.key)) return 'the operator has a parameter of that name';
    if (list.findIndex((x) => x.key === c.key) !== i) return 'the name is used twice';
    return '';
  });
  const save = () => {
    if (problems.some(Boolean)) return toast('Fix the names first', 'warn');
    updateNet(p.net.id, (n) => {
      const find = (ops: Op[]): Op | undefined => {
        for (const o of ops) {
          if (o.id === p.op.id) return o;
          const c = o.children && find(o.children);
          if (c) return c;
        }
      };
      const o = find(n.ops);
      if (!o) return;
      const keep = new Set(list.map((c) => c.key));
      for (const c of o.custom ?? []) if (!keep.has(c.key)) delete o.params[c.key];
      for (const c of list) if (!(c.key in o.params) || (o.custom ?? []).find((x) => x.key === c.key)?.kind !== c.kind) o.params[c.key] = structuredClone(c.default);
      o.custom = list.length ? list : undefined;
    });
    p.onClose();
  };
  const add = () => setList((l) => [...l, { key: cleanKey(`Value${l.length + 1}`), label: `Value ${l.length + 1}`, kind: 'float', default: 0, min: 0, max: 1 }]);
  const move = (i: number, d: number) => setList((l) => {
    const j = i + d;
    if (j < 0 || j >= l.length) return l;
    const c = [...l];
    [c[i], c[j]] = [c[j], c[i]];
    return c;
  });
  return (
    <Modal title={`Custom parameters of ${p.op.name}`} wide onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={save}>Save</button></>}>
      <p class="small muted" style={{ marginTop: 0 }}>
        Parameters of your own, on the operator's Custom page. Inside it, expressions read them as <code>parent().par.Name</code>;
        outside, <code>op('{p.op.name}').par.Name</code>. Like every parameter they are live values (<code>{p.op.id}.Name</code>) that MIDI and OSC can drive.
      </p>
      <table class="custom-params">
        <thead><tr><th>Name</th><th>Label</th><th>Kind</th><th>Default</th><th>From</th><th>To</th><th>Choices (menu)</th><th /></tr></thead>
        <tbody>
          {list.map((c, i) => (
            <tr key={i} class={problems[i] ? 'bad' : ''} title={problems[i]}>
              <td><Text value={c.key} style={{ width: '110px' }} onChange={(v) => edit(i, { key: cleanKey(v) })} /></td>
              <td><Text value={c.label} style={{ width: '140px' }} onChange={(v) => edit(i, { label: v })} /></td>
              <td><select value={c.kind} onChange={(e) => { const kind = e.currentTarget.value as CustomParam['kind']; edit(i, { kind, default: defaultFor(kind) }); }}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
              <td><DefaultInput c={c} onChange={(v) => edit(i, { default: v })} /></td>
              <td>{(c.kind === 'float' || c.kind === 'int') && <Num value={c.min ?? 0} width={64} onChange={(v) => edit(i, { min: v })} />}</td>
              <td>{(c.kind === 'float' || c.kind === 'int') && <Num value={c.max ?? 1} width={64} onChange={(v) => edit(i, { max: v })} />}</td>
              <td>{c.kind === 'menu' && <Text value={c.options ?? ''} placeholder="A, B, C" style={{ width: '130px' }} onChange={(v) => edit(i, { options: v })} />}</td>
              <td class="row" style={{ gap: '2px' }}>
                <button class="icon ghost" title="Up" onClick={() => move(i, -1)}>↑</button>
                <button class="icon ghost" title="Down" onClick={() => move(i, 1)}>↓</button>
                <button class="icon ghost danger" title="Remove" onClick={() => setList((l) => l.filter((_, k) => k !== i))}>✕</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {problems.some(Boolean) && <p class="small bad">{problems.map((x, i) => (x ? `${list[i].key || `Row ${i + 1}`}: ${x}` : '')).filter(Boolean).join(' · ')}</p>}
      <button onClick={add}>+ Parameter</button>
    </Modal>
  );
}

function DefaultInput(p: { c: CustomParam; onChange: (v: CustomParam['default']) => void }) {
  const c = p.c;
  switch (c.kind) {
    case 'bool': return <input type="checkbox" checked={!!c.default} onChange={(e) => p.onChange(e.currentTarget.checked)} />;
    case 'color': return <input type="color" value={String(c.default || '#ffffff').slice(0, 7)} onChange={(e) => p.onChange(e.currentTarget.value)} />;
    case 'text':
    case 'menu': return <Text value={String(c.default ?? '')} style={{ width: '110px' }} onChange={(v) => p.onChange(v)} />;
    case 'xy':
    case 'xyz': return <Text value={(Array.isArray(c.default) ? c.default : []).join(', ')} style={{ width: '110px' }} onChange={(v) => p.onChange(v.split(',').map((x) => Number(x) || 0).slice(0, c.kind === 'xy' ? 2 : 3))} />;
    case 'pulse': return <span class="small muted">—</span>;
    default: return <Num value={Number(c.default) || 0} width={72} onChange={(v) => p.onChange(c.kind === 'int' ? Math.round(v) : v)} />;
  }
}
