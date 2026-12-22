// Phone remote for the mixer and the cue lists: clips and columns to launch, layer faders, the crossfader, tempo
// tap and the dashboard knobs; GO, the cue standing by, panic, stop and pause for show control — over the remote
// key the mixer and the Cues workspace show as a QR code (remote.rs).

import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import '../styles/remote.css';

const key = new URLSearchParams(location.search).get('k') ?? '';
const q = `k=${encodeURIComponent(key)}`;

interface Comp {
  id: string;
  name: string;
  bpm: number;
  beatsPerBar: number;
  layers: { id: string; name: string; opacity: number }[];
  columns: { id: string; name: string; clips: Record<string, { id: string; name: string }> }[];
  dashboard: { name: string; value: number; linked: boolean }[];
  xfade: number;
}

interface RemoteCue { id: string; number: string; name: string; type: string; depth: number; color: string }
interface RemoteList { id: string; name: string; cues: RemoteCue[] }
interface CueRun { cue: string; list: string; phase: string; paused: number | null; parent: number | null }
interface CueState { lists: Record<string, { playhead: string }>; active: CueRun[] }

function act(body: Record<string, unknown>) {
  fetch(`/api/remote/act?${q}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
}

function App() {
  const [comps, setComps] = useState<Comp[]>([]);
  const [cueLists, setCueLists] = useState<RemoteList[]>([]);
  const [cues, setCues] = useState<CueState>({ lists: {}, active: [] });
  const [view, setView] = useState<'mixer' | 'cues'>('mixer');
  const [params, setParams] = useState<Record<string, any>>({});
  const [ci, setCi] = useState(0);
  const [status, setStatus] = useState<'connecting' | 'live' | 'denied' | 'lost'>('connecting');
  const clock = useRef({ offset: 0 });
  useEffect(() => {
    let ws: WebSocket | null = null;
    let stop = false;
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/remote?${q}`);
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === 'cues') {
          setCues(m.cues ?? { lists: {}, active: [] });
          if (m.lists) setCueLists(m.lists);
        } else if (m.t === 'state') {
          setComps(m.state.compositions);
          setParams(m.state.params);
          setCueLists(m.state.cueLists ?? []);
          if (m.state.cues) setCues(m.state.cues);
          clock.current.offset = m.state.now - performance.now();
          setStatus('live');
        } else if (m.t === 'params') setParams((p) => {
          const n = m.reset ? {} : { ...p };
          for (const [k, v] of Object.entries(m.set ?? {})) {
            if (v === null) delete n[k];
            else n[k] = v;
          }
          return n;
        });
      };
      ws.onclose = () => {
        if (stop) return;
        // A refused key stays refused: stop trying; otherwise the computer went away for a while.
        fetch(`/api/remote/state?${q}`).then((r) => {
          if (r.status === 403) setStatus('denied');
          else {
            setStatus('lost');
            setTimeout(connect, 2000);
          }
        }).catch(() => {
          setStatus('lost');
          setTimeout(connect, 2000);
        });
      };
    };
    connect();
    return () => {
      stop = true;
      ws?.close();
    };
  }, []);
  const c = comps[Math.min(ci, comps.length - 1)];
  if (status === 'denied') return <div class="msg">This remote link is no longer valid. Scan the code in the mixer or the Cues workspace again.</div>;
  const hasCues = cueLists.some((l) => l.cues.length);
  if (!c && !hasCues) return <div class="msg">{status === 'lost' ? 'Connection lost — trying again…' : status === 'live' ? 'This exhibit has no mixer and no cues to control.' : 'Connecting…'}</div>;
  const switcher = c && hasCues ? (
    <nav class="views">
      <button class={view === 'mixer' ? 'on' : ''} onClick={() => setView('mixer')}>Mixer</button>
      <button class={view === 'cues' ? 'on' : ''} onClick={() => setView('cues')}>Cues</button>
    </nav>
  ) : null;
  if (!c || (hasCues && view === 'cues')) return <>{switcher}<Cues lists={cueLists} state={cues} status={status} /></>;
  const playing = (layer: string) => params[`${layer}.play`]?.clip ?? '';
  const tempo = params[`${c.id}.bpm`]?.bpm ?? c.bpm;
  const xf = Number(params[`${c.id}.xfade`] ?? c.xfade ?? 0.5);
  return (
    <div class="remote">
      {switcher}
      <header>
        {comps.length > 1 ? <select value={String(ci)} onChange={(e) => setCi(Number(e.currentTarget.value))}>{comps.map((x, i) => <option key={x.id} value={String(i)}>{x.name}</option>)}</select> : <b>{c.name}</b>}
        <span class={`dot ${status}`} />
        <span class="grow" />
        <button class="tap" onPointerDown={() => act({ comp: c.id, op: 'tap' })}>TAP</button>
        <span class="bpm">{Number(tempo).toFixed(1)}</span>
      </header>
      <section class="cols">
        {c.columns.map((col, k) => (
          <button key={col.id} class="col" onClick={() => act({ comp: c.id, op: 'column', column: k })}>{col.name || `Column ${k + 1}`}</button>
        ))}
      </section>
      {[...c.layers].reverse().map((l) => {
        const op = Number(params[`${l.id}.opacity`] ?? l.opacity ?? 1);
        return (
          <section key={l.id} class="layer">
            <div class="lhead">
              <span class="lname">{l.name}</span>
              <button class="ghost small" onClick={() => act({ comp: c.id, op: 'clear', layer: l.id })}>✕</button>
            </div>
            <input type="range" min={0} max={1} step={0.01} value={op} onInput={(e) => act({ set: { [`${l.id}.opacity`]: Number(e.currentTarget.value) } })} />
            <div class="clips">
              {c.columns.map((col) => {
                const clip = col.clips[l.id];
                return clip ? (
                  <button key={col.id} class={`clip${playing(l.id) === clip.id ? ' on' : ''}`} onPointerDown={() => act({ comp: c.id, op: 'launch', clip: clip.id })} onPointerUp={() => act({ comp: c.id, op: 'release', clip: clip.id, value: 0 })}>
                    {clip.name || '▶'}
                  </button>
                ) : <span key={col.id} class="clip empty" />;
              })}
            </div>
          </section>
        );
      })}
      <section class="xfade">
        <span>A</span>
        <input type="range" min={0} max={1} step={0.01} value={xf} onInput={(e) => act({ set: { [`${c.id}.xfade`]: Number(e.currentTarget.value) } })} />
        <span>B</span>
      </section>
      {c.dashboard.some((d) => d.linked) && (
        <section class="dash">
          {c.dashboard.map((d, k) => d.linked ? (
            <label key={k}>
              <span>{d.name || `Knob ${k + 1}`}</span>
              <input type="range" min={0} max={1} step={0.01} value={Number(params[`${c.id}.dash${k}`] ?? d.value ?? 0.5)} onInput={(e) => act({ set: { [`${c.id}.dash${k}`]: Number(e.currentTarget.value) } })} />
            </label>
          ) : null)}
        </section>
      )}
    </div>
  );
}

/** Show control: GO, the cue standing by, the list (tap a cue to stand it by), pause, panic and stop. */
function Cues(p: { lists: RemoteList[]; state: CueState; status: string }) {
  const [li, setLi] = useState(0);
  const list = p.lists[Math.min(li, p.lists.length - 1)];
  const head = list ? p.state.lists[list.id]?.playhead ?? '' : '';
  const standby = list?.cues.find((x) => x.id === head);
  const running = new Map<string, CueRun>();
  for (const a of p.state.active) if (!running.has(a.cue) || a.phase === 'action') running.set(a.cue, a);
  const cue = (cmd: string, extra: Record<string, unknown> = {}) => act({ op: 'cue', cmd, list: list?.id ?? '', ...extra });
  const [flash, setFlash] = useState(false);
  const lastPanic = useRef(0);
  useEffect(() => {
    if (!head) return;
    document.getElementById(`q-${head}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [head]);
  return (
    <div class="remote cues">
      <header>
        {p.lists.length > 1 ? <select value={String(li)} onChange={(e) => setLi(Number(e.currentTarget.value))}>{p.lists.map((x, i) => <option key={x.id} value={String(i)}>{x.name}</option>)}</select> : <b>{list?.name ?? 'Cues'}</b>}
        <span class={`dot ${p.status}`} />
        <span class="grow" />
        <span class="muted">{p.state.active.length ? `${p.state.active.filter((a) => a.parent === null).length} running` : ''}</span>
      </header>
      <section class="standby">
        <button class={`go${flash ? ' flash' : ''}`} disabled={!standby} onClick={() => {
          setFlash(true);
          setTimeout(() => setFlash(false), 160);
          cue('go');
        }}>GO</button>
        <div class="next">
          {standby ? <><span class="num">{standby.number}</span> <span class="name">{standby.name}</span></> : <span class="muted">End of the list</span>}
        </div>
      </section>
      <section class="qlist">
        {list?.cues.map((q) => {
          const a = running.get(q.id);
          return (
            <button id={`q-${q.id}`} key={q.id} class={`q${q.id === head ? ' head' : ''}${a ? ` live ${a.phase}${a.paused !== null ? ' paused' : ''}` : ''}`}
              style={{ paddingLeft: `${10 + q.depth * 14}px`, ...(q.color ? { borderLeftColor: q.color } : {}) }} onClick={() => cue('playhead', { cue: q.id })}>
              <span class="st">{a ? (a.paused !== null ? '‖' : a.phase === 'pre' ? '◔' : '▶') : q.id === head ? '➤' : ''}</span>
              <span class="num">{q.number}</span>
              <span class="name">{q.name}</span>
            </button>
          );
        })}
      </section>
      <section class="ctl">
        <button onClick={() => cue('pause')}>‖ Pause</button>
        <button onClick={() => cue('resume')}>▶ Resume</button>
        <button class="warn" onClick={() => {
          const now = performance.now();
          cue(now - lastPanic.current < 1000 ? 'stop' : 'panic');
          lastPanic.current = now;
        }}>Panic</button>
        <button class="stop" onClick={() => cue('stop')}>■ Stop all</button>
      </section>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
