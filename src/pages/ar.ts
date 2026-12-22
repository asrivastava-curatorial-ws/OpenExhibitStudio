// The visitors' augmented reality page: a phone's (or computer's) camera, and content on the pictures it recognises.
// It plays ar.json next to it (an exported site), ?src=<address of the data>, or ?ar=<experience> from the exhibit
// this computer serves.

import * as THREE from 'three';
import type { ArExperience } from '../shared/model';
import { ArClient } from '../engine/ar/client';
import { ArView } from '../engine/ar/view';

interface Data {
  experience: ArExperience;
  assets: Record<string, { path: string; kind: string; name: string }>;
}

const canvas = document.getElementById('view') as HTMLCanvasElement;
const start = document.getElementById('start')!;
const go = document.getElementById('go') as HTMLButtonElement;
const hint = document.getElementById('hint')!;
const frame = document.getElementById('frame')!;
const err = document.getElementById('err')!;

async function main() {
  const q = new URLSearchParams(location.search);
  const src = q.get('ar') ? `/api/ar/${encodeURIComponent(q.get('ar')!)}` : q.get('src') ?? 'ar.json';
  const res = await fetch(src);
  if (!res.ok) throw new Error(`No AR experience at ${src}`);
  const data = (await res.json()) as Data;
  const base = new URL(src, location.href);
  const url = (id: string) => (data.assets[id] ? new URL(data.assets[id].path, base).href : null);
  const exp = data.experience;
  document.title = exp.title || exp.name;
  document.getElementById('title')!.textContent = exp.title || exp.name;
  document.getElementById('intro')!.textContent = exp.intro || 'Point your camera at a picture with the AR sign.';
  if (exp.accent) document.documentElement.style.setProperty('--accent', exp.accent);

  const client = new ArClient();
  client.options({ maxTrack: exp.maxTrack, fov: exp.fov, smoothing: exp.smoothing });
  const infos = await client.setTargets(exp.targets.map((t) => ({ id: t.id, url: url(t.image) ?? '' })));
  const aspects = Object.fromEntries(infos.map((t) => [t.id, t.h / t.w]));
  const view = new ArView({ url, kind: (id) => data.assets[id]?.kind, name: (id) => data.assets[id]?.name ?? id });
  view.soundOk = false;
  view.setExperience(exp, aspects);
  go.disabled = false;

  await new Promise<void>((resolve) => go.addEventListener('click', () => resolve(), { once: true }));
  view.enableSound();
  let stream: MediaStream;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(window.isSecureContext ? 'This browser has no camera access.' : 'The camera works only on a secure (https://) page, or on this computer.');
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch (e) {
    err.textContent = `${(e as Error).message || e}`;
    return;
  }
  start.remove();
  const video = document.createElement('video');
  video.playsInline = true;
  video.muted = true;
  video.srcObject = stream;
  await video.play();
  const camTex = new THREE.VideoTexture(video);
  camTex.colorSpace = THREE.NoColorSpace;
  view.setBackground(camTex);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  const size = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) renderer.setSize(w, h, false);
    return [w, h];
  };
  canvas.addEventListener('pointerup', (e) => {
    const [w, h] = size();
    view.tap(e.offsetX, e.offsetY, w, h);
  });
  hint.style.display = 'block';
  frame.style.display = 'block';
  hint.textContent = 'Point the camera at a picture';
  let last = performance.now();
  const loop = () => {
    requestAnimationFrame(loop);
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (video.videoWidth) client.frame(video, video.videoWidth, video.videoHeight);
    const [w, h] = size();
    const found = client.found;
    view.update(found, client.frameW, client.frameH, w, h, exp.fov, false, dt);
    view.render(renderer, true);
    const any = found.length > 0;
    hint.style.display = any ? 'none' : 'block';
    frame.style.display = any ? 'none' : 'block';
  };
  loop();
  (window as any).__ar = { client, view };
}

main().catch((e) => {
  err.textContent = String((e as Error).message || e);
  console.error(e);
});
