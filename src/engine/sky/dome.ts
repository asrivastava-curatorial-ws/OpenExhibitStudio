// Fulldome masters (fisheye, the front at the bottom): a 360° picture or video through the panorama projection,
// a 3D model scene seen from inside (a cube camera, then a fisheye of it; the scene's own camera and animation
// carry a fly-through), and a sky in its dome view. Frames for dome video export.

import * as THREE from 'three';
import type { Dome, Exhibit, Sky } from '../../shared/model';
import { TourScene } from '../tour/scene';
import { SkyPlayer } from './player';
import type { FrameSource } from '../anim/movie';

const VERT = `
varying vec2 vP;
void main() { vP = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const FRAG = `
varying vec2 vP;
uniform samplerCube uCube;
uniform vec3 uF;
uniform vec3 uR;
uniform vec3 uU;
uniform float uHalf;
void main() {
  float r = length(vP);
  vec2 q = r > 1e-6 ? vP / r : vec2(0.0);
  float th = min(r * uHalf, 3.14159);
  vec3 d = cos(th) * uF + sin(th) * (q.x * uR + q.y * uU);
  gl_FragColor = textureCube(uCube, d);
  #include <colorspace_fragment>
}
`;

/** The dome's forward (its zenith, tilted towards the front), right and up for a front direction `turn` (degrees,
 *  0 looks along −z) in a y-up world. */
export function domeBasis(tiltDeg: number, turnDeg: number): [THREE.Vector3, THREE.Vector3, THREE.Vector3] {
  const t = (tiltDeg * Math.PI) / 180, a = (turnDeg * Math.PI) / 180;
  const fwd = new THREE.Vector3(Math.sin(a), 0, -Math.cos(a));
  const up = new THREE.Vector3(0, 1, 0);
  const F = up.clone().multiplyScalar(Math.cos(t)).addScaledVector(fwd, Math.sin(t));
  const U = fwd.clone().multiplyScalar(-Math.cos(t)).addScaledVector(up, Math.sin(t));
  const R = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
  return [F, R, U];
}

/** A 3D model scene seen from inside, as a dome master. */
export class DomeModel {
  readonly scene = new THREE.Scene();
  private cubeRT: THREE.WebGLCubeRenderTarget;
  private cubeCam: THREE.CubeCamera;
  private flat = new THREE.Scene();
  private flatCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private root: THREE.Object3D | null = null;
  private camera: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private loadedKey = '';
  private envDone = false;
  error = '';

  constructor(size = 1024) {
    this.cubeRT = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    this.cubeCam = new THREE.CubeCamera(0.05, 5000, this.cubeRT);
    this.scene.add(this.cubeCam);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(4, 8, 3);
    this.scene.add(sun);
    this.scene.background = new THREE.Color(0x05070d);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false,
      uniforms: { uCube: { value: this.cubeRT.texture }, uF: { value: new THREE.Vector3() }, uR: { value: new THREE.Vector3() }, uU: { value: new THREE.Vector3() }, uHalf: { value: Math.PI / 2 } },
    }));
    this.quad.frustumCulled = false;
    this.flat.add(this.quad);
  }

  /** Loads the model (once per url). */
  async load(url: string, name: string, animation?: string, cameraName?: string) {
    const key = `${url}|${animation ?? ''}|${cameraName ?? ''}`;
    if (key === this.loadedKey) return;
    this.loadedKey = key;
    try {
      const { loadModel } = await import('../models');
      const obj = await loadModel(url, name);
      if (this.loadedKey !== key) return;
      if (this.root) this.scene.remove(this.root);
      this.root = obj;
      this.scene.add(obj);
      this.camera = null;
      obj.traverse((o) => {
        if ((o as THREE.Camera).isCamera && (!this.camera || o.name === cameraName)) this.camera = o;
      });
      const clips = obj.animations ?? [];
      this.mixer = clips.length ? new THREE.AnimationMixer(obj) : null;
      if (this.mixer) {
        const want = clips.filter((c) => !animation || c.name === animation);
        for (const c of want.length ? want : clips) this.mixer.clipAction(c).play();
      }
      this.error = '';
    } catch (e) {
      this.error = (e as Error).message;
    }
  }

  get loaded(): boolean {
    return !!this.root;
  }

  /** Moves the scene's animation to `t` seconds (exports) or on by `dt`. */
  advance(dt: number) {
    this.mixer?.update(dt);
  }

  seek(t: number) {
    if (this.mixer) this.mixer.setTime(t);
  }

  /** Draws the dome master (size × size) into the renderer's canvas. */
  render(r: THREE.WebGLRenderer, size: number, dome: Dome, turn: number) {
    if (!this.envDone) {
      this.envDone = true;
      import('three/examples/jsm/environments/RoomEnvironment.js').then(({ RoomEnvironment }) => {
        const pm = new THREE.PMREMGenerator(r);
        this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
        pm.dispose();
      }).catch(() => {});
    }
    const pos = new THREE.Vector3(...(dome.eye ?? [0, 1.6, 0]));
    let baseTurn = 0;
    if (this.camera) {
      this.camera.updateWorldMatrix(true, false);
      pos.setFromMatrixPosition(this.camera.matrixWorld);
      // The camera's heading becomes the dome's front.
      const dir = new THREE.Vector3(0, 0, -1).transformDirection(this.camera.matrixWorld);
      baseTurn = (Math.atan2(dir.x, -dir.z) * 180) / Math.PI;
    }
    this.cubeCam.position.copy(pos);
    this.cubeCam.update(r, this.scene);
    const [F, R, U] = domeBasis(dome.tilt, baseTurn + turn);
    const u = this.quad.material.uniforms;
    u.uF.value.copy(F);
    u.uR.value.copy(R);
    u.uU.value.copy(U);
    u.uHalf.value = (dome.fov * Math.PI) / 360;
    const s = r.getSize(new THREE.Vector2());
    if (s.x !== size || s.y !== size) r.setSize(size, size, false);
    r.setRenderTarget(null);
    r.render(this.flat, this.flatCam);
  }

  dispose() {
    this.cubeRT.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}

/** Draws any dome (sky, panorama or model) as a master on a 2D canvas, with the circle mask. */
export class DomeView {
  private tour: TourScene | null = null;
  private model: DomeModel | null = null;
  private sky: SkyPlayer | null = null;
  private skySig = '';
  private t0 = -1;

  constructor(private exhibit: () => Exhibit | null, private url: (asset: string) => string | null, private image?: (asset: string) => HTMLImageElement | null) {}

  /** The sky with the dome's view. */
  private domeSky(sky: Sky, d: Dome): Sky {
    return { ...sky, dome: { on: true, fov: d.fov, tilt: d.tilt, front: (sky.dome.front ?? 180) + d.turn } };
  }

  /** Draws the dome at `t` seconds (spin; exports pass their own time). */
  draw(ctx: CanvasRenderingContext2D, size: number, d: Dome, renderer: THREE.WebGLRenderer, t: number, realMs?: number) {
    const ex = this.exhibit();
    const turn = d.turn + (d.spin || 0) * t;
    ctx.save();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    const src = d.source;
    if (src.kind === 'sky') {
      const sky = ex?.skies?.find((s) => s.id === src.sky);
      if (sky) {
        const ds = this.domeSky(sky, d);
        ds.dome.front += (d.spin || 0) * t;
        const sig = JSON.stringify(sky) + d.fov + d.tilt + d.turn;
        if (!this.sky) this.sky = new SkyPlayer(ds, { image: this.image }, { interactive: false, info: false, autoplay: true });
        else if (sig !== this.skySig) this.sky.setSky(ds);
        else this.sky.sky = ds;
        this.skySig = sig;
        if (realMs !== undefined) this.sky.clockMs = realMs;
        this.sky.update(realMs);
        this.sky.draw(ctx, size, size, renderer);
      }
    } else if (src.kind === 'panorama') {
      const a = ex?.assets[src.asset];
      if (a) {
        this.tour ??= new TourScene((id) => {
          const asset = this.exhibit()?.assets[id];
          const u = asset ? this.url(id) : null;
          return u ? { url: u, video: asset!.kind === 'video' } : null;
        });
        this.tour.playing([src.asset]);
        this.tour.render(renderer, size, size, { pan: turn, tilt: 90 - d.tilt, fov: d.fov }, src.asset, null, 1, 'fisheye');
        ctx.drawImage(renderer.domElement, 0, 0, size, size);
      }
    } else if (src.kind === 'model') {
      const a = ex?.assets[src.asset];
      const u = a ? this.url(src.asset) : null;
      if (u && a) {
        this.model ??= new DomeModel(Math.min(2048, Math.max(256, Math.round(size / 2))));
        void this.model.load(u, a.name, src.animation, src.camera);
        if (this.model.loaded) {
          if (realMs !== undefined) this.model.seek(t);
          else {
            const now = performance.now() / 1000;
            this.model.advance(this.t0 < 0 ? 0 : Math.min(0.1, now - this.t0));
            this.t0 = now;
          }
          this.model.render(renderer, size, d, turn);
          ctx.drawImage(renderer.domElement, 0, 0, size, size);
        }
      }
    }
    if (d.mask) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, size, size);
    }
    ctx.restore();
  }

  /** The panorama video, if the dome shows one (exports seek it). */
  video(d: Dome): HTMLVideoElement | null {
    if (d.source.kind !== 'panorama' || !this.tour) return null;
    return this.tour.video(d.source.asset);
  }

  dispose() {
    this.tour?.dispose();
    this.model?.dispose();
    this.sky?.dispose();
  }
}

/** Dome master frames for video export: time steps of 1/fps (the sky's clock and show, the model's animation, the
 *  panorama video sought to each frame). */
export class DomeFrames implements FrameSource {
  readonly width: number;
  readonly height: number;
  readonly count: number;
  readonly background = '#000000';
  readonly transparent = false;
  private i = -1;
  private out = document.createElement('canvas');
  private start = 0;

  constructor(private view: DomeView, private dome: Dome, private renderer: () => THREE.WebGLRenderer, size: number, readonly fps: number, seconds: number) {
    this.width = this.height = size;
    this.count = Math.max(1, Math.round(seconds * fps));
    this.out.width = this.out.height = size;
    this.start = performance.now();
  }

  async next(): Promise<HTMLCanvasElement> {
    this.i++;
    const t = this.i / this.fps;
    const v = this.view.video(this.dome);
    if (v && v.duration > 0) {
      v.pause();
      const want = t % v.duration;
      if (Math.abs(v.currentTime - want) > 1e-3) {
        await new Promise<void>((res) => {
          const done = () => {
            v.removeEventListener('seeked', done);
            res();
          };
          v.addEventListener('seeked', done);
          v.currentTime = want;
          setTimeout(done, 2000);
        });
      }
    }
    const g = this.out.getContext('2d', { willReadFrequently: true })!;
    this.view.draw(g, this.width, this.dome, this.renderer(), t, this.start + t * 1000);
    return this.out;
  }

  pixels(): ImageData {
    return this.out.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, this.width, this.height);
  }

  dispose() {}
}
