// The ActionScript 3 runtime's base: the root of every class, the movie (player) that code is
// running for, the helpers compiled code calls (type tests and conversions, method closures,
// Dictionary keys, array sorting with ActionScript's options), errors with Flash's numbers, and the
// registry of built-in definitions the compiler resolves names against.

import type { Animation, AnimTimeline } from '../../../shared/model';
import type { RenderEnv } from '../../anim/render';

// ---------------------------------------------------------------- the movie code runs for

/** What runtime classes need from the movie they belong to (the AS3 player provides it). */
export interface AS3Context {
  anim: Animation;
  /** Seconds since the movie started. */
  time: number;
  env: RenderEnv;
  stage: any;
  root: any;
  trace(text: string): void;
  /** An uncaught error in movie code. */
  error(e: unknown, where?: string): void;
  /** The class a library symbol's instances are made with (its linkage), or null for MovieClip / SimpleButton. */
  classForSymbol(sym: { id: string; kind: string }): Function | null;
  /** A timeline (or a button symbol) about to be given to the next object of class `cls`. */
  pushTimeline(t: { cls: Function; id: string; tl: AnimTimeline; symbol: string | null; kind: string }): void;
  dropTimeline(cls: Function): void;
  /** Timeline for a MovieClip being made (placed by a timeline, or a linked class), or null. */
  timelineFor(cls: Function): { id: string; tl: AnimTimeline; symbol: string | null; kind: string } | null;
  /** What the frame scripts of a timeline declare and run. */
  scriptsFor(id: string): { install(o: any): void; frames: Record<string, (o: any) => void>; buttons: Record<string, (o: any, e: any) => void> } | null;
  queueScript(clip: any): void;
  addBroadcast(obj: any, type: string): void;
  removeBroadcast(obj: any, type: string): void;
  addTimer(t: { next: number; fire(): void }): void;
  removeTimer(t: unknown): void;
  /** A URL as the movie can load it: an exhibit asset by name or id, or a web address. */
  resolveUrl(url: string): string | null;
  exhibit: Record<string, any>;
  mouse: { x: number; y: number; down: boolean };
  focus: any;
  setFocus(o: any): void;
  callbacks: Map<string, Function>;
  /** Storage key prefix for SharedObject. */
  storageKey: string;
  volume: number;
  sounds: Set<{ stop(): void }>;
  frameRate: number;
  setFrameRate(n: number): void;
  setCursor(c: string): void;
  /** Classes of this movie by full name (getDefinitionByName). */
  classes: Map<string, Function>;
  /** An ActionScript call that came back to the player (events from the browser): run it for this movie. */
  run<T>(fn: () => T, where?: string): T | undefined;
  open?(url: string, target: string): void;
  /** Sound of an exhibit asset (keyframe sounds). */
  sound?(asset: string): void;
  dragging: { obj: any; lockCenter: boolean; bounds: any; dx: number; dy: number } | null;
}

let current: AS3Context | null = null;

/** The movie whose code is running now. */
export function ctx(): AS3Context {
  if (!current) throw new Error('No ActionScript movie is running.');
  return current;
}

export function ctxOrNull(): AS3Context | null {
  return current;
}

/** Runs `fn` as code of movie `c` (nested calls keep the outer movie when they return). */
export function withCtx<T>(c: AS3Context, fn: () => T): T {
  const prev = current;
  current = c;
  try {
    return fn();
  } finally {
    current = prev;
  }
}

// ---------------------------------------------------------------- registry

/** Built-in definitions by full name (flash.display.Sprite, flash.utils.getTimer …). */
export const DEFS = new Map<string, unknown>();
/** The top level (trace, Math, int, Array …). */
export const GLOBALS = new Map<string, unknown>();

export function define(full: string, value: any) {
  DEFS.set(full, value);
  // Package functions (getTimer, navigateToURL …) are not classes.
  if (typeof value === 'function' && /^[a-z]/.test(full.slice(full.lastIndexOf('.') + 1))) {
    Object.defineProperty(value, '$$notClass', { value: true, configurable: true });
    return;
  }
  if (typeof value === 'function' && value.prototype) {
    try {
      Object.defineProperty(value, '$$fullName', { value: full, configurable: true });
    } catch {
      /* frozen built-ins */
    }
  }
}

export function defineGlobal(name: string, value: any) {
  GLOBALS.set(name, value);
}

// ---------------------------------------------------------------- the root class

/** Root of every ActionScript class here. */
export class AS3Object {
  toString(): string {
    return `[object ${className(this.constructor)}]`;
  }
}
Object.defineProperty(AS3Object, '$$fullName', { value: 'Object' });

export function className(c: any): string {
  if (!c) return 'null';
  const full = c.$$fullName as string | undefined;
  if (full) return full.slice(full.lastIndexOf('.') + 1);
  return c.name || 'Object';
}

/** Full name with :: before the class (as getQualifiedClassName gives it). */
export function qualifiedName(c: any): string {
  const full = (c?.$$fullName as string | undefined) ?? (c === Array ? 'Array' : c === Number ? 'Number' : c === String ? 'String' : c === Boolean ? 'Boolean' : c === Object ? 'Object' : c === Function ? 'Function' : c?.name ?? 'Object');
  const i = full.lastIndexOf('.');
  return i < 0 ? full : `${full.slice(0, i)}::${full.slice(i + 1)}`;
}

// ---------------------------------------------------------------- errors

export class AS3Error extends Error {
  errorID: number;
  constructor(message: unknown = '', id: unknown = 0) {
    super(String(message ?? ''));
    this.errorID = Number(id) || 0;
    this.name = className(new.target);
  }
  getStackTrace(): string {
    return this.stack ?? null!;
  }
  toString(): string {
    return this.message ? `${this.name}: ${this.message}` : this.name;
  }
}
Object.defineProperty(AS3Error, '$$fullName', { value: 'Error' });

const errClass = (name: string, full = name) => {
  const C = class extends AS3Error {};
  Object.defineProperty(C, 'name', { value: name });
  Object.defineProperty(C, '$$fullName', { value: full });
  return C;
};
export const ArgumentError = errClass('ArgumentError');
export const AS3TypeError = errClass('TypeError');
export const AS3RangeError = errClass('RangeError');
export const AS3ReferenceError = errClass('ReferenceError');
export const AS3SyntaxError = errClass('SyntaxError');
export const SecurityError = errClass('SecurityError');
export const DefinitionError = errClass('DefinitionError');
export const AS3EvalError = errClass('EvalError');
export const AS3URIError = errClass('URIError');
export const VerifyError = errClass('VerifyError');
export const UninitializedError = errClass('UninitializedError');
export const IOError = errClass('IOError', 'flash.errors.IOError');
export const EOFError = class extends IOError {};
Object.defineProperty(EOFError, '$$fullName', { value: 'flash.errors.EOFError' });
export const IllegalOperationError = errClass('IllegalOperationError', 'flash.errors.IllegalOperationError');
export const MemoryError = errClass('MemoryError', 'flash.errors.MemoryError');
export const ScriptTimeoutError = errClass('ScriptTimeoutError', 'flash.errors.ScriptTimeoutError');
export const StackOverflowError = errClass('StackOverflowError', 'flash.errors.StackOverflowError');

/** A JavaScript error as Flash would have reported it (#1009 for null objects …). */
export function asErr(e: unknown): unknown {
  if (!(e instanceof Error) || e instanceof AS3Error) return e;
  const msg = e.message ?? '';
  let C: typeof AS3Error = AS3Error, id = 0, text = msg;
  if (e instanceof TypeError) {
    C = AS3TypeError;
    if (/null|undefined/i.test(msg) && /propert|read|set|access/i.test(msg)) {
      id = 1009;
      text = 'Error #1009: Cannot access a property or method of a null object reference.';
    } else if (/is not a function/.test(msg)) {
      id = 1006;
      text = `Error #1006: ${msg.replace(/ is not a function.*/, '')} is not a function.`;
    } else if (/is not a constructor/.test(msg)) {
      id = 1007;
      text = 'Error #1007: Instantiation attempted on a non-constructor.';
    }
  } else if (e instanceof RangeError) {
    C = AS3RangeError;
    if (/call stack/i.test(msg)) {
      id = 1023;
      text = 'Error #1023: Stack overflow occurred.';
    }
  } else if (e instanceof ReferenceError) {
    C = AS3ReferenceError;
    id = 1065;
    text = `Error #1065: ${msg}`;
  } else if (e instanceof SyntaxError) C = AS3SyntaxError;
  const out = new C(text, id);
  out.stack = e.stack;
  (out as any).$$native = e;
  return out;
}

// ---------------------------------------------------------------- primitives as classes

/** int: a conversion function that is also a type (int.MAX_VALUE, x is int). */
export const AS3int = function int(v: unknown) {
  return Number(v) | 0;
} as any;
AS3int.MAX_VALUE = 2147483647;
AS3int.MIN_VALUE = -2147483648;
export const AS3uint = function uint(v: unknown) {
  return Number(v) >>> 0;
} as any;
AS3uint.MAX_VALUE = 4294967295;
AS3uint.MIN_VALUE = 0;

/** Class: the type of classes. */
export class AS3Class {}
/** Vector.<T>: vectors are arrays here. */
export class AS3Vector {
  static [Symbol.hasInstance](v: unknown) {
    return Array.isArray(v);
  }
}
/** Namespace and QName (kept so code that names them compiles). */
export class AS3Namespace extends AS3Object {
  constructor(public prefix: unknown = '', public uri: unknown = '') {
    super();
    if (uri === '' && prefix !== '') {
      this.uri = prefix;
      this.prefix = '';
    }
  }
  toString() {
    return String(this.uri);
  }
}
export class AS3QName extends AS3Object {
  constructor(public uri: unknown = '', public localName: unknown = '') {
    super();
  }
  toString() {
    return this.uri ? `${this.uri}::${this.localName}` : String(this.localName);
  }
}

/** Date with ActionScript's properties (fullYear, month, date, hours … and their UTC forms). */
export class AS3Date extends Date {
  constructor(...a: any[]) {
    // new Date("2024/01/02") and new Date(y, m, …) as in ActionScript.
    super(...(a as []));
  }
  get fullYear() { return this.getFullYear(); }
  set fullYear(v) { this.setFullYear(v); }
  get month() { return this.getMonth(); }
  set month(v) { this.setMonth(v); }
  get date() { return this.getDate(); }
  set date(v) { this.setDate(v); }
  get day() { return this.getDay(); }
  get hours() { return this.getHours(); }
  set hours(v) { this.setHours(v); }
  get minutes() { return this.getMinutes(); }
  set minutes(v) { this.setMinutes(v); }
  get seconds() { return this.getSeconds(); }
  set seconds(v) { this.setSeconds(v); }
  get milliseconds() { return this.getMilliseconds(); }
  set milliseconds(v) { this.setMilliseconds(v); }
  get time() { return this.getTime(); }
  set time(v) { this.setTime(v); }
  get timezoneOffset() { return this.getTimezoneOffset(); }
  get fullYearUTC() { return this.getUTCFullYear(); }
  set fullYearUTC(v) { this.setUTCFullYear(v); }
  get monthUTC() { return this.getUTCMonth(); }
  set monthUTC(v) { this.setUTCMonth(v); }
  get dateUTC() { return this.getUTCDate(); }
  set dateUTC(v) { this.setUTCDate(v); }
  get dayUTC() { return this.getUTCDay(); }
  get hoursUTC() { return this.getUTCHours(); }
  set hoursUTC(v) { this.setUTCHours(v); }
  get minutesUTC() { return this.getUTCMinutes(); }
  set minutesUTC(v) { this.setUTCMinutes(v); }
  get secondsUTC() { return this.getUTCSeconds(); }
  set secondsUTC(v) { this.setUTCSeconds(v); }
  get millisecondsUTC() { return this.getUTCMilliseconds(); }
  set millisecondsUTC(v) { this.setUTCMilliseconds(v); }
  toString() {
    // Flash: "Tue Feb 1 00:00:00 GMT-0800 2005"
    const d = this;
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const p = (n: number) => String(n).padStart(2, '0');
    const off = -d.getTimezoneOffset();
    const tz = `GMT${off >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}${p(Math.abs(off) % 60)}`;
    return `${days[d.getDay()]} ${months[d.getMonth()]} ${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${tz} ${d.getFullYear()}`;
  }
}
Object.defineProperty(AS3Date, '$$fullName', { value: 'Date' });

// ---------------------------------------------------------------- Dictionary

/** flash.utils.Dictionary: objects as keys (other keys are ordinary properties). */
export class Dictionary extends AS3Object {
  constructor(_weakKeys = false) {
    super();
    Object.defineProperty(this, '$$map', { value: new Map(), enumerable: false });
  }
  toJSON() {
    return Object.fromEntries(Object.entries(this));
  }
}
(Dictionary as any).$$dynamic = true;

const isObjKey = (k: unknown) => k !== null && (typeof k === 'object' || typeof k === 'function');

// ---------------------------------------------------------------- helpers for compiled code

const bound = new WeakMap<object, Map<string, Function>>();

/** obj.method as a value: bound to obj (and the same function each time, so it can be removed as a listener). */
function m(o: any, k: string): unknown {
  const v = o[k];
  if (typeof v !== 'function' || o === null || typeof o !== 'object') return v;
  if (Object.prototype.hasOwnProperty.call(o, k) || v.$$fullName || /^class[\s{]/.test(Function.prototype.toString.call(v))) return v;
  let map = bound.get(o);
  if (!map) bound.set(o, (map = new Map()));
  let b = map.get(k) as any;
  if (!b || b.$$orig !== v) {
    b = v.bind(o);
    b.$$orig = v;
    map.set(k, b);
  }
  return b;
}

function implementsIface(v: any, I: any): boolean {
  const seen = new Set<any>();
  const check = (list: any[] | undefined): boolean => {
    for (const x of list ?? []) {
      if (seen.has(x)) continue;
      seen.add(x);
      if (x === I || check(x.$$extends)) return true;
    }
    return false;
  };
  for (let c = v?.constructor; c && c !== Object; c = Object.getPrototypeOf(c)) if (check(c.$$impl)) return true;
  return false;
}

/** x is T */
export function is(v: any, T: any): boolean {
  if (T === null || T === undefined) throw new AS3TypeError('Error #1009: Cannot access a property or method of a null object reference.', 1009);
  switch (T) {
    case AS3int: return typeof v === 'number' && (v | 0) === v;
    case AS3uint: return typeof v === 'number' && v >>> 0 === v;
    case Number: return typeof v === 'number';
    case String: return typeof v === 'string';
    case Boolean: return typeof v === 'boolean';
    case Array: case AS3Vector: return Array.isArray(v);
    case Object: return v !== null && v !== undefined;
    case Function: return typeof v === 'function';
    case AS3Class: return typeof v === 'function' && !!v.prototype;
    case AS3Error: return v instanceof Error;
    case AS3TypeError: return v instanceof TypeError || v instanceof AS3TypeError;
    case AS3RangeError: return v instanceof RangeError || v instanceof AS3RangeError;
    case AS3ReferenceError: return v instanceof ReferenceError || v instanceof AS3ReferenceError;
    case AS3SyntaxError: return v instanceof SyntaxError || v instanceof AS3SyntaxError;
    case AS3Date: return v instanceof Date;
  }
  if (v === null || v === undefined) return false;
  if (T.$$interface) return implementsIface(v, T);
  if (typeof T !== 'function') throw new AS3TypeError('Error #1041: The right-hand side of operator must be a class.', 1041);
  return v instanceof T;
}

function as(v: any, T: any) {
  return is(v, T) ? v : null;
}

function describe(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'object') return qualifiedName((v as any).constructor) + '@' + ((v as any).$$id ??= Math.floor(Math.random() * 0xffffff).toString(16));
  return String(v);
}

/** Sprite(x): x itself when it is one, else a TypeError (#1034). */
function cast(T: any, v: any) {
  if (v === null || v === undefined) return null;
  if (is(v, T)) return v;
  throw new AS3TypeError(`Error #1034: Type Coercion failed: cannot convert ${describe(v)} to ${qualifiedName(T)}.`, 1034);
}

const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const toInt = (v: unknown) => Number(v) | 0;
const toUint = (v: unknown) => Number(v) >>> 0;
const toNumber = (v: unknown) => Number(v);
const toString = (v: unknown) => String(v);

function idx(o: any, k: any) {
  if (isObjKey(k) && o instanceof Dictionary) return (o as any).$$map.get(k);
  return o[k];
}
function setIdx(o: any, k: any, v: any) {
  if (isObjKey(k) && o instanceof Dictionary) (o as any).$$map.set(k, v);
  else o[k] = v;
  return v;
}
function updIdx(o: any, k: any, fn: (v: any) => any) {
  return setIdx(o, k, fn(idx(o, k)));
}
function del(o: any, k: any) {
  if (isObjKey(k) && o instanceof Dictionary) return (o as any).$$map.delete(k), true;
  return delete o[k];
}
function inOp(k: any, o: any) {
  if (o === null || o === undefined) throw new AS3TypeError('Error #1009: Cannot access a property or method of a null object reference.', 1009);
  if (o instanceof Dictionary && isObjKey(k)) return (o as any).$$map.has(k);
  if (typeof o !== 'object' && typeof o !== 'function') return false;
  return String(k) in o;
}

/** Names a for-in loop visits: dynamic properties (not a class's own fields or the runtime's insides). */
function keys(o: any): any[] {
  if (o === null || o === undefined || typeof o !== 'object') return [];
  if (Array.isArray(o)) return Object.keys(o);
  if (o instanceof XMLList) return o.$$items.map((_: unknown, i: number) => String(i));
  const out: any[] = [];
  if (o instanceof AS3Object) {
    const fixed = new Set<string>();
    for (let c = o.constructor as any; c && c !== AS3Object; c = Object.getPrototypeOf(c)) for (const f of c.$$fieldNames ?? []) fixed.add(f);
    for (const k of Object.keys(o)) if (!k.startsWith('_') && !k.startsWith('$$') && !fixed.has(k)) out.push(k);
    if (o instanceof Dictionary) out.push(...(o as any).$$map.keys());
    return out;
  }
  for (const k in o) out.push(k);
  return out;
}

function values(o: any): any[] {
  if (o === null || o === undefined || typeof o !== 'object') return [];
  if (Array.isArray(o)) return [...o];
  if (o instanceof XMLList) return [...o.$$items];
  return keys(o).map((k) => idx(o, k));
}

// Array methods ActionScript has (sort with options, sortOn, insertAt, removeAt).
const CI = 1, DESC = 2, UNIQUE = 4, INDEXED = 8, NUMERIC = 16;

function compareWith(opts: number): (a: any, b: any) => number {
  return (a, b) => {
    let r: number;
    if (opts & NUMERIC) r = Number(a) - Number(b);
    else {
      let x = a === undefined ? '\uffff' : String(a), y = b === undefined ? '\uffff' : String(b);
      if (opts & CI) {
        x = x.toLowerCase();
        y = y.toLowerCase();
      }
      r = x < y ? -1 : x > y ? 1 : 0;
    }
    if (Number.isNaN(r)) r = 0;
    return opts & DESC ? -r : r;
  };
}

function finishSort(a: any[], cmp: (x: any, y: any) => number, opts: number) {
  const order = a.map((_, i) => i).sort((i, j) => cmp(a[i], a[j]) || i - j);
  if (opts & UNIQUE) for (let i = 1; i < order.length; i++) if (cmp(a[order[i - 1]], a[order[i]]) === 0) return 0;
  if (opts & INDEXED) return order;
  const copy = order.map((i) => a[i]);
  for (let i = 0; i < copy.length; i++) a[i] = copy[i];
  return a;
}

const arr = {
  sort(a: any, ...args: any[]) {
    if (!Array.isArray(a)) return a.sort(...args);
    let fn: ((x: any, y: any) => number) | null = null, opts = 0;
    if (typeof args[0] === 'function') {
      fn = args[0];
      opts = Number(args[1]) || 0;
    } else opts = Number(args[0]) || 0;
    const base = fn ? (x: any, y: any) => Number(fn!(x, y)) || 0 : compareWith(opts);
    const cmp = fn && opts & DESC ? (x: any, y: any) => -base(x, y) : base;
    return finishSort(a, cmp, opts);
  },
  sortOn(a: any, names: any, options: any = 0) {
    if (!Array.isArray(a)) return a.sortOn(names, options);
    const fields: string[] = Array.isArray(names) ? names.map(String) : [String(names)];
    const opts: number[] = Array.isArray(options) ? options.map(Number) : fields.map(() => Number(options) || 0);
    const cmps = fields.map((_, i) => compareWith(opts[i] ?? opts[0] ?? 0));
    const cmp = (x: any, y: any) => {
      for (let i = 0; i < fields.length; i++) {
        const r = cmps[i](x?.[fields[i]], y?.[fields[i]]);
        if (r) return r;
      }
      return 0;
    };
    return finishSort(a, cmp, opts[0] ?? 0);
  },
  insertAt(a: any, i: number, v: unknown) {
    if (!Array.isArray(a)) return a.insertAt(i, v);
    a.splice(i < 0 ? Math.max(0, a.length + i) : i, 0, v);
  },
  removeAt(a: any, i: number) {
    if (!Array.isArray(a)) return a.removeAt(i);
    return a.splice(i < 0 ? a.length + i : i, 1)[0];
  },
};

function vec(n: unknown, def: unknown) {
  const len = Math.max(0, Number(n) | 0);
  return new Array(len).fill(def);
}

function toVector(a: unknown) {
  if (a === null || a === undefined) return null;
  if (Array.isArray(a)) return [...a];
  if (typeof (a as any).length === 'number') return Array.from(a as ArrayLike<unknown>);
  throw new AS3TypeError(`Error #1034: Type Coercion failed: cannot convert ${describe(a)} to Vector.`, 1034);
}

/** RegExp with ActionScript's extras: the x flag (spaces and # comments ignored) and (?P<name>…). */
function regex(pattern: string, flags: string): RegExp {
  let p = pattern;
  if (flags.includes('x')) {
    let out = '', cls = false;
    for (let i = 0; i < p.length; i++) {
      const c = p[i];
      if (c === '\\') {
        out += c + (p[i + 1] ?? '');
        i++;
        continue;
      }
      if (c === '[') cls = true;
      else if (c === ']') cls = false;
      if (!cls && /\s/.test(c)) continue;
      if (!cls && c === '#') {
        while (i < p.length && p[i] !== '\n') i++;
        continue;
      }
      out += c;
    }
    p = out;
  }
  p = p.replace(/\(\?P<([A-Za-z_]\w*)>/g, '(?<$1>').replace(/\(\?P=([A-Za-z_]\w*)\)/g, '\\k<$1>');
  return new RegExp(p, flags.replace(/x/g, ''));
}

function typeOf(v: unknown): string {
  if (v instanceof XML || v instanceof XMLList) return 'xml';
  return typeof v;
}

// ---------------------------------------------------------------- classes of the movie

/** After a compiled class: its name, interfaces, fields; and accessors completed from the base. */
function def(C: any, full: string, info: { dynamic: boolean; impl: any[]; fieldNames: string[]; fields?: (o: any) => void }) {
  Object.defineProperty(C, '$$fullName', { value: full, configurable: true });
  C.$$impl = info.impl;
  C.$$dynamic = info.dynamic;
  C.$$fieldNames = info.fieldNames;
  if (info.fields) Object.defineProperty(C, '$$fields', { value: info.fields, configurable: true });
  Object.defineProperty(C, '$$user', { value: true });
  // A getter overridden alone keeps the base class's setter (and the other way round).
  for (const target of [C.prototype, C]) {
    for (const k of Object.getOwnPropertyNames(target)) {
      const d = Object.getOwnPropertyDescriptor(target, k)!;
      if (!d.get && !d.set) continue;
      if (d.get && d.set) continue;
      let up = Object.getPrototypeOf(target), found: PropertyDescriptor | undefined;
      while (up && !found) {
        const x = Object.getOwnPropertyDescriptor(up, k);
        if (x) found = x;
        up = Object.getPrototypeOf(up);
      }
      if (found && (found.get || found.set)) Object.defineProperty(target, k, { get: d.get ?? found.get, set: d.set ?? found.set, configurable: true, enumerable: false });
    }
  }
  ctxOrNull()?.classes.set(full, C);
}

/** Fields of every movie class of an object, set before its constructor bodies run (most derived first, as Flash does). */
function initFields(o: any, _C: unknown) {
  if (o.$$fieldsDone) return;
  Object.defineProperty(o, '$$fieldsDone', { value: true });
  for (let c = o.constructor; c && c !== AS3Object && c !== Object; c = Object.getPrototypeOf(c)) {
    if (Object.prototype.hasOwnProperty.call(c, '$$fields')) c.$$fields(o);
  }
}

function iface(full: string, exts: any[]) {
  const I = function () {
    throw new AS3TypeError(`Error #1001: ${full} is an interface.`);
  } as any;
  I.$$interface = true;
  I.$$extends = exts;
  Object.defineProperty(I, '$$fullName', { value: full });
  return I;
}

// ---------------------------------------------------------------- XML (the small part of E4X that loaders use)

export class XML extends AS3Object {
  $$node: Element | null = null;
  $$text: string | null = null;
  constructor(source: unknown = '') {
    super();
    if (source instanceof XML) {
      this.$$node = source.$$node;
      this.$$text = source.$$text;
      return proxyXml(this);
    }
    if (source && typeof source === 'object' && (source as any).nodeType === 1) {
      this.$$node = source as Element;
      return proxyXml(this);
    }
    const s = String(source ?? '').trim();
    if (s.startsWith('<')) {
      const doc = new DOMParser().parseFromString(s, 'application/xml');
      const err = doc.getElementsByTagName('parsererror')[0];
      if (err) throw new AS3TypeError('Error #1090: XML parser failure: element is malformed.', 1090);
      this.$$node = doc.documentElement;
    } else this.$$text = s;
    return proxyXml(this);
  }
  name(): string {
    return this.$$node?.nodeName ?? '';
  }
  localName(): string {
    return this.$$node?.localName ?? '';
  }
  attribute(n: string): string {
    return this.$$node?.getAttribute(String(n)) ?? '';
  }
  attributes(): XMLList {
    const n = this.$$node;
    return new XMLList(n ? [...n.attributes].map((a) => a.value) : []);
  }
  children(): XMLList {
    const n = this.$$node;
    if (!n) return new XMLList([]);
    return new XMLList([...n.childNodes].filter((c) => c.nodeType === 1 || (c.nodeType === 3 && c.nodeValue!.trim())).map((c) => (c.nodeType === 1 ? new XML(c) : c.nodeValue!.trim())));
  }
  child(n: string): XMLList {
    const el = this.$$node;
    if (!el) return new XMLList([]);
    return new XMLList([...el.children].filter((c) => n === '*' || c.nodeName === n).map((c) => new XML(c)));
  }
  elements(n = '*'): XMLList {
    return this.child(n);
  }
  descendants(n = '*'): XMLList {
    const el = this.$$node;
    if (!el) return new XMLList([]);
    return new XMLList([...el.getElementsByTagName(n)].map((c) => new XML(c)));
  }
  text(): XMLList {
    const el = this.$$node;
    if (!el) return new XMLList(this.$$text ? [this.$$text] : []);
    return new XMLList([...el.childNodes].filter((c) => c.nodeType === 3 || c.nodeType === 4).map((c) => c.nodeValue ?? ''));
  }
  hasSimpleContent(): boolean {
    return !this.$$node || this.$$node.children.length === 0;
  }
  hasComplexContent(): boolean {
    return !this.hasSimpleContent();
  }
  length(): number {
    return 1;
  }
  parent(): XML | undefined {
    const p = this.$$node?.parentElement;
    return p ? new XML(p) : undefined;
  }
  toXMLString(): string {
    return this.$$node ? new XMLSerializer().serializeToString(this.$$node) : String(this.$$text ?? '');
  }
  toString(): string {
    if (!this.$$node) return String(this.$$text ?? '');
    return this.hasSimpleContent() ? this.$$node.textContent ?? '' : this.toXMLString();
  }
  valueOf(): string {
    return this.toString();
  }
}

export class XMLList extends AS3Object {
  $$items: any[];
  constructor(items: unknown = []) {
    super();
    this.$$items = Array.isArray(items) ? items : items instanceof XMLList ? [...items.$$items] : items === '' || items === null || items === undefined ? [] : [new XML(items)];
    return proxyList(this);
  }
  length(): number {
    return this.$$items.length;
  }
  toString(): string {
    if (this.$$items.length === 1) return String(this.$$items[0]);
    return this.$$items.map((x) => (x instanceof XML ? x.toXMLString() : String(x))).join('\n');
  }
  toXMLString(): string {
    return this.$$items.map((x) => (x instanceof XML ? x.toXMLString() : String(x))).join('\n');
  }
  valueOf(): string {
    return this.toString();
  }
  child(n: string): XMLList {
    return new XMLList(this.$$items.flatMap((x) => (x instanceof XML ? x.child(n).$$items : [])));
  }
  children(): XMLList {
    return new XMLList(this.$$items.flatMap((x) => (x instanceof XML ? x.children().$$items : [])));
  }
  attribute(n: string): XMLList {
    return new XMLList(this.$$items.filter((x) => x instanceof XML).map((x) => x.attribute(n)));
  }
  text(): XMLList {
    return new XMLList(this.$$items.flatMap((x) => (x instanceof XML ? x.text().$$items : [x])));
  }
  descendants(n = '*'): XMLList {
    return new XMLList(this.$$items.flatMap((x) => (x instanceof XML ? x.descendants(n).$$items : [])));
  }
}

const XML_OWN = new Set(Object.getOwnPropertyNames(XML.prototype));
const LIST_OWN = new Set(Object.getOwnPropertyNames(XMLList.prototype));

function proxyXml(x: XML): any {
  return new Proxy(x, {
    get(t, k, r) {
      if (typeof k !== 'string' || k in t || XML_OWN.has(k) || k.startsWith('$$')) return Reflect.get(t, k, r);
      return t.child(k);
    },
  });
}

function proxyList(l: XMLList): any {
  return new Proxy(l, {
    get(t, k, r) {
      if (typeof k !== 'string' || k in t || LIST_OWN.has(k) || k.startsWith('$$')) return Reflect.get(t, k, r);
      if (/^\d+$/.test(k)) return t.$$items[Number(k)];
      return t.child(k);
    },
  });
}

function xattr(o: any, name: string): unknown {
  if (o instanceof XML) return o.attribute(name);
  if (o instanceof XMLList) return o.attribute(name);
  throw new AS3TypeError('Error #1009: Cannot access a property or method of a null object reference.', 1009);
}
function xsetAttr(o: any, name: string, v: unknown) {
  if (o instanceof XML && o.$$node) o.$$node.setAttribute(name, String(v));
  return v;
}
function xdesc(o: any, name: string) {
  if (o instanceof XML || o instanceof XMLList) return o.descendants(name);
  return new XMLList([]);
}

// ---------------------------------------------------------------- helpers handed to compiled code

export const HELPERS = {
  m, is, as, cast, str, toInt, toUint, toNumber, toString, idx, setIdx, updIdx, del, inOp, keys, values, arr, vec, toVector,
  xattr, xsetAttr, xdesc, asErr, initFields, def, iface, regex, typeOf, superGet: null,
};

// ---------------------------------------------------------------- the top level

function trace(...a: unknown[]) {
  const c = ctxOrNull();
  const text = a.map((x) => (x === undefined ? 'undefined' : x === null ? 'null' : String(x))).join(' ');
  if (c) c.trace(text);
  else console.info(text);
}

defineGlobal('trace', trace);
defineGlobal('Math', Math);
defineGlobal('JSON', JSON);
defineGlobal('int', AS3int);
defineGlobal('uint', AS3uint);
defineGlobal('Number', Number);
defineGlobal('String', String);
defineGlobal('Boolean', Boolean);
defineGlobal('Object', Object);
defineGlobal('Function', Function);
defineGlobal('Array', Array);
defineGlobal('Date', AS3Date);
defineGlobal('RegExp', RegExp);
defineGlobal('Class', AS3Class);
defineGlobal('Vector', AS3Vector);
defineGlobal('XML', XML);
defineGlobal('XMLList', XMLList);
defineGlobal('Namespace', AS3Namespace);
defineGlobal('QName', AS3QName);
defineGlobal('Error', AS3Error);
defineGlobal('ArgumentError', ArgumentError);
defineGlobal('TypeError', AS3TypeError);
defineGlobal('RangeError', AS3RangeError);
defineGlobal('ReferenceError', AS3ReferenceError);
defineGlobal('SyntaxError', AS3SyntaxError);
defineGlobal('SecurityError', SecurityError);
defineGlobal('DefinitionError', DefinitionError);
defineGlobal('EvalError', AS3EvalError);
defineGlobal('URIError', AS3URIError);
defineGlobal('VerifyError', VerifyError);
defineGlobal('UninitializedError', UninitializedError);
defineGlobal('isNaN', (v: unknown) => Number.isNaN(Number(v)));
defineGlobal('isFinite', (v: unknown) => Number.isFinite(Number(v)));
defineGlobal('parseInt', (s: unknown, radix?: number) => parseInt(String(s), radix || undefined));
defineGlobal('parseFloat', (s: unknown) => parseFloat(String(s)));
defineGlobal('escape', (s: unknown) => escape(String(s)));
defineGlobal('unescape', (s: unknown) => unescape(String(s)));
defineGlobal('encodeURI', (s: unknown) => encodeURI(String(s)));
defineGlobal('encodeURIComponent', (s: unknown) => encodeURIComponent(String(s)));
defineGlobal('decodeURI', (s: unknown) => decodeURI(String(s)));
defineGlobal('decodeURIComponent', (s: unknown) => decodeURIComponent(String(s)));
defineGlobal('isXMLName', (s: unknown) => /^[A-Za-z_][\w.-]*$/.test(String(s)));
for (const f of ['isNaN', 'isFinite', 'parseInt', 'parseFloat', 'escape', 'unescape', 'encodeURI', 'encodeURIComponent', 'decodeURI', 'decodeURIComponent', 'isXMLName', 'trace']) {
  const fn = GLOBALS.get(f) as any;
  Object.defineProperty(fn, '$$notClass', { value: true });
}
define('flash.errors.IOError', IOError);
define('flash.errors.EOFError', EOFError);
define('flash.errors.IllegalOperationError', IllegalOperationError);
define('flash.errors.MemoryError', MemoryError);
define('flash.errors.ScriptTimeoutError', ScriptTimeoutError);
define('flash.errors.StackOverflowError', StackOverflowError);
define('flash.utils.Dictionary', Dictionary);

/** The exhibit bridge, the same as in JavaScript frame scripts: exhibit.emit('done') … */
const exhibitProxy = new Proxy({} as Record<string, unknown>, {
  get(_t, k) {
    const c = ctxOrNull();
    return c ? c.exhibit[k as string] : undefined;
  },
});
defineGlobal('exhibit', exhibitProxy);
