// The Runner: output windows (one per display) and the home window. Every output window has the
// operator panel (F10) and the on-site setup, which configures every output of the installation —
// on this computer or any other — directly on the projected picture.

import '../styles/theme.css';
import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api, dialog, Live, openWindow, type Hello } from '../shared/api';
import type { Output, Rect, Warp, Mask, Op } from '../shared/model';
import { Engine } from '../engine/engine';
import { pluginHost } from '../engine/plugins';
import { setNodesBridge, noteControl, PANEL_TYPES } from '../engine/nodes';
import { StreamHost } from '../engine/live/streamhost';
import { BeatSync } from '../engine/live/beatsync';
import { tempoOf } from '../engine/live/timing';
import { VisionInputs, siteDevices } from '../engine/vision';
import { effectiveInstallation, screenOf } from '../shared/installation';
import { WarpHandles, OutputPanel, setArrangeHandler, type HandleMode } from '../ui/calibrate';
import { CameraAlign } from '../ui/align';
import { SliceHandles, SliceList, SlicePanel } from '../ui/mapping';
import type { Slice } from '../shared/model';
import { Toasts, Dialogs, toast, errorToast, Modal, Field, Text, Select, Check, Section, Empty, confirmBox } from '../ui/kit';

const params = new URLSearchParams(location.search);
const label = params.get('w') || 'home';
const live = new Live();

function patchOutput(id: string, patch: Partial<Output>) {
  return api('/api/site/output', { id, patch }).catch(errorToast);
}

setArrangeHandler((views) => {
  for (const [id, view] of views) {
    const o = effectiveInstallation(live.hello?.exhibit ?? null, live.hello?.site).outputs.find((x) => x.id === id);
    if (o && o.source.type === 'screen') patchOutput(id, { source: { ...o.source, view } });
  }
});

function useLive<T>(pick: (h: Hello | null) => T): T {
  const [, force] = useState(0);
  useEffect(() => {
    const offs = ['hello', 'exhibit', 'site', 'cluster', 'hw', 'connection'].map((t) => live.on(t, () => force((n) => n + 1)));
    return () => offs.forEach((f) => f());
  }, []);
  return pick(live.hello);
}

// ---------------------------------------------------------------- output window

function OutputWindow() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [plan, setPlan] = useState<any>(null);
  const [panel, setPanel] = useState<'none' | 'operator' | 'setup'>(params.get('setup') ? 'setup' : 'none');
  const hello = useLive((h) => h);
  const site = useLive((h) => h?.site);
  const doc = hello?.exhibit ?? null;
  const inst = useMemo(() => effectiveInstallation(doc, site), [doc, site]);

  const planRef = useRef<any>(null);
  planRef.current = plan;
  const loadPlan = async () => {
    const s = await api('/api/site');
    const mine = (s.windows as any[]).find((w) => w.label === label) ?? null;
    setPlan({ ...s, mine });
  };

  // Camera inputs (markers, motion) run in the first window of this computer.
  const vision = useRef<VisionInputs | null>(null);
  // Node networks talk to the exhibit from one window only: the first window of the main computer.
  const primary = useRef(false);
  useEffect(() => {
    const labels = ((plan?.windows ?? []) as any[]).map((w) => w.label).sort();
    primary.current = labels[0] === label && live.hello?.mode !== 'studio' && live.hello?.cluster?.role !== 'follower';
    if (!doc || labels[0] !== label) {
      vision.current?.dispose();
      vision.current = null;
      return;
    }
    vision.current ??= new VisionInputs((device, channel, value) => live.send({ t: 'input', device, channel, value }));
    const nodes = doc.installation.nodes.map((n) => n.id);
    const me = nodes.includes(live.hello?.node ?? '') ? live.hello!.node : nodes[0] ?? '';
    vision.current.update(siteDevices(doc.devices, site as any, me, nodes[0] ?? ''));
  }, [doc, site, plan]);
  useEffect(() => () => vision.current?.dispose(), []);

  // The main window sends the exhibit's video streams and answers WebRTC (see engine/live/streamhost).
  const streams = useRef<StreamHost | null>(null);
  useEffect(() => {
    if (!engine) return;
    if (primary.current && !streams.current) streams.current = new StreamHost(() => engine, () => engine.exhibit(), 3);
    else if (!primary.current && streams.current) {
      streams.current.close();
      streams.current = null;
    }
    streams.current?.sync();
  }, [engine, doc, plan]);
  useEffect(() => () => streams.current?.close(), []);

  // Tempo from sound: the main window listens while a composition takes its tempo from sound.
  const beatSync = useMemo(() => new BeatSync({
    now: () => live.clock.now(),
    tempo: (c) => tempoOf(c, live.params),
    send: (comp, bpm, at) => live.act([{ type: 'mixer', comp, op: 'bpm-sync' }], { bpm, at }),
    heard: (comp, v) => live.setParams({ [`${comp}.heard`]: v }),
  }), []);
  useEffect(() => beatSync.update(doc?.compositions, primary.current), [doc, plan]);
  useEffect(() => () => beatSync.dispose(), []);

  useEffect(() => {
    const e = new Engine(canvasRef.current!, live);
    // For tests and the developer console.
    (window as any).__engine = e;
    const seen: Record<string, number> = {};
    const offCtl = live.on('ctl', (m) => {
      seen[m.id] = m.value;
      noteControl(m.id, m.value);
    });
    setNodesBridge(e.liveRenderer, {
      get primary() { return primary.current; },
      always: true,
      vars: () => live.state?.vars ?? {},
      channels: () => live.channels,
      setVar: (name, value) => live.act([{ type: 'set', var: name, value: { value } }]),
      emit: (name, value) => live.event('event', name, '', value),
      output: (channel, value) => live.act([{ type: 'output', channel, value: { value } }]),
      setParam: (path, value) => live.setParams({ [path]: value }),
      controls: () => seen,
      act: (actions) => live.act(actions),
    });
    e.scriptsPrimary = () => primary.current;
    // Plug-in actions and services run in the exhibit's main window.
    pluginHost.configure({
      studio: false,
      primary: () => primary.current,
      vars: () => live.state?.vars ?? {},
      set: (name, value) => live.act([{ type: 'set', var: name, value: { value } }]),
      emit: (name, value) => live.event('event', name, '', value),
      act: (actions) => live.act(actions),
      onEvent: (fn) => live.on('trace', (m) => m.kind === 'event' && fn(m.source, m.value)),
    });
    e.start();
    setEngine(e);
    loadPlan().catch(errorToast);
    const off = live.on('cmd', (m) => {
      if (m.cmd === 'layout') loadPlan().catch(() => {});
      if (m.cmd === 'setup') setPanel(m.open === false ? 'none' : 'setup');
    });
    const report = setInterval(() => live.send({ t: 'report', machine: live.hello?.machine, window: label, outputs: planRef.current?.mine?.outputs ?? [], fps: Math.round(e.currentFps), size: [innerWidth, innerHeight] }), 3000);
    const key = (ev: KeyboardEvent) => {
      if (ev.key === 'F10') {
        ev.preventDefault();
        setPanel((p) => (p === 'none' ? 'operator' : 'none'));
      }
      if (ev.key === 'F12') {
        ev.preventDefault();
        api('/api/hw/disarm', {}).then(() => toast('All outputs switched off', 'warn'));
      }
      if (!live.hello?.kiosk && ev.key === 'F11') document.documentElement.requestFullscreen?.().catch(() => {});
      // Outputs opened from Studio (Show on this computer's displays) close with Esc.
      if (ev.key === 'Escape' && live.hello?.mode === 'studio' && label !== 'home') api('/api/windows/show', { on: false }).catch(() => {});
    };
    const hint = setTimeout(() => live.hello?.mode === 'studio' && toast('Studio preview on this display: Esc closes the outputs, F10 opens setup', 'info', 6000), 1500);
    window.addEventListener('keydown', key);
    const ctx = (ev: Event) => ev.preventDefault();
    window.addEventListener('contextmenu', ctx);
    return () => {
      off();
      offCtl();
      clearInterval(report);
      clearTimeout(hint);
      window.removeEventListener('keydown', key);
      window.removeEventListener('contextmenu', ctx);
      e.dispose();
    };
  }, []);

  // Place outputs: each at its region of this window's display (or the whole window).
  useEffect(() => {
    if (!engine || !plan?.mine) return;
    const dpr = window.devicePixelRatio || 1;
    const mon = plan.mine.monitor;
    const outs = (plan.mine.outputs as string[]).map((id) => {
      const o = inst.outputs.find((x) => x.id === id);
      const r = o?.display?.region;
      let rect: Rect = [0, 0, innerWidth, innerHeight];
      if (mon && r && r.length === 4) rect = [r[0] / dpr, r[1] / dpr, r[2] / dpr, r[3] / dpr];
      else if (!mon && o) {
        // An unassigned output in a normal window keeps its own shape.
        const a = o.resolution[0] / o.resolution[1];
        const w = Math.min(innerWidth, innerHeight * a), h = w / a;
        rect = [(innerWidth - w) / 2, (innerHeight - h) / 2, w, h];
      }
      return { id, rect };
    });
    engine.setLayout({ kind: 'window', outputs: outs });
  }, [engine, plan, inst]);

  const kiosk = !!hello?.kiosk;
  const hideCursor = kiosk || (doc?.settings?.hideCursor && panel === 'none');
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#000', cursor: hideCursor && panel === 'none' ? 'none' : 'default' }}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
      {!doc && <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: '#8b949e', fontSize: '28px' }}>OpenExhibit Runner · no exhibit open</div>}
      {panel === 'operator' && <Operator onClose={() => setPanel('none')} onSetup={() => setPanel('setup')} />}
      {panel === 'setup' && engine && doc && <Setup engine={engine} plan={plan} onClose={() => setPanel('none')} reloadPlan={loadPlan} />}
      <Toasts />
      <Dialogs />
    </div>
  );
}

// ---------------------------------------------------------------- operator panel

/** Show controls on the operator panel: mixer compositions (columns, crossfader, master) and node network panels. */
function LiveControls() {
  const doc = useLive((h) => h?.exhibit);
  const [, force] = useState(0);
  useEffect(() => live.on('params', () => force((n) => n + 1)), []);
  const comps = doc?.compositions ?? [];
  const every = (ops: Op[]): Op[] => ops.flatMap((o) => [o, ...every(o.children ?? [])]);
  const panels = (doc?.networks ?? []).flatMap((n) => every(n.ops).filter((o) => PANEL_TYPES.includes(o.type)).map((o) => ({ net: n.name, o })));
  if (!comps.length && !panels.length) return null;
  return (
    <div class="card" style={{ padding: '8px' }}>
      <h3>Show controls</h3>
      {comps.map((c) => {
        const deck = c.decks.find((d) => d.id === live.params[`${c.id}.deck`]) ?? c.decks[0];
        return (
          <div key={c.id} style={{ marginBottom: '8px' }}>
            <div class="small muted">{c.name}</div>
            <div class="row wrap" style={{ gap: '4px' }}>
              {deck?.columns.map((col, i) => (
                <button key={col.id} class={live.params[`${c.id}.column`] === col.id ? 'blue' : ''} onClick={() => live.act([{ type: 'mixer', comp: c.id, op: 'column', column: i + 1 }], 1)}>{col.name}</button>
              ))}
              <button class="danger" onClick={() => live.act([{ type: 'mixer', comp: c.id, op: 'clear-all' }], 1)}>Clear</button>
            </div>
            <label class="row small" style={{ marginTop: '4px' }}>Master <input type="range" min={0} max={1} step={0.01} value={Number(live.params[`${c.id}.opacity`] ?? c.opacity)} onInput={(e) => live.setParams({ [`${c.id}.opacity`]: Number(e.currentTarget.value) })} /></label>
            <label class="row small">A ◂ ▸ B <input type="range" min={0} max={1} step={0.01} value={Number(live.params[`${c.id}.xfade`] ?? c.xfade)} onInput={(e) => live.setParams({ [`${c.id}.xfade`]: Number(e.currentTarget.value) })} /></label>
          </div>
        );
      })}
      {panels.map(({ net, o }) => {
        const path = `${o.id}.value`;
        const v = Number(live.params[path] ?? o.params.value ?? 0);
        const label = `${net}: ${String(o.params.label ?? o.name)}`;
        if (o.type === 'knob') return <label key={o.id} class="row small">{label} <input type="range" min={Number(o.params.min ?? 0)} max={Number(o.params.max ?? 1)} step={0.001} value={v} onInput={(e) => live.setParams({ [path]: Number(e.currentTarget.value) })} /></label>;
        if (o.type === 'field') return <label key={o.id} class="row small">{label} <input type="text" value={String(live.params[`${o.id}.text`] ?? o.params.text ?? '')} onInput={(e) => live.setParams({ [`${o.id}.text`]: e.currentTarget.value })} /></label>;
        if (o.type === 'radio') {
          const opts = String(o.params.options ?? '').split(',').map((x) => x.trim()).filter(Boolean);
          return <div key={o.id} class="row wrap small" style={{ gap: '4px' }}>{label} {opts.map((t, i) => <button key={i} class={Math.round(v) === i ? 'blue' : ''} onClick={() => live.setParams({ [path]: i })}>{t}</button>)}</div>;
        }
        if (o.type === 'xypad') {
          const [x0, x1] = Array.isArray(o.params.xr) ? o.params.xr.map(Number) : [0, 1];
          const [y0, y1] = Array.isArray(o.params.yr) ? o.params.yr.map(Number) : [0, 1];
          return (
            <div key={o.id} class="col small">{label}
              <label class="row">X <input type="range" min={x0} max={x1} step={0.001} value={Number(live.params[`${o.id}.x`] ?? o.params.x ?? 0.5)} onInput={(e) => live.setParams({ [`${o.id}.x`]: Number(e.currentTarget.value) })} /></label>
              <label class="row">Y <input type="range" min={y0} max={y1} step={0.001} value={Number(live.params[`${o.id}.y`] ?? o.params.y ?? 0.5)} onInput={(e) => live.setParams({ [`${o.id}.y`]: Number(e.currentTarget.value) })} /></label>
            </div>
          );
        }
        return o.type === 'slider' ? (
          <label key={o.id} class="row small">{net}: {String(o.params.label ?? o.name)} <input type="range" min={Number(o.params.min ?? 0)} max={Number(o.params.max ?? 1)} step={0.001} value={v} onInput={(e) => live.setParams({ [path]: Number(e.currentTarget.value) })} /></label>
        ) : (
          <button key={o.id} class={v ? 'blue' : ''} onPointerDown={() => live.setParams({ [path]: o.params.mode === 'toggle' ? (v ? 0 : 1) : 1 })} onPointerUp={() => o.params.mode !== 'toggle' && live.setParams({ [path]: 0 })}>{net}: {String(o.params.label ?? o.name)}</button>
        );
      })}
    </div>
  );
}

function Operator(p: { onClose: () => void; onSetup: () => void }) {
  const [ok, setOk] = useState(false);
  const [set, setSet] = useState<boolean | null>(null);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const hw = useLive((h) => h?.hw);
  useEffect(() => {
    api('/api/operator').then((r) => setSet(r.set));
  }, []);
  const unlock = async () => {
    if (set === false) {
      if (pw.length < 6 || pw !== pw2) return toast('Choose a password of at least 6 characters and type it twice', 'warn');
      await api('/api/operator/set', { password: pw }).catch(errorToast);
      setOk(true);
      return;
    }
    const r = await api('/api/operator/check', { password: pw });
    if (r.ok) setOk(true);
    else toast('Wrong password', 'error');
  };
  if (!ok) {
    return (
      <Modal title={set === false ? 'Choose an operator password' : 'Operator'} onClose={p.onClose} actions={<><button onClick={p.onClose}>Close</button><button class="primary" onClick={unlock}>{set === false ? 'Save and open' : 'Open'}</button></>}>
        {set === false && <p class="muted">This computer has no operator password yet. It protects setup, outputs and quitting from visitors.</p>}
        <Field label="Password"><input type="password" value={pw} autoFocus onInput={(e) => setPw(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && unlock()} /></Field>
        {set === false && <Field label="Again"><input type="password" value={pw2} onInput={(e) => setPw2(e.currentTarget.value)} /></Field>}
      </Modal>
    );
  }
  const armed = !!hw?.armed;
  return (
    <Modal title="Operator" onClose={p.onClose}>
      <div class="col">
        <button class="blue" onClick={p.onSetup}>Set up displays and projectors…</button>
        <button onClick={() => api('/api/windows/command', { cmd: 'identify', seconds: 8 })}>Identify outputs</button>
        <button onClick={() => api('/api/session/reset', {}).then(() => toast('New visit started', 'ok'))}>Start a new visit</button>
        <div class="row">
          <button class={armed ? 'danger grow' : 'primary grow'} onClick={() => api(armed ? '/api/hw/disarm' : '/api/hw/arm', {}).catch(errorToast)}>{armed ? 'Switch hardware outputs off' : 'Arm hardware outputs'}</button>
          <span class={`pill ${armed ? 'red' : ''}`}>{armed ? 'ARMED' : 'safe'}</span>
        </div>
        <button onClick={() => api('/api/booth/clear', {}).then(() => toast('Visitor photos and videos deleted', 'ok'))}>Delete visitor photos and videos</button>
        <LiveControls />
        <button onClick={() => openWindow('/runner.html?w=home', { title: 'OpenExhibit Runner', width: 1100, height: 760, label: 'home' }).catch(errorToast)}>Runner home (exhibits, network, start-up)…</button>
        <button class="danger" onClick={async () => (await confirmBox('Quit the Runner?', 'All outputs close and hardware outputs switch off.', 'Quit', true)) && api('/api/runner/quit', {})}>Quit the Runner</button>
      </div>
      <p class="hint" style={{ marginTop: '10px' }}><kbd>F10</kbd> operator · <kbd>F12</kbd> hardware outputs off at once</p>
    </Modal>
  );
}

// ---------------------------------------------------------------- setup

function Setup(p: { engine: Engine; plan: any; onClose: () => void; reloadPlan: () => Promise<void> }) {
  const hello = useLive((h) => h);
  const doc = hello!.exhibit!;
  const inst = effectiveInstallation(doc, hello!.site);
  const mine: string[] = p.plan?.mine?.outputs ?? [];
  const [sel, setSel] = useState<string>(mine[0] ?? inst.outputs[0]?.id ?? '');
  const [mode, setMode] = useState<HandleMode>('corners');
  const [blendView, setBlendView] = useState(false);
  const [side, setSide] = useState<'right' | 'left'>('right');
  const [aligning, setAligning] = useState(false);
  const [slicing, setSlicing] = useState(false);
  const [sliceSel, setSliceSel] = useState('');
  // Slices being dragged are shown at once and saved when the handle is let go.
  const [draft, setDraft] = useState<Slice[] | null>(null);
  const o = inst.outputs.find((x) => x.id === sel);
  const oSlices = draft ?? o?.slices ?? [];
  const saveSlices = (list: Slice[]) => {
    setDraft(null);
    if (o) patchOutput(o.id, { slices: list.length ? list : (null as any) });
  };
  const changeSlice = (s: Slice, done: boolean) => {
    const list = oSlices.map((x) => (x.id === s.id ? s : x));
    if (done) saveSlices(list);
    else setDraft(list);
  };
  const nodes = inst.nodes;
  const byNode = nodes.map((n) => ({ node: n, outputs: inst.outputs.filter((x) => x.node === n.id || (!x.node && n === nodes[0])) }));
  const dpr = window.devicePixelRatio || 1;

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target as HTMLElement)?.closest?.('input,select,textarea')) p.onClose();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const pattern = (scope: 'content' | 'raster', pat: string | null) => {
    const target = scope === 'raster' ? sel : o ? screenOf(inst, o) : '*';
    api('/api/windows/command', { cmd: 'pattern', scope, pattern: pat, target: pat ? target : '*' });
  };

  // Handles are drawn over the selected output when it is in this window.
  const rects = p.engine.layout.kind === 'window' ? p.engine.layout.outputs : [];
  const here = rects.find((r) => r.id === sel);

  if (aligning) {
    return (
      <div data-ui>
        <CameraAlign inst={inst} screens={doc.screens} command={(msg) => api('/api/windows/command', msg)}
          onApply={(patches) => patches.forEach((x) => patchOutput(x.id, x.patch))} onClose={() => setAligning(false)} />
      </div>
    );
  }
  return (
    <div data-ui style={{ position: 'fixed', inset: 0, pointerEvents: 'none' }}>
      {here && o && !slicing && (
        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          <WarpHandles output={o} rect={here.rect} mode={mode} active
            onWarp={(warp: Warp) => patchOutput(o.id, { warp })} onMasks={(masks: Mask[]) => patchOutput(o.id, { masks })} />
        </div>
      )}
      {here && o && slicing && (
        <div style={{ position: 'absolute', inset: 0 }}>
          <SliceHandles slices={oSlices} rect={here.rect as [number, number, number, number]} selected={sliceSel || oSlices[0]?.id || ''} onSelect={setSliceSel} onChange={changeSlice} raster={o.resolution} />
        </div>
      )}
      <div class="card" style={{
        position: 'absolute', top: '12px', [side]: '12px', width: '420px', maxHeight: 'calc(100vh - 24px)', overflow: 'auto', pointerEvents: 'auto',
        boxShadow: '0 12px 40px #010409', fontSize: '12px',
      }}>
        <div class="row" style={{ marginBottom: '8px' }}>
          <h2 class="grow" style={{ margin: 0 }}>Setup</h2>
          <button class="icon ghost" title="Move panel" onClick={() => setSide(side === 'right' ? 'left' : 'right')}>⇄</button>
          <button class="primary" onClick={p.onClose}>Done</button>
        </div>
        <p class="hint">Changes are saved for this site at once and reach every computer of the installation. The exhibit itself is not changed.</p>
        <Section title="Outputs">
          {byNode.map(({ node, outputs }) => (
            <div key={node.id} style={{ marginBottom: '6px' }}>
              <div class="small muted">{node.name}{node.id === hello?.node ? ' · this computer' : ''}</div>
              <div class="list">
                {outputs.map((x) => (
                  <div key={x.id} class={`item${x.id === sel ? ' selected' : ''}`} onClick={() => setSel(x.id)}>
                    <span class="grow">{x.name}</span>
                    <span class="small muted">{x.resolution[0]}×{x.resolution[1]}</span>
                    {mine.includes(x.id) ? <span class="pill green">here</span> : <span class="pill">{x.display.monitor || (x.display.index >= 0 ? `display ${x.display.index + 1}` : 'window')}</span>}
                  </div>
                ))}
              </div>
            </div>
          ))}
          <div class="row wrap">
            <button onClick={() => api('/api/windows/command', { cmd: 'identify', seconds: 8 })}>Identify all</button>
            <button onClick={() => setAligning(true)} title="Align projectors on a flat screen with a camera">Camera alignment…</button>
            <button onClick={() => api('/api/windows/rebuild', {}).then(p.reloadPlan)}>Reopen windows</button>
          </div>
        </Section>
        {o && (
          <>
            <div class="row wrap" style={{ margin: '8px 0' }}>
              <button class={slicing ? 'on' : ''} title="Projection mapping with slices of the content" onClick={() => setSlicing(!slicing)}>{slicing ? 'Done with slices' : `Slices (${o.slices?.length ?? 0})…`}</button>
            </div>
            {slicing && (
              <div class="card" style={{ marginBottom: '8px' }}>
                <SliceList output={{ ...o, slices: oSlices }} selected={sliceSel || oSlices[0]?.id || ''} onSelect={setSliceSel} onSlices={saveSlices} />
                {oSlices.find((s) => s.id === (sliceSel || oSlices[0]?.id)) && (
                  <SlicePanel slice={oSlices.find((s) => s.id === (sliceSel || oSlices[0]?.id))!} output={o} screens={doc.screens} tool="warp" onTool={() => {}}
                    onChange={(patch) => { const cur = oSlices.find((s) => s.id === (sliceSel || oSlices[0]?.id))!; changeSlice({ ...cur, ...patch }, true); }} />
                )}
              </div>
            )}
            <div class="row wrap" style={{ margin: '8px 0', display: slicing ? 'none' : undefined }}>
              <span class="small muted">Drag:</span>
              {(['corners', 'grid', 'mask', 'none'] as HandleMode[]).map((m) => (
                <button key={m} class={mode === m ? 'on' : ''} onClick={() => setMode(m)}>{m === 'corners' ? 'Corners' : m === 'grid' ? 'Grid' : m === 'mask' ? 'Mask' : 'Nothing'}</button>
              ))}
            </div>
            {!here && <p class="hint warn">This output is on another display or computer: its settings change here, and its handles appear in its own window.</p>}
            <OutputPanel
              output={o} inst={inst} doc={doc} monitors={o.node === hello?.node || !o.node ? p.plan?.monitors : undefined} site
              onPatch={(patch) => patchOutput(o.id, patch)}
              onPattern={pattern}
              blendView={blendView}
              onBlendView={(on) => { setBlendView(on); api('/api/windows/command', { cmd: 'blendview', on, target: o.id }); }}
            />
            <button class="danger" style={{ marginTop: '8px' }} onClick={async () => {
              if (await confirmBox('Forget this site’s calibration for this output?', 'It goes back to the settings in the exhibit.', 'Reset', true)) {
                const keys: (keyof Output)[] = ['warp', 'blend', 'masks', 'color', 'display', 'source', 'resolution', 'rotation', 'flipX', 'flipY', 'node', 'touch', 'audio', 'name', 'kind', 'slices', 'liveMask'];
                patchOutput(o.id, Object.fromEntries(keys.map((k) => [k, null])) as any);
              }
            }}>Reset to the exhibit's settings</button>
          </>
        )}
        <p class="hint" style={{ marginTop: '10px' }}>{dpr !== 1 ? `Display scaling ${dpr}× · ` : ''}{Math.round(p.engine.currentFps)} fps</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- home window

function Home() {
  const hello = useLive((h) => h);
  const [info, setInfo] = useState<any>(null);
  const [cluster, setCluster] = useState<any>(null);
  const [installed, setInstalled] = useState<any>({ installed: [], recent: [] });
  const [autostart, setAutostart] = useState(false);
  const [joinUrl, setJoinUrl] = useState('');
  const [code, setCode] = useState('');
  const [pairing, setPairing] = useState('');
  const [log, setLog] = useState<any[]>([]);

  const refresh = async () => {
    setInfo(await api('/api/info'));
    setCluster(await api('/api/cluster'));
    setInstalled(await api('/api/runner/installed'));
    setLog((await api('/api/log')).log);
  };
  useEffect(() => {
    refresh().catch(errorToast);
    const t = setInterval(() => refresh().catch(() => {}), 4000);
    const off = live.on('log', (m) => setLog((l) => [...l.slice(-200), m.entry]));
    return () => {
      clearInterval(t);
      off();
    };
  }, []);

  const open = async (path?: string) => {
    const p = path ?? (await dialog({ kind: 'open', title: 'Open an exhibit package (.oex) or exhibit.json', filters: [{ name: 'Exhibit', ext: ['oex', 'json'] }] }))[0];
    if (!p) return;
    try {
      const r = await api('/api/runner/open', { path: p });
      toast(`Playing ${r.title}`, 'ok');
      refresh();
    } catch (e) {
      errorToast(e);
    }
  };
  const ex = info?.exhibit;
  const doc = hello?.exhibit;
  const node = info?.node ?? {};
  return (
    <div style={{ height: '100%', overflow: 'auto', padding: '24px', maxWidth: '1100px', margin: '0 auto' }}>
      <div class="row" style={{ marginBottom: '16px' }}>
        <img src="/icon.svg" width="40" height="40" />
        <div class="grow">
          <h1 style={{ margin: 0 }}>OpenExhibit Runner</h1>
          <div class="muted small">version {info?.version} · {node.name} · {info?.addresses?.join(', ') || 'no network'} · port {info?.port}</div>
        </div>
        <button onClick={() => open()}>Open exhibit…</button>
      </div>
      <div class="grid2" style={{ alignItems: 'start' }}>
        <div class="col">
          <div class="card">
            <h3>Playing</h3>
            {ex ? (
              <>
                <h2>{ex.title}</h2>
                <div class="small muted">{doc?.installation?.outputs?.length ?? 0} outputs · revision {String(ex.revision).slice(0, 10)}</div>
                <div class="row wrap" style={{ marginTop: '8px' }}>
                  <button class="blue" onClick={() => api('/api/windows/command', { cmd: 'setup', open: true })}>Set up displays…</button>
                  <button onClick={() => api('/api/windows/rebuild', {})}>Reopen output windows</button>
                  <button onClick={() => api('/api/session/reset', {})}>New visit</button>
                  {ex.package && (installed.installed.find((x: any) => x.id === ex.id)?.versions ?? 0) > 1 && (
                    <button onClick={() => api('/api/runner/rollback', { id: ex.id }).then(() => toast('Back to the previous version', 'ok')).then(refresh).catch(errorToast)}>Previous version</button>
                  )}
                </div>
              </>
            ) : <Empty>No exhibit yet. Open a package exported from Studio, or send one from Studio over the network.</Empty>}
          </div>
          <div class="card">
            <h3>Exhibits on this computer</h3>
            <div class="list">
              {installed.installed.map((x: any) => (
                <div key={x.id} class="item" onClick={() => open(x.dir)}>
                  <span class="grow">{x.title || x.id}</span>
                  <span class="small muted">{x.versions} version{x.versions === 1 ? '' : 's'}</span>
                </div>
              ))}
              {installed.recent.map((x: any) => (
                <div key={x.dir} class="item" onClick={() => open(x.dir)}>
                  <span class="grow">{x.title}</span>
                  <span class="small muted" title={x.dir}>folder</span>
                </div>
              ))}
              {!installed.installed.length && !installed.recent.length && <span class="muted small">None yet.</span>}
            </div>
          </div>
          <div class="card">
            <h3>Start-up</h3>
            <Check value={autostart} onChange={async (v) => {
              const path = ex?.package || ex?.dir;
              if (!path) return toast('Open an exhibit first', 'warn');
              try {
                await api('/api/runner/autostart', { enabled: v, path, kiosk: true });
                setAutostart(v);
                toast(v ? 'This exhibit starts in kiosk mode when this user logs in' : 'Start at login switched off', 'ok');
              } catch (e) { errorToast(e); }
            }} label="Play this exhibit in kiosk mode when this computer starts (user login)" />
            <p class="hint">Set the computer to log this user in automatically and to never sleep. In kiosk mode only the operator password (F10) gets visitors out.</p>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <h3>This computer in the installation</h3>
            <div class="grid2">
              <Field label="Name"><Text value={node.name ?? ''} onChange={(name) => api('/api/site/node', { name }).then(refresh)} /></Field>
              <Field label="Plays">
                <Select value={node.node ?? 'pc1'} onChange={(n) => api('/api/site/node', { node: n }).then(refresh)} options={(doc?.installation?.nodes ?? [{ id: node.node ?? 'pc1', name: node.node ?? 'pc1' }]).map((n: any) => [n.id, n.name] as [string, string])} />
              </Field>
              <Field label="Role">
                <Select value={node.role ?? 'auto'} onChange={(role) => api('/api/site/node', { role }).then(refresh)} options={[['auto', 'Automatic (first computer leads)'], ['leader', 'Main computer'], ['follower', 'Follows the main computer']]} />
              </Field>
              <Field label="Main computer address"><Text value={node.leader ?? ''} placeholder="found automatically" onChange={(leader) => api('/api/site/node', { leader }).then(refresh)} /></Field>
            </div>
          </div>
          <div class="card">
            <h3>Network</h3>
            <div class="row" style={{ marginBottom: '6px' }}>
              <span class={`pill ${cluster?.role === 'follower' ? 'blue' : cluster?.role === 'leader' ? 'green' : ''}`}>{cluster?.role === 'follower' ? 'Following' : cluster?.role === 'leader' ? 'Main computer' : 'On its own'}</span>
              {cluster?.role === 'follower' && <span class="small muted">{cluster.leader} · round trip {cluster.rtt?.toFixed?.(1)} ms · clock offset {cluster.offset?.toFixed?.(1)} ms</span>}
            </div>
            {cluster?.followers?.length > 0 && (
              <div class="list">{cluster.followers.map((f: any) => <div key={f.machine} class="item"><span class="grow">{f.name}</span><span class="pill">{f.node}</span></div>)}</div>
            )}
            <Section title="Computers found on the network" open={true}>
              <div class="list">
                {(cluster?.peers ?? []).map((p: any) => (
                  <div key={p.machine} class="item" onClick={() => setJoinUrl(p.url.replace('http://', ''))}>
                    <span class="grow">{p.name} <span class="small muted">{p.mode} · {p.title || 'no exhibit'}</span></span>
                    {p.leader && <span class="pill green">main</span>}
                  </div>
                ))}
                {!cluster?.peers?.length && <span class="small muted">None yet (they appear within a few seconds).</span>}
              </div>
            </Section>
            <div class="grid2">
              <div>
                <button onClick={async () => setPairing((await api('/api/cluster/pairing', {})).code)}>Show pairing code</button>
                {pairing && <div style={{ fontSize: '28px', fontWeight: 700, letterSpacing: '4px', marginTop: '6px' }}>{pairing}</div>}
                <p class="hint">On the main computer: show the code, then type it on each other computer (and in Studio to send exhibits).</p>
              </div>
              <div>
                <Field label="Join main computer at"><Text value={joinUrl} onChange={setJoinUrl} placeholder="192.168.1.20:8790" live /></Field>
                <Field label="Pairing code"><Text value={code} onChange={setCode} live /></Field>
                <button class="primary" onClick={() => api('/api/cluster/join', { url: joinUrl, code }).then(() => toast('Joined the installation', 'ok')).then(refresh).catch(errorToast)}>Join</button>
                {cluster?.role === 'follower' && <button onClick={() => api('/api/cluster/leave', {}).then(refresh)}>Leave</button>}
              </div>
            </div>
          </div>
          <div class="card">
            <h3>Log</h3>
            <div style={{ maxHeight: '220px', overflow: 'auto', fontSize: '11px' }}>
              {log.slice().reverse().map((l, i) => <div key={i} class={l.level === 'error' ? 'bad' : l.level === 'warn' ? 'warn' : 'muted'}>{new Date(l.at).toLocaleTimeString()} {l.text}</div>)}
            </div>
          </div>
        </div>
      </div>
      <Toasts />
      <Dialogs />
    </div>
  );
}

render(label === 'home' ? <Home /> : <OutputWindow />, document.getElementById('app')!);
