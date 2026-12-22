// Mixer: a VJ workspace for live visuals. Layers of clips in columns and decks, blend modes,
// effects, transitions, tempo, crossfader and dashboard; preview and output monitors; MIDI, OSC
// and keyboard mapping by learning. Whatever plays here plays on every output showing the
// composition (a scene with a mixer layer), on every computer, in step with the show clock.

import '../../styles/live.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Composition } from '../../shared/model';
import { Engine } from '../../engine/engine';
import { beats, tempoOf } from '../../engine/live/timing';
import { makeLayer, makeScene } from '../../shared/defs';
import { Fader, Learnable, learn, addMapping, inputLabel, useFrame, useLiveParams } from '../../ui/livekit';
import { Field, Modal, Select, Tabs, Check, Text, toast, errorToast, confirmBox } from '../../ui/kit';
import { doc, update, live, workspace, sceneId } from '../state';
import { registerUploaded } from '../media-import';
import { api, upload } from '../../shared/api';
import { setThumbEngine } from './thumbs';
import { ClipGrid, ContextMenu, type Menu } from './grid';
import { ClipPanel, CompPanel, GroupPanel, LayerPanel, Dashboard } from './panels';
import { Browser } from './browser';
import { TimecodeBar, TimecodeDialog } from './timecode';
import { currentComp, makeComposition, mixComp, mixSel, mixPanel, previewAt, findClipAt, updateComp } from './model';
import { useTempoStatus } from './tempo';
import { RemoteDialog } from '../remote-dialog';

export function MixerWorkspace() {
  const d = doc.value!;
  useLiveParams(live);
  const comps = d.compositions ?? [];
  if (!comps.length) return <NoComposition />;
  const comp = currentComp()!;
  return <Mixer key={comp.id} comp={comp} />;
}

function NoComposition() {
  const create = () => {
    const c = makeComposition('Composition 1', doc.value!.screens[0]?.width ?? 1920, doc.value!.screens[0]?.height ?? 1080);
    update((d) => void (d.compositions ??= []).push(c));
    mixComp.value = c.id;
  };
  return (
    <div class="empty" style={{ maxWidth: '640px', margin: '40px auto', textAlign: 'left' }}>
      <h2>Mixer</h2>
      <p>Mix live visuals like a VJ: layers of clips (videos, pictures, generators, exhibit scenes, node networks, cameras, Flash and Shockwave movies) in columns and decks, with blend modes, effects, transitions, tempo sync, a crossfader and MIDI / OSC / keyboard control.</p>
      <p>A composition plays on any screen through a <b>mixer layer</b>; map it onto surfaces in <b>Mapping</b>.</p>
      <button class="primary" onClick={create}>Create a composition</button>
    </div>
  );
}

function Mixer(p: { comp: Composition }) {
  const comp = p.comp;
  const canvas = useRef<HTMLCanvasElement>(null);
  const outHole = useRef<HTMLDivElement>(null);
  const prevHole = useRef<HTMLDivElement>(null);
  const engine = useRef<Engine | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [sound, setSound] = useState(false);
  const [maps, setMaps] = useState(false);
  const [tcOpen, setTcOpen] = useState(false);
  const [showOn, setShowOn] = useState(false);
  const [remote, setRemote] = useState(false);
  const [rec, setRec] = useState<null | (() => void)>(null);
  const params = live.params;
  const deckId = (params[`${comp.id}.deck`] as string) || comp.decks[0]?.id;
  const sel = mixSel.value;
  const selClip = sel.kind === 'clip' ? findClipAt(comp, sel.clip) : null;
  const mapped = doc.value?.controls ?? [];

  // One engine draws the monitors (and renders thumbnails) under the page.
  useEffect(() => {
    const e = new Engine(canvas.current!, null, { editing: false, params: () => live.params });
    e.clock = live.clock;
    e.setExhibit(doc.value, {});
    engine.current = e;
    setThumbEngine(e);
    e.start();
    return () => {
      setThumbEngine(null);
      e.dispose();
      engine.current = null;
    };
  }, []);
  useEffect(() => {
    engine.current?.setExhibit(doc.value, {});
  }, [doc.value]);
  useEffect(() => {
    const e = engine.current;
    if (!e) return;
    const views: any[] = [];
    if (outHole.current) views.push({ el: outHole.current, source: { comp: comp.id }, checker: true });
    if (prevHole.current && selClip) views.push({ el: prevHole.current, source: { preview: { comp: comp.id, clip: selClip.clip.id, at: previewAt.value } }, checker: true });
    e.setLayout({ kind: 'views', views, background: 0x0d1117 });
  }, [comp.id, selClip?.clip.id, previewAt.value]);
  useEffect(() => {
    const e = engine.current;
    if (!e) return;
    e.afterFrame = () => {
      const v = e.liveComposition(comp.id);
      if (v) v.audible = sound;
    };
  }, [sound, comp.id]);

  // Learning: the next controller input (or key) maps to the clicked control.
  useEffect(() => {
    const off = live.on('ctl', (m) => {
      const l = learn.value;
      if (!l.on || !l.target) return;
      if (m.id.startsWith('key:')) return;
      update((d) => void (d.controls = addMapping(d.controls ?? [], m.id, l.target!)));
      learn.value = { ...l, last: `${inputLabel(m.id)} → ${l.target.label}`, target: null };
      toast(`Mapped ${inputLabel(m.id)} to ${l.target.label}`, 'ok', 2000);
    });
    const key = (e: KeyboardEvent) => {
      const l = learn.value;
      if (!l.on) return;
      if (e.key === 'Escape') {
        learn.value = { on: false, target: null, last: '' };
        return;
      }
      if (!l.target || (e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
      e.preventDefault();
      const id = `key:${e.key.length === 1 ? e.key.toLowerCase() : e.key}`;
      update((d) => void (d.controls = addMapping(d.controls ?? [], id, l.target!)));
      learn.value = { ...l, last: `${inputLabel(id)} → ${l.target.label}`, target: null };
    };
    window.addEventListener('keydown', key, true);
    return () => {
      off();
      window.removeEventListener('keydown', key, true);
    };
  }, []);
  useEffect(() => () => void (learn.value = { on: false, target: null, last: '' }), []);

  // Mapped keys also work while Studio has the focus.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (learn.value.on || e.repeat || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if ((doc.value?.controls ?? []).some((m) => m.input === `key:${k}`)) {
        e.preventDefault();
        live.event('key', k, '', 1);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (learn.value.on) return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if ((doc.value?.controls ?? []).some((m) => m.input === `key:${k}`)) live.event('keyup', k, '', 0);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  const xfade = Number(params[`${comp.id}.xfade`] ?? comp.xfade);
  const master = Number(params[`${comp.id}.opacity`] ?? comp.opacity);

  const record = async () => {
    if (rec) {
      rec();
      return;
    }
    const e = engine.current;
    if (!e) return;
    let stop!: () => void;
    const stopped = new Promise<void>((r) => (stop = r));
    setRec(() => stop);
    try {
      const scale = Math.min(1, 1920 / comp.width);
      const w = Math.round((comp.width * scale) / 2) * 2, h = Math.round((comp.height * scale) / 2) * 2;
      const { blob, type } = await e.recordLive({ comp: comp.id }, w, h, stopped);
      const name = `${comp.name.replace(/[^\w-]+/g, '-')}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${type.includes('mp4') ? 'mp4' : 'webm'}`;
      const raw = await upload(`/api/project/upload?name=${encodeURIComponent(name)}`, blob, type);
      registerUploaded([raw]);
      toast(`Recording saved as ${name} (in the browser's Files)`, 'ok');
    } catch (err) {
      errorToast(err);
    } finally {
      setRec(null);
    }
  };

  return (
    <div class="mix">
      <canvas ref={canvas} class="underlay" />
      <div class="mix-top">
        <Select value={comp.id} onChange={(id) => { mixComp.value = id; mixSel.value = { kind: 'comp' }; }} options={(doc.value?.compositions ?? []).map((c) => [c.id, c.name] as [string, string])} />
        <button class="icon ghost" title="New composition" onClick={() => { const c = makeComposition(`Composition ${(doc.value?.compositions?.length ?? 0) + 1}`, comp.width, comp.height); update((d) => void d.compositions!.push(c)); mixComp.value = c.id; }}>+</button>
        <button class="icon ghost" title="Delete this composition" onClick={async () => { if (await confirmBox(`Delete ${comp.name}?`, 'Mixer layers that show it will be empty.', 'Delete', true)) { update((d) => void (d.compositions = d.compositions!.filter((c) => c.id !== comp.id))); mixComp.value = ''; } }}>🗑</button>
        <span class="sep" />
        <Bpm comp={comp} />
        <TimecodeBar onOpen={() => setTcOpen(true)} />
        <span class="sep" />
        <div class="xfader" title="Crossfader: layers on side A fade out as side B fades in">
          <b>A</b>
          <Learnable target={{ kind: 'param', param: `${comp.id}.xfade`, min: 0, max: 1, label: 'Crossfader' }} mapped={mapped}>
            <Fader value={xfade} onChange={(v) => live.setParams({ [`${comp.id}.xfade`]: Math.round(v * 1000) / 1000 })} length={120} dbl={0.5} />
          </Learnable>
          <b>B</b>
        </div>
        <span class="sep" />
        <span class="small muted">Master</span>
        <Learnable target={{ kind: 'param', param: `${comp.id}.opacity`, min: 0, max: 1, label: 'Master' }} mapped={mapped}>
          <Fader value={master} onChange={(v) => live.setParams({ [`${comp.id}.opacity`]: Math.round(v * 1000) / 1000 })} length={90} dbl={1} />
        </Learnable>
        <span class="spacer" />
        <button class={learn.value.on ? 'blue' : ''} title="Map MIDI, OSC, DMX or keys: click a control, then move a knob, press a pad, move a desk fader or press a key (Esc to stop)"
          onClick={() => (learn.value = { on: !learn.value.on, target: null, last: '' })}>{learn.value.on ? (learn.value.target ? `Move a control for: ${learn.value.target.label}` : 'Mapping: click a control') : '🎹 Map'}</button>
        <button class="ghost" title="Every MIDI, OSC, DMX and key mapping; DMX in from a lighting desk" onClick={() => setMaps(true)}>Mappings ({mapped.length})</button>
        <button class={rec ? 'danger' : 'ghost'} title="Record the output to a video file in the exhibit" onClick={record}>{rec ? <><span class="rec-dot">●</span> Stop</> : '● Rec'}</button>
        <button class="ghost" title="Show this composition on a screen of the exhibit" onClick={() => setShowOn(true)}>Show on a screen…</button>
        <button class="ghost" title="Launch clips, move faders and tap the tempo from a phone or tablet on the same network" onClick={() => setRemote(true)}>📱 Remote</button>
        <button class="ghost" title="Projection mapping: slices of screens on projectors" onClick={() => (workspace.value = 'mapping')}>Mapping ›</button>
      </div>
      <div class="mix-grid">
        <ClipGrid comp={comp} deckId={deckId} onMenu={setMenu} />
      </div>
      <div class="mix-bottom">
        <section>
          <div class="panel-head">
            <Tabs value={mixPanel.value} onChange={(v) => (mixPanel.value = v)} tabs={[['comp', 'Composition'], ['layer', sel.kind === 'group' ? 'Group' : 'Layer'], ['clip', 'Clip']]} />
          </div>
          <div class="panel-body">
            {mixPanel.value === 'comp' && <CompPanel comp={comp} />}
            {mixPanel.value === 'layer' && (sel.kind === 'group' && comp.groups?.some((g) => g.id === sel.group) ? <GroupPanel comp={comp} group={comp.groups!.find((g) => g.id === sel.group)!} />
              : sel.kind === 'layer' || sel.kind === 'clip' ? <LayerPanel comp={comp} layer={comp.layers.find((l) => l.id === sel.layer) ?? comp.layers[0]} /> : <LayerPanel comp={comp} layer={comp.layers[comp.layers.length - 1]} />)}
            {mixPanel.value === 'clip' && (sel.kind === 'clip' ? <ClipPanel comp={comp} sel={sel} /> : <div class="empty">Select a clip in the grid (Alt+click selects without playing).</div>)}
          </div>
        </section>
        <section class="monitors">
          <div class="monitor-box">
            <div class="mhead"><span class="grow">Preview{selClip ? ` · ${selClip.clip.name}` : ''}</span>{selClip && <button class="small ghost" title="Restart the preview" onClick={() => (previewAt.value = live.clock.now())}>↺</button>}</div>
            <div ref={prevHole} class="monitor-hole">{!selClip && <div class="overlay-msg">Select a clip to preview it without playing it</div>}</div>
          </div>
          <div class="monitor-box">
            <div class="mhead"><span class="grow">Output · {comp.width}×{comp.height}</span><button class={`small ${sound ? 'on' : 'ghost'}`} title="Play the composition's sound here" onClick={() => setSound(!sound)}>{sound ? '🔊' : '🔈'}</button></div>
            <div ref={outHole} class="monitor-hole" />
          </div>
          <div style={{ background: 'var(--bg2)', borderTop: '1px solid var(--border)', padding: '4px 8px' }}><Dashboard comp={comp} compact /></div>
        </section>
        <Browser compId={comp.id} />
      </div>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
      {maps && <MappingsModal onClose={() => setMaps(false)} />}
      {tcOpen && <TimecodeDialog onClose={() => setTcOpen(false)} />}
      {showOn && <ShowOnScreen comp={comp} onClose={() => setShowOn(false)} />}
      {remote && <RemoteDialog onClose={() => setRemote(false)} />}
    </div>
  );
}

function Bpm(p: { comp: Composition }) {
  const c = p.comp;
  const dots = useRef<HTMLDivElement>(null);
  const tempo = tempoOf(c, live.params);
  const mapped = doc.value?.controls ?? [];
  useFrame(() => {
    const t = tempoOf(c, live.params);
    const b = beats(t, live.clock.now());
    const n = Math.max(1, c.beatsPerBar || 4);
    const k = ((Math.floor(b) % n) + n) % n;
    const el = dots.current;
    if (!el) return;
    for (let i = 0; i < el.children.length; i++) (el.children[i] as HTMLElement).className = i === k && b - Math.floor(b) < 0.5 ? 'on' : '';
  });
  const act = (op: string, value: unknown = 1) => live.act([{ type: 'mixer', comp: c.id, op }], value);
  const src = c.sync?.source ?? 'internal';
  // MIDI clock and sound lead the tempo; with Link, a tap or a typed tempo goes to everyone.
  const led = src === 'midi' || src === 'audio';
  return (
    <div class="bpm">
      <Learnable target={{ kind: 'actions', label: 'Tap tempo', actions: [{ type: 'mixer', comp: c.id, op: 'tap' }] }} mapped={mapped}>
        <button title="Tap the beat (several times)" disabled={led} onPointerDown={() => act('tap')}>TAP</button>
      </Learnable>
      <Learnable target={{ kind: 'actions', label: 'Resync', actions: [{ type: 'mixer', comp: c.id, op: 'resync' }] }} mapped={mapped}>
        <button class="ghost" title="Make now the first beat of a bar" disabled={src !== 'internal'} onClick={() => act('resync')}>Resync</button>
      </Learnable>
      <input type="number" min={20} max={400} step={0.1} value={Math.round(tempo.bpm * 10) / 10} title="Beats per minute" disabled={led} onChange={(e) => act('bpm', parseFloat(e.currentTarget.value) || tempo.bpm)} />
      <button class="icon ghost" title="Half tempo" onClick={() => act('bpm-half')}>÷2</button>
      <button class="icon ghost" title="Double tempo" onClick={() => act('bpm-double')}>×2</button>
      <div ref={dots} class="beatdots">{Array.from({ length: Math.max(1, Math.min(8, c.beatsPerBar || 4)) }, (_, i) => <i key={i} />)}</div>
      <SyncPicker comp={c} />
    </div>
  );
}

const SYNC_SOURCES: [string, string][] = [['internal', 'Own'], ['midi', 'MIDI clock'], ['link', 'Link'], ['audio', 'Sound']];

/** Where the tempo comes from, and how that source is doing. */
function SyncPicker(p: { comp: Composition }) {
  const c = p.comp;
  const src = c.sync?.source ?? 'internal';
  const st = useTempoStatus(src !== 'internal' || !!c.sync?.clockOut);
  const params = useLiveParams(live);
  const heard = params[`${c.id}.heard`] as { bpm: number; confidence: number } | null | undefined;
  let state = '';
  let title = '';
  if (src === 'midi') {
    state = st?.midi?.running ? `${Number(st.midi.bpm ?? 0).toFixed(1)}` : 'waiting';
    title = st?.midi?.running ? `MIDI clock from ${st.midi.port}` : `No MIDI clock arriving${st?.inputs?.length ? ` (inputs: ${st.inputs.join(', ')})` : ' (no MIDI input found)'}`;
  } else if (src === 'link') {
    const n = st?.link?.peers ?? 0;
    state = `${n} peer${n === 1 ? '' : 's'}`;
    title = n ? `Sharing the tempo with ${n} other Link app${n === 1 ? '' : 's'}` : 'Link is on: no other app on the network has joined yet';
  } else if (src === 'audio') {
    state = heard ? `${heard.bpm.toFixed(1)}${heard.confidence < 0.25 ? '?' : ''}` : 'listening';
    title = heard ? (heard.confidence < 0.25 ? 'The beat is not clear yet' : 'Tempo found in the sound') : 'The exhibit’s main window listens to the sound input (the microphone or line in)';
  }
  return (
    <span class="sync">
      <select value={src} title="Where the tempo comes from" onChange={(e) => {
        const source = e.currentTarget.value as 'internal';
        updateComp(c.id, (x) => void (x.sync = { ...(x.sync ?? {}), source }));
      }}>
        {SYNC_SOURCES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      {state && <span class={`syncstate ${src}`} title={title}>{state}</span>}
      {c.sync?.clockOut && <span class="syncstate out" title={st?.clockOut?.error || `MIDI clock out to ${st?.clockOut?.port || c.sync.clockOut}`}>{st?.clockOut?.error ? 'clock out ⚠' : 'clock out'}</span>}
    </span>
  );
}

function MappingsModal(p: { onClose: () => void }) {
  const list = doc.value?.controls ?? [];
  const status = live.hello?.controls;
  const settings = doc.value?.settings;
  const [dmx, setDmx] = useState<{ mode: string; port: number; packets: number; live: boolean; senders: string[]; error: string } | null>(null);
  useEffect(() => {
    let alive = true;
    const poll = () => api('/api/dmx/status').then((s) => alive && setDmx(s.input)).catch(() => {});
    poll();
    const t = setInterval(poll, 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  const set = (id: string, fn: (m: any) => void) => update((d) => { const m = d.controls?.find((x) => x.id === id); if (m) fn(m); });
  return (
    <Modal title="MIDI, OSC, DMX and key mappings" onClose={p.onClose} wide actions={<><button class="danger" disabled={!list.length} onClick={async () => { if (await confirmBox('Remove every mapping?', '', 'Remove', true)) update((d) => void (d.controls = [])); }}>Remove all</button><button onClick={p.onClose}>Close</button></>}>
      <p class="small muted">
        Controllers: {status?.midi?.length ? status.midi.join(', ') : 'no MIDI controller found'} · OSC on UDP port {status?.osc || 'off'} (also <code>/oex/mixer/…</code>, <code>/oex/param/…</code>, <code>/oex/event/…</code> without mapping).
        To add a mapping, press <b>🎹 Map</b>, click a control, then move a knob, press a pad, move a fader on a lighting desk, send OSC or press a key.
      </p>
      <div class="row wrap" style={{ gap: '8px', marginBottom: '10px' }}>
        <span class="small">DMX in from a lighting desk</span>
        <Select value={settings?.dmxInput ?? ''} onChange={(v) => update((d) => void (d.settings.dmxInput = v as '' | 'artnet' | 'sacn'))} options={[['', 'Off'], ['artnet', 'Art-Net (UDP 6454)'], ['sacn', 'sACN (UDP 5568)']]} />
        {settings?.dmxInput && (
          <label class="row small" style={{ gap: '4px' }} title={settings.dmxInput === 'sacn' ? 'Universes to join, like 1-4, 7' : 'Only these universes (empty: all)'}>
            Universes <span style={{ width: '90px' }}><Text value={settings.dmxInputUniverses ?? ''} placeholder={settings.dmxInput === 'sacn' ? '1' : 'all'} onChange={(v) => update((d) => void (d.settings.dmxInputUniverses = v.trim()))} /></span>
          </label>
        )}
        {settings?.dmxInput && dmx && (
          <span class={`pill ${dmx.live ? 'green' : ''}`} title={dmx.error || (dmx.senders.length ? `from ${dmx.senders.join(', ')}` : '')}>
            {dmx.error ? 'port busy' : dmx.live ? `receiving${dmx.senders.length ? ` from ${dmx.senders[0]}` : ''}` : dmx.port ? 'listening' : 'starting'}
          </span>
        )}
      </div>
      {!list.length && <div class="empty">No mappings yet.</div>}
      {list.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr class="small muted" style={{ textAlign: 'left' }}><th>Input</th><th>Controls</th><th>How</th><th>Range</th><th /></tr></thead>
          <tbody>
            {list.map((m) => (
              <tr key={m.id} style={{ borderTop: '1px solid var(--border)' }}>
                <td style={{ padding: '4px' }}><code>{inputLabel(m.input)}</code></td>
                <td style={{ padding: '4px' }}>{m.name ?? (m.target === 'param' ? m.param : 'actions')}</td>
                <td style={{ padding: '4px', width: '150px' }}>
                  {m.target === 'param'
                    ? <Select value={m.mode ?? 'value'} onChange={(mode) => set(m.id, (x) => (x.mode = mode))} options={[['value', 'Follows the control'], ['toggle', 'Toggles min/max'], ['press', 'Max while held']]} />
                    : <span class="small muted">{m.release ? 'press and release' : 'on press'}</span>}
                </td>
                <td style={{ padding: '4px', width: '170px' }}>
                  {m.target === 'param' && (
                    <div class="row" style={{ gap: '3px' }}>
                      <input type="number" value={m.min ?? 0} style={{ width: '70px' }} onChange={(e) => set(m.id, (x) => (x.min = parseFloat(e.currentTarget.value) || 0))} />
                      <input type="number" value={m.max ?? 1} style={{ width: '70px' }} onChange={(e) => set(m.id, (x) => (x.max = parseFloat(e.currentTarget.value) || 0))} />
                    </div>
                  )}
                </td>
                <td style={{ padding: '4px' }}>
                  <label class="small row" style={{ gap: '3px' }}><input type="checkbox" checked={m.enabled !== false} onChange={(e) => set(m.id, (x) => (x.enabled = e.currentTarget.checked))} />on</label>
                  <button class="icon ghost danger" onClick={() => update((d) => void (d.controls = d.controls!.filter((x) => x.id !== m.id)))}>✕</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}

function ShowOnScreen(p: { comp: Composition; onClose: () => void }) {
  const d = doc.value!;
  const [screen, setScreen] = useState(d.screens[0]?.id ?? '');
  const [start, setStart] = useState(true);
  const go = () => {
    const s = d.screens.find((x) => x.id === screen);
    if (!s) return;
    const scene = makeScene(`${p.comp.name} on ${s.name}`, s.width, s.height, '#000000');
    const layer = makeLayer('mixer', 0, 0);
    layer.name = p.comp.name;
    layer.w = s.width;
    layer.h = s.height;
    layer.props = { comp: p.comp.id, fit: 'contain' };
    scene.layers.push(layer);
    update((x) => {
      x.scenes.push(scene);
      if (start) {
        const sc = x.screens.find((y) => y.id === screen);
        if (sc) sc.start = scene.id;
      }
    });
    sceneId.value = scene.id;
    toast(`${p.comp.name} now shows on ${s.name}${start ? ' when the exhibit starts' : ''}.`, 'ok');
    p.onClose();
  };
  return (
    <Modal title="Show on a screen" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={go}>Add</button></>}>
      <p class="small muted">Adds a scene with a full-size mixer layer showing “{p.comp.name}”. Its outputs (and their warping, blending and slices) then show the composition.</p>
      <Field label="Screen"><Select value={screen} onChange={setScreen} options={d.screens.map((s) => [s.id, `${s.name} (${s.width}×${s.height})`] as [string, string])} /></Field>
      <Check value={start} onChange={setStart} label="Make it the screen's start scene" />
    </Modal>
  );
}
