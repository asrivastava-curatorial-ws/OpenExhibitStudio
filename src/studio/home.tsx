// Start page: new exhibit (blank or from a layout), open, recent, examples and 0.3 import.

import { useEffect, useState } from 'preact/hooks';
import { makeExhibit } from '../shared/defs';
import { TEMPLATES, applyTemplate } from '../shared/templates';
import { import03 } from '../shared/import03';
import { api, dialog } from '../shared/api';
import { doc, setDoc, openPath, workspace, project } from './state';
import { Field, Text, Section, Empty, Modal, toast, errorToast } from '../ui/kit';

export function HomeWorkspace() {
  const [recent, setRecent] = useState<any[]>([]);
  const [examples, setExamples] = useState<any[]>([]);
  const [creating, setCreating] = useState(false);
  const [info, setInfo] = useState<any>({});
  const [notes, setNotes] = useState<string[] | null>(null);
  useEffect(() => {
    api('/api/project/recent').then((r) => setRecent(r.recent ?? [])).catch(() => {});
    fetch('/examples/index.json').then((r) => (r.ok ? r.json() : [])).then(setExamples).catch(() => {});
    api('/api/info').then(setInfo).catch(() => {});
  }, []);
  const openFolder = async () => {
    const [p] = await dialog({ kind: 'folder', title: 'Open an exhibit folder' });
    if (p) await openPath(p);
  };
  const openPackage = async () => {
    const [p] = await dialog({ kind: 'open', title: 'Open an exhibit package', filters: [{ name: 'OpenExhibit package', ext: ['oex'] }] });
    if (p) await openPath(p);
  };
  const import3 = async () => {
    const [p] = await dialog({ kind: 'folder', title: 'Choose the OpenExhibit 0.3 project folder (with project.oes.json)' });
    if (!p) return;
    try {
      const r = await api('/api/project/legacy', { path: p });
      const { doc: d, notes } = import03(r.doc);
      const made = await api('/api/project/new', { doc: d, copyFrom: r.dir });
      setDoc(made.doc, made.summary);
      setNotes(notes);
      toast(`Imported into ${made.summary.dir}`, 'ok', 6000);
    } catch (e) {
      errorToast(e);
    }
  };
  const example = async (name: string) => {
    try {
      const r = await api('/api/project/example', { name });
      setDoc(r.doc, r.summary);
    } catch (e) {
      errorToast(e);
    }
  };
  return (
    <div class="scroll" style={{ height: '100%' }}>
      <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '28px 20px' }}>
        <div class="row" style={{ marginBottom: '18px' }}>
          <img src="/icon.svg" style={{ width: '44px', height: '44px' }} />
          <div class="grow">
            <h1 style={{ margin: 0 }}>OpenExhibit Studio</h1>
            <div class="muted small">Interactive exhibits, projection mapping, live audiences and green-screen booths — offline and open source. {info.version ? `Version ${info.version}.` : ''}</div>
          </div>
          {doc.value && <button class="primary" onClick={() => (workspace.value = 'screens')}>Continue “{doc.value.title}” →</button>}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '18px' }}>
          <div>
            <div class="card" style={{ marginBottom: '16px' }}>
              <h3 style={{ marginTop: 0 }}>Start</h3>
              <div class="row" style={{ flexWrap: 'wrap' }}>
                <button class="primary" onClick={() => setCreating(true)}>＋ New exhibit</button>
                <button onClick={openFolder}>Open folder…</button>
                <button onClick={openPackage}>Open package (.oex)…</button>
                <button onClick={import3}>Import a 0.3 project…</button>
              </div>
              <p class="hint">An exhibit is a folder with <code>exhibit.json</code> and its media. Studio saves as you work and keeps a recovery copy.</p>
            </div>
            <Section title="Examples">
              {!examples.length && <Empty>No examples in this build.</Empty>}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '8px' }}>
                {examples.map((x) => (
                  <button key={x.name} class="card" style={{ textAlign: 'left', whiteSpace: 'normal', cursor: 'pointer' }} onClick={() => example(x.name)}>
                    <div style={{ fontWeight: 600 }}>{x.title}</div>
                    <div class="small muted">{x.summary}</div>
                  </button>
                ))}
              </div>
            </Section>
          </div>
          <div>
            <Section title="Recent">
              {!recent.length && <Empty>Exhibits you open appear here.</Empty>}
              <div class="list">
                {recent.map((r) => (
                  <div key={r.dir} class={`item${project.value?.dir === r.dir ? ' selected' : ''}`} onClick={() => openPath(r.dir)} title={r.dir} style={{ alignItems: 'start' }}>
                    <div class="grow"><div>{r.title}</div><div class="small muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.dir}</div></div>
                  </div>
                ))}
              </div>
            </Section>
            <Section title="Keyboard">
              <div class="small muted" style={{ lineHeight: 1.9 }}>
                <div><kbd>Ctrl</kbd>+<kbd>S</kbd> save · <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo · <kbd>Ctrl</kbd>+<kbd>Y</kbd> redo</div>
                <div><kbd>F5</kbd> Try it · <kbd>Ctrl</kbd>+<kbd>K</kbd> find anything</div>
                <div><kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>9</kbd> workspaces</div>
                <div>Runner: <kbd>F10</kbd> operator · <kbd>F12</kbd> hardware off</div>
              </div>
            </Section>
          </div>
        </div>
      </div>
      {creating && <NewExhibit onClose={() => setCreating(false)} />}
      {notes && (
        <Modal title="Imported from 0.3" onClose={() => setNotes(null)}>
          {notes.length ? <ul>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul> : <p>Everything converted.</p>}
          <p class="hint">Check Installation (displays and calibration) and Hardware (ports) before playing.</p>
        </Modal>
      )}
    </div>
  );
}

function NewExhibit(p: { onClose: () => void }) {
  const [title, setTitle] = useState('My exhibit');
  const [layout, setLayout] = useState('Custom');
  const [dir, setDir] = useState('');
  const groups = [...new Set(TEMPLATES.map((t) => t.group))];
  const create = async () => {
    try {
      const d = applyTemplate(makeExhibit(title.trim() || 'My exhibit'), layout);
      const r = await api('/api/project/new', { doc: d, dir });
      setDoc(r.doc, r.summary);
      workspace.value = layout === 'Custom' ? 'screens' : 'installation';
      p.onClose();
    } catch (e) {
      errorToast(e);
    }
  };
  return (
    <Modal title="New exhibit" onClose={p.onClose} wide actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={create}>Create</button></>}>
      <div class="grid2">
        <Field label="Title"><Text value={title} onChange={setTitle} live /></Field>
        <Field label="Folder (empty = Documents/OpenExhibit)">
          <div class="row"><div class="grow"><Text value={dir} onChange={setDir} live mono /></div><button onClick={async () => { const [f] = await dialog({ kind: 'folder', title: 'Choose an empty folder' }); if (f) setDir(f); }}>…</button></div>
        </Field>
      </div>
      <p class="hint">Choose a starting layout — or Custom for a blank start. Every layout can be changed freely afterwards: add or remove screens, computers, monitors, projectors and 3D surfaces.</p>
      <div class="scroll" style={{ maxHeight: '48vh' }}>
        {groups.map((g) => (
          <div key={g} style={{ marginBottom: '10px' }}>
            <h3>{g}</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: '6px' }}>
              {TEMPLATES.filter((t) => t.group === g).map((t) => (
                <button key={t.name} class="card" style={{ textAlign: 'left', whiteSpace: 'normal', cursor: 'pointer', outline: layout === t.name ? '2px solid var(--accent)' : 'none' }} onClick={() => setLayout(t.name)} onDblClick={create}>
                  <div style={{ fontWeight: 600 }}>{t.name}</div>
                  <div class="small muted">{t.summary}</div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}
