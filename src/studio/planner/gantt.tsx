// The schedule editor: a Gantt chart of an installation — tasks with their days, what they wait for, who does them
// and how far along they are; groups and milestones; working days and holidays; the critical path in red. Bars
// are dragged to start later and stretched to take longer.

import { useEffect, useRef, useState } from 'preact/hooks';
import { effect } from '@preact/signals';
import { newId } from '../../shared/model';
import type { Schedule, Task } from '../../shared/planner';
import { plan as planSchedule, outline, groupDone, parseDate, fmtDate, scheduleCsv } from '../../planner/gantt';
import { drawGantt } from '../../planner/draw';
import { promptBox, toast } from '../../ui/kit';
import { saveFile } from '../../shared/api';
import { schedule, change, sel, screenLook } from './state';
import { exportSchedule } from './print';

const ROW = 28;

function addTask(kind: 'task' | 'milestone' | 'group') {
  const s = schedule.value!;
  const rows = outline(s);
  const after = rows.find((r) => r.t.id === sel.value[0])?.t;
  const t: Task = { id: newId('T'), name: kind === 'milestone' ? 'Milestone' : kind === 'group' ? 'Group' : 'Task', start: after ? planSchedule(s).tasks.get(after.id)?.start ?? after.start : fmtDate(Date.now()), days: kind === 'milestone' ? 0 : kind === 'group' ? 0 : 2, done: 0, after: after && !after.group ? [after.id] : [], ...(kind === 'group' ? { group: true } : {}), ...(after?.parent ? { parent: after.parent } : after?.group ? { parent: after.id } : {}) };
  change<Schedule>((x) => {
    const i = after ? x.tasks.findIndex((y) => y.id === after.id) : x.tasks.length - 1;
    x.tasks.splice(i + 1, 0, t);
  });
  sel.value = [t.id];
}

/** Into the group above (indent) or out of its group (outdent). */
function indent(dir: 1 | -1) {
  const s = schedule.value!;
  const rows = outline(s);
  change<Schedule>((x) => {
    for (const id of sel.value) {
      const t = x.tasks.find((y) => y.id === id);
      if (!t) continue;
      if (dir < 0) { t.parent = x.tasks.find((y) => y.id === t.parent)?.parent; if (!t.parent) delete t.parent; continue; }
      const i = rows.findIndex((r) => r.t.id === id);
      // The nearest group above at the same depth (or one made of the row above).
      for (let k = i - 1; k >= 0; k--) {
        const above = x.tasks.find((y) => y.id === rows[k].t.id)!;
        if ((above.parent ?? '') !== (t.parent ?? '')) continue;
        if (!above.group) above.group = true;
        t.parent = above.id;
        break;
      }
    }
  });
}

function linkSelected() {
  const ids = outline(schedule.value!).map((r) => r.t.id).filter((id) => sel.value.includes(id));
  if (ids.length < 2) { toast('Select two or more tasks (Ctrl+click): each waits for the one before', 'info'); return; }
  change<Schedule>((x) => { for (let i = 1; i < ids.length; i++) { const t = x.tasks.find((y) => y.id === ids[i])!; if (!t.after.includes(ids[i - 1])) t.after.push(ids[i - 1]); } });
}

export function GanttEditor() {
  const s = schedule.value!;
  const p = planSchedule(s);
  const rows = outline(s);
  const ref = useRef<HTMLCanvasElement>(null);
  const [day, setDay] = useState(22);
  const [menu, setMenu] = useState(false);
  const today = fmtDate(Date.now());
  const drag = useRef<{ id: string; x: number; kind: 'move' | 'end'; start: number; days: number; key: string } | null>(null);
  const draw = () => {
    const c = ref.current;
    if (!c) return;
    const g = c.getContext('2d')!, dpr = devicePixelRatio || 1;
    const look = { ...screenLook(1), day, row: ROW, table: 0, today, selected: new Set(sel.value) };
    const size = drawGantt(document.createElement('canvas').getContext('2d')!, s, look);
    c.width = Math.ceil(size.w * dpr);
    c.height = Math.ceil(size.h * dpr);
    c.style.width = `${size.w}px`;
    c.style.height = `${size.h}px`;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0d1117';
    g.fillRect(0, 0, size.w, size.h);
    drawGantt(g, s, look);
  };
  useEffect(() => { draw(); });
  useEffect(() => { const stop = effect(() => { void schedule.value; void sel.value; draw(); }); return stop; }, [day]);
  const first = p.start;
  const at = (e: PointerEvent): { row: number; dayIdx: number } => {
    const r = ref.current!.getBoundingClientRect();
    return { row: Math.floor((e.clientY - r.top - ROW * 2) / ROW), dayIdx: (e.clientX - r.left) / day };
  };
  const down = (e: PointerEvent) => {
    const { row, dayIdx } = at(e);
    const t = rows[row]?.t;
    if (!t) { sel.value = []; return; }
    sel.value = e.ctrlKey || e.metaKey ? [...sel.value, t.id] : [t.id];
    if (t.group) return;
    const q = p.tasks.get(t.id)!;
    const a = (parseDate(q.start) - first) / 86400000, b = (parseDate(q.end) - first) / 86400000 + 1;
    if (dayIdx >= a - 0.3 && dayIdx <= b + 0.3) {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      drag.current = { id: t.id, x: e.clientX, kind: t.days > 0 && dayIdx > b - 0.5 ? 'end' : 'move', start: parseDate(q.start), days: t.days, key: newId('gd') };
    }
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const shift = Math.round((e.clientX - d.x) / day);
    if (d.kind === 'move') change<Schedule>((x) => { const t = x.tasks.find((y) => y.id === d.id); if (t) t.start = fmtDate(d.start + shift * 86400000); }, d.key);
    else change<Schedule>((x) => { const t = x.tasks.find((y) => y.id === d.id); if (t) t.days = Math.max(1, d.days + shift); }, d.key);
  };
  const up = () => (drag.current = null);
  const setTask = (id: string, patch: Partial<Task>, co = `gt-${id}`) => change<Schedule>((x) => { const t = x.tasks.find((y) => y.id === id); if (t) Object.assign(t, patch); }, co);
  const num = new Map(rows.map((r, i) => [r.t.id, i + 1]));
  const byNum = new Map(rows.map((r, i) => [i + 1, r.t.id]));
  const end = p.tasks.size ? fmtDate(p.end) : '';
  const critical = [...p.tasks.values()].filter((q) => q.critical).length;
  return (
    <div class="pl-editor">
      <div class="pl-toolbar">
        <button class="small" onClick={() => addTask('task')}>＋ Task</button>
        <button class="small" onClick={() => addTask('milestone')}>◆ Milestone</button>
        <button class="small" onClick={() => addTask('group')}>▤ Group</button>
        <button class="small ghost" onClick={() => indent(1)} title="Into the group above">→ Indent</button>
        <button class="small ghost" onClick={() => indent(-1)} title="Out of its group">← Outdent</button>
        <button class="small ghost" onClick={linkSelected} title="Each selected task waits for the one before it">⛓ Link</button>
        <button class="small ghost danger" disabled={!sel.value.length} onClick={() => { const ids = new Set(sel.value); change<Schedule>((x) => { x.tasks = x.tasks.filter((t) => !ids.has(t.id)); for (const t of x.tasks) { t.after = t.after.filter((a) => !ids.has(a)); if (t.parent && ids.has(t.parent)) delete t.parent; } }); sel.value = []; }}>Delete</button>
        <label class="pl-toggle"><input type="checkbox" checked={s.workdays} onChange={(e) => change<Schedule>((x) => void (x.workdays = e.currentTarget.checked))} />Weekdays only</label>
        <button class="small ghost" onClick={async () => { const v = await promptBox('Holidays', s.holidays.join(', '), 'Dates not worked (YYYY-MM-DD), separated by commas'); if (v !== null) change<Schedule>((x) => void (x.holidays = v.split(/[\s,;]+/).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))); }}>Holidays {s.holidays.length || ''}</button>
        <label class="pl-toggle">Zoom <input type="range" min={8} max={44} value={day} onInput={(e) => setDay(Number(e.currentTarget.value))} /></label>
        <span class="grow" />
        <span class="small muted">Ends {end} · {critical} critical</span>
        <div class="pl-menu">
          <button class="small" onClick={() => setMenu(!menu)}>Export ▾</button>
          {menu && <div class="pl-drop" onClick={() => setMenu(false)}>
            <button onClick={() => void exportSchedule(s, 'pdf')}>PDF</button>
            <button onClick={() => void exportSchedule(s, 'png')}>PNG</button>
            <button onClick={() => void saveFile(`${s.name}.csv`, new Blob([scheduleCsv(s)], { type: 'text/csv' }), [{ name: 'CSV', ext: ['csv'] }], 'Export')}>CSV</button>
          </div>}
        </div>
      </div>
      <div class="gt-body">
        <table class="gt-table">
          <thead><tr style={{ height: `${ROW * 2}px` }}><th>#</th><th>Task</th><th>Start</th><th>Days</th><th>Done</th><th>Waits for</th><th>Who</th></tr></thead>
          <tbody>
            {rows.map(({ t, depth }, i) => {
              const q = p.tasks.get(t.id)!;
              return (
                <tr key={t.id} style={{ height: `${ROW}px` }} class={`${sel.value.includes(t.id) ? 'on' : ''} ${q.critical ? 'crit' : ''} ${t.group ? 'grp' : ''}`} onClick={(e) => (sel.value = e.ctrlKey || e.metaKey ? [...sel.value, t.id] : [t.id])}>
                  <td class="muted">{i + 1}</td>
                  <td style={{ paddingLeft: `${6 + depth * 14}px` }}><input class="gt-name" value={t.name} onInput={(e) => setTask(t.id, { name: e.currentTarget.value })} /></td>
                  <td>{t.group ? <span class="muted small">{q.start}</span> : <input type="date" value={q.start} onChange={(e) => e.currentTarget.value && setTask(t.id, { start: e.currentTarget.value })} title={q.start !== t.start ? `Planned ${t.start}; waits for what comes before` : ''} />}</td>
                  <td>{t.group ? <span class="muted small">{q.ef - q.es}</span> : <input type="number" min={0} value={t.days} onInput={(e) => setTask(t.id, { days: Math.max(0, Math.round(Number(e.currentTarget.value) || 0)) })} />}</td>
                  <td>{t.group ? <span class="muted small">{groupDone(s, t.id)}%</span> : <input type="number" min={0} max={100} step={10} value={t.done} onInput={(e) => setTask(t.id, { done: Math.max(0, Math.min(100, Number(e.currentTarget.value) || 0)) })} />}</td>
                  <td><input value={t.after.map((a) => num.get(a)).filter(Boolean).join(', ')} placeholder="—" onChange={(e) => setTask(t.id, { after: e.currentTarget.value.split(/[\s,;]+/).map((v) => byNum.get(parseInt(v, 10))).filter((x): x is string => !!x && x !== t.id) })} /></td>
                  <td><input value={t.who ?? ''} onInput={(e) => setTask(t.id, { who: e.currentTarget.value || undefined })} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div class="gt-chart">
          <canvas ref={ref} onPointerDown={down as any} onPointerMove={move as any} onPointerUp={up} />
        </div>
      </div>
    </div>
  );
}
