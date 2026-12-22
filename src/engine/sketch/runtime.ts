// Creative-coding sketches (p5.js 1.x). Code is written as for the p5.js editor, in "global mode" (setup(),
// draw(), mousePressed() …), and runs here as a p5 instance inside a function scope, so several sketches run
// side by side in one page (scene layers, mixer clips, the editor's preview). The host decides where input
// comes from: p5's own window listeners are removed and the host forwards pointer and key events.

import type { Sketch } from '../../shared/model';

export interface SketchLog {
  kind: 'log' | 'info' | 'warn' | 'error';
  text: string;
  file?: string;
  line?: number;
  at: number;
}

export interface SketchHost {
  /** An exhibit picture, sound, font, video … by name or file name: a URL the page can load (or null). */
  asset(name: string): string | null;
  vars(): Record<string, unknown>;
  set?(name: string, value: unknown): void;
  emit?(name: string, value: unknown): void;
  log(entry: SketchLog): void;
}

/** Functions a sketch may define that p5 calls. */
export const HANDLERS = [
  'preload', 'setup', 'draw', 'mousePressed', 'mouseReleased', 'mouseClicked', 'doubleClicked', 'mouseMoved', 'mouseDragged', 'mouseWheel',
  'keyPressed', 'keyReleased', 'keyTyped', 'touchStarted', 'touchMoved', 'touchEnded', 'windowResized', 'deviceMoved', 'deviceTurned', 'deviceShaken',
] as const;

/** p5 functions that load files by name: names of the sketch's own files and of exhibit media are turned into URLs. */
const LOADERS: Record<string, number[]> = {
  loadImage: [0], loadJSON: [0], loadStrings: [0], loadTable: [0], loadXML: [0], loadBytes: [0], loadFont: [0], loadShader: [0, 1], loadModel: [0],
  loadSound: [0], createImg: [0], createVideo: [0], createAudio: [0], httpGet: [0], loadFile: [0],
};

/** The JavaScript files of a sketch in the order they run (sketch.js last, as in the editor's index.html). */
export function scriptFiles(s: Sketch): { name: string; text: string }[] {
  const js = s.files.filter((f) => /\.m?js$/i.test(f.name));
  const main = js.filter((f) => f.name === 'sketch.js');
  return [...js.filter((f) => f.name !== 'sketch.js'), ...main];
}

export interface Compiled {
  /** The program, or null when a file does not parse. */
  run: ((p: unknown, exhibit: unknown, console: unknown) => Record<string, ((...a: unknown[]) => unknown) | undefined>) | null;
  /** Where each file starts in the program body (1-based lines). */
  map: { file: string; start: number; lines: number }[];
  error?: SketchLog;
  url: string;
}

let seq = 0;
let bodyOffset: number | null = null;

/** How many lines a `new Function` adds before its body (it differs between engines). */
function functionLineOffset(): number {
  if (bodyOffset !== null) return bodyOffset;
  try {
    new Function('a', 'throw new Error("probe")\n//# sourceURL=oex-sketch-probe.js')();
  } catch (e) {
    const m = /oex-sketch-probe\.js:(\d+)/.exec(String((e as Error).stack ?? ''));
    bodyOffset = m ? Number(m[1]) - 1 : 2;
  }
  return bodyOffset ?? 2;
}

/** A file and line of the sketch for a line of the program body. */
export function sourceLine(c: Pick<Compiled, 'map'>, bodyLine: number): { file: string; line: number } | null {
  for (const m of c.map) if (bodyLine >= m.start && bodyLine < m.start + m.lines) return { file: m.file, line: bodyLine - m.start + 1 };
  return null;
}

/** Checks a sketch file's syntax (acorn): the error's line and message, or null. */
export async function syntaxError(name: string, text: string): Promise<SketchLog | null> {
  const acorn = await import('acorn');
  try {
    acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowHashBang: true });
    return null;
  } catch (e: any) {
    const line = e?.loc?.line ?? 1;
    return { kind: 'error', text: `SyntaxError: ${String(e?.message ?? e).replace(/\s*\(\d+:\d+\)$/, '')}`, file: name, line, at: Date.now() };
  }
}

/** Compiles a sketch into one function: every file in one scope, inside `with (p)` so p5's functions and values
 * (createCanvas, mouseX, width …) work as in global mode. */
export async function compileSketch(s: Sketch): Promise<Compiled> {
  const files = scriptFiles(s);
  const url = `sketch-${++seq}.js`;
  for (const f of files) {
    const err = await syntaxError(f.name, f.text);
    if (err) return { run: null, map: [], error: err, url };
  }
  const map: Compiled['map'] = [];
  let line = 2;
  let body = 'with (p) {\n';
  for (const f of files) {
    const n = f.text.split('\n').length;
    map.push({ file: f.name, start: line, lines: n });
    body += f.text + '\n';
    line += n;
  }
  body += `;return { ${HANDLERS.map((h) => `${h}: typeof ${h} === 'function' ? ${h} : undefined`).join(', ')} };\n}\n//# sourceURL=${url}`;
  try {
    const fn = new Function('p', 'exhibit', 'console', body) as Compiled['run'];
    return { run: fn, map, url };
  } catch (e) {
    return { run: null, map, url, error: { kind: 'error', text: String((e as Error)?.message ?? e), at: Date.now() } };
  }
}

/** Where in the sketch an error happened (from its stack). */
export function errorLocation(c: Pick<Compiled, 'map' | 'url'>, e: unknown): { file: string; line: number } | null {
  const stack = String((e as Error)?.stack ?? '');
  const re = new RegExp(`${c.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\d+)`, 'g');
  const m = re.exec(stack);
  if (!m) return null;
  return sourceLine(c, Number(m[1]) - functionLineOffset());
}

function show(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'function') return `function ${(v as any).name || ''}()`;
  if (typeof v === 'object') {
    const ts = (v as any).toString;
    if (ts && ts !== Object.prototype.toString && ts !== Array.prototype.toString) {
      try {
        return String(v);
      } catch {
        /* fall through */
      }
    }
    try {
      return JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? String(x) : x));
    } catch {
      return String(v);
    }
  }
  return String(v);
}

/** A running sketch. */
export class SketchRun {
  p: any = null;
  crashed = false;
  stopped = false;
  private watch = new Map<string, { last: unknown; fns: ((v: unknown) => void)[] }>();
  private blobs: string[] = [];
  readonly container: HTMLDivElement;

  constructor(readonly sketch: Sketch, readonly compiled: Compiled, readonly host: SketchHost, P5: any, opts: { container?: HTMLElement } = {}) {
    this.container = (opts.container as HTMLDivElement) ?? document.createElement('div');
    const c = compiled;
    if (!c.run) return;
    const log = (kind: SketchLog['kind'], args: unknown[]) => host.log({ kind, text: args.map(show).join(' '), at: Date.now() });
    const fakeConsole = {
      log: (...a: unknown[]) => log('log', a), info: (...a: unknown[]) => log('info', a), debug: (...a: unknown[]) => log('log', a),
      warn: (...a: unknown[]) => log('warn', a), error: (...a: unknown[]) => log('error', a), table: (...a: unknown[]) => log('log', a),
      clear: () => {}, time: () => {}, timeEnd: () => {}, assert: (ok: unknown, ...a: unknown[]) => { if (!ok) log('error', ['Assertion failed:', ...a]); },
    };
    const exhibit = {
      get: (name: string) => host.vars()[name],
      set: (name: string, value: unknown) => host.set?.(name, value),
      emit: (name: string, value?: unknown) => host.emit?.(name, value),
      on: (name: string, fn: (v: unknown) => void) => {
        let w = this.watch.get(name);
        if (!w) this.watch.set(name, (w = { last: host.vars()[name], fns: [] }));
        w.fns.push(fn);
      },
      asset: (name: string) => this.resolve(name),
      get vars() {
        return host.vars();
      },
    };
    const fail = (where: string, e: unknown) => {
      if (this.crashed) return;
      this.crashed = true;
      const at = errorLocation(c, e);
      host.log({ kind: 'error', text: `${(e as Error)?.name ?? 'Error'}: ${(e as Error)?.message ?? e}${at ? '' : ` (in ${where})`}`, file: at?.file, line: at?.line, at: Date.now() });
      try {
        this.p?.noLoop();
      } catch {
        /* already gone */
      }
    };
    P5.disableFriendlyErrors = true;
    const self = this;
    const sketchFn = (p: any) => {
      self.p = p;
      p.print = (...a: unknown[]) => log('log', a);
      // Loaders find the sketch's own files and the exhibit's media by name.
      for (const [name, args] of Object.entries(LOADERS)) {
        const orig = p[name];
        if (typeof orig !== 'function') continue;
        p[name] = function (this: unknown, ...a: unknown[]) {
          for (const i of args) if (typeof a[i] === 'string') a[i] = self.resolve(a[i] as string) ?? a[i];
          return orig.apply(p, a);
        };
      }
      let handlers: Record<string, ((...a: unknown[]) => unknown) | undefined> = {};
      try {
        handlers = c.run!(p, exhibit, fakeConsole);
      } catch (e) {
        fail('the sketch', e);
        return;
      }
      for (const h of HANDLERS) {
        const fn = handlers[h];
        if (!fn) continue;
        p[h] = function (...a: unknown[]) {
          if (self.crashed) return;
          try {
            return fn.apply(p, a);
          } catch (e) {
            fail(h, e);
          }
        };
      }
    };
    try {
      this.p = new P5(sketchFn, this.container);
    } catch (e) {
      fail('starting', e);
      return;
    }
    // Input comes from the host, not from the whole window.
    const ev = this.p?._events ?? {};
    for (const [name, fn] of Object.entries(ev)) {
      if (typeof fn === 'function') window.removeEventListener(name, fn as EventListener, { passive: false } as AddEventListenerOptions & EventListenerOptions);
    }
  }

  /** The sketch's canvas (after setup). */
  get canvas(): HTMLCanvasElement | null {
    const r = this.p?._renderer;
    return (r?.elt as HTMLCanvasElement | undefined) ?? (this.p?.canvas as HTMLCanvasElement | undefined) ?? null;
  }

  /** Width and height in sketch pixels (p5's width and height). */
  get size(): [number, number] {
    return [Number(this.p?.width) || 100, Number(this.p?.height) || 100];
  }

  /** A sketch file (Blob URL) or an exhibit asset by name. */
  resolve(name: string): string | null {
    if (/^(https?:|data:|blob:)/i.test(name)) return name;
    const bare = name.replace(/^\.?\//, '');
    const own = this.sketch.files.find((f) => f.name === bare);
    if (own) {
      const type = /\.json$/i.test(bare) ? 'application/json' : /\.(csv|tsv|txt)$/i.test(bare) ? 'text/plain' : 'text/plain';
      const url = URL.createObjectURL(new Blob([own.text], { type }));
      this.blobs.push(url);
      return url;
    }
    return this.host.asset(bare);
  }

  /** Calls `exhibit.on` listeners for variables that changed (the host calls this every frame). */
  poll() {
    if (!this.watch.size) return;
    const vars = this.host.vars();
    for (const [name, w] of this.watch) {
      const v = vars[name];
      if (v === w.last) continue;
      w.last = v;
      for (const fn of w.fns) {
        try {
          fn(v);
        } catch (e) {
          this.host.log({ kind: 'error', text: `${(e as Error)?.message ?? e} (in exhibit.on('${name}'))`, ...(errorLocation(this.compiled, e) ?? {}), at: Date.now() });
        }
      }
    }
  }

  /** Fingers (and the mouse) down now, by pointer id: the sketch's `touches`. */
  private fingers = new Map<number, { x: number; y: number; id: number }>();

  /** A pointer event at (x, y) in sketch pixels (`id` tells fingers apart: several make `touches`). */
  pointer(type: 'down' | 'move' | 'up' | 'dblclick', x: number, y: number, button = 0, id = 0) {
    const p = this.p;
    if (!p || this.crashed) return;
    if (type === 'down' || (type === 'move' && this.fingers.has(id))) this.fingers.set(id, { x, y, id });
    else if (type === 'up') this.fingers.delete(id);
    try {
      p.touches = [...this.fingers.values()].map((f) => ({ ...f }));
    } catch {
      /* not a p5 we know */
    }
    let cx = x, cy = y;
    const c = this.canvas;
    if (c?.isConnected) {
      // A canvas on the page: p5 measures from where it is shown.
      const r = c.getBoundingClientRect();
      cx = r.left + (x * r.width) / (p.width || 1);
      cy = r.top + (y * r.height) / (p.height || 1);
    }
    const e = { clientX: cx, clientY: cy, pageX: cx, pageY: cy, button, buttons: type === 'up' ? 0 : 1, which: button + 1, preventDefault() {}, stopPropagation() {}, target: c };
    try {
      if (type === 'down') p._onmousedown(e);
      else if (type === 'move') p._onmousemove(e);
      else if (type === 'up') {
        p._onmouseup(e);
        p._onclick(e);
      } else p._ondblclick(e);
    } catch {
      /* a handler's error is logged by its wrapper */
    }
  }

  wheel(deltaY: number) {
    try {
      this.p?._onwheel({ deltaY, deltaX: 0, deltaMode: 0, preventDefault() {}, stopPropagation() {} });
    } catch {
      /* logged */
    }
  }

  key(type: 'down' | 'up', e: KeyboardEvent) {
    const p = this.p;
    if (!p || this.crashed) return;
    try {
      if (type === 'down') {
        p._onkeydown(e);
        if (e.key.length === 1) p._onkeypress(e);
      } else p._onkeyup(e);
    } catch {
      /* logged */
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    try {
      this.p?.remove();
    } catch {
      /* gone */
    }
    for (const u of this.blobs) URL.revokeObjectURL(u);
    this.blobs = [];
  }
}

let p5Module: Promise<any> | null = null;

/** p5.js, loaded on first use. */
export function loadP5(): Promise<any> {
  if (!p5Module) p5Module = import('p5').then((m: any) => m.default ?? m);
  return p5Module;
}

/** Compiles and starts a sketch. */
export async function startSketch(s: Sketch, host: SketchHost, opts: { container?: HTMLElement } = {}): Promise<SketchRun> {
  const [P5, compiled] = await Promise.all([loadP5(), compileSketch(s)]);
  if (compiled.error) host.log(compiled.error);
  return new SketchRun(s, compiled, host, P5, opts);
}

/** What changes when the code changes (a running sketch starts over). */
export function sketchSignature(s: Sketch): string {
  return JSON.stringify(s.files);
}
