// Visitors: head counters staff tap as people arrive, and visitor forms (trackers) for surveys and
// observations — group type, age band, time spent at an exhibit (a stopwatch), a rating, comments.
// Staff fill them in on the staff page; answers download as spreadsheets and add up in Analytics.

import { useState } from 'preact/hooks';
import { api, saveFile } from '../shared/api';
import { Check, Field, Num, Select, Text, Empty, Modal, Tabs, confirmBox, errorToast, toast } from '../ui/kit';
import { FormFill } from '../hub/form';
import { FIELD_TYPES, clock, type HubData, type Tracker, type TrackerField } from '../hub/types';

const rid = (p: string) => `${p}${Math.random().toString(36).slice(2, 8)}`;

async function download(url: string, name: string) {
  try {
    const r = await fetch(url, { credentials: 'same-origin' });
    if (!r.ok) throw new Error(r.statusText);
    await saveFile(name, await r.blob(), [{ name: 'Spreadsheet (CSV)', ext: ['csv'] }]);
  } catch (e) { errorToast(e); }
}

export function Visitors(p: { d: HubData; reload: () => void }) {
  const [tab, setTab] = useState<'counters' | 'forms'>('counters');
  return (
    <div class="scroll" style={{ padding: '14px', height: '100%' }}>
      <div class="hub-narrow">
        <Tabs value={tab} onChange={setTab} tabs={[['counters', 'Counters'], ['forms', `Forms${p.d.trackers.length ? ` (${p.d.trackers.length})` : ''}`]]} />
        {tab === 'counters' ? <Counters d={p.d} reload={p.reload} /> : <Forms d={p.d} reload={p.reload} />}
      </div>
    </div>
  );
}

function Counters(p: { d: HubData; reload: () => void }) {
  const [counters, setCounters] = useState(p.d.counters);
  const [editing, setEditing] = useState(false);
  const today = new Date().toDateString();
  const sum = (id: string, day: string) => p.d.counts.filter((c) => c.counter === id && new Date(c.at).toDateString() === day).reduce((s, c) => s + c.n, 0);
  const days = Array.from({ length: 14 }, (_, i) => new Date(Date.now() - (13 - i) * 86400000).toDateString());
  const bump = (id: string, n: number) => api('/api/hub/count', { counter: id, n }).then(p.reload).catch(errorToast);
  return (
    <>
      <div class="row" style={{ marginTop: '10px' }}>
        <p class="hint grow" style={{ margin: 0 }}>Staff tap a counter as visitors arrive (here, or on the staff page on a phone). Totals by day download as a spreadsheet.</p>
        <button onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Edit counters'}</button>
        <button onClick={() => download('/api/hub/counts.csv', 'visitor-counts.csv')}>Download CSV</button>
      </div>
      {editing && (
        <div class="card" style={{ margin: '10px 0' }}>
          {counters.map((c, i) => (
            <div key={c.id} class="row" style={{ marginBottom: '4px' }}>
              <div class="grow"><Text value={c.name} onChange={(name) => setCounters(counters.map((x, k) => (k === i ? { ...x, name } : x)))} /></div>
              <button class="icon ghost danger" onClick={() => setCounters(counters.filter((_, k) => k !== i))}>✕</button>
            </div>
          ))}
          <div class="row">
            <button class="small" onClick={() => setCounters([...counters, { id: rid('C'), name: `Counter ${counters.length + 1}` }])}>＋ Counter</button>
            <span class="spacer" />
            <button class="small primary" onClick={() => api('/api/hub/counters', { counters }).then(() => { setEditing(false); p.reload(); }).catch(errorToast)}>Save</button>
          </div>
        </div>
      )}
      {!p.d.counters.length && !editing && <Empty>No counters yet: “Edit counters” to add one (for example Main entrance, School groups, Planetarium show).</Empty>}
      <div class="hub-counters">
        {p.d.counters.map((c) => (
          <div key={c.id} class="hub-counter">
            <div class="row"><b class="grow">{c.name}</b><span class="big-n">{sum(c.id, today)}</span></div>
            <div class="row"><button class="primary grow tap" onClick={() => bump(c.id, 1)}>＋1</button><button class="tap" onClick={() => bump(c.id, 5)}>＋5</button><button class="ghost" title="Undo one" onClick={() => bump(c.id, -1)}>−1</button></div>
            <div class="hub-bars">{days.map((day) => { const v = sum(c.id, day); const max = Math.max(1, ...days.map((x) => sum(c.id, x))); return <div key={day} title={`${day}: ${v}`} style={{ height: `${(v / max) * 100}%` }} />; })}</div>
            <div class="small muted">last 14 days</div>
          </div>
        ))}
      </div>
    </>
  );
}

function Forms(p: { d: HubData; reload: () => void }) {
  const [sel, setSel] = useState(p.d.trackers[0]?.id ?? '');
  const [edit, setEdit] = useState<Tracker | null>(null);
  const t = p.d.trackers.find((x) => x.id === sel);
  const entries = p.d.entries.filter((e) => e.tracker === sel).sort((a, b) => b.at - a.at);
  const saveAll = (list: Tracker[]) => api('/api/hub/trackers', { trackers: list }).then(() => { setEdit(null); p.reload(); }).catch(errorToast);
  const show = (f: TrackerField, v: any) => (v === undefined ? '' : f.type === 'timer' ? clock(v) : f.type === 'yesno' ? (v ? 'yes' : 'no') : Array.isArray(v) ? v.join(', ') : String(v));
  return (
    <>
      <div class="row" style={{ marginTop: '10px' }}>
        <p class="hint grow" style={{ margin: 0 }}>Forms staff fill in about visitors: a survey at the exit, a group's age band and size at the door, how long visitors stay at an exhibit.</p>
        <button class="primary" onClick={() => setEdit({ id: '', name: 'New form', fields: [{ id: rid('f'), label: 'How many in the group', type: 'count' }] })}>＋ Form</button>
      </div>
      {!p.d.trackers.length && <Empty>No forms yet.</Empty>}
      {p.d.trackers.length > 0 && (
        <div class="hub-forms">
          <div class="hub-form-list">
            {p.d.trackers.map((x) => <button key={x.id} class={`hub-form-item${x.id === sel ? ' on' : ''}`} onClick={() => setSel(x.id)}><b>{x.name}</b><span class="small muted">{p.d.entries.filter((e) => e.tracker === x.id).length} answers</span></button>)}
          </div>
          {t ? (
            <div class="hub-form-main">
              <div class="row">
                <h3 class="grow" style={{ margin: 0 }}>{t.name}</h3>
                <button class="small" onClick={() => setEdit(structuredClone(t))}>Edit form</button>
                <button class="small" onClick={() => download(`/api/hub/trackers/${t.id}/csv`, `${t.name}.csv`)}>Download CSV</button>
              </div>
              <div class="card" style={{ margin: '10px 0' }}>
                <FormFill key={t.id} tracker={t} onSave={(values) => api('/api/hub/entries', { tracker: t.id, values, by: 'Studio' }).then(() => { toast('Answer saved', 'ok'); p.reload(); })} />
              </div>
              <h3>Answers ({entries.length})</h3>
              {entries.length ? (
                <div class="hub-table-wrap">
                  <table class="hub-table">
                    <thead><tr><th>When</th><th>By</th>{t.fields.map((f) => <th key={f.id}>{f.label}</th>)}<th /></tr></thead>
                    <tbody>
                      {entries.slice(0, 200).map((e) => (
                        <tr key={e.id}>
                          <td class="nowrap">{new Date(e.at).toLocaleString()}</td><td>{e.by}</td>
                          {t.fields.map((f) => <td key={f.id}>{show(f, e.values[f.id])}</td>)}
                          <td><button class="icon ghost danger" title="Delete this answer" onClick={async () => { if (await confirmBox('Delete this answer?', '', 'Delete', true)) api(`/api/hub/entries/${e.id}`, undefined, 'DELETE').then(p.reload).catch(errorToast); }}>✕</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {entries.length > 200 && <p class="hint">The latest 200 show here; the spreadsheet has them all.</p>}
                </div>
              ) : <p class="hint">No answers yet.</p>}
            </div>
          ) : <Empty>Choose a form.</Empty>}
        </div>
      )}
      {edit && <FormEditor form={edit} close={() => setEdit(null)} onSave={async (f) => {
        const isNew = !p.d.trackers.some((x) => x.id === f.id);
        const id = f.id || rid('T');
        await saveAll(isNew ? [...p.d.trackers, { ...f, id }] : p.d.trackers.map((x) => (x.id === f.id ? f : x)));
        setSel(id);
      }} onDelete={edit.id ? async () => {
        const n = p.d.entries.filter((e) => e.tracker === edit.id).length;
        if (await confirmBox(`Delete “${edit.name}”?`, n ? `Its ${n} answers go too (download them first if you need them).` : '', 'Delete', true)) { await saveAll(p.d.trackers.filter((x) => x.id !== edit.id)); setSel(''); }
      } : undefined} />}
    </>
  );
}

function FormEditor(p: { form: Tracker; close: () => void; onSave: (t: Tracker) => void; onDelete?: () => void }) {
  const [t, setT] = useState<Tracker>(p.form);
  const setF = (k: number, patch: Partial<TrackerField>) => setT({ ...t, fields: t.fields.map((f, i) => (i === k ? { ...f, ...patch } : f)) });
  const move = (k: number, d: number) => { const l = [...t.fields]; const [x] = l.splice(k, 1); l.splice(k + d, 0, x); setT({ ...t, fields: l }); };
  return (
    <Modal wide title={p.form.id ? `Edit ${p.form.name}` : 'New form'} onClose={p.close} actions={<>
      {p.onDelete && <button class="danger" onClick={p.onDelete}>Delete form</button>}
      <button onClick={p.close}>Cancel</button><button class="primary" disabled={!t.name.trim() || !t.fields.length} onClick={() => p.onSave(t)}>Save form</button></>}>
      <Field label="Name"><Text value={t.name} onChange={(name) => setT({ ...t, name })} live /></Field>
      {t.fields.map((f, k) => (
        <div key={f.id} class="card hub-field-edit">
          <div class="row">
            <div class="grow"><Text value={f.label} onChange={(label) => setF(k, { label })} live placeholder="Question" /></div>
            <Select value={f.type} onChange={(type) => setF(k, { type, ...((type === 'choice' || type === 'multi') && !f.options?.length ? { options: ['Option 1', 'Option 2'] } : {}), ...(type === 'scale' ? { min: f.min ?? 1, max: f.max ?? 5 } : {}) })} options={FIELD_TYPES} />
            <button class="icon ghost" disabled={k === 0} onClick={() => move(k, -1)}>↑</button>
            <button class="icon ghost" disabled={k === t.fields.length - 1} onClick={() => move(k, 1)}>↓</button>
            <button class="icon ghost danger" onClick={() => setT({ ...t, fields: t.fields.filter((_, i) => i !== k) })}>✕</button>
          </div>
          {(f.type === 'choice' || f.type === 'multi') && <Field label="Choices, one a line"><Text multiline live value={(f.options ?? []).join('\n')} onChange={(v) => setF(k, { options: v.split('\n') })} /></Field>}
          {(f.type === 'number' || f.type === 'scale' || f.type === 'count') && (
            <div class="row">
              <Field label="Lowest" inline><Num value={f.min ?? (f.type === 'scale' ? 1 : 0)} onChange={(min) => setF(k, { min })} /></Field>
              <Field label="Highest" inline><Num value={f.max ?? (f.type === 'scale' ? 5 : 1000)} onChange={(max) => setF(k, { max })} /></Field>
              {f.type === 'scale' && <Field label="Step" inline><Num value={f.step ?? 1} min={0.1} onChange={(step) => setF(k, { step })} /></Field>}
            </div>
          )}
          <Check value={!!f.required} onChange={(required) => setF(k, { required })} label="Must be filled in" />
        </div>
      ))}
      <button onClick={() => setT({ ...t, fields: [...t.fields, { id: rid('f'), label: '', type: 'choice', options: ['Option 1', 'Option 2'] }] })}>＋ Question</button>
    </Modal>
  );
}
