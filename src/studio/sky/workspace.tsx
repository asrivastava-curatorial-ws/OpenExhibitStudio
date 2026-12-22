// Sky workspace (planetarium): the sky for a time and place with the usual planetarium controls — a bar of
// windows on the left (place, date and time, sky and view, search, show, fulldome, visitors), a bar of switches
// and the clock's controls at the bottom (the usual one-key shortcuts), what is chosen described top left — the
// show's steps, dome masters and their videos.

import '../../styles/sky.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { Sky, SkyLook } from '../../shared/model';
import { newId } from '../../shared/model';
import { makeLayer } from '../../shared/defs';
import { confirmBox, promptBox, toast } from '../../ui/kit';
import { doc, scene, update } from '../state';
import { SkyPlayer, defaultSky } from '../../engine/sky/player';
import { holoRenderer } from '../../engine/holo/holo';
import { imageOf } from '../../engine/sky/layer';
import { assetUrl } from '../../shared/api';
import { DomeView } from '../../engine/sky/dome';
import { Windows, type WinId } from './windows';

export const skyId = signal('');
export const win = signal<WinId | ''>('');
/** A dome shown instead of the sky (its id). */
export const domePreview = signal('');
/** The player of the open sky (windows use it). */
export const skyPlayer = signal<SkyPlayer | null>(null);
export const tick = signal(0);

export function skies(): Sky[] {
  return doc.value?.skies ?? [];
}

export function currentSky(): Sky | null {
  const l = skies();
  return l.find((s) => s.id === skyId.value) ?? l[0] ?? null;
}

export function changeSky(fn: (s: Sky) => void, key = '') {
  const id = currentSky()?.id;
  if (!id) return;
  update((d) => {
    const s = d.skies?.find((x) => x.id === id);
    if (s) fn(s);
  }, key);
}

export function changeLook(patch: Partial<SkyLook>, key = '') {
  changeSky((s) => void (s.look = { ...s.look, ...patch }), key);
  const p = skyPlayer.value;
  if (p) p.look = { ...p.look, ...patch };
}

function newSky() {
  const names = new Set(skies().map((s) => s.name));
  let name = 'Sky';
  for (let i = 2; names.has(name); i++) name = `Sky ${i}`;
  const s = defaultSky(name, newId('SK'));
  update((d) => void (d.skies ??= []).push(s));
  skyId.value = s.id;
}

export function SkyWorkspace() {
  const s = currentSky();
  if (!s) {
    return (
      <div class="empty" style={{ maxWidth: '760px', margin: '40px auto', textAlign: 'left' }}>
        <h2>Sky</h2>
        <p>A planetarium: stars, constellations, the Sun, Moon and planets, the Milky Way, for any time and place. Search for things and go to them, make shows step by step, show it on a dome (dome masters, also of 360° videos and 3D scenes) and export dome videos.</p>
        <button class="primary" onClick={newSky}>New sky</button>
      </div>
    );
  }
  return <Editor key={s.id} />;
}

const TOGGLES: [keyof SkyLook, string, string, string][] = [
  ['constellationLines', '⟋', 'Constellation lines', 'C'],
  ['constellationNames', 'Aa', 'Constellation names', 'V'],
  ['constellationBounds', '⬚', 'Constellation boundaries', 'B'],
  ['gridEquatorial', '◎', 'Equatorial grid', 'E'],
  ['gridAzimuthal', '⊕', 'Azimuthal grid', 'Z'],
  ['ground', '▁', 'Ground', 'G'],
  ['cardinal', 'N', 'Compass points', 'Q'],
  ['atmosphere', '☁', 'Atmosphere', 'A'],
  ['dsos', '✺', 'Deep-sky objects', 'D'],
  ['planetNames', '♄', 'Planet names', 'P'],
  ['starNames', '★', 'Star names', 'Alt+S'],
  ['nightMode', '☾', 'Night mode (red)', 'Ctrl+N'],
];

const KEYS: Record<string, keyof SkyLook> = {
  c: 'constellationLines', v: 'constellationNames', b: 'constellationBounds', e: 'gridEquatorial', z: 'gridAzimuthal', g: 'ground', q: 'cardinal',
  a: 'atmosphere', d: 'dsos', p: 'planetNames', s: 'stars', h: 'horizonLine', ',': 'ecliptic', '.': 'equator', ';': 'meridian',
};

function Editor() {
  const s = currentSky()!;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [, setN] = useState(0);
  const domeView = useRef<DomeView | null>(null);

  if (!skyPlayer.value || skyPlayer.value.sky.id !== s.id) {
    skyPlayer.value?.dispose();
    skyPlayer.value = new SkyPlayer(s, { image: (a) => (doc.value?.assets[a] ? imageOf(assetUrl(doc.value.assets[a])) : null) }, { interactive: true, info: true });
  }
  const p = skyPlayer.value;
  if (p.sky !== s) p.setSky(s);

  useEffect(() => {
    let raf = 0, n = 0, t0 = performance.now();
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const c = canvas.current, pl = skyPlayer.value;
      if (!c || !pl) return;
      const r = c.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(2, Math.round(r.width * dpr)), h = Math.max(2, Math.round(r.height * dpr));
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const g = c.getContext('2d')!;
      const dome = domePreview.value ? doc.value?.domes?.find((d) => d.id === domePreview.value) : null;
      if (dome) {
        domeView.current ??= new DomeView(() => doc.value, (a) => (doc.value?.assets[a] ? assetUrl(doc.value.assets[a]) : null), (a) => (doc.value?.assets[a] ? imageOf(assetUrl(doc.value.assets[a])) : null));
        const size = Math.min(w, h);
        g.fillStyle = '#000';
        g.fillRect(0, 0, w, h);
        g.save();
        g.translate((w - size) / 2, (h - size) / 2);
        domeView.current.draw(g, size, dome, holoRenderer(), (performance.now() - t0) / 1000);
        g.restore();
      } else {
        pl.update();
        pl.draw(g, w, h, holoRenderer());
      }
      if (++n % 8 === 0) tick.value++;
      if (n % 30 === 0) setN((x) => x + 1);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      domeView.current?.dispose();
      domeView.current = null;
    };
  }, []);

  useEffect(() => {
    (window as unknown as { __skyTest?: () => SkyPlayer | null }).__skyTest = () => skyPlayer.value;
    return () => {
      skyPlayer.value?.dispose();
      skyPlayer.value = null;
    };
  }, []);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input,textarea,select,[contenteditable]') || document.querySelector('.modal-back')) return;
      const pl = skyPlayer.value;
      if (!pl) return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (k === 'f') win.value = 'search';
        else if (k === 'n') changeLook({ nightMode: !pl.look.nightMode });
        else if (k === '=' || k === '+') pl.dateMs += 3600e3;
        else if (k === '-') pl.dateMs -= 3600e3;
        else return;
        e.preventDefault();
        return;
      }
      if (e.altKey && k === 's') {
        changeLook({ starNames: !pl.look.starNames });
        e.preventDefault();
        return;
      }
      if (e.altKey) return;
      if (KEYS[k] && !e.shiftKey) {
        const key = KEYS[k];
        changeLook({ [key]: !pl.look[key] } as Partial<SkyLook>);
      } else if (k === 'j') pl.button('slower');
      else if (k === 'l') pl.button('faster');
      else if (k === 'k') pl.rate = pl.rate === 1 ? 0 : 1;
      else if (k === '8') pl.button('now');
      else if (k === '=') pl.dateMs += 86400e3;
      else if (k === '-') pl.dateMs -= 86400e3;
      else if (k === ']') pl.dateMs += 7 * 86400e3;
      else if (k === '[') pl.dateMs -= 7 * 86400e3;
      else if (k === ' ') pl.centre();
      else if (k === '/') pl.centre(Math.max(0.5, pl.view.fov / 4));
      else if (k === '\\') pl.zoomTo(Math.min(120, pl.view.fov * 3));
      else if (k === 'pageup') pl.zoomTo(pl.view.fov / 1.25);
      else if (k === 'pagedown') pl.zoomTo(pl.view.fov * 1.25);
      else if (k === 'arrowleft' || k === 'arrowright') pl.view = { ...pl.view, az: (pl.view.az + (k === 'arrowleft' ? -1 : 1) * pl.view.fov / 20 + 360) % 360 };
      else if (k === 'arrowup' || k === 'arrowdown') pl.view = { ...pl.view, alt: Math.max(-90, Math.min(90, pl.view.alt + (k === 'arrowup' ? 1 : -1) * pl.view.fov / 20)) };
      else if (k === 'escape') {
        pl.sel = null;
        pl.follow = false;
        win.value = '';
      } else if (e.key === 'F3') win.value = 'search';
      else if (e.key === 'F4') win.value = 'view';
      else if (e.key === 'F5') win.value = 'time';
      else if (e.key === 'F6') win.value = 'place';
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const at = (e: PointerEvent | WheelEvent | MouseEvent): [number, number] => {
    const c = canvas.current!;
    const r = c.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height];
  };

  const addToScene = () => {
    const sc = scene.value;
    if (!sc) return toast('Open a scene in Screens first', 'warn');
    const l = makeLayer('sky', 0, 0);
    Object.assign(l, { x: 0, y: 0, w: sc.width, h: sc.height, name: s.name });
    l.props.sky = s.id;
    update((d) => void d.scenes.find((x) => x.id === sc.id)?.layers.push(l));
    toast(`Added to the scene “${sc.name}”`);
  };

  const look = p.look;
  const rate = p.rate;
  const WINS: [WinId, string, string][] = [['place', '⌂', 'Place (F6)'], ['time', '◷', 'Date and time (F5)'], ['view', '◐', 'Sky and view (F4)'], ['search', '⌕', 'Search (F3, Ctrl+F)'], ['show', '▶', 'Show'], ['dome', '◓', 'Fulldome'], ['visitors', '☝', 'Visitors']];
  return (
    <div class="sk-ws">
      <div class="sk-top">
        <select value={s.id} onChange={(e) => (skyId.value = e.currentTarget.value)}>
          {skies().map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <button onClick={newSky}>+ New</button>
        <button onClick={async () => {
          const n = await promptBox('Rename sky', s.name);
          if (n?.trim()) changeSky((x) => void (x.name = n.trim()));
        }}>Rename</button>
        <button class="danger" onClick={async () => {
          if (!(await confirmBox('Delete sky', `Delete “${s.name}” and its show?`, 'Delete', true))) return;
          update((d) => void (d.skies = d.skies?.filter((x) => x.id !== s.id)));
          skyId.value = '';
        }}>Delete</button>
        <span class="grow" />
        {domePreview.value && <button class="blue" onClick={() => (domePreview.value = '')}>Dome preview ✕</button>}
        <button class="primary" onClick={addToScene}>Add to scene</button>
      </div>
      <div class="sk-main">
        <div class="sk-bar">
          {WINS.map(([id, icon, label]) => (
            <button key={id} class={`sk-win${win.value === id ? ' on' : ''}`} title={label} onClick={() => (win.value = win.value === id ? '' : id)}>{icon}</button>
          ))}
        </div>
        <div class="sk-stage">
          <canvas ref={canvas} class="sk-canvas"
            onPointerDown={(e) => {
              (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
              const [x, y] = at(e);
              skyPlayer.value?.pointer('down', x, y, e.pointerId);
            }}
            onPointerMove={(e) => {
              const [x, y] = at(e);
              skyPlayer.value?.pointer('move', x, y, e.pointerId);
            }}
            onPointerUp={(e) => {
              const [x, y] = at(e);
              skyPlayer.value?.pointer('up', x, y, e.pointerId);
            }}
            onPointerCancel={(e) => {
              const [x, y] = at(e);
              skyPlayer.value?.pointer('cancel', x, y, e.pointerId);
            }}
            onWheel={(e) => {
              e.preventDefault();
              skyPlayer.value?.wheel(e.deltaY);
            }}
            onDblClick={() => skyPlayer.value?.centre()} />
          <div class="sk-bottom">
            <div class="sk-toggles">
              {TOGGLES.map(([key, icon, label, k]) => (
                <button key={key} class={`sk-tg${look[key] ? ' on' : ''}`} title={`${label} (${k})`} onClick={() => changeLook({ [key]: !look[key] } as Partial<SkyLook>)}>{icon}</button>
              ))}
              <button class="sk-tg" title="Centre on the chosen object (Space)" onClick={() => p.centre()}>⌖</button>
            </div>
            <span class="grow" />
            <div class="sk-clock">
              <button class="sk-tg" title="Slower / backwards (J)" onClick={() => p.button('slower')}>◀◀</button>
              <button class={`sk-tg${rate === 1 ? ' on' : ''}`} title="Real time / stop (K)" onClick={() => (p.rate = p.rate === 1 ? 0 : 1)}>{rate === 0 ? '▶' : '❚❚'}</button>
              <button class="sk-tg" title="Now (8)" onClick={() => p.button('now')}>⦿</button>
              <button class="sk-tg" title="Faster (L)" onClick={() => p.button('faster')}>▶▶</button>
              <span class="mono small sk-rate">{rate === 1 ? 'real time' : rate === 0 ? 'stopped' : `×${rate}`}</span>
            </div>
          </div>
          <div class="sk-status mono small">
            <span>{p.place.name}</span>
            <span>FOV {p.view.fov < 10 ? p.view.fov.toFixed(2) : p.view.fov.toFixed(1)}°</span>
            <span>{p.localText()}</span>
            {p.show && <span>Show: step {p.show.index + 1} of {s.steps.length}{p.show.playing ? '' : ' (paused)'}</span>}
          </div>
        </div>
        {win.value && <div class="sk-side"><Windows which={win.value} /></div>}
      </div>
    </div>
  );
}
