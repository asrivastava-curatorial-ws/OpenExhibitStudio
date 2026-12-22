// Plug-in packages in a page. Loads the exhibit's plug-ins (and, in Studio, the ones installed on
// the computer) and keeps what each adds registered while it is loaded: layers, mixer effects and
// sources, node operators, actions, background services, and in Studio workspaces and commands.
// A plug-in is an ES module exporting `activate(oex)`; docs/PLUGINS.md describes `oex`.

import * as THREE from 'three';
import { signal } from '@preact/signals';
import type { Exhibit, PluginManifest, PluginPermission } from '../shared/model';
import type { FieldDef } from '../shared/defs';
import { EFFECT, registerEffect, unregisterEffect, type FxParam } from './live/effects';
import { GENERATOR, registerGenerator, unregisterGenerator } from './live/generators';
import { compileShader } from './live/shaders';
import { OPS, type OpDef } from './nodes/types';

/** The plug-in API this release offers (plugin.json `api`). */
export const PLUGIN_API = 1;

// ---------------------------------------------------------------- what plug-ins add

export interface PluginLayerApi {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  /** The layer's settings (its fields' values). */
  config: Record<string, any>;
  vars(): Record<string, any>;
  emit(name: string, value?: unknown): void;
  assetUrl(id: string): string;
  /** A file of the plug-in. */
  url(path: string): string;
}

export interface PluginLayerInstance {
  update?(f: { t: number; dt: number; vars: Record<string, any>; channels: Record<string, number>; lang: string; editing: boolean; config: Record<string, any> }): void;
  pointer?(e: { type: string; x: number; y: number; id: number }): void;
  dispose?(): void;
}

export interface PluginLayerDef {
  type: string;
  label: string;
  icon?: string;
  /** Size of a new layer (pixels). */
  size?: [number, number];
  help?: string;
  /** Settings shown in the inspector (the same kinds as built-in layers: text, number, range, color, bool, select, asset, var, channel …). */
  fields?: FieldDef[];
  defaults?: Record<string, unknown>;
  create(api: PluginLayerApi): PluginLayerInstance;
}

export interface PluginEffectDef { id: string; name: string; isf?: string; file?: string; help?: string }
export interface PluginSourceDef {
  id: string;
  name: string;
  /** An ISF generator (no input image), as text or a file of the plug-in. */
  isf?: string;
  file?: string;
  /** Or drawn with the canvas 2D API every frame (y down). */
  params?: FxParam[];
  canvas?: (ctx: CanvasRenderingContext2D, w: number, h: number, params: Record<string, any>, time: number) => void;
}

export interface PluginActionCtx {
  /** What triggered it: the event's source and value, and its screen. */
  event: string;
  value: unknown;
  screen: string;
  vars: Record<string, any>;
  set(name: string, value: unknown): void;
  emit(name: string, value?: unknown): void;
  act(actions: unknown[]): void;
}

export interface PluginActionDef {
  type: string;
  label: string;
  fields?: FieldDef[];
  defaults?: Record<string, unknown>;
  /** A sentence for the interactions list ("flash the lamp 3 times"). */
  describe?(params: Record<string, any>): string;
  run(params: Record<string, any>, ctx: PluginActionCtx): unknown;
}

export interface PluginServiceCtx {
  vars(): Record<string, any>;
  set(name: string, value: unknown): void;
  emit(name: string, value?: unknown): void;
  act(actions: unknown[]): void;
  /** Custom events of the exhibit as they happen. */
  on(fn: (name: string, value: unknown) => void): () => void;
  log(...a: unknown[]): void;
  url(path: string): string;
}

export interface PluginServiceDef {
  id: string;
  label: string;
  /** Runs on the exhibit's main page while it plays; returns a function that stops it. */
  start(ctx: PluginServiceCtx): (() => void) | void | Promise<(() => void) | void>;
}

export interface StudioApi {
  doc(): Exhibit | null;
  /** Changes the exhibit (one undo step). */
  update(fn: (d: Exhibit) => void): void;
  /** The plug-in's own data kept in the exhibit (exhibit.extensions[id]). */
  data<T = unknown>(): T | undefined;
  setData(value: unknown): void;
  toast(text: string, kind?: 'info' | 'ok' | 'warn' | 'error'): void;
  /** Opens a workspace ('screens', 'media' …, or a plug-in's own 'plugin:<id>/<workspace>'). */
  open(workspace: string): void;
  /** Selected layers (Screens). */
  selection(): string[];
}

export interface StudioWorkspaceDef {
  id: string;
  label: string;
  icon?: string;
  mount(el: HTMLElement, oex: OexApi): (() => void) | void;
}

export interface StudioCommandDef { id: string; label: string; run(oex: OexApi): unknown }

/** A web request's answer (oex.fetch), shaped like a browser Response. */
export interface OexResponse {
  status: number;
  ok: boolean;
  type: string;
  text(): Promise<string>;
  json(): Promise<any>;
  /** The body's bytes (pictures, files). */
  bytes(): Promise<Uint8Array>;
}

/** What a plug-in's activate(oex) receives. */
export interface OexApi {
  id: string;
  version: string;
  apiVersion: number;
  three: typeof THREE;
  /** Its settings on this computer (plugin.json `settings`, set in Studio). */
  settings: Record<string, any>;
  /** Whether it asked for a permission (one that lists none has them all). */
  may(permission: PluginPermission): boolean;
  /** A web request made by this computer for it (permission `network`): any address, no browser limits. */
  fetch(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<OexResponse>;
  /** Its own small store on this computer (permission `storage`). */
  storage: { get(key: string): any; set(key: string, value: unknown): Promise<void>; remove(key: string): Promise<void>; all(): Record<string, any> };
  url(path: string): string;
  fetchText(path: string): Promise<string>;
  log(...a: unknown[]): void;
  vars(): Record<string, any>;
  set(name: string, value: unknown): void;
  emit(name: string, value?: unknown): void;
  act(actions: unknown[]): void;
  on(fn: (name: string, value: unknown) => void): () => void;
  layers: { register(def: PluginLayerDef): void };
  effects: { register(def: PluginEffectDef): Promise<void> };
  sources: { register(def: PluginSourceDef): Promise<void> };
  nodes: { define(def: Omit<OpDef, 'group'> & { group?: string }): void };
  actions: { register(def: PluginActionDef): void };
  services: { register(def: PluginServiceDef): void };
  /** Only in Studio (null elsewhere). */
  studio: (StudioApi & { addWorkspace(def: StudioWorkspaceDef): void; addCommand(def: StudioCommandDef): void }) | null;
}

/** What the page offers plug-ins: the Runner, Studio and Try it set it. */
export interface PluginContext {
  studio: boolean;
  /** Actions and services run on one page only: the exhibit's main window (Studio while trying it). */
  primary(): boolean;
  vars(): Record<string, any>;
  set(name: string, value: unknown): void;
  emit(name: string, value: unknown): void;
  act(actions: unknown[]): void;
  onEvent(fn: (name: string, value: unknown) => void): () => void;
  studioApi?(pluginId: string): StudioApi;
  /** Shows a plug-in's error to the person (Studio); the console has it either way. */
  report?(text: string): void;
}

const quiet: PluginContext = {
  studio: false, primary: () => false, vars: () => ({}), set: () => {}, emit: () => {}, act: () => {}, onEvent: () => () => {},
};

// ---------------------------------------------------------------- the host

interface Entry {
  manifest: PluginManifest;
  where: 'exhibit' | 'computer';
  base: string;
  status: 'loading' | 'ready' | 'error';
  error: string;
  alive: boolean;
  ready: Promise<void>;
  undo: (() => void)[];
  modules: any[];
  adds: Record<'layers' | 'effects' | 'sources' | 'nodes' | 'actions' | 'services' | 'workspaces' | 'commands', string[]>;
  /** Its storage (permission storage), loaded before it starts. */
  stored: Record<string, any>;
}

export interface PluginStatus {
  id: string;
  manifest: PluginManifest;
  where: 'exhibit' | 'computer';
  status: Entry['status'];
  error: string;
  adds: Entry['adds'];
}

const ID = /^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export class PluginHost {
  /** Bumped whenever plug-ins load, fail or unload (menus and lists redraw). */
  rev = signal(0);
  ctx: PluginContext = quiet;
  layers = new Map<string, { plugin: string; def: PluginLayerDef; base: string }>();
  actions = new Map<string, { plugin: string; def: PluginActionDef }>();
  services = new Map<string, { plugin: string; def: PluginServiceDef; stop?: (() => void) | null; running: boolean }>();
  workspaces = new Map<string, { plugin: string; def: StudioWorkspaceDef; api: OexApi }>();
  commands = new Map<string, { plugin: string; def: StudioCommandDef; api: OexApi }>();
  private entries = new Map<string, Entry>();
  private want = { exhibit: new Map<string, PluginManifest>(), computer: new Map<string, PluginManifest>() };
  private stamp = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  configure(ctx: PluginContext) {
    this.ctx = ctx;
    if (!this.timer && typeof setInterval !== 'undefined') this.timer = setInterval(() => this.tickServices(), 1000);
  }

  /** The exhibit's plug-in packages (every page showing the exhibit calls this). */
  setExhibit(doc: Exhibit | null) {
    const m = new Map<string, PluginManifest>();
    for (const p of doc?.plugins ?? []) if (p.kind === 'package' && p.manifest && ID.test(p.manifest.id)) m.set(p.manifest.id, p.manifest);
    if (sameMap(m, this.want.exhibit)) return;
    this.want.exhibit = m;
    this.apply();
  }

  /** Packages installed on this computer (Studio offers what they add in every exhibit). */
  setComputer(list: PluginManifest[]) {
    const m = new Map<string, PluginManifest>();
    for (const p of list) if (ID.test(p.id)) m.set(p.id, p);
    if (sameMap(m, this.want.computer)) return;
    this.want.computer = m;
    this.apply();
  }

  /** Loads everything again from its files (after editing a plug-in). */
  reload(id?: string) {
    this.stamp = Date.now();
    for (const [pid, e] of [...this.entries]) {
      if (id && pid !== id) continue;
      this.unload(pid);
      this.load(e.manifest, e.where);
    }
  }

  status(): PluginStatus[] {
    return [...this.entries.values()].map((e) => ({ id: e.manifest.id, manifest: e.manifest, where: e.where, status: e.status, error: e.error, adds: e.adds }));
  }

  /** Waits until the plug-ins asked for so far have loaded (or failed). */
  async settled(): Promise<void> {
    await Promise.all([...this.entries.values()].map((e) => e.ready));
  }

  private apply() {
    const want = new Map<string, { m: PluginManifest; where: 'exhibit' | 'computer' }>();
    for (const [id, m] of this.want.computer) want.set(id, { m, where: 'computer' });
    // The exhibit's own copy wins (its files are served first).
    for (const [id, m] of this.want.exhibit) want.set(id, { m, where: 'exhibit' });
    for (const id of [...this.entries.keys()]) if (!want.has(id)) this.unload(id);
    for (const [id, w] of want) {
      const e = this.entries.get(id);
      if (e && e.where === w.where && JSON.stringify(e.manifest) === JSON.stringify(w.m)) continue;
      if (e) this.unload(id);
      this.load(w.m, w.where);
    }
  }

  private load(m: PluginManifest, where: 'exhibit' | 'computer') {
    const base = `/plugins/${m.id}@${this.stamp}/`;
    const e: Entry = {
      manifest: m, where, base, status: 'loading', error: '', alive: true, ready: Promise.resolve(), undo: [], modules: [],
      adds: { layers: [], effects: [], sources: [], nodes: [], actions: [], services: [], workspaces: [], commands: [] }, stored: {},
    };
    this.entries.set(m.id, e);
    e.ready = (async () => {
      try {
        const api = this.apiFor(e);
        await this.prepare(e, api);
        for (const f of m.shaders ?? []) {
          const stem = f.replace(/^.*\//, '').replace(/\.[^.]+$/, '');
          const pretty = stem.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
          await this.shader(e, f, await api.fetchText(f), stem.replace(/[^A-Za-z0-9_-]/g, '-'), pretty);
        }
        for (const f of [m.main, this.ctx.studio ? m.studio : undefined]) {
          if (!f || !e.alive) continue;
          const mod = await import(/* @vite-ignore */ new URL(base + f.replace(/^\.?\//, ''), location.href).href);
          e.modules.push(mod);
          const activate = mod.activate ?? mod.default;
          if (typeof activate === 'function') await activate(api);
        }
        if (e.alive) e.status = 'ready';
      } catch (err: any) {
        e.status = 'error';
        e.error = String(err?.message ?? err);
        console.warn(`plug-in ${m.id}:`, err);
      }
      this.rev.value++;
    })();
    this.rev.value++;
  }

  private unload(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    e.alive = false;
    for (const mod of e.modules) {
      try {
        mod.deactivate?.();
      } catch (err) {
        console.warn(`plug-in ${id} deactivate:`, err);
      }
    }
    for (const u of e.undo.reverse()) {
      try {
        u();
      } catch (err) {
        console.warn(`plug-in ${id} unload:`, err);
      }
    }
    this.entries.delete(id);
    this.rev.value++;
  }

  private async shader(e: Entry, file: string, code: string, id: string, name: string, want?: 'effect' | 'source') {
    const program = compileShader({ id: `${e.manifest.id}:${id}`, name, format: 'isf', role: want ?? 'effect', code });
    const role = program.role;
    if (want && role !== want) throw new Error(`${file || name}: an ISF ${want === 'effect' ? 'effect needs an inputImage input' : 'source must not have an inputImage input'}`);
    const fx = `plugin:${e.manifest.id}:${id}`;
    if (!e.alive) return;
    if (role === 'effect') {
      registerEffect({ id: fx, name, group: 'Plug-ins', params: program.params, glsl: '', program, help: program.description });
      e.adds.effects.push(id);
      e.undo.push(() => EFFECT[fx] && unregisterEffect(fx));
    } else {
      registerGenerator({ id: fx, name, group: 'Plug-ins', params: program.params, program });
      e.adds.sources.push(id);
      e.undo.push(() => GENERATOR[fx] && unregisterGenerator(fx));
    }
    this.rev.value++;
  }

  /** Settings and stored values, before the plug-in starts. */
  private async prepare(e: Entry, api: OexApi) {
    const id = encodeURIComponent(e.manifest.id);
    if (e.manifest.settings?.length) {
      const r = await fetch(`/api/plugins/settings/values?id=${id}`, { credentials: 'same-origin' }).catch(() => null);
      if (r?.ok) Object.assign(api.settings, (await r.json()).values ?? {});
      else for (const d of e.manifest.settings) if (d.default !== undefined) api.settings[d.key] = d.default;
    }
    if (permitted(e.manifest, 'storage')) {
      const r = await fetch(`/api/plugins/storage?id=${id}`, { credentials: 'same-origin' }).catch(() => null);
      if (r?.ok) Object.assign(e.stored, (await r.json()).values ?? {});
    }
  }

  private apiFor(e: Entry): OexApi {
    const id = e.manifest.id;
    const host = this;
    /** Throws unless the plug-in asked for the permission. */
    const need = (p: PluginPermission, what: string) => {
      if (!permitted(e.manifest, p)) throw new Error(`${what} needs the “${p}” permission: add it to "permissions" in plugin.json`);
    };
    const post = async (path: string, body: unknown) => {
      const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || r.statusText);
      return j;
    };
    const key = (x: string) => `${id}/${x}`;
    const check = (what: string, name: string) => {
      if (!NAME.test(name ?? '')) throw new Error(`${what} “${name}”: use letters, digits, - and _`);
    };
    const added = (kind: keyof Entry['adds'], name: string, undo: () => void) => {
      e.adds[kind].push(name);
      e.undo.push(undo);
      host.rev.value++;
    };
    const studioRaw = this.ctx.studio && this.ctx.studioApi ? this.ctx.studioApi(id) : null;
    const studio = studioRaw && {
      ...studioRaw,
      update: (fn: (d: Exhibit) => void) => { need('exhibit', 'oex.studio.update'); studioRaw.update(fn); },
      setData: (v: unknown) => { need('exhibit', 'oex.studio.setData'); studioRaw.setData(v); },
    };
    const api: OexApi = {
      id,
      version: e.manifest.version ?? '',
      apiVersion: PLUGIN_API,
      three: THREE,
      settings: {},
      may: (p) => permitted(e.manifest, p),
      fetch: async (url, init = {}) => {
        need('network', 'oex.fetch');
        const r = await post('/api/plugins/fetch', { id, url, method: init.method ?? 'GET', headers: Object.entries(init.headers ?? {}), body: init.body });
        const bytes = () => r.base64 !== undefined ? Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0)) : new TextEncoder().encode(r.text ?? '');
        const text = () => r.text !== undefined ? r.text : new TextDecoder().decode(bytes());
        return { status: r.status, ok: r.status >= 200 && r.status < 300, type: r.type ?? '', text: async () => text(), json: async () => JSON.parse(text()), bytes: async () => bytes() };
      },
      storage: {
        get: (k) => { need('storage', 'oex.storage'); return e.stored[k]; },
        all: () => { need('storage', 'oex.storage'); return { ...e.stored }; },
        set: async (k, v) => { need('storage', 'oex.storage'); e.stored[k] = v; await post('/api/plugins/storage', { id, key: k, value: v ?? null }); },
        remove: async (k) => { need('storage', 'oex.storage'); delete e.stored[k]; await post('/api/plugins/storage', { id, key: k, value: null }); },
      },
      url: (p) => new URL(e.base + p.replace(/^\.?\//, ''), location.href).href,
      fetchText: async (p) => {
        const r = await fetch(api.url(p));
        if (!r.ok) throw new Error(`${p}: ${r.status}`);
        return r.text();
      },
      log: (...a) => console.info(`[${id}]`, ...a),
      vars: () => host.ctx.vars(),
      set: (n, v) => { need('variables', 'oex.set'); host.ctx.set(n, v); },
      emit: (n, v) => host.ctx.emit(n, v ?? null),
      act: (a) => { need('actions', 'oex.act'); host.ctx.act(a); },
      on: (fn) => {
        const off = host.ctx.onEvent(fn);
        e.undo.push(off);
        return off;
      },
      layers: {
        register(def) {
          check('Layer', def.type);
          if (!e.alive) return;
          if (typeof def.create !== 'function') throw new Error(`layer ${def.type} has no create()`);
          host.layers.set(key(def.type), { plugin: id, def, base: e.base });
          added('layers', def.type, () => host.layers.delete(key(def.type)));
        },
      },
      effects: {
        async register(def) {
          check('Effect', def.id);
          const code = def.isf ?? (def.file ? await api.fetchText(def.file) : '');
          await host.shader(e, def.file ?? '', code, def.id, def.name, 'effect');
        },
      },
      sources: {
        async register(def) {
          check('Source', def.id);
          if (def.canvas) {
            const fx = `plugin:${id}:${def.id}`;
            if (!e.alive) return;
            const draw = def.canvas;
            let failed = '';
            // A plug-in that throws draws its error instead of stopping the mixer.
            const canvas = (ctx: CanvasRenderingContext2D, w: number, h: number, p: Record<string, any>, time: number) => {
              try {
                if (!failed) draw(ctx, w, h, p, time);
              } catch (err: any) {
                failed = String(err?.message ?? err);
                console.warn(`plug-in source ${fx}:`, err);
              }
              if (failed) {
                ctx.fillStyle = '#161b22';
                ctx.fillRect(0, 0, w, h);
                ctx.fillStyle = '#f85149';
                ctx.font = `${Math.max(12, Math.round(h / 24))}px sans-serif`;
                ctx.fillText(`${def.name}: ${failed}`.slice(0, 120), 12, Math.max(24, h / 2));
              }
            };
            registerGenerator({ id: fx, name: def.name, group: 'Plug-ins', params: def.params ?? [], canvas });
            added('sources', def.id, () => GENERATOR[fx] && unregisterGenerator(fx));
            return;
          }
          const code = def.isf ?? (def.file ? await api.fetchText(def.file) : '');
          await host.shader(e, def.file ?? '', code, def.id, def.name, 'source');
        },
      },
      nodes: {
        define(def) {
          check('Operator', def.type);
          const type = `${id}.${def.type}`;
          if (OPS[type]) throw new Error(`operator ${type} is defined twice`);
          if (!['TOP', 'CHOP', 'SOP', 'POP', 'DAT', 'MAT', 'COMP'].includes(def.family)) throw new Error(`operator ${def.type}: family must be TOP, CHOP, SOP, POP, DAT, MAT or COMP`);
          if (!e.alive) return;
          OPS[type] = { ...def, type, group: def.group ?? 'Plug-ins', params: def.params ?? [], inputs: def.inputs ?? [0, 0], help: def.help ?? '' } as OpDef;
          added('nodes', def.type, () => void delete OPS[type]);
        },
      },
      actions: {
        register(def) {
          check('Action', def.type);
          if (!e.alive) return;
          host.actions.set(key(def.type), { plugin: id, def });
          added('actions', def.type, () => host.actions.delete(key(def.type)));
        },
      },
      services: {
        register(def) {
          check('Service', def.id);
          if (!e.alive) return;
          const k = key(def.id);
          host.services.set(k, { plugin: id, def, running: false });
          added('services', def.id, () => {
            host.stopService(k);
            host.services.delete(k);
          });
        },
      },
      studio: studio && {
        ...studio,
        addWorkspace(def) {
          check('Workspace', def.id);
          if (!e.alive) return;
          host.workspaces.set(key(def.id), { plugin: id, def, api });
          added('workspaces', def.id, () => host.workspaces.delete(key(def.id)));
        },
        addCommand(def) {
          check('Command', def.id);
          if (!e.alive) return;
          host.commands.set(key(def.id), { plugin: id, def, api });
          added('commands', def.id, () => host.commands.delete(key(def.id)));
        },
      },
    };
    return api;
  }

  // ------------------------------------------------------------ using what plug-ins add

  /** A layer type (`<plugin>/<type>`), once its plug-in has loaded. */
  async layer(key: string): Promise<{ def: PluginLayerDef; base: string } | null> {
    await this.entries.get(key.split('/')[0])?.ready;
    return this.layers.get(key) ?? null;
  }

  private recent: string[] = [];

  /** A plug-in action the core sent to every page: it runs once, on the exhibit's main page. */
  command(m: { plugin: string; params?: Record<string, any>; event?: string; value?: unknown; screen?: string; at?: number }) {
    if (!this.ctx.primary()) return;
    const k = `${m.at}|${m.plugin}|${JSON.stringify(m.params ?? {})}`;
    if (this.recent.includes(k)) return;
    this.recent.push(k);
    if (this.recent.length > 50) this.recent.shift();
    void this.runAction(m.plugin, m.params ?? {}, m);
  }

  /** Runs a plug-in action (on the main page; the core sends them there). */
  async runAction(key: string, params: Record<string, any>, from: { event?: string; value?: unknown; screen?: string } = {}) {
    await this.entries.get(key.split('/')[0])?.ready;
    const a = this.actions.get(key);
    if (!a) {
      console.warn(`plug-in action ${key} is not loaded`);
      return;
    }
    const ctx = this.ctx;
    const m = this.entries.get(a.plugin)?.manifest;
    try {
      await a.def.run({ ...(a.def.defaults ?? {}), ...params }, {
        event: from.event ?? '', value: from.value ?? null, screen: from.screen ?? '', vars: ctx.vars(),
        set: (n, v) => { guard(m, 'variables', 'set'); ctx.set(n, v); }, emit: (n, v) => ctx.emit(n, v ?? null), act: (x) => { guard(m, 'actions', 'act'); ctx.act(x); },
      });
    } catch (err: any) {
      console.warn(`plug-in action ${key}:`, err);
      ctx.report?.(`Plug-in action ${a.def.label}: ${err?.message ?? err}`);
    }
  }

  /**
   * A new run of the exhibit (Studio's Try it, again): services start afresh at once, even when the
   * last run stopped less than a tick ago (their variables went with the old run).
   */
  restartServices() {
    for (const k of this.services.keys()) this.stopService(k);
    this.tickServices();
  }

  /** Starts or stops services now (the page became, or stopped being, the exhibit's main page). */
  syncServices() {
    this.tickServices();
  }

  private tickServices() {
    const on = this.ctx.primary();
    for (const [k, s] of this.services) {
      if (on && !s.running) {
        s.running = true;
        const ctx = this.ctx;
        const entry = this.entries.get(s.plugin);
        Promise.resolve()
          .then(() => s.def.start({
            vars: () => ctx.vars(), set: (n, v) => { guard(entry?.manifest, 'variables', 'set'); ctx.set(n, v); }, emit: (n, v) => ctx.emit(n, v ?? null), act: (a) => { guard(entry?.manifest, 'actions', 'act'); ctx.act(a); },
            on: (fn) => ctx.onEvent(fn), log: (...a) => console.info(`[${s.plugin}]`, ...a),
            url: (p) => new URL((entry?.base ?? `/plugins/${s.plugin}@0/`) + p.replace(/^\.?\//, ''), location.href).href,
          }))
          .then((stop) => {
            if (!this.services.get(k)?.running) stop?.();
            else s.stop = stop ?? null;
          })
          .catch((err) => {
            console.warn(`plug-in service ${k}:`, err);
            ctx.report?.(`Plug-in service ${s.def.label}: ${err?.message ?? err}`);
          });
      } else if (!on && s.running) this.stopService(k);
    }
  }

  private stopService(k: string) {
    const s = this.services.get(k);
    if (!s?.running) return;
    s.running = false;
    try {
      s.stop?.();
    } catch (err) {
      console.warn(`plug-in service ${k} stop:`, err);
    }
    s.stop = null;
  }
}

/** Whether a plug-in asked for a permission (one that lists none may use everything). */
export function permitted(m: PluginManifest | undefined, p: PluginPermission): boolean {
  return !m?.permissions || m.permissions.includes(p);
}

function guard(m: PluginManifest | undefined, p: PluginPermission, what: string) {
  if (!permitted(m, p)) throw new Error(`${what} needs the “${p}” permission: add it to "permissions" in plugin.json`);
}

function sameMap(a: Map<string, PluginManifest>, b: Map<string, PluginManifest>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (JSON.stringify(v) !== JSON.stringify(b.get(k))) return false;
  return true;
}

/** The page's plug-ins. */
export const pluginHost = new PluginHost();
