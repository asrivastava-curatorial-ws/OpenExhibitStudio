// Draws film timelines: every video track from V1 up, each clip's picture made from its source
// (media, a compound clip, a multicam angle, a title, a generator, something of the exhibit),
// fitted to the frame, put through its composite, its grade and its effects, then cropped,
// transformed and blended onto the tracks below — with transitions between clips, adjustment clips
// that change everything under them, and subtitles shown or burnt in.
//
// Two ways of getting source frames: for playing (the viewer and the Film layer) each clip's media
// follows the playhead; for exact renders (Deliver) every frame is decoded before it is drawn —
// original files decoded by FFmpeg in the core, or the viewer's own media sought frame by frame.

import * as THREE from 'three';
import type { Film, FilmClip, FilmSource, FilmTimeline, FilmTrack } from '../../shared/film';
import { clipAt, clipEnd, clipOpacityAt, clipValue, exactFps, frameSeconds, gradeIsNeutral, sourceTime, speedAt, subtitleCues, tracksOf, transitionSpan, valueAt } from '../../shared/film';
import type { ClipSource } from '../../shared/model';
import { assetUrl } from '../../shared/api';
import { blend, place } from '../live/blend';
import { EffectStack, EFFECT, defaultParams } from '../live/effects';
import { PRELUDE, QUAD_VERT, TargetPool, copy, fill, linearColor, makeTarget, pass } from '../live/gl';
import type { LiveRenderer } from '../live/registry';
import { createSource, sourceKey, type SourceFrame, type SourceView } from '../live/sources';
import { GradeRunner, LutLibrary } from './grade';
import { drawSubtitle, drawTitle } from './titles';
import { runTransition } from './transitions';

export interface FilmRenderOptions {
  /** Playing (media follows the playhead) or still (media is sought). */
  playing?: boolean;
  /** Playback rate (1 normal, negative backwards). */
  rate?: number;
  /** Size of the picture as a part of the timeline's (previews draw smaller). */
  scale?: number;
  /** Language of titles and subtitles. */
  lang?: string;
  /** Subtitles: not drawn, drawn (viewer), burnt into renders. */
  subtitles?: 'none' | 'show' | 'burn';
  /** Draw without grades (the Colour page's bypass) or effects. */
  noGrades?: boolean;
  noFx?: boolean;
  /** Draw exactly (Deliver): frames come from `prepare`. */
  exact?: boolean;
  /** Only these tracks (solo). */
  tracks?: Set<string>;
  /** A clip drawn with its grade replaced (the Colour page's preview of a still). */
  gradeOverride?: { clip: string; grade: import('../../shared/film').Grade };
  /** Show a node's matte (highlight) on a clip. */
  highlight?: { clip: string; node: string; mode: 'matte' | 'highlight' };
}

interface ClipState {
  key: string;
  view: SourceView | null;
  fx: EffectStack;
  canvas?: HTMLCanvasElement;
  canvasTex?: THREE.CanvasTexture;
  canvasKey?: string;
  exact?: ExactFrames;
  used: number;
}

/** Exact frames of one clip's media for renders. */
interface ExactFrames {
  /** Core decoder session (originals) and where it is in the timeline. */
  session?: string;
  next?: number;
  frameBytes?: number;
  w: number;
  h: number;
  deep: boolean;
  tex?: THREE.DataTexture;
  /** A video element sought frame by frame (when the core cannot decode). */
  video?: HTMLVideoElement;
  videoTex?: THREE.Texture;
  ready: boolean;
}

const fitMat = new THREE.ShaderMaterial({
  uniforms: { src: { value: null }, flip: { value: 0 }, srcSize: { value: new THREE.Vector2(1, 1) }, dstSize: { value: new THREE.Vector2(1, 1) }, fit: { value: 0 }, rot: { value: 0 } },
  vertexShader: QUAD_VERT,
  fragmentShader: `${PRELUDE}
uniform sampler2D src; uniform float flip; uniform vec2 srcSize; uniform vec2 dstSize; uniform int fit; uniform float rot;
void main() {
  vec2 s = srcSize; if (abs(rot) > 0.5) s = s.yx;
  vec2 fitted = fit == 2 ? dstSize : fit == 3 ? s : fit == 1 ? s * max(dstSize.x / s.x, dstSize.y / s.y) : s * min(dstSize.x / s.x, dstSize.y / s.y);
  vec2 p = (vUv - 0.5) * dstSize / fitted;
  if (abs(p.x) > 0.5 || abs(p.y) > 0.5) { gl_FragColor = vec4(0.0); return; }
  if (rot > 0.5) p = vec2(-p.y, p.x); else if (rot < -0.5) p = vec2(p.y, -p.x);
  vec2 uv = p + 0.5;
  if (flip > 0.5) uv.y = 1.0 - uv.y;
  gl_FragColor = texture2D(src, uv);
}`,
  depthTest: false, depthWrite: false, toneMapped: false,
});

const transformMat = new THREE.ShaderMaterial({
  uniforms: {
    src: { value: null }, res: { value: new THREE.Vector2(1, 1) }, zoom: { value: new THREE.Vector2(1, 1) }, pos: { value: new THREE.Vector2() }, rot: { value: 0 },
    anchor: { value: new THREE.Vector2() }, flipH: { value: 0 }, flipV: { value: 0 }, crop: { value: new THREE.Vector4() }, cropSoft: { value: 0 },
    pitch: { value: 0 }, yaw: { value: 0 }, view: { value: new THREE.Vector4(0, 0, 1, 1) },
  },
  vertexShader: QUAD_VERT,
  fragmentShader: `${PRELUDE}
uniform sampler2D src; uniform vec2 res; uniform vec2 zoom; uniform vec2 pos; uniform float rot; uniform vec2 anchor;
uniform float flipH; uniform float flipV; uniform vec4 crop; uniform float cropSoft; uniform float pitch; uniform float yaw; uniform vec4 view;
void main() {
  // Frame pixels about the centre; undo the move, the turn round the anchor and the zoom.
  vec2 p = (vUv - 0.5) * res - pos;
  p = rot2(p - anchor, -rot) + anchor;
  // Pitch and yaw: a plane turned in depth (simple perspective).
  if (pitch != 0.0 || yaw != 0.0) {
    float f = res.y * 1.5;
    vec3 d = vec3(p, f);
    d.yz = rot2(d.yz, pitch); d.xz = rot2(d.xz, yaw);
    p = d.xy * f / max(d.z, 1.0);
  }
  p = (p - anchor) / max(abs(zoom), vec2(1e-4)) + anchor;
  vec2 uv = p / res + 0.5;
  // Dynamic zoom: the part of the picture shown (x, y, w, h of 0..1).
  uv = view.xy + uv * view.zw;
  if (flipH > 0.5) uv.x = 1.0 - uv.x;
  if (flipV > 0.5) uv.y = 1.0 - uv.y;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { gl_FragColor = vec4(0.0); return; }
  float s = max(cropSoft, 1e-4);
  float m = smoothstep(crop.x - s * 0.0, crop.x + s, uv.x) * smoothstep(crop.y - s * 0.0, crop.y + s, 1.0 - uv.x)
          * smoothstep(crop.w - s * 0.0, crop.w + s, uv.y) * smoothstep(crop.z - s * 0.0, crop.z + s, 1.0 - uv.y);
  if (cropSoft <= 0.0) m = step(crop.x, uv.x) * step(crop.y, 1.0 - uv.x) * step(crop.w, uv.y) * step(crop.z, 1.0 - uv.y);
  vec4 c = texture2D(src, uv);
  gl_FragColor = vec4(c.rgb, c.a * m);
}`,
  depthTest: false, depthWrite: false, toneMapped: false,
});

const readMat = new THREE.ShaderMaterial({
  uniforms: { src: { value: null }, box: { value: new THREE.Vector4(0, 0, 1, 1) } },
  vertexShader: QUAD_VERT,
  // Linear → code values, top row first (read-back order); the picture letterboxed into `box` (top-down).
  fragmentShader: `precision highp float; uniform sampler2D src; uniform vec4 box; varying vec2 vUv;
    vec3 s(vec3 c){ return mix(c*12.92, 1.055*pow(max(c,0.0), vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); }
    void main(){
      vec2 o = vUv;
      if (o.x < box.x || o.y < box.y || o.x > box.z || o.y > box.w) { gl_FragColor = vec4(0.0); return; }
      vec2 t = (o - box.xy) / (box.zw - box.xy);
      vec4 c = texture2D(src, vec2(t.x, 1.0 - t.y));
      gl_FragColor = vec4(clamp(s(c.rgb), 0.0, 1.0), clamp(c.a, 0.0, 1.0));
    }`,
  depthTest: false, depthWrite: false, toneMapped: false,
});

/** 16-bit code values → linear half floats (renders of 10-bit and better sources). */
let decode16: Uint16Array | null = null;
function lin16(): Uint16Array {
  if (decode16) return decode16;
  decode16 = new Uint16Array(65536);
  for (let i = 0; i < 65536; i++) {
    const c = i / 65535;
    decode16[i] = THREE.DataUtils.toHalfFloat(c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  }
  return decode16;
}

/** Media seconds of a frame of a clip, kept inside the file. */
function mediaTime(tl: FilmTimeline, c: FilmClip, f: number, length: number): number {
  const t = sourceTime(tl, c, f + 0.5) - 0.5 * (speedAt(c, f - c.start) / exactFps(tl.fps));
  return Math.max(0, Math.min(Number.isFinite(length) ? length - 1e-3 : t, t));
}

export class FilmRenderer {
  private states = new Map<string, ClipState>();
  private pools = new Map<string, TargetPool>();
  private frameNo = 0;
  private grade: GradeRunner;
  private subCanvas: HTMLCanvasElement | null = null;
  private subTex: THREE.CanvasTexture | null = null;
  private subKey = '';
  private outTargets = new Map<string, THREE.WebGLRenderTarget>();
  private depth = 0;
  private readTarget: THREE.WebGLRenderTarget | null = null;

  constructor(public live: LiveRenderer) {
    this.grade = new GradeRunner(new LutLibrary(async (asset) => {
      const a = live.host.assets.asset(asset);
      if (!a) throw new Error('no LUT');
      const r = await fetch(assetUrl(a));
      if (!r.ok) throw new Error(`cannot read ${a.name}`);
      return r.text();
    }));
  }

  private get r(): THREE.WebGLRenderer {
    return this.live.host.renderer;
  }

  private pool(w: number, h: number): TargetPool {
    const k = `${w}x${h}`;
    let p = this.pools.get(k);
    if (!p) {
      p = new TargetPool(w, h);
      this.pools.set(k, p);
    }
    return p;
  }

  /** The picture of a timeline at a frame (linear light, upright). */
  render(film: Film, tl: FilmTimeline, frame: number, o: FilmRenderOptions = {}): SourceFrame | null {
    if (this.depth > 4) return null;
    this.frameNo++;
    const scale = o.scale ?? 1;
    const w = Math.max(2, Math.round(tl.width * scale)), h = Math.max(2, Math.round(tl.height * scale));
    const pool = this.pool(w, h);
    const key = `${tl.id}:${w}x${h}:${this.depth}`;
    let out = this.outTargets.get(key);
    if (!out || out.width !== w || out.height !== h) {
      out?.dispose();
      out = makeTarget(w, h);
      this.outTargets.set(key, out);
    }
    const r = this.r;
    let acc = pool.take();
    fill(r, acc, tl.background ? linearColor(tl.background) : [0, 0, 0, 0]);
    for (const track of tracksOf(tl, 'video')) {
      if (!track.on || (o.tracks && !o.tracks.has(track.id))) continue;
      const layer = this.trackLayer(film, tl, track, frame, pool, o, acc);
      if (!layer) continue;
      if (layer.adjust) {
        pool.give(acc);
        acc = layer.target;
        continue;
      }
      const next = pool.take();
      blend(r, next, acc.texture, layer.target.texture, layer.mode, layer.opacity);
      pool.give(layer.target);
      pool.give(acc);
      acc = next;
    }
    if (o.subtitles && o.subtitles !== 'none') this.drawSubtitles(tl, frame, acc, pool, o.lang ?? 'en', scale);
    copy(r, acc.texture, out);
    pool.give(acc);
    return { tex: out.texture, flip: false, w, h };
  }

  /** One track at a frame: its clip's layer (or a transition between two), or null. */
  private trackLayer(film: Film, tl: FilmTimeline, track: FilmTrack, f: number, pool: TargetPool, o: FilmRenderOptions, below: THREE.WebGLRenderTarget):
    { target: THREE.WebGLRenderTarget; mode: string; opacity: number; adjust?: boolean } | null {
    // A transition into a clip covers this frame?
    for (const c of tl.clips) {
      if (c.track !== track.id || !c.trans || c.on === false) continue;
      const span = transitionSpan(tl, c);
      if (!span || f < span.from || f >= span.to) continue;
      const p = (f - span.from + 0.5) / Math.max(1, span.to - span.from);
      const pe = c.trans.ease === 'smooth' ? p * p * (3 - 2 * p) : c.trans.ease === 'in' ? p * p : c.trans.ease === 'out' ? 1 - (1 - p) * (1 - p) : p;
      const b = this.clipLayer(film, tl, c, f, pool, o, below);
      const a = span.prev && span.prev.on !== false ? this.clipLayer(film, tl, span.prev, f, pool, o, below) : null;
      const empty = a ?? pool.take();
      if (!a) fill(this.r, empty, [0, 0, 0, 0]);
      const t = pool.take();
      runTransition(this.r, t, empty.texture, b?.texture ?? empty.texture, c.trans.kind, pe, c.trans.params ?? {});
      pool.give(empty);
      if (b) pool.give(b);
      return { target: t, mode: c.video?.blend ?? 'normal', opacity: 1 };
    }
    const c = clipAt(tl, track.id, f);
    if (!c || c.on === false) return null;
    const layer = this.clipLayer(film, tl, c, f, pool, o, below);
    if (!layer) return null;
    const rel = f - c.start;
    return { target: layer, mode: c.video?.blend ?? 'normal', opacity: clipOpacityAt(c, rel), adjust: c.src.kind === 'adjustment' };
  }

  private state(c: FilmClip, srcKey: string): ClipState {
    let s = this.states.get(c.id);
    if (!s || s.key !== srcKey) {
      if (s) this.release(s);
      s = { key: srcKey, view: null, fx: new EffectStack(), used: this.frameNo };
      this.states.set(c.id, s);
    }
    s.used = this.frameNo;
    return s;
  }

  private release(s: ClipState) {
    s.view?.dispose();
    s.fx.dispose();
    s.canvasTex?.dispose();
    if (s.exact) this.closeExact(s.exact);
  }

  /** What a clip's source shows at frame f (not yet fitted): a texture with its size and orientation. */
  private sourceFrame(film: Film, tl: FilmTimeline, c: FilmClip, f: number, w: number, h: number, o: FilmRenderOptions): SourceFrame | null {
    const src = c.src;
    const rel = f - c.start;
    const host = this.live.host;
    switch (src.kind) {
      case 'compound': {
        const inner = film.timelines.find((t) => t.id === src.timeline);
        if (!inner || inner === tl) return null;
        const at = Math.round(sourceTime(tl, c, f + 0.5) * exactFps(inner.fps) - 0.5);
        this.depth++;
        try {
          const frame = this.render(film, inner, Math.max(0, at), { ...o, subtitles: 'none', scale: (o.scale ?? 1) * (tl.width / Math.max(1, inner.width)) });
          return frame;
        } finally {
          this.depth--;
        }
      }
      case 'title': {
        const s = this.state(c, 'title');
        const key = `${JSON.stringify(src.title)}|${rel}|${c.length}|${w}x${h}|${o.lang}`;
        if (!s.canvas || s.canvas.width !== w || s.canvas.height !== h) {
          s.canvas = document.createElement('canvas');
          s.canvas.width = w;
          s.canvas.height = h;
          s.canvasTex?.dispose();
          s.canvasTex = new THREE.CanvasTexture(s.canvas);
          s.canvasTex.colorSpace = THREE.SRGBColorSpace;
          s.canvasTex.flipY = false;
        }
        if (s.canvasKey !== key) {
          s.canvasKey = key;
          drawTitle(s.canvas.getContext('2d')!, src.title, w, h, rel, c.length, exactFps(tl.fps), o.lang ?? 'en', w / tl.width);
          s.canvasTex!.needsUpdate = true;
        }
        return { tex: s.canvasTex!, flip: true, w, h };
      }
      case 'adjustment':
      case 'subtitle':
        return null;
      default: {
        // Media, multicam angles, generators and the exhibit's own pictures: the Mixer's sources.
        let clipSrc: ClipSource | null = null;
        let time = 0;
        let length = Infinity;
        if (src.kind === 'media') {
          const a = host.assets.asset(src.asset);
          if (!a || (a.kind !== 'video' && a.kind !== 'image')) return null;
          clipSrc = { type: 'media', asset: src.asset };
          length = a.kind === 'video' ? a.duration ?? Infinity : Infinity;
          time = mediaTime(tl, c, f, length);
        } else if (src.kind === 'multicam') {
          const m = film.multicams.find((x) => x.id === src.multicam);
          const angle = m?.angles[src.angle];
          const a = angle ? host.assets.asset(angle.asset) : undefined;
          if (!m || !angle || !a) return null;
          clipSrc = { type: 'media', asset: angle.asset };
          length = a.duration ?? Infinity;
          time = Math.max(0, Math.min(length - 1e-3, sourceTime(tl, c, f) + angle.offset));
        } else if (src.kind === 'generator') {
          clipSrc = { type: 'generator', gen: src.gen, params: src.params };
          time = sourceTime(tl, c, f);
        } else if (src.kind === 'exhibit') {
          time = sourceTime(tl, c, f);
          if (src.of === 'scene') clipSrc = { type: 'scene', scene: src.id };
          else if (src.of === 'network') clipSrc = { type: 'nodes', network: src.id } as ClipSource;
          else if (src.of === 'composition') clipSrc = { type: 'composition', comp: src.id } as ClipSource;
          else clipSrc = { type: src.of, [src.of]: src.id } as unknown as ClipSource;
        }
        if (!clipSrc) return null;
        const s = this.state(c, sourceKey(clipSrc) + (src.kind === 'multicam' ? `:${src.angle}` : ''));
        if (o.exact && (src.kind === 'media' || src.kind === 'multicam')) {
          const a = host.assets.asset(clipSrc.type === 'media' ? clipSrc.asset : '');
          if (a?.kind === 'video') return this.exactFrame(s, a.id, time);
        }
        if (!s.view) s.view = createSource(clipSrc, host);
        if (!s.view) return null;
        const params = src.kind === 'generator' ? src.params : {};
        const rate = o.playing ? (o.rate ?? 1) * (c.speed ?? 1) : 0;
        return s.view.render({ r: this.r, host, live: this.live, frame: this.live.frame, w, h, beat: 0 }, { time, rate, volume: 0, audible: false, params });
      }
    }
  }

  /**
   * One clip's picture at frame f, frame-sized with transparency: source fitted, composite,
   * grade, effects, then crop and transform. Adjustment clips work on the picture below.
   */
  /** A clip's picture before its composite (its source fitted to the frame): what Effect In gives its nodes. */
  clipInput(film: Film, tl: FilmTimeline, c: FilmClip, f: number, o: FilmRenderOptions = {}): SourceFrame | null {
    const scale = o.scale ?? 1;
    const w = Math.max(2, Math.round(tl.width * scale)), h = Math.max(2, Math.round(tl.height * scale));
    const pool = this.pool(w, h);
    const below = pool.take();
    fill(this.r, below, [0, 0, 0, 0]);
    const t = this.clipLayer(film, tl, c, Math.max(c.start, Math.min(clipEnd(c) - 1, f)), pool, o, below, true);
    pool.give(below);
    if (!t) return null;
    const key = `input:${c.id}:${w}x${h}`;
    let out = this.outTargets.get(key);
    if (!out) this.outTargets.set(key, (out = makeTarget(w, h)));
    copy(this.r, t.texture, out);
    pool.give(t);
    return { tex: out.texture, flip: false, w, h };
  }

  private clipLayer(film: Film, tl: FilmTimeline, c: FilmClip, f: number, pool: TargetPool, o: FilmRenderOptions, below: THREE.WebGLRenderTarget, inputOnly = false): THREE.WebGLRenderTarget | null {
    const r = this.r;
    const { w, h } = pool;
    const rel = f - c.start;
    let base: THREE.WebGLRenderTarget;
    if (c.src.kind === 'adjustment') {
      base = pool.take();
      copy(r, below.texture, base);
    } else {
      const sf = this.sourceFrame(film, tl, c, f, w, h, o);
      if (!sf) return null;
      base = pool.take();
      const v = c.video;
      const u = fitMat.uniforms;
      u.src.value = sf.tex;
      u.flip.value = sf.flip ? 1 : 0;
      u.srcSize.value.set(Math.max(1, sf.w), Math.max(1, sf.h));
      u.dstSize.value.set(w, h);
      u.fit.value = { fit: 0, fill: 1, stretch: 2, none: 3 }[v?.fit ?? 'fit'] ?? 0;
      // Media rotated by the camera (phones): upright.
      const a = c.src.kind === 'media' ? this.live.host.assets.asset(c.src.asset) : undefined;
      const turn = a?.media?.video?.rotation ?? 0;
      u.rot.value = turn === 90 || turn === -270 ? 1 : turn === -90 || turn === 270 ? -1 : 0;
      if (u.fit.value === 3) {
        // Own size: in timeline pixels, scaled with the preview.
        const k = w / tl.width;
        u.srcSize.value.set(Math.max(1, sf.w * k), Math.max(1, sf.h * k));
      }
      pass.run(r, fitMat, base);
    }
    if (inputOnly) return base;
    let cur = base;
    const swap = (next: THREE.WebGLRenderTarget) => {
      if (next !== cur) pool.give(cur);
      cur = next;
    };
    // Composite: a node network with Effect In and Out.
    if (c.comp && !o.noFx) {
      const res = this.live.networkEffect(`film:${c.id}`, c.comp, '', { tex: cur.texture, flip: false, w, h }, { time: frameSeconds(tl, rel) });
      if (res) {
        const t = pool.take();
        copy(r, res.tex, t, res.flip);
        swap(t);
      }
    }
    // Grade.
    const grade = o.gradeOverride?.clip === c.id ? o.gradeOverride.grade : c.grade;
    if (!o.noGrades && grade && !gradeIsNeutral(grade)) {
      const code = pool.take();
      this.grade.encode(r, cur.texture, false, code);
      const keys = grade.keys;
      const values = keys ? (path: string, v: number) => valueAt(keys[path], rel, v) : undefined;
      const hl = o.highlight?.clip === c.id ? o.highlight : null;
      const graded = hl ? this.grade.matte(r, grade, hl.node, code.texture, pool, rel) : this.grade.run(r, grade, code.texture, pool, values, undefined, rel);
      pool.give(code);
      if (graded) {
        const lin = pool.take();
        if (hl) this.highlightPass(graded.texture, cur.texture, lin, hl.mode);
        else this.grade.decode(r, graded.texture, lin);
        pool.give(graded);
        // Keep the source's transparency.
        const t = pool.take();
        this.keepAlpha(lin.texture, cur.texture, t);
        pool.give(lin);
        swap(t);
      }
    }
    // Effects.
    if (c.fx?.length && !o.noFx) {
      const s = this.state(c, this.states.get(c.id)?.key ?? 'fx');
      const res = s.fx.run(r, c.fx, cur.texture, pool, {
        time: frameSeconds(tl, rel), beat: 0,
        values: (inst, def) => {
          const out = { ...defaultParams(def), ...inst.params };
          for (const p of def.params) {
            const k = c.keys?.[`fx.${inst.id}.${p.key}`];
            if (k?.length && typeof out[p.key] === 'number') out[p.key] = valueAt(k, rel, out[p.key] as number);
          }
          return out;
        },
        network: (key, network, op, input, ww, hh, params) => this.live.networkEffect(`film:${c.id}:${key}`, network, op, { tex: input, flip: false, w: ww, h: hh }, params),
      });
      if (res.target) swap(res.target);
    }
    // Crop, transform and dynamic zoom.
    const v = c.video;
    if (v) {
      const k = w / tl.width;
      const val = (p: string, d: number) => clipValue(c, p, rel, d);
      const zx = val('video.zoom.x', v.zoom[0]), zy = val('video.zoom.y', v.zoom[1]);
      const px = val('video.pos.x', v.pos[0]) * k, py = val('video.pos.y', v.pos[1]) * k;
      const rot = val('video.rot', v.rot);
      const crop = v.crop.map((x, i) => val(`video.crop.${i}`, x));
      const moved = zx !== 1 || zy !== 1 || px || py || rot || v.flipH || v.flipV || crop.some((x) => x > 0) || v.pitch || v.yaw || v.dynZoom?.on;
      if (moved) {
        const u = transformMat.uniforms;
        u.src.value = cur.texture;
        u.res.value.set(w, h);
        u.zoom.value.set(zx, zy);
        u.pos.value.set(px, -py);
        u.rot.value = (-rot * Math.PI) / 180;
        u.anchor.value.set(v.anchor[0] * k, -v.anchor[1] * k);
        u.flipH.value = v.flipH ? 1 : 0;
        u.flipV.value = v.flipV ? 1 : 0;
        u.crop.value.set(crop[0], crop[1], crop[2], crop[3]);
        u.cropSoft.value = v.cropSoft ?? 0;
        u.pitch.value = ((v.pitch ?? 0) * Math.PI) / 180;
        u.yaw.value = ((v.yaw ?? 0) * Math.PI) / 180;
        if (v.dynZoom?.on) {
          const t = Math.min(1, Math.max(0, rel / Math.max(1, c.length - 1)));
          const e = v.dynZoom.ease === 'smooth' ? t * t * (3 - 2 * t) : v.dynZoom.ease === 'in' ? t * t : v.dynZoom.ease === 'out' ? 1 - (1 - t) * (1 - t) : t;
          const a = v.dynZoom.from, b = v.dynZoom.to;
          const rect = a.map((x, i) => x + (b[i] - x) * e);
          u.view.value.set(rect[0], 1 - rect[1] - rect[3], rect[2], rect[3]);
        } else u.view.value.set(0, 0, 1, 1);
        const t = pool.take();
        pass.run(r, transformMat, t);
        swap(t);
      }
    }
    return cur;
  }

  private keepMat = new THREE.ShaderMaterial({
    uniforms: { rgb: { value: null }, alpha: { value: null } },
    vertexShader: QUAD_VERT,
    fragmentShader: 'precision highp float; varying vec2 vUv; uniform sampler2D rgb; uniform sampler2D alpha; void main(){ gl_FragColor = vec4(texture2D(rgb, vUv).rgb, texture2D(alpha, vUv).a); }',
    depthTest: false, depthWrite: false, toneMapped: false,
  });

  private keepAlpha(rgb: THREE.Texture, alpha: THREE.Texture, out: THREE.WebGLRenderTarget) {
    this.keepMat.uniforms.rgb.value = rgb;
    this.keepMat.uniforms.alpha.value = alpha;
    pass.run(this.r, this.keepMat, out);
  }

  private hlMat = new THREE.ShaderMaterial({
    uniforms: { graded: { value: null }, orig: { value: null }, mode: { value: 0 } },
    vertexShader: QUAD_VERT,
    fragmentShader: `precision highp float; varying vec2 vUv; uniform sampler2D graded; uniform sampler2D orig; uniform float mode;
      vec3 dec(vec3 c){ return mix(c/12.92, pow(max((c + 0.055)/1.055, 0.0), vec3(2.4)), step(0.04045, c)); }
      void main(){ vec4 g = texture2D(graded, vUv); float m = g.a;
        if (mode < 0.5) { gl_FragColor = vec4(vec3(dec(vec3(m))), 1.0); return; }
        vec3 o = texture2D(orig, vUv).rgb; gl_FragColor = vec4(mix(vec3(0.214), dec(g.rgb), m), 1.0); }`,
    depthTest: false, depthWrite: false, toneMapped: false,
  });

  private highlightPass(graded: THREE.Texture, orig: THREE.Texture, out: THREE.WebGLRenderTarget, mode: 'matte' | 'highlight') {
    this.hlMat.uniforms.graded.value = graded;
    this.hlMat.uniforms.orig.value = orig;
    this.hlMat.uniforms.mode.value = mode === 'matte' ? 0 : 1;
    pass.run(this.r, this.hlMat, out);
  }

  private drawSubtitles(tl: FilmTimeline, f: number, acc: THREE.WebGLRenderTarget, pool: TargetPool, lang: string, scale: number) {
    const tracks = tracksOf(tl, 'subtitle').filter((t) => t.on);
    if (!tracks.length) return;
    // The track in the language asked for, or the first one.
    const track = tracks.find((t) => t.lang === lang) ?? tracks[0];
    const c = clipAt(tl, track.id, f);
    const text = c && c.src.kind === 'subtitle' ? (typeof c.src.text === 'string' ? c.src.text : c.src.text[lang] ?? Object.values(c.src.text)[0] ?? '') : '';
    const key = `${text}|${acc.width}x${acc.height}`;
    if (!this.subCanvas || this.subCanvas.width !== acc.width || this.subCanvas.height !== acc.height) {
      this.subCanvas = document.createElement('canvas');
      this.subCanvas.width = acc.width;
      this.subCanvas.height = acc.height;
      this.subTex?.dispose();
      this.subTex = new THREE.CanvasTexture(this.subCanvas);
      this.subTex.colorSpace = THREE.SRGBColorSpace;
      this.subTex.flipY = true;
      this.subKey = '';
    }
    if (!text) return;
    if (key !== this.subKey) {
      this.subKey = key;
      drawSubtitle(this.subCanvas.getContext('2d')!, text, acc.width, acc.height, scale);
      this.subTex!.needsUpdate = true;
    }
    const t = pool.take();
    blend(this.r, t, acc.texture, this.subTex!, 'normal', 1);
    copy(this.r, t.texture, acc);
    pool.give(t);
  }

  // ---------------------------------------------------------------- exact frames

  private exactFrame(s: ClipState, asset: string, time: number): SourceFrame | null {
    const e = s.exact;
    if (!e?.ready) return null;
    if (e.tex) return { tex: e.tex, flip: true, w: e.w, h: e.h };
    if (e.videoTex) return { tex: e.videoTex, flip: true, w: e.w, h: e.h };
    void asset;
    void time;
    return null;
  }

  private closeExact(e: ExactFrames) {
    if (e.session) fetch('/api/film/decode/close', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: e.session }) }).catch(() => {});
    e.tex?.dispose();
    e.videoTex?.dispose();
    if (e.video) {
      e.video.removeAttribute('src');
      e.video.load();
    }
  }

  /**
   * Before drawing frame `f` exactly: every clip's media frame decoded. Originals come from the
   * core (FFmpeg) when `originals`; otherwise the media is sought and waited for.
   */
  async prepare(film: Film, tl: FilmTimeline, f: number, originals: boolean, deep: boolean): Promise<void> {
    const jobs: Promise<void>[] = [];
    const visit = (t: FilmTimeline, frame: number, depth: number) => {
      if (depth > 4) return;
      for (const track of tracksOf(t, 'video')) {
        if (!track.on) continue;
        const clips = new Set<FilmClip>();
        const at = clipAt(t, track.id, frame);
        if (at) clips.add(at);
        for (const c of t.clips) {
          if (c.track !== track.id || !c.trans) continue;
          const span = transitionSpan(t, c);
          if (span && frame >= span.from && frame < span.to) {
            clips.add(c);
            if (span.prev) clips.add(span.prev);
          }
        }
        for (const c of clips) {
          if (c.on === false) continue;
          if (c.src.kind === 'compound') {
            const inner = film.timelines.find((x) => x.id === (c.src as { timeline: string }).timeline);
            if (inner) visit(inner, Math.max(0, Math.round(sourceTime(t, c, frame + 0.5) * exactFps(inner.fps) - 0.5)), depth + 1);
            continue;
          }
          jobs.push(this.prepareClip(film, t, c, frame, originals, deep));
        }
      }
    };
    visit(tl, f, 0);
    await Promise.all(jobs);
    // Pictures load once.
    for (const c of tl.clips) {
      if (c.src.kind === 'media' && this.live.host.assets.asset(c.src.asset)?.kind === 'image') await this.live.host.assets.texture(c.src.asset).catch(() => {});
    }
    if (!this.grade.luts.ready(undefined)) await new Promise((res) => setTimeout(res, 0));
    for (const c of tl.clips) for (let i = 0; i < 100 && !this.grade.luts.ready(c.grade); i++) await new Promise((res) => setTimeout(res, 20));
  }

  private async prepareClip(film: Film, tl: FilmTimeline, c: FilmClip, f: number, originals: boolean, deep: boolean) {
    const host = this.live.host;
    let assetId = '';
    let time = 0;
    if (c.src.kind === 'media') {
      assetId = c.src.asset;
      const a = host.assets.asset(assetId);
      if (a?.kind !== 'video') return;
      time = mediaTime(tl, c, f, a.duration ?? Infinity);
    } else if (c.src.kind === 'multicam') {
      const src = c.src;
      const m = film.multicams.find((x) => x.id === src.multicam);
      const angle = m?.angles[src.angle];
      if (!angle) return;
      assetId = angle.asset;
      time = Math.max(0, sourceTime(tl, c, f) + angle.offset);
    } else return;
    const a = host.assets.asset(assetId)!;
    const s = this.state(c, sourceKey({ type: 'media', asset: assetId }) + (c.src.kind === 'multicam' ? `:${c.src.angle}` : ''));
    s.exact ??= { w: a.width ?? 1920, h: a.height ?? 1080, deep, ready: false };
    const e = s.exact;
    const speed = c.speed ?? 1;
    const steady = speed > 0 && !c.ramp?.length && c.src.kind === 'media';
    if (originals && steady && a.media?.video) {
      // FFmpeg streams the clip's frames in order; a jump opens a new stream.
      const w = a.media.video.width, h = a.media.video.height;
      const turned = Math.abs(a.media.video.rotation ?? 0) % 180 === 90;
      e.w = turned ? h : w;
      e.h = turned ? w : h;
      if (!e.session || e.next !== f) {
        if (e.session) this.closeExact({ ...e, tex: undefined, videoTex: undefined, video: undefined });
        const r = await fetch('/api/film/decode/open', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: a.path, from: time, speed, fps: tl.fps, width: e.w, height: e.h, depth: deep ? 16 : 8 }),
        });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error ?? 'could not decode');
        e.session = j.id;
        e.frameBytes = j.frame;
      }
      const r = await fetch(`/api/film/decode/read?id=${e.session}&n=1`);
      const buf = new Uint8Array(await r.arrayBuffer());
      e.next = f + 1;
      if (buf.length < (e.frameBytes ?? 1)) {
        // Past the end of the file: keep the last frame.
        e.ready = !!e.tex;
        return;
      }
      if (!e.tex || e.tex.image.width !== e.w || e.tex.image.height !== e.h || (e.tex.type === THREE.HalfFloatType) !== deep) {
        e.tex?.dispose();
        e.tex = deep
          ? new THREE.DataTexture(new Uint16Array(e.w * e.h * 4), e.w, e.h, THREE.RGBAFormat, THREE.HalfFloatType)
          : new THREE.DataTexture(new Uint8Array(e.w * e.h * 4), e.w, e.h, THREE.RGBAFormat, THREE.UnsignedByteType);
        if (!deep) e.tex.colorSpace = THREE.SRGBColorSpace;
        e.tex.minFilter = e.tex.magFilter = THREE.LinearFilter;
        e.tex.flipY = false;
      }
      if (deep) {
        const src = new Uint16Array(buf.buffer, buf.byteOffset, buf.length / 2);
        const dst = e.tex.image.data as Uint16Array;
        const lut = lin16();
        for (let i = 0; i < src.length; i++) dst[i] = (i & 3) === 3 ? THREE.DataUtils.toHalfFloat(src[i] / 65535) : lut[src[i]];
      } else (e.tex.image.data as Uint8Array).set(buf);
      e.tex.needsUpdate = true;
      e.ready = true;
      return;
    }
    // The viewer's media, sought to the frame.
    if (!e.video) {
      e.video = host.assets.video(assetId, false);
      e.videoTex = new THREE.Texture(e.video);
      e.videoTex.colorSpace = THREE.SRGBColorSpace;
      e.videoTex.flipY = false;
      e.videoTex.minFilter = e.videoTex.magFilter = THREE.LinearFilter;
      e.videoTex.generateMipmaps = false;
    }
    const v = e.video;
    if (v.readyState < 1) await new Promise<void>((ok) => v.addEventListener('loadedmetadata', () => ok(), { once: true }));
    e.w = v.videoWidth;
    e.h = v.videoHeight;
    const target = Math.min(time + 0.25 / exactFps(tl.fps), (v.duration || Infinity) - 0.01);
    if (Math.abs(v.currentTime - target) > 1e-4 || v.readyState < 2) {
      await new Promise<void>((ok) => {
        const done = () => ok();
        v.addEventListener('seeked', done, { once: true });
        v.currentTime = Math.max(0, target);
        setTimeout(done, 5000);
      });
      // Wait until the frame is really there.
      if ('requestVideoFrameCallback' in v) await new Promise<void>((ok) => { (v as any).requestVideoFrameCallback(() => ok()); setTimeout(ok, 200); });
    }
    e.videoTex!.needsUpdate = true;
    e.ready = true;
  }

  /**
   * Reads a rendered frame back as code values: RGBA 8-bit, or 16-bit (little-endian) for deep renders.
   */
  read(frame: SourceFrame, deep: boolean, size?: { w: number; h: number }): Uint8Array {
    const r = this.r;
    const w = size?.w ?? frame.w, h = size?.h ?? frame.h;
    // A picture of another shape sits in the middle (black or clear around it).
    const pa = frame.w / Math.max(1, frame.h), oa = w / Math.max(1, h);
    if (Math.abs(pa - oa) < 1e-3) readMat.uniforms.box.value.set(0, 0, 1, 1);
    else if (pa > oa) {
      const k = oa / pa;
      readMat.uniforms.box.value.set(0, (1 - k) / 2, 1, (1 + k) / 2);
    } else {
      const k = pa / oa;
      readMat.uniforms.box.value.set((1 - k) / 2, 0, (1 + k) / 2, 1);
    }
    if (!this.readTarget || this.readTarget.width !== w || this.readTarget.height !== h || (this.readTarget.texture.type === THREE.FloatType) !== deep) {
      this.readTarget?.dispose();
      this.readTarget = new THREE.WebGLRenderTarget(w, h, { type: deep ? THREE.FloatType : THREE.UnsignedByteType, depthBuffer: false });
    }
    readMat.uniforms.src.value = frame.tex;
    pass.run(r, readMat, this.readTarget);
    if (!deep) {
      const out = new Uint8Array(w * h * 4);
      r.readRenderTargetPixels(this.readTarget, 0, 0, w, h, out);
      return out;
    }
    const f = new Float32Array(w * h * 4);
    r.readRenderTargetPixels(this.readTarget, 0, 0, w, h, f);
    const out = new Uint16Array(w * h * 4);
    for (let i = 0; i < f.length; i++) out[i] = Math.round(Math.min(1, Math.max(0, f[i])) * 65535);
    return new Uint8Array(out.buffer);
  }

  /** Pictures for the scopes: the frame as code values, small. */
  sample(frame: SourceFrame, w: number, h: number): Uint8Array {
    const r = this.r;
    if (!this.scopeTarget || this.scopeTarget.width !== w || this.scopeTarget.height !== h) {
      this.scopeTarget?.dispose();
      this.scopeTarget = new THREE.WebGLRenderTarget(w, h, { type: THREE.UnsignedByteType, depthBuffer: false });
    }
    readMat.uniforms.src.value = frame.tex;
    readMat.uniforms.box.value.set(0, 0, 1, 1);
    pass.run(r, readMat, this.scopeTarget);
    const out = new Uint8Array(w * h * 4);
    r.readRenderTargetPixels(this.scopeTarget, 0, 0, w, h, out);
    return out;
  }
  private scopeTarget: THREE.WebGLRenderTarget | null = null;

  /** Media of the pool (the source viewer): an asset at a time. */
  sourcePicture(asset: string, time: number, playing: boolean, w: number, h: number): SourceFrame | null {
    const a = this.live.host.assets.asset(asset);
    if (!a || (a.kind !== 'video' && a.kind !== 'image')) return null;
    const key = `source:${asset}`;
    let s = this.states.get(key);
    if (!s) {
      s = { key, view: createSource({ type: 'media', asset }, this.live.host), fx: new EffectStack(), used: this.frameNo };
      this.states.set(key, s);
    }
    s.used = this.frameNo;
    return s.view?.render({ r: this.r, host: this.live.host, live: this.live, frame: this.live.frame, w, h, beat: 0 }, { time, rate: playing ? 1 : 0, volume: 0, audible: false, params: {} }) ?? null;
  }

  /** Releases what has not been drawn for a while. */
  sweep(keep = 300) {
    for (const [id, s] of this.states) {
      if (this.frameNo - s.used > keep) {
        this.release(s);
        this.states.delete(id);
      }
    }
  }

  dispose() {
    for (const s of this.states.values()) this.release(s);
    this.states.clear();
    for (const p of this.pools.values()) p.dispose();
    this.pools.clear();
    for (const t of this.outTargets.values()) t.dispose();
    this.outTargets.clear();
    this.grade.dispose();
    this.subTex?.dispose();
    this.readTarget?.dispose();
    this.scopeTarget?.dispose();
    this.keepMat.dispose();
    this.hlMat.dispose();
  }
}

/** Effect ids clips can use (the Mixer's library, without network-only patches). */
export function filmEffects() {
  return Object.values(EFFECT).filter((d) => !d.custom);
}

export { clipEnd };
