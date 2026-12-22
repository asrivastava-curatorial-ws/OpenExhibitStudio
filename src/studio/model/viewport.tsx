// The 3D view of the model editor: orbit (left drag), pan (right or middle drag), zoom (wheel),
// click to select (Shift adds), the move/rotate/scale gizmo, views from the front, side and top,
// and in edit mode the mesh's vertices or triangles to pick and move.
import { useEffect, useRef } from 'preact/hooks';
import { effect } from '@preact/signals';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import * as G5 from './g5';
import { proportional } from '../../model/editops';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { activeMesh, changed, checkpoint, editKind, editSel, gizmo, mode, rev, selected, selectedObjects, session, shading, snap } from './session';
import { meshesOf, oid, subset, verticesOfFaces, welded } from './ops';

const ACCENT = 0x58a6ff, PICK = 0xf0883e;

/** Commands the workspace sends to the view (frame, views). */
export const viewCommand = { current: null as null | ((c: 'frame' | 'all' | 'front' | 'right' | 'top' | 'ortho' | 'persp') => void) };

class View {
  renderer: THREE.WebGLRenderer;
  /** The model and its lights; the grid, selection, edit overlays and gizmo are drawn over it. */
  scene = new THREE.Scene();
  ui = new THREE.Scene();
  persp: THREE.PerspectiveCamera;
  ortho: THREE.OrthographicCamera;
  camera: THREE.Camera;
  controls: OrbitControls;
  gizmo: TransformControls;
  pivot = new THREE.Object3D();
  helpers = new THREE.Group();
  overlay = new THREE.Group();
  grid: THREE.GridHelper;
  root: THREE.Group | null = null;
  private raf = 0;
  private dispose: (() => void)[] = [];
  private dragStart: { pivot: THREE.Matrix4; objs: { o: THREE.Object3D; m: THREE.Matrix4 }[]; verts?: number[]; start?: Float32Array; weights?: number[] } | null = null;
  private down: { x: number; y: number } | null = null;
  private wireMat = new THREE.MeshBasicMaterial({ color: 0xc9d1d9, wireframe: true });
  private solidMat = new THREE.MeshStandardMaterial({ color: 0xb1bac4, roughness: 0.8, metalness: 0 });
  private xrayMat = new THREE.MeshStandardMaterial({ color: 0x9ecbff, roughness: 0.6, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide });

  constructor(private el: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.autoClear = false;
    el.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color(0x1c2128);
    this.persp = new THREE.PerspectiveCamera(45, 1, 0.01, 2000);
    this.persp.position.set(3, 2.4, 4);
    this.ortho = new THREE.OrthographicCamera(-2, 2, 2, -2, -1000, 1000);
    this.camera = this.persp;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x3a4048, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(4, 8, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    this.scene.add(sun);
    this.grid = new THREE.GridHelper(20, 40, 0x484f58, 0x30363d);
    this.ui.add(this.grid);
    const axes = new THREE.AxesHelper(0.6);
    axes.renderOrder = 1;
    this.ui.add(axes);
    this.ui.add(this.helpers, this.overlay, this.pivot);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('change', () => this.draw());
    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.setSize(0.9);
    this.ui.add(this.gizmo.getHelper());
    this.gizmo.addEventListener('change', () => this.draw());
    this.gizmo.addEventListener('dragging-changed', (e: any) => {
      this.controls.enabled = !e.value;
      if (e.value) this.beginDrag();
      else this.endDrag();
    });
    this.gizmo.addEventListener('objectChange', () => this.onGizmo());
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(el);
    this.dispose.push(() => ro.disconnect());
    const c = this.renderer.domElement;
    const pd = (e: PointerEvent) => (this.down = { x: e.clientX, y: e.clientY });
    const pu = (e: PointerEvent) => {
      const d = this.down;
      this.down = null;
      if (!d || e.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4 || (this.gizmo as any).dragging) return;
      this.pick(e);
    };
    c.addEventListener('pointerdown', pd);
    c.addEventListener('pointerup', pu);
    this.dispose.push(() => {
      c.removeEventListener('pointerdown', pd);
      c.removeEventListener('pointerup', pu);
    });
    // Sculpting: a drag that starts on the mesh is a stroke (the view does not turn), elsewhere it turns the view.
    const sd = (e: PointerEvent) => {
      if (mode.value !== 'sculpt' || e.button !== 0) return;
      const m = activeMesh();
      const hit = m ? this.ray(e).intersectObject(m, false)[0] : undefined;
      if (!m || !hit) return;
      this.controls.enabled = false;
      c.setPointerCapture(e.pointerId);
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      G5.strokeBegin(m, hit, this.worldPerPixel(hit.point) * G5.brushRadius.value, e.ctrlKey || e.metaKey, dir);
      this.down = null;
      this.draw();
    };
    const sm = (e: PointerEvent) => {
      if (!G5.sculpting()) return;
      const m = activeMesh();
      const rc = this.ray(e);
      G5.strokeMove(m ? rc.intersectObject(m, false)[0] ?? null : null, rc.ray);
      this.draw();
    };
    const su = () => {
      if (!G5.sculpting()) return;
      G5.strokeEnd();
      this.controls.enabled = true;
    };
    c.addEventListener('pointerdown', sd, true);
    c.addEventListener('pointermove', sm);
    c.addEventListener('pointerup', su);
    this.dispose.push(() => { c.removeEventListener('pointerdown', sd, true); c.removeEventListener('pointermove', sm); c.removeEventListener('pointerup', su); });
    // Redraw whenever the model, selection or view settings change.
    this.dispose.push(
      effect(() => {
        void [rev.value, selected.value, mode.value, editSel.value, gizmo.value, shading.value, snap.value, session.value];
        this.sync();
      }),
    );
    viewCommand.current = (cmd) => this.command(cmd);
    this.resize();
    this.command('all');
  }

  destroy() {
    for (const d of this.dispose) d();
    cancelAnimationFrame(this.raf);
    this.gizmo.detach();
    this.gizmo.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    viewCommand.current = null;
  }

  resize() {
    const w = Math.max(1, this.el.clientWidth), h = Math.max(1, this.el.clientHeight);
    this.renderer.setSize(w, h);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    const half = (this.ortho.top - this.ortho.bottom) / 2;
    this.ortho.left = -half * (w / h);
    this.ortho.right = half * (w / h);
    this.ortho.updateProjectionMatrix();
    this.draw();
  }

  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const sh = shading.value;
      this.scene.overrideMaterial = sh === 'wire' ? this.wireMat : sh === 'solid' ? this.solidMat : sh === 'xray' ? this.xrayMat : null;
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      this.renderer.render(this.ui, this.camera);
    });
  }

  /** Puts the current model, selection boxes, gizmo and edit overlays in the scene. */
  sync() {
    const s = session.value;
    if (this.root !== (s?.root ?? null)) {
      if (this.root) this.scene.remove(this.root);
      this.root = s?.root ?? null;
      if (this.root) this.scene.add(this.root);
    }
    this.helpers.clear();
    this.overlay.clear();
    const objs = selectedObjects();
    const editing = mode.value === 'edit' ? activeMesh() : null;
    if (!editing) for (const o of objs) {
      const b = new THREE.BoxHelper(o, ACCENT);
      (b.material as THREE.LineBasicMaterial).depthTest = false;
      b.renderOrder = 2;
      this.helpers.add(b);
    }
    this.gizmo.setMode(editing && gizmo.value !== 'translate' && editSel.value.items.length < 2 ? 'translate' : gizmo.value);
    this.gizmo.setTranslationSnap(snap.value ? 0.1 : null);
    this.gizmo.setRotationSnap(snap.value ? Math.PI / 12 : null);
    this.gizmo.setScaleSnap(snap.value ? 0.1 : null);
    if (editing) {
      this.drawEdit(editing);
      const verts = this.selectedVerts(editing);
      if (verts.length) {
        const c = new THREE.Vector3();
        const pos = editing.geometry.attributes.position as THREE.BufferAttribute;
        for (const v of verts) c.add(new THREE.Vector3().fromBufferAttribute(pos, v));
        c.divideScalar(verts.length);
        editing.updateMatrixWorld(true);
        this.pivot.position.copy(c.applyMatrix4(editing.matrixWorld));
        this.pivot.quaternion.identity();
        this.pivot.scale.set(1, 1, 1);
        if (!(this.gizmo as any).dragging) this.gizmo.attach(this.pivot);
      } else this.gizmo.detach();
    } else if (mode.value === 'sculpt') {
      this.gizmo.detach();
    } else if (objs.length && !(this.gizmo as any).dragging) {
      this.gizmo.attach(objs[objs.length - 1]);
    } else if (!objs.length) this.gizmo.detach();
    this.renderer.domElement.style.cursor = mode.value === 'sculpt' ? 'crosshair' : '';
    this.draw();
  }

  private drawEdit(m: THREE.Mesh) {
    m.updateMatrixWorld(true);
    const holder = new THREE.Group();
    holder.matrixAutoUpdate = false;
    holder.matrix.copy(m.matrixWorld);
    const wire = new THREE.LineSegments(new THREE.WireframeGeometry(m.geometry), new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55, depthTest: true }));
    holder.add(wire);
    const pts = new THREE.BufferGeometry();
    pts.setAttribute('position', m.geometry.attributes.position);
    if (editKind.value === 'vertex') holder.add(new THREE.Points(pts, new THREE.PointsMaterial({ color: 0x0d1117, size: 5, sizeAttenuation: false })));
    const sel = editSel.value;
    if (sel.items.length) {
      if (sel.kind === 'face' && m.geometry.index) {
        const g = subset(m.geometry, sel.items);
        const hl = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: PICK, transparent: true, opacity: 0.45, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, depthTest: false }));
        hl.renderOrder = 3;
        holder.add(hl);
      } else {
        const pos = m.geometry.attributes.position as THREE.BufferAttribute;
        const arr = new Float32Array(sel.items.length * 3);
        sel.items.forEach((v, i) => arr.set([pos.getX(v), pos.getY(v), pos.getZ(v)], i * 3));
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
        const p = new THREE.Points(g, new THREE.PointsMaterial({ color: PICK, size: 8, sizeAttenuation: false, depthTest: false }));
        p.renderOrder = 4;
        holder.add(p);
      }
    }
    this.overlay.add(holder);
  }

  /** Vertices moved by the gizmo in edit mode: the selection's, with their twins at the same spot. */
  private selectedVerts(m: THREE.Mesh): number[] {
    const sel = editSel.value;
    if (!sel.items.length || !m.geometry.index) return [];
    const base = sel.kind === 'face' ? verticesOfFaces(m.geometry, sel.items) : sel.items;
    const { of, groups } = welded(m.geometry);
    const set = new Set<number>();
    for (const v of base) for (const t of groups[of[v]]) set.add(t);
    return [...set];
  }

  private beginDrag() {
    checkpoint();
    this.pivot.updateMatrixWorld(true);
    const editing = mode.value === 'edit' ? activeMesh() : null;
    if (editing) {
      // The geometry changes during the drag: work on a copy (undo keeps the old one).
      editing.geometry = editing.geometry.clone();
      const chosen = this.selectedVerts(editing);
      const pos = editing.geometry.attributes.position as THREE.BufferAttribute;
      // Proportional editing: points round the chosen ones follow, less the further they are.
      const w = proportional(pos, chosen, G5.propRadius.value);
      const verts = [...w.keys()], weights = verts.map((v) => w.get(v)!);
      const start = new Float32Array(verts.length * 3);
      verts.forEach((v, i) => start.set([pos.getX(v), pos.getY(v), pos.getZ(v)], i * 3));
      this.dragStart = { pivot: this.pivot.matrixWorld.clone(), objs: [], verts, start, weights };
      return;
    }
    const objs = selectedObjects();
    const lead = objs[objs.length - 1];
    if (!lead) return;
    lead.updateMatrixWorld(true);
    this.dragStart = { pivot: lead.matrixWorld.clone(), objs: objs.map((o) => ({ o, m: o.matrixWorld.clone() })) };
  }

  private onGizmo() {
    const d = this.dragStart;
    if (!d) return;
    const editing = mode.value === 'edit' ? activeMesh() : null;
    if (editing && d.verts && d.start) {
      this.pivot.updateMatrixWorld(true);
      const T = new THREE.Matrix4().multiplyMatrices(this.pivot.matrixWorld, d.pivot.clone().invert());
      editing.updateMatrixWorld(true);
      const inv = editing.matrixWorld.clone().invert();
      const M = new THREE.Matrix4().multiplyMatrices(inv, new THREE.Matrix4().multiplyMatrices(T, editing.matrixWorld));
      const pos = editing.geometry.attributes.position as THREE.BufferAttribute;
      const p = new THREE.Vector3();
      const s0 = new THREE.Vector3();
      d.verts.forEach((v, i) => {
        s0.set(d.start![i * 3], d.start![i * 3 + 1], d.start![i * 3 + 2]);
        p.copy(s0).applyMatrix4(M);
        const w = d.weights?.[i] ?? 1;
        if (w < 1) p.lerpVectors(s0, p, w);
        pos.setXYZ(v, p.x, p.y, p.z);
      });
      pos.needsUpdate = true;
      editing.geometry.computeBoundingSphere();
      this.overlay.clear();
      this.drawEdit(editing);
      return;
    }
    // Several objects: the others follow the one with the gizmo.
    const lead = d.objs[d.objs.length - 1]?.o;
    if (!lead) return;
    lead.updateMatrixWorld(true);
    const T = new THREE.Matrix4().multiplyMatrices(lead.matrixWorld, d.pivot.clone().invert());
    for (const { o, m } of d.objs.slice(0, -1)) {
      const world = new THREE.Matrix4().multiplyMatrices(T, m);
      const local = o.parent ? new THREE.Matrix4().multiplyMatrices(o.parent.matrixWorld.clone().invert(), world) : world;
      local.decompose(o.position, o.quaternion, o.scale);
    }
    for (const h of this.helpers.children) (h as THREE.BoxHelper).update();
  }

  private endDrag() {
    const editing = mode.value === 'edit' ? activeMesh() : null;
    if (editing && editing.geometry.attributes.normal) editing.geometry.computeVertexNormals();
    this.dragStart = null;
    changed();
  }

  /** How much of the world a screen pixel covers at a point (for the brush size). */
  private worldPerPixel(at: THREE.Vector3): number {
    const h = this.renderer.domElement.clientHeight || 1;
    const cam = this.camera as THREE.PerspectiveCamera & THREE.OrthographicCamera;
    if ((cam as THREE.PerspectiveCamera).isPerspectiveCamera) {
      const d = at.distanceTo(cam.position);
      return (2 * d * Math.tan(((cam.fov * Math.PI) / 180) / 2)) / h;
    }
    return (cam.top - cam.bottom) / (cam.zoom || 1) / h;
  }

  private ray(e: PointerEvent): THREE.Raycaster {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    return rc;
  }

  private pick(e: PointerEvent) {
    const s = session.value;
    if (!s) return;
    const rc = this.ray(e);
    const editing = mode.value === 'edit' ? activeMesh() : null;
    if (editing) {
      const hit = rc.intersectObject(editing, false)[0];
      const kind = editKind.value;
      if (!hit || hit.faceIndex === undefined || hit.faceIndex === null) {
        if (!e.shiftKey) editSel.value = { kind, items: [] };
        return;
      }
      let item = hit.faceIndex;
      if (kind === 'vertex') {
        // The corner of the triangle nearest to where it was hit.
        const g = editing.geometry;
        const local = editing.worldToLocal(hit.point.clone());
        const pos = g.attributes.position as THREE.BufferAttribute;
        let best = Infinity;
        for (let k = 0; k < 3; k++) {
          const v = g.index ? g.index.getX(hit.faceIndex * 3 + k) : hit.faceIndex * 3 + k;
          const dd = new THREE.Vector3().fromBufferAttribute(pos, v).distanceToSquared(local);
          if (dd < best) {
            best = dd;
            item = v;
          }
        }
      }
      const cur = editSel.value.kind === kind ? editSel.value.items : [];
      const has = cur.includes(item);
      editSel.value = { kind, items: e.shiftKey ? (has ? cur.filter((x) => x !== item) : [...cur, item]) : [item] };
      return;
    }
    const meshes = meshesOf(s.root).filter((m) => visibleInTree(m));
    const hit = rc.intersectObjects(meshes, false)[0];
    if (!hit) {
      if (!e.shiftKey) selected.value = [];
      return;
    }
    // Clicking a part of a model selects the part; Alt picks its top-most group instead.
    let o: THREE.Object3D = hit.object;
    if (e.altKey) while (o.parent && o.parent !== s.root) o = o.parent;
    const id = oid(o);
    selected.value = e.shiftKey ? (selected.value.includes(id) ? selected.value.filter((x) => x !== id) : [...selected.value, id]) : [id];
  }

  command(c: 'frame' | 'all' | 'front' | 'right' | 'top' | 'ortho' | 'persp') {
    const s = session.value;
    if (c === 'ortho' || c === 'persp') {
      this.useCamera(c === 'ortho' ? this.ortho : this.persp);
      return;
    }
    const target = c === 'frame' ? selectedObjects() : s ? [s.root] : [];
    const box = new THREE.Box3();
    for (const o of target) box.expandByObject(o);
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(2, 2, 2));
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(0.05, sphere.radius);
    const dir =
      c === 'front' ? new THREE.Vector3(0, 0, 1) : c === 'right' ? new THREE.Vector3(1, 0, 0) : c === 'top' ? new THREE.Vector3(0, 1, 0.0001) : this.camera.position.clone().sub(this.controls.target).normalize();
    if (c === 'front' || c === 'right' || c === 'top') this.useCamera(this.ortho);
    const dist = r / Math.sin((this.persp.fov * Math.PI) / 360) * 1.15;
    this.controls.target.copy(sphere.center);
    this.camera.position.copy(sphere.center).addScaledVector(dir.lengthSq() ? dir : new THREE.Vector3(1, 0.8, 1).normalize(), dist);
    const aspect = this.el.clientWidth / Math.max(1, this.el.clientHeight);
    this.ortho.top = r * 1.2;
    this.ortho.bottom = -r * 1.2;
    this.ortho.left = -r * 1.2 * aspect;
    this.ortho.right = r * 1.2 * aspect;
    this.ortho.updateProjectionMatrix();
    this.camera.lookAt(sphere.center);
    this.persp.near = Math.max(0.001, r / 1000);
    this.persp.far = Math.max(100, r * 100);
    this.persp.updateProjectionMatrix();
    this.controls.update();
    this.draw();
  }

  private useCamera(cam: THREE.Camera) {
    if (cam === this.camera) return;
    cam.position.copy(this.camera.position);
    cam.quaternion.copy(this.camera.quaternion);
    this.camera = cam;
    this.controls.object = cam;
    (this.gizmo as any).camera = cam;
    this.controls.update();
    this.draw();
  }
}

function visibleInTree(o: THREE.Object3D): boolean {
  for (let x: THREE.Object3D | null = o; x; x = x.parent) if (!x.visible) return false;
  return true;
}

export function Viewport() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const v = new View(ref.current!);
    return () => v.destroy();
  }, []);
  return <div class="md-view" ref={ref} />;
}

