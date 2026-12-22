// Slices (the Mapping workspace's fifth step): each output (projector, LED processor, monitor) can
// take several slices of screen content and place each one with a corner pin, a smooth patch or a
// point grid — mapping many objects or faces with one projector. Live content (scenes, mixer
// compositions, node networks) shows while you work; changes are part of the exhibit (on site,
// the Runner's setup adjusts them for that site). Outputs with a camera calibration play their
// measured map instead.

import '../styles/live.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Output, Slice } from '../shared/model';
import { Engine } from '../engine/engine';
import { effectiveInstallation, screenOf } from '../shared/installation';
import { api } from '../shared/api';
import { Select, Tabs, Modal, Field, Num, errorToast, toast } from '../ui/kit';
import { SliceHandles, InputHandles, SliceList, SlicePanel, gridSlices, type SliceTool } from '../ui/mapping';
import { doc, update, live, siteProfile } from './state';

export function SlicesStep() {
  const d = doc.value!;
  const inst = effectiveInstallation(d, siteProfile.value);
  const [outId, setOutId] = useState(inst.outputs[0]?.id ?? '');
  const [sel, setSel] = useState('');
  const [view, setView] = useState<'input' | 'output'>('output');
  const [tool, setTool] = useState<SliceTool>('warp');
  const [gridOpen, setGridOpen] = useState(false);
  const o = inst.outputs.find((x) => x.id === outId) ?? inst.outputs[0];
  const slices = o?.slices ?? [];
  const slice = slices.find((s) => s.id === sel) ?? slices[0];
  const defScreen = o ? screenOf(inst, o) : '';
  const inputScreen = slice?.screen || defScreen;
  const siteOverride = !!(o && siteProfile.value.outputs?.[o.id]?.slices);

  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const hole = useRef<HTMLDivElement>(null);
  const engine = useRef<Engine | null>(null);
  const [box, setBox] = useState<[number, number, number, number]>([0, 0, 0, 0]);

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

  // Letterbox the picture in the stage; handles are drawn over the same rectangle.
  const aspect = view === 'output' ? (o ? o.resolution[0] / o.resolution[1] : 16 / 9) : (() => {
    const s = d.screens.find((x) => x.id === inputScreen);
    return s ? s.width / s.height : 16 / 9;
  })();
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
  }, [aspect]);
  useEffect(() => {
    const e = engine.current;
    if (!e || !hole.current || !o) return;
    const source = view === 'output' ? { output: o.id } : { screen: inputScreen };
    e.setLayout({ kind: 'views', views: [{ el: hole.current, source, fill: true }], background: 0x010409 });
  }, [view, o?.id, inputScreen, box[2], box[3]]);

  if (!o) return <div class="empty">Add an output in Installation first.</div>;

  const patchOutput = (patch: Partial<Output>, coalesce = '') =>
    update((x) => {
      const t = x.installation.outputs.find((y) => y.id === o.id);
      if (t) Object.assign(t, patch);
    }, coalesce);
  const setSlices = (list: Slice[], coalesce = '') => patchOutput({ slices: list.length ? list : undefined }, coalesce);
  const changeSlice = (s: Slice, done: boolean) => setSlices(slices.map((x) => (x.id === s.id ? s : x)), done ? '' : `slice:${s.id}`);
  const pattern = (pat: string | null) => api('/api/windows/command', { cmd: 'pattern', scope: 'raster', pattern: pat, target: pat ? o.id : '*' }).catch(errorToast);

  return (
    <div style={{ position: 'absolute', inset: 0, display: 'grid', gridTemplateColumns: '260px 1fr 330px', gridTemplateRows: '40px 1fr' }}>
      <canvas ref={canvas} class="ws-underlay" />
      <div class="mix-top" style={{ gridColumn: '1 / 4', position: 'relative', zIndex: 1 }}>
        <span class="small muted">Output</span>
        <Select value={o.id} onChange={(id) => { setOutId(id); setSel(''); }} options={inst.outputs.map((x) => [x.id, `${inst.nodes.find((n) => n.id === x.node)?.name ?? ''} · ${x.name} (${x.resolution[0]}×${x.resolution[1]})`] as [string, string])} />
        <span class="sep" />
        <Tabs value={view} onChange={(v) => { setView(v); if (v === 'output') setTool('warp'); }} tabs={[['input', 'Input selection'], ['output', 'Output transformation']]} />
        <span class="spacer" />
        <span class="small muted">This output only:</span>
        <Select value="" onChange={(v) => pattern(v === 'off' ? null : v)} options={[['', 'test pattern…'], ['grid', 'Grid'], ['checker', 'Checker'], ['bars', 'Colour bars'], ['white', 'White'], ['id', 'Name'], ['off', 'Off']]} />
      </div>
      <section style={{ position: 'relative', zIndex: 1, background: 'var(--bg2)', borderRight: '1px solid var(--border)', overflow: 'auto', padding: '8px' }}>
        <h3>Slices of {o.name}</h3>
        {o.calib?.v && <p class="hint warn">{o.name} plays a camera calibration, which places the whole screen: its slices are not used while it is calibrated (Check & export → remove the calibration).</p>}
        {siteOverride && (
          <p class="hint warn">This computer's on-site setup has its own slices for this output; they are shown here.
            <button class="small" onClick={() => api('/api/site/output', { id: o.id, patch: { slices: null } }).then(() => toast('Using the exhibit’s slices', 'ok')).catch(errorToast)}>Use the exhibit's</button></p>
        )}
        <SliceList output={o} selected={slice?.id ?? ''} onSelect={setSel} onSlices={(l) => setSlices(l)} />
        <div class="row wrap" style={{ marginTop: '6px' }}>
          <button class="ghost" title="Split the screen into tiles placed the same way (LED tiles, cubes, windows)" onClick={() => setGridOpen(true)}>Grid of slices…</button>
        </div>
        <hr />
        <p class="hint">
          <b>Input selection</b>: which part of the screen each slice shows. <b>Output transformation</b>: where it goes on {o.kind === 'projector' ? 'the projector’s picture' : 'this output'} — drag corners, the smooth patch's points or grid points; drag an outline to move it.
          The screen content can be scenes, a mixer composition (mixer layer) or a node network.
        </p>
      </section>
      <section ref={stage} style={{ position: 'relative', zIndex: 1, background: 'transparent', overflow: 'hidden' }}>
        <div ref={hole} style={{ position: 'absolute', left: `${box[0]}px`, top: `${box[1]}px`, width: `${box[2]}px`, height: `${box[3]}px`, outline: '1px solid var(--border)' }} />
        <div style={{ position: 'absolute', inset: 0 }}>
          {view === 'output'
            ? <SliceHandles slices={slices} rect={box} selected={slice?.id ?? ''} onSelect={setSel} onChange={changeSlice} raster={o.resolution} />
            : <InputHandles slices={slices} screen={inputScreen} defaultScreen={defScreen} rect={box} selected={slice?.id ?? ''} tool={tool} onSelect={setSel} onChange={changeSlice} />}
        </div>
        {!slices.length && <div class="overlay-msg" style={{ position: 'absolute', bottom: '6px', left: 0, right: 0, textAlign: 'center', color: 'var(--muted)', fontSize: '11px' }}>No slices yet: this is the output as it is today.</div>}
      </section>
      <section style={{ position: 'relative', zIndex: 1, background: 'var(--bg2)', borderLeft: '1px solid var(--border)', overflow: 'auto', padding: '8px' }}>
        {slice ? <SlicePanel slice={slice} output={o} screens={d.screens} tool={tool} onTool={(t) => { setTool(t); if (t === 'mask') setView('input'); }} onChange={(patch) => changeSlice({ ...slice, ...patch }, true)} />
          : <div class="empty">Add or select a slice.</div>}
      </section>
      {gridOpen && <GridDialog onClose={() => setGridOpen(false)} onMake={(cols, rows, gap) => { setSlices(gridSlices(cols, rows, gap)); setGridOpen(false); }} />}
    </div>
  );
}

function GridDialog(p: { onClose: () => void; onMake: (cols: number, rows: number, gap: number) => void }) {
  const [cols, setCols] = useState(3);
  const [rows, setRows] = useState(2);
  const [gap, setGap] = useState(0);
  return (
    <Modal title="Grid of slices" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={() => p.onMake(cols, rows, gap / 100)}>Replace slices</button></>}>
      <p class="small muted">Replaces this output's slices with a grid: each tile of the screen becomes a slice in the same place, ready to be moved and warped onto its object.</p>
      <div class="grid3">
        <Field label="Across"><Num value={cols} min={1} max={16} onChange={(v) => setCols(Math.round(v))} /></Field>
        <Field label="Down"><Num value={rows} min={1} max={16} onChange={(v) => setRows(Math.round(v))} /></Field>
        <Field label="Gap on the output (%)"><Num value={gap} min={0} max={20} step={0.5} onChange={setGap} /></Field>
      </div>
    </Modal>
  );
}
