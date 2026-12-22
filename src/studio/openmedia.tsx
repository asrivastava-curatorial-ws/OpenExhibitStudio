// Open media: search libraries of public-domain and openly licensed pictures, sounds, videos, 3D models, HDR skies
// and textures (Openverse, Wikimedia Commons, NASA, the Internet Archive, Poly Haven, the Smithsonian), see each
// one's licence and credit line, and add it to the exhibit with them. And the exhibit's credits, gathered.

import { useState } from 'preact/hooks';
import type { Asset } from '../shared/model';
import { api, openExternal } from '../shared/api';
import { Modal, Check, toast, errorToast } from '../ui/kit';
import { makeLayer } from '../shared/defs';
import { doc, update, scene } from './state';
import { register } from './media-import';
import '../styles/openmedia.css';

type Kind = 'image' | 'audio' | 'video' | 'model' | 'hdri' | 'texture';
const KINDS: [Kind, string][] = [['image', 'Pictures'], ['audio', 'Sounds'], ['video', 'Videos'], ['model', '3D models'], ['hdri', 'HDR skies'], ['texture', 'Textures']];
const SOURCES: Record<string, { name: string; kinds: Kind[]; about: string }> = {
  openverse: { name: 'Openverse', kinds: ['image', 'audio'], about: 'Hundreds of millions of Creative Commons pictures and sounds' },
  commons: { name: 'Wikimedia Commons', kinds: ['image', 'audio', 'video', 'model'], about: 'Free media of Wikipedia: photographs, maps, diagrams, recordings, STL models' },
  nasa: { name: 'NASA', kinds: ['image', 'audio', 'video'], about: 'Space and Earth pictures, videos and sounds (public domain)' },
  archive: { name: 'Internet Archive', kinds: ['image', 'audio', 'video'], about: 'Films, recordings and pictures with an open licence' },
  polyhaven: { name: 'Poly Haven', kinds: ['model', 'hdri', 'texture'], about: '3D models, HDR skies and textures, all CC0' },
  smithsonian: { name: 'Smithsonian', kinds: ['image'], about: 'CC0 museum collections (needs a free api.data.gov key in Data → Secrets as “smithsonian”)' },
};

export interface OpenResult {
  source: string; sourceName: string; kind: string; id: string; title: string; thumb: string; url: string; page: string;
  creator: string; licence: string; licenceUrl: string; credit: string; terms: { modify: boolean; commercial: boolean; credit: boolean };
  description?: string; width?: number; height?: number; duration?: number;
}

/** Green: no conditions; blue: give credit; yellow: no changes or no money. */
export function licenceClass(licence: string): string {
  const l = licence.toUpperCase();
  if (l.includes('CC0') || l.includes('PUBLIC DOMAIN')) return 'green';
  if (l.includes('NC') || l.includes('ND')) return 'yellow';
  return 'blue';
}

export function OpenMediaDialog(p: { onClose: () => void; kind?: Kind }) {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<Kind>(p.kind ?? 'image');
  const [on, setOn] = useState<Record<string, boolean>>({ openverse: true, commons: true, nasa: true, archive: false, polyhaven: true, smithsonian: false });
  const [modify, setModify] = useState(false);
  const [commercial, setCommercial] = useState(false);
  const [results, setResults] = useState<OpenResult[]>([]);
  const [problems, setProblems] = useState<{ source: string; error: string }[]>([]);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState('');
  const [sel, setSel] = useState<OpenResult | null>(null);
  const [added, setAdded] = useState<Record<string, string>>({});
  const sources = Object.entries(SOURCES).filter(([, s]) => s.kinds.includes(kind));
  const run = async (next = 1, k = kind) => {
    if (!q.trim()) return;
    setBusy('Searching…');
    try {
      const r = await api<{ results: OpenResult[]; problems: { source: string; error: string }[] }>('/api/openmedia/search', {
        query: q.trim(), kind: k, page: next, sources: Object.entries(SOURCES).filter(([id, s]) => on[id] && s.kinds.includes(k)).map(([id]) => id), modify, commercial,
      });
      setResults(next === 1 ? r.results : [...results, ...r.results]);
      setProblems(r.problems ?? []);
      setPage(next);
      if (next === 1) setSel(r.results[0] ?? null);
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy('');
    }
  };
  const add = async (r: OpenResult) => {
    setBusy(`Adding “${r.title}”…`);
    try {
      const desc = await api<any>('/api/openmedia/fetch', { result: r });
      const [a] = register([desc]);
      if (a) {
        setAdded({ ...added, [`${r.source}:${r.id}`]: a.id });
        toast(`Added “${a.name}” (${r.licence})${r.terms.credit ? ': its credit line is kept for the exhibit’s credits' : ''}`, 'ok', 5000);
      }
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal title="Find open media" onClose={p.onClose} wide>
      <div class="om">
        <div class="om-bar">
          <input type="search" class="grow" placeholder="Search: moon, steam engine, monsoon, tiger, gears…" value={q} onInput={(e) => setQ(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && void run(1)} autoFocus />
          <button class="primary" disabled={!q.trim() || !!busy} onClick={() => void run(1)}>Search</button>
        </div>
        <div class="om-bar">
          {KINDS.map(([k, label]) => <button key={k} class={k === kind ? 'on' : ''} onClick={() => { setKind(k); setResults([]); setSel(null); if (q.trim()) void run(1, k); }}>{label}</button>)}
        </div>
        <div class="om-bar small">
          {sources.map(([id, s]) => <label key={id} class="om-src" title={s.about}><input type="checkbox" checked={!!on[id]} onChange={(e) => setOn({ ...on, [id]: e.currentTarget.checked })} /> {s.name}</label>)}
          <span class="grow" />
          <Check value={modify} onChange={setModify} label="I may change it" />
          <Check value={commercial} onChange={setCommercial} label="Paid entry or sale is fine" />
        </div>
        {problems.map((x) => <div key={x.source} class="small" style={{ color: 'var(--yellow)' }}>{SOURCES[x.source]?.name ?? x.source}: {x.error}</div>)}
        <div class="om-main">
          <div class="om-grid">
            {!results.length && <p class="muted small">{busy || 'Every result shows its licence: green needs nothing, blue needs a credit, yellow limits changes or paid use. Added files keep their licence and credit line.'}</p>}
            {results.map((r) => (
              <button key={`${r.source}:${r.id}`} class={`om-item${sel === r ? ' on' : ''}`} onClick={() => setSel(r)} title={r.title}>
                {r.thumb ? <img src={r.thumb} loading="lazy" referrerpolicy="no-referrer" /> : <span class="om-noimg">{r.kind === 'audio' ? '♪' : r.kind === 'video' ? '▶' : '⬢'}</span>}
                <span class="om-t">{r.title || 'Untitled'}</span>
                <span class={`pill ${licenceClass(r.licence)}`}>{r.licence || '?'}</span>
                {added[`${r.source}:${r.id}`] && <span class="om-added">✓</span>}
              </button>
            ))}
            {results.length > 0 && <button class="om-more" disabled={!!busy} onClick={() => void run(page + 1)}>More…</button>}
          </div>
          <div class="om-detail">
            {sel ? (
              <>
                {sel.thumb && <img src={sel.thumb} referrerpolicy="no-referrer" />}
                <h3>{sel.title || 'Untitled'}</h3>
                <div class="small muted">{sel.sourceName}{sel.creator ? ` · ${sel.creator}` : ''}{sel.width ? ` · ${sel.width}×${sel.height}` : ''}{sel.duration ? ` · ${Math.round(sel.duration)} s` : ''}</div>
                <p><span class={`pill ${licenceClass(sel.licence)}`}>{sel.licence || 'licence unknown'}</span>{' '}
                  {sel.licenceUrl && <a href="#" onClick={(e) => { e.preventDefault(); openExternal(sel.licenceUrl).catch(errorToast); }}>the licence</a>}</p>
                <ul class="small om-terms">
                  <li>{sel.terms.credit ? 'Show its credit line with it' : 'No credit needed (still kind to give one)'}</li>
                  <li>{sel.terms.modify ? 'May be cropped, edited, combined' : 'Must be shown unchanged'}</li>
                  <li>{sel.terms.commercial ? 'Paid entry or sale is fine' : 'Not where money is made from it'}</li>
                </ul>
                <div class="small om-credit">{sel.credit}</div>
                {sel.description && <p class="small muted">{sel.description}</p>}
                <div class="row" style={{ gap: '6px' }}>
                  <button class="primary" disabled={!!busy || !!added[`${sel.source}:${sel.id}`]} onClick={() => void add(sel)}>{added[`${sel.source}:${sel.id}`] ? '✓ In the exhibit' : 'Add to the exhibit'}</button>
                  {sel.page && <button onClick={() => openExternal(sel.page).catch(errorToast)}>Its page</button>}
                </div>
                {busy && <p class="small muted">{busy}</p>}
              </>
            ) : <p class="muted small">Choose a result to see its licence.</p>}
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** Credit lines of the exhibit's media: every file with a licence that asks for credit (or a credit line). */
export function creditsText(assets: Asset[]): string {
  const lines = assets.filter((a) => a.credit || (a.licence && !/CC0|public domain/i.test(a.licence))).sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => a.credit || `“${a.name}”${a.creator ? ` by ${a.creator}` : ''}${a.licence ? `, ${a.licence}` : ''}${a.source ? ` (${a.source})` : ''}`);
  return lines.join('\n');
}

export function CreditsDialog(p: { onClose: () => void }) {
  const d = doc.value!;
  const text = creditsText(Object.values(d.assets));
  const free = Object.values(d.assets).filter((a) => a.licence && /CC0|public domain/i.test(a.licence));
  return (
    <Modal title="Credits for the exhibit’s media" onClose={p.onClose} actions={<>
      <button disabled={!text} onClick={() => navigator.clipboard?.writeText(text).then(() => toast('Copied', 'ok')).catch(errorToast)}>Copy</button>
      <button class="primary" disabled={!text || !scene.value} onClick={() => {
        const sc = scene.value!;
        const l = makeLayer('text', 40, 40);
        Object.assign(l, { w: Math.max(400, sc.width - 80), h: Math.max(200, sc.height - 80), name: 'Credits' });
        Object.assign(l.props, { text: { en: `Credits\n\n${text}` }, size: 22, color: '#c9d1d9', align: 'left', valign: 'top' });
        update((x) => void x.scenes.find((s) => s.id === sc.id)!.layers.push(l));
        toast(`Added to “${sc.name}”`, 'ok');
        p.onClose();
      }}>Put on the screen being edited</button>
    </>}>
      {text ? <pre class="om-credits">{text}</pre> : <p class="muted">No file of the exhibit asks for a credit line.</p>}
      {free.length > 0 && <p class="small muted">{free.length} more file(s) are CC0 or public domain: no credit needed.</p>}
    </Modal>
  );
}
