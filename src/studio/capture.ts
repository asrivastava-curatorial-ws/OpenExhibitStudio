// Screen capture: the Studio captures a screen, window or browser tab (the system's own picker)
// and sends it to the core as the live stream `capture:<name>`, which every page and computer can
// show (clips, layers, node operators). It runs while this Studio page is open.

import { signal } from '@preact/signals';
import { StreamOut } from '../engine/live/streams';

export interface Capture {
  id: string;
  name: string;
  stop: () => void;
}

export const captures = signal<Capture[]>([]);

export function canCapture(): boolean {
  return !!navigator.mediaDevices?.getDisplayMedia;
}

/** Asks for a screen or window (needs a click) and starts sending it. Resolves to its stream id. */
export async function startCapture(maxWidth = 1920, fps = 30): Promise<string> {
  if (!canCapture()) throw new Error('this window cannot capture the screen (open the Studio in Chrome, Edge or Firefox)');
  const media = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: fps }, audio: false });
  const track = media.getVideoTracks()[0];
  const taken = new Set(captures.value.map((c) => c.name));
  let name = (track.label || 'Screen').replace(/[:\n]/g, ' ').trim().slice(0, 40) || 'Screen';
  for (let n = 2; taken.has(name); n++) name = `${name.replace(/ \(\d+\)$/, '')} (${n})`;
  const id = `capture:${name}`;
  const out = new StreamOut(id, name, []);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = media;
  await video.play().catch(() => {});
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped || !video.videoWidth) return;
    const scale = Math.min(1, maxWidth / video.videoWidth);
    const w = Math.max(2, Math.round(video.videoWidth * scale)), h = Math.max(2, Math.round(video.videoHeight * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(video, 0, 0, w, h);
    out.push(w, h, ctx.getImageData(0, 0, w, h).data);
  }, 1000 / fps);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    media.getTracks().forEach((t) => t.stop());
    out.close();
    captures.value = captures.value.filter((c) => c.id !== id);
  };
  // The system's "Stop sharing" button ends the track.
  track.addEventListener('ended', stop);
  captures.value = [...captures.value, { id, name, stop }];
  return id;
}
