// Small UI kit shared by Studio and the Runner: fields, inputs, tabs, dialogs, toasts.

import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

// ---------------------------------------------------------------- toasts

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'ok' | 'warn' | 'error';
}

export const toasts = signal<Toast[]>([]);
let toastId = 0;

export function toast(text: string, kind: Toast['kind'] = 'info', ms = 4000) {
  const id = ++toastId;
  toasts.value = [...toasts.value, { id, text, kind }].slice(-5);
  setTimeout(() => (toasts.value = toasts.value.filter((t) => t.id !== id)), kind === 'error' ? Math.max(ms, 8000) : ms);
}

export function errorToast(e: unknown) {
  toast(String((e as Error)?.message ?? e), 'error');
}

export function Toasts() {
  return (
    <div class="toasts">
      {toasts.value.map((t) => (
        <div key={t.id} class={`toast ${t.kind}`} onClick={() => (toasts.value = toasts.value.filter((x) => x.id !== t.id))}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- fields

export function Field(p: { label: string; hint?: string; inline?: boolean; children: ComponentChildren }) {
  return (
    <label class={`field${p.inline ? ' inline' : ''}`} title={p.hint}>
      <span>{p.label}</span>
      {p.children}
    </label>
  );
}

/** Text input that commits on Enter or blur (and while typing when `live`). */
export function Text(p: { value: string; onChange: (v: string) => void; placeholder?: string; live?: boolean; multiline?: boolean; mono?: boolean; disabled?: boolean }) {
  const [v, setV] = useState(p.value ?? '');
  useEffect(() => setV(p.value ?? ''), [p.value]);
  const commit = () => v !== p.value && p.onChange(v);
  const common = {
    value: v,
    placeholder: p.placeholder,
    disabled: p.disabled,
    style: p.mono ? { fontFamily: 'var(--mono)' } : { fontFamily: 'var(--content), var(--mono)' },
    onInput: (e: any) => {
      setV(e.currentTarget.value);
      if (p.live) p.onChange(e.currentTarget.value);
    },
    onBlur: commit,
  };
  if (p.multiline) return <textarea {...common} rows={3} />;
  return <input type="text" {...common} onKeyDown={(e) => e.key === 'Enter' && commit()} />;
}

export function Num(p: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; disabled?: boolean; width?: number }) {
  const [v, setV] = useState(String(p.value ?? 0));
  useEffect(() => setV(String(roundTo(p.value ?? 0))), [p.value]);
  const commit = () => {
    let n = parseFloat(v);
    if (!Number.isFinite(n)) return setV(String(p.value));
    if (p.min !== undefined) n = Math.max(p.min, n);
    if (p.max !== undefined) n = Math.min(p.max, n);
    if (n !== p.value) p.onChange(n);
  };
  return (
    <input
      type="number" value={v} min={p.min} max={p.max} step={p.step ?? 'any'} disabled={p.disabled} style={p.width ? { width: `${p.width}px` } : undefined}
      onInput={(e) => setV(e.currentTarget.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()}
      onWheel={(e) => (e.currentTarget as HTMLInputElement).blur()}
    />
  );
}

function roundTo(x: number) {
  return Math.round(x * 10000) / 10000;
}

export function Range(p: { value: number; onChange: (v: number) => void; min: number; max: number; step?: number; showValue?: boolean }) {
  return (
    <div class="row">
      <input type="range" min={p.min} max={p.max} step={p.step ?? 0.01} value={p.value} onInput={(e) => p.onChange(parseFloat(e.currentTarget.value))} />
      {p.showValue !== false && <span class="small muted" style={{ minWidth: '44px', textAlign: 'right' }}>{roundTo(p.value)}</span>}
    </div>
  );
}

export function Select<T extends string>(p: { value: T; onChange: (v: T) => void; options: [T, string][]; disabled?: boolean }) {
  return (
    <select value={p.value} disabled={p.disabled} onChange={(e) => p.onChange(e.currentTarget.value as T)}>
      {p.options.map(([v, l]) => (
        <option key={v} value={v}>{l}</option>
      ))}
    </select>
  );
}

export function Check(p: { value: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label class="row" style={{ gap: '6px', cursor: 'pointer', marginBottom: '6px' }} title={p.hint}>
      <input type="checkbox" checked={!!p.value} onChange={(e) => p.onChange(e.currentTarget.checked)} />
      <span>{p.label}</span>
    </label>
  );
}

export function Color(p: { value: string; onChange: (v: string) => void; allowNone?: boolean }) {
  const v = p.value || '';
  return (
    <div class="row">
      <input type="color" value={/^#[0-9a-f]{6}$/i.test(v) ? v : '#000000'} onInput={(e) => p.onChange(e.currentTarget.value)} />
      <Text value={v} onChange={p.onChange} mono placeholder={p.allowNone ? 'none' : ''} />
      {p.allowNone && v && <button class="icon ghost" title="None" onClick={() => p.onChange('')}>✕</button>}
    </div>
  );
}

export function Tabs<T extends string>(p: { value: T; onChange: (v: T) => void; tabs: [T, string][] }) {
  return (
    <div class="tabs">
      {p.tabs.map(([v, l]) => (
        <button key={v} class={p.value === v ? 'active' : ''} onClick={() => p.onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

export function Modal(p: { title: string; onClose: () => void; children: ComponentChildren; wide?: boolean; actions?: ComponentChildren }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && p.onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  return (
    <div class="modal-back" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()} data-ui>
      <div class={`modal${p.wide ? ' wide' : ''}`}>
        <div class="row" style={{ marginBottom: '10px' }}>
          <h2 class="grow" style={{ margin: 0 }}>{p.title}</h2>
          <button class="icon ghost" onClick={p.onClose}>✕</button>
        </div>
        {p.children}
        {p.actions && <div class="actions">{p.actions}</div>}
      </div>
    </div>
  );
}

/** Promise-based confirm/prompt dialogs rendered by <Dialogs/>. */
interface Ask {
  title: string;
  text?: string;
  input?: string;
  ok: string;
  danger?: boolean;
  resolve: (v: string | null) => void;
}
const asking = signal<Ask | null>(null);

export function confirmBox(title: string, text = '', ok = 'OK', danger = false): Promise<boolean> {
  return new Promise((r) => (asking.value = { title, text, ok, danger, resolve: (v) => r(v !== null) }));
}

export function promptBox(title: string, value = '', text = '', ok = 'OK'): Promise<string | null> {
  return new Promise((r) => (asking.value = { title, text, input: value, ok, resolve: r }));
}

export function Dialogs() {
  const a = asking.value;
  const ref = useRef<HTMLInputElement>(null);
  const [v, setV] = useState('');
  useEffect(() => {
    if (a?.input !== undefined) {
      setV(a.input);
      setTimeout(() => ref.current?.select(), 30);
    }
  }, [a]);
  if (!a) return null;
  const close = (val: string | null) => {
    asking.value = null;
    a.resolve(val);
  };
  return (
    <Modal title={a.title} onClose={() => close(null)} actions={<>
      <button onClick={() => close(null)}>Cancel</button>
      <button class={a.danger ? 'danger' : 'primary'} onClick={() => close(a.input !== undefined ? v : '')}>{a.ok}</button>
    </>}>
      {a.text && <p class="muted">{a.text}</p>}
      {a.input !== undefined && <input ref={ref} type="text" value={v} onInput={(e) => setV(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && close(v)} />}
    </Modal>
  );
}

/** Small section header with optional actions on the right. */
export function Section(p: { title: string; actions?: ComponentChildren; children?: ComponentChildren; open?: boolean }) {
  const [open, setOpen] = useState(p.open !== false);
  return (
    <div style={{ marginBottom: '10px' }}>
      <div class="row" style={{ cursor: 'pointer', margin: '4px 0 6px' }} onClick={() => setOpen(!open)}>
        <span class="muted small">{open ? '▾' : '▸'}</span>
        <h3 class="grow" style={{ margin: 0 }}>{p.title}</h3>
        <span onClick={(e) => e.stopPropagation()}>{p.actions}</span>
      </div>
      {open && p.children}
    </div>
  );
}

export function Kbd(p: { children: ComponentChildren }) {
  return <kbd>{p.children}</kbd>;
}

export function Empty(p: { children: ComponentChildren }) {
  return <div class="empty">{p.children}</div>;
}

export type Style = Record<string, string | number>;
