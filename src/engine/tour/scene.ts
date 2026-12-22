// Panoramas seen from inside (three.js): equirectangular pictures and 360° videos drawn through a projection —
// normal (rectilinear), little planet (stereographic) or fisheye (equidistant) — by a shader that mixes two
// panoramas for transitions between places; in VR headsets two spheres round the viewer instead. Pan 0 is the
// picture's middle, + to the right; tilt + is up; the field of view is up and down.

import * as THREE from 'three';
import type { TourProjection, TourView } from '../../shared/model';

/** Unit direction of a pan and tilt (degrees). */
export function dirOf(pan: number, tilt: number): THREE.Vector3 {
  const p = (pan * Math.PI) / 180, t = (tilt * Math.PI) / 180;
  return new THREE.Vector3(-Math.cos(p) * Math.cos(t), Math.sin(t), -Math.sin(p) * Math.cos(t));
}

/** Pan and tilt (degrees) of a direction. */
export function panTiltOf(v: THREE.Vector3): [number, number] {
  const l = v.length() || 1;
  return [(Math.atan2(-v.z, -v.x) * 180) / Math.PI, (Math.asin(Math.max(-1, Math.min(1, v.y / l))) * 180) / Math.PI];
}

/** Angle between two directions (degrees). */
export function angleBetween(a: [number, number], b: [number, number]): number {
  return (dirOf(a[0], a[1]).angleTo(dirOf(b[0], b[1])) * 180) / Math.PI;
}

export const wrap180 = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

const MODE: Record<TourProjection, number> = { rectilinear: 0, stereographic: 1, fisheye: 2 };

/** The view's forward, right and up directions. */
export function basis(view: TourView): [THREE.Vector3, THREE.Vector3, THREE.Vector3] {
  const p = (view.pan * Math.PI) / 180, t = (view.tilt * Math.PI) / 180;
  const f = new THREE.Vector3(-Math.cos(p) * Math.cos(t), Math.sin(t), -Math.sin(p) * Math.cos(t));
  const r = new THREE.Vector3(Math.sin(p), 0, -Math.cos(p));
  const u = new THREE.Vector3(Math.cos(p) * Math.sin(t), Math.cos(t), Math.sin(p) * Math.sin(t));
  return [f, r, u];
}

/** Angle from the middle of the view (radians) at a distance from the middle, in half screen heights. */
function thetaOf(rho: number, halfV: number, proj: TourProjection): number {
  if (proj === 'stereographic') return 2 * Math.atan(rho * Math.tan(halfV / 2));
  if (proj === 'fisheye') return rho * halfV;
  return Math.atan(rho * Math.tan(halfV));
}

/** Angle (radians) from the middle to the side edge of a view `fov` high (degrees) with this aspect. */
export function edgeAngle(fov: number, aspect: number, proj: TourProjection): number {
  return thetaOf(aspect, (fov * Math.PI) / 360, proj);
}

/** The inverse: distance from the middle (half screen heights) of a direction at angle θ; null where none. */
function rhoOf(theta: number, halfV: number, proj: TourProjection): number | null {
  if (proj === 'stereographic') return theta < Math.PI * 0.995 ? Math.tan(theta / 2) / Math.tan(halfV / 2) : null;
  if (proj === 'fisheye') return theta / halfV;
  return theta < Math.PI / 2 - 0.02 ? Math.tan(theta) / Math.tan(halfV) : null;
}

// (three.js compiles these as GLSL ES 3.00 on WebGL2: textureGrad and dFdx are there.)
const VERT = `
varying vec2 vP;
void main() { vP = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const FRAG = `
varying vec2 vP;
uniform sampler2D mapA;
uniform sampler2D mapB;
uniform float hasA;
uniform float hasB;
// Video panoramas come as sRGB values (three.js decodes video only in its own materials).
uniform float encA;
uniform float encB;
uniform float mixAB;
uniform vec3 F;
uniform vec3 R;
uniform vec3 U;
uniform float aspect;
uniform float halfV;
uniform int mode;
const float PI = 3.141592653589793;
vec2 uvOf(vec3 d) {
  return vec2(0.5 + atan(-d.z, -d.x) / (2.0 * PI), 0.5 + asin(clamp(d.y, -1.0, 1.0)) / PI);
}
vec4 sampleEq(sampler2D m, vec2 uv, vec2 dx, vec2 dy) { return textureGrad(m, uv, dx, dy); }
vec4 dec(vec4 c, float enc) { return enc > 0.5 ? vec4(mix(c.rgb / 12.92, pow((max(c.rgb, 0.0) + 0.055) / 1.055, vec3(2.4)), step(0.04045, c.rgb)), c.a) : c; }
void main() {
  vec2 p = vec2(vP.x * aspect, vP.y);
  float rho = length(p);
  float th = mode == 1 ? 2.0 * atan(rho * tan(halfV * 0.5)) : mode == 2 ? rho * halfV : atan(rho * tan(halfV));
  float inside = th < PI ? 1.0 : 0.0;
  th = min(th, PI);
  vec2 q = rho > 1e-6 ? p / rho : vec2(0.0);
  vec3 d = normalize(cos(th) * F + sin(th) * (q.x * R + q.y * U));
  vec2 uv = uvOf(d);
  // Across the seam (u wraps round) the picture's level of detail comes from the wrapped difference.
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  dx.x -= floor(dx.x + 0.5);
  dy.x -= floor(dy.x + 0.5);
  vec4 a = dec(sampleEq(mapA, uv, dx, dy), encA) * hasA;
  vec4 b = hasB > 0.5 ? dec(sampleEq(mapB, uv, dx, dy), encB) : a;
  gl_FragColor = vec4(mix(b, a, mixAB).rgb * inside, 1.0);
  #include <colorspace_fragment>
}
`;

export interface PanoSource {
  url: string;
  video: boolean;
}

interface Pano {
  tex: THREE.Texture;
  video?: HTMLVideoElement;
  /** The picture, when loaded (thumbnails). */
  image?: CanvasImageSource & { width: number; height: number };
  ready: boolean;
}

export class TourScene {
  /** Spheres round the viewer (VR headsets). */
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 100);
  private spheres: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>[] = [];
  private panos = new Map<string, Pano>();
  private loader = new THREE.TextureLoader();
  /** The screen drawn through a projection. */
  private flat = new THREE.Scene();
  private flatCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  private blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  /** The last view drawn (or aimed), for hotspots. */
  private last: { view: TourView; w: number; h: number; proj: TourProjection } = { view: { pan: 0, tilt: 0, fov: 70 }, w: 16, h: 9, proj: 'rectilinear' };

  constructor(private source: (asset: string) => PanoSource | null) {
    for (let i = 0; i < 2; i++) {
      const g = new THREE.SphereGeometry(50, 96, 48);
      g.scale(-1, 1, 1);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, depthTest: false }));
      m.renderOrder = i;
      this.spheres.push(m);
      this.scene.add(m);
    }
    this.scene.background = new THREE.Color(0x000000);
  }

  /** A panorama's texture (loading starts on first use). */
  pano(asset: string): Pano | null {
    if (!asset) return null;
    let p = this.panos.get(asset);
    if (p) return p;
    const src = this.source(asset);
    if (!src) return null;
    if (src.video) {
      const v = document.createElement('video');
      v.crossOrigin = 'anonymous';
      v.src = src.url;
      v.loop = true;
      v.muted = true;
      v.playsInline = true;
      void v.play().catch(() => {});
      const tex = new THREE.VideoTexture(v);
      tex.colorSpace = THREE.SRGBColorSpace;
      p = { tex, video: v, ready: false };
      const pp = p;
      v.addEventListener('loadeddata', () => (pp.ready = true));
    } else {
      const pp: Pano = { tex: new THREE.Texture(), ready: false };
      pp.tex = this.loader.load(src.url, (t) => {
        pp.ready = true;
        pp.image = t.image as Pano['image'];
      });
      pp.tex.colorSpace = THREE.SRGBColorSpace;
      pp.tex.anisotropy = 4;
      p = pp;
    }
    this.panos.set(asset, p);
    return p;
  }

  private shader(): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
    if (this.quad) return this.quad;
    this.blank.needsUpdate = true;
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        mapA: { value: this.blank }, mapB: { value: this.blank }, hasA: { value: 0 }, hasB: { value: 0 }, mixAB: { value: 1 }, encA: { value: 0 }, encB: { value: 0 },
        F: { value: new THREE.Vector3() }, R: { value: new THREE.Vector3() }, U: { value: new THREE.Vector3() },
        aspect: { value: 1 }, halfV: { value: 0.6 }, mode: { value: 0 },
      },
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    this.quad.frustumCulled = false;
    this.flat.add(this.quad);
    return this.quad;
  }

  /** Draws the view: `asset` over `from` (mixed 0–1: 1 shows only `asset`), through a projection. */
  render(renderer: THREE.WebGLRenderer, w: number, h: number, view: TourView, asset: string, from: string | null, mix: number, proj: TourProjection = 'rectilinear') {
    const cur = this.pano(asset);
    const prev = from ? this.pano(from) : null;
    if (!renderer.xr.isPresenting) {
      const size = renderer.getSize(new THREE.Vector2());
      if (size.x !== w || size.y !== h) renderer.setSize(w, h, false);
      this.aim(view, w, h, proj);
      const q = this.shader();
      const u = q.material.uniforms;
      const [f, r, up] = basis(view);
      u.F.value.copy(f);
      u.R.value.copy(r);
      u.U.value.copy(up);
      u.aspect.value = w / h;
      u.halfV.value = (view.fov * Math.PI) / 360;
      u.mode.value = MODE[proj] ?? 0;
      u.mapA.value = cur?.tex ?? this.blank;
      u.hasA.value = cur ? 1 : 0;
      u.encA.value = cur?.video ? 1 : 0;
      u.encB.value = prev?.video ? 1 : 0;
      u.mapB.value = prev?.tex ?? this.blank;
      u.hasB.value = prev && mix < 1 ? 1 : 0;
      u.mixAB.value = prev ? mix : 1;
      renderer.setRenderTarget(null);
      renderer.setClearColor(0x000000, 1);
      renderer.render(this.flat, this.flatCam);
      return;
    }
    const [a, b] = this.spheres;
    // The place being left is drawn first, the new one over it.
    a.visible = !!prev && mix < 1;
    if (prev) {
      a.material.map = prev.tex;
      a.material.opacity = 1;
      a.material.needsUpdate = a.material.map !== prev.tex || a.material.needsUpdate;
    }
    b.visible = !!cur;
    if (cur) {
      if (b.material.map !== cur.tex) {
        b.material.map = cur.tex;
        b.material.needsUpdate = true;
      }
      b.material.opacity = prev ? mix : 1;
    }
    this.aim(view, w, h, 'rectilinear');
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 1);
    renderer.render(this.scene, this.camera);
  }

  /** Sets the view for a w × h picture (and points the VR camera). */
  aim(view: TourView, w: number, h: number, proj: TourProjection = 'rectilinear') {
    this.last = { view: { ...view }, w, h, proj };
    this.camera.aspect = w / h;
    this.camera.fov = Math.min(170, view.fov);
    this.camera.updateProjectionMatrix();
    this.camera.position.set(0, 0, 0);
    this.camera.lookAt(dirOf(view.pan, view.tilt));
    this.camera.updateMatrixWorld();
  }

  /** Where a direction lands on a w × h picture of the last view drawn (null: behind or off). */
  project(pan: number, tilt: number, w: number, h: number): [number, number] | null {
    const { view, proj } = this.last;
    const [f, r, u] = basis(view);
    const d = dirOf(pan, tilt);
    const z = d.dot(f), x = d.dot(r), y = d.dot(u);
    const rho = rhoOf(Math.acos(Math.max(-1, Math.min(1, z))), (view.fov * Math.PI) / 360, proj);
    if (rho === null) return null;
    const l = Math.hypot(x, y);
    const cx = l > 1e-9 ? x / l : 0, cy = l > 1e-9 ? y / l : 0;
    return [w / 2 + cx * rho * (h / 2), h / 2 - cy * rho * (h / 2)];
  }

  /** The direction (pan, tilt) under a point of a w × h picture of the last view drawn. */
  unproject(x: number, y: number, w: number, h: number): [number, number] {
    const { view, proj } = this.last;
    const [f, r, u] = basis(view);
    const px = (x - w / 2) / (h / 2), py = (h / 2 - y) / (h / 2);
    const rho = Math.hypot(px, py);
    const th = Math.min(Math.PI, thetaOf(rho, (view.fov * Math.PI) / 360, proj));
    const cx = rho > 1e-9 ? px / rho : 0, cy = rho > 1e-9 ? py / rho : 0;
    const d = f.multiplyScalar(Math.cos(th)).add(r.multiplyScalar(Math.sin(th) * cx)).add(u.multiplyScalar(Math.sin(th) * cy));
    return panTiltOf(d);
  }

  /** A video panorama's element (exports seek it). */
  video(asset: string): HTMLVideoElement | null {
    return this.panos.get(asset)?.video ?? null;
  }

  ready(asset: string): boolean {
    return !!this.pano(asset)?.ready;
  }

  /** A loaded panorama's picture (for thumbnails). */
  image(asset: string): (CanvasImageSource & { width: number; height: number }) | null {
    return this.pano(asset)?.image ?? null;
  }

  /** Plays the videos of these panoramas and pauses the others. */
  playing(assets: string[]) {
    for (const [id, p] of this.panos) {
      if (!p.video) continue;
      if (assets.includes(id)) {
        if (p.video.paused) void p.video.play().catch(() => {});
      } else if (!p.video.paused) p.video.pause();
    }
  }

  dispose() {
    this.quad?.geometry.dispose();
    this.quad?.material.dispose();
    this.blank.dispose();
    for (const p of this.panos.values()) {
      p.tex.dispose();
      if (p.video) {
        p.video.pause();
        p.video.removeAttribute('src');
        p.video.load();
      }
    }
    this.panos.clear();
    for (const s of this.spheres) {
      s.geometry.dispose();
      s.material.dispose();
    }
  }
}
