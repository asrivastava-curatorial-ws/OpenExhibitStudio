// Media: every file in the exhibit, with previews, where each is used, replace, rename, PDF to pages
// and clean-up of unused files.

import { useMemo, useState } from 'preact/hooks';
import type { Asset, AssetKind } from '../shared/model';
import { assetUrl, api, dialog, fmtBytes, MEDIA_FILTERS } from '../shared/api';
import { doc, update } from './state';
import { importDialog, importFiles, pdfPages, probe } from './media-import';
import { fontFamily } from '../engine/assets';
import { confirmBox, promptBox, Empty, toast, errorToast, Tabs } from '../ui/kit';

const KINDS: [AssetKind | 'all', string][] = [['all', 'All'], ['image', 'Pictures'], ['video', 'Videos'], ['audio', 'Sounds'], ['model', '3D'], ['pdf', 'PDF'], ['web', 'Web'], ['font', 'Fonts'], ['code', 'Code'], ['data', 'Data'], ['other', 'Other']];
const ICON: Record<string, string> = { audio: '♪', model: '⬢', pdf: '▤', web: '⌘', font: 'Aa', code: '{ }', data: '▦', other: '…' };

/** Where an asset is referenced (by id) anywhere in the exhibit, outside the asset list. */
export function usage(id: string): number {
  const d = doc.value;
  if (!d) return 0;
  const { assets: _a, ...rest } = d;
  const json = JSON.stringify(rest);
  let n = 0;
  for (let i = json.indexOf(`"${id}"`); i >= 0; i = json.indexOf(`"${id}"`, i + 1)) n++;
  return n;
}

export function MediaWorkspace() {
  const d = doc.value!;
  const [kind, setKind] = useState<AssetKind | 'all'>('all');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const [over, setOver] = useState(false);
  const all = Object.values(d.assets);
  const counts = useMemo(() => Object.fromEntries(all.map((a) => [a.id, usage(a.id)])), [d]);
  const list = all.filter((a) => (kind === 'all' || a.kind === kind) && (!q || a.name.toLowerCase().includes(q.toLowerCase()))).sort((a, b) => a.name.localeCompare(b.name));
  const total = all.reduce((s, a) => s + (a.size || 0), 0);
  const unused = all.filter((a) => !counts[a.id]);

  const removeUnused = async () => {
    if (!unused.length) return toast('Every file is in use.', 'ok');
    if (!(await confirmBox(`Remove ${unused.length} unused files from the exhibit?`, unused.map((a) => a.name).join(', ').slice(0, 400), 'Remove', true))) return;
    update((x) => { for (const a of unused) delete x.assets[a.id]; });
    toast('Removed from the exhibit. The files stay in the assets folder until you export.', 'ok');
  };

  return (
    <div class="col" style={{ height: '100%', gap: 0 }}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={async (e) => { e.preventDefault(); setOver(false); if (e.dataTransfer?.files.length) { setBusy('Adding…'); await importFiles([...e.dataTransfer.files]); setBusy(''); } }}>
      <div class="row" style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)', flexWrap: 'wrap' }}>
        <button class="primary" onClick={() => importDialog(false)}>＋ Add files</button>
        <button onClick={() => importDialog(true)} title="A folder with index.html, e.g. a PhET simulation">＋ Add web interactive folder</button>
        <Tabs value={kind} onChange={setKind} tabs={KINDS.filter(([k]) => k === 'all' || all.some((a) => a.kind === k))} />
        <span class="spacer" />
        <input type="search" placeholder="Find a file…" style={{ width: '200px' }} value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        <span class="small muted">{all.length} files · {fmtBytes(total)}</span>
        <button onClick={removeUnused} disabled={!unused.length}>Remove unused ({unused.length})</button>
      </div>
      {busy && <div class="pill yellow" style={{ margin: '8px 12px' }}>{busy}</div>}
      <div class="scroll" style={{ flex: 1, padding: '12px', outline: over ? '2px dashed var(--accent)' : 'none', outlineOffset: '-8px' }}>
        {!list.length && <Empty>Drop pictures, videos, sounds, 3D models, fonts or PDFs here, or use Add files. Files are copied into the exhibit folder so the exhibit travels as one package.</Empty>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: '10px' }}>
          {list.map((a) => <AssetCard key={a.id} a={a} uses={counts[a.id] ?? 0} setBusy={setBusy} />)}
        </div>
      </div>
    </div>
  );
}

function Preview(p: { a: Asset }) {
  const { a } = p;
  const url = assetUrl(a);
  const box = { width: '100%', height: '110px', objectFit: 'contain' as const, background: '#010409', borderRadius: '6px', display: 'block' };
  if (a.kind === 'image') return <img src={url} loading="lazy" style={box} />;
  if (a.kind === 'video') return <video src={`${url}#t=0.5`} preload="metadata" muted style={box} onMouseEnter={(e) => e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} />;
  if (a.kind === 'font') return <div style={{ ...box, display: 'grid', placeItems: 'center', fontFamily: `'${fontFamily(a)}', var(--content)`, fontSize: '30px' }}>Aa ಕ अ</div>;
  if (a.kind === 'audio') return <div style={{ ...box, display: 'grid', placeItems: 'center' }}><audio src={url} controls preload="none" style={{ width: '92%' }} /></div>;
  return <div style={{ ...box, display: 'grid', placeItems: 'center', fontSize: '36px', color: 'var(--muted)' }}>{ICON[a.kind] ?? '…'}</div>;
}

function AssetCard(p: { a: Asset; uses: number; setBusy: (s: string) => void }) {
  const { a } = p;
  const info = [a.width && a.height ? `${a.width}×${a.height}` : '', a.duration ? `${a.duration.toFixed(1)} s` : '', fmtBytes(a.size || 0)].filter(Boolean).join(' · ');
  const rename = async () => {
    const n = await promptBox('Rename', a.name, 'The name shown in Studio (the file keeps its name).');
    if (n) update((d) => void (d.assets[a.id].name = n));
  };
  const replace = async () => {
    const [path] = await dialog({ kind: a.kind === 'web' ? 'folder' : 'open', title: `Replace ${a.name}`, filters: MEDIA_FILTERS });
    if (!path) return;
    try {
      const r = await api('/api/project/assets', { paths: [path] });
      const raw = r.assets[0];
      if (raw.error) throw new Error(raw.error);
      update((d) => Object.assign(d.assets[a.id], { name: raw.name, path: raw.path, kind: raw.kind, sha256: raw.sha256, size: raw.size, width: undefined, height: undefined, duration: undefined }));
      probe({ ...a, ...raw });
      toast(`Replaced everywhere it is used (${p.uses})`, 'ok');
    } catch (e) {
      errorToast(e);
    }
  };
  const remove = async () => {
    if (!(await confirmBox(`Remove ${a.name}?`, p.uses ? `It is used in ${p.uses} places; those will show nothing.` : 'It is not used anywhere.', 'Remove', true))) return;
    update((d) => void delete d.assets[a.id]);
  };
  const pages = async () => {
    p.setBusy('Making pictures from the PDF…');
    try {
      const made = await pdfPages(a, 1920, (i, n) => p.setBusy(`Page ${i} of ${n}…`));
      toast(`${made.length} page pictures added. Use them in a Book, a Gallery or Pictures.`, 'ok');
    } catch (e) {
      errorToast(e);
    }
    p.setBusy('');
  };
  return (
    <div class="card" style={{ padding: '8px' }} title={a.path}>
      <Preview a={a} />
      <div class="row" style={{ marginTop: '6px' }}>
        <span class="grow" style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onDblClick={rename}>{a.name}</span>
        <span class={`pill${p.uses ? ' green' : ''}`} title="Places that use this file">{p.uses ? `×${p.uses}` : 'unused'}</span>
      </div>
      <div class="small muted">{a.kind} · {info}</div>
      <div class="row" style={{ marginTop: '6px', gap: '4px', flexWrap: 'wrap' }}>
        <button class="small" onClick={rename}>Rename</button>
        <button class="small" onClick={replace}>Replace</button>
        {a.kind === 'pdf' && <button class="small" onClick={pages}>Make pages</button>}
        <button class="small danger" onClick={remove}>Remove</button>
      </div>
    </div>
  );
}
