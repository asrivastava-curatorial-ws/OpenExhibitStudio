// Little turntable previews of geometry, materials and 3D components for operator tiles.

import * as THREE from 'three';
import type { SourceFrame } from '../../engine/live/sources';

/** A picture target for one tile's preview. */
export function previewTarget(): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(192, 144, { samples: 4, type: THREE.HalfFloatType });
}

export class TurntableRenderer {
  private scene = new THREE.Scene();
  private cam = new THREE.PerspectiveCamera(40, 192 / 144, 0.01, 1000);
  private holder = new THREE.Group();
  private sphere = new THREE.SphereGeometry(0.8, 48, 32);
  private mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material> = new THREE.Mesh(this.sphere, new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.5 }));
  private wire = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x58a6ff }));
  private dots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0x58a6ff, size: 3, sizeAttenuation: false }));

  constructor() {
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x223, 1.6));
    const d = new THREE.DirectionalLight(0xffffff, 1.6);
    d.position.set(2, 3, 4);
    this.scene.add(d, this.holder);
  }

  /** Renders a geometry (fitted), a material on a sphere, or an object, turning slowly. */
  render(r: THREE.WebGLRenderer, what: { geo?: THREE.BufferGeometry | null; mat?: THREE.Material | null; obj?: THREE.Object3D | null }, t: number, target: THREE.WebGLRenderTarget): SourceFrame | null {
    this.holder.clear();
    let box: THREE.Box3 | null = null;
    if (what.geo) {
      // Again when points move (Noise, Particles …).
      const pv = (what.geo.attributes.position as THREE.BufferAttribute | undefined)?.version ?? 0;
      if (!what.geo.boundingBox || what.geo.userData.boxOf !== pv) {
        what.geo.computeBoundingBox();
        what.geo.userData.boxOf = pv;
      }
      box = what.geo.boundingBox!.clone();
      if (box.isEmpty()) box.set(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
      // Points only (particles, scattered points, a path): shown as dots.
      if (what.geo.userData.points) {
        this.dots.geometry = what.geo;
        this.holder.add(this.dots);
      } else {
        this.mesh.geometry = what.geo;
        this.mesh.material = what.mat ?? new THREE.MeshNormalMaterial();
        this.holder.add(this.mesh);
      }
    } else if (what.mat) {
      this.mesh.geometry = this.sphere;
      this.mesh.material = what.mat;
      this.holder.add(this.mesh);
      box = new THREE.Box3(new THREE.Vector3(-0.8, -0.8, -0.8), new THREE.Vector3(0.8, 0.8, 0.8));
    } else if (what.obj && !(what.obj as THREE.Camera).isCamera && !(what.obj as THREE.Light).isLight) {
      const parent = what.obj.parent;
      const clone = what.obj.clone();
      this.holder.add(clone);
      box = new THREE.Box3().setFromObject(clone);
      void parent;
    } else return null;
    const size = box.getSize(new THREE.Vector3()).length() || 1;
    const center = box.getCenter(new THREE.Vector3());
    const a = t * 0.6;
    this.cam.position.set(center.x + Math.sin(a) * size * 1.4, center.y + size * 0.5, center.z + Math.cos(a) * size * 1.4);
    this.cam.lookAt(center);
    this.cam.near = size / 100;
    this.cam.far = size * 20;
    this.cam.updateProjectionMatrix();
    const prev = r.getRenderTarget();
    r.setRenderTarget(target);
    r.setClearColor(0x0d1117, 1);
    r.clear();
    r.render(this.scene, this.cam);
    r.setRenderTarget(prev);
    this.holder.clear();
    return { tex: target.texture, flip: false, w: 192, h: 144 };
  }

  dispose() {
    this.sphere.dispose();
    this.wire.geometry.dispose();
  }
}
