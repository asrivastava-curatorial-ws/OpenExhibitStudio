// Studio state: the exhibit being edited, undo/redo, selection, saving, recovery and Try it.

import { pluginHost } from '../engine/plugins';
import { computed, effect, signal } from '@preact/signals';
import { normalize, type Asset, type Exhibit, type Layer, type Scene } from '../shared/model';
import type { SiteProfile } from '../shared/installation';
import { api, debounce, Live } from '../shared/api';
import { toast, errorToast } from '../ui/kit';
import { syncShaders } from '../engine/live/shaders';

export type Workspace =
  | 'home' | 'screens' | 'interactions' | 'timeline' | 'media' | 'installation' | 'projection' | 'hardware' | 'audience' | 'booth' | 'book' | 'publish'
  | 'mixer' | 'mapping' | 'nodes' | 'circuits' | 'animate' | 'model' | 'diorama' | 'data' | 'hub' | 'plugins' | 'sketch' | 'hologram' | 'cues' | 'sandbox' | 'tours' | 'sky' | 'motion' | 'show' | 'ar' | 'passport' | 'story' | 'design' | 'mechanics' | 'planner' | 'film'
  /** A workspace a plug-in adds: `plugin:<plugin id>/<workspace id>`. */
  | `plugin:${string}`;

export const doc = signal<Exhibit | null>(null);
export const project = signal<{ dir: string; title: string; revision: string; readOnly: boolean } | null>(null);
export const dirty = signal(false);
export const workspace = signal<Workspace>('home');
export const sceneId = signal<string>('');
export const selection = signal<string[]>([]);
export const trying = signal(false);
export const live = new Live();

/** Live core state for Studio pages (connection, session, audience, hardware, trace). */
export const coreState = signal<{ connected: boolean; aud: any; hw: any; state: any; trace: any[]; cluster: any }>({ connected: false, aud: { active: false }, hw: { devices: [], values: {} }, state: null, trace: [], cluster: null });
live.on('*', (m) => {
  const s = { ...coreState.value };
  if (m.t === 'hello') Object.assign(s, { aud: m.audience, hw: m.hw, state: m.state, cluster: m.cluster });
  else if (m.t === 'state') s.state = m.state;
  else if (m.t === 'aud') s.aud = m.aud;
  else if (m.t === 'hw') s.hw = m.hw;
  else if (m.t === 'cluster') s.cluster = m.cluster;
  else if (m.t === 'trace') s.trace = [...s.trace.slice(-199), m];
  else if (m.t === 'ch') s.hw = { ...s.hw, values: { ...s.hw.values, ...m.values } };
  else if (m.t === 'out') s.hw = { ...s.hw, outputs: { ...(s.hw.outputs ?? {}), [m.channel]: m.value } };
  else if (m.t === 'log' && (m.entry.level === 'error' || m.entry.level === 'warn')) toast(m.entry.text, m.entry.level === 'error' ? 'error' : 'warn');
  else return;
  coreState.value = s;
});
live.on('connection', (m) => (coreState.value = { ...coreState.value, connected: m.connected }));

/** This computer's site profile (on-site calibration) and what the core reported about itself. */
export const siteProfile = signal<SiteProfile>({});
export const helloInfo = signal<{ mode: string; desktop: boolean; displays: boolean; node: string; machine: string; version?: string }>({ mode: 'studio', desktop: false, displays: false, node: '', machine: '' });
live.on('hello', (m) => {
  siteProfile.value = m.site ?? {};
  helloInfo.value = { mode: m.mode, desktop: !!m.desktop, displays: !!m.displays, node: m.node, machine: m.machine };
});
live.on('site', (m) => (siteProfile.value = m.site ?? {}));
live.on('exhibit', (m) => m.site && (siteProfile.value = m.site));

// Imported shaders become mixer effects and sources as soon as they are in the document.
effect(() => syncShaders(doc.value));

export const scene = computed<Scene | null>(() => doc.value?.scenes.find((s) => s.id === sceneId.value) ?? doc.value?.scenes[0] ?? null);
export const selectedLayers = computed<Layer[]>(() => (scene.value?.layers ?? []).filter((l) => selection.value.includes(l.id)));

// ---------------------------------------------------------------- undo / redo

const undoStack: { doc: Exhibit; key: string; at: number }[] = [];
const redoStack: Exhibit[] = [];
export const historyRev = signal(0);

/**
 * Changes the document. `fn` receives a copy to change in place (or returns a new document).
 * Edits with the same `coalesce` key within a second share one undo step (typing, dragging).
 */
export function update(fn: (d: Exhibit) => unknown, coalesce = '') {
  const cur = doc.value;
  if (!cur) return;
  const copy = structuredClone(cur);
  const ret = fn(copy) as any;
  // `fn` may return a whole new document (templates); any other return value is ignored.
  const result: Exhibit = ret && typeof ret === 'object' && ret.format === 'openexhibit' && Array.isArray(ret.scenes) ? ret : copy;
  const last = undoStack[undoStack.length - 1];
  const now = performance.now();
  if (!(coalesce && last && last.key === coalesce && now - last.at < 1000)) {
    undoStack.push({ doc: cur, key: coalesce, at: now });
    if (undoStack.length > 200) undoStack.shift();
  } else last.at = now;
  redoStack.length = 0;
  doc.value = result;
  dirty.value = true;
  historyRev.value++;
  afterChange();
}

export function undo() {
  const prev = undoStack.pop();
  if (!prev || !doc.value) return;
  redoStack.push(doc.value);
  doc.value = prev.doc;
  dirty.value = true;
  historyRev.value++;
  afterChange();
}

export function redo() {
  const next = redoStack.pop();
  if (!next || !doc.value) return;
  undoStack.push({ doc: doc.value, key: '', at: 0 });
  doc.value = next;
  dirty.value = true;
  historyRev.value++;
  afterChange();
}

export const canUndo = computed(() => (historyRev.value, undoStack.length > 0));
export const canRedo = computed(() => (historyRev.value, redoStack.length > 0));

// ---------------------------------------------------------------- persistence

/** Fill in derived data (compiled circuit programs…) just before the document is written. */
export const beforeSave: ((d: Exhibit) => void)[] = [];

function prepared(): Exhibit | null {
  const d = doc.value;
  if (d) for (const f of beforeSave) f(d);
  return d;
}

const autosave = debounce(() => {
  if (doc.value && dirty.value && !project.value?.readOnly) api('/api/project/autosave', { doc: prepared() }).catch(() => {});
}, 2000);

const pushTry = debounce(() => {
  if (trying.value && doc.value) api('/api/session/load', { doc: doc.value, keep: true }).catch(errorToast);
}, 250);

/** Outside data sources run from the document being edited, so their values show while editing. */
let lastSources = '';
const pushData = debounce(() => {
  const sources = doc.value?.data?.sources ?? [];
  const text = JSON.stringify(sources);
  if (text === lastSources) return;
  lastSources = text;
  api('/api/data/sources', { sources }).catch(() => {});
}, 600);

/** The core runs mixer actions, autopilot and control mappings from the document being edited. */
const pushLive = debounce(() => {
  const d = doc.value;
  if (d) api('/api/live/model', { compositions: d.compositions ?? [], controls: d.controls ?? [], assets: d.assets, settings: d.settings }).catch(() => {});
}, 300);

function afterChange() {
  autosave();
  pushTry();
  pushLive();
  pushData();
}

export function setDoc(d: Exhibit, summary: any) {
  doc.value = normalize(d);
  project.value = { dir: summary.dir, title: summary.title, revision: summary.revision, readOnly: !!summary.readOnly };
  dirty.value = false;
  undoStack.length = 0;
  redoStack.length = 0;
  historyRev.value++;
  sceneId.value = d.screens[0]?.start ?? d.scenes[0]?.id ?? '';
  selection.value = [];
  if (workspace.value === 'home') workspace.value = 'screens';
  document.title = `${d.title} — OpenExhibit Studio`;
}

export async function save(): Promise<boolean> {
  if (!doc.value) return false;
  if (project.value?.readOnly) {
    toast('This is a template or an installed package: use Save as to keep your own copy.', 'warn');
    return saveAs();
  }
  try {
    const r = await api('/api/project/save', { doc: prepared() });
    dirty.value = false;
    if (project.value) project.value = { ...project.value, revision: r.revision };
    toast('Saved', 'ok', 1500);
    return true;
  } catch (e) {
    errorToast(e);
    return false;
  }
}

export async function saveAs(): Promise<boolean> {
  const { dialog } = await import('../shared/api');
  const [dir] = await dialog({ kind: 'folder', title: 'Choose an empty folder for the exhibit' });
  if (!dir || !doc.value) return false;
  try {
    const r = await api('/api/project/save', { doc: prepared(), dir });
    project.value = { dir: r.summary.dir, title: r.summary.title, revision: r.summary.revision, readOnly: false };
    dirty.value = false;
    toast(`Saved in ${r.summary.dir}`, 'ok');
    return true;
  } catch (e) {
    errorToast(e);
    return false;
  }
}

export async function openPath(path: string) {
  try {
    const r = await api('/api/project/open', { path });
    setDoc(r.doc, r.summary);
    const rec = await api('/api/project');
    if (rec.recovery) {
      const { confirmBox } = await import('../ui/kit');
      if (await confirmBox('Restore unsaved changes?', 'Studio closed before this exhibit was saved. Restore the changes it kept?', 'Restore')) {
        const r2 = await api('/api/project/recovery', {});
        if (r2.doc) {
          doc.value = r2.doc;
          dirty.value = true;
        }
      } else await api('/api/project/recovery', { discard: true });
    }
  } catch (e) {
    errorToast(e);
  }
}

// ---------------------------------------------------------------- Try it

export async function setTrying(on: boolean) {
  if (!doc.value) return;
  if (on) {
    try {
      await api('/api/session/load', { doc: doc.value, keep: false });
      trying.value = true;
      // Plug-in services start with each run (the run's variables are new).
      pluginHost.restartServices();
    } catch (e) {
      errorToast(e);
    }
  } else {
    trying.value = false;
    pluginHost.syncServices();
  }
}

// ---------------------------------------------------------------- helpers

export function assetsOf(kind?: string): Asset[] {
  return Object.values(doc.value?.assets ?? {}).filter((a) => !kind || assetIs(a, kind)).sort((a, b) => a.name.localeCompare(b.name));
}

/** Files added before 2.0 knew SWF and Shockwave movies are kind 'other': their extension says what they are. */
export function assetIs(a: Asset, kind: string): boolean {
  if (a.kind === kind) return true;
  if (kind === 'flash') return /\.(swf|spl)$/i.test(a.name);
  if (kind === 'shockwave') return /\.(dcr|dir|dxr)$/i.test(a.name);
  return false;
}

export function allVariables(): string[] {
  const d = doc.value;
  if (!d) return [];
  const set = new Set(d.variables.map((v) => v.name));
  for (const s of d.scenes) for (const l of s.layers) if (l.props?.var) set.add(l.props.var);
  for (const r of d.rules) for (const a of r.do) if ('var' in a && a.var) set.add(a.var as string);
  return [...set].filter(Boolean).sort();
}

export function allChannels(dir?: 'in' | 'out'): string[] {
  const d = doc.value;
  if (!d) return [];
  return d.devices.flatMap((dev) => dev.channels.filter((c) => !dir || c.direction === dir).map((c) => c.name));
}

export function layerName(id: string): string {
  for (const s of doc.value?.scenes ?? []) for (const l of s.layers) if (l.id === id) return `${l.name} (${s.name})`;
  return id ? `missing layer ${id}` : '—';
}

export function sceneName(id: string): string {
  return doc.value?.scenes.find((s) => s.id === id)?.name ?? (id ? `missing scene ${id}` : '—');
}
