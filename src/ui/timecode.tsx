// A timecode field: shows HH:MM:SS:FF at the exhibit's frame rate and takes a typed timecode or
// a number of seconds.

import { useEffect, useState } from 'preact/hooks';
import { doc } from '../studio/state';
import { parseTc, settingsRate, tcLabel } from '../shared/timecode';

export function TimecodeInput(p: { value: number; onChange: (seconds: number) => void; title?: string }) {
  const r = settingsRate(doc.value);
  const shown = tcLabel(p.value ?? 0, r.fps, r.df);
  const [v, setV] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setV(shown);
    setBad(false);
  }, [shown]);
  const commit = () => {
    const s = parseTc(v, r.fps, r.df);
    if (s == null) {
      setBad(true);
      return;
    }
    setBad(false);
    if (Math.abs(s - (p.value ?? 0)) > 1e-6) p.onChange(Math.round(s * 1e6) / 1e6);
    else setV(shown);
  };
  return (
    <input type="text" class={`mono tc-input${bad ? ' bad' : ''}`} value={v} title={p.title ?? 'Hours:minutes:seconds:frames, or seconds'} spellcheck={false}
      onInput={(e) => setV(e.currentTarget.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setV(shown); }} />
  );
}
