// A terminal for simulations driven by typed commands: output lines, a prompt, history (↑ ↓), Tab completion
// and tappable command chips for touch screens.

export interface TerminalOptions {
  height?: number; prompt?: string; placeholder?: string; welcome?: string; parent?: HTMLElement;
  onCommand(line: string, term: Terminal): void | Promise<void>;
  complete?(line: string): string[];
}

type Cls = 'out' | 'err' | 'ok' | 'dim' | 'hi' | 'cmd';

export class Terminal {
  el: HTMLElement;
  history: string[] = [];
  private out: HTMLElement;
  private chipRow: HTMLElement;
  private input: HTMLInputElement;
  private promptEl: HTMLElement;
  private busy = false;
  private back = -1;
  private promptText: string;

  constructor(private o: TerminalOptions) {
    this.el = document.createElement('div');
    this.el.className = 'sr-term';
    if (o.height) this.el.style.height = `${o.height}px`;
    else this.el.classList.add('fill');
    this.out = document.createElement('div');
    this.out.className = 'sr-term-out';
    this.chipRow = document.createElement('div');
    this.chipRow.className = 'sr-term-chips';
    const line = document.createElement('label');
    line.className = 'sr-term-line';
    this.promptText = o.prompt ?? '$ ';
    this.promptEl = document.createElement('span');
    this.promptEl.className = 'sr-term-prompt';
    this.promptEl.textContent = this.promptText;
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.spellcheck = false;
    this.input.autocomplete = 'off';
    this.input.setAttribute('autocapitalize', 'off');
    this.input.placeholder = o.placeholder ?? '';
    line.append(this.promptEl, this.input);
    this.el.append(this.out, this.chipRow, line);
    this.out.addEventListener('pointerup', () => {
      if (!getSelection()?.toString()) this.input.focus();
    });
    this.input.addEventListener('keydown', (e) => this.key(e));
    if (o.welcome) this.print(o.welcome, 'dim');
  }

  private key(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      const line = this.input.value;
      this.input.value = '';
      void this.run(line);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (!this.history.length) return;
      if (e.key === 'ArrowUp') this.back = this.back < 0 ? this.history.length - 1 : Math.max(0, this.back - 1);
      else this.back = this.back < 0 ? -1 : this.back + 1;
      if (this.back >= this.history.length) this.back = -1;
      this.input.value = this.back < 0 ? '' : this.history[this.back];
    } else if (e.key === 'Tab' && this.o.complete) {
      e.preventDefault();
      const list = this.o.complete(this.input.value) ?? [];
      if (list.length === 1) this.input.value = list[0];
      else if (list.length > 1) {
        const common = list.reduce((a, b) => {
          let i = 0;
          while (i < a.length && a[i] === b[i]) i++;
          return a.slice(0, i);
        });
        if (common.length > this.input.value.length) this.input.value = common;
        else this.print(list.join('   '), 'dim');
      }
    } else if (e.key === 'l' && e.ctrlKey) {
      e.preventDefault();
      this.clear();
    }
  }

  print(text: string, cls: Cls = 'out') {
    for (const part of String(text ?? '').split('\n')) {
      const d = document.createElement('div');
      d.className = `sr-t-${cls}`;
      d.textContent = part || '\u00a0';
      this.out.appendChild(d);
    }
    // Keep the scrollback within bounds.
    while (this.out.childElementCount > 2000) this.out.firstElementChild!.remove();
    this.out.scrollTop = this.out.scrollHeight;
  }
  clear() {
    this.out.textContent = '';
  }
  prompt(text: string) {
    this.promptText = text;
    this.promptEl.textContent = text;
  }
  focus() {
    this.input.focus();
  }
  /** Runs a line as if it had been typed (waits for a command still running). */
  async run(line: string): Promise<void> {
    while (this.busy) await new Promise((r) => setTimeout(r, 30));
    this.print(this.promptText + line, 'cmd');
    if (line.trim() && this.history[this.history.length - 1] !== line) this.history.push(line);
    this.back = -1;
    if (!line.trim()) return;
    this.busy = true;
    this.input.disabled = true;
    try {
      await this.o.onCommand(line, this);
    } catch (e) {
      this.print(String((e as Error)?.message ?? e), 'err');
    } finally {
      this.busy = false;
      this.input.disabled = false;
    }
  }
  /** Tappable commands above the input line: cmd runs at once (the label if not given); insert only fills the line. */
  chips(list: { label: string; cmd?: string; insert?: string; title?: string }[]) {
    this.chipRow.textContent = '';
    for (const c of list ?? []) {
      const b = document.createElement('button');
      b.className = 'sr-chip';
      b.textContent = c.label;
      if (c.title) b.title = c.title;
      b.onclick = () => {
        if (c.insert !== undefined) {
          this.input.value = c.insert;
          this.input.focus();
          // Put the cursor inside a pair of quotes left open for typing.
          const q = c.insert.lastIndexOf('""');
          if (q >= 0) this.input.setSelectionRange(q + 1, q + 1);
        } else void this.run(c.cmd ?? c.label);
      };
      this.chipRow.appendChild(b);
    }
  }
}
