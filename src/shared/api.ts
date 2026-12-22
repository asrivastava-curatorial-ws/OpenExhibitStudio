// Talking to the local core: JSON calls, uploads, dialogs and the live WebSocket with its
// show clock. Every page uses these, in the app and in an ordinary browser alike.

import type { Asset, Exhibit } from './model';

export class ApiError extends Error {}

export async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const init: RequestInit = { method: method ?? (body === undefined ? 'GET' : 'POST'), credentials: 'same-origin' };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) throw new ApiError(data?.error || `${res.status} ${res.statusText}`);
  return data as T;
}

export async function upload<T = any>(path: string, data: Blob | ArrayBuffer, type = 'application/octet-stream'): Promise<T> {
  const res = await fetch(path, { method: 'POST', body: data, headers: { 'content-type': type }, credentials: 'same-origin' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(json.error || res.statusText);
  return json as T;
}

/** Address of an exhibit media file. */
export function assetUrl(a: Asset | undefined | null): string {
  if (!a) return '';
  return '/assets/' + a.path.replace(/^assets\//, '').split('/').map(encodeURIComponent).join('/');
}

export interface DialogOptions {
  kind: 'open' | 'save' | 'folder';
  title?: string;
  multiple?: boolean;
  name?: string;
  filters?: { name: string; ext: string[] }[];
}

/** Native file dialog (in the app); in a plain browser it asks for a typed path instead. */
export async function dialog(o: DialogOptions): Promise<string[]> {
  try {
    const r = await api<{ paths: string[] }>('/api/dialog', o);
    return r.paths;
  } catch (e) {
    if (String(e).includes('only available')) {
      const p = prompt(`${o.title ?? 'Path'} (type a full path):`);
      return p ? [p] : [];
    }
    throw e;
  }
}

/**
 * Saves a file a page made (exported pages, sheets): inside the app a save dialog and the core
 * write it (downloads do nothing there); in a browser it is a download. Returns where it went,
 * or null when the person cancelled.
 */
export async function saveFile(name: string, data: Blob, filters?: { name: string; ext: string[] }[], title = 'Save'): Promise<string | null> {
  if (!inApp()) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(data);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    return name;
  }
  const [path] = await dialog({ kind: 'save', title, name, filters });
  if (!path) return null;
  await upload(`/api/save-file?path=${encodeURIComponent(path)}`, data, data.type || 'application/octet-stream');
  return path;
}

/** True in the app's own windows (the core marks them); false in an ordinary browser. */
export function inApp(): boolean {
  return !!(globalThis as any).__OEX_SHELL__;
}

/**
 * Opens one of our pages in a new window. Inside the app `window.open` does nothing, so the core
 * opens an app window; in a browser it is an ordinary pop-up. A label reuses that window.
 */
export async function openWindow(url: string, o: { title?: string; width?: number; height?: number; label?: string } = {}): Promise<void> {
  const width = o.width ?? 1280, height = o.height ?? 800;
  if (inApp()) {
    await api('/api/windows/open', { url, title: o.title ?? '', width, height, label: o.label ?? '' });
    return;
  }
  window.open(url, o.label ?? '_blank', `width=${width},height=${height}`);
}

/**
 * Prints a self-contained HTML page (it should call print() itself once loaded). Inside the app
 * the core keeps the page and opens it in an app window; in a browser it is a pop-up.
 */
export async function printHtml(html: string, title = 'Print'): Promise<void> {
  if (inApp()) {
    const r = await api<{ url: string }>('/api/print', { html });
    await openWindow(r.url, { title, width: 900, height: 1000 });
    return;
  }
  const w = window.open('', '_blank');
  if (!w) throw new ApiError('Allow pop-ups for this page to print');
  w.document.write(html);
  w.document.close();
}

/** Opens a web address (documentation, downloads) in the system's browser. */
export async function openExternal(url: string): Promise<void> {
  if (inApp()) await api('/api/open', { url });
  else window.open(url, '_blank', 'noopener');
}

export const MEDIA_FILTERS = [
  { name: 'Media', ext: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'mp4', 'webm', 'mov', 'm4v', 'mp3', 'wav', 'ogg', 'm4a', 'glb', 'gltf', 'obj', 'stl', 'ply', 'fbx', '3mf', 'dae', 'splat', 'spz', 'ksplat', 'sog', 'simpack', 'swf', 'dcr', 'pdf', 'html', 'js', 'json', 'csv'] },
  { name: 'All files', ext: ['*'] },
];

// ---------------------------------------------------------------- show clock

/** Estimates the core's show clock from ping round trips (best of recent samples). */
export class Clock {
  private offset = 0;
  private samples: [number, number][] = [];
  now(): number {
    return performance.now() + this.offset;
  }
  set(serverNow: number) {
    if (!this.samples.length) this.offset = serverNow - performance.now();
  }
  sample(t0: number, ts: number) {
    const t1 = performance.now();
    this.samples.push([t1 - t0, ts - (t0 + t1) / 2]);
    if (this.samples.length > 10) this.samples.shift();
    const best = this.samples.reduce((a, b) => (b[0] < a[0] ? b : a));
    this.offset = best[1];
  }
  get rtt(): number {
    return this.samples.length ? Math.min(...this.samples.map((s) => s[0])) : 0;
  }
}

// ---------------------------------------------------------------- live connection

export interface SessionState {
  rev: number;
  visit: number;
  vars: Record<string, any>;
  screens: Record<string, { scene: string; since: number }>;
  layers: Record<string, { visible?: boolean }>;
  timelines: Record<string, { playing: boolean; origin: number; pos: number; shown?: boolean }>;
  media: Record<string, { cmd: string; at: number; frame?: string }>;
  lang: string;
  /** Show control (cue lists): playheads, running cues, light levels. */
  cues?: { lists: Record<string, { playhead: string }>; active: any[]; lights: [number, number, number][] };
  /** Animatronics: the animation each rig plays and its show-clock start (ms). */
  motion?: Record<string, { clip: string; start: number }> | null;
}

export interface Hello {
  mode: 'studio' | 'runner' | 'serve';
  kiosk: boolean;
  /** Output windows are open on this computer's displays. */
  displays: boolean;
  /** The core runs inside the desktop app (it can open windows and dialogs). */
  desktop: boolean;
  now: number;
  node: string;
  machine: string;
  exhibit: Exhibit | null;
  revision: string | null;
  site: any;
  state: SessionState;
  audience: any;
  hw: any;
  cluster: any;
  /** Live values (`<id>.<property>`): mixer clips and faders, tempo, controlled parameters. */
  params: Record<string, any>;
  controls: { midi: string[]; osc: number };
}

type Handler = (msg: any) => void;

/** The live connection every renderer and Studio keeps to the core (`/ws/live`). */
export class Live {
  ws: WebSocket | null = null;
  clock = new Clock();
  connected = false;
  hello: Hello | null = null;
  state: SessionState | null = null;
  channels: Record<string, number> = {};
  /** Live values shared by every page and computer (see live.rs). */
  params: Record<string, any> = {};
  /** Bumped on every live value change (cheap change detection for interfaces). */
  paramsRev = 0;
  private handlers = new Map<string, Set<Handler>>();
  private pingTimer = 0;
  private closed = false;

  constructor(private url = '/ws/live') {
    this.connect();
  }

  on(type: string, fn: Handler): () => void {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)!.add(fn);
    return () => this.handlers.get(type)?.delete(fn);
  }

  private emit(type: string, msg: any) {
    this.handlers.get(type)?.forEach((fn) => fn(msg));
    this.handlers.get('*')?.forEach((fn) => fn(msg));
  }

  private connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}${this.url}`);
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.emit('connection', { connected: true });
      clearInterval(this.pingTimer);
      const ping = () => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'ping', t0: performance.now() }));
      ping();
      this.pingTimer = window.setInterval(ping, 2000);
    };
    ws.onmessage = (e) => {
      let msg: any;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      switch (msg.t) {
        case 'hello':
          this.hello = msg;
          this.state = msg.state;
          this.params = { ...(msg.params ?? {}) };
          this.paramsRev++;
          this.clock.set(msg.now);
          break;
        case 'params':
          if (msg.reset) this.params = {};
          for (const [k, v] of Object.entries(msg.set ?? {})) {
            if (v === null) delete this.params[k];
            else this.params[k] = v;
          }
          this.paramsRev++;
          break;
        case 'state':
          this.state = msg.state;
          if (this.hello) this.hello = { ...this.hello, state: msg.state };
          break;
        // Keep the latest picture in `hello`, so pages and engines that start later see it.
        case 'aud':
          if (this.hello) this.hello = { ...this.hello, audience: msg.aud };
          break;
        case 'hw':
          if (this.hello) this.hello = { ...this.hello, hw: msg.hw };
          break;
        case 'cluster':
          if (this.hello) this.hello = { ...this.hello, cluster: msg.cluster };
          break;
        case 'pong':
          this.clock.sample(msg.t0, msg.ts);
          return;
        case 'exhibit':
          if (this.hello) this.hello = { ...this.hello, exhibit: msg.exhibit, site: msg.site ?? this.hello.site };
          break;
        case 'site':
          if (this.hello) this.hello = { ...this.hello, site: msg.site };
          break;
        case 'ch':
          for (const [k, v] of Object.entries(msg.values ?? {})) if (typeof v === 'number') this.channels[k] = v;
          break;
      }
      this.emit(msg.t, msg);
    };
    ws.onclose = () => {
      this.connected = false;
      clearInterval(this.pingTimer);
      this.emit('connection', { connected: false });
      if (!this.closed) setTimeout(() => this.connect(), 1000);
    };
  }

  send(msg: unknown) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  /** Changes live values for the whole installation (null removes one). Shown at once on this page. */
  setParams(set: Record<string, unknown>) {
    for (const [k, v] of Object.entries(set)) {
      if (v === null) delete this.params[k];
      else this.params[k] = v;
    }
    this.paramsRev++;
    this.send({ t: 'p', set });
  }

  /** Runs actions in the core (mixer clips, parameters, …); `value` is what operands read as the event value. */
  act(actions: unknown[], value: unknown = null) {
    this.send({ t: 'act', actions, value });
  }

  /** A visitor event: `kind` press/change/key/…, `source` layer id or key, `screen` where it happened. */
  event(kind: string, source: string, screen = '', value: unknown = null) {
    this.send({ t: 'ev', kind, source, screen, value });
  }

  close() {
    this.closed = true;
    this.ws?.close();
  }
}

/** Small helper: debounce. */
export function debounce<T extends (...a: any[]) => void>(fn: T, ms: number): T {
  let t = 0;
  return ((...a: any[]) => {
    clearTimeout(t);
    t = window.setTimeout(() => fn(...a), ms);
  }) as T;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1 << 20) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1 << 30) return `${(n / (1 << 20)).toFixed(1)} MB`;
  return `${(n / (1 << 30)).toFixed(2)} GB`;
}
