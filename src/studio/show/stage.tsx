// The stage: the show's screen as the outputs get it (scene + media cues at the playhead), with its displays drawn
// over it. Cues are moved, scaled and turned here; media dropped here starts at the playhead where it was dropped.
// In displays mode the displays themselves are moved and sized (their part of the stage).

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Exhibit, MediaCue, Output } from '../../shared/model';
import { Engine } from '../../engine/engine';
import { cueRect, cueValue } from '../../engine/show/show';
import { doc, update, live } from '../state';
import {
  current, stageOf, playhead, selCues, inspect, previewTransports, isPlaying, muted, changeCue, setAtPlayhead, addCue, DRAG_TYPE,
  type MediaItem, displaysMode,
} from './state';

type Drag =
  | { kind: 'pan'; x: number; y: number; pan: [number, number] }
  | { kind: 'move' | 'scale' | 'rotate'; x: number; y: number; cx: number; cy: number; orig: { id: string; x: number; y: number; scale: number; rotation: number }[] }
  | { kind: 'display'; x: number; y: number; id: string; view: [number, number, number, number]; corner: boolean };

/** Cues of the current timeline on the stage at the playhead (front first). */
function activeCues(): { cue: MediaCue; rel: number }[] {
  const tl = current.value;
  const out: { cue: MediaCue; rel: number }[] = [];
  for (const layer of tl?.layers ?? []) {
    if (layer.muted) continue;
    for (const cue of layer.cues) {
      const rel = playhead.value - cue.start;
      if (rel >= 0 && rel < cue.duration) out.push({ cue, rel });
    }
  }
  return out;
}

function corners(c: MediaCue, rel: number): [number, number][] {
  const r = cueRect(c, rel);
  const a = (r.rotation * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const dx = (sx * r.w) / 2, dy = (sy * r.h) / 2;
    return [r.cx + dx * cos - dy * sin, r.cy + dx * sin + dy * cos];
  });
}

function inside(c: MediaCue, rel: number, x: number, y: number): boolean {
  const r = cueRect(c, rel);
  const a = (-r.rotation * Math.PI) / 180;
  const dx = x - r.cx, dy = y - r.cy;
  const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
  return Math.abs(lx) <= r.w / 2 && Math.abs(ly) <= r.h / 2;
}

export function displaysOf(d: Exhibit, screen: string): Output[] {
  return d.installation.outputs.filter((o) => o.source.type === 'screen' && o.source.screen === screen);
}

export function Stage() {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine | null>(null);
  const [view, setView] = useState<{ zoom: number; pan: [number, number] }>({ zoom: 0.4, pan: [20, 20] });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState(false);
  const d = doc.value!;
  const tl = current.value;
  const sid = stageOf(tl, d);
  const screen = d.screens.find((s) => s.id === sid);
  const W = screen?.width ?? 1920, H = screen?.height ?? 1080;
  // Re-render with the playhead and transport.
  void playhead.value;
  void isPlaying.value;

  useEffect(() => {
    const e = new Engine(canvas.current!, null, { editing: true });
    e.clock = live.clock;
    engine.current = e;
    e.start();
    (window as any).__showStage = e;
    return () => e.dispose();
  }, []);
  useEffect(() => engine.current?.setExhibit(d, {}), [d]);
  useEffect(() => {
    engine.current?.setLayout({ kind: 'show', screen: sid, zoom: view.zoom, pan: view.pan, transports: previewTransports, audio: isPlaying.value && !muted.value });
  }, [sid, view, isPlaying.value, muted.value]);

  const fit = () => {
    const r = host.current?.getBoundingClientRect();
    if (!r || !r.width) return;
    const z = Math.min((r.width - 40) / W, (r.height - 40) / H);
    setView({ zoom: z, pan: [(r.width - W * z) / 2, (r.height - H * z) / 2] });
  };
  useEffect(() => {
    fit();
    const ro = new ResizeObserver(() => fit());
    if (host.current) ro.observe(host.current);
    return () => ro.disconnect();
  }, [sid, W, H]);

  const toStage = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = host.current!.getBoundingClientRect();
    return [(e.clientX - r.left - view.pan[0]) / view.zoom, (e.clientY - r.top - view.pan[1]) / view.zoom];
  };
  const sx = (x: number) => view.pan[0] + x * view.zoom;
  const sy = (y: number) => view.pan[1] + y * view.zoom;

  const active = activeCues();
  const selected = active.filter((a) => selCues.value.includes(a.cue.id));
  const outs = displaysOf(d, sid);

  const down = (e: PointerEvent) => {
    if ((e.target as Element).closest('[data-handle]')) return;
    const [x, y] = toStage(e);
    host.current!.setPointerCapture(e.pointerId);
    if (e.button === 1 || (e.button === 0 && e.altKey && !displaysMode.value)) {
      setDrag({ kind: 'pan', x: e.clientX, y: e.clientY, pan: view.pan });
      return;
    }
    if (displaysMode.value) {
      const o = [...outs].reverse().find((o) => {
        const v = (o.source as any).view as [number, number, number, number];
        return x >= v[0] * W && y >= v[1] * H && x <= (v[0] + v[2]) * W && y <= (v[1] + v[3]) * H;
      });
      if (o) {
        inspect.value = { kind: 'display', id: o.id };
        setDrag({ kind: 'display', x, y, id: o.id, view: [...(o.source as any).view] as [number, number, number, number], corner: false });
      } else setDrag({ kind: 'pan', x: e.clientX, y: e.clientY, pan: view.pan });
      return;
    }
    const hit = [...active].reverse().find((a) => inside(a.cue, a.rel, x, y));
    if (!hit) {
      if (!e.shiftKey) selCues.value = [];
      setDrag({ kind: 'pan', x: e.clientX, y: e.clientY, pan: view.pan });
      return;
    }
    if (e.shiftKey) selCues.value = selCues.value.includes(hit.cue.id) ? selCues.value.filter((i) => i !== hit.cue.id) : [...selCues.value, hit.cue.id];
    else if (!selCues.value.includes(hit.cue.id)) selCues.value = [hit.cue.id];
    inspect.value = { kind: 'cue', id: hit.cue.id };
    startCueDrag('move', x, y);
  };

  const startCueDrag = (kind: 'move' | 'scale' | 'rotate', x: number, y: number) => {
    const sel = activeCues().filter((a) => selCues.value.includes(a.cue.id));
    if (!sel.length) return;
    const r = cueRect(sel[0].cue, sel[0].rel);
    setDrag({
      kind, x, y, cx: r.cx, cy: r.cy,
      orig: sel.map(({ cue, rel }) => ({ id: cue.id, x: cueValue(cue, 'x', rel), y: cueValue(cue, 'y', rel), scale: cueValue(cue, 'scale', rel), rotation: cueValue(cue, 'rotation', rel) })),
    });
  };

  const move = (e: PointerEvent) => {
    if (!drag) return;
    if (drag.kind === 'pan') {
      setView({ zoom: view.zoom, pan: [drag.pan[0] + e.clientX - drag.x, drag.pan[1] + e.clientY - drag.y] });
      return;
    }
    const [x, y] = toStage(e);
    if (drag.kind === 'display') {
      const v = [...drag.view] as [number, number, number, number];
      if (drag.corner) {
        v[2] = Math.max(0.02, drag.view[2] + (x - drag.x) / W);
        v[3] = Math.max(0.02, drag.view[3] + (y - drag.y) / H);
      } else {
        v[0] = drag.view[0] + (x - drag.x) / W;
        v[1] = drag.view[1] + (y - drag.y) / H;
        // Snap to the stage's edges and other displays' edges (a few screen pixels).
        const tol = 8 / view.zoom;
        const xs = [0, W, ...outs.filter((o) => o.id !== drag.id).flatMap((o) => { const q = (o.source as any).view; return [q[0] * W, (q[0] + q[2]) * W]; })];
        const ys = [0, H, ...outs.filter((o) => o.id !== drag.id).flatMap((o) => { const q = (o.source as any).view; return [q[1] * H, (q[1] + q[3]) * H]; })];
        for (const edge of [0, v[2] * W]) {
          const near = xs.find((s) => Math.abs(v[0] * W + edge - s) < tol);
          if (near !== undefined) { v[0] = (near - edge) / W; break; }
        }
        for (const edge of [0, v[3] * H]) {
          const near = ys.find((s) => Math.abs(v[1] * H + edge - s) < tol);
          if (near !== undefined) { v[1] = (near - edge) / H; break; }
        }
      }
      const r4 = (n: number) => Math.round(n * 10000) / 10000;
      update((dd) => {
        const o = dd.installation.outputs.find((q) => q.id === drag.id);
        if (o && o.source.type === 'screen') o.source.view = v.map(r4) as any;
      }, `sh-display-${drag.id}`);
      return;
    }
    for (const o of drag.orig) {
      changeCue(o.id, (c) => {
        if (drag.kind === 'move') {
          let nx = o.x + (x - drag.x), ny = o.y + (y - drag.y);
          if (!e.shiftKey) {
            // Snap the centre to the stage's centre lines and edges.
            const tol = 8 / view.zoom;
            for (const s of [0, W / 2, W]) if (Math.abs(nx - s) < tol) nx = s;
            for (const s of [0, H / 2, H]) if (Math.abs(ny - s) < tol) ny = s;
          }
          setAtPlayhead(c, 'x', Math.round(nx));
          setAtPlayhead(c, 'y', Math.round(ny));
        } else if (drag.kind === 'scale') {
          const d0 = Math.hypot(drag.x - drag.cx, drag.y - drag.cy), d1 = Math.hypot(x - drag.cx, y - drag.cy);
          setAtPlayhead(c, 'scale', Math.max(0.01, Math.round(o.scale * (d1 / Math.max(1, d0)) * 1000) / 1000));
        } else {
          const a0 = Math.atan2(drag.y - drag.cy, drag.x - drag.cx), a1 = Math.atan2(y - drag.cy, x - drag.cx);
          let r = o.rotation + ((a1 - a0) * 180) / Math.PI;
          if (e.shiftKey) r = Math.round(r / 15) * 15;
          setAtPlayhead(c, 'rotation', Math.round(r * 10) / 10);
        }
      }, `sh-stage-${drag.kind}`);
    }
  };

  const up = () => setDrag(null);

  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = host.current!.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const k = Math.exp(-e.deltaY * 0.0015);
    const z = Math.max(0.02, Math.min(8, view.zoom * k));
    setView({ zoom: z, pan: [mx - ((mx - view.pan[0]) * z) / view.zoom, my - ((my - view.pan[1]) * z) / view.zoom] });
  };

  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const raw = e.dataTransfer?.getData(DRAG_TYPE);
    if (!raw) return;
    const item = JSON.parse(raw) as MediaItem;
    const [x, y] = toStage(e);
    addCue(item, playhead.value, null, Math.round(x), Math.round(y));
  };

  // Blend zones: where displays overlap.
  const zones: [number, number, number, number][] = [];
  outs.forEach((a, i) => outs.slice(i + 1).forEach((b) => {
    const p = (a.source as any).view, q = (b.source as any).view;
    const x0 = Math.max(p[0], q[0]), y0 = Math.max(p[1], q[1]), x1 = Math.min(p[0] + p[2], q[0] + q[2]), y1 = Math.min(p[1] + p[3], q[1] + q[3]);
    if (x1 > x0 && y1 > y0) zones.push([x0 * W, y0 * H, (x1 - x0) * W, (y1 - y0) * H]);
  }));
  const nodeName = (id: string) => d.installation.nodes.find((n) => n.id === id)?.name ?? id;

  return (
    <div class={`sh-stage${over ? ' over' : ''}`} ref={host} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={wheel}
      onDragOver={(e) => { if (e.dataTransfer?.types.includes(DRAG_TYPE)) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={drop}
      onDblClick={(e) => { const [x, y] = toStage(e); const hit = [...active].reverse().find((a) => inside(a.cue, a.rel, x, y)); if (hit) inspect.value = { kind: 'cue', id: hit.cue.id }; }}>
      <canvas ref={canvas} />
      <svg class="sh-over">
        <rect x={sx(0)} y={sy(0)} width={W * view.zoom} height={H * view.zoom} class="sh-stage-edge" />
        {zones.map((z, i) => <rect key={i} x={sx(z[0])} y={sy(z[1])} width={z[2] * view.zoom} height={z[3] * view.zoom} class="sh-zone" />)}
        {outs.map((o) => {
          const v = (o.source as any).view as number[];
          const x = sx(v[0] * W), y = sy(v[1] * H), w = v[2] * W * view.zoom, h = v[3] * H * view.zoom;
          const sel = inspect.value?.kind === 'display' && inspect.value.id === o.id;
          return (
            <g key={o.id} class={`sh-display${sel ? ' on' : ''}${displaysMode.value ? ' edit' : ''}`}>
              <rect x={x} y={y} width={w} height={h} />
              <text x={x + 6} y={y + 15}>{o.name} · {nodeName(o.node)} · {o.resolution[0]}×{o.resolution[1]}</text>
              {displaysMode.value && sel && (
                <rect data-handle class="sh-handle" x={x + w - 6} y={y + h - 6} width={12} height={12}
                  onPointerDown={(e) => { e.stopPropagation(); host.current!.setPointerCapture(e.pointerId); const [px, py] = toStage(e); setDrag({ kind: 'display', x: px, y: py, id: o.id, view: [...v] as any, corner: true }); }} />
              )}
            </g>
          );
        })}
        {!displaysMode.value && active.map(({ cue, rel }) => {
          const pts = corners(cue, rel).map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ');
          return <polygon key={cue.id} points={pts} class={`sh-cue-out${selCues.value.includes(cue.id) ? ' on' : ''}`} />;
        })}
        {!displaysMode.value && selected.length > 0 && (() => {
          const { cue, rel } = selected[0];
          const c = corners(cue, rel);
          const top: [number, number] = [(c[0][0] + c[1][0]) / 2, (c[0][1] + c[1][1]) / 2];
          const r = cueRect(cue, rel);
          const a = (r.rotation * Math.PI) / 180;
          const knob: [number, number] = [top[0] + Math.sin(a) * (28 / view.zoom), top[1] - Math.cos(a) * (28 / view.zoom)];
          const handle = (kind: 'scale' | 'rotate') => (e: PointerEvent) => {
            e.stopPropagation();
            host.current!.setPointerCapture(e.pointerId);
            const [x, y] = toStage(e);
            startCueDrag(kind, x, y);
          };
          return (
            <g>
              <line x1={sx(top[0])} y1={sy(top[1])} x2={sx(knob[0])} y2={sy(knob[1])} class="sh-rot-line" />
              <circle data-handle class="sh-handle round" cx={sx(knob[0])} cy={sy(knob[1])} r={6} onPointerDown={handle('rotate')} />
              {c.map(([x, y], i) => <rect key={i} data-handle class="sh-handle" x={sx(x) - 5} y={sy(y) - 5} width={10} height={10} onPointerDown={handle('scale')} />)}
            </g>
          );
        })()}
      </svg>
      <div class="sh-stage-bar">
        <span class="mono small">{screen?.name ?? '—'} · {W}×{H}</span>
        <button class="small" onClick={fit} title="Fit the stage in the window">Fit</button>
        <span class="mono small muted">{Math.round(view.zoom * 100)} %</span>
      </div>
    </div>
  );
}
