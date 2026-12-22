// The effects library of the Edit page: video and sound transitions, titles, generators, effects,
// and the exhibit's own pictures (sketches, animations, holograms, scenes, networks …) as clips.
// Drag onto the timeline (transitions onto a cut, effects onto a clip), or double-click.

import { useState } from 'preact/hooks';
import type { ExhibitSourceKind, FilmClip, FilmSource } from '../../shared/film';
import { AUDIO_TRANSITIONS, clipEnd, defaultVideo, exactFps, overwrite, trackOf, tracksOf, transitionSpan } from '../../shared/film';
import { newId } from '../../shared/model';
import { FILM_TRANSITIONS } from '../../engine/film/transitions';
import { TITLE_STYLES, defaultTitle } from '../../engine/film/titles';
import { EFFECTS, defaultParams } from '../../engine/live/effects';
import { GENERATORS } from '../../engine/live/generators';
import { doc } from '../state';
import { toast } from '../../ui/kit';
import { addGenerated, addSubtitle, addTitle, addTransition } from './edits';
import { changeTl, sel, timeline } from './state';

export const FX_DRAG = 'application/x-oex-film-fx';

export type LibItem =
  | { kind: 'transition'; id: string }
  | { kind: 'atransition'; id: string }
  | { kind: 'title'; id: string }
  | { kind: 'subtitle' }
  | { kind: 'generator'; id: string }
  | { kind: 'adjustment' }
  | { kind: 'effect'; id: string }
  | { kind: 'exhibit'; of: ExhibitSourceKind; id: string; name: string };

function sourceOf(item: LibItem): { src: FilmSource; name: string; seconds: number } | null {
  if (item.kind === 'title') return { src: { kind: 'title', title: defaultTitle(item.id as any) }, name: TITLE_STYLES.find((t) => t[0] === item.id)?.[1] ?? 'Title', seconds: item.id === 'scroll' ? 15 : item.id === 'crawl' ? 12 : 5 };
  if (item.kind === 'generator') {
    const g = GENERATORS.find((x) => x.id === item.id);
    return g ? { src: { kind: 'generator', gen: g.id, params: Object.fromEntries(g.params.map((p) => [p.key, structuredClone(p.default)])) as any }, name: g.name, seconds: 5 } : null;
  }
  if (item.kind === 'adjustment') return { src: { kind: 'adjustment' }, name: 'Adjustment clip', seconds: 5 };
  if (item.kind === 'exhibit') return { src: { kind: 'exhibit', of: item.of, id: item.id }, name: item.name, seconds: 10 };
  return null;
}

/** What happens when something from the library lands on the timeline. */
export function applyLibraryDrop(item: LibItem, at: { track?: string; frame: number; clip?: string }) {
  const tl = timeline();
  if (!tl) return;
  if (item.kind === 'transition' || item.kind === 'atransition') {
    const c = at.clip ? tl.clips.find((x) => x.id === at.clip) : undefined;
    if (!c) return;
    // Picture transitions go on pictures, sound transitions on sound.
    const kind = trackOf(tl, c.track)?.kind;
    if (kind === 'subtitle' || (kind === 'audio') !== (item.kind === 'atransition')) {
      toast(item.kind === 'atransition' ? 'Sound transitions go on sound clips' : 'Picture transitions go on video clips', 'info', 1600);
      return;
    }
    // Onto the cut nearer where it was dropped.
    const toEnd = at.frame - c.start > c.length / 2;
    const target = toEnd ? tl.clips.find((x) => x.track === c.track && x.start === clipEnd(c)) : c;
    if (!target) return;
    changeTl((t) => {
      const x = t.clips.find((y) => y.id === target.id);
      if (!x) return;
      x.trans = { kind: item.id, frames: Math.round(exactFps(t.fps)), align: 'centre', ease: 'linear' };
      if (!transitionSpan(t, x)?.prev) x.trans.align = 'start';
    }, 'transition');
    sel.value = [target.id];
    return;
  }
  if (item.kind === 'effect') {
    if (!at.clip) return;
    const def = EFFECTS.find((e) => e.id === item.id);
    if (!def) return;
    changeTl((t) => {
      const c = t.clips.find((x) => x.id === at.clip);
      if (c) (c.fx ??= []).push({ id: newId('FX'), fx: def.id, on: true, mix: 1, params: defaultParams(def) });
    }, 'effect');
    sel.value = [at.clip];
    return;
  }
  if (item.kind === 'subtitle') {
    import('./state').then((m) => {
      m.setPlayhead(at.frame);
      addSubtitle();
    });
    return;
  }
  const s = sourceOf(item);
  if (!s) return;
  let id = '';
  changeTl((t) => {
    const len = Math.round(s.seconds * exactFps(t.fps));
    let track = at.track && trackOf(t, at.track)?.kind === 'video' ? at.track : undefined;
    if (!track) {
      const free = tracksOf(t, 'video').find((v) => !v.locked && !t.clips.some((c) => c.track === v.id && c.start < at.frame + len && clipEnd(c) > at.frame));
      track = free?.id ?? tracksOf(t, 'video')[0]?.id;
    }
    if (!track) return;
    const c: FilmClip = { id: newId('C'), track, start: at.frame, length: len, in: 0, src: s.src, name: s.name, video: defaultVideo() };
    overwrite(t, [c]);
    id = c.id;
  }, 'library-drop');
  if (id) sel.value = [id];
}

function Item(p: { item: LibItem; label: string; icon: string; title?: string; onUse: () => void }) {
  return (
    <div class="fm-lib-item" draggable title={`${p.title ?? p.label}\nDrag onto the timeline, or double-click`}
      onDragStart={(e) => { e.dataTransfer!.setData(FX_DRAG, JSON.stringify(p.item)); e.dataTransfer!.effectAllowed = 'copy'; }}
      onDblClick={p.onUse}>
      <span class="fm-lib-icon">{p.icon}</span>
      <span class="fm-lib-name">{p.label}</span>
    </div>
  );
}

const GROUPS = ['Transitions', 'Sound transitions', 'Titles', 'Generators', 'Effects', 'From the exhibit'] as const;

export function Library() {
  const [group, setGroup] = useState<(typeof GROUPS)[number]>('Transitions');
  const [q, setQ] = useState('');
  const match = (s: string) => !q || s.toLowerCase().includes(q.toLowerCase());
  const d = doc.value;
  const exhibit: { of: ExhibitSourceKind; id: string; name: string; icon: string }[] = [
    ...(d?.sketches ?? []).map((x) => ({ of: 'sketch' as const, id: x.id, name: x.name, icon: '✺' })),
    ...(d?.animations ?? []).map((x) => ({ of: 'animation' as const, id: x.id, name: x.name, icon: '✎' })),
    ...(d?.holograms ?? []).map((x: any) => ({ of: 'hologram' as const, id: x.id, name: x.name, icon: '◬' })),
    ...(d?.sandboxes ?? []).map((x: any) => ({ of: 'sandbox' as const, id: x.id, name: x.name, icon: '⚙' })),
    ...(d?.tours ?? []).map((x: any) => ({ of: 'tour' as const, id: x.id, name: x.name, icon: '⌖' })),
    ...(d?.skies ?? []).map((x) => ({ of: 'sky' as const, id: x.id, name: x.name, icon: '✦' })),
    ...(d?.scenes ?? []).map((x) => ({ of: 'scene' as const, id: x.id, name: x.name, icon: '▣' })),
    ...(d?.networks ?? []).map((x) => ({ of: 'network' as const, id: x.id, name: x.name, icon: '⧉' })),
    ...(d?.compositions ?? []).map((x) => ({ of: 'composition' as const, id: x.id, name: x.name, icon: '🎛' })),
  ];
  const groups = (list: { group: string }[]) => [...new Set(list.map((x) => x.group))];
  return (
    <div class="fm-lib">
      <div class="fm-lib-groups">
        {GROUPS.map((g) => <button key={g} class={group === g ? 'on' : ''} onClick={() => setGroup(g)}>{g}</button>)}
      </div>
      <div class="fm-lib-main">
        <input type="search" placeholder="Find…" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        <div class="fm-lib-list">
          {group === 'Transitions' && groups(FILM_TRANSITIONS).map((g) => (
            <div key={g}>
              <div class="fm-lib-sub">{g}</div>
              {FILM_TRANSITIONS.filter((t) => t.group === g && match(t.name)).map((t) => <Item key={t.id} item={{ kind: 'transition', id: t.id }} label={t.name} icon="⧖" onUse={() => addTransition(t.id, undefined, 'video')} />)}
            </div>
          ))}
          {group === 'Sound transitions' && AUDIO_TRANSITIONS.filter((t) => match(t.name)).map((t) => <Item key={t.id} item={{ kind: 'atransition', id: t.id }} label={t.name} icon="⧖" onUse={() => addTransition(t.id, undefined, 'audio')} />)}
          {group === 'Titles' && (
            <>
              {TITLE_STYLES.filter(([, n]) => match(n)).map(([id, n]) => <Item key={id} item={{ kind: 'title', id: id }} label={n} icon="T" onUse={() => addTitle(id)} />)}
              {match('Subtitle') && <Item item={{ kind: 'subtitle' }} label="Subtitle" icon="💬" onUse={() => addSubtitle()} />}
            </>
          )}
          {group === 'Generators' && (
            <>
              {match('Adjustment clip') && <Item item={{ kind: 'adjustment' }} label="Adjustment clip" icon="◇" title="Effects, grades and transforms on it change everything under it" onUse={() => addGenerated({ kind: 'adjustment' }, 5, 'Adjustment clip')} />}
              {groups(GENERATORS).map((g) => (
                <div key={g}>
                  <div class="fm-lib-sub">{g}</div>
                  {GENERATORS.filter((x) => x.group === g && match(x.name)).map((x) => {
                    const item: LibItem = { kind: 'generator', id: x.id };
                    return <Item key={x.id} item={item} label={x.name} icon="✳" onUse={() => { const s = sourceOf(item); if (s) addGenerated(s.src, s.seconds, s.name); }} />;
                  })}
                </div>
              ))}
            </>
          )}
          {group === 'Effects' && groups(EFFECTS.filter((e) => !e.custom)).map((g) => (
            <div key={g}>
              <div class="fm-lib-sub">{g}</div>
              {EFFECTS.filter((e) => !e.custom && e.group === g && match(e.name)).map((e) => (
                <Item key={e.id} item={{ kind: 'effect', id: e.id }} label={e.name} icon="fx" onUse={() => {
                  const id = sel.value[0];
                  if (id) applyLibraryDrop({ kind: 'effect', id: e.id }, { frame: 0, clip: id });
                }} />
              ))}
            </div>
          ))}
          {group === 'From the exhibit' && (
            exhibit.length ? exhibit.filter((x) => match(x.name)).map((x) => {
              const item: LibItem = { kind: 'exhibit', of: x.of, id: x.id, name: x.name };
              return <Item key={`${x.of}:${x.id}`} item={item} label={`${x.name}`} icon={x.icon} title={`${x.of}: ${x.name}, played live on the timeline`} onUse={() => { const s = sourceOf(item); if (s) addGenerated(s.src, s.seconds, s.name); }} />;
            }) : <p class="small muted">Sketches, animations, holograms, sandboxes, tours, skies, scenes, node networks and mixer compositions of the exhibit show here, to put on the timeline as clips.</p>
          )}
        </div>
      </div>
    </div>
  );
}
