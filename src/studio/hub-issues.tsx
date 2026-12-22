// The hub's issues: what is broken where, how urgent, who reported it, photos and other files, a
// thread of notes, and its status until it is fixed. Staff report issues from the staff page too.

import { useState } from 'preact/hooks';
import { api, saveFile } from '../shared/api';
import { Field, Select, Text, Empty, Modal, Tabs, confirmBox, errorToast, toast } from '../ui/kit';
import type { HubData, Issue, IssueFile } from '../hub/types';
import { ago } from './hub';

const fileUrl = (issue: string, f: IssueFile) => `/api/hub/issues/${issue}/files/${encodeURIComponent(f.name)}`;
const isPicture = (n: string) => /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(n);
const size = (b: number) => (b < 1024 ? `${b} B` : b < 1 << 20 ? `${Math.round(b / 1024)} KB` : `${(b / (1 << 20)).toFixed(1)} MB`);

/** Sends files to an issue; returns how many went. */
export async function attach(issue: string, files: FileList | File[], by = ''): Promise<number> {
  let n = 0;
  for (const f of Array.from(files)) {
    const r = await fetch(`/api/hub/issues/${issue}/files`, { method: 'POST', body: f, credentials: 'same-origin', headers: { 'x-file-name': encodeURIComponent(f.name), 'x-by': encodeURIComponent(by), 'content-type': 'application/octet-stream' } });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    n++;
  }
  return n;
}

export function Issues(p: { d: HubData; reload: () => void }) {
  const [show, setShow] = useState<'open' | 'all'>('open');
  const [edit, setEdit] = useState<Issue | null>(null);
  const list = p.d.issues.filter((i) => show === 'all' || i.status !== 'done').sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
  const name = (id: string) => p.d.components.find((c) => c.id === id)?.name ?? id;
  return (
    <div class="scroll" style={{ padding: '14px', height: '100%' }}>
      <div class="hub-narrow">
        <div class="row">
          <Tabs value={show} onChange={setShow} tabs={[['open', 'Open'], ['all', 'All']]} />
          <span class="spacer" />
          <button class="primary" onClick={() => setEdit({ id: '', title: '', details: '', priority: 'normal', status: 'open', components: [] })}>＋ Issue</button>
        </div>
        {!list.length && <Empty>No {show === 'open' ? 'open ' : ''}issues.</Empty>}
        {list.map((i) => (
          <div key={i.id} class={`hub-issue ${i.priority} ${i.status}`} onClick={() => setEdit(i)}>
            <div class="row"><b class="grow">{i.title}</b>{(i.files?.length ?? 0) > 0 && <span class="small muted">📎 {i.files!.length}</span>}{(i.notes?.length ?? 0) > 0 && <span class="small muted">💬 {i.notes!.length}</span>}<span class={`pill ${i.status === 'done' ? 'green' : i.status === 'working' ? 'warn' : ''}`}>{i.status === 'working' ? 'being fixed' : i.status}</span></div>
            {i.details && <div class="small">{i.details}</div>}
            <div class="small muted">{i.priority} priority{i.components.length ? ` · ${i.components.map(name).join(', ')}` : ''}{i.by ? ` · reported by ${i.by}` : ''} · {ago(i.updated)}</div>
          </div>
        ))}
      </div>
      {edit && <IssueModal key={edit.id || 'new'} issue={edit} d={p.d} close={() => setEdit(null)} reload={p.reload} />}
    </div>
  );
}

function IssueModal(p: { issue: Issue; d: HubData; close: () => void; reload: () => void }) {
  const [edit, setEdit] = useState<Issue>(p.issue);
  const [note, setNote] = useState('');
  const [picked, setPicked] = useState<File[]>([]);
  const [view, setView] = useState<IssueFile | null>(null);
  const current = p.d.issues.find((i) => i.id === edit.id);
  const files = current?.files ?? [];
  const notes = current?.notes ?? [];
  const save = async () => {
    try {
      const r = await api('/api/hub/issues', { ...edit, note });
      if (picked.length) await attach(r.id, picked);
      p.close();
      p.reload();
    } catch (e) { errorToast(e); }
  };
  const addNow = async (fl: FileList | null) => {
    if (!fl?.length) return;
    if (!edit.id) { setPicked([...picked, ...Array.from(fl)]); return; }
    try { const n = await attach(edit.id, fl); toast(`${n} file${n === 1 ? '' : 's'} added`, 'ok'); p.reload(); } catch (e) { errorToast(e); }
  };
  return (
    <Modal wide title={edit.id ? 'Issue' : 'New issue'} onClose={p.close} actions={<>
      {edit.id && <button class="danger" onClick={async () => { if (await confirmBox('Delete this issue?', 'Its files and notes go too.', 'Delete', true)) { await api(`/api/hub/issues/${edit.id}`, undefined, 'DELETE'); p.close(); p.reload(); } }}>Delete</button>}
      <button onClick={p.close}>Cancel</button><button class="primary" disabled={!edit.title.trim()} onClick={save}>Save</button></>}>
      <Field label="What is wrong"><Text value={edit.title} onChange={(title) => setEdit({ ...edit, title })} live /></Field>
      <Field label="Details"><Text value={edit.details} onChange={(details) => setEdit({ ...edit, details })} multiline live /></Field>
      <div class="grid2">
        <Field label="Priority"><Select value={edit.priority} onChange={(priority) => setEdit({ ...edit, priority })} options={[['low', 'Low'], ['normal', 'Normal'], ['high', 'High']]} /></Field>
        <Field label="Status"><Select value={edit.status} onChange={(status) => setEdit({ ...edit, status })} options={[['open', 'Open'], ['working', 'Being fixed'], ['done', 'Done']]} /></Field>
      </div>
      <Field label="Affects">
        <div class="row wrap">{p.d.components.map((c) => <button key={c.id} class={`chip${edit.components.includes(c.id) ? ' on' : ''}`} onClick={() => setEdit({ ...edit, components: edit.components.includes(c.id) ? edit.components.filter((x) => x !== c.id) : [...edit.components, c.id] })}>{c.name}</button>)}</div>
      </Field>
      <Field label="Photos and files">
        <div class="hub-files">
          {files.map((f) => (
            <div key={f.name} class="hub-file">
              {isPicture(f.name) ? <img src={fileUrl(edit.id, f)} alt={f.name} onClick={() => setView(f)} /> : <div class="hub-file-ic" onClick={() => setView(f)}>📄</div>}
              <div class="small line" title={f.name}>{f.name}</div>
              <div class="small muted">{size(f.size)}{f.by ? ` · ${f.by}` : ''}</div>
              <div class="row">
                <button class="small ghost" title="Save a copy" onClick={async () => { try { const b = await (await fetch(fileUrl(edit.id, f), { credentials: 'same-origin' })).blob(); await saveFile(f.name, b); } catch (e) { errorToast(e); } }}>⤓</button>
                <button class="small ghost danger" title="Remove" onClick={async () => { if (await confirmBox(`Remove ${f.name}?`, '', 'Remove', true)) api(fileUrl(edit.id, f), undefined, 'DELETE').then(p.reload).catch(errorToast); }}>✕</button>
              </div>
            </div>
          ))}
          {picked.map((f, k) => <div key={`n${k}`} class="hub-file new"><div class="hub-file-ic">📎</div><div class="small line">{f.name}</div><div class="small muted">added on Save</div></div>)}
          <label class="hub-file add button">＋ Add<input type="file" multiple hidden onChange={(e) => { addNow(e.currentTarget.files); e.currentTarget.value = ''; }} /></label>
        </div>
      </Field>
      <Field label="Notes">
        <div class="hub-log">
          {notes.map((n, k) => <div key={k} class="small"><span class="muted">{new Date(n.at).toLocaleString()}{n.by ? ` · ${n.by}` : ''}</span> {n.text}</div>)}
          {!notes.length && <div class="small muted">No notes yet.</div>}
        </div>
        <Text value={note} onChange={setNote} live placeholder="Add a note (what was done, parts ordered, who to call): saved with the issue" />
      </Field>
      {current?.created && <p class="small muted">Reported {new Date(current.created).toLocaleString()}{current.by ? ` by ${current.by}` : ''}{current.closedAt ? ` · fixed ${new Date(current.closedAt).toLocaleString()}` : ''}</p>}
      {view && (
        <Modal wide title={view.name} onClose={() => setView(null)}>
          {isPicture(view.name) ? <img class="hub-view" src={fileUrl(edit.id, view)} alt={view.name} />
            : /\.(mp4|webm|mov)$/i.test(view.name) ? <video class="hub-view" src={fileUrl(edit.id, view)} controls />
            : <p class="hint">This file opens in its own program: save a copy (⤓) to open it.</p>}
        </Modal>
      )}
    </Modal>
  );
}
