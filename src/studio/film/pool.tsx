// The media pool: bins of clips (media, timelines, multicam clips), thumbnails or a list with
// metadata, marks kept on clips, ratings and keywords. Media storage browses this computer's
// folders (picture sequences grouped) to bring files in. Optimised media is made for files the
// viewer cannot play itself.

import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Asset } from '../../shared/model';
import type { Film, PoolClip } from '../../shared/film';
import { MARKER_COLOURS, binChildren, clipName, makeMulticam, newTimeline, poolIn, soundOffset } from '../../shared/film';
import { api, dialog } from '../../shared/api';
import { newId } from '../../shared/model';
import { chooseBox, confirmBox, errorToast, promptBox, toast } from '../../ui/kit';
import { ContextMenu, type Menu } from '../mixer/grid';
import { importDialog, importFiles, register } from '../media-import';
import { doc, update } from '../state';
import { changeFilm, film, fmtDuration, openSource, openTimeline, playable, sound } from './state';
import { POOL_DRAG } from './timeline';

export const binId = (() => {
  let v = '';
  return { get: () => v, set: (x: string) => void (v = x) };
})();

/** Puts media into the pool (the open bin), making optimised media where it is needed. */
export function addToPool(ids: string[], bin?: string) {
  const f = film();
  if (!f || !ids.length) return;
  const target = bin ?? (f.bins.some((b) => b.id === binId.get()) ? binId.get() : f.bins[0].id);
  changeFilm((x) => {
    for (const id of ids) {
      const a = doc.value?.assets[id];
      if (!a || x.pool.some((p) => p.asset === id && p.bin === target)) continue;
      x.pool.push({ id: newId('P'), bin: target, kind: 'media', name: clipName(a.name), asset: id });
    }
  });
  for (const id of ids) void optimiseIfNeeded(id);
}

/** Makes optimised media when the viewer cannot play a file (and the film asks for it). */
export async function optimiseIfNeeded(id: string, force = false) {
  const a = doc.value?.assets[id];
  const f = film();
  if (!a || !f || a.proxy || (a.kind !== 'video' && a.kind !== 'image')) return;
  if (!force && (f.settings.proxies === 'off' || (await playable(a)))) return;
  await makeOptimised(a, f.settings.proxyHeight);
}

export const jobs = new Map<string, { asset: string; progress: number; status: string }>();
let poller = 0;

async function makeOptimised(a: Asset, height: number) {
  try {
    const r = await api<{ job: string; out: string }>('/api/film/proxy', { path: a.path, height });
    jobs.set(r.job, { asset: a.id, progress: 0, status: 'running' });
    toast(`Making optimised media for ${a.name}`, 'info', 2500);
    if (!poller) poller = window.setInterval(pollJobs, 700);
  } catch (e) {
    errorToast(e);
  }
}

async function pollJobs() {
  try {
    const r = await api<{ jobs: { id: string; progress: number; status: string; error: string; result: any }[] }>('/api/film/jobs');
    for (const j of r.jobs) {
      const mine = jobs.get(j.id);
      if (!mine) continue;
      mine.progress = j.progress;
      mine.status = j.status;
      if (j.status === 'done' && j.result?.path) {
        update((d) => {
          const a = d.assets[mine.asset];
          if (a) a.proxy = j.result.path;
        });
        jobs.delete(j.id);
        sound?.forget(mine.asset);
      } else if (j.status === 'failed' || j.status === 'cancelled') {
        if (j.status === 'failed') toast(`Optimised media failed: ${j.error}`, 'error');
        jobs.delete(j.id);
      }
    }
  } catch {
    /* the core is busy */
  }
  if (!jobs.size) {
    clearInterval(poller);
    poller = 0;
  }
}

function thumbUrl(a: Asset): string {
  if (a.kind === 'image' && /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(a.path)) return '/assets/' + a.path.replace(/^assets\//, '').split('/').map(encodeURIComponent).join('/');
  if (a.kind === 'video' || a.kind === 'image') return `/api/film/thumb?path=${encodeURIComponent(a.path)}&t=${Math.min(1, (a.duration ?? 2) / 3).toFixed(2)}&w=192`;
  return '';
}

export function MediaPool(p: { compact?: boolean; onlyKinds?: string[] }) {
  const f = film()!;
  const [bin, setBin] = useState(binId.get() || f.bins[0].id);
  const [q, setQ] = useState('');
  const [view, setView] = useState<'thumbs' | 'list'>('thumbs');
  const [picked, setPicked] = useState<string[]>([]);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [, tick] = useState(0);
  useEffect(() => binId.set(bin), [bin]);
  useEffect(() => {
    const t = setInterval(() => jobs.size && tick((n) => n + 1), 700);
    return () => clearInterval(t);
  }, []);
  const d = doc.value!;
  const items = (q ? f.pool.filter((x) => x.name.toLowerCase().includes(q.toLowerCase()) || x.keywords?.some((k) => k.toLowerCase().includes(q.toLowerCase()))) : poolIn(f, bin))
    .filter((x) => !p.onlyKinds || p.onlyKinds.includes(x.kind === 'media' ? d.assets[x.asset ?? '']?.kind ?? '' : x.kind));

  const pick = (e: MouseEvent, id: string) => {
    if (e.ctrlKey || e.metaKey) setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
    else if (e.shiftKey && picked.length) {
      const ids = items.map((x) => x.id);
      const a = ids.indexOf(picked[picked.length - 1]), b = ids.indexOf(id);
      setPicked([...new Set([...picked, ...ids.slice(Math.min(a, b), Math.max(a, b) + 1)])]);
    } else setPicked([id]);
  };
  const open = (pc: PoolClip) => {
    if (pc.kind === 'timeline' && pc.timeline) openTimeline(pc.timeline);
    else if (pc.kind === 'media' && pc.asset) openSource({ asset: pc.asset, pool: pc.id });
    else if (pc.kind === 'multicam' && pc.multicam) openSource({ multicam: pc.multicam, pool: pc.id });
  };
  const doImport = async () => {
    const added = await importDialog(false);
    addToPool(added.map((a) => a.id), bin);
  };
  const menuFor = (e: MouseEvent, pc?: PoolClip) => {
    e.preventDefault();
    const chosen = pc && !picked.includes(pc.id) ? [pc.id] : picked;
    if (pc && !picked.includes(pc.id)) setPicked([pc.id]);
    const clips = chosen.map((id) => f.pool.find((x) => x.id === id)).filter((x): x is PoolClip => !!x);
    const media = clips.filter((x) => x.kind === 'media' && x.asset);
    setMenu({
      x: e.clientX, y: e.clientY, items: [
        { label: 'Import media…', run: doImport },
        { label: 'New bin', run: async () => { const n = await promptBox('Bin name', 'New bin'); if (n) changeFilm((x) => void x.bins.push({ id: newId('B'), name: n, parent: bin })); } },
        { label: 'New timeline', run: async () => { const n = await promptBox('Timeline name', `Timeline ${f.timelines.length + 1}`); if (n) import('./state').then((m) => m.newTimelineIn(n, bin)); } },
        { label: 'New timeline from the selected clips', disabled: !media.length, run: () => timelineFromClips(media, bin) },
        { label: 'New multicam clip from the selected clips…', disabled: media.length < 2, run: () => multicamFrom(media, bin) },
        'sep',
        { label: 'Open in the source viewer', disabled: !pc, run: () => pc && open(pc) },
        { label: 'Rename…', disabled: clips.length !== 1, run: async () => { const n = await promptBox('Clip name', clips[0].name); if (n) changeFilm((x) => void (x.pool.find((y) => y.id === clips[0].id)!.name = n)); } },
        { label: 'Keywords…', disabled: !clips.length, run: async () => { const n = await promptBox('Keywords (separated by commas)', clips[0].keywords?.join(', ') ?? ''); if (n !== null) changeFilm((x) => { for (const c of x.pool) if (chosen.includes(c.id)) c.keywords = n.split(',').map((k) => k.trim()).filter(Boolean); }); } },
        { label: 'Notes…', disabled: clips.length !== 1, run: async () => { const n = await promptBox('Notes', clips[0].notes ?? ''); if (n !== null) changeFilm((x) => void (x.pool.find((y) => y.id === clips[0].id)!.notes = n)); } },
        ...Object.entries(MARKER_COLOURS).slice(0, 6).map(([n, col]) => ({ label: `Clip colour: ${n}`, run: () => changeFilm((x) => { for (const c of x.pool) if (chosen.includes(c.id)) c.color = col; }) })),
        'sep',
        { label: 'Make optimised media', disabled: !media.length, run: () => media.forEach((m) => void optimiseIfNeeded(m.asset!, true)) },
        { label: 'Delete optimised media', disabled: !media.some((m) => d.assets[m.asset!]?.proxy), run: () => update((x) => { for (const m of media) { const a = x.assets[m.asset!]; if (a) a.proxy = undefined; } }) },
        { label: 'Move to bin…', disabled: !clips.length, run: async () => {
          const names = f.bins.map((b) => b.name).join(', ');
          const n = await promptBox('Move to which bin?', '', names);
          const target = f.bins.find((b) => b.name === n);
          if (target) changeFilm((x) => { for (const c of x.pool) if (chosen.includes(c.id)) c.bin = target.id; });
        } },
        { label: 'Remove from the pool', disabled: !clips.length, run: async () => {
          if (await confirmBox('Remove from the media pool?', 'The files stay in the exhibit’s media; clips on timelines stay.', 'Remove')) changeFilm((x) => void (x.pool = x.pool.filter((c) => !chosen.includes(c.id))));
        } },
      ],
    });
  };

  return (
    <div class={`fm-pool${p.compact ? ' compact' : ''}`} onContextMenu={(e) => menuFor(e)}
      onDragOver={(e) => { if ([...(e.dataTransfer?.types ?? [])].includes('Files')) e.preventDefault(); }}
      onDrop={async (e) => { if (!e.dataTransfer?.files?.length) return; e.preventDefault(); const added = await importFiles([...e.dataTransfer.files]); addToPool(added.map((a) => a.id), bin); }}>
      <div class="fm-pool-bar">
        <button class="small" title="Bring in files" onClick={doImport}>＋ Import</button>
        <input type="search" placeholder="Find clips…" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        <button class={`ghost small${view === 'thumbs' ? ' on' : ''}`} title="Thumbnails" onClick={() => setView('thumbs')}>▦</button>
        <button class={`ghost small${view === 'list' ? ' on' : ''}`} title="List" onClick={() => setView('list')}>☰</button>
      </div>
      <div class="fm-pool-main">
        {!p.compact && <Bins f={f} bin={bin} setBin={setBin} />}
        <div class={`fm-pool-items ${view}`} onPointerDown={(e) => { if (e.target === e.currentTarget) setPicked([]); }}>
          {!items.length && <p class="small muted" style={{ padding: '8px' }}>Import media (or drop files here), then double-click a clip to see it in the source viewer, or drag it to the timeline.</p>}
          {view === 'list' && items.length > 0 && (
            <div class="fm-pool-row head"><span>Name</span><span>Length</span><span>Size</span><span>Rate</span><span>Codec</span><span>Rating</span></div>
          )}
          {items.map((pc) => <PoolItem key={pc.id} pc={pc} f={f} view={view} on={picked.includes(pc.id)} picked={picked}
            onPick={(e) => pick(e, pc.id)} onOpen={() => open(pc)} onMenu={(e) => menuFor(e, pc)} />)}
        </div>
      </div>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
    </div>
  );
}

function Bins(p: { f: Film; bin: string; setBin: (id: string) => void }) {
  const tree = (parent: string | undefined, depth: number): preact.JSX.Element[] => binChildren(p.f, parent).flatMap((b) => [
    <div key={b.id} class={`fm-bin${p.bin === b.id ? ' on' : ''}`} style={{ paddingLeft: `${8 + depth * 12}px` }} onClick={() => p.setBin(b.id)}
      onDragOver={(e) => { if ([...(e.dataTransfer?.types ?? [])].includes(POOL_DRAG)) e.preventDefault(); }}
      onDrop={(e) => { const ids: string[] = JSON.parse(e.dataTransfer!.getData(POOL_DRAG) || '[]'); changeFilm((x) => { for (const c of x.pool) if (ids.includes(c.id)) c.bin = b.id; }); }}
      onDblClick={async () => { const n = await promptBox('Bin name', b.name); if (n) changeFilm((x) => void (x.bins.find((y) => y.id === b.id)!.name = n)); }}
      onContextMenu={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!b.parent) return;
        if (await confirmBox(`Delete the bin ${b.name}?`, 'Its clips move to the bin above.', 'Delete', true)) changeFilm((x) => {
          for (const c of x.pool) if (c.bin === b.id) c.bin = b.parent!;
          for (const c of x.bins) if (c.parent === b.id) c.parent = b.parent;
          x.bins = x.bins.filter((y) => y.id !== b.id);
        });
      }}>
      <span>{depth ? '📁' : '🗄'}</span> {b.name} <span class="muted small">{p.f.pool.filter((c) => c.bin === b.id).length}</span>
    </div>,
    ...tree(b.id, depth + 1),
  ]);
  return <div class="fm-bins">{tree(undefined, 0)}</div>;
}

function PoolItem(p: { pc: PoolClip; f: Film; view: 'thumbs' | 'list'; on: boolean; picked: string[]; onPick: (e: MouseEvent) => void; onOpen: () => void; onMenu: (e: MouseEvent) => void }) {
  const pc = p.pc;
  const a = pc.asset ? doc.value?.assets[pc.asset] : undefined;
  const t = pc.timeline ? p.f.timelines.find((x) => x.id === pc.timeline) : undefined;
  const m = pc.multicam ? p.f.multicams.find((x) => x.id === pc.multicam) : undefined;
  const icon = pc.kind === 'timeline' ? '🎬' : pc.kind === 'multicam' ? '🎥' : a?.kind === 'audio' ? '♪' : a?.kind === 'image' ? '🖼' : '▶';
  const length = a?.duration ?? (t ? undefined : m?.length);
  const job = a ? [...jobs.values()].find((j) => j.asset === a.id) : undefined;
  const drag = (e: DragEvent) => {
    const ids = p.on ? p.picked : [pc.id];
    e.dataTransfer!.setData(POOL_DRAG, JSON.stringify(ids));
    e.dataTransfer!.effectAllowed = 'copy';
  };
  const meta = a?.media;
  if (p.view === 'list') {
    return (
      <div class={`fm-pool-row${p.on ? ' on' : ''}`} draggable onDragStart={drag} onClick={p.onPick} onDblClick={p.onOpen} onContextMenu={p.onMenu} style={pc.color ? { boxShadow: `inset 3px 0 ${pc.color}` } : undefined}>
        <span class="fm-pname">{icon} {pc.name}{a?.proxy ? ' ⚡' : ''}{job ? ` (${Math.round(job.progress * 100)}%)` : ''}</span>
        <span class="mono">{fmtDuration(length)}</span>
        <span class="mono">{meta?.video ? `${meta.video.width}×${meta.video.height}` : a?.width ? `${a.width}×${a.height}` : ''}</span>
        <span class="mono">{meta?.video?.fps ? meta.video.fps.toFixed(3).replace(/\.?0+$/, '') : ''}</span>
        <span>{meta?.video?.codec ?? meta?.audio?.codec ?? ''}</span>
        <span>{'★'.repeat(pc.rating ?? 0)}</span>
      </div>
    );
  }
  const url = a ? thumbUrl(a) : '';
  return (
    <div class={`fm-pool-tile${p.on ? ' on' : ''}`} draggable onDragStart={drag} onClick={p.onPick} onDblClick={p.onOpen} onContextMenu={p.onMenu}
      title={`${pc.name}${length ? ` · ${fmtDuration(length)}` : ''}${meta?.video ? `\n${meta.video.width}×${meta.video.height} · ${meta.video.codec} · ${meta.video.fps?.toFixed(2)} fps${meta.video.depth ? ` · ${meta.video.depth}-bit` : ''}` : ''}${meta?.audio ? `\nSound: ${meta.audio.codec}, ${meta.audio.channels} ch, ${meta.audio.rate} Hz` : ''}${meta?.timecode ? `\nTimecode ${meta.timecode}` : ''}${a?.proxy ? '\nPlays from optimised media' : ''}`}>
      <div class="fm-tile-pic" style={pc.color ? { borderColor: pc.color } : undefined}>
        {url ? <img src={url} loading="lazy" onError={(e) => ((e.currentTarget as HTMLImageElement).style.display = 'none')} /> : <span class="fm-tile-icon">{icon}</span>}
        {length ? <span class="fm-tile-len mono">{fmtDuration(length)}</span> : null}
        {a?.proxy && <span class="fm-tile-badge" title="Optimised media">⚡</span>}
        {job && <span class="fm-tile-job" style={{ width: `${Math.round(job.progress * 100)}%` }} />}
      </div>
      <div class="fm-tile-name">{pc.name}</div>
    </div>
  );
}

/** A timeline of the selected clips, one after another. */
function timelineFromClips(clips: PoolClip[], bin: string) {
  const f = film();
  if (!f) return;
  import('../../shared/film').then((m) => {
    const t = newTimeline(clips.length === 1 ? clips[0].name : `Timeline ${f.timelines.length + 1}`, f.settings.width, f.settings.height, f.settings.fps);
    const v = t.tracks[0].id, au = t.tracks[1].id;
    let at = 0;
    for (const pc of clips) {
      const a = doc.value?.assets[pc.asset!];
      if (!a) continue;
      const made = m.clipsForMedia(t, { id: a.id, kind: a.kind, name: a.name, duration: a.duration, audio: a.media ? !!a.media.audio : undefined }, at, v, au, pc.in ?? 0, pc.out);
      t.clips.push(...made);
      at = Math.max(at, ...made.map(m.clipEnd));
    }
    changeFilm((x) => {
      x.timelines.push(t);
      x.pool.push({ id: newId('P'), bin, kind: 'timeline', name: t.name, timeline: t.id });
    });
    openTimeline(t.id);
  });
}

/** A multicam clip of the selected clips, lined up by their starts, timecodes or sound. */
async function multicamFrom(clips: PoolClip[], bin: string) {
  const how = await chooseBox('New multicam clip', [['sound', 'Lined up by their sound'], ['timecode', 'Lined up by their timecodes'], ['in', 'Starting together']], `${clips.length} clips become the angles of one multicam clip.`);
  if (!how) return;
  const sync = how as 'sound' | 'timecode' | 'in';
  const assets = clips.map((c) => doc.value!.assets[c.asset!]).filter(Boolean);
  const angles = assets.map((a) => {
    const tc = a.media?.timecode;
    let tcSec: number | undefined;
    if (tc) {
      const parts = tc.split(/[:;]/).map(Number);
      const fps = Math.round(a.media?.video?.fps ?? 25);
      tcSec = parts[0] * 3600 + parts[1] * 60 + parts[2] + parts[3] / fps;
    }
    return { asset: a.id, name: clipName(a.name), duration: a.duration ?? 0, tc: tcSec, offset: 0 };
  });
  if (sync === 'sound' && sound) {
    // Each angle's sound against the first one's (the first 60 seconds).
    toast('Lining up the angles by their sound…', 'info', 3000);
    const n = 60 * 8000;
    const mono = async (id: string) => {
      const ch = await sound!.read(id, 0, 60 * 48000);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = (ch[0][i * 6] + ch[1][i * 6]) * 0.5;
      return out;
    };
    try {
      const ref = await mono(angles[0].asset);
      for (let i = 1; i < angles.length; i++) angles[i].offset = soundOffset(ref, await mono(angles[i].asset), 8000, 20);
    } catch (e) {
      errorToast(e);
    }
  }
  const m = makeMulticam(`Multicam ${(film()?.multicams.length ?? 0) + 1}`, angles, sync);
  changeFilm((x) => {
    x.multicams.push(m);
    x.pool.push({ id: newId('P'), bin, kind: 'multicam', name: m.name, multicam: m.id });
  });
  toast(`${m.name}: ${angles.length} angles`, 'ok');
}

// ---------------------------------------------------------------- media storage

interface Place { name: string; path: string; kind: string }
interface Entry { name: string; path: string; dir?: boolean; kind?: string; size?: number; pattern?: string; first?: number; count?: number }

/** This computer's folders, to bring media in (the Media page). */
export function MediaStorage(p: { onPreview: (path: string, kind: string) => void }) {
  const [places, setPlaces] = useState<Place[]>([]);
  const [path, setPath] = useState('');
  const [list, setList] = useState<{ folders: Entry[]; files: Entry[] } | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ places: Place[] }>('/api/film/fs/places').then((r) => {
      setPlaces(r.places);
      if (r.places[0]) setPath(r.places[0].path);
    }).catch((e) => setError(String(e.message ?? e)));
  }, []);
  useEffect(() => {
    if (!path) return;
    setPicked([]);
    api<{ folders: Entry[]; files: Entry[] }>(`/api/film/fs/list?path=${encodeURIComponent(path)}`).then((r) => { setList(r); setError(''); }).catch((e) => { setList(null); setError(String(e.message ?? e)); });
  }, [path]);
  const files = list?.files ?? [];
  const byPath = useMemo(() => new Map(files.map((x) => [x.path, x])), [list]);
  const bring = async (paths: string[]) => {
    const f = film();
    if (!f) return;
    setBusy(true);
    try {
      const items = paths.map((x) => byPath.get(x)!).filter(Boolean).map((x) => (x.kind === 'sequence' ? { kind: 'sequence', pattern: x.pattern, first: x.first, name: x.name } : { path: x.path }));
      const r = await api<{ assets: any[] }>('/api/film/fs/import', { items, fps: f.settings.fps });
      const added = register(r.assets);
      addToPool(added.map((a) => a.id));
      if (added.length) toast(`Added ${added.length} to the media pool`, 'ok', 2500);
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };
  const up = () => {
    const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/);
    if (parts.length > 1) setPath(parts.slice(0, -1).join(path.includes('\\') ? '\\' : '/') || '/');
  };
  return (
    <div class="fm-storage">
      <div class="fm-places">
        {places.map((pl) => <div key={pl.path} class={`fm-place${path.startsWith(pl.path) ? ' on' : ''}`} onClick={() => setPath(pl.path)} title={pl.path}>{pl.kind === 'drive' ? '💽' : pl.kind === 'exhibit' ? '🗃' : pl.kind === 'home' ? '🏠' : '📁'} {pl.name}</div>)}
        <button class="small ghost" onClick={async () => { const d2 = await dialog({ kind: 'folder', title: 'Open a folder' }); if (d2[0]) setPath(d2[0]); }}>Other folder…</button>
      </div>
      <div class="fm-files">
        <div class="fm-files-bar">
          <button class="small ghost" onClick={up} title="Up a folder">↑</button>
          <input class="mono small grow" value={path} onKeyDown={(e) => { if (e.key === 'Enter') setPath(e.currentTarget.value); }} />
          <button class="small primary" disabled={!picked.length || busy} onClick={() => bring(picked)}>{busy ? 'Adding…' : `Add to the pool${picked.length ? ` (${picked.length})` : ''}`}</button>
        </div>
        {error && <p class="small" style={{ color: 'var(--red)', padding: '6px' }}>{error}</p>}
        <div class="fm-files-list">
          {list?.folders.map((x) => <div key={x.path} class="fm-file dir" onDblClick={() => setPath(x.path)}>📁 {x.name}</div>)}
          {files.map((x) => (
            <div key={x.path} class={`fm-file${picked.includes(x.path) ? ' on' : ''}`} draggable
              onClick={(e) => setPicked(e.ctrlKey || e.metaKey ? (picked.includes(x.path) ? picked.filter((y) => y !== x.path) : [...picked, x.path]) : [x.path])}
              onDblClick={() => (x.kind === 'sequence' ? bring([x.path]) : p.onPreview(x.path, x.kind ?? ''))}>
              <span>{x.kind === 'video' ? '▶' : x.kind === 'audio' ? '♪' : x.kind === 'sequence' ? '🎞' : '🖼'}</span>
              <span class="grow">{x.name}{x.kind === 'sequence' ? ` (${x.count} pictures)` : ''}</span>
              <span class="muted small mono">{x.size ? `${(x.size / 1e6).toFixed(1)} MB` : ''}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
