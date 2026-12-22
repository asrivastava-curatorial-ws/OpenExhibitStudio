// The Motion workspace's timeline: a ruler to scrub, the sound's waveform, a row of keys for each channel (with its
// curve drawn small), and a curve editor for the chosen channels (keys and Bézier handles dragged in time and
// value). Ctrl+wheel zooms, wheel scrolls.

import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { MotionChannel, MotionClip, MotionKey } from '../../shared/model';
import { assetUrl } from '../../shared/api';
import { doc } from '../state';
import { evalKeys, resolveHandles, tidy } from '../../engine/motion/curve';
import { changeClip, currentClip, currentRig, playhead, pose, selChannels, selKeys, track, valueAt } from './state';

export const pxPerSec = signal(120);
export const scrollT = signal(0);
const LABEL = 170, RULER = 24, AUDIO = 44, ROW = 26;

const peaksCache = new Map<string, Float32Array | null>();

/** Loudness peaks of a sound (200 a second), decoded once. */
function peaks(asset: string, redraw: () => void): Float32Array | null {
  if (peaksCache.has(asset)) return peaksCache.get(asset)!;
  peaksCache.set(asset, null);
  const a = doc.value?.assets[asset];
  if (!a) return null;
  fetch(assetUrl(a)).then((r) => r.arrayBuffer()).then((buf) => new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf)).then((ab) => {
    const d = ab.getChannelData(0);
    const hop = Math.max(1, Math.floor(ab.sampleRate / 200));
    const out = new Float32Array(Math.ceil(d.length / hop));
    for (let i = 0; i < out.length; i++) {
      let m = 0;
      for (let j = i * hop; j < Math.min(d.length, (i + 1) * hop); j++) m = Math.max(m, Math.abs(d[j]));
      out[i] = m;
    }
    peaksCache.set(asset, out);
    redraw();
  }).catch(() => {});
  return null;
}

/** Decoded samples of a sound (mono) for lip-sync. */
export async function decodeSound(asset: string): Promise<{ samples: Float32Array; rate: number } | null> {
  const a = doc.value?.assets[asset];
  if (!a) return null;
  const buf = await (await fetch(assetUrl(a))).arrayBuffer();
  const ab = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf);
  const out = new Float32Array(ab.length);
  for (let c = 0; c < ab.numberOfChannels; c++) {
    const d = ab.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / ab.numberOfChannels;
  }
  return { samples: out, rate: ab.sampleRate };
}

const xOf = (t: number) => LABEL + (t - scrollT.value) * pxPerSec.value;
const tOf = (x: number) => scrollT.value + (x - LABEL) / pxPerSec.value;

function tickStep(): number {
  const steps = [0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60, 120];
  return steps.find((s) => s * pxPerSec.value >= 64) ?? 120;
}

function useCanvas(draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, deps: unknown[]) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const r = c.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(g, r.width, r.height);
  });
  useEffect(() => {
    const ro = new ResizeObserver(() => setN((x) => x + 1));
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  void n;
  void deps;
  return { ref, redraw: () => setN((x) => x + 1) };
}

function drawRuler(g: CanvasRenderingContext2D, w: number, clip: MotionClip) {
  g.fillStyle = '#161b22';
  g.fillRect(0, 0, w, RULER);
  const step = tickStep();
  g.strokeStyle = '#30363d';
  g.fillStyle = '#8b949e';
  g.font = '11px "JetBrains Mono", monospace';
  g.textBaseline = 'middle';
  const t0 = Math.floor(scrollT.value / step) * step;
  for (let t = t0; xOf(t) < w; t += step) {
    const x = xOf(t);
    if (x < LABEL) continue;
    g.beginPath();
    g.moveTo(x + 0.5, RULER - 8);
    g.lineTo(x + 0.5, RULER);
    g.stroke();
    g.fillText(t >= 60 ? `${Math.floor(t / 60)}:${(t % 60).toFixed(step < 1 ? 1 : 0).padStart(step < 1 ? 4 : 2, '0')}` : `${+t.toFixed(2)}s`, x + 3, RULER / 2 - 2);
  }
  // After the end of the animation.
  const xe = xOf(clip.duration);
  if (xe < w) {
    g.fillStyle = 'rgba(248,81,73,0.25)';
    g.fillRect(Math.max(LABEL, xe), 0, w - Math.max(LABEL, xe), RULER);
  }
}

function drawPlayhead(g: CanvasRenderingContext2D, h: number) {
  const x = xOf(playhead.value);
  if (x < LABEL) return;
  g.strokeStyle = '#f0883e';
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(x, 0);
  g.lineTo(x, h);
  g.stroke();
  g.lineWidth = 1;
}

/** Ruler, sound and a row of keys per channel. */
export function DopeSheet(p: { onSeek: (t: number) => void }) {
  const rig = currentRig(), clip = currentClip(rig);
  // (Read here so the sheet redraws when they change.)
  void [playhead.value, selKeys.value, selChannels.value, pxPerSec.value, scrollT.value, pose.value];
  const drag = useRef<{ kind: 'seek' } | { kind: 'keys'; t0: number; orig: Map<string, number>; moved: boolean } | null>(null);
  const [rowScroll, setRowScroll] = useState(0);
  const { ref, redraw } = useCanvas((g, w, h) => {
    g.fillStyle = '#0d1117';
    g.fillRect(0, 0, w, h);
    if (!rig || !clip) return;
    drawRuler(g, w, clip);
    let y = RULER;
    if (clip.audio?.asset) {
      g.fillStyle = '#11161d';
      g.fillRect(0, y, w, AUDIO);
      g.fillStyle = '#8b949e';
      g.font = '12px "JetBrains Mono", monospace';
      g.fillText(`♪ ${doc.value?.assets[clip.audio.asset]?.name ?? 'sound'}`, 8, y + AUDIO / 2);
      const pk = peaks(clip.audio.asset, redraw);
      if (pk) {
        g.fillStyle = 'rgba(88,166,255,0.6)';
        for (let x = LABEL; x < w; x++) {
          const t = tOf(x) - clip.audio.offset;
          const i = Math.floor(t * 200);
          if (i < 0 || i >= pk.length) continue;
          const a = pk[i] * (AUDIO / 2 - 3);
          g.fillRect(x, y + AUDIO / 2 - a, 1, a * 2);
        }
      }
      y += AUDIO;
    }
    g.save();
    g.beginPath();
    g.rect(0, y, w, h - y);
    g.clip();
    rig.channels.forEach((ch, i) => {
      const ry = y + i * ROW - rowScroll;
      const chosen = selChannels.value.includes(ch.id);
      g.fillStyle = chosen ? '#1f6feb22' : i % 2 ? '#0f141b' : '#0d1117';
      g.fillRect(0, ry, w, ROW);
      g.fillStyle = ch.color;
      g.fillRect(6, ry + 8, 10, 10);
      const tr = clip.tracks.find((x) => x.channel === ch.id);
      g.fillStyle = tr?.mute ? '#6e7681' : '#e6edf3';
      g.font = '12px "JetBrains Mono", monospace';
      g.textBaseline = 'middle';
      g.fillText(`${ch.name}`.slice(0, 16), 22, ry + ROW / 2);
      g.fillStyle = tr?.mute ? '#f85149' : '#484f58';
      g.fillText('M', LABEL - 18, ry + ROW / 2);
      if (!tr?.keys.length) return;
      // The curve, small.
      g.strokeStyle = ch.color + '88';
      g.beginPath();
      for (let x = LABEL; x < w; x += 2) {
        const v = evalKeys(tr.keys, tOf(x));
        const yy = ry + ROW - 4 - v * (ROW - 8);
        if (x === LABEL) g.moveTo(x, yy);
        else g.lineTo(x, yy);
      }
      g.stroke();
      tr.keys.forEach((k, ki) => {
        const x = xOf(k.t);
        if (x < LABEL - 6 || x > w + 6) return;
        const on = selKeys.value.has(`${ch.id}:${ki}`);
        g.fillStyle = on ? '#ffd28a' : ch.color;
        g.strokeStyle = on ? '#fff' : '#0d1117';
        g.beginPath();
        g.moveTo(x, ry + 5);
        g.lineTo(x + 6, ry + ROW / 2);
        g.lineTo(x, ry + ROW - 5);
        g.lineTo(x - 6, ry + ROW / 2);
        g.closePath();
        g.fill();
        g.stroke();
      });
    });
    g.restore();
    drawPlayhead(g, h);
  }, []);

  const rowsTop = () => RULER + (clip?.audio?.asset ? AUDIO : 0);
  const hitKey = (x: number, y: number): string | null => {
    if (!rig || !clip) return null;
    const i = Math.floor((y - rowsTop() + rowScroll) / ROW);
    const ch = rig.channels[i];
    if (!ch) return null;
    const tr = clip.tracks.find((t) => t.channel === ch.id);
    const ki = tr?.keys.findIndex((k) => Math.abs(xOf(k.t) - x) <= 7) ?? -1;
    return ki >= 0 ? `${ch.id}:${ki}` : null;
  };
  const at = (e: PointerEvent | MouseEvent | WheelEvent): [number, number] => {
    const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  return (
    <canvas ref={ref} class="mo-dope"
      onWheel={(e) => {
        e.preventDefault();
        const [x, y] = at(e);
        if (e.ctrlKey || e.metaKey) {
          const t = tOf(x);
          pxPerSec.value = Math.max(8, Math.min(4000, pxPerSec.value * Math.pow(1.0015, -e.deltaY)));
          scrollT.value = Math.max(0, t - (x - LABEL) / pxPerSec.value);
        } else if (y > rowsTop() && !e.shiftKey && rig) setRowScroll((s) => Math.max(0, Math.min(Math.max(0, rig.channels.length * ROW - 120), s + e.deltaY * 0.5)));
        else scrollT.value = Math.max(0, scrollT.value + (e.deltaX || e.deltaY) / pxPerSec.value);
        redraw();
      }}
      onPointerDown={(e) => {
        const [x, y] = at(e);
        (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
        if (!rig || !clip) return;
        if (y < RULER) {
          drag.current = { kind: 'seek' };
          p.onSeek(Math.max(0, tOf(Math.max(LABEL, x))));
          return;
        }
        if (y < rowsTop()) return;
        const i = Math.floor((y - rowsTop() + rowScroll) / ROW);
        const ch = rig.channels[i];
        if (!ch) return;
        if (x < LABEL) {
          if (x > LABEL - 26) changeClip((c) => {
            const tr = track(c, ch.id);
            tr.mute = !tr.mute || undefined;
          });
          else selChannels.value = e.shiftKey ? [...new Set([...selChannels.value, ch.id])] : [ch.id];
          return;
        }
        const hit = hitKey(x, y);
        if (hit) {
          const s = new Set(e.shiftKey ? selKeys.value : hit && selKeys.value.has(hit) ? selKeys.value : []);
          s.add(hit);
          selKeys.value = s;
          const orig = new Map<string, number>();
          for (const tr of clip.tracks) tr.keys.forEach((k, ki) => s.has(`${tr.channel}:${ki}`) && orig.set(`${tr.channel}:${ki}`, k.t));
          drag.current = { kind: 'keys', t0: tOf(x), orig, moved: false };
        } else {
          if (!e.shiftKey) selKeys.value = new Set();
          drag.current = { kind: 'seek' };
          p.onSeek(Math.max(0, tOf(x)));
        }
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const [x] = at(e);
        if (d.kind === 'seek') return p.onSeek(Math.max(0, tOf(Math.max(LABEL, x))));
        const dt = tOf(x) - d.t0;
        if (Math.abs(dt) * pxPerSec.value < 2 && !d.moved) return;
        d.moved = true;
        // Snap to 1/50 s.
        const snap = (t: number) => Math.max(0, Math.round(t * 50) / 50);
        changeClip((c) => {
          for (const tr of c.tracks) tr.keys.forEach((k, ki) => {
            const o = d.orig.get(`${tr.channel}:${ki}`);
            if (o !== undefined) k.t = snap(o + dt);
          });
        }, 'move-keys');
      }}
      onPointerUp={() => {
        const d = drag.current;
        drag.current = null;
        if (d?.kind === 'keys' && d.moved) {
          // Keys stay in time order; the chosen ones stay chosen.
          const moved = new Map<string, MotionKey>();
          const c0 = currentClip();
          for (const tr of c0?.tracks ?? []) tr.keys.forEach((k, ki) => selKeys.value.has(`${tr.channel}:${ki}`) && moved.set(`${tr.channel}:${ki}`, k));
          changeClip((c) => {
            for (const tr of c.tracks) tr.keys = tidy(tr.keys);
            c.duration = Math.max(c.duration, ...c.tracks.flatMap((tr) => tr.keys.map((k) => k.t)));
          });
          const s = new Set<string>();
          for (const tr of currentClip()?.tracks ?? []) tr.keys.forEach((k, ki) => [...moved.values()].some((m) => m.t === k.t && m.v === k.v) && s.add(`${tr.channel}:${ki}`));
          selKeys.value = s;
        }
      }}
      onDblClick={(e) => {
        const [x, y] = at(e);
        if (!rig || !clip || x < LABEL || y < rowsTop()) return;
        const ch = rig.channels[Math.floor((y - rowsTop() + rowScroll) / ROW)];
        if (!ch) return;
        const t = Math.max(0, Math.round(tOf(x) * 50) / 50);
        const v = pose.value[ch.id] ?? valueAt(ch, t);
        changeClip((c) => {
          const tr = track(c, ch.id);
          tr.keys = tidy([...tr.keys, { t, v: Math.round(v * 10000) / 10000 }]);
          c.duration = Math.max(c.duration, t);
        });
      }} />
  );
}

/** Curves of the chosen channels (all, when none is chosen): keys and handles to drag. */
export function CurveEditor() {
  const rig = currentRig(), clip = currentClip(rig);
  void [playhead.value, selKeys.value, selChannels.value, pxPerSec.value, scrollT.value];
  const drag = useRef<{ kind: 'keys'; x0: number; y0: number; orig: Map<string, { t: number; v: number }>; moved: boolean } | { kind: 'handle'; id: string; side: 'in' | 'out' } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const PAD = 14;
  const shown = (): MotionChannel[] => {
    if (!rig) return [];
    return selChannels.value.length ? rig.channels.filter((c) => selChannels.value.includes(c.id)) : rig.channels;
  };
  let H = 200;
  const yOf = (v: number) => PAD + (1 - v) * (H - 2 * PAD);
  const vOf = (y: number) => 1 - (y - PAD) / (H - 2 * PAD);
  const { ref } = useCanvas((g, w, h) => {
    H = h;
    g.fillStyle = '#0d1117';
    g.fillRect(0, 0, w, h);
    if (!rig || !clip) return;
    g.strokeStyle = '#21262d';
    g.fillStyle = '#6e7681';
    g.font = '11px "JetBrains Mono", monospace';
    g.textBaseline = 'middle';
    for (const v of [0, 0.25, 0.5, 0.75, 1]) {
      g.beginPath();
      g.moveTo(LABEL, yOf(v) + 0.5);
      g.lineTo(w, yOf(v) + 0.5);
      g.stroke();
      g.fillText(v.toFixed(2), LABEL - 40, yOf(v));
    }
    const step = tickStep();
    for (let t = Math.floor(scrollT.value / step) * step; xOf(t) < w; t += step) {
      if (xOf(t) < LABEL) continue;
      g.beginPath();
      g.moveTo(xOf(t) + 0.5, 0);
      g.lineTo(xOf(t) + 0.5, h);
      g.stroke();
    }
    const list = shown();
    list.forEach((ch, li) => {
      g.fillStyle = ch.color;
      g.fillText(ch.name.slice(0, 14), 8, 14 + li * 16);
      const tr = clip.tracks.find((x) => x.channel === ch.id);
      if (!tr?.keys.length) return;
      const hs = resolveHandles(tr.keys);
      g.strokeStyle = ch.color;
      g.lineWidth = selChannels.value.includes(ch.id) || list.length === 1 ? 2 : 1.2;
      g.beginPath();
      for (let x = LABEL; x < w; x++) {
        const v = evalKeys(tr.keys, tOf(x), hs);
        if (x === LABEL) g.moveTo(x, yOf(v));
        else g.lineTo(x, yOf(v));
      }
      g.stroke();
      g.lineWidth = 1;
      tr.keys.forEach((k, ki) => {
        const id = `${ch.id}:${ki}`;
        const on = selKeys.value.has(id);
        const x = xOf(k.t), y = yOf(k.v);
        if (on && k.mode !== 'linear' && k.mode !== 'step') {
          g.strokeStyle = '#c9d1d9';
          for (const [ht, hv, show] of [[hs[ki].inT, hs[ki].inV, ki > 0], [hs[ki].outT, hs[ki].outV, ki < tr.keys.length - 1]] as [number, number, boolean][]) {
            if (!show) continue;
            const hx = xOf(k.t + ht), hy = yOf(k.v + hv);
            g.beginPath();
            g.moveTo(x, y);
            g.lineTo(hx, hy);
            g.stroke();
            g.fillStyle = '#c9d1d9';
            g.fillRect(hx - 3, hy - 3, 6, 6);
          }
        }
        g.fillStyle = on ? '#ffd28a' : ch.color;
        g.beginPath();
        if (k.mode === 'step') g.rect(x - 4, y - 4, 8, 8);
        else g.arc(x, y, on ? 5 : 4, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = '#0d1117';
        g.stroke();
      });
    });
    drawPlayhead(g, h);
  }, []);

  const at = (e: PointerEvent | MouseEvent): [number, number] => {
    const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
    H = r.height;
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const hit = (x: number, y: number): { id: string; part: 'key' | 'in' | 'out' } | null => {
    if (!clip) return null;
    for (const ch of shown()) {
      const tr = clip.tracks.find((t) => t.channel === ch.id);
      if (!tr) continue;
      const hs = resolveHandles(tr.keys);
      for (let ki = 0; ki < tr.keys.length; ki++) {
        const k = tr.keys[ki];
        const id = `${ch.id}:${ki}`;
        if (selKeys.value.has(id)) {
          if (Math.hypot(xOf(k.t + hs[ki].outT) - x, yOf(k.v + hs[ki].outV) - y) < 6) return { id, part: 'out' };
          if (Math.hypot(xOf(k.t + hs[ki].inT) - x, yOf(k.v + hs[ki].inV) - y) < 6) return { id, part: 'in' };
        }
        if (Math.hypot(xOf(k.t) - x, yOf(k.v) - y) < 7) return { id, part: 'key' };
      }
    }
    return null;
  };
  const setMode = (mode: MotionKey['mode']) => {
    const sel = selKeys.value;
    changeClip((c) => {
      for (const tr of c.tracks) {
        const hs = resolveHandles(tr.keys);
        tr.keys.forEach((k, ki) => {
          if (!sel.has(`${tr.channel}:${ki}`)) return;
          k.mode = mode;
          if (mode === 'free') Object.assign(k, hs[ki]);
          else {
            delete k.inT;
            delete k.inV;
            delete k.outT;
            delete k.outV;
          }
        });
      }
    });
    setMenu(null);
  };
  return (
    <div class="mo-curves-wrap">
      <canvas ref={ref} class="mo-curves"
        onContextMenu={(e) => {
          e.preventDefault();
          const [x, y] = at(e);
          const h = hit(x, y);
          if (h && !selKeys.value.has(h.id)) selKeys.value = new Set([h.id]);
          if (selKeys.value.size) setMenu({ x, y });
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          setMenu(null);
          const [x, y] = at(e);
          (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
          const h = hit(x, y);
          if (!h || !clip) {
            if (!e.shiftKey) selKeys.value = new Set();
            return;
          }
          if (h.part !== 'key') {
            drag.current = { kind: 'handle', id: h.id, side: h.part };
            return;
          }
          const s = new Set(e.shiftKey || selKeys.value.has(h.id) ? selKeys.value : []);
          s.add(h.id);
          selKeys.value = s;
          const orig = new Map<string, { t: number; v: number }>();
          for (const tr of clip.tracks) tr.keys.forEach((k, ki) => s.has(`${tr.channel}:${ki}`) && orig.set(`${tr.channel}:${ki}`, { t: k.t, v: k.v }));
          drag.current = { kind: 'keys', x0: x, y0: y, orig, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const [x, y] = at(e);
          if (d.kind === 'handle') {
            const [ch, kis] = d.id.split(':');
            const ki = Number(kis);
            changeClip((c) => {
              const tr = c.tracks.find((t) => t.channel === ch);
              if (!tr) return;
              const hs = resolveHandles(tr.keys);
              const k = tr.keys[ki];
              if (k.mode !== 'free') Object.assign(k, hs[ki], { mode: 'free' });
              const ht = tOf(x) - k.t, hv = vOf(y) - k.v;
              if (d.side === 'out') {
                k.outT = Math.max(0, ht);
                k.outV = hv;
                // Handles stay in line (smooth) unless Alt is held.
                if (!e.altKey && k.outT > 0) {
                  const len = Math.hypot(k.inT ?? 0, k.inV ?? 0) || 0.1;
                  const s = Math.hypot(k.outT, k.outV) || 1;
                  k.inT = (-k.outT / s) * len;
                  k.inV = (-k.outV / s) * len;
                }
              } else {
                k.inT = Math.min(0, ht);
                k.inV = hv;
                if (!e.altKey && k.inT < 0) {
                  const len = Math.hypot(k.outT ?? 0, k.outV ?? 0) || 0.1;
                  const s = Math.hypot(k.inT, k.inV) || 1;
                  k.outT = (-k.inT / s) * len;
                  k.outV = (-k.inV / s) * len;
                }
              }
            }, 'handle');
            return;
          }
          if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 3) return;
          d.moved = true;
          const dt = (x - d.x0) / pxPerSec.value, dv = -(y - d.y0) / (H - 2 * PAD);
          const lockT = e.shiftKey && Math.abs(dv) * (H - 2 * PAD) > Math.abs(dt) * pxPerSec.value;
          changeClip((c) => {
            for (const tr of c.tracks) tr.keys.forEach((k, ki) => {
              const o = d.orig.get(`${tr.channel}:${ki}`);
              if (!o) return;
              k.t = lockT ? o.t : Math.max(0, Math.round((o.t + dt) * 50) / 50);
              k.v = Math.round(Math.max(0, Math.min(1, o.v + dv)) * 10000) / 10000;
            });
          }, 'curve-keys');
        }}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = null;
          if (d?.kind === 'keys' && d.moved) changeClip((c) => {
            for (const tr of c.tracks) tr.keys = tidy(tr.keys);
            c.duration = Math.max(c.duration, ...c.tracks.flatMap((tr) => tr.keys.map((k) => k.t)));
          });
        }}
        onDblClick={(e) => {
          const [x, y] = at(e);
          const list = shown();
          if (!clip || x < LABEL || !list.length) return;
          const t = Math.max(0, Math.round(tOf(x) * 50) / 50), v = Math.max(0, Math.min(1, vOf(y)));
          // On the nearest curve's channel.
          let best = list[0], bd = Infinity;
          for (const ch of list) {
            const d = Math.abs(yOf(valueAt(ch, t)) - y);
            if (d < bd) {
              bd = d;
              best = ch;
            }
          }
          changeClip((c) => {
            const tr = track(c, best.id);
            tr.keys = tidy([...tr.keys, { t, v: Math.round(v * 10000) / 10000 }]);
            c.duration = Math.max(c.duration, t);
          });
        }} />
      {menu && (
        <div class="mo-menu" style={{ left: `${menu.x}px`, top: `${menu.y}px` }} onPointerLeave={() => setMenu(null)}>
          {([['auto', 'Smooth (automatic)'], ['free', 'Free handles'], ['linear', 'Straight'], ['step', 'Hold (step)']] as [MotionKey['mode'], string][]).map(([m, l]) => <button key={m} onClick={() => setMode(m)}>{l}</button>)}
        </div>
      )}
    </div>
  );
}
