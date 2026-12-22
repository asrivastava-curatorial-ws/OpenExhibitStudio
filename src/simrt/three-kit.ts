// sim.three(): three.js set up on the stage — renderer, scene, camera on a rig, optional orbit controls,
// taps that become rays, labels that face the viewer, fitting the view to a box, and VR when the device has it.

export interface ThreeOptions {
  controls?: 'orbit'; xr?: boolean; xrSpace?: 'local' | 'local-floor' | 'bounded-floor'; xrButton?: boolean;
  background?: string | number; fov?: number; near?: number; far?: number; continuous?: boolean; logDepth?: boolean; antialias?: boolean; maxDpr?: number;
}

export function makeThreeKit(THREE: any, OrbitControls: any, stage: HTMLElement, o: ThreeOptions, look: { stage: string; ink: string; card: string; font: string }, addLoop: (fn: (dt: number, t: number) => void) => () => void) {
  const canvas = document.createElement('canvas');
  canvas.className = 'sr-canvas';
  stage.insertBefore(canvas, stage.firstChild);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: o.antialias ?? true, logarithmicDepthBuffer: !!o.logDepth, alpha: false });
  renderer.setPixelRatio(Math.min(o.maxDpr ?? 2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(o.background ?? look.stage);
  const camera = new THREE.PerspectiveCamera(o.fov ?? 50, 1, o.near ?? 0.05, o.far ?? 2000);
  camera.position.set(0, 1.6, 4);
  const rig = new THREE.Group();
  rig.add(camera);
  scene.add(rig);
  const controls = o.controls === 'orbit' && OrbitControls ? new OrbitControls(camera, canvas) : null;
  if (controls) {
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
  }
  const continuous = o.continuous !== false;
  let dirty = true;
  const invalidate = () => {
    dirty = true;
  };
  controls?.addEventListener?.('change', invalidate);
  const resizers: ((w: number, h: number) => void)[] = [];
  const resize = () => {
    const w = Math.max(1, stage.clientWidth), hgt = Math.max(1, stage.clientHeight);
    renderer.setSize(w, hgt, false);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    camera.aspect = w / hgt;
    camera.updateProjectionMatrix();
    for (const fn of resizers) fn(w, hgt);
    invalidate();
  };
  new ResizeObserver(resize).observe(stage);
  resize();
  addLoop(() => {
    if (controls?.enableDamping) controls.update();
    if (continuous || dirty || renderer.xr?.isPresenting) {
      dirty = false;
      renderer.render(scene, camera);
    }
  });
  // Taps: a press and release without much movement.
  const taps: ((e: PointerEvent, ray: any) => void)[] = [];
  let down: { x: number; y: number; t: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY, t: performance.now() }));
  canvas.addEventListener('pointerup', (e) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > 8) return;
    const ray = rayFrom(e);
    for (const fn of taps) fn(e, ray);
  });
  function rayFrom(e: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, camera);
    return ray;
  }
  function fit(box: any, dir?: any, margin = 1.25) {
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const d = (dir ? dir.clone() : new THREE.Vector3(1, 0.6, 1.4)).normalize();
    const dist = (sphere.radius * margin) / Math.sin(((camera.fov * Math.PI) / 180) / 2);
    camera.position.copy(sphere.center).addScaledVector(d, dist);
    camera.near = Math.max(dist / 1000, 1e-4);
    camera.far = Math.max(camera.far, dist * 10);
    camera.updateProjectionMatrix();
    camera.lookAt(sphere.center);
    if (controls) {
      controls.target.copy(sphere.center);
      controls.update();
    }
    invalidate();
  }
  function label(text: string, lo: { size?: number; color?: string; background?: string; font?: string; weight?: number; height?: number; depthTest?: boolean; sizeAttenuation?: boolean } = {}) {
    const size = lo.size ?? 48;
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d')!;
    const font = `${lo.weight ?? 600} ${size}px ${lo.font ?? look.font}`;
    ctx.font = font;
    const pad = size * 0.35;
    c.width = Math.ceil(ctx.measureText(text).width + pad * 2);
    c.height = Math.ceil(size * 1.4);
    ctx.font = font;
    if (lo.background !== 'none') {
      ctx.fillStyle = lo.background ?? `${look.card}d0`;
      const r = c.height * 0.25;
      ctx.beginPath();
      ctx.roundRect(0, 0, c.width, c.height, r);
      ctx.fill();
    }
    ctx.fillStyle = lo.color ?? look.ink;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, pad, c.height / 2);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, depthTest: lo.depthTest ?? true, sizeAttenuation: lo.sizeAttenuation ?? true, transparent: true });
    const sprite = new THREE.Sprite(mat);
    const hgt = lo.height ?? 0.1;
    sprite.scale.set((hgt * c.width) / c.height, hgt, 1);
    invalidate();
    return sprite;
  }
  // VR, when the browser has it and the pack asks for it.
  const starts: (() => void)[] = [], ends: (() => void)[] = [], selects: ((ray: any, ctl: any) => void)[] = [];
  const controllers: any[] = [];
  const xrSupported = !!o.xr && !!(navigator as any).xr;
  if (o.xr && renderer.xr) {
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType?.(o.xrSpace ?? 'local-floor');
    for (let i = 0; i < 2; i++) {
      const ctl = renderer.xr.getController(i);
      ctl.addEventListener('select', () => {
        const m = new THREE.Matrix4().extractRotation(ctl.matrixWorld);
        const ray = new THREE.Raycaster();
        ray.ray.origin.setFromMatrixPosition(ctl.matrixWorld);
        ray.ray.direction.set(0, 0, -1).applyMatrix4(m);
        for (const fn of selects) fn(ray, ctl);
      });
      rig.add(ctl);
      controllers.push(ctl);
    }
    renderer.xr.addEventListener?.('sessionstart', () => starts.forEach((f) => f()));
    renderer.xr.addEventListener?.('sessionend', () => ends.forEach((f) => f()));
  }
  let session: any = null;
  return {
    THREE, renderer, scene, camera, canvas, rig, controls,
    invalidate, fit, label, rayFrom,
    onTap: (fn: (e: PointerEvent, ray: any) => void) => void taps.push(fn),
    onResize: (fn: (w: number, h: number) => void) => void resizers.push(fn),
    xr: {
      get supported() {
        return xrSupported;
      },
      get presenting() {
        return !!renderer.xr?.isPresenting;
      },
      controllers,
      onStart: (fn: () => void) => void starts.push(fn),
      onEnd: (fn: () => void) => void ends.push(fn),
      onSelect: (fn: (ray: any, ctl: any) => void) => void selects.push(fn),
      gamepads: () => (renderer.xr?.getSession?.()?.inputSources ?? []).filter((s: any) => s.gamepad).map((s: any) => ({ handedness: s.handedness, axes: s.gamepad.axes, buttons: s.gamepad.buttons })),
      async enter() {
        if (!xrSupported) throw new Error('VR is not available here');
        session = await (navigator as any).xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor'] });
        await renderer.xr.setSession(session);
      },
      exit() {
        void session?.end();
      },
    },
  };
}
