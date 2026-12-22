// Story views: timelines (lanes of events and spans, years to zoom), family trees (descendants by generation),
// relationship graphs (entries joined by their relations, laid out by forces, places kept when dragged) and canvas
// boards (cards and notes, joined by lines).

import { useMemo, useRef, useState } from 'preact/hooks';
import type { StoryCanvas, StoryGraph, StoryTimeline, StoryTree } from '../../shared/model';
import { newId } from '../../shared/model';
import { assetUrl } from '../../shared/api';
import { dateValue, formatDate, familyLayout, graphLayout, graphOf, span, rootsOf, parseDate } from '../../shared/story';
import { Select, Text, Num, Color, Empty, Field } from '../../ui/kit';
import { doc } from '../state';
import { story, changeStory, entryId, kindOf, openEntry } from './state';
import { EntryPick } from './inspector';

// ---------------------------------------------------------------- timelines

let measurer: CanvasRenderingContext2D | null = null;
/** Width of timeline words (12 px Noto Sans, as .sy-tltext). */
function textWidth(text: string): number {
  measurer ??= document.createElement('canvas').getContext('2d');
  if (!measurer) return text.length * 6.5;
  measurer.font = '12px "Noto Sans", sans-serif';
  return measurer.measureText(text).width;
}

export function TimelineView(p: { tl: StoryTimeline }) {
  const s = story.value!;
  const t = p.tl;
  const host = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState('');
  const vals = t.items.flatMap((it) => [dateValue(it.start), ...(it.end ? [dateValue(it.end)] : [])]);
  const lo0 = vals.length ? Math.min(...vals) : 1900, hi0 = vals.length ? Math.max(...vals) : 2000;
  const pad = Math.max(5, (hi0 - lo0) * 0.06);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [lo, hi] = range ?? [lo0 - pad, hi0 + pad];
  const W = Math.max(400, host.current?.clientWidth ?? 1000);
  const x = (v: number) => ((v - lo) / (hi - lo)) * (W - 40) + 20;
  const change = (fn: (x: StoryTimeline) => void, key = '') => changeStory((st) => { const y = st.timelines.find((z) => z.id === t.id); if (y) fn(y); }, key);
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((st) => (st / (hi - lo)) * W > 90) ?? 10000;
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  // Items packed into rows so their words do not overlap; each lane as tall as its rows need.
  const ROW = 22, HEAD = 20;
  const packed = t.lanes.map((l) => {
    const items = t.items.filter((q) => q.lane === l.id).map((q) => {
      const e = q.entry ? s.entries.find((z) => z.id === q.entry) : null;
      const title = q.title || e?.name || '';
      const x1 = x(dateValue(q.start)), x2 = q.end ? x(dateValue(q.end)) : x1;
      const tw = textWidth(title);
      const inside = !!q.end && x2 - x1 > tw + 12;
      return { q, e, title, x1, x2, inside, from: q.end ? x1 : x1 - 8, to: q.end ? (inside ? x2 : x2 + 6 + tw) : x1 + 12 + tw };
    }).sort((a, b) => a.from - b.from);
    const ends: number[] = [];
    const rowOf = items.map((it) => {
      let r = ends.findIndex((e) => e + 8 < it.from);
      if (r < 0) { r = ends.length; ends.push(it.to); } else ends[r] = it.to;
      return r;
    });
    return { l, items, rowOf, rows: Math.max(1, ends.length) };
  });
  const laneTop: number[] = [];
  let laneY = 40;
  for (const pk of packed) { laneTop.push(laneY); laneY += HEAD + pk.rows * ROW + 8; }
  const it = t.items.find((q) => q.id === sel);
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = host.current!.getBoundingClientRect();
    const at = lo + ((e.clientX - r.left - 20) / (W - 40)) * (hi - lo);
    const k = Math.exp(e.deltaY * 0.0015);
    setRange([at - (at - lo) * k, at + (hi - at) * k]);
  };
  const dragging = useRef<{ x: number; lo: number; hi: number } | null>(null);
  return (
    <div class="sy-tlwrap">
      <div class="sy-bar">
        <Text value={t.name} onChange={(v) => change((y) => void (y.name = v))} />
        <button onClick={() => {
          // Every dated entry not yet on it: people as lives, events and others as spans or moments.
          change((y) => {
            for (const e of s.entries) {
              if (!e.start || y.items.some((q) => q.entry === e.id)) continue;
              // The lane where most entries of its kind are, else one named after its kind, else the first.
              const votes = new Map<string, number>();
              for (const q of y.items) {
                const k = q.entry ? s.entries.find((z) => z.id === q.entry)?.kind : undefined;
                if (k === e.kind) votes.set(q.lane, (votes.get(q.lane) ?? 0) + 1);
              }
              const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
              const lane = y.lanes.find((l) => l.id === best) ?? y.lanes.find((l) => l.name.toLowerCase().startsWith(kindOf(e.kind).name.toLowerCase())) ?? y.lanes[0];
              y.items.push({ id: newId('STI'), lane: lane.id, entry: e.id, title: '', start: e.start, end: e.end });
            }
          });
        }}>＋ Dated entries</button>
        <button onClick={() => change((y) => void y.lanes.push({ id: newId('STL'), name: `Lane ${y.lanes.length + 1}`, color: '#8b949e' }))}>＋ Lane</button>
        <span class="grow" />
        <button onClick={() => setRange(null)}>Fit</button>
        <span class="small muted">wheel zooms · drag the ruler to move</span>
      </div>
      <div class="sy-tlmain">
        <div class="sy-tl" ref={host} onWheel={wheel}>
          <svg width={W} height={laneY + 20}>
            <g onPointerDown={(e) => { (e.currentTarget as Element).setPointerCapture(e.pointerId); dragging.current = { x: e.clientX, lo, hi }; }}
              onPointerMove={(e) => { const d = dragging.current; if (!d) return; const dv = ((e.clientX - d.x) / (W - 40)) * (d.hi - d.lo); setRange([d.lo - dv, d.hi - dv]); }}
              onPointerUp={() => (dragging.current = null)}>
              <rect x={0} y={0} width={W} height={30} class="sy-ruler" />
              {ticks.map((v) => <g key={v}><line x1={x(v)} x2={x(v)} y1={22} y2={laneY} class="sy-tick" /><text x={x(v) + 3} y={18} class="sy-ticktext">{v < 0 ? `${-v} BCE` : v}</text></g>)}
            </g>
            {packed.map(({ l, items, rowOf, rows }, li) => (
              <g key={l.id} transform={`translate(0 ${laneTop[li]})`}>
                <rect x={0} y={0} width={W} height={HEAD + rows * ROW + 4} class="sy-lane" />
                <text x={6} y={14} class="sy-lanename" fill={l.color}>{l.name}</text>
                {items.map(({ q, e, title, x1, x2, inside }, qi) => {
                  const col = q.color || (e ? kindOf(e.kind).color : l.color);
                  const y = HEAD + rowOf[qi] * ROW + 3;
                  const on = q.id === sel;
                  return (
                    <g key={q.id} class="sy-tlitem" onClick={() => { setSel(q.id); if (q.entry) entryId.value = q.entry; }} onDblClick={() => q.entry && openEntry(q.entry)}>
                      {q.end ? <rect x={x1} y={y} width={Math.max(3, x2 - x1)} height={15} rx={4} fill={`${col}66`} stroke={on ? '#f0883e' : col} /> : <circle cx={x1} cy={y + 7.5} r={6} fill={col} stroke={on ? '#f0883e' : '#0d1117'} stroke-width={2} />}
                      <text x={q.end ? (inside ? x1 + 6 : x2 + 6) : x1 + 10} y={y + 12} class="sy-tltext">{title}</text>
                    </g>
                  );
                })}
              </g>
            ))}
          </svg>
          {!t.items.length && <Empty>Add the dated entries (people’s lives, events, reigns), or a moment or span of your own on the right.</Empty>}
        </div>
        <div class="sy-mapside">
          <div class="sy-sec"><b class="small">Lanes</b>
            {t.lanes.map((l, i) => (
              <div key={l.id} class="sy-relrow">
                <Color value={l.color} onChange={(v) => change((y) => void (y.lanes[i].color = v))} />
                <Text value={l.name} onChange={(v) => change((y) => void (y.lanes[i].name = v))} />
                <button class="icon ghost" disabled={t.lanes.length < 2} onClick={() => change((y) => { y.items = y.items.filter((q) => q.lane !== l.id); y.lanes.splice(i, 1); })}>✕</button>
              </div>
            ))}
          </div>
          {it ? (
            <div class="sy-sec"><b class="small">On the timeline</b>
              <Field label="Title (empty: the entry’s name)"><Text value={it.title} onChange={(v) => change((y) => void (y.items.find((q) => q.id === it.id)!.title = v))} /></Field>
              <div class="sy-2">
                <Field label="From"><Text value={formatDate(it.start)} onChange={(v) => { const d = parseDate(v); if (d) change((y) => void (y.items.find((q) => q.id === it.id)!.start = d)); }} /></Field>
                <Field label="To (empty: a moment)"><Text value={formatDate(it.end)} onChange={(v) => { const d = v.trim() ? parseDate(v) : null; change((y) => { const q = y.items.find((z) => z.id === it.id)!; if (d) q.end = d; else if (!v.trim()) delete q.end; }); }} /></Field>
              </div>
              <Field label="Lane"><Select value={it.lane} onChange={(v) => change((y) => void (y.items.find((q) => q.id === it.id)!.lane = v))} options={t.lanes.map((l) => [l.id, l.name] as [string, string])} /></Field>
              {it.entry && <button class="small" onClick={() => openEntry(it.entry!)}>Open the entry</button>}
              <button class="small danger" onClick={() => { change((y) => void (y.items = y.items.filter((q) => q.id !== it.id))); setSel(''); }}>Remove from the timeline</button>
            </div>
          ) : (
            <div class="sy-sec"><b class="small">Add</b>
              <EntryPick placeholder="＋ An entry…" onPick={(id) => { const e = s.entries.find((z) => z.id === id)!; change((y) => void y.items.push({ id: newId('STI'), lane: y.lanes[0].id, entry: id, title: '', start: e.start ?? { y: Math.round((lo + hi) / 2) }, end: e.end })); }} />
              <button class="small" onClick={() => change((y) => void y.items.push({ id: newId('STI'), lane: y.lanes[0].id, title: 'New moment', start: { y: Math.round((lo + hi) / 2) } }))}>＋ A moment of its own</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- family trees

const CARD_W = 170, CARD_H = 64, GAP_X = 26, GAP_Y = 70;

export function TreeView(p: { tree: StoryTree }) {
  const s = story.value!;
  const t = p.tree;
  const lay = useMemo(() => familyLayout(s, t.root, t.depth), [s, t.root, t.depth]);
  const change = (fn: (x: StoryTree) => void) => changeStory((st) => { const y = st.trees.find((z) => z.id === t.id); if (y) fn(y); }, `sy-tree-${t.id}`);
  const X = (u: number) => 30 + u * (CARD_W + GAP_X), Y = (v: number) => 30 + v * (CARD_H + GAP_Y);
  const people = s.entries.filter((e) => e.kind === 'person');
  return (
    <div class="sy-treewrap">
      <div class="sy-bar">
        <Text value={t.name} onChange={(v) => change((y) => void (y.name = v))} />
        <span class="small muted">From</span>
        <Select value={t.root} onChange={(v) => change((y) => void (y.root = v))} options={[['', '— a person —'], ...people.map((e) => [e.id, e.name] as [string, string])]} />
        {t.root && rootsOf(s, t.root)[0] !== t.root && <button class="small" onClick={() => change((y) => void (y.root = rootsOf(s, t.root)[0]))}>↑ Oldest ancestor</button>}
        <span class="small muted">Generations</span>
        <Num value={t.depth} min={0} max={30} step={1} width={60} onChange={(v) => change((y) => void (y.depth = v))} />
        <span class="small muted">(0: all)</span>
      </div>
      <div class="sy-tree">
        {!t.root && <Empty>Choose the person the tree starts from. Families come from entries’ parents and partners.</Empty>}
        <svg width={X(lay.width) + 30} height={Y(lay.height) + 10}>
          {lay.links.map((l, i) => {
            const couple = l.x1 % 1 !== 0;
            const x1 = X(l.x1) + CARD_W / 2, y1 = Y(l.y1) + (couple ? CARD_H / 2 : CARD_H), x2 = X(l.x2) + CARD_W / 2, y2 = Y(l.y2), ym = (Y(l.y1) + CARD_H + y2) / 2;
            return <path key={i} d={`M${x1} ${y1} V${ym} H${x2} V${y2}`} class="sy-treeline" />;
          })}
          {lay.marriages.map((m, i) => <line key={i} x1={X(m.x1) + CARD_W} x2={X(m.x2)} y1={Y(m.y) + CARD_H / 2} y2={Y(m.y) + CARD_H / 2} class="sy-marriage" />)}
          {lay.nodes.map((n) => {
            const e = s.entries.find((z) => z.id === n.id)!;
            const a = e.image ? doc.value?.assets[e.image] : undefined;
            const on = entryId.value === e.id;
            return (
              <g key={n.id} transform={`translate(${X(n.x)} ${Y(n.y)})`} class="sy-node" onClick={() => (entryId.value = e.id)} onDblClick={() => openEntry(e.id)}>
                <rect width={CARD_W} height={CARD_H} rx={10} class={`sy-nodebox${on ? ' on' : ''}${n.partnerOf ? ' partner' : ''}`} />
                {a ? <image href={assetUrl(a)} x={6} y={6} width={52} height={52} preserveAspectRatio="xMidYMid slice" clip-path="inset(0 round 8px)" /> : <text x={32} y={40} text-anchor="middle" font-size="24">{kindOf(e.kind).icon}</text>}
                <text x={66} y={26} class="sy-nodename">{e.name.length > 16 ? `${e.name.slice(0, 15)}…` : e.name}</text>
                <text x={66} y={46} class="sy-nodedate">{span(e)}</text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- relationship graphs

export function GraphView(p: { graph: StoryGraph }) {
  const s = story.value!;
  const g = p.graph;
  const { ids, edges } = useMemo(() => graphOf(s, g), [s, g]);
  const pos = useMemo(() => graphLayout(ids, edges.map((e) => [e.from, e.to]), g.positions), [ids.join(','), edges.length, JSON.stringify(g.positions)]);
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ z: 70, x: 0, y: 0 });
  const drag = useRef<{ id: string } | { pan: true; x: number; y: number; vx: number; vy: number } | null>(null);
  const change = (fn: (x: StoryGraph) => void, key = '') => changeStory((st) => { const y = st.graphs.find((z) => z.id === g.id); if (y) fn(y); }, key);
  const W = host.current?.clientWidth ?? 900, H = host.current?.clientHeight ?? 600;
  const sx = (v: number) => W / 2 + view.x + v * view.z, sy = (v: number) => H / 2 + view.y + v * view.z;
  return (
    <div class="sy-graphwrap">
      <div class="sy-bar">
        <Text value={g.name} onChange={(v) => change((y) => void (y.name = v))} />
        <span class="small muted">Kinds</span>
        {s.kinds.map((k) => <button key={k.id} class={g.kinds.includes(k.id) ? 'on' : ''} onClick={() => change((y) => void (y.kinds = y.kinds.includes(k.id) ? y.kinds.filter((z) => z !== k.id) : [...y.kinds, k.id]))}>{k.icon}</button>)}
        <span class="grow" />
        <button onClick={() => change((y) => void (y.positions = {}))}>Arrange again</button>
        <span class="small muted">{ids.length} entries · {edges.length} links · drag to place</span>
      </div>
      <div class="sy-graph" ref={host}
        onWheel={(e) => { e.preventDefault(); setView({ ...view, z: Math.max(15, Math.min(400, view.z * Math.exp(-e.deltaY * 0.0015))) }); }}
        onPointerDown={(e) => { if ((e.target as Element).closest('[data-node]')) return; (e.currentTarget as Element).setPointerCapture(e.pointerId); drag.current = { pan: true, x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }; }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          if ('pan' in d) return setView({ ...view, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y });
          const r = host.current!.getBoundingClientRect();
          const gx = (e.clientX - r.left - W / 2 - view.x) / view.z, gy = (e.clientY - r.top - H / 2 - view.y) / view.z;
          change((y) => void (y.positions = { ...pos, ...y.positions, [d.id]: [Math.round(gx * 100) / 100, Math.round(gy * 100) / 100] }), `sy-graph-${g.id}`);
        }}
        onPointerUp={() => (drag.current = null)}>
        {!ids.length && <Empty>Relate entries to each other (on the right, Relations) or join families: they show here.</Empty>}
        <svg width="100%" height="100%">
          <defs><marker id="sy-arrow" viewBox="0 0 10 10" refX="22" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#6e7681" /></marker></defs>
          {edges.map((e, i) => {
            const a = pos[e.from], b = pos[e.to];
            if (!a || !b) return null;
            return (
              <g key={i}>
                <line x1={sx(a[0])} y1={sy(a[1])} x2={sx(b[0])} y2={sy(b[1])} class={`sy-edge${e.label === 'parent of' ? ' family' : ''}`} marker-end="url(#sy-arrow)" />
                <text x={(sx(a[0]) + sx(b[0])) / 2} y={(sy(a[1]) + sy(b[1])) / 2 - 4} class="sy-edgelabel">{e.label}</text>
              </g>
            );
          })}
          {ids.map((id) => {
            const e = s.entries.find((z) => z.id === id)!;
            const k = kindOf(e.kind);
            const [x, y] = pos[id];
            const on = entryId.value === id;
            return (
              <g key={id} data-node={id} transform={`translate(${sx(x)} ${sy(y)})`} class="sy-gnode"
                onPointerDown={(ev) => { ev.stopPropagation(); host.current!.setPointerCapture(ev.pointerId); drag.current = { id }; entryId.value = id; }}
                onDblClick={() => openEntry(id)}>
                <circle r={on ? 20 : 17} fill={`${k.color}`} stroke={on ? '#f0883e' : '#0d1117'} stroke-width={3} />
                <text y={6} text-anchor="middle" font-size="16">{k.icon}</text>
                <text y={36} text-anchor="middle" class="sy-gname">{e.name}</text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- canvas boards

export function CanvasView(p: { board: StoryCanvas }) {
  const s = story.value!;
  const c = p.board;
  const [sel, setSel] = useState('');
  const [linking, setLinking] = useState('');
  const drag = useRef<{ id: string; x: number; y: number; ox: number; oy: number } | null>(null);
  const change = (fn: (x: StoryCanvas) => void, key = '') => changeStory((st) => { const y = st.canvases.find((z) => z.id === c.id); if (y) fn(y); }, key);
  const card = c.cards.find((k) => k.id === sel);
  return (
    <div class="sy-boardwrap">
      <div class="sy-bar">
        <Text value={c.name} onChange={(v) => change((y) => void (y.name = v))} />
        <EntryPick placeholder="＋ Entry card…" onPick={(id) => change((y) => void y.cards.push({ id: newId('SC'), x: 60 + (y.cards.length % 5) * 200, y: 60 + Math.floor(y.cards.length / 5) * 140, w: 180, h: 110, entry: id, color: kindOf(s.entries.find((e) => e.id === id)!.kind).color }))} />
        <button onClick={() => change((y) => void y.cards.push({ id: newId('SC'), x: 80, y: 80, w: 180, h: 110, text: 'Note', color: '#d29922' }))}>＋ Note</button>
        {sel && <button class={linking ? 'on' : ''} onClick={() => setLinking(linking ? '' : sel)}>⟶ Join to…</button>}
        {sel && <button class="danger" onClick={() => { change((y) => { y.cards = y.cards.filter((k) => k.id !== sel); y.links = y.links.filter((l) => l.from !== sel && l.to !== sel); }); setSel(''); }}>Delete</button>}
        <span class="grow" />
        {linking && <span class="small muted">click the card to join it to</span>}
      </div>
      <div class="sy-board"
        onPointerMove={(e) => { const d = drag.current; if (!d) return; change((y) => { const k = y.cards.find((z) => z.id === d.id); if (k) { k.x = Math.round(d.ox + e.clientX - d.x); k.y = Math.round(d.oy + e.clientY - d.y); } }, `sy-card-${d.id}`); }}
        onPointerUp={() => (drag.current = null)}>
        <svg class="sy-boardlinks">
          {c.links.map((l, i) => {
            const a = c.cards.find((k) => k.id === l.from), b = c.cards.find((k) => k.id === l.to);
            return a && b ? <line key={i} x1={a.x + a.w / 2} y1={a.y + a.h / 2} x2={b.x + b.w / 2} y2={b.y + b.h / 2} class="sy-edge" /> : null;
          })}
        </svg>
        {c.cards.map((k) => {
          const e = k.entry ? s.entries.find((z) => z.id === k.entry) : null;
          const a = e?.image ? doc.value?.assets[e.image] : undefined;
          return (
            <div key={k.id} class={`sy-bcard${sel === k.id ? ' on' : ''}`} style={{ left: `${k.x}px`, top: `${k.y}px`, width: `${k.w}px`, minHeight: `${k.h}px`, borderColor: k.color }}
              onPointerDown={(ev) => {
                if (linking && linking !== k.id) { change((y) => void y.links.push({ from: linking, to: k.id })); setLinking(''); return; }
                setSel(k.id);
                if (k.entry) entryId.value = k.entry;
                (ev.currentTarget.parentElement as HTMLElement).setPointerCapture(ev.pointerId);
                drag.current = { id: k.id, x: ev.clientX, y: ev.clientY, ox: k.x, oy: k.y };
              }}
              onDblClick={() => e && openEntry(e.id)}>
              {e ? (
                <>{a && <img src={assetUrl(a)} />}<b>{kindOf(e.kind).icon} {e.name}</b><div class="small">{e.summary}</div></>
              ) : (
                <textarea value={k.text} onPointerDown={(ev) => ev.stopPropagation()} onInput={(ev) => change((y) => void (y.cards.find((z) => z.id === k.id)!.text = ev.currentTarget.value), `sy-note-${k.id}`)} />
              )}
            </div>
          );
        })}
        {!c.cards.length && <Empty>A free board: put entries and notes on it, move them about and join them.</Empty>}
      </div>
      {card && !card.entry && <div class="sy-boardcolor"><Color value={card.color} onChange={(v) => change((y) => void (y.cards.find((z) => z.id === card.id)!.color = v))} /></div>}
    </div>
  );
}
