// Runs a camera calibration: every chosen output shows black, white, Gray-code stripes and (for
// colour matching) red, green and blue in turn while the camera takes pictures; the result is
// where each output's pixels land in the camera picture. Applying it with a content area makes
// every output's warp and blend map, which the core keeps on this computer for the site.

import type { Output, Screen } from '../../shared/model';
import { api } from '../../shared/api';
import {
  Decoder, toGrey, average, chooseStripe, graySequence, gridFor, measureNodes, sample, fitOutline, areaMapper, areaWraps, contentOfNodes,
  blendMaps, brightnessGains, colourGains, outputMap, packMap, packFloats, unpackFloats, type ContentArea, type SlPattern, type V2, type ProjectorMap,
} from '../../engine/calib';
import type { LightPicture } from '../../engine/maskshape';
import type { CameraSource, CameraDesc } from './camera';
import type { Mat3 } from '../../engine/math';
import { invert3 } from '../../engine/math';
import {
  mergeCameras, stitchPictures, dotLayout, cameraAt, findDots, driftOf, sharedMovement, moveNodes, carryOver, mul3, IDENTITY, type Drift,
} from '../../engine/calib2';

export interface Captured {
  id: string;
  name: string;
  res: V2;
  cols: number;
  rows: number;
  /** Camera position of each grid node (x, y; NaN where unseen). */
  cam: Float32Array;
  /** What the camera saw of the output's white at each node (white − black). */
  light: Float32Array;
  /** Mean red, green and blue response (camera levels) when it showed pure red, green, blue. */
  rgb: [number, number, number] | null;
  stripe: number;
  found: number;
  /** With several cameras: the nodes in the own picture of each camera that saw this output, the
   * best first (`cam` is then in the stitched picture). After a camera moved, also with one camera. */
  raws?: { camera: number; cam: Float32Array }[];
}

export interface CalibOptions {
  /** Blend curve: 1 linear, 2 smooth, higher = steeper middle. */
  curve: number;
  /** 0..1 how much bright spots inside each projector are evened out. */
  even: number;
  matchBrightness: boolean;
  matchColour: boolean;
}

export const DEFAULT_OPTIONS: CalibOptions = { curve: 2, even: 0, matchBrightness: true, matchColour: false };

export interface Session {
  camera: { w: number; h: number; label: string };
  /** JPEG of the screen with every output white, and a PNG of who lights what. */
  snapshot: string;
  coverage: string;
  captured: Captured[];
  area: ContentArea | null;
  /** Screen whose content fills the area. */
  screen: string;
  options: CalibOptions;
  at: string;
  /** The cameras it was measured with; H maps each one's picture into `camera`'s (the stitched picture). */
  cameras?: { desc: CameraDesc; w: number; h: number; H: Mat3 | null }[];
  /** Where the first camera's picture sits in the stitched picture (several cameras). */
  offset?: V2;
}

export interface RunSettings {
  /** Milliseconds between showing a pattern and taking the picture (projector and camera delay). */
  settle: number;
  /** Pictures averaged per pattern. */
  frames: number;
  /** Projector pixels between measured grid points. */
  step: number;
  colour: boolean;
  /** Several cameras measured again: keep the stitched picture's placement from before. */
  offset?: V2;
  /** Measured again with the same cameras after a camera moved: maps the new picture into the
   * one the content area was drawn on (and its size), so the area still fits. */
  frame?: Mat3;
  frameSize?: V2;
}

export const PALETTE: [number, number, number][] = [[56, 139, 253], [63, 185, 80], [248, 81, 73], [210, 153, 34], [163, 113, 247], [57, 197, 207], [219, 97, 162], [139, 148, 158]];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Shot { grey: Float32Array; rgba: Uint8ClampedArray; w: number; h: number }

/** Shows patterns on outputs and takes pictures with one or more cameras. */
class Stepper {
  stopped = false;
  /** What each output shows now (the simulator renders from it). */
  readonly showing = new Map<string, SlPattern>();

  constructor(protected cams: CameraSource[], protected outputs: Output[], protected settle: number, protected frames: number, protected progress: (text: string, frac: number) => void) {}

  protected async show(target: string, p: SlPattern | null) {
    if (target === '*') {
      this.showing.clear();
      if (p) for (const o of this.outputs) this.showing.set(o.id, p);
    } else if (p) this.showing.set(target, p);
    else this.showing.delete(target);
    await api('/api/windows/command', { cmd: 'pattern', pattern: p ? 'sl' : null, target, sl: p });
  }

  /** A picture from every camera (or the ones `which` names), each the average of a few frames. */
  protected async shots(which?: boolean[]): Promise<(Shot | null)[]> {
    if (this.stopped) throw new Error('Calibration stopped');
    if (this.settle > 0) await sleep(this.settle);
    const out: (Shot | null)[] = [];
    for (const [c, cam] of this.cams.entries()) {
      if (which && !which[c]) { out.push(null); continue; }
      const frames: ImageData[] = [];
      for (let i = 0; i < Math.max(1, this.frames); i++) frames.push(await cam.grab());
      const last = frames[frames.length - 1];
      out.push({ grey: average(frames.map((f) => toGrey(f.data))), rgba: last.data, w: last.width, h: last.height });
    }
    return out;
  }

  protected async finish() {
    await this.show('*', null).catch(() => {});
    this.showing.clear();
  }
}

/** Measures outputs with one or more cameras (pictures of several cameras are stitched into one). */
export class Run extends Stepper {
  constructor(cams: CameraSource | CameraSource[], outputs: Output[], private s: RunSettings, progress: (text: string, frac: number) => void) {
    super(Array.isArray(cams) ? cams : [cams], outputs, s.settle, s.frames, progress);
  }

  async capture(): Promise<Pick<Session, 'camera' | 'snapshot' | 'coverage' | 'captured' | 'cameras' | 'offset'> & { problems: string[] }> {
    const problems: string[] = [];
    const n = this.cams.length;
    const each = (s: (Shot | null)[]) => s as Shot[];
    try {
      this.progress('Black', 0);
      for (const o of this.outputs) this.showing.set(o.id, { kind: 'black' });
      await this.show('*', { kind: 'black' });
      await sleep(Math.min(1500, this.s.settle * 2));
      const blacks = each(await this.shots());
      const found = blacks.map(() => new Map<string, Captured>());
      const cov = blacks.map((b) => ({ r: new Float32Array(b.w * b.h), g: new Float32Array(b.w * b.h), b: new Float32Array(b.w * b.h), n: new Uint8Array(b.w * b.h) }));
      for (const [k, o] of this.outputs.entries()) {
        const at = (x: number) => (k + x) / this.outputs.length;
        this.progress(`${o.name}: white`, at(0));
        await this.show(o.id, { kind: 'white' });
        const whites = each(await this.shots());
        const decs = whites.map((white, c) => {
          const dec = new Decoder(white.w, white.h);
          dec.black = blacks[c].grey;
          dec.white = white.grey;
          return dec;
        });
        const lits = decs.map((d) => d.lit());
        const seeing = lits.map((l) => l.count >= 400);
        if (!seeing.some(Boolean)) {
          problems.push(`The camera${n > 1 ? 's do' : ' does'} not see ${o.name} (is it on, showing, and in the camera's view?)`);
          await this.show(o.id, { kind: 'black' });
          continue;
        }
        const res = o.resolution as V2;
        // Stripe width from the camera that sees the most of this output (another camera may see only
        // a sliver of it, which says nothing about how large its pixels look).
        const top = lits.reduce((a, l, c) => (seeing[c] && l.count > a.count ? l : a), { count: 0 });
        const stripe = chooseStripe(Math.sqrt(top.count / (res[0] * res[1])));
        const seq = graySequence(res, stripe);
        for (const [i, { axis, bit }] of seq.entries()) {
          this.progress(`${o.name}: stripes ${i + 1}/${seq.length}`, at(0.05 + (0.8 * i) / seq.length));
          await this.show(o.id, { kind: 'gray', axis, bit, stripe });
          const a = await this.shots(seeing);
          await this.show(o.id, { kind: 'gray', axis, bit, stripe, inv: true });
          const b = await this.shots(seeing);
          decs.forEach((d, c) => { if (seeing[c]) d.pair(axis, bit, a[c]!.grey, b[c]!.grey); });
        }
        const rgb: ([number, number, number] | null)[] = decs.map(() => null);
        if (this.s.colour) {
          seeing.forEach((v, c) => { if (v) rgb[c] = [0, 0, 0]; });
          for (const ch of [0, 1, 2] as const) {
            this.progress(`${o.name}: colour`, at(0.88 + ch * 0.03));
            const color: [number, number, number] = [0, 0, 0];
            color[ch] = 1;
            await this.show(o.id, { kind: 'color', color });
            const f = await this.shots(seeing);
            decs.forEach((dec, c) => {
              if (!seeing[c]) return;
              let sum = 0, cnt = 0;
              for (let i = 0; i < dec.n; i++) if (whites[c].grey[i] - blacks[c].grey[i] > 30) { sum += f[c]!.rgba[i * 4 + ch] - blacks[c].rgba[i * 4 + ch]; cnt++; }
              rgb[c]![ch] = cnt ? sum / cnt : 0;
            });
          }
        }
        await this.show(o.id, { kind: 'black' });
        const g = gridFor(res, this.s.step);
        let best = 0;
        decs.forEach((dec, c) => {
          if (!seeing[c]) return;
          const { w, h } = whites[c];
          const d = dec.decode(stripe, res);
          const cam = measureNodes(d, w, g);
          const diff = new Float32Array(w * h);
          for (let i = 0; i < diff.length; i++) diff[i] = whites[c].grey[i] - blacks[c].grey[i];
          const light = new Float32Array(g.cols * g.rows);
          let seen = 0;
          for (let q = 0; q < light.length; q++) if (cam[q * 2] === cam[q * 2]) { light[q] = Math.max(0, sample(diff, w, h, cam[q * 2], cam[q * 2 + 1])); seen++; }
          best = Math.max(best, seen / light.length);
          const [r, gg, b] = PALETTE[k % PALETTE.length], cv = cov[c];
          for (let i = 0; i < d.px.length; i++) if (d.px[i] === d.px[i]) { cv.r[i] += r; cv.g[i] += gg; cv.b[i] += b; cv.n[i]++; }
          if (seen > 0) found[c].set(o.id, { id: o.id, name: o.name, res, cols: g.cols, rows: g.rows, cam, light, rgb: rgb[c], stripe, found: d.count });
        });
        if (best < 0.25) problems.push(`Only part of ${o.name} could be measured (${Math.round(100 * best)} %): darken the room, check focus, or raise the delay.`);
      }
      this.progress('Picture of the screen', 0.99);
      await this.show('*', { kind: 'white' });
      const snaps = each(await this.shots());
      const covers = cov.map((cv, c) => {
        const { w, h } = snaps[c];
        const img = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < w * h; i++) {
          const m = cv.n[i];
          if (!m) continue;
          img[i * 4] = cv.r[i] / m; img[i * 4 + 1] = cv.g[i] / m; img[i * 4 + 2] = cv.b[i] / m; img[i * 4 + 3] = m > 1 ? 200 : 120;
        }
        return img;
      });
      let maps: (Mat3 | null)[] = [IDENTITY], size: V2 = [snaps[0].w, snaps[0].h], offset: V2 = [0, 0];
      let captured = this.outputs.map((o) => found[0].get(o.id)).filter(Boolean) as Captured[];
      if (n > 1) {
        // Several cameras: join them through the projectors they share.
        this.progress('Joining the cameras', 0.995);
        const merged = mergeCameras(found.map((f, c) => ({ w: snaps[c].w, h: snaps[c].h, outputs: new Map([...f].map(([id, x]) => [id, { cam: x.cam, light: x.light, rgb: x.rgb }])) })), this.cams.map((c) => c.label), this.s.offset);
        problems.push(...merged.problems);
        captured = [];
        for (const o of this.outputs) {
          const m = merged.outputs.get(o.id);
          if (!m) continue;
          const base = found[m.camera].get(o.id)!;
          captured.push({ ...base, cam: m.cam, light: m.light, rgb: m.rgb, raws: m.raws });
        }
        maps = merged.maps.map((m) => m?.H ?? null);
        size = merged.size;
        offset = [maps[0]![2], maps[0]![5]];
      }
      const M = this.s.frame;
      if (M && M.some((v, i) => Math.abs(v - IDENTITY[i]) > 1e-9)) {
        captured = captured.map((c) => ({ ...c, cam: moveNodes(c.cam, { H: M, rbf: null }), raws: c.raws ?? [{ camera: 0, cam: c.cam }] }));
        maps = maps.map((H) => H && mul3(M, H));
        size = this.s.frameSize ?? size;
      }
      const plain = n === 1 && maps[0] === IDENTITY;
      const pics = (imgs: Uint8ClampedArray[]) => imgs.map((data, c) => ({ data, w: snaps[c].w, h: snaps[c].h, H: maps[c] }));
      return {
        camera: { w: size[0], h: size[1], label: this.cams.map((c) => c.label).join(' + ') },
        snapshot: plain ? toDataUrl(snaps[0].rgba, size[0], size[1], 'image/jpeg') : toDataUrl(stitchPictures(pics(snaps.map((x) => x.rgba)), size), size[0], size[1], 'image/jpeg'),
        coverage: plain ? toDataUrl(covers[0], size[0], size[1], 'image/png') : toDataUrl(stitchPictures(pics(covers), size), size[0], size[1], 'image/png'),
        captured,
        cameras: this.cams.map((c, i) => ({ desc: c.desc, w: snaps[i].w, h: snaps[i].h, H: maps[i] })),
        offset,
        problems,
      };
    } finally {
      await this.finish();
    }
  }
}

/** Photographs what one output lights (its white minus its black), averaged and in colour. */
export class LightShot extends Stepper {
  constructor(cam: CameraSource, output: Output, settle: number, private n = 4) {
    super([cam], [output], settle, 1, () => {});
  }

  private async mean(): Promise<{ w: number; h: number; v: Float32Array; last: Uint8ClampedArray }> {
    let v: Float32Array | null = null, last: Shot | null = null;
    for (let i = 0; i < this.n; i++) {
      const s = (await this.shots())[0]!;
      if (!v || v.length !== s.w * s.h * 3) v = new Float32Array(s.w * s.h * 3);
      for (let k = 0; k < s.w * s.h; k++) for (let c = 0; c < 3; c++) v[k * 3 + c] += s.rgba[k * 4 + c] / this.n;
      last = s;
    }
    return { w: last!.w, h: last!.h, v: v!, last: last!.rgba };
  }

  async take(): Promise<{ light: LightPicture; picture: string }> {
    try {
      await this.show('*', { kind: 'black' });
      await sleep(Math.min(1500, this.settle * 2));
      const black = await this.mean();
      await this.show(this.outputs[0].id, { kind: 'white' });
      const white = await this.mean();
      const rgb = white.v;
      for (let i = 0; i < rgb.length; i++) rgb[i] = Math.max(0, rgb[i] - black.v[i]);
      return { light: { w: white.w, h: white.h, rgb }, picture: toDataUrl(white.last, white.w, white.h, 'image/jpeg') };
    } finally {
      await this.finish();
    }
  }
}

function toDataUrl(rgba: Uint8ClampedArray, w: number, h: number, type: string): string {
  const [c, g] = canvas(w, h);
  g.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  return type === 'image/jpeg' ? c.toDataURL(type, 0.85) : c.toDataURL(type);
}

// ---------------------------------------------------------------- checking

export interface CheckView { camera: number; drift: Drift }

export interface CheckResult {
  at: string;
  /** Per output: what each camera that measured it saw now (`drift` and `camera`: the view that
   * counts — the best camera that did not move — or the best camera if all moved). */
  outputs: { id: string; name: string; camera: number; drift: Drift; views: CheckView[]; problem?: string }[];
  /** Per camera: one movement that fits everything it saw (the camera moved, not the projectors). */
  cameraMoved: ({ H: Mat3; rms: number; px: number } | null)[];
}

/** Projector pixels an output may move before it counts as moved. */
export const MOVED_PX = 0.6;

/** The nodes of an output in each camera's own picture (one camera: its measured nodes). */
export const viewsOf = (c: Captured) => c.raws ?? [{ camera: 0, cam: c.cam }];

/** Shows dots on every measured output and compares them with the measurement in every camera that saw it. */
export class Checker extends Stepper {
  constructor(cams: CameraSource[], outputs: Output[], private s: Session, settle: number, progress: (text: string, frac: number) => void) {
    super(cams, outputs, settle, 2, progress);
  }

  async check(): Promise<CheckResult> {
    const list = this.s.captured.filter((c) => this.outputs.some((o) => o.id === c.id));
    const result: CheckResult = { at: new Date().toISOString(), outputs: [], cameraMoved: this.cams.map(() => null) };
    try {
      this.progress('Black', 0);
      await this.show('*', { kind: 'black' });
      await sleep(Math.min(1200, this.settle * 2));
      const blacks = await this.shots();
      for (const [k, c] of list.entries()) {
        this.progress(`${c.name}: dots`, (k + 0.5) / list.length);
        const layout = dotLayout(c.res);
        const grid = { cols: c.cols, rows: c.rows, res: c.res };
        const nx = Math.round(c.res[0] / layout.spacing[0]);
        const views = viewsOf(c).filter((v) => blacks[v.camera]);
        const which = this.cams.map((_, i) => views.some((v) => v.camera === i));
        await this.show(c.id, { kind: 'dots', spacing: layout.spacing, radius: layout.radius });
        const shots = await this.shots(which);
        await this.show(c.id, { kind: 'black' });
        const seen: CheckView[] = views.map((v) => {
          const expected = layout.points.map((p) => cameraAt(v.cam, grid, p));
          // Search window: a bit under half the distance between neighbouring dots in the picture.
          const gaps: number[] = [];
          expected.forEach((e, i) => { const f = expected[i + 1]; if (e && f && (i + 1) % nx) gaps.push(Math.hypot(f[0] - e[0], f[1] - e[1])); });
          gaps.sort((a, b) => a - b);
          const shot = shots[v.camera]!, black = blacks[v.camera]!;
          const diff = new Float32Array(shot.grey.length);
          for (let i = 0; i < diff.length; i++) diff[i] = shot.grey[i] - black.grey[i];
          return { camera: v.camera, drift: driftOf(expected, findDots(diff, shot.w, shot.h, expected, 0.4 * (gaps[gaps.length >> 1] || 20)), layout.points, layout.spacing) };
        });
        if (!seen.length) {
          const none = driftOf([], [], [], layout.spacing);
          result.outputs.push({ id: c.id, name: c.name, camera: viewsOf(c)[0].camera, drift: none, views: [], problem: 'Its camera is not open' });
          continue;
        }
        result.outputs.push({ id: c.id, name: c.name, camera: seen[0].camera, drift: seen[0].drift, views: seen });
      }
      // A camera that moved shifts everything it sees the same way.
      this.cams.forEach((_, i) => {
        const mine = result.outputs.flatMap((o) => o.views.filter((v) => v.camera === i && v.drift.found >= Math.max(4, 0.5 * v.drift.total)));
        if (mine.length < 2 || mine.some((v) => !(v.drift.cameraPx > 0.75))) return;
        const m = sharedMovement(mine.map((v) => v.drift));
        if (m) result.cameraMoved[i] = { ...m, px: Math.max(...mine.map((v) => v.drift.cameraPx)) };
      });
      // What counts for each output: the best camera that stayed where it was.
      for (const o of result.outputs) {
        const view = o.views.find((v) => !result.cameraMoved[v.camera] && v.drift.found >= Math.max(4, 0.5 * v.drift.total)) ?? o.views[0];
        if (!view) continue;
        o.camera = view.camera;
        o.drift = view.drift;
        if (view.drift.found < Math.max(4, 0.5 * view.drift.total)) o.problem = `Only ${view.drift.found} of ${view.drift.total} dots were found: the projector may have moved a lot, be off, or something blocks the camera. Measure it again.`;
      }
      return result;
    } finally {
      await this.finish();
    }
  }
}

/**
 * Moves the measurement with what a check found: outputs in `outputs` follow their dots (in every
 * camera that saw them and stayed put); for a camera in `cameras` only its own picture positions
 * change (the screen and the projectors did not move).
 */
export function realign(s: Session, r: CheckResult, opts: { outputs: string[]; cameras: number[] }): Session {
  const captured = s.captured.map((c) => {
    const o = r.outputs.find((x) => x.id === c.id);
    const old = viewsOf(c);
    const grid = { cols: c.cols, rows: c.rows, res: c.res };
    let cam = c.cam;
    let placed = false;
    const raws = old.map((v) => {
      const moved = r.cameraMoved[v.camera];
      if (opts.cameras.includes(v.camera) && moved) return { camera: v.camera, cam: moveNodes(v.cam, { H: moved.H, rbf: null }) };
      const field = o && !o.problem && opts.outputs.includes(c.id) ? o.views.find((x) => x.camera === v.camera)?.drift.field : null;
      if (!field) return v;
      const next = moveNodes(v.cam, field);
      if (!placed) {
        // The stitched-picture positions follow the first camera that saw the movement.
        cam = c.raws ? carryOver(c.cam, v.cam, next, grid, s.cameras?.[v.camera]?.H ?? null) : next;
        placed = true;
      }
      return { camera: v.camera, cam: next };
    });
    const camMoved = old.some((v) => opts.cameras.includes(v.camera) && r.cameraMoved[v.camera]);
    if (!placed && !camMoved) return c;
    return { ...c, cam, raws: c.raws || camMoved ? raws : undefined };
  });
  const cameras = s.cameras?.map((k, i) => (opts.cameras.includes(i) && r.cameraMoved[i] ? { ...k, H: mul3(k.H ?? IDENTITY, invert3(r.cameraMoved[i]!.H)) } : k));
  return { ...s, captured, cameras, at: new Date().toISOString() };
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

/** A first content area of the requested kind around everything the outputs light. */
export function defaultArea(kind: ContentArea['kind'], captured: Captured[], cam: { w: number; h: number }): ContentArea {
  if (kind === 'outline') return fitOutline(captured.map((c) => c.cam), 0.02);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of captured)
    for (let k = 0; k < c.cam.length; k += 2) {
      if (c.cam[k] !== c.cam[k]) continue;
      x0 = Math.min(x0, c.cam[k]); x1 = Math.max(x1, c.cam[k]); y0 = Math.min(y0, c.cam[k + 1]); y1 = Math.max(y1, c.cam[k + 1]);
    }
  if (!isFinite(x0)) { x0 = 0; y0 = 0; x1 = cam.w; y1 = cam.h; }
  const center: V2 = [(x0 + x1) / 2, (y0 + y1) / 2], r = Math.max(x1 - x0, y1 - y0) / 2;
  if (kind === 'dome') return { kind: 'dome', center, radius: r, rotation: 0 };
  return { kind: 'ring', center, inner: r * 0.45, outer: r, start: -90, arc: 360 };
}

/** Makes and saves every captured output's map from the content area; returns warnings. */
export async function applySession(s: Session, outputs: Output[], screens: Screen[]): Promise<string[]> {
  if (!s.area) throw new Error('Draw the content area first');
  const warnings: string[] = [];
  const mapper = areaMapper(s.area);
  const wrap = areaWraps(s.area);
  const screen = screens.find((x) => x.id === s.screen);
  const aspect = s.area.kind === 'dome' ? 1 : screen ? screen.width / screen.height : 16 / 9;
  const maps: ProjectorMap[] = [];
  for (const c of s.captured) {
    const o = outputs.find((x) => x.id === c.id);
    if (!o) { warnings.push(`${c.name} is no longer in the installation`); continue; }
    maps.push({ id: c.id, group: o.blend.mode === 'off' ? `solo:${c.id}` : o.blend.group || '', grid: { cols: c.cols, rows: c.rows, res: c.res }, uv: contentOfNodes(c.cam, s.area, mapper) });
  }
  const blends = blendMaps(maps, { aspect, wrap, curve: s.options.curve });
  const light = new Map(s.captured.map((c) => [c.id, c.light] as [string, Float32Array]));
  const gains = brightnessGains(maps, light, { even: s.options.even, match: s.options.matchBrightness });
  for (const m of maps) {
    const inside = countInside(m.uv);
    if (inside === 0) warnings.push(`${outputs.find((o) => o.id === m.id)?.name ?? m.id} lights nothing inside the content area`);
    const om = outputMap(m, blends.get(m.id), gains.get(m.id), wrap);
    await api(`/api/calib/${encodeURIComponent(m.id)}`, { map: packMap(om), info: { area: s.area.kind, screen: s.screen, camera: s.camera.label, captured: s.at } });
    // The output shows the area's screen (outputs could show another before).
    const o = outputs.find((x) => x.id === m.id)!;
    if (o.source.type !== 'screen' || o.source.screen !== s.screen) await api('/api/site/output', { id: m.id, patch: { source: { type: 'screen', screen: s.screen, view: [0, 0, 1, 1] } } });
  }
  if (s.options.matchColour) {
    const rgb = new Map(s.captured.filter((c) => c.rgb).map((c) => [c.id, c.rgb!] as [string, [number, number, number]]));
    for (const [id, gain] of colourGains(rgb)) {
      const o = outputs.find((x) => x.id === id);
      if (o) await api('/api/site/output', { id, patch: { color: { ...o.color, gain } } });
    }
  }
  return warnings;
}

function countInside(uv: Float32Array): number {
  let n = 0;
  for (let k = 0; k < uv.length; k += 2) if (uv[k] >= 0 && uv[k] <= 1 && uv[k + 1] >= 0 && uv[k + 1] <= 1) n++;
  return n;
}

// ---------------------------------------------------------------- keeping the session

export function saveSession(s: Session) {
  return api('/api/calib/session', {
    ...s,
    captured: s.captured.map((c) => ({ ...c, cam: packFloats(c.cam), light: packFloats(c.light), raws: c.raws?.map((v) => ({ camera: v.camera, cam: packFloats(v.cam) })) })),
  });
}

export function loadSession(j: any): Session | null {
  if (!j || !Array.isArray(j.captured)) return null;
  try {
    return {
      ...j,
      options: { ...DEFAULT_OPTIONS, ...(j.options ?? {}) },
      captured: j.captured.map((c: any) => ({ ...c, cam: unpackFloats(c.cam), light: unpackFloats(c.light), raws: Array.isArray(c.raws) ? c.raws.map((v: any) => ({ camera: v.camera ?? 0, cam: unpackFloats(v.cam) })) : undefined })),
    };
  } catch {
    return null;
  }
}
