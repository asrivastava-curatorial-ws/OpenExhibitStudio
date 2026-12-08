// Timelines: cues (actions at times), keyframe tracks that animate layers, and named markers.
// While Try it runs, the transport drives the real session on every output.

import { useRef, useState } from 'preact/hooks';
import type { Cue, Ease, Timeline, Track } from '../shared/model';
import { newId } from '../shared/model';
import { makeTimeline } from '../shared/defs';
import { doc, update, trying, coreState, setTrying } from './state';
import { ActionList, describeAction } from './actions';
import { Field, Num, Select, Check, Text, Empty, Section, confirmBox, errorToast } from '../ui/kit';
import { api } from '../shared/api';
import { trackValue } from '../engine/scene';

const PROPS: [Track['property'], string][] = [['x', 'x'], ['y', 'y'], ['w', 'width'], ['h', 'height'], ['rotation', 'rotation'], ['opacity', 'opacity'], ['scale', 'scale']];

export function TimelineWorkspace() {
  const d = doc.value!;
  const [sel, setSel] = useState(d.timelines[0]?.id ?? '');
  const [head, setHead] = useState(0);
  const [item, setItem] = useState<{ kind: 'cue' | 'key' | 'marker'; id: string; key?: number } | null>(null);
  const tl = d.timelines.find((t) => t.id === sel);
  const setTl = (fn: (t: Timeline) => void, key = '') => update((x) => fn(x.timelines.find((t) => t.id === sel)!), key || `tl-${sel}`);
  const liveTl = coreState.value.state?.timelines?.[sel];
  const control = (op: 'play' | 'pause' | 'stop' | 'seek', at = 0) =>
    api('/api/session/actions', { actions: [op === 'seek' ? { type: 'seek', timeline: sel, at } : { type: op, timeline: sel }] }).catch(errorToast);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '230px 1fr 340px', height: '100%' }}>
      <div class="scroll" style={{ borderRight: '1px solid var(--border)', background: 'var(--bg2)', padding: '10px', minHeight: 0 }}>
        <div class="row"><h3 class="grow" style={{ margin: 0 }}>Timelines</h3><button class="icon" onClick={() => { const t = makeTimeline(`Timeline ${d.timelines.length + 1}`); update((x) => void x.timelines.push(t)); setSel(t.id); }}>＋</button></div>
        <div class="list" style={{ marginTop: '6px' }}>
          {d.timelines.map((t) => (
            <div key={t.id} class={`item${t.id === sel ? ' selected' : ''}`} onClick={() => setSel(t.id)}>
              <span class="grow">{t.name}</span>{d.settings.autoplay === t.id && <span class="pill green">auto</span>}
              <span class="actions"><button class="icon ghost danger" onClick={async (e) => { e.stopPropagation(); if (await confirmBox(`Delete ${t.name}?`, '', 'Delete', true)) update((x) => void (x.timelines = x.timelines.filter((y) => y.id !== t.id))); }}>✕</button></span>
            </div>
          ))}
        </div>
        {tl && (
          <div style={{ marginTop: '12px' }}>
            <Field label="Name"><Text value={tl.name} onChange={(name) => setTl((t) => void (t.name = name))} /></Field>
            <Field label="Length (seconds)"><Num value={tl.duration} min={0.1} step={0.5} onChange={(v) => setTl((t) => void (t.duration = v))} /></Field>
            <Check value={tl.loop} onChange={(v) => setTl((t) => void (t.loop = v))} label="Loop" />
            <Check value={d.settings.autoplay === tl.id} onChange={(v) => update((x) => void (x.settings.autoplay = v ? tl.id : ''))} label="Start with the exhibit (and after each visit)" />
          </div>
        )}
      </div>
      <div class="col" style={{ minWidth: 0, minHeight: 0, gap: 0 }}>
        {tl ? (
          <>
            <div class="row" style={{ padding: '8px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)' }}>
              {trying.value ? (
                <>
                  <button class="primary" onClick={() => control('play')}>▶ Play</button>
                  <button onClick={() => control('pause')}>❚❚</button>
                  <button onClick={() => control('stop')}>■</button>
                  <button onClick={() => control('seek', head)}>Jump to playhead</button>
                  <span class="pill">{liveTl?.playing ? 'playing' : `paused at ${(liveTl?.pos ?? 0).toFixed(1)} s`}</span>
                </>
              ) : <button onClick={() => setTrying(true)}>▶ Try it to play timelines</button>}
              <span class="spacer" />
              <span class="small muted">playhead {head.toFixed(2)} s</span>
              <button onClick={() => { const c: Cue = { id: newId('C'), at: round(head), actions: [], label: '' }; setTl((t) => void t.cues.push(c)); setItem({ kind: 'cue', id: c.id }); }}>＋ Cue</button>
              <button onClick={() => setTl((t) => void t.markers.push({ at: round(head), name: `marker${t.markers.length + 1}` }))}>＋ Marker</button>
              <AddTrack onAdd={(layer, property) => setTl((t) => void t.tracks.push({ id: newId('K'), layer, property, keys: [] }))} />
            </div>
            <Lanes tl={tl} head={head} setHead={setHead} item={item} setItem={setItem} setTl={setTl} />
          </>
        ) : <Empty>Make a timeline for attract loops, narrated shows and synchronised effects: cues run actions at set times, tracks animate layers.</Empty>}
      </div>
      <div class="scroll" style={{ borderLeft: '1px solid var(--border)', background: 'var(--bg2)', padding: '10px', minHeight: 0 }}>
        {tl && item ? <ItemEditor tl={tl} item={item} setTl={setTl} head={head} clear={() => setItem(null)} /> : <p class="hint">Click a cue, keyframe or marker to edit it. Drag them along the time ruler. Click the ruler to move the playhead.</p>}
      </div>
    </div>
  );
}

function round(x: number) {
  return Math.round(x * 100) / 100;
}

function AddTrack(p: { onAdd: (layer: string, property: Track['property']) => void }) {
  const d = doc.value!;
  const [open, setOpen] = useState(false);
  const [layer, setLayer] = useState('');
  const [prop, setProp] = useState<Track['property']>('opacity');
  const layers = d.scenes.flatMap((s) => s.layers.map((l) => [l.id, `${l.name} · ${s.name}`] as [string, string]));
  if (!open) return <button onClick={() => setOpen(true)}>＋ Track</button>;
  return (
    <div class="row">
      <Select value={layer} onChange={setLayer} options={[['', 'layer…'], ...layers]} />
      <Select value={prop} onChange={setProp} options={PROPS} />
      <button class="primary" disabled={!layer} onClick={() => { p.onAdd(layer, prop); setOpen(false); }}>Add</button>
      <button onClick={() => setOpen(false)}>✕</button>
    </div>
  );
}

function Lanes(p: { tl: Timeline; head: number; setHead: (t: number) => void; item: any; setItem: (i: any) => void; setTl: (fn: (t: Timeline) => void, key?: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const { tl } = p;
  const label = 180;
  const [drag, setDrag] = useState<{ kind: string; id: string; key?: number } | null>(null);
  const toTime = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(tl.duration, ((clientX - r.left - label) / (r.width - label - 16)) * tl.duration));
  };
  const xOf = (t: number) => `calc(${label}px + (100% - ${label + 16}px) * ${t / tl.duration})`;
  const ticks = Array.from({ length: Math.min(60, Math.ceil(tl.duration)) + 1 }, (_, i) => (i * tl.duration) / Math.min(60, Math.ceil(tl.duration)));
  const move = (e: PointerEvent) => {
    if (!drag) return;
    const t = round(toTime(e.clientX));
    p.setTl((x) => {
      if (drag.kind === 'cue') x.cues.find((c) => c.id === drag.id)!.at = t;
      if (drag.kind === 'marker') x.markers[Number(drag.id)].at = t;
      if (drag.kind === 'key') x.tracks.find((k) => k.id === drag.id)!.keys[drag.key!].at = t;
    }, `drag-${drag.kind}-${drag.id}-${drag.key}`);
  };
  const row = (title: string, children: any, h = 34) => (
    <div style={{ position: 'relative', height: `${h}px`, borderBottom: '1px solid var(--bg3)' }}>
      <div class="small" style={{ position: 'absolute', left: '8px', top: 0, width: `${label - 16}px`, lineHeight: `${h}px`, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{title}</div>
      {children}
    </div>
  );
  const d = doc.value!;
  return (
    <div ref={ref} class="scroll" style={{ flex: 1, position: 'relative', userSelect: 'none' }} onPointerMove={move as any} onPointerUp={() => setDrag(null)}>
      <div style={{ position: 'relative', height: '28px', borderBottom: '1px solid var(--border)', cursor: 'pointer' }} onPointerDown={(e) => p.setHead(toTime(e.clientX))}>
        {ticks.map((t) => <span key={t} class="small muted" style={{ position: 'absolute', left: xOf(t), top: '6px', transform: 'translateX(-50%)' }}>{Math.round(t * 10) / 10}</span>)}
      </div>
      {row('Markers', tl.markers.map((m, i) => (
        <div key={i} title={m.name} onPointerDown={(e) => { e.stopPropagation(); (e.currentTarget as Element).setPointerCapture(e.pointerId); setDrag({ kind: 'marker', id: String(i) }); p.setItem({ kind: 'marker', id: String(i) }); }}
          style={{ position: 'absolute', left: xOf(m.at), top: '6px', transform: 'translateX(-50%)', color: 'var(--yellow)', cursor: 'grab' }}>▼<span class="small">{m.name}</span></div>
      )))}
      {row('Cues', tl.cues.map((c) => (
        <div key={c.id} title={c.actions.map(describeAction).join('; ')} onPointerDown={(e) => { e.stopPropagation(); (e.currentTarget as Element).setPointerCapture(e.pointerId); setDrag({ kind: 'cue', id: c.id }); p.setItem({ kind: 'cue', id: c.id }); }}
          style={{ position: 'absolute', left: xOf(c.at), top: '6px', transform: 'translateX(-50%)', background: p.item?.id === c.id ? 'var(--accent-bg)' : 'var(--bg4)', borderRadius: '4px', padding: '1px 6px', cursor: 'grab', whiteSpace: 'nowrap' }} class="small">
          ◆ {c.label || c.actions[0] && describeAction(c.actions[0]) || 'cue'}
        </div>
      )))}
      {tl.tracks.map((tr) => {
        const layer = d.scenes.flatMap((s) => s.layers).find((l) => l.id === tr.layer);
        return row(`${layer?.name ?? '?'} · ${PROPS.find((x) => x[0] === tr.property)?.[1]}`, (
          <>
            {tr.keys.map((k, i) => (
              <div key={i} title={`${k.at}s = ${k.value}`} onPointerDown={(e) => { e.stopPropagation(); (e.currentTarget as Element).setPointerCapture(e.pointerId); setDrag({ kind: 'key', id: tr.id, key: i }); p.setItem({ kind: 'key', id: tr.id, key: i }); }}
                style={{ position: 'absolute', left: xOf(k.at), top: '9px', transform: 'translateX(-50%) rotate(45deg)', width: '12px', height: '12px', background: p.item?.id === tr.id && p.item?.key === i ? 'var(--accent)' : 'var(--purple)', cursor: 'grab' }} />
            ))}
            <button class="icon ghost small" style={{ position: 'absolute', right: '4px', top: '4px' }} title="Key at playhead" onClick={() => {
              const value = trackValue(tr.keys, p.head) ?? (layer ? (tr.property === 'scale' ? 1 : (layer as any)[tr.property]) : 0);
              p.setTl((x) => { const t = x.tracks.find((y) => y.id === tr.id)!; t.keys.push({ at: round(p.head), value, ease: 'smooth' }); t.keys.sort((a, b) => a.at - b.at); });
            }}>◇+</button>
          </>
        ));
      })}
      <div style={{ position: 'absolute', top: 0, bottom: 0, left: xOf(p.head), width: '2px', background: 'var(--red)', pointerEvents: 'none' }} />
    </div>
  );
}

function ItemEditor(p: { tl: Timeline; item: any; setTl: (fn: (t: Timeline) => void, key?: string) => void; head: number; clear: () => void }) {
  const { tl, item } = p;
  if (item.kind === 'cue') {
    const c = tl.cues.find((x) => x.id === item.id);
    if (!c) return null;
    const set = (fn: (c: Cue) => void) => p.setTl((t) => fn(t.cues.find((x) => x.id === c.id)!), `cue-${c.id}`);
    return (
      <div>
        <Section title="Cue">
          <div class="grid2">
            <Field label="At (s)"><Num value={c.at} step={0.05} min={0} onChange={(v) => set((x) => void (x.at = v))} /></Field>
            <Field label="Label"><Text value={c.label ?? ''} onChange={(v) => set((x) => void (x.label = v))} /></Field>
          </div>
          <ActionList actions={c.actions} onChange={(a) => set((x) => void (x.actions = a))} />
          <button class="danger" style={{ marginTop: '8px' }} onClick={() => { p.setTl((t) => void (t.cues = t.cues.filter((x) => x.id !== c.id))); p.clear(); }}>Delete cue</button>
        </Section>
      </div>
    );
  }
  if (item.kind === 'marker') {
    const i = Number(item.id);
    const m = tl.markers[i];
    if (!m) return null;
    return (
      <Section title="Marker">
        <p class="hint">Rules can react when a timeline reaches a marker (When: a timeline reaches a marker).</p>
        <Field label="Name"><Text value={m.name} onChange={(v) => p.setTl((t) => void (t.markers[i].name = v))} /></Field>
        <Field label="At (s)"><Num value={m.at} step={0.05} onChange={(v) => p.setTl((t) => void (t.markers[i].at = v))} /></Field>
        <button class="danger" onClick={() => { p.setTl((t) => void t.markers.splice(i, 1)); p.clear(); }}>Delete marker</button>
      </Section>
    );
  }
  const tr = tl.tracks.find((x) => x.id === item.id);
  const k = tr?.keys[item.key];
  if (!tr || !k) return null;
  const set = (fn: (k: any) => void) => p.setTl((t) => fn(t.tracks.find((x) => x.id === tr.id)!.keys[item.key]), `key-${tr.id}-${item.key}`);
  return (
    <Section title="Keyframe">
      <div class="grid2">
        <Field label="At (s)"><Num value={k.at} step={0.05} onChange={(v) => set((x) => void (x.at = v))} /></Field>
        <Field label="Value"><Num value={k.value} step={tr.property === 'opacity' || tr.property === 'scale' ? 0.01 : 1} onChange={(v) => set((x) => void (x.value = v))} /></Field>
      </div>
      <Field label="Arrives with"><Select value={k.ease} onChange={(v: Ease) => set((x) => void (x.ease = v))} options={[['linear', 'Constant speed'], ['smooth', 'Smooth'], ['in', 'Speeding up'], ['out', 'Slowing down'], ['step', 'Jump']]} /></Field>
      <div class="row">
        <button class="danger" onClick={() => { p.setTl((t) => void t.tracks.find((x) => x.id === tr.id)!.keys.splice(item.key, 1)); p.clear(); }}>Delete key</button>
        <button class="danger" onClick={() => { p.setTl((t) => void (t.tracks = t.tracks.filter((x) => x.id !== tr.id))); p.clear(); }}>Delete track</button>
      </div>
    </Section>
  );
}
