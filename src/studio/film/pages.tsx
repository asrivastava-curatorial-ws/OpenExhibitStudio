// The Media, Cut and Edit pages.
//   Media: this computer's folders, a viewer, the file's details, and the media pool with bins.
//   Cut:   a compact pool, one viewer (source clip or timeline), quick edits, and two timelines:
//          the whole film above, the part around the playhead below.
//   Edit:  pool and effects library, source and timeline viewers, the inspector, the timeline.

import { useState } from 'preact/hooks';
import { exactFps, tcOf, timelineEnd } from '../../shared/film';
import { assetUrl } from '../../shared/api';
import { Tabs } from '../../ui/kit';
import { doc } from '../state';
import { Inspector } from './inspector';
import { Library } from './library';
import { MediaPool, MediaStorage } from './pool';
import {
  asset, focus, linkedSel, openSource, playhead, scale, sel, snapping, source, sourceTl, timeline, tool, setPlayhead, type Tool,
} from './state';
import { EDIT_NAMES, addTransition, editFromSource, multicamUnder, splitAtPlayhead, type EditKind } from './edits';
import { MulticamTools, MulticamViewer, mcMode } from './multicam';
import { Timeline } from './timeline';
import { Viewer } from './viewer';

export function MediaPage() {
  const [preview, setPreview] = useState<{ path: string; kind: string } | null>(null);
  const s = source.value;
  const a = asset(s?.asset);
  return (
    <div class="fm-media-page">
      <div class="fm-media-top">
        <MediaStorage onPreview={(path, kind) => setPreview({ path, kind })} />
        <div class="fm-media-view">
          {preview ? (
            <div class="fm-preview">
              <div class="fm-vhead"><span class="fm-vname">{preview.path.split(/[\\/]/).pop()}</span><span class="grow" /><button class="ghost small" onClick={() => setPreview(null)}>✕</button></div>
              {preview.kind === 'video' ? <video src={`/api/film/fs/file?path=${encodeURIComponent(preview.path)}`} controls autoPlay /> : preview.kind === 'audio' ? <audio src={`/api/film/fs/file?path=${encodeURIComponent(preview.path)}`} controls autoPlay /> : <img src={`/api/film/fs/file?path=${encodeURIComponent(preview.path)}`} />}
              <p class="small muted">Files on this computer play here only if the viewer can decode them; add them to the pool for everything else.</p>
            </div>
          ) : <Viewer which="source" />}
        </div>
        <div class="fm-media-meta">
          <h4>Details</h4>
          {a ? (
            <table class="fm-meta"><tbody>
              <tr><th>Name</th><td>{a.name}</td></tr>
              <tr><th>Kind</th><td>{a.kind}</td></tr>
              {a.media?.video && <tr><th>Picture</th><td>{a.media.video.width}×{a.media.video.height} · {a.media.video.codec}{a.media.video.depth ? ` · ${a.media.video.depth}-bit` : ''}</td></tr>}
              {a.media?.video?.fps && <tr><th>Frame rate</th><td>{a.media.video.fps.toFixed(3)}</td></tr>}
              {a.media?.audio && <tr><th>Sound</th><td>{a.media.audio.codec} · {a.media.audio.channels} ch · {a.media.audio.rate} Hz</td></tr>}
              {a.duration && <tr><th>Length</th><td>{a.duration.toFixed(2)} s</td></tr>}
              {a.media?.timecode && <tr><th>Timecode</th><td>{a.media.timecode}</td></tr>}
              {a.media?.created && <tr><th>Made</th><td>{a.media.created}</td></tr>}
              <tr><th>Size</th><td>{(a.size / 1e6).toFixed(1)} MB</td></tr>
              {a.proxy && <tr><th>Optimised</th><td>{a.proxy}</td></tr>}
            </tbody></table>
          ) : <p class="small muted">Double-click a clip in the pool to see it and its details.</p>}
        </div>
      </div>
      <MediaPool />
    </div>
  );
}

const CUT_EDITS: [EditKind, string, string][] = [
  ['smart-insert', '⇥', 'Smart insert: at the cut nearest the playhead'],
  ['append', '⇲', 'Append at the end'],
  ['ripple-overwrite', '⇄', 'Ripple overwrite: replace the clip under the playhead'],
  ['close-up', '⊡', 'Close up: on the track above, at the playhead'],
  ['top', '⇡', 'Place on top'],
  ['source-overwrite', '⧗', 'Source overwrite: lined up by timecode'],
];

export function CutPage() {
  const [which, setWhich] = useState<'source' | 'timeline'>('timeline');
  const tl = timeline();
  return (
    <div class="fm-cut-page">
      <div class="fm-cut-pool"><MediaPool compact /></div>
      <div class="fm-cut-main">
        <Viewer which={which} tools={
          <div class="fm-seg">
            <button class={which === 'source' ? 'on' : ''} onClick={() => { setWhich('source'); focus.value = 'source'; }}>Source clip</button>
            <button class={which === 'timeline' ? 'on' : ''} onClick={() => { setWhich('timeline'); focus.value = 'timeline'; }}>Timeline</button>
          </div>
        } />
        <div class="fm-cut-tools">
          {CUT_EDITS.map(([k, icon, title]) => <button key={k} class="small" title={title} onClick={() => editFromSource(k)}>{icon} {EDIT_NAMES[k].split(' (')[0].split(':')[0]}</button>)}
          <span class="grow" />
          <button class="small" title="Cut the clips under the playhead (Ctrl+B)" onClick={splitAtPlayhead}>✂ Split</button>
          <button class="small" title="Dissolve at the nearest cut (Ctrl+T)" onClick={() => addTransition('cross')}>⧖ Dissolve</button>
          <button class="small" title="A short morph across a jump cut" onClick={() => addTransition('smooth', 6)}>⧖ Smooth cut</button>
          <button class="small" title="Dip to black" onClick={() => addTransition('dip')}>⧖ Dip</button>
        </div>
      </div>
      <div class="fm-cut-tls">
        {tl && <div class="fm-cut-info mono small">{tcOf(tl, playhead.value)} / {tcOf(tl, timelineEnd(tl), false)}</div>}
        <Timeline mode="overview" />
        <Timeline mode="detail" />
      </div>
    </div>
  );
}

export function EditToolbar() {
  const tl = timeline();
  const tools: [Tool, string, string][] = [['select', '↖', 'Select (A)'], ['trim', '⇹', 'Trim: ripple edges, roll cuts, slip and slide (T)'], ['blade', '✂', 'Blade (B)'], ['dynamic', '⇋', 'Dynamic trim: pick an edit point, then J, K and L (W)']];
  const edits: EditKind[] = ['insert', 'overwrite', 'replace', 'top', 'append', 'ripple-overwrite', 'fit'];
  return (
    <div class="fm-toolbar">
      <div class="fm-seg">
        {tools.map(([t, icon, title]) => <button key={t} class={tool.value === t ? 'on' : ''} title={title} onClick={() => (tool.value = t)}>{icon}</button>)}
      </div>
      <div class="fm-seg">
        {edits.map((k) => <button key={k} title={EDIT_NAMES[k]} onClick={() => editFromSource(k)}>{({ insert: '⇥', overwrite: '⤓', replace: '⇄', top: '⇡', append: '⇲', 'ripple-overwrite': '⇆', fit: '⇔' } as Record<string, string>)[k]}</button>)}
      </div>
      <button class={`ghost small${snapping.value ? ' on' : ''}`} title="Snapping (N)" onClick={() => (snapping.value = !snapping.value)}>🧲</button>
      <button class={`ghost small${linkedSel.value ? ' on' : ''}`} title="Linked selection (Ctrl+Shift+L)" onClick={() => (linkedSel.value = !linkedSel.value)}>⛓</button>
      <button class="ghost small" title="Split at the playhead (Ctrl+B)" onClick={splitAtPlayhead}>✂|</button>
      <button class="ghost small" title="Add a transition (Ctrl+T)" onClick={() => addTransition()}>⧖</button>
      <span class="grow" />
      {sel.value.length > 0 && <span class="small muted">{sel.value.length} selected</span>}
      <button class="ghost small" title="Zoom out (Ctrl+−)" onClick={() => (scale.value = Math.max(0.02, scale.value * 0.8))}>−</button>
      <input type="range" min={-6} max={6} step={0.1} value={Math.log2(scale.value)} onInput={(e) => (scale.value = 2 ** Number(e.currentTarget.value))} title="Timeline zoom" />
      <button class="ghost small" title="Zoom in (Ctrl+=)" onClick={() => (scale.value = Math.min(60, scale.value * 1.25))}>＋</button>
      <button class="ghost small" title="The whole timeline (Shift+Z)" onClick={() => fitTimeline()}>⤢</button>
      {tl && <span class="mono small muted">{tl.width}×{tl.height} · {tl.fps} fps</span>}
    </div>
  );
}

/** Zooms the timeline so all of it shows. */
export function fitTimeline() {
  const tl = timeline();
  if (!tl) return;
  const el = document.querySelector('.fm-edit-page .fm-tl-scroll, .fm-tl-scroll') as HTMLElement | null;
  const w = (el?.clientWidth ?? 1000) - 180;
  scale.value = Math.max(0.02, Math.min(60, w / Math.max(1, timelineEnd(tl) + exactFps(tl.fps))));
}

export function EditPage() {
  const [left, setLeft] = useState<'pool' | 'library'>('pool');
  const [tlH, setTlH] = useState(Math.round(window.innerHeight * 0.4));
  return (
    <div class="fm-edit-page" style={{ gridTemplateRows: `minmax(160px, 1fr) 6px ${tlH}px` }}>
      <div class="fm-edit-top">
        <div class="fm-edit-left">
          <Tabs value={left} onChange={setLeft} tabs={[['pool', 'Media pool'], ['library', 'Effects']]} />
          {left === 'pool' ? <MediaPool compact /> : <Library />}
        </div>
        {mcMode.value ? <MulticamPanel /> : (
          <Viewer which="source" tools={<button class="ghost small" title="Multicam: the angles of the multicam clip under the playhead" onClick={() => { mcMode.value = true; focus.value = 'timeline'; }}>▦</button>} />
        )}
        <Viewer which="timeline" />
        <Inspector />
      </div>
      <div class="fm-split" onPointerDown={(e) => {
        const y0 = e.clientY, h0 = tlH;
        const mv = (ev: PointerEvent) => setTlH(Math.max(140, Math.min(window.innerHeight - 260, h0 - (ev.clientY - y0))));
        const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
        window.addEventListener('pointermove', mv);
        window.addEventListener('pointerup', up);
      }} />
      <div class="fm-edit-bottom">
        <EditToolbar />
        <Timeline />
      </div>
    </div>
  );
}

/** A clip from the pool opened as a source, or the timeline's frame, as a still picture URL (thumbnails). */
export function stillUrl(): string {
  const s = source.value;
  const a = asset(s?.asset);
  const st = sourceTl();
  if (!a || !st) return '';
  if (a.kind === 'image') return assetUrl(a);
  return `/api/film/thumb?path=${encodeURIComponent(a.path)}&t=0&w=320`;
}

export { openSource, setPlayhead, doc };

/** The source viewer's place, showing every angle of the multicam clip under the playhead. */
function MulticamPanel() {
  const tl = timeline();
  const under = tl ? multicamUnder(tl, playhead.value) : null;
  // The angles belong to the timeline: its keys (Space, J, K, L …) go to the timeline.
  return (
    <div class="fm-viewer" onPointerDown={() => (focus.value = 'timeline')}>
      <div class="fm-vhead">
        <span class="fm-vname">Multicam{under ? `: ${under.name}` : ''}</span>
        <span class="grow" />
        <MulticamTools />
        <button class="ghost small on" title="Back to the source viewer" onClick={() => (mcMode.value = false)}>▦</button>
      </div>
      <MulticamViewer />
    </div>
  );
}
