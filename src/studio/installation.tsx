// Installation: what shows where. Screens (content), computers and their outputs (monitors,
// touchscreens, projectors, LED walls), 3D surfaces and virtual projectors. Any mix is possible;
// layouts (templates) are only starting points.

import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { Exhibit, Installation, Output, Projector, Rect, Screen, Surface, Vec3 } from '../shared/model';
import { clone, newId } from '../shared/model';
import { makeOutput, makeScene, makeScreen, defaultBlend, scenesOf } from '../shared/defs';
import { TEMPLATES, applyTemplate } from '../shared/templates';
import { effectiveInstallation, screenOf } from '../shared/installation';
import { Engine } from '../engine/engine';
import { rowViews, gridViews, ringViews } from '../engine/math';
import { TILE } from '../engine/board';
import { WarpHandles, OutputPanel, setArrangeHandler, type HandleMode } from '../ui/calibrate';
import { CameraAlign } from '../ui/align';
import { doc, update, live, trying, siteProfile, helloInfo } from './state';
import { Stage3D, surfaceSummary, type Gizmo } from './stage3d';
import { AssetPicker } from './inspector';
import { api } from '../shared/api';
import { Field, Num, Select, Check, Text, Section, Empty, Modal, Tabs, confirmBox, toast, errorToast } from '../ui/kit';

type Sel = { kind: 'screen' | 'node' | 'output' | 'surface' | 'viewer'; id: string } | null;
export const instSel = signal<Sel>(null);
export const instTab = signal<'displays' | 'layout' | '3d'>('displays');

// ---------------------------------------------------------------- edits

export function setInst(fn: (i: Installation, d: Exhibit) => void, key = '') {
  update((d) => fn(d.installation, d), key);
}

export function patchOutput(id: string, patch: Partial<Output>, key = '') {
  setInst((i) => {
    const o = i.outputs.find((x) => x.id === id);
    if (o) Object.assign(o, patch);
  }, key || `out-${id}-${Object.keys(patch).join()}`);
}

setArrangeHandler((views) => setInst((i, d) => {
  for (const [id, v] of views) {
    const o = i.outputs.find((x) => x.id === id);
    if (o?.source.type !== 'screen') continue;
    o.source.view = v;
    // A layout that runs past the right edge goes round a 360° ring.
    if (v[0] + v[2] > 1.0001) {
      const s = d.screens.find((x) => x.id === (o.source as any).screen);
      if (s) s.wrap = true;
    }
  }
}));

function nextIndex(inst: Installation, node: string): number {
  const used = inst.outputs.filter((o) => o.node === node).map((o) => o.display.index);
  let i = 0;
  while (used.includes(i)) i++;
  return i;
}

export function addOutput(screenId: string, node: string, kind: Output['kind'] = 'monitor') {
  const d = doc.value!;
  const s = d.screens.find((x) => x.id === screenId) ?? d.screens[0];
  const o = makeOutput(`${kind === 'projector' ? 'Projector' : kind === 'touch' ? 'Touchscreen' : kind === 'led' ? 'LED wall' : 'Monitor'} ${d.installation.outputs.length + 1}`, node, s.id, [1920, 1080], kind, nextIndex(d.installation, node));
  if (kind !== 'projector') o.blend = { ...defaultBlend(), mode: 'off' };
  setInst((i) => void i.outputs.push(o));
  instSel.value = { kind: 'output', id: o.id };
}

function addProjector(surface: Surface) {
  const d = doc.value!;
  const node = d.installation.nodes[0]?.id ?? 'pc1';
  const o = makeOutput(`Projector ${d.installation.outputs.length + 1}`, node, surface.content.screen, [1920, 1080], 'projector', nextIndex(d.installation, node));
  const [x, y, z] = surface.position;
  const away = surface.side === 'inside' ? 0 : Math.max(2, surface.radius * 2.5, surface.width * 1.2);
  const projector: Projector = surface.side === 'inside'
    ? { position: [x, y + 0.5, z], target: [x, y, z - Math.max(1, surface.radius || surface.depth / 2)], up: [0, 1, 0], throw: 0.8, shift: [0, 0] }
    : { position: [x, y + 0.3, z + away], target: [x, y, z], up: [0, 1, 0], throw: 1.4, shift: [0, 0] };
  o.source = { type: 'surface', surface: surface.id, projector };
  setInst((i) => void i.outputs.push(o));
  instSel.value = { kind: 'output', id: o.id };
}

function addScreen() {
  const d = doc.value!;
  let w = 1920, h = 1080;
  // A new size keeps scenes of different screens apart (scenes belong to screens of their size).
  while (d.screens.some((s) => s.width === w && s.height === h)) h += 1;
  const scene = makeScene(`Screen ${d.screens.length + 1}`, w, h);
  const screen = makeScreen(`Screen ${d.screens.length + 1}`, w, h, scene.id);
  update((x) => {
    x.scenes.push(scene);
    x.screens.push(screen);
  });
  instSel.value = { kind: 'screen', id: screen.id };
}

function addSurface() {
  const d = doc.value!;
  const screen = d.screens[0];
  const s: Surface = {
    id: newId('F'), name: `Surface ${d.installation.surfaces.length + 1}`, shape: 'plane', width: 4, height: 2.25, depth: 4, radius: 2, arc: 180, tilt: 0,
    faces: [true, true, false, true, false, false], position: [0, 1.5, -3], rotation: [0, 0, 0], side: 'outside', content: { screen: screen?.id ?? '', mapping: 'uv' },
  };
  setInst((i) => void i.surfaces.push(s));
  instSel.value = { kind: 'surface', id: s.id };
  instTab.value = '3d';
}

function addNode() {
  const d = doc.value!;
  let n = d.installation.nodes.length + 1;
  while (d.installation.nodes.some((x) => x.id === `pc${n}`)) n++;
  setInst((i) => void i.nodes.push({ id: `pc${n}`, name: `Computer ${n}` }));
  instSel.value = { kind: 'node', id: `pc${n}` };
}

// ---------------------------------------------------------------- workspace

export function InstallationWorkspace() {
  const d = doc.value!;
  const [layouts, setLayouts] = useState(false);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '270px 1fr 360px', height: '100%' }}>
      <div class="scroll" style={{ borderRight: '1px solid var(--border)', background: 'var(--bg2)', padding: '8px', minHeight: 0 }}>
        <button style={{ width: '100%', marginBottom: '8px' }} onClick={() => setLayouts(true)}>Start from a layout…</button>
        <Tree />
        <SiteNotice />
      </div>
      <div class="col" style={{ minWidth: 0, minHeight: 0, gap: 0 }}>
        <div class="row" style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)' }}>
          <Tabs value={instTab.value} onChange={(v) => (instTab.value = v)} tabs={[['displays', 'Displays'], ['layout', 'Picture layout'], ['3d', '3D stage']]} />
          <span class="spacer" />
          <span class="small muted">{d.installation.outputs.length} outputs · {d.installation.nodes.length} computers · {d.screens.length} screens{d.installation.surfaces.length ? ` · ${d.installation.surfaces.length} surfaces` : ''}</span>
        </div>
        <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
          {instTab.value === 'displays' && <DisplaysView key={String(trying.value)} />}
          {instTab.value === 'layout' && <LayoutView />}
          {instTab.value === '3d' && <StageView />}
        </div>
      </div>
      <div class="scroll" style={{ borderLeft: '1px solid var(--border)', background: 'var(--bg2)', padding: '10px', minHeight: 0 }}>
        <Inspector />
      </div>
      {layouts && <LayoutsModal onClose={() => setLayouts(false)} />}
    </div>
  );
}

function Tree() {
  const d = doc.value!;
  const inst = d.installation;
  const sel = instSel.value;
  const is = (kind: string, id: string) => sel?.kind === kind && sel.id === id;
  const item = (kind: NonNullable<Sel>['kind'], id: string, label: any, extra?: any, indent = 0) => (
    <div key={`${kind}${id}`} class={`item${is(kind, id) ? ' selected' : ''}`} style={{ paddingLeft: `${8 + indent * 14}px` }} onClick={() => (instSel.value = { kind, id })}>
      <span class="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      {extra}
    </div>
  );
  const outIcon = (o: Output) => (o.kind === 'projector' ? '📽' : o.kind === 'touch' ? '☝' : o.kind === 'led' ? '▦' : '🖵');
  return (
    <>
      <Section title="Screens" actions={<button class="icon ghost" title="New screen" onClick={addScreen}>＋</button>}>
        <p class="hint" style={{ margin: '0 0 4px' }}>A screen is content with its own navigation. Outputs show screens.</p>
        <div class="list">
          {d.screens.map((s) => item('screen', s.id, <>{s.name} <span class="muted small">{s.width}×{s.height}{s.wrap ? ' ↻' : ''}</span></>,
            <span class="pill">{inst.outputs.filter((o) => screenOf(inst, o) === s.id).length}</span>))}
        </div>
      </Section>
      <Section title="Computers & outputs" actions={<button class="icon ghost" title="New computer" onClick={addNode}>＋</button>}>
        <div class="list">
          {inst.nodes.map((n) => (
            <>
              {item('node', n.id, <><b>{n.name}</b> <span class="muted small">{n.id}</span></>, <button class="icon ghost" title="New output on this computer" onClick={(e) => { e.stopPropagation(); addOutput(d.screens[0]?.id ?? '', n.id); }}>＋</button>)}
              {inst.outputs.filter((o) => o.node === n.id).map((o) => item('output', o.id, <>{outIcon(o)} {o.name}</>, <span class="small muted">{o.display.index >= 0 ? `#${o.display.index + 1}` : 'win'}</span>, 1))}
            </>
          ))}
          {inst.outputs.filter((o) => !inst.nodes.some((n) => n.id === o.node)).map((o) => item('output', o.id, <span style={{ color: 'var(--orange)' }}>⚠ {o.name} (no computer)</span>))}
        </div>
      </Section>
      <Section title="3D surfaces" actions={<button class="icon ghost" title="New surface" onClick={addSurface}>＋</button>} open={inst.surfaces.length > 0}>
        {!inst.surfaces.length && <p class="hint">For projection on curved screens, domes, rooms, globes and objects.</p>}
        <div class="list">
          {inst.surfaces.map((s) => item('surface', s.id, <>{s.name} <span class="muted small">{s.shape}</span></>))}
          {inst.surfaces.length > 0 && item('viewer', 'viewer', <>Viewer position <span class="muted small">{inst.viewer.join(', ')} m</span></>)}
        </div>
      </Section>
    </>
  );
}

/** On-site calibration stored on this computer (from the Runner) for this exhibit. */
function SiteNotice() {
  const d = doc.value!;
  const ov = siteProfile.value.outputs ?? {};
  const ids = Object.keys(ov).filter((id) => d.installation.outputs.some((o) => o.id === id));
  if (!ids.length) return null;
  const adopt = async () => {
    setInst((i) => { for (const o of i.outputs) if (ov[o.id]) Object.assign(o, ov[o.id]); });
    await api('/api/site/profile', { profile: { ...siteProfile.value, outputs: {} } }).catch(errorToast);
    toast('The calibration is now part of the exhibit.', 'ok');
  };
  const clear = async () => {
    if (await confirmBox('Clear this computer’s calibration?', 'Outputs go back to the exhibit’s own settings on this computer.', 'Clear', true)) await api('/api/site/profile', { profile: { ...siteProfile.value, outputs: {} } }).catch(errorToast);
  };
  return (
    <div class="card" style={{ marginTop: '10px', borderColor: 'var(--yellow)' }}>
      <div class="small"><b>This computer has its own calibration</b> for {ids.length} output(s), made in the Runner. It overrides the exhibit here.</div>
      <div class="row" style={{ marginTop: '6px' }}><button class="small" onClick={adopt}>Keep it in the exhibit</button><button class="small" onClick={clear}>Clear</button></div>
    </div>
  );
}

// ---------------------------------------------------------------- displays (live preview with handles)

export function DisplaysView() {
  const d = doc.value!;
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine | null>(null);
  const [rects, setRects] = useState<[string, Rect][]>([]);
  const [mode, setMode] = useState<HandleMode>(trying.value ? 'none' : 'corners');
  const [node, setNode] = useState('');
  const [blend, setBlend] = useState(false);
  const [aligning, setAligning] = useState(false);
  const inst = effectiveInstallation(d, siteProfile.value);
  const sel = instSel.value;

  useEffect(() => {
    const e = new Engine(canvas.current!, trying.value ? live : null, { editing: !trying.value, keysFromCanvas: true });
    if (!trying.value) e.followAudience(live);
    engine.current = e;
    e.setExhibit(doc.value, siteProfile.value);
    let last = '';
    e.afterFrame = () => {
      const c = canvas.current;
      if (!c) return;
      const k = c.clientWidth / Math.max(1, c.width);
      const list = e.gridLayout().map(({ o, rect }) => [o.id, rect.map((v) => v * k)] as [string, Rect]);
      const key = JSON.stringify(list);
      if (key !== last) {
        last = key;
        setRects(list);
      }
    };
    e.start();
    return () => e.dispose();
  }, []);
  useEffect(() => engine.current?.setExhibit(d, siteProfile.value), [d, siteProfile.value]);
  useEffect(() => engine.current?.setLayout({ kind: 'grid', outputs: node ? inst.outputs.filter((o) => o.node === node).map((o) => o.id) : 'all' }), [node, d]);
  useEffect(() => {
    const e = engine.current;
    if (!e) return;
    if (blend) e.blendView.add('*');
    else e.blendView.delete('*');
  }, [blend]);
  setPatternHandler((scope, pattern, target) => {
    const e = engine.current;
    if (!e) return;
    if (scope === 'raster') e.rasterPatterns[target] = pattern as any;
    else e.contentPatterns[target] = pattern as any;
    if (!pattern) { e.rasterPatterns = {}; e.contentPatterns = {}; }
  });

  const pick = (ev: MouseEvent) => {
    if (trying.value) return;
    const b = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const x = ev.clientX - b.left, y = ev.clientY - b.top;
    const hit = rects.find(([, r]) => x >= r[0] && y >= r[1] && x <= r[0] + r[2] && y <= r[1] + r[3]);
    if (hit) instSel.value = { kind: 'output', id: hit[0] };
  };

  const selected = sel?.kind === 'output' ? inst.outputs.find((o) => o.id === sel.id) : null;
  const selRect = selected ? rects.find(([id]) => id === selected.id)?.[1] : null;
  const displays = helloInfo.value.displays;
  return (
    <div class="col" style={{ height: '100%', gap: 0 }}>
      <div class="row" style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
        <Select value={node} onChange={setNode} options={[['', 'All computers'], ...d.installation.nodes.map((n) => [n.id, n.name] as [string, string])]} />
        <span class="small muted">Handles</span>
        <Tabs value={mode} onChange={setMode} tabs={[['corners', 'Corners'], ['grid', 'Grid'], ['mask', 'Masks'], ['none', 'Off']]} />
        <Check value={blend} onChange={setBlend} label="Blend weights" />
        <span class="spacer" />
        <button title="Align projectors on a flat screen with a camera (the outputs must be showing on their projectors)" onClick={() => setAligning(true)}>Camera alignment…</button>
        {helloInfo.value.desktop && (
          <button class={displays ? 'primary' : ''} title="Open this computer's outputs full screen on its displays (Escape closes in a window; use the button again to close)"
            onClick={() => api('/api/windows/show', { on: !displays }).catch(errorToast)}>{displays ? '■ Close displays' : '🖵 Show on this computer’s displays'}</button>
        )}
      </div>
      <div style={{ position: 'relative', flex: 1, minHeight: 0 }} onClick={pick as any}>
        <canvas ref={canvas} tabIndex={0} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', outline: 'none' }} />
        {rects.map(([id, r]) => {
          const o = inst.outputs.find((x) => x.id === id);
          if (!o) return null;
          const n = d.installation.nodes.find((x) => x.id === o.node);
          return (
            <div key={id} class="small" data-ui style={{ position: 'absolute', left: `${r[0]}px`, top: `${r[1] - 20}px`, maxWidth: `${r[2]}px`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: sel?.id === id ? 'var(--accent)' : 'var(--muted)', cursor: 'pointer' }}
              onClick={(e) => { e.stopPropagation(); instSel.value = { kind: 'output', id }; }}>
              {o.name} · {n?.name ?? o.node} · {o.resolution[0]}×{o.resolution[1]}{o.display.index >= 0 ? ` · display ${o.display.index + 1}` : ''}
            </div>
          );
        })}
        {selected && selRect && mode !== 'none' && (
          <WarpHandles output={selected} rect={selRect} mode={mode} active onWarp={(warp) => patchOutput(selected.id, { warp }, `warp-${selected.id}`)} onMasks={(masks) => patchOutput(selected.id, { masks }, `masks-${selected.id}`)} />
        )}
        {!rects.length && <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}><Empty>No outputs{node ? ' on this computer' : ''}. Add one with ＋ next to a computer.</Empty></div>}
      </div>
      {aligning && (
        <CameraAlign inst={inst} screens={d.screens} command={(msg) => api('/api/windows/command', msg)} onClose={() => setAligning(false)}
          onApply={(patches) => setInst((i) => { for (const x of patches) { const o = i.outputs.find((y) => y.id === x.id); if (o) Object.assign(o, x.patch); } })} />
      )}
    </div>
  );
}

let patternHandler: (scope: 'content' | 'raster', pattern: string | null, target: string) => void = () => {};
function setPatternHandler(fn: typeof patternHandler) {
  patternHandler = fn;
}

function showPattern(o: Output, scope: 'content' | 'raster', pattern: string | null) {
  const target = scope === 'raster' ? o.id : screenOf(doc.value!.installation, o) || '*';
  patternHandler(scope, pattern, pattern ? target : '*');
  if (helloInfo.value.displays) api('/api/windows/command', { cmd: 'pattern', scope, pattern, target: pattern ? target : '*' }).catch(() => {});
}

// ---------------------------------------------------------------- picture layout (output views on screens)

function LayoutView() {
  const d = doc.value!;
  const flat = d.screens.filter((s) => d.installation.outputs.some((o) => o.source.type === 'screen' && o.source.screen === s.id));
  return (
    <div class="scroll" style={{ height: '100%', padding: '14px' }}>
      <p class="hint" style={{ marginTop: 0 }}>Each box is the part of a screen an output shows. Drag boxes to move them, corners to resize (snaps to other boxes; hold Alt for free movement). Overlaps are where projectors blend.</p>
      {flat.map((s) => <ScreenMap key={s.id} screen={s} />)}
      {!flat.length && <Empty>No output shows a screen directly. Outputs that light 3D surfaces are placed in the 3D stage.</Empty>}
    </div>
  );
}

function ScreenMap(p: { screen: Screen }) {
  const d = doc.value!;
  const s = p.screen;
  const svg = useRef<SVGSVGElement>(null);
  const outs = d.installation.outputs.filter((o) => o.source.type === 'screen' && o.source.screen === s.id);
  const [drag, setDrag] = useState<{ id: string; hx: number; hy: number; start: [number, number]; orig: Rect } | null>(null);
  const [overlap, setOverlap] = useState(0.15);
  const views = outs.map((o) => (o.source as any).view as Rect);
  const x0 = Math.min(0, ...views.map((v) => v[0])), x1 = Math.max(1, ...views.map((v) => v[0] + v[2]));
  const y0 = Math.min(0, ...views.map((v) => v[1])), y1 = Math.max(1, ...views.map((v) => v[1] + v[3]));
  const W = s.width, H = s.height;
  const pad = 0.02;
  const vb = [(x0 - pad) * W, (y0 - pad) * H, (x1 - x0 + 2 * pad) * W, (y1 - y0 + 2 * pad) * H];

  const toNorm = (e: PointerEvent): [number, number] => {
    const pt = svg.current!.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const q = pt.matrixTransform(svg.current!.getScreenCTM()!.inverse());
    return [q.x / W, q.y / H];
  };
  const snap = (v: number, targets: number[], tol: number) => {
    let best = v, bd = tol;
    for (const t of targets) if (Math.abs(t - v) < bd) { bd = Math.abs(t - v); best = t; }
    return best;
  };
  const move = (e: PointerEvent) => {
    if (!drag) return;
    const p2 = toNorm(e);
    const dx = p2[0] - drag.start[0], dy = p2[1] - drag.start[1];
    let [x, y, w, h] = drag.orig;
    const others = outs.filter((o) => o.id !== drag.id).map((o) => (o.source as any).view as Rect);
    const tx = [0, 1, ...others.flatMap((v) => [v[0], v[0] + v[2]])], ty = [0, 1, ...others.flatMap((v) => [v[1], v[1] + v[3]])];
    const tol = e.altKey ? 0 : 0.012;
    if (!drag.hx && !drag.hy) {
      x += dx; y += dy;
      const sx = snap(x, tx, tol), sx2 = snap(x + w, tx, tol);
      x = sx !== x ? sx : sx2 !== x + w ? sx2 - w : x;
      const sy = snap(y, ty, tol), sy2 = snap(y + h, ty, tol);
      y = sy !== y ? sy : sy2 !== y + h ? sy2 - h : y;
    } else {
      if (drag.hx < 0) { const nx = snap(x + dx, tx, tol); w += x - nx; x = nx; }
      if (drag.hx > 0) w = snap(x + w + dx, tx, tol) - x;
      if (drag.hy < 0) { const ny = snap(y + dy, ty, tol); h += y - ny; y = ny; }
      if (drag.hy > 0) h = snap(y + h + dy, ty, tol) - y;
      // Keep the output's aspect unless Shift is held.
      const o = outs.find((x2) => x2.id === drag.id)!;
      if (!e.shiftKey && drag.hx && drag.hy) {
        const aspect = (o.resolution[0] / o.resolution[1]) * (H / W);
        h = w / aspect;
        if (drag.hy < 0) y = drag.orig[1] + drag.orig[3] - h;
      }
      w = Math.max(0.01, w);
      h = Math.max(0.01, h);
    }
    const r = (v: number) => Math.round(v * 10000) / 10000;
    patchOutput(drag.id, { source: { ...(outs.find((o) => o.id === drag.id)!.source as any), view: [r(x), r(y), r(w), r(h)] } }, `view-${drag.id}`);
  };
  const arrange = (kind: 'row' | 'column' | 'grid' | 'ring') => {
    const list = [...outs].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const n = list.length;
    let vs: Rect[];
    if (kind === 'row') vs = rowViews(n, overlap);
    else if (kind === 'column') vs = rowViews(n, overlap).map(([x]) => [0, x, 1, 1 / (n - (n - 1) * overlap)] as Rect);
    else if (kind === 'ring') vs = ringViews(n, overlap);
    else { const cols = Math.ceil(Math.sqrt(n)); vs = gridViews(cols, Math.ceil(n / cols), overlap, overlap); }
    setInst((i, dd) => {
      list.forEach((o, k) => { const x = i.outputs.find((y) => y.id === o.id)!; if (x.source.type === 'screen') x.source.view = vs[k]; });
      const sc = dd.screens.find((y) => y.id === s.id)!;
      sc.wrap = kind === 'ring';
    });
  };
  // Pixel check: content pixels each output receives versus its own resolution.
  const density = outs.map((o) => {
    const v = (o.source as any).view as Rect;
    return Math.min((v[2] * W) / o.resolution[0], (v[3] * H) / o.resolution[1]);
  });
  const ideal = outs.length ? [Math.round(Math.max(...outs.map((o) => o.resolution[0] / ((o.source as any).view as Rect)[2]))), Math.round(Math.max(...outs.map((o) => o.resolution[1] / ((o.source as any).view as Rect)[3])))] : [W, H];
  // Overlap labels between pairs.
  const overlaps: { x: number; y: number; text: string }[] = [];
  for (let i = 0; i < outs.length; i++) for (let j = i + 1; j < outs.length; j++) {
    const a = views[i], b = views[j];
    const ox = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
    const oy = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
    if (ox > 0.001 && oy > 0.001) {
      // Overlap across the blend direction: the smaller of the two relative overlaps (100% = stacked).
      const pct = Math.round(Math.min(ox / Math.min(a[2], b[2]), oy / Math.min(a[3], b[3])) * 100);
      overlaps.push({ x: Math.max(a[0], b[0]) + ox / 2, y: Math.max(a[1], b[1]) + oy / 2, text: `${pct}%` });
    }
  }
  return (
    <div class="card" style={{ marginBottom: '14px' }}>
      <div class="row" style={{ marginBottom: '6px', flexWrap: 'wrap' }}>
        <b class="grow">{s.name} · {W}×{H}{s.wrap ? ' · 360° ring' : ''}</b>
        <span class="small muted">overlap</span><Num value={overlap} min={0} max={0.5} step={0.01} width={64} onChange={setOverlap} />
        <button class="small" onClick={() => arrange('row')}>Side by side</button>
        <button class="small" onClick={() => arrange('column')}>Stacked</button>
        <button class="small" onClick={() => arrange('grid')}>Grid</button>
        <button class="small" onClick={() => arrange('ring')}>360° ring</button>
      </div>
      <svg ref={svg} viewBox={vb.join(' ')} style={{ width: '100%', maxHeight: '380px', background: '#010409', borderRadius: '6px', touchAction: 'none' }} onPointerMove={move as any} onPointerUp={() => setDrag(null)}>
        <rect x={0} y={0} width={W} height={H} fill="#0d1117" stroke="#8b949e" stroke-width={2} vector-effect="non-scaling-stroke" />
        {s.wrap && <rect x={W} y={0} width={W * (x1 - 1)} height={H} fill="#0d111780" stroke="#30363d" stroke-dasharray="6 4" vector-effect="non-scaling-stroke" />}
        {outs.map((o, i) => {
          const v = views[i];
          const color = TILE[i % TILE.length];
          const selected = instSel.value?.id === o.id;
          const [x, y, w, h] = [v[0] * W, v[1] * H, v[2] * W, v[3] * H];
          const hs = Math.min(w, h) * 0.06 + 6;
          return (
            <g key={o.id}>
              <rect x={x} y={y} width={w} height={h} fill={color} fill-opacity={0.2} stroke={color} stroke-width={selected ? 3 : 1.5} vector-effect="non-scaling-stroke" style={{ cursor: 'move' }}
                onPointerDown={(e) => { (e.currentTarget as Element).setPointerCapture(e.pointerId); instSel.value = { kind: 'output', id: o.id }; setDrag({ id: o.id, hx: 0, hy: 0, start: toNorm(e as any), orig: v }); }} />
              <text x={x + w / 2} y={y + h / 2} fill="#e6edf3" font-size={Math.max(14, Math.min(w, h) * 0.08)} text-anchor="middle" dominant-baseline="middle" style={{ pointerEvents: 'none' }}>{o.name}</text>
              {selected && [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, 0], [1, 0], [0, -1], [0, 1]].map(([hx, hy]) => (
                <rect key={`${hx}${hy}`} x={x + ((hx + 1) / 2) * w - hs / 2} y={y + ((hy + 1) / 2) * h - hs / 2} width={hs} height={hs} fill="#0d1117" stroke="#58a6ff" stroke-width={2} vector-effect="non-scaling-stroke"
                  style={{ cursor: `${hx && hy ? (hx === hy ? 'nwse' : 'nesw') : hx ? 'ew' : 'ns'}-resize` }}
                  onPointerDown={(e) => { e.stopPropagation(); (e.currentTarget as Element).setPointerCapture(e.pointerId); setDrag({ id: o.id, hx, hy, start: toNorm(e as any), orig: v }); }} />
              ))}
            </g>
          );
        })}
        {overlaps.map((ov, i) => <text key={i} x={ov.x * W} y={ov.y * H} fill="#d29922" font-size={Math.max(12, H * 0.035)} text-anchor="middle" dominant-baseline="middle" style={{ pointerEvents: 'none' }}>{ov.text}</text>)}
      </svg>
      <div class="row small" style={{ marginTop: '6px', flexWrap: 'wrap', gap: '10px' }}>
        {outs.map((o, i) => (
          <span key={o.id} class={`pill${density[i] < 0.9 ? ' yellow' : ''}`} title="Content pixels per output pixel (below 1 the picture is enlarged)">{o.name}: {density[i].toFixed(2)}×</span>
        ))}
        {(ideal[0] !== W || ideal[1] !== H) && outs.length > 0 && (
          <button class="small" onClick={() => resizeScreen(s, ideal[0], ideal[1])} title="Make the screen exactly as many pixels as the outputs show">Set screen to {ideal[0]}×{ideal[1]} (1:1 pixels)</button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 3D stage

function StageView() {
  const d = doc.value!;
  const [gizmo, setGizmo] = useState<Gizmo>('position');
  const sel = instSel.value;
  const g: Gizmo = sel?.kind === 'surface' ? (gizmo === 'none' ? 'none' : 'surface') : gizmo === 'surface' ? 'position' : gizmo;
  if (!d.installation.surfaces.length) {
    return <div style={{ display: 'grid', placeItems: 'center', height: '100%' }}><Empty>Add a 3D surface (＋ next to “3D surfaces”) to map projectors onto curved screens, domes, rooms or objects.</Empty></div>;
  }
  return (
    <div class="col" style={{ height: '100%', gap: 0 }}>
      <div class="row" style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
        <span class="small muted">Move</span>
        <Tabs value={g} onChange={setGizmo} tabs={sel?.kind === 'surface' ? [['surface', 'Surface'], ['none', 'Off']] : [['position', 'Projector'], ['target', 'Aim point'], ['none', 'Off']]} />
        <span class="spacer" />
        <span class="small muted">Colours show where each projector lands; brighter areas are overlaps.</span>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <Stage3D inst={d.installation} selected={sel} gizmo={g}
          onSelect={(kind, id) => (instSel.value = { kind, id })}
          onProjector={(id, patch) => setInst((i) => { const o = i.outputs.find((x) => x.id === id); if (o?.source.type === 'surface') Object.assign(o.source.projector, patch); }, `proj-${id}`)}
          onSurface={(id, position) => setInst((i) => { const s = i.surfaces.find((x) => x.id === id); if (s) s.position = position; }, `surf-${id}`)} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- inspector

function Inspector() {
  const d = doc.value!;
  const sel = instSel.value;
  if (sel?.kind === 'screen') {
    const s = d.screens.find((x) => x.id === sel.id);
    if (s) return <ScreenEditor screen={s} />;
  }
  if (sel?.kind === 'node') {
    const n = d.installation.nodes.find((x) => x.id === sel.id);
    if (n) return <NodeEditor id={n.id} />;
  }
  if (sel?.kind === 'surface') {
    const s = d.installation.surfaces.find((x) => x.id === sel.id);
    if (s) return <SurfaceEditor surface={s} />;
  }
  if (sel?.kind === 'viewer') return <ViewerEditor />;
  if (sel?.kind === 'output') {
    const o = d.installation.outputs.find((x) => x.id === sel.id);
    if (o) return <OutputEditor output={o} />;
  }
  return (
    <div>
      <h3>Installation</h3>
      <p class="hint">Build any arrangement from four pieces:</p>
      <ul class="hint" style={{ paddingLeft: '18px' }}>
        <li><b>Screens</b> hold content and navigation (a kiosk, a wall, a globe’s map).</li>
        <li><b>Computers</b> run the Runner; each drives one or more outputs.</li>
        <li><b>Outputs</b> are physical displays: monitors, touchscreens, projectors, LED walls. Several outputs can share a screen (video walls, blended projectors) and one computer can drive several screens.</li>
        <li><b>3D surfaces</b> are what projectors light when the screen is not flat.</li>
      </ul>
      <p class="hint">Everything here is the exhibit’s default. On site, each Runner fine-tunes displays, warping, blending and colour in its own Setup (F10), without changing the exhibit.</p>
    </div>
  );
}

function OutputEditor(p: { output: Output }) {
  const d = doc.value!;
  const o = p.output;
  const [monitors, setMonitors] = useState<any[]>([]);
  useEffect(() => {
    api('/api/site').then((r) => setMonitors(r.monitors ?? [])).catch(() => {});
  }, []);
  const inst = effectiveInstallation(d, {});
  return (
    <div>
      <div class="row" style={{ marginBottom: '6px' }}>
        <h3 class="grow" style={{ margin: 0 }}>Output</h3>
        <button class="small" onClick={() => {
          const c = { ...clone(o), id: newId('O'), name: `${o.name} copy`, display: { ...o.display, index: nextIndex(d.installation, o.node) } };
          setInst((i) => void i.outputs.push(c));
          instSel.value = { kind: 'output', id: c.id };
        }}>Duplicate</button>
        <button class="small danger" onClick={async () => {
          if (await confirmBox(`Remove ${o.name}?`, '', 'Remove', true)) { setInst((i) => void (i.outputs = i.outputs.filter((x) => x.id !== o.id))); instSel.value = null; }
        }}>Remove</button>
      </div>
      <OutputPanel output={o} inst={inst} doc={d} monitors={monitors} onPatch={(patch) => patchOutput(o.id, patch)}
        onPattern={(scope, pattern) => showPattern(o, scope, pattern)} />
      {o.source.type === 'surface' && <button class="small" onClick={() => (instTab.value = '3d')}>Place it in the 3D stage</button>}
    </div>
  );
}

async function resizeScreen(s: Screen, w: number, h: number) {
  const d = doc.value!;
  if (w === s.width && h === s.height) return;
  const scenes = d.scenes.filter((x) => x.width === s.width && x.height === s.height);
  const shared = d.screens.filter((x) => x.id !== s.id && x.width === s.width && x.height === s.height);
  const scale = scenes.some((x) => x.layers.length) && (await confirmBox('Scale the content too?', `${scenes.length} scene(s) are ${s.width}×${s.height}. Scale their layers to fit ${w}×${h}? (Otherwise layers keep their pixel positions.)`, 'Scale'));
  const sx = w / s.width, sy = h / s.height;
  const resized = (sc: any) => {
    sc.width = w;
    sc.height = h;
    if (scale) for (const l of sc.layers) { l.x = Math.round(l.x * sx); l.y = Math.round(l.y * sy); l.w = Math.round(l.w * sx); l.h = Math.round(l.h * sy); }
  };
  update((x) => {
    const screen = x.screens.find((y) => y.id === s.id)!;
    if (shared.length) {
      // Other screens keep the original scenes: this screen gets resized copies.
      const map = new Map<string, string>();
      for (const sc of scenes) {
        const c = clone(sc);
        c.id = newId('S');
        c.name = `${sc.name} (${screen.name})`;
        c.layers = c.layers.map((l: any) => ({ ...l, id: newId('L') }));
        resized(c);
        map.set(sc.id, c.id);
        x.scenes.push(c);
      }
      screen.start = map.get(screen.start) ?? screen.start;
      if (screen.idleScene) screen.idleScene = map.get(screen.idleScene) ?? screen.idleScene;
    } else for (const sc of x.scenes) if (sc.width === s.width && sc.height === s.height) resized(sc);
    screen.width = w;
    screen.height = h;
  });
  if (shared.length) toast(`Copied ${scenes.length} scene(s) for ${s.name}; ${shared.map((x) => x.name).join(', ')} keep the originals.`, 'info', 7000);
}

function ScreenEditor(p: { screen: Screen }) {
  const d = doc.value!;
  const s = p.screen;
  const set = (patch: Partial<Screen>) => update((x) => Object.assign(x.screens.find((y) => y.id === s.id)!, patch), `screen-${s.id}-${Object.keys(patch).join()}`);
  const scenes = scenesOf(d, s.id);
  const outs = d.installation.outputs.filter((o) => screenOf(d.installation, o) === s.id);
  const [w, setW] = useState(s.width);
  const [h, setH] = useState(s.height);
  useEffect(() => { setW(s.width); setH(s.height); }, [s.id, s.width, s.height]);
  return (
    <div>
      <h3>Screen</h3>
      <Field label="Name"><Text value={s.name} onChange={(name) => set({ name })} /></Field>
      <div class="row" style={{ alignItems: 'end' }}>
        <Field label="Width (px)"><Num value={w} min={16} max={32768} step={1} onChange={setW} /></Field>
        <Field label="Height (px)"><Num value={h} min={16} max={32768} step={1} onChange={setH} /></Field>
        {(w !== s.width || h !== s.height) && <button class="primary" style={{ marginBottom: '8px' }} onClick={() => resizeScreen(s, w, h)}>Apply</button>}
      </div>
      <div class="row small" style={{ flexWrap: 'wrap', gap: '4px', marginBottom: '8px' }}>
        {[[1920, 1080], [1080, 1920], [3840, 2160], [1920, 1200], [2048, 1024], [4096, 2048], [4096, 4096]].map(([a, b]) => <button key={`${a}x${b}`} class="small" onClick={() => resizeScreen(s, a, b)}>{a}×{b}</button>)}
      </div>
      <Field label="First scene"><Select value={s.start} onChange={(start) => set({ start })} options={scenes.map((x) => [x.id, x.name] as [string, string])} /></Field>
      <div class="grid2">
        <Field label="Idle after (s, 0 = never)" hint="Without touches for this long, the screen goes back"><Num value={s.idleSeconds} min={0} step={5} onChange={(idleSeconds) => set({ idleSeconds })} /></Field>
        <Field label="Idle goes to"><Select value={s.idleScene ?? ''} onChange={(idleScene) => set({ idleScene: idleScene || undefined })} options={[['', 'First scene'], ...scenes.map((x) => [x.id, x.name] as [string, string])]} /></Field>
      </div>
      <Check value={!!s.wrap} onChange={(wrap) => set({ wrap })} label="Wraps around (360° ring: the right edge continues at the left)" />
      <Section title={`Shown by ${outs.length} output(s)`}>
        <div class="list">
          {outs.map((o) => <div key={o.id} class="item" onClick={() => (instSel.value = { kind: 'output', id: o.id })}><span class="grow">{o.name}</span><span class="small muted">{d.installation.nodes.find((n) => n.id === o.node)?.name}</span></div>)}
        </div>
        <div class="row" style={{ marginTop: '6px', flexWrap: 'wrap' }}>
          <button class="small" onClick={() => addOutput(s.id, d.installation.nodes[0]?.id ?? 'pc1', 'touch')}>＋ Touchscreen</button>
          <button class="small" onClick={() => addOutput(s.id, d.installation.nodes[0]?.id ?? 'pc1', 'monitor')}>＋ Monitor</button>
          <button class="small" onClick={() => addOutput(s.id, d.installation.nodes[0]?.id ?? 'pc1', 'projector')}>＋ Projector</button>
        </div>
      </Section>
      <button class="danger small" disabled={d.screens.length <= 1} onClick={async () => {
        if (!(await confirmBox(`Remove screen “${s.name}”?`, `Its ${outs.length} output(s) are removed too. Its scenes stay (they are listed under “Other sizes” in Screens).`, 'Remove', true))) return;
        update((x) => {
          x.screens = x.screens.filter((y) => y.id !== s.id);
          x.installation.outputs = x.installation.outputs.filter((o) => !(o.source.type === 'screen' && o.source.screen === s.id));
          for (const f of x.installation.surfaces) if (f.content.screen === s.id) f.content.screen = x.screens[0].id;
          if (x.booth.screen === s.id) x.booth.screen = x.screens[0].id;
        });
        instSel.value = null;
      }}>Remove screen</button>
    </div>
  );
}

function NodeEditor(p: { id: string }) {
  const d = doc.value!;
  const n = d.installation.nodes.find((x) => x.id === p.id)!;
  const outs = d.installation.outputs.filter((o) => o.node === n.id);
  const rename = (id: string) => {
    id = id.trim().replace(/[^\w.-]/g, '-');
    if (!id || id === n.id) return;
    if (d.installation.nodes.some((x) => x.id === id)) return toast('Another computer already has that name', 'warn');
    setInst((i, dd) => {
      i.nodes.find((x) => x.id === n.id)!.id = id;
      for (const o of i.outputs) if (o.node === n.id) o.node = id;
      for (const dev of dd.devices) if (dev.node === n.id) dev.node = id;
    });
    instSel.value = { kind: 'node', id };
  };
  return (
    <div>
      <h3>Computer</h3>
      <Field label="Name"><Text value={n.name} onChange={(name) => setInst((i) => void (i.nodes.find((x) => x.id === n.id)!.name = name))} /></Field>
      <Field label="Computer id" hint="Each Runner is told which computer it is in its home screen (Network)."><Text value={n.id} onChange={rename} mono /></Field>
      <p class="hint">On site, open the Runner on that PC and choose “This computer is <code>{n.id}</code>”. The first computer (or the one you choose) is the main computer; the others follow it over the network.</p>
      <Section title={`${outs.length} output(s)`}>
        <div class="list">
          {outs.map((o) => <div key={o.id} class="item" onClick={() => (instSel.value = { kind: 'output', id: o.id })}><span class="grow">{o.name}</span><span class="small muted">{o.display.index >= 0 ? `display ${o.display.index + 1}` : 'window'}</span></div>)}
        </div>
        <button class="small" style={{ marginTop: '6px' }} onClick={() => addOutput(d.screens[0]?.id ?? '', n.id)}>＋ Output</button>
      </Section>
      <button class="danger small" disabled={d.installation.nodes.length <= 1} onClick={async () => {
        const other = d.installation.nodes.find((x) => x.id !== n.id)!;
        if (!(await confirmBox(`Remove ${n.name}?`, `Its outputs and devices move to ${other.name}.`, 'Remove', true))) return;
        setInst((i, dd) => {
          i.nodes = i.nodes.filter((x) => x.id !== n.id);
          for (const o of i.outputs) if (o.node === n.id) o.node = other.id;
          for (const dev of dd.devices) if (dev.node === n.id) dev.node = other.id;
        });
        instSel.value = null;
      }}>Remove computer</button>
    </div>
  );
}

function Vec3Input(p: { value: Vec3; onChange: (v: Vec3) => void; step?: number }) {
  return (
    <div class="grid3">
      {[0, 1, 2].map((i) => <Num key={i} value={p.value[i]} step={p.step ?? 0.01} onChange={(v) => { const n = [...p.value] as Vec3; n[i] = v; p.onChange(n); }} />)}
    </div>
  );
}

function SurfaceEditor(p: { surface: Surface }) {
  const d = doc.value!;
  const s = p.surface;
  const set = (patch: Partial<Surface>) => setInst((i) => Object.assign(i.surfaces.find((x) => x.id === s.id)!, patch), `surface-${s.id}-${Object.keys(patch).join()}`);
  const outs = d.installation.outputs.filter((o) => o.source.type === 'surface' && o.source.surface === s.id);
  const num = (k: keyof Surface, label: string, min = 0.01, step = 0.01) => <Field label={label}><Num value={s[k] as number} min={min} step={step} onChange={(v) => set({ [k]: v } as any)} /></Field>;
  return (
    <div>
      <h3>3D surface</h3>
      <Field label="Name"><Text value={s.name} onChange={(name) => set({ name })} /></Field>
      <div class="grid2">
        <Field label="Shape"><Select value={s.shape} onChange={(shape) => set({ shape })} options={[['plane', 'Flat'], ['cylinder', 'Curved (cylinder)'], ['sphere', 'Sphere'], ['dome', 'Dome'], ['box', 'Room walls'], ['mesh', 'Imported 3D model']]} /></Field>
        <Field label="Content faces"><Select value={s.side} onChange={(side) => set({ side })} options={[['outside', 'Outward (objects, globes)'], ['inside', 'Inward (domes, rooms, rings)']]} /></Field>
      </div>
      <div class="grid2">
        {s.shape === 'plane' && <>{num('width', 'Width (m)')}{num('height', 'Height (m)')}</>}
        {s.shape === 'cylinder' && <>{num('radius', 'Radius (m)')}{num('height', 'Height (m)')}{num('arc', 'Arc (°)', 1, 1)}</>}
        {s.shape === 'sphere' && num('radius', 'Radius (m)')}
        {s.shape === 'dome' && <>{num('radius', 'Radius (m)')}{num('arc', 'Coverage (°, 180 = hemisphere)', 10, 1)}{num('tilt', 'Tilt (°)', -90, 1)}</>}
        {s.shape === 'box' && <>{num('width', 'Width (m)')}{num('height', 'Height (m)')}{num('depth', 'Depth (m)')}</>}
      </div>
      {s.shape === 'box' && (
        <div class="row wrap">
          {['Front', 'Right', 'Back', 'Left', 'Floor', 'Ceiling'].map((f, i) => <Check key={f} value={s.faces?.[i] !== false} onChange={(v) => { const faces = [...(s.faces ?? [true, true, true, true, true, true])]; faces[i] = v; set({ faces }); }} label={f} />)}
        </div>
      )}
      {s.shape === 'mesh' && <Field label="3D model (OBJ, GLB or glTF with UVs)"><AssetPicker value={s.mesh ?? ''} kind="model" onChange={(mesh) => set({ mesh })} /></Field>}
      <Field label="Position (x, y, z m)"><Vec3Input value={s.position} onChange={(position) => set({ position })} /></Field>
      <Field label="Rotation (x, y, z °)"><Vec3Input value={s.rotation} step={1} onChange={(rotation) => set({ rotation })} /></Field>
      <Section title="Content">
        <div class="grid2">
          <Field label="Shows screen"><Select value={s.content.screen} onChange={(screen) => set({ content: { ...s.content, screen } })} options={d.screens.map((x) => [x.id, `${x.name} (${x.width}×${x.height})`] as [string, string])} /></Field>
          <Field label="Mapping"><Select value={s.content.mapping} onChange={(mapping) => set({ content: { ...s.content, mapping } })} options={[['uv', 'Wrap the surface (UV)'], ['equirect', '360° picture (equirectangular)'], ['fisheye', 'Dome master (fisheye)']]} /></Field>
        </div>
        <p class="hint">UV follows the surface (rings, globes, objects). 360° and dome-master content is placed by direction from the viewer position.</p>
      </Section>
      <Section title={`Lit by ${outs.length} projector(s)`}>
        <div class="list">
          {outs.map((o) => <div key={o.id} class="item" onClick={() => (instSel.value = { kind: 'output', id: o.id })}><span class="grow">{o.name}</span></div>)}
        </div>
        <button class="small" style={{ marginTop: '6px' }} onClick={() => addProjector(s)}>＋ Projector</button>
      </Section>
      <button class="danger small" onClick={async () => {
        if (!(await confirmBox(`Remove ${s.name}?`, `${outs.length} projector(s) lighting it will show its screen flat instead.`, 'Remove', true))) return;
        setInst((i) => {
          i.surfaces = i.surfaces.filter((x) => x.id !== s.id);
          for (const o of i.outputs) if (o.source.type === 'surface' && o.source.surface === s.id) o.source = { type: 'screen', screen: s.content.screen, view: [0, 0, 1, 1] };
        });
        instSel.value = null;
      }}>Remove surface</button>
    </div>
  );
}

function ViewerEditor() {
  const d = doc.value!;
  return (
    <div>
      <h3>Viewer position</h3>
      <p class="hint">Where visitors’ eyes are (metres). 360° and dome-master content is aimed from here, so it looks right from this spot.</p>
      <Field label="Position (x, y, z m)"><Vec3Input value={d.installation.viewer} onChange={(viewer) => setInst((i) => void (i.viewer = viewer), 'viewer')} /></Field>
    </div>
  );
}

function LayoutsModal(p: { onClose: () => void }) {
  const groups = [...new Set(TEMPLATES.map((t) => t.group))];
  const apply = async (name: string) => {
    if (!(await confirmBox(`Use the “${name}” layout?`, 'Screens, computers, outputs and surfaces are replaced. Scenes and their content are kept; screens of the same name and size keep their content.', 'Use layout'))) return;
    update((d) => applyTemplate(d, name));
    instSel.value = null;
    p.onClose();
    toast(`Layout “${name}” applied. Change anything: add or remove screens, outputs, computers and surfaces freely.`, 'ok', 6000);
  };
  return (
    <Modal title="Start from a layout" onClose={p.onClose} wide>
      <p class="muted">Layouts are only starting points. Every one is made of the same screens, outputs, computers and surfaces you can edit afterwards.</p>
      <div class="scroll" style={{ maxHeight: '62vh' }}>
        {groups.map((g) => (
          <div key={g} style={{ marginBottom: '12px' }}>
            <h3>{g}</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '8px' }}>
              {TEMPLATES.filter((t) => t.group === g).map((t) => (
                <button key={t.name} class="card" style={{ textAlign: 'left', cursor: 'pointer', whiteSpace: 'normal' }} onClick={() => apply(t.name)}>
                  <div style={{ fontWeight: 600 }}>{t.name}</div>
                  <div class="small muted">{t.summary}</div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}

export { surfaceSummary };
