// The 3D view of a part: bodies with their faces and edges to pick, sketches on their planes (their closed regions
// to pick for extrudes), the origin planes and construction planes, and the open sketch drawn over the view with
// its constraints and dimensions. Right drag turns the view, middle drag moves it, the wheel zooms.

import { useEffect, useRef } from 'preact/hooks';
import { effect } from '@preact/signals';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SkGeom, SkCons } from '../../shared/mech';
import type { PartResult } from '../../mech/kernel';
import { STD_FRAMES, toWorld, toLocal, type Frame, type V3 } from '../../mech/frames';
import { bsplineBeziers, piecePoints, ORIGIN } from '../../mech/sketch';
import { part, result, sel, hover, editSketch, hidden, viewRev, dialog, samePick, type Pick } from './state';
import { sketch, sketchFrame, skSel, skHover, skDraft, skSnap, skTool, skSolved, sketchPointer, dimLabel, dimEdit, sketchRegions } from './sketcher';

const ACCENT = '#58a6ff', HOVER = '#f0883e', SKETCH = '#e6edf3', CONSTR = '#8b949e', FIXED = '#3fb950';

/** Commands from the workspace to the view. */
export const viewCommand = { current: null as null | ((c: 'fit' | 'front' | 'back' | 'top' | 'bottom' | 'left' | 'right' | 'iso' | 'normal' | 'persp' | 'ortho') => void) };
/** What the pointer may pick (set by dialogs: only edges for a fillet, faces for a shell…). */
export const pickFilter = { current: null as null | ((p: Pick) => boolean) };

class MechView {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  ortho = new THREE.OrthographicCamera(-100, 100, 100, -100, -100000, 100000);
  persp = new THREE.PerspectiveCamera(35, 1, 0.1, 100000);
  camera: THREE.OrthographicCamera | THREE.PerspectiveCamera = this.ortho;
  controls: OrbitControls;
  bodies = new THREE.Group();
  sketches = new THREE.Group();
  planes = new THREE.Group();
  marks = new THREE.Group();
  overlay: HTMLCanvasElement;
  private raf = 0;
  private ray = new THREE.Raycaster();
  private down: { x: number; y: number; button: number } | null = null;
  /** Faces of each body by triangle (for picking). */
  private triFace: Int32Array[] = [];
  private bodyMeshes: THREE.Mesh[] = [];
  private profileMeshes: { mesh: THREE.Mesh; sketch: string; region: number }[] = [];
  private planeMeshes: { mesh: THREE.Mesh; pick: Pick }[] = [];
  private glyphs: { x: number; y: number; id: string }[] = [];
  private material = new THREE.MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.55, metalness: 0.15, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });

  constructor(private el: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(this.renderer.domElement);
    this.overlay = document.createElement('canvas');
    this.overlay.className = 'mk-overlay';
    el.appendChild(this.overlay);
    this.scene.background = new THREE.Color(0x1c2128);
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    for (const c of [this.ortho, this.persp]) { c.up.set(0, 0, 1); c.position.set(160, -220, 140); c.lookAt(0, 0, 0); }
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404850, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(120, -200, 300);
    this.scene.add(sun);
    const back = new THREE.DirectionalLight(0xffffff, 0.6);
    back.position.set(-200, 150, -100);
    this.scene.add(back);
    const grid = new THREE.GridHelper(400, 40, 0x484f58, 0x2d333b);
    grid.rotation.x = Math.PI / 2;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.6;
    this.scene.add(grid);
    const axes = new THREE.AxesHelper(30);
    this.scene.add(axes);
    this.scene.add(this.bodies, this.sketches, this.planes, this.marks);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.mouseButtons = { LEFT: null as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.zoomToCursor = true;
    this.controls.addEventListener('change', () => this.draw());
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(el);
    const c = this.renderer.domElement;
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', (e) => this.onUp(e));
    c.addEventListener('dblclick', (e) => this.onDbl(e));
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    this.disposers.push(() => ro.disconnect());
    this.resize();
  }
  private disposers: (() => void)[] = [];

  dispose() {
    cancelAnimationFrame(this.raf);
    for (const d of this.disposers) d();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.overlay.remove();
  }

  resize() {
    const w = Math.max(10, this.el.clientWidth), h = Math.max(10, this.el.clientHeight);
    this.renderer.setSize(w, h);
    const dpr = window.devicePixelRatio || 1;
    this.overlay.width = w * dpr;
    this.overlay.height = h * dpr;
    this.overlay.style.width = `${w}px`;
    this.overlay.style.height = `${h}px`;
    const a = w / h, half = (this.ortho.top - this.ortho.bottom) / 2;
    this.ortho.left = -half * a; this.ortho.right = half * a;
    this.ortho.updateProjectionMatrix();
    this.persp.aspect = a;
    this.persp.updateProjectionMatrix();
    this.draw();
  }

  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.renderer.render(this.scene, this.camera);
      this.drawOverlay();
    });
  }

  // ------------------------------------------------------------ content

  setResult(r: PartResult | null) {
    for (const o of [...this.bodies.children]) { this.bodies.remove(o); disposeObj(o); }
    this.triFace = [];
    this.bodyMeshes = [];
    const color = new THREE.Color(part.value?.color ?? part.value?.material.color ?? '#c9ced4');
    this.material.color = color;
    this.material.metalness = part.value?.material.metal ? 0.45 : 0.05;
    r?.bodies.forEach((b, bi) => {
      if (hidden.value.has(`body:${bi}`)) { this.triFace.push(new Int32Array(0)); this.bodyMeshes.push(new THREE.Mesh()); return; }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(b.vertices, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(b.normals, 3));
      g.setIndex(new THREE.BufferAttribute(b.triangles, 1));
      const mesh = new THREE.Mesh(g, this.material);
      mesh.userData.body = bi;
      this.bodies.add(mesh);
      this.bodyMeshes.push(mesh);
      const tf = new Int32Array(b.triangles.length / 3).fill(-1);
      for (const fg of b.faceGroups) for (let t = fg.start / 3; t < (fg.start + fg.count) / 3; t++) tf[t] = fg.face;
      this.triFace.push(tf);
      const eg = new THREE.BufferGeometry();
      eg.setAttribute('position', new THREE.BufferAttribute(b.lines, 3));
      const lines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x1b1f24 }));
      this.bodies.add(lines);
    });
    this.updateSketches();
    this.updateMarks();
  }

  /** Sketches (not the open one) as lines on their planes, with their regions to pick; planes. */
  updateSketches() {
    for (const o of [...this.sketches.children]) { this.sketches.remove(o); disposeObj(o); }
    for (const o of [...this.planes.children]) { this.planes.remove(o); disposeObj(o); }
    this.profileMeshes = [];
    this.planeMeshes = [];
    const r = result.value, p = part.value;
    const open = editSketch.value;
    const d = dialog.value;
    const showProfiles = !open && (!d || ['extrude', 'revolve', 'sweep'].includes(d.feature.type));
    for (const s of r?.sketches ?? []) {
      if (s.id === open) continue;
      const f = p?.features.find((x) => x.id === s.id);
      if (!f || f.type !== 'sketch') continue;
      // Sketches used by a feature hide, like in other modellers, unless shown on purpose.
      const used = p!.features.some((x) => ('sketch' in x && x.sketch === s.id) || (x.type === 'loft' && x.sketches.includes(s.id)) || (x.type === 'sweep' && x.path === s.id));
      const key = `sketch:${s.id}`;
      const show = hidden.value.has(key) ? false : !used || hidden.value.has(`show:${s.id}`) || (d && 'sketch' in d.feature && d.feature.sketch === s.id);
      if (!show) continue;
      this.sketches.add(sketchLines(s.solved.geom, s.frame));
      if (showProfiles) s.regions.forEach((reg, ri) => {
        const mesh = regionMesh(reg.outer, reg.holes, s.frame);
        if (!mesh) return;
        mesh.userData = { sketch: s.id, region: ri };
        this.sketches.add(mesh);
        this.profileMeshes.push({ mesh, sketch: s.id, region: ri });
      });
    }
    const size = Math.max(60, this.modelSize() * 0.6);
    for (const name of ['XY', 'XZ', 'YZ'] as const) {
      if (hidden.value.has(`plane:${name}`) && !(sel.value.some((q) => q.kind === 'plane' && q.name === name))) continue;
      const m = planeMesh(STD_FRAMES[name], size, name === 'XY' ? 0x58a6ff : name === 'XZ' ? 0x3fb950 : 0xf85149);
      this.planes.add(m);
      this.planeMeshes.push({ mesh: m, pick: { kind: 'plane', name } });
    }
    for (const cp of r?.planes ?? []) {
      if (hidden.value.has(`cplane:${cp.id}`)) continue;
      const m = planeMesh(cp.frame, size * 0.8, 0xd29922);
      this.planes.add(m);
      this.planeMeshes.push({ mesh: m, pick: { kind: 'cplane', id: cp.id } });
    }
    this.draw();
  }

  /** Highlights: selected and hovered faces, edges, profiles and planes. */
  updateMarks() {
    for (const o of [...this.marks.children]) { this.marks.remove(o); disposeObj(o); }
    const r = result.value;
    const marks: [Pick, string][] = [...sel.value.map((q) => [q, ACCENT] as [Pick, string]), ...(hover.value && !sel.value.some((q) => samePick(q, hover.value!)) ? [[hover.value, HOVER] as [Pick, string]] : [])];
    for (const [q, col] of marks) {
      if (q.kind === 'face' && r?.bodies[q.body]) {
        const b = r.bodies[q.body];
        const fg = b.faceGroups.find((g) => g.face === q.index);
        if (!fg) continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(b.vertices, 3));
        g.setIndex(new THREE.BufferAttribute(b.triangles.slice(fg.start, fg.start + fg.count), 1));
        this.marks.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.45, depthTest: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })));
      } else if (q.kind === 'edge' && r?.bodies[q.body]) {
        const b = r.bodies[q.body];
        const eg = b.edgeGroups.find((g) => g.edge === q.index);
        if (!eg) continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(b.lines.slice(eg.start * 3, (eg.start + eg.count) * 3), 3));
        const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: col, depthTest: false }));
        l.renderOrder = 10;
        this.marks.add(l);
      } else if (q.kind === 'profile') {
        const pm = this.profileMeshes.find((x) => x.sketch === q.sketch && x.region === q.region);
        if (pm) {
          const m = new THREE.Mesh(pm.mesh.geometry, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }));
          m.renderOrder = 5;
          this.marks.add(m);
        }
      } else if (q.kind === 'plane' || q.kind === 'cplane') {
        const pm = this.planeMeshes.find((x) => samePick(x.pick, q));
        if (pm) {
          const m = new THREE.Mesh(pm.mesh.geometry, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }));
          this.marks.add(m);
        }
      } else if (q.kind === 'body' && r?.bodies[q.body]) {
        const b = r.bodies[q.body];
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(b.vertices, 3));
        g.setIndex(new THREE.BufferAttribute(b.triangles, 1));
        this.marks.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.3, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })));
      }
    }
    this.draw();
  }

  modelSize() {
    const b = result.value?.bbox;
    return b ? Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2]) : 100;
  }

  // ------------------------------------------------------------ views

  command(c: 'fit' | 'front' | 'back' | 'top' | 'bottom' | 'left' | 'right' | 'iso' | 'normal' | 'persp' | 'ortho') {
    if (c === 'persp' || c === 'ortho') {
      const from = this.camera;
      this.camera = c === 'persp' ? this.persp : this.ortho;
      this.camera.position.copy(from.position);
      this.camera.quaternion.copy(from.quaternion);
      this.controls.object = this.camera;
      this.fit();
      return;
    }
    const b = result.value?.bbox;
    const centre = b ? new THREE.Vector3((b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2, (b[0][2] + b[1][2]) / 2) : new THREE.Vector3();
    const dirs: Record<string, [V3, V3]> = {
      front: [[0, -1, 0], [0, 0, 1]], back: [[0, 1, 0], [0, 0, 1]], top: [[0, 0, 1], [0, 1, 0]], bottom: [[0, 0, -1], [0, -1, 0]],
      left: [[-1, 0, 0], [0, 0, 1]], right: [[1, 0, 0], [0, 0, 1]], iso: [[1, -1.2, 0.9], [0, 0, 1]],
    };
    let dir: V3, up: V3;
    if (c === 'normal') {
      const f = sketchFrame();
      dir = f.n; up = f.y;
      centre.set(...f.o);
    } else if (c === 'fit') {
      const v = this.camera.position.clone().sub(this.controls.target).normalize();
      dir = [v.x, v.y, v.z]; up = [this.camera.up.x, this.camera.up.y, this.camera.up.z];
    } else [dir, up] = dirs[c];
    const d = new THREE.Vector3(...dir).normalize();
    const dist = Math.max(200, this.modelSize() * 3);
    this.controls.target.copy(centre);
    this.camera.up.set(...up);
    this.camera.position.copy(centre).add(d.multiplyScalar(dist));
    this.camera.lookAt(centre);
    this.fit(c === 'normal' ? 1.4 : 1.25);
  }

  fit(margin = 1.25) {
    const size = this.modelSize() * margin;
    const half = Math.max(30, size / 2);
    const a = this.el.clientWidth / Math.max(1, this.el.clientHeight);
    this.ortho.top = half; this.ortho.bottom = -half; this.ortho.left = -half * a; this.ortho.right = half * a;
    this.ortho.zoom = 1;
    this.ortho.updateProjectionMatrix();
    if (this.camera === this.persp) {
      const dist = half / Math.tan((this.persp.fov * Math.PI) / 360);
      const v = this.camera.position.clone().sub(this.controls.target).normalize();
      this.camera.position.copy(this.controls.target).add(v.multiplyScalar(dist * 1.1));
    }
    this.controls.update();
    this.draw();
  }

  // ------------------------------------------------------------ pointer

  private ndc(e: { clientX: number; clientY: number }) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  /** Screen position (CSS px in the view) of a world point. */
  screen(p: V3): [number, number] {
    const v = new THREE.Vector3(...p).project(this.camera);
    return [((v.x + 1) / 2) * this.el.clientWidth, ((1 - v.y) / 2) * this.el.clientHeight];
  }

  /** Where the pointer meets a plane, in its sketch coordinates; with the size of a pixel there. */
  onPlane(e: { clientX: number; clientY: number }, f: Frame): { at: [number, number]; px: number } | null {
    const hit = (x: number, y: number) => {
      this.ray.setFromCamera(this.ndc({ clientX: x, clientY: y }), this.camera);
      const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...f.n), new THREE.Vector3(...f.o));
      const out = new THREE.Vector3();
      return this.ray.ray.intersectPlane(pl, out) ? out : null;
    };
    const a = hit(e.clientX, e.clientY), b = hit(e.clientX + 1, e.clientY);
    if (!a) return null;
    const l = toLocal(f, [a.x, a.y, a.z]);
    return { at: [l[0], l[1]], px: b ? a.distanceTo(b) : 0.1 };
  }

  /** What is under the pointer outside sketches: an edge (near in pixels), a face, a profile or a plane. */
  pick(e: { clientX: number; clientY: number }): Pick | null {
    const r = result.value;
    const filter = pickFilter.current;
    const ok = (p: Pick) => !filter || filter(p);
    const ndc = this.ndc(e);
    this.ray.setFromCamera(ndc, this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    // The nearest face first (to know which edges are in front).
    const hits = this.ray.intersectObjects(this.bodyMeshes.filter((m) => m.geometry.attributes.position), false);
    const face = hits[0];
    const faceDist = face?.distance ?? Infinity;
    // Edges within 6 px, not hidden behind the face hit.
    let best: { pick: Pick; d: number } | null = null;
    if (r) r.bodies.forEach((b, bi) => {
      if (hidden.value.has(`body:${bi}`)) return;
      for (const g of b.edgeGroups) {
        const pk: Pick = { kind: 'edge', body: bi, index: g.edge };
        if (!ok(pk)) continue;
        for (let i = g.start; i < g.start + g.count; i += 2) {
          const p0: V3 = [b.lines[i * 3], b.lines[i * 3 + 1], b.lines[i * 3 + 2]], p1: V3 = [b.lines[i * 3 + 3], b.lines[i * 3 + 4], b.lines[i * 3 + 5]];
          const a = this.screen(p0), c = this.screen(p1);
          const d = segDist([sx, sy], a, c);
          if (d < 6 && (!best || d < best.d)) {
            const mid = new THREE.Vector3((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2);
            if (mid.distanceTo(this.camera.position) <= faceDist + this.modelSize() * 0.01 || this.camera === this.ortho) best = { pick: pk, d };
          }
        }
      }
    });
    if (best) {
      // An edge behind the face under the pointer does not count.
      const b = best as { pick: Pick; d: number };
      if (!face || this.edgeVisible(b.pick, face.point)) return b.pick;
    }
    if (face) {
      const bi = (face.object as THREE.Mesh).userData.body as number;
      const fi = this.triFace[bi]?.[face.faceIndex ?? -1] ?? -1;
      const pk: Pick = { kind: 'face', body: bi, index: fi };
      if (fi >= 0 && ok(pk)) return pk;
    }
    const prof = this.ray.intersectObjects(this.profileMeshes.map((x) => x.mesh), false)[0];
    if (prof) {
      const pk: Pick = { kind: 'profile', sketch: prof.object.userData.sketch, region: prof.object.userData.region };
      if (ok(pk)) return pk;
    }
    const pl = this.ray.intersectObjects(this.planeMeshes.map((x) => x.mesh), false)[0];
    if (pl) {
      const pk = this.planeMeshes.find((x) => x.mesh === pl.object)?.pick;
      if (pk && ok(pk)) return pk;
    }
    return null;
  }

  private edgeVisible(p: Pick, facePoint: THREE.Vector3) {
    if (p.kind !== 'edge') return true;
    const e = result.value?.bodies[p.body]?.edges[p.index];
    if (!e) return true;
    const toCam = this.camera.getWorldDirection(new THREE.Vector3()).negate();
    const depthEdge = new THREE.Vector3(...e.mid).dot(toCam), depthFace = facePoint.dot(toCam);
    return depthEdge >= depthFace - this.modelSize() * 0.02;
  }

  private onDown(e: PointerEvent) {
    this.down = { x: e.clientX, y: e.clientY, button: e.button };
    if (editSketch.value && e.button === 0) {
      const g = this.glyphAt(e);
      if (g) {
        skSel.value = e.shiftKey ? [...skSel.value, g] : [g];
        this.draw();
        return;
      }
      const q = this.onPlane(e, sketchFrame());
      if (q) sketchPointer('down', q.at, q.px * 7, { shift: e.shiftKey, button: e.button });
      this.draw();
    }
  }

  private onMove(e: PointerEvent) {
    if (editSketch.value) {
      const q = this.onPlane(e, sketchFrame());
      if (q) sketchPointer('move', q.at, q.px * 7, { shift: e.shiftKey });
      this.draw();
      return;
    }
    if (e.buttons) return;
    const p = this.pick(e);
    if (JSON.stringify(p) !== JSON.stringify(hover.value)) {
      hover.value = p;
      this.updateMarks();
    }
  }

  private onUp(e: PointerEvent) {
    const d = this.down;
    this.down = null;
    const moved = d ? Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4 : false;
    if (editSketch.value) {
      const q = this.onPlane(e, sketchFrame());
      if (q && e.button === 0) sketchPointer('up', q.at, q.px * 7, { shift: e.shiftKey });
      if (e.button === 2 && !moved && q) sketchPointer('down', q.at, q.px * 7, { button: 2 });
      this.draw();
      return;
    }
    if (!d || d.button !== 0 || moved) return;
    const p = this.pick(e);
    const add = e.shiftKey || e.ctrlKey || e.metaKey || !!dialog.value;
    if (!p) {
      if (!add) sel.value = [];
    } else if (sel.value.some((q) => samePick(q, p))) sel.value = sel.value.filter((q) => !samePick(q, p));
    else sel.value = add ? [...sel.value, p] : [p];
    this.updateMarks();
  }

  private onDbl(e: MouseEvent) {
    if (editSketch.value) {
      const q = this.onPlane(e, sketchFrame());
      if (q) sketchPointer('dbl', q.at, q.px * 7, {});
      this.draw();
    }
  }

  private glyphAt(e: { clientX: number; clientY: number }): string | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    for (const g of this.glyphs) if (Math.abs(g.x - x) < 8 && Math.abs(g.y - y) < 8) return g.id;
    return null;
  }

  // ------------------------------------------------------------ the open sketch, over the view

  drawOverlay() {
    const c = this.overlay, g = c.getContext('2d')!;
    const dpr = window.devicePixelRatio || 1;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, c.width, c.height);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.glyphs = [];
    const f = sketch.value;
    if (!f) return;
    const fr = sketchFrame(f);
    const S = (u: number, v: number) => this.screen(toWorld(fr, u, v));
    const pts = new Map(f.geom.filter((q) => q.type === 'point').map((q) => [q.id, q as Extract<SkGeom, { type: 'point' }>]));
    const P = (id: string): [number, number] => (id === ORIGIN ? [0, 0] : ((p) => (p ? [p.x, p.y] : [0, 0]))(pts.get(id)) as [number, number]);
    const selSet = new Set(skSel.value), hov = skHover.value;
    const fixedPts = new Set(f.cons.filter((x) => x.type === 'fix').flatMap((x) => x.refs));
    const full = skSolved.value?.dof === 0 && !skSolved.value.conflicting.length;
    // Regions, shaded.
    for (const reg of sketchRegions.value) {
      g.beginPath();
      for (const loop of [reg.outer, ...reg.holes]) loop.poly.forEach(([u, v], i) => { const [x, y] = S(u, v); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.fillStyle = 'rgba(88,166,255,0.08)';
      g.fill('evenodd');
    }
    // Axes of the sketch.
    g.save();
    g.setLineDash([6, 4]);
    g.strokeStyle = 'rgba(248,81,73,0.55)';
    line(g, S(-1e4, 0), S(1e4, 0));
    g.strokeStyle = 'rgba(63,185,80,0.55)';
    line(g, S(0, -1e4), S(0, 1e4));
    g.restore();
    const colour = (q: SkGeom) => (selSet.has(q.id) ? ACCENT : hov === q.id ? HOVER : q.construction ? CONSTR : full ? SKETCH : '#79c0ff');
    for (const q of f.geom) {
      if (q.type === 'point') continue;
      g.save();
      g.strokeStyle = colour(q);
      g.lineWidth = selSet.has(q.id) || hov === q.id ? 2.5 : 1.6;
      if (q.construction) g.setLineDash([6, 4]);
      g.beginPath();
      const path: [number, number][] = q.type === 'line' ? [P(q.a), P(q.b)]
        : q.type === 'circle' ? piecePoints({ k: 'circle', c: P(q.c), r: q.r }).concat([[P(q.c)[0] + q.r, P(q.c)[1]]])
        : q.type === 'arc' ? piecePoints({ k: 'arc', c: P(q.c), r: q.r, a0: Math.atan2(P(q.a)[1] - P(q.c)[1], P(q.a)[0] - P(q.c)[0]), a1: Math.atan2(P(q.b)[1] - P(q.c)[1], P(q.b)[0] - P(q.c)[0]), ccw: true, from: P(q.a), to: P(q.b) })
        : bsplineBeziers(q.poles.map(P)).flatMap((bz) => piecePoints({ k: 'bezier', p: bz }));
      path.forEach(([u, v], i) => { const [x, y] = S(u, v); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.stroke();
      if (q.type === 'spline') {
        g.setLineDash([2, 3]);
        g.strokeStyle = CONSTR;
        g.lineWidth = 1;
        g.beginPath();
        q.poles.forEach((id, i) => { const [x, y] = S(...P(id)); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
        g.stroke();
      }
      g.restore();
    }
    for (const q of f.geom) {
      if (q.type !== 'point') continue;
      const [x, y] = S(q.x, q.y);
      g.fillStyle = selSet.has(q.id) ? ACCENT : hov === q.id ? HOVER : fixedPts.has(q.id) ? FIXED : '#e6edf3';
      g.fillRect(x - 2.5, y - 2.5, 5, 5);
    }
    // Constraint glyphs (click one to select it).
    const glyph: Partial<Record<SkCons['type'], string>> = { horizontal: 'H', vertical: 'V', parallel: '∥', perpendicular: '⊥', tangent: 'T', equal: '=', coincident: '•', pointOn: '⊷', midpoint: 'M', symmetric: '⋈', concentric: '◎', fix: '⚓' };
    const placed = new Map<string, number>();
    g.font = '11px "JetBrains Mono", monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const k of f.cons) {
      const t = glyph[k.type];
      if (!t) continue;
      const anchor = (): [number, number] | null => {
        const q = f.geom.find((x) => x.id === k.refs[0]);
        if (!q) return k.refs[0] === ORIGIN ? [0, 0] : null;
        if (q.type === 'point') return [q.x, q.y];
        if (q.type === 'line') { const a = P(q.a), b = P(q.b); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
        if (q.type === 'circle' || q.type === 'arc') { const cc = P(q.c); return [cc[0] + q.r * 0.7, cc[1] - q.r * 0.7]; }
        return null;
      };
      const a = anchor();
      if (!a) continue;
      const [x0, y0] = S(a[0], a[1]);
      const key = `${Math.round(x0 / 10)},${Math.round(y0 / 10)}`;
      const n = placed.get(key) ?? 0;
      placed.set(key, n + 1);
      const x = x0 + 12 + n * 14, y = y0 - 12;
      g.fillStyle = selSet.has(k.id) ? ACCENT : 'rgba(22,27,34,0.85)';
      g.fillRect(x - 7, y - 7, 14, 14);
      g.fillStyle = selSet.has(k.id) ? '#0d1117' : '#d29922';
      g.fillText(t, x, y + 0.5);
      this.glyphs.push({ x, y, id: k.id });
    }
    // Dimensions: a leader to the value.
    const p = part.value!;
    const built = result.value?.sketches.find((s) => s.id === f.id);
    for (const k of f.cons) {
      if (k.value === undefined) continue;
      const lp = dimLabel(k, f.geom);
      if (!lp) continue;
      const anchor = dimLabel({ ...k, at: [0, 0] }, f.geom)!;
      const [ax, ay] = S(anchor[0], anchor[1]), [lx, ly] = S(lp[0], lp[1]);
      g.save();
      g.strokeStyle = selSet.has(k.id) ? ACCENT : '#8b949e';
      g.setLineDash([3, 3]);
      line(g, [ax, ay], [lx, ly]);
      g.restore();
      const plain = /^\s*-?[\d.]+\s*$/.test(k.value);
      const shown = k.type === 'angle' ? `${fmt(Number(plain ? k.value : built?.values[k.id] ?? 0))}°` : `${k.type === 'diameter' ? 'Ø' : k.type === 'radius' ? 'R' : ''}${plain ? fmt(Number(k.value) * (p.unit === 'mm' ? 1 : 1)) : `ƒ ${fmt(built?.values[k.id] ?? NaN)}`}`;
      const w = g.measureText(shown).width + 10;
      g.fillStyle = selSet.has(k.id) ? ACCENT : hov === k.id ? HOVER : 'rgba(13,17,23,0.9)';
      g.fillRect(lx - w / 2, ly - 9, w, 18);
      g.fillStyle = selSet.has(k.id) || hov === k.id ? '#0d1117' : '#e6edf3';
      g.fillText(shown, lx, ly + 0.5);
    }
    // The tool's rubber band and snap marks.
    const d = skDraft.value;
    if (d && d.at) {
      g.save();
      g.strokeStyle = ACCENT;
      g.setLineDash([4, 3]);
      const tool = skTool.value;
      const a = d.pts[0], b = d.at;
      g.beginPath();
      const poly = (ps: [number, number][], close = false) => { ps.forEach(([u, v], i) => { const [x, y] = S(u, v); if (i) g.lineTo(x, y); else g.moveTo(x, y); }); if (close) g.closePath(); };
      if (tool === 'select') poly([a, [b[0], a[1]], b, [a[0], b[1]]], true);
      else if (tool === 'line' || tool === 'spline') poly([...d.pts, b]);
      else if (tool === 'rect') poly([a, [b[0], a[1]], b, [a[0], b[1]]], true);
      else if (tool === 'crect') poly([[2 * a[0] - b[0], 2 * a[1] - b[1]], [b[0], 2 * a[1] - b[1]], b, [2 * a[0] - b[0], b[1]]], true);
      else if (tool === 'circle' || tool === 'polygon') poly(piecePoints({ k: 'circle', c: a, r: Math.hypot(b[0] - a[0], b[1] - a[1]) }), true);
      else if ((tool === 'arc' || tool === 'slot') && d.pts.length === 1) poly([a, b]);
      else if (tool === 'arc' && d.pts.length === 2) poly([d.pts[0], b, d.pts[1]]);
      else if (tool === 'slot' && d.pts.length === 2) poly([d.pts[0], d.pts[1], b]);
      g.stroke();
      g.restore();
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (tool !== 'select' && len > 0) {
        const [x, y] = S(b[0], b[1]);
        g.fillStyle = 'rgba(13,17,23,0.85)';
        const txt = tool === 'circle' ? `Ø ${fmt(2 * len)}` : fmt(len);
        g.fillRect(x + 10, y + 8, g.measureText(txt).width + 8, 16);
        g.fillStyle = '#e6edf3';
        g.textAlign = 'left';
        g.fillText(txt, x + 14, y + 16);
      }
    }
    const sn = skSnap.value;
    if (sn) {
      const [x, y] = S(sn.at[0], sn.at[1]);
      g.strokeStyle = HOVER;
      g.lineWidth = 1.5;
      g.strokeRect(x - 5, y - 5, 10, 10);
    }
  }
}

function fmt(v: number) {
  return Number.isFinite(v) ? String(+v.toFixed(2)) : '?';
}

function line(g: CanvasRenderingContext2D, a: [number, number], b: [number, number]) {
  g.beginPath();
  g.moveTo(a[0], a[1]);
  g.lineTo(b[0], b[1]);
  g.stroke();
}

function segDist(p: [number, number], a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
}

function disposeObj(o: THREE.Object3D) {
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    m.geometry?.dispose?.();
  });
}

/** A sketch's curves as 3D lines on its plane. */
function sketchLines(geom: SkGeom[], f: Frame): THREE.LineSegments {
  const pts = new Map(geom.filter((q) => q.type === 'point').map((q) => [q.id, q as Extract<SkGeom, { type: 'point' }>]));
  const P = (id: string): [number, number] => ((p) => (p ? [p.x, p.y] : [0, 0]))(pts.get(id)) as [number, number];
  const pos: number[] = [];
  const poly = (ps: [number, number][]) => {
    for (let i = 0; i + 1 < ps.length; i++) pos.push(...toWorld(f, ...ps[i]), ...toWorld(f, ...ps[i + 1]));
  };
  for (const q of geom) {
    if (q.construction) continue;
    if (q.type === 'line') poly([P(q.a), P(q.b)]);
    else if (q.type === 'circle') { const c = P(q.c); const ps = piecePoints({ k: 'circle', c, r: q.r }); poly([...ps, ps[0]]); }
    else if (q.type === 'arc') { const c = P(q.c), a = P(q.a), b = P(q.b); poly(piecePoints({ k: 'arc', c, r: q.r, a0: Math.atan2(a[1] - c[1], a[0] - c[0]), a1: Math.atan2(b[1] - c[1], b[0] - c[0]), ccw: true, from: a, to: b })); }
    else if (q.type === 'spline') poly(bsplineBeziers(q.poles.map(P)).flatMap((bz) => piecePoints({ k: 'bezier', p: bz })));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x79c0ff }));
  l.renderOrder = 2;
  return l;
}

/** A sketch region as a flat mesh on its plane (for picking profiles). */
function regionMesh(outer: [number, number][], holes: [number, number][][], f: Frame): THREE.Mesh | null {
  if (outer.length < 3) return null;
  const shape = new THREE.Shape(outer.map(([x, y]) => new THREE.Vector2(x, y)));
  for (const h of holes) shape.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
  const g = new THREE.ShapeGeometry(shape);
  const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(...f.x), new THREE.Vector3(...f.y), new THREE.Vector3(...f.n)).setPosition(...f.o);
  g.applyMatrix4(m);
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x58a6ff, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 }));
  mesh.renderOrder = 3;
  return mesh;
}

function planeMesh(f: Frame, size: number, color: number): THREE.Mesh {
  const g = new THREE.PlaneGeometry(size, size);
  const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(...f.x), new THREE.Vector3(...f.y), new THREE.Vector3(...f.n)).setPosition(...toWorld(f, size / 2, size / 2));
  g.applyMatrix4(m);
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }));
  const edge = new THREE.LineSegments(new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.6 }));
  mesh.add(edge);
  return mesh;
}

export function MechViewport() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const v = new MechView(ref.current!);
    viewCommand.current = (c) => v.command(c);
    const stops = [
      effect(() => { void result.value; void hidden.value; v.setResult(result.value); }),
      effect(() => { void sel.value; void hover.value; v.updateMarks(); }),
      effect(() => { void editSketch.value; void dialog.value; void viewRev.value; v.updateSketches(); v.draw(); }),
      effect(() => { void skSel.value; void skHover.value; void skDraft.value; void skSnap.value; void dimEdit.value; void skSolved.value; v.draw(); }),
    ];
    let first = true;
    const stopFit = effect(() => {
      const r = result.value;
      if (r && first && r.bbox) { first = false; v.command('iso'); }
    });
    (window as any).__mechView = v;
    return () => {
      stops.forEach((s) => s());
      stopFit();
      viewCommand.current = null;
      v.dispose();
    };
  }, []);
  return <div class="mk-view" ref={ref} />;
}

/** The view's screen position of a sketch point (for the dimension box). */
export function sketchToScreen(u: number, v: number): [number, number] | null {
  const view = (window as any).__mechView as MechView | undefined;
  if (!view) return null;
  return view.screen(toWorld(sketchFrame(), u, v));
}
