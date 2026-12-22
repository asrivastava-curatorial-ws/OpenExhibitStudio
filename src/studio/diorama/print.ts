// Getting a diorama out: the print pack (an STL per part, a 3MF per printer bed, the assembly
// guide and parts list in one ZIP), the printable guide, the assembled model as GLB or STL, a
// projection mesh, pictures, and copies saved into the exhibit.
import * as THREE from 'three';
import JSZip from 'jszip';
import type { Asset, Diorama } from '../../shared/model';
import { collectionOf, materials, partGeometry, scaleLabel, printMatrix, type Dims } from './catalog';
import { bill, hardware, kitDims, layout, packPlates, printGeometry, problems, steps, type BillLine, type Placed } from './kit';
import { buildDiorama, buildKit, extent, modelsReady, sceneDims } from './build3d';
import { caseSize, reliefTiles } from './terrain';
import { export3mf } from '../model/io';

// ---------------------------------------------------------------- pictures

let shooter: THREE.WebGLRenderer | null = null;

/** A picture of some objects from the front-right, above (a data URL). */
export function shot(obj: THREE.Object3D, w = 900, h = 600, o: { background?: string; from?: THREE.Vector3; lights?: boolean } = {}): string {
  if (!shooter) {
    shooter = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    shooter.outputColorSpace = THREE.SRGBColorSpace;
    shooter.shadowMap.enabled = true;
    shooter.toneMapping = THREE.ACESFilmicToneMapping;
  }
  shooter.setPixelRatio(1);
  shooter.setSize(w, h, false);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(o.background ?? '#ffffff');
  scene.add(obj);
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj, true);
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const r = Math.max(sphere.radius, 1);
  if (o.lights !== false) {
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f96, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.copy(sphere.center).add(new THREE.Vector3(r * 1.2, r * 2.2, r * 1.6));
    sun.target.position.copy(sphere.center);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    const sc = sun.shadow.camera;
    sc.left = sc.bottom = -r * 1.5;
    sc.right = sc.top = r * 1.5;
    sc.near = 0.1;
    sc.far = r * 8;
    sun.shadow.bias = -0.0004;
    scene.add(sun, sun.target);
  }
  const cam = new THREE.PerspectiveCamera(30, w / h, r * 0.05, r * 20);
  const dir = (o.from ?? new THREE.Vector3(0.9, 0.85, 1.5)).clone().normalize();
  const dist = r / Math.sin(THREE.MathUtils.degToRad(15)) * (w > h ? 1.0 : 1.25);
  cam.position.copy(sphere.center).addScaledVector(dir, dist);
  cam.lookAt(sphere.center);
  shooter.render(scene, cam);
  const url = shooter.domElement.toDataURL('image/png');
  scene.remove(obj);
  return url;
}

const thumbs = new Map<string, string>();

/** A small picture of one part (cached). */
export function partThumb(part: string, k: Dims, colors: string[], kit = true): string {
  const key = `${part}|${k.cell}|${k.storey}|${k.u}|${colors.join()}`;
  let t = thumbs.get(key);
  if (t) return t;
  const g = partGeometry(part, k, kit);
  const mesh = new THREE.Mesh(g, materials(colors));
  mesh.castShadow = mesh.receiveShadow = true;
  t = shot(mesh, 200, 150, { background: '#f6f8fa' });
  thumbs.set(key, t);
  return t;
}

// ---------------------------------------------------------------- the assembly guide

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const mm = (v: number) => `${Math.round(v)} mm`;

/** Grams of PLA for a volume (mm³), counting walls and infill roughly (half solid). */
export const grams = (v: number) => (v / 1000) * 1.24 * 0.55;

function stepPicture(d: Diorama, placed: Placed[], keys: Set<string>, before: Set<string>, assets: Record<string, Asset>): string {
  const ghost = new THREE.MeshStandardMaterial({ color: '#d0d7de', transparent: true, opacity: 0.45, depthWrite: false });
  const built = buildKit(d, { assets, skip: (p) => !keys.has(p.key) && !before.has(p.key) });
  const baseStep = [...keys].some((k) => k.startsWith('key:'));
  built.root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const key = m.userData.key as string | undefined;
    if (key && before.has(key)) m.material = ghost;
    else if (baseStep && m.userData.kind === 'floor') m.material = (materials(collectionOf(d.collection).colors) as THREE.MeshStandardMaterial[]).map((x) => {
      const c = x.clone();
      c.transparent = true;
      c.opacity = 0.55;
      return c;
    });
  });
  void placed;
  return shot(built.root, 900, 560);
}

/** The assembly guide as a page (pictures inside it). `autoPrint` adds a print() when loaded. */
export async function guideHtml(d: Diorama, assets: Record<string, Asset>, autoPrint = false): Promise<string> {
  await modelsReady(d, assets);
  const colors = collectionOf(d.collection).colors;
  if (d.kind === 'scene') return sceneGuide(d, assets, autoPrint);
  const k = kitDims(d);
  const placed = layout(d);
  const lines = bill(d, placed);
  const { plates, tooBig } = packPlates(lines, d.bed ?? [256, 256]);
  const all = buildDiorama(d, { assets });
  const overview = shot(all.root, 1200, 720);
  const [W, L, H] = d.grid;
  const [ew, ed, eh] = extent(d);
  const frame = d.base === 'frame' ? 2 * k.frame : 0;
  const total = lines.reduce((n, l) => n + l.count, 0);
  const g = lines.reduce((n, l) => n + grams(l.volume) * l.count, 0);
  const st = steps(d, placed);
  const hw = hardware(d, placed);
  const before = new Set<string>();
  const stepHtml: string[] = [];
  st.forEach((s, i) => {
    const keys = new Set(s.keys);
    const pic = stepPicture(d, placed, keys, before, assets);
    const counts = new Map<string, number>();
    for (const p of placed) if (keys.has(p.key) && p.kind !== 'model') counts.set(p.part, (counts.get(p.part) ?? 0) + 1);
    const used = [...counts.entries()].map(([part, n]) => `${n} × ${esc(lines.find((l) => l.part === part)?.name ?? part)}`).join(', ');
    stepHtml.push(`<section class="step"><h3>Step ${i + 1}: ${esc(s.title)}</h3><img src="${pic}" alt=""><p>${esc(s.text)}</p>${used ? `<p class="muted">${used}</p>` : ''}</section>`);
    for (const key of keys) before.add(key);
  });
  const rows = lines.map((l, i) => `<tr><td>${i + 1}</td><td><img class="thumb" src="${partThumb(l.part, k, colors)}" alt=""></td><td>${esc(l.name)}${l.supports ? ' <span class="tag">supports</span>' : ''}</td><td class="num">${l.count}</td><td class="num">${l.size.map((v) => Math.round(v)).join(' × ')}</td><td class="num">${Math.round(grams(l.volume) * l.count)} g</td></tr>`).join('');
  const issues = problems(d);
  return page(d.name, `
<h1>${esc(d.name)}</h1>
<p class="lead">Modular diorama kit · ${esc(collectionOf(d.collection).name)} · ${esc(scaleLabel(d.scale))}</p>
<img class="hero" src="${overview}" alt="">
<table class="facts"><tr><td>Grid</td><td>${W} × ${L} cells${H > 1 ? `, ${H} levels` : ''} of ${mm(k.cell)}</td></tr>
<tr><td>Footprint</td><td>${mm(ew + frame)} × ${mm(ed + frame)}${H > 1 || eh ? `, ${mm(eh)} high` : ''}</td></tr>
<tr><td>Parts</td><td>${total} pieces, ${lines.length} different · about ${Math.round(g)} g of filament</td></tr>
<tr><td>Printer bed</td><td>${(d.bed ?? [256, 256]).join(' × ')} mm · ${plates.length} plate${plates.length === 1 ? '' : 's'}</td></tr>
<tr><td>Fit clearance</td><td>${k.fit} mm</td></tr>
<tr><td>Joints</td><td>${k.joint === 'magnets' ? `magnets ${k.magnet[0]} × ${k.magnet[1]} mm` : k.joint === 'clips' ? 'dog-bone clips' : 'bow-tie keys'}</td></tr></table>
${issues.length ? `<div class="warn"><b>Check before printing:</b><ul>${issues.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
${tooBig.length ? `<div class="warn"><b>Larger than the printer bed:</b> ${tooBig.map(esc).join(', ')}</div>` : ''}
<h2>Parts list</h2>
<table class="parts"><thead><tr><th>#</th><th></th><th>Part</th><th>Count</th><th>Size (mm)</th><th>Filament</th></tr></thead><tbody>${rows}</tbody></table>
${hw.length ? `<h3>To buy</h3><ul>${hw.map((h) => `<li>${h.count} × ${esc(h.name)}</li>`).join('')}</ul>` : ''}
<h2>Printing</h2>
<ul>
<li>Layer height 0.2 mm, 0.4 mm nozzle; 2–3 walls, 15–20 % infill.</li>
<li>The files already lie the way they print: floors flat, walls on their plain back with the decorated face up, posts on their side.</li>
<li>${k.joint === 'magnets' ? 'Print one floor tile first and try a magnet in its pocket: if it is too tight or loose, change the fit clearance (Print step) and export again.' : `Print one ${k.joint === 'clips' ? 'clip' : 'key'} and one floor tile first: if it is too tight or loose, change the fit clearance (Print step) and export again.`}</li>
<li>Parts marked “supports” have overhangs; turn supports on for them.</li>
</ul>
<h2>Assembly</h2>
${stepHtml.join('\n')}
`, autoPrint);
}

function sceneGuide(d: Diorama, assets: Record<string, Asset>, autoPrint: boolean): string {
  const all = buildDiorama(d, { assets });
  const pic = shot(all.root, 1200, 720);
  const [w, depth, h] = caseSize(d);
  const props = new Map<string, number>();
  for (const p of d.pieces) props.set(p.part, (props.get(p.part) ?? 0) + 1);
  const assetName = (part: string) => (part.startsWith('asset:') ? assets[part.slice(6)]?.name ?? 'Model' : part.replace(/^prop\./, '').replace(/-/g, ' '));
  return page(d.name, `
<h1>${esc(d.name)}</h1>
<p class="lead">Scene diorama · ${esc(scaleLabel(d.scale))}</p>
<img class="hero" src="${pic}" alt="">
<table class="facts"><tr><td>Case (inside)</td><td>${mm(w)} wide × ${mm(depth)} deep × ${mm(h)} high</td></tr>
<tr><td>Ground</td><td>${d.terrain ? `${d.terrain.cols} × ${d.terrain.rows} points` : 'flat'}${d.water ? `, water at ${mm(d.water.level)}` : ''}</td></tr>
<tr><td>Lights</td><td>${(d.lights ?? []).length}</td></tr></table>
<h2>Props</h2>
<table class="parts"><thead><tr><th>Prop</th><th>Count</th></tr></thead><tbody>${[...props.entries()].map(([p, n]) => `<tr><td>${esc(assetName(p))}</td><td class="num">${n}</td></tr>`).join('')}</tbody></table>
`, autoPrint);
}

function page(title: string, body: string, autoPrint: boolean): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)} — assembly guide</title>
<style>
body{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#1f2328;max-width:960px;margin:24px auto;padding:0 20px;line-height:1.45}
h1{margin:0 0 4px;font-size:28px}h2{margin:28px 0 10px;border-bottom:1px solid #d0d7de;padding-bottom:4px;font-size:20px}h3{margin:18px 0 6px;font-size:16px}
.lead{color:#57606a;margin:0 0 12px}.hero{width:100%;border:1px solid #d0d7de;border-radius:6px}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:4px 8px;border-bottom:1px solid #eaeef2;text-align:left;vertical-align:middle}
.facts td:first-child{color:#57606a;width:160px}.num{text-align:right;font-variant-numeric:tabular-nums}
.thumb{width:80px;height:60px;object-fit:contain}.tag{font-size:11px;background:#fff8c5;border:1px solid #d4a72c;border-radius:4px;padding:0 4px}
.step{break-inside:avoid;margin-bottom:18px}.step img{width:100%;border:1px solid #d0d7de;border-radius:6px}
.muted{color:#57606a;font-size:13px}.warn{background:#fff8c5;border:1px solid #d4a72c;border-radius:6px;padding:8px 12px;margin:12px 0}
@media print{body{margin:0;max-width:none}.hero,.step img{border:none}}
</style></head><body>${body}
<p class="muted">Made with OpenExhibit Studio.</p>${autoPrint ? '<script>window.addEventListener("load",()=>setTimeout(()=>print(),400))</script>' : ''}</body></html>`;
}

// ---------------------------------------------------------------- files

function stl(g: THREE.BufferGeometry): Uint8Array {
  const p = g.attributes.position as THREE.BufferAttribute;
  const idx = g.index;
  const n = (idx ? idx.count : p.count) / 3;
  const buf = new ArrayBuffer(84 + 50 * n);
  const v = new DataView(buf);
  const head = 'OpenExhibit Studio diorama part (mm)';
  for (let i = 0; i < head.length; i++) v.setUint8(i, head.charCodeAt(i));
  v.setUint32(80, n, true);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), nn = new THREE.Vector3();
  let o = 84;
  for (let t = 0; t < n; t++) {
    a.fromBufferAttribute(p, idx ? idx.getX(t * 3) : t * 3);
    b.fromBufferAttribute(p, idx ? idx.getX(t * 3 + 1) : t * 3 + 1);
    c.fromBufferAttribute(p, idx ? idx.getX(t * 3 + 2) : t * 3 + 2);
    nn.subVectors(c, b).cross(a.clone().sub(b)).normalize();
    // STL is Z up: (x, y, z) here is (x, −z, y) there.
    for (const q of [nn, a, b, c]) {
      v.setFloat32(o, q.x, true);
      v.setFloat32(o + 4, -q.z, true);
      v.setFloat32(o + 8, q.y, true);
      o += 12;
    }
    v.setUint16(o, 0, true);
    o += 2;
  }
  return new Uint8Array(buf);
}

const safe = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, ' ').trim() || 'part';

/** A 3MF of one printer bed: each piece where the packing put it (millimetres, Z up). */
async function plate3mf(items: { g: THREE.BufferGeometry; x: number; z: number; turn: boolean; color: string; name: string }[]): Promise<Blob> {
  const root = new THREE.Group();
  for (const it of items) {
    const m = new THREE.Mesh(it.g, new THREE.MeshStandardMaterial({ color: it.color }));
    m.name = it.name;
    if (it.turn) m.rotation.y = Math.PI / 2;
    // In the 3MF, Z up: depth on the bed runs along −z here.
    m.position.set(it.x, 0, -it.z);
    root.add(m);
  }
  return export3mf(root, { scale: 1 });
}

export async function printPack(d: Diorama, assets: Record<string, Asset>, progress: (s: string) => void = () => {}): Promise<Blob> {
  await modelsReady(d, assets);
  const zip = new JSZip();
  const colors = collectionOf(d.collection).colors;
  progress('Making the parts…');
  if (d.kind === 'kit') {
    const k = kitDims(d);
    const lines = bill(d);
    const { plates } = packPlates(lines, d.bed ?? [256, 256]);
    const geos = new Map<string, THREE.BufferGeometry>();
    lines.forEach((l, i) => {
      const g = printGeometry(l.part, k);
      geos.set(l.part, g);
      zip.file(`parts/${String(i + 1).padStart(2, '0')} ${safe(l.name)} x${l.count}.stl`, stl(g));
    });
    for (let i = 0; i < plates.length; i++) {
      progress(`Plate ${i + 1} of ${plates.length}…`);
      const items = plates[i].items.map((it) => {
        const l = lines.find((x) => x.part === it.part)!;
        const g = geos.get(it.part)!;
        const c = g.boundingBox ?? (g.computeBoundingBox(), g.boundingBox!);
        const cx = (c.min.x + c.max.x) / 2, cz = (c.min.z + c.max.z) / 2;
        const moved = g.clone().translate(-cx, 0, -cz);
        return { g: moved, x: it.x, z: it.z, turn: it.turn, color: mainSlotColor(g, colors), name: l.name };
      });
      zip.file(`plates/plate-${i + 1}.3mf`, await plate3mf(items));
    }
    zip.file('parts.csv', 'part,count,width mm,depth mm,height mm,grams each\n' + lines.map((l) => `"${l.name.replace(/"/g, '""')}",${l.count},${l.size.join(',')},${grams(l.volume).toFixed(1)}`).join('\n') + '\n');
    zip.file('README.txt', readme(d, lines, plates.length));
  } else {
    const [w, depth] = caseSize(d);
    if (d.terrain) {
      progress('Making the ground tiles…');
      for (const t of reliefTiles(d.terrain, w, depth, d.bed ?? [256, 256])) zip.file(`ground/${safe(t.name)}.stl`, stl(t.geometry));
    }
    const sd = sceneDims(d);
    const counts = new Map<string, number>();
    for (const p of d.pieces) if (!p.part.startsWith('asset:')) counts.set(p.part, (counts.get(p.part) ?? 0) + 1);
    for (const [part, n] of counts) {
      const g = partGeometry(part, sd, false);
      const pg = g.clone().applyMatrix4(printMatrix(part, g));
      zip.file(`props/${safe(part.replace(/^prop\./, ''))} x${n}.stl`, stl(pg));
    }
    zip.file('README.txt', `${d.name}\n\nGround tiles (ground/) print flat side down; they fit together in rows A, B, … from the back and columns 1, 2, … from the left.\nProps (props/) are at the diorama's scale (1:${d.scale}).\nModels from the exhibit are not included: export them from the Model workspace.\n`);
  }
  progress('Writing the guide…');
  zip.file('guide.html', await guideHtml(d, assets, false));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/zip' });
}

function mainSlotColor(g: THREE.BufferGeometry, colors: string[]): string {
  let best = 0, n = -1;
  for (const gr of g.groups) if (gr.count > n) { n = gr.count; best = gr.materialIndex ?? 0; }
  return colors[best] ?? '#cccccc';
}

function readme(d: Diorama, lines: BillLine[], plates: number): string {
  return `${d.name}
${'='.repeat(d.name.length)}

${scaleLabel(d.scale)} · ${d.grid[0]} × ${d.grid[1]} cells${d.grid[2] > 1 ? ` × ${d.grid[2]} levels` : ''}

parts/   one STL per different part (the count is in the name), already lying the way it prints
plates/  one 3MF per printer bed (${(d.bed ?? [256, 256]).join(' × ')} mm), every piece placed: open in your slicer and print
guide.html  the parts list and assembly steps with pictures

${lines.map((l) => `${String(l.count).padStart(3)} × ${l.name}`).join('\n')}
${hardware(d).map((h) => `${String(h.count).padStart(3)} × ${h.name} (to buy)`).join('\n')}

${plates} plate${plates === 1 ? '' : 's'}. Print ${d.joints === 'magnets' ? 'a floor tile and try a magnet in it' : `a ${d.joints === 'clips' ? 'clip' : 'key'} and a floor tile`} first to check the fit.
`;
}

// ---------------------------------------------------------------- assembled models

/** The assembled diorama (helpers left out), in millimetres. */
export async function assembled(d: Diorama, assets: Record<string, Asset>): Promise<THREE.Group> {
  await modelsReady(d, assets);
  const built = buildDiorama(d, { assets });
  // Exhibit models arrive asynchronously even when cached: let them settle.
  await new Promise((r) => setTimeout(r, 30));
  const drop: THREE.Object3D[] = [];
  built.root.traverse((o) => { if (o.userData.helper) drop.push(o); });
  for (const o of drop) o.removeFromParent();
  return built.root;
}

/** GLB of the assembled diorama in metres (as 3D model layers expect). */
export async function glbOf(d: Diorama, assets: Record<string, Asset>): Promise<Blob> {
  const g = await assembled(d, assets);
  const holder = new THREE.Group();
  holder.name = d.name;
  holder.scale.setScalar(0.001);
  holder.add(g);
  // Lights stay out of the model file.
  const lights: THREE.Object3D[] = [];
  holder.traverse((o) => { if ((o as THREE.Light).isLight) lights.push(o); });
  for (const l of lights) l.removeFromParent();
  holder.updateMatrixWorld(true);
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const out = (await new GLTFExporter().parseAsync(holder, { binary: true, onlyVisible: true })) as ArrayBuffer;
  return new Blob([out], { type: 'model/gltf-binary' });
}

/** STL of the assembled diorama (millimetres). */
export async function stlOf(d: Diorama, assets: Record<string, Asset>): Promise<Blob> {
  const g = await assembled(d, assets);
  return new Blob([stl(merged(g)) as BlobPart], { type: 'model/stl' });
}

/** Every mesh of a group in one geometry (world placement baked in, positions only). */
function merged(root: THREE.Object3D): THREE.BufferGeometry {
  root.updateMatrixWorld(true);
  const pos: number[] = [];
  const v = new THREE.Vector3();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.visible || o.userData.helper) return;
    const g = m.geometry;
    const p = g.attributes.position as THREE.BufferAttribute;
    const idx = g.index;
    const n = idx ? idx.count : p.count;
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(p, idx ? idx.getX(i) : i).applyMatrix4(m.matrixWorld);
      pos.push(v.x, v.y, v.z);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

/**
 * A white mesh of the diorama for projection mapping: one object, its texture coordinates
 * looking straight down (content made as a top-down map lands where it should), metres.
 */
export async function projectionGlb(d: Diorama, assets: Record<string, Asset>): Promise<Blob> {
  const g = merged(await assembled(d, assets));
  g.computeBoundingBox();
  const b = g.boundingBox!;
  const p = g.attributes.position as THREE.BufferAttribute;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = (p.getX(i) - b.min.x) / Math.max(1e-6, b.max.x - b.min.x);
    uv[i * 2 + 1] = 1 - (p.getZ(i) - b.min.z) / Math.max(1e-6, b.max.z - b.min.z);
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.computeVertexNormals();
  g.scale(0.001, 0.001, 0.001);
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1 }));
  mesh.name = `${d.name} (projection surface)`;
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const out = (await new GLTFExporter().parseAsync(mesh, { binary: true })) as ArrayBuffer;
  return new Blob([out], { type: 'model/gltf-binary' });
}

/** A picture of the diorama (PNG). */
export async function picture(d: Diorama, assets: Record<string, Asset>, w = 1920, h = 1080): Promise<Blob> {
  const g = await assembled(d, assets);
  const url = shot(g, w, h, { background: '#ffffff' });
  return (await fetch(url)).blob();
}
