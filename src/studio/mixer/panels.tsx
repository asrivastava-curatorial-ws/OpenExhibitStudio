// The mixer's property panels: composition, layer and clip — transport, placement, generator
// settings and effect stacks — plus the dashboard of eight knobs.

import { shaderRuntimeErrors } from '../../engine/live/shaders';
import { streamLabel } from '../../engine/live/streams';
import { useRef, useState } from 'preact/hooks';
import type { Clip, Composition, FxInstance, MixGroup, MixLayer } from '../../shared/model';
import { EFFECTS, EFFECT, type FxParam } from '../../engine/live/effects';
import { GENERATOR } from '../../engine/live/generators';
import { BLEND_MODES, TRANSITIONS } from '../../engine/live/blend';
import { clipLength, clipTime, tempoOf } from '../../engine/live/timing';
import { Field, Select, Text, Num, Check, Color } from '../../ui/kit';
import { Knob, Learnable, useFrame } from '../../ui/livekit';
import { doc, live } from '../state';
import { TimecodeInput } from '../../ui/timecode';
import { ParamRow, ParamControl } from './params';
import { DRAG_TYPE, dragData, findClipAt, makeFx, updateComp, updateClip, type MixSel } from './model';
import { useTempoStatus } from './tempo';

const f = (key: string, label: string, min: number, max: number, def: number, step?: number): FxParam => ({ key, label, kind: 'float', min, max, default: def, step });

// ---------------------------------------------------------------- effect stacks

export function EffectStackEditor(p: { comp: Composition; list: FxInstance[]; onChange: (fn: (list: FxInstance[]) => void, coalesce?: string) => void; title: string }) {
  const [over, setOver] = useState(false);
  const [adding, setAdding] = useState('');
  const add = (fx: string) => {
    const inst = makeFx(fx);
    if (inst) p.onChange((list) => void list.push(inst));
  };
  const groups = [...new Set(EFFECTS.map((e) => e.group))];
  return (
    <div class="psec">
      <div class="phead">
        <span class="grow">{p.title} effects</span>
        <select value={adding} style={{ width: 'auto', fontSize: '11px', padding: '1px 4px' }} onChange={(e) => { add(e.currentTarget.value); setAdding(''); }}>
          <option value="">+ Add effect…</option>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {EFFECTS.filter((e) => e.group === g).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </optgroup>
          ))}
        </select>
      </div>
      <div class="pbody">
        {p.list.map((inst, i) => <FxBox key={inst.id} inst={inst} index={i} count={p.list.length} onChange={(fn, c) => p.onChange((list) => fn(list[i], list), c)} />)}
        <div class={`fxdrop${over ? ' over' : ''}`}
          onDragOver={(e) => { if (e.dataTransfer?.types.includes(DRAG_TYPE)) { e.preventDefault(); setOver(true); } }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { setOver(false); const item = dragData(e); if (item?.kind === 'fx') { e.preventDefault(); add(item.id); } }}>
          {p.list.length ? 'Drop an effect here' : 'No effects. Drop one from the browser or use “Add effect”.'}
        </div>
      </div>
    </div>
  );
}

function FxBox(p: { inst: FxInstance; index: number; count: number; onChange: (fn: (inst: FxInstance, list: FxInstance[]) => void, coalesce?: string) => void }) {
  const def = EFFECT[p.inst.fx];
  const [open, setOpen] = useState(true);
  if (!def) return <div class="fxbox"><div class="fxhead">Unknown effect {p.inst.fx} <button class="icon ghost danger" onClick={() => p.onChange((_, list) => void list.splice(p.index, 1))}>✕</button></div></div>;
  const inst = p.inst;
  const mixPath = `${inst.id}.mix`;
  const mixLive = live.params[mixPath];
  return (
    <div class={`fxbox${inst.on ? '' : ' off'}`}>
      <div class="fxhead">
        <input type="checkbox" checked={inst.on} title="On / off" onChange={(e) => p.onChange((x) => void (x.on = e.currentTarget.checked))} />
        <span class="grow" style={{ cursor: 'pointer' }} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} {def.name}</span>
        <Learnable target={{ kind: 'param', param: mixPath, min: 0, max: 1, label: `${def.name} mix` }} mapped={doc.value?.controls ?? []}>
          <Knob value={mixLive ?? inst.mix ?? 1} size={22} dbl={1} onChange={(v) => p.onChange((x) => void (x.mix = Math.round(v * 100) / 100), `mix:${inst.id}`)} />
        </Learnable>
        <button class="icon ghost" disabled={p.index === 0} title="Earlier" onClick={() => p.onChange((_, list) => { const [x] = list.splice(p.index, 1); list.splice(p.index - 1, 0, x); })}>↑</button>
        <button class="icon ghost" disabled={p.index === p.count - 1} title="Later" onClick={() => p.onChange((_, list) => { const [x] = list.splice(p.index, 1); list.splice(p.index + 1, 0, x); })}>↓</button>
        <button class="icon ghost danger" title="Remove" onClick={() => p.onChange((_, list) => void list.splice(p.index, 1))}>✕</button>
      </div>
      {def.program?.id && shaderRuntimeErrors.get(def.program.id) && <div class="small shader-row-error" style={{ padding: '2px 8px' }}>Does not compile — shown unchanged. Open Shaders… to fix it.</div>}
      {open && (
        <div class="fxbody">
          {def.params.map((pd) => (
            <ParamRow key={pd.key} id={inst.id} def={pd} doc={inst.params[pd.key]}
              onDoc={(v, commit) => p.onChange((x) => void (x.params[pd.key] = v), commit ? '' : `fx:${inst.id}:${pd.key}`)}
              mod={inst.mods?.[pd.key]}
              onMod={(m) => p.onChange((x) => { x.mods ??= {}; if (m) x.mods[pd.key] = m; else delete x.mods[pd.key]; })} />
          ))}
          {!def.params.length && <span class="small muted">No settings.</span>}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- clip

function Scrub(p: { comp: Composition; clip: Clip; layer: string }) {
  const bar = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const a = doc.value?.assets[(p.clip.source as any).asset ?? ''];
  const full = p.clip.source.type === 'media' && a?.duration ? a.duration : p.clip.transport.duration || 10;
  const inp = Math.max(0, p.clip.transport.in || 0);
  const out = p.clip.transport.out > inp ? Math.min(full, p.clip.transport.out) : full;
  useFrame(() => {
    const play = live.params[`${p.layer}.play`];
    if (!head.current) return;
    if (!play || play.clip !== p.clip.id) {
      head.current.style.display = 'none';
      return;
    }
    const ct = clipTime(play, p.clip, live.clock.now(), tempoOf(p.comp, live.params), a?.duration);
    head.current.style.display = '';
    head.current.style.left = `${(ct.time / full) * 100}%`;
  });
  const pos = (e: PointerEvent) => {
    const r = bar.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * full;
  };
  const dragMark = (which: 'in' | 'out') => (e: PointerEvent) => {
    e.stopPropagation();
    const move = (ev: PointerEvent) => {
      const t = Math.round(pos(ev) * 100) / 100;
      updateClip(p.comp.id, p.clip.id, (c) => {
        if (which === 'in') c.transport.in = Math.min(t, (c.transport.out || full) - 0.05);
        else c.transport.out = t >= full - 0.01 ? 0 : Math.max(t, c.transport.in + 0.05);
      }, `mark:${p.clip.id}:${which}`);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div ref={bar} class="scrub" title="Click to jump; drag the yellow marks to set the in and out points"
      onPointerDown={(e) => {
        const t = pos(e as any);
        live.act([{ type: 'mixer', comp: p.comp.id, op: 'seek', layer: p.layer }], Math.max(0, t - inp));
      }}>
      <div class="range" style={{ left: `${(inp / full) * 100}%`, width: `${((out - inp) / full) * 100}%` }} />
      <div class="mark" style={{ left: `${(inp / full) * 100}%` }} onPointerDown={dragMark('in') as any} />
      <div class="mark" style={{ left: `${(out / full) * 100}%` }} onPointerDown={dragMark('out') as any} />
      <div ref={head} class="head" />
    </div>
  );
}

export function ClipPanel(p: { comp: Composition; sel: Extract<MixSel, { kind: 'clip' }> }) {
  const found = findClipAt(p.comp, p.sel.clip);
  if (!found) return <div class="empty">Select a clip in the grid.</div>;
  const clip = found.clip;
  const set = (fn: (c: Clip) => void, coalesce = '') => updateClip(p.comp.id, clip.id, fn, coalesce);
  const tr = clip.transport;
  const play = live.params[`${found.layer}.play`];
  const playing = play?.clip === clip.id;
  const dir = playing ? play.dir ?? 1 : 0;
  const a = clip.source.type === 'media' ? doc.value?.assets[clip.source.asset] : undefined;
  const isMedia = clip.source.type === 'media' && (a?.kind === 'video' || a?.kind === 'audio');
  const gen = clip.source.type === 'generator' ? GENERATOR[clip.source.gen] : undefined;
  const mapped = doc.value?.controls ?? [];
  const tf = clip.transform;
  const num = (key: string, label: string, value: number, min: number, max: number, step: number, apply: (c: Clip, v: number) => void) => (
    <ParamRow id={clip.id} def={f(key, label, min, max, value, step)} doc={value} onDoc={(v, commit) => set((c) => apply(c, Number(v)), commit ? '' : `clip:${clip.id}:${key}`)} />
  );
  return (
    <div>
      <div class="row" style={{ marginBottom: '6px' }}>
        <div class="grow"><Text value={clip.name} onChange={(name) => set((c) => void (c.name = name))} /></div>
        <span class="pill">{sourceLabel(clip)}</span>
      </div>
      <div class="psec">
        <div class="phead"><span class="grow">Transport</span><span class="small muted">{clipLength(clip, a?.duration).toFixed(2)} s</span></div>
        <div class="pbody col" style={{ gap: '6px' }}>
          <Scrub comp={p.comp} clip={clip} layer={found.layer} />
          <div class="row" style={{ gap: '4px' }}>
            <Learnable target={{ kind: 'actions', label: 'Play backwards', actions: [{ type: 'mixer', comp: p.comp.id, op: 'dir', layer: found.layer, value: { value: -1 } }] }} mapped={mapped}>
              <button class={`icon${playing && dir < 0 ? ' on' : ''}`} title="Play backwards" onClick={() => live.act([{ type: 'mixer', comp: p.comp.id, op: 'dir', layer: found.layer }], -1)}>◀</button>
            </Learnable>
            <Learnable target={{ kind: 'actions', label: 'Pause', actions: [{ type: 'mixer', comp: p.comp.id, op: 'dir', layer: found.layer, value: { value: 0 } }] }} mapped={mapped}>
              <button class={`icon${playing && dir === 0 ? ' on' : ''}`} title="Pause" onClick={() => live.act([{ type: 'mixer', comp: p.comp.id, op: 'dir', layer: found.layer }], 0)}>❚❚</button>
            </Learnable>
            <Learnable target={{ kind: 'actions', label: 'Play forwards', actions: [{ type: 'mixer', comp: p.comp.id, op: 'dir', layer: found.layer, value: { value: 1 } }] }} mapped={mapped}>
              <button class={`icon${playing && dir > 0 ? ' on' : ''}`} title="Play forwards" onClick={() => live.act([{ type: 'mixer', comp: p.comp.id, op: 'dir', layer: found.layer }], 1)}>▶</button>
            </Learnable>
            <div style={{ width: '120px' }}><Select value={tr.loop} onChange={(loop) => set((c) => void (c.transport.loop = loop))} options={[['loop', 'Loop'], ['bounce', 'Bounce'], ['once', 'Play once'], ['hold', 'Once and hold']]} /></div>
            <span class="small muted">speed</span>
            <Learnable target={{ kind: 'actions', label: 'Clip speed', actions: [{ type: 'mixer', comp: p.comp.id, op: 'speed', layer: found.layer, value: { event: true } }] }} mapped={mapped}>
              <Knob value={playing ? play.speed ?? tr.speed : tr.speed} min={0} max={4} dbl={1} size={26}
                onChange={(v) => { const s = Math.round(v * 100) / 100; set((c) => void (c.transport.speed = s), `speed:${clip.id}`); if (playing) live.act([{ type: 'mixer', comp: p.comp.id, op: 'speed', layer: found.layer }], s); }} />
            </Learnable>
          </div>
          <div class="grid2">
            <Field label="Timing"><Select value={tr.mode} onChange={(mode) => set((c) => void (c.transport.mode = mode))} options={[['time', 'Its own speed'], ['bpm', 'Locked to the tempo'], ['timecode', 'Locked to the timecode']]} /></Field>
            {tr.mode === 'bpm' ? <Field label="Length in beats"><Num value={tr.beats} min={0.25} step={1} onChange={(beats) => set((c) => void (c.transport.beats = beats))} /></Field>
              : !isMedia ? <Field label="Length (s)"><Num value={tr.duration} min={0.1} step={1} onChange={(duration) => set((c) => void (c.transport.duration = duration))} /></Field> : <span />}
            {tr.mode === 'timecode' && (
              <>
                <Field label="Starts at (timecode)" hint="The timecode at which its in point plays"><TimecodeInput value={tr.tcOffset ?? 0} onChange={(tcOffset) => set((c) => void (c.transport.tcOffset = tcOffset))} /></Field>
                <Field label="Follow"><Check value={!!tr.tcFollow} onChange={(tcFollow) => set((c) => void (c.transport.tcFollow = tcFollow))} label="Start and stop with the timecode" hint="Plays when the timecode reaches it and stops when the timecode leaves it" /></Field>
              </>
            )}
            <Field label="Trigger"><Select value={clip.trigger} onChange={(trigger) => set((c) => void (c.trigger = trigger))} options={[['normal', 'Normal'], ['piano', 'Piano (while held)'], ['toggle', 'Toggle (press again stops)']]} /></Field>
            <Field label="Start on"><Select value={clip.snap} onChange={(snap) => set((c) => void (c.snap = snap))} options={[['layer', 'Layer setting'], ['off', 'Now'], ['beat', 'Next beat'], ['bar', 'Next bar']]} /></Field>
          </div>
          <CuePoints comp={p.comp} clip={clip} layer={found.layer} playing={playing} set={set} />
        </div>
      </div>
      {gen && clip.source.type === 'generator' && (
        <div class="psec">
          <div class="phead">{gen.name}</div>
          <div class="pbody">
            {gen.params.map((pd) => (
              <ParamRow key={pd.key} id={clip.id} def={pd} doc={(clip.source as any).params?.[pd.key] ?? pd.default}
                onDoc={(v, commit) => set((c) => { if (c.source.type === 'generator') c.source.params[pd.key] = v; }, commit ? '' : `gen:${clip.id}:${pd.key}`)} />
            ))}
          </div>
        </div>
      )}
      <div class="psec">
        <div class="phead"><span class="grow">Placement</span><button class="small ghost" onClick={() => set((c) => void (c.transform = { x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0 }))}>Reset</button></div>
        <div class="pbody">
          <div class="prow"><span class="plabel">Fit</span><Select value={clip.fit} onChange={(fit) => set((c) => void (c.fit = fit))} options={[['fit', 'Fit (show all)'], ['fill', 'Fill (crop)'], ['stretch', 'Stretch'], ['native', 'Native pixels']]} /><span /></div>
          {num('opacity', 'Opacity', clip.opacity, 0, 1, 0.01, (c, v) => (c.opacity = v))}
          {num('x', 'Position X', tf.x, -p.comp.width, p.comp.width, 1, (c, v) => (c.transform.x = v))}
          {num('y', 'Position Y', tf.y, -p.comp.height, p.comp.height, 1, (c, v) => (c.transform.y = v))}
          {num('scale', 'Scale', tf.scale, 0, 5, 0.01, (c, v) => (c.transform.scale = v))}
          {num('scaleX', 'Width', tf.scaleX, -3, 3, 0.01, (c, v) => (c.transform.scaleX = v))}
          {num('scaleY', 'Height', tf.scaleY, -3, 3, 0.01, (c, v) => (c.transform.scaleY = v))}
          {num('rotation', 'Rotation', tf.rotation, -360, 360, 1, (c, v) => (c.transform.rotation = v))}
          {(isMedia || a?.kind === 'video') && num('volume', 'Volume', clip.volume, 0, 1, 0.01, (c, v) => (c.volume = v))}
          <div class="prow"><span class="plabel">Label colour</span><Color value={clip.color ?? ''} allowNone onChange={(color) => set((c) => void (c.color = color || undefined))} /><span /></div>
        </div>
      </div>
      <EffectStackEditor comp={p.comp} title="Clip" list={clip.effects} onChange={(fn, c) => set((x) => fn(x.effects), c)} />
    </div>
  );
}

/**
 * Cue points: up to eight places in the clip. A set cue jumps there (and can be mapped to a
 * controller); an empty one is set to where the clip is now. Right-click clears one.
 */
function CuePoints(p: { comp: Composition; clip: Clip; layer: string; playing: boolean; set: (fn: (c: Clip) => void, coalesce?: string) => void }) {
  const cues = p.clip.cues ?? [];
  const mapped = doc.value?.controls ?? [];
  const where = () => {
    const play = live.params[`${p.layer}.play`];
    if (!play || play.clip !== p.clip.id) return null;
    const a = p.clip.source.type === 'media' ? doc.value?.assets[p.clip.source.asset] : undefined;
    return clipTime(play, p.clip, live.clock.now(), tempoOf(p.comp, live.params), a?.duration).time;
  };
  const setCue = (i: number, v: number | null) => p.set((c) => {
    const list = [...(c.cues ?? [])];
    while (list.length <= i) list.push(null);
    list[i] = v == null ? null : Math.round(v * 1000) / 1000;
    while (list.length && list[list.length - 1] == null) list.pop();
    c.cues = list.length ? list : undefined;
  });
  return (
    <div class="row wrap cues" style={{ gap: '3px' }}>
      <span class="small muted" style={{ width: '58px' }}>Cue points</span>
      {Array.from({ length: 8 }, (_, i) => {
        const t = cues[i];
        const isSet = t != null;
        const btn = (
          <button class={`small${isSet ? ' on' : ' ghost'}`} title={isSet ? `Jump to ${t!.toFixed(2)} s (right-click: clear)` : p.playing ? 'Set to where the clip is now' : 'Play the clip, then press to set'}
            onClick={() => {
              if (isSet) live.act([{ type: 'mixer', comp: p.comp.id, op: 'cue', layer: p.layer, cue: i + 1 }], 1);
              else {
                const now = where();
                if (now != null) setCue(i, now);
              }
            }}
            onContextMenu={(e) => { e.preventDefault(); if (isSet) setCue(i, null); }}>{i + 1}</button>
        );
        return isSet ? (
          <Learnable key={i} target={{ kind: 'actions', label: `${p.clip.name}: cue ${i + 1}`, actions: [{ type: 'mixer', comp: p.comp.id, op: 'cue', layer: p.layer, cue: i + 1 }] }} mapped={mapped}>{btn}</Learnable>
        ) : <span key={i}>{btn}</span>;
      })}
    </div>
  );
}

function sourceLabel(clip: Clip): string {
  const s = clip.source;
  switch (s.type) {
    case 'media': return doc.value?.assets[s.asset]?.kind ?? 'media';
    case 'generator': return `generator`;
    case 'scene': return 'scene';
    case 'nodes': return 'node network';
    case 'camera': return 'camera';
    case 'animation': return 'animation';
    case 'sketch': return 'sketch';
    case 'hologram': return 'hologram';
    case 'sandbox': return 'physics sandbox';
    case 'tour': return 'virtual tour';
    case 'sky': return 'sky';
    case 'dome': return 'fulldome';
    case 'swf': return 'Flash SWF';
    case 'shockwave': return 'Shockwave';
    case 'composition': return 'composition';
    case 'plugin': return 'plug-in';
    case 'film': return 'film';
    case 'stream': return streamLabel(s.stream);
    case 'layer': return 'layer router';
  }
}

// ---------------------------------------------------------------- layer

export function LayerPanel(p: { comp: Composition; layer: MixLayer }) {
  const l = p.layer;
  const set = (fn: (x: MixLayer) => void, coalesce = '') => updateComp(p.comp.id, (c) => { const x = c.layers.find((y) => y.id === l.id); if (x) fn(x); }, coalesce);
  const images = Object.values(doc.value?.assets ?? {}).filter((a) => a.kind === 'image');
  return (
    <div>
      <div class="grid2">
        <Field label="Name"><Text value={l.name} onChange={(name) => set((x) => void (x.name = name))} /></Field>
        <Field label="Blend mode"><Select value={l.blend} onChange={(blend) => set((x) => void (x.blend = blend))} options={BLEND_MODES} /></Field>
        <Field label="Start opacity"><Num value={l.opacity} min={0} max={1} step={0.05} onChange={(opacity) => set((x) => void (x.opacity = opacity))} /></Field>
        <Field label="Crossfader side"><Select value={l.side} onChange={(side) => set((x) => void (x.side = side))} options={[['', 'Not on the crossfader'], ['A', 'Side A'], ['B', 'Side B']]} /></Field>
        <Field label="Transition between clips"><Select value={l.transition.type} onChange={(type) => set((x) => void (x.transition.type = type))} options={TRANSITIONS} /></Field>
        <Field label="Transition time (s)"><Num value={l.transition.duration} min={0} max={20} step={0.1} onChange={(duration) => set((x) => void (x.transition.duration = duration))} /></Field>
        <Field label="Clips start on"><Select value={l.snap} onChange={(snap) => set((x) => void (x.snap = snap))} options={[['off', 'Now'], ['beat', 'Next beat'], ['bar', 'Next bar']]} /></Field>
        <Field label="Volume"><Num value={l.volume} min={0} max={1} step={0.05} onChange={(volume) => set((x) => void (x.volume = volume))} /></Field>
        <Field label="Autopilot" hint="When a clip has played, start another one in this layer"><Select value={l.autopilot} onChange={(autopilot) => set((x) => void (x.autopilot = autopilot))} options={[['off', 'Off'], ['next', 'Next clip'], ['previous', 'Previous clip'], ['random', 'Random clip'], ['first', 'First clip']]} /></Field>
        {l.autopilot !== 'off' ? <Field label="After plays"><Num value={l.autopilotLoops} min={1} step={1} onChange={(autopilotLoops) => set((x) => void (x.autopilotLoops = autopilotLoops))} /></Field> : <span />}
        <Field label="Mask picture" hint="White shows the layer, black hides it">
          <Select value={l.mask ?? ''} onChange={(mask) => set((x) => void (x.mask = mask || undefined))} options={[['', 'None'], ...images.map((a) => [a.id, a.name] as [string, string])]} />
        </Field>
      </div>
      <EffectStackEditor comp={p.comp} title="Layer" list={l.effects} onChange={(fn, c) => set((x) => fn(x.effects), c)} />
    </div>
  );
}

export function GroupPanel(p: { comp: Composition; group: MixGroup }) {
  const g = p.group;
  const set = (fn: (x: MixGroup) => void, coalesce = '') => updateComp(p.comp.id, (c) => { const x = c.groups?.find((y) => y.id === g.id); if (x) fn(x); }, coalesce);
  const members = p.comp.layers.filter((l) => l.group === g.id);
  return (
    <div>
      <p class="small muted" style={{ marginTop: 0 }}>Its layers ({members.map((l) => l.name).join(', ') || 'none'}) are mixed together first, then come in with these settings.</p>
      <div class="grid2">
        <Field label="Name"><Text value={g.name} onChange={(name) => set((x) => void (x.name = name))} /></Field>
        <Field label="Blend mode"><Select value={g.blend} onChange={(blend) => set((x) => void (x.blend = blend))} options={BLEND_MODES} /></Field>
        <Field label="Start opacity"><Num value={g.opacity} min={0} max={1} step={0.05} onChange={(opacity) => set((x) => void (x.opacity = opacity))} /></Field>
        <Field label="Crossfader side"><Select value={g.side} onChange={(side) => set((x) => void (x.side = side))} options={[['', 'Not on the crossfader'], ['A', 'Side A'], ['B', 'Side B']]} /></Field>
      </div>
      <EffectStackEditor comp={p.comp} title="Group" list={g.effects} onChange={(fn, c) => set((x) => fn(x.effects), c)} />
    </div>
  );
}

// ---------------------------------------------------------------- composition

export function CompPanel(p: { comp: Composition }) {
  const c = p.comp;
  const set = (fn: (x: Composition) => void, coalesce = '') => updateComp(c.id, fn, coalesce);
  return (
    <div>
      <div class="grid2">
        <Field label="Name"><Text value={c.name} onChange={(name) => set((x) => void (x.name = name))} /></Field>
        <Field label="Background"><Color value={c.background} onChange={(background) => set((x) => void (x.background = background))} /></Field>
        <Field label="Width"><Num value={c.width} min={16} max={16384} step={1} onChange={(width) => set((x) => void (x.width = Math.round(width)))} /></Field>
        <Field label="Height"><Num value={c.height} min={16} max={16384} step={1} onChange={(height) => set((x) => void (x.height = Math.round(height)))} /></Field>
        <Field label="Start tempo (BPM)"><Num value={c.bpm} min={20} max={400} step={0.5} onChange={(bpm) => set((x) => void (x.bpm = bpm))} /></Field>
        <Field label="Beats in a bar"><Num value={c.beatsPerBar} min={1} max={16} step={1} onChange={(beatsPerBar) => set((x) => void (x.beatsPerBar = beatsPerBar))} /></Field>
        <Field label="Crossfader curve"><Select value={c.xfadeCurve} onChange={(xfadeCurve) => set((x) => void (x.xfadeCurve = xfadeCurve))} options={[['power', 'Smooth (no dip)'], ['linear', 'Linear']]} /></Field>
        <Field label="Volume"><Num value={c.volume} min={0} max={1} step={0.05} onChange={(volume) => set((x) => void (x.volume = volume))} /></Field>
      </div>
      <Check value={c.columnClears} onChange={(columnClears) => set((x) => void (x.columnClears = columnClears))} label="Playing a column clears layers with no clip in it" />
      <TempoSyncPanel comp={c} />
      <div class="psec">
        <div class="phead">Dashboard <span class="small muted">— eight knobs you can link to any parameter and map to a controller</span></div>
        <div class="pbody"><Dashboard comp={c} /></div>
      </div>
      <EffectStackEditor comp={c} title="Composition" list={c.effects} onChange={(fn, k) => set((x) => fn(x.effects), k)} />
    </div>
  );
}

/** Where the tempo comes from (MIDI clock, Ableton Link, sound) and MIDI clock out. */
function TempoSyncPanel(p: { comp: Composition }) {
  const c = p.comp;
  const sync = c.sync ?? { source: 'internal' as const };
  const st = useTempoStatus(true);
  const set = (fn: (s: NonNullable<Composition['sync']>) => void) => updateComp(c.id, (x) => {
    x.sync ??= { source: 'internal' };
    fn(x.sync);
  });
  const inputs: [string, string][] = [['', 'Any input'], ...((st?.inputs ?? []) as string[]).map((n) => [n, n] as [string, string])];
  if (sync.midiPort && !inputs.some((i) => i[0] === sync.midiPort)) inputs.push([sync.midiPort, `${sync.midiPort} (not connected)`]);
  const outputs: [string, string][] = [['', 'None'], ...((st?.outputs ?? []) as string[]).map((n) => [n, n] as [string, string])];
  if (sync.clockOut && !outputs.some((o) => o[0] === sync.clockOut)) outputs.push([sync.clockOut, `${sync.clockOut} (not connected)`]);
  return (
    <div class="psec">
      <div class="phead">Tempo <span class="small muted">— follow another system, or lead it</span></div>
      <div class="pbody">
        <div class="grid2">
          <Field label="Tempo from"><Select value={sync.source} onChange={(source) => set((s) => void (s.source = source))} options={[['internal', 'Own tempo (tap, type, controllers)'], ['midi', 'MIDI clock in'], ['link', 'Ableton Link'], ['audio', 'Beats in the sound input']]} /></Field>
          {sync.source === 'midi' && <Field label="MIDI clock from"><Select value={sync.midiPort ?? ''} onChange={(midiPort) => set((s) => void (s.midiPort = midiPort))} options={inputs} /></Field>}
          {sync.source === 'link' && <Field label="Beats in a phase" hint="Apps in the session line up on this many beats"><Num value={sync.quantum ?? c.beatsPerBar} min={1} max={16} step={1} onChange={(quantum) => set((s) => void (s.quantum = quantum))} /></Field>}
          {sync.source !== 'internal' && <Field label="Shift the beat (ms)" hint="Positive if the pictures come early"><Num value={sync.offsetMs ?? 0} min={-500} max={500} step={1} onChange={(offsetMs) => set((s) => void (s.offsetMs = offsetMs))} /></Field>}
          <Field label="Send MIDI clock to"><Select value={sync.clockOut ?? ''} onChange={(clockOut) => set((s) => void (s.clockOut = clockOut))} options={outputs} /></Field>
        </div>
        <p class="small muted">
          {sync.source === 'midi' && 'Twenty-four pulses a beat from a drum machine, DAW or DJ mixer; Start makes the next beat the first of a bar. '}
          {sync.source === 'link' && 'Ableton Link shares tempo and beat with Live, Traktor, Rekordbox, Bitwig and many apps on the same network. A tap or typed tempo here changes it for everyone. '}
          {sync.source === 'audio' && 'The exhibit’s main window (Studio, when no Runner plays) listens to the sound input and follows the beat it hears; it waits until the beat is clear. '}
          The main computer of an installation follows the tempo source; the others follow it.
        </p>
      </div>
    </div>
  );
}

export function Dashboard(p: { comp: Composition; compact?: boolean }) {
  const c = p.comp;
  const [edit, setEdit] = useState(-1);
  const mapped = doc.value?.controls ?? [];
  return (
    <div>
      <div class="dash">
        {c.dashboard.map((k, i) => {
          const path = `${c.id}.dash${i}`;
          const v = Number(live.params[path] ?? k.value ?? 0);
          return (
            <div key={i} class="dk">
              <Learnable target={{ kind: 'param', param: path, min: 0, max: 1, label: k.name }} mapped={mapped}>
                <Knob value={v} onChange={(x) => live.setParams({ [path]: Math.round(x * 1000) / 1000 })} size={32} />
              </Learnable>
              {p.compact ? <span class="small muted" style={{ fontSize: '9px' }}>{k.name}</span>
                : <input type="text" value={k.name} onChange={(e) => updateComp(c.id, (x) => void (x.dashboard[i].name = e.currentTarget.value))} onFocus={() => setEdit(i)} />}
            </div>
          );
        })}
      </div>
      {!p.compact && edit >= 0 && c.dashboard[edit] && <KnobLinks comp={c} index={edit} />}
    </div>
  );
}

function KnobLinks(p: { comp: Composition; index: number }) {
  const k = p.comp.dashboard[p.index];
  const [path, setPath] = useState('');
  return (
    <div class="col" style={{ gap: '4px', marginTop: '8px' }}>
      <span class="small muted">“{k.name}” moves these parameters (copy a parameter's address by right-clicking its name):</span>
      {k.links.map((l, j) => (
        <div key={j} class="row" style={{ gap: '4px' }}>
          <code class="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.param}</code>
          <input type="number" value={l.min} style={{ width: '60px' }} onChange={(e) => updateComp(p.comp.id, (x) => void (x.dashboard[p.index].links[j].min = parseFloat(e.currentTarget.value) || 0))} />
          <input type="number" value={l.max} style={{ width: '60px' }} onChange={(e) => updateComp(p.comp.id, (x) => void (x.dashboard[p.index].links[j].max = parseFloat(e.currentTarget.value) || 0))} />
          <button class="icon ghost danger" onClick={() => updateComp(p.comp.id, (x) => void x.dashboard[p.index].links.splice(j, 1))}>✕</button>
        </div>
      ))}
      <div class="row" style={{ gap: '4px' }}>
        <input type="text" value={path} placeholder="<id>.<parameter>" onInput={(e) => setPath(e.currentTarget.value.trim())} />
        <button disabled={!/^[^.]+\.[^.]+/.test(path)} onClick={() => { updateComp(p.comp.id, (x) => void x.dashboard[p.index].links.push({ param: path, min: 0, max: 1 })); setPath(''); }}>Link</button>
      </div>
    </div>
  );
}

export { ParamControl };
