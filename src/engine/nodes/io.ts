// Bridges between node networks and the world: MIDI, OSC and DMX in and out, serial ports, UDP
// and TCP, WebSockets, the keyboard, the show timecode, and exhibit actions. Inputs come from the
// core (controls it sees); outputs go through it (pages cannot open ports or sockets themselves).
// Only the main renderer (Studio's node editor, or the main Runner window) sends and opens ports.

import { defineOp, P, chans, type CookCtx, type Channels, type OpDef } from './types';
import { first } from './chops';
import { encodeDmx } from '../live/dmx';
import { timecodeAt, fromFrames, parseTc, rateOf, type TimecodeState } from '../../shared/timecode';
import type { Action, Op } from '../../shared/model';
import type { NetworkRuntime, OpState } from './runtime';

// ---------------------------------------------------------------- what pages tell us

export interface ControlEvent {
  seq: number;
  id: string;
  value: number;
}

const controlLog: ControlEvent[] = [];
let controlSeq = 0;

/** Pages call this for every control input the core reports (`{t:"ctl"}`), for the In DATs. */
export function noteControl(id: string, value: number) {
  controlLog.push({ seq: ++controlSeq, id, value });
  if (controlLog.length > 2000) controlLog.splice(0, 500);
}

/** Control events after `seq` (oldest first). */
export function controlsAfter(seq: number): ControlEvent[] {
  if (!controlLog.length || controlLog[controlLog.length - 1].seq <= seq) return [];
  let i = controlLog.length - 1;
  while (i > 0 && controlLog[i - 1].seq > seq) i--;
  return controlLog.slice(i);
}

interface KeyEvent {
  seq: number;
  key: string;
  down: boolean;
  mods: string;
}
const keyLog: KeyEvent[] = [];
let keySeq = 0;
if (typeof window !== 'undefined') {
  const note = (e: KeyboardEvent, down: boolean) => {
    if (e.repeat) return;
    const mods = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'meta'].filter(Boolean).join('+');
    keyLog.push({ seq: ++keySeq, key: e.key === ' ' ? 'space' : e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase(), down, mods });
    if (keyLog.length > 1000) keyLog.splice(0, 200);
  };
  window.addEventListener('keydown', (e) => note(e, true));
  window.addEventListener('keyup', (e) => note(e, false));
}

// ---------------------------------------------------------------- helpers

async function post(path: string, body: unknown): Promise<any> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j?.ok === false) throw new Error(j?.error ?? `${res.status} ${res.statusText}`);
  return j;
}

/**
 * Sends one batch at a time to the core: while a batch is on its way, newer messages wait and
 * replace older ones with the same key (so a slow network never builds up a backlog).
 */
class Sender {
  busy = false;
  pending = new Map<string, unknown>();
  error = '';
  sent = 0;
  constructor(private send: (items: unknown[]) => Promise<unknown>) {}
  push(key: string, item: unknown) {
    this.pending.delete(key);
    this.pending.set(key, item);
    if (this.pending.size > 1024) this.pending.delete(this.pending.keys().next().value!);
    this.flush();
  }
  private flush() {
    if (this.busy || !this.pending.size) return;
    const items = [...this.pending.values()];
    this.pending.clear();
    this.busy = true;
    this.send(items)
      .then(() => {
        this.error = '';
        this.sent += items.length;
      })
      .catch((e) => (this.error = String((e as Error).message ?? e)))
      .finally(() => {
        this.busy = false;
        this.flush();
      });
  }
}

function wsUrl(path: string): string {
  const u = new URL(path, location.href);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

/** A websocket to one of the core's bridges (or anywhere, for the WebSocket DAT), reconnecting. */
class Link {
  ws: WebSocket | null = null;
  open = false;
  label = '';
  error = '';
  queue: any[] = [];
  private closed = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  constructor(public url: string, private raw = false) {
    this.connect();
  }
  private connect() {
    if (this.closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch (e) {
      this.error = String((e as Error).message ?? e);
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.raw) {
        this.open = true;
        this.error = '';
        this.label = this.url;
        this.queue.push({ t: 'open', label: this.url });
      }
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      if (this.raw) {
        this.queue.push({ t: 'line', text: e.data });
      } else {
        let m: any;
        try {
          m = JSON.parse(e.data);
        } catch {
          return;
        }
        if (m.t === 'open') {
          this.open = true;
          this.error = '';
          this.label = String(m.label ?? '');
        } else if (m.t === 'error') this.error = String(m.text ?? 'error');
        this.queue.push(m);
      }
      if (this.queue.length > 2000) this.queue.splice(0, 500);
    };
    ws.onclose = () => {
      this.open = false;
      if (this.ws !== ws || this.closed) return;
      this.ws = null;
      if (!this.error) this.error = 'disconnected';
      this.retry = setTimeout(() => this.connect(), 3000);
    };
  }
  send(text: string): boolean {
    if (!this.open || this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(text);
    return true;
  }
  dispose() {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }
}

/** The op's link for `url` (opened on first use, reopened when the address changes). */
function linkFor(ctx: CookCtx, url: string, raw = false): Link | null {
  const st = ctx.state.data;
  if (st.linkUrl !== url) {
    (st.link as Link | undefined)?.dispose();
    st.link = url ? new Link(url, raw) : null;
    st.linkUrl = url;
  }
  return st.link as Link | null;
}

function closeLink(ctx: CookCtx) {
  (ctx.state.data.link as Link | undefined)?.dispose();
  ctx.state.data.link = null;
  ctx.state.data.linkUrl = '';
}

/** Script callbacks of an operator (functions it defines, by name), compiled when the code changes. */
function callbacks(ctx: CookCtx, code: string, names: string[]): Record<string, ((...a: any[]) => unknown) | undefined> {
  const st = ctx.state.data;
  if (st.cbCode !== code) {
    st.cbCode = code;
    st.cbErr = '';
    try {
      const ret = names.map((n) => `${n}: typeof ${n} === 'function' ? ${n} : undefined`).join(', ');
      // eslint-disable-next-line no-new-func
      st.cb = new Function('scope', `with (scope) {\n${code}\n;return { ${ret} }; }`)(ctx.rt.scope(ctx.op));
    } catch (e) {
      st.cb = {};
      st.cbErr = `Script: ${(e as Error).message}`;
    }
  }
  if (st.cbErr) throw new Error(st.cbErr);
  return st.cb;
}

function call(ctx: CookCtx, fn: ((...a: any[]) => unknown) | undefined, ...args: unknown[]) {
  if (!fn) return;
  try {
    fn(...args);
  } catch (e) {
    ctx.rt.print(ctx.op.name, `${(e as Error).message ?? e}`, 'error');
  }
}

const ENDINGS: [string, string][] = [['lf', 'New line (\\n)'], ['crlf', 'Carriage return and new line (\\r\\n)'], ['cr', 'Carriage return (\\r)'], ['none', 'Nothing']];
const ending = (k: unknown) => (k === 'crlf' ? '\r\n' : k === 'cr' ? '\r' : k === 'none' ? '' : '\n');

/** The rows a message DAT keeps: a header and the newest messages. */
function logRows(ctx: CookCtx, header: string[], add: string[][]): string[][] {
  const st = ctx.state.data;
  if (ctx.p.clear) st.rows = [];
  const rows = (st.rows ??= []) as string[][];
  rows.push(...add);
  const max = Math.max(1, Math.min(10000, Math.round(Number(ctx.p.rows) || 20)));
  if (rows.length > max) rows.splice(0, rows.length - max);
  return [header, ...rows];
}

const stamp = (ctx: CookCtx) => ctx.time.toFixed(2);

const ROWS = P.i('rows', 'Rows kept', 20, 1, 10000);
const CLEAR = P.pulse('clear', 'Clear');

// ---------------------------------------------------------------- MIDI

const MIDI_KINDS: [string, string][] = [['notes', 'Notes'], ['controllers', 'Controllers'], ['both', 'Notes and controllers'], ['bend', 'Pitch bend']];

/** Channel values of the MIDI controls seen by the core, as the MIDI In CHOP gives them. */
export function midiChannels(seen: Record<string, number>, p: { channel: number; kind: string; from: number; to: number; names: string }): Channels {
  const ch = Math.round(p.channel) || 0;
  const lo = Math.max(0, Math.min(127, Math.round(p.from))), hi = Math.max(lo, Math.min(127, Math.round(p.to)));
  const get = (kind: string, n: number | null) => {
    if (ch) return seen[n === null ? `midi:${kind}:${ch}` : `midi:${kind}:${ch}:${n}`] ?? 0;
    let v = 0;
    for (let c = 1; c <= 16; c++) {
      const x = seen[n === null ? `midi:${kind}:${c}` : `midi:${kind}:${c}:${n}`];
      if (x !== undefined && (n === null || x > v)) {
        v = x;
        if (n === null) break;
      }
    }
    return v;
  };
  const prefix = p.names === 'channel' && ch ? `ch${ch}` : '';
  if (p.kind === 'bend') {
    const v = ch ? seen[`midi:pb:${ch}`] : Object.entries(seen).find(([k]) => k.startsWith('midi:pb:'))?.[1];
    return chans([`${prefix}bend`], [v ?? 0.5]);
  }
  const names: string[] = [], vals: number[] = [];
  for (const [kind, tag] of [['note', 'n'], ['cc', 'c']] as const) {
    if ((kind === 'note' && p.kind === 'controllers') || (kind === 'cc' && p.kind === 'notes')) continue;
    for (let n = lo; n <= hi; n++) {
      names.push(`${prefix}${tag}${n}`);
      vals.push(get(kind, n));
    }
  }
  return chans(names, vals);
}

defineOp({
  type: 'midiinchop', family: 'CHOP', label: 'MIDI In', group: 'Inputs', inputs: [0, 0],
  help: 'Notes (velocity) and controllers of MIDI devices connected to this computer, 0–1: channels n60 (note 60), c7 (controller 7) … Exhibit settings: MIDI control on.',
  params: [P.i('channel', 'MIDI channel (0 = any)', 0, 0, 16), P.m('kind', 'Messages', MIDI_KINDS), P.i('from', 'From number', 36, 0, 127), P.i('to', 'To number', 51, 0, 127), P.m('names', 'Names', [['short', 'n60, c7'], ['channel', 'ch1n60, ch1c7']])],
  cook(ctx) {
    const seen = ctx.rt.bridge.controls?.() ?? {};
    return { chans: midiChannels(seen, { channel: Number(ctx.p.channel), kind: String(ctx.p.kind), from: Number(ctx.p.from), to: Number(ctx.p.to), names: String(ctx.p.names) }) };
  },
});

/** MIDI messages for a channel (by its name, or the mode's numbering) at a value. */
export function midiMessage(name: string, index: number, value: number, p: { mode: string; channel: number; first: number; range: string }): number[] | null {
  const ch = (Math.max(1, Math.min(16, Math.round(p.channel) || 1)) - 1) & 0x0f;
  const v = p.range === '127' ? value : value * 127;
  const d = Math.max(0, Math.min(127, Math.round(v)));
  let kind = p.mode, num = Math.round(p.first) + index;
  if (p.mode === 'auto') {
    const m = /^(?:ch\d+)?(cc|c|note|n|bend|b|pb|program|pc|p)(\d*)$/i.exec(name);
    if (!m) return null;
    const k = m[1].toLowerCase();
    kind = k === 'c' || k === 'cc' ? 'cc' : k === 'n' || k === 'note' ? 'note' : k === 'b' || k === 'bend' || k === 'pb' ? 'bend' : 'program';
    num = Number(m[2] || 0);
  }
  if (kind === 'bend') {
    const b = Math.max(0, Math.min(16383, Math.round((p.range === '127' ? value / 127 : value) * 16383)));
    return [0xe0 | ch, b & 0x7f, b >> 7];
  }
  if (num < 0 || num > 127) return null;
  if (kind === 'note') return d > 0 ? [0x90 | ch, num, d] : [0x80 | ch, num, 0];
  if (kind === 'program') return [0xc0 | ch, d];
  return [0xb0 | ch, num, d];
}

defineOp({
  type: 'midioutchop', family: 'CHOP', label: 'MIDI Out', group: 'Outputs', inputs: [1, 1], always: true,
  help: 'Sends its channels as MIDI when they change: controllers, notes (0 is note off), pitch bend or program changes; by name (c7, n60, bend, p) or numbered from the first number.',
  params: [P.t('port', 'Output (part of its name; empty = the first)', ''), P.i('channel', 'MIDI channel', 1, 1, 16), P.m('mode', 'Send as', [['auto', 'From the channel names (c7, n60, bend, p)'], ['cc', 'Controllers'], ['note', 'Notes'], ['bend', 'Pitch bend']]),
    P.i('first', 'First number', 1, 0, 127), P.m('range', 'Values', [['1', '0–1'], ['127', '0–127']]), P.f('rate', 'At most per second', 60, 1, 1000), P.b('active', 'Active', true)],
  cook(ctx) {
    const c = first(ctx);
    const st = ctx.state.data;
    if (!ctx.p.active || !ctx.rt.bridge.primary) return { chans: c };
    const sender = (st.sender ??= new Sender((items) => post('/api/io/midi', { port: String(st.port ?? ''), messages: items }))) as Sender;
    st.port = ctx.p.port;
    st.last ??= {};
    const due = ctx.time - (st.at ?? -1e9) >= 1 / Math.max(1, Number(ctx.p.rate) || 60);
    if (due) {
      const opts = { mode: String(ctx.p.mode), channel: Number(ctx.p.channel), first: Number(ctx.p.first), range: String(ctx.p.range) };
      c.names.forEach((name, i) => {
        const msg = midiMessage(name, i, c.values[i][0] ?? 0, opts);
        if (!msg) return;
        const key = `${msg[0] & 0xf0}:${msg[0] & 0x0f}:${msg.length > 2 ? msg[1] : ''}`;
        const sig = msg.join(',');
        if (st.last[key] === sig) return;
        st.last[key] = sig;
        sender.push(key, msg);
        st.at = ctx.time;
      });
    }
    if (sender.error) ctx.state.error = sender.error;
    return { chans: c };
  },
});

defineOp({
  type: 'midiindat', family: 'DAT', label: 'MIDI In', group: 'Inputs', inputs: [0, 0], always: true,
  help: 'The latest MIDI messages from devices connected to this computer (time, kind, channel, number, value), and onReceive(kind, channel, number, value) for scripts.',
  params: [ROWS, CLEAR, P.code('script', 'Script', '// Called for each message (value 0–1).\nfunction onReceive(kind, channel, number, value) {\n}\n')],
  cook(ctx) {
    const st = ctx.state.data;
    st.seq ??= controlSeq;
    const cb = callbacks(ctx, String(ctx.p.script ?? ''), ['onReceive']);
    const add: string[][] = [];
    for (const e of controlsAfter(st.seq)) {
      st.seq = e.seq;
      const m = /^midi:(cc|note|pb|pc):(\d+)(?::(\d+))?$/.exec(e.id);
      if (!m) continue;
      const kind = { cc: 'controller', note: 'note', pb: 'bend', pc: 'program' }[m[1]]!;
      add.push([stamp(ctx), kind, m[2], m[3] ?? '', String(e.value)]);
      call(ctx, cb.onReceive, kind, Number(m[2]), m[3] === undefined ? null : Number(m[3]), e.value);
    }
    return { table: { rows: logRows(ctx, ['time', 'kind', 'channel', 'number', 'value'], add) } };
  },
});

// ---------------------------------------------------------------- OSC

defineOp({
  type: 'oscinchop', family: 'CHOP', label: 'OSC In', group: 'Inputs', inputs: [0, 0],
  help: 'Values of OSC messages this computer receives (on the exhibit\'s OSC port, 7000 by default), one channel per address under a prefix.',
  params: [P.t('prefix', 'Addresses starting with', '/'), P.m('names', 'Names', [['last', 'Last part (/a/fader1 → fader1)'], ['path', 'The whole address (a_fader1)']])],
  cook(ctx) {
    const seen = ctx.rt.bridge.controls?.() ?? {};
    const prefix = String(ctx.p.prefix || '/');
    const ids = Object.keys(seen).filter((k) => k.startsWith(`osc:${prefix}`)).sort();
    const name = (addr: string) => (ctx.p.names === 'path' ? addr.replace(/^\/+/, '').replace(/[^\w]+/g, '_') : addr.split('/').filter(Boolean).pop() ?? addr);
    return { chans: chans(ids.map((k) => name(k.slice(4))), ids.map((k) => seen[k])) };
  },
});

/** The OSC messages for channels: one per channel, one with all values, or one per channel with its samples. */
export function oscMessages(c: Channels, p: { prefix: string; mode: string; ints: boolean }): { address: string; args: unknown[] }[] {
  const prefix = (p.prefix || '').replace(/\/+$/, '');
  const arg = (x: number) => (p.ints && Number.isInteger(x) ? { int: x } : Math.round(x * 1e6) / 1e6);
  if (p.mode === 'all') return [{ address: prefix || '/values', args: c.values.map((v) => arg(v[0] ?? 0)) }];
  return c.names.map((name, i) => ({ address: `${prefix}/${name}`, args: p.mode === 'samples' ? Array.from(c.values[i]).slice(0, 1000).map(arg) : [arg(c.values[i][0] ?? 0)] }));
}

defineOp({
  type: 'oscoutchop', family: 'CHOP', label: 'OSC Out', group: 'Outputs', inputs: [1, 1], always: true,
  help: 'Sends its channels as OSC messages when they change: /prefix/<channel> value, all values in one message, or each channel\'s samples.',
  params: [P.t('host', 'To computer', '127.0.0.1'), P.i('port', 'Port', 9000, 1, 65535), P.t('prefix', 'Address prefix', '/oex'), P.m('mode', 'Messages', [['each', 'One per channel'], ['all', 'One with all values'], ['samples', 'One per channel with its samples']]),
    P.b('ints', 'Whole numbers as int', false), P.f('rate', 'At most per second', 30, 0.1, 1000), P.b('changes', 'Only when they change', true), P.b('active', 'Active', true)],
  cook(ctx) {
    const c = first(ctx);
    const st = ctx.state.data;
    if (!ctx.p.active || !ctx.rt.bridge.primary) return { chans: c };
    const sender = (st.sender ??= new Sender((items) => post('/api/io/osc', { host: st.host, port: st.port, messages: items }))) as Sender;
    if (st.host !== ctx.p.host || st.port !== ctx.p.port) {
      st.host = String(ctx.p.host ?? '');
      st.port = Number(ctx.p.port) || 0;
      st.last = {};
    }
    st.last ??= {};
    if (ctx.time - (st.at ?? -1e9) >= 1 / Math.max(0.1, Number(ctx.p.rate) || 30)) {
      for (const m of oscMessages(c, { prefix: String(ctx.p.prefix ?? ''), mode: String(ctx.p.mode), ints: !!ctx.p.ints })) {
        const sig = JSON.stringify(m.args);
        if (ctx.p.changes && st.last[m.address] === sig) continue;
        st.last[m.address] = sig;
        sender.push(m.address, m);
        st.at = ctx.time;
      }
    }
    if (sender.error) ctx.state.error = sender.error;
    return { chans: c };
  },
});

defineOp({
  type: 'oscindat', family: 'DAT', label: 'OSC In', group: 'Inputs', inputs: [0, 0], always: true,
  help: 'The latest OSC messages this computer receives (time, address, value), and onReceive(address, value) for scripts. Busy addresses are reported up to 30 times a second.',
  params: [P.t('prefix', 'Addresses starting with', '/'), ROWS, CLEAR, P.code('script', 'Script', '// Called for each message.\nfunction onReceive(address, value) {\n}\n')],
  cook(ctx) {
    const st = ctx.state.data;
    st.seq ??= controlSeq;
    const cb = callbacks(ctx, String(ctx.p.script ?? ''), ['onReceive']);
    const prefix = `osc:${ctx.p.prefix || '/'}`;
    const add: string[][] = [];
    for (const e of controlsAfter(st.seq)) {
      st.seq = e.seq;
      if (!e.id.startsWith(prefix)) continue;
      add.push([stamp(ctx), e.id.slice(4), String(e.value)]);
      call(ctx, cb.onReceive, e.id.slice(4), e.value);
    }
    return { table: { rows: logRows(ctx, ['time', 'address', 'value'], add) } };
  },
});

// ---------------------------------------------------------------- DMX

defineOp({
  type: 'dmxinchop', family: 'CHOP', label: 'DMX In', group: 'Inputs', inputs: [0, 0],
  help: 'Levels from a lighting desk (Art-Net or sACN) as channels ch1, ch2 … (0–1). Turn DMX input on in Exhibit settings.',
  params: [P.i('universe', 'Universe', 0, 0, 32767), P.i('start', 'First channel', 1, 1, 512), P.i('count', 'Channels', 8, 1, 512), P.m('range', 'Values', [['1', '0–1'], ['255', '0–255']])],
  cook(ctx) {
    const seen = ctx.rt.bridge.controls?.() ?? {};
    const u = Math.round(Number(ctx.p.universe) || 0), a = Math.max(1, Math.round(Number(ctx.p.start) || 1));
    const n = Math.max(1, Math.min(513 - a, Math.round(Number(ctx.p.count) || 1)));
    const k = ctx.p.range === '255' ? 255 : 1;
    // The core reports channels as they change; the levels they started from come from it once
    // (and again every few seconds until the desk has sent anything).
    const st = ctx.state.data;
    if (st.u !== u) {
      st.u = u;
      st.base = null;
      st.at = -1e9;
    }
    if (!st.base && !st.busy && ctx.time - st.at > 2 && typeof fetch !== 'undefined') {
      st.busy = true;
      st.at = ctx.time;
      fetch(`/api/dmx/levels?universe=${u}`, { credentials: 'same-origin' }).then((r) => r.json()).then((j) => {
        if (st.u === u && Array.isArray(j.levels) && j.levels.length) st.base = j.levels;
        if (j.mode === '') st.off = true;
      }).catch(() => {}).finally(() => (st.busy = false));
    }
    if (st.off && !st.base) ctx.state.error = 'DMX input is off: turn it on in Exhibit settings (Art-Net or sACN)';
    const level = (c: number) => seen[`dmx:${u}:${c}`] ?? (st.base ? (st.base[c - 1] ?? 0) / 255 : 0);
    return { chans: chans(Array.from({ length: n }, (_, i) => `ch${a + i}`), Array.from({ length: n }, (_, i) => Math.round(level(a + i) * k * 1000) / 1000)) };
  },
});

/** DMX levels for channels from an address on (1-based), running on into the next universes. */
export function dmxLevels(c: Channels, p: { universe: number; start: number; layout: string; range: string; fine: boolean }): Map<number, Uint8Array> {
  const out = new Map<number, Uint8Array>();
  const vals: number[] = [];
  if (p.layout === 'samples') for (const v of c.values) vals.push(...Array.from(v));
  else for (const v of c.values) vals.push(v[0] ?? 0);
  let slot = Math.max(0, Math.round(p.start) - 1);
  let u = Math.max(0, Math.round(p.universe));
  const put = (b: number) => {
    if (slot >= 512) {
      u++;
      slot = 0;
    }
    let data = out.get(u);
    if (!data) out.set(u, (data = new Uint8Array(512)));
    data[slot++] = b;
  };
  for (const v of vals.slice(0, 512 * 16)) {
    const x = Math.max(0, Math.min(1, p.range === '255' ? v / 255 : v));
    if (p.fine) {
      const w = Math.round(x * 65535);
      put(w >> 8);
      put(w & 0xff);
    } else put(Math.round(x * 255));
  }
  if (!out.size) out.set(u, new Uint8Array(512));
  return out;
}

/** One websocket per page to the core's DMX sender, shared by the DMX Out CHOPs. */
const dmxSock = {
  ws: null as WebSocket | null,
  tried: 0,
  configs: new Map<string, string>(),
  get(): WebSocket | null {
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return this.ws.readyState === WebSocket.OPEN ? this.ws : null;
    if (performance.now() - this.tried < 3000) return null;
    this.tried = performance.now();
    const ws = new WebSocket(wsUrl('/ws/dmx/push'));
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      for (const cfg of this.configs.values()) ws.send(cfg);
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
    };
    this.ws = ws;
    return null;
  },
};

defineOp({
  type: 'dmxoutchop', family: 'CHOP', label: 'DMX Out', group: 'Outputs', inputs: [1, 1], always: true,
  help: 'Sends its channels as DMX levels over Art-Net or sACN (0–1 becomes 0–255): to dimmers, lamps and LED controllers. Values run on into the next universe after channel 512.',
  params: [P.m('protocol', 'Protocol', [['artnet', 'Art-Net'], ['sacn', 'sACN (E1.31)']]), P.t('host', 'To (empty = broadcast / multicast)', ''), P.i('universe', 'Universe', 0, 0, 32767), P.i('start', 'First DMX channel', 1, 1, 512),
    P.m('layout', 'Levels from', [['channels', 'Each channel'], ['samples', 'Every sample of each channel']]), P.m('range', 'Values', [['1', '0–1'], ['255', '0–255']]), P.b('fine', '16-bit (two DMX channels each)', false),
    P.i('priority', 'sACN priority', 100, 0, 200), P.f('fps', 'Frames per second', 30, 1, 44), P.b('active', 'Active', true)],
  cook(ctx) {
    const c = first(ctx);
    const st = ctx.state.data;
    const id = `nodes:${ctx.op.id}`;
    if (!ctx.rt.bridge.primary) return { chans: c };
    if (!ctx.p.active) {
      if (st.cfg) {
        dmxSock.configs.delete(id);
        dmxSock.get()?.send(JSON.stringify({ t: 'drop', id }));
        st.cfg = '';
      }
      return { chans: c };
    }
    const cfg = JSON.stringify({ t: 'out', id, name: `${ctx.rt.net.name} ${ctx.op.name}`, protocol: ctx.p.protocol === 'sacn' ? 'sacn' : 'artnet', host: String(ctx.p.host ?? ''), priority: Number(ctx.p.priority) || 100 });
    const ws = dmxSock.get();
    if (st.cfg !== cfg) {
      dmxSock.configs.set(id, cfg);
      if (ws) {
        ws.send(cfg);
        st.cfg = cfg;
      }
    }
    if (ws && st.cfg === cfg && ctx.time - (st.at ?? -1e9) >= 1 / Math.max(1, Math.min(44, Number(ctx.p.fps) || 30)) && ws.bufferedAmount < 1 << 20) {
      st.at = ctx.time;
      const levels = dmxLevels(c, { universe: Number(ctx.p.universe), start: Number(ctx.p.start), layout: String(ctx.p.layout), range: String(ctx.p.range), fine: !!ctx.p.fine });
      ws.send(encodeDmx(id, levels));
      st.universes = [...levels.keys()];
    }
    // Only a lasting problem is an error (the socket takes a moment to open).
    st.since = ws ? undefined : st.since ?? ctx.time;
    if (!ws && ctx.time - st.since > 5) ctx.state.error = 'Cannot reach the DMX sender of this computer';
    return { chans: c };
  },
  dispose(st) {
    if (!st.data.cfg) return;
    const id = st.data.cfg && JSON.parse(st.data.cfg).id;
    dmxSock.configs.delete(id);
    dmxSock.ws?.readyState === WebSocket.OPEN && dmxSock.ws.send(JSON.stringify({ t: 'drop', id }));
  },
});

// ---------------------------------------------------------------- the show timecode

function act(ctx: CookCtx, actions: Action[]) {
  if (ctx.rt.bridge.primary) ctx.rt.bridge.act?.(actions);
}

defineOp({
  type: 'timecodechop', family: 'CHOP', label: 'Timecode', group: 'Inputs', inputs: [0, 0],
  help: 'The show timecode (internal, MIDI timecode or LTC): seconds, hours, minutes, seconds and frames, whether it runs; and Play, Pause, Stop and Locate for the internal timecode.',
  params: [P.pulse('play', 'Play'), P.pulse('pause', 'Pause'), P.pulse('stop', 'Stop'), P.t('to', 'Locate to (timecode or seconds)', '00:00:00:00'), P.pulse('locate', 'Locate')],
  cook(ctx) {
    const tc = ctx.rt.live.params().timecode as TimecodeState | undefined;
    const rate = tc ? { fps: tc.fps, df: tc.df } : rateOf(ctx.rt.live.doc()?.settings.timecode?.fps);
    for (const op of ['play', 'pause', 'stop'] as const) if (ctx.p[op]) act(ctx, [{ type: 'timecode', op }]);
    if (ctx.p.locate) {
      const at = parseTc(String(ctx.p.to ?? ''), rate.fps, rate.df);
      if (at === null) ctx.state.error = `Locate to: not a timecode (${ctx.p.to})`;
      else act(ctx, [{ type: 'timecode', op: 'locate', at }]);
    }
    const secs = tc ? timecodeAt(tc, ctx.time * 1000) : 0;
    const [h, m, s, f] = fromFrames(Math.floor(secs * rate.fps + 1e-6), rate.fps, rate.df);
    return { chans: chans(['running', 'seconds', 'hours', 'minutes', 'secs', 'frames', 'fps', 'dropframe', 'signal'], [tc?.run ? 1 : 0, secs, h, m, s, f, Math.round(rate.fps * 1000) / 1000, rate.df ? 1 : 0, tc && !tc.none ? 1 : 0]) };
  },
});

// ---------------------------------------------------------------- exhibit actions

const ACTIONS: [string, string][] = [
  ['emit', 'Send an event (name)'], ['set', 'Set a variable (name)'], ['goto', 'Go to a scene (name)'], ['column', 'Mixer: play a column (composition; value = column number)'],
  ['next', 'Mixer: next clip on a layer (composition/layer)'], ['clear', 'Mixer: clear the composition'], ['tc-play', 'Timecode: play'], ['tc-pause', 'Timecode: pause'], ['tc-stop', 'Timecode: stop'],
  ['tc-locate', 'Timecode: locate (value = seconds)'], ['webhook', 'Web request (address; value = body)'], ['mqtt', 'MQTT message (topic; value = payload)'], ['reset', 'Reset the visit'], ['json', 'Actions written as JSON (in Value)'],
];

/** The exhibit actions of an Exhibit Action CHOP for a channel value. */
export function actionsFor(kind: string, target: string, valueText: string, v: number, doc: { compositions?: { id: string; name: string; layers: { id: string; name: string }[] }[]; scenes?: { id: string; name: string }[] } | null): Action[] {
  const value = valueText.trim() === '' ? v : Number.isFinite(Number(valueText)) ? Number(valueText) : valueText;
  const comp = (name: string) => doc?.compositions?.find((c) => c.id === name || c.name === name) ?? doc?.compositions?.[0];
  switch (kind) {
    case 'emit': return [{ type: 'emit', event: target, value: { value } }];
    case 'set': return [{ type: 'set', var: target, value: { value } }];
    case 'goto': {
      const s = doc?.scenes?.find((x) => x.id === target || x.name === target);
      return s ? [{ type: 'goto', scene: s.id }] : [];
    }
    case 'column': {
      const c = comp(target);
      return c ? [{ type: 'mixer', comp: c.id, op: 'column', column: Math.max(1, Math.round(Number(value) || 1)) }] : [];
    }
    case 'next': {
      const [cn, ln] = target.split('/');
      const c = comp(cn ?? '');
      const l = c?.layers.find((x) => x.id === ln || x.name === ln) ?? c?.layers[0];
      return c && l ? [{ type: 'mixer', comp: c.id, op: 'next', layer: l.id }] : [];
    }
    case 'clear': {
      const c = comp(target);
      return c ? [{ type: 'mixer', comp: c.id, op: 'clear-all' }] : [];
    }
    case 'tc-play': return [{ type: 'timecode', op: 'play' }];
    case 'tc-pause': return [{ type: 'timecode', op: 'pause' }];
    case 'tc-stop': return [{ type: 'timecode', op: 'stop' }];
    case 'tc-locate': return [{ type: 'timecode', op: 'locate', at: Math.max(0, Number(value) || 0) }];
    case 'webhook': return /^https?:\/\//.test(target) ? [{ type: 'webhook', url: target, method: valueText.trim() ? 'POST' : 'GET', body: valueText.trim() ? String(value) : undefined }] : [];
    case 'mqtt': return target ? [{ type: 'mqtt', topic: target, payload: String(value) }] : [];
    case 'reset': return [{ type: 'reset' }];
    case 'json': {
      const parsed = JSON.parse(valueText || '[]');
      return (Array.isArray(parsed) ? parsed : [parsed]) as Action[];
    }
    default: return [];
  }
}

defineOp({
  type: 'actionchop', family: 'CHOP', label: 'Exhibit Action', group: 'Outputs', inputs: [1, 1], always: true,
  help: 'Does something in the exhibit when its first channel goes on (above the threshold), goes off, or changes: an event, a variable, a scene, mixer clips, the timecode, a web request or an MQTT message.',
  params: [P.m('when', 'When the first channel', [['on', 'Goes on'], ['off', 'Goes off'], ['change', 'Changes']]), P.f('threshold', 'On above', 0.5, -1000, 1000), P.m('action', 'Action', ACTIONS), P.t('target', 'Name, address or topic', 'pressed'), P.t('value', 'Value (empty = the channel\'s value)', '')],
  cook(ctx) {
    const c = first(ctx);
    const v = c.values[0]?.[0] ?? 0;
    const st = ctx.state.data;
    const on = v > Number(ctx.p.threshold);
    const fire = st.prev !== undefined && (ctx.p.when === 'change' ? v !== st.prev : ctx.p.when === 'off' ? !on && st.on : on && !st.on);
    st.prev = v;
    st.on = on;
    if (fire) {
      try {
        const list = actionsFor(String(ctx.p.action), String(ctx.p.target ?? ''), String(ctx.p.value ?? ''), v, ctx.rt.live.doc() as any);
        if (!list.length) ctx.state.error = `Nothing to do: check “${ctx.p.target}”`;
        else {
          act(ctx, list);
          st.count = (st.count ?? 0) + 1;
        }
      } catch (e) {
        ctx.state.error = `Value: ${(e as Error).message}`;
      }
    }
    return { chans: chans(['fired'], [st.count ?? 0]) };
  },
});

// ---------------------------------------------------------------- serial, UDP, TCP and WebSockets

type LinkOpts = { url: (ctx: CookCtx) => string; raw?: boolean; header: string[] };

/** A message DAT on a link: received lines go to its rows and onReceive; scripts call send(). */
function linkDat(spec: Omit<OpDef, 'family' | 'inputs' | 'always' | 'cook' | 'dispose' | 'methods'> & LinkOpts & { sendVia?: 'link' | 'udp' }) {
  const { url: urlOf, raw, header, sendVia, ...def } = spec;
  defineOp({
    ...def, family: 'DAT', inputs: [0, 0], always: true,
    cook(ctx) {
      const st = ctx.state.data;
      const cb = callbacks(ctx, String(ctx.p.script ?? ''), ['onReceive', 'onConnect']);
      st.out ??= [];
      const add: string[][] = (st.out as string[][]).splice(0);
      if (ctx.p.active && ctx.rt.bridge.primary) {
        const url = urlOf(ctx);
        const link = url ? linkFor(ctx, url, raw) : null;
        if (link) {
          for (const m of link.queue.splice(0)) {
            if (m.t === 'open') {
              add.push([stamp(ctx), '', `connected: ${m.label}`]);
              call(ctx, cb.onConnect, m.label);
            } else if (m.t === 'line' || m.t === 'packet') {
              add.push([stamp(ctx), 'in', String(m.text ?? '')]);
              call(ctx, cb.onReceive, String(m.text ?? ''), m.from ?? '');
            } else if (m.t === 'error') add.push([stamp(ctx), '', String(m.text ?? '')]);
          }
          if (!link.open && link.error) ctx.state.error = link.error;
        }
        st.ready = !!link?.open;
        if (ctx.p.sendnow && String(ctx.p.message ?? '')) send(ctx.rt, ctx.op, ctx.state, String(ctx.p.message));
      } else if (st.link) closeLink(ctx);
      if (st.sendError) ctx.state.error = st.sendError;
      return { table: { rows: logRows(ctx, header, add) } };
    },
    dispose(st) {
      (st.data.link as Link | undefined)?.dispose();
    },
    methods: { send: (rt, op, state, text: unknown) => send(rt, op, state, String(text ?? '')) },
  });

  function send(rt: NetworkRuntime, op: Op, state: OpState, text: string): boolean {
    const p = rt.paramValues(op);
    const st = state.data;
    if (!rt.bridge.primary) return false;
    const line = text + ending(p.ending);
    st.out ??= [];
    if (sendVia === 'udp') {
      st.udp ??= new Sender((items) => Promise.all(items.map((it) => post('/api/io/udp', it))));
      (st.udp as Sender).push(String(Math.random()), { host: String(p.host ?? ''), port: Number(p.sendport) || 0, data: line, encoding: p.hex ? 'hex' : 'text' });
      st.sendError = (st.udp as Sender).error;
      st.out.push([rt.time.toFixed(2), 'out', text]);
      return true;
    }
    const link = st.link as Link | null | undefined;
    if (!link?.send(line)) {
      st.out.push([rt.time.toFixed(2), '', `not sent (not connected): ${text}`]);
      return false;
    }
    st.out.push([rt.time.toFixed(2), 'out', text]);
    return true;
  }
}

const SEND = [P.t('message', 'Message', ''), P.pulse('sendnow', 'Send')];
const SCRIPT = (args: string) => P.code('script', 'Script', `// Called for each line received; send with me.send('text').\nfunction onReceive(${args}) {\n}\n\nfunction onConnect(label) {\n}\n`);
const ACTIVE = P.b('active', 'Active', true);
const HEADER = ['time', 'way', 'text'];

linkDat({
  type: 'serialdat', label: 'Serial', group: 'Inputs', header: HEADER,
  help: 'Lines from a serial (USB) port, and sending to it: Arduino, sensors, projectors, show controllers. Scripts: onReceive(line) and me.send(text). A port a hardware device of the exhibit uses cannot be opened twice.',
  params: [P.t('port', 'Port (COM3, /dev/ttyUSB0, /dev/cu.usbmodem…)', ''), P.m('baud', 'Speed (baud)', ['300', '1200', '2400', '4800', '9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'].map((b) => [b, b]), '9600'),
    P.m('ending', 'Line ending when sending', ENDINGS), ACTIVE, ...SEND, ROWS, CLEAR, SCRIPT('line')],
  url: (ctx) => (String(ctx.p.port ?? '').trim() ? wsUrl(`/ws/io/serial?port=${encodeURIComponent(String(ctx.p.port).trim())}&baud=${encodeURIComponent(String(ctx.p.baud ?? '9600'))}`) : ''),
});

linkDat({
  type: 'tcpdat', label: 'TCP/IP', group: 'Inputs', header: HEADER,
  help: 'A TCP connection to another device (projectors, show controllers, media servers): lines both ways. Scripts: onReceive(line), onConnect() and me.send(text).',
  params: [P.t('host', 'Computer or device', '127.0.0.1'), P.i('port', 'Port', 4352, 1, 65535), P.m('ending', 'Line ending when sending', ENDINGS, 'crlf'), ACTIVE, ...SEND, ROWS, CLEAR, SCRIPT('line')],
  url: (ctx) => (String(ctx.p.host ?? '').trim() && Number(ctx.p.port) ? wsUrl(`/ws/io/tcp?host=${encodeURIComponent(String(ctx.p.host).trim())}&port=${Number(ctx.p.port)}`) : ''),
});

linkDat({
  type: 'udpdat', label: 'UDP', group: 'Inputs', header: HEADER, sendVia: 'udp',
  help: 'UDP messages: received on a port of this computer, and sent to another (as text or hex bytes). Scripts: onReceive(text, from) and me.send(text).',
  params: [P.i('listen', 'Listen on port (0 = off)', 0, 0, 65535), P.t('host', 'Send to computer', '127.0.0.1'), P.i('sendport', 'Send to port', 7001, 1, 65535), P.m('ending', 'Ending when sending', ENDINGS, 'none'), P.b('hex', 'Messages are hex bytes', false),
    ACTIVE, ...SEND, ROWS, CLEAR, SCRIPT('text, from')],
  url: (ctx) => (Number(ctx.p.listen) > 0 ? wsUrl(`/ws/io/udp?port=${Number(ctx.p.listen)}`) : ''),
});

linkDat({
  type: 'websocketdat', label: 'WebSocket', group: 'Inputs', header: HEADER, raw: true,
  help: 'A WebSocket connection (ws:// or wss://) to a server: messages both ways. Scripts: onReceive(text), onConnect() and me.send(text).',
  params: [P.t('url', 'Address', 'ws://127.0.0.1:8080'), P.m('ending', 'Ending when sending', ENDINGS, 'none'), ACTIVE, ...SEND, ROWS, CLEAR, SCRIPT('text')],
  url: (ctx) => (/^wss?:\/\/./.test(String(ctx.p.url ?? '')) ? String(ctx.p.url) : ''),
});

defineOp({
  type: 'keyboardindat', family: 'DAT', label: 'Keyboard In', group: 'Inputs', inputs: [0, 0], always: true,
  help: 'Keys pressed and released in this window (time, key, down or up, modifiers), and onKey(key, down, modifiers) for scripts.',
  params: [P.t('keys', 'Only these keys (empty = all)', ''), ROWS, CLEAR, P.code('script', 'Script', '// Called when a key goes down or up.\nfunction onKey(key, down, modifiers) {\n}\n')],
  cook(ctx) {
    const st = ctx.state.data;
    st.seq ??= keySeq;
    const cb = callbacks(ctx, String(ctx.p.script ?? ''), ['onKey']);
    const only = String(ctx.p.keys ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean);
    const add: string[][] = [];
    for (const e of keyLog) {
      if (e.seq <= st.seq) continue;
      st.seq = e.seq;
      if (only.length && !only.includes(e.key)) continue;
      add.push([stamp(ctx), e.key, e.down ? 'down' : 'up', e.mods]);
      call(ctx, cb.onKey, e.key, e.down, e.mods);
    }
    return { table: { rows: logRows(ctx, ['time', 'key', 'state', 'modifiers'], add) } };
  },
});
