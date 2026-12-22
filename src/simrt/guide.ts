// Guided experiments (sim.guide): a list of questions to try, and for the one running a card over the stage
// with its step, a hint, progress dots, Next for steps without a test, and the outro that says what was seen.

import { h } from './lib/index';
import { markdownLine, markdownBlock } from './md';

export interface Step { text: string | (() => string); hint?: string; done?(): boolean; hold?: number; enter?(): void }
export interface Experiment { id: string; title: string; minutes?: number; level?: string; setup?(): void; steps: Step[]; outro?: string }
export interface GuideDef { intro?: string; open?: boolean; experiments: Experiment[]; onStart?(e: Experiment): void; onFinish?(e: Experiment): void; onStop?(e: Experiment): void }

export interface GuideHost {
  stage: HTMLElement;
  /** Opens a sheet over the stage with a title; returns its body and a closer. */
  sheet(title: string, body: Node): { close(): void };
  /** Adds a button to the title bar. */
  barButton(label: string, title: string, onClick: () => void): HTMLButtonElement;
  fail(e: unknown): void;
  beep(kind: 'ok' | 'tick'): void;
  /** Tells the exhibit about progress (rules can react). */
  report(what: 'start' | 'step' | 'finish' | 'stop', id: string, step?: number): void;
}

export class Guide {
  active: Experiment | null = null;
  private step = 0;
  private held = 0;
  private card: HTMLElement | null = null;
  private textEl: HTMLElement | null = null;
  private shown = '';
  private finished = false;
  private raf = 0;
  private last = 0;
  private listSheet: { close(): void } | null = null;

  constructor(private def: GuideDef, private host: GuideHost) {
    if (!def?.experiments?.length) return;
    host.barButton('Experiments', 'Guided experiments', () => this.openList());
    if (def.open) setTimeout(() => this.openList(), 0);
  }

  openList() {
    const body = h('div.sr-guide-list');
    if (this.def.intro) body.appendChild(h('div.sr-text', markdownBlock(this.def.intro)));
    for (const e of this.def.experiments) {
      const meta = [e.minutes ? `${e.minutes} min` : '', e.level ?? ''].filter(Boolean).join(' · ');
      body.appendChild(
        h('button.sr-guide-item', { type: 'button', dataset: { id: e.id }, onclick: () => { this.listSheet?.close(); this.start(e.id); } },
          h('span.sr-guide-title', markdownLine(e.title)), meta ? h('span.sr-guide-meta', meta) : null, h('span.sr-guide-steps', `${e.steps.length} steps`)),
      );
    }
    this.listSheet = this.host.sheet('Guided experiments', body);
  }

  start(id: string) {
    const e = this.def.experiments.find((x) => x.id === id);
    if (!e) return;
    if (this.active) this.stop(true);
    this.active = e;
    this.step = 0;
    this.held = 0;
    this.finished = false;
    try {
      e.setup?.();
      this.def.onStart?.(e);
    } catch (err) {
      this.host.fail(err);
      return;
    }
    this.host.report('start', e.id);
    this.render();
    this.enter();
    this.last = performance.now();
    cancelAnimationFrame(this.raf);
    const tick = (now: number) => {
      this.raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      this.poll(dt);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop(quiet = false) {
    const e = this.active;
    cancelAnimationFrame(this.raf);
    this.card?.remove();
    this.card = null;
    this.active = null;
    if (e && !quiet && !this.finished) {
      this.def.onStop?.(e);
      this.host.report('stop', e.id);
    }
  }

  private enter() {
    const s = this.active?.steps[this.step];
    try {
      s?.enter?.();
    } catch (err) {
      this.host.fail(err);
    }
  }

  private textOf(s: Step): string {
    try {
      return typeof s.text === 'function' ? s.text() : s.text;
    } catch {
      return '';
    }
  }

  private poll(dt: number) {
    const e = this.active;
    if (!e || this.finished) return;
    const s = e.steps[this.step];
    if (!s) return;
    const t = this.textOf(s);
    if (t !== this.shown && this.textEl) {
      this.shown = t;
      this.textEl.textContent = '';
      this.textEl.appendChild(markdownLine(t));
    }
    if (!s.done) return;
    let ok = false;
    try {
      ok = !!s.done();
    } catch (err) {
      this.host.fail(err);
      return;
    }
    this.held = ok ? this.held + dt : 0;
    if (this.held >= (s.hold ?? 0.6)) this.next();
  }

  next() {
    const e = this.active;
    if (!e) return;
    this.host.report('step', e.id, this.step + 1);
    this.step++;
    this.held = 0;
    if (this.step >= e.steps.length) {
      this.finished = true;
      this.host.beep('ok');
      this.def.onFinish?.(e);
      this.host.report('finish', e.id);
      this.render();
      return;
    }
    this.host.beep('tick');
    this.render();
    this.enter();
  }

  private render() {
    const e = this.active;
    if (!e) return;
    this.card?.remove();
    const dots = h('div.sr-guide-dots', e.steps.map((_, i) => h(`i${i < this.step ? '.done' : i === this.step && !this.finished ? '.now' : ''}`)));
    const card = h('div.sr-guide-card', h('div.sr-guide-head', h('span.sr-guide-name', markdownLine(e.title)), h('button.sr-btn.sr-small', { type: 'button', title: 'Stop this experiment', onclick: () => this.stop() }, '✕')), dots);
    if (this.finished) {
      card.appendChild(h('div.sr-guide-outro', markdownBlock(e.outro ?? 'Well done.')));
      card.appendChild(h('div.sr-buttons', h('button.sr-btn.primary', { type: 'button', onclick: () => this.stop(true) }, 'Done'), h('button.sr-btn', { type: 'button', onclick: () => this.openList() }, 'Another experiment')));
    } else {
      const s = e.steps[this.step];
      this.shown = this.textOf(s);
      this.textEl = h('div.sr-guide-text', markdownLine(this.shown));
      card.appendChild(h('div.sr-guide-count', `Step ${this.step + 1} of ${e.steps.length}`));
      card.appendChild(this.textEl);
      const row = h('div.sr-buttons');
      if (s.hint) {
        const hint = h('div.sr-guide-hint', markdownLine(s.hint));
        hint.style.display = 'none';
        row.appendChild(h('button.sr-btn', { type: 'button', onclick: () => (hint.style.display = hint.style.display ? '' : 'none') }, 'Hint'));
        card.appendChild(hint);
      }
      if (!s.done) row.appendChild(h('button.sr-btn.primary', { type: 'button', onclick: () => this.next() }, 'Next'));
      card.appendChild(row);
    }
    this.card = card;
    this.host.stage.appendChild(card);
  }

  api() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const g = this;
    return {
      start: (id: string) => g.start(id),
      stop: () => g.stop(),
      get active() {
        return g.active;
      },
    };
  }
}
