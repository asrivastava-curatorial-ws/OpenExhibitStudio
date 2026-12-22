// The model being edited: a three.js group kept while Studio is open (leaving the workspace loses
// nothing), what is selected, object or edit mode, and undo. Undo keeps copies of the object tree
// that share geometries and materials; changes make new geometries and materials instead of
// changing them, so the copies stay as they were.
import { signal } from '@preact/signals';
import * as THREE from 'three';
import { clone as skeletonClone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { Asset } from '../../shared/model';
import { oid } from './ops';

export interface Session {
  root: THREE.Group;
  name: string;
  /** The exhibit file it came from (saving can put the new file in its place). */
  source: Asset | null;
  dirty: boolean;
}

export type EditSel = { kind: 'vertex' | 'face'; items: number[] };

export const session = signal<Session | null>(null);
/** Something in the model changed: views and panels redraw. */
export const rev = signal(0);
export const selected = signal<string[]>([]);
export const mode = signal<'object' | 'edit' | 'sculpt'>('object');
export const editKind = signal<'vertex' | 'face'>('vertex');
export const editSel = signal<EditSel>({ kind: 'vertex', items: [] });
export const gizmo = signal<'translate' | 'rotate' | 'scale'>('translate');
export const shading = signal<'material' | 'solid' | 'wire' | 'xray'>('material');
export const snap = signal(false);
export const busy = signal('');

interface Snap {
  root: THREE.Group;
  selected: string[];
}
const undoStack: Snap[] = [];
const redoStack: Snap[] = [];
export const historyRev = signal(0);

export function newSession(name = 'Model', source: Asset | null = null, content?: THREE.Object3D): Session {
  const root = new THREE.Group();
  root.name = name;
  oid(root);
  // A file's shapes already include any modifiers and keys it was saved with.
  content?.traverse((o) => { delete o.userData.modifiers; delete o.userData.poseKeys; });
  if (content) root.add(content);
  const s: Session = { root, name, source, dirty: false };
  undoStack.length = 0;
  redoStack.length = 0;
  session.value = s;
  selected.value = content ? [oid(content)] : [];
  mode.value = 'object';
  editSel.value = { kind: editKind.value, items: [] };
  historyRev.value++;
  rev.value++;
  return s;
}

function copyTree(root: THREE.Group): THREE.Group {
  // Clones share geometries and materials (they are never changed in place); skinned meshes are bound to the
  // copies of their bones.
  const c = skeletonClone(root) as THREE.Group;
  c.animations = root.animations;
  return c;
}

let lastKey = '', lastAt = 0;

/**
 * Remembers the model before a change (call before changing anything). Changes with the same
 * `key` within a second share one undo step (dragging a slider, picking a colour).
 */
export function checkpoint(key = '') {
  const s = session.value;
  if (!s) return;
  const now = performance.now();
  if (key && key === lastKey && now - lastAt < 1000) {
    lastAt = now;
    s.dirty = true;
    return;
  }
  lastKey = key;
  lastAt = now;
  undoStack.push({ root: copyTree(s.root), selected: [...selected.value] });
  if (undoStack.length > 40) undoStack.shift();
  redoStack.length = 0;
  s.dirty = true;
  historyRev.value++;
}

/** A change done: views redraw. */
export function changed() {
  const s = session.value;
  if (s) s.dirty = true;
  rev.value++;
}

/** Runs a change as one undo step. */
export function edit<T>(fn: (s: Session) => T, key = ''): T | undefined {
  const s = session.value;
  if (!s) return undefined;
  checkpoint(key);
  const r = fn(s);
  changed();
  return r;
}

function restore(snap: Snap) {
  const s = session.value!;
  s.root = snap.root;
  selected.value = snap.selected.filter((id) => !!byId(id));
  editSel.value = { kind: editKind.value, items: [] };
  rev.value++;
  historyRev.value++;
}

export function undo() {
  const s = session.value;
  const snap = undoStack.pop();
  if (!s || !snap) return;
  redoStack.push({ root: copyTree(s.root), selected: [...selected.value] });
  restore(snap);
}

export function redo() {
  const s = session.value;
  const snap = redoStack.pop();
  if (!s || !snap) return;
  undoStack.push({ root: copyTree(s.root), selected: [...selected.value] });
  restore(snap);
}

export function canUndo() {
  return undoStack.length > 0;
}

export function canRedo() {
  return redoStack.length > 0;
}

export function byId(id: string): THREE.Object3D | null {
  const s = session.value;
  if (!s) return null;
  let found: THREE.Object3D | null = null;
  s.root.traverse((o) => {
    if (!found && o.userData.oid === id) found = o;
  });
  return found;
}

export function selectedObjects(): THREE.Object3D[] {
  return selected.value.map(byId).filter((o): o is THREE.Object3D => !!o && o !== session.value?.root);
}

/** The object edit mode works on (the last selected mesh). */
export function activeMesh(): THREE.Mesh | null {
  const objs = selectedObjects();
  for (let i = objs.length - 1; i >= 0; i--) if ((objs[i] as THREE.Mesh).isMesh) return objs[i] as THREE.Mesh;
  return null;
}
