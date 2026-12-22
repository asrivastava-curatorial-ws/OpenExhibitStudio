// flash.utils (Timer, getTimer, timeouts, ByteArray, class lookups), flash.media (Sound),
// flash.net (URLRequest, URLLoader, SharedObject, navigateToURL), flash.ui (Keyboard, Mouse,
// Multitouch), flash.system (System, Capabilities, fscommand) and flash.external
// (ExternalInterface, which reaches the exhibit).

import { AS3Error, AS3Object, ArgumentError, DefinitionError, EOFError, IOError, className, ctx, ctxOrNull, define, qualifiedName, type AS3Context, GLOBALS, DEFS } from './core';
import { ErrorEvent, Event, EventDispatcher, IOErrorEvent, ProgressEvent, TimerEvent, HTTPStatusEvent, props } from './events';

// ---------------------------------------------------------------- time

function getTimer(): number {
  const c = ctxOrNull();
  return c ? Math.round(c.time * 1000) : Math.round(performance.now());
}

export class Timer extends EventDispatcher {
  _delay: number;
  _repeat: number;
  _count = 0;
  _running = false;
  _entry: { next: number; fire(): void } | null = null;
  _c: AS3Context | null;
  constructor(delay: unknown, repeatCount: unknown = 0) {
    super();
    const d = Number(delay);
    if (!(d >= 0) || !Number.isFinite(d)) throw new AS3Error('Error #2066: The Timer delay specified is out of range.', 2066);
    this._delay = d;
    this._repeat = Math.max(0, Number(repeatCount) | 0);
    this._c = ctxOrNull();
  }
  get delay() { return this._delay; }
  set delay(v: number) {
    this._delay = Math.max(0, Number(v));
    if (this._running && this._entry && this._c) this._entry.next = this._c.time + this._delay / 1000;
  }
  get repeatCount() { return this._repeat; }
  set repeatCount(v: number) {
    this._repeat = Math.max(0, Number(v) | 0);
    if (this._repeat && this._count >= this._repeat) this.stop();
  }
  get currentCount() { return this._count; }
  get running() { return this._running; }
  start() {
    const c = this._c ?? ctxOrNull();
    if (this._running || !c) return;
    this._c = c;
    this._running = true;
    const self = this;
    this._entry = {
      next: c.time + Math.max(this._delay, 1) / 1000,
      fire() {
        self._count++;
        self.dispatchEvent(new TimerEvent(TimerEvent.TIMER));
        if (self._repeat && self._count >= self._repeat) {
          self.stop();
          self.dispatchEvent(new TimerEvent(TimerEvent.TIMER_COMPLETE));
        } else if (self._entry) self._entry.next += Math.max(self._delay, 1) / 1000;
      },
    };
    c.addTimer(this._entry);
  }
  stop() {
    this._running = false;
    if (this._entry && this._c) this._c.removeTimer(this._entry);
    this._entry = null;
  }
  reset() {
    this.stop();
    this._count = 0;
  }
}

const timeouts = new Map<number, { entry: { next: number; fire(): void }; c: AS3Context }>();
let timeoutIds = 0;

function later(fn: unknown, delay: unknown, args: unknown[], repeat: boolean): number {
  const c = ctx();
  const id = ++timeoutIds;
  const d = Math.max(1, Number(delay) || 0) / 1000;
  const entry = {
    next: c.time + d,
    fire() {
      if (!repeat) timeouts.delete(id);
      else entry.next += d;
      if (!repeat) c.removeTimer(entry);
      (fn as Function).apply(null, args);
    },
  };
  timeouts.set(id, { entry, c });
  c.addTimer(entry);
  return id;
}

function clearLater(id: unknown) {
  const t = timeouts.get(Number(id));
  if (!t) return;
  t.c.removeTimer(t.entry);
  timeouts.delete(Number(id));
}

// ---------------------------------------------------------------- ByteArray

export class Endian extends AS3Object {
  static BIG_ENDIAN = 'bigEndian';
  static LITTLE_ENDIAN = 'littleEndian';
}

export class ByteArray extends AS3Object {
  _buf = new Uint8Array(64);
  _len = 0;
  _pos = 0;
  _endian = 'bigEndian';
  static defaultObjectEncoding = 3;
  get length() { return this._len; }
  set length(v: number) {
    const n = Math.max(0, Number(v) | 0);
    this.ensure(n);
    if (n > this._len) this._buf.fill(0, this._len, n);
    this._len = n;
    this._pos = Math.min(this._pos, n);
  }
  get position() { return this._pos; }
  set position(v: number) { this._pos = Math.max(0, Number(v) | 0); }
  get bytesAvailable() { return Math.max(0, this._len - this._pos); }
  get endian() { return this._endian; }
  set endian(v: string) { this._endian = v === 'littleEndian' ? 'littleEndian' : 'bigEndian'; }
  get objectEncoding() { return 3; }
  set objectEncoding(_v: number) {}
  private ensure(n: number) {
    if (n <= this._buf.length) return;
    const b = new Uint8Array(Math.max(n, this._buf.length * 2));
    b.set(this._buf.subarray(0, this._len));
    this._buf = b;
  }
  private view(n: number, write: boolean): DataView {
    if (write) {
      this.ensure(this._pos + n);
      this._len = Math.max(this._len, this._pos + n);
    } else if (this._pos + n > this._len) throw new EOFError('Error #2030: End of file was encountered.', 2030);
    const v = new DataView(this._buf.buffer, this._pos, n);
    this._pos += n;
    return v;
  }
  private le() { return this._endian === 'littleEndian'; }
  writeByte(v: unknown) { this.view(1, true).setInt8(0, Number(v)); }
  writeBoolean(v: unknown) { this.view(1, true).setUint8(0, v ? 1 : 0); }
  writeShort(v: unknown) { this.view(2, true).setInt16(0, Number(v), this.le()); }
  writeInt(v: unknown) { this.view(4, true).setInt32(0, Number(v) | 0, this.le()); }
  writeUnsignedInt(v: unknown) { this.view(4, true).setUint32(0, Number(v) >>> 0, this.le()); }
  writeFloat(v: unknown) { this.view(4, true).setFloat32(0, Number(v), this.le()); }
  writeDouble(v: unknown) { this.view(8, true).setFloat64(0, Number(v), this.le()); }
  writeUTFBytes(s: unknown) {
    const b = new TextEncoder().encode(String(s));
    this.ensure(this._pos + b.length);
    this._buf.set(b, this._pos);
    this._pos += b.length;
    this._len = Math.max(this._len, this._pos);
  }
  writeUTF(s: unknown) {
    const b = new TextEncoder().encode(String(s));
    if (b.length > 65535) throw new RangeError('Error #2006: The supplied index is out of bounds.');
    this.writeShort(b.length);
    this.writeUTFBytes(s);
  }
  writeMultiByte(s: unknown, _charset: unknown) { this.writeUTFBytes(s); }
  writeBytes(src: ByteArray, offset: unknown = 0, length: unknown = 0) {
    const o = Number(offset) | 0;
    const l = Number(length) | 0 || src._len - o;
    const b = src._buf.slice(o, o + l);
    this.ensure(this._pos + b.length);
    this._buf.set(b, this._pos);
    this._pos += b.length;
    this._len = Math.max(this._len, this._pos);
  }
  writeObject(o: unknown) { this.writeUTF(JSON.stringify(o)); }
  readByte() { return this.view(1, false).getInt8(0); }
  readUnsignedByte() { return this.view(1, false).getUint8(0); }
  readBoolean() { return this.view(1, false).getUint8(0) !== 0; }
  readShort() { return this.view(2, false).getInt16(0, this.le()); }
  readUnsignedShort() { return this.view(2, false).getUint16(0, this.le()); }
  readInt() { return this.view(4, false).getInt32(0, this.le()); }
  readUnsignedInt() { return this.view(4, false).getUint32(0, this.le()); }
  readFloat() { return this.view(4, false).getFloat32(0, this.le()); }
  readDouble() { return this.view(8, false).getFloat64(0, this.le()); }
  readUTFBytes(n: unknown) {
    const l = Number(n) | 0;
    if (this._pos + l > this._len) throw new EOFError('Error #2030: End of file was encountered.', 2030);
    const s = new TextDecoder().decode(this._buf.subarray(this._pos, this._pos + l));
    this._pos += l;
    return s;
  }
  readUTF() { return this.readUTFBytes(this.readUnsignedShort()); }
  readMultiByte(n: unknown, _charset: unknown) { return this.readUTFBytes(n); }
  readBytes(dest: ByteArray, offset: unknown = 0, length: unknown = 0) {
    const l = Number(length) | 0 || this.bytesAvailable;
    if (this._pos + l > this._len) throw new EOFError('Error #2030: End of file was encountered.', 2030);
    const save = dest._pos;
    dest._pos = Number(offset) | 0;
    const tmp = new ByteArray();
    tmp._buf = this._buf.slice(this._pos, this._pos + l);
    tmp._len = l;
    dest.writeBytes(tmp);
    dest._pos = save;
    this._pos += l;
  }
  readObject() { return JSON.parse(this.readUTF()); }
  clear() { this._len = 0; this._pos = 0; }
  compress(_alg: unknown = 'zlib') {}
  uncompress(_alg: unknown = 'zlib') {}
  deflate() {}
  inflate() {}
  toString() { return new TextDecoder().decode(this._buf.subarray(0, this._len)); }
}

// ---------------------------------------------------------------- class lookups

function findDefinition(name: unknown): unknown {
  const n = String(name).replace('::', '.');
  const c = ctxOrNull();
  const mine = c?.classes.get(n);
  if (mine) return mine;
  if (c) for (const [full, cls] of c.classes) if (full.split('.').pop() === n) return cls;
  if (DEFS.has(n)) return DEFS.get(n);
  if (GLOBALS.has(n)) return GLOBALS.get(n);
  throw new AS3Error(`Error #1065: Variable ${n} is not defined.`, 1065);
}

function getQualifiedClassName(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return Number.isInteger(v) && (v | 0) === v ? 'int' : 'Number';
  if (typeof v === 'string') return 'String';
  if (typeof v === 'boolean') return 'Boolean';
  if (Array.isArray(v)) return 'Array';
  if (typeof v === 'function' && (v as any).prototype) return qualifiedName(v);
  if (typeof v === 'function') return 'builtin.as$0::MethodClosure';
  return qualifiedName((v as any).constructor);
}

function getQualifiedSuperclassName(v: unknown): string | null {
  const c = typeof v === 'function' ? v : (v as any)?.constructor;
  const p = c ? Object.getPrototypeOf(c) : null;
  if (!p || p === Function.prototype) return c === Object ? null : 'Object';
  return qualifiedName(p);
}

function describeType(v: unknown) {
  return `<type name="${getQualifiedClassName(v)}" base="${getQualifiedSuperclassName(v) ?? ''}"/>`;
}

// ---------------------------------------------------------------- sound

export class SoundTransform extends AS3Object {
  volume: number;
  pan: number;
  leftToLeft = 1;
  leftToRight = 0;
  rightToLeft = 0;
  rightToRight = 1;
  constructor(vol: unknown = 1, panning: unknown = 0) {
    super();
    this.volume = Number(vol);
    this.pan = Number(panning);
  }
}

export class SoundMixer extends AS3Object {
  static _transform = new SoundTransform();
  static get soundTransform() { return SoundMixer._transform; }
  static set soundTransform(v: SoundTransform) {
    SoundMixer._transform = v;
    const c = ctxOrNull();
    if (c) c.volume = Math.max(0, Number(v?.volume ?? 1));
  }
  static stopAll() {
    const c = ctxOrNull();
    if (!c) return;
    for (const s of [...c.sounds]) s.stop();
  }
  static computeSpectrum(out: unknown) {
    if (out && typeof (out as any).length === 'number') (out as any).length = 0;
  }
  static areSoundsInaccessible() {
    return false;
  }
  static get bufferTime() { return 0; }
  static set bufferTime(_v: number) {}
}

export class SoundChannel extends EventDispatcher {
  _el: HTMLAudioElement | null;
  _transform: SoundTransform;
  _loopsLeft: number;
  _c: AS3Context | null;
  _stopped = false;
  constructor(el: HTMLAudioElement | null = null, loops = 0, t: SoundTransform | null = null) {
    super();
    this._el = el;
    this._loopsLeft = loops;
    this._transform = t ?? new SoundTransform();
    this._c = ctxOrNull();
    if (el) {
      el.addEventListener('ended', () => {
        if (this._stopped) return;
        if (this._loopsLeft > 0) {
          this._loopsLeft--;
          el.currentTime = 0;
          el.play().catch(() => {});
          return;
        }
        this._c?.sounds.delete(this);
        this._c?.run(() => this.dispatchEvent(new Event(Event.SOUND_COMPLETE)), 'soundComplete');
      });
    }
  }
  get position() { return this._el ? this._el.currentTime * 1000 : 0; }
  get leftPeak() { return this._el && !this._el.paused ? 0.5 : 0; }
  get rightPeak() { return this.leftPeak; }
  get soundTransform() { return this._transform; }
  set soundTransform(v: SoundTransform) {
    this._transform = v;
    if (this._el) this._el.volume = Math.max(0, Math.min(1, Number(v?.volume ?? 1) * (this._c?.volume ?? 1)));
  }
  stop() {
    this._stopped = true;
    this._el?.pause();
    this._c?.sounds.delete(this);
  }
}

export class Sound extends EventDispatcher {
  _src: string | null = null;
  _url = '';
  _length = 0;
  _loaded = false;
  _c: AS3Context | null;
  constructor(stream: unknown = null, _context: unknown = null) {
    super();
    this._c = ctxOrNull();
    if (stream) this.load(stream);
  }
  get url() { return this._url; }
  get length() { return this._length; }
  get bytesLoaded() { return this._loaded ? 1 : 0; }
  get bytesTotal() { return 1; }
  get isBuffering() { return !this._loaded; }
  get id3() { return {}; }
  load(stream: unknown, _context: unknown = null) {
    const url = String((stream as any)?.url ?? stream ?? '');
    this._url = url;
    const c = this._c ?? ctxOrNull();
    this._src = c?.resolveUrl(url) ?? null;
    if (!this._src) {
      setTimeout(() => c?.run(() => this.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, `Error #2032: Stream Error. URL: ${url}`, 2032))), 0);
      return;
    }
    const probe = new Audio();
    probe.preload = 'metadata';
    probe.addEventListener('loadedmetadata', () => {
      this._length = Number.isFinite(probe.duration) ? probe.duration * 1000 : 0;
      this._loaded = true;
      c?.run(() => {
        this.dispatchEvent(new Event(Event.OPEN));
        this.dispatchEvent(new Event(Event.COMPLETE));
      });
    });
    probe.addEventListener('error', () => c?.run(() => this.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, `Error #2032: Stream Error. URL: ${url}`, 2032))));
    probe.src = this._src;
  }
  play(startTime: unknown = 0, loops: unknown = 0, t: unknown = null): SoundChannel | null {
    const c = this._c ?? ctxOrNull();
    if (!this._src) return null;
    const el = new Audio(this._src);
    const st = t instanceof SoundTransform ? t : new SoundTransform();
    el.volume = Math.max(0, Math.min(1, st.volume * (c?.volume ?? 1)));
    el.currentTime = Math.max(0, Number(startTime) / 1000);
    el.play().catch(() => {});
    const ch = new SoundChannel(el, Math.max(0, Number(loops) | 0), st);
    c?.sounds.add(ch);
    return ch;
  }
  close() {}
  extract(_target: unknown, _length: unknown, _start: unknown = -1) {
    return 0;
  }
}

export class SoundLoaderContext extends AS3Object {
  constructor(public bufferTime = 1000, public checkPolicyFile = false) {
    super();
  }
}

// ---------------------------------------------------------------- net

export class URLRequest extends AS3Object {
  url: string;
  method = 'GET';
  data: unknown = null;
  contentType: string | null = null;
  requestHeaders: unknown[] = [];
  constructor(url: unknown = null) {
    super();
    this.url = url === null || url === undefined ? '' : String(url);
  }
}

export class URLRequestMethod extends AS3Object {
  static GET = 'GET';
  static POST = 'POST';
  static PUT = 'PUT';
  static DELETE = 'DELETE';
  static HEAD = 'HEAD';
  static OPTIONS = 'OPTIONS';
}

export class URLRequestHeader extends AS3Object {
  constructor(public name = '', public value = '') {
    super();
  }
}

export class URLLoaderDataFormat extends AS3Object {
  static BINARY = 'binary';
  static TEXT = 'text';
  static VARIABLES = 'variables';
}

export class URLVariables extends AS3Object {
  constructor(source: unknown = null) {
    super();
    if (source) this.decode(String(source));
  }
  decode(s: string) {
    for (const part of s.split('&')) {
      if (!part) continue;
      const [k, v = ''] = part.split('=');
      (this as any)[decodeURIComponent(k.replace(/\+/g, ' '))] = decodeURIComponent(v.replace(/\+/g, ' '));
    }
  }
  toString() {
    return Object.keys(this).filter((k) => !k.startsWith('_') && !k.startsWith('$$')).map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String((this as any)[k]))}`).join('&');
  }
}
(URLVariables as any).$$dynamic = true;

export class URLLoader extends EventDispatcher {
  data: unknown = undefined;
  dataFormat = 'text';
  bytesLoaded = 0;
  bytesTotal = 0;
  _abort: AbortController | null = null;
  _c: AS3Context | null;
  constructor(request: unknown = null) {
    super();
    this._c = ctxOrNull();
    if (request) this.load(request);
  }
  load(request: unknown) {
    const c = this._c ?? ctxOrNull();
    const req = request as URLRequest;
    const url = String(req?.url ?? '');
    const src = c?.resolveUrl(url) ?? null;
    const fail = (status: number, text: string) =>
      c?.run(() => {
        if (status) this.dispatchEvent(new HTTPStatusEvent(HTTPStatusEvent.HTTP_STATUS, false, false, status));
        this.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, text, 2032));
      }, 'URLLoader');
    if (!src) {
      setTimeout(() => fail(0, `Error #2032: Stream Error. URL: ${url}`), 0);
      return;
    }
    this._abort = new AbortController();
    const method = String(req.method ?? 'GET').toUpperCase();
    const init: RequestInit = { method, signal: this._abort.signal };
    if (method !== 'GET' && req.data !== null && req.data !== undefined) {
      init.body = req.data instanceof ByteArray ? req.data._buf.slice(0, req.data._len) : String(req.data);
      if (req.contentType) init.headers = { 'Content-Type': req.contentType };
    }
    const target = method === 'GET' && req.data instanceof URLVariables ? `${src}${src.includes('?') ? '&' : '?'}${req.data}` : src;
    c?.run(() => this.dispatchEvent(new Event(Event.OPEN)), 'URLLoader');
    fetch(target, init)
      .then(async (r) => {
        if (!r.ok) {
          fail(r.status, `Error #2032: Stream Error. URL: ${url}`);
          return;
        }
        let data: unknown;
        if (this.dataFormat === 'binary') {
          const b = new Uint8Array(await r.arrayBuffer());
          const ba = new ByteArray();
          ba._buf = b;
          ba._len = b.length;
          data = ba;
        } else {
          const t = await r.text();
          data = this.dataFormat === 'variables' ? new URLVariables(t) : t;
        }
        c?.run(() => {
          this.data = data;
          this.bytesLoaded = this.bytesTotal = typeof data === 'string' ? data.length : (data as any)?._len ?? 0;
          this.dispatchEvent(new HTTPStatusEvent(HTTPStatusEvent.HTTP_STATUS, false, false, r.status));
          this.dispatchEvent(new ProgressEvent(ProgressEvent.PROGRESS, false, false, this.bytesLoaded, this.bytesTotal));
          this.dispatchEvent(new Event(Event.COMPLETE));
        }, 'URLLoader');
      })
      .catch((e) => {
        if ((e as Error)?.name === 'AbortError') return;
        fail(0, `Error #2032: Stream Error. URL: ${url}`);
      });
  }
  close() {
    this._abort?.abort();
  }
}

export class SharedObject extends EventDispatcher {
  data: Record<string, unknown> = {};
  _key = '';
  static getLocal(name: unknown, _path: unknown = null, _secure: unknown = false): SharedObject {
    const c = ctx();
    const so = new SharedObject();
    so._key = `${c.storageKey}:${String(name)}`;
    try {
      const raw = globalThis.localStorage?.getItem(so._key);
      if (raw) so.data = JSON.parse(raw);
    } catch {
      /* no storage here: data starts empty */
    }
    return so;
  }
  get size() {
    return JSON.stringify(this.data).length;
  }
  flush(_min: unknown = 0): string {
    try {
      globalThis.localStorage?.setItem(this._key, JSON.stringify(this.data));
    } catch {
      /* storage full or not allowed */
    }
    return 'flushed';
  }
  clear() {
    this.data = {};
    try {
      globalThis.localStorage?.removeItem(this._key);
    } catch {
      /* nothing kept */
    }
  }
  close() {}
  setProperty(k: string, v: unknown) {
    this.data[k] = v;
  }
}

export class SharedObjectFlushStatus extends AS3Object {
  static FLUSHED = 'flushed';
  static PENDING = 'pending';
}

function navigateToURL(request: unknown, window: unknown = null) {
  const url = String((request as any)?.url ?? request ?? '');
  const c = ctxOrNull();
  if (c?.open) c.open(url, String(window ?? '_blank'));
  else c?.trace(`navigateToURL(${url}) is not allowed here`);
}

function sendToURL(request: unknown) {
  const url = String((request as any)?.url ?? '');
  const c = ctxOrNull();
  const src = c?.resolveUrl(url);
  if (src) fetch(src, { method: String((request as any)?.method ?? 'GET') }).catch(() => {});
}

// ---------------------------------------------------------------- ui

export class Keyboard extends AS3Object {
  static BACKSPACE = 8; static TAB = 9; static ENTER = 13; static SHIFT = 16; static CONTROL = 17; static ALTERNATE = 18; static CAPS_LOCK = 20;
  static ESCAPE = 27; static SPACE = 32; static PAGE_UP = 33; static PAGE_DOWN = 34; static END = 35; static HOME = 36;
  static LEFT = 37; static UP = 38; static RIGHT = 39; static DOWN = 40; static INSERT = 45; static DELETE = 46;
  static NUMBER_0 = 48; static NUMBER_1 = 49; static NUMBER_2 = 50; static NUMBER_3 = 51; static NUMBER_4 = 52; static NUMBER_5 = 53; static NUMBER_6 = 54; static NUMBER_7 = 55; static NUMBER_8 = 56; static NUMBER_9 = 57;
  static A = 65; static B = 66; static C = 67; static D = 68; static E = 69; static F = 70; static G = 71; static H = 72; static I = 73; static J = 74; static K = 75; static L = 76; static M = 77;
  static N = 78; static O = 79; static P = 80; static Q = 81; static R = 82; static S = 83; static T = 84; static U = 85; static V = 86; static W = 87; static X = 88; static Y = 89; static Z = 90;
  static NUMPAD_0 = 96; static NUMPAD_1 = 97; static NUMPAD_2 = 98; static NUMPAD_3 = 99; static NUMPAD_4 = 100; static NUMPAD_5 = 101; static NUMPAD_6 = 102; static NUMPAD_7 = 103; static NUMPAD_8 = 104; static NUMPAD_9 = 105;
  static NUMPAD_MULTIPLY = 106; static NUMPAD_ADD = 107; static NUMPAD_ENTER = 108; static NUMPAD_SUBTRACT = 109; static NUMPAD_DECIMAL = 110; static NUMPAD_DIVIDE = 111;
  static F1 = 112; static F2 = 113; static F3 = 114; static F4 = 115; static F5 = 116; static F6 = 117; static F7 = 118; static F8 = 119; static F9 = 120; static F10 = 121; static F11 = 122; static F12 = 123;
  static SEMICOLON = 186; static EQUAL = 187; static COMMA = 188; static MINUS = 189; static PERIOD = 190; static SLASH = 191; static BACKQUOTE = 192;
  static LEFTBRACKET = 219; static BACKSLASH = 220; static RIGHTBRACKET = 221; static QUOTE = 222; static COMMAND = 15;
  static get capsLock() { return false; }
  static get numLock() { return false; }
  static isAccessible() { return false; }
}

export class KeyLocation extends AS3Object {
  static STANDARD = 0;
  static LEFT = 1;
  static RIGHT = 2;
  static NUM_PAD = 3;
}

export class Mouse extends AS3Object {
  static _cursor = 'auto';
  static hide() { ctxOrNull()?.setCursor('none'); }
  static show() { ctxOrNull()?.setCursor(Mouse._cursor === 'auto' ? '' : Mouse._cursor); }
  static get cursor() { return Mouse._cursor; }
  static set cursor(v: string) {
    Mouse._cursor = String(v);
    ctxOrNull()?.setCursor(v === 'button' ? 'pointer' : v === 'hand' ? 'grab' : v === 'ibeam' ? 'text' : v === 'arrow' ? 'default' : '');
  }
  static get supportsCursor() { return true; }
  static get supportsNativeCursor() { return false; }
}

export class MouseCursor extends AS3Object {
  static ARROW = 'arrow';
  static AUTO = 'auto';
  static BUTTON = 'button';
  static HAND = 'hand';
  static IBEAM = 'ibeam';
}

export class Multitouch extends AS3Object {
  static _mode = 'none';
  static get inputMode() { return Multitouch._mode; }
  static set inputMode(v: string) { Multitouch._mode = String(v); }
  static get maxTouchPoints() { return typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0; }
  static get supportsTouchEvents() { return Multitouch.maxTouchPoints > 0; }
  static get supportsGestureEvents() { return false; }
  static get supportedGestures() { return []; }
}

export class MultitouchInputMode extends AS3Object {
  static GESTURE = 'gesture';
  static NONE = 'none';
  static TOUCH_POINT = 'touchPoint';
}

// ---------------------------------------------------------------- system

export class System extends AS3Object {
  static get totalMemory() { return 64 * 1024 * 1024; }
  static get totalMemoryNumber() { return 64 * 1024 * 1024; }
  static get freeMemory() { return 32 * 1024 * 1024; }
  static get privateMemory() { return 64 * 1024 * 1024; }
  static get useCodePage() { return false; }
  static set useCodePage(_v: boolean) {}
  static get vmVersion() { return '1.4.0'; }
  static gc() {}
  static pause() {}
  static resume() {}
  static exit(_code: unknown = 0) {}
  static setClipboard(s: unknown) {
    try {
      void navigator.clipboard?.writeText(String(s));
    } catch {
      /* no clipboard */
    }
  }
}

export class Capabilities extends AS3Object {
  static get os() { return typeof navigator !== 'undefined' ? navigator.platform || 'Unknown' : 'Unknown'; }
  static get playerType() { return 'PlugIn'; }
  static get version() { return 'WEB 32,0,0,0'; }
  static get isDebugger() { return false; }
  static get language() { return typeof navigator !== 'undefined' ? (navigator.language || 'en').slice(0, 2) : 'en'; }
  static get screenResolutionX() { return typeof screen !== 'undefined' ? screen.width : 1920; }
  static get screenResolutionY() { return typeof screen !== 'undefined' ? screen.height : 1080; }
  static get screenDPI() { return 96; }
  static get hasAudio() { return true; }
  static get hasMP3() { return true; }
  static get hasVideoEncoder() { return false; }
  static get touchscreenType() { return Multitouch.maxTouchPoints > 0 ? 'finger' : 'none'; }
  static get manufacturer() { return 'OpenExhibit'; }
  static get cpuArchitecture() { return 'x86'; }
  static get pixelAspectRatio() { return 1; }
  static get supports64BitProcesses() { return true; }
  static get localFileReadDisable() { return true; }
  static get avHardwareDisable() { return true; }
  static get serverString() { return ''; }
}

export class Security extends AS3Object {
  static allowDomain(..._d: unknown[]) {}
  static allowInsecureDomain(..._d: unknown[]) {}
  static loadPolicyFile(_u: unknown) {}
  static showSettings(_p: unknown = 'default') {}
  static get sandboxType() { return 'remote'; }
  static LOCAL_TRUSTED = 'localTrusted';
  static LOCAL_WITH_FILE = 'localWithFile';
  static LOCAL_WITH_NETWORK = 'localWithNetwork';
  static REMOTE = 'remote';
}

export class ApplicationDomain extends AS3Object {
  static get currentDomain() { return new ApplicationDomain(); }
  getDefinition(name: unknown) { return findDefinition(name); }
  hasDefinition(name: unknown) {
    try {
      findDefinition(name);
      return true;
    } catch {
      return false;
    }
  }
}

export class LoaderContext extends AS3Object {
  constructor(public checkPolicyFile = false, public applicationDomain: unknown = null, public securityDomain: unknown = null) {
    super();
  }
}

/** fscommand('name', 'args'): becomes an exhibit event (fscommand:name). */
function fscommand(command: unknown, args: unknown = '') {
  const c = ctxOrNull();
  const cmd = String(command);
  if (['quit', 'fullscreen', 'allowscale', 'showmenu', 'trapallkeys', 'exec'].includes(cmd.toLowerCase())) {
    c?.exhibit.emit?.(`fscommand:${cmd}`, String(args ?? ''));
    return;
  }
  c?.exhibit.emit?.(cmd, String(args ?? ''));
}

/** ExternalInterface: calls go to the exhibit (emit, set, get, goto, act, sound) or to callbacks the page added. */
export class ExternalInterface extends AS3Object {
  static marshallExceptions = false;
  static get available() { return true; }
  static get objectID() { return 'animation'; }
  static call(name: unknown, ...args: unknown[]) {
    const c = ctxOrNull();
    if (!c) return null;
    const n = String(name).replace(/^exhibit\./, '');
    const fn = c.exhibit[n];
    if (typeof fn === 'function') return fn(...args) ?? null;
    const page = (globalThis as any)[String(name)];
    if (typeof page === 'function') return page(...args);
    return null;
  }
  static addCallback(name: unknown, fn: unknown) {
    const c = ctxOrNull();
    if (!c) return;
    if (typeof fn === 'function') c.callbacks.set(String(name), fn);
    else c.callbacks.delete(String(name));
  }
}

for (const [nm, C] of Object.entries({ Timer, ByteArray, Endian })) define(`flash.utils.${nm}`, C);
define('flash.utils.getTimer', getTimer);
define('flash.utils.setTimeout', (fn: unknown, delay: unknown, ...args: unknown[]) => later(fn, delay, args, false));
define('flash.utils.setInterval', (fn: unknown, delay: unknown, ...args: unknown[]) => later(fn, delay, args, true));
define('flash.utils.clearTimeout', clearLater);
define('flash.utils.clearInterval', clearLater);
define('flash.utils.getDefinitionByName', findDefinition);
define('flash.utils.getQualifiedClassName', getQualifiedClassName);
define('flash.utils.getQualifiedSuperclassName', getQualifiedSuperclassName);
define('flash.utils.describeType', describeType);
for (const [nm, C] of Object.entries({ Sound, SoundChannel, SoundTransform, SoundMixer, SoundLoaderContext })) define(`flash.media.${nm}`, C);
for (const [nm, C] of Object.entries({ URLRequest, URLRequestMethod, URLRequestHeader, URLLoader, URLLoaderDataFormat, URLVariables, SharedObject, SharedObjectFlushStatus })) define(`flash.net.${nm}`, C);
define('flash.net.navigateToURL', navigateToURL);
define('flash.net.sendToURL', sendToURL);
for (const [nm, C] of Object.entries({ Keyboard, KeyLocation, Mouse, MouseCursor, Multitouch, MultitouchInputMode })) define(`flash.ui.${nm}`, C);
for (const [nm, C] of Object.entries({ System, Capabilities, Security, ApplicationDomain, LoaderContext })) define(`flash.system.${nm}`, C);
define('flash.system.fscommand', fscommand);
define('flash.external.ExternalInterface', ExternalInterface);
props(SoundTransform, ['volume', 'pan', 'leftToLeft', 'leftToRight', 'rightToLeft', 'rightToRight']);
props(URLRequest, ['url', 'method', 'data', 'contentType', 'requestHeaders']);
props(URLRequestHeader, ['name', 'value']);
props(URLLoader, ['data', 'dataFormat', 'bytesLoaded', 'bytesTotal']);
props(SharedObject, ['data']);
props(LoaderContext, ['checkPolicyFile', 'applicationDomain', 'securityDomain']);
void ErrorEvent;
void ArgumentError;
void DefinitionError;
void IOError;
void className;
