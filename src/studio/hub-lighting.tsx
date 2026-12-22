// The museum's lights from the hub: lights patched to DMX addresses (Art-Net or sACN), looks recorded
// from levels set live here, and faders over groups of lights. Staff run the looks and faders from the
// staff page — a lighting panel on a wall tablet, or any operator's phone.

import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../shared/api';
import { Color, Field, Num, Select, Text, Empty, Modal, confirmBox, errorToast, toast } from '../ui/kit';
import { CHANNELS, LIGHT_TYPES, type Fader, type HubData, type Light, type Lighting, type Preset } from '../hub/types';

const rid = (p: string) => `${p}${Math.random().toString(36).slice(2, 8)}`;
const ADJUST = 'dirgbwaucmy';
const hex = (v: number[], ch: string) => {
  const at = (c: string) => { const k = ch.indexOf(c); return k < 0 ? 0 : v[k] ?? 0; };
  return `#${[at('r'), at('g'), at('b')].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;
};

/** Sends live levels at most every 60 ms (sliders move faster). */
function useThrottled(send: (v: any) => void) {
  const t = useRef<{ timer: any; last: any }>({ timer: null, last: undefined });
  return (v: any) => {
    t.current.last = v;
    if (t.current.timer) return;
    t.current.timer = setTimeout(() => { t.current.timer = null; send(t.current.last); }, 60);
  };
}

export function LightingTab(p: { d: HubData; reload: () => void }) {
  const [l, setL] = useState<Lighting>(p.d.lighting);
  const [dirty, setDirty] = useState(false);
  const [live, setLive] = useState<Record<string, number[]> | null>(p.d.live);
  const [preset, setPreset] = useState<Preset | null>(null);
  const [light, setLight] = useState<Light | null>(null);
  useEffect(() => { if (!dirty) setL(p.d.lighting); }, [p.d.lighting]);
  const change = (n: Lighting) => { setL(n); setDirty(true); };
  const save = async (n = l) => { await api('/api/hub/lighting', { lighting: n }); setDirty(false); p.reload(); };
  const run = async (body: any) => { try { if (dirty) await save(); await api('/api/hub/light', body); p.reload(); } catch (e) { errorToast(e); } };
  const sendLive = useThrottled((v) => api('/api/hub/light', { live: v }).catch(errorToast));
  const sendFader = useThrottled(([id, value]: [string, number]) => api('/api/hub/light', { fader: id, value }).catch(errorToast));
  const startLive = () => {
    const base = l.presets.find((x) => x.id === l.active)?.values ?? {};
    const v = Object.fromEntries(l.lights.map((x) => [x.id, x.channels.split('').map((_, k) => base[x.id]?.[k] ?? 0)]));
    setLive(v);
    if (dirty) save().then(() => api('/api/hub/light', { live: v })).catch(errorToast);
    else api('/api/hub/light', { live: v }).catch(errorToast);
  };
  const setLevel = (id: string, k: number, value: number) => {
    if (!live) return;
    const n = { ...live, [id]: [...(live[id] ?? [])] };
    n[id][k] = value;
    setLive(n);
    sendLive(n);
  };
  const setRgb = (x: Light, color: string) => {
    if (!live) return;
    const rgb = [1, 3, 5].map((k) => parseInt(color.slice(k, k + 2), 16));
    const n = { ...live, [x.id]: [...(live[x.id] ?? [])] };
    'rgb'.split('').forEach((c, k) => { const at = x.channels.indexOf(c); if (at >= 0) n[x.id][at] = rgb[k]; });
    setLive(n);
    sendLive(n);
  };
  const stopLive = () => { setLive(null); api('/api/hub/light', { live: null }).then(p.reload).catch(errorToast); };
  const record = async (into?: Preset) => {
    if (!live) return;
    const n = into
      ? { ...l, presets: l.presets.map((x) => (x.id === into.id ? { ...x, values: live } : x)) }
      : { ...l, presets: [...l.presets, { id: rid('P'), name: `Look ${l.presets.length + 1}`, color: '#1f6feb', fade: 2, values: live }] };
    try { await save(n); setL(n); toast(into ? `${into.name} updated` : 'Look recorded', 'ok'); } catch (e) { errorToast(e); }
  };
  return (
    <div class="scroll" style={{ padding: '14px', height: '100%' }}>
      <div class="hub-narrow">
        <div class="row wrap">
          <Field label="Send with" inline><Select value={l.protocol} onChange={(protocol) => change({ ...l, protocol })} options={[['artnet', 'Art-Net'], ['sacn', 'sACN (E1.31)']]} /></Field>
          <Field label="To (DMX node address)" inline><Text value={l.host} onChange={(host) => change({ ...l, host: host.trim() })} live mono placeholder={l.protocol === 'sacn' ? 'empty: multicast' : 'empty: broadcast'} /></Field>
          <span class="spacer" />
          <button class="danger" onClick={async () => { if (await confirmBox('Switch all the lights off?', 'Fades to dark in 2 seconds.', 'All off', true)) run({ off: true }); }}>All off</button>
          <button class="primary" disabled={!dirty} onClick={() => save().then(() => toast('Lighting saved', 'ok')).catch(errorToast)}>Save</button>
        </div>

        <h3>Looks</h3>
        <p class="hint" style={{ marginTop: 0 }}>A look sets every light at once (Open, Cleaning, Evening event…), fading in over its time. Record one from levels set live below.</p>
        <div class="hub-looks">
          {l.presets.map((x) => (
            <div key={x.id} class={`hub-look${l.active === x.id && !live ? ' on' : ''}`} style={{ '--look': x.color || '#1f6feb' } as any}>
              <button class="hub-look-run" onClick={() => run({ preset: x.id })}>{x.name}<span class="small muted">{x.fade ? `${x.fade} s` : 'at once'}</span></button>
              <button class="icon ghost" title="Edit" onClick={() => setPreset(x)}>✎</button>
            </div>
          ))}
          {!l.presets.length && <Empty>No looks yet: set the lights live and record one.</Empty>}
        </div>

        <h3>Faders</h3>
        <p class="hint" style={{ marginTop: 0 }}>A master fader dims its lights within the look; a level fader takes its lights out of the looks and sets them itself (work lights).</p>
        {l.faders.map((f, k) => (
          <div key={f.id} class="hub-fader">
            <div class="row">
              <div class="grow"><Text value={f.name} onChange={(name) => change({ ...l, faders: l.faders.map((x, i) => (i === k ? { ...x, name } : x)) })} live placeholder="Name" /></div>
              <Select value={f.mode} onChange={(mode) => change({ ...l, faders: l.faders.map((x, i) => (i === k ? { ...x, mode } : x)) })} options={[['master', 'Master (dims)'], ['level', 'Level (sets)']]} />
              <input type="range" min={0} max={100} value={Math.round(f.value * 100)} onInput={(e) => { const value = Number(e.currentTarget.value) / 100; setL({ ...l, faders: l.faders.map((x, i) => (i === k ? { ...x, value } : x)) }); if (!dirty) sendFader([f.id, value]); }} />
              <span class="mono small" style={{ width: '40px' }}>{Math.round(f.value * 100)} %</span>
              <button class="icon ghost danger" onClick={() => change({ ...l, faders: l.faders.filter((_, i) => i !== k) })}>✕</button>
            </div>
            <div class="row wrap">{l.lights.map((x) => <button key={x.id} class={`chip${f.lights.includes(x.id) ? ' on' : ''}`} onClick={() => change({ ...l, faders: l.faders.map((y, i) => (i === k ? { ...y, lights: y.lights.includes(x.id) ? y.lights.filter((z) => z !== x.id) : [...y.lights, x.id] } : y)) })}>{x.name}</button>)}</div>
          </div>
        ))}
        <button class="small" onClick={() => change({ ...l, faders: [...l.faders, { id: rid('F'), name: `Fader ${l.faders.length + 1}`, mode: 'master', lights: l.lights.map((x) => x.id), value: 1 } as Fader] })}>＋ Fader</button>

        <div class="row" style={{ marginTop: '18px' }}>
          <h3 class="grow" style={{ margin: 0 }}>Lights</h3>
          {live ? <>
            <button class="primary" onClick={() => record()}>● Record as a new look</button>
            {l.presets.length > 0 && <Select value="" onChange={(id) => { const x = l.presets.find((y) => y.id === id); if (x) record(x); }} options={[['', 'Update a look…'] as [string, string], ...l.presets.map((x) => [x.id, x.name] as [string, string])]} />}
            <button onClick={stopLive}>Stop setting live</button>
          </> : <button disabled={!l.lights.length} onClick={startLive}>Set live…</button>}
          <button onClick={() => setLight({ id: '', name: `Light ${l.lights.length + 1}`, channels: 'drgb', universe: l.protocol === 'sacn' ? 1 : 0, address: nextAddress(l) })}>＋ Light</button>
        </div>
        {live && <p class="hint">Setting live: the lights show these levels (not the look) until you stop.</p>}
        <table class="hub-table">
          <thead><tr><th>Light</th><th>Channels</th><th>Universe</th><th>Address</th><th>{live ? 'Levels (live)' : ''}</th><th /></tr></thead>
          <tbody>
            {l.lights.map((x) => (
              <tr key={x.id}>
                <td><a href="#" onClick={(e) => { e.preventDefault(); setLight(x); }}>{x.name}</a></td>
                <td class="mono">{x.channels}</td><td class="mono">{x.universe}</td><td class="mono">{x.address}–{x.address + x.channels.length - 1}</td>
                <td>{live && (
                  <div class="hub-levels">
                    {x.channels.includes('r') && x.channels.includes('g') && x.channels.includes('b') && <input type="color" value={hex(live[x.id] ?? [], x.channels)} onInput={(e) => setRgb(x, e.currentTarget.value)} title="Colour" />}
                    {x.channels.split('').map((c, k) => ADJUST.includes(c) && (
                      <label key={k} title={CHANNELS[c]} class="hub-level"><span>{c.toUpperCase()}</span><input type="range" min={0} max={255} value={live[x.id]?.[k] ?? 0} onInput={(e) => setLevel(x.id, k, Number(e.currentTarget.value))} /></label>
                    ))}
                  </div>
                )}</td>
                <td><button class="icon ghost danger" onClick={async () => { if (await confirmBox(`Remove ${x.name}?`, 'It goes from the looks and faders too.', 'Remove', true)) change({ ...l, lights: l.lights.filter((y) => y.id !== x.id), faders: l.faders.map((f) => ({ ...f, lights: f.lights.filter((y) => y !== x.id) })) }); }}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!l.lights.length && <Empty>No lights yet: add the museum's DMX lights (dimmers, LED pars, strips) with their universe and address.</Empty>}
      </div>
      {preset && <PresetModal preset={preset} close={() => setPreset(null)} save={(x) => { const n = { ...l, presets: l.presets.map((y) => (y.id === x.id ? x : y)) }; save(n).then(() => { setL(n); setPreset(null); }).catch(errorToast); }} remove={() => { const n = { ...l, presets: l.presets.filter((y) => y.id !== preset.id) }; save(n).then(() => { setL(n); setPreset(null); }).catch(errorToast); }} />}
      {light && <LightModal light={light} close={() => setLight(null)} save={(x) => { const n = x.id ? { ...l, lights: l.lights.map((y) => (y.id === x.id ? x : y)) } : { ...l, lights: [...l.lights, { ...x, id: rid('L') }] }; change(n); setLight(null); }} />}
    </div>
  );
}

/** The first free channel after the patched lights. */
function nextAddress(l: Lighting): number {
  const end = Math.max(0, ...l.lights.map((x) => x.address + x.channels.length - 1));
  return end >= 512 ? 1 : end + 1;
}

function PresetModal(p: { preset: Preset; close: () => void; save: (x: Preset) => void; remove: () => void }) {
  const [x, setX] = useState(p.preset);
  return (
    <Modal title={`Look: ${p.preset.name}`} onClose={p.close} actions={<>
      <button class="danger" onClick={async () => { if (await confirmBox(`Delete ${p.preset.name}?`, '', 'Delete', true)) p.remove(); }}>Delete</button>
      <button onClick={p.close}>Cancel</button><button class="primary" disabled={!x.name.trim()} onClick={() => p.save(x)}>Save</button></>}>
      <Field label="Name"><Text value={x.name} onChange={(name) => setX({ ...x, name })} live /></Field>
      <div class="grid2">
        <Field label="Button colour"><Color value={x.color} onChange={(color) => setX({ ...x, color })} /></Field>
        <Field label="Fade in (seconds)"><Num value={x.fade} min={0} max={60} step={0.5} onChange={(fade) => setX({ ...x, fade })} /></Field>
      </div>
    </Modal>
  );
}

function LightModal(p: { light: Light; close: () => void; save: (x: Light) => void }) {
  const [x, setX] = useState(p.light);
  const known = LIGHT_TYPES.some(([t]) => t === x.channels);
  return (
    <Modal title={p.light.id ? p.light.name : 'New light'} onClose={p.close} actions={<><button onClick={p.close}>Cancel</button><button class="primary" disabled={!x.name.trim() || !x.channels} onClick={() => p.save(x)}>{p.light.id ? 'Done' : 'Add'}</button></>}>
      <Field label="Name"><Text value={x.name} onChange={(name) => setX({ ...x, name })} live /></Field>
      <div class="grid2">
        <Field label="Kind"><Select value={known ? x.channels : 'own'} onChange={(t) => setX({ ...x, channels: t === 'own' ? x.channels : t })} options={[...LIGHT_TYPES, ['own', 'Own channels…']]} /></Field>
        <Field label="Channels in order" hint={Object.entries(CHANNELS).map(([k, v]) => `${k} ${v.toLowerCase()}`).join(' · ')}><Text value={x.channels} onChange={(c) => setX({ ...x, channels: c.toLowerCase().replace(/[^dirgbwaucmyfx]/g, '').slice(0, 32) })} live mono /></Field>
      </div>
      <div class="grid2">
        <Field label="Universe" hint="Art-Net counts from 0, sACN from 1."><Num value={x.universe} min={0} max={63999} onChange={(universe) => setX({ ...x, universe })} /></Field>
        <Field label="First channel (address)"><Num value={x.address} min={1} max={512} onChange={(address) => setX({ ...x, address })} /></Field>
      </div>
    </Modal>
  );
}
