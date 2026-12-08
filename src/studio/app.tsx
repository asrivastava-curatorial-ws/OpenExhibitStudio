// Studio shell: workspace rail, top bar (title, save state, undo/redo, Try it), command palette
// (Ctrl+K) and keyboard shortcuts.

import { useEffect, useRef, useState } from 'preact/hooks';
import { doc, project, dirty, workspace, trying, setTrying, save, saveAs, undo, redo, canUndo, canRedo, coreState, sceneId, selection, type Workspace } from './state';
import { HomeWorkspace } from './home';
import { ScreensWorkspace } from './screens';
import { InteractionsWorkspace } from './interactions';
import { TimelineWorkspace } from './timeline';
import { MediaWorkspace } from './media';
import { InstallationWorkspace, instSel, instTab } from './installation';
import { HardwareWorkspace } from './hardware';
import { AudienceWorkspace } from './audience';
import { BoothWorkspace } from './booth';
import { BookWorkspace } from './book';
import { PublishWorkspace } from './publish';
import { TryItWindow, useTryShortcut } from './preview';
import { checkExhibit } from './check';
import { LAYER } from '../shared/defs';
import { Toasts, Dialogs } from '../ui/kit';

const RAIL: { id: Workspace; icon: string; label: string; needsDoc: boolean }[] = [
  { id: 'home', icon: '⌂', label: 'Home', needsDoc: false },
  { id: 'screens', icon: '▣', label: 'Screens', needsDoc: true },
  { id: 'interactions', icon: '⚡', label: 'Interact', needsDoc: true },
  { id: 'timeline', icon: '⏱', label: 'Timeline', needsDoc: true },
  { id: 'media', icon: '🖼', label: 'Media', needsDoc: true },
  { id: 'installation', icon: '📽', label: 'Install', needsDoc: true },
  { id: 'hardware', icon: '🔌', label: 'Hardware', needsDoc: true },
  { id: 'audience', icon: '📱', label: 'Audience', needsDoc: true },
  { id: 'booth', icon: '📷', label: 'Booth', needsDoc: true },
  { id: 'book', icon: '📖', label: 'Book', needsDoc: true },
  { id: 'publish', icon: '🚀', label: 'Publish', needsDoc: true },
];

export function App() {
  const [palette, setPalette] = useState(false);
  useTryShortcut();
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const inField = (e.target as HTMLElement)?.closest?.('input,textarea,select');
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); if (e.shiftKey) saveAs(); else save(); }
      else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true); }
      else if (mod && !inField && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (mod && !inField && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
      else if (mod && /^[1-9]$/.test(e.key)) {
        const w = RAIL[Number(e.key) - 1];
        if (w && (!w.needsDoc || doc.value)) { e.preventDefault(); workspace.value = w.id; }
      }
    };
    window.addEventListener('keydown', k);
    const leave = (e: BeforeUnloadEvent) => { if (dirty.value) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', leave);
    return () => { window.removeEventListener('keydown', k); window.removeEventListener('beforeunload', leave); };
  }, []);

  const d = doc.value;
  const ws = !d && workspace.value !== 'home' ? 'home' : workspace.value === 'projection' ? 'installation' : workspace.value;
  const problems = d ? checkExhibit(d).filter((p) => p.level === 'error').length : 0;
  return (
    <div class="shell">
      <div class="topbar">
        <img src="/icon.svg" style={{ width: '24px', height: '24px' }} />
        <span class="title">{d ? d.title : 'OpenExhibit Studio'}</span>
        {d && <span class={`pill ${dirty.value ? 'yellow' : ''}`} title={project.value?.dir}>{project.value?.readOnly ? 'read-only' : dirty.value ? 'unsaved' : 'saved'}</span>}
        <span class="spacer" />
        {d && (
          <>
            <button class="icon ghost" title="Undo (Ctrl+Z)" disabled={!canUndo.value} onClick={undo}>↶</button>
            <button class="icon ghost" title="Redo (Ctrl+Y)" disabled={!canRedo.value} onClick={redo}>↷</button>
            <button class="ghost" title="Find anything (Ctrl+K)" onClick={() => setPalette(true)}>⌕ Find</button>
            {problems > 0 && <button class="ghost" style={{ color: 'var(--red)' }} title="Problems to fix" onClick={() => (workspace.value = 'publish')}>✗ {problems}</button>}
            <button class={trying.value ? 'blue' : 'primary'} title="Play the exhibit while you edit (F5)" onClick={() => setTrying(!trying.value)}>{trying.value ? '■ Stop' : '▶ Try it'}</button>
            <button title="Save (Ctrl+S)" onClick={() => save()}>Save</button>
          </>
        )}
      </div>
      <nav class="rail">
        {RAIL.map((r, i) => (
          <button key={r.id} class={ws === r.id ? 'active' : ''} disabled={r.needsDoc && !d} title={`${r.label} (Ctrl+${i + 1})`} onClick={() => (workspace.value = r.id)}>
            {r.icon}<span>{r.label}</span>
          </button>
        ))}
      </nav>
      <main class="main">
        {!coreState.value.connected && <div class="banner">Connecting to the OpenExhibit core… (your work is kept)</div>}
        {ws === 'home' && <HomeWorkspace />}
        {d && ws === 'screens' && <ScreensWorkspace />}
        {d && ws === 'interactions' && <InteractionsWorkspace />}
        {d && ws === 'timeline' && <TimelineWorkspace />}
        {d && ws === 'media' && <MediaWorkspace />}
        {d && ws === 'installation' && <InstallationWorkspace />}
        {d && ws === 'hardware' && <HardwareWorkspace />}
        {d && ws === 'audience' && <AudienceWorkspace />}
        {d && ws === 'booth' && <BoothWorkspace />}
        {d && ws === 'book' && <BookWorkspace />}
        {d && ws === 'publish' && <PublishWorkspace />}
      </main>
      {d && trying.value && <TryItWindow />}
      {palette && <Palette onClose={() => setPalette(false)} />}
      <Toasts />
      <Dialogs />
    </div>
  );
}

interface Hit { kind: string; label: string; detail?: string; run: () => void }

function Palette(p: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const d = doc.value;
  const hits: Hit[] = [];
  const go = (w: Workspace) => () => (workspace.value = w);
  for (const r of RAIL) if (!r.needsDoc || d) hits.push({ kind: 'workspace', label: r.label === 'Install' ? 'Installation' : r.label === 'Interact' ? 'Interactions' : r.label, run: go(r.id) });
  hits.push({ kind: 'command', label: trying.value ? 'Stop Try it' : 'Try it', run: () => setTrying(!trying.value) });
  hits.push({ kind: 'command', label: 'Save', run: () => save() }, { kind: 'command', label: 'Save as…', run: () => saveAs() });
  if (d) {
    for (const s of d.scenes) {
      hits.push({ kind: 'scene', label: s.name, detail: `${s.width}×${s.height}`, run: () => { sceneId.value = s.id; selection.value = []; workspace.value = 'screens'; } });
      for (const l of s.layers) hits.push({ kind: 'layer', label: l.name, detail: `${LAYER[l.type]?.label ?? l.type} · ${s.name}`, run: () => { sceneId.value = s.id; selection.value = [l.id]; workspace.value = 'screens'; } });
    }
    for (const o of d.installation.outputs) hits.push({ kind: 'output', label: o.name, detail: o.kind, run: () => { instSel.value = { kind: 'output', id: o.id }; instTab.value = 'displays'; workspace.value = 'installation'; } });
    for (const s of d.screens) hits.push({ kind: 'screen', label: s.name, detail: `${s.width}×${s.height}`, run: () => { instSel.value = { kind: 'screen', id: s.id }; workspace.value = 'installation'; } });
    for (const v of d.devices) hits.push({ kind: 'device', label: v.name, detail: v.transport, run: go('hardware') });
    for (const t of d.timelines) hits.push({ kind: 'timeline', label: t.name, run: go('timeline') });
    for (const k of d.audience.decks) hits.push({ kind: 'deck', label: k.title, detail: `${k.slides.length} slides`, run: go('audience') });
    for (const r of d.rules) if (r.name) hits.push({ kind: 'interaction', label: r.name, run: go('interactions') });
    for (const a of Object.values(d.assets)) hits.push({ kind: 'file', label: a.name, detail: a.kind, run: go('media') });
  }
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = hits.filter((h) => words.every((w) => `${h.label} ${h.kind} ${h.detail ?? ''}`.toLowerCase().includes(w))).slice(0, 60);
  const pick = (h?: Hit) => { if (!h) return; p.onClose(); h.run(); };
  return (
    <div class="modal-back" style={{ alignItems: 'flex-start', background: '#01040980' }} onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div class="palette" data-ui>
        <input ref={input} type="text" value={q} placeholder="Find a workspace, scene, layer, output, device, file…" onInput={(e) => { setQ(e.currentTarget.value); setI(0); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') p.onClose();
            else if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(list.length - 1, i + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(0, i - 1)); }
            else if (e.key === 'Enter') pick(list[i]);
          }} />
        <div class="results">
          {list.map((h, k) => (
            <div key={k} class={`res${k === i ? ' on' : ''}`} onMouseEnter={() => setI(k)} onClick={() => pick(h)}>
              <span class="kind">{h.kind}</span><span class="grow">{h.label}</span>{h.detail && <span class="small muted">{h.detail}</span>}
            </div>
          ))}
          {!list.length && <div class="empty">Nothing matches.</div>}
        </div>
      </div>
    </div>
  );
}
