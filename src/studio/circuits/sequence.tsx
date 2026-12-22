// Light and motion sequences: keyframes over time for LEDs, pixels, servos, motors and buzzers,
// like a small lighting desk. Runs at power on or when a button is pressed, once or looping.
import { useRef, useState } from 'preact/hooks';
import type { Circuit, CircuitSequence } from '../../shared/model';
import { BOARDS } from '../../circuits/boards';
import { SEQ_PROPS } from '../../circuits/compile';
import { BUILTIN_LED, PARTS } from '../../circuits/parts';
import { Check, Field, Num, Select } from '../../ui/kit';
import { newId, updateCircuit } from './model';

type Key = CircuitSequence['tracks'][number]['keys'][number];

function seqOf(c: Circuit): CircuitSequence {
  return c.program.sequence ?? { duration: 4, loop: true, start: 'power', tracks: [] };
}

function setSeq(fn: (s: CircuitSequence) => void, coalesce = '') {
  updateCircuit((c) => {
    c.program.sequence ??= { duration: 4, loop: true, start: 'power', tracks: [] };
    fn(c.program.sequence);
  }, coalesce);
}

function partType(c: Circuit, id: string): string {
  return id === BUILTIN_LED ? BUILTIN_LED : c.parts.find((p) => p.id === id)?.type ?? '';
}

function partLabel(c: Circuit, id: string): string {
  return id === BUILTIN_LED ? 'on-board LED' : c.parts.find((p) => p.id === id)?.name ?? '?';
}

function toNum(v: number | string): number {
  return typeof v === 'string' ? parseInt(v.replace('#', ''), 16) || 0 : v;
}

function hex(v: number | string): string {
  return typeof v === 'string' ? v : `#${Math.max(0, Math.round(v)).toString(16).padStart(6, '0')}`;
}

/** Value of a track at time t (for new keys). */
function valueAt(keys: Key[], t: number, color: boolean): number | string {
  const k = [...keys].sort((a, b) => a.at - b.at);
  if (!k.length) return color ? '#ffffff' : 0;
  if (t <= k[0].at) return k[0].value;
  for (let i = 0; i + 1 < k.length; i++) {
    if (t < k[i + 1].at) {
      if (k[i].ease === 'step') return k[i].value;
      const f = (t - k[i].at) / (k[i + 1].at - k[i].at);
      if (!color) return Math.round(toNum(k[i].value) + (toNum(k[i + 1].value) - toNum(k[i].value)) * f);
      const a = toNum(k[i].value);
      const b = toNum(k[i + 1].value);
      const mix = (sh: number) => Math.round(((a >> sh) & 255) + (((b >> sh) & 255) - ((a >> sh) & 255)) * f);
      return hex((mix(16) << 16) | (mix(8) << 8) | mix(0));
    }
  }
  return k[k.length - 1].value;
}

export function SequenceEditor(p: { c: Circuit }) {
  const seq = seqOf(p.c);
  const [selKey, setSelKey] = useState<{ track: string; i: number } | null>(null);
  const [newTrack, setNewTrack] = useState('');
  const dragRef = useRef<{ track: string; i: number; lane: DOMRect } | null>(null);
  const dur = Math.max(0.1, seq.duration);

  const candidates: [string, string][] = [];
  const parts = [...(BOARDS[p.c.board].led ? [{ id: BUILTIN_LED, type: BUILTIN_LED, name: 'on-board LED' }] : []), ...p.c.parts];
  for (const part of parts) for (const m of SEQ_PROPS[part.type] ?? []) candidates.push([`${part.id}|${m.prop}`, `${part.name} — ${m.label}`]);

  const addTrack = () => {
    const [part, prop] = (newTrack || candidates[0]?.[0] || '').split('|');
    if (!part) return;
    const meta = SEQ_PROPS[partType(p.c, part)]?.find((m) => m.prop === prop);
    if (!meta) return;
    const v0 = meta.color ? '#000000' : meta.min < 0 ? 0 : meta.min;
    const v1 = meta.color ? '#ff0000' : meta.prop === 'tone' ? 440 : meta.prop === 'angle' ? 180 : meta.max;
    setSeq((s) => s.tracks.push({ id: newId('t'), part, property: prop, keys: [{ at: 0, value: v0, ease: meta.ease }, { at: s.duration / 2, value: v1, ease: meta.ease }, { at: s.duration, value: v0, ease: meta.ease }] }));
  };

  const laneTime = (e: PointerEvent, r: DOMRect) => Math.max(0, Math.min(dur, Math.round((((e.clientX - r.left) / r.width) * dur) / 0.05) * 0.05));

  const onLaneDown = (e: PointerEvent, trackId: string) => {
    const lane = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const keyEl = (e.target as Element).closest('[data-key]');
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    if (keyEl) {
      const i = Number(keyEl.getAttribute('data-key'));
      setSelKey({ track: trackId, i });
      dragRef.current = { track: trackId, i, lane };
      return;
    }
    const t = laneTime(e, lane);
    const tr = seq.tracks.find((x) => x.id === trackId)!;
    const meta = SEQ_PROPS[partType(p.c, tr.part)]?.find((m) => m.prop === tr.property);
    const value = valueAt(tr.keys, t, !!meta?.color);
    setSeq((s) => {
      const track = s.tracks.find((x) => x.id === trackId)!;
      track.keys.push({ at: +t.toFixed(2), value, ease: meta?.ease ?? 'linear' });
      track.keys.sort((a, b) => a.at - b.at);
    });
    const i = [...tr.keys, { at: t }].sort((a, b) => a.at - b.at).findIndex((k) => (k as any).value === undefined);
    setSelKey({ track: trackId, i });
  };
  const onLaneMove = (e: PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const t = laneTime(e, d.lane);
    setSeq((s) => {
      const k = s.tracks.find((x) => x.id === d.track)?.keys[d.i];
      if (k) k.at = +t.toFixed(2);
    }, 'seq-drag');
  };
  const onLaneUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    // Keep keys in time order (and the selection on the moved key).
    const tr = seq.tracks.find((x) => x.id === d.track);
    if (!tr) return;
    const moved = tr.keys[d.i];
    const sorted = [...tr.keys].sort((a, b) => a.at - b.at);
    if (sorted.some((k, i) => k !== tr.keys[i])) {
      setSeq((s) => s.tracks.find((x) => x.id === d.track)!.keys.sort((a, b) => a.at - b.at), 'seq-drag');
      setSelKey({ track: d.track, i: sorted.indexOf(moved) });
    }
  };

  const ticks: number[] = [];
  const step = dur <= 5 ? 0.5 : dur <= 20 ? 1 : dur <= 60 ? 5 : 10;
  for (let t = 0; t <= dur + 1e-9; t += step) ticks.push(+t.toFixed(2));
  const selTrack = selKey && seq.tracks.find((t) => t.id === selKey.track);
  const key = selTrack?.keys[selKey!.i];
  const meta = selTrack && SEQ_PROPS[partType(p.c, selTrack.part)]?.find((m) => m.prop === selTrack.property);
  const starters = p.c.parts.filter((q) => PARTS[q.type]?.press);

  return (
    <div class="circ-seq">
      <div class="seq-head row wrap">
        <Field label="Length (s)" inline><Num value={seq.duration} min={0.1} step={0.5} onChange={(duration) => setSeq((s) => void (s.duration = Math.max(0.1, duration)), 'seq-dur')} /></Field>
        <Check value={seq.loop} onChange={(loop) => setSeq((s) => void (s.loop = loop))} label="Loop" />
        <Field label="Starts" inline>
          <Select value={seq.start === 'button' && seq.startPart ? seq.startPart : 'power'} onChange={(v) => setSeq((s) => (v === 'power' ? Object.assign(s, { start: 'power', startPart: undefined }) : Object.assign(s, { start: 'button', startPart: v })))} options={[['power', 'at power on'], ...starters.map((q) => [q.id, `when ${q.name} is pressed`] as [string, string])]} />
        </Field>
        <span class="grow" />
        <Select value={newTrack || candidates[0]?.[0] || ''} onChange={setNewTrack} options={candidates.length ? candidates : [['', '(add lights, servos or a buzzer)']]} />
        <button class="primary" disabled={!candidates.length} onClick={addTrack}>Add track</button>
      </div>
      <div class="seq-tracks">
        <div class="seq-row ruler">
          <div class="seq-label" />
          <svg class="seq-lane">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={`${(t / dur) * 100}%`} x2={`${(t / dur) * 100}%`} y1="14" y2="22" class="tick" />
                <text x={`${(t / dur) * 100}%`} y="11" class="tick-label" text-anchor={t === 0 ? 'start' : t >= dur ? 'end' : 'middle'}>{t}s</text>
              </g>
            ))}
          </svg>
        </div>
        {seq.tracks.map((tr) => {
          const m = SEQ_PROPS[partType(p.c, tr.part)]?.find((x) => x.prop === tr.property);
          const keys = [...tr.keys].sort((a, b) => a.at - b.at);
          const norm = (v: number | string) => (m ? 1 - (toNum(v) - m.min) / Math.max(1e-9, m.max - m.min) : 0.5);
          return (
            <div key={tr.id} class="seq-row">
              <div class="seq-label">
                <b>{partLabel(p.c, tr.part)}</b>
                <span class="muted small">{m?.label ?? tr.property}</span>
                <button class="icon" title="Remove track" onClick={() => setSeq((s) => void (s.tracks = s.tracks.filter((x) => x.id !== tr.id)))}>✕</button>
              </div>
              <svg class="seq-lane" onPointerDown={(e) => onLaneDown(e, tr.id)} onPointerMove={onLaneMove} onPointerUp={onLaneUp}>
                {m?.color ? (
                  keys.map((k, i) => {
                    const next = keys[i + 1];
                    const x0 = (k.at / dur) * 100;
                    const x1 = ((next?.at ?? dur) / dur) * 100;
                    const gid = `g-${tr.id}-${i}`;
                    return (
                      <g key={i}>
                        <defs>
                          <linearGradient id={gid}>
                            <stop offset="0" stop-color={hex(k.value)} />
                            <stop offset="1" stop-color={next && k.ease !== 'step' ? hex(next.value) : hex(k.value)} />
                          </linearGradient>
                        </defs>
                        <rect x={`${x0}%`} y="10" width={`${Math.max(0, x1 - x0)}%`} height="22" fill={`url(#${gid})`} />
                      </g>
                    );
                  })
                ) : (
                  <svg viewBox="0 0 1000 100" preserveAspectRatio="none" x="0" y="4" width="100%" height="34">
                    <polyline
                      class="seq-curve"
                      vector-effect="non-scaling-stroke"
                      points={(() => {
                        const pts: string[] = [];
                        keys.forEach((k, i) => {
                          const x = (k.at / dur) * 1000;
                          pts.push(`${x},${norm(k.value) * 100}`);
                          const next = keys[i + 1];
                          if (next && k.ease === 'step') pts.push(`${(next.at / dur) * 1000},${norm(k.value) * 100}`);
                          if (next && k.ease === 'smooth') for (let f = 0.1; f < 1; f += 0.1) pts.push(`${((k.at + (next.at - k.at) * f) / dur) * 1000},${norm(toNum(k.value) + (toNum(next.value) - toNum(k.value)) * f * f * (3 - 2 * f)) * 100}`);
                        });
                        if (keys.length) pts.push(`1000,${norm(keys[keys.length - 1].value) * 100}`);
                        return pts.join(' ');
                      })()}
                    />
                  </svg>
                )}
                {tr.keys.map((k, i) => (
                  <circle key={i} data-key={i} cx={`${(k.at / dur) * 100}%`} cy="21" r="6" class={`seq-key${selKey?.track === tr.id && selKey.i === i ? ' selected' : ''}`} fill={m?.color ? hex(k.value) : undefined} />
                ))}
              </svg>
            </div>
          );
        })}
        {!seq.tracks.length && <div class="muted" style={{ padding: '16px' }}>Add a track for each light, servo, motor or buzzer, then click along its lane to add keys. Drag keys to move them in time.</div>}
      </div>
      {key && selTrack && meta && (
        <div class="seq-key-edit row wrap">
          <b>{partLabel(p.c, selTrack.part)}</b>
          <Field label="At (s)" inline><Num value={key.at} min={0} max={dur} step={0.05} onChange={(at) => setSeq((s) => void (s.tracks.find((x) => x.id === selTrack.id)!.keys[selKey!.i].at = at), 'seq-key')} /></Field>
          {meta.color ? (
            <Field label="Colour" inline><input type="color" value={hex(key.value)} onInput={(e) => setSeq((s) => void (s.tracks.find((x) => x.id === selTrack.id)!.keys[selKey!.i].value = e.currentTarget.value), 'seq-key')} /></Field>
          ) : (
            <Field label={meta.label} inline>
              <input type="range" min={meta.min} max={meta.max} step={meta.max - meta.min > 50 ? 1 : 0.01} value={toNum(key.value)} onInput={(e) => setSeq((s) => void (s.tracks.find((x) => x.id === selTrack.id)!.keys[selKey!.i].value = Number(e.currentTarget.value)), 'seq-key')} />
              <Num value={toNum(key.value)} min={meta.min} max={meta.max} onChange={(v) => setSeq((s) => void (s.tracks.find((x) => x.id === selTrack.id)!.keys[selKey!.i].value = v), 'seq-key')} />
            </Field>
          )}
          <Field label="Then" inline><Select value={key.ease} onChange={(ease) => setSeq((s) => void (s.tracks.find((x) => x.id === selTrack.id)!.keys[selKey!.i].ease = ease))} options={[['step', 'jump to the next key'], ['linear', 'fade evenly'], ['smooth', 'fade smoothly']]} /></Field>
          <button class="danger" onClick={() => { setSeq((s) => void s.tracks.find((x) => x.id === selTrack.id)!.keys.splice(selKey!.i, 1)); setSelKey(null); }}>Delete key</button>
        </div>
      )}
    </div>
  );
}
