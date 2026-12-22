// Cues workspace: show control the way theatre cue-list programs work. A big GO runs the cue standing by (the
// playhead) and moves to the next; each cue waits (pre-wait), acts (plays a sound, a video, text, fades another
// cue, sets lights, sends OSC/MIDI/HTTP, runs a script or exhibit actions) and may go on by itself (auto-continue
// after its post-wait, or auto-follow when it ends). Groups play their cues together, in turn or at random. The
// list shows running cues with their times; the side shows cue lists and every running cue; the inspector below
// edits the selected cue. Space is GO, Escape fades everything out (twice: stops at once), [ and ] pause and resume.

import '../../styles/cues.css';
import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ShowCue, ShowCueList } from '../../shared/model';
import { actionElapsed, clockText, type ActiveCue } from '../../shared/cuetime';
import { Modal, Num, confirmBox, errorToast, promptBox, toast } from '../../ui/kit';
import { doc, live, trying, update } from '../state';
import { importFiles } from '../media-import';
import { RemoteDialog } from '../remote-dialog';
import { CueInspector, fmtSecs, keyName, keyPicking, parseSecs } from './inspector';
import {
  KINDS, actionLength, addCue, addList, allCues, anchor, changeCue, changeList, clipboard, cloneCues, collapsed, command, cueById, cueLabel, cuesState,
  currentList, defaultName, deleteSelected, duplicateSelected, flat, go, groupSelected, insertCues, kindOf, listId, lists, moveCues, newCue, nextNumber,
  playhead, problem, rows, selection, showMode, topSelected, type Row,
} from './model';

/** Re-renders about 15 times a second while cues run (for their times and progress). */
function useTicker(on: boolean) {
  const [, setT] = useState(0);
  useEffect(() => {
    if (!on) return;
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      if (t - last > 66) {
        last = t;
        setT(t);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [on]);
}

const typing = (e: Event) => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
};

export function CuesWorkspace() {
  const d = doc.value;
  const list = currentList();
  const st = trying.value ? cuesState() : undefined;
  const active = st?.active ?? [];
  useTicker(active.length > 0);
  const [remote, setRemote] = useState(false);
  const [goFlash, setGoFlash] = useState(false);
  const lastEsc = useRef(0);
  const doGo = () => {
    setGoFlash(true);
    setTimeout(() => setGoFlash(false), 160);
    void go();
  };

  useEffect(() => {
    // Ctrl+1 … Ctrl+0 make cues here (elsewhere they open workspaces).
    const cap = (e: KeyboardEvent) => {
      if (keyPicking.on || typing(e) || showMode.value || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const kind = KINDS.find((x) => x.key && /^[0-9]$/.test(x.key) && x.key === e.key);
      if (!kind || document.querySelector('.modal-back')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      addCue(kind.type);
    };
    const on = (e: KeyboardEvent) => {
      if (keyPicking.on || e.defaultPrevented || typing(e) || document.querySelector('.modal-back, .modal')) return;
      const ctrl = e.ctrlKey || e.metaKey;
      // Hotkey triggers first (not Space or Escape: those are GO and panic).
      if (!ctrl && !e.altKey && e.key !== ' ' && e.key !== 'Escape') {
        const k = keyName(e);
        const hits = allCues().filter((c) => c.triggers?.hotkey && c.triggers.hotkey === k);
        if (hits.length) {
          e.preventDefault();
          for (const c of hits) void command({ cmd: 'start', cue: c.id, list: placeList(c.id) });
          return;
        }
      }
      if (e.key === ' ' && !ctrl) {
        e.preventDefault();
        if (!e.repeat) doGo();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        const now = performance.now();
        if (now - lastEsc.current < 1000) void command({ cmd: 'stop' });
        else void command({ cmd: 'panic' });
        lastEsc.current = now;
        return;
      }
      if (e.key === '[') return void command({ cmd: 'pause' });
      if (e.key === ']') return void command({ cmd: 'resume' });
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        moveSelection(e.key === 'ArrowDown' ? 1 : -1, e.shiftKey);
        return;
      }
      if (showMode.value) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelected();
        return;
      }
      if (!ctrl) return;
      const k = e.key.toLowerCase();
      if (k === 'a') selection.value = rows(currentList(), new Set()).map((r) => r.cue.id);
      else if (k === 'd') duplicateSelected();
      else if (k === 'c' || k === 'x') {
        const top = doc.value ? topSelected(doc.value) : [];
        if (!top.length) return;
        clipboard.value = JSON.parse(JSON.stringify(top));
        if (k === 'x') deleteSelected();
      } else if (k === 'v') {
        if (!clipboard.value.length) return;
        insertCues(cloneCues(clipboard.value));
      } else if (k === 'g') groupSelected();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', cap, true);
    window.addEventListener('keydown', on);
    return () => {
      window.removeEventListener('keydown', cap, true);
      window.removeEventListener('keydown', on);
    };
  }, []);

  if (!d) return null;
  const head = playhead(list);
  const headCue = cueById(head);
  const sel = selection.value.length === 1 ? cueById(selection.value[0]) : null;
  const all = list ? flat(list.cues) : [];
  return (
    <div class={`cq-ws${showMode.value ? ' show' : ''}`}>
      <div class="cq-top">
        <button class={`cq-go${goFlash ? ' flash' : ''}`} title="GO: runs the cue standing by (Space)" disabled={!list || !headCue} onClick={doGo}>GO</button>
        <div class="cq-standby">
          <div class="cq-next">
            {headCue ? (
              <>
                <span class="cq-next-num">{headCue.number}</span>
                <span class="cq-next-name">{headCue.name || defaultName(headCue)}</span>
              </>
            ) : <span class="muted">{list?.cues.length ? 'End of the list — choose a cue to stand by' : 'No cues yet'}</span>}
          </div>
          {headCue && (
            <textarea class="cq-standby-notes" placeholder="Notes for the operator" value={headCue.notes ?? ''} readOnly={showMode.value}
              onInput={(e) => changeCue(headCue.id, (c) => void (c.notes = e.currentTarget.value || undefined), `${headCue.id}:notes`)} onKeyDown={(e) => e.stopPropagation()} />
          )}
        </div>
        {!showMode.value && (
          <div class="cq-tools">
            {KINDS.map((k) => (
              <button key={k.type} class="cq-tool" title={`${k.label}: ${k.help}${k.key ? ` (Ctrl+${k.key.toUpperCase()})` : ''}`} onClick={() => (k.type === 'group' && selection.value.length > 1 ? groupSelected() : addCue(k.type))}>
                <span class="cq-icon">{k.icon}</span><span class="cq-tool-label">{k.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div class="cq-main">
        <CueTable list={list} active={active} head={head} />
        <div class="cq-side">
          <Lists />
          <ActiveCues active={active} />
        </div>
      </div>
      {!showMode.value && (sel ? <CueInspector key={sel.id} cue={sel} /> : (
        <div class="cq-insp cq-insp-empty">
          {selection.value.length > 1 ? <span class="muted">{selection.value.length} cues selected — Ctrl+G groups them, Delete removes them.</span>
            : <span class="muted">Select a cue to edit it. Add cues with the buttons above, or drop sound and video files on the list.</span>}
        </div>
      ))}
      <div class="cq-status">
        <span>{all.length} cue{all.length === 1 ? '' : 's'} in {list?.name ?? 'no list'}</span>
        {all.some((c) => problem(c)) && <span class="cq-bad">✕ {all.filter((c) => problem(c)).length} broken</span>}
        {all.some((c) => c.flagged) && <span class="cq-flag">⚑ {all.filter((c) => c.flagged).length} flagged</span>}
        {!trying.value && <span class="muted">GO starts Try it</span>}
        <span class="grow" />
        <button title="Pause every running cue ([)" disabled={!active.length} onClick={() => command({ cmd: 'pause' })}>‖ Pause all</button>
        <button title="Resume every paused cue (])" disabled={!active.some((a) => a.paused !== null)} onClick={() => command({ cmd: 'resume' })}>▶ Resume all</button>
        <button title="Fades everything out over the list’s panic time (Escape)" disabled={!active.length} onClick={() => command({ cmd: 'panic' })}>Panic</button>
        <button class="danger" title="Stops everything at once (Escape twice)" disabled={!active.length} onClick={() => command({ cmd: 'stop' })}>■ Stop all</button>
        <button title="Stops everything, re-arms cues, puts targets back and every playhead at the top" disabled={!trying.value} onClick={() => command({ cmd: 'reset' })}>↺ Reset</button>
        <button title="A phone or tablet as a GO remote" onClick={() => setRemote(true)}>📱 Remote</button>
        <button class={showMode.value ? 'blue' : ''} title="Show mode: no editing, just running the show" onClick={() => (showMode.value = !showMode.value)}>{showMode.value ? 'Show mode' : 'Edit mode'}</button>
      </div>
      {remote && <RemoteDialog onClose={() => setRemote(false)} text="Scan with a phone or tablet on the same network for GO, stop, panic and the cue lists (and the mixer, if the exhibit has one). Nothing else can be changed from it." />}
    </div>
  );
}

function placeList(id: string): string {
  for (const l of lists()) if (flat(l.cues).some((c) => c.id === id)) return l.id;
  return '';
}

/** Moves the selection (and the playhead with it) up or down the list. */
function moveSelection(by: number, extend: boolean) {
  const rs = rows(currentList(), collapsed.value);
  if (!rs.length) return;
  const cur = selection.value.at(-1);
  let i = rs.findIndex((r) => r.cue.id === cur);
  i = i < 0 ? (by > 0 ? 0 : rs.length - 1) : Math.max(0, Math.min(rs.length - 1, i + by));
  const id = rs[i].cue.id;
  if (extend) {
    const a = rs.findIndex((r) => r.cue.id === anchor.value);
    const [lo, hi] = a < 0 ? [i, i] : [Math.min(a, i), Math.max(a, i)];
    selection.value = rs.slice(lo, hi + 1).map((r) => r.cue.id);
  } else {
    selection.value = [id];
    anchor.value = id;
    void command({ cmd: 'playhead', cue: id });
  }
  document.querySelector(`[data-cue="${id}"]`)?.scrollIntoView({ block: 'nearest' });
}

/** Where a running cue is: which part (pre-wait, action, post-wait) and how far (0–1 when its length is known). */
function progress(a: ActiveCue, c: ShowCue, now: number): { part: 'pre' | 'action' | 'post'; elapsed: number; total: number } {
  if (a.phase === 'pre') {
    const total = c.preWait || 0;
    return { part: 'pre', elapsed: Math.min(total, ((a.paused ?? now) - a.started) / 1000), total };
  }
  const total = a.len === null ? Infinity : a.len;
  return { part: a.phase === 'post' ? 'post' : 'action', elapsed: Math.max(0, actionElapsed(a, now)), total };
}

function TimeCell(p: { value: number | null; running?: { elapsed: number; total: number } | null; kind: 'pre' | 'action' | 'post'; edit?: (v: number) => void; editable: boolean }) {
  const [editing, setEditing] = useState(false);
  if (editing && p.edit) {
    return (
      <span class="cq-cell cq-time">
        <input class="cq-inline" autoFocus defaultValue={fmtSecs(p.value ?? 0)} onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
          if (e.key === 'Escape') setEditing(false);
        }} onBlur={(e) => {
          const v = parseSecs(e.currentTarget.value);
          if (editing && v !== null && v >= 0) p.edit!(Math.round(v * 1000) / 1000);
          setEditing(false);
        }} />
      </span>
    );
  }
  const r = p.running;
  const frac = r && Number.isFinite(r.total) && r.total > 0 ? Math.min(1, r.elapsed / r.total) : r ? 1 : 0;
  let text: string;
  if (r) text = p.kind === 'pre' ? fmtSecs(Math.max(0, r.total - r.elapsed)) : Number.isFinite(r.total) ? fmtSecs(Math.max(0, r.total - r.elapsed)) : fmtSecs(r.elapsed);
  else text = p.value === null ? '' : fmtSecs(p.value);
  return (
    <span class={`cq-cell cq-time${r ? ' run' : ''}${!p.value && !r ? ' zero' : ''}`} onDblClick={() => p.editable && p.edit && setEditing(true)}>
      {r && <span class={`cq-bar ${p.kind}`} style={{ width: `${frac * 100}%` }} />}
      <span class="cq-time-text">{text}</span>
    </span>
  );
}

function TextCell(p: { value: string; placeholder?: string; edit: (v: string) => void; editable: boolean; class: string }) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <span class={`cq-cell ${p.class}`}>
        <input class="cq-inline" autoFocus defaultValue={p.value} onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
          if (e.key === 'Escape') setEditing(false);
        }} onBlur={(e) => {
          if (editing && e.currentTarget.value !== p.value) p.edit(e.currentTarget.value);
          setEditing(false);
        }} />
      </span>
    );
  }
  return <span class={`cq-cell ${p.class}${p.value ? '' : ' ph'}`} onDblClick={() => p.editable && setEditing(true)}>{p.value || p.placeholder}</span>;
}

interface Menu {
  x: number;
  y: number;
  cue: ShowCue;
}

function CueTable(p: { list: ShowCueList | null; active: ActiveCue[]; head: string }) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [drop, setDrop] = useState<{ id: string; where: 'before' | 'after' | 'into' } | null>(null);
  const [fileOver, setFileOver] = useState(false);
  const rs = rows(p.list, collapsed.value);
  const now = live.clock.now();
  const sel = new Set(selection.value);
  const edit = !showMode.value;
  const byCue = new Map<string, ActiveCue>();
  for (const a of p.active) if (!byCue.has(a.cue) || a.phase === 'action') byCue.set(a.cue, a);

  const click = (e: MouseEvent, r: Row) => {
    const id = r.cue.id;
    if (e.shiftKey && anchor.value) {
      const ids = rs.map((x) => x.cue.id);
      const a = ids.indexOf(anchor.value), b = ids.indexOf(id);
      if (a >= 0 && b >= 0) {
        selection.value = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      selection.value = sel.has(id) ? selection.value.filter((x) => x !== id) : [...selection.value, id];
      anchor.value = id;
      return;
    }
    selection.value = [id];
    anchor.value = id;
    void command({ cmd: 'playhead', cue: id });
  };

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setFileOver(false);
    const ids = e.dataTransfer?.getData('application/x-oex-cues');
    const target = drop;
    setDrop(null);
    if (ids && target) {
      moveCues(JSON.parse(ids), target.id, target.where);
      return;
    }
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /^(audio|video|image)\//.test(f.type) || /\.(wav|mp3|ogg|flac|m4a|aac|mp4|webm|mov|mkv|png|jpe?g|webp|gif)$/i.test(f.name));
    if (!files.length) return;
    try {
      const added = await importFiles(files);
      if (!added.length) return;
      if (!currentList()) addList();
      const l = currentList()!;
      if (target) {
        selection.value = [target.id];
      }
      const cues: ShowCue[] = [];
      let prev = selection.value.length ? cueById(selection.value.at(-1)) : flat(l.cues).at(-1) ?? null;
      for (const a of added) {
        const c = newCue(a.kind === 'audio' ? 'audio' : 'video', '');
        c.asset = a.id;
        c.name = a.name.replace(/\.[^.]+$/, '');
        c.number = nextNumberAfter(l, prev, cues);
        cues.push(c);
        prev = c;
      }
      insertCues(cues);
      toast(`${cues.length} cue${cues.length === 1 ? '' : 's'} added`);
    } catch (err) {
      errorToast(err);
    }
  };

  return (
    <div class={`cq-table${fileOver ? ' file-over' : ''}`}
      onDragOver={(e) => {
        if (!edit) return;
        if (e.dataTransfer?.types.includes('Files')) {
          e.preventDefault();
          setFileOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setFileOver(false);
      }}
      onDrop={(e) => void onDrop(e)}
      onClick={(e) => {
        if (e.target === e.currentTarget) selection.value = [];
      }}>
      <div class="cq-row cq-head">
        <span class="cq-cell cq-st" />
        <span class="cq-cell cq-ty" />
        <span class="cq-cell cq-num">Number</span>
        <span class="cq-cell cq-name">Q</span>
        <span class="cq-cell cq-tgt">Target</span>
        <span class="cq-cell cq-time">Pre-Wait</span>
        <span class="cq-cell cq-time">Action</span>
        <span class="cq-cell cq-time">Post-Wait</span>
        <span class="cq-cell cq-cont" title="Continue">↧</span>
      </div>
      <div class="cq-rows" onClick={(e) => {
        if (e.target === e.currentTarget) selection.value = [];
      }}>
        {!rs.length && (
          <div class="cq-empty">
            {p.list ? <>This list is empty. Add a cue with the buttons above (or Ctrl+1 Audio, Ctrl+2 Video, Ctrl+3 Text …), or drop sound and video files here.</>
              : <><p>No cue list yet.</p><button class="primary" onClick={() => addList()}>+ New cue list</button></>}
          </div>
        )}
        {rs.map((r) => {
          const c = r.cue;
          const a = byCue.get(c.id);
          const k = kindOf(c.type);
          const why = problem(c);
          const len = actionLength(c);
          const pr = a ? progress(a, c, now) : null;
          const tgt = k.target ? cueById(c.type === 'target' ? c.target : c.target) : null;
          const dz = drop?.id === c.id ? drop.where : '';
          return (
            <div key={c.id} data-cue={c.id}
              class={`cq-row${sel.has(c.id) ? ' sel' : ''}${p.head === c.id ? ' head' : ''}${a ? ` live ${a.phase}${a.paused !== null ? ' paused' : ''}` : ''}${c.armed === false ? ' disarmed' : ''}${dz ? ` drop-${dz}` : ''}`}
              style={c.color ? { '--cue-color': c.color } as any : undefined}
              draggable={edit}
              onDragStart={(e) => {
                const ids = sel.has(c.id) ? selection.value : [c.id];
                e.dataTransfer?.setData('application/x-oex-cues', JSON.stringify(ids));
                e.dataTransfer!.effectAllowed = 'move';
              }}
              onDragOver={(e) => {
                if (!edit) return;
                if (!e.dataTransfer?.types.includes('application/x-oex-cues') && !e.dataTransfer?.types.includes('Files')) return;
                e.preventDefault();
                const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const f = (e.clientY - box.top) / box.height;
                const where = c.type === 'group' && f > 0.3 && f < 0.7 ? 'into' : f < 0.5 ? 'before' : 'after';
                if (drop?.id !== c.id || drop.where !== where) setDrop({ id: c.id, where });
              }}
              onDragLeave={() => setDrop((x) => (x?.id === c.id ? null : x))}
              onClick={(e) => click(e, r)}
              onDblClick={(e) => {
                if (!edit && (e.target as HTMLElement).closest('.cq-st')) void command({ cmd: 'start', cue: c.id });
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!sel.has(c.id)) {
                  selection.value = [c.id];
                  anchor.value = c.id;
                }
                setMenu({ x: e.clientX, y: e.clientY, cue: c });
              }}>
              <span class="cq-cell cq-st" title={a ? `${a.phase === 'pre' ? 'Waiting (pre-wait)' : a.phase === 'post' ? 'Done; post-wait running' : 'Running'}${a.paused !== null ? ', paused' : ''}` : why || (p.head === c.id ? 'Standing by' : '')}>
                {a ? (a.paused !== null ? '‖' : a.phase === 'pre' ? '◔' : a.phase === 'post' ? '◌' : '▶') : why ? <span class="cq-bad">✕</span> : p.head === c.id ? '➤' : ''}
              </span>
              <span class="cq-cell cq-ty" style={{ paddingLeft: `${4 + r.depth * 14}px` }}>
                {c.type === 'group' ? (
                  <span class="cq-twist" onClick={(e) => {
                    e.stopPropagation();
                    const s = new Set(collapsed.value);
                    if (s.has(c.id)) s.delete(c.id);
                    else s.add(c.id);
                    collapsed.value = s;
                  }}>{collapsed.value.has(c.id) ? '▸' : '▾'}</span>
                ) : null}
                <span class="cq-icon" title={k.label}>{k.icon}</span>
                {c.flagged && <span class="cq-flag" title="Flagged">⚑</span>}
                {c.triggers && <span class="cq-trig" title={triggerText(c)}>⌁</span>}
              </span>
              <TextCell class="cq-num" value={c.number} editable={edit} edit={(v) => changeCue(c.id, (x) => void (x.number = v.trim()))} />
              <TextCell class="cq-name" value={c.name} placeholder={defaultName(c)} editable={edit} edit={(v) => changeCue(c.id, (x) => void (x.name = v))} />
              <span class="cq-cell cq-tgt" title={tgt ? cueLabel(tgt) : ''}>
                {k.target ? (tgt ? cueLabel(tgt) : <span class="cq-bad">?</span>) : c.type === 'audio' || c.type === 'video' ? doc.value?.assets[c.asset ?? '']?.name ?? <span class="cq-bad">?</span> : ''}
              </span>
              <TimeCell kind="pre" value={c.preWait} running={pr?.part === 'pre' ? pr : null} editable={edit} edit={(v) => changeCue(c.id, (x) => void (x.preWait = v))} />
              <TimeCell kind="action" value={len === null ? null : len} running={pr && pr.part !== 'pre' ? pr : null} editable={edit && ['fade', 'light', 'wait', 'text'].includes(c.type)} edit={(v) => changeCue(c.id, (x) => void (x.duration = v))} />
              <TimeCell kind="post" value={c.postWait} running={a && a.phase !== 'pre' && c.continue === 'auto-continue' && c.postWait > 0 ? { elapsed: Math.min(c.postWait, Math.max(0, actionElapsed(a, now))), total: c.postWait } : null} editable={edit} edit={(v) => changeCue(c.id, (x) => void (x.postWait = v))} />
              <span class="cq-cell cq-cont" title={c.continue === 'auto-continue' ? 'Auto-continue: the next cue starts after the post-wait' : c.continue === 'auto-follow' ? 'Auto-follow: the next cue starts when this one ends' : 'Waits for GO'}
                onClick={(e) => {
                  if (!edit) return;
                  e.stopPropagation();
                  changeCue(c.id, (x) => void (x.continue = x.continue === 'none' ? 'auto-continue' : x.continue === 'auto-continue' ? 'auto-follow' : 'none'));
                }}>
                {c.continue === 'auto-continue' ? '↓' : c.continue === 'auto-follow' ? '⇊' : ''}
              </span>
            </div>
          );
        })}
      </div>
      {menu && <RowMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

function nextNumberAfter(l: ShowCueList, prev: ShowCue | null, pending: ShowCue[]): string {
  // Numbers of cues about to be added count as used.
  const tmp: ShowCueList = { ...l, cues: [...l.cues, ...pending] };
  return nextNumber(tmp, prev && flat(tmp.cues).includes(prev) ? prev : flat(tmp.cues).at(-1) ?? null);
}

function triggerText(c: ShowCue): string {
  const t = c.triggers ?? {};
  const out: string[] = [];
  if (t.hotkey) out.push(`key ${t.hotkey}`);
  if (t.midi) out.push(`MIDI ${t.midi.kind} ${t.midi.channel}/${t.midi.number}`);
  if (t.osc) out.push(`OSC ${t.osc}`);
  if (t.timecode !== undefined) out.push(`timecode ${fmtSecs(t.timecode)}`);
  if (t.wallclock) out.push(`at ${t.wallclock}`);
  if (t.event) out.push(`event ${t.event}`);
  return `Starts on: ${out.join(', ')}`;
}

function RowMenu(p: { menu: Menu; onClose: () => void }) {
  const c = p.menu.cue;
  const edit = !showMode.value;
  useEffect(() => {
    const close = () => p.onClose();
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('blur', close);
    };
  }, []);
  const item = (label: string, run: () => void, disabled = false, hint = '') => (
    <button class="cq-menu-item" disabled={disabled} onPointerDown={(e) => e.stopPropagation()} onClick={() => {
      p.onClose();
      run();
    }}>
      <span>{label}</span>{hint && <span class="muted small">{hint}</span>}
    </button>
  );
  const running = cuesState()?.active.some((a) => a.cue === c.id && trying.value);
  const paused = cuesState()?.active.some((a) => a.cue === c.id && a.paused !== null);
  return (
    <div class="cq-menu" style={{ left: `${Math.min(p.menu.x, innerWidth - 230)}px`, top: `${Math.min(p.menu.y, innerHeight - 380)}px` }} onPointerDown={(e) => e.stopPropagation()}>
      {item('Start', () => command({ cmd: 'start', cue: c.id }))}
      {item(paused ? 'Resume' : 'Pause', () => command({ cmd: paused ? 'resume-cue' : 'pause-cue', cue: c.id }), !running)}
      {item('Stop', () => command({ cmd: 'stop-cue', cue: c.id }), !running)}
      {c.type === 'audio' || c.type === 'video' || c.type === 'group' ? item('Devamp', () => command({ cmd: 'devamp', cue: c.id }), !running) : null}
      {item('Load to time…', async () => {
        const v = await promptBox('Load to time', '00:00.00', 'The cue is made ready at this point of its action; GO (or Resume) plays it from there.');
        const s = v === null ? null : parseSecs(v);
        if (s !== null && s >= 0) void command({ cmd: 'load', cue: c.id, at: s });
      })}
      {item('Set playhead here', () => command({ cmd: 'playhead', cue: c.id }))}
      <hr />
      {item(c.armed === false ? 'Arm' : 'Disarm', () => changeCue(c.id, (x) => void (x.armed = x.armed === false)), !edit)}
      {item(c.flagged ? 'Unflag' : 'Flag', () => changeCue(c.id, (x) => void (x.flagged = !x.flagged || undefined)), !edit)}
      {item('Duplicate', duplicateSelected, !edit, 'Ctrl+D')}
      {item('Group selected', groupSelected, !edit, 'Ctrl+G')}
      {c.type === 'group' && item('Ungroup', () => ungroup(c.id), !edit)}
      {item('Renumber selected…', renumber, !edit)}
      {item('Delete', deleteSelected, !edit, 'Delete')}
    </div>
  );
}

function ungroup(id: string) {
  update((d) => {
    for (const l of d.cueLists ?? []) {
      const walk = (arr: ShowCue[]): boolean => {
        const i = arr.findIndex((x) => x.id === id);
        if (i >= 0) {
          arr.splice(i, 1, ...(arr[i].children ?? []));
          return true;
        }
        return arr.some((x) => x.children && walk(x.children));
      };
      if (walk(l.cues)) return;
    }
  });
}

async function renumber() {
  const d = doc.value;
  if (!d) return;
  const top = rows(currentList(), new Set()).map((r) => r.cue).filter((c) => selection.value.includes(c.id));
  if (!top.length) return;
  const start = await promptBox('Renumber', top[0].number || '1', `Numbers ${top.length} cue${top.length === 1 ? '' : 's'} from this number up (by steps of the second box’s number: write “10 5” for 10, 15, 20 …).`);
  if (start === null) return;
  const [a, b] = start.trim().split(/\s+/).map(Number);
  if (!Number.isFinite(a)) return;
  const step = Number.isFinite(b) && b > 0 ? b : 1;
  const taken = new Set(allCues().filter((c) => !top.includes(c)).map((c) => c.number));
  const nums = top.map((_, i) => String(Math.round((a + i * step) * 1000) / 1000));
  if (nums.some((n) => taken.has(n)) && !(await confirmBox('Renumber', 'Some of these numbers are already used by other cues. Renumber anyway?', 'Renumber'))) return;
  update((dd) => {
    top.forEach((c, i) => {
      const x = allCues(dd).find((y) => y.id === c.id);
      if (x) x.number = nums[i];
    });
  });
}

function Lists() {
  const all = lists();
  const cur = currentList();
  const [settings, setSettings] = useState<ShowCueList | null>(null);
  const st = trying.value ? cuesState() : undefined;
  return (
    <div class="cq-panel">
      <div class="cq-panel-head">
        <b>Cue lists</b>
        <span class="grow" />
        {!showMode.value && <button class="ghost small" title="New cue list" onClick={() => addList()}>＋</button>}
      </div>
      {all.map((l) => {
        const running = st?.active.filter((a) => a.list === l.id && a.parent === null).length ?? 0;
        return (
          <div key={l.id} class={`cq-list${cur?.id === l.id ? ' on' : ''}`} onClick={() => {
            listId.value = l.id;
            selection.value = [];
          }} onDblClick={async () => {
            if (showMode.value) return;
            const n = await promptBox('Rename cue list', l.name);
            if (n?.trim()) changeList(l.id, (x) => void (x.name = n.trim()));
          }}>
            <span class="grow">{l.name}</span>
            {running > 0 && <span class="cq-running-dot" title={`${running} running`}>{running}</span>}
            <span class="muted small">{flat(l.cues).length}</span>
            {!showMode.value && <button class="ghost small" title="Settings" onClick={(e) => {
              e.stopPropagation();
              setSettings(l);
            }}>⋯</button>}
          </div>
        );
      })}
      {!all.length && <p class="hint">No cue lists yet.</p>}
      {settings && <ListSettings list={settings} onClose={() => setSettings(null)} />}
    </div>
  );
}

function ListSettings(p: { list: ShowCueList; onClose: () => void }) {
  const l = lists().find((x) => x.id === p.list.id) ?? p.list;
  return (
    <Modal title={`Cue list: ${l.name}`} onClose={p.onClose} actions={
      <>
        <button class="danger" onClick={async () => {
          if (!(await confirmBox('Delete cue list', `Delete “${l.name}” and its ${flat(l.cues).length} cues?`, 'Delete', true))) return;
          update((d) => void (d.cueLists = d.cueLists?.filter((x) => x.id !== l.id)));
          p.onClose();
        }}>Delete list</button>
        <span class="grow" />
        <button class="primary" onClick={p.onClose}>Done</button>
      </>
    }>
      <div class="cq-col">
        <label class="row" style={{ gap: '8px' }}>Panic fade <Num value={l.panic ?? 1} min={0} max={30} step={0.5} width={70} onChange={(v) => changeList(l.id, (x) => void (x.panic = v))} /> s</label>
        <p class="hint">Escape (Panic) fades every running cue out over this time; pressing it again stops at once.</p>
        <label class="row" style={{ gap: '8px' }}>Double-GO protection <Num value={l.doubleGo ?? 0.3} min={0} max={5} step={0.1} width={70} onChange={(v) => changeList(l.id, (x) => void (x.doubleGo = v))} /> s</label>
        <p class="hint">GO presses closer together than this count as one.</p>
        <p class="hint">OSC: /go, /stop, /pause, /resume, /panic, /reset, /playhead/&lt;number&gt;, /cue/&lt;number&gt;/start (stop, pause, resume, load, devamp) — to the exhibit’s OSC port.</p>
      </div>
    </Modal>
  );
}

function ActiveCues(p: { active: ActiveCue[] }) {
  const now = live.clock.now();
  // Children under their group.
  const top = p.active.filter((a) => a.parent === null || !p.active.some((b) => b.inst === a.parent));
  const kids = (inst: number) => p.active.filter((a) => a.parent === inst);
  const row = (a: ActiveCue, depth: number): JSX.Element | null => {
    const c = cueById(a.cue);
    if (!c) return null;
    const pr = progress(a, c, now);
    const frac = Number.isFinite(pr.total) && pr.total > 0 ? Math.min(1, pr.elapsed / pr.total) : 0;
    return (
      <div key={a.inst}>
        <div class={`cq-act ${pr.part}${a.paused !== null ? ' paused' : ''}`} style={{ paddingLeft: `${6 + depth * 12}px` }}>
          <div class="cq-act-line">
            <span class="cq-icon">{kindOf(c.type).icon}</span>
            <span class="grow cq-act-name">{cueLabel(c)}</span>
            <span class="mono small">{pr.part === 'pre' ? `wait ${clockText(Math.max(0, pr.total - pr.elapsed))}` : Number.isFinite(pr.total) ? `${clockText(pr.elapsed)} / ${clockText(pr.total)}` : clockText(pr.elapsed)}</span>
            <button class="ghost small" title={a.paused !== null ? 'Resume' : 'Pause'} onClick={() => command({ cmd: a.paused !== null ? 'resume-cue' : 'pause-cue', cue: a.cue })}>{a.paused !== null ? '▶' : '‖'}</button>
            <button class="ghost small" title="Stop" onClick={() => command({ cmd: 'stop-cue', cue: a.cue })}>■</button>
          </div>
          <div class="cq-act-bar"><span style={{ width: `${(Number.isFinite(pr.total) ? frac : 1) * 100}%` }} class={Number.isFinite(pr.total) ? '' : 'endless'} /></div>
        </div>
        {kids(a.inst).map((k) => row(k, depth + 1))}
      </div>
    );
  };
  return (
    <div class="cq-panel grow">
      <div class="cq-panel-head"><b>Active cues</b><span class="grow" /><span class="muted small">{p.active.length || ''}</span></div>
      {!p.active.length ? <p class="hint">{trying.value ? 'Nothing running.' : 'Press GO (Space) to run the show here: it starts Try it.'}</p> : top.map((a) => row(a, 0))}
    </div>
  );
}
