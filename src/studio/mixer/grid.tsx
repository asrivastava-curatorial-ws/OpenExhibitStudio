// The clip grid: layers (top layer first) with their controls, columns of clips, decks. Clicking a
// clip plays it on its layer; clicking a column plays the whole column.

import { useRef, useState } from 'preact/hooks';
import type { Clip, Composition, MixGroup, MixLayer } from '../../shared/model';
import { clipTime, tempoOf } from '../../engine/live/timing';
import { Fader, Learnable, useFrame } from '../../ui/livekit';
import { promptBox, confirmBox, toast } from '../../ui/kit';
import { doc, live } from '../state';
import { thumbnail, thumbRev } from './thumbs';
import {
  DRAG_TYPE, dragData, clipFromDrag, cloneClip, makeColumn, makeDeck, makeGroup, makeMixLayer, makeFx, mixSel, mixPanel, previewAt, updateComp, type DragItem,
} from './model';

export type MenuItem = { label: string; run: () => void; disabled?: boolean } | 'sep';
export interface Menu { x: number; y: number; items: MenuItem[] }

export function ContextMenu(p: { menu: Menu | null; onClose: () => void }) {
  if (!p.menu) return null;
  const m = p.menu;
  return (
    <div class="modal-back" style={{ background: 'transparent' }} onPointerDown={(e) => e.target === e.currentTarget && p.onClose()} onContextMenu={(e) => { e.preventDefault(); p.onClose(); }}>
      <div class="ctxmenu" style={{ left: `${Math.min(m.x, innerWidth - 200)}px`, top: `${Math.min(m.y, innerHeight - 30 * m.items.length)}px` }}>
        {m.items.map((it, i) => it === 'sep' ? <hr key={i} /> : <button key={i} disabled={it.disabled} onClick={() => { p.onClose(); it.run(); }}>{it.label}</button>)}
      </div>
    </div>
  );
}

let clipboard: Clip | null = null;

export function ClipGrid(p: { comp: Composition; deckId: string; onMenu: (m: Menu) => void }) {
  const c = p.comp;
  const deck = c.decks.find((d) => d.id === p.deckId) ?? c.decks[0];
  const params = live.params;
  const mapped = doc.value?.controls ?? [];
  const sel = mixSel.value;
  const activeColumn = params[`${c.id}.column`];
  void thumbRev.value;
  const layers = [...c.layers].reverse();
  const columns = deck?.columns ?? [];
  const launchColumn = (i: number) => live.act([{ type: 'mixer', comp: c.id, op: 'column', column: i + 1 }], 1);
  const groups = c.groups ?? [];
  const soloOf = (l: MixLayer) => !!(params[`${l.id}.solo`] ?? l.solo) || groups.some((g) => g.id === l.group && !!(params[`${g.id}.solo`] ?? g.solo));
  const solo = c.layers.some(soloOf);
  // Rows top to bottom: a group's header sits above its layers.
  const rows: ({ kind: 'layer'; layer: MixLayer } | { kind: 'group'; group: MixGroup })[] = [];
  layers.forEach((l, i) => {
    const g = l.group ? groups.find((x) => x.id === l.group) : undefined;
    if (g && layers[i - 1]?.group !== g.id) rows.push({ kind: 'group', group: g });
    rows.push({ kind: 'layer', layer: l });
  });

  const colMenu = (e: MouseEvent, i: number) => {
    e.preventDefault();
    p.onMenu({ x: e.clientX, y: e.clientY, items: [
      { label: 'Play column', run: () => launchColumn(i) },
      { label: 'Rename…', run: async () => { const n = await promptBox('Column name', columns[i].name); if (n) updateComp(c.id, (x) => void (x.decks.find((d) => d.id === deck.id)!.columns[i].name = n)); } },
      'sep',
      { label: 'Insert column before', run: () => updateComp(c.id, (x) => void x.decks.find((d) => d.id === deck.id)!.columns.splice(i, 0, makeColumn(i + 1))) },
      { label: 'Insert column after', run: () => updateComp(c.id, (x) => void x.decks.find((d) => d.id === deck.id)!.columns.splice(i + 1, 0, makeColumn(i + 2))) },
      { label: 'Duplicate column', run: () => updateComp(c.id, (x) => { const cols = x.decks.find((d) => d.id === deck.id)!.columns; const src = cols[i]; const copy = makeColumn(i + 2); copy.name = `${src.name} copy`; for (const [l, clip] of Object.entries(src.clips)) copy.clips[l] = cloneClip(clip); cols.splice(i + 1, 0, copy); }) },
      { label: 'Delete column', disabled: columns.length <= 1, run: async () => { if (Object.keys(columns[i].clips).length && !(await confirmBox('Delete this column and its clips?', '', 'Delete', true))) return; updateComp(c.id, (x) => void x.decks.find((d) => d.id === deck.id)!.columns.splice(i, 1)); } },
    ] });
  };

  return (
    <div>
      <table>
        <thead>
          <tr>
            <th>
              <div class={`comphead${sel.kind === 'comp' ? ' sel' : ''}`} onClick={() => { mixSel.value = { kind: 'comp' }; mixPanel.value = 'comp'; }}>
                <span class="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>▦ {c.name}</span>
                <Learnable target={{ kind: 'actions', label: 'Clear every layer', actions: [{ type: 'mixer', comp: c.id, op: 'clear-all' }] }} mapped={mapped}>
                  <button class="icon ghost small" title="Clear every layer" onClick={(e) => { e.stopPropagation(); live.act([{ type: 'mixer', comp: c.id, op: 'clear-all' }], 1); }}>✕</button>
                </Learnable>
              </div>
            </th>
            {columns.map((col, i) => (
              <th key={col.id}>
                <Learnable target={{ kind: 'actions', label: `Play ${col.name}`, actions: [{ type: 'mixer', comp: c.id, op: 'column', column: i + 1 }] }} mapped={mapped}>
                  <div class={`colhead${activeColumn === col.id ? ' on' : ''}`} title={`Play every clip in ${col.name} (right-click for more)`} onClick={() => launchColumn(i)} onContextMenu={(e) => colMenu(e as any, i)}>{col.name}</div>
                </Learnable>
              </th>
            ))}
            <th><button class="icon ghost" title="Add a column" onClick={() => updateComp(c.id, (x) => void x.decks.find((d) => d.id === deck.id)!.columns.push(makeColumn(columns.length + 1)))}>+</button></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => row.kind === 'group' ? (
            <tr key={`g-${row.group.id}`} class="grouprow">
              <td><GroupStrip comp={c} group={row.group} soloActive={solo} onMenu={p.onMenu} /></td>
              <td colSpan={columns.length + 1}><div class="groupband" /></td>
            </tr>
          ) : (
            <tr key={row.layer.id} class={row.layer.group && groups.some((g) => g.id === row.layer.group) ? 'ingroup' : ''}>
              <td><LayerStrip comp={c} layer={row.layer} soloActive={solo} soloed={soloOf(row.layer)} onMenu={p.onMenu} /></td>
              {columns.map((col, i) => (
                <td key={col.id}><ClipCell comp={c} layer={row.layer} deck={deck.id} column={i} clip={col.clips[row.layer.id]} onMenu={p.onMenu} /></td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div class="decks">
        {c.decks.map((d) => (
          <button key={d.id} class={d.id === deck.id ? 'on' : ''} title="Switch deck (double-click to rename, right-click for more)"
            onClick={() => live.act([{ type: 'mixer', comp: c.id, op: 'deck', deck: d.id }], d.id)}
            onDblClick={async () => { const n = await promptBox('Deck name', d.name); if (n) updateComp(c.id, (x) => void (x.decks.find((y) => y.id === d.id)!.name = n)); }}
            onContextMenu={(e) => { e.preventDefault(); p.onMenu({ x: e.clientX, y: e.clientY, items: [
              { label: 'Duplicate deck', run: () => updateComp(c.id, (x) => { const src = x.decks.find((y) => y.id === d.id)!; const copy = makeDeck(x.decks.length + 1, 0); copy.name = `${src.name} copy`; copy.columns = src.columns.map((col) => ({ ...makeColumn(1), name: col.name, clips: Object.fromEntries(Object.entries(col.clips).map(([k, v]) => [k, cloneClip(v)])) })); x.decks.push(copy); }) },
              { label: 'Delete deck', disabled: c.decks.length <= 1, run: async () => { if (await confirmBox(`Delete ${d.name} and its clips?`, '', 'Delete', true)) updateComp(c.id, (x) => void (x.decks = x.decks.filter((y) => y.id !== d.id))); } },
            ] }); }}>{d.name}</button>
        ))}
        <button class="ghost" title="Add a deck" onClick={() => updateComp(c.id, (x) => void x.decks.push(makeDeck(x.decks.length + 1)))}>+ Deck</button>
        <span style={{ width: '16px' }} />
        <button class="ghost" title="Add a layer on top" onClick={() => updateComp(c.id, (x) => void x.layers.push(makeMixLayer(x.layers.length + 1)))}>+ Layer</button>
      </div>
    </div>
  );
}

/** Layer menu: put the layer in a group with its neighbour, make a group, or leave one. */
function groupItems(c: Composition, l: MixLayer): MenuItem[] {
  const i = c.layers.indexOf(l);
  const below = c.layers[i - 1];
  const inGroup = !!l.group && (c.groups ?? []).some((g) => g.id === l.group);
  // Leaving from the middle would split the group in two.
  const edge = !inGroup || c.layers[i - 1]?.group !== l.group || c.layers[i + 1]?.group !== l.group;
  const items: MenuItem[] = [];
  if (!inGroup) {
    items.push({ label: 'New group with this layer', run: () => updateComp(c.id, (x) => { const g = makeGroup((x.groups?.length ?? 0) + 1); (x.groups ??= []).push(g); x.layers.find((y) => y.id === l.id)!.group = g.id; mixSel.value = { kind: 'group', group: g.id }; }) });
    if (below) items.push({ label: below.group ? 'Join the group below' : 'Group with the layer below', run: () => updateComp(c.id, (x) => {
      const b = x.layers.find((y) => y.id === below.id)!;
      let gid = b.group && x.groups?.some((g) => g.id === b.group) ? b.group : '';
      if (!gid) {
        const g = makeGroup((x.groups?.length ?? 0) + 1);
        (x.groups ??= []).push(g);
        gid = g.id;
        b.group = gid;
      }
      x.layers.find((y) => y.id === l.id)!.group = gid;
    }) });
  } else {
    items.push({ label: 'Leave the group', disabled: !edge, run: () => updateComp(c.id, (x) => {
      delete x.layers.find((y) => y.id === l.id)!.group;
      // A group with no layers left goes.
      x.groups = (x.groups ?? []).filter((g) => x.layers.some((y) => y.group === g.id));
    }) });
  }
  return items;
}

/** A layer group's header row: clear, bypass, solo, name and opacity for its layers together. */
function GroupStrip(p: { comp: Composition; group: MixGroup; soloActive: boolean; onMenu: (m: Menu) => void }) {
  const c = p.comp, g = p.group;
  const params = live.params;
  const mapped = doc.value?.controls ?? [];
  const opacity = Number(params[`${g.id}.opacity`] ?? g.opacity);
  const bypass = !!(params[`${g.id}.bypass`] ?? g.bypass);
  const solo = !!(params[`${g.id}.solo`] ?? g.solo);
  const playing = c.layers.some((l) => l.group === g.id && params[`${l.id}.play`]?.clip);
  const sel = mixSel.value;
  const act = (op: string, value: unknown = 1) => live.act([{ type: 'mixer', comp: c.id, op, layer: g.id }], value);
  return (
    <div class={`lstrip gstrip${sel.kind === 'group' && sel.group === g.id ? ' sel' : ''}`} style={{ opacity: p.soloActive && !solo ? 0.55 : 1 }}
      onClick={() => { mixSel.value = { kind: 'group', group: g.id }; mixPanel.value = 'layer'; }}
      onContextMenu={(e) => {
        e.preventDefault();
        p.onMenu({ x: e.clientX, y: e.clientY, items: [
          { label: 'Rename…', run: async () => { const n = await promptBox('Group name', g.name); if (n) updateComp(c.id, (x) => void (x.groups!.find((y) => y.id === g.id)!.name = n)); } },
          { label: 'Ungroup (keep the layers)', run: () => updateComp(c.id, (x) => { x.groups = (x.groups ?? []).filter((y) => y.id !== g.id); for (const l of x.layers) if (l.group === g.id) delete l.group; }) },
        ] });
      }}>
      <div class="top">
        <Learnable target={{ kind: 'actions', label: `Clear ${g.name}`, actions: [{ type: 'mixer', comp: c.id, op: 'clear', layer: g.id }] }} mapped={mapped}>
          <button class={playing ? 'lit-red' : ''} title="Clear its layers" onClick={(e) => { e.stopPropagation(); act('clear'); }}>✕</button>
        </Learnable>
        <Learnable target={{ kind: 'actions', label: `Bypass ${g.name}`, actions: [{ type: 'mixer', comp: c.id, op: 'bypass', layer: g.id }] }} mapped={mapped}>
          <button class={bypass ? 'lit-blue' : ''} title="Bypass (hide the group)" onClick={(e) => { e.stopPropagation(); act('bypass', null); }}>B</button>
        </Learnable>
        <Learnable target={{ kind: 'actions', label: `Solo ${g.name}`, actions: [{ type: 'mixer', comp: c.id, op: 'solo', layer: g.id }] }} mapped={mapped}>
          <button class={solo ? 'lit-yellow' : ''} title="Solo (show only soloed layers and groups)" onClick={(e) => { e.stopPropagation(); act('solo', null); }}>S</button>
        </Learnable>
        <span class="name" title={g.name}>▤ {g.name}</span>
        {g.side && <span class="pill blue" style={{ padding: '0 5px', fontSize: '9px' }}>{g.side}</span>}
      </div>
      <Learnable target={{ kind: 'param', param: `${g.id}.opacity`, min: 0, max: 1, label: `${g.name} opacity` }} mapped={mapped}>
        <Fader value={opacity} onChange={(v) => live.setParams({ [`${g.id}.opacity`]: Math.round(v * 1000) / 1000 })} dbl={1} title={`Opacity ${Math.round(opacity * 100)}%`} />
      </Learnable>
    </div>
  );
}

function LayerStrip(p: { comp: Composition; layer: MixLayer; soloActive: boolean; soloed?: boolean; onMenu: (m: Menu) => void }) {
  const c = p.comp, l = p.layer;
  const params = live.params;
  const mapped = doc.value?.controls ?? [];
  const opacity = Number(params[`${l.id}.opacity`] ?? l.opacity);
  const bypass = !!(params[`${l.id}.bypass`] ?? l.bypass);
  const solo = !!(params[`${l.id}.solo`] ?? l.solo);
  const playing = params[`${l.id}.play`]?.clip;
  const index = c.layers.indexOf(l) + 1;
  const sel = mixSel.value;
  const act = (op: string, value: unknown = 1) => live.act([{ type: 'mixer', comp: c.id, op, layer: l.id }], value);
  return (
    <div class={`lstrip${sel.kind === 'layer' && sel.layer === l.id ? ' sel' : ''}`} style={{ opacity: p.soloActive && !(p.soloed ?? solo) ? 0.55 : 1 }}
      onClick={() => { mixSel.value = { kind: 'layer', layer: l.id }; mixPanel.value = 'layer'; }}
      onContextMenu={(e) => {
        e.preventDefault();
        p.onMenu({ x: e.clientX, y: e.clientY, items: [
          { label: 'Rename…', run: async () => { const n = await promptBox('Layer name', l.name); if (n) updateComp(c.id, (x) => void (x.layers.find((y) => y.id === l.id)!.name = n)); } },
          { label: 'Insert layer above', run: () => updateComp(c.id, (x) => void x.layers.splice(index, 0, makeMixLayer(x.layers.length + 1))) },
          { label: 'Insert layer below', run: () => updateComp(c.id, (x) => void x.layers.splice(index - 1, 0, makeMixLayer(x.layers.length + 1))) },
          { label: 'Move up', disabled: index >= c.layers.length, run: () => updateComp(c.id, (x) => { const i = x.layers.findIndex((y) => y.id === l.id); const [y] = x.layers.splice(i, 1); x.layers.splice(i + 1, 0, y); }) },
          { label: 'Move down', disabled: index <= 1, run: () => updateComp(c.id, (x) => { const i = x.layers.findIndex((y) => y.id === l.id); const [y] = x.layers.splice(i, 1); x.layers.splice(i - 1, 0, y); }) },
          'sep',
          ...groupItems(c, l),
          'sep',
          { label: 'Delete layer', disabled: c.layers.length <= 1, run: async () => { if (await confirmBox(`Delete ${l.name} and its clips?`, '', 'Delete', true)) updateComp(c.id, (x) => { x.layers = x.layers.filter((y) => y.id !== l.id); for (const d of x.decks) for (const col of d.columns) delete col.clips[l.id]; }); } },
        ] });
      }}>
      <div class="top">
        <Learnable target={{ kind: 'actions', label: `Clear ${l.name}`, actions: [{ type: 'mixer', comp: c.id, op: 'clear', layer: l.id }] }} mapped={mapped}>
          <button class={playing ? 'lit-red' : ''} title="Clear (stop the clip)" onClick={(e) => { e.stopPropagation(); act('clear'); }}>✕</button>
        </Learnable>
        <Learnable target={{ kind: 'actions', label: `Bypass ${l.name}`, actions: [{ type: 'mixer', comp: c.id, op: 'bypass', layer: l.id }] }} mapped={mapped}>
          <button class={bypass ? 'lit-blue' : ''} title="Bypass (hide the layer)" onClick={(e) => { e.stopPropagation(); act('bypass', null); }}>B</button>
        </Learnable>
        <Learnable target={{ kind: 'actions', label: `Solo ${l.name}`, actions: [{ type: 'mixer', comp: c.id, op: 'solo', layer: l.id }] }} mapped={mapped}>
          <button class={solo ? 'lit-yellow' : ''} title="Solo (show only soloed layers)" onClick={(e) => { e.stopPropagation(); act('solo', null); }}>S</button>
        </Learnable>
        <span class="name" title={l.name}>{index}. {l.name}</span>
        {l.side && <span class="pill blue" style={{ padding: '0 5px', fontSize: '9px' }}>{l.side}</span>}
      </div>
      <Learnable target={{ kind: 'param', param: `${l.id}.opacity`, min: 0, max: 1, label: `${l.name} opacity` }} mapped={mapped}>
        <Fader value={opacity} onChange={(v) => live.setParams({ [`${l.id}.opacity`]: Math.round(v * 1000) / 1000 })} dbl={1} title={`Opacity ${Math.round(opacity * 100)}%`} />
      </Learnable>
      <div class="meta row" style={{ gap: '4px' }}>
        <span class="grow">{l.blend}{l.transition.duration > 0 ? ` · ${l.transition.type} ${l.transition.duration}s` : ''}</span>
        {l.autopilot !== 'off' && <span title="Autopilot">⟳ {l.autopilot}</span>}
      </div>
    </div>
  );
}

function ClipCell(p: { comp: Composition; layer: MixLayer; deck: string; column: number; clip?: Clip; onMenu: (m: Menu) => void }) {
  const { comp: c, layer: l, clip } = p;
  const [over, setOver] = useState(false);
  const prog = useRef<HTMLDivElement>(null);
  const params = live.params;
  const play = params[`${l.id}.play`];
  const playing = !!clip && play?.clip === clip.id;
  const cued = playing && play.at > live.clock.now();
  const sel = mixSel.value;
  const selected = sel.kind === 'clip' && !!clip && sel.clip === clip.id;
  const mapped = doc.value?.controls ?? [];
  const d = doc.value!;
  useFrame(() => {
    if (!prog.current) return;
    const pl = live.params[`${l.id}.play`];
    if (!clip || !pl || pl.clip !== clip.id) {
      prog.current.style.width = '0';
      return;
    }
    const a = clip.source.type === 'media' ? d.assets[clip.source.asset] : undefined;
    const ct = clipTime(pl, clip, live.clock.now(), tempoOf(c, live.params), a?.duration);
    prog.current.style.width = `${ct.progress * 100}%`;
  });
  const select = () => {
    if (!clip) return;
    mixSel.value = { kind: 'clip', clip: clip.id, layer: l.id, column: p.column };
    mixPanel.value = 'clip';
    previewAt.value = live.clock.now();
  };
  const put = (item: DragItem, copy: boolean) => {
    if (item.kind === 'fx') {
      if (!clip) return;
      const fx = makeFx(item.id);
      if (fx) updateComp(c.id, (x) => void x.decks.find((dd) => dd.id === p.deck)!.columns[p.column].clips[l.id]?.effects.push(fx));
      return;
    }
    if (item.kind === 'clip') {
      updateComp(c.id, (x) => {
        const from = x.decks.find((dd) => dd.id === item.from.deck)?.columns[item.from.column];
        const moving = from?.clips[item.from.layer];
        if (!from || !moving) return;
        const to = x.decks.find((dd) => dd.id === p.deck)!.columns[p.column];
        const target = to.clips[l.id];
        if (copy) to.clips[l.id] = cloneClip(moving);
        else {
          delete from.clips[item.from.layer];
          to.clips[l.id] = moving;
          // Swap with what was there.
          if (target) from.clips[item.from.layer] = target;
        }
      });
      return;
    }
    const nc = clipFromDrag(item);
    if (!nc) {
      toast('That file cannot be a clip (pictures, videos, sounds, Flash and Shockwave movies can).', 'warn');
      return;
    }
    updateComp(c.id, (x) => void (x.decks.find((dd) => dd.id === p.deck)!.columns[p.column].clips[l.id] = nc));
    mixSel.value = { kind: 'clip', clip: nc.id, layer: l.id, column: p.column };
    mixPanel.value = 'clip';
  };
  const thumb = clip ? thumbnail(clip, d, c.id) : '';
  const icon = !clip ? '' : clip.source.type === 'media' ? (d.assets[clip.source.asset]?.kind === 'audio' ? '♪' : thumb ? '' : '▶') : thumb ? '' : ({ generator: '✺', scene: '▣', nodes: '⧉', camera: '📷', animation: '✎', swf: 'ƒ', shockwave: '◆', composition: '▦', plugin: '🧩' } as Record<string, string>)[clip.source.type] ?? '?';
  const launch = (down: boolean) => clip && live.act([{ type: 'mixer', comp: c.id, op: down ? 'launch' : 'release', clip: clip.id, layer: l.id }], down ? 1 : 0);
  const cell = (
    <div class={`cell${clip ? '' : ' empty'}${selected ? ' sel' : ''}${playing ? (cued ? ' cued' : ' playing') : ''}${over ? ' drop' : ''}`}
      style={thumb ? { backgroundImage: `url("${thumb}")` } : undefined}
      title={clip ? `${clip.name} — click to play, Alt+click to select only, drag to move (Ctrl copies)` : 'Drop media, a generator or a scene here'}
      draggable={!!clip}
      onDragStart={(e) => { if (clip) e.dataTransfer?.setData(DRAG_TYPE, JSON.stringify({ kind: 'clip', id: clip.id, from: { deck: p.deck, column: p.column, layer: l.id } })); }}
      onDragOver={(e) => { if (e.dataTransfer?.types.includes(DRAG_TYPE)) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); const it = dragData(e); if (it) { e.preventDefault(); put(it, e.ctrlKey || e.metaKey); } }}
      onPointerDown={(e) => {
        if (e.button !== 0 || !clip) return;
        select();
        if (e.altKey) return;
        launch(true);
        if (clip.trigger === 'piano') {
          const up = () => { window.removeEventListener('pointerup', up); launch(false); };
          window.addEventListener('pointerup', up);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        const setClip = (fn: (x: Clip) => void) => updateComp(c.id, (x) => { const k = x.decks.find((dd) => dd.id === p.deck)!.columns[p.column].clips[l.id]; if (k) fn(k); });
        p.onMenu({ x: e.clientX, y: e.clientY, items: clip ? [
          { label: 'Play', run: () => launch(true) },
          { label: 'Rename…', run: async () => { const n = await promptBox('Clip name', clip.name); if (n) setClip((x) => void (x.name = n)); } },
          { label: `Trigger: ${clip.trigger === 'normal' ? 'normal ✓' : 'normal'}`, run: () => setClip((x) => void (x.trigger = 'normal')) },
          { label: `Trigger: ${clip.trigger === 'piano' ? 'piano ✓' : 'piano (while held)'}`, run: () => setClip((x) => void (x.trigger = 'piano')) },
          { label: `Trigger: ${clip.trigger === 'toggle' ? 'toggle ✓' : 'toggle'}`, run: () => setClip((x) => void (x.trigger = 'toggle')) },
          'sep',
          { label: 'Copy', run: () => (clipboard = structuredClone(clip)) },
          { label: 'Duplicate to the next column', disabled: p.column >= (c.decks.find((dd) => dd.id === p.deck)?.columns.length ?? 0) - 1, run: () => updateComp(c.id, (x) => void (x.decks.find((dd) => dd.id === p.deck)!.columns[p.column + 1].clips[l.id] = cloneClip(clip))) },
          { label: 'Remove clip', run: () => updateComp(c.id, (x) => void delete x.decks.find((dd) => dd.id === p.deck)!.columns[p.column].clips[l.id]) },
        ] : [
          { label: 'Paste clip', disabled: !clipboard, run: () => clipboard && updateComp(c.id, (x) => void (x.decks.find((dd) => dd.id === p.deck)!.columns[p.column].clips[l.id] = cloneClip(clipboard!))) },
        ] });
      }}>
      {clip?.color && <span class="label" style={{ background: clip.color }} />}
      {icon && <span class="cicon">{icon}</span>}
      {clip && clip.trigger !== 'normal' && <span class="mode">{clip.trigger === 'piano' ? 'P' : 'T'}</span>}
      <div ref={prog} class="prog" />
      {clip && <span class="cname">{clip.name}</span>}
    </div>
  );
  if (!clip) return cell;
  return <Learnable target={{ kind: 'actions', label: `Play ${clip.name}`, release: true, actions: [{ type: 'mixer', comp: c.id, op: 'launch', clip: clip.id, layer: l.id, value: { event: true } }] }} mapped={mapped}>{cell}</Learnable>;
}
