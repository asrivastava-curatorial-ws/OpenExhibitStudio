// The oscilloscope: the voltages at the Scope probe parts while simulating, as traces on a grid, with
// the time and volts per division, and each channel's average, peak-to-peak and frequency.
import { useState } from 'preact/hooks';
import type { Circuit } from '../../shared/model';
import { electricsFor, type Sample } from '../../circuits/electrics';
import { PROBE_COLORS } from '../../circuits/parts2';
import { compiled, simTick } from './model';

const TIMES: [number, string][] = [[0.001, '1 ms'], [0.002, '2 ms'], [0.005, '5 ms'], [0.01, '10 ms'], [0.02, '20 ms'], [0.05, '50 ms'], [0.1, '100 ms'], [0.2, '200 ms'], [0.5, '500 ms'], [1, '1 s']];
const VOLTS: [number, string][] = [[0.1, '0.1 V'], [0.2, '0.2 V'], [0.5, '0.5 V'], [1, '1 V'], [2, '2 V'], [5, '5 V']];

const W = 500, H = 200, DX = 10, DY = 8;

export function measure(s: Sample[]): { avg: number; pp: number; hz: number } {
  if (!s.length) return { avg: 0, pp: 0, hz: 0 };
  let sum = 0, lo = Infinity, hi = -Infinity;
  for (const x of s) {
    sum += x.v;
    lo = Math.min(lo, x.v);
    hi = Math.max(hi, x.v);
  }
  const avg = sum / s.length;
  // Rising crossings of the middle (with a little hysteresis) give the frequency.
  const mid = (lo + hi) / 2, hy = (hi - lo) * 0.1;
  const ups: number[] = [];
  let armed = false;
  for (const x of s) {
    if (x.v < mid - hy) armed = true;
    else if (armed && x.v > mid + hy) {
      ups.push(x.t);
      armed = false;
    }
  }
  const hz = ups.length >= 2 && hi - lo > 0.05 ? (ups.length - 1) / (ups[ups.length - 1] - ups[0]) : 0;
  return { avg, pp: hi - lo, hz };
}

export function Scope(p: { c: Circuit; running: boolean }) {
  void simTick.value;
  const [tdiv, setTdiv] = useState(0.1);
  const [vdiv, setVdiv] = useState(1);
  const [hold, setHold] = useState<Record<number, Sample[]> | null>(null);
  const probes = p.c.parts.filter((q) => q.type === 'probe');
  const channels = [...new Set(probes.map((q) => Number(q.props.channel) || 1))].sort();
  const comp = compiled.value;
  if (!probes.length) return <div class="muted">Add Scope probes (in Measure) and wire their tips to points of the circuit: their voltages show here while simulating.</div>;
  const span = tdiv * DX;
  const el = comp && p.running ? electricsFor(comp.netlist) : null;
  const traces: Record<number, Sample[]> = hold ?? Object.fromEntries(channels.map((ch) => [ch, el ? el.trace(ch, span) : []]));
  const end = Math.max(0, ...Object.values(traces).map((t) => t.at(-1)?.t ?? 0));
  const x = (t: number) => ((t - (end - span)) / span) * W;
  const y = (v: number) => H - (v / vdiv) * (H / DY) - 2;
  return (
    <div class="scope">
      <div class="scope-bar">
        <label class="row small">Time / div <select value={String(tdiv)} onChange={(e) => setTdiv(Number(e.currentTarget.value))}>{TIMES.map(([v, l]) => <option key={v} value={String(v)}>{l}</option>)}</select></label>
        <label class="row small">Volts / div <select value={String(vdiv)} onChange={(e) => setVdiv(Number(e.currentTarget.value))}>{VOLTS.map(([v, l]) => <option key={v} value={String(v)}>{l}</option>)}</select></label>
        <button class={`small${hold ? ' blue' : ''}`} disabled={!p.running && !hold} onClick={() => setHold(hold ? null : traces)}>{hold ? 'Run' : 'Hold'}</button>
        <span class="grow" />
        {channels.map((ch) => {
          const m = measure(traces[ch] ?? []);
          return (
            <span key={ch} class="scope-ch small" style={{ color: PROBE_COLORS[ch - 1] }}>
              CH{ch} {m.avg.toFixed(2)} V avg · {m.pp.toFixed(2)} V p-p{m.hz ? ` · ${m.hz >= 100 ? m.hz.toFixed(0) : m.hz.toFixed(2)} Hz` : ''}
            </span>
          );
        })}
      </div>
      <svg class="scope-screen" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        {Array.from({ length: DX + 1 }, (_, i) => <line key={`x${i}`} x1={(i * W) / DX} y1={0} x2={(i * W) / DX} y2={H} class="scope-grid" />)}
        {Array.from({ length: DY + 1 }, (_, i) => <line key={`y${i}`} x1={0} y1={(i * H) / DY} x2={W} y2={(i * H) / DY} class="scope-grid" />)}
        {channels.map((ch) => {
          const t = traces[ch] ?? [];
          const step = Math.max(1, Math.floor(t.length / 1500));
          const pts: string[] = [];
          for (let i = 0; i < t.length; i += step) pts.push(`${x(t[i].t).toFixed(1)},${Math.max(-5, Math.min(H + 5, y(t[i].v))).toFixed(1)}`);
          return <polyline key={ch} points={pts.join(' ')} fill="none" stroke={PROBE_COLORS[ch - 1]} stroke-width={1.4} vector-effect="non-scaling-stroke" />;
        })}
      </svg>
      {!p.running && !hold && <div class="muted small">Press ▶ Simulate to see the traces. PWM, tones and servo pulses are drawn at 100 Hz or less.</div>}
    </div>
  );
}
