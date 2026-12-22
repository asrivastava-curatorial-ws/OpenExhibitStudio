// Tracking CHOPs: hands, bodies and faces in a picture (MediaPipe, running on this computer from
// files the app carries — no network), and bright blobs. Each reads a TOP (a camera through Video
// Device In, a movie …) at a small size a few times a second and gives landmarks as channels:
// x and y from 0 to 1 across the picture (y up), z for depth.

import * as THREE from 'three';
import { defineOp, P, type CookCtx, type CookResult, type Channels } from './types';
import { target, r, headUniforms, bindInputs, HEAD, TO_SRGB } from './tops';
import { pass, QUAD_VERT } from '../live/gl';
import type { OpState } from './runtime';

const num = (v: unknown, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

/** The input TOP as an 8-bit picture at most `maxW` wide (rows from the top). */
export function readImage(ctx: CookCtx, inp: CookResult, maxW: number): ImageData | null {
  if (!inp.tex) return null;
  const st = ctx.state.data;
  const s = Math.min(1, maxW / Math.max(1, inp.w ?? 1));
  const w = Math.max(8, Math.round((inp.w ?? 8) * s)), h = Math.max(8, Math.round((inp.h ?? 8) * s));
  // Rows top first, and sRGB like the screen shows it (TOPs hold linear light; trackers were trained on ordinary pictures).
  st.flipMat ??= new THREE.ShaderMaterial({ uniforms: { ...headUniforms() }, vertexShader: QUAD_VERT, fragmentShader: `${HEAD}\n${TO_SRGB}\nvoid main(){ vec4 c = I0(vec2(vUv.x, 1.0 - vUv.y)); gl_FragColor = vec4(toSrgb(c.rgb), c.a); }`, depthTest: false, depthWrite: false, toneMapped: false });
  bindInputs(st.flipMat, [inp]);
  const t = target(ctx.state, w, h, 'read', false); // bytes are read back: an 8-bit target
  const rr = r(ctx);
  pass.run(rr, st.flipMat, t);
  const px = (st.px?.length === w * h * 4 ? st.px : (st.px = new Uint8Array(w * h * 4))) as Uint8Array;
  rr.readRenderTargetPixels(t, 0, 0, w, h, px);
  const img = st.img?.width === w && st.img?.height === h ? (st.img as ImageData) : (st.img = new ImageData(w, h));
  img.data.set(px);
  return img;
}

// ---------------------------------------------------------------- MediaPipe

interface Solution {
  script: string;
  global: string;
  dir: string;
}

const SOLUTIONS: Record<string, Solution> = {
  hands: { script: 'hands.js', global: 'Hands', dir: 'hands' },
  pose: { script: 'pose.js', global: 'Pose', dir: 'pose' },
  face: { script: 'face_mesh.js', global: 'FaceMesh', dir: 'facemesh' },
};

const scripts = new Map<string, Promise<void>>();
function loadScript(src: string): Promise<void> {
  let p = scripts.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`${src} is missing`));
      document.head.appendChild(s);
    });
    scripts.set(src, p);
  }
  return p;
}

/** Runs a MediaPipe solution on the operator's input every `every` seconds; the newest results stay in state. */
function track(ctx: CookCtx, kind: keyof typeof SOLUTIONS, options: Record<string, unknown>): any {
  const st = ctx.state;
  const sol = SOLUTIONS[kind];
  if (typeof document === 'undefined') return null;
  if (!st.data.model && !st.data.loading) {
    st.data.loading = true;
    loadScript(`/vendor/${sol.dir}/${sol.script}`).then(() => {
      const Ctor = (window as any)[sol.global];
      const m = new Ctor({ locateFile: (f: string) => `/vendor/${sol.dir}/${f}` });
      m.onResults((res: any) => { st.data.results = res; st.data.at = performance.now(); });
      st.data.model = m;
    }).catch((e) => (st.data.failed = String(e.message ?? e)));
  }
  if (st.data.failed) throw new Error(st.data.failed);
  const m = st.data.model;
  const key = JSON.stringify(options);
  if (m && st.data.opts !== key) { st.data.opts = key; m.setOptions(options); }
  const inp = ctx.inputs[0];
  const due = ctx.time - (st.data.sent ?? -1e9) >= 1 / Math.max(1, num(ctx.p.rate, 15));
  if (m && inp?.tex && !st.data.busy && due) {
    const img = readImage(ctx, inp, num(ctx.p.size, 480));
    if (img) {
      st.data.sent = ctx.time;
      st.data.busy = true;
      const canvas = (st.data.canvas ??= document.createElement('canvas')) as HTMLCanvasElement;
      canvas.width = img.width;
      canvas.height = img.height;
      canvas.getContext('2d')!.putImageData(img, 0, 0);
      m.send({ image: canvas }).catch((e: any) => (st.data.failed = `the tracker stopped: ${String(e?.message ?? e)}`)).finally(() => (st.data.busy = false));
    }
  }
  return st.data.results ?? null;
}

const COMMON = [P.f('rate', 'Looks per second', 15, 1, 60), P.i('size', 'Picture width it looks at', 480, 128, 1280)];

function pushPoint(names: string[], vals: number[], prefix: string, p: any, vis = false) {
  names.push(`${prefix}_x`, `${prefix}_y`, `${prefix}_z`);
  vals.push(p?.x ?? 0, p ? 1 - p.y : 0, p?.z ?? 0);
  if (vis) { names.push(`${prefix}_v`); vals.push(p?.visibility ?? 0); }
}

const one = (names: string[], vals: number[]): Channels => ({ names, values: vals.map((v) => Float32Array.of(v)) });

/** Adds `ready` (1 once the tracker has looked at a picture) as the last channel. */
const ready = (ctx: CookCtx, c: Channels): Channels => ({ names: [...c.names, 'ready'], values: [...c.values, Float32Array.of(ctx.state.data.results ? 1 : 0)] });

const FINGERS = ['wrist', 'thumb_cmc', 'thumb_mcp', 'thumb_ip', 'thumb_tip', 'index_mcp', 'index_pip', 'index_dip', 'index_tip', 'middle_mcp', 'middle_pip', 'middle_dip', 'middle_tip',
  'ring_mcp', 'ring_pip', 'ring_dip', 'ring_tip', 'pinky_mcp', 'pinky_pip', 'pinky_dip', 'pinky_tip'];

defineOp({
  type: 'handtrack', family: 'CHOP', label: 'Hand Track', group: 'Tracking', inputs: [1, 1],
  help: 'Finds hands in its input TOP: for each hand 21 points (wrist, finger joints and tips) as h1_index_tip_x …, which hand it is, a pinch amount and whether it is open; ready is 1 once the tracker is running.',
  params: [P.i('hands', 'Hands', 2, 1, 4), P.f('confidence', 'Confidence', 0.5, 0.1, 0.95), P.b('mirror', 'Mirrored picture (selfie camera)', false), ...COMMON],
  cook(ctx) {
    const res = track(ctx, 'hands', { maxNumHands: Math.round(num(ctx.p.hands, 2)), modelComplexity: 0, minDetectionConfidence: num(ctx.p.confidence, 0.5), minTrackingConfidence: 0.5, selfieMode: !!ctx.p.mirror });
    const lms: any[][] = res?.multiHandLandmarks ?? [];
    const sides: any[] = res?.multiHandedness ?? [];
    const names = ['hands'], vals = [lms.length];
    for (let h = 0; h < Math.round(num(ctx.p.hands, 2)); h++) {
      const l = lms[h], pre = `h${h + 1}`;
      const side = sides[h]?.label ?? sides[h]?.classification?.[0]?.label;
      names.push(`${pre}_found`, `${pre}_right`, `${pre}_pinch`, `${pre}_open`);
      const d = (a: number, b: number) => (l ? Math.hypot(l[a].x - l[b].x, l[a].y - l[b].y) : 0);
      const span = d(0, 9) || 1;
      vals.push(l ? 1 : 0, side === 'Right' ? 1 : 0, l ? Math.max(0, 1 - d(4, 8) / (0.5 * span)) : 0, l ? Math.min(1, (d(8, 0) + d(12, 0) + d(16, 0) + d(20, 0)) / (4 * 1.6 * span)) : 0);
      FINGERS.forEach((f, i) => pushPoint(names, vals, `${pre}_${f}`, l?.[i]));
    }
    return { chans: ready(ctx, one(names, vals)) };
  },
});

const BODY = ['nose', 'left_eye_inner', 'left_eye', 'left_eye_outer', 'right_eye_inner', 'right_eye', 'right_eye_outer', 'left_ear', 'right_ear', 'mouth_left', 'mouth_right',
  'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist', 'left_pinky', 'right_pinky', 'left_index', 'right_index', 'left_thumb', 'right_thumb',
  'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle', 'left_heel', 'right_heel', 'left_foot_index', 'right_foot_index'];

defineOp({
  type: 'posetrack', family: 'CHOP', label: 'Body Track', group: 'Tracking', inputs: [1, 1],
  help: 'Finds a person\'s body in its input TOP: 33 points (nose, shoulders, elbows, wrists, hips, knees, ankles …) with how visible each is, and whether a body is seen; ready is 1 once the tracker is running.',
  params: [P.f('confidence', 'Confidence', 0.5, 0.1, 0.95), P.b('smooth', 'Smooth landmarks', true), P.b('mirror', 'Mirrored picture (selfie camera)', false), ...COMMON],
  cook(ctx) {
    const res = track(ctx, 'pose', { modelComplexity: 0, smoothLandmarks: !!ctx.p.smooth, enableSegmentation: false, minDetectionConfidence: num(ctx.p.confidence, 0.5), minTrackingConfidence: 0.5, selfieMode: !!ctx.p.mirror });
    const l: any[] | undefined = res?.poseLandmarks;
    const names = ['found'], vals = [l ? 1 : 0];
    BODY.forEach((b, i) => pushPoint(names, vals, b, l?.[i], true));
    return { chans: ready(ctx, one(names, vals)) };
  },
});

// Face mesh points used for features.
const FACE: [string, number][] = [['nose', 1], ['forehead', 10], ['chin', 152], ['left_eye', 33], ['right_eye', 263], ['mouth_left', 61], ['mouth_right', 291], ['upper_lip', 13], ['lower_lip', 14], ['left_cheek', 234], ['right_cheek', 454]];

defineOp({
  type: 'facetrack', family: 'CHOP', label: 'Face Track', group: 'Tracking', inputs: [1, 1],
  help: 'Finds faces in its input TOP: key points (nose, eyes, mouth, chin …), how open the mouth and each eye are, and the head\'s turn, nod and tilt (degrees); optionally all 468 points as arrays; ready is 1 once the tracker is running.',
  params: [P.i('faces', 'Faces', 1, 1, 4), P.f('confidence', 'Confidence', 0.5, 0.1, 0.95), P.b('all', 'Also every point (x, y, z arrays)', false), P.b('mirror', 'Mirrored picture (selfie camera)', false), ...COMMON],
  cook(ctx) {
    const res = track(ctx, 'face', { maxNumFaces: Math.round(num(ctx.p.faces, 1)), refineLandmarks: false, minDetectionConfidence: num(ctx.p.confidence, 0.5), minTrackingConfidence: 0.5, selfieMode: !!ctx.p.mirror });
    const faces: any[][] = res?.multiFaceLandmarks ?? [];
    const names = ['faces'], vals = [faces.length];
    const extra: { names: string[]; values: Float32Array[] } = { names: [], values: [] };
    for (let f = 0; f < Math.round(num(ctx.p.faces, 1)); f++) {
      const l = faces[f], pre = `f${f + 1}`;
      const d = (a: number, b: number) => (l ? Math.hypot(l[a].x - l[b].x, l[a].y - l[b].y) : 0);
      const w = d(234, 454) || 1;
      // Head pose from the face's own points: yaw from nose against the cheeks, pitch from nose against eyes and chin, roll from the eyes.
      const yaw = l ? ((l[1].x - (l[234].x + l[454].x) / 2) / w) * 110 : 0;
      const pitch = l ? ((l[1].y - (l[33].y + l[263].y + l[152].y) / 3) / w) * 120 : 0;
      const roll = l ? (Math.atan2(l[263].y - l[33].y, l[263].x - l[33].x) * 180) / Math.PI : 0;
      names.push(`${pre}_found`, `${pre}_mouth_open`, `${pre}_left_eye_open`, `${pre}_right_eye_open`, `${pre}_turn`, `${pre}_nod`, `${pre}_tilt`, `${pre}_size`);
      vals.push(l ? 1 : 0, l ? d(13, 14) / w : 0, l ? d(159, 145) / w * 5 : 0, l ? d(386, 374) / w * 5 : 0, yaw, pitch, roll, l ? w : 0);
      FACE.forEach(([n, i]) => pushPoint(names, vals, `${pre}_${n}`, l?.[i]));
      if (ctx.p.all && f === 0) {
        extra.names.push('x', 'y', 'z');
        extra.values.push(Float32Array.from(l ?? [], (p: any) => p.x), Float32Array.from(l ?? [], (p: any) => 1 - p.y), Float32Array.from(l ?? [], (p: any) => p.z));
      }
    }
    const c = one(names, vals);
    return { chans: ready(ctx, { names: [...c.names, ...extra.names], values: [...c.values, ...extra.values] }) };
  },
});

// ---------------------------------------------------------------- blobs

/** Bright connected areas of a picture: centre, size and bounding box, largest first. */
export function findBlobs(img: { data: ArrayLike<number>; width: number; height: number }, threshold: number, minArea: number, max: number): { x: number; y: number; w: number; h: number; area: number }[] {
  const { width: W, height: H, data } = img;
  const lab = new Int32Array(W * H).fill(-1);
  const on = (i: number) => (0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) / 255 >= threshold;
  const blobs: { x: number; y: number; w: number; h: number; area: number }[] = [];
  const stack: number[] = [];
  for (let s = 0; s < W * H; s++) {
    if (lab[s] >= 0 || !on(s)) continue;
    let area = 0, sx = 0, sy = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
    stack.push(s);
    lab[s] = blobs.length;
    while (stack.length) {
      const i = stack.pop()!, x = i % W, y = (i / W) | 0;
      area++; sx += x; sy += y; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const n of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) {
        if (n < 0 || lab[n] >= 0 || !on(n)) continue;
        lab[n] = blobs.length;
        stack.push(n);
      }
    }
    if (area >= minArea) blobs.push({ x: (sx / area + 0.5) / W, y: 1 - (sy / area + 0.5) / H, w: (x1 - x0 + 1) / W, h: (y1 - y0 + 1) / H, area: area / (W * H) });
    else blobs.push({ x: -1, y: -1, w: 0, h: 0, area: -1 });
  }
  return blobs.filter((b) => b.area >= 0).sort((a, b) => b.area - a.area).slice(0, max);
}

defineOp({
  type: 'blobtrack', family: 'CHOP', label: 'Blob Track', group: 'Tracking', inputs: [1, 1],
  help: 'Bright areas of its input TOP (infrared markers, torches, people under a top camera, after a Threshold or Difference): how many, and each one\'s centre, size and area, largest first, keeping ids as they move.',
  params: [P.f('threshold', 'Brighter than', 0.5), P.f('minarea', 'Smallest (fraction of the picture)', 0.0005, 0, 0.1), P.i('max', 'Blobs', 8, 1, 64), P.i('size', 'Picture width it looks at', 320, 32, 1280)],
  cook(ctx) {
    const inp = ctx.inputs[0];
    const st = ctx.state as OpState;
    const max = Math.round(num(ctx.p.max, 8));
    const img = inp?.tex ? readImage(ctx, inp, num(ctx.p.size, 320)) : null;
    let blobs = img ? findBlobs(img, num(ctx.p.threshold, 0.5), Math.max(1, num(ctx.p.minarea) * img.width * img.height), max) : [];
    // Keep each blob's id from the last frame by nearest centre.
    const prev = (st.data.prev ?? []) as { x: number; y: number; id: number }[];
    let next = st.data.nextId ?? 1;
    const used = new Set<number>();
    const withIds = blobs.map((b) => {
      let best = -1, bd = 0.05;
      prev.forEach((p, i) => { const d = Math.hypot(p.x - b.x, p.y - b.y); if (d < bd && !used.has(i)) { bd = d; best = i; } });
      if (best >= 0) used.add(best);
      return { ...b, id: best >= 0 ? prev[best].id : next++ };
    });
    st.data.prev = withIds;
    st.data.nextId = next;
    blobs = withIds;
    const names = ['count'], vals = [blobs.length];
    for (let i = 0; i < max; i++) {
      const b = withIds[i];
      names.push(`b${i + 1}_x`, `b${i + 1}_y`, `b${i + 1}_w`, `b${i + 1}_h`, `b${i + 1}_area`, `b${i + 1}_id`);
      vals.push(b?.x ?? 0, b?.y ?? 0, b?.w ?? 0, b?.h ?? 0, b?.area ?? 0, b?.id ?? 0);
    }
    return { chans: one(names, vals) };
  },
});
