// The Photo page: an album of the film's pictures with ratings, flags and colour labels, a large
// viewer, and adjustments (exposure, contrast, highlights, shadows, whites, blacks, white balance,
// vibrance, saturation, clarity, sharpening, vignette, crop, straighten, turns). Pictures go to a
// timeline with their adjustments, or are exported full size.

import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import type { FilmTimeline, Grade, PhotoAdjust, PoolClip } from '../../shared/film';
import { clipEnd, cloneGrade, defaultPrimaries, defaultVideo, newGrade, newGradeNode, newTimeline } from '../../shared/film';
import { newId } from '../../shared/model';
import { saveFile } from '../../shared/api';
import { Field, Num, Select, errorToast, toast } from '../../ui/kit';
import { importFiles } from '../media-import';
import { doc } from '../state';
import { changeFilm, changeTl, film, playhead, rendererFor, setView, timeline, destinations, setPlayhead } from './state';
import { onActions } from './keys';
import { addToPool } from './pool';

const current = signal('');
const filter = signal<'all' | 'picked' | 'rated' | 'rejected'>('all');

export function defaultPhoto(): PhotoAdjust {
  return { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temp: 0, tint: 0, vibrance: 0, sat: 0, clarity: 0, vignette: 0, sharpen: 0 };
}

/** The grade a photo's adjustments make (a node of primaries, and a vignette outside a soft circle). */
export function photoGrade(p: PhotoAdjust): Grade {
  if (p.grade) return cloneGrade(p.grade);
  const g = newGrade();
  const n = g.nodes[0];
  const pr = defaultPrimaries();
  const ex = Math.pow(2, p.exposure);
  pr.gain = [1, 1, 1, ex * (1 + p.whites * 0.3)];
  pr.lift = [0, 0, 0, p.blacks * 0.12];
  pr.contrast = 1 + p.contrast * 0.6;
  pr.highlights = p.highlights;
  pr.shadows = p.shadows;
  pr.temp = p.temp;
  pr.tint = p.tint;
  pr.sat = Math.max(0, 1 + p.sat);
  pr.boost = p.vibrance;
  pr.midDetail = p.clarity;
  n.prim = pr;
  if (p.sharpen) n.blur = { radius: -Math.abs(p.sharpen) * 2, ratio: 1 };
  if (p.vignette) {
    const v = newGradeNode(n.x + 110, n.y, [n.id]);
    v.windows = [{ id: 'vig', shape: 'circle', on: true, invert: true, x: 0.5, y: 0.5, w: 1.05, h: 1.05, rot: 0, softIn: 0, softOut: 0.45 }];
    const pv = defaultPrimaries();
    pv.gain = [1, 1, 1, Math.max(0, 1 - p.vignette * 0.7)];
    v.prim = pv;
    g.nodes.push(v);
    g.out = v.id;
  }
  return g;
}

const photoTls = new Map<string, FilmTimeline>();

/** A picture with its adjustments as a one-clip timeline (the viewer draws it). */
function photoTimeline(pc: PoolClip): FilmTimeline | undefined {
  const a = pc.asset ? doc.value?.assets[pc.asset] : undefined;
  if (!a) return undefined;
  const p = pc.photo ?? defaultPhoto();
  const key = `${pc.id}|${JSON.stringify(p)}|${a.width}x${a.height}`;
  let t = photoTls.get(key);
  if (t) return t;
  const turned = (p.turns ?? 0) % 2 === 1;
  const w0 = a.width ?? 1920, h0 = a.height ?? 1080;
  const crop = p.crop ?? [0, 0, 1, 1];
  const w = Math.max(2, Math.round((turned ? h0 : w0) * crop[2])), h = Math.max(2, Math.round((turned ? w0 : h0) * crop[3]));
  t = newTimeline(pc.name, w - (w % 2), h - (h % 2), 25);
  t.id = `photo:${pc.id}`;
  const video = defaultVideo();
  video.fit = 'none';
  video.rot = (p.turns ?? 0) * 90 + (p.straighten ?? 0);
  // Straightening zooms in so no corners show.
  const s = Math.abs(((p.straighten ?? 0) * Math.PI) / 180);
  const z = p.straighten ? Math.cos(s) + Math.sin(s) * Math.max(w / h, h / w) : 1;
  video.zoom = [z, z];
  // The crop's centre moved to the frame's centre (timeline pixels).
  video.pos = [(0.5 - (crop[0] + crop[2] / 2)) * (turned ? h0 : w0), (0.5 - (crop[1] + crop[3] / 2)) * (turned ? w0 : h0)];
  t.clips.push({ id: 'photo', track: t.tracks[0].id, start: 0, length: 1, in: 0, src: { kind: 'media', asset: a.id }, video, grade: photoGrade(p) });
  photoTls.clear();
  photoTls.set(key, t);
  return t;
}

export function PhotoPage() {
  const f = film()!;
  const d = doc.value!;
  const pics = f.pool.filter((x) => x.kind === 'media' && d.assets[x.asset ?? '']?.kind === 'image');
  const shown = pics.filter((x) => filter.value === 'all' || (filter.value === 'picked' && x.flag === 'pick') || (filter.value === 'rejected' && x.flag === 'reject') || (filter.value === 'rated' && (x.rating ?? 0) > 0));
  const pc = pics.find((x) => x.id === current.value) ?? shown[0];
  const hole = useRef<HTMLDivElement>(null);
  const pcRef = useRef(pc);
  pcRef.current = pc;
  useEffect(() => {
    const el = hole.current;
    if (!el) return;
    setView('photo', el, () => {
      const p = pcRef.current;
      const fl = film();
      const t = p ? photoTimeline(p) : undefined;
      const r = rendererFor('photo');
      if (!t || !fl || !r) return null;
      return r.render(fl, t, 0, { scale: Math.min(1, (el.clientWidth * (window.devicePixelRatio || 1)) / t.width) });
    }, true);
    return () => setView('photo', null);
  }, []);
  // Keys: 1–5 rate, 0 clears, P picks, X rejects, U clears the flag, arrows move (Film keyboard settings change them).
  useEffect(() => {
    const on = (fn: (id: string, i: number) => void) => () => {
      const pc = pcRef.current;
      if (!pc) return false;
      fn(pc.id, shown.findIndex((x) => x.id === pc.id));
    };
    return onActions({
      ...Object.fromEntries(Array.from({ length: 6 }, (_, n) => [`rate-${n}`, on((id) => setOn(id, (x) => void (x.rating = n || undefined)))])),
      pick: on((id) => setOn(id, (x) => void (x.flag = 'pick'))),
      reject: on((id) => setOn(id, (x) => void (x.flag = 'reject'))),
      unflag: on((id) => setOn(id, (x) => void (x.flag = undefined))),
      'photo-prev': on((_, i) => { if (shown[i - 1]) current.value = shown[i - 1].id; }),
      'photo-next': on((_, i) => { if (shown[i + 1]) current.value = shown[i + 1].id; }),
    });
  });
  return (
    <div class="fm-photo-page">
      <div class="fm-album">
        <div class="fm-pool-bar">
          <b class="small grow">Album</b>
          <select value={filter.value} onChange={(e) => (filter.value = e.currentTarget.value as any)}>
            <option value="all">All ({pics.length})</option><option value="picked">Picked</option><option value="rated">Rated</option><option value="rejected">Rejected</option>
          </select>
        </div>
        <div class="fm-album-grid">
          {!pics.length && <p class="small muted">Pictures in the media pool show here (import them on the Media page).</p>}
          {shown.map((x) => {
            const a = d.assets[x.asset!];
            const url = /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(a.path) ? '/assets/' + a.path.replace(/^assets\//, '').split('/').map(encodeURIComponent).join('/') : `/api/film/thumb?path=${encodeURIComponent(a.path)}&w=200`;
            return (
              <div key={x.id} class={`fm-album-item${pc?.id === x.id ? ' on' : ''}${x.flag === 'reject' ? ' rejected' : ''}`} onClick={() => (current.value = x.id)} style={x.color ? { borderColor: x.color } : undefined}>
                <img src={url} loading="lazy" />
                <div class="fm-album-meta"><span>{'★'.repeat(x.rating ?? 0)}</span>{x.flag === 'pick' && <span title="Picked">⚑</span>}{x.photo && <span title="Adjusted">◐</span>}</div>
              </div>
            );
          })}
        </div>
      </div>
      <div class="fm-photo-view">
        <div class="fm-photo-hole" ref={hole} />
        {pc && <RatingBar pc={pc} />}
      </div>
      {pc ? <Adjustments pc={pc} /> : <div class="fm-insp" />}
    </div>
  );
}

function setOn(id: string, fn: (p: PoolClip) => void, key = 'photo') {
  changeFilm((x) => {
    const p = x.pool.find((y) => y.id === id);
    if (p) fn(p);
  }, `${key}-${id}`);
}

function RatingBar(p: { pc: PoolClip }) {
  const pc = p.pc;
  return (
    <div class="fm-rating">
      {[1, 2, 3, 4, 5].map((n) => <button key={n} class={`ghost${(pc.rating ?? 0) >= n ? ' on' : ''}`} title={`${n} star${n > 1 ? 's' : ''} (${n})`} onClick={() => setOn(pc.id, (x) => void (x.rating = x.rating === n ? undefined : n))}>★</button>)}
      <span class="sep" />
      <button class={`ghost${pc.flag === 'pick' ? ' on' : ''}`} title="Pick (P)" onClick={() => setOn(pc.id, (x) => void (x.flag = x.flag === 'pick' ? undefined : 'pick'))}>⚑ Pick</button>
      <button class={`ghost${pc.flag === 'reject' ? ' on' : ''}`} title="Reject (X)" onClick={() => setOn(pc.id, (x) => void (x.flag = x.flag === 'reject' ? undefined : 'reject'))}>✕ Reject</button>
      <span class="grow" />
      <span class="small muted">{pc.name}</span>
    </div>
  );
}

const SLIDERS: [keyof PhotoAdjust, string, number, number][] = [
  ['exposure', 'Exposure (EV)', -4, 4], ['contrast', 'Contrast', -1, 1], ['highlights', 'Highlights', -1, 1], ['shadows', 'Shadows', -1, 1],
  ['whites', 'Whites', -1, 1], ['blacks', 'Blacks', -1, 1], ['temp', 'Temperature', -1, 1], ['tint', 'Tint', -1, 1],
  ['vibrance', 'Vibrance', -1, 1], ['sat', 'Saturation', -1, 1], ['clarity', 'Clarity', -1, 1], ['sharpen', 'Sharpen', 0, 1], ['vignette', 'Vignette', 0, 1],
];

function Adjustments(p: { pc: PoolClip }) {
  const pc = p.pc;
  const adj = pc.photo ?? defaultPhoto();
  const set = (fn: (x: PhotoAdjust) => void, key: string) => setOn(pc.id, (x) => fn((x.photo ??= defaultPhoto())), `adj-${key}`);
  const exportIt = async (kind: 'png' | 'jpeg', into: 'media' | 'file') => {
    const fl = film();
    const t = photoTimeline(pc);
    const r = rendererFor('photo-export');
    if (!fl || !t || !r) return;
    try {
      await r.prepare(fl, t, 0, false, false);
      const frame = r.render(fl, t, 0, { exact: true, scale: 1 });
      if (!frame) throw new Error('the picture could not be drawn');
      const px = r.read(frame, false);
      const cv = document.createElement('canvas');
      cv.width = frame.w;
      cv.height = frame.h;
      const ctx = cv.getContext('2d')!;
      ctx.putImageData(new ImageData(new Uint8ClampedArray(px.buffer as ArrayBuffer, px.byteOffset, px.length), frame.w, frame.h), 0, 0);
      const blob: Blob = await new Promise((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error('could not encode'))), kind === 'png' ? 'image/png' : 'image/jpeg', 0.95));
      const name = `${pc.name} edited.${kind === 'png' ? 'png' : 'jpg'}`;
      if (into === 'file') await saveFile(name, blob, [{ name: kind.toUpperCase(), ext: [kind === 'png' ? 'png' : 'jpg'] }], 'Export the picture');
      else {
        const added = await importFiles([new File([blob], name, { type: blob.type })]);
        addToPool(added.map((a) => a.id));
        toast(`Saved ${name} into the media`, 'ok');
      }
    } catch (e) {
      errorToast(e);
    }
  };
  const toTimeline = () => {
    const tl = timeline();
    if (!tl) return;
    const a = doc.value?.assets[pc.asset!];
    if (!a) return;
    const t = photoTimeline(pc)!;
    const c = t.clips[0];
    const at = playhead.value;
    const len = Math.round(5 * tl.fps);
    changeTl((x) => {
      const dest = destinations(x).v;
      if (!dest) return;
      const clip = { id: newId('C'), track: dest, start: at, length: len, in: 0, src: { kind: 'media' as const, asset: a.id }, name: pc.name, video: { ...defaultVideo(), rot: c.video!.rot, zoom: c.video!.zoom }, grade: cloneGrade(c.grade!) };
      x.clips = x.clips.filter((y) => !(y.track === dest && y.start < at + len && clipEnd(y) > at));
      x.clips.push(clip);
    }, 'photo-to-timeline');
    setPlayhead(at + len);
    toast('On the timeline at the playhead', 'ok', 1500);
  };
  return (
    <div class="fm-insp">
      <div class="fm-insp-head"><b class="grow">Adjust</b><button class="ghost small" onClick={() => setOn(pc.id, (x) => void (x.photo = undefined), 'adj-reset')}>↺ Reset</button></div>
      <div class="fm-insp-body">
        {SLIDERS.map(([k, label, min, max]) => (
          <div key={k} class="fm-slider">
            <span>{label}</span>
            <input type="range" min={min} max={max} step={(max - min) / 400} value={adj[k] as number} onInput={(e) => set((x) => void ((x as any)[k] = Number(e.currentTarget.value)), k)} onDblClick={() => set((x) => void ((x as any)[k] = 0), k)} />
            <span class="mono small">{(adj[k] as number).toFixed(2)}</span>
          </div>
        ))}
        <h4>Crop and turn</h4>
        <div class="grid2">
          <Field label="Straighten °"><Num value={adj.straighten ?? 0} min={-45} max={45} step={0.1} onChange={(v) => set((x) => void (x.straighten = v || undefined), 'straighten')} /></Field>
          <Field label="Turn"><Select value={String(adj.turns ?? 0)} onChange={(v) => set((x) => void (x.turns = Number(v) || undefined), 'turns')} options={[['0', 'Upright'], ['1', '90° right'], ['2', '180°'], ['3', '90° left']]} /></Field>
        </div>
        <Field label="Crop shape"><Select value="" onChange={(v) => {
          if (!v) return;
          const a = doc.value?.assets[pc.asset!];
          const ar = (a?.width ?? 16) / (a?.height ?? 9);
          const [n1, n2] = v.split('/').map(Number);
          const want = v === 'free' ? ar : n1 / (n2 || 1);
          const w = want >= ar ? 1 : want / ar, h = want >= ar ? ar / want : 1;
          set((x) => void (x.crop = v === 'free' ? undefined : [(1 - w) / 2, (1 - h) / 2, w, h]), 'crop');
        }} options={[['', 'Choose…'], ['free', 'Whole picture'], ['16/9', '16:9'], ['4/3', '4:3'], ['3/2', '3:2'], ['1', 'Square'], ['9/16', '9:16 upright'], ['4/5', '4:5 upright']]} /></Field>
        {adj.crop && <div class="grid4">{(['X', 'Y', 'W', 'H'] as const).map((n, i) => <Field key={n} label={n}><Num value={Math.round(adj.crop![i] * 1000) / 1000} min={0} max={1} step={0.005} onChange={(v) => set((x) => { const c = [...(x.crop ?? [0, 0, 1, 1])] as [number, number, number, number]; c[i] = v; x.crop = c; }, 'crop')} /></Field>)}</div>}
        <h4>Use it</h4>
        <div class="row wrap">
          <button class="small" onClick={toTimeline}>Put on the timeline</button>
          <button class="small" onClick={() => void exportIt('jpeg', 'media')}>Save a JPEG into media</button>
          <button class="small" onClick={() => void exportIt('png', 'file')}>Export PNG…</button>
          <button class="small" onClick={() => void exportIt('jpeg', 'file')}>Export JPEG…</button>
        </div>
      </div>
    </div>
  );
}
