// Keyframe editor of the Animation COMP: channels on the left, their curves over time on a graph.
// Click on empty space to add a key on the selected channel, drag keys (Shift: time only, Alt: value
// only), Delete removes the selected key; each key's ease (how it goes on to the next) and exact time
// and value are set below. The red line is where the animation is now.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Op, AnimData, AnimEase, AnimKey } from '../../shared/model';
import { animValue, DEFAULT_ANIM } from '../../engine/nodes/anim';
import type { NetworkRuntime } from '../../engine/nodes';
import { Num, Text } from '../../ui/kit';

const EASES: [AnimEase, string][] = [['smooth', 'Smooth'], ['linear', 'Straight'], ['easein', 'Ease in'], ['easeout', 'Ease out'], ['easeinout', 'Ease in and out'], ['step', 'Hold (step)'], ['bounce', 'Bounce'], ['elastic', 'Elastic']];
const COLORS = ['#58a6ff', '#3fb950', '#f85149', '#d29922', '#bc8cff', '#39c5cf', '#db61a2', '#8b949e'];

export function KeyEditor(p: { op: Op; set: (fn: (o: Op) => void, coalesce?: string) => void; rt: NetworkRuntime | null }) {
  const data: AnimData = p.op.anim ?? DEFAULT_ANIM;
  const [chan, setChan] = useState(0);
  const [sel, setSel] = useState<number | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ key: number; x: number; y: number; t: number; v: number } | null>(null);
  const len = Math.max(0.01, Number(p.op.params.length ?? 4));
  const ci = Math.min(chan, data.channels.length - 1);
  const ch = data.channels[ci];

  // Value range: all keys of all channels, with a margin.
  let lo = Infinity, hi = -Infinity;
  for (const c of data.channels) for (const k of c.keys) { lo = Math.min(lo, k.v); hi = Math.max(hi, k.v); }
  if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
  if (hi - lo < 1e-6) { lo -= 0.5; hi += 0.5; }
  const pad = (hi - lo) * 0.15;
  lo -= pad; hi += pad;

  const edit = (fn: (d: AnimData) => void, coalesce = '') => p.set((o) => {
    const d = structuredClone(o.anim ?? DEFAULT_ANIM);
    fn(d);
    for (const c of d.channels) c.keys.sort((a, b) => a.t - b.t);
    o.anim = d;
  }, coalesce);

  const toPx = (t: number, v: number, w: number, h: number): [number, number] => [(t / len) * w, h - ((v - lo) / (hi - lo)) * h];
  const fromPx = (x: number, y: number, w: number, h: number): [number, number] => [Math.max(0, Math.min(len, (x / w) * len)), lo + ((h - y) / h) * (hi - lo)];

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const c = canvas.current;
      if (!c) return;
      const W = c.clientWidth * devicePixelRatio, H = c.clientHeight * devicePixelRatio;
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      const g = c.getContext('2d')!;
      g.fillStyle = '#0d1117';
      g.fillRect(0, 0, W, H);
      g.lineWidth = devicePixelRatio;
      // Grid: seconds and value lines.
      g.strokeStyle = '#21262d';
      g.fillStyle = '#6e7681';
      g.font = `${10 * devicePixelRatio}px JetBrains Mono, monospace`;
      const stepT = len > 60 ? 10 : len > 10 ? 1 : len > 2 ? 0.5 : 0.1;
      for (let t = 0; t <= len + 1e-9; t += stepT) { const [x] = toPx(t, 0, W, H); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.fillText(`${+t.toFixed(2)}s`, x + 3, H - 4); }
      const span = hi - lo, stepV = Math.pow(10, Math.floor(Math.log10(span / 2)));
      for (let v = Math.ceil(lo / stepV) * stepV; v <= hi; v += stepV) { const [, y] = toPx(0, v, W, H); g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.fillText(`${+v.toFixed(3)}`, 3, y - 3); }
      // Curves.
      data.channels.forEach((c, i) => {
        const col = c.color ?? COLORS[i % COLORS.length];
        g.strokeStyle = col;
        g.globalAlpha = i === ci ? 1 : 0.35;
        g.lineWidth = (i === ci ? 2 : 1) * devicePixelRatio;
        g.beginPath();
        for (let x = 0; x <= W; x += 2) { const t = (x / W) * len; const [, y] = toPx(t, animValue(c.keys, t), W, H); x ? g.lineTo(x, y) : g.moveTo(x, y); }
        g.stroke();
        if (i === ci) c.keys.forEach((k, j) => {
          const [x, y] = toPx(k.t, k.v, W, H);
          g.fillStyle = j === sel ? '#ffffff' : col;
          g.beginPath();
          g.arc(x, y, (j === sel ? 6 : 4.5) * devicePixelRatio, 0, Math.PI * 2);
          g.fill();
        });
      });
      g.globalAlpha = 1;
      // Where it is now.
      const now = p.rt?.states.get(p.op.id)?.data.time;
      if (typeof now === 'number') { const [x] = toPx(now, 0, W, H); g.strokeStyle = '#f85149'; g.lineWidth = devicePixelRatio; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    };
    draw();
    return () => cancelAnimationFrame(raf);
  });

  const hit = (e: PointerEvent): number | null => {
    const c = canvas.current!, r = c.getBoundingClientRect();
    let best: number | null = null, bd = 10;
    ch?.keys.forEach((k, j) => { const [x, y] = toPx(k.t, k.v, r.width, r.height); const d = Math.hypot(x - (e.clientX - r.left), y - (e.clientY - r.top)); if (d < bd) { bd = d; best = j; } });
    return best;
  };
  const down = (e: PointerEvent) => {
    if (!ch) return;
    const c = canvas.current!, r = c.getBoundingClientRect();
    c.setPointerCapture(e.pointerId);
    c.focus();
    let j = hit(e);
    let k: AnimKey;
    if (j === null) {
      // A new key goes in time order (the curve reads the keys in order).
      const [t, v] = fromPx(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
      k = { t: Math.round(t * 100) / 100, v: Math.round(v * 1000) / 1000, ease: 'smooth' };
      const at = ch.keys.findIndex((x) => x.t > k.t);
      const idx = at < 0 ? ch.keys.length : at;
      j = idx;
      edit((d) => void d.channels[ci].keys.splice(idx, 0, { ...k }));
    } else k = ch.keys[j];
    setSel(j);
    drag.current = { key: j, x: e.clientX, y: e.clientY, t: k.t, v: k.v };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || !e.buttons || !ch) return;
    const r = canvas.current!.getBoundingClientRect();
    const dt = e.altKey ? 0 : ((e.clientX - d.x) / r.width) * len, dv = e.shiftKey ? 0 : (-(e.clientY - d.y) / r.height) * (hi - lo);
    const t = Math.max(0, Math.min(len, Math.round((d.t + dt) * 100) / 100)), v = Math.round((d.v + dv) * 1000) / 1000;
    // Dragged past a neighbour, the key changes places with it so the keys stay in time order.
    let at = d.key;
    edit((x) => {
      const keys = x.channels[ci].keys;
      const moved = keys[d.key];
      if (!moved) return;
      moved.t = t;
      moved.v = v;
      keys.sort((a, b) => a.t - b.t);
      at = keys.indexOf(moved);
    }, `key:${p.op.id}`);
    if (at !== d.key) { d.key = at; setSel(at); }
  };
  const remove = () => {
    if (sel === null || !ch || ch.keys.length <= 1) return;
    edit((d) => void d.channels[ci].keys.splice(sel, 1));
    setSel(null);
  };
  const k = sel !== null ? ch?.keys[sel] : undefined;
  return (
    <div class="nkeys">
      <div class="row wrap" style={{ gap: '4px', marginBottom: '4px' }}>
        {data.channels.map((c, i) => (
          <button key={i} class={`small${i === ci ? ' active' : ''}`} style={{ borderColor: c.color ?? COLORS[i % COLORS.length] }} onClick={() => { setChan(i); setSel(null); }}>{c.name}</button>
        ))}
        <button class="small ghost" title="Add a channel" onClick={() => { edit((d) => void d.channels.push({ name: `chan${d.channels.length + 1}`, keys: [{ t: 0, v: 0, ease: 'smooth' }, { t: len, v: 1, ease: 'smooth' }] })); setChan(data.channels.length); setSel(null); }}>＋</button>
      </div>
      <canvas ref={canvas} class="nkeys-graph" tabIndex={0} onPointerDown={down as any} onPointerMove={move as any} onPointerUp={() => (drag.current = null)}
        onKeyDown={(e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(); } }} />
      <p class="hint">Click to add a key · drag to move (Shift: time only, Alt: value only) · Delete removes it.</p>
      {ch && (
        <div class="row wrap" style={{ gap: '6px' }}>
          <label class="small">Channel <Text value={ch.name} style={{ width: '90px' }} onChange={(v) => { const n = v.trim().replace(/[^\w]+/g, '_'); if (n) edit((d) => void (d.channels[ci].name = n)); }} /></label>
          {data.channels.length > 1 && <button class="small ghost" onClick={() => { edit((d) => void d.channels.splice(ci, 1)); setChan(0); setSel(null); }}>Remove channel</button>}
        </div>
      )}
      {k && (
        <div class="row wrap" style={{ gap: '6px', marginTop: '6px' }}>
          <label class="small">Time <Num value={k.t} min={0} max={len} step={0.01} onChange={(t) => edit((d) => void (d.channels[ci].keys[sel!].t = t))} /></label>
          <label class="small">Value <Num value={k.v} step={0.01} onChange={(v) => edit((d) => void (d.channels[ci].keys[sel!].v = v))} /></label>
          <label class="small">Then <select value={k.ease ?? 'smooth'} onChange={(e) => edit((d) => void (d.channels[ci].keys[sel!].ease = e.currentTarget.value as AnimEase))}>{EASES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <button class="small ghost" disabled={(ch?.keys.length ?? 0) <= 1} onClick={remove}>Delete key</button>
        </div>
      )}
    </div>
  );
}
