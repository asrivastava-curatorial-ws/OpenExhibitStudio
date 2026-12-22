// Code programs in the simulator (and in live tests): an Arduino sketch translated to JavaScript and
// run here in slices, or MicroPython in a worker. Both send their pin operations to the core, which
// keeps the board's state (the designer and the electrics follow it) or drives a real board.
import type { Circuit } from '../../shared/model';
import { api } from '../../shared/api';
import { BOARDS } from '../../circuits/boards';
import { Sketch, type Inputs, type Io } from '../../circuits/code/arduino';
import { compileSketch, type Target } from '../../circuits/code/cpp';
import { devicesOf } from '../../circuits/code/devices';
import type { Netlist } from '../../circuits/netlist';

/** Pin names a sketch may use for this board (A0, D5 on a NodeMCU, LED_BUILTIN, SDA…). */
export function codeTarget(c: Circuit): Target {
  const b = BOARDS[c.board];
  const pinNames: Record<string, number> = {};
  for (const p of b.pins) {
    if (p.kind !== 'io' || p.num === undefined) continue;
    if (/^A\d+$/.test(p.id) || p.id === 'SDA' || p.id === 'SCL') pinNames[p.id] = p.num;
    if (c.board === 'esp8266' && /^D\d+$/.test(p.id)) pinNames[p.id] = p.num;
  }
  const led = b.led ? b.pins.find((p) => p.id === b.led) : undefined;
  if (led?.num !== undefined) pinNames.LED_BUILTIN = led.num;
  return { board: c.board, pinNames };
}

/** Operations to the core in the background (one request at a time); inputs refreshed from replies. */
class MainIo implements Io {
  private ops: Record<string, any>[] = [];
  private inp: Inputs = { din: {}, ain: {}, dev: {}, msgs: [] };
  private t0 = performance.now();
  private busy = false;
  private polled = 0;
  constructor(private id: string, private onStop: () => void) {}
  send(op: Record<string, any>) {
    this.ops.push(op);
  }
  inputs() {
    return this.inp;
  }
  now() {
    return performance.now() - this.t0;
  }
  pump() {
    if (this.busy) return;
    if (!this.ops.length && performance.now() - this.polled < 20) return;
    const ops = this.ops.splice(0, 3000);
    this.busy = true;
    this.polled = performance.now();
    api('/api/circuits/ext', { id: this.id, ops, wait: 0 })
      .then((r) => {
        if (r.stop) return this.onStop();
        this.inp.din = r.din ?? {};
        this.inp.ain = r.ain ?? {};
        this.inp.dev = r.dev ?? {};
        for (const m of r.msgs ?? []) this.inp.msgs.push(m);
      })
      .catch(() => {})
      .finally(() => (this.busy = false));
  }
}

export interface CodeRun {
  stop(): void;
}

export interface CodeEvents {
  log(kind: string, text: string): void;
  ended(): void;
}

/** Checks a code program before running it: an error message with its line, or null. */
export function checkCode(c: Circuit): string | null {
  const code = c.program.code;
  if (!code || code.lang !== 'cpp') return null;
  try {
    compileSketch(code.text, codeTarget(c));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Starts a code program for a run the core has already started (its operations go to that run). */
export function startCode(c: Circuit, nl: Netlist, ev: CodeEvents): CodeRun | null {
  const code = c.program.code;
  if (!code?.text.trim()) {
    ev.log('error', 'There is no code to run yet');
    return null;
  }
  const dev = devicesOf(nl);
  if (code.lang === 'micropython') {
    const worker = new Worker(new URL('../../circuits/code/mpy-worker.ts', import.meta.url), { type: 'module' });
    let over = false;
    worker.onmessage = (m: MessageEvent<{ kind: string; text?: string }>) => {
      if (m.data.kind === 'stderr') ev.log('error', m.data.text ?? '');
      else if (m.data.kind === 'error') ev.log('error', m.data.text ?? 'The program stopped with an error');
      else if (m.data.kind === 'done' && !over) ev.log('info', 'The program has ended');
    };
    worker.postMessage({ id: c.id, code: code.text, dev });
    return {
      stop() {
        over = true;
        worker.terminate();
      },
    };
  }
  let compiled;
  try {
    compiled = compileSketch(code.text, codeTarget(c));
  } catch (e) {
    ev.log('error', e instanceof Error ? e.message : String(e));
    return null;
  }
  let raf = 0;
  let stopped = false;
  const io = new MainIo(c.id, () => {
    stopped = true;
    ev.ended();
  });
  let sketch: Sketch;
  try {
    sketch = new Sketch(compiled.js, io, dev, compiled.lineMap);
  } catch (e) {
    ev.log('error', e instanceof Error ? e.message : String(e));
    return null;
  }
  let reported = '';
  const frame = () => {
    raf = 0;
    if (stopped) return;
    const st = sketch.slice(6);
    io.pump();
    if (st.state === 'error' && reported !== 'error') {
      reported = 'error';
      ev.log('error', st.error ?? 'The sketch stopped with an error');
    } else if (st.state === 'done' && reported !== 'done') {
      reported = 'done';
      ev.log('info', 'The sketch has ended (it has no loop)');
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return {
    stop() {
      stopped = true;
      if (raf) cancelAnimationFrame(raf);
      io.pump();
    },
  };
}
