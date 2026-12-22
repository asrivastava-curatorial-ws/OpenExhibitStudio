// Diorama designer: printable modular kits (a grid of floor tiles, walls on the cell edges, props
// and the keys, posts and frame pieces that join them, in four steps: layout, parts, preview,
// print) and museum scene dioramas (a case with a sculpted, painted ground, a backdrop, water,
// props, lights and viewpoints). Both can be saved into the exhibit as 3D models, added to a
// scene, or used as a surface to project onto.
import { useEffect, useMemo, useState } from 'preact/hooks';
import '../../styles/diorama.css';
import type { Asset, Diorama, DioramaPiece, Surface } from '../../shared/model';
import { newId } from '../../shared/model';
import { makeLayer } from '../../shared/defs';
import { assetUrl, printHtml, saveFile, upload } from '../../shared/api';
import { doc, scene, update, save, workspace, assetsOf } from '../state';
import { importFiles, registerUploaded } from '../media-import';
import { instSel, instTab } from '../installation';
import { AssetPicker } from '../inspector';
import { openInModel } from '../open-in';
import { Check, Color, Field, Modal, Num, Range, Section, Select, Text, confirmBox, errorToast, toast } from '../../ui/kit';
import { COLLECTIONS, JOINTS, MAGNETS, SCALES, collectionOf, defaultStorey, dims, figureHeight, partDef, scaleLabel, KIT_ONLY } from './catalog';
import { TEMPLATES, bill, edgeOf, fromTemplate, hardware, inGrid, kindOf, kitDims, layout, packPlates, problems, type BillLine } from './kit';
import { adoptKit, readKit, writeKit } from './kitfile';
import { loadCustoms, sceneDims } from './build3d';
import { addDiorama, brush, busy, change, choice, chosen, current, dioId, dioramas, ghostTurn, gizmo, kitTool, level, look, newKit, newScene, open, patchPiece, redraw, removePieces, sceneTool, selLight, selected, show, step, uniqueName, type KitTool, type SceneTool } from './model';
import { GROUND, PAINTS, caseSize, fromPicture, newTerrain, resample, reliefTiles } from './terrain';
import { glbOf, grams, guideHtml, partThumb, picture, printPack, projectionGlb, stlOf } from './print';
import { Viewport, viewCommand } from './viewport';

const safe = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'diorama';
const assets = () => doc.value?.assets ?? {};

/** Scales offered for scene dioramas. */
const SCENE_SCALES = [10, 12, 18, 20, 24, 35, 48, 50, 72, 87, 100, 150, 200];
const BEDS: [string, [number, number]][] = [['180 × 180 (small)', [180, 180]], ['220 × 220', [220, 220]], ['250 × 210', [250, 210]], ['256 × 256', [256, 256]], ['300 × 300 (large)', [300, 300]]];

export function DioramaWorkspace() {
  const d = current();
  useShortcuts();
  useEffect(() => {
    if (dioId.value && !d) dioId.value = '';
  }, [d]);
  const customs = JSON.stringify(d?.custom ?? []);
  useEffect(() => {
    if (!d?.custom?.length) return;
    let live = true;
    loadCustoms(d, doc.value?.assets ?? {}).then((changed) => { if (changed && live) redraw.value++; }).catch(errorToast);
    return () => { live = false; };
  }, [d?.id, customs]);
  if (!d) return <Start />;
  return (
    <div class="dio-ws">
      <TopBar d={d} />
      <div class="dio-main">
        <Steps d={d} />
        <div class="dio-center">
          <ToolBar d={d} />
          <Viewport />
          <StatusBar d={d} />
        </div>
        <Inspector d={d} />
      </div>
      {busy.value && <div class="dio-busy">{busy.value}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- start

function Start() {
  const [dlg, setDlg] = useState<'' | 'kit' | 'scene'>('');
  const list = dioramas();
  return (
    <div class="dio-start">
      <h2>Diorama designer</h2>
      <p class="muted">Design dioramas two ways: a <b>modular kit</b> of floor tiles, walls and props on a grid that prints on any 3D printer and clicks together with keys, or a <b>scene</b> for a display case with a sculpted, painted ground, a backdrop, water, props and lights. Either can become a 3D model in the exhibit or a surface to project onto.</p>
      <div class="row" style={{ gap: '8px', margin: '12px 0' }}>
        <button class="primary" onClick={() => setDlg('kit')}>＋ New modular kit…</button>
        <button onClick={() => setDlg('scene')}>＋ New scene diorama…</button>
        <label class="button" title="A .oexkit file saved from a diorama (here or in another exhibit)">
          Open a kit file…
          <input type="file" accept=".oexkit,.zip,.json" style={{ display: 'none' }} onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) void run('Opening the kit file…', () => openKitFile(f)); }} />
        </label>
      </div>
      {list.length > 0 && (
        <div class="dio-cards">
          {list.map((x) => (
            <button key={x.id} class="card" onClick={() => open(x.id)}>
              <b>{x.name}</b>
              <span class="small muted">{x.kind === 'kit' ? `Kit · ${collectionOf(x.collection).name} · ${x.grid[0]}×${x.grid[1]}${x.grid[2] > 1 ? `×${x.grid[2]}` : ''}` : `Scene · ${caseSize(x).slice(0, 2).join(' × ')} mm`} · 1:{x.scale}</span>
              <span class="small muted">{x.pieces.length} pieces</span>
            </button>
          ))}
        </div>
      )}
      {dlg === 'kit' && <NewKit onClose={() => setDlg('')} />}
      {dlg === 'scene' && <NewScene onClose={() => setDlg('')} />}
    </div>
  );
}

function Swatches(p: { colors: string[] }) {
  return <span class="dio-swatches">{p.colors.slice(0, 5).concat(p.colors[8], p.colors[9]).map((c, i) => <i key={i} style={{ background: c }} />)}</span>;
}

function NewKit(p: { onClose: () => void }) {
  const [name, setName] = useState('Diorama');
  const [col, setCol] = useState('town');
  const [tpl, setTpl] = useState('stage');
  const [scale, setScale] = useState(18);
  const go = () => {
    addDiorama(newKit({ name, collection: col, template: tpl, scale }));
    p.onClose();
  };
  return (
    <Modal title="New modular kit" onClose={p.onClose} wide actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={go}>Create</button></>}>
      <Field label="Name"><Text value={name} onChange={setName} /></Field>
      <Field label="Scale" hint="Sets the grid module and wall height; you can change both later.">
        <Select value={String(scale)} onChange={(v) => setScale(Number(v))} options={SCALES.map((s) => [String(s.n), `${scaleLabel(s.n)} · ${s.cell} mm module`] as [string, string])} />
      </Field>
      <div class="dio-label">Collection</div>
      <div class="dio-cards small">
        {COLLECTIONS.map((c) => (
          <button key={c.id} class={`card${col === c.id ? ' on' : ''}`} onClick={() => setCol(c.id)}>
            <b>{c.name}</b>
            <Swatches colors={c.colors} />
            <span class="small muted">{c.blurb}</span>
          </button>
        ))}
      </div>
      <div class="dio-label">Starting layout</div>
      <div class="dio-cards small">
        {TEMPLATES.map((t) => (
          <button key={t.id} class={`card${tpl === t.id ? ' on' : ''}`} onClick={() => setTpl(t.id)}>
            <b>{t.name}</b>
            <span class="small muted">{t.grid[0]}×{t.grid[1]}{t.grid[2] > 1 ? `×${t.grid[2]}` : ''} · {t.blurb}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function NewScene(p: { onClose: () => void }) {
  const [name, setName] = useState('Scene');
  const [scale, setScale] = useState(87);
  const [size, setSize] = useState<[number, number, number]>([1200, 600, 600]);
  const presets: [string, [number, number, number]][] = [['Table case 1200 × 600', [1200, 600, 600]], ['Wall niche 900 × 400', [900, 400, 500]], ['Large case 2000 × 900', [2000, 900, 900]], ['Box 600 × 400', [600, 400, 400]]];
  const go = () => {
    addDiorama(newScene({ name, scale, size }));
    p.onClose();
  };
  return (
    <Modal title="New scene diorama" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={go}>Create</button></>}>
      <Field label="Name"><Text value={name} onChange={setName} /></Field>
      <Field label="Scale" hint="Props and models are made at this scale.">
        <Select value={String(scale)} onChange={(v) => setScale(Number(v))} options={SCENE_SCALES.map((n) => [String(n), scaleLabel(n)] as [string, string])} />
      </Field>
      <Field label="Case (inside, millimetres)">
        <div class="row" style={{ gap: '6px', flexWrap: 'wrap' }}>
          {presets.map(([l, s]) => <button key={l} class={`small${size.join() === s.join() ? ' active' : ''}`} onClick={() => setSize(s)}>{l}</button>)}
        </div>
        <div class="dio-vec">
          <label>W<Num value={size[0]} min={100} max={6000} onChange={(v) => setSize([v, size[1], size[2]])} /></label>
          <label>D<Num value={size[1]} min={100} max={4000} onChange={(v) => setSize([size[0], v, size[2]])} /></label>
          <label>H<Num value={size[2]} min={100} max={3000} onChange={(v) => setSize([size[0], size[1], v])} /></label>
        </div>
      </Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- top bar

function TopBar(p: { d: Diorama }) {
  const d = p.d;
  const remove = async () => {
    if (!(await confirmBox(`Delete the diorama “${d.name}”?`, 'Models already saved into the exhibit stay.', 'Delete', true))) return;
    const id = d.id;
    update((x) => void (x.dioramas = (x.dioramas ?? []).filter((y) => y.id !== id)));
    dioId.value = '';
  };
  return (
    <div class="dio-top">
      <select value={d.id} onChange={(e) => open(e.currentTarget.value)} title="Diorama">
        {dioramas().map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
      <button class="small" onClick={() => (dioId.value = '')} title="All dioramas">All…</button>
      <span class={`pill${d.kind === 'kit' ? ' green' : ''}`}>{d.kind === 'kit' ? 'Kit' : 'Scene'} · 1:{d.scale}</span>
      <span class="sep" />
      <div class="dio-seg" title="Views (Home frames everything)">
        <button onClick={() => viewCommand.current?.('iso')}>Iso</button>
        <button onClick={() => viewCommand.current?.('front')}>Front</button>
        <button onClick={() => viewCommand.current?.('left')}>Side</button>
        <button onClick={() => viewCommand.current?.('top')}>Top</button>
      </div>
      <span class="grow" />
      <button class="small" onClick={() => run('Saving the 3D model…', () => saveModel(d).then((a) => toast(`Saved ${a.name} in the exhibit (3D model layers can show it)`, 'ok')))} title="The assembled diorama as a GLB model in the exhibit's media">Save as 3D model</button>
      <button class="small" onClick={() => run('Adding to the scene…', () => addToScene(d))} title="Save it as a 3D model and add a 3D model layer to the current scene">Add to scene</button>
      <button class="small" onClick={() => run('Making the projection surface…', () => projectOnto(d))} title="A white projection surface of this diorama in the installation, mapped from above">Project onto it</button>
      <button class="small" onClick={() => run('Making a picture…', async () => { const path = await saveFile(`${safe(d.name)}.png`, await picture(d, assets()), [{ name: 'PNG picture', ext: ['png'] }], 'Save a picture'); if (path) toast(`Saved ${path}`, 'ok'); })}>Picture…</button>
      <button class="small" onClick={() => run('Writing the kit file…', async () => { const path = await saveFile(`${safe(d.name)}.oexkit`, await writeKit(d, doc.value?.assets ?? {}, readAsset), [{ name: 'Diorama kit', ext: ['oexkit'] }], 'Save a kit file'); if (path) toast(`Saved ${path}`, 'ok'); })} title="The design and the models it uses in one file, to open in another exhibit">Kit file…</button>
      <button class="small danger" onClick={remove} title="Delete this diorama">Delete</button>
    </div>
  );
}

async function readAsset(a: Asset): Promise<Uint8Array> {
  const r = await fetch(assetUrl(a));
  if (!r.ok) throw new Error(`${a.name}: could not be read`);
  return new Uint8Array(await r.arrayBuffer());
}

/** Adds the diorama in a kit file to the exhibit, its models added to the media. */
export async function openKitFile(f: Blob) {
  const kit = await readKit(f);
  const map: Record<string, string> = {};
  const files = kit.models.map((m) => new File([m.data as Uint8Array<ArrayBuffer>], `${safe(m.name) || m.id}${/\.[A-Za-z0-9]+$/.exec(m.file)?.[0] ?? '.glb'}`));
  const added = files.length ? await importFiles(files) : [];
  kit.models.forEach((m, i) => { if (added[i]) map[m.id] = added[i].id; });
  const d = adoptKit(kit.diorama, map, newId);
  d.name = uniqueName(d.name);
  addDiorama(d);
  const lost = kit.models.length - Object.keys(map).length;
  toast(`Opened “${d.name}”${lost ? ` (${lost} model${lost > 1 ? 's' : ''} could not be added)` : ''}`, lost ? 'warn' : 'ok');
}

/** Makes a part from one of the exhibit's models. */
function CustomPartDialog(p: { d: Diorama; kind: 'floor' | 'wall' | 'prop'; onClose: () => void }) {
  const models = assetsOf('model');
  const [asset, setAsset] = useState(models[0]?.id ?? '');
  const [kind, setKind] = useState(p.kind);
  const [name, setName] = useState('');
  const [turn, setTurn] = useState('0,0,0');
  const make = () => {
    const a = models.find((m) => m.id === asset);
    if (!a) return;
    const cp = { id: newId('DC'), name: name.trim() || a.name.replace(/\.[^.]+$/, ''), kind, asset, turn: turn.split(',').map(Number) as [number, number, number] };
    change((x) => void (x.custom ??= []).push(cp));
    choice.value = { ...choice.value, [kind]: `custom:${cp.id}` };
    kitTool.value = kind;
    p.onClose();
  };
  return (
    <Modal title="Make a part from a model" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" disabled={!asset} onClick={make}>Make the part</button></>}>
      {!models.length && <p class="muted">Add a 3D model (GLB, glTF, OBJ, STL, PLY…) to the exhibit's media first.</p>}
      {models.length > 0 && (
        <>
          <Field label="Model"><Select value={asset} onChange={setAsset} options={models.map((m) => [m.id, m.name] as [string, string])} /></Field>
          <Field label="Name"><Text value={name} placeholder="the model's name" onChange={setName} /></Field>
          <Field label="It becomes" hint={kind === 'floor' ? 'The model stands on a plain floor tile, as large as fits inside the walls: the tile joins like any other.' : kind === 'wall' ? 'The model covers the front of a plain wall panel (at most 0.4 of a cell deep): it stands in the grooves like any wall.' : 'A prop: one model unit is a real metre; kits shrink props to fit their cell.'}>
            <Select value={kind} onChange={(v) => setKind(v as typeof kind)} options={[['floor', 'Floor tile decoration'], ['wall', 'Wall decoration'], ['prop', 'Prop']]} />
          </Field>
          <Field label="Turn" hint="Models made lying down (Z up) stand up with “Stand it up”.">
            <Select value={turn} onChange={setTurn} options={[['0,0,0', 'As it is'], ['-90,0,0', 'Stand it up'], ['90,0,0', 'Lay it down'], ['0,90,0', 'A quarter turn'], ['0,180,0', 'Half a turn'], ['180,0,0', 'Upside down']]} />
          </Field>
        </>
      )}
    </Modal>
  );
}

async function run(what: string, fn: () => Promise<unknown>) {
  busy.value = what;
  try {
    await fn();
  } catch (e) {
    errorToast(e);
  } finally {
    busy.value = '';
  }
}

async function storeGlb(name: string, blob: Blob): Promise<Asset> {
  const raw = await upload(`/api/project/upload?name=${encodeURIComponent(`${safe(name)}.glb`)}`, blob, 'model/gltf-binary');
  const [asset] = registerUploaded([raw]);
  if (!asset) throw new Error('The model could not be stored');
  return asset;
}

export async function saveModel(d: Diorama): Promise<Asset> {
  const asset = await storeGlb(d.name, await glbOf(d, assets()));
  await save();
  return asset;
}

async function addToScene(d: Diorama) {
  const s = scene.value;
  if (!s) throw new Error('Open a scene first (Screens)');
  const asset = await saveModel(d);
  const l = makeLayer('model', 0, 0);
  const w = Math.round(s.width * 0.6), h = Math.round(s.height * 0.6);
  Object.assign(l, { name: d.name, w, h, x: Math.round((s.width - w) / 2), y: Math.round((s.height - h) / 2) });
  l.props.asset = asset.id;
  update((x) => void x.scenes.find((y) => y.id === s.id)?.layers.push(l));
  await save();
  toast(`Added to the scene “${s.name}” as a 3D model layer`, 'ok');
}

async function projectOnto(d: Diorama) {
  const x = doc.value!;
  const asset = await storeGlb(`${d.name} projection`, await projectionGlb(d, assets()));
  const surf: Surface = {
    id: newId('F'), name: `${d.name} (diorama)`, shape: 'mesh', mesh: asset.id, width: 1, height: 1, depth: 1, radius: 1, arc: 180, tilt: 0,
    faces: [true, true, false, true, false, false], position: [0, 0.8, -1.2], rotation: [0, 0, 0], side: 'outside',
    content: { screen: x.screens[0]?.id ?? '', mapping: 'uv' },
  };
  update((y) => void y.installation.surfaces.push(surf));
  await save();
  instSel.value = { kind: 'surface', id: surf.id };
  instTab.value = '3d';
  workspace.value = 'installation';
  toast('Added as a projection surface: place your projectors in Installation ▸ 3D, then make content as a top-down map of the diorama.', 'ok', 8000);
}

// ---------------------------------------------------------------- steps (left)

const KIT_STEPS: [string, string][] = [['layout', 'Layout'], ['parts', 'Parts'], ['preview', 'Preview'], ['print', 'Print']];
const SCENE_STEPS: [string, string][] = [['case', 'Case'], ['ground', 'Ground'], ['props', 'Props'], ['lights', 'Lights'], ['views', 'Views'], ['print', 'Print']];

function Steps(p: { d: Diorama }) {
  const list = p.d.kind === 'kit' ? KIT_STEPS : SCENE_STEPS;
  const cur = list.some(([id]) => id === step.value) ? step.value : list[0][0];
  return (
    <div class="dio-steps">
      <div class="dio-step-tabs">
        {list.map(([id, label], i) => (
          <button key={id} class={cur === id ? 'on' : ''} onClick={() => goStep(p.d, id)}>
            <span class="n">{i + 1}</span>{label}
          </button>
        ))}
      </div>
      <div class="dio-step-body">
        {p.d.kind === 'kit' ? (
          cur === 'layout' ? <KitLayout d={p.d} /> : cur === 'parts' ? <KitParts d={p.d} /> : cur === 'preview' ? <Preview d={p.d} /> : <KitPrint d={p.d} />
        ) : cur === 'case' ? <SceneCase d={p.d} /> : cur === 'ground' ? <SceneGround d={p.d} /> : cur === 'props' ? <SceneProps d={p.d} /> : cur === 'lights' ? <SceneLights d={p.d} /> : cur === 'views' ? <SceneViews d={p.d} /> : <ScenePrint d={p.d} />}
      </div>
    </div>
  );
}

function goStep(d: Diorama, id: string) {
  step.value = id;
  if (d.kind === 'kit') {
    if (id === 'parts' && kitTool.value === 'select') kitTool.value = 'floor';
    if (id !== 'parts') kitTool.value = 'select';
  } else {
    sceneTool.value = id === 'ground' ? (sceneTool.value === 'paint' ? 'paint' : 'sculpt') : id === 'props' ? (sceneTool.value === 'scatter' ? 'scatter' : 'place') : 'select';
  }
}

function Stepper(p: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <div class="dio-stepper">
      <span>{p.label}</span>
      <button class="small" disabled={p.value <= p.min} onClick={() => p.onChange(p.value - 1)}>−</button>
      <b>{p.value}</b>
      <button class="small" disabled={p.value >= p.max} onClick={() => p.onChange(p.value + 1)}>＋</button>
    </div>
  );
}

function KitLayout(p: { d: Diorama }) {
  const d = p.d;
  const k = kitDims(d);
  const [W, L, H] = d.grid;
  const setGrid = (g: [number, number, number]) => {
    const outside = d.pieces.filter((x) => {
      const kind = kindOf(x.part);
      return !(kind === 'wall' ? inGrid({ ...d, grid: g }, edgeOf(x.rotation), x.x, x.y, x.z) : inGrid({ ...d, grid: g }, 'cell', x.x, x.y, x.z));
    }).map((x) => x.id);
    change((x) => {
      x.grid = g;
      x.pieces = x.pieces.filter((y) => !outside.includes(y.id));
    }, 'dio-grid');
    if (level.value >= g[2]) level.value = g[2] - 1;
    if (outside.length) toast(`${outside.length} piece${outside.length > 1 ? 's' : ''} outside the new grid removed`, 'info');
  };
  const setScale = (n: number) => {
    const s = SCALES.find((x) => x.n === n);
    change((x) => {
      x.scale = n;
      if (s) {
        x.cell = s.cell;
        x.storey = s.storey;
      }
    });
  };
  const [tpl, setTpl] = useState('');
  const applyTemplate = async (id: string) => {
    const t = TEMPLATES.find((x) => x.id === id)!;
    if (d.pieces.length && !(await confirmBox(`Start again from “${t.name}”?`, 'The pieces placed now are replaced (Undo brings them back).', 'Replace'))) return;
    const made = fromTemplate(t, d.collection, d, () => newId('DP'));
    change((x) => Object.assign(x, made));
    level.value = 0;
    setTpl('');
  };
  const frame = d.base === 'frame' ? 2 * k.frame : 0;
  return (
    <div>
      <Field label="Name"><Text value={d.name} onChange={(v) => change((x) => void (x.name = v), 'dio-name')} /></Field>
      <Field label="Scale">
        <Select value={String(d.scale)} onChange={(v) => setScale(Number(v))} options={SCALES.map((s) => [String(s.n), scaleLabel(s.n)] as [string, string])} />
      </Field>
      <div class="dio-two">
        <Field label="Module (mm)"><Num value={d.cell} min={10} max={200} onChange={(v) => change((x) => void (x.cell = v), 'dio-cell')} /></Field>
        <Field label="Wall height (mm)"><Num value={Math.round(k.storey)} min={8} max={600} onChange={(v) => change((x) => void (x.storey = v), 'dio-storey')} /></Field>
      </div>
      {(d.storey && d.storey !== defaultStorey(d.scale, d.cell)) || SCALES.find((s) => s.n === d.scale && s.cell !== d.cell) ? (
        <button class="small" onClick={() => setScale(d.scale)}>Use the scale's module and wall height</button>
      ) : null}
      <div class="dio-label">Grid</div>
      <Stepper label="Width" value={W} min={1} max={16} onChange={(v) => setGrid([v, L, H])} />
      <Stepper label="Length" value={L} min={1} max={16} onChange={(v) => setGrid([W, v, H])} />
      <Stepper label="Levels" value={H} min={1} max={6} onChange={(v) => setGrid([W, L, v])} />
      <p class="small muted">{W * k.cell} × {L * k.cell} mm{frame ? ` (${W * k.cell + frame} × ${L * k.cell + frame} with the frame)` : ''} · {H} level{H > 1 ? 's' : ''} of {Math.round(k.pitch)} mm · figure {figureHeight(d.scale)} mm</p>
      <Check value={d.base === 'frame'} onChange={(v) => change((x) => void (x.base = v ? 'frame' : 'none'))} label="Display frame" hint="Border pieces round the base, keyed to the tiles; outer walls sit in their grooves." />
      <Field label="Colours" hint="The colour scheme of every part (parts can come from any collection).">
        <Select value={d.collection} onChange={(v) => change((x) => void (x.collection = v))} options={COLLECTIONS.map((c) => [c.id, c.name] as [string, string])} />
      </Field>
      <div class="dio-label">Start from a layout</div>
      <div class="dio-tpls">
        {TEMPLATES.map((t) => <button key={t.id} class={`small${tpl === t.id ? ' active' : ''}`} title={t.blurb} onClick={() => applyTemplate(t.id)}>{t.name}</button>)}
      </div>
      <button class="primary" style={{ marginTop: '12px', width: '100%' }} onClick={() => goStep(d, 'parts')}>Next: add parts →</button>
    </div>
  );
}

const TOOL_HELP: Record<KitTool, string> = {
  select: 'Click a piece to select it (Shift adds). R turns it, Delete removes it. Drag to orbit.',
  floor: 'Click or drag over the grid to lay tiles. Alt removes. Right drag orbits, the wheel zooms.',
  wall: 'Click a cell edge to put a wall there; click it again to turn its decorated side round. Drag along edges for runs of wall. Alt removes.',
  prop: 'Click a cell to place the prop (R turns it first). Click a prop to select it. Alt removes.',
  erase: 'Click or drag over pieces to remove them.',
};

function KitParts(p: { d: Diorama }) {
  const d = p.d;
  const t = kitTool.value;
  const colName = choice.value.collection || d.collection;
  const c = collectionOf(colName);
  const k = kitDims(d);
  const colors = collectionOf(d.collection).colors;
  const kind = t === 'wall' ? 'wall' : t === 'prop' ? 'prop' : 'floor';
  const list = kind === 'floor' ? c.floors : kind === 'wall' ? c.walls : c.props;
  // Roofs, stairwells, parapets and railings: floor tiles and walls of their own.
  const extras = kind === 'prop' ? [] : c.roofs.filter((id) => partDef(id)?.kind === kind);
  const own = (d.custom ?? []).filter((x) => x.kind === kind);
  const models = kind === 'prop' ? assetsOf('model') : [];
  const pick = (id: string) => (choice.value = { ...choice.value, [kind]: id });
  const cur = chosen(kind);
  const [making, setMaking] = useState(false);
  const button = (id: string) => (
    <button key={id} class={`dio-part${cur === id ? ' on' : ''}`} title={partDef(id)?.name} onClick={() => { pick(id); if (t === 'select' || t === 'erase') kitTool.value = kind as KitTool; }}>
      <img src={partThumb(id, k, colors)} alt="" />
      <span>{partDef(id)?.name}</span>
    </button>
  );
  return (
    <div>
      <Field label="Collection">
        <Select value={c.id} onChange={(v) => (choice.value = { ...choice.value, collection: v })} options={COLLECTIONS.map((x) => [x.id, x.name] as [string, string])} />
      </Field>
      <div class="dio-label">{kind === 'floor' ? 'Floors' : kind === 'wall' ? 'Walls' : 'Props'}{t === 'select' || t === 'erase' ? <span class="muted"> (choose Floor, Wall or Prop to place)</span> : null}</div>
      <div class="dio-parts">
        {list.map(button)}
        {models.map((a) => (
          <button key={a.id} class={`dio-part${cur === `asset:${a.id}` ? ' on' : ''}`} title={a.name} onClick={() => pick(`asset:${a.id}`)}>
            <span class="dio-model-icon">⬢</span>
            <span>{a.name}</span>
          </button>
        ))}
      </div>
      {extras.length > 0 && (
        <>
          <div class="dio-label">{kind === 'floor' ? 'Roofs and stairwells' : 'Parapets and railings'}</div>
          <div class="dio-parts">{extras.map(button)}</div>
        </>
      )}
      {own.length > 0 && (
        <>
          <div class="dio-label">Your parts</div>
          <div class="dio-parts">{own.map((x) => button(`custom:${x.id}`))}</div>
        </>
      )}
      <button class="small" style={{ marginTop: '8px' }} onClick={() => setMaking(true)} title="Fit one of the exhibit's models onto a floor tile or a wall panel of this kit (or use it as a prop)">＋ Make a part from a model…</button>
      {making && <CustomPartDialog d={d} kind={kind} onClose={() => setMaking(false)} />}
      <p class="small muted" style={{ marginTop: '8px' }}>{TOOL_HELP[t]}{kind === 'floor' && partDef(cur)?.directional ? ' This one faces a way: R turns it before you place it.' : ''}</p>
    </div>
  );
}

function Preview(p: { d: Diorama }) {
  const d = p.d;
  return (
    <div>
      <Field label="Lighting">
        <Select value={look.value} onChange={(v) => (look.value = v)} options={[['studio', 'Studio'], ['warm', 'Warm sun'], ['cool', 'Daylight'], ['evening', 'Evening']]} />
      </Field>
      {d.kind === 'kit' && <Check value={show.value.figure} onChange={(v) => (show.value = { ...show.value, figure: v })} label={`Scale figure (${figureHeight(d.scale)} mm)`} />}
      {d.kind === 'kit' && <Check value={show.value.upper} onChange={(v) => (show.value = { ...show.value, upper: v })} label="Show all levels" hint="Otherwise levels above the one being edited are hidden." />}
      {d.kind === 'kit' && <Check value={show.value.keys} onChange={(v) => (show.value = { ...show.value, keys: v })} label="Show the keys under the floor" />}
      <Check value={show.value.grid} onChange={(v) => (show.value = { ...show.value, grid: v })} label="Grid" />
      <p class="small muted">Orbit with the right mouse button, pan with the middle one (or Shift + right), zoom with the wheel. Iso, Front, Side and Top are above the view.</p>
      <button class="primary" style={{ width: '100%' }} onClick={() => { show.value = { ...show.value, upper: true }; goStep(d, d.kind === 'kit' ? 'print' : 'print'); }}>Next: print →</button>
    </div>
  );
}

function PlateDrawing(p: { plate: { items: { x: number; z: number; w: number; d: number }[] }; bed: [number, number] }) {
  const s = 120 / Math.max(p.bed[0], p.bed[1]);
  return (
    <svg class="dio-plate" width={p.bed[0] * s} height={p.bed[1] * s} viewBox={`0 0 ${p.bed[0]} ${p.bed[1]}`}>
      <rect x="0" y="0" width={p.bed[0]} height={p.bed[1]} class="bed" />
      {p.plate.items.map((it, i) => <rect key={i} x={it.x - it.w / 2} y={it.z - it.d / 2} width={it.w} height={it.d} class="item" />)}
    </svg>
  );
}

function KitPrint(p: { d: Diorama }) {
  const d = p.d;
  const k = kitDims(d);
  const colors = collectionOf(d.collection).colors;
  const json = JSON.stringify([d.pieces, d.grid, d.cell, d.storey, d.scale, d.fit, d.base, d.bed, d.joints, d.magnet, d.custom, redraw.value]);
  const lines = useMemo(() => bill(d), [json]);
  const hw = useMemo(() => hardware(d), [json]);
  const bed = (d.bed ?? [256, 256]) as [number, number];
  const packed = useMemo(() => packPlates(lines, bed), [json]);
  const issues = useMemo(() => problems(d), [json]);
  const total = lines.reduce((n, l) => n + l.count, 0);
  const g = lines.reduce((n, l) => n + grams(l.volume) * l.count, 0);
  const bedKey = BEDS.find(([, b]) => b.join() === bed.join())?.[0] ?? 'custom';
  return (
    <div>
      <Field label="Printer bed (mm)">
        <Select value={bedKey} onChange={(v) => { const b = BEDS.find(([n]) => n === v); if (b) change((x) => void (x.bed = [...b[1]])); }} options={[...BEDS.map(([n]) => [n, n] as [string, string]), ['custom', 'Other size']]} />
        <div class="dio-two">
          <Num value={bed[0]} min={80} max={1000} onChange={(v) => change((x) => void (x.bed = [v, bed[1]]), 'dio-bed')} />
          <Num value={bed[1]} min={80} max={1000} onChange={(v) => change((x) => void (x.bed = [bed[0], v]), 'dio-bed')} />
        </div>
      </Field>
      <Field label="Tiles join with" hint={k.joint === 'magnets' ? 'Round pockets under each tile edge take magnets; the tiles stand on a steel sheet. The slab grows if the magnets need it.' : k.joint === 'clips' ? 'Dog-bone clips: rounder than keys, more forgiving to print and to press in.' : 'Bow-tie keys pressed into pockets under the tiles.'}>
        <Select value={k.joint} onChange={(v) => change((x) => void (x.joints = v === 'keys' ? undefined : v))} options={JOINTS} />
      </Field>
      {k.joint === 'magnets' && (
        <Field label="Magnets (mm)">
          <Select value={k.magnet.join('x')} onChange={(v) => change((x) => void (x.magnet = v.split('x').map(Number) as [number, number]))} options={MAGNETS.map(([dm, h]) => [`${dm}x${h}`, `${dm} × ${h} mm`] as [string, string])} />
        </Field>
      )}
      <Field label={`Fit clearance: ${k.fit.toFixed(2)} mm`} hint={k.joint === 'magnets' ? 'Gap round the magnet pockets. Larger if magnets are tight, smaller if loose.' : 'Gap in slots and pockets. Larger if keys or clips are tight, smaller if loose.'}>
        <Range value={k.fit} min={0} max={0.5} step={0.05} onChange={(v) => change((x) => void (x.fit = Math.round(v * 100) / 100), 'dio-fit')} />
      </Field>
      {issues.length > 0 && <div class="dio-warn">{issues.map((x) => <div key={x}>⚠ {x}</div>)}</div>}
      {packed.tooBig.length > 0 && <div class="dio-warn">⚠ Larger than the bed: {packed.tooBig.join(', ')}</div>}
      <div class="dio-label">{total} pieces · {lines.length} different · about {Math.round(g)} g</div>
      <table class="dio-bill">
        <tbody>
          {lines.map((l: BillLine) => (
            <tr key={l.part}>
              <td><img src={partThumb(l.part, k, colors)} alt="" /></td>
              <td>{l.name}{l.supports && <span class="pill" title="Overhangs: print with supports">S</span>}<div class="small muted">{l.size.map(Math.round).join(' × ')} mm</div></td>
              <td class="num">×{l.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {hw.length > 0 && <div class="small" style={{ margin: '6px 0' }}>{hw.map((h) => <div key={h.name}>To buy: {h.count} × {h.name}</div>)}</div>}
      <div class="dio-label">{packed.plates.length} plate{packed.plates.length === 1 ? '' : 's'}</div>
      <div class="dio-plates">{packed.plates.map((pl, i) => <PlateDrawing key={i} plate={pl} bed={bed} />)}</div>
      <div class="dio-actions">
        <button class="primary" onClick={() => run('Making the print pack…', async () => {
          const blob = await printPack(d, assets(), (s) => (busy.value = s));
          const path = await saveFile(`${safe(d.name)} print pack.zip`, blob, [{ name: 'ZIP', ext: ['zip'] }], 'Save the print pack');
          if (path) toast(`Saved ${path}`, 'ok');
        })} title="An STL per part, a 3MF per printer bed, the guide and parts list">Print pack (ZIP)…</button>
        <button onClick={() => run('Making the guide…', async () => printHtml(await guideHtml(d, assets(), true), `${d.name} — guide`))}>Assembly guide…</button>
        <button onClick={() => run('Making the STL…', async () => {
          const path = await saveFile(`${safe(d.name)} assembled.stl`, await stlOf(d, assets()), [{ name: 'STL', ext: ['stl'] }], 'Export the assembled diorama');
          if (path) toast(`Saved ${path}`, 'ok');
        })} title="The whole diorama as one STL (to look at, or to print small dioramas in one go)">Assembled STL…</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- scene steps

function SceneCase(p: { d: Diorama }) {
  const d = p.d;
  const [w, depth, h] = caseSize(d);
  const bd = d.backdrop ?? { shape: 'curved' as const, color: '#9cc3e6' };
  const setCase = (c: [number, number, number]) => change((x) => {
    x.case = c;
    if (x.terrain) x.terrain = resample(x.terrain, x.terrain.cols, x.terrain.rows);
  }, 'dio-case');
  const spacing = d.terrain ? Math.round(w / (d.terrain.cols - 1)) : 10;
  return (
    <div>
      <Field label="Name"><Text value={d.name} onChange={(v) => change((x) => void (x.name = v), 'dio-name')} /></Field>
      <Field label="Scale"><Select value={String(d.scale)} onChange={(v) => change((x) => void (x.scale = Number(v)))} options={SCENE_SCALES.map((n) => [String(n), scaleLabel(n)] as [string, string])} /></Field>
      <Field label="Case inside (mm)">
        <div class="dio-vec">
          <label>W<Num value={w} min={100} max={6000} onChange={(v) => setCase([v, depth, h])} /></label>
          <label>D<Num value={depth} min={100} max={4000} onChange={(v) => setCase([w, v, h])} /></label>
          <label>H<Num value={h} min={100} max={3000} onChange={(v) => setCase([w, depth, v])} /></label>
        </div>
      </Field>
      <Field label="Ground detail" hint="Distance between ground points (finer is smoother and heavier).">
        <Select value={String(spacing <= 6 ? 5 : spacing <= 14 ? 10 : 20)} onChange={(v) => change((x) => {
          const s = Number(v);
          const cols = Math.max(8, Math.min(257, Math.round(w / s) + 1)), rows = Math.max(8, Math.min(257, Math.round(depth / s) + 1));
          x.terrain = x.terrain ? resample(x.terrain, cols, rows) : newTerrain(w, depth, s);
        })} options={[['20', 'Coarse (20 mm)'], ['10', 'Normal (10 mm)'], ['5', 'Fine (5 mm)']]} />
      </Field>
      <div class="dio-label">Backdrop</div>
      <Select value={bd.shape} onChange={(v) => change((x) => void (x.backdrop = { ...bd, shape: v }))} options={[['curved', 'Curved (cyclorama)'], ['flat', 'Flat back wall'], ['none', 'None']]} />
      {bd.shape !== 'none' && (
        <>
          <Field label="Colour"><Color value={bd.color} onChange={(v) => change((x) => void (x.backdrop = { ...bd, color: v }), 'dio-bd')} /></Field>
          <Field label="Painted backdrop picture" hint="Runs along the whole backdrop (a wide panorama suits the curved one).">
            <AssetPicker value={bd.image ?? ''} kind="image" onChange={(v) => change((x) => void (x.backdrop = { ...bd, image: v || undefined }))} />
          </Field>
        </>
      )}
      <Check value={d.glass !== false} onChange={(v) => change((x) => void (x.glass = v))} label="Show the glass case outline" />
    </div>
  );
}

function SceneGround(p: { d: Diorama }) {
  const d = p.d;
  const b = brush.value;
  const set = (o: Partial<typeof b>) => (brush.value = { ...b, ...o });
  const [pic, setPic] = useState('');
  const [low, setLow] = useState(5);
  const [high, setHigh] = useState(120);
  const relief = async () => {
    const a = assets()[pic];
    if (!a) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = (await import('../../shared/api')).assetUrl(a);
    await img.decode();
    change((x) => {
      const t = structuredClone(x.terrain ?? newTerrain(...(caseSize(x).slice(0, 2) as [number, number])));
      fromPicture(t, img, low, high);
      x.terrain = t;
    });
    toast('Ground shaped from the picture', 'ok');
  };
  return (
    <div>
      <div class="dio-seg wide">
        <button class={sceneTool.value === 'sculpt' ? 'active' : ''} onClick={() => (sceneTool.value = 'sculpt')}>Sculpt</button>
        <button class={sceneTool.value === 'paint' ? 'active' : ''} onClick={() => (sceneTool.value = 'paint')}>Paint</button>
        <button class={sceneTool.value === 'select' ? 'active' : ''} onClick={() => (sceneTool.value = 'select')}>Look</button>
      </div>
      {sceneTool.value === 'sculpt' && (
        <Field label="Brush">
          <Select value={b.mode === 'paint' ? 'raise' : b.mode} onChange={(v) => set({ mode: v })} options={[['raise', 'Raise (Shift lowers)'], ['lower', 'Lower'], ['smooth', 'Smooth'], ['flatten', 'Flatten'], ['noise', 'Roughen']]} />
        </Field>
      )}
      {sceneTool.value === 'paint' && (
        <div class="dio-paints">
          {PAINTS.map(([c, n]) => <button key={c} class={b.color === c ? 'on' : ''} title={n} style={{ background: c }} onClick={() => set({ color: c })} />)}
          <Color value={b.color} onChange={(v) => set({ color: v })} />
        </div>
      )}
      <Field label={`Size: ${Math.round(b.radius)} mm`}><Range value={b.radius} min={5} max={400} onChange={(v) => set({ radius: v })} /></Field>
      <Field label={`Strength: ${Math.round(b.strength * 100)} %`}><Range value={b.strength} min={0.05} max={1} step={0.05} onChange={(v) => set({ strength: v })} /></Field>
      <p class="small muted">Drag on the ground. [ and ] change the size. Right drag orbits.</p>
      <div class="dio-label">Water</div>
      <Check value={!!d.water} onChange={(v) => change((x) => void (x.water = v ? { level: GROUND - 5, color: '#3d86b8' } : undefined))} label="Water surface" hint="Lower the ground below it (Sculpt, Shift) for rivers and lakes." />
      {d.water && (
        <div class="dio-two">
          <Field label="Height (mm)"><Num value={d.water.level} min={0} max={caseSize(d)[2]} onChange={(v) => change((x) => void (x.water = { ...x.water!, level: v }), 'dio-water')} /></Field>
          <Field label="Colour"><Color value={d.water.color} onChange={(v) => change((x) => void (x.water = { ...x.water!, color: v }), 'dio-water')} /></Field>
        </div>
      )}
      <div class="dio-label">Relief from a picture</div>
      <p class="small muted">Dark is low, light is high: elevation maps, contour drawings, a painted heightmap.</p>
      <AssetPicker value={pic} kind="image" onChange={setPic} />
      <div class="dio-two">
        <Field label="Lowest (mm)"><Num value={low} min={0} max={500} onChange={setLow} /></Field>
        <Field label="Highest (mm)"><Num value={high} min={1} max={1000} onChange={setHigh} /></Field>
      </div>
      <button class="small" disabled={!pic} onClick={() => relief().catch(errorToast)}>Shape the ground</button>
      <button class="small" style={{ marginLeft: '6px' }} onClick={() => change((x) => {
        if (!x.terrain) return;
        x.terrain = { ...x.terrain, heights: x.terrain.heights.map(() => GROUND) };
      })}>Flatten all</button>
    </div>
  );
}

function SceneProps(p: { d: Diorama }) {
  const d = p.d;
  const b = brush.value;
  const all = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const c of [collectionOf('nature'), ...COLLECTIONS]) for (const id of c.props) if (!seen.has(id) && !KIT_ONLY.has(id)) { seen.add(id); out.push(id); }
    return out;
  }, []);
  const sd = sceneDims(d);
  const colors = collectionOf(d.collection).colors;
  const cur = chosen('prop');
  const models = assetsOf('model');
  return (
    <div>
      <div class="dio-seg wide">
        <button class={sceneTool.value === 'place' ? 'active' : ''} onClick={() => (sceneTool.value = 'place')} title="P">Place</button>
        <button class={sceneTool.value === 'scatter' ? 'active' : ''} onClick={() => (sceneTool.value = 'scatter')} title="C">Scatter</button>
        <button class={sceneTool.value === 'select' ? 'active' : ''} onClick={() => (sceneTool.value = 'select')} title="V">Select</button>
      </div>
      {sceneTool.value === 'scatter' && (
        <>
          <Field label={`Area: ${Math.round(b.radius)} mm`}><Range value={b.radius} min={10} max={400} onChange={(v) => (brush.value = { ...b, radius: v })} /></Field>
          <Field label={`Spacing: ${Math.round(b.spacing)} mm`}><Range value={b.spacing} min={5} max={300} onChange={(v) => (brush.value = { ...b, spacing: v })} /></Field>
        </>
      )}
      {sceneTool.value === 'place' && <Check value={b.vary} onChange={(v) => (brush.value = { ...b, vary: v })} label="Vary turn and size" />}
      <Field label="Colours"><Select value={d.collection} onChange={(v) => change((x) => void (x.collection = v))} options={COLLECTIONS.map((c) => [c.id, c.name] as [string, string])} /></Field>
      <div class="dio-parts">
        {all.map((id) => (
          <button key={id} class={`dio-part${cur === id ? ' on' : ''}`} title={partDef(id)?.name} onClick={() => { choice.value = { ...choice.value, prop: id }; if (sceneTool.value === 'select') sceneTool.value = 'place'; }}>
            <img src={partThumb(id, sd, colors, false)} alt="" />
            <span>{partDef(id)?.name}</span>
          </button>
        ))}
        {models.map((a) => (
          <button key={a.id} class={`dio-part${cur === `asset:${a.id}` ? ' on' : ''}`} title={a.name} onClick={() => { choice.value = { ...choice.value, prop: `asset:${a.id}` }; if (sceneTool.value === 'select') sceneTool.value = 'place'; }}>
            <span class="dio-model-icon">⬢</span>
            <span>{a.name}</span>
          </button>
        ))}
      </div>
      <p class="small muted">Exhibit models are taken as real size in metres and shrunk to 1:{d.scale}.</p>
    </div>
  );
}

function SceneLights(p: { d: Diorama }) {
  const d = p.d;
  const [w, depth, h] = caseSize(d);
  const add = (kind: 'spot' | 'area' | 'point') => {
    const id = newId('DL');
    change((x) => void (x.lights ??= []).push({ id, kind, position: [0, h * 1.1, depth * 0.5], target: [0, GROUND, 0], color: '#fff4e0', intensity: 2 }));
    selLight.value = id;
    selected.value = [];
    sceneTool.value = 'select';
  };
  return (
    <div>
      <div class="dio-btns">
        <button class="small" onClick={() => add('spot')}>＋ Spotlight</button>
        <button class="small" onClick={() => add('area')}>＋ Wide light</button>
        <button class="small" onClick={() => add('point')}>＋ Lamp</button>
      </div>
      {(d.lights ?? []).map((l, i) => (
        <div key={l.id} class={`dio-row${selLight.value === l.id ? ' on' : ''}`} onClick={() => { selLight.value = l.id; selected.value = []; sceneTool.value = 'select'; }}>
          <i class="dot" style={{ background: l.color }} />{l.kind === 'spot' ? 'Spotlight' : l.kind === 'area' ? 'Wide light' : 'Lamp'} {i + 1}
        </div>
      ))}
      {!(d.lights ?? []).length && <p class="small muted">No lights: the case is lit evenly.</p>}
      <p class="small muted">Select a light to move it with the arrows in the view; aim it and set its colour on the right. {w > 0 ? '' : ''}</p>
    </div>
  );
}

function SceneViews(p: { d: Diorama }) {
  const d = p.d;
  const add = () => {
    const v = (globalThis as any).__dio?.view;
    if (!v) return;
    const pos = v.camera.position, t = v.controls.target;
    const r = (n: number) => Math.round(n);
    change((x) => void (x.viewpoints ??= []).push({ id: newId('DV'), name: `View ${(x.viewpoints?.length ?? 0) + 1}`, position: [r(pos.x), r(pos.y), r(pos.z)], target: [r(t.x), r(t.y), r(t.z)] }));
  };
  const go = (vp: NonNullable<Diorama['viewpoints']>[number]) => {
    const v = (globalThis as any).__dio?.view;
    if (!v) return;
    v.camera.position.set(...vp.position);
    v.controls.target.set(...vp.target);
    v.controls.update();
    v.draw();
  };
  return (
    <div>
      <button class="small" onClick={add}>＋ Keep this view</button>
      {(d.viewpoints ?? []).map((vp) => (
        <div key={vp.id} class="dio-row">
          <input value={vp.name} onChange={(e) => { const n = e.currentTarget.value; change((x) => { const y = x.viewpoints?.find((z) => z.id === vp.id); if (y) y.name = n; }); }} />
          <button class="small" onClick={() => go(vp)}>Go</button>
          <button class="small danger" onClick={() => change((x) => void (x.viewpoints = x.viewpoints?.filter((z) => z.id !== vp.id)))}>×</button>
        </div>
      ))}
      <p class="small muted">Viewpoints mark where visitors stand (or a camera looks from) to check sight lines and lighting.</p>
    </div>
  );
}

function ScenePrint(p: { d: Diorama }) {
  const d = p.d;
  const [w, depth] = caseSize(d);
  const bed = (d.bed ?? [256, 256]) as [number, number];
  const tiles = useMemo(() => (d.terrain ? reliefTiles(d.terrain, w, depth, bed).map((t) => { t.geometry.computeBoundingBox(); const s = t.geometry.boundingBox!; return { name: t.name, w: Math.round(s.max.x - s.min.x), d: Math.round(s.max.z - s.min.z), h: Math.round(s.max.y) }; }) : []), [JSON.stringify([d.terrain?.heights.length, d.terrain?.cols, w, depth, bed]), d.terrain]);
  const bedKey = BEDS.find(([, b]) => b.join() === bed.join())?.[0] ?? 'custom';
  return (
    <div>
      <Field label="Printer bed (mm)">
        <Select value={bedKey} onChange={(v) => { const b = BEDS.find(([n]) => n === v); if (b) change((x) => void (x.bed = [...b[1]])); }} options={[...BEDS.map(([n]) => [n, n] as [string, string]), ['custom', 'Other size']]} />
      </Field>
      <div class="dio-label">Ground in {tiles.length} tile{tiles.length === 1 ? '' : 's'}</div>
      <table class="dio-bill"><tbody>{tiles.map((t) => <tr key={t.name}><td>{t.name}</td><td class="num">{t.w} × {t.d} × {t.h} mm</td></tr>)}</tbody></table>
      <p class="small muted">A printed relief of the ground, cut to fit the bed; props print at 1:{d.scale}. Exhibit models are left out (export them from the Model workspace).</p>
      <div class="dio-actions">
        <button class="primary" onClick={() => run('Making the print pack…', async () => {
          const blob = await printPack(d, assets(), (s) => (busy.value = s));
          const path = await saveFile(`${safe(d.name)} print pack.zip`, blob, [{ name: 'ZIP', ext: ['zip'] }], 'Save the print pack');
          if (path) toast(`Saved ${path}`, 'ok');
        })}>Print pack (ZIP)…</button>
        <button onClick={() => run('Making the sheet…', async () => printHtml(await guideHtml(d, assets(), true), `${d.name} — sheet`))}>Print a sheet…</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- tool bar, status and inspector

const KIT_TOOLS: [KitTool, string, string, string][] = [
  ['select', '↖', 'Select', 'V'], ['floor', '▦', 'Floor', 'F'], ['wall', '▮', 'Wall', 'W'], ['prop', '♜', 'Prop', 'P'], ['erase', '⌫', 'Erase', 'E'],
];
const SCENE_TOOLS: [SceneTool, string, string, string][] = [
  ['select', '↖', 'Select', 'V'], ['sculpt', '⛰', 'Sculpt', 'S'], ['paint', '🖌', 'Paint', 'B'], ['place', '♣', 'Place', 'P'], ['scatter', '⁂', 'Scatter', 'C'],
];

function ToolBar(p: { d: Diorama }) {
  const d = p.d;
  const kit = d.kind === 'kit';
  return (
    <div class="dio-tools">
      {(kit ? KIT_TOOLS : SCENE_TOOLS).map(([id, icon, label, key]) => (
        <button key={id} class={(kit ? kitTool.value : sceneTool.value) === id ? 'on' : ''} title={`${label} (${key})`} onClick={() => {
          if (kit) {
            kitTool.value = id as KitTool;
            if (id !== 'select' && id !== 'erase' && step.value !== 'parts') step.value = 'parts';
          } else {
            sceneTool.value = id as SceneTool;
            if (id === 'sculpt' || id === 'paint') step.value = 'ground';
            else if (id === 'place' || id === 'scatter') step.value = 'props';
          }
        }}>
          <span class="i">{icon}</span><span class="l">{label}</span>
        </button>
      ))}
      {kit && d.grid[2] > 1 && (
        <div class="dio-level" title="Level (Page Up / Page Down)">
          <button onClick={() => (level.value = Math.min(d.grid[2] - 1, level.value + 1))} disabled={level.value >= d.grid[2] - 1}>▲</button>
          <span>Level {level.value + 1}/{d.grid[2]}</span>
          <button onClick={() => (level.value = Math.max(0, level.value - 1))} disabled={level.value <= 0}>▼</button>
        </div>
      )}
      {!kit && sceneTool.value === 'select' && (
        <div class="dio-seg" title="Gizmo (1, 2, 3)">
          <button class={gizmo.value === 'translate' ? 'active' : ''} onClick={() => (gizmo.value = 'translate')}>Move</button>
          <button class={gizmo.value === 'rotate' ? 'active' : ''} onClick={() => (gizmo.value = 'rotate')}>Turn</button>
          <button class={gizmo.value === 'scale' ? 'active' : ''} onClick={() => (gizmo.value = 'scale')}>Size</button>
        </div>
      )}
    </div>
  );
}

function StatusBar(p: { d: Diorama }) {
  const d = p.d;
  if (d.kind === 'scene') {
    const [w, depth, h] = caseSize(d);
    return <div class="dio-status">Case {w} × {depth} × {h} mm · 1:{d.scale} · {d.pieces.length} props · {(d.lights ?? []).length} lights · ground {d.terrain ? `${d.terrain.cols} × ${d.terrain.rows} points` : 'flat'}</div>;
  }
  const k = kitDims(d);
  const n = d.pieces.length;
  return <div class="dio-status">Grid {d.grid.join(' × ')} · module {k.cell} mm · walls {Math.round(k.storey)} mm · {collectionOf(d.collection).name} colours · {n} pieces placed · {scaleLabel(d.scale)}</div>;
}

function Inspector(p: { d: Diorama }) {
  const d = p.d;
  const sel = d.pieces.filter((x) => selected.value.includes(x.id));
  const light = (d.lights ?? []).find((l) => l.id === selLight.value);
  return (
    <div class="dio-props">
      {light ? <LightProps d={d} l={light} /> : sel.length === 1 ? <PieceProps d={d} p={sel[0]} /> : sel.length > 1 ? (
        <Section title={`${sel.length} pieces`}>
          <button class="small danger" onClick={() => removePieces(sel.map((x) => x.id))}>Delete</button>
        </Section>
      ) : (
        <Section title="Keys">
          <Keys kit={d.kind === 'kit'} />
        </Section>
      )}
    </div>
  );
}

function pieceName(p: DioramaPiece): string {
  if (p.part.startsWith('asset:')) return doc.value?.assets[p.part.slice(6)]?.name ?? 'Model';
  return partDef(p.part)?.name ?? p.part;
}

function PieceProps(p: { d: Diorama; p: DioramaPiece }) {
  const { d, p: pc } = p;
  const kind = kindOf(pc.part);
  const turn = (by: number) => patchPiece(pc.id, { rotation: (((pc.rotation + by) % 360) + 360) % 360 });
  return (
    <Section title={pieceName(pc)}>
      <p class="small muted">{kind === 'floor' ? 'Floor tile' : kind === 'wall' ? 'Wall' : kind === 'model' ? 'Exhibit model' : 'Prop'}{d.kind === 'kit' ? ` · cell ${pc.x + 1}, ${pc.z + 1}${d.grid[2] > 1 ? ` · level ${pc.y + 1}` : ''}` : ''}</p>
      {d.kind === 'scene' && (
        <>
          <div class="dio-vec">
            <label>X<Num value={pc.x} onChange={(v) => patchPiece(pc.id, { x: v }, 'dio-move')} /></label>
            <label>Z<Num value={pc.z} onChange={(v) => patchPiece(pc.id, { z: v }, 'dio-move')} /></label>
            <label>↑<Num value={pc.y} onChange={(v) => patchPiece(pc.id, { y: v }, 'dio-move')} /></label>
          </div>
          <Field label="Turn (degrees)"><Num value={Math.round(pc.rotation)} min={0} max={360} onChange={(v) => patchPiece(pc.id, { rotation: v }, 'dio-turn')} /></Field>
          <Field label="Size"><Num value={pc.scale ?? 1} min={0.05} max={20} step={0.05} onChange={(v) => patchPiece(pc.id, { scale: v }, 'dio-scale')} /></Field>
        </>
      )}
      {d.kind === 'kit' && kind === 'model' && <Field label="Size"><Num value={pc.scale ?? 1} min={0.05} max={20} step={0.05} onChange={(v) => patchPiece(pc.id, { scale: v }, 'dio-scale')} /></Field>}
      <div class="dio-btns">
        {d.kind === 'kit' && kind === 'wall' && <button class="small" onClick={() => turn(180)} title="R">Turn round</button>}
        {d.kind === 'kit' && kind !== 'wall' && <button class="small" onClick={() => turn(90)} title="R">Turn 90°</button>}
        {d.kind === 'scene' && <button class="small" onClick={() => { const id = newId('DP'); change((x) => void x.pieces.push({ ...pc, id, x: pc.x + 30, z: pc.z + 20 })); selected.value = [id]; }}>Duplicate</button>}
        {kind === 'model' && <button class="small" onClick={() => { openInModel.value = pc.part.slice(6); workspace.value = 'model'; }}>Edit in Model</button>}
        <button class="small danger" onClick={() => removePieces([pc.id])}>Delete</button>
      </div>
      {kind !== 'model' && (
        <Field label="Main colour" hint="Leave empty for the colour scheme's.">
          <Color value={pc.color ?? ''} allowNone onChange={(v) => patchPiece(pc.id, { color: v || undefined }, 'dio-color')} />
        </Field>
      )}
    </Section>
  );
}

function LightProps(p: { d: Diorama; l: NonNullable<Diorama['lights']>[number] }) {
  const { l } = p;
  const set = (o: Partial<typeof l>, key = '') => change((x) => {
    const y = x.lights?.find((z) => z.id === l.id);
    if (y) Object.assign(y, o);
  }, key);
  return (
    <Section title={l.kind === 'spot' ? 'Spotlight' : l.kind === 'area' ? 'Wide light' : 'Lamp'}>
      <Field label="Kind"><Select value={l.kind} onChange={(v) => set({ kind: v })} options={[['spot', 'Spotlight'], ['area', 'Wide light'], ['point', 'Lamp (all round)']]} /></Field>
      <Field label="Colour"><Color value={l.color} onChange={(v) => set({ color: v }, 'dio-light')} /></Field>
      <Field label={`Brightness: ${l.intensity.toFixed(1)}`}><Range value={l.intensity} min={0} max={10} step={0.1} onChange={(v) => set({ intensity: v }, 'dio-light')} /></Field>
      <div class="dio-label">Position (mm)</div>
      <div class="dio-vec">{[0, 1, 2].map((i) => <label key={i}>{'XYZ'[i]}<Num value={l.position[i]} onChange={(v) => { const q = [...l.position] as [number, number, number]; q[i] = v; set({ position: q }, 'dio-light'); }} /></label>)}</div>
      {l.kind !== 'point' && (
        <>
          <div class="dio-label">Aimed at (mm)</div>
          <div class="dio-vec">{[0, 1, 2].map((i) => <label key={i}>{'XYZ'[i]}<Num value={l.target[i]} onChange={(v) => { const q = [...l.target] as [number, number, number]; q[i] = v; set({ target: q }, 'dio-light'); }} /></label>)}</div>
        </>
      )}
      <button class="small danger" onClick={() => { change((x) => void (x.lights = x.lights?.filter((y) => y.id !== l.id))); selLight.value = ''; }}>Delete light</button>
    </Section>
  );
}

function Keys(p: { kit: boolean }) {
  const rows: [string, string][] = p.kit
    ? [['V F W P E', 'Select, Floor, Wall, Prop, Erase'], ['Alt + click', 'Remove with Floor, Wall, Prop'], ['R', 'Turn the prop (or selection)'], ['Page Up / Down', 'Level'], ['Delete', 'Remove the selection'], ['Home', 'Frame everything'], ['Right drag', 'Orbit'], ['Middle drag', 'Pan'], ['Ctrl+Z', 'Undo']]
    : [['V S B P C', 'Select, Sculpt, Paint, Place, Scatter'], ['Shift + drag', 'Lower (Sculpt)'], ['[ ]', 'Brush size'], ['R', 'Turn the selection 15°'], ['1 2 3', 'Move, turn, size gizmo'], ['Delete', 'Remove the selection'], ['Home', 'Frame everything'], ['Right drag', 'Orbit'], ['Ctrl+Z', 'Undo']];
  return <table class="dio-keys"><tbody>{rows.map(([k, v]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{v}</td></tr>)}</tbody></table>;
}

// ---------------------------------------------------------------- keyboard

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const d = current();
      if (!d || workspace.value !== 'diorama') return;
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (document.querySelector('.modal')) return;
      if (e.ctrlKey || e.metaKey) return;
      const k = e.key;
      const done = () => { e.preventDefault(); e.stopImmediatePropagation(); };
      if (k === 'Home') { viewCommand.current?.('iso'); return done(); }
      if (k === 'Escape') { selected.value = []; selLight.value = ''; return done(); }
      if (k === 'Delete' || k === 'Backspace') {
        if (selected.value.length) { removePieces(selected.value); return done(); }
        if (selLight.value && d.kind === 'scene') { const id = selLight.value; change((x) => void (x.lights = x.lights?.filter((y) => y.id !== id))); selLight.value = ''; return done(); }
        return;
      }
      if (d.kind === 'kit') {
        const tools: Record<string, KitTool> = { v: 'select', f: 'floor', w: 'wall', p: 'prop', e: 'erase' };
        const tool = tools[k.toLowerCase()];
        if (tool && !e.altKey) { kitTool.value = tool; if (tool !== 'select' && tool !== 'erase') step.value = 'parts'; return done(); }
        if (k === 'PageUp' || k === ']') { level.value = Math.min(d.grid[2] - 1, level.value + 1); return done(); }
        if (k === 'PageDown' || k === '[') { level.value = Math.max(0, level.value - 1); return done(); }
        if (k.toLowerCase() === 'r') {
          const sel = d.pieces.filter((x) => selected.value.includes(x.id));
          if (sel.length && kitTool.value === 'select') change((x) => { for (const p of x.pieces) if (selected.value.includes(p.id)) p.rotation = (p.rotation + (kindOf(p.part) === 'wall' ? 180 : 90)) % 360; });
          else ghostTurn.value = (ghostTurn.value + (e.shiftKey ? 270 : 90)) % 360;
          return done();
        }
      } else {
        const tools: Record<string, SceneTool> = { v: 'select', s: 'sculpt', b: 'paint', p: 'place', c: 'scatter' };
        const tool = tools[k.toLowerCase()];
        if (tool) { sceneTool.value = tool; step.value = tool === 'sculpt' || tool === 'paint' ? 'ground' : tool === 'select' ? step.value : 'props'; return done(); }
        if (k === '[' || k === ']') { brush.value = { ...brush.value, radius: Math.max(5, Math.min(400, brush.value.radius * (k === ']' ? 1.2 : 1 / 1.2))) }; return done(); }
        if (k === '1' || k === '2' || k === '3') { gizmo.value = (['translate', 'rotate', 'scale'] as const)[Number(k) - 1]; return done(); }
        if (k.toLowerCase() === 'r') {
          if (selected.value.length) change((x) => { for (const p of x.pieces) if (selected.value.includes(p.id)) p.rotation = (p.rotation + (e.shiftKey ? 345 : 15)) % 360; }, 'dio-turn');
          else ghostTurn.value = (ghostTurn.value + (e.shiftKey ? 345 : 15)) % 360;
          return done();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}

// For tests and plug-ins.
(globalThis as any).__dioApi = { current, layout, bill, dims, redraw };
