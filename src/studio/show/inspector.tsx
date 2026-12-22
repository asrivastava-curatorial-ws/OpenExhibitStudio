// The show inspector: specs of the selected media cue (media, timing, fades, placement, blend, tweens and keys), of a
// control cue or marker, of a display, or of the timeline itself (stage, auxiliary, how it starts).

import type { Action, CueBlend, CueTweenProp, Ease, LayerType, MediaCue, Trigger } from '../../shared/model';
import { LAYER } from '../../shared/defs';
import { Field, Num, Select, Check, Text, Range, Section, Empty, confirmBox } from '../../ui/kit';
import { AssetPicker, FieldInput, fieldVisible } from '../inspector';
import { ActionList } from '../actions';
import { doc, update, workspace } from '../state';
import { cueValue, naturalSize } from '../../engine/show/show';
import {
  current, findCue, changeCue, changeTl, inspect, selKey, playhead, setAtPlayhead, addTween, TWEEN_PROPS, TWEEN_LABEL, controlKind,
  controlActions, CONTROL_LABEL, type ControlKind, stageOf, timelines, tlId,
} from './state';
import { deleteCues, duplicateCues, splitCue } from './timeline';
import { displaysOf } from './stage';

const EASES: [Ease, string][] = [['smooth', 'Smooth'], ['linear', 'Linear'], ['in', 'Ease in'], ['out', 'Ease out'], ['step', 'Hold (jump)']];
const BLENDS: [CueBlend, string][] = [['normal', 'Normal'], ['add', 'Add (lighten)'], ['screen', 'Screen'], ['multiply', 'Multiply (darken)']];

export function ShowInspector() {
  const tl = current.value;
  const i = inspect.value;
  void doc.value;
  if (!tl) return <div class="sh-side"><Empty>No timeline.</Empty></div>;
  if (i?.kind === 'cue') {
    const f = findCue(tl, i.id);
    if (f) return <div class="sh-side"><CuePanel cue={f.cue} /></div>;
  }
  if (i?.kind === 'control') {
    const c = tl.cues.find((x) => x.id === i.id);
    if (c) return <div class="sh-side"><ControlPanel id={c.id} /></div>;
  }
  if (i?.kind === 'marker' && tl.markers[Number(i.id)]) return <div class="sh-side"><MarkerPanel i={Number(i.id)} /></div>;
  if (i?.kind === 'display') return <div class="sh-side"><DisplayPanel id={i.id} /></div>;
  return <div class="sh-side"><TimelinePanel /></div>;
}

function CuePanel(p: { cue: MediaCue }) {
  const c = p.cue;
  const d = doc.value!;
  const rel = Math.max(0, Math.min(c.duration, playhead.value - c.start));
  const set = (fn: (c: MediaCue) => void, key = '') => changeCue(c.id, fn, key || `sh-cue-${c.id}`);
  const asset = c.source.kind === 'asset' ? d.assets[c.source.asset] : undefined;
  const stage = d.screens.find((s) => s.id === stageOf(current.value, d)) ?? d.screens[0];
  const W = stage?.width ?? 1920, H = stage?.height ?? 1080;
  const tweened = new Set(c.tweens.map((w) => w.prop));
  const prop = (pr: CueTweenProp, label: string, min: number, max: number, step: number) => (
    <Field label={`${label}${tweened.has(pr) ? ' ◆' : ''}`} hint={tweened.has(pr) ? 'Has a tween: this sets its key at the playhead' : undefined}>
      <Num value={Math.round(cueValue(c, pr, rel) * 1000) / 1000} min={min} max={max} step={step} onChange={(v) => set((x) => setAtPlayhead(x, pr, v))} />
    </Field>
  );
  const k = selKey.value?.cue === c.id ? selKey.value : null;
  const tw = k ? c.tweens.find((w) => w.prop === k.prop) : undefined;
  const key = k && tw ? tw.keys[k.i] : undefined;
  return (
    <>
      <div class="sh-head"><b>Media cue</b><span class="grow" /><button class="small" onClick={() => duplicateCues([c.id])}>Duplicate</button><button class="small" onClick={() => splitCue(c.id)}>Split</button><button class="small danger" onClick={() => deleteCues([c.id])}>Delete</button></div>
      <Field label="Name"><Text value={c.name} onChange={(v) => set((x) => void (x.name = v))} /></Field>
      {c.source.kind === 'asset' ? (
        <Field label="Media"><AssetPicker value={c.source.asset} onChange={(v) => set((x) => void (x.source = { kind: 'asset', asset: v }))} /></Field>
      ) : (
        <LayerSource cue={c} />
      )}
      <Section title="Timing" open>
        <div class="sh-2">
          <Field label="Starts at (s)"><Num value={c.start} min={0} step={0.1} onChange={(v) => set((x) => void (x.start = Math.max(0, v)))} /></Field>
          <Field label="Length (s)"><Num value={c.duration} min={0.1} step={0.1} onChange={(v) => set((x) => void (x.duration = Math.max(0.1, v)))} /></Field>
          {c.source.kind === 'asset' && asset?.kind !== 'image' && <Field label="From (s into it)"><Num value={c.inPoint} min={0} step={0.1} onChange={(v) => set((x) => void (x.inPoint = Math.max(0, v)))} /></Field>}
          {c.source.kind === 'asset' && asset?.kind !== 'image' && <Field label="Speed"><Num value={c.rate} min={0.1} max={4} step={0.05} onChange={(v) => set((x) => void (x.rate = v))} /></Field>}
          <Field label="Fade in (s)"><Num value={c.fadeIn} min={0} step={0.1} onChange={(v) => set((x) => void (x.fadeIn = Math.max(0, v)))} /></Field>
          <Field label="Fade out (s)"><Num value={c.fadeOut} min={0} step={0.1} onChange={(v) => set((x) => void (x.fadeOut = Math.max(0, v)))} /></Field>
        </div>
        {c.source.kind === 'asset' && asset?.kind !== 'image' && <Check value={c.loop} onChange={(v) => set((x) => void (x.loop = v))} label="Loops while the cue lasts (else holds its last frame)" />}
        {asset?.duration && c.source.kind === 'asset' && <div class="row"><button class="small" onClick={() => set((x) => void (x.duration = Math.round(((asset.duration! - x.inPoint) / (x.rate || 1)) * 100) / 100))}>Length of the media ({asset.duration.toFixed(1)} s)</button></div>}
      </Section>
      {asset?.kind !== 'audio' && (
        <Section title="On the stage" open>
          <div class="sh-2">
            {prop('x', 'Centre x', -100000, 100000, 1)}
            {prop('y', 'Centre y', -100000, 100000, 1)}
            <Field label="Width"><Num value={c.w} min={1} step={1} onChange={(v) => set((x) => void (x.w = Math.max(1, v)))} /></Field>
            <Field label="Height"><Num value={c.h} min={1} step={1} onChange={(v) => set((x) => void (x.h = Math.max(1, v)))} /></Field>
            {prop('scale', 'Scale', 0, 50, 0.01)}
            {prop('rotation', 'Rotation (°)', -3600, 3600, 1)}
          </div>
          <div class="row wrap">
            <button class="small" onClick={() => set((x) => { const [w, h] = naturalSize(asset, W, H); x.w = w; x.h = h; x.scale = 1; })}>Own size</button>
            <button class="small" onClick={() => set((x) => { const k = Math.min(W / x.w, H / x.h); x.w = Math.round(x.w * k); x.h = Math.round(x.h * k); x.x = W / 2; x.y = H / 2; x.scale = 1; })}>Fit the stage</button>
            <button class="small" onClick={() => set((x) => { x.w = W; x.h = H; x.x = W / 2; x.y = H / 2; x.scale = 1; })}>Fill the stage</button>
            <button class="small" onClick={() => set((x) => { setAtPlayhead(x, 'x', W / 2); setAtPlayhead(x, 'y', H / 2); })}>Centre</button>
          </div>
          <Field label={`Opacity${tweened.has('opacity') ? ' ◆' : ''}`}><Range value={cueValue(c, 'opacity', rel)} min={0} max={1} step={0.01} showValue onChange={(v) => set((x) => setAtPlayhead(x, 'opacity', v))} /></Field>
          <Field label="Blend"><Select value={c.blend ?? 'normal'} onChange={(v) => set((x) => void (x.blend = v))} options={BLENDS} /></Field>
          <div class="sh-2">
            {(['cropL', 'cropT', 'cropR', 'cropB'] as CueTweenProp[]).map((pr) => (
              <Field key={pr} label={`${TWEEN_LABEL[pr]} %${tweened.has(pr) ? ' ◆' : ''}`}>
                <Num value={Math.round(cueValue(c, pr, rel) * 1000) / 10} min={0} max={98} step={1} onChange={(v) => set((x) => {
                  // A crop without a tween is one key (it stays).
                  if (!x.tweens.some((w) => w.prop === pr)) x.tweens.push({ prop: pr, keys: [{ at: 0, value: v / 100, ease: 'smooth' }] });
                  else setAtPlayhead(x, pr, v / 100);
                })} />
              </Field>
            ))}
          </div>
        </Section>
      )}
      {(asset?.kind === 'video' || asset?.kind === 'audio') && (
        <Section title="Sound" open>
          <Field label={`Volume${tweened.has('volume') ? ' ◆' : ''}`}><Range value={cueValue(c, 'volume', rel)} min={0} max={1} step={0.01} showValue onChange={(v) => set((x) => setAtPlayhead(x, 'volume', v))} /></Field>
        </Section>
      )}
      <Section title="Tweens" open>
        {!c.tweens.length && <p class="small muted">A tween changes a property over the cue: add one, then set its keys at the playhead (here or on the stage) or double-click its row in the timeline.</p>}
        {c.tweens.map((w) => (
          <div key={w.prop} class="sh-twitem">
            <span class="grow">◆ {TWEEN_LABEL[w.prop]}</span><span class="small muted">{w.keys.length} keys</span>
            <button class="icon ghost danger" title="Remove the tween" onClick={() => set((x) => void (x.tweens = x.tweens.filter((y) => y.prop !== w.prop)))}>✕</button>
          </div>
        ))}
        <Select value={'' as any} onChange={(v) => v && addTween(c.id, v as CueTweenProp)} options={[['', '＋ Tween…'], ...TWEEN_PROPS.filter(([pr]) => !tweened.has(pr)).map(([pr, l]) => [pr, l] as [string, string])] as any} />
        {key && tw && k && (
          <div class="sh-keyed">
            <b class="small">Key {k.i + 1} of {TWEEN_LABEL[tw.prop]}</b>
            <div class="sh-2">
              <Field label="At (s into the cue)"><Num value={key.at} min={0} max={c.duration} step={0.05} onChange={(v) => set((x) => { const t = x.tweens.find((y) => y.prop === k.prop); if (t?.keys[k.i]) { t.keys[k.i].at = Math.max(0, Math.min(x.duration, v)); } })} /></Field>
              <Field label="Value"><Num value={key.value} step={0.01} onChange={(v) => set((x) => { const t = x.tweens.find((y) => y.prop === k.prop); if (t?.keys[k.i]) t.keys[k.i].value = v; })} /></Field>
            </div>
            <Field label="Getting here"><Select value={key.ease} onChange={(v) => set((x) => { const t = x.tweens.find((y) => y.prop === k.prop); if (t?.keys[k.i]) t.keys[k.i].ease = v; })} options={EASES} /></Field>
            <button class="small danger" onClick={() => { set((x) => { const t = x.tweens.find((y) => y.prop === k.prop); if (t && t.keys.length > 1) t.keys.splice(k.i, 1); }); selKey.value = null; }}>Delete the key</button>
          </div>
        )}
      </Section>
    </>
  );
}

function LayerSource(p: { cue: MediaCue }) {
  const c = p.cue;
  if (c.source.kind !== 'layer') return null;
  const src = c.source;
  const def = LAYER[src.type];
  return (
    <Section title={def?.label ?? src.type} open>
      {(def?.fields ?? []).filter((f) => fieldVisible(f, src.props)).map((f) => (
        <Field key={f.key} label={f.label} hint={f.help}>
          <FieldInput f={f} value={src.props[f.key]} layerType={src.type as LayerType} onChange={(v) => changeCue(c.id, (x) => { if (x.source.kind === 'layer') x.source.props[f.key] = v; }, `sh-src-${c.id}-${f.key}`)} />
        </Field>
      ))}
    </Section>
  );
}

function ControlPanel(p: { id: string }) {
  const tl = current.value!;
  const c = tl.cues.find((x) => x.id === p.id)!;
  const kind = controlKind(c, tl);
  const a = c.actions[0] as any;
  const setCue = (fn: (x: typeof c) => void) => changeTl((t) => { const x = t.cues.find((y) => y.id === p.id); if (x) fn(x); }, `sh-ctl-${p.id}`);
  const others = timelines.value.filter((t) => t.id !== tl.id);
  return (
    <>
      <div class="sh-head"><b>Control cue</b><span class="grow" /><button class="small danger" onClick={() => { changeTl((t) => void (t.cues = t.cues.filter((x) => x.id !== p.id))); inspect.value = null; }}>Delete</button></div>
      <Field label="Does"><Select value={kind} onChange={(v: ControlKind) => setCue((x) => void (x.actions = v === 'actions' ? x.actions : controlActions(v, tl, others[0]?.id ?? '', x.at)))} options={(Object.keys(CONTROL_LABEL) as ControlKind[]).map((k) => [k, CONTROL_LABEL[k]])} /></Field>
      <div class="sh-2">
        <Field label="At (s)"><Num value={c.at} min={0} step={0.1} onChange={(v) => setCue((x) => void (x.at = Math.max(0, v)))} /></Field>
        <Field label="Name"><Text value={c.label ?? ''} onChange={(v) => setCue((x) => void (x.label = v))} /></Field>
      </div>
      {kind === 'pause' && <p class="small muted">The timeline stops here; Play (or a rule, a button, a key) goes on from here.</p>}
      {kind === 'jump' && (
        <>
          <Field label="To (s)"><Num value={a.at ?? 0} min={0} step={0.1} onChange={(v) => setCue((x) => void ((x.actions[0] as any).at = Math.max(0, v)))} /></Field>
          {tl.markers.length > 0 && <Field label="Or to a marker"><Select value={'' as any} onChange={(v) => v !== '' && setCue((x) => void ((x.actions[0] as any).at = tl.markers[Number(v)].at))} options={[['', '—'], ...tl.markers.map((m, i) => [String(i), `${m.name} (${m.at.toFixed(1)} s)`] as [string, string])] as any} /></Field>}
          <p class="small muted">Going back makes a loop of part of the show (put a pause or another jump to get out of it).</p>
        </>
      )}
      {(kind === 'start' || kind === 'stop') && (
        <Field label="Timeline"><Select value={a.timeline ?? ''} onChange={(v) => setCue((x) => void ((x.actions[0] as any).timeline = v))} options={others.length ? others.map((t) => [t.id, `${t.name}${t.aux ? ' (aux)' : ''}`] as [string, string]) : [['', 'make another timeline first']]} /></Field>
      )}
      {kind === 'actions' && <ActionList actions={c.actions as Action[]} onChange={(v) => setCue((x) => void (x.actions = v))} />}
    </>
  );
}

function MarkerPanel(p: { i: number }) {
  const tl = current.value!;
  const m = tl.markers[p.i];
  const set = (fn: (x: typeof m) => void) => changeTl((t) => { if (t.markers[p.i]) fn(t.markers[p.i]); }, `sh-mk-${p.i}`);
  return (
    <>
      <div class="sh-head"><b>Marker</b><span class="grow" /><button class="small danger" onClick={() => { changeTl((t) => void t.markers.splice(p.i, 1)); inspect.value = null; }}>Delete</button></div>
      <Field label="Name" hint="Rules can start things when the timeline reaches it (When: timeline marker)."><Text value={m.name} onChange={(v) => set((x) => void (x.name = v))} /></Field>
      <Field label="At (s)"><Num value={m.at} min={0} step={0.1} onChange={(v) => set((x) => void (x.at = Math.max(0, v)))} /></Field>
    </>
  );
}

function DisplayPanel(p: { id: string }) {
  const d = doc.value!;
  const o = d.installation.outputs.find((x) => x.id === p.id);
  const tl = current.value;
  const sid = stageOf(tl, d);
  const screen = d.screens.find((s) => s.id === sid);
  if (!o || o.source.type !== 'screen' || !screen) return <Empty>No display.</Empty>;
  const v = o.source.view;
  const W = screen.width, H = screen.height;
  const setView = (i: number, px: number) => update((dd) => {
    const q = dd.installation.outputs.find((x) => x.id === p.id);
    if (q?.source.type !== 'screen') return;
    const nv = [...q.source.view] as typeof v;
    nv[i] = Math.round((px / (i % 2 ? H : W)) * 10000) / 10000;
    q.source.view = nv;
  }, `sh-dview-${p.id}`);
  return (
    <>
      <div class="sh-head"><b>Display</b></div>
      <Field label="Name"><Text value={o.name} onChange={(n) => update((dd) => void (dd.installation.outputs.find((x) => x.id === p.id)!.name = n))} /></Field>
      <Field label="Computer"><Select value={o.node} onChange={(n) => update((dd) => void (dd.installation.outputs.find((x) => x.id === p.id)!.node = n))} options={d.installation.nodes.map((n) => [n.id, n.name] as [string, string])} /></Field>
      <p class="small muted">Its part of the stage (pixels): it shows this area, at its own {o.resolution[0]}×{o.resolution[1]}.</p>
      <div class="sh-2">
        <Field label="Left"><Num value={Math.round(v[0] * W)} step={1} onChange={(x) => setView(0, x)} /></Field>
        <Field label="Top"><Num value={Math.round(v[1] * H)} step={1} onChange={(x) => setView(1, x)} /></Field>
        <Field label="Width"><Num value={Math.round(v[2] * W)} min={8} step={1} onChange={(x) => setView(2, x)} /></Field>
        <Field label="Height"><Num value={Math.round(v[3] * H)} min={8} step={1} onChange={(x) => setView(3, x)} /></Field>
      </div>
      <p class="small muted">Where displays overlap (amber), set edge blending in Mapping. Warps, masks and colour are there too.</p>
      <button onClick={() => (workspace.value = 'mapping')}>Open Mapping</button>
      <p class="small muted">{displaysOf(d, sid).length} displays show this stage.</p>
    </>
  );
}

const TRIGGERS: [string, string][] = [['', 'Only when told (play actions, cues)'], ['key', 'A key is pressed'], ['event', 'An exhibit event'], ['variable', 'A variable changes'], ['input', 'A sensor or input channel'], ['timer', 'Seconds after the exhibit starts'], ['visit', 'A new visit starts'], ['timecode', 'Timecode reaches a time']];

function TimelinePanel() {
  const d = doc.value!;
  const tl = current.value!;
  const set = (fn: (t: typeof tl) => void) => changeTl(fn, `sh-tl-${tl.id}`);
  const st = (tl.start ?? null) as any;
  const setStart = (t: Trigger | null) => set((x) => void (x.start = t));
  return (
    <>
      <div class="sh-head"><b>Timeline</b><span class="grow" />
        <button class="small danger" onClick={async () => {
          if (!(await confirmBox(`Delete ${tl.name}?`, 'Its cues go with it.', 'Delete', true))) return;
          update((x) => void (x.timelines = x.timelines.filter((y) => y.id !== tl.id)));
          tlId.value = '';
        }}>Delete</button>
      </div>
      <Field label="Name"><Text value={tl.name} onChange={(v) => set((x) => void (x.name = v))} /></Field>
      <div class="sh-2">
        <Field label="Length (s)"><Num value={tl.duration} min={0.5} step={1} onChange={(v) => set((x) => void (x.duration = Math.max(0.5, v)))} /></Field>
        <Field label="Stage"><Select value={stageOf(tl, d)} onChange={(v) => set((x) => void (x.stage = v))} options={d.screens.map((s) => [s.id, `${s.name} (${s.width}×${s.height})`] as [string, string])} /></Field>
      </div>
      <Check value={tl.loop} onChange={(v) => set((x) => void (x.loop = v))} label="Loops (starts again at the end)" />
      <Check value={!!tl.aux} onChange={(v) => set((x) => void (x.aux = v))} label="Auxiliary (started by a trigger or another timeline)" />
      <Check value={d.settings.autoplay === tl.id} onChange={(v) => update((x) => void (x.settings.autoplay = v ? tl.id : ''))} label="Starts with the exhibit (and after each visit)" />
      <Field label="Also starts when"><Select value={st?.type ?? ''} onChange={(v) => setStart(!v ? null : v === 'key' ? { type: 'key', key: ' ' } : v === 'event' ? { type: 'event', name: 'show' } : v === 'variable' ? { type: 'variable', name: '' } : v === 'input' ? { type: 'input', channel: '' } : v === 'timer' ? { type: 'timer', seconds: 10, repeat: false } : v === 'timecode' ? { type: 'timecode', at: 0 } : { type: 'visit' })} options={TRIGGERS} /></Field>
      {st?.type === 'key' && <Field label="Key"><Text value={st.key} onChange={(v) => setStart({ type: 'key', key: v.length === 1 ? v.toLowerCase() : v })} placeholder="a, 1, Enter, F1 …" /></Field>}
      {st?.type === 'event' && <Field label="Event name"><Text value={st.name} onChange={(v) => setStart({ type: 'event', name: v })} /></Field>}
      {st?.type === 'variable' && <Field label="Variable"><Text value={st.name} onChange={(v) => setStart({ type: 'variable', name: v })} /></Field>}
      {st?.type === 'input' && <Field label="Channel"><Text value={st.channel} onChange={(v) => setStart({ type: 'input', channel: v })} /></Field>}
      {st?.type === 'timer' && <Field label="Seconds"><Num value={st.seconds} min={0} step={1} onChange={(v) => setStart({ type: 'timer', seconds: v, repeat: false })} /></Field>}
      {st?.type === 'timecode' && <Field label="At (s of timecode)"><Num value={st.at} min={0} step={1} onChange={(v) => setStart({ type: 'timecode', at: v })} /></Field>}
      <p class="small muted">Its media cues show over the stage’s scene while it plays or is paused; stopped, it shows nothing. Every computer plays it in step on the show clock.</p>
    </>
  );
}

