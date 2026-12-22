// Controls for live work (mixer, nodes, mapping): faders, knobs and buttons bound to live values,
// and learning MIDI / OSC / keyboard mappings by clicking a control and moving a controller.

import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { Action, ControlMapping } from '../shared/model';
import { newId } from '../shared/model';
import type { Live } from '../shared/api';

// ---------------------------------------------------------------- live values in interfaces

/** Re-renders at most once per animation frame when live values change. */
export function useLiveParams(live: Live): Record<string, any> {
  const [, setRev] = useState(0);
  useEffect(() => {
    let pending = false;
    let raf = 0;
    const bump = () => {
      if (pending) return;
      pending = true;
      raf = requestAnimationFrame(() => {
        pending = false;
        setRev((n) => n + 1);
      });
    };
    const offs = [live.on('params', bump), live.on('hello', bump)];
    return () => {
      offs.forEach((o) => o());
      cancelAnimationFrame(raf);
    };
  }, [live]);
  return live.params;
}

/** Calls `fn` every animation frame while mounted (progress bars, meters). */
export function useFrame(fn: (now: number) => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let raf = 0;
    const loop = (t: number) => {
      ref.current(t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
}

// ---------------------------------------------------------------- learning mappings

export type LearnTarget =
  | { kind: 'param'; param: string; min: number; max: number; label: string; mode?: 'value' | 'toggle' | 'press'; integer?: boolean }
  | { kind: 'actions'; actions: Action[]; release?: boolean; label: string };

export const learn = signal<{ on: boolean; target: LearnTarget | null; last: string }>({ on: false, target: null, last: '' });

/** Key a target is identified by (to show the inputs mapped to it). */
export function targetKey(t: LearnTarget): string {
  return t.kind === 'param' ? `p:${t.param}` : `a:${JSON.stringify(t.actions)}`;
}

export function mappingKey(m: ControlMapping): string {
  return m.target === 'param' ? `p:${m.param}` : `a:${JSON.stringify(m.actions)}`;
}

/** Short text for an input id: "CC 7 ch1", "Note C4", "Key A", "OSC /fader1". */
export function inputLabel(id: string): string {
  const p = id.split(':');
  if (p[0] === 'midi') {
    if (p[1] === 'cc') return `CC${p[3]}${p[2] !== '1' ? `/${p[2]}` : ''}`;
    if (p[1] === 'note') {
      const n = Number(p[3]);
      const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
      return `${names[n % 12]}${Math.floor(n / 12) - 1}${p[2] !== '1' ? `/${p[2]}` : ''}`;
    }
    if (p[1] === 'pb') return `Bend/${p[2]}`;
    if (p[1] === 'pc') return `PC${p[3]}`;
  }
  if (p[0] === 'key') return `Key ${p.slice(1).join(':') === ' ' ? 'Space' : p.slice(1).join(':').toUpperCase()}`;
  if (p[0] === 'osc') return `OSC ${p.slice(1).join(':')}`;
  if (p[0] === 'ch') return `Ch ${p.slice(1).join(':')}`;
  if (p[0] === 'dmx') return `DMX ${p[1]}.${p[2]}`;
  return id;
}

/** Turns an input into a mapping for the current target. Returns the new list of mappings. */
export function addMapping(list: ControlMapping[], input: string, t: LearnTarget): ControlMapping[] {
  const isButton = input.startsWith('key:') || input.startsWith('midi:note') || input.startsWith('midi:pc');
  const m: ControlMapping = t.kind === 'param'
    ? { id: newId('M'), name: t.label, input, target: 'param', param: t.param, min: t.min, max: t.max, mode: t.mode ?? (isButton ? 'toggle' : 'value'), integer: t.integer }
    : { id: newId('M'), name: t.label, input, target: 'actions', actions: t.actions, release: t.release };
  // One input drives one target.
  return [...list.filter((x) => x.input !== input), m];
}

// ---------------------------------------------------------------- widgets

/** Wraps a control: in learn mode it can be clicked to become the mapping target and shows its inputs. */
export function Learnable(p: { target: LearnTarget; mapped: ControlMapping[]; children: ComponentChildren; class?: string; style?: any }) {
  const l = learn.value;
  const key = targetKey(p.target);
  const inputs = p.mapped.filter((m) => mappingKey(m) === key);
  const selected = l.on && l.target && targetKey(l.target) === key;
  return (
    <div
      class={`learnable${l.on ? ' learning' : ''}${selected ? ' selected' : ''}${p.class ? ` ${p.class}` : ''}`}
      style={p.style}
      onPointerDownCapture={(e) => {
        if (!learn.value.on) return;
        e.stopPropagation();
        e.preventDefault();
        learn.value = { ...learn.value, target: p.target };
      }}
      onClickCapture={(e) => {
        if (learn.value.on) {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
    >
      {p.children}
      {inputs.length > 0 && <span class="map-badge" title={inputs.map((m) => m.input).join(', ')}>{inputs.map((m) => inputLabel(m.input)).join(' ')}</span>}
    </div>
  );
}

/** A slider drawn like a mixer fader; `onChange` while dragging, `onCommit` on release. */
export function Fader(p: { value: number; min?: number; max?: number; vertical?: boolean; onChange: (v: number) => void; onCommit?: (v: number) => void; label?: string; color?: string; length?: number; dbl?: number; title?: string }) {
  const min = p.min ?? 0, max = p.max ?? 1;
  const ref = useRef<HTMLDivElement>(null);
  const frac = Math.min(1, Math.max(0, (p.value - min) / (max - min || 1)));
  const pick = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const f = p.vertical ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
    return min + Math.min(1, Math.max(0, f)) * (max - min);
  };
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    let v = pick(e);
    p.onChange(v);
    const move = (ev: PointerEvent) => {
      v = pick(ev);
      p.onChange(v);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      p.onCommit?.(v);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const len = p.length ? `${p.length}px` : undefined;
  return (
    <div class={`fader${p.vertical ? ' vertical' : ''}`} title={p.title ?? `${p.label ?? ''} ${Math.round(p.value * 100) / 100}`} style={p.vertical ? { height: len } : { width: len }}
      onDblClick={() => { if (p.dbl !== undefined) { p.onChange(p.dbl); p.onCommit?.(p.dbl); } }}>
      <div ref={ref} class="track" onPointerDown={down as any}>
        <div class="fill" style={p.vertical ? { height: `${frac * 100}%`, background: p.color } : { width: `${frac * 100}%`, background: p.color }} />
        <div class="thumb" style={p.vertical ? { bottom: `calc(${frac * 100}% - 4px)` } : { left: `calc(${frac * 100}% - 4px)` }} />
      </div>
      {p.label && <span class="flabel">{p.label}</span>}
    </div>
  );
}

/** A rotary knob: drag up/down (Shift for fine), double-click to reset. */
export function Knob(p: { value: number; min?: number; max?: number; onChange: (v: number) => void; onCommit?: (v: number) => void; label?: string; size?: number; dbl?: number; format?: (v: number) => string }) {
  const min = p.min ?? 0, max = p.max ?? 1;
  const frac = Math.min(1, Math.max(0, (p.value - min) / (max - min || 1)));
  const size = p.size ?? 34;
  const a0 = -135, a = a0 + frac * 270;
  const rad = (d: number) => ((d - 90) * Math.PI) / 180;
  const r = size / 2 - 3, c = size / 2;
  const arc = (from: number, to: number) => {
    const x1 = c + r * Math.cos(rad(from)), y1 = c + r * Math.sin(rad(from));
    const x2 = c + r * Math.cos(rad(to)), y2 = c + r * Math.sin(rad(to));
    return `M ${x1} ${y1} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2} ${y2}`;
  };
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const y0 = e.clientY;
    const v0 = p.value;
    let v = v0;
    const move = (ev: PointerEvent) => {
      const k = (ev.shiftKey ? 0.1 : 1) * ((y0 - ev.clientY) / 150) * (max - min);
      v = Math.min(max, Math.max(min, v0 + k));
      p.onChange(v);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      p.onCommit?.(v);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div class="knob" title={`${p.label ?? ''} ${p.format ? p.format(p.value) : Math.round(p.value * 100) / 100}`} onDblClick={() => { if (p.dbl !== undefined) { p.onChange(p.dbl); p.onCommit?.(p.dbl); } }}>
      <svg width={size} height={size} onPointerDown={down as any}>
        <path d={arc(a0, 135)} stroke="var(--bg4)" stroke-width="3" fill="none" stroke-linecap="round" />
        {frac > 0.002 && <path d={arc(a0, a)} stroke="var(--accent)" stroke-width="3" fill="none" stroke-linecap="round" />}
        <line x1={c} y1={c} x2={c + (r - 4) * Math.cos(rad(a))} y2={c + (r - 4) * Math.sin(rad(a))} stroke="var(--fg)" stroke-width="2" stroke-linecap="round" />
      </svg>
      {p.label && <span class="klabel">{p.label}</span>}
    </div>
  );
}
