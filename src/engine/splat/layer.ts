// Gaussian splats in exhibits: a place or an object captured from photos or video (3DGS PLY, SPZ, SPLAT, KSPLAT,
// SOG — from OpenLift Studio and other capture tools), drawn by Spark (MIT) into the layer's picture, turned by a
// finger or by itself. A 4D sequence (OpenLift's sequence.json, one splat per time step) plays its frames.

import * as THREE from 'three';
import type { Layer } from '../../shared/model';
import { RenderedLayer } from '../layers/science';
import type { Frame, Host } from '../layers/base';

type Spark = typeof import('@sparkjsdev/spark');
type Mesh = InstanceType<Spark['SplatMesh']>;

/** Turns a file's "up" into ours (+Y). */
export function upQuaternion(up: string): THREE.Quaternion {
  const q = new THREE.Quaternion();
  const X = new THREE.Vector3(1, 0, 0);
  if (up === '-y') q.setFromAxisAngle(X, Math.PI);
  else if (up === '+z') q.setFromAxisAngle(X, -Math.PI / 2);
  else if (up === '-z') q.setFromAxisAngle(X, Math.PI / 2);
  return q;
}

/** "+Y", "-Y", "COLMAP (-Y)", "+Z" … → '+y' | '-y' | '+z' | '-z' ('' when unknown). */
export function normaliseUp(text: string | undefined): string {
  const m = /([+-])\s*([xyz])/i.exec(text ?? '');
  return m ? `${m[1]}${m[2].toLowerCase()}` : '';
}

export class SplatLayer extends RenderedLayer {
  interactive = true;
  private lib: Spark | null = null;
  private spark: InstanceType<Spark['SparkRenderer']> | null = null;
  private assetId = '';
  private meshes: Mesh[] = [];
  private turn = new THREE.Group();
  private orient = new THREE.Group();
  private radius = 1;
  private fps = 15;
  private gen = 0;
  private pitchSet = '';
  /** For tests and the inspector: splats loaded, frames, and what went wrong. */
  info = { splats: 0, frames: 0, frame: 0, error: '', ready: false };

  constructor(layer: Layer, host: Host) {
    super(layer, host);
    this.turn.add(this.orient);
    this.scene3.add(this.turn);
    void import('@sparkjsdev/spark').then((m) => {
      this.lib = m;
      this.spark = new m.SparkRenderer({ renderer: this.host.renderer });
      this.scene3.add(this.spark);
      this.assetId = ''; // (re)load now that the renderer is here
    }).catch((e) => (this.info.error = String(e)));
  }

  private clear() {
    for (const m of this.meshes) {
      this.orient.remove(m);
      m.dispose();
    }
    this.meshes = [];
    this.info = { splats: 0, frames: 0, frame: 0, error: '', ready: false };
  }

  /** Centre and size from the splats' centres: the middle 90 % (stray splats far away do not count). */
  private frame(m: Mesh) {
    const xs: number[] = [], ys: number[] = [], zs: number[] = [];
    const n = m.packedSplats?.numSplats ?? 0;
    const every = Math.max(1, Math.floor(n / 20000));
    let i = 0;
    m.packedSplats?.forEachSplat((_k: number, c: THREE.Vector3) => {
      if (i++ % every === 0) {
        xs.push(c.x);
        ys.push(c.y);
        zs.push(c.z);
      }
    });
    if (!xs.length) {
      const box = m.getBoundingBox(true);
      const s = box.getBoundingSphere(new THREE.Sphere());
      return { center: s.center, radius: s.radius || 1 };
    }
    const mid = (a: number[]) => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];
    const center = new THREE.Vector3(mid(xs), mid(ys), mid(zs));
    const d = xs.map((x, k) => Math.hypot(x - center.x, ys[k] - center.y, zs[k] - center.z)).sort((p, q) => p - q);
    return { center, radius: d[Math.floor(d.length * 0.9)] || 1 };
  }

  private async load(id: string) {
    const gen = ++this.gen;
    this.clear();
    const lib = this.lib;
    const a = this.host.assets.asset(id);
    if (!lib || !a) return;
    const url = this.host.assets.url(id);
    try {
      const make = async (src: string, name: string) => {
        const m = new lib.SplatMesh({ url: src, fileName: name });
        await m.initialized;
        return m;
      };
      if (/sequence\.json$/i.test(a.path)) {
        // A 4D splat: frames load one after another; the first shows as soon as it is there.
        const seq = await (await fetch(url)).json();
        const base = url.slice(0, url.lastIndexOf('/') + 1);
        const names: string[] = Array.isArray(seq.frames) ? seq.frames : [];
        this.fps = Number(seq.fps) || a.fps || 15;
        this.info.frames = names.length;
        for (const [k, name] of names.entries()) {
          const m = await make(base + name, name);
          if (gen !== this.gen) return m.dispose();
          if (k === 0) this.centre(m);
          m.position.copy(this.meshes[0]?.position ?? m.position);
          m.visible = k === 0;
          this.meshes.push(m);
          this.orient.add(m);
          this.info.splats = Math.max(this.info.splats, m.packedSplats?.numSplats ?? 0);
          this.info.ready = true;
        }
      } else {
        const m = await make(url, a.name);
        if (gen !== this.gen) return m.dispose();
        this.centre(m);
        this.meshes.push(m);
        this.orient.add(m);
        this.info.frames = 1;
        this.info.splats = m.packedSplats?.numSplats ?? 0;
        this.info.ready = true;
      }
    } catch (e) {
      if (gen === this.gen) this.info.error = (e as Error).message ?? String(e);
    }
  }

  private centre(m: Mesh) {
    const { center, radius } = this.frame(m);
    m.position.copy(center).multiplyScalar(-1);
    this.radius = radius;
  }

  update(f: Frame) {
    const p = this.layer.props;
    if (this.lib && p.asset !== this.assetId) {
      this.assetId = p.asset;
      if (p.asset) void this.load(p.asset);
      else this.clear();
    }
    const a = this.host.assets.asset(p.asset);
    const up = p.up && p.up !== 'auto' ? p.up : normaliseUp(a?.up) || '-y';
    this.orient.quaternion.copy(upQuaternion(up));
    const pitch = `${p.pitch ?? 12}`;
    if (pitch !== this.pitchSet) {
      this.pitchSet = pitch;
      this.pitch = ((p.pitch ?? 12) * Math.PI) / 180;
    }
    if (!f.editing && f.t - this.lastInteract > 4000) this.yaw += (((p.autoRotate ?? 8) * Math.PI) / 180) * f.dt;
    this.turn.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    // 4D: the frame for this moment.
    if (this.meshes.length > 1) {
      const k = p.play === false ? 0 : Math.floor((f.t / 1000) * this.fps) % this.meshes.length;
      this.meshes.forEach((m, i) => (m.visible = i === k));
      this.info.frame = k;
    }
    this.camera.fov = p.fov ?? 50;
    const d = (this.radius / Math.sin((this.camera.fov * Math.PI) / 360)) * 1.1 / Math.max(0.05, p.zoom ?? 1);
    this.camera.position.set(0, 0, d);
    this.camera.near = Math.max(0.001, d / 200);
    this.camera.far = d * 20;
    this.camera.lookAt(0, 0, 0);
    this.renderScene(f);
  }

  dispose() {
    this.gen++;
    this.clear();
    this.spark?.dispose?.();
    super.dispose();
  }
}
