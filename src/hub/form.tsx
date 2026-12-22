// Filling in a visitor form (tracker): Studio's Visitors tab and the staff page use the same fields.
// Counts have ＋ and − buttons, stopwatches start and stop, scales are a row of buttons.

import { useEffect, useRef, useState } from 'preact/hooks';
import { clock, type Tracker, type TrackerField } from './types';

function Stopwatch(p: { value: number; onChange: (v: number) => void }) {
  const [running, setRunning] = useState<number | null>(null);
  const base = useRef(p.value);
  const [, tick] = useState(0);
  useEffect(() => {
    if (running === null) return;
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [running]);
  const now = running === null ? p.value : base.current + (Date.now() - running) / 1000;
  return (
    <div class="hf-row">
      <span class="hf-clock">{clock(now)}</span>
      {running === null
        ? <button type="button" class="hf-go" onClick={() => { base.current = p.value; setRunning(Date.now()); }}>{p.value ? '▶ Go on' : '▶ Start'}</button>
        : <button type="button" class="hf-stop" onClick={() => { p.onChange(Math.round(now)); setRunning(null); }}>■ Stop</button>}
      <button type="button" class="hf-ghost" disabled={running !== null || !p.value} onClick={() => p.onChange(0)}>Reset</button>
    </div>
  );
}

function FieldInput(p: { f: TrackerField; value: any; onChange: (v: any) => void }) {
  const { f, value } = p;
  switch (f.type) {
    case 'count':
      return (
        <div class="hf-row">
          <button type="button" class="hf-ghost" onClick={() => p.onChange(Math.max(f.min ?? 0, (value ?? 0) - 1))}>−</button>
          <span class="hf-n">{value ?? 0}</span>
          <button type="button" class="hf-go" onClick={() => p.onChange(Math.min(f.max ?? 1e9, (value ?? 0) + 1))}>＋</button>
        </div>
      );
    case 'choice':
      return <div class="hf-chips">{(f.options ?? []).map((o) => <button type="button" key={o} class={`hf-chip${value === o ? ' on' : ''}`} onClick={() => p.onChange(value === o ? undefined : o)}>{o}</button>)}</div>;
    case 'multi': {
      const list: string[] = value ?? [];
      return <div class="hf-chips">{(f.options ?? []).map((o) => <button type="button" key={o} class={`hf-chip${list.includes(o) ? ' on' : ''}`} onClick={() => p.onChange(list.includes(o) ? list.filter((x) => x !== o) : [...list, o])}>{o}</button>)}</div>;
    }
    case 'scale': {
      const lo = f.min ?? 1, hi = f.max ?? 5, step = f.step || 1;
      const n = Math.min(21, Math.floor((hi - lo) / step) + 1);
      return <div class="hf-chips">{Array.from({ length: n }, (_, k) => lo + k * step).map((x) => <button type="button" key={x} class={`hf-chip num${value === x ? ' on' : ''}`} onClick={() => p.onChange(value === x ? undefined : x)}>{x}</button>)}</div>;
    }
    case 'yesno':
      return <div class="hf-chips">{([[true, 'Yes'], [false, 'No']] as [boolean, string][]).map(([v, l]) => <button type="button" key={l} class={`hf-chip${value === v ? ' on' : ''}`} onClick={() => p.onChange(value === v ? undefined : v)}>{l}</button>)}</div>;
    case 'timer':
      return <Stopwatch value={value ?? 0} onChange={p.onChange} />;
    case 'number':
      return <input class="hf-input" type="number" inputMode="decimal" value={value ?? ''} min={f.min} max={f.max} step={f.step || 'any'} onInput={(e) => { const v = e.currentTarget.value; p.onChange(v === '' ? undefined : Number(v)); }} />;
    default:
      return <textarea class="hf-input" rows={2} value={value ?? ''} onInput={(e) => p.onChange(e.currentTarget.value)} />;
  }
}

/** A visitor form to fill in; `onSave` gets the values and resolves when kept (then the form clears). */
export function FormFill(p: { tracker: Tracker; onSave: (values: Record<string, any>) => Promise<unknown> }) {
  const [values, setValues] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const missing = p.tracker.fields.filter((f) => f.required && (values[f.id] === undefined || values[f.id] === '' || (Array.isArray(values[f.id]) && !values[f.id].length)));
  const empty = !Object.values(values).some((v) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length));
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await p.onSave(values);
      setValues({});
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="hf">
      {p.tracker.fields.map((f) => (
        <div key={f.id} class="hf-field">
          <div class="hf-label">{f.label || 'Untitled'}{f.required && <span class="hf-req"> *</span>}</div>
          <FieldInput f={f} value={values[f.id]} onChange={(v) => setValues({ ...values, [f.id]: v })} />
        </div>
      ))}
      {error && <div class="hf-error">{error}</div>}
      <div class="hf-row">
        <button type="button" class="hf-save" disabled={busy || empty || missing.length > 0} onClick={save}>{busy ? 'Saving…' : 'Save answer'}</button>
        <button type="button" class="hf-ghost" disabled={busy || empty} onClick={() => setValues({})}>Clear</button>
        {missing.length > 0 && !empty && <span class="hf-hint">Still needed: {missing.map((f) => f.label).join(', ')}</span>}
      </div>
    </div>
  );
}
