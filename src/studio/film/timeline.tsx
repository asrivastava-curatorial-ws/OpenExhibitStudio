// The film timeline: subtitle tracks on top, video tracks (highest first), then audio tracks. Clips
// show picture strips and waveforms; transitions sit over cuts; fades and clip gain are dragged on
// the clips. Tools: select (move, trim one side), trim (ripple, roll at a cut, slip, slide), blade,
// dynamic trim (pick an edit point, then trim it with J, K and L). Drop media, sources, titles,
// transitions and effects onto it; snapping to cuts, marks, markers and the playhead.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { FilmClip, FilmTimeline, FilmTrack } from '../../shared/film';
import {
  MARKER_COLOURS, addTrack, clipEnd, clipsForMedia, clipsForMulticam, cutToAngle, defaultVideo, exactFps, gradeIsNeutral, insert, linkedTo, moveClips, moveInsert,
  overwrite, removeTrack, roll, slide, slip, sourceSpan, tcOf, timelineEnd, trackOf, tracksOf, transitionSpan, trim, withLinked,
} from '../../shared/film';
import { newId } from '../../shared/model';
import { promptBox, toast } from '../../ui/kit';
import { ContextMenu, type Menu, type MenuItem } from '../mixer/grid';
import { importFiles } from '../media-import';
import { doc } from '../state';
import {
  asset, changeTl, destAudio, destVideo, film, linkedSel, openSource, openTimeline, playhead, scale, sel, selEdge, selMarker, setPlayhead,
  snapping, sound, sourceTl, timeline, tool, trackHeight, scrubAt, focus, stopPlay,
} from './state';
import {
  addTransition, bladeAt, copySelected, decomposeSelected, deleteSelected, freezeFrame, mediaLength, newCompound, paste, removeTransitions,
  reverseClips, selectedIds, setClipSpeed, toggleDisabled, toggleLink,
} from './edits';
import { FX_DRAG, applyLibraryDrop } from './library';

const HEADER = 172;
const RULER = 26;
const EDGE = 6;

export const POOL_DRAG = 'application/x-oex-film-pool';
export const SOURCE_DRAG = 'application/x-oex-film-source';

/** Tracks in screen order: subtitles, video (highest first), audio. */
export function screenOrder(tl: FilmTimeline): FilmTrack[] {
  return [...tracksOf(tl, 'subtitle').reverse(), ...tracksOf(tl, 'video').reverse(), ...tracksOf(tl, 'audio')];
}

function trackH(t: FilmTrack, compact: boolean): number {
  if (compact) return t.kind === 'subtitle' ? 12 : 18;
  return t.height ?? trackHeight.value[t.kind];
}

/** Frames things snap to (cuts, marks, markers, the playhead). */
function snapPoints(tl: FilmTimeline, exclude: Set<string>): number[] {
  const s = new Set<number>([0, playhead.value]);
  if (tl.in !== undefined) s.add(tl.in);
  if (tl.out !== undefined) s.add(tl.out);
  for (const m of tl.markers) s.add(m.f);
  for (const c of tl.clips) {
    if (exclude.has(c.id)) continue;
    s.add(c.start);
    s.add(clipEnd(c));
  }
  return [...s].sort((a, b) => a - b);
}

function snapTo(points: number[], f: number, px: number): number | null {
  let best: number | null = null, d = px / scale.value;
  for (const p of points) {
    if (Math.abs(p - f) <= d) {
      d = Math.abs(p - f);
      best = p;
    }
  }
  return best;
}

type Drag =
  | { kind: 'move'; x: number; y: number; ids: string[]; orig: FilmTimeline; copy: boolean; insert: boolean; moved: boolean; track: number }
  | { kind: 'trim'; x: number; id: string; edge: 'start' | 'end'; ripple: boolean; orig: FilmTimeline }
  | { kind: 'roll'; x: number; left: string; right: string; orig: FilmTimeline }
  | { kind: 'slip' | 'slide'; x: number; id: string; orig: FilmTimeline }
  | { kind: 'fade'; x: number; id: string; edge: 'in' | 'out'; orig: number }
  | { kind: 'gain'; y: number; id: string; orig: number }
  | { kind: 'trans'; x: number; id: string; orig: number }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; add: boolean }
  | { kind: 'marker'; x: number; id: string; orig: number };

export function Timeline(p: { mode?: 'full' | 'overview' | 'detail'; kinds?: FilmTrack['kind'][] }) {
  const mode = p.mode ?? 'full';
  const compact = mode === 'overview';
  const tl = timeline();
  const scroll = useRef<HTMLDivElement>(null);
  const lanes = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [width, setWidth] = useState(800);
  const [hoverDrop, setHoverDrop] = useState<{ track: string; f: number } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;

  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The detail timeline (Cut page) keeps the playhead in view.
  useEffect(() => {
    if (mode !== 'detail' || !scroll.current) return;
    const el = scroll.current;
    const x = playhead.value * scale.value;
    const view = el.clientWidth - HEADER;
    if (x < el.scrollLeft || x > el.scrollLeft + view - 40) el.scrollLeft = Math.max(0, x - view / 2);
  }, [playhead.value, mode]);

  if (!tl) return <div class="fm-tl empty">No timeline</div>;
  const end = timelineEnd(tl);
  const pxf = compact ? Math.max(0.01, (width - 8) / Math.max(1, end + exactFps(tl.fps) * 2)) : scale.value;
  const total = Math.max(width, (end + exactFps(tl.fps) * 30) * pxf + HEADER);
  const tracks = screenOrder(tl).filter((t) => !p.kinds || p.kinds.includes(t.kind));
  const tops = new Map<string, number>();
  let y = 0;
  for (const t of tracks) {
    tops.set(t.id, y);
    y += trackH(t, compact);
  }
  const lanesH = y;
  const headerW = compact ? 0 : HEADER;

  const frameAt = (clientX: number) => {
    const r = lanes.current!.getBoundingClientRect();
    return Math.max(0, (clientX - r.left) / pxf);
  };
  const trackAt = (clientY: number): FilmTrack | undefined => {
    const r = lanes.current!.getBoundingClientRect();
    const yy = clientY - r.top;
    return tracks.find((t) => yy >= tops.get(t.id)! && yy < tops.get(t.id)! + trackH(t, compact));
  };

  // ---------------------------------------------------------- pointer work on clips and lanes

  const begin = (e: PointerEvent, d: Drag) => {
    e.preventDefault();
    e.stopPropagation();
    setDrag(d);
    const points = snapPoints(tl, new Set(d.kind === 'move' ? d.ids : 'id' in d ? [d.id] : []));
    const mv = (ev: PointerEvent) => onMove(ev, points);
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      onUp(ev);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };

  const restore = (t: FilmTimeline, orig: FilmTimeline) => {
    t.clips = structuredClone(orig.clips);
    t.tracks = structuredClone(orig.tracks);
    t.markers = structuredClone(orig.markers);
  };

  const onMove = (ev: PointerEvent, points: number[]) => {
    const d = dragRef.current;
    if (!d) return;
    const df = Math.round((ev.clientX - ('x' in d ? d.x : 0)) / pxf);
    const snapOn = snapping.value !== ev.shiftKey;
    if (d.kind === 'move') {
      if (!d.moved && Math.abs(ev.clientX - d.x) < 3 && Math.abs(ev.clientY - d.y) < 3) return;
      const t0 = d.orig;
      const moving = t0.clips.filter((c) => d.ids.includes(c.id));
      let delta = df;
      if (snapOn && moving.length) {
        const first = Math.min(...moving.map((c) => c.start)), last = Math.max(...moving.map(clipEnd));
        const a = snapTo(points, first + delta, 8), b = snapTo(points, last + delta, 8);
        if (a !== null && (b === null || Math.abs(a - first - delta) <= Math.abs(b - last - delta))) delta = a - first;
        else if (b !== null) delta = b - last;
      }
      // Track steps: rows moved within the same kind.
      const startTrack = tracks.findIndex((t) => t.id === moving[0]?.track);
      const over = trackAt(ev.clientY);
      const overIdx = over ? tracks.indexOf(over) : startTrack;
      const kindTracks = (k: string) => tracks.filter((t) => t.kind === k);
      const fromKind = moving[0] ? trackOf(t0, moving[0].track)?.kind : undefined;
      let steps = 0;
      if (over && fromKind && over.kind === fromKind) {
        const list = kindTracks(fromKind);
        // Screen order is reversed for video (V1 at the bottom).
        const sign = fromKind === 'audio' ? 1 : -1;
        steps = (list.indexOf(over) - list.findIndex((t) => t.id === moving[0].track)) * sign;
      }
      void overIdx;
      changeTl((t) => {
        restore(t, t0);
        if (d.copy) {
          const k = new Map<string, string>();
          const copies = t.clips.filter((c) => d.ids.includes(c.id)).map((c) => {
            const n = structuredClone(c);
            n.id = newId('C');
            if (c.link) n.link = k.get(c.link) ?? (k.set(c.link, newId('K')), k.get(c.link)!);
            return n;
          });
          const ordered = tracksOf(t, 'video').concat(tracksOf(t, 'audio'));
          for (const c of copies) {
            c.start = Math.max(0, c.start + delta);
            const list = ordered.filter((x) => x.kind === trackOf(t, c.track)?.kind);
            const i = list.findIndex((x) => x.id === c.track) + steps;
            if (list[i]) c.track = list[i].id;
          }
          overwrite(t, copies);
        } else if (d.insert) moveInsert(t, d.ids, Math.max(0, Math.min(...moving.map((c) => c.start)) + delta), steps);
        else moveClips(t, d.ids, delta, steps);
      }, `drag-${d.ids[0]}`);
      setDrag({ ...d, moved: true });
    } else if (d.kind === 'trim') {
      const c0 = d.orig.clips.find((c) => c.id === d.id)!;
      let delta = df;
      const edgeF = d.edge === 'start' ? c0.start : clipEnd(c0);
      if (snapOn) {
        const s = snapTo(points, edgeF + delta, 8);
        if (s !== null) delta = s - edgeF;
      }
      changeTl((t) => {
        restore(t, d.orig);
        const ids = linkedSel.value ? withLinked(t, [d.id]) : [d.id];
        for (const id of ids) {
          const c = t.clips.find((x) => x.id === id);
          if (c) trim(t, id, d.edge, delta, d.ripple ? 'ripple' : 'normal', mediaLength(t, c));
        }
      }, `trim-${d.id}`);
      const c = timeline()?.clips.find((x) => x.id === d.id);
      if (c) scrubAt('timeline', d.edge === 'start' ? c.start : clipEnd(c) - 1);
    } else if (d.kind === 'roll') {
      changeTl((t) => {
        restore(t, d.orig);
        const l = t.clips.find((x) => x.id === d.left), r = t.clips.find((x) => x.id === d.right);
        if (l && r) roll(t, d.left, d.right, df, mediaLength(t, l), mediaLength(t, r));
      }, `roll-${d.left}`);
    } else if (d.kind === 'slip') {
      changeTl((t) => {
        restore(t, d.orig);
        const c = t.clips.find((x) => x.id === d.id);
        if (!c) return;
        for (const id of linkedSel.value ? withLinked(t, [d.id]) : [d.id]) slip(t, id, -df, mediaLength(t, c));
      }, `slip-${d.id}`);
    } else if (d.kind === 'slide') {
      changeTl((t) => {
        restore(t, d.orig);
        slide(t, d.id, df);
      }, `slide-${d.id}`);
    } else if (d.kind === 'fade') {
      changeTl((t) => {
        const c = t.clips.find((x) => x.id === d.id);
        if (!c) return;
        const v = Math.max(0, Math.min(c.length, d.orig + (d.edge === 'in' ? df : -df)));
        if (d.edge === 'in') c.fadeIn = v || undefined;
        else c.fadeOut = v || undefined;
      }, `fade-${d.id}`);
    } else if (d.kind === 'gain') {
      const dy = ev.clientY - d.y;
      changeTl((t) => {
        const c = t.clips.find((x) => x.id === d.id);
        if (!c) return;
        c.audio ??= { gain: 0, pan: 0 };
        c.audio.gain = Math.round(Math.max(-60, Math.min(24, d.orig - dy * 0.25)) * 10) / 10;
      }, `gain-${d.id}`);
    } else if (d.kind === 'trans') {
      changeTl((t) => {
        const c = t.clips.find((x) => x.id === d.id);
        if (c?.trans) c.trans.frames = Math.max(1, d.orig + df * 2);
      }, `trans-${d.id}`);
    } else if (d.kind === 'box') {
      setDrag({ ...d, x1: ev.clientX, y1: ev.clientY });
    } else if (d.kind === 'marker') {
      changeTl((t) => {
        const m = t.markers.find((x) => x.id === d.id);
        if (!m) return;
        let f = Math.max(0, d.orig + df);
        if (snapOn) f = snapTo(points.filter((x) => x !== d.orig), f, 8) ?? f;
        m.f = f;
      }, `marker-${d.id}`);
    }
  };

  const onUp = (ev: PointerEvent) => {
    const d = dragRef.current;
    setDrag(null);
    if (d?.kind === 'box') {
      const r = lanes.current!.getBoundingClientRect();
      const x0 = Math.min(d.x0, d.x1) - r.left, x1 = Math.max(d.x0, d.x1) - r.left;
      const y0 = Math.min(d.y0, d.y1) - r.top, y1 = Math.max(d.y0, d.y1) - r.top;
      const hit = tl.clips.filter((c) => {
        const ty = tops.get(c.track);
        if (ty === undefined) return false;
        const t = trackOf(tl, c.track)!;
        return c.start * pxf < x1 && clipEnd(c) * pxf > x0 && ty < y1 && ty + trackH(t, compact) > y0;
      }).map((c) => c.id);
      sel.value = d.add ? [...new Set([...sel.value, ...hit])] : hit;
    }
    void ev;
  };

  const clipDown = (e: PointerEvent, c: FilmClip) => {
    if (e.button !== 0) return;
    focus.value = 'timeline';
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    const lx = e.clientX - r.left, ly = e.clientY - r.top;
    const f = Math.round(frameAt(e.clientX));
    const t = trackOf(tl, c.track);
    if (t?.locked) return;
    const nearStart = lx <= EDGE, nearEnd = r.width - lx <= EDGE;
    const orig = structuredClone(tl);
    const tk = tool.value;
    if (compact) {
      sel.value = [c.id];
      setPlayhead(f);
      return;
    }
    if (tk === 'blade') {
      e.preventDefault();
      const at = snapping.value ? snapTo(snapPoints(tl, new Set([c.id])), f, 6) ?? f : f;
      bladeAt(c.id, Math.max(c.start + 1, Math.min(clipEnd(c) - 1, at)));
      return;
    }
    if (nearStart || nearEnd) {
      const edge = nearStart ? 'start' : 'end';
      const neighbour = tl.clips.find((x) => x.track === c.track && (edge === 'start' ? clipEnd(x) === c.start : x.start === clipEnd(c)));
      if (tk === 'dynamic' || (tk === 'trim' && e.altKey)) {
        selEdge.value = neighbour && tk === 'dynamic' && e.altKey ? { clip: c.id, edge, roll: neighbour.id } : { clip: c.id, edge };
        sel.value = [];
        return;
      }
      if (tk === 'trim' && neighbour && Math.min(lx, r.width - lx) <= 2) {
        const left = edge === 'start' ? neighbour.id : c.id, right = edge === 'start' ? c.id : neighbour.id;
        selEdge.value = { clip: c.id, edge, roll: neighbour.id };
        return begin(e, { kind: 'roll', x: e.clientX, left, right, orig });
      }
      selEdge.value = { clip: c.id, edge };
      return begin(e, { kind: 'trim', x: e.clientX, id: c.id, edge, ripple: tk === 'trim', orig });
    }
    selEdge.value = null;
    if (tk === 'trim') {
      sel.value = [c.id];
      return begin(e, { kind: ly < r.height * 0.3 ? 'slide' : 'slip', x: e.clientX, id: c.id, orig });
    }
    // Selection: Shift adds, Ctrl toggles; Alt picks the clip without its linked partner.
    const ids = e.altKey ? [c.id] : withLinked(tl, [c.id], linkedSel.value);
    if (e.ctrlKey || e.metaKey) sel.value = sel.value.includes(c.id) ? sel.value.filter((x) => !ids.includes(x)) : [...sel.value, ...ids];
    else if (e.shiftKey) sel.value = [...new Set([...sel.value, ...ids])];
    else if (!sel.value.includes(c.id)) sel.value = ids;
    const moving = withLinked(tl, sel.value, linkedSel.value && !e.altKey);
    begin(e, { kind: 'move', x: e.clientX, y: e.clientY, ids: moving, orig, copy: e.altKey && e.shiftKey, insert: (e.ctrlKey || e.metaKey) && e.shiftKey, moved: false, track: 0 });
  };

  const laneDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    focus.value = 'timeline';
    if (compact) {
      setPlayhead(Math.round(frameAt(e.clientX)));
      return;
    }
    if (!e.shiftKey && !e.ctrlKey) {
      sel.value = [];
      selEdge.value = null;
    }
    begin(e, { kind: 'box', x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY, add: e.shiftKey || e.ctrlKey });
  };

  const rulerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    stopPlay();
    focus.value = 'timeline';
    const set = (x: number) => {
      const f = Math.round(frameAt(x));
      const s = snapping.value ? snapTo(snapPoints(tl, new Set()), f, 6) : null;
      setPlayhead(s ?? f);
      scrubAt('timeline', s ?? f);
    };
    set(e.clientX);
    const mv = (ev: PointerEvent) => set(ev.clientX);
    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };

  const onWheel = (e: WheelEvent) => {
    if (compact) return;
    if (e.ctrlKey || e.altKey || e.metaKey) {
      e.preventDefault();
      const el = scroll.current!;
      const f = frameAt(e.clientX);
      const next = Math.max(0.02, Math.min(60, scale.value * (e.deltaY < 0 ? 1.25 : 0.8)));
      scale.value = next;
      requestAnimationFrame(() => {
        const r = lanes.current!.getBoundingClientRect();
        el.scrollLeft += f * next - (e.clientX - r.left);
      });
    }
  };

  // ---------------------------------------------------------- dropping media, sources and effects

  const onDragOver = (e: DragEvent) => {
    const types = [...(e.dataTransfer?.types ?? [])];
    if (!types.some((x) => x === POOL_DRAG || x === SOURCE_DRAG || x === FX_DRAG || x === 'Files')) return;
    e.preventDefault();
    const t = trackAt(e.clientY);
    setHoverDrop(t ? { track: t.id, f: Math.round(frameAt(e.clientX)) } : null);
  };

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setHoverDrop(null);
    const t = trackAt(e.clientY);
    let f = Math.round(frameAt(e.clientX));
    if (snapping.value) f = snapTo(snapPoints(tl, new Set()), f, 10) ?? f;
    const dt = e.dataTransfer!;
    const ins = e.altKey;
    const fx = dt.getData(FX_DRAG);
    if (fx) {
      const over = t ? tl.clips.find((c) => c.track === t.id && c.start <= f && clipEnd(c) > f) : undefined;
      applyLibraryDrop(JSON.parse(fx), { track: t?.id, frame: f, clip: over?.id });
      return;
    }
    const place = (items: { asset: string; from?: number; to?: number; timeline?: string; multicam?: string }[]) => {
      changeTl((x) => {
        let at = f;
        const made: FilmClip[] = [];
        for (const it of items) {
          const vt = t?.kind === 'video' ? t.id : tracksOf(x, 'video').find((v) => v.id === destVideo.value)?.id ?? tracksOf(x, 'video')[0]?.id;
          const at2 = t?.kind === 'audio' ? t.id : tracksOf(x, 'audio').find((v) => v.id === destAudio.value)?.id ?? tracksOf(x, 'audio')[0]?.id;
          let clips: FilmClip[];
          const mc = it.multicam ? film()?.multicams.find((y) => y.id === it.multicam) : undefined;
          if (mc) {
            clips = clipsForMulticam(x, mc, at, vt, at2, it.from ?? 0, it.to);
          } else if (it.timeline) {
            const inner = film()?.timelines.find((y) => y.id === it.timeline);
            if (!inner || inner.id === x.id) continue;
            const len = Math.max(1, Math.round((timelineEnd(inner) / exactFps(inner.fps)) * exactFps(x.fps)));
            const k = newId('K');
            clips = [];
            if (vt) clips.push({ id: newId('C'), track: vt, start: at, length: len, in: 0, src: { kind: 'compound', timeline: inner.id }, name: inner.name, video: defaultVideo(), link: k });
            if (at2) clips.push({ id: newId('C'), track: at2, start: at, length: len, in: 0, src: { kind: 'compound', timeline: inner.id }, name: inner.name, audio: { gain: 0, pan: 0 }, link: k });
          } else {
            const a = doc.value?.assets[it.asset];
            if (!a) continue;
            clips = clipsForMedia(x, { id: a.id, kind: a.kind, name: a.name, duration: a.duration, audio: a.media ? !!a.media.audio : undefined }, at, vt, at2, it.from ?? 0, it.to);
          }
          if (ins) insert(x, clips);
          else overwrite(x, clips);
          made.push(...clips);
          at = Math.max(at, ...clips.map(clipEnd));
        }
        sel.value = made.map((c) => c.id);
      }, 'drop');
    };
    const pool = dt.getData(POOL_DRAG);
    if (pool) {
      const ids: string[] = JSON.parse(pool);
      const fl = film();
      const items = ids.map((id) => fl?.pool.find((x) => x.id === id)).filter((x) => !!x).map((pc) => ({ asset: pc!.asset ?? '', from: pc!.in, to: pc!.out, timeline: pc!.kind === 'timeline' ? pc!.timeline : undefined, multicam: pc!.kind === 'multicam' ? pc!.multicam : undefined }));
      return place(items);
    }
    const src = dt.getData(SOURCE_DRAG);
    if (src) {
      const s = JSON.parse(src);
      const st = s.timeline ? film()?.timelines.find((x) => x.id === s.timeline) : s.multicam ? sourceTl() : undefined;
      const a = asset(s.asset);
      const fps = st ? exactFps(st.fps) : a?.fps || a?.media?.video?.fps || film()?.settings.fps || 25;
      return place([{ asset: s.asset ?? '', timeline: s.timeline, multicam: s.multicam, from: s.in !== undefined ? s.in / fps : undefined, to: s.out !== undefined ? s.out / fps : undefined }]);
    }
    if (dt.files?.length) {
      const added = await importFiles([...dt.files]);
      import('./pool').then((m) => m.addToPool(added.map((a) => a.id)));
      place(added.map((a) => ({ asset: a.id })));
    }
  };

  // ---------------------------------------------------------- menus

  const clipMenu = (e: MouseEvent, c: FilmClip) => {
    e.preventDefault();
    if (!sel.value.includes(c.id)) sel.value = withLinked(tl, [c.id], linkedSel.value);
    const ids = selectedIds(tl);
    const items: MenuItem[] = [
      { label: 'Cut', run: () => copySelected(true) },
      { label: 'Copy', run: () => copySelected() },
      { label: 'Paste at the playhead', run: () => paste() },
      { label: 'Delete (leave the gap)', run: () => deleteSelected(false) },
      { label: 'Ripple delete', run: () => deleteSelected(true) },
      'sep',
      { label: c.on === false ? 'Enable clip' : 'Disable clip', run: toggleDisabled },
      { label: linkedTo(tl, c).length ? 'Unlink' : 'Link selected clips', run: toggleLink },
      { label: 'Add transition', run: () => addTransition() },
      { label: 'Remove transitions', run: () => removeTransitions(ids) },
      'sep',
      { label: 'Change clip speed…', run: async () => {
        const v = await promptBox('Clip speed (%)', String(Math.round((c.speed ?? 1) * 100)), 'Negative plays backwards; 0 holds a frame. The clip’s length changes and later clips ripple.');
        if (v !== null && Number.isFinite(Number(v))) setClipSpeed(ids, Number(v) / 100, true);
      } },
      { label: 'Reverse', run: () => reverseClips(ids) },
      { label: 'Freeze frame at the playhead', run: freezeFrame },
      'sep',
      { label: 'New compound clip', run: newCompound, disabled: !ids.length },
      { label: 'Decompose in place', run: decomposeSelected, disabled: c.src.kind !== 'compound' },
      { label: 'Open the compound clip’s timeline', run: () => c.src.kind === 'compound' && openTimeline(c.src.timeline), disabled: c.src.kind !== 'compound' },
      { label: 'Open in the source viewer', run: () => c.src.kind === 'media' && openSource({ asset: c.src.asset }), disabled: c.src.kind !== 'media' },
      { label: 'Rename…', run: async () => {
        const v = await promptBox('Clip name', c.name ?? '');
        if (v !== null) changeTl((t) => void (t.clips.find((x) => x.id === c.id)!.name = v));
      } },
      'sep',
      ...Object.entries(MARKER_COLOURS).slice(0, 8).map(([n, col]) => ({ label: `Clip colour: ${n}`, run: () => changeTl((t) => { for (const x of t.clips) if (ids.includes(x.id)) x.color = col; }) })),
    ];
    if (c.src.kind === 'multicam') {
      const m = film()?.multicams.find((x) => c.src.kind === 'multicam' && x.id === c.src.multicam);
      const kind = trackOf(tl, c.track)?.kind === 'audio' ? 'audio' : 'video';
      items.splice(11, 0, ...(m?.angles ?? []).map((a, i) => ({
        label: `${kind === 'audio' ? 'Sound from' : 'Switch to'} angle ${i + 1}: ${a.name}`,
        run: () => changeTl((t) => {
          const x = t.clips.find((y) => y.id === c.id);
          if (x?.src.kind !== 'multicam') return;
          if (kind === 'audio') x.src = { ...x.src, audioAngle: i };
          else x.src = { ...x.src, angle: i };
        }, 'angle'),
      })), ...(playhead.value > c.start && playhead.value < clipEnd(c) ? (m?.angles ?? []).map((a, i) => ({
        label: `Cut to angle ${i + 1} at the playhead${i < 9 ? ` (${i + 1})` : ''}`,
        run: () => changeTl((t) => void cutToAngle(t, playhead.value, i, 'both')),
      })) : []), 'sep' as const);
    }
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const trackMenu = (e: MouseEvent, t: FilmTrack) => {
    e.preventDefault();
    setMenu({
      x: e.clientX, y: e.clientY, items: [
        { label: 'Add a video track', run: () => changeTl((x) => void addTrack(x, 'video')) },
        { label: 'Add an audio track', run: () => changeTl((x) => void addTrack(x, 'audio')) },
        { label: 'Add a subtitle track', run: () => changeTl((x) => { const s = addTrack(x, 'subtitle'); s.lang = 'en'; }) },
        'sep',
        { label: 'Rename…', run: async () => { const v = await promptBox('Track name', t.name); if (v) changeTl((x) => void (x.tracks.find((y) => y.id === t.id)!.name = v)); } },
        { label: t.locked ? 'Unlock' : 'Lock', run: () => changeTl((x) => { const y = x.tracks.find((z) => z.id === t.id)!; y.locked = !y.locked; }) },
        { label: 'Taller', run: () => changeTl((x) => { const y = x.tracks.find((z) => z.id === t.id)!; y.height = Math.min(200, (y.height ?? trackHeight.value[y.kind]) + 16); }) },
        { label: 'Shorter', run: () => changeTl((x) => { const y = x.tracks.find((z) => z.id === t.id)!; y.height = Math.max(22, (y.height ?? trackHeight.value[y.kind]) - 16); }) },
        ...(t.kind === 'subtitle' ? [{ label: 'Language…', run: async () => { const v = await promptBox('Subtitle language (code, such as en, hi, kn)', t.lang ?? 'en'); if (v) changeTl((x) => void (x.tracks.find((y) => y.id === t.id)!.lang = v)); } }] : []),
        'sep',
        { label: 'Delete track', run: () => { if (tracksOf(tl, t.kind).length <= (t.kind === 'subtitle' ? 0 : 1) && t.kind !== 'subtitle') return toast('A timeline keeps at least one track of each kind', 'warn'); changeTl((x) => removeTrack(x, t.id)); } },
      ],
    });
  };

  // ---------------------------------------------------------- drawing

  const cls = ['fm-tl', compact ? 'compact' : '', `tool-${tool.value}`].join(' ');
  const ticks = rulerTicks(tl, pxf, total);
  return (
    <div class={cls}>
      <div class="fm-tl-scroll" ref={scroll} onWheel={onWheel}>
        <div class="fm-tl-inner" style={{ width: `${total}px` }}>
          {!compact && (
            <div class="fm-tl-ruler" style={{ height: `${RULER}px` }}>
              <div class="fm-tl-corner" style={{ width: `${headerW}px` }}>
                <span class="mono small">{tcOf(tl, playhead.value)}</span>
              </div>
              <div class="fm-tl-rlane" onPointerDown={rulerDown}>
                {ticks.map((t) => <div key={t.f} class={`fm-tick${t.major ? ' major' : ''}`} style={{ left: `${t.f * pxf}px` }}>{t.label && <span>{t.label}</span>}</div>)}
                {(tl.in !== undefined || tl.out !== undefined) && <div class="fm-tl-range" style={{ left: `${(tl.in ?? 0) * pxf}px`, width: `${((tl.out ?? end) - (tl.in ?? 0)) * pxf}px` }} />}
                {tl.markers.map((m) => (
                  <div key={m.id} class={`fm-tl-marker${selMarker.value === m.id ? ' on' : ''}`} style={{ left: `${m.f * pxf}px`, '--c': m.color } as any} title={`${m.name}${m.note ? `\n${m.note}` : ''}`}
                    onPointerDown={(e) => { e.stopPropagation(); selMarker.value = m.id; begin(e, { kind: 'marker', x: e.clientX, id: m.id, orig: m.f }); }}
                    onDblClick={async () => { const v = await promptBox('Marker', m.name, 'Name of the marker'); if (v !== null) changeTl((t) => void (t.markers.find((x) => x.id === m.id)!.name = v)); }}
                    onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, items: [
                      { label: 'Go to marker', run: () => setPlayhead(m.f) },
                      { label: 'Rename…', run: async () => { const v = await promptBox('Marker', m.name); if (v !== null) changeTl((t) => void (t.markers.find((x) => x.id === m.id)!.name = v)); } },
                      { label: 'Note…', run: async () => { const v = await promptBox('Marker note', m.note ?? ''); if (v !== null) changeTl((t) => void (t.markers.find((x) => x.id === m.id)!.note = v)); } },
                      ...Object.entries(MARKER_COLOURS).slice(0, 8).map(([n, col]) => ({ label: `Colour: ${n}`, run: () => changeTl((t) => void (t.markers.find((x) => x.id === m.id)!.color = col)) })),
                      'sep', { label: 'Delete marker', run: () => changeTl((t) => void (t.markers = t.markers.filter((x) => x.id !== m.id))) },
                    ] }); }} />
                ))}
              </div>
            </div>
          )}
          <div class="fm-tl-body">
            {!compact && (
              <div class="fm-tl-heads" style={{ width: `${headerW}px` }}>
                {tracks.map((t) => <TrackHead key={t.id} t={t} h={trackH(t, false)} tl={tl} onMenu={(e) => trackMenu(e, t)} />)}
              </div>
            )}
            <div class="fm-tl-lanes" ref={lanes} style={{ height: `${lanesH}px` }} onPointerDown={laneDown} onDragOver={onDragOver} onDragLeave={() => setHoverDrop(null)} onDrop={onDrop}>
              {tracks.map((t) => (
                <div key={t.id} class={`fm-lane ${t.kind}${t.locked ? ' locked' : ''}${t.on ? '' : ' off'}`} style={{ top: `${tops.get(t.id)}px`, height: `${trackH(t, compact)}px` }}>
                  {hoverDrop?.track === t.id && <div class="fm-drop" style={{ left: `${hoverDrop.f * pxf}px` }} />}
                </div>
              ))}
              {tl.clips.map((c) => {
                const t = trackOf(tl, c.track);
                const top = tops.get(c.track);
                if (!t || top === undefined) return null;
                return <ClipBox key={c.id} c={c} t={t} tl={tl} x={c.start * pxf} w={Math.max(1, c.length * pxf)} y={top} h={trackH(t, compact)} compact={compact} pxf={pxf}
                  onDown={(e) => clipDown(e, c)} onMenu={(e) => clipMenu(e, c)}
                  onFade={(e, edge) => begin(e, { kind: 'fade', x: e.clientX, id: c.id, edge, orig: (edge === 'in' ? c.fadeIn : c.fadeOut) ?? 0 })}
                  onGain={(e) => begin(e, { kind: 'gain', y: e.clientY, id: c.id, orig: c.audio?.gain ?? 0 })}
                  onTrans={(e) => { sel.value = [c.id]; begin(e, { kind: 'trans', x: e.clientX, id: c.id, orig: c.trans?.frames ?? 0 }); }} />;
              })}
              {drag?.kind === 'box' && lanes.current && (() => {
                const r = lanes.current.getBoundingClientRect();
                return <div class="fm-box" style={{ left: `${Math.min(drag.x0, drag.x1) - r.left}px`, top: `${Math.min(drag.y0, drag.y1) - r.top}px`, width: `${Math.abs(drag.x1 - drag.x0)}px`, height: `${Math.abs(drag.y1 - drag.y0)}px` }} />;
              })()}
              <Playhead pxf={pxf} h={lanesH} />
              {selEdge.value && (() => {
                const e = selEdge.value;
                const c = tl.clips.find((x) => x.id === e.clip);
                const top = c ? tops.get(c.track) : undefined;
                if (!c || top === undefined) return null;
                const x = (e.edge === 'start' ? c.start : clipEnd(c)) * pxf;
                return <div class={`fm-edge${e.roll ? ' roll' : ''}`} style={{ left: `${x - 3}px`, top: `${top}px`, height: `${trackH(trackOf(tl, c.track)!, compact)}px` }} />;
              })()}
            </div>
          </div>
        </div>
      </div>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
    </div>
  );
}

function Playhead(p: { pxf: number; h: number }) {
  return <div class="fm-playhead" style={{ left: `${playhead.value * p.pxf}px`, height: `${p.h}px` }} />;
}

function rulerTicks(tl: FilmTimeline, pxf: number, total: number): { f: number; label: string; major: boolean }[] {
  const fps = exactFps(tl.fps);
  // A label about every 90 px.
  const steps = [1, 2, 5, 10, fps, fps * 2, fps * 5, fps * 10, fps * 30, fps * 60, fps * 120, fps * 300, fps * 600, fps * 1800, fps * 3600];
  const step = steps.find((s) => s * pxf >= 90) ?? steps[steps.length - 1];
  const minor = step / 5;
  const out: { f: number; label: string; major: boolean }[] = [];
  const last = total / pxf;
  for (let f = 0, i = 0; f <= last && i < 4000; f += minor, i++) {
    const fr = Math.round(f);
    const major = i % 5 === 0;
    out.push({ f: fr, label: major ? tcOf(tl, fr) : '', major });
  }
  return out;
}

function TrackHead(p: { t: FilmTrack; h: number; tl: FilmTimeline; onMenu: (e: MouseEvent) => void }) {
  const t = p.t;
  const set = (fn: (x: FilmTrack) => void) => changeTl((tl) => { const x = tl.tracks.find((y) => y.id === t.id); if (x) fn(x); }, `track-${t.id}`);
  const isDest = t.kind === 'video' ? (destVideo.value || tracksOf(p.tl, 'video')[0]?.id) === t.id : t.kind === 'audio' ? (destAudio.value || tracksOf(p.tl, 'audio')[0]?.id) === t.id : false;
  return (
    <div class={`fm-head ${t.kind}`} style={{ height: `${p.h}px`, borderLeftColor: t.color ?? 'transparent' }} onContextMenu={p.onMenu}>
      {t.kind !== 'subtitle' && (
        <button class={`fm-dest${isDest ? ' on' : ''}`} title="Where edits from the source go" onClick={() => (t.kind === 'video' ? (destVideo.value = t.id) : (destAudio.value = t.id))}>{t.kind === 'video' ? 'V' : 'A'}</button>
      )}
      <span class="fm-tname" title={t.name} onDblClick={async () => { const v = await promptBox('Track name', t.name); if (v) set((x) => void (x.name = v)); }}>{t.name}{t.kind === 'subtitle' && t.lang ? ` · ${t.lang}` : ''}</span>
      <span class="grow" />
      <button class={`fm-tb${t.locked ? ' on' : ''}`} title="Lock" onClick={() => set((x) => void (x.locked = !x.locked))}>🔒</button>
      {t.kind === 'audio' ? (
        <>
          <button class={`fm-tb${t.strip?.arm ? ' rec' : ''}`} title="Ready to record" onClick={() => set((x) => { x.strip ??= { gain: 0, pan: 0 }; x.strip.arm = !x.strip.arm; })}>R</button>
          <button class={`fm-tb${t.strip?.solo ? ' solo' : ''}`} title="Solo" onClick={() => set((x) => { x.strip ??= { gain: 0, pan: 0 }; x.strip.solo = !x.strip.solo; })}>S</button>
          <button class={`fm-tb${t.strip?.mute || !t.on ? ' mute' : ''}`} title="Mute" onClick={() => set((x) => { x.strip ??= { gain: 0, pan: 0 }; x.strip.mute = !x.strip.mute; })}>M</button>
        </>
      ) : (
        <button class={`fm-tb${t.on ? '' : ' mute'}`} title={t.on ? 'Shown (click to hide)' : 'Hidden'} onClick={() => set((x) => void (x.on = !x.on))}>{t.on ? '👁' : '◌'}</button>
      )}
    </div>
  );
}

function ClipBox(p: {
  c: FilmClip; t: FilmTrack; tl: FilmTimeline; x: number; w: number; y: number; h: number; compact: boolean; pxf: number;
  onDown: (e: PointerEvent) => void; onMenu: (e: MouseEvent) => void; onFade: (e: PointerEvent, edge: 'in' | 'out') => void; onGain: (e: PointerEvent) => void; onTrans: (e: PointerEvent) => void;
}) {
  const { c, t, tl } = p;
  const on = sel.value.includes(c.id);
  const kind = c.src.kind === 'media' ? t.kind : c.src.kind;
  const name = c.name ?? (c.src.kind === 'title' ? 'Title' : c.src.kind === 'generator' ? c.src.gen : c.src.kind === 'adjustment' ? 'Adjustment clip' : c.src.kind === 'subtitle' ? (typeof c.src.text === 'string' ? c.src.text : Object.values(c.src.text)[0] ?? '') : c.src.kind);
  const speed = c.ramp?.length ? 'ramp' : (c.speed ?? 1) !== 1 ? `${Math.round((c.speed ?? 1) * 100)}%` : '';
  const cs = c.src;
  const mcAngle = cs.kind === 'multicam' ? film()?.multicams.find((m) => m.id === cs.multicam)?.angles[t.kind === 'audio' ? cs.audioAngle ?? cs.angle : cs.angle] : undefined;
  const a = cs.kind === 'media' ? asset(cs.asset) : mcAngle ? asset(mcAngle.asset) : undefined;
  const span = transitionSpan(tl, c);
  const fps = exactFps(tl.fps);
  return (
    <>
      <div class={`fm-clip ${kind}${on ? ' on' : ''}${c.on === false ? ' off' : ''}`} style={{ left: `${p.x}px`, top: `${p.y + 1}px`, width: `${p.w}px`, height: `${p.h - 2}px`, ...(c.color ? { '--clip': c.color } : {}) } as any}
        onPointerDown={p.onDown} onContextMenu={p.onMenu}
        onDblClick={() => {
          if (c.src.kind === 'compound') openTimeline(c.src.timeline);
          else if (c.src.kind === 'media') {
            openSource({ asset: c.src.asset });
            import('./state').then((m) => (m.sourceHead.value = Math.round(sourceSpan(tl, c)[0] * (a?.fps || a?.media?.video?.fps || fps))));
          } else if (c.src.kind === 'multicam') {
            openSource({ multicam: c.src.multicam });
            import('./state').then((m) => {
              const st = m.sourceTl();
              if (st) m.sourceHead.value = Math.round(sourceSpan(tl, c)[0] * exactFps(st.fps));
            });
          }
        }}
        title={`${name}\n${tcOf(tl, c.start)} – ${tcOf(tl, clipEnd(c))} (${tcOf(tl, c.length, false)})`}>
        {!p.compact && t.kind === 'video' && a && (a.kind === 'video' || a.kind === 'image') && p.h > 30 && <Strip c={c} tl={tl} w={p.w} h={p.h - 18} />}
        {!p.compact && t.kind === 'audio' && a && p.h > 24 && <Wave c={c} tl={tl} w={p.w} h={p.h - 16} />}
        <div class="fm-clip-label">
          {c.link && <span class="fm-badge" title="Linked">⛓</span>}
          <span class="fm-clip-name">{name}</span>
          {speed && <span class="fm-badge speed">{speed}</span>}
          {c.grade && !gradeIsNeutral(c.grade) && <span class="fm-badge" title="Graded">◐</span>}
          {(c.fx?.length || c.comp) && <span class="fm-badge" title="Effects">fx</span>}
        </div>
        {!p.compact && t.kind !== 'subtitle' && p.w > 24 && (
          <>
            <div class="fm-fadeh in" style={{ left: `${((c.fadeIn ?? 0) * p.pxf) - 4}px` }} title="Drag: fade in" onPointerDown={(e) => { e.stopPropagation(); p.onFade(e, 'in'); }} />
            <div class="fm-fadeh out" style={{ right: `${((c.fadeOut ?? 0) * p.pxf) - 4}px` }} title="Drag: fade out" onPointerDown={(e) => { e.stopPropagation(); p.onFade(e, 'out'); }} />
            {(c.fadeIn || c.fadeOut) && (
              <svg class="fm-fades" width={p.w} height={p.h - 2}>
                {c.fadeIn && <line x1={0} y1={p.h - 2} x2={c.fadeIn * p.pxf} y2={0} />}
                {c.fadeOut && <line x1={p.w - c.fadeOut * p.pxf} y1={0} x2={p.w} y2={p.h - 2} />}
              </svg>
            )}
          </>
        )}
        {!p.compact && t.kind === 'audio' && p.h > 24 && (() => {
          const g = c.audio?.gain ?? 0;
          // 0 dB a quarter down; +24 at the top.
          const gy = Math.max(2, Math.min(p.h - 4, (p.h - 2) * (0.25 - g / 96)));
          return <div class="fm-gain" style={{ top: `${gy}px` }} title={`Clip gain ${g.toFixed(1)} dB (drag)`} onPointerDown={(e) => { e.stopPropagation(); p.onGain(e); }} />;
        })()}
        {!p.compact && c.markers?.map((m) => <div key={m.id} class="fm-cmark" style={{ left: `${m.f * p.pxf}px`, background: m.color }} title={m.name} />)}
      </div>
      {span && !p.compact && (
        <div class={`fm-trans${on ? ' on' : ''}`} style={{ left: `${span.from * p.pxf}px`, top: `${p.y + 3}px`, width: `${Math.max(6, (span.to - span.from) * p.pxf)}px`, height: `${p.h - 6}px` }}
          title={`${c.trans!.kind} · ${tcOf(tl, c.trans!.frames, false)} (drag the right edge to change)`}
          onPointerDown={(e) => { e.stopPropagation(); sel.value = [c.id]; import('./state').then((m) => (m.selEdge.value = null)); }}
          onContextMenu={(e) => { e.preventDefault(); removeTransitions([c.id]); }}>
          <span>⧖</span>
          <div class="fm-trans-h" onPointerDown={(e) => { e.stopPropagation(); p.onTrans(e); }} />
        </div>
      )}
    </>
  );
}

/** Pictures along a video clip (from the core); a picture repeated for stills. */
function Strip(p: { c: FilmClip; tl: FilmTimeline; w: number; h: number }) {
  const c = p.c;
  const src = c.src;
  // Media, or the angle a multicam clip shows.
  const angle = src.kind === 'multicam' ? film()?.multicams.find((m) => m.id === src.multicam)?.angles[src.angle] : undefined;
  const a = asset(src.kind === 'media' ? src.asset : angle?.asset);
  if (!a) return null;
  const off = angle?.offset ?? 0;
  const tileW = Math.max(16, Math.round((p.h * 16) / 9));
  if (a.kind === 'image') {
    const url = '/assets/' + a.path.replace(/^assets\//, '').split('/').map(encodeURIComponent).join('/');
    return <div class="fm-strip" style={{ backgroundImage: `url("${url}")`, backgroundSize: `${tileW}px ${p.h}px` }} />;
  }
  const n = Math.max(1, Math.min(32, 2 ** Math.round(Math.log2(Math.max(1, p.w / tileW)))));
  const [from, to] = sourceSpan(p.tl, c).map((x) => Math.max(0, x + off));
  const url = `/api/film/strip?path=${encodeURIComponent(a.path)}&n=${n}&w=${Math.min(320, tileW)}&h=${Math.min(180, Math.round(p.h))}&from=${from.toFixed(2)}&to=${Math.max(from + 0.05, to).toFixed(2)}`;
  return <div class="fm-strip" style={{ backgroundImage: `url("${url}")`, backgroundSize: `${p.w}px ${p.h}px`, backgroundRepeat: 'no-repeat' }} />;
}

/** The sound of an audio clip. */
function Wave(p: { c: FilmClip; tl: FilmTimeline; w: number; h: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const c = p.c;
  // Media, or the angle a multicam clip's sound comes from (its media time is the multicam's plus the angle's offset).
  const src = c.src;
  const angle = src.kind === 'multicam' ? film()?.multicams.find((m) => m.id === src.multicam)?.angles[src.audioAngle ?? src.angle] : undefined;
  const id = src.kind === 'media' ? src.asset : angle?.asset ?? '';
  const off = angle?.offset ?? 0;
  const [from, to] = sourceSpan(p.tl, c).map((x) => x + off);
  const w = Math.min(4096, Math.max(1, Math.round(p.w)));
  const h = Math.max(4, Math.round(p.h));
  const gain = c.audio?.gain ?? 0;
  useEffect(() => {
    let live = true;
    if (!id || !sound) return;
    void sound.waveform(id).then((wave) => {
      const cv = ref.current;
      if (!live || !cv || !wave) return;
      cv.width = w;
      cv.height = h;
      const g = cv.getContext('2d')!;
      g.clearRect(0, 0, w, h);
      g.fillStyle = '#7ee787cc';
      const k = Math.pow(10, gain / 20);
      const buckets = wave.data.length / 4;
      const per = ((to - from) * wave.perSecond) / w;
      const reverse = (c.speed ?? 1) < 0;
      for (let x = 0; x < w; x++) {
        const xx = reverse ? w - 1 - x : x;
        const b0 = Math.floor(from * wave.perSecond + x * per), b1 = Math.max(b0 + 1, Math.floor(from * wave.perSecond + (x + 1) * per));
        let lo = 0, hi = 0;
        for (let b = Math.max(0, b0); b < Math.min(buckets, b1); b++) {
          lo = Math.min(lo, wave.data[b * 4], wave.data[b * 4 + 2]);
          hi = Math.max(hi, wave.data[b * 4 + 1], wave.data[b * 4 + 3]);
        }
        const top = h / 2 - Math.min(1, (hi / 128) * k) * (h / 2), bottom = h / 2 - Math.max(-1, (lo / 128) * k) * (h / 2);
        g.fillRect(xx, top, 1, Math.max(1, bottom - top));
      }
    });
    return () => void (live = false);
  }, [id, from, to, w, h, gain, c.speed]);
  return <canvas class="fm-wave" ref={ref} style={{ width: `${p.w}px`, height: `${p.h}px` }} />;
}
