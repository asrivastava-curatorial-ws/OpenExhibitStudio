// Maps: a picture with markers, zones (areas), paths and labels on layers, linked to entries. Pan with the middle
// button or by dragging empty map; the wheel zooms.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { StoryMap, StoryMapItem } from '../../shared/model';
import { newId } from '../../shared/model';
import { assetUrl } from '../../shared/api';
import { Field, Select, Text, Color, Check, Num, Empty } from '../../ui/kit';
import { AssetPicker } from '../inspector';
import { doc } from '../state';
import { story, changeStory, entryId, kindOf, openEntry } from './state';
import { EntryPick } from './inspector';

type Tool = 'select' | 'marker' | 'zone' | 'path' | 'label';

export function MapEditor(p: { map: StoryMap }) {
  const m = p.map;
  const host = useRef<HTMLDivElement>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [sel, setSel] = useState('');
  const [view, setView] = useState({ z: 0.5, x: 20, y: 20 });
  const [draft, setDraft] = useState<[number, number][]>([]);
  const [size, setSize] = useState<[number, number]>([1600, 1000]);
  const [layer, setLayer] = useState(m.layers[0]?.id ?? '');
  const drag = useRef<{ kind: 'pan' | 'item' | 'point'; x: number; y: number; vx: number; vy: number; id?: string; i?: number; pts?: [number, number][] } | null>(null);
  const a = doc.value?.assets[m.image];
  useEffect(() => {
    if (!a) return;
    const img = new Image();
    img.onload = () => {
      setSize([img.naturalWidth, img.naturalHeight]);
      const r = host.current?.getBoundingClientRect();
      if (r) {
        const z = Math.min((r.width - 40) / img.naturalWidth, (r.height - 40) / img.naturalHeight);
        setView({ z, x: (r.width - img.naturalWidth * z) / 2, y: (r.height - img.naturalHeight * z) / 2 });
      }
    };
    img.src = assetUrl(a);
  }, [m.image]);
  const change = (fn: (x: StoryMap) => void, key = '') => changeStory((s) => { const x = s.maps.find((y) => y.id === m.id); if (x) fn(x); }, key);
  const toMap = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = host.current!.getBoundingClientRect();
    return [Math.round((e.clientX - r.left - view.x) / view.z), Math.round((e.clientY - r.top - view.y) / view.z)];
  };
  const add = (kind: StoryMapItem['kind'], points: [number, number][]) => {
    const it: StoryMapItem = { id: newId('SM'), layer: layer || m.layers[0]?.id || '', kind, points, name: kind === 'label' ? 'Label' : '', color: kind === 'zone' ? '#d29922' : kind === 'path' ? '#58a6ff' : '#f85149', icon: kind === 'marker' ? '📍' : undefined, size: kind === 'label' ? 28 : undefined };
    change((x) => void x.items.push(it));
    setSel(it.id);
    if (kind !== 'marker' && kind !== 'label') setTool('select');
  };
  const finish = () => {
    if ((tool === 'zone' && draft.length >= 3) || (tool === 'path' && draft.length >= 2)) add(tool, draft);
    setDraft([]);
  };
  const down = (e: PointerEvent) => {
    const t = e.target as Element;
    const [x, y] = toMap(e);
    host.current!.setPointerCapture(e.pointerId);
    if (e.button === 1 || (tool === 'select' && !t.closest('[data-item]'))) {
      if (tool === 'select') setSel('');
      drag.current = { kind: 'pan', x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
      return;
    }
    if (tool === 'marker' || tool === 'label') return add(tool, [[x, y]]);
    if (tool === 'zone' || tool === 'path') {
      // A click near the first point (or a double-click) finishes.
      if (draft.length >= (tool === 'zone' ? 3 : 2) && Math.hypot(x - draft[0][0], y - draft[0][1]) < 10 / view.z) return finish();
      const last = draft[draft.length - 1];
      if (!last || Math.hypot(x - last[0], y - last[1]) > 3 / view.z) setDraft([...draft, [x, y]]);
      return;
    }
    const id = t.closest('[data-item]')?.getAttribute('data-item');
    const pi = t.getAttribute('data-point');
    if (id) {
      setSel(id);
      const it = m.items.find((q) => q.id === id)!;
      drag.current = pi !== null ? { kind: 'point', x, y, vx: 0, vy: 0, id, i: Number(pi), pts: it.points.map((q) => [...q] as [number, number]) } : { kind: 'item', x, y, vx: 0, vy: 0, id, pts: it.points.map((q) => [...q] as [number, number]) };
    }
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pan') return setView({ ...view, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y });
    const [x, y] = toMap(e);
    change((mm) => {
      const it = mm.items.find((q) => q.id === d.id);
      if (!it) return;
      if (d.kind === 'point') it.points[d.i!] = [x, y];
      else it.points = d.pts!.map(([px, py]) => [px + x - d.x, py + y - d.y]);
    }, `sy-map-${d.id}`);
  };
  const up = () => (drag.current = null);
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = host.current!.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const z = Math.max(0.05, Math.min(8, view.z * Math.exp(-e.deltaY * 0.0015)));
    setView({ z, x: mx - ((mx - view.x) * z) / view.z, y: my - ((my - view.y) * z) / view.z });
  };
  const it = m.items.find((q) => q.id === sel);
  const visible = (q: StoryMapItem) => m.layers.find((l) => l.id === q.layer)?.visible !== false;
  const k = (x: number) => x * view.z;
  return (
    <div class="sy-mapwrap">
      <div class="sy-bar">
        <Text value={m.name} onChange={(v) => change((x) => void (x.name = v))} />
        {(['select', 'marker', 'zone', 'path', 'label'] as Tool[]).map((t) => <button key={t} class={tool === t ? 'on' : ''} onClick={() => { setTool(t); setDraft([]); }}>{{ select: '↖ Select', marker: '📍 Marker', zone: '⬠ Zone', path: '〰 Path', label: 'A Label' }[t]}</button>)}
        {draft.length > 0 && <span class="small muted">click the first point (or double-click) to finish · Esc cancels</span>}
        <span class="grow" />
        <span class="small muted">Layer</span>
        <Select value={layer} onChange={setLayer} options={m.layers.map((l) => [l.id, l.name] as [string, string])} />
      </div>
      <div class="sy-mapmain">
        <div class={`sy-map tool-${tool}`} ref={host} onPointerDown={down} onPointerMove={move} onPointerUp={up} onWheel={wheel} tabIndex={0} onDblClick={finish}
          onKeyDown={(e) => { if (e.key === 'Escape') setDraft([]); if (e.key === 'Enter') finish(); if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { change((x) => void (x.items = x.items.filter((q) => q.id !== sel))); setSel(''); } }}>
          {a ? <img class="sy-mapimg" src={assetUrl(a)} style={{ left: `${view.x}px`, top: `${view.y}px`, width: `${k(size[0])}px`, height: `${k(size[1])}px` }} draggable={false} /> : <Empty>Choose the map picture on the right.</Empty>}
          <svg class="sy-mapsvg">
            <g transform={`translate(${view.x} ${view.y}) scale(${view.z})`}>
              {m.items.filter(visible).map((q) => {
                const on = q.id === sel;
                const e = q.entry ? story.value?.entries.find((x) => x.id === q.entry) : null;
                const label = q.name || e?.name || '';
                if (q.kind === 'zone') return (
                  <g key={q.id} data-item={q.id}>
                    <polygon points={q.points.map((pt) => pt.join(',')).join(' ')} fill={`${q.color}44`} stroke={q.color} stroke-width={(on ? 3 : 2) / view.z} />
                    {label && <text x={q.points.reduce((s2, pt) => s2 + pt[0], 0) / q.points.length} y={q.points.reduce((s2, pt) => s2 + pt[1], 0) / q.points.length} class="sy-maplabel" font-size={16 / view.z}>{label}</text>}
                    {on && q.points.map((pt, i) => <circle key={i} data-point={i} cx={pt[0]} cy={pt[1]} r={6 / view.z} class="sy-handle" />)}
                  </g>
                );
                if (q.kind === 'path') return (
                  <g key={q.id} data-item={q.id}>
                    <polyline points={q.points.map((pt) => pt.join(',')).join(' ')} fill="none" stroke={q.color} stroke-width={(on ? 5 : 3) / view.z} stroke-dasharray={`${8 / view.z} ${5 / view.z}`} />
                    {on && q.points.map((pt, i) => <circle key={i} data-point={i} cx={pt[0]} cy={pt[1]} r={6 / view.z} class="sy-handle" />)}
                  </g>
                );
                if (q.kind === 'label') return <text key={q.id} data-item={q.id} x={q.points[0][0]} y={q.points[0][1]} class={`sy-maplabel big${on ? ' on' : ''}`} font-size={(q.size ?? 28)} fill={q.color}>{label || 'Label'}</text>;
                return (
                  <g key={q.id} data-item={q.id} transform={`translate(${q.points[0][0]} ${q.points[0][1]})`}>
                    <circle r={(on ? 16 : 13) / view.z} fill={q.color} stroke="#fff" stroke-width={2 / view.z} />
                    <text y={5 / view.z} text-anchor="middle" font-size={14 / view.z}>{q.icon ?? '📍'}</text>
                    {label && <text y={-18 / view.z} class="sy-maplabel" font-size={14 / view.z}>{label}</text>}
                  </g>
                );
              })}
              {draft.length > 0 && <polyline points={draft.map((pt) => pt.join(',')).join(' ')} fill="none" stroke="#f0883e" stroke-width={2 / view.z} />}
            </g>
          </svg>
        </div>
        <div class="sy-mapside">
          <Field label="Map picture"><AssetPicker value={m.image} kind="image" onChange={(v) => change((x) => void (x.image = v))} /></Field>
          <div class="sy-sec"><b class="small">Layers</b>
            {m.layers.map((l, i) => (
              <div key={l.id} class="sy-relrow">
                <Check value={l.visible} onChange={(v) => change((x) => void (x.layers[i].visible = v))} label="" />
                <Text value={l.name} onChange={(v) => change((x) => void (x.layers[i].name = v))} />
              </div>
            ))}
            <button class="small" onClick={() => change((x) => void x.layers.push({ id: newId('SL'), name: `Layer ${x.layers.length + 1}`, visible: true }))}>＋ Layer</button>
          </div>
          {it ? (
            <div class="sy-sec"><b class="small">{it.kind === 'zone' ? 'Zone' : it.kind === 'path' ? 'Path' : it.kind === 'label' ? 'Label' : 'Marker'}</b>
              <Field label={it.kind === 'label' ? 'Words' : 'Name (empty: the entry’s)'}><Text value={it.name} onChange={(v) => change((x) => void (x.items.find((q) => q.id === it.id)!.name = v))} /></Field>
              {it.kind !== 'label' && (
                <Field label="Entry">
                  {it.entry ? <div class="sy-relrow"><button class="sy-chip" onClick={() => openEntry(it.entry!)}>{kindOf(story.value!.entries.find((e) => e.id === it.entry)?.kind ?? '').icon} {story.value!.entries.find((e) => e.id === it.entry)?.name}</button><button class="icon ghost" onClick={() => change((x) => void delete x.items.find((q) => q.id === it.id)!.entry)}>✕</button></div>
                    : <EntryPick placeholder="Link to an entry…" onPick={(id) => { change((x) => void (x.items.find((q) => q.id === it.id)!.entry = id)); entryId.value = id; }} />}
                </Field>
              )}
              <div class="sy-2">
                <Field label="Colour"><Color value={it.color} onChange={(v) => change((x) => void (x.items.find((q) => q.id === it.id)!.color = v))} /></Field>
                {it.kind === 'marker' && <Field label="Symbol"><Text value={it.icon ?? ''} onChange={(v) => change((x) => void (x.items.find((q) => q.id === it.id)!.icon = v.slice(0, 4)))} /></Field>}
                {it.kind === 'label' && <Field label="Size"><Num value={it.size ?? 28} min={8} max={400} onChange={(v) => change((x) => void (x.items.find((q) => q.id === it.id)!.size = v))} /></Field>}
              </div>
              <Field label="Layer"><Select value={it.layer} onChange={(v) => change((x) => void (x.items.find((q) => q.id === it.id)!.layer = v))} options={m.layers.map((l) => [l.id, l.name] as [string, string])} /></Field>
              <button class="small danger" onClick={() => { change((x) => void (x.items = x.items.filter((q) => q.id !== it.id))); setSel(''); }}>Delete</button>
            </div>
          ) : <p class="small muted">Choose a tool and click the map. Select a place to link it to an entry.</p>}
        </div>
      </div>
    </div>
  );
}
