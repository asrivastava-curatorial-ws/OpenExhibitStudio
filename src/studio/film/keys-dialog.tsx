// Film keyboard settings: every action with its keys; click ＋ and press keys to add a
// combination (taken from another action of the same place that had it), × to remove one, ↺ for
// the default. Kept on this computer.

import { useEffect, useMemo, useState } from 'preact/hooks';
import { Modal, errorToast, toast } from '../../ui/kit';
import { KEY_ACTIONS, clashes, comboOf, keysFor, saveKeys, showCombo } from './keys';

const SCOPE_NAMES = { film: 'Film', timeline: 'Cut and Edit pages', colour: 'Colour page', photo: 'Photo page' } as const;

export function KeyboardDialog(p: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [recording, setRecording] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string[]>>(() => Object.fromEntries(KEY_ACTIONS.map((a) => [a.id, keysFor(a.id)])));

  // While recording, the next combination goes to the action (Escape alone cancels).
  useEffect(() => {
    if (!recording) return;
    const k = (e: KeyboardEvent) => {
      if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(e.key)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) return setRecording(null);
      const c = comboOf(e);
      if (!c) return;
      const id = recording;
      setDraft((d) => {
        const next = { ...d };
        const taken = clashes(id, c, next);
        for (const a of taken) next[a.id] = next[a.id].filter((x) => x !== c);
        if (taken.length) toast(`${showCombo(c)} was taken from: ${taken.map((a) => a.name).join(', ')}`, 'info', 2500);
        next[id] = [...new Set([...(next[id] ?? []), c])];
        return next;
      });
      setRecording(null);
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [recording]);

  const groups = useMemo(() => {
    const m = new Map<string, typeof KEY_ACTIONS>();
    const ql = q.trim().toLowerCase();
    for (const a of KEY_ACTIONS) {
      const keys = (draft[a.id] ?? []).map(showCombo).join(' ').toLowerCase();
      if (ql && !a.name.toLowerCase().includes(ql) && !a.group.toLowerCase().includes(ql) && !keys.includes(ql)) continue;
      const g = `${a.group}`;
      m.set(g, [...(m.get(g) ?? []), a]);
    }
    return [...m.entries()];
  }, [q, draft]);

  const save = async () => {
    try {
      await saveKeys(draft);
      toast('Keyboard shortcuts saved', 'ok', 1500);
      p.onClose();
    } catch (e) {
      errorToast(e);
    }
  };

  return (
    <Modal title="Keyboard shortcuts" onClose={() => !recording && p.onClose()} wide actions={(
      <>
        <button class="ghost" onClick={() => setDraft(Object.fromEntries(KEY_ACTIONS.map((a) => [a.id, a.keys])))}>Reset all</button>
        <span class="grow" />
        <button onClick={p.onClose}>Cancel</button>
        <button class="primary" onClick={() => void save()}>Save</button>
      </>
    )}>
      <div class="row">
        <input class="grow" placeholder="Find an action or a key" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
      </div>
      <p class="small muted">Click ＋ and press the keys. Ctrl stands for ⌘ on a Mac. Keys of the Cut, Edit, Colour and Photo pages work on their page only.</p>
      <div class="fm-keys">
        {groups.map(([g, list]) => (
          <div key={g} class="fm-keys-group">
            <h4>{g} <span class="small muted">· {SCOPE_NAMES[list[0].scope]}</span></h4>
            {list.map((a) => {
              const ks = draft[a.id] ?? [];
              const changed = ks.join('|') !== a.keys.join('|');
              return (
                <div key={a.id} class={`fm-keys-row${changed ? ' changed' : ''}`}>
                  <span class="grow">{a.name}</span>
                  {ks.map((k) => (
                    <span key={k} class="fm-key mono">{showCombo(k)}<button class="ghost tiny" title="Remove" onClick={() => setDraft((d) => ({ ...d, [a.id]: d[a.id].filter((x) => x !== k) }))}>×</button></span>
                  ))}
                  {recording === a.id
                    ? <span class="fm-key rec">Press keys… (Esc cancels)</span>
                    : <button class="ghost tiny" title="Add keys" onClick={() => setRecording(a.id)}>＋</button>}
                  <button class="ghost tiny" title="Default keys" disabled={!changed} onClick={() => setDraft((d) => ({ ...d, [a.id]: a.keys }))}>↺</button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </Modal>
  );
}
