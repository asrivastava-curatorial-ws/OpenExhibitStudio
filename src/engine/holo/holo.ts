// Hologram content: a 3D model (turntable, its animation) or a flat source (video, picture, camera, text, with the
// background keyed out) rendered as the views a hologram display needs, and laid out for it:
//
// * pyramid (3 or 4 faces): one view per face, each with its top pointing out (in for a screen above) and mirrored
//   across (the glass mirrors it back), cut along the diagonals; a model shows its front, sides and back;
// * Pepper's ghost: one view turned and flipped for the glass and the screen;
// * LED fan: one square view inside a circle; fan wall: one wide view over rows and columns of fans;
// * light-field quilt: many views from left to right with sheared frustums, tiled bottom-left first;
// * holographic gauze: one view on black.
//
// Every layout goes through one shader that also keeps black black (the glass and gauze show grey as a glow),
// sets contrast and brightness, adds glow, tint and scan lines.

import * as THREE from 'three';
import type { Hologram } from '../../shared/model';

export interface HoloEnv {
  /** A media URL by asset id. */
  url(asset: string): string | null;
  /** An asset's file name (the model loader goes by it). */
  name(asset: string): string;
  /** Opens a camera (shared with other layers) and its person mask. */
  camera?(device: string): { video: HTMLVideoElement; mask(): HTMLCanvasElement | null; close(): void };
}

const FOV = 30;

let shared: THREE.WebGLRenderer | null = null;

/** One offscreen renderer for every hologram of the page (their pictures are copied out after each render). */
export function holoRenderer(): THREE.WebGLRenderer {
  if (!shared) {
    shared = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: true, alpha: false, preserveDrawingBuffer: true });
    shared.outputColorSpace = THREE.SRGBColorSpace;
    shared.setPixelRatio(1);
  }
  return shared;
}

export function defaultHologram(name: string, id: string): Hologram {
  return {
    id, name,
    source: { kind: 'model', asset: '', key: 'none', clip: '*', color: '#58a6ff', text: 'Hello', font: 'JetBrains Mono' },
    transform: { scale: 1, x: 0, y: 0, rotX: 0, rotY: 0, spin: 30, elevation: 0 },
    light: { ambient: 0.35, key: 1.6, rim: 1.2, color: '#ffffff' },
    output: { kind: 'pyramid', width: 1920, height: 1080, faces: 4, gap: 0.12, inward: false, mirror: false, rotate: 0, rows: 2, cols: 3, spacing: 0.05, quiltCols: 8, quiltRows: 6, aspect: 0.75, cone: 40 },
    look: { crush: 0.06, contrast: 1.1, brightness: 0, glow: 0.3, tint: '#7fd7ff', tintAmount: 0, scanlines: 0, sparkles: 0 },
  };
}

/** Output pixels a layout really uses (a fan is square; a pyramid uses a square in the middle of the screen). */
export function outputSize(h: Hologram): [number, number] {
  const o = h.output;
  const w = Math.max(16, Math.round(o.width || 1920)), hh = Math.max(16, Math.round(o.height || 1080));
  if (o.kind === 'fan') return [Math.min(w, hh), Math.min(w, hh)];
  return [w, hh];
}

/** The name tag light-field displays read from a quilt's file name. */
export function quiltTag(h: Hologram): string {
  const o = h.output;
  return `_qs${o.quiltCols ?? 8}x${o.quiltRows ?? 6}a${Number(o.aspect ?? 0.75).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}`;
}

const KEY_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

const KEY_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D map;
uniform sampler2D mask;
uniform int mode; // 0 none, 1 green, 2 blue, 3 black, 4 person mask
uniform float encoded; // video frames come as sRGB values (three.js decodes them only in its own materials)
varying vec2 vUv;
vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((max(c, 0.0) + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  vec4 c = texture2D(map, vUv);
  if (encoded > 0.5) c.rgb = toLinear(c.rgb);
  float a = c.a;
  vec3 s = toSRGB(c.rgb);
  if (mode == 1 || mode == 2) {
    float key = mode == 1 ? s.g - max(s.r, s.b) : s.b - max(s.r, s.g);
    a *= 1.0 - smoothstep(0.08, 0.22, key);
    // Less spill on the edges.
    if (mode == 1) c.g = min(c.g, max(c.r, c.b) * 1.05); else c.b = min(c.b, max(c.r, c.g) * 1.05);
  } else if (mode == 3) {
    a *= smoothstep(0.04, 0.12, max(s.r, max(s.g, s.b)));
  } else if (mode == 4) {
    a *= texture2D(mask, vec2(vUv.x, 1.0 - vUv.y)).r;
  }
  if (a < 0.01) discard;
  gl_FragColor = vec4(c.rgb, a);
}
`;

const COMPOSE_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D t0;
uniform sampler2D t1;
uniform sampler2D t2;
uniform sampler2D t3;
uniform int arrangement; // 0 single, 1 pyramid, 2 fan, 3 fan wall, 4 quilt (passthrough), 5 Pepper's ghost
uniform vec2 outSize;
uniform int faces;
uniform float gap;    // pixels
uniform float viewPx; // a pyramid view's side, pixels
uniform bool inward;
uniform bool mirror;
uniform bool sameViews;
uniform int turns;
uniform bool flipH;
uniform bool flipV;
uniform vec2 grid;    // fan wall: columns, rows
uniform float spacing;
uniform float crush;
uniform float contrast;
uniform float brightness;
uniform float glow;
uniform vec3 tint;
uniform float tintAmount;
uniform float scanlines;
varying vec2 vUv;

vec4 view(int i, vec2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  if (sameViews || i == 0) return texture2D(t0, uv);
  if (i == 1) return texture2D(t1, uv);
  if (i == 2) return texture2D(t2, uv);
  return texture2D(t3, uv);
}

vec3 glowAt(int i, vec2 uv) {
  vec3 s = vec3(0.0);
  float r = 0.012;
  for (int k = 0; k < 8; k++) {
    float a = float(k) * 0.785398;
    s += max(view(i, uv + vec2(cos(a), sin(a)) * r).rgb - 0.25, 0.0);
  }
  return s / 8.0;
}

void main() {
  vec2 p = vUv * outSize;            // pixels, y up
  vec2 c = outSize * 0.5;
  int vi = 0;
  vec2 uv = vUv;
  bool inside = true;
  if (arrangement == 1) {
    // Screen coordinates with y down, so directions match the description in holo.ts.
    vec2 d = vec2(p.x - c.x, c.y - p.y);
    float n = float(faces);
    float sector = 6.2831853 / n;
    float ang = atan(d.y, d.x);
    float k = floor(mod(ang - 1.5707963 + sector * 0.5, 6.2831853) / sector);
    float th = 1.5707963 + k * sector;
    vec2 dir = vec2(cos(th), sin(th));
    // One reflection mirrors: across the face the picture runs so that, seen in the glass, it reads the right way.
    vec2 perp = vec2(sin(th), -cos(th));
    float r = dot(d, dir);
    float s = dot(d, perp);
    float y = (r - gap * 0.5) / viewPx;
    if (inward) y = 1.0 - y;
    float x = 0.5 + s / viewPx;
    if (mirror) x = 1.0 - x;
    uv = vec2(x, y);
    vi = int(k);
    inside = y >= 0.0 && y <= 1.0 && x >= 0.0 && x <= 1.0;
  } else if (arrangement == 2) {
    inside = length(p - c) <= min(outSize.x, outSize.y) * 0.5;
  } else if (arrangement == 3) {
    float cw = outSize.x / (grid.x + (grid.x - 1.0) * spacing);
    float ch = outSize.y / (grid.y + (grid.y - 1.0) * spacing);
    float dmt = min(cw, ch);
    vec2 cell = vec2(dmt * (1.0 + spacing));
    vec2 origin = c - 0.5 * vec2(dmt * grid.x + dmt * spacing * (grid.x - 1.0), dmt * grid.y + dmt * spacing * (grid.y - 1.0));
    vec2 q = (p - origin) / cell;
    vec2 cellIdx = floor(q);
    vec2 centre = origin + cellIdx * cell + vec2(dmt * 0.5);
    inside = cellIdx.x >= 0.0 && cellIdx.y >= 0.0 && cellIdx.x < grid.x && cellIdx.y < grid.y && length(p - centre) <= dmt * 0.5;
  } else if (arrangement == 5) {
    vec2 u = vUv - 0.5;
    for (int i = 0; i < 4; i++) if (i < turns) u = vec2(u.y, -u.x);
    if (flipH) u.x = -u.x;
    if (flipV) u.y = -u.y;
    uv = u + 0.5;
  }
  vec4 col = inside ? view(vi, uv) : vec4(0.0);
  vec3 rgb = col.rgb * col.a;
  if (glow > 0.0 && inside) rgb += glowAt(vi, uv) * glow * 2.0;
  rgb = (rgb - 0.5) * contrast + 0.5 + brightness;
  float lum = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  rgb = mix(rgb, lum * tint * 1.6, tintAmount);
  if (scanlines > 0.0) rgb *= 1.0 - scanlines * 0.6 * (0.5 + 0.5 * sin(gl_FragCoord.y * 1.5707963));
  // Black stays black: what is darker than the threshold (on the screen's scale, brightest channel) goes to black.
  float v = pow(max(max(rgb.r, max(rgb.g, rgb.b)), 0.0), 1.0 / 2.2);
  rgb *= smoothstep(crush, crush + 0.05, v);
  gl_FragColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
  #include <colorspace_fragment>
}
`;

function hexColor(s: string | undefined, d = '#ffffff'): THREE.Color {
  try {
    return new THREE.Color(s || d);
  } catch {
    return new THREE.Color(d);
  }
}

/** One hologram's content, views and layout. */
export class HoloScene {
  h: Hologram;
  readonly scene = new THREE.Scene();
  private root = new THREE.Group();
  private holder = new THREE.Group();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 100);
  private ambient = new THREE.AmbientLight(0xffffff, 0.35);
  private keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
  private rimLight = new THREE.DirectionalLight(0x9fd8ff, 1.2);
  private content: THREE.Object3D | null = null;
  private flat = false;
  private aspect = 1;
  private mixer: THREE.AnimationMixer | null = null;
  private video: HTMLVideoElement | null = null;
  private cam: ReturnType<NonNullable<HoloEnv['camera']>> | null = null;
  private maskTex: THREE.CanvasTexture | null = null;
  private keyMat: THREE.ShaderMaterial | null = null;
  private sparkles: THREE.Points | null = null;
  private sourceSig = '';
  private loading = 0;
  private targets: THREE.WebGLRenderTarget[] = [];
  private quiltTarget: THREE.WebGLRenderTarget | null = null;
  private compose: THREE.ShaderMaterial;
  private quad: THREE.Mesh;
  private quadScene = new THREE.Scene();
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  /** Shown while content loads or when there is none. */
  status = '';
  lastT = 0;

  constructor(h: Hologram, readonly env: HoloEnv) {
    this.h = h;
    this.scene.background = new THREE.Color(0x000000);
    this.root.add(this.holder);
    this.scene.add(this.root, this.ambient, this.keyLight, this.rimLight);
    this.keyLight.position.set(2, 3, 4);
    this.rimLight.position.set(-3, 2, -4);
    this.compose = new THREE.ShaderMaterial({
      uniforms: {
        t0: { value: null }, t1: { value: null }, t2: { value: null }, t3: { value: null },
        arrangement: { value: 0 }, outSize: { value: new THREE.Vector2(1, 1) }, faces: { value: 4 }, gap: { value: 0 }, viewPx: { value: 1 },
        inward: { value: false }, mirror: { value: false }, sameViews: { value: false }, turns: { value: 0 }, flipH: { value: false }, flipV: { value: false },
        grid: { value: new THREE.Vector2(1, 1) }, spacing: { value: 0 },
        crush: { value: 0.06 }, contrast: { value: 1 }, brightness: { value: 0 }, glow: { value: 0 }, tint: { value: new THREE.Color(1, 1, 1) }, tintAmount: { value: 0 }, scanlines: { value: 0 },
      },
      vertexShader: KEY_VERT,
      fragmentShader: COMPOSE_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.compose);
    this.quadScene.add(this.quad);
    this.setHologram(h);
  }

  setHologram(h: Hologram) {
    this.h = h;
    const L = h.light;
    this.ambient.intensity = L.ambient;
    this.keyLight.intensity = L.key;
    this.keyLight.color = hexColor(L.color);
    this.rimLight.intensity = L.rim;
    const sig = JSON.stringify(h.source);
    if (sig !== this.sourceSig) {
      this.sourceSig = sig;
      void this.loadSource();
    }
    this.setSparkles(h.look.sparkles);
  }

  private clearContent() {
    this.mixer?.stopAllAction();
    this.mixer = null;
    if (this.content) {
      this.holder.remove(this.content);
      this.content.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.geometry?.dispose();
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          if (mat === this.keyMat) continue;
          (mat as THREE.MeshStandardMaterial).map?.dispose();
          mat.dispose();
        }
      });
    }
    this.content = null;
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
      this.video = null;
    }
    this.cam?.close();
    this.cam = null;
    this.maskTex?.dispose();
    this.maskTex = null;
    if (this.keyMat) {
      (this.keyMat.uniforms.map.value as THREE.Texture | null)?.dispose();
      this.keyMat.dispose();
      this.keyMat = null;
    }
  }

  /** A flat picture (video, image, camera, text) on a plane, its background keyed out. */
  private flatPlane(tex: THREE.Texture, w: number, h: number, mode: number) {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    this.keyMat = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, mask: { value: this.maskTex ?? new THREE.Texture() }, mode: { value: mode }, encoded: { value: (tex as THREE.VideoTexture).isVideoTexture ? 1 : 0 } },
      vertexShader: KEY_VERT, fragmentShader: KEY_FRAG, transparent: true, side: THREE.DoubleSide, depthWrite: false,
    });
    this.aspect = w / Math.max(1, h);
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(this.aspect >= 1 ? 2 : 2 * this.aspect, this.aspect >= 1 ? 2 / this.aspect : 2), this.keyMat);
    this.content = plane;
    this.flat = true;
    this.holder.add(plane);
  }

  private async loadSource() {
    const token = ++this.loading;
    this.clearContent();
    const s = this.h.source;
    const keyMode = ({ none: 0, green: 1, blue: 2, black: 3, ai: 4 } as Record<string, number>)[s.key ?? 'none'] ?? 0;
    this.status = '';
    try {
      if (s.kind === 'model') {
        if (!s.asset) {
          this.status = 'Choose a model';
          return;
        }
        const url = this.env.url(s.asset);
        if (!url) {
          this.status = 'The model is missing';
          return;
        }
        this.status = 'Loading the model…';
        const { loadModel } = await import('../models');
        const obj = await loadModel(url, this.env.name(s.asset));
        if (token !== this.loading) return;
        // Centred, one unit in radius.
        const box = new THREE.Box3().setFromObject(obj);
        const sphere = box.getBoundingSphere(new THREE.Sphere());
        const wrap = new THREE.Group();
        obj.position.sub(sphere.center);
        wrap.add(obj);
        wrap.scale.setScalar(1 / Math.max(1e-6, sphere.radius));
        this.content = wrap;
        this.flat = false;
        this.holder.add(wrap);
        const clips = obj.animations ?? [];
        if (clips.length && s.clip) {
          this.mixer = new THREE.AnimationMixer(obj);
          const clip = s.clip === '*' ? clips[0] : clips.find((c) => c.name === s.clip) ?? clips[0];
          this.mixer.clipAction(clip).play();
        }
        this.status = '';
      } else if (s.kind === 'video') {
        const url = s.asset ? this.env.url(s.asset) : null;
        if (!url) {
          this.status = 'Choose a video';
          return;
        }
        const v = document.createElement('video');
        v.crossOrigin = 'anonymous';
        v.loop = true;
        v.muted = !s.sound;
        v.playsInline = true;
        v.src = url;
        this.video = v;
        await new Promise<void>((res) => {
          v.onloadeddata = () => res();
          v.onerror = () => res();
        });
        if (token !== this.loading) return;
        v.play().catch(() => {});
        if (keyMode === 4) this.personMask(v);
        this.flatPlane(new THREE.VideoTexture(v), v.videoWidth || 16, v.videoHeight || 9, keyMode);
      } else if (s.kind === 'image') {
        const url = s.asset ? this.env.url(s.asset) : null;
        if (!url) {
          this.status = 'Choose a picture';
          return;
        }
        const tex = await new THREE.TextureLoader().loadAsync(url);
        if (token !== this.loading) return;
        const img = tex.image as { width: number; height: number };
        this.flatPlane(tex, img.width, img.height, keyMode === 4 ? 0 : keyMode);
      } else if (s.kind === 'camera') {
        if (!this.env.camera) {
          this.status = 'No camera here';
          return;
        }
        this.cam = this.env.camera(s.camera ?? '');
        const v = this.cam.video;
        for (let i = 0; i < 100 && v.readyState < 2; i++) await new Promise((r) => setTimeout(r, 50));
        if (token !== this.loading) return;
        if (keyMode === 4) {
          this.maskTex = new THREE.CanvasTexture(document.createElement('canvas'));
          this.maskTex.flipY = false;
        }
        this.flatPlane(new THREE.VideoTexture(v), v.videoWidth || 16, v.videoHeight || 9, keyMode);
      } else {
        const c = document.createElement('canvas');
        const text = s.text || ' ';
        const lines = text.split('\n');
        const size = 160;
        const g = c.getContext('2d')!;
        const font = `700 ${size}px "${s.font || 'JetBrains Mono'}", sans-serif`;
        g.font = font;
        const w = Math.ceil(Math.max(...lines.map((l) => g.measureText(l).width)) + size * 0.5);
        c.width = Math.max(16, w);
        c.height = Math.ceil(lines.length * size * 1.2 + size * 0.4);
        g.font = font;
        g.fillStyle = s.color || '#58a6ff';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        lines.forEach((l, i) => g.fillText(l, c.width / 2, size * 0.2 + size * 1.2 * (i + 0.5)));
        this.flatPlane(new THREE.CanvasTexture(c), c.width, c.height, 0);
      }
    } catch (e) {
      if (token === this.loading) this.status = `Could not load: ${(e as Error)?.message ?? e}`;
    }
  }

  /** A video's person mask (MediaPipe), kept current while it plays. */
  private personMask(v: HTMLVideoElement) {
    void import('../layers/media').then((m) => {
      if (this.video !== v) return;
      const seg = new m.Segmenter(v);
      this.maskTex = new THREE.CanvasTexture(seg.mask);
      this.maskTex.flipY = false;
      const tick = () => {
        if (this.video !== v) {
          seg.close();
          return;
        }
        void seg.tick();
        if (this.maskTex && seg.ready) {
          (this.maskTex as any).image = seg.mask;
          this.maskTex.needsUpdate = true;
          if (this.keyMat) this.keyMat.uniforms.mask.value = this.maskTex;
        }
        requestAnimationFrame(tick);
      };
      tick();
    });
  }

  private setSparkles(amount: number) {
    const n = Math.round(Math.max(0, Math.min(1, amount || 0)) * 600);
    if (this.sparkles && (this.sparkles.geometry.getAttribute('position') as THREE.BufferAttribute).count === n) return;
    if (this.sparkles) {
      this.root.remove(this.sparkles);
      this.sparkles.geometry.dispose();
      (this.sparkles.material as THREE.Material).dispose();
      this.sparkles = null;
    }
    if (!n) return;
    const pos = new Float32Array(n * 3), seed = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      seed[i * 3] = Math.random() * Math.PI * 2;
      seed[i * 3 + 1] = 0.8 + Math.random() * 0.6;
      seed[i * 3 + 2] = Math.random() * 2 - 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.userData.seed = seed;
    this.sparkles = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xbfe9ff, size: 0.035, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.root.add(this.sparkles);
  }

  /** Where the content is at time t (seconds): spin, animation, sparkles, video frame. */
  private pose(t: number) {
    const T = this.h.transform;
    const dt = Math.max(0, Math.min(0.5, t - this.lastT));
    this.lastT = t;
    const s = Math.max(0.01, T.scale || 1);
    this.root.scale.setScalar(s);
    this.root.position.set(T.x || 0, T.y || 0, 0);
    this.holder.rotation.set(((T.rotX || 0) * Math.PI) / 180, ((T.rotY || 0) + (this.flat ? 0 : (T.spin || 0) * t)) * (Math.PI / 180), 0);
    this.mixer?.update(dt);
    if (this.cam && this.h.source.key === 'ai' && this.maskTex) {
      const m = this.cam.mask();
      if (m) {
        (this.maskTex as any).image = m;
        this.maskTex.needsUpdate = true;
        if (this.keyMat) this.keyMat.uniforms.mask.value = this.maskTex;
      }
    }
    if (this.sparkles) {
      const g = this.sparkles.geometry;
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      const seed = g.userData.seed as Float32Array;
      for (let i = 0; i < pos.count; i++) {
        const a = seed[i * 3] + t * (0.3 + (i % 7) * 0.05), r = seed[i * 3 + 1];
        const y = ((seed[i * 3 + 2] + t * 0.15 * (1 + (i % 3))) % 2 + 2) % 2 - 1;
        pos.setXYZ(i, Math.cos(a) * r, y * 1.1, Math.sin(a) * r);
      }
      pos.needsUpdate = true;
    }
  }

  /** The camera looking at the content from azimuth `az` (degrees; 0 = front). */
  private aim(az: number, aspect: number) {
    const cam = this.camera;
    cam.fov = FOV;
    cam.aspect = aspect;
    const half = (FOV * Math.PI) / 360;
    // Fit the unit sphere (or the flat picture) with a margin, whatever the view's aspect.
    let D: number;
    if (this.flat) {
      const pw = this.aspect >= 1 ? 2 : 2 * this.aspect, ph = this.aspect >= 1 ? 2 / this.aspect : 2;
      D = (1.05 * Math.max(ph / 2, pw / 2 / aspect)) / Math.tan(half);
    } else {
      const halfH = Math.min(half, Math.atan(Math.tan(half) * aspect));
      D = 1.12 / Math.sin(halfH);
    }
    const el = ((this.h.transform.elevation || 0) * Math.PI) / 180;
    const a = (az * Math.PI) / 180;
    cam.position.set(D * Math.sin(a) * Math.cos(el), D * Math.sin(el), D * Math.cos(a) * Math.cos(el));
    cam.up.set(0, 1, 0);
    cam.lookAt(0, 0, 0);
    cam.near = Math.max(0.01, D - 3);
    cam.far = D + 3;
    cam.updateProjectionMatrix();
    return D;
  }

  private target(i: number, w: number, h: number): THREE.WebGLRenderTarget {
    let t = this.targets[i];
    if (!t || t.width !== w || t.height !== h) {
      t?.dispose();
      t = new THREE.WebGLRenderTarget(w, h, { samples: 4, colorSpace: THREE.LinearSRGBColorSpace });
      this.targets[i] = t;
    }
    return t;
  }

  /** Renders the hologram at time t into the renderer's canvas (sized to the output). */
  render(r: THREE.WebGLRenderer, t: number) {
    const h = this.h;
    const o = h.output;
    const [W, H] = outputSize(h);
    if (r.domElement.width !== W || r.domElement.height !== H) r.setSize(W, H, false);
    this.pose(t);
    const u = this.compose.uniforms;
    const look = h.look;
    u.crush.value = Math.max(0, look.crush || 0);
    u.contrast.value = look.contrast ?? 1;
    u.brightness.value = look.brightness ?? 0;
    u.glow.value = look.glow ?? 0;
    u.tint.value = hexColor(look.tint, '#7fd7ff');
    u.tintAmount.value = look.tintAmount ?? 0;
    u.scanlines.value = look.scanlines ?? 0;
    u.outSize.value.set(W, H);
    u.sameViews.value = false;
    const renderView = (i: number, az: number, w: number, hh: number) => {
      const tg = this.target(i, w, hh);
      this.aim(az, w / hh);
      r.setRenderTarget(tg);
      r.render(this.scene, this.camera);
      return tg.texture;
    };
    if (o.kind === 'pyramid') {
      const n = o.faces === 3 ? 3 : 4;
      const gap = Math.max(0, Math.min(0.8, o.gap ?? 0.12)) * Math.min(W, H);
      const side = Math.min(W, H);
      // Each view is a square reaching from the middle gap to the edge of the screen's square.
      const view = Math.max(8, (side - gap) / 2);
      const px = Math.min(1024, Math.round(view));
      const step = 360 / n;
      if (this.flat) {
        u.t0.value = renderView(0, 0, px, px);
        u.sameViews.value = true;
      } else {
        // Face k (k = 0 the bottom of the screen, then going round) shows the content from its side.
        for (let k = 0; k < n; k++) (u as any)[`t${k}`].value = renderView(k, -k * step, px, px);
      }
      u.arrangement.value = 1;
      u.faces.value = n;
      u.gap.value = gap;
      u.viewPx.value = view;
      u.inward.value = !!o.inward;
      u.mirror.value = !!o.mirror;
    } else if (o.kind === 'quilt') {
      const cols = Math.max(1, Math.round(o.quiltCols ?? 8)), rows = Math.max(1, Math.round(o.quiltRows ?? 6));
      const tw = Math.floor(W / cols), th = Math.floor(H / rows);
      let qt = this.quiltTarget;
      if (!qt || qt.width !== W || qt.height !== H) {
        qt?.dispose();
        qt = this.quiltTarget = new THREE.WebGLRenderTarget(W, H, { colorSpace: THREE.LinearSRGBColorSpace });
      }
      const n = cols * rows;
      const aspect = o.aspect ?? 0.75;
      const cone = ((o.cone ?? 40) * Math.PI) / 180;
      r.setRenderTarget(qt);
      r.setScissorTest(true);
      r.setClearColor(0x000000, 1);
      r.clear();
      for (let i = 0; i < n; i++) {
        const D = this.aim(0, aspect);
        const size = D * Math.tan((FOV * Math.PI) / 360);
        const ox = (n > 1 ? i / (n - 1) - 0.5 : 0) * 2 * D * Math.tan(cone / 2);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
        this.camera.position.addScaledVector(right, ox);
        this.camera.updateMatrixWorld();
        this.camera.projectionMatrix.elements[8] = -ox / (size * aspect);
        this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
        const col = i % cols, row = Math.floor(i / cols);
        r.setViewport(col * tw, row * th, tw, th);
        r.setScissor(col * tw, row * th, tw, th);
        r.render(this.scene, this.camera);
      }
      r.setScissorTest(false);
      r.setViewport(0, 0, W, H);
      u.t0.value = qt.texture;
      u.arrangement.value = 4;
      u.glow.value = 0;
    } else {
      const aspect = o.kind === 'fan' ? 1 : W / H;
      const longest = Math.min(1600, Math.max(W, H));
      const vw = aspect >= 1 ? longest : Math.round(longest * aspect), vh = aspect >= 1 ? Math.round(longest / aspect) : longest;
      u.t0.value = renderView(0, 0, Math.max(8, vw), Math.max(8, vh));
      u.arrangement.value = o.kind === 'fan' ? 2 : o.kind === 'fanwall' ? 3 : o.kind === 'pepper' ? 5 : 0;
      u.turns.value = Math.round((o.rotate ?? 0) / 90) % 4;
      u.flipH.value = !!o.flipH;
      u.flipV.value = !!o.flipV;
      u.grid.value.set(Math.max(1, o.cols ?? 3), Math.max(1, o.rows ?? 2));
      u.spacing.value = Math.max(0, o.spacing ?? 0.05);
    }
    r.setRenderTarget(null);
    r.setViewport(0, 0, W, H);
    r.render(this.quadScene, this.quadCam);
  }

  /** Where every fan of a fan wall is in the output (pixels, y down): its square. */
  fanSquares(): { x: number; y: number; d: number }[] {
    const o = this.h.output;
    const [W, H] = outputSize(this.h);
    const cols = Math.max(1, o.cols ?? 3), rows = Math.max(1, o.rows ?? 2), sp = Math.max(0, o.spacing ?? 0.05);
    const d = Math.min(W / (cols + (cols - 1) * sp), H / (rows + (rows - 1) * sp));
    const ox = (W - (d * cols + d * sp * (cols - 1))) / 2, oy = (H - (d * rows + d * sp * (rows - 1))) / 2;
    const out: { x: number; y: number; d: number }[] = [];
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) out.push({ x: ox + col * d * (1 + sp), y: oy + row * d * (1 + sp), d });
    return out;
  }

  /** The video, if the content is one (exports step through it). */
  get videoElement(): HTMLVideoElement | null {
    return this.video;
  }

  /** Animation clips of a loaded model. */
  clips(): string[] {
    let names: string[] = [];
    this.content?.traverse((o) => {
      if (o.animations?.length) names = o.animations.map((c) => c.name);
    });
    return names;
  }

  dispose() {
    this.loading++;
    this.clearContent();
    for (const t of this.targets) t?.dispose();
    this.quiltTarget?.dispose();
    this.compose.dispose();
    this.quad.geometry.dispose();
    if (this.sparkles) {
      this.sparkles.geometry.dispose();
      (this.sparkles.material as THREE.Material).dispose();
    }
  }
}
