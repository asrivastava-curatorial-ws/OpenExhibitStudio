// Keyboard shortcuts of the Film workspace: every action with its default keys, the keys chosen
// on this computer (kept by the core in film.json), and one dispatcher. Pages add handlers for
// their own actions while they are shown; actions of the shown page come before the others.

import { signal } from '@preact/signals';
import { api } from '../../shared/api';

/** Where an action works: everywhere in Film, on the timeline pages (Cut, Edit), on Colour or on Photo. */
export type KeyScope = 'film' | 'timeline' | 'colour' | 'photo';

export interface KeyAction {
  id: string;
  name: string;
  group: string;
  scope: KeyScope;
  keys: string[];
}

const A = (group: string, scope: KeyScope, list: [string, string, string[]][]): KeyAction[] =>
  list.map(([id, name, keys]) => ({ id, name, group, scope, keys }));

const PAGE_NAMES = ['Media', 'Photo', 'Cut', 'Edit', 'Composite', 'Colour', 'Sound', 'Deliver'];

export const KEY_ACTIONS: KeyAction[] = [
  ...A('Pages', 'film', PAGE_NAMES.map((n, i) => [`page-${n.toLowerCase()}`, `${n} page`, [`Shift+${i + 1}`]])),
  ...A('Playback', 'film', [
    ['play', 'Play / stop', ['Space']],
    ['shuttle-back', 'Play backwards (again: faster)', ['J']],
    ['stop', 'Stop (dynamic trim: put the edit here)', ['K']],
    ['shuttle-forward', 'Play forwards (again: faster)', ['L']],
    ['frame-back', 'Back one frame', ['Left']],
    ['frame-forward', 'Forwards one frame', ['Right']],
    ['second-back', 'Back one second', ['Shift+Left']],
    ['second-forward', 'Forwards one second', ['Shift+Right']],
    ['prev-edit', 'Previous cut', ['Up']],
    ['next-edit', 'Next cut', ['Down']],
    ['prev-marker', 'Previous marker', ['Shift+Up']],
    ['next-marker', 'Next marker', ['Shift+Down']],
    ['go-start', 'To the start', ['Home']],
    ['go-end', 'To the end', ['End']],
    ['switch-viewer', 'Source or timeline viewer', ['Q']],
    ['match-frame', 'Match frame', ['F']],
  ]),
  ...A('Marks', 'film', [
    ['mark-in', 'Mark in', ['I']],
    ['mark-out', 'Mark out', ['O']],
    ['clear-in', 'Clear the in mark', ['Alt+I']],
    ['clear-out', 'Clear the out mark', ['Alt+O']],
    ['mark-clip', 'Mark the clip under the playhead', ['X']],
    ['clear-marks', 'Clear both marks', ['Alt+X']],
    ['add-marker', 'Add a marker', ['M']],
  ]),
  ...A('Tools', 'film', [
    ['tool-select', 'Select tool', ['A']],
    ['tool-trim', 'Trim tool', ['T']],
    ['tool-blade', 'Blade tool', ['B']],
    ['tool-dynamic', 'Dynamic trim', ['W']],
    ['snapping', 'Snapping on or off', ['N']],
    ['linked-selection', 'Linked selection on or off', ['Ctrl+Shift+L']],
    ['zoom-in', 'Zoom the timeline in', ['Ctrl+=']],
    ['zoom-out', 'Zoom the timeline out', ['Ctrl+-']],
    ['zoom-fit', 'Show the whole timeline', ['Shift+Z']],
  ]),
  ...A('Editing', 'film', [
    ['insert', 'Insert', ['F9']],
    ['overwrite', 'Overwrite', ['F10']],
    ['ripple-overwrite', 'Ripple overwrite', ['Shift+F10']],
    ['replace', 'Replace', ['F11']],
    ['fit-to-fill', 'Fit to fill', ['Shift+F11']],
    ['place-on-top', 'Place on top', ['F12']],
    ['append', 'Append at the end', ['Shift+F12']],
    ['split', 'Split at the playhead', ['Ctrl+B', 'Ctrl+\\']],
    ['lift', 'Delete and leave the gap', ['Backspace']],
    ['ripple-delete', 'Delete and close the gap', ['Delete', 'Shift+Backspace']],
    ['disable', 'Enable or disable clips', ['D']],
    ['transition', 'Add a transition', ['Ctrl+T']],
    ['transition-video', 'Add a picture transition', ['Ctrl+Alt+T']],
    ['transition-audio', 'Add a sound transition', ['Ctrl+Shift+T']],
    ['copy', 'Copy', ['Ctrl+C']],
    ['cut', 'Cut', ['Ctrl+X']],
    ['paste', 'Paste', ['Ctrl+V']],
    ['paste-insert', 'Paste as an insert', ['Ctrl+Shift+V']],
    ['select-all', 'Select all clips', ['Ctrl+A']],
    ['deselect', 'Select nothing', ['Escape']],
    ['nudge-left', 'Nudge a frame left', [',']],
    ['nudge-right', 'Nudge a frame right', ['.']],
    ['nudge-left-5', 'Nudge five frames left', ['Shift+,']],
    ['nudge-right-5', 'Nudge five frames right', ['Shift+.']],
  ]),
  ...A('Multicam', 'timeline', [
    ...Array.from({ length: 9 }, (_, i) => [`angle-${i + 1}`, `Cut to angle ${i + 1}`, [`${i + 1}`]] as [string, string, string[]]),
    ...Array.from({ length: 9 }, (_, i) => [`switch-angle-${i + 1}`, `Switch the clip to angle ${i + 1}`, [`Alt+${i + 1}`]] as [string, string, string[]]),
  ]),
  ...A('Colour', 'colour', [
    ['node-serial', 'Add a serial node', ['Alt+S']],
    ['node-parallel', 'Add a parallel node', ['Alt+P']],
    ['node-layer', 'Add a layer node', ['Alt+L']],
    ['node-outside', 'Add an outside node', ['Alt+O']],
    ['node-toggle', 'Turn the node on or off', ['Ctrl+D']],
    ['highlight', 'Highlight what the key selects', ['Shift+H']],
  ]),
  ...A('Photo', 'photo', [
    ...Array.from({ length: 6 }, (_, i) => [`rate-${i}`, i ? `${i} star${i > 1 ? 's' : ''}` : 'No stars', [`${i}`]] as [string, string, string[]]),
    ['pick', 'Pick', ['P']],
    ['reject', 'Reject', ['X']],
    ['unflag', 'Neither picked nor rejected', ['U']],
    ['photo-prev', 'Previous picture', ['Left']],
    ['photo-next', 'Next picture', ['Right']],
  ]),
];

const BY_ID = new Map(KEY_ACTIONS.map((a) => [a.id, a]));

/** Keys chosen on this computer, for the actions whose keys were changed. */
export const keyOverrides = signal<Record<string, string[]>>({});

export function keysFor(id: string): string[] {
  return keyOverrides.value[id] ?? BY_ID.get(id)?.keys ?? [];
}

const CODE_NAMES: Record<string, string> = {
  Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']',
  Minus: '-', Equal: '=', Backquote: '`', Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete',
  Escape: 'Escape', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert',
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down',
  NumpadAdd: '=', NumpadSubtract: '-', NumpadEnter: 'Enter',
};

/** The key combination of an event: modifiers (Ctrl stands for ⌘ too), then the key by its place on the keyboard. */
export function comboOf(e: KeyboardEvent): string | null {
  const code = e.code || '';
  let key: string | undefined;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (/^Numpad[0-9]$/.test(code)) key = code.slice(6);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code;
  else key = CODE_NAMES[code];
  if (!key) {
    // Keyboards that report no code: go by the key.
    const k = e.key;
    if (!k || ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Unidentified'].includes(k)) return null;
    key = k === ' ' ? 'Space' : k.startsWith('Arrow') ? k.slice(5) : k.length === 1 ? k.toUpperCase() : k;
  }
  const mods = [e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : ''].filter(Boolean);
  return [...mods, key].join('+');
}

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** A combination as people read it on this computer. */
export function showCombo(c: string): string {
  if (!MAC) return c;
  return c.replace(/^Ctrl\+/, '⌘').replace(/Alt\+/, '⌥').replace(/Shift\+/, '⇧');
}

function pageScope(page: string): KeyScope[] {
  if (page === 'colour') return ['colour', 'film'];
  if (page === 'photo') return ['photo', 'film'];
  if (page === 'edit' || page === 'cut') return ['timeline', 'film'];
  return ['film'];
}

/** The actions on a combination for a page: the page's own first. */
export function actionsOn(combo: string, page: string): KeyAction[] {
  const scopes = pageScope(page);
  return KEY_ACTIONS.filter((a) => scopes.includes(a.scope) && keysFor(a.id).includes(combo)).sort((a, b) => scopes.indexOf(a.scope) - scopes.indexOf(b.scope));
}

/**
 * Other actions of the same place (Film, the timeline pages, Colour, Photo) that a combination
 * would clash with, in `map` or the keys in use. A page's own keys may repeat Film's: on that page
 * the page's action comes first (the arrows move between pictures on the Photo page).
 */
export function clashes(id: string, combo: string, map?: Record<string, string[]>): KeyAction[] {
  const me = BY_ID.get(id);
  if (!me) return [];
  return KEY_ACTIONS.filter((a) => a.id !== id && a.scope === me.scope && (map?.[a.id] ?? keysFor(a.id)).includes(combo));
}

type Handler = (e: KeyboardEvent) => boolean | void;
const handlers = new Map<string, Handler[]>();

/** Adds a handler for an action while a page is shown (returns the remover). A handler returning false passes the key on. */
export function onAction(id: string, fn: Handler): () => void {
  const list = handlers.get(id) ?? [];
  list.push(fn);
  handlers.set(id, list);
  return () => {
    const l = handlers.get(id);
    if (l) handlers.set(id, l.filter((x) => x !== fn));
  };
}

export function onActions(map: Record<string, Handler>): () => void {
  const off = Object.entries(map).map(([id, fn]) => onAction(id, fn));
  return () => off.forEach((f) => f());
}

/** Runs the action on the event's keys, if any; true when one took it. */
export function dispatchKey(e: KeyboardEvent, page: string): boolean {
  const combo = comboOf(e);
  if (!combo) return false;
  for (const a of actionsOn(combo, page)) {
    const list = handlers.get(a.id);
    const h = list?.[list.length - 1];
    if (h && h(e) !== false) return true;
  }
  return false;
}

export async function loadKeys() {
  try {
    const r = await api<{ keys: Record<string, string[]> }>('/api/film/keys');
    keyOverrides.value = r.keys ?? {};
  } catch {
    keyOverrides.value = {};
  }
}

export async function saveKeys(next: Record<string, string[]>) {
  // Only what differs from the defaults is kept.
  const out: Record<string, string[]> = {};
  for (const [id, ks] of Object.entries(next)) {
    const d = BY_ID.get(id)?.keys ?? [];
    if (ks.length !== d.length || ks.some((k, i) => k !== d[i])) out[id] = ks;
  }
  keyOverrides.value = out;
  await api('/api/film/keys', { keys: out });
}
