// The mixer's browser: media files of the exhibit, sources (generators, scenes, node networks,
// animations, cameras, other compositions) and effects — dragged onto clips, layers and stacks.

import { useEffect, useState } from 'preact/hooks';
import { EFFECTS } from '../../engine/live/effects';
import { GENERATORS } from '../../engine/live/generators';
import { assetUrl } from '../../shared/api';
import { Tabs, errorToast } from '../../ui/kit';
import { doc } from '../state';
import { importDialog } from '../media-import';
import { DRAG_TYPE, type DragItem } from './model';
import { ShaderLibrary, importShaderFiles } from './shaders';
import { StreamsDialog } from './streams';
import { STREAM_KINDS, type VideoSourceInfo } from '../../engine/live/streams';
import { api } from '../../shared/api';
import { canCapture, captures, startCapture } from '../capture';

function Item(p: { item: DragItem; icon: string; label: string; thumb?: string; detail?: string }) {
  return (
    <div class="bitem" draggable title={`${p.label}${p.detail ? ` — ${p.detail}` : ''} (drag onto a clip slot${p.item.kind === 'fx' ? ' or an effect stack' : ''})`}
      onDragStart={(e) => { e.dataTransfer?.setData(DRAG_TYPE, JSON.stringify(p.item)); e.dataTransfer!.effectAllowed = 'copy'; }}>
      {p.thumb ? <span class="thumb" style={{ backgroundImage: `url("${p.thumb}")` }} /> : <span class="ico">{p.icon}</span>}
      <span class="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.label}</span>
      {p.detail && <span class="small muted">{p.detail}</span>}
    </div>
  );
}

export function Browser(p: { compId: string }) {
  const [tab, setTab] = useState<'files' | 'sources' | 'effects'>('files');
  const [q, setQ] = useState('');
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [shaders, setShaders] = useState(false);
  const [streams, setStreams] = useState(false);
  const [videoIn, setVideoIn] = useState<VideoSourceInfo[] | null>(null);
  const findStreams = () => api('/api/video/sources').then((r) => setVideoIn(r.sources ?? [])).catch(() => setVideoIn([]));
  useEffect(() => {
    if (tab === 'sources') findStreams();
  }, [tab]);
  useEffect(() => {
    if (tab === 'sources') navigator.mediaDevices?.enumerateDevices().then((l) => setCams(l.filter((d) => d.kind === 'videoinput'))).catch(() => {});
  }, [tab]);
  const d = doc.value!;
  const comp = (d.compositions ?? []).find((c) => c.id === p.compId);
  const match = (s: string) => !q || s.toLowerCase().includes(q.toLowerCase());
  const files = Object.values(d.assets).filter((a) => (['image', 'video', 'audio'].includes(a.kind) || /\.(swf|dcr|dir|dxr)$/i.test(a.name)) && match(a.name)).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <section class="browser">
      <div class="panel-head">
        <Tabs value={tab} onChange={setTab} tabs={[['files', 'Files'], ['sources', 'Sources'], ['effects', 'Effects']]} />
      </div>
      <div style={{ padding: '6px 8px 0' }}><input type="search" placeholder="Search" value={q} onInput={(e) => setQ(e.currentTarget.value)} /></div>
      <div class="panel-body" style={{ paddingTop: '4px' }}>
        {tab === 'files' && (
          <>
            <button class="small" style={{ width: '100%', marginBottom: '6px' }} onClick={() => importDialog().catch(errorToast)}>+ Import media…</button>
            {files.map((a) => (
              <Item key={a.id} item={{ kind: 'asset', id: a.id }} icon={a.kind === 'video' ? '▶' : a.kind === 'audio' ? '♪' : /\.swf$/i.test(a.name) ? 'ƒ' : /\.(dcr|dir|dxr)$/i.test(a.name) ? '◆' : '◩'}
                thumb={a.kind === 'image' ? assetUrl(a) : undefined} label={a.name} detail={a.duration ? `${a.duration.toFixed(1)} s` : a.width ? `${a.width}×${a.height}` : ''} />
            ))}
            {!files.length && <div class="small muted">No pictures, videos or sounds yet.</div>}
          </>
        )}
        {tab === 'sources' && (
          <>
            <ShaderButtons open={() => setShaders(true)} />
            {['Colour', 'Pattern', 'Motion', 'Text', 'Audio', 'Capture', 'Shaders', 'Plug-ins'].map((g) => {
              const list = GENERATORS.filter((x) => x.group === g && match(x.name));
              return list.length ? <div key={g}><div class="bgroup">{g === 'Shaders' ? 'Imported shaders' : g === 'Plug-ins' ? 'From plug-ins' : `Generators · ${g}`}</div>{list.map((x) => <Item key={x.id} item={{ kind: 'gen', id: x.id }} icon={g === 'Shaders' ? '✸' : g === 'Plug-ins' ? '⧈' : '✺'} label={x.name} />)}</div> : null;
            })}
            {d.scenes.filter((s) => match(s.name)).length > 0 && <div class="bgroup">Exhibit scenes</div>}
            {d.scenes.filter((s) => match(s.name)).map((s) => <Item key={s.id} item={{ kind: 'scene', id: s.id }} icon="▣" label={s.name} detail={`${s.width}×${s.height}`} />)}
            {(d.networks ?? []).length > 0 && <div class="bgroup">Node networks</div>}
            {(d.networks ?? []).filter((n) => match(n.name)).map((n) => <Item key={n.id} item={{ kind: 'network', id: n.id }} icon="⧉" label={n.name} />)}
            {(d.animations ?? []).length > 0 && <div class="bgroup">Animations</div>}
            {(d.animations ?? []).filter((n) => match(n.name)).map((n) => <Item key={n.id} item={{ kind: 'animation', id: n.id }} icon="✎" label={n.name} />)}
            {(d.sketches ?? []).length > 0 && <div class="bgroup">Sketches</div>}
            {(d.sketches ?? []).filter((n) => match(n.name)).map((n) => <Item key={n.id} item={{ kind: 'sketch', id: n.id }} icon="✺" label={n.name} />)}
            {(d.holograms ?? []).length > 0 && <div class="bgroup">Holograms</div>}
            {(d.holograms ?? []).filter((n) => match(n.name)).map((n) => <Item key={n.id} item={{ kind: 'hologram', id: n.id }} icon="◬" label={n.name} />)}
            {(d.sandboxes ?? []).length > 0 && <div class="bgroup">Physics sandboxes</div>}
            {(d.sandboxes ?? []).filter((n) => match(n.name)).map((n) => <Item key={n.id} item={{ kind: 'sandbox', id: n.id }} icon="⚙" label={n.name} />)}
            {(d.tours ?? []).length > 0 && <div class="bgroup">Virtual tours</div>}
            {(d.tours ?? []).filter((n) => match(n.name)).map((n) => <Item key={n.id} item={{ kind: 'tour', id: n.id }} icon="⌖" label={n.name} />)}
            {(d.skies ?? []).length + (d.domes ?? []).length > 0 && <div class="bgroup">Skies and domes</div>}
            {(d.skies ?? []).filter((n) => match(n.name)).map((n) => <Item key={n.id} item={{ kind: 'sky', id: n.id }} icon="✦" label={n.name} />)}
            {(d.domes ?? []).filter((n) => match(n.name)).map((n) => <Item key={n.id} item={{ kind: 'dome', id: n.id }} icon="◓" label={n.name} />)}
            {comp && (
              <>
                <div class="bgroup" title="A clip that shows what another layer or layer group shows, so it can be reused with other effects">Layer router</div>
                {[...(comp.groups ?? []).map((g) => ({ id: g.id, label: g.name, icon: '▤' })), ...comp.layers.map((l, i) => ({ id: l.id, label: `${i + 1}. ${l.name}`, icon: '▭' }))].filter((x) => match(x.label)).map((x) => (
                  <Item key={x.id} item={{ kind: 'route', id: x.id, label: x.label }} icon={x.icon} label={x.label} detail="layer router" />
                ))}
              </>
            )}
            {(d.compositions ?? []).filter((c) => c.id !== p.compId).length > 0 && <div class="bgroup">Other compositions</div>}
            {(d.compositions ?? []).filter((c) => c.id !== p.compId && match(c.name)).map((c) => <Item key={c.id} item={{ kind: 'comp', id: c.id }} icon="▦" label={c.name} />)}
            <div class="bgroup row" style={{ justifyContent: 'space-between' }}>
              <span>Live streams</span>
              <span>
                <button class="icon ghost small" title="Look again (OMT, NDI, Spout, Syphon, WebRTC)" onClick={findStreams}>⟳</button>
                <button class="ghost small" title="Send outputs to other programs; WebRTC addresses" onClick={() => setStreams(true)}>Streams…</button>
              </span>
            </div>
            {videoIn === null && <div class="small muted">Looking…</div>}
            {videoIn?.length === 0 && <div class="small muted">None found. Other programs' OMT, NDI, Spout and Syphon outputs, and WebRTC publishers, show here.</div>}
            {videoIn?.filter((v) => match(v.label) && !captures.value.some((c) => c.id === v.id)).map((v) => <Item key={v.id} item={{ kind: 'stream', id: v.id, label: v.label }} icon="📡" label={v.label} detail={STREAM_KINDS[v.kind] ?? v.kind} />)}
            <div class="bgroup row" style={{ justifyContent: 'space-between' }}>
              <span>Screen capture</span>
              <button class="ghost small" title="Capture a screen, a window or a browser tab and use it in clips (while this Studio is open)"
                onClick={() => startCapture().then(() => setTimeout(findStreams, 800)).catch((e) => { if (!/denied|Permission|NotAllowed|abort/i.test(String(e?.message ?? e))) errorToast(e); })}
                disabled={!canCapture()}>+ Capture…</button>
            </div>
            {!canCapture() && <div class="small muted">This window cannot capture the screen. Open the Studio in Chrome, Edge or Firefox, or send the screen from OBS (WHIP, OMT, NDI, Spout or Syphon).</div>}
            {captures.value.map((c) => (
              <div key={c.id} class="row" style={{ gap: '4px' }}>
                <span class="grow"><Item item={{ kind: 'stream', id: c.id, label: c.name }} icon="🖥" label={c.name} detail="screen capture" /></span>
                <button class="icon ghost small danger" title="Stop capturing" onClick={() => { c.stop(); setTimeout(findStreams, 300); }}>■</button>
              </div>
            ))}
            <div class="bgroup">Live cameras</div>
            <Item item={{ kind: 'camera', id: '' }} icon="📷" label="Default camera" />
            {cams.filter((c) => c.label && match(c.label)).map((c) => <Item key={c.deviceId} item={{ kind: 'camera', id: c.label }} icon="📷" label={c.label} />)}
          </>
        )}
        {tab === 'effects' && <ShaderButtons open={() => setShaders(true)} />}
        {tab === 'effects' && ['Colour', 'Distort', 'Blur', 'Stylise', 'Time', 'Key', 'Mask', 'Patches', 'Shaders', 'Plug-ins'].map((g) => {
          const list = EFFECTS.filter((x) => x.group === g && match(x.name));
          return list.length ? <div key={g}><div class="bgroup" title={g === 'Patches' ? 'Effects made of node networks: build one in Nodes with an Effect In operator' : ''}>{g === 'Patches' ? 'Patches (node networks)' : g}</div>{list.map((x) => <Item key={x.id} item={{ kind: 'fx', id: x.id }} icon={g === 'Patches' ? '⧉' : '✦'} label={x.name} />)}</div> : null;
        })}
      </div>
      {shaders && <ShaderLibrary onClose={() => setShaders(false)} />}
      {streams && <StreamsDialog onClose={() => setStreams(false)} />}
    </section>
  );
}

function ShaderButtons(p: { open: () => void }) {
  return (
    <div class="row" style={{ gap: '4px', marginBottom: '6px' }}>
      <button class="small grow" title="ISF files (.fs, .vs) or Shadertoy JSON" onClick={() => importShaderFiles().catch(errorToast)}>+ Import shaders…</button>
      <button class="small" title="Imported ISF and Shadertoy shaders" onClick={p.open}>Shaders…</button>
    </div>
  );
}
