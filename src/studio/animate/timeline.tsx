// The animation editor's timeline: layers on the left (show/lock/outline, kinds, drag to reorder),
// frames on the right drawn on a canvas (keyframes, blank keyframes, spans, classic and shape
// tweens, broken tweens, labels, scripts, sounds), the playhead, frame selection, keyframe
// dragging, the frame menu, and the playback bar.
import { useEffect, useRef, useState } from 'preact/hooks';
import { useSignalEffect } from '@preact/signals';
import type { AnimLayer, AnimTimeline } from '../../shared/model';
import { frameCount } from '../../engine/anim/timeline';
import { duplicateLayer, keyAtFrame, layerEnd, moveKeyframe, tweenWorks } from '../../engine/anim/edit';
import { doc } from '../state';
import { promptBox } from '../../ui/kit';
import {
  animId, autoKey, change, currentAnim, currentTimeline, frame, frameSel, layerId, levels, loopPlay, onion, onionRange, playing, sel, stopPlaying, togglePlay, working, workRev,
} from './model';
import {
  addCameraCmd, addLayerCmd, addMotionGuide, changeLayer, clearFramesCmd, clearKeyframeCmd, copyFramesCmd, deleteLayerCmd, hasFramesClip, insertFramesCmd, keyframeCmd, pasteFramesCmd,
  removeFramesCmd, reverseCmd, selectAllFrames, tweenCmd,
} from './commands';

const CW = 10;
const RH = 24;
const HEAD = 22;

export interface Menu {
  x: number;
  y: number;
  items: ([string, () => void, string?] | null)[];
}

export function TimelinePanel(p: { onActions: () => void }) {
  const a = currentAnim();
  const tl = currentTimeline();
  const scroller = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const names = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 600, h: 160 });
  const [scroll, setScroll] = useState({ x: 0, y: 0 });
  const [menu, setMenu] = useState<Menu | null>(null);
  const [renaming, setRenaming] = useState('');
  const [dragLayer, setDragLayer] = useState<string | null>(null);
  const press = useRef<{ kind: 'scrub' } | { kind: 'select'; layer: number; frame: number } | { kind: 'key'; layer: string; from: number; to: number } | null>(null);
  const raf = useRef(0);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const schedule = () => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      draw();
    });
  };
  useSignalEffect(() => {
    void [animId.value, doc.value, working.value, workRev.value, frame.value, frameSel.value, layerId.value, levels.value, onion.value, onionRange.value];
    schedule();
  });
  useEffect(() => schedule(), [box, scroll, menu]);

  // Keep the playhead in view while playing.
  useSignalEffect(() => {
    const f = frame.value;
    const el = scroller.current;
    if (!el || !playing.value) return;
    const x = f * CW;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - CW * 2) el.scrollLeft = Math.max(0, x - CW * 4);
  });

  const total = tl ? frameCount(tl) : 1;
  const span = Math.max(total + 120, Math.ceil(box.w / CW) + 20);
  const layers = tl?.layers ?? [];

  const draw = () => {
    const c = cv.current;
    const t = currentTimeline();
    if (!c || !t) return;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(box.w * dpr), H = Math.round(box.h * dpr);
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, box.w, box.h);
    const f0 = Math.floor(scroll.x / CW), f1 = Math.ceil((scroll.x + box.w) / CW);
    const ox = -scroll.x, oy = HEAD - scroll.y;
    const fs = frameSel.value;
    const totalNow = frameCount(t);
    ctx.font = '10px JetBrains Mono, monospace';
    ctx.textBaseline = 'middle';
    // Rows.
    t.layers.forEach((l, row) => {
      const y = oy + row * RH;
      if (y + RH < HEAD || y > box.h) return;
      const current = l.id === layerId.value;
      // Empty cells, every fifth darker.
      for (let f = f0; f <= f1; f++) {
        const x = ox + f * CW;
        ctx.fillStyle = (f + 1) % 5 === 0 ? '#161b22' : '#0d1117';
        ctx.fillRect(x, y, CW, RH);
      }
      if (current) {
        ctx.fillStyle = 'rgba(56,139,253,0.06)';
        ctx.fillRect(0, y, box.w, RH);
      }
      ctx.strokeStyle = '#21262d';
      ctx.lineWidth = 1;
      for (let f = f0; f <= f1; f++) {
        const x = ox + f * CW + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + RH);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(0, y + RH - 0.5);
      ctx.lineTo(box.w, y + RH - 0.5);
      ctx.stroke();
      // Spans.
      const ks = l.keyframes;
      ks.forEach((k) => {
        const x = ox + k.at * CW, w = k.duration * CW;
        if (x > box.w || x + w < 0) return;
        const filled = k.elements.length > 0;
        const ok = k.tween ? tweenWorks(l, k.at) : false;
        ctx.fillStyle = k.tween ? (k.tween.type === 'shape' ? 'rgba(46,160,67,0.42)' : 'rgba(137,87,229,0.42)') : filled ? '#30363d' : '#161b22';
        ctx.fillRect(x + 1, y + 1, w - 1, RH - 2);
        if (k.tween) {
          ctx.strokeStyle = ok ? '#c9d1d9' : '#8b949e';
          ctx.setLineDash(ok ? [] : [3, 3]);
          ctx.beginPath();
          ctx.moveTo(x + CW / 2 + 3, y + RH / 2 + 0.5);
          ctx.lineTo(x + w - 2, y + RH / 2 + 0.5);
          ctx.stroke();
          ctx.setLineDash([]);
          if (ok) {
            ctx.beginPath();
            ctx.moveTo(x + w - 2, y + RH / 2 + 0.5);
            ctx.lineTo(x + w - 6, y + RH / 2 - 3);
            ctx.moveTo(x + w - 2, y + RH / 2 + 0.5);
            ctx.lineTo(x + w - 6, y + RH / 2 + 4);
            ctx.stroke();
          }
        } else if (k.duration > 1) {
          // End of a span: a small box on its last frame.
          ctx.strokeStyle = '#8b949e';
          ctx.strokeRect(x + w - CW + 2.5, y + RH / 2 - 3.5, CW - 5, 7);
        }
        // The keyframe itself.
        ctx.beginPath();
        ctx.arc(x + CW / 2 + 0.5, y + RH - 6, 3, 0, Math.PI * 2);
        if (filled) {
          ctx.fillStyle = '#e6edf3';
          ctx.fill();
        } else {
          ctx.fillStyle = '#0d1117';
          ctx.fill();
          ctx.strokeStyle = '#e6edf3';
          ctx.stroke();
        }
        // Script, label and sound marks.
        if (k.script?.trim()) {
          ctx.fillStyle = '#e3b341';
          ctx.fillText('a', x + 2, y + 7);
        }
        if (k.label) {
          ctx.fillStyle = '#f85149';
          ctx.fillRect(x + 2, y + 3, 2, 8);
          ctx.fillText(k.label, x + 6, y + 7);
        }
        if (k.sound) {
          ctx.strokeStyle = '#39c5cf';
          ctx.beginPath();
          for (let j = 0; j < w - 6; j += 2) ctx.lineTo(x + 4 + j, y + RH / 2 + Math.sin(j) * 3);
          ctx.stroke();
        }
      });
      // Frame selection.
      if (fs && fs.layers.includes(l.id)) {
        ctx.fillStyle = 'rgba(31,111,235,0.45)';
        ctx.fillRect(ox + fs.from * CW + 1, y + 1, (fs.to - fs.from) * CW - 1, RH - 2);
      }
      // Dragging a keyframe.
      const pr = press.current;
      if (pr?.kind === 'key' && pr.layer === l.id && pr.to !== pr.from) {
        ctx.strokeStyle = '#e3b341';
        ctx.lineWidth = 2;
        ctx.strokeRect(ox + pr.to * CW + 1, y + 2, CW - 2, RH - 4);
        ctx.lineWidth = 1;
      }
    });
    // Header with frame numbers.
    ctx.fillStyle = '#161b22';
    ctx.fillRect(0, 0, box.w, HEAD);
    ctx.fillStyle = '#8b949e';
    ctx.strokeStyle = '#30363d';
    for (let f = f0; f <= f1; f++) {
      const x = ox + f * CW;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, HEAD - ((f + 1) % 5 === 0 ? 7 : 3));
      ctx.lineTo(x + 0.5, HEAD);
      ctx.stroke();
      if (f === 0 || (f + 1) % 5 === 0) ctx.fillText(String(f + 1), x + 1, 8);
    }
    // Past the end of the timeline.
    ctx.fillStyle = 'rgba(1,4,9,0.35)';
    ctx.fillRect(ox + totalNow * CW, HEAD, box.w, box.h);
    // Playhead.
    const px = ox + frame.value * CW;
    ctx.fillStyle = '#f85149';
    ctx.fillRect(px + CW / 2 - 0.5, HEAD, 1, box.h);
    ctx.fillStyle = 'rgba(248,81,73,0.85)';
    ctx.fillRect(px - 2, 1, CW + 4, HEAD - 2);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(String(frame.value + 1), px + CW / 2, 10);
    ctx.textAlign = 'left';
    if (onion.value) {
      const [b, af] = onionRange.value;
      ctx.fillStyle = 'rgba(88,166,255,0.25)';
      ctx.fillRect(ox + (frame.value - b) * CW, HEAD - 5, (b + af + 1) * CW, 4);
    }
  };

  const at = (e: { clientX: number; clientY: number }) => {
    const r = cv.current!.getBoundingClientRect();
    const x = e.clientX - r.left + scroll.x, y = e.clientY - r.top;
    return { frame: Math.max(0, Math.floor(x / CW)), row: y < HEAD ? -1 : Math.floor((y - HEAD + scroll.y) / RH), y };
  };

  const onDown = (e: PointerEvent) => {
    const t = currentTimeline();
    if (!t || e.button === 2) return;
    setMenu(null);
    stopPlaying();
    const h = at(e);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (h.row < 0) {
      press.current = { kind: 'scrub' };
      frame.value = h.frame;
      return;
    }
    const l = t.layers[h.row];
    if (!l) return;
    layerId.value = l.id;
    frame.value = h.frame;
    sel.value = [];
    const fs = frameSel.value;
    const k = keyAtFrame(l, h.frame);
    // A keyframe that is already the selection is dragged to another frame.
    if (k && k.at === h.frame && fs && fs.layers.length === 1 && fs.layers[0] === l.id && fs.from === h.frame && fs.to === h.frame + 1 && !e.shiftKey) {
      press.current = { kind: 'key', layer: l.id, from: h.frame, to: h.frame };
      return;
    }
    if (e.shiftKey && fs) {
      const rows = t.layers.map((x) => x.id);
      const r0 = Math.min(...fs.layers.map((id) => rows.indexOf(id)), h.row), r1 = Math.max(...fs.layers.map((id) => rows.indexOf(id)), h.row);
      frameSel.value = { layers: rows.slice(r0, r1 + 1), from: Math.min(fs.from, h.frame), to: Math.max(fs.to, h.frame + 1) };
      return;
    }
    frameSel.value = { layers: [l.id], from: h.frame, to: h.frame + 1 };
    press.current = { kind: 'select', layer: h.row, frame: h.frame };
  };

  const onMove = (e: PointerEvent) => {
    const pr = press.current;
    const t = currentTimeline();
    if (!pr || !t) return;
    const h = at(e);
    if (pr.kind === 'scrub') {
      frame.value = h.frame;
      return;
    }
    if (pr.kind === 'key') {
      pr.to = h.frame;
      schedule();
      return;
    }
    const r0 = Math.max(0, Math.min(pr.layer, h.row)), r1 = Math.min(t.layers.length - 1, Math.max(pr.layer, h.row));
    frameSel.value = { layers: t.layers.slice(r0, r1 + 1).map((x) => x.id), from: Math.min(pr.frame, h.frame), to: Math.max(pr.frame, h.frame) + 1 };
    frame.value = h.frame;
  };

  const onUp = () => {
    const pr = press.current;
    press.current = null;
    if (pr?.kind === 'key' && pr.to !== pr.from) {
      const { layer, from, to } = pr;
      change((_a, t) => {
        const l = t.layers.find((x) => x.id === layer);
        if (l) moveKeyframe(l, from, to);
      });
      frame.value = to;
      frameSel.value = { layers: [layer], from: to, to: to + 1 };
    }
    schedule();
  };

  const onDouble = (e: MouseEvent) => {
    const t = currentTimeline();
    const h = at(e);
    const l = t?.layers[h.row];
    const k = l ? keyAtFrame(l, h.frame) : null;
    // Double-click selects a whole span.
    if (l && k) frameSel.value = { layers: [l.id], from: k.at, to: k.at + k.duration };
  };

  const onMenu = (e: MouseEvent) => {
    e.preventDefault();
    const t = currentTimeline();
    const h = at(e);
    const l = t?.layers[h.row];
    if (!t || !l) return;
    layerId.value = l.id;
    const fs = frameSel.value;
    if (!fs || !fs.layers.includes(l.id) || h.frame < fs.from || h.frame >= fs.to) {
      frameSel.value = { layers: [l.id], from: h.frame, to: h.frame + 1 };
      frame.value = h.frame;
    }
    const k = keyAtFrame(l, h.frame);
    setMenu({
      x: e.clientX, y: e.clientY,
      items: [
        ['Create Classic Tween', () => tweenCmd('classic')],
        ['Create Shape Tween', () => tweenCmd('shape')],
        k?.tween ? ['Remove Tween', () => tweenCmd(null)] : null,
        null,
        ['Insert Frame', insertFramesCmd, 'F5'],
        ['Remove Frames', removeFramesCmd, 'Shift+F5'],
        null,
        ['Insert Keyframe', () => keyframeCmd(false), 'F6'],
        ['Insert Blank Keyframe', () => keyframeCmd(true), 'F7'],
        ['Clear Keyframe', clearKeyframeCmd, 'Shift+F6'],
        ['Convert to Keyframes', () => keyframeCmd(false)],
        ['Convert to Blank Keyframes', () => keyframeCmd(true)],
        null,
        ['Cut Frames', () => copyFramesCmd(true), 'Ctrl+Alt+X'],
        ['Copy Frames', () => copyFramesCmd(false), 'Ctrl+Alt+C'],
        hasFramesClip() ? ['Paste Frames', () => pasteFramesCmd(false), 'Ctrl+Alt+V'] : null,
        hasFramesClip() ? ['Paste and Overwrite Frames', () => pasteFramesCmd(true)] : null,
        ['Clear Frames', clearFramesCmd],
        ['Select All Frames', selectAllFrames, 'Ctrl+Alt+A'],
        null,
        ['Reverse Frames', reverseCmd],
        null,
        ['Actions', p.onActions, 'F9'],
      ],
    });
  };

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    setScroll({ x: el.scrollLeft, y: el.scrollTop });
    if (names.current) names.current.scrollTop = el.scrollTop;
  };

  if (!a || !tl) return null;
  const sum = { frames: total, seconds: (frame.value + 1) / Math.max(1, a.fps) };
  return (
    <div class="an-timeline">
      <div class="an-tl-body">
        <div class="an-layers">
          <div class="an-layers-head">
            <span class="grow">Layers</span>
            <button class="icon ghost" title="Show or hide all layers" onClick={() => toggleAll(tl, 'visible')}>👁</button>
            <button class="icon ghost" title="Lock or unlock all layers" onClick={() => toggleAll(tl, 'locked')}>🔒</button>
            <button class="icon ghost" title="Outlines on all layers" onClick={() => toggleAll(tl, 'outline')}>□</button>
          </div>
          <div class="an-layer-rows" ref={names}>
            {tl.layers.map((l) => (
              <LayerRow key={l.id} l={l} tl={tl} renaming={renaming === l.id} setRenaming={setRenaming} dragging={dragLayer} setDragging={setDragLayer} onMenu={(e) => layerMenu(e, l, setMenu)} />
            ))}
            <div style={{ height: '40px' }} />
          </div>
        </div>
        <div class="an-frames" ref={scroller} onScroll={onScroll}>
          <div style={{ width: `${span * CW}px`, height: `${HEAD + layers.length * RH + 40}px` }}>
            <canvas
              ref={cv}
              class="an-frames-canvas"
              style={{ width: `${box.w}px`, height: `${box.h}px` }}
              onPointerDown={onDown as any}
              onPointerMove={onMove as any}
              onPointerUp={onUp}
              onDblClick={onDouble as any}
              onContextMenu={onMenu as any}
            />
          </div>
        </div>
      </div>
      <div class="an-tl-foot">
        <button class="icon ghost" title="New layer" onClick={() => addLayerCmd('normal')}>＋</button>
        <button class="icon ghost" title="Add a classic motion guide (the layer's tweens follow its path)" onClick={addMotionGuide}>⤳</button>
        <button class="icon ghost" title="New mask layer" onClick={() => addLayerCmd('mask')}>◑</button>
        <button class={`icon ${tl.layers.some((l) => l.kind === 'camera') ? 'active' : 'ghost'}`} title="Camera: add a camera layer (or select it) to pan, zoom and turn the view" disabled={!!levels.value.length} onClick={addCameraCmd}>🎥</button>
        <button class="icon ghost" title="Delete layer" disabled={tl.layers.length < 2} onClick={() => deleteLayerCmd()}>🗑</button>
        <span class="sep" />
        <button class="icon ghost" title="First frame (Home)" onClick={() => { stopPlaying(); frame.value = 0; }}>⏮</button>
        <button class="icon ghost" title="Previous frame (,)" onClick={() => { stopPlaying(); frame.value = Math.max(0, frame.value - 1); }}>◀</button>
        <button class={`icon ${playing.value ? 'active' : 'ghost'}`} title="Play or stop (Enter)" onClick={togglePlay}>{playing.value ? '■' : '▶'}</button>
        <button class="icon ghost" title="Next frame (.)" onClick={() => { stopPlaying(); frame.value = frame.value + 1; }}>▶|</button>
        <button class="icon ghost" title="Last frame (End)" onClick={() => { stopPlaying(); frame.value = Math.max(0, total - 1); }}>⏭</button>
        <button class={`icon ${loopPlay.value ? 'active' : 'ghost'}`} title="Loop playback" onClick={() => (loopPlay.value = !loopPlay.value)}>⟲</button>
        <button class={`icon ${onion.value ? 'active' : 'ghost'}`} title="Onion skin: see the frames around the playhead" onClick={() => (onion.value = !onion.value)}>◎</button>
        {onion.value && (
          <span class="small muted">
            <input class="an-mini" type="number" min={0} max={30} value={onionRange.value[0]} onChange={(e) => (onionRange.value = [Number((e.target as HTMLInputElement).value) || 0, onionRange.value[1]])} title="Frames before" />
            <input class="an-mini" type="number" min={0} max={30} value={onionRange.value[1]} onChange={(e) => (onionRange.value = [onionRange.value[0], Number((e.target as HTMLInputElement).value) || 0])} title="Frames after" />
          </span>
        )}
        <button class={`icon ${autoKey.value ? 'active' : 'ghost'}`} title="Auto keyframe: changing something between keyframes makes a keyframe there" onClick={() => (autoKey.value = !autoKey.value)}>◆</button>
        <span class="sep" />
        <span class="an-fnum" title="Current frame">
          <input type="number" min={1} value={frame.value + 1} onChange={(e) => (frame.value = Math.max(0, (Number((e.target as HTMLInputElement).value) || 1) - 1))} />
        </span>
        <span class="small muted">/ {sum.frames}</span>
        <span class="small muted" title="Frames per second" style={{ marginLeft: '8px' }}>
          <input class="an-mini" type="number" min={1} max={120} value={a.fps} onChange={(e) => change((an) => void (an.fps = Math.max(1, Math.min(120, Number((e.target as HTMLInputElement).value) || 24))))} /> fps
        </span>
        <span class="small muted" style={{ marginLeft: '8px' }} title="Time at the playhead">{sum.seconds.toFixed(2)} s</span>
      </div>
      {menu && <MenuView menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

function toggleAll(tl: AnimTimeline, key: 'visible' | 'locked' | 'outline') {
  const on = key === 'visible' ? tl.layers.every((l) => l.visible) : tl.layers.every((l) => !!l[key]);
  change((_a, t) => {
    for (const l of t.layers) (l as any)[key] = !on;
  });
}

function LayerRow(p: { l: AnimLayer; tl: AnimTimeline; renaming: boolean; setRenaming: (id: string) => void; dragging: string | null; setDragging: (id: string | null) => void; onMenu: (e: MouseEvent) => void }) {
  const l = p.l;
  const current = l.id === layerId.value;
  const icon = l.kind === 'camera' ? '🎥' : l.kind === 'guide' ? '⤳' : l.kind === 'mask' ? '◑' : l.kind === 'masked' ? '↳' : '▤';
  const hasCamera = p.tl.layers.some((x) => x.kind === 'camera');
  const guided = l.guide ? p.tl.layers.find((g) => g.id === l.guide)?.name : '';
  return (
    <div
      class={`an-layer ${current ? 'current' : ''} ${l.kind}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer?.setData('application/x-oex-layer', l.id);
        p.setDragging(l.id);
      }}
      onDragEnd={() => p.setDragging(null)}
      onDragOver={(e) => p.dragging && e.preventDefault()}
      onDrop={(e) => {
        const id = e.dataTransfer?.getData('application/x-oex-layer');
        if (!id || id === l.id) return;
        e.preventDefault();
        change((_a, t) => {
          const to = t.layers.findIndex((x) => x.id === l.id);
          const from = t.layers.findIndex((x) => x.id === id);
          if (to < 0 || from < 0) return;
          const [moved] = t.layers.splice(from, 1);
          t.layers.splice(to, 0, moved);
          // Dropped right under a mask (or a masked layer): masked too.
          const above = t.layers[to - 1];
          if (moved.kind === 'normal' && above && (above.kind === 'mask' || above.kind === 'masked')) moved.kind = 'masked';
        });
        p.setDragging(null);
      }}
      onClick={() => {
        // Clicking a layer selects all its frames, as in the timeline's usual way.
        layerId.value = l.id;
        frameSel.value = { layers: [l.id], from: 0, to: Math.max(1, layerEnd(l)) };
      }}
      onContextMenu={p.onMenu as any}
    >
      <span class="an-layer-icon" title={l.kind === 'camera' ? 'Camera: its keyframes pan, zoom and turn the view' : l.kind === 'guide' ? 'Guide layer (not shown when playing)' : l.kind === 'mask' ? 'Mask layer' : l.kind === 'masked' ? 'Masked by the layer above' : 'Layer'}>{icon}</span>
      {p.renaming ? (
        <input
          class="an-layer-name"
          autoFocus
          value={l.name}
          onBlur={(e) => {
            const v = (e.target as HTMLInputElement).value.trim();
            if (v && v !== l.name) changeLayer(l.id, (x) => void (x.name = v));
            p.setRenaming('');
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur();
          }}
        />
      ) : (
        <span class="an-layer-name" onDblClick={() => p.setRenaming(l.id)} title={guided ? `Follows the guide "${guided}"` : 'Double-click to rename'}>
          {l.name}
          {guided ? <span class="muted"> ⤳</span> : null}
        </span>
      )}
      {hasCamera && l.kind !== 'camera' && (
        <button class={`icon ${l.attached ? 'active' : 'ghost'}`} title={l.attached ? 'Attached to the camera: stays put while the camera moves (click to let go)' : 'Attach to the camera (titles and HUDs stay put while the camera moves)'} onClick={(e) => { e.stopPropagation(); changeLayer(l.id, (x) => { if (x.attached) delete x.attached; else x.attached = true; }); }}>{l.attached ? '⚓' : '⚲'}</button>
      )}
      <button class="icon ghost" title={l.visible ? 'Hide' : 'Show'} onClick={(e) => { e.stopPropagation(); changeLayer(l.id, (x) => void (x.visible = !x.visible)); }}>{l.visible ? '•' : '✕'}</button>
      <button class="icon ghost" title={l.locked ? 'Unlock' : 'Lock'} onClick={(e) => { e.stopPropagation(); changeLayer(l.id, (x) => void (x.locked = !x.locked)); }}>{l.locked ? '🔒' : '·'}</button>
      <button class="an-outline" title="Show as outlines" style={{ borderColor: l.color ?? '#4493f8', background: l.outline ? 'transparent' : l.color ?? '#4493f8' }} onClick={(e) => { e.stopPropagation(); changeLayer(l.id, (x) => void (x.outline = !x.outline)); }} />
    </div>
  );
}

function layerMenu(e: MouseEvent, l: AnimLayer, setMenu: (m: Menu | null) => void) {
  e.preventDefault();
  layerId.value = l.id;
  const tl = currentTimeline();
  const guides = tl?.layers.filter((g) => g.kind === 'guide') ?? [];
  if (l.kind === 'camera') {
    // The camera layer is only the camera.
    setMenu({
      x: e.clientX, y: e.clientY,
      items: [
        ['Remove Camera', () => deleteLayerCmd([l.id])],
        [l.locked ? 'Unlock Camera' : 'Lock Camera', () => changeLayer(l.id, (x) => void (x.locked = !x.locked))],
        [l.visible ? 'Turn Camera Off (keep its keys)' : 'Turn Camera On', () => changeLayer(l.id, (x) => void (x.visible = !x.visible))],
      ],
    });
    return;
  }
  setMenu({
    x: e.clientX, y: e.clientY,
    items: [
      ['Insert Layer', () => addLayerCmd('normal')],
      ['Delete Layer', () => deleteLayerCmd([l.id])],
      ['Duplicate Layer', () => change((_a, t) => void dupe(t, l.id))],
      null,
      [l.kind === 'guide' ? '✓ Guide' : 'Guide', () => changeLayer(l.id, (x) => void (x.kind = x.kind === 'guide' ? 'normal' : 'guide'))],
      ['Add Classic Motion Guide', addMotionGuide],
      ...guides.filter((g) => g.id !== l.id).map((g) => [`${l.guide === g.id ? '✓ ' : ''}Follow guide "${g.name}"`, () => changeLayer(l.id, (x) => void (x.guide = x.guide === g.id ? undefined : g.id))] as [string, () => void]),
      [l.kind === 'mask' ? '✓ Mask' : 'Mask', () => change((_a, t) => {
        const i = t.layers.findIndex((x) => x.id === l.id);
        const me = t.layers[i];
        if (me.kind === 'mask') {
          me.kind = 'normal';
          for (let j = i + 1; j < t.layers.length && t.layers[j].kind === 'masked'; j++) t.layers[j].kind = 'normal';
        } else {
          me.kind = 'mask';
          me.locked = true;
          const below = t.layers[i + 1];
          if (below && below.kind === 'normal') {
            below.kind = 'masked';
            below.locked = true;
          }
        }
      })],
      null,
      ['Rename…', async () => {
        const v = await promptBox('Layer name', l.name);
        if (v?.trim()) changeLayer(l.id, (x) => void (x.name = v.trim()));
      }],
      ['Outline colour…', async () => {
        const v = await promptBox('Outline colour (#rrggbb)', l.color ?? '#4493f8');
        if (v && /^#[0-9a-f]{6}$/i.test(v.trim())) changeLayer(l.id, (x) => void (x.color = v.trim()));
      }],
    ],
  });
}

function dupe(t: AnimTimeline, id: string) {
  const c = duplicateLayer(t, id);
  if (c) layerId.value = c.id;
}

export function MenuView(p: { menu: Menu; onClose: () => void }) {
  useEffect(() => {
    const close = () => p.onClose();
    const t = setTimeout(() => window.addEventListener('pointerdown', close, { once: true }), 0);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && p.onClose();
    window.addEventListener('keydown', key);
    return () => {
      clearTimeout(t);
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', key);
    };
  }, []);
  const top = Math.min(p.menu.y, window.innerHeight - 24 * p.menu.items.length - 20);
  return (
    <div class="an-menu" style={{ left: `${p.menu.x}px`, top: `${Math.max(8, top)}px` }} onPointerDown={(e) => e.stopPropagation()}>
      {p.menu.items.map((it, i) =>
        it ? (
          <button
            key={i}
            onClick={() => {
              p.onClose();
              it[1]();
            }}
          >
            <span>{it[0]}</span>
            {it[2] && <span class="muted small">{it[2]}</span>}
          </button>
        ) : (
          <hr key={i} />
        ),
      )}
    </div>
  );
}
