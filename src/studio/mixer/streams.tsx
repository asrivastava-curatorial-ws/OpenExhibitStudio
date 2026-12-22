// Streams: outputs of the exhibit sent live to other programs and computers (OMT, NDI, Spout,
// Syphon, a Linux virtual camera, WebRTC players), and the addresses WebRTC publishers such as
// OBS (WHIP) send to. What each protocol needs on this computer is shown next to it.

import { useEffect, useState } from 'preact/hooks';
import { newId, nodeStreams, type VideoStream } from '../../shared/model';
import { api } from '../../shared/api';
import { Check, Modal, Num, Select, Text, confirmBox, errorToast, toast } from '../../ui/kit';
import { STREAM_KINDS } from '../../engine/live/streams';
import { doc, update } from '../state';

interface Status {
  streams: { id: string; name: string; frames: number; age: number; live: boolean; size: [number, number] | null; watching: number }[];
  backends: { id: string; label: string; problem: string }[];
  gateway: boolean;
}

const PROTOCOLS: [string, string, string][] = [
  ['omt', 'OMT', 'Open Media Transport: open and free; vMix, OBS (plug-in) and others receive it on the network.'],
  ['ndi', 'NDI', 'Needs the NDI Runtime (NDI Tools) on this computer.'],
  ['spout', 'Spout', 'Windows: other programs on this computer (Resolume, TouchDesigner, OBS with the Spout plug-in).'],
  ['syphon', 'Syphon', 'macOS: other programs on this computer.'],
  ['v4l2', 'Virtual camera', 'Linux: shows as a webcam in other programs (needs v4l2loopback).'],
];

const SIZES: [string, string][] = [['1920x1080', '1920 × 1080'], ['1280x720', '1280 × 720'], ['3840x2160', '3840 × 2160'], ['1080x1920', '1080 × 1920 (portrait)'], ['custom', 'Other…']];

const RATES = [10, 15, 24, 25, 30, 50, 60];

/** Frame rates to choose from (with the stream's own, if it is another). */
function fpsOptions(fps: number): [string, string][] {
  const list = RATES.includes(fps) || !(fps > 0) ? RATES : [...RATES, fps].sort((a, b) => a - b);
  return list.map((r) => [String(r), `${r} fps`]);
}

function copy(text: string) {
  navigator.clipboard?.writeText(text).then(() => toast('Copied', 'ok', 1500)).catch(() => {});
}

export function StreamsDialog(p: { onClose: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [info, setInfo] = useState<{ port: number; addresses: string[] } | null>(null);
  const [key, setKey] = useState('');
  const [inName, setInName] = useState('obs');
  useEffect(() => {
    const load = () => api('/api/video/status').then(setStatus).catch(() => {});
    load();
    api('/api/info').then((i) => setInfo({ port: i.port, addresses: i.addresses ?? [] })).catch(() => {});
    api('/api/video/key').then((k) => setKey(k.key)).catch(errorToast);
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, []);
  const d = doc.value!;
  const list = d.streams ?? [];
  const host = info?.addresses?.[0] ? `${info.addresses[0]}:${info.port}` : location.host;
  // Spout is built only into the Windows app and Syphon only into the macOS one.
  const problem = (id: string) => {
    if (!status) return undefined;
    const b = status.backends.find((x) => x.id === id);
    return b ? b.problem : id === 'spout' ? 'Spout works in the Windows app' : id === 'syphon' ? 'Syphon works in the macOS app' : 'not available here';
  };
  const add = () => {
    const comp = d.compositions?.[0];
    const s: VideoStream = {
      id: newId('ST'), name: comp?.name ?? d.title, on: true,
      source: comp ? { type: 'composition', comp: comp.id } : { type: 'screen', screen: d.screens[0]?.id ?? '' },
      width: comp?.width ?? 1920, height: comp?.height ?? 1080, fps: 30, send: ['omt'],
    };
    update((x) => void (x.streams = [...(x.streams ?? []), s]));
  };
  const set = (id: string, patch: Partial<VideoStream>) => update((x) => {
    const s = x.streams?.find((y) => y.id === id);
    if (s) Object.assign(s, patch);
  }, `stream:${id}`);
  return (
    <Modal title="Streams" wide onClose={p.onClose} actions={<button onClick={p.onClose}>Close</button>}>
      {status && !status.gateway && (
        <div class="notice warn" style={{ marginBottom: '10px' }}>
          The streams page is not running on this computer, so nothing is sent and WebRTC cannot connect. The app starts it by itself when the exhibit has streams; in a browser, open <code>/streams.html</code>.
        </div>
      )}
      <h3 class="small-head">Send outputs</h3>
      <div class="stream-list">
        {list.map((s) => {
          const live = status?.streams.find((x) => x.id === `out:${s.id}`);
          const size = `${s.width}x${s.height}`;
          return (
            <div key={s.id} class="stream-row">
              <div class="grid3">
                <label class="field"><span>Name others see</span><Text value={s.name} onChange={(name) => set(s.id, { name })} /></label>
                <label class="field"><span>Picture</span>
                  <Select value={`${s.source.type}:${(s.source as any).comp ?? (s.source as any).screen ?? (s.source as any).network ?? (s.source as any).output}`}
                    onChange={(v) => { const [t, id] = v.split(':'); set(s.id, { source: t === 'composition' ? { type: 'composition', comp: id } : t === 'screen' ? { type: 'screen', screen: id } : t === 'network' ? { type: 'network', network: id } : { type: 'output', output: id } }); }}
                    options={[
                      ...(d.compositions ?? []).map((c) => [`composition:${c.id}`, `Mixer: ${c.name}`] as [string, string]),
                      ...d.screens.map((sc) => [`screen:${sc.id}`, `Screen: ${sc.name}`] as [string, string]),
                      ...(d.networks ?? []).map((n) => [`network:${n.id}`, `Nodes: ${n.name}`] as [string, string]),
                      ...(d.installation?.outputs ?? []).map((o: any) => [`output:${o.id}`, `Output: ${o.name}`] as [string, string]),
                    ]} />
                </label>
                <label class="field"><span>Size and rate</span>
                  <div class="row" style={{ gap: '4px' }}>
                    <Select value={SIZES.some(([v]) => v === size) ? size : 'custom'} onChange={(v) => { if (v !== 'custom') { const [w, h] = v.split('x').map(Number); set(s.id, { width: w, height: h }); } }} options={SIZES} />
                    <Select value={String(s.fps)} onChange={(v) => set(s.id, { fps: Number(v) })} options={fpsOptions(s.fps)} />
                  </div>
                </label>
              </div>
              {!SIZES.some(([v]) => v === size) && (
                <div class="row" style={{ gap: '6px', marginBottom: '6px' }}>
                  <Num value={s.width} min={16} max={7680} onChange={(width) => set(s.id, { width })} /> × <Num value={s.height} min={16} max={4320} onChange={(height) => set(s.id, { height })} />
                </div>
              )}
              <div class="row" style={{ gap: '14px', flexWrap: 'wrap' }}>
                {PROTOCOLS.map(([id, label, hint]) => {
                  const pr = problem(id);
                  return (
                    <label key={id} class="row" style={{ gap: '4px', opacity: pr ? 0.55 : 1 }} title={pr || hint}>
                      <input type="checkbox" checked={s.send.includes(id)} onChange={(e) => set(s.id, { send: e.currentTarget.checked ? [...s.send, id] : s.send.filter((x) => x !== id) })} />
                      {label}{pr ? ' ⚠' : ''}
                    </label>
                  );
                })}
                <span class="grow" />
                <span title="Send it upside down, for programs that show it flipped (some older OpenGL Syphon apps)"><Check value={!!s.flip} onChange={(flip) => set(s.id, { flip })} label="Flip" /></span>
                <Check value={s.on} onChange={(on) => set(s.id, { on })} label="On" />
                <span class={`pill ${live?.live ? 'green' : ''}`}>{live?.live ? `sending · ${live.size?.[0]}×${live.size?.[1]}` : s.on ? 'not sending' : 'off'}</span>
                <button class="icon ghost danger" title="Remove" onClick={async () => { if (await confirmBox(`Stop and remove ${s.name}?`, '', 'Remove', true)) update((x) => void (x.streams = x.streams!.filter((y) => y.id !== s.id))); }}>✕</button>
              </div>
              <div class="small muted">
                WebRTC players (WHEP): <code>http://{host}/whep/{encodeURIComponent(s.name)}</code>
                {' '}<button class="ghost small" onClick={() => copy(`http://${host}/whep/${encodeURIComponent(s.name)}`)}>Copy</button>
                {s.send.map((x) => problem(x) && <div key={x} class="warn-text">{STREAM_KINDS[x] ?? x}: {problem(x)}</div>)}
              </div>
            </div>
          );
        })}
        <button onClick={add}>+ Stream an output</button>
        {nodeStreams(d).map((s) => {
          const live = status?.streams.find((x) => x.id === `out:${s.id}`);
          const net = d.networks?.find((n) => n.id === (s.source as any).network);
          return (
            <div key={s.id} class="stream-row row" style={{ gap: '10px' }}>
              <b>{s.name}</b>
              <span class="small muted grow">A Stream Out operator in {net?.name ?? 'a node network'} · {s.width}×{s.height} · {s.send.map((x) => STREAM_KINDS[x] ?? x).join(', ') || 'WebRTC only'} — change it there</span>
              <span class={`pill ${live?.live ? 'green' : ''}`}>{live?.live ? `sending · ${live.size?.[0]}×${live.size?.[1]}` : 'not sending'}</span>
            </div>
          );
        })}
      </div>

      <h3 class="small-head" style={{ marginTop: '16px' }}>Receive from WebRTC publishers (WHIP)</h3>
      <p class="small muted" style={{ marginTop: 0 }}>
        In OBS: Settings › Stream › Service <b>WHIP</b>, then the server address and bearer token below. The picture appears under <b>Live streams</b> in Sources as <b>WebRTC: {inName}</b>.
      </p>
      <div class="grid2">
        <label class="field"><span>Stream name</span><Text value={inName} onChange={setInName} live /></label>
        <label class="field"><span>Server address</span>
          <div class="row" style={{ gap: '4px' }}><input type="text" readOnly value={`http://${host}/whip/${encodeURIComponent(inName)}`} /><button class="small" onClick={() => copy(`http://${host}/whip/${encodeURIComponent(inName)}`)}>Copy</button></div>
        </label>
      </div>
      <label class="field"><span>Bearer token (this computer's stream key)</span>
        <div class="row" style={{ gap: '4px' }}>
          <input type="text" readOnly value={key} style={{ fontFamily: 'var(--mono)' }} />
          <button class="small" onClick={() => copy(key)}>Copy</button>
          <button class="small" title="Old addresses stop working" onClick={async () => { if (await confirmBox('Make a new stream key?', 'Programs using the old key can no longer connect.', 'New key')) api('/api/video/key', {}).then((k) => setKey(k.key)).catch(errorToast); }}>New key</button>
        </div>
      </label>

      <h3 class="small-head" style={{ marginTop: '16px' }}>On this computer</h3>
      <div class="stream-backends">
        {status?.backends.map((b) => (
          <div key={b.id} class="row" style={{ gap: '6px' }}>
            <span class={`dot ${b.problem ? 'off' : 'on'}`} /> <b>{b.label}</b> <span class="small muted">{b.problem || 'ready'}</span>
          </div>
        ))}
        <div class="row" style={{ gap: '6px' }}>
          <span class={`dot ${status?.gateway ? 'on' : 'off'}`} /> <b>WebRTC</b> <span class="small muted">{status?.gateway ? 'ready (the streams page answers)' : 'the streams page is not running'}</span>
        </div>
      </div>
    </Modal>
  );
}
