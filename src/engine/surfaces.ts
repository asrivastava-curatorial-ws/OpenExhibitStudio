// 3D mapping: a virtual projector renders the physical surface (plane, cylinder, sphere, dome, room
// box or imported mesh) textured with its screen's content, and also writes each pixel's world
// position, which the output pass uses to blend with every other projector lighting that point.

import * as THREE from 'three';
import type { Projector, Surface, Vec3 } from '../shared/model';

const deg = Math.PI / 180;

export function surfaceMatrix(s: Surface): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  const e = new THREE.Euler(s.rotation[0] * deg, s.rotation[1] * deg, s.rotation[2] * deg, 'YXZ');
  m.compose(new THREE.Vector3(...s.position), new THREE.Quaternion().setFromEuler(e), new THREE.Vector3(1, 1, 1));
  return m;
}

/** Geometry of a surface in its local frame (metres). UVs follow the screen's content. */
export function surfaceGeometry(s: Surface, mesh?: THREE.BufferGeometry | null): THREE.BufferGeometry {
  switch (s.shape) {
    case 'plane': return new THREE.PlaneGeometry(s.width, s.height, 32, 32);
    case 'cylinder': {
      const arc = Math.min(360, Math.max(1, s.arc)) * deg;
      // Centred on −Z (in front of a viewer at the centre).
      const g = new THREE.CylinderGeometry(s.radius, s.radius, s.height, Math.max(32, Math.round(arc / deg)), 8, true, Math.PI - arc / 2, arc);
      if (s.side === 'inside') flipU(g);
      return g;
    }
    case 'sphere': return new THREE.SphereGeometry(s.radius, 160, 80);
    case 'dome': return new THREE.SphereGeometry(s.radius, 160, 64, 0, Math.PI * 2, 0, (Math.min(220, Math.max(10, s.arc)) / 2) * deg);
    case 'box': return boxFaces(s);
    case 'mesh': return mesh ?? new THREE.PlaneGeometry(s.width, s.height);
  }
}

function flipU(g: THREE.BufferGeometry) {
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
  uv.needsUpdate = true;
}

/** Room walls facing inward; each face gets a sixth of the content strip for uv mapping. */
function boxFaces(s: Surface): THREE.BufferGeometry {
  const { width: w, height: h, depth: d } = s;
  const faces: [THREE.Vector3, THREE.Euler, number, number][] = [
    [new THREE.Vector3(0, 0, -d / 2), new THREE.Euler(0, 0, 0), w, h], // front
    [new THREE.Vector3(w / 2, 0, 0), new THREE.Euler(0, -Math.PI / 2, 0), d, h], // right
    [new THREE.Vector3(0, 0, d / 2), new THREE.Euler(0, Math.PI, 0), w, h], // back
    [new THREE.Vector3(-w / 2, 0, 0), new THREE.Euler(0, Math.PI / 2, 0), d, h], // left
    [new THREE.Vector3(0, -h / 2, 0), new THREE.Euler(-Math.PI / 2, 0, 0), w, d], // floor
    [new THREE.Vector3(0, h / 2, 0), new THREE.Euler(Math.PI / 2, 0, 0), w, d], // ceiling
  ];
  const parts: THREE.BufferGeometry[] = [];
  faces.forEach(([pos, rot, fw, fh], i) => {
    if (s.faces?.[i] === false) return;
    const g = new THREE.PlaneGeometry(fw, fh, 16, 16);
    const uv = g.getAttribute('uv') as THREE.BufferAttribute;
    for (let k = 0; k < uv.count; k++) uv.setX(k, (i + uv.getX(k)) / 6);
    g.applyMatrix4(new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromEuler(rot), new THREE.Vector3(1, 1, 1)));
    parts.push(g);
  });
  return merge(parts);
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  let base = 0;
  for (const g of parts) {
    const p = g.getAttribute('position'), u = g.getAttribute('uv');
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      uv.push(u.getX(i), u.getY(i));
    }
    const index = g.getIndex()!;
    for (let i = 0; i < index.count; i++) idx.push(index.getX(i) + base);
    base += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  out.setIndex(idx);
  return out;
}

/** Perspective camera for a projector: throw ratio sets the width; lens shift moves the image. */
export function projectorCamera(p: Projector, aspect: number, cam = new THREE.PerspectiveCamera()): THREE.PerspectiveCamera {
  const fovH = 2 * Math.atan(1 / (2 * Math.max(0.05, p.throw)));
  cam.fov = (2 * Math.atan(Math.tan(fovH / 2) / aspect)) / deg;
  cam.aspect = aspect;
  cam.near = 0.02;
  cam.far = 200;
  cam.position.set(...p.position);
  cam.up.set(...(p.up ?? [0, 1, 0]));
  cam.lookAt(new THREE.Vector3(...p.target));
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  cam.projectionMatrix.elements[8] = 2 * (p.shift?.[0] ?? 0);
  cam.projectionMatrix.elements[9] = 2 * (p.shift?.[1] ?? 0);
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
  return cam;
}

export function viewProjection(p: Projector, aspect: number): THREE.Matrix4 {
  const cam = projectorCamera(p, aspect);
  return new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
}

const VERT = /* glsl */ `
in vec3 position;
in vec2 uv;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
out vec2 vUv;
out vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
in vec3 vWorld;
uniform sampler2D content;
uniform int mapping;       // 0 uv, 1 equirect, 2 fisheye
uniform vec3 viewer;
uniform mat3 localInv;     // world → surface local rotation
uniform float fisheyeFov;  // degrees covered by the dome master circle
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outPos;
const float PI = 3.14159265359;
void main() {
  vec2 uv = vUv;
  if (mapping == 1) {
    vec3 d = normalize(vWorld - viewer);
    float lon = atan(d.x, -d.z);
    float lat = asin(clamp(d.y, -1.0, 1.0));
    uv = vec2(0.5 + lon / (2.0 * PI), 0.5 + lat / PI);
  } else if (mapping == 2) {
    vec3 d = localInv * normalize(vWorld - viewer);
    float zen = acos(clamp(d.y, -1.0, 1.0));
    float az = atan(d.x, -d.z);
    float r = zen / radians(fisheyeFov) ;
    uv = vec2(0.5 + r * sin(az), 0.5 + r * cos(az));
    uv.y = 1.0 - uv.y;
  }
  outColor = vec4(texture(content, uv).rgb, 1.0);
  outPos = vec4(vWorld, 1.0);
}`;

/** One projector's view of its surface, rendered into colour + world position targets. */
export class ProjectorRig {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera();
  target: THREE.WebGLRenderTarget;
  mesh: THREE.Mesh;
  material: THREE.RawShaderMaterial;
  private key = '';

  constructor(w: number, h: number, floatOk: boolean) {
    this.target = new THREE.WebGLRenderTarget(w, h, { count: 2, type: floatOk ? THREE.FloatType : THREE.HalfFloatType, depthBuffer: true });
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
      uniforms: { content: { value: null }, mapping: { value: 0 }, viewer: { value: new THREE.Vector3() }, localInv: { value: new THREE.Matrix3() }, fisheyeFov: { value: 180 } },
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  /** Rebuilds geometry when the surface changes. */
  setSurface(s: Surface, viewer: Vec3, mesh?: THREE.BufferGeometry | null) {
    const key = JSON.stringify(s) + (mesh ? mesh.uuid : '');
    if (key !== this.key) {
      this.key = key;
      if (this.mesh.geometry !== mesh) this.mesh.geometry.dispose();
      this.mesh.geometry = surfaceGeometry(s, mesh);
      const m = surfaceMatrix(s);
      if (s.shape === 'mesh') m.multiply(new THREE.Matrix4().makeScale(s.width || 1, s.width || 1, s.width || 1));
      this.mesh.matrixAutoUpdate = false;
      this.mesh.matrix.copy(m);
      this.mesh.matrixWorld.copy(m);
    }
    const u = this.material.uniforms;
    u.mapping.value = s.content.mapping === 'equirect' ? 1 : s.content.mapping === 'fisheye' ? 2 : 0;
    u.viewer.value.set(...(s.shape === 'dome' ? s.position : viewer));
    const rot = new THREE.Matrix3().setFromMatrix4(surfaceMatrix(s));
    u.localInv.value.copy(rot).invert();
    u.fisheyeFov.value = Math.max(10, s.arc || 180);
  }

  render(renderer: THREE.WebGLRenderer, projector: Projector, w: number, h: number, content: THREE.Texture) {
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
    projectorCamera(projector, w / h, this.camera);
    this.material.uniforms.content.value = content;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(prev);
  }

  dispose() {
    this.target.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

/** Facing information used by the blend pass to ignore projectors behind a surface. */
export function surfaceShapeCode(s: Surface | undefined): number {
  if (!s) return 0;
  return { plane: 1, cylinder: 2, sphere: 3, dome: 4, box: 5, mesh: 0 }[s.shape] ?? 0;
}

/** Loads an OBJ, GLB or glTF file as one merged geometry (positions and UVs) for a mesh surface. */
export async function loadSurfaceMesh(url: string, name: string): Promise<THREE.BufferGeometry | null> {
  let root: THREE.Object3D;
  if (name.toLowerCase().endsWith('.obj')) {
    const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
    root = await new OBJLoader().loadAsync(url);
  } else {
    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    root = (await new GLTFLoader().loadAsync(url)).scene;
  }
  root.updateMatrixWorld(true);
  const { mergeGeometries } = await import('three/examples/jsm/utils/BufferGeometryUtils.js');
  const parts: THREE.BufferGeometry[] = [];
  root.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
    const keep = new THREE.BufferGeometry();
    keep.setAttribute('position', g.getAttribute('position'));
    if (g.getAttribute('uv')) keep.setAttribute('uv', g.getAttribute('uv'));
    else keep.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
    if (g.getIndex()) keep.setIndex(g.getIndex());
    parts.push(keep.index ? keep.toNonIndexed() : keep);
  });
  return parts.length ? mergeGeometries(parts) : null;
}
