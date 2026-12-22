// A diorama as three.js objects (millimetres, centred, Y up): the kit's parts where the layout
// puts them, or the scene's ground, backdrop, water, props and lights. Exhibit models load in
// the background and appear when ready.
import * as THREE from 'three';
import type { Asset, Diorama, DioramaPiece } from '../../shared/model';
import { assetUrl } from '../../shared/api';
import { loadModel } from '../../engine/models';
import { collectionOf, dims, materials, partGeometry, type Dims } from './catalog';
import { kindOf, kitDims, layout, type Placed } from './kit';
import { customKey, customModelKey, defineCustoms, modelTriangles, setCustomModel } from './custom';
import { GroundMesh, caseSize, heightAt } from './terrain';

export interface Built {
  root: THREE.Group;
  /** Picked by clicks: meshes with userData.piece (piece id) or userData.light. */
  pickables: THREE.Object3D[];
  /** Kits: the layout; scenes: none. */
  placed: Placed[];
  ground?: GroundMesh;
  /** Lights of a scene with their target objects. */
  lights: THREE.Light[];
  dispose(): void;
}

// ---------------------------------------------------------------- exhibit models

const modelCache = new Map<string, Promise<THREE.Object3D>>();

/** An exhibit model (cached) as a fresh copy; resolves to a placeholder box when it cannot load. */
export function modelCopy(a: Asset): Promise<THREE.Object3D> {
  const key = `${a.id}|${a.sha256 ?? a.path}`;
  let p = modelCache.get(key);
  if (!p) {
    p = loadModel(assetUrl(a), a.name).then((o) => {
      o.traverse((c) => {
        const m = c as THREE.Mesh;
        if (m.isMesh) m.castShadow = m.receiveShadow = true;
      });
      return o;
    });
    modelCache.set(key, p);
    p.catch(() => modelCache.delete(key));
  }
  return p.then((o) => o.clone(true));
}

/** A model scaled so it stands on y = 0, centred, one model unit = one real metre at the scale. */
function fitModel(o: THREE.Object3D, mmPerMetre: number, scale: number) {
  const box = new THREE.Box3().setFromObject(o);
  if (box.isEmpty()) return;
  const c = box.getCenter(new THREE.Vector3());
  const holder = new THREE.Group();
  o.position.sub(new THREE.Vector3(c.x, box.min.y, c.z));
  holder.add(o);
  holder.scale.setScalar(mmPerMetre * scale);
  return holder;
}

const placeholder = (size: number) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshStandardMaterial({ color: 0xd29922, wireframe: true }));
  m.position.y = size / 2;
  return m;
};

// ---------------------------------------------------------------- kits

export interface KitOptions {
  /** Hide levels above this one (editing). */
  topLevel?: number;
  assets?: Record<string, Asset>;
  /** Called when exhibit models arrive (to redraw). */
  onLoad?: () => void;
  /** Leave out pieces (keys under the floor are hidden in the editor). */
  skip?: (p: Placed) => boolean;
}

export function buildKit(d: Diorama, o: KitOptions = {}): Built {
  const k = kitDims(d);
  const placed = layout(d);
  const root = new THREE.Group();
  root.name = d.name || 'Diorama';
  const inner = new THREE.Group();
  inner.position.set((-d.grid[0] * k.cell) / 2, 0, (-d.grid[1] * k.cell) / 2);
  root.add(inner);
  const colors = collectionOf(d.collection).colors;
  const pickables: THREE.Object3D[] = [];
  let alive = true;
  for (const p of placed) {
    if (o.topLevel !== undefined && p.level > o.topLevel) continue;
    if (o.skip?.(p)) continue;
    if (p.kind === 'model') {
      const a = o.assets?.[p.part.slice(6)];
      const holder = new THREE.Group();
      holder.matrixAutoUpdate = false;
      holder.matrix.copy(p.m);
      holder.userData = { piece: p.piece?.id, key: p.key };
      inner.add(holder);
      if (a) modelCopy(a).then((m) => {
        if (!alive) return;
        const f = fitModel(m, 1, 1);
        if (f) holder.add(f);
        o.onLoad?.();
      }).catch(() => holder.add(placeholder(k.cell * 0.4 / k.u)));
      else holder.add(placeholder(k.cell * 0.4 / k.u));
      pickables.push(holder);
      continue;
    }
    const g = partGeometry(p.part, k, true);
    const mesh = new THREE.Mesh(g, materials(colors, p.piece?.color));
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(p.m);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.name = p.key;
    mesh.userData = { piece: p.piece?.id, key: p.key, kind: p.kind };
    inner.add(mesh);
    if (p.piece) pickables.push(mesh);
  }
  return { root, pickables, placed, lights: [], dispose: () => { alive = false; } };
}

// ---------------------------------------------------------------- scenes

export interface SceneOptions {
  assets?: Record<string, Asset>;
  onLoad?: () => void;
  /** The editor shows lights as small handles. */
  handles?: boolean;
  /** Draw the glass and case outline. */
  glass?: boolean;
  /** Reuse a ground mesh (sculpting keeps one). */
  ground?: GroundMesh;
}

/** Real-size props in a scene: dims only carry the scale. */
export const sceneDims = (d: Diorama): Dims => dims({ cell: 50, scale: d.scale });

export function propPosition(d: Diorama, p: DioramaPiece): THREE.Vector3 {
  const [w, depth] = caseSize(d);
  return new THREE.Vector3(p.x, heightAt(d.terrain, w, depth, p.x, p.z) + p.y, p.z);
}

const texCache = new Map<string, THREE.Texture>();
function texture(a: Asset): THREE.Texture {
  let t = texCache.get(a.id);
  if (!t) {
    t = new THREE.TextureLoader().load(assetUrl(a));
    t.colorSpace = THREE.SRGBColorSpace;
    texCache.set(a.id, t);
  }
  return t;
}

export function buildScene(d: Diorama, o: SceneOptions = {}): Built {
  const [w, depth, h] = caseSize(d);
  const root = new THREE.Group();
  root.name = d.name || 'Diorama';
  const pickables: THREE.Object3D[] = [];
  const colors = collectionOf(d.collection).colors;
  const sd = sceneDims(d);
  let alive = true;
  // Ground.
  let ground = o.ground;
  if (d.terrain) {
    if (!ground) ground = new GroundMesh(d.terrain, w, depth);
    root.add(ground.group);
  } else {
    const base = new THREE.Mesh(new THREE.BoxGeometry(w, 12, depth), new THREE.MeshStandardMaterial({ color: '#7a6a52', roughness: 0.95 }));
    base.position.y = -6;
    base.receiveShadow = true;
    root.add(base);
  }
  // Backdrop.
  const bd = d.backdrop ?? { shape: 'curved', color: '#9cc3e6' };
  if (bd.shape !== 'none') {
    const img = bd.image ? o.assets?.[bd.image] : undefined;
    const mat = new THREE.MeshStandardMaterial({ color: img ? '#ffffff' : bd.color, roughness: 1, side: THREE.DoubleSide, map: img ? texture(img) : null });
    const geo = bd.shape === 'flat' ? flatBackdrop(w, h) : curvedBackdrop(w, depth, h);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(0, -12, bd.shape === 'flat' ? -depth / 2 : 0);
    mesh.receiveShadow = true;
    mesh.name = 'Backdrop';
    root.add(mesh);
  }
  // Water.
  if (d.water) {
    const wm = new THREE.Mesh(new THREE.BoxGeometry(w - 0.5, 0.6, depth - 0.5), new THREE.MeshStandardMaterial({ color: d.water.color, transparent: true, opacity: 0.62, roughness: 0.08, metalness: 0.1 }));
    wm.position.y = d.water.level - 0.3;
    wm.name = 'Water';
    root.add(wm);
  }
  // Glass and case edges.
  if (o.glass && d.glass !== false) {
    const box = new THREE.Box3(new THREE.Vector3(-w / 2, -12, -depth / 2), new THREE.Vector3(w / 2, h - 12, depth / 2));
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, depth)), new THREE.LineBasicMaterial({ color: 0x8b949e, transparent: true, opacity: 0.6 }));
    edges.position.copy(box.getCenter(new THREE.Vector3()));
    edges.name = 'Case';
    edges.userData.helper = true;
    root.add(edges);
  }
  // Props.
  for (const p of d.pieces) {
    const holder = new THREE.Group();
    holder.position.copy(propPosition(d, p));
    holder.rotation.y = THREE.MathUtils.degToRad(p.rotation);
    holder.userData = { piece: p.id };
    root.add(holder);
    pickables.push(holder);
    if (kindOf(p.part) === 'model') {
      const a = o.assets?.[p.part.slice(6)];
      if (a) modelCopy(a).then((m) => {
        if (!alive) return;
        const f = fitModel(m, sd.u, p.scale ?? 1);
        if (f) holder.add(f);
        o.onLoad?.();
      }).catch(() => holder.add(placeholder(sd.u)));
      else holder.add(placeholder(sd.u));
    } else {
      const mesh = new THREE.Mesh(partGeometry(p.part, sd, false), materials(colors, p.color));
      mesh.scale.setScalar(p.scale ?? 1);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.name = p.part;
      holder.add(mesh);
    }
  }
  // Lights.
  const lights: THREE.Light[] = [];
  for (const l of d.lights ?? []) {
    const color = new THREE.Color(l.color);
    let light: THREE.PointLight | THREE.SpotLight;
    if (l.kind === 'point') light = new THREE.PointLight(color, l.intensity * 2e5, 0, 2);
    else {
      const s = new THREE.SpotLight(color, l.intensity * 2e5, 0, l.kind === 'area' ? 1.0 : 0.45, 0.5, 2);
      s.target.position.set(...l.target);
      root.add(s.target);
      light = s;
    }
    light.position.set(...l.position);
    light.castShadow = true;
    light.shadow.mapSize.set(1024, 1024);
    light.shadow.camera.near = 10;
    light.shadow.camera.far = 10000;
    light.shadow.bias = -0.0005;
    light.userData = { light: l.id };
    light.name = `Light ${l.kind}`;
    root.add(light);
    lights.push(light);
    if (o.handles) {
      const hm = new THREE.Mesh(new THREE.SphereGeometry(Math.max(8, w * 0.01), 12, 8), new THREE.MeshBasicMaterial({ color }));
      hm.position.set(...l.position);
      hm.userData = { light: l.id, helper: true };
      root.add(hm);
      pickables.push(hm);
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...l.position), new THREE.Vector3(...l.target)]), new THREE.LineDashedMaterial({ color, dashSize: 10, gapSize: 8 }));
      line.computeLineDistances();
      line.userData.helper = true;
      root.add(line);
    }
  }
  return { root, pickables, placed: [], ground, lights, dispose: () => { alive = false; } };
}

function flatBackdrop(w: number, h: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h);
  g.translate(0, h / 2, 0);
  return g;
}

/** A cyclorama: the back wall curving round into the sides, with the picture running along it. */
function curvedBackdrop(w: number, depth: number, h: number): THREE.BufferGeometry {
  const r = Math.min(w, depth) * 0.3;
  const pts: [number, number][] = [];
  const hw = w / 2, hd = depth / 2;
  pts.push([-hw, hd * 0.2]);
  for (let i = 0; i <= 8; i++) {
    const a = Math.PI - (i / 8) * (Math.PI / 2);
    pts.push([-hw + r + Math.cos(a) * r, -hd + r - Math.sin(a) * r]);
  }
  for (let i = 0; i <= 8; i++) {
    const a = Math.PI / 2 - (i / 8) * (Math.PI / 2);
    pts.push([hw - r + Math.cos(a) * r, -hd + r - Math.sin(a) * r]);
  }
  pts.push([hw, hd * 0.2]);
  const len: number[] = [0];
  for (let i = 1; i < pts.length; i++) len.push(len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = len[len.length - 1];
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  pts.forEach(([x, z], i) => {
    pos.push(x, 0, z, x, h, z);
    uv.push(len[i] / total, 0, len[i] / total, 1);
    if (i) {
      const a = (i - 1) * 2, b = i * 2;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------- whole dioramas

export function buildDiorama(d: Diorama, o: KitOptions & SceneOptions = {}): Built {
  return d.kind === 'kit' ? buildKit(d, o) : buildScene(d, o);
}

/** Waits until a diorama's exhibit models are in (for exports), its own parts' models included. */
export async function modelsReady(d: Diorama, assets: Record<string, Asset>): Promise<void> {
  await Promise.all([
    loadCustoms(d, assets),
    ...d.pieces.filter((p) => p.part.startsWith('asset:')).map((p) => {
      const a = assets[p.part.slice(6)];
      return a ? modelCopy(a).catch(() => null) : null;
    }),
  ]);
}

/** Loads the models of a kit's own parts (made from exhibit models); true when any part changed. */
export async function loadCustoms(d: Diorama, assets: Record<string, Asset>): Promise<boolean> {
  let changed = false;
  await Promise.all((d.custom ?? []).map(async (cp) => {
    const a = assets[cp.asset];
    if (!a) return;
    const key = customKey(cp, a.sha256 ?? a.path);
    if (customModelKey(cp) === key) return;
    const o = await modelCopy(a).catch(() => null);
    if (setCustomModel(cp, key, o ? modelTriangles(o, cp.turn) : null)) changed = true;
  }));
  if (changed) defineCustoms(d);
  return changed;
}

/** Size of a diorama (mm): width, depth, height. */
export function extent(d: Diorama): [number, number, number] {
  if (d.kind === 'scene') return caseSize(d);
  const k = kitDims(d);
  return [d.grid[0] * k.cell, d.grid[1] * k.cell, d.grid[2] * k.pitch];
}

export { dims };
