// ActionScript 3 → JavaScript. A movie's classes (.as files) and its frame scripts compile together
// into one JavaScript function that defines the classes on top of the flash.* runtime and returns,
// for each timeline, what its frame scripts declare and run. Names are resolved at compile time
// like Flash's compiler does (locals, class members, timeline variables and instance names,
// imported and built-in definitions), so a misspelt name is an error with its file and line.
// Typed variables keep ActionScript's defaults and conversions (int, uint, Number, Boolean, String).

import type { ClassDecl, Expr, Func, InterfaceDecl, Loc, PackageDef, Program, Stmt, TypeRef, VarDecl } from './ast';
import { SyntaxErr } from './lexer';
import { parse } from './parser';

// ---------------------------------------------------------------- inputs and outputs

export interface SourceFile {
  /** Path as shown in errors: game/Enemy.as */
  file: string;
  source: string;
}

export interface FrameSource {
  layer: string;
  layerName: string;
  /** 0-based frame. */
  frame: number;
  source: string;
}

export interface TimelineSource {
  /** 'main' or the library symbol id. */
  id: string;
  /** Shown in errors: "Main timeline" or the symbol name. */
  name: string;
  /** Class of its instances (document class or linkage), if it is a class of the movie. */
  cls?: string;
  frames: FrameSource[];
  /** Button scripts (run on click; `this` is this timeline): element id → code. */
  buttons: { id: string; source: string; label: string }[];
  /** Instance names placed on this timeline, with their kind (MovieClip, SimpleButton, TextField …). */
  instances: { name: string; type: string }[];
}

export interface CompileInput {
  files: SourceFile[];
  timelines: TimelineSource[];
}

export interface CompileError {
  file: string;
  line: number;
  col: number;
  code: number;
  message: string;
  /** Frame scripts: which timeline, layer and frame (names, and ids to go there). */
  timeline?: string;
  layer?: string;
  frame?: number;
  timelineId?: string;
  layerId?: string;
  warning?: boolean;
}

export interface Compiled {
  errors: CompileError[];
  /** JavaScript body of `function ($$rt) { … }`; empty when there are errors. */
  code: string;
  /** Per line of `code` (1-based): where it came from. */
  lines: ({ file: string; line: number; timeline?: string; layer?: string; frame?: number } | null)[];
  /** Full names of the classes defined. */
  classes: string[];
}

/** What the compiler knows of the runtime (flash.* and the top level). */
export interface Catalog {
  /** Full name → class or function: flash.display.Sprite, flash.utils.getTimer, fl.transitions.Tween … */
  defs: Map<string, unknown>;
  /** Top-level names: trace, Math, int, Array, Error … */
  globals: Map<string, unknown>;
}

// ---------------------------------------------------------------- definitions

interface MemberInfo {
  name: string;
  kind: 'field' | 'method' | 'accessor';
  type: string | null;
  isStatic: boolean;
  owner: ClassInfo;
  readOnly?: boolean;
}

interface ClassInfo {
  full: string;
  short: string;
  pkg: string;
  /** JavaScript expression for the class. */
  js: string;
  decl?: ClassDecl;
  iface?: InterfaceDecl;
  runtime?: any;
  isInterface: boolean;
  dynamic: boolean;
  baseName: string | null;
  base?: ClassInfo | null;
  own?: Map<string, MemberInfo>;
  statics?: Map<string, MemberInfo>;
  file: string;
  imports: string[];
}

interface DefRef {
  kind: 'class' | 'pkgfunc' | 'pkgvar' | 'global';
  full: string;
  js: string;
  cls?: ClassInfo;
  type?: string | null;
}

const NUMERIC = new Set(['int', 'uint', 'Number']);
const PRIMS = new Set(['int', 'uint', 'Number', 'Boolean', 'String']);

/** JavaScript words that ActionScript allows as names. */
const JS_ONLY_RESERVED = new Set(['let', 'yield', 'await', 'enum', 'eval', 'arguments', 'static', 'implements', 'interface', 'package', 'private', 'protected', 'public']);

const ARRAY_CONSTS: Record<string, number> = { CASEINSENSITIVE: 1, DESCENDING: 2, UNIQUESORT: 4, RETURNINDEXEDARRAY: 8, NUMERIC: 16 };

function typeName(t: TypeRef | null): string | null {
  if (!t) return null;
  if (t.name === '*') return null;
  return t.arg ? `Vector` : t.name;
}

function shortOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? name : name.slice(i + 1);
}

function pkgOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(0, i);
}

/** Value a variable of this type starts with. */
function defaultFor(type: string | null): string {
  switch (type) {
    case 'int':
    case 'uint':
      return '0';
    case 'Number':
      return 'NaN';
    case 'Boolean':
      return 'false';
    case null:
    case '*':
      return 'undefined';
    default:
      return 'null';
  }
}

/** The expression converted to a type (only simple types convert). */
function coerce(type: string | null, js: string): string {
  switch (type) {
    case 'int':
      return `(${js}) | 0`;
    case 'uint':
      return `(${js}) >>> 0`;
    case 'Number':
      return `+(${js})`;
    case 'Boolean':
      return `!!(${js})`;
    case 'String':
      return `$$str(${js})`;
    default:
      return js;
  }
}

/** Every var of a body, in nested blocks and loops too (not inside nested functions). */
function varDecls(body: Stmt[]): VarDecl[] {
  const out: VarDecl[] = [];
  const walk = (list: Stmt[]) => {
    for (const s of list) {
      switch (s.k) {
        case 'var': out.push(...s.decls); break;
        case 'block': walk(s.body); break;
        case 'if': walk([s.yes]); if (s.no) walk([s.no]); break;
        case 'for': if (s.init) walk([s.init]); walk([s.body]); break;
        case 'forin': if (s.left.decl) out.push(s.left.decl); walk([s.body]); break;
        case 'while': case 'do': walk([s.body]); break;
        case 'switch': for (const c of s.cases) walk(c.body); break;
        case 'try': walk(s.block); for (const h of s.handlers) walk(h.body); if (s.finalizer) walk(s.finalizer); break;
        case 'label': walk([s.body]); break;
        case 'with': walk([s.body]); break;
      }
    }
  };
  walk(body);
  return out;
}

class Fail extends Error {
  constructor(public err: CompileError) {
    super(err.message);
  }
}

// ---------------------------------------------------------------- scopes

interface LocalVar {
  name: string;
  js: string;
  type: string | null;
  kind: 'var' | 'param' | 'func' | 'catch' | 'rest';
}

class Scope {
  vars = new Map<string, LocalVar>();
  constructor(public parent: Scope | null, public fn: FnCtx) {}
  find(name: string): LocalVar | null {
    for (let s: Scope | null = this; s; s = s.parent) {
      const v = s.vars.get(name);
      if (v) return v;
    }
    return null;
  }
}

interface FnCtx {
  /** The instance inside this function (this, or $$this captured from the method around a closure). */
  self: string;
  /** What `this` means here. */
  thisExpr: string;
  /** Return type (coerced on return). */
  ret: string | null;
  /** A function inside a method or frame function: `this` is not the instance there. */
  nested: boolean;
  /** Instance methods, constructors, timeline functions and frame code have an instance. */
  hasInstance: boolean;
  isStatic: boolean;
  isCtor: boolean;
  /** Names declared with var anywhere in the body (hoisted with their defaults). */
  hoisted: LocalVar[];
}

/** Where code is compiled: a class, a timeline, or the package level. */
interface CodeCtx {
  cls: ClassInfo | null;
  timeline: TimelineInfo | null;
  file: string;
  pkg: string;
  imports: string[];
  /** Frame scripts: where (for errors). */
  where?: { timeline: string; layer: string; frame: number; timelineId?: string; layerId?: string };
}

interface TimelineInfo {
  src: TimelineSource;
  /** Class of its instances (user class or MovieClip). */
  cls: ClassInfo;
  /** Variables and functions its frame scripts declare. */
  decls: Map<string, { type: string | null; kind: 'var' | 'func' }>;
  instances: Map<string, string>;
  imports: string[];
}

// ---------------------------------------------------------------- output

class Out {
  lines: string[] = [];
  map: Compiled['lines'] = [];
  private indent = 0;
  constructor(private where: () => { file: string; timeline?: string; layer?: string; frame?: number }) {}
  line(text: string, line: number | null) {
    // Inline function expressions bring their own lines, each marked with where it came from.
    const parts = text.split('\n');
    for (const part of parts) {
      const m = /^\/\*@(\d+)\*\/(.*)$/.exec(part);
      const at = m ? Number(m[1]) : line;
      this.lines.push('  '.repeat(this.indent) + (m ? m[2] : part));
      this.map.push(at === null ? null : { ...this.where(), line: at });
    }
  }
  in() {
    this.indent++;
  }
  out() {
    this.indent = Math.max(0, this.indent - 1);
  }
}

// ---------------------------------------------------------------- the compiler

export class Compiler {
  errors: CompileError[] = [];
  private classes = new Map<string, ClassInfo>();
  private byShort = new Map<string, ClassInfo[]>();
  private pkgDefs = new Map<string, PackageDef>();
  private runtimeByShort = new Map<string, string[]>();
  private out!: Out;
  private ctx!: CodeCtx;
  private scope!: Scope;
  private tmp = 0;
  private uid = 0;
  private whereNow: { file: string; timeline?: string; layer?: string; frame?: number } = { file: '' };
  private timelineInfos: TimelineInfo[] = [];

  constructor(private catalog: Catalog) {
    for (const full of catalog.defs.keys()) {
      const s = shortOf(full);
      const l = this.runtimeByShort.get(s) ?? [];
      l.push(full);
      this.runtimeByShort.set(s, l);
    }
  }

  // ------------------------------------------------------------ errors

  private error(loc: Loc, message: string, code = 1120, warning = false): CompileError {
    const w = this.ctx?.where;
    const e: CompileError = { file: this.ctx?.file ?? '', line: loc.line, col: loc.col, code, message, warning, ...(w ? { timeline: w.timeline, layer: w.layer, frame: w.frame, timelineId: w.timelineId, layerId: w.layerId } : {}) };
    return e;
  }

  private fail(loc: Loc, message: string, code = 1120): never {
    throw new Fail(this.error(loc, message, code));
  }

  private warn(loc: Loc, message: string, code: number) {
    this.errors.push(this.error(loc, message, code, true));
  }

  // ------------------------------------------------------------ entry

  compile(input: CompileInput): Compiled {
    const programs: { file: string; prog: Program }[] = [];
    for (const f of input.files) {
      try {
        programs.push({ file: f.file, prog: parse(f.source, f.file) });
      } catch (e) {
        this.errors.push(this.syntaxError(e, { file: f.file }));
      }
    }
    // Definitions of the .as files.
    for (const { file, prog } of programs) {
      for (const d of prog.defs) {
        const full = d.pkg ? `${d.pkg}.${d.name}` : d.name;
        if (d.kind === 'class' || d.kind === 'interface') {
          if (this.classes.has(full)) {
            this.errors.push({ file, line: d.loc.line, col: d.loc.col, code: 1151, message: `The class ${full} is defined twice.` });
            continue;
          }
          const expected = full.replace(/\./g, '/') + '.as';
          if (d.kind === 'class' && d.attrs.includes('public') && !file.startsWith('(') && !file.endsWith(expected) && file !== `${d.name}.as`) {
            this.errors.push({ file, line: d.loc.line, col: d.loc.col, code: 5008, message: `The public class ${full} should be in a file named ${expected}.`, warning: true });
          }
          const info: ClassInfo = {
            full, short: d.name, pkg: d.pkg, js: `$$c_${full.replace(/[^\w]/g, '_')}`,
            decl: d.kind === 'class' ? d : undefined, iface: d.kind === 'interface' ? d : undefined,
            isInterface: d.kind === 'interface', dynamic: d.kind === 'class' && d.attrs.includes('dynamic'),
            baseName: d.kind === 'class' ? d.ext?.name ?? null : null, file, imports: d.imports,
          };
          this.classes.set(full, info);
          const l = this.byShort.get(d.name) ?? [];
          l.push(info);
          this.byShort.set(d.name, l);
        } else this.pkgDefs.set(full, d);
      }
    }
    // Timelines: parse frame scripts.
    const frameProgs = new Map<TimelineSource, { fs: FrameSource; prog: Program }[]>();
    const buttonProgs = new Map<TimelineSource, { id: string; label: string; prog: Program }[]>();
    for (const tl of input.timelines) {
      const list: { fs: FrameSource; prog: Program }[] = [];
      for (const fs of tl.frames) {
        try {
          list.push({ fs, prog: parse(fs.source, '') });
        } catch (e) {
          this.errors.push(this.syntaxError(e, { file: '', timeline: tl.name, layer: fs.layerName, frame: fs.frame, timelineId: tl.id, layerId: fs.layer }));
        }
      }
      frameProgs.set(tl, list);
      const bl: { id: string; label: string; prog: Program }[] = [];
      for (const b of tl.buttons) {
        try {
          bl.push({ id: b.id, label: b.label, prog: parse(b.source, '') });
        } catch (e) {
          this.errors.push(this.syntaxError(e, { file: '', timeline: tl.name, layer: b.label, frame: 0, timelineId: tl.id, layerId: `button:${b.id}` }));
        }
      }
      buttonProgs.set(tl, bl);
    }

    this.out = new Out(() => this.whereNow);
    const o = this.out;
    o.line('"use strict";', null);
    o.line('const {m: $$m, is: $$is, as: $$as, cast: $$cast, str: $$str, toInt: $$toInt, toUint: $$toUint, toNumber: $$toNumber, toString: $$toString, idx: $$idx, setIdx: $$setIdx, updIdx: $$updIdx, del: $$del, inOp: $$in, keys: $$keys, values: $$values, arr: $$arr, vec: $$vec, toVector: $$toVector, xattr: $$xattr, xsetAttr: $$xsetAttr, xdesc: $$xdesc, asErr: $$asErr, initFields: $$initFields, def: $$def, iface: $$iface, regex: $$regex, typeOf: $$typeof, superGet: $$superGet} = $$rt.helpers;', null);
    o.line('const $$F = $$rt.defs, $$g = $$rt.globals;', null);
    const userClasses = [...this.classes.values()];
    if (userClasses.length) o.line(`let ${userClasses.map((c) => c.js).join(', ')};`, null);
    const pfs = [...this.pkgDefs.values()];
    for (const d of pfs) if (d.kind === 'pkgvar') o.line(`let ${this.pkgJs(d)};`, null);

    // Interfaces, then classes base first.
    for (const c of userClasses) if (c.isInterface) this.safe(() => this.emitInterface(c));
    const order = this.classOrder(userClasses.filter((c) => !c.isInterface));
    for (const c of order) this.safe(() => this.emitClass(c));
    // Package functions and variables.
    for (const d of pfs) this.safe(() => this.emitPackageDef(d));
    // Class body statements and static fields, in source order.
    for (const c of order) this.safe(() => this.emitStatics(c));

    // Timelines.
    o.line('const $$timelines = {};', null);
    for (const tl of input.timelines) this.safe(() => this.emitTimeline(tl, frameProgs.get(tl) ?? [], buttonProgs.get(tl) ?? []));

    o.line(`return { classes: {${userClasses.map((c) => `${JSON.stringify(c.full)}: ${c.js}`).join(', ')}}, timelines: $$timelines };`, null);
    const errs = this.errors.filter((e) => !e.warning);
    return {
      errors: this.errors,
      code: errs.length ? '' : o.lines.join('\n'),
      lines: errs.length ? [] : o.map,
      classes: userClasses.filter((c) => !c.isInterface).map((c) => c.full),
    };
  }

  private syntaxError(e: unknown, where: { file: string; timeline?: string; layer?: string; frame?: number; timelineId?: string; layerId?: string }): CompileError {
    if (e instanceof SyntaxErr) return { ...where, line: e.line, col: e.col, code: e.code, message: e.message };
    return { ...where, line: 1, col: 1, code: 1093, message: String((e as Error)?.message ?? e) };
  }

  private safe(fn: () => void) {
    try {
      fn();
    } catch (e) {
      if (e instanceof Fail) this.errors.push(e.err);
      else if (e instanceof SyntaxErr) this.errors.push({ file: this.ctx?.file ?? '', line: e.line, col: e.col, code: e.code, message: e.message, ...(this.ctx?.where ?? {}) });
      else throw e;
    }
  }

  // ------------------------------------------------------------ classes and lookup

  private runtimeClass(full: string): ClassInfo | null {
    const r = this.catalog.defs.get(full);
    if (typeof r !== 'function') return null;
    let info = this.classes.get(full);
    if (!info) {
      const proto = (r as any).prototype;
      if (!proto || (r as any).$$notClass) return null;
      info = { full, short: shortOf(full), pkg: pkgOf(full), js: `$$F[${JSON.stringify(full)}]`, runtime: r, isInterface: !!(r as any).$$interface, dynamic: !!(r as any).$$dynamic, baseName: null, file: '', imports: [] };
      this.classes.set(full, info);
    }
    return info;
  }

  private globalClass(name: string): ClassInfo | null {
    const r = this.catalog.globals.get(name);
    if (typeof r !== 'function' || !(r as any).prototype || (r as any).$$notClass) return null;
    let info = this.classes.get(`::${name}`);
    if (!info) {
      info = { full: name, short: name, pkg: '', js: `$$g.${name}`, runtime: r, isInterface: false, dynamic: true, baseName: null, file: '', imports: [] };
      this.classes.set(`::${name}`, info);
    }
    return info;
  }

  /** A type or definition name as seen from code in `ctx` (imports, package, then anywhere). */
  private lookupDef(name: string, ctx: CodeCtx = this.ctx): DefRef | null {
    if (name.includes('.')) {
      const c = this.classes.get(name);
      if (c && !c.runtime) return { kind: 'class', full: name, js: c.js, cls: c };
      const p = this.pkgDefs.get(name);
      if (p) return this.pkgRef(p);
      const rc = this.runtimeClass(name);
      if (rc) return { kind: 'class', full: name, js: rc.js, cls: rc };
      if (this.catalog.defs.has(name)) return { kind: 'global', full: name, js: `$$F[${JSON.stringify(name)}]` };
      return null;
    }
    const imports = [...ctx.imports, ...(ctx.timeline?.imports ?? [])];
    const user = (full: string): DefRef | null => {
      const c = this.classes.get(full);
      if (c && !c.runtime) return { kind: 'class', full, js: c.js, cls: c };
      const p = this.pkgDefs.get(full);
      return p ? this.pkgRef(p) : null;
    };
    // The same package, then explicit imports, then wildcard imports.
    const own = user(ctx.pkg ? `${ctx.pkg}.${name}` : name);
    if (own) return own;
    for (const im of imports) {
      if (im.endsWith('.*')) continue;
      if (shortOf(im) === name) {
        const d = user(im) ?? (this.catalog.defs.has(im) ? this.lookupDef(im, ctx) : null);
        if (d) return d;
      }
    }
    for (const im of imports) {
      if (!im.endsWith('.*')) continue;
      const full = `${im.slice(0, -2)}.${name}`;
      const d = user(full) ?? (this.catalog.defs.has(full) ? this.lookupDef(full, ctx) : null);
      if (d) return d;
    }
    const top = user(name);
    if (top) return top;
    // Built-in top level (Math, int, Array, trace …).
    if (this.catalog.globals.has(name)) {
      const gc = this.globalClass(name);
      if (gc) return { kind: 'class', full: name, js: gc.js, cls: gc };
      return { kind: 'global', full: name, js: `$$g.${name}` };
    }
    // Not imported: any class of the movie with that name, then flash.* (frame scripts import those by themselves).
    const cands = this.byShort.get(name)?.filter((c) => !c.runtime) ?? [];
    if (cands.length === 1) return { kind: 'class', full: cands[0].full, js: cands[0].js, cls: cands[0] };
    const rts = this.runtimeByShort.get(name) ?? [];
    const pick = rts.find((f) => f.startsWith('flash.')) ?? rts[0];
    if (pick) return this.lookupDef(pick, ctx);
    return null;
  }

  private pkgJs(d: PackageDef): string {
    return `$$p_${(d.pkg ? `${d.pkg}.${d.name}` : d.name).replace(/[^\w]/g, '_')}`;
  }

  private pkgRef(d: PackageDef): DefRef {
    const full = d.pkg ? `${d.pkg}.${d.name}` : d.name;
    return { kind: d.kind, full, js: this.pkgJs(d), type: d.kind === 'pkgvar' ? typeName(d.decl!.type) : null };
  }

  private baseOf(c: ClassInfo): ClassInfo | null {
    if (c.base !== undefined) return c.base;
    if (c.runtime) {
      const p = Object.getPrototypeOf(c.runtime);
      if (p && p !== Function.prototype && p.$$fullName) c.base = this.runtimeClass(p.$$fullName) ?? null;
      else c.base = null;
      return c.base;
    }
    if (!c.baseName) {
      c.base = null;
      return null;
    }
    const d = this.lookupDef(c.baseName, { cls: c, timeline: null, file: c.file, pkg: c.pkg, imports: c.imports });
    if (!d || d.kind !== 'class' || !d.cls) {
      c.base = null;
      const loc = c.decl?.ext?.loc ?? c.decl?.loc ?? { line: 1, col: 1 };
      this.errors.push({ file: c.file, line: loc.line, col: loc.col, code: 1017, message: `The definition of the base class ${c.baseName} was not found.` });
      return null;
    }
    if (d.cls.isInterface) {
      c.base = null;
      this.errors.push({ file: c.file, line: c.decl!.loc.line, col: c.decl!.loc.col, code: 1132, message: `${c.short} cannot extend the interface ${c.baseName} (use implements).` });
      return null;
    }
    c.base = d.cls;
    return c.base;
  }

  /** Own members of a class (declared ones, or the runtime class's own properties). */
  private members(c: ClassInfo): { own: Map<string, MemberInfo>; statics: Map<string, MemberInfo> } {
    if (c.own && c.statics) return { own: c.own, statics: c.statics };
    const own = new Map<string, MemberInfo>(), statics = new Map<string, MemberInfo>();
    if (c.decl) {
      for (const f of c.decl.fields) (f.isStatic ? statics : own).set(f.name, { name: f.name, kind: 'field', type: typeName(f.type), isStatic: f.isStatic, owner: c, readOnly: f.isConst });
      for (const m of c.decl.methods) {
        if (m.name === c.short && !m.isStatic && !m.accessor) continue;
        const map = m.isStatic ? statics : own;
        if (m.accessor) {
          const prev = map.get(m.name);
          const type = m.accessor === 'get' ? typeName(m.f.ret) : typeName(m.f.params[0]?.type ?? null);
          map.set(m.name, { name: m.name, kind: 'accessor', type: prev?.type ?? type, isStatic: m.isStatic, owner: c });
        } else map.set(m.name, { name: m.name, kind: 'method', type: typeName(m.f.ret), isStatic: m.isStatic, owner: c });
      }
    } else if (c.iface) {
      for (const m of c.iface.methods) own.set(m.name, { name: m.name, kind: m.accessor ? 'accessor' : 'method', type: null, isStatic: false, owner: c });
    } else if (c.runtime) {
      const proto = c.runtime.prototype;
      for (const k of Object.getOwnPropertyNames(proto)) {
        if (k === 'constructor' || k.startsWith('_') || k.startsWith('$$')) continue;
        const d = Object.getOwnPropertyDescriptor(proto, k)!;
        own.set(k, { name: k, kind: typeof d.value === 'function' ? 'method' : 'accessor', type: (c.runtime.$$types ?? {})[k] ?? null, isStatic: false, owner: c });
      }
      if (Object.prototype.hasOwnProperty.call(c.runtime, '$$props')) for (const k of c.runtime.$$props as string[]) if (!own.has(k)) own.set(k, { name: k, kind: 'field', type: null, isStatic: false, owner: c });
      for (const k of Object.getOwnPropertyNames(c.runtime)) {
        if (['length', 'name', 'prototype', 'caller', 'arguments'].includes(k) || k.startsWith('_') || k.startsWith('$$')) continue;
        const d = Object.getOwnPropertyDescriptor(c.runtime, k)!;
        statics.set(k, { name: k, kind: typeof d.value === 'function' ? 'method' : 'field', type: null, isStatic: true, owner: c });
      }
    }
    c.own = own;
    c.statics = statics;
    return { own, statics };
  }

  /** An instance member of a class or its bases. */
  private findMember(c: ClassInfo | null, name: string, isStatic: boolean, depth = 0): MemberInfo | null {
    for (let k: ClassInfo | null = c; k && depth < 64; k = this.baseOf(k), depth++) {
      const m = this.members(k);
      const hit = isStatic ? m.statics.get(name) : m.own.get(name);
      if (hit) return hit;
    }
    return null;
  }

  private isSubclass(c: ClassInfo, of: ClassInfo): boolean {
    for (let k: ClassInfo | null = c, n = 0; k && n < 64; k = this.baseOf(k), n++) if (k === of) return true;
    return false;
  }

  private classOrder(list: ClassInfo[]): ClassInfo[] {
    const done = new Set<ClassInfo>(), out: ClassInfo[] = [], visiting = new Set<ClassInfo>();
    const visit = (c: ClassInfo) => {
      if (done.has(c)) return;
      if (visiting.has(c)) {
        this.errors.push({ file: c.file, line: c.decl!.loc.line, col: c.decl!.loc.col, code: 1015, message: `${c.full} extends itself (a circle of base classes).` });
        return;
      }
      visiting.add(c);
      const b = this.baseOf(c);
      if (b && b.decl) visit(b);
      visiting.delete(c);
      done.add(c);
      out.push(c);
    };
    for (const c of list) visit(c);
    return out;
  }

  // ------------------------------------------------------------ emitting definitions

  private enter(ctx: CodeCtx) {
    this.ctx = ctx;
    this.whereNow = ctx.where ? { file: ctx.file, timeline: ctx.where.timeline, layer: ctx.where.layer, frame: ctx.where.frame } : { file: ctx.file };
  }

  private emitInterface(c: ClassInfo) {
    const d = c.iface!;
    this.enter({ cls: null, timeline: null, file: c.file, pkg: c.pkg, imports: d.imports });
    const exts: string[] = [];
    for (const e of d.ext) {
      const r = this.lookupDef(e.name);
      if (!r || r.kind !== 'class' || !r.cls?.isInterface) this.fail(e.loc, `The interface ${e.name} was not found.`, 1045);
      exts.push(r.js);
    }
    this.out.line(`${c.js} = $$iface(${JSON.stringify(c.full)}, [${exts.join(', ')}]);`, d.loc.line);
  }

  private emitClass(c: ClassInfo) {
    const d = c.decl!;
    this.enter({ cls: c, timeline: null, file: c.file, pkg: c.pkg, imports: d.imports });
    const o = this.out;
    const base = this.baseOf(c);
    if (base && base.runtime && (base.runtime as any).$$final) this.fail(d.ext!.loc, `${base.short} is final and cannot be extended.`, 1103);
    if (base?.decl?.attrs.includes('final')) this.fail(d.ext!.loc, `${base.short} is final and cannot be extended.`, 1103);
    const baseJs = base ? base.js : '$$rt.AS3Object';
    const impl: string[] = [];
    for (const t of d.impl) {
      const r = this.lookupDef(t.name);
      if (!r || r.kind !== 'class' || !r.cls?.isInterface) this.fail(t.loc, `The interface ${t.name} was not found.`, 1045);
      impl.push(r.js);
      // Every method of the interface must be there.
      for (const m of r.cls.iface?.methods ?? []) {
        if (!this.findMember(c, m.name, false)) this.errors.push(this.error(d.loc, `${c.short} does not implement ${m.name}() of the interface ${r.cls.short}.`, 1044));
      }
    }
    // Overrides must say so, and must override something.
    for (const m of d.methods) {
      if (m.isStatic || m.name === c.short) continue;
      const inherited = base ? this.findMember(base, m.name, false) : null;
      if (m.override && !inherited) this.errors.push(this.error(m.loc, `${m.name}() is marked override but ${base?.short ?? 'Object'} has no ${m.name} to override.`, 1020));
      if (!m.override && inherited && inherited.kind === 'method' && !m.accessor) this.errors.push(this.error(m.loc, `${m.name}() overrides ${inherited.owner.short}.${m.name}() and must be marked override.`, 1024));
    }
    o.line(`${c.js} = class ${c.short.replace(/[^\w$]/g, '_')} extends ${baseJs} {`, d.loc.line);
    o.in();
    // Constructor
    const ctor = d.methods.find((m) => m.name === c.short && !m.isStatic && !m.accessor);
    this.emitFunction(ctor?.f ?? { name: c.short, params: [], rest: null, ret: null, body: [], loc: d.loc, endLine: d.loc.line }, {
      head: 'constructor', isCtor: true, isStatic: false, hasInstance: true, classInfo: c,
    });
    for (const m of d.methods) {
      if (m === ctor) continue;
      const name = /^[A-Za-z_$][\w$]*$/.test(m.name) ? m.name : JSON.stringify(m.name);
      const head = `${m.isStatic ? 'static ' : ''}${m.accessor ? `${m.accessor} ` : ''}${name}`;
      this.emitFunction(m.f, { head, isCtor: false, isStatic: m.isStatic, hasInstance: !m.isStatic, classInfo: c });
    }
    o.out();
    o.line('};', null);
    // Fields: set up before the constructor bodies run (as Flash does).
    const fields = d.fields.filter((f) => !f.isStatic);
    const info: string[] = [`dynamic: ${c.dynamic}`, `impl: [${impl.join(', ')}]`, `fieldNames: ${JSON.stringify(fields.map((f) => f.name))}`];
    if (fields.length) {
      o.line(`$$def(${c.js}, ${JSON.stringify(c.full)}, {${info.join(', ')}, fields: function ($$this) {`, d.loc.line);
      o.in();
      this.scope = new Scope(null, { self: '$$this', thisExpr: '$$this', ret: null, nested: false, hasInstance: true, isStatic: false, isCtor: false, hoisted: [] });
      for (const f of fields) {
        const type = typeName(f.type);
        if (f.init) o.line(`$$this.${f.name} = ${coerce(type, this.expr(f.init, true))};`, f.loc.line);
        else o.line(`if ($$this.${f.name} === undefined) $$this.${f.name} = ${defaultFor(type)};`, f.loc.line);
      }
      o.out();
      o.line('}});', null);
    } else o.line(`$$def(${c.js}, ${JSON.stringify(c.full)}, {${info.join(', ')}});`, d.loc.line);
  }

  private emitStatics(c: ClassInfo) {
    const d = c.decl!;
    const stat = d.fields.filter((f) => f.isStatic);
    if (!stat.length && !d.statics.length) return;
    this.enter({ cls: c, timeline: null, file: c.file, pkg: c.pkg, imports: d.imports });
    const o = this.out;
    o.line('(function () {', null);
    o.in();
    const fn: FnCtx = { self: '', thisExpr: '', ret: null, nested: false, hasInstance: false, isStatic: true, isCtor: false, hoisted: [] };
    this.scope = new Scope(null, fn);
    for (const f of stat) {
      const type = typeName(f.type);
      o.line(`${c.js}.${f.name} = ${f.init ? coerce(type, this.expr(f.init, true)) : defaultFor(type)};`, f.loc.line);
    }
    this.hoistVars(d.statics, fn);
    for (const h of fn.hoisted) o.line(`var ${h.js} = ${defaultFor(h.type)};`, null);
    for (const s of d.statics) this.stmt(s);
    o.out();
    o.line('})();', null);
  }

  private emitPackageDef(d: PackageDef) {
    this.enter({ cls: null, timeline: null, file: d.file, pkg: d.pkg, imports: d.imports });
    if (d.kind === 'pkgfunc') {
      this.emitFunction(d.f!, { head: `function ${this.pkgJs(d)}`, isCtor: false, isStatic: true, hasInstance: false, classInfo: null });
    } else {
      this.scope = new Scope(null, { self: '', thisExpr: '', ret: null, nested: false, hasInstance: false, isStatic: true, isCtor: false, hoisted: [] });
      const type = typeName(d.decl!.type);
      this.out.line(`${this.pkgJs(d)} = ${d.decl!.init ? coerce(type, this.expr(d.decl!.init, true)) : defaultFor(type)};`, d.loc.line);
    }
  }

  // ------------------------------------------------------------ timelines

  private emitTimeline(tl: TimelineSource, frames: { fs: FrameSource; prog: Program }[], buttons: { id: string; label: string; prog: Program }[]) {
    const o = this.out;
    // Its class: the linked class of the movie, or MovieClip.
    let cls: ClassInfo | null = null;
    if (tl.cls) {
      const d = this.lookupDef(tl.cls, { cls: null, timeline: null, file: '', pkg: '', imports: [] });
      if (d?.kind === 'class' && d.cls && !d.cls.isInterface) cls = d.cls;
    }
    cls ??= this.runtimeClass('flash.display.MovieClip');
    if (!cls) throw new Error('flash.display.MovieClip is missing from the runtime');
    const info: TimelineInfo = { src: tl, cls, decls: new Map(), instances: new Map(tl.instances.map((i) => [i.name, i.type])), imports: [] };
    this.timelineInfos.push(info);
    for (const { prog } of frames) info.imports.push(...prog.imports);
    for (const { prog } of buttons) info.imports.push(...prog.imports);
    // Declarations of every frame (they are members of the timeline).
    for (const { fs, prog } of frames) {
      this.enter({ cls, timeline: info, file: '', pkg: '', imports: [], where: { timeline: tl.name, layer: fs.layerName, frame: fs.frame, timelineId: tl.id, layerId: fs.layer } });
      const declare = (name: string, type: string | null, kind: 'var' | 'func', loc: Loc) => {
        const prev = info.decls.get(name);
        if (prev && prev.kind === 'func' && kind === 'func') this.errors.push(this.error(loc, `The function ${name} is declared twice on this timeline.`, 1021));
        if (!prev) {
          const inherited = this.findMember(cls!, name, false);
          if (inherited) this.errors.push(this.error(loc, inherited.owner.decl ? `${name} is already a member of the class ${cls!.short}.` : `A conflict exists with inherited definition ${inherited.owner.full}.${name} (rename the ${kind === 'func' ? 'function' : 'variable'}).`, inherited.owner.decl ? 1151 : 1152));
        }
        if (!prev) info.decls.set(name, { type, kind });
      };
      for (const s of prog.body) if (s.k === 'function') declare(s.f.name!, null, 'func', s.loc);
      for (const d of varDecls(prog.body)) declare(d.name, typeName(d.type), 'var', d.loc);
    }
    const key = JSON.stringify(tl.id);
    o.line(`$$timelines[${key}] = { decls: ${JSON.stringify([...info.decls].filter(([, v]) => v.kind === 'var').map(([n, v]) => [n, v.type === null ? null : defaultFor(v.type)]))}, install: function ($$this) {`, null);
    o.in();
    // Variables start with their type's default, functions are made for this instance.
    for (const [name, v] of info.decls) if (v.kind === 'var') o.line(`if (!(${JSON.stringify(name)} in $$this) || $$this.${name} === undefined) $$this.${name} = ${defaultFor(v.type)};`, null);
    for (const { fs, prog } of frames) {
      this.enter({ cls, timeline: info, file: '', pkg: '', imports: [], where: { timeline: tl.name, layer: fs.layerName, frame: fs.frame, timelineId: tl.id, layerId: fs.layer } });
      const fns: Stmt[] = [];
      const collect = (list: Stmt[]) => {
        for (const s of list) {
          if (s.k === 'function') fns.push(s);
          else if (s.k === 'block') collect(s.body);
        }
      };
      collect(prog.body);
      for (const s of fns) {
        if (s.k !== 'function') continue;
        this.safe(() => {
          this.scope = new Scope(null, { self: '$$this', thisExpr: '$$this', ret: null, nested: false, hasInstance: true, isStatic: false, isCtor: false, hoisted: [] });
          this.emitFunction(s.f, { head: `$$this.${s.f.name} = function ${s.f.name}`, isCtor: false, isStatic: false, hasInstance: true, classInfo: cls, timelineFn: true, tail: ';' });
        });
      }
    }
    o.out();
    o.line('}, frames: {', null);
    o.in();
    for (const { fs, prog } of frames) {
      this.enter({ cls, timeline: info, file: '', pkg: '', imports: [], where: { timeline: tl.name, layer: fs.layerName, frame: fs.frame, timelineId: tl.id, layerId: fs.layer } });
      this.safe(() => {
        o.line(`${JSON.stringify(`${fs.layer}:${fs.frame}`)}: function ($$this) {`, 1);
        o.in();
        const fn: FnCtx = { self: '$$this', thisExpr: '$$this', ret: null, nested: false, hasInstance: true, isStatic: false, isCtor: false, hoisted: [] };
        this.scope = new Scope(null, fn);
        for (const s of prog.body) if (s.k !== 'function') this.frameStmt(s);
        o.out();
        o.line('},', null);
      });
    }
    o.out();
    o.line('}, buttons: {', null);
    o.in();
    for (const b of buttons) {
      this.enter({ cls, timeline: info, file: '', pkg: '', imports: [], where: { timeline: tl.name, layer: b.label, frame: 0, timelineId: tl.id, layerId: `button:${b.id}` } });
      this.safe(() => {
        o.line(`${JSON.stringify(b.id)}: function ($$this, event) {`, 1);
        o.in();
        const fn: FnCtx = { self: '$$this', thisExpr: '$$this', ret: null, nested: false, hasInstance: true, isStatic: false, isCtor: false, hoisted: [] };
        this.scope = new Scope(null, fn);
        this.scope.vars.set('event', { name: 'event', js: 'event', type: 'flash.events.MouseEvent', kind: 'param' });
        for (const s of b.prog.body) {
          if (s.k === 'function') this.stmt(s);
          else this.frameStmt(s);
        }
        o.out();
        o.line('},', null);
      });
    }
    o.out();
    o.line('} };', null);
  }

  /** A top-level statement of a frame script: its variables are the timeline's. */
  private frameStmt(s: Stmt) {
    if (s.k === 'var') {
      for (const d of s.decls) {
        if (!d.init) continue;
        const type = typeName(d.type);
        this.out.line(`$$this.${d.name} = ${coerce(type, this.expr(d.init, true))};`, d.loc.line);
      }
      return;
    }
    if (s.k === 'block') {
      this.out.line('{', s.loc.line);
      this.out.in();
      for (const x of s.body) this.frameStmt(x);
      this.out.out();
      this.out.line('}', null);
      return;
    }
    if (s.k === 'for' && s.init?.k === 'var') {
      // for (var i:int = 0 …) at the top level: i is the timeline's.
      const init = s.init.decls.filter((d) => d.init).map((d) => `$$this.${d.name} = ${coerce(typeName(d.type), this.expr(d.init!, true))}`).join(', ');
      this.out.line(`for (${init}; ${s.test ? this.expr(s.test) : ''}; ${s.update ? this.expr(s.update) : ''}) {`, s.loc.line);
      this.body(s.body);
      this.out.line('}', null);
      return;
    }
    if (s.k === 'import') return;
    this.stmt(s);
  }

  // ------------------------------------------------------------ functions

  private emitFunction(f: Func, opt: { head: string; isCtor: boolean; isStatic: boolean; hasInstance: boolean; classInfo: ClassInfo | null; timelineFn?: boolean; tail?: string; expression?: boolean }) {
    const o = this.out;
    const outer = this.scope;
    const hasInstance = opt.expression ? (outer?.fn.hasInstance ?? false) : opt.hasInstance;
    const fn: FnCtx = {
      // Closures reach the instance through $$this (declared by the method, or the timeline's own).
      self: !hasInstance ? '' : opt.expression || opt.timelineFn ? '$$this' : 'this',
      thisExpr: opt.expression ? 'this' : opt.timelineFn ? '$$this' : hasInstance ? 'this' : '',
      ret: typeName(f.ret),
      nested: !!opt.expression,
      hasInstance,
      isStatic: opt.expression ? (outer?.fn.isStatic ?? false) : opt.isStatic,
      isCtor: opt.isCtor,
      hoisted: [],
    };
    const scope = new Scope(opt.expression ? outer : null, fn);
    this.scope = scope;
    const params: string[] = [];
    const prologue: string[] = [];
    for (const p of f.params) {
      const js = this.localName(p.name);
      scope.vars.set(p.name, { name: p.name, js, type: typeName(p.type), kind: 'param' });
    }
    if (f.rest) scope.vars.set(f.rest.name, { name: f.rest.name, js: this.localName(f.rest.name), type: 'Array', kind: 'rest' });
    for (const p of f.params) {
      const v = scope.vars.get(p.name)!;
      params.push(p.init ? `${v.js} = ${this.expr(p.init, true)}` : v.js);
      if (v.type && PRIMS.has(v.type)) prologue.push(`${v.js} = ${coerce(v.type, v.js)};`);
    }
    if (f.rest) params.push(`...${scope.vars.get(f.rest.name)!.js}`);
    // Nested function declarations are visible in the whole body.
    for (const s of f.body) if (s.k === 'function' && s.f.name) scope.vars.set(s.f.name, { name: s.f.name, js: this.localName(s.f.name), type: 'Function', kind: 'func' });
    this.hoistVars(f.body, fn);
    o.line(`${opt.head}(${params.join(', ')}) {`, f.loc.line);
    o.in();
    for (const p of prologue) o.line(p, f.loc.line);
    const hasSuperCall = opt.isCtor && this.hasSuperCall(f.body);
    if (opt.isCtor && !hasSuperCall) {
      // super() first (with no arguments), then the fields, then the body.
      o.line('super();', f.loc.line);
      o.line(`$$initFields(this, ${opt.classInfo!.js});`, null);
      o.line('const $$this = this;', null);
    } else if (opt.isCtor) o.line('let $$this;', null);
    else if (hasInstance && !opt.expression && !opt.timelineFn) o.line('const $$this = this;', null);
    for (const h of fn.hoisted) if (!scope.vars.get(h.name) || scope.vars.get(h.name) === h) o.line(`var ${h.js} = ${defaultFor(h.type)};`, null);
    const saveCtor = this.ctorWithSuper;
    this.ctorWithSuper = opt.isCtor && hasSuperCall ? opt.classInfo : null;
    for (const s of f.body) this.stmt(s);
    this.ctorWithSuper = saveCtor;
    o.out();
    o.line(`}${opt.tail ?? ''}`, f.endLine);
    this.scope = outer;
  }

  private ctorWithSuper: ClassInfo | null = null;

  private hasSuperCall(body: Stmt[]): boolean {
    let found = false;
    const visitE = (e: Expr | null): void => {
      if (!e || found) return;
      if (e.k === 'call' && e.callee.k === 'super') {
        found = true;
        return;
      }
      for (const v of Object.values(e)) {
        if (v && typeof v === 'object' && 'k' in (v as any) && v !== e.loc) visitE(v as Expr);
        if (Array.isArray(v)) for (const x of v) if (x && typeof x === 'object' && 'k' in x) visitE(x as Expr);
      }
    };
    const visitS = (s: Stmt): void => {
      if (found) return;
      switch (s.k) {
        case 'expr': visitE(s.e); break;
        case 'block': s.body.forEach(visitS); break;
        case 'if': visitE(s.test); visitS(s.yes); if (s.no) visitS(s.no); break;
        case 'try': s.block.forEach(visitS); break;
      }
    };
    body.forEach(visitS);
    return found;
  }

  /** Where a declared variable lives: a local, or (frame scripts) the timeline. */
  private varTarget(d: VarDecl): string {
    const v = this.scope.find(d.name);
    if (v) return v.js;
    return this.lvalue({ k: 'id', name: d.name, loc: d.loc });
  }

  private localName(name: string): string {
    if (JS_ONLY_RESERVED.has(name) && name !== 'arguments') return `$$_${name}`;
    if (name.startsWith('$$')) return `$$u${name}`;
    return name;
  }

  /** var declarations anywhere in a body (not inside nested functions) belong to the function. */
  private hoistVars(body: Stmt[], fn: FnCtx) {
    const scope = this.scope;
    for (const d of varDecls(body)) {
      if (scope.vars.has(d.name)) continue;
      const v: LocalVar = { name: d.name, js: this.localName(d.name), type: typeName(d.type), kind: 'var' };
      scope.vars.set(d.name, v);
      fn.hoisted.push(v);
    }
  }

  // ------------------------------------------------------------ statements

  private body(s: Stmt) {
    this.out.in();
    if (s.k === 'block') for (const x of s.body) this.stmt(x);
    else this.stmt(s);
    this.out.out();
  }

  private stmt(s: Stmt) {
    const o = this.out;
    const L = s.loc.line;
    switch (s.k) {
      case 'var': {
        const parts: string[] = [];
        for (const d of s.decls) {
          if (!d.init) continue;
          parts.push(`${this.varTarget(d)} = ${coerce(this.scope.find(d.name)?.type ?? typeName(d.type), this.expr(d.init, true))}`);
        }
        if (parts.length) o.line(`${parts.join(', ')};`, L);
        return;
      }
      case 'function': {
        const v = this.scope.find(s.f.name!);
        this.emitFunction(s.f, { head: `function ${v?.js ?? this.localName(s.f.name!)}`, isCtor: false, isStatic: this.scope.fn.isStatic, hasInstance: this.scope.fn.hasInstance, classInfo: this.ctx.cls, expression: true });
        return;
      }
      case 'expr':
        o.line(`${this.expr(s.e, false, true)};`, L);
        return;
      case 'block':
        o.line('{', L);
        this.body(s);
        o.line('}', null);
        return;
      case 'if': {
        o.line(`if (${this.expr(s.test)}) {`, L);
        this.body(s.yes);
        if (s.no) {
          if (s.no.k === 'if') {
            o.line('} else', null);
            this.stmt(s.no);
            return;
          }
          o.line('} else {', s.no.loc.line);
          this.body(s.no);
        }
        o.line('}', null);
        return;
      }
      case 'for': {
        let init = '';
        if (s.init?.k === 'var') {
          init = s.init.decls.filter((d) => d.init).map((d) => `${this.varTarget(d)} = ${coerce(this.scope.find(d.name)?.type ?? typeName(d.type), this.expr(d.init!, true))}`).join(', ');
        } else if (s.init?.k === 'expr') init = this.expr(s.init.e, false, true);
        o.line(`for (${init}; ${s.test ? this.expr(s.test) : ''}; ${s.update ? this.expr(s.update, false, true) : ''}) {`, L);
        this.body(s.body);
        o.line('}', null);
        return;
      }
      case 'forin': {
        let target: string;
        if (s.left.decl) target = this.varTarget(s.left.decl);
        else target = this.lvalue(s.left.target!);
        o.line(`for (${target} of ${s.each ? '$$values' : '$$keys'}(${this.expr(s.right)})) {`, L);
        this.body(s.body);
        o.line('}', null);
        return;
      }
      case 'while':
        o.line(`while (${this.expr(s.test)}) {`, L);
        this.body(s.body);
        o.line('}', null);
        return;
      case 'do':
        o.line('do {', L);
        this.body(s.body);
        o.line(`} while (${this.expr(s.test)});`, s.test.loc.line);
        return;
      case 'switch':
        o.line(`switch (${this.expr(s.disc)}) {`, L);
        o.in();
        for (const c of s.cases) {
          o.line(c.test ? `case ${this.expr(c.test)}:` : 'default:', c.loc.line);
          o.in();
          for (const x of c.body) this.stmt(x);
          o.out();
        }
        o.out();
        o.line('}', null);
        return;
      case 'break':
      case 'continue':
        o.line(`${s.k}${s.label ? ` ${s.label}` : ''};`, L);
        return;
      case 'return': {
        const fn = this.scope.fn;
        if (!s.arg) {
          o.line('return;', L);
          return;
        }
        if (fn.ret === 'void') this.fail(s.loc, 'A function with return type void cannot return a value.', 1051);
        o.line(`return ${coerce(fn.ret, this.expr(s.arg, true))};`, L);
        return;
      }
      case 'throw':
        o.line(`throw ${this.expr(s.arg)};`, L);
        return;
      case 'try': {
        o.line('try {', L);
        o.in();
        for (const x of s.block) this.stmt(x);
        o.out();
        if (s.handlers.length) {
          const ev = `$$e${++this.tmp}`;
          o.line(`} catch (${ev}) {`, s.handlers[0].loc.line);
          o.in();
          let first = true;
          let caughtAll = false;
          for (const h of s.handlers) {
            const tn = typeName(h.type);
            const all = !tn || tn === 'Error' || tn === 'Object';
            let test = '';
            if (!all) {
              const r = this.lookupDef(tn!);
              if (!r || r.kind !== 'class') this.fail(h.type!.loc, `The type ${tn} was not found.`, 1046);
              test = `$$is($$asErr(${ev}), ${r.js})`;
            }
            const outer = this.scope;
            this.scope = new Scope(outer, outer.fn);
            const js = this.localName(h.name);
            this.scope.vars.set(h.name, { name: h.name, js, type: tn, kind: 'catch' });
            o.line(all ? (first ? '{' : '} else {') : `${first ? '' : '} else '}if (${test}) {`, h.loc.line);
            o.in();
            o.line(`let ${js} = $$asErr(${ev});`, null);
            for (const x of h.body) this.stmt(x);
            o.out();
            this.scope = outer;
            first = false;
            if (all) {
              caughtAll = true;
              break;
            }
          }
          if (!caughtAll) o.line(`} else throw ${ev};`, null);
          else o.line('}', null);
          o.out();
        }
        if (s.finalizer) {
          o.line('} finally {', null);
          o.in();
          for (const x of s.finalizer) this.stmt(x);
          o.out();
        }
        o.line('}', null);
        return;
      }
      case 'label':
        o.line(`${s.label}:`, L);
        this.stmt(s.body);
        return;
      case 'empty':
        return;
      case 'with':
        this.fail(s.loc, 'with is not supported: name the object (obj.x) instead.', 1093);
        break;
      case 'import':
        this.ctx.imports.push(s.name);
        return;
      case 'ignored':
        this.warn(s.loc, `${s.what} is ignored.`, 5000);
        return;
    }
  }

  // ------------------------------------------------------------ expressions

  /** Static type of an expression where it is easy to know ('number', 'string', 'boolean' or null). */
  private kindOf(e: Expr): 'number' | 'string' | 'boolean' | null {
    switch (e.k) {
      case 'num': return 'number';
      case 'str': return 'string';
      case 'bool': return 'boolean';
      case 'update': return 'number';
      case 'unary': return e.op === '!' || e.op === 'delete' ? 'boolean' : e.op === 'typeof' ? 'string' : e.op === 'void' ? null : 'number';
      case 'bin': {
        if (['-', '*', '/', '%', '<<', '>>', '>>>', '&', '|', '^'].includes(e.op)) return 'number';
        if (['==', '!=', '===', '!==', '<', '>', '<=', '>=', 'is', 'in', 'instanceof'].includes(e.op)) return 'boolean';
        if (e.op === '+') {
          const a = this.kindOf(e.a), b = this.kindOf(e.b);
          if (a === 'string' || b === 'string') return 'string';
          if (a === 'number' && b === 'number') return 'number';
        }
        return null;
      }
      case 'id': {
        const v = this.scope.find(e.name);
        const t = v ? v.type : this.memberType(e.name);
        if (t && NUMERIC.has(t)) return 'number';
        if (t === 'String') return 'string';
        if (t === 'Boolean') return 'boolean';
        return null;
      }
      case 'dot':
        return e.name === 'length' ? 'number' : null;
      case 'call':
        if (e.callee.k === 'id' && ['int', 'uint', 'Number', 'parseInt', 'parseFloat'].includes(e.callee.name) && !this.scope.find(e.callee.name)) return 'number';
        if (e.callee.k === 'id' && e.callee.name === 'String' && !this.scope.find('String')) return 'string';
        return null;
      default:
        return null;
    }
  }

  private memberType(name: string): string | null {
    const tl = this.ctx.timeline;
    if (tl?.decls.has(name)) return tl.decls.get(name)!.type;
    const m = this.ctx.cls ? this.findMember(this.ctx.cls, name, false) ?? this.findMember(this.ctx.cls, name, true) : null;
    return m?.type ?? null;
  }

  /** The instance in this code (`this`, or the captured instance inside closures). */
  private self(): string {
    return this.scope.fn.self || 'this';
  }

  private instanceAvailable(): boolean {
    return this.scope.fn.hasInstance && !this.scope.fn.isStatic;
  }

  /** How an unqualified name is reached. */
  private resolveName(name: string, loc: Loc): { js: string; type: string | null; kind: 'local' | 'member' | 'static' | 'class' | 'def' | 'global'; method?: boolean; cls?: ClassInfo; readOnly?: boolean } {
    const v = this.scope.find(name);
    if (v) return { js: v.js, type: v.type, kind: 'local' };
    const tl = this.ctx.timeline;
    if (tl && this.instanceAvailable()) {
      const d = tl.decls.get(name);
      if (d) return { js: `${this.self()}.${name}`, type: d.type, kind: 'member', method: d.kind === 'func' };
      if (tl.instances.has(name)) return { js: `${this.self()}.${name}`, type: tl.instances.get(name)!, kind: 'member' };
    }
    const cls = this.ctx.cls;
    if (cls) {
      if (this.instanceAvailable() || (this.ctx.timeline && this.instanceAvailable())) {
        const m = this.findMember(cls, name, false);
        if (m) return { js: `${this.self()}.${name}`, type: m.type, kind: 'member', method: m.kind === 'method', readOnly: m.readOnly };
      } else {
        const m = this.findMember(cls, name, false);
        if (m && !this.findMember(cls, name, true)) this.fail(loc, `${name} is an instance member and cannot be used in a static function.`, 1040);
      }
      const sm = this.findMember(cls, name, true);
      if (sm) return { js: `${sm.owner.js}.${name}`, type: sm.type, kind: 'static', method: sm.kind === 'method', readOnly: sm.readOnly };
    }
    if (name === 'undefined') return { js: 'undefined', type: null, kind: 'global' };
    if (name === 'NaN' || name === 'Infinity') return { js: name, type: 'Number', kind: 'global' };
    if (name === 'arguments' && this.scope.fn) return { js: 'arguments', type: 'Array', kind: 'local' };
    const d = this.lookupDef(name);
    if (d) {
      if (d.kind === 'class') return { js: d.js, type: 'Class', kind: 'class', cls: d.cls };
      if (d.kind === 'pkgvar') return { js: d.js, type: d.type ?? null, kind: 'def' };
      return { js: d.js, type: null, kind: d.kind === 'global' ? 'global' : 'def' };
    }
    if (tl && !this.instanceAvailable()) this.fail(loc, `Access of undefined property ${name}.`, 1120);
    this.fail(loc, `Access of undefined property ${name}.`, 1120);
  }

  /** A dotted name that is a package path to a definition (flash.display.Sprite). */
  private qualified(e: Expr): DefRef | null {
    const parts: string[] = [];
    let x: Expr = e;
    while (x.k === 'dot') {
      parts.unshift(x.name);
      x = x.obj;
    }
    if (x.k !== 'id' || this.scope.find(x.name)) return null;
    parts.unshift(x.name);
    if (parts.length < 2) return null;
    try {
      this.resolveName(x.name, x.loc);
      return null;
    } catch {
      /* not a variable: maybe a package */
    }
    return this.lookupDef(parts.join('.'));
  }

  private typeExpr(t: TypeRef): string {
    if (t.name === '*' || t.name === 'Object') return '$$g.Object';
    if (t.arg) return '$$g.Vector';
    const r = this.lookupDef(t.name);
    if (!r || (r.kind !== 'class' && r.kind !== 'global')) this.fail(t.loc, `The type ${t.name} was not found.`, 1046);
    return r.js;
  }

  /** A class value for is/as/new from an expression (a name, a dotted path, or any expression). */
  private classValue(e: Expr): string {
    if (e.k === 'id' && !this.scope.find(e.name)) {
      const r = this.resolveName(e.name, e.loc);
      return r.js;
    }
    if (e.k === 'dot') {
      const q = this.qualified(e);
      if (q) return q.js;
    }
    if (e.k === 'typeapp') return '$$g.Vector';
    return this.expr(e);
  }

  /**
   * An expression. `escapes`: its value is kept or passed on (a method read there becomes a
   * bound function, as ActionScript method closures are). `stmt`: used as a statement.
   */
  expr(e: Expr, escapes = false, stmt = false): string {
    switch (e.k) {
      case 'num':
        return Object.is(e.value, -0) ? '-0' : Number.isFinite(e.value) ? String(e.value) : e.value > 0 ? 'Infinity' : 'NaN';
      case 'str':
        return JSON.stringify(e.value);
      case 'bool':
        return String(e.value);
      case 'null':
        return 'null';
      case 'undef':
        return 'undefined';
      case 'this':
        if (!this.scope.fn.thisExpr) this.fail(e.loc, 'this cannot be used in a static function.', 1042);
        return this.scope.fn.thisExpr;
      case 'super':
        this.fail(e.loc, 'super must be followed by “.” or “(”.', 1084);
        break;
      case 'regex':
        return `$$regex(${JSON.stringify(e.pattern)}, ${JSON.stringify(e.flags)})`;
      case 'array':
        return `[${e.items.map((x) => (x ? this.expr(x, true) : '')).join(', ')}${e.items.length && !e.items[e.items.length - 1] ? ',' : ''}]`;
      case 'vector': {
        const t = typeName(e.type);
        return `[${e.items.map((x) => coerce(t, this.expr(x, true))).join(', ')}]`;
      }
      case 'object':
        return `({${e.props.map((p) => `${JSON.stringify(p.key)}: ${this.expr(p.value, true)}`).join(', ')}})`;
      case 'func': {
        // Emitted inline: a function expression.
        const saveOut = this.out;
        const tmp = new Out(() => this.whereNow);
        this.out = tmp;
        this.emitFunction(e.f, { head: `function${e.f.name ? ` ${this.localName(e.f.name)}` : ''}`, isCtor: false, isStatic: this.scope.fn.isStatic, hasInstance: this.scope.fn.hasInstance, classInfo: this.ctx.cls, expression: true });
        this.out = saveOut;
        return `(${this.inlineLines(tmp)})`;
      }
      case 'unary': {
        if (e.op === 'delete') {
          if (e.arg.k === 'dot') return `delete ${this.expr(e.arg.obj)}.${e.arg.name}`;
          if (e.arg.k === 'index') return `$$del(${this.expr(e.arg.obj)}, ${this.expr(e.arg.index)})`;
          return 'false';
        }
        if (e.op === 'typeof') return `$$typeof(${e.arg.k === 'id' && !this.scope.find(e.arg.name) ? this.safeRead(e.arg) : this.expr(e.arg)})`;
        if (e.op === 'void') return `void ${this.wrap(e.arg)}`;
        return `${e.op}${this.wrap(e.arg)}`;
      }
      case 'update':
        return this.update(e);
      case 'bin':
        return this.binary(e);
      case 'assign':
        return this.assign(e, stmt);
      case 'cond':
        return `(${this.expr(e.test)} ? ${this.expr(e.yes, escapes)} : ${this.expr(e.no, escapes)})`;
      case 'call':
        return this.call(e);
      case 'new':
        return this.newExpr(e);
      case 'id': {
        const r = this.resolveName(e.name, e.loc);
        if (escapes && r.method && (r.kind === 'member')) return `$$m(${this.self()}, ${JSON.stringify(e.name)})`;
        return r.js;
      }
      case 'dot':
        return this.dot(e, escapes);
      case 'index': {
        const obj = this.expr(e.obj);
        const k = this.kindOf(e.index);
        if (k === 'number' || k === 'string') return `${obj}[${this.expr(e.index)}]`;
        return `$$idx(${obj}, ${this.expr(e.index)})`;
      }
      case 'typeapp':
        return '$$g.Vector';
      case 'seq':
        return `(${e.list.map((x, i) => this.expr(x, i === e.list.length - 1 && escapes, i < e.list.length - 1)).join(', ')})`;
      case 'attr':
        return `$$xattr(${this.expr(e.obj)}, ${e.name !== null ? JSON.stringify(e.name) : this.expr(e.computed!)})`;
      case 'desc':
        return `$$xdesc(${this.expr(e.obj)}, ${JSON.stringify(e.name)})`;
      case 'filter':
        this.fail(e.loc, 'E4X filters (xml.(…)) are not supported: loop over the list and test each item.', 1093);
    }
    this.fail(e.loc, 'This expression is not supported.', 1093);
  }

  private inlineLines(o: Out): string {
    // A function expression keeps its own lines (marked with their source line) inside the current line's text.
    return o.lines.map((l, i) => (o.map[i] ? `/*@${o.map[i]!.line}*/` : '') + l.trim()).join('\n');
  }

  private wrap(e: Expr): string {
    const s = this.expr(e);
    return /^[\w$.[\]"']+$/.test(s) || s.startsWith('(') ? s : `(${s})`;
  }

  /** typeof on a name that may not exist. */
  private safeRead(e: Extract<Expr, { k: 'id' }>): string {
    try {
      return this.expr(e);
    } catch {
      return 'undefined';
    }
  }

  private dot(e: Extract<Expr, { k: 'dot' }>, escapes: boolean): string {
    // super.x
    if (e.obj.k === 'super') {
      if (!this.ctx.cls || this.scope.fn.nested || !this.scope.fn.hasInstance) this.fail(e.loc, 'super can only be used in instance methods.', 1043);
      return `super.${e.name}`;
    }
    // A package path (flash.display.Sprite) or a static member of a class.
    const q = this.qualified(e);
    if (q) return q.js;
    if (e.obj.k === 'id' && !this.scope.find(e.obj.name)) {
      const r = this.resolveName(e.obj.name, e.obj.loc);
      if (r.kind === 'class' && r.cls) {
        if (r.cls.full === 'Array' && e.name in ARRAY_CONSTS) return String(ARRAY_CONSTS[e.name]);
        if (r.cls.decl || r.cls.runtime) {
          const sm = this.findMember(r.cls, e.name, true);
          if (!sm && r.cls.decl) this.fail(e.loc, `Access of possibly undefined property ${e.name} through a reference with static type Class (${r.cls.short}).`, 1119);
          if (sm && sm.owner !== r.cls) return `${sm.owner.js}.${e.name}`;
        }
        return `${r.js}.${e.name}`;
      }
    }
    const obj = this.expr(e.obj);
    if (escapes) return `$$m(${obj}, ${JSON.stringify(e.name)})`;
    return `${this.needsParens(obj) ? `(${obj})` : obj}.${e.name}`;
  }

  private needsParens(js: string): boolean {
    return /^\d/.test(js) || (!/^[\w$]+(\.[\w$]+|\[[^\]]*\]|\([^()]*\))*$/.test(js) && !(js.startsWith('(') && js.endsWith(')')));
  }

  private lvalue(t: Expr): string {
    switch (t.k) {
      case 'id': {
        const r = this.resolveName(t.name, t.loc);
        if (r.kind === 'class' || r.kind === 'global') this.fail(t.loc, `${t.name} cannot be assigned to.`, 1059);
        if (r.readOnly) this.fail(t.loc, `${t.name} is a constant and cannot be changed.`, 1049);
        return r.js;
      }
      case 'dot':
        if (t.obj.k === 'super') return `super.${t.name}`;
        return this.dot(t, false);
      case 'index':
        return `${this.expr(t.obj)}[${this.expr(t.index)}]`;
      default:
        this.fail(t.loc, 'Cannot assign to this.', 1050);
    }
  }

  private targetType(t: Expr): string | null {
    if (t.k === 'id') {
      try {
        return this.resolveName(t.name, t.loc).type;
      } catch {
        return null;
      }
    }
    if (t.k === 'dot' && t.obj.k === 'this' && this.ctx.cls) return this.findMember(this.ctx.cls, t.name, false)?.type ?? null;
    return null;
  }

  private assign(e: Extract<Expr, { k: 'assign' }>, stmt: boolean): string {
    const t = e.target;
    if (t.k === 'attr') return `$$xsetAttr(${this.expr(t.obj)}, ${t.name !== null ? JSON.stringify(t.name) : this.expr(t.computed!)}, ${this.expr(e.value, true)})`;
    if (t.k === 'index' && !(['number', 'string'].includes(this.kindOf(t.index) ?? ''))) {
      const obj = this.expr(t.obj), key = this.expr(t.index), val = this.expr(e.value, true);
      if (e.op === '=') return `$$setIdx(${obj}, ${key}, ${val})`;
      const op = e.op.slice(0, -1);
      return `$$updIdx(${obj}, ${key}, ($$v) => ${op === '&&' || op === '||' ? `$$v ${op} (${val})` : `$$v ${op} (${val})`})`;
    }
    const lhs = this.lvalue(t);
    const type = this.targetType(t);
    const val = this.expr(e.value, true);
    let out: string;
    if (e.op === '=') out = `${lhs} = ${coerce(type, val)}`;
    else if (type && PRIMS.has(type) && type !== 'String' && !['&&=', '||='].includes(e.op)) out = `${lhs} = ${coerce(type, `${lhs} ${e.op.slice(0, -1)} (${val})`)}`;
    else out = `${lhs} ${e.op} ${val}`;
    return stmt ? out : `(${out})`;
  }

  private update(e: Extract<Expr, { k: 'update' }>): string {
    if (e.arg.k === 'index' && !(['number', 'string'].includes(this.kindOf(e.arg.index) ?? ''))) {
      const obj = this.expr(e.arg.obj), key = this.expr(e.arg.index);
      const d = e.op === '++' ? '+ 1' : '- 1';
      return e.prefix ? `$$updIdx(${obj}, ${key}, ($$v) => $$v ${d})` : `($$updIdx(${obj}, ${key}, ($$v) => $$v ${d}) ${e.op === '++' ? '- 1' : '+ 1'})`;
    }
    const lhs = this.lvalue(e.arg);
    return e.prefix ? `${e.op}${lhs}` : `${lhs}${e.op}`;
  }

  private binary(e: Extract<Expr, { k: 'bin' }>): string {
    switch (e.op) {
      case 'is':
        return `$$is(${this.expr(e.a)}, ${this.classValue(e.b)})`;
      case 'as':
        return `$$as(${this.expr(e.a)}, ${this.classValue(e.b)})`;
      case 'in':
        return `$$in(${this.expr(e.a)}, ${this.expr(e.b)})`;
      case 'instanceof':
        return `(${this.expr(e.a)} instanceof ${this.classValue(e.b)})`;
    }
    return `(${this.expr(e.a)} ${e.op} ${this.expr(e.b)})`;
  }

  private args(list: Expr[]): string {
    return list.map((a) => this.expr(a, true)).join(', ');
  }

  private call(e: Extract<Expr, { k: 'call' }>): string {
    const c = e.callee;
    // super(…) in a constructor
    if (c.k === 'super') {
      const cls = this.ctorWithSuper;
      if (!cls) this.fail(e.loc, 'super(…) can only be called in a constructor.', 1045);
      return `(super(${this.args(e.args)}), $$initFields(this, ${cls.js}), $$this = this, void 0)`;
    }
    if (c.k === 'dot' && c.obj.k === 'super') {
      if (!this.ctx.cls || this.scope.fn.nested || !this.scope.fn.hasInstance) this.fail(e.loc, 'super can only be used in instance methods.', 1043);
      return `super.${c.name}(${this.args(e.args)})`;
    }
    if (c.k === 'id') {
      const v = this.scope.find(c.name);
      if (!v) {
        let r: ReturnType<Compiler['resolveName']>;
        try {
          r = this.resolveName(c.name, c.loc);
        } catch (err) {
          if (err instanceof Fail) this.fail(c.loc, `Call to a possibly undefined method ${c.name}.`, 1180);
          throw err;
        }
        if (r.kind === 'class') return this.conversion(r, c.name, e);
        if (r.kind === 'member') return `${r.js}(${this.args(e.args)})`;
        return `${r.js}(${this.args(e.args)})`;
      }
      return `${v.js}(${this.args(e.args)})`;
    }
    if (c.k === 'typeapp') return `$$toVector(${this.args(e.args)})`;
    if (c.k === 'dot') {
      const q = this.qualified(c);
      if (q && q.kind === 'class') return this.conversion({ js: q.js, cls: q.cls, kind: 'class', type: 'Class' }, shortOf(q.full), e);
      if (q) return `${q.js}(${this.args(e.args)})`;
      // Array methods ActionScript has and JavaScript does not (or does differently).
      if (['sort', 'sortOn', 'insertAt', 'removeAt'].includes(c.name) && !(c.obj.k === 'id' && this.resolveIsClass(c.obj))) {
        return `$$arr.${c.name}(${this.expr(c.obj)}${e.args.length ? `, ${this.args(e.args)}` : ''})`;
      }
      return `${this.dot(c, false)}(${this.args(e.args)})`;
    }
    const fn = this.expr(c);
    return `${this.needsParens(fn) ? `(${fn})` : fn}(${this.args(e.args)})`;
  }

  private resolveIsClass(e: Extract<Expr, { k: 'id' }>): boolean {
    if (this.scope.find(e.name)) return false;
    try {
      return this.resolveName(e.name, e.loc).kind === 'class';
    } catch {
      return false;
    }
  }

  /** int(x), String(x), Sprite(x) … */
  private conversion(r: { js: string; cls?: ClassInfo; kind: string; type: string | null }, name: string, e: Extract<Expr, { k: 'call' }>): string {
    const a = e.args.map((x) => this.expr(x, true));
    switch (r.cls?.full ?? name) {
      case 'int': return `$$toInt(${a[0] ?? '0'})`;
      case 'uint': return `$$toUint(${a[0] ?? '0'})`;
      case 'Number': return `$$toNumber(${a[0] ?? '0'})`;
      case 'String': return `$$toString(${a.length ? a[0] : '""'})`;
      case 'Boolean': return `(!!(${a[0] ?? 'false'}))`;
      case 'Array': return `$$g.Array(${a.join(', ')})`;
      case 'Object': return `$$g.Object(${a.join(', ')})`;
      case 'Date': return 'String(new $$g.Date())';
      case 'XML': case 'XMLList': return `new $$g.${name}(${a.join(', ')})`;
      case 'RegExp': return `new $$g.RegExp(${a.join(', ')})`;
      case 'Error': case 'TypeError': case 'RangeError': case 'ReferenceError': case 'ArgumentError': case 'SyntaxError': case 'EvalError': case 'URIError':
        return `new ${r.js}(${a.join(', ')})`;
    }
    if (a.length !== 1) this.fail(e.loc, `A conversion to ${name} takes one value.`, 1112);
    return `$$cast(${r.js}, ${a[0]})`;
  }

  private newExpr(e: Extract<Expr, { k: 'new' }>): string {
    const c = e.callee;
    if (c.k === 'typeapp') {
      const t = typeName(c.type);
      return `$$vec(${e.args.length ? this.expr(e.args[0]) : '0'}, ${defaultFor(t)})`;
    }
    let cls: string;
    if (c.k === 'id' && !this.scope.find(c.name)) {
      const r = this.resolveName(c.name, c.loc);
      if (r.kind === 'class' && r.cls?.isInterface) this.fail(c.loc, `${c.name} is an interface and cannot be created with new.`, 1114);
      cls = r.js;
    } else if (c.k === 'dot' && this.qualified(c)) cls = this.qualified(c)!.js;
    else cls = this.expr(c);
    return `new ${this.needsParens(cls) ? `(${cls})` : cls}(${this.args(e.args)})`;
  }
}

/** Compiles a movie's classes and frame scripts. */
export function compile(input: CompileInput, catalog: Catalog): Compiled {
  return new Compiler(catalog).compile(input);
}

/** Only checks one piece of code for syntax errors (the Actions panel while typing). */
export function syntaxCheck(source: string, file = ''): CompileError | null {
  try {
    parse(source, file);
    return null;
  } catch (e) {
    if (e instanceof SyntaxErr) return { file, line: e.line, col: e.col, code: e.code, message: e.message };
    return { file, line: 1, col: 1, code: 1093, message: String((e as Error)?.message ?? e) };
  }
}
