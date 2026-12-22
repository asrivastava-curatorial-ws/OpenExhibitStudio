// The inspector: properties of the selected layer (fields generated from shared/defs.ts) or of the
// scene, and "When pressed" actions for pressable layers.

import { useEffect, useState } from 'preact/hooks';
import type { Layer, Scene, TransitionType } from '../shared/model';
import { LAYER, type FieldDef } from '../shared/defs';
import { doc, update, allVariables, allChannels, assetsOf } from './state';
import { Field, Num, Range, Select, Check, Color, Text, Section, Modal } from '../ui/kit';
import { api, assetUrl } from '../shared/api';
import { STREAM_KINDS, streamLabel, type VideoSourceInfo } from '../engine/live/streams';
import { ActionList, I18nInput, Suggest } from './actions';
import { SimSourceInput, SimSceneInput } from './sims';
import { importDialog } from './media-import';
import { listCameras } from '../engine/layers/media';
import { fontFamily } from '../engine/assets';
import { pluginHost } from '../engine/plugins';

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

export function FieldInput(p: { f: FieldDef; value: any; onChange: (v: any) => void; layerType?: string; props?: Record<string, any> }) {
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
      const opts = f.key === 'plugin' && p.layerType === 'plugin'
        ? [...(doc.value?.plugins ?? []).filter((x) => x.kind === 'layer').map((x) => [x.id, x.name] as [string, string]), ...[...pluginHost.layers.entries()].map(([k, x]) => [`pkg:${k}`, `${x.def.label} · ${x.plugin}`] as [string, string])]
        : f.options ?? [];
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
    case 'composition': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.compositions ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'network': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.networks ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'device': {
      const list = (doc.value?.devices ?? []).filter((d) => d.transport === 'expeyes');
      return <Select value={value ?? ''} onChange={p.onChange} options={[['', list.length ? '— choose —' : 'add an ExpEYES in Hardware first'], ...list.map((d) => [d.id, d.name] as [string, string])]} />;
    }
    case 'animation': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.animations ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'sketch': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.sketches ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'station': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.passport?.stations ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'ar': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.arExperiences ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'story': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.stories ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'design': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.designs ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'floorplan': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.planner ?? []).filter((c) => c.kind === 'plan').map((c) => [c.id, c.name] as [string, string])]} />;
    case 'film': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.films ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'filmtimeline': {
      const film = (doc.value?.films ?? []).find((x) => x.id === p.props?.film);
      return <Select value={value ?? ''} onChange={p.onChange} options={[['', 'The one open in Film'], ...(film?.timelines ?? []).map((t) => [t.id, t.name] as [string, string])]} />;
    }
    case 'simsource': return <SimSourceInput value={value ?? ''} onChange={p.onChange} />;
    case 'simscene': return <SimSceneInput value={value ?? ''} onChange={p.onChange} props={p.props} />;
    case 'storyview': {
      const st = doc.value?.stories?.find((x) => x.id === p.props?.story) ?? doc.value?.stories?.[0];
      const mode = String(p.props?.mode ?? 'map');
      const list: { id: string; name: string }[] = !st ? [] : mode === 'map' ? st.maps : mode === 'timeline' ? st.timelines : mode === 'tree' ? st.trees : mode === 'graph' ? st.graphs : [];
      return <Select value={value ?? ''} onChange={p.onChange} options={[['', list.length ? '— the first —' : 'make one in Story first'], ...list.map((c) => [c.id, c.name] as [string, string])]} />;
    }
    case 'motion': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.motions ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'hologram': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.holograms ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'sandbox': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.sandboxes ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'tour': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.tours ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'sky': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.skies ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'dome': return <Select value={value ?? ''} onChange={p.onChange} options={[['', '— choose —'], ...(doc.value?.domes ?? []).map((c) => [c.id, c.name] as [string, string])]} />;
    case 'stream': return <StreamPicker value={value ?? ''} onChange={p.onChange} />;
    case 'items': return <ItemsInput f={f} value={value} onChange={p.onChange} />;
    default: return <JsonInput value={value} onChange={p.onChange} />;
  }
}

/** A list of items, each with its own fields (pictures with captions, events, choices…). */
function ItemsInput(p: { f: FieldDef; value: any; onChange: (v: any) => void }) {
  const list: any[] = Array.isArray(p.value) ? p.value : [];
  const [open, setOpen] = useState(-1);
  const [picking, setPicking] = useState(false);
  const fields = p.f.itemFields ?? [];
  const assetField = fields.find((x) => x.kind === 'asset');
  const name = (it: any, i: number) => {
    const t = fields.find((x) => x.kind === 'i18n' || x.kind === 'text');
    const v = t ? it[t.key] : '';
    const s = typeof v === 'string' ? v : v ? String(Object.values(v)[0] ?? '') : '';
    return s || (assetField && doc.value?.assets[it[assetField.key]]?.name) || `Item ${i + 1}`;
  };
  const set = (i: number, patch: any) => p.onChange(list.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  return (
    <div class="items-input">
      {list.map((it, i) => (
        <div key={i} class={`items-row${open === i ? ' open' : ''}`}>
          <div class="row" onClick={() => setOpen(open === i ? -1 : i)} style={{ cursor: 'pointer' }}>
            <span class="small muted">{i + 1}.</span>
            {assetField && it[assetField.key] && doc.value?.assets[it[assetField.key]]?.kind === 'image' && <img class="items-thumb" src={assetUrl(doc.value.assets[it[assetField.key]])} />}
            <span class="grow small items-name">{name(it, i)}</span>
            <button class="icon ghost" title="Move up" disabled={i === 0} onClick={(e) => { e.stopPropagation(); const n = [...list]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; p.onChange(n); }}>↑</button>
            <button class="icon ghost danger" title="Remove" onClick={(e) => { e.stopPropagation(); p.onChange(list.filter((_, k) => k !== i)); }}>✕</button>
          </div>
          {open === i && fields.map((sf) => <Field key={sf.key} label={sf.label} hint={sf.help}><FieldInput f={sf} value={it[sf.key]} onChange={(v) => set(i, { [sf.key]: v })} /></Field>)}
        </div>
      ))}
      <div class="row">
        <button class="small" onClick={() => { p.onChange([...list, {}]); setOpen(list.length); }}>＋ Add</button>
        {assetField && <button class="small" onClick={() => setPicking(true)}>＋ Several from Media…</button>}
      </div>
      {picking && assetField && <MediaPick kind={assetField.assetKind} onClose={() => setPicking(false)} onPick={(ids) => { p.onChange([...list, ...ids.map((id) => ({ [assetField.key]: id }))]); setPicking(false); }} />}
    </div>
  );
}

function MediaPick(p: { kind?: string; onClose: () => void; onPick: (ids: string[]) => void }) {
  const all = assetsOf(p.kind).filter((a) => !p.kind ? ['image', 'video'].includes(a.kind) : true);
  const [sel, setSel] = useState<string[]>([]);
  return (
    <Modal title="Add from Media" onClose={p.onClose} wide actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" disabled={!sel.length} onClick={() => p.onPick(sel)}>Add {sel.length || ''}</button></>}>
      {!all.length && <p class="hint">No pictures or videos yet: import them in Media first.</p>}
      <div class="media-pick">
        {all.map((a) => (
          <label key={a.id} class={`media-pick-item${sel.includes(a.id) ? ' on' : ''}`}>
            <input type="checkbox" checked={sel.includes(a.id)} onChange={(e) => setSel(e.currentTarget.checked ? [...sel, a.id] : sel.filter((x) => x !== a.id))} />
            {a.kind === 'image' ? <img src={assetUrl(a)} /> : <span class="media-pick-icon">{a.kind === 'video' ? '🎞' : '📄'}</span>}
            <span class="small">{a.name}</span>
          </label>
        ))}
      </div>
    </Modal>
  );
}

export function LayerInspector(p: { layer: Layer }) {
  const l = p.layer;
  const def = LAYER[l.type];
  void pluginHost.rev.value;
  const pkg = l.type === 'plugin' && String(l.props.plugin ?? '').startsWith('pkg:') ? pluginHost.layers.get(String(l.props.plugin).slice(4))?.def : undefined;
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
        <Section title={pkg ? pkg.label : def.label}>
          {def.fields.filter((f) => visible(f, l.props) && !(pkg && f.key === 'config')).map((f) => (
            <Field key={f.key} label={f.label} hint={f.help}>
              <FieldInput f={f} value={l.props[f.key]} onChange={(v) => patchProps(l.id, f.key, v)} layerType={l.type} props={l.props} />
            </Field>
          ))}
          {pkg?.help && <p class="hint">{pkg.help}</p>}
          {(pkg?.fields ?? []).filter((f) => visible(f, { ...(pkg?.defaults ?? {}), ...(l.props.config ?? {}) })).map((f) => (
            <Field key={`cfg-${f.key}`} label={f.label} hint={f.help}>
              <FieldInput f={f} value={(l.props.config ?? {})[f.key] ?? pkg?.defaults?.[f.key]} onChange={(v) => patchProps(l.id, 'config', { ...(l.props.config ?? {}), [f.key]: v })} />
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

/** Live streams found now (OMT, NDI, Spout, Syphon, WebRTC, output streams), or one typed in. */
export function StreamPicker(p: { value: string; onChange: (v: string) => void }) {
  const [list, setList] = useState<VideoSourceInfo[]>([]);
  const find = () => api('/api/video/sources').then((r) => setList(r.sources ?? [])).catch(() => {});
  useEffect(() => {
    find();
  }, []);
  const options: [string, string][] = [['', '— choose —'], ...list.map((s) => [s.id, `${STREAM_KINDS[s.kind] ?? s.kind}: ${s.label}`] as [string, string])];
  if (p.value && !list.some((s) => s.id === p.value)) options.push([p.value, `${streamLabel(p.value)} (not seen now)`]);
  return (
    <div class="row">
      <div class="grow"><Select value={p.value} onChange={p.onChange} options={options} /></div>
      <button class="icon" title="Look again" onClick={find}>⟳</button>
    </div>
  );
}

export { visible as fieldVisible };
