// Nodes: build live visuals and logic from operators wired together — textures (TOP), channels
// (CHOP), geometry (SOP), text and scripts (DAT), materials (MAT) and components (COMP). Every
// operator shows its result; parameters can be expressions or follow channels; perform mode shows
// the output with its panel controls. A network plays in scenes (node layer) and mixer clips.

import '../../styles/live.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Network, Op } from '../../shared/model';
import { Engine } from '../../engine/engine';
import { OPS, FAMILY_COLOR, runtimeFor, setNodesBridge, noteControl, PANEL_TYPES, type NetworkRuntime } from '../../engine/nodes';
import { makeLayer, makeScene } from '../../shared/defs';
import { Fader, Knob, useLiveParams, Learnable } from '../../ui/livekit';
import { Modal, Select, Field, Check, toast, confirmBox, promptBox } from '../../ui/kit';
import { doc, update, live, coreState, sceneId } from '../state';
import { NetworkEditor, viewList, viewsVersion } from './editor';
import { ParamPanel } from './params';
import { PaletteDialog } from './palette';
import { STARTERS, finishStarter, currentNet, netId, netPath, netSel, levelOps, makeOp, updateNet, allOps } from './model';

/** MIDI/OSC values seen by the core, for MIDI / OSC In CHOPs. */
const controlsSeen: Record<string, number> = {};
live.on('ctl', (m) => {
  controlsSeen[m.id] = m.value;
  noteControl(m.id, m.value);
});

export function NodesWorkspace() {
  useLiveParams(live);
  const nets = doc.value?.networks ?? [];
  const [newOpen, setNewOpen] = useState(!nets.length);
  const net = currentNet();
  if (!net) {
    return (
      <div class="empty" style={{ maxWidth: '680px', margin: '40px auto', textAlign: 'left' }}>
        <h2>Node networks</h2>
        <p>Build live visuals and exhibit logic by wiring operators: textures (TOP), channels (CHOP), geometry (SOP), text and scripts (DAT), materials (MAT) and components (COMP). Every operator shows its result as you work.</p>
        <p>A network shows in scenes (a <b>node network</b> layer), in the Mixer as a clip, and can drive the exhibit's variables, events and hardware.</p>
        <button class="primary" onClick={() => setNewOpen(true)}>New network…</button>
        {newOpen && <NewNetwork onClose={() => setNewOpen(false)} />}
      </div>
    );
  }
  return <NodesHost net={net} />;
}

/**
 * One renderer for every network: switching networks in the editor keeps them running (scripts
 * do not start again, ports and connections stay open). The editor of a network is rebuilt.
 */
function NodesHost(p: { net: Network }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const e = new Engine(canvas.current!, null, { editing: false, params: () => live.params });
    e.clock = live.clock;
    e.setExhibit(doc.value, {});
    // This editor is the main renderer in Studio: networks here talk to the exhibit.
    setNodesBridge(e.liveRenderer, {
      primary: true,
      always: true,
      vars: () => coreState.value.state?.vars ?? {},
      channels: () => live.channels,
      setVar: (name, value) => live.act([{ type: 'set', var: name, value: { value } }]),
      emit: (name, value) => live.event('event', name, '', value),
      output: (channel, value) => live.act([{ type: 'output', channel, value: { value } }]),
      setParam: (path, value) => live.setParams({ [path]: value }),
      controls: () => controlsSeen,
      act: (actions) => live.act(actions),
    });
    engine.current = e;
    e.start();
    setReady(true);
    return () => {
      e.dispose();
      engine.current = null;
    };
  }, []);
  useEffect(() => engine.current?.setExhibit(doc.value, {}), [doc.value]);
  return (
    <div class="nodesws">
      <canvas ref={canvas} class="ws-underlay" />
      {ready && <Nodes key={p.net.id} net={p.net} engine={engine} />}
    </div>
  );
}

function NewNetwork(p: { onClose: () => void }) {
  const make = (id: string) => {
    const s = STARTERS.find((x) => x.id === id)!;
    const n = finishStarter(s.make());
    update((d) => void (d.networks ??= []).push(n));
    netId.value = n.id;
    netPath.value = [];
    netSel.value = [];
    p.onClose();
  };
  return (
    <Modal title="New network" onClose={p.onClose} wide>
      <div class="grid3">
        {STARTERS.map((s) => (
          <button key={s.id} class="card" style={{ textAlign: 'left' }} onClick={() => make(s.id)}>
            <b>{s.name}</b>
            <div class="small muted" style={{ marginTop: '4px' }}>{s.help}</div>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function Nodes(p: { net: Network; engine: { current: Engine | null } }) {
  const net = p.net;
  const engine = p.engine;
  const [create, setCreate] = useState<null | { at: [number, number]; from?: string }>(null);
  const [textport, setTextport] = useState(false);
  const [perform, setPerform] = useState(false);
  const [background, setBackground] = useState(false);
  const [showOn, setShowOn] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [, tick] = useState(0);
  const rt = (): NetworkRuntime | null => (engine.current ? runtimeFor(engine.current.liveRenderer, net.id) : null);

  // The editor's tile previews, and a redraw of the panels ten times a second.
  useEffect(() => {
    const e = engine.current!;
    let lastV = -1;
    const t = setInterval(() => {
      const v = viewsVersion();
      if (v !== lastV) {
        lastV = v;
        e.setLayout({ kind: 'views', views: viewList(), background: 0x0d1117 });
      }
      tick((n) => (n + 1) % 1000);
    }, 100);
    return () => clearInterval(t);
  }, []);

  const sel = netSel.value;
  const ops = levelOps(net, netPath.value);
  const run = rt();

  const addOp = (type: string) => {
    if (!create) return;
    const [x, y] = create.at;
    const from = create.from;
    updateNet(net.id, (n) => {
      const list = levelOps(n, netPath.value);
      const op = makeOp(type, list, Math.round(x / 4) * 4, Math.round(y / 4) * 4);
      const src = from ? list.find((o) => o.id === from) : undefined;
      if (src && (OPS[type]?.inputs[1] ?? 0) > 0) {
        op.inputs = [src.id];
        if (Math.abs(op.x - src.x) < 10 && Math.abs(op.y - src.y) < 10) op.x = src.x + 180;
      }
      if (op.family === 'TOP' && !list.some((o) => o.family === 'TOP' && o.flags?.display) && netPath.value.length === 0) op.flags = { display: true };
      list.push(op);
      netSel.value = [op.id];
    });
    setCreate(null);
  };

  return (
    <>
      <div class="mix-top nodes-top">
        <Select value={net.id} onChange={(id) => { netId.value = id; netPath.value = []; netSel.value = []; }} options={(doc.value?.networks ?? []).map((n) => [n.id, n.name] as [string, string])} />
        <button class="icon ghost" title="New network" onClick={() => setNewOpen(true)}>+</button>
        <button class="ghost" title="Components to drop into this network: built in and saved on this computer" onClick={() => setPaletteOpen(true)}>Palette</button>
        <button class="icon ghost" title="Rename" onClick={async () => { const n = await promptBox('Network name', net.name); if (n) updateNet(net.id, (x) => void (x.name = n)); }}>✎</button>
        <button class="icon ghost" title="Delete this network" onClick={async () => { if (await confirmBox(`Delete ${net.name}?`, 'Layers and clips that show it will be empty.', 'Delete', true)) { update((d) => void (d.networks = d.networks!.filter((x) => x.id !== net.id))); netId.value = ''; } }}>🗑</button>
        <span class="sep" />
        <div class="pathbar">
          <button class="ghost small" onClick={() => (netPath.value = [])}>/{net.name}</button>
          {netPath.value.map((id, i) => {
            const o = levelOps(net, netPath.value.slice(0, i)).find((x) => x.id === id);
            return <button key={id} class="ghost small" onClick={() => (netPath.value = netPath.value.slice(0, i + 1))}>/{o?.name ?? '?'}</button>;
          })}
        </div>
        <span class="spacer" />
        <span class="small muted">{net.resolution[0]}×{net.resolution[1]}</span>
        <button class="ghost" title="Show the display operator behind the network" onClick={() => setBackground(!background)}>{background ? '◼ Background' : '◻ Background'}</button>
        <button class="ghost" title="Log and JavaScript console (the textport)" onClick={() => setTextport(!textport)}>{textport ? '▾ Textport' : '▸ Textport'}</button>
        <button class="ghost" title="Show this network on a screen" onClick={() => setShowOn(true)}>Show on a screen…</button>
        <button class="blue" title="The output and its panel controls, full size (Esc to come back)" onClick={() => setPerform(true)}>▶ Perform</button>
      </div>
      <div class="nodes-main">
        <NetworkEditor net={net} engine={() => engine.current} rt={rt} onCreate={(at, from) => setCreate({ at, from })} background={background} />
        <aside class="nodes-side">
          {sel.length === 1 ? <ParamPanel net={net} opId={sel[0]} rt={rt} /> : <NetworkPanel net={net} count={sel.length} />}
        </aside>
      </div>
      <div class="nodes-bottom">
        <TimelineBar rt={run} fps={engine.current?.currentFps ?? 0} />
        {textport && <Textport net={net} rt={run} />}
      </div>
      {create && <CreateDialog onPick={addOp} onClose={() => setCreate(null)} from={create.from ? ops.find((o) => o.id === create.from) : undefined} />}
      {perform && <Perform net={net} onClose={() => setPerform(false)} engine={engine.current} />}
      {showOn && <ShowOnScreen net={net} onClose={() => setShowOn(false)} />}
      {newOpen && <NewNetwork onClose={() => setNewOpen(false)} />}
      {paletteOpen && <PaletteDialog net={net} onClose={() => setPaletteOpen(false)} />}
    </>
  );
}

function NetworkPanel(p: { net: Network; count: number }) {
  const n = p.net;
  const tops = n.ops.filter((o) => o.family === 'TOP');
  return (
    <div>
      <h3>{n.name}</h3>
      {p.count > 1 && <p class="small muted">{p.count} operators selected.</p>}
      <div class="grid2">
        <Field label="Width"><input type="number" value={n.resolution[0]} min={16} max={8192} onChange={(e) => updateNet(n.id, (x) => void (x.resolution = [Math.max(16, Number(e.currentTarget.value) || 1280), x.resolution[1]]))} /></Field>
        <Field label="Height"><input type="number" value={n.resolution[1]} min={16} max={8192} onChange={(e) => updateNet(n.id, (x) => void (x.resolution = [x.resolution[0], Math.max(16, Number(e.currentTarget.value) || 720)]))} /></Field>
      </div>
      <Field label="Output (shown by layers and clips)">
        <Select value={n.output ?? ''} onChange={(output) => updateNet(n.id, (x) => void (x.output = output || undefined))} options={[['', 'The display-flagged TOP'], ...tops.map((o) => [o.id, o.name] as [string, string])]} />
      </Field>
      <h3 style={{ marginTop: '12px' }}>Keys</h3>
      <table class="small keys">
        <tbody>
          {[['Tab', 'Add an operator (wired after the selected one)'], ['Drag an output', 'Wire to an input (or to empty space: add)'], ['Delete', 'Remove selected operators or wire'],
            ['Ctrl+C / V / D', 'Copy, paste, duplicate'], ['D · B · L', 'Display, bypass, lock flags'], ['I / U', 'Into a Base COMP / back up'], ['H', 'Show everything'],
            ['Wheel · middle drag', 'Zoom · pan'], ['Right-click a parameter', 'Expression, bind to a channel, reset'], ['Double-click a viewer', 'Viewer on/off']].map(([k, v]) => (
            <tr key={k}><td><kbd>{k}</kbd></td><td class="muted">{v}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CreateDialog(p: { onPick: (type: string) => void; onClose: () => void; from?: Op }) {
  const fams = ['TOP', 'CHOP', 'SOP', 'POP', 'DAT', 'MAT', 'COMP'] as const;
  const [fam, setFam] = useState<(typeof fams)[number]>(p.from?.family && p.from.family !== 'COMP' ? p.from.family : 'TOP');
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const all = Object.values(OPS);
  const list = q ? all.filter((d) => `${d.label} ${d.type} ${d.group} ${d.help}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => Number(!`${a.label} ${a.type}`.toLowerCase().includes(q.toLowerCase())) - Number(!`${b.label} ${b.type}`.toLowerCase().includes(q.toLowerCase()))) : all.filter((d) => d.family === fam);
  const groups = [...new Set(list.map((d) => (q ? d.family : d.group)))];
  return (
    <div class="modal-back" onPointerDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div class="opcreate" onKeyDown={(e) => { if (e.key === 'Escape') p.onClose(); if (e.key === 'Enter' && list.length) p.onPick(list[0].type); }}>
        <div class="row" style={{ gap: '2px', marginBottom: '6px' }}>
          {fams.map((f) => (
            <button key={f} class={`famtab${fam === f && !q ? ' on' : ''}`} style={{ '--fam': FAMILY_COLOR[f] } as any} onClick={() => { setFam(f); setQ(''); input.current?.focus(); }}>{f}</button>
          ))}
          <input ref={input} type="search" placeholder="Type to find any operator" value={q} onInput={(e) => setQ(e.currentTarget.value)} style={{ marginLeft: '8px' }} />
        </div>
        <div class="opgrid">
          {groups.map((g) => (
            <div key={g} class="opgroup">
              <div class="bgroup">{g}</div>
              {list.filter((d) => (q ? d.family : d.group) === g).map((d) => (
                <button key={d.type} class="opbtn" style={{ '--fam': FAMILY_COLOR[d.family] } as any} title={d.help} onClick={() => p.onPick(d.type)}>{d.label}</button>
              ))}
            </div>
          ))}
        </div>
        <div class="small muted" style={{ marginTop: '6px' }}>{p.from ? `Wires after ${p.from.name}. ` : ''}Enter adds the first match · Esc closes</div>
      </div>
    </div>
  );
}

function TimelineBar(p: { rt: NetworkRuntime | null; fps: number }) {
  const rt = p.rt;
  return (
    <div class="timebar">
      <button class="icon ghost" title={rt?.paused ? 'Cook again' : 'Pause cooking (this editor only)'} onClick={() => { if (rt) rt.paused = !rt.paused; }}>{rt?.paused ? '▶' : '❚❚'}</button>
      <span class="small">time <b>{(rt?.time ?? 0).toFixed(2)}</b> s</span>
      <span class="small">frame <b>{rt?.frame ?? 0}</b></span>
      <span class="small muted">{Math.round(p.fps)} fps</span>
      <span class="spacer" />
      <span class="small muted">The show clock drives every network, so all outputs and computers stay in step.</span>
    </div>
  );
}

function Textport(p: { net: Network; rt: NetworkRuntime | null }) {
  const [line, setLine] = useState('');
  const [hist, setHist] = useState<string[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const logs = p.rt?.log ?? [];
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [logs.length]);
  return (
    <div class="textport">
      <div ref={box} class="tlog">
        {logs.slice(-200).map((l, i) => <div key={i} class={l.level === 'error' ? 'bad' : ''}><span class="muted">{l.at.toFixed(1)}s {l.op}:</span> {l.text}</div>)}
        {hist.map((h, i) => <div key={`h${i}`} class="muted">{h}</div>)}
      </div>
      <input type="text" class="tin" placeholder={"JavaScript: op('noise1').par.period, op('lfo1')['chan1'], exhibit.emit('hello') …"} value={line}
        onInput={(e) => setLine(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !line.trim()) return;
          try {
            const v = p.rt?.run(line);
            setHist((h) => [...h.slice(-50), `> ${line}`, `  ${typeof v === 'object' ? JSON.stringify(v)?.slice(0, 300) : String(v)}`]);
          } catch (err) {
            setHist((h) => [...h.slice(-50), `> ${line}`, `  ✗ ${(err as Error).message}`]);
          }
          setLine('');
        }} />
    </div>
  );
}

/** Perform mode: the network's output with its panel controls (sliders and buttons), full size. */
function Perform(p: { net: Network; onClose: () => void; engine: Engine | null }) {
  const hole = useRef<HTMLDivElement>(null);
  const prevLayout = useRef<any>(null);
  useEffect(() => {
    const e = p.engine;
    if (!e || !hole.current) return;
    prevLayout.current = e.layout;
    const id = setInterval(() => e.setLayout({ kind: 'views', views: [{ el: hole.current!, source: { network: p.net.id } }], background: 0x000000 }), 100);
    const k = (ev: KeyboardEvent) => ev.key === 'Escape' && p.onClose();
    window.addEventListener('keydown', k);
    return () => {
      clearInterval(id);
      window.removeEventListener('keydown', k);
      e.setLayout({ kind: 'views', views: viewList(), background: 0x0d1117 });
    };
  }, []);
  // Panels inside components count too; their labels can be expressions (parent().par.Label).
  const panels = allOps(p.net).filter((o) => PANEL_TYPES.includes(o.type));
  const rt = p.engine ? runtimeFor(p.engine.liveRenderer, p.net.id) : null;
  const shown = (o: Op): Op => {
    const v = rt?.paramValues(o);
    return v && v.label !== o.params.label ? { ...o, params: { ...o.params, label: v.label } } : o;
  };
  return (
    <div class="perform">
      <div ref={hole} class="perform-hole" />
      <div class="perform-side">
        <div class="row"><b class="grow">{p.net.name}</b><button onClick={p.onClose}>Esc · Back</button></div>
        {!panels.length && <p class="small muted">Add panel COMPs (Slider, Button, Knob, XY Pad, Field, Radio Buttons) to the network: they appear here, and on the Runner's operator panel, as live controls you can map to MIDI.</p>}
        {panels.map((o) => <PanelControl key={o.id} op={shown(o)} rev={live.paramsRev} />)}
      </div>
    </div>
  );
}

/** One panel COMP as a control; `rev` (the live values' revision) redraws it when they change. */
export function PanelControl(p: { op: Op; rev?: number }) {
  const o = p.op;
  const path = `${o.id}.value`;
  const v = Number(live.params[path] ?? o.params.value ?? 0);
  const label = String(o.params.label ?? o.name);
  const mapped = doc.value?.controls ?? [];
  if (o.type === 'knob') {
    const min = Number(o.params.min ?? 0), max = Number(o.params.max ?? 1);
    return (
      <Learnable target={{ kind: 'param', param: path, min, max, label }} mapped={mapped} class="row">
        <Knob value={v} min={min} max={max} size={44} label={`${label} ${v.toFixed(2)}`} onChange={(x) => live.setParams({ [path]: Math.round(x * 1000) / 1000 })} />
      </Learnable>
    );
  }
  if (o.type === 'xypad') return <XYPad op={o} label={label} />;
  if (o.type === 'field') {
    const tp = `${o.id}.text`;
    return (
      <label class="col small">{label}
        <input type="text" value={String(live.params[tp] ?? o.params.text ?? '')} onInput={(e) => live.setParams({ [tp]: e.currentTarget.value })} />
      </label>
    );
  }
  if (o.type === 'radio') {
    const opts = String(o.params.options ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    return (
      <div class="col small">{label}
        <div class="row wrap" style={{ gap: '4px' }}>
          {opts.map((t, i) => (
            <Learnable key={i} target={{ kind: 'actions', actions: [{ type: 'param', param: path, value: { value: i } }], label: `${label}: ${t}` }} mapped={mapped}>
              <button class={Math.round(v) === i ? 'blue' : ''} onClick={() => live.setParams({ [path]: i })}>{t}</button>
            </Learnable>
          ))}
        </div>
      </div>
    );
  }
  if (o.type === 'slider') {
    const min = Number(o.params.min ?? 0), max = Number(o.params.max ?? 1);
    return (
      <Learnable target={{ kind: 'param', param: path, min, max, label: String(o.params.label ?? o.name) }} mapped={doc.value?.controls ?? []}>
        <Fader value={v} min={min} max={max} label={`${o.params.label ?? o.name} ${v.toFixed(2)}`} onChange={(x) => live.setParams({ [path]: Math.round(x * 1000) / 1000 })} />
      </Learnable>
    );
  }
  const toggle = o.params.mode === 'toggle';
  return (
    <Learnable target={{ kind: 'param', param: path, min: 0, max: 1, label: String(o.params.label ?? o.name), mode: toggle ? 'toggle' : 'press' }} mapped={doc.value?.controls ?? []}>
      <button class={v ? 'blue' : ''} style={{ width: '100%' }}
        onPointerDown={() => live.setParams({ [path]: toggle ? (v ? 0 : 1) : 1 })}
        onPointerUp={() => { if (!toggle) live.setParams({ [path]: 0 }); }}>{String(o.params.label ?? o.name)}</button>
    </Learnable>
  );
}

/** A square to drag a point in: live values <id>.x and <id>.y in the pad's ranges. */
function XYPad(p: { op: Op; label: string }) {
  const o = p.op;
  const [x0, x1] = Array.isArray(o.params.xr) ? o.params.xr.map(Number) : [0, 1];
  const [y0, y1] = Array.isArray(o.params.yr) ? o.params.yr.map(Number) : [0, 1];
  const x = Number(live.params[`${o.id}.x`] ?? o.params.x ?? 0.5), y = Number(live.params[`${o.id}.y`] ?? o.params.y ?? 0.5);
  const fx = (x - x0) / (x1 - x0 || 1), fy = (y - y0) / (y1 - y0 || 1);
  const set = (e: PointerEvent, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const kx = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), ky = Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height));
    live.setParams({ [`${o.id}.x`]: Math.round((x0 + kx * (x1 - x0)) * 1000) / 1000, [`${o.id}.y`]: Math.round((y0 + ky * (y1 - y0)) * 1000) / 1000 });
  };
  return (
    <div class="col small">{p.label} <span class="muted">{x.toFixed(2)}, {y.toFixed(2)}</span>
      <div class="xypad" onPointerDown={(e) => {
        const el = e.currentTarget as HTMLElement;
        el.setPointerCapture(e.pointerId);
        set(e as any, el);
        const mv = (ev: PointerEvent) => set(ev, el);
        const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); };
        el.addEventListener('pointermove', mv);
        el.addEventListener('pointerup', up);
      }}>
        <span class="xydot" style={{ left: `${Math.min(1, Math.max(0, fx)) * 100}%`, bottom: `${Math.min(1, Math.max(0, fy)) * 100}%` }} />
      </div>
    </div>
  );
}

function ShowOnScreen(p: { net: Network; onClose: () => void }) {
  const d = doc.value!;
  const [screen, setScreen] = useState(d.screens[0]?.id ?? '');
  const [start, setStart] = useState(true);
  const go = () => {
    const s = d.screens.find((x) => x.id === screen);
    if (!s) return;
    const scene = makeScene(`${p.net.name} on ${s.name}`, s.width, s.height, '#000000');
    const layer = makeLayer('nodes', 0, 0);
    layer.name = p.net.name;
    layer.w = s.width;
    layer.h = s.height;
    layer.props = { network: p.net.id, op: '', fit: 'contain' };
    scene.layers.push(layer);
    update((x) => {
      x.scenes.push(scene);
      if (start) {
        const sc = x.screens.find((y) => y.id === screen);
        if (sc) sc.start = scene.id;
      }
    });
    sceneId.value = scene.id;
    toast(`${p.net.name} now shows on ${s.name}.`, 'ok');
    p.onClose();
  };
  return (
    <Modal title="Show on a screen" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={go}>Add</button></>}>
      <p class="small muted">Adds a scene with a full-size node layer showing “{p.net.name}”.</p>
      <Field label="Screen"><Select value={screen} onChange={setScreen} options={d.screens.map((s) => [s.id, `${s.name} (${s.width}×${s.height})`] as [string, string])} /></Field>
      <Check value={start} onChange={setStart} label="Make it the screen's start scene" />
    </Modal>
  );
}
