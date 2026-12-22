// DMX lights (the Mapping workspace's sixth step): LED strips, bars, matrices and lights placed on
// a picture — a mixer composition, a screen, an output or a node network — take their colours from
// it and go out over Art-Net or sACN. Fixture types say how many pixels a light has, the channels
// of each and how they are wired; each light gets a universe and first channel, and pixels that do
// not fit in a universe continue in the next. (A cleanroom take on a media server's DMX pixel
// mapping, in this app's own look.) The page that runs the exhibit sends the channels; here they are
// worked out the same way to show the lights' colours and a universe's channels.

import '../styles/live.css';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { DmxFixture, DmxOutput, Exhibit, FixtureChannel, FixtureType, Lighting } from '../shared/model';
import { newId } from '../shared/model';
import { Engine } from '../engine/engine';
import { api } from '../shared/api';
import { Field, Num, Select, Text, Check, Range, Modal, Empty, confirmBox } from '../ui/kit';
import { useFrame } from '../ui/livekit';
import { useDrag, HANDLE, COLORS } from '../ui/mapping';
import { doc, update, live, siteProfile } from './state';
import {
  COLOR_LETTERS, COLOR_PRESETS, FIXTURE_LIBRARY, fixtureChannels, liveSourceOf, nextFree, overlaps, patchInOrder, patchLabel, patchOf,
  pixelChannels, pixelCount, readbackSize, renderOutput, samplePoints, sourceAspect, typeOf, universesOf, wireOrder, type Picture, type Slot,
} from '../engine/live/dmx';

interface CoreStatus {
  outputs: { id: string; name: string; protocol: string; to: string; universes: number[]; live: boolean; fps: number; error: string }[];
  input: { mode: string; port: number; universes: number[]; packets: number; live: boolean; senders: string[]; error: string };
}

type Box = [number, number, number, number];

function sourceOptions(d: Exhibit): [string, string][] {
  return [
    ...(d.compositions ?? []).map((c) => [`composition:${c.id}`, `Composition: ${c.name}`] as [string, string]),
    ...d.screens.map((s) => [`screen:${s.id}`, `Screen: ${s.name}`] as [string, string]),
    ...d.installation.outputs.map((o) => [`output:${o.id}`, `Output: ${o.name}`] as [string, string]),
    ...(d.networks ?? []).map((n) => [`network:${n.id}`, `Nodes: ${n.name}`] as [string, string]),
  ];
}

function sourceKey(s: DmxOutput['source']): string {
  return `${s.type}:${s.type === 'composition' ? s.comp : s.type === 'screen' ? s.screen : s.type === 'output' ? s.output : s.network}`;
}

function sourceFromKey(k: string): DmxOutput['source'] {
  const [type, id] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
  if (type === 'composition') return { type, comp: id };
  if (type === 'output') return { type, output: id };
  if (type === 'network') return { type, network: id };
  return { type: 'screen', screen: id };
}

/** Polls the core's DMX status while mounted. */
function useDmxStatus(): CoreStatus | null {
  const [st, setSt] = useState<CoreStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const poll = () => api('/api/dmx/status').then((s) => alive && setSt(s)).catch(() => {});
    poll();
    const t = setInterval(poll, 1500);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return st;
}

/** Copies a library type into the exhibit (or finds the one it already has with that name). */
function ensureType(l: Lighting, base: Omit<FixtureType, 'id'>): FixtureType {
  const have = l.fixtures.find((t) => t.name === base.name);
  if (have) return have;
  const t: FixtureType = { ...structuredClone(base), id: newId('FT') };
  l.fixtures.push(t);
  return t;
}

export function DmxStep() {
  const d = doc.value!;
  const l = d.lighting ?? { fixtures: [], outputs: [] };
  const [outId, setOutId] = useState(l.outputs[0]?.id ?? '');
  const [sel, setSel] = useState('');
  const [typesOpen, setTypesOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [monitorU, setMonitorU] = useState<number | null>(null);
  const status = useDmxStatus();
  const o = l.outputs.find((x) => x.id === outId) ?? l.outputs[0];
  const fx = o?.fixtures.find((f) => f.id === sel);
  const aspect = o ? sourceAspect(d, o.source) : 16 / 9;

  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const hole = useRef<HTMLDivElement>(null);
  const dots = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine | null>(null);
  const [box, setBox] = useState<Box>([0, 0, 0, 0]);
  /** The channels worked out from the preview, for the universe monitor. */
  const universes = useRef(new Map<number, Uint8Array>());

  useEffect(() => {
    const e = new Engine(canvas.current!, null, { editing: true, params: () => live.params });
    e.clock = live.clock;
    engine.current = e;
    e.start();
    return () => {
      e.dispose();
      engine.current = null;
    };
  }, []);
  useEffect(() => engine.current?.setExhibit(doc.value, siteProfile.value), [doc.value, siteProfile.value]);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const fit = () => {
      const r = el.getBoundingClientRect();
      const pad = 28;
      const w = Math.max(10, r.width - pad * 2), h = Math.max(10, r.height - pad * 2);
      const bw = Math.min(w, h * aspect), bh = bw / aspect;
      setBox([(r.width - bw) / 2, (r.height - bh) / 2, bw, bh]);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [aspect, !!o]);
  useEffect(() => {
    const e = engine.current;
    if (!e || !hole.current || !o) return;
    e.setLayout({ kind: 'views', views: [{ el: hole.current, source: liveSourceOf(o.source), fill: true }], background: 0x010409 });
  }, [o?.id, o && sourceKey(o.source), box[2], box[3]]);

  // The lights' colours, drawn over the picture, and the channels for the monitor (about 20 a second).
  const lastDraw = useRef(0);
  useFrame((now) => {
    const e = engine.current, c = dots.current;
    if (!e || !c || !o || now - lastDraw.current < 50) return;
    lastDraw.current = now;
    const [bx, by, bw, bh] = box;
    if (c.width !== Math.round(c.clientWidth) || c.height !== Math.round(c.clientHeight)) {
      c.width = Math.round(c.clientWidth);
      c.height = Math.round(c.clientHeight);
    }
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, c.width, c.height);
    const [w, h] = readbackSize(o, l, aspect);
    const px = e.livePixels(liveSourceOf(o.source), w, h);
    const pic: Picture | null = px ? { w, h, data: px } : null;
    renderOutput(o, l, pic, universes.current, aspect);
    for (const f of o.fixtures) {
      const t = typeOf(l, f.type);
      if (!t) continue;
      const { points, cell } = samplePoints(f, t, aspect);
      const size = Math.max(2, Math.min(14, Math.min(cell[0] * bw, cell[1] * bh) * 0.7));
      // Each pixel shows its colour as it goes out, outlined so it stands out from the picture.
      g.strokeStyle = 'rgba(1,4,9,0.85)';
      g.lineWidth = 1;
      // Colours as they go out (after master, gamma and the light's own dimmer).
      const p = patchOf(f, t);
      for (let i = 0; i < points.length; i++) {
        const s = p.pixels[i];
        const buf = universes.current.get(s.u);
        let col = '#000';
        if (f.on !== false && buf) {
          const lv = (k: number) => (t.fine ? buf[s.a - 1 + k * 2] : buf[s.a - 1 + k]) ?? 0;
          col = cssOf(t.color, lv);
        }
        g.fillStyle = col;
        g.fillRect(bx + points[i][0] * bw - size / 2, by + points[i][1] * bh - size / 2, size, size);
        if (size >= 4) g.strokeRect(bx + points[i][0] * bw - size / 2 + 0.5, by + points[i][1] * bh - size / 2 + 0.5, size - 1, size - 1);
      }
      if (f.id === sel && points.length > 1) {
        // The wiring: a line through the pixels in order from the first (circled).
        g.strokeStyle = '#f0883e';
        g.lineWidth = 1;
        g.beginPath();
        points.forEach(([x, y], i) => (i ? g.lineTo(bx + x * bw, by + y * bh) : g.moveTo(bx + x * bw, by + y * bh)));
        g.stroke();
        g.beginPath();
        g.arc(bx + points[0][0] * bw, by + points[0][1] * bh, size / 2 + 3, 0, Math.PI * 2);
        g.stroke();
      }
    }
  });

  const setLighting = (fn: (x: Lighting) => void, coalesce = '') => update((x) => {
    x.lighting ??= { fixtures: [], outputs: [] };
    fn(x.lighting);
  }, coalesce);
  const setOutput = (patch: Partial<DmxOutput>, coalesce = '') => setLighting((x) => {
    const t = x.outputs.find((y) => y.id === o?.id);
    if (t) Object.assign(t, patch);
  }, coalesce);
  const setFixture = (id: string, patch: Partial<DmxFixture>, coalesce = '') => setLighting((x) => {
    const f = x.outputs.find((y) => y.id === o?.id)?.fixtures.find((y) => y.id === id);
    if (f) Object.assign(f, patch);
  }, coalesce);
  const addOutput = () => {
    const comp = d.compositions?.[0];
    const n: DmxOutput = {
      id: newId('DX'), name: `DMX ${l.outputs.length + 1}`, on: true, protocol: 'artnet', host: '',
      source: comp ? { type: 'composition', comp: comp.id } : { type: 'screen', screen: d.screens[0]?.id ?? '' },
      fps: 40, master: 1, gamma: 1, fixtures: [],
    };
    setLighting((x) => void x.outputs.push(n));
    setOutId(n.id);
    setSel('');
  };
  const removeOutput = async () => {
    if (!o || !(await confirmBox(`Remove ${o.name} and its ${o.fixtures.length} lights?`, 'Its lights go dark.', 'Remove', true))) return;
    setLighting((x) => void (x.outputs = x.outputs.filter((y) => y.id !== o.id)));
    setOutId('');
  };

  const st = status?.outputs.find((s) => s.id === o?.id);
  const warn = o ? overlaps(o, l) : [];
  const used = o ? universesOf(o, l) : [];
  const mu = monitorU ?? used[0] ?? null;

  return (
    <div style={{ position: 'absolute', inset: 0, display: 'grid', gridTemplateColumns: '290px 1fr 320px', gridTemplateRows: '40px 1fr' }}>
      <canvas ref={canvas} class="ws-underlay" />
      <div class="mix-top" style={{ gridColumn: '1 / 4', position: 'relative', zIndex: 1 }}>
        <span class="small muted">DMX output</span>
        {l.outputs.length > 0 && <Select value={o?.id ?? ''} onChange={(id) => { setOutId(id); setSel(''); setMonitorU(null); }} options={l.outputs.map((x) => [x.id, `${x.name} (${x.fixtures.length} lights)`] as [string, string])} />}
        <button class="ghost" onClick={addOutput}>+ New DMX output</button>
        {o && <button class="icon ghost danger" title="Remove this DMX output" onClick={removeOutput}>✕</button>}
        <span class="sep" />
        <button class="ghost" onClick={() => setTypesOpen(true)}>Fixture types…</button>
        <span class="spacer" />
        {o && (
          <span class={`pill ${st?.live ? 'green' : ''}`} title={st?.error || (st ? `to ${st.to}` : 'The Runner, the Studio or /streams.html sends the lights')}>
            {st?.live ? `sending · ${st.universes.length} universe${st.universes.length === 1 ? '' : 's'} · ${st.fps} fps` : o.on ? 'not sending' : 'off'}
          </span>
        )}
      </div>
      {!o ? (
        <div style={{ gridColumn: '1 / 4', position: 'relative', zIndex: 1 }} class="proj-empty">
          <Empty>
            LED strips, bars, matrices and lights can take their colours from a composition, a screen or an output, sent over Art-Net or sACN.
            <div style={{ marginTop: '10px' }}><button class="primary" onClick={addOutput}>+ New DMX output</button></div>
          </Empty>
        </div>
      ) : (
        <>
          <section style={{ position: 'relative', zIndex: 1, background: 'var(--bg2)', borderRight: '1px solid var(--border)', overflow: 'auto', padding: '8px' }}>
            <OutputPanel d={d} o={o} onChange={setOutput} />
            <hr />
            <div class="row" style={{ marginBottom: '6px' }}>
              <h3 class="grow" style={{ margin: 0 }}>Lights</h3>
              <button class="small" onClick={() => setAddOpen(true)}>+ Add lights</button>
            </div>
            {!o.fixtures.length && <div class="empty">No lights yet.</div>}
            <div class="list dmx-list">
              {o.fixtures.map((f, i) => {
                const t = typeOf(l, f.type);
                return (
                  <div key={f.id} class={`item${f.id === fx?.id ? ' selected' : ''}`} onClick={() => setSel(f.id)} style={{ alignItems: 'start' }}>
                    <span class="swatch" style={{ background: COLORS[i % COLORS.length] }} />
                    <div class="grow" style={{ minWidth: 0 }}>
                      <div style={{ opacity: f.on === false ? 0.5 : 1 }}>{f.name}</div>
                      <div class="small muted" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t ? `${t.name} · ${patchLabel(patchOf(f, t), t)}` : 'missing fixture type'}</div>
                    </div>
                  </div>
                );
              })}
            </div>
            {warn.map((w) => <div key={w} class="warn-text small">{w}</div>)}
            {o.fixtures.length > 1 && (
              <button class="ghost small" style={{ marginTop: '6px' }} title="Give every light the channels right after the one before it, in this order"
                onClick={() => setLighting((x) => { const t = x.outputs.find((y) => y.id === o.id); if (t) t.fixtures = patchInOrder(t, x, o.fixtures[0] ? { u: o.fixtures[0].universe, a: o.fixtures[0].address } : undefined); })}>
                Patch in order
              </button>
            )}
          </section>
          <section ref={stage} style={{ position: 'relative', zIndex: 1, background: 'transparent', overflow: 'hidden' }} onPointerDown={(e) => { if (e.target === e.currentTarget) setSel(''); }}>
            <div ref={hole} style={{ position: 'absolute', left: `${box[0]}px`, top: `${box[1]}px`, width: `${box[2]}px`, height: `${box[3]}px`, outline: '1px solid var(--border)' }} />
            <canvas ref={dots} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
            <FixtureHandles o={o} l={l} box={box} selected={fx?.id ?? ''} onSelect={setSel} onChange={(id, patch, done) => setFixture(id, patch, done ? '' : `fx:${id}`)} />
          </section>
          <section style={{ position: 'relative', zIndex: 1, background: 'var(--bg2)', borderLeft: '1px solid var(--border)', overflow: 'auto', padding: '8px' }}>
            {fx ? <FixturePanel l={l} o={o} f={fx} onChange={(patch, c) => setFixture(fx.id, patch, c)} onRemove={() => { setLighting((x) => { const t = x.outputs.find((y) => y.id === o.id); if (t) t.fixtures = t.fixtures.filter((y) => y.id !== fx.id); }); setSel(''); }}
              onDuplicate={() => setLighting((x) => { const t = x.outputs.find((y) => y.id === o.id); const ty = typeOf(x, fx.type); if (!t || !ty) return; const at = nextFree(t, x); const c = { ...structuredClone(fx), id: newId('FX'), name: `${fx.name} copy`, universe: at.u, address: at.a, rect: [Math.min(1 - fx.rect[2], fx.rect[0] + 0.02), Math.min(1 - fx.rect[3], fx.rect[1] + 0.02), fx.rect[2], fx.rect[3]] as DmxFixture['rect'] }; t.fixtures.push(c); setSel(c.id); })} />
              : <div class="empty">Select a light, or drag one on the picture.</div>}
            <hr />
            <h3>Universe channels</h3>
            {used.length ? (
              <>
                <Select value={String(mu)} onChange={(v) => setMonitorU(Number(v))} options={used.map((u) => [String(u), `Universe ${u}`] as [string, string])} />
                <UniverseMonitor get={() => (mu == null ? null : universes.current.get(mu) ?? null)} />
              </>
            ) : <div class="small muted">No channels yet.</div>}
          </section>
        </>
      )}
      {typesOpen && <FixtureTypesDialog l={l} onClose={() => setTypesOpen(false)} onChange={setLighting} />}
      {addOpen && o && <AddLightsDialog l={l} o={o} onClose={() => setAddOpen(false)} onAdd={(base, count, place) => {
        setLighting((x) => {
          const t = x.outputs.find((y) => y.id === o.id);
          if (!t) return;
          const ty = ensureType(x, base);
          let at: Slot = nextFree(t, x);
          for (let k = 0; k < count; k++) {
            const rect = placeRect(ty, k, count, place, sourceAspect(d, t.source));
            const f: DmxFixture = { id: newId('FX'), name: `${shortName(ty.name)} #${t.fixtures.length + 1}`, type: ty.id, universe: at.u, address: at.a, rect, rotation: 0 };
            t.fixtures.push(f);
            at = patchOf(f, ty).end;
            if (k === 0) setSel(f.id);
          }
        });
        setAddOpen(false);
      }} />}
    </div>
  );
}

/** The light's colour as it goes out (for its dots on the picture). */
function cssOf(color: string, lv: (k: number) => number): string {
  let r = 0, g = 0, b = 0;
  for (let k = 0; k < color.length; k++) {
    const v = lv(k);
    switch (color[k]) {
      case 'r': r += v; break;
      case 'g': g += v; break;
      case 'b': b += v; break;
      case 'w': case 'i': r += v; g += v; b += v; break;
      case 'a': r += v; g += v * 0.5; break;
      case 'c': r += 255 - v; break;
      case 'm': g += 255 - v; break;
      case 'y': b += 255 - v; break;
    }
  }
  return `rgb(${Math.min(255, r)},${Math.min(255, g)},${Math.min(255, b)})`;
}

function shortName(n: string): string {
  return n.split(/[,:(]/)[0].trim() || 'Light';
}

/** Where the k-th of `count` new lights goes. */
function placeRect(t: FixtureType, k: number, count: number, place: string, aspect: number): DmxFixture['rect'] {
  const strip = t.rows === 1 && t.cols > 1;
  if (place === 'rows') {
    // One below another, across the picture.
    const h = Math.min(0.08, 0.9 / count);
    const gap = count > 1 ? (0.9 - h * count) / (count - 1) : 0;
    return [0.05, 0.05 + k * (h + gap), 0.9, h];
  }
  if (place === 'cols') {
    const w = Math.min(0.08, 0.9 / count);
    const gap = count > 1 ? (0.9 - w * count) / (count - 1) : 0;
    return [0.05 + k * (w + gap), 0.05, w, 0.9];
  }
  if (place === 'grid') {
    const across = Math.ceil(Math.sqrt(count * aspect));
    const down = Math.ceil(count / across);
    const cw = 0.9 / across, ch = 0.9 / down;
    return [0.05 + (k % across) * cw, 0.05 + Math.floor(k / across) * ch, cw * 0.9, ch * 0.9];
  }
  // In the middle, keeping the light's shape.
  const ratio = t.cols / Math.max(1, t.rows) / aspect;
  let w = strip ? 0.6 : 0.3, h = w / ratio;
  if (h > 0.5) {
    h = 0.5;
    w = h * ratio;
  }
  return [0.5 - w / 2 + k * 0.02, 0.5 - h / 2 + k * 0.02, w, Math.max(0.01, h)];
}

// ---------------------------------------------------------------- panels

function OutputPanel(p: { d: Exhibit; o: DmxOutput; onChange: (patch: Partial<DmxOutput>, coalesce?: string) => void }) {
  const o = p.o;
  return (
    <div>
      <Field label="Name"><Text value={o.name} onChange={(name) => p.onChange({ name })} /></Field>
      <Field label="Picture"><Select value={sourceKey(o.source)} onChange={(k) => p.onChange({ source: sourceFromKey(k) })} options={sourceOptions(p.d)} /></Field>
      <div class="grid2">
        <Field label="Protocol"><Select value={o.protocol} onChange={(protocol) => p.onChange({ protocol })} options={[['artnet', 'Art-Net'], ['sacn', 'sACN (E1.31)']]} /></Field>
        <Field label="Frames a second"><Num value={o.fps} min={1} max={44} onChange={(fps) => p.onChange({ fps: Math.round(fps) })} /></Field>
      </div>
      <Field label="Send to" hint={o.protocol === 'artnet' ? 'IP address of the LED controller or node (optionally :port); empty: broadcast on the network' : 'IP address of the receiver; empty: the universes’ multicast groups'}>
        <Text value={o.host} placeholder={o.protocol === 'artnet' ? 'broadcast' : 'multicast'} onChange={(host) => p.onChange({ host: host.trim() })} />
      </Field>
      <Field label={`Master ${Math.round(o.master * 100)}%`}><Range value={o.master} min={0} max={1} step={0.01} onChange={(master) => p.onChange({ master }, 'dmx-master')} /></Field>
      <Field label={`Colour response (gamma ${o.gamma.toFixed(1)})`} hint="1 sends the picture as it is; about 2.2 suits most LED strips"><Range value={o.gamma} min={1} max={3} step={0.1} onChange={(gamma) => p.onChange({ gamma }, 'dmx-gamma')} /></Field>
      {o.protocol === 'sacn' && <Field label="Priority" hint="Receivers follow the source with the highest priority (0–200)"><Num value={o.priority ?? 100} min={0} max={200} onChange={(priority) => p.onChange({ priority: Math.round(priority) })} /></Field>}
      <Check value={o.on} onChange={(on) => p.onChange({ on })} label="Send" hint="Switched off, the lights get one dark frame" />
    </div>
  );
}

function FixturePanel(p: { l: Lighting; o: DmxOutput; f: DmxFixture; onChange: (patch: Partial<DmxFixture>, coalesce?: string) => void; onRemove: () => void; onDuplicate: () => void }) {
  const f = p.f;
  const t = typeOf(p.l, f.type);
  const r = f.rect;
  const setRect = (i: number, v: number) => {
    const n = [...r] as DmxFixture['rect'];
    n[i] = v;
    p.onChange({ rect: n });
  };
  return (
    <div>
      <div class="row" style={{ marginBottom: '6px' }}>
        <h3 class="grow" style={{ margin: 0 }}>Light</h3>
        <button class="small ghost" onClick={p.onDuplicate}>Duplicate</button>
        <button class="icon ghost danger" title="Remove this light" onClick={p.onRemove}>✕</button>
      </div>
      <Field label="Name"><Text value={f.name} onChange={(name) => p.onChange({ name })} /></Field>
      <Field label="Fixture type"><Select value={f.type} onChange={(type) => p.onChange({ type })} options={p.l.fixtures.map((x) => [x.id, x.name] as [string, string])} /></Field>
      <div class="grid2">
        <Field label="Universe"><Num value={f.universe} min={0} max={63999} onChange={(universe) => p.onChange({ universe: Math.round(universe) })} /></Field>
        <Field label="First channel"><Num value={f.address} min={1} max={512} onChange={(address) => p.onChange({ address: Math.round(address) })} /></Field>
      </div>
      {t && <div class="small muted" style={{ marginBottom: '8px' }}>{fixtureChannels(t)} channels: {patchLabel(patchOf(f, t), t)}</div>}
      <div class="grid2">
        <Field label="Left"><Num value={Math.round(r[0] * 1000) / 10} step={0.5} onChange={(v) => setRect(0, v / 100)} /></Field>
        <Field label="Top"><Num value={Math.round(r[1] * 1000) / 10} step={0.5} onChange={(v) => setRect(1, v / 100)} /></Field>
        <Field label="Width %"><Num value={Math.round(r[2] * 1000) / 10} min={0.1} step={0.5} onChange={(v) => setRect(2, Math.max(0.001, v / 100))} /></Field>
        <Field label="Height %"><Num value={Math.round(r[3] * 1000) / 10} min={0.1} step={0.5} onChange={(v) => setRect(3, Math.max(0.001, v / 100))} /></Field>
      </div>
      <Field label="Turn (degrees)"><Num value={f.rotation} min={-360} max={360} step={1} onChange={(rotation) => p.onChange({ rotation })} /></Field>
      <Field label={`Brightness ${Math.round((f.dimmer ?? 1) * 100)}%`}><Range value={f.dimmer ?? 1} min={0} max={1} step={0.01} onChange={(dimmer) => p.onChange({ dimmer }, `fxdim:${f.id}`)} /></Field>
      <Check value={f.on !== false} onChange={(on) => p.onChange({ on })} label="Sent" />
    </div>
  );
}

/** A universe's 512 channels as a grid (redrawn ten times a second); hover shows a channel. */
function UniverseMonitor(p: { get: () => Uint8Array | null }) {
  const c = useRef<HTMLCanvasElement>(null);
  const label = useRef<HTMLDivElement>(null);
  const hover = useRef(-1);
  const last = useRef(0);
  const cols = 32, size = 9;
  useFrame((now) => {
    const el = c.current;
    if (!el || now - last.current < 100) return;
    last.current = now;
    const data = p.get();
    const g = el.getContext('2d')!;
    g.fillStyle = '#010409';
    g.fillRect(0, 0, el.width, el.height);
    for (let i = 0; i < 512; i++) {
      const v = data?.[i] ?? 0;
      g.fillStyle = v ? `rgb(${Math.round(30 + v * 0.8)},${Math.round(60 + v * 0.7)},${Math.round(90 + v * 0.65)})` : '#161b22';
      g.fillRect((i % cols) * size, Math.floor(i / cols) * size, size - 1, size - 1);
    }
    if (label.current) label.current.textContent = hover.current >= 0 ? `Channel ${hover.current + 1}: ${data?.[hover.current] ?? 0}` : 'Hover a channel to see its value.';
  });
  return (
    <div>
      <canvas ref={c} class="dmx-monitor" width={cols * size} height={16 * size} style={{ width: `${cols * size}px`, height: `${16 * size}px`, imageRendering: 'pixelated', cursor: 'crosshair' }}
        onPointerMove={(e) => { const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect(); const i = Math.floor((e.clientY - r.top) / size) * cols + Math.floor((e.clientX - r.left) / size); hover.current = i >= 0 && i < 512 ? i : -1; }}
        onPointerLeave={() => (hover.current = -1)} />
      <div ref={label} class="small muted" />
    </div>
  );
}

// ---------------------------------------------------------------- handles on the picture

function FixtureHandles(p: { o: DmxOutput; l: Lighting; box: Box; selected: string; onSelect: (id: string) => void; onChange: (id: string, patch: Partial<DmxFixture>, done: boolean) => void }) {
  const [bx, by, bw, bh] = p.box;
  const drag = useDrag();
  if (bw <= 0) return null;
  return (
    <svg style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}>
      {p.o.fixtures.map((f, i) => {
        const [x, y, w, h] = f.rect;
        const cx = bx + (x + w / 2) * bw, cy = by + (y + h / 2) * bh;
        const pw = w * bw, ph = h * bh;
        const color = COLORS[i % COLORS.length];
        const isSel = f.id === p.selected;
        const rad = ((f.rotation || 0) * Math.PI) / 180;
        const cos = Math.cos(rad), sin = Math.sin(rad);
        const move = (e: PointerEvent) => {
          p.onSelect(f.id);
          let last: Partial<DmxFixture> | null = null;
          drag(e, (dx, dy) => {
            const nx = f.rect[0] + dx / bw, ny = f.rect[1] + dy / bh;
            last = { rect: [nx, ny, f.rect[2], f.rect[3]] };
            p.onChange(f.id, last, false);
          }, () => last && p.onChange(f.id, last, true));
        };
        // Corner (sx, sy): the opposite corner stays put.
        const resize = (sx: number, sy: number) => (e: PointerEvent) => {
          let last: Partial<DmxFixture> | null = null;
          const hw = pw / 2, hh = ph / 2;
          const fx = cx + (-sx * hw) * cos - (-sy * hh) * sin, fy = cy + (-sx * hw) * sin + (-sy * hh) * cos;
          const px0 = cx + (sx * hw) * cos - (sy * hh) * sin, py0 = cy + (sx * hw) * sin + (sy * hh) * cos;
          drag(e, (dx, dy) => {
            const qx = px0 + dx, qy = py0 + dy;
            const vx = qx - fx, vy = qy - fy;
            const lw = Math.max(4, Math.abs(vx * cos + vy * sin)), lh = Math.max(4, Math.abs(-vx * sin + vy * cos));
            const ncx = (fx + qx) / 2, ncy = (fy + qy) / 2;
            const nw = lw / bw, nh = lh / bh;
            last = { rect: [(ncx - bx) / bw - nw / 2, (ncy - by) / bh - nh / 2, nw, nh] };
            p.onChange(f.id, last, false);
          }, () => last && p.onChange(f.id, last, true));
        };
        const rotate = (e: PointerEvent) => {
          let last: Partial<DmxFixture> | null = null;
          drag(e, (dx, dy, ev) => {
            const hx = cx + (0 * cos - (-ph / 2 - 18) * sin) + dx, hy = cy + (0 * sin + (-ph / 2 - 18) * cos) + dy;
            let deg = (Math.atan2(hy - cy, hx - cx) * 180) / Math.PI + 90;
            if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
            deg = Math.round(((deg + 540) % 360) - 180);
            last = { rotation: deg };
            p.onChange(f.id, last, false);
          }, () => last && p.onChange(f.id, last, true));
        };
        const corner = (sx: number, sy: number): [number, number] => [cx + (sx * pw / 2) * cos - (sy * ph / 2) * sin, cy + (sx * pw / 2) * sin + (sy * ph / 2) * cos];
        const rot: [number, number] = [cx - (-ph / 2 - 18) * sin, cy + (-ph / 2 - 18) * cos];
        return (
          <g key={f.id}>
            <g transform={`rotate(${f.rotation || 0} ${cx} ${cy})`}>
              <rect x={cx - pw / 2} y={cy - ph / 2} width={Math.max(1, pw)} height={Math.max(1, ph)} fill={isSel ? '#58a6ff12' : 'transparent'} stroke={color} stroke-width={isSel ? 2 : 1}
                style={{ pointerEvents: 'visiblePainted', cursor: 'move' }} onPointerDown={(e) => move(e as unknown as PointerEvent)} />
            </g>
            <text x={cx - pw / 2} y={cy - ph / 2 - 4} fill={color} font-size="11" style={{ pointerEvents: 'none' }} transform={`rotate(${f.rotation || 0} ${cx} ${cy})`}>{f.name}</text>
            {isSel && (
              <>
                {([[-1, -1], [1, -1], [1, 1], [-1, 1]] as [number, number][]).map(([sx, sy], k) => {
                  const [hx, hy] = corner(sx, sy);
                  return <rect key={k} x={hx - HANDLE / 2} y={hy - HANDLE / 2} width={HANDLE} height={HANDLE} fill="#f0883e" stroke="#010409" style={{ pointerEvents: 'all', cursor: 'nwse-resize' }} onPointerDown={(e) => resize(sx, sy)(e as unknown as PointerEvent)} />;
                })}
                <line x1={cx - (-ph / 2) * sin} y1={cy + (-ph / 2) * cos} x2={rot[0]} y2={rot[1]} stroke="#f0883e" style={{ pointerEvents: 'none' }} />
                <circle cx={rot[0]} cy={rot[1]} r={5} fill="#f0883e" stroke="#010409" style={{ pointerEvents: 'all', cursor: 'grab' }} onPointerDown={(e) => rotate(e as unknown as PointerEvent)}>
                  <title>Turn (Shift: steps of 15°)</title>
                </circle>
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
}

// ---------------------------------------------------------------- dialogs

function AddLightsDialog(p: { l: Lighting; o: DmxOutput; onClose: () => void; onAdd: (base: Omit<FixtureType, 'id'>, count: number, place: string) => void }) {
  const choices: [string, string][] = [
    ...p.l.fixtures.map((t) => [`ex:${t.id}`, t.name] as [string, string]),
    ...FIXTURE_LIBRARY.filter((b) => !p.l.fixtures.some((t) => t.name === b.name)).map((b) => [`lib:${FIXTURE_LIBRARY.indexOf(b)}`, `${b.name} (library)`] as [string, string]),
  ];
  const [pick, setPick] = useState(choices[0]?.[0] ?? '');
  const [count, setCount] = useState(1);
  const base: Omit<FixtureType, 'id'> | undefined = pick.startsWith('ex:') ? p.l.fixtures.find((t) => `ex:${t.id}` === pick) : FIXTURE_LIBRARY[Number(pick.slice(4))];
  const [place, setPlace] = useState('');
  const strip = !!base && base.rows === 1 && base.cols > 1;
  const where = place || (count === 1 ? 'middle' : strip ? 'rows' : 'grid');
  const at = nextFree(p.o, p.l);
  return (
    <Modal title="Add lights" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" disabled={!base} onClick={() => base && p.onAdd(base, count, where)}>Add</button></>}>
      <Field label="Fixture type"><Select value={pick} onChange={setPick} options={choices} /></Field>
      {base && <div class="small muted" style={{ marginBottom: '8px' }}>{pixelCount(base as FixtureType)} pixel{pixelCount(base as FixtureType) === 1 ? '' : 's'}, {fixtureChannels(base as FixtureType)} channels each.</div>}
      <div class="grid2">
        <Field label="How many"><Num value={count} min={1} max={256} onChange={(v) => setCount(Math.max(1, Math.round(v)))} /></Field>
        <Field label="Place them"><Select value={where} onChange={setPlace} options={[['middle', 'In the middle'], ['rows', 'One below another'], ['cols', 'Side by side'], ['grid', 'In a grid']]} /></Field>
      </div>
      <p class="small muted">They get the channels after this output's last light, from universe {at.u}, channel {at.a}, one after another.</p>
    </Modal>
  );
}

function FixtureTypesDialog(p: { l: Lighting; onClose: () => void; onChange: (fn: (x: Lighting) => void, coalesce?: string) => void }) {
  const [sel, setSel] = useState(p.l.fixtures[0]?.id ?? '');
  const [lib, setLib] = useState('');
  const t = p.l.fixtures.find((x) => x.id === sel) ?? p.l.fixtures[0];
  const usedBy = (id: string) => p.l.outputs.reduce((n, o) => n + o.fixtures.filter((f) => f.type === id).length, 0);
  const set = (patch: Partial<FixtureType>, coalesce = '') => t && p.onChange((x) => { const y = x.fixtures.find((z) => z.id === t.id); if (y) Object.assign(y, patch); }, coalesce);
  const add = (base: Omit<FixtureType, 'id'>) => {
    const id = newId('FT');
    p.onChange((x) => void x.fixtures.push({ ...structuredClone(base), id, name: x.fixtures.some((y) => y.name === base.name) ? `${base.name} (2)` : base.name }));
    setSel(id);
  };
  const colorOk = !!t && t.color.length > 0 && [...t.color].every((c) => COLOR_LETTERS.includes(c));
  return (
    <Modal title="Fixture types" wide onClose={p.onClose} actions={<button onClick={p.onClose}>Close</button>}>
      <div style={{ display: 'grid', gridTemplateColumns: '240px 1fr', gap: '14px', minHeight: '360px' }}>
        <div>
          <div class="list">
            {p.l.fixtures.map((x) => (
              <div key={x.id} class={`item${x.id === t?.id ? ' selected' : ''}`} onClick={() => setSel(x.id)}>
                <div class="grow">{x.name}<div class="small muted">{x.cols}×{x.rows} · {x.color.toUpperCase()}{x.fine ? ' 16-bit' : ''} · used {usedBy(x.id)}×</div></div>
              </div>
            ))}
          </div>
          {!p.l.fixtures.length && <div class="empty">No fixture types yet.</div>}
          <div class="row wrap" style={{ marginTop: '8px', gap: '4px' }}>
            <button class="small" onClick={() => add({ name: 'New light', cols: 1, rows: 1, color: 'rgb', order: 'rows', start: 'tl' })}>New</button>
            {t && <button class="small" onClick={() => add({ ...t, name: `${t.name} copy` })}>Duplicate</button>}
            {t && <button class="small danger" disabled={usedBy(t.id) > 0} title={usedBy(t.id) ? 'Lights use it' : ''} onClick={() => { p.onChange((x) => void (x.fixtures = x.fixtures.filter((y) => y.id !== t.id))); setSel(''); }}>Delete</button>}
          </div>
          <Field label="From the library">
            <Select value={lib} onChange={(v) => { setLib(''); if (v) add(FIXTURE_LIBRARY[Number(v)]); }} options={[['', 'Choose…'], ...FIXTURE_LIBRARY.map((b, i) => [String(i), b.name] as [string, string])]} />
          </Field>
        </div>
        {t ? (
          <div>
            <Field label="Name"><Text value={t.name} onChange={(name) => set({ name })} /></Field>
            <div class="grid3">
              <Field label="Pixels across"><Num value={t.cols} min={1} max={1024} onChange={(v) => set({ cols: Math.max(1, Math.round(v)) })} /></Field>
              <Field label="Pixels down"><Num value={t.rows} min={1} max={1024} onChange={(v) => set({ rows: Math.max(1, Math.round(v)) })} /></Field>
              <Field label="Colours of a pixel">
                <Select value={COLOR_PRESETS.some(([v]) => v === t.color) ? t.color : ''} onChange={(color) => color && set({ color })} options={[...COLOR_PRESETS, ['', 'Other…']]} />
              </Field>
            </div>
            <Field label="Channel letters, in wire order" hint="r g b: red, green, blue · w white · a amber · i intensity · c m y: cyan, magenta, yellow · x unused">
              <Text value={t.color} mono onChange={(v) => set({ color: v.toLowerCase().replace(/[^a-z]/g, '').slice(0, 12) || 'rgb' })} />
            </Field>
            {!colorOk && <div class="warn-text small">Use only the letters {COLOR_LETTERS.split('').join(' ')}.</div>}
            <div class="grid3">
              <Field label="Wiring"><Select value={t.order} onChange={(order) => set({ order })} options={[['rows', 'Row after row'], ['snake', 'Rows back and forth'], ['cols', 'Column after column'], ['snake-cols', 'Columns up and down']]} /></Field>
              <Field label="First pixel"><Select value={t.start} onChange={(start) => set({ start })} options={[['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right']]} /></Field>
              <Field label="Precision"><Select value={t.fine ? '16' : '8'} onChange={(v) => set({ fine: v === '16' })} options={[['8', '8-bit (1 channel a colour)'], ['16', '16-bit (2 channels a colour)']]} /></Field>
            </div>
            <ChannelList title="Channels before the pixels" list={t.head ?? []} onChange={(head) => set({ head: head.length ? head : undefined })} />
            <ChannelList title="Channels after the pixels" list={t.tail ?? []} onChange={(tail) => set({ tail: tail.length ? tail : undefined })} />
            <div class="small muted" style={{ margin: '6px 0' }}>{fixtureChannels(t)} channels a light: {t.head?.length ?? 0} + {pixelCount(t)} pixels × {pixelChannels(t)} + {t.tail?.length ?? 0}.</div>
            <WiringPreview t={t} />
          </div>
        ) : <div class="empty">Add a fixture type: New, or one from the library.</div>}
      </div>
    </Modal>
  );
}

function ChannelList(p: { title: string; list: FixtureChannel[]; onChange: (list: FixtureChannel[]) => void }) {
  const set = (i: number, patch: Partial<FixtureChannel>) => p.onChange(p.list.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <div style={{ marginTop: '6px' }}>
      <div class="row"><span class="small grow">{p.title}</span><button class="small ghost" onClick={() => p.onChange([...p.list, { name: `Channel ${p.list.length + 1}`, role: 'fixed', value: 0 }])}>+ Channel</button></div>
      {p.list.map((c, i) => (
        <div key={i} class="row" style={{ gap: '4px', marginTop: '3px' }}>
          <span style={{ width: '120px' }}><Text value={c.name} onChange={(name) => set(i, { name })} /></span>
          <Select value={c.role} onChange={(role) => set(i, { role })} options={[['fixed', 'Fixed value'], ['dimmer', 'Dimmer (brightness)']]} />
          {c.role === 'fixed' && <Num value={c.value} min={0} max={255} onChange={(value) => set(i, { value: Math.round(Math.min(255, Math.max(0, value))) })} />}
          <button class="icon ghost danger" onClick={() => p.onChange(p.list.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
    </div>
  );
}

/** The pixels of a fixture type numbered in wire order (small types) or its first pixels' path. */
function WiringPreview(p: { t: FixtureType }) {
  const t = p.t;
  const order = useMemo(() => wireOrder(t), [t.cols, t.rows, t.order, t.start]);
  const cols = Math.max(1, Math.round(t.cols)), rows = Math.max(1, Math.round(t.rows));
  const cell = Math.max(6, Math.min(26, Math.floor(360 / Math.max(cols, rows))));
  if (cols * rows > 1024) return <div class="small muted">Wiring preview: up to 1024 pixels.</div>;
  const num = cell >= 18;
  return (
    <svg width={cols * cell + 2} height={rows * cell + 2} style={{ background: '#010409', borderRadius: '4px' }}>
      <polyline points={order.map(([c, r]) => `${1 + c * cell + cell / 2},${1 + r * cell + cell / 2}`).join(' ')} fill="none" stroke="#f0883e" stroke-width="1" />
      {order.map(([c, r], i) => (
        <g key={i}>
          <rect x={1 + c * cell + 1} y={1 + r * cell + 1} width={cell - 2} height={cell - 2} fill={i === 0 ? '#3fb95055' : 'transparent'} stroke="#30363d" />
          {num && <text x={1 + c * cell + cell / 2} y={1 + r * cell + cell / 2 + 3} fill="#8b949e" font-size="8" text-anchor="middle">{i + 1}</text>}
        </g>
      ))}
    </svg>
  );
}
