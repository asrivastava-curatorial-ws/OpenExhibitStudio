// The Sound page: the timeline's audio tracks large, the meters and loudness of the main output,
// and the mixer: a channel strip per track, per bus and for the main output (input, EQ, dynamics,
// effects, bus, pan, fader with meter, mute, solo, record). Record voice-overs onto armed tracks,
// write fader automation while playing, bounce the mix to a track, and measure or normalise
// loudness (BS.1770 / EBU R128).

import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AudioFx, AudioFxKind, Dynamics, EqBand, EqType, FilmBus, FilmTimeline, FilmTrack, Strip } from '../../shared/film';
import { addTrack, defaultStrip, exactFps, setKey, tcOf, timelineEnd, tracksOf, valueAt, type Loudness } from '../../shared/film';
import { newId } from '../../shared/model';
import { Check, Field, Modal, Num, Select, errorToast, promptBox, toast } from '../../ui/kit';
import { FX_KINDS, FX_KIND, fxParams, measureMix, mixdown } from '../../engine/film/audio';
import { RATE, encodeWav } from '../../engine/film/dsp';
import { importFiles } from '../media-import';
import { audio, changeTl, film, frameHooks, playhead, playing, sound, startPlay, stopPlay, timeline } from './state';
import { Timeline } from './timeline';
import { addToPool } from './pool';

const meters = new Map<string, (peak: [number, number], rms: [number, number]) => void>();
const writeAuto = signal(false);
const loudLive = signal({ momentary: -Infinity, shortTerm: -Infinity, integrated: -Infinity, truePeak: -Infinity });
const analysis = signal<Loudness | null>(null);
const recording = signal<null | { stop: () => Promise<void>; level: () => number }>(null);

const db = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '−∞');

export function SoundPage() {
  const tl = timeline();
  useEffect(() => {
    let n = 0;
    const hook = () => {
      if (!audio || n++ % 2) return;
      const lv = audio.levels();
      for (const [id, m] of Object.entries(lv)) meters.get(id)?.(m.peak, m.rms);
      if (n % 10 === 0) loudLive.value = audio.loudness();
    };
    frameHooks.add(hook);
    return () => void frameHooks.delete(hook);
  }, []);
  // Strip settings reach the live mixer at once.
  if (!tl) return <div class="empty">No timeline</div>;
  return (
    <div class="fm-sound-page">
      <div class="fm-sound-top">
        <div class="fm-sound-tl">
          <SoundBar tl={tl} />
          <Timeline kinds={['audio', 'video']} />
        </div>
        <LoudnessPanel tl={tl} />
      </div>
      <Mixer tl={tl} />
    </div>
  );
}

// ---------------------------------------------------------------- transport bar: record, bounce, automation

function SoundBar(p: { tl: FilmTimeline }) {
  const tl = p.tl;
  const armed = tracksOf(tl, 'audio').filter((t) => t.strip?.arm);
  const rec = recording.value;
  const record = async () => {
    if (rec) {
      await rec.stop();
      return;
    }
    if (!armed.length) return toast('Arm a track first (R on its header)', 'warn');
    const f = film();
    if (!audio || !f) return;
    try {
      const r = await audio.record(armed[0].strip?.input || undefined);
      const startFrame = playhead.value;
      startPlay('timeline', 1);
      recording.value = {
        level: r.level,
        stop: async () => {
          const from = audio!.playingFrom();
          stopPlay();
          const ch = await r.stop();
          recording.value = null;
          // Line the recording up with what was heard: drop what came before playback began, and the output's delay.
          const lat = (audio!.ctx.outputLatency || 0) + (audio!.ctx.baseLatency || 0);
          const skip = Math.max(0, Math.round(((from?.c0 ?? r.startedAt) - r.startedAt + lat) * RATE));
          const body = ch.map((c) => c.subarray(skip));
          if (body[0].length < RATE * 0.1) return toast('The recording was too short', 'warn');
          const name = `Recording ${new Date().toLocaleTimeString().replace(/[^0-9]/g, '')}.wav`;
          const added = await importFiles([new File([encodeWav(body, RATE, 24)], name, { type: 'audio/wav' })]);
          const a = added[0];
          if (!a) return;
          addToPool([a.id]);
          const len = Math.max(1, Math.round((body[0].length / RATE) * exactFps(tl.fps)));
          import('../../shared/film').then((m) => changeTl((t) => {
            for (const tr of armed) m.overwrite(t, [{ id: newId('C'), track: tr.id, start: startFrame, length: len, in: 0, src: { kind: 'media', asset: a.id }, name: name.replace(/\.wav$/, ''), audio: m.defaultAudio() }]);
          }, 'record'));
          toast(`Recorded ${(body[0].length / RATE).toFixed(1)} s onto ${armed.map((x) => x.name).join(', ')}`, 'ok');
        },
      };
    } catch (e) {
      errorToast(e);
    }
  };
  const bounce = async () => {
    const f = film();
    if (!f || !sound) return;
    const from = tl.in ?? 0, to = tl.out ?? timelineEnd(tl);
    if (to <= from) return toast('Nothing to bounce', 'warn');
    toast('Mixing…', 'info', 2000);
    try {
      const ch = await mixdown(f, tl, from, to, sound);
      const name = `${tl.name} mix.wav`;
      const added = await importFiles([new File([encodeWav(ch, RATE, 24)], name, { type: 'audio/wav' })]);
      const a = added[0];
      if (!a) return;
      addToPool([a.id]);
      changeTl((t) => {
        const tr = addTrack(t, 'audio', 'Mix');
        t.clips.push({ id: newId('C'), track: tr.id, start: from, length: to - from, in: 0, src: { kind: 'media', asset: a.id }, name: 'Mix', audio: { gain: 0, pan: 0 } });
      }, 'bounce');
      toast('The mix is on a new track (mute the others to hear it alone)', 'ok');
    } catch (e) {
      errorToast(e);
    }
  };
  return (
    <div class="fm-toolbar">
      <button class={`small${rec ? ' rec on' : ''}`} title={armed.length ? `Record onto ${armed.map((t) => t.name).join(', ')} from the playhead` : 'Arm a track to record (R)'} onClick={record}>{rec ? '■ Stop recording' : '● Record'}</button>
      {rec && <RecLevel level={rec.level} />}
      <button class={`small${writeAuto.value ? ' on' : ''}`} title="While playing, fader and pan moves write automation" onClick={() => (writeAuto.value = !writeAuto.value)}>✎ Write automation</button>
      <button class="small" title="Mix the marked part (or everything) to a new track" onClick={bounce}>⤓ Bounce mix to a track</button>
      <button class="small" title="A bus: tracks sent to it are mixed together, with its own strip" onClick={() => changeTl((t) => void t.buses.push({ id: newId('BUS'), name: `Bus ${t.buses.length + 1}`, strip: defaultStrip() }), 'bus')}>＋ Bus</button>
      <button class="small" onClick={() => changeTl((t) => void addTrack(t, 'audio'), 'track')}>＋ Audio track</button>
      <span class="grow" />
      <span class="mono small muted">{tcOf(tl, playhead.value)}</span>
    </div>
  );
}

function RecLevel(p: { level: () => number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setInterval(() => { if (ref.current) ref.current.style.width = `${Math.min(100, p.level() * 100)}%`; }, 80);
    return () => clearInterval(t);
  }, []);
  return <div class="fm-reclevel"><div ref={ref} /></div>;
}

// ---------------------------------------------------------------- loudness

const TARGETS: [string, string][] = [['-23', 'EBU R128 broadcast (−23 LUFS)'], ['-24', 'ATSC A/85 (−24 LKFS)'], ['-16', 'Podcasts and web (−16)'], ['-14', 'Streaming music (−14)'], ['-18', 'Museum galleries (−18)'], ['-27', 'Cinema dialogue (−27)']];

function LoudnessPanel(p: { tl: FilmTimeline }) {
  const tl = p.tl;
  const l = loudLive.value;
  const a = analysis.value;
  const [busy, setBusy] = useState(false);
  const target = tl.loudness ?? -23;
  const analyse = async () => {
    const f = film();
    if (!f || !sound) return;
    setBusy(true);
    try {
      analysis.value = await measureMix(f, tl, tl.in ?? 0, tl.out ?? timelineEnd(tl), sound);
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };
  const normalise = async () => {
    if (!analysis.value) await analyse();
    const m = analysis.value;
    if (!m || !Number.isFinite(m.integrated)) return;
    const delta = target - m.integrated;
    const peak = m.truePeak + delta;
    changeTl((t) => void (t.master.gain = Math.round((t.master.gain + delta) * 10) / 10), 'normalise');
    toast(`Main output ${delta >= 0 ? '+' : ''}${delta.toFixed(1)} dB${peak > -1 ? ` — the true peak would reach ${peak.toFixed(1)} dBTP: turn on the main limiter` : ''}`, peak > -1 ? 'warn' : 'ok', 6000);
    analysis.value = null;
  };
  const bar = (v: number) => `${Math.max(0, Math.min(100, ((v + 60) / 60) * 100))}%`;
  return (
    <div class="fm-loud">
      <h4>Loudness</h4>
      <Field label="Target"><Select value={String(target)} onChange={(v) => changeTl((t) => void (t.loudness = Number(v)), 'target')} options={TARGETS} /></Field>
      <div class="fm-loud-meters">
        {([['M', l.momentary, 'Momentary (400 ms)'], ['S', l.shortTerm, 'Short-term (3 s)'], ['I', l.integrated, 'Integrated (since play began)']] as const).map(([k, v, t]) => (
          <div key={k} class="fm-loud-row" title={t}>
            <span>{k}</span>
            <div class="fm-loud-bar"><div style={{ width: bar(v), background: v > target + 1 ? 'var(--red)' : v > target - 1 ? 'var(--green)' : 'var(--accent)' }} /><i style={{ left: bar(target) }} /></div>
            <span class="mono">{db(v)}</span>
          </div>
        ))}
        <div class="fm-loud-row" title="True peak since play began"><span>TP</span><div class="fm-loud-bar"><div style={{ width: bar(l.truePeak), background: l.truePeak > -1 ? 'var(--red)' : 'var(--green)' }} /></div><span class="mono">{db(l.truePeak)}</span></div>
      </div>
      <div class="row wrap">
        <button class="small" disabled={busy} onClick={analyse} title="Mix the marked part (or all) and measure it">{busy ? 'Measuring…' : 'Measure the mix'}</button>
        <button class="small" disabled={busy} onClick={normalise}>Normalise to the target</button>
        <button class="small ghost" onClick={() => audio?.resetLoudness()}>Reset meters</button>
      </div>
      {a && (
        <table class="fm-meta"><tbody>
          <tr><th>Integrated</th><td>{db(a.integrated)} LUFS ({a.integrated - target >= 0 ? '+' : ''}{(a.integrated - target).toFixed(1)} LU)</td></tr>
          <tr><th>Range</th><td>{a.range.toFixed(1)} LU</td></tr>
          <tr><th>Highest short-term</th><td>{db(a.shortTermMax)} LUFS</td></tr>
          <tr><th>Highest momentary</th><td>{db(a.momentaryMax)} LUFS</td></tr>
          <tr><th>True peak</th><td style={{ color: a.truePeak > -1 ? 'var(--red)' : undefined }}>{db(a.truePeak)} dBTP</td></tr>
        </tbody></table>
      )}
      <MeterBar id="master" label="Main" tall />
    </div>
  );
}

// ---------------------------------------------------------------- the mixer

function setStrip(tl: FilmTimeline, id: string, fn: (s: Strip) => void, key: string) {
  changeTl((t) => {
    if (id === 'master') return fn(t.master);
    const tr = t.tracks.find((x) => x.id === id);
    if (tr) return fn((tr.strip ??= defaultStrip()));
    const b = t.buses.find((x) => x.id === id);
    if (b) fn(b.strip);
  }, `strip-${key}-${id}`);
  void tl;
}

function Mixer(p: { tl: FilmTimeline }) {
  const tl = p.tl;
  const [open, setOpen] = useState<null | { id: string; what: 'eq' | 'dyn' | 'fx' }>(null);
  const tracks = tracksOf(tl, 'audio');
  const stripOf = (id: string): Strip | undefined => (id === 'master' ? tl.master : tl.tracks.find((x) => x.id === id)?.strip ?? tl.buses.find((b) => b.id === id)?.strip);
  return (
    <div class="fm-mixer">
      {tracks.map((t) => <ChannelStrip key={t.id} tl={tl} id={t.id} name={t.name} strip={t.strip ?? defaultStrip()} track={t} onOpen={(what) => setOpen({ id: t.id, what })} />)}
      {tl.buses.map((b) => <ChannelStrip key={b.id} tl={tl} id={b.id} name={b.name} strip={b.strip} bus={b} onOpen={(what) => setOpen({ id: b.id, what })} />)}
      <ChannelStrip tl={tl} id="master" name="Main" strip={tl.master} master onOpen={(what) => setOpen({ id: 'master', what })} />
      {open && stripOf(open.id) && (
        <Modal title={`${open.id === 'master' ? 'Main' : tl.tracks.find((x) => x.id === open.id)?.name ?? tl.buses.find((x) => x.id === open.id)?.name}: ${open.what === 'eq' ? 'EQ' : open.what === 'dyn' ? 'Dynamics' : 'Effects'}`} onClose={() => setOpen(null)} wide>
          {open.what === 'eq' && <EqEditor tl={tl} id={open.id} strip={stripOf(open.id)!} />}
          {open.what === 'dyn' && <DynEditor tl={tl} id={open.id} strip={stripOf(open.id)!} />}
          {open.what === 'fx' && <FxEditor tl={tl} id={open.id} strip={stripOf(open.id)!} />}
        </Modal>
      )}
    </div>
  );
}

function ChannelStrip(p: { tl: FilmTimeline; id: string; name: string; strip: Strip; track?: FilmTrack; bus?: FilmBus; master?: boolean; onOpen: (what: 'eq' | 'dyn' | 'fx') => void }) {
  const s = p.strip;
  const tl = p.tl;
  const auto = p.track?.auto?.gain?.length;
  const fps = exactFps(tl.fps);
  // With automation, the fader shows the value at the playhead.
  const shownGain = auto ? valueAt(p.track!.auto!.gain, playhead.value, s.gain) : s.gain;
  const setGain = (v: number) => {
    if (p.track && (writeAuto.value && playing.value || auto)) {
      changeTl((t) => {
        const tr = t.tracks.find((x) => x.id === p.track!.id);
        if (!tr) return;
        tr.auto ??= {};
        setKey(tr.auto, 'gain', playhead.value, v);
      }, `auto-${p.id}`);
    } else setStrip(tl, p.id, (x) => void (x.gain = v), 'gain');
  };
  const setPan = (v: number) => {
    if (p.track && writeAuto.value && playing.value) changeTl((t) => { const tr = t.tracks.find((x) => x.id === p.track!.id); if (tr) setKey((tr.auto ??= {}), 'pan', playhead.value, v); }, `autopan-${p.id}`);
    else setStrip(tl, p.id, (x) => void (x.pan = v), 'pan');
  };
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  void fps;
  return (
    <div class={`fm-strip-ch${p.master ? ' master' : ''}${p.bus ? ' bus' : ''}`}>
      <div class="fm-ch-name" title={p.name} onDblClick={async () => {
        if (p.master) return;
        const n = await promptBox('Name', p.name);
        if (n) changeTl((t) => { const tr = t.tracks.find((x) => x.id === p.id); if (tr) tr.name = n; const b = t.buses.find((x) => x.id === p.id); if (b) b.name = n; }, 'name');
      }}>{p.name}</div>
      {p.track && (
        <select class="fm-ch-input" value={s.input ?? ''} title="Recording input" onFocus={async () => setDevices((await navigator.mediaDevices?.enumerateDevices?.() ?? []).filter((d) => d.kind === 'audioinput'))}
          onChange={(e) => setStrip(tl, p.id, (x) => void (x.input = e.currentTarget.value || undefined), 'input')}>
          <option value="">Default microphone</option>
          {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || 'Input'}</option>)}
        </select>
      )}
      <button class={`fm-ch-slot${s.eq?.on ? ' on' : ''}`} onClick={() => p.onOpen('eq')} title="EQ"><EqMini strip={s} /></button>
      <button class={`fm-ch-slot${s.dyn?.comp?.on || s.dyn?.gate?.on || s.dyn?.limiter?.on ? ' on' : ''}`} onClick={() => p.onOpen('dyn')}>Dyn {[s.dyn?.gate?.on && 'G', s.dyn?.comp?.on && 'C', s.dyn?.limiter?.on && 'L'].filter(Boolean).join('')}</button>
      <button class={`fm-ch-slot${s.fx?.some((f) => f.on) ? ' on' : ''}`} onClick={() => p.onOpen('fx')}>{s.fx?.length ? s.fx.map((f) => FX_KIND[f.kind]?.name.slice(0, 3)).join(' ') : 'FX'}</button>
      {!p.master && !p.bus && (
        <select class="fm-ch-input" value={s.bus ?? ''} title="Send to" onChange={(e) => setStrip(tl, p.id, (x) => void (x.bus = e.currentTarget.value || undefined), 'bus')}>
          <option value="">→ Main</option>
          {tl.buses.map((b) => <option key={b.id} value={b.id}>→ {b.name}</option>)}
        </select>
      )}
      <div class="fm-ch-pan" title="Pan (double-click: centre)">
        <input type="range" min={-1} max={1} step={0.01} value={s.pan} onInput={(e) => setPan(Number(e.currentTarget.value))} onDblClick={() => setPan(0)} />
      </div>
      <div class="fm-ch-fader">
        <input type="range" class="vertical" min={-60} max={12} step={0.1} value={shownGain} onInput={(e) => setGain(Number(e.currentTarget.value))} onDblClick={() => setGain(0)} title={`${shownGain.toFixed(1)} dB${auto ? ' (automated)' : ''}`} />
        <MeterBar id={p.id} />
      </div>
      <div class="fm-ch-db mono">{shownGain.toFixed(1)}{auto ? ' A' : ''}</div>
      <div class="fm-ch-buttons">
        {p.track && <button class={`fm-tb${s.arm ? ' rec' : ''}`} title="Ready to record" onClick={() => setStrip(tl, p.id, (x) => void (x.arm = !x.arm), 'arm')}>R</button>}
        {!p.master && <button class={`fm-tb${s.solo ? ' solo' : ''}`} title="Solo" onClick={() => setStrip(tl, p.id, (x) => void (x.solo = !x.solo), 'solo')}>S</button>}
        <button class={`fm-tb${s.mute ? ' mute' : ''}`} title="Mute" onClick={() => setStrip(tl, p.id, (x) => void (x.mute = !x.mute), 'mute')}>M</button>
      </div>
      {auto ? <button class="ghost tiny" title="Clear this track's automation" onClick={() => changeTl((t) => { const tr = t.tracks.find((x) => x.id === p.id); if (tr) tr.auto = undefined; }, 'auto-clear')}>⌫ auto</button> : null}
      {p.bus && <button class="ghost tiny" title="Delete bus" onClick={() => changeTl((t) => { t.buses = t.buses.filter((b) => b.id !== p.id); for (const tr of t.tracks) if (tr.strip?.bus === p.id) tr.strip.bus = undefined; }, 'bus-del')}>✕</button>}
    </div>
  );
}

function MeterBar(p: { id: string; tall?: boolean; label?: string }) {
  const l = useRef<HTMLDivElement>(null), r = useRef<HTMLDivElement>(null), pk = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let hold = -Infinity, held = 0;
    meters.set(p.id, (peak, rms) => {
      const h = (v: number) => `${Math.max(0, Math.min(100, ((v + 60) / 66) * 100))}%`;
      if (l.current) l.current.style.height = h(Math.max(peak[0], rms[0] + 3));
      if (r.current) r.current.style.height = h(Math.max(peak[1], rms[1] + 3));
      const m = Math.max(peak[0], peak[1]);
      if (m > hold || ++held > 60) { hold = m; held = 0; }
      if (pk.current) {
        pk.current.textContent = Number.isFinite(hold) ? hold.toFixed(1) : '';
        pk.current.style.color = hold > -0.1 ? 'var(--red)' : '';
      }
    });
    return () => void meters.delete(p.id);
  }, [p.id]);
  return (
    <div class={`fm-meter${p.tall ? ' tall' : ''}`}>
      {p.label && <span class="small">{p.label}</span>}
      <div class="fm-meter-bars"><div class="fm-meter-ch"><div ref={l} /></div><div class="fm-meter-ch"><div ref={r} /></div></div>
      <span class="mono tiny" ref={pk} />
    </div>
  );
}

// ---------------------------------------------------------------- EQ

const EQ_TYPES: [EqType, string][] = [['lowcut', 'Low cut'], ['lowshelf', 'Low shelf'], ['bell', 'Bell'], ['notch', 'Notch'], ['highshelf', 'High shelf'], ['highcut', 'High cut']];

function defaultBands(): EqBand[] {
  return [
    { type: 'lowcut', f: 80, gain: 0, q: 0.71, on: false },
    { type: 'lowshelf', f: 120, gain: 0, q: 0.71, on: true },
    { type: 'bell', f: 400, gain: 0, q: 1, on: true },
    { type: 'bell', f: 1500, gain: 0, q: 1, on: true },
    { type: 'highshelf', f: 6000, gain: 0, q: 0.71, on: true },
    { type: 'highcut', f: 16000, gain: 0, q: 0.71, on: false },
  ];
}

/** Response of a band at a frequency (dB), from the standard biquad formulas. */
function bandDb(b: EqBand, f: number, rate = RATE): number {
  if (!b.on) return 0;
  const w0 = (2 * Math.PI * Math.min(b.f, rate * 0.49)) / rate, cos = Math.cos(w0), sin = Math.sin(w0);
  const A = Math.pow(10, b.gain / 40), q = Math.max(0.05, b.q);
  const alpha = sin / (2 * q);
  let b0, b1, b2, a0, a1, a2;
  switch (b.type) {
    case 'lowcut': b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
    case 'highcut': b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
    case 'notch': b0 = 1; b1 = -2 * cos; b2 = 1; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
    case 'bell': b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A; break;
    default: {
      // Shelves with slope 1.
      const sq = 2 * Math.sqrt(A) * (sin / 2) * Math.SQRT2;
      if (b.type === 'lowshelf') { b0 = A * ((A + 1) - (A - 1) * cos + sq); b1 = 2 * A * ((A - 1) - (A + 1) * cos); b2 = A * ((A + 1) - (A - 1) * cos - sq); a0 = (A + 1) + (A - 1) * cos + sq; a1 = -2 * ((A - 1) + (A + 1) * cos); a2 = (A + 1) + (A - 1) * cos - sq; }
      else { b0 = A * ((A + 1) + (A - 1) * cos + sq); b1 = -2 * A * ((A - 1) + (A + 1) * cos); b2 = A * ((A + 1) + (A - 1) * cos - sq); a0 = (A + 1) - (A - 1) * cos + sq; a1 = 2 * ((A - 1) - (A + 1) * cos); a2 = (A + 1) - (A - 1) * cos - sq; }
    }
  }
  const w = (2 * Math.PI * f) / rate;
  const re = (c0: number, c1: number, c2: number) => [c0 + c1 * Math.cos(-w) + c2 * Math.cos(-2 * w), c1 * Math.sin(-w) + c2 * Math.sin(-2 * w)];
  const [nr, ni] = re(b0, b1, b2), [dr, di] = re(a0, a1, a2);
  return 10 * Math.log10((nr * nr + ni * ni) / Math.max(1e-12, dr * dr + di * di));
}

const fx = (f: number, W: number) => (Math.log10(f / 20) / Math.log10(1000)) * W;
const xf = (x: number, W: number) => 20 * Math.pow(1000, x / W);

function curvePath(bands: EqBand[], W: number, H: number, range = 18): string {
  const pts: string[] = [];
  for (let x = 0; x <= W; x += 2) {
    const f = xf(x, W);
    const d = bands.reduce((a, b) => a + bandDb(b, f), 0);
    pts.push(`${x},${H / 2 - (d / range) * (H / 2)}`);
  }
  return 'M' + pts.join(' L');
}

function EqMini(p: { strip: Strip }) {
  const bands = p.strip.eq?.on ? p.strip.eq.bands : [];
  return <svg class="fm-eq-mini" viewBox="0 0 60 24" width={60} height={24}><path d={curvePath(bands, 60, 24)} /></svg>;
}

function EqEditor(p: { tl: FilmTimeline; id: string; strip: Strip }) {
  const eq = p.strip.eq ?? { on: false, bands: defaultBands() };
  const set = (fn: (e: NonNullable<Strip['eq']>) => void, key = 'eq') => setStrip(p.tl, p.id, (s) => fn((s.eq ??= { on: true, bands: defaultBands() })), key);
  const W = 560, H = 220;
  const ref = useRef<SVGSVGElement>(null);
  const drag = (e: PointerEvent, i: number) => {
    e.preventDefault();
    const r = ref.current!.getBoundingClientRect();
    const mv = (ev: PointerEvent) => {
      const x = ((ev.clientX - r.left) / r.width) * W, y = ((ev.clientY - r.top) / r.height) * H;
      set((q) => {
        const b = q.bands[i];
        b.f = Math.round(Math.max(20, Math.min(20000, xf(x, W))));
        if (b.type !== 'lowcut' && b.type !== 'highcut' && b.type !== 'notch') b.gain = Math.round(Math.max(-18, Math.min(18, ((H / 2 - y) / (H / 2)) * 18)) * 10) / 10;
        b.on = true;
        q.on = true;
      }, `eq-drag-${i}`);
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  return (
    <div class="fm-eq">
      <Check value={eq.on} onChange={(v) => set((q) => void (q.on = v))} label="EQ on" />
      <svg ref={ref} class="fm-eq-graph" viewBox={`0 0 ${W} ${H}`} width={W} height={H}>
        {[50, 100, 200, 500, 1000, 2000, 5000, 10000].map((f) => <g key={f}><line x1={fx(f, W)} y1={0} x2={fx(f, W)} y2={H} /><text x={fx(f, W) + 3} y={H - 4}>{f >= 1000 ? `${f / 1000}k` : f}</text></g>)}
        {[-12, -6, 0, 6, 12].map((d) => <line key={d} class={d === 0 ? 'zero' : ''} x1={0} x2={W} y1={H / 2 - (d / 18) * (H / 2)} y2={H / 2 - (d / 18) * (H / 2)} />)}
        <path class="fm-eq-curve" d={curvePath(eq.on ? eq.bands : [], W, H)} />
        {eq.bands.map((b, i) => <circle key={i} class={`fm-eq-pt${b.on ? '' : ' off'}`} cx={fx(b.f, W)} cy={H / 2 - ((b.type === 'lowcut' || b.type === 'highcut' || b.type === 'notch' ? 0 : b.gain) / 18) * (H / 2)} r={7} onPointerDown={(e) => drag(e, i)}><title>{i + 1}</title></circle>)}
      </svg>
      <table class="fm-eq-bands"><thead><tr><th>Band</th><th>On</th><th>Kind</th><th>Hz</th><th>dB</th><th>Q</th></tr></thead><tbody>
        {eq.bands.map((b, i) => (
          <tr key={i}>
            <td>{i + 1}</td>
            <td><input type="checkbox" checked={b.on} onChange={(e) => set((q) => void (q.bands[i].on = e.currentTarget.checked))} /></td>
            <td><Select value={b.type} onChange={(v) => set((q) => void (q.bands[i].type = v))} options={EQ_TYPES} /></td>
            <td><Num value={b.f} min={20} max={20000} step={1} onChange={(v) => set((q) => void (q.bands[i].f = v))} /></td>
            <td><Num value={b.gain} min={-24} max={24} step={0.1} onChange={(v) => set((q) => void (q.bands[i].gain = v))} /></td>
            <td><Num value={b.q} min={0.1} max={20} step={0.05} onChange={(v) => set((q) => void (q.bands[i].q = v))} /></td>
          </tr>
        ))}
      </tbody></table>
      <button class="small" onClick={() => set((q) => void (q.bands = defaultBands()))}>↺ Flat</button>
    </div>
  );
}

// ---------------------------------------------------------------- dynamics and effects

function DynEditor(p: { tl: FilmTimeline; id: string; strip: Strip }) {
  const d: Dynamics = p.strip.dyn ?? {};
  const set = (fn: (x: Dynamics) => void) => setStrip(p.tl, p.id, (s) => fn((s.dyn ??= {})), 'dyn');
  const gate = d.gate ?? { on: false, threshold: -50, range: -40, attack: 1, hold: 50, release: 150 };
  const comp = d.comp ?? { on: false, threshold: -20, ratio: 3, attack: 10, release: 120, knee: 6, makeup: 0 };
  const lim = d.limiter ?? { on: false, threshold: -1, release: 50 };
  return (
    <div class="fm-dyn">
      <div class="fm-dyn-block">
        <Check value={gate.on} onChange={(v) => set((x) => void (x.gate = { ...gate, on: v }))} label="Gate / expander" />
        <div class="grid3">
          <Field label="Threshold dB"><Num value={gate.threshold} min={-90} max={0} step={0.5} onChange={(v) => set((x) => void (x.gate = { ...gate, threshold: v }))} /></Field>
          <Field label="Range dB"><Num value={gate.range} min={-90} max={0} step={1} onChange={(v) => set((x) => void (x.gate = { ...gate, range: v }))} /></Field>
          <Field label="Attack ms"><Num value={gate.attack} min={0.1} max={100} step={0.1} onChange={(v) => set((x) => void (x.gate = { ...gate, attack: v }))} /></Field>
          <Field label="Hold ms"><Num value={gate.hold} min={0} max={1000} step={1} onChange={(v) => set((x) => void (x.gate = { ...gate, hold: v }))} /></Field>
          <Field label="Release ms"><Num value={gate.release} min={5} max={2000} step={1} onChange={(v) => set((x) => void (x.gate = { ...gate, release: v }))} /></Field>
        </div>
      </div>
      <div class="fm-dyn-block">
        <Check value={comp.on} onChange={(v) => set((x) => void (x.comp = { ...comp, on: v }))} label="Compressor" />
        <div class="grid3">
          <Field label="Threshold dB"><Num value={comp.threshold} min={-60} max={0} step={0.5} onChange={(v) => set((x) => void (x.comp = { ...comp, threshold: v }))} /></Field>
          <Field label="Ratio"><Num value={comp.ratio} min={1} max={20} step={0.1} onChange={(v) => set((x) => void (x.comp = { ...comp, ratio: v }))} /></Field>
          <Field label="Knee dB"><Num value={comp.knee} min={0} max={40} step={0.5} onChange={(v) => set((x) => void (x.comp = { ...comp, knee: v }))} /></Field>
          <Field label="Attack ms"><Num value={comp.attack} min={0} max={1000} step={0.5} onChange={(v) => set((x) => void (x.comp = { ...comp, attack: v }))} /></Field>
          <Field label="Release ms"><Num value={comp.release} min={1} max={1000} step={1} onChange={(v) => set((x) => void (x.comp = { ...comp, release: v }))} /></Field>
          <Field label="Make-up dB"><Num value={comp.makeup} min={-12} max={36} step={0.5} onChange={(v) => set((x) => void (x.comp = { ...comp, makeup: v }))} /></Field>
        </div>
        <svg class="fm-dyn-graph" viewBox="0 0 120 120" width={120} height={120}>
          <line x1={0} y1={120} x2={120} y2={0} class="diag" />
          <path d={'M' + Array.from({ length: 61 }, (_, i) => {
            const inp = -60 + i;
            const over = inp - comp.threshold;
            const k = comp.knee / 2;
            const out = over <= -k ? inp : over >= k ? comp.threshold + over / comp.ratio : inp + ((1 / comp.ratio - 1) * (over + k) ** 2) / (4 * Math.max(k, 1e-3));
            return `${i * 2},${120 - (out + comp.makeup + 60) * 2}`;
          }).join(' L')} />
        </svg>
      </div>
      <div class="fm-dyn-block">
        <Check value={lim.on} onChange={(v) => set((x) => void (x.limiter = { ...lim, on: v }))} label="Limiter" />
        <div class="grid3">
          <Field label="Ceiling dB"><Num value={lim.threshold} min={-30} max={0} step={0.1} onChange={(v) => set((x) => void (x.limiter = { ...lim, threshold: v }))} /></Field>
          <Field label="Release ms"><Num value={lim.release} min={10} max={1000} step={1} onChange={(v) => set((x) => void (x.limiter = { ...lim, release: v }))} /></Field>
        </div>
      </div>
    </div>
  );
}

function FxEditor(p: { tl: FilmTimeline; id: string; strip: Strip }) {
  const list = p.strip.fx ?? [];
  const set = (fn: (x: AudioFx[]) => void) => setStrip(p.tl, p.id, (s) => fn((s.fx ??= [])), 'fx');
  return (
    <div class="fm-afx">
      <div class="row wrap">{FX_KINDS.map((k) => <button key={k.kind} class="small" onClick={() => set((x) => void x.push({ id: newId('AFX'), kind: k.kind as AudioFxKind, on: true, params: {} }))}>＋ {k.name}</button>)}</div>
      {!list.length && <p class="small muted">Effects run in order, after EQ and dynamics.</p>}
      {list.map((f, i) => {
        const def = FX_KIND[f.kind];
        const vals = fxParams(f);
        return (
          <div key={f.id} class="fm-dyn-block">
            <div class="row">
              <Check value={f.on} onChange={(v) => set((x) => void (x[i].on = v))} label={def?.name ?? f.kind} />
              <span class="grow" />
              <button class="ghost tiny" disabled={i === 0} onClick={() => set((x) => { [x[i - 1], x[i]] = [x[i], x[i - 1]]; })}>↑</button>
              <button class="ghost tiny" onClick={() => set((x) => void x.splice(i, 1))}>✕</button>
            </div>
            <div class="grid3">
              {def?.params.map((pd) => <Field key={pd.key} label={`${pd.name}${pd.unit ? ` (${pd.unit})` : ''}`}><Num value={vals[pd.key]} min={pd.min} max={pd.max} step={pd.step} onChange={(v) => set((x) => void (x[i].params[pd.key] = v))} /></Field>)}
            </div>
          </div>
        );
      })}
      <p class="small muted">The gate, de-esser and pitch run where the system supports sound worklets; elsewhere they pass the sound unchanged.</p>
    </div>
  );
}
