// Mechanics: parts modelled from sketches and features (a ribbon on top, the browser on the left, the timeline
// below), assemblies of parts joined by joints, and 2D drawings. Parts are built by OpenCascade in a worker.

import { useEffect, useState } from 'preact/hooks';
import { effect } from '@preact/signals';
import JSZip from 'jszip';
import { newId } from '../../shared/model';
import { newPart, newAssembly, newDrawing, featureLabel, MATERIALS, MM_PER, type MechPart, type Feature, type MechDoc, type MechUnit } from '../../shared/mech';
import { paramValues } from '../../mech/expr';
import { exportObj, threeMfModel } from '../../mech/kernel';
import { toGlb } from '../../mech/glb';
import { importFiles } from '../media-import';
import { Select, toast, errorToast, promptBox, confirmBox, Empty } from '../../ui/kit';
import { saveFile } from '../../shared/api';
import { doc, update } from '../state';
import { docId, mechDoc, part, change, result, building, buildError, sel, hover, editSketch, dialog, hidden, status, ribbonTab, assetUrls, viewRev } from './state';
import { MechViewport, viewCommand, sketchToScreen } from './viewport';
import { FeatureDialog, newFeature, editFeature, closeDialog, planeFromSelection, syncFromSelection, showSketch } from './dialogs';
import { skTool, skSel, skSolved, dimEdit, polygonSides, filletRadius, offsetDistance, mirrorAbout, mirrorSelected, offsetSelected, loadSketchSolver, possibleConstraints, addConstraint, deleteSelected, toggleConstruction, sketchKey, setDimension, cancelTool, commit, sketch, type SkTool } from './sketcher';
import { build, stepOf, stlOf } from './kernel-client';
import { AssemblyEditor } from './assembly';
import { DrawingEditor } from './drafting';
import '../../styles/mech.css';

const ICON: Record<Feature['type'], string> = {
  sketch: '✎', extrude: '⬆', revolve: '⟲', sweep: '⤳', loft: '⧗', fillet: '◜', chamfer: '◸', shell: '▢', hole: '◉', pattern: '⁘',
  mirror: '⇋', plane: '▱', primitive: '▣', standard: '⚙', import: '⇩',
};

// ---------------------------------------------------------------- building

let buildTimer = 0;
function scheduleBuild() {
  clearTimeout(buildTimer);
  buildTimer = window.setTimeout(runBuild, 120);
}

async function runBuild() {
  const p = part.value;
  if (!p) return;
  let toBuild: MechPart = p;
  const d = dialog.value;
  if (d) {
    // The draft in its place; edge and face picks show on the part as it was before it.
    const f = syncFromSelection(d.feature);
    const features = [...p.features];
    if (d.isNew) features.splice(d.index, 0, f);
    else features[d.index] = f;
    const before = (f.type === 'fillet' || f.type === 'chamfer' || f.type === 'shell') && !(f.type === 'fillet' ? f.edges.length : f.type === 'chamfer' ? f.edges.length : f.faces.length) && !sel.value.length;
    toBuild = { ...p, features, rollback: before ? d.index : d.index + 1 };
  } else if (editSketch.value) {
    // While sketching: the part up to the sketch (later features are not shown).
    const i = p.features.findIndex((f) => f.id === editSketch.value);
    toBuild = { ...p, rollback: i + 1 };
  }
  building.value = true;
  try {
    const r = await build(toBuild, assetUrls());
    if (r) {
      result.value = r;
      buildError.value = '';
    }
  } catch (e) {
    buildError.value = (e as Error).message;
  } finally {
    building.value = false;
  }
}

// ---------------------------------------------------------------- commands

function addDoc(kind: 'part' | 'assembly' | 'drawing') {
  const list = doc.value?.mechanics ?? [];
  const n = list.filter((d) => d.kind === kind).length + 1;
  const d: MechDoc = kind === 'part' ? newPart(`Part ${n}`) : kind === 'assembly' ? newAssembly(`Assembly ${n}`) : newDrawing(`Drawing ${n}`);
  update((x) => {
    x.mechanics = [...(x.mechanics ?? []), d];
  });
  docId.value = d.id;
}

async function renameDoc() {
  const d = mechDoc.value;
  if (!d) return;
  const name = await promptBox('Rename', d.name);
  if (name) change((x) => void (x.name = name.trim()));
}

async function deleteDoc() {
  const d = mechDoc.value;
  if (!d || !(await confirmBox(`Delete ${d.name}?`, 'Assemblies and drawings that use it lose it.', 'Delete', true))) return;
  update((x) => void (x.mechanics = (x.mechanics ?? []).filter((y) => y.id !== d.id)));
  docId.value = doc.value?.mechanics?.[0]?.id ?? '';
}

async function duplicateDoc() {
  const d = mechDoc.value;
  if (!d) return;
  const c = structuredClone(d);
  c.id = newId(d.kind === 'part' ? 'MP' : d.kind === 'assembly' ? 'MA' : 'MD');
  c.name = `${d.name} copy`;
  update((x) => void (x.mechanics = [...(x.mechanics ?? []), c]));
  docId.value = c.id;
}

/** A new sketch on the picked plane or face. */
function newSketch() {
  const p = part.value;
  if (!p) return;
  const plane = planeFromSelection();
  if (!plane) {
    status.value = 'Pick a plane (show the origin planes in the browser) or a flat face, then Sketch';
    const h = new Set(hidden.value);
    for (const n of ['XY', 'XZ', 'YZ']) h.delete(`plane:${n}`);
    hidden.value = h;
    return;
  }
  const id = newId('F');
  const n = p.features.filter((f) => f.type === 'sketch').length + 1;
  const at = p.rollback ?? p.features.length;
  change<MechPart>((d) => {
    d.features.splice(at, 0, { id, name: `Sketch ${n}`, type: 'sketch', plane, geom: [], cons: [] });
    if (d.rollback !== undefined && d.rollback !== null) d.rollback = at + 1 >= d.features.length ? null : at + 1;
  });
  openSketch(id);
}

function openSketch(id: string) {
  closeDialog();
  sel.value = [];
  editSketch.value = id;
  ribbonTab.value = 'sketch';
  skTool.value = 'line';
  skSel.value = [];
  void loadSketchSolver().then(() => {
    const f = sketch.value;
    if (f) commit(f.geom, f.cons, 'sk-open');
  });
  setTimeout(() => viewCommand.current?.('normal'), 50);
}

function finishSketch() {
  cancelTool();
  editSketch.value = null;
  skSel.value = [];
  dimEdit.value = null;
  ribbonTab.value = 'solid';
  status.value = '';
}

/** The part as a 3D model asset of the exhibit (GLB), for 3D model layers on screens. */
async function partToExhibit() {
  const p = part.value, r = result.value;
  if (!p || !r?.bodies.length) return;
  try {
    const glb = toGlb([{ name: p.name, color: p.color ?? p.material.color, metal: p.material.metal, bodies: r.bodies }], [{ name: p.name, mesh: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }], [], p.name);
    const [a] = await importFiles([new File([glb as BlobPart], `${p.name.replace(/[^\w\- ]+/g, '').trim() || 'part'}.glb`, { type: 'model/gltf-binary' })]);
    if (a) toast(`${a.name} is in Media now: show it with a 3D model layer`, 'info', 6000);
  } catch (e) {
    errorToast(e);
  }
}

async function exportPart(kind: 'step' | 'stl' | 'obj' | '3mf') {
  const p = part.value;
  if (!p) return;
  try {
    const base = p.name.replace(/[^\w\- ]+/g, '').trim() || 'part';
    if (kind === 'step') await saveFile(`${base}.step`, await stepOf(p, assetUrls()), [{ name: 'STEP', ext: ['step', 'stp'] }], 'Export');
    else if (kind === 'stl') await saveFile(`${base}.stl`, await stlOf(p, assetUrls()), [{ name: 'STL', ext: ['stl'] }], 'Export');
    else if (kind === 'obj') await saveFile(`${base}.obj`, new Blob([exportObj(result.value?.bodies ?? [], p.name)], { type: 'text/plain' }), [{ name: 'OBJ', ext: ['obj'] }], 'Export');
    else {
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>');
      zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>');
      zip.file('3D/3dmodel.model', threeMfModel(result.value?.bodies ?? [], p.name));
      await saveFile(`${base}.3mf`, await zip.generateAsync({ type: 'blob' }), [{ name: '3MF', ext: ['3mf'] }], 'Export');
    }
  } catch (e) {
    errorToast(e);
  }
}

// ---------------------------------------------------------------- parts of the window

const Btn = (p: { icon: string; label: string; run: () => void; on?: boolean; disabled?: boolean; title?: string; k?: string }) => (
  <button class={`mk-tool ${p.on ? 'on' : ''}`} disabled={p.disabled} title={p.title ?? `${p.label}${p.k ? ` (${p.k})` : ''}`} onClick={p.run} data-tool={p.label}>
    <span class="mk-ico">{p.icon}</span><span class="mk-lbl">{p.label}</span>
  </button>
);
const Group = (p: { title: string; children: any }) => <div class="mk-group"><div class="mk-group-tools">{p.children}</div><div class="mk-group-title">{p.title}</div></div>;

function Ribbon() {
  const tab = ribbonTab.value;
  const sk = !!editSketch.value;
  const tabs: [typeof tab, string][] = sk ? [['sketch', 'SKETCH']] : [['solid', 'SOLID'], ['inspect', 'INSPECT'], ['make', 'MAKE']];
  const tool = skTool.value;
  const setTool = (t: SkTool) => { cancelTool(); skTool.value = t; };
  const possible = possibleConstraints();
  return (
    <div class="mk-ribbon">
      <div class="mk-tabs">{tabs.map(([k, l]) => <button key={k} class={tab === k || (sk && k === 'sketch') ? 'on' : ''} onClick={() => (ribbonTab.value = k)}>{l}</button>)}</div>
      <div class="mk-groups">
        {sk ? (
          <>
            <Group title="CREATE">
              <Btn icon="╱" label="Line" k="L" on={tool === 'line'} run={() => setTool('line')} />
              <Btn icon="▭" label="Rectangle" k="R" on={tool === 'rect'} run={() => setTool('rect')} />
              <Btn icon="⊡" label="Centre rect" on={tool === 'crect'} run={() => setTool('crect')} />
              <Btn icon="◯" label="Circle" k="C" on={tool === 'circle'} run={() => setTool('circle')} />
              <Btn icon="◠" label="Arc" k="A" on={tool === 'arc'} run={() => setTool('arc')} />
              <Btn icon="⬡" label="Polygon" on={tool === 'polygon'} run={() => setTool('polygon')} />
              <Btn icon="⊂⊃" label="Slot" on={tool === 'slot'} run={() => setTool('slot')} />
              <Btn icon="∿" label="Spline" k="S" on={tool === 'spline'} run={() => setTool('spline')} />
              <Btn icon="·" label="Point" k="P" on={tool === 'point'} run={() => setTool('point')} />
            </Group>
            <Group title="MODIFY">
              <Btn icon="↖" label="Select" on={tool === 'select'} run={() => setTool('select')} />
              <Btn icon="◜" label="Fillet" on={tool === 'fillet'} run={() => setTool('fillet')} title="Sketch fillet: click a corner of two lines (radius below)" />
              <Btn icon="✂" label="Trim" k="T" on={tool === 'trim'} run={() => setTool('trim')} title="Trim (T): click the piece of a curve to remove, up to where it crosses others" />
              <Btn icon="⇉" label="Offset" disabled={!skSel.value.length} run={() => offsetSelected(1)} title="Offset the selected lines, arcs or circles by the distance below (outwards; −distance inwards)" />
              <Btn icon="⇋" label="Mirror" disabled={!skSel.value.length} run={mirrorSelected} title="Mirror the selection about the last selected line (or an axis, below)" />
              <Btn icon="┄" label="Construction" k="X" disabled={!skSel.value.length} run={toggleConstruction} />
              <Btn icon="✕" label="Delete" k="Del" disabled={!skSel.value.length} run={deleteSelected} />
            </Group>
            <Group title="CONSTRAINTS">
              {([['coincident', '•', 'Coincident'], ['horizontal', 'H', 'Horizontal'], ['vertical', 'V', 'Vertical'], ['parallel', '∥', 'Parallel'], ['perpendicular', '⊥', 'Perpendicular'], ['tangent', 'T', 'Tangent'], ['equal', '=', 'Equal'], ['midpoint', 'M', 'Midpoint'], ['concentric', '◎', 'Concentric'], ['symmetric', '⋈', 'Symmetric'], ['fix', '⚓', 'Fix']] as const).map(([t, i, l]) => (
                <Btn key={t} icon={i} label={l} disabled={!possible.includes(t)} run={() => addConstraint(t)} title={`${l}: select the geometry first`} />
              ))}
              <Btn icon="↔" label="Dimension" k="D" on={tool === 'dimension'} run={() => setTool('dimension')} />
            </Group>
            <Group title="FINISH">
              <Btn icon="✔" label="Finish sketch" run={finishSketch} />
            </Group>
          </>
        ) : tab === 'solid' ? (
          <>
            <Group title="SKETCH"><Btn icon="✎" label="Sketch" run={newSketch} title="Pick a plane or a flat face, then click here" /></Group>
            <Group title="CREATE">
              {(['extrude', 'revolve', 'sweep', 'loft', 'hole'] as const).map((t) => <Btn key={t} icon={ICON[t]} label={featureLabel[t]} run={() => newFeature(t)} />)}
              <Btn icon="▣" label="Primitive" run={() => newFeature('primitive')} />
              <Btn icon="⚙" label="Standard" run={() => newFeature('standard')} title="Gears, bolts, nuts, washers, bearings, pulleys, shafts, springs" />
              <Btn icon="⇩" label="Import" run={() => newFeature('import')} title="STEP, IGES or STL files of the exhibit" />
            </Group>
            <Group title="MODIFY">
              {(['fillet', 'chamfer', 'shell'] as const).map((t) => <Btn key={t} icon={ICON[t]} label={featureLabel[t]} run={() => newFeature(t)} />)}
              <Btn icon="ƒx" label="Parameters" run={() => setParams(true)} />
              <Btn icon="◧" label="Material" run={() => setMaterial(true)} />
            </Group>
            <Group title="PATTERN">
              <Btn icon="⁘" label="Pattern" run={() => newFeature('pattern')} />
              <Btn icon="⇋" label="Mirror" run={() => newFeature('mirror')} />
            </Group>
            <Group title="CONSTRUCT"><Btn icon="▱" label="Plane" run={() => newFeature('plane')} /></Group>
          </>
        ) : tab === 'inspect' ? (
          <Group title="INSPECT"><Inspect /></Group>
        ) : (
          <Group title="EXPORT">
            <Btn icon="⇪" label="STEP" run={() => exportPart('step')} title="For other CAD programs" />
            <Btn icon="⇪" label="STL" run={() => exportPart('stl')} title="For 3D printing" />
            <Btn icon="⇪" label="3MF" run={() => exportPart('3mf')} title="For 3D printing" />
            <Btn icon="⇪" label="OBJ" run={() => exportPart('obj')} />
            <Btn icon="⬢" label="To exhibit" run={partToExhibit} title="A 3D model (GLB) in Media, for 3D model layers on screens" />
          </Group>
        )}
        <div class="grow" />
        <Group title="VIEW">
          {(['iso', 'front', 'top', 'right'] as const).map((v) => <Btn key={v} icon={{ iso: '◇', front: 'F', top: 'T', right: 'R' }[v]} label={v[0].toUpperCase() + v.slice(1)} run={() => viewCommand.current?.(v)} />)}
          <Btn icon="⤢" label="Fit" k="F" run={() => viewCommand.current?.('fit')} />
        </Group>
      </div>
    </div>
  );
}

/** Measurements of what is picked: area, length, distance between parallel faces, and the part's mass. */
function Inspect() {
  const r = result.value, p = part.value;
  if (!r || !p) return null;
  const u = p.unit, k = MM_PER[u];
  const fmt = (mm: number, pow = 1) => `${+(mm / k ** pow).toFixed(pow === 1 ? 3 : 2)} ${u}${pow > 1 ? (pow === 2 ? '²' : '³') : ''}`;
  const lines: string[] = [];
  const s = sel.value;
  for (const q of s.slice(0, 2)) {
    if (q.kind === 'face') { const f = r.bodies[q.body]?.faces[q.index]; if (f) lines.push(`Face (${f.type.toLowerCase()}): area ${fmt(f.area, 2)}`); }
    if (q.kind === 'edge') { const e = r.bodies[q.body]?.edges[q.index]; if (e) lines.push(`Edge (${e.type.toLowerCase()}): length ${fmt(e.length)}`); }
  }
  if (s.length === 2 && s[0].kind === 'face' && s[1].kind === 'face') {
    const a = r.bodies[s[0].body]?.faces[s[0].index], b = r.bodies[s[1].body]?.faces[s[1].index];
    if (a && b && a.type === 'PLANE' && b.type === 'PLANE' && Math.abs(a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2]) > 0.9999) {
      const d = Math.abs((b.center[0] - a.center[0]) * a.normal[0] + (b.center[1] - a.center[1]) * a.normal[1] + (b.center[2] - a.center[2]) * a.normal[2]);
      lines.push(`Distance between the faces: ${fmt(d)}`);
    } else if (a && b) lines.push(`Centre to centre: ${fmt(Math.hypot(b.center[0] - a.center[0], b.center[1] - a.center[1], b.center[2] - a.center[2]))}`);
  }
  const bb = r.bbox;
  return (
    <div class="mk-inspect">
      <div>Volume {fmt(r.volume, 3)} · mass {r.mass >= 1 ? `${r.mass.toFixed(3)} kg` : `${(r.mass * 1000).toFixed(1)} g`} ({p.material.name})</div>
      <div>Centre of mass {r.com.map((v) => +(v / k).toFixed(2)).join(', ')} {u}</div>
      {bb && <div>Size {[0, 1, 2].map((i) => +((bb[1][i] - bb[0][i]) / k).toFixed(2)).join(' × ')} {u}</div>}
      {lines.map((l) => <div key={l} class="mk-measure">{l}</div>)}
      {!lines.length && <div class="muted">Pick faces or edges to measure them.</div>}
    </div>
  );
}

function Browser() {
  const p = part.value, r = result.value;
  if (!p) return null;
  const h = hidden.value;
  const toggle = (key: string) => {
    const n = new Set(h);
    if (n.has(key)) n.delete(key);
    else n.add(key);
    hidden.value = n;
  };
  const eye = (key: string, shownWhenMissing = true) => <button class="icon ghost tiny" title={h.has(key) === shownWhenMissing ? 'Show' : 'Hide'} onClick={() => toggle(key)}>{h.has(key) === shownWhenMissing ? '◌' : '👁'}</button>;
  const sketches = p.features.filter((f) => f.type === 'sketch');
  const planes = p.features.filter((f) => f.type === 'plane');
  return (
    <div class="mk-browser">
      <div class="mk-bhead">
        <Select value={p.unit} options={[['mm', 'mm'], ['cm', 'cm'], ['m', 'm'], ['in', 'in']]} onChange={(v) => change<MechPart>((d) => void (d.unit = v as MechUnit))} />
        <button class="small" onClick={() => setParams(true)}>ƒx Parameters ({p.params.length})</button>
      </div>
      <div class="mk-bsec">Origin</div>
      {(['XY', 'XZ', 'YZ'] as const).map((n) => <div key={n} class="mk-bitem" onClick={() => (sel.value = [{ kind: 'plane', name: n }])}><span class="grow">▱ {n} plane</span>{eye(`plane:${n}`)}</div>)}
      <div class="mk-bsec">Bodies</div>
      {(r?.bodies ?? []).map((b, i) => <div key={i} class="mk-bitem" onClick={() => (sel.value = [{ kind: 'body', body: i }])}><span class="grow">⬢ Body {i + 1}</span><span class="small muted">{+(b.volume / 1000).toFixed(1)} cm³</span>{eye(`body:${i}`, true)}</div>)}
      <div class="mk-bsec">Sketches</div>
      {sketches.map((f) => (
        <div key={f.id} class={`mk-bitem ${editSketch.value === f.id ? 'on' : ''}`} onDblClick={() => openSketch(f.id)}>
          <span class="grow">✎ {f.name}</span>
          <button class="icon ghost tiny" title="Edit the sketch" onClick={() => openSketch(f.id)}>✎</button>
          <button class="icon ghost tiny" title={h.has(`show:${f.id}`) ? 'Hide when used' : 'Show it'} onClick={() => showSketch(f.id, !h.has(`show:${f.id}`))}>{h.has(`show:${f.id}`) ? '👁' : '◌'}</button>
        </div>
      ))}
      {planes.length > 0 && <div class="mk-bsec">Construction</div>}
      {planes.map((f) => <div key={f.id} class="mk-bitem" onClick={() => (sel.value = [{ kind: 'cplane', id: f.id }])}><span class="grow">▱ {f.name}</span>{eye(`cplane:${f.id}`)}</div>)}
      {r && Object.keys(r.paramErrors).length > 0 && <p class="mk-error">Parameters: {Object.entries(r.paramErrors).map(([k, v]) => `${k}: ${v}`).join('; ')}</p>}
    </div>
  );
}

function Timeline() {
  const p = part.value, r = result.value;
  const [menu, setMenu] = useState<{ i: number; x: number; y: number } | null>(null);
  if (!p) return null;
  const marker = p.rollback ?? p.features.length;
  const setMarker = (i: number) => change<MechPart>((d) => void (d.rollback = i >= d.features.length ? null : i));
  const del = (i: number) => change<MechPart>((d) => {
    const f = d.features[i];
    d.features.splice(i, 1);
    if (d.rollback != null && i < d.rollback) d.rollback = Math.max(0, d.rollback - 1);
    void f;
  });
  const move = (i: number, to: number) => change<MechPart>((d) => {
    if (to < 0 || to >= d.features.length) return;
    const [f] = d.features.splice(i, 1);
    d.features.splice(to, 0, f);
  });
  return (
    <div class="mk-timeline" onClick={() => setMenu(null)}>
      <button class="icon ghost small" title="To the start" onClick={() => setMarker(0)}>⏮</button>
      <button class="icon ghost small" title="Back one" onClick={() => setMarker(Math.max(0, marker - 1))}>◀</button>
      <button class="icon ghost small" title="Forward one" onClick={() => setMarker(marker + 1)}>▶</button>
      <button class="icon ghost small" title="To the end" onClick={() => setMarker(p.features.length)}>⏭</button>
      <div class="mk-tl-track">
        {p.features.map((f, i) => (
          <>
            {i === marker && <span key={`m${i}`} class="mk-tl-marker" title="Features after the marker are not built" />}
            <button key={f.id} class={`mk-tl-item ${i >= marker ? 'later' : ''} ${f.suppressed ? 'off' : ''} ${r?.errors[f.id] ? 'error' : ''} ${dialog.value?.index === i && !dialog.value.isNew ? 'on' : ''}`}
              title={`${f.name}${r?.errors[f.id] ? ` — ${r.errors[f.id]}` : ''} (double-click to edit, right-click for more)`}
              onDblClick={() => (f.type === 'sketch' ? openSketch(f.id) : editFeature(i))}
              onContextMenu={(e) => { e.preventDefault(); setMenu({ i, x: e.clientX, y: e.clientY }); }}>
              <span class="mk-ico">{ICON[f.type]}</span><span>{f.name}</span>
            </button>
          </>
        ))}
        {marker >= p.features.length && <span class="mk-tl-marker" />}
      </div>
      {menu && (
        <div class="mk-menu" style={{ left: `${menu.x}px`, top: `${menu.y - 180}px` }}>
          <button onClick={() => { const f = p.features[menu.i]; if (f.type === 'sketch') openSketch(f.id); else editFeature(menu.i); }}>Edit</button>
          <button onClick={async () => { const n = await promptBox('Rename', p.features[menu.i].name); if (n) change<MechPart>((d) => void (d.features[menu.i].name = n)); }}>Rename</button>
          <button onClick={() => change<MechPart>((d) => void (d.features[menu.i].suppressed = !d.features[menu.i].suppressed || undefined))}>{p.features[menu.i].suppressed ? 'Unsuppress' : 'Suppress'}</button>
          <button onClick={() => setMarker(menu.i + 1)}>Roll to here</button>
          <button onClick={() => move(menu.i, menu.i - 1)}>Move earlier</button>
          <button onClick={() => move(menu.i, menu.i + 1)}>Move later</button>
          <button class="danger" onClick={() => del(menu.i)}>Delete</button>
        </div>
      )}
      <span class="grow" />
      <span class="small muted">{building.value ? 'Building…' : r ? `${r.ms} ms` : ''}</span>
    </div>
  );
}

// ---------------------------------------------------------------- parameters and material

let setParams: (v: boolean) => void = () => {};
let setMaterial: (v: boolean) => void = () => {};

function ParamsDialog(p: { onClose: () => void }) {
  const part0 = part.value!;
  const { vars, errors } = paramValues(part0.params, part0.unit);
  const k = MM_PER[part0.unit];
  const setRow = (i: number, patch: Partial<MechPart['params'][0]>) => change<MechPart>((d) => void Object.assign(d.params[i], patch), `param-${i}`);
  return (
    <div class="mk-modal" onClick={p.onClose}>
      <div class="mk-modal-box" onClick={(e) => e.stopPropagation()}>
        <h3>Parameters</h3>
        <p class="small muted">Names you can use in any size: “2*wall + 3”, “45 deg”, “1 in”. Bare numbers are {part0.unit}.</p>
        <table class="mk-params">
          <thead><tr><th>Name</th><th>Expression</th><th>Value</th><th>Comment</th><th /></tr></thead>
          <tbody>
            {part0.params.map((q, i) => (
              <tr key={i}>
                <td><input value={q.name} onInput={(e) => setRow(i, { name: e.currentTarget.value.replace(/[^\w]/g, '') })} /></td>
                <td><input value={q.expr} class={errors[q.name] ? 'bad' : ''} title={errors[q.name]} onInput={(e) => setRow(i, { expr: e.currentTarget.value })} /></td>
                <td class="small">{vars[q.name] ? (vars[q.name].ang ? `${+vars[q.name].v.toFixed(3)}°` : vars[q.name].len === 1 ? `${+(vars[q.name].v / k).toFixed(3)} ${part0.unit}` : +vars[q.name].v.toFixed(4)) : '—'}</td>
                <td><input value={q.comment ?? ''} onInput={(e) => setRow(i, { comment: e.currentTarget.value || undefined })} /></td>
                <td><button class="icon ghost tiny" onClick={() => change<MechPart>((d) => void d.params.splice(i, 1))}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div class="mk-modal-foot">
          <button onClick={() => change<MechPart>((d) => void d.params.push({ name: `p${d.params.length + 1}`, expr: '10 mm' }))}>＋ Parameter</button>
          <span class="grow" />
          <button class="primary" onClick={p.onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

function MaterialDialog(p: { onClose: () => void }) {
  const part0 = part.value!;
  return (
    <div class="mk-modal" onClick={p.onClose}>
      <div class="mk-modal-box" onClick={(e) => e.stopPropagation()}>
        <h3>Material</h3>
        <div class="mk-materials">
          {MATERIALS.map((m) => (
            <button key={m.name} class={part0.material.name === m.name ? 'on' : ''} onClick={() => change<MechPart>((d) => void (d.material = { ...m }))}>
              <span class="mk-swatch" style={{ background: m.color }} />{m.name}<span class="small muted">{m.density} kg/m³</span>
            </button>
          ))}
        </div>
        <label class="mk-row"><span>Density (kg/m³)</span><input type="number" value={part0.material.density} onInput={(e) => change<MechPart>((d) => void (d.material = { ...d.material, name: 'Custom', density: Number(e.currentTarget.value) || 1000 }), 'density')} /></label>
        <label class="mk-row"><span>Colour</span><input type="color" value={part0.color ?? part0.material.color} onInput={(e) => change<MechPart>((d) => void (d.color = e.currentTarget.value), 'colour')} /></label>
        <div class="mk-modal-foot"><span class="grow" /><button class="primary" onClick={p.onClose}>Done</button></div>
      </div>
    </div>
  );
}

/** The box to type a dimension's value in, next to it. */
function DimBox() {
  const d = dimEdit.value, f = sketch.value;
  if (!d || !f) return null;
  const c = f.cons.find((x) => x.id === d.id);
  if (!c) return null;
  const at = sketchToScreen(d.x, d.y);
  if (!at) return null;
  return (
    <input class="mk-dimbox" style={{ left: `${at[0] + 8}px`, top: `${at[1] - 12}px` }} autoFocus value={c.value ?? ''} spellcheck={false}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { setDimension(c.id, e.currentTarget.value); dimEdit.value = null; }
        if (e.key === 'Escape') dimEdit.value = null;
      }}
      onBlur={(e) => { setDimension(c.id, e.currentTarget.value); dimEdit.value = null; }} />
  );
}

function PartEditor() {
  const [params, setP] = useState(false);
  const [material, setM] = useState(false);
  setParams = setP;
  setMaterial = setM;
  useEffect(() => {
    // Build whenever the part, the draft or the selection (for a draft) changes.
    const stop = effect(() => {
      void part.value;
      void dialog.value;
      void editSketch.value;
      if (dialog.value) void sel.value;
      scheduleBuild();
    });
    return () => { stop(); clearTimeout(buildTimer); };
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input,textarea,select,.mk-modal')) return;
      if (editSketch.value) {
        if (sketchKey(e)) { e.preventDefault(); e.stopPropagation(); }
        return;
      }
      if (e.key === 'Escape') { if (dialog.value) closeDialog(); else sel.value = []; e.preventDefault(); }
      else if (e.key === 'Enter' && dialog.value) { e.preventDefault(); document.querySelector<HTMLButtonElement>('.mk-dialog .primary')?.click(); }
      else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const keys: Record<string, () => void> = { e: () => newFeature('extrude'), s: newSketch, f: () => viewCommand.current?.('fit'), h: () => newFeature('hole') };
        const fn = keys[e.key.toLowerCase()];
        if (fn) { e.preventDefault(); fn(); }
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
  const s = skSolved.value;
  return (
    <div class="mk-part">
      <Ribbon />
      <div class="mk-main">
        <Browser />
        <div class="mk-centre">
          <MechViewport />
          <DimBox />
          {editSketch.value && sketch.value && (
            <div class="mk-sketchbar">
              <b>{sketch.value.name}</b>
              {s && <span class={s.dof === 0 && !s.conflicting.length ? 'ok' : s.conflicting.length || !s.ok ? 'bad' : ''}>{!s.ok ? 'Cannot be solved' : s.conflicting.length ? 'Conflicting constraints' : s.dof === 0 ? 'Fully constrained' : `${s.dof} DOF`}</span>}
              {skTool.value === 'polygon' && <label>Sides <input type="number" min={3} max={64} value={polygonSides.value} onInput={(e) => (polygonSides.value = Math.max(3, Number(e.currentTarget.value) || 6))} /></label>}
              {skTool.value === 'fillet' && <label>Radius <input type="number" min={0} step={0.5} value={filletRadius.value} onInput={(e) => (filletRadius.value = Math.max(0, Number(e.currentTarget.value) || 0))} /></label>}
              {skSel.value.length > 0 && skTool.value === 'select' && (
                <>
                  <label title="For Offset: positive goes left of the chain's direction (outside a loop drawn counter-clockwise)">Offset <input type="number" step={0.5} value={offsetDistance.value} onInput={(e) => (offsetDistance.value = Number(e.currentTarget.value) || 0)} /></label>
                  <label>Mirror about <select value={mirrorAbout.value} onChange={(e) => (mirrorAbout.value = e.currentTarget.value as 'line' | 'X' | 'Y')}><option value="line">the last selected line</option><option value="Y">the vertical axis</option><option value="X">the horizontal axis</option></select></label>
                </>
              )}
              <button class="small primary" onClick={finishSketch}>Finish sketch</button>
            </div>
          )}
          <div class="mk-status">{buildError.value ? <span class="bad">{buildError.value}</span> : status.value}{hover.value ? '' : ''}</div>
        </div>
        {dialog.value && <FeatureDialog />}
      </div>
      <Timeline />
      {params && <ParamsDialog onClose={() => setP(false)} />}
      {material && <MaterialDialog onClose={() => setM(false)} />}
    </div>
  );
}

export function MechanicsWorkspace() {
  const list = doc.value?.mechanics ?? [];
  useEffect(() => {
    if (!mechDoc.value && list.length) docId.value = list[0].id;
  }, [list.length]);
  useEffect(() => () => {
    editSketch.value = null;
    dialog.value = null;
  }, []);
  const d = mechDoc.value;
  useEffect(() => {
    // Another document: nothing picked, nothing open.
    result.value = null;
    sel.value = [];
    editSketch.value = null;
    dialog.value = null;
    viewRev.value++;
  }, [d?.id]);
  return (
    <div class="mk-ws">
      <div class="mk-top">
        <Select value={d?.id ?? ''} options={list.length ? list.map((x) => [x.id, `${x.kind === 'part' ? '⬢' : x.kind === 'assembly' ? '⚙' : '📐'} ${x.name}`] as [string, string]) : [['', 'No documents']]} onChange={(v) => (docId.value = v)} />
        <button class="small" onClick={() => addDoc('part')} title="A part modelled from sketches and features">＋ Part</button>
        <button class="small" onClick={() => addDoc('assembly')} title="Parts joined by joints that move">＋ Assembly</button>
        <button class="small" onClick={() => addDoc('drawing')} title="2D drafting: lines, dimensions, layers, views of parts, DXF">＋ Drawing</button>
        {d && <>
          <button class="small ghost" onClick={renameDoc}>Rename</button>
          <button class="small ghost" onClick={duplicateDoc}>Duplicate</button>
          <button class="small ghost" onClick={deleteDoc}>Delete</button>
        </>}
      </div>
      {!d ? (
        <Empty>
          <h2>Mechanics</h2>
          <p>Model the parts of mechanical exhibits (sketches with constraints, extrudes, revolves, fillets, holes, patterns, standard gears and bolts), join them into assemblies that move, and draw them in 2D with dimensions. Export STEP, STL, 3MF, OBJ and DXF.</p>
          <p>
            <button class="primary" onClick={() => addDoc('part')}>New part</button>{' '}
            <button onClick={() => addDoc('assembly')}>New assembly</button>{' '}
            <button onClick={() => addDoc('drawing')}>New drawing</button>
          </p>
        </Empty>
      ) : d.kind === 'part' ? <PartEditor /> : d.kind === 'assembly' ? <AssemblyEditor /> : <DrawingEditor />}
    </div>
  );
}

export { toast };
