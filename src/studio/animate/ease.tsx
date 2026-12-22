// Custom ease editor: a tween's ease as a curve with anchors and handles (drag them; click the curve to add an
// anchor, Alt+click an anchor to remove it), or one of the named eases; a ball shows how it moves.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { AnimEasePreset, AnimTween } from '../../shared/model';
import { EASE_PRESETS, bezierEase, easePieces, eased, piecesToCurve, type EasePiece } from '../../engine/anim/geom';
import { Modal } from '../../ui/kit';

const FAMILIES: [string, string][] = [
  ['quad', 'Quadratic'], ['cubic', 'Cubic'], ['quart', 'Quartic'], ['quint', 'Quintic'], ['sine', 'Sine'], ['circ', 'Circular'],
  ['expo', 'Exponential'], ['back', 'Back'], ['elastic', 'Elastic'], ['bounce', 'Bounce'],
];

type Mode = { kind: 'simple' } | { kind: 'preset'; preset: AnimEasePreset } | { kind: 'curve'; pieces: EasePiece[] };

/** The ease of a tween as an editable curve (named eases and the simple ease are sampled into one). */
function asPieces(tw: AnimTween): EasePiece[] {
  if (tw.curve?.length) return easePieces(tw.curve);
  // The simple ease t + e·t·(1−t) is a quadratic: as a cubic, handles at 1/3 and 2/3.
  const e = Math.max(-1, Math.min(1, (tw.ease || 0) / 100));
  return [{ s: [0, 0], c1: [1 / 3, (1 + e) / 3], c2: [2 / 3, (2 + e) / 3], e: [1, 1] }];
}

export function easeLabel(tw: AnimTween): string {
  if (tw.preset) {
    const [fam, ...rest] = tw.preset.split('-');
    const f = FAMILIES.find((x) => x[0] === fam)?.[1] ?? (tw.preset === 'step' ? 'Hold' : fam);
    return rest.length ? `${f} ${rest.join('-').replace('in-out', 'in and out')}` : f;
  }
  if (tw.curve) return easePieces(tw.curve).length > 1 ? `Custom (${easePieces(tw.curve).length} pieces)` : 'Custom';
  return tw.ease ? `Simple ${tw.ease > 0 ? 'out' : 'in'} ${Math.abs(tw.ease)}` : 'None';
}

export function EaseEditor(p: { tween: AnimTween; onApply: (patch: Pick<AnimTween, 'ease' | 'curve' | 'preset'>) => void; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>(() => (p.tween.preset ? { kind: 'preset', preset: p.tween.preset } : p.tween.curve ? { kind: 'curve', pieces: asPieces(p.tween) } : { kind: 'simple' }));
  const [simple, setSimple] = useState(p.tween.ease || 0);
  const cv = useRef<HTMLCanvasElement>(null);
  const ball = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ piece: number; part: 'c1' | 'c2' | 's' } | null>(null);
  const [sel, setSel] = useState(-1);

  const fn = (t: number): number => {
    if (mode.kind === 'preset') return EASE_PRESETS[mode.preset]?.(t) ?? t;
    if (mode.kind === 'curve') return bezierEase(piecesToCurve(mode.pieces), t);
    return eased(t, simple);
  };

  // Curve canvas: 0…1 in the middle, room for overshoots above and below.
  const W = 300, H = 300, PAD = 30, TOP = 0.35, BOT = 0.35;
  const sx = (x: number) => PAD + x * (W - 2 * PAD);
  const sy = (y: number) => PAD + ((1 + TOP - y) / (1 + TOP + BOT)) * (H - 2 * PAD);
  const ux = (px: number) => (px - PAD) / (W - 2 * PAD);
  const uy = (py: number) => 1 + TOP - ((py - PAD) / (H - 2 * PAD)) * (1 + TOP + BOT);

  useEffect(() => {
    const c = cv.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = W * dpr;
    c.height = H * dpr;
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0d1117';
    g.fillRect(0, 0, W, H);
    g.strokeStyle = '#30363d';
    g.lineWidth = 1;
    for (let i = 0; i <= 10; i++) {
      g.beginPath();
      g.moveTo(sx(i / 10), sy(-BOT));
      g.lineTo(sx(i / 10), sy(1 + TOP));
      g.stroke();
    }
    for (const y of [0, 0.5, 1]) {
      g.beginPath();
      g.moveTo(sx(0), sy(y));
      g.lineTo(sx(1), sy(y));
      g.stroke();
    }
    g.strokeStyle = '#484f58';
    g.setLineDash([4, 4]);
    g.beginPath();
    g.moveTo(sx(0), sy(0));
    g.lineTo(sx(1), sy(1));
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = '#7d8590';
    g.font = '10px JetBrains Mono, monospace';
    g.fillText('time →', sx(1) - 40, sy(-BOT) + 14);
    g.save();
    g.translate(sx(0) - 14, sy(0.5));
    g.rotate(-Math.PI / 2);
    g.fillText('progress →', -30, 0);
    g.restore();
    // The curve.
    g.strokeStyle = '#58a6ff';
    g.lineWidth = 2;
    g.beginPath();
    for (let i = 0; i <= 200; i++) {
      const t = i / 200;
      const y = fn(t);
      if (i) g.lineTo(sx(t), sy(y));
      else g.moveTo(sx(t), sy(y));
    }
    g.stroke();
    if (mode.kind === 'curve') {
      mode.pieces.forEach((q, i) => {
        g.strokeStyle = '#d29922';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(sx(q.s[0]), sy(q.s[1]));
        g.lineTo(sx(q.c1[0]), sy(q.c1[1]));
        g.moveTo(sx(q.e[0]), sy(q.e[1]));
        g.lineTo(sx(q.c2[0]), sy(q.c2[1]));
        g.stroke();
        for (const c of [q.c1, q.c2]) {
          g.fillStyle = '#d29922';
          g.beginPath();
          g.arc(sx(c[0]), sy(c[1]), 5, 0, Math.PI * 2);
          g.fill();
        }
        g.fillStyle = i === sel ? '#f0883e' : '#e6edf3';
        g.fillRect(sx(q.s[0]) - 4, sy(q.s[1]) - 4, 8, 8);
      });
      g.fillStyle = '#e6edf3';
      g.fillRect(sx(1) - 4, sy(1) - 4, 8, 8);
    }
  });

  // The preview ball (loops: move for a second, rest half a second).
  useEffect(() => {
    let raf = 0;
    const t0 = performance.now();
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const c = ball.current;
      if (!c) return;
      const w = 300, h = 36;
      const dpr = window.devicePixelRatio || 1;
      if (c.width !== w * dpr) {
        c.width = w * dpr;
        c.height = h * dpr;
      }
      const g = c.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = '#0d1117';
      g.fillRect(0, 0, w, h);
      const ph = ((performance.now() - t0) / 1000) % 1.6;
      const t = Math.min(1, ph / 1.2);
      const x = 18 + fn(t) * (w - 36);
      g.strokeStyle = '#30363d';
      g.beginPath();
      g.moveTo(18, h / 2);
      g.lineTo(w - 18, h / 2);
      g.stroke();
      g.fillStyle = '#3fb950';
      g.beginPath();
      g.arc(x, h / 2, 9, 0, Math.PI * 2);
      g.fill();
    };
    tick();
    return () => cancelAnimationFrame(raf);
  });

  const local = (e: PointerEvent): [number, number] => {
    const r = cv.current!.getBoundingClientRect();
    return [ux(((e.clientX - r.left) * W) / r.width), uy(((e.clientY - r.top) * H) / r.height)];
  };
  const near = (a: [number, number], b: [number, number]) => Math.hypot((a[0] - b[0]) * (W - 2 * PAD), ((a[1] - b[1]) * (H - 2 * PAD)) / (1 + TOP + BOT)) < 9;

  const onDown = (e: PointerEvent) => {
    let pieces: EasePiece[];
    if (mode.kind !== 'curve') {
      // Editing starts from what is shown.
      pieces = mode.kind === 'simple' ? asPieces({ type: 'classic', ease: simple }) : sampleToPieces(fn);
      setMode({ kind: 'curve', pieces });
    } else pieces = mode.pieces;
    const q = local(e);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    for (let i = 0; i < pieces.length; i++) {
      const pc = pieces[i];
      if (near(q, pc.c1)) return void (drag.current = { piece: i, part: 'c1' });
      if (near(q, pc.c2)) return void (drag.current = { piece: i, part: 'c2' });
      if (i > 0 && near(q, pc.s)) {
        if (e.altKey) {
          // Alt+click an anchor: removed (the pieces either side join).
          const next = pieces.slice();
          next[i - 1] = { ...next[i - 1], c2: pc.c2, e: pc.e };
          next.splice(i, 1);
          setMode({ kind: 'curve', pieces: next });
          setSel(-1);
          return;
        }
        setSel(i);
        return void (drag.current = { piece: i, part: 's' });
      }
    }
    // A click on the curve adds an anchor there (the piece is split).
    const t = Math.max(0.01, Math.min(0.99, q[0]));
    const y = bezierEase(piecesToCurve(pieces), t);
    if (Math.abs(sy(y) - sy(q[1])) > 10) return;
    const i = pieces.findIndex((pc) => t <= pc.e[0]);
    if (i < 0) return;
    const pc = pieces[i];
    const span = pc.e[0] - pc.s[0];
    const k = (t - pc.s[0]) / span;
    const slope = (bezierEase(piecesToCurve(pieces), Math.min(1, t + 0.002)) - bezierEase(piecesToCurve(pieces), Math.max(0, t - 0.002))) / Math.min(0.004, t + 0.002 - Math.max(0, t - 0.002));
    const h = 0.25 * Math.min(t - pc.s[0], pc.e[0] - t);
    const a: EasePiece = { s: pc.s, c1: [pc.s[0] + (pc.c1[0] - pc.s[0]) * k, pc.s[1] + (pc.c1[1] - pc.s[1]) * k], c2: [t - h, y - h * slope], e: [t, y] };
    const b: EasePiece = { s: [t, y], c1: [t + h, y + h * slope], c2: [pc.e[0] - (pc.e[0] - pc.c2[0]) * (1 - k), pc.e[1] - (pc.e[1] - pc.c2[1]) * (1 - k)], e: pc.e };
    const next = pieces.slice();
    next.splice(i, 1, a, b);
    setMode({ kind: 'curve', pieces: next });
    setSel(i + 1);
    drag.current = { piece: i + 1, part: 's' };
  };

  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || mode.kind !== 'curve') return;
    const [x, y] = local(e);
    const pieces = mode.pieces.map((pc) => ({ ...pc }));
    const pc = pieces[d.piece];
    const clampX = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const Y = Math.max(-BOT, Math.min(1 + TOP, y));
    if (d.part === 'c1') pc.c1 = [clampX(x, pc.s[0], pc.e[0]), Y];
    else if (d.part === 'c2') pc.c2 = [clampX(x, pc.s[0], pc.e[0]), Y];
    else {
      // An anchor moves with its handles, between its neighbours.
      const prev = pieces[d.piece - 1];
      const nx = clampX(x, prev.s[0] + 0.01, pc.e[0] - 0.01);
      const dx = nx - pc.s[0], dy = Y - pc.s[1];
      pc.s = [nx, Y];
      prev.e = pc.s;
      pc.c1 = [clampX(pc.c1[0] + dx, nx, pc.e[0]), pc.c1[1] + dy];
      prev.c2 = [clampX(prev.c2[0] + dx, prev.s[0], nx), prev.c2[1] + dy];
    }
    setMode({ kind: 'curve', pieces });
  };

  const apply = () => {
    if (mode.kind === 'preset') p.onApply({ ease: 0, preset: mode.preset, curve: undefined });
    else if (mode.kind === 'curve') p.onApply({ ease: 0, preset: undefined, curve: piecesToCurve(mode.pieces).map((v) => Math.round(v * 10000) / 10000) });
    else p.onApply({ ease: simple, preset: undefined, curve: undefined });
    p.onClose();
  };

  const presetValue = mode.kind === 'preset' ? mode.preset : '';
  return (
    <Modal title="Custom ease" wide onClose={p.onClose} actions={
      <div class="row" style={{ gap: '6px', width: '100%' }}>
        <span class="small muted grow">Drag the handles; click the curve to add an anchor, Alt+click an anchor to remove it.</span>
        <button onClick={p.onClose}>Cancel</button>
        <button class="primary" onClick={apply}>Apply</button>
      </div>
    }>
      <div class="an-ease">
        <div class="an-ease-left">
          <canvas ref={cv} style={{ width: `${W}px`, height: `${H}px`, touchAction: 'none' }} onPointerDown={onDown as any} onPointerMove={onMove as any} onPointerUp={() => (drag.current = null)} />
          <canvas ref={ball} style={{ width: '300px', height: '36px' }} />
        </div>
        <div class="an-ease-right">
          <div class="an-ease-group">
            <button class={mode.kind === 'simple' ? 'active small' : 'small'} onClick={() => setMode({ kind: 'simple' })}>Simple</button>
            {mode.kind === 'simple' && (
              <label class="small muted">In ← {simple} → Out<input type="range" min={-100} max={100} value={simple} onInput={(e) => setSimple(Number(e.currentTarget.value))} /></label>
            )}
          </div>
          <div class="an-ease-group">
            <button class={mode.kind === 'curve' ? 'active small' : 'small'} onClick={() => setMode({ kind: 'curve', pieces: mode.kind === 'curve' ? mode.pieces : mode.kind === 'simple' ? asPieces({ type: 'classic', ease: simple }) : sampleToPieces(fn) })}>Custom curve</button>
            {mode.kind === 'curve' && <button class="small" onClick={() => setMode({ kind: 'curve', pieces: [{ s: [0, 0], c1: [0.25, 0.25], c2: [0.75, 0.75], e: [1, 1] }] })}>Straight</button>}
          </div>
          <div class="an-ease-presets">
            {FAMILIES.map(([id, name]) => (
              <div class="row" key={id}>
                <span class="small grow">{name}</span>
                {(['in', 'out', 'in-out'] as const).map((v) => {
                  const preset = `${id}-${v}` as AnimEasePreset;
                  return <button key={v} class={`small ${presetValue === preset ? 'active' : ''}`} title={`${name} ${v.replace('in-out', 'in and out')}`} onClick={() => setMode({ kind: 'preset', preset })}><EaseThumb fn={EASE_PRESETS[preset]} />{v === 'in-out' ? 'In-out' : v === 'in' ? 'In' : 'Out'}</button>;
                })}
              </div>
            ))}
            <div class="row">
              <span class="small grow">Hold</span>
              <button class={`small ${presetValue === 'step' ? 'active' : ''}`} title="Stays, then jumps at the end" onClick={() => setMode({ kind: 'preset', preset: 'step' })}><EaseThumb fn={EASE_PRESETS.step} />Step</button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** A small picture of an ease. */
function EaseThumb(p: { fn: (t: number) => number }) {
  const pts: string[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    pts.push(`${(2 + t * 16).toFixed(1)},${(17 - Math.max(-0.4, Math.min(1.4, p.fn(t))) * 12).toFixed(1)}`);
  }
  return (
    <svg class="an-ease-thumb" viewBox="0 0 20 22" width="16" height="18" aria-hidden="true">
      <polyline points={pts.join(' ')} fill="none" stroke="currentColor" stroke-width="1.4" />
    </svg>
  );
}

/** A named ease as editable curve pieces: anchors at even times, handles along the curve's slope. */
function sampleToPieces(fn: (t: number) => number): EasePiece[] {
  const n = 6;
  const slope = (t: number) => (fn(Math.min(1, t + 0.001)) - fn(Math.max(0, t - 0.001))) / (Math.min(1, t + 0.001) - Math.max(0, t - 0.001));
  const out: EasePiece[] = [];
  for (let i = 0; i < n; i++) {
    const a = i / n, b = (i + 1) / n, h = (b - a) / 3;
    const ya = i === 0 ? 0 : fn(a), yb = i === n - 1 ? 1 : fn(b);
    out.push({ s: [a, ya], c1: [a + h, ya + h * slope(a)], c2: [b - h, yb - h * slope(b)], e: [b, yb] });
  }
  return out;
}
