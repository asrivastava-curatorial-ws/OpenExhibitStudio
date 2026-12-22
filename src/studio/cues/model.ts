// Cue lists in the Studio: where cues are, how they are numbered, made, copied, grouped and moved, and what is
// wrong with them. The cue engine itself runs in the core (src-tauri/src/cues.rs).

import { signal } from '@preact/signals';
import type { Exhibit, ShowCue, ShowCueList, ShowCueType } from '../../shared/model';
import { newId } from '../../shared/model';
import { KINDS, cloneCues, flat, kindOf, newCue, nextNumber } from '../../shared/cuelist';

export { KINDS, cloneCues, flat, kindOf, newCue, nextNumber };
export type { CueKind } from '../../shared/cuelist';
import { api } from '../../shared/api';
import { errorToast } from '../../ui/kit';
import { doc, setTrying, trying, update } from '../state';
import type { CuesState } from '../../shared/cuetime';
import { coreState } from '../state';

export const listId = signal('');
export const selection = signal<string[]>([]);
export const anchor = signal('');
export const showMode = signal(false);
export const collapsed = signal<Set<string>>(new Set());
export const clipboard = signal<ShowCue[]>([]);

export const COLORS: [string, string][] = [['', 'None'], ['#da3633', 'Red'], ['#f0883e', 'Orange'], ['#d29922', 'Yellow'], ['#3fb950', 'Green'], ['#58a6ff', 'Blue'], ['#bc8cff', 'Purple']];

export function lists(): ShowCueList[] {
  return doc.value?.cueLists ?? [];
}

export function currentList(): ShowCueList | null {
  const all = lists();
  return all.find((l) => l.id === listId.value) ?? all[0] ?? null;
}

export function allCues(d: Exhibit | null = doc.value): ShowCue[] {
  const out: ShowCue[] = [];
  for (const l of d?.cueLists ?? []) flat(l.cues, out);
  return out;
}

export function cueById(id: string | undefined, d: Exhibit | null = doc.value): ShowCue | null {
  if (!id) return null;
  return allCues(d).find((c) => c.id === id) ?? null;
}

export interface Row {
  cue: ShowCue;
  depth: number;
  parent: ShowCue | null;
}

/** What the table shows: cues in order, with the children of open groups. */
export function rows(list: ShowCueList | null, closed: Set<string>): Row[] {
  const out: Row[] = [];
  const walk = (cues: ShowCue[], depth: number, parent: ShowCue | null) => {
    for (const c of cues) {
      out.push({ cue: c, depth, parent });
      if (c.type === 'group' && c.children && !closed.has(c.id)) walk(c.children, depth + 1, c);
    }
  };
  if (list) walk(list.cues, 0, null);
  return out;
}

export interface Place {
  list: ShowCueList;
  arr: ShowCue[];
  i: number;
  parent: ShowCue | null;
}

export function locate(d: Exhibit, id: string): Place | null {
  for (const list of d.cueLists ?? []) {
    const find = (arr: ShowCue[], parent: ShowCue | null): Place | null => {
      for (let i = 0; i < arr.length; i++) {
        if (arr[i].id === id) return { list, arr, i, parent };
        const k = arr[i].children;
        if (k) {
          const r = find(k, arr[i]);
          if (r) return r;
        }
      }
      return null;
    };
    const r = find(list.cues, null);
    if (r) return r;
  }
  return null;
}

/** A label people read for a cue: "12 · House to half". */
export function cueLabel(c: ShowCue | null | undefined): string {
  if (!c) return '';
  const name = c.name || defaultName(c);
  return c.number ? `${c.number} · ${name}` : name;
}

/** What an unnamed cue is called in the list (as a cue program names cues by what they do). */
export function defaultName(c: ShowCue, d: Exhibit | null = doc.value): string {
  const target = () => {
    const t = cueById(c.target, d);
    return t ? (t.number ? `cue ${t.number}` : `“${t.name || kindOf(t.type).label}”`) : '(no target)';
  };
  switch (c.type) {
    case 'audio':
    case 'video':
      return d?.assets[c.asset ?? '']?.name ?? `${kindOf(c.type).label} (no file)`;
    case 'text':
      return (c.text ?? '').split('\n')[0].slice(0, 40) || 'Text';
    case 'fade':
      return `Fade ${target()}`;
    case 'light':
      return `Lights (${c.levels?.length ?? 0} channel${c.levels?.length === 1 ? '' : 's'})`;
    case 'network':
      return c.net?.kind === 'http' ? `HTTP ${c.net.method || 'GET'} ${c.net.url ?? ''}` : c.net?.kind === 'osc' ? `OSC ${c.net.address ?? ''}` : `${(c.net?.kind ?? 'udp').toUpperCase()} ${c.net?.host ?? ''}:${c.net?.port ?? ''}`;
    case 'theatre': {
      const t = c.theatre;
      const dev = d?.devices.find((x) => x.id === t?.device)?.name ?? '4D theatre';
      return t?.command === 'play' ? `${dev}: play ${t.code ?? 1}` : t?.command === 'black' ? `${dev}: black ${t.on === false ? 'off' : 'on'}` : `${dev}: ${t?.command ?? 'play'}`;
    }
    case 'midi':
      return c.midi?.kind === 'msc' ? `MSC ${c.midi.msc?.command ?? 'go'} ${c.midi.msc?.cue ?? ''}` : `MIDI ${c.midi?.kind ?? ''}`;
    case 'timecode':
      return `Timecode ${c.tc?.op ?? 'start'}`;
    case 'wait':
      return 'Wait';
    case 'memo':
      return 'Memo';
    case 'group':
      return 'Group';
    case 'script':
      return 'Script';
    case 'exhibit':
      return `Exhibit (${c.actions?.length ?? 0} action${c.actions?.length === 1 ? '' : 's'})`;
    default:
      return `${kindOf(c.type).label} ${target()}`;
  }
}

/** Why a cue cannot do its job (shown as a red mark), or ''. */
export function problem(c: ShowCue, d: Exhibit | null = doc.value): string {
  const k = kindOf(c.type);
  if (k.target && c.type !== 'goto' && !cueById(c.target, d)) return c.target ? 'Its target cue is gone' : 'Choose a target cue';
  if (c.type === 'goto' && !cueById(c.target, d)) return 'Choose the cue to go to';
  if ((c.type === 'audio' || c.type === 'video') && !(c.asset && d?.assets[c.asset])) return c.asset ? 'Its file is gone' : 'Choose a file';
  if (c.type === 'fade') {
    const f = c.fade ?? {};
    if (![f.level, f.pan, f.opacity, f.x, f.y, f.scale].some((v) => v !== undefined) && !f.stopWhenDone) return 'Choose what to fade';
  }
  if (c.type === 'target' && !cueById(c.newTarget, d)) return 'Choose the new target';
  if (c.type === 'light' && !(c.levels?.length)) return 'Add light levels';
  if (c.type === 'network') {
    const n = c.net;
    if (!n) return 'Set where it sends';
    if (n.kind === 'http' ? !n.url : !n.host || !n.port) return n.kind === 'http' ? 'Enter the address (URL)' : 'Enter the host and port';
  }
  if (c.type === 'theatre' && !d?.devices.some((x) => x.id === c.theatre?.device && x.transport === '5dx')) return 'Choose the 4D theatre (add a 5Dx theatre in Hardware)';
  if (c.type === 'group' && !(c.children?.length)) return '';
  return '';
}

/** Seconds a cue's action lasts, as far as the Studio can tell (Infinity: until stopped; null: none). */
export function actionLength(c: ShowCue, d: Exhibit | null = doc.value): number | null {
  switch (c.type) {
    case 'audio':
    case 'video': {
      const a = d?.assets[c.asset ?? ''];
      const loops = c.loops ?? 1;
      if (!a?.duration) return c.duration && c.duration > 0 ? c.duration * Math.max(1, loops) : Infinity;
      const end = c.end && c.end > 0 ? Math.min(c.end, a.duration) : a.duration;
      const pass = Math.max(0, end - (c.start ?? 0)) / (c.rate || 1);
      return loops === 0 ? Infinity : pass * loops;
    }
    case 'text':
      return c.duration && c.duration > 0 ? c.duration : Infinity;
    case 'fade':
    case 'light':
    case 'wait':
      return c.duration ?? 0;
    case 'group':
      if (c.mode === 'timeline') {
        let end = 0;
        for (const k of c.children ?? []) {
          const len = actionLength(k, d);
          end = Math.max(end, (k.preWait || 0) + (len === null ? 0 : len));
        }
        return end;
      }
      return null;
    default:
      return null;
  }
}

/** The selected cues that are not inside another selected cue, in list order. */
export function topSelected(d: Exhibit): ShowCue[] {
  const sel = new Set(selection.value);
  const out: ShowCue[] = [];
  const walk = (arr: ShowCue[]) => {
    for (const c of arr) {
      if (sel.has(c.id)) out.push(c);
      else if (c.children) walk(c.children);
    }
  };
  const l = d.cueLists?.find((x) => x.id === (currentList()?.id ?? ''));
  if (l) walk(l.cues);
  return out;
}

/** Puts cues after the last selected cue (or at the end of the list) and selects them. */
export function insertCues(cues: ShowCue[]) {
  const list = currentList();
  if (!list || !cues.length) return;
  update((d) => {
    const l = d.cueLists!.find((x) => x.id === list.id)!;
    const last = selection.value.length ? locate(d, selection.value[selection.value.length - 1]) : null;
    if (last && last.list.id === l.id) last.arr.splice(last.i + 1, 0, ...cues);
    else l.cues.push(...cues);
  });
  selection.value = cues.map((c) => c.id);
  anchor.value = cues[0].id;
}

export function addCue(type: ShowCueType) {
  let list = currentList();
  if (!list) {
    addList();
    list = currentList();
    if (!list) return;
  }
  const d = doc.value!;
  const lastSel = selection.value.length ? cueById(selection.value[selection.value.length - 1], d) : null;
  const before = lastSel ?? flat(list.cues).at(-1) ?? null;
  const c = newCue(type, type === 'memo' ? '' : nextNumber(list, before));
  // A cue that acts on another takes the selected cue as its target.
  if (kindOf(type).target && lastSel) c.target = lastSel.id;
  // A fade of a sound, picture or text fades it out and stops it, unless changed.
  if (type === 'fade' && lastSel?.type === 'audio') c.fade = { ...c.fade, level: -60, stopWhenDone: true };
  if (type === 'fade' && lastSel?.type === 'video') c.fade = { ...c.fade, level: -60, opacity: 0, stopWhenDone: true };
  if (type === 'fade' && lastSel?.type === 'text') c.fade = { ...c.fade, opacity: 0, stopWhenDone: true };
  insertCues([c]);
}

export function addList() {
  const n = lists().length + 1;
  const l: ShowCueList = { id: newId('QL'), name: n === 1 ? 'Main Cue List' : `Cue List ${n}`, cues: [], panic: 1, doubleGo: 0.3 };
  update((d) => void (d.cueLists ??= []).push(l));
  listId.value = l.id;
  selection.value = [];
}

export function deleteSelected() {
  const ids = new Set(selection.value);
  if (!ids.size) return;
  update((d) => {
    const walk = (arr: ShowCue[]) => {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (ids.has(arr[i].id)) arr.splice(i, 1);
        else if (arr[i].children) walk(arr[i].children!);
      }
    };
    for (const l of d.cueLists ?? []) walk(l.cues);
  });
  selection.value = [];
}

export function groupSelected() {
  const d = doc.value;
  if (!d) return;
  const top = topSelected(d);
  if (!top.length) return;
  const list = currentList()!;
  const g = newCue('group', nextNumber(list, top[0]));
  g.name = 'Group';
  update((dd) => {
    const first = locate(dd, top[0].id);
    if (!first) return;
    const at = first.arr;
    const index = first.i;
    const moved: ShowCue[] = [];
    for (const c of top) {
      const p = locate(dd, c.id);
      if (!p) continue;
      moved.push(p.arr.splice(p.i, 1)[0]);
    }
    g.children = moved;
    at.splice(Math.min(index, at.length), 0, g);
  });
  selection.value = [g.id];
}

export function duplicateSelected() {
  const d = doc.value;
  if (!d) return;
  const top = topSelected(d);
  if (!top.length) return;
  const copies = cloneCues(top);
  const list = currentList()!;
  for (const c of copies) if (c.number) c.number = nextNumber(list, top.at(-1)!);
  insertCues(copies);
}

/** Moves cues before or after another cue, or into a group (at its end). */
export function moveCues(ids: string[], to: string, where: 'before' | 'after' | 'into') {
  if (ids.includes(to)) return;
  update((d) => {
    // Not into itself or its own children.
    const target = locate(d, to);
    if (!target) return;
    for (const id of ids) {
      const p = locate(d, id);
      if (p && flat(p.arr[p.i].children ?? []).some((x) => x.id === to)) return;
    }
    const moved: ShowCue[] = [];
    for (const id of ids) {
      const p = locate(d, id);
      if (p) moved.push(p.arr.splice(p.i, 1)[0]);
    }
    const t = locate(d, to)!;
    if (where === 'into' && t.arr[t.i].type === 'group') (t.arr[t.i].children ??= []).push(...moved);
    else t.arr.splice(where === 'before' ? t.i : t.i + 1, 0, ...moved);
  });
}

export function changeCue(id: string, fn: (c: ShowCue) => void, key = '') {
  update((d) => {
    const p = locate(d, id);
    if (p) fn(p.arr[p.i]);
  }, key);
}

export function changeList(id: string, fn: (l: ShowCueList) => void, key = '') {
  update((d) => {
    const l = d.cueLists?.find((x) => x.id === id);
    if (l) fn(l);
  }, key);
}

// ---------------------------------------------------------------- the running show

export function cuesState(): CuesState | undefined {
  return coreState.value.state?.cues as CuesState | undefined;
}

/** Where each list's playhead is while the exhibit is not running (GO starts there). */
export const localHead = signal<Record<string, string>>({});

/** The cue standing by in a list. */
export function playhead(list: ShowCueList | null): string {
  if (!list) return '';
  if (trying.value) {
    const st = cuesState();
    if (st?.lists[list.id]) return st.lists[list.id].playhead;
  }
  return localHead.value[list.id] ?? list.cues[0]?.id ?? '';
}

/** Sends a command to the cue engine; GO, start and load begin Try it first when the exhibit is not running. */
export async function command(body: Record<string, unknown>) {
  const list = String(body.list ?? currentList()?.id ?? '');
  try {
    if (!trying.value) {
      if (body.cmd === 'playhead') {
        localHead.value = { ...localHead.value, [list]: String(body.cue ?? '') };
        return;
      }
      if (!['go', 'start', 'load'].includes(String(body.cmd))) return;
      await setTrying(true);
      if (!trying.value) return;
      const head = localHead.value[list];
      if (head !== undefined && body.cmd === 'go') await api('/api/cues', { list, cmd: 'playhead', cue: head });
    }
    await api('/api/cues', { ...body, list });
  } catch (e) {
    errorToast(e);
  }
}

export const go = () => command({ cmd: 'go' });
