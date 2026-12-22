// On-screen keyboard for text boxes on touchscreen kiosks (physical keyboards work too).

import type { TextTarget } from './layers';
import { SCRIPTS, fromRoman, toRoman, detect, type Script } from '../shared/translit';

const ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', "'"],
  ['⇧', 'z', 'x', 'c', 'v', 'b', 'n', 'm', ',', '.', '⌫'],
  ['✕', ' ', '✓'],
];

export class Keyboard {
  private el: HTMLDivElement | null = null;
  private target: TextTarget | null = null;
  private value = '';
  private shift = false;
  /** Spelling in Roman letters for this script (off: the letters as typed). */
  private script: Script | null = null;
  private phonetic = false;
  private onKey = (e: KeyboardEvent) => {
    if (!this.target) return;
    e.preventDefault();
    if (e.key === 'Enter') this.done();
    else if (e.key === 'Escape') this.cancel();
    else if (e.key === 'Backspace') this.set(this.value.slice(0, -1));
    else if (e.key.length === 1) this.set(this.value + e.key);
  };

  constructor(private parent: HTMLElement) {}

  isOpen() {
    return !!this.target;
  }

  open(target: TextTarget) {
    this.close();
    this.target = target;
    this.script = target.script && target.script in SCRIPTS ? (target.script as Script) : null;
    this.phonetic = !!this.script;
    // Text already in the script is spelled out again in Roman letters (which read back the same).
    this.value = this.script && detect(target.value) ? toRoman(target.value, 'iast') : target.value;
    const el = document.createElement('div');
    el.setAttribute('data-ui', '');
    el.style.cssText = 'position:absolute;left:0;right:0;bottom:0;background:#0d1117f2;border-top:2px solid #30363d;padding:16px;z-index:50;font:28px "Noto Sans",sans-serif;color:#e6edf3;user-select:none';
    this.el = el;
    this.parent.appendChild(el);
    window.addEventListener('keydown', this.onKey, true);
    this.draw();
  }

  private set(v: string) {
    this.value = v.slice(0, this.target?.maxLength ?? 200);
    this.draw();
  }

  private draw() {
    if (!this.el) return;
    const el = this.el;
    el.innerHTML = '';
    const field = document.createElement('div');
    field.textContent = this.shown() || ' ';
    field.style.cssText = 'background:#161b22;border:2px solid #58a6ff;border-radius:12px;padding:12px 18px;margin:0 auto 14px;max-width:1100px;min-height:62px;white-space:pre-wrap';
    if (this.phonetic) {
      // What was typed, under the text it makes.
      const typed = document.createElement('div');
      typed.className = 'kb-typed';
      typed.textContent = this.value;
      typed.style.cssText = 'font:22px "JetBrains Mono",monospace;color:#8b949e;margin-top:6px;min-height:26px';
      field.appendChild(typed);
    }
    field.className = 'kb-field';
    el.appendChild(field);
    const rows = this.script ? [...ROWS.slice(0, -1), ['✕', this.phonetic ? 'A' : SCRIPTS[this.script].sample.slice(0, 1), ' ', '✓']] : ROWS;
    for (const row of rows) {
      const r = document.createElement('div');
      r.style.cssText = 'display:flex;gap:10px;justify-content:center;margin-bottom:10px';
      for (const k of row) {
        const b = document.createElement('button');
        const label = k.length === 1 && this.shift ? k.toUpperCase() : k;
        const toggle = row === rows[rows.length - 1] && this.script && k !== '✕' && k !== ' ' && k !== '✓';
        b.textContent = k === ' ' ? 'space' : toggle ? (this.phonetic ? 'ABC' : SCRIPTS[this.script!].sample.slice(0, 2)) : label;
        if (toggle) b.title = this.phonetic ? 'Type the letters as they are' : `Spell in Roman letters, get ${SCRIPTS[this.script!].name}`;
        const wide = k === ' ' ? 6 : k === '✓' || k === '✕' || toggle ? 2 : 1;
        b.style.cssText = `flex:0 0 ${wide * 78 + (wide - 1) * 10}px;height:74px;font:inherit;border-radius:12px;border:1px solid #30363d;background:${k === '✓' ? '#238636' : k === '✕' ? '#30363d' : '#21262d'};color:#e6edf3;cursor:pointer`;
        b.onpointerdown = (e) => {
          e.preventDefault();
          if (toggle) {
            // Switching keeps what is on the screen.
            this.value = this.phonetic ? this.shown() : toRoman(this.value, 'iast');
            this.phonetic = !this.phonetic;
            this.draw();
          } else if (k === '⌫') this.set(this.value.slice(0, -1));
          else if (k === '⇧') { this.shift = !this.shift; this.draw(); }
          else if (k === '✓') this.done();
          else if (k === '✕') this.cancel();
          else { this.set(this.value + label); if (this.shift) { this.shift = false; this.draw(); } }
        };
        r.appendChild(b);
      }
      el.appendChild(r);
    }
  }

  /** The text as it will be given: in the script when spelling phonetically. */
  private shown() {
    return this.phonetic && this.script ? fromRoman(this.value, this.script) : this.value;
  }

  private done() {
    const t = this.target;
    const v = this.shown().trim();
    this.close();
    t?.submit(v);
  }

  private cancel() {
    const t = this.target;
    this.close();
    t?.cancel();
  }

  close() {
    window.removeEventListener('keydown', this.onKey, true);
    this.el?.remove();
    this.el = null;
    this.target = null;
  }
}
