// The network editor: operators as tiles with live viewers, wires between them, pan and zoom,
// box selection, wiring by dragging from outputs, Tab to add operators, and keyboard commands.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Network, Op } from '../../shared/model';
import { OPS, FAMILY_COLOR, type NetworkRuntime } from '../../engine/nodes';
import type { Engine, LiveSource } from '../../engine/engine';
import { useFrame } from '../../ui/livekit';
import { netPath, netSel, wireSel, levelOps, updateNet, withNewIds } from './model';
import { TurntableRenderer, previewTarget } from './preview';
import { popObject } from '../../engine/nodes/pops';

/** Drawing state of POP previews, per operator. */
const popStates = new Map<string, Record<string, any>>();
const popPreview = (id: string) => popStates.get(id) ?? (popStates.set(id, {}), popStates.get(id)!);

export const TILE_W = 132;
export const TILE_H = 106;
const VIEW_H = 72;
const TILE_ICONS: Record<string, string> = { cam: '🎥', light: '💡', envlight: '🌐', slider: '⎯◯⎯', button: '◉', knob: '◔', xypad: '⊹', field: '⌨', radio: '◉◯◯', base: '▢', replicator: '⧉' };

const views = new Map<string, { el: HTMLElement; source: LiveSource }>();
let viewsDirty = 0;

/** Tiles register their viewer areas; the workspace hands them to the engine. */
export function viewList(): { el: HTMLElement; source: LiveSource }[] {
  return [...views.values()];
}
export function viewsVersion(): number {
  return viewsDirty;
}

let clipboard: Op[] = [];
const cameraOf = new Map<string, { pan: [number, number]; zoom: number }>();

export function NetworkEditor(p: { net: Network; engine: () => Engine | null; rt: () => NetworkRuntime | null; onCreate: (at: [number, number], from?: string) => void; background: boolean }) {
  const net = p.net;
  const path = netPath.value;
  const ops = levelOps(net, path);
  const key = `${net.id}/${path.join('/')}`;
  const cam0 = cameraOf.get(key) ?? { pan: [60, 60] as [number, number], zoom: 1 };
  const [pan, setPan] = useState<[number, number]>(cam0.pan);
  const [zoom, setZoom] = useState(cam0.zoom);
  const [box, setBox] = useState<null | [number, number, number, number]>(null);
  const [wire, setWire] = useState<null | { from: string; x: number; y: number }>(null);
  const pane = useRef<HTMLDivElement>(null);
  const bg = useRef<HTMLDivElement>(null);
  const mouse = useRef<[number, number]>([0, 0]);
  const space = useRef(false);
  useEffect(() => {
    const c = cameraOf.get(key) ?? { pan: [60, 60] as [number, number], zoom: 1 };
    setPan(c.pan);
    setZoom(c.zoom);
  }, [key]);
  useEffect(() => void cameraOf.set(key, { pan, zoom }), [key, pan[0], pan[1], zoom]);

  // The display-flagged TOP fills the background (dimmed) when asked.
  useEffect(() => {
    const disp = ops.find((o) => o.family === 'TOP' && o.flags?.display);
    if (p.background && bg.current && disp) views.set('__bg', { el: bg.current, source: { network: net.id, op: disp.id } });
    else views.delete('__bg');
    viewsDirty++;
  });

  const toWorld = (cx: number, cy: number): [number, number] => {
    const r = pane.current!.getBoundingClientRect();
    return [(cx - r.left - pan[0]) / zoom, (cy - r.top - pan[1]) / zoom];
  };

  const setOps = (fn: (list: Op[]) => void, coalesce = '') => updateNet(net.id, (n) => fn(levelOps(n, path)), coalesce);

  const home = () => {
    if (!ops.length || !pane.current) return;
    const r = pane.current.getBoundingClientRect();
    const x0 = Math.min(...ops.map((o) => o.x)), y0 = Math.min(...ops.map((o) => o.y));
    const x1 = Math.max(...ops.map((o) => o.x + TILE_W)), y1 = Math.max(...ops.map((o) => o.y + TILE_H));
    const z = Math.min(1.5, Math.max(0.2, Math.min((r.width - 80) / (x1 - x0), (r.height - 80) / (y1 - y0))));
    setZoom(z);
    setPan([r.width / 2 - ((x0 + x1) / 2) * z, r.height / 2 - ((y0 + y1) / 2) * z]);
  };

  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
    const sel = netSel.value;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (e.key === 'Tab') {
      e.preventDefault();
      p.onCreate(toWorld(mouse.current[0], mouse.current[1]), sel.length === 1 ? sel[0] : undefined);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (wireSel.value) {
        const w = wireSel.value;
        setOps((list) => { const t = list.find((o) => o.id === w.to); if (t) t.inputs[w.index] = null; });
        wireSel.value = null;
      } else if (sel.length) {
        setOps((list) => {
          for (const id of sel) list.splice(list.findIndex((o) => o.id === id), 1);
          for (const o of list) o.inputs = o.inputs.map((i) => (i && sel.includes(i) ? null : i));
        });
        netSel.value = [];
      }
    } else if (mod && k === 'a') {
      e.preventDefault();
      netSel.value = ops.map((o) => o.id);
    } else if (mod && k === 'c') {
      clipboard = structuredClone(ops.filter((o) => sel.includes(o.id)));
    } else if (mod && (k === 'v' || k === 'd')) {
      e.preventDefault();
      const src = k === 'd' ? structuredClone(ops.filter((o) => sel.includes(o.id))) : structuredClone(clipboard);
      if (!src.length) return;
      // New ids for the copies and everything inside copied components; wires among them kept.
      withNewIds(src);
      const [mx, my] = toWorld(mouse.current[0], mouse.current[1]);
      const dx = k === 'd' ? 40 : mx - Math.min(...src.map((o) => o.x)), dy = k === 'd' ? 40 : my - Math.min(...src.map((o) => o.y));
      setOps((list) => {
        for (const o of src) {
          let name = o.name;
          const stem = name.replace(/\d+$/, '');
          for (let i = 1; list.some((x) => x.name === name); i++) name = `${stem}${i}`;
          o.name = name;
          o.x += dx;
          o.y += dy;
          if (o.flags) o.flags = { ...o.flags, display: false };
          list.push(o);
        }
      });
      netSel.value = src.map((o) => o.id);
    } else if (k === 'h') home();
    else if (k === 'u' && path.length) netPath.value = path.slice(0, -1);
    else if (k === 'i' && sel.length === 1 && ops.find((o) => o.id === sel[0])?.family === 'COMP' && ops.find((o) => o.id === sel[0])?.children) netPath.value = [...path, sel[0]];
    else if (k === 'd' && sel.length === 1) setOps((list) => { const t = list.find((o) => o.id === sel[0]); if (t?.family === 'TOP') { for (const o of list) if (o.family === 'TOP' && o.flags) o.flags.display = false; t.flags = { ...t.flags, display: true }; } });
    else if (k === 'b' && sel.length) setOps((list) => { for (const o of list) if (sel.includes(o.id)) o.flags = { ...o.flags, bypass: !o.flags?.bypass }; });
    else if (k === 'l' && sel.length) setOps((list) => { for (const o of list) if (sel.includes(o.id)) o.flags = { ...o.flags, lock: !o.flags?.lock }; });
  };

  const down = (e: PointerEvent) => {
    pane.current?.focus();
    if (e.button === 1 || e.button === 2 || space.current) {
      e.preventDefault();
      const x0 = e.clientX, y0 = e.clientY, p0 = pan;
      const mv = (ev: PointerEvent) => setPan([p0[0] + ev.clientX - x0, p0[1] + ev.clientY - y0]);
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', mv);
      window.addEventListener('pointerup', up);
      return;
    }
    if (e.button !== 0) return;
    // Box select on the background.
    const [wx0, wy0] = toWorld(e.clientX, e.clientY);
    const add = e.shiftKey ? [...netSel.value] : [];
    if (!e.shiftKey) netSel.value = [];
    wireSel.value = null;
    const mv = (ev: PointerEvent) => {
      const [wx, wy] = toWorld(ev.clientX, ev.clientY);
      const b: [number, number, number, number] = [Math.min(wx0, wx), Math.min(wy0, wy), Math.abs(wx - wx0), Math.abs(wy - wy0)];
      setBox(b);
      netSel.value = [...new Set([...add, ...ops.filter((o) => o.x < b[0] + b[2] && o.x + TILE_W > b[0] && o.y < b[1] + b[3] && o.y + TILE_H > b[1]).map((o) => o.id)])];
    };
    const up = () => { setBox(null); window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };

  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = pane.current!.getBoundingClientRect();
    const z = Math.min(3, Math.max(0.15, zoom * Math.exp(-e.deltaY * 0.0012)));
    const cx = e.clientX - r.left, cy = e.clientY - r.top;
    setPan([cx - ((cx - pan[0]) / zoom) * z, cy - ((cy - pan[1]) / zoom) * z]);
    setZoom(z);
  };

  /** Wire drag from an operator's output: drop on an input, a tile, or empty space (adds an operator). */
  const startWire = (from: string, e: PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const mv = (ev: PointerEvent) => {
      const [wx, wy] = toWorld(ev.clientX, ev.clientY);
      setWire({ from, x: wx, y: wy });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      setWire(null);
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const inp = el?.closest('[data-input]') as HTMLElement | null;
      const tile = el?.closest('[data-op]') as HTMLElement | null;
      if (inp) connect(from, inp.dataset.op!, Number(inp.dataset.input));
      else if (tile) connect(from, tile.dataset.op!, -1);
      else p.onCreate(toWorld(ev.clientX, ev.clientY), from);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };

  const connect = (from: string, to: string, index: number) => {
    if (from === to) return;
    setOps((list) => {
      const t = list.find((o) => o.id === to);
      const s = list.find((o) => o.id === from);
      if (!t || !s) return;
      const def = OPS[t.type];
      const max = def?.inputs[1] ?? 0;
      if (!max) return;
      let i = index;
      if (i < 0) {
        i = t.inputs.findIndex((x) => !x);
        if (i < 0) i = Math.min(t.inputs.length, max - 1);
      }
      if (i >= max) return;
      while (t.inputs.length <= i) t.inputs.push(null);
      t.inputs[i] = from;
    });
  };

  const moveTiles = (id: string, e: PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    pane.current?.focus();
    let sel = netSel.value;
    if (e.shiftKey) {
      netSel.value = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id];
      return;
    }
    if (!sel.includes(id)) netSel.value = sel = [id];
    wireSel.value = null;
    const x0 = e.clientX, y0 = e.clientY;
    const start = new Map(ops.filter((o) => sel.includes(o.id)).map((o) => [o.id, [o.x, o.y] as [number, number]]));
    let raf = 0;
    const mv = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / zoom, dy = (ev.clientY - y0) / zoom;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setOps((list) => {
        for (const o of list) {
          const s = start.get(o.id);
          if (s) {
            o.x = Math.round((s[0] + dx) / 4) * 4;
            o.y = Math.round((s[1] + dy) / 4) * 4;
          }
        }
      }, 'nodes-move'));
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };

  const byId = useMemo(() => new Map(ops.map((o) => [o.id, o])), [ops]);
  const inputY = (o: Op, i: number) => {
    const n = Math.max(1, OPS[o.type]?.inputs[1] ?? 1);
    return o.y + 20 + ((VIEW_H) * (i + 0.5)) / Math.min(n, 4);
  };

  return (
    <div ref={pane} class="net-pane" tabIndex={0} onKeyDown={onKey as any}
      onKeyUp={(e) => { if (e.key === ' ') space.current = false; }}
      onKeyDownCapture={(e) => { if (e.key === ' ' && !(e.target as HTMLElement)?.closest?.('input,textarea')) { space.current = true; e.preventDefault(); } }}
      onPointerDown={down as any} onWheel={wheel as any} onContextMenu={(e) => e.preventDefault()}
      onPointerMove={(e) => (mouse.current = [e.clientX, e.clientY])}>
      <div ref={bg} class="net-bg" style={{ display: p.background ? '' : 'none' }} />
      <div class="net-world" style={{ transform: `translate(${pan[0]}px, ${pan[1]}px) scale(${zoom})` }}>
        <svg class="net-wires" width="1" height="1">
          {ops.flatMap((o) => o.inputs.map((src, i) => {
            const s = src ? byId.get(src) : undefined;
            if (!s) return null;
            const x1 = s.x + TILE_W, y1 = s.y + 20 + VIEW_H / 2, x2 = o.x, y2 = inputY(o, i);
            const dx = Math.max(40, Math.abs(x2 - x1) / 2);
            const on = wireSel.value?.to === o.id && wireSel.value.index === i;
            return (
              <path key={`${o.id}:${i}`} d={`M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`} class={`wire${on ? ' on' : ''}`} stroke={FAMILY_COLOR[s.family]}
                onPointerDown={(e) => { e.stopPropagation(); wireSel.value = { to: o.id, index: i }; netSel.value = []; pane.current?.focus(); }} />
            );
          }))}
          {wire && (() => {
            const s = byId.get(wire.from);
            if (!s) return null;
            const x1 = s.x + TILE_W, y1 = s.y + 20 + VIEW_H / 2;
            return <path d={`M ${x1} ${y1} C ${x1 + 60} ${y1}, ${wire.x - 60} ${wire.y}, ${wire.x} ${wire.y}`} class="wire on" stroke={FAMILY_COLOR[s.family]} />;
          })()}
        </svg>
        {ops.map((o) => (
          <Tile key={o.id} op={o} net={net} rt={p.rt} engine={p.engine} selected={netSel.value.includes(o.id)}
            onDown={(e) => moveTiles(o.id, e)} onWire={(e) => startWire(o.id, e)}
            onDetach={(i, e) => {
              const src = o.inputs[i];
              if (!src) return;
              setOps((list) => { const t = list.find((x) => x.id === o.id); if (t) t.inputs[i] = null; });
              startWire(src, e);
            }}
            onDive={() => { if (o.family === 'COMP' && o.children) netPath.value = [...path, o.id]; }}
            onFlag={(flag) => setOps((list) => {
              const t = list.find((x) => x.id === o.id);
              if (!t) return;
              if (flag === 'display') for (const x of list) if (x.family === t.family && x.flags?.display && x !== t) x.flags = { ...x.flags, display: false };
              t.flags = { ...t.flags, [flag]: !t.flags?.[flag] };
            })} />
        ))}
        {box && <div class="net-box" style={{ left: `${box[0]}px`, top: `${box[1]}px`, width: `${box[2]}px`, height: `${box[3]}px` }} />}
      </div>
      {!ops.length && <div class="net-empty">Press <kbd>Tab</kbd> to add an operator.</div>}
    </div>
  );
}

const turntable = new Map<Engine, TurntableRenderer>();

function Tile(p: {
  op: Op; net: Network; rt: () => NetworkRuntime | null; engine: () => Engine | null; selected: boolean;
  onDown: (e: PointerEvent) => void; onWire: (e: PointerEvent) => void; onDetach: (i: number, e: PointerEvent) => void; onDive: () => void;
  onFlag: (f: 'display' | 'bypass' | 'lock' | 'viewer') => void;
}) {
  const o = p.op;
  const def = OPS[o.type];
  const view = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const err = useRef<HTMLSpanElement>(null);
  const icon = useRef<HTMLDivElement>(null);
  const hist = useRef<Map<string, number[]>>(new Map());
  const color = FAMILY_COLOR[o.family];
  const nIn = Math.min(4, def?.inputs[1] ?? 0);
  const viewer = o.flags?.viewer !== false;

  // Pictures: TOPs show their texture; SOPs, MATs and 3D COMPs a turning preview.
  useEffect(() => {
    let disposeTarget = () => {};
    if (!view.current || !viewer) {
      views.delete(o.id);
      viewsDirty++;
      return;
    }
    if (o.family === 'TOP') views.set(o.id, { el: view.current, source: { network: p.net.id, op: o.id } });
    else if (o.type === 'base' || o.type === 'replicator') {
      // Components show their picture (their display TOP, or the Replicator's copies), else their icon.
      let last: any = null;
      let n = 0;
      const own = previewTarget();
      disposeTarget = () => own.dispose();
      views.set(o.id, {
        el: view.current, source: {
          frame: () => {
            const rt = p.rt();
            const eng = p.engine();
            if (!rt || !eng) return null;
            const res = rt.cook(o.id);
            if (icon.current) icon.current.style.display = res?.tex || res?.obj || res?.geo ? 'none' : '';
            if (res?.tex) return { tex: res.tex, flip: !!res.flip, w: res.w ?? 1, h: res.h ?? 1 };
            if (!res?.obj && !res?.geo) return null;
            if (n++ % 3 && last) return last;
            let tt = turntable.get(eng);
            if (!tt) turntable.set(eng, (tt = new TurntableRenderer()));
            last = tt.render(eng.renderer, { geo: res.geo, obj: res.obj }, rt.time, own);
            return last;
          },
        },
      });
    } else if (o.family === 'SOP' || o.family === 'MAT' || o.family === 'POP' || (o.family === 'COMP' && o.type === 'geo')) {
      let last: any = null;
      let n = 0;
      const own = previewTarget();
      disposeTarget = () => own.dispose();
      views.set(o.id, {
        el: view.current, source: {
          frame: () => {
            const rt = p.rt();
            const eng = p.engine();
            if (!rt || !eng) return null;
            if (n++ % 3 && last) return last;
            const res = rt.cook(o.id);
            if (!res) return null;
            let tt = turntable.get(eng);
            if (!tt) turntable.set(eng, (tt = new TurntableRenderer()));
            const obj = res.pts ? popObject(popPreview(o.id), res.pts, { draw: 'points', size: 2, attenuate: false }) : res.obj;
            last = tt.render(eng.renderer, { geo: res.geo, mat: res.mat, obj }, rt.time, own);
            return last;
          },
        },
      });
    } else views.delete(o.id);
    viewsDirty++;
    return () => {
      views.delete(o.id);
      viewsDirty++;
      disposeTarget();
    };
  }, [o.id, o.family, viewer, p.net.id]);

  // Channels as graphs, text and tables as text, errors as a badge.
  useFrame(() => {
    const rt = p.rt();
    if (!rt) return;
    const st = rt.states.get(o.id);
    if (err.current) {
      err.current.style.display = st?.error ? '' : 'none';
      err.current.title = st?.error ?? '';
    }
    if (!viewer) return;
    const res = st?.result;
    if ((o.family === 'CHOP' || o.type === 'animation') && canvas.current) {
      if (o.type !== 'exhibitout' && o.type !== 'outchop' && o.type !== 'nullchop') rt.cook(o.id);
      const c = res?.chans;
      const g = canvas.current.getContext('2d')!;
      const W = canvas.current.width, H = canvas.current.height;
      g.fillStyle = '#0d1117';
      g.fillRect(0, 0, W, H);
      if (!c || !c.names.length) return;
      const colors = ['#3fb950', '#58a6ff', '#f0883e', '#bc8cff', '#f85149', '#d29922', '#39c5cf', '#db61a2'];
      const arrays = c.values.some((v) => v.length > 1);
      let lo = Infinity, hi = -Infinity;
      const series: number[][] = c.names.slice(0, 8).map((name, i) => {
        if (arrays) return Array.from(c.values[i]);
        const h = hist.current.get(name) ?? [];
        h.push(c.values[i][0]);
        if (h.length > 120) h.shift();
        hist.current.set(name, h);
        return h;
      });
      for (const s of series) for (const v of s) { if (v < lo) lo = v; if (v > hi) hi = v; }
      if (hi - lo < 1e-6) { hi += 0.5; lo -= 0.5; }
      series.forEach((s, i) => {
        g.strokeStyle = colors[i % colors.length];
        g.lineWidth = 1.5;
        g.beginPath();
        s.forEach((v, k) => {
          const x = s.length > 1 ? (k / (s.length - 1)) * W : W / 2, y = H - 6 - ((v - lo) / (hi - lo)) * (H - 12);
          k ? g.lineTo(x, y) : g.moveTo(x, y);
        });
        g.stroke();
      });
      g.fillStyle = '#c9d1d9';
      g.font = '9px JetBrains Mono, monospace';
      c.names.slice(0, 3).forEach((name, i) => g.fillText(`${name} ${(c.values[i][0] ?? 0).toFixed(2)}`, 3, 10 + i * 10));
    } else if (o.family === 'DAT' && text.current && rt.frame % 15 === 0) {
      rt.cook(o.id);
      const r = rt.states.get(o.id)?.result;
      const s = r?.table ? r.table.rows.slice(0, 6).map((row) => row.slice(0, 4).join(' │ ')).join('\n') : (r?.text ?? '').split('\n').slice(0, 6).join('\n');
      if (text.current.textContent !== s) text.current.textContent = s;
    }
  });

  return (
    <div class={`tile${p.selected ? ' sel' : ''}${o.flags?.bypass ? ' bypass' : ''}`} data-op={o.id}
      style={{ left: `${o.x}px`, top: `${o.y}px`, '--fam': color } as any}
      onPointerDown={p.onDown as any} onDblClick={p.onDive}>
      <div class="tile-head">
        <span class="fam">{o.family}</span>
        <span class="type">{def?.label ?? o.type}</span>
        <span ref={err} class="tile-err" style={{ display: 'none' }}>!</span>
        {o.family === 'TOP' && <span class={`flag disp${o.flags?.display ? ' on' : ''}`} title="Display (the network's output) — D" onPointerDown={(e) => { e.stopPropagation(); p.onFlag('display'); }} />}
        <span class={`flag byp${o.flags?.bypass ? ' on' : ''}`} title="Bypass — B" onPointerDown={(e) => { e.stopPropagation(); p.onFlag('bypass'); }} />
        <span class={`flag lock${o.flags?.lock ? ' on' : ''}`} title="Lock (stop cooking) — L" onPointerDown={(e) => { e.stopPropagation(); p.onFlag('lock'); }} />
      </div>
      <div ref={view} class="tile-view" onDblClick={(e) => { e.stopPropagation(); p.onFlag('viewer'); }}>
        {viewer && (o.family === 'CHOP' || o.type === 'animation') && <canvas ref={canvas} width={TILE_W * 2} height={VIEW_H * 2} />}
        {viewer && o.family === 'DAT' && <div ref={text} class="tile-text" />}
        {viewer && o.family === 'COMP' && o.type !== 'geo' && <div ref={icon} class="tile-icon">{TILE_ICONS[o.type] ?? '▢'}</div>}
        {!viewer && <div class="tile-icon small muted">viewer off</div>}
      </div>
      <div class="tile-name">{o.name}{o.children ? ' ▸' : ''}</div>
      {Array.from({ length: nIn }, (_, i) => (
        <span key={i} class={`conn in${o.inputs[i] ? ' wired' : ''}`} data-op={o.id} data-input={i} title={`Input ${i + 1}${o.inputs[i] ? ' (drag to rewire)' : ''}`}
          style={{ top: `${20 + (VIEW_H * (i + 0.5)) / nIn - 5}px` }}
          onPointerDown={(e) => { e.stopPropagation(); if (o.inputs[i]) p.onDetach(i, e as any); }} />
      ))}
      <span class="conn out" title="Output: drag to an input" style={{ top: `${20 + VIEW_H / 2 - 5}px` }} onPointerDown={(e) => p.onWire(e as any)} />
    </div>
  );
}
