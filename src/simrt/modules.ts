// A pack's JavaScript files run as modules in the sandbox: each file's imports are rewritten to point at the
// other files of the pack (as blob: URLs) or at the runtime's own modules ('simulatorium/…', and 'three',
// 'three/addons/…', 'astronomy-engine' when the pack names them under "uses"). Nothing else can be imported.

import { init, parse } from 'es-module-lexer/js';

export interface ModuleEnv {
  files: Map<string, Uint8Array>;
  uses: string[];
  /** The namespace of a built-in module, or null when the runtime has none by that name. */
  builtin(spec: string): Promise<Record<string, unknown> | null>;
}

const RESERVED = new Set('break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await'.split(' '));

/** 'a/./b/../c.js' → 'a/c.js'; no leading slash. */
export function normPath(p: string): string {
  const out: string[] = [];
  for (const part of p.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');

export class Modules {
  private urls = new Map<string, string>();
  private building = new Map<string, Promise<string>>();
  private shims = new Map<string, Promise<string>>();
  private decoder = new TextDecoder();
  constructor(private env: ModuleEnv) {
    (globalThis as any).__simrtModules ??= {};
  }

  /** The blob: URL of a pack's module, its imports rewritten (built on first use). */
  module(path: string, stack: string[] = []): Promise<string> {
    const p = normPath(path);
    const done = this.urls.get(p);
    if (done) return Promise.resolve(done);
    if (stack.includes(p)) return Promise.reject(new Error(`The pack's modules import each other in a circle: ${[...stack, p].join(' → ')}`));
    let b = this.building.get(p);
    if (!b) {
      b = this.build(p, [...stack, p]);
      this.building.set(p, b);
    }
    return b;
  }

  /** The URL of an already built module, if any (for sim.asset of a script). */
  builtUrl(path: string): string | undefined {
    return this.urls.get(normPath(path));
  }

  private async build(path: string, stack: string[]): Promise<string> {
    const bytes = this.env.files.get(path);
    if (!bytes) throw new Error(`The pack has no file ${path}`);
    const source = this.decoder.decode(bytes);
    await init();
    let imports: readonly any[];
    try {
      [imports] = parse(source, path);
    } catch (e: any) {
      throw new Error(`${path}: ${e?.message ?? e}`);
    }
    const edits: { s: number; e: number; text: string }[] = [];
    for (const imp of imports) {
      if (imp.type === 'import-meta' || imp.typeOnly) continue;
      const spec: string | null | undefined = imp.specifier;
      if (spec === undefined || spec === null || imp.glob) continue; // import(expression): left alone
      const url = await this.resolve(spec, path, stack);
      // A static specifier is given without its quotes, a dynamic one with them.
      if (imp.type === 'dynamic') edits.push({ s: imp.start, e: imp.end, text: JSON.stringify(url) });
      else edits.push({ s: imp.start, e: imp.end, text: url });
    }
    let out = source;
    for (const ed of edits.sort((a, b) => b.s - a.s)) out = out.slice(0, ed.s) + ed.text + out.slice(ed.e);
    const url = URL.createObjectURL(new Blob([out + `\n//# sourceURL=pack:///${path}`], { type: 'text/javascript' }));
    this.urls.set(path, url);
    return url;
  }

  private async resolve(spec: string, from: string, stack: string[]): Promise<string> {
    if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
      const target = normPath(spec.startsWith('/') ? spec : dirOf(from) + spec);
      if (!this.env.files.has(target)) throw new Error(`${from}: cannot import "${spec}": the pack has no file ${target}`);
      if (!/\.(m?js)$/i.test(target)) throw new Error(`${from}: cannot import "${spec}" as a module (read data with sim.json(), sim.text() or sim.bytes())`);
      return this.module(target, stack);
    }
    if (/^(three|three\/.+)$/.test(spec) && !this.env.uses.includes('three')) throw new Error(`${from}: "${spec}" needs "uses": ["three"] in simulation.json`);
    if (spec === 'astronomy-engine' && !this.env.uses.includes('astronomy-engine')) throw new Error(`${from}: "${spec}" needs "uses": ["astronomy-engine"] in simulation.json`);
    if (/^simulatorium\/[\w-]+\.js$/.test(spec) || /^three(\/.+)?$/.test(spec) || spec === 'astronomy-engine') return this.shim(spec, from);
    throw new Error(`${from}: cannot import "${spec}": a pack may import its own files, 'simulatorium/…' and the libraries named under "uses"`);
  }

  private shim(spec: string, from: string): Promise<string> {
    let s = this.shims.get(spec);
    if (!s) {
      s = (async () => {
        const ns = await this.env.builtin(spec);
        if (!ns) throw new Error(`${from}: "${spec}" is not part of this runtime${spec === 'simulatorium/thermo.js' ? ' (simulations that need it run in the Simulatorium app itself)' : ''}`);
        const key = `m${this.shims.size}_${spec.replace(/\W/g, '_')}`;
        (globalThis as any).__simrtModules[key] = ns;
        const names = Object.keys(ns).filter((n) => n !== 'default' && /^[A-Za-z_$][\w$]*$/.test(n) && !RESERVED.has(n));
        let code = `const m = globalThis.__simrtModules[${JSON.stringify(key)}];\n`;
        if ('default' in ns) code += 'export default m.default;\n';
        if (names.length) code += `export const { ${names.join(', ')} } = m;\n`;
        return URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      })();
      this.shims.set(spec, s);
    }
    return s;
  }
}
