// A MicroPython program simulated in a worker: it may block (time.sleep, busy loops), so it talks to
// the core with blocking requests — operations out, the board's inputs back, a wait in between.
// Messages: { id, code, dev } in; { kind: 'stderr' | 'error' | 'done', text? } out.
// The MicroPython loader is served as a file of its own (bundling it trips the bundler) and imported here.
import mpyUrl from '@micropython/micropython-webassembly-pyscript/micropython.mjs?url';
import wasmUrl from '@micropython/micropython-webassembly-pyscript/micropython.wasm?url';
import type { Inputs } from './arduino';
import type { Devices } from './devices';
import { bridge, printLine, runProgram, type SyncIo } from './mpy';

class Stopped extends Error {}

class SyncLink implements SyncIo {
  private ops: Record<string, any>[] = [];
  private inp: Inputs = { din: {}, ain: {}, dev: {}, msgs: [] };
  private t0 = performance.now();
  private stop = false;
  constructor(private id: string) {}
  send(op: Record<string, any>) {
    this.ops.push(op);
    if (this.ops.length >= 400) this.sync(0);
  }
  inputs() {
    return this.inp;
  }
  now() {
    return performance.now() - this.t0;
  }
  stopped() {
    return this.stop;
  }
  sync(wait: number) {
    if (this.stop) throw new Stopped('stopped');
    const x = new XMLHttpRequest();
    x.open('POST', '/api/circuits/ext', false);
    x.setRequestHeader('content-type', 'application/json');
    x.send(JSON.stringify({ id: this.id, ops: this.ops.splice(0), wait: Math.max(0, Math.round(wait)) }));
    const r = JSON.parse(x.responseText || '{}');
    if (r.stop) {
      this.stop = true;
      throw new Stopped('stopped');
    }
    this.inp.din = r.din ?? {};
    this.inp.ain = r.ain ?? {};
    this.inp.dev = r.dev ?? {};
    for (const m of r.msgs ?? []) this.inp.msgs.push(m);
  }
}

self.onmessage = async (e: MessageEvent<{ id: string; code: string; dev: Devices }>) => {
  const { id, code, dev } = e.data;
  const post = (m: { kind: string; text?: string }) => (self as unknown as Worker).postMessage(m);
  const link = new SyncLink(id);
  const b = bridge(link, dev);
  try {
    const { loadMicroPython } = (await import(/* @vite-ignore */ mpyUrl)) as typeof import('@micropython/micropython-webassembly-pyscript/micropython.mjs');
    const mp = await loadMicroPython({ url: wasmUrl, stdout: (l) => printLine(link, l), stderr: (l) => post({ kind: 'stderr', text: l }), stdin: b.stdin });
    runProgram(mp, code, link, dev, b);
    post({ kind: 'done' });
  } catch (err) {
    if (link.stopped() || err instanceof Stopped || String(err).includes('stopped')) post({ kind: 'done' });
    else post({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
  }
};
