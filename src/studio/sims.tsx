// Simulations in Studio: the packs of the exhibit (.simpack, the Simulatorium pack format) with their pictures,
// putting one on a screen, the simulation and scene fields of a Simulation layer, and where Simulatorium itself
// is on this computer (its browser build, or the address a running Simulatorium shares).

import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import type { Asset } from '../shared/model';
import { api, assetUrl, dialog } from '../shared/api';
import { makeLayer } from '../shared/defs';
import { doc, update, sceneId, workspace } from './state';
import { importPaths } from './media-import';
import { loadPack, parseSource } from '../engine/layers/sim';
import { Modal, Field, Select, Text, toast, errorToast } from '../ui/kit';

export interface CatalogueEntry { id: string; name: string; blurb?: string; scenes?: { id: string; name: string }[] }

/** Simulatorium on this computer: where it is, and its simulations (read from its folder). */
export const simulatorium = signal<{ folder: string; url: string; folderOk: boolean; list: CatalogueEntry[] } | null>(null);

export async function refreshSimulatorium() {
  try {
    const l = await api<any>('/api/simulatorium', undefined, 'GET');
    let list: CatalogueEntry[] = [];
    const base = l.folderOk ? '/simulatorium/' : l.url ? String(l.url).replace(/\/?$/, '/') : '';
    if (base) {
      try {
        const order: string[] = await (await fetch(`${base}sims/order.json`, { credentials: 'same-origin' })).json();
        list = await Promise.all(order.map(async (id) => {
          try {
            const m = await (await fetch(`${base}sims/${id}/simulation.json`, { credentials: 'same-origin' })).json();
            return { id, name: m.name ?? id, blurb: m.blurb, scenes: m.scenes };
          } catch {
            return { id, name: id };
          }
        }));
      } catch {
        /* an address on another computer may not let this page read its list */
      }
    }
    simulatorium.value = { folder: l.folder ?? '', url: l.url ?? '', folderOk: !!l.folderOk, list };
  } catch {
    simulatorium.value = { folder: '', url: '', folderOk: false, list: [] };
  }
}

const packs = () => Object.values(doc.value?.assets ?? {}).filter((a) => a.kind === 'simpack').sort((a, b) => (a.sim?.name ?? a.name).localeCompare(b.sim?.name ?? b.name));

/** The "Simulation" field: a pack of the exhibit, or one of Simulatorium's simulations. */
export function SimSourceInput(p: { value: string; onChange: (v: string) => void }) {
  const [linking, setLinking] = useState(false);
  useEffect(() => {
    if (!simulatorium.value) void refreshSimulatorium();
  }, []);
  const s = simulatorium.value;
  const cur = parseSource(p.value);
  const options: [string, string][] = [['', '— choose —']];
  for (const a of packs()) options.push([`pack:${a.id}`, `${a.sim?.name ?? a.name}${a.sim?.version ? ` ${a.sim.version}` : ''} (in the exhibit)`]);
  for (const e of s?.list ?? []) options.push([`simulatorium:${e.id}`, `${e.name} (Simulatorium)`]);
  if (cur.from && !options.some(([v]) => v === p.value)) options.push([p.value, cur.from === 'pack' ? 'a pack no longer in the exhibit' : `${cur.id} (Simulatorium)`]);
  return (
    <div class="col" style={{ gap: '4px' }}>
      <Select value={p.value ?? ''} onChange={p.onChange} options={options} />
      <div class="row" style={{ gap: '4px', flexWrap: 'wrap' }}>
        <button class="small" title="A .simpack file, or a pack's folder (with simulation.json)" onClick={async () => {
          const added = await addPacks();
          if (added[0]) p.onChange(`pack:${added[0].id}`);
        }}>＋ Add a pack…</button>
        <button class="small" title="Show a simulation of Simulatorium installed on this computer" onClick={() => setLinking(true)}>Simulatorium…</button>
        {cur.from === 'simulatorium' && !(s?.list ?? []).length && <Text value={cur.id} placeholder="simulation id" onChange={(v) => p.onChange(v ? `simulatorium:${v}` : '')} />}
      </div>
      {linking && <SimulatoriumDialog onClose={() => setLinking(false)} />}
    </div>
  );
}

/** The "Scene" field: the scenes (variants) the chosen simulation offers. */
export function SimSceneInput(p: { value: string; onChange: (v: string) => void; props?: Record<string, any> }) {
  const src = parseSource(p.props?.source ?? '');
  const scenes = src.from === 'pack' ? doc.value?.assets[src.id]?.sim?.scenes ?? [] : (simulatorium.value?.list ?? []).find((e) => e.id === src.id)?.scenes ?? [];
  if (!scenes.length && !p.value) return <span class="small muted">This simulation has no scenes to choose from.</span>;
  return <Select value={p.value ?? ''} onChange={p.onChange} options={[['', 'As it starts'], ...scenes.map((x) => [x.id, x.name] as [string, string])]} />;
}

/** Adds packs: .simpack files, or folders that hold simulation.json (made into a .simpack). */
export async function addPacks(): Promise<Asset[]> {
  const paths = await dialog({ kind: 'open', title: 'Add simulation packs', multiple: true, filters: [{ name: 'Simulation packs', ext: ['simpack'] }, { name: 'All files', ext: ['*'] }] });
  const added = await importPaths(paths);
  if (added.length) toast(`Added ${added.map((a) => a.sim?.name ?? a.name).join(', ')}`, 'ok');
  return added;
}

export async function addPackFolder(): Promise<Asset[]> {
  const [folder] = await dialog({ kind: 'folder', title: 'Choose a simulation pack’s folder (it holds simulation.json)' });
  if (!folder) return [];
  return importPaths([folder]);
}

export function SimulatoriumDialog(p: { onClose: () => void }) {
  const s = simulatorium.value;
  const [folder, setFolder] = useState(s?.folder ?? '');
  const [url, setUrl] = useState(s?.url ?? '');
  const save = async () => {
    try {
      await api('/api/simulatorium', { folder, url });
      await refreshSimulatorium();
      const n = simulatorium.value?.list.length ?? 0;
      toast(n ? `Simulatorium: ${n} simulations` : folder || url ? 'Simulatorium is set; its list could not be read from here (type a simulation’s id)' : 'Simulatorium is no longer used here', n ? 'ok' : 'warn');
      p.onClose();
    } catch (e) {
      errorToast(e);
    }
  };
  return (
    <Modal title="Simulatorium on this computer" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" onClick={save}>Save</button></>}>
      <p class="small muted">A Simulation layer can show one of Simulatorium’s own simulations with its Player. Give the folder of Simulatorium’s browser build (the folder with player.html: the zip of the browser build, unpacked, or <span class="mono">web/</span> of its source), or the address a running Simulatorium shares (<span class="mono">simulatorium --share</span>). This is a setting of this computer, not of the exhibit. Packs (.simpack) need neither: they run inside OpenExhibit.</p>
      <Field label="Folder of the browser build">
        <div class="row" style={{ gap: '4px' }}>
          <div class="grow"><Text value={folder} onChange={setFolder} placeholder="/opt/simulatorium/web" /></div>
          <button onClick={async () => {
            const [f] = await dialog({ kind: 'folder', title: 'The folder of Simulatorium’s browser build (with player.html)' });
            if (f) setFolder(f);
          }}>Choose…</button>
        </div>
      </Field>
      <Field label="…or the address it shares"><Text value={url} onChange={setUrl} placeholder="http://localhost:48733/" /></Field>
    </Modal>
  );
}

/** A pack's picture (its plate), read from the pack. */
export function SimPlate(p: { a: Asset; style: Record<string, string> }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let alive = true;
    loadPack(assetUrl(p.a), `${assetUrl(p.a)}#${p.a.sha256}`).then((pk) => alive && setSrc(pk.plate ?? '')).catch(() => {});
    return () => void (alive = false);
  }, [p.a.sha256]);
  return src ? <img src={src} style={p.style} /> : <div style={{ ...p.style, display: 'grid', placeItems: 'center', fontSize: '36px', color: 'var(--muted)' }}>⚗</div>;
}

/** Puts a pack on the scene being edited (whole scene), and goes there. */
export function putOnScreen(a: Asset) {
  const d = doc.value!;
  const sc = d.scenes.find((x) => x.id === sceneId.value) ?? d.scenes[0];
  if (!sc) return toast('Make a scene first (Screens)', 'warn');
  const l = makeLayer('sim', 0, 0);
  Object.assign(l, { x: 0, y: 0, w: sc.width, h: sc.height, name: a.sim?.name ?? a.name });
  Object.assign(l.props, { source: `pack:${a.id}`, scene: a.sim?.scenes?.[0]?.id ?? '' });
  update((x) => void x.scenes.find((y) => y.id === sc.id)!.layers.push(l));
  sceneId.value = sc.id;
  workspace.value = 'screens';
  toast(`“${l.name}” is on “${sc.name}”`, 'ok');
}

/** A pack's line on its media card. */
export function packInfo(a: Asset): string {
  const s = a.sim;
  if (!s) return '';
  return [s.version ? `v${s.version}` : '', s.scenes?.length ? `${s.scenes.length} scenes` : '', s.uses?.includes('three') ? '3D' : '', s.vr ? 'VR' : '', s.minutes ? `${s.minutes} min` : ''].filter(Boolean).join(' · ');
}
