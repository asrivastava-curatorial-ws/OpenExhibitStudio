// The parameter panel of the selected operator: pages of parameters, each a constant, a JavaScript
// expression or a channel bind (or a live value set by a controller), with menus to switch modes,
// learn MIDI/OSC, and editors for scripts, text and tables.

import { useState } from 'preact/hooks';
import type { Network, Op } from '../../shared/model';
import { OPS, FAMILY_COLOR, PANEL_TYPES, type NetworkRuntime } from '../../engine/nodes';
import type { NParam } from '../../engine/nodes/types';
import { Fader, Learnable } from '../../ui/livekit';
import { Text, Num } from '../../ui/kit';
import { doc, live } from '../state';
import { allOps, updateNet, netPath, levelOps } from './model';
import { CustomParamsDialog, saveToPalette } from './palette';
import { KeyEditor } from './keys';

function findOp(net: Network, id: string): Op | undefined {
  return allOps(net).find((o) => o.id === id);
}

export function ParamPanel(p: { net: Network; opId: string; rt: () => NetworkRuntime | null }) {
  const op = findOp(p.net, p.opId);
  const [page, setPage] = useState('');
  const [menu, setMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  if (!op) return <div class="empty">Select an operator (Tab adds one).</div>;
  const def = OPS[op.type];
  const rt = p.rt();
  const params: NParam[] = rt ? rt.params(op) : def?.params ?? [];
  const pages = [...new Set(params.map((x) => x.page ?? def?.label ?? 'Parameters'))];
  const cur = pages.includes(page) ? page : pages[0];
  const st = rt?.states.get(op.id);
  const set = (fn: (o: Op) => void, coalesce = '') => updateNet(p.net.id, (n) => { const o = findOp(n, op.id); if (o) fn(o); }, coalesce);
  const shown = params.filter((x) => (x.page ?? def?.label ?? 'Parameters') === cur);
  const siblings = levelOps(p.net, netPath.value);
  return (
    <div class="nparams">
      <div class="nparams-head" style={{ borderColor: FAMILY_COLOR[op.family] }}>
        <span class="pill" style={{ color: FAMILY_COLOR[op.family], borderColor: FAMILY_COLOR[op.family] }}>{op.family}</span>
        <b>{def?.label ?? op.type}</b>
        <Text value={op.name} style={{ flex: '1' }} onChange={(v) => {
          const name = v.trim().replace(/[^\w]+/g, '_');
          if (name && !siblings.some((x) => x.name === name && x.id !== op.id)) set((o) => void (o.name = name));
        }} />
      </div>
      {def && <p class="hint">{def.help}</p>}
      {st?.error && <p class="hint bad">⚠ {st.error}</p>}
      {st && <p class="small muted">cook {st.ms.toFixed(2)} ms{st.result?.w ? ` · ${st.result.w}×${st.result.h}` : ''}{st.result?.chans ? ` · ${st.result.chans.names.length} channels` : ''}</p>}
      {pages.length > 1 && (
        <div class="tabs">{pages.map((pg) => <button key={pg} class={pg === cur ? 'active' : ''} onClick={() => setPage(pg)}>{pg}</button>)}</div>
      )}
      {shown.map((pd) => <ParamRowN key={pd.key} net={p.net} op={op} pd={pd} set={set} rt={rt} onMenu={(x, y) => setMenu({ key: pd.key, x, y })} />)}
      {op.type === 'textdat' && (
        <textarea class="code" rows={16} value={op.text ?? ''} onInput={(e) => set((o) => void (o.text = e.currentTarget.value), `text:${op.id}`)} />
      )}
      {op.type === 'table' && <TableEditor op={op} set={set} />}
      {op.type === 'animation' && <KeyEditor op={op} set={set} rt={rt} />}
      <div class="small muted" style={{ marginTop: '8px' }}>
        Live address: <code style={{ cursor: 'copy' }} title="Copy" onClick={() => navigator.clipboard?.writeText(`${op.id}.<parameter>`)}>{op.id}.&lt;parameter&gt;</code>
      </div>
      <div class="row wrap" style={{ gap: '6px', marginTop: '8px' }}>
        {op.family === 'COMP' && <button class="small" title="Parameters of your own, read inside with parent().par.Name" onClick={() => setCustomOpen(true)}>Custom parameters…{op.custom?.length ? ` (${op.custom.length})` : ''}</button>}
        <button class="small ghost" title="Keep this operator (and what is inside it) in the palette of this computer, for other networks and exhibits" onClick={() => saveToPalette(op)}>Save to palette…</button>
      </div>
      {menu && <ParamMenu net={p.net} op={op} pkey={menu.key} x={menu.x} y={menu.y} rt={rt} onClose={() => setMenu(null)} />}
      {customOpen && <CustomParamsDialog net={p.net} op={op} onClose={() => setCustomOpen(false)} />}
    </div>
  );
}

function ParamRowN(p: { net: Network; op: Op; pd: NParam; set: (fn: (o: Op) => void, c?: string) => void; rt: NetworkRuntime | null; onMenu: (x: number, y: number) => void }) {
  const { op, pd } = p;
  const livePath = `${op.id}.${pd.key}`;
  const lv = live.params[livePath];
  const expr = op.exprs?.[pd.key];
  const bind = op.binds?.[pd.key];
  const value = lv ?? op.params[pd.key] ?? pd.default;
  const mode = lv !== undefined ? 'live' : bind ? 'bind' : expr !== undefined ? 'expr' : 'const';
  const setVal = (v: any, commit = true) => p.set((o) => void (o.params[pd.key] = v), commit ? '' : `p:${op.id}:${pd.key}`);
  const current = p.rt ? p.rt.paramValues(op)[pd.key] : value;
  const learnTarget = { kind: 'param' as const, param: livePath, min: pd.min ?? 0, max: pd.max ?? 1, label: `${op.name} ${pd.label}`, integer: pd.kind === 'int' };
  let control: any;
  if (mode === 'expr') {
    control = <Text class="expr" mono value={expr ?? ''} title={`= ${String(current)}`} onChange={(v) => p.set((o) => { o.exprs = { ...o.exprs, [pd.key]: v }; })} />;
  } else if (mode === 'bind') {
    const src = allOps(p.net).find((o) => o.id === bind!.op);
    control = <span class="bind" title={`= ${String(current)}`}>← {src?.name ?? '?'} : {bind!.chan} <small>({Number(current).toFixed(3)})</small></span>;
  } else {
    switch (pd.kind) {
      case 'float':
      case 'int': {
        const n = Number(value) || 0;
        const min = pd.min ?? 0, max = pd.max ?? 1;
        const round = (x: number) => (pd.kind === 'int' ? Math.round(x) : Math.round(x * 10000) / 10000);
        control = (
          <div class="row" style={{ gap: '4px' }}>
            <div class="grow"><Fader value={Math.min(max, Math.max(min, n))} min={min} max={max} onChange={(x) => setVal(round(x), false)} onCommit={(x) => setVal(round(x))} dbl={Number(pd.default)} /></div>
            <Num value={round(n)} step={pd.kind === 'int' ? 1 : (max - min) / 200} width={70} onChange={(x) => setVal(round(x))} />
          </div>
        );
        break;
      }
      case 'bool': control = <input type="checkbox" checked={!!value} onChange={(e) => setVal(e.currentTarget.checked)} />; break;
      case 'color': control = <div class="row" style={{ gap: '4px' }}><input type="color" value={String(value).slice(0, 7)} onInput={(e) => setVal(e.currentTarget.value, false)} onChange={(e) => setVal(e.currentTarget.value)} /><code>{String(value)}</code></div>; break;
      case 'menu': control = <select value={String(value)} onChange={(e) => setVal(e.currentTarget.value)}>{(pd.options ?? []).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>; break;
      case 'text': control = <Text value={String(value ?? '')} onChange={(v) => setVal(v)} />; break;
      case 'code': control = <textarea class="code" rows={12} value={String(value ?? '')} spellcheck={false} onInput={(e) => setVal(e.currentTarget.value, false)} onChange={(e) => setVal(e.currentTarget.value)} />; break;
      case 'xy':
      case 'xyz': {
        const a = Array.isArray(value) ? value : (pd.default as number[]);
        control = (
          <div class="row" style={{ gap: '3px' }}>
            {a.map((x: number, i: number) => <Num key={i} step={0.01} value={Math.round(x * 1000) / 1000} width={64} onChange={(v) => { const b = [...a]; b[i] = v; setVal(b); }} />)}
          </div>
        );
        break;
      }
      case 'op': {
        const list = allOps(p.net).filter((o) => o.id !== op.id && (!pd.family || o.family === pd.family));
        control = (
          <select value={String(value ?? '')} onChange={(e) => setVal(e.currentTarget.value)}>
            <option value="">— none —</option>
            {list.map((o) => <option key={o.id} value={o.name}>{o.name} ({OPS[o.type]?.label ?? o.type})</option>)}
          </select>
        );
        break;
      }
      case 'asset': {
        const kinds = (pd.assetKind ?? '').split('|');
        const list = Object.values(doc.value?.assets ?? {}).filter((a) => !pd.assetKind || kinds.includes(a.kind));
        control = (
          <select value={String(value ?? '')} onChange={(e) => setVal(e.currentTarget.value)}>
            <option value="">— choose a file —</option>
            {list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        );
        break;
      }
      case 'pulse': control = <button class="small" onClick={() => live.setParams({ [livePath]: Date.now() })}>Pulse</button>; break;
      default: control = <span class="small muted">{String(value)}</span>;
    }
  }
  return (
    <div class={`nprow ${mode}`}>
      <span class="nplabel" title={`${pd.help ?? pd.label} — right-click for expression, bind, reset`} onContextMenu={(e) => { e.preventDefault(); p.onMenu(e.clientX, e.clientY); }}
>{pd.label}</span>
      <Learnable target={learnTarget} mapped={doc.value?.controls ?? []} class="grow">{control}</Learnable>
    </div>
  );
}

function ParamMenu(p: { net: Network; op: Op; pkey: string; x: number; y: number; rt: NetworkRuntime | null; onClose: () => void }) {
  const op = p.op;
  const set = (fn: (o: Op) => void) => updateNet(p.net.id, (n) => { const o = allOps(n).find((x) => x.id === op.id); if (o) fn(o); });
  const [binding, setBinding] = useState(false);
  const livePath = `${op.id}.${p.pkey}`;
  const chops = allOps(p.net).filter((o) => o.family === 'CHOP' || (o.family === 'COMP' && (PANEL_TYPES.includes(o.type) || o.type === 'animation')));
  return (
    <div class="modal-back" style={{ background: 'transparent' }} onPointerDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div class="ctxmenu" style={{ left: `${Math.min(p.x, innerWidth - 260)}px`, top: `${Math.min(p.y, innerHeight - 320)}px`, width: '250px' }}>
        {!binding ? (
          <>
            <button onClick={() => { set((o) => { o.exprs = { ...o.exprs, [p.pkey]: JSON.stringify(o.params[p.pkey] ?? 0) }; if (o.binds) delete o.binds[p.pkey]; }); p.onClose(); }}>Expression (JavaScript)</button>
            <button onClick={() => setBinding(true)}>Bind to a channel…</button>
            <button onClick={() => { set((o) => { if (o.exprs) delete o.exprs[p.pkey]; if (o.binds) delete o.binds[p.pkey]; }); live.setParams({ [livePath]: null }); p.onClose(); }}>Constant (remove expression and bind)</button>
            <hr />
            <button onClick={() => { const pd = p.rt?.params(op).find((x) => x.key === p.pkey); if (pd) set((o) => void (o.params[p.pkey] = structuredClone(pd.default))); p.onClose(); }}>Reset to default</button>
            {live.params[livePath] !== undefined && <button onClick={() => { live.setParams({ [livePath]: null }); p.onClose(); }}>Clear the live value</button>}
            <button onClick={() => { navigator.clipboard?.writeText(livePath); p.onClose(); }}>Copy live address ({livePath})</button>
          </>
        ) : (
          <div style={{ maxHeight: '300px', overflow: 'auto' }}>
            <div class="small muted" style={{ padding: '4px 8px' }}>Bind {p.pkey} to:</div>
            {chops.map((c) => {
              const names = p.rt?.cook(c.id)?.chans?.names ?? [];
              return names.map((n) => (
                <button key={`${c.id}:${n}`} onClick={() => { set((o) => { o.binds = { ...o.binds, [p.pkey]: { op: c.id, chan: n } }; if (o.exprs) delete o.exprs[p.pkey]; }); p.onClose(); }}>{c.name} : {n}</button>
              ));
            })}
            {!chops.length && <div class="small muted" style={{ padding: '4px 8px' }}>No CHOPs in this network yet.</div>}
          </div>
        )}
      </div>
    </div>
  );
}

function TableEditor(p: { op: Op; set: (fn: (o: Op) => void, c?: string) => void }) {
  const rows = p.op.table ?? [];
  const cols = Math.max(1, ...rows.map((r) => r.length));
  return (
    <div class="ntable">
      <table>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {Array.from({ length: cols }, (_, j) => (
                <td key={j}><Text value={r[j] ?? ''} onChange={(v) => p.set((o) => { o.table![i][j] = v; })} /></td>
              ))}
              <td><button class="icon ghost danger" onClick={() => p.set((o) => void o.table!.splice(i, 1))}>✕</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div class="row" style={{ marginTop: '4px' }}>
        <button class="small" onClick={() => p.set((o) => void (o.table ??= []).push(Array(cols).fill('')))}>+ Row</button>
        <button class="small" onClick={() => p.set((o) => void (o.table ??= [[]]).forEach((r) => r.push('')))}>+ Column</button>
      </div>
    </div>
  );
}
