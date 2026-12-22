// Editing operations shared by the pages and keys: three-point edits from the source viewer
// (insert, overwrite, replace, place on top, append, ripple overwrite, fit to fill, smart insert,
// close up, source overwrite), deleting, splitting, markers, transitions, clipboard, speed,
// compound clips, titles and generators at the playhead.

import type { Film, FilmClip, FilmSource, FilmTimeline, FilmTransition, Marker, TitleProps } from '../../shared/film';
import {
  MARKER_COLOURS, addTrack, clipAt, clipEnd, clipsForMedia, clipsOn, closeRange, decompose, defaultAudio, defaultVideo, exactFps,
  freeTrackAbove, insert, insertGap, lift, linkedTo, makeCompound, moveClips, newGrade, nominalFps, overwrite, pasteClips, replaceSource,
  rippleDelete, roll, setSpeed, sourceLength, sourceTime, split, splitAt, timelineEnd, trackOf, tracksOf, transitionSpan, trim, withLinked, AUDIO_TRANSITIONS,
  clipsForMulticam, cutToAngle,
} from '../../shared/film';
import { newId } from '../../shared/model';
import { toast } from '../../ui/kit';
import { defaultTitle } from '../../engine/film/titles';
import { doc } from '../state';
import {
  changeTl, clipboard, destinations, film, linkedSel, playhead, sel, selEdge, setPlayhead, source, sourceTl, timeline, asset, setSourceMarks,
} from './state';

export type EditKind = 'insert' | 'overwrite' | 'replace' | 'top' | 'append' | 'ripple-overwrite' | 'fit' | 'smart-insert' | 'close-up' | 'source-overwrite';

export const EDIT_NAMES: Record<EditKind, string> = {
  insert: 'Insert (F9)', overwrite: 'Overwrite (F10)', replace: 'Replace (F11)', top: 'Place on top (F12)', append: 'Append at end (Shift+F12)',
  'ripple-overwrite': 'Ripple overwrite (Shift+F10)', fit: 'Fit to fill (Shift+F11)', 'smart-insert': 'Smart insert (at the nearest cut)',
  'close-up': 'Close up (on the track above, at the playhead)', 'source-overwrite': 'Source overwrite (lined up by timecode)',
};

/** The source's marked part: frames of the source timeline. */
function sourceRange(): { tl: FilmTimeline; from: number; to: number } | null {
  const t = sourceTl();
  const s = source.value;
  if (!t || !s) return null;
  const end = Math.max(1, timelineEnd(t));
  const from = Math.max(0, s.in ?? 0), to = Math.min(end, s.out ?? end);
  return to > from ? { tl: t, from, to } : null;
}

/** Clips the source's marked part makes on the timeline at `start` (V and A destinations). */
function clipsFromSource(tl: FilmTimeline, start: number, length?: number): FilmClip[] {
  const r = sourceRange();
  const s = source.value;
  if (!r || !s) return [];
  const dest = destinations(tl);
  const srcFps = exactFps(r.tl.fps);
  // Source frames → seconds → timeline frames (at the timeline's rate).
  const fromSec = r.from / srcFps, toSec = r.to / srcFps;
  if (s.multicam) {
    const m = film()?.multicams.find((x) => x.id === s.multicam);
    if (!m) return [];
    const clips = clipsForMulticam(tl, m, start, dest.v, dest.a, fromSec, toSec);
    if (length !== undefined) {
      const speed = ((toSec - fromSec) * exactFps(tl.fps)) / Math.max(1, length);
      for (const c of clips) {
        c.length = length;
        c.speed = speed;
      }
    }
    return clips;
  }
  if (s.timeline) {
    // A timeline as a source: a compound clip of it.
    const len = Math.max(1, Math.round((toSec - fromSec) * exactFps(tl.fps)));
    const link = newId('K');
    const out: FilmClip[] = [];
    if (dest.v) out.push({ id: newId('C'), track: dest.v, start, length: length ?? len, in: fromSec, src: { kind: 'compound', timeline: s.timeline }, name: r.tl.name, video: defaultVideo(), link });
    if (dest.a) out.push({ id: newId('C'), track: dest.a, start, length: length ?? len, in: fromSec, src: { kind: 'compound', timeline: s.timeline }, name: r.tl.name, audio: defaultAudio(), link });
    return out;
  }
  const a = asset(s.asset);
  if (!a) return [];
  const clips = clipsForMedia(tl, { id: a.id, kind: a.kind, name: a.name, duration: a.duration, audio: a.media ? !!a.media.audio : undefined }, start, dest.v, dest.a, fromSec, toSec);
  if (length !== undefined) {
    // Fit to fill: the speed changes so the marked part fills the length.
    const speed = (toSec - fromSec) * exactFps(tl.fps) / Math.max(1, length);
    for (const c of clips) {
      c.length = length;
      c.speed = speed;
    }
  }
  return clips;
}

/** Where the timeline's three points put an edit: its in mark, else the playhead. */
function editPoint(tl: FilmTimeline): number {
  return tl.in ?? playhead.value;
}

export function editFromSource(kind: EditKind) {
  const tl = timeline();
  if (!tl) return;
  if (!sourceRange()) return toast('Open a clip in the source viewer first (double-click it in the media pool)', 'warn');
  const dest = destinations(tl);
  if (!dest.v && !dest.a) return toast('The timeline has no tracks to edit into', 'warn');
  let newHead = playhead.value;
  changeTl((t) => {
    const at = editPoint(t);
    if (kind === 'append') {
      const clips = clipsFromSource(t, timelineEnd(t));
      for (const c of clips) t.clips.push(c);
      newHead = Math.max(...clips.map(clipEnd));
      return;
    }
    if (kind === 'fit') {
      const to = t.out ?? (clipAt(t, dest.v ?? dest.a!, at) ? clipEnd(clipAt(t, dest.v ?? dest.a!, at)!) : at + 1);
      const clips = clipsFromSource(t, at, Math.max(1, to - at));
      overwrite(t, clips);
      newHead = to;
      return;
    }
    if (kind === 'replace') {
      // Replaces the clip under the playhead, lined up on the source's playhead.
      const target = clipAt(t, dest.v ?? dest.a!, playhead.value);
      if (!target) return toast('No clip under the playhead to replace', 'warn');
      const r = sourceRange()!;
      const srcFps = exactFps(r.tl.fps);
      const offset = (playhead.value - target.start) / exactFps(t.fps);
      const s = source.value!;
      const inSec = Math.max(0, (Math.max(r.from, Math.min(r.to, (s.in ?? 0))) / srcFps)) - (s.in === undefined ? offset : 0);
      for (const c of [target, ...linkedTo(t, target)]) {
        const src: FilmSource = s.multicam ? { kind: 'multicam', multicam: s.multicam, angle: 0 } : s.timeline ? { kind: 'compound', timeline: s.timeline } : { kind: 'media', asset: s.asset! };
        replaceSource(t, c.id, src, Math.max(0, inSec));
      }
      return;
    }
    if (kind === 'top') {
      const clips = clipsFromSource(t, at);
      const len = Math.max(...clips.map((c) => c.length));
      for (const c of clips) {
        const kindOf = trackOf(t, c.track)?.kind ?? 'video';
        const free = freeTrackAbove(t, kindOf, at, at + len, c.track);
        c.track = free.id;
        t.clips.push(c);
      }
      newHead = at + len;
      return;
    }
    if (kind === 'smart-insert') {
      // At the cut nearest the playhead.
      const cuts = [0, ...t.clips.flatMap((c) => [c.start, clipEnd(c)])];
      const near = cuts.reduce((b, x) => (Math.abs(x - playhead.value) < Math.abs(b - playhead.value) ? x : b), 0);
      const clips = clipsFromSource(t, near);
      insert(t, clips);
      newHead = near + Math.max(...clips.map((c) => c.length));
      return;
    }
    if (kind === 'close-up') {
      // A cutaway on the track above at the playhead, sound left alone.
      const clips = clipsFromSource(t, playhead.value).filter((c) => trackOf(t, c.track)?.kind === 'video');
      for (const c of clips) {
        c.link = undefined;
        const free = freeTrackAbove(t, 'video', c.start, clipEnd(c), c.track);
        c.track = free.id;
        t.clips.push(c);
      }
      return;
    }
    if (kind === 'source-overwrite') {
      // Lined up where the source's timecode meets the timeline's (multi-camera footage).
      const a = asset(source.value?.asset);
      const tc = a?.media?.timecode;
      const r = sourceRange()!;
      if (!tc) return toast('The source has no timecode', 'warn');
      const srcFps = exactFps(r.tl.fps);
      const parts = tc.split(/[:;]/).map(Number);
      const tcSec = parts.length === 4 ? parts[0] * 3600 + parts[1] * 60 + parts[2] + parts[3] / nominalFps(r.tl.fps) : 0;
      const tlStartSec = t.startTc / nominalFps(t.fps);
      const startSec = tcSec + r.from / srcFps - tlStartSec;
      const at2 = Math.round(startSec * exactFps(t.fps));
      if (at2 < 0) return toast('The source starts before the timeline', 'warn');
      const clips = clipsFromSource(t, at2);
      for (const c of clips) {
        const free = freeTrackAbove(t, trackOf(t, c.track)?.kind ?? 'video', c.start, clipEnd(c), c.track);
        c.track = free.id;
        t.clips.push(c);
      }
      return;
    }
    const clips = clipsFromSource(t, at);
    if (!clips.length) return;
    const len = Math.max(...clips.map((c) => c.length));
    if (kind === 'insert') insert(t, clips);
    else if (kind === 'overwrite') overwrite(t, clips);
    else if (kind === 'ripple-overwrite') {
      // Replaces the clip under the playhead and closes or opens the difference.
      const target = clipAt(t, clips[0].track, at);
      if (target) {
        const diff = len - target.length;
        const start = target.start;
        rippleDelete(t, withLinked(t, [target.id]));
        for (const c of clips) c.start = start;
        insert(t, clips);
        void diff;
      } else overwrite(t, clips);
    }
    newHead = at + len;
    t.in = undefined;
    t.out = undefined;
  }, `edit-${kind}`);
  setPlayhead(newHead);
}

// ---------------------------------------------------------------- the selection

export function selectedIds(tl: FilmTimeline, linked = linkedSel.value): string[] {
  return withLinked(tl, sel.value, linked);
}

export function deleteSelected(ripple: boolean) {
  const tl = timeline();
  if (!tl) return;
  if (!sel.value.length) {
    // A gap under the playhead on a video track: close it.
    return;
  }
  const ids = selectedIds(tl);
  changeTl((t) => (ripple ? rippleDelete(t, ids) : lift(t, ids)), 'delete');
  sel.value = [];
}

export function closeGapAt(track: string, f: number) {
  changeTl((t) => {
    const list = clipsOn(t, track);
    let from = 0, to = 0;
    for (const c of list) {
      if (clipEnd(c) <= f) from = Math.max(from, clipEnd(c));
      else if (c.start > f) {
        to = c.start;
        break;
      }
    }
    if (to > from) {
      for (const c of t.clips) if (c.track === track && c.start >= to) c.start -= to - from;
    }
  }, 'close-gap');
}

/** Splits clips under the playhead (the selected ones, or all on unlocked tracks). */
export function splitAtPlayhead() {
  const tl = timeline();
  if (!tl) return;
  const f = playhead.value;
  const chosen = sel.value.length ? selectedIds(tl) : null;
  changeTl((t) => {
    if (chosen) {
      for (const id of chosen) split(t, id, f);
    } else splitAt(t, f);
  }, 'split');
}

export function bladeAt(id: string, f: number) {
  const tl = timeline();
  if (!tl) return;
  const ids = withLinked(tl, [id], linkedSel.value);
  changeTl((t) => {
    for (const x of ids) split(t, x, f);
  }, 'blade');
}

export function addMarker(color = 'Blue') {
  const tl = timeline();
  if (!tl) return;
  const f = playhead.value;
  const one = sel.value.length === 1 ? tl.clips.find((c) => c.id === sel.value[0]) : undefined;
  changeTl((t) => {
    const m: Marker = { id: newId('MK'), f, name: `Marker ${t.markers.length + 1}`, color: MARKER_COLOURS[color] ?? color };
    if (one && f >= one.start && f < clipEnd(one)) {
      const c = t.clips.find((x) => x.id === one.id)!;
      (c.markers ??= []).push({ ...m, f: f - c.start });
    } else {
      t.markers.push(m);
      t.markers.sort((a, b) => a.f - b.f);
    }
  }, 'marker');
}

/** Moves the playhead to the previous or next cut (Up and Down). */
export function jumpEdit(dir: -1 | 1) {
  const tl = timeline();
  if (!tl) return;
  const cuts = [...new Set([0, ...tl.clips.flatMap((c) => [c.start, clipEnd(c)])])].sort((a, b) => a - b);
  const f = playhead.value;
  const next = dir > 0 ? cuts.find((x) => x > f) : [...cuts].reverse().find((x) => x < f);
  if (next !== undefined) setPlayhead(next);
}

export function jumpMarker(dir: -1 | 1) {
  const tl = timeline();
  if (!tl) return;
  const f = playhead.value;
  const all = tl.markers.map((m) => m.f).sort((a, b) => a - b);
  const next = dir > 0 ? all.find((x) => x > f) : [...all].reverse().find((x) => x < f);
  if (next !== undefined) setPlayhead(next);
}

export const DEFAULT_TRANSITION: FilmTransition = { kind: 'cross', frames: 25, align: 'centre', ease: 'linear' };

/** Adds a transition at the selected clips' starts (or the cut nearest the playhead). */
/** Adds a transition at the selected clips (or the cut nearest the playhead): pictures get `kind`
 * (a dissolve when `kind` is a sound transition), sound gets `kind` when it is a sound transition,
 * otherwise the +3 dB crossfade. `which` limits it to pictures or sound. */
export function addTransition(kind = 'cross', frames?: number, which: 'both' | 'video' | 'audio' = 'both') {
  const tl = timeline();
  if (!tl) return;
  const n = frames ?? Math.round(exactFps(tl.fps));
  const soundKind = AUDIO_TRANSITIONS.some((t) => t.id === kind);
  const wanted = (c: FilmClip) => {
    const k = trackOf(tl, c.track)?.kind;
    return k !== 'subtitle' && (which === 'both' || k === which);
  };
  let ids = sel.value.length ? withLinked(tl, sel.value, true) : [];
  const edge = selEdge.value;
  if (edge) ids = [edge.edge === 'start' ? edge.clip : edge.roll ?? edge.clip];
  if (!ids.length) {
    // The clips that start at the cut nearest the playhead.
    const f = playhead.value;
    const starts = tl.clips.filter((c) => c.start > 0 && wanted(c)).map((c) => c.start);
    if (!starts.length) return;
    const near = starts.reduce((b, x) => (Math.abs(x - f) < Math.abs(b - f) ? x : b));
    ids = tl.clips.filter((c) => c.start === near).map((c) => c.id);
  }
  ids = ids.filter((id) => {
    const c = tl.clips.find((x) => x.id === id);
    return !!c && wanted(c);
  });
  if (!ids.length) return;
  changeTl((t) => {
    for (const id of ids) {
      const c = t.clips.find((x) => x.id === id);
      if (!c) continue;
      const audio = trackOf(t, c.track)?.kind === 'audio';
      c.trans = { ...DEFAULT_TRANSITION, kind: audio ? (soundKind ? kind : 'cross3') : soundKind ? 'cross' : kind, frames: n };
      const span = transitionSpan(t, c);
      if (!span?.prev) c.trans.align = 'start';
    }
  }, 'transition');
}

export function removeTransitions(ids: string[]) {
  changeTl((t) => {
    for (const c of t.clips) if (ids.includes(c.id)) c.trans = undefined;
  }, 'transition');
}

/** Fades selected clips in or out (frames). */
export function setFade(ids: string[], edge: 'in' | 'out', frames: number) {
  changeTl((t) => {
    for (const c of t.clips) if (ids.includes(c.id)) c[edge === 'in' ? 'fadeIn' : 'fadeOut'] = frames > 0 ? Math.min(c.length, Math.round(frames)) : undefined;
  }, `fade-${edge}`);
}

export function toggleDisabled() {
  const tl = timeline();
  if (!tl || !sel.value.length) return;
  const ids = selectedIds(tl);
  const off = tl.clips.some((c) => ids.includes(c.id) && c.on !== false);
  changeTl((t) => {
    for (const c of t.clips) if (ids.includes(c.id)) c.on = off ? false : undefined;
  }, 'disable');
}

export function toggleLink() {
  const tl = timeline();
  if (!tl || !sel.value.length) return;
  const chosen = tl.clips.filter((c) => sel.value.includes(c.id));
  const linkedNow = chosen.some((c) => c.link && tl.clips.some((x) => x.link === c.link && x.id !== c.id));
  changeTl((t) => {
    if (linkedNow) for (const c of t.clips) if (sel.value.includes(c.id)) c.link = undefined;
    else {
      const k = newId('K');
      for (const c of t.clips) if (sel.value.includes(c.id)) c.link = k;
    }
  }, 'link');
}

// ---------------------------------------------------------------- clipboard

export function copySelected(cut = false) {
  const tl = timeline();
  if (!tl || !sel.value.length) return;
  const ids = selectedIds(tl);
  clipboard.value = structuredClone(tl.clips.filter((c) => ids.includes(c.id)));
  if (cut) deleteSelected(false);
}

export function paste(mode: 'overwrite' | 'insert' = 'overwrite') {
  const tl = timeline();
  if (!tl || !clipboard.value.length) return;
  let made: FilmClip[] = [];
  changeTl((t) => {
    made = pasteClips(t, structuredClone(clipboard.value), playhead.value, mode);
  }, 'paste');
  sel.value = made.map((c) => c.id);
  if (made.length) setPlayhead(Math.max(...made.map(clipEnd)));
}

/** Pastes only some properties (attributes) of the copied clip onto the selection. */
export function pasteAttributes(what: { video?: boolean; audio?: boolean; grade?: boolean; fx?: boolean; speed?: boolean; keys?: boolean }) {
  const src = clipboard.value[0];
  if (!src) return toast('Copy a clip first', 'warn');
  changeTl((t) => {
    for (const c of t.clips) {
      if (!sel.value.includes(c.id)) continue;
      if (what.video && src.video) c.video = structuredClone(src.video);
      if (what.audio && src.audio) c.audio = structuredClone(src.audio);
      if (what.grade && src.grade) c.grade = structuredClone(src.grade);
      if (what.fx) c.fx = structuredClone(src.fx);
      if (what.speed) {
        c.speed = src.speed;
        c.ramp = structuredClone(src.ramp);
      }
      if (what.keys) c.keys = structuredClone(src.keys);
    }
  }, 'paste-attributes');
}

export function nudge(frames: number) {
  const tl = timeline();
  if (!tl) return;
  const e = selEdge.value;
  if (e) {
    changeTl((t) => {
      const c = t.clips.find((x) => x.id === e.clip);
      if (!c) return;
      if (e.roll) roll(t, e.edge === 'end' ? e.clip : e.roll, e.edge === 'end' ? e.roll : e.clip, frames);
      else trim(t, e.clip, e.edge, frames, 'ripple', mediaLength(t, c));
    }, 'nudge-trim');
    return;
  }
  if (!sel.value.length) return;
  const ids = selectedIds(tl);
  changeTl((t) => void moveClips(t, ids, frames, 0), 'nudge');
}

/** How long a clip's source lasts (seconds). */
export function mediaLength(t: FilmTimeline, c: FilmClip): number {
  const d = doc.value;
  return sourceLength(c.src, d?.assets ?? {}, film());
}

// ---------------------------------------------------------------- clips of the timeline

export function setClipSpeed(ids: string[], speed: number, ripple: boolean) {
  changeTl((t) => {
    for (const id of ids) setSpeed(t, id, speed, ripple);
  }, 'speed');
}

export function reverseClips(ids: string[]) {
  changeTl((t) => {
    for (const c of t.clips) {
      if (!ids.includes(c.id)) continue;
      // The same media backwards: start where it ended.
      c.in = sourceTime(t, c, c.start + c.length);
      c.speed = -(c.speed ?? 1);
      c.ramp = undefined;
    }
  }, 'reverse');
}

/** A freeze frame of the clip at the playhead for the rest of the clip. */
export function freezeFrame() {
  const tl = timeline();
  if (!tl) return;
  const f = playhead.value;
  const c = sel.value.length ? tl.clips.find((x) => sel.value.includes(x.id) && x.start <= f && clipEnd(x) > f) : tl.clips.find((x) => trackOf(tl, x.track)?.kind === 'video' && x.start <= f && clipEnd(x) > f);
  if (!c) return toast('No clip under the playhead', 'warn');
  changeTl((t) => {
    const right = split(t, c.id, f);
    const target = right ?? t.clips.find((x) => x.id === c.id)!;
    target.in = sourceTime(t, target, target.start);
    target.speed = 0;
    target.ramp = undefined;
  }, 'freeze');
}

export function newCompound() {
  const tl = timeline();
  const f = film();
  if (!tl || !f || !sel.value.length) return;
  changeTl((t, fl) => {
    const c = makeCompound(fl, t, selectedIds(t), `Compound clip ${fl.timelines.length}`);
    if (c) sel.value = [c.id];
  }, 'compound');
}

export function decomposeSelected() {
  const tl = timeline();
  if (!tl || sel.value.length !== 1) return;
  changeTl((t, fl) => void decompose(fl, t, sel.value[0]), 'decompose');
  sel.value = [];
}

function freeVideoTrack(t: FilmTimeline, from: number, to: number): string {
  const vs = tracksOf(t, 'video');
  for (const v of vs) if (!v.locked && !t.clips.some((c) => c.track === v.id && c.start < to && clipEnd(c) > from)) return v.id;
  return addTrack(t, 'video').id;
}

/** A title, generator or adjustment clip at the playhead (on the first free video track). */
export function addGenerated(src: FilmSource, seconds = 5, name?: string) {
  const tl = timeline();
  if (!tl) return;
  const at = playhead.value;
  const len = Math.round(seconds * exactFps(tl.fps));
  let id = '';
  changeTl((t) => {
    const track = freeVideoTrack(t, at, at + len);
    const c: FilmClip = { id: newId('C'), track, start: at, length: len, in: 0, src, name, video: defaultVideo() };
    t.clips.push(c);
    id = c.id;
  }, 'add-generated');
  sel.value = [id];
}

export function addTitle(style: TitleProps['style'] = 'text') {
  const title = defaultTitle(style);
  addGenerated({ kind: 'title', title }, style === 'scroll' ? 15 : style === 'crawl' ? 12 : 5, style === 'lower-third' ? 'Lower third' : style === 'scroll' ? 'Rolling credits' : 'Title');
}

/** A subtitle at the playhead (on the first subtitle track, made when there is none). */
export function addSubtitle(text = 'Subtitle') {
  const tl = timeline();
  if (!tl) return;
  const at = playhead.value;
  const len = Math.round(3 * exactFps(tl.fps));
  let id = '';
  changeTl((t) => {
    let st = tracksOf(t, 'subtitle')[0];
    if (!st) {
      st = addTrack(t, 'subtitle');
      st.lang = 'en';
    }
    const end = Math.min(...t.clips.filter((c) => c.track === st.id && c.start > at).map((c) => c.start), at + len);
    if (clipAt(t, st.id, at)) return;
    const c: FilmClip = { id: newId('C'), track: st.id, start: at, length: Math.max(1, end - at), in: 0, src: { kind: 'subtitle', text } };
    t.clips.push(c);
    id = c.id;
  }, 'subtitle');
  if (id) sel.value = [id];
}

/** Marks the clip under the playhead (X). */
export function markClip() {
  const tl = timeline();
  if (!tl) return;
  const f = playhead.value;
  const c = tl.clips.filter((x) => x.start <= f && clipEnd(x) > f).sort((a, b) => (trackOf(tl, b.track)?.kind === 'video' ? 1 : 0) - (trackOf(tl, a.track)?.kind === 'video' ? 1 : 0))[0];
  if (!c) return;
  changeTl((t) => {
    t.in = c.start;
    t.out = clipEnd(c);
  }, 'marks');
}

/** Opens the source of the clip under the playhead at the same frame (match frame, F). */
export function matchFrame() {
  const tl = timeline();
  if (!tl) return;
  const f = playhead.value;
  const c = (sel.value.length ? tl.clips.filter((x) => sel.value.includes(x.id)) : tl.clips).find((x) => x.start <= f && clipEnd(x) > f && (x.src.kind === 'media' || x.src.kind === 'multicam'));
  if (!c) return;
  if (c.src.kind === 'multicam') {
    const mid = c.src.multicam;
    source.value = { multicam: mid, pool: film()?.pool.find((p) => p.multicam === mid)?.id };
  } else if (c.src.kind === 'media') {
    const id = c.src.asset;
    source.value = { asset: id, pool: film()?.pool.find((p) => p.asset === id)?.id };
  } else return;
  const st = sourceTl();
  if (!st) return;
  const sec = sourceTime(tl, c, f);
  setSourceMarks(undefined, undefined);
  import('./state').then((m) => {
    m.sourceHead.value = Math.max(0, Math.round(sec * exactFps(st.fps)));
    m.focus.value = 'source';
  });
}

export function selectAllAfter(f = playhead.value) {
  const tl = timeline();
  if (!tl) return;
  sel.value = tl.clips.filter((c) => c.start >= f).map((c) => c.id);
}

export function insertGapAtPlayhead(seconds = 1) {
  const tl = timeline();
  if (!tl) return;
  changeTl((t) => insertGap(t, playhead.value, Math.round(seconds * exactFps(t.fps))), 'gap');
}

export function removeRangeOfMarks(ripple: boolean) {
  const tl = timeline();
  if (!tl || tl.in === undefined || tl.out === undefined) return toast('Mark in and out first (I and O)', 'warn');
  changeTl((t) => {
    const from = t.in!, to = t.out!;
    for (const tr of t.tracks) {
      if (tr.locked) continue;
      for (const c of clipsOn(t, tr.id)) if (c.start < from && clipEnd(c) > from) split(t, c.id, from);
      for (const c of clipsOn(t, tr.id)) if (c.start < to && clipEnd(c) > to) split(t, c.id, to);
      t.clips = t.clips.filter((c) => !(c.track === tr.id && c.start >= from && clipEnd(c) <= to));
    }
    if (ripple) closeRange(t, from, to);
    t.out = undefined;
  }, 'remove-range');
}

/** The timeline's clips with a grade (the Colour page's clips) in timeline order. */
export function videoClips(tl: FilmTimeline): FilmClip[] {
  return tl.clips.filter((c) => trackOf(tl, c.track)?.kind === 'video').sort((a, b) => a.start - b.start || (tl.tracks.findIndex((t) => t.id === a.track) - tl.tracks.findIndex((t) => t.id === b.track)));
}

export function ensureGrade(c: FilmClip) {
  c.grade ??= newGrade();
  return c.grade;
}

export function f2s(tl: FilmTimeline, f: number) {
  return f / exactFps(tl.fps);
}

export type { Film };

/** Cuts (or with `whole`, switches) the multicam clips under the timeline's playhead to an angle. */
export function multicamCut(angle: number, what: 'both' | 'video' | 'audio' = 'both', whole = false): boolean {
  const tl = timeline();
  if (!tl) return false;
  const f = playhead.value;
  const has = tl.clips.some((c) => c.src.kind === 'multicam' && c.start <= f && clipEnd(c) > f);
  if (!has) return false;
  const m = multicamUnder(tl, f);
  if (m && angle >= m.angles.length) return false;
  changeTl((t) => void cutToAngle(t, f, angle, what, whole), whole ? 'angle' : '');
  return true;
}

/** The multicam clip under frame `f` (picture first). */
export function multicamUnder(tl: FilmTimeline, f: number): { clip: FilmClip; angles: { name: string; asset: string; offset: number }[]; id: string; name: string } | null {
  const clips = tl.clips.filter((c) => c.src.kind === 'multicam' && c.on !== false && c.start <= f && clipEnd(c) > f);
  clips.sort((a, b) => (trackOf(tl, a.track)?.kind === 'video' ? 0 : 1) - (trackOf(tl, b.track)?.kind === 'video' ? 0 : 1));
  const c = clips[0];
  if (!c || c.src.kind !== 'multicam') return null;
  const mid = c.src.multicam;
  const m = film()?.multicams.find((x) => x.id === mid);
  return m ? { clip: c, angles: m.angles, id: m.id, name: m.name } : null;
}
