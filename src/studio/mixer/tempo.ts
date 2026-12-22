// The core's tempo sources (MIDI clock, Ableton Link, MIDI clock out) for the mixer's displays.

import { useEffect, useState } from 'preact/hooks';
import { api } from '../../shared/api';

/** Polls the core's tempo sources while something shows them. */
export function useTempoStatus(on: boolean): any {
  const [st, setSt] = useState<any>(null);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    const poll = () => api('/api/tempo').then((x) => alive && setSt(x)).catch(() => {});
    poll();
    const t = setInterval(poll, 1000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [on]);
  return st;
}

