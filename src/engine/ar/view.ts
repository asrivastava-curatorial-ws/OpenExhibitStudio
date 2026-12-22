// Drawing augmented reality: the camera picture, and on each found target its content (pictures, videos with keyed or
// packed transparency, 3D models with their animation, text, buttons, sounds), placed by the target's pose with a
// projection that matches how the camera picture fills the view.

import * as THREE from 'three';
import type { ArExperience, ArItem, ArTarget } from '../../shared/model';
import type { Found } from './tracker';
import { drawText, roundRect, wrap } from '../text';

export interface ArAssets {
  url(id: string): string | null;
  kind(id: string): string | undefined;
  name(id: string): string;
}

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';

/** Videos: plain, a key colour made transparent, or packed (left half picture, right half alpha). Display values. */
const VIDEO_FRAG = /* glsl */ `
uniform sampler2D map;
uniform int mode;
uniform vec3 keyColor;
uniform float tolerance;
uniform float softness;
uniform float opacity;
varying vec2 vUv;
void main() {
  vec4 c;
  if (mode == 2) {
    vec3 rgb = texture2D(map, vec2(vUv.x * 0.5, vUv.y)).rgb;
    float a = texture2D(map, vec2(0.5 + vUv.x * 0.5, vUv.y)).r;
    c = vec4(rgb, a);
  } else {
    c = texture2D(map, vUv);
    if (mode == 1) {
      // Distance in chroma (colour without brightness), so shadows on the key colour go too.
      float y = dot(c.rgb, vec3(0.299, 0.587, 0.114));
      float ky = dot(keyColor, vec3(0.299, 0.587, 0.114));
      vec2 cc = vec2(c.b - y, c.r - y), kc = vec2(keyColor.b - ky, keyColor.r - ky);
      float d = distance(cc, kc);
      c.a = smoothstep(tolerance, tolerance + softness, d);
      // Spill: pull the key colour out of edges.
      c.rgb = mix(vec3(y), c.rgb, clamp(c.a * 1.2, 0.0, 1.0));
    }
  }
  gl_FragColor = vec4(c.rgb, c.a * opacity);
}`;

const BG_FRAG = /* glsl */ `
uniform sampler2D map;
uniform vec2 repeat;
uniform vec2 offset;
uniform float mirror;
varying vec2 vUv;
void main() {
  vec2 uv = vec2(mirror > 0.5 ? 1.0 - vUv.x : vUv.x, vUv.y) * repeat + offset;
  gl_FragColor = vec4(texture2D(map, uv).rgb, 1.0);
}`;

interface ItemView {
  item: ArItem;
  obj: THREE.Object3D;
  mats: THREE.Material[];
  /** Flat items: their picture plane (sized w × h). */
  plane?: THREE.Mesh;
  /** Models: the group scaled to fit w, and the model's own size. */
  fit?: { inner: THREE.Group; size: number };
  video?: HTMLVideoElement;
  audio?: HTMLAudioElement;
  mixer?: THREE.AnimationMixer;
  /** Clickable (buttons). */
  hit?: THREE.Mesh;
}

interface Anchor {
  target: ArTarget;
  group: THREE.Group;
  items: ItemView[];
  aspect: number;
  found: boolean;
  since: number;
  /** Visitors paused its videos and sounds. */
  paused: boolean;
}

function hexColor(c: string | undefined, fallback: string): THREE.Vector3 {
  const v = new THREE.Color(c || fallback);
  // Display values (no colour management in the shaders).
  return new THREE.Vector3(...v.convertLinearToSRGB().toArray());
}

/** A picture with text (text items and buttons). */
function textCanvas(item: ArItem): HTMLCanvasElement {
  const W = 1024, H = Math.max(64, Math.min(2048, Math.round((1024 * item.h) / Math.max(0.01, item.w))));
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const button = item.kind === 'button';
  if (item.background || button) {
    g.fillStyle = item.background || '#238636';
    roundRect(g, 4, 4, W - 8, H - 8, button ? Math.min(H / 2, 48) : 24);
    g.fill();
  }
  // As large as fits the box.
  const text = item.text ?? '';
  const tw = W - (button ? 48 : 64);
  let size = button ? H * 0.42 : Math.max(24, Math.min(H * 0.8, W / 12));
  for (let k = 0; k < 30 && size > 12; k++) {
    g.font = `${button ? 700 : 600} ${size}px "Noto Sans", sans-serif`;
    const lines = text.split('\n').flatMap((para) => wrap(g, para, tw));
    if (lines.length * size * 1.2 <= H * 0.9 && lines.every((l) => g.measureText(l).width <= tw)) break;
    size *= 0.92;
  }
  drawText(g, text, button ? 24 : 32, 0, tw, H, { font: 'Noto Sans', size, weight: button ? '700' : '600', color: item.color || '#ffffff', align: 'center', valign: 'middle', lineHeight: 1.2 });
  return c;
}

export class ArView {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera();
  private bgScene = new THREE.Scene();
  private bgCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private bgMat: THREE.ShaderMaterial;
  anchors = new Map<string, Anchor>();
  private loader: Promise<typeof import('../models')> | null = null;
  /** Where buttons with links go (the page opens them). */
  onLink: (url: string) => void = (u) => void window.open(u, '_blank', 'noopener');
  /** Sound and videos may start (after a visitor's tap on the page). */
  soundOk = true;
  private exp: ArExperience | null = null;
  private clock = 0;

  constructor(private assets: ArAssets) {
    this.camera.matrixAutoUpdate = false;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(0.5, 1, 1);
    this.scene.add(sun);
    this.bgMat = new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: BG_FRAG,
      uniforms: { map: { value: null }, repeat: { value: new THREE.Vector2(1, 1) }, offset: { value: new THREE.Vector2(0, 0) }, mirror: { value: 0 } }, depthTest: false, depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.bgMat);
    quad.frustumCulled = false;
    this.bgScene.add(quad);
  }

  /** Builds the content of every target. */
  setExperience(exp: ArExperience, aspects: Record<string, number>) {
    this.exp = exp;
    for (const a of this.anchors.values()) this.disposeAnchor(a);
    this.anchors.clear();
    for (const t of exp.targets) {
      const group = new THREE.Group();
      group.matrixAutoUpdate = false;
      group.visible = false;
      this.scene.add(group);
      const a: Anchor = { target: t, group, items: [], aspect: aspects[t.id] ?? 0.75, found: false, since: 0, paused: false };
      for (const item of t.items) {
        const v = this.buildItem(item);
        if (!v) continue;
        group.add(v.obj);
        a.items.push(v);
      }
      this.anchors.set(t.id, a);
    }
  }

  private buildItem(item: ArItem): ItemView | null {
    const holder = new THREE.Group();
    holder.position.set(item.x, item.y, item.z);
    holder.rotation.set((item.tilt * Math.PI) / 180, 0, (item.rotation * Math.PI) / 180, 'ZXY');
    const v: ItemView = { item, obj: holder, mats: [] };
    const plane = (mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      m.scale.set(item.w, item.h, 1);
      holder.add(m);
      v.mats.push(mat);
      v.plane = m;
      return m;
    };
    const url = item.asset ? this.assets.url(item.asset) : null;
    switch (item.kind) {
      case 'image': {
        const mat = new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide, opacity: item.opacity, depthWrite: false });
        if (url) new THREE.TextureLoader().load(url, (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          mat.map = tex;
          mat.needsUpdate = true;
        });
        plane(mat);
        break;
      }
      case 'video': {
        const el = document.createElement('video');
        el.crossOrigin = 'anonymous';
        el.playsInline = true;
        el.setAttribute('playsinline', '');
        el.loop = item.loop ?? true;
        el.preload = 'auto';
        el.muted = !this.soundOk;
        if (url) el.src = url;
        const tex = new THREE.VideoTexture(el);
        tex.colorSpace = THREE.NoColorSpace;
        const key = item.key ?? { mode: 'none', color: '#00ff00', tolerance: 0.12, softness: 0.08 };
        const mat = new THREE.ShaderMaterial({
          vertexShader: VERT, fragmentShader: VIDEO_FRAG, transparent: true, side: THREE.DoubleSide, depthWrite: false,
          uniforms: { map: { value: tex }, mode: { value: key.mode === 'chroma' ? 1 : key.mode === 'packed' ? 2 : 0 }, keyColor: { value: hexColor(key.color, '#00ff00') }, tolerance: { value: key.tolerance }, softness: { value: Math.max(0.001, key.softness) }, opacity: { value: item.opacity } },
        });
        plane(mat);
        v.video = el;
        break;
      }
      case 'text':
      case 'button': {
        const tex = new THREE.CanvasTexture(textCanvas(item));
        tex.colorSpace = THREE.SRGBColorSpace;
        const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, opacity: item.opacity, depthWrite: false });
        const m = plane(mat);
        if (item.kind === 'button') v.hit = m;
        break;
      }
      case 'audio': {
        if (url) {
          const el = new Audio(url);
          el.loop = item.loop ?? false;
          el.preload = 'auto';
          v.audio = el;
        }
        break;
      }
      case 'model': {
        if (!url) break;
        this.loader ??= import('../models');
        void this.loader.then(({ loadModel }) => loadModel(url, this.assets.name(item.asset!))).then((obj) => {
          const box = new THREE.Box3().setFromObject(obj);
          const size = box.getSize(new THREE.Vector3());
          const k = item.w / Math.max(1e-6, size.x, size.y, size.z);
          const inner = new THREE.Group();
          obj.position.sub(new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2));
          inner.add(obj);
          inner.scale.setScalar(k);
          holder.add(inner);
          v.fit = { inner, size: Math.max(1e-6, size.x, size.y, size.z) };
          obj.traverse((o) => {
            const mm = (o as THREE.Mesh).material;
            for (const m of Array.isArray(mm) ? mm : mm ? [mm] : []) {
              m.transparent = item.opacity < 1;
              m.opacity = item.opacity;
              v.mats.push(m);
            }
          });
          const clips: THREE.AnimationClip[] = (obj.userData.animations ?? (obj as any).animations ?? []) as THREE.AnimationClip[];
          if (clips.length) {
            v.mixer = new THREE.AnimationMixer(obj);
            const clip = clips.find((c) => c.name === item.animation) ?? clips[0];
            v.mixer.clipAction(clip).play();
          }
        }).catch((e) => console.warn('AR model', e));
        break;
      }
    }
    return v;
  }

  /** Placement changed (Studio): moves, turns and sizes items without building them again. */
  syncPlacement(exp: ArExperience) {
    for (const t of exp.targets) {
      const a = this.anchors.get(t.id);
      if (!a) continue;
      a.target = t;
      for (const item of t.items) {
        const v = a.items.find((x) => x.item.id === item.id);
        if (!v) continue;
        v.item = item;
        v.obj.position.set(item.x, item.y, item.z);
        v.obj.rotation.set((item.tilt * Math.PI) / 180, 0, (item.rotation * Math.PI) / 180, 'ZXY');
        v.plane?.scale.set(item.w, item.h, 1);
        if (v.fit) v.fit.inner.scale.setScalar(item.w / v.fit.size);
      }
    }
  }

  /** The object of an item (Studio's selection and dragging). */
  itemObject(targetId: string, itemId: string): THREE.Object3D | null {
    return this.anchors.get(targetId)?.items.find((v) => v.item.id === itemId)?.obj ?? null;
  }

  /** Content only, through another camera (Studio's editor). */
  renderWith(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    renderer.render(this.scene, camera);
  }

  /** Camera picture behind everything (null: transparent). */
  setBackground(tex: THREE.Texture | null) {
    this.bgMat.uniforms.map.value = tex;
  }

  /** Poses of what was found this frame (frame: the tracked picture's size; view: the drawing size in pixels). */
  update(found: Found[], frameW: number, frameH: number, viewW: number, viewH: number, fov: number, mirror: boolean, dt: number) {
    this.clock += dt;
    // The camera picture fills the view (cut at the sides or top and bottom), and the projection matches it.
    const s = Math.max(viewW / frameW, viewH / frameH);
    const ox = (s * frameW - viewW) / 2, oy = (s * frameH - viewH) / 2;
    const f = frameW / 2 / Math.tan(((fov / 2) * Math.PI) / 180);
    const cx = frameW / 2, cy = frameH / 2;
    const near = 0.01, far = 200;
    const m = mirror ? -1 : 1;
    this.camera.projectionMatrix.set(
      (m * 2 * s * f) / viewW, 0, m * (1 - (2 * (s * cx - ox)) / viewW), 0,
      0, (2 * s * f) / viewH, (2 * (s * cy - oy)) / viewH - 1, 0,
      0, 0, -(far + near) / (far - near), (-2 * far * near) / (far - near),
      0, 0, -1, 0,
    );
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    const rep = this.bgMat.uniforms.repeat.value as THREE.Vector2, off = this.bgMat.uniforms.offset.value as THREE.Vector2;
    rep.set(viewW / (s * frameW), viewH / (s * frameH));
    off.set(ox / (s * frameW), oy / (s * frameH));
    this.bgMat.uniforms.mirror.value = mirror ? 1 : 0;
    const now = this.clock;
    for (const [id, a] of this.anchors) {
      const hit = found.find((x) => x.id === id);
      if (hit) {
        const r = hit.pose.r, t = hit.pose.t;
        a.group.matrix.set(r[0], r[1], r[2], t[0], r[3], r[4], r[5], t[1], r[6], r[7], r[8], t[2], 0, 0, 0, 1);
        a.group.matrixWorldNeedsUpdate = true;
        if (!a.found) {
          a.found = true;
          a.since = now;
          if (!a.paused) this.playAnchor(a, true);
        }
      } else if (a.found) {
        a.found = false;
        this.playAnchor(a, false);
      }
      a.group.visible = a.found;
      if (!a.found) continue;
      const k = Math.min(1, (now - a.since) / 0.5);
      const ease = 1 - (1 - k) ** 3;
      for (const v of a.items) {
        v.mixer?.update(dt);
        const ap = v.item.appear ?? 'fade';
        const o = ap === 'none' ? 1 : ease;
        for (const mat of v.mats) {
          if ((mat as THREE.ShaderMaterial).uniforms?.opacity) (mat as THREE.ShaderMaterial).uniforms.opacity.value = v.item.opacity * o;
          else mat.opacity = v.item.opacity * o;
        }
        v.obj.scale.setScalar(ap === 'grow' ? 0.2 + 0.8 * ease : 1);
        v.obj.position.z = v.item.z + (ap === 'rise' ? -0.25 * (1 - ease) : 0);
      }
    }
  }

  private playAnchor(a: Anchor, on: boolean) {
    for (const v of a.items) {
      for (const el of [v.video, v.audio]) {
        if (!el) continue;
        if (on) {
          el.muted = !this.soundOk && el instanceof HTMLVideoElement;
          if (v.item.volume !== undefined) el.volume = Math.max(0, Math.min(1, v.item.volume));
          el.play().catch(() => {
            // Not allowed with sound yet: videos play silently.
            if (el instanceof HTMLVideoElement) {
              el.muted = true;
              el.play().catch(() => {});
            }
          });
        } else el.pause();
      }
    }
  }

  /** Allows sound (after a tap): videos already playing get their sound. */
  enableSound() {
    this.soundOk = true;
    for (const a of this.anchors.values()) for (const v of a.items) if (v.video && a.found) v.video.muted = false;
  }

  render(renderer: THREE.WebGLRenderer, withBackground: boolean) {
    const ac = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clear();
    if (withBackground && this.bgMat.uniforms.map.value) renderer.render(this.bgScene, this.bgCam);
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = ac;
  }

  /** A tap at view pixels (x, y): buttons act. True when one did. */
  tap(x: number, y: number, viewW: number, viewH: number): boolean {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((x / viewW) * 2 - 1, 1 - (y / viewH) * 2), this.camera);
    const hits: { a: Anchor; v: ItemView; d: number }[] = [];
    for (const a of this.anchors.values()) {
      if (!a.found) continue;
      a.group.updateMatrixWorld(true);
      for (const v of a.items) {
        if (!v.hit) continue;
        const h = ray.intersectObject(v.hit, false)[0];
        if (h) hits.push({ a, v, d: h.distance });
      }
    }
    hits.sort((p, q) => p.d - q.d);
    const h = hits[0];
    if (!h) return false;
    if (h.v.item.does === 'play') {
      h.a.paused = !h.a.paused;
      this.playAnchor(h.a, !h.a.paused);
    } else if (h.v.item.link) this.onLink(h.v.item.link);
    return true;
  }

  private disposeAnchor(a: Anchor) {
    this.scene.remove(a.group);
    for (const v of a.items) {
      v.video?.pause();
      v.audio?.pause();
      v.obj.traverse((o) => {
        (o as THREE.Mesh).geometry?.dispose();
      });
      for (const m of v.mats) {
        (m as any).map?.dispose?.();
        (m as THREE.ShaderMaterial).uniforms?.map?.value?.dispose?.();
        m.dispose();
      }
    }
  }

  dispose() {
    for (const a of this.anchors.values()) this.disposeAnchor(a);
    this.anchors.clear();
    this.bgMat.dispose();
    void this.exp;
  }
}
