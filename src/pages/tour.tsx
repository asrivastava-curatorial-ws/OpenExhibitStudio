// The tour as a web page (exported from the Tours workspace): plays tour.json next to it (or ?tour=<url>) full
// window — drag, pinch, wheel and keys to look; the skin; full screen; looking by turning a phone or tablet; and
// VR headsets (WebXR), where pointing a controller at a hotspot and pulling the trigger uses it.

import * as THREE from 'three';
import type { Tour } from '../shared/model';
import { TourPlayer } from '../engine/tour/player';
import { dirOf, panTiltOf } from '../engine/tour/scene';

interface Data {
  tour: Tour;
  assets: Record<string, { path: string; kind: string }>;
}

const canvas = document.getElementById('view') as HTMLCanvasElement;
const msg = document.getElementById('msg')!;
const vrButton = document.getElementById('vr') as HTMLButtonElement;

async function main() {
  const src = new URLSearchParams(location.search).get('tour') ?? 'tour.json';
  const res = await fetch(src);
  if (!res.ok) throw new Error(`No tour at ${src}`);
  const data = (await res.json()) as Data;
  const base = new URL(src, location.href);
  const url = (id: string) => (data.assets[id] ? new URL(data.assets[id].path, base).href : null);
  document.title = data.tour.name;
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(1);
  let gyro: { on: boolean; offset: number } = { on: false, offset: 0 };
  const player: TourPlayer = new TourPlayer(data.tour, {
    source: (a) => {
      const u = url(a);
      return u ? { url: u, video: data.assets[a].kind === 'video' } : null;
    },
    url,
    asset: (a) => (data.assets[a] ? ({ id: a, name: a, path: data.assets[a].path, kind: data.assets[a].kind } as any) : undefined),
    open: (u) => void window.open(u, '_blank', 'noopener'),
    fullscreen: () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen?.().catch(() => {});
    },
    gyro: () => void toggleGyro(),
    vr: () => void enterVr(),
  });
  msg.remove();
  const ctx = canvas.getContext('2d')!;

  // Pointer, wheel and keys.
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    player.pointer('down', e.offsetX * scale(), e.offsetY * scale(), e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => player.pointer('move', e.offsetX * scale(), e.offsetY * scale(), e.pointerId));
  canvas.addEventListener('pointerup', (e) => player.pointer('up', e.offsetX * scale(), e.offsetY * scale(), e.pointerId));
  canvas.addEventListener('pointercancel', (e) => player.pointer('cancel', e.offsetX * scale(), e.offsetY * scale(), e.pointerId));
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    player.wheel(e.deltaY);
  }, { passive: false });
  window.addEventListener('keydown', (e) => {
    if (player.key(e.key)) e.preventDefault();
  });
  function scale() {
    return canvas.width / canvas.clientWidth;
  }

  // Looking by turning the device.
  const q = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));
  const zee = new THREE.Vector3(0, 0, 1);
  const q0 = new THREE.Quaternion();
  const onOrient = (e: DeviceOrientationEvent) => {
    if (!gyro.on || e.alpha === null || e.beta === null || e.gamma === null) return;
    const d = Math.PI / 180;
    euler.set(e.beta * d, e.alpha * d, -e.gamma * d, 'YXZ');
    q.setFromEuler(euler).multiply(q1).multiply(q0.setFromAxisAngle(zee, -((screen.orientation?.angle ?? 0) * d)));
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const [pan, tilt] = panTiltOf(f);
    player.orient(pan + gyro.offset, tilt);
  };
  async function toggleGyro() {
    if (gyro.on) {
      gyro = { on: false, offset: 0 };
      return;
    }
    const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    if (DOE.requestPermission && (await DOE.requestPermission().catch(() => 'denied')) !== 'granted') return;
    // Keep looking the same way when it starts.
    gyro = { on: true, offset: 0 };
    let first = true;
    const once = (e: DeviceOrientationEvent) => {
      if (!first || e.alpha === null) return;
      first = false;
      const d = Math.PI / 180;
      euler.set((e.beta ?? 0) * d, e.alpha * d, -(e.gamma ?? 0) * d, 'YXZ');
      q.setFromEuler(euler).multiply(q1).multiply(q0.setFromAxisAngle(zee, -((screen.orientation?.angle ?? 0) * d)));
      gyro.offset = player.view.pan - panTiltOf(new THREE.Vector3(0, 0, -1).applyQuaternion(q))[0];
      window.removeEventListener('deviceorientation', once);
    };
    window.addEventListener('deviceorientation', once);
  }
  window.addEventListener('deviceorientation', onOrient);

  // VR headsets.
  const xr = (navigator as Navigator & { xr?: { isSessionSupported(m: string): Promise<boolean>; requestSession(m: string, o?: unknown): Promise<XRSession> } }).xr;
  if (data.tour.controls.vr && xr) {
    void xr.isSessionSupported('immersive-vr').then((ok) => {
      if (ok) vrButton.style.display = 'block';
    }).catch(() => {});
  }
  vrButton.onclick = () => void enterVr();
  async function enterVr() {
    if (!xr) return;
    const session = await xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] }).catch(() => null);
    if (!session) return;
    renderer.xr.enabled = true;
    await renderer.xr.setSession(session as unknown as XRSession);
    const sc = player.scene;
    // Hotspots as discs in the world, and controllers that point at them.
    const marks = new THREE.Group();
    sc.scene.add(marks);
    const disc = new THREE.CircleGeometry(0.5, 32);
    const showMarks = () => {
      marks.clear();
      for (const h of player.node.hotspots) {
        const d = dirOf(h.pan, h.tilt);
        const m = new THREE.Mesh(disc, new THREE.MeshBasicMaterial({ color: h.style?.color ?? data.tour.skin.accent, transparent: true, opacity: 0.85, depthTest: false }));
        m.position.copy(d.clone().multiplyScalar(20));
        m.lookAt(0, 0, 0);
        m.renderOrder = 10;
        m.userData.hotspot = h.id;
        marks.add(m);
      }
    };
    let shown = '';
    for (let i = 0; i < 2; i++) {
      const c = renderer.xr.getController(i);
      c.addEventListener('select', () => {
        const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(c.quaternion);
        let best: string | null = null, bd = 8;
        for (const h of player.node.hotspots) {
          const a = (dir.angleTo(dirOf(h.pan, h.tilt)) * 180) / Math.PI;
          if (a < bd) {
            bd = a;
            best = h.id;
          }
        }
        const hs = player.node.hotspots.find((x) => x.id === best);
        if (hs) player.press(hs);
      });
      sc.scene.add(c);
    }
    renderer.setAnimationLoop(() => {
      player.update();
      if (shown !== player.node.id) {
        shown = player.node.id;
        showMarks();
      }
      sc.render(renderer, 1, 1, player.view, player.node.asset, null, 1);
    });
    session.addEventListener('end', () => {
      renderer.setAnimationLoop(null);
      renderer.xr.enabled = false;
      sc.scene.remove(marks);
      loop();
    });
  }

  function loop() {
    if (renderer.xr.isPresenting) return;
    requestAnimationFrame(loop);
    const w = Math.round(canvas.clientWidth * Math.min(2, devicePixelRatio || 1));
    const h = Math.round(canvas.clientHeight * Math.min(2, devicePixelRatio || 1));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    player.update();
    if ((data.tour.resetAfter ?? 0) > 0 && player.idle() > data.tour.resetAfter! && player.node.id !== (data.tour.start || data.tour.nodes[0]?.id)) player.reset();
    player.draw(ctx, w, h, renderer);
  }
  loop();
}

main().catch((e) => {
  msg.textContent = String((e as Error).message ?? e);
});
