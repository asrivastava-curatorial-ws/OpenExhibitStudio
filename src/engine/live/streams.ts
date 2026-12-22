// Live video streams on a page: pictures pulled from the core's video hub (OMT, NDI, Spout,
// Syphon, WebRTC publishers, other outputs) as textures, and outputs pushed to it. Frames are
// RGBA with rows top first, prefixed by "OXVF", width, height and format (little endian).

import * as THREE from 'three';

const MAGIC = 0x4656584f; // "OXVF" read as a little-endian u32

export function encodeFrame(w: number, h: number, rgba: Uint8Array | Uint8ClampedArray): ArrayBuffer {
  const out = new ArrayBuffer(16 + w * h * 4);
  const v = new DataView(out);
  v.setUint32(0, MAGIC, true);
  v.setUint32(4, w, true);
  v.setUint32(8, h, true);
  v.setUint32(12, 0, true);
  new Uint8Array(out, 16).set(rgba.subarray(0, w * h * 4));
  return out;
}

export function decodeFrame(buf: ArrayBuffer): { w: number; h: number; rgba: Uint8Array } | null {
  if (buf.byteLength < 16) return null;
  const v = new DataView(buf);
  if (v.getUint32(0, true) !== MAGIC) return null;
  const w = v.getUint32(4, true), h = v.getUint32(8, true);
  if (v.getUint32(12, true) !== 0 || buf.byteLength !== 16 + w * h * 4) return null;
  return { w, h, rgba: new Uint8Array(buf, 16) };
}

function wsUrl(path: string): string {
  const u = new URL(path, location.href);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

/** One stream pulled by this page, shared by everything that shows it. */
export class StreamIn {
  tex: THREE.DataTexture;
  w = 0;
  h = 0;
  frames = 0;
  last = 0;
  users = 0;
  private ws: WebSocket | null = null;
  private closed = false;
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(public id: string) {
    this.tex = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.flipY = false;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.magFilter = THREE.LinearFilter;
    this.connect();
  }

  get live(): boolean {
    return this.frames > 0 && performance.now() - this.last < 3000;
  }

  private connect() {
    if (this.closed) return;
    const ws = new WebSocket(wsUrl(`/ws/video/pull?stream=${encodeURIComponent(this.id)}`));
    ws.binaryType = 'arraybuffer';
    ws.onmessage = (e) => {
      if (!(e.data instanceof ArrayBuffer)) return;
      const f = decodeFrame(e.data);
      if (!f) return;
      if (f.w !== this.w || f.h !== this.h) {
        this.tex.dispose();
        this.tex = new THREE.DataTexture(new Uint8Array(f.rgba), f.w, f.h, THREE.RGBAFormat, THREE.UnsignedByteType);
        this.tex.colorSpace = THREE.SRGBColorSpace;
        this.tex.flipY = false;
        this.tex.minFilter = THREE.LinearFilter;
        this.tex.magFilter = THREE.LinearFilter;
        this.w = f.w;
        this.h = f.h;
      } else (this.tex.image.data as Uint8Array).set(f.rgba);
      this.tex.needsUpdate = true;
      this.frames++;
      this.last = performance.now();
    };
    ws.onclose = () => {
      this.ws = null;
      if (!this.closed) this.retry = setTimeout(() => this.connect(), 2000);
    };
    this.ws = ws;
  }

  close() {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    this.ws?.close();
    this.tex.dispose();
  }
}

const pulled = new Map<string, StreamIn>();

/** Starts (or shares) pulling a stream; call release() when done. */
export function streamIn(id: string): StreamIn {
  let s = pulled.get(id);
  if (!s) {
    s = new StreamIn(id);
    pulled.set(id, s);
  }
  s.users++;
  return s;
}

export function releaseStream(s: StreamIn) {
  s.users--;
  if (s.users <= 0) {
    // A moment later, so a clip that restarts does not reconnect.
    setTimeout(() => {
      if (s.users <= 0 && pulled.get(s.id) === s) {
        pulled.delete(s.id);
        s.close();
      }
    }, 3000);
  }
}

/** Pushes frames of one output to the core (the streams page does this). */
export class StreamOut {
  private ws: WebSocket | null = null;
  private closed = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  sent = 0;

  constructor(public id: string, public name: string, public send: string[]) {
    this.connect();
  }

  private connect() {
    if (this.closed) return;
    const q = new URLSearchParams({ stream: this.id, name: this.name, send: this.send.join(',') });
    const ws = new WebSocket(wsUrl(`/ws/video/push?${q}`));
    ws.binaryType = 'arraybuffer';
    ws.onclose = () => {
      this.ws = null;
      if (!this.closed) this.retry = setTimeout(() => this.connect(), 2000);
    };
    this.ws = ws;
  }

  /** False while the previous frames are still on their way (the frame is skipped). */
  push(w: number, h: number, rgba: Uint8Array | Uint8ClampedArray): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > w * h * 8) return false;
    ws.send(encodeFrame(w, h, rgba));
    this.sent++;
    return true;
  }

  close() {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    this.ws?.close();
  }
}

export interface VideoSourceInfo {
  id: string;
  label: string;
  kind: string;
}

export const STREAM_KINDS: Record<string, string> = { omt: 'OMT', ndi: 'NDI', spout: 'Spout', syphon: 'Syphon', webrtc: 'WebRTC', out: 'Output', v4l2: 'Virtual camera', capture: 'Screen capture' };

export function streamLabel(id: string): string {
  const i = id.indexOf(':');
  if (i < 0) return id;
  return `${STREAM_KINDS[id.slice(0, i)] ?? id.slice(0, i)}: ${id.slice(i + 1)}`;
}
