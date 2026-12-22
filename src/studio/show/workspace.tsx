// Show: WATCHOUT-style multi-display show production. A stage (a screen and the displays that show its parts), media
// (files and live or generated layers) dragged onto it or onto timeline layers, media cues with fades and tweens,
// control cues (pause, jump, start or stop other timelines, actions), auxiliary timelines with their own triggers.
// Studio previews the timeline on the stage; Online plays it on the real outputs (through Try it), live while edited.

import { useEffect, useState } from 'preact/hooks';
import type { Asset, LayerType } from '../../shared/model';
import { LAYER } from '../../shared/defs';
import { assetUrl } from '../../shared/api';
import { Empty, Select, toast } from '../../ui/kit';
import { importDialog } from '../media-import';
import { doc, update, live } from '../state';
import {
  current, timelines, tlId, playhead, playOrigin, online, selCues, selKey, inspect, pxPerSec, snap, keyMode, expanded, displaysMode, muted,
  isPlaying, play, pause, stop, seek, goOnline, onlinePos, newShowTimeline, ensureLayers, changeTl, addCue, addControl, timecode, parseTime,
  DRAG_TYPE, type MediaItem, findCue, stageOf,
} from './state';
import '../../styles/show.css';
import { Stage } from './stage';
import { ShowTimeline, deleteCues, duplicateCues, splitCue } from './timeline';
import { ShowInspector } from './inspector';

const LIVE_TYPES: LayerType[] = ['text', 'shape', 'camera', 'stream', 'mixer', 'nodes', 'sketch', 'model', 'animation', 'particles', 'fractal', 'globe', 'solar', 'sky', 'dome', 'tour', 'hologram', 'motion', 'clock', 'qr', 'web', 'swf'];

export function ShowWorkspace() {
  const d = doc.value!;
  const tl = current.value;
  const [tlHeight, setTlHeight] = useState(300);
  const [editTime, setEditTime] = useState<string | null>(null);
  const showTls = timelines.value;

  // The playhead runs with the preview (or follows the real session online), and pause cues stop it.
  useEffect(() => {
    let raf = 0;
    let last = playhead.value;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const t = current.value;
      if (!t) return;
      if (online.value) {
        const p = onlinePos();
        if (p.playing || Math.abs(p.pos - playhead.value) > 1e-3) playhead.value = p.pos;
        return;
      }
      if (playOrigin.value === null) {
        last = playhead.value;
        return;
      }
      let pos = (live.clock.now() - playOrigin.value) / 1000;
      // Control cues of this timeline act in the preview: pause, jump; others are noted.
      for (const c of [...t.cues].sort((a, b) => a.at - b.at)) {
        if (c.at <= last || c.at > pos) continue;
        const a = c.actions[0] as any;
        if (a?.type === 'pause' && a.timeline === t.id) {
          playOrigin.value = null;
          pos = c.at;
          break;
        }
        if (a?.type === 'seek' && a.timeline === t.id) {
          pos = a.at ?? 0;
          playOrigin.value = live.clock.now() - pos * 1000;
          break;
        }
        if (a?.type === 'play' || a?.type === 'stop') toast(`${a.type === 'play' ? 'Starts' : 'Stops'} ${showTls.find((x) => x.id === a.timeline)?.name ?? 'a timeline'} (go Online to see it)`, 'info', 2500);
      }
      if (pos >= t.duration) {
        if (t.loop) {
          pos = pos % t.duration;
          playOrigin.value = live.clock.now() - pos * 1000;
        } else {
          pos = t.duration;
          playOrigin.value = null;
        }
      }
      playhead.value = pos;
      last = pos;
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Keys (not while typing).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el?.closest?.('input,textarea,select,[contenteditable]') || e.defaultPrevented) return;
      const t = current.value;
      if (!t) return;
      const frame = 1 / 30;
      if (e.key === ' ') { e.preventDefault(); isPlaying.value ? pause() : play(); }
      else if (e.key === 'Home') { e.preventDefault(); seek(0); }
      else if (e.key === 'End') { e.preventDefault(); seek(t.duration); }
      else if (e.key === 'ArrowLeft' && !e.altKey) { e.preventDefault(); seek(playhead.value - (e.shiftKey ? 1 : frame)); }
      else if (e.key === 'ArrowRight' && !e.altKey) { e.preventDefault(); seek(playhead.value + (e.shiftKey ? 1 : frame)); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selCues.value.length) { e.preventDefault(); deleteCues(selCues.value); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && selCues.value.length) { e.preventDefault(); duplicateCues(selCues.value); }
      else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 's' && selCues.value.length) { e.preventDefault(); for (const id of selCues.value) splitCue(id); }
      else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'p') { e.preventDefault(); addControl('pause', playhead.value); }
      else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'm') { e.preventDefault(); changeTl((x) => void x.markers.push({ at: Math.round(playhead.value * 100) / 100, name: `Marker ${x.markers.length + 1}` })); }
      else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'k') { e.preventDefault(); keyMode.value = !keyMode.value; }
      else if (e.key === 'Escape') { selCues.value = []; selKey.value = null; inspect.value = null; }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  if (!tl || !tl.layers) {
    return (
      <div class="sh-empty">
        <Empty>
          <p><b>Show</b>: put pictures, videos, sounds and live layers on a stage of displays and play them along timelines, in step on every computer.</p>
          <button class="primary" onClick={() => {
            if (tl && !tl.layers) changeTl((t) => ensureLayers(t));
            else {
              const n = newShowTimeline('Main show');
              update((x) => void x.timelines.unshift(n));
              tlId.value = n.id;
            }
          }}>{tl && !tl.layers ? `Make “${tl.name}” a show` : 'New show'}</button>
          {tl && !tl.layers && <button onClick={() => { const n = newShowTimeline('Main show'); update((x) => void x.timelines.unshift(n)); tlId.value = n.id; }}>New show timeline</button>}
        </Empty>
      </div>
    );
  }

  const options = [...showTls.filter((t) => !t.aux), ...showTls.filter((t) => t.aux)].map((t) => [t.id, `${t.name}${t.aux ? ' (aux)' : ''}${t.layers ? '' : ' (timeline)'}`] as [string, string]);
  const addTl = (aux: boolean) => {
    const n = newShowTimeline(aux ? `Aux ${showTls.filter((t) => t.aux).length + 1}` : `Show ${showTls.filter((t) => !t.aux).length + 1}`, aux);
    n.stage = stageOf(tl, d);
    update((x) => void x.timelines.push(n));
    tlId.value = n.id;
    playOrigin.value = null;
    playhead.value = 0;
    selCues.value = [];
    inspect.value = { kind: 'timeline', id: n.id };
  };
  const status = online.value ? (isPlaying.value ? 'online · playing' : 'online · paused') : isPlaying.value ? 'preview · playing' : 'preview';

  return (
    <div class="sh-ws" style={{ gridTemplateRows: `44px 1fr 6px ${tlHeight}px` }}>
      <div class="sh-top">
        <Select value={tl.id} onChange={(v) => { playOrigin.value = null; tlId.value = v; playhead.value = 0; selCues.value = []; inspect.value = null; }} options={options} />
        <button onClick={() => addTl(false)} title="A new main timeline">＋ Timeline</button>
        <button onClick={() => addTl(true)} title="An auxiliary timeline: started by a trigger or a control cue">＋ Aux</button>
        <button onClick={() => (inspect.value = { kind: 'timeline', id: tl.id })}>Timeline…</button>
        <span class="sh-sep" />
        <button title="To the start (Home)" onClick={() => seek(0)}>⏮</button>
        <button class={isPlaying.value ? 'blue' : 'primary'} title="Play / pause (Space)" onClick={() => (isPlaying.value ? pause() : play())}>{isPlaying.value ? '❚❚' : '▶'}</button>
        <button title="Stop: back to the start, nothing shown" onClick={stop}>■</button>
        {editTime === null ? (
          <span class="sh-time mono" title="Click to type a time" onClick={() => setEditTime(timecode(playhead.value))}>{timecode(playhead.value)}</span>
        ) : (
          <input class="sh-time mono" autoFocus value={editTime} onInput={(e) => setEditTime(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { const t = parseTime(editTime); if (t !== null) seek(t); setEditTime(null); } if (e.key === 'Escape') setEditTime(null); }} onBlur={() => setEditTime(null)} />
        )}
        <span class="mono small muted">/ {timecode(tl.duration)}</span>
        <span class={`pill${online.value ? ' green' : ''}`}>{status}</span>
        <span class="grow" />
        <button class={keyMode.value ? 'on' : ''} title="Changes on the stage make keys at the playhead (K)" onClick={() => (keyMode.value = !keyMode.value)}>◆ Keys</button>
        <button class={snap.value ? 'on' : ''} title="Snap cues to cues, markers and the playhead (hold Shift to move freely)" onClick={() => (snap.value = !snap.value)}>⌁ Snap</button>
        <button class={displaysMode.value ? 'on' : ''} title="Move and size the displays on the stage" onClick={() => (displaysMode.value = !displaysMode.value)}>▭ Displays</button>
        <button class={muted.value ? 'on' : ''} title="Mute the preview" onClick={() => (muted.value = !muted.value)}>{muted.value ? '🔇' : '🔈'}</button>
        <button class={`sh-online${online.value ? ' on' : ''}`} title="Play on the real outputs (Try it), live while you edit" onClick={() => void goOnline(!online.value)}>{online.value ? '● Online' : '○ Online'}</button>
      </div>
      <div class="sh-main">
        <MediaPanel />
        <Stage />
        <ShowInspector />
      </div>
      <div class="sh-split" onPointerDown={(e) => {
        const y0 = e.clientY, h0 = tlHeight;
        const mv = (ev: PointerEvent) => setTlHeight(Math.max(140, Math.min(window.innerHeight - 260, h0 - (ev.clientY - y0))));
        const upf = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', upf); };
        window.addEventListener('pointermove', mv);
        window.addEventListener('pointerup', upf);
      }} />
      <div class="sh-bottom">
        <div class="sh-tlbar">
          <button class="small" title="Add a pause cue at the playhead (P)" onClick={() => addControl('pause', playhead.value)}>＋ Pause cue</button>
          <button class="small" title="Add a control cue that starts another timeline" onClick={() => addControl('start', playhead.value)}>＋ Start timeline cue</button>
          <button class="small" title="Add a marker at the playhead (M)" onClick={() => changeTl((x) => void x.markers.push({ at: Math.round(playhead.value * 100) / 100, name: `Marker ${x.markers.length + 1}` }))}>＋ Marker</button>
          <button class="small" disabled={!selCues.value.length} title="Cut the selected cues at the playhead (S)" onClick={() => selCues.value.forEach((id) => splitCue(id))}>Split</button>
          <button class={`small${expanded.value ? ' on' : ''}`} title="Show the selected cue's tweens" onClick={() => (expanded.value = !expanded.value)}>◆ Tweens</button>
          <span class="grow" />
          <span class="small muted">drag media here · double-click control row: pause cue · Alt+drag: copy · Ctrl+wheel: zoom</span>
          <button class="small" onClick={() => (pxPerSec.value = Math.max(4, pxPerSec.value / 1.5))}>−</button>
          <button class="small" onClick={() => (pxPerSec.value = Math.min(1200, pxPerSec.value * 1.5))}>＋</button>
        </div>
        <ShowTimeline />
      </div>
    </div>
  );
}

function Thumb(p: { a: Asset }) {
  const url = assetUrl(p.a);
  if (p.a.kind === 'image') return <img class="sh-thumb" src={url} loading="lazy" />;
  if (p.a.kind === 'video' && p.a.codec !== 'hap') return <video class="sh-thumb" src={`${url}#t=0.5`} preload="metadata" muted />;
  return <span class="sh-thumb icon">{p.a.kind === 'audio' ? '♪' : p.a.kind === 'video' ? '▶' : '?'}</span>;
}

function MediaPanel() {
  const d = doc.value!;
  const [tab, setTab] = useState<'files' | 'live'>('files');
  const [q, setQ] = useState('');
  const files = Object.values(d.assets).filter((a) => (a.kind === 'video' || a.kind === 'image' || a.kind === 'audio') && (!q || a.name.toLowerCase().includes(q.toLowerCase()))).sort((a, b) => a.name.localeCompare(b.name));
  const drag = (item: MediaItem) => (e: DragEvent) => {
    e.dataTransfer!.setData(DRAG_TYPE, JSON.stringify(item));
    e.dataTransfer!.effectAllowed = 'copy';
  };
  const used = new Set<string>();
  for (const t of d.timelines) for (const l of t.layers ?? []) for (const c of l.cues) if (c.source.kind === 'asset') used.add(c.source.asset);
  return (
    <div class="sh-media">
      <div class="sh-tabs">
        <button class={tab === 'files' ? 'on' : ''} onClick={() => setTab('files')}>Media</button>
        <button class={tab === 'live' ? 'on' : ''} onClick={() => setTab('live')}>Live &amp; generated</button>
      </div>
      {tab === 'files' ? (
        <>
          <div class="row" style={{ padding: '6px' }}>
            <input type="search" placeholder="Find…" value={q} onInput={(e) => setQ(e.currentTarget.value)} style={{ flex: 1, minWidth: 0 }} />
            <button class="small" onClick={() => importDialog(false)}>＋ Add</button>
          </div>
          <div class="sh-list">
            {!files.length && <p class="small muted" style={{ padding: '8px' }}>Add videos, pictures and sounds, then drag them onto the stage or a timeline layer.</p>}
            {files.map((a) => (
              <div key={a.id} class="sh-item" draggable onDragStart={drag({ kind: 'asset', asset: a.id })} title={`${a.name}${a.width ? ` · ${a.width}×${a.height}` : ''}${a.duration ? ` · ${a.duration.toFixed(1)} s` : ''}\nDouble-click: add at the playhead`}
                onDblClick={() => addCue({ kind: 'asset', asset: a.id }, playhead.value, null)}>
                <Thumb a={a} />
                <span class="grow sh-iname">{a.name}</span>
                {used.has(a.id) && <span class="sh-used" title="On a timeline">●</span>}
              </div>
            ))}
          </div>
        </>
      ) : (
        <div class="sh-list">
          {LIVE_TYPES.filter((t) => LAYER[t]).map((t) => (
            <div key={t} class="sh-item" draggable onDragStart={drag({ kind: 'layer', type: t, props: t === 'shape' ? { fill: '#1f6feb' } : t === 'text' ? { text: 'Text', size: 96, align: 'center', valign: 'middle' } : undefined })}
              title={`${LAYER[t].help ?? ''}\nDouble-click: add at the playhead`} onDblClick={() => addCue({ kind: 'layer', type: t }, playhead.value, null)}>
              <span class="sh-thumb icon">{LAYER[t].icon}</span>
              <span class="grow sh-iname">{t === 'shape' ? 'Colour / shape' : LAYER[t].label}</span>
            </div>
          ))}
        </div>
      )}
      {(() => {
        const s = selCues.value.length === 1 && current.value ? findCue(current.value, selCues.value[0]) : null;
        return s ? <div class="sh-media-foot small muted">Selected: {s.cue.name} on {s.layer.name}</div> : null;
      })()}
    </div>
  );
}
