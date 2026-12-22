// Opening and saving 3D models: glTF/GLB, OBJ, STL, PLY, FBX, 3MF and Collada in; GLB, OBJ,
// STL, PLY, 3MF (for 3D printing, with a colour per object) and USDZ out.
import * as THREE from 'three';
import JSZip from 'jszip';
import { MODEL_EXTS, loadModel as readModel } from '../../engine/models';
import { meshesOf, oid } from './ops';

export { MODEL_EXTS };

/** Reads a model file for editing: every object gets the editor's lasting id and casts shadows. */
export async function loadModel(url: string, name: string): Promise<THREE.Object3D> {
  const obj = await readModel(url, name);
  obj.traverse((o) => {
    oid(o);
    const m = o as THREE.Mesh;
    if (m.isMesh) m.castShadow = m.receiveShadow = true;
  });
  return obj;
}

export type ExportKind = 'glb' | 'obj' | 'stl' | 'ply' | '3mf' | 'usdz';

/** The model as a file. */
export async function exportModel(root: THREE.Object3D, kind: ExportKind): Promise<Blob> {
  root.updateMatrixWorld(true);
  switch (kind) {
    case 'glb': {
      const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
      const out = (await new GLTFExporter().parseAsync(root, { binary: true, animations: root.animations ?? [], onlyVisible: true })) as ArrayBuffer;
      return new Blob([out], { type: 'model/gltf-binary' });
    }
    case 'obj': {
      const { OBJExporter } = await import('three/examples/jsm/exporters/OBJExporter.js');
      return new Blob([new OBJExporter().parse(root)], { type: 'text/plain' });
    }
    case 'stl': {
      const { STLExporter } = await import('three/examples/jsm/exporters/STLExporter.js');
      const out = new STLExporter().parse(root, { binary: true }) as DataView;
      return new Blob([out.buffer as ArrayBuffer], { type: 'model/stl' });
    }
    case 'ply': {
      const { PLYExporter } = await import('three/examples/jsm/exporters/PLYExporter.js');
      const out = await new Promise<ArrayBuffer>((resolve) => new PLYExporter().parse(root, (r) => resolve(r as ArrayBuffer), { binary: true }));
      return new Blob([out], { type: 'application/octet-stream' });
    }
    case 'usdz': {
      const { USDZExporter } = await import('three/examples/jsm/exporters/USDZExporter.js');
      const out = await new USDZExporter().parseAsync(root);
      return new Blob([out as unknown as BlobPart], { type: 'model/vnd.usdz+zip' });
    }
    case '3mf':
      return export3mf(root, { scale: 1000 });
  }
}

const hex = (c: THREE.Color) => `#${c.getHexString().toUpperCase()}FF`;

/**
 * 3MF for 3D printing: one object per mesh (world placement baked in), a colour per object,
 * Z up, in millimetres (`scale` turns model units into millimetres).
 */
export async function export3mf(root: THREE.Object3D, o: { scale: number; zUp?: boolean } = { scale: 1000 }): Promise<Blob> {
  root.updateMatrixWorld(true);
  const meshes = meshesOf(root).filter((m) => m.visible);
  const toZUp = o.zUp === false ? new THREE.Matrix4() : new THREE.Matrix4().makeRotationX(Math.PI / 2);
  const units = new THREE.Matrix4().makeScale(o.scale, o.scale, o.scale);
  const colors: string[] = [];
  const objects: string[] = [];
  const items: string[] = [];
  const f = (v: number) => (Math.round(v * 1000) / 1000).toString();
  meshes.forEach((m, i) => {
    const g = m.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(units, new THREE.Matrix4().multiplyMatrices(toZUp, m.matrixWorld)));
    const pos = g.attributes.position as THREE.BufferAttribute;
    const verts: string[] = [];
    for (let v = 0; v < pos.count; v++) verts.push(`<vertex x="${f(pos.getX(v))}" y="${f(pos.getY(v))}" z="${f(pos.getZ(v))}"/>`);
    const tris: string[] = [];
    const n = g.index ? g.index.count : pos.count;
    const flip = m.matrixWorld.determinant() < 0;
    for (let t = 0; t < n; t += 3) {
      const a = g.index ? g.index.getX(t) : t, b = g.index ? g.index.getX(t + 1) : t + 1, c = g.index ? g.index.getX(t + 2) : t + 2;
      tris.push(flip ? `<triangle v1="${a}" v2="${c}" v3="${b}"/>` : `<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
    }
    const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
    colors.push(`<base name="${esc(mat.name || m.name || `colour ${i + 1}`)}" displaycolor="${hex(mat.color ?? new THREE.Color(0xcccccc))}"/>`);
    objects.push(`<object id="${i + 2}" name="${esc(m.name || `part ${i + 1}`)}" type="model" pid="1" pindex="${i}"><mesh><vertices>${verts.join('')}</vertices><triangles>${tris.join('')}</triangles></mesh></object>`);
    items.push(`<item objectid="${i + 2}"/>`);
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Application">OpenExhibit Studio</metadata>
<resources><basematerials id="1">${colors.join('')}</basematerials>${objects.join('')}</resources>
<build>${items.join('')}</build>
</model>`;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>');
  zip.file('3D/3dmodel.model', model);
  return zip.generateAsync({ type: 'blob', mimeType: 'model/3mf', compression: 'DEFLATE' });
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
