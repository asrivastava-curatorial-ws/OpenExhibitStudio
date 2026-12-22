// The control kit of simulation packs (sim.ui): sections of the side panel and tabs, the dock under the stage,
// cards over the stage, and the controls: sliders, toggles, choices, buttons, read-outs, bars, annunciators,
// tables, plots, terminals, columns.

import { h } from './lib/index';
import { markdownBlock, markdownLine } from './md';
import { Plot, type PlotOptions } from './plot';
import { Terminal, type TerminalOptions } from './terminal';
import type { Theme } from './theme';

type State = '' | 'ok' | 'warn' | 'bad';
type Option<T> = T | { value: T; label: string; title?: string };
type ButtonDef = { label: string; title?: string; kind?: 'primary' | 'danger'; onClick?(e: Event): void };

export interface KitParts { app: HTMLElement; panel: HTMLElement; panelBody: HTMLElement; dock: HTMLElement; stage: HTMLElement; theme: () => Theme; onLayout: () => void }

const optValue = <T,>(o: Option<T>): T => (o !== null && typeof o === 'object' && 'value' in (o as any) && 'label' in (o as any) ? (o as any).value : (o as T));
const optLabel = <T,>(o: Option<T>): string => (o !== null && typeof o === 'object' && 'label' in (o as any) ? String((o as any).label) : String(o));
const optTitle = <T,>(o: Option<T>): string => (o !== null && typeof o === 'object' && 'title' in (o as any) ? String((o as any).title ?? '') : '');

function decimals(step: number | undefined): number {
  if (!step || step >= 1) return 0;
  const s = String(step);
  return s.includes('e-') ? Number(s.split('e-')[1]) : (s.split('.')[1] ?? '').length;
}

/** A place controls are added to. */
export class Group {
  constructor(public el: HTMLElement, protected kit: Kit) {}
  /** Where the next control goes (columns override this). */
  protected put<T extends HTMLElement>(child: T): T {
    this.el.appendChild(child);
    return child;
  }
  note(md: string) {
    const d = this.put(h('div.sr-note'));
    const set = (m: string) => {
      d.textContent = '';
      d.appendChild(markdownLine(m));
    };
    set(md);
    return { set };
  }
  text(md: string) {
    const d = this.put(h('div.sr-text'));
    const set = (m: string) => {
      d.textContent = '';
      d.appendChild(markdownBlock(m));
    };
    set(md);
    return { set };
  }
  slider(o: { label: string; min: number; max: number; step?: number; value?: number; unit?: string; digits?: number; log?: boolean; nudge?: boolean; format?(v: number): string; onInput?(v: number): void; onChange?(v: number): void }) {
    const log = !!o.log && o.min > 0;
    const digits = o.digits ?? Math.max(decimals(o.step), log ? 2 : 0);
    const N = 1000;
    const toPos = (v: number) => (log ? (Math.log(v / o.min) / Math.log(o.max / o.min)) * N : v);
    const fromPos = (p: number) => {
      let v = log ? o.min * Math.pow(o.max / o.min, p / N) : p;
      if (o.step && !log) v = Math.round((v - o.min) / o.step) * o.step + o.min;
      if (log && o.step) v = Math.round(v / o.step) * o.step;
      return Math.min(o.max, Math.max(o.min, +v.toFixed(10)));
    };
    const input = h('input', { type: 'range' }) as HTMLInputElement;
    input.min = String(log ? 0 : o.min);
    input.max = String(log ? N : o.max);
    input.step = log ? '1' : String(o.step ?? (o.max - o.min) / 1000);
    let value = o.value ?? o.min;
    const show = h('span.sr-val');
    const text = (v: number) => (o.format ? o.format(v) : `${v.toFixed(digits)}${o.unit ? ` ${o.unit}` : ''}`).replace(/^-/, '−');
    const sync = () => {
      input.value = String(toPos(value));
      show.textContent = text(value);
    };
    const changed = (fire: 'input' | 'change' | 'both') => {
      show.textContent = text(value);
      if (fire !== 'change') o.onInput?.(value);
      if (fire !== 'input') o.onChange?.(value);
    };
    input.addEventListener('input', () => {
      value = fromPos(Number(input.value));
      changed('input');
    });
    input.addEventListener('change', () => changed('change'));
    const row = h('div.sr-row', h('span.sr-label', o.label), show);
    const wrap = h('div.sr-ctl.sr-slider', row);
    if (o.nudge) {
      const step = o.step ?? (o.max - o.min) / 100;
      const nudge = (k: number) => {
        value = log ? Math.min(o.max, Math.max(o.min, value * Math.pow(o.max / o.min, k / 50))) : Math.min(o.max, Math.max(o.min, +(value + k * step).toFixed(10)));
        sync();
        changed('both');
      };
      wrap.appendChild(h('div.sr-nudge', h('button.sr-btn.sr-small', { onclick: () => nudge(-1), title: 'Less' }, '−'), input, h('button.sr-btn.sr-small', { onclick: () => nudge(1), title: 'More' }, '+')));
    } else wrap.appendChild(input);
    this.put(wrap);
    sync();
    return {
      get value() {
        return value;
      },
      set value(v: number) {
        value = Math.min(o.max, Math.max(o.min, Number(v)));
        sync();
      },
      input,
      disable(off = true) {
        input.disabled = off;
        wrap.classList.toggle('disabled', off);
      },
    };
  }
  toggle(o: { label: string; value?: boolean; onChange?(on: boolean): void }) {
    let value = !!o.value;
    const sw = h('button.sr-switch', { role: 'switch', type: 'button' }) as HTMLButtonElement;
    const row = h('label.sr-ctl.sr-toggle', h('span.sr-label', o.label), sw);
    const sync = () => {
      sw.setAttribute('aria-checked', String(value));
      sw.classList.toggle('on', value);
    };
    sw.onclick = (e) => {
      e.preventDefault();
      value = !value;
      sync();
      o.onChange?.(value);
    };
    this.put(row);
    sync();
    return {
      get value() {
        return value;
      },
      set value(v: boolean) {
        value = !!v;
        sync();
      },
      disable(off = true) {
        sw.disabled = off;
        row.classList.toggle('disabled', off);
      },
    };
  }
  select<T>(o: { label?: string; value?: T; options: Option<T>[]; onChange?(v: T): void }) {
    let list = o.options ?? [];
    let value = o.value ?? (list.length ? optValue(list[0]) : (undefined as T));
    const sel = h('select') as HTMLSelectElement;
    const fill = () => {
      sel.textContent = '';
      list.forEach((x, i) => {
        const op = h('option', { value: String(i) }, optLabel(x)) as HTMLOptionElement;
        const t = optTitle(x);
        if (t) op.title = t;
        sel.appendChild(op);
      });
      const i = list.findIndex((x) => optValue(x) === value);
      sel.value = String(Math.max(0, i));
    };
    sel.onchange = () => {
      value = optValue(list[Number(sel.value)]);
      o.onChange?.(value);
    };
    const wrap = this.put(h('label.sr-ctl.sr-select', o.label ? h('span.sr-label', o.label) : null, sel));
    fill();
    return {
      get value() {
        return value;
      },
      set value(v: T) {
        value = v;
        fill();
      },
      options(next: Option<T>[]) {
        list = next ?? [];
        if (!list.some((x) => optValue(x) === value) && list.length) value = optValue(list[0]);
        fill();
      },
      disable(off = true) {
        sel.disabled = off;
        wrap.classList.toggle('disabled', off);
      },
    };
  }
  segmented<T>(o: { label?: string; value?: T; options: Option<T>[]; onChange?(v: T): void }) {
    const list = o.options ?? [];
    let value = o.value ?? (list.length ? optValue(list[0]) : (undefined as T));
    const row = h('div.sr-seg');
    const buttons = list.map((x) =>
      h('button.sr-btn', { type: 'button', title: optTitle(x) || undefined, onclick: () => {
        value = optValue(x);
        sync();
        o.onChange?.(value);
      } }, optLabel(x)) as HTMLButtonElement,
    );
    buttons.forEach((b) => row.appendChild(b));
    const sync = () => buttons.forEach((b, i) => b.classList.toggle('on', optValue(list[i]) === value));
    const wrap = this.put(h('div.sr-ctl', o.label ? h('span.sr-label', o.label) : null, row));
    sync();
    return {
      get value() {
        return value;
      },
      set value(v: T) {
        value = v;
        sync();
      },
      disable(off = true) {
        buttons.forEach((b) => (b.disabled = off));
        wrap.classList.toggle('disabled', off);
      },
    };
  }
  private makeButton(o: ButtonDef) {
    const b = h(`button.sr-btn${o.kind ? `.${o.kind}` : ''}`, { type: 'button', title: o.title || undefined }, o.label) as HTMLButtonElement;
    b.onclick = (e) => o.onClick?.(e);
    return {
      el: b,
      label(text: string) {
        b.textContent = text;
      },
      disable(off = true) {
        b.disabled = off;
      },
      pressed(on: boolean) {
        b.classList.toggle('on', !!on);
        b.setAttribute('aria-pressed', String(!!on));
      },
    };
  }
  button(o: ButtonDef) {
    const b = this.makeButton(o);
    this.put(h('div.sr-ctl.sr-buttons', b.el));
    return b;
  }
  buttons(list: ButtonDef[]) {
    const out = (list ?? []).map((o) => this.makeButton(o));
    this.put(h('div.sr-ctl.sr-buttons', out.map((b) => b.el)));
    return out;
  }
  readouts<K extends string>(spec: Record<K, { label: string; unit?: string; digits?: number; title?: string; format?(v: number): string }>, opts: { cols?: number } = {}) {
    const grid = this.put(h('div.sr-readouts'));
    grid.style.gridTemplateColumns = `repeat(${opts.cols ?? 2}, minmax(0, 1fr))`;
    const out: any = {};
    for (const [key, d] of Object.entries(spec) as [K, { label: string; unit?: string; digits?: number; title?: string; format?(v: number): string }][]) {
      const v = h('span.sr-ro-v', '—');
      const tile = h('div.sr-ro', { title: d.title || undefined }, h('span.sr-ro-l', d.label), h('span.sr-ro-line', v, d.unit ? h('span.sr-ro-u', d.unit) : null));
      grid.appendChild(tile);
      let last = '', lastState = '';
      let current: number | string | null = null;
      out[key] = {
        set(x: number | string, state: State = '') {
          current = x;
          const t = typeof x === 'string' ? x : d.format ? d.format(x) : Number.isFinite(x) ? x.toFixed(d.digits ?? 1).replace(/^-/, '−') : '—';
          if (t !== last) v.textContent = last = t;
          if (state !== lastState) {
            tile.classList.remove('ok', 'warn', 'bad');
            if (state) tile.classList.add(state);
            lastState = state;
          }
        },
        get value() {
          return current;
        },
      };
    }
    out.set = (values: Partial<Record<K, number | string>>) => {
      for (const [k, x] of Object.entries(values ?? {})) if (out[k] && k !== 'set') out[k].set(x as any);
    };
    return out as { set(values: Partial<Record<K, number | string>>): void } & Record<K, { set(v: number | string, state?: State): void; readonly value: number | string | null }>;
  }
  bar(o: { label: string; min?: number; max?: number; unit?: string; digits?: number; zones?: { from: number; to: number; state: State }[] }) {
    const min = o.min ?? 0, max = o.max ?? 1;
    const pct = (v: number) => `${Math.max(0, Math.min(100, ((v - min) / (max - min || 1)) * 100))}%`;
    const fill = h('div.sr-bar-fill');
    const mark = h('div.sr-bar-mark');
    mark.style.display = 'none';
    const track = h('div.sr-bar-track');
    for (const z of o.zones ?? []) {
      const zone = h(`div.sr-bar-zone.${z.state || 'ok'}`);
      zone.style.left = pct(z.from);
      zone.style.width = `calc(${pct(z.to)} - ${pct(z.from)})`;
      track.appendChild(zone);
    }
    track.append(fill, mark);
    const val = h('span.sr-val', '—');
    const wrap = this.put(h('div.sr-ctl.sr-barctl', h('div.sr-row', h('span.sr-label', o.label), val), track));
    return {
      set(v: number, m?: number) {
        fill.style.width = pct(v);
        const zone = (o.zones ?? []).find((z) => v >= z.from && v <= z.to);
        wrap.classList.remove('ok', 'warn', 'bad');
        if (zone?.state) wrap.classList.add(zone.state);
        val.textContent = `${Number.isFinite(v) ? v.toFixed(o.digits ?? 1).replace(/^-/, '−') : '—'}${o.unit ? ` ${o.unit}` : ''}`;
        if (m !== undefined && Number.isFinite(m)) {
          mark.style.display = '';
          mark.style.left = pct(m);
        } else mark.style.display = 'none';
      },
    };
  }
  annunciator(items: { id: string; label: string; title?: string }[], opts: { cols?: number } = {}) {
    const grid = this.put(h('div.sr-ann'));
    grid.style.gridTemplateColumns = `repeat(${opts.cols ?? 3}, minmax(0, 1fr))`;
    const tiles = new Map<string, { el: HTMLElement; state: string }>();
    for (const it of items ?? []) {
      const el = h('div.sr-ann-tile.off', { title: it.title || undefined }, it.label);
      grid.appendChild(el);
      tiles.set(it.id, { el, state: 'off' });
    }
    return {
      set(id: string, state: 'off' | 'ok' | 'warn' | 'alarm') {
        const t = tiles.get(id);
        if (!t || t.state === state) return;
        t.el.classList.remove(t.state);
        t.el.classList.add(state);
        t.state = state;
      },
      get(id: string) {
        return tiles.get(id)?.state ?? 'off';
      },
    };
  }
  table(o: { columns: { label: string; key: string; num?: boolean }[]; rows?: Record<string, unknown>[] }) {
    const body = h('tbody');
    const table = h('table.sr-table', h('thead', h('tr', o.columns.map((c) => h(`th${c.num ? '.num' : ''}`, c.label)))), body);
    this.put(h('div.sr-ctl.sr-tablewrap', table));
    const set = (rows: Record<string, unknown>[]) => {
      body.textContent = '';
      for (const r of rows ?? []) body.appendChild(h('tr', o.columns.map((c) => h(`td${c.num ? '.num' : ''}`, r[c.key] === undefined || r[c.key] === null ? '' : String(r[c.key])))));
    };
    set(o.rows ?? []);
    return { set };
  }
  plot(o: PlotOptions) {
    const p = new Plot({ ...o, parent: undefined }, this.kit.theme);
    (o.parent ?? this.el).appendChild(p.el);
    return p;
  }
  terminal(o: TerminalOptions) {
    const t = new Terminal(o);
    (o.parent ?? this.el).appendChild(t.el);
    return t;
  }
  columns(n = 2): Group {
    const row = this.put(h('div.sr-cols'));
    row.style.gridTemplateColumns = `repeat(${Math.max(1, n)}, minmax(0, 1fr))`;
    const cols = Array.from({ length: Math.max(1, n) }, () => row.appendChild(h('div.sr-col')));
    return new ColumnGroup(row, this.kit, cols);
  }
  add<T extends HTMLElement>(el: T): T {
    return this.put(el);
  }
}

class ColumnGroup extends Group {
  private k = 0;
  constructor(el: HTMLElement, kit: Kit, private cols: HTMLElement[]) {
    super(el, kit);
  }
  protected put<T extends HTMLElement>(child: T): T {
    const col = this.cols[this.k++ % this.cols.length];
    col.appendChild(child);
    return child;
  }
}

export class Section extends Group {
  /** Shows or hides the whole section, its heading included. */
  show(visible = true) {
    const sec = this.el.closest('.sr-sec') as HTMLElement | null;
    (sec ?? this.el).style.display = visible ? '' : 'none';
  }
}

export class Kit {
  constructor(public parts: KitParts) {}
  get theme() {
    return this.parts.theme;
  }
  configure(o: { panelWidth?: number; panelSide?: 'left' | 'right' }) {
    if (o.panelWidth) this.parts.app.style.setProperty('--panel-w', `${Math.max(200, Math.min(720, o.panelWidth))}px`);
    if (o.panelSide) this.parts.app.classList.toggle('panel-left', o.panelSide === 'left');
    this.parts.onLayout();
  }
  private section(parent: HTMLElement, title: string | null, opts: { open?: boolean; collapsible?: boolean } = {}): Section {
    const body = h('div.sr-sec-body');
    const sec = h('section.sr-sec', body);
    if (title !== null && title !== undefined) {
      const collapsible = opts.collapsible !== false;
      const head = h(`button.sr-sec-head${collapsible ? '' : '.fixed'}`, { type: 'button' }, title) as HTMLButtonElement;
      if (collapsible) head.onclick = () => sec.classList.toggle('closed');
      else head.disabled = true;
      sec.insertBefore(head, body);
      if (opts.open === false) sec.classList.add('closed');
    }
    parent.appendChild(sec);
    this.parts.app.classList.add('has-panel');
    this.parts.onLayout();
    return new Section(body, this);
  }
  panel(title: string | null, opts?: { open?: boolean; collapsible?: boolean }): Section {
    return this.section(this.parts.panelBody, title, opts);
  }
  tabs(names: string[]) {
    const bar = h('div.sr-tabs');
    const pages = names.map(() => h('div.sr-tabpage'));
    const buttons = names.map((n, i) => h('button.sr-tab', { type: 'button', onclick: () => choose(i) }, n) as HTMLButtonElement);
    buttons.forEach((b) => bar.appendChild(b));
    const choose = (i: number) => {
      pages.forEach((p, k) => (p.style.display = k === i ? '' : 'none'));
      buttons.forEach((b, k) => b.classList.toggle('on', k === i));
    };
    this.parts.panelBody.append(bar, ...pages);
    choose(0);
    this.parts.app.classList.add('has-panel');
    this.parts.onLayout();
    return pages.map((page, i) => ({
      panel: (title: string | null, opts?: { open?: boolean }) => this.section(page, title, opts),
      select: () => choose(i),
    }));
  }
  dock(): Group {
    this.parts.app.classList.add('has-dock');
    this.parts.onLayout();
    return new Group(this.parts.dock, this);
  }
  plot(o: PlotOptions) {
    if (o.parent) return new Group(o.parent, this).plot(o);
    return this.dock().plot(o);
  }
  card(pos: 'tl' | 'tr' | 'bl' | 'br' | 'tc' | 'bc', title?: string) {
    const body = h('div.sr-card-body');
    const card = h(`div.sr-card.${pos}`, title ? h('div.sr-card-title', title) : null, body);
    this.parts.stage.appendChild(card);
    const g = new Section(body, this) as Section & { show(visible?: boolean): void };
    g.show = (visible = true) => {
      card.style.display = visible ? '' : 'none';
    };
    return g;
  }
  terminal(o: TerminalOptions) {
    if (o.parent) return new Group(o.parent, this).terminal(o);
    return this.panel(null).terminal(o);
  }
  showPanel(visible = true) {
    this.parts.app.classList.toggle('no-panel', !visible);
    this.parts.onLayout();
  }
  showDock(visible = true) {
    this.parts.app.classList.toggle('no-dock', !visible);
    this.parts.onLayout();
  }
  style(css: string): HTMLStyleElement {
    const s = document.createElement('style');
    s.textContent = css;
    document.head.appendChild(s);
    return s;
  }
  h(spec: string, ...rest: any[]) {
    return h(spec, ...rest);
  }
}
