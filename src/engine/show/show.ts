// Shows (WATCHOUT-like): the media cues of show timelines become layers on their stage, timed by each timeline's
// transport on the shared show clock, so every computer shows the same frame. Pictures and videos play through
// cue-media layers (synced to the position); any other layer type (text, colour, camera, stream, composition, nodes,
// sketch, 3D model …) is placed as it is.

import * as THREE from 'three';
import type { Asset, CueBlend, CueTweenProp, Exhibit, Layer, MediaCue, Timeline } from '../../shared/model';
import { trackValue } from '../scene';

export interface ShowTransport {
  playing: boolean;
  origin: number;
  pos: number;
  shown?: boolean;
}

/** A timeline's position (s) at show time t (ms), or null when it shows nothing (stopped). */
export function showPosition(def: Timeline, tr: ShowTransport | undefined, t: number): { pos: number; playing: boolean } | null {
  if (!tr?.shown) return null;
  if (!tr.playing) return { pos: tr.pos, playing: false };
  let pos = (t - tr.origin) / 1000;
  if (def.loop && def.duration > 0) pos = ((pos % def.duration) + def.duration) % def.duration;
  else pos = Math.min(pos, def.duration);
  return { pos, playing: true };
}

/** A cue's property at `rel` seconds into it (its tween, else its own value). */
export function cueValue(cue: MediaCue, prop: CueTweenProp, rel: number): number {
  const tw = cue.tweens?.find((x) => x.prop === prop);
  const v = tw?.keys.length ? trackValue(tw.keys, rel) : null;
  if (v !== null) return v;
  switch (prop) {
    case 'x': return cue.x;
    case 'y': return cue.y;
    case 'scale': return cue.scale ?? 1;
    case 'rotation': return cue.rotation ?? 0;
    case 'opacity': return cue.opacity ?? 1;
    case 'volume': return cue.volume ?? 1;
    default: return 0;
  }
}

/** Fades in and out (0–1) at `rel` seconds into a cue. */
export function cueFade(cue: MediaCue, rel: number): number {
  const a = cue.fadeIn > 0 ? Math.min(1, Math.max(0, rel / cue.fadeIn)) : 1;
  const b = cue.fadeOut > 0 ? Math.min(1, Math.max(0, (cue.duration - rel) / cue.fadeOut)) : 1;
  return a * b;
}

/** The rectangle a cue covers at `rel` (crop applied): centre, size and rotation on the stage. */
export function cueRect(cue: MediaCue, rel: number) {
  const s = cueValue(cue, 'scale', rel);
  const w = cue.w * s, h = cue.h * s;
  const clamp = (v: number) => Math.max(0, Math.min(0.98, v));
  const cl = clamp(cueValue(cue, 'cropL', rel)), ct = clamp(cueValue(cue, 'cropT', rel));
  const cr = Math.min(clamp(cueValue(cue, 'cropR', rel)), 0.99 - cl), cb = Math.min(clamp(cueValue(cue, 'cropB', rel)), 0.99 - ct);
  const rot = cueValue(cue, 'rotation', rel);
  const a = (rot * Math.PI) / 180;
  // The visible part stays where it was in the whole picture.
  const dx = ((cl - cr) * w) / 2, dy = ((ct - cb) * h) / 2;
  const cx = cueValue(cue, 'x', rel) + dx * Math.cos(a) - dy * Math.sin(a);
  const cy = cueValue(cue, 'y', rel) + dx * Math.sin(a) + dy * Math.cos(a);
  return { cx, cy, w: w * (1 - cl - cr), h: h * (1 - ct - cb), rotation: rot, crop: [cl, ct, cr, cb] as [number, number, number, number] };
}

/** The layer of a cue at `rel` seconds into it, at show time t (ms). */
export function cueLayer(cue: MediaCue, id: string, rel: number, playing: boolean, t: number, asset: (id: string) => Asset | undefined): Layer {
  const r = cueRect(cue, rel);
  const fade = cueFade(cue, rel);
  const opacity = Math.max(0, Math.min(1, cueValue(cue, 'opacity', rel))) * fade;
  const base = { id, name: cue.name, x: r.cx - r.w / 2, y: r.cy - r.h / 2, w: r.w, h: r.h, rotation: r.rotation, opacity, visible: true, locked: false } as Layer;
  if (cue.source.kind === 'asset') {
    const a = asset(cue.source.asset);
    const rate = cue.rate || 1;
    const len = a?.duration ?? 0;
    const pass = cue.loop && len > (cue.inPoint || 0) ? (len - (cue.inPoint || 0)) / rate : 0;
    base.type = 'cue-media' as Layer['type'];
    base.props = {
      asset: cue.source.asset, fit: 'fill', start: cue.inPoint || 0, rate, at: t - rel * 1000, paused: playing ? null : t, pass, loop: false,
      gain: Math.max(0, Math.min(1, cueValue(cue, 'volume', rel))) * fade, crop: r.crop, blend: cue.blend ?? 'normal',
    };
  } else {
    base.type = cue.source.type;
    base.props = { ...cue.source.props, blend: cue.blend ?? 'normal' };
  }
  return base;
}

/** Seconds ahead that coming cues are loaded. */
const PRELOAD = 3;

/** The media cues showing on a stage (screen) at show time t, back to front (and those about to start, unseen). */
export function stageLayers(doc: Exhibit | null, timelines: Record<string, ShowTransport> | undefined, screen: string, t: number, asset: (id: string) => Asset | undefined): Layer[] {
  if (!doc) return [];
  const first = doc.screens[0]?.id ?? '';
  const out: Layer[] = [];
  for (const tl of doc.timelines) {
    if (!tl.layers?.length || (tl.stage || first) !== screen) continue;
    const p = showPosition(tl, timelines?.[tl.id], t);
    if (!p) continue;
    for (let i = tl.layers.length - 1; i >= 0; i--) {
      const row = tl.layers[i];
      if (row.muted) continue;
      for (const cue of row.cues) {
        const rel = p.pos - cue.start;
        if (rel >= cue.duration) continue;
        if (rel < 0) {
          // Coming up: loaded (paused at its first frame, unseen) so it starts on time.
          if (!p.playing || rel < -PRELOAD) continue;
          const l = cueLayer(cue, `show:${tl.id}:${cue.id}`, 0, false, t, asset);
          l.opacity = 0;
          if (l.props.gain !== undefined) l.props.gain = 0;
          out.push(l);
          continue;
        }
        out.push(cueLayer(cue, `show:${tl.id}:${cue.id}`, rel, p.playing, t, asset));
      }
    }
  }
  return out;
}

/** Sets a layer's blending (show cues: add, screen, multiply). */
export function applyBlend(material: THREE.Material, mode: CueBlend | undefined) {
  const m = material as THREE.Material & { userData: { blend?: string } };
  const want = mode ?? 'normal';
  if (m.userData.blend === want) return;
  m.userData.blend = want;
  // Multiply and screen work on the picture faded by its opacity (premultiplied).
  m.premultipliedAlpha = want === 'multiply' || want === 'screen';
  if (want === 'add') m.blending = THREE.AdditiveBlending;
  else if (want === 'multiply') {
    m.blending = THREE.CustomBlending;
    m.blendEquation = THREE.AddEquation;
    m.blendSrc = THREE.DstColorFactor;
    m.blendDst = THREE.OneMinusSrcAlphaFactor;
  } else if (want === 'screen') {
    m.blending = THREE.CustomBlending;
    m.blendEquation = THREE.AddEquation;
    m.blendSrc = THREE.OneFactor;
    m.blendDst = THREE.OneMinusSrcColorFactor;
  } else m.blending = THREE.NormalBlending;
  m.needsUpdate = true;
}

/** The size a new cue of a media file takes at scale 1: its pixels, fitted inside the stage. */
export function naturalSize(a: Asset | undefined, stageW: number, stageH: number): [number, number] {
  const w = a?.width || stageW, h = a?.height || stageH;
  const k = Math.min(1, stageW / w, stageH / h);
  return [Math.round(w * k), Math.round(h * k)];
}

/** HH:MM:SS.ff (frames at 30 a second). */
export function timecode(s: number): string {
  const t = Math.max(0, s);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = Math.floor(t % 60), ff = Math.floor((t % 1) * 30 + 1e-6);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(sec)}.${p(ff)}`;
}

/** Reads 1:23.5, 83.5, 00:01:23.15 (frames after the dot when there are two colons). */
export function parseTime(text: string): number | null {
  const parts = text.trim().split(':');
  if (!parts.length || parts.some((x) => x === '' || Number.isNaN(Number(x)))) return null;
  if (parts.length === 3) {
    const [h, m, s] = parts;
    const [whole, ff] = s.split('.');
    return Number(h) * 3600 + Number(m) * 60 + Number(whole) + (ff ? Number(ff) / 30 : 0);
  }
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  return Number(parts[0]);
}
