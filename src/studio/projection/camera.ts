// Cameras for projector calibration: a camera on this computer (USB webcam, capture card), a
// network camera or phone app that serves still pictures (fetched through the core, which avoids
// the browser's cross-site limits), or the simulator (no hardware needed).

import { openCamera, closeCamera, listCameras as listed } from '../../engine/layers/media';
import { simRigFor, type SlPattern, type V2 } from '../../engine/calib';

/** A camera a calibration was measured with, so a later check can open it again. */
export interface CameraDesc {
  kind: 'webcam' | 'snapshot' | 'sim';
  /** Device id (webcam), or 'sim', 'sim-left', 'sim-right'. */
  id: string;
  label: string;
  url?: string;
}

export interface CameraSource {
  kind: 'webcam' | 'snapshot' | 'sim';
  label: string;
  desc: CameraDesc;
  /** Element showing the camera's live picture. */
  view: HTMLElement;
  size(): V2;
  /** A fresh picture, taken after the projectors changed. */
  grab(): Promise<ImageData>;
  /** Fixes exposure, white balance and focus from now on, where the camera allows it. */
  lock(): Promise<string>;
  close(): void;
}

/** The cameras of this computer. Browsers give no ids or names before a camera was allowed once. */
export async function listCameras(): Promise<{ id: string; label: string }[]> {
  const l = await listed();
  if (l.every((c) => c.id)) return l;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: true });
    s.getTracks().forEach((t) => t.stop());
  } catch { /* not allowed, or no camera */ }
  return (await listed()).filter((c) => c.id);
}

function canvasOf(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })!];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until the video has shown `n` new frames. */
async function nextFrames(video: HTMLVideoElement, n: number) {
  const v = video as any;
  for (let i = 0; i < n; i++) {
    if (typeof v.requestVideoFrameCallback === 'function') {
      await Promise.race([new Promise((r) => v.requestVideoFrameCallback(() => r(null))), sleep(500)]);
    } else await sleep(40);
  }
}

export function webcamSource(id: string, label: string): CameraSource {
  const s = openCamera(id);
  const video = s.video;
  video.className = 'proj-cam-video';
  video.play().catch(() => {});
  let c: HTMLCanvasElement | null = null, g: CanvasRenderingContext2D | null = null;
  return {
    kind: 'webcam',
    label,
    desc: { kind: 'webcam', id, label },
    view: video,
    size: () => [video.videoWidth || 1280, video.videoHeight || 720],
    async grab() {
      for (let t = 0; t < 50 && (!video.videoWidth || video.readyState < 2); t++) await sleep(100);
      if (!video.videoWidth) throw new Error(s.error || 'The camera shows no picture');
      await nextFrames(video, 2);
      if (!c || c.width !== video.videoWidth || c.height !== video.videoHeight) [c, g] = canvasOf(video.videoWidth, video.videoHeight);
      g!.drawImage(video, 0, 0);
      return g!.getImageData(0, 0, c.width, c.height);
    },
    async lock() {
      const track = (s.stream as MediaStream | null)?.getVideoTracks()[0];
      const caps: any = track?.getCapabilities?.() ?? {};
      const want: any = {};
      for (const [k, v] of [['exposureMode', 'manual'], ['whiteBalanceMode', 'manual'], ['focusMode', 'manual']]) if (caps[k]?.includes?.(v)) want[k] = v;
      if (!track || !Object.keys(want).length) return 'This camera keeps its automatic exposure: switch it off in the camera’s own settings if you can.';
      try {
        await track.applyConstraints({ advanced: [want] });
        return '';
      } catch {
        return 'The camera did not accept fixed exposure.';
      }
    },
    close: () => closeCamera(id),
  };
}

/** A camera that serves a still picture at `url` (IP cameras, phone camera apps). */
export function snapshotSource(url: string): CameraSource {
  const img = document.createElement('img');
  img.className = 'proj-cam-video';
  let size: V2 = [1280, 720];
  let c: HTMLCanvasElement | null = null, g: CanvasRenderingContext2D | null = null;
  let closed = false, last = '';
  const fetchOne = async (): Promise<ImageBitmap> => {
    const r = await fetch(`/api/data/fetch?url=${encodeURIComponent(url)}&t=${Date.now()}`, { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) throw new Error(`The camera answered ${r.status}`);
    const blob = await r.blob();
    if (last) URL.revokeObjectURL(last);
    last = URL.createObjectURL(blob);
    img.src = last;
    const bmp = await createImageBitmap(blob);
    size = [bmp.width, bmp.height];
    return bmp;
  };
  // A slow live view while nothing else asks for pictures.
  let busy = false;
  const tick = async () => {
    while (!closed) {
      if (!busy) await fetchOne().catch(() => {});
      await sleep(700);
    }
  };
  tick();
  return {
    kind: 'snapshot',
    label: url,
    desc: { kind: 'snapshot', id: 'net', label: url, url },
    view: img,
    size: () => size,
    async grab() {
      busy = true;
      try {
        const bmp = await fetchOne();
        if (!c || c.width !== bmp.width || c.height !== bmp.height) [c, g] = canvasOf(bmp.width, bmp.height);
        g!.drawImage(bmp, 0, 0);
        bmp.close();
        return g!.getImageData(0, 0, c.width, c.height);
      } finally {
        busy = false;
      }
    },
    lock: async () => 'Fix exposure and white balance in the camera’s own settings.',
    close: () => {
      closed = true;
      if (last) URL.revokeObjectURL(last);
    },
  };
}

/** What happens in the simulated room: projectors and cameras that moved (alignment checks, tests). */
export const simWorld = { drift: new Map<string, V2>(), shift: new Map<string, V2>(), objects: null as { outlines: V2[][]; wall: number } | null };

/** Two objects on a table for trying camera masks without hardware: a vase and a box. */
export const SIM_OBJECTS: { outlines: V2[][]; wall: number } = {
  wall: 0.35,
  outlines: [
    [[300, 200], [350, 200], [342, 235], [372, 290], [360, 345], [290, 345], [278, 290], [308, 235]],
    [[560, 240], [690, 250], [684, 350], [556, 342]],
  ],
};
(globalThis as any).__oexSim = {
  nudge: (id: string, dx: number, dy: number) => simWorld.drift.set(id, [dx, dy]),
  moveCamera: (view: string, dx: number, dy: number) => simWorld.shift.set(view, [dx, dy]),
  reset: () => { simWorld.drift.clear(); simWorld.shift.clear(); },
};

export const SIM_CAMERAS: [string, string][] = [['sim', 'Simulator (no hardware)'], ['sim-left', 'Simulator: left camera'], ['sim-right', 'Simulator: right camera']];

/** The simulator: projectors side by side on a slightly curved screen, seen by a 960 × 540 camera
 * (or one of two cameras that each see about two thirds of it). */
export function simSource(outputs: { id: string; resolution: V2 }[], showing: () => Map<string, SlPattern>, id = 'sim'): CameraSource {
  const view = id === 'sim-left' ? 'left' : id === 'sim-right' ? 'right' : null;
  const rig = simRigFor(outputs.map((o) => ({ id: o.id, res: o.resolution })), 960, 540, view);
  const [c, g] = canvasOf(rig.w, rig.h);
  c.className = 'proj-cam-video';
  const sync = () => {
    rig.drift = simWorld.drift;
    rig.objects = simWorld.objects;
    rig.shift = simWorld.shift.get(view ?? 'main') ?? [0, 0];
  };
  const draw = () => {
    sync();
    const img = new ImageData(rig.frame(showing()), rig.w, rig.h);
    g.putImageData(img, 0, 0);
    return img;
  };
  // Idle view: every simulated projector showing a grey picture.
  let closed = false;
  const idle = async () => {
    while (!closed) {
      if (!showing().size) {
        sync();
        const all = new Map(outputs.map((o) => [o.id, { kind: 'color', color: [0.55, 0.55, 0.55] } as SlPattern]));
        g.putImageData(new ImageData(rig.frame(all), rig.w, rig.h), 0, 0);
      }
      await sleep(1500);
    }
  };
  idle();
  const label = SIM_CAMERAS.find((x) => x[0] === id)?.[1] ?? 'Simulator';
  return {
    kind: 'sim',
    label,
    desc: { kind: 'sim', id, label },
    view: c,
    size: () => [rig.w, rig.h],
    grab: async () => draw(),
    lock: async () => '',
    close: () => { closed = true; },
  };
}

/** Opens a camera again from its description (a webcam whose id changed is found by its name). */
export async function openSource(d: CameraDesc, outputs: { id: string; resolution: V2 }[], showing: () => Map<string, SlPattern>): Promise<CameraSource> {
  if (d.kind === 'sim') return simSource(outputs, showing, d.id);
  if (d.kind === 'snapshot') return snapshotSource(d.url ?? d.label);
  const cams = await listCameras();
  const cam = cams.find((c) => c.id === d.id) ?? cams.find((c) => c.label === d.label);
  if (!cam) throw new Error(`The camera “${d.label}” is not connected`);
  return webcamSource(cam.id, cam.label);
}
