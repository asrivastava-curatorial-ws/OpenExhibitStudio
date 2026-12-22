// Parameter rows for effects, generators and clip settings: a control by kind, the live value when
// a controller or rule overrides it, an LFO / audio modulator, and MIDI/OSC/key learning.

import { useState } from 'preact/hooks';
import type { Modulator } from '../../shared/model';
import type { FxParam } from '../../engine/live/effects';
import { Fader, Learnable, learn } from '../../ui/livekit';
import { Select } from '../../ui/kit';
import { doc, live, assetsOf } from '../state';

export function ParamControl(p: { def: FxParam; value: any; onChange: (v: any, commit: boolean) => void }) {
  const d = p.def;
  const v = p.value ?? d.default;
  switch (d.kind) {
    case 'float':
    case 'int': {
      const min = d.min ?? 0, max = d.max ?? 1;
      const n = Number(v) || 0;
      const round = (x: number) => (d.kind === 'int' ? Math.round(x) : d.step ? Math.round(x / d.step) * d.step : Math.round(x * 1000) / 1000);
      return (
        <div class="row" style={{ gap: '4px' }}>
          <div class="grow"><Fader value={n} min={min} max={max} onChange={(x) => p.onChange(round(x), false)} onCommit={(x) => p.onChange(round(x), true)} dbl={Number(d.default)} /></div>
          <input type="number" value={round(n)} step={d.kind === 'int' ? 1 : d.step ?? (max - min) / 100} style={{ width: '64px' }}
            onChange={(e) => p.onChange(round(parseFloat(e.currentTarget.value) || 0), true)} />
        </div>
      );
    }
    case 'bool':
      return <input type="checkbox" checked={!!v} onChange={(e) => p.onChange(e.currentTarget.checked, true)} />;
    case 'color':
      return (
        <div class="row" style={{ gap: '4px' }}>
          <input type="color" value={/^#[0-9a-f]{6}/i.test(String(v)) ? String(v).slice(0, 7) : '#000000'} onInput={(e) => p.onChange(e.currentTarget.value, false)} onChange={(e) => p.onChange(e.currentTarget.value, true)} />
          <span class="small muted">{String(v)}</span>
        </div>
      );
    case 'choice':
      return <Select value={String(Number(v) || 0)} onChange={(x) => p.onChange(Number(x), true)} options={(d.options ?? []).map((o, i) => [String(i), o] as [string, string])} />;
    case 'point': {
      const a = Array.isArray(v) ? v : (d.default as number[]);
      return (
        <div class="row" style={{ gap: '4px' }}>
          <XYPad value={[Number(a[0]) || 0, Number(a[1]) || 0]} onChange={(xy, c) => p.onChange(xy, c)} />
          <input type="number" step={0.01} value={Math.round(a[0] * 100) / 100} style={{ width: '56px' }} onChange={(e) => p.onChange([parseFloat(e.currentTarget.value) || 0, a[1]], true)} />
          <input type="number" step={0.01} value={Math.round(a[1] * 100) / 100} style={{ width: '56px' }} onChange={(e) => p.onChange([a[0], parseFloat(e.currentTarget.value) || 0], true)} />
        </div>
      );
    }
    case 'image':
      return <Select value={String(v || '')} onChange={(x) => p.onChange(x, true)} options={[['', '— no picture —'], ...assetsOf('image').map((a) => [a.id, a.name] as [string, string])]} />;
    case 'network':
      return <Select value={String(v || '')} onChange={(x) => p.onChange(x, true)} options={[['', '— choose a network —'], ...(doc.value?.networks ?? []).map((n) => [n.id, n.name] as [string, string])]} />;
    case 'text':
      return d.key === 'text' ? <textarea rows={2} value={String(v)} onInput={(e) => p.onChange(e.currentTarget.value, false)} onChange={(e) => p.onChange(e.currentTarget.value, true)} /> : <input type="text" value={String(v)} onChange={(e) => p.onChange(e.currentTarget.value, true)} />;
  }
}

function XYPad(p: { value: [number, number]; onChange: (v: [number, number], commit: boolean) => void }) {
  const down = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    const pick = (ev: PointerEvent): [number, number] => {
      const r = el.getBoundingClientRect();
      return [Math.round(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * 1000) / 1000, Math.round(Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) * 1000) / 1000];
    };
    let v = pick(e);
    p.onChange(v, false);
    const move = (ev: PointerEvent) => p.onChange((v = pick(ev)), false);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      p.onChange(v, true);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div onPointerDown={down as any} style={{ width: '44px', height: '26px', flex: 'none', position: 'relative', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: '3px', cursor: 'crosshair', touchAction: 'none' }}>
      <div style={{ position: 'absolute', left: `calc(${p.value[0] * 100}% - 3px)`, top: `calc(${p.value[1] * 100}% - 3px)`, width: '6px', height: '6px', borderRadius: '50%', background: 'var(--accent)' }} />
    </div>
  );
}

/** One parameter: `id` is the entity (effect, clip) whose `<id>.<key>` live value may override it. */
export function ParamRow(p: {
  id: string; def: FxParam; doc: any; onDoc: (v: any, commit: boolean) => void;
  mod?: Modulator; onMod?: (m: Modulator | undefined) => void; label?: string;
}) {
  const path = `${p.id}.${p.def.key}`;
  const params = live.params;
  const overridden = path in params;
  const value = overridden ? params[path] : p.doc;
  const [modOpen, setModOpen] = useState(false);
  const numeric = p.def.kind === 'float' || p.def.kind === 'int';
  const mapped = doc.value?.controls ?? [];
  return (
    <div class={`prow${overridden ? ' live' : ''}`} style={{ position: 'relative' }}>
      <span class="plabel" title={`${p.label ?? p.def.label} — live parameter ${path}${overridden ? ' (set live: right-click to reset)' : ''}`}
        onContextMenu={(e) => {
          e.preventDefault();
          if (overridden) live.setParams({ [path]: null });
          else navigator.clipboard?.writeText(path).catch(() => {});
        }}>{p.label ?? p.def.label}</span>
      <Learnable target={{ kind: 'param', param: path, min: numeric ? p.def.min ?? 0 : 0, max: numeric ? p.def.max ?? 1 : 1, label: p.label ?? p.def.label, integer: p.def.kind === 'int' || p.def.kind === 'choice' }} mapped={mapped}>
        <ParamControl def={p.def} value={value} onChange={(v, commit) => {
          // A live value set by a controller gives way to editing in Studio.
          if (overridden) live.setParams({ [path]: null });
          p.onDoc(v, commit);
        }} />
      </Learnable>
      <span class="row" style={{ gap: '2px' }}>
        {numeric && p.onMod && <button class={`pbtn ghost${p.mod ? ' on' : ''}`} title="Move with an LFO or the music" onClick={() => setModOpen(!modOpen)}>∿</button>}
      </span>
      {modOpen && p.onMod && (
        <ModEditor def={p.def} mod={p.mod} onChange={p.onMod} onClose={() => setModOpen(false)} />
      )}
    </div>
  );
}

function ModEditor(p: { def: FxParam; mod?: Modulator; onChange: (m: Modulator | undefined) => void; onClose: () => void }) {
  const min = p.def.min ?? 0, max = p.def.max ?? 1;
  const m: Modulator = p.mod ?? { type: 'lfo', shape: 'sine', rate: 1, sync: 'beats', min, max };
  const set = (patch: Partial<Modulator>) => p.onChange({ ...m, ...patch });
  return (
    <div class="mod-pop" onPointerDown={(e) => e.stopPropagation()}>
      <div class="row" style={{ marginBottom: '6px' }}>
        <b class="grow small">Move {p.def.label.toLowerCase()}</b>
        {p.mod && <button class="small danger" onClick={() => { p.onChange(undefined); p.onClose(); }}>Remove</button>}
        <button class="small" onClick={p.onClose}>Done</button>
      </div>
      <div class="col" style={{ gap: '5px' }}>
        <Select value={m.type} onChange={(type) => set({ type })} options={[['lfo', 'LFO (wave)'], ['random', 'Smooth random'], ['audio', 'Follow the sound']]} />
        {m.type === 'lfo' && <Select value={m.shape ?? 'sine'} onChange={(shape) => set({ shape })} options={[['sine', 'Sine'], ['triangle', 'Triangle'], ['saw', 'Ramp up'], ['ramp-down', 'Ramp down'], ['square', 'Square'], ['random', 'Random steps']]} />}
        {m.type !== 'audio' && (
          <div class="row" style={{ gap: '4px' }}>
            <input type="number" step={0.05} min={0.01} value={m.rate} style={{ width: '70px' }} onChange={(e) => set({ rate: Math.max(0.01, parseFloat(e.currentTarget.value) || 1) })} />
            <Select value={m.sync} onChange={(sync) => set({ sync })} options={[['beats', 'beats per cycle'], ['hz', 'cycles per second']]} />
          </div>
        )}
        {m.type === 'audio' && (
          <div class="row" style={{ gap: '4px' }}>
            <Select value={m.band ?? 'level'} onChange={(band) => set({ band })} options={[['level', 'Loudness'], ['bass', 'Bass'], ['mid', 'Mids'], ['high', 'Highs']]} />
            <span class="small muted">gain</span>
            <input type="number" step={0.1} value={m.gain ?? 1} style={{ width: '60px' }} onChange={(e) => set({ gain: parseFloat(e.currentTarget.value) || 1 })} />
          </div>
        )}
        <div class="row" style={{ gap: '4px' }}>
          <span class="small muted">from</span>
          <input type="number" step={(max - min) / 100} value={m.min} style={{ width: '70px' }} onChange={(e) => set({ min: parseFloat(e.currentTarget.value) || 0 })} />
          <span class="small muted">to</span>
          <input type="number" step={(max - min) / 100} value={m.max} style={{ width: '70px' }} onChange={(e) => set({ max: parseFloat(e.currentTarget.value) || 0 })} />
        </div>
        {m.type === 'audio' && <span class="small muted">Uses this computer's microphone or line input.</span>}
        {learn.value.on && <span class="small warn">Mapping mode is on.</span>}
      </div>
    </div>
  );
}
