// The multicam viewer: every angle of the multicam clip under the timeline's playhead, playing
// together. Clicking an angle (or pressing 1–9) cuts to it at the playhead, while playing or
// stopped; Alt switches the whole clip instead. The cut can take the picture and sound, or
// either one.

import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { sourceTime } from '../../shared/film';
import { multicamCut, multicamUnder } from './edits';
import { playhead, playing, rendererFor, setView, timeline } from './state';

/** What a multicam cut takes: picture and sound, the picture, or the sound. */
export const mcWhat = signal<'both' | 'video' | 'audio'>('both');
/** The source viewer shows the angles of the multicam clip under the playhead. */
export const mcMode = signal(false);

function grid(n: number): [number, number] {
  if (n <= 1) return [1, 1];
  if (n <= 2) return [2, 1];
  if (n <= 4) return [2, 2];
  if (n <= 6) return [3, 2];
  if (n <= 9) return [3, 3];
  return [4, Math.ceil(n / 4)];
}

function AngleTile(p: { i: number; name: string; asset: string; offset: number; on: boolean; heard: boolean }) {
  const hole = useRef<HTMLDivElement>(null);
  const key = `mc:${p.i}`;
  const ref = useRef(p);
  ref.current = p;
  useEffect(() => {
    const el = hole.current;
    if (!el) return;
    setView(key, el, () => {
      const tl = timeline();
      const r = rendererFor('mc');
      const under = tl ? multicamUnder(tl, playhead.value) : null;
      if (!tl || !r || !under) return null;
      // The angle's media time: the multicam's time at the playhead plus the angle's offset.
      const t = sourceTime(tl, under.clip, playhead.value) + ref.current.offset;
      const pl = playing.value;
      const dpr = window.devicePixelRatio || 1;
      return r.sourcePicture(ref.current.asset, Math.max(0, t), pl?.which === 'timeline', Math.max(16, Math.round(el.clientWidth * dpr)), Math.max(16, Math.round(el.clientHeight * dpr)));
    });
    return () => setView(key, null);
  }, [p.i]);
  return (
    <div class={`fm-mc-tile${p.on ? ' on' : ''}${p.heard ? ' heard' : ''}`}
      title={`Angle ${p.i + 1}: ${p.name}\nClick: cut to it at the playhead${p.i < 9 ? ` (${p.i + 1})` : ''} · Alt+click: switch the whole clip`}
      onPointerDown={(e) => {
        e.preventDefault();
        multicamCut(p.i, mcWhat.value, e.altKey);
      }}>
      <div class="fm-mc-pic" ref={hole} />
      <div class="fm-mc-name"><span class="mono">{p.i + 1}</span> {p.name}</div>
    </div>
  );
}

/** The grid of angles, in place of the source viewer's picture. */
export function MulticamViewer() {
  const tl = timeline();
  const f = playhead.value;
  const under = tl ? multicamUnder(tl, f) : null;
  if (!tl || !under) {
    return (
      <div class="fm-mc-empty">
        <p>Put a multicam clip on the timeline (make one from several clips in the media pool's menu) and move the playhead over it: every angle shows here.</p>
        <p class="muted">Click an angle, or press 1–9, to cut to it at the playhead — while playing, too. Alt switches the whole clip.</p>
      </div>
    );
  }
  const clips = tl.clips.filter((c) => c.src.kind === 'multicam' && c.start <= f && c.start + c.length > f);
  const picture = clips.find((c) => tl.tracks.find((t) => t.id === c.track)?.kind === 'video');
  const soundClip = clips.find((c) => tl.tracks.find((t) => t.id === c.track)?.kind === 'audio');
  const shown = picture?.src.kind === 'multicam' ? picture.src.angle : -1;
  const heard = soundClip?.src.kind === 'multicam' ? soundClip.src.audioAngle ?? soundClip.src.angle : -1;
  const [cols, rows] = grid(under.angles.length);
  return (
    <div class="fm-mc">
      <div class="fm-mc-grid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` }}>
        {under.angles.map((a, i) => <AngleTile key={`${under.id}:${i}`} i={i} name={a.name} asset={a.asset} offset={a.offset} on={i === shown} heard={i === heard} />)}
      </div>
    </div>
  );
}

/** The switches above the grid: what a cut takes. */
export function MulticamTools() {
  return (
    <div class="fm-seg" title="What a cut to another angle takes">
      {([['both', '▣ Picture + sound'], ['video', '▭ Picture'], ['audio', '♪ Sound']] as const).map(([k, n]) => (
        <button key={k} class={mcWhat.value === k ? 'on' : ''} onClick={() => (mcWhat.value = k)}>{n}</button>
      ))}
    </div>
  );
}
