// The Sandbox workspace's state: which sandbox, tool and selection, how new shapes look, and the running simulation
// (shared by the stage and the panels). Designing changes the exhibit; while it runs, changes stay in the run until
// "Keep" makes the run's state the start.

import { signal } from '@preact/signals';
import type { Sandbox, SbAttachment, SbJoint, SbObject } from '../../shared/model';
import { newId } from '../../shared/model';
import { doc, update } from '../state';
import { SandboxSim, defaultSandbox } from '../../engine/sandbox/sim';
import type { ToolId } from '../../engine/sandbox/tools';
import { SANDBOX_EXAMPLES } from '../../engine/sandbox/examples';

export const sbId = signal('');
export const tool = signal<ToolId>('sketch');
export const selection = signal<string[]>([]);
export const selJoint = signal('');
export const selAtt = signal('');
export const newStyle = signal({ color: '', material: 'Default', layers: 'A' });
export const showVelocities = signal(false);
export const visitorPreview = signal(false);
/** Bumped when the running simulation changes in a way panels show (selection info, running state). */
export const simTick = signal(0);
export const output = signal<string[]>([]);

export function sandboxes(): Sandbox[] {
  return doc.value?.sandboxes ?? [];
}

export function current(): Sandbox | null {
  const list = sandboxes();
  return list.find((s) => s.id === sbId.value) ?? list[0] ?? null;
}

/** The one simulation of the workspace. */
export const sim = { current: null as SandboxSim | null };

/** Designing (not run yet, or stopped): changes go into the exhibit. */
export function designing(): boolean {
  const s = sim.current;
  return !s || (!s.running && s.time === 0);
}

const uniqueName = (base: string) => {
  const names = new Set(sandboxes().map((s) => s.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
};

export function newSandbox(example?: string) {
  const id = newId('SB');
  const ex = SANDBOX_EXAMPLES.find((e) => e.id === example);
  const s = ex ? ex.make(id) : defaultSandbox('Sandbox', id);
  s.name = uniqueName(ex ? ex.title : 'Sandbox');
  update((d) => void (d.sandboxes ??= []).push(s));
  sbId.value = s.id;
  selection.value = [];
  selJoint.value = selAtt.value = '';
}

export function changeSandbox(fn: (s: Sandbox) => void, key = '') {
  const id = current()?.id;
  if (!id) return;
  update((d) => {
    const s = d.sandboxes?.find((x) => x.id === id);
    if (s) fn(s);
  }, key);
}

/** Changes an object: in the design, or in the run. */
export function editObject(id: string, fn: (o: SbObject) => void, key = '') {
  if (designing()) {
    changeSandbox((s) => {
      const o = s.objects.find((x) => x.id === id);
      if (o) fn(o);
    }, key);
  } else {
    sim.current?.change(id, fn);
    simTick.value++;
  }
}

export function editJoint(id: string, fn: (j: SbJoint) => void, key = '') {
  if (designing()) {
    changeSandbox((s) => {
      const j = s.joints.find((x) => x.id === id);
      if (j) fn(j);
    }, key);
  } else {
    sim.current?.changeJoint(id, fn);
    simTick.value++;
  }
}

export function editAttachment(id: string, fn: (a: SbAttachment) => void, key = '') {
  if (designing()) {
    changeSandbox((s) => {
      const a = s.attachments.find((x) => x.id === id);
      if (a) fn(a);
    }, key);
  } else {
    sim.current?.changeAttachment(id, fn);
    simTick.value++;
  }
}

export function editWorld(fn: (w: Sandbox['world']) => void, key = '') {
  sim.current?.setWorld(fn);
  changeSandbox((s) => fn(s.world), key);
}

/** The scene's things back into the exhibit (after a tool changed the design). */
export function commit() {
  const s = sim.current;
  if (!s || !designing()) return;
  const sc = s.scene();
  changeSandbox((x) => {
    x.objects = sc.objects;
    x.joints = sc.joints;
    x.attachments = sc.attachments;
  });
}

/** What the design looks like, for noticing changes made elsewhere (undo, panels); the view does not count. */
export function signature(s: Sandbox | null): string {
  if (!s) return '';
  const { view: _v, ...rest } = s;
  return JSON.stringify(rest);
}

export function selectedObject(): SbObject | null {
  if (selection.value.length !== 1) return null;
  const id = selection.value[0];
  const s = sim.current;
  if (s && !designing()) return s.objects().find((o) => o.id === id) ?? null;
  return current()?.objects.find((o) => o.id === id) ?? null;
}

export function deleteSelection() {
  const s = sim.current;
  if (!s) return;
  for (const id of selection.value) s.remove(id);
  if (selJoint.value) s.removeJoint(selJoint.value);
  if (selAtt.value) s.removeAttachment(selAtt.value);
  selection.value = [];
  selJoint.value = selAtt.value = '';
  commit();
  simTick.value++;
}
