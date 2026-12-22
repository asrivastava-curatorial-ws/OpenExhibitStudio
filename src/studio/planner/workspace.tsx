// The Planner workspace: floor plans (halls, booths, exhibits, checks, 3D walk), diagrams (flowcharts, org charts,
// mind maps) and schedules (the Gantt chart of an installation).

import { useEffect } from 'preact/hooks';
import { newId } from '../../shared/model';
import { newPlan, newDiagram, newSchedule, type PlannerDoc } from '../../shared/planner';
import { Select, promptBox, confirmBox, Empty } from '../../ui/kit';
import { doc, update } from '../state';
import { docId, plannerDoc, change, sel } from './state';
import { PlanEditor } from './plan';
import { DiagramEditor } from './diagram';
import { GanttEditor } from './gantt';
import '../../styles/planner.css';

function addDoc(kind: 'plan' | 'flowchart' | 'org' | 'schedule') {
  const list = doc.value?.planner ?? [];
  const n = list.length + 1;
  const d: PlannerDoc = kind === 'plan' ? newPlan(`Floor plan ${n}`) : kind === 'schedule' ? newSchedule(`Schedule ${n}`) : newDiagram(kind === 'org' ? `Org chart ${n}` : `Flowchart ${n}`, kind);
  if (d.kind === 'diagram' && kind === 'org') d.nodes = [{ id: newId('N'), shape: 'card', x: 0, y: 0, w: 190, h: 74, text: 'Name', sub: 'Role' }];
  if (d.kind === 'diagram' && kind === 'flowchart') d.nodes = [{ id: newId('N'), shape: 'terminator', x: 0, y: 0, w: 150, h: 56, text: 'Start' }];
  update((x) => void (x.planner = [...(x.planner ?? []), d]));
  docId.value = d.id;
}

async function renameDoc() {
  const d = plannerDoc.value;
  if (!d) return;
  const name = await promptBox('Rename', d.name);
  if (name) change((x) => void (x.name = name.trim()));
}

async function deleteDoc() {
  const d = plannerDoc.value;
  if (!d || !(await confirmBox(`Delete ${d.name}?`, '', 'Delete', true))) return;
  update((x) => void (x.planner = (x.planner ?? []).filter((y) => y.id !== d.id)));
  docId.value = doc.value?.planner?.[0]?.id ?? '';
}

function duplicateDoc() {
  const d = plannerDoc.value;
  if (!d) return;
  const c = structuredClone(d);
  c.id = newId(d.kind === 'plan' ? 'PL' : d.kind === 'diagram' ? 'DG' : 'SC');
  c.name = `${d.name} copy`;
  update((x) => void (x.planner = [...(x.planner ?? []), c]));
  docId.value = c.id;
}

const ICON = { plan: '▦', diagram: '⧉', schedule: '▤' } as const;

export function PlannerWorkspace() {
  const list = doc.value?.planner ?? [];
  useEffect(() => {
    if (!plannerDoc.value && list.length) docId.value = list[0].id;
  }, [list.length]);
  const d = plannerDoc.value;
  useEffect(() => { sel.value = []; }, [d?.id]);
  return (
    <div class="pl-ws">
      <div class="pl-top">
        <Select value={d?.id ?? ''} options={list.length ? list.map((x) => [x.id, `${ICON[x.kind]} ${x.name}`] as [string, string]) : [['', 'No plans yet']]} onChange={(v) => (docId.value = v)} />
        <button class="small" onClick={() => addDoc('plan')} title="A hall with booths, exhibits, services and visitor paths, checked for aisles, exits and access">＋ Floor plan</button>
        <button class="small" onClick={() => addDoc('flowchart')} title="Flowcharts and other diagrams">＋ Diagram</button>
        <button class="small" onClick={() => addDoc('org')} title="Who does what">＋ Org chart</button>
        <button class="small" onClick={() => addDoc('schedule')} title="A Gantt chart of the build-up">＋ Schedule</button>
        {d && <>
          <button class="small ghost" onClick={renameDoc}>Rename</button>
          <button class="small ghost" onClick={duplicateDoc}>Duplicate</button>
          <button class="small ghost" onClick={deleteDoc}>Delete</button>
        </>}
      </div>
      {!d ? (
        <Empty>
          <h2>Planner</h2>
          <p>Plan the floor of an exhibition or a science fair: walls, doors and exits, booths with their exhibitors (free, held, reserved, allotted), exhibits with the space and services they need, visitor paths. Checks find narrow aisles, blocked clearances, long walks to exits and places a wheelchair cannot turn; walk through it in 3D; print it at scale.</p>
          <p>Draw flowcharts and org charts, and plan the build-up as a Gantt chart.</p>
          <p>
            <button class="primary" onClick={() => addDoc('plan')}>New floor plan</button>{' '}
            <button onClick={() => addDoc('flowchart')}>New diagram</button>{' '}
            <button onClick={() => addDoc('org')}>New org chart</button>{' '}
            <button onClick={() => addDoc('schedule')}>New schedule</button>
          </p>
        </Empty>
      ) : d.kind === 'plan' ? <PlanEditor key={d.id} /> : d.kind === 'diagram' ? <DiagramEditor key={d.id} /> : <GanttEditor key={d.id} />}
    </div>
  );
}
