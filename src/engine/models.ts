// Reading 3D model files for every part of OpenExhibit that shows models: the 3D model layer,
// mesh projection surfaces, the File In node operator and the model editor. glTF/GLB, OBJ, STL,
// PLY, FBX, 3MF and Collada; other materials become standard (physically based) ones.
import * as THREE from 'three';

export const MODEL_EXTS = ['glb', 'gltf', 'obj', 'stl', 'ply', 'fbx', '3mf', 'dae'];

function ext(name: string): string {
  return (name.split('.').pop() ?? '').toLowerCase();
}

export function defaultMaterial(color = 0xb1bac4): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05 });
}

/** Reads a model file (from its address); animations come along for glTF and FBX. */
export async function loadModel(url: string, name: string): Promise<THREE.Object3D> {
  let obj: THREE.Object3D;
  switch (ext(name)) {
    case 'obj': {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      obj = await new OBJLoader().loadAsync(url);
      break;
    }
    case 'stl': {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
      const g = await new STLLoader().loadAsync(url);
      g.computeVertexNormals();
      obj = new THREE.Mesh(g, defaultMaterial());
      break;
    }
    case 'ply': {
      const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
      const g = await new PLYLoader().loadAsync(url);
      if (!g.attributes.normal) g.computeVertexNormals();
      const mat = defaultMaterial(0xffffff);
      mat.vertexColors = !!g.attributes.color;
      obj = new THREE.Mesh(g, mat);
      break;
    }
    case 'fbx': {
      const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
      obj = await new FBXLoader().loadAsync(url);
      break;
    }
    case '3mf': {
      const { ThreeMFLoader } = await import('three/examples/jsm/loaders/3MFLoader.js');
      const inner = await new ThreeMFLoader().loadAsync(url);
      // 3MF is in millimetres with Z up: metres, Y up.
      inner.scale.setScalar(0.001);
      inner.rotation.x = -Math.PI / 2;
      obj = new THREE.Group();
      obj.add(inner);
      break;
    }
    case 'dae': {
      const { ColladaLoader } = await import('three/examples/jsm/loaders/ColladaLoader.js');
      const r = await new ColladaLoader().loadAsync(url);
      obj = r!.scene;
      break;
    }
    default: {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const gltf = await new GLTFLoader().loadAsync(url);
      obj = gltf.scene;
      obj.animations = gltf.animations;
    }
  }
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const fix = (mat: THREE.Material) => ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial ? mat : toStandard(mat));
    m.material = Array.isArray(m.material) ? m.material.map(fix) : fix(m.material);
  });
  if (!obj.name) obj.name = name.replace(/\.[^.]+$/, '');
  return obj;
}

function toStandard(mat: THREE.Material): THREE.MeshStandardMaterial {
  const src = mat as THREE.MeshPhongMaterial;
  const out = defaultMaterial();
  if (src.color) out.color.copy(src.color);
  if (src.map) out.map = src.map;
  if (src.normalMap) out.normalMap = src.normalMap;
  if (src.emissive) out.emissive.copy(src.emissive);
  if ((src as any).vertexColors) out.vertexColors = true;
  out.transparent = mat.transparent;
  out.opacity = mat.opacity;
  out.side = mat.side;
  out.name = mat.name;
  if (typeof (src as any).shininess === 'number') out.roughness = Math.max(0.05, Math.min(1, 1 - Math.sqrt((src as any).shininess / 100)));
  return out;
}
