// SOPs (geometry), MATs (materials) and 3D COMPs (geometry objects with instancing, cameras,
// lights), the Render TOP that draws them, and panel COMPs (sliders and buttons for perform mode).

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { defineOp, P, RES_PARAMS, chans, type CookCtx, type CookResult } from './types';
import { loadSurfaceMesh } from '../surfaces';
import { copy, makeTarget } from '../live/gl';
import { target } from './tops';
import { instanceData, applyInstances } from './instancing';
import { popDraw, popParams } from './pops';

// ---------------------------------------------------------------- SOPs

export function cached(ctx: CookCtx, key: string, make: () => THREE.BufferGeometry): CookResult {
  const st = ctx.state.data;
  if (st.key !== key || !st.geo) {
    st.geo?.dispose();
    st.geo = make();
    st.key = key;
  }
  return { geo: st.geo };
}

export function inputKey(ctx: CookCtx): string {
  // The position's version changes when an operator above moves points in place (Noise, Particles).
  return ctx.inputs.map((x) => (x?.geo ? `${x.geo.uuid}:${(x.geo.attributes.position as THREE.BufferAttribute | undefined)?.version ?? 0}:${x.geo.attributes.position?.count ?? 0}` : '-')).join(',');
}

const sop = (type: string, label: string, group: string, params: any[], make: (p: Record<string, any>) => THREE.BufferGeometry, help: string) =>
  defineOp({ type, family: 'SOP', label, group, inputs: [0, 0], params, help, cook: (ctx) => cached(ctx, JSON.stringify(ctx.p), () => make(ctx.p)) });

sop('box', 'Box', 'Generators', [P.xyz('size', 'Size', [1, 1, 1]), P.i('div', 'Divisions', 1, 1, 64)], (p) => new THREE.BoxGeometry(p.size[0], p.size[1], p.size[2], p.div, p.div, p.div), 'A box.');
sop('sphere', 'Sphere', 'Generators', [P.f('radius', 'Radius', 0.5, 0, 100), P.i('rows', 'Rows', 24, 3, 256), P.i('cols', 'Columns', 32, 3, 256)], (p) => new THREE.SphereGeometry(p.radius, p.cols, p.rows), 'A sphere.');
sop('grid', 'Grid', 'Generators', [P.xy('size', 'Size', [2, 2]), P.i('rows', 'Rows', 10, 1, 512), P.i('cols', 'Columns', 10, 1, 512)], (p) => new THREE.PlaneGeometry(p.size[0], p.size[1], p.cols, p.rows), 'A flat grid of quads (facing the camera).');
sop('torus', 'Torus', 'Generators', [P.f('radius', 'Radius', 0.5, 0, 100), P.f('tube', 'Tube radius', 0.15, 0, 50), P.i('rows', 'Rows', 24, 3, 256), P.i('cols', 'Columns', 48, 3, 512)], (p) => new THREE.TorusGeometry(p.radius, p.tube, p.rows, p.cols), 'A ring.');
sop('torusknot', 'Torus Knot', 'Generators', [P.f('radius', 'Radius', 0.5, 0, 100), P.f('tube', 'Tube radius', 0.12, 0, 50), P.i('p', 'P', 2, 1, 20), P.i('q', 'Q', 3, 1, 20)], (p) => new THREE.TorusKnotGeometry(p.radius, p.tube, 200, 24, p.p, p.q), 'A knot.');
sop('tube', 'Tube', 'Generators', [P.f('top', 'Top radius', 0.5, 0, 100), P.f('bottom', 'Bottom radius', 0.5, 0, 100), P.f('height', 'Height', 1, 0, 100), P.i('cols', 'Columns', 32, 3, 256), P.b('caps', 'Caps', true)], (p) => new THREE.CylinderGeometry(p.top, p.bottom, p.height, p.cols, 1, !p.caps), 'A tube or cylinder.');
sop('circlesop', 'Circle', 'Generators', [P.f('radius', 'Radius', 0.5, 0, 100), P.i('div', 'Divisions', 48, 3, 512), P.f('arc', 'Arc (degrees)', 360, 1, 360)], (p) => new THREE.CircleGeometry(p.radius, p.div, 0, (p.arc * Math.PI) / 180), 'A disc.');
sop('line', 'Line', 'Generators', [P.xyz('from', 'From', [-1, 0, 0]), P.xyz('to', 'To', [1, 0, 0]), P.i('points', 'Points', 2, 2, 10000)], (p) => {
  const n = Math.max(2, p.points);
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = p.from[k] + ((p.to[k] - p.from[k]) * i) / (n - 1);
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.userData.points = true;
  return g;
}, 'Points along a straight line.');

defineOp({
  type: 'filein', family: 'SOP', label: 'File In', group: 'Generators', inputs: [0, 0], help: 'A 3D model from the exhibit (glTF/GLB, OBJ, STL, PLY, FBX, 3MF, Collada).',
  params: [P.asset('file', 'Model', 'model')],
  cook(ctx) {
    const st = ctx.state.data;
    const id = String(ctx.p.file ?? '');
    if (st.file !== id) {
      st.file = id;
      st.geo = null;
      const host = ctx.rt.live.host;
      const a = host.assets.asset(id);
      if (a) loadSurfaceMesh(host.assets.url(id), a.name).then((g) => (st.geo = g)).catch((e) => (st.err = String(e?.message ?? e)));
    }
    if (st.err) throw new Error(st.err);
    return { geo: st.geo ?? null };
  },
});

export function inputGeo(ctx: CookCtx, i = 0): THREE.BufferGeometry | null {
  return ctx.inputs[i]?.geo ?? null;
}

defineOp({
  type: 'transformsop', family: 'SOP', label: 'Transform', group: 'Filters', inputs: [1, 1], help: 'Moves, turns and scales geometry.',
  params: [P.xyz('t', 'Translate', [0, 0, 0]), P.xyz('r', 'Rotate', [0, 0, 0]), P.xyz('s', 'Scale', [1, 1, 1]), P.f('scale', 'Uniform scale', 1, 0, 100)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, JSON.stringify(ctx.p) + inputKey(ctx), () => {
      const out = g.clone();
      const m = new THREE.Matrix4().compose(new THREE.Vector3(...(ctx.p.t as [number, number, number])), new THREE.Quaternion().setFromEuler(new THREE.Euler(...(ctx.p.r as number[]).map((d) => (d * Math.PI) / 180) as [number, number, number])), new THREE.Vector3(...(ctx.p.s as number[]).map((x) => x * ctx.p.scale) as [number, number, number]));
      out.applyMatrix4(m);
      return out;
    });
  },
});

defineOp({
  type: 'noisesop', family: 'SOP', label: 'Noise', group: 'Filters', inputs: [1, 1], help: 'Moves points along their normals by noise (animated with speed).',
  params: [P.f('amp', 'Amplitude', 0.2, -10, 10), P.f('period', 'Period', 1, 0.01, 100), P.f('speed', 'Speed', 0.3, 0, 10)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    const st = ctx.state.data;
    if (!st.geo || st.src !== g || st.count !== g.attributes.position.count) {
      st.geo?.dispose();
      st.geo = g.clone();
      if (!st.geo.attributes.normal) st.geo.computeVertexNormals();
      st.src = g;
      st.count = g.attributes.position.count;
    }
    const src = g.attributes.position as THREE.BufferAttribute;
    const nrm = (g.attributes.normal ?? st.geo.attributes.normal) as THREE.BufferAttribute;
    const out = st.geo.attributes.position as THREE.BufferAttribute;
    const per = Math.max(0.01, Number(ctx.p.period)), z = ctx.time * Number(ctx.p.speed), amp = Number(ctx.p.amp);
    for (let i = 0; i < src.count; i++) {
      const x = src.getX(i), y = src.getY(i), zz = src.getZ(i);
      const n = Math.sin(x / per * 3.1 + z) * Math.cos(y / per * 2.7 - z * 0.8) * Math.sin(zz / per * 2.3 + z * 1.3);
      out.setXYZ(i, x + nrm.getX(i) * n * amp, y + nrm.getY(i) * n * amp, zz + nrm.getZ(i) * n * amp);
    }
    out.needsUpdate = true;
    st.geo.computeVertexNormals();
    return { geo: st.geo };
  },
});

defineOp({
  type: 'twist', family: 'SOP', label: 'Twist', group: 'Filters', inputs: [1, 1], help: 'Twists geometry around the Y axis.',
  params: [P.f('angle', 'Twist (degrees per unit)', 90, -3600, 3600)],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, JSON.stringify(ctx.p) + inputKey(ctx), () => {
      const out = g.clone();
      const pos = out.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const a = (pos.getY(i) * Number(ctx.p.angle) * Math.PI) / 180;
        const x = pos.getX(i), z = pos.getZ(i);
        pos.setXYZ(i, x * Math.cos(a) - z * Math.sin(a), pos.getY(i), x * Math.sin(a) + z * Math.cos(a));
      }
      out.computeVertexNormals();
      return out;
    });
  },
});

defineOp({
  type: 'facet', family: 'SOP', label: 'Facet', group: 'Filters', inputs: [1, 1], help: 'Flat or smooth shading.',
  params: [P.m('mode', 'Normals', [['flat', 'Flat (faceted)'], ['smooth', 'Smooth']])],
  cook(ctx) {
    const g = inputGeo(ctx);
    if (!g) return { geo: null };
    return cached(ctx, JSON.stringify(ctx.p) + inputKey(ctx), () => {
      const out = ctx.p.mode === 'flat' && g.index ? g.toNonIndexed() : g.clone();
      out.computeVertexNormals();
      return out;
    });
  },
});

defineOp({
  type: 'mergesop', family: 'SOP', label: 'Merge', group: 'Filters', inputs: [2, 4], help: 'Combines geometry.',
  params: [],
  cook(ctx) {
    const list = ctx.inputs.map((x) => x?.geo).filter(Boolean) as THREE.BufferGeometry[];
    if (!list.length) return { geo: null };
    return cached(ctx, inputKey(ctx), () => {
      const norm = list.map((g) => {
        const c = g.index ? g.toNonIndexed() : g.clone();
        for (const k of Object.keys(c.attributes)) if (!['position', 'normal', 'uv'].includes(k)) c.deleteAttribute(k);
        if (!c.attributes.normal) c.computeVertexNormals();
        if (!c.attributes.uv) c.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(c.attributes.position.count * 2), 2));
        return c;
      });
      return mergeGeometries(norm) ?? new THREE.BufferGeometry();
    });
  },
});
defineOp({ type: 'nullsop', family: 'SOP', label: 'Null', group: 'Routing', inputs: [1, 1], params: [], help: 'Passes geometry on.', cook: (ctx) => ctx.inputs[0] ?? { geo: null } });

// ---------------------------------------------------------------- MATs

export function texParam(ctx: CookCtx, key: string): THREE.Texture | null {
  const name = String(ctx.p[key] ?? '');
  if (!name) return null;
  const o = ctx.rt.resolve(name, ctx.op.id);
  const res = o ? ctx.rt.cook(o.id) : null;
  if (!res?.tex) return null;
  if (!res.flip) return res.tex;
  // Top-down textures (canvas, video) are turned for 3D surfaces.
  const t = target(ctx.state, res.w ?? 256, res.h ?? 256, `flip:${key}`);
  copy(ctx.rt.live.host.renderer, res.tex, t, true);
  return t.texture;
}

export function mat<T extends THREE.Material>(ctx: CookCtx, make: () => T, set: (m: T) => void): CookResult {
  let m = ctx.state.data.mat as T | undefined;
  if (!m) m = ctx.state.data.mat = make();
  set(m);
  return { mat: m };
}

export const SIDE: [string, string][] = [['front', 'Front'], ['back', 'Back'], ['double', 'Both']];
export const side = (s: string) => (s === 'back' ? THREE.BackSide : s === 'double' ? THREE.DoubleSide : THREE.FrontSide);

defineOp({
  type: 'constantmat', family: 'MAT', label: 'Constant', group: 'Materials', inputs: [0, 0], help: 'An unlit colour or texture.',
  params: [P.c('color', 'Colour', '#ffffff'), P.f('alpha', 'Alpha', 1), P.op('map', 'Colour map (TOP)', 'TOP'), P.b('wire', 'Wireframe', false), P.m('side', 'Sides', SIDE, 'double')],
  cook: (ctx) => mat(ctx, () => new THREE.MeshBasicMaterial(), (m) => {
    m.color.set(ctx.p.color);
    m.opacity = Number(ctx.p.alpha);
    m.transparent = m.opacity < 1;
    const map = texParam(ctx, 'map');
    if (m.map !== map) { m.map = map; m.needsUpdate = true; }
    m.wireframe = !!ctx.p.wire;
    m.side = side(ctx.p.side);
  }),
});
defineOp({
  type: 'pbrmat', family: 'MAT', label: 'PBR', group: 'Materials', inputs: [0, 0], help: 'A lit physical material: colour, roughness, metalness, glow.',
  params: [P.c('color', 'Base colour', '#cccccc'), P.f('roughness', 'Roughness', 0.5), P.f('metalness', 'Metalness', 0), P.c('emissive', 'Glow colour', '#000000'), P.f('glow', 'Glow', 1, 0, 20), P.op('map', 'Colour map (TOP)', 'TOP'), P.op('emissiveMap', 'Glow map (TOP)', 'TOP'), P.f('alpha', 'Alpha', 1), P.b('flat', 'Flat shading', false), P.m('side', 'Sides', SIDE)],
  cook: (ctx) => mat(ctx, () => new THREE.MeshStandardMaterial(), (m) => {
    m.color.set(ctx.p.color);
    m.roughness = Number(ctx.p.roughness);
    m.metalness = Number(ctx.p.metalness);
    m.emissive.set(ctx.p.emissive);
    m.emissiveIntensity = Number(ctx.p.glow);
    const map = texParam(ctx, 'map'), em = texParam(ctx, 'emissiveMap');
    if (m.map !== map || m.emissiveMap !== em || m.flatShading !== !!ctx.p.flat) { m.map = map; m.emissiveMap = em; m.flatShading = !!ctx.p.flat; m.needsUpdate = true; }
    m.opacity = Number(ctx.p.alpha);
    m.transparent = m.opacity < 1;
    m.side = side(ctx.p.side);
  }),
});
defineOp({
  type: 'normalmat', family: 'MAT', label: 'Normals', group: 'Materials', inputs: [0, 0], help: 'Colours by surface direction (good for checking shapes).',
  params: [], cook: (ctx) => mat(ctx, () => new THREE.MeshNormalMaterial(), () => {}),
});
defineOp({
  type: 'pointmat', family: 'MAT', label: 'Points', group: 'Materials', inputs: [0, 0], help: 'For geometry drawn as points (sprites).',
  params: [P.c('color', 'Colour', '#ffffff'), P.f('size', 'Size', 0.05, 0, 10), P.op('map', 'Sprite (TOP)', 'TOP'), P.b('add', 'Add light (glow)', true)],
  cook: (ctx) => mat(ctx, () => new THREE.PointsMaterial({ transparent: true, depthWrite: false }), (m) => {
    m.color.set(ctx.p.color);
    m.size = Number(ctx.p.size);
    const map = texParam(ctx, 'map');
    if (m.map !== map) { m.map = map; m.needsUpdate = true; }
    m.blending = ctx.p.add ? THREE.AdditiveBlending : THREE.NormalBlending;
  }),
});

// ---------------------------------------------------------------- COMPs

const XF = [P.xyz('t', 'Translate', [0, 0, 0], 'Transform'), P.xyz('r', 'Rotate', [0, 0, 0], 'Transform'), P.xyz('s', 'Scale', [1, 1, 1], 'Transform')];

function applyXf(o: THREE.Object3D, p: Record<string, any>) {
  o.position.set(...(p.t as [number, number, number]));
  o.rotation.set(...((p.r as number[]).map((d) => (d * Math.PI) / 180) as [number, number, number]));
  o.scale.set(...(p.s as [number, number, number]));
}

const FALLBACK_MAT = new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.6 });

const INSTANCE = 'Instance';

defineOp({
  type: 'geo', family: 'COMP', label: 'Geometry', group: '3D', inputs: [0, 1],
  help: 'A 3D object: its input geometry (a SOP) with a material, or points from a POP (dots, sprites, lines or copies of a shape). Instancing draws a SOP many times, placed, turned, sized and coloured by a CHOP (channels), a DAT (table columns), a SOP (its points) or a TOP (its pixels).',
  params: [P.op('material', 'Material (MAT)', 'MAT'), P.m('draw', 'Draw as', [['mesh', 'Surfaces'], ['points', 'Points'], ['lines', 'Lines']]), ...XF,
    { key: 'instance', label: 'Instance from (CHOP, DAT, SOP or TOP)', kind: 'op', default: '', page: INSTANCE },
    P.t('itx', 'X from', 'tx', INSTANCE), P.t('ity', 'Y from', 'ty', INSTANCE), P.t('itz', 'Z from', 'tz', INSTANCE),
    P.t('irx', 'Turn X (degrees) from', 'rx', INSTANCE), P.t('irot', 'Turn Y (degrees) from', 'ry', INSTANCE), P.t('irz', 'Turn Z (degrees) from', 'rz', INSTANCE),
    P.b('inormal', 'Turn to the normals (nx ny nz)', false, INSTANCE),
    P.t('iscale', 'Scale from', 'scale', INSTANCE), P.t('isx', 'Scale X from', 'sx', INSTANCE), P.t('isy', 'Scale Y from', 'sy', INSTANCE), P.t('isz', 'Scale Z from', 'sz', INSTANCE),
    P.f('isize', 'Size of each', 1, 0, 100, INSTANCE), P.t('icolor', 'Colour (r g b) from', 'r g b', INSTANCE),
    P.m('itop', 'A TOP\'s pixels are', [['grid', 'On a grid, in their colours'], ['position', 'Positions (red, green, blue = x, y, z)']], 'grid', INSTANCE),
    P.i('iacross', 'Pixels across (TOP)', 32, 1, 512, INSTANCE), P.i('idown', 'Pixels down (TOP)', 18, 1, 512, INSTANCE), P.f('ispace', 'Grid spacing (TOP)', 0.1, 0.001, 10, INSTANCE), ...popParams()],
  cook(ctx) {
    const st = ctx.state.data;
    const pts = ctx.inputs[0]?.pts;
    if (pts) {
      // POP points: drawn straight from the graphics card.
      if (st.obj && st.obj !== st.popObj) { st.obj.removeFromParent(); st.obj = null; st.kind = ''; }
      const r = popDraw(ctx, pts);
      if (r.obj) applyXf(r.obj, ctx.p);
      return r;
    }
    if (st.popObj) { st.popObj.removeFromParent(); st.popObj = null; st.popKey = ''; }
    const geo = ctx.inputs[0]?.geo ?? null;
    let material: THREE.Material = FALLBACK_MAT;
    const mo = ctx.p.material ? ctx.rt.resolve(String(ctx.p.material), ctx.op.id) : undefined;
    if (mo) material = ctx.rt.cook(mo.id)?.mat ?? FALLBACK_MAT;
    if (!geo) return { obj: null };
    const inst = instanceData(ctx);
    const count = inst ? inst.count : 0;
    const instanced = !!inst;
    // Curves and line segments (L-systems, trails, outlines) draw as lines; bare points as points.
    const draw = ctx.p.draw === 'mesh' && geo.userData.lines ? 'curve' : ctx.p.draw === 'mesh' && geo.userData.points && !instanced ? 'points' : ctx.p.draw;
    const kind = `${draw}:${instanced ? 'inst' : 'one'}:${count}`;
    if (st.kind !== kind || st.geo !== geo) {
      st.obj?.removeFromParent();
      (st.obj as any)?.dispose?.();
      st.kind = kind;
      st.geo = geo;
      const lineMat = material instanceof THREE.LineBasicMaterial ? material : new THREE.LineBasicMaterial({ color: 0xffffff });
      if (draw === 'curve') {
        st.obj = geo.userData.lines === 'segments' ? new THREE.LineSegments(geo, lineMat) : new THREE.Line(geo, lineMat);
        (st.obj as THREE.Line).computeLineDistances();
      } else if (draw === 'points') st.obj = new THREE.Points(geo, material instanceof THREE.PointsMaterial ? material : new THREE.PointsMaterial({ size: 0.03, vertexColors: !!geo.attributes.color }));
      else if (draw === 'lines') st.obj = new THREE.LineSegments(new THREE.WireframeGeometry(geo), new THREE.LineBasicMaterial({ color: 0xffffff }));
      else if (instanced) st.obj = new THREE.InstancedMesh(geo, material, Math.max(1, count));
      else st.obj = new THREE.Mesh(geo, material);
      st.obj.frustumCulled = false;
    }
    const obj = st.obj as THREE.Object3D;
    if ((obj as THREE.Mesh).isMesh) (obj as THREE.Mesh).material = material;
    else if ((obj as THREE.Line).isLine && material instanceof THREE.LineBasicMaterial) (obj as THREE.Line).material = material;
    else if ((obj as THREE.Points).isPoints && material instanceof THREE.PointsMaterial) (obj as THREE.Points).material = material;
    applyXf(obj, ctx.p);
    if (obj instanceof THREE.InstancedMesh && inst) {
      obj.count = count;
      applyInstances(obj, inst, ctx.p);
    }
    return { obj };
  },
});

defineOp({
  type: 'cam', family: 'COMP', label: 'Camera', group: '3D', inputs: [0, 0], help: 'Where the Render TOP looks from.',
  params: [P.xyz('t', 'Position', [0, 0, 4]), P.xyz('look', 'Looks at', [0, 0, 0]), P.f('fov', 'Field of view', 45, 1, 170), P.b('ortho', 'Orthographic', false), P.f('orthoWidth', 'Ortho width', 4, 0.01, 1000)],
  cook(ctx) {
    const st = ctx.state.data;
    const want = ctx.p.ortho ? 'o' : 'p';
    if (st.kind !== want) {
      st.kind = want;
      st.obj = want === 'o' ? new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000) : new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    }
    const c = st.obj as THREE.PerspectiveCamera | THREE.OrthographicCamera;
    c.position.set(...(ctx.p.t as [number, number, number]));
    c.lookAt(new THREE.Vector3(...(ctx.p.look as [number, number, number])));
    if (c instanceof THREE.PerspectiveCamera) c.fov = Number(ctx.p.fov);
    st.orthoWidth = Number(ctx.p.orthoWidth);
    return { obj: c };
  },
});

defineOp({
  type: 'light', family: 'COMP', label: 'Light', group: '3D', inputs: [0, 0], help: 'Ambient, directional, point or spot light.',
  params: [P.m('kind', 'Type', [['point', 'Point'], ['directional', 'Directional'], ['spot', 'Spot'], ['ambient', 'Ambient']]), P.c('color', 'Colour', '#ffffff'), P.f('intensity', 'Intensity', 2, 0, 100), P.xyz('t', 'Position', [2, 3, 4]), P.xyz('look', 'Points at', [0, 0, 0]), P.f('angle', 'Spot angle', 30, 1, 89)],
  cook(ctx) {
    const st = ctx.state.data;
    if (st.kind !== ctx.p.kind) {
      st.obj?.removeFromParent();
      st.kind = ctx.p.kind;
      st.obj = ctx.p.kind === 'directional' ? new THREE.DirectionalLight() : ctx.p.kind === 'spot' ? new THREE.SpotLight() : ctx.p.kind === 'ambient' ? new THREE.AmbientLight() : new THREE.PointLight(0xffffff, 1, 0, 0);
    }
    const l = st.obj as THREE.Light;
    l.color.set(ctx.p.color);
    l.intensity = Number(ctx.p.intensity);
    l.position.set(...(ctx.p.t as [number, number, number]));
    if ((l as any).target) {
      (l as any).target.position.set(...(ctx.p.look as [number, number, number]));
      (l as any).target.updateMatrixWorld();
    }
    if (l instanceof THREE.SpotLight) l.angle = (Number(ctx.p.angle) * Math.PI) / 180;
    return { obj: l };
  },
});

defineOp({
  type: 'render', family: 'TOP', label: 'Render', group: '3D', inputs: [0, 0], help: 'Draws Geometry COMPs from a Camera with Lights (names or * for all in this network) — as the camera sees them, or all round the camera (a cube map) as a 360° panorama or a dome master along the camera\'s view.',
  params: [P.op('camera', 'Camera (COMP)', 'COMP'), P.t('geometry', 'Geometry', '*'), P.t('lights', 'Lights', '*'), P.c('bg', 'Background', '#000000'), P.f('bgAlpha', 'Background alpha', 1), P.b('ambient', 'Soft default light', true),
    P.m('mode', 'Render mode', [['view', 'Camera view'], ['equirect', '360° panorama (cube map)'], ['fisheye', 'Dome master (cube map, fisheye)']]), P.f('domefov', 'Dome field of view (degrees)', 180, 90, 360), ...RES_PARAMS],
  cook(ctx) {
    const st = ctx.state.data;
    const w = ctx.w, h = ctx.h;
    let t = st.rt as THREE.WebGLRenderTarget | undefined;
    if (!t || t.width !== w || t.height !== h) {
      t?.dispose();
      t = st.rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4, depthBuffer: true });
    }
    const scene: THREE.Scene = (st.scene ??= new THREE.Scene());
    scene.clear();
    const sibs = ctx.rt.siblings(ctx.op.id);
    const pick = (spec: string, type: string) => {
      const names = String(spec ?? '').split(/[\s,]+/).filter(Boolean);
      return names.includes('*') ? sibs.filter((o) => o.type === type) : names.map((n) => ctx.rt.resolve(n, ctx.op.id)).filter((o): o is NonNullable<typeof o> => !!o && o.type === type);
    };
    // Geometry COMPs, and Replicators of them; a Replicator's template is drawn only as its copies.
    const templates = new Set(sibs.filter((o) => o.type === 'replicator').map((o) => String(o.params?.template ?? '')));
    const replicators = pick(ctx.p.geometry, 'replicator').filter((o) => ctx.rt.resolve(String(o.params?.template ?? ''), o.id)?.family === 'COMP');
    for (const g of [...pick(ctx.p.geometry, 'geo').filter((o) => !templates.has(o.name)), ...replicators]) {
      const obj = ctx.rt.cook(g.id)?.obj;
      if (obj) scene.add(obj);
    }
    const lights = pick(ctx.p.lights, 'light');
    for (const l of lights) {
      const obj = ctx.rt.cook(l.id)?.obj;
      if (obj) {
        scene.add(obj);
        if ((obj as any).target) scene.add((obj as any).target);
      }
    }
    // An Environment Light COMP of the network lights PBR materials (and can be the background).
    const env = sibs.find((o) => o.type === 'envlight');
    const es = env ? (ctx.rt.cook(env.id), ctx.rt.state(env.id).data) : null;
    scene.environment = es?.env?.texture ?? null;
    scene.environmentIntensity = es?.intensity ?? 1;
    scene.background = es?.background && es.env ? es.env.texture : null;
    if (ctx.p.ambient) {
      st.amb ??= new THREE.HemisphereLight(0xffffff, 0x202030, lights.length ? 0.4 : 1.6);
      st.dir ??= new THREE.DirectionalLight(0xffffff, lights.length ? 0.5 : 1.8);
      st.dir.position.set(2, 3, 4);
      scene.add(st.amb, st.dir);
    }
    let cam: THREE.Camera | undefined;
    const co = ctx.p.camera ? ctx.rt.resolve(String(ctx.p.camera), ctx.op.id) : sibs.find((o) => o.type === 'cam');
    if (co) cam = ctx.rt.cook(co.id)?.obj as THREE.Camera | undefined;
    if (!cam) {
      const def: THREE.PerspectiveCamera = (st.defCam ??= new THREE.PerspectiveCamera(45, 1, 0.01, 1000));
      def.position.set(0, 0, 4);
      def.lookAt(0, 0, 0);
      cam = def;
    }
    if (cam instanceof THREE.PerspectiveCamera) {
      cam.aspect = w / h;
      cam.updateProjectionMatrix();
    } else if (cam instanceof THREE.OrthographicCamera) {
      const ow = (co && ctx.rt.state(co.id).data.orthoWidth) || 4;
      cam.left = -ow / 2;
      cam.right = ow / 2;
      cam.top = ow / 2 / (w / h);
      cam.bottom = -cam.top;
      cam.updateProjectionMatrix();
    }
    const r = ctx.rt.live.host.renderer;
    const prev = r.getRenderTarget();
    const bg = new THREE.Color(ctx.p.bg);
    const mode = String(ctx.p.mode || 'view');
    if (mode !== 'view') {
      // All round the camera: a cube map, then a panorama or a dome master of it.
      const size = Math.min(2048, 2 ** Math.ceil(Math.log2(Math.max(64, Math.max(w, h) / 2))));
      let cube = st.cube as THREE.WebGLCubeRenderTarget | undefined;
      if (!cube || cube.width !== size) {
        cube?.dispose();
        cube = st.cube = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
        st.cubeCam = new THREE.CubeCamera(0.01, 1000, cube);
      }
      const cc = st.cubeCam as THREE.CubeCamera;
      cam!.updateWorldMatrix(true, false);
      cc.position.setFromMatrixPosition(cam!.matrixWorld);
      if (cam instanceof THREE.PerspectiveCamera) {
        for (const c of cc.children as THREE.PerspectiveCamera[]) {
          c.near = cam.near;
          c.far = cam.far;
          c.updateProjectionMatrix();
        }
      }
      scene.add(cc);
      r.setClearColor(bg, Number(ctx.p.bgAlpha));
      cc.update(r, scene);
      const F = new THREE.Vector3(0, 0, -1).transformDirection(cam!.matrixWorld);
      const U = new THREE.Vector3(0, 1, 0).transformDirection(cam!.matrixWorld);
      if (mode === 'equirect') {
        // The middle of the panorama is the camera's heading; up is up.
        F.y = 0;
        if (F.lengthSq() < 1e-6) F.set(0, 0, -1);
        F.normalize();
        U.set(0, 1, 0);
      }
      const R = new THREE.Vector3().crossVectors(F, U).normalize();
      U.crossVectors(R, F).normalize();
      const quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> = (st.quad ??= new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
        vertexShader: 'varying vec2 vP; void main() { vP = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: `varying vec2 vP; uniform samplerCube uCube; uniform vec3 uF; uniform vec3 uR; uniform vec3 uU; uniform float uHalf; uniform int uMode; uniform float uAspect;
          void main() { vec3 d;
            if (uMode == 1) { float lon = vP.x * 3.14159265, lat = vP.y * 1.5707963; d = cos(lat) * (cos(lon) * uF + sin(lon) * uR) + sin(lat) * uU; }
            else { vec2 p = vec2(vP.x * uAspect, vP.y); float r = length(p); if (r > 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
              vec2 q = r > 1e-6 ? p / r : vec2(0.0); float th = r * uHalf; d = cos(th) * uF + sin(th) * (q.x * uR + q.y * uU); }
            gl_FragColor = textureCube(uCube, d); }`,
        uniforms: { uCube: { value: null }, uF: { value: new THREE.Vector3() }, uR: { value: new THREE.Vector3() }, uU: { value: new THREE.Vector3() }, uHalf: { value: Math.PI / 2 }, uMode: { value: 1 }, uAspect: { value: 1 } },
        depthTest: false, depthWrite: false,
      })));
      quad.frustumCulled = false;
      const u = quad.material.uniforms;
      u.uCube.value = cube.texture;
      u.uF.value.copy(F);
      u.uR.value.copy(R);
      u.uU.value.copy(U);
      u.uHalf.value = (Number(ctx.p.domefov) || 180) * Math.PI / 360;
      u.uMode.value = mode === 'equirect' ? 1 : 2;
      u.uAspect.value = w / h;
      const flat: THREE.Scene = (st.flat ??= new THREE.Scene());
      if (!quad.parent) flat.add(quad);
      st.flatCam ??= new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      r.setRenderTarget(t);
      r.clear(true, true, false);
      r.render(flat, st.flatCam as THREE.OrthographicCamera);
      r.setRenderTarget(prev);
      return { tex: t.texture, w, h, flip: false };
    }
    r.setRenderTarget(t);
    r.setClearColor(bg, Number(ctx.p.bgAlpha));
    r.clear(true, true, false);
    r.render(scene, cam!);
    r.setRenderTarget(prev);
    return { tex: t.texture, w, h, flip: false };
  },
  dispose(st) {
    st.data.rt?.dispose();
    st.data.cube?.dispose();
    st.data.quad?.geometry.dispose();
    st.data.quad?.material.dispose();
  },
});

// ---------------------------------------------------------------- panel COMPs (perform mode controls)

defineOp({
  type: 'slider', family: 'COMP', label: 'Slider', group: 'Panels', inputs: [0, 0], help: 'A slider shown in perform mode (and on the Runner\'s operator panel); its value is channel v1, a live value (<id>.value) you can map to MIDI.',
  params: [P.t('label', 'Label', 'Slider'), P.f('min', 'Minimum', 0, -1e6, 1e6), P.f('max', 'Maximum', 1, -1e6, 1e6), P.f('value', 'Value', 0.5, -1e6, 1e6)],
  cook: (ctx) => ({ chans: chans(['v1'], [Number(ctx.p.value) || 0]) }),
});
defineOp({
  type: 'button', family: 'COMP', label: 'Button', group: 'Panels', inputs: [0, 0], help: 'A button in perform mode; channel v1 is 1 while pressed (momentary) or after a press (toggle).',
  params: [P.t('label', 'Label', 'Button'), P.m('mode', 'Mode', [['momentary', 'While held'], ['toggle', 'Toggle']]), P.f('value', 'Value', 0, 0, 1)],
  cook: (ctx) => ({ chans: chans(['v1'], [Number(ctx.p.value) ? 1 : 0]) }),
});

defineOp({
  type: 'base', family: 'COMP', label: 'Base', group: 'Networks', inputs: [0, 0], help: 'A sub-network (double-click or I to go inside, U to come back). Shows its own display-flagged TOP.',
  params: [],
  cook(ctx) {
    const kids = ctx.op.children ?? [];
    const tops = kids.filter((o) => o.family === 'TOP');
    const out = tops.find((o) => o.flags?.display) ?? tops.find((o) => o.type === 'out') ?? tops[tops.length - 1];
    return out ? ctx.rt.cook(out.id) ?? {} : {};
  },
});

export { makeTarget };
