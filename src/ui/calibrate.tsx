// Calibration tools shared by the Runner's on-site setup and Studio's Projection workspace:
// draggable warp handles drawn over an output, and the output settings panel.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Output, Vec2, Warp, Rect, Installation, Exhibit, Mask } from '../shared/model';
import { newId } from '../shared/model';
import { gridPoints, moveGridPoint, regrid, convexQuad, rowViews, gridViews, ringViews } from '../engine/math';
import { Field, Num, Select, Check, Range, Section, Text } from './kit';
import { defaultWarp } from '../shared/defs';

export type HandleMode = 'corners' | 'grid' | 'mask' | 'none';

/** SVG handles over one output; coordinates are the output's raster (0..1). */
export function WarpHandles(p: {
  output: Output;
  rect: [number, number, number, number];
  mode: HandleMode;
  onWarp: (w: Warp) => void;
  onMasks?: (m: Mask[]) => void;
  active?: boolean;
}) {
  const { output: o, rect } = p;
  const [sel, setSel] = useState(0);
  const [drag, setDrag] = useState<{ i: number; start: Vec2; orig: Vec2 } | null>(null);
  const [maskSel, setMaskSel] = useState(-1);
  const svg = useRef<SVGSVGElement>(null);
  const [x, y, w, h] = rect;
  const res = o.resolution;
  const pts: Vec2[] = p.mode === 'corners' ? o.warp.corners : p.mode === 'grid' ? gridPoints(o.warp) : [];

  const toRaster = (e: PointerEvent | MouseEvent): Vec2 => {
    const b = svg.current!.getBoundingClientRect();
    return [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height];
  };

  const move = (i: number, r: Vec2) => {
    if (p.mode === 'corners') {
      const corners = o.warp.corners.map((c, k) => (k === i ? r : c)) as Warp['corners'];
      if (!convexQuad(corners)) return; // never fold the picture
      p.onWarp({ ...o.warp, corners });
    } else if (p.mode === 'grid') p.onWarp(moveGridPoint(o.warp, i, r));
  };

  useEffect(() => {
    if (!p.active || p.mode === 'none' || p.mode === 'mask') return;
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
      const step = (e.shiftKey ? 10 : e.altKey ? 0.25 : 1);
      const d: Record<string, Vec2> = { ArrowLeft: [-step / res[0], 0], ArrowRight: [step / res[0], 0], ArrowUp: [0, -step / res[1]], ArrowDown: [0, step / res[1]] };
      if (d[e.key] && pts[sel]) {
        e.preventDefault();
        move(sel, [pts[sel][0] + d[e.key][0], pts[sel][1] + d[e.key][1]]);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        setSel((sel + (e.shiftKey ? pts.length - 1 : 1)) % pts.length);
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const down = (i: number) => (e: PointerEvent) => {
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    setSel(i);
    setDrag({ i, start: toRaster(e), orig: pts[i] });
  };
  const onMove = (e: PointerEvent) => {
    if (!drag) return;
    const r = toRaster(e);
    // Hold Shift for fine movement (one tenth of the mouse travel).
    const k = e.shiftKey ? 0.1 : 1;
    move(drag.i, [drag.orig[0] + (r[0] - drag.start[0]) * k, drag.orig[1] + (r[1] - drag.start[1]) * k]);
  };

  // Grid lines through the warped picture.
  const lines: string[] = [];
  if (p.mode === 'grid' || p.mode === 'corners') {
    const g = p.mode === 'grid' ? o.warp.grid : { cols: 2, rows: 2 };
    const all = gridPoints(o.warp.grid.cols === g.cols ? o.warp : regrid(o.warp, g.cols, g.rows));
    for (let r = 0; r < g.rows; r++) lines.push(all.slice(r * g.cols, r * g.cols + g.cols).map(([a, b]) => `${a * 1000},${b * 1000}`).join(' '));
    for (let c = 0; c < g.cols; c++) lines.push(Array.from({ length: g.rows }, (_, r) => all[r * g.cols + c]).map(([a, b]) => `${a * 1000},${b * 1000}`).join(' '));
  }

  // Masks: click adds a point to the selected polygon.
  const addMaskPoint = (e: MouseEvent) => {
    if (p.mode !== 'mask' || !p.onMasks) return;
    const r = toRaster(e);
    const masks = o.masks.map((m) => ({ ...m, points: [...m.points] }));
    if (maskSel < 0 || !masks[maskSel]) {
      masks.push({ id: newId('M'), points: [r], feather: 0.01, invert: false });
      setMaskSel(masks.length - 1);
    } else masks[maskSel].points.push(r);
    p.onMasks(masks);
  };

  return (
    <svg
      ref={svg} viewBox="0 0 1000 1000" preserveAspectRatio="none" data-ui
      style={{ position: 'absolute', left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, overflow: 'visible', pointerEvents: p.mode === 'none' ? 'none' : 'auto', cursor: p.mode === 'mask' ? 'crosshair' : 'default' }}
      onPointerMove={onMove as any} onPointerUp={() => setDrag(null)} onClick={addMaskPoint as any}
    >
      <rect x="0" y="0" width="1000" height="1000" fill="none" stroke={p.active ? '#58a6ff' : '#8b949e'} stroke-width="2" vector-effect="non-scaling-stroke" stroke-dasharray="6 4" />
      {lines.map((l, i) => <polyline key={i} points={l} fill="none" stroke="#3fb950" stroke-width="1.5" vector-effect="non-scaling-stroke" opacity="0.8" />)}
      {o.masks.map((m, mi) => (
        <polygon key={m.id} points={m.points.map(([a, b]) => `${a * 1000},${b * 1000}`).join(' ')} fill={m.invert ? 'none' : '#f8514933'} stroke={mi === maskSel ? '#f85149' : '#f0883e'} stroke-width="2" vector-effect="non-scaling-stroke"
          onClick={(e) => { if (p.mode === 'mask') { e.stopPropagation(); setMaskSel(mi); } }} />
      ))}
      {pts.map(([a, b], i) => (
        <g key={i}>
          <circle cx={a * 1000} cy={b * 1000} r="14" fill={i === sel ? '#58a6ff' : '#0d1117cc'} stroke="#e6edf3" stroke-width="2" vector-effect="non-scaling-stroke"
            style={{ cursor: 'grab' }} transform={`translate(${a * 1000},${b * 1000}) scale(${1000 / w},${1000 / h}) translate(${-a * 1000},${-b * 1000})`}
            onPointerDown={down(i) as any} onDblClick={() => p.mode === 'grid' && p.onWarp(moveGridPoint(o.warp, i, gridPoints({ ...o.warp, grid: { ...o.warp.grid, offsets: o.warp.grid.offsets.map(() => [0, 0] as Vec2) } })[i]))} />
        </g>
      ))}
      {p.mode === 'mask' && maskSel >= 0 && (
        <text x="12" y="40" fill="#f0883e" font-size="28" style={{ transform: `scale(${1000 / w / (1000 / h)},1)` }}>click to add points · Esc ends</text>
      )}
    </svg>
  );
}

/** Output settings: display, picture, mapping, blending, colour and masks. */
export function OutputPanel(p: {
  output: Output;
  inst: Installation;
  doc: Exhibit;
  monitors?: any[];
  onPatch: (patch: Partial<Output>) => void;
  onPattern?: (scope: 'content' | 'raster', pattern: string | null) => void;
  blendView?: boolean;
  onBlendView?: (on: boolean) => void;
  site?: boolean;
}) {
  const o = p.output;
  const set = (patch: Partial<Output>) => p.onPatch(patch);
  const screens = p.doc.screens;
  const src = o.source;
  const sameScreen = src.type === 'screen' ? p.inst.outputs.filter((x) => x.source.type === 'screen' && x.source.screen === src.screen) : [];

  const arrange = (kind: 'row' | 'column' | 'grid' | 'ring', overlap: number) => {
    // Lays out every output of this screen (in name order) and blends them.
    const list = [...sameScreen].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const n = list.length;
    let views: Rect[];
    if (kind === 'row') views = rowViews(n, overlap);
    else if (kind === 'column') views = rowViews(n, overlap).map(([x, , w]) => [0, x, 1, w] as Rect);
    else if (kind === 'ring') views = ringViews(n, overlap);
    else {
      const cols = Math.ceil(Math.sqrt(n));
      views = gridViews(cols, Math.ceil(n / cols), overlap, overlap);
    }
    return { list, views };
  };

  return (
    <div class="col" style={{ gap: '2px' }}>
      <Section title="Output">
        <div class="grid2">
          <Field label="Name"><Text value={o.name} onChange={(name) => set({ name })} /></Field>
          <Field label="Kind">
            <Select value={o.kind} onChange={(kind) => set({ kind, touch: kind === 'touch' ? true : o.touch })} options={[['monitor', 'Monitor'], ['touch', 'Touchscreen'], ['projector', 'Projector'], ['led', 'LED wall']]} />
          </Field>
          <Field label="Computer">
            <Select value={o.node} onChange={(node) => set({ node })} options={p.inst.nodes.map((n) => [n.id, n.name] as [string, string])} />
          </Field>
          <Field label="Display">
            <Select
              value={o.display.monitor ? `m:${o.display.monitor}` : `i:${o.display.index}`}
              onChange={(v) => set({ display: v.startsWith('m:') ? { ...o.display, monitor: v.slice(2), index: (p.monitors ?? []).find((m) => m.name === v.slice(2))?.index ?? o.display.index } : { ...o.display, monitor: '', index: parseInt(v.slice(2)) } })}
              options={[
                ['i:-1', 'In a window (not assigned)'],
                ...(p.monitors ?? []).map((m) => [`m:${m.name}`, `${m.name} — ${m.width}×${m.height}${m.primary ? ' (main)' : ''}`] as [string, string]),
                ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => [`i:${i}`, `Display number ${i + 1}`] as [string, string]),
              ]}
            />
          </Field>
          <Field label="Resolution width"><Num value={o.resolution[0]} min={16} max={16384} step={1} onChange={(v) => set({ resolution: [v, o.resolution[1]] })} /></Field>
          <Field label="Resolution height"><Num value={o.resolution[1]} min={16} max={16384} step={1} onChange={(v) => set({ resolution: [o.resolution[0], v] })} /></Field>
          <Field label="Rotation">
            <Select value={String(o.rotation)} onChange={(v) => set({ rotation: Number(v) as Output['rotation'] })} options={[['0', 'None'], ['90', '90° clockwise'], ['180', 'Upside down (ceiling)'], ['270', '90° anticlockwise']]} />
          </Field>
          <div class="col" style={{ gap: 0, paddingTop: '14px' }}>
            <Check value={o.flipX} onChange={(flipX) => set({ flipX })} label="Mirror left–right" hint="Rear projection, Pepper's ghost" />
            <Check value={o.flipY} onChange={(flipY) => set({ flipY })} label="Mirror top–bottom" />
          </div>
        </div>
        <div class="row wrap">
          <Check value={o.touch} onChange={(touch) => set({ touch })} label="Visitors can touch it" />
          <Check value={o.audio} onChange={(audio) => set({ audio })} label="Plays the sound" />
        </div>
        {o.display.region?.length === 4 || o.display.index >= 0 ? (
          <details>
            <summary class="small muted">Use part of the display</summary>
            <div class="grid2" style={{ marginTop: '6px' }}>
              {['x', 'y', 'width', 'height'].map((k, i) => (
                <Field key={k} label={`${k} (px)`}><Num value={o.display.region?.[i] ?? (i < 2 ? 0 : o.resolution[i - 2])} step={1} onChange={(v) => {
                  const r = o.display.region?.length === 4 ? [...o.display.region] : [0, 0, o.resolution[0], o.resolution[1]];
                  r[i] = v;
                  set({ display: { ...o.display, region: r } });
                }} /></Field>
              ))}
            </div>
            <button class="small" onClick={() => set({ display: { ...o.display, region: [] } })}>Whole display</button>
          </details>
        ) : null}
      </Section>

      <Section title="Picture">
        <Field label="Shows">
          <Select
            value={src.type === 'screen' ? `s:${src.screen}` : src.type === 'surface' ? `f:${src.surface}` : src.type === 'app' ? `a:${src.app}` : src.type}
            onChange={(v) => {
              if (v.startsWith('s:')) set({ source: { type: 'screen', screen: v.slice(2), view: src.type === 'screen' ? src.view : [0, 0, 1, 1] } });
              else if (v.startsWith('f:')) set({ source: { type: 'surface', surface: v.slice(2), projector: src.type === 'surface' ? src.projector : { position: [0, 1.5, 4], target: [0, 1.5, 0], up: [0, 1, 0], throw: 1.5, shift: [0, 0] } } });
              else if (v.startsWith('a:')) set({ source: { type: 'app', app: v.slice(2) } });
            }}
            options={[
              ...screens.map((s) => [`s:${s.id}`, `Screen: ${s.name} (${s.width}×${s.height})`] as [string, string]),
              ...p.inst.surfaces.map((s) => [`f:${s.id}`, `3D surface: ${s.name} (${s.shape})`] as [string, string]),
              ...p.doc.plugins.filter((x) => x.kind === 'app').map((x) => [`a:${x.id}`, `External app: ${x.name}`] as [string, string]),
            ]}
          />
        </Field>
        {src.type === 'app' && (
          <p class="hint">This display is left to the app (Godot, Unity, a browser in kiosk mode…). While the outputs are shown, this computer starts it with <code>OPENEXHIBIT_DISPLAY=x,y,width,height</code> (where to put its window), <code>OPENEXHIBIT_OUTPUT</code>, <code>OPENEXHIBIT_URL</code> and <code>OPENEXHIBIT_TOKEN</code>, and stops it afterwards. Warping, blending and colour belong to the app. Add apps in Publish → Plug-ins and apps.</p>
        )}
        {src.type === 'screen' && (
          <>
            <div class="grid2">
              {(['Left', 'Top', 'Width', 'Height'] as const).map((k, i) => (
                <Field key={k} label={`${k} (part of screen, 0–1)`}><Num value={src.view[i]} step={0.001} onChange={(v) => { const view = [...src.view] as Rect; view[i] = v; set({ source: { ...src, view } }); }} /></Field>
              ))}
            </div>
            {sameScreen.length > 1 && (
              <ArrangeBar count={sameScreen.length} onArrange={(kind, overlap) => {
                const { list, views } = arrange(kind, overlap);
                return list.map((x, i) => [x.id, views[i]] as [string, Rect]);
              }} />
            )}
          </>
        )}
        {src.type === 'surface' && (
          <div class="col" style={{ gap: '4px' }}>
            {(['position', 'target', 'up'] as const).map((k) => (
              <Field key={k} label={`Projector ${k} (x, y, z metres)`}>
                <div class="grid3">{[0, 1, 2].map((i) => <Num key={i} value={src.projector[k][i]} step={0.01} onChange={(v) => { const vec = [...src.projector[k]] as [number, number, number]; vec[i] = v; set({ source: { ...src, projector: { ...src.projector, [k]: vec } } }); }} />)}</div>
              </Field>
            ))}
            <div class="grid3">
              <Field label="Throw ratio"><Num value={src.projector.throw} step={0.01} min={0.1} onChange={(v) => set({ source: { ...src, projector: { ...src.projector, throw: v } } })} /></Field>
              <Field label="Lens shift x"><Num value={src.projector.shift[0]} step={0.01} onChange={(v) => set({ source: { ...src, projector: { ...src.projector, shift: [v, src.projector.shift[1]] } } })} /></Field>
              <Field label="Lens shift y"><Num value={src.projector.shift[1]} step={0.01} onChange={(v) => set({ source: { ...src, projector: { ...src.projector, shift: [src.projector.shift[0], v] } } })} /></Field>
            </div>
          </div>
        )}
      </Section>

      {src.type !== 'app' && <>
      <Section title="Warp">
        <div class="row wrap">
          <span class="small muted">Grid</span>
          <Select value={`${o.warp.grid.cols}x${o.warp.grid.rows}`} onChange={(v) => { const [c, r] = v.split('x').map(Number); set({ warp: regrid(o.warp, c, r) }); }}
            options={[['2x2', 'Corners only'], ['3x3', '3 × 3'], ['4x3', '4 × 3'], ['5x4', '5 × 4'], ['5x5', '5 × 5'], ['7x5', '7 × 5'], ['9x6', '9 × 6'], ['9x9', '9 × 9'], ['13x9', '13 × 9'], ['17x10', '17 × 10']]} />
          <button onClick={() => set({ warp: { ...o.warp, grid: { ...o.warp.grid, offsets: o.warp.grid.offsets.map(() => [0, 0] as Vec2) } } })}>Flatten grid</button>
          <button class="danger" onClick={() => set({ warp: defaultWarp() })}>Reset warp</button>
        </div>
        <p class="hint" style={{ marginTop: '6px' }}>Drag the points on the output. Arrow keys move the selected point one pixel (Shift ×10, Alt ¼); Tab picks the next point; Shift while dragging is fine control; double-click a grid point to reset it.</p>
      </Section>

      <Section title="Blending">
        <div class="grid2">
          <Field label="Mode">
            <Select value={o.blend.mode} onChange={(mode) => set({ blend: { ...o.blend, mode } })} options={[['auto', 'Automatic (from overlaps)'], ['manual', 'Manual edges'], ['off', 'Off']]} />
          </Field>
          <Field label="Projector gamma" hint="2.2 for most projectors; raise if the overlap looks too bright"><Num value={o.blend.gamma} step={0.05} min={1} max={3.5} onChange={(gamma) => set({ blend: { ...o.blend, gamma } })} /></Field>
          <Field label="Blend group" hint="Outputs only blend with outputs in the same group ('' = all of the same content)"><Text value={o.blend.group} onChange={(group) => set({ blend: { ...o.blend, group } })} /></Field>
          <Field label="Stack" hint="Outputs in the same stack light the same picture together at full power"><Text value={o.blend.stack} onChange={(stack) => set({ blend: { ...o.blend, stack } })} /></Field>
        </div>
        <Field label="Curve (1 linear, 2 smooth, higher steeper)"><Range value={o.blend.curve} min={1} max={4} step={0.05} onChange={(curve) => set({ blend: { ...o.blend, curve } })} /></Field>
        {o.blend.mode === 'auto' && <Field label="Width (part of each overlap used)"><Range value={o.blend.feather} min={0.1} max={1} step={0.01} onChange={(feather) => set({ blend: { ...o.blend, feather } })} /></Field>}
        {o.blend.mode === 'manual' && (
          <div class="grid2">
            {(['Left', 'Right', 'Top', 'Bottom'] as const).map((k, i) => (
              <Field key={k} label={`${k} edge`}><Range value={o.blend.edges[i]} min={0} max={0.5} step={0.005} onChange={(v) => { const edges = [...o.blend.edges] as typeof o.blend.edges; edges[i] = v; set({ blend: { ...o.blend, edges } }); }} /></Field>
            ))}
          </div>
        )}
        {p.onBlendView && <Check value={!!p.blendView} onChange={p.onBlendView} label="Show blend weights (grey)" />}
      </Section>

      <Section title="Colour" open={false}>
        <Field label="Brightness"><Range value={o.color.brightness} min={-0.5} max={0.5} onChange={(brightness) => set({ color: { ...o.color, brightness } })} /></Field>
        <Field label="Contrast"><Range value={o.color.contrast} min={0.5} max={1.5} onChange={(contrast) => set({ color: { ...o.color, contrast } })} /></Field>
        <Field label="Saturation"><Range value={o.color.saturation} min={0} max={2} onChange={(saturation) => set({ color: { ...o.color, saturation } })} /></Field>
        <Field label="Gamma"><Range value={o.color.gamma} min={0.5} max={2} onChange={(gamma) => set({ color: { ...o.color, gamma } })} /></Field>
        <div class="grid3">
          {(['Red', 'Green', 'Blue'] as const).map((k, i) => (
            <Field key={k} label={k}><Num value={o.color.gain[i]} step={0.01} min={0} max={2} onChange={(v) => { const gain = [...o.color.gain] as typeof o.color.gain; gain[i] = v; set({ color: { ...o.color, gain } }); }} /></Field>
          ))}
        </div>
        <Field label="Black level lift (overlaps look greyer in dark scenes)" hint="Raises black where fewer projectors overlap so dark pictures look even"><Range value={o.color.blackLift} min={0} max={0.15} step={0.001} onChange={(blackLift) => set({ color: { ...o.color, blackLift } })} /></Field>
        <button onClick={() => set({ color: { brightness: 0, contrast: 1, saturation: 1, gamma: 1, gain: [1, 1, 1], blackLift: o.color.blackLift } })}>Reset colour</button>
      </Section>

      <Section title="Masks" open={o.masks.length > 0 || !!o.liveMask}>
        {o.liveMask && (p.site
          ? <Check value={o.liveMask.on} onChange={(on) => set({ liveMask: { ...o.liveMask!, on } })} label="Live mask from a camera" hint="Set up in Studio: Mapping → Masks → Live" />
          : <p class="hint">A live mask from a camera is {o.liveMask.on ? 'on' : 'set up, but off'} (Mapping → Masks → Live).</p>)}
        {o.masks.map((m, i) => (
          <div key={m.id} class="row" style={{ marginBottom: '4px' }}>
            <span class="small grow">Mask {i + 1} · {m.points.length} points</span>
            <Check value={m.invert} onChange={(invert) => set({ masks: o.masks.map((x) => (x.id === m.id ? { ...x, invert } : x)) })} label="Keep inside" />
            <Num value={m.feather} step={0.005} min={0} max={0.2} width={70} onChange={(feather) => set({ masks: o.masks.map((x) => (x.id === m.id ? { ...x, feather } : x)) })} />
            <button class="icon danger" onClick={() => set({ masks: o.masks.filter((x) => x.id !== m.id) })}>✕</button>
          </div>
        ))}
        <div class="row wrap">
          <button onClick={() => set({ masks: [...o.masks, { id: newId('M'), points: [[0.3, 0.3], [0.7, 0.3], [0.7, 0.7], [0.3, 0.7]], feather: 0.01, invert: false }] })}>+ Rectangle</button>
          <button onClick={() => set({ masks: [...o.masks, { id: newId('M'), points: Array.from({ length: 40 }, (_, k) => [0.5 + 0.35 * Math.cos((k / 40) * 2 * Math.PI), 0.5 + 0.35 * Math.sin((k / 40) * 2 * Math.PI)] as Vec2), feather: 0.01, invert: true }] })}>+ Circle (keep inside)</button>
        </div>
        <p class="hint">Masks black out parts of this output (doors, obstacles, the edge of an irregular screen). Drag mode “Mask” to click points on the output.</p>
      </Section>
      </>}

      {p.onPattern && (
        <Section title="Test patterns">
          <div class="row wrap">
            {[['grid', 'Alignment grid'], ['white', 'White'], ['gradient', 'Gradient'], ['checker', 'Checker'], ['bars', 'Colour bars'], ['black', 'Black']].map(([k, l]) => (
              <button key={k} onClick={() => p.onPattern!('content', k)}>{l}</button>
            ))}
            <button onClick={() => p.onPattern!('raster', 'id')}>Identify output</button>
            <button class="primary" onClick={() => p.onPattern!('content', null)}>Show content</button>
          </div>
          <p class="hint">Patterns are drawn across the whole screen, so overlapping projectors show the same lines: line them up, then check White and Gradient for an even blend.</p>
        </Section>
      )}
    </div>
  );
}

function ArrangeBar(p: { count: number; onArrange: (kind: 'row' | 'column' | 'grid' | 'ring', overlap: number) => [string, Rect][] }) {
  const [overlap, setOverlap] = useState(0.15);
  return (
    <div class="card" style={{ padding: '8px', margin: '6px 0' }}>
      <div class="small muted" style={{ marginBottom: '4px' }}>{p.count} outputs show this screen. Arrange them all:</div>
      <div class="row wrap">
        <span class="small">overlap</span>
        <Num value={overlap} step={0.01} min={0} max={0.5} width={70} onChange={setOverlap} />
        {(['row', 'column', 'grid', 'ring'] as const).map((k) => (
          <button key={k} onClick={() => arrangeAll(p.onArrange(k, overlap))}>{k === 'row' ? 'Side by side' : k === 'column' ? 'Stacked' : k === 'grid' ? 'Grid' : '360° ring'}</button>
        ))}
      </div>
    </div>
  );
}

/** Set by the host page: applies views to several outputs at once. */
export let arrangeAll: (views: [string, Rect][]) => void = () => {};
export function setArrangeHandler(fn: (views: [string, Rect][]) => void) {
  arrangeAll = fn;
}
