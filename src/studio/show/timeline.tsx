// The show timeline: a ruler, control cues (pause, jump, start/stop other timelines, actions), markers and layers of
// media cues. Cues move (snapping to other cues, markers and the playhead) and change length at either edge; the
// selected cue's tweens open under its layer with their keys.

import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { trackValue } from '../../engine/scene';
import type { Cue, Keyframe, Marker, MediaCue, Timeline } from '../../shared/model';
import { newId } from '../../shared/model';
import { doc } from '../state';
import {
  current, playhead, pxPerSec, selCues, selKey, inspect, snap, expanded, changeTl, findCue, seek, addCue, controlKind, CONTROL_ICON,
  CONTROL_LABEL, TWEEN_LABEL, DRAG_TYPE, isPlaying, type MediaItem,
} from './state';

const HEAD = 180;
const ROW = 36;
const TW_ROW = 22;

type Drag =
  | { kind: 'seek' }
  | { kind: 'cue'; mode: 'move' | 'trimL' | 'trimR'; x: number; y: number; orig: { id: string; start: number; duration: number; inPoint: number; layer: number; keys: Keyframe[][] }[] }
  | { kind: 'control'; id: string; x: number; at: number }
  | { kind: 'marker'; i: number; x: number; at: number }
  | { kind: 'key'; cue: string; prop: string; i: number; x: number; at: number }
  | { kind: 'end'; x: number; duration: number };

function snapTimes(tl: Timeline, skip: Set<string>): number[] {
  const out = [0, playhead.value, tl.duration];
  for (const l of tl.layers ?? []) for (const c of l.cues) if (!skip.has(c.id)) out.push(c.start, c.start + c.duration);
  for (const m of tl.markers) out.push(m.at);
  for (const c of tl.cues) out.push(c.at);
  return out;
}

function kindIcon(c: MediaCue): string {
  if (c.source.kind === 'layer') return c.source.type === 'text' ? 'T' : c.source.type === 'shape' ? '■' : '◇';
  const a = doc.value?.assets[c.source.asset];
  return a?.kind === 'video' ? '▶' : a?.kind === 'audio' ? '♪' : a?.kind === 'image' ? '▣' : '?';
}

/** Ticks: a spacing that keeps labels about 80 px apart. */
function tickStep(pps: number): number {
  const steps = [1 / 30, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  return steps.find((s) => s * pps >= 80) ?? 600;
}

function clock(s: number): string {
  const m = Math.floor(s / 60), sec = s - m * 60;
  return `${m}:${sec < 10 ? '0' : ''}${Number.isInteger(sec) ? sec : sec.toFixed(sec * 10 % 1 ? 2 : 1)}`;
}

export function ShowTimeline() {
  const scroller = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; cue: string } | null>(null);
  const tl = current.value;
  const pps = pxPerSec.value;
  void doc.value;
  useEffect(() => {
    const close = () => setMenu(null);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);
  // While it plays, the view follows the playhead (a page at a time).
  useEffect(() => {
    const el = scroller.current;
    if (!el || !isPlaying.value || drag) return;
    const x = HEAD + playhead.value * pps;
    if (x < el.scrollLeft + HEAD || x > el.scrollLeft + el.clientWidth - 30) el.scrollLeft = Math.max(0, x - HEAD - 40);
  }, [playhead.value]);
  if (!tl) return <div class="sh-tl" />;
  const layers = tl.layers ?? [];
  const width = Math.max(tl.duration + 10, 30) * pps;
  const timeAt = (clientX: number) => {
    const r = scroller.current!.getBoundingClientRect();
    return Math.max(0, (clientX - r.left + scroller.current!.scrollLeft - HEAD) / pps);
  };
  const snapped = (t: number, skip: Set<string>, ev: PointerEvent): number => {
    if (!snap.value || ev.shiftKey) return Math.max(0, Math.round(t * 100) / 100);
    const tol = 8 / pps;
    let best = t, bd = tol;
    for (const s of snapTimes(tl, skip)) if (Math.abs(s - t) < bd) { bd = Math.abs(s - t); best = s; }
    return Math.max(0, Math.round(best * 1000) / 1000);
  };

  const cueDown = (e: PointerEvent, cue: MediaCue, li: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (layers[li].locked) return;
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    const mode = e.clientX - r.left < 7 ? 'trimL' : r.right - e.clientX < 7 ? 'trimR' : 'move';
    let ids = selCues.value;
    if (e.shiftKey) ids = ids.includes(cue.id) ? ids.filter((i) => i !== cue.id) : [...ids, cue.id];
    else if (!ids.includes(cue.id)) ids = [cue.id];
    selCues.value = ids;
    selKey.value = null;
    inspect.value = { kind: 'cue', id: cue.id };
    if (e.altKey && mode === 'move') {
      // Alt-drag: copies (the copies move).
      const copies: string[] = [];
      changeTl((t) => {
        for (const id of ids) {
          const f = findCue(t, id);
          if (!f) continue;
          const c = structuredClone(f.cue);
          c.id = newId('MC');
          f.layer.cues.push(c);
          copies.push(c.id);
        }
      }, `sh-dup-${Date.now()}`);
      ids = copies;
      selCues.value = copies;
    }
    const t = current.value!;
    const orig = ids.map((id) => {
      const f = findCue(t, id)!;
      return { id, start: f.cue.start, duration: f.cue.duration, inPoint: f.cue.inPoint, layer: t.layers!.indexOf(f.layer), keys: f.cue.tweens.map((w) => w.keys.map((k) => ({ ...k }))) };
    }).filter((o) => o.layer >= 0);
    (scroller.current as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ kind: 'cue', mode, x: e.clientX, y: e.clientY, orig });
  };

  const move = (e: PointerEvent) => {
    if (!drag) return;
    if (drag.kind === 'seek') return seek(timeAt(e.clientX));
    if (drag.kind === 'end') {
      const last = Math.max(0, ...layers.flatMap((l) => l.cues.map((c) => c.start + c.duration)));
      const v = Math.max(last, 0.5, Math.round((drag.duration + (e.clientX - drag.x) / pps) * 10) / 10);
      return changeTl((t) => void (t.duration = v), 'sh-end');
    }
    if (drag.kind === 'control') {
      const at = snapped(drag.at + (e.clientX - drag.x) / pps, new Set(), e);
      return changeTl((t) => { const c = t.cues.find((x) => x.id === drag.id); if (c) c.at = at; }, `sh-ctl-${drag.id}`);
    }
    if (drag.kind === 'marker') {
      const at = snapped(drag.at + (e.clientX - drag.x) / pps, new Set(), e);
      return changeTl((t) => { if (t.markers[drag.i]) t.markers[drag.i].at = at; }, `sh-mk-${drag.i}`);
    }
    if (drag.kind === 'key') {
      return changeTl((t) => {
        const f = findCue(t, drag.cue);
        const tw = f?.cue.tweens.find((w) => w.prop === drag.prop);
        if (!f || !tw?.keys[drag.i]) return;
        let at = drag.at + (e.clientX - drag.x) / pps;
        // Snap to the playhead and the cue's ends.
        if (snap.value && !e.shiftKey) for (const s of [0, f.cue.duration, playhead.value - f.cue.start]) if (Math.abs(s - at) * pps < 8) at = s;
        tw.keys[drag.i].at = Math.max(0, Math.min(f.cue.duration, Math.round(at * 100) / 100));
      }, `sh-key-${drag.cue}`);
    }
    const dt = (e.clientX - drag.x) / pps;
    const skip = new Set(drag.orig.map((o) => o.id));
    const first = drag.orig[0];
    if (!first) return;
    if (drag.mode === 'move') {
      // Snap whichever edge of the first cue is nearer something.
      const a = snapped(first.start + dt, skip, e), b = snapped(first.start + first.duration + dt, skip, e) - first.duration;
      const shift = (Math.abs(a - (first.start + dt)) <= Math.abs(b - (first.start + dt)) ? a : b) - first.start;
      const dl = drag.orig.length === 1 ? Math.round((e.clientY - drag.y) / ROW) : 0;
      changeTl((t) => {
        for (const o of drag.orig) {
          const f = findCue(t, o.id);
          if (!f) continue;
          f.cue.start = Math.max(0, Math.round((o.start + shift) * 1000) / 1000);
          const to = Math.max(0, Math.min(t.layers!.length - 1, o.layer + dl));
          const target = t.layers![to];
          if (target !== f.layer && !target.locked) {
            f.layer.cues = f.layer.cues.filter((c) => c.id !== o.id);
            target.cues.push(f.cue);
          }
        }
        for (const l of t.layers!) l.cues.sort((p, q) => p.start - q.start);
      }, 'sh-cue-move');
    } else if (drag.mode === 'trimR') {
      changeTl((t) => {
        for (const o of drag.orig) {
          const f = findCue(t, o.id);
          if (!f) continue;
          const end = snapped(o.start + o.duration + dt, skip, e);
          f.cue.duration = Math.max(0.1, Math.round((end - o.start) * 1000) / 1000);
        }
      }, 'sh-cue-trim');
    } else {
      changeTl((t) => {
        for (const o of drag.orig) {
          const f = findCue(t, o.id);
          if (!f) continue;
          const rate = f.cue.rate || 1;
          const minStart = f.cue.source.kind === 'asset' ? o.start - o.inPoint / rate : 0;
          const start = Math.min(o.start + o.duration - 0.1, Math.max(0, minStart, snapped(o.start + dt, skip, e)));
          const moved = start - o.start;
          f.cue.start = Math.round(start * 1000) / 1000;
          f.cue.duration = Math.round((o.duration - moved) * 1000) / 1000;
          if (f.cue.source.kind === 'asset') f.cue.inPoint = Math.max(0, Math.round((o.inPoint + moved * rate) * 1000) / 1000);
          // Keys stay where they were on the timeline.
          f.cue.tweens.forEach((w, i) => (w.keys = (o.keys[i] ?? w.keys).map((k) => ({ ...k, at: Math.max(0, Math.round((k.at - moved) * 1000) / 1000) }))));
        }
      }, 'sh-cue-trim');
    }
  };

  const up = () => setDrag(null);

  const dropOn = (e: DragEvent, layerId: string) => {
    e.preventDefault();
    const raw = e.dataTransfer?.getData(DRAG_TYPE);
    if (!raw) return;
    addCue(JSON.parse(raw) as MediaItem, Math.round(timeAt(e.clientX) * 10) / 10, layerId);
  };

  const step = tickStep(pps);
  const ticks: number[] = [];
  for (let t = 0; t <= width / pps; t += step) ticks.push(Math.round(t * 1000) / 1000);
  const sel = selCues.value.length === 1 ? findCue(tl, selCues.value[0]) : null;

  const controlRow = (
    <div class="sh-row sh-ctl-row">
      <div class="sh-rh"><span class="small">Control cues</span></div>
      <div class="sh-rb" style={{ width: `${width}px` }} title="Double-click to add a pause cue"
        onDblClick={(e) => {
          const at = Math.round(timeAt(e.clientX) * 100) / 100;
          const c: Cue = { id: newId('C'), at, actions: [{ type: 'pause', timeline: tl.id }], label: '' };
          changeTl((t) => void t.cues.push(c));
          inspect.value = { kind: 'control', id: c.id };
        }}>
        {tl.cues.map((c) => {
          const k = controlKind(c, tl);
          const on = inspect.value?.kind === 'control' && inspect.value.id === c.id;
          return (
            <div key={c.id} class={`sh-ctl ${k}${on ? ' on' : ''}`} style={{ left: `${c.at * pps}px` }} title={`${CONTROL_LABEL[k]}${c.label ? ` — ${c.label}` : ''} at ${clock(c.at)}`}
              onPointerDown={(e) => { e.stopPropagation(); inspect.value = { kind: 'control', id: c.id }; scroller.current!.setPointerCapture(e.pointerId); setDrag({ kind: 'control', id: c.id, x: e.clientX, at: c.at }); }}>
              {CONTROL_ICON[k]}{c.label ? <span>{c.label}</span> : null}
            </div>
          );
        })}
      </div>
    </div>
  );

  const markerRow = (
    <div class="sh-row sh-mk-row">
      <div class="sh-rh"><span class="small">Markers</span></div>
      <div class="sh-rb" style={{ width: `${width}px` }} title="Double-click to add a marker"
        onDblClick={(e) => {
          const at = Math.round(timeAt(e.clientX) * 100) / 100;
          changeTl((t) => void t.markers.push({ at, name: `Marker ${t.markers.length + 1}` }));
          inspect.value = { kind: 'marker', id: String(tl.markers.length) };
        }}>
        {tl.markers.map((m: Marker, i) => (
          <div key={i} class={`sh-mk${inspect.value?.kind === 'marker' && inspect.value.id === String(i) ? ' on' : ''}`} style={{ left: `${m.at * pps}px` }}
            onPointerDown={(e) => { e.stopPropagation(); inspect.value = { kind: 'marker', id: String(i) }; scroller.current!.setPointerCapture(e.pointerId); setDrag({ kind: 'marker', i, x: e.clientX, at: m.at }); }}>
            ⚑ {m.name}
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div class="sh-tl">
      <div class="sh-tl-scroll" ref={scroller} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onWheel={(e) => {
          if (!e.ctrlKey) return;
          e.preventDefault();
          const r = scroller.current!.getBoundingClientRect();
          const tAt = timeAt(e.clientX);
          const z = Math.max(4, Math.min(1200, pps * Math.exp(-e.deltaY * 0.002)));
          pxPerSec.value = z;
          requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollLeft = tAt * z + HEAD - (e.clientX - r.left); });
        }}>
        <div class="sh-tl-inner">
        <div class="sh-row sh-ruler">
          <div class="sh-rh sh-corner"><span class="mono small">{tl.name}</span></div>
          <div class="sh-rb" style={{ width: `${width}px` }}
            onPointerDown={(e) => { scroller.current!.setPointerCapture(e.pointerId); setDrag({ kind: 'seek' }); seek(timeAt(e.clientX)); }}>
            {ticks.map((t) => <div key={t} class="sh-tick" style={{ left: `${t * pps}px` }}><span>{clock(t)}</span></div>)}
            <div class="sh-after" style={{ left: `${tl.duration * pps}px` }} />
          </div>
        </div>
        {controlRow}
        {markerRow}
        {layers.map((layer, li) => (
          <Fragment key={layer.id}>
            <div class={`sh-row sh-layer${layer.muted ? ' muted' : ''}`} style={{ height: `${ROW}px` }}>
              <div class="sh-rh">
                <span class="grow sh-lname" title="Double-click to rename"
                  onDblClick={() => { const n = prompt('Layer name', layer.name); if (n) changeTl((t) => void (t.layers![li].name = n)); }}>{layer.name}</span>
                <button class={`tiny${layer.muted ? ' on' : ''}`} title="Mute (not shown)" onClick={() => changeTl((t) => void (t.layers![li].muted = !t.layers![li].muted))}>M</button>
                <button class={`tiny${layer.locked ? ' on' : ''}`} title="Lock" onClick={() => changeTl((t) => void (t.layers![li].locked = !t.layers![li].locked))}>L</button>
              </div>
              <div class="sh-rb" style={{ width: `${width}px` }}
                onPointerDown={(e) => { if (e.button === 0 && !e.shiftKey) { selCues.value = []; selKey.value = null; inspect.value = { kind: 'timeline', id: tl.id }; } }}
                onDragOver={(e) => { if (e.dataTransfer?.types.includes(DRAG_TYPE)) e.preventDefault(); }} onDrop={(e) => dropOn(e, layer.id)}>
                {layer.cues.map((c) => {
                  const on = selCues.value.includes(c.id);
                  return (
                    <div key={c.id} class={`sh-cue${on ? ' on' : ''}`} style={{ left: `${c.start * pps}px`, width: `${Math.max(3, c.duration * pps)}px` }}
                      onPointerDown={(e) => cueDown(e, c, li)} onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, cue: c.id }); }}
                      title={`${c.name} · ${clock(c.start)} → ${clock(c.start + c.duration)}`}>
                      <svg class="sh-fades" viewBox={`0 0 ${Math.max(1, c.duration * pps)} 10`} preserveAspectRatio="none">
                        {c.fadeIn > 0 && <polygon points={`0,10 ${c.fadeIn * pps},0 0,0`} />}
                        {c.fadeOut > 0 && <polygon points={`${(c.duration - c.fadeOut) * pps},0 ${c.duration * pps},10 ${c.duration * pps},0`} />}
                      </svg>
                      <span class="sh-cue-label"><b>{kindIcon(c)}</b> {c.name}</span>
                      {c.tweens.length > 0 && <span class="sh-cue-tw" title="Tweens">◆{c.tweens.length}</span>}
                    </div>
                  );
                })}
              </div>
            </div>
            {sel && sel.layer.id === layer.id && expanded.value && sel.cue.tweens.map((w) => (
              <div key={`${layer.id}-${w.prop}`} class="sh-row sh-tw" style={{ height: `${TW_ROW}px` }}>
                <div class="sh-rh"><span class="small muted">↳ {TWEEN_LABEL[w.prop]}</span></div>
                <div class="sh-rb" style={{ width: `${width}px` }}
                  onDblClick={(e) => {
                    const rel = Math.max(0, Math.min(sel.cue.duration, timeAt(e.clientX) - sel.cue.start));
                    changeTl((t) => {
                      const f = findCue(t, sel.cue.id);
                      const tw = f?.cue.tweens.find((x) => x.prop === w.prop);
                      if (!f || !tw) return;
                      const last = tw.keys.reduce((a, k) => (k.at <= rel ? k : a), tw.keys[0]);
                      tw.keys.push({ at: Math.round(rel * 100) / 100, value: last?.value ?? 0, ease: 'smooth' });
                      tw.keys.sort((a, b) => a.at - b.at);
                    });
                  }}>
                  <div class="sh-tw-span" style={{ left: `${sel.cue.start * pps}px`, width: `${sel.cue.duration * pps}px` }} />
                  {w.keys.map((k, i) => {
                    const on = selKey.value?.cue === sel.cue.id && selKey.value.prop === w.prop && selKey.value.i === i;
                    return (
                      <div key={i} class={`sh-key${on ? ' on' : ''}`} style={{ left: `${(sel.cue.start + k.at) * pps}px` }} title={`${k.at.toFixed(2)} s: ${k.value}`}
                        onPointerDown={(e) => { e.stopPropagation(); selKey.value = { cue: sel.cue.id, prop: w.prop, i }; inspect.value = { kind: 'cue', id: sel.cue.id }; scroller.current!.setPointerCapture(e.pointerId); setDrag({ kind: 'key', cue: sel.cue.id, prop: w.prop, i, x: e.clientX, at: k.at }); }} />
                    );
                  })}
                </div>
              </div>
            ))}
          </Fragment>
        ))}
        <div class="sh-row sh-addrow">
          <div class="sh-rh"><button class="small" onClick={() => changeTl((t) => void (t.layers ??= []).push({ id: newId('TL'), name: `Layer ${(t.layers?.length ?? 0) + 1}`, cues: [] }))}>＋ Layer</button></div>
          <div class="sh-rb" style={{ width: `${width}px` }} />
        </div>
        <div class="sh-playhead" style={{ left: `${HEAD + playhead.value * pps}px` }} />
        <div class="sh-end" style={{ left: `${HEAD + tl.duration * pps}px` }} title="The end of the timeline (drag)"
          onPointerDown={(e) => { e.stopPropagation(); scroller.current!.setPointerCapture(e.pointerId); setDrag({ kind: 'end', x: e.clientX, duration: tl.duration }); }} />
        </div>
      </div>
      {menu && (
        <div class="sh-menu" style={{ left: `${menu.x}px`, top: `${menu.y}px` }} onPointerDown={(e) => e.stopPropagation()}>
          <button onClick={() => { splitCue(menu.cue); setMenu(null); }}>Split at the playhead (S)</button>
          <button onClick={() => { duplicateCues([menu.cue]); setMenu(null); }}>Duplicate (Ctrl+D)</button>
          <button onClick={() => { selCues.value = [menu.cue]; inspect.value = { kind: 'cue', id: menu.cue }; setMenu(null); }}>Specs…</button>
          <button class="danger" onClick={() => { deleteCues([menu.cue]); setMenu(null); }}>Delete</button>
        </div>
      )}
    </div>
  );
}

export function deleteCues(ids: string[]) {
  changeTl((t) => { for (const l of t.layers ?? []) l.cues = l.cues.filter((c) => !ids.includes(c.id)); });
  selCues.value = selCues.value.filter((i) => !ids.includes(i));
  if (inspect.value?.kind === 'cue' && ids.includes(inspect.value.id)) inspect.value = null;
}

export function duplicateCues(ids: string[]) {
  const made: string[] = [];
  changeTl((t) => {
    for (const id of ids) {
      const f = findCue(t, id);
      if (!f) continue;
      const c = structuredClone(f.cue);
      c.id = newId('MC');
      c.start = Math.round((f.cue.start + f.cue.duration) * 1000) / 1000;
      f.layer.cues.push(c);
      f.layer.cues.sort((a, b) => a.start - b.start);
      made.push(c.id);
    }
  });
  if (made.length) selCues.value = made;
}

/** Cuts a cue in two at the playhead (the second part goes on from where the first stopped). */
export function splitCue(id: string) {
  const t0 = playhead.value;
  changeTl((t) => {
    const f = findCue(t, id);
    if (!f) return;
    const c = f.cue;
    const rel = t0 - c.start;
    if (rel <= 0.05 || rel >= c.duration - 0.05) return;
    const b = structuredClone(c);
    b.id = newId('MC');
    b.start = Math.round(t0 * 1000) / 1000;
    b.duration = Math.round((c.duration - rel) * 1000) / 1000;
    b.inPoint = Math.round((c.inPoint + rel * (c.rate || 1)) * 1000) / 1000;
    b.fadeIn = 0;
    // Each tween goes on through the cut: a key there in both parts.
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    b.tweens = c.tweens.map((w) => {
      const v = trackValue(w.keys, rel) ?? 0;
      return { ...w, keys: [{ at: 0, value: v, ease: 'smooth' as const }, ...w.keys.filter((k) => k.at > rel).map((k) => ({ ...k, at: r3(k.at - rel) }))] };
    });
    c.tweens = c.tweens.map((w) => {
      const v = trackValue(w.keys, rel) ?? 0;
      return { ...w, keys: [...w.keys.filter((k) => k.at < rel), { at: r3(rel), value: v, ease: 'smooth' as const }] };
    });
    c.duration = r3(rel);
    c.fadeOut = 0;
    f.layer.cues.push(b);
    f.layer.cues.sort((p, q) => p.start - q.start);
  });
}
