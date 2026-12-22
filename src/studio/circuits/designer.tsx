// The breadboard designer: board, breadboard, parts and wires on a pannable, zoomable canvas.
// Click a pin or hole to start a wire, click to bend it, click another pin to finish. While the
// program runs, press buttons, turn dials and steer joysticks right on the parts.
import type * as preact from 'preact';
import { memo } from 'preact/compat';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Circuit, CircuitPart, Wire, XY } from '../../shared/model';
import { BOARDS, type BoardDef } from '../../circuits/boards';
import { WIRE_PALETTE } from '../../circuits/checks';
import { BB_COLS, BB_H, boardAt, breadboardAt, breadboardWidth, endPos, rotate, type Point } from '../../circuits/netlist';
import { PARTS, partBox, type PartView } from '../../circuits/parts';
import { addPart, compiled, inputFor, newId, sel, setInput, updateCircuit } from './model';

const views = new Map<string, { x: number; y: number; k: number }>();
export const wireColor = { value: WIRE_PALETTE[0] };

interface Drag {
  kind: 'pan' | 'part' | 'board' | 'bb' | 'dial' | 'stick' | 'press';
  id?: string;
  sx: number;
  sy: number;
  ox: number;
  oy: number;
  moved?: boolean;
  start?: number;
}

export function Designer(p: { c: Circuit; running: boolean; views: Map<string, PartView> | null; boardLed: number; volts?: Map<string, number> | null }) {
  const c = p.c;
  const svg = useRef<SVGSVGElement>(null);
  const [view, setView] = useState(() => views.get(c.id) ?? { x: 40, y: 40, k: 1.6 });
  const [hover, setHover] = useState<Point | null>(null);
  const [wiring, setWiring] = useState<{ from: Point; points: XY[]; cursor: XY } | null>(null);
  const [live, setLive] = useState<{ id: string; x: number; y: number; rot: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const board = BOARDS[c.board];
  const nl = compiled.value?.netlist;

  useEffect(() => void views.set(c.id, view), [view, c.id]);
  useEffect(() => setWiring(null), [c.id, p.running]);

  const toScene = (e: { clientX: number; clientY: number }): XY => {
    const r = svg.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k };
  };

  /** The connection point under the pointer: part pins first, then board pins, then holes. */
  const pointAt = (s: XY): Point | null => {
    if (!nl) return null;
    const r = 5.5 / Math.min(1.6, view.k) + 1;
    let best: Point | null = null;
    let bestScore = Infinity;
    for (const pt of nl.points) {
      const d = Math.hypot(pt.x - s.x, pt.y - s.y);
      if (d > r) continue;
      const rank = pt.key.startsWith('bb:') ? 2 : pt.key.startsWith('board:') ? 1 : 0;
      const score = d + rank * 3;
      if (score < bestScore) {
        bestScore = score;
        best = pt;
      }
    }
    return best;
  };

  const partUnder = (e: PointerEvent): CircuitPart | undefined => {
    const id = (e.target as Element).closest?.('[data-part]')?.getAttribute('data-part');
    return id ? c.parts.find((q) => q.id === id) : undefined;
  };

  const onDown = (e: PointerEvent) => {
    if (e.button === 1 || (e.button === 0 && e.shiftKey && !wiring)) {
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y };
      svg.current!.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    const s = toScene(e);
    const part = partUnder(e);
    if (p.running) {
      if (part && simPress(part, e, s)) return;
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y };
      svg.current!.setPointerCapture(e.pointerId);
      return;
    }
    const pt = pointAt(s);
    if (wiring) {
      if (pt && pt.key !== wiring.from.key) {
        const w: Wire = { id: newId('w'), a: wiring.from.end, b: pt.end, color: wireColor.value, points: wiring.points.length ? wiring.points : undefined };
        updateCircuit((cc) => void cc.wires.push(w));
        sel.value = { kind: 'wire', id: w.id };
        setWiring(null);
      } else {
        setWiring({ ...wiring, points: [...wiring.points, snap(s)] });
      }
      return;
    }
    if (pt && !e.altKey) {
      setWiring({ from: pt, points: [], cursor: s });
      return;
    }
    const wireId = (e.target as Element).closest?.('[data-wire]')?.getAttribute('data-wire');
    if (wireId) {
      sel.value = { kind: 'wire', id: wireId };
      return;
    }
    if (part) {
      sel.value = { kind: 'part', id: part.id };
      drag.current = { kind: 'part', id: part.id, sx: s.x, sy: s.y, ox: part.x, oy: part.y };
      svg.current!.setPointerCapture(e.pointerId);
      return;
    }
    const what = (e.target as Element).closest?.('[data-item]')?.getAttribute('data-item');
    if (what === 'board' || what === 'bb') {
      sel.value = { kind: what, id: what };
      const at = what === 'board' ? boardAt(c) : breadboardAt(c);
      drag.current = { kind: what, sx: s.x, sy: s.y, ox: at.x, oy: at.y };
      svg.current!.setPointerCapture(e.pointerId);
      return;
    }
    sel.value = null;
    drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y };
    svg.current!.setPointerCapture(e.pointerId);
  };

  /** Simulation: buttons, switches, dials and joysticks react to the pointer. */
  const simPress = (part: CircuitPart, e: PointerEvent, s: XY): boolean => {
    const inp = inputFor(part);
    const def = PARTS[part.type];
    if (def?.toggle) {
      setInput(part, 'pressed', inp.pressed ? 0 : 1);
      return true;
    }
    switch (part.type) {
      case 'button':
      case 'touch':
      case 'limit':
        setInput(part, 'pressed', 1);
        drag.current = { kind: 'press', id: part.id, sx: s.x, sy: s.y, ox: 0, oy: 0 };
        svg.current!.setPointerCapture(e.pointerId);
        return true;
      case 'fsr':
        setInput(part, 'force', 80);
        drag.current = { kind: 'press', id: part.id, sx: s.x, sy: s.y, ox: 0, oy: 0 };
        svg.current!.setPointerCapture(e.pointerId);
        return true;
      case 'pot':
        drag.current = { kind: 'dial', id: part.id, sx: e.clientX, sy: e.clientY, ox: inp.value ?? 50, oy: 0 };
        svg.current!.setPointerCapture(e.pointerId);
        return true;
      case 'joystick':
        drag.current = { kind: 'stick', id: part.id, sx: e.clientX, sy: e.clientY, ox: 0, oy: 0, start: performance.now() };
        svg.current!.setPointerCapture(e.pointerId);
        return true;
    }
    if (PARTS[part.type]?.sim?.length) sel.value = { kind: 'part', id: part.id };
    return false;
  };

  const onMove = (e: PointerEvent) => {
    const s = toScene(e);
    const d = drag.current;
    if (!d) {
      setHover(p.running ? null : pointAt(s));
      if (wiring) setWiring({ ...wiring, cursor: s });
      return;
    }
    switch (d.kind) {
      case 'pan':
        setView({ ...view, x: d.ox + e.clientX - d.sx, y: d.oy + e.clientY - d.sy });
        return;
      case 'part': {
        const part = c.parts.find((q) => q.id === d.id);
        if (!part) return;
        d.moved = true;
        setLive({ id: part.id, x: Math.round((d.ox + s.x - d.sx) / 10) * 10, y: Math.round((d.oy + s.y - d.sy) / 10) * 10, rot: part.rotation });
        return;
      }
      case 'board':
      case 'bb':
        d.moved = true;
        setLive({ id: d.kind, x: Math.round((d.ox + s.x - d.sx) / 10) * 10, y: Math.round((d.oy + s.y - d.sy) / 10) * 10, rot: 0 });
        return;
      case 'dial': {
        const part = c.parts.find((q) => q.id === d.id);
        if (part) setInput(part, 'value', Math.max(0, Math.min(100, Math.round(d.ox - (e.clientY - d.sy) / 2 + (e.clientX - d.sx) / 2))));
        return;
      }
      case 'stick': {
        const part = c.parts.find((q) => q.id === d.id);
        if (!part) return;
        const dx = Math.max(-100, Math.min(100, Math.round((e.clientX - d.sx) * 2)));
        const dy = Math.max(-100, Math.min(100, Math.round(-(e.clientY - d.sy) * 2)));
        if (Math.abs(dx) + Math.abs(dy) > 6) d.moved = true;
        simInputsSet(part, { x: dx, y: dy });
        return;
      }
    }
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if ((d.kind === 'part' || d.kind === 'board' || d.kind === 'bb') && d.moved && live) {
      const l = live;
      updateCircuit((cc) => {
        if (l.id === 'board') cc.boardAt = { x: l.x, y: l.y };
        else if (l.id === 'bb') cc.breadboardAt = { x: l.x, y: l.y };
        else {
          const part = cc.parts.find((q) => q.id === l.id);
          if (part) {
            part.x = l.x;
            part.y = l.y;
          }
        }
      }, 'circuit-move');
    }
    setLive(null);
    const part = c.parts.find((q) => q.id === d.id);
    if (d.kind === 'press' && part) setInput(part, part.type === 'fsr' ? 'force' : 'pressed', 0);
    if (d.kind === 'stick' && part) {
      if (!d.moved && performance.now() - (d.start ?? 0) < 400) {
        setInput(part, 'pressed', 1);
        setTimeout(() => setInput(part, 'pressed', 0), 150);
      }
      simInputsSet(part, { x: 0, y: 0 });
    }
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = svg.current!.getBoundingClientRect();
    if (p.running) {
      const part = partUnder(e as unknown as PointerEvent);
      if (part?.type === 'pot') {
        setInput(part, 'value', Math.max(0, Math.min(100, (inputFor(part).value ?? 50) - Math.sign(e.deltaY) * 4)));
        return;
      }
    }
    const k = Math.max(0.3, Math.min(6, view.k * Math.exp(-e.deltaY * 0.0015)));
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    setView({ k, x: mx - ((mx - view.x) * k) / view.k, y: my - ((my - view.y) * k) / view.k });
  };

  const onDrop = (e: DragEvent) => {
    const type = e.dataTransfer?.getData('application/x-oex-part');
    if (!type) return;
    e.preventDefault();
    const s = toScene(e);
    addPart(type, s.x, s.y);
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable], .blocklyWidgetDiv, .injectionDiv')) return;
      if (e.key === 'Escape') {
        if (wiring) setWiring(null);
        else sel.value = null;
        return;
      }
      if (wiring && e.key === 'Backspace') {
        setWiring({ ...wiring, points: wiring.points.slice(0, -1) });
        e.preventDefault();
        return;
      }
      const s = sel.value;
      if (!s || p.running) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        removeSelected();
      } else if ((e.key === 'r' || e.key === 'R') && s.kind === 'part') {
        updateCircuit((cc) => {
          const part = cc.parts.find((q) => q.id === s.id);
          if (part) part.rotation = (((part.rotation + (e.shiftKey ? 270 : 90)) % 360) as CircuitPart['rotation']);
        });
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'd' && s.kind === 'part') {
        e.preventDefault();
        const part = c.parts.find((q) => q.id === s.id);
        if (part) {
          const copy = addPart(part.type, part.x + 20, part.y + 20);
          if (copy) updateCircuit((cc) => Object.assign(cc.parts.find((q) => q.id === copy.id)!, { props: structuredClone(part.props), rotation: part.rotation }));
        }
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [wiring, c, p.running]);

  const shown = (part: CircuitPart): CircuitPart => (live && live.id === part.id ? { ...part, x: live.x, y: live.y } : part);
  const shownCircuit: Circuit = useMemo(() => {
    if (!live) return c;
    if (live.id === 'board') return { ...c, boardAt: { x: live.x, y: live.y } };
    if (live.id === 'bb') return { ...c, breadboardAt: { x: live.x, y: live.y } };
    return { ...c, parts: c.parts.map(shown) };
  }, [c, live]);
  const ba = boardAt(shownCircuit);
  const bba = breadboardAt(shownCircuit);
  const hoverNet = hover && nl ? nl.netOf(hover.key) : '';
  const netPoints = hoverNet && nl ? nl.points.filter((pt) => nl.netOf(pt.key) === hoverNet && pt.key !== hover!.key) : [];
  const s = sel.value;

  return (
    <div class={`circ-canvas-wrap${p.running ? ' running' : ''}${wiring ? ' wiring' : ''}`}>
      <svg ref={svg} class="circ-canvas" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onWheel={onWheel} onDragOver={(e) => e.preventDefault()} onDrop={onDrop} onPointerLeave={() => setHover(null)}>
        <SvgDefs />
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {c.breadboard !== 'none' && <Breadboard kind={c.breadboard} x={bba.x} y={bba.y} selected={s?.kind === 'bb'} />}
          <BoardArt board={board} x={ba.x} y={ba.y} led={p.boardLed} running={p.running} selected={s?.kind === 'board'} />
          {c.parts.map((part0) => {
            const part = shown(part0);
            const def = PARTS[part.type];
            if (!def) return null;
            const inp0 = inputFor(part);
            const v = p.views?.get(part.id) ?? { pressed: !!inp0.pressed, value: inp0.value ?? inp0.force ?? inp0.bend ?? inp0.mode, x: inp0.x, y: inp0.y };
            const box = partBox(part);
            const selected = s?.kind === 'part' && s.id === part.id;
            return (
              <g key={part.id} data-part={part.id} class={`circ-part${selected ? ' selected' : ''}`} transform={`translate(${part.x} ${part.y}) rotate(${part.rotation})`}>
                <rect class="part-hit" x={box[0]} y={box[1]} width={box[2] - box[0]} height={box[3] - box[1]} />
                {def.draw(part, v)}
                {def.pins.map((pin) => <circle key={pin.id} class="pin-dot" cx={pin.x} cy={pin.y} r={1.8} />)}
                {selected && <rect class="sel-box" x={box[0] - 3} y={box[1] - 3} width={box[2] - box[0] + 6} height={box[3] - box[1] + 6} rx={3} />}
                <g transform={`rotate(${-part.rotation} ${(box[0] + box[2]) / 2} ${box[3] + 9})`}>
                  <text class="part-name" x={(box[0] + box[2]) / 2} y={box[3] + 11} text-anchor="middle">{part.name}</text>
                </g>
              </g>
            );
          })}
          {c.wires.map((w) => <WirePath key={w.id} c={shownCircuit} w={w} selected={s?.kind === 'wire' && s.id === w.id} />)}
          {wiring && (
            <polyline class="wire-draft" points={[wiring.from, ...wiring.points, hover ?? wiring.cursor].map((q) => `${q.x},${q.y}`).join(' ')} stroke={wireColor.value} />
          )}
          {netPoints.map((pt) => <circle key={pt.key} class="net-ring" cx={pt.x} cy={pt.y} r={3.2} />)}
          {hover && <circle class="hover-ring" cx={hover.x} cy={hover.y} r={4.2} />}
        </g>
      </svg>
      {hover && !p.running && <div class="circ-tip">{hover.label}{netPoints.length ? ` · joined to ${netPoints.length} more` : ''}</div>}
      {hover && p.running && nl && <div class="circ-tip">{hover.label} · {(p.volts?.get(nl.netOf(hover.key)) ?? 0).toFixed(2)} V</div>}
      <div class="circ-zoom">
        <button onClick={() => setView({ ...view, k: Math.min(6, view.k * 1.25) })} title="Zoom in">+</button>
        <button onClick={() => setView({ ...view, k: Math.max(0.3, view.k / 1.25) })} title="Zoom out">−</button>
        <button onClick={() => fit(c, svg.current, setView)} title="Show everything">⤢</button>
      </div>
      {wiring && <div class="circ-hint">Click to bend the wire · click a pin or hole to finish · Backspace removes a bend · Esc cancels</div>}
    </div>
  );
}

function simInputsSet(part: CircuitPart, values: Record<string, number>) {
  for (const [k, v] of Object.entries(values)) setInput(part, k, v);
}

function snap(p: XY): XY {
  return { x: Math.round(p.x / 5) * 5, y: Math.round(p.y / 5) * 5 };
}

export function removeSelected(): void {
  const s = sel.value;
  if (!s) return;
  if (s.kind === 'part') updateCircuit((cc) => {
    cc.parts = cc.parts.filter((q) => q.id !== s.id);
    cc.wires = cc.wires.filter((w) => w.a[0] !== s.id && w.b[0] !== s.id);
  });
  else if (s.kind === 'wire') updateCircuit((cc) => void (cc.wires = cc.wires.filter((w) => w.id !== s.id)));
  else if (s.kind === 'bb') updateCircuit((cc) => {
    cc.breadboard = 'none';
    cc.wires = cc.wires.filter((w) => w.a[0] !== 'bb' && w.b[0] !== 'bb');
  });
  sel.value = null;
}

function fit(c: Circuit, svg: SVGSVGElement | null, set: (v: { x: number; y: number; k: number }) => void) {
  if (!svg) return;
  const b = BOARDS[c.board];
  const ba = boardAt(c);
  const xs = [ba.x, ba.x + b.w];
  const ys = [ba.y, ba.y + b.h];
  if (c.breadboard !== 'none') {
    const bb = breadboardAt(c);
    xs.push(bb.x, bb.x + breadboardWidth(c.breadboard));
    ys.push(bb.y, bb.y + BB_H);
  }
  for (const part of c.parts) {
    const box = partBox(part);
    for (const [x, y] of [[box[0], box[1]], [box[2], box[3]]]) {
      const [rx, ry] = rotate(x, y, part.rotation);
      xs.push(part.x + rx);
      ys.push(part.y + ry);
    }
  }
  const r = svg.getBoundingClientRect();
  const x0 = Math.min(...xs) - 30;
  const y0 = Math.min(...ys) - 30;
  const w = Math.max(...xs) + 30 - x0;
  const h = Math.max(...ys) + 30 - y0;
  const k = Math.max(0.3, Math.min(4, Math.min(r.width / w, r.height / h)));
  set({ k, x: (r.width - w * k) / 2 - x0 * k, y: (r.height - h * k) / 2 - y0 * k });
}

function WirePath(p: { c: Circuit; w: Wire; selected: boolean }) {
  const a = endPos(p.c, p.w.a);
  const b = endPos(p.c, p.w.b);
  if (!a || !b) return null;
  const pts = [a, ...(p.w.points ?? []), b].map((q) => `${q.x},${q.y}`).join(' ');
  return (
    <g data-wire={p.w.id} class={`circ-wire${p.selected ? ' selected' : ''}`}>
      <polyline class="wire-hit" points={pts} />
      <polyline class="wire-shadow" points={pts} />
      <polyline class="wire-line" points={pts} stroke={p.w.color} />
      <circle cx={a.x} cy={a.y} r={1.9} fill={p.w.color} />
      <circle cx={b.x} cy={b.y} r={1.9} fill={p.w.color} />
    </g>
  );
}

function SvgDefs() {
  return (
    <defs>
      <filter id="circ-glow" x="-80%" y="-80%" width="260%" height="260%">
        <feGaussianBlur stdDeviation="4" />
      </filter>
      <pattern id="bb-hole" width="10" height="10" patternUnits="userSpaceOnUse">
        <rect x="3.3" y="3.3" width="3.4" height="3.4" rx="0.6" fill="#2a2d31" />
      </pattern>
      <pattern id="bb-rail" width="60" height="10" patternUnits="userSpaceOnUse">
        {[0, 1, 2, 3, 4].map((i) => <rect key={i} x={3.3 + i * 10} y="3.3" width="3.4" height="3.4" rx="0.6" fill="#2a2d31" />)}
      </pattern>
    </defs>
  );
}

const Breadboard = memo(function Breadboard(p: { kind: 'half' | 'full'; x: number; y: number; selected: boolean }) {
  const cols = BB_COLS[p.kind];
  const w = breadboardWidth(p.kind);
  const labels: preact.JSX.Element[] = [];
  for (let col = 1; col <= cols; col++) if (col === 1 || col % 5 === 0) {
    const x = 20 + (col - 1) * 10;
    labels.push(<text key={`t${col}`} x={x} y={40} class="bb-label" text-anchor="middle">{col}</text>, <text key={`b${col}`} x={x} y={172} class="bb-label" text-anchor="middle">{col}</text>);
  }
  const railW = cols * 10;
  return (
    <g data-item="bb" transform={`translate(${p.x} ${p.y})`} class={p.selected ? 'selected' : ''}>
      <rect class="bb-body" x={0} y={0} width={w} height={BB_H} rx={6} />
      <rect x={10} y={103} width={w - 20} height={4} rx={2} fill="#c9c4b9" />
      {[[10, '#e5484d', 5], [20, '#3e63dd', 25], [180, '#3e63dd', 175], [190, '#e5484d', 195]].map(([y, col, ly], i) => (
        <line key={i} x1={14} x2={w - 14} y1={ly as number} y2={ly as number} stroke={col as string} stroke-width={1} opacity={0.75} />
      ))}
      <rect x={15} y={45} width={railW} height={50} fill="url(#bb-hole)" />
      <rect x={15} y={115} width={railW} height={50} fill="url(#bb-hole)" />
      {[5, 15, 175, 185].map((y) => <rect key={y} x={15} y={y} width={railW} height={10} fill="url(#bb-rail)" />)}
      {'abcdefghij'.split('').map((r, i) => (
        <g key={r}>
          <text x={8} y={(i < 5 ? 52 : 122) + (i % 5) * 10} class="bb-label" text-anchor="middle">{r}</text>
          <text x={w - 6} y={(i < 5 ? 52 : 122) + (i % 5) * 10} class="bb-label" text-anchor="middle">{r}</text>
        </g>
      ))}
      <text x={7} y={13} class="bb-label rail-plus">+</text>
      <text x={7} y={23} class="bb-label rail-minus">−</text>
      <text x={7} y={183} class="bb-label rail-minus">−</text>
      <text x={7} y={193} class="bb-label rail-plus">+</text>
      {labels}
      {p.selected && <rect class="sel-box" x={-3} y={-3} width={w + 6} height={BB_H + 6} rx={8} />}
    </g>
  );
});

const CHIP: Record<string, [string, number, number, number, number]> = {
  uno: ['ATmega328P', 120, 110, 110, 30],
  nano: ['ATmega328P', 80, 26, 50, 28],
  mega: ['ATmega2560', 170, 90, 60, 60],
  esp32: ['ESP-WROOM-32', 110, 26, 90, 58],
  esp8266: ['ESP-12E', 120, 28, 80, 54],
  pico: ['RP2040', 120, 30, 34, 30],
  rpi: ['SoC', 140, 90, 70, 70],
};

export function BoardArt(p: { board: BoardDef; x: number; y: number; led: number; running: boolean; selected: boolean }) {
  const b = p.board;
  const [chip, cx, cy, cw, ch] = CHIP[b.id] ?? ['', 0, 0, 0, 0];
  // Header strips: one per row of pins.
  const rows = new Map<number, number[]>();
  for (const pin of b.pins) rows.set(pin.y, [...(rows.get(pin.y) ?? []), pin.x]);
  const vertical = new Map<number, number[]>();
  if (b.id === 'mega') for (const pin of b.pins.filter((q) => q.x >= 370)) vertical.set(pin.x, [...(vertical.get(pin.x) ?? []), pin.y]);
  return (
    <g data-item="board" transform={`translate(${p.x} ${p.y})`}>
      <rect x={0} y={0} width={b.w} height={b.h} rx={b.id === 'pico' || b.id === 'nano' ? 3 : 8} fill={b.color} stroke="#0006" stroke-width={1.2} />
      {b.usb === 'left' && <rect x={-10} y={b.h / 2 - (b.h > 150 ? 26 : 9)} width={b.id === 'uno' || b.id === 'mega' ? 34 : 18} height={b.h > 150 ? 36 : 18} rx={2} fill="#c9ced4" stroke="#8a9199" />}
      {(b.id === 'uno' || b.id === 'mega') && <rect x={-6} y={b.h - 52} width={30} height={34} rx={3} fill="#1b1f24" stroke="#000" />}
      {b.id === 'rpi' && [[150, 190], [220, 190], [290, 120], [290, 175]].map(([x, y], i) => <rect key={i} x={x} y={y} width={40} height={30} rx={2} fill="#c9ced4" stroke="#8a9199" />)}
      {['uno', 'mega', 'rpi'].includes(b.id) && [[14, 14], [b.w - 14, 14], [14, b.h - 14], [b.w - 14, b.h - 14]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r={4} fill="#0d1117" stroke="#d4af37" stroke-width={1} />)}
      {chip && (
        <g>
          <rect x={cx} y={cy} width={cw} height={ch} rx={2} fill={b.id === 'esp32' || b.id === 'esp8266' ? '#9aa3ad' : '#15171a'} stroke="#000" />
          <text x={cx + cw / 2} y={cy + ch / 2 + 2.5} class="chip-text" text-anchor="middle">{chip}</text>
        </g>
      )}
      <text x={b.w / 2} y={b.id === 'rpi' ? 70 : b.h / 2 + (b.h > 150 ? 50 : 3)} class="board-mark" text-anchor="middle">{b.mark}</text>
      {b.id !== 'expeyes' && [...rows].map(([y, xs]) => {
        const left = b.id === 'mega' ? xs.filter((x) => x < 370) : xs;
        if (!left.length) return null;
        return <rect key={y} x={Math.min(...left) - 5} y={y - 5} width={Math.max(...left) - Math.min(...left) + 10} height={10} rx={1} fill="#16181c" />;
      })}
      {[...vertical].map(([x, ys]) => <rect key={x} x={x - 5} y={Math.min(...ys) - 5} width={10} height={Math.max(...ys) - Math.min(...ys) + 10} rx={1} fill="#16181c" />)}
      {b.id === 'expeyes' && (
        <g>
          <rect x={10} y={30} width={b.w - 20} height={90} rx={6} fill="#1d3557" />
          <text x={b.w / 2} y={62} class="board-mark" text-anchor="middle">ExpEYES-17</text>
          <text x={b.w / 2} y={80} class="chip-text" text-anchor="middle">outputs above · inputs below</text>
          {b.pins.map((pin) => (
            <g key={pin.id}>
              <circle cx={pin.x} cy={pin.y} r={6.5} fill="#111" stroke={pin.kind === 'gnd' ? '#8b949e' : pin.ee?.dir === 'out' ? '#e5484d' : pin.kind === 'vcc' ? '#f0883e' : '#3fb950'} stroke-width={2.2} />
              <text x={pin.x} y={pin.y < b.h / 2 ? pin.y + 17 : pin.y - 11} class="ee-label" text-anchor="middle">{pin.label}</text>
            </g>
          ))}
        </g>
      )}
      {b.id !== 'expeyes' && b.pins.map((pin) => {
        const top = pin.y < b.h / 2;
        const outside = b.id === 'rpi' && pin.y === 10;
        const lx = pin.x + 1.8;
        const ly = outside ? pin.y - 7 : top ? pin.y + 7 : pin.y - 7;
        const rot = outside || !top ? -90 : 90;
        return (
          <g key={pin.id}>
            <rect x={pin.x - 2.2} y={pin.y - 2.2} width={4.4} height={4.4} fill={pin.kind === 'gnd' ? '#8b949e' : pin.kind === 'vcc' ? '#f0883e' : '#d4af37'} />
            <text x={lx} y={ly} class={`board-pin${pin.pwm && pin.kind === 'io' && b.volts === 5 ? ' pwm' : ''}`} transform={`rotate(${rot} ${lx} ${ly})`} text-anchor="start">{pin.label}</text>
          </g>
        );
      })}
      {b.led && (
        <g>
          <rect x={b.id === 'pico' ? 26 : b.w - 70} y={b.id === 'pico' ? 36 : b.id === 'uno' || b.id === 'mega' ? 40 : 30} width={7} height={4} rx={1} fill={p.led > 0.05 ? '#ffb300' : '#5a4a1a'} />
          {p.led > 0.05 && <circle cx={b.id === 'pico' ? 29.5 : b.w - 66.5} cy={b.id === 'pico' ? 38 : b.id === 'uno' || b.id === 'mega' ? 42 : 32} r={9} fill="#ffb300" opacity={0.7 * p.led} filter="url(#circ-glow)" pointer-events="none" />}
          <text x={b.id === 'pico' ? 36 : b.w - 60} y={b.id === 'pico' ? 40 : b.id === 'uno' || b.id === 'mega' ? 44 : 34} class="chip-text">LED</text>
        </g>
      )}
      {p.running && b.usb === 'left' && <circle cx={b.w - 20} cy={b.h - 20} r={2.5} fill="#3fb950" />}
      {p.selected && <rect class="sel-box" x={-4} y={-4} width={b.w + 8} height={b.h + 8} rx={9} />}
    </g>
  );
}

/** A small drawing of a part for the parts bin. */
export function PartThumb(p: { type: string }) {
  const def = PARTS[p.type];
  if (!def) return null;
  const part: CircuitPart = { id: 'thumb', type: p.type, name: '', x: 0, y: 0, rotation: 0, props: { ...def.props, count: def.type === 'neopixel' ? 8 : def.props.count, layout: def.type === 'neopixel' ? 'ring' : def.props.layout } };
  const box = partBox(part);
  const pad = 4;
  return (
    <svg class="part-thumb" viewBox={`${box[0] - pad} ${box[1] - pad} ${box[2] - box[0] + pad * 2} ${box[3] - box[1] + pad * 2}`}>
      {def.draw(part, { lit: def.type === 'led' ? 0.6 : 0, pixels: def.type === 'neopixel' ? Array.from({ length: 8 }, (_, i) => `hsl(${i * 45} 90% 55%)`) : undefined, angle: 60 })}
    </svg>
  );
}
