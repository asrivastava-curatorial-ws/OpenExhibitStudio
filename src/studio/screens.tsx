// Screens workspace: screens and their scenes, the layer list, the scene canvas (move, resize,
// rotate, snap, drop files) and the inspector.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Layer, LayerType, Scene } from '../shared/model';
import { clone, newId } from '../shared/model';
import { LAYERS, LAYER, makeLayer, makeScene, scenesOf } from '../shared/defs';
import { pluginHost } from '../engine/plugins';
import { Engine } from '../engine/engine';
import { doc, update, scene, sceneId, selection, selectedLayers, trying, live } from './state';
import { LayerInspector, SceneInspector, patchLayer } from './inspector';
import { importFiles, probe } from './media-import';
import { confirmBox, promptBox, Empty, Section } from '../ui/kit';

// ---------------------------------------------------------------- left: screens, scenes, layers

export function ScenesPanel() {
  const d = doc.value!;
  const shown = new Set<string>();
  const addScene = (w: number, h: number) => {
    const s = makeScene(`Scene ${d.scenes.length + 1}`, w, h, scene.value?.background ?? '#0d1117');
    update((x) => void x.scenes.push(s));
    sceneId.value = s.id;
    selection.value = [];
  };
  const groups = d.screens.map((sc) => {
    const list = scenesOf(d, sc.id).filter((s) => s.width === sc.width && s.height === sc.height);
    list.forEach((s) => shown.add(s.id));
    return { sc, list };
  });
  const other = d.scenes.filter((s) => !shown.has(s.id));
  const item = (s: Scene, start: boolean) => (
    <div key={s.id} class={`item${s.id === scene.value?.id ? ' selected' : ''}`} onClick={() => { sceneId.value = s.id; selection.value = []; }}
      onDblClick={async () => { const n = await promptBox('Rename scene', s.name); if (n) update((x) => void (x.scenes.find((y) => y.id === s.id)!.name = n)); }}>
      <span style={{ width: '14px', color: start ? 'var(--yellow)' : 'transparent' }}>★</span>
      <span class="grow">{s.name}</span>
      <span class="actions">
        <button class="icon ghost" title="Duplicate" onClick={(e) => { e.stopPropagation(); duplicateScene(s); }}>⧉</button>
        <button class="icon ghost danger" title="Delete" onClick={(e) => { e.stopPropagation(); deleteScene(s); }}>✕</button>
      </span>
    </div>
  );
  return (
    <div class="col" style={{ gap: 0, height: '100%' }}>
      <div class="scroll" style={{ flex: '1 1 50%', padding: '8px' }}>
        {groups.map(({ sc, list }) => (
          <Section key={sc.id} title={`${sc.name} · ${sc.width}×${sc.height}`} actions={<button class="icon ghost" title="New scene for this screen" onClick={() => addScene(sc.width, sc.height)}>＋</button>}>
            <div class="list">{list.map((s) => item(s, sc.start === s.id))}</div>
            {list.length > 1 && (
              <div class="small muted" style={{ padding: '2px 8px' }}>
                Start: <select style={{ width: 'auto', padding: '0 4px' }} value={sc.start} onChange={(e) => update((x) => void (x.screens.find((y) => y.id === sc.id)!.start = e.currentTarget.value))}>
                  {list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
            )}
          </Section>
        ))}
        {other.length > 0 && <Section title="Other sizes"><div class="list">{other.map((s) => item(s, false))}</div></Section>}
      </div>
      <div class="scroll" style={{ flex: '1 1 50%', borderTop: '1px solid var(--border)', padding: '8px' }}>
        <LayersList />
      </div>
    </div>
  );
}

function duplicateScene(s: Scene) {
  const copy = clone(s);
  copy.id = newId('S');
  copy.name = `${s.name} copy`;
  copy.layers = copy.layers.map((l) => ({ ...l, id: newId('L') }));
  update((d) => void d.scenes.splice(d.scenes.findIndex((x) => x.id === s.id) + 1, 0, copy));
  sceneId.value = copy.id;
}

async function deleteScene(s: Scene) {
  const d = doc.value!;
  if (d.scenes.length <= 1) return;
  if (d.screens.some((x) => x.start === s.id)) {
    const other = scenesOf(d, d.screens.find((x) => x.start === s.id)!.id).filter((x) => x.id !== s.id);
    if (!other.length) return void (await confirmBox('This is the only scene of its screen', 'Add another scene first, or change the screen in Installation.'));
  }
  if (!(await confirmBox(`Delete scene “${s.name}”?`, 'Its layers are deleted too. Rules that go to it stop working.', 'Delete', true))) return;
  update((x) => {
    x.scenes = x.scenes.filter((y) => y.id !== s.id);
    for (const sc of x.screens) if (sc.start === s.id) sc.start = scenesOf(x, sc.id)[0]?.id ?? x.scenes[0].id;
  });
  sceneId.value = d.scenes.find((x) => x.id !== s.id)!.id;
}

function LayersList() {
  const s = scene.value;
  if (!s) return null;
  const move = (id: string, delta: number) => update((d) => {
    const sc = d.scenes.find((x) => x.id === s.id)!;
    const i = sc.layers.findIndex((l) => l.id === id);
    const [l] = sc.layers.splice(i, 1);
    sc.layers.splice(Math.max(0, Math.min(sc.layers.length, i + delta)), 0, l);
  });
  return (
    <Section title={`Layers · ${s.name}`}>
      {!s.layers.length && <Empty>Add a layer from the toolbar, or drop files onto the scene.</Empty>}
      <div class="list">
        {[...s.layers].reverse().map((l) => (
          <div key={l.id} class={`item${selection.value.includes(l.id) ? ' selected' : ''}`}
            onClick={(e) => (selection.value = e.shiftKey ? toggle(selection.value, l.id) : [l.id])}>
            <span style={{ width: '18px', textAlign: 'center', opacity: 0.8 }}>{LAYER[l.type]?.icon}</span>
            <span class="grow" style={{ opacity: l.visible ? 1 : 0.5 }}>{l.name}</span>
            <span class="actions">
              <button class="icon ghost" title="Bring forward" onClick={(e) => { e.stopPropagation(); move(l.id, 1); }}>↑</button>
              <button class="icon ghost" title="Send backward" onClick={(e) => { e.stopPropagation(); move(l.id, -1); }}>↓</button>
            </span>
            <button class="icon ghost" title={l.visible ? 'Hide at start' : 'Show at start'} onClick={(e) => { e.stopPropagation(); patchLayer(l.id, { visible: !l.visible }); }}>{l.visible ? '◉' : '○'}</button>
            <button class="icon ghost" title={l.locked ? 'Unlock' : 'Lock'} onClick={(e) => { e.stopPropagation(); patchLayer(l.id, { locked: !l.locked }); }}>{l.locked ? '🔒' : '·'}</button>
          </div>
        ))}
      </div>
    </Section>
  );
}

function toggle(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

// ---------------------------------------------------------------- right: inspector

export function InspectorPanel() {
  const sel = selectedLayers.value;
  const s = scene.value;
  if (!s) return null;
  return (
    <div class="scroll" style={{ height: '100%', padding: '10px' }}>
      {sel.length === 1 ? <LayerInspector layer={sel[0]} /> : sel.length > 1 ? <MultiInspector layers={sel} /> : <SceneInspector scene={s} />}
    </div>
  );
}

function MultiInspector(p: { layers: Layer[] }) {
  const align = (how: string) => update((d) => {
    const sc = d.scenes.find((x) => x.id === scene.value!.id)!;
    const ls = sc.layers.filter((l) => p.layers.some((x) => x.id === l.id));
    const minX = Math.min(...ls.map((l) => l.x)), maxX = Math.max(...ls.map((l) => l.x + l.w));
    const minY = Math.min(...ls.map((l) => l.y)), maxY = Math.max(...ls.map((l) => l.y + l.h));
    for (const l of ls) {
      if (how === 'left') l.x = minX;
      if (how === 'right') l.x = maxX - l.w;
      if (how === 'hcenter') l.x = (minX + maxX) / 2 - l.w / 2;
      if (how === 'top') l.y = minY;
      if (how === 'bottom') l.y = maxY - l.h;
      if (how === 'vcenter') l.y = (minY + maxY) / 2 - l.h / 2;
    }
    if (how === 'hdist' || how === 'vdist') {
      const key = how === 'hdist' ? 'x' : 'y';
      const size = how === 'hdist' ? 'w' : 'h';
      const sorted = [...ls].sort((a, b) => a[key] - b[key]);
      const total = sorted.reduce((s, l) => s + l[size], 0);
      const span = (how === 'hdist' ? maxX - minX : maxY - minY) - total;
      let pos = how === 'hdist' ? minX : minY;
      for (const l of sorted) {
        l[key] = pos;
        pos += l[size] + span / Math.max(1, sorted.length - 1);
      }
    }
  });
  return (
    <div>
      <h3>{p.layers.length} layers</h3>
      <div class="grid3">
        {[['left', 'Left'], ['hcenter', 'Centre'], ['right', 'Right'], ['top', 'Top'], ['vcenter', 'Middle'], ['bottom', 'Bottom'], ['hdist', 'Space across'], ['vdist', 'Space down']].map(([k, l]) => (
          <button key={k} onClick={() => align(k)}>{l}</button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- centre: the scene canvas

type Drag =
  | { kind: 'move'; start: [number, number]; orig: Record<string, [number, number]> }
  | { kind: 'resize'; id: string; hx: number; hy: number; start: [number, number]; orig: Layer }
  | { kind: 'rotate'; id: string; center: [number, number] }
  | { kind: 'marquee'; start: [number, number]; now: [number, number] }
  | { kind: 'pan'; start: [number, number]; pan: [number, number] };

let clipboard: Layer[] = [];
// Hold Space (or use the middle/right mouse button) to pan the canvas.
let spaceHeld = false;
window.addEventListener('keydown', (e) => { if (e.code === 'Space' && !(e.target as HTMLElement)?.closest?.('input,textarea,select')) spaceHeld = true; });
window.addEventListener('keyup', (e) => { if (e.code === 'Space') spaceHeld = false; });

export function SceneCanvas() {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine | null>(null);
  const [view, setView] = useState<{ zoom: number; pan: [number, number] }>({ zoom: 0.5, pan: [20, 20] });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [guides, setGuides] = useState<{ x: number[]; y: number[] }>({ x: [], y: [] });
  const [snap, setSnap] = useState(true);
  const s = scene.value;
  const d = doc.value!;

  useEffect(() => {
    const e = new Engine(canvas.current!, null, { editing: true });
    e.followAudience(live);
    engine.current = e;
    e.start();
    return () => e.dispose();
  }, []);
  useEffect(() => engine.current?.setExhibit(d, {}), [d]);
  useEffect(() => {
    if (s) engine.current?.setLayout({ kind: 'scene', scene: s.id, zoom: view.zoom, pan: view.pan });
  }, [s?.id, view]);

  const fit = () => {
    if (!s || !host.current) return;
    const r = host.current.getBoundingClientRect();
    const z = Math.min((r.width - 40) / s.width, (r.height - 40) / s.height);
    setView({ zoom: z, pan: [(r.width - s.width * z) / 2, (r.height - s.height * z) / 2] });
  };
  useEffect(() => {
    fit();
    const ro = new ResizeObserver(() => fit());
    if (host.current) ro.observe(host.current);
    return () => ro.disconnect();
  }, [s?.id, s?.width, s?.height]);

  const toScene = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = host.current!.getBoundingClientRect();
    return [(e.clientX - r.left - view.pan[0]) / view.zoom, (e.clientY - r.top - view.pan[1]) / view.zoom];
  };

  const hit = (x: number, y: number): Layer | null => {
    if (!s) return null;
    for (let i = s.layers.length - 1; i >= 0; i--) {
      const l = s.layers[i];
      if (l.locked) continue;
      const a = (-l.rotation * Math.PI) / 180;
      const cx = l.x + l.w / 2, cy = l.y + l.h / 2;
      const lx = (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a), ly = (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a);
      if (Math.abs(lx) <= l.w / 2 && Math.abs(ly) <= l.h / 2) return l;
    }
    return null;
  };

  const down = (e: PointerEvent) => {
    if (!s) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    host.current?.focus();
    const p = toScene(e);
    if (e.button === 1 || e.button === 2 || spaceHeld) return setDrag({ kind: 'pan', start: [e.clientX, e.clientY], pan: view.pan });
    const l = hit(p[0], p[1]);
    if (!l) {
      if (!e.shiftKey) selection.value = [];
      return setDrag({ kind: 'marquee', start: p, now: p });
    }
    let sel = selection.value;
    if (e.shiftKey) sel = toggle(sel, l.id);
    else if (!sel.includes(l.id)) sel = [l.id];
    selection.value = sel;
    const orig: Record<string, [number, number]> = {};
    for (const x of s.layers) if (sel.includes(x.id)) orig[x.id] = [x.x, x.y];
    setDrag({ kind: 'move', start: p, orig });
  };

  const move = (e: PointerEvent) => {
    if (!drag || !s) return;
    const p = toScene(e);
    const free = e.altKey || !snap;
    if (drag.kind === 'pan') return setView({ ...view, pan: [drag.pan[0] + e.clientX - drag.start[0], drag.pan[1] + e.clientY - drag.start[1]] });
    if (drag.kind === 'marquee') {
      setDrag({ ...drag, now: p });
      const [x0, x1] = [Math.min(drag.start[0], p[0]), Math.max(drag.start[0], p[0])];
      const [y0, y1] = [Math.min(drag.start[1], p[1]), Math.max(drag.start[1], p[1])];
      selection.value = s.layers.filter((l) => !l.locked && l.x < x1 && l.x + l.w > x0 && l.y < y1 && l.y + l.h > y0).map((l) => l.id);
      return;
    }
    if (drag.kind === 'move') {
      let dx = p[0] - drag.start[0], dy = p[1] - drag.start[1];
      const ids = Object.keys(drag.orig);
      const g = { x: [] as number[], y: [] as number[] };
      if (!free) {
        // Snap the moving group's box to other layers and the scene (edges and centres).
        const box = groupBox(s.layers.filter((l) => ids.includes(l.id)).map((l) => ({ ...l, x: drag.orig[l.id][0] + dx, y: drag.orig[l.id][1] + dy })));
        const targets = snapTargets(s, ids);
        const tol = 6 / view.zoom;
        const sx = bestSnap([box.x, box.x + box.w / 2, box.x + box.w], targets.x, tol);
        const sy = bestSnap([box.y, box.y + box.h / 2, box.y + box.h], targets.y, tol);
        if (sx) { dx += sx.delta; g.x.push(sx.at); } else dx = Math.round((drag.orig[ids[0]][0] + dx) / 8) * 8 - drag.orig[ids[0]][0];
        if (sy) { dy += sy.delta; g.y.push(sy.at); } else dy = Math.round((drag.orig[ids[0]][1] + dy) / 8) * 8 - drag.orig[ids[0]][1];
      }
      setGuides(g);
      update((x) => {
        for (const l of x.scenes.find((y) => y.id === s.id)!.layers) if (drag.orig[l.id]) {
          l.x = Math.round(drag.orig[l.id][0] + dx);
          l.y = Math.round(drag.orig[l.id][1] + dy);
        }
      }, 'move');
      return;
    }
    if (drag.kind === 'resize') {
      const o = drag.orig;
      const a = (o.rotation * Math.PI) / 180;
      const wdx = p[0] - drag.start[0], wdy = p[1] - drag.start[1];
      // Pointer movement in the layer's own axes.
      let ldx = wdx * Math.cos(a) + wdy * Math.sin(a), ldy = -wdx * Math.sin(a) + wdy * Math.cos(a);
      let w = Math.max(4, o.w + drag.hx * ldx), h = Math.max(4, o.h + drag.hy * ldy);
      if (e.shiftKey && drag.hx && drag.hy) {
        const k = Math.max(w / o.w, h / o.h);
        w = o.w * k;
        h = o.h * k;
      }
      if (!free) {
        w = Math.round(w / 8) * 8 || 8;
        h = Math.round(h / 8) * 8 || 8;
      }
      ldx = (w - o.w) * drag.hx;
      ldy = (h - o.h) * drag.hy;
      const cx = o.x + o.w / 2 + (ldx / 2) * Math.cos(a) - (ldy / 2) * Math.sin(a);
      const cy = o.y + o.h / 2 + (ldx / 2) * Math.sin(a) + (ldy / 2) * Math.cos(a);
      patchLayer(drag.id, { x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), w: Math.round(w), h: Math.round(h) }, 'resize');
      return;
    }
    if (drag.kind === 'rotate') {
      let ang = (Math.atan2(p[1] - drag.center[1], p[0] - drag.center[0]) * 180) / Math.PI + 90;
      if (e.shiftKey || !free) ang = Math.round(ang / 15) * 15;
      patchLayer(drag.id, { rotation: ((ang % 360) + 360) % 360 }, 'rotate');
    }
  };

  const up = () => {
    setDrag(null);
    setGuides({ x: [], y: [] });
  };

  const onKey = (e: KeyboardEvent) => {
    if (!s || (e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
    const sel = selection.value;
    const mod = e.ctrlKey || e.metaKey;
    const nudge: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (nudge[e.key] && sel.length) {
      e.preventDefault();
      const k = e.shiftKey ? 10 : 1;
      update((x) => { for (const l of x.scenes.find((y) => y.id === s.id)!.layers) if (sel.includes(l.id)) { l.x += nudge[e.key][0] * k; l.y += nudge[e.key][1] * k; } }, 'nudge');
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) {
      e.preventDefault();
      update((x) => { const sc = x.scenes.find((y) => y.id === s.id)!; sc.layers = sc.layers.filter((l) => !sel.includes(l.id)); });
      selection.value = [];
    } else if (mod && e.key.toLowerCase() === 'd' && sel.length) {
      e.preventDefault();
      paste(s.layers.filter((l) => sel.includes(l.id)), 24);
    } else if (mod && e.key.toLowerCase() === 'c' && sel.length) clipboard = clone(s.layers.filter((l) => sel.includes(l.id)));
    else if (mod && e.key.toLowerCase() === 'v' && clipboard.length) { e.preventDefault(); paste(clipboard, 24); }
    else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selection.value = s.layers.filter((l) => !l.locked).map((l) => l.id); }
    else if (e.key === 'Escape') selection.value = [];
  };

  const paste = (layers: Layer[], offset: number) => {
    const copies = layers.map((l) => ({ ...clone(l), id: newId('L'), x: l.x + offset, y: l.y + offset, name: l.name }));
    update((x) => void x.scenes.find((y) => y.id === s!.id)!.layers.push(...copies));
    selection.value = copies.map((c) => c.id);
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = host.current!.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0) {
      const z = Math.min(8, Math.max(0.05, view.zoom * Math.exp(-e.deltaY * 0.0015)));
      setView({ zoom: z, pan: [mx - ((mx - view.pan[0]) * z) / view.zoom, my - ((my - view.pan[1]) * z) / view.zoom] });
    }
  };

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    if (!s || !e.dataTransfer?.files.length) return;
    const p = toScene(e);
    const assets = await Promise.all((await importFiles([...e.dataTransfer.files])).map((a) => (a.width || !['image', 'video'].includes(a.kind) ? a : probe(a))));
    const kinds: Record<string, LayerType> = { image: 'image', video: 'video', audio: 'audio', model: 'model', web: 'web' };
    const layers: Layer[] = [];
    assets.forEach((a, i) => {
      const t = kinds[a.kind];
      if (!t) return;
      const l = makeLayer(t, p[0] + i * 30, p[1] + i * 30);
      l.name = a.name;
      l.props.asset = a.id;
      const max = Math.min(s.width, s.height) * 0.6;
      if (a.width && a.height) {
        const k = Math.min(1, max / Math.max(a.width, a.height));
        l.w = Math.round(a.width * k);
        l.h = Math.round(a.height * k);
      }
      layers.push(l);
    });
    if (layers.length) {
      update((x) => void x.scenes.find((y) => y.id === s.id)!.layers.push(...layers));
      selection.value = layers.map((l) => l.id);
    }
  };

  if (!s) return <Empty>No scene.</Empty>;
  const sel = selectedLayers.value;
  const tx = (x: number) => view.pan[0] + x * view.zoom;
  const ty = (y: number) => view.pan[1] + y * view.zoom;

  return (
    <div class="col" style={{ height: '100%', gap: 0 }}>
      <Toolbar onFit={fit} zoom={view.zoom} setZoom={(z) => setView({ ...view, zoom: z })} snap={snap} setSnap={setSnap} />
      <div ref={host} tabIndex={0} style={{ position: 'relative', flex: 1, overflow: 'hidden', outline: 'none', background: 'repeating-conic-gradient(#0b0f14 0% 25%, #0f141a 0% 50%) 50% / 24px 24px' }}
        onPointerDown={down as any} onPointerMove={move as any} onPointerUp={up} onKeyDown={onKey as any} onWheel={onWheel as any}
        onDragOver={(e) => e.preventDefault()} onDrop={onDrop as any} onContextMenu={(e) => e.preventDefault()}>
        <canvas ref={canvas} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
        <div style={{ position: 'absolute', left: `${tx(0)}px`, top: `${ty(0)}px`, width: `${s.width * view.zoom}px`, height: `${s.height * view.zoom}px`, outline: '1px solid #30363d', pointerEvents: 'none' }} />
        {sel.map((l) => (
          <div key={l.id} style={{
            position: 'absolute', left: `${tx(l.x)}px`, top: `${ty(l.y)}px`, width: `${l.w * view.zoom}px`, height: `${l.h * view.zoom}px`,
            transform: `rotate(${l.rotation}deg)`, outline: '1.5px solid var(--accent)', pointerEvents: 'none',
          }}>
            {sel.length === 1 && [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([hx, hy]) => (
              <div key={`${hx}${hy}`} onPointerDown={(e) => { e.stopPropagation(); (e.currentTarget.parentElement!.parentElement as any).setPointerCapture?.(e.pointerId); setDrag({ kind: 'resize', id: l.id, hx, hy, start: toScene(e), orig: clone(l) }); }}
                style={{ position: 'absolute', left: `calc(${(hx + 1) * 50}% - 5px)`, top: `calc(${(hy + 1) * 50}% - 5px)`, width: '10px', height: '10px', background: '#0d1117', border: '1.5px solid var(--accent)', pointerEvents: 'auto', cursor: `${hx && hy ? (hx === hy ? 'nwse' : 'nesw') : hx ? 'ew' : 'ns'}-resize` }} />
            ))}
            {sel.length === 1 && (
              <div title="Rotate" onPointerDown={(e) => { e.stopPropagation(); setDrag({ kind: 'rotate', id: l.id, center: [l.x + l.w / 2, l.y + l.h / 2] }); }}
                style={{ position: 'absolute', left: 'calc(50% - 6px)', top: '-28px', width: '12px', height: '12px', borderRadius: '50%', background: 'var(--accent)', pointerEvents: 'auto', cursor: 'grab' }} />
            )}
          </div>
        ))}
        {guides.x.map((x) => <div key={`gx${x}`} style={{ position: 'absolute', left: `${tx(x)}px`, top: 0, bottom: 0, width: '1px', background: 'var(--orange)', pointerEvents: 'none' }} />)}
        {guides.y.map((y) => <div key={`gy${y}`} style={{ position: 'absolute', top: `${ty(y)}px`, left: 0, right: 0, height: '1px', background: 'var(--orange)', pointerEvents: 'none' }} />)}
        {drag?.kind === 'marquee' && (
          <div style={{ position: 'absolute', left: `${tx(Math.min(drag.start[0], drag.now[0]))}px`, top: `${ty(Math.min(drag.start[1], drag.now[1]))}px`, width: `${Math.abs(drag.now[0] - drag.start[0]) * view.zoom}px`, height: `${Math.abs(drag.now[1] - drag.start[1]) * view.zoom}px`, border: '1px dashed var(--accent)', background: '#58a6ff14', pointerEvents: 'none' }} />
        )}
        {trying.value && <div class="pill yellow" style={{ position: 'absolute', top: '8px', left: '8px' }}>Try it is running — edits apply live</div>}
      </div>
    </div>
  );
}

function groupBox(ls: Layer[]) {
  const x = Math.min(...ls.map((l) => l.x)), y = Math.min(...ls.map((l) => l.y));
  return { x, y, w: Math.max(...ls.map((l) => l.x + l.w)) - x, h: Math.max(...ls.map((l) => l.y + l.h)) - y };
}

function snapTargets(s: Scene, skip: string[]) {
  const x = [0, s.width / 2, s.width], y = [0, s.height / 2, s.height];
  for (const l of s.layers) {
    if (skip.includes(l.id) || !l.visible) continue;
    x.push(l.x, l.x + l.w / 2, l.x + l.w);
    y.push(l.y, l.y + l.h / 2, l.y + l.h);
  }
  return { x, y };
}

function bestSnap(edges: number[], targets: number[], tol: number): { delta: number; at: number } | null {
  let best: { delta: number; at: number } | null = null;
  for (const e of edges) for (const t of targets) {
    const d = t - e;
    if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, at: t };
  }
  return best;
}

function Toolbar(p: { onFit: () => void; zoom: number; setZoom: (z: number) => void; snap: boolean; setSnap: (v: boolean) => void }) {
  const [menu, setMenu] = useState(false);
  const s = scene.value!;
  const add = (t: LayerType) => {
    const def = LAYER[t];
    const l = makeLayer(t, Math.round((s.width - def.size[0]) / 2), Math.round((s.height - def.size[1]) / 2));
    if (['camera', 'audience', 'booth'].includes(t)) Object.assign(l, { x: 0, y: 0, w: s.width, h: s.height });
    update((d) => void d.scenes.find((x) => x.id === s.id)!.layers.push(l));
    selection.value = [l.id];
    setMenu(false);
  };
  const addPlugin = (key: string) => {
    const x = pluginHost.layers.get(key);
    if (!x) return;
    const size = x.def.size ?? [640, 360];
    const l = makeLayer('plugin', Math.round((s.width - size[0]) / 2), Math.round((s.height - size[1]) / 2));
    Object.assign(l, { w: size[0], h: size[1], name: x.def.label });
    l.props = { plugin: `pkg:${key}`, config: { ...(x.def.defaults ?? {}) } };
    update((d) => void d.scenes.find((y) => y.id === s.id)!.layers.push(l));
    selection.value = [l.id];
    setMenu(false);
  };
  void pluginHost.rev.value;
  const pluginLayers = [...pluginHost.layers.entries()];
  const groups = [...new Set(LAYERS.map((l) => l.group))];
  return (
    <div class="row" style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)', position: 'relative' }}>
      <button class="primary" onClick={() => setMenu(!menu)}>＋ Add layer</button>
      {menu && (
        <div class="card" style={{ position: 'absolute', top: '40px', left: '8px', zIndex: 20, width: '620px', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px', boxShadow: '0 12px 32px #010409' }} onMouseLeave={() => setMenu(false)}>
          {groups.map((g) => (
            <div key={g}>
              <h3>{g}</h3>
              {LAYERS.filter((l) => l.group === g).map((l) => (
                <button key={l.type} class="ghost" style={{ display: 'block', width: '100%', textAlign: 'left' }} title={l.help} onClick={() => add(l.type)}>
                  <span style={{ display: 'inline-block', width: '20px' }}>{l.icon}</span>{l.label}
                </button>
              ))}
            </div>
          ))}
          {pluginLayers.length > 0 && (
            <div>
              <h3>Plug-ins</h3>
              {pluginLayers.map(([k, x]) => (
                <button key={k} class="ghost" style={{ display: 'block', width: '100%', textAlign: 'left' }} title={`${x.def.help ?? ''} (plug-in ${x.plugin})`} onClick={() => addPlugin(k)}>
                  <span style={{ display: 'inline-block', width: '20px' }}>{x.def.icon ?? '⧈'}</span>{x.def.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <span class="spacer" />
      <label class="row small" title="Snap to 8 px and to other layers (hold Alt to move freely)"><input type="checkbox" checked={p.snap} onChange={(e) => p.setSnap(e.currentTarget.checked)} /> Snap</label>
      <button class="icon" onClick={() => p.setZoom(Math.max(0.05, p.zoom / 1.25))}>−</button>
      <span class="small muted" style={{ minWidth: '46px', textAlign: 'center' }}>{Math.round(p.zoom * 100)}%</span>
      <button class="icon" onClick={() => p.setZoom(Math.min(8, p.zoom * 1.25))}>＋</button>
      <button onClick={p.onFit}>Fit</button>
      <span class="small muted">{s.width}×{s.height}</span>
    </div>
  );
}

export function ScreensWorkspace() {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '250px 1fr 320px', height: '100%' }}>
      <div style={{ borderRight: '1px solid var(--border)', background: 'var(--bg2)', minHeight: 0 }}><ScenesPanel /></div>
      <div style={{ minWidth: 0, minHeight: 0 }}><SceneCanvas /></div>
      <div style={{ borderLeft: '1px solid var(--border)', background: 'var(--bg2)', minHeight: 0 }}><InspectorPanel /></div>
    </div>
  );
}
