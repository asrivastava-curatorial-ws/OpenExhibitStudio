// Model workspace, more tools: the modifier stack (worked out from the mesh's base shape until applied), sculpt
// mode (brushes under a circle, mirrored if wished), smart unwrapping, extra edit-mode operations and proportional
// editing, and rigging (a bone chain, binding with automatic weights, poses and keys that become an animation).

import { useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import * as THREE from 'three';
import { Check, Field, Num, Section, Select, errorToast, toast } from '../../ui/kit';
import { MODIFIERS, evaluate, subdivide, type Modifier, type ModifierType } from '../../model/modifiers';
import { sculptMesh, dab, mirrored, writeBack, within, BRUSHES, type Brush, type SculptMesh } from '../../model/sculpt';
import { smartUv, conformalUv } from '../../model/uvs';
import { poke, inset, fillHoles, dissolve, bridge } from '../../model/editops';
import { boneChain, bind, bonesOf, poseOf, setPose, clipOf, type Key } from '../../model/rig';
import { activeMesh, changed, checkpoint, edit, editSel, mode, rev, selected, selectedObjects, session, busy } from './session';
import * as Op from './ops';

// ---------------------------------------------------------------- modifiers

/** Each worked-out geometry's base (geometries are never changed in place, so undo copies share these). */
const BASE = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
export const modsOf = (m: THREE.Object3D): Modifier[] => (Array.isArray(m.userData.modifiers) ? m.userData.modifiers : []);
export const baseOf = (m: THREE.Mesh) => BASE.get(m.geometry) ?? m.geometry;

/** Works the mesh out again from its base with its modifiers. */
async function rebuild(m: THREE.Mesh) {
  const base = baseOf(m);
  const mods = modsOf(m);
  busy.value = 'Working out the modifiers…';
  try {
    const g = mods.length ? await evaluate(base, mods) : base;
    if (g !== base) BASE.set(g, base);
    m.geometry = g;
    changed();
  } catch (e) {
    errorToast(e);
  } finally {
    busy.value = '';
  }
}

function setMods(m: THREE.Mesh, fn: (list: Modifier[]) => Modifier[], key = '') {
  checkpoint(key);
  // A copy keeps the mesh's base: the first modifier remembers the shape it started from.
  if (!BASE.has(m.geometry)) BASE.set(m.geometry, m.geometry);
  m.userData.modifiers = fn(structuredClone(modsOf(m)));
  if (!m.userData.modifiers.length) { m.geometry = baseOf(m); delete m.userData.modifiers; changed(); return; }
  void rebuild(m);
}

/** The modifiers made part of the mesh (before editing its points, sculpting, binding). */
export function bake(m: THREE.Mesh | null): boolean {
  if (!m || !modsOf(m).length) return false;
  delete m.userData.modifiers;
  // A copy of its own: undo copies still share the worked-out geometry, and keep its base.
  m.geometry = m.geometry.clone();
  return true;
}

/** Objects read from a file keep no modifier settings: their shapes already include them. */
export function forgetModifiers(root: THREE.Object3D) {
  root.traverse((o) => { delete o.userData.modifiers; delete o.userData.poseKeys; });
}

const AXES: [string, string][] = [['x', 'X'], ['y', 'Y'], ['z', 'Z']];

export function ModifierPanel(p: { m: THREE.Mesh }) {
  const m = p.m;
  void rev.value;
  const list = modsOf(m);
  const set = (i: number, patch: Partial<Modifier>) => setMods(m, (l) => l.map((x, k) => (k === i ? ({ ...x, ...patch } as Modifier) : x)), `mod-${i}`);
  const field = (i: number, label: string, key: string, o: { min?: number; max?: number; step?: number } = {}) => (
    <Field label={label}><Num value={(list[i] as any)[key]} min={o.min} max={o.max} step={o.step ?? 0.01} onChange={(v) => set(i, { [key]: v } as Partial<Modifier>)} /></Field>
  );
  return (
    <Section title={`Modifiers${list.length ? ` (${list.length})` : ''}`}>
      <p class="small muted" style={{ marginTop: 0 }}>Changes worked out from the shape, top to bottom, until applied.</p>
      {list.map((mod, i) => (
        <div key={i} class="md-mod">
          <div class="md-mod-head">
            <Check value={mod.on !== false} onChange={(v) => set(i, { on: v ? undefined : false })} label={MODIFIERS.find((x) => x.type === mod.type)?.label ?? mod.type} />
            <button class="tiny ghost" title="Earlier" disabled={!i} onClick={() => setMods(m, (l) => { [l[i - 1], l[i]] = [l[i], l[i - 1]]; return l; })}>▲</button>
            <button class="tiny ghost" title="Later" disabled={i === list.length - 1} onClick={() => setMods(m, (l) => { [l[i], l[i + 1]] = [l[i + 1], l[i]]; return l; })}>▼</button>
            <button class="tiny" title="Make it part of the mesh (and those above it)" onClick={() => applyUpTo(m, i)}>Apply</button>
            <button class="tiny ghost" title="Remove" onClick={() => setMods(m, (l) => l.filter((_, k) => k !== i))}>✕</button>
          </div>
          {mod.type === 'mirror' && <div class="grid2"><Field label="Across"><Select value={mod.axis} options={AXES as [any, string][]} onChange={(v) => set(i, { axis: v })} /></Field>{field(i, 'Join closer than', 'merge', { min: 0, step: 0.001 })}</div>}
          {mod.type === 'array' && <>
            <div class="grid2">{field(i, 'Copies', 'count', { min: 1, max: 200, step: 1 })}<Field label="Offset by its size"><Check value={mod.relative} onChange={(v) => set(i, { relative: v })} label="" /></Field></div>
            <div class="grid3">{[0, 1, 2].map((k) => <Field key={k} label={'XYZ'[k]}><Num value={mod.offset[k]} step={0.05} onChange={(v) => set(i, { offset: mod.offset.map((x, j) => (j === k ? v : x)) as [number, number, number] })} /></Field>)}</div>
          </>}
          {mod.type === 'screw' && <div class="grid2"><Field label="Axis"><Select value={mod.axis} options={AXES as [any, string][]} onChange={(v) => set(i, { axis: v })} /></Field>{field(i, 'Copies', 'steps', { min: 1, max: 360, step: 1 })}{field(i, 'Turn (°)', 'angle', { step: 15 })}{field(i, 'Rise', 'rise', { step: 0.05 })}</div>}
          {mod.type === 'subdivide' && <div class="grid2">{field(i, 'Levels', 'levels', { min: 0, max: 4, step: 1 })}<Field label="Smooth"><Check value={mod.smooth} onChange={(v) => set(i, { smooth: v })} label="" /></Field></div>}
          {mod.type === 'bevel' && <div class="grid3">{field(i, 'Width', 'width', { min: 0, step: 0.01 })}{field(i, 'Segments', 'segments', { min: 1, max: 12, step: 1 })}{field(i, 'Edges over (°)', 'angle', { min: 1, max: 179, step: 5 })}</div>}
          {mod.type === 'solidify' && <div class="grid2">{field(i, 'Thickness', 'thickness', { step: 0.005 })}{field(i, 'Offset (−1 in, 1 out)', 'offset', { min: -1, max: 1, step: 0.5 })}</div>}
          {mod.type === 'smooth' && <div class="grid2">{field(i, 'Times', 'iterations', { min: 0, max: 100, step: 1 })}{field(i, 'Strength', 'factor', { min: 0, max: 1, step: 0.05 })}</div>}
          {mod.type === 'displace' && <div class="grid3">{field(i, 'Strength', 'strength', { step: 0.01 })}{field(i, 'Size of bumps', 'scale', { min: 0.01, step: 0.5 })}{field(i, 'Seed', 'seed', { step: 1 })}</div>}
          {mod.type === 'decimate' && field(i, 'Keep (share)', 'ratio', { min: 0.02, max: 1, step: 0.05 })}
          {mod.type === 'weld' && field(i, 'Join closer than', 'distance', { min: 0, step: 0.0001 })}
        </div>
      ))}
      <Select value={'' as ModifierType | ''} options={[['', '＋ Add a modifier…'], ...MODIFIERS.map((x) => [x.type, x.label] as [ModifierType, string])]} onChange={(v) => { if (v) setMods(m, (l) => [...l, MODIFIERS.find((x) => x.type === v)!.make()]); }} />
      {list.length > 0 && <button class="small" style={{ marginTop: '6px' }} onClick={() => edit(() => void bake(m))}>Apply all</button>}
    </Section>
  );
}

async function applyUpTo(m: THREE.Mesh, i: number) {
  const list = modsOf(m);
  checkpoint();
  const done = await evaluate(baseOf(m), list.slice(0, i + 1));
  const rest = list.slice(i + 1);
  m.geometry = done;
  if (rest.length) { m.userData.modifiers = rest; BASE.set(m.geometry, done); await rebuild(m); }
  else { delete m.userData.modifiers; changed(); }
}

// ---------------------------------------------------------------- sculpting

export const brush = signal<Brush>('draw');
export const brushRadius = signal(40);
export const brushStrength = signal(0.5);
export const symmetry = signal<'' | 'x' | 'y' | 'z'>('x');

let stroke: { m: THREE.Mesh; sm: SculptMesh; start: Float32Array; grabbed?: Map<number, number>; plane: THREE.Plane; from: THREE.Vector3; invert: boolean; radius: number; last: number } | null = null;

/** A stroke begins on the mesh: one undo step, the brush's first dab. */
export function strokeBegin(m: THREE.Mesh, hit: THREE.Intersection, radius: number, invert: boolean, viewDir: THREE.Vector3) {
  checkpoint();
  if (bake(m)) toast('Modifiers applied: sculpting works on the mesh itself', 'info');
  m.geometry = Op.editable(m.geometry);
  const sm = sculptMesh(m.geometry);
  m.updateMatrixWorld(true);
  const inv = m.matrixWorld.clone().invert();
  const local = hit.point.clone().applyMatrix4(inv);
  const scale = m.matrixWorld.getMaxScaleOnAxis() || 1;
  const r = radius / scale;
  stroke = { m, sm, start: new Float32Array(sm.pos), plane: new THREE.Plane().setFromNormalAndCoplanarPoint(viewDir.clone().negate(), hit.point), from: hit.point.clone(), invert, radius: r, last: 0 };
  if (brush.value === 'grab') stroke.grabbed = within(sm, local, r);
  else strokeDab(hit);
}

function normalAt(hit: THREE.Intersection, m: THREE.Mesh): THREE.Vector3 {
  return hit.face ? hit.face.normal.clone() : new THREE.Vector3(0, 0, 1);
}

/** The brush moves on: another dab where it is over the mesh (grab follows the pointer's plane). */
export function strokeMove(hit: THREE.Intersection | null, ray: THREE.Ray) {
  const s = stroke;
  if (!s) return;
  if (brush.value === 'grab') {
    const p = ray.intersectPlane(s.plane, new THREE.Vector3());
    if (!p) return;
    const inv = s.m.matrixWorld.clone().invert();
    const delta = p.clone().applyMatrix4(inv).sub(s.from.clone().applyMatrix4(inv));
    const centre = s.from.clone().applyMatrix4(inv);
    const d = { brush: 'grab' as Brush, centre, normal: new THREE.Vector3(), radius: s.radius, strength: brushStrength.value, delta, start: s.start, grabbed: s.grabbed };
    const touched = new Set(dab(s.sm, d).keys());
    if (symmetry.value) { const md = mirrored(d, symmetry.value); md.start = s.start; for (const k of dab(s.sm, md).keys()) touched.add(k); }
    writeBack(s.sm, touched);
    return;
  }
  if (hit) strokeDab(hit);
}

function strokeDab(hit: THREE.Intersection) {
  const s = stroke!;
  const inv = s.m.matrixWorld.clone().invert();
  const centre = hit.point.clone().applyMatrix4(inv);
  const d = { brush: brush.value, centre, normal: normalAt(hit, s.m), radius: s.radius, strength: brushStrength.value, invert: s.invert };
  const touched = new Set(dab(s.sm, d).keys());
  if (symmetry.value) for (const k of dab(s.sm, mirrored(d, symmetry.value)).keys()) touched.add(k);
  writeBack(s.sm, touched);
}

export function strokeEnd() {
  if (!stroke) return;
  stroke.m.geometry.computeVertexNormals();
  stroke = null;
  changed();
}
export const sculpting = () => !!stroke;

export function SculptPanel() {
  const m = activeMesh();
  return (
    <Section title={`Sculpt${m ? ` · ${m.name || 'mesh'}` : ''}`}>
      {!m ? <p class="small muted">Select a mesh first.</p> : <p class="small muted" style={{ marginTop: 0 }}>Drag on the mesh. Ctrl (or ⌘) while dragging works the other way (draw in, inflate shrinks). Drag off the mesh to turn the view.</p>}
      <div class="md-btns">{BRUSHES.map(([b, l]) => <button key={b} class={`small ${brush.value === b ? 'primary' : ''}`} onClick={() => (brush.value = b)}>{l}</button>)}</div>
      <div class="grid2">
        <Field label="Size (px)"><Num value={brushRadius.value} min={4} max={400} step={2} onChange={(v) => (brushRadius.value = v)} /></Field>
        <Field label="Strength"><Num value={brushStrength.value} min={0.02} max={1} step={0.05} onChange={(v) => (brushStrength.value = v)} /></Field>
        <Field label="Mirror across"><Select value={symmetry.value} options={[['', 'Nothing'], ['x', 'X'], ['y', 'Y'], ['z', 'Z']]} onChange={(v) => (symmetry.value = v as '' | 'x')} /></Field>
      </div>
      {m && <div class="md-btns">
        <button class="small" onClick={() => edit(() => { bake(m); m.geometry = subdivide(m.geometry, 1, true); })} title="More points to sculpt with (smooth subdivision)">Add detail</button>
        <button class="small" onClick={() => edit(() => Op.shade(m, true))}>Smooth shading</button>
      </div>}
      <button class="small" onClick={() => (mode.value = 'object')}>Back to object mode</button>
    </Section>
  );
}

// ---------------------------------------------------------------- unwrap and edit extras

export function smartUnwrap(m: THREE.Mesh) {
  edit(() => { bake(m); m.geometry = smartUv(m.geometry); });
  toast('Unwrapped: charts of triangles facing alike, packed into the texture', 'ok');
}

export function conformalUnwrap(m: THREE.Mesh) {
  let pieces = 0;
  edit(() => { bake(m); m.geometry = conformalUv(m.geometry); pieces = m.geometry.userData.uvPieces ?? 0; });
  toast(`Unwrapped into ${pieces} piece${pieces === 1 ? '' : 's'}, cut where it bends sharply, laid flat keeping its angles`, 'ok');
}

export const propRadius = signal(0);

export function EditExtras() {
  const m = activeMesh();
  const [amount, setAmount] = useState(0.3);
  const [depth, setDepth] = useState(0);
  if (!m) return null;
  const es = editSel.value;
  const faces = es.kind === 'face' ? es.items : [];
  const run = (fn: () => { geometry: THREE.BufferGeometry; faces: number[] }) => {
    const r = edit(fn);
    if (r) { m.geometry = r.geometry; editSel.value = { kind: 'face', items: r.faces }; changed(); }
  };
  return (
    <>
      <div class="md-inline">
        <Field label="Inset (share)"><Num value={amount} min={0.01} max={0.95} step={0.05} onChange={setAmount} /></Field>
        <Field label="and push out"><Num value={depth} step={0.01} onChange={setDepth} /></Field>
        <button class="small" disabled={!faces.length} onClick={() => run(() => inset(m.geometry, faces, amount, depth))}>Inset</button>
      </div>
      <div class="md-btns">
        <button class="small" disabled={!faces.length} title="A point in the middle of each triangle" onClick={() => run(() => poke(m.geometry, faces))}>Poke</button>
        <button class="small" onClick={() => { const r = edit(() => fillHoles(m.geometry)); if (r) { m.geometry = r.geometry; changed(); toast(r.holes ? `${r.holes} hole${r.holes > 1 ? 's' : ''} filled` : 'No holes', 'ok'); } }}>Fill holes</button>
        <button class="small" onClick={() => { edit(() => (m.geometry = Op.editable(subdivide(m.geometry, 1, false)))); editSel.value = { kind: es.kind, items: [] }; }}>Subdivide all</button>
      </div>
      <div class="md-btns">
        <button class="small" disabled={es.kind !== 'vertex' || !es.items.length} title="Remove the chosen points and merge the triangles round them" onClick={() => run(() => dissolve(m.geometry, es.items))}>Dissolve points</button>
        <button class="small" disabled={es.kind !== 'vertex' || es.items.length < 6} title="Join two open loops of chosen border points with a band" onClick={() => {
          const r = bridge(m.geometry, es.items);
          if ('error' in r) { toast(r.error, 'warn'); return; }
          run(() => r);
        }}>Bridge loops</button>
      </div>
      <Field label="Proportional editing (radius; 0: off)" hint="Moving points pulls the points round them, less the further they are"><Num value={propRadius.value} min={0} max={100} step={0.05} onChange={(v) => (propRadius.value = v)} /></Field>
    </>
  );
}

// ---------------------------------------------------------------- rigging

const keyTime = signal(0);
let playing = 0;

function skinnedOf(o: THREE.Object3D | null): THREE.SkinnedMesh | null {
  return o && (o as THREE.SkinnedMesh).isSkinnedMesh ? (o as THREE.SkinnedMesh) : null;
}

export function RigPanel(p: { o: THREE.Object3D }) {
  const o = p.o;
  const [count, setCount] = useState(3);
  void rev.value;
  const mesh = (o as THREE.Mesh).isMesh && !(o as THREE.SkinnedMesh).isSkinnedMesh ? (o as THREE.Mesh) : null;
  const sk = skinnedOf(o) ?? skinnedOf(findSkinned(o));
  const keys: Key[] = sk?.userData.poseKeys ?? [];
  const addChain = () => edit(() => {
    const m = mesh!;
    m.geometry.computeBoundingBox();
    const b = m.geometry.boundingBox!, size = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
    // Along the longest side, from end to end.
    const axis = size.x >= size.y && size.x >= size.z ? 'x' : size.y >= size.z ? 'y' : 'z';
    const from = c.clone(), to = c.clone();
    from[axis] = b.min[axis]; to[axis] = b.max[axis];
    m.updateMatrixWorld(true);
    const root = boneChain(from.applyMatrix4(m.matrixWorld), to.applyMatrix4(m.matrixWorld), count, m.name || 'Bone');
    const parent = m.parent ?? session.value!.root;
    parent.updateMatrixWorld(true);
    root.position.applyMatrix4(parent.matrixWorld.clone().invert());
    // The chain's steps are in world size: bring them into the parent's.
    const s = 1 / (parent.matrixWorld.getMaxScaleOnAxis() || 1);
    root.traverse((x) => { if (x !== root) x.position.multiplyScalar(s); });
    parent.add(root);
    bonesOf(root).forEach((x) => Op.oid(x));
    m.userData.chain = Op.oid(root);
  });
  const bindNow = () => {
    const m = mesh!;
    let chain: THREE.Bone | null = null;
    session.value!.root.traverse((x) => { if (!chain && x.userData.oid === m.userData.chain) chain = x as THREE.Bone; });
    if (!chain) return toast('Add a bone chain first', 'error');
    edit(() => {
      bake(m);
      const parent = m.parent!;
      const skm = bind(m, chain!);
      Op.oid(skm);
      parent.add(skm);
      m.removeFromParent();
      selected.value = [Op.oid(skm)];
    });
    toast('Bound: select a bone in the list and turn it (R) to pose the mesh', 'ok');
  };
  const insertKey = () => {
    if (!sk) return;
    edit(() => {
      const list: Key[] = [...(sk.userData.poseKeys ?? []).filter((k: Key) => Math.abs(k.t - keyTime.value) > 1e-3), { t: keyTime.value, pose: poseOf(sk) }].sort((a, b) => a.t - b.t);
      sk.userData.poseKeys = list;
      session.value!.root.animations = list.length > 1 ? [clipOf(list)] : [];
    }, 'key');
  };
  const play = () => {
    if (!sk || keys.length < 2) return;
    if (playing) { cancelAnimationFrame(playing); playing = 0; return; }
    const clip = clipOf(keys), mixer = new THREE.AnimationMixer(sk);
    mixer.clipAction(clip).play();
    let last = performance.now();
    const step = () => { const t = performance.now(); mixer.update((t - last) / 1000); last = t; changed(); playing = requestAnimationFrame(step); };
    playing = requestAnimationFrame(step);
  };
  if (!mesh && !sk) return null;
  return (
    <Section title="Rig">
      {mesh && <>
        <p class="small muted" style={{ marginTop: 0 }}>A chain of bones along the mesh, then the mesh bound to it: each point follows the bones nearest it.</p>
        <div class="md-inline">
          <Field label="Bones"><Num value={count} min={1} max={30} step={1} onChange={(v) => setCount(Math.round(v))} /></Field>
          <button class="small" onClick={addChain}>Add a bone chain</button>
        </div>
        <div class="md-btns"><button class="small" disabled={!mesh.userData.chain} onClick={bindNow}>Bind (automatic weights)</button></div>
      </>}
      {sk && <>
        <p class="small muted" style={{ marginTop: 0 }}>Pose the bones (select one, turn it with R), then keep the pose as a key at a time. Keys play as the animation “Pose animation”, saved with the model.</p>
        <div class="md-inline">
          <Field label="Time (s)"><Num value={keyTime.value} min={0} max={600} step={0.25} onChange={(v) => (keyTime.value = v)} /></Field>
          <button class="small" onClick={insertKey}>Key the pose</button>
          <button class="small" disabled={keys.length < 2} onClick={play}>{playing ? '■ Stop' : '▶ Play'}</button>
        </div>
        <div class="md-btns">
          {keys.map((k) => <button key={k.t} class="tiny" title="Go to this pose" onClick={() => { setPose(sk, k.pose); keyTime.value = k.t; changed(); }}>{k.t}s</button>)}
          {keys.length > 0 && <button class="tiny ghost" onClick={() => edit(() => { delete sk.userData.poseKeys; session.value!.root.animations = []; })}>Clear keys</button>}
          <button class="tiny ghost" onClick={() => edit(() => { for (const b of sk.skeleton.bones) b.quaternion.identity(); })}>Rest pose</button>
        </div>
      </>}
    </Section>
  );
}

function findSkinned(o: THREE.Object3D): THREE.Object3D | null {
  // A selected bone: its skinned mesh.
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if ((p as THREE.SkinnedMesh).isSkinnedMesh) return p;
  return null;
}

export { selectedObjects };
