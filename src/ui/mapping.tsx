// Advanced output editing (projection mapping with slices), shared by Studio's Mapping workspace
// and the Runner's on-site setup: choose areas of a screen (input selection), then place each one
// on the projector's picture with corner pins, smooth patches or point grids (output transformation).

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Output, Screen, Slice, Vec2 } from '../shared/model';
import { makeSlice, pointsFor, slicePoint } from '../engine/slices';
import { Field, Select, Num, Check, Text, confirmBox } from './kit';

export type SliceTool = 'warp' | 'mask';

export const HANDLE = 7;

export function useDrag() {
  return (e: PointerEvent, move: (dx: number, dy: number, ev: PointerEvent) => void, done?: () => void) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX, y0 = e.clientY;
    const mv = (ev: PointerEvent) => move(ev.clientX - x0, ev.clientY - y0, ev);
    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      done?.();
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
}

/** Outline of a slice on the output (sampled along its edges). */
function outline(s: Slice, toPx: (p: Vec2) => Vec2): string {
  const pts: Vec2[] = [];
  const n = s.warp === 'quad' ? 1 : 16;
  for (let i = 0; i <= n; i++) pts.push(slicePoint(s, i / n, 0));
  for (let i = 1; i <= n; i++) pts.push(slicePoint(s, 1, i / n));
  for (let i = n - 1; i >= 0; i--) pts.push(slicePoint(s, i / n, 1));
  for (let i = n - 1; i > 0; i--) pts.push(slicePoint(s, 0, i / n));
  return pts.map((p) => toPx(p).join(',')).join(' ');
}

export const COLORS = ['#58a6ff', '#3fb950', '#f0883e', '#bc8cff', '#f85149', '#d29922', '#39c5cf', '#db61a2'];

/**
 * Output transformation: outlines of every slice and the handles of the selected one, over an
 * output drawn at `rect` (CSS pixels: x, y, w, h).
 */
export function SliceHandles(p: { slices: Slice[]; rect: [number, number, number, number]; selected: string; onSelect: (id: string) => void; onChange: (s: Slice, done: boolean) => void; raster: Vec2 }) {
  const [x, y, w, h] = p.rect;
  const toPx = (q: Vec2): Vec2 => [x + q[0] * w, y + q[1] * h];
  const drag = useDrag();
  const sel = p.slices.find((s) => s.id === p.selected);
  const nudge = useRef<{ index: number } | null>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!sel || !nudge.current || (e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
      const step = (e.shiftKey ? 10 : 1) / Math.max(1, p.raster[0]);
      const stepY = (e.shiftKey ? 10 : 1) / Math.max(1, p.raster[1]);
      const d: Vec2 = e.key === 'ArrowLeft' ? [-step, 0] : e.key === 'ArrowRight' ? [step, 0] : e.key === 'ArrowUp' ? [0, -stepY] : e.key === 'ArrowDown' ? [0, stepY] : [0, 0];
      if (!d[0] && !d[1]) return;
      e.preventDefault();
      p.onChange(movePoint(sel, nudge.current.index, d), true);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [sel, p.raster[0], p.raster[1]]);
  const handles: Vec2[] = !sel ? [] : sel.warp === 'quad' ? sel.corners : sel.points ?? [];
  return (
    <svg style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}>
      {p.slices.map((s, i) => (
        <polygon key={s.id} points={outline(s, toPx)} fill={s.id === p.selected ? '#58a6ff14' : 'transparent'} stroke={COLORS[i % COLORS.length]} stroke-width={s.id === p.selected ? 2 : 1}
          stroke-dasharray={s.enabled ? '' : '4 3'} style={{ pointerEvents: 'visiblePainted', cursor: 'move' }}
          onPointerDown={(e) => {
            p.onSelect(s.id);
            const start = s;
            let last = s;
            drag(e as any, (dx, dy) => p.onChange((last = translate(start, dx / w, dy / h)), false), () => p.onChange(last, true));
          }} />
      ))}
      {sel?.warp === 'bezier' && sel.points && (
        <g stroke="#8b949e88" stroke-width="1">
          {[0, 1, 2, 3].map((j) => <polyline key={`r${j}`} fill="none" points={[0, 1, 2, 3].map((i) => toPx(sel.points![j * 4 + i]).join(',')).join(' ')} />)}
          {[0, 1, 2, 3].map((i) => <polyline key={`c${i}`} fill="none" points={[0, 1, 2, 3].map((j) => toPx(sel.points![j * 4 + i]).join(',')).join(' ')} />)}
        </g>
      )}
      {sel && handles.map((q, i) => {
        const [hx, hy] = toPx(q);
        const corner = sel.warp === 'quad' || (sel.warp === 'bezier' && [0, 3, 12, 15].includes(i));
        return (
          <rect key={i} x={hx - HANDLE / 2} y={hy - HANDLE / 2} width={HANDLE} height={HANDLE} fill={corner ? '#f0883e' : '#58a6ff'} stroke="#010409"
            style={{ pointerEvents: 'all', cursor: 'crosshair' }}
            onPointerDown={(e) => {
              nudge.current = { index: i };
              const start = sel;
              let last = sel;
              drag(e as any, (dx, dy, ev) => {
                let s = movePoint(start, i, [dx / w, dy / h]);
                // Alt: move the whole row and column of a grid point together.
                if (ev.altKey && start.warp === 'grid' && start.cols) s = moveRow(start, i, [dx / w, dy / h]);
                p.onChange((last = s), false);
              }, () => p.onChange(last, true));
            }} />
        );
      })}
    </svg>
  );
}

function translate(s: Slice, dx: number, dy: number): Slice {
  const mv = (q: Vec2): Vec2 => [q[0] + dx, q[1] + dy];
  return { ...s, corners: s.corners.map(mv) as Slice['corners'], points: s.points?.map(mv) };
}

export function movePoint(s: Slice, i: number, d: Vec2): Slice {
  if (s.warp === 'quad') {
    const corners = s.corners.map((q, k) => (k === i ? [q[0] + d[0], q[1] + d[1]] : q)) as Slice['corners'];
    return { ...s, corners };
  }
  const points = (s.points ?? []).map((q, k) => (k === i ? ([q[0] + d[0], q[1] + d[1]] as Vec2) : q));
  // Bezier corners carry their tangent handles along.
  if (s.warp === 'bezier' && [0, 3, 12, 15].includes(i)) {
    const near: Record<number, number[]> = { 0: [1, 4, 5], 3: [2, 7, 6], 12: [8, 13, 9], 15: [11, 14, 10] };
    for (const k of near[i]) points[k] = [points[k][0] + d[0], points[k][1] + d[1]];
  }
  return { ...s, points };
}

function moveRow(s: Slice, i: number, d: Vec2): Slice {
  const cols = s.cols ?? 2;
  const row = Math.floor(i / cols), col = i % cols;
  const points = (s.points ?? []).map((q, k) => (Math.floor(k / cols) === row || k % cols === col ? ([q[0] + d[0], q[1] + d[1]] as Vec2) : q));
  return { ...s, points };
}

/**
 * Input selection: the areas of the screen each slice shows (drag to move, corners to resize),
 * and the selected slice's mask points when masking.
 */
export function InputHandles(p: { slices: Slice[]; screen: string; defaultScreen: string; rect: [number, number, number, number]; selected: string; tool: SliceTool; onSelect: (id: string) => void; onChange: (s: Slice, done: boolean) => void }) {
  const [x, y, w, h] = p.rect;
  const drag = useDrag();
  const mine = p.slices.filter((s) => (s.screen || p.defaultScreen) === p.screen);
  const sel = mine.find((s) => s.id === p.selected);
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return (
    <svg style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}
      onPointerDown={(e) => {
        // Mask tool: click inside the selected slice's area to add a point.
        if (p.tool !== 'mask' || !sel) return;
        const svg = e.currentTarget as SVGSVGElement;
        const r = svg.getBoundingClientRect();
        const u = (e.clientX - r.left - x) / w, v = (e.clientY - r.top - y) / h;
        const [ix, iy, iw, ih] = sel.input;
        const lx = (u - ix) / iw, ly = (v - iy) / ih;
        if (lx < 0 || ly < 0 || lx > 1 || ly > 1) return;
        p.onChange({ ...sel, mask: [...(sel.mask ?? []), [Math.round(lx * 1000) / 1000, Math.round(ly * 1000) / 1000]] }, true);
      }}>
      {mine.map((s, i) => {
        const [ix, iy, iw, ih] = s.input;
        const px = x + ix * w, py = y + iy * h, pw = iw * w, ph = ih * h;
        const color = COLORS[p.slices.indexOf(s) % COLORS.length];
        return (
          <g key={s.id}>
            <rect x={px} y={py} width={pw} height={ph} fill={s.id === p.selected ? '#58a6ff14' : 'transparent'} stroke={color} stroke-width={s.id === p.selected ? 2 : 1}
              style={{ pointerEvents: p.tool === 'mask' && s.id === p.selected ? 'none' : 'visiblePainted', cursor: 'move' }}
              onPointerDown={(e) => {
                p.onSelect(s.id);
                const start = s;
                let last = s;
                drag(e as any, (dx, dy) => {
                  const nx = clamp(start.input[0] + dx / w), ny = clamp(start.input[1] + dy / h);
                  p.onChange((last = { ...start, input: [Math.min(nx, 1 - start.input[2]), Math.min(ny, 1 - start.input[3]), start.input[2], start.input[3]] }), false);
                }, () => p.onChange(last, true));
              }} />
            <text x={px + 4} y={py + 13} fill={color} font-size="11" style={{ pointerEvents: 'none' }}>{i + 1}. {s.name}</text>
            {s.id === p.selected && p.tool === 'warp' && ([[0, 0], [1, 0], [1, 1], [0, 1]] as Vec2[]).map(([cx, cy], k) => (
              <rect key={k} x={px + cx * pw - HANDLE / 2} y={py + cy * ph - HANDLE / 2} width={HANDLE} height={HANDLE} fill="#f0883e" stroke="#010409"
                style={{ pointerEvents: 'all', cursor: 'nwse-resize' }}
                onPointerDown={(e) => {
                  const start = s.input;
                  let last = s;
                  drag(e as any, (dx, dy) => {
                    let [ax, ay, aw, ah] = start;
                    let bx = ax + aw, by = ay + ah;
                    if (cx === 0) ax = clamp(ax + dx / w); else bx = clamp(bx + dx / w);
                    if (cy === 0) ay = clamp(ay + dy / h); else by = clamp(by + dy / h);
                    const nx = Math.min(ax, bx - 0.005), ny = Math.min(ay, by - 0.005);
                    p.onChange((last = { ...s, input: [nx, ny, Math.max(0.005, bx - nx), Math.max(0.005, by - ny)] }), false);
                  }, () => p.onChange(last, true));
                }} />
            ))}
            {s.id === p.selected && s.mask && s.mask.length > 0 && (
              <g>
                <polygon points={s.mask.map(([mx, my]) => `${px + mx * pw},${py + my * ph}`).join(' ')} fill={s.maskInvert ? '#f8514922' : '#3fb95022'} stroke="#d29922" stroke-dasharray="4 3" style={{ pointerEvents: 'none' }} />
                {p.tool === 'mask' && s.mask.map(([mx, my], k) => (
                  <circle key={k} cx={px + mx * pw} cy={py + my * ph} r={5} fill="#d29922" stroke="#010409" style={{ pointerEvents: 'all', cursor: 'move' }}
                    onContextMenu={(e) => { e.preventDefault(); p.onChange({ ...s, mask: s.mask!.filter((_, j) => j !== k) }, true); }}
                    onPointerDown={(e) => {
                      if ((e as PointerEvent).button !== 0) return;
                      const start = s.mask!;
                      let last = s;
                      drag(e as any, (dx, dy) => p.onChange((last = { ...s, mask: start.map((q, j) => (j === k ? [clamp(q[0] + dx / pw), clamp(q[1] + dy / ph)] as Vec2 : q)) }), false), () => p.onChange(last, true));
                    }} />
                ))}
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** List of an output's slices with add, duplicate, order and delete. */
export function SliceList(p: { output: Output; selected: string; onSelect: (id: string) => void; onSlices: (s: Slice[]) => void }) {
  const list = p.output.slices ?? [];
  const add = () => {
    const s = makeSlice(`Slice ${list.length + 1}`, [0.25, 0.25, 0.5, 0.5]);
    p.onSlices([...list, s]);
    p.onSelect(s.id);
  };
  return (
    <div>
      <div class="list">
        {list.map((s, i) => (
          <div key={s.id} class={`item${s.id === p.selected ? ' selected' : ''}`} onClick={() => p.onSelect(s.id)}>
            <span style={{ width: '10px', height: '10px', borderRadius: '2px', background: COLORS[i % COLORS.length], flex: 'none' }} />
            <input type="checkbox" checked={s.enabled} title="Shown" onClick={(e) => e.stopPropagation()} onChange={(e) => p.onSlices(list.map((x) => (x.id === s.id ? { ...x, enabled: e.currentTarget.checked } : x)))} />
            <span class="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
            <span class="actions">
              <button class="icon ghost" title="Draw later (on top)" disabled={i === list.length - 1} onClick={(e) => { e.stopPropagation(); const n = [...list]; [n[i], n[i + 1]] = [n[i + 1], n[i]]; p.onSlices(n); }}>↓</button>
              <button class="icon ghost" title="Duplicate" onClick={(e) => { e.stopPropagation(); const c = { ...structuredClone(s), id: makeSlice('').id, name: `${s.name} copy` }; p.onSlices([...list.slice(0, i + 1), c, ...list.slice(i + 1)]); p.onSelect(c.id); }}>⧉</button>
              <button class="icon ghost danger" title="Delete" onClick={async (e) => { e.stopPropagation(); if (await confirmBox(`Delete ${s.name}?`, '', 'Delete', true)) p.onSlices(list.filter((x) => x.id !== s.id)); }}>✕</button>
            </span>
          </div>
        ))}
      </div>
      {!list.length && <p class="small muted">No slices: the output shows its screen through its view, warp and blend (Installation). Add a slice to map areas of the content one by one.</p>}
      <div class="row wrap" style={{ marginTop: '6px' }}>
        <button onClick={add}>+ Slice</button>
        {!list.length && <button title="One slice with the output's current view and corner pin" onClick={() => { const s = fromOutput(p.output); p.onSlices([s]); p.onSelect(s.id); }}>Start from the current view</button>}
      </div>
    </div>
  );
}

function fromOutput(o: Output): Slice {
  const view = o.source.type === 'screen' ? o.source.view : [0, 0, 1, 1];
  const s = makeSlice('Slice 1', [view[0], view[1], view[2], view[3]], o.warp.corners.map((c) => [c[0], c[1]]) as Slice['corners']);
  return s;
}

/** Splits a screen into a grid of slices placed in the same grid on the output (LED tiles, box faces). */
export function gridSlices(cols: number, rows: number, gap = 0): Slice[] {
  const out: Slice[] = [];
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const input: [number, number, number, number] = [i / cols, j / rows, 1 / cols, 1 / rows];
      const g = gap / 2;
      const x0 = i / cols + g, y0 = j / rows + g, x1 = (i + 1) / cols - g, y1 = (j + 1) / rows - g;
      out.push(makeSlice(`Tile ${j * cols + i + 1}`, input, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]));
    }
  return out;
}

/** Properties of one slice. */
export function SlicePanel(p: { slice: Slice; output: Output; screens: Screen[]; tool: SliceTool; onTool: (t: SliceTool) => void; onChange: (patch: Partial<Slice>) => void }) {
  const s = p.slice;
  const defScreen = p.output.source.type === 'screen' ? p.output.source.screen : '';
  const scr = p.screens.find((x) => x.id === (s.screen || defScreen));
  const W = scr?.width ?? 1920, H = scr?.height ?? 1080;
  const px = (v: number, size: number) => Math.round(v * size);
  const [cols, setCols] = useState(s.cols ?? 4);
  const [rows, setRows] = useState(s.rows ?? 4);
  return (
    <div>
      <Field label="Name"><Text value={s.name} onChange={(name) => p.onChange({ name })} /></Field>
      <Field label="Content from"><Select value={s.screen ?? ''} onChange={(screen) => p.onChange({ screen: screen || undefined })} options={[['', `This output's screen${scr && !s.screen ? ` (${scr.name})` : ''}`], ...p.screens.map((x) => [x.id, x.name] as [string, string])]} /></Field>
      <h3>Input area (screen pixels)</h3>
      <div class="grid2">
        <Field label="Left"><Num value={px(s.input[0], W)} onChange={(v) => p.onChange({ input: [v / W, s.input[1], s.input[2], s.input[3]] })} /></Field>
        <Field label="Top"><Num value={px(s.input[1], H)} onChange={(v) => p.onChange({ input: [s.input[0], v / H, s.input[2], s.input[3]] })} /></Field>
        <Field label="Width"><Num value={px(s.input[2], W)} min={1} onChange={(v) => p.onChange({ input: [s.input[0], s.input[1], Math.max(1, v) / W, s.input[3]] })} /></Field>
        <Field label="Height"><Num value={px(s.input[3], H)} min={1} onChange={(v) => p.onChange({ input: [s.input[0], s.input[1], s.input[2], Math.max(1, v) / H] })} /></Field>
        <Field label="Turn"><Select value={String(s.inputRotation ?? 0)} onChange={(v) => p.onChange({ inputRotation: Number(v) as Slice['inputRotation'] })} options={[['0', 'None'], ['90', '90°'], ['180', '180°'], ['270', '270°']]} /></Field>
        <div class="row" style={{ alignSelf: 'end', marginBottom: '8px' }}>
          <label class="row small"><input type="checkbox" checked={!!s.flipX} onChange={(e) => p.onChange({ flipX: e.currentTarget.checked })} /> flip ↔</label>
          <label class="row small"><input type="checkbox" checked={!!s.flipY} onChange={(e) => p.onChange({ flipY: e.currentTarget.checked })} /> flip ↕</label>
        </div>
      </div>
      <h3>Placement on the output</h3>
      <Field label="Shape">
        <Select value={s.warp} onChange={(warp) => p.onChange(pointsFor(s, warp, cols, rows))} options={[['quad', 'Corner pin (4 points)'], ['bezier', 'Smooth patch (16 points)'], ['grid', 'Point grid']]} />
      </Field>
      {s.warp === 'grid' && (
        <div class="row" style={{ marginBottom: '8px' }}>
          <Num value={cols} min={2} max={33} onChange={(v) => setCols(Math.round(v))} width={60} /><span class="small muted">×</span><Num value={rows} min={2} max={33} onChange={(v) => setRows(Math.round(v))} width={60} />
          <button onClick={() => p.onChange(pointsFor(s, 'grid', cols, rows))}>Set points</button>
        </div>
      )}
      <div class="row wrap" style={{ marginBottom: '8px' }}>
        <button title="Put the slice where its input area is, unwarped" onClick={() => p.onChange({ warp: 'quad', corners: [[s.input[0], s.input[1]], [s.input[0] + s.input[2], s.input[1]], [s.input[0] + s.input[2], s.input[1] + s.input[3]], [s.input[0], s.input[1] + s.input[3]]], points: undefined })}>Match input</button>
        <button title="Fill the whole output" onClick={() => p.onChange({ warp: 'quad', corners: [[0, 0], [1, 0], [1, 1], [0, 1]], points: undefined })}>Fill output</button>
        <span class="small muted">Drag handles; arrow keys nudge (Shift ×10); drag the outline to move.</span>
      </div>
      <h3>Edges, mask and colour</h3>
      <div class="grid2">
        {(['Left', 'Right', 'Top', 'Bottom'] as const).map((name, i) => (
          <Field key={name} label={`Soft edge ${name.toLowerCase()} (%)`}><Num value={Math.round(s.softEdge[i] * 1000) / 10} min={0} max={50} step={0.5} onChange={(v) => { const e = [...s.softEdge] as Slice['softEdge']; e[i] = v / 100; p.onChange({ softEdge: e }); }} /></Field>
        ))}
        <Field label="Edge curve"><Num value={s.softCurve ?? 2} min={1} max={4} step={0.1} onChange={(softCurve) => p.onChange({ softCurve })} /></Field>
        <Field label="Opacity"><Num value={s.opacity} min={0} max={1} step={0.05} onChange={(opacity) => p.onChange({ opacity })} /></Field>
        <Field label="Brightness"><Num value={s.brightness} min={-1} max={1} step={0.05} onChange={(brightness) => p.onChange({ brightness })} /></Field>
        <Field label="Contrast"><Num value={s.contrast} min={0} max={3} step={0.05} onChange={(contrast) => p.onChange({ contrast })} /></Field>
        <Field label="Saturation"><Num value={s.saturation ?? 1} min={0} max={3} step={0.05} onChange={(saturation) => p.onChange({ saturation })} /></Field>
        <Field label="Hue (°)"><Num value={s.hue ?? 0} min={-180} max={180} step={1} onChange={(hue) => p.onChange({ hue })} /></Field>
      </div>
      <div class="row wrap" style={{ marginBottom: '6px' }}>
        <button class={p.tool === 'mask' ? 'on' : ''} title="Click in the input area to add mask points; drag them; right-click removes" onClick={() => p.onTool(p.tool === 'mask' ? 'warp' : 'mask')}>{p.tool === 'mask' ? 'Done masking' : 'Edit mask'}</button>
        {(s.mask?.length ?? 0) > 0 && <button class="danger" onClick={() => p.onChange({ mask: undefined })}>Remove mask</button>}
      </div>
      {(s.mask?.length ?? 0) > 0 && (
        <div class="grid2">
          <Check value={!!s.maskInvert} onChange={(maskInvert) => p.onChange({ maskInvert })} label="Hide inside instead" />
          <Field label="Mask feather"><Num value={s.maskFeather ?? 0} min={0} max={0.2} step={0.005} onChange={(maskFeather) => p.onChange({ maskFeather })} /></Field>
        </div>
      )}
    </div>
  );
}
