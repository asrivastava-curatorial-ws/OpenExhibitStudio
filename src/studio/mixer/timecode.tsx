// The mixer's timecode: a display of the show's timecode in the top bar, and its settings — where
// it comes from (the internal generator, MIDI timecode or LTC on a sound input), the frame rate,
// and the internal generator's transport.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { TimecodeSettings } from '../../shared/model';
import { api } from '../../shared/api';
import { rateOf, tcLabel, timecodeAt, type TimecodeState } from '../../shared/timecode';
import { Field, Modal, Select, errorToast } from '../../ui/kit';
import { Learnable, useFrame } from '../../ui/livekit';
import { TimecodeInput } from '../../ui/timecode';
import { doc, update, live } from '../state';

const SOURCES: [TimecodeSettings['source'], string][] = [['', 'Off'], ['internal', 'Internal'], ['mtc', 'MIDI timecode (MTC)'], ['ltc', 'LTC (sound input)']];

function stateNow(): TimecodeState | null {
  const t = live.params.timecode;
  return t && typeof t === 'object' ? (t as TimecodeState) : null;
}

/** The top bar's timecode; `onOpen` shows its settings (the workspace draws the dialog). */
export function TimecodeBar(p: { onOpen: () => void }) {
  const settings = doc.value?.settings.timecode;
  const label = useRef<HTMLSpanElement>(null);
  const dot = useRef<HTMLSpanElement>(null);
  useFrame(() => {
    const t = stateNow();
    const r = rateOf(settings?.fps);
    if (label.current) label.current.textContent = t && !t.none ? tcLabel(timecodeAt(t, live.clock.now()), t.fps || r.fps, t.df) : '--:--:--:--';
    if (dot.current) dot.current.className = `tc-dot${t?.run ? ' run' : t && !t.none ? ' hold' : ''}`;
  });
  const src = settings?.source ?? '';
  const mapped = doc.value?.controls ?? [];
  const act = (op: string) => api('/api/timecode', { op }).catch(errorToast);
  return (
    <div class="tc-bar" title="Timecode: click for its settings">
      {src === 'internal' && (
        <Learnable target={{ kind: 'actions', label: 'Timecode play/pause', actions: [{ type: 'timecode', op: 'toggle' }] }} mapped={mapped}>
          <button class="icon ghost" title="Play or pause the internal timecode" onClick={() => act('toggle')}>⏯</button>
        </Learnable>
      )}
      <button class="ghost tc-show" onClick={p.onOpen}>
        <span ref={dot} class="tc-dot" />
        <span ref={label} class="mono">--:--:--:--</span>
        <span class="small muted">{src ? SOURCES.find(([k]) => k === src)?.[1].split(' ')[0] : 'TC off'}</span>
      </button>
    </div>
  );
}

export function TimecodeDialog(p: { onClose: () => void }) {
  const st: TimecodeSettings = doc.value?.settings.timecode ?? { source: '', fps: 25 };
  const set = (patch: Partial<TimecodeSettings>) => update((d) => void (d.settings.timecode = { ...(d.settings.timecode ?? { source: '', fps: 25 }), ...patch }));
  const [inputs, setInputs] = useState<string[]>([]);
  const [status, setStatus] = useState<{ source: string; running: boolean; label: string; signal: boolean } | null>(null);
  const [locate, setLocate] = useState(0);
  useEffect(() => {
    navigator.mediaDevices?.enumerateDevices?.().then((l) => setInputs(l.filter((d) => d.kind === 'audioinput' && d.label).map((d) => d.label))).catch(() => {});
    let alive = true;
    const poll = () => api('/api/timecode').then((s) => alive && setStatus(s)).catch(() => {});
    poll();
    const t = setInterval(poll, 500);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  const act = (op: string, at?: number) => api('/api/timecode', { op, at }).catch(errorToast);
  return (
    <Modal title="Timecode" onClose={p.onClose} actions={<button onClick={p.onClose}>Close</button>}>
      <p class="small muted">
        Clips set to <b>Locked to the timecode</b> play where the timecode is; those that <b>follow</b> it start when it reaches them and stop when it leaves them.
        Rules can also run at a timecode (trigger “The timecode reaches a time”).
      </p>
      <div class="grid2">
        <Field label="Comes from"><Select value={st.source} onChange={(source) => set({ source })} options={SOURCES} /></Field>
        <Field label="Frame rate" hint="MIDI timecode and LTC bring their own; this one is for the internal timecode and for showing times">
          <Select value={String(st.fps)} onChange={(v) => set({ fps: Number(v) as TimecodeSettings['fps'] })} options={[['24', '24'], ['25', '25'], ['29.97', '29.97 drop-frame'], ['30', '30']]} />
        </Field>
      </div>
      {st.source === 'ltc' && (
        <Field label="Sound input with the LTC signal" hint="On the computer that runs the exhibit (its Runner, else the Studio)">
          <Select value={st.ltcInput ?? ''} onChange={(ltcInput) => set({ ltcInput })} options={[['', 'Default input'], ...inputs.map((l) => [l, l] as [string, string]), ...(st.ltcInput && !inputs.includes(st.ltcInput) ? [[st.ltcInput, `${st.ltcInput} (not here)`] as [string, string]] : [])]} />
        </Field>
      )}
      {st.source === 'mtc' && <p class="small muted">Any MIDI input of the computer that runs the exhibit: send MIDI timecode (quarter frames) from a DAW, a lighting desk or a show controller.</p>}
      {st.source === 'internal' && (
        <div class="row wrap" style={{ gap: '6px', margin: '6px 0' }}>
          <button onClick={() => act('stop')} title="Stop and go back to the start">⏹ Stop</button>
          <button onClick={() => act('play')}>▶ Play</button>
          <button onClick={() => act('pause')}>⏸ Pause</button>
          <span class="small muted">Go to</span>
          <span style={{ width: '130px' }}><TimecodeInput value={locate} onChange={setLocate} /></span>
          <button onClick={() => act('locate', locate)}>Go</button>
        </div>
      )}
      {status && st.source && (
        <div class="row" style={{ gap: '8px', marginTop: '8px' }}>
          <span class={`pill ${status.running ? 'green' : ''}`}>{!status.signal ? 'no signal yet' : status.running ? 'running' : 'stopped'}</span>
          <span class="mono">{status.signal ? status.label : '--:--:--:--'}</span>
        </div>
      )}
    </Modal>
  );
}
