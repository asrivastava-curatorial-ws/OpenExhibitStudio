// 3D view of an installation: surfaces, virtual projectors with their light cones, the viewer, and
// gizmos to place projectors, aim points and surfaces. Each surface shows where every projector
// lands (its colour) so coverage and overlaps are visible before anything is installed.

import { useEffect, useRef } from 'preact/hooks';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { Installation, Output, Projector, Surface, Vec3 } from '../shared/model';
import { surfaceGeometry, surfaceMatrix, projectorCamera, loadSurfaceMesh } from '../engine/surfaces';
import { assetUrl } from '../shared/api';
import { doc } from './state';
import { contentPattern } from '../engine/patterns';
import { TILE } from '../engine/board';

export type Gizmo = 'none' | 'position' | 'target' | 'surface';

interface Props {
  inst: Installation;
  selected: { kind: string; id: string } | null;
  gizmo: Gizmo;
  onSelect: (kind: 'output' | 'surface', id: string) => void;
  onProjector: (outputId: string, patch: Partial<Projector>) => void;
  onSurface: (id: string, position: Vec3) => void;
  /** Point picking (aiming a projector at a 3D object): clicks on surfaces give world points. */
  pick?: boolean;
  onPoint?: (p: Vec3) => void;
  /** Picked points to show (the last one highlighted). */
  marks?: Vec3[];
}

const MAX = 8;

const VERT = /* glsl */ `
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vUv;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FRAG = /* glsl */ `
uniform sampler2D tex;
uniform mat4 vp[${MAX}];
uniform vec3 pos[${MAX}];
uniform vec3 col[${MAX}];
uniform int count;
uniform float inside;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vUv;
void main() {
  vec3 base = texture2D(tex, vUv).rgb * 0.45 + 0.08;
  vec3 light = vec3(0.0);
  float n = 0.0;
  vec3 nrm = normalize(vNormal) * (inside > 0.5 ? -1.0 : 1.0);
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= count) break;
    vec4 c = vp[i] * vec4(vWorld, 1.0);
    if (c.w <= 0.0) continue;
    vec3 ndc = c.xyz / c.w;
    if (abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0) continue;
    if (dot(nrm, normalize(pos[i] - vWorld)) <= 0.0) continue;
    light += col[i];
    n += 1.0;
  }
  vec3 c = base + light * 0.32;
  if (n > 1.5) c += vec3(0.12); // overlaps (blend zones) look brighter
  gl_FragColor = vec4(c, 1.0);
}`;

// Imported surface meshes, loaded once per asset.
const meshCache = new Map<string, THREE.BufferGeometry | null>();
let meshLoaded: (() => void) | null = null;
function meshFor(assetId: string): THREE.BufferGeometry | null {
  if (meshCache.has(assetId)) return meshCache.get(assetId)!;
  meshCache.set(assetId, null);
  const a = doc.value?.assets[assetId];
  if (a) loadSurfaceMesh(assetUrl(a), a.name).then((g) => { meshCache.set(assetId, g); meshLoaded?.(); }).catch((e) => console.warn('mesh', e));
  return null;
}

function colorOf(i: number) {
  return new THREE.Color(TILE[i % TILE.length]);
}

/** Corners of a projector's image on the plane through its aim point. */
function frustumCorners(p: Projector, aspect: number): THREE.Vector3[] {
  const cam = projectorCamera(p, aspect);
  const pos = new THREE.Vector3(...p.position);
  const fwd = new THREE.Vector3(...p.target).sub(pos);
  const d = Math.max(0.05, fwd.length());
  fwd.normalize();
  return [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => {
    const dir = new THREE.Vector3(x, y, 0.5).unproject(cam).sub(pos).normalize();
    return pos.clone().add(dir.multiplyScalar(d / Math.max(1e-3, dir.dot(fwd))));
  });
}

export function Stage3D(p: Props) {
  const host = useRef<HTMLDivElement>(null);
  const ctx = useRef<any>(null);
  const props = useRef(p);
  props.current = p;

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    el.appendChild(renderer.domElement);
    renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#010409');
    const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 500);
    camera.position.set(7, 5, 9);
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.target.set(0, 1.2, 0);
    orbit.update();
    const gizmo = new TransformControls(camera, renderer.domElement);
    gizmo.setSize(0.8);
    const helper = gizmo.getHelper();
    scene.add(helper);
    const proxy = new THREE.Object3D();
    scene.add(proxy);
    const grid = new THREE.GridHelper(20, 20, 0x30363d, 0x161b22);
    scene.add(grid);
    scene.add(new THREE.AxesHelper(0.6));
    const content = new THREE.Group();
    scene.add(content);
    const tex = contentPattern('grid', 1024, 512);
    tex.colorSpace = THREE.SRGBColorSpace;
    const c = { renderer, scene, camera, orbit, gizmo, proxy, content, tex, dragging: false, pickables: [] as THREE.Object3D[], projectorLines: new Map<string, THREE.LineSegments>(), materials: [] as THREE.ShaderMaterial[], raf: 0, build: (() => {}) as () => void };
    ctx.current = c;

    gizmo.addEventListener('dragging-changed', (e: any) => {
      orbit.enabled = !e.value;
      c.dragging = e.value;
      if (!e.value) build();
    });
    gizmo.addEventListener('objectChange', () => {
      const s = props.current;
      const sel = s.selected;
      if (!sel) return;
      const v = proxy.position.toArray().map((x) => Math.round(x * 1000) / 1000) as Vec3;
      if (s.gizmo === 'surface' && sel.kind === 'surface') s.onSurface(sel.id, v);
      else if (sel.kind === 'output') {
        const o = s.inst.outputs.find((x) => x.id === sel.id);
        if (o?.source.type !== 'surface') return;
        const pj = { ...o.source.projector, [s.gizmo === 'target' ? 'target' : 'position']: v };
        s.onProjector(o.id, { [s.gizmo === 'target' ? 'target' : 'position']: v });
        updateLines(o, pj);
      }
    });

    // Click (not drag) picks a projector or surface.
    let down: [number, number] | null = null;
    renderer.domElement.addEventListener('pointerdown', (e) => (down = [e.clientX, e.clientY]));
    renderer.domElement.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || c.dragging) return;
      const r = renderer.domElement.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.params.Line = { threshold: 0.05 };
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      if (props.current.pick) {
        const hit = ray.intersectObjects(c.pickables.filter((o) => o.userData.kind === 'surface'), false)[0];
        if (hit) props.current.onPoint?.([hit.point.x, hit.point.y, hit.point.z].map((x) => Math.round(x * 10000) / 10000) as Vec3);
        return;
      }
      const hit = ray.intersectObjects(c.pickables, false)[0];
      if (hit) props.current.onSelect(hit.object.userData.kind, hit.object.userData.id);
    });

    const updateLines = (o: Output, pj: Projector) => {
      const lines = c.projectorLines.get(o.id);
      if (!lines) return;
      const corners = frustumCorners(pj, o.resolution[0] / o.resolution[1]);
      const pos = new THREE.Vector3(...pj.position);
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < 4; i++) pts.push(pos, corners[i], corners[i], corners[(i + 1) % 4]);
      lines.geometry.setFromPoints(pts);
      const body = lines.userData.body as THREE.Mesh;
      body.position.copy(pos);
      body.lookAt(new THREE.Vector3(...pj.target));
      const s = props.current;
      const idx = s.inst.outputs.filter((x) => x.source.type === 'surface').findIndex((x) => x.id === o.id);
      if (idx >= 0 && idx < MAX) for (const m of c.materials) {
        const cam = projectorCamera(pj, o.resolution[0] / o.resolution[1]);
        m.uniforms.vp.value[idx] = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        m.uniforms.pos.value[idx] = pos.clone();
      }
    };

    const build = () => {
      const s = props.current;
      const inst = s.inst;
      for (const ch of [...content.children]) {
        content.remove(ch);
        ch.traverse((x: any) => { x.geometry?.dispose?.(); if (x.material && x.material !== undefined && !Array.isArray(x.material)) x.material.dispose?.(); });
      }
      c.pickables = [];
      c.projectorLines.clear();
      c.materials = [];
      const projOuts = inst.outputs.filter((o) => o.source.type === 'surface');
      const vp: THREE.Matrix4[] = [], pos: THREE.Vector3[] = [], col: THREE.Color[] = [];
      for (let i = 0; i < MAX; i++) {
        const o = projOuts[i];
        if (o && o.source.type === 'surface') {
          const cam = projectorCamera(o.source.projector, o.resolution[0] / o.resolution[1]);
          vp.push(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
          pos.push(new THREE.Vector3(...o.source.projector.position));
          col.push(colorOf(i));
        } else {
          vp.push(new THREE.Matrix4());
          pos.push(new THREE.Vector3());
          col.push(new THREE.Color(0, 0, 0));
        }
      }
      for (const sf of inst.surfaces) {
        const mat = new THREE.ShaderMaterial({
          vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
          uniforms: { tex: { value: c.tex }, vp: { value: vp.map((m) => m.clone()) }, pos: { value: pos.map((v) => v.clone()) }, col: { value: col }, count: { value: Math.min(MAX, projOuts.length) }, inside: { value: sf.side === 'inside' ? 1 : 0 } },
        });
        c.materials.push(mat);
        const geo = surfaceGeometry(sf, sf.shape === 'mesh' && sf.mesh ? meshFor(sf.mesh) : null).clone();
        if (!geo.getAttribute('normal')) geo.computeVertexNormals();
        const mesh = new THREE.Mesh(geo, mat);
        mesh.applyMatrix4(surfaceMatrix(sf));
        mesh.userData = { kind: 'surface', id: sf.id };
        content.add(mesh);
        c.pickables.push(mesh);
        if (s.selected?.kind === 'surface' && s.selected.id === sf.id) {
          const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), new THREE.LineBasicMaterial({ color: 0x58a6ff }));
          edges.applyMatrix4(surfaceMatrix(sf));
          content.add(edges);
        }
      }
      projOuts.forEach((o, i) => {
        if (o.source.type !== 'surface') return;
        const pj = o.source.projector;
        const selected = s.selected?.kind === 'output' && s.selected.id === o.id;
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.14, 0.36), new THREE.MeshBasicMaterial({ color: colorOf(i), wireframe: !selected }));
        body.userData = { kind: 'output', id: o.id };
        const lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: colorOf(i), transparent: true, opacity: selected ? 1 : 0.55 }));
        lines.userData = { kind: 'output', id: o.id, body };
        content.add(body, lines);
        c.pickables.push(body, lines);
        c.projectorLines.set(o.id, lines);
        updateLines(o, pj);
        if (selected) {
          const aim = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }));
          aim.position.set(...pj.target);
          content.add(aim);
        }
      });
      // Viewer
      const viewer = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 1.7, 16), new THREE.MeshBasicMaterial({ color: 0x8b949e, wireframe: true }));
      viewer.position.set(inst.viewer[0], inst.viewer[1] - 0.75, inst.viewer[2]);
      content.add(viewer);
      attachGizmo();
    };

    const attachGizmo = () => {
      const s = props.current;
      gizmo.detach();
      const sel = s.selected;
      if (!sel || s.gizmo === 'none') return;
      if (s.gizmo === 'surface' && sel.kind === 'surface') {
        const sf = s.inst.surfaces.find((x) => x.id === sel.id);
        if (!sf) return;
        proxy.position.set(...sf.position);
      } else if (sel.kind === 'output' && (s.gizmo === 'position' || s.gizmo === 'target')) {
        const o = s.inst.outputs.find((x) => x.id === sel.id);
        if (o?.source.type !== 'surface') return;
        proxy.position.set(...(s.gizmo === 'target' ? o.source.projector.target : o.source.projector.position));
      } else return;
      gizmo.attach(proxy);
    };

    c.build = build;
    meshLoaded = () => !c.dragging && build();
    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    const loop = () => {
      c.raf = requestAnimationFrame(loop);
      renderer.render(scene, camera);
    };
    loop();
    build();
    return () => {
      cancelAnimationFrame(c.raf);
      ro.disconnect();
      gizmo.dispose();
      orbit.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      tex.dispose();
    };
  }, []);

  useEffect(() => {
    const c = ctx.current;
    if (c && !c.dragging) c.build();
  }, [p.inst, p.selected?.id, p.gizmo]);

  // Picked points: small spheres, the newest one green.
  const marksKey = JSON.stringify(p.marks ?? []);
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    let g: THREE.Group = c.marks;
    if (!g) {
      g = c.marks = new THREE.Group();
      c.scene.add(g);
    }
    for (const ch of [...g.children]) { g.remove(ch); (ch as THREE.Mesh).geometry.dispose(); }
    const list = p.marks ?? [];
    list.forEach((m, i) => {
      const s = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), new THREE.MeshBasicMaterial({ color: i === list.length - 1 ? 0x3fb950 : 0xf0883e, depthTest: false }));
      s.position.set(...m);
      s.renderOrder = 10;
      g.add(s);
    });
  }, [marksKey]);

  return (
    <div ref={host} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
      <div class="small muted" style={{ position: 'absolute', left: '10px', bottom: '8px', pointerEvents: 'none' }}>
        Drag to orbit · right-drag to pan · wheel to zoom · click a projector or surface to select it · metres, y is up
      </div>
    </div>
  );
}

export function surfaceSummary(s: Surface): string {
  switch (s.shape) {
    case 'plane': return `${s.width} × ${s.height} m`;
    case 'cylinder': return `r ${s.radius} m · ${s.arc}° · ${s.height} m high`;
    case 'sphere': return `r ${s.radius} m`;
    case 'dome': return `r ${s.radius} m · ${s.arc}°`;
    case 'box': return `${s.width} × ${s.height} × ${s.depth} m`;
    case 'mesh': return 'imported mesh';
  }
}
