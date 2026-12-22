// Film: editing, colour, sound and delivery of films for exhibits, in eight pages (Media, Photo,
// Cut, Edit, Composite, Colour, Sound, Deliver) along the bottom. One engine draws every viewer
// under the page. FFmpeg (bundled with the installers) reads and writes every format; the
// viewer plays what it can and optimised media stands in for the rest.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Film, FilmTimeline } from '../../shared/film';
import { FRAME_RATES, exactFps, timelineEnd } from '../../shared/film';
import { api, dialog } from '../../shared/api';
import { Engine } from '../../engine/engine';
import { Check, Empty, Field, Modal, Num, Select, Text, errorToast, promptBox, toast } from '../../ui/kit';
import { doc, live } from '../state';
import '../../styles/live.css';
import '../../styles/film.css';
import { viewList as nodeViews, viewsVersion as nodeViewsVersion } from '../nodes/editor';
import {
  PAGES, attachEngine, changeFilm, clipboard, createFilm, film, filmId, films, focus, linkedSel, openTimeline, page, playhead, scale, sel,
  selEdge, setPlayhead, shuttle, snapping, source, sourceHead, sourceTl, stopPlay, timeline, togglePlay, tool, viewList, viewsRev, playing,
  setSourceMarks, changeTl, frameHooks, type FilmPage,
} from './state';
import {
  addMarker, addTransition, copySelected, deleteSelected, editFromSource, jumpEdit, jumpMarker, markClip, matchFrame, multicamCut, nudge, paste,
  splitAtPlayhead, toggleDisabled,
} from './edits';
import { mcWhat } from './multicam';
import { dispatchKey, loadKeys, onActions } from './keys';
import { KeyboardDialog } from './keys-dialog';

const PAGE_ORDER: FilmPage[] = ['media', 'photo', 'cut', 'edit', 'composite', 'colour', 'sound', 'deliver'];
import { CutPage, EditPage, MediaPage, fitTimeline } from './pages';
import { ColourPage } from './colour';
import { SoundPage } from './sound';
import { CompositePage } from './composite';
import { DeliverPage } from './deliver';
import { PhotoPage } from './photo';
import { InterchangeMenu } from './interchange';

export function FilmWorkspace() {
  const list = films();
  const [newOpen, setNewOpen] = useState(false);
  if (!list.length) {
    return (
      <div class="empty" style={{ maxWidth: '720px', margin: '40px auto', textAlign: 'left' }}>
        <h2>Film</h2>
        <p>Edit films for exhibits: bring in footage, cut it on timelines, grade it, mix its sound and deliver it — as a file for any player, or straight into scenes, the Mixer and shows, where timelines play as they are.</p>
        <p class="small muted">Pages along the bottom: Media (bring files in), Photo (pictures), Cut (fast edits), Edit (the full timeline), Composite (node effects), Colour (grading), Sound (mixing) and Deliver (renders).</p>
        <button class="primary" onClick={() => setNewOpen(true)}>New film…</button>
        {newOpen && <NewFilm onClose={() => setNewOpen(false)} />}
      </div>
    );
  }
  return <FilmHost />;
}

function NewFilm(p: { onClose: () => void }) {
  const [name, setName] = useState('My film');
  const [size, setSize] = useState('1920x1080');
  const [fps, setFps] = useState('25');
  const SIZES: [string, string][] = [['1280x720', 'HD 720 (1280×720)'], ['1920x1080', 'Full HD (1920×1080)'], ['2560x1440', 'QHD (2560×1440)'], ['3840x2160', 'Ultra HD 4K (3840×2160)'], ['4096x2160', 'DCI 4K (4096×2160)'], ['1080x1920', 'Upright phone (1080×1920)'], ['1080x1080', 'Square (1080×1080)'], ['2048x2048', 'Dome master (2048×2048)'], ['4096x2048', '360° (4096×2048)']];
  return (
    <Modal title="New film" onClose={p.onClose} actions={<button class="primary" onClick={() => { const [w, h] = size.split('x').map(Number); createFilm(name || 'Film', w, h, Number(fps)); p.onClose(); }}>Create</button>}>
      <Field label="Name"><Text value={name} onChange={setName} /></Field>
      <Field label="Picture size"><Select value={size} onChange={setSize} options={SIZES} /></Field>
      <Field label="Frame rate"><Select value={fps} onChange={setFps} options={FRAME_RATES.map((f) => [String(f), `${f} fps`] as [string, string])} /></Field>
    </Modal>
  );
}

interface Tools {
  ffmpeg: string | null;
  version?: string;
  from?: string;
  encoders?: string[];
  hardware?: string[];
}

export const tools = { current: null as Tools | null };

/** What the timeline's sound depends on (not faders or automation, which are followed live). */
function soundSignature(fl: Film, t: FilmTimeline): string {
  const audioTracks = new Set(t.tracks.filter((x) => x.kind === 'audio').map((x) => x.id));
  const clips = t.clips.filter((c) => audioTracks.has(c.track));
  const inner = new Set(clips.flatMap((c) => (c.src.kind === 'compound' ? [c.src.timeline] : [])));
  return JSON.stringify([
    t.tracks.filter((x) => x.kind === 'audio').map((x) => [x.id, x.on, x.channels]),
    clips,
    fl.timelines.filter((x) => inner.has(x.id)).map((x) => x.clips),
    fl.multicams,
  ]);
}

function FilmHost() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [ff, setFf] = useState<Tools | null>(null);

  useEffect(() => {
    const e = new Engine(canvas.current!, null, { editing: false, params: () => live.params });
    e.clock = live.clock;
    e.setExhibit(doc.value, {});
    attachEngine(e);
    e.afterFrame = () => {
      for (const h of frameHooks) {
        try {
          h();
        } catch (err) {
          console.warn('film', err);
        }
      }
    };
    e.start();
    setReady(true);
    let last = '';
    const t = setInterval(() => {
      // The Composite page's node tiles draw through the same engine.
      const nodes = page.value === 'composite';
      const key = `${viewsRev.value}|${nodes ? nodeViewsVersion() : -1}`;
      if (key !== last) {
        last = key;
        e.setLayout({ kind: 'views', views: [...viewList(), ...(nodes ? nodeViews() : [])], background: 0x0d1117 });
      }
    }, 100);
    api<Tools>('/api/film/tools').then((x) => { tools.current = x; setFf(x); }).catch(() => setFf({ ffmpeg: null }));
    return () => {
      clearInterval(t);
      attachEngine(null);
      e.dispose();
    };
  }, []);
  useEffect(() => {
    const f = film();
    if (f && !filmId.value) filmId.value = f.id;
    // For tests and plug-ins: the open timeline, the playhead, the marks.
    const w = window as any;
    w.__filmTimeline = () => timeline();
    w.__film = () => film();
    w.__filmHead = () => playhead.value;
    w.__filmMarks = (a?: number, b?: number) => changeTl((t) => { t.in = a; t.out = b; }, 'marks');
    return () => {
      delete w.__filmTimeline;
      delete w.__film;
      delete w.__filmHead;
      delete w.__filmMarks;
    };
  }, []);
  useEffect(() => {
    // The engine reads the newest exhibit (clips, grades …) every frame.
    import('./state').then((m) => m.engine?.setExhibit(doc.value, {}));
  }, [doc.value]);
  // Sound follows edits: strip settings at once, and changed sound clips while the timeline plays.
  const heard = useRef<{ id: string; sig: string } | null>(null);
  useEffect(() => {
    const fl = film(), t = timeline();
    if (!fl || !t) return;
    import('./state').then((m) => {
      const a = m.audio;
      if (!a) return;
      void a.sync(t);
      const sig = soundSignature(fl, t);
      const was = heard.current;
      heard.current = { id: t.id, sig };
      if (was && was.id === t.id && was.sig !== sig && playing.value?.which === 'timeline') void a.edit(fl, t);
    });
  }, [doc.value]);

  useFilmKeys();

  const f = film();
  const tl = timeline();
  if (!f) return null;
  const pg = page.value;
  return (
    <div class="fm-ws">
      <canvas ref={canvas} class="ws-underlay" />
      <div class="fm-top">
        <select value={f.id} onChange={(e) => { stopPlay(); filmId.value = e.currentTarget.value; }} title="Film">
          {films().map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <button class="ghost small" title="Rename the film" onClick={async () => { const n = await promptBox('Film name', f.name); if (n) changeFilm((x) => void (x.name = n)); }}>✎</button>
        <select value={tl?.id ?? ''} onChange={(e) => openTimeline(e.currentTarget.value)} title="Timeline">
          {f.timelines.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <button class="ghost small" title="New timeline" onClick={async () => { const n = await promptBox('Timeline name', `Timeline ${f.timelines.length + 1}`); if (n) import('./state').then((m) => m.newTimelineIn(n)); }}>＋</button>
        <InterchangeMenu />
        <span class="grow" />
        {ff && (ff.ffmpeg
          ? <span class="pill" title={`FFmpeg ${ff.version} (${ff.from})`}>FFmpeg {String(ff.version ?? '').split('-')[0]}</span>
          : <button class="pill warn" title="Without FFmpeg only formats the viewer plays work, and renders use the viewer's encoders" onClick={() => setSettings(true)}>FFmpeg not found</button>)}
        <button class="ghost small" title="Film settings" onClick={() => setSettings(true)}>⚙</button>
      </div>
      <div class={`fm-page page-${pg}`}>
        {ready && <PageView page={pg} />}
      </div>
      <div class="fm-pagebar">
        {PAGES.map(([id, label, icon], i) => (
          <button key={id} class={pg === id ? 'on' : ''} title={`${label} (Shift+${i + 1})`} onClick={() => { stopPlay(); page.value = id; }}>
            <span class="fm-page-icon">{icon}</span><span>{label}</span>
          </button>
        ))}
      </div>
      {settings && <Settings ff={ff} onClose={() => setSettings(false)} onTools={(x) => { tools.current = x; setFf(x); }} onKeys={() => setKeysOpen(true)} />}
      {keysOpen && <KeyboardDialog onClose={() => setKeysOpen(false)} />}
    </div>
  );
}

function PageView(p: { page: FilmPage }) {
  switch (p.page) {
    case 'media': return <MediaPage />;
    case 'photo': return <PhotoPage />;
    case 'cut': return <CutPage />;
    case 'edit': return <EditPage />;
    case 'composite': return <CompositePage />;
    case 'colour': return <ColourPage />;
    case 'sound': return <SoundPage />;
    case 'deliver': return <DeliverPage />;
  }
}

function Settings(p: { ff: Tools | null; onClose: () => void; onTools: (t: Tools) => void; onKeys: () => void }) {
  const f = film()!;
  const s = f.settings;
  const set = (fn: (x: typeof s) => void) => changeFilm((x) => fn(x.settings), 'film-settings');
  const [path, setPath] = useState(p.ff?.ffmpeg ?? '');
  const choose = async (v: string) => {
    try {
      const t = await api<Tools>('/api/film/tools', { ffmpeg: v });
      p.onTools(t);
      toast(t.ffmpeg ? `Using FFmpeg ${t.version}` : 'FFmpeg was not found', t.ffmpeg ? 'ok' : 'warn');
    } catch (e) {
      errorToast(e);
    }
  };
  return (
    <Modal title="Film settings" onClose={p.onClose} wide>
      <h4>New timelines</h4>
      <div class="grid3">
        <Field label="Width"><Num value={s.width} min={16} max={16384} onChange={(v) => set((x) => void (x.width = Math.round(v)))} /></Field>
        <Field label="Height"><Num value={s.height} min={16} max={16384} onChange={(v) => set((x) => void (x.height = Math.round(v)))} /></Field>
        <Field label="Frame rate"><Select value={String(s.fps)} onChange={(v) => set((x) => void (x.fps = Number(v)))} options={FRAME_RATES.map((x) => [String(x), `${x} fps`] as [string, string])} /></Field>
      </div>
      <h4>Optimised media</h4>
      <Check value={s.proxies === 'auto'} onChange={(v) => set((x) => void (x.proxies = v ? 'auto' : 'off'))} label="Make optimised media for files the viewer cannot play (ProRes, DNxHR, MXF, RAW pictures …)" />
      <Field label="Height of optimised media"><Select value={String(s.proxyHeight)} onChange={(v) => set((x) => void (x.proxyHeight = Number(v)))} options={[['0', 'Full size'], ['2160', '2160'], ['1080', '1080'], ['720', '720'], ['540', '540']]} /></Field>
      <Check value={s.useProxies} onChange={(v) => set((x) => void (x.useProxies = v))} label="Renders read optimised media when the original cannot be decoded" />
      <h4>FFmpeg</h4>
      {p.ff?.ffmpeg ? (
        <p class="small">Using <span class="mono">{p.ff.ffmpeg}</span> — {p.ff.version} ({p.ff.from}). Hardware encoders: {p.ff.hardware?.length ? p.ff.hardware.join(', ') : 'none found'}.</p>
      ) : (
        <p class="small">FFmpeg was not found. It comes with OpenExhibit’s installers; on Linux packages it is a dependency (<span class="mono">ffmpeg</span>). Without it, the viewer plays what it can, and renders use its own encoders (MP4 or WebM, and HAP).</p>
      )}
      <div class="row">
        <input class="mono grow" value={path} placeholder="Path of ffmpeg (empty: search as usual)" onInput={(e) => setPath(e.currentTarget.value)} />
        <button class="small" onClick={async () => { const r = await dialog({ kind: 'open', title: 'Choose ffmpeg' }); if (r[0]) { setPath(r[0]); void choose(r[0]); } }}>Choose…</button>
        <button class="small primary" onClick={() => void choose(path)}>Use</button>
      </div>
      <h4>Keyboard</h4>
      <div class="row">
        <span class="small grow">Every action's keys can be changed; they are kept on this computer.</span>
        <button class="small" onClick={() => { p.onClose(); p.onKeys(); }}>Keyboard shortcuts…</button>
      </div>
    </Modal>
  );
}

/** The film's keyboard (not while typing). */
function useFilmKeys() {
  useEffect(() => {
    void loadKeys();
    // Where the keys go: the viewer in focus, its playhead and its length.
    const ctx = () => {
      const tl = timeline()!;
      const which = focus.value;
      const head = which === 'source' ? sourceHead : playhead;
      const fps = exactFps((which === 'source' ? sourceTl() : tl)?.fps ?? tl.fps);
      const end = which === 'source' ? timelineEnd(sourceTl() ?? tl) : Math.max(1, timelineEnd(tl));
      const seek = (f: number) => {
        const v = Math.max(0, Math.min(end, Math.round(f)));
        if (which === 'source') sourceHead.value = v;
        else setPlayhead(v);
      };
      return { tl, which, head, fps, end, seek };
    };
    const mark = (isIn: boolean, clear: boolean) => {
      const { which, head } = ctx();
      if (which === 'source') {
        const s = source.value;
        if (s) setSourceMarks(isIn ? (clear ? undefined : head.value) : s.in, isIn ? s.out : clear ? undefined : head.value + 1);
      } else changeTl((t) => { if (isIn) t.in = clear ? undefined : head.value; else t.out = clear ? undefined : head.value + 1; }, 'marks');
    };
    const goPage = (i: number) => () => {
      stopPlay();
      page.value = PAGE_ORDER[i];
    };
    const off = onActions({
      ...Object.fromEntries(PAGE_ORDER.map((pg, i) => [`page-${pg}`, goPage(i)])),
      play: () => togglePlay(),
      'shuttle-back': () => shuttle(-1),
      stop: () => {
        shuttle(0);
        // Dynamic trim: the edge goes where the playhead stopped.
        const ed = selEdge.value;
        const tl = timeline();
        if (tool.value === 'dynamic' && ed && tl) {
          const c = tl.clips.find((x) => x.id === ed.clip);
          if (c) nudge(playhead.value - (ed.edge === 'start' ? c.start : c.start + c.length));
        }
      },
      'shuttle-forward': () => shuttle(1),
      'frame-back': () => { stopPlay(); const c = ctx(); c.seek(c.head.value - 1); },
      'frame-forward': () => { stopPlay(); const c = ctx(); c.seek(c.head.value + 1); },
      'second-back': () => { stopPlay(); const c = ctx(); c.seek(c.head.value - Math.round(c.fps)); },
      'second-forward': () => { stopPlay(); const c = ctx(); c.seek(c.head.value + Math.round(c.fps)); },
      'prev-edit': () => { stopPlay(); jumpEdit(-1); },
      'next-edit': () => { stopPlay(); jumpEdit(1); },
      'prev-marker': () => { stopPlay(); jumpMarker(-1); },
      'next-marker': () => { stopPlay(); jumpMarker(1); },
      'go-start': () => ctx().seek(0),
      'go-end': () => { const c = ctx(); c.seek(c.end); },
      'switch-viewer': () => { focus.value = focus.value === 'source' ? 'timeline' : 'source'; },
      'match-frame': () => matchFrame(),
      'mark-in': () => mark(true, false),
      'mark-out': () => mark(false, false),
      'clear-in': () => mark(true, true),
      'clear-out': () => mark(false, true),
      'mark-clip': () => markClip(),
      'clear-marks': () => changeTl((t) => { t.in = undefined; t.out = undefined; }, 'marks'),
      'add-marker': () => addMarker(),
      'tool-select': () => { tool.value = 'select'; },
      'tool-trim': () => { tool.value = 'trim'; },
      'tool-blade': () => { tool.value = 'blade'; },
      'tool-dynamic': () => { tool.value = 'dynamic'; },
      snapping: () => { snapping.value = !snapping.value; toast(`Snapping ${snapping.value ? 'on' : 'off'}`, 'info', 1200); },
      'linked-selection': () => { linkedSel.value = !linkedSel.value; toast(`Linked selection ${linkedSel.value ? 'on' : 'off'}`, 'info', 1200); },
      'zoom-in': () => { scale.value = Math.min(60, scale.value * 1.25); },
      'zoom-out': () => { scale.value = Math.max(0.02, scale.value * 0.8); },
      'zoom-fit': () => fitTimeline(),
      insert: () => editFromSource('insert'),
      overwrite: () => editFromSource('overwrite'),
      'ripple-overwrite': () => editFromSource('ripple-overwrite'),
      replace: () => editFromSource('replace'),
      'fit-to-fill': () => editFromSource('fit'),
      'place-on-top': () => editFromSource('top'),
      append: () => editFromSource('append'),
      split: () => splitAtPlayhead(),
      lift: () => deleteSelected(false),
      'ripple-delete': () => deleteSelected(true),
      disable: () => toggleDisabled(),
      transition: () => addTransition('cross', undefined, 'both'),
      'transition-video': () => addTransition('cross', undefined, 'video'),
      'transition-audio': () => addTransition('cross', undefined, 'audio'),
      copy: () => copySelected(),
      cut: () => copySelected(true),
      paste: () => { if (clipboard.value.length) paste('overwrite'); },
      'paste-insert': () => { if (clipboard.value.length) paste('insert'); },
      'select-all': () => { sel.value = timeline()?.clips.map((c) => c.id) ?? []; },
      deselect: () => { sel.value = []; selEdge.value = null; },
      'nudge-left': () => nudge(-1),
      'nudge-right': () => nudge(1),
      'nudge-left-5': () => nudge(-5),
      'nudge-right-5': () => nudge(5),
      // Multicam: cut to an angle at the playhead, or switch the whole clip.
      ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`angle-${i + 1}`, () => multicamCut(i, mcWhat.value, false)])),
      ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`switch-angle-${i + 1}`, () => multicamCut(i, mcWhat.value, true)])),
    });
    const down = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el?.closest?.('input,textarea,select,[contenteditable]') || e.defaultPrevented || e.repeat && e.code === 'Space') return;
      if (!timeline() || document.querySelector('.modal-back')) return;
      if (dispatchKey(e, page.value)) e.preventDefault();
    };
    window.addEventListener('keydown', down);
    return () => {
      window.removeEventListener('keydown', down);
      off();
    };
  }, []);
}

export { Empty };
