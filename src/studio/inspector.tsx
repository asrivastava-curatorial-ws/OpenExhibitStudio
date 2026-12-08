// The inspector: properties of the selected layer (fields generated from shared/defs.ts) or of the
// scene, and "When pressed" actions for pressable layers.

import { useEffect, useState } from 'preact/hooks';
import type { Layer, Scene, TransitionType } from '../shared/model';
import { LAYER, type FieldDef } from '../shared/defs';
import { doc, update, allVariables, allChannels, assetsOf } from './state';
import { Field, Num, Range, Select, Check, Color, Text, Section } from '../ui/kit';
import { ActionList, I18nInput, Suggest } from './actions';
import { importDialog } from './media-import';
import { listCameras } from '../engine/layers/media';
import { fontFamily } from '../engine/assets';

export function patchLayer(id: string, patch: Partial<Layer> | ((l: Layer) => void), coalesce = '') {
  update((d) => {
    for (const s of d.scenes) {
      const l = s.layers.find((x) => x.id === id);
      if (!l) continue;
      if (typeof patch === 'function') patch(l);
      else Object.assign(l, patch);
    }
  }, coalesce || `layer-${id}-${typeof patch === 'function' ? 'f' : Object.keys(patch).join(',')}`);
}

export function patchProps(id: string, key: string, value: unknown) {
  patchLayer(id, (l) => (l.props[key] = value), `prop-${id}-${key}`);
}

function visible(f: FieldDef, props: Record<string, any>): boolean {
  if (!f.when) return true;
  const [k, vals] = f.when;
  return vals.includes(props[k]);
}

export function AssetPicker(p: { value: string; kind?: string; onChange: (v: string) => void }) {
  const list = assetsOf(p.kind === 'web' ? 'web' : p.kind);
  return (
    <div class="row">
      <div class="grow"><Select value={p.value || ''} onChange={p.onChange} options={[['', '— none —'], ...list.map((a) => [a.id, a.name] as [string, string])]} /></div>
      <button class="icon" title="Add a file" onClick={async () => {
        const added = await importDialog(p.kind === 'web');
        const pick = added.find((a) => !p.kind || a.kind === p.kind) ?? added[0];
        if (pick) p.onChange(pick.id);
      }}>+</button>
    </div>
  );
}

function CameraPicker(p: { value: string; onChange: (v: string) => void }) {
  const [cams, setCams] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    listCameras().then(setCams);
  }, []);
  return <Select value={p.value || ''} onChange={p.onChange} options={[['', 'Default camera'], ...cams.map((c) => [c.label, c.label] as [string, string])]} />;
}

function JsonInput(p: { value: unknown; onChange: (v: unknown) => void }) {
  const [t, setT] = useState(JSON.stringify(p.value ?? null));
  const [bad, setBad] = useState(false);
  useEffect(() => setT(JSON.stringify(p.value ?? null)), [JSON.stringify(p.value)]);
  return (
    <textarea rows={2} style={{ fontFamily: 'var(--mono)', borderColor: bad ? 'var(--red)' : undefined }} value={t} onInput={(e) => setT(e.currentTarget.value)}
      onBlur={() => { try { p.onChange(JSON.parse(t)); setBad(false); } catch { setBad(true); } }} />
  );
}

export function FieldInput(p: { f: FieldDef; value: any; onChange: (v: any) => void; layerType?: string }) {
  const { f, value } = p;
  switch (f.kind) {
    case 'text': return <Text value={value ?? ''} onChange={p.onChange} />;
    case 'longtext': return <Text value={value ?? ''} onChange={p.onChange} multiline />;
    case 'i18n': return <I18nInput value={value} onChange={p.onChange} multiline={p.layerType === 'text'} />;
    case 'number': return <Num value={value ?? 0} onChange={p.onChange} min={f.min} max={f.max} step={f.step} />;
    case 'range': return <Range value={value ?? 0} onChange={p.onChange} min={f.min ?? 0} max={f.max ?? 1} step={f.step} />;
    case 'color': return <Color value={value ?? ''} onChange={p.onChange} allowNone />;
    case 'bool': return <Check value={!!value} onChange={p.onChange} label="" />;
    case 'select': {
      const opts = f.key === 'plugin' ? (doc.value?.plugins ?? []).filter((x) => x.kind === 'layer').map((x) => [x.id, x.name] as [string, string]) : f.options ?? [];
      return <Select value={String(value ?? '')} onChange={p.onChange} options={opts.length ? opts : [['', '—']]} />;
    }
    case 'font': {
      const own = assetsOf('font').map((a) => [fontFamily(a), fontFamily(a)] as [string, string]);
      return <Select value={value ?? 'Noto Sans'} onChange={p.onChange} options={[...(f.options ?? []), ...own]} />;
    }
    case 'asset': return <AssetPicker value={value} kind={f.assetKind} onChange={p.onChange} />;
    case 'var': return <Suggest value={value ?? ''} onChange={p.onChange} options={allVariables()} placeholder="variable name" />;
    case 'channel': return <Suggest value={value ?? ''} onChange={p.onChange} options={allChannels()} placeholder="channel" />;
    case 'timeline': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— none —'], ...(doc.value?.timelines ?? []).map((t) => [t.id, t.name] as [string, string])]} />;
    case 'deck': return <Select value={value ?? ''} onChange={p.onChange} options={(doc.value?.audience.decks ?? []).map((d) => [d.id, d.title] as [string, string])} />;
    case 'camera': return <CameraPicker value={value} onChange={p.onChange} />;
    default: return <JsonInput value={value} onChange={p.onChange} />;
  }
}

export function LayerInspector(p: { layer: Layer }) {
  const l = p.layer;
  const def = LAYER[l.type];
  const set = (patch: Partial<Layer>) => patchLayer(l.id, patch);
  return (
    <div>
      <div class="row" style={{ marginBottom: '8px' }}>
        <span class="pill blue">{def?.icon} {def?.label}</span>
        <div class="grow"><Text value={l.name} onChange={(name) => set({ name })} /></div>
      </div>
      {def?.help && <p class="hint">{def.help}</p>}
      <Section title="Position">
        <div class="grid2">
          <Field label="x"><Num value={l.x} step={1} onChange={(x) => set({ x })} /></Field>
          <Field label="y"><Num value={l.y} step={1} onChange={(y) => set({ y })} /></Field>
          <Field label="width"><Num value={l.w} step={1} min={1} onChange={(w) => set({ w })} /></Field>
          <Field label="height"><Num value={l.h} step={1} min={1} onChange={(h) => set({ h })} /></Field>
          <Field label="rotation °"><Num value={l.rotation} step={1} onChange={(rotation) => set({ rotation })} /></Field>
          <Field label="opacity"><Range value={l.opacity} min={0} max={1} onChange={(opacity) => set({ opacity })} /></Field>
        </div>
        <div class="row">
          <Check value={l.visible} onChange={(visible) => set({ visible })} label="Visible at start" />
          <Check value={l.locked} onChange={(locked) => set({ locked })} label="Locked" />
        </div>
      </Section>
      {def && (
        <Section title={def.label}>
          {def.fields.filter((f) => visible(f, l.props)).map((f) => (
            <Field key={f.key} label={f.label} hint={f.help}>
              <FieldInput f={f} value={l.props[f.key]} onChange={(v) => patchProps(l.id, f.key, v)} layerType={l.type} />
            </Field>
          ))}
        </Section>
      )}
      {def?.pressable && (
        <Section title="When pressed">
          <ActionList actions={l.actions ?? []} onChange={(actions) => set({ actions })} empty="Nothing happens when visitors press it. Add an action, e.g. Go to scene." />
        </Section>
      )}
      <p class="hint">Layer id <code>{l.id}</code></p>
    </div>
  );
}

const TRANSITIONS: [TransitionType, string][] = [['cut', 'Cut'], ['fade', 'Fade'], ['slide-left', 'Slide left'], ['slide-right', 'Slide right'], ['slide-up', 'Slide up'], ['slide-down', 'Slide down'], ['zoom', 'Zoom'], ['page-turn', 'Page turn']];

export function SceneInspector(p: { scene: Scene }) {
  const s = p.scene;
  const set = (patch: Partial<Scene>) => update((d) => Object.assign(d.scenes.find((x) => x.id === s.id)!, patch), `scene-${s.id}-${Object.keys(patch).join()}`);
  const screens = (doc.value?.screens ?? []).filter((x) => x.start === s.id);
  return (
    <div>
      <h3>Scene</h3>
      <Field label="Name"><Text value={s.name} onChange={(name) => set({ name })} /></Field>
      <div class="grid2">
        <Field label="Width"><Num value={s.width} min={16} step={1} onChange={(width) => set({ width })} /></Field>
        <Field label="Height"><Num value={s.height} min={16} step={1} onChange={(height) => set({ height })} /></Field>
      </div>
      <Field label="Background"><Color value={s.background} onChange={(background) => set({ background })} /></Field>
      <div class="grid2">
        <Field label="Opens with"><Select value={s.transition?.type ?? 'cut'} onChange={(type) => set({ transition: { ...s.transition, type } })} options={TRANSITIONS} /></Field>
        <Field label="Seconds"><Num value={s.transition?.duration ?? 0.4} min={0} step={0.1} onChange={(duration) => set({ transition: { ...s.transition, duration } })} /></Field>
      </div>
      <Field label="Notes"><Text value={s.notes ?? ''} onChange={(notes) => set({ notes })} multiline /></Field>
      {screens.length > 0 && <p class="hint">★ First scene of {screens.map((x) => x.name).join(', ')}.</p>}
      <p class="hint">Select a layer to edit it. Drag files from your computer onto the scene to add pictures, videos, sounds and 3D models.</p>
    </div>
  );
}
