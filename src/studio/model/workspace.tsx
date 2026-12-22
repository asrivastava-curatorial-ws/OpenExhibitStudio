// Model: editing 3D models for exhibits — open a model from the exhibit or a file (glTF/GLB,
// OBJ, STL, PLY, FBX, 3MF, Collada), arrange and change its parts, materials and textures, add
// shapes, booleans, simplify, mirror, UV projection, light modelling in edit mode (move points
// and triangles, extrude, delete, merge), then save it into the exhibit as GLB (model layers
// that showed the old file can switch to the new one) or export GLB, OBJ, STL, 3MF, PLY, USDZ.
import '../../styles/model.css';
import { useEffect, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import * as THREE from 'three';
import type { Asset } from '../../shared/model';
import { assetUrl, saveFile, upload } from '../../shared/api';
import { Check, Color, Field, Modal, Num, Section, Select, Text, confirmBox, errorToast, toast } from '../../ui/kit';
import { registerUploaded } from '../media-import';
import { assetsOf, doc, save, update, workspace } from '../state';
import {
  activeMesh, busy, canRedo, canUndo, changed, checkpoint, edit, editKind, editSel, gizmo, historyRev, mode, newSession, redo, rev, selected, selectedObjects, session,
  shading, snap, undo,
} from './session';
import { MODEL_EXTS, exportModel, loadModel, type ExportKind } from './io';
import * as Op from './ops';
import * as G5 from './g5';
import { Viewport, viewCommand } from './viewport';
import { openInModel } from '../open-in';

/** The Save into exhibit dialog is open. */
const saveOpen = signal(false);

// Tests look at the model from outside.
(globalThis as any).__model = { session, selected, editSel, counts: () => (session.value ? Op.counts(session.value.root) : null) };

const PRIMS: [Op.Primitive, string][] = [['cube', 'Cube'], ['sphere', 'UV sphere'], ['icosphere', 'Ico sphere'], ['cylinder', 'Cylinder'], ['cone', 'Cone'], ['torus', 'Torus'], ['plane', 'Plane'], ['capsule', 'Capsule']];

export function ModelWorkspace() {
  const s = session.value;
  void rev.value;
  useShortcuts();
  // Media's "Edit in Model".
  useEffect(() => {
    const id = openInModel.value;
    if (!id) return;
    openInModel.value = '';
    const a = doc.value?.assets[id];
    if (a) openAsset(a).catch(errorToast);
  }, [openInModel.value]);
  if (!s) return <Start />;
  return (
    <div class="md-ws">
      <TopBar />
      <div class="md-main">
        <Outliner />
        <div class="md-center">
          <Viewport />
          <StatusBar />
        </div>
        <Properties />
      </div>
      {busy.value && <div class="md-busy">{busy.value}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- opening

async function openAsset(a: Asset) {
  busy.value = `Opening ${a.name}…`;
  try {
    const obj = await loadModel(assetUrl(a), a.name);
    newSession(a.name.replace(/\.[^.]+$/, ''), a, obj);
    setTimeout(() => viewCommand.current?.('all'), 50);
  } finally {
    busy.value = '';
  }
}

function pickFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = MODEL_EXTS.map((e) => `.${e}`).join(',');
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

async function loadFile(f: File): Promise<THREE.Object3D> {
  const url = URL.createObjectURL(f);
  try {
    return await loadModel(url, f.name);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}

async function openFile() {
  const f = await pickFile();
  if (!f) return;
  busy.value = `Opening ${f.name}…`;
  try {
    newSession(f.name.replace(/\.[^.]+$/, ''), null, await loadFile(f));
    setTimeout(() => viewCommand.current?.('all'), 50);
  } finally {
    busy.value = '';
  }
}

/** Adds another model (from the exhibit or a file) into the one being edited. */
async function importInto(src: Asset | 'file') {
  const s = session.value;
  if (!s) return;
  let obj: THREE.Object3D | null = null;
  if (src === 'file') {
    const f = await pickFile();
    if (f) obj = await loadFile(f);
  } else obj = await loadModel(assetUrl(src), src.name);
  if (!obj) return;
  edit((ss) => ss.root.add(obj!));
  selected.value = [Op.oid(obj)];
}

function Start() {
  const models = assetsOf('model');
  return (
    <div class="empty" style={{ maxWidth: '820px', margin: '40px auto', textAlign: 'left' }}>
      <h2>3D models</h2>
      <p>Open a model to change it: move, turn and scale its parts, change materials and textures, add shapes, cut and join them, simplify heavy scans, fix normals, and shape the mesh itself. Save it into the exhibit for 3D model layers, dioramas and installations, or export it for 3D printing (STL, 3MF) and other programs.</p>
      <div class="row" style={{ gap: '8px', margin: '12px 0' }}>
        <button class="primary" onClick={() => newSession('Model')}>New empty model</button>
        <button onClick={() => openFile().catch(errorToast)}>Open a file…</button>
      </div>
      {models.length > 0 && (
        <>
          <h3>Models in this exhibit</h3>
          <div class="md-cards">
            {models.map((a) => (
              <button key={a.id} class="card" onClick={() => openAsset(a).catch(errorToast)}>
                <b>{a.name}</b>
                <span class="small muted">{(a.size ?? 0) > 0 ? `${Math.round((a.size ?? 0) / 1024)} KB` : ''}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {busy.value && <div class="md-busy">{busy.value}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- saving

async function saveToExhibit(switchLayers: boolean) {
  const s = session.value;
  if (!s) return;
  busy.value = 'Saving…';
  try {
    const blob = await exportModel(s.root, 'glb');
    const raw = await upload(`/api/project/upload?name=${encodeURIComponent(`${s.name.replace(/[^\w .-]+/g, '').trim() || 'model'}.glb`)}`, blob, 'model/gltf-binary');
    const [asset] = registerUploaded([raw]);
    if (!asset) throw new Error('The model could not be stored');
    const old = s.source;
    if (switchLayers && old && old.id !== asset.id) {
      update((d) => {
        for (const sc of d.scenes) for (const l of sc.layers) if (l.type === 'model' && l.props.asset === old.id) l.props.asset = asset.id;
        for (const dio of d.dioramas ?? []) for (const p of dio.pieces) if (p.part === `asset:${old.id}`) p.part = `asset:${asset.id}`;
      });
    }
    s.source = asset;
    s.dirty = false;
    rev.value++;
    // The new file is part of the exhibit now: keep the exhibit saved too.
    await save();
    toast(`Saved ${asset.name} in the exhibit`, 'ok');
  } finally {
    busy.value = '';
  }
}

async function exportAs(kind: ExportKind) {
  const s = session.value;
  if (!s) return;
  busy.value = `Exporting ${kind.toUpperCase()}…`;
  try {
    const blob = await exportModel(s.root, kind);
    const path = await saveFile(`${s.name.replace(/[^\w .-]+/g, '').trim() || 'model'}.${kind}`, blob, [{ name: kind.toUpperCase(), ext: [kind] }], `Export ${kind.toUpperCase()}`);
    if (path) toast(`Exported ${path}`, 'ok');
  } finally {
    busy.value = '';
  }
}

function SaveDialog(p: { onClose: () => void }) {
  const s = session.value!;
  const used = s.source ? (doc.value?.scenes ?? []).reduce((n, sc) => n + sc.layers.filter((l) => l.type === 'model' && l.props.asset === s.source!.id).length, 0) : 0;
  const [name, setName] = useState(s.name);
  const [switchLayers, setSwitch] = useState(true);
  const go = () => {
    s.name = name.trim() || 'model';
    p.onClose();
    saveToExhibit(switchLayers).catch(errorToast);
  };
  return (
    <Modal title="Save into the exhibit" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={go}>Save</button></>}>
      <Field label="File name"><Text value={name} onChange={setName} live /></Field>
      <p class="small muted">Saved as a new GLB file among the exhibit's media{s.source ? `; ${s.source.name} stays as it was` : ''}.</p>
      {used > 0 && <Check value={switchLayers} onChange={setSwitch} label={`Show the new file in the ${used} model layer${used === 1 ? '' : 's'} that show ${s.source!.name}`} />}
    </Modal>
  );
}

// ---------------------------------------------------------------- top bar

function Menu(p: { label: string; title?: string; children: (close: () => void) => any }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const c = () => setOpen(false);
    const t = setTimeout(() => window.addEventListener('pointerdown', c, { once: true }), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('pointerdown', c);
    };
  }, [open]);
  return (
    <span class="md-menuwrap">
      <button class="small" title={p.title} onClick={() => setOpen(!open)}>{p.label} ▾</button>
      {open && <div class="md-menu" onPointerDown={(e) => e.stopPropagation()}>{p.children(() => setOpen(false))}</div>}
    </span>
  );
}

function TopBar() {
  const s = session.value!;
  void historyRev.value;
  const setSaving = (v: boolean) => (saveOpen.value = v);
  const models = assetsOf('model');
  const addPrim = (k: Op.Primitive) => {
    const m = Op.primitive(k);
    edit((ss) => ss.root.add(m));
    selected.value = [Op.oid(m)];
  };
  return (
    <div class="md-top">
      <b class="md-name" title={s.source ? `From ${s.source.name}` : 'Not saved in the exhibit yet'}>{s.name}{s.dirty ? ' •' : ''}</b>
      <Menu label="File">
        {(close) => (
          <>
            <button onClick={async () => { close(); if (!s.dirty || (await confirmBox('Start a new model?', 'Changes not saved into the exhibit are lost.', 'New model'))) newSession('Model'); }}>New empty model</button>
            <button onClick={() => { close(); openFile().catch(errorToast); }}>Open a file…</button>
            {models.map((a) => <button key={a.id} onClick={async () => { close(); if (!s.dirty || (await confirmBox(`Open ${a.name}?`, 'Changes not saved into the exhibit are lost.', 'Open'))) openAsset(a).catch(errorToast); }}>Open {a.name}</button>)}
            <hr />
            <button onClick={() => { close(); importInto('file').catch(errorToast); }}>Import into this model…</button>
            {models.map((a) => <button key={`i${a.id}`} onClick={() => { close(); importInto(a).catch(errorToast); }}>Import {a.name}</button>)}
            <hr />
            <button onClick={() => { close(); setSaving(true); }}>Save into the exhibit… (Ctrl+S)</button>
            {(['glb', 'obj', 'stl', '3mf', 'ply', 'usdz'] as ExportKind[]).map((k) => <button key={k} onClick={() => { close(); exportAs(k).catch(errorToast); }}>Export {k.toUpperCase()}{k === 'stl' || k === '3mf' ? ' (3D printing)' : ''}</button>)}
          </>
        )}
      </Menu>
      <Menu label="Add">
        {(close) => PRIMS.map(([k, l]) => <button key={k} onClick={() => { close(); addPrim(k); }}>{l}</button>)}
      </Menu>
      <button class="icon ghost" title="Undo (Ctrl+Z)" disabled={!canUndo()} onClick={undo}>↶</button>
      <button class="icon ghost" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo()} onClick={redo}>↷</button>
      <span class="sep" />
      <div class="md-seg">
        <button class={mode.value === 'object' ? 'active' : ''} title="Object mode (Tab)" onClick={() => setMode('object')}>Object</button>
        <button class={mode.value === 'edit' ? 'active' : ''} title="Edit mode: points and triangles of a mesh (Tab)" onClick={() => setMode('edit')}>Edit</button>
        <button class={mode.value === 'sculpt' ? 'active' : ''} title="Sculpt mode: brushes that push, smooth and grab the surface" onClick={() => setMode('sculpt')}>Sculpt</button>
      </div>
      {mode.value === 'edit' && (
        <div class="md-seg">
          <button class={editKind.value === 'vertex' ? 'active' : ''} title="Pick points (1)" onClick={() => setEditKind('vertex')}>Points</button>
          <button class={editKind.value === 'face' ? 'active' : ''} title="Pick triangles (3)" onClick={() => setEditKind('face')}>Faces</button>
        </div>
      )}
      <div class="md-seg">
        <button class={gizmo.value === 'translate' ? 'active' : ''} title="Move (G)" onClick={() => (gizmo.value = 'translate')}>Move</button>
        <button class={gizmo.value === 'rotate' ? 'active' : ''} title="Rotate (R)" onClick={() => (gizmo.value = 'rotate')}>Rotate</button>
        <button class={gizmo.value === 'scale' ? 'active' : ''} title="Scale (S)" onClick={() => (gizmo.value = 'scale')}>Scale</button>
      </div>
      <button class={`small ${snap.value ? 'active' : ''}`} title="Snap: 10 cm, 15°, 10 %" onClick={() => (snap.value = !snap.value)}>Snap</button>
      <span class="grow" />
      <Select value={shading.value} onChange={(v) => (shading.value = v)} options={[['material', 'Materials'], ['solid', 'Solid'], ['wire', 'Wireframe'], ['xray', 'X-ray']]} />
      <div class="md-seg">
        <button title="Front (1)" onClick={() => viewCommand.current?.('front')}>Front</button>
        <button title="Right (3)" onClick={() => viewCommand.current?.('right')}>Right</button>
        <button title="Top (7)" onClick={() => viewCommand.current?.('top')}>Top</button>
        <button title="Perspective (5)" onClick={() => viewCommand.current?.('persp')}>3D</button>
        <button title="Frame the selection (F)" onClick={() => viewCommand.current?.('frame')}>Frame</button>
      </div>
      <button class="primary small" onClick={() => setSaving(true)}>Save into exhibit</button>
      {saveOpen.value && <SaveDialog onClose={() => setSaving(false)} />}
    </div>
  );
}

function setMode(m: 'object' | 'edit' | 'sculpt') {
  if (m === 'edit' || m === 'sculpt') {
    const mesh = activeMesh();
    if (!mesh) return toast(m === 'edit' ? 'Select a mesh to edit its points and triangles' : 'Select a mesh to sculpt', 'error');
    if (G5.modsOf(mesh).length) { edit(() => G5.bake(mesh)); toast('Modifiers applied first', 'info'); }
    // Edit mode works on an indexed copy of the geometry.
    if (!mesh.geometry.index) edit(() => (mesh.geometry = Op.editable(mesh.geometry)));
    selected.value = [Op.oid(mesh)];
  }
  editSel.value = { kind: editKind.value, items: [] };
  mode.value = m;
}

function setEditKind(k: 'vertex' | 'face') {
  const m = activeMesh();
  const cur = editSel.value;
  editKind.value = k;
  // Points of picked triangles, or triangles made only of picked points.
  if (m && cur.items.length && cur.kind !== k) {
    const items = k === 'vertex' ? Op.verticesOfFaces(m.geometry, cur.items) : Op.facesOfVertices(m.geometry, cur.items).filter((f) => [0, 1, 2].every((j) => cur.items.includes(m.geometry.index!.getX(f * 3 + j))));
    editSel.value = { kind: k, items };
  } else editSel.value = { kind: k, items: [] };
}

// ---------------------------------------------------------------- outliner

function Outliner() {
  const s = session.value!;
  void rev.value;
  const [renaming, setRenaming] = useState('');
  const rows: { o: THREE.Object3D; depth: number }[] = [];
  const walk = (o: THREE.Object3D, depth: number) => {
    for (const c of o.children) {
      rows.push({ o: c, depth });
      if (!(c as THREE.Mesh).isMesh || c.children.length) walk(c, depth + 1);
    }
  };
  walk(s.root, 0);
  return (
    <div class="md-outliner">
      <div class="md-panel-head">Outliner</div>
      <div class="md-tree">
        {rows.map(({ o, depth }) => {
          const id = Op.oid(o);
          const on = selected.value.includes(id);
          const icon = (o as THREE.Mesh).isMesh ? '▲' : (o as THREE.Light).isLight ? '☀' : (o as THREE.Camera).isCamera ? '◫' : '▣';
          return (
            <div key={id} class={`md-row ${on ? 'on' : ''}`} style={{ paddingLeft: `${6 + depth * 14}px` }}
              onClick={(e) => (selected.value = e.shiftKey ? (on ? selected.value.filter((x) => x !== id) : [...selected.value, id]) : [id])}
              onDblClick={() => setRenaming(id)}>
              <span class="md-icon">{icon}</span>
              {renaming === id ? (
                <input autoFocus value={o.name} onBlur={(e) => { const v = e.currentTarget.value.trim(); if (v && v !== o.name) edit(() => (o.name = v)); setRenaming(''); }}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur(); }} />
              ) : <span class="grow md-oname">{o.name || ((o as THREE.Mesh).isMesh ? 'Mesh' : 'Group')}</span>}
              <button class="icon ghost" title={o.visible ? 'Hide (H)' : 'Show'} onClick={(e) => { e.stopPropagation(); edit(() => (o.visible = !o.visible)); }}>{o.visible ? '👁' : '–'}</button>
            </div>
          );
        })}
        {!rows.length && <p class="small muted" style={{ padding: '8px' }}>Empty: Add a shape, or File ▸ Import.</p>}
      </div>
    </div>
  );
}

function StatusBar() {
  const s = session.value!;
  void rev.value;
  const c = Op.counts(s.root);
  const sel = selectedObjects();
  const es = editSel.value;
  return (
    <div class="md-status">
      <span>{c.meshes} meshes · {c.vertices.toLocaleString()} points · {c.triangles.toLocaleString()} triangles</span>
      {sel.length > 0 && <span> · {sel.length} selected</span>}
      {mode.value === 'edit' && <span> · Edit mode: {es.items.length} {es.kind === 'face' ? 'triangles' : 'points'} picked (Shift adds; E extrudes, M merges, X deletes)</span>}
      <span class="grow" />
      <span class="muted">Left drag: orbit · right drag: pan · wheel: zoom · G R S · Tab edit · F frame</span>
    </div>
  );
}

// ---------------------------------------------------------------- properties

function Properties() {
  void rev.value;
  const objs = selectedObjects();
  const m = activeMesh();
  return (
    <div class="md-props">
      {mode.value === 'edit' ? <EditTools /> : mode.value === 'sculpt' ? <G5.SculptPanel /> : (
        <>
          {objs.length === 1 && <ObjectProps o={objs[0]} />}
          {objs.length > 1 && <MultiProps />}
          {m && <MeshTools m={m} />}
          {m && <G5.ModifierPanel m={m} />}
          {objs.length === 1 && <G5.RigPanel o={objs[0]} />}
          {m && <MaterialProps m={m} />}
          {!objs.length && <SceneProps />}
        </>
      )}
    </div>
  );
}

const DEG = 180 / Math.PI;

function Vec3Field(p: { label: string; v: [number, number, number]; onChange: (v: [number, number, number]) => void; step?: number }) {
  return (
    <Field label={p.label}>
      <div class="md-vec">
        {[0, 1, 2].map((i) => (
          <label key={i} class={`md-axis a${i}`}>
            <span>{'XYZ'[i]}</span>
            <Num value={Math.round(p.v[i] * 1000) / 1000} step={p.step ?? 0.01} onChange={(n) => { const v = [...p.v] as [number, number, number]; v[i] = n; p.onChange(v); }} />
          </label>
        ))}
      </div>
    </Field>
  );
}

function ObjectProps(p: { o: THREE.Object3D }) {
  const o = p.o;
  const set = (fn: () => void) => edit(fn);
  return (
    <Section title={(o as THREE.Mesh).isMesh ? 'Object (mesh)' : 'Object (group)'}>
      <Field label="Name"><Text value={o.name} onChange={(v) => set(() => (o.name = v))} /></Field>
      <Vec3Field label="Location (m)" v={[o.position.x, o.position.y, o.position.z]} onChange={(v) => set(() => o.position.set(...v))} />
      <Vec3Field label="Rotation (°)" step={1} v={[o.rotation.x * DEG, o.rotation.y * DEG, o.rotation.z * DEG]} onChange={(v) => set(() => o.rotation.set(v[0] / DEG, v[1] / DEG, v[2] / DEG))} />
      <Vec3Field label="Scale" v={[o.scale.x, o.scale.y, o.scale.z]} onChange={(v) => set(() => o.scale.set(...v))} />
      <div class="row" style={{ gap: '12px', flexWrap: 'wrap' }}>
        <Check value={o.visible} onChange={(v) => set(() => (o.visible = v))} label="Visible" />
        <Check value={o.castShadow} onChange={(v) => set(() => o.traverse((x) => (x.castShadow = v)))} label="Casts shadows" />
      </div>
      <div class="md-btns">
        <button class="small" title="Shift+D" onClick={duplicateSel}>Duplicate</button>
        <button class="small" title="Ctrl+G" onClick={groupSel}>Group</button>
        {!(o as THREE.Mesh).isMesh && o.children.length > 0 && <button class="small" onClick={ungroupSel}>Ungroup</button>}
        <button class="small" title="Put it on the floor" onClick={() => set(() => dropToFloor([o]))}>To the floor</button>
        <button class="small" onClick={() => set(() => Op.mirror([o], 'x'))}>Mirror X</button>
        <button class="small danger" title="X or Delete" onClick={deleteSel}>Delete</button>
      </div>
    </Section>
  );
}

function MultiProps() {
  const objs = selectedObjects();
  const meshes = objs.filter((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh[];
  const bool = (op: Op.BoolOp) => {
    const [a, b] = meshes;
    busy.value = 'Working out the boolean…';
    checkpoint();
    Op.boolean(a, b, op).then(() => {
      selected.value = [Op.oid(a)];
      changed();
    }).catch(errorToast).finally(() => (busy.value = ''));
  };
  return (
    <Section title={`${objs.length} objects`}>
      <div class="md-btns">
        <button class="small" onClick={duplicateSel}>Duplicate</button>
        <button class="small" onClick={groupSel}>Group</button>
        {meshes.length >= 2 && <button class="small" title="Ctrl+J" onClick={joinSel}>Join into one mesh</button>}
        <button class="small" onClick={() => edit(() => dropToFloor(objs))}>To the floor</button>
        <button class="small danger" onClick={deleteSel}>Delete</button>
      </div>
      {meshes.length === 2 && (
        <>
          <p class="small muted">Booleans: <b>{meshes[0].name || 'the first'}</b> is kept and cut by <b>{meshes[1].name || 'the second'}</b> (the order you picked them).</p>
          <div class="md-btns">
            <button class="small" onClick={() => bool('union')}>Union</button>
            <button class="small" onClick={() => bool('subtract')}>Subtract</button>
            <button class="small" onClick={() => bool('intersect')}>Intersect</button>
          </div>
        </>
      )}
    </Section>
  );
}

function SceneProps() {
  const s = session.value!;
  return (
    <Section title="Model">
      <Field label="Name"><Text value={s.name} onChange={(v) => { s.name = v.trim() || 'model'; rev.value++; }} /></Field>
      <p class="small muted">{s.source ? `Opened from ${s.source.name}.` : 'Not in the exhibit yet.'} Click a part to select it (Shift adds, Alt picks its whole group), or use the outliner.</p>
      <div class="md-btns">
        {PRIMS.slice(0, 4).map(([k, l]) => <button key={k} class="small" onClick={() => { const m = Op.primitive(k); edit((ss) => ss.root.add(m)); selected.value = [Op.oid(m)]; }}>+ {l}</button>)}
      </div>
    </Section>
  );
}

function MeshTools(p: { m: THREE.Mesh }) {
  void rev.value;
  const m = p.m;
  const [tol, setTol] = useState(0.0001);
  const [ratio, setRatio] = useState(0.5);
  const c = Op.counts(m);
  return (
    <Section title="Mesh">
      <p class="small muted" style={{ marginTop: 0 }}>{c.vertices.toLocaleString()} points, {c.triangles.toLocaleString()} triangles{m.geometry.attributes.uv ? ', has texture coordinates' : ''}.</p>
      <div class="md-btns">
        <button class="small" onClick={() => edit(() => Op.shade(m, true))}>Smooth</button>
        <button class="small" onClick={() => edit(() => Op.shade(m, false))}>Flat</button>
        <button class="small" onClick={() => edit(() => Op.flipNormals(m))}>Flip normals</button>
        <button class="small" title="Ctrl+A" onClick={() => edit(() => Op.applyTransform(m))}>Apply transform</button>
        <button class="small" onClick={() => edit(() => Op.originToGeometry(m))}>Origin to centre</button>
        <button class="small" title="P" onClick={separateSel}>Separate loose parts</button>
      </div>
      <div class="row" style={{ gap: '6px', alignItems: 'flex-end' }}>
        <Field label="Merge closer than (m)"><Num value={tol} min={0} max={1} step={0.0001} onChange={setTol} /></Field>
        <button class="small" onClick={() => { const n = edit(() => Op.mergeByDistance(m, tol)) ?? 0; toast(`${n} points merged`, 'ok'); }}>Merge by distance</button>
      </div>
      <div class="row" style={{ gap: '6px', alignItems: 'flex-end' }}>
        <Field label={`Simplify: keep ${Math.round(ratio * 100)} %`}>
          <input type="range" min={2} max={100} value={Math.round(ratio * 100)} onInput={(e) => setRatio(Number(e.currentTarget.value) / 100)} />
        </Field>
        <button class="small" onClick={() => {
          busy.value = 'Simplifying…';
          checkpoint();
          Op.simplify(m, ratio).then(changed).catch(errorToast).finally(() => (busy.value = ''));
        }}>Simplify</button>
      </div>
      <Field label="Texture coordinates">
        <div class="md-btns">
          {(['box', 'planar', 'cylinder', 'sphere'] as Op.UvKind[]).map((k) => <button key={k} class="small" onClick={() => edit(() => Op.projectUv(m, k))}>{k[0].toUpperCase() + k.slice(1)}</button>)}
          <button class="small" title="Charts of triangles facing alike, laid flat and packed" onClick={() => G5.smartUnwrap(m)}>Smart unwrap</button>
          <button class="small" title="Cut where the surface bends sharply (and closed shapes in two), each piece laid flat keeping its angles, packed" onClick={() => G5.conformalUnwrap(m)}>Unwrap (conformal)</button>
        </div>
      </Field>
    </Section>
  );
}

function MaterialProps(p: { m: THREE.Mesh }) {
  const mats = (Array.isArray(p.m.material) ? p.m.material : [p.m.material]) as THREE.MeshStandardMaterial[];
  const [which, setWhich] = useState(0);
  const i = Math.min(which, mats.length - 1);
  const mat = mats[i];
  const pics = assetsOf('image');
  if (!mat) return null;
  const [shared, setShared] = useState(true);
  const users = Op.meshesOf(session.value!.root).filter((x) => (Array.isArray(x.material) ? x.material.includes(mat) : x.material === mat));
  /** Material changes make a new material (undo keeps the old one), for every part that shares it. */
  const set = (fn: (x: THREE.MeshStandardMaterial) => void, key = '') =>
    edit(() => {
      const copy = (mat.isMeshStandardMaterial ? mat.clone() : Object.assign(Op.newMaterial(), { name: mat.name })) as THREE.MeshStandardMaterial;
      fn(copy);
      copy.needsUpdate = true;
      for (const u of shared ? users : [p.m]) {
        if (Array.isArray(u.material)) u.material = u.material.map((x) => (x === mat ? copy : x));
        else if (u.material === mat) u.material = copy;
      }
    }, key ? `mat-${key}-${i}` : '');
  const texture = (key: 'map' | 'normalMap' | 'roughnessMap', id: string) => {
    if (!id) return set((x) => ((x as any)[key] = null));
    const a = doc.value?.assets[id];
    if (!a) return;
    new THREE.TextureLoader().load(assetUrl(a), (tex) => {
      if (key === 'map') tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.flipY = false;
      tex.name = a.name;
      tex.userData.asset = id;
      set((x) => ((x as any)[key] = tex));
      if (!p.m.geometry.attributes.uv) toast('This mesh has no texture coordinates: use Texture coordinates ▸ Box first', 'error');
    });
  };
  const texOf = (t: THREE.Texture | null) => (t?.userData?.asset as string) ?? '';
  return (
    <Section title="Material">
      {users.length > 1 && <Check value={shared} onChange={setShared} label={`Change all ${users.length} parts with this material`} />}
      {mats.length > 1 && <Field label="Slot"><Select value={String(i)} onChange={(v) => setWhich(Number(v))} options={mats.map((x, k) => [String(k), x.name || `Material ${k + 1}`] as [string, string])} /></Field>}
      <Field label="Name"><Text value={mat.name} onChange={(v) => set((x) => (x.name = v))} /></Field>
      <div class="grid2">
        <Field label="Colour"><Color value={`#${mat.color?.getHexString() ?? 'ffffff'}`} onChange={(v) => /^#[0-9a-f]{6}$/i.test(v) && set((x) => x.color.set(v), 'color')} /></Field>
        <Field label="Glow colour"><Color value={`#${mat.emissive?.getHexString() ?? '000000'}`} onChange={(v) => /^#[0-9a-f]{6}$/i.test(v) && set((x) => x.emissive.set(v), 'emissive')} /></Field>
        <Field label="Metal"><Num value={Math.round((mat.metalness ?? 0) * 100) / 100} min={0} max={1} step={0.05} onChange={(v) => set((x) => (x.metalness = v))} /></Field>
        <Field label="Roughness"><Num value={Math.round((mat.roughness ?? 1) * 100) / 100} min={0} max={1} step={0.05} onChange={(v) => set((x) => (x.roughness = v))} /></Field>
        <Field label="Opacity"><Num value={Math.round(mat.opacity * 100) / 100} min={0} max={1} step={0.05} onChange={(v) => set((x) => { x.opacity = v; x.transparent = v < 1; })} /></Field>
        <Field label="Glow strength"><Num value={mat.emissiveIntensity ?? 1} min={0} max={20} step={0.1} onChange={(v) => set((x) => (x.emissiveIntensity = v))} /></Field>
      </div>
      <div class="row" style={{ gap: '12px', flexWrap: 'wrap' }}>
        <Check value={mat.side === THREE.DoubleSide} onChange={(v) => set((x) => (x.side = v ? THREE.DoubleSide : THREE.FrontSide))} label="Both sides" />
        <Check value={!!mat.flatShading} onChange={(v) => set((x) => (x.flatShading = v))} label="Flat shading" />
        <Check value={!!mat.vertexColors} onChange={(v) => set((x) => (x.vertexColors = v))} label="Vertex colours" />
      </div>
      <Field label="Picture (texture)"><Select value={texOf(mat.map)} onChange={(v) => texture('map', v)} options={[['', mat.map && !texOf(mat.map) ? '(from the model)' : '(none)'], ...pics.map((a) => [a.id, a.name] as [string, string])]} /></Field>
      <Field label="Bumps (normal map)"><Select value={texOf(mat.normalMap)} onChange={(v) => texture('normalMap', v)} options={[['', mat.normalMap && !texOf(mat.normalMap) ? '(from the model)' : '(none)'], ...pics.map((a) => [a.id, a.name] as [string, string])]} /></Field>
    </Section>
  );
}

function EditTools() {
  const m = activeMesh();
  const [dist, setDist] = useState(0.1);
  if (!m) return <Section title="Edit mode"><p class="small muted">Select a mesh first.</p></Section>;
  const es = editSel.value;
  return (
    <Section title={`Edit mode · ${m.name || 'mesh'}`}>
      <p class="small muted" style={{ marginTop: 0 }}>Click {es.kind === 'face' ? 'triangles' : 'points'} (Shift adds), then drag the gizmo. A selects all, Alt+A none.</p>
      <div class="md-btns">
        <button class="small" onClick={() => selectAllEdit(true)}>All</button>
        <button class="small" onClick={() => selectAllEdit(false)}>None</button>
      </div>
      <div class="row" style={{ gap: '6px', alignItems: 'flex-end' }}>
        <Field label="Extrude by (m)"><Num value={dist} min={-100} max={100} step={0.01} onChange={setDist} /></Field>
        <button class="small" title="E" disabled={es.kind !== 'face' || !es.items.length} onClick={() => extrudeSel(dist)}>Extrude</button>
      </div>
      <div class="md-btns">
        <button class="small" title="M" disabled={es.kind !== 'vertex' || es.items.length < 2} onClick={mergeSel}>Merge at centre</button>
        <button class="small danger" title="X" disabled={!es.items.length} onClick={deleteEdit}>Delete</button>
        <button class="small" onClick={() => edit(() => Op.flipNormals(m))}>Flip normals</button>
      </div>
      <G5.EditExtras />
      <button class="small" onClick={() => setMode('object')}>Back to object mode (Tab)</button>
    </Section>
  );
}

// ---------------------------------------------------------------- commands

function dropToFloor(objs: THREE.Object3D[]) {
  for (const o of objs) {
    const b = new THREE.Box3().setFromObject(o);
    if (!b.isEmpty()) o.position.y -= b.min.y;
  }
}

function duplicateSel() {
  const objs = selectedObjects();
  if (!objs.length) return;
  const made = edit(() => objs.map((o) => {
    const c = o.clone(true);
    c.traverse((x) => {
      delete x.userData.oid;
      Op.oid(x);
    });
    c.name = `${o.name || 'Object'}.copy`;
    o.parent?.add(c);
    return c;
  })) ?? [];
  selected.value = made.map((c) => Op.oid(c));
  gizmo.value = 'translate';
}

function deleteSel() {
  const objs = selectedObjects();
  if (!objs.length) return;
  edit(() => objs.forEach((o) => o.removeFromParent()));
  selected.value = [];
}

function groupSel() {
  const objs = selectedObjects();
  const s = session.value;
  if (!objs.length || !s) return;
  const g = new THREE.Group();
  g.name = 'Group';
  Op.oid(g);
  edit(() => {
    const parent = objs[0].parent ?? s.root;
    parent.add(g);
    for (const o of objs) g.attach(o);
  });
  selected.value = [Op.oid(g)];
}

function ungroupSel() {
  const objs = selectedObjects().filter((o) => !(o as THREE.Mesh).isMesh);
  if (!objs.length) return;
  const freed: string[] = [];
  edit(() => {
    for (const g of objs) {
      const parent = g.parent;
      if (!parent) continue;
      for (const c of [...g.children]) {
        parent.attach(c);
        freed.push(Op.oid(c));
      }
      g.removeFromParent();
    }
  });
  selected.value = freed;
}

function joinSel() {
  const meshes = selectedObjects().filter((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh[];
  if (meshes.length < 2) return toast('Select two or more meshes to join', 'error');
  const r = edit(() => Op.join(meshes));
  if (r) selected.value = [Op.oid(r)];
}

function separateSel() {
  const m = activeMesh();
  if (!m) return;
  const parts = edit(() => Op.separate(m)) ?? [];
  selected.value = parts.map((x) => Op.oid(x));
  toast(parts.length > 1 ? `${parts.length} parts` : 'It is one piece already', parts.length > 1 ? 'ok' : 'info');
}

function selectAllEdit(all: boolean) {
  const m = activeMesh();
  if (!m) return;
  const k = editKind.value;
  const n = k === 'face' ? m.geometry.index!.count / 3 : m.geometry.attributes.position.count;
  editSel.value = { kind: k, items: all ? Array.from({ length: n }, (_, i) => i) : [] };
}

function extrudeSel(dist: number) {
  const m = activeMesh();
  const es = editSel.value;
  if (!m || es.kind !== 'face' || !es.items.length) return;
  edit(() => {
    const r = Op.extrude(m.geometry, es.items, dist);
    m.geometry = r.geometry;
  });
  gizmo.value = 'translate';
}

function mergeSel() {
  const m = activeMesh();
  const es = editSel.value;
  if (!m || es.kind !== 'vertex' || es.items.length < 2) return;
  edit(() => (m.geometry = Op.mergeAtCenter(m.geometry, es.items)));
  editSel.value = { kind: 'vertex', items: [] };
}

function deleteEdit() {
  const m = activeMesh();
  const es = editSel.value;
  if (!m || !es.items.length) return;
  const faces = es.kind === 'face' ? es.items : Op.facesOfVertices(m.geometry, es.items);
  edit(() => (m.geometry = Op.deleteFaces(m.geometry, faces)));
  editSel.value = { kind: es.kind, items: [] };
}

function useShortcuts() {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (workspace.value !== 'model' || !session.value) return;
      const t = e.target as HTMLElement;
      if (t?.closest?.('input,textarea,select,[contenteditable]') || document.querySelector('.modal-back')) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const done = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      // Undo here is the model's (Studio's own undo is for the exhibit).
      if (mod && key === 'z') return done(), e.shiftKey ? redo() : undo();
      if (mod && key === 'y') return done(), redo();
      // Ctrl+S saves the model into the exhibit when it has changes (otherwise the exhibit, as everywhere).
      if (mod && key === 's' && !e.shiftKey && session.value?.dirty) return done(), (saveOpen.value = true);
      if (mod && key === 'j') return done(), joinSel();
      if (mod && key === 'g') return done(), groupSel();
      if (mod && key === 'a') {
        done();
        const m = activeMesh();
        if (m) edit(() => Op.applyTransform(m));
        return;
      }
      if (mod) return;
      const code = e.code;
      if (code === 'Tab') return done(), setMode(mode.value === 'edit' ? 'object' : 'edit');
      if (key === 'g') return done(), (gizmo.value = 'translate');
      if (key === 'r') return done(), (gizmo.value = 'rotate');
      if (key === 's') return done(), (gizmo.value = 'scale');
      if (key === 'f' || code === 'NumpadDecimal') return done(), viewCommand.current?.('frame');
      if (key === 'home') return done(), viewCommand.current?.('all');
      const editing = mode.value === 'edit';
      if (code === 'Numpad1' || (!editing && code === 'Digit1')) return done(), viewCommand.current?.('front');
      if (code === 'Numpad3' || (!editing && code === 'Digit3')) return done(), viewCommand.current?.('right');
      if (code === 'Numpad7' || (!editing && code === 'Digit7')) return done(), viewCommand.current?.('top');
      if (code === 'Numpad5' || (!editing && code === 'Digit5')) return done(), viewCommand.current?.('persp');
      if (editing) {
        if (code === 'Digit1') return done(), setEditKind('vertex');
        if (code === 'Digit3') return done(), setEditKind('face');
        if (key === 'a') return done(), selectAllEdit(!e.altKey);
        if (key === 'e') return done(), extrudeSel(0.1);
        if (key === 'm') return done(), mergeSel();
        if (key === 'x' || key === 'delete') return done(), deleteEdit();
        return;
      }
      if (key === 'a') {
        done();
        const s = session.value!;
        selected.value = e.altKey ? [] : s.root.children.map((c) => Op.oid(c));
        return;
      }
      if (key === 'x' || key === 'delete') return done(), deleteSel();
      if (key === 'd' && e.shiftKey) return done(), duplicateSel();
      if (key === 'p') return done(), separateSel();
      if (key === 'h') {
        done();
        if (e.altKey) edit((s) => s.root.traverse((o) => (o.visible = true)));
        else {
          const objs = selectedObjects();
          if (objs.length) edit(() => objs.forEach((o) => (o.visible = false)));
        }
        return;
      }
    };
    // Before Studio's own shortcuts (its Ctrl+Z undoes the exhibit, not the model).
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
}

