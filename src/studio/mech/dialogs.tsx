// Feature dialogs: a panel on the right while a feature is made or edited. The draft is built in place as it changes
// (the view shows the result); OK keeps it, Cancel goes back.

import type { ComponentChildren } from 'preact';
import { newId } from '../../shared/model';
import type { Feature, MechPart, BodyOp, PlaneRef, Extent } from '../../shared/mech';
import { featureLabel } from '../../shared/mech';
import { STANDARD_PARTS } from '../../mech/standard';
import { Select, Check } from '../../ui/kit';
import { doc } from '../state';
import { part, dialog, sel, change, topoRef, result, status, hidden } from './state';
import { pickFilter } from './viewport';

type FeatOf<T extends Feature['type']> = Extract<Feature, { type: T }>;

/** Opens a dialog for a new feature of a kind, filled from the selection where it can be. */
export function newFeature(type: Feature['type']) {
  const p = part.value;
  if (!p) return;
  const id = newId('F');
  const n = p.features.filter((f) => f.type === type).length + 1;
  const name = `${featureLabel[type]} ${n}`;
  const profiles = sel.value.filter((q) => q.kind === 'profile') as { kind: 'profile'; sketch: string; region: number }[];
  const lastSketch = [...p.features].reverse().find((f) => f.type === 'sketch')?.id ?? '';
  const sketchId = profiles[0]?.sketch ?? lastSketch;
  const op: BodyOp = result.value?.bodies.length ? 'join' : 'new';
  const plane = planeFromSelection() ?? { kind: 'std', name: 'XY' };
  let f: Feature;
  switch (type) {
    case 'extrude': f = { id, name, type, sketch: sketchId, profiles: profiles.filter((q) => q.sketch === sketchId).map((q) => q.region), extent: { kind: 'distance', value: '10' }, op }; break;
    case 'revolve': f = { id, name, type, sketch: sketchId, profiles: profiles.filter((q) => q.sketch === sketchId).map((q) => q.region), axis: 'Y', angle: '360', op }; break;
    case 'sweep': f = { id, name, type, sketch: sketchId, path: '', op }; break;
    case 'loft': f = { id, name, type, sketches: [], op }; break;
    case 'fillet': f = { id, name, type, edges: edgeRefs(), radius: '2' }; break;
    case 'chamfer': f = { id, name, type, edges: edgeRefs(), distance: '1' }; break;
    case 'shell': f = { id, name, type, faces: faceRefs(), thickness: '2' }; break;
    case 'hole': f = { id, name, type, sketch: lastSketch, diameter: '5', depth: 'through', kind: 'simple' }; break;
    case 'pattern': f = { id, name, type, kind: 'linear', features: [], count: '3', spacing: '20', direction: 'X' }; break;
    case 'mirror': f = { id, name, type, features: [], plane: { kind: 'std', name: 'YZ' } }; break;
    case 'plane': f = { id, name, type, base: plane, offset: '20' }; break;
    case 'primitive': f = { id, name, type, shape: 'box', plane, at: ['0', '0'], size: { width: '40', depth: '30', height: '20', diameter: '30', top: '0', tube: '8' }, op }; break;
    case 'standard': f = { id, name, type, part: 'gear', params: Object.fromEntries(STANDARD_PARTS[0].params.map((q) => [q.key, q.def])), plane, at: ['0', '0'], op }; break;
    case 'import': f = { id, name, type, asset: '', op }; break;
    default: return;
  }
  const at = p.rollback ?? p.features.length;
  dialog.value = { feature: f, index: at, isNew: true };
  if (type === 'fillet' || type === 'chamfer' || type === 'shell') sel.value = sel.value.filter((q) => q.kind === (type === 'shell' ? 'face' : 'edge'));
  else if (type === 'extrude' || type === 'revolve') sel.value = sel.value.filter((q) => q.kind === 'profile');
  else sel.value = [];
  setFilter(f);
}

export function editFeature(index: number) {
  const p = part.value;
  const f = p?.features[index];
  if (!f || f.type === 'sketch') return;
  dialog.value = { feature: structuredClone(f), index, isNew: false };
  sel.value = 'profiles' in f && f.profiles ? f.profiles.map((region) => ({ kind: 'profile' as const, sketch: (f as FeatOf<'extrude'>).sketch, region })) : [];
  setFilter(f);
}

/** What the view lets the pointer pick while this dialog is open. */
function setFilter(f: Feature) {
  pickFilter.current =
    f.type === 'fillet' || f.type === 'chamfer' ? (q) => q.kind === 'edge'
    : f.type === 'shell' ? (q) => q.kind === 'face'
    : f.type === 'extrude' || f.type === 'revolve' ? (q) => q.kind === 'profile'
    : f.type === 'plane' || f.type === 'primitive' || f.type === 'standard' || f.type === 'mirror' ? (q) => q.kind === 'face' || q.kind === 'plane' || q.kind === 'cplane'
    : null;
}

function edgeRefs() {
  return sel.value.filter((q) => q.kind === 'edge').map(topoRef).filter(Boolean) as NonNullable<ReturnType<typeof topoRef>>[];
}
function faceRefs() {
  return sel.value.filter((q) => q.kind === 'face').map(topoRef).filter(Boolean) as NonNullable<ReturnType<typeof topoRef>>[];
}

/** A plane from the selection: a main plane, a construction plane or a flat face. */
export function planeFromSelection(): PlaneRef | null {
  for (const q of sel.value) {
    if (q.kind === 'plane') return { kind: 'std', name: q.name };
    if (q.kind === 'cplane') return { kind: 'plane', feature: q.id };
    if (q.kind === 'face') {
      const f = result.value?.bodies[q.body]?.faces[q.index];
      if (f?.type === 'PLANE') return { kind: 'face', face: topoRef(q)! };
    }
  }
  return null;
}

export function closeDialog() {
  dialog.value = null;
  pickFilter.current = null;
  sel.value = [];
}

export function okDialog() {
  const d = dialog.value;
  if (!d) return;
  const f = syncFromSelection(d.feature);
  change<MechPart>((p) => {
    if (d.isNew) {
      p.features.splice(d.index, 0, f);
      // A marker in the middle of the timeline moves past the new feature.
      if (p.rollback !== undefined && p.rollback !== null) p.rollback = d.index + 1 >= p.features.length ? null : d.index + 1;
    } else p.features[d.index] = f;
  });
  closeDialog();
  status.value = `${f.name} ${d.isNew ? 'added' : 'changed'}`;
}

/** The feature with what is picked in the view (profiles, edges, faces). */
export function syncFromSelection(f: Feature): Feature {
  const g = structuredClone(f);
  if (g.type === 'extrude' || g.type === 'revolve') {
    const pr = sel.value.filter((q) => q.kind === 'profile') as { kind: 'profile'; sketch: string; region: number }[];
    if (pr.length) {
      g.sketch = pr[0].sketch;
      g.profiles = pr.filter((q) => q.sketch === g.sketch).map((q) => q.region);
    }
  }
  if (g.type === 'fillet' || g.type === 'chamfer') {
    const e = edgeRefs();
    if (e.length) g.edges = e;
  }
  if (g.type === 'shell') {
    const fr = faceRefs();
    if (fr.length) g.faces = fr;
  }
  if ((g.type === 'plane' || g.type === 'primitive' || g.type === 'standard') && sel.value.length) {
    const pl = planeFromSelection();
    if (pl) {
      if (g.type === 'plane') g.base = pl;
      else g.plane = pl;
    }
  }
  if (g.type === 'mirror' && sel.value.length) {
    const pl = planeFromSelection();
    if (pl) g.plane = pl;
  }
  return g;
}

function setDraft(patch: Partial<Feature>) {
  const d = dialog.value;
  if (!d) return;
  dialog.value = { ...d, feature: { ...d.feature, ...patch } as Feature };
}

const Row = (p: { label: string; children: ComponentChildren; hint?: string }) => (
  <label class="mk-row" title={p.hint}><span>{p.label}</span>{p.children}</label>
);

/** An expression box: numbers with units, parameters, + − × ÷. */
function Expr(p: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return <input class="mk-expr" value={p.value} placeholder={p.placeholder} spellcheck={false} onInput={(e) => p.onChange(e.currentTarget.value)} />;
}

const OPS: [BodyOp, string][] = [['join', 'Join'], ['cut', 'Cut'], ['new', 'New body'], ['intersect', 'Intersect']];

function sketchesOf(p: MechPart, upto: number) {
  return p.features.slice(0, upto).filter((f) => f.type === 'sketch').map((f) => [f.id, f.name] as [string, string]);
}

function PlanePick(p: { value: PlaneRef; onChange: (v: PlaneRef) => void; part: MechPart; upto: number }) {
  const v = p.value;
  const planes = p.part.features.slice(0, p.upto).filter((f) => f.type === 'plane').map((f) => [`plane:${f.id}`, f.name] as [string, string]);
  const key = v.kind === 'std' ? v.name : v.kind === 'plane' ? `plane:${v.feature}` : 'face';
  return (
    <Select value={key} options={[['XY', 'XY plane'], ['XZ', 'XZ plane'], ['YZ', 'YZ plane'], ...planes, ...(v.kind === 'face' ? [['face', 'The picked face'] as [string, string]] : [])]} onChange={(k) => {
      if (k === 'XY' || k === 'XZ' || k === 'YZ') p.onChange({ kind: 'std', name: k });
      else if (k.startsWith('plane:')) p.onChange({ kind: 'plane', feature: k.slice(6) });
    }} />
  );
}

export function FeatureDialog() {
  const d = dialog.value, p = part.value;
  if (!d || !p) return null;
  const f = d.feature;
  const picked = (kind: string) => sel.value.filter((q) => q.kind === kind).length;
  const featuresBefore = p.features.slice(0, d.index).filter((x) => x.type !== 'sketch' && x.type !== 'plane').map((x) => [x.id, x.name] as [string, string]);
  const toggleIn = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const body = (() => {
    switch (f.type) {
      case 'extrude': {
        const ext = f.extent;
        return (
          <>
            <Row label="Profiles" hint="Click closed regions of a sketch in the view (Shift adds)"><span class="mk-picked">{picked('profile') || (f.profiles?.length ?? 0) || 'all of the sketch'}</span></Row>
            <Row label="Sketch"><Select value={f.sketch} options={sketchesOf(p, d.index)} onChange={(v) => setDraft({ sketch: v, profiles: [] })} /></Row>
            <Row label="Extent"><Select value={ext.kind} options={[['distance', 'One side'], ['symmetric', 'Symmetric'], ['two', 'Two sides'], ['through', 'Through all']]} onChange={(k) => setDraft({ extent: (k === 'through' ? { kind: 'through' } : k === 'two' ? { kind: 'two', value: 'value' in ext ? ext.value : '10', value2: '10' } : { kind: k, value: 'value' in ext ? ext.value : '10' }) as Extent })} /></Row>
            {'value' in ext && <Row label={ext.kind === 'symmetric' ? 'Total distance' : 'Distance'}><Expr value={ext.value} onChange={(v) => setDraft({ extent: { ...ext, value: v } as Extent })} /></Row>}
            {ext.kind === 'two' && <Row label="Other side"><Expr value={ext.value2} onChange={(v) => setDraft({ extent: { ...ext, value2: v } })} /></Row>}
            {ext.kind === 'distance' && <Row label="Draft angle" hint="Sides tilt inwards by this angle (negative: outwards), as for parts that come out of a mould"><Expr value={f.taper ?? ''} onChange={(v) => setDraft({ taper: v.trim() && v.trim() !== '0' ? v : undefined })} /></Row>}
            <Check label="Other way" value={!!f.flip} onChange={(v) => setDraft({ flip: v || undefined })} />
            <Row label="Operation"><Select value={f.op} options={OPS} onChange={(v) => setDraft({ op: v })} /></Row>
          </>
        );
      }
      case 'revolve': {
        const sk = p.features.find((x) => x.id === f.sketch);
        const lines = sk?.type === 'sketch' ? sk.geom.filter((q) => q.type === 'line').map((q, i) => [q.id, `${q.construction ? 'Construction line' : 'Line'} ${i + 1}`] as [string, string]) : [];
        return (
          <>
            <Row label="Profiles"><span class="mk-picked">{picked('profile') || (f.profiles?.length ?? 0) || 'all of the sketch'}</span></Row>
            <Row label="Sketch"><Select value={f.sketch} options={sketchesOf(p, d.index)} onChange={(v) => setDraft({ sketch: v, profiles: [] })} /></Row>
            <Row label="Axis"><Select value={f.axis} options={[['X', 'Sketch X axis'], ['Y', 'Sketch Y axis'], ...lines]} onChange={(v) => setDraft({ axis: v })} /></Row>
            <Row label="Angle"><Expr value={f.angle} onChange={(v) => setDraft({ angle: v })} /></Row>
            <Row label="Operation"><Select value={f.op} options={OPS} onChange={(v) => setDraft({ op: v })} /></Row>
          </>
        );
      }
      case 'sweep':
        return (
          <>
            <Row label="Profile sketch"><Select value={f.sketch} options={sketchesOf(p, d.index)} onChange={(v) => setDraft({ sketch: v })} /></Row>
            <Row label="Path sketch"><Select value={f.path} options={[['', '—'], ...sketchesOf(p, d.index)]} onChange={(v) => setDraft({ path: v })} /></Row>
            <Row label="Operation"><Select value={f.op} options={OPS} onChange={(v) => setDraft({ op: v })} /></Row>
            <p class="small muted">Draw the profile across the start of the path (on a plane square to it).</p>
          </>
        );
      case 'loft':
        return (
          <>
            <p class="small muted">The sketches to pass through, in order (one closed region each):</p>
            {sketchesOf(p, d.index).map(([id, name]) => <Check key={id} label={`${f.sketches.includes(id) ? `${f.sketches.indexOf(id) + 1}. ` : ''}${name}`} value={f.sketches.includes(id)} onChange={() => setDraft({ sketches: toggleIn(f.sketches, id) })} />)}
            <Check label="Straight between sections (ruled)" value={!!f.ruled} onChange={(v) => setDraft({ ruled: v || undefined })} />
            <Row label="Operation"><Select value={f.op} options={OPS} onChange={(v) => setDraft({ op: v })} /></Row>
          </>
        );
      case 'fillet': case 'chamfer':
        return (
          <>
            <Row label="Edges" hint="Click edges in the view (Shift adds)"><span class="mk-picked">{picked('edge') || f.edges.length || 'pick edges'}</span></Row>
            {f.type === 'fillet' ? <Row label="Radius"><Expr value={f.radius} onChange={(v) => setDraft({ radius: v })} /></Row> : <Row label="Distance"><Expr value={f.distance} onChange={(v) => setDraft({ distance: v })} /></Row>}
          </>
        );
      case 'shell':
        return (
          <>
            <Row label="Open faces" hint="Click the faces to remove"><span class="mk-picked">{picked('face') || f.faces.length || 'pick faces'}</span></Row>
            <Row label="Wall"><Expr value={f.thickness} onChange={(v) => setDraft({ thickness: v })} /></Row>
          </>
        );
      case 'hole':
        return (
          <>
            <Row label="Sketch" hint="Its points (or circle centres) are where the holes go"><Select value={f.sketch} options={sketchesOf(p, d.index)} onChange={(v) => setDraft({ sketch: v })} /></Row>
            <Row label="Type"><Select value={f.kind} options={[['simple', 'Simple'], ['counterbore', 'Counterbore'], ['countersink', 'Countersink']]} onChange={(v) => setDraft({ kind: v, cbDiameter: f.cbDiameter ?? '10', cbDepth: f.cbDepth ?? '3', csAngle: f.csAngle ?? '90' })} /></Row>
            <Row label="Diameter"><Expr value={f.diameter} onChange={(v) => setDraft({ diameter: v })} /></Row>
            <Row label="Depth"><Select value={f.depth === 'through' ? 'through' : 'depth'} options={[['through', 'Through all'], ['depth', 'To a depth']]} onChange={(v) => setDraft({ depth: v === 'through' ? 'through' : '10' })} /></Row>
            {f.depth !== 'through' && <Row label="Depth"><Expr value={f.depth} onChange={(v) => setDraft({ depth: v })} /></Row>}
            {f.kind !== 'simple' && <Row label={f.kind === 'counterbore' ? 'Counterbore Ø' : 'Countersink Ø'}><Expr value={f.cbDiameter ?? '10'} onChange={(v) => setDraft({ cbDiameter: v })} /></Row>}
            {f.kind === 'counterbore' && <Row label="Counterbore depth"><Expr value={f.cbDepth ?? '3'} onChange={(v) => setDraft({ cbDepth: v })} /></Row>}
            {f.kind === 'countersink' && <Row label="Angle"><Expr value={f.csAngle ?? '90'} onChange={(v) => setDraft({ csAngle: v })} /></Row>}
          </>
        );
      case 'pattern':
        return (
          <>
            <Row label="Kind"><Select value={f.kind} options={[['linear', 'Along a line'], ['circular', 'Around an axis']]} onChange={(v) => setDraft({ kind: v, axis: f.axis ?? 'Z', angle: f.angle ?? '360' })} /></Row>
            <p class="small muted">Features to repeat (none = the whole part):</p>
            {featuresBefore.map(([id, name]) => <Check key={id} label={name} value={f.features.includes(id)} onChange={() => setDraft({ features: toggleIn(f.features, id) })} />)}
            <Row label="Count"><Expr value={f.count} onChange={(v) => setDraft({ count: v })} /></Row>
            {f.kind === 'linear' ? (
              <>
                <Row label="Direction"><Select value={f.direction ?? 'X'} options={[['X', 'X'], ['Y', 'Y'], ['Z', 'Z']]} onChange={(v) => setDraft({ direction: v })} /></Row>
                <Row label="Spacing"><Expr value={f.spacing ?? '20'} onChange={(v) => setDraft({ spacing: v })} /></Row>
                <Row label="Second count"><Expr value={f.count2 ?? '1'} onChange={(v) => setDraft({ count2: v })} /></Row>
                {(f.count2 ?? '1') !== '1' && <>
                  <Row label="Second direction"><Select value={f.direction2 ?? 'Y'} options={[['X', 'X'], ['Y', 'Y'], ['Z', 'Z']]} onChange={(v) => setDraft({ direction2: v })} /></Row>
                  <Row label="Second spacing"><Expr value={f.spacing2 ?? '20'} onChange={(v) => setDraft({ spacing2: v })} /></Row>
                </>}
              </>
            ) : (
              <>
                <Row label="Axis"><Select value={f.axis ?? 'Z'} options={[['X', 'X'], ['Y', 'Y'], ['Z', 'Z']]} onChange={(v) => setDraft({ axis: v })} /></Row>
                <Row label="Total angle"><Expr value={f.angle ?? '360'} onChange={(v) => setDraft({ angle: v })} /></Row>
              </>
            )}
          </>
        );
      case 'mirror':
        return (
          <>
            <p class="small muted">Features to mirror (none = the whole part):</p>
            {featuresBefore.map(([id, name]) => <Check key={id} label={name} value={f.features.includes(id)} onChange={() => setDraft({ features: toggleIn(f.features, id) })} />)}
            <Row label="Mirror plane"><PlanePick value={f.plane} part={p} upto={d.index} onChange={(v) => setDraft({ plane: v })} /></Row>
          </>
        );
      case 'plane':
        return (
          <>
            <Row label="From" hint="A main plane, or click a flat face"><PlanePick value={f.base} part={p} upto={d.index} onChange={(v) => setDraft({ base: v })} /></Row>
            <Row label="Offset"><Expr value={f.offset} onChange={(v) => setDraft({ offset: v })} /></Row>
          </>
        );
      case 'primitive': {
        const sizes: Record<string, [string, string][]> = { box: [['width', 'Width'], ['depth', 'Depth'], ['height', 'Height']], cylinder: [['diameter', 'Diameter'], ['height', 'Height']], sphere: [['diameter', 'Diameter']], cone: [['diameter', 'Base Ø'], ['top', 'Top Ø'], ['height', 'Height']], torus: [['diameter', 'Diameter'], ['tube', 'Tube Ø']] };
        return (
          <>
            <Row label="Shape"><Select value={f.shape} options={[['box', 'Box'], ['cylinder', 'Cylinder'], ['sphere', 'Sphere'], ['cone', 'Cone'], ['torus', 'Torus']]} onChange={(v) => setDraft({ shape: v })} /></Row>
            <Row label="On"><PlanePick value={f.plane} part={p} upto={d.index} onChange={(v) => setDraft({ plane: v })} /></Row>
            <Row label="At x"><Expr value={f.at[0]} onChange={(v) => setDraft({ at: [v, f.at[1]] })} /></Row>
            <Row label="At y"><Expr value={f.at[1]} onChange={(v) => setDraft({ at: [f.at[0], v] })} /></Row>
            {sizes[f.shape].map(([k, l]) => <Row key={k} label={l}><Expr value={f.size[k] ?? ''} onChange={(v) => setDraft({ size: { ...f.size, [k]: v } })} /></Row>)}
            <Row label="Operation"><Select value={f.op} options={OPS} onChange={(v) => setDraft({ op: v })} /></Row>
          </>
        );
      }
      case 'standard': {
        const def = STANDARD_PARTS.find((x) => x.id === f.part) ?? STANDARD_PARTS[0];
        return (
          <>
            <Row label="Part"><Select value={f.part} options={STANDARD_PARTS.map((x) => [x.id, x.name] as [string, string])} onChange={(v) => setDraft({ part: v, params: Object.fromEntries((STANDARD_PARTS.find((x) => x.id === v) ?? def).params.map((q) => [q.key, q.def])) })} /></Row>
            {def.params.map((q) => <Row key={q.key} label={q.label}><Expr value={f.params[q.key] ?? q.def} onChange={(v) => setDraft({ params: { ...f.params, [q.key]: v } })} /></Row>)}
            <Row label="On"><PlanePick value={f.plane} part={p} upto={d.index} onChange={(v) => setDraft({ plane: v })} /></Row>
            <Row label="At x"><Expr value={f.at[0]} onChange={(v) => setDraft({ at: [v, f.at[1]] })} /></Row>
            <Row label="At y"><Expr value={f.at[1]} onChange={(v) => setDraft({ at: [f.at[0], v] })} /></Row>
            <Row label="Operation"><Select value={f.op} options={OPS} onChange={(v) => setDraft({ op: v })} /></Row>
          </>
        );
      }
      case 'import': {
        const files = Object.values(doc.value?.assets ?? {}).filter((a) => /\.(step|stp|iges|igs|stl)$/i.test(a.name));
        return (
          <>
            <Row label="File"><Select value={f.asset} options={[['', files.length ? 'Choose…' : 'Add a STEP, IGES or STL file to Media first'], ...files.map((a) => [a.id, a.name] as [string, string])]} onChange={(v) => setDraft({ asset: v })} /></Row>
            <Row label="Operation"><Select value={f.op} options={OPS} onChange={(v) => setDraft({ op: v })} /></Row>
          </>
        );
      }
    }
    return null;
  })();
  const err = result.value?.errors[f.id];
  return (
    <div class="mk-dialog">
      <div class="mk-dialog-head">
        <b>{featureLabel[f.type]}</b>
        <input class="mk-name" value={f.name} onInput={(e) => setDraft({ name: e.currentTarget.value })} />
      </div>
      <div class="mk-dialog-body">{body}</div>
      {err && <p class="mk-error">{err}</p>}
      <div class="mk-dialog-foot">
        <button onClick={closeDialog}>Cancel</button>
        <button class="primary" onClick={okDialog}>OK</button>
      </div>
    </div>
  );
}

/** Keeps a feature's sketch hidden once used, unless the person shows it. */
export function showSketch(id: string, on: boolean) {
  const h = new Set(hidden.value);
  if (on) h.add(`show:${id}`);
  else h.delete(`show:${id}`);
  hidden.value = h;
}
