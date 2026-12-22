// The 3D view of the Diorama workspace. Kits: lay floor tiles (click or drag), put walls on cell
// edges (click; click again to turn the wall round), place props, erase, select; one level at a
// time. Scenes: sculpt and paint the ground with a brush, place and scatter props, select props
// and lights and move them with the gizmo. Right drag orbits, middle drag (or Shift + right
// drag) pans, the wheel zooms; with the Select tool the left button orbits as well. Alt with a
// placing tool removes instead.
import { useEffect, useRef } from 'preact/hooks';
import { effect } from '@preact/signals';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { Diorama } from '../../shared/model';
import { doc } from '../state';
import { addPieces, brush, change, chosen, current, ghostTurn, gizmo, kitTool, level, look, patchPiece, redraw, removePieces, sceneTool, selLight, selected, show } from './model';
import { collectionOf, materials, partDef, partGeometry } from './catalog';
import { cellMatrix, floorAt, inGrid, kindOf, kitDims, outward, propsAt, tileTurn, wallAt, wallMatrix } from './kit';
import { buildDiorama, propPosition, sceneDims, type Built } from './build3d';
import { GroundMesh, caseSize, dab, heightAt, type Terrain } from './terrain';

const ACCENT = 0x58a6ff;

export type ViewCmd = 'frame' | 'front' | 'top' | 'iso' | 'left';
export const viewCommand = { current: null as null | ((c: ViewCmd) => void) };

type EdgeHit = { edge: 'h' | 'v'; x: number; z: number };

class DioView {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  ui = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  gizmo: TransformControls;
  rig = new THREE.Group();
  sun = new THREE.DirectionalLight(0xffffff, 2.4);
  content: Built | null = null;
  ground: GroundMesh | null = null;
  ghost = new THREE.Group();
  cursor: THREE.LineLoop;
  levelGrid = new THREE.Group();
  figure: THREE.Mesh | null = null;
  boxes = new THREE.Group();
  private json = '';
  private framedFor = '';
  private raf = 0;
  private dispose: (() => void)[] = [];
  private stroke: { key: string; last: string; moved: boolean; terrain?: Terrain; target?: number; lastPt?: THREE.Vector3 } | null = null;
  private down: { x: number; y: number; button: number } | null = null;
  private ghostMat = new THREE.MeshStandardMaterial({ color: ACCENT, transparent: true, opacity: 0.45, depthWrite: false, emissive: 0x1f6feb, emissiveIntensity: 0.4 });
  private eraseMat = new THREE.MeshStandardMaterial({ color: 0xf85149, transparent: true, opacity: 0.55, depthWrite: false });
  private ray = new THREE.Raycaster();

  constructor(private el: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.autoClear = false;
    el.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color(0x1c2128);
    this.camera = new THREE.PerspectiveCamera(40, 1, 2, 60000);
    this.camera.position.set(260, 260, 420);
    this.scene.add(this.rig);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.6;
    this.rig.add(this.sun, this.sun.target);
    this.cursor = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true }));
    this.cursor.renderOrder = 5;
    this.cursor.visible = false;
    this.ui.add(this.ghost, this.cursor, this.levelGrid, this.boxes);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = false;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => this.draw());
    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.setSize(0.8);
    this.ui.add(this.gizmo.getHelper());
    this.gizmo.addEventListener('change', () => this.draw());
    this.gizmo.addEventListener('dragging-changed', (e: any) => {
      this.controls.enabled = !e.value;
      if (!e.value) this.endGizmo();
    });
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(el);
    this.dispose.push(() => ro.disconnect());
    const c = this.renderer.domElement;
    const pd = (e: PointerEvent) => this.onDown(e);
    const pm = (e: PointerEvent) => this.onMove(e);
    const pu = (e: PointerEvent) => this.onUp(e);
    const pl = () => { this.ghost.clear(); this.cursor.visible = false; this.draw(); };
    c.addEventListener('pointerdown', pd);
    c.addEventListener('pointermove', pm);
    window.addEventListener('pointerup', pu);
    c.addEventListener('pointerleave', pl);
    this.dispose.push(() => {
      c.removeEventListener('pointerdown', pd);
      c.removeEventListener('pointermove', pm);
      window.removeEventListener('pointerup', pu);
      c.removeEventListener('pointerleave', pl);
    });
    this.dispose.push(
      effect(() => {
        void [doc.value, level.value, show.value, look.value, selected.value, selLight.value, gizmo.value, redraw.value, kitTool.value, sceneTool.value];
        this.sync();
      }),
    );
    viewCommand.current = (cmd) => this.command(cmd);
    (globalThis as any).__dio = { view: this, screen: (x: number, y: number, z: number) => this.screenOf(new THREE.Vector3(x, y, z)), cell: (x: number, z: number, lv?: number) => this.cellPoint(x, z, lv), edge: (e: 'h' | 'v', x: number, z: number, lv?: number) => this.edgePoint(e, x, z, lv), current };
    this.resize();
  }

  destroy() {
    for (const d of this.dispose) d();
    cancelAnimationFrame(this.raf);
    this.gizmo.detach();
    this.gizmo.dispose();
    this.controls.dispose();
    this.content?.dispose();
    this.ground?.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    viewCommand.current = null;
    delete (globalThis as any).__dio;
  }

  resize() {
    const w = Math.max(1, this.el.clientWidth), h = Math.max(1, this.el.clientHeight);
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.draw();
  }

  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      this.renderer.clearDepth();
      this.renderer.render(this.ui, this.camera);
    });
  }

  // ------------------------------------------------------------ content

  private d(): Diorama | null {
    return current();
  }

  /** Where the kit's grid corner is (the kit is centred). */
  private offset(d: Diorama): THREE.Vector3 {
    const k = kitDims(d);
    return new THREE.Vector3((-d.grid[0] * k.cell) / 2, 0, (-d.grid[1] * k.cell) / 2);
  }

  sync() {
    const d = this.d();
    const tool = d?.kind === 'kit' ? kitTool.value : sceneTool.value;
    // Left drag orbits only with Select; the other tools use it to work.
    this.controls.mouseButtons = { LEFT: tool === 'select' ? THREE.MOUSE.ROTATE : (null as any), MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    if (!d) {
      if (this.content) this.scene.remove(this.content.root);
      this.content = null;
      this.json = '';
      this.draw();
      return;
    }
    const key = JSON.stringify([d, level.value, show.value.upper, show.value.glass, show.value.keys, redraw.value]);
    if (key !== this.json) {
      this.json = key;
      this.rebuild(d);
    }
    this.decorate(d);
    if (this.framedFor !== d.id) {
      this.framedFor = d.id;
      this.command('iso');
    }
    this.draw();
  }

  private rebuild(d: Diorama) {
    if (this.content) {
      this.scene.remove(this.content.root);
      this.content.dispose();
    }
    const assets = doc.value?.assets ?? {};
    let ground: GroundMesh | undefined;
    if (d.kind === 'scene' && d.terrain) {
      const [w, depth] = caseSize(d);
      const g = this.ground;
      if (g && g.terrain.cols === d.terrain.cols && g.terrain.rows === d.terrain.rows && g.w === w && g.depth === depth) {
        g.update(structuredClone(d.terrain));
        ground = g;
      } else {
        g?.dispose();
        ground = new GroundMesh(structuredClone(d.terrain), w, depth);
      }
      this.ground = ground;
    }
    this.content = buildDiorama(d, {
      assets,
      onLoad: () => this.draw(),
      topLevel: d.kind === 'kit' && !show.value.upper ? level.value : undefined,
      skip: (p) => p.kind === 'key' && !show.value.keys,
      handles: true,
      glass: show.value.glass,
      ground,
    });
    this.scene.add(this.content.root);
    this.fitShadows(d);
  }

  /** Lights, level grid, scale figure, selection boxes and gizmo for the current state. */
  private decorate(d: Diorama) {
    // Lights: the look for kits; for scenes their own lights plus a little sky.
    const L = look.value;
    this.rig.children.filter((c) => c !== this.sun && c !== this.sun.target).forEach((c) => this.rig.remove(c));
    const sky = { studio: [0xffffff, 0x50555c, 1.25], warm: [0xffe2c4, 0x4a3b30, 0.9], cool: [0xdde9ff, 0x3b4450, 1.1], evening: [0x5a6b9a, 0x1a1c24, 0.55] }[L] as [number, number, number];
    const own = d.kind === 'scene' && (d.lights ?? []).length > 0;
    this.rig.add(new THREE.HemisphereLight(sky[0], sky[1], own ? 0.45 : sky[2]));
    this.sun.visible = !own;
    this.sun.color.set({ studio: 0xffffff, warm: 0xffc58a, cool: 0xeaf2ff, evening: 0xff9a5a }[L]);
    this.sun.intensity = { studio: 2.4, warm: 2.6, cool: 2.2, evening: 1.6 }[L];
    // The level grid.
    this.levelGrid.clear();
    if (d.kind === 'kit' && show.value.grid) {
      const k = kitDims(d);
      const [W, Lr] = d.grid;
      const y = level.value * k.pitch + k.slab + 0.4;
      const pts: number[] = [];
      for (let x = 0; x <= W; x++) pts.push(x * k.cell, y, 0, x * k.cell, y, Lr * k.cell);
      for (let z = 0; z <= Lr; z++) pts.push(0, y, z * k.cell, W * k.cell, y, z * k.cell);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x58a6ff, transparent: true, opacity: 0.55, depthTest: false }));
      lines.renderOrder = 3;
      lines.position.copy(this.offset(d));
      this.levelGrid.add(lines);
    }
    // A figure for scale beside a kit.
    if (this.figure) {
      this.scene.remove(this.figure);
      this.figure = null;
    }
    if (d.kind === 'kit' && show.value.figure) {
      const k = kitDims(d);
      const m = new THREE.Mesh(partGeometry('prop.figure', k, false), materials(collectionOf(d.collection).colors));
      const o = this.offset(d);
      m.position.set(o.x - (d.base === 'frame' ? k.frame : 0) - k.cell * 0.45, 0, -o.z - k.cell * 0.4);
      m.castShadow = true;
      m.name = 'Scale figure';
      this.figure = m;
      this.scene.add(m);
    }
    // Selection boxes and the gizmo.
    this.boxes.clear();
    const sel = new Set(selected.value);
    let one: THREE.Object3D | null = null;
    for (const o of this.content?.pickables ?? []) {
      const pid = o.userData.piece as string | undefined, lid = o.userData.light as string | undefined;
      if ((pid && sel.has(pid)) || (lid && lid === selLight.value)) {
        o.updateWorldMatrix(true, true);
        const box = new THREE.Box3().setFromObject(o);
        if (!box.isEmpty()) this.boxes.add(new THREE.Box3Helper(box, 0xf0883e));
        if (sel.size + (selLight.value ? 1 : 0) === 1) one = o;
      }
    }
    const canGizmo = d.kind === 'scene' && sceneTool.value === 'select' && one;
    if (canGizmo && one) {
      if (this.gizmo.object !== one) this.gizmo.attach(one);
      this.gizmo.setMode(one.userData.light ? 'translate' : gizmo.value);
      this.gizmo.showY = true;
    } else if (this.gizmo.object) this.gizmo.detach();
  }

  private fitShadows(d: Diorama) {
    this.content!.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.content!.root);
    if (box.isEmpty()) return;
    const s = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(s.radius, 50);
    this.sun.position.copy(s.center).add(new THREE.Vector3(r * 0.8, r * 1.6, r * 1.1));
    this.sun.target.position.copy(s.center);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -r * 1.3;
    cam.right = cam.top = r * 1.3;
    cam.near = 1;
    cam.far = r * 6;
    cam.updateProjectionMatrix();
    this.controls.maxDistance = r * 12;
    void d;
  }

  command(cmd: ViewCmd) {
    const d = this.d();
    if (!d || !this.content) return;
    this.content.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.content.root);
    if (box.isEmpty()) box.set(new THREE.Vector3(-100, 0, -100), new THREE.Vector3(100, 100, 100));
    const s = box.getBoundingSphere(new THREE.Sphere());
    const dist = s.radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 1.05;
    const dir = { frame: this.camera.position.clone().sub(this.controls.target).normalize(), iso: new THREE.Vector3(0.55, 0.62, 1).normalize(), front: new THREE.Vector3(0, 0.12, 1).normalize(), top: new THREE.Vector3(0, 1, 0.001).normalize(), left: new THREE.Vector3(-1, 0.15, 0).normalize() }[cmd];
    this.controls.target.copy(s.center);
    this.camera.position.copy(s.center).addScaledVector(dir, dist);
    this.camera.near = Math.max(0.5, s.radius / 200);
    this.camera.far = s.radius * 40;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.draw();
  }

  // ------------------------------------------------------------ pointing

  private pointer(e: { clientX: number; clientY: number }): THREE.Vector2 {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  screenOf(p: THREE.Vector3): [number, number] {
    const r = this.renderer.domElement.getBoundingClientRect();
    const v = p.clone().project(this.camera);
    return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height];
  }

  cellPoint(x: number, z: number, lv = level.value): [number, number, number] {
    const d = this.d()!;
    const k = kitDims(d), o = this.offset(d);
    return [o.x + (x + 0.5) * k.cell, lv * k.pitch + k.slab, o.z + (z + 0.5) * k.cell];
  }

  edgePoint(e: 'h' | 'v', x: number, z: number, lv = level.value): [number, number, number] {
    const d = this.d()!;
    const k = kitDims(d), o = this.offset(d);
    return e === 'h' ? [o.x + (x + 0.5) * k.cell, lv * k.pitch + k.slab, o.z + z * k.cell] : [o.x + x * k.cell, lv * k.pitch + k.slab, o.z + (z + 0.5) * k.cell];
  }

  /** The kit cell and nearest cell edge under the pointer, on the current level. */
  private kitHit(d: Diorama, e: PointerEvent): { cell: [number, number]; edge: EdgeHit; point: THREE.Vector3 } | null {
    const k = kitDims(d), o = this.offset(d);
    this.ray.setFromCamera(this.pointer(e), this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(level.value * k.pitch + k.slab));
    const p = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (!p) return null;
    const gx = (p.x - o.x) / k.cell, gz = (p.z - o.z) / k.cell;
    const cx = Math.floor(gx), cz = Math.floor(gz);
    const fx = gx - cx, fz = gz - cz;
    const near = [
      [fz, { edge: 'h', x: cx, z: cz }], [1 - fz, { edge: 'h', x: cx, z: cz + 1 }],
      [fx, { edge: 'v', x: cx, z: cz }], [1 - fx, { edge: 'v', x: cx + 1, z: cz }],
    ] as [number, EdgeHit][];
    near.sort((a, b) => a[0] - b[0]);
    return { cell: [cx, cz], edge: near[0][1], point: p };
  }

  /** The piece (or light) under the pointer. */
  private pickAt(e: { clientX: number; clientY: number }): { piece?: string; light?: string } | null {
    if (!this.content) return null;
    this.ray.setFromCamera(this.pointer(e), this.camera);
    const hits = this.ray.intersectObjects(this.content.pickables, true);
    for (const h of hits) {
      for (let o: THREE.Object3D | null = h.object; o; o = o.parent) {
        if (o.userData.piece) return { piece: o.userData.piece };
        if (o.userData.light) return { light: o.userData.light };
      }
    }
    return null;
  }

  /** Where the pointer meets the ground of a scene. */
  private groundHit(e: { clientX: number; clientY: number }): THREE.Vector3 | null {
    this.ray.setFromCamera(this.pointer(e), this.camera);
    if (this.ground) {
      const h = this.ray.intersectObject(this.ground.top, false)[0];
      if (h) return h.point;
    }
    const p = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    return p;
  }

  private onDown(e: PointerEvent) {
    this.down = { x: e.clientX, y: e.clientY, button: e.button };
    const d = this.d();
    if (!d || e.button !== 0 || (this.gizmo as any).dragging || (this.gizmo as any).axis) return;
    const key = `dio-stroke-${Date.now()}`;
    if (d.kind === 'kit') {
      const t = kitTool.value;
      if (t === 'select') return;
      this.stroke = { key, last: '', moved: false };
      this.applyKit(d, e, true);
    } else {
      const t = sceneTool.value;
      if (t === 'select' || t === 'place') return;
      const p = this.groundHit(e);
      if (!p) return;
      this.stroke = { key, last: '', moved: false, lastPt: p.clone() };
      if (t === 'sculpt' || t === 'paint') {
        this.stroke.terrain = structuredClone(d.terrain!);
        const [w, depth] = caseSize(d);
        this.stroke.target = heightAt(d.terrain, w, depth, p.x, p.z);
        this.sculpt(d, p, e.shiftKey);
      } else if (t === 'scatter') this.scatter(d, p);
    }
  }

  private onMove(e: PointerEvent) {
    const d = this.d();
    if (!d) return;
    if (this.stroke) this.stroke.moved = true;
    if (d.kind === 'kit') {
      this.kitGhost(d, e);
      if (this.stroke && (e.buttons & 1)) this.applyKit(d, e, false);
    } else {
      const p = this.groundHit(e);
      this.sceneGhost(d, e, p);
      if (this.stroke && p && (e.buttons & 1)) {
        const t = sceneTool.value;
        if (t === 'sculpt' || t === 'paint') {
          const last = this.stroke.lastPt!;
          const stepLen = Math.max(2, brush.value.radius * 0.25);
          const dist = last.distanceTo(p);
          for (let s = stepLen; s <= dist; s += stepLen) this.sculpt(d, last.clone().lerp(p, s / dist), e.shiftKey, false);
          if (dist >= stepLen) {
            this.stroke.lastPt = p.clone();
            this.ground?.update(this.stroke.terrain!);
            this.draw();
          }
        } else if (t === 'scatter' && this.stroke.lastPt!.distanceTo(p) > brush.value.spacing * 0.5) {
          this.stroke.lastPt = p.clone();
          this.scatter(d, p);
        }
      }
    }
  }

  private onUp(e: PointerEvent) {
    const d = this.d();
    const dn = this.down;
    this.down = null;
    const s = this.stroke;
    this.stroke = null;
    if (d && s?.terrain) {
      const t = s.terrain;
      change((x) => void (x.terrain = t), s.key);
    }
    if (!d || !dn || dn.button !== 0 || Math.hypot(e.clientX - dn.x, e.clientY - dn.y) > 4) return;
    if (e.target !== this.renderer.domElement) return;
    const tool = d.kind === 'kit' ? kitTool.value : sceneTool.value;
    if (tool === 'select') {
      if ((this.gizmo as any).dragging) return;
      const hit = this.pickAt(e);
      if (hit?.light) {
        selLight.value = hit.light;
        selected.value = [];
      } else if (hit?.piece) {
        selLight.value = '';
        selected.value = e.shiftKey ? (selected.value.includes(hit.piece) ? selected.value.filter((x) => x !== hit.piece) : [...selected.value, hit.piece]) : [hit.piece];
      } else if (!e.shiftKey) {
        selected.value = [];
        selLight.value = '';
      }
    } else if (d.kind === 'scene' && tool === 'place') {
      const p = this.groundHit(e);
      if (p) this.placeProp(p, e);
    }
  }

  // ------------------------------------------------------------ kit tools

  private kitGhost(d: Diorama, e: PointerEvent) {
    this.ghost.clear();
    const t = kitTool.value;
    if (t === 'select') return this.draw();
    const hit = this.kitHit(d, e);
    if (!hit) return this.draw();
    const k = kitDims(d), lv = level.value;
    const holder = new THREE.Group();
    holder.position.copy(this.offset(d));
    this.ghost.add(holder);
    const put = (part: string, m: THREE.Matrix4, mat = this.ghostMat) => {
      const mesh = new THREE.Mesh(partGeometry(part, k, true), mat);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(m);
      holder.add(mesh);
    };
    const [cx, cz] = hit.cell;
    if (t === 'floor' && inGrid(d, 'cell', cx, lv, cz)) {
      const part = e.altKey ? (floorAt(d, cx, lv, cz)?.part ?? chosen('floor')) : chosen('floor');
      const turn = partDef(part)?.directional ? (e.altKey ? floorAt(d, cx, lv, cz)?.rotation ?? 0 : ghostTurn.value) : tileTurn(cx, lv, cz);
      put(part, cellMatrix(k, cx, lv, cz, turn), e.altKey ? this.eraseMat : this.ghostMat);
    }
    else if (t === 'wall' && inGrid(d, hit.edge.edge, hit.edge.x, lv, hit.edge.z)) {
      const ex = wallAt(d, hit.edge.edge, hit.edge.x, lv, hit.edge.z);
      const part = e.altKey ? (ex?.part ?? chosen('wall')) : chosen('wall');
      const rot = ex ? (ex.part === part && !e.altKey ? ex.rotation + 180 : ex.rotation) : outward(d, hit.edge.edge, hit.edge.x, lv, hit.edge.z);
      put(part, wallMatrix(k, hit.edge.x, lv, hit.edge.z, rot), e.altKey ? this.eraseMat : this.ghostMat);
    } else if (t === 'prop' && inGrid(d, 'cell', cx, lv, cz)) {
      const part = chosen('prop');
      if (!part.startsWith('asset:')) put(part, cellMatrix(k, cx, lv, cz, ghostTurn.value, k.slab + 0.5), e.altKey ? this.eraseMat : this.ghostMat);
    } else if (t === 'erase') {
      const p = this.pickAt(e);
      if (p?.piece) {
        const pc = d.pieces.find((x) => x.id === p.piece);
        const placed = this.content?.placed.find((x) => x.piece?.id === p.piece);
        if (pc && placed && kindOf(pc.part) !== 'model') put(pc.part, placed.m, this.eraseMat);
      }
    }
    this.draw();
  }

  private applyKit(d: Diorama, e: PointerEvent, first: boolean) {
    const s = this.stroke!;
    const t = kitTool.value, lv = level.value;
    if (t === 'erase') {
      const p = this.pickAt(e);
      if (p?.piece) removePieces([p.piece], s.key);
      return;
    }
    const hit = this.kitHit(d, e);
    if (!hit) return;
    const [cx, cz] = hit.cell;
    const addr = t === 'wall' ? `${hit.edge.edge}${hit.edge.x},${hit.edge.z}` : `${cx},${cz}`;
    if (addr === s.last) return;
    s.last = addr;
    if (t === 'floor') {
      if (!inGrid(d, 'cell', cx, lv, cz)) return;
      const f = floorAt(d, cx, lv, cz);
      const part = chosen('floor');
      // Roofs, stairs, roads and tracks face the way R turned them; other tiles need no turn.
      const turn = partDef(part)?.directional ? ghostTurn.value : 0;
      if (e.altKey) {
        if (f) removePieces([f.id], s.key);
      } else if (!f) addPieces([{ part, x: cx, y: lv, z: cz, rotation: turn }], s.key);
      else if (f.part !== part || (partDef(part)?.directional && f.rotation !== turn)) patchPiece(f.id, { part, rotation: turn }, s.key);
    } else if (t === 'wall') {
      const { edge, x, z } = hit.edge;
      if (!inGrid(d, edge, x, lv, z)) return;
      const w = wallAt(d, edge, x, lv, z);
      const part = chosen('wall');
      if (e.altKey) {
        if (w) removePieces([w.id], s.key);
      } else if (!w) addPieces([{ part, x, y: lv, z, rotation: outward(d, edge, x, lv, z) }], s.key);
      else if (first && w.part === part) patchPiece(w.id, { rotation: (w.rotation + 180) % 360 }, s.key);
      else if (w.part !== part) patchPiece(w.id, { part }, s.key);
    } else if (t === 'prop') {
      if (!inGrid(d, 'cell', cx, lv, cz)) return;
      const here = propsAt(d, cx, lv, cz);
      if (e.altKey) {
        if (here.length) removePieces(here.map((p) => p.id), s.key);
      } else if (!here.length) {
        const [id] = addPieces([{ part: chosen('prop'), x: cx, y: lv, z: cz, rotation: ghostTurn.value }], s.key);
        selected.value = [id];
      } else if (first) selected.value = [here[0].id];
    }
  }

  // ------------------------------------------------------------ scene tools

  private sceneGhost(d: Diorama, e: PointerEvent, p: THREE.Vector3 | null) {
    this.ghost.clear();
    const t = sceneTool.value;
    this.cursor.visible = false;
    if (p && (t === 'sculpt' || t === 'paint' || t === 'scatter')) {
      const r = brush.value.radius, pts: number[] = [];
      const [w, depth] = caseSize(d);
      const terr = this.stroke?.terrain ?? d.terrain;
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
        pts.push(x, heightAt(terr, w, depth, x, z) + 1, z);
      }
      this.cursor.geometry.dispose();
      this.cursor.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      (this.cursor.material as THREE.LineBasicMaterial).color.set(t === 'paint' ? brush.value.color : e.shiftKey ? 0xf85149 : ACCENT);
      this.cursor.visible = true;
    }
    if (p && t === 'place') {
      const part = chosen('prop');
      if (!part.startsWith('asset:')) {
        const mesh = new THREE.Mesh(partGeometry(part, sceneDims(d), false), this.ghostMat);
        mesh.position.copy(p);
        mesh.rotation.y = THREE.MathUtils.degToRad(ghostTurn.value);
        this.ghost.add(mesh);
      }
    }
    this.draw();
  }

  private sculpt(d: Diorama, p: THREE.Vector3, invert: boolean, redrawNow = true) {
    const s = this.stroke!;
    const b = brush.value;
    const [w, depth, h] = caseSize(d);
    let mode = sceneTool.value === 'paint' ? 'paint' : b.mode === 'paint' ? 'raise' : b.mode;
    if (invert && mode === 'raise') mode = 'lower';
    else if (invert && mode === 'lower') mode = 'raise';
    dab(s.terrain!, w, depth, p.x, p.z, b.radius, b.strength, mode as any, { target: s.target, color: b.color, max: h * 0.85 });
    if (redrawNow) {
      this.ground?.update(s.terrain!);
      this.draw();
    }
  }

  private placeProp(p: THREE.Vector3, e: PointerEvent) {
    if (e.altKey) {
      const hit = this.pickAt(e);
      if (hit?.piece) removePieces([hit.piece]);
      return;
    }
    const b = brush.value;
    const part = chosen('prop');
    const vary = b.vary && !part.startsWith('asset:');
    const [id] = addPieces([{ part, x: round(p.x), y: 0, z: round(p.z), rotation: (ghostTurn.value + (vary ? Math.random() * 360 : 0)) % 360, scale: vary ? round(0.85 + Math.random() * 0.3, 100) : 1 }]);
    selected.value = [id];
  }

  private scatter(d: Diorama, p: THREE.Vector3) {
    const b = brush.value;
    const part = chosen('prop');
    const [w, depth] = caseSize(d);
    const add: { part: string; x: number; y: number; z: number; rotation: number; scale: number }[] = [];
    const near = (x: number, z: number) => [...d.pieces, ...add].some((q) => q.part === part && Math.hypot(q.x - x, q.z - z) < b.spacing);
    for (let tries = 0; tries < 6; tries++) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * b.radius;
      const x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
      if (Math.abs(x) > w / 2 - 5 || Math.abs(z) > depth / 2 - 5 || near(x, z)) continue;
      add.push({ part, x: round(x), y: 0, z: round(z), rotation: Math.round(Math.random() * 360), scale: round(0.8 + Math.random() * 0.4, 100) });
    }
    if (add.length) addPieces(add, this.stroke!.key);
  }

  private endGizmo() {
    const d = this.d();
    const o = this.gizmo.object;
    if (!d || !o) return;
    if (o.userData.light) {
      const id = o.userData.light as string;
      const pos: [number, number, number] = [round(o.position.x), round(o.position.y), round(o.position.z)];
      change((x) => {
        const l = (x.lights ?? []).find((y) => y.id === id);
        if (l) l.position = pos;
      });
      return;
    }
    const id = o.userData.piece as string;
    const pc = d.pieces.find((x) => x.id === id);
    if (!pc) return;
    const [w, depth] = caseSize(d);
    const ground = heightAt(d.terrain, w, depth, o.position.x, o.position.z);
    patchPiece(id, {
      x: round(o.position.x), z: round(o.position.z), y: round(Math.max(-50, o.position.y - ground)),
      rotation: round(((THREE.MathUtils.radToDeg(o.rotation.y) % 360) + 360) % 360),
      scale: round((pc.scale ?? 1) * o.scale.x, 1000),
    });
    void propPosition;
  }
}

const round = (v: number, f = 10) => Math.round(v * f) / f;

export function Viewport() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const v = new DioView(ref.current!);
    return () => v.destroy();
  }, []);
  return <div class="dio-view" ref={ref} onContextMenu={(e) => e.preventDefault()} />;
}

