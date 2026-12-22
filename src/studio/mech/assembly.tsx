// Assemblies: components (instances of parts) joined by joints. Joints are made by picking where the moving
// component joins (a hole's edge, a shaft's end, a flat face) and where it joins to; it then turns, slides or both,
// within limits, and can follow another joint (gears). Animate plays a joint; STEP, URDF and a parts list go out.

import { useEffect, useRef, useState } from 'preact/hooks';
import { signal, effect } from '@preact/signals';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import JSZip from 'jszip';
import { newId } from '../../shared/model';
import type { MechAssembly, MechPart, Joint, JointKind, JointOrigin, Component } from '../../shared/mech';
import type { PartResult } from '../../mech/kernel';
import { solveAssembly, decompose, urdf, assemblyMotion, loopsOf, type Solved } from '../../mech/assembly';
import { toGlb } from '../../mech/glb';
import { importFiles } from '../media-import';
import { Select, Check, errorToast, promptBox, toast } from '../../ui/kit';
import { saveFile } from '../../shared/api';
import { doc } from '../state';
import { assembly, change, status, assetUrls } from './state';
import { build, assemblyStepOf, stlOf } from './kernel-client';

const asmSel = signal<{ kind: 'comp' | 'joint'; id: string } | null>(null);
/** Making a joint: the first pick (the moving component) and the second (what it joins to). */
const jointPick = signal<null | { step: 'a' | 'b'; child?: { comp: string; o: JointOrigin } }>(null);
/** Joint values while animating (not saved). */
const live = signal<Record<string, number>>({});
/** The last solved state: linkages start from it (staying on their branch); joints whose loop does not fit. */
const solvedState = signal<Solved | null>(null);
let guess: Record<string, number> = {};
const results = signal<Map<string, PartResult>>(new Map());

const parts = () => (doc.value?.mechanics ?? []).filter((d) => d.kind === 'part') as MechPart[];

// Parts are built once per version (a component uses its part's result).
const builtKey = new Map<string, string>();
async function ensureBuilt(list: MechPart[]) {
  for (const p of list) {
    const key = JSON.stringify(p);
    if (builtKey.get(p.id) === key) continue;
    builtKey.set(p.id, key);
    try {
      const r = await build(p, assetUrls());
      if (r) results.value = new Map(results.value).set(p.id, r);
    } catch (e) {
      status.value = `${p.name}: ${(e as Error).message}`;
    }
  }
}

/** Places on a part where joints attach: centres of round edges (their axis) and of flat faces (their normal). */
function snapsOf(r: PartResult): JointOrigin[] {
  const out: JointOrigin[] = [];
  for (const b of r.bodies) {
    for (const e of b.edges) if (e.circle) out.push({ at: e.circle.c, z: e.circle.n, x: perp(e.circle.n) });
    for (const f of b.faces) if (f.type === 'PLANE') out.push({ at: f.center, z: f.normal, x: perp(f.normal) });
  }
  // Coincident places (a hole's two edges on the same axis are different places; the same centre twice is one).
  const seen = new Set<string>();
  return out.filter((o) => { const k = o.at.map((v) => v.toFixed(3)).join(',') + o.z.map((v) => Math.abs(v).toFixed(3)).join(','); if (seen.has(k)) return false; seen.add(k); return true; });
}
function perp(n: [number, number, number]): [number, number, number] {
  const a: [number, number, number] = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const d = a[0] * n[0] + a[1] * n[1] + a[2] * n[2];
  const x: [number, number, number] = [a[0] - n[0] * d, a[1] - n[1] * d, a[2] - n[2] * d];
  const l = Math.hypot(...x) || 1;
  return [x[0] / l, x[1] / l, x[2] / l];
}

class AsmView {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(35, 1, 0.5, 100000);
  controls: OrbitControls;
  groups = new Map<string, THREE.Group>();
  snapMarks = new THREE.Group();
  private raf = 0;
  private ray = new THREE.Raycaster();
  private down: { x: number; y: number } | null = null;
  hoverSnap: { comp: string; o: JointOrigin } | null = null;

  constructor(private el: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color(0x1c2128);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(250, -320, 220);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404850, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(150, -250, 400);
    this.scene.add(sun);
    const grid = new THREE.GridHelper(600, 30, 0x484f58, 0x2d333b);
    grid.rotation.x = Math.PI / 2;
    this.scene.add(grid, new THREE.AxesHelper(40), this.snapMarks);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.mouseButtons = { LEFT: null as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.addEventListener('change', () => this.draw());
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(el);
    this.dispose = () => { ro.disconnect(); cancelAnimationFrame(this.raf); this.controls.dispose(); this.renderer.dispose(); this.renderer.domElement.remove(); };
    const c = this.renderer.domElement;
    c.addEventListener('pointerdown', (e) => (this.down = { x: e.clientX, y: e.clientY }));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', (e) => this.onUp(e));
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    this.resize();
  }
  dispose: () => void;

  resize() {
    const w = Math.max(10, this.el.clientWidth), h = Math.max(10, this.el.clientHeight);
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.draw();
  }
  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.renderer.render(this.scene, this.camera); });
  }

  /** Meshes of each component (rebuilt when parts change), placed by the solved assembly. */
  update(asm: MechAssembly) {
    const res = results.value;
    const solved = solveAssembly(asm, live.value, guess);
    guess = solved.values;
    if (solvedState.peek()?.open.join() !== solved.open.join()) solvedState.value = solved;
    const keep = new Set<string>();
    for (const c of asm.components) {
      const r = res.get(c.part);
      const key = `${c.id}:${r ? r.ms + ':' + r.volume : 'none'}:${c.hidden ? 1 : 0}`;
      keep.add(c.id);
      let g = this.groups.get(c.id);
      if (!g || g.userData.key !== key) {
        if (g) { this.scene.remove(g); g.traverse((o) => (o as THREE.Mesh).geometry?.dispose?.()); }
        g = new THREE.Group();
        g.userData = { key, comp: c.id };
        g.matrixAutoUpdate = false;
        const part = parts().find((p) => p.id === c.part);
        const mat = new THREE.MeshStandardMaterial({ color: part?.color ?? part?.material.color ?? '#c9ced4', roughness: 0.55, metalness: part?.material.metal ? 0.45 : 0.05, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
        if (r && !c.hidden) for (const b of r.bodies) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(b.vertices, 3));
          geo.setAttribute('normal', new THREE.BufferAttribute(b.normals, 3));
          geo.setIndex(new THREE.BufferAttribute(b.triangles, 1));
          const m = new THREE.Mesh(geo, mat);
          m.userData.comp = c.id;
          g.add(m);
          const eg = new THREE.BufferGeometry();
          eg.setAttribute('position', new THREE.BufferAttribute(b.lines, 3));
          g.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x1b1f24 })));
        }
        this.scene.add(g);
        this.groups.set(c.id, g);
      }
      g.matrix.copy(solved.matrices.get(c.id) ?? new THREE.Matrix4());
      g.matrixWorldNeedsUpdate = true;
      const on = asmSel.value?.kind === 'comp' && asmSel.value.id === c.id;
      g.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial; if (m?.emissive) m.emissive.set(on ? 0x1f4f8f : 0x000000); });
    }
    for (const [id, g] of this.groups) if (!keep.has(id)) { this.scene.remove(g); this.groups.delete(id); }
    this.draw();
  }

  fit() {
    const box = new THREE.Box3();
    for (const g of this.groups.values()) box.expandByObject(g);
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3()).length();
    this.controls.target.copy(c);
    const dir = this.camera.position.clone().sub(c).normalize();
    this.camera.position.copy(c).add(dir.multiplyScalar(size * 1.6 + 50));
    this.controls.update();
    this.draw();
  }

  private ndc(e: { clientX: number; clientY: number }) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }
  /** For tests: a component's point (its own coordinates) on the screen. */
  screenOf(comp: string, x: number, y: number, z: number): [number, number] {
    const g = this.groups.get(comp);
    return this.screen(new THREE.Vector3(x, y, z).applyMatrix4(g?.matrix ?? new THREE.Matrix4()));
  }
  screen(p: THREE.Vector3): [number, number] {
    const v = p.clone().project(this.camera);
    return [((v.x + 1) / 2) * this.el.clientWidth, ((1 - v.y) / 2) * this.el.clientHeight];
  }

  hit(e: { clientX: number; clientY: number }): { comp: string; point: THREE.Vector3 } | null {
    this.ray.setFromCamera(this.ndc(e), this.camera);
    const meshes: THREE.Object3D[] = [];
    for (const g of this.groups.values()) g.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o); });
    const h = this.ray.intersectObjects(meshes, false)[0];
    return h ? { comp: h.object.userData.comp, point: h.point } : null;
  }

  /** The joint place nearest the pointer on the component under it. */
  snapAt(e: { clientX: number; clientY: number }): { comp: string; o: JointOrigin } | null {
    const h = this.hit(e);
    if (!h) return null;
    const asm = assembly.value!;
    const c = asm.components.find((x) => x.id === h.comp);
    const r = c ? results.value.get(c.part) : null;
    if (!c || !r) return null;
    const m = this.groups.get(c.id)!.matrix;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    let best: { o: JointOrigin; d: number } | null = null;
    for (const o of snapsOf(r)) {
      const [x, y] = this.screen(new THREE.Vector3(...o.at).applyMatrix4(m));
      const d = Math.hypot(x - sx, y - sy);
      if (d < 40 && (!best || d < best.d)) best = { o, d };
    }
    return best ? { comp: c.id, o: best.o } : null;
  }

  private onMove(e: PointerEvent) {
    if (!jointPick.value || e.buttons) return;
    const s = this.snapAt(e);
    this.hoverSnap = s;
    this.snapMarks.clear();
    if (s) {
      const m = this.groups.get(s.comp)!.matrix;
      const p = new THREE.Vector3(...s.o.at).applyMatrix4(m);
      const z = new THREE.Vector3(...s.o.z).transformDirection(m);
      const size = 6;
      const dot = new THREE.Mesh(new THREE.SphereGeometry(size * 0.4), new THREE.MeshBasicMaterial({ color: 0xf0883e, depthTest: false }));
      dot.position.copy(p);
      dot.renderOrder = 10;
      const arrow = new THREE.ArrowHelper(z, p, size * 4, 0x58a6ff, size, size * 0.6);
      this.snapMarks.add(dot, arrow);
    }
    this.draw();
  }

  private onUp(e: PointerEvent) {
    const d = this.down;
    this.down = null;
    if (!d || e.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
    const jp = jointPick.value;
    if (jp) {
      const s = this.snapAt(e);
      if (!s) return;
      if (jp.step === 'a') {
        jointPick.value = { step: 'b', child: s };
        status.value = 'Now pick where it joins to (on another component)';
      } else if (jp.child && s.comp !== jp.child.comp) {
        addJoint(jp.child, s);
        jointPick.value = null;
        this.snapMarks.clear();
      }
      return;
    }
    const h = this.hit(e);
    asmSel.value = h ? { kind: 'comp', id: h.comp } : null;
  }
}

function addJoint(child: { comp: string; o: JointOrigin }, parent: { comp: string; o: JointOrigin }) {
  const asm = assembly.value!;
  const j: Joint = { id: newId('J'), name: `Joint ${asm.joints.length + 1}`, kind: 'revolute', parent: parent.comp, child: child.comp, a: parent.o, b: child.o, value: 0 };
  // A joint that closes a loop (a linkage): the joints around the loop move with it, all but the first, which drives.
  const loop = loopsOf({ ...asm, joints: [...asm.joints, j] }).get(j.id);
  change<MechAssembly>((d) => {
    d.joints.push(j);
    if (!loop) return;
    const free = loop.map((id) => d.joints.find((x) => x.id === id)!).filter((x) => x.kind !== 'rigid' && !x.link);
    for (const x of free.slice(1)) x.solved = true;
  });
  asmSel.value = { kind: 'joint', id: j.id };
  const nm = (id: string) => asm.components.find((c) => c.id === id)?.name;
  status.value = loop ? `${j.name} closes a loop: the joints around it now move with ${asm.joints.find((x) => x.id === loop[0])?.name ?? 'the first'}` : `${j.name}: ${nm(child.comp)} turns on ${nm(parent.comp)}`;
}

function insertPart(partId: string) {
  const asm = assembly.value, p = parts().find((x) => x.id === partId);
  if (!asm || !p) return;
  const n = asm.components.filter((c) => c.part === partId).length;
  const c: Component = { id: newId('C'), name: `${p.name}${n ? ` ${n + 1}` : ''}`, part: partId, place: [asm.components.length * 30, 0, 0, 0, 0, 0], grounded: asm.components.length === 0 };
  change<MechAssembly>((d) => void d.components.push(c));
  asmSel.value = { kind: 'comp', id: c.id };
}

let anim = 0;
function animate(j: Joint) {
  cancelAnimationFrame(anim);
  if (live.value[j.id] !== undefined) { live.value = {}; return; }
  const lo = j.min ?? (j.kind === 'revolute' || j.kind === 'cylindrical' || j.kind === 'ball' ? 0 : -50), hi = j.max ?? (j.kind === 'revolute' || j.kind === 'cylindrical' || j.kind === 'ball' ? 360 : 50);
  const t0 = performance.now();
  const step = () => {
    const t = ((performance.now() - t0) / 3000) % 2;
    const k = j.min !== undefined || j.kind === 'slider' || j.kind === 'planar' ? (t < 1 ? t : 2 - t) : t / 2;
    live.value = { [j.id]: lo + (hi - lo) * k };
    anim = requestAnimationFrame(step);
  };
  step();
}

/** The assembly as a 3D model asset (GLB) with its motion as the animation “Motion”, for screens. */
async function assemblyToExhibit() {
  const asm = assembly.value;
  if (!asm) return;
  const used = parts().filter((p) => asm.components.some((c) => c.part === p.id) && results.value.get(p.id));
  const meshIndex = new Map(used.map((p, i) => [p.id, i]));
  const comps = asm.components.filter((c) => meshIndex.has(c.part) && !c.hidden);
  const motion = assemblyMotion(asm);
  const glb = toGlb(
    used.map((p) => ({ name: p.name, color: p.color ?? p.material.color, metal: p.material.metal, bodies: results.value.get(p.id)!.bodies })),
    comps.map((c) => ({ name: c.name, mesh: meshIndex.get(c.part)!, matrix: motion.matrices.get(c.id)![0] })),
    asm.joints.some((j) => j.kind !== 'rigid') ? [{ name: 'Motion', times: motion.times, tracks: comps.map((c, i) => ({ node: i, matrices: motion.matrices.get(c.id)! })) }] : [],
    asm.name,
  );
  try {
    const [a] = await importFiles([new File([glb as BlobPart], `${asm.name.replace(/[^\w\- ]+/g, '').trim() || 'assembly'}.glb`, { type: 'model/gltf-binary' })]);
    if (a) toast(`${a.name} is in Media now: a 3D model layer with the animation “Motion” plays it`, 'info', 7000);
  } catch (e) {
    errorToast(e);
  }
}

async function exportAssembly(kind: 'step' | 'urdf' | 'bom') {
  const asm = assembly.value;
  if (!asm) return;
  const used = parts().filter((p) => asm.components.some((c) => c.part === p.id));
  const safe = (s: string) => s.replace(/[^\w\- ]+/g, '').trim() || 'assembly';
  try {
    if (kind === 'step') {
      const solved = solveAssembly(asm);
      const placements = asm.components.map((c) => ({ part: c.part, name: c.name, ...decompose(solved.matrices.get(c.id)!) }));
      await saveFile(`${safe(asm.name)}.step`, await assemblyStepOf(used, placements, assetUrls()), [{ name: 'STEP', ext: ['step', 'stp'] }], 'Export');
    } else if (kind === 'urdf') {
      const zip = new JSZip();
      const masses = new Map(used.map((p) => [p.id, results.value.get(p.id)?.mass ?? 0.1]));
      zip.file(`${safe(asm.name)}.urdf`, urdf(asm, new Map(used.map((p) => [p.id, p.name])), masses));
      for (const p of used) zip.file(`meshes/${p.name.replace(/[^\w-]/g, '_')}.stl`, await stlOf(p, assetUrls()));
      await saveFile(`${safe(asm.name)}-urdf.zip`, await zip.generateAsync({ type: 'blob' }), [{ name: 'ZIP', ext: ['zip'] }], 'Export');
    } else {
      const rows = [['Item', 'Part', 'Quantity', 'Material', 'Mass each (g)', 'Part number', 'Description']];
      used.forEach((p, i) => rows.push([String(i + 1), p.name, String(asm.components.filter((c) => c.part === p.id).length), p.material.name, ((results.value.get(p.id)?.mass ?? 0) * 1000).toFixed(1), p.partNo ?? '', p.description ?? '']));
      const csv = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n') + '\n';
      await saveFile(`${safe(asm.name)}-parts-list.csv`, new Blob([csv], { type: 'text/csv' }), [{ name: 'CSV', ext: ['csv'] }], 'Export');
    }
  } catch (e) {
    errorToast(e);
  }
}

function JointPanel(p: { j: Joint }) {
  const j = p.j, asm = assembly.value!;
  const set = (patch: Partial<Joint>, co = '') => change<MechAssembly>((d) => { const x = d.joints.find((y) => y.id === j.id); if (x) Object.assign(x, patch); }, co);
  const angular = j.kind === 'revolute' || j.kind === 'cylindrical' || j.kind === 'ball';
  const lo = j.min ?? (angular ? -180 : -100), hi = j.max ?? (angular ? 180 : 100);
  const name = (id: string) => asm.components.find((c) => c.id === id)?.name ?? '?';
  const closes = loopsOf(asm).has(j.id), open = !!solvedState.value?.open.includes(j.id);
  return (
    <div class="mk-asm-panel">
      <div class="mk-row"><span>Joint</span><input value={j.name} onInput={(e) => set({ name: e.currentTarget.value }, 'jname')} /></div>
      <p class="small muted">{name(j.child)} on {name(j.parent)}</p>
      <div class="mk-row"><span>Motion</span><Select value={j.kind} options={[['rigid', 'Rigid'], ['revolute', 'Revolute (turns)'], ['slider', 'Slider'], ['cylindrical', 'Cylindrical'], ['ball', 'Ball'], ['planar', 'Planar']] as [JointKind, string][]} onChange={(v) => set({ kind: v, value: 0, value2: 0 })} /></div>
      {j.kind !== 'rigid' && (
        <>
          <div class="mk-row"><span>{angular ? 'Angle °' : 'Distance'}</span><input type="range" min={lo} max={hi} step={angular ? 1 : 0.5} value={live.value[j.id] ?? j.value} onInput={(e) => set({ value: Number(e.currentTarget.value) }, `jv-${j.id}`)} /></div>
          <div class="mk-row"><span /><input type="number" value={+j.value.toFixed(3)} onInput={(e) => set({ value: Number(e.currentTarget.value) || 0 }, `jv-${j.id}`)} /></div>
          {(j.kind === 'cylindrical' || j.kind === 'planar' || j.kind === 'ball') && <div class="mk-row"><span>{j.kind === 'cylindrical' ? 'Slide' : j.kind === 'ball' ? 'Tilt °' : 'Y'}</span><input type="number" value={j.value2 ?? 0} onInput={(e) => set({ value2: Number(e.currentTarget.value) || 0 }, `jv2-${j.id}`)} /></div>}
          <div class="mk-row"><span>Limits</span><span class="mk-pair"><input type="number" placeholder="min" value={j.min ?? ''} onInput={(e) => set({ min: e.currentTarget.value === '' ? undefined : Number(e.currentTarget.value) }, `jmin-${j.id}`)} /><input type="number" placeholder="max" value={j.max ?? ''} onInput={(e) => set({ max: e.currentTarget.value === '' ? undefined : Number(e.currentTarget.value) }, `jmax-${j.id}`)} /></span></div>
          <div class="mk-row"><span>Follows</span><Select value={j.link?.joint ?? ''} options={[['', 'nothing'], ...asm.joints.filter((x) => x.id !== j.id).map((x) => [x.id, x.name] as [string, string])]} onChange={(v) => set({ link: v ? { joint: v, ratio: j.link?.ratio ?? -1 } : undefined })} /></div>
          {j.link && <div class="mk-row" title="Gears: −(driver teeth ÷ driven teeth); rack and pinion: mm per degree"><span>Ratio</span><input type="number" step={0.01} value={j.link.ratio} onInput={(e) => set({ link: { ...j.link!, ratio: Number(e.currentTarget.value) || 0 } }, `jr-${j.id}`)} /></div>}
          {j.link && <div class="mk-row" title="Added to the followed value: half a tooth pitch (360 ÷ teeth ÷ 2) puts meshing teeth into the gaps"><span>Offset</span><input type="number" step={0.5} value={j.link.offset ?? 0} onInput={(e) => set({ link: { ...j.link!, offset: Number(e.currentTarget.value) || 0 } }, `jo-${j.id}`)} /><span class="small muted">{j.kind === 'slider' || j.kind === 'cylindrical' ? asm.unit : '°'}</span></div>}
          {!closes && !j.link && <Check label="Solved: moves with its loop" value={!!j.solved} onChange={(v) => set({ solved: v || undefined })} />}
          <button onClick={() => animate(j)}>{live.value[j.id] !== undefined ? '■ Stop' : '▶ Animate'}</button>
        </>
      )}
      {closes && <p class={`small ${open ? 'mk-bad' : 'muted'}`}>{open ? 'This loop does not fit here: the mechanism cannot reach this position (check lengths, or which joints are Solved).' : 'Closes a loop: the joints marked Solved move so that it fits; its own value does not matter.'}</p>}
      <Check label="Flip (Z axes the same way)" value={!!j.flip} onChange={(v) => set({ flip: v || undefined })} />
      <button class="danger" onClick={() => { change<MechAssembly>((d) => void (d.joints = d.joints.filter((x) => x.id !== j.id))); asmSel.value = null; }}>Delete the joint</button>
    </div>
  );
}

function CompPanel(p: { c: Component }) {
  const c = p.c;
  const set = (patch: Partial<Component>, co = '') => change<MechAssembly>((d) => { const x = d.components.find((y) => y.id === c.id); if (x) Object.assign(x, patch); }, co);
  const moved = assembly.value!.joints.some((j) => j.child === c.id);
  return (
    <div class="mk-asm-panel">
      <div class="mk-row"><span>Component</span><input value={c.name} onInput={(e) => set({ name: e.currentTarget.value }, 'cname')} /></div>
      <Check label="Grounded (does not move)" value={!!c.grounded} onChange={(v) => set({ grounded: v || undefined })} />
      {moved && !c.grounded ? <p class="small muted">A joint places it.</p> : (
        ['X', 'Y', 'Z', 'Turn X°', 'Turn Y°', 'Turn Z°'].map((l, i) => (
          <div key={l} class="mk-row"><span>{l}</span><input type="number" value={c.place[i]} onInput={(e) => { const pl = [...c.place] as Component['place']; pl[i] = Number(e.currentTarget.value) || 0; set({ place: pl }, `cplace-${c.id}`); }} /></div>
        ))
      )}
      <button class="danger" onClick={() => { change<MechAssembly>((d) => { d.components = d.components.filter((x) => x.id !== c.id); d.joints = d.joints.filter((j) => j.parent !== c.id && j.child !== c.id); }); asmSel.value = null; }}>Remove</button>
    </div>
  );
}

export function AssemblyEditor() {
  const ref = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<AsmView | null>(null);
  const asm = assembly.value!;
  useEffect(() => {
    const v = new AsmView(ref.current!);
    setView(v);
    (window as any).__asmView = v;
    let fitted = false;
    const stops = [
      effect(() => { const a = assembly.value; void results.value; void live.value; void asmSel.value; if (a) v.update(a); if (!fitted && v.groups.size && results.value.size) { fitted = true; v.fit(); } }),
      effect(() => { void doc.value?.mechanics; void ensureBuilt(parts().filter((p) => assembly.value?.components.some((c) => c.part === p.id))); }),
    ];
    return () => { stops.forEach((s) => s()); cancelAnimationFrame(anim); live.value = {}; jointPick.value = null; v.dispose(); };
  }, []);
  const s = asmSel.value;
  const selComp = s?.kind === 'comp' ? asm.components.find((c) => c.id === s.id) : null;
  const selJoint = s?.kind === 'joint' ? asm.joints.find((j) => j.id === s.id) : null;
  const loops = loopsOf(asm);
  const allParts = parts();
  const name = (id: string) => asm.components.find((c) => c.id === id)?.name ?? '?';
  return (
    <div class="mk-part">
      <div class="mk-ribbon"><div class="mk-groups">
        <div class="mk-group"><div class="mk-group-tools">
          <Select value="" options={[['', allParts.length ? '＋ Insert a part…' : 'Make a part first'], ...allParts.map((p) => [p.id, p.name] as [string, string])]} onChange={(v) => v && insertPart(v)} />
        </div><div class="mk-group-title">COMPONENTS</div></div>
        <div class="mk-group"><div class="mk-group-tools">
          <button class={`mk-tool ${jointPick.value ? 'on' : ''}`} data-tool="Joint" disabled={asm.components.length < 2} onClick={() => { jointPick.value = jointPick.value ? null : { step: 'a' }; status.value = jointPick.value ? 'Pick where the moving component joins (a hole, a shaft end, a face)' : ''; }}><span class="mk-ico">⚭</span><span class="mk-lbl">Joint</span></button>
        </div><div class="mk-group-title">ASSEMBLE</div></div>
        <div class="mk-group"><div class="mk-group-tools">
          <button class="mk-tool" data-tool="STEP" onClick={() => exportAssembly('step')}><span class="mk-ico">⇪</span><span class="mk-lbl">STEP</span></button>
          <button class="mk-tool" data-tool="URDF" onClick={() => exportAssembly('urdf')} title="Robot description with meshes (ROS, simulators)"><span class="mk-ico">⇪</span><span class="mk-lbl">URDF</span></button>
          <button class="mk-tool" data-tool="Parts list" onClick={() => exportAssembly('bom')} title="Bill of materials (CSV)"><span class="mk-ico">☰</span><span class="mk-lbl">Parts list</span></button>
          <button class="mk-tool" data-tool="To exhibit" onClick={assemblyToExhibit} title="A 3D model (GLB) in Media with its motion, for 3D model layers on screens"><span class="mk-ico">⬢</span><span class="mk-lbl">To exhibit</span></button>
        </div><div class="mk-group-title">EXPORT</div></div>
        <div class="grow" />
        <div class="mk-group"><div class="mk-group-tools"><button class="mk-tool" onClick={() => view?.fit()}><span class="mk-ico">⤢</span><span class="mk-lbl">Fit</span></button></div><div class="mk-group-title">VIEW</div></div>
      </div></div>
      <div class="mk-main">
        <div class="mk-asm-list">
          <div class="mk-bsec">Components</div>
          {asm.components.map((c) => (
            <div key={c.id} class={`mk-bitem ${s?.id === c.id ? 'on' : ''}`} onClick={() => (asmSel.value = { kind: 'comp', id: c.id })}>
              <span class="grow">{c.grounded ? '⚓' : '⬢'} {c.name}</span>
              <button class="icon ghost tiny" title={c.hidden ? 'Show' : 'Hide'} onClick={(e) => { e.stopPropagation(); change<MechAssembly>((d) => { const x = d.components.find((y) => y.id === c.id); if (x) x.hidden = !x.hidden || undefined; }); }}>{c.hidden ? '◌' : '👁'}</button>
            </div>
          ))}
          <div class="mk-bsec">Joints</div>
          {asm.joints.map((j) => (
            <div key={j.id} class={`mk-bitem ${s?.id === j.id ? 'on' : ''}`} onClick={() => (asmSel.value = { kind: 'joint', id: j.id })}>
              <span class="grow">⚭ {j.name}</span><span class={`small ${solvedState.value?.open.includes(j.id) ? 'mk-bad' : 'muted'}`} title={loops.has(j.id) ? 'Closes a loop' : j.solved ? 'Solved by its loop' : j.link ? 'Follows another joint' : ''}>{j.kind}{j.link ? ' ⟲' : ''}{j.solved ? ' ≈' : ''}{loops.has(j.id) ? ' ↺' : ''}</span>
            </div>
          ))}
          {!asm.joints.length && <p class="small muted">Insert parts, then Joint: pick where the moving part joins, then where it joins to.</p>}
          {selComp && <CompPanel c={selComp} />}
          {selJoint && <JointPanel j={selJoint} />}
          {selJoint && <p class="small muted">{name(selJoint.child)} → {name(selJoint.parent)}</p>}
        </div>
        <div class="mk-centre">
          <div class="mk-view" ref={ref} />
          <div class="mk-status">{status.value}</div>
        </div>
      </div>
    </div>
  );
}

export { promptBox };
