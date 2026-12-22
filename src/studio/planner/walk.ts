// The floor plan in 3D: walls with their door openings, columns, booths with shell walls on their closed sides,
// exhibits at their heights, zones and paths on the floor. Walk through it at eye height (W A S D or the arrows,
// drag to look; you cannot walk through walls), or look down on it; and send it to the exhibit as a 3D model.

import * as THREE from 'three';
import type { FloorPlan, PlanItem, XY } from '../../shared/planner';
import { BOOTH_STATUS, SERVICES } from '../../shared/planner';
import { outlines, wallSegments, closestOnSeg, dist, centroid } from '../../planner/geom';
import { openSides } from '../../planner/booths';
import { buildGrid, cellOf, doorSpan, nearestFree, centreOf } from '../../planner/grid';
import { importFiles } from '../media-import';
import { toast, errorToast } from '../../ui/kit';

const M = 0.001;
const v3 = (p: XY, y = 0) => new THREE.Vector3(p[0] * M, y, p[1] * M);

function label(text: string, color = '#ffffff', bg = 'rgba(13,17,23,0.8)'): THREE.Sprite {
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  g.font = '600 48px "Noto Sans", sans-serif';
  const w = Math.ceil(g.measureText(text).width) + 40;
  c.width = w;
  c.height = 72;
  g.fillStyle = bg;
  g.fillRect(0, 0, w, 72);
  g.font = '600 48px "Noto Sans", sans-serif';
  g.fillStyle = color;
  g.textBaseline = 'middle';
  g.fillText(text, 20, 38);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: true }));
  s.scale.set((w / 72) * 0.35, 0.35, 1);
  return s;
}

/** A box between two floor points (a wall piece), from y0 to y1. */
function piece(a: XY, b: XY, thick: number, y0: number, y1: number, mat: THREE.Material): THREE.Mesh {
  const l = dist(a, b) * M;
  const m = new THREE.Mesh(new THREE.BoxGeometry(l, y1 - y0, thick * M), mat);
  m.position.set(((a[0] + b[0]) / 2) * M, (y0 + y1) / 2, ((a[1] + b[1]) / 2) * M);
  m.rotation.y = -Math.atan2(b[1] - a[1], b[0] - a[0]);
  return m;
}

/** The hall as 3D objects (metres, y up). Labels are kept apart: models do not take sprites. */
export function buildVenue(plan: FloorPlan, routes?: Map<string, XY[]>): { model: THREE.Group; labels: THREE.Group } {
  const model = new THREE.Group(), labels = new THREE.Group();
  model.name = plan.name;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(plan.hall.w * M, plan.hall.d * M), new THREE.MeshStandardMaterial({ color: '#c9ccd1', roughness: 0.9 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set((plan.hall.w * M) / 2, 0, (plan.hall.d * M) / 2);
  floor.name = 'Floor';
  model.add(floor);
  const wallMat = new THREE.MeshStandardMaterial({ color: '#eceff1', roughness: 0.8 });
  const doors = plan.items.filter((i): i is Extract<PlanItem, { type: 'door' }> => i.type === 'door');
  for (const it of plan.items) {
    switch (it.type) {
      case 'zone': {
        if (it.pts.length < 3) break;
        const shape = new THREE.Shape(it.pts.map((p) => new THREE.Vector2(p[0] * M, -p[1] * M)));
        const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: it.color, transparent: true, opacity: 0.25, depthWrite: false }));
        m.rotation.x = -Math.PI / 2;
        m.position.y = 0.003;
        m.name = it.name;
        model.add(m);
        break;
      }
      case 'wall': {
        const h = (it.height ?? 4000) * M;
        for (const [a, b] of wallSegments(it)) {
          // Doors on this piece of wall: openings 2.1 m high, wall above them.
          const along = (p: XY) => ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (dist(a, b) ** 2 || 1);
          const cuts = doors.filter((d) => closestOnSeg(d.at, a, b).d <= it.thick).map((d) => { const [p, q] = doorSpan(d); const t = [along(p), along(q)].sort((x, y) => x - y); return t; }).sort((x, y) => x[0] - y[0]);
          let t0 = 0;
          const at = (t: number): XY => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
          for (const [s, e] of cuts) {
            if (s > t0) model.add(piece(at(t0), at(s), it.thick, 0, h, wallMat));
            if (h > 2.1) model.add(piece(at(Math.max(0, s)), at(Math.min(1, e)), it.thick, 2.1, h, wallMat));
            t0 = Math.max(t0, e);
          }
          if (t0 < 1) model.add(piece(at(t0), b, it.thick, 0, h, wallMat));
        }
        break;
      }
      case 'column': {
        const h = 4;
        const g = it.round ? new THREE.CylinderGeometry((it.w / 2) * M, (it.w / 2) * M, h, 20) : new THREE.BoxGeometry(it.w * M, h, it.d * M);
        const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#9aa1a8' }));
        m.position.copy(v3(it.at, h / 2));
        model.add(m);
        break;
      }
      case 'booth': {
        const o = outlines(it)[0], st = BOOTH_STATUS.find((s) => s.status === it.status) ?? BOOTH_STATUS[0];
        const shape = new THREE.Shape(o.map((p) => new THREE.Vector2(p[0] * M, -p[1] * M)));
        const tile = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: false }), new THREE.MeshStandardMaterial({ color: st.color, roughness: 0.7 }));
        tile.rotation.x = -Math.PI / 2;
        tile.name = `Booth ${it.number}`;
        model.add(tile);
        // Shell walls 2.5 m high where the booth backs onto another.
        const s = openSides(plan, it);
        const panel = new THREE.MeshStandardMaterial({ color: '#f6f8fa', roughness: 0.6 });
        for (let i = 0; i < 4; i++) if (!s.open[i]) model.add(piece(o[i], o[(i + 1) % 4], 40, 0, 2.5, panel));
        const ex = it.exhibitor ? plan.exhibitors.find((e) => e.id === it.exhibitor)?.name : '';
        const l = label(ex ? `${it.number} · ${ex}` : it.number);
        l.position.copy(v3(centroid(o), 2.9));
        labels.add(l);
        break;
      }
      case 'exhibit': {
        const h = (it.height ?? 1500) * M;
        const g = it.round ? new THREE.CylinderGeometry((Math.max(it.w, it.d) / 2) * M, (Math.max(it.w, it.d) / 2) * M, h, 32) : new THREE.BoxGeometry(it.w * M, h, it.d * M);
        const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: it.color ?? '#8957e5', roughness: 0.5 }));
        m.position.copy(v3(it.at, h / 2));
        m.rotation.y = (-it.rot * Math.PI) / 180;
        m.name = it.name;
        model.add(m);
        const l = label(it.name);
        l.position.copy(v3(it.at, h + 0.4));
        labels.add(l);
        break;
      }
      case 'service': {
        const s = SERVICES.find((x) => x.kind === it.kind)!;
        const m = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.02, 16), new THREE.MeshStandardMaterial({ color: s.color }));
        m.position.copy(v3(it.at, 0.01));
        model.add(m);
        break;
      }
      case 'path': {
        const pts = (it.route && routes?.get(it.id)) || it.pts;
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts.map((p) => v3(p, 0.02))), new THREE.LineBasicMaterial({ color: it.color }));
        model.add(line);
        break;
      }
    }
  }
  return { model, labels };
}

/** The venue as a GLB in Media (for 3D model layers). */
async function venueToExhibit(plan: FloorPlan, routes?: Map<string, XY[]>) {
  const { model } = buildVenue(plan, routes);
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const data = await new GLTFExporter().parseAsync(model, { binary: true }) as ArrayBuffer;
  const [a] = await importFiles([new File([data], `${plan.name.replace(/[^\w\- ]+/g, '').trim() || 'venue'}-3d.glb`, { type: 'model/gltf-binary' })]);
  if (a) toast(`${a.name} is in Media`, 'ok');
}

export function openWalk(plan: FloorPlan, routes?: Map<string, XY[]>, toExhibit = false) {
  if (toExhibit) { venueToExhibit(plan, routes).catch(errorToast); return; }
  const overlay = document.createElement('div');
  overlay.className = 'pl-walk';
  overlay.innerHTML = `<div class="pl-walk-bar"><b>${plan.name.replace(/[<>&]/g, '')}</b><span class="muted small">W A S D or arrows to walk, drag to look, Shift to hurry</span><span class="grow"></span><button class="small" data-k="mode">Look down</button><button class="small" data-k="glb">To the exhibit (GLB)</button><button class="small primary" data-k="close">Close</button></div>`;
  document.body.appendChild(overlay);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  overlay.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0d1117');
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 1.4));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(20, 30, 10);
  scene.add(sun);
  const { model, labels } = buildVenue(plan, routes);
  scene.add(model, labels);
  const camera = new THREE.PerspectiveCamera(65, 1, 0.05, 2000);
  const grid = buildGrid(plan, 200);
  // Start just inside the entrance (a door that is not only an exit, one named so, or the first), facing in.
  const doors = plan.items.filter((i): i is Extract<PlanItem, { type: 'door' }> => i.type === 'door');
  const door = doors.find((d) => !d.exit) ?? doors.find((d) => /entr|main/i.test(d.name ?? '')) ?? doors[0];
  const mid: XY = [plan.hall.w / 2, plan.hall.d / 2];
  let pos: XY = mid;
  if (door) { const l = dist(door.at, mid) || 1; pos = [door.at[0] + ((mid[0] - door.at[0]) / l) * 1500, door.at[1] + ((mid[1] - door.at[1]) / l) * 1500]; }
  const startCell = nearestFree(grid, pos);
  if (startCell >= 0) pos = centreOf(grid, startCell);
  let yaw = Math.atan2(mid[0] - pos[0], -(mid[1] - pos[1])), pitch = -0.05, top = false;
  const keys = new Set<string>();
  const free = (p: XY) => { const c = cellOf(grid, p); return c >= 0 && !grid.blocked[c]; };
  const resize = () => { const w = overlay.clientWidth, h = overlay.clientHeight - 40; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  resize();
  let drag: [number, number] | null = null;
  renderer.domElement.addEventListener('pointerdown', (e) => (drag = [e.clientX, e.clientY]));
  addEventListener('pointerup', () => (drag = null));
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (!drag) return;
    yaw -= (e.clientX - drag[0]) * 0.004;
    pitch = Math.max(-1.4, Math.min(1.4, pitch - (e.clientY - drag[1]) * 0.004));
    drag = [e.clientX, e.clientY];
  });
  let zoom = Math.max(plan.hall.w, plan.hall.d) * M * 0.9;
  renderer.domElement.addEventListener('wheel', (e) => { if (top) { zoom *= Math.exp(e.deltaY * 0.001); e.preventDefault(); } }, { passive: false });
  const kd = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); keys.add(e.key.toLowerCase()); if (e.key.startsWith('Arrow') || e.key === ' ') e.preventDefault(); };
  const ku = (e: KeyboardEvent) => keys.delete(e.key.toLowerCase());
  addEventListener('keydown', kd);
  addEventListener('keyup', ku);
  addEventListener('resize', resize);
  let last = performance.now(), raf = 0;
  const loop = (t: number) => {
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    if (!top) {
      const speed = (keys.has('shift') ? 3.5 : 1.4) * 1000 * dt;
      const f = (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0);
      const sideways = (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0);
      const turn = (keys.has('arrowleft') ? 1 : 0) - (keys.has('arrowright') ? 1 : 0);
      yaw += turn * dt * 1.6;
      const dx = Math.sin(yaw) * f * speed + Math.cos(yaw) * sideways * speed, dy = -Math.cos(yaw) * f * speed + Math.sin(yaw) * sideways * speed;
      // Slide along walls: try each way on its own.
      if (free([pos[0] + dx, pos[1] + dy])) pos = [pos[0] + dx, pos[1] + dy];
      else if (free([pos[0] + dx, pos[1]])) pos = [pos[0] + dx, pos[1]];
      else if (free([pos[0], pos[1] + dy])) pos = [pos[0], pos[1] + dy];
      camera.position.set(pos[0] * M, 1.6, pos[1] * M);
      camera.lookAt(camera.position.x + Math.sin(yaw) * Math.cos(pitch), 1.6 + Math.sin(pitch), camera.position.z - Math.cos(yaw) * Math.cos(pitch));
    } else {
      const c = new THREE.Vector3(plan.hall.w * M / 2, 0, plan.hall.d * M / 2);
      camera.position.set(c.x + Math.sin(yaw) * zoom * Math.cos(0.9 + pitch * 0.3), zoom * Math.sin(0.9 + pitch * 0.3), c.z - Math.cos(yaw) * zoom * Math.cos(0.9 + pitch * 0.3));
      camera.lookAt(c);
    }
    renderer.render(scene, camera);
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  function close() {
    cancelAnimationFrame(raf);
    removeEventListener('keydown', kd);
    removeEventListener('keyup', ku);
    removeEventListener('resize', resize);
    renderer.dispose();
    scene.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose?.(); });
    overlay.remove();
    (window as any).__walk = null;
  }
  overlay.querySelector('[data-k="close"]')!.addEventListener('click', close);
  overlay.querySelector('[data-k="glb"]')!.addEventListener('click', () => venueToExhibit(plan, routes).catch(errorToast));
  overlay.querySelector('[data-k="mode"]')!.addEventListener('click', (e) => { top = !top; (e.currentTarget as HTMLButtonElement).textContent = top ? 'Walk' : 'Look down'; });
  (window as any).__walk = { camera, scene, model, get pos() { return pos; }, keys, close };
}
