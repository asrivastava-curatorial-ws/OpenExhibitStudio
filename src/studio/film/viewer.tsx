// Viewers: the source (a media file or a timeline opened as a source) and the timeline, drawn by
// the workspace's engine under the page. Transport, timecode, marks and a jog strip below; pages
// draw their own tools over the picture (windows, transforms, safe areas).

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { FilmTimeline } from '../../shared/film';
import { exactFps, parseTcFrame, tcOf, timelineEnd } from '../../shared/film';
import {
  film, timeline, sourceTl, source, sourceHead, playhead, setPlayhead, playing, startPlay, stopPlay, focus, setView, rendererFor,
  scaleFor, showSubtitles, bypassGrades, bypassFx, previewScale, loopPlay, setSourceMarks, changeTl, scrubAt, asset,
} from './state';

export interface PictureRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where the picture sits in a box (letterboxed). */
export function pictureRect(tl: FilmTimeline, bw: number, bh: number): PictureRect {
  const k = Math.min(bw / tl.width, bh / tl.height);
  const w = tl.width * k, h = tl.height * k;
  return { x: (bw - w) / 2, y: (bh - h) / 2, w, h };
}

export function Viewer(p: {
  which: 'source' | 'timeline';
  title?: string;
  overlay?: (r: PictureRect, tl: FilmTimeline) => ComponentChildren;
  tools?: ComponentChildren;
  /** Grade preview of a clip (Colour page). */
  options?: () => Partial<import('../../engine/film/render').FilmRenderOptions>;
  noTransport?: boolean;
}) {
  const hole = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  const [editTc, setEditTc] = useState<string | null>(null);
  const tl = p.which === 'source' ? sourceTl() : timeline();
  const head = p.which === 'source' ? sourceHead.value : playhead.value;
  const key = `viewer:${p.which}`;
  const opts = useRef(p.options);
  opts.current = p.options;

  useEffect(() => {
    const el = hole.current;
    if (!el) return;
    setView(key, el, () => {
      const f = film();
      const t = p.which === 'source' ? sourceTl() : timeline();
      const r = rendererFor(key);
      if (!f || !t || !r) return null;
      const pl = playing.value;
      const mine = pl?.which === p.which;
      return r.render(f, t, p.which === 'source' ? sourceHead.value : playhead.value, {
        playing: mine, rate: mine ? pl!.rate : 0, scale: scaleFor(t, el), subtitles: p.which === 'timeline' && showSubtitles.value ? 'show' : 'none',
        noGrades: bypassGrades.value, noFx: bypassFx.value, ...opts.current?.(),
      });
    }, true);
    const ro = new ResizeObserver(() => setSize([el.clientWidth, el.clientHeight]));
    ro.observe(el);
    return () => {
      ro.disconnect();
      setView(key, null);
    };
  }, [p.which]);

  const fps = tl ? exactFps(tl.fps) : 25;
  const end = tl ? Math.max(1, timelineEnd(tl)) : 1;
  const seek = (f: number) => {
    const v = Math.max(0, Math.min(end, Math.round(f)));
    if (p.which === 'source') sourceHead.value = v;
    else setPlayhead(v);
  };
  const marks = p.which === 'source' ? source.value : tl ? { in: tl.in, out: tl.out } : null;
  const setMark = (which: 'in' | 'out' | 'clear') => {
    if (p.which === 'source') {
      const s = source.value;
      if (!s) return;
      if (which === 'clear') setSourceMarks(undefined, undefined);
      else setSourceMarks(which === 'in' ? head : s.in, which === 'out' ? head + 1 : s.out);
    } else {
      changeTl((t) => {
        if (which === 'clear') {
          t.in = undefined;
          t.out = undefined;
        } else if (which === 'in') t.in = head;
        else t.out = head + 1;
      }, 'marks');
    }
  };
  const isPlaying = playing.value?.which === p.which;
  const rect = tl ? pictureRect(tl, size[0], size[1]) : { x: 0, y: 0, w: 0, h: 0 };
  const name = p.title ?? (p.which === 'source' ? (source.value?.timeline || source.value?.multicam ? sourceTl()?.name : asset(source.value?.asset)?.name) ?? 'Source' : tl?.name ?? 'Timeline');

  return (
    <div class={`fm-viewer${focus.value === p.which ? ' focus' : ''}`} onPointerDown={() => (focus.value = p.which)}>
      <div class="fm-vhead">
        <span class="fm-vname" title={name}>{name}</span>
        <span class="grow" />
        {p.tools}
        <select class="small" value={previewScale.value} title="Viewer picture size" onChange={(e) => (previewScale.value = e.currentTarget.value as any)}>
          <option value="auto">Fit</option><option value="full">Full</option><option value="half">Half</option><option value="quarter">Quarter</option>
        </select>
      </div>
      <div class="fm-hole" ref={hole} onWheel={(e) => { e.preventDefault(); seek(head + (e.deltaY > 0 ? 1 : -1) * (e.shiftKey ? 10 : 1)); }}
        onDragStart={(e) => {
          if (p.which !== 'source' || !source.value) return e.preventDefault();
          e.dataTransfer!.setData('application/x-oex-film-source', JSON.stringify(source.value));
        }} draggable={p.which === 'source'}>
        {!tl && <div class="fm-vempty">{p.which === 'source' ? 'Double-click a clip in the media pool to see it here' : 'No timeline'}</div>}
        {tl && p.overlay && <div class="fm-overlay" style={{ left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` }}>{p.overlay({ x: 0, y: 0, w: rect.w, h: rect.h }, tl)}</div>}
      </div>
      {!p.noTransport && tl && (
        <>
          <Jog tl={tl} head={head} end={end} marks={marks} onSeek={(f) => { seek(f); scrubAt(p.which, f); }} />
          <div class="fm-transport">
            {editTc === null ? (
              <span class="fm-tc mono" title="Click to type a timecode (or +/- frames)" onClick={() => setEditTc(tcOf(tl, head))}>{tcOf(tl, head)}</span>
            ) : (
              <input class="fm-tc mono" autoFocus value={editTc} onInput={(e) => setEditTc(e.currentTarget.value)} onBlur={() => setEditTc(null)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') { const f = parseTcFrame(tl, editTc, head); if (f !== null) seek(f); setEditTc(null); }
                  if (e.key === 'Escape') setEditTc(null);
                }} />
            )}
            <span class="grow" />
            <button class="ghost small" title="Mark in (I)" onClick={() => setMark('in')}>⌈</button>
            <button class="ghost small" title="To the start (Home)" onClick={() => seek(p.which === 'source' ? source.value?.in ?? 0 : 0)}>⏮</button>
            <button class="ghost small" title="Back one frame (←)" onClick={() => seek(head - 1)}>◁</button>
            <button class="ghost small" title="Play backwards (J)" onClick={() => startPlay(p.which, -1)}>◀</button>
            <button class={isPlaying ? 'blue small' : 'primary small'} title="Play / stop (Space)" onClick={() => (isPlaying ? stopPlay() : startPlay(p.which, 1))}>{isPlaying ? '■' : '▶'}</button>
            <button class="ghost small" title="Forwards one frame (→)" onClick={() => seek(head + 1)}>▷</button>
            <button class="ghost small" title="To the end (End)" onClick={() => seek(p.which === 'source' ? (source.value?.out ?? end) - 1 : end)}>⏭</button>
            <button class={`ghost small${loopPlay.value ? ' on' : ''}`} title="Loop playback" onClick={() => (loopPlay.value = !loopPlay.value)}>⟲</button>
            <button class="ghost small" title="Mark out (O)" onClick={() => setMark('out')}>⌉</button>
            <span class="grow" />
            <span class="mono small muted" title="Marked length">
              {marks?.in !== undefined || marks?.out !== undefined ? tcOf(tl, Math.max(0, (marks?.out ?? end) - (marks?.in ?? 0)), false) : tcOf(tl, end, false)}
            </span>
            {p.which === 'timeline' && <button class={`ghost small${bypassGrades.value ? ' on' : ''}`} title="Show without grades" onClick={() => (bypassGrades.value = !bypassGrades.value)}>◐</button>}
            {p.which === 'timeline' && <button class={`ghost small${!showSubtitles.value ? '' : ' on'}`} title="Show subtitles" onClick={() => (showSubtitles.value = !showSubtitles.value)}>💬</button>}
          </div>
        </>
      )}
    </div>
  );
}

/** A strip under a viewer: the whole of it, the marks, the playhead; drag to scrub. */
function Jog(p: { tl: FilmTimeline; head: number; end: number; marks: { in?: number; out?: number } | null; onSeek: (f: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const at = (x: number) => {
    const r = ref.current!.getBoundingClientRect();
    return ((x - r.left) / r.width) * p.end;
  };
  const pct = (f: number) => `${(Math.max(0, Math.min(p.end, f)) / p.end) * 100}%`;
  const m = p.marks;
  return (
    <div class="fm-jog" ref={ref} onPointerDown={(e) => {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      p.onSeek(at(e.clientX));
      const mv = (ev: PointerEvent) => p.onSeek(at(ev.clientX));
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', mv);
      window.addEventListener('pointerup', up);
    }}>
      {(m?.in !== undefined || m?.out !== undefined) && <div class="fm-jog-range" style={{ left: pct(m?.in ?? 0), width: `calc(${pct(m?.out ?? p.end)} - ${pct(m?.in ?? 0)})` }} />}
      {p.tl.markers.map((mk) => <div key={mk.id} class="fm-jog-mark" style={{ left: pct(mk.f), background: mk.color }} title={mk.name} />)}
      <div class="fm-jog-head" style={{ left: pct(p.head) }} />
    </div>
  );
}
