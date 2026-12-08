// A WebSocket that reconnects by itself and keeps a show clock (for answer timers).

import { Clock } from '../shared/api';

export class AudSocket {
  ws: WebSocket | null = null;
  clock = new Clock();
  connected = false;
  private timer = 0;
  private closed = false;
  private retry = 500;

  constructor(private path: string, private onMessage: (m: any) => void, private onOpen?: (s: AudSocket) => void, private onState?: (connected: boolean) => void) {
    this.connect();
  }

  private connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}${this.path}`);
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.retry = 500;
      this.onState?.(true);
      this.onOpen?.(this);
      const ping = () => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'ping', t0: performance.now() }));
      ping();
      clearInterval(this.timer);
      this.timer = window.setInterval(ping, 4000);
    };
    ws.onmessage = (e) => {
      let m: any;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.t === 'pong') return this.clock.sample(m.t0, m.ts);
      if (typeof m.now === 'number') this.clock.set(m.now);
      this.onMessage(m);
    };
    ws.onclose = () => {
      this.connected = false;
      clearInterval(this.timer);
      this.onState?.(false);
      if (!this.closed) {
        setTimeout(() => this.connect(), this.retry);
        this.retry = Math.min(5000, this.retry * 1.6);
      }
    };
  }

  send(m: unknown) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.ws?.close();
  }
}

/** Seconds left on a timed question (null when untimed). */
export function secondsLeft(view: any, now: number): number | null {
  if (view?.paused != null) return Math.max(0, view.paused / 1000);
  if (!view?.deadline) return null;
  return Math.max(0, (view.deadline - now) / 1000);
}
