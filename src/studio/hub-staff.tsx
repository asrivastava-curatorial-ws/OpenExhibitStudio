// Staff accounts for the staff page: museum staff open it on a phone or tablet on the museum network,
// sign in with their name and PIN, and see and do what their role allows — limited, if you like, to
// their galleries. A wall tablet signed in as a lighting panel runs only the lights.

import { useEffect, useState } from 'preact/hooks';
import { api } from '../shared/api';
import { Field, Select, Text, Empty, Modal, confirmBox, errorToast, toast } from '../ui/kit';
import { ROLES, type HubData, type User } from '../hub/types';

export function Staff(p: { d: HubData; reload: () => void }) {
  const [edit, setEdit] = useState<(User & { newPin?: string }) | null>(null);
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    api('/api/info').then((i: any) => setUrls((i.addresses ?? []).map((a: string) => `http://${a}:${i.port}/staff`))).catch(() => setUrls([]));
  }, []);
  const groups = [...new Set(p.d.components.map((c) => c.group || 'Museum'))];
  const save = async (u: User & { newPin?: string }) => {
    try {
      await api('/api/hub/users', { id: u.id, name: u.name, role: u.role, groups: u.groups, pin: u.newPin ?? '' });
      toast(`${u.name} saved`, 'ok');
      setEdit(null);
      p.reload();
    } catch (e) { errorToast(e); }
  };
  const url = urls[0] ?? `${location.origin}/staff`;
  return (
    <div class="scroll" style={{ padding: '14px', height: '100%' }}>
      <div class="hub-narrow">
        <div class="hub-staff-top">
          <div class="grow">
            <p class="hint" style={{ marginTop: 0 }}>Staff open this address on a phone or tablet on the museum network and sign in with their name and PIN. Viewers see what is on and off, report issues with photos and count visitors; operators also switch things on and off and run the lights; technicians also keep the maintenance notes and change issues. A lighting panel (a tablet on a wall) shows only the lights and stays signed in.</p>
            {urls.length > 0 ? urls.map((u) => <div key={u} class="mono">{u}</div>) : <div class="mono">{url}</div>}
            <p class="small muted">This computer must be on with OpenExhibit open. A changed PIN or role signs that person out everywhere.</p>
          </div>
          <img class="hub-qr" src={`/api/qr?text=${encodeURIComponent(url)}&dark=%23e6edf3&light=%230d1117`} alt="QR code of the staff page" />
        </div>
        <div class="row">
          <h3 class="grow">Accounts</h3>
          <button class="primary" onClick={() => setEdit({ id: '', name: '', role: 'viewer', groups: [], pin: false, newPin: '' })}>＋ Account</button>
        </div>
        <table class="hub-table">
          <thead><tr><th>Name</th><th>Role</th><th>Sees</th><th /></tr></thead>
          <tbody>
            {p.d.users.map((u) => (
              <tr key={u.id} onClick={() => setEdit({ ...u, newPin: '' })} style={{ cursor: 'pointer' }}>
                <td>{u.name}</td><td>{ROLES.find((r) => r[0] === u.role)?.[1].split(':')[0]}</td><td>{u.groups.length ? u.groups.join(', ') : 'Everything'}</td>
                <td><button class="icon ghost danger" onClick={async (e) => { e.stopPropagation(); if (await confirmBox(`Delete ${u.name}'s account?`, 'They are signed out at once.', 'Delete', true)) api(`/api/hub/users/${u.id}`, undefined, 'DELETE').then(p.reload).catch(errorToast); }}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!p.d.users.length && <Empty>No staff accounts yet.</Empty>}
      </div>
      {edit && (
        <Modal title={edit.id ? edit.name : 'New account'} onClose={() => setEdit(null)} actions={<>
          <button onClick={() => setEdit(null)}>Cancel</button>
          <button class="primary" disabled={!edit.name.trim() || (!edit.id && (edit.newPin ?? '').length < 4) || ((edit.newPin ?? '').length > 0 && (edit.newPin ?? '').length < 4)} onClick={() => save(edit)}>Save</button></>}>
          <Field label="Name (they sign in with it)"><Text value={edit.name} onChange={(name) => setEdit({ ...edit, name })} live /></Field>
          <Field label="Role"><Select value={edit.role} onChange={(role) => setEdit({ ...edit, role })} options={ROLES} /></Field>
          <Field label={edit.id ? 'New PIN (empty: keep the old one)' : 'PIN (4 or more digits or letters)'}>
            <input type="password" autocomplete="new-password" value={edit.newPin ?? ''} onInput={(e) => setEdit({ ...edit, newPin: e.currentTarget.value })} />
          </Field>
          {edit.role !== 'lights' && (
            <Field label="Sees" hint="Nothing chosen: everything.">
              <div class="row wrap">{groups.map((g) => <button key={g} class={`chip${edit.groups.includes(g) ? ' on' : ''}`} onClick={() => setEdit({ ...edit, groups: edit.groups.includes(g) ? edit.groups.filter((x) => x !== g) : [...edit.groups, g] })}>{g}</button>)}</div>
            </Field>
          )}
        </Modal>
      )}
    </div>
  );
}
