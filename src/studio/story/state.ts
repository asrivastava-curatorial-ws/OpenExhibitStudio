// Story workspace state: the story, the view and the entry chosen, and changes.

import { signal, computed } from '@preact/signals';
import type { Story, StoryEntry } from '../../shared/model';
import { newId } from '../../shared/model';
import { newStory } from '../../shared/story';
import { doc, update } from '../state';

export type View = 'entries' | 'entry' | 'map' | 'timeline' | 'tree' | 'graph' | 'canvas';

export const storyId = signal('');
export const view = signal<View>('entries');
/** The map, timeline, tree, graph or board shown. */
export const viewId = signal('');
/** The entry chosen (its page, or the inspector beside a view). */
export const entryId = signal('');
export const editing = signal(false);
export const search = signal('');
export const kindFilter = signal('');
/** Pages visited, for Back. */
export const history = signal<{ view: View; viewId: string; entryId: string }[]>([]);

export const story = computed<Story | null>(() => {
  const list = doc.value?.stories ?? [];
  return list.find((s) => s.id === storyId.value) ?? list[0] ?? null;
});

export function changeStory(fn: (s: Story) => void, key = '') {
  const id = story.value?.id;
  if (!id) return;
  update((d) => {
    const s = d.stories?.find((x) => x.id === id);
    if (s) fn(s);
  }, key);
}

export function changeEntry(id: string, fn: (e: StoryEntry) => void, key = '') {
  changeStory((s) => {
    const e = s.entries.find((x) => x.id === id);
    if (e) fn(e);
  }, key || `st-e-${id}`);
}

export function entry(id: string | undefined): StoryEntry | null {
  return (id && story.value?.entries.find((e) => e.id === id)) || null;
}

export function kindOf(kind: string) {
  return story.value?.kinds.find((k) => k.id === kind) ?? { id: kind, name: kind, icon: '•', color: '#8b949e', fields: [] };
}

export function makeStory(name: string): Story {
  const s = newStory(name, newId('ST'));
  update((d) => void (d.stories ??= []).push(s));
  storyId.value = s.id;
  return s;
}

export function addEntry(kind: string, name = ''): string {
  const e: StoryEntry = { id: newId('SE'), kind, name: name || `New ${kindOf(kind).name.toLowerCase()}`, summary: '', body: '', tags: [], fields: {} };
  changeStory((s) => void s.entries.push(e));
  return e.id;
}

/** Opens an entry's page (remembering where we were). */
export function openEntry(id: string) {
  history.value = [...history.value.slice(-30), { view: view.value, viewId: viewId.value, entryId: entryId.value }];
  entryId.value = id;
  view.value = 'entry';
  editing.value = false;
}

export function back() {
  const h = history.value;
  const last = h[h.length - 1];
  if (!last) {
    view.value = 'entries';
    return;
  }
  history.value = h.slice(0, -1);
  view.value = last.view;
  viewId.value = last.viewId;
  entryId.value = last.entryId;
}

export function show(v: View, id = '') {
  view.value = v;
  viewId.value = id;
}

export function deleteEntry(id: string) {
  changeStory((s) => {
    s.entries = s.entries.filter((e) => e.id !== id);
    s.relations = s.relations.filter((r) => r.from !== id && r.to !== id);
    for (const e of s.entries) {
      if (e.parents) e.parents = e.parents.filter((p) => p !== id);
      if (e.partners) e.partners = e.partners.filter((p) => p !== id);
    }
    for (const m of s.maps) for (const it of m.items) if (it.entry === id) delete it.entry;
    for (const t of s.timelines) t.items = t.items.filter((it) => it.entry !== id || it.title);
    for (const c of s.canvases) c.cards = c.cards.filter((k) => k.entry !== id);
  });
  if (entryId.value === id) {
    entryId.value = '';
    if (view.value === 'entry') view.value = 'entries';
  }
}
